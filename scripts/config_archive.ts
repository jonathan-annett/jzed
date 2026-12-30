/**
 * Makes the archives of the shipped configuration tree that the built site
 * reads instead of fetching its files one by one (`app/js/fs/config_archive.ts`
 * reads them).
 *
 * - The first holds every text file that is not a script: what loading the
 *   configuration reads, for the project picker as for a project.
 * - The second holds the scripts up to {@link SMALL_SCRIPT} bytes: extension
 *   code, needed once a command or handler runs.
 * - Larger scripts, and files that are not plain UTF-8 text, stay files of their
 *   own: they are large and each is needed by one mode only. They get a copy
 *   named after its content, which a browser may keep for good.
 *
 * The files stay in `config/` as well, for the reader to fall back on.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { ArchiveCode, ArchiveIndex } from "../app/js/fs/config_archive.ts";

/** Scripts up to this many bytes go into the second archive. */
export const SMALL_SCRIPT = 8 * 1024;

/** A file for the built site, at `fileName` below its root. */
export interface Emitted {
    readonly fileName: string;
    readonly source: string | Uint8Array;
}

/** The result of {@link buildConfigArchive}. */
export interface BuiltArchive {
    /** Address of the first archive. */
    readonly indexUrl: string;
    /** Every file to write. */
    readonly files: readonly Emitted[];
}

/** `assets/<name>-<8 characters of the content's hash><extension>` */
export function hashedName(name: string, extension: string, content: string | Uint8Array): string {
    return `assets/${name}-${createHash("sha256").update(content).digest("base64url").slice(0, 8)}${extension}`;
}

/**
 * Paths below `directory`, with a leading slash, in order. Without what starts
 * with ".git", which is not published (`vite.config.ts`).
 */
export function listFiles(directory: string, prefix = ""): string[] {
    return readdirSync(path.join(directory, prefix)).sort().flatMap((name) => {
        if (name.startsWith(".git")) {
            return [];
        }
        const file = `${prefix}/${name}`;
        return statSync(path.join(directory, file)).isDirectory() ? listFiles(directory, file) : [file];
    });
}

/** The text of a file, if an archive can hold it exactly: UTF-8 without a byte order mark. */
function asText(bytes: Uint8Array): string | null {
    try {
        const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        return text.startsWith("\uFEFF") ? null : text;
    } catch {
        return null;
    }
}

/** The archives of the configuration tree in `directory`. */
export function buildConfigArchive(directory: string): BuiltArchive {
    const boot: Record<string, string> = {};
    const code: Record<string, string> = {};
    const separate: Record<string, string> = {};
    const emitted = new Map<string, string | Uint8Array>();

    for (const file of listFiles(directory)) {
        const bytes = readFileSync(path.join(directory, file));
        const text = asText(bytes);
        if (text !== null && !file.endsWith(".js")) {
            boot[file] = text;
        } else if (text !== null && bytes.length <= SMALL_SCRIPT) {
            code[file] = text;
        } else {
            const extension = path.extname(file);
            const name = hashedName(path.basename(file, extension).replace(/[^\w.-]/g, "_"), extension, bytes);
            separate[file] = name;
            emitted.set(name, bytes);
        }
    }

    const codeSource = JSON.stringify({ files: code } satisfies ArchiveCode);
    const codeName = hashedName("config-code", ".json", codeSource);
    const indexSource = JSON.stringify(
        { files: boot, code: { url: codeName, paths: Object.keys(code) }, separate } satisfies ArchiveIndex);
    const indexName = hashedName("config", ".json", indexSource);
    emitted.set(codeName, codeSource);
    emitted.set(indexName, indexSource);

    return { indexUrl: indexName, files: [...emitted].map(([fileName, source]) => ({ fileName, source })) };
}
