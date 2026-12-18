import { resumeHook } from "workflow/api";
import { getReturnRun, latestProgress } from "@/lib/workflows/return-status";

/**
 * Retry a paused return: resumes the SAME workflow run, which runs only the
 * step that failed. Steps that already completed (customer notification,
 * refund pre-authorization) are not repeated.
 *
 * The hook token is read on the server from the run's own progress stream;
 * the browser never sees or sends it.
 */
export async function POST(_req: Request, { params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  try {
    const run = await getReturnRun(runId);
    if (!run) return Response.json({ error: "Return not found." }, { status: 404 });

    const progress = (await run.status) === "running" ? await latestProgress(runId) : null;
    if (progress?.type !== "paused") {
      return Response.json({ error: "This return isn't waiting for a retry." }, { status: 409 });
    }

    await resumeHook(progress.token, { retry: true });
    console.log(`[returns] retry requested for ${runId} (${progress.step})`);
    return Response.json({ ok: true });
  } catch (err) {
    console.error("[returns] retry failed:", err);
    return Response.json({ error: "We couldn't retry the return right now." }, { status: 503 });
  }
}
