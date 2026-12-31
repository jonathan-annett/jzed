# Extension sandbox: design

Extension code (language modes, commands, packages) runs on a different origin
from the editor, with no storage and no network, and reaches the editor only
through a checked message API. Section 10 says what this protects against and
what it does not.

## 1. Origins and configuration

| | Production | Development and tests |
| --- | --- | --- |
| Editor | `https://jzed.dev` | `http://localhost:<port>` |
| Sandbox | `https://sandbox.jzed.net` | `http://sandbox.localhost:<port>` |

**`app/deployment.ts` is the one place with these addresses.** The editor, the
frames, the dev server and the build of the static sites read it. A third kind
of origin, the hosts of served projects, is described in `static-server.md`.

The two must be different origins (equal ones count as "not configured"), and
should be different registrable domains so that Chrome's site isolation also
separates them.

To run the editor on other addresses, change them in `app/deployment.ts` and
build again: they are compiled into the editor and into the headers of each
site (section 12).

**Fail closed.** An editor on an address without an entry runs no extension
code; it still edits and saves, and says why extensions do nothing. There is no
same-origin fallback in any build.

## 2. What each origin serves

Each origin is a static site: a folder of files and a `_headers` file, served
without any script of ours on the server. What a host may answer is therefore
decided by what its folder holds, and the build decides that.
`app/sandbox_files.ts` lists the sandbox's files and `app/security_headers.ts`
is the only definition of the headers. `app/routing.ts` has the same rules as
pure functions, by host name, for the dev and preview servers.

| Host | Answer |
| --- | --- |
| Editor | The site, without `/sandbox/*`: the frame pages are never on the editor's origin |
| Sandbox | Only `/sandbox/{frame,preview}.html`, `/sandbox/{frame,preview,worker}.js`, `/sandbox/preview.css`, `/dep/{require,underscore-min,json5}.js`, and `/build.txt`. `/` redirects to the editor; anything else is 404 |
| `http://` of either | Redirected to `https://` by a setting of the host, not by anything in this repository (section 12) |

Only GET and HEAD are served. No cookies are set or read.

### The static sites

`npm run build` writes them (`scripts/static_sites.ts`):

| Folder | Holds | Configuration |
| --- | --- | --- |
| `dist-editor/` | The built editor without `sandbox/`, and `_headers` | `wrangler.jsonc` |
| `dist-sandbox/` | The nine sandbox files, `build.txt`, `_headers`, `_redirects` | `wrangler.sandbox.jsonc` |
| `dist-serve/` | The site of served projects (`static-server.md`) | `wrangler.serve.jsonc` |

- **`_headers` adds up.** Every matching rule applies, and values of one name are
  joined with a comma. So the sandbox's `/*` rule has only what all files share;
  each file's own rule has its policy.
- **`html_handling: "none"`** on the sandbox: each file answers 200 at exactly
  the address the editor asks for, ".html" included, and the rule for that
  address applies. Other spellings of an address (`%66rame.html`, `//`) are
  answered 307 to that one address, or 404.
- **One deployment.** A `_headers` file is made for one pair of addresses; the
  build fails if `app/deployment.ts` has none or several.
- Limits: 100 rules, 2,000 characters a line, as `wrangler` 4.177.0 parses them.
- Tests: `unit/static_sites.test.ts`; `tests/static_sites.spec.ts` (the built
  folders over HTTP); the Playwright project `static` (extension, hostile
  extension and smoke tests on the built sites, `tests/static_server.ts`).

## 3. Frame, workers, handshake

```
editor page (editor origin)
  |  hidden iframe, sandbox="allow-scripts", allow=""
  v
frame (sandbox origin, opaque origin "null")           app/sandbox/frame.ts
  |  new Worker(blob:) for each sandbox
  v
worker: RequireJS + extension code                     app/sandbox/worker.js
  ^
  |  its own MessagePort, straight to the editor       app/js/sandbox/host.ts
```

- **`sandbox="allow-scripts"` only.** Without `allow-same-origin` the frame and
  its workers have an opaque origin: IndexedDB and OPFS throw, Cache Storage
  and `localStorage` are absent or throw. No package can leave data for another
  one, and none can read anything of the sandbox origin. No forms, popups,
  modals or navigation of the top page. `allow=""` delegates no features.
- An opaque origin cannot start a worker from an address. It starts one from a
  `blob:` that imports the real scripts; such a worker **inherits the frame's
  content security policy**. The policy is therefore needed on the frame page,
  not the worker script.
