import { createModelCallToUIChunkTransform } from "@ai-sdk/workflow";
import { createUIMessageStreamResponse, type UIMessage } from "ai";
import { start } from "workflow/api";
import { closeInterruptedToolCalls } from "@/lib/interrupted-tool-calls";
import { adminChatFlow } from "@/lib/workflows/admin-chat-flow";

// proxy.ts only lets signed-in admins reach /api/admin/*.

// Never forward raw provider/server errors (they can contain config details).
const safeError = (error: unknown) => {
  console.error("[admin-chat] stream error:", error);
  return "Something went wrong while answering. Please try again.";
};

export async function POST(req: Request) {
  let messages: UIMessage[];
  try {
    const body = (await req.json()) as { messages?: unknown };
    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      throw new Error("messages missing");
    }
    // A reply stopped mid-tool (or a return form left open) leaves tool calls
    // without results; close them so the model accepts the history.
    messages = closeInterruptedToolCalls(body.messages as UIMessage[]);
  } catch {
    return Response.json({ error: "Invalid chat request." }, { status: 400 });
  }

  // Each turn is its own durable run. "now" is fixed when the turn starts so
  // a retried or resumed run interprets "yesterday" the same way.
  const run = await start(adminChatFlow, [messages, { now: new Date().toISOString() }]);
  return createUIMessageStreamResponse({
    stream: run.readable.pipeThrough(createModelCallToUIChunkTransform({ onError: safeError })),
    headers: { "x-workflow-run-id": run.runId },
  });
}
