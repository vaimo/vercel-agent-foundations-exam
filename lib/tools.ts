import { tool } from "ai";
import { z } from "zod";
import { getStepMetadata } from "workflow";
import { start } from "workflow/api";
import {
  ApiRequestError,
  getCategories,
  getOrder,
  getProductById,
  getProductStock,
  getProducts,
} from "@/lib/api";
import type { Order, OrderItem, Product } from "@/lib/types";
import { returnFlow } from "@/lib/workflows/return-flow";
import { activeReturnRunId } from "@/lib/workflows/return-status";

/**
 * Shopping agent tools. Every tool:
 * - validates its input with zod (the model sees the schema and descriptions),
 * - calls the server-only store API helpers (the bypass secret never leaves
 *   the server and is never part of a tool result),
 * - returns `{ ok: false, error }` with a short, customer-safe message instead
 *   of throwing, so the agent can explain failures instead of inventing results,
 * - runs as a durable workflow step ("use step"): its result is recorded in the
 *   chat run, and transient store errors are retried before giving up.
 */

type ToolError = { ok: false; error: string; notFound?: boolean };

/**
 * Network errors, 5xx and 429 may pass: throw them while the step has
 * attempts left, so the workflow retries the tool call. On the last attempt
 * (or for errors retrying can't fix) the tool answers with a safe error.
 */
function retryIfTransient(err: unknown, what: string) {
  const transient =
    !(err instanceof ApiRequestError) || err.status >= 500 || err.status === 429;
  if (!transient) return;
  let attempt: number, maxAttempts: number;
  try {
    ({ attempt, maxAttempts } = getStepMetadata());
  } catch {
    return; // not running as a workflow step
  }
  if (attempt < maxAttempts) {
    console.log(`[tools] ${what} failed (attempt ${attempt}/${maxAttempts}); retrying`);
    throw err;
  }
}

function toToolError(err: unknown, what: string): ToolError {
  retryIfTransient(err, what);
  if (err instanceof ApiRequestError) {
    if (err.status === 404) {
      return { ok: false, notFound: true, error: `${what} was not found.` };
    }
    if (err.status === 400 || err.status === 422 || err.status === 409) {
      // Validation/business-rule messages from the store API are safe to relay.
      return { ok: false, error: err.message };
    }
  }
  console.error(`[tools] ${what} failed:`, err);
  return {
    ok: false,
    error: "The store service is unavailable right now. Please try again shortly.",
  };
}

function summarizeProduct(p: Product) {
  return {
    id: p.id,
    slug: p.slug,
    name: p.name,
    description: p.description,
    price: p.price,
    currency: p.currency,
    category: p.category,
    image: p.images[0] ?? null,
    url: `/products/${p.slug}`,
  };
}

// The order API embeds the product on each line; the shared type omits it.
type OrderItemWithProduct = OrderItem & { product?: Product };

function summarizeOrder(order: Order) {
  return {
    id: order.id,
    status: order.status,
    createdAt: order.createdAt,
    currency: order.currency,
    subtotal: order.subtotal,
    tax: order.tax,
    total: order.total,
    // Customer email is deliberately left out: the chat is anonymous.
    items: (order.items as OrderItemWithProduct[]).map((i) => ({
      productId: i.productId,
      name: i.product?.name ?? i.productId,
      slug: i.product?.slug ?? null,
      image: i.product?.images[0] ?? null,
      quantity: i.quantity,
      unitPrice: i.unitPrice,
      lineTotal: i.lineTotal,
    })),
  };
}

const orderIdSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, "Order IDs contain only letters, numbers, - and _.")
  .describe("The order ID exactly as the customer gave it, e.g. 11111.");

type CategoryResolution =
  | { status: "found"; slug: string }
  | { status: "unknown"; valid: string[] }
  | { status: "unverified" };

async function resolveCategory(input: string): Promise<CategoryResolution> {
  let categories;
  try {
    categories = await getCategories({ fresh: true });
  } catch {
    return { status: "unverified" };
  }
  const needle = input.trim().toLowerCase();
  const match = categories.find(
    (c) => c.slug.toLowerCase() === needle || c.name.toLowerCase() === needle,
  );
  return match
    ? { status: "found", slug: match.slug }
    : { status: "unknown", valid: categories.map((c) => c.slug) };
}

export const searchProducts = tool({
  description:
    "Search the store catalog. Use for any question about what the store sells, recommendations, or finding a product by name, type, or color. Returns product summaries (prices in integer cents).",
  inputSchema: z.object({
    query: z
      .string()
      .trim()
      .max(100)
      .optional()
      .describe("Free-text search terms, e.g. 'hoodie' or 'water bottle'. Omit to browse."),
    category: z
      .string()
      .trim()
      .max(50)
      .optional()
      .describe("Category slug or name (e.g. 'mugs' or 'T-Shirts'); checked against the store's live categories. Only set when the customer clearly wants one category."),
    limit: z.number().int().min(1).max(20).default(8),
    page: z
      .number()
      .int()
      .min(1)
      .max(50)
      .default(1)
      .describe("Results page, starting at 1. Use page 2, 3, … to keep browsing when hasMore is true."),
  }),
  execute: async ({ query, category: rawCategory, limit, page }) => {
    "use step";
    let category = rawCategory || undefined;
    if (category) {
      // Only filter by categories that exist in the store right now. Accept
      // the slug or the display name ("T-Shirts" -> "t-shirts").
      const resolved = await resolveCategory(category);
      if (resolved.status === "unknown") {
        return {
          ok: false as const,
          invalidCategory: true,
          error: `There is no "${category}" category. Valid categories: ${resolved.valid.join(", ")}.`,
          validCategories: resolved.valid,
        };
      }
      if (resolved.status === "found") category = resolved.slug;
      // status "unverified": the category list is unavailable; let the
      // catalog API decide rather than failing the whole search.
    }
    try {
      // Fetch everything up to the end of the requested page plus one row,
      // then slice the page out; the extra row tells us whether more exist.
      const upTo = await getProducts({
        search: query || undefined,
        category: category || undefined,
        limit: Math.min(page * limit + 1, 100),
      });
      const rows = upTo.slice((page - 1) * limit);
      const products = rows.slice(0, limit);
      return {
        ok: true as const,
        count: products.length,
        page,
        hasMore: rows.length > limit,
        products: products.map(summarizeProduct),
      };
    } catch (err) {
      return toToolError(err, "The product search");
    }
  },
});

