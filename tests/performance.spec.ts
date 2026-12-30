/**
 * Records the performance numbers, and on the built site holds a cold load (no
 * cache, no storage) to budgets. The reasons for the numbers: requests do not
 * depend on the machine, and the limit leaves room for a few new files, while
 * unbundled scripts or a fetch for each configuration file go over it; KiB
 * leaves room for about 80 KiB of growth; the times are about 2.5 times what
 * was measured at 4x CPU, for a two-core machine under load, so they catch a
 * large slowdown only. The picker's requests and KiB were set again, lower,
 * when the screenshots of the first visit were removed. Note that the dev server sends files uncompressed and
 * unbundled, that the preview server of the built site compresses, and that CPU throttling applies to the page's main thread only,
 * not to the sandbox workers.
 */
import { writeFileSync, mkdirSync } from "node:fs";
import type { Browser, Request } from "@playwright/test";
import { countingProxy } from "./counting_proxy";
import { test, expect, stubExternal, waitForProject } from "./fixtures";

interface Sample {
    readyMs: number;
    requests: number;
    bytes: number;
}

const RUNS = 3;
/**
 * `requests` and `KiB`: most that the server may send for a cold load. `readyMs`:
 * most that it may take with the CPU slowed four times.
 */
const TARGETS = [
    { name: "picker", url: "/editor.html", ready: "#item-list a", budget: { requests: 16, KiB: 600, readyMs: 3000 } },
    { name: "project", url: "/editor.html?url=scratch%3A&title=Scratch", ready: null,
        budget: { requests: 14, KiB: 580, readyMs: 2500 } }
] as const;
const PROXY_PORT = 4185;

async function measure(browser: Browser, baseURL: string, target: (typeof TARGETS)[number], throttle: number): Promise<Sample> {
    // A new context each time: empty cache and empty storage
    const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 720 } });
    await stubExternal(context, []);
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });

    const finished: Promise<number>[] = [];
    const count = (request: Request) => {
        if (new URL(request.url()).hostname === "localhost") {
            finished.push(request.sizes().then((s) => s.responseBodySize + s.responseHeadersSize));
        }
    };
    context.on("requestfinished", count);

    await page.goto(target.url);
    const ready = await page.waitForFunction(
        (selector) => {
            if (selector) {
                return document.querySelector(selector) ? performance.now() : false;
            }
            const zed = window.zed;
            if (!zed || document.querySelector("#wait-logo")) {
                return false;
            }
            const session = zed.getService("editor").getActiveEditor().getSession();
            return session.filename && zed.getService("modes").allModes().length > 0 ? performance.now() : false;
        },
        target.ready,
        { polling: "raf", timeout: 60_000 }
    );
    const readyMs = Math.round((await ready.jsonValue()) as number);
    // Stop counting first. Requests still finish after this point, and a
    // sizes() call that nobody awaits is rejected by context.close(): an
    // unhandled rejection, which ends the test
    context.off("requestfinished", count);
    const sizes = await Promise.all(finished);
    await context.close();
    return { readyMs, requests: sizes.length, bytes: sizes.reduce((a, b) => a + b, 0) };
}

function median(values: number[]) {
    return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
}

test("performance baseline", async ({ browser, baseURL }, testInfo) => {
    // The dev server's numbers are not what a user gets and nothing is held to
    // them; that it loads is what the smoke tests check
    test.skip(testInfo.project.name === "dev", "only the built site is measured");
    test.setTimeout(300_000);
    const results: Record<string, unknown>[] = [];
    for (const target of TARGETS) {
        for (const throttle of [1, 4]) {
            const samples: Sample[] = [];
            for (let i = 0; i < RUNS; i++) {
                samples.push(await measure(browser, baseURL!, target, throttle));
            }
            results.push({
                target: target.name,
                cpu: `${throttle}x`,
                readyMs: median(samples.map((s) => s.readyMs)),
                requests: median(samples.map((s) => s.requests)),
                KiB: Math.round(median(samples.map((s) => s.bytes)) / 1024)
            });
        }
    }
    console.log(`Performance, ${testInfo.project.name}:`);
    console.table(results);
    mkdirSync("test-results", { recursive: true });
    writeFileSync(`test-results/performance-${testInfo.project.name}.json`, JSON.stringify(results, null, 2));
    expect(results).toHaveLength(TARGETS.length * 2);
    if (testInfo.project.name === "built") {
        for (const target of TARGETS) {
            const slow = results.find((result) => result.target === target.name && result.cpu === "4x")!;
            expect(slow.readyMs, `${target.name}: ms until ready at 4x CPU`).toBeLessThanOrEqual(target.budget.readyMs);
        }
    }
});

test("a cold load stays within its budget of requests and bytes", async ({ browser, baseURL }, testInfo) => {
    test.skip(testInfo.project.name !== "built", "the dev server neither bundles nor compresses");
    const proxy = await countingProxy(PROXY_PORT, Number(new URL(baseURL!).port));
    try {
        for (const target of TARGETS) {
            const context = await browser.newContext({ baseURL: `http://localhost:${PROXY_PORT}` });
            await stubExternal(context, []);
            const page = await context.newPage();
            proxy.sent.length = 0;
            await page.goto(target.url);
            if (target.ready) {
                await page.locator(target.ready).first().waitFor();
            } else {
                await waitForProject(page);
            }
            // What is still on its way counts too: wait until nothing has come for a while
            let count = 0;
            while (count !== proxy.sent.length) {
                count = proxy.sent.length;
                await page.waitForTimeout(1500);
            }
            const paths = proxy.sent.map((sent) => sent.path);
            const KiB = Math.round(proxy.sent.reduce((sum, sent) => sum + sent.bytes, 0) / 1024);
            console.log(`Cold ${target.name}: ${paths.length} requests, ${KiB} KiB`);
            expect(paths.filter((path) => path.startsWith("/config/")), "configuration files fetched one by one").toEqual([]);
            expect(paths.length, `${target.name} requests: ${paths.join(" ")}`).toBeLessThanOrEqual(target.budget.requests);
            expect(KiB, `${target.name} KiB`).toBeLessThanOrEqual(target.budget.KiB);
            await context.close();
        }
    } finally {
        await proxy.close();
    }
});
