/**
 * A browser project that is read only: the switch in its sign, what stops while
 * it is on, and what goes on working.
 *
 * No test here asks GitHub, or any other site, for anything. The two hosts that
 * the editor fetches a repository from are played by the test, as in
 * github_repository.spec.ts: a request that the test did not expect is stopped
 * and fails the test. What the record keeps and what the file system refuses,
 * call by call, is in unit/read_only_project.test.ts.
 */
import { readFileSync } from "node:fs";
import type { BrowserContext, Locator, Page, Route } from "@playwright/test";
import { openZip } from "../app/js/zip/read.ts";
import { API, bytesOf, COMMIT, encodePath, OWNER, RAW, REPO, SITE as REPOSITORY, treeOf, type RepoEntry } from "../unit/support/github_repo.ts";
import { runInSandbox, SETTLE } from "./extension";
import { activeSession, expect, gotoFile, openPicker, openProject, pickerEntry, runCommand, test as base, waitForProject, waitForSave, type Problems } from "./fixtures";
import { openSite, startServing } from "./serve_editor";
import { dialog, drop, edit, fromPicker, indicator, notices, press, projectId, SITE, upload, withoutFilePicker } from "./zip_files";

const SENTENCE = "This project is read only. Switch it off in the project's sign to change files.";
const TOGGLE = "Project:Toggle Read Only";
const CORS = { "access-control-allow-origin": "*" };

/** GitHub's two hosts, played: only what `serve` was given is answered */
class Github {
    private readonly answers = new Map<string, { body: string | Buffer; contentType: string }>();
    readonly asked: string[] = [];
    readonly unexpected: string[] = [];

    serve(entries: readonly RepoEntry[]) {
        this.answers.set(`${API}/repos/${OWNER}/${REPO}/commits/HEAD`, { body: COMMIT, contentType: "application/vnd.github.sha; charset=utf-8" });
        this.answers.set(`${API}/repos/${OWNER}/${REPO}/git/trees/${COMMIT}?recursive=1`, { body: JSON.stringify(treeOf(entries)), contentType: "application/json; charset=utf-8" });
        for (const { path, data } of entries) {
            this.answers.set(`${RAW}/${OWNER}/${REPO}/${COMMIT}/${encodePath(path)}`, { body: Buffer.from(bytesOf(data)), contentType: "text/plain; charset=utf-8" });
        }
    }

    async handle(route: Route) {
        const request = route.request();
        this.asked.push(request.url());
        const answer = request.method() === "GET" ? this.answers.get(request.url()) : undefined;
        if (!answer) {
            this.unexpected.push(`${request.method()} ${request.url()}`);
            return route.abort();
        }
        return route.fulfill({ status: 200, body: answer.body, contentType: answer.contentType, headers: CORS });
    }
}

const test = base.extend<{ github: Github }>({
    // After `problems`, whose own stand-in for other hosts then never sees these two
    github: [async ({ context, problems }: { context: BrowserContext; problems: Problems }, use: (github: Github) => Promise<void>) => {
        void problems;
        const github = new Github();
        for (const host of [API, RAW]) {
            await context.route(host + "/**", (route) => github.handle(route));
        }
        await use(github);
        expect(github.unexpected, "requests to GitHub that the test did not expect").toEqual([]);
    }, { auto: true }]
});

const heading = (page: Page) => dialog(page).locator("h2");
const field = (page: Page) => dialog(page).getByLabel("Repository");
const openReadOnly = (page: Page) => dialog(page).getByLabel("Open read only");
const isPrivate = (page: Page) => dialog(page).getByLabel("It is private (needs a token)");
/** The box in the sign's dialog */
const readOnlyBox = (page: Page) => dialog(page).getByLabel("Read only", { exact: true });
const tree = (page: Page) => page.locator("#file-tree");
const node = (page: Page, title: string) => tree(page).locator("a.dynatree-title", { hasText: new RegExp("^" + title + "$") });
const menu = (page: Page) => page.getByRole("menu");
const item = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true });

/** On the project that opens: reads the notice, and acknowledges it */
async function acknowledge(page: Page, kind: "browser" | "zip" = "browser") {
    await expect(page).toHaveURL(/url=browser%3A[0-9a-f-]{36}&title=/);
    await expect(heading(page)).toHaveText(`Where the files of this ${kind} project are`);
    await press(page, "I understand");
    await expect(dialog(page)).toHaveCount(0);
    await waitForProject(page);
}

