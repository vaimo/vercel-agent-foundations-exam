import type { ModelCallStreamPart } from "@ai-sdk/workflow";
import { getStepMetadata, getWritable } from "workflow";
import type { RetryNotice } from "@/lib/retry-notice";


/**
 * Runs a tool step's body. The body only throws to have the workflow retry
 * the step (see retryIfTransient), so before rethrowing, this writes a
 * preliminary result for the tool call into the chat stream: the step row
 * shows "Retrying… (attempt 2 of 4)" until the real result replaces it.
 * The model never sees the notice; it gets the final result only.
 */
export async function withRetryNotice<T>(
  toolCallId: string,
  toolName: string,
  body: () => Promise<T>,
): Promise<T> {
  try {
    return await body();
  } catch (err) {
    try {
      const { attempt, maxAttempts } = getStepMetadata();
      const output: RetryNotice = { retrying: true, attempt: attempt + 1, maxAttempts };
      const writer = getWritable<ModelCallStreamPart>().getWriter();
      try {
        await writer.write({
          type: "tool-result",
          toolCallId,
          toolName,
          input: undefined,
          output,
          preliminary: true,
        } as unknown as ModelCallStreamPart);
      } finally {
        writer.releaseLock();
      }
    } catch (noticeErr) {
      // The notice is cosmetic: never let it stop the retry.
      console.error("[retry-notice] couldn't announce the retry:", noticeErr);
    }
    throw err;
  }
}
