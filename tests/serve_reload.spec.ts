/**
 * Live reload of the static server: saving a file of the served project loads
 * its site tabs again. docs/static-server.md, section 3.9.
 */
import type { Page } from "@playwright/test";
import { writeFile } from "./extension";
import { expect, gotoFile, openProject, runCommand, test } from "./fixtures";
import { openFolder, write } from "./local_folder";
import { stopWorkers } from "./serve_host";
import { notice, openSite, startServing, trust } from "./serve_editor";

/** Longer than the debounce and a reload take, for "nothing happens" */
const QUIET = 2_000;
const ICON = "<link rel=icon href=data:,>";
const SWITCH = "Reload the site when a file is saved";

/** How often each tab has loaded a document */
function counted(site: Page) {
    const count = { loads: 0 };
    site.on("load", () => count.loads++);
    return count;
}

/** Types into the open file and saves it, or several files, one right after the other */
async function save(page: Page, ...files: [path: string, text: string][]) {
    await page.bringToFront();
    for (const [path, text] of files) {
        await gotoFile(page, path);
        await page.evaluate((text) => window.zed!.getService("editor").getActiveEditor().getSession().setValue(text), text);
        await runCommand(page, "File:Save");
    }
}

/** No automatic saving: a test says when */
async function manualSaving(page: Page) {
    await page.evaluate(() => {
        const config = window.zed!.getService("config");
        const real = config.getPreference;
        config.getPreference = (name: string) => name === "saveTimeout" ? 0 : real.call(config, name);
    });
}

async function scratch(page: Page, files: Record<string, string>) {
    await openProject(page, "scratch:");
    for (const [path, content] of Object.entries(files)) {
        await writeFile(page, "fs", path, content);
    }
    await manualSaving(page);
}

const page1 = (text: string) => `<!doctype html>${ICON}<h1>${text}</h1>`;

