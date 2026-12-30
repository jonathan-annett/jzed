/**
 * Chrome's popup blocker and the server tab. Playwright switches the blocker
 * off, so this starts Chrome with it on. It allows a new tab for about five
 * seconds after a click or a key press.
 */
import type { Page } from "@playwright/test";
import { writeFile, writeUserConfig } from "./extension";
import { expect, openProject, runCommand, test as base } from "./fixtures";
import { notice, openSite, question, START, trust } from "./serve_editor";

const test = base.extend({});
test.use({
    launchOptions: [async ({ launchOptions }, use) => {
        await use({ ...launchOptions, ignoreDefaultArgs: ["--disable-popup-blocking"] });
    }, { scope: "worker" }]
});

async function openScratch(page: Page) {
    await openProject(page, "scratch:");
    await writeFile(page, "fs", "/index.html", "<link rel=icon href=data:,><h1>Home</h1>");
}

/** Runs a command when the last click or key press is too long ago to count */
function runLater(page: Page, name: string) {
    return page.evaluate((name) => new Promise<boolean>((resolve) => setTimeout(() => {
        const edit = window.zed!.getService("editor").getActiveEditor();
        resolve(navigator.userActivation.isActive);
        void window.zed!.getService("command").exec(name, edit, edit.getSession());
    }, 6_000)), name);
}

async function expectServing(control: Page) {
    await expect(control.locator("#status")).toHaveText("Serving");
    // "Open site" is a click of its own, in the other tab
    const site = await openSite(control);
    await expect(site.locator("h1")).toHaveText("Home");
    await site.close();
    await control.close();
}

test("the server tab may open from a key, the menu, the command box and the question", async ({ page, context }) => {
    test.setTimeout(90_000);
    await openScratch(page);
    await trust(page);
    await writeUserConfig(page, `{ preferences: { showMenus: true }, keys: { "${START}": "Ctrl-Shift-Y" } }`);
    const bar = page.locator("#main-menu");
    await expect(bar).toBeVisible();

    const opens = async (how: () => Promise<unknown>) => {
        await page.bringToFront();
        const [control] = await Promise.all([context.waitForEvent("page"), how()]);
        await expectServing(control);
        await expect(notice(page)).toContainText("The server tab was closed");
    };
    await opens(async () => {
        await page.evaluate(() => window.zed!.getService("editor").getActiveEditor().focus());
        await page.keyboard.press("Control+Shift+Y");
    });
    await opens(async () => {
        await bar.locator("> ul > li > a", { hasText: "Tools" }).click();
        await bar.locator("a", { hasText: /^Static Server/ }).click();
        await bar.locator("a", { hasText: /^Start/ }).click();
    });
    await opens(() => runCommand(page, START));

    // Answered after a long time: the click on the answer is what counts
    await page.evaluate(() => localStorage.removeItem("zedTrustedProjects"));
    await opens(async () => {
        await runCommand(page, START);
        await page.waitForTimeout(6_000);
        await question(page).getByRole("button", { name: "Serve with network" }).click();
    });
});

test("where the server tab is blocked, a notice says so and has a button that opens it", async ({ page, context }) => {
    await openScratch(page);
    await trust(page);
    expect(await runLater(page, START)).toBe(false);
    await expect(notice(page)).toContainText("The browser blocked the server tab, so nothing is served yet. This button opens it.");
    expect(context.pages()).toHaveLength(1);
    const [control] = await Promise.all([context.waitForEvent("page"), notice(page).getByRole("button", { name: "Open server tab" }).click()]);
    await expectServing(control);
});

test("the server tab opens at once, however long the rest takes to load", async ({ page, context }) => {
    await openScratch(page);
    await trust(page);
    await page.route(/\/serving[-.]/, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 6_000));
        await route.continue();
    });
    const [control] = await Promise.all([context.waitForEvent("page"), runCommand(page, START)]);
    // Its message was kept
    await expect(control.locator("#status")).toHaveText("Serving", { timeout: 15_000 });
});
