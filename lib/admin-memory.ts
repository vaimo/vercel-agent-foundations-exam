import { getAdminSandbox, SANDBOX_HOME } from "@/lib/sandbox";

/**
 * The admin agent's persistent memory: one markdown file in the admin
 * sandbox, the same persistent environment its commands run in. It holds
 * employee preferences, corrections and business context, never store data
 * (numbers are always fetched fresh).
 */

export const MEMORY_FILE = "memories.md";
export const MEMORY_PATH = `${SANDBOX_HOME}/${MEMORY_FILE}`;

// Keep the prompt bounded if the file grows large: newest notes win.
const MAX_MEMORY_CHARS = 12_000;

export type AdminMemory =
  | { status: "loaded"; text: string; truncated: boolean }
  | { status: "empty" }
  | { status: "unavailable" };

/**
 * Read the memory file at the start of an admin conversation turn. A durable
 * step: its result is recorded in the run, so a retried or resumed run sees
 * the same memory. Never throws: a missing file is "empty", an unreachable
 * sandbox is "unavailable" and the conversation goes on without memory.
 */
export async function readAdminMemory(): Promise<AdminMemory> {
  "use step";
  try {
    const sandbox = await getAdminSandbox();
    const buffer = await sandbox.readFileToBuffer({ path: MEMORY_PATH });
    const text = buffer ? new TextDecoder().decode(buffer).trim() : "";
    if (!text) return { status: "empty" };
    const truncated = text.length > MAX_MEMORY_CHARS;
    return { status: "loaded", text: truncated ? text.slice(-MAX_MEMORY_CHARS) : text, truncated };
  } catch (err) {
    console.error("[admin-memory] reading memory failed:", err);
    return { status: "unavailable" };
  }
}
