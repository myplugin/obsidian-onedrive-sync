import { strict as assert } from "assert";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import { appendConflictLogToVault } from "../cli/conflictLogNode";
import {
  CONFLICT_LOG_FILENAME,
  type ConflictLogEntry,
} from "../src/conflictLog";

describe("cli conflict log", () => {
  let vault: string;

  beforeEach(async () => {
    vault = await fs.mkdtemp(path.join(os.tmpdir(), "ods-conflict-log-"));
  });

  afterEach(async () => {
    await fs.rm(vault, { recursive: true, force: true });
  });

  it("appends one line per entry using the shared formatter", async () => {
    const entries: ConflictLogEntry[] = [
      {
        ts: new Date("2026-01-01T00:00:00.000Z"),
        key: "a.md",
        disposition: "merged",
        resultFile: "a.md",
      },
      {
        ts: new Date("2026-01-01T00:01:00.000Z"),
        key: "b.md",
        disposition: "duplicated",
      },
    ];
    await appendConflictLogToVault(vault, entries);
    const text = await fs.readFile(
      path.join(vault, CONFLICT_LOG_FILENAME),
      "utf8"
    );
    const lines = text.trimEnd().split("\n");
    assert.equal(lines.length, 2);
    assert.match(lines[0], /a\.md .*disposition=merged/);
    assert.match(lines[1], /b\.md .*disposition=duplicated/);
  });

  it("does not create a log for an empty result", async () => {
    await appendConflictLogToVault(vault, []);
    await assert.rejects(
      fs.stat(path.join(vault, CONFLICT_LOG_FILENAME)),
      /ENOENT/
    );
  });
});
