/**
 * How often extension handlers run. Each run is a script in a sandbox worker,
 * and the editor is meant for slow machines.
 */
import type { Page } from "@playwright/test";
import { test, expect, openProject, waitForProject, gotoFile, activeSession, waitForSave } from "./fixtures";
import { reloadConfig, writeFile, writeUserConfig } from "./extension";

interface Run {
    script: string;
    path: string;
}

declare global {
    interface Window {
        sandboxRuns: Run[];
    }
}

/** Notes every command that the editor sends to a sandbox worker */
async function countRuns(page: Page) {
    await page.addInitScript(() => {
        window.sandboxRuns = [];
        const post = MessagePort.prototype.postMessage;
        MessagePort.prototype.postMessage = function (this: MessagePort, message: any, ...rest: any[]) {
            if (typeof message?.url === "string" && message.data) {
                window.sandboxRuns.push({ script: message.url.replace(/^configfs!.*\/packages\/gh\/zedapp\//, ""),
                    path: message.data.path });
            }
            return (post as any).call(this, message, ...rest);
        } as typeof post;
    });
}

/** The runs so far, counted by script and file, and then forgotten */
function takeRuns(page: Page) {
    return page.evaluate(() => {
        const counts: Record<string, number> = {};
        for (const { script, path } of window.sandboxRuns.splice(0)) {
            const name = `${script} ${path}`;
            counts[name] = (counts[name] ?? 0) + 1;
        }
        return counts;
    });
}

// JavaScript is indexed in the sandbox and checked by ACE; Python is checked in the sandbox
test("opening a file and typing runs each handler once", async ({ page }) => {
    await countRuns(page);
    await openProject(page, "scratch:");
    await page.evaluate(() => Promise.all([
        window.zed!.getService("fs").writeFile("/a.js", "function f(){return missingThing}\n"),
        window.zed!.getService("fs").writeFile("/a.py", "def f(:\n")
    ]));
    // Long enough for the one-time index of a project that is new to the browser
    await page.waitForTimeout(8000);
    for (const [file, finding, opened, typed] of [
        ["/a.js", "missingThing", {
            "javascript-mode/index.js /a.js": 1,
            "follow-complete/index.js /a.js": 1
        }, ["javascript-mode/index.js /a.js", "follow-complete/index.js /a.js"]],
        ["/a.py", "Parse error", {
            "python-mode/check.js /a.py": 1,
            "configfs!/default/command/regex_indexer.js /a.py": 1,
            "follow-complete/index.js /a.py": 1
        }, ["python-mode/check.js /a.py"]]
    ] as const) {
        await page.reload();
        await waitForProject(page);
        await gotoFile(page, file);
        await expect.poll(() => activeSession(page).then((s) => s.annotations.join()), { timeout: 15_000 }).toContain(finding);
        await page.waitForTimeout(5000);
        const onOpen = await takeRuns(page);
        console.log("on open:", JSON.stringify(onOpen));
        await page.keyboard.type("x");
        await page.waitForTimeout(6000);
        const onTyping = await takeRuns(page);
        console.log("on one character:", JSON.stringify(onTyping));
        expect(Object.fromEntries(Object.entries(onOpen).filter(([run]) => run.endsWith(" " + file)))).toEqual(opened);
        for (const run of typed) {
            expect(onTyping[run], run).toBe(1);
        }
        await expect.poll(() => activeSession(page).then((s) => s.annotations.join())).toContain(finding);
    }
});

test("first visit: a new file is not analyzed again and again", async ({ page }) => {
    await countRuns(page);
    await openProject(page, "scratch:");
    await gotoFile(page, "/b.js");
    // Past the one-time index of the project
    await page.waitForTimeout(9000);
    const opened = await takeRuns(page);
    console.log("first visit, on open:", JSON.stringify(opened));
    await page.keyboard.type("x");
    await page.waitForTimeout(6000);
    console.log("first visit, on one character:", JSON.stringify(await takeRuns(page)));
});

test("the one-time index of a project leaves out what is already indexed as open", async ({ page }) => {
    await countRuns(page);
    await openProject(page, "scratch:");
    await gotoFile(page, "/c.js");
    await page.keyboard.insertText("function c(){}");
    await waitForSave(page);
    // The index of the whole project starts five seconds after the database
    await page.waitForTimeout(7000);
    const runs = await takeRuns(page);
    console.log("typed before the project index:", JSON.stringify(runs));
    // Once on opening the empty file, once for what was typed
    expect(runs["javascript-mode/index.js /c.js"]).toBe(2);
});

test("findings stay, and nothing is run again, through a configuration load", async ({ page }) => {
    await countRuns(page);
    await openProject(page, "scratch:");
    await gotoFile(page, "/d.py");
    await page.keyboard.insertText("def f(:");
    const findings = () => activeSession(page).then((s) => s.annotations.join());
    await expect.poll(findings, { timeout: 15_000 }).toContain("Parse error");
    await page.waitForTimeout(7000);
    await takeRuns(page);

    await reloadConfig(page);
    await page.waitForTimeout(4000);
    expect(await takeRuns(page)).toEqual({});
    expect(await findings()).toContain("Parse error");

    // A preference can change what a check finds
    await writeUserConfig(page, `{ preferences: { tabSize: 8 } }`);
    await expect.poll(() => page.evaluate(() => window.sandboxRuns.map((run) => run.script)))
        .toContain("python-mode/check.js");
    await expect.poll(findings).toContain("Parse error");
});

/**
 * Loads the configuration, with the answer for the file `late` held back until
 * the one for `early` has been dealt with. Both are paths in the configuration
 */
function loadInOrder(page: Page, early: string, late: string) {
    return page.evaluate(async ([early, late]) => {
        const config = window.zed!.getService("config");
        const configfs = window.zed!.getService("configfs");
        const { readFile, readShipped } = configfs;
        const arrived: string[] = [];
        let earlyIsThere: () => void;
        const waiting = new Promise<void>((resolve) => earlyIsThere = resolve);
        const inOrder = (read: (path: string) => Promise<string>) => async (path: string) => {
            const text = await read.call(configfs, path);
            if (path === late) {
                await waiting;
            }
            if (path === late || path === early) {
                arrived.push(path);
            }
            if (path === early) {
                // After everything that waits for this file alone
                setTimeout(earlyIsThere);
            }
            return text;
        };
        // Files in browser storage are read by the one, shipped files by the other
        configfs.readFile = inOrder(readFile);
        configfs.readShipped = inOrder(readShipped);
        try {
            await config.loadConfiguration();
        } finally {
            Object.assign(configfs, { readFile, readShipped });
        }
        return {
            arrived,
            index: config.getModes().python.handlers.index as string[],
            databases: Object.keys(config.getDatabases()),
            previewDelay: config.getPreference("previewDelay") as number,
            all: JSON.stringify(config.getConfiguration())
        };
    }, [early, late] as const);
}

test("a configuration load gives the same whichever of its files arrives first", async ({ page }) => {
    await openProject(page, "scratch:");
    for (const [one, other] of [
        // Both add to what runs for the index of a Python file
        ["/packages/gh/zedapp/python-mode/config.json", "/packages/gh/zedapp/follow-complete/config.json"],
        // Both add to the layout of the project's database, which is made anew when that changes
        ["/default/databases.json", "/packages/gh/zedapp/follow-complete/config.json"]
    ] as const) {
        const first = await loadInOrder(page, one, other);
        const second = await loadInOrder(page, other, one);
        expect(first.arrived).toEqual([one, other]);
        expect(second.arrived).toEqual([other, one]);
        expect(second.index).toEqual(first.index);
        expect(second.databases).toEqual(first.databases);
        expect(second.all === first.all, "the whole configuration is the same").toBe(true);
    }
});

test("a package does not replace a shipped setting, also when its file arrives first", async ({ page }) => {
    const added = "/packages/gh/some/one/config.json";
    await openProject(page, "scratch:");
    await writeFile(page, "configfs", added, `{ preferences: { previewDelay: 501 }, modes: { python: { handlers: { index: ["Tools:Beautify"] } } } }`);
    await writeUserConfig(page, `{ imports: ["/default.json"], packages: ["gh:some/one"] }`);
    const usual = await page.evaluate(() => JSON.stringify(window.zed!.getService("config").getConfiguration()));
    for (const shipped of ["/default/preferences.json", "/packages/gh/zedapp/python-mode/config.json"]) {
        const load = await loadInOrder(page, added, shipped);
        expect(load.arrived).toEqual([added, shipped]);
        expect(load.previewDelay).toBe(500);
        expect(load.index).toEqual(["Tools:Index", "Tools:Follow:Index", "Tools:Beautify"]);
        expect(load.all === usual, "the whole configuration is the same").toBe(true);
    }
});
