/** The start-up marks (app/js/lib/marks.ts), which the live checks read. */
import type { Page } from "@playwright/test";
import { test, expect, openPicker, openProject, gotoFile } from "./fixtures";

interface Mark {
    name: string;
    at: number;
    detail: string | null;
}

const marks = (page: Page): Promise<Mark[]> =>
    page.evaluate(() => performance.getEntriesByType("mark")
        .filter((entry) => entry.name.startsWith("jzed:"))
        .map((entry) => ({ name: entry.name.slice(5), at: entry.startTime, detail: (entry as PerformanceMark).detail })));

/** The first time of each name */
async function firstTimes(page: Page) {
    const times: Record<string, number> = {};
    for (const { name, at } of await marks(page)) {
        times[name] ??= at;
    }
    return times;
}

/** Every name of `order` is there, and not before the one in front of it */
async function expectInOrder(page: Page, ...order: string[]) {
    await expect.poll(async () => {
        const times = await firstTimes(page);
        return order.filter((name) => !(name in times));
    }).toEqual([]);
    const times = await firstTimes(page);
    const actual = [...order].sort((a, b) => times[a]! - times[b]!);
    expect(actual).toEqual(order);
}

test("opening a project leaves marks for each phase, in order", async ({ page, baseURL }) => {
    await openProject(page, "scratch:");
    await expectInOrder(page, "boot-start", "plugins-ready", "app-started", "files-listed", "config-load",
        "config-ready", "modes-ready", "editor-ready", "sessions-loaded");
    await expectInOrder(page, "boot-start", "state-loaded", "editor-ready");
    await gotoFile(page, "/a.js");
    await page.keyboard.insertText("var a;");
    await expectInOrder(page, "boot-start", "sandbox-frame", "sandbox-worker", "first-result");
    const all = await marks(page);
    // The dev server has no archives
    if (!baseURL!.endsWith(":4173")) {
        await expectInOrder(page, "boot-start", "config-archive", "config-ready");
    }
    // One load on opening a project: a later one is marked with its reason
    expect(all.filter((entry) => entry.name === "config-reload")).toEqual([]);
    await page.evaluate(() => window.zed!.getService("config").setPreference("tabSize", 8));
    await expect.poll(async () => (await marks(page)).filter((entry) => entry.name === "config-reload")
        .map((entry) => entry.detail)).toContain("preference-saved");
});

test("the project picker leaves marks, and loads the configuration once", async ({ page }) => {
    await openPicker(page);
    await expectInOrder(page, "boot-start", "app-started", "config-ready", "picker-shown");
    await expectInOrder(page, "boot-start", "first-run-shown");
    const names = (await marks(page)).map((entry) => entry.name);
    expect(names.filter((name) => name === "editor-ready")).toEqual([]);
    expect((await marks(page)).filter((entry) => entry.name === "config-load" && entry.detail !== "preference-saved" &&
        entry.detail !== "user-config-changed")).toHaveLength(1);
});

test("a configuration load asks browser storage only for what it holds, and uses that", async ({ page }) => {
    await openProject(page, "scratch:");
    const handlers = () => page.evaluate(() => window.zed!.getService("config").getHandlers().probe ?? null);
    const reads = () => page.evaluate(async () => {
        const configfs = window.zed!.getService("configfs");
        const read = configfs.readFile;
        const asked: string[] = [];
        configfs.readFile = (path: string) => {
            asked.push(path);
            return read(path);
        };
        await window.zed!.getService("config").loadConfiguration();
        configfs.readFile = read;
        // The themes are read by the theme service, after the load
        return asked.filter((path) => path.endsWith(".json")).sort();
    });
    expect(await reads()).toEqual(["/default.json", "/user.json"]);

    // A shipped file that the user has replaced
    await page.evaluate(() => window.zed!.getService("configfs")
        .writeFile("/default/handlers.json", `{ handlers: { probe: ["Mine"] } }`));
    expect(await reads()).toEqual(["/default.json", "/default/handlers.json", "/user.json"]);
    expect(await handlers()).toEqual(["Mine"]);

    await page.evaluate(() => window.zed!.getService("configfs").deleteFile("/default/handlers.json"));
    await reads();
    expect(await handlers()).toBeNull();
});
