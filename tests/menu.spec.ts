/** The menu bar of the traditional layout. */
import menu, { type MenuItem } from "../app/js/lib/menu_items";
import { test, expect, openProject, gotoFile } from "./fixtures";
import { writeUserConfig } from "./extension";

const commands = (items: readonly MenuItem[]): string[] =>
    items.flatMap((item) => [...(item.command ? [item.command] : []), ...commands(item.items ?? [])]);

test("every entry of the menu bar names a command that exists", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.js");
    const missing = await page.evaluate((names) =>
        names.filter((name) => !window.zed!.getService("command").lookup(name)), commands(menu));
    expect(missing).toEqual([]);
});

test("the menu bar opens the preferences for themes, and offers nothing a web page cannot do", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.js");
    await writeUserConfig(page, `{ preferences: { showMenus: true } }`);
    const bar = page.locator("#main-menu");
    await expect(bar).toBeVisible();
    // The entries of a menu are made when it is opened
    for (const item of menu) {
        await bar.locator("> ul > li > a", { hasText: item.name }).click();
        const entries = bar.locator("> ul > li.open > ul");
        await expect(entries.getByRole("menuitem").first()).toBeVisible();
        for (const gone of ["Commit Changes", "Reset Changes", "List", "Maximize", "Minimize"]) {
            await expect(entries.getByText(gone, { exact: true })).toHaveCount(0);
        }
        await page.keyboard.press("Escape");
    }
    await bar.locator("> ul > li > a", { hasText: "Configuration" }).click();
    await bar.locator("a", { hasText: /^Themes/ }).click();
    await expect(page.getByRole("dialog", { name: "Preferences" })).toBeVisible();
});

test("window commands that a web page cannot carry out say so", async ({ page }) => {
    await openProject(page, "scratch:");
    for (const name of ["Window:Maximize", "Window:Minimize", "Window:List"]) {
        await page.evaluate((name) => {
            const edit = window.zed!.getService("editor").getActiveEditor();
            return window.zed!.getService("command").exec(name, edit, edit.getSession());
        }, name);
        await expect(page.locator("#data-notices")).toContainText(`The command \u201c${name}\u201d did not work`);
    }
});
