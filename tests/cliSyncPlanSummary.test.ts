import { strict as assert } from "assert";

import { summarizeSyncPlan } from "../cli/syncPlanSummary";
import type { SyncPlanType } from "../src/sync";

const plan = {
  "/$@meta": { decision: "meta" },
  "a.md": { decision: "equal" },
  "b.md": { decision: "local_is_modified_then_push" },
  "c/": { decision: "folder_to_skip" },
  "d.md": { decision: "conflict_created_then_do_nothing" },
  "e.md": { decision: "remote_is_modified_then_pull" },
} as unknown as SyncPlanType;

describe("cli sync plan summary", () => {
  it("counts total and changed entries, skipping meta and no-ops", () => {
    const summary = summarizeSyncPlan(plan);
    assert.equal(summary.total, 5);
    assert.equal(summary.changed, 2);
    assert.deepEqual(
      summary.sample.map((x) => x.key),
      ["b.md", "e.md"]
    );
    assert.equal(summary.decisionCounts.equal, 1);
    assert.equal(summary.decisionCounts.local_is_modified_then_push, 1);
  });

  it("respects the sample limit", () => {
    const summary = summarizeSyncPlan(plan, 1);
    assert.equal(summary.changed, 2);
    assert.equal(summary.sample.length, 1);
    assert.equal(summary.sample[0].key, "b.md");
  });
});
