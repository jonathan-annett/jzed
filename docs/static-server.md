# Static Server on the web: design

`Tools:Static Server` shows the project that is open in the editor as a web
site, in a browser tab on the same device, with a service worker and no server
program. Each project is served from its own random host name,
`https://<random>-static.jzed.net/`. A service worker there answers requests
with files that the editor tab hands out. Section 5 says what this cannot do.

Three points of the design that are not obvious:

1. **The worker keeps no connection to the editor.** A browser stops an idle
   worker, and a port kept in it is lost. A small **server tab** holds the
   connection instead, and the worker asks that tab each time.
2. **The editor's `Cross-Origin-Opener-Policy` is `same-origin-allow-popups`**,
   not `same-origin`. With `same-origin` the editor cannot talk to a tab that it
   opens on another origin (section 4.4).
3. **One host name for each project**, not one third origin for all.

How sure each statement is:

- **[tested]**: seen on 2026-12-27 in a throwaway prototype (not kept) with
  Chrome for Testing 159, headless, on `localhost` and `*.serve.localhost`.
- **[built]**: checked by a test in the repository.
- **[1]**, **[2]** and so on: a source, listed at the end.
- **[unverified]**: from memory.

**Host names are flat, one level**: the random label and then
the `serveSuffix` of `app/deployment.ts`, `-static.jzed.net`. The host's free
certificate covers `*.jzed.net` and nothing below it. Another deployment can use
a suffix that begins with a dot, for example `.example.net`; both forms are tested **[built]**.

## 1. What the original did

Source: `zedapp/zed` at `661ba3a`, `app/js/webservers.js`,
`app/js/webserver.chrome.js`, `app/js/webserver.nw.js`,
`app/js/sandbox/zed/http.js`, and the package `gh/zedapp/staticserver`.

- **Start.** `Tools:Static Server:Start` listened on `127.0.0.1`, on port 8022 or
  the next free one, and opened the address in the browser. Only programs on the
  same computer could reach it.
- **Stop.** `Tools:Static Server:Stop`, or closing the editor window.
- **What it served.** Any file of the project, read from the file system and not
  from the editor's unsaved text. A last path segment without a dot counted as a
  folder and gave its `index.html`; without one, a list of all project files.
  Another missing file gave 404.
- **How.** Each request ran the command `Tools:Static Server:Request` in the
  extension sandbox. In the Chrome version there were no ranges, no caching
  headers and no streaming.
- **For other extensions.** `zed/http.startServer` let an extension answer
  requests itself (the changelog names `zefhemel/zcms`). `Generate Full Site`
  belongs to that; its script, `zcms.js`, is not in the package.

People used it to look at a site while editing it: save, switch, reload.

In jZed the commands are part of the editor (`app/js/static_server.ts`), and the
package is not in `app/config/default.json`.

## 2. Why not an origin we already have

A served page is somebody's code, running with every right of the origin that it
is on. A path is no boundary: a service worker's scope only says which addresses
it answers for.

### The editor's origin

A served page's scripts could:

- open the IndexedDB database `zed-local-folders` (`app/js/fs/local_folders.ts`)
  and take the **folder handles of every project**, then read and write those
  folders wherever permission is still granted;
- read and change `zed-fs-scratch` and `zed-fs-config` (`app/js/fs/browser.js`,
  `config.web.js`), which hold the scratch project and the user's configuration,
  and so plant commands that the editor later runs;
- write `localStorage`: mark any project as trusted (`zedTrustedProjects`), give
  extensions network access (`zedNetworkAccess`), read recovery copies and the
  saved settings;
- open the editor and script it directly, as it is the same origin.

The editor's policy (`script-src 'self'`) would also have to be loosened for the
user's own pages. Ruled out.

### The sandbox origin

Extension code runs there in a frame with an opaque origin, so it has no storage
to steal (`sandbox-isolation.md`, section 3). It is still the wrong place:

- A served page in a tab is *not* opaque. It would be the first thing on that
  host with storage, cookies and a service worker. `sandbox-isolation.md`
  section 11 says never to register one there.
- A worker with scope `/` would sit in front of `/sandbox/frame.html` and
  `/sandbox/preview.html`. The opaque frames and storage partitioning should keep
  it away from the editor's frames, but the extension boundary should not depend
  on that.
- The host serves nine files under strict policies. Serving sites needs nearly
  the opposite.
- A served page could set cookies for the sandbox's parent domain, and for
  whatever else is on it.

## 3. Architecture

### 3.1 Host names

| | One fixed origin | **One host for each project** |
| --- | --- | --- |
| Two projects at once | Clash: one worker, one `/` | Independent |
| Storage, IndexedDB, caches | Shared: project B's page reads what A's page stored | Separate **[tested]** for `localStorage` |
| Files | A tab left open from project A can fetch the files of B | Not possible: different worker and origin |
| Cookies | Shared | A page can set one for the whole domain, which the others see **[tested]** |
| DNS and hosting | One custom domain | Wildcard DNS and a Worker route |

**Chosen: one for each project.** The second and third rows are the threat
model, so a single origin would be acceptable only if one project were ever
served from a browser.