/** From the picker, with the boxes as jZed sets them unless `change` does something to the dialog first */
async function openRepository(page: Page, github: Github, change: () => Promise<void> = async () => {}) {
    github.serve(REPOSITORY);
    await openPicker(page);
    await pickerEntry(page, "GitHub Repository").click();
    await expect(field(page)).toBeFocused();
    await field(page).fill(`${OWNER}/${REPO}`);
    await change();
    await press(page, "Open");
    await acknowledge(page);
}

async function openZipProject(page: Page) {
    await withoutFilePicker(page);
    await openPicker(page);
    await fromPicker(page, upload(SITE));
    await acknowledge(page, "zip");
}

/** Sets the box in the sign's dialog, and waits until the sign says the same */
async function switchInSign(page: Page, on: boolean) {
    await indicator(page).click();
    await expect(readOnlyBox(page)).toBeChecked({ checked: !on });
    await readOnlyBox(page).setChecked(on);
    await expect(readOnlyBox(page)).toBeEnabled();
    await expect(readOnlyBox(page)).toBeChecked({ checked: on });
    await press(page, "Close");
    await expect(dialog(page)).toHaveCount(0);
    on ? await expect(indicator(page)).toContainText("read only") : await expect(indicator(page)).not.toContainText("read only");
}

/** A file of the project as it is in the browser's private storage, or null if there is none */
const stored = (page: Page, path: string) => page.evaluate(async ([id, path]) => {
    let folder = await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle("zip-projects")).getDirectoryHandle(id!)).getDirectoryHandle("files");
    const parts = path!.split("/").filter(Boolean);
    const name = parts.pop()!;
    try {
        for (const part of parts) {
            folder = await folder.getDirectoryHandle(part);
        }
        return await (await (await folder.getFileHandle(name)).getFile()).text();
    } catch (error) {
        if ((error as Error).name === "NotFoundError") {
            return null;
        }
        throw error;
    }
}, [projectId(page), path]);

const record = (page: Page) => page.evaluate(async (id) => {
    const store = await (await navigator.storage.getDirectory()).getDirectoryHandle("zip-projects");
    return JSON.parse(await (await (await (await store.getDirectoryHandle(id)).getFileHandle("project.json")).getFile()).text()) as Record<string, unknown>;
}, projectId(page));

/** How a call of the project's file system ends: "done", or what it rejects with */
const fsCall = (page: Page, method: string, ...args: unknown[]) => page.evaluate(([method, args]) => {
    const fs = window.zed!.getService("fs");
    return (fs[method as string](...args as unknown[]) as Promise<unknown>).then(() => "done",
        (error: { name?: string; code?: string; message?: string }) => `${error.name}/${error.code}: ${error.message}`);
}, [method, args] as const);
const REFUSED = `FsError/read-only: ${SENTENCE}`;

/** Every editor on the screen: whether it takes typing, and what its label says */
const editors = (page: Page): Promise<{ file: string; readOnly: boolean; label: string }[]> =>
    page.evaluate(() => window.zed!.getService("editor").getEditors().map((edit: any) =>
        ({ file: edit.getSession().filename, readOnly: edit.getReadOnly(), label: edit.pathBarEl.find(".path").text() })));

/** Types into the editor that has the keyboard */
async function type(page: Page, text: string) {
    await page.evaluate(() => window.zed!.getService("editor").getActiveEditor().focus());
    await page.keyboard.type(text);
}

const value = (page: Page) => activeSession(page).then((session) => session.value);

async function showTree(page: Page) {
    await runCommand(page, "Navigate:File Tree");
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest("#file-tree"))).toBe(true);
}

async function rightClick(page: Page, target: Locator) {
    await target.click({ button: "right" });
    await expect(menu(page)).toBeVisible();
}

