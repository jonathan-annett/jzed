/**
 * The one place that holds a token for GitHub: a variable of this module, in
 * the memory of this tab. It is never written anywhere: not to any storage of
 * the browser, not to a project's record, not into an address, a message or
 * the page. Loading the page again or closing the tab loses it, as intended.
 *
 * The token leaves this module in one way only: as the `Authorization` header
 * of a request that `tokenFetcher` makes, and that function refuses every
 * address that is not at `https://api.github.com/`. Nothing here returns the
 * token, and nothing is to be added that does.
 *
 * Only fine-grained personal access tokens are taken. A classic token reaches
 * every repository that its owner can reach, so it is refused before anything
 * is asked of GitHub.
 */

/** The only host that a request with the token goes to. With the slash, so that nothing else can begin like this */
export const TOKEN_HOST = "https://api.github.com/";

/** What stands where the token was, in a text that turned out to contain it */
const HIDDEN = "[token]";

/** A fine-grained token: the prefix, then letters, digits and underscores. GitHub makes them 93 characters long today */
const FINE_GRAINED = /^github_pat_[A-Za-z0-9_]{29,244}$/;
/** The token of a kind that GitHub marks with a prefix, such as `ghp_` */
const PREFIXED = /^gh([a-z])_[A-Za-z0-9_]+$/;
/** A classic token of before 2021: 40 hex digits */
const OLD_CLASSIC = /^[0-9a-f]{40}$/;

const MAKE_ONE = "At GitHub, make a fine-grained token for the one repository only, with the repository permission \u201cContents\u201d.";

let held: string | null = null;

/** Why this text is not taken as a token, or null. The text itself is never part of the sentence */
export function tokenProblem(typed: string): string | null {
    const text = typed.trim();
    if (!text) {
        return "Paste the token.";
    }
    if (FINE_GRAINED.test(text)) {
        return null;
    }
    if (text.startsWith("ghp_") || OLD_CLASSIC.test(text)) {
        return "This is a classic token. A classic token reaches every repository that you can reach, so jZed does not take it. " + MAKE_ONE;
    }
    if (PREFIXED.test(text)) {
        return "This is not a personal access token: GitHub gives tokens of this kind to apps. " + MAKE_ONE;
    }
    if (text.startsWith("github_pat_")) {
        return "This is not a whole fine-grained token: a part is missing, or something else was pasted with it.";
    }
    return "This is not a fine-grained token of GitHub: those begin with github_pat_. " + MAKE_ONE;
}

/** True if the text is, or has in it, what looks like a token of GitHub of any kind: for fields where none belongs */
export function looksLikeToken(text: string): boolean {
    return /github_pat_[A-Za-z0-9_]{10}|gh[a-z]_[A-Za-z0-9]{20}/.test(text);
}

/** Holds the token from now on, in place of one held before. Returns why not, and then holds what it held */
export function setToken(typed: string): string | null {
    const problem = tokenProblem(typed);
    if (problem === null) {
        held = typed.trim();
    }
    return problem;
}

/** Returns whether one was held */
export function forgetToken(): boolean {
    const was = held !== null;
    held = null;
    return was;
}

export const hasToken = () => held !== null;

/** The text without the token, should it be in there */
export function scrub(text: string): string {
    return held === null || !text.includes(held) ? text : text.split(held).join(HIDDEN);
}

/** Whether the token is in the text */
export const tokenIsIn = (text: string) => held !== null && text.includes(held);

/** A request that was not made, with the reason as its message */
export class TokenRefusal extends Error {
    constructor(message: string) {
        super(message);
        this.name = "TokenRefusal";
    }
}

/** True for an address at api.github.com, written plainly: nothing before the host, and nothing that a browser would read as another one */
export function isTokenAddress(url: string): boolean {
    if (typeof url !== "string" || !url.startsWith(TOKEN_HOST) || /[\s\\@]/.test(url)) {
        return false;
    }
    try {
        const parsed = new URL(url);
        return parsed.origin + "/" === TOKEN_HOST && parsed.username === "" && parsed.password === "" && parsed.href === url;
    } catch {
        return false;
    }
}

/** What went wrong with a request, as a new error if the old one names the token */
function withoutToken(error: unknown, token: string): unknown {
    let text: string;
    try {
        text = `${String(error)}\n${error instanceof Error ? `${error.stack}\n${String(error.cause)}` : ""}`;
    } catch {
        text = token;
    }
    return text.includes(token) ? new TypeError("The request failed.") : error;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Makes of `fetcher` one that sends the token along, to api.github.com and to
 * no other host: a request for any other address is refused here, before it
 * is made. Only `GET`. No cookie, no referrer, no redirect followed, and the
 * answer is not kept in the browser's cache. The token is read when a request
 * is made, so a token that was forgotten is not sent again. An answer of 401
 * (GitHub does not take the token) forgets it.
 */
export function tokenFetcher(fetcher: Fetch): Fetch {
    return async (url, init) => {
        const token = held;
        if (token === null) {
            throw new TokenRefusal("No token is held in this tab.");
        }
        if (!isTokenAddress(url)) {
            throw new TokenRefusal("A request with the token goes to api.github.com only.");
        }
        if ((init.method ?? "GET") !== "GET") {
            throw new TokenRefusal("A request with the token only reads.");
        }
        const headers: Record<string, string> = {};
        new Headers(init.headers).forEach((value, name) => {
            // Nothing that says who asks comes from elsewhere
            if (!/^(authorization|proxy-authorization|cookie)$/i.test(name)) {
                headers[name] = value;
            }
        });
        headers.Authorization = "Bearer " + token;
        let response: Response;
        try {
            response = await fetcher(url, {
                ...init, method: "GET", headers, mode: "cors", credentials: "omit", referrerPolicy: "no-referrer", redirect: "manual", cache: "no-store"
            });
        } catch (error) {
            throw withoutToken(error, token);
        }
        if (response.status === 401 && held === token) {
            held = null;
        }
        return response;
    };
}