- **Name:** 26 characters of lower-case base32, from 128 random bits. Made the
  first time a project is served and kept in the editor's storage under the
  project's URL, so a site keeps its own `localStorage` from day to day. "Forget
  Folder" removes it. The name says nothing about the project. It is no secret
  either: nothing below relies on that.
- **The label is all that is random.** An origin counts as a served project's only
  with exactly 26 characters of `a-z2-7`, then the suffix, the right scheme and
  port. Any other name has no role: the server tab refuses to work there. The host
  itself answers on every name that the route matches, with the same static files.
- **A registrable domain other than the editor's.** The editor is on `jzed.dev`,
  served projects on `jzed.net`. So no cookie can cross to the editor, browsers
  that isolate by site keep them in separate processes, and a bad reputation of
  the serving domain does not touch the editor. The sandbox origin,
  `sandbox.jzed.net`, is on the serving domain: a served page can set a cookie
  for `jzed.net`, which the browser then sends to the sandbox host. That host
  reads no cookies and its frames have an opaque origin
  (`sandbox-isolation.md`, section 10). A domain used for nothing but served
  projects would not have even that overlap.

**What remains between projects.** They are the same *site*. Cookies set for the
parent domain cross over. The Public Suffix List would stop that, but it asks
for more than two years of registration and is likely to refuse projects with
less than a few thousand users [1]. `Origin-Agent-Cluster: ?1` separates
same-site origins, but is only a hint about processes [2]. This is accepted.

**Cloudflare.**

- Custom Domains do not take wildcards [3]. A **route** `*-static.jzed.net/*`
  does, and needs a proxied DNS record [4]. All plans can proxy a wildcard
  record, and an exact record wins over it [5].
- The free certificate covers the domain and **one** level below it [6]. So
  `<id>-static.jzed.net` works and `<id>.static.jzed.net` would need a paid
  certificate.
- Requests that run no script are not billed [7].
- A Worker with *only* static files works on a wildcard route with a placeholder
  record, and `_headers` applies to its `404.html` too (seen on the live host).

### 3.2 What the serving site holds

A handful of static files, the same for all host names:

| File | Purpose |
| --- | --- |
| `/__jzed__/control.html`, `.js`, `.css` | The server tab |
| `/__jzed__/worker.js` | The service worker. Sent with `Service-Worker-Allowed: /`, so it may answer for the whole host |
| `/404.html`, `/__jzed__/missing.js` | Shown when the worker did not answer (section 3.4). Also the answer for `/` |
| `/__jzed__/build.txt` | Which build this is |

The list is `app/serve_files.ts`. Every file has exactly its own name (no
shortening of `.html`), as the worker knows the server tab by its address.

A project folder called `__jzed__` cannot be served.

### 3.3 Starting, and one request

```mermaid
sequenceDiagram
    actor User
    participant E as Editor tab<br/>(editor origin)
    participant C as Server tab<br/>(project host)
    participant W as Service worker<br/>(project host)
    participant S as Site tab<br/>(project host)

    User->>E: Tools:Static Server:Start
    E->>C: window.open(control.html)
    C->>W: register, wait until active
    C->>C: opener = null
    C->>E: postMessage(ready, editor origin, [port]) to the former opener
    E->>E: check window, origin, version
    E->>C: welcome (project name), over the port
    C->>C: show "Open site"
    User->>C: Open site
    C->>S: new tab, noopener
    S->>W: GET /css/site.css
    W->>C: {get, path} + reply port
    C->>E: same message + reply port
    E->>E: check path, open file
    E-->>W: {200, type, File} on the reply port
    W-->>S: Response(File)
```

- **Two tabs, on purpose.** The server tab is like the terminal window in which a
  server runs: project name, state, "Open site", "Stop". The site has a tab of its
  own, with a real address and nothing of ours in it.
- **Why "Open site" is a click.** Browsers allow about one new tab for each user
  action **[unverified]**, and the server tab used it. The click is needed once;
  after that the user reloads the site tab.
- **Reply port.** The answer goes straight to the worker. The server tab passes
  on requests and never sees file contents.
- **The command must open the tab at once**, before any slow work, or the browser
  treats it as a popup. Chrome allows a tab for about five seconds after a click or a
  key press; the key, the menu, the command box and the button of the question all
  work **[built]** (`tests/serve_popup.spec.ts`, with the blocker on). If it is
  blocked, a notice says so and its button "Open server tab" opens it.

### 3.4 Lifetime

