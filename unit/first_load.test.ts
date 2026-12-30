import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, expect, test } from "vitest";
import { packPage } from "../scripts/first_load.ts";

const root = mkdtempSync(path.join(tmpdir(), "jzed-pack-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
for (const [file, content] of Object.entries({
    "dep/a.js": "var a = 1", "dep/b.js": "(function () { 'use strict'; })()", "css/a.css": "a{}", "css/b.css": "b{}",
    "dep/strict.js": "// comment\n/* another */\n\"use strict\";\n"
})) {
    mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
}

const page = (...scripts: string[]) => `<head>
        <title>Zed</title>
        <link  href="css/a.css" rel="stylesheet" type="text/css">
        <link  href="css/b.css" rel="stylesheet" type="text/css">
        <style></style>
        <script type="module" crossorigin src="./assets/editor-12345678.js"></script>
</head><body>
${scripts.map((src) => `        <script  src="${src}"></script>\n`).join("")}</body>`;

test("the page gets one script and one style sheet, with ACE told where its files are", () => {
    const { html, files } = packPage(root, page("dep/a.js", "dep/b.js"), "assets/config-abcdefgh.json");
    const [script, style] = files;
    expect(script!.fileName).toMatch(/^assets\/vendor-[\w-]{8}\.js$/);
    // In the order of the page, and unable to run into each other
    expect(script!.source).toBe("var a = 1\n;\n(function () { 'use strict'; })()");
    expect(style!.source).toBe("a{}\nb{}");
    expect(html.match(/<script[^>]*>/g)).toEqual([
        '<script type="module" crossorigin src="./assets/editor-12345678.js">',
        `<script data-ace-base="ace" src="${script!.fileName}">`
    ]);
    expect(html.match(/<link[^>]*>/g)).toEqual([
        '<link rel="preload" as="fetch" crossorigin="anonymous" href="assets/config-abcdefgh.json">',
        `<link href="${style!.fileName}" rel="stylesheet" type="text/css">`
    ]);
});

test("a script that is strict as a whole, or a page without scripts, stops the build", () => {
    expect(() => packPage(root, page("dep/a.js", "dep/strict.js"), "x")).toThrow("strict as a whole");
    expect(() => packPage(root, page(), "x")).toThrow("No scripts");
});

test("only a directive at the very top makes a script strict as a whole", () => {
    // ACE's readable build: many comments, and strict functions further down
    const sources = {
        "dep/late.js": "/* one */\n(function () {\n/* two */ \"use strict\";\n})();\n/** three */\n",
        "dep/word.js": "/* a */ var b = 1; /* c */\n'use strict';\n"
    };
    for (const [file, content] of Object.entries(sources)) {
        writeFileSync(path.join(root, file), content);
        expect(() => packPage(root, page(file), "x"), file).not.toThrow();
    }
    for (const top of ["'use strict'", "/***/ 'use strict'", "// a\n\n/* b * / c */// d\r\n\"use strict\";"]) {
        writeFileSync(path.join(root, "dep/top.js"), top);
        expect(() => packPage(root, page("dep/top.js"), "x"), top).toThrow("strict as a whole");
    }
});

test("ACE comes from its package", () => {
    const { files } = packPage(root, page("ace/ace.js"), "x");
    expect(files[0]!.source).toContain(JSON.parse(
        readFileSync(path.resolve(import.meta.dirname, "../node_modules/ace-builds/package.json"), "utf8")).version);
});
