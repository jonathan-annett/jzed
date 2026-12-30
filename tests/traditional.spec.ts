/** The traditional layout: the menu bar and the file tree. */
import type { Page } from "@playwright/test";
import { test, expect, openProject, waitForProject, gotoFile, runCommand, activeSession } from "./fixtures";
import { writeUserConfig } from "./extension";
import { openFolder, write } from "./local_folder";

const bar = (page: Page) => page.locator("#main-menu");
const top = (page: Page, name: string) => bar(page).locator("> ul > li > a", { hasText: name });
const entry = (page: Page, command: string) => bar(page).locator(`li[data-command="${command}"] > a`);
const tree = (page: Page) => page.locator("#file-tree");
const node = (page: Page, title: string) => tree(page).locator("a.dynatree-title", { hasText: new RegExp("^" + title + "$") });
const textarea = (page: Page) => page.locator("#editor0 textarea");

async function withMenu(page: Page, extra = "") {
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.js");
    await writeUserConfig(page, `{ preferences: { showMenus: true ${extra} } }`);
    await expect(top(page, "File")).toBeVisible();
    await page.locator("#editor0 .ace_content").click();
    // ACE focuses itself once more a moment after a click
    await page.waitForTimeout(100);
}

/* ------------------------------------------------- shortcuts that are shown */

test("the menu shows no key that the browser keeps for itself", async ({ page }) => {
    await withMenu(page);
    await top(page, "File").click();
    await expect(entry(page, "File:New")).toHaveText("New");
    await expect(entry(page, "Navigate:File Tree").locator(".key")).toHaveText("Alt-T");
    await expect(entry(page, "Navigate:Goto").first().locator(".key")).toHaveText("Ctrl-E");
    await page.keyboard.press("Escape");
    await page.mouse.move(600, 500);
    await page.locator("#editor0 .ace_content").click();
    await top(page, "Window").click();
    await expect(entry(page, "Window:New")).toHaveText("New");
    await expect(entry(page, "Window:Close").last()).toHaveText("Close");
});

test("the command prompt and the command reference show the keys that work", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.js");
    const shown = await page.evaluate(() => {
        const command = window.zed!.getService("command");
        return ["Navigate:File Tree", "File:New", "Window:Close", "Cursor:Multiple:Add At Next Instance Of Identifier"]
            .map((name) => command.identifyCurrentKey(name) ?? null);
    });
    expect(shown).toEqual(["Alt-T", null, null, "Ctrl-Shift-]"]);
    await runCommand(page, "Help:Commands");
    await expect.poll(async () => (await activeSession(page)).value).toContain("Navigate:File Tree");
    const text = (await activeSession(page)).value;
    expect(text).toMatch(/`Navigate:File Tree`\n\s+Current Key Binding:\s+`Alt-T`/);
    expect(text).toMatch(/`File:New`\n\s+Current Key Binding:\s+None that a browser tab lets the editor have/);
    // The binding itself still works where the key arrives
    expect(await page.evaluate(() => window.zed!.getService("keys").getCommandKeys()["File:New"].win)).toBe("Ctrl-N");
});

/* ----------------------------------------------------------------- keyboard */