| What happens | Result |
| --- | --- |
| The worker is stopped (Chrome: after 30 idle seconds, or an event over 5 minutes [8]) | Nothing is lost, since it holds no state. The next request starts it and it finds the server tab with `clients.matchAll({includeUncontrolled: true})` **[built]**. While starting it, Chrome would also send the page's address to the host; the worker opts out (section 3.8) |
| First visit | The server tab shows "Open site" only when the worker is active, so the site tab is controlled from its first request |
| The address is opened in a browser that never served it | The static host answers `404.html`: nothing is served here, start it in jzed |
| **Hard reload** (Shift+reload) | Bypasses the worker by specification [9], so the host answers `404.html` and learns that one address **[built]**. `missing.js` sees the registration and loads the address again, once in 5 seconds, which works **[built]** |
| The editor tab closes or reloads | The worker gets no answer in time: a 503 page, "the editor is not connected". The server tab says the same. Running Start again opens a **new** server tab: the old one gave up its opener, so a new editor page cannot find it by name **[built]**. The editor says goodbye when it is closed or loaded again, so the server tab usually knows at once. The old one hears of the new one, finds that its own editor is silent, and closes itself. The site tab works again **[built]** |
| The server tab closes, is loaded again or goes to another page | 503 page: run Start again. The tab tells the editor, whose notice says so; the editor also looks every 2 seconds whether the tab is there **[built]** |
| Start while the project is served | A **new** server tab replaces the old one, which closes itself **[built]**. The old one goes on until the new one has connected |
| "Stop", in the server tab or by the editor | 503 page. The worker stays registered on purpose: without it, a site tab that is still open would ask the host for the project's files **[built]** |
| Two editor tabs, two projects | Two host names; independent |
| Two editor tabs, the same project | The same host name. The worker asks each server tab in turn; one without an editor says so at once. Which editor answers matters only for unsaved text |
| A served page removes our worker (projects contain such clean-up code) | The server tab notices, within 5 seconds while it is visible and at the next request otherwise, and registers it again **[built]**. A page loaded in between goes to the host. **The worker must not call `clients.claim()`**: while a page is still controlled by the removed worker, registering the same script again has no lasting effect **[tested]**. Not claimed, it works **[tested]** |
| A served page registers a worker of its own | Refused: a worker script is fetched past any service worker [9], and the host has no such file **[tested]** |

- **Noticing a lost editor.** The `close` event of a message port did not arrive in
  the prototype **[tested]**, and does not in the
  finished version either, so there is a ping: the server tab asks the editor every
  5 seconds while visible, and before it passes on a request if it has heard
  nothing for 2 seconds. It waits 8 seconds for an answer, and 1 second once the
  editor is known to be silent.
- **Hidden tabs.** The editor and the server tab are often both hidden. Chrome may
  *freeze* a CPU-intensive group of tabs when Energy Saver is on and all of its
  tabs have been hidden and silent for over five minutes; tabs joined by
  `window.open` count as one group [10]. Memory Saver may *discard* tabs that were
  unused for long [11]. Either stops the server, with the 503 page as the visible
  sign. This is the main practical risk on a Chromebook, and is not measured (section 10).

### 3.5 Messages

Types and version are in `app/serve_protocol.ts`, in the style of
`app/sandbox_protocol.ts`.

| From, to | Message |
| --- | --- |
| Server tab to editor window, once | `{type: "jzed-serve-ready", version}` and a port. Target: the configured editor origin, never `*` |
| Editor to server tab | `{type: "welcome", project, network, reload}`, `{type: "pong"}`, `{type: "stopped"}`, `{type: "changed"}` |
| Server tab to editor | `{type: "ping"}`, `{type: "stop"}`, `{type: "closing"}`, `{type: "reload", on}` (the switch) |
| Server tab to its worker | `{type: "changed"}` |
| Worker to server tab to editor | `{type: "get", path}` and a reply port. Paths up to 4,096 characters |
| Editor to worker, on the reply port | first `{type: "accepted"}`, at once; then `{type: "file", status: 200 or 404, contentType, network, file: File or Blob}`, `{type: "moved", location}` or `{type: "none", reason}` |
| Server tab to worker, on the reply port | `{type: "none", reason: "no-editor"}` |

Both sides check every message in full and ignore, or count as a failure, what is
not exactly one of these **[built]**.

The worker waits up to 10 seconds for `accepted`, then gives the 503 page, and 60
more for the answer. The editor works on 8 requests at a time and queues 1,000;
beyond that the answer is a 503 page, "too many requests" **[built]**.

**Large files.** No streaming protocol is needed. The editor sends a `File`, which
refers to the file on disk; the browser reads it as it goes out. In the prototype
200 MB took 0.3 s, and 50 small files one after another 0.12 s, on
a development machine **[tested]**. A `File` is a snapshot: if the file changes
meanwhile, reading fails with `NotReadableError` **[tested]**. If that happens
before anything was sent, the worker asks once more.

**Do not use `LocalFs.readBytes` for this.** It records what it read as the
content the editor has seen (`bases` in `app/js/fs/local.ts`), and that record is
what allows a later write. Serving would weaken the rule never to overwrite
unseen changes. The method `openFile(path): Promise<File>` records nothing, for conflicts or for
the watcher **[built]**. It waits for a write of the same file but does not queue
with it: the watcher passes over files that are busy, so a page that asks all the
time could otherwise hide a change from the editor.

The version is 2 since live reload.

### 3.6 Answers