test("a public repository is opened read only unless the box is unticked: no typing, no writing entries in the tree, no write through the file system", async ({ page, github }) => {
    await openRepository(page, github, async () => {
        await expect(isPrivate(page)).not.toBeChecked();
        await expect(openReadOnly(page)).toBeChecked();
        await expect(dialog(page)).toContainText("A read-only project is for reading, searching and checking: nothing in it can be changed.");
    });
    await expect(indicator(page)).toHaveText("Browser project: read only");
    expect(await record(page)).toMatchObject({ readOnly: true, name: REPO, source: { kind: "github" } });

    // The file can be read, and is highlighted as what it is
    await gotoFile(page, "/src/main.js");
    expect(await activeSession(page)).toMatchObject({ value: "console.log('hello');\n", mode: "javascript" });
    expect(await editors(page)).toEqual([{ file: "/src/main.js", readOnly: true, label: "/src/main.js [Read Only]" }]);

    // Typing, a line break, deleting, a paste and an undo change nothing
    await type(page, "typed");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Delete");
    await page.keyboard.press("Control+v");
    await page.keyboard.press("Control+z");
    expect(await activeSession(page)).toMatchObject({ value: "console.log('hello');\n", dirty: false });

    // A command that changes text, from the command box: it does nothing, and says why
    await runCommand(page, "Edit:Remove Line");
    await expect(notices(page)).toContainText(`The command “Edit:Remove Line” did not work. It reported: “${SENTENCE}”`);
    expect(await value(page)).toBe("console.log('hello');\n");

    // What only reads works: finding text
    expect(await page.evaluate(() => window.zed!.getService("editor").getActiveEditor().find("hello") !== undefined)).toBe(true);

    // The tree's menu shows what writes as not available, with the sentence
    await showTree(page);
    await rightClick(page, node(page, "README\\.md"));
    for (const name of ["Rename…", "Delete…"]) {
        await expect(item(page, name)).toHaveAttribute("aria-disabled", "true");
        await expect(item(page, name)).toHaveAccessibleDescription(SENTENCE);
    }
    for (const name of ["Open", "Copy Path"]) {
        await expect(item(page, name)).not.toHaveAttribute("aria-disabled", "true");
    }
    await page.keyboard.press("Escape");
    await rightClick(page, node(page, "src"));
    for (const name of ["New File Here…", "Delete…"]) {
        await expect(item(page, name)).toHaveAttribute("aria-disabled", "true");
        await expect(item(page, name)).toHaveAccessibleDescription(SENTENCE);
    }
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");

    // Whoever asks the file system itself is refused, with the sentence, and nothing is written
    expect(await fsCall(page, "writeFile", "/src/main.js", "changed")).toBe(REFUSED);
    expect(await fsCall(page, "writeFile", "/new.txt", "new")).toBe(REFUSED);
    expect(await fsCall(page, "writeChecked", "/src/main.js", "changed", "console.log('hello');\n")).toBe(REFUSED);
    expect(await fsCall(page, "deleteFile", "/README.md")).toBe(REFUSED);
    expect(await fsCall(page, "rename", "/README.md", "/OTHER.md")).toBe(REFUSED);
    expect(await fsCall(page, "readFile", "/README.md")).toBe("done");
    expect([await stored(page, "src/main.js"), await stored(page, "README.md"), await stored(page, "new.txt"), await stored(page, "OTHER.md")])
        .toEqual(["console.log('hello');\n", "# Example\n", null, null]);
    expect(await record(page)).toMatchObject({ revision: 0, changed: null });

    // The picker says it, too
    await page.goto("/editor.html");
    await expect(pickerEntry(page, REPO)).toContainText("; read only)");
});

test("switched off in the sign, typing and saving work at once; switched on again, they stop; and the setting is there after a reload", async ({ page, github }) => {
    await openRepository(page, github);
    await gotoFile(page, "/README.md");
    const address = page.url();
    await type(page, "no ");
    expect(await value(page)).toBe("# Example\n");

    // The dialog says what the box does
    await indicator(page).click();
    await expect(dialog(page)).toContainText("While this is ticked, nothing in the project can be changed");
    await expect(dialog(page).getByRole("button")).toHaveText(["Download as Zip…", "Convert to Local Folder…", "Remove this project…", "Close"]);
    await press(page, "Close");

    await switchInSign(page, false);
    await expect(indicator(page)).toHaveText("Browser project");
    expect(page.url()).toBe(address);
    expect(await editors(page)).toEqual([{ file: "/README.md", readOnly: false, label: "/README.md" }]);
    await type(page, "yes ");
    expect(await value(page)).toBe("yes # Example\n");
    await waitForSave(page);
    expect(await stored(page, "README.md")).toBe("yes # Example\n");
    expect(await fsCall(page, "writeFile", "/new.txt", "new")).toBe("done");
    expect(await stored(page, "new.txt")).toBe("new");
    expect(await record(page)).not.toHaveProperty("readOnly");

    await switchInSign(page, true);
    expect(page.url()).toBe(address);
    expect(await editors(page)).toEqual([{ file: "/README.md", readOnly: true, label: "/README.md [Read Only]" }]);
    await type(page, "again ");
    // What was typed before can not be taken back either: that would be a change
    await page.keyboard.press("Control+z");
    expect(await activeSession(page)).toMatchObject({ value: "yes # Example\n", dirty: false });
    expect(await fsCall(page, "writeFile", "/new.txt", "more")).toBe(REFUSED);
    expect(await stored(page, "new.txt")).toBe("new");
    // A file that is opened only now takes no typing either
    await gotoFile(page, "/src/main.js");
    await type(page, "typed");
    expect(await value(page)).toBe("console.log('hello');\n");

    // The editor's own notes are not files of the project: which file is open is still written down
    await expect.poll(() => page.evaluate(() => window.zed!.getService("fs").readFile("/.zedstate") as Promise<string>)).toContain('"session.current":["/src/main.js"]');
    await page.reload();
    await waitForProject(page);
    await expect(indicator(page)).toHaveText("Browser project: read only");
    expect(await record(page)).toMatchObject({ readOnly: true });
    // The file that was open is open again
    await expect.poll(() => activeSession(page).then((session) => session.filename)).toBe("/src/main.js");
    await type(page, "typed");
    expect(await value(page)).toBe("console.log('hello');\n");
    expect((await editors(page))[0]).toMatchObject({ readOnly: true });
    expect(await fsCall(page, "deleteFile", "/README.md")).toBe(REFUSED);
    expect(await stored(page, "README.md")).toBe("yes # Example\n");
});

