Changelog
=========

What changed in jZed, newest first. For versions up to 1.1.0 (February 2015), the original
Zed, see `app/manual/changelog.md`.

After 2.0.0 (30 December 2026, no new version number)
-----------------------------------------------------

### New

* **GitHub Repository** in the project picker (`Project:Open GitHub Repository`): open a public repository from GitHub without signing in. Type `owner/name`, `owner/name@branch`, or paste its address.
    * Your browser fetches the files of one commit, and they become a browser project: kept inside this browser, for this site, and not sent anywhere else. The project remembers the repository, the commit and the day.
    * Nothing can be saved back to GitHub yet. Links and submodules are left out and listed. Files kept with Git LFS stay as their small pointer files.
    * At most 5,000 files and 200 MB. GitHub answers 60 requests an hour for people who are not signed in; jZed says when it can be tried again.
* **Private repositories** on GitHub can be opened with a token. In "GitHub Repository", tick "It is private (needs a token)" and paste a fine-grained personal access token that you made at GitHub for that one repository, with the permission "Contents: Read-only".
    * jZed keeps the token in the memory of the tab only. It is never stored, and it is gone when the tab is closed or loaded again. It is sent to api.github.com and to no other address.
    * Classic tokens (`ghp_`) are refused: such a token reaches every repository that you can reach.
    * `GitHub:Set Token` gives a token, or another one, at any time. `GitHub:Forget Token` forgets it. Forgetting does not make the token invalid: revoke it at GitHub.
    * A token that is held is used only for a repository that you tick as private. A public repository is still opened with nothing that says who asks.
    * The project that is made says that it came from a private repository. Nothing of the token is kept with it. Saving back is still not there.
* **Read-only browser projects.** A browser project (from GitHub, from a zip, or made new) can be made read only: tick "Read only" in the project's sign, or run `Project:Toggle Read Only`. It works at once, in both directions, and the project remembers it.
    * While it is on, the editors take no typing in any split, and nothing in the project is saved, made, renamed or deleted. The project's file system refuses every write itself, so no extension, tool or script changes a file either. The sign, the name over each editor and the project picker say "read only".
    * Reading goes on: highlighting, checking, searching, the preview, the static server, `Project:Download As Zip`, `Project:Convert To Local Folder` and removing the project.
    * Switching it on first saves what is not saved yet. If a file cannot be saved, the project stays as it was and jZed says so.
    * "GitHub Repository" has a box "Open read only". It is ticked for a public repository and not ticked for a private one; set it either way before opening. A zip project and a new browser project are not read only at first.
* **The readme first.** A project that was fetched from GitHub or unpacked from a zip file shows its readme the first time it is opened, in place of the start page: `README.md` (or `.markdown`, `.mdown`) from the top of the project with its preview beside it, otherwise `README.txt`, `README.rst` or `README` as text. After that the project opens with the files that were open last.

### Changed

* In the project picker, `Delete` and `Backspace` alone now only edit what is typed to filter the list, and remove nothing. An entry is removed with `Command-Backspace` or `Command-Delete` on a Mac, or with `Ctrl-Delete` or `Ctrl-Backspace` on any system. Before, `Delete` pressed to correct the filter's text also removed the selected entry, Scratch or a local folder without a question.
* Each entry of the project picker that can be removed (a recently opened project, a browser project) has a small "×" at the right of its row, which does what those keys do and does not open the entry. It shows on the entry under the pointer and on the selected one, and always on a touch screen.
* jZed has a new icon: a pen's nib, dark on grey and cyan. It is the icon of the installed app, of the browser's tab, and the one beside the name in the project picker.
* The field for a GitHub token is no longer a password field, so that a browser does not take the dialog for a login, offer to save the token as a password, and fill it in later for another repository. What is typed is hidden as before. In a browser that cannot hide the text of an ordinary field, it is still a password field.
* The field for a GitHub token no longer has the token in it. It shows a dot for each character, and the dots are all that the field holds: jZed takes what is typed or pasted as it arrives and never puts it into the field, so a browser has no token there to save. It is a password field in no browser any more. `Ctrl-A` (or `Command-A`) selects all of it.

### Removed

* What was left of the GitHub projects of the original Zed, which signed in with a token. They were not offered any more. A token that an old version stored in the browser is deleted when jZed starts. It stays valid at GitHub until you revoke it there (Settings, Developer settings, Personal access tokens).

### Fixed

