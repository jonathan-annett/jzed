Zed Projects
============

Zed is an editor based on projects. When you do a fresh Zed install, a few project-like options will be available, depending on the version of Zed these may include "Local Folder", "Dropbox Folder", "Remote Folder", "GitHub Repository", and "Manual".

Editing Local Files
-------------------
To edit the files in a folder on your local hard drive pick "Local Folder". A directory picker window will pop up. Zed remembers the most recently opened folers in its project listing (under the "Recently Opened" heading), so they're easy to get to later.

Editing Files on Dropbox (Chrome App only)
------------------------------------------
To edit files on Dropbox, select "Dropbox Folder", login with Dropbox and select the folder to edit. Similar to local folders, the most recently edited Dropbox folders are also listed under "Recently Opened."

GitHub Repository
-----------------
"GitHub Repository" in the project picker, or the command `Project:Open GitHub Repository`, opens a repository from GitHub: a public one without signing in, a private one with a token (see below). Type its name as `owner/name`, add `@` and a branch, tag or commit to get that one (`owner/name@v1.0`), or paste its address (`https://github.com/owner/name` or `https://github.com/owner/name/tree/branch`).

Your browser fetches the files from GitHub, as they are in one commit, and jZed makes a browser project of them: the files are kept inside this browser, for this site. They are not in a folder on your disk, and they are not sent anywhere else. The project is named after the repository. Its sign at the top right of the editor ("Browser project") and its entry in the project picker say where it came from: the repository, the branch or tag, the commit, and the day it was fetched. To take your work out, use `Project:Download As Zip` or `Project:Convert To Local Folder`.

**The readme first.** The first time such a project is opened, jZed shows its readme in place of the start page, if there is one at the top of the project: `README.md` (or `.markdown`, `.mdown`) with its preview beside it, otherwise `README.txt`, `README.rst` or `README` as text. Capital or small letters do not matter. A project that was unpacked from a zip file does the same. This happens once: after that the project opens with the files that were open last, like any project. Nothing in the project is changed by it.

What it does not do:

* **No signing in.** jZed does not sign in to GitHub. Without a token, a private repository looks like one that does not exist.
* **No saving back.** Nothing that you change is sent to GitHub. There is no commit, no push, and no update from GitHub either: to get newer files, open the repository again, which makes a new project.
* **Links and submodules are left out.** A symbolic link and a submodule (another repository inside this one) are not fetched. jZed lists them when the repository is opened.
* **Large files kept with Git LFS** stay the small pointer files that the repository itself holds. Their real content is not fetched.
* **Limits:** at most 5,000 files and 200 MB. A repository with more is not opened, and neither is one so large that GitHub does not list all of its files in one answer.
* **GitHub's own limit:** for people who are not signed in, GitHub answers 60 requests an hour, counted for the network address, which you may share with others. Opening a repository takes two of them; the files themselves come from another address of GitHub and are not counted in it. When the limit is reached, jZed says when it can be tried again.

A fetch that fails or that you cancel leaves nothing behind.

**Open read only.** The dialog has a box "Open read only". It is ticked for a public repository, which is mostly opened to be read, and not ticked once you tick "It is private (needs a token)", as a private repository is mostly opened to work on. Set it either way before you press "Open"; a box that you have set yourself stays as you set it. A project that is opened read only can be changed as soon as you switch that off in its sign: see "Read-only browser projects" below.

### A private repository

A private repository needs a token: a long text that GitHub makes for you, and that stands for your right to read the repository. In the dialog, tick "It is private (needs a token)" and paste the token into the field that appears.

**Making the token at GitHub.** Go to Settings, Developer settings, Personal access tokens, Fine-grained tokens, and choose "Generate new token".

1. Give it an expiry of a day to 30 days. A token that is not needed for long should not live long.
2. Under "Repository access" choose "Only select repositories", and select the one repository.
3. Under "Repository permissions" set "Contents" to "Read-only". That is enough for opening. ("Read and write" will be needed for saving back, which jZed does not do yet.) GitHub adds "Metadata: Read-only" by itself.
4. If the repository belongs to an organisation, the organisation may have to approve the token first.
5. Copy the token when GitHub shows it. It begins with `github_pat_`.

jZed takes fine-grained tokens only. A classic token (it begins with `ghp_`) is refused before anything is sent, because it reaches every repository that you can reach.

A fine-grained token for "All repositories" works too, but if it leaks, every repository of the account is at risk: make the token for the one repository.

**Where jZed keeps the token, and for how long.** In the memory of the tab, and nowhere else. It is not written to the browser's storage, not to the project, not into an address, and it is never shown. It is gone when you close the tab or load the page again. Opening the fetched project from the project picker loads the page, so the token is gone then, too. Another tab does not have it. The field for the token shows a dot for each character, and the dots are all that is in it: jZed takes each character as it arrives and never puts the token into the field, so the field has no token for your browser or a password manager to save. Nothing can be copied out of it either. If a browser offers to save a password all the same, say no: it has only the dots.

