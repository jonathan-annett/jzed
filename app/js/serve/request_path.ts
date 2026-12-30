/**
 * Which file of the project the address of a request means, if it may be served
 * at all. The one check that counts: the worker on the project's host is under
 * the control of the pages it serves, so whatever it sends is taken for hostile.
 */
import type { FsPath } from "../../types/fs";
import { SERVE_FOLDER } from "../../serve_files.ts";
import { MAX_PATH } from "../../serve_protocol.ts";
import { foldName } from "../sandbox/policy.ts";

/** A path that may be served, or why it may not, for the editor's console. */
export type RequestPath =
    | {
        /** The names, decoded and joined: `/` for the project itself, without a slash at the end otherwise. */
        readonly path: FsPath;
        /** The address ends in a slash. */
        readonly folder: boolean;
    }
    | { readonly refused: string };

/** The short names that Windows gives to files with longer ones, such as `ZEDSTA~1` for `.zedstate`. */
const SHORT_NAME = /^[^.]{1,6}~\d{1,6}(\.[^.]{0,3})?$/;

/** Why nothing with this name in its path is served, or `null`. */
function nameRefusal(name: string): string | null {
    if (name === "" || name === "." || name === "..") {
        return "not the path of a file";
    }
    // Also a slash that was encoded: it would make two names of one
    if (/[/\\\u0000-\u001f\u007f]/.test(name)) {
        return "a character that no file name has";
    }
    const folded = foldName(name);
    // ".zedstate", ".git", ".env", ".ssh"; and what a disk may take for one of them
    if (folded === "" || (folded.startsWith(".") && name !== ".well-known")) {
        return "hidden files are not served";
    }
    return SHORT_NAME.test(folded) ? "a short name, which may stand for a hidden file" : null;
}

/** Why the file at this path of the project (not an address: nothing is encoded) is not served, or `null`. */
export function fileRefusal(path: FsPath): string | null {
    const names = path.replace(/^\//, "").split("/");
    for (const name of names) {
        const refusal = nameRefusal(name);
        if (refusal) {
            return refusal;
        }
    }
    const first = foldName(names[0]!);
    if (names.length === 1 && first === "zedconfig.json") {
        return "the project's settings are not served";
    }
    return first === SERVE_FOLDER ? "this name is used by the server itself" : null;
}

/** Reads the path of an address, percent-encoded and without query. Decodes it once. */
export function readRequestPath(address: string): RequestPath {
    if (!address.startsWith("/") || address.length > MAX_PATH) {
        return { refused: "not a path, or too long" };
    }
    if (address === "/") {
        return { path: "/", folder: true };
    }
    const folder = address.endsWith("/");
    let names: string[];
    try {
        names = address.slice(1, folder ? -1 : undefined).split("/").map(decodeURIComponent);
    } catch {
        return { refused: "badly encoded" };
    }
    // Before joining: afterwards an encoded slash looks like any other
    for (const name of names) {
        const refusal = nameRefusal(name);
        if (refusal) {
            return { refused: refusal };
        }
    }
    const path = "/" + names.join("/");
    const refusal = fileRefusal(path);
    return refusal ? { refused: refusal } : { path, folder };
}

/** The address of a file: the opposite of {@link readRequestPath}. */
export function addressOf(path: FsPath): string {
    // Half of a surrogate pair, which Windows allows in a name, has no encoding
    return path.replace(/[\ud800-\udfff]/gu, "\ufffd").split("/").map(encodeURIComponent).join("/");
}
