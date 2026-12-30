/** Faults found by the first runs on real devices (a Mac and a Chromebook). */
import type { Page } from "@playwright/test";
import { test, expect, openPicker, openProject, gotoFile, activeSession, waitForSave } from "./fixtures";
import { openFolder, read } from "./local_folder";
import { diskWrite } from "./fs_control";

/** A screen only an extension, or the editor on losing a connection, puts up */
const blockUI = (page: Page) => page.evaluate(() => window.zed!.getService("ui").blockUI("Still here", true));

/** Longer than two polls of the watcher */
const TWO_POLLS = 5000;

async function newFileStaysNew(page: Page) {
    await gotoFile(page, "/brand-new.txt");
    await blockUI(page);
    await page.waitForTimeout(TWO_POLLS);
    // A report about the file, such as "deleted", takes the screen down
    await expect(page.locator("#blockui")).toContainText("Still here");
    await page.evaluate(() => window.zed!.getService("ui").unblockUI());
}

for (const url of ["scratch:", "config:"] as const) {
    test(`a new file is not reported as deleted before its first save (${url})`, async ({ page, problems }) => {
        await openProject(page, url);
        await newFileStaysNew(page);
        // And it is watched once it is saved
        await page.keyboard.type("mine");
        await waitForSave(page);
        await diskWrite(page, "/brand-new.txt", "theirs", false, url.slice(0, -1));
        await expect.poll(() => activeSession(page).then((s) => s.value), { timeout: 10_000 }).toBe("theirs");
        // The configuration project looks on the server for a file that is
        // not in browser storage, and Chrome reports that it is not there
        problems.errors = problems.errors.filter((error) => !/status of 404 .*\/config\/brand-new\.txt/.test(error));
    });
}

test("a new file in a local folder is not reported as deleted before its first save", async ({ page }) => {
    await openFolder(page);
    await newFileStaysNew(page);
    await page.keyboard.type("mine");
    await waitForSave(page);
    expect(await read(page, "/brand-new.txt")).toBe("mine");
});

/** Everything the page says at warning or error level */
function complaints(page: Page) {
    const messages: string[] = [];
    page.on("console", (message) => {
        if (["warning", "error"].includes(message.type())) {
            messages.push(message.text());
        }
    });
    return messages;
}

test("the project picker has no editor state to read or write, and does not complain", async ({ page }) => {
    const messages = complaints(page);
    await openPicker(page);
    const calls = () => page.evaluate(() => (window as any).stateCalls as string[]);
    await page.evaluate(() => {
        const fs = window.zed!.getService("fs");
        (window as any).stateCalls = [];
        for (const name of ["readFile", "writeFile"]) {
            const original = fs[name];
            fs[name] = (...args: unknown[]) => {
                (window as any).stateCalls.push(`${name} ${args[0]}`);
                return original(...args);
            };
        }
    });
    // A change of the window is one of the things that the state records
    await page.setViewportSize({ width: 900, height: 600 });
    await page.waitForTimeout(4000);
    expect(await calls()).toEqual([]);

    await page.reload();
    await expect(page.locator("#item-list")).toBeVisible();
    await page.waitForTimeout(4000);
    expect(messages).toEqual([]);
});

test("an editor state that cannot be read in a project is still reported", async ({ page }) => {
    const messages = complaints(page);
    await openProject(page, "scratch:");
    await page.evaluate(() => window.zed!.getService("fs").writeFile("/.zedstate", "\xff\xfe", true));
    await page.reload();
    await expect.poll(() => messages.join()).toContain("Could not read /.zedstate");
});

test("opening a project for the first time loads the configuration once", async ({ page }) => {
    await page.addInitScript(() => {
        // Counted from the first load on: the eventbus is new with the app
        let app: any;
        (window as any).configLoads = 0;
        Object.defineProperty(window, "zed", {
            configurable: true,
            get: () => app,
            set(value) {
                app = value;
                value.getService("eventbus").on("configchanged", () => (window as any).configLoads++);
            }
        });
    });
    await openProject(page, "scratch:");
    // The tree, opened as soon as the project is there, stays
    await page.evaluate(async () => {
        const edit = window.zed!.getService("editor").getActiveEditor();
        await window.zed!.getService("command").exec("Navigate:File Tree", edit, edit.getSession());
    });
    await expect(page.locator("#file-tree")).toBeVisible();
    await page.waitForTimeout(3000);
    await expect(page.locator("#file-tree")).toBeVisible();
    expect(await page.evaluate(() => (window as any).configLoads)).toBe(1);
    // And the project is in the list of recent ones
    expect(await page.evaluate(() => localStorage.recentProjects)).toContain("scratch:");
});

test("a preview that was closed does nothing, and is up to date when shown again", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/readme.md");
    await page.keyboard.insertText("# First heading");
    const heading = page.frameLocator("#preview").locator("h1");
    const command = (name: string) => page.evaluate((name) => {
        const edit = window.zed!.getService("editor").getActiveEditor();
        return window.zed!.getService("command").exec(name, edit, edit.getSession());
    }, name);
    await command("Split:Preview");
    await expect(heading).toHaveText("First heading", { timeout: 15_000 });

    await command("Split:One");
    await expect(page.locator("#preview-wrapper")).toBeHidden();
    await page.evaluate(() => {
        (window as any).previews = 0;
        window.zed!.getService("eventbus").on("preview", () => (window as any).previews++);
    });
    await page.keyboard.insertText(" changed");
    await gotoFile(page, "/other.md");
    await page.keyboard.insertText("# Other");
    await page.waitForTimeout(2000);
    expect(await page.evaluate(() => (window as any).previews)).toBe(0);
    await expect(heading).toHaveText("First heading");

    await command("Split:Preview");
    await expect(heading).toHaveText("Other", { timeout: 15_000 });
});
