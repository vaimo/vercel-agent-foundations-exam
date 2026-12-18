import { createModelCallToUIChunkTransform } from "@ai-sdk/workflow";
import { createUIMessageStreamResponse } from "ai";
import { getRun } from "workflow/api";
import { isWorkflow } from "@/lib/workflows/run-names";

const RUN_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Reconnect to a shopping-chat run's stream (after a reload or a dropped
 * connection). `startIndex` is how many UI chunks the client already has, so
 * the reply continues where it stopped instead of starting over.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!RUN_ID.test(id)) {
    return Response.json({ error: "Invalid chat reference." }, { status: 400 });
  }

  const run = getRun(id);
  try {
    // Only chat runs can be streamed here (not return runs).
    if (!(await run.exists) || !isWorkflow(await run.workflowName, "chatFlow")) {
      return Response.json({ error: "Chat not found." }, { status: 404 });
    }
  } catch (err) {
    console.error("[chat] resume lookup failed:", err);
    return Response.json({ error: "Chat is unavailable right now." }, { status: 503 });
  }

  const startIndex = Number.parseInt(new URL(request.url).searchParams.get("startIndex") ?? "0", 10);
  const uiStartIndex = Number.isFinite(startIndex) && startIndex > 0 ? startIndex : 0;

  const stream = run.getReadable({ startIndex: 0 }).pipeThrough(
    createModelCallToUIChunkTransform({
      uiStartIndex,
      onError: () => "Sorry, something went wrong on our side. Please try again.",
    }),
  );
  return createUIMessageStreamResponse({ stream });
}