test("a save loads each site tab of the project once, and the switch stops and restores that", async ({ page }) => {
    await scratch(page, { "/index.html": page1("one"), "/b.txt": "b", "/.env": "secret" });
    const control = await startServing(page);
    await expect(control.getByRole("checkbox", { name: SWITCH })).toBeChecked();
    await expect(notice(page)).toContainText("The site reloads when a file is saved; a switch in the server tab turns that off.");
    const site = await openSite(control);
    const other = await openSite(control);
    const loads = [counted(site), counted(other)];
    const seen = () => loads.map((count) => count.loads);

    // Typing alone does nothing, although the text on screen is what is served
    await page.bringToFront();
    await gotoFile(page, "/index.html");
    await page.keyboard.type("x");
    await page.waitForTimeout(QUIET);
    expect(seen()).toEqual([0, 0]);

    await save(page, ["/index.html", page1("two")]);
    await expect(site.locator("h1")).toHaveText("two");
    await expect(other.locator("h1")).toHaveText("two");
    await page.waitForTimeout(QUIET);
    expect(seen()).toEqual([1, 1]);

    // Several saves in quick succession: one reload
    await page.evaluate(async () => {
        const events = window.zed!.getService("eventbus");
        for (let i = 0; i < 10; i++) {
            events.emit("sessionsaved", { filename: "/index.html" } as never);
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
    });
    await page.waitForTimeout(QUIET);
    expect(seen()).toEqual([2, 2]);

    // A file that is not served
    await save(page, ["/.env", "other"]);
    await page.waitForTimeout(QUIET);
    expect(seen()).toEqual([2, 2]);

    await control.getByRole("checkbox", { name: SWITCH }).uncheck();
    await save(page, ["/index.html", page1("three")]);
    await page.waitForTimeout(QUIET);
    expect(seen()).toEqual([2, 2]);
    await expect(site.locator("h1")).toHaveText("two");

    // Start again: the new server tab has the switch as it was left
    await page.bringToFront();
    const second = await startServing(page);
    const box = second.getByRole("checkbox", { name: SWITCH });
    await expect(box).not.toBeChecked();
    await expect(notice(page)).not.toContainText("The site reloads");
    await box.check();
    await save(page, ["/b.txt", "new"]);
    await expect(site.locator("h1")).toHaveText("three");
    await expect(other.locator("h1")).toHaveText("three");
    expect(seen()).toEqual([3, 3]);

    // Stopped: the switch cannot be moved and saves do nothing
    await second.locator("#stop").click();
    await expect(box).toBeDisabled();
    await save(page, ["/b.txt", "newer"]);
    await page.waitForTimeout(QUIET);
    expect(seen()).toEqual([3, 3]);
});

test("the editor's own saving, a new file and a deleted one reload the site, also after the worker was stopped", async ({ page }) => {
    await openProject(page, "scratch:");
    await writeFile(page, "fs", "/index.html", page1("one"));
    const site = await openSite(await startServing(page));
    const count = counted(site);

    await stopWorkers(site);
    // Typed, and saved by the editor itself
    await page.bringToFront();
    await gotoFile(page, "/index.html");
    await page.evaluate((text) => window.zed!.getService("editor").getActiveEditor().getSession().setValue(text), page1("two"));
    await expect(site.locator("h1")).toHaveText("two");
    await expect.poll(() => count.loads).toBe(1);
    await page.waitForTimeout(QUIET);

    // Once more: a new file
    await stopWorkers(site);
    await save(page, ["/new.txt", "new"]);
    await expect.poll(() => count.loads).toBeGreaterThan(1);
    await page.waitForTimeout(QUIET);
    const before = count.loads;
    await page.evaluate(() => window.zed!.getService("session_manager").deleteFile("/new.txt"));
    await expect.poll(() => count.loads).toBe(before + 1);
});

test("a file changed on disk in a folder reloads the site", async ({ page }) => {
    await openFolder(page, { "/index.html": page1("one") });
    await trust(page);
    const site = await openSite(await startServing(page, null));
    await page.bringToFront();
    // On screen, so that the editor watches it
    await gotoFile(page, "/index.html");
    const count = counted(site);
    await page.waitForTimeout(QUIET);
    expect(count.loads).toBe(0);
    await write(page, "/index.html", page1("from disk"));
    await expect(site.locator("h1")).toHaveText("from disk");
    await page.waitForTimeout(QUIET);
    expect(count.loads).toBe(1);
});

test("saves in one project leave the site of another alone, and a hostile page can do nothing about reloading", async ({ page, context, problems }) => {
    await scratch(page, {
        "/index.html": page1("Scratch"),
        // Tries what a served page has: the worker, the channel between server tabs, storage
        "/attack.js": `window.attack = async () => {
            const registration = await navigator.serviceWorker.ready;
            for (const message of [{ type: "changed" }, { type: "reload", on: false }]) {
                registration.active.postMessage(message);
                navigator.serviceWorker.controller.postMessage(message);
                new BroadcastChannel("__jzed__:server-tabs").postMessage(message);
                window.postMessage(message, "*");
            }
            localStorage.setItem("reload", "false");
        }`,
        "/attack.html": `<!doctype html>${ICON}<script src=attack.js></script>`
    });
    const control = await startServing(page);
    const site = await openSite(control);
    const attacker = await openSite(control);
    await attacker.goto(new URL("/attack.html", attacker.url()).href);

    const folder = await context.newPage();
    await openFolder(folder, { "/index.html": page1("Folder") });
    await trust(folder);
    await manualSaving(folder);
    const otherControl = await startServing(folder, null);
    const otherSite = await openSite(otherControl);
    expect(new URL(otherSite.url()).origin).not.toBe(new URL(site.url()).origin);

    const loads = [counted(site), counted(attacker), counted(otherSite)];
    const seen = () => loads.map((count) => count.loads);
    await attacker.evaluate(() => (window as any).attack());
    await attacker.waitForTimeout(QUIET);
    expect(seen()).toEqual([0, 0, 0]);

    // A server tab of its own, scripted: its switch is not the editor's
    const [fake] = await Promise.all([context.waitForEvent("page"), attacker.evaluate(() => void window.open("/__jzed__/control.html"))]);
    await fake.waitForLoadState();
    await fake.evaluate(() => {
        const box = document.getElementById("reload") as HTMLInputElement;
        box.disabled = false;
        box.click();
        box.dispatchEvent(new Event("change"));
    });
    await expect(control.getByRole("checkbox", { name: SWITCH })).toBeChecked();
    await fake.close();

    // Still on, and only this project's tabs
    await save(page, ["/index.html", page1("changed")]);
    await expect(site.locator("h1")).toHaveText("changed");
    await expect.poll(seen).toEqual([1, 1, 0]);
    await page.waitForTimeout(QUIET);
    expect(seen()).toEqual([1, 1, 0]);

    await save(folder, ["/index.html", page1("Folder changed")]);
    await expect(otherSite.locator("h1")).toHaveText("Folder changed");
    await page.waitForTimeout(QUIET);
    expect(seen()).toEqual([1, 1, 1]);

    // With the switch off, what the page sends does not turn it on
    await control.getByRole("checkbox", { name: SWITCH }).uncheck();
    await attacker.evaluate(() => {
        for (const message of [{ type: "reload", on: true }, { type: "changed" }]) {
            navigator.serviceWorker.controller!.postMessage(message);
            new BroadcastChannel("__jzed__:server-tabs").postMessage(message);
        }
    });
    await save(page, ["/index.html", page1("again")]);
    await page.waitForTimeout(QUIET);
    expect(seen()).toEqual([1, 1, 1]);
    await expect(control.getByRole("checkbox", { name: SWITCH })).not.toBeChecked();
    problems.errors.length = 0;
});
