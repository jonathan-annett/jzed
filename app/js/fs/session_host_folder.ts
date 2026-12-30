/**
 * A project's file system as the folder of a held session (`app/js/session/host.ts`).
 * It decides which projects can be held and which paths nobody in a session gets.
 *
 * Give a held project a `LocalFs` of its own, made from the same handle: writes
 * of one object are hidden from the watchers of that object, so an editor sharing
 * it would not hear that others have changed an open file.
 */
import type { FileSystemBackend, FsPath } from "../../types/fs";
import type { FoundFile, HostFolder } from "../session/host_folder.ts";
import { isProjectTrusted } from "../lib/project_trust.js";
import { hiddenInForce } from "../preferences/schema.ts";
import { foldName, projectFileRefusal } from "../sandbox/policy.ts";
import { FsError } from "./fs_error.ts";
import { applyLines, mergeLines, splitLines } from "./merge.ts";
import { hasOwnExtensions, isShareable } from "./session_host_rules.ts";
import { SKIP_NAMES } from "./walk.ts";

const skipped = new Set([...SKIP_NAMES].map(foldName));

/** A longer name is hidden without being tried, which bounds what an expression can cost */
const LONGEST_NAME = 255;

/**
 * Why a path is closed. What extensions may not change and what is never listed is
 * closed whatever the user has set. Beside that, each name in the path is tried
 * against the user's expression, as it is and as a disk may take it (`foldName`).
 */
function closedBy(hidden: RegExp): (path: string) => string | null {
    const isHidden = (name: string) => {
        const folded = foldName(name);
        return name.length > LONGEST_NAME || folded.length > LONGEST_NAME || hidden.test(name) || hidden.test(folded);
    };
    return (path) => {
        if (projectFileRefusal("/" + path, true)) {
            return "This name is closed: it belongs to version control, to credentials or to the settings of the editor";
        }
        const parts = path.split("/");
        if (parts.some((part) => skipped.has(foldName(part)) || foldName(part).endsWith(".crswap"))) {
            return "Files with this name are not shown in a project";
        }
        return parts.some(isHidden) ?
            "This name is hidden from guests by your setting for files that often hold passwords or keys" : null;
    };
}

const decoder = new TextDecoder("utf-8", { fatal: true });

/** Merges only where every text has the same line break throughout, so that joining the lines again changes nothing else */
function merge(base: string, mine: string, theirs: string): string | null {
    const kinds = new Set([base, mine, theirs].flatMap((text) => text.match(/\r\n|\r|\n/g) ?? []));
    if (kinds.size > 1) {
        return null;
    }
    const change = mergeLines(base, mine, theirs);
    return change === "conflict" ? null : applyLines(splitLines(mine), change).join([...kinds][0] ?? "\n");
}

/** Who says whether a project is trusted, and how its configuration is read. Others than the editor's own only in tests */
export interface TrustRules {
    trusted(project: string): boolean;
    parse(text: string): unknown;
}

const editorRules: TrustRules = {
    trusted: isProjectTrusted,
    parse: (text) => (globalThis as unknown as { JSON5: { parse(text: string): unknown } }).JSON5.parse(text)
};

const CONFIG = "/zedconfig.json";

/**
 * Throws `unsupported` for a project that cannot be held. `hidden`: what the user has
 * set for the files hidden from guests; without it, or if it cannot be used, the
 * default. It stays the same for as long as the folder is held.
 */
export function hostFolder(project: string, fs: FileSystemBackend, rules: TrustRules = editorRules, hidden?: unknown): HostFolder {
    if (!isShareable(project) || !fs.openFile || !fs.writeChecked || fs.refuses?.write) {
        // Above all a session that was joined: its files belong to another holder
        throw new FsError("unsupported", "/", "Only a folder on this device can be shared");
    }
    const full = (path: string): FsPath => "/" + path;
    /** Unlike `readFile`, this leaves no mark in the file system that the editor has seen the content */
    const file = (path: string) => fs.openFile!(full(path));
    const orNull = <T>(work: Promise<T>) => work.catch((error: unknown) => error === 404 ? null : Promise.reject(error));

    async function read(path: string, maxBytes: number): Promise<FoundFile> {
        // Before the content: a change in between is then found later, not missed
        const version = await orNull(fs.getCacheTag(full(path)));
        const found = version === null ? null : await orNull(file(path));
        if (version === null || !found) {
            return { state: "missing" };
        }
        if (found.size > maxBytes) {
            return { state: "too-large", version };
        }
        const bytes = new Uint8Array(await found.arrayBuffer());
        try {
            return bytes.subarray(0, 8192).includes(0) ? { state: "not-text", version } :
                { state: "text", text: decoder.decode(bytes), bytes: bytes.length, version };
        } catch {
            return { state: "not-text", version };
        }
    }

    const conflict = (path: string) => new FsError("conflict", full(path), "The file is not what was expected");

    let looked: { version: string; extensions: boolean } | null = null;

    /** Asked before every use of the folder, so that trust given or extensions added later count at once */
    async function refusal(): Promise<"has-extensions" | null> {
        if (!rules.trusted(project)) {
            return null;
        }
        const version = await orNull(fs.getCacheTag(CONFIG));
        if (version === null) {
            return null;
        }
        if (looked?.version !== version) {
            const found = await orNull(fs.openFile!(CONFIG));
            let extensions = true;
            try {
                extensions = found !== null && hasOwnExtensions(rules.parse(await found.text()));
            } catch {
                // What cannot be read cannot be ruled out
            }
            looked = { version, extensions };
        }
        return looked.extensions ? "has-extensions" : null;
    }

    return {
        refusal,
        closed: closedBy(new RegExp(hiddenInForce(hidden).expression, "i")),
        merge,
        read,
        list: async () => (await fs.listFiles()).map((path) => path.replace(/^\//, "")),
        size: async (path) => (await file(path)).size,
        version: async (path) => orNull(fs.getCacheTag(full(path))),
        async write(path, text, expected) {
            // `writeChecked` makes a file again that has been deleted
            if (expected !== undefined && await orNull(fs.getCacheTag(full(path))) === null) {
                throw conflict(path);
            }
            await fs.writeChecked!(full(path), text, expected);
        }
    };
}
