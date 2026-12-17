import { strict as assert } from "assert";
import http from "node:http";
import type { AddressInfo } from "node:net";

import { requestUrl } from "../cli/obsidianStub";

// Regression: requestUrl used to call res.text() and then res.arrayBuffer().
// A fetch Response body is single-use, so real requests threw
// "Body is unusable". Use a real HTTP server (not a hand-written mock) so the
// test exercises the real fetch Response.
describe("cli obsidian stub: requestUrl", () => {
  let server: http.Server;
  let baseUrl: string;

  before(async () => {
    server = http.createServer((req, res) => {
      if (req.url === "/json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"hello":"world"}');
        return;
      }
      if (req.url === "/binary") {
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        res.end(Buffer.from([0, 1, 2, 255]));
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end('{"error":"not found"}');
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve)
    );
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  });

  it("reads text, json and arrayBuffer from one real response", async () => {
    const res = await requestUrl({ url: `${baseUrl}/json` });
    assert.equal(res.status, 200);
    assert.equal(res.headers["content-type"], "application/json");
    assert.equal(res.text, '{"hello":"world"}');
    assert.deepEqual(res.json, { hello: "world" });
    assert.equal(
      new TextDecoder().decode(res.arrayBuffer),
      '{"hello":"world"}'
    );
  });

  it("preserves binary bytes in arrayBuffer", async () => {
    const res = await requestUrl({ url: `${baseUrl}/binary` });
    assert.deepEqual([...new Uint8Array(res.arrayBuffer)], [0, 1, 2, 255]);
  });

  it("returns non-2xx with throw:false and throws with throw:true", async () => {
    const res = await requestUrl({
      url: `${baseUrl}/missing`,
      throw: false,
    });
    assert.equal(res.status, 404);
    assert.deepEqual(res.json, { error: "not found" });

    await assert.rejects(
      requestUrl({ url: `${baseUrl}/missing`, throw: true }),
      /requestUrl: 404/
    );
  });
});
