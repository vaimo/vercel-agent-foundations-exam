import { getReturnRun, readReturnStatus } from "@/lib/workflows/return-status";

/**
 * Progress of a return workflow, polled by the return card in the chat.
 *
 * Only return runs are readable here (never chat runs), and the result holds
 * no customer email, credentials or retry tokens: just the steps, the return,
 * its items and the refund.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  try {
    const run = await getReturnRun(runId);
    if (!run) return Response.json({ error: "Return not found." }, { status: 404 });
    return Response.json(await readReturnStatus(run), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    console.error("[returns] status lookup failed:", err);
    return Response.json({ error: "Return status is unavailable right now." }, { status: 503 });
  }
}
