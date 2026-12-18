/**
 * Is a run's stored `workflowName` (e.g.
 * "workflow//./lib/workflows/chat-flow//chatFlow") this exact workflow
 * function? Routes that read or cancel runs by ID use this so a route for
 * one workflow can never reach another one's runs (`includes("chatFlow")`
 * would also match `adminChatFlow`).
 */
export function isWorkflow(workflowName: string, fn: string) {
  return workflowName.endsWith(`//${fn}`);
}
