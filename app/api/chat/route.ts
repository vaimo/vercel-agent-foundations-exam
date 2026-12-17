import { createAgentUIStreamResponse, type UIMessage } from "ai";
import { shoppingAgent } from "@/lib/agent";

export const maxDuration = 60;

export async function POST(req: Request) {
  let messages: UIMessage[];
  try {
    const body = (await req.json()) as { messages?: unknown };
    if (!Array.isArray(body.messages)) throw new Error("messages missing");
    messages = body.messages as UIMessage[];
  } catch {
    return Response.json({ error: "Invalid chat request." }, { status: 400 });
  }

  return createAgentUIStreamResponse({
    agent: shoppingAgent,
    uiMessages: messages,
    // Never forward raw provider/server errors (they can contain config details).
    onError: (error) => {
      console.error("[chat] stream error:", error);
      return "Sorry, something went wrong on our side. Please try again.";
    },
  });
}
