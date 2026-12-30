/**
 * Installing the editor as an app: the part of the first-run dialog and the
 * command (app/js/lib/install.ts, first_run.ts, window_commands.js).
 *
 * The editor believes only events that the browser itself sent, and a test
 * cannot make one. So most of these tests stand between the two: a script that
 * Playwright runs before the first script of the page replaces
 * `window.addEventListener` for the two events, and hands the editor objects
 * that say they are trusted. The editor has no switch for this, and a script
 * that gets into the page later is too late for it. The last test uses the
 * real event of Chrome.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import { test, expect, openProject, runCommand, stubExternal } from "./fixtures";
import { runInSandbox, SETTLE, writeUserConfig } from "./extension";

type Outcome = "accepted" | "dismissed";
interface Browser {
    /** Sends the offer to the editor. The user will answer the question with `outcome` */
    offer(outcome: Outcome): void;
    installed(): void;
    /** How often the browser's question was shown */
    prompts: number;
    prevented: number;
}
declare global {
    interface Window {
        fakeBrowser: Browser;
    }
}

const COMMAND = "Help:Install as an App";
const GIVES = "jZed gets a window of its own, without the browser's address bar and tabs, and more key combinations reach the editor.";
const FROM_MENU = "Where the browser supports it, jZed can also be installed as an app, from the browser's own menu.";
const INSTALLED = "jZed is installed as an app. The layout you choose here applies in the app and in browser tabs.";

const part = (page: Page) => page.locator("dialog .install");
const install = (page: Page) => page.locator("dialog").getByRole("button", { name: "Install as an app" });
const chromeless = (page: Page) => page.locator("dialog").getByRole("radio", { name: "Chromeless" });
const start = (page: Page) => page.locator("#done");
const notice = (page: Page) => page.locator("#data-notices > [data-key=install]");
const prompts = (page: Page) => page.evaluate(() => window.fakeBrowser.prompts);
const offer = (page: Page, outcome: Outcome) => page.evaluate((outcome) => window.fakeBrowser.offer(outcome), outcome);

/** `early`: the offer comes as soon as the page has loaded, as Chrome's does */
async function fakeBrowser(page: Page, early?: Outcome) {
    await page.addInitScript((early) => {
        const listeners: Record<string, ((event: unknown) => void)[]> = { beforeinstallprompt: [], appinstalled: [] };
        const add = window.addEventListener;
        window.addEventListener = function(this: Window, type: string, listener: any, ...rest: any[]) {
            if (Object.hasOwn(listeners, type)) {
                listeners[type]!.push(listener);
            } else {
                add.call(this ?? window, type, listener, ...rest);
            }
        } as typeof window.addEventListener;
        const send = (type: string, event: object) => listeners[type]!.forEach((listener) => listener({ isTrusted: true, ...event }));
        window.fakeBrowser = {
            prompts: 0,
            prevented: 0,
            offer: (outcome) => send("beforeinstallprompt", {
                preventDefault: () => window.fakeBrowser.prevented++,
                prompt: async () => { window.fakeBrowser.prompts++; },
                userChoice: Promise.resolve({ outcome })
            }),
            installed: () => send("appinstalled", {})
        };
        if (early) {
            add.call(window, "load", () => window.fakeBrowser.offer(early));
        }
    }, early);
}

async function firstVisit(page: Page) {
    await page.goto("/editor.html");
    await expect(start(page)).toBeVisible();
}

const asApp = (page: Page) => page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (query) => query === "(display-mode: standalone)" ? real("all") : real(query);
});

const layout = (page: Page) => page.evaluate(() => {
    const config = window.zed!.getService("config");
    return [config.getPreference("showMenus"), config.getPreference("persistentTree")];
});

