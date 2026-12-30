# Typed contracts: guide for converting modules

The contracts in `app/types/` were written against commit `017b330` and
brought up to date with the project trust rule and the data-safety fixes.
They describe the code as it is, including
behaviour that is wrong. They are not a redesign.

The findings and line numbers below are those of `017b330`. Fixed since: items
1 to 7, 9, 12, 13 and 21; the delete and rename parts of 17 and 23. In item 19
the project file no longer wins over `user.json` unless the project is
trusted. In item 6 the token is still in the query string. The description of
rejections under "Inconsistencies" still holds, with one rule added: only `404`
means that a file does not exist (see `fs.ts`).

The local folder backend is the first TypeScript module of the core
and sets the style: strict, TSDoc on exports, no `any`, `.ts` in import
specifiers, types from `app/types/`.

## The files

| File | Contract |
|---|---|
| `fs.ts` | `fs` backends, error values, backend options, version 2 design note |
| `services.ts` | `ZedServices`, `getService`, plugin shape, lifecycle |
| `events.ts` | every event bus event and its arguments |
| `sandbox.ts` | worker messages and the `zed/*` API |
| `config.ts` | configuration documents and the merged result |
| `platform.ts` | the services with per-platform implementations |
| `fsa.d.ts` | File System Access members missing from TypeScript's DOM library |
| `ace.ts` | the parts of ACE objects that cross service boundaries |
| `globals.d.ts` | `zed`, `window.readOnlyFiles`, a sliver of `_` |
| `checks/` | compile-time proof against real modules |

## The local folder backend (`local:<id>`)

`fs.ts` lists the optional members it adds. What a new backend or caller needs
to know:

- **Errors.** Not found is still the number `404`, and only when the folder can
  be read. Everything else is an `FsError` with a `code`; callers test
  `"conflict"`.
- **Writes are guarded.** `writeFile` replaces a file only if its content is
  what was last read or written. Extension code gets a rejection for a file it
  never read. The session manager uses `writeChecked(path, content, expected)`,
  where `expected` is its own base text.
- **Optional members, used if present:** `writeChecked`, `merge`, `recovery`,
  `isSameFile`, `listFilesSoon`, `watchFileList`.
- **Provided but not yet called by the editor:** `stat`, `readBytes`,
  `writeBytes`, `rename`, `openFile`. The last one is for the static server
  and is the only read that does not count as the editor having seen the file.
- `/.zedstate` of a folder project is stored in the browser, not in the folder.

| File in `app/js/fs/` | Content |
| --- | --- |
| `local.ts` | `LocalFs`: reading, guarded writing, listing, watching |
| `local_plugin.ts` | the `fs` plugin |
| `local_folders.ts` | remembered handles (database `zed-local-folders`) |
| `local_gate.ts` | permission and missing-folder screens |
| `recovery.ts` | unsaved text kept in the browser |
| `walk.ts`, `merge.ts`, `paths.ts`, `fs_error.ts` | pure parts |

## The extension sandbox

`app/js/sandbox/` holds the editor's side in TypeScript; each file in
`app/js/sandbox/zed/` declares the contract it implements from `sandbox.ts`
(`satisfies HostModule<...>`) and checks its arguments. Design and rules:
`sandbox-isolation.md`. `session.$cmdInfo` is gone: extra arguments of a command
are passed with `command.execWith` (see `CommandContext` in `services.ts`).

## Converting a module

1. Find its contract: the service name in `ZedServices`, or the backend or
   platform interface.
2. Before editing, prove the contract against the JavaScript: add
   `// @ts-check`, JSDoc the plugin parameters and annotate the api object, as
   in `app/js/fs/browser.js` and `app/js/webservers.js`. Add the file to
   `include` in `tsconfig.json`. A mismatch means the contract or the code is
   wrong: find out which, do not cast it away.
3. Rename to `.ts` and turn the JSDoc into annotations:

   ```ts
   import type { ZedPlugin, WebServersService } from "../types/services";

   const plugin: ZedPlugin<"webserver" | "eventbus", "webservers"> = (options, imports, register) => {
       const api: WebServersService = { /* ... */ };
       register(null, { webservers: api });
   };
   plugin.consumes = ["webserver", "eventbus"];
   plugin.provides = ["webservers"];
   export default plugin;
   ```

