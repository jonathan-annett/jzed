/**
 * No edit, file or setting may be lost: saves that overlap with edits or fail,
 * reads that fail, changes made behind the editor's back, and file operations.
 */
import type { Page } from "@playwright/test";
import { test, expect, openProject, waitForProject, gotoFile, activeSession, runCommand, waitForSave } from "./fixtures";
import { installFsControl, releaseWrites, diskRead, diskWrite } from "./fs_control";

async function start(page: Page) {
    await openProject(page, "scratch:");
    await installFsControl(page);
}

/** Starts a save of the active document without waiting for it */
function save(page: Page) {
    return page.evaluate(() => {
        const zed = window.zed!;
        zed.getService("session_manager").saveSession(zed.getService("editor").getActiveSession());
    });
}

const heldWrites = (page: Page) => page.evaluate(() => window.fsControl.held.length);
const dirty = (page: Page) => activeSession(page).then((s) => s.dirty);
const value = (page: Page) => activeSession(page).then((s) => s.value);
const dialog = (page: Page) => page.locator("#dialog");
const notices = (page: Page) => page.locator("#data-notices");
/** Turns auto-save off, so that only what a test asks for is written */
const noAutoSave = (page: Page) =>
    page.evaluate(() => (window.zed!.getService("config").getPreferences().saveTimeout = 0));
const answer = (page: Page, button: "OK" | "Cancel") => dialog(page).getByRole("button", { name: button }).click();

/** Asks for a file that is not going to open */
async function tryOpen(page: Page, path: string) {
    await page.keyboard.press("Control+e");
    await page.locator("#gotoinput").pressSequentially(path);
    await expect(page.locator("#gotohint")).toContainText("Return");
    await page.keyboard.press("Enter");
    await expect(page.locator("#gotoinput")).toHaveCount(0);
}

/** A file that is stored, open in the editor and saved */
async function openSaved(page: Page, path: string, content: string) {
    await gotoFile(page, path);
    await page.keyboard.type(content);
    await save(page);
    await waitForSave(page);
}

test("an edit made during a save is written", async ({ page }) => {
    await start(page);
    await gotoFile(page, "/a.txt");
    await page.keyboard.type("first");
    await page.evaluate(() => (window.fsControl.holdWrites = true));
    await save(page);
    await expect.poll(() => heldWrites(page)).toBe(1);
    await page.keyboard.type(" second");
    await releaseWrites(page);
    // Long enough for auto-save
    await page.waitForTimeout(3000);
    expect(await diskRead(page, "/a.txt")).toBe("first second");
    expect(await dirty(page)).toBe(false);
});

test("saves of one file run one at a time, and the last edit wins", async ({ page }) => {
    await start(page);
    await gotoFile(page, "/a.txt");
    await page.keyboard.type("one");
    await page.evaluate(() => (window.fsControl.holdWrites = true));
    await save(page);
    await expect.poll(() => heldWrites(page)).toBe(1);
    await page.keyboard.type(" two");
    await save(page);
    await page.waitForTimeout(500);
    // The second save must not start while the first is running
    expect(await heldWrites(page)).toBe(1);
    expect(await dirty(page)).toBe(true);
    await releaseWrites(page, "last-first");
    await expect.poll(() => diskRead(page, "/a.txt")).toBe("one two");
    await expect.poll(() => dirty(page)).toBe(false);
});

test("a failed save keeps the file dirty and says so, also for a file not on screen", async ({ page, problems }) => {
    await start(page);
    await openSaved(page, "/a.txt", "saved");
    await page.evaluate(() => (window.fsControl.failWrites = "disk on fire"));
    await page.keyboard.type(" unsaved");
    // Switching away saves
    await gotoFile(page, "/b.txt");
    await expect(notices(page)).toContainText("Could not save /a.txt");
    await expect(notices(page)).toContainText("disk on fire");
    expect(await diskRead(page, "/a.txt")).toBe("saved");

    await page.evaluate(() => (window.fsControl.failWrites = undefined));
    await gotoFile(page, "/a.txt");
    expect(await dirty(page)).toBe(true);
    await runCommand(page, "File:Save");
    await expect.poll(() => diskRead(page, "/a.txt")).toBe("saved unsaved");
    await expect.poll(() => dirty(page)).toBe(false);
    await expect(notices(page)).not.toContainText("Could not save");
    problems.errors.length = 0;
});

