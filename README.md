jZed
====

jZed is a code editor that runs in a browser tab, at <https://jzed.dev>. There is nothing to
download and it has no server of its own: the editor, the site that runs extension code and
the site that shows a project as a web page are all static files. It is a revival of
[Zed](https://github.com/zedapp/zed), the editor that Zef Hemel wrote between 2013 and 2015
as a Chrome App. The version is 2.0.0.

Some command names and most of the manual still say Zed, and parts of the manual still
describe the 2015 app.

What it does today
------------------

* The project picker offers **Scratch** (kept in the browser), **Local Folder** (a folder on
  your disk), **Browser Project** (files kept inside the browser, for this site), **Zip File**
  (edit what is in a zip, unpacked in the browser), **GitHub Repository** (a public repository,
  fetched without signing in, or a private one with a token that is kept in memory only; the
  files are kept in the browser), **Configuration** and **Manual**.
* Two layouts, chosen in the welcome dialog: **Chromeless** (only the text; files and
  commands are a key press away) and **Traditional** (a menu bar and a file tree).
* Multiple cursors, split views, code completion, a preview split, and syntax checking
  from ACE for JavaScript, JSON, CSS, HTML, XML, YAML and more.
* Saving to a local folder does not overwrite changes that jZed has not read. Unsaved text
  is kept if a save fails or the page closes.
* `Help:Install as an App` installs jZed as an app with its own window, where the browser
  supports it. It still needs the network.
* `Tools:Static Server:Start` serves the open project as a web site from the browser, on an
  address of its own. The server tab and the editor must stay open.
* Extensions (language modes, commands, packages) run on a separate site and ask before
  they use the network.
* **Shared sessions** are experimental and off by default. Two preferences turn them on:
  one to join a folder shared from another device with aceedit or jZed, one to share a local
  folder of your own. Devices connect through a relay server at aceedit.net.

`CHANGELOG.md` has the full list, including what the original had and jZed does not
(remote editing, Dropbox and GitHub projects, running external programs).

Browser support
---------------

* **Local Folder** needs the File System Access API: Chrome and Edge. Firefox and Safari
  do not offer it, and the picker says so.
* **Browser Project**, **Zip File** and **GitHub Repository** need a browser that lets a page write to private
  storage. The picker says so where it cannot. Which browsers pass: not tested.
* Serving a project has been tried with Chrome only.
* The browser tests run in Chrome. Everything else in Firefox and Safari: not tested.

Building and testing
--------------------

Node 22 or later.

    $ git clone https://github.com/jonathan-annett/jzed.git
    $ cd jzed
    $ git submodule update --init
    $ npm install
    $ npm run dev

The submodules are the language modes and packages of the original Zed. `npm run dev`
starts Vite on `http://localhost:5173`; the sandbox and served projects use
`sandbox.localhost` and `<label>-static.localhost` on the same port.

    $ npm run typecheck     # tsc
    $ npm run build         # dist/, and the three sites described below
    $ npx vitest run        # unit tests (unit/)
    $ npx playwright test   # browser tests (tests/)

The browser tests use an installed Google Chrome (`CHROME_PATH` overrides where it is
looked for), start their own servers, and run one at a time against the dev server, the
built site and the static sites. `npm test` runs the unit tests and then all of the
browser tests, which takes long: the release workflow (`.github/workflows/release.yml`)
splits them over four machines. `npm run test:dev` and `npm run test:built` run one
project each.

How it is put together
----------------------

The build makes three static sites, each for another host name:

* the **editor**;
* the **sandbox**, where extension code runs, on another origin and with no storage of
  its own, so that it reaches the editor only through a checked message API
  (`docs/sandbox-isolation.md`);
* the **serving site**, the same for every served project, each of which gets a random
  host name of its own, so that the pages of one project cannot read the files or the
  storage of another (`docs/static-server.md`).

`docs/contracts.md` describes the typed contracts in `app/types/` between the modules.
The manual is in `app/manual/` and is the Manual project in the picker. Changes are in
`CHANGELOG.md`.

Running your own copy
---------------------

The host names are in `app/deployment.ts`, and nowhere else. Change them and build. Each
of the three host names then has to serve its folder over https (`dist-editor/`,
`dist-sandbox/`, `dist-serve/`) with the headers of that folder's `_headers` file. There is
no server script. The editor and the sandbox must be different origins, and should be
different sites. The `wrangler*.jsonc` files are for Cloudflare.

Security
--------

The editor, extension code and served projects are kept on separate origins so that code
which is not the editor's cannot read the editor's storage or your files except through
the interfaces made for it. A project's own `zedconfig.json` cannot add commands, key
bindings or other code until you trust the project (`Project:Trust`). The design documents
in `docs/` say what this protects against and what it does not.

If you find a security problem, please report it privately to Jonathan Annett through
GitHub, not in a public place.

Contributing
------------

Issues and pull requests are not being taken yet. This may change.

Licence and credits
-------------------

MIT; see `LICENSE`.

* Zed: Copyright (C) 2013 Zef Hemel. The editor's design, the code that jZed started
  from and the packages under `app/config/packages/` are his and the original
  contributors'.
* The revival (2026: the web version, the sandbox, browser and zip projects, the static
  server, shared sessions, the tests): Jonathan Annett.
* The [ACE](https://github.com/ajaxorg/ace) editor, from the npm package `ace-builds`:
  Copyright (c) 2010, Ajax.org B.V.; BSD 3-clause licence, which the built site has as
  `ace/LICENSE`. The licences of the parsers in its syntax checkers are in
  `app/checkers/LICENSES.txt`.
* Yjs, lib0 and y-protocols (shared sessions): `app/js/session/LICENSES.txt`. fflate (zip
  projects): `app/js/zip/LICENSES.txt`.
* [Architect](https://github.com/c9/architect), [jQuery](https://jquery.com),
  [Underscore.js](https://underscorejs.org), [Require.js](https://requirejs.org) and JSON5,
  in `app/dep/`.