test("the menu bar is used from the keyboard", async ({ page }) => {
    await withMenu(page);
    await expect(page.getByRole("menubar", { name: "Main menu" })).toBeVisible();
    await page.keyboard.press("F10");
    await expect(top(page, "File")).toBeFocused();
    await expect(top(page, "File")).toHaveAttribute("aria-haspopup", "menu");
    await expect(top(page, "File")).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("ArrowRight");
    await expect(top(page, "Edit")).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect(top(page, "Help")).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowDown");
    await expect(top(page, "Edit")).toHaveAttribute("aria-expanded", "true");
    await expect(entry(page, "Edit:Undo")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(entry(page, "Edit:Redo")).toBeFocused();
    // A letter: the next entry that begins with it
    await page.keyboard.press("m");
    await expect(page.getByRole("menuitem", { name: "Multiple Cursors" })).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(entry(page, "Cursor:Multiple:Add At Next Instance Of Identifier")).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByRole("menuitem", { name: "Multiple Cursors" })).toBeFocused();
    await expect(entry(page, "Cursor:Multiple:Add Above")).toBeHidden();
    // Right from an entry without a submenu: the next menu
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    await expect(entry(page, "Navigate:Goto")).toBeFocused();
    await expect(top(page, "Edit")).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Escape");
    await expect(textarea(page)).toBeFocused();
    await expect(entry(page, "Navigate:Goto")).toBeHidden();

    // Return runs the command, and its release answers nothing
    await page.keyboard.press("F10");
    await page.keyboard.press("Enter");
    await expect(entry(page, "File:New")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    await expect(page.locator("#gotoinput")).toBeFocused();
    await page.keyboard.press("F10");
    await expect(page.locator("#gotoinput")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(textarea(page)).toBeFocused();

    // Space too, and Tab leaves without doing anything
    await page.keyboard.press("F10");
    await page.keyboard.press("Space");
    await expect(entry(page, "File:New")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(textarea(page)).toBeFocused();
    await expect(entry(page, "File:New")).toBeHidden();
});

test("the menu bar by way of the command prompt, and back to the file tree", async ({ page }) => {
    await withMenu(page);
    await runCommand(page, "Window:Menu Bar");
    await expect(top(page, "File")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(textarea(page)).toBeFocused();

    await page.keyboard.press("Alt+t");
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest("#file-tree"))).toBe(true);
    await page.keyboard.press("F10");
    await expect(top(page, "File")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest("#file-tree"))).toBe(true);
});

test("a click opens a menu, the pointer moves between menus, a click elsewhere closes", async ({ page }) => {
    await withMenu(page);
    await top(page, "File").click();
    await expect(entry(page, "File:New")).toBeVisible();
    await top(page, "Edit").hover();
    await expect(entry(page, "Edit:Undo")).toBeVisible();
    await expect(entry(page, "File:New")).toBeHidden();
    await page.getByRole("menuitem", { name: "Macro" }).hover();
    await expect(entry(page, "Macro:Replay")).toBeVisible();
    await page.locator("#editor0 .ace_content").click({ position: { x: 600, y: 400 } });
    await expect(entry(page, "Edit:Undo")).toBeHidden();
    await expect(textarea(page)).toBeFocused();
    await top(page, "Goto").click();
    await top(page, "Goto").click();
    await expect(entry(page, "Navigate:Line")).toBeHidden();
    await expect(textarea(page)).toBeFocused();
});

/* ------------------------------------------------------------ narrow window */

async function inViewport(page: Page, selector: string) {
    const outside = await page.evaluate((selector) => [...document.querySelectorAll<HTMLElement>(selector)]
        .filter((el) => el.getClientRects().length)
        .map((el) => ({ name: el.textContent, box: el.getBoundingClientRect() }))
        .filter(({ box }) => box.left < -0.5 || box.right > innerWidth + 0.5 || box.top < -0.5 || box.bottom > innerHeight + 0.5)
        .map(({ name }) => name), selector);
    expect(outside).toEqual([]);
}

test.describe("at 360 pixels", () => {
    test.use({ viewport: { width: 360, height: 640 }, hasTouch: true });

    test("the file tree leaves the editor more than half of the window", async ({ page }) => {
        await withMenu(page, ", persistentTree: true");
        await expect(tree(page)).toBeVisible();
        const treeRight = await tree(page).evaluate((el) => el.getBoundingClientRect().right);
        const editor = await page.locator("#editor-wrapper-wrapper").evaluate((el) => el.getBoundingClientRect());
        expect(editor.width).toBeGreaterThanOrEqual(180);
        expect(treeRight).toBeLessThanOrEqual(editor.left + 1);
        await runCommand(page, "Configuration:Preferences");
        await expect(page.getByRole("dialog", { name: "Preferences" })).toBeVisible();
    });

    test("every menu can be reached, and stays on the screen", async ({ page }) => {
        await withMenu(page);
        await inViewport(page, "#main-menu > ul > li > a");
        const editorTop = await page.locator("#editor-wrapper-wrapper").evaluate((el) => el.getBoundingClientRect().top);
        const barBottom = await bar(page).evaluate((el) => el.getBoundingClientRect().bottom);
        expect(editorTop).toBeGreaterThanOrEqual(barBottom);
        for (const name of ["File", "Edit", "Goto", "Find", "Split", "Tools", "Configuration", "Window", "Help"]) {
            await top(page, name).tap();
            await expect(top(page, name)).toHaveAttribute("aria-expanded", "true");
            await inViewport(page, "#main-menu > ul > li.open > ul");
        }
        await top(page, "Edit").tap();
        await page.getByRole("menuitem", { name: "Multiple Cursors" }).tap();
        await expect(entry(page, "Cursor:Multiple:Add Above")).toBeVisible();
        await inViewport(page, "#main-menu li.open > ul");
        await page.locator("#editor0 .ace_content").tap({ position: { x: 100, y: 500 } });
        await expect(entry(page, "Edit:Undo")).toBeHidden();
        // By keyboard: the last entry of the longest menu comes into view
        await page.setViewportSize({ width: 360, height: 300 });
        await expect(textarea(page)).toBeFocused();
        await page.waitForTimeout(200);
        await page.keyboard.press("F10");
        await expect(top(page, "File")).toBeFocused();
        await page.keyboard.press("c");
        await page.keyboard.press("ArrowUp");
        await expect(entry(page, "Configuration:Reload")).toBeFocused();
        await expect(entry(page, "Configuration:Reload")).toBeInViewport({ ratio: 1 });
    });
});

/* ----------------------------------------------- configuration and the tree */

const loads = (page: Page) => page.evaluate(() => performance.getEntriesByName("jzed:config-load").length);
const refresh = (page: Page) => page.evaluate(() => window.zed!.getService("goto").fetchFileList());

test("a change of the file list loads the configuration only if a configuration file changed", async ({ page }) => {
    await openFolder(page, { "/a.txt": "a" });
    await page.waitForTimeout(1500);
    const before = await loads(page);
    await write(page, "/b.txt", "b");
    await refresh(page);
    await page.waitForTimeout(1000);
    expect(await loads(page)).toBe(before);
    await write(page, "/zedconfig.json", `{ preferences: { tabSize: 7 } }`);
    await refresh(page);
    await expect.poll(() => page.evaluate(() => window.zed!.getService("config").getPreference("tabSize"))).toBe(7);
    expect(await loads(page)).toBe(before + 1);
    // Changed by another program, and the list read again
    await write(page, "/zedconfig.json", `{ preferences: { tabSize: 3 } }`);
    await refresh(page);
    await expect.poll(() => page.evaluate(() => window.zed!.getService("config").getPreference("tabSize"))).toBe(3);
    await page.evaluate(() => window.zed!.getService("fs").deleteFile("/zedconfig.json"));
    await refresh(page);
    await expect.poll(() => page.evaluate(() => window.zed!.getService("config").getPreference("tabSize"))).not.toBe(3);
    expect(await loads(page)).toBe(before + 3);
});

function manyFiles() {
    const files: Record<string, string> = { "/a.txt": "a" };
    for (let i = 0; i < 80; i++) {
        files[`/dir/file${String(i).padStart(2, "0")}.txt`] = "x";
        files[`/other/o${i}.txt`] = "x";
    }
    return files;
}

async function treeState(page: Page) {
    return page.evaluate(() => {
        const el = document.querySelector<HTMLElement>("#file-tree")!;
        const api = (window as any).$("#file-tree").dynatree("getTree");
        const expanded: string[] = [];
        api.getRoot().visit((n: any) => {
            if (n.isExpanded()) {
                expanded.push(n.data.key);
            }
        });
        return {
            visible: el.offsetParent !== null || el.getClientRects().length > 0,
            expanded,
            active: api.getActiveNode()?.data.key ?? null,
            focused: document.activeElement?.closest("#file-tree") ? document.activeElement.textContent : null,
            // The list inside is what scrolls
            scroll: el.querySelector(".dynatree-container")!.scrollTop
        };
    });
}

for (const persistent of [false, true]) {
    test(`the ${persistent ? "persistent" : "transient"} tree stays as it is when the list or the configuration changes`,
        async ({ page }) => {
            await openFolder(page, manyFiles());
            await gotoFile(page, "/a.txt");
            if (persistent) {
                await page.evaluate(() => window.zed!.getService("config").setPreference("persistentTree", true));
                await expect(tree(page)).toBeVisible();
            }
            await page.keyboard.press("Alt+t");
            await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest("#file-tree"))).toBe(true);
            await node(page, "dir").click();
            await page.keyboard.press("ArrowRight");
            for (let i = 0; i < 45; i++) {
                await page.keyboard.press("ArrowDown");
            }
            await expect.poll(async () => (await treeState(page)).scroll).toBeGreaterThan(100);
            const before = await treeState(page);
            expect(before.expanded).toEqual(["/dir"]);
            expect(before.focused).toBe("file45.txt");

            const same = async () => {
                await page.waitForTimeout(1500);
                expect(await treeState(page)).toEqual(before);
            };
            // The configuration is loaded again
            await page.evaluate(() => window.zed!.getService("config").setPreference("tabSize", 7));
            await same();
            // A file appears (below what is seen)
            await write(page, "/zz-new.txt", "new");
            await refresh(page);
            await expect(node(page, "zz-new.txt")).toHaveCount(1);
            await same();
            // A save
            await page.evaluate(() => {
                const session = window.zed!.getService("editor").getActiveEditor().getSession();
                session.setValue("changed");
                return window.zed!.getService("session_manager").saveSession(session);
            });
            await same();
        });
}