export const getAllCategories = tool({
  description:
    "List the store's product categories with product counts. Use to answer what kinds of products exist and to find a valid category slug before searchProducts.",
  inputSchema: z.object({}),
  execute: async () => {
    "use step";
    try {
      const categories = await getCategories({ fresh: true });
      return {
        ok: true as const,
        categories: categories.map((c) => ({ slug: c.slug, name: c.name, productCount: c.productCount })),
      };
    } catch (err) {
      return toToolError(err, "The category list");
    }
  },
});

export const getProductDetails = tool({
  description:
    "Get full details and live stock for one product by ID or slug (from searchProducts). Use when the customer asks about a specific item: description, price, images, tags, or availability.",
  inputSchema: z.object({
    productId: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .describe("The product id or slug, e.g. 'hoodie_001' or 'black-pullover-hoodie'."),
  }),
  execute: async ({ productId }) => {
    "use step";
    try {
      const product = await getProductById(productId);
      // Stock is best-effort: product facts are still useful if it fails.
      const stock = await getProductStock(product.id).catch(() => null);
      return {
        ok: true as const,
        product: {
          ...summarizeProduct(product),
          images: product.images,
          tags: product.tags,
          featured: product.featured,
          createdAt: product.createdAt,
        },
        stock: stock
          ? { available: stock.stock, inStock: stock.inStock, lowStock: stock.lowStock }
          : null,
      };
    } catch (err) {
      return toToolError(err, `Product "${productId}"`);
    }
  },
});

export const getOrderDetails = tool({
  description:
    "Look up an order by its ID: status, date, items, and totals (integer cents). Use before discussing or returning an order. Never guess order contents.",
  inputSchema: z.object({ orderId: orderIdSchema }),
  execute: async ({ orderId }) => {
    "use step";
    try {
      return { ok: true as const, order: summarizeOrder(await getOrder(orderId)) };
    } catch (err) {
      return toToolError(err, `Order ${orderId}`);
    }
  },
});

/**
 * Client-side (human-in-the-loop) tool: it has no `execute`, so the agent
 * pauses while the chat shows a return form. The shopper's selection comes
 * back as this tool's output via `addToolOutput`, and the agent resumes.
 */
export const openReturnForm = tool({
  description:
    "Show the customer a return form with an order ID field and a reason dropdown. Use when the customer wants to return an order. Pass orderId only if the customer already gave it, to prefill the field. The result is what they submitted, or submitted: false if they cancelled.",
  inputSchema: z.object({
    orderId: orderIdSchema.optional().describe("Order ID to prefill, only if the customer already gave it."),
  }),
  outputSchema: z.object({
    submitted: z.boolean(),
    orderId: z.string(),
    reason: z.string(),
  }),
});

export const returnOrder = tool({
  description:
    "Return an order: starts the store's return process for all of its items (order lookup, customer notification, refund pre-authorization, filing the return). Needs the order ID and the return reason. Only call once the customer has submitted the return form or clearly confirmed in chat.",
  inputSchema: z.object({
    orderId: orderIdSchema,
    reason: z
      .string()
      .trim()
      .min(5, "Please give a short reason for the return.")
      .max(500)
      .describe("The customer's reason for the return, in their words."),
  }),
  execute: async ({ orderId, reason }) => {
    "use step";
    // The return runs as its own durable workflow (lib/workflows/return-flow.ts):
    // its steps retry on failure and survive restarts, and the chat doesn't
    // wait for them. The tool answers as soon as the run has started; the
    // return card follows the run's progress via /api/returns/[runId].
    try {
      // One return per order at a time: if one is still running, don't start
      // another (it would notify the customer and pre-authorize the refund
      // again). The card follows the existing return instead. returnFlow
      // also checks this itself, in case two calls race.
      const active = await activeReturnRunId(orderId);
      if (active) {
        console.log(`[returnOrder] order ${orderId} already has return ${active} in progress`);
        return {
          ok: false as const,
          alreadyInProgress: true as const,
          runId: active,
          orderId,
          reason,
          error: `A return for order ${orderId} is already in progress.`,
        };
      }

      const run = await start(returnFlow, [orderId, reason]);
      console.log(`[returnOrder] return workflow ${run.runId} started for order ${orderId}`);
      return { ok: true as const, runId: run.runId, orderId, reason };
    } catch (err) {
      console.error("[returnOrder] could not start the return workflow:", err);
      return {
        ok: false as const,
        error: "We couldn't start your return right now. Nothing was filed; please try again shortly.",
      };
    }
  },
});

export const shoppingTools = {
  searchProducts,
  getAllCategories,
  getProductDetails,
  getOrderDetails,
  openReturnForm,
  returnOrder,
};