| Topic | Rule |
| --- | --- |
| Methods | GET and HEAD. Others: 405. (The original ignored the method) |
| Path | Without query and fragment. Decoded once, segment by segment. Checked in the worker *and* in the editor |
| `/dir/` | `index.html` in it |
| `/dir` | 301 to `/dir/` if it holds `index.html`, so that relative links work |
| `/` without `index.html` | A list of the project's files, names escaped, without the refused ones, at most 5,000. Made from the list that the editor already has: `LocalFs.listFiles` would make the editor miss new files |
| Not found | 404: the project's own `/404.html` if there is one, else a short page of ours |
| No permission, unreadable, busy, no editor | 403, 500, 503, 503: a short page of ours that can run and load nothing |
| Content type | By extension (`app/js/serve/content_types.ts`). Text types get `charset=utf-8` |
| Ranges | One range: 206 with `Content-Range`, from `file.slice()`; seeking in audio works **[tested]**. Not satisfiable: 416. Several ranges: the whole file. Safari's media player expects a 206 when it asks for a range [12] |
| `If-Range` | The whole file: answers carry no version |
| Caching | `Cache-Control: no-store`: a reload always shows the current file |
| Other sites' addresses | The worker does not touch them; the browser fetches them as usual |

**Unsaved text.** The editor saves 2 seconds after the last change by default
(`saveTimeout`). With unsaved text served, a reload in those 2 seconds shows what
is on screen; without it, the older file. So **the open document's text is served
if it has unsaved changes**, and the server tab says so. Nothing is written
because of a request.

### 3.7 Which projects

| Project | Served? |
| --- | --- |
| Local folder | Yes |
| Scratch | Yes; the backend gives bytes, wrapped in a `Blob` |
| Browser project (also one made from a zip) | Yes |
| Configuration (`config:`), manual | No. The configuration holds the user's settings and other packages' data |
| Any other kind, such as a shared session | No |

### 3.8 What the host can learn

The host is a third party (Cloudflare, for `jzed.net`). It should see its own few files
and no path of a project **[built]**, by a test that writes down every request that
leaves the browser:

| | Reaches the host |
| --- | --- |
| Pages and files of a site opened with "Open site" | Nothing |
| The same when the worker had been stopped | Nothing, **because the worker says so**. Chrome, from version 140, sends the address of a page to the network while it starts a stopped worker ("auto preload") [22]. The worker opts out with a static routing rule, `source: "fetch-event"`; without it the test sees every such address |
| An address of the project opened **before** the worker is active, or after its registration was removed | That address with its query. The page is `404.html`, so nothing follows |
| Hard reload | The same, once for each |
| A script that a page tries to register as its own worker | Its path |

So the server tab registers the worker and waits until it is `activated` before it
speaks to the editor, and "Open site" is disabled until the editor has answered.
Pressing it checks the worker once more **[built]**. An address typed or
bookmarked is beyond that. Nothing is lost by it but the path itself.

### 3.9 Live reload **[built]**

After a file of the served project is saved, its site tabs load again. Nothing is
added to the served pages.

1. The editor hears of a save (`sessionsaved`), of a file that was made, removed or
   dropped into the editor, and of a watched file that changed on disk
   (`filechanged`). Typing is not a save, although unsaved text is what is served;
   the editor's automatic saving is. A file that is not served (section 4.2) is
   passed over.
2. 500 ms after the last of them it sends `changed` to the server tab, so saves in
   quick succession cause one reload.
3. The server tab passes `changed` to the service worker.
4. The worker sends each top-level page that it controls, the server tab apart, to
   the address that the page was loaded from (`WindowClient.navigate`). It takes
   the message from the control page's address only.

**The switch**, "Reload the site when a file is saved", is in the server tab and on
by default. Its state is a variable in the editor's tab: kept while the project is
served, also over a new Start that replaces the server tab, and on again after the
editor was loaded again or serving was stopped. The server tab only shows it and
asks over its port to change it. Served pages share the server tab's origin and can
reach its worker, its `BroadcastChannel` and its storage, but not that port.

**Limits.**

- A worker cannot reload a page; it can only send it to an address, and the one it
  knows is the one the page was loaded from. A page that changed its address since
  (`history.pushState`, a `#` link) goes back to that one.
- Only a page that the worker controls is reached. Not one loaded past it, or one
  still controlled by a worker that a served page removed.
- A change by another program is noticed only as far as the folder watcher sees it:
  files on screen in the editor, while the editor's tab is visible.
- One project served from two editor tabs has two switches; either editor's saves
  reload the tabs.

Later: swapping a changed style sheet without loading the page again. It needs a
script in the page, so it is a decision of its own.

## 4. Security

### 4.1 What we defend

The served project is untrusted code. It must not reach the editor's storage or
folder handles, drive the editor, read another project, or get files that it is
not meant to have. The editor assumes that **everything on the project's host is
hostile, our server tab and worker included**, since served scripts share their
origin. All checks that matter are therefore in the editor.

What a hostile page can do at most: read the served files of its own project
(which it can anyway), break its own server tab, and send many requests.

### 4.2 Paths

The editor decides on each path, in one pure function with unit tests:

- `splitPath` (`app/js/fs/paths.ts`) already refuses `.`, `..`, empty segments,
  backslashes and NUL. An encoded slash stays inside its segment and is refused.
- **Refuse every segment that starts with a dot, except `.well-known`.** That
  covers `/.zedstate`, `.git`, `.env` and `.ssh`.
- Compare names as `policy.ts` does (`foldName`), which also knows `.GIT`, `.git.`
  and `GIT~1`.