test("with the box unticked a public repository can be changed from the start", async ({ page, github }) => {
    await openRepository(page, github, async () => {
        await openReadOnly(page).uncheck();
    });
    await expect(indicator(page)).toHaveText("Browser project");
    expect(await record(page)).not.toHaveProperty("readOnly");
    await edit(page, "/README.md", "changed\n");
    expect(await stored(page, "README.md")).toBe("changed\n");
});

test("the dialog for a repository: the box is ticked for a public one and not for a private one, and stays as the user sets it", async ({ page, github }) => {
    await openPicker(page);
    await pickerEntry(page, "GitHub Repository").click();
    await expect(field(page)).toBeFocused();
    await expect(openReadOnly(page)).toBeChecked();
    // A private repository is for work
    await isPrivate(page).check();
    await expect(openReadOnly(page)).not.toBeChecked();
    await isPrivate(page).uncheck();
    await expect(openReadOnly(page)).toBeChecked();
    // What the user sets by hand stays, whichever way the other box goes
    await isPrivate(page).check();
    await openReadOnly(page).check();
    await isPrivate(page).uncheck();
    await expect(openReadOnly(page)).toBeChecked();
    await openReadOnly(page).uncheck();
    await isPrivate(page).check();
    await expect(openReadOnly(page)).not.toBeChecked();
    await isPrivate(page).uncheck();
    await expect(openReadOnly(page)).not.toBeChecked();
    await press(page, "Cancel");
    await expect(dialog(page)).toHaveCount(0);

    // Asked again, the boxes are as at first
    await pickerEntry(page, "GitHub Repository").click();
    await expect(field(page)).toBeFocused();
    await expect(isPrivate(page)).not.toBeChecked();
    await expect(openReadOnly(page)).toBeChecked();
    await press(page, "Cancel");
    // Nothing was asked of GitHub for any of this
    expect(github.asked).toEqual([]);
});

test("a zip project can be changed at first, and is made read only by the command: what is not saved yet is saved first", async ({ page }) => {
    await openZipProject(page);
    await expect(indicator(page)).toHaveText("Zip project: not changed");
    expect(await record(page)).not.toHaveProperty("readOnly");
    await indicator(page).click();
    await expect(readOnlyBox(page)).not.toBeChecked();
    await press(page, "Close");

    // Typed, and not saved yet when the command runs
    await gotoFile(page, "/notes.txt");
    await type(page, "typed last ");
    expect(await activeSession(page)).toMatchObject({ value: "typed last one\n", dirty: true });
    await runCommand(page, TOGGLE);
    await expect(indicator(page)).toHaveText("Zip project: changed, read only");
    await expect(notices(page)).toContainText("This project is read only now.");
    expect(await activeSession(page)).toMatchObject({ value: "typed last one\n", dirty: false });
    expect(await stored(page, "notes.txt")).toBe("typed last one\n");
    expect(await record(page)).toMatchObject({ readOnly: true, revision: expect.any(Number) });

    await type(page, "more ");
    expect(await value(page)).toBe("typed last one\n");
    expect(await fsCall(page, "writeFile", "/notes.txt", "x")).toBe(REFUSED);

    // The command switches it off again
    await runCommand(page, TOGGLE);
    await expect(indicator(page)).toHaveText("Zip project: changed");
    await expect(notices(page)).toContainText("This project can be changed again.");
    await type(page, "more ");
    await waitForSave(page);
    expect(await stored(page, "notes.txt")).toBe("typed last more one\n");
});

