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
  markers / `.dup` copies, and the CLI appends the same entries to the
  vault-root conflict log. Use `ods resolve` to list them and keep either side;
  the plugin's conflict-review sidebar has no CLI equivalent.

## Commands

Current:

- `ods login [--vault-name <name>]` — device-code login; saves the config.
- `ods sync --vault <path> --once [--force] [--dry-run]` — one sync run. The
  plugin's protect-modify guard is active (default 50% of files); `--force`
  bypasses it for an intentional mass change. `--dry-run` prints the plan and
  skips all local/remote writes.
- `ods resolve --vault <path> [--list | --keep-local <path> | --keep-remote <path>]`
  — inspect and resolve file-level conflicts offline. `--list` is the default.
- `ods status` — print the saved auth summary.

Not implemented yet: `--watch` (use cron / systemd timer / container loop).

A sync run refuses to start if the config has no access/refresh token. Run
`ods login` first; a cron job will exit nonzero instead of silently doing
nothing.

## State and config

- Config: `~/.config/ods/config.json` (mode `0600` where the OS supports it).
  `protectModifyPercentage` defaults to 50; set it to `-1` to disable the
  guard, or use `--force` for a single intentional mass change.
- Sync state: `~/.config/ods/db/` (one JSON file per table).
- Locks: `~/.config/ods/locks/` (one per vault). A second concurrent run for
  the same vault fails fast instead of racing the state DB and local files.
- Trash: `~/.config/ods/trash/<vault-id>/` (deletions are moved here, not
  permanently removed). The trash is not auto-cleaned yet.
- All of the above live outside the vault.

## Dry run

`ods sync --vault <path> --dry-run` requires a login and network access (the
remote state must be read), builds the same plan as a real sync, prints a
summary of entries that would change, and then skips every write/delete. The
remote delta cursor is restored afterwards, so the next real run sees the same
changes.

## Encryption

Set `password` in `~/.config/ods/config.json` to enable encryption; set
`encryptionMethod` to `rclone-base64` (default) or `openssl-base64`. Both run
under Node: rclone uses an in-process cipher fallback (no Web Worker), and
OpenSSL uses Node's WebCrypto through the window shim. The config is plain
JSON with owner-only permissions, so the password is stored in plaintext.

## Conflict log

Resolved/unresolved conflict entries are appended to
`.onedrive-sync-conflicts.log` at the vault root, using the same formatter as
the plugin. The file is excluded from sync.

`ods resolve --vault <path>` lists the unresolved entries. For a merged file,
`--keep-local <path>` keeps the local side of every marker block and
`--keep-remote <path>` keeps the remote side. For a duplicated file,
`--keep-local` copies the `.dup` over the original and removes it, while
`--keep-remote` removes the `.dup` (the original already holds the remote
version). The command is offline and does not need a login.

## Build and run

```bash
npm run build:cli      # release: only dist/index.js, no source map
node dist/index.js status
```

`dist/index.js` is a self-contained CommonJS bundle for Node 18+ (no
`node_modules`); copy that one file to the target host. It has a shebang and is
executable on POSIX after `chmod +x`. The config and state paths are currently
fixed under `~/.config/ods`.

For the development build (also emits the smoke-test bundles):

```bash
node esbuild.config.cli.mjs
```

Set `ODS_DEBUG=1` to print a stack trace for CLI errors.

## Status

Experimental. `login` / `status` / `sync --once` / `resolve` / `--dry-run` are
wired and the Node transport now reads real fetch responses correctly, but
real-account end-to-end validation is still pending. Treat the current build as
a development artifact rather than a supported release.

### Real-account validation (D2)

Run this once with a personal OneDrive account and a small disposable vault:

1. `ods login` — complete the device-code flow.
2. `ods sync --vault <small-vault> --dry-run` — confirm it prints a plan and
   applies nothing.
3. `ods sync --vault <small-vault> --once` — confirm files appear under the
   OneDrive App Folder.
4. Edit one file remotely (or from another device), sync again, and confirm the
   local copy updates.
5. Edit the same file on both sides, sync, then `ods resolve --vault
   <small-vault> --list` and resolve with `--keep-local` / `--keep-remote`.
6. Do not run the Obsidian plugin against the same vault at the same time.

## License

The bundle includes the plugin's sync core, including PolyForm Strict files
(`src/sync.ts`, `src/conflictLogic.ts`, `src/fileContentHistory.ts`). Personal
use is fine; public distribution (npm, Docker images, binaries) needs the
license decision tracked as E1 in the CLI design spec.