- Refuse `/zedconfig.json` at the project's root.
- Refused files answer 404 like missing ones; the editor's console says why.
- Refuse names that look like the short ones of Windows (`ZEDSTA~1`, `ENV~1`), as
  they may stand for a hidden file. A real file of such a name is not served.
- Refuse a top folder `__jzed__`, control characters, and what is not valid UTF-8.
- Decoded once: `%252e%252e` is a file name with percent signs in it.
- All of it is `app/js/serve/request_path.ts`, with a table of hostile addresses in
  `unit/serve_project.test.ts` **[built]**.
- A symbolic link inside the folder follows the browser's own rules. Not checked.

Credentials in files with ordinary names (`secrets.json`) are served, as by any
static server.

### 4.3 Who is talking

- **Editor to server tab.** As in `frame_link.ts`: accept the first message only
  if `event.source` is the window just opened, `event.origin` is exactly
  the expected project host, and the version matches; once. From then on only the port counts.
  The editor ties the port to one project, so a message never names a project.
- **Server tab to editor.** It posts to the configured editor origin only. A
  stranger's page that opens it gets nothing.
- **Worker.** It takes answers only on reply ports that it made, and asks only
  clients whose address is the control page's. A served page may pretend to be
  one; it then fools only its own project.
- **Folder handles** are never sent. A `File` gives read access to that one file.

### 4.4 `window.opener` and the editor's header

With `Cross-Origin-Opener-Policy: same-origin`, a tab opened on another origin
goes into a separate browsing context group and both references are cut [13].
In the prototype the editor saw its new tab as closed and got no message
**[tested]**. With `same-origin-allow-popups` it worked **[tested]**.

What the change costs: only windows that *the editor itself* opens without
`noopener` keep a reference to it. A foreign page that opens the editor is still
cut off [13]. A page that keeps such a reference can send the editor's tab to
another address, for example a copy that asks for a password [14]. So:

- the server tab sets `window.opener = null` as the first thing it does, and uses the
  reference it had for its one message **[built]**;
- the site tab is opened with `noopener`;
- every other tab that the editor opens has `noopener`, or loses its opener at once
  (the editor's own page for another project, where the editor has to know whether
  the tab was blocked). `unit/opened_windows.test.ts` finds each place and fails for a
  new one **[built]**.

There is no storage-based way round. A hidden frame of the project host inside
the editor would get a *different* service worker from the one in the tab, as
browsers partition by top-level site [15][16][17] **[tested]**.

If the header must stay, a separate small page of the editor's origin, with the
looser header, could hold the connection and talk to the editor over
`BroadcastChannel`. It is more to build and to explain. Kept as a fallback.

### 4.5 Headers of the serving site

**Our own files** (from `_headers`; a `/*` rule plus one for each file):

| Header | Value |
| --- | --- |
| `Content-Security-Policy`, on every address as `404.html` can be at any | `default-src 'none'; script-src 'self'; style-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` |
| `Service-Worker-Allowed` | `/`, for `worker.js` only |
| `X-Content-Type-Options`, `Referrer-Policy` | As on the other sites |
| `Cross-Origin-Resource-Policy` | `same-origin` |
| `Origin-Agent-Cluster` | `?1`, on every answer |
| `Cross-Origin-Opener-Policy` | **None**: `same-origin` here would cut the link too |

**Served files**, set by the worker: content type, `no-store`,
`Origin-Agent-Cluster: ?1`, and nothing that restricts the page. No script
policy, no `frame-ancestors`, no `Permissions-Policy`: the user is testing their
own site, including its inline scripts, its frames and its camera prompt.

**Cross-origin isolation** (`SharedArrayBuffer`, some WebAssembly) needs
`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy` on
the page. The worker could add them. Not by default, as they break pages with
foreign images; a later switch in the server tab.

### 4.6 Network

**Allowed**, unless the user chooses otherwise. Sites load fonts, libraries and APIs, and the original
did not restrict them. The risk is that an untrusted project's script reads the
project's files and sends them away. It gets no more than that project.

"Without network" is a choice when an untrusted project is started (4.7); a trusted
project is always served with the network. Without it, the worker adds
`Content-Security-Policy: default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; form-action 'self'`
to every file, the list of files and the project's own 404 page included. Our own
pages have a stricter one. The choice is made by the editor: it is part of the
`welcome`, which the server tab shows, and of every answer, which is where the
worker takes it from. The worker keeps nothing.

**What "without network" stops and what it does not** **[built]**. Each was tried
from a served page with and without the policy (`tests/serve_network.spec.ts`,
Chrome 159); with the network allowed, all of them arrive.

| Stopped | Not stopped: the page can still send data out |
| --- | --- |
| `fetch`, `XMLHttpRequest`, `sendBeacon`, `EventSource`, WebSocket | Going to another address: `location`, a link, `<meta http-equiv="refresh">` |
| Images, scripts, modules, style sheets, images in styles, fonts, video, frames, objects, `prefetch` | A new tab: `window.open`, a link with `target="_blank"` |
| `fetch` and `importScripts` in a worker of the page | **WebRTC**: a script can send data to a server of its choice, unseen and without leaving the page |
| Forms, with GET or POST, in the tab, a new tab or a frame | |
| `ping` of a link; a frame of the site that goes elsewhere | |

