import { createModelCallToUIChunkTransform } from "@ai-sdk/workflow";
import { createUIMessageStreamResponse, type UIMessage } from "ai";
import { start } from "workflow/api";
import { closeInterruptedToolCalls } from "@/lib/interrupted-tool-calls";
import { chatFlow } from "@/lib/workflows/chat-flow";

// Never forward raw provider/server errors (they can contain config details).
const safeError = (error: unknown) => {
  console.error("[chat] stream error:", error);
  return "Sorry, something went wrong on our side. Please try again.";
};

export async function POST(req: Request) {
  let messages: UIMessage[];
  try {
    const body = (await req.json()) as { messages?: unknown };
    if (!Array.isArray(body.messages)) throw new Error("messages missing");
    // A reply stopped mid-tool (or a return form left open) leaves tool calls
    // without results; close them so the model accepts the history.
    messages = closeInterruptedToolCalls(body.messages as UIMessage[]);
  } catch {
    return Response.json({ error: "Invalid chat request." }, { status: 400 });
  }

  // Each turn is its own durable run. The run ID goes back in a header so the
  // client can reconnect to this run's stream if the connection drops.
  const run = await start(chatFlow, [messages]);
  return createUIMessageStreamResponse({
    stream: run.readable.pipeThrough(createModelCallToUIChunkTransform({ onError: safeError })),
    headers: { "x-workflow-run-id": run.runId },
  });
}
