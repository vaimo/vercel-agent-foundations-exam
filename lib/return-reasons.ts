/** Return reasons offered in the chat's return form (client- and server-safe). */
export const RETURN_REASONS = [
  "Too small",
  "Too large",
  "Damaged or defective",
  "Not as described",
  "Arrived late",
  "Changed my mind",
  "Other",
] as const;

export type ReturnReason = (typeof RETURN_REASONS)[number];
