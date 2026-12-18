import { getStepMetadata } from "workflow";
import { ApiRequestError } from "@/lib/api";

/**
 * Shared error handling for agent tools (shopping and admin).
 *
 * Tools never throw a final error at the model: they answer
 * `{ ok: false, error }` with a short, safe message, so the agent explains
 * the failure instead of inventing a result. Transient failures are thrown
 * while the workflow step still has attempts left, so the step is retried.
 * Raw API/server errors are only logged on the server.
 */

export type ToolError = { ok: false; error: string; notFound?: boolean };

/**
 * Network errors, 5xx and 429 may pass: throw them while the step has
 * attempts left, so the workflow retries the tool call. On the last attempt
 * (or for errors retrying can't fix) the tool answers with a safe error.
 */
export function retryIfTransient(err: unknown, what: string) {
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

export function toToolError(err: unknown, what: string): ToolError {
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