test("a file that cannot be read is not opened as a new, empty one", async ({ page, problems }) => {
    await start(page);
    await diskWrite(page, "/keep.txt", "precious");
    await page.evaluate(() => (window.fsControl.failReads["/keep.txt"] = 500));
    await tryOpen(page, "/keep.txt");
    await expect(dialog(page)).toContainText("Could not open /keep.txt");
    await answer(page, "OK");
    expect((await activeSession(page)).filename).not.toBe("/keep.txt");
    await page.keyboard.type("x");
    await page.waitForTimeout(3000);
    expect(await diskRead(page, "/keep.txt")).toBe("precious");

    await page.evaluate(() => delete window.fsControl.failReads["/keep.txt"]);
    await gotoFile(page, "/keep.txt");
    await expect.poll(() => value(page)).toBe("precious");
    problems.errors.length = 0;
});

test("a file that is not text is not opened", async ({ page, problems }) => {
    await start(page);
    await diskWrite(page, "/image.bin", "\xff\xfe\x00\x81", true);
    await tryOpen(page, "/image.bin");
    await expect(dialog(page)).toContainText("Could not open /image.bin");
    await answer(page, "OK");
    await page.keyboard.type("x");
    await page.waitForTimeout(3000);
    expect(
        await page.evaluate(() => window.fsControl.real.readFile("/image.bin", true))
    ).toBe("\xff\xfe\x00\x81");
    problems.errors.length = 0;
});

test("an unreadable file at start keeps its saved state and is left alone", async ({ page, problems }) => {
    await start(page);
    await openSaved(page, "/a.txt", "content");
    await expect.poll(() => diskRead(page, "/.zedstate")).toContain("/a.txt");
    await diskWrite(page, "/a.txt", "\xff\x81", true);
    await page.reload();
    await waitForProject(page).catch(() => {});
    await expect(dialog(page)).toContainText("Could not open /a.txt");
    await answer(page, "OK");
    await installFsControl(page);
    // The state is written again every few seconds
    await page.waitForTimeout(6000);
    expect(JSON.parse((await diskRead(page, "/.zedstate"))!)["session.open"]).toHaveProperty(["/a.txt"]);
    problems.errors.length = 0;
});

test("an unreadable state file is not overwritten", async ({ page, problems }) => {
    await start(page);
    await diskWrite(page, "/.zedstate", "\xff\x81", true);
    await page.reload();
    await waitForProject(page);
    await gotoFile(page, "/a.txt");
    await page.waitForTimeout(6000);
    await installFsControl(page);
    expect(await page.evaluate(() => window.fsControl.real.readFile("/.zedstate", true))).toBe("\xff\x81");
    problems.errors.length = 0;
});

test("a change on disk does not replace unsaved edits", async ({ page, problems }) => {
    await start(page);
    await openSaved(page, "/a.txt", "base");
    await noAutoSave(page);
    await page.keyboard.type(" mine");
    await diskWrite(page, "/a.txt", "theirs");
    await expect(dialog(page)).toContainText("changed on disk", { timeout: 10_000 });
    expect(await value(page)).toBe("base mine");
    // Nothing is written while the question is open
    await save(page);
    // Return is for the editor: it must not answer this question
    await page.keyboard.press("Enter");
    await page.waitForTimeout(1000);
    await expect(dialog(page)).toBeVisible();
    expect(await diskRead(page, "/a.txt")).toBe("theirs");
    // Keep mine: the other version goes to a backup
    await answer(page, "Cancel");
    await expect.poll(() => diskRead(page, "/a.txt")).toBe("base mine");
    expect(await diskRead(page, "/a.txt.bak")).toBe("theirs");
    await expect.poll(() => dirty(page)).toBe(false);
    problems.errors.length = 0;
});

test("with unsaved edits the other version can be taken instead", async ({ page, problems }) => {
    await start(page);
    await openSaved(page, "/a.txt", "base");
    await page.keyboard.type(" mine");
    await diskWrite(page, "/a.txt", "theirs");
    // Before auto-save: the save itself must not overwrite the other version
    await save(page);
    await expect(dialog(page)).toContainText("changed on disk", { timeout: 10_000 });
    expect(await diskRead(page, "/a.txt")).toBe("theirs");
    await answer(page, "OK");
    await expect.poll(() => value(page)).toBe("theirs");
    await expect.poll(() => dirty(page)).toBe(false);
    problems.errors.length = 0;
});

test("a change on disk is loaded into a saved file", async ({ page }) => {
    await start(page);
    await openSaved(page, "/a.txt", "base");
    await diskWrite(page, "/a.txt", "theirs");
    await expect.poll(() => value(page), { timeout: 10_000 }).toBe("theirs");
    await expect(dialog(page)).toHaveCount(0);
});

