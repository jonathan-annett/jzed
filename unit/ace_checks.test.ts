import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACE_WORKERS, CHECK_WORKER_FILES } from "../app/ace_files";
import { ACE_CHECKS, isReplaced, MAX_FINDINGS, planCheck, readFindings } from "../app/js/checker/ace_checks";
import type { ZedMode } from "../app/types/config";
import { aceSource } from "../scripts/ace_source";

const JS = "/packages/gh/zedapp/javascript-mode/check.js";

function mode(language: string, check?: object): ZedMode {
    return {
        language, name: language, highlighter: "ace/mode/text", handlers: check ? { check: ["Tools:Check"] } : {},
        commands: check ? { "Tools:Check": check } : {}, preferences: {}, keys: {}
    } as ZedMode;
}
const javascript = (options: object = {}, more: object = {}) =>
    planCheck(mode("javascript", { scriptUrl: JS, options, ...more }), "/a.js");

describe("which languages ACE checks", () => {
    it("is this list", () => {
        expect([...ACE_CHECKS].map(([name, { file }]) => `${name}: ${file}`)).toEqual([
            "coffee: ace/worker-coffee.js",
            "css: ace/worker-css.js",
            "html: ace/worker-html.js",
            "javascript: checkers/javascript_worker.js",
            "json: ace/worker-json.js",
            "jsoniq: ace/worker-xquery.js",
            "jsx: checkers/javascript_worker.js",
            "less: ace/worker-css.js",
            "lua: ace/worker-lua.js",
            "php: ace/worker-php.js",
            "plist: ace/worker-xml.js",
            "sass: ace/worker-css.js",
            "svg: ace/worker-xml.js",
            "xml: ace/worker-xml.js",
            "xquery: ace/worker-xquery.js",
            "xsl: ace/worker-xml.js",
            "yaml: ace/worker-yaml.js"
        ]);
    });

    it("uses only scripts that the site has, and every one of them", () => {
        const used = [...ACE_CHECKS.values()].map(({ file }) => "/" + file);
        expect(used.filter((file) => !CHECK_WORKER_FILES.includes(file))).toEqual([]);
        for (const name of ACE_WORKERS) {
            const source = aceSource(`ace/worker-${name}.js`)!;
            expect(existsSync(source), source).toBe(true);
            // Loaded by the script around it
            expect(name === "javascript" || used.includes(`/ace/worker-${name}.js`), name).toBe(true);
            const { className } = [...ACE_CHECKS.values()].find(({ module }) => module === `ace/mode/${name}_worker`)!;
            expect(readFileSync(source, "utf8")).toMatch(new RegExp(`\\w\\.${className}=|exports\\.${className} =`));
        }
        expect(aceSource("ace/worker-base.js")).toBeNull();
    });

    it("names the checkers that it replaces by the script that they are", () => {
        for (const { replaces } of ACE_CHECKS.values()) {
            expect(!replaces || existsSync("app/config" + replaces), replaces).toBe(true);
        }
    });

    it("leaves out other languages, also those that ACE would check as something else", () => {
        for (const name of ["python", "json5", "typescript", "java", "text", "constructor", "__proto__", "toString"]) {
            expect(planCheck(mode(name), "/a." + name), name).toBeNull();
        }
        expect(planCheck(undefined, "/a.js")).toBeNull();
        expect(planCheck(mode("sass"), "/a.scss")?.settings).toEqual({ mode: "scss" });
        expect(planCheck(mode("sass"), "/a.sass")).toBeNull();
    });
});

