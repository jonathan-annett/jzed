/**
 * Opening a folder with many files. The times are printed, not judged, apart
 * from a generous bound: OPFS is not a user's disk. LARGE_FILES changes the
 * number of files.
 */
import { test, expect, waitForProject } from "./fixtures";
import { openFolder } from "./local_folder";

const COUNT = Number(process.env.LARGE_FILES ?? 5000);
const LISTED = Math.min(COUNT, 20_000);

test("a folder with several thousand files", async ({ page }, testInfo) => {
    test.setTimeout(600_000);
    await openFolder(page);
    const address = page.url();
    await page.evaluate(async (count) => {
        const project = await (await navigator.storage.getDirectory()).getDirectoryHandle("project");
        let directory = project;
        for (let i = 0; i < count; i++) {
            if (i % 100 === 0) {
                directory = await project.getDirectoryHandle("dir" + i / 100, { create: true });
            }
            await directory.getFileHandle("file" + i + ".js", { create: true });
        }
    }, COUNT);

    const cdp = await page.context().newCDPSession(page);
    const rows = [];
    for (const rate of [1, 4]) {
        await cdp.send("Emulation.setCPUThrottlingRate", { rate });
        // The longest stretch for which the page could not respond
        await page.addInitScript(() => {
            (window as any).longest = 0;
            new PerformanceObserver((list) => {
                for (const entry of list.getEntries()) {
                    (window as any).longest = Math.max((window as any).longest, entry.duration);
                }
            }).observe({ type: "longtask", buffered: true });
        });
        const start = Date.now();
        await page.goto(address);
        await waitForProject(page);
        await page.waitForFunction(() => !document.querySelector("#blockui"), undefined, { timeout: 120_000 });
        const usable = Date.now() - start;
        await page.waitForFunction(
            (count) => window.zed!.getService("goto").getFileCache().length >= count,
            LISTED,
            { timeout: 300_000, polling: 100 }
        );
        const listed = Date.now() - start;
        // One letter typed into the goto bar
        await page.keyboard.press("Control+e");
        await expect(page.locator("#gotoinput")).toBeVisible();
        const typed = Date.now();
        await page.keyboard.type("9");
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve))));
        const keystroke = Date.now() - typed;
        await page.keyboard.press("Escape");
        const longest = await page.evaluate(() => Math.round((window as any).longest));
        rows.push({ files: COUNT, cpu: rate + "x", usableMs: usable, allListedMs: listed, keystrokeMs: keystroke, longestTaskMs: longest });
        expect(listed).toBeLessThan(COUNT * 20 + 30_000);
    }
    console.log(`Large folder, ${testInfo.project.name}:`);
    console.table(rows);
    if (COUNT > 20_000) {
        await expect(page.locator("#data-notices")).toContainText("very large");
    }
});
