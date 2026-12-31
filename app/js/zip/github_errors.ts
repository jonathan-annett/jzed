/** Everything that can go wrong when a repository is fetched from GitHub, each with a sentence to show. */
import { ZipError, type ZipErrorCode } from "./errors.ts";
import { scrub } from "./github_token.ts";

const SENTENCES = {
    "address": "This is not the address of a repository on GitHub.",
    "not-found": "GitHub has no public repository with this name. It may be private, or the name may be spelled another way.",
    "no-such-ref": "The repository has no branch, tag or commit with this name.",
    "empty": "The repository has nothing in it yet.",
    "limit": "GitHub's limit on requests has been reached.",
    "redirect": "GitHub answered with another address. The repository may have been renamed or moved: use its present address.",
    "offline": "GitHub could not be reached. This computer may be offline.",
    "refused": "GitHub did not answer the request as expected.",
    "bad-answer": "GitHub sent an answer that jZed does not understand.",
    "truncated": "The repository has more files than GitHub lists in one answer, so it cannot be opened here.",
    "too-many-files": "The repository has too many files.",
    "too-large": "The repository is too large.",
    "bad-path": "The repository has a file with a name that jZed does not open.",
    "special-file": "The repository's list of files has something that is neither a file, a folder, a link nor a submodule.",
    "file-missing": "A file of the repository could not be fetched.",
    "wrong-size": "A file does not have the size that GitHub's list states.",
    "wrong-content": "A file is not what GitHub's list says it is.",
    "bad-token": "GitHub did not take the token: it is wrong, it has expired, or it was revoked. jZed has forgotten it.",
    "no-token": "No token is held in this tab, and this needs one.",
    "no-access": "GitHub does not show this repository to the token. The token may not be for this repository, it may lack the repository permission " +
        "\u201cContents: Read-only\u201d, an organisation that owns the repository may not have approved it yet, or the name may be spelled another way.",
    "sso": "The organisation that owns this repository wants the token to be authorised for single sign-on. That is done at GitHub, " +
        "where the token is listed (Settings, Developer settings, Personal access tokens)."
} as const;

export type GithubErrorCode = keyof typeof SENTENCES;

/** What is said of a path that the rules for paths refuse (`paths.ts`) */
const PATHS: Partial<Record<ZipErrorCode, string>> = {
    "path-absolute": "The repository has a file with an absolute path.",
    "path-outside": "The repository has a path with \".\" or \"..\", which could lead out of the project's folder.",
    "path-empty": "The repository has a path with an empty part.",
    "path-backslash": "The repository has a path with a backslash.",
    "path-control": "The repository has a name with characters that cannot be shown.",
    "path-long": "The repository has a name or path that is too long.",
    "path-encoding": "The repository has a name that is not valid text.",
    "same-name": "The repository has names that are the same file on some computers.",
    "too-many-folders": "The repository has too many folders."
};

/** Text from GitHub, made safe to put in a sentence: one line, and not endless */
export function shown(text: string): string {
    const line = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu, "\ufffd");
    return line.length > 120 ? [...line].slice(0, 119).join("") + "\u2026" : line;
}

export class GithubError extends Error {
    /** What went wrong, for code to test */
    readonly code: GithubErrorCode;
    /** The path concerned, exactly as GitHub sent it: hostile text */
    readonly path: string | null;

    /** `detail`: replaces the general sentence. A token that is held is never part of the text, whatever GitHub sent */
    constructor(code: GithubErrorCode, path: string | null = null, options: ErrorOptions & { detail?: string } = {}) {
        // Before the path is cut short: half a token would not be found
        super(scrub(options.detail ?? SENTENCES[code]) + (path === null ? "" : ` (${shown(scrub(path))})`), options);
        this.name = "GithubError";
        this.code = code;
        this.path = path === null ? null : scrub(path);
    }
}

/** Runs a check of paths; what it refuses is said of a repository, not of a zip */
export function pathChecked<T>(action: () => T): T {
    try {
        return action();
    } catch (cause) {
        if (cause instanceof ZipError && PATHS[cause.code]) {
            throw new GithubError("bad-path", cause.path, { cause, detail: PATHS[cause.code]! });
        }
        throw cause;
    }
}
