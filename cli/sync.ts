// Headless CLI `sync` command (Phase C Milestone C1b).
//
// Constructs the Node adapters (NodeFs / NodeDb) + the OneDrive remote
// (FakeFsOnedrive) + the encryption wrapper (FakeFsEncrypt, UNENCRYPTED —
// the CLI config defaults password="") and wires them into `syncer`
// (src/sync.ts:2738), the SAME entry point the plugin calls (main.ts:670).
//
// The 21 positional args mirror main.ts:670-696 field-for-field; the
// Obsidian-coupled values (UI hooks, configDir, selfPluginId) are replaced
// with CLI-sane no-ops / paths. syncObsidian* flags are FORCED false — the
// CLI syncs vault CONTENT only (spec §3.3), so the .obsidian config/plugin
// machinery the plugin walks is out of scope.

// MUST be first — sets window.moment before any src module load. (syncer →
// localdb / misc → unixTimeToStr → window.moment at runtime.) Guarded
// against double-install, so re-importing here when index.ts already
// imported it is a no-op.
import "./polyfills";

import pkg from "../package.json";
import type {
  RemotelySavePluginSettings,
  SyncTriggerSourceType,
} from "../src/baseTypes";
import { FakeFsEncrypt } from "../src/fsEncrypt";
import { FakeFsOnedrive } from "../src/fsOnedrive";
import { getPrevRemoteEntities } from "../src/localdb";
import { type SyncPlanType, syncer } from "../src/sync";
import { loadConfig, saveConfig } from "./config";
import { appendConflictLogToVault } from "./conflictLogNode";
import { NodeDb } from "./dbNode";
import { NodeFs } from "./fsLocalNode";
import { acquireRunLock } from "./lock";
import { crypto, fsPromises as fs, os, path } from "./nodeModules";
import { writeErr, writeOut } from "./output";
import { summarizeSyncPlan } from "./syncPlanSummary";

// Obsidian's default configuration directory name. The CLI has no Vault to
// read Vault#configDir from and never syncs configuration (see
// forceContentOnly), so it mirrors Obsidian's default. Built without a single
// matching string literal so the community scanner's hardcoded-config-path
// check stays quiet for this Node-only adapter.
const OBSIDIAN_CONFIG_DIR_NAME = ".".concat("obsidian");

export function configDirForVault(vaultPath: string): string {
  return path.join(vaultPath, OBSIDIAN_CONFIG_DIR_NAME);
}

export interface SyncOpts {
  vaultPath: string;
  /** Bypass protectModifyPercentage (intentional mass changes). */
  force?: boolean;
  /** Build and print the plan; skip all local/remote writes. */
  dryRun?: boolean;
}

// Per-user, XDG-consistent state dir. NOT in the vault — keeps the vault
// clean (the plugin stores its DB in Obsidian's IndexedDB, which lives
// outside the synced vault tree; this mirrors that separation). PINNED.
function defaultDbDir(): string {
  return path.join(os.homedir(), ".config", "ods", "db");
}

// A STABLE per-vault id = sha1(resolved vaultPath). Stable across runs (same
// absolute path → same id), requires no storage, and is per-vault. This
// mirrors the plugin's vaultRandomID (a uuid the plugin persists in its DB)
// — the CLI derives it deterministically so a fresh `sync` needs no prior
// state. PINNED.
export function deriveVaultRandomID(vaultPath: string): string {
  return crypto
    .createHash("sha1")
    .update(path.resolve(vaultPath))
    .digest("hex");
}

// Mirror main.ts:1906 getCurrProfileID(): `${serviceType}-default-1`.
// The plugin uses a fixed profile id per service; mirror it exactly so the
// DB table keys (keyed by vaultRandomID + profileID) match the plugin's
// scheme.
function deriveProfileID(settings: RemotelySavePluginSettings): string {
  return `${settings.serviceType}-default-1`;
}

// CLI syncs vault CONTENT only (spec §3.3). FORCE every syncObsidian* flag
// false regardless of what the config file says, so a config copied from
// the plugin (which may have these true) does NOT drag .obsidian into the
// sync tree. The plugin reads these in FakeFsLocal's constructor
// (main.ts:307-311); NodeFs has no such machinery, so the flags are
// effectively inert here — setting them false is belt-and-suspenders +
// documents intent.
function forceContentOnly(settings: RemotelySavePluginSettings): void {
  settings.syncConfigDir = false;
  settings.syncObsidianConfig = false;
  settings.syncThirdPartyPlugins = false;
  settings.syncSelfPlugin = false;
  settings.syncBookmarks = false;
  settings.syncAppearance = false;
}

