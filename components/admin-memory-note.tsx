"use client";

/**
 * Shows what the admin agent saved to its persistent memory, so employees
 * can see (and correct) what later conversations will use.
 */
import { AlertCircle, BookmarkCheck } from "lucide-react";
import type { DynamicToolUIPart, ToolUIPart } from "ai";
import { Spinner } from "@/components/ui/spinner";
import { STOPPED_TOOL_ERROR } from "@/lib/interrupted-tool-calls";
import { isRetryNotice } from "@/lib/retry-notice";
import { cn } from "@/lib/utils";

const KIND_LABELS: Record<string, string> = {
  preference: "Preference",
  correction: "Correction",
  business_context: "Business context",
};

type RememberOutput = { ok: boolean; saved?: boolean; alreadySaved?: boolean; error?: string };

export function AdminMemoryNote({ part }: { part: ToolUIPart | DynamicToolUIPart }) {
  const input = (part.input ?? {}) as { kind?: string; note?: string };
  // While the save is retried, the note gets a temporary "retrying" result.
  const retry = part.state === "output-available" && isRetryNotice(part.output) ? part.output : null;
  const running = part.state === "input-streaming" || part.state === "input-available" || retry !== null;
  const output = part.state === "output-available" && !retry ? (part.output as RememberOutput) : null;
  const stopped = part.state === "output-error" && part.errorText === STOPPED_TOOL_ERROR;
  const failed = (part.state === "output-error" && !stopped) || (output !== null && !output.ok);

  const title = stopped
    ? "Stopped before saving"
    : retry
    ? `Saving to memory… retrying (attempt ${retry.attempt} of ${retry.maxAttempts})`
    : running
    ? "Saving to memory…"
    : failed
      ? "Couldn't save to memory"
      : output?.alreadySaved
        ? "Already in memory"
        : "Saved to memory";

  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-md border px-3 py-2 text-xs",
        failed
          ? "border-red-200 bg-red-50 text-red-900 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
          : "border-sky-200 bg-sky-50 text-sky-950 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-100",
      )}
      role={failed ? "alert" : "status"}
    >
      {running ? (
        <Spinner className="mt-0.5 size-3.5" />
      ) : failed ? (
        <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      ) : (
        <BookmarkCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      )}
      <div className="flex flex-col gap-0.5">
        <span className="font-medium">
          {title}
          {input.kind && (
            <span className="font-normal opacity-75"> · {KIND_LABELS[input.kind] ?? input.kind}</span>
          )}
        </span>
        {input.note && <span>{input.note}</span>}
        {failed && <span>{output?.error ?? "Nothing was stored."}</span>}
      </div>
    </div>
  );
}