test("a transient tree shows the files there are when it is opened again", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.js");
    await page.keyboard.press("Alt+t");
    await expect(tree(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tree(page)).toBeHidden();
    await page.evaluate(() => window.zed!.getService("fs").writeFile("/later.txt", "x"));
    await refresh(page);
    await page.keyboard.press("Alt+t");
    await expect(node(page, "later.txt")).toBeVisible();
});

test("the tree takes the keyboard each time it is opened", async ({ page }) => {
    await openProject(page, "scratch:");
    await page.evaluate(async () => {
        await window.zed!.getService("fs").writeFile("/dir/one.txt", "1");
        await window.zed!.getService("goto").fetchFileList();
    });
    await gotoFile(page, "/dir/one.txt");
    for (let i = 0; i < 2; i++) {
        await page.keyboard.press("Alt+t");
        await expect(page.locator("#file-tree a:focus")).toHaveText("one.txt");
        await page.keyboard.press("Escape");
        await expect(tree(page)).toBeHidden();
        await page.waitForTimeout(200);
    }
    // Also when another document is shown by now, and the entry's folder is closed
    await gotoFile(page, "/other.txt");
    await page.keyboard.press("Alt+t");
    await expect(page.locator("#file-tree a:focus")).toHaveCount(1);
});

test("\"always show\" brings back a tree that was opened and closed before", async ({ page }) => {
    await openProject(page, "scratch:");
    await page.keyboard.press("Alt+t");
    await expect(tree(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(tree(page)).toBeHidden();
    await page.evaluate(() => window.zed!.getService("config").setPreference("persistentTree", true));
    await expect(tree(page)).toBeVisible();
    const editorLeft = () => page.locator("#editor-wrapper-wrapper").evaluate((el) => el.getBoundingClientRect().left);
    expect(await editorLeft()).toBeGreaterThan(100);
});

test("a file is opened from the persistent tree also the second time", async ({ page }) => {
    await openProject(page, "scratch:");
    await page.evaluate(async () => {
        const fs = window.zed!.getService("fs");
        await fs.writeFile("/one.txt", "1");
        await fs.writeFile("/two.txt", "2");
    });
    await refresh(page);
    await writeUserConfig(page, `{ preferences: { persistentTree: true } }`);
    await node(page, "one.txt").click();
    await expect.poll(async () => (await activeSession(page)).filename).toBe("/one.txt");
    await gotoFile(page, "/two.txt");
    await node(page, "one.txt").click();
    await expect.poll(async () => (await activeSession(page)).filename).toBe("/one.txt");
});

/* -------------------------------------------------------- internal documents */

test("a tree with no files takes the keyboard, and Escape closes it", async ({ page }) => {
    await openProject(page, "scratch:");
    await page.keyboard.press("Alt+t");
    await expect(tree(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(tree(page)).toBeHidden();
    await expect(textarea(page)).toBeFocused();
});

test("the tree lists no internal documents, and they cannot be renamed or deleted", async ({ page }) => {
    await withMenu(page, ", persistentTree: true");
    await page.evaluate(() => window.zed!.getService("fs").writeFile("/a.js", "a"));
    await refresh(page);
    await expect(node(page, "a.js")).toBeVisible();
    await expect(tree(page)).not.toContainText("zed::");
    await gotoFile(page, "zed::log");
    await top(page, "File").click();
    for (const name of ["File:Delete", "File:Rename"]) {
        await expect(entry(page, name)).toHaveAttribute("aria-disabled", "true");
    }
    await page.keyboard.press("Escape");
    for (const name of ["File:Delete", "File:Rename"]) {
        await runCommand(page, name);
        await expect(page.locator("#data-notices")).toContainText(`The command \u201c${name}\u201d did not work`);
        await expect(page.locator("#dialog")).toHaveCount(0);
    }
});

/* ------------------------------------------------------------------- splits */

test("the menus work in a split that has no file yet", async ({ page }) => {
    await withMenu(page);
    await runCommand(page, "Split:Vertical Two");
    await expect.poll(() => page.evaluate(() =>
        window.zed!.getService("editor").getActiveEditor().getSession().filename ?? null)).toBe(null);
    await top(page, "File").click();
    for (const name of ["File:Delete", "File:Rename"]) {
        await expect(entry(page, name)).toHaveAttribute("aria-disabled", "true");
    }
    await page.keyboard.press("Escape");
    await top(page, "Tools").click();
    await entry(page, "Tools:Preview").click();
    await page.waitForTimeout(1000);
    await runCommand(page, "File:Delete");
    await expect(page.locator("#data-notices")).toContainText("No file is open here");
    await expect(page.locator("#dialog")).toHaveCount(0);
});

/* ----------------------------------------------------------------- start-up */

/** When the menu bar's code was asked for, and when the configuration was there */
const menuTimes = (page: Page) => page.evaluate(() => ({
    bar: performance.getEntriesByType("resource").find((e) => /menu_bar/.test(e.name))?.startTime,
    config: performance.getEntriesByName("jzed:config-ready")[0]!.startTime
}));

test("the menu bar is fetched with the start where it was on, and not at all where it is off", async ({ page }) => {
    await openProject(page, "scratch:");
    await page.waitForTimeout(500);
    expect((await menuTimes(page)).bar).toBeUndefined();
    await writeUserConfig(page, `{ preferences: { showMenus: true } }`);
    await expect(top(page, "File")).toBeVisible();
    await page.reload();
    await expect(top(page, "File")).toBeVisible();
    const times = await menuTimes(page);
    expect(times.bar).toBeLessThan(times.config);
    // Off again: the next start leaves it alone
    await writeUserConfig(page, `{ preferences: { showMenus: false } }`);
    await expect(top(page, "File")).toBeHidden();
    await page.reload();
    await waitForProject(page);
    await page.waitForTimeout(500);
    expect((await menuTimes(page)).bar).toBeUndefined();
});

/* ------------------------------------------------------------------- themes */

test("Themes opens the preferences at the themes", async ({ page }) => {
    await withMenu(page);
    await top(page, "Configuration").click();
    await bar(page).locator("a", { hasText: /^Themes/ }).click();
    const dialog = page.getByRole("dialog", { name: "Preferences" });
    const input = dialog.getByRole("combobox");
    await expect(input).toHaveValue("theme");
    await expect(input).toBeFocused();
    await expect(dialog.getByRole("option").first()).toContainText("Editor theme");
    await expect(dialog.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
    await expect(dialog.getByRole("option")).toHaveCount(2);
    const css = () => page.locator("#editor-theme-css").textContent();
    const set = await css();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowDown");
    await expect.poll(css).not.toBe(set);
    await page.keyboard.press("Escape");
    await expect.poll(css).toBe(set);
    await expect(input).toHaveValue("theme");
    // Typing starts a filter of one's own
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(await page.evaluate(() => {
        const command = window.zed!.getService("command");
        return command.isUserOnly("Configuration:Preferences:Themes");
    })).toBe(true);
});