There is a directive against WebRTC, `webrtc 'block'`; Chrome 159 does not obey it
**[tested]**. Not tried, and as far as known not covered by any policy: `preconnect`
and `dns-prefetch`, which tell a server or a name server that somebody is there
**[unverified]**.

It is a brake and not a wall: it stops a site from loading things and an ordinary
page from calling home, and not a page that is made to send files out. The text
must not promise more. The server tab says "Restricted: pages cannot load anything
from other sites. This does not stop a page that is made to send something out".

Chrome asks the user before a public site reaches the local network or the
computer itself, from version 142 [18]. That applies to served pages, and is
welcome. The prompt names the random host.

### 4.7 Project trust

**An untrusted project may be served.** The separate origin is what makes that
acceptable, and serving does not make the project trusted: its `zedconfig.json`
stays ignored.

- Start is a command of the editor, `userOnly`: no extension, handler or project
  configuration can run it or take its name (`app/js/command.js`).
- Each Start of an untrusted project asks **[built]**; the answer is not kept. The
  scratch project counts as untrusted, like everywhere in the editor, until the user
  runs `Project:Trust`. "Cancel" has the focus and is what Escape does; the other
  buttons work after half a second.

  > **Serve a project you have not trusted?** *(name of the project)*
  > Its pages run their own code in your browser. That code can read every file in
  > this project and, with network access, send them anywhere. It cannot reach the
  > editor or your other projects.
  > [Serve with network] For sites that load fonts, libraries or data from elsewhere.
  > [Serve, blocking most network access] Stops ordinary requests. A page built to get
  > data out can still do it.
  > Serving does not make the project trusted. Trusting it is a separate step: you are
  > asked first, and nothing is served. [Trust this project...] [Cancel]

- "Trust this project..." trusts nothing by itself: it closes the question and runs
  `Project:Trust`, with its own question and the reload. Nothing is served after that
  until the user presses Start again.

- A trusted project starts without a question. The server tab always names the
  project and the network choice.

## 5. What this cannot do

- **Other devices, other browsers, an address to send to somebody.** The address
  works only in the browser profile where the editor is open.
- **Server-side code**: PHP, forms that post, redirects from configuration.
- **WebSockets** to the project itself; a service worker does not see them
  **[unverified]**.
- **Testing a site's own service worker**, so no offline or installable apps.
- **Plain `http://`** resources of other sites, blocked on an `https` page. The
  original's `http://127.0.0.1` had no such limit.
- **`zed/http.startServer`** for extensions. It stays unavailable.

A program on the user's computer that listens on a real port could do the first
of these. That is another tool, with questions of its own about who may reach
it, and not part of this design.

## 6. Browser support

| | Chrome, Edge, ChromeOS | Firefox | Safari |
| --- | --- | --- | --- |
| Local folders (`showDirectoryPicker`) | Yes, from 86 [19] | No [19] | No [19] |
| So this can serve | Folders and scratch | Scratch | Scratch |
| Workers in a foreign frame are partitioned | Yes, since 115 [15] | Yes [16] | Yes [17] |
| In our design the site is a top-level tab | Not affected | Not affected | Not affected |
| Other | Freezing and discarding of hidden tabs [10][11] | Private windows: from 139 [20] | Registrations and storage are deleted after 7 days without use of the site [17]; Start registers again |
| Tried with the prototype | Chrome only | No | No |

`WindowClient.navigate`, used for live reload, has been in all main browsers since
September 2022 [21].

Aim for Chrome, Edge and ChromeOS. Elsewhere let the command work with scratch if
it does, without promising it.

## 7. Alternatives

| Idea | Verdict |
| --- | --- |
| Page as a `blob:` or `data:` URL | Rejected. Relative links to styles, scripts and pages do not work; `blob:` URLs also carry the origin that made them, here the editor's |
| `srcdoc` frame with rewritten addresses (as an HTML preview can do with folder assets) | Rejected for this. It cannot follow `import`, `fetch("data.json")` or addresses built by scripts |
| jzed's present HTML preview | Keep. It is instant and safe because it runs no scripts and loads nothing. A different tool |
| Service worker on the editor's origin with a scoped path | Rejected: section 2 |
| File System Access alone | Not enough: it gives files, not addresses. The serving site could open the folder itself, without the editor, but the user would pick the folder again on each host, and unsaved text, scratch and GitHub would be missing. It would also give served scripts the folder handle |
| One tab: our page around the site in a frame | Possible later. One click less, but the site is then not the top page, which changes how some sites behave |
| Site inside the editor's preview pane | Possible later, with its own worker registration for that partition. Needs `frame-src` for the serving domain |
| Keeping the port in the worker | Rejected: lost whenever the worker is stopped, with no page of ours to ask again |

## 8. The choices made

