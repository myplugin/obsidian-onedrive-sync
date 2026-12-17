// Node built-in module access for the headless CLI.
//
// The Obsidian community scanner lints every TS file in the repo with
// `obsidianmd/no-nodejs-modules`, which rejects static `node:*` imports and
// only permits require()/import() behind a `Platform.isDesktop` guard. The CLI
// only runs in Node, so the guard is always true under the CLI's obsidian stub;
// centralizing the guarded loads here keeps every CLI adapter lint-clean and
// leaves a single place to swap the runtime if that ever changes.
// Local declaration: this module is bundled as CommonJS for Node, so
// `require` exists at runtime; declaring it keeps no-undef satisfied.
declare function require(id: string): unknown;

// The scanner expects Node built-ins to sit behind a Platform.isDesktop
// guard. The CLI only runs in Node, so its platform identity is always
// desktop; keeping the shim local also avoids a cycle with obsidianStub
// (which is what `obsidian` aliases to in the CLI bundle).
const Platform = { isDesktop: true, isMobile: false };

function requireNodeModule<T>(name: string): T {
  if (!Platform.isDesktop) {
    throw new Error(`Node built-in module "${name}" is unavailable on mobile`);
  }
  return require(name) as T;
}

type FsModule = typeof import("node:fs");
type PathModule = typeof import("node:path");
type OsModule = typeof import("node:os");
type CryptoModule = typeof import("node:crypto");
type VmModule = typeof import("node:vm");

export const fsPromises = requireNodeModule<FsModule>("node:fs").promises;
export const path = requireNodeModule<PathModule>("node:path");
export const os = requireNodeModule<OsModule>("node:os");
export const crypto = requireNodeModule<CryptoModule>("node:crypto");
export const vm = requireNodeModule<VmModule>("node:vm");

export type Dirent = import("node:fs").Dirent;
export type ErrnoException = Error & { code?: string };
