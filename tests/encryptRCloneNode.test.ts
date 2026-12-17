import "./_globalsSetup";

import { strict as assert } from "assert";

import { CipherRclone } from "../src/encryptRClone";

// Under plain Node there is no Web Worker, so the CLI (and tests) use the
// in-process cipher fallback. The plugin build still uses workers.
describe("CipherRclone without Worker", () => {
  it("round-trips file names and content in-process", async () => {
    const cipher = new CipherRclone("test-password", 5);
    try {
      const name = "folder/hello.md";
      const encName = await cipher.encryptNameByCallingWorker(name);
      assert.notEqual(encName, name);
      assert.equal(await cipher.decryptNameByCallingWorker(encName), name);

      const content = new TextEncoder().encode("hello world");
      const encContent = await cipher.encryptContentByCallingWorker(
        content.buffer.slice(
          content.byteOffset,
          content.byteOffset + content.byteLength
        ) as ArrayBuffer
      );
      const decContent = await cipher.decryptContentByCallingWorker(encContent);
      assert.equal(new TextDecoder().decode(decContent), "hello world");
    } finally {
      cipher.closeResources();
    }
  });
});
