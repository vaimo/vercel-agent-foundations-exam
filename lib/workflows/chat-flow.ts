import { WorkflowAgent, type ModelCallStreamPart } from "@ai-sdk/workflow";
import { convertToModelMessages, isStepCount, type UIMessage } from "ai";
import { getWritable } from "workflow";
import { endFailedReply } from "@/lib/workflows/end-failed-reply";
import { SHOPPING_INSTRUCTIONS, SHOPPING_MAX_STEPS, SHOPPING_MODEL } from "@/lib/agent";
import { shoppingTools } from "@/lib/tools";

/**
 * One shopping-chat turn as a durable workflow.
 *
 * Every model call and every tool call (each tool's execute is a "use step")
 * is recorded in the run's event log, retried on failure, and never re-run
 * once it has finished. The reply streams into the run's output stream, so a
 * shopper whose connection drops (reload, network blip) reconnects to the
 * same run through /api/chat/[id]/stream instead of losing the answer.
 */
export async function chatFlow(messages: UIMessage[]) {
  "use workflow";

  try {
    const agent = new WorkflowAgent({
      model: SHOPPING_MODEL,
      instructions: SHOPPING_INSTRUCTIONS,
      tools: shoppingTools,
      stopWhen: isStepCount(SHOPPING_MAX_STEPS),
    });

    await agent.stream({
      messages: await convertToModelMessages(messages),
      writable: getWritable<ModelCallStreamPart>(),
    });
  } catch (error) {
    // Close the reply with an error instead of leaving the chat waiting.
    await endFailedReply("chat", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    throw error;
  }
}
