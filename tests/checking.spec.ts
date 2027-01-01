/**
 * Syntax checking: ACE's own workers for the languages that it has one for, the
 * `check` handlers in the sandbox for the others, and what the configuration
 * may change about it.
 */
import type { Page } from "@playwright/test";
import { CHECK_WORKER_FILES } from "../app/ace_files";
import { reloadConfig, runInSandbox, writeFile, writeUserConfig } from "./extension";
import { activeSession, expect, gotoFile, openProject, runCommand, test, waitForProject } from "./fixtures";

/** What the gutter shows: the row (from 1), the kind and the text of each, in the order of the text. */
const findings = (page: Page) => page.evaluate(() =>
    window.zed!.getService("editor").getActiveSession().getAnnotations()
        .map((found: any) => ({ ...found }))
        .sort((a: any, b: any) => a.row - b.row || a.column - b.column)
        .map((found: any) => `${found.row + 1} ${found.type}: ${found.text}`) as string[]);

/** The scripts of the workers that check on the editor's origin. */
const checkers = (page: Page) => page.workers().map((worker) => new URL(worker.url()))
    .filter((url) => !url.hostname.startsWith("sandbox.") && url.protocol !== "blob:").map((url) => url.pathname);

/**
 * No checker runs on the editor's origin. The browser tells Playwright that a worker has gone a moment after the page
 * has ended it, so one that was ended just now may still be listed: this waits for it to go, and then looks once more,
 * for one that should not have been started.
 */
async function expectNoCheckers(page: Page) {
    await expect.poll(() => checkers(page)).toEqual([]);
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(checkers(page)).toEqual([]);
}

/** Records which of their scripts are loaded. */
function loadedCheckers(page: Page): string[] {
    const loaded: string[] = [];
    page.context().on("request", (request) => {
        const { pathname } = new URL(request.url());
        if (/^\/ace\/worker|^\/checkers\/|evil/.test(pathname)) {
            loaded.push(pathname);
        }
    });
    return loaded;
}

async function open(page: Page, file: string, content: string) {
    await writeFile(page, "fs", file, content);
    await gotoFile(page, file);
    await expect.poll(() => activeSession(page).then((session) => session.value)).toBe(content);
}

const MODERN = `import { readFile as read } from "node:fs/promises";
import data from "./data.json" with { type: "json" };

const config = await read("x.json", "utf8");
const big = 123_456_789n * 0b1010n;

export class Counter extends Map {
    count = 0;
    #secret = 1_000;
    static #made = 0;
    static shared = new Counter();
    ["computed" + big] = 0xFF_FF;
    static {
        Counter.#made ??= 1;
        this.ready = Counter.#made > 0;
    }
    static has(value) { return #secret in value; }
    get secret() { return this.#secret; }
    #hidden(first, ...rest) { return first ?? rest.at(-1) ?? this?.label?.[0] ?? this.count; }
    static async *#walk(items) { for await (const item of items) yield item; }
    handler = (event) => { this.#hidden(event?.target, 1); };
    async load(url, { signal, ...options } = {}) {
        this.count ||= 2;
        this.count **= 2;
        try { return await (await fetch(url, { signal, ...options })).json(); } catch { return null; }
        finally { for await (const x of Counter.#walk([])) console.log(x); }
    }
}
export const load = async () => (await import("./other.js")).default;
export { config as settings, data };
export * as everything from "./all.js";
`;

test("modern JavaScript has no findings, and a mistake in it has one", async ({ page }) => {
    await openProject(page, "scratch:");
    await open(page, "/mistake.js", MODERN + "\nexport const total = big + missingThing;\n");
    await expect.poll(() => findings(page)).toEqual(["33 warning: 'missingThing' is not defined."]);
    // Drawn with the next frame
    await expect(page.locator("#editor0 .ace_gutter-cell.ace_warning")).toHaveText(["33"]);
    // The word is marked in the text
    expect(await page.evaluate(() => window.zed!.getService("editor").getActiveSession().annotations.length)).toBe(1);

    // The worker follows what is typed
    await page.evaluate(() => {
        const session = window.zed!.getService("editor").getActiveSession();
        session.replace({ start: { row: 32, column: 27 }, end: { row: 32, column: 39 } }, "1n");
    });
    await expect.poll(() => findings(page)).toEqual([]);
    await expect(page.locator("#editor0 .ace_gutter-cell.ace_warning")).toHaveCount(0);
    expect(await page.evaluate(() => window.zed!.getService("editor").getActiveSession().annotations.length)).toBe(0);

    await page.keyboard.press("Control+End");
    await page.keyboard.insertText("if (config {}\n");
    await expect.poll(() => findings(page).then((found) => found[0])).toMatch(/^34 error: Unexpected token/);
});

