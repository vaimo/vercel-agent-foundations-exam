import { tool } from "ai";
import { getWorkflowMetadata } from "workflow";
import { z } from "zod";
import {
  getBackOfficeReturns,
  getBackOfficeSales,
  getBackOfficeStock,
  getBackOfficeSupportTickets,
  getCategories,
  getProducts,
} from "@/lib/api";
import type { Return, SupportTicket } from "@/lib/types";
import { retryIfTransient, toToolError } from "@/lib/tool-errors";
import { withRetryNotice } from "@/lib/step-retry-notice";
import { getAdminSandbox, runInSandbox, SANDBOX_HOME } from "@/lib/sandbox";
import { appendAdminMemory, MEMORY_KINDS, MEMORY_PATH } from "@/lib/admin-memory";

/**
 * Store admin agent tools. Admin-only: they are never given to the shopping
 * agent, and the admin chat route is behind the admin sign-in.
 *
 * Every tool:
 * - is read-only (GET requests to the back-office and catalog API); nothing
 *   here can change inventory, resolve tickets or issue refunds,
 * - validates its input with zod, including the API's own enums and limits,
 * - runs as a durable workflow step ("use step"), so transient store errors
 *   are retried and a finished call is never repeated,
 * - answers `{ ok: false, error }` instead of throwing, so the agent explains
 *   the failure instead of guessing.
 *
 * Money is integer cents, as the API returns it.
 */

const DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

const dateParam = (what: string) =>
  z
    .string()
    .regex(DATE, "Use YYYY-MM-DD or an ISO 8601 datetime")
    .refine((v) => !Number.isNaN(Date.parse(v)), "Not a real date")
    .optional()
    .describe(what);

const from = dateParam("Start of the range (YYYY-MM-DD or ISO 8601). Defaults to 30 days before `to`.");
const to = dateParam("End of the range (YYYY-MM-DD or ISO 8601). Defaults to now.");