**Where the token is sent.** To `https://api.github.com`, and to no other address. With a token, jZed asks that one address for everything: first for the repository itself, then for the commit, the list of files, and each file. Every file is checked against the size and the content id of the list, as for a public repository.

**When it is used.** Only when you tick "It is private (needs a token)". A repository that you open without the tick is asked for without the token, even while one is held.

**Giving and forgetting it at other times.** `GitHub:Set Token` asks for a token and holds it, in place of one held before. `GitHub:Forget Token` forgets it. So does the button "Forget token" in the dialog. If GitHub answers that the token is wrong, expired or revoked, jZed forgets it by itself and says so.

**Revoking it.** Forgetting only makes jZed forget. The token stays valid at GitHub until it expires or you revoke it there: Settings, Developer settings, Personal access tokens, Fine-grained tokens.

What else to know:

* The project is a browser project like any other: its files are in this browser, and `Project:Download As Zip` and `Project:Convert To Local Folder` take them out. Its sign and the project picker say that it came from a private repository. Nothing of the token is kept with it.
* **GitHub's limit with a token** is 5,000 requests an hour, counted for your account. Every file is one request, so a large repository uses a large part of it.
* If GitHub does not show the repository to the token, jZed says what it may be: the token is not for this repository, it lacks "Contents: Read-only", an organisation has not approved it, or the organisation wants it authorised for single sign-on.

Read-only browser projects
--------------------------
A browser project (one from GitHub, one from a zip file, or one made new in the browser) can be made read only. It is then for reading: syntax highlighting, checking, searching, going to files and symbols, and the preview all work, and nothing in it can be changed by accident.

**Where the switch is.** Click the project's sign at the top right of the editor ("Browser project" or "Zip project"), and tick or untick "Read only" in the dialog. The command `Project:Toggle Read Only` does the same. The switch works at once, in both directions, without loading the page again, and the project remembers it. While it is on, the sign says "read only", the name over each editor ends in "[Read Only]", and the project's entry in the project picker says "read only" as well.

A repository from GitHub is read only from the start if "Open read only" was ticked when it was opened. A project from a zip file and a new browser project are not read only at first.

**While it is on:**

* The editors take no typing, in every split, for files that are open and for files opened later. Paste, cut, undo, redo, replace and the commands that change text do nothing; run from the command box or a menu, such a command says why.
* No file of the project is written: nothing is saved, no file or folder is made, renamed or deleted, and files dropped on the editor are not added. In the menu of the file tree, "Rename", "Delete" and "New File Here" are shown but cannot be chosen.
* This is refused by the project's file system itself, not only by the menus. An extension, a tool or a script of the project's configuration that tries to change a file or a document is told: "This project is read only. Switch it off in the project's sign to change files."
* What only reads goes on: `Tools:Static Server:Start` serves the project, `Project:Download As Zip` (or `Project:Save Zip`) makes a zip of it, `Project:Convert To Local Folder` copies it into a folder, and "Remove this project" removes it, after its usual question.

**What jZed still writes.** Its own notes about the project, none of which is a file of yours: the project's record, which holds this switch, whether you have downloaded a zip, and whether the project has been opened before; which files are open and where the cursor is; the list of names that "go to symbol" uses; and the list of recent projects. All of these are kept in the browser beside the project, not among its files.

**Changes that are not saved yet.** When you switch read only on, typing stops first, and every open file with changes that are not saved yet is saved. If one of them cannot be saved, the project is not made read only, typing works again, and jZed says so: nothing that you typed is left where it would never be written. When you switch it off, editing simply works again.

If the same project is open in a second tab, that tab follows when you come back to it, or when it next tries to save. A file with text that was typed there and not saved yet keeps that text on the screen, and still takes typing, but nothing of it is written: the tab says that the file could not be saved, and why. Switch read only off to save it.

Renaming a Project
------------------
By default Zed will use a project's path, or part thereof as a project name. The project name appears in the editor's title bar as well as in the recent projects list. To rename a project, you can do so from within the editor using the `Project:Rename` command.

Deleting a Project
------------------
In the project picker you can remove a recently opened project or a browser project. Select it with the arrow keys (or point at it) and press `Command-Backspace` or `Command-Delete` on a Mac, or `Ctrl-Delete` or `Ctrl-Backspace` on any system. Or click the "×" at the right of its row. `Delete` and `Backspace` alone only edit what you typed to filter the list.

Scratch and a folder on your disk leave the list at once, and their files are not touched. A browser project has its files nowhere else, so removing it deletes them: jZed asks first. It also asks before it forgets a shared session.
