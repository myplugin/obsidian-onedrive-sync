import { strict as assert } from "assert";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import { collectUnresolvedConflicts, resolveCommand } from "../cli/resolve";
import {
  CONFLICT_LOG_FILENAME,
  type ConflictLogEntry,
  formatConflictLogLine,
} from "../src/conflictLog";

const MERGED = [
  "before",
  "`<<<<<<<`",
  "local line",
  "`=======`",
  "remote line",
  "`>>>>>>>`",
  "after",
  "",
].join("\n");

async function appendEntry(
  vault: string,
  entry: Omit<ConflictLogEntry, "ts">
): Promise<void> {
  await fs.appendFile(
    path.join(vault, CONFLICT_LOG_FILENAME),
    formatConflictLogLine({ ...entry, ts: new Date("2026-01-01T00:00:00Z") }),
    "utf8"
  );
}

describe("cli resolve", () => {
  let vault: string;

  beforeEach(async () => {
    vault = await fs.mkdtemp(path.join(os.tmpdir(), "ods-resolve-"));
  });

  afterEach(async () => {
    await fs.rm(vault, { recursive: true, force: true });
  });

  it("lists unresolved merged and duplicated conflicts", async () => {
    await fs.writeFile(path.join(vault, "note.md"), MERGED, "utf8");
    await appendEntry(vault, { key: "note.md", disposition: "merged" });

    await fs.writeFile(path.join(vault, "a.md"), "remote", "utf8");
    await fs.writeFile(path.join(vault, "a.dup.md"), "local", "utf8");
    await appendEntry(vault, { key: "a.md", disposition: "duplicated" });

    const items = await collectUnresolvedConflicts(vault);
    assert.equal(items.length, 2);
    const merged = items.find((x) => x.key === "note.md");
    assert.equal(merged?.kind, "merged");
    if (merged?.kind === "merged") {
      assert.equal(merged.blockCount, 1);
    }
    const dup = items.find((x) => x.key === "a.md");
    assert.equal(dup?.kind, "duplicated");
    if (dup?.kind === "duplicated") {
      assert.equal(dup.dupPath, "a.dup.md");
    }
  });

  it("keeps the local side of a merged file", async () => {
    await fs.writeFile(path.join(vault, "note.md"), MERGED, "utf8");
    await appendEntry(vault, { key: "note.md", disposition: "merged" });

    await resolveCommand(vault, { keepLocal: "note.md" });
    const content = await fs.readFile(path.join(vault, "note.md"), "utf8");
    assert.equal(content, "before\nlocal line\nafter\n");
  });

  it("keeps the remote side of a merged file", async () => {
    await fs.writeFile(path.join(vault, "note.md"), MERGED, "utf8");
    await appendEntry(vault, { key: "note.md", disposition: "merged" });

    await resolveCommand(vault, { keepRemote: "note.md" });
    const content = await fs.readFile(path.join(vault, "note.md"), "utf8");
    assert.equal(content, "before\nremote line\nafter\n");
  });

  it("keep-local copies the .dup over the original and removes it", async () => {
    await fs.writeFile(path.join(vault, "a.md"), "remote", "utf8");
    await fs.writeFile(path.join(vault, "a.dup.md"), "local", "utf8");
    await appendEntry(vault, { key: "a.md", disposition: "duplicated" });

    await resolveCommand(vault, { keepLocal: "a.md" });
    assert.equal(await fs.readFile(path.join(vault, "a.md"), "utf8"), "local");
    await assert.rejects(fs.stat(path.join(vault, "a.dup.md")), /ENOENT/);
  });

  it("keep-remote keeps the original and removes the .dup", async () => {
    await fs.writeFile(path.join(vault, "a.md"), "remote", "utf8");
    await fs.writeFile(path.join(vault, "a.dup.md"), "local", "utf8");
    await appendEntry(vault, { key: "a.md", disposition: "duplicated" });

    await resolveCommand(vault, { keepRemote: "a.md" });
    assert.equal(await fs.readFile(path.join(vault, "a.md"), "utf8"), "remote");
    await assert.rejects(fs.stat(path.join(vault, "a.dup.md")), /ENOENT/);
  });

  it("reports no unresolved conflicts when the log is absent", async () => {
    await resolveCommand(vault, { list: true });
  });
});
