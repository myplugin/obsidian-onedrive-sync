// Per-vault run lock for the headless CLI.
//
// Why: `sync --once` is designed to be scheduled (cron/systemd timer/container
// loop). A run can take longer than the schedule interval, and two overlapping
// runs would race the same local state DB and the same local files. The CLI
// has no plugin-style in-memory `isSyncing` guard, so use a lock file.
//
// The lock lives next to the CLI config (default ~/.config/ods/locks/), keyed
// by the absolute vault path. Acquisition is atomic (`open(..., "wx")`), so
// two processes cannot both win. A lock whose PID is no longer alive is
// treated as stale and replaced.

import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

export interface RunLock {
  /** Absolute path of the lock file. Exposed for tests/diagnostics. */
  path: string;
  /** Remove the lock if it still belongs to this process. */
  release: () => Promise<void>;
}

interface LockPayload {
  pid: number;
  startedAt: string;
  vaultPath: string;
}

function lockNameForVault(vaultPath: string): string {
  return crypto
    .createHash("sha1")
    .update(path.resolve(vaultPath))
    .digest("hex");
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM means the process exists but belongs to another user.
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function readLock(lockPath: string): Promise<LockPayload | undefined> {
  try {
    const text = await fs.readFile(lockPath, "utf8");
    const parsed = JSON.parse(text) as Partial<LockPayload>;
    if (
      typeof parsed.pid !== "number" ||
      typeof parsed.startedAt !== "string" ||
      typeof parsed.vaultPath !== "string"
    ) {
      return undefined;
    }
    return parsed as LockPayload;
  } catch {
    // Missing or corrupt lock: treat as stale. The caller removes it.
    return undefined;
  }
}

/**
 * Acquire the per-vault lock. Throws when another live process holds it.
 *
 * @param baseDir  CLI state directory (the config file's parent).
 * @param vaultPath Vault root path; resolved before hashing.
 */
export async function acquireRunLock(
  baseDir: string,
  vaultPath: string
): Promise<RunLock> {
  const lockDir = path.join(baseDir, "locks");
  await fs.mkdir(lockDir, { recursive: true });
  const lockPath = path.join(lockDir, `${lockNameForVault(vaultPath)}.lock`);
  const payload: LockPayload = {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    vaultPath: path.resolve(vaultPath),
  };
  const serialized = JSON.stringify(payload);

  // Two attempts: create, or remove a stale lock and create again.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await fs.open(lockPath, "wx");
      try {
        await handle.writeFile(serialized, "utf8");
      } finally {
        await handle.close();
      }
      return {
        path: lockPath,
        release: async () => {
          // Only remove the lock if it is still ours. Another process may have
          // replaced a stale lock while this run was finishing.
          const current = await readLock(lockPath);
          if (current?.pid === process.pid) {
            await fs.rm(lockPath, { force: true });
          }
        },
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") {
        throw e;
      }
      const existing = await readLock(lockPath);
      if (existing !== undefined && isProcessAlive(existing.pid)) {
        throw new Error(
          `Another sync is already running for this vault ` +
            `(pid ${existing.pid}, started ${existing.startedAt}). ` +
            `If that process is gone, remove ${lockPath}.`
        );
      }
      await fs.rm(lockPath, { force: true });
    }
  }

  throw new Error(`Could not acquire the run lock at ${lockPath}`);
}
