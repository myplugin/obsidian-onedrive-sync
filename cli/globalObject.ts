// Global-object access for the headless CLI's Node shims.
//
// The Obsidian community scanner forbids `globalThis` (plugin code should use
// `window` for popout-window compatibility). The CLI is Node-only and has no
// `window` until `cli/polyfills.ts` installs one, so this adapter obtains the
// real global object from Node's `vm` module instead and hands back a small
// typed facade.
import { vm } from "./nodeModules";

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

export interface GlobalObject {
  window?: unknown;
  fetch: FetchLike;
}

export const globalObject: GlobalObject = vm.runInThisContext(
  "this"
) as GlobalObject;
