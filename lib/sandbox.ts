import { Sandbox } from "@vercel/sandbox";

/**
 * The admin agent's Vercel Sandbox: an isolated Linux microVM where its
 * commands run, never on the application server or a developer's machine.
 * Admin-only: only the admin agent's tools use it.
 *
 * One named, persistent sandbox is shared by every admin conversation, so
 * files written there (the memory file, saved scripts) survive between
 * conversations: when it stops, its filesystem is snapshotted, and the next
 * call resumes it from that snapshot.
 *
 * Outbound network is denied: store data is written into the sandbox by the
 * server, so commands need no internet and nothing in the sandbox can reach
 * the store API or anything else. Credentials never enter the sandbox.
 */

export const ADMIN_SANDBOX_NAME = "ship-it-shop-admin";

/** Working directory for commands, data files and memory. */
export const SANDBOX_HOME = "/vercel/sandbox";

const SESSION_TIMEOUT_MS = 45 * 60 * 1000;

export async function getAdminSandbox(): Promise<Sandbox> {
  return Sandbox.getOrCreate({
    name: ADMIN_SANDBOX_NAME,
    persistent: true,
    timeout: SESSION_TIMEOUT_MS,
    networkPolicy: "deny-all",
    // Keep the latest snapshots (they hold the saved memory) without expiry.
    keepLastSnapshots: { count: 3, expiration: 0 },
    onCreate: (sandbox) => sandbox.mkDir(SANDBOX_HOME),
  });
}

/**
 * Run a bash command in the admin sandbox, in SANDBOX_HOME (created if a
 * sandbox from before it existed lacks it). Killed after `timeoutMs`.
 */
export async function runInSandbox(command: string, { timeoutMs }: { timeoutMs: number }) {
  const sandbox = await getAdminSandbox();
  const started = Date.now();
  // On timeout the process is killed (SIGKILL) and the call rejects.
  const result = await sandbox.runCommand(
    "bash",
    ["-lc", `mkdir -p ${SANDBOX_HOME} && cd ${SANDBOX_HOME} && ${command}`],
    { timeoutMs },
  );
  return {
    exitCode: result.exitCode,
    stdout: await result.stdout(),
    stderr: await result.stderr(),
    durationMs: Date.now() - started,
  };
}
