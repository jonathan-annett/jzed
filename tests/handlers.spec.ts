/**
 * How often extension handlers run. Each run is a script in a sandbox worker,
 * and the editor is meant for slow machines.
 */
import type { Page } from "@playwright/test";
import { test, expect, openProject, waitForProject, gotoFile, activeSession, waitForSave } from "./fixtures";
import { reloadConfig, writeUserConfig } from "./extension";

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
