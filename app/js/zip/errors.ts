/** Everything that can go wrong with a zip or a browser project, each with a sentence to show. */

/** Said to whoever tries to change a file of a project that the user has made read only */
export const READ_ONLY = "This project is read only. Switch it off in the project's sign to change files.";

const SENTENCES = {
    "not-a-zip": "This file is not a zip.",
    "truncated": "The zip is not complete: its end is missing.",
    "damaged": "The zip is damaged and cannot be read.",
    "unreadable": "The file could not be read. It may have been moved or changed.",
    "unsupported": "The zip uses a format that jZed cannot open.",
    "encrypted": "The zip is protected with a password. jZed cannot open it.",
    "link": "The zip contains a link to another file. jZed does not open zips with links.",
    "special-file": "The zip contains something that is neither a file nor a folder.",
    "path-absolute": "The zip contains a file with an absolute path.",
    "path-outside": "The zip contains a path with \".\" or \"..\", which could lead out of the project's folder.",
    "path-empty": "The zip contains a path with an empty part.",
    "path-backslash": "The zip contains a path with a backslash.",
    "path-control": "The zip contains a name with characters that cannot be shown.",
    "path-long": "The zip contains a name or path that is too long.",
    "path-encoding": "The zip contains a name that is not valid text.",
    "same-name": "The zip contains names that are the same file on some computers.",
    "too-many-files": "The zip contains too many files.",
    "too-many-folders": "The zip contains too many folders.",
    "too-large": "The zip is too large when it is unpacked.",
    "wrong-size": "A file in the zip does not have the size that the zip states.",
    "wrong-checksum": "A file in the zip is damaged: its checksum is wrong.",
    "cannot-write": "The project is too large to be made into a zip.",
    "storage-full": "The browser's private storage has no room for this project.",
    "storage": "The browser's private storage could not be used.",
    "unknown-project": "This browser project is no longer in the browser's private storage.",
    "name": "The project cannot have this name.",
    "read-only": READ_ONLY
} as const;

export type ZipErrorCode = keyof typeof SENTENCES;

/** Text from a zip, made safe to put in a sentence: one line, and not endless */
function shown(path: string): string {
    const line = path.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu, "\ufffd");
    return line.length > 120 ? [...line].slice(0, 119).join("") + "\u2026" : line;
}

export class ZipError extends Error {
    /** What went wrong, for code to test */
    readonly code: ZipErrorCode;
    /** The path concerned, exactly as in the zip: hostile text */
    readonly path: string | null;

    /** `detail`: replaces the general sentence */
    constructor(code: ZipErrorCode, path: string | null = null, options: ErrorOptions & { detail?: string } = {}) {
        super((options.detail ?? SENTENCES[code]) + (path === null ? "" : ` (${shown(path)})`), options);
        this.name = "ZipError";
        this.code = code;
        this.path = path;
    }
}