test("File:Reload discards unsaved edits, as asked", async ({ page }) => {
    await start(page);
    await openSaved(page, "/a.txt", "base");
    await page.keyboard.type(" mine");
    // Not through the command palette: opening it saves first
    await page.evaluate(() => {
        const edit = window.zed!.getService("editor").getActiveEditor();
        window.zed!.getService("command").exec("File:Reload", edit, edit.getSession());
    });
    await expect.poll(() => value(page)).toBe("base");
    await page.waitForTimeout(3000);
    expect(await diskRead(page, "/a.txt")).toBe("base");
});

test("unsaved edits survive the file being deleted on disk", async ({ page, problems }) => {
    await start(page);
    await openSaved(page, "/a.txt", "base");
    await noAutoSave(page);
    await page.keyboard.type(" mine");
    await page.evaluate(() => window.fsControl.real.deleteFile("/a.txt"));
    await expect(notices(page)).toContainText("deleted", { timeout: 10_000 });
    expect(await activeSession(page)).toMatchObject({ filename: "/a.txt", value: "base mine" });
    await save(page);
    await expect.poll(() => diskRead(page, "/a.txt")).toBe("base mine");
    problems.errors.length = 0;
});

test("a new file is watched after its first save", async ({ page }) => {
    await start(page);
    await gotoFile(page, "/new.txt");
    // Long enough for the watcher to find that the file does not exist
    await page.waitForTimeout(2500);
    await page.keyboard.type("mine");
    await save(page);
    await waitForSave(page);
    await diskWrite(page, "/new.txt", "theirs");
    await expect.poll(() => value(page), { timeout: 10_000 }).toBe("theirs");
});

test("a deleted file does not come back", async ({ page }) => {
    await start(page);
    await openSaved(page, "/a.txt", "base");
    await page.keyboard.type(" more");
    await runCommand(page, "File:Delete");
    await answer(page, "OK");
    await page.waitForTimeout(5000);
    expect(await diskRead(page, "/a.txt")).toBe(null);
    expect((await activeSession(page)).filename).toBe("zed::start");
});

test("a file deleted during a save does not come back", async ({ page }) => {
    await start(page);
    await openSaved(page, "/a.txt", "base");
    await page.keyboard.type(" more");
    await page.evaluate(() => (window.fsControl.holdWrites = true));
    await save(page);
    await expect.poll(() => heldWrites(page)).toBe(1);
    await runCommand(page, "File:Delete");
    await answer(page, "OK");
    await page.waitForTimeout(500);
    await releaseWrites(page);
    await page.waitForTimeout(3000);
    expect(await diskRead(page, "/a.txt")).toBe(null);
});

/** Runs a file command and types the path it asks for */
async function fileCommand(page: Page, command: string, path: string) {
    await runCommand(page, command);
    await dialog(page).locator("input").fill(path);
    await answer(page, "OK");
}

test("rename takes unsaved edits along and leaves nothing behind", async ({ page }) => {
    await start(page);
    await openSaved(page, "/a.txt", "base");
    await page.keyboard.type(" more");
    await fileCommand(page, "File:Rename", "/renamed.txt");
    await expect.poll(() => activeSession(page).then((s) => s.filename)).toBe("/renamed.txt");
    await page.waitForTimeout(3000);
    expect(await diskRead(page, "/renamed.txt")).toBe("base more");
    expect(await diskRead(page, "/a.txt")).toBe(null);
    await page.keyboard.press("End");
    await page.keyboard.type("!");
    await waitForSave(page);
    expect(await value(page)).toContain("!");
    expect(await diskRead(page, "/a.txt")).toBe(null);
});

test("rename does not overwrite a target it cannot read", async ({ page, problems }) => {
    await start(page);
    await diskWrite(page, "/target.txt", "precious");
    await openSaved(page, "/a.txt", "base");
    await page.evaluate(() => (window.fsControl.failReads["/target.txt"] = 500));
    await fileCommand(page, "File:Rename", "/target.txt");
    await expect(dialog(page)).toContainText("Could not rename");
    await answer(page, "OK");
    expect(await diskRead(page, "/target.txt")).toBe("precious");
    expect(await diskRead(page, "/a.txt")).toBe("base");
    problems.errors.length = 0;
});

test("copy asks before it replaces a file", async ({ page }) => {
    await start(page);
    await diskWrite(page, "/target.txt", "precious");
    await openSaved(page, "/a.txt", "base");
    await fileCommand(page, "File:Copy", "/target.txt");
    await expect(dialog(page)).toContainText("replace");
    await answer(page, "Cancel");
    await page.waitForTimeout(500);
    expect(await diskRead(page, "/target.txt")).toBe("precious");
});

