/**
 * Vite plugin that packs what a page needs first, under names that change with
 * the content:
 *
 * - the classic scripts of `editor.html` (libraries and ACE) into one script,
 * - its style sheets into one,
 * - the shipped configuration into archives (`config_archive.ts`).
 *
 * The dev server serves all of these as the separate files they are.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";
import { aceSource } from "./ace_source.ts";
import { buildConfigArchive, hashedName, type Emitted } from "./config_archive.ts";

/** The module through which the editor learns the address of the first archive (null: none). */
const ARCHIVE_MODULE = "virtual:config-archive";

/** The classic scripts of the page, in order. (Vite has removed their "vite-ignore" by now.) */
const SCRIPT_TAG = /[ \t]*<script\s+(?:vite-ignore\s+)?src=(["'])([^"']+)\1><\/script>\r?\n/g;
const STYLE_TAG = /[ \t]*<link\s+(?:vite-ignore\s+)?href="(css\/[^"]+)" rel="stylesheet" type="text\/css">\r?\n/g;

/** A directive at the top of a script, after nothing but blanks and comments. */
const STRICT = /^(?:\s|\/\/[^\n]*(?:\n|$)|\/\*(?:[^*]|\*(?!\/))*\*\/)*(["'])use strict\1/;

/** What `editor.html` becomes, and the files it then needs. */
export interface Packed {
    readonly html: string;
    readonly files: readonly Emitted[];
}

/** Replaces the classic scripts and style sheets of `html` with one of each, made of the files in `root` and of ACE's package. */
export function packPage(root: string, html: string, archiveUrl: string): Packed {
    const read = (file: string) => readFileSync(aceSource(file) ?? path.join(root, file), "utf8");
    const scripts = [...html.matchAll(SCRIPT_TAG)].map((match) => match[2]!);
    const styles = [...html.matchAll(STYLE_TAG)].map((match) => match[1]!);
    if (!scripts.length || !styles.length) {
        throw new Error("No scripts or style sheets to pack: has editor.html changed?");
    }

    // A directive at the top of the first file would cover all of them
    const sources = scripts.map((file) => {
        const source = read(file);
        if (STRICT.test(source)) {
            throw new Error(file + " is strict as a whole and cannot be joined with other scripts");
        }
        return source;
    });
    // The semicolon: a file may end in an expression that the next one would call
    const script = sources.join("\n;\n");
    // Relative addresses in them stay right: assets/ is as deep as css/
    const style = styles.map(read).join("\n");
    const scriptName = hashedName("vendor", ".js", script);
    const styleName = hashedName("style", ".css", style);

    let first = true;
    const packed = html
        // ACE finds its modes and themes by the address of its own script, which is gone
        .replace(SCRIPT_TAG, () => first ?
            (first = false, `        <script data-ace-base="ace" src="${scriptName}"></script>\n`) : "")
        .replace(STYLE_TAG, (_, file: string) =>
            file === styles[0] ? `        <link href="${styleName}" rel="stylesheet" type="text/css">\n` : "")
        // Asked for while the scripts load, instead of after them
        .replace("</title>\n",
            `</title>\n        <link rel="preload" as="fetch" crossorigin="anonymous" href="${archiveUrl}">\n`);
    return { html: packed, files: [{ fileName: scriptName, source: script }, { fileName: styleName, source: style }] };
}

/** The plugin, for the pages in `root`. */
export function firstLoad(root: string): Plugin {
    let building = false;
    let archiveUrl: string | null = null;
    let files: Emitted[] = [];
    return {
        name: "zed-first-load",
        configResolved(config) {
            building = config.command === "build";
        },
        buildStart() {
            if (building) {
                const archive = buildConfigArchive(path.join(root, "config"));
                archiveUrl = archive.indexUrl;
                files = [...archive.files];
            }
        },
        resolveId: (id) => id === ARCHIVE_MODULE ? "\0" + id : null,
        load: (id) => id === "\0" + ARCHIVE_MODULE ? `export default ${JSON.stringify(archiveUrl)};` : null,
        transformIndexHtml: {
            order: "post",
            handler(html) {
                if (!building) {
                    return html;
                }
                const packed = packPage(root, html, archiveUrl!);
                files.push(...packed.files);
                return packed.html;
            }
        },
        // Last, so that the page has been transformed
        generateBundle: {
            order: "post",
            handler() {
                for (const file of files) {
                    this.emitFile({ type: "asset", fileName: file.fileName, source: file.source });
                }
            }
        }
    };
}
