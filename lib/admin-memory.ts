import { getAdminSandbox, SANDBOX_HOME } from "@/lib/sandbox";
import { retryIfTransient } from "@/lib/tool-errors";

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
 * the same memory. A sandbox failure is retried while the step has attempts
 * left; after that it never throws: a missing file is "empty", an
 * unreachable sandbox is "unavailable" and the conversation goes on without
 * memory.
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
    retryIfTransient(err, "reading memory");
    console.error("[admin-memory] reading memory failed:", err);
    return { status: "unavailable" };
  }
}

export const MEMORY_KINDS = ["preference", "correction", "business_context"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

// Runs inside the sandbox: holds an exclusive lock while it checks for the
// same note and appends, so parallel saves can't overwrite each other.
const APPEND_SCRIPT = `
import fcntl, re, sys
path, line, note = sys.argv[1], sys.argv[2], sys.argv[3]
with open(path, "a+", encoding="utf-8") as f:
    fcntl.flock(f, fcntl.LOCK_EX)
    f.seek(0)
    text = f.read()
    saved = {re.sub(r"^- \\[[^\\]]*\\] \\([^)]*\\) ", "", l).strip().lower() for l in text.splitlines()}
    if note.lower() in saved:
        print("duplicate")
    else:
        if text and not text.endswith("\\n"):
            f.write("\\n")
        f.write(line + "\\n")
        print("added")
`;

/**
 * Append one note to the memory file as "- [YYYY-MM-DD] (kind) note",
 * atomically. `added` is false when the same note is already saved.
 */
export async function appendAdminMemory(kind: MemoryKind, note: string): Promise<{ added: boolean; line: string }> {
  const clean = note.replace(/\s+/g, " ").trim();
  const line = `- [${new Date().toISOString().slice(0, 10)}] (${kind}) ${clean}`;
  const sandbox = await getAdminSandbox();
  // The note goes in as an argument, never into the shell or the script.
  const result = await sandbox.runCommand("python3", ["-c", APPEND_SCRIPT, MEMORY_PATH, line, clean], {
    timeoutMs: 15_000,
  });
  const out = (await result.stdout()).trim();
  if (result.exitCode !== 0 || (out !== "added" && out !== "duplicate")) {
    throw new Error(`memory append failed (exit ${result.exitCode}): ${(await result.stderr()).slice(0, 300)}`);
  }
  return { added: out === "added", line };
}
