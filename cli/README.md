# Headless CLI (experimental)

`ods` runs the plugin's sync engine outside Obsidian. It targets UI-less
environments: a NAS, a server, a container, or any machine where Obsidian is
not running. It reuses `src/sync.ts`, `FakeFsOnedrive`, and the conflict logic
through Node adapters (`NodeFs`, `NodeDb`, an `obsidian` stub); it is not a
separate OneDrive client.

## Scope

The CLI deliberately does **not** aim for full plugin parity:

- **No UI.** There is no status bar, notification, conflict sidebar, or
  settings panel.
- **No sync-on-save.** There is no editor to observe. Run `sync --once` from a
  scheduler (cron, systemd timer, container loop). A long-running `--watch`
  mode is not required for the current scope.
- **Vault content only.** `.obsidian` configuration, plugins, appearance, and
  bookmarks are not synced.
- **OneDrive personal only.** Business / SharePoint accounts are not supported.
  The CLI reuses the plugin's client ID and App Folder, so both resolve to the
  same remote folder.
- **No concurrent use with the plugin.** Do not run the CLI and the Obsidian
  plugin against the same vault at the same time.
- **Conflicts are file-level.** Conflicting files keep the usual conflict
  markers / `.dup` copies; the CLI prints a summary of conflict keys. Resolve
  them manually. The plugin's conflict-review sidebar has no CLI equivalent.

## Commands

Current:

- `ods login [--vault-name <name>]` — device-code login; saves the config.
- `ods sync --vault <path> --once` — one sync run.
- `ods status` — print the saved auth summary.

Not implemented yet: `resolve`, `--watch`, `--dry-run`.

## State and config

- Config: `~/.config/ods/config.json` (mode `0600` where the OS supports it).
- Sync state: `~/.config/ods/db/` (one JSON file per table).
- Both live outside the vault.

The CLI has no run lock yet. Make sure scheduled runs cannot overlap; a
run that is still in progress should not be started again.

## Build and run

```bash
node esbuild.config.cli.mjs
node dist/index.js status
```

`dist/index.js` is a self-contained CommonJS bundle for Node 18+ (no
`node_modules`); copy that one file to the target host. The config and state
paths are currently fixed under `~/.config/ods`.

The build config also emits smoke-test bundles. A release build that emits
only `dist/index.js` is not wired yet.

## Status

Experimental. `login` / `status` / `sync --once` are wired, but real-account
end-to-end validation is still pending. Treat the current build as a
development artifact rather than a supported release.

## License

The bundle includes the plugin's sync core, including PolyForm Strict files
(`src/sync.ts`, `src/conflictLogic.ts`, `src/fileContentHistory.ts`). Personal
use is fine; public distribution (npm, Docker images, binaries) needs the
license decision tracked as E1 in the CLI design spec.