| | Choice |
| --- | --- |
| **Domain** | Served projects are on a registrable domain other than the editor's, with wildcard DNS and a static site of their own (3.1) |
| **Unsaved text** | Served (3.6) |
| **Live reload** when a file is saved | Yes, with a switch in the server tab. It needs no script in the page: the worker tells the site tabs to load again. Scroll position may be lost (3.9) |
| **Network** for served pages | Yes, with "without network" offered for untrusted projects (4.6) |
| **Two tabs** (server tab and site tab) | Yes, for the reasons in 3.3 |
| **The editor's opener header** | `same-origin-allow-popups`, as in 4.4 |

## 9. Parts, tests and deployment

The comments of the test files call the parts stage A, B, C and E.

**A. The serving site.** `app/serve/` (control page, worker, 404),
`app/serve_files.ts`, `app/serve_protocol.ts`; the third role in
`app/deployment.ts` (a suffix instead of one origin), `routing.ts`,
`security_headers.ts`; `writeServeSite` into `dist-serve/`; `wrangler.serve.jsonc`.
- Unit: roles (`<26 characters>-static.localhost` yes; two levels, other lengths or
  the bare name no), headers, contents of the folder.
- Unit: the worker's pure parts: range parsing, methods, response headers.
- Browser: with a stand-in for the editor, one page is served; worker stopped
  (DevTools protocol, `ServiceWorker.stopAllWorkers`), hard reload, worker
  unregistered by the page, an address never served.