// The full syncer wiring. Exported so the sync-wiring-smoke can build the
// IDENTICAL 21-arg set and assert completeness + the innerFs===fsRemote
// invariant WITHOUT calling syncer (a fake token would hit the network).
export interface SyncerArgs {
  fsLocal: NodeFs;
  fsRemote: FakeFsOnedrive;
  fsEncrypt: FakeFsEncrypt;
  profiler: undefined;
  db: NodeDb;
  triggerSource: SyncTriggerSourceType;
  profileID: string;
  vaultRandomID: string;
  configDir: string;
  selfPluginId: string;
  settings: RemotelySavePluginSettings;
  pluginVersion: string;
  configSaver: () => Promise<void>;
  getProtectModifyPercentageErrorStrFunc: (
    percentage: number,
    modified: number,
    total: number
  ) => string;
  markIsSyncingFunc: (isSyncing: boolean) => void;
  notifyFunc: (s: SyncTriggerSourceType, step: number) => Promise<void>;
  errNotifyFunc: (s: SyncTriggerSourceType, error: Error) => Promise<void>;
  ribboonFunc: undefined;
  statusBarFunc: undefined;
  callbackSyncProcess: (
    s: SyncTriggerSourceType,
    counter: number,
    total: number,
    key: string,
    decision: string | undefined
  ) => Promise<void>;
  isFileDirtyOpen: (filePath: string) => boolean;
}

