/**
 * Shared by the server (which writes it) and the admin chat rows (which show
 * it): a tool call's temporary result while its step is being retried.
 */
export type RetryNotice = { retrying: true; attempt: number; maxAttempts: number };

export function isRetryNotice(output: unknown): output is RetryNotice {
  return typeof output === "object" && output !== null && (output as RetryNotice).retrying === true;
}