- **Handshake.** The frame speaks first: `parent.postMessage(ready,
  <editor origin>, [port])`. The target is the configured editor, so no other
  parent receives it. The editor accepts it only if `event.source` is its own
  frame's window and `event.origin` is `"null"`, once, with the right version.
  The editor never posts to the frame's window (an opaque origin cannot be named
  as a target), only to the port. There is no wildcard target anywhere.
- **One worker for each principal and sandbox name**, each with its own port and
  its own table of pending commands. Code that ships with Zed shares workers as
  before. The editor knows the sender of a message by the port, never by its
  content.
- Loaded while a project loads; not in the project picker. Removed and made
  again by `Sandbox:Reset`. If it does not answer in 30 s the user is told, and
  the next command tries again.

## 4. Whom code acts for

Decided by the editor (`app/js/sandbox/principal.ts`):

| Principal | Code | Rights |
| --- | --- | --- |
| Package manager | `/default/zpm/`, only for commands that shipped configuration defines | May write packages |
| Shipped | `/default/`, `/api/`, and the packages named in `/default.json` as long as none of their files was replaced | Ordinary editing, everywhere |
| Package | Any other package, by repository (`gh/user/name`) | Restricted |
| User | Scripts elsewhere in the configuration | Restricted |
| Project | The `/zedconfig.json` of a trusted project | Restricted |
| Remote | Scripts from a server (`allowRemoteScripts`) | Restricted |

- A command that a package or project defines runs as **that package or
  project, whatever script it names**. If several documents define parts of one
  command, it belongs to the least trusted.
- A command started by `session.callCommand` from restricted code runs with the
  **caller's** rights. So shipped commands cannot be used as deputies.
- Shipped code and the package manager can load only modules that nobody else
  can write.
- A shipped package that is updated becomes an ordinary package.
- When a package leaves the configuration, its workers are ended.

## 5. API policy

The host checks the type and size of every argument before anything else
(`validate.ts`). Rules are in `policy.ts`, `package_config.ts` and `consent.ts`.
"Restricted" is the last four rows above. Tests: **I** `tests/isolation.spec.ts`,
**S** `tests/security.spec.ts`, **U** `unit/sandbox_*.test.ts`.

| Method | Risk | Rule | Test |
| --- | --- | --- | --- |
| any | Bad types, other modules, inherited members | Own members of `zed/*` by exact name; every argument checked | I, U |
| `configfs.readFile`, `listFiles` | Reads others' data | All but `/data/` of others. The user's configuration is readable | I, U |
| `configfs.writeFile`, `deleteFile` | Grants itself power, changes others' code, persists | Restricted: only `/data/<principal>/`. Shipped: snippets in `/user.json`. Package manager: `/packages/<source>/<user>/<name>/...` and one added or removed entry of `packages` in `/user.json` | I, U |
| the same, `package.json` | Poses as another package, forges the list, blocks removal | Address must match the folder; name, version and description are one line; file list cleaned; deleting a missing file is not an error | I, U |
| `config.setPreference`, `togglePreference`, `incrementInteger` | Security settings | `allowRemoteScripts`, `autoUpdatePackages`, `zedremServer` refused for all (those with a `risk` in `app/js/preferences/schema.ts`); others allowed, with a value that is valid there | I, S, U |
| `config.get*`, `reload` | Reads merged settings | Allowed | |
| `fs.readFile`, `writeFile` | `.git` hooks, credentials, project settings | For all code: no `.git`, `.hg`, `.svn`, `.jj`, `.ssh`, `.aws`, `.gnupg`, `.kube`, `.docker` in any spelling; no writing of `/zedconfig.json`, `/.zedstate`. With the configuration as project, as `configfs`; shipped code may also write other files there | I, U |
| `fs.run` | Runs programs | Restricted: refused. No backend offers it now | |
| `fs.list*`, `reloadFileList`, `isConfig`, `getCapabilities` | None found | Allowed | |
| `session.get*`, `isInsertingSnippet` | Reads documents | Restricted: not for the paths closed in `fs`. A command's inputs follow the same rule | U |
| `session.set*`, `insert*`, `append`, `remove*`, `replaceRange` | Edits open configuration, which is then saved | Restricted: not `/user.json` and the like, `/zedconfig.json`, `.git`, nor documents where a click runs commands (`zed::zpm::*`, `zed::commands`, `zed::start`, `zed::config`) | I, U |
| `session.goto` | Opens closed files | As reading | U |
| `session.deleteSession` | Drops unsaved text | Refused with unsaved changes | |
| `session.callCommand` | Runs powerful commands | `Project:Trust` and other user-only commands: nobody. Restricted: script commands run as the caller; built-in ones only from a list (move, select, edit, find, fold, split, navigate, save), on a document it may change; no package manager commands | I, S, U |
| `session.setAnnotations`, `flashMessage` | Markup | Text; known fields; at most 60 s | S |
| `db.*` | Reads others' data | Databases are renamed after their owner when defined; a caller reaches only its own. Shipped code shares its own | I, U |
| `symbol.*` | Markup, wrong files | Known fields; path is that of the indexed file | S |
| `http.get`, `post`, `put`, `del`, `fetchUrl` | Sends files out | See section 6 | I, U |
| `http.startServer`, `stopServer` | Runs commands from outside | Not available on the web, with a clear reason. The static server is not made with it: its commands are part of the editor and user-only | I |
| `preview.showPreview` | Script, tracking | Any markup, shown as in section 7 | I |
| `ui.prompt`, `blockUI` | Posing as the editor | Text. Restricted: starts with who says it | S |
| `ui.openUrl` | Carries data out in the address | http(s) only. Restricted: the user sees the address and decides each time | S |
| `ui.showWebview` | A page that poses as the editor | Refused; the editor's policy blocks such frames too | S |
| `ui.unblockUI`, `hideWebview` | None found | Allowed | |
| `log.log` | None found | Console only | |
| `loader.source` | Loads code with more rights | Internal, for the module loader. See section 4 | U |