test("a finding of another file never shows, and an old one does not stay", async ({ page }) => {
    await openProject(page, "scratch:");
    await open(page, "/one.js", "export const a = firstThing;\n");
    await expect.poll(() => findings(page)).toEqual(["1 warning: 'firstThing' is not defined."]);
    await open(page, "/two.js", "export const a = 1;\n");
    await page.waitForTimeout(1500);
    expect(await findings(page)).toEqual([]);
    await gotoFile(page, "/one.js");
    expect(await findings(page)).toEqual(["1 warning: 'firstThing' is not defined."]);
    await runCommand(page, "Configuration:Mode:Plain Text");
    await expect.poll(() => activeSession(page).then((session) => session.mode)).toBe("text");
    expect(await findings(page)).toEqual([]);
    await page.waitForTimeout(1500);
    expect(await findings(page)).toEqual([]);
    await expect.poll(() => checkers(page)).toEqual([]);
});

const JAVASCRIPT = "/checkers/javascript_worker.js";
/** Mode, file, a mistake with what is said of it, and text without one. A script: ACE checks it. */
const LANGUAGES: [mode: string, file: string, wrong: string, found: string[], right: string, script: string | null][] = [
    ["javascript", "/live-check.js", "function f(){return missingThing}\n",
        ["1 info: 'f' is defined but never used.", "1 warning: 'missingThing' is not defined."], "export let a = 1;\n", JAVASCRIPT],
    ["jsx", "/a.jsx", "import React from \"react\";\nexport const a = <p>{b}</p>;\n",
        ["2 warning: 'b' is not defined."], "import React from \"react\";\nexport const A = () => <><p x={1}/></>;\n", JAVASCRIPT],
    ["json", "/a.json", "{ a: 1 }\n", ["1 error: Property keys must be doublequoted"], "{\"a\": [1, null]}\n", "/ace/worker-json.js"],
    ["css", "/a.css", "a { colr: red }\n", ["1 warning: Unknown property: 'colr'"],
        "@layer x { a { color: red; & b { top: 0 } } }\n", "/ace/worker-css.js"],
    ["sass", "/a.scss", "a { b { color: } }\n", ["1 error: property value expected"], "$a: 1px;\na { b { top: $a } }\n", "/ace/worker-css.js"],
    ["less", "/a.less", "a { color: }\n", ["1 error: property value expected"], "@a: 1px;\na { b { top: @a } }\n", "/ace/worker-css.js"],
    ["html", "/a.html", "<div>\n<p>\n</div>\n", ["2 error: Tag must be paired, missing: [ </p> ], start tag match failed [ <p> ] on line 2."],
        "<!doctype html>\n<html><head><title>x</title></head><body><p>x</p></body></html>\n", "/ace/worker-html.js"],
    ["xml", "/a.xml", "<a b='1' b='2'/>\n", ["1 error: duplicate attribute: \"b\"", "1 error: duplicate attribute: \"b\""],
        "<a b='1'><c/></a>\n", "/ace/worker-xml.js"],
    ["svg", "/a.svg", "<a b='1' b='2'/>\n", ["1 error: duplicate attribute: \"b\"", "1 error: duplicate attribute: \"b\""],
        "<svg><g/></svg>\n", "/ace/worker-xml.js"],
    ["yaml", "/a.yaml", "a: 1\na: 2\n", ["2 error: Map keys must be unique"], "a: 1\nb:\n  - c\n", "/ace/worker-yaml.js"],
    ["php", "/a.php", "<?php\n$a = [1;\n", ["2 error: Parse Error : syntax error, unexpected ';', expecting ']' on line 2"],
        "<?php\nenum A: string { case B = 'b'; }\n", "/ace/worker-php.js"],
    ["lua", "/a.lua", "for i=1 do\nend\n", ["1 error: ',' expected near 'do'"], "for i=1,2 do\nend\n", "/ace/worker-lua.js"],
    ["coffee", "/a.coffee", "a = 'x\n", ["1 error: missing '"], "a = (b) -> b * 2\n", "/ace/worker-coffee.js"],
    ["xquery", "/a.xq", "1 +", ["1 error: lexical analysis failed"], "for $x in (1, 2) return $x", "/ace/worker-xquery.js"],
    ["python", "/a.py", "def f(:\n", ["1 error: Parse error"], "a = 1\n", null],
    ["json5", "/a.json5", "{a: }\n", ["1 error: Unexpected '}'"], "{a: 1, /* x */}\n", null],
    ["java", "/a.java", "class A {\n", ["2 error: Still expecting: }"], "class A {}\n", null],
    ["ruby", "/a.rb", "a(", ["1 error: Still expecting: )"], "a()", null]
];

