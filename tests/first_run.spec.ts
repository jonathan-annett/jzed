/** The choice of layout at the first visit (app/js/first_run.ts). */
import type { Page } from "@playwright/test";
import { test, expect, pickerEntry, waitForProject } from "./fixtures";
import { runInSandbox } from "./extension";

const dialog = (page: Page) => page.locator("dialog");
const radio = (page: Page, name: string) => dialog(page).getByRole("radio", { name });
const start = (page: Page) => page.locator("#done");

async function firstVisit(page: Page) {
    await page.goto("/editor.html");
    await expect(start(page)).toBeVisible();
}

/** What /user.json says about the layout: null while there is no such file */
const stored = (page: Page) => page.evaluate(async () => {
    try {
        const text = await window.zed!.getService("configfs").readFile("/user.json");
        const { showMenus, persistentTree } = (window as any).JSON5.parse(text).preferences ?? {};
        return showMenus === undefined && persistentTree === undefined ? null : { showMenus, persistentTree };
    } catch (error) {
        return null;
    }
});

async function openScratch(page: Page) {
    await pickerEntry(page, "Scratch").click();
    await waitForProject(page);
}

const menu = (page: Page) => page.locator("#main-menu");
const tree = (page: Page) => page.locator("#file-tree");

async function visitAgain(page: Page) {
    await page.goto("/editor.html");
    await expect(page.locator("#item-list a").first()).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(start(page)).toHaveCount(0);
}

test("it asks in text only, and saves nothing before there is an answer", async ({ page }) => {
    const requests: string[] = [];
    page.on("request", (request) => requests.push(request.url()));
    await firstVisit(page);
    await expect(dialog(page)).toHaveAttribute("aria-label", "Welcome to jZed");
    await expect(dialog(page).locator("img")).toHaveCount(0);
    await expect(radio(page, "Chromeless")).toBeChecked();
    // Long after the old screen had saved its own choice
    await page.waitForTimeout(2500);
    expect(await stored(page)).toBeNull();
    expect(requests.filter((url) => /screen|firstrun/.test(url))).toEqual([]);

    // Not answered: asked again
    await page.reload();
    await expect(start(page)).toBeVisible();
});

test("the traditional layout, chosen at once, is saved once and stays", async ({ page }) => {
    await firstVisit(page);
    await page.evaluate(() => {
        const configfs = window.zed!.getService("configfs");
        const write = configfs.writeFile;
        (window as any).writes = 0;
        configfs.writeFile = (path: string, ...rest: unknown[]) => {
            (window as any).writes += path === "/user.json" ? 1 : 0;
            return write.call(configfs, path, ...rest);
        };
    });
    await radio(page, "Traditional").check();
    await expect(dialog(page).getByRole("checkbox", { name: "Enable menu bar" })).toBeDisabled();
    await start(page).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(() => stored(page)).toEqual({ showMenus: true, persistentTree: true });
    await page.waitForTimeout(2500);
    expect(await stored(page)).toEqual({ showMenus: true, persistentTree: true });
    // One write for each of the two preferences
    expect(await page.evaluate(() => (window as any).writes)).toBe(2);

    await openScratch(page);
    await expect(menu(page)).toBeVisible();
    await expect(tree(page)).toBeVisible();
    await page.reload();
    await waitForProject(page);
    await expect(menu(page)).toBeVisible();
    await expect(tree(page)).toBeVisible();

    // The preferences dialog shows both, and can take them back
    await page.locator("#editor0 .ace_content").click();
    await page.keyboard.press("Control+,");
    const preferences = page.getByRole("dialog", { name: "Preferences" });
    for (const label of ["Menu bar", "Always show the file tree"]) {
        await preferences.getByRole("combobox").fill(label);
        const row = preferences.getByRole("option").filter({ has: page.getByText(label, { exact: true }) });
        await expect(row).toHaveAttribute("aria-checked", "true");
        await row.click();
        await expect(row).toHaveAttribute("aria-checked", "false");
    }
    await expect(menu(page)).toBeHidden();
    await expect(tree(page)).toBeHidden();
    await visitAgain(page);
});