**Configuration of a package or trusted project** is cleaned before it is
merged: no security preferences, nor ones with a value that is not valid; no commands with the name of a built-in or
package manager command; handlers and keys only for commands that restricted code
may run; not the modes and documents of the package list and command reference;
packages cannot name other packages or import others' files.

**Security questions** (trust, network, open address) are drawn by the editor,
as text. Buttons count only for real clicks, never have the focus, and work after
half a second. Style sheets from the configuration are off meanwhile, so no theme
or user CSS can hide or relabel them. After three refusals an extension is not
asked about again until the page is reloaded.

**Preferences.** `Configuration:Preferences` opens a dialog of the editor
(`app/js/preferences/`). It is a user-only command, so no extension, handler or
key binding of a package or project runs it, and no configuration can define
another in its place. Its key is part of the command (`getCoreKeys` in
`command.js`), is bound after all others and can be changed only in the user's
own configuration. The dialog stays readable while themes change, because it is
in a shadow tree in the browser's top layer (`app/js/lib/modal.ts` lists what
that protects against). For its question before a risky setting is turned on,
style sheets from the configuration are off as well. Unlike the other security
questions, this one can be answered from the keyboard: the button to allow does
not have the focus, and works after half a second.

**Failed commands.** If a command the user ran fails, a notice quotes the reason
as text, on one line, up to 200 characters. Handlers that run by themselves only
log.

## 6. Network policy

- `zed/http` is the only network path. `https:` only.
- The user is asked for each extension and server; "yes" is kept in
  `localStorage` (`zedNetworkAccess`), "no" until the page is reloaded.
- No cookies or other credentials (`credentials: "omit"`), no referrer.
- Redirects are refused, as the permission is for one server. Normal CORS rules
  apply to the answer.
- Never to the editor or sandbox themselves.
- Exception: the package manager's GET requests to `raw.githubusercontent.com`
  and `bitbucket.org`, which follow the user's Install or Update.
- Each request is written to the console. `Extensions:Network Access` shows the
  permissions and takes them back.
- The token for GitHub that the user may give the editor for a private
  repository is a variable of one module of the editor's page
  (`js/zip/github_token.ts`). No `zed/*` method reads it or that module, and
  `zed/http` sends only the headers that the extension itself gave. The
  commands that set and forget it are `userOnly`.

## 7. Previews

Shown by `/sandbox/preview.html` on the sandbox origin, again with
`sandbox="allow-scripts"` (opaque origin). The only script that runs is the
page's own; the content's scripts are removed and also blocked by policy. Nothing
is loaded from the network: images only from `data:` and `blob:`. Links open in a
new tab.

## 8. Checking a deployment by hand

With the addresses of `app/deployment.ts`:

