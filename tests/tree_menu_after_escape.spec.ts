/**
 * A right click in the file tree that opens no menu: after a menu of the menu
 * bar was closed with Escape, and while the list of files changes.
 */
import type { Page } from "@playwright/test";
import { test, expect, openProject, gotoFile, runCommand, waitForSave } from "./fixtures";
import { writeFile, writeUserConfig } from "./extension";

const tree = (page: Page) => page.locator("#file-tree");
const node = (page: Page, title: string) => tree(page).locator("a.dynatree-title", { hasText: new RegExp("^" + title + "$") });
const menu = (page: Page) => page.getByRole("menu");
/** The entries of the tree's menu; the menu bar has entries of its own */
const labels = (page: Page) => menu(page).getByRole("menuitem").evaluateAll((all) => all.map((el) => el.getAttribute("aria-label")));

/** A project with two files and the menu bar; the tree is shown only when asked for */
async function project(page: Page) {
    await openProject(page, "scratch:");
    for (const path of ["/a.js", "/note.md"]) {
        await gotoFile(page, path);
        await page.keyboard.type("// " + path);
        await waitForSave(page);
    }
    await writeUserConfig(page, "{ preferences: { showMenus: true } }");
    await expect(page.locator("#main-menu")).toBeVisible();
}

async function showTree(page: Page) {
    await runCommand(page, "Navigate:File Tree");
    // Until it has taken the focus, the tree opens nothing
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest("#file-tree"))).toBe(true);
}

/** Another file appears in the folder, and the tree shows it */
async function addFile(page: Page, name: string) {
    await writeFile(page, "fs", "/" + name, "text");
    await page.evaluate(() => window.zed!.getService("goto").fetchFileList());
    await expect(node(page, name.replace(".", "\\."))).toBeVisible();
}

test("after a menu of the menu bar was closed with Escape, a right click in the tree opens its menu", async ({ page }) => {
    await project(page);
    const bar = page.locator("#main-menu");
    await bar.locator("> ul > li > a", { hasText: "Help" }).click();
    await expect(bar.locator("> ul > li.open > ul").getByRole("menuitem").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(bar.locator("> ul > li.open")).toHaveCount(0);

    await showTree(page);
    // The first context menu of the page: its code is fetched now
    await node(page, "note\\.md").click({ button: "right" });
    await expect(menu(page)).toBeVisible();
    await expect(menu(page)).toHaveAttribute("aria-label", "note.md");
    expect(await labels(page)).toEqual(["Open", "Open in Split", "Open as Preview", "Rename…", "Delete…", "Copy Path"]);
});

test("a right click opens the menu also when another file appears while the menu is being fetched", async ({ page }) => {
    // What is wrong: the user right-clicks a file, and before the code of the menu
    // has arrived (the first menu of a page) the list of files changes, by a file
    // that has nothing to do with the one that was clicked. The tree makes its
    // entries again and drops the menu that was asked for (refill() in
    // app/js/tree.js calls closeMenu() for every change of the list). No menu
    // opens and nothing says why; a second right click works.
    // The fix is a later stage. Until then this test is expected to fail; when the
    // fault is fixed it turns red, and this mark is to be removed.
    test.fail();
    await project(page);
    await showTree(page);

    // The order of events is set here, not left to chance: the code of the menu
    // arrives only after the list has changed
    let arrive!: () => void;
    const changed = new Promise<void>((resolve) => (arrive = resolve));
    let asked!: () => void;
    const fetching = new Promise<void>((resolve) => (asked = resolve));
    await page.route(/menu_context/, async (route) => {
        asked();
        await changed;
        await route.continue();
    });
    await node(page, "note\\.md").click({ button: "right" });
    await fetching;
    await addFile(page, "other.txt");
    const arrived = page.waitForResponse(/menu_context/);
    arrive();
    expect((await arrived).ok()).toBe(true);

    // The file that was clicked is still there, and so its menu is due
    await expect(node(page, "note\\.md")).toBeVisible();
    await expect(menu(page)).toBeVisible();
    await expect(menu(page)).toHaveAttribute("aria-label", "note.md");
});

test("a menu that is open stays when another file appears", async ({ page }) => {
    // What is wrong: the same cause as above, seen a moment later. The menu of a
    // file is open, the list of files changes by another file, and the menu is
    // closed under the pointer although its file is still there. (A menu whose
    // file went is closed on purpose: tree_menu.spec.ts has that.)
    // The fix is a later stage; this mark is to be removed with it.
    test.fail();
    await project(page);
    await showTree(page);
    await node(page, "note\\.md").click({ button: "right" });
    await expect(menu(page)).toBeVisible();
    await addFile(page, "other.txt");
    await expect(menu(page)).toBeVisible();
    await expect(menu(page)).toHaveAttribute("aria-label", "note.md");
});