test("Delete Tree deletes the directory, not every path that starts like it", async ({ page }) => {
    await start(page);
    await diskWrite(page, "/dir/a.txt", "a");
    await diskWrite(page, "/directory.txt", "keep");
    await fileCommand(page, "File:Delete Tree", "/dir");
    await answer(page, "OK");
    await expect.poll(() => diskRead(page, "/dir/a.txt")).toBe(null);
    await page.waitForTimeout(500);
    expect(await diskRead(page, "/directory.txt")).toBe("keep");
});

test("going over the storage quota fails the save and keeps the edits", async ({ page, context, problems }) => {
    // The override has to be in place before the storage is first opened
    await page.goto("/editor.html");
    const cdp = await context.newCDPSession(page);
    await cdp.send("Storage.overrideQuotaForOrigin", { origin: new URL(page.url()).origin, quotaSize: 4_000_000 });
    await openProject(page, "scratch:");
    await openSaved(page, "/a.txt", "base");
    // Random text, which the storage cannot compress away
    const error = await page.evaluate(() => {
        const text = Array.from({ length: 600_000 }, () => Math.random().toString(36).slice(2)).join("");
        return window.zed!.getService("fs").writeFile("/big.txt", text).then(
            () => "written",
            (err: DOMException | null) => String(err && err.name)
        );
    });
    expect(error).toBe("QuotaExceededError");
    await page.evaluate(() => {
        const text = Array.from({ length: 600_000 }, () => Math.random().toString(36).slice(2)).join("\n");
        window.zed!.getService("editor").getActiveEditor().getSession().setValue(text);
    });
    await save(page);
    await expect(notices(page)).toContainText("Could not save /a.txt", { timeout: 15_000 });
    expect(await dirty(page)).toBe(true);
    problems.errors.length = 0;
});

test("changing a preference keeps what else is in user.json", async ({ page }) => {
    await openProject(page, "scratch:");
    const text = await page.evaluate(async () => {
        const zed = window.zed!;
        const configfs = zed.getService("configfs");
        await zed.getService("config").loadConfiguration();
        // Another tab, or the user, writes user.json; this tab has not seen it yet
        await configfs.writeFile("/user.json", '{ preferences: { tabSize: 7 }, keys: { "File:Save": "Ctrl-Alt-S" } }');
        zed.getService("config").setPreference("wordWrap", true);
        await new Promise((resolve) => setTimeout(resolve, 1000));
        return configfs.readFile("/user.json");
    });
    expect(text).toContain("wordWrap");
    expect(text).toContain("tabSize");
    expect(text).toContain("Ctrl-Alt-S");
});

test("a user.json that cannot be read is not written over", async ({ page, problems }) => {
    await openProject(page, "scratch:");
    const text = await page.evaluate(async () => {
        const zed = window.zed!;
        const configfs = zed.getService("configfs");
        await configfs.writeFile("/user.json", "{ preferences: { tabSize: 7 } }");
        const real = configfs.readFile;
        configfs.readFile = (path: string) => (path === "/user.json" ? Promise.reject(500) : real.call(configfs, path));
        zed.getService("config").setPreference("wordWrap", true);
        await new Promise((resolve) => setTimeout(resolve, 1000));
        configfs.readFile = real;
        return configfs.readFile("/user.json");
    });
    expect(text).toBe("{ preferences: { tabSize: 7 } }");
    await expect(notices(page)).toContainText("wordWrap");
    problems.errors.length = 0;
});

/** Runs `source` as an extension command in the sandbox worker */
let probes = 0;
async function runInSandbox(page: Page, source: string): Promise<unknown> {
    const path = `/data-probe${++probes}.js`;
    return page.evaluate(
        async ([path, source]) => {
            const zed = window.zed!;
            await zed.getService("configfs").writeFile(path, `module.exports = function() {\n${source}\n};`);
            const session = zed.getService("editor").getActiveEditor().getSession();
            const run = zed.getService("sandboxes").execCommand("Probe", { scriptUrl: path }, session);
            const late = new Promise((resolve) => setTimeout(() => resolve("never settled"), 8000));
            return Promise.race([run, late]);
        },
        [path, source] as const
    );
}

test("zed/config.reload() settles", async ({ page }) => {
    await openProject(page, "scratch:");
    const result = await runInSandbox(
        page,
        `return require("zed/config").reload().then(function(value) { return "resolved " + value; });`
    );
    expect(result).toBe("resolved undefined");
});