describe("the configuration", () => {
    it("cannot choose what runs", () => {
        const plan = javascript({
            file: "evil.js", module: "evil", className: "evil", worker: "evil.js", importScripts: "evil.js",
            settings: { a: 1 }, parserOptions: { a: 1 }, jsx: false, ecmaVersion: 1, globals: { "x y": true, ok: false }
        }, { file: "evil.js", worker: "https://evil.example/x.js", settings: "evil", options_: 1 })!;
        expect(plan.check).toBe(ACE_CHECKS.get("javascript"));
        // Nothing gets through but switches and names
        expect(plan.settings).toEqual({ "no-undef": true, "no-unused-vars": true, env: {}, globals: { ok: "readonly" } });
        for (const options of [null, 7, "x", [], { globals: 7 }, { globals: "ab" }, { globals: [null, {}, "__proto__"] }]) {
            expect(planCheck(mode("javascript", { scriptUrl: JS, options }), "/a.js")?.settings, JSON.stringify(options))
                .toEqual({ "no-undef": true, "no-unused-vars": true, env: {}, globals: {} });
        }
    });

    it("keeps the meaning of the options of JSHint that ACE's checker can follow", () => {
        expect(javascript({ undef: false, unused: false, jquery: true, node: false, globals: { a: true, b: false }, predef: ["c"] })?.settings)
            .toEqual({
                "no-undef": false, "no-unused-vars": false, env: { jquery: true },
                globals: { a: "readonly", b: "readonly", c: "readonly" }
            });
    });

    it("keeps JSHint for options that only it knows, and a checker that takes the place of the shipped one", () => {
        expect(javascript({ eqeqeq: true })).toBeNull();
        expect(javascript({ eqeqeq: false, maxlen: 0 })).not.toBeNull();
        expect(javascript({}, { scriptUrl: "/packages/gh/other/check.js" })).toBeNull();
        expect(planCheck(mode("javascript"), "/a.js")).toBeNull();
    });

    it("replaces only the shipped checker", () => {
        const both = mode("javascript", { scriptUrl: JS });
        both.commands["Mine:Check"] = { scriptUrl: "/mine.js" };
        expect(isReplaced(both, "/a.js", "Tools:Check")).toBe(true);
        expect(isReplaced(both, "/a.js", "Mine:Check")).toBe(false);
        expect(isReplaced(both, "/a.js", "Missing")).toBe(false);
        expect(isReplaced(mode("python", { scriptUrl: "/p.js" }), "/a.py", "Tools:Check")).toBe(false);
        expect(isReplaced(mode("html", { scriptUrl: "/mine.js" }), "/a.html", "Tools:Check")).toBe(false);
    });

    it("turns off rules for CSS by their old names", () => {
        const css = (options: object) => planCheck(
            mode("css", { scriptUrl: "/packages/gh/zedapp/css-mode/check.js", options }), "/a.css")!;
        const reported = [{ row: 0, column: 0, text: "Do not use empty rulesets", type: "warning", code: "emptyRules" },
            { row: 1, column: 0, text: "} expected", type: "error", code: "css-rcurlyexpected" }];
        expect(readFindings(css({}), reported, () => "")).toHaveLength(2);
        expect(readFindings(css({ "empty-rules": false }), reported, () => "").map(({ text }) => text)).toEqual(["} expected"]);
    });
});

describe("the findings", () => {
    const found = (reported: unknown, options = {}, line = "") => readFindings(javascript(options)!, reported, () => line);

    it("underline the word that they are about, and do not say the place twice", () => {
        expect(found([{ row: 2, column: 4, text: "'abc' is not defined.", type: "warning" }], {}, "let abc;"))
            .toEqual([{ row: 2, column: 4, endColumn: 7, text: "'abc' is not defined.", type: "warning" }]);
        expect(found([{ row: 0, column: 8, text: "Unexpected token (1:8)", type: "error" }], {}, "let a = ;"))
            .toEqual([{ row: 0, column: 8, text: "Unexpected token", type: "error" }]);
    });

    it("can have the form of the XQuery worker", () => {
        expect(readFindings(planCheck(mode("xquery"), "/a.xq")!,
            [{ pos: { sl: 3, sc: 5, el: 3, ec: 6 }, type: "error", level: "warning", message: "Unused" }], () => ""))
            .toMatchObject([{ row: 3, column: 5, text: "Unused" }]);
    });

    it("are limited in number, errors first", () => {
        const many = Array.from({ length: 3000 }, (_, row) => ({ row, column: 0, text: "t", type: row === 2999 ? "error" : "info" }));
        expect(found(many)).toHaveLength(MAX_FINDINGS);
        expect(found(many)[0]).toMatchObject({ row: 2999, type: "error" });
        expect(found(many, { maxerr: 5 })).toHaveLength(5);
        expect(found(many, { maxerr: 1e9 })).toHaveLength(MAX_FINDINGS);
    });

    it("may be anything, as they come from outside", () => {
        for (const nonsense of [null, 7, "x", {}, [null, 7]]) {
            expect(found(nonsense)).toEqual([]);
        }
        expect(found([{}])).toMatchObject([{ row: 0, column: 0, text: "", type: "error" }]);
    });
});
