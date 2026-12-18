import type { ModelCallStreamPart } from "@ai-sdk/workflow";
import { getWritable } from "workflow";

/**
 * When a chat run fails, its output stream would otherwise stay open and the
 * chat would show "Thinking…" forever. This step writes an error part (the
 * route turns it into a safe message, never the raw error) and closes the
 * stream, so the chat shows the error with Retry.
 */
export async function endFailedReply(flow: string, error: string) {
  "use step";
  console.error(`[${flow}] run failed:`, error);
  const writable = getWritable<ModelCallStreamPart>();
  const writer = writable.getWriter();
  try {
    await writer.write({ type: "error", error: "run failed" } as ModelCallStreamPart);
  } finally {
    writer.releaseLock();
  }
  await writable.close();
}
