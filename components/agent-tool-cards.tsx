"use client";

/**
 * Generative UI for the shopping agent's tool results.
 *
 * Shoppers never see tool names: each tool part renders as store UI
 * (product rows, a product card, category tiles), a skeleton while it runs,
 * and a short notice if it failed. Empty results render nothing; the agent's
 * text reply explains them.
 */
import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Backpack,
  CircleCheck,
  BookOpen,
  Coffee,
  Cpu,
  CupSoda,
  Footprints,
  GraduationCap,
  Milk,
  Minus,
  Monitor,
  NotebookPen,
  Package,
  Plus,
  Receipt,
  RotateCcw,
  Shirt,
  ShoppingCart,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { useCart } from "@/components/cart-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type { ReturnStatus } from "@/lib/workflows/return-status";
import type { ReturnFlowStep } from "@/lib/workflows/return-flow";
import { formatPrice } from "@/lib/format";
import type {
  GetAllCategoriesInvocation,
  OrderDetailsInvocation,
  ProductDetailsInvocation,
  ReturnOrderInvocation,
  SearchProductsInvocation,
} from "@/lib/agent";
import type { Product } from "@/lib/types";

const MAX_LIST_ITEMS = 6;

function isRunning(state: string) {
  return state === "input-streaming" || state === "input-available";
}

/** Failure, empty or not-found result, explained in the card itself. */
function ToolNotice({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex w-full flex-col items-start gap-2 rounded-lg border border-dashed border-border p-3">
      <p className="flex items-start gap-2 text-xs text-muted-foreground">
        <AlertCircle className="mt-px size-3.5 shrink-0" aria-hidden="true" />
        <span>{children}</span>
      </p>
      {action}
    </div>
  );
}

/** Visible progress line (what is being looked up) above a skeleton. */
function LoadingBlock({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div role="status" className="flex w-full flex-col gap-2">
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <Spinner className="size-3.5" />
        {label}
      </p>
      {children}
    </div>
  );
}

/** "Searching products for "mug" in Mugs…" from a (possibly partial) input. */
function searchLabel(input?: { query?: string; category?: string; page?: number }) {
  const what = input?.query ? `Searching products for "${input.query}"` : "Browsing products";
  const where = input?.category ? ` in ${categoryLabel(input.category)}` : "";
  const page = input?.page && input.page > 1 ? ` (page ${input.page})` : "";
  return `${what}${where}${page}…`;
}