* In a text field of a dialog (the repository in “GitHub Repository”, the filter of the preferences and others), keys that edit and move in a field did nothing: select all, undo and redo, moving and selecting by word or to an end, and deleting a word (on Windows and Linux `Ctrl-A`, `Ctrl-Z`, `Ctrl-Left`; on a Mac `Command-A`, `Command-Z`, `Option-Left` and their like). They now work there as in any text field.
* Typing quickly into the bar that goes to files (`Ctrl-E`) could leave the list of an earlier moment under what was typed: after `#text`, the files of the project in place of "Project search: text", so that Enter opened a file. The list now always belongs to what the bar says.
* In the bar for commands and the one that goes to files, `Enter` pressed quickly after the last letter could run another command, or open another file, than the one for what was typed. It now always takes the one for the text that is there when `Enter` is pressed, and waits for its list if need be.
* A click in those bars while the list was changing could run another entry than the one that was clicked, or do nothing. It now runs the one that was under the pointer.
* Text that was pasted into those bars with the mouse did not renew their list until a key was pressed. It now does so at once.
* `GitHub:Set Token` run right after `GitHub:Forget Token` sometimes did nothing: no dialog, and no word about it. Likewise `GitHub:Forget Token` while a dialog was still being loaded. Neither is lost to the other now.
* Zips saved by jZed no longer make the command-line `zip` warn ("Local Entry CRC does not match CD") when it changes them. A zip saved before stays as it is until it is saved again.
* A page that was open while jZed was updated failed with a technical message ("TypeError: Failed to fetch dynamically imported module") when it needed a part that it had not loaded yet. It now says: "jZed has been updated. Load the page again."
* In the project picker an entry could only be removed with the `Delete` key, which a Mac laptop does not have. It can now be removed with keys that every keyboard has, or with its "×" (see "Changed").
* In the project picker, removing also took entries out of the list that are always offered, such as Manual or Configuration, until the list was made again, and on the Scratch entry below “Open” it removed Scratch from the recently opened projects for good (its files were not touched). With no entry selected, it dropped the last one of the list and failed with an error. Now only a recently opened project or a browser project can be removed; on any other entry, or with none selected, nothing is removed.
* In the project picker, a click on an entry's picture or on its key (such as Alt-S) did nothing, and the picker then ignored every click until the page was loaded again. Such a click now opens the entry.
* In the project picker, pointing at an entry's picture or its key left no entry selected. It now selects that entry.
* The menu of the file tree (right click) no longer closes, or fails to open, when another file appears in the project or goes. It closes only when the file or folder it is for has gone.
* A project that was opened only for a moment was sometimes missing from the recently opened ones in the project picker. It is now listed as soon as it starts to open.
* The first right click in the file tree no longer waits for the menu to be loaded: its code is fetched as soon as the tree is shown.
* The file name over the editor could be drawn on top of "No file" when the project was last closed with a preview beside the file. Each name now has its own place from the start.
* A dialog opened with the mouse did not show which button has the keyboard (the one that `Enter` and `Space` press). The ring is now drawn however the dialog was opened.
* Loading the configuration could give another result with the same files, depending on which of them was read first: open files could then be indexed again for nothing. The files are now always merged in the same order: what ships with the editor first, in the order in which it is named, then what was added, so that an added package adds to a shipped setting but does not replace it.

2.0.0 (30 December 2026): jZed, the revival
-------------------------------------------

Zed is back, as **jZed**. It runs as a web page at https://jzed.dev. There is nothing to download.

### New

