import { WorkflowAgent, type ModelCallStreamPart } from "@ai-sdk/workflow";
import { convertToModelMessages, isStepCount, type UIMessage } from "ai";
import { getWritable } from "workflow";
import { endFailedReply } from "@/lib/workflows/end-failed-reply";
import { ADMIN_MAX_STEPS, ADMIN_MODEL, buildAdminInstructions } from "@/lib/admin-agent";
import { readAdminMemory } from "@/lib/admin-memory";
import { adminTools } from "@/lib/admin-tools";

/**
 * One admin-chat turn as a durable workflow.
 *
 * Every model call and every tool call (each tool's execute is a "use step")
 * is recorded in the run's event log, retried on transient failure, and never
 * re-run once finished. The reply streams into the run's output stream, so an
 * employee whose connection drops reconnects to the same run through
 * /api/admin/chat/[id]/stream instead of losing the investigation.
 *
 * Saved memory is read from the admin sandbox by application code at the
 * start of every turn and given to the agent in its instructions.
 */
export async function adminChatFlow(messages: UIMessage[], context: { now: string }) {
  "use workflow";

  try {
    const memory = await readAdminMemory();

    const agent = new WorkflowAgent({
      model: ADMIN_MODEL,
      instructions: buildAdminInstructions({ now: context.now, memory }),
      tools: adminTools,
      stopWhen: isStepCount(ADMIN_MAX_STEPS),
    });

    await agent.stream({
      messages: await convertToModelMessages(messages),
      writable: getWritable<ModelCallStreamPart>(),
    });
  } catch (error) {
    // Close the reply with an error instead of leaving the chat waiting.
    await endFailedReply("admin-chat", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    throw error;
  }
}
