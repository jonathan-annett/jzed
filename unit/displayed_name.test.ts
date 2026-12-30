/**
 * The product is shown as "jZed". This reads the editor's own screens and code
 * and fails if "Zed", or "jzed" in lower case, is written as a name again.
 *
 * The rule is rough on purpose: comments are taken out, and every other place
 * with one of those words counts, unless the list below says why it is kept.
 * Not read: the manual, the bundled extensions and ACE (app/manual, app/config,
 * app/ace), which the rename did not cover.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";

const app = path.resolve(import.meta.dirname, "../app");

const under = (folder: string, ending: RegExp) => readdirSync(path.join(app, folder), { recursive: true, encoding: "utf8" })
    .map((file) => path.posix.join(folder, file.split(path.sep).join("/")))
    .filter((file) => ending.test(file));

const FILES = [
    "editor.html", "index.html", "manifest.webmanifest",
    ...under("open", /\.html$/),
    ...under("serve", /\.(html|ts)$/),
    ...under("js", /\.(js|ts)$/)
];

/**
 * "Zed" as a word of its own, so not "Zedd" or "Zedrem". "jzed" not as part of
 * an identifier or an address, such as "jzed-sessions", "__jzed__" or "jzed.dev"
 */
const OLD_NAME = /\bZed\b|(?<![\w.\-/])(?:jzed|Jzed|JZed)(?![\w\-:]|\.\w)/;

/** What is kept: the file (any, if not given), the exact text, and why */
const ALLOWED: { file?: string; text: string; reason: string }[] = [
    { text: "Zed:Quit", reason: "the name of a command; keys and user settings refer to it" },
    { text: "Configuration:Preferences:KeyBinding:Zed", reason: "the name of a command" },
    { file: "js/keys.js", text: "|Project|Zed):", reason: "the pattern of command names by their first part" },
    { file: "js/preferences/schema.ts", text: 'zed: "Zed"', reason: "the key binding style, beside Vim: the bindings of the original editor" },
    { file: "js/lib/menu_items.ts", text: 'name: "Zed",', reason: "the menu entry for that key binding style" },
    { file: "js/fs/local_folders.ts", text: 'id: "jzed"', reason: "tells the browser's folder picker where to start; never shown" }
];

const withoutComments = (text: string) => text
    .replace(/<!--[\s\S]*?-->/g, "")
    // Block comments that start a line, and line comments after a space or at the start
    .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, "")
    .replace(/(^|[ \t])\/\/.*$/gm, "$1");

test("no displayed text calls the product by its old name", () => {
    const found: string[] = [];
    const used = new Set<string>();
    for (const file of FILES) {
        for (let line of withoutComments(readFileSync(path.join(app, file), "utf8")).split("\n")) {
            for (const allowed of ALLOWED) {
                if ((!allowed.file || allowed.file === file) && line.includes(allowed.text)) {
                    used.add(allowed.text);
                    line = line.replaceAll(allowed.text, "");
                }
            }
            if (OLD_NAME.test(line)) {
                found.push(`app/${file}: ${line.trim()}`);
            }
        }
    }
    expect(found, "write jZed, or add the case to ALLOWED with its reason").toEqual([]);
    // An entry that matches nothing any more goes
    expect(ALLOWED.map((entry) => entry.text).filter((text) => !used.has(text))).toEqual([]);
    // The files were found at all
    expect(FILES).toEqual(expect.arrayContaining(["js/first_run.ts", "js/open_ui.js", "open/github_token.html", "serve/control.html"]));
});
