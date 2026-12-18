import { getRun } from "workflow/api";
import { isWorkflow } from "@/lib/workflows/run-names";

const RUN_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Cancel a shopping-chat run when the shopper presses Stop, so the reply
 * stops on the server too (no more model or tool calls) and a later page
 * refresh doesn't resume it. A return the run already started is its own
 * workflow and keeps running.
 */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!RUN_ID.test(id)) {
    return Response.json({ error: "Invalid chat reference." }, { status: 400 });
  }

  const run = getRun(id);
  try {
    // Only chat runs can be cancelled here (never return runs).
    if (!(await run.exists) || !isWorkflow(await run.workflowName, "chatFlow")) {
      return Response.json({ error: "Chat not found." }, { status: 404 });
    }
    const status = await run.status;
    if (status === "pending" || status === "running") {
      await run.cancel({ cancelReason: "Stopped by the shopper" });
      console.log(`[chat] run ${id} cancelled by the shopper`);
    }
    return Response.json({ ok: true, status: status === "running" || status === "pending" ? "cancelled" : status });
  } catch (err) {
    console.error("[chat] cancel failed:", err);
    return Response.json({ error: "Couldn't stop the reply right now." }, { status: 503 });
  }
}
