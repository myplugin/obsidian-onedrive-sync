import "./_obsidianStub";

import { strict as assert } from "assert";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import { NodeFs } from "../cli/fsLocalNode";

const bytes = (s: string): ArrayBuffer => {
  const view = new TextEncoder().encode(s);
  return view.buffer.slice(
    view.byteOffset,
    view.byteOffset + view.byteLength
  ) as ArrayBuffer;
};

const findFile = async (root: string, name: string): Promise<string> => {
  const entries = await fs.readdir(root, { recursive: true });
  const match = entries.find((entry) => path.basename(entry) === name);
  assert.ok(match, `expected ${name} under ${root}`);
  return path.join(root, match);
};

describe("cli NodeFs: trash instead of permanent delete", () => {
  let root: string;
  let vault: string;
  let trash: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "ods-nodefs-"));
    vault = path.join(root, "vault");
    trash = path.join(root, "trash");
    await fs.mkdir(vault, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it("moves a deleted file to the trash directory", async () => {
    const fsLocal = new NodeFs(vault, undefined, trash);
    await fsLocal.writeFile(
      "note.md",
      bytes("hello"),
      Date.now(),
      0,
      undefined
    );
    await fsLocal.rm("note.md");

    await assert.rejects(fs.stat(path.join(vault, "note.md")), /ENOENT/);
    const trashed = await findFile(trash, "note.md");
    assert.equal(await fs.readFile(trashed, "utf8"), "hello");
  });

  it("moves a deleted folder with its contents to the trash", async () => {
    const fsLocal = new NodeFs(vault, undefined, trash);
    await fsLocal.mkdir("folder/");
    await fsLocal.writeFile(
      "folder/note.md",
      bytes("nested"),
      Date.now(),
      0,
      undefined
    );
    await fsLocal.rm("folder/");

    await assert.rejects(fs.stat(path.join(vault, "folder")), /ENOENT/);
    const trashed = await findFile(trash, "note.md");
    assert.equal(await fs.readFile(trashed, "utf8"), "nested");
  });

  it("keeps permanent delete when no trash dir is configured", async () => {
    const fsLocal = new NodeFs(vault);
    await fsLocal.writeFile(
      "note.md",
      bytes("hello"),
      Date.now(),
      0,
      undefined
    );
    await fsLocal.rm("note.md");
    await assert.rejects(fs.stat(path.join(vault, "note.md")), /ENOENT/);
  });
});
