/**
 * The goto and command bar is a drop-down: it closes when the user turns to
 * something else, and there is never a second one. Likewise the menus of the
 * menu bar.
 */
import type { Page } from "@playwright/test";
import { test, expect, openProject, gotoFile, activeSession, runCommand } from "./fixtures";
import { writeUserConfig } from "./extension";

const box = (page: Page) => page.locator("#goto");
const input = (page: Page) => page.locator("#gotoinput");
const tree = (page: Page) => page.locator("#file-tree");
const inEditor = (page: Page) => page.evaluate(() => !!document.activeElement?.closest(".ace_editor"));
/** ACE takes the keyboard once more a moment after `focus()` */
const settled = (page: Page) => page.waitForTimeout(100);

/** The traditional layout: menu bar and file tree always there */
async function traditional(page: Page) {
    await openProject(page, "scratch:");
    await page.evaluate(async () => {
        const fs = window.zed!.getService("fs");
        await fs.writeFile("/a.txt", "a");
        await fs.writeFile("/b.txt", "b");
    });
    await runCommand(page, "Navigate:Reload Filelist");
    await settled(page);
    await gotoFile(page, "/a.txt");
    await writeUserConfig(page, `{ preferences: { showMenus: true, persistentTree: true } }`);
    await expect(page.locator("#main-menu")).toBeVisible();
    await expect(tree(page).getByText("a.txt")).toBeVisible();
    await page.locator("#editor0 .ace_content").click();
    await settled(page);
}

/** A point of the tree with no entry at it */
async function clickTree(page: Page) {
    const area = (await tree(page).boundingBox())!;
    await page.mouse.click(area.x + area.width / 2, area.y + area.height - 20);
}

async function openBox(page: Page, key: string) {
    await page.keyboard.press(key);
    await expect(input(page)).toBeFocused();
    await expect(box(page)).toHaveCount(1);
}

for (const [name, key] of [["command bar", "Control+."], ["goto bar", "Control+e"]] as const) {
    test(`a click on the file tree closes the ${name}, and the next one is alone`, async ({ page }) => {
        await traditional(page);
        await openBox(page, key);
        await clickTree(page);
        // Soft, so that the next press is tried in any case
        await expect.soft(box(page)).toHaveCount(0);
        // The keyboard is where the click put it, and stays there
        await settled(page);
        expect(await inEditor(page)).toBe(false);
        await openBox(page, key);
        await input(page).pressSequentially("a");
        await page.keyboard.press("Escape");
        await expect(box(page)).toHaveCount(0);
    });
}

test("a click on an entry of the tree closes the bar and opens the file", async ({ page }) => {
    await traditional(page);
    await gotoFile(page, "/b.txt");
    await settled(page);
    await openBox(page, "Control+.");
    await tree(page).getByText("a.txt").click();
    await expect(box(page)).toHaveCount(0);
    await expect.poll(() => activeSession(page).then((s) => s.filename)).toBe("/a.txt");
});

test("a click on the menu bar, the path bar or another split closes the bar", async ({ page }) => {
    await traditional(page);
    const file = page.locator("#main-menu > ul > li > a", { hasText: "File" });
    await openBox(page, "Control+.");
    // Held down for a moment, as a hand does
    await file.click({ delay: 150 });
    await expect(box(page)).toHaveCount(0);
    await settled(page);
    // The menu that was clicked is open, with the keyboard
    await expect(page.locator("#main-menu li.open")).toHaveCount(1);
    await expect(file).toBeFocused();
    await page.keyboard.press("Escape");
    await expect.poll(() => inEditor(page)).toBe(true);
    await settled(page);

    // A place that cannot take the keyboard: the editor has it again
    await openBox(page, "Control+.");
    const menubar = (await page.locator("#main-menu").boundingBox())!;
    await page.mouse.click(menubar.x + menubar.width - 10, menubar.y + menubar.height / 2);
    await expect(box(page)).toHaveCount(0);
    await expect.poll(() => inEditor(page)).toBe(true);
    await settled(page);

    await page.keyboard.press("Control+2");
    await expect.poll(() => page.evaluate(() => window.zed!.getService("state").get("split"))).toBe("2-0");
    await settled(page);
    await openBox(page, "Control+.");
    // Beneath the bar, which lies over its own split
    const other = (await page.locator("#editor0").boundingBox())!;
    await page.mouse.click(other.x + other.width / 2, other.y + other.height - 20);
    await expect(box(page)).toHaveCount(0);
    await settled(page);
    await openBox(page, "Control+.");
});

test("a click in the preview pane or on its edge closes the bar", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/readme.md");
    await page.keyboard.insertText("# Title");
    await runCommand(page, "Split:Preview");
    await expect(page.frameLocator("#preview").getByRole("heading")).toBeVisible();
    await settled(page);
    const pane = (await page.locator("#preview").boundingBox())!;
    for (const x of [pane.x + pane.width / 2, pane.x - 0.5]) {
        await page.locator("#editor0 .ace_content").click();
        await settled(page);
        await openBox(page, "Control+.");
        await page.mouse.click(x, pane.y + pane.height / 2);
        await expect(box(page)).toHaveCount(0);
    }
});