test("an offer made before the dialog is there gives a button, and accepting it is no answer about the layout", async ({ page }) => {
    await fakeBrowser(page, "accepted");
    await firstVisit(page);
    await expect(install(page)).toBeVisible();
    await expect(part(page)).toContainText(GIVES);
    await expect(part(page)).not.toContainText(FROM_MENU);
    expect(await page.evaluate(() => window.fakeBrowser.prevented)).toBe(1);
    expect(await prompts(page)).toBe(0);
    await expect(chromeless(page)).toBeFocused();

    await install(page).click();
    await expect(part(page)).toHaveText(INSTALLED);
    await expect(install(page)).toHaveCount(0);
    expect(await prompts(page)).toBe(1);
    // Still the question about the layout, with nothing chosen or saved
    await expect(chromeless(page)).toBeChecked();
    expect(await layout(page)).toEqual([undefined, false]);
    // The button had the focus and is gone: the keyboard still works
    await expect(start(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog")).toHaveCount(0);
    await expect.poll(() => layout(page)).toEqual([true, true]);
});

test("a no leaves the button, which works again with the browser's next offer", async ({ page }) => {
    await fakeBrowser(page, "dismissed");
    await firstVisit(page);
    await install(page).click();
    await expect.poll(() => prompts(page)).toBe(1);
    await expect(install(page)).toBeVisible();
    await expect(install(page)).toBeFocused();
    await offer(page, "dismissed");
    await expect(install(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(() => prompts(page)).toBe(2);
    await expect(install(page)).toBeVisible();

    // No other offer: it does not pretend
    await install(page).click();
    await expect(part(page)).toHaveText(FROM_MENU);
    expect(await prompts(page)).toBe(2);
    await expect(start(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("dialog")).toHaveCount(0);
    await expect.poll(() => layout(page)).toEqual([false, false]);
});

test("without an offer there is a line, which becomes the button when the offer comes", async ({ page }) => {
    await fakeBrowser(page);
    await firstVisit(page);
    await expect(part(page)).toHaveText(FROM_MENU);
    await expect(install(page)).toHaveCount(0);
    await offer(page, "accepted");
    await expect(install(page)).toBeVisible();
    await expect(part(page)).toContainText(GIVES);
    await expect(chromeless(page)).toBeFocused();
    // Installed from the browser's menu instead
    await page.evaluate(() => window.fakeBrowser.installed());
    await expect(part(page)).toHaveText(INSTALLED);
    await expect(chromeless(page)).toBeFocused();
    // Return in the choice is the answer, as ever
    await page.keyboard.press("Enter");
    await expect(page.locator("dialog")).toHaveCount(0);
    expect(await prompts(page)).toBe(0);
    await expect.poll(() => layout(page)).toEqual([false, false]);
});

test("the installed app says nothing about installing", async ({ page }) => {
    await asApp(page);
    await fakeBrowser(page, "accepted");
    await firstVisit(page);
    await expect(part(page)).toBeEmpty();
    await offer(page, "accepted");
    await expect(part(page)).toBeEmpty();
    await expect(page.locator("dialog")).not.toContainText(/install/i);
});

test("a script in the page can neither fake the offer nor press the button", async ({ page }) => {
    await firstVisit(page);
    const faked = await page.evaluate(() => {
        const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }),
            { prompt: () => Promise.resolve(), userChoice: Promise.resolve({ outcome: "accepted" }) });
        window.dispatchEvent(event);
        window.dispatchEvent(new Event("appinstalled"));
        return event.defaultPrevented;
    });
    expect(faked).toBe(false);
    await expect(part(page)).toHaveText(FROM_MENU);

    await fakeBrowser(page, "accepted");
    await firstVisit(page);
    await install(page).evaluate((el: HTMLElement) => el.click());
    expect(await prompts(page)).toBe(0);
    await expect(install(page)).toBeVisible();
});

test("the command asks the browser, or says what is true", async ({ page }) => {
    await fakeBrowser(page);
    await openProject(page, "scratch:");
    await runCommand(page, COMMAND);
    await expect(notice(page)).toContainText("The browser has not offered to install jZed. It may be installed already, " +
        "or the browser's own menu may have an entry for it.");
    expect(await prompts(page)).toBe(0);
    await notice(page).getByRole("button", { name: "Dismiss" }).click();

    await offer(page, "dismissed");
    await runCommand(page, COMMAND);
    await expect.poll(() => prompts(page)).toBe(1);
    await offer(page, "accepted");
    await runCommand(page, COMMAND);
    await expect.poll(() => prompts(page)).toBe(2);
    await expect(notice(page)).toHaveCount(0);
    await runCommand(page, COMMAND);
    await expect(notice(page)).toContainText("jZed is installed as an app.");
    expect(await prompts(page)).toBe(2);
});

test("the command in the installed app says so, from the Help menu", async ({ page }) => {
    await asApp(page);
    await fakeBrowser(page, "accepted");
    await openProject(page, "scratch:");
    await writeUserConfig(page, `{ preferences: { showMenus: true } }`);
    const bar = page.locator("#main-menu");
    await bar.locator("> ul > li > a", { hasText: "Help" }).click();
    await bar.getByRole("menuitem", { name: "Install as an App" }).click();
    await expect(notice(page)).toContainText("jZed is already running as an app.");
    expect(await prompts(page)).toBe(0);
});

test("no extension can run the command or take its name", async ({ page }) => {
    await fakeBrowser(page, "accepted");
    await openProject(page, "scratch:");
    const answer = await runInSandbox(page, `${SETTLE}
        const session = require("zed/session");
        return settle(session.callCommand(info.path, ${JSON.stringify(COMMAND)}));`);
    expect(answer).toContain("Only the user can run " + COMMAND);
    expect(await prompts(page)).toBe(0);
    await writeUserConfig(page, `{ commands: { ${JSON.stringify(COMMAND)}: { scriptUrl: "/x.js" } } }`);
    expect(await page.evaluate((name) => {
        const command = window.zed!.getService("command");
        return [command.isUserOnly(name), "scriptUrl" in command.lookup(name), "sandboxed" in command.lookup(name)];
    }, COMMAND)).toEqual([true, false, false]);
});

test("Chrome's own offer reaches the dialog", async ({ playwright, baseURL, launchOptions, channel, headless }) => {
    // As in manifest.spec.ts: a profile of its own, and no waiting for a visit of half a minute
    const profile = mkdtempSync(path.join(tmpdir(), "jzed-install-"));
    const context = await playwright.chromium.launchPersistentContext(profile, {
        ...launchOptions, channel, headless, baseURL, args: ["--bypass-app-banner-engagement-checks"]
    });
    try {
        const external: string[] = [];
        await stubExternal(context, external);
        const page = context.pages()[0] ?? await context.newPage();
        await firstVisit(page);
        await expect(install(page)).toBeVisible();
        await expect(chromeless(page)).toBeFocused();
        expect(external).toEqual([]);
    } finally {
        await context.close();
        rmSync(profile, { recursive: true, force: true });
    }
});
