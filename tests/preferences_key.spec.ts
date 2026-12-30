/** The key of the preferences (Ctrl-, or Command-,) where no editor has the keyboard. */
import type { Page } from "@playwright/test";
import { test, expect, openPicker, openProject, gotoFile, activeSession, runCommand } from "./fixtures";
import { writeUserConfig } from "./extension";

const dialog = (page: Page) => page.locator("dialog");

async function opensAndCloses(page: Page, key = "Control+,") {
    await page.keyboard.press(key);
    await expect(dialog(page).getByRole("combobox")).toBeFocused();
    await expect(dialog(page)).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
}

test("the preferences key works in the project picker", async ({ page }) => {
    await openPicker(page);
    await expect(page.locator("#phrase")).toBeFocused();
    await opensAndCloses(page);
    await expect(page.locator("#phrase")).toBeFocused();
    // Also after a click on nothing
    await page.locator(".modal-view h1").click();
    await opensAndCloses(page);
    await expect(page.locator("#item-list")).toBeVisible();
});

test("the preferences key works in the file tree", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.txt");
    await page.keyboard.press("Control+t");
    const inTree = () => page.evaluate(() => !!document.activeElement?.closest("#file-tree"));
    await expect.poll(inTree).toBe(true);
    await opensAndCloses(page);
    // And the tree has the keyboard again
    await expect.poll(inTree).toBe(true);
    expect((await activeSession(page)).value).toBe("");
});

test("outside the editor it follows the key set in the configuration", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.txt");
    await writeUserConfig(page, `{ imports: ["/default.json"], keys: { "Configuration:Preferences": "Alt-Shift-P" } }`);
    await runCommand(page, "Navigate:File Tree");
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest("#file-tree"))).toBe(true);
    await page.keyboard.press("Control+,");
    await page.waitForTimeout(300);
    await expect(dialog(page)).toHaveCount(0);
    await opensAndCloses(page, "Alt+Shift+P");
});

test("only a key the user pressed opens them there", async ({ page }) => {
    await openPicker(page);
    await page.evaluate(() => {
        for (const target of [document.body, document.querySelector("#phrase")!]) {
            target.dispatchEvent(new KeyboardEvent("keydown", { key: ",", keyCode: 188, ctrlKey: true, bubbles: true }));
        }
    });
    await page.waitForTimeout(300);
    await expect(dialog(page)).toHaveCount(0);
});
