/**
 * Checks of what other devices send. Every device has the same rights in the
 * shared document, so paths and names arrive as their sender wrote them (the
 * session protocol, section 11, row 9). They are checked here, at one place.
 */

/** Longest name of a file or folder in UTF-8, as common file systems have it. */
const MAX_PART_BYTES = 255;
const MAX_PATH_BYTES = 1024;

/**
 * Not allowed anywhere: what aceedit's interface refuses, all control
 * characters, line separators, and the marks that change the direction of the
 * text after them, with which `exe.txt` can be made to look like something else.
 */
const BAD_CHARACTERS = /[\\:*?"<>|\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;
const LONE_SURROGATE = /\p{Surrogate}/u;

/**
 * Why a path may not be used, or null. Such an entry is left out of the list of
 * files: it is never repaired, since a repaired path could name another file.
 */
export function pathProblem(path: unknown): string | null {
    if (typeof path !== "string" || !path) {
        return "is empty";
    }
    // Cheap, before anything looks at every character
    if (path.length > MAX_PATH_BYTES || byteLength(path) > MAX_PATH_BYTES) {
        return "is too long";
    }
    if (BAD_CHARACTERS.test(path) || LONE_SURROGATE.test(path)) {
        return "has characters that are not allowed";
    }
    const parts = path.split("/");
    if (!parts[0] || !parts.at(-1)) {
        return "begins or ends with a slash";
    }
    if (parts.some((part) => !part || part === "." || part === "..")) {
        return "has an empty part, . or ..";
    }
    return parts.some((part) => byteLength(part) > MAX_PART_BYTES) ? "has a part that is too long" : null;
}

/**
 * The same for a file that is to be created. Windows drops spaces and dots at
 * the end of a name, so that another file than the asked one would be written.
 */
export function newPathProblem(path: unknown): string | null {
    return pathProblem(path) ??
        ((path as string).split("/").some((part) => /[ .]$/.test(part)) ? "has a part that ends with a space or a dot" : null);
}

/**
 * Equal for paths that a disk which ignores case or the Unicode form takes for
 * the same file, as those of macOS and Windows usually do.
 */
export function foldPath(path: string): string {
    return path.normalize("NFC").toLowerCase().normalize("NFC");
}

/** The paths that differ from another one only as `foldPath` ignores. */
export function clashingPaths(paths: Iterable<string>): Set<string> {
    const first = new Map<string, string>();
    const clashing = new Set<string>();
    for (const path of paths) {
        const fold = foldPath(path);
        const other = first.get(fold);
        if (other === undefined) {
            first.set(fold, path);
        } else {
            clashing.add(other).add(path);
        }
    }
    return clashing;
}

/**
 * A name from another device, made fit to be shown as one line of text. It is
 * still what a stranger wrote: show it as text, never as markup.
 */
export function label(value: unknown, longest = 100): string {
    if (typeof value !== "string") {
        return "";
    }
    const line = value.slice(0, longest * 4)
        .replace(/\p{Surrogate}/gu, "")
        .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ")
        .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
        .trim();
    const characters = [...line];
    return characters.length > longest ? characters.slice(0, longest - 1).join("") + "…" : line;
}

/** Length in UTF-8 */
export function byteLength(text: string): number {
    let bytes = text.length;
    for (let i = 0; i < text.length; i++) {
        const unit = text.charCodeAt(i);
        if (unit > 0x7f) {
            // Each half of a surrogate pair counts two of its four bytes
            bytes += unit < 0x800 || unit >= 0xd800 && unit < 0xe000 ? 1 : 2;
        }
    }
    return bytes;
}