test("a new browser project is not read only, and the command is only for browser projects", async ({ page }) => {
    await openPicker(page);
    await pickerEntry(page, "Browser Project").click();
    await expect(dialog(page).getByLabel("Name")).toBeFocused();
    // Nothing to tick before it is made
    await expect(dialog(page).getByRole("checkbox")).toHaveCount(0);
    await page.keyboard.type("Notes");
    await page.keyboard.press("Enter");
    await acknowledge(page);
    await expect(indicator(page)).toHaveText("Browser project");
    expect(await record(page)).not.toHaveProperty("readOnly");
    const offered = () => page.evaluate((name) => {
        const command = window.zed!.getService("command");
        return [command.isVisible(window.zed!.getService("editor").getActiveEditor().getSession(), command.lookup(name)), command.isUserOnly(name)];
    }, TOGGLE);
    expect(await offered()).toEqual([true, true]);
    await switchInSign(page, true);
    await expect(indicator(page)).toHaveText("Browser project: read only");

    // In another kind of project it is in no list, and a key that runs it is told so
    await openProject(page, "scratch:");
    expect(await offered()).toEqual([false, true]);
    await page.evaluate((name) => {
        const edit = window.zed!.getService("editor").getActiveEditor();
        return window.zed!.getService("command").exec(name, edit, edit.getSession());
    }, TOGGLE);
    await expect(notices(page)).toContainText("Only a browser project can be made read only, and this is not one.");
    await gotoFile(page, "/a.txt");
    await type(page, "typed");
    expect(await value(page)).toBe("typed");
});

test("while it is read only: Download as Zip gives the files, and the project is served", async ({ page }) => {
    await page.addInitScript(() => {
        delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
    });
    await openZipProject(page);
    await edit(page, "/js/a.js", "document.title += ' and edited';");
    await switchInSign(page, true);

    await indicator(page).click();
    await press(page, "Save Zip…");
    await expect(heading(page)).not.toHaveText("Where the files of this zip project are");
    const [file] = await Promise.all([page.waitForEvent("download"), press(page, "Download")]);
    const files = await openZip(new Blob([new Uint8Array(readFileSync(await file.path()))]));
    expect(files.map(({ path }) => path)).toEqual(["index.html", "js/a.js", "notes.txt"]);
    expect(new TextDecoder().decode(await files[1]!.read())).toBe("document.title += ' and edited';");
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect(indicator(page)).toContainText("read only");

    // Serving reads only
    const site = await openSite(await startServing(page));
    await expect(site).toHaveTitle("From a zip and edited");
    expect(await stored(page, "js/a.js")).toBe("document.title += ' and edited';");
});

test("while it is read only: an extension changes neither a document nor a file, and dropped files are not added", async ({ page, problems }) => {
    await openZipProject(page);
    await gotoFile(page, "/notes.txt");
    await switchInSign(page, true);
    const tried = await runInSandbox(page, `
        var session = require("zed/session");
        var fs = require("zed/fs");
        ${SETTLE}
        return Promise.all([
            settle(session.setText(info.path, "replaced")),
            settle(session.insert(info.path, { row: 0, column: 0 }, "inserted")),
            settle(session.append(info.path, "appended")),
            settle(session.removeLines(info.path, 0, 0)),
            settle(session.callCommand(info.path, "Edit:Remove Line")),
            settle(fs.writeFile("/made.txt", "made")),
            settle(fs.writeFile("/notes.txt", "replaced")),
            settle(session.getText(info.path)),
            settle(fs.readFile("/notes.txt"))
        ]);`);
    expect(tried.slice(0, 7)).toEqual(Array(7).fill(expect.stringContaining(SENTENCE)));
    expect(tried.slice(0, 7).every((answer: string) => answer.startsWith("refused: "))).toBe(true);
    expect(tried.slice(7)).toEqual(["allowed", "allowed"]);
    expect(await activeSession(page)).toMatchObject({ value: "one\n", dirty: false });
    expect([await stored(page, "notes.txt"), await stored(page, "made.txt")]).toEqual(["one\n", null]);
    // What the editor writes on the console about calls that it refused
    problems.errors.splice(0);

    // Dropped files: said before anything is asked
    await drop(page, [{ name: "dropped.txt", mimeType: "text/plain", buffer: Buffer.from("dropped") }]);
    await expect(page.locator("#dialog")).toContainText("Nothing was added. " + SENTENCE);
    await page.locator("#dialog").getByText("OK").click();
    await expect(page.locator("#dialog")).toHaveCount(0);
    expect(await stored(page, "dropped.txt")).toBeNull();
    expect(await record(page)).toMatchObject({ revision: 0 });
});

