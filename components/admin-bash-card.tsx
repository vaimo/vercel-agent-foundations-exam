"use client";

/**
 * A sandbox command in the admin conversation, shown like a terminal: the
 * command, then a running state, its output and exit code, or why it failed.
 */
import { AlertCircle, Check, ChevronDown, TerminalSquare, CircleSlash } from "lucide-react";
import type { DynamicToolUIPart, ToolUIPart } from "ai";
import { Spinner } from "@/components/ui/spinner";
import { STOPPED_TOOL_ERROR } from "@/lib/interrupted-tool-calls";
import { isRetryNotice } from "@/lib/retry-notice";
import { cn } from "@/lib/utils";

type BashOutput = {
  ok: boolean;
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  truncated?: boolean;
  durationMs?: number;
  error?: string;
};

const MAX_COMMAND_LINES = 12;

export function AdminBashCard({ part }: { part: ToolUIPart | DynamicToolUIPart }) {
  const command = (part.input as { command?: string } | undefined)?.command ?? "";
  // While the sandbox call is retried, the card gets a temporary "retrying" result.
  const retry = part.state === "output-available" && isRetryNotice(part.output) ? part.output : null;
  const running = part.state === "input-streaming" || part.state === "input-available" || retry !== null;
  const output = part.state === "output-available" && !retry ? (part.output as BashOutput) : null;
  // Stop cut this command off: not a failure of the command itself.
  const stopped = part.state === "output-error" && part.errorText === STOPPED_TOOL_ERROR;
  const toolFailed = part.state === "output-error" && !stopped;
  const failed = toolFailed || (output !== null && !output.ok);

  const status = stopped
    ? "Stopped"
    : retry
    ? `Retrying… (attempt ${retry.attempt} of ${retry.maxAttempts})`
    : running
    ? "Running…"
    : toolFailed
      ? "Couldn't run"
      : output?.error
        ? output.error
        : output && output.exitCode !== undefined
          ? `Exit ${output.exitCode}${output.durationMs !== undefined ? ` · ${(output.durationMs / 1000).toFixed(1)}s` : ""}`
          : "";

  const lines = command.split("\n");
  const longCommand = lines.length > MAX_COMMAND_LINES;

  return (
    <div
      className={cn(
        "overflow-hidden rounded-md border text-xs",
        failed ? "border-red-300 dark:border-red-900/70" : "border-border",
      )}
    >
      <div
        className={cn(
          "flex items-center gap-2 border-b px-3 py-1.5",
          failed
            ? "border-red-200 bg-red-50 text-red-900 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
            : "bg-muted/50",
        )}
        role="status"
      >
        <TerminalSquare className="size-3.5" aria-hidden="true" />
        <span className="font-medium">Sandbox</span>
        <span className="ml-auto flex items-center gap-1.5 text-muted-foreground">
          {running ? (
            <Spinner className={cn("size-3.5", retry && "text-amber-600 dark:text-amber-400")} />
          ) : stopped ? (
            <CircleSlash className="size-3.5 text-muted-foreground" aria-hidden="true" />
          ) : failed ? (
            <AlertCircle className="size-3.5 text-red-600 dark:text-red-400" aria-hidden="true" />
          ) : (
            <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          )}
          <span className={cn(failed && "text-red-700 dark:text-red-300")}>{status}</span>
        </span>
      </div>

      <div className="bg-neutral-950 font-mono text-[11px] leading-relaxed text-neutral-100">
        {longCommand ? (
          <details>
            <summary className="flex cursor-pointer list-none items-center gap-1 px-3 py-2 text-neutral-400 hover:text-neutral-200">
              <span className="text-emerald-400">$</span>
              <span className="truncate">{lines[0]}</span>
              <span className="ml-auto flex shrink-0 items-center gap-1">
                {lines.length} lines <ChevronDown className="size-3" aria-hidden="true" />
              </span>
            </summary>
            <pre className="max-h-72 overflow-auto px-3 pb-2 whitespace-pre-wrap break-words">{command}</pre>
          </details>
        ) : (
          <pre className="max-h-72 overflow-auto px-3 py-2 whitespace-pre-wrap break-words">
            <span className="text-emerald-400 select-none">$ </span>
            {command}
          </pre>
        )}

        {output && (output.stdout || output.stderr) && (
          <div className="border-t border-neutral-800">
            {output.stdout && (
              <pre className="max-h-72 overflow-auto px-3 py-2 whitespace-pre-wrap break-words text-neutral-200">
                {output.stdout}
              </pre>
            )}
            {output.stderr && (
              <pre className="max-h-48 overflow-auto px-3 py-2 whitespace-pre-wrap break-words text-red-300">
                {output.stderr}
              </pre>
            )}
          </div>
        )}
        {output?.truncated && (
          <p className="border-t border-neutral-800 px-3 py-1 text-neutral-400">Output was shortened.</p>
        )}
        {toolFailed && (
          <p className="border-t border-neutral-800 px-3 py-2 text-red-300">
            The sandbox couldn&apos;t run this command.
          </p>
        )}
        {output && !output.ok && output.error && !output.stdout && !output.stderr && (
          <p className="border-t border-neutral-800 px-3 py-2 text-red-300">{output.error}</p>
        )}
      </div>
    </div>
  );
}