1. `curl -sI https://sandbox.jzed.net/editor` gives 404.
2. `curl -sI https://sandbox.jzed.net/` gives 302 to the editor.
3. `curl -sI https://sandbox.jzed.net/sandbox/frame.html` gives 200 with
   `connect-src 'none'` and `frame-ancestors https://jzed.dev`, and no
   `set-cookie`.
4. `curl -sI https://jzed.dev/sandbox/frame.html` gives 404.
5. `curl -sI https://jzed.dev/editor` has a content security policy
   with `frame-ancestors 'none'`.
6. `curl -sI http://jzed.dev/editor` is a redirect to `https://`.
7. In the editor: Scratch, a file `a.py` with `def f(:`: after a few seconds the
   gutter shows an error. That comes from the sandbox. (JavaScript is checked by
   a worker of the editor's origin, see section 9.)
8. DevTools, Application: the sandbox origin has no storage and no cookies.
   Console: no "Content Security Policy" messages.

## 9. Headers

Sandbox frame (`frame.html`), inherited by the workers:

| Directive | Why |
| --- | --- |
| `default-src 'none'` | Everything not listed, for example fonts, images |
| `script-src <the five files> 'unsafe-eval'` | Exact files, not the whole host. `'unsafe-eval'` because RequireJS evaluates the module text the editor hands it. That is what the sandbox is for |
| `worker-src blob:` | See section 3. Extension code can start blob workers of its own, with the same policy |
| `connect-src 'none'` | No fetch, XHR, WebSocket, EventSource, WebTransport |
| `base-uri 'none'`, `form-action 'none'` | Unused |
| `frame-ancestors <editor>` | Nobody else can embed it |

Preview page: as above without `'unsafe-eval'`, plus `style-src <its file>
'unsafe-inline'` (styles in documents), `img-src`/`media-src data: blob:`,
`font-src data:`.

Editor:

| Directive | Why |
| --- | --- |
| `default-src 'none'` | |
| `script-src 'self'` | No inline script, no eval, no other host. Needs no exceptions |
| `style-src 'self' 'unsafe-inline'` | **Allowance.** ACE, jQuery and the themes write style elements and attributes |
| `img-src 'self' data: blob:` | `data:` for ACE's and the menus' icons; `blob:` is a reserve, not known to be needed |
| `font-src 'self' data:` | Themes |
| `connect-src 'self' https: wss://<relay>` | **Allowance.** `zed/http` sends requests to servers the user allowed, which cannot be listed in advance. `https:` does not cover a WebSocket, so the one relay for shared sessions is named, by its host, from `relay` in `app/deployment.ts`. An editor at `http://localhost` gets `ws://localhost:8787` instead |
| `frame-src <sandbox>` | The two frames |
| `worker-src 'self'` | ACE's syntax-checking workers, from files of this site only: no `blob:` |
| `manifest-src 'self'` | The web app manifest |
| `base-uri`, `form-action`, `frame-ancestors 'none'` | |

**Syntax-checking workers.** ACE's workers run on the editor's origin, not in the
sandbox. That is accepted, as they are pinned code of this site that only
reads the document. A flaw in one of their parsers could reach the editor's
storage. Their scripts (`CHECK_WORKER_FILES` in `app/ace_files.ts`) come with a
second policy, `default-src 'none'; script-src 'self'; worker-src 'none'`, on top
of the editor's, so they have no network and start no workers. Which script runs
is fixed in `app/js/checker/ace_checks.ts`; configuration, also of a trusted
project, only adds switches and names of variables.

Both: `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`. Editor:
`Cross-Origin-Opener-Policy: same-origin-allow-popups`,
`Cross-Origin-Resource-Policy: same-origin`. The first is not `same-origin`, because the
static server's server tab has to answer the editor once
(`static-server.md`, section 4.4). It does not matter to the sandbox: the policy is
about top-level windows, and neither frame may open one. Sandbox: `Cross-Origin-Resource-Policy: cross-origin`, because its
own frames have an opaque origin and count as foreign (the files are public
code); `Permissions-Policy` with everything off; `X-DNS-Prefetch-Control: off`.

**Why there is no script on the server.** A host that runs a script for each
request usually counts and bills those requests, and the editor asks for some
hundreds of files on a first load. Static files are served without that. The
price is that nothing on the server can decide by host name or path: section 12
lists what follows from it.

## 10. What this protects against, and what not

Protected: the editor origin's storage, folder handles, trust records and (later)
pairing keys; configuration and other packages; silent network use; code in the
editor page; answering for another sandbox; coming back after removal.

Not protected:

- **An extension can read and change files of the open project.** That is its job.
  With network permission it can send them out.
- Shipped code is trusted more than installed code (section 4).
- Workers of different packages share a frame and probably a process. A flaw in
  the browser, or a Spectre-type attack, could cross between packages. Whether it
  can cross to the editor depends on site isolation.
- An extension can use CPU and memory, flood the message channel, or cover the
  editor with `blockUI`.
- Whoever controls the hosting, or can publish to it, controls everything: the
  editor is the code that the host sends.
- The sandbox origin is same-site with the hosts of served projects
  (`static-server.md`, section 3.1), and a served page can set a cookie for their
  common domain. The sandbox sets and reads no cookies, and workers with an
  opaque origin have no way to; a flaw in one of our two frame pages could.

## 11. If the editor gets a service worker

The editor has none today. One that makes it work offline would have to keep to
this:

- The editor's service worker is on the editor origin and cannot cache the
  sandbox's files. The frame has an opaque origin, so **no service worker can
  control it**. Offline, extensions would not run unless the HTTP cache still has
  the files (they are served with `max-age=0`). Options: a long cache lifetime
  with versioned names for the nine sandbox files, or accepting editing without
  extensions offline.
- It must keep the security headers when it answers from its cache, and must not
  cache a redirect from another host as the page.
- `PROTOCOL_VERSION` in `app/sandbox_protocol.ts` catches an old editor with a
  new sandbox or the reverse. Raise it when the messages change.
- Never register a service worker on the sandbox host.

## 12. How the sites are deployed

Three static sites, each a folder that `npm run build` writes and a
configuration file for Cloudflare Workers static assets:

| Site | Folder | Configuration | Host name |
| --- | --- | --- | --- |
| Editor | `dist-editor/` | `wrangler.jsonc` | `editor` in `app/deployment.ts` |
| Sandbox | `dist-sandbox/` | `wrangler.sandbox.jsonc` | `sandbox` there |
| Served projects | `dist-serve/` | `wrangler.serve.jsonc` | Every name that ends in `serveSuffix` there; the route in the configuration file must match it |

`npm run release` builds, runs all tests, and then commits the three folders to
the branch `main` as `public/`, `public-sandbox/` and `public-serve/`, which is
where the configuration files look for them. The source commit is written into
`version.json` of the editor and `build.txt` of the other two. To run a copy of
your own: put your host names into `app/deployment.ts` and the route of
`wrangler.serve.jsonc`, build, and deploy each folder with its configuration
file to a host that honours `_headers` and `_redirects`.

### What the host must do, since no script does it

| Matter | Matters for security? | Where it is decided |
| --- | --- | --- |
| `http://` redirected to `https://` | Yes, for the editor: over http it can be altered on the way, and has its own storage | A setting of the host ("Always Use HTTPS" on Cloudflare) or a redirect rule. `_redirects` cannot do it. It is not in this repository, so check it after changes (section 8, step 6). HSTS in `_headers` would add to it; not done |
| Other addresses of the same site, such as the host's own default and preview names | Little: an unlisted address runs no extensions (tested), but it would be a second editor with its own storage | `workers_dev: false`, `preview_urls: false` in the editor's configuration: the addresses do not exist. The sandbox keeps its default address: public files, and the frame does nothing there |
| Policy and other headers on "not found" and "method not allowed" answers of the sandbox | No: the answers are empty. The editor's `/*` rule covers all its answers | Not needed |
| The sandbox root redirect | No | `_redirects`. It takes `https` destinations only, so it cannot be tried locally end to end |
| Refusing `/sandbox/*` on the editor, and other files on the sandbox | Depends on what is in each folder | The build; tests check the contents |
| Editor and sandbox are deployed separately | They can differ for a while, or for good if one deployment fails | Compare `build.txt` with `version.json` after each release. `PROTOCOL_VERSION` catches changed messages, not other changes |
| Several address pairs at once | No | Not possible: the build refuses |

Methods other than GET and HEAD are refused with 405 (tested), and no cookies
are set.

## 13. Known limits and what is not tested

- The limits of the protection itself are in section 10.
- How the host treats `_headers`, `_redirects` and odd spellings of an address
  is tested locally with `wrangler dev`, not against the live host. Section 8 is
  the check for a deployment.
- The redirect from `http://`, and the absence of other addresses for the
  editor, depend on settings of the host that no test in this repository sees.
- Tested in Chrome only.
