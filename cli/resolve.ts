// Offline `resolve` command for the headless CLI.
//
// The plugin resolves conflicts through its review sidebar (conflictReview.ts),
// which is Obsidian-coupled. This module carries the same pure log/marker
// parsers for the CLI, operating directly on the vault directory.
//
// Supported:
//   resolve --list
//   resolve --keep-local <vault-relative path>
//   resolve --keep-remote <vault-relative path>
//
// "merged": the file contains `<<<<<<<` blocks; keeping a side applies that
// side to every complete block and removes the markers.
// "duplicated": the original holds the remote version and the .dup copy holds
// the local version; keep-local copies the .dup over the original, keep-remote
// deletes the .dup.
//
// `--watch` / `--dry-run` remain unimplemented.

import {
  CONFLICT_LOG_FILENAME,
  type ConflictLogEntry,
} from "../src/conflictLog";
import { getFileRenameForDup } from "../src/mergeUtils";
import { fsPromises as fs, path } from "./nodeModules";
import { writeOut } from "./output";

const CONFLICT_START = "`<<<<<<<`";
const CONFLICT_BASE = "`=======`";
const CONFLICT_END = "`>>>>>>>`";

export interface ResolveOpts {
  list?: boolean;
  keepLocal?: string;
  keepRemote?: string;
}

export type UnresolvedConflict =
  | {
      kind: "merged";
      key: string;
      blockCount: number;
    }
  | {
      kind: "duplicated";
      key: string;
      dupPath: string;
    };

function optionalField(value: string): string | undefined {
  return value === "" || value === "?" ? undefined : value;
}

/** Inverse of formatConflictLogLine; returns undefined for malformed lines. */
export function parseConflictLogLine(
  line: string
): ConflictLogEntry | undefined {
  const trimmed = line.trim();
  if (trimmed === "") return undefined;
  const tokens = trimmed.split(" ");
  const ts = new Date(tokens[0]);
  if (Number.isNaN(ts.getTime())) return undefined;

  let i = 1;
  const keyParts: string[] = [];
  while (i < tokens.length && !tokens[i].startsWith("walkEtag=")) {
    keyParts.push(tokens[i]);
    i += 1;
  }
  if (keyParts.length === 0) return undefined;

  let walkEtag: string | undefined;
  let writeEtag: string | undefined;
  let disposition: ConflictLogEntry["disposition"] | undefined;
  let resultFile: string | undefined;

  for (; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.startsWith("walkEtag=")) {
      walkEtag = optionalField(tok.slice("walkEtag=".length));
    } else if (tok.startsWith("writeEtag=")) {
      writeEtag = optionalField(tok.slice("writeEtag=".length));
    } else if (tok.startsWith("disposition=")) {
      const d = tok.slice("disposition=".length);
      if (
        d === "merged" ||
        d === "duplicated" ||
        d === "kept_local" ||
        d === "kept_remote"
      ) {
        disposition = d;
      }
    } else if (tok.startsWith("result=")) {
      resultFile = optionalField(
        tokens.slice(i).join(" ").slice("result=".length)
      );
      break;
    }
  }

  if (disposition === undefined) return undefined;
  return {
    ts,
    key: keyParts.join(" "),
    walkEtag,
    writeEtag,
    disposition,
    resultFile,
  };
}

/** Parse the append-only log, keeping the newest entry per key. */
export function parseConflictLog(text: string): ConflictLogEntry[] {
  const latest = new Map<string, ConflictLogEntry>();
  for (const line of text.split("\n")) {
    const entry = parseConflictLogLine(line);
    if (entry === undefined) continue;
    const prev = latest.get(entry.key);
    if (prev === undefined || entry.ts.getTime() >= prev.ts.getTime()) {
      latest.set(entry.key, entry);
    }
  }
  return [...latest.values()];
}

export function hasConflictMarkers(text: string): boolean {
  return (
    text.includes(CONFLICT_START) ||
    text.includes(CONFLICT_BASE) ||
    text.includes(CONFLICT_END)
  );
}

export function countConflictBlocks(text: string): number {
  const blocks = parseConflictMarkerBlocks(text);
  return blocks.length;
}

export interface ConflictMarkerBlock {
  localLines: string[];
  remoteLines: string[];
}

/** Extract complete marker blocks (local side = before `=======`). */
export function parseConflictMarkerBlocks(text: string): ConflictMarkerBlock[] {
  const blocks: ConflictMarkerBlock[] = [];
  let state: "outside" | "local" | "remote" = "outside";
  let localLines: string[] = [];
  let remoteLines: string[] = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (state === "outside") {
      if (t === CONFLICT_START) {
        state = "local";
        localLines = [];
        remoteLines = [];
      }
    } else if (state === "local") {
      if (t === CONFLICT_BASE) {
        state = "remote";
      } else if (t === CONFLICT_START) {
        localLines = [];
      } else {
        localLines.push(line);
      }
    } else {
      if (t === CONFLICT_END) {
        blocks.push({ localLines, remoteLines });
        state = "outside";
      } else {
        remoteLines.push(line);
      }
    }
  }
  return blocks;
}

/**
 * Replace EVERY complete conflict block with the chosen side. Returns
 * undefined when no block was applied or the text ends inside a block, so the
 * caller can refuse to write a half-resolved file.
 */