**B. Files, on the editor's side.** Pure path rule, content types, folder and list
handling, `openFile`, unsaved text.
- Unit: a table of hostile paths (`..`, `%2e%2e`, `%2f`, `\`, NUL, `.GIT`,
  `GIT~1`, `/ZedConfig.json`, very long); `config:` refused.
- Unit: `openFile` leaves `baseOf(path)` as it was, and a save after an outside
  change still reports a conflict.

**C. Start and Stop.** The commands as `userOnly` built-ins with the original's names;
the opener header; `noopener` for other tabs; handshake; question for untrusted
projects.
- Browser, end to end: a site with CSS, module script, `fetch`, image and audio
  seek; editor reload and Start again; two projects at once.
- Browser, hostile project: cannot reach `opener`; cannot get `/.zedstate` or
  `.git/config`; cannot fetch the other project's files or read its storage; a
  forged `jzed-serve-ready` from another window is ignored; an extension cannot
  run Start.

**E. Live reload and "without network".**
- Browser: a save reloads an open site tab, also after the worker was stopped; the
  policy is on every kind of answer.

**How the site is deployed.** `npm run build` writes `dist-serve/`, the third of
three static sites; `sandbox-isolation.md`, section 12, has all three, with their
configuration files (`wrangler.jsonc`, `wrangler.sandbox.jsonc`,
`wrangler.serve.jsonc`). The host names come from `app/deployment.ts`; the route
in `wrangler.serve.jsonc` must match its `serveSuffix`. The host needs a proxied
wildcard DNS record for the route and a certificate that covers the names (3.1).
**The serving site must be live before an editor that uses it**, and after a
release its `/__jzed__/build.txt` should name the same commit as the editor's
`version.json`. The version in the handshake catches a mismatch of messages.

**Testing a third origin locally**

- `http://<id>-static.localhost:<port>` needs no DNS: Chrome sends all
  `*.localhost` names to the computer itself and allows service workers there
  **[built]**. `route()` answers for it on the dev and preview servers.
- `tests/static_server.ts` has a third `wrangler dev`, chosen in the proxy by host
  pattern. Node need not resolve the names, as the proxy goes by the `Host`
  header.
- **Playwright starts Chrome with storage partitioning off**
  (`ThirdPartyStoragePartitioning` in its `--disable-features`). A design that
  wrongly relies on a frame passes its tests and fails for users **[tested]**. Use
  a separate project whose launch options take that one name out. That is the
  Playwright project `partitioned`, with a test that partitioning is really on.
- Playwright also switches off the popup blocker and the slowing down of timers in
  hidden tabs. The blocker is switched on again in `tests/serve_popup.spec.ts`; slowed timers are
  not tested (section 10).
- What two projects share in production, cookies set for the parent domain, does
  not show here: browsers accept none for `localhost` **[tested]**. On
  the live domain they cross, also to the sandbox host (3.1).
- Not testable locally: the wildcard route, certificates, freezing and discarding.

## 10. Known limits and what is not tested

Limits of the design are in section 5, of "without network" in 4.6, of live
reload in 3.9, and what projects share in 3.1.

1. **Frozen and discarded tabs.** How often a Chromebook or a low-powered laptop
   freezes or discards the hidden editor or server tab is not measured (3.4). An
   attempt to freeze the tabs through the DevTools protocol did not stop them, so
   the tests say nothing about it. The visible sign is the 503 page.
2. **The editor installed as an app.** Tried by hand with Chrome 159 on Linux, not
   by a test of the repository: the server tab opens in an ordinary browser
   window, the handshake works, and "Open site" opens beside it. Not tried on
   ChromeOS, Windows and macOS.
3. **Symbolic links.** Whether File System Access follows a symbolic link out of
   the folder is not checked. If it does, serving follows it too, as opening the
   file in the editor would.
4. **Firefox and Safari**: the whole flow is untried.
5. **`preconnect` and `dns-prefetch`** under "without network" are not tried (4.6).
6. **The popup blocker and slowed timers of hidden tabs** are off in the test
   browser. `tests/serve_popup.spec.ts` turns the blocker on; timers in hidden
   tabs are covered by no test.
7. **The live host**: the wildcard route, certificates and what the host logs are
   not covered by any test in the repository.

## 11. Points that are easy to get wrong

Found while building. Each is in its section above; here together, with the
reason.

1. **Chrome's auto preload leaked the path of every page that was opened while the
   worker was stopped.** Found by the test for a stopped worker.
   Fixed with a static routing rule (section 3.8). It must stay when the worker is
   changed. A browser that has auto preload but not static routing would leak; none
   is known.
2. **Start after an editor reload opens a second server tab.** A tab can be found
   by its window name only while it has an opener, which the server tab gives up
   for safety. The old one closes itself.
3. **Start while the project is served makes a new server tab** too. Bringing the
   old one to the front is allowed only to its opener: `focus()` did nothing
   **[tested]**. A server tab that the browser had discarded would also have been
   a dead end.
4. **The server tab gives up its opener before its message and not after the
   welcome**, so it has none either when the handshake fails.
5. **`accepted`** is a message of its own, so that a busy editor is not taken for a
   missing one. The other answers have a `type`; a `status` alone would not say
   which fields to expect (section 3.5).
6. **The worker stays registered after Stop** (section 3.4).
7. **Names like `ENV~1` are refused**, and the list of files comes from the editor
   (sections 4.2 and 3.6).
8. **A log line for each refused request**, at most 200 for each start: a hostile
   page could fill the console.
9. **WebRTC gets past "without network"** (section 4.6). The wording for the user
   is weak for that reason.
10. **Each Start of an untrusted project asks**, not only the first: the answer
    decides about the network, and a remembered one would be easy to forget.
11. **The host name is also forgotten when a missing folder is chosen again** under
    the same entry, as it may be a different folder, like its trust.
12. **`zed/http.startServer`** stays unavailable.
13. **A reload is `WindowClient.navigate` to the address the page was loaded from.**
    It is not quite a reload (section 3.9).
14. **Files that are made, removed or dropped count as saves**, as the site changes
    with them. Files that are not served never do, so a page does not learn when
    `.env` or the editor's state file was written.
15. **The version of the messages is 2** (`SERVE_VERSION`). An editor tab of an
    older build, meeting a newer serving site, says that the server tab belongs to
    another version.
16. **The switch for live reload is not stored**: it is a variable of the editor's
    tab (section 3.9).

## Sources

Read in December 2026, some through a tool that summarises pages: open the page
before relying on a detail.

1. [Public Suffix List, guidelines](https://github.com/publicsuffix/list/wiki/Guidelines)
2. [web.dev, Origin-Agent-Cluster](https://web.dev/articles/origin-agent-cluster)
3. [Cloudflare, Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
4. [Cloudflare, Routes](https://developers.cloudflare.com/workers/configuration/routing/routes/)
5. [Cloudflare, wildcard DNS records](https://developers.cloudflare.com/dns/manage-dns-records/reference/wildcard-dns-records/)
6. [Cloudflare, Universal SSL limitations](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/limitations)
7. [Cloudflare, static site generation and billing](https://developers.cloudflare.com/workers/static-assets/routing/static-site-generation/)
8. [Chromium, service worker security FAQ](https://chromium.googlesource.com/chromium/src/+/08d828b920062e2b0be1f95b7d2416d163091745/docs/security/service-worker-security-faq.md)
9. [W3C, Service Workers](https://www.w3.org/TR/service-workers/) (Handle Fetch; Update)
10. [Chrome, freezing on Energy Saver](https://developer.chrome.com/blog/freezing-on-energy-saver)
11. [Chrome, Memory Saver and Energy Saver](https://developer.chrome.com/blog/memory-and-energy-saver-mode)
12. [WebKit bug 184447](https://bugs.webkit.org/show_bug.cgi?id=184447)
13. [MDN, Cross-Origin-Opener-Policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Cross-Origin-Opener-Policy)
14. [MDN, Window.opener](https://developer.mozilla.org/en-US/docs/Web/API/Window/opener)
15. [Chrome, storage partitioning](https://developer.chrome.com/docs/privacy-security/storage-partitioning)
16. [MDN, state partitioning in Firefox](https://developer.mozilla.org/en-US/docs/Web/Privacy/Guides/State_partitioning)
17. [WebKit, tracking prevention](https://webkit.org/tracking-prevention/)
18. [Chrome, Local Network Access](https://developer.chrome.com/blog/local-network-access)
19. [Can I use, showDirectoryPicker](https://caniuse.com/mdn-api_window_showdirectorypicker)
20. [Mozilla bug 1320796](https://bugzilla.mozilla.org/show_bug.cgi?id=1320796)
21. [MDN, WindowClient.navigate](https://developer.mozilla.org/en-US/docs/Web/API/WindowClient/navigate)
22. [Chromium, Intent to Ship: ServiceWorkerAutoPreload](https://groups.google.com/a/chromium.org/g/blink-dev/c/7UYEFRdEg-g)
