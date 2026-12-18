import { getHookByToken, getRun } from "workflow/api";
import {
  RETURN_PROGRESS_STREAM,
  returnClaimToken,
  type ReturnFlowResult,
  type ReturnFlowStep,
  type ReturnProgress,
} from "@/lib/workflows/return-flow";
import { isWorkflow } from "@/lib/workflows/run-names";

/** What the return card sees. Never includes the retry hook token. */
export type ReturnStatus =
  | { state: "processing"; completed: ReturnFlowStep[] }
  | {
      state: "paused";
      step: ReturnFlowStep;
      round: number;
      error: string;
      completed: ReturnFlowStep[];
    }
  | { state: "done"; result: ReturnFlowResult }
  | { state: "failed"; error: string };

export const RUN_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** A return run, or null if the ID isn't a return workflow run. */
export async function getReturnRun(runId: string) {
  if (!RUN_ID.test(runId)) return null;
  const run = getRun<ReturnFlowResult>(runId);
  if (!(await run.exists) || !isWorkflow(await run.workflowName, "returnFlow")) return null;
  return run;
}

/** The run ID of a return for this order that is still running, if any. */
export async function activeReturnRunId(orderId: string): Promise<string | null> {
  let runId: string;
  try {
    ({ runId } = await getHookByToken(returnClaimToken(orderId)));
  } catch {
    return null; // no return has claimed this order
  }
  return (await getRun(runId).status) === "running" ? runId : null;
}

/** The latest progress event the run wrote, if any. */
export async function latestProgress(runId: string): Promise<ReturnProgress | null> {
  const stream = getRun(runId).getReadable<ReturnProgress>({
    namespace: RETURN_PROGRESS_STREAM,
    startIndex: -1,
  });
  const reader = stream.getReader();
  try {
    if ((await stream.getTailIndex()) < 0) return null;
    const { value } = await reader.read();
    return value ?? null;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function readReturnStatus(
  run: NonNullable<Awaited<ReturnType<typeof getReturnRun>>>,
): Promise<ReturnStatus> {
  const status = await run.status;
  if (status === "completed") return { state: "done", result: await run.returnValue };
  if (status === "failed" || status === "cancelled") {
    return {
      state: "failed",
      error: "Your return couldn't be completed. Please try again or contact support.",
    };
  }
  const progress = await latestProgress(run.runId);
  if (progress?.type === "paused") {
    return {
      state: "paused",
      step: progress.step,
      round: progress.round,
      error: progress.error,
      completed: progress.completed,
    };
  }
  return { state: "processing", completed: progress?.completed ?? [] };
}
