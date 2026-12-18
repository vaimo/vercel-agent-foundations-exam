import { getRun } from "workflow/api";
import { isWorkflow } from "@/lib/workflows/run-names";

// proxy.ts only lets signed-in admins reach /api/admin/*.

const RUN_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Cancel an admin-chat run when the employee presses Stop, so no more model,
 * tool or sandbox calls run and a page refresh doesn't resume it.
 */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!RUN_ID.test(id)) {
    return Response.json({ error: "Invalid chat reference." }, { status: 400 });
  }

  const run = getRun(id);
  try {
    if (!(await run.exists) || !isWorkflow(await run.workflowName, "adminChatFlow")) {
      return Response.json({ error: "Chat not found." }, { status: 404 });
    }
    const status = await run.status;
    const active = status === "pending" || status === "running";
    if (active) {
      await run.cancel({ cancelReason: "Stopped by the employee" });
      console.log(`[admin-chat] run ${id} cancelled by the employee`);
    }
    return Response.json({ ok: true, status: active ? "cancelled" : status });
  } catch (err) {
    console.error("[admin-chat] cancel failed:", err);
    return Response.json({ error: "Couldn't stop the reply right now." }, { status: 503 });
  }
}