test("a click in the editor closes the goto bar and leaves the cursor where it was put", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.txt");
    await page.keyboard.insertText("one\ntwo\nthree\nfour\nfive\nsix");
    await settled(page);
    await openBox(page, "Control+e");
    // Below the bar
    const last = page.locator("#editor0 .ace_line", { hasText: "six" });
    const line = (await last.boundingBox())!;
    const editorArea = (await page.locator("#editor0").boundingBox())!;
    // Past the end of the last line, clear of the list
    await page.mouse.click(editorArea.x + 45, line.y + line.height / 2);
    await expect(box(page)).toHaveCount(0);
    await settled(page);
    expect(await page.evaluate(() =>
        window.zed!.getService("editor").getActiveEditor().getCursorPosition().row)).toBe(5);
});

test("the bar's own key leaves it as it is; another command's key changes it", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.txt");
    await settled(page);
    for (const [key, other, placeholder] of [
        ["Control+.", "Control+e", "Path"], ["Control+e", "Control+.", "Enter command"]
    ] as const) {
        await openBox(page, key);
        await input(page).pressSequentially("typed");
        await page.keyboard.press(key);
        await settled(page);
        await expect(box(page)).toHaveCount(1);
        await expect(input(page)).toBeFocused();
        await expect(input(page)).toHaveValue("typed");
        await page.keyboard.press(other);
        await expect(input(page)).toHaveAttribute("placeholder", placeholder);
        await expect(input(page)).toHaveValue("");
        await expect(input(page)).toBeFocused();
        await expect(box(page)).toHaveCount(1);
        await page.keyboard.press("Escape");
        await expect(box(page)).toHaveCount(0);
        await settled(page);
    }
});

test("a command run while the bar is open replaces it", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.txt");
    await settled(page);
    await openBox(page, "Control+.");
    await page.evaluate(() => {
        const edit = window.zed!.getService("editor").getActiveEditor();
        return window.zed!.getService("command").exec("Navigate:Goto", edit, edit.getSession());
    });
    await settled(page);
    await expect(box(page)).toHaveCount(1);
    await expect(input(page)).toHaveAttribute("placeholder", "Path");
    await expect(input(page)).toBeFocused();
});

test("an open menu closes at a click on the file tree or in the preview", async ({ page }) => {
    await traditional(page);
    const file = page.locator("#main-menu > ul > li > a", { hasText: "File" });
    const open = page.locator("#main-menu li.open");
    await file.click();
    await expect(open).toHaveCount(1);
    await clickTree(page);
    await expect(open).toHaveCount(0);
    await gotoFile(page, "/readme.md");
    await page.keyboard.insertText("# Title");
    await runCommand(page, "Split:Preview");
    await expect(page.frameLocator("#preview").getByRole("heading")).toBeVisible();
    await settled(page);
    await file.click();
    await expect(open).toHaveCount(1);
    const pane = (await page.locator("#preview").boundingBox())!;
    await page.mouse.click(pane.x + pane.width / 2, pane.y + pane.height / 2);
    await expect(open).toHaveCount(0);
});

test("the list is for what was typed last, also when the answer for something typed before comes later", async ({ page }) => {
    await openProject(page, "scratch:");
    await page.evaluate(async () => {
        const fs = window.zed!.getService("fs");
        await fs.writeFile("/a.txt", "needle");
        await fs.writeFile("/b.txt", "b");
    });
    await runCommand(page, "Navigate:Reload Filelist");
    await settled(page);
    // The names in the files are looked up in a database, which can be slow. Here the first
    // lookup, the one for the empty bar, is: it answers only when the test lets it
    await page.evaluate(() => {
        const symbol = window.zed!.getService("symbol");
        const real = symbol.getSymbols;
        const state = (window as any).slowLookup = { calls: 0, answered: false, release() {} };
        symbol.getSymbols = function (...args: unknown[]) {
            if (++state.calls > 1) {
                return real.apply(symbol, args);
            }
            return new Promise<void>((resolve) => state.release = resolve).then(() => real.apply(symbol, args)).finally(() => state.answered = true);
        };
    });
    await page.keyboard.press("Control+e");
    await expect(input(page)).toBeFocused();
    await page.keyboard.type("#needle");
    const results = page.locator("#results");
    await expect(results).toContainText("Project search: needle");
    // Now the answer for the empty bar arrives: the list of files, which is not what the bar says
    await page.evaluate(() => (window as any).slowLookup.release());
    await expect.poll(() => page.evaluate(() => (window as any).slowLookup.answered)).toBe(true);
    await settled(page);
    await expect(input(page)).toHaveValue("#needle");
    await expect(results).toContainText("Project search: needle");
    await expect(results).not.toContainText("/a.txt");
    // Enter then does what the list says, and opens no file
    await page.keyboard.press("Enter");
    await expect.poll(() => activeSession(page).then(({ value }) => value)).toMatch(/Found 1 results/);
});