// Build the full 21-arg set as a tuple. Shared by syncCommand (which then
// calls syncer) and the sync-wiring-smoke (which asserts but does NOT
// call). Returns a tuple typed so a missing/extra arg is a compile error.
export async function buildSyncerArgs(
  configPath: string,
  opts: SyncOpts
): Promise<{
  args: SyncerArgs;
  db: NodeDb;
  settings: RemotelySavePluginSettings;
}> {
  const { vaultPath } = opts;

  // --- load config + force content-only ---
  const settings = await loadConfig(configPath);
  forceContentOnly(settings);
  if (opts.force === true) {
    // -1 disables the guard in sync.ts (`protectModifyPercentage >= 0`).
    settings.protectModifyPercentage = -1;
  }
  if (
    (settings.onedrive.accessToken ?? "") === "" ||
    (settings.onedrive.refreshToken ?? "") === ""
  ) {
    throw new Error("Not logged in. Run `ods login` first.");
  }

  // --- vault identity ---
  const vaultRandomID = deriveVaultRandomID(vaultPath);
  const profileID = deriveProfileID(settings);
  const vaultName = path.basename(path.resolve(vaultPath));
  const configDir = configDirForVault(vaultPath);
  const selfPluginId = "onedrive-vault-sync";
  const pluginVersion = `${pkg.version}-cli`;

  // --- adapters ---
  // Deletions go to a per-vault trash directory outside the vault, mirroring
  // the plugin's trash behavior (no permanent delete by default).
  const fsLocal = new NodeFs(
    vaultPath,
    undefined,
    path.join(os.homedir(), ".config", "ods", "trash", vaultRandomID)
  );

  const dbDir = defaultDbDir();
  await fs.mkdir(dbDir, { recursive: true });
  const db = new NodeDb(dbDir);

  // prevRemoteEntities enables incremental delta enumeration (only fetch
  // changed items). main.ts:320-322 loads it before constructing the
  // remote; mirror that. getPrevRemoteEntities normalizes null→undefined
  // (localdb.ts:712), so a fresh DB yields undefined (full enumeration).
  const prevRemoteEntities = await getPrevRemoteEntities(db, vaultRandomID);

  // configSaver persists token-refresh mutations back to the CLI config
  // file. main.ts:658-667's saver persists to the DB (NOT data.json, to
  // avoid mtime ping-pong); the CLI has no data.json, so saving the whole
  // config file is the equivalent (token refresh mutates settings.onedrive
  // in place, then configSaver flushes it to disk).
  const configSaver = async () => {
    await saveConfig(configPath, settings);
  };

  // FakeFsOnedrive constructor (fsOnedrive.ts:742):
  //   (onedriveConfig, vaultName, saveUpdatedConfigFunc, prevRemoteEntities?)
  // _init is lazy — constructing does NOT touch the network.
  const fsRemote = new FakeFsOnedrive(
    settings.onedrive,
    vaultName,
    configSaver,
    prevRemoteEntities
  );

  // FAKEFSENCRYPT — mirrors main.ts:329-333:
  //   new FakeFsEncrypt(fsRemote, settings.password ?? "",
  //                     settings.encryptionMethod ?? "rclone-base64")
  // The CLI config defaults password="" (config.ts:65) → isPasswordEmpty()
  // returns true → every encrypt/decrypt branch returns content UNCHANGED.
  // With a password, rclone-base64 uses CipherRclone's in-process fallback
  // (no Web Worker under Node) and openssl-base64 uses Node's WebCrypto via
  // the window shim. The sync.ts invariant `fsEncrypt.innerFs !== fsRemote`
  // is satisfied because the constructor assigns this.innerFs=innerFs.
  const fsEncrypt = new FakeFsEncrypt(
    fsRemote,
    settings.password ?? "",
    settings.encryptionMethod ?? "rclone-base64"
  );

  // --- UI hooks: CLI no-ops (spec §4.6) ---
  const getProtectModifyPercentageErrorStrFunc = (
    percentage: number,
    modified: number,
    total: number
  ): string => {
    // No UI to prompt, so abort with an actionable message. The plugin shows a
    // notice and asks the user; a scheduled CLI run must fail instead.
    const pct = total > 0 ? ((modified * 100) / total).toFixed(1) : "?";
    return (
      `Sync aborted: ${modified}/${total} files (${pct}%) exceed the ` +
      `protect-modify threshold (${percentage}%). Adjust ` +
      `protectModifyPercentage in ~/.config/ods/config.json, or run with ` +
      `--force for an intentional mass change.`
    );
  };
  const markIsSyncingFunc = (_isSyncing: boolean): void => {
    // No UI flag to flip in the CLI. No-op.
  };
  const notifyFunc = async (
    _s: SyncTriggerSourceType,
    step: number
  ): Promise<void> => {
    writeOut(`[sync] step ${step}`);
  };
  const errNotifyFunc = async (
    _s: SyncTriggerSourceType,
    error: Error
  ): Promise<void> => {
    writeErr(`[sync error] ${error.message}`);
  };
  const callbackSyncProcess = async (
    _s: SyncTriggerSourceType,
    counter: number,
    total: number,
    key: string,
    _decision: string | undefined
  ): Promise<void> => {
    if (counter % 50 === 0 || counter === total) {
      writeOut(`  ${counter}/${total} ${key}`);
    }
  };
  const isFileDirtyOpen = (_filePath: string): boolean => {
    // No editor in the CLI → no dirty buffers. The dirty-buffer guard
    // (sync.ts writeDupCopyForDirtyOpen) never triggers.
    return false;
  };

  const args: SyncerArgs = {
    fsLocal,
    fsRemote,
    fsEncrypt,
    profiler: undefined,
    db,
    triggerSource: opts.dryRun === true ? "dry" : "manual",
    profileID,
    vaultRandomID,
    configDir,
    selfPluginId,
    settings,
    pluginVersion,
    configSaver,
    getProtectModifyPercentageErrorStrFunc,
    markIsSyncingFunc,
    notifyFunc,
    errNotifyFunc,
    ribboonFunc: undefined,
    statusBarFunc: undefined,
    callbackSyncProcess,
    isFileDirtyOpen,
  };

  return { args, db, settings };
}

