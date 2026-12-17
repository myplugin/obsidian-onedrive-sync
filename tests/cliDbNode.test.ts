// `_obsidianStub` and `_globalsSetup` must load before src/localdb (which the
// CLI db module imports for its table-name constants).
import "./_obsidianStub";
import "./_globalsSetup";

import { strict as assert } from "assert";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import { FileForage } from "../cli/dbNode";

describe("cli NodeDb: FileForage persistence", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "ods-db-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("preserves ArrayBuffer values across instances", async () => {
    const first = new FileForage("contents", dir);
    await first.setItem("k", new Uint8Array([1, 2, 3]).buffer);
    await first.flush();

    const second = new FileForage("contents", dir);
    const value = await second.getItem<ArrayBuffer>("k");
    assert.ok(value instanceof ArrayBuffer);
    assert.deepEqual([...new Uint8Array(value)], [1, 2, 3]);
  });

  it("preserves Uint8Array values across instances", async () => {
    const first = new FileForage("contents", dir);
    await first.setItem("k", new Uint8Array([4, 5, 6]));
    await first.flush();

    const second = new FileForage("contents", dir);
    const value = await second.getItem<Uint8Array>("k");
    assert.ok(value instanceof Uint8Array);
    assert.deepEqual([...value], [4, 5, 6]);
  });

  it("leaves plain JSON values unchanged", async () => {
    const first = new FileForage("records", dir);
    const record = { key: "a.md", mtime: 123, nested: { ok: true } };
    await first.setItem("k", record);
    await first.flush();

    const second = new FileForage("records", dir);
    assert.deepEqual(await second.getItem("k"), record);
  });
});
