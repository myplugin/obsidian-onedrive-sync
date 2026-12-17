// Pure summary of a persisted sync plan (the JSON written by
// insertSyncPlanRecordByVault). Used by `sync --dry-run`.

import type { SyncPlanType } from "../src/sync";

const NOOP_DECISIONS = new Set([
  "equal",
  "only_history",
  "conflict_created_then_do_nothing",
  "folder_existed_both_then_do_nothing",
  "folder_to_skip",
  "local_is_created_too_large_then_do_nothing",
  "remote_is_created_too_large_then_do_nothing",
]);

export interface SyncPlanSummaryEntry {
  key: string;
  decision: string;
}

export interface SyncPlanSummary {
  total: number;
  changed: number;
  decisionCounts: Record<string, number>;
  sample: SyncPlanSummaryEntry[];
}

export function summarizeSyncPlan(
  plan: SyncPlanType,
  sampleLimit = 20
): SyncPlanSummary {
  const decisionCounts: Record<string, number> = {};
  const sample: SyncPlanSummaryEntry[] = [];
  let total = 0;
  let changed = 0;

  for (const [key, value] of Object.entries(plan)) {
    if (key === "/$@meta") continue;
    total += 1;
    const decision = (value as { decision?: string }).decision ?? "(unknown)";
    decisionCounts[decision] = (decisionCounts[decision] ?? 0) + 1;
    if (!NOOP_DECISIONS.has(decision)) {
      changed += 1;
      if (sample.length < sampleLimit) {
        sample.push({ key, decision });
      }
    }
  }

  return { total, changed, decisionCounts, sample };
}
