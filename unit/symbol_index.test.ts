/** The symbol indexers of the shipped modes, which find line numbers with `zed/util` */
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";

const config = path.resolve(import.meta.dirname, "../app/config");

function load(file: string, modules: Record<string, unknown> = {}): any {
    const module = { exports: {} as any };
    new Function("require", "module", "exports", readFileSync(path.join(config, file), "utf8"))(
        (name: string) => modules[name], module, module.exports);
    return module.exports;
}

const util = load("api/zed/util.js");

interface Tag { symbol: string; locator: number; type: string }

function index(text: string): Tag[] {
    const updateSymbols = (_path: string, tags: Tag[]) => tags;
    return load("packages/gh/zedapp/javascript-mode/index.js", { "zed/util": util, "zed/symbol": { updateSymbols } })({
        path: "/a.js", inputs: { text }
    });
}

test("the JavaScript indexer finds functions, first the declared ones, with their lines", () => {
    const text = "function one(a, b) {}\n\nvar Two = function (c) {};\r\nfunction Three() {}\nx = {\n  four: function() {\n" +
        "    function five(d,\n e) {}\n  }\n};";
    expect(index(text).map(({ symbol, locator, type }) => [symbol, locator, type])).toEqual([
        ["one(a, b)", 1, "function"], ["Three()", 4, "type"], ["five(d,\n e)", 7, "function"],
        ["Two(c)", 3, "type"], ["four()", 6, "function"]
    ]);
});

test("a line number does not depend on what was asked before", () => {
    const naive = (text: string, index?: number) => text.substring(0, index).split("\n").length;
    const texts = ["", "\n", "a\nb\r\n\n\nc", "no line break", "\n\n\n"];
    for (let i = 0; i < 3000; i++) {
        const text = texts[(i * 7) % 5]!;
        const at = [(i * 13) % 12 - 2, undefined, NaN, Infinity][i % 17 < 14 ? 0 : i % 17 - 13];
        expect(util.indexToLine(text, at), `${JSON.stringify(text)} ${at}`).toBe(naive(text, at));
    }
});

test("a large file is indexed in time that grows with its size, not with its square", { timeout: 300_000 }, () => {
    const count = 10_000;
    const body = "    // " + "x".repeat(70) + "\n";
    const text = Array.from({ length: count }, (_, i) => `function f${i}(a) {\n${body.repeat(8)}}\n`).join("");
    expect(text.length).toBeGreaterThan(6_000_000);
    const start = performance.now();
    const tags = index(text);
    const ms = performance.now() - start;
    expect(tags).toHaveLength(count);
    expect(tags.at(-1)!.locator).toBe((count - 1) * 10 + 1);
    // Generous: it takes some tens of milliseconds. Counting the lines from the
    // start of the file for each function took 24 seconds
    expect(ms).toBeLessThan(5_000);
});

test("a large file on one line is no exception", { timeout: 300_000 }, () => {
    const text = "function f(a){return a}".repeat(400_000);
    const start = performance.now();
    expect(index(text)).toHaveLength(400_000);
    expect(performance.now() - start).toBeLessThan(5_000);
});
