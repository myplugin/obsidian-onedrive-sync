// License: Apache-2.0 (see src/LICENSE)
// Tests for mergeCaseInsensitivePaths — the pre-move-detection pass that
// folds path keys differing only by letter case into one entry. OneDrive is
// case-insensitive; a local case-only directory rename must not be turned
// into a "move" PATCH onto the item that already occupies the destination
// name (OneDrive 409 nameAlreadyExists).

import "./_globalsSetup";
import "./_obsidianStub";

import { strict as assert } from "assert";
import { describe, it } from "mocha";
import type { MixedEntity } from "../src/baseTypes";
import { matchMoves, mergeCaseInsensitivePaths } from "../src/sync";

function makeEntity(opts: {
  key: string;
  hash?: string;
  size?: number;
  mtime?: number;
}): any {
  return {
    key: opts.key,
    keyRaw: opts.key,
    size: opts.size ?? 10,
    sizeRaw: opts.size ?? 10,
    sizeEnc: opts.size ?? 10,
    hash: opts.hash,
    mtimeCli: opts.mtime ?? 1000,
    mtimeSvr: opts.mtime ?? 1000,
  };
}

const OLD_DIR =
  "_attachments/Obsidian-Plugins/Copilot/skills/obsidian-markdown";
const NEW_DIR =
  "_attachments/obsidian-plugins/copilot/skills/obsidian-markdown";