function badRange(range: { from?: string; to?: string }) {
  if (range.from && range.to && Date.parse(range.from) > Date.parse(range.to)) {
    return { ok: false as const, error: "The start date is after the end date." };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Hand-off to the sandbox
// ---------------------------------------------------------------------------

const saveAs = z
  .string()
  .regex(/^[a-z0-9_-]{1,40}$/, "Lowercase letters, digits, - and _")
  .optional()
  .describe(
    "To compute with bash: also save the full result as JSON in the sandbox under this name. " +
      "The reply then gives its path and only the first rows.",
  );

const PREVIEW_ROWS = 10;

/**
 * Store data reaches the sandbox from the server, never by the model copying
 * JSON into a command: with `saveAs`, the full result is written to
 * data/<run ID>/<name>.json (fresh for every turn, so saved scripts always
 * work on current data) and the model gets the path plus a short preview.
 */
async function withSandboxCopy<R extends { ok: true }>(result: R, rowsKey: keyof R, name?: string) {
  if (!name) return result;
  const rows = result[rowsKey] as unknown[];
  const path = `data/${getWorkflowMetadata().workflowRunId}/${name}.json`;
  try {
    const sandbox = await getAdminSandbox();
    await sandbox.writeFiles([{ path: `${SANDBOX_HOME}/${path}`, content: JSON.stringify(result) }]);
  } catch (err) {
    // Retry the step (the read-only fetch runs again) while attempts remain;
    // then answer with the data and say it couldn't be saved.
    retryIfTransient(err, "saving to the sandbox");
    console.error("[admin-tools] saving to the sandbox failed:", err);
    return { ...result, savedTo: null, saveError: "Couldn't save this result to the sandbox." };
  }
  return {
    ...result,
    [rowsKey]: rows.slice(0, PREVIEW_ROWS),
    savedTo: `${SANDBOX_HOME}/${path}`,
    rowsSaved: rows.length,
    note: `Full result saved; showing the first ${Math.min(PREVIEW_ROWS, rows.length)} of ${rows.length} rows. JSON shape: { ok, meta, ${String(rowsKey)}: [...] }.`,
  };
}

// ---------------------------------------------------------------------------
// Back office
// ---------------------------------------------------------------------------

function summarizeTicket(t: SupportTicket) {
  // The customer's email is left out: the agent doesn't need it to analyse
  // tickets, and it keeps personal data out of the model's context.
  return {
    id: t.id,
    subject: t.subject,
    status: t.status,
    priority: t.priority,
    category: t.category,
    assignee: t.assignee,
    relatedOrderId: t.relatedOrderId,
    relatedReturnId: t.relatedReturnId,
    messagePreview: t.messagePreview,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    lastMessageAt: t.lastMessageAt,
  };
}

export const getSupportTickets = tool({
  description:
    "Read support tickets created in a date range (read-only). Filter by status, priority, category and assignee. " +
    "Returns the tickets plus meta (count and the date window actually used). " +
    "Use a higher limit (up to 500) when counting or comparing.",
  inputSchema: z.object({
    from,
    to,
    status: z.enum(["open", "pending", "resolved", "closed"]).optional(),
    priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
    category: z
      .enum(["shipping", "returns", "product_quality", "sizing", "billing", "payment", "account", "other"])
      .optional(),
    assignee: z
      .string()
      .trim()
      .min(1)
      .max(50)
      .regex(/^[a-z0-9._-]+$/i, "Staff username, e.g. alex")
      .optional()
      .describe("Staff username, e.g. `alex`. Unassigned tickets are excluded when set."),
    limit: z.number().int().min(1).max(500).optional().describe("1–500, default 25"),
    saveAs,
  }),
  execute: async ({ saveAs: name, ...input }, { toolCallId }) => {
    "use step";
    return withRetryNotice(toolCallId, "getSupportTickets", async () => {
      const invalid = badRange(input);
      if (invalid) return invalid;
      try {
        const { data, meta } = await getBackOfficeSupportTickets(input);
        return await withSandboxCopy(
          { ok: true as const, meta, tickets: data.map(summarizeTicket) },
          "tickets",
          name,
        );
      } catch (err) {
        return toToolError(err, "The support ticket list");
      }
    });
  },
});

function summarizeReturn(r: Return) {
  return {
    id: r.id,
    orderId: r.orderId,
    // Associated order (total in cents) when the store has it; historical
    // returns may have none.
    order: r.order ?? null,
    items: r.items,
    reason: r.reason,
    status: r.status,
    decision: r.decision,
    // Refund in cents; null until a refund is decided.
    refundAmount: r.refundAmount,
    notes: r.notes,
    createdAt: r.createdAt,
    processedAt: r.processedAt,
  };
}

export const getReturnsHistory = tool({
  description:
    "Read historical returns created in a date range (read-only), with the associated order and refund amount (cents). " +
    "Filter by status and decision. Returns the returns plus meta (count and the date window actually used). " +
    "Use a higher limit (up to 500) when counting or computing rates.",
  inputSchema: z.object({
    from,
    to,
    status: z.enum(["pending", "processing", "completed"]).optional(),
    decision: z.enum(["approved", "rejected", "needs_info"]).optional(),
    limit: z.number().int().min(1).max(500).optional().describe("1–500, default 25"),
    saveAs,
  }),
  execute: async ({ saveAs: name, ...input }, { toolCallId }) => {
    "use step";
    return withRetryNotice(toolCallId, "getReturnsHistory", async () => {
      const invalid = badRange(input);
      if (invalid) return invalid;
      try {
        const { data, meta } = await getBackOfficeReturns(input);
        return await withSandboxCopy(
          { ok: true as const, meta, returns: data.map(summarizeReturn) },
          "returns",
          name,
        );
      } catch (err) {
        return toToolError(err, "The returns history");
      }
    });
  },
});

export const getInventoryStock = tool({
  description:
    "Read current inventory (read-only): units in stock per product. Filter by product IDs, low stock " +
    "(1–5 units) and availability (in stock / sold out). Results are paginated: check meta.pagination and " +
    "request the next page when hasNextPage is true.",
  inputSchema: z.object({
    productIds: z
      .array(z.string().trim().min(1).max(100))
      .max(100)
      .optional()
      .describe("Restrict to these product IDs (e.g. tumbler_001)."),
    lowStock: z.boolean().optional().describe("true: only products with 1–5 units; false: exclude them."),
    inStock: z.boolean().optional().describe("true: only products with at least one unit; false: only sold out."),
    page: z.number().int().min(1).max(1000).optional().describe("1-based page, default 1"),
    limit: z.number().int().min(1).max(200).optional().describe("1–200 per page, default 50"),
    saveAs,
  }),
  execute: async ({ saveAs: name, ...input }, { toolCallId }) => {
    "use step";
    return withRetryNotice(toolCallId, "getInventoryStock", async () => {
      try {
        const { data, meta } = await getBackOfficeStock(input);
        return await withSandboxCopy(
          {
            ok: true as const,
            meta,
            stock: data.map((s) => ({
              productId: s.productId,
              name: s.product.name,
              category: s.product.category,
              stock: s.stock,
              inStock: s.inStock,
              lowStock: s.lowStock,
              updatedAt: s.updatedAt,
            })),
          },
          "stock",
          name,
        );
      } catch (err) {
        return toToolError(err, "The inventory");
      }
    });
  },
});

export const getSalesAnalytics = tool({
  description:
    "Read sales per product for a date range (read-only): units sold, order count and revenue (cents). " +
    "Optionally restrict to one product. meta has the window used, its length in days, the currency and totals.",
  inputSchema: z.object({
    from,
    to,
    productId: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .optional()
      .describe("Restrict to one product ID (e.g. hoodie_001). Use searchCatalog to find it."),
    saveAs,
  }),
  execute: async ({ saveAs: name, ...input }, { toolCallId }) => {
    "use step";
    return withRetryNotice(toolCallId, "getSalesAnalytics", async () => {
      const invalid = badRange(input);
      if (invalid) return invalid;
      try {
        const { data, meta } = await getBackOfficeSales(input);
        return await withSandboxCopy(
          {
            ok: true as const,
            meta,
            sales: data.map((r) => ({
              productId: r.productId,
              name: r.product.name,
              category: r.product.category,
              price: r.product.price,
              unitsSold: r.unitsSold,
              ordersCount: r.ordersCount,
              revenue: r.revenue,
            })),
          },
          "sales",
          name,
        );
      } catch (err) {
        return toToolError(
          err,
          input.productId ? `Sales for product "${input.productId}"` : "The sales analytics",
        );
      }
    });
  },
});

// ---------------------------------------------------------------------------
// Catalog context
// ---------------------------------------------------------------------------

export const searchCatalog = tool({
  description:
    "Find products in the catalog by text and/or category to get their product IDs, names and prices (cents) " +
    "before combining back-office data. Without arguments it lists the catalog.",
  inputSchema: z.object({
    query: z.string().trim().max(100).optional().describe("Words from the product name, e.g. 'hoodie'."),
    category: z.string().trim().max(50).optional().describe("Category slug from listCategories."),
    limit: z.number().int().min(1).max(100).optional().describe("1–100, default 50"),
    saveAs,
  }),
  execute: async ({ query, category, limit, saveAs: name }, { toolCallId }) => {
    "use step";
    return withRetryNotice(toolCallId, "searchCatalog", async () => {
      try {
        const products = await getProducts({
          search: query || undefined,
          category: category || undefined,
          limit: limit ?? 50,
        });
        return await withSandboxCopy(
          {
            ok: true as const,
            count: products.length,
            products: products.map((p) => ({
              id: p.id,
              slug: p.slug,
              name: p.name,
              category: p.category,
              price: p.price,
              currency: p.currency,
            })),
          },
          "products",
          name,
        );
      } catch (err) {
        return toToolError(err, "The catalog search");
      }
    });
  },
});

export const listCategories = tool({
  description: "List the catalog's categories with their slugs and product counts.",
  inputSchema: z.object({}),
  execute: async (_input, { toolCallId }) => {
    "use step";
    return withRetryNotice(toolCallId, "listCategories", async () => {
      try {
        const categories = await getCategories({ fresh: true });
        return { ok: true as const, categories };
      } catch (err) {
        return toToolError(err, "The category list");
      }
    });
  },
});

// ---------------------------------------------------------------------------
// Sandbox computation
// ---------------------------------------------------------------------------

const COMMAND_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_CHARS = 8_000;

/** Keep the start and the end of long output (errors are usually at the end). */
function clip(text: string) {
  if (text.length <= MAX_OUTPUT_CHARS) return { text, truncated: false };
  const half = MAX_OUTPUT_CHARS / 2;
  const cut = text.length - MAX_OUTPUT_CHARS;
  return {
    text: `${text.slice(0, half)}\n… [${cut} characters cut] …\n${text.slice(-half)}`,
    truncated: true,
  };
}

export const bash = tool({
  description:
    `Run a bash command in the admin's isolated Vercel Sandbox (Linux, python3 with the standard library, no internet). ` +
    `Commands run in ${SANDBOX_HOME}, which persists between conversations. Use it to compute aggregates, joins, ` +
    `rankings and rates over fetched store data instead of doing arithmetic yourself. ` +
    `Returns stdout, stderr and the exit code; a command is killed after ${COMMAND_TIMEOUT_MS / 1000}s.`,
  inputSchema: z.object({
    command: z.string().min(1).max(20_000).describe("The bash command to run, e.g. python3 script.py"),
  }),
  execute: async ({ command }, { toolCallId }) => {
    "use step";
    return withRetryNotice(toolCallId, "bash", async () => {
      let result;
      try {
        result = await runInSandbox(command, { timeoutMs: COMMAND_TIMEOUT_MS });
      } catch (err) {
        // The sandbox couldn't be reached or the command couldn't start:
        // retry the step while attempts remain, then report it.
        retryIfTransient(err, "bash");
        console.error("[bash] sandbox failed:", err);
        return { ok: false as const, error: "The sandbox is unavailable right now. Try again shortly." };
      }
      const stdout = clip(result.stdout);
      const stderr = clip(result.stderr);
      const timedOut = result.exitCode === 137 && result.durationMs >= COMMAND_TIMEOUT_MS - 1000;
      return {
        ok: result.exitCode === 0,
        exitCode: result.exitCode,
        stdout: stdout.text,
        stderr: stderr.text,
        truncated: stdout.truncated || stderr.truncated,
        durationMs: result.durationMs,
        ...(timedOut ? { error: `Timed out after ${COMMAND_TIMEOUT_MS / 1000}s and was stopped.` } : {}),
      };
    });
  },
});

// ---------------------------------------------------------------------------
// Persistent memory
// ---------------------------------------------------------------------------

export const remember = tool({
  description:
    `Save one short note to the admin's persistent memory (${MEMORY_PATH} in the sandbox) so later ` +
    "conversations apply it: an employee preference, a correction of something you got wrong, or business " +
    "context (definitions, thresholds, known events). Never save store data or numbers that change, secrets, " +
    "credentials or customer personal data.",
  inputSchema: z.object({
    kind: z.enum(MEMORY_KINDS).describe("preference, correction or business_context"),
    note: z
      .string()
      .trim()
      .min(5)
      .max(400)
      .describe("One self-contained sentence, e.g. 'Alex wants revenue in whole dollars, without cents.'"),
  }),
  execute: async ({ kind, note }, { toolCallId }) => {
    "use step";
    return withRetryNotice(toolCallId, "remember", async () => {
      try {
        const { added, line } = await appendAdminMemory(kind, note);
        return { ok: true as const, saved: added, alreadySaved: !added, line };
      } catch (err) {
        retryIfTransient(err, "remember");
        console.error("[remember] saving memory failed:", err);
        return { ok: false as const, error: "Memory couldn't be saved right now; nothing was stored." };
      }
    });
  },
});

export const adminTools = {
  getSupportTickets,
  getReturnsHistory,
  getInventoryStock,
  getSalesAnalytics,
  searchCatalog,
  listCategories,
  bash,
  remember,
};
