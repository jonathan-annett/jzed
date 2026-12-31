/**
 * The focus ring of the dialogs (lib/modal.ts). The button or field that a
 * dialog gives the focus to has the ring, also when the dialog was opened with
 * the mouse, where the browser on its own shows none. A button that the mouse
 * gives the focus to stays as the browser draws it.
 */
import type { Locator, Page } from "@playwright/test";
import { test, expect, openProject, gotoFile, runCommand, waitForSave } from "./fixtures";
import { writeUserConfig } from "./extension";
import { question, START } from "./serve_editor";

const tree = (page: Page) => page.locator("#file-tree");
const item = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true });

/** The accent of the dark and of the light colours of a dialog */
const ACCENTS = ["rgb(138, 180, 248)", "rgb(11, 87, 208)"];

const outline = (button: Locator) => button.evaluate((el) => {
    const style = getComputedStyle(el);
    return { style: style.outlineStyle, width: style.outlineWidth, color: style.outlineColor, offset: style.outlineOffset };
});

async function expectRing(button: Locator) {
    const drawn = await outline(button);
    expect(drawn).toMatchObject({ style: "solid", width: "2px", offset: "1px" });
    expect(ACCENTS).toContain(drawn.color);
}

/** A project with the tree shown, and the keyboard in the tree */
async function projectWithTree(page: Page) {
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.js");
    await page.keyboard.type("// a");
    await waitForSave(page);
    await writeUserConfig(page, "{ preferences: { persistentTree: true } }");
    await expect(tree(page).locator("a.dynatree-title", { hasText: /^a\.js$/ })).toBeVisible();
    await runCommand(page, "Navigate:File Tree");
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest("#file-tree"))).toBe(true);
}

/** Opens the menu of the tree's empty part with the mouse */
async function rightClickTree(page: Page) {
    const box = (await tree(page).boundingBox())!;
    await page.mouse.click(box.x + 40, box.y + box.height - 40, { button: "right" });
    await expect(page.getByRole("menu")).toBeVisible();
}

test("a dialog opened with the mouse shows the ring on the button it gives the focus to", async ({ page }) => {
    await projectWithTree(page);
    await rightClickTree(page);
    await item(page, "Serve This Project").click();
    const dialog = question(page);
    const cancel = dialog.getByRole("button", { name: "Cancel" });
    await expect(cancel).toBeFocused();
    await expectRing(cancel);

    // A button that the mouse gives the focus to has no ring, as in any page;
    // and the one that had it has none left
    const other = dialog.getByRole("button", { name: "Serve with network" });
    await expect(other).toBeEnabled();
    const box = (await other.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await expect(other).toBeFocused();
    expect((await outline(other)).style).toBe("none");
    expect((await outline(cancel)).style).toBe("none");
    // Let go beside the button: nothing is pressed
    await page.mouse.move(box.x + box.width / 2, box.y - 30);
    await page.mouse.up();
    await expect(dialog).toBeVisible();
    await expect(other).toBeFocused();
    expect((await outline(other)).style).toBe("none");

    // The keyboard shows where it is, as before
    await page.keyboard.press("Tab");
    const next = dialog.getByRole("button", { name: "Serve, blocking most network access" });
    await expect(next).toBeFocused();
    await expectRing(next);
    expect((await outline(other)).style).toBe("none");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
});

test("a dialog opened with the keyboard shows the ring on the button it gives the focus to", async ({ page }) => {
    await openProject(page, "scratch:");
    await runCommand(page, START);
    const dialog = question(page);
    const cancel = dialog.getByRole("button", { name: "Cancel" });
    await expect(cancel).toBeFocused();
    await expectRing(cancel);
    // The others can be reached once they can be pressed
    await expect(dialog.getByRole("button", { name: "Serve with network" })).toBeEnabled();
    await page.keyboard.press("Shift+Tab");
    await expect(cancel).not.toBeFocused();
    expect((await outline(cancel)).style).toBe("none");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
});

test("the menu of the tree shows its entry by its background, without a ring, when the mouse opened it", async ({ page }) => {
    await projectWithTree(page);
    await rightClickTree(page);
    const first = item(page, "New File Here…");
    await expect(first).toBeFocused();
    expect((await outline(first)).style).toBe("none");
    // Pointing at another entry gives it the focus, and no ring
    const second = item(page, "Serve This Project");
    await second.hover();
    await expect(second).toBeFocused();
    expect((await outline(second)).style).toBe("none");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
});