describe("mergeCaseInsensitivePaths", () => {
  it("folds a case-only directory rename into the local spelling", () => {
    const mappings: Record<string, MixedEntity> = {
      [`${OLD_DIR}/`]: {
        key: `${OLD_DIR}/`,
        remote: makeEntity({ key: `${OLD_DIR}/` }),
        prevSync: makeEntity({ key: `${OLD_DIR}/` }),
      },
      [`${NEW_DIR}/`]: {
        key: `${NEW_DIR}/`,
        local: makeEntity({ key: `${NEW_DIR}/` }),
      },
      [`${OLD_DIR}/SKILL.md`]: {
        key: `${OLD_DIR}/SKILL.md`,
        remote: makeEntity({ key: `${OLD_DIR}/SKILL.md`, hash: "abc=" }),
        prevSync: makeEntity({ key: `${OLD_DIR}/SKILL.md`, hash: "abc=" }),
      },
      [`${NEW_DIR}/SKILL.md`]: {
        key: `${NEW_DIR}/SKILL.md`,
        local: makeEntity({ key: `${NEW_DIR}/SKILL.md`, hash: "abc=" }),
      },
    };

    const folded = mergeCaseInsensitivePaths(mappings);

    assert.equal(folded, 2);
    assert.deepEqual(Object.keys(mappings).sort(), [
      `${NEW_DIR}/`,
      `${NEW_DIR}/SKILL.md`,
    ]);
    const file = mappings[`${NEW_DIR}/SKILL.md`];
    assert.ok(file.local !== undefined);
    assert.ok(file.remote !== undefined);
    assert.ok(file.prevSync !== undefined);
    assert.equal(file.remote?.key, `${OLD_DIR}/SKILL.md`);
    assert.equal(file.prevSync?.key, `${OLD_DIR}/SKILL.md`);

    // The whole point: after folding, move detection has no source/target
    // pair left, so no "move onto itself" PATCH can be planned.
    matchMoves(mappings, true);
    const decisions = Object.values(mappings)
      .map((e) => e.decision)
      .filter((d) => d !== undefined);
    assert.deepEqual(decisions, []);
  });

  it("keeps the old-case remote-only entries (deleted locally) untouched", () => {
    const mappings: Record<string, MixedEntity> = {
      [`${OLD_DIR}/LICENSE`]: {
        key: `${OLD_DIR}/LICENSE`,
        remote: makeEntity({ key: `${OLD_DIR}/LICENSE`, hash: "lic=" }),
        prevSync: makeEntity({ key: `${OLD_DIR}/LICENSE`, hash: "lic=" }),
      },
      [`${NEW_DIR}/SKILL.md`]: {
        key: `${NEW_DIR}/SKILL.md`,
        local: makeEntity({ key: `${NEW_DIR}/SKILL.md`, hash: "abc=" }),
      },
    };

    assert.equal(mergeCaseInsensitivePaths(mappings), 0);
    assert.ok(mappings[`${OLD_DIR}/LICENSE`] !== undefined);
    assert.ok(mappings[`${NEW_DIR}/SKILL.md`] !== undefined);
  });

  it("keeps exactly one local spelling when a broken sync duplicated the tree", () => {
    // Both local spellings exist (a tree restored at the old-case path by an
    // earlier buggy sync). OneDrive can hold only one item, so the plan must
    // keep the spelling the user chose (the one that is NOT a remote key) and
    // drop the duplicate from the plan WITHOUT deleting it from disk.
    const mappings: Record<string, MixedEntity> = {
      [`${OLD_DIR}/SKILL.md`]: {
        key: `${OLD_DIR}/SKILL.md`,
        local: makeEntity({ key: `${OLD_DIR}/SKILL.md`, hash: "abc=" }),
        remote: makeEntity({ key: `${OLD_DIR}/SKILL.md`, hash: "abc=" }),
        prevSync: makeEntity({ key: `${OLD_DIR}/SKILL.md`, hash: "abc=" }),
      },
      [`${NEW_DIR}/SKILL.md`]: {
        key: `${NEW_DIR}/SKILL.md`,
        local: makeEntity({ key: `${NEW_DIR}/SKILL.md`, hash: "abc=" }),
      },
    };

    assert.equal(mergeCaseInsensitivePaths(mappings), 1);
    assert.deepEqual(Object.keys(mappings), [`${NEW_DIR}/SKILL.md`]);
    const entry = mappings[`${NEW_DIR}/SKILL.md`];
    assert.ok(entry.local !== undefined);
    assert.ok(entry.remote !== undefined);
    assert.ok(entry.prevSync !== undefined);
  });

  it("folds duplicate remote entities down to one (stale prev-remote artifacts)", () => {
    // The old-case entry and a stale new-case remote entity can coexist after
    // a partial sync. OneDrive only ever has one item, so the plan must not
    // treat the pair as two remote files.
    const mappings: Record<string, MixedEntity> = {
      [`${OLD_DIR}/SKILL.md`]: {
        key: `${OLD_DIR}/SKILL.md`,
        remote: makeEntity({ key: `${OLD_DIR}/SKILL.md`, hash: "abc=" }),
        prevSync: makeEntity({ key: `${OLD_DIR}/SKILL.md`, hash: "abc=" }),
      },
      [`${NEW_DIR}/SKILL.md`]: {
        key: `${NEW_DIR}/SKILL.md`,
        local: makeEntity({ key: `${NEW_DIR}/SKILL.md`, hash: "abc=" }),
        remote: makeEntity({ key: `${NEW_DIR}/SKILL.md`, hash: "abc=" }),
      },
    };

    assert.equal(mergeCaseInsensitivePaths(mappings), 1);
    assert.deepEqual(Object.keys(mappings), [`${NEW_DIR}/SKILL.md`]);
    matchMoves(mappings, true);
    assert.equal(mappings[`${NEW_DIR}/SKILL.md`].decision, undefined);
  });

  it("does not fold when the remote item is missing from the walk", () => {
    // prevSync-only on the old spelling + local on the new spelling: folding
    // would turn a "re-upload" into "remote deleted, delete local".
    const mappings: Record<string, MixedEntity> = {
      [`${OLD_DIR}/SKILL.md`]: {
        key: `${OLD_DIR}/SKILL.md`,
        prevSync: makeEntity({ key: `${OLD_DIR}/SKILL.md`, hash: "abc=" }),
      },
      [`${NEW_DIR}/SKILL.md`]: {
        key: `${NEW_DIR}/SKILL.md`,
        local: makeEntity({ key: `${NEW_DIR}/SKILL.md`, hash: "abc=" }),
      },
    };

    assert.equal(mergeCaseInsensitivePaths(mappings), 0);
    assert.equal(Object.keys(mappings).length, 2);
  });

  it("does not fold unrelated paths", () => {
    const mappings: Record<string, MixedEntity> = {
      "notes/a.md": {
        key: "notes/a.md",
        remote: makeEntity({ key: "notes/a.md" }),
        prevSync: makeEntity({ key: "notes/a.md" }),
      },
      "notes/b.md": {
        key: "notes/b.md",
        local: makeEntity({ key: "notes/b.md" }),
      },
    };

    assert.equal(mergeCaseInsensitivePaths(mappings), 0);
    assert.deepEqual(Object.keys(mappings).sort(), [
      "notes/a.md",
      "notes/b.md",
    ]);
  });

  it("folds case-only file renames in the same folder", () => {
    const mappings: Record<string, MixedEntity> = {
      "notes/Skill.md": {
        key: "notes/Skill.md",
        remote: makeEntity({ key: "notes/Skill.md", hash: "abc=" }),
        prevSync: makeEntity({ key: "notes/Skill.md", hash: "abc=" }),
      },
      "notes/SKILL.md": {
        key: "notes/SKILL.md",
        local: makeEntity({ key: "notes/SKILL.md", hash: "abc=" }),
      },
    };

    assert.equal(mergeCaseInsensitivePaths(mappings), 1);
    assert.deepEqual(Object.keys(mappings), ["notes/SKILL.md"]);
    matchMoves(mappings, true);
    assert.equal(mappings["notes/SKILL.md"].decision, undefined);
  });
});