* New: **Browser Project** in the project picker (`Project:New Browser Project`). It makes a project whose files are kept inside this browser, for this site. It needs no folder on your disk.
* A browser project is removed if you clear the site's data. Take a copy out with `Project:Download As Zip`, or move it to a folder with `Project:Convert To Local Folder`.
* An opened zip is now a kind of browser project. When files are copied to a local folder, those that the browser refuses to write are left out and listed.
* jZed runs in a browser tab. The Chrome App and the desktop download are no longer needed.
* **Scratch**: a project kept in the browser, ready to type in.
* **Local Folder** works in Chrome and Edge. Pick a folder, or drop one on the project picker. The browser asks you to allow access.
* Saving to a local folder does not overwrite changes that jZed has not read. Changes on separate lines are merged. Otherwise jZed asks.
* Unsaved text is kept if a save fails or the page closes. jZed offers to restore it.
* Folders such as `.git` and `node_modules` are left out of a local folder's file list.
* Install jZed as an app, from the welcome dialog or with `Help:Install as an App` (where the browser supports it). The app has its own window, and more key combinations reach the editor. It still needs the network.
* **Zip File**: open a zip, or drop it on jZed, and edit what is in it. The files are unpacked inside your browser and are not sent anywhere.
* `Project:Save Zip` makes the zip again. `Project:Convert To Local Folder` copies the files to a folder on your disk.
* Zips can have up to 5,000 files and 200 MB unpacked. Zips with a password or links are not opened.
* Right-click menu in the file tree: Open, Open in Split, Open as Preview, Rename, Delete, Copy Path, New File Here, Serve This Project and more. It also opens with the menu key, Shift-F10 or a long press.
* **Shared sessions (experimental, off by default)**: edit the text files of a folder together with another device. Turn it on in Preferences.
    * Join a folder shared from aceedit or from jZed.
    * **Share This Folder** shares a local folder of your own. It has its own preference. Guests can read and change its text files.
    * Some files are hidden from guests. You can change which with "Files hidden from guests".
    * See names, cursors and who is here. Undo takes back only your own edits.
    * Devices connect through a relay server at aceedit.net.
    * While you share a folder, files cannot be renamed or deleted.

### Changed

* The product is called jZed. Some command names, the key binding style "Zed" and most of the manual still say Zed.
* The manual's pages on remote editing and Zedd are gone: jZed has neither, and they told readers to install the old programs. The rest of the manual still describes the 2015 app in many places and is being rewritten.
* The version is 2.0.0.
* The static web server works again, in a new way. `Tools:Static Server:Start` opens a server tab, and your site gets an address of its own. Keep the server tab and the editor open.
    * The site reloads when you save a file. You can switch this off in the server tab.
    * For a project that you have not trusted, jZed asks first. You can block most network access. This does not stop a page that is built to get data out.
* **Project trust**: a project cannot add commands, key bindings or other code through its `zedconfig.json` until you trust it (`Project:Trust`, `Project:Untrust`).
* Extensions run on a separate site, with no storage of their own. An extension asks before it uses the network. See and take back permissions with `Extensions:Network Access`.
* Extensions are no longer installed or updated on their own. You can turn on automatic updates in Preferences.
* Previews do not run scripts and do not load images from the web.
* Preferences have a new dialog (Ctrl-, or Command-,) with new descriptions. Indent wrapped lines is a new setting, off by default.
* A newer version of the ACE editor core.
* New syntax checking, from ACE, for JavaScript, JSON, CSS, HTML, XML, YAML and more. It understands modern JavaScript. Files are read as strict modules, so some old constructs are marked. Assigning to a `const` is no longer reported.
* The welcome dialog is text only. Closing it with Esc gives you the Traditional layout.
* The menu bar works from the keyboard (F10). It leaves out commands that a web page cannot carry out.
* Menus show only shortcuts that the browser lets jZed have. A key that is bound to a command no longer also does something in the browser.
* Generated previews, such as Markdown, follow the editor theme.
* A command that fails now shows a message.

### Removed

* The Chrome App, the desktop (standalone) version and its updater.
* Analytics.
* Dropbox and Amazon S3 projects, and access to the old "Notes" (`syncfs:`).
* Zedd Folder, and Remote Folder (zedrem). Remote editing is not available.
* GitHub Repository projects and the `Version Control` commands. They are not offered.
* Local File(s): opening single files without their folder.
* Editing a text box on a web page with the companion extension.
* Running external programs. The `Tools:External` commands and the git commands do not work.
* The Emacs key bindings. If you used them, you get the usual keys.
* `Tools:Static Server:Generate Full Site`.
* `Window:List`, `Window:Maximize` and `Window:Minimize` only say that a web page cannot do this.

### Fixed

* Edits made while a file was being saved could be lost.
* A file that could not be read could open as an empty file, and then be saved over.
* A change made outside the editor could replace your unsaved edits without asking.
* Uploading dropped files now asks before it replaces files. Large folders are no longer cut off at 100 files.
* A new, unsaved file could be reported as deleted.
* Folding code and then removing it could stop jZed from remembering open files and undo history.
* Large JavaScript files no longer stall the editor while symbols are indexed.
* Each command is now its own undo step. Fast typing is undone word by word.
* Fold arrows no longer ignore clicks.
* The goto and command boxes close when you click elsewhere, and never open twice.
* Menus and the file tree now work in narrow windows.

Also many internal changes: tests, build and security hardening.
