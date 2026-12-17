import { tool } from "ai";
import { z } from "zod";
import {
  ApiRequestError,
  createReturn,
  getCategories,
  getOrder,
  getProductById,
  getProductStock,
  getProducts,
  notifyReturnInProcess,
  preauthorizeRefund,
} from "@/lib/api";
import type { Order, OrderItem, Product, RefundPreauthorization, Return } from "@/lib/types";

/**
 * Shopping agent tools. Every tool:
 * - validates its input with zod (the model sees the schema and descriptions),
 * - calls the server-only store API helpers (the bypass secret never leaves
 *   the server and is never part of a tool result),
 * - returns `{ ok: false, error }` with a short, customer-safe message instead
 *   of throwing, so the agent can explain failures instead of inventing results.
 */

type ToolError = { ok: false; error: string; notFound?: boolean };

function toToolError(err: unknown, what: string): ToolError {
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

export function summarizeOrder(order: Order) {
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
export const selectReturnItems = tool({
  description:
    "Show the customer a form to choose which items of an order to return, how many, and why. Call after getOrderDetails succeeded for that order, unless the customer already named the items and reason. The result is the customer's selection, or submitted: false if they cancelled.",
  inputSchema: z.object({ orderId: orderIdSchema }),
  outputSchema: z.object({
    submitted: z.boolean(),
    orderId: z.string(),
    items: z.array(z.object({ productId: z.string(), quantity: z.number().int().min(1) })),
    reason: z.string(),
  }),
});

export const returnOrder = tool({
  description:
    "Return an order: looks up the order, notifies the customer, pre-authorizes the refund, and files the return. Needs the order ID and the return reason. Returns the whole order unless specific items are given. Only call once the customer has confirmed (or submitted the return form).",
  inputSchema: z.object({
    orderId: orderIdSchema,
    reason: z
      .string()
      .trim()
      .min(5, "Please give a short reason for the return.")
      .max(500)
      .describe("The customer's reason for the return, in their words."),
    items: z
      .array(
        z.object({
          productId: z.string().trim().min(1).max(100),
          quantity: z.number().int().min(1).max(100),
        }),
      )
      .min(1)
      .max(50)
      .optional()
      .describe("Specific items to return. Omit to return every item in the order."),
  }),
  execute: async ({ orderId, reason, items }) => {
    let order: Order;
    try {
      order = await getOrder(orderId);
    } catch (err) {
      return toToolError(err, `Order ${orderId}`);
    }

    if (order.status === "cancelled" || order.status === "pending") {
      return {
        ok: false as const,
        error: `Order ${orderId} is ${order.status}, so it can't be returned.`,
      };
    }

    // Validate requested items against what was actually ordered.
    const ordered = new Map(order.items.map((i) => [i.productId, i.quantity]));
    const toReturn =
      items ?? order.items.map((i) => ({ productId: i.productId, quantity: i.quantity }));
    for (const item of toReturn) {
      const max = ordered.get(item.productId);
      if (max === undefined) {
        return { ok: false as const, error: `Product ${item.productId} is not part of order ${orderId}.` };
      }
      if (item.quantity > max) {
        return {
          ok: false as const,
          error: `Order ${orderId} only has ${max} of ${item.productId}; can't return ${item.quantity}.`,
        };
      }
    }

    const isFullReturn = order.items.every(
      (o) => toReturn.find((r) => r.productId === o.productId)?.quantity === o.quantity,
    );

    // Store-service sequence: notify the customer, pre-authorize the refund,
    // then file the return. Each step must succeed before the next runs, and
    // a failure is reported as-is rather than as a filed return.
    try {
      await notifyReturnInProcess(order.id);
    } catch (err) {
      return toToolError(err, "Notifying the customer");
    }

    let refund: RefundPreauthorization;
    try {
      refund = await preauthorizeRefund(order.id);
    } catch (err) {
      const e = toToolError(err, "Pre-authorizing the refund");
      return { ...e, error: `${e.error} The return was not filed.` };
    }

    let filed: Return;
    try {
      filed = await createReturn({ orderId: order.id, items: toReturn, reason });
    } catch (err) {
      const e = toToolError(err, "Filing the return");
      return {
        ...e,
        error: `${e.error} The refund was pre-authorized, but the return was not filed.`,
      };
    }

    const products = new Map(
      (order.items as OrderItemWithProduct[]).map((i) => [i.productId, i.product]),
    );
    return {
      ok: true as const,
      steps: { orderFound: true, customerNotified: true, refundPreauthorized: true, returnFiled: true },
      return: {
        id: filed.id,
        orderId: filed.orderId,
        status: filed.status,
        items: filed.items.map((i) => {
          const product = products.get(i.productId);
          return {
            ...i,
            name: product?.name ?? i.productId,
            slug: product?.slug ?? null,
            image: product?.images[0] ?? null,
          };
        }),
        reason: filed.reason,
        createdAt: filed.createdAt,
      },
      // The pre-authorization covers the whole order, so only quote an amount
      // when the whole order is being returned.
      refund: isFullReturn
        ? { preauthorized: true, amount: refund.amount, currency: refund.currency }
        : {
            preauthorized: true,
            note: "The refund amount will be confirmed when the return is processed.",
          },
    };
  },
});

export const shoppingTools = {
  searchProducts,
  getAllCategories,
  getProductDetails,
  getOrderDetails,
  selectReturnItems,
  returnOrder,
};
