/**
 * The entry of a project among the recent ones is written when the project
 * starts to open (`pushProject` in app/js/history.web.js), so that a page which
 * is left at once has written it, and the picker, which reads the list once,
 * shows the project. Only the step that shortens the list to the preference
 * waits: 500 ms, again and again until the editor is there, and then for the
 * configuration.
 *
 * No test here waits for time to pass. That later step is held back in the page
 * and let go by the test, so the order of events is the same on every machine.
 */
import type { Page } from "@playwright/test";
import { expect, openProject, test } from "./fixtures";
import { projectMarker, sessionProjectId } from "../app/js/fs/session_address.ts";
import { shared } from "./session_relay";

const NAME = "Recent entry";
const list = (page: Page) => page.evaluate(() => JSON.parse(localStorage.recentProjects || "[]") as { name: string; url: string }[]);
const stored = (page: Page) => list(page).then((projects) => projects.map(({ url }) => url));
const entry = (page: Page) => page.locator("#item-list a").filter({ hasText: NAME });

/**
 * In every page from now on, the step of `pushProject` that waits 500 ms (the
 * one that shortens the list) does not run by itself: `__letGo()` runs what has been held. It is known by its
 * delay and by asking for the configuration service, in both builds
 */
async function holdTheEntry(page: Page) {
    await page.addInitScript(() => {
        const held: (() => void)[] = [];
        const real = window.setTimeout;
        const patched = (handler: TimerHandler, delay?: number, ...rest: unknown[]) => {
            if (delay === 500 && typeof handler === "function" && /getService\(["'`]config["'`]\)/.test(String(handler))) {
                held.push(handler as () => void);
                return 0;
            }
            return real(handler, delay, ...rest);
        };
        Object.assign(window, {
            setTimeout: patched,
            __held: () => held.length,
            __letGo: () => held.splice(0).forEach((step) => step())
        });
    });
}
const held = (page: Page) => page.evaluate(() => (window as unknown as { __held(): number }).__held());
const letGo = (page: Page) => page.evaluate(() => (window as unknown as { __letGo(): void }).__letGo());

/** Lets the held steps go, and returns when each of them has done its work */
async function letGoAndWait(page: Page) {
    await letGo(page);
    // The steps wait for this same promise, and they asked first
    await page.evaluate(() => window.zed!.getService("config").whenLoaded());
}

test("a project is among the recent ones as soon as it starts to open", async ({ page }) => {
    await holdTheEntry(page);
    const { project } = await shared(page, { "a.txt": "x\n" }, { name: NAME });
    // Nothing but the opening itself has happened: the later step has not run
    expect(await held(page)).toBeGreaterThan(0);
    expect(await list(page)).toEqual([{ name: NAME, url: project.url }]);
    // The later step has nothing to add
    await letGoAndWait(page);
    expect(await list(page)).toEqual([{ name: NAME, url: project.url }]);
    await page.goto("/editor.html");
    await expect(entry(page)).toHaveCount(1);
});

test("a project that was opened is among the recent ones, however soon its page is left", async ({ page }) => {
    await holdTheEntry(page);
    await shared(page, { "a.txt": "x\n" }, { name: NAME });
    // The page is left before the half second is over: the later step never runs
    await page.goto("/editor.html");
    await expect(page.locator("#item-list")).toBeVisible();
    await expect(entry(page)).toHaveCount(1);
});

test("the later step only shortens the list: what happened meanwhile stays", async ({ page }) => {
    await holdTheEntry(page);
    await openProject(page, "scratch:");
    const [scratch] = await list(page);
    expect(scratch!.url).toBe("scratch:");
    // Everything in one go, before any held step runs
    await page.evaluate(() => {
        const history = window.zed!.getService("history");
        history.pushProject("One", "manual:");
        history.pushProject("Two", "config:");
        void history.renameProject("config:", "Renamed");
        history.pushProject("Three", "gh:some/where:main");
        void history.removeProject("gh:some/where:main");
        // One that is there goes to the top and keeps its name
        history.pushProject("Again", "manual:");
    });
    const before = [{ name: "One", url: "manual:" }, { name: "Renamed", url: "config:" }, scratch];
    expect(await list(page)).toEqual(before);
    await letGoAndWait(page);
    // Short enough: nothing is written back from an older copy
    expect(await list(page)).toEqual(before);

    expect(await page.evaluate(() => window.zed!.getService("config").setPreference("recentFolderHistory", 2))).toBe(true);
    await page.evaluate(() => window.zed!.getService("history").pushProject("Four", "gh:else/where:main"));
    expect((await list(page)).length).toBe(4);
    await letGoAndWait(page);
    expect(await list(page)).toEqual([{ name: "Four", url: "gh:else/where:main" }, before[0]]);
});

test("the later step of one tab keeps what another tab has added", async ({ page, context }) => {
    await holdTheEntry(page);
    const { project } = await shared(page, { "a.txt": "x\n" }, { name: NAME });
    const other = await context.newPage();
    await holdTheEntry(other);
    await openProject(other, "scratch:");
    expect(await stored(other)).toEqual(["scratch:", project.url]);
    await letGoAndWait(page);
    expect(await stored(page)).toEqual(["scratch:", project.url]);
    await letGoAndWait(other);
    expect(await stored(other)).toEqual(["scratch:", project.url]);
    await other.close();
});

test("a project that was deleted in this browser is not listed, at once or later", async ({ page }) => {
    await holdTheEntry(page);
    const { project } = await shared(page, { "a.txt": "x\n" }, { name: NAME });
    await letGoAndWait(page);
    // As another tab leaves it when it forgets the session: no mark, and no entry
    await page.evaluate(([marker, url]) => {
        localStorage.removeItem(marker!);
        void window.zed!.getService("history").removeProject(url!);
        window.zed!.getService("history").pushProject("Late", url!);
    }, [projectMarker(sessionProjectId(project.url)!), project.url]);
    expect(await stored(page)).toEqual([]);
    await letGoAndWait(page);
    expect(await stored(page)).toEqual([]);
});