4. Importers name the file with its extension (`./webservers.js`). Vite does
   not rewrite `.js` to `.ts` in imports from JavaScript files, so update the
   import specifiers, and allow `.ts` specifiers in `tsconfig.json`
   (`allowImportingTsExtensions`) the first time. Check `npm run build`.
5. Keep behaviour identical in the conversion commit. Fix bugs from the list
   below in separate commits, then tighten the contract in the same commit.
6. Do not change `zed/*` shapes: about 14,000 lines of extensions depend on
   them. Adapt inside the host modules.

Limits of the checks: parameters of unannotated JavaScript are `any` to the
compiler, and `JSON.parse` results satisfy anything. `checks/` therefore proves
member names and some return values, not argument types. Passing a check is
weaker than converting the file.

`globals.d.ts` declares `zed` for checked code only as far as it is needed.
Add to it when a file needs a global that really exists; `tests/fixtures.ts`
declares `window.zed` separately, so do not declare that one again.

## Inconsistencies and likely bugs

Found by reading. "Confirmed" means also reproduced in headless Chrome. Paths
are under `app/`. This work fixed none of them.

### Data loss or corruption

1. **Edit made during a save is never written** (confirmed).
   `js/session_manager.js:96,125`: a successful write sets `dirty = false` even
   if the document changed after the write started, so the next auto-save
   skips it and the close warning does not fire. Probe: buffer
   `first second`, file `first`, `dirty: false`. The window is as long as a
   write takes, so it matters much more for slow backends.
2. **Any read error opens an empty file** (`js/session_manager.js:306`).
   `go` treats every rejection as "does not exist". A permission or network
   error therefore shows an empty buffer whose first edit overwrites the file.
   Must be fixed before the File System Access and remote backends.
3. **`db.delete` in extensions writes instead of deleting**
   (`config/api/zed/db.js:12`, calls `putMany`).
4. **Web backend delete is inverted** (`js/fs/web.js:136-141`): rejects on
   success, resolves on failure.
5. **External changes overwrite unsaved edits** by default, because
   `globalAutoRevert` is true (`js/session_manager.js:187`).
6. GitHub backend: `btoa` throws synchronously on text outside Latin-1
   (`js/fs/github.js:394`), and local and fetched content are decoded
   differently (`js/fs/github.js:355,378`). The token goes in the query string
   (`js/fs/github.js:49`).

### Promises that never settle or errors that vanish

7. **`zed/config.reload()` never settles** (confirmed `DataCloneError`):
   `loadConfiguration` resolves with the config service (`js/config.js:327`),
   which cannot be posted to the worker. Used by the package manager
   (`config/default/zpm/`).
8. Commands also hang when the script fails to load
   (`js/sandbox_webworker.js:106`, no error callback), when the worker is
   reset or reaped as idle mid-command (`js/sandboxes.js:22`), and a debounced
   handler that is superseded never resolves (`js/handlers.js:153`).
9. Directory upload never finishes: `parForEach`'s `next` is passed to
   functions that ignore it (`js/dnd.js:72-74`), so "Uploading..." stays.
10. Failures of configuration commands are logged and resolve `undefined`
    (`js/command.js:29-32`), so `session.callCommand` cannot see them.
11. A command rejecting with a falsy value counts as success
    (`js/sandbox.web.js:32`).

### Wrong behaviour

12. **`unwatchFile` with an unregistered callback removes another watcher**
    (confirmed; `js/fs/poll_watcher.js:58`, `splice(-1, 1)`).
13. Theme watchers are never released: `clearWatchers` reassigns its parameter
    (`js/theme.js:145`), and editor theme watchers are never cleared, so they
    pile up on each configuration change. The reload callbacks call the
    nonexistent `config.getTheme` (`js/theme.js:84,112`).
14. "Not supported." preview message can never appear: the promise is always
    truthy (`js/handlers.js:57-58`).
15. Read-only marks are global by path: the static layer of `configfs` marks
    `/default.json` and others (`js/fs/static.js:47`), and a project file with
    the same path then opens read-only (`js/session_manager.js:171`).
