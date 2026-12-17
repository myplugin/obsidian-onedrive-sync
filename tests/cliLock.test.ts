import { strict as assert } from "assert";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import { acquireRunLock } from "../cli/lock";

describe("cli run lock", () => {
  let baseDir: string;

  beforeEach(async () => {
    baseDir = await fs.mkdtemp(path.join(os.tmpdir(), "ods-lock-"));
  });

  afterEach(async () => {
    await fs.rm(baseDir, { recursive: true, force: true });
  });

  it("rejects a second acquisition for the same vault", async () => {
    const lock = await acquireRunLock(baseDir, path.join(baseDir, "vault"));
    try {
      await assert.rejects(
        acquireRunLock(baseDir, path.join(baseDir, "vault")),
        /already running/
      );
    } finally {
      await lock.release();
    }
  });

  it("releases and allows a re-acquisition", async () => {
    const vault = path.join(baseDir, "vault");
    const first = await acquireRunLock(baseDir, vault);
    await first.release();
    const second = await acquireRunLock(baseDir, vault);
    await second.release();
  });

  it("replaces a stale lock whose process is gone", async () => {
    const vault = path.join(baseDir, "vault");
    const first = await acquireRunLock(baseDir, vault);
    const lockPath = first.path;
    await first.release();
    await fs.writeFile(
      lockPath,
      JSON.stringify({
        pid: 99999999,
        startedAt: new Date(0).toISOString(),
        vaultPath: path.resolve(vault),
      }),
      "utf8"
    );

    const second = await acquireRunLock(baseDir, vault);
    await second.release();
    await assert.rejects(fs.stat(lockPath), /ENOENT/);
  });

  it("allows different vaults to run concurrently", async () => {
    const first = await acquireRunLock(baseDir, path.join(baseDir, "a"));
    const second = await acquireRunLock(baseDir, path.join(baseDir, "b"));
    await first.release();
    await second.release();
  });
});
