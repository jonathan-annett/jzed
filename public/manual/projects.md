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

What it does not do:

* **No signing in.** jZed does not sign in to GitHub. Without a token, a private repository looks like one that does not exist.
* **No saving back.** Nothing that you change is sent to GitHub. There is no commit, no push, and no update from GitHub either: to get newer files, open the repository again, which makes a new project.
* **Links and submodules are left out.** A symbolic link and a submodule (another repository inside this one) are not fetched. jZed lists them when the repository is opened.
* **Large files kept with Git LFS** stay the small pointer files that the repository itself holds. Their real content is not fetched.
* **Limits:** at most 5,000 files and 200 MB. A repository with more is not opened, and neither is one so large that GitHub does not list all of its files in one answer.
* **GitHub's own limit:** for people who are not signed in, GitHub answers 60 requests an hour, counted for the network address, which you may share with others. Opening a repository takes two of them; the files themselves come from another address of GitHub and are not counted in it. When the limit is reached, jZed says when it can be tried again.

A fetch that fails or that you cancel leaves nothing behind.

### A private repository

A private repository needs a token: a long text that GitHub makes for you, and that stands for your right to read the repository. In the dialog, tick "It is private (needs a token)" and paste the token into the field that appears.

**Making the token at GitHub.** Go to Settings, Developer settings, Personal access tokens, Fine-grained tokens, and choose "Generate new token".

1. Give it an expiry of a day to 30 days. A token that is not needed for long should not live long.
2. Under "Repository access" choose "Only select repositories", and select the one repository.
3. Under "Repository permissions" set "Contents" to "Read-only". That is enough for opening. ("Read and write" will be needed for saving back, which jZed does not do yet.) GitHub adds "Metadata: Read-only" by itself.
4. If the repository belongs to an organisation, the organisation may have to approve the token first.
5. Copy the token when GitHub shows it. It begins with `github_pat_`.

jZed takes fine-grained tokens only. A classic token (it begins with `ghp_`) is refused before anything is sent, because it reaches every repository that you can reach.

**Where jZed keeps the token, and for how long.** In the memory of the tab, and nowhere else. It is not written to the browser's storage, not to the project, not into an address, and it is never shown. It is gone when you close the tab or load the page again. Opening the fetched project from the project picker loads the page, so the token is gone then, too. Another tab does not have it.

**Where the token is sent.** To `https://api.github.com`, and to no other address. With a token, jZed asks that one address for everything: first for the repository itself, then for the commit, the list of files, and each file. Every file is checked against the size and the content id of the list, as for a public repository.

**When it is used.** Only when you tick "It is private (needs a token)". A repository that you open without the tick is asked for without the token, even while one is held.

**Giving and forgetting it at other times.** `GitHub:Set Token` asks for a token and holds it, in place of one held before. `GitHub:Forget Token` forgets it. So does the button "Forget token" in the dialog. If GitHub answers that the token is wrong, expired or revoked, jZed forgets it by itself and says so.

**Revoking it.** Forgetting only makes jZed forget. The token stays valid at GitHub until it expires or you revoke it there: Settings, Developer settings, Personal access tokens, Fine-grained tokens.

What else to know:

* The project is a browser project like any other: its files are in this browser, and `Project:Download As Zip` and `Project:Convert To Local Folder` take them out. Its sign and the project picker say that it came from a private repository. Nothing of the token is kept with it.
* **GitHub's limit with a token** is 5,000 requests an hour, counted for your account. Every file is one request, so a large repository uses a large part of it.
* If GitHub does not show the repository to the token, jZed says what it may be: the token is not for this repository, it lacks "Contents: Read-only", an organisation has not approved it, or the organisation wants it authorised for single sign-on.

Renaming a Project
------------------
By default Zed will use a project's path, or part thereof as a project name. The project name appears in the editor's title bar as well as in the recent projects list. To rename a project, you can do so from within the editor using the `Project:Rename` command.

Deleting a Project
------------------
If you like you can manually delete projects from the list of recent projects simply by having the project highlighted and pressing the `Delete` key. On a keyboard without one, such as a Mac laptop's, press `Command-Backspace` (or `Ctrl-Backspace`).