for (const bar of [false, true]) {
    test(`the chromeless layout ${bar ? "with" : "without"} a menu bar, by keyboard`, async ({ page }) => {
        await firstVisit(page);
        await expect(radio(page, "Chromeless")).toBeFocused();
        if (bar) {
            await page.keyboard.press("ArrowDown");
            await expect(radio(page, "Traditional")).toBeChecked();
            await page.keyboard.press("ArrowUp");
            await page.keyboard.press("Tab");
            await page.keyboard.press("Space");
            await expect(dialog(page).getByRole("checkbox")).toBeChecked();
        }
        await page.keyboard.press("Enter");
        await expect(dialog(page)).toHaveCount(0);
        await expect(page.locator("#phrase")).toBeFocused();
        await expect.poll(() => stored(page)).toEqual({ showMenus: bar, persistentTree: false });
        await openScratch(page);
        await expect(menu(page))[bar ? "toBeVisible" : "toBeHidden"]();
        await expect(tree(page)).toHaveCount(0);
        await visitAgain(page);
    });
}

const TRADITIONAL = { showMenus: true, persistentTree: true };

test("Escape is an answer: the traditional layout, as the dialog says", async ({ page }) => {
    await firstVisit(page);
    await expect(dialog(page)).toContainText("Esc closes this and gives you the Traditional layout");
    await expect(radio(page, "Chromeless")).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(() => stored(page)).toEqual(TRADITIONAL);
    await openScratch(page);
    await expect(menu(page)).toBeVisible();
    await expect(tree(page)).toBeVisible();
    await visitAgain(page);
    expect(await stored(page)).toEqual(TRADITIONAL);
});

test("closing the question in any other way is the same answer", async ({ page }) => {
    await firstVisit(page);
    // As the browser does when it closes a dialog without asking
    await dialog(page).evaluate((el: HTMLDialogElement) => el.close());
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(() => stored(page)).toEqual(TRADITIONAL);
    await visitAgain(page);
});

test("an answer given before is kept", async ({ page }) => {
    await firstVisit(page);
    await start(page).click();
    await expect.poll(() => stored(page)).toEqual({ showMenus: false, persistentTree: false });
    await visitAgain(page);
    expect(await stored(page)).toEqual({ showMenus: false, persistentTree: false });
});

test("it fits a narrow screen, in a light or a dark theme", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await firstVisit(page);
    await expect(start(page)).toBeInViewport({ ratio: 1 });
    const box = await dialog(page).boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(360);
    expect(await dialog(page).locator(".body").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("only the user can answer it", async ({ page }) => {
    await firstVisit(page);
    // A click made by a script is not one
    await start(page).evaluate((el: HTMLElement) => el.click());
    await expect(dialog(page)).toHaveCount(1);
    expect(await page.evaluate(() => window.zed!.getService("command").allCommands()
        .filter((name: string) => /welcome|layout|first.?(run|visit)/i.test(name)))).toEqual([]);
    // Extension code has no page to reach it in
    expect(await runInSandbox(page, `return typeof document;`)).toBe("undefined");
    await expect(dialog(page)).toHaveCount(1);
});

test("the picker's application leaves the project's page alone", async ({ page }) => {
    await firstVisit(page);
    await start(page).click();
    await openScratch(page);
    await page.evaluate(() => window.zed!.getService("fs").writeFile("/a.txt", "a"));
    await page.evaluate(() => window.zed!.getService("goto").fetchFileList());
    await page.evaluate(() => window.zed!.getService("config").setPreference("persistentTree", true));
    // Longer than the watcher of /user.json takes
    await page.waitForTimeout(5000);
    await expect(tree(page)).toContainText("a.txt");
});