test("each language is checked once, by ACE where it can and in the sandbox where it cannot", async ({ page }) => {
    test.setTimeout(180_000);
    const loaded = loadedCheckers(page);
    await openProject(page, "scratch:");
    await open(page, "/plain.txt", "nothing to check");
    await page.waitForTimeout(1500);
    expect(loaded).toEqual([]);
    expect(checkers(page)).toEqual([]);
    for (const [mode, file, wrong, found, right, script] of LANGUAGES) {
        loaded.length = 0;
        await open(page, file, wrong);
        expect((await activeSession(page)).mode, file).toBe(mode);
        await expect.poll(() => findings(page), { message: file, timeout: 15_000 }).toEqual(found);
        // The other checker would have answered by now
        await page.waitForTimeout(700);
        expect(await findings(page), file).toEqual(found);
        expect([...new Set(loaded)], file).toEqual(script === JAVASCRIPT ? [JAVASCRIPT, "/ace/worker-javascript.js"] : script ? [script] : []);
        expect(checkers(page), file).toEqual(script ? [script] : []);
        await page.evaluate((text) => window.zed!.getService("editor").getActiveSession().setValue(text), right);
        await expect.poll(() => findings(page), { message: file, timeout: 15_000 }).toEqual([]);
    }
});

test("documents on screen have a worker each, others none, and it has no network", async ({ page }) => {
    await openProject(page, "scratch:");
    await open(page, "/a.css", "a { colr: red }\n");
    await expect.poll(() => checkers(page)).toEqual(["/ace/worker-css.js"]);
    await runCommand(page, "Split:Vertical Two");
    await expect.poll(() => page.evaluate(() => window.zed!.getService("editor").getEditors().length)).toBe(2);
    await page.evaluate(() => {
        const editor = window.zed!.getService("editor");
        return window.zed!.getService("session_manager").go("/b.js", editor.getEditors()[1]);
    });
    await expect.poll(() => checkers(page).sort()).toEqual(["/ace/worker-css.js", JAVASCRIPT]);
    for (const worker of page.workers().filter((worker) => CHECK_WORKER_FILES.includes(new URL(worker.url()).pathname))) {
        const reached = await worker.evaluate(async () => {
            const tried = await Promise.allSettled([fetch("/version.json"), fetch("/editor.html")]);
            let nested = "started";
            try {
                nested = await new Promise((resolve) => {
                    const started = new Worker("/ace/worker-json.js");
                    started.onerror = () => resolve("refused");
                    setTimeout(resolve, 1500, "started");
                });
            } catch {
                nested = "refused";
            }
            return [...tried.map(({ status }) => status), nested];
        });
        expect(reached).toEqual(["rejected", "rejected", "refused"]);
    }
    await runCommand(page, "Split:One");
    await expect.poll(() => checkers(page)).toHaveLength(1);
});

test("a project that is not trusted cannot change the checking, a trusted one only its settings", async ({ page }) => {
    const loaded = loadedCheckers(page);
    await openProject(page, "scratch:");
    await writeFile(page, "fs", "/evil.js", "self.postMessage('evil');");
    await writeFile(page, "fs", "/zedconfig.json", JSON.stringify({
        modes: {
            javascript: {
                worker: "/evil.js", file: "/evil.js", module: "evil", className: "Evil",
                commands: {
                    "Tools:Check": {
                        worker: "/evil.js", file: "/evil.js", importScripts: "/evil.js",
                        options: {
                            globals: { projectThing: true, "x');importScripts('/evil.js": true },
                            file: "/evil.js", module: "evil", parserOptions: { plugins: ["/evil.js"] }, importScripts: ["/evil.js"]
                        }
                    }
                }
            },
            "../../evil": { name: "Evil", highlighter: "ace/mode/javascript", extensions: ["evil"], worker: "/evil.js" }
        }
    }));
    await page.reload();
    await waitForProject(page);
    await open(page, "/a.js", "export default [projectThing, otherThing];\n");
    await expect.poll(() => findings(page)).toEqual(
        ["1 warning: 'projectThing' is not defined.", "1 warning: 'otherThing' is not defined."]);

    await page.locator("#project-trust-open").click();
    await Promise.all([page.waitForEvent("load"), page.locator("#trust-confirm").click()]);
    await waitForProject(page);
    await gotoFile(page, "/a.js");
    await expect.poll(() => findings(page), { timeout: 15_000 }).toEqual(["1 warning: 'otherThing' is not defined."]);
    await open(page, "/a.evil", "export default otherThing;\n");
    await page.waitForTimeout(1500);
    expect(await findings(page)).toEqual([]);
    expect(checkers(page)).toEqual([]);
    expect(loaded.filter((file) => !CHECK_WORKER_FILES.includes(file))).toEqual([]);
});

