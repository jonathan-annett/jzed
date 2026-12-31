/**
 * The path labels over the editors (`.pathbar .path`): each split has one, and
 * its place comes from a `pathbar-*` class that follows the split's own
 * `editor-*` class. At no time may two labels that are shown lie on one spot.
 */
import type { Page } from "@playwright/test";
import { test, expect, openProject, waitForProject, gotoFile, runCommand } from "./fixtures";
import { writeFile } from "./extension";

interface Bar {
    /** Its `pathbar-*` classes */
    places: string[];
    text: string;
    /** The box of its label, or null if the label is not shown */
    box: { left: number; top: number; right: number; bottom: number } | null;
}

/** Runs in the page: every path bar, with where its label is drawn */
function readBars(): Bar[] {
    return [...document.querySelectorAll(".pathbar")].map((bar) => {
        const path = bar.querySelector(".path")!;
        const rect = path.getBoundingClientRect();
        const shown = path.getClientRects().length > 0 && rect.width > 0 && rect.height > 0 &&
            getComputedStyle(path).visibility !== "hidden";
        return {
            places: [...bar.classList].filter((cls) => cls.startsWith("pathbar-")),
            text: path.textContent ?? "",
            box: shown ? { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom } : null
        };
    });
}

/** Every bar has one place, and no two labels that are shown share any of their area */
function expectApart(bars: Bar[], when: string) {
    expect.soft(bars.length, `three path bars ${when}`).toBe(3);
    for (const bar of bars) {
        expect.soft(bar.places.length, `one place for "${bar.text}" ${when}: ${JSON.stringify(bar.places)}`).toBe(1);
    }
    const shown = bars.filter((bar) => bar.box !== null);
    for (let i = 0; i < shown.length; i++) {
        for (let j = i + 1; j < shown.length; j++) {
            const a = shown[i].box!;
            const b = shown[j].box!;
            const overlap = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
            expect.soft(overlap, `"${shown[i].text}" and "${shown[j].text}" on one spot ${when}`).toBe(false);
        }
    }
}

/**
 * Keeps what the path bars were like when the last of them was put into the
 * page. An observer is told of that as soon as the code that made them has
 * returned, which is before anything that is done later, such as a change of
 * the splits.
 */
async function recordFirstBars(page: Page) {
    await page.addInitScript(`(() => {
        const readBars = ${readBars.toString()};
        const observer = new MutationObserver(() => {
            if (document.querySelectorAll(".pathbar").length === 3) {
                observer.disconnect();
                window.__firstBars = readBars();
            }
        });
        observer.observe(document, { childList: true, subtree: true });
    })()`);
}

const firstBars = (page: Page) => page.evaluate(() => (window as any).__firstBars as Bar[] | undefined);

test("the path bars have their places as soon as they are made", async ({ page }) => {
    await recordFirstBars(page);
    await openProject(page, "scratch:");
    const bars = (await firstBars(page))!;
    expect(bars, "the bars were seen when they were made").toBeDefined();
    expectApart(bars, "when they were made");
    expect(bars.map((bar) => bar.places[0])).toEqual(["pathbar-single", "pathbar-disabled", "pathbar-disabled"]);
    expect(bars.filter((bar) => bar.box !== null).map((bar) => bar.text)).toEqual(["No file"]);
});

test("a saved preview split that is not restored leaves one label, the file's", async ({ page }) => {
    await openProject(page, "scratch:");
    await writeFile(page, "fs", "/check.js", "// text");
    await writeFile(page, "fs", "/.zedstate", JSON.stringify({
        split: "preview-0",
        "session.current": ["/check.js"],
        "session.open": {}
    }));
    // Leave before the editor saves its own state over this one
    await page.reload();
    await waitForProject(page);
    await expect(page.locator(".pathbar .path").first()).toHaveText("/check.js");
    const bars = await page.evaluate(readBars);
    expectApart(bars, "with a file open");
    expect(bars.filter((bar) => bar.box !== null).map((bar) => bar.text)).toEqual(["/check.js"]);
});

test("the labels stay apart with a file open, in one split and in more", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/check.js");
    await expect(page.locator(".pathbar.active .path")).toHaveText("/check.js");
    let bars = await page.evaluate(readBars);
    expectApart(bars, "with one split");
    expect(bars.filter((bar) => bar.box !== null).map((bar) => bar.text)).toEqual(["/check.js"]);

    for (const [command, places] of [
        ["Split:Vertical Two", ["pathbar-vsplit2-left-0", "pathbar-vsplit2-right-0", "pathbar-disabled"]],
        ["Split:Vertical Three", ["pathbar-vsplit3-left", "pathbar-vsplit3-middle", "pathbar-vsplit3-right"]],
        ["Split:One", ["pathbar-single", "pathbar-disabled", "pathbar-disabled"]]
    ] as const) {
        await runCommand(page, command);
        await expect.poll(() => page.evaluate(readBars).then((all) => all.map((bar) => bar.places.join(" ")))).toEqual(places);
        bars = await page.evaluate(readBars);
        expectApart(bars, `after ${command}`);
        expect(bars.filter((bar) => bar.box !== null).length, `a label for each split after ${command}`)
            .toBe(places.filter((place) => place !== "pathbar-disabled").length);
    }
});