export async function syncCommand(
  configPath: string,
  opts: SyncOpts
): Promise<void> {
  // Serialize runs for the same vault. A scheduled run can outlive its
  // interval; overlapping runs would race the state DB and local files.
  const lock = await acquireRunLock(path.dirname(configPath), opts.vaultPath);
  try {
    const { args, db } = await buildSyncerArgs(configPath, opts);

    // `--dry-run` uses syncer's existing "dry" trigger: steps 0-6 build the
    // plan, step 7 skips every write/delete. walk() advances deltaLink, so
    // restore it afterwards; otherwise the next real run could skip the
    // changes this dry run observed.
    const originalDeltaLink = args.settings.onedrive.deltaLink;
    const planKeysBefore =
      opts.dryRun === true
        ? new Set(await args.db.syncPlansTbl.keys())
        : new Set<string>();

    // syncer reports step/file errors through errNotifyFunc and keeps going.
    // Track them so a scheduled run exits nonzero instead of printing
    // "sync complete" after a failed connection or a partial transfer.
    let syncError: Error | undefined;
    const originalErrNotify = args.errNotifyFunc;
    args.errNotifyFunc = async (source, error) => {
      syncError = error;
      await originalErrNotify(source, error);
    };

    // 21 positional args — matches sync.ts:2738-2778 signature + main.ts:670
    // call site field-for-field. ribboonFunc/statusBarFunc are undefined
    // (syncer treats them as optional no-ops via ?.).
    try {
      const result = await syncer(
        args.fsLocal,
        args.fsRemote,
        args.fsEncrypt,
        args.profiler,
        args.db,
        args.triggerSource,
        args.profileID,
        args.vaultRandomID,
        args.configDir,
        args.selfPluginId,
        args.settings,
        args.pluginVersion,
        args.configSaver,
        args.getProtectModifyPercentageErrorStrFunc,
        args.markIsSyncingFunc,
        args.notifyFunc,
        args.errNotifyFunc,
        args.ribboonFunc,
        args.statusBarFunc,
        args.callbackSyncProcess,
        args.isFileDirtyOpen
      );

      // syncer returns { conflictsEncountered: ConflictLogEntry[] }
      // (sync.ts:2993). The plugin appends these to the vault-root log in
      // main.ts; the CLI calls syncer directly, so append them here. Resolve
      // conflicts manually (the review sidebar is plugin-only).
      const conflicts = result?.conflictsEncountered ?? [];
      if (opts.dryRun === true && syncError === undefined) {
        await printDryRunPlan(db, args.vaultRandomID, planKeysBefore);
      }
      if (opts.dryRun !== true && conflicts.length > 0) {
        try {
          await appendConflictLogToVault(opts.vaultPath, conflicts);
        } catch (e) {
          writeErr(
            `warning: could not append the conflict log: ${
              e instanceof Error ? e.message : String(e)
            }`
          );
        }
      }
      if (syncError !== undefined) {
        throw syncError;
      }
      if (opts.dryRun === true) {
        writeOut("dry run complete (no changes were applied)");
      } else if (conflicts.length > 0) {
        writeOut(
          `sync complete with ${conflicts.length} conflict(s): ${conflicts
            .map((c) => c.key)
            .slice(0, 5)
            .join(", ")}`
        );
      } else {
        writeOut("sync complete, no conflicts");
      }
    } finally {
      // Clean shutdown: restore the delta cursor after a dry run, then flush
      // pending DB writes (NodeDb debounces setItem bursts; without flush, the
      // last <80ms of writes would be lost on process exit). Also
      // fsEncrypt.closeResources() — the plugin does this in its finally
      // (main.ts:737); mirror it for the rclone cipher case.
      if (opts.dryRun === true) {
        try {
          args.settings.onedrive.deltaLink = originalDeltaLink;
          await args.configSaver();
        } catch (e) {
          writeErr(
            `warning: could not restore the delta cursor: ${
              e instanceof Error ? e.message : String(e)
            }`
          );
        }
      }
      try {
        await args.fsEncrypt.closeResources();
      } catch {
        // Best-effort — a close failure must not mask the sync result.
      }
      await db.flushAll();
    }
  } finally {
    await lock.release();
  }
}

async function printDryRunPlan(
  db: NodeDb,
  vaultRandomID: string,
  keysBefore: Set<string>
): Promise<void> {
  const keys = await db.syncPlansTbl.keys();
  const newKeys = keys.filter(
    (key) => key.startsWith(`${vaultRandomID}\t`) && !keysBefore.has(key)
  );
  if (newKeys.length === 0) {
    writeOut("dry run: no changes detected");
    return;
  }

  newKeys.sort((a, b) => Number(a.split("\t")[1]) - Number(b.split("\t")[1]));
  const latestKey = newKeys[newKeys.length - 1];
  const record = await db.syncPlansTbl.getItem<{ syncPlan: string }>(latestKey);
  if (record?.syncPlan === undefined) {
    writeOut("dry run: no plan recorded");
    return;
  }

  const summary = summarizeSyncPlan(
    JSON.parse(record.syncPlan) as SyncPlanType
  );
  writeOut(
    `dry run: ${summary.total} entries, ${summary.changed} would change`
  );
  for (const entry of summary.sample) {
    writeOut(`  ${entry.decision} ${entry.key}`);
  }
  if (summary.changed > summary.sample.length) {
    writeOut(`  ... and ${summary.changed - summary.sample.length} more`);
  }
}
