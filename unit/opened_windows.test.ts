/**
 * Nothing that the editor opens may keep a way back to it through
 * `window.opener`, as the editor's `Cross-Origin-Opener-Policy` no longer cuts
 * it: docs/static-server.md, section 4.4. This finds every place in our
 * code that opens a tab.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";

const app = path.resolve(import.meta.dirname, "../app");

/**
 * The two that are opened with a way back, and what takes it away. A new entry is a change of the
 * security policy: decide it on purpose, do not adjust the test
 */
const KNOWN: Record<string, string> = {
    // The server tab: it gives up its opener itself (app/serve/control.ts, tests/serve_editor.spec.ts)
    "js/serve/server_tab.ts": `window.open(origin + CONTROL_PAGE, "_blank")`,
    // The editor's own page; the next lines take its opener (tests/security.spec.ts)
    "js/background.web.js": `window.open(target, "_blank")`
};

function sources(folder: string): string[] {
    return readdirSync(path.join(app, folder), { withFileTypes: true }).flatMap((entry) => {
        const name = path.join(folder, entry.name);
        return entry.isDirectory() ? sources(name) : /\.(js|ts|html)$/.test(name) ? [name] : [];
    });
}

test("every tab that the editor opens has noopener, but for the two that are known", () => {
    // Not `config`, whose code runs in workers of the sandbox, `manual`, which is text, and `dep`, libraries
    const files = [...["js", "open", "sandbox", "serve"].flatMap(sources), "editor.html", "index.html"];
    expect(files.length).toBeGreaterThan(100);
    const found: Record<string, string> = {};
    let safe = 0;
    for (const file of files) {
        // Comments may name it
        const code = readFileSync(path.join(app, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
        // Each call, tag or property, with what follows it
        for (const match of code.matchAll(/window\.open\([^;]*?\)(?=[;\s]|$)|<a\b[^>]*target[^>]*>|\.target = "[^;]*;[^;]*;/gm)) {
            if (/\bnoopener\b/.test(match[0])) {
                safe++;
            } else {
                found[file] = (found[file] ?? "") + match[0];
            }
        }
        // Nothing that the patterns above do not see
        const mentions = (code.match(/_blank|window\.open\b(?!er)/g) ?? []).length;
        expect(mentions === 0 || /noopener/.test(code) || file in KNOWN, file).toBe(true);
    }
    expect(found).toEqual(KNOWN);
    // The preview's links, links of extensions, the old help link, the GitHub page, "Open site"
    expect(safe).toBe(5);
});
