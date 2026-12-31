/**
 * The entry of a project among the recent ones is written late: `pushProject`
 * (app/js/history.web.js) waits 500 ms, again and again until the editor is
 * there, and then for the configuration. A page that is left before that has
 * written nothing, and the picker, which reads the list once, does not show the
 * project.
 *
 * No test here waits for time to pass. The step that writes the entry is held
 * back in the page and let go by the test, so the order of events is the same
 * on every machine.
 */
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { shared } from "./session_relay";

const NAME = "Recent entry";
const stored = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.recentProjects || "[]") as { url: string }[]).map(({ url }) => url));
const entry = (page: Page) => page.locator("#item-list a").filter({ hasText: NAME });

/**
 * In every page from now on, the step of `pushProject` that waits 500 ms does
 * not run by itself: `__letGo()` runs what has been held. It is known by its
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

test("a project is among the recent ones once its entry has been written", async ({ page }) => {
    await holdTheEntry(page);
    const { project } = await shared(page, { "a.txt": "x\n" }, { name: NAME });
    // The project is open and can be worked in, and nothing says that it was opened
    expect(await held(page)).toBeGreaterThan(0);
    expect(await stored(page)).not.toContain(project.url);
    await letGo(page);
    await expect.poll(() => stored(page)).toContain(project.url);
    await page.goto("/editor.html");
    await expect(entry(page)).toHaveCount(1);
});

test("a project that was opened is among the recent ones, however soon its page is left", async ({ page }) => {
    // Not so yet: the entry is written half a second or more after the project opens, and a page
    // that is left before then (to the picker, by a reload, by closing the tab) takes it along.
    // The picker reads the list once, so the project is not shown there later either.
    // The correction, in app/js/history.web.js, is a later stage; this mark goes with it
    test.fail();
    await holdTheEntry(page);
    await shared(page, { "a.txt": "x\n" }, { name: NAME });
    // As far as the test above: only the page is left now, before the half second is over
    await page.goto("/editor.html");
    await expect(page.locator("#item-list")).toBeVisible();
    await expect(entry(page)).toHaveCount(1);
});
