/**
 * What the user may type to name a repository on GitHub, read strictly:
 *
 *     owner/name
 *     owner/name@ref
 *     https://github.com/owner/name
 *     https://github.com/owner/name/tree/<ref>
 *
 * each also with `.git` or `/` at the end. Nothing else is accepted, and no
 * other host. The parts end up in addresses that this browser asks for, so
 * each has only the characters that GitHub itself allows.
 */

export interface RepositoryAddress {
    readonly owner: string;
    readonly repo: string;
    /** A branch, a tag or a commit, as the user wrote it. Null: the branch that the repository shows first */
    readonly ref: string | null;
}

/** GitHub's rule for the names of users and organisations; the underscore is of managed accounts */
const OWNER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/;
/** GitHub's rule for the names of repositories */
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const MAX_REF = 255;

export const isOwner = (text: string) => OWNER.test(text);
export const isRepo = (text: string) => REPO.test(text) && text !== "." && text !== "..";

/** Git's own rules for the name of a branch or tag */
export function isRef(ref: string): boolean {
    return ref.length > 0 && ref.length <= MAX_REF &&
        // No spaces, control characters, or what means something else to git
        !/[\p{Cc}\p{Cs}\p{Z}~^:?*[\\]/u.test(ref) &&
        !ref.includes("..") && !ref.includes("@{") && ref !== "@" &&
        ref.split("/").every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock") && !part.endsWith("."));
}

export type Parsed = { readonly address: RepositoryAddress } | { readonly problem: string };

const EXAMPLES = "Write it as owner/name, owner/name@branch, or paste the repository's address, such as https://github.com/owner/name.";

function parts(owner: string, name: string, ref: string | null): Parsed {
    const repo = name.endsWith(".git") ? name.slice(0, -4) : name;
    if (!isOwner(owner)) {
        return { problem: "This is not the name of a user or organisation on GitHub: it can have letters, digits and hyphens, and at most 39 characters." };
    }
    if (!isRepo(repo)) {
        return { problem: "This is not the name of a repository on GitHub: it can have letters, digits, dots, hyphens and underscores, and at most 100 characters." };
    }
    if (ref !== null && !isRef(ref)) {
        return { problem: "This is not the name of a branch, tag or commit." };
    }
    return { address: { owner, repo, ref } };
}

/** Reads what the user typed. Spaces around it do not count */
export function parseAddress(typed: string): Parsed {
    const text = typed.trim();
    if (!text) {
        return { problem: "Name a repository. " + EXAMPLES };
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(text) || text.startsWith("//")) {
        if (!text.startsWith("https://github.com/")) {
            return { problem: "Only addresses that begin with https://github.com/ can be opened." };
        }
        const path = text.slice("https://github.com/".length);
        if (/[?#]/.test(path)) {
            return { problem: "Leave out what follows the \"?\" or \"#\" in the address." };
        }
        const [owner = "", name = "", kind, ...rest] = path.replace(/\/$/, "").split("/");
        if (kind === undefined) {
            return name ? parts(owner, name, null) : { problem: "The address has no repository in it. " + EXAMPLES };
        }
        if (kind !== "tree" || rest.length === 0) {
            return { problem: "Only the address of a repository, or of one of its branches (\u2026/tree/branch), can be opened." };
        }
        return parts(owner, name, rest.join("/"));
    }
    const at = text.indexOf("@");
    const [owner = "", name, ...more] = (at === -1 ? text : text.slice(0, at)).replace(/\/$/, "").split("/");
    if (name === undefined || more.length) {
        return { problem: EXAMPLES };
    }
    return parts(owner, name, at === -1 ? null : text.slice(at + 1));
}

/** For the field of the dialog: why the text cannot be used, or null */
export function addressProblem(typed: string): string | null {
    const parsed = parseAddress(typed);
    return "problem" in parsed ? parsed.problem : null;
}

/** `owner/name`, with `@ref` if one was asked for */
export const addressText = ({ owner, repo, ref }: RepositoryAddress) => `${owner}/${repo}${ref === null ? "" : "@" + ref}`;