function FilterChip({
  children,
  onClick,
  disabled,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="h-7 rounded-full px-3 text-xs"
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

// ---------------------------------------------------------------------------
// Product search results
// ---------------------------------------------------------------------------

function searchHref(query?: string, category?: string) {
  const qs = new URLSearchParams();
  if (query) qs.set("q", query);
  if (category) qs.set("category", category);
  const str = qs.toString();
  return str ? `/search?${str}` : "/search";
}

function categoryLabel(slug: string) {
  const words = slug.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Category chips for narrowing search results. A click sends a follow-up
 * message, so the agent re-runs searchProducts with the category and the
 * narrowing stays part of the conversation.
 */
function CategoryFilters({
  products,
  query,
  onFilter,
  disabled,
}: {
  products: { category: string }[];
  query?: string;
  onFilter: (message: string) => void;
  disabled?: boolean;
}) {
  const counts = new Map<string, number>();
  for (const p of products) counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
  const forQuery = query ? ` matching "${query}"` : "";

  if (counts.size < 2) return null;

  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Narrow results by category">
      {[...counts.entries()].map(([slug, n]) => (
        <FilterChip
          key={slug}
          disabled={disabled}
          onClick={() => onFilter(`Show only ${categoryLabel(slug)}${forQuery} (category: ${slug})`)}
        >
          {categoryLabel(slug)} <span className="text-muted-foreground">{n}</span>
        </FilterChip>
      ))}
    </div>
  );
}

export function AgentProductList({
  invocation,
  onFilter,
  disabled,
}: {
  invocation: SearchProductsInvocation;
  /** Sends a follow-up chat message; omit to hide the filter chips. */
  onFilter?: (message: string) => void;
  disabled?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  if (isRunning(invocation.state)) {
    return (
      <LoadingBlock label={searchLabel(invocation.input)}>
        <div className="flex flex-col gap-2">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center gap-3 rounded-lg border p-2">
              <Skeleton className="size-14 rounded-md" />
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton className="h-3.5 w-2/3" />
                <Skeleton className="h-3 w-1/4" />
              </div>
            </div>
          ))}
        </div>
      </LoadingBlock>
    );
  }
  if (invocation.state === "output-error") {
    return <ToolNotice>Product search didn&apos;t finish.</ToolNotice>;
  }
  if (invocation.state !== "output-available") return null;

  const output = invocation.output;
  const query = invocation.input.query;
  const category = invocation.input.category;
  if (!output.ok) {
    if ("invalidCategory" in output) {
      return (
        <ToolNotice
          action={
            onFilter && (
              <div className="flex flex-wrap gap-2" role="group" aria-label="Valid categories">
                {output.validCategories.map((slug) => (
                  <FilterChip
                    key={slug}
                    disabled={disabled}
                    onClick={() =>
                      onFilter(
                        `Show ${categoryLabel(slug)}${query ? ` matching "${query}"` : ""} (category: ${slug})`,
                      )
                    }
                  >
                    {categoryLabel(slug)}
                  </FilterChip>
                ))}
              </div>
            )
          }
        >
          There&apos;s no &ldquo;{category}&rdquo; category. Pick one of the store&apos;s categories:
        </ToolNotice>
      );
    }
    return <ToolNotice>Product search is unavailable right now. Please try again shortly.</ToolNotice>;
  }
  if (output.count === 0) {
    const page = invocation.input.page ?? 1;
    return (
      <ToolNotice
        action={
          onFilter &&
          category && (
            <FilterChip
              disabled={disabled}
              onClick={() =>
                onFilter(`Search all categories${query ? ` for "${query}"` : ""} (no category filter)`)
              }
            >
              Search all categories
            </FilterChip>
          )
        }
      >
        {page > 1
          ? "No more products to show."
          : `No products match${query ? ` "${query}"` : ""}${category ? ` in ${categoryLabel(category)}` : ""}.`}
      </ToolNotice>
    );
  }

  const shown = expanded ? output.products : output.products.slice(0, MAX_LIST_ITEMS);
  const hidden = output.products.length - shown.length;

  return (
    <div className="flex w-full flex-col gap-2">
      {onFilter && (
        <CategoryFilters
          products={output.products}
          query={query}
          onFilter={onFilter}
          disabled={disabled}
        />
      )}
      <ul className="flex flex-col gap-2" aria-label="Products found">
        {shown.map((p) => (
          <li key={p.id}>
            <Link
              href={p.url}
              className="group flex items-center gap-3 rounded-lg border border-border bg-card p-2 transition-colors hover:border-foreground/20 focus-visible:outline-2 focus-visible:outline-ring"
            >
              <div className="relative size-14 shrink-0 overflow-hidden rounded-md bg-secondary">
                {p.image && (
                  <Image
                    src={p.image}
                    alt=""
                    fill
                    sizes="56px"
                    className="object-cover transition-transform duration-300 group-hover:scale-105"
                  />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-foreground">{p.name}</p>
                <p className="text-xs capitalize text-muted-foreground">
                  {p.category.replace(/-/g, " ")}
                </p>
              </div>
              <span className="shrink-0 text-sm font-medium">
                {formatPrice(p.price, p.currency)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {hidden > 0 && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="self-start"
          onClick={() => setExpanded(true)}
        >
          Show {hidden} more
        </Button>
      )}
      {output.hasMore && (
        <Link
          href={searchHref(query, invocation.input.category)}
          className="self-start text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        >
          See all results
        </Link>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Single product details
// ---------------------------------------------------------------------------

function StockBadge({ stock }: { stock: { available: number; inStock: boolean; lowStock: boolean } | null }) {
  if (!stock) return <Badge variant="outline">Availability unknown</Badge>;
  if (!stock.inStock) return <Badge variant="destructive">Out of stock</Badge>;
  if (stock.lowStock) return <Badge variant="secondary">Only {stock.available} left</Badge>;
  return <Badge variant="secondary">In stock · {stock.available} available</Badge>;
}

export function AgentProductCard({ invocation }: { invocation: ProductDetailsInvocation }) {
  if (isRunning(invocation.state)) {
    return (
      <LoadingBlock
        label={
          invocation.input?.productId
            ? `Loading details for ${invocation.input.productId}…`
            : "Loading product details…"
        }
      >
        <div className="overflow-hidden rounded-lg border">
          <Skeleton className="aspect-[4/3] w-full rounded-none" />
          <div className="flex flex-col gap-2 p-4">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-3 w-1/4" />
            <Skeleton className="h-3 w-full" />
          </div>
        </div>
      </LoadingBlock>
    );
  }
  if (invocation.state === "output-error") {
    return <ToolNotice>Product details didn&apos;t load.</ToolNotice>;
  }
  if (invocation.state !== "output-available") return null;

  const output = invocation.output;
  if (!output.ok) {
    return (
      <ToolNotice>
        {output.notFound
          ? `We couldn't find a product called "${invocation.input.productId}".`
          : "Product details are unavailable right now. Please try again shortly."}
      </ToolNotice>
    );
  }
  return (
    <ProductDetails
      headingId={`agent-product-${invocation.toolCallId}`}
      product={output.product}
      stock={output.stock}
    />
  );
}

type DetailsOutput = Extract<NonNullable<ProductDetailsInvocation["output"]>, { ok: true }>;

function ProductDetails({
  headingId,
  product,
  stock,
}: {
  headingId: string;
  product: DetailsOutput["product"];
  stock: DetailsOutput["stock"];
}) {
  const { addToCart, openCart } = useCart();
  const [imageIndex, setImageIndex] = useState(0);
  const [quantity, setQuantity] = useState(1);

  const canBuy = stock?.inStock ?? false;
  // Quantity is capped by live stock, the only purchase option the store has.
  const maxQty = canBuy && stock ? Math.max(1, stock.available) : 1;
  const qty = Math.min(quantity, maxQty);
  const images = product.images.length > 0 ? product.images : product.image ? [product.image] : [];
  const mainImage = images[imageIndex] ?? images[0];

  const cartProduct: Product = {
    id: product.id,
    name: product.name,
    slug: product.slug,
    description: product.description,
    price: product.price,
    currency: product.currency,
    category: product.category,
    images: product.images,
    featured: product.featured,
    tags: product.tags,
    createdAt: product.createdAt,
  };

  return (
    <article
      className="w-full overflow-hidden rounded-lg border border-border bg-card"
      aria-labelledby={headingId}
    >
      <div className="relative aspect-[4/3] bg-secondary">
        {mainImage && (
          <Image
            src={mainImage}
            alt={product.name}
            fill
            sizes="(min-width: 768px) 28rem, 90vw"
            className="object-cover"
          />
        )}
      </div>
      {images.length > 1 && (
        <div className="flex gap-2 px-4 pt-3" role="group" aria-label="Product images">
          {images.map((src, i) => (
            <button
              key={src}
              type="button"
              onClick={() => setImageIndex(i)}
              aria-label={`Show image ${i + 1} of ${images.length}`}
              aria-pressed={i === imageIndex}
              className="relative size-12 overflow-hidden rounded-md border border-border bg-secondary aria-pressed:border-foreground"
            >
              <Image src={src} alt="" fill sizes="48px" className="object-cover" />
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-col gap-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 id={headingId} className="text-sm font-medium">
              {product.name}
            </h3>
            <Link
              href={searchHref(undefined, product.category)}
              className="text-xs capitalize text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            >
              {categoryLabel(product.category)}
            </Link>
          </div>
          <span className="shrink-0 text-sm font-medium">
            {formatPrice(product.price, product.currency)}
          </span>
        </div>
        <p className="text-sm text-muted-foreground">{product.description}</p>
        {product.tags.length > 0 && (
          <ul className="flex flex-wrap gap-1" aria-label="Tags">
            {product.tags.map((t) => (
              <li key={t}>
                <Badge variant="outline" className="font-normal">
                  {t}
                </Badge>
              </li>
            ))}
          </ul>
        )}

        <section
          className="flex flex-wrap items-center justify-between gap-3 border-t pt-3"
          aria-label="Options"
        >
          <StockBadge stock={stock} />
          {canBuy && (
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground" id={`${headingId}-qty`}>
                Qty
              </span>
              <div className="flex items-center gap-1" role="group" aria-labelledby={`${headingId}-qty`}>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="size-7"
                  onClick={() => setQuantity(Math.max(1, qty - 1))}
                  disabled={qty <= 1}
                  aria-label="Decrease quantity"
                >
                  <Minus className="size-3.5" />
                </Button>
                <span className="w-8 text-center text-sm font-medium tabular-nums" aria-live="polite">
                  {qty}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="size-7"
                  onClick={() => setQuantity(Math.min(maxQty, qty + 1))}
                  disabled={qty >= maxQty}
                  aria-label="Increase quantity"
                >
                  <Plus className="size-3.5" />
                </Button>
              </div>
            </div>
          )}
        </section>

        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={!canBuy}
            onClick={() => {
              addToCart(cartProduct, qty);
              openCart();
            }}
          >
            <ShoppingCart className="size-4" aria-hidden="true" />
            {canBuy
              ? `Add ${qty > 1 ? `${qty} ` : ""}to cart · ${formatPrice(product.price * qty, product.currency)}`
              : "Unavailable"}
          </Button>
          <Button size="sm" variant="outline" asChild>
            <Link href={product.url}>View product</Link>
          </Button>
        </div>
      </div>
    </article>
  );
}

// ---------------------------------------------------------------------------
// Category tiles
// ---------------------------------------------------------------------------

const CATEGORY_ICONS: Record<string, LucideIcon> = {
  bottles: Milk,
  cups: CupSoda,
  mugs: Coffee,
  desk: Monitor,
  stationery: NotebookPen,
  accessories: Package,
  bags: Backpack,
  hats: GraduationCap,
  "t-shirts": Shirt,
  hoodies: Shirt,
  socks: Footprints,
  tech: Cpu,
  books: BookOpen,
};

export function AgentCategoryTiles({ invocation }: { invocation: GetAllCategoriesInvocation }) {
  if (isRunning(invocation.state)) {
    return (
      <LoadingBlock label="Loading categories…">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-20 rounded-lg" />
          ))}
        </div>
      </LoadingBlock>
    );
  }
  if (invocation.state === "output-error") {
    return <ToolNotice>Categories didn&apos;t load.</ToolNotice>;
  }
  if (invocation.state !== "output-available") return null;

  const output = invocation.output;
  if (!output.ok) {
    return <ToolNotice>Categories are unavailable right now. Please try again shortly.</ToolNotice>;
  }
  const categories = output.categories.filter((c) => c.productCount > 0);
  if (categories.length === 0) return <ToolNotice>The store has no categories with products right now.</ToolNotice>;

  return (
    <ul className="grid w-full grid-cols-2 gap-2 sm:grid-cols-3" aria-label="Shop by category">
      {categories.map((c) => {
        const Icon = CATEGORY_ICONS[c.slug] ?? Package;
        return (
          <li key={c.slug}>
            <Link
              href={`/search?category=${encodeURIComponent(c.slug)}`}
              className="flex h-full flex-col gap-2 rounded-lg border border-border bg-card p-3 transition-colors hover:border-foreground/20 hover:bg-secondary focus-visible:outline-2 focus-visible:outline-ring"
            >
              <Icon className="size-5 text-muted-foreground" aria-hidden="true" />
              <span className="text-sm font-medium leading-tight">{c.name}</span>
              <span className="text-xs text-muted-foreground">
                {c.productCount} {c.productCount === 1 ? "item" : "items"}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Orders and returns
// ---------------------------------------------------------------------------

const dateFormat = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: "UTC",
});

function formatDate(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : dateFormat.format(d);
}

type Tone = "success" | "warning" | "danger" | "neutral";

// Soft tinted badges with dark text: readable (WCAG AA) in light and dark mode.
const TONE_CLASSES: Record<Tone, string> = {
  success:
    "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300",
  warning:
    "border-orange-200 bg-orange-50 text-orange-800 dark:border-orange-500/30 dark:bg-orange-500/15 dark:text-orange-300",
  danger:
    "border-red-200 bg-red-50 text-red-800 dark:border-red-500/30 dark:bg-red-500/15 dark:text-red-300",
  neutral: "",
};

/** Tinted callout box for a warning (recoverable) or an error (final). */
function ToneCallout({
  tone,
  title,
  children,
}: {
  tone: "warning" | "danger";
  title: string;
  children?: React.ReactNode;
}) {
  const Icon = tone === "warning" ? TriangleAlert : AlertCircle;
  return (
    <div
      className={cn("mb-3 flex gap-2.5 rounded-md border p-3 text-xs", TONE_CLASSES[tone])}
      role={tone === "danger" ? "alert" : undefined}
    >
      <Icon className="mt-px size-4 shrink-0" aria-hidden="true" />
      <div className="flex min-w-0 flex-col items-start gap-2">
        <p className="font-medium leading-4">{title}</p>
        {children}
      </div>
    </div>
  );
}

function ToneBadge({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return (
    <Badge variant={tone === "neutral" ? "secondary" : "outline"} className={TONE_CLASSES[tone]}>
      {children}
    </Badge>
  );
}

const STATUS_TONES: Record<string, Tone> = {
  fulfilled: "success",
  delivered: "success",
  completed: "success",
  approved: "success",
  refunded: "success",
  pending: "warning",
  processing: "warning",
  shipped: "warning",
  in_transit: "warning",
  requested: "warning",
  received: "warning",
  cancelled: "danger",
  rejected: "danger",
  declined: "danger",
  failed: "danger",
};

/** Order or return status from the store: green done, orange in progress, red stopped. */
function StatusBadge({ status }: { status: string }) {
  const label = status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, " ");
  return <ToneBadge tone={STATUS_TONES[status.toLowerCase()] ?? "neutral"}>{label}</ToneBadge>;
}

type LineItem = {
  productId: string;
  name: string;
  slug: string | null;
  image: string | null;
  quantity: number;
  lineTotal?: number;
};

function LineItems({ items, currency, label }: { items: LineItem[]; currency?: string; label: string }) {
  return (
    <ul className="flex flex-col gap-2" aria-label={label}>
      {items.map((item) => {
        const body = (
          <>
            <div className="relative size-10 shrink-0 overflow-hidden rounded-md bg-secondary">
              {item.image && <Image src={item.image} alt="" fill sizes="40px" className="object-cover" />}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm">{item.name}</p>
              <p className="text-xs text-muted-foreground">Qty {item.quantity}</p>
            </div>
            {item.lineTotal !== undefined && currency && (
              <span className="shrink-0 text-sm">{formatPrice(item.lineTotal, currency)}</span>
            )}
          </>
        );
        return (
          <li key={item.productId}>
            {item.slug ? (
              <Link
                href={`/products/${item.slug}`}
                className="flex items-center gap-3 rounded-md transition-colors hover:bg-secondary focus-visible:outline-2 focus-visible:outline-ring"
              >
                {body}
              </Link>
            ) : (
              <div className="flex items-center gap-3">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function CardSkeleton({ label }: { label: string }) {
  return (
    <LoadingBlock label={label}>
      <div className="flex flex-col gap-3 rounded-lg border p-4">
        <Skeleton className="h-4 w-1/3" />
        {[0, 1].map((i) => (
          <div key={i} className="flex items-center gap-3">
            <Skeleton className="size-10 rounded-md" />
            <Skeleton className="h-3.5 flex-1" />
          </div>
        ))}
        <Skeleton className="h-3.5 w-1/2" />
      </div>
    </LoadingBlock>
  );
}

export function AgentOrderCard({ invocation }: { invocation: OrderDetailsInvocation }) {
  if (isRunning(invocation.state)) {
    const id = invocation.input?.orderId;
    return <CardSkeleton label={id ? `Looking up order ${id}…` : "Looking up your order…"} />;
  }
  if (invocation.state === "output-error") {
    return <ToolNotice>The order lookup didn&apos;t finish.</ToolNotice>;
  }
  if (invocation.state !== "output-available") return null;

  const output = invocation.output;
  if (!output.ok) {
    return (
      <ToolNotice>
        {output.notFound
          ? `No order found with ID ${invocation.input.orderId}.`
          : "Order lookup is unavailable right now."}
      </ToolNotice>
    );
  }

  const { order } = output;
  const headingId = `agent-order-${invocation.toolCallId}`;
  return (
    <article className="w-full rounded-lg border border-border bg-card p-4" aria-labelledby={headingId}>
      <header className="mb-3 flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <Receipt className="size-4 text-muted-foreground" aria-hidden="true" />
          <div>
            <h3 id={headingId} className="text-sm font-medium">
              Order {order.id}
            </h3>
            <p className="text-xs text-muted-foreground">Placed {formatDate(order.createdAt)}</p>
          </div>
        </div>
        <StatusBadge status={order.status} />
      </header>
      <LineItems items={order.items} currency={order.currency} label={`Items in order ${order.id}`} />
      <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 border-t pt-3 text-sm">
        <dt className="text-muted-foreground">Subtotal</dt>
        <dd className="text-right">{formatPrice(order.subtotal, order.currency)}</dd>
        <dt className="text-muted-foreground">Tax</dt>
        <dd className="text-right">{formatPrice(order.tax, order.currency)}</dd>
        <dt className="font-medium">Total</dt>
        <dd className="text-right font-medium">{formatPrice(order.total, order.currency)}</dd>
      </dl>
    </article>
  );
}

const RETURN_STEPS: [ReturnFlowStep, string][] = [
  ["orderFound", "Order found"],
  ["customerNotified", "Customer notified"],
  ["refundPreauthorized", "Refund pre-authorized"],
  ["returnFiled", "Return filed"],
];

const RETURN_POLL_MS = 1500;
const RETURN_POLL_LIMIT = 80; // about 2 minutes

/**
 * Follows a return workflow run in the background. Never blocks the chat:
 * the card polls /api/returns/[runId] until the run has a result or a step
 * is waiting for Retry. Retry resumes the same run, then polling restarts.
 */
function useReturnStatus(runId: string | undefined) {
  const [status, setStatus] = useState<ReturnStatus | { state: "unknown" | "missing" } | null>(null);
  const [pollRound, setPollRound] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  // The pause already retried: until the run reports its resume, a poll can
  // still see that pause, and must keep polling instead of showing it again.
  const retriedRound = useRef(0);

  const retry = async () => {
    if (!runId || retrying || status?.state !== "paused") return;
    setRetrying(true);
    setRetryError(null);
    try {
      const res = await fetch(`/api/returns/${encodeURIComponent(runId)}/retry`, { method: "POST" });
      if (!res.ok) throw new Error();
      retriedRound.current = status.round;
      setStatus({ state: "processing", completed: status.completed });
      setPollRound((n) => n + 1);
    } catch {
      setRetryError("We couldn't retry right now. Please try again in a moment.");
    } finally {
      setRetrying(false);
    }
  };

  useEffect(() => {
    if (!runId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let polls = 0;

    const poll = async () => {
      polls += 1;
      try {
        const res = await fetch(`/api/returns/${encodeURIComponent(runId)}`, { cache: "no-store" });
        if (res.status === 404) {
          // The run is no longer stored (e.g. local dev data was cleared).
          if (!cancelled) setStatus({ state: "missing" });
          return;
        }
        if (res.ok) {
          const next = (await res.json()) as ReturnStatus;
          if (cancelled) return;
          const stalePause = next.state === "paused" && next.round <= retriedRound.current;
          if (!stalePause) {
            setStatus(next);
            if (next.state !== "processing") return;
          }
        }
      } catch {
        // Network blip: keep polling.
      }
      if (cancelled) return;
      if (polls >= RETURN_POLL_LIMIT) setStatus({ state: "unknown" });
      else timer = setTimeout(poll, RETURN_POLL_MS);
    };
    poll();

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [runId, pollRound]);

  return { status, retry, retrying, retryError };
}

export function AgentReturnCard({ invocation }: { invocation: ReturnOrderInvocation }) {
  const output = invocation.state === "output-available" ? invocation.output : undefined;
  // If this order already had a return in progress, follow that one.
  const [followRunId, setFollowRunId] = useState<string>();
  // A request for an order whose return is still running starts nothing new:
  // the tool answers with that return's run, which this card follows.
  const alreadyInProgress = output && !output.ok && "alreadyInProgress" in output;
  const ownRunId = output?.ok || alreadyInProgress ? output.runId : undefined;
  const { status, retry, retrying, retryError } = useReturnStatus(followRunId ?? ownRunId);
  const duplicateOf =
    status?.state === "done" && !status.result.ok ? status.result.duplicateOf : undefined;
  useEffect(() => {
    if (duplicateOf) setFollowRunId(duplicateOf);
  }, [duplicateOf]);

  if (isRunning(invocation.state)) {
    const id = invocation.input?.orderId;
    return <CardSkeleton label={id ? `Filing the return for order ${id}…` : "Filing your return…"} />;
  }
  if (invocation.state === "output-error") {
    return <ToolNotice>The return wasn&apos;t filed. Please try again.</ToolNotice>;
  }
  if (!output) return null;
  if (!output.ok && !alreadyInProgress) {
    return <ToolNotice>The return wasn&apos;t filed: {output.error}</ToolNotice>;
  }
  // Also when the workflow itself found the return already running.
  const showDuplicateWarning = alreadyInProgress || Boolean(followRunId);

  const headingId = `agent-return-${invocation.toolCallId}`;
  const result = status?.state === "done" && !duplicateOf ? status.result : null;
  const filed = result?.ok ? result.return : null;
  const completed: ReturnFlowStep[] = result
    ? result.ok
      ? RETURN_STEPS.map(([step]) => step)
      : result.completed
    : status?.state === "processing" || status?.state === "paused"
      ? status.completed
      : [];
  const paused = status?.state === "paused" ? status : null;
  const processing = !status || status.state === "processing";
  const failure =
    result && !result.ok
      ? result.error
      : status?.state === "failed"
        ? status.error
        : null;

  return (
    <article className="w-full rounded-lg border border-border bg-card p-4" aria-labelledby={headingId}>
      <header className="mb-3 flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <RotateCcw className="size-4 text-muted-foreground" aria-hidden="true" />
          <div>
            <h3 id={headingId} className="text-sm font-medium">
              {failure
                ? "Return couldn't be completed"
                : paused
                  ? "Return needs a retry"
                  : "Return filed"}
            </h3>
            <p className="text-xs text-muted-foreground">
              Order {output.orderId}
              {filed ? ` · ${formatDate(filed.createdAt)}` : ""}
            </p>
          </div>
        </div>
        {filed ? (
          <ToneBadge tone="success">Completed</ToneBadge>
        ) : failure ? (
          <ToneBadge tone="danger">Declined</ToneBadge>
        ) : paused ? (
          <ToneBadge tone="warning">Needs retry</ToneBadge>
        ) : status?.state === "missing" ? (
          <ToneBadge tone="neutral">Status unavailable</ToneBadge>
        ) : status?.state === "unknown" ? (
          <ToneBadge tone="warning">Still processing</ToneBadge>
        ) : (
          <ToneBadge tone="warning">Processing</ToneBadge>
        )}
      </header>

      {showDuplicateWarning && (
        <ToneCallout
          tone="warning"
          title={`Order ${output.orderId} already had a return in progress.`}
        >
          <p className="opacity-90">Nothing new was filed. This card shows that return.</p>
        </ToneCallout>
      )}

      <div role="status" aria-live="polite">
        {processing && (
          <p className="mb-3 flex items-center gap-2 text-xs text-muted-foreground">
            <Spinner className="size-3.5" />
            We&apos;re processing your return in the background. You can keep shopping.
          </p>
        )}
        {status?.state === "missing" && (
          <p className="mb-3 text-xs text-muted-foreground">
            This return&apos;s progress can&apos;t be shown anymore.
          </p>
        )}
        {status?.state === "unknown" && (
          <p className="mb-3 text-xs text-muted-foreground">
            Your return is still processing. Check back later for its status.
          </p>
        )}
        {failure && <ToneCallout tone="danger" title={failure} />}
        {paused && (
          <ToneCallout tone="warning" title={paused.error}>
            <p className="opacity-90">
              Retrying continues from this step. Completed steps won&apos;t be repeated.
            </p>
            <Button
              size="sm"
              variant="outline"
              className="h-7 border-current/30 bg-background text-xs text-foreground"
              onClick={retry}
              disabled={retrying}
            >
              {retrying ? (
                <Spinner className="size-3.5" />
              ) : (
                <RotateCcw className="size-3.5" aria-hidden="true" />
              )}
              {retrying ? "Retrying…" : "Retry"}
            </Button>
            {retryError && <p className="font-medium">{retryError}</p>}
          </ToneCallout>
        )}
      </div>

      <ul className="mb-3 flex flex-col gap-1 text-xs text-muted-foreground" aria-label="Return progress">
        {RETURN_STEPS.map(([step, label]) => {
          const done = completed.includes(step);
          return (
            <li key={step} className="flex items-center gap-2">
              {paused?.step === step ? (
                <TriangleAlert className="size-3.5 text-orange-600 dark:text-orange-400" aria-hidden="true" />
              ) : (
                <CircleCheck
                  className={done ? "size-3.5 text-foreground" : "size-3.5 opacity-40"}
                  aria-hidden="true"
                />
              )}
              {label}
              <span className="sr-only">
                {done ? "(done)" : paused?.step === step ? "(failed)" : "(not done)"}
              </span>
            </li>
          );
        })}
      </ul>

      {filed && result?.ok && (
        <>
          <LineItems items={filed.items} label="Items being returned" />
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-t pt-3 text-sm">
            <dt className="text-muted-foreground">Reason</dt>
            <dd className="text-right">{filed.reason}</dd>
            <dt className="text-muted-foreground">Return ID</dt>
            <dd className="break-all text-right font-mono text-xs leading-5">{filed.id}</dd>
          </dl>
          <p className="mt-3 flex items-start gap-2 text-xs text-muted-foreground">
            <CircleCheck className="mt-px size-3.5 shrink-0" aria-hidden="true" />
            Refund of {formatPrice(result.refund.amount, result.refund.currency)} pre-authorized.
          </p>
        </>
      )}
      {!filed && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-t pt-3 text-sm">
          <dt className="text-muted-foreground">Reason</dt>
          <dd className="text-right">{output.reason}</dd>
        </dl>
      )}
    </article>
  );
}