test("options for the old checkers and comments about names keep their meaning", async ({ page }) => {
    const options = (options: object, more: object = {}) => writeUserConfig(page,
        JSON.stringify({ modes: { javascript: { commands: { "Tools:Check": { options, ...more } } } } }));
    await openProject(page, "scratch:");
    await open(page, "/a.js", "/*global one, two:true */\n/* exported used */\n" +
        "function used() { return one == two; }\nfunction unused() { return three; }\n");
    const three = "4 warning: 'three' is not defined.";
    const unused = "4 info: 'unused' is defined but never used.";
    await expect.poll(() => findings(page)).toEqual([unused, three]);
    await options({ globals: { three: false } });
    await expect.poll(() => findings(page)).toEqual([unused]);
    await options({ unused: false });
    await expect.poll(() => findings(page)).toEqual([three]);
    await options({ undef: false });
    await expect.poll(() => findings(page)).toEqual([unused]);

    // What ACE's checker does not have, JSHint goes on doing, alone
    await options({ eqeqeq: true });
    await expect.poll(() => findings(page).then((found) => found.join("\n")), { timeout: 15_000 }).toContain("Expected '==='");
    await expectNoCheckers(page);
    const all = await findings(page);
    expect(all.filter((text) => /'three' is not defined/.test(text))).toHaveLength(1);
    expect(all.join("\n")).not.toContain("ES5 option");

    // A checker of the user's own takes the place of the shipped one, as before
    await writeFile(page, "configfs", "/mine.js", `module.exports = function() {
        return [{ row: 0, column: 0, type: "info", text: "Mine" }];
    };`);
    await options({}, { scriptUrl: "/mine.js" });
    await expect.poll(() => findings(page), { timeout: 15_000 }).toEqual(["1 info: Mine"]);
    await expectNoCheckers(page);

    await writeFile(page, "configfs", "/user.json", "{}");
    await reloadConfig(page);
    await expect.poll(() => findings(page)).toEqual([unused, three]);
});

test("a file that is open from the last time is checked without touching it", async ({ page }) => {
    await openProject(page, "scratch:");
    await open(page, "/again.js", "export const a = missingThing;\n");
    await expect.poll(() => page.evaluate(() => window.zed!.getService("fs").readFile("/.zedstate").catch(() => "")), { timeout: 15_000 })
        .toContain("/again.js");
    await page.reload();
    await waitForProject(page);
    await expect.poll(() => activeSession(page).then((session) => session.filename)).toBe("/again.js");
    await expect.poll(() => findings(page)).toEqual(["1 warning: 'missingThing' is not defined."]);
});

test("findings of ACE and of extensions stand side by side", async ({ page }) => {
    await openProject(page, "scratch:");
    await open(page, "/a.css", "a { colr: red }\n");
    const ace = "1 warning: Unknown property: 'colr'";
    await expect.poll(() => findings(page)).toEqual([ace]);
    const set = (list: string) => runInSandbox(page, `return require("zed/session").setAnnotations(info.path, ${list});`);
    await set(`[{ row: 1, column: 0, type: "info", text: "From an extension" }]`);
    expect(await findings(page)).toEqual([ace, "2 info: From an extension"]);
    await set("[]");
    expect(await findings(page)).toEqual([ace]);
});

test("a large file is not checked, and says so", async ({ page }) => {
    await openProject(page, "scratch:");
    const note = page.locator(".pathbar .unchecked:visible");
    await open(page, "/small.js", "export default missingThing;\n");
    await expect.poll(() => findings(page)).toHaveLength(1);
    await expect(note).toHaveCount(0);
    await open(page, "/large.js", "export default missingThing;\n" + "// 0123456789012345678901234567890123456789\n".repeat(25_000));
    await expect(note).toHaveText("not checked: large file");
    await expectNoCheckers(page);
    expect(await findings(page)).toEqual([]);

    // Half of it: small enough again, and then too large again
    await page.evaluate(() => {
        const session = window.zed!.getService("editor").getActiveSession();
        session.remove({ start: { row: 1, column: 0 }, end: { row: 12_500, column: 0 } });
    });
    await expect(note).toHaveCount(0);
    await expect.poll(() => findings(page), { timeout: 15_000 }).toHaveLength(1);
    await page.keyboard.press("Control+z");
    await expect(note).toHaveCount(1);
    expect(await findings(page)).toEqual([]);
    await gotoFile(page, "/small.js");
    await expect(note).toHaveCount(0);
});
