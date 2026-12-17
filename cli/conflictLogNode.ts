// Append the sync result's conflict entries to the vault-root conflict log.
//
// The plugin does this in main.ts after `syncer` returns; the CLI calls
// `syncer` directly, so it needs its own appender. Reuse the pure formatter
// from src/conflictLog.ts so the line format stays identical. The file itself
// is excluded from sync by src/sync.ts (CONFLICT_LOG_FILENAME).

import {
  CONFLICT_LOG_FILENAME,
  type ConflictLogEntry,
  formatConflictLogLine,
} from "../src/conflictLog";
import { fsPromises as fs, path } from "./nodeModules";

/**
 * Append one line per conflict entry. Creates the log if missing. Appending
 * with `fs.appendFile` avoids the read-modify-write race the plugin's
 * adapter-based helper uses.
 */
export async function appendConflictLogToVault(
  vaultPath: string,
  entries: readonly ConflictLogEntry[]
): Promise<void> {
  if (entries.length === 0) return;
  const logPath = path.join(vaultPath, CONFLICT_LOG_FILENAME);
  const text = entries.map((entry) => formatConflictLogLine(entry)).join("");
  await fs.appendFile(logPath, text, "utf8");
}