test("made read only by another tab while text is not saved: the save is refused and said, the text stays, and it is saved when the switch is off", async ({ page, problems }) => {
    await openZipProject(page);
    await gotoFile(page, "/index.html");
    await gotoFile(page, "/notes.txt");
    // What the store of another tab writes: the same record, with the field
    await page.evaluate(async (id) => {
        const project = await (await (await navigator.storage.getDirectory()).getDirectoryHandle("zip-projects")).getDirectoryHandle(id);
        const file = await project.getFileHandle("project.json");
        const stream = await file.createWritable();
        await stream.write(JSON.stringify({ ...JSON.parse(await (await file.getFile()).text()), readOnly: true }));
        await stream.close();
    }, projectId(page));
    await type(page, "typed here ");
    await expect(notices(page)).toContainText(`Could not save /notes.txt (FsError: ${SENTENCE}). The changes are still in the editor, not in the file.`);
    // This tab has heard of it now
    await expect(indicator(page)).toHaveText("Zip project: not changed, read only");
    expect(await activeSession(page)).toMatchObject({ value: "typed here one\n", dirty: true });
    expect(await page.evaluate(() => {
        const sessions = window.zed!.getService("session_manager");
        return sessions.hasUnsavedChanges(sessions.getSession("/notes.txt"));
    })).toBe(true);
    expect(await stored(page, "notes.txt")).toBe("one\n");
    // A file that was open already, and has nothing unsaved, takes no typing from now on; the one with unsaved text still does
    expect(await page.evaluate(() => ["/index.html", "/notes.txt"].map((path) => !!window.zed!.getService("session_manager").getSession(path).readOnly))).toEqual([true, false]);
    // A file that is opened now takes no typing
    await gotoFile(page, "/js/a.js");
    await type(page, "typed");
    expect(await value(page)).toBe("document.title += '!';");

    // Each try to save it was refused and written on the console, and nothing else was
    const logged = problems.errors.splice(0);
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.filter((message) => !message.startsWith(`Failed to save /notes.txt FsError: ${SENTENCE}`))).toEqual([]);

    await switchInSign(page, false);
    await gotoFile(page, "/notes.txt");
    await type(page, "and ");
    await waitForSave(page);
    expect(await stored(page, "notes.txt")).toBe("typed here and one\n");
});

test("a second split takes no typing either, and both do again when it is switched off", async ({ page }) => {
    await openZipProject(page);
    await gotoFile(page, "/notes.txt");
    await runCommand(page, "Split:Vertical Two");
    // The command box closes first and runs the command a moment later (`onSelect` in ui.js): wait for the split itself
    await expect.poll(() => editors(page).then((all) => all.length)).toBe(2);
    await page.evaluate(() => {
        const editor = window.zed!.getService("editor");
        editor.setActiveEditor(editor.getEditors()[1]);
    });
    await gotoFile(page, "/js/a.js");
    expect((await editors(page)).map(({ file, readOnly }) => [file, readOnly])).toEqual([["/notes.txt", false], ["/js/a.js", false]]);
    await switchInSign(page, true);
    expect((await editors(page)).map(({ file, readOnly }) => [file, readOnly])).toEqual([["/notes.txt", true], ["/js/a.js", true]]);
    for (const at of [0, 1]) {
        await page.evaluate((at) => {
            const editor = window.zed!.getService("editor");
            editor.setActiveEditor(editor.getEditors()[at]);
        }, at);
        await type(page, "typed");
    }
    expect(await page.evaluate(() => window.zed!.getService("editor").getEditors().map((edit: any) => edit.getSession().getValue())))
        .toEqual(["one\n", "document.title += '!';"]);
    await switchInSign(page, false);
    expect((await editors(page)).map(({ readOnly }) => readOnly)).toEqual([false, false]);
    await type(page, "typed ");
    await waitForSave(page);
    expect(await stored(page, "js/a.js")).toBe("typed document.title += '!';");
});