16. **Preferences command cannot work on web**: `config-ui` needs
    `http.startServer`, which always rejects (`js/webserver.web.js`).
    Fixed since: the command opens a dialog of the editor's own
    (`js/preferences/`).
17. Cancelling File:Rename on a Mac throws: `newPath.toLowerCase()` on
    `undefined` (`js/file.js:48`).
18. `setPreference` is not visible to `getPreference` until the watcher
    reloads (`js/config.js:68,325`), so two quick toggles give the same value.
    Fixed since: visible at once, and a reload in progress keeps it.
19. A project's `/zedconfig.json` wins over `/user.json`
    (`js/config.js:147-193,309-322`), and its relative `scriptUrl`s are not
    resolved (`js/config.js:296`). Sibling imports merge in load-timing order.
    A document with `packages` but no `imports` throws (`js/config.js:227`).
20. After a database schema change `dbavailable` fires with `undefined`, and
    again later (`js/db.js:55`).
21. `zedb.range` sets the wrong flag for an exclusive lower bound, so `">"`
    behaves as `">="` in two-sided ranges (`dep/zedb.js:342`).
22. `Navigate:Path Under Cursor` is defined twice (`js/editor.js:347`,
    `js/goto.js:362`); the latter wins.
23. File:Delete does not emit `filedeleted`, so the file stays in the goto
    list until the watcher notices (`js/file.js:27-28`).

### Inconsistencies

- Rejections are numbers, XHR objects, DOMExceptions or strings (see `fs.ts`).
  `zed/fs` turns them into strings; `zed/configfs` passes them raw.
- `zed/http` documentation says `type`; the host reads `dataType`
  (`config/api/zed/http.js:54`, `js/sandbox/zed/http.js:35`).
- `getPreference` honours mode overrides, `getPreferences` does not.
- `zed/fs.writeFile` emits `newfilecreated` even when overwriting.
- `zed/config_fs` in extensions is `zed/configfs` on the wire.
- Events: `inited`, `newsession`, `goto`, `executedcommand`, `complete` and
  `tree` are never listened to; `configneedsreloading` is never emitted;
  `commandtree` is neither.
- `lib/string.js` and `lib/mime_types.js` have no importer. The `windows`
  service has no consumer.

## Suggested conversion order

Order by dependencies: a module converts cleanly once everything it imports is
typed. Importers can stay JavaScript.

### `app/js/lib`

1. No imports, pure: `path`, `key_code`, `url_extractor`, `icons`, `async`,
   `events` (type it as `ZedEventBus`), `options` (reads `location` at load).
   Delete `string` and `mime_types` if nothing needs them.
2. One lib import: `fuzzyfind` (path), then `filter_list` (key_code; uses
   jQuery, so it may be better left to a rewrite of the interface).
3. Small, with a global: `locator` (calls `zed.getService("editor")`),
   `http_cache` (jQuery, replace with `fetch`), `emitter` (used only by
   `dep/architect.js`; convert or replace with `events`).
4. ACE-dependent, leave until there are real ACE types: `vim_patch`,
   `inline_annotation`, `font`, `ace_popup`, then `autocomplete` (imports
   `ace_popup`; the largest).

### `app/js/fs`

1. `util`: no imports; `binaryStringAsUint8Array` and friends. Note that
   `queuedFilesystem` uses the `_` global.
2. `poll_watcher`: no imports; four backends depend on it. Fix bug 12 here.
3. `empty`, `textarea` (or delete it: it needs `chrome.runtime`): no imports.
4. `browser`: util and poll_watcher. Already type-checked.
5. `static`: util and `lib/http_cache`.
6. `union`: `lib/async` and poll_watcher.
7. `config.web`: no imports of backends, but assembles browser, static and
   union through `dep/architect.js`, so do it after them.
8. `web`: util, poll_watcher, `lib/url_extractor`. Fix bug 4. Not exercised by
   any test, and likely to be replaced by the new agent backend.
9. `github`: `dep/zedb.js`, `lib/path`, poll_watcher. Largest, unreachable on
   web, depends on a retired API: decide whether to delete before converting.

`dep/zedb.js` should get types (from `ZedbDatabase` in `services.ts`) before
`github`, `db` and `symbol`.