export function applyAllBlocksToText(
  text: string,
  side: "local" | "remote"
): string | undefined {
  const out: string[] = [];
  let state: "outside" | "local" | "remote" = "outside";
  let localLines: string[] = [];
  let remoteLines: string[] = [];
  let applied = 0;

  for (const line of text.split("\n")) {
    const t = line.trim();
    if (state === "outside") {
      if (t === CONFLICT_START) {
        state = "local";
        localLines = [];
        remoteLines = [];
      } else {
        out.push(line);
      }
    } else if (state === "local") {
      if (t === CONFLICT_BASE) {
        state = "remote";
      } else if (t === CONFLICT_START) {
        localLines = [];
      } else {
        localLines.push(line);
      }
    } else {
      if (t === CONFLICT_END) {
        out.push(...(side === "local" ? localLines : remoteLines));
        applied += 1;
        state = "outside";
      } else {
        remoteLines.push(line);
      }
    }
  }

  if (applied === 0 || state !== "outside") return undefined;
  return out.join("\n");
}

async function exists(absPath: string): Promise<boolean> {
  try {
    await fs.stat(absPath);
    return true;
  } catch {
    return false;
  }
}

function resolveInVault(vaultPath: string, key: string): string {
  const root = path.resolve(vaultPath);
  const abs = path.resolve(root, key);
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    throw new Error(`path escapes the vault: ${key}`);
  }
  return abs;
}

export async function collectUnresolvedConflicts(
  vaultPath: string
): Promise<UnresolvedConflict[]> {
  let logText = "";
  try {
    logText = await fs.readFile(
      path.join(vaultPath, CONFLICT_LOG_FILENAME),
      "utf8"
    );
  } catch {
    return [];
  }

  const out: UnresolvedConflict[] = [];
  for (const entry of parseConflictLog(logText)) {
    if (entry.disposition === "merged") {
      const abs = resolveInVault(vaultPath, entry.key);
      if (!(await exists(abs))) continue;
      const content = await fs.readFile(abs, "utf8").catch(() => "");
      if (!hasConflictMarkers(content)) continue;
      out.push({
        kind: "merged",
        key: entry.key,
        blockCount: countConflictBlocks(content),
      });
    } else if (entry.disposition === "duplicated") {
      let dupPath: string;
      try {
        dupPath = entry.resultFile ?? getFileRenameForDup(entry.key);
      } catch {
        continue;
      }
      const dupAbs = resolveInVault(vaultPath, dupPath);
      if (!(await exists(dupAbs))) continue;
      out.push({ kind: "duplicated", key: entry.key, dupPath });
    }
  }
  return out;
}

async function resolveMerged(
  vaultPath: string,
  key: string,
  side: "local" | "remote"
): Promise<void> {
  const abs = resolveInVault(vaultPath, key);
  const content = await fs.readFile(abs, "utf8");
  const applied = applyAllBlocksToText(content, side);
  if (applied === undefined) {
    throw new Error(
      `could not parse the conflict markers in ${key}; resolve it manually`
    );
  }
  await fs.writeFile(abs, applied, "utf8");
  writeOut(`resolved ${key} keeping ${side}`);
}

async function resolveDuplicated(
  vaultPath: string,
  key: string,
  dupPath: string,
  side: "local" | "remote"
): Promise<void> {
  const originalAbs = resolveInVault(vaultPath, key);
  const dupAbs = resolveInVault(vaultPath, dupPath);

  if (side === "local") {
    const localContent = await fs.readFile(dupAbs);
    await fs.writeFile(originalAbs, localContent);
    await fs.rm(dupAbs, { force: true });
    writeOut(`resolved ${key} keeping local (copied ${dupPath})`);
  } else {
    await fs.rm(dupAbs, { force: true });
    writeOut(`resolved ${key} keeping remote (removed ${dupPath})`);
  }
}

export async function resolveCommand(
  vaultPath: string,
  opts: ResolveOpts
): Promise<void> {
  const actions = [
    opts.list === true,
    opts.keepLocal !== undefined,
    opts.keepRemote !== undefined,
  ].filter(Boolean).length;
  if (actions > 1) {
    throw new Error(
      "use exactly one of --list, --keep-local <path>, --keep-remote <path>"
    );
  }

  const items = await collectUnresolvedConflicts(vaultPath);

  if (opts.keepLocal !== undefined || opts.keepRemote !== undefined) {
    const key = opts.keepLocal ?? opts.keepRemote;
    if (key === undefined) return;
    const side = opts.keepLocal !== undefined ? "local" : "remote";
    const item = items.find((x) => x.key === key);
    if (item === undefined) {
      throw new Error(`no unresolved conflict for ${key}`);
    }
    if (item.kind === "merged") {
      await resolveMerged(vaultPath, key, side);
    } else {
      await resolveDuplicated(vaultPath, key, item.dupPath, side);
    }
    return;
  }

  if (items.length === 0) {
    writeOut("no unresolved conflicts");
    return;
  }
  writeOut(`unresolved conflicts (${items.length}):`);
  for (const item of items) {
    if (item.kind === "merged") {
      writeOut(`  merged      ${item.key} (${item.blockCount} block(s))`);
    } else {
      writeOut(`  duplicated  ${item.key} (dup: ${item.dupPath})`);
    }
  }
}
