import type { UIMessage } from "ai";

/** Shown on (and sent to the model for) a tool call that never finished. */
export const STOPPED_TOOL_ERROR = "Stopped before it finished.";

const UNFINISHED = new Set(["input-streaming", "input-available", "approval-requested"]);

function isToolPart(part: UIMessage["parts"][number]) {
  return part.type === "dynamic-tool" || part.type.startsWith("tool-");
}

/**
 * Marks tool calls that never got a result as failed ("Stopped before it
 * finished."). A reply that was stopped mid-tool, or a return form left
 * open, leaves such calls in the conversation; the model refuses a history
 * with a tool call but no result, so every later message would fail.
 * Used by the chats when Stop is pressed and by the chat routes before a
 * run starts (so conversations saved before this fix work too).
 * Returns the same array when nothing needed closing.
 */
export function closeInterruptedToolCalls<M extends UIMessage>(messages: M[]): M[] {
  let changed = false;
  const closed = messages.map((message) => {
    if (message.role !== "assistant") return message;
    let messageChanged = false;
    const parts = message.parts.map((part) => {
      if (!isToolPart(part) || !UNFINISHED.has((part as { state?: string }).state ?? "")) {
        return part;
      }
      messageChanged = true;
      return {
        ...part,
        state: "output-error",
        input: (part as { input?: unknown }).input ?? {},
        errorText: STOPPED_TOOL_ERROR,
      } as typeof part;
    });
    if (!messageChanged) return message;
    changed = true;
    return { ...message, parts };
  });
  return changed ? closed : messages;
}
