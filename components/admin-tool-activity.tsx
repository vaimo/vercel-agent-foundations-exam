"use client";

/**
 * One compact row per admin tool call: what was read (with its filters),
 * then a spinner while it runs, a short result summary when it's done, or
 * the error when it failed. Employees see which data an answer is based on.
 */
import { getToolName, type DynamicToolUIPart, type ToolUIPart } from "ai";
import { AlertCircle, Check, CircleSlash } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { STOPPED_TOOL_ERROR } from "@/lib/interrupted-tool-calls";
import { isRetryNotice } from "@/lib/retry-notice";
import { cn } from "@/lib/utils";

type AnyToolPart = ToolUIPart | DynamicToolUIPart;

const LABELS: Record<string, string> = {
  getSupportTickets: "Support tickets",
  getReturnsHistory: "Returns history",
  getInventoryStock: "Inventory",
  getSalesAnalytics: "Sales analytics",
  searchCatalog: "Catalog search",
  listCategories: "Categories",
};

function filtersOf(input: unknown): string[] {
  if (!input || typeof input !== "object") return [];
  return Object.entries(input as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`);
}

function summaryOf(output: Record<string, unknown>): string {
  const saved = typeof output.savedTo === "string" ? " · saved to sandbox" : "";
  return rowsSummary(output) + saved;
}

function rowsSummary(output: Record<string, unknown>): string {
  const meta = output.meta as
    | { count?: number; from?: string; to?: string; pagination?: { page: number; totalPages: number; total: number } }
    | undefined;
  const range =
    meta?.from && meta?.to ? ` · ${meta.from.slice(0, 10)} → ${meta.to.slice(0, 10)}` : "";
  for (const key of ["tickets", "returns", "sales", "products", "categories"]) {
    const rows = output[key];
    if (Array.isArray(rows)) {
      const total = typeof output.rowsSaved === "number" ? output.rowsSaved : rows.length;
      return `${total} ${key}${range}`;
    }
  }
  if (Array.isArray(output.stock)) {
    const p = meta?.pagination;
    const n = typeof output.rowsSaved === "number" ? output.rowsSaved : output.stock.length;
    return p ? `${n} of ${p.total} products · page ${p.page}/${p.totalPages}` : `${n} products`;
  }
  return "Done";
}

export function AdminToolActivity({ part }: { part: AnyToolPart }) {
  const name = getToolName(part);
  const label = LABELS[name] ?? name;
  const filters = filtersOf(part.input);
  // While a step is retried, its row gets a temporary "retrying" result.
  const retry = part.state === "output-available" && isRetryNotice(part.output) ? part.output : null;
  const output =
    part.state === "output-available" && !retry ? (part.output as Record<string, unknown>) : null;
  // Stop cut this read off: shown as stopped, not as a failure.
  const stopped = part.state === "output-error" && part.errorText === STOPPED_TOOL_ERROR;
  const failed =
    (part.state === "output-error" && !stopped) || (output !== null && output.ok === false);
  const errorText = stopped
    ? null
    : part.state === "output-error"
      ? "This data couldn't be loaded."
      : failed
        ? String(output?.error ?? "This data couldn't be loaded.")
        : null;
  const running = part.state === "input-streaming" || part.state === "input-available" || retry !== null;

  return (
    <div
      className={cn(
        "flex flex-col gap-1 rounded-md border px-3 py-2 text-xs",
        failed ? "border-red-200 bg-red-50 text-red-900 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200" : "bg-muted/40",
      )}
      role={failed ? "alert" : "status"}
    >
      <div className="flex items-center gap-2">
        {running ? (
          <Spinner className={cn("size-3.5", retry && "text-amber-600 dark:text-amber-400")} />
        ) : stopped ? (
            <CircleSlash className="size-3.5 text-muted-foreground" aria-hidden="true" />
          ) : failed ? (
          <AlertCircle className="size-3.5" aria-hidden="true" />
        ) : (
          <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
        )}
        <span className="font-medium">{label}</span>
        <span className={cn(retry ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>
          {retry
            ? `Retrying… (attempt ${retry.attempt} of ${retry.maxAttempts})`
            : running
              ? "Reading…"
              : stopped
                ? "Stopped"
                : failed
                ? "Failed"
                : output
                  ? summaryOf(output)
                  : ""}
        </span>
      </div>
      {filters.length > 0 && (
        <p className="pl-5.5 font-mono text-[11px] text-muted-foreground">{filters.join(" · ")}</p>
      )}
      {errorText && <p className="pl-5.5">{errorText}</p>}
    </div>
  );
}