test("zed/db.delete deletes", async ({ page }) => {
    await openProject(page, "scratch:");
    // Extensions reach only databases of their own: this one belongs to the user's scripts
    await page.evaluate(() => window.zed!.getService("configfs").writeFile("/user.json",
        `{ imports: ["/default.json"], databases: { probe: { keyPath: "id" } } }`));
    await page.reload();
    await waitForProject(page);
    await expect.poll(() => page.evaluate(() => {
        const db = window.zed!.getService("db").get();
        return !!db && db.getObjectStoreNames().contains("user/probe");
    }), { timeout: 15_000 }).toBe(true);
    const result = await runInSandbox(
        page,
        `var db = require("zed/db");
        return db.put("probe", { id: "a" }).then(function() {
            return db.get("probe", "a");
        }).then(function(found) {
            if (!found) { throw "not written"; }
            return db.delete("probe", "a");
        }).then(function() {
            return db.get("probe", "a");
        }).then(function(found) {
            return found ? "still there" : "deleted";
        }, function(err) {
            return "failed: " + err;
        });`
    );
    expect(result).toBe("deleted");
});

test("an answer that cannot cross to the sandbox is an error, not silence", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.txt");
    await page.evaluate(() =>
        window.zed!.getService("command").define("Cursor:Probe Function", { exec: () => () => {}, readOnly: true })
    );
    const result = await runInSandbox(
        page,
        // The sandbox's require rewriting wants the call alone on its line
        `var session = require("zed/session");
        return session.callCommand(undefined, "Cursor:Probe Function").then(
            function() { return "answered"; },
            function(err) { return "refused: " + err; }
        );`
    );
    expect(result).toMatch(/^refused: .*cannot be sent to extension code/);
});

test("rename asks before it replaces a document that is not saved yet", async ({ page, problems }) => {
    await start(page);
    await noAutoSave(page);
    await gotoFile(page, "/draft.txt");
    await page.evaluate(() => (window.fsControl.failWrites = "offline"));
    await page.keyboard.type("only in the editor");
    await gotoFile(page, "/a.txt");
    await page.evaluate(() => (window.fsControl.failWrites = undefined));
    await fileCommand(page, "File:Rename", "/draft.txt");
    await expect(dialog(page)).toContainText("replace");
    await answer(page, "Cancel");
    // ACE focuses the editor again from a timer, which would close the goto box
    await page.waitForTimeout(300);
    await gotoFile(page, "/draft.txt");
    expect(await value(page)).toBe("only in the editor");
    // The save that was made to fail is reported
    expect(problems.errors.length).toBeGreaterThan(0);
    expect(problems.errors.filter((error) => !error.startsWith("Failed to save /draft.txt offline"))).toEqual([]);
    problems.errors.length = 0;
});

test("a split showing a file that gets replaced shows the replacement's file no more", async ({ page }) => {
    await start(page);
    await openSaved(page, "/target.txt", "old target");
    await runCommand(page, "Split:Vertical Two");
    const other = () =>
        page.evaluate(() => window.zed!.getService("editor").getEditors()[1].getSession().filename as string);
    await expect.poll(() => page.evaluate(() => window.zed!.getService("editor").getEditors().length)).toBe(2);
    // Each split is named, so that it does not matter which has the focus
    await page.evaluate(async () => {
        const zed = window.zed!;
        const [first, second] = zed.getService("editor").getEditors();
        await zed.getService("session_manager").go("/target.txt", second);
        await zed.getService("session_manager").go("/a.txt", first);
        zed.getService("editor").setActiveEditor(first);
    });
    await expect.poll(() => activeSession(page).then((s) => s.filename)).toBe("/a.txt");
    expect(await other()).toBe("/target.txt");
    await page.waitForTimeout(300);
    await page.keyboard.type("new");
    await fileCommand(page, "File:Rename", "/target.txt");
    await answer(page, "OK");
    await expect.poll(() => diskRead(page, "/target.txt")).toBe("new");
    // The other split must not keep the replaced document, whose edits would go nowhere
    await expect.poll(() => page.evaluate(() => {
        const zed = window.zed!;
        const shown = zed.getService("editor").getEditors().map((e: any) => e.getSession());
        const current = zed.getService("session_manager").getSession("/target.txt");
        return shown.every((s: any) => s.filename !== "/target.txt" || s === current);
    })).toBe(true);
});

test("a delete that fails leaves a read-only document read-only", async ({ page }) => {
    await start(page);
    await openSaved(page, "/a.txt", "base");
    const readOnly = await page.evaluate(async () => {
        const manager = window.zed!.getService("session_manager");
        const session = manager.getSession("/a.txt");
        session.readOnly = true;
        window.zed!.getService("fs").deleteFile = () => Promise.reject(405);
        await manager.deleteFile("/a.txt").catch(() => {});
        return session.readOnly;
    });
    expect(readOnly).toBe(true);
});
