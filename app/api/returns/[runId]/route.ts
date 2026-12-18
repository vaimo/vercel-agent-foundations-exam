import { getRun } from "workflow/api";
import type { ReturnFlowResult } from "@/lib/workflows/return-flow";

/**
 * Progress of a return workflow, polled by the return card in the chat.
 *
 * Only return runs are readable here (never chat runs), and the result holds
 * no customer email or credentials: just the return, its items and the refund.
 */
export type ReturnStatus =
  | { state: "processing" }
  | { state: "done"; result: ReturnFlowResult }
  | { state: "failed"; error: string };

const RUN_ID = /^[A-Za-z0-9_-]{1,128}$/;

export async function GET(_req: Request, { params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  if (!RUN_ID.test(runId)) {
    return Response.json({ error: "Invalid return reference." }, { status: 400 });
  }

  const run = getRun<ReturnFlowResult>(runId);
  try {
    if (!(await run.exists) || !(await run.workflowName).includes("returnFlow")) {
      return Response.json({ error: "Return not found." }, { status: 404 });
    }

    const status = await run.status;
    let body: ReturnStatus;
    if (status === "completed") {
      body = { state: "done", result: await run.returnValue };
    } else if (status === "failed" || status === "cancelled") {
      body = {
        state: "failed",
        error: "Your return couldn't be completed. Please try again or contact support.",
      };
    } else {
      body = { state: "processing" };
    }
    return Response.json(body, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[returns] status lookup failed:", err);
    return Response.json({ error: "Return status is unavailable right now." }, { status: 503 });
  }
}
