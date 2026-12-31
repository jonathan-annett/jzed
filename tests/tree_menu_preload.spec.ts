/**
 * The code of the file tree's menu is fetched ahead, once the tree is shown and
 * the browser is idle, so that the first right click need not wait for it. The
 * editor's start does not fetch it, nor does a page without a tree.
 */
import type { Page } from "@playwright/test";
import { test, expect, openPicker, openProject, gotoFile, runCommand, waitForSave } from "./fixtures";

/** The file of the menu: in dev by its own name, built with a hash after it */
const MENU = /\/menu_context[-.]/;

const tree = (page: Page) => page.locator("#file-tree");
const node = (page: Page, title: string) => tree(page).locator("a.dynatree-title", { hasText: new RegExp("^" + title + "$") });
const menu = (page: Page) => page.getByRole("menu");
const notices = (page: Page) => page.locator("#data-notices > div");
const UPDATED = "jZed has been updated. Load the page again.";

/** A project with two files; the tree is shown only when asked for */
async function project(page: Page) {
    await openProject(page, "scratch:");
    for (const path of ["/a.js", "/note.md"]) {
        await gotoFile(page, path);
        await page.keyboard.type("// " + path);
        await waitForSave(page);
    }
}

async function showTree(page: Page) {
    await runCommand(page, "Navigate:File Tree");
    // Until it has taken the focus, the tree opens nothing
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest("#file-tree"))).toBe(true);
}

/** The requests for the menu's code, as they are made */
function requests(page: Page) {
    const seen: string[] = [];
    page.on("request", (request) => {
        if (MENU.test(request.url())) {
            seen.push(request.url());
        }
    });
    return seen;
}

/**
 * Resolves when the browser has been idle: what the page had arranged for that
 * moment before has been done by then, since idle callbacks are called in order
 */
const idle = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestIdleCallback(() => done())));

test("once the tree is shown the menu's code is fetched, without a right click", async ({ page }) => {
    await project(page);
    const seen = requests(page);
    const fetched = page.waitForResponse(MENU);
    await showTree(page);
    expect((await fetched).ok()).toBe(true);
    await expect(menu(page)).toHaveCount(0);
    // The menu that follows fetches nothing
    await node(page, "note\\.md").click({ button: "right" });
    await expect(menu(page)).toBeVisible();
    await expect(menu(page)).toHaveAttribute("aria-label", "note.md");
    expect(seen).toHaveLength(1);
});

test("a right click while the code is being fetched waits for that fetch, and makes no other", async ({ page }) => {
    await project(page);
    const seen = requests(page);
    // The order of events is set here: the code arrives only after the right click
    let arrive!: () => void;
    const clicked = new Promise<void>((resolve) => (arrive = resolve));
    let asked!: () => void;
    const fetching = new Promise<void>((resolve) => (asked = resolve));
    await page.route(MENU, async (route) => {
        asked();
        await clicked;
        await route.continue();
    });
    await showTree(page);
    await fetching;
    await node(page, "note\\.md").click({ button: "right" });
    // Its code is not there, so neither is the menu
    await expect(menu(page)).toHaveCount(0);
    const arrived = page.waitForResponse(MENU);
    arrive();
    expect((await arrived).ok()).toBe(true);
    await expect(menu(page)).toBeVisible();
    await expect(menu(page)).toHaveAttribute("aria-label", "note.md");
    expect(seen).toHaveLength(1);

    // And none for the next menu
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
    await node(page, "a\\.js").click({ button: "right" });
    await expect(menu(page)).toHaveAttribute("aria-label", "a.js");
    expect(seen).toHaveLength(1);
});

test("a fetch ahead that fails brings no message of the tree's own, and the next right click fetches again", async ({ page, problems }, testInfo) => {
    await project(page);
    const seen = requests(page);
    let failed = false;
    await page.route(MENU, (route) => {
        if (failed) {
            return route.continue();
        }
        failed = true;
        return route.fulfill({ status: 404, body: "Not found" });
    });
    const refused = page.waitForResponse(MENU);
    await showTree(page);
    expect((await refused).status()).toBe(404);
    // The page has dealt with the answer
    await idle(page);
    await expect(menu(page)).toHaveCount(0);
    // The built editor says what it says of any part that it could not load
    // later: Vite sends its event only there. In dev nothing is shown
    const said = async () => {
        if (testInfo.project.name === "dev") {
            await expect(notices(page)).toHaveCount(0);
        } else {
            await expect(notices(page).locator("span")).toHaveText([UPDATED]);
            await expect(page.locator("body")).not.toContainText("TypeError");
        }
    };
    await said();
    // The browser reports the file that was not there; the tree reports nothing
    const NOT_THERE = /^Failed to load resource: .* 404 /;
    await expect.poll(() => problems.errors.length).toBeGreaterThan(0);
    expect(problems.errors.filter((error) => !NOT_THERE.test(error))).toEqual([]);
    expect(seen).toHaveLength(1);

    const fetched = page.waitForResponse(MENU);
    await node(page, "note\\.md").click({ button: "right" });
    expect((await fetched).ok()).toBe(true);
    await expect(menu(page)).toBeVisible();
    await expect(menu(page)).toHaveAttribute("aria-label", "note.md");
    expect(seen).toHaveLength(2);
    // Nothing more was said for the menu that opened
    await said();
    expect(problems.errors.splice(0).filter((error) => !NOT_THERE.test(error))).toEqual([]);
});

test("the project picker and an editor whose tree is not shown do not fetch the menu's code", async ({ page }) => {
    const seen = requests(page);
    await openPicker(page);
    await idle(page);
    expect(seen).toEqual([]);

    await project(page);
    await expect(tree(page)).toHaveCount(0);
    await idle(page);
    expect(seen).toEqual([]);

    // It is the tree that asks for it
    const fetched = page.waitForResponse(MENU);
    await showTree(page);
    expect((await fetched).ok()).toBe(true);
    expect(seen).toHaveLength(1);
});
