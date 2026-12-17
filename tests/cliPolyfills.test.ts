import "../cli/polyfills";

import { strict as assert } from "assert";

describe("cli polyfills", () => {
  it("exposes the globals the bundled sync core needs", () => {
    const w = (globalThis as unknown as { window: Record<string, any> }).window;
    assert.equal(typeof w.moment, "function");
    assert.equal(typeof w.setTimeout, "function");
    assert.equal(typeof w.clearTimeout, "function");
    assert.ok(w.crypto?.subtle);
    assert.equal(typeof w.moment(0).toISOString, "function");
    assert.equal(typeof w.moment(0).format, "function");
  });
});
