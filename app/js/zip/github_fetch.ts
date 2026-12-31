/**
 * Fetching a repository from GitHub.
 *
 * A public one, with nothing that says who asks: no cookie, no `Authorization`
 * header, no token, no referrer. Three kinds of request are made, to two hosts
 * and no other:
 *
 *     api.github.com/repos/<owner>/<repo>/commits/<ref or HEAD>     the commit's id
 *     api.github.com/repos/<owner>/<repo>/git/trees/<commit>        its list of files
 *     raw.githubusercontent.com/<owner>/<repo>/<commit>/<path>      each file
 *
 * A private one (`withToken`), with a token that the fetcher adds
 * (`github_token.ts`). Then every request goes to api.github.com, and that
 * fetcher makes none to any other host:
 *
 *     api.github.com/repos/<owner>/<repo>                           whether the token is taken for it
 *     api.github.com/repos/<owner>/<repo>/commits/<ref or HEAD>     the commit's id
 *     api.github.com/repos/<owner>/<repo>/git/trees/<commit>        its list of files
 *     api.github.com/repos/<owner>/<repo>/git/blobs/<id>            each file, by the id of its content
 *
 * Either way every file is of that one commit. A redirect is never followed:
 * it could lead to another host. Every answer is read as if a stranger had
 * sent it (`github_listing.ts`), and no more bytes of it are taken than were
 * announced.
 */
import type { ProjectFile } from "./paths.ts";
import type { ZipLimits } from "./read.ts";
import { Cancelled } from "./progress.ts";
import type { RepositoryAddress } from "./github_address.ts";
import { GithubError, shown } from "./github_errors.ts";
import { GITHUB_LIMITS, vetAccess, vetCommit, vetListing, type Access, type ListedFile, type Listing } from "./github_listing.ts";
import { scrub, tokenIsIn, TokenRefusal } from "./github_token.ts";

export const API_HOST = "https://api.github.com";
export const RAW_HOST = "https://raw.githubusercontent.com";

/** How many files are asked for at a time */
export const AT_A_TIME = 6;
/** Longest list of files that is read: far more than 5,000 files need */
const MAX_LIST_BYTES = 64_000_000;
/** Longest answer that is read about the repository itself: GitHub sends a few thousand bytes */
const MAX_ABOUT_BYTES = 1_000_000;
/** Longest answer that can be the id of a commit */
const MAX_ID_BYTES = 200;
const DAY = 24 * 60 * 60 * 1000;

/** What is used of `fetch` */
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export interface FetchOptions {
    readonly fetcher: Fetcher;
    /** Aborted when the user cancels: every request then stops, and what waits rejects with `Cancelled` */
    readonly signal: AbortSignal;
    readonly limits?: ZipLimits;
    /** The time, for tests */
    readonly now?: () => number;
    /**
     * True if `fetcher` adds a token (`tokenFetcher`). Then nothing is asked of
     * raw.githubusercontent.com, and what GitHub says of the token is understood.
     */
    readonly withToken?: boolean;
    /** Of one fetch of a repository: what its requests have to tell each other */
    readonly state?: { badToken: GithubError | null };
}

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/** The addresses that are asked for */
export const commitUrl = ({ owner, repo, ref }: RepositoryAddress) => `${API_HOST}/repos/${owner}/${repo}/commits/${ref === null ? "HEAD" : encodePath(ref)}`;
export const listingUrl = ({ owner, repo }: RepositoryAddress, commit: string) => `${API_HOST}/repos/${owner}/${repo}/git/trees/${commit}?recursive=1`;
export const fileUrl = ({ owner, repo }: RepositoryAddress, commit: string, path: string) => `${RAW_HOST}/${owner}/${repo}/${commit}/${encodePath(path)}`;
/** With a token only */
export const aboutUrl = ({ owner, repo }: RepositoryAddress) => `${API_HOST}/repos/${owner}/${repo}`;
export const blobUrl = ({ owner, repo }: RepositoryAddress, sha: string) => `${API_HOST}/repos/${owner}/${repo}/git/blobs/${sha}`;

/** When GitHub says that requests are taken again, as the user's clock shows it; null if it does not say */
export function retryTime(headers: Headers, now: number): string | null {
    const after = headers.get("retry-after");
    const reset = headers.get("x-ratelimit-reset");
    const at = after !== null && /^\d{1,6}$/.test(after) ? now + Number(after) * 1000 :
        reset !== null && /^\d{1,12}$/.test(reset) ? Number(reset) * 1000 : NaN;
    // A time that cannot be right is not shown
    if (!(at > now - DAY && at < now + DAY)) {
        return null;
    }
    // The next whole minute, so that the time shown is not too early
    const time = new Date(Math.ceil(Math.max(at, now) / 60_000) * 60_000);
    const clock = time.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    return time.toDateString() === new Date(now).toDateString() ? clock :
        `${clock} on ${time.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`;
}

function limitReached(headers: Headers, now: number, withToken: boolean): GithubError {
    const time = retryTime(headers, now);
    return new GithubError("limit", null, {
        detail: "GitHub's limit on requests has been reached. " + (withToken ?
            "With a token it is 5,000 requests an hour, counted for the account that the token belongs to, and every file is one request. " :
            "For people who are not signed in it is 60 requests an hour, counted for the network address that they share with others. ") +
            (time === null ? "Try again later." : `It can be tried again after ${time}.`)
    });
}

/** Asks for one address. Returns the answer if it is one to read; `Accept` is the only header sent, but for what a fetcher with a token adds */
async function ask(url: string, accept: string | null, { fetcher, signal, now = Date.now, withToken = false, state }: FetchOptions): Promise<Response> {
    if (signal.aborted) {
        throw new Cancelled();
    }
    let response: Response;
    try {
        response = await fetcher(url, {
            method: "GET",
            ...accept === null ? {} : { headers: { Accept: accept } },
            mode: "cors",
            // No cookie and no sign-in of the browser goes along
            credentials: "omit",
            referrerPolicy: "no-referrer",
            // Not followed: the browser then gives an answer that cannot be read, and nothing goes to a third host
            redirect: "manual",
            signal
        });
    } catch (cause) {
        if (signal.aborted) {
            throw new Cancelled();
        }
        if (cause instanceof TokenRefusal) {
            // Not made at all. After GitHub has refused the token, that is the thing to say
            throw state?.badToken ?? new GithubError("no-token", null, { detail: cause.message });
        }
        throw new GithubError("offline", null, { cause });
    }
    const { status, headers } = response;
    if (response.type === "opaqueredirect" || status >= 300 && status < 400) {
        void response.body?.cancel().catch(() => {});
        throw new GithubError("redirect");
    }
    if (withToken && status === 401) {
        void response.body?.cancel().catch(() => {});
        const error = new GithubError("bad-token");
        if (state) {
            state.badToken ??= error;
        }
        throw error;
    }
    if (status === 429 || status === 403 && (headers.get("x-ratelimit-remaining") === "0" || headers.has("retry-after"))) {
        void response.body?.cancel().catch(() => {});
        throw limitReached(headers, now(), withToken);
    }
    if (withToken && status === 403 && headers.has("x-github-sso")) {
        void response.body?.cancel().catch(() => {});
        throw new GithubError("sso");
    }
    return response;
}

/** An answer that is not the one hoped for: its body is not read */
function refuse(response: Response, error: GithubError): never {
    void response.body?.cancel().catch(() => {});
    throw error;
}

const answered = (status: number) => new GithubError("refused", null, { detail: `GitHub answered with the error ${status}.` });

/**
 * Reads the bytes of an answer into `room`, and no more: `tooMany` is thrown
 * as soon as there are more. `count` is told of the bytes as they arrive, and
 * may throw. Returns how many there were.
 */
async function readInto(response: Response, room: Uint8Array, signal: AbortSignal, tooMany: () => Error, count: (bytes: number) => void): Promise<number> {
    const reader = response.body?.getReader();
    if (!reader) {
        throw new GithubError("bad-answer");
    }
    let length = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) {
                return length;
            }
            if (length + value.length > room.length) {
                throw tooMany();
            }
            count(value.length);
            room.set(value, length);
            length += value.length;
        }
    } catch (cause) {
        void reader.cancel().catch(() => {});
        if (signal.aborted) {
            throw new Cancelled();
        }
        if (cause instanceof GithubError || cause instanceof Cancelled) {
            throw cause;
        }
        // The connection was lost half way
        throw new GithubError("offline", null, { cause });
    }
}

/** Reads an answer of text that is at most `max` bytes long */
async function readText(response: Response, max: number, signal: AbortSignal, tooMany: () => Error): Promise<string> {
    const chunks: Uint8Array[] = [];
    let length = 0;
    // No buffer of the largest size for an answer that is mostly small
    const reader = response.body?.getReader();
    if (!reader) {
        throw new GithubError("bad-answer");
    }
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            length += value.length;
            if (length > max) {
                throw tooMany();
            }
            chunks.push(value);
        }
    } catch (cause) {
        void reader.cancel().catch(() => {});
        if (signal.aborted) {
            throw new Cancelled();
        }
        if (cause instanceof GithubError) {
            throw cause;
        }
        throw new GithubError("offline", null, { cause });
    }
    const bytes = new Uint8Array(length);
    let at = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, at);
        at += chunk.length;
    }
    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (cause) {
        throw new GithubError("bad-answer", null, { cause });
    }
}

/** Parses an answer that is to be JSON. With a token, an answer that has the token in it is not read: nothing of it may be kept or shown */
function parsed(text: string, withToken: boolean): unknown {
    if (withToken && tokenIsIn(text)) {
        throw new GithubError("bad-answer");
    }
    try {
        return JSON.parse(text);
    } catch (cause) {
        throw new GithubError("bad-answer", null, { cause });
    }
}

/**
 * With a token, first: asks GitHub about the repository itself, which shows
 * that the token is taken for it. Resolves to whether it is private and
 * whether GitHub says that it may be written to.
 */
export async function fetchAccess(address: RepositoryAddress, options: FetchOptions): Promise<Access> {
    const response = await ask(aboutUrl(address), "application/vnd.github+json", options);
    const { status } = response;
    if (status === 403 || status === 404) {
        refuse(response, new GithubError("no-access"));
    }
    if (status !== 200) {
        refuse(response, answered(status));
    }
    return vetAccess(parsed(await readText(response, MAX_ABOUT_BYTES, options.signal, () => new GithubError("bad-answer")), true));
}

/** Finds the commit that a branch, tag or commit id stands for, or the one that the repository shows first */
export async function resolveCommit(address: RepositoryAddress, options: FetchOptions): Promise<string> {
    // GitHub then sends the id alone, as text
    const response = await ask(commitUrl(address), "application/vnd.github.sha", options);
    const { status } = response;
    if (options.withToken && (status === 403 || status === 404)) {
        // The repository itself was shown to the token a moment ago
        refuse(response, new GithubError("no-access", null, {
            detail: (address.ref === null || status === 403 ? "GitHub does not show the files of this repository to the token. " :
                `The repository has no branch, tag or commit called ${shown(scrub(address.ref))}, or GitHub does not show its files to the token. `) +
                "To read them, the token needs the repository permission \u201cContents: Read-only\u201d."
        }));
    }
    if (status === 404) {
        refuse(response, new GithubError("not-found", null, address.ref === null ? {} : {
            detail: `GitHub has no public repository with this name, or the repository has no branch, tag or commit called ${shown(scrub(address.ref))}.`
        }));
    }
    if (status === 422) {
        refuse(response, new GithubError("no-such-ref"));
    }
    if (status === 409) {
        refuse(response, new GithubError("empty"));
    }
    if (status !== 200) {
        refuse(response, answered(status));
    }
    return vetCommit(await readText(response, MAX_ID_BYTES, options.signal, () => new GithubError("bad-answer")));
}

/** Asks for the list of all files of the commit, and checks it */
export async function fetchListing(address: RepositoryAddress, commit: string, options: FetchOptions): Promise<Listing> {
    const response = await ask(listingUrl(address, commit), "application/vnd.github+json", options);
    const { status } = response;
    if (options.withToken && (status === 403 || status === 404)) {
        refuse(response, new GithubError("no-access"));
    }
    if (status === 404) {
        refuse(response, new GithubError("not-found"));
    }
    if (status === 409) {
        refuse(response, new GithubError("empty"));
    }
    if (status !== 200) {
        refuse(response, answered(status));
    }
    const text = await readText(response, MAX_LIST_BYTES, options.signal, () => new GithubError("too-many-files"));
    return vetListing(parsed(text, options.withToken === true), commit.length, options.limits ?? GITHUB_LIMITS);
}

/** The id that git gives to these bytes as the content of a file */
async function blobId(bytes: Uint8Array, idLength: number): Promise<string> {
    const header = new TextEncoder().encode(`blob ${bytes.length}\0`);
    const whole = new Uint8Array(header.length + bytes.length);
    whole.set(header);
    whole.set(bytes, header.length);
    const digest = await crypto.subtle.digest(idLength === 64 ? "SHA-256" : "SHA-1", whole);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Fetches one file of the commit. It must have the size that the list states,
 * exactly, and be the content that the list names by its id.
 */
async function fetchFile(address: RepositoryAddress, commit: string, file: ListedFile, options: FetchOptions, count: (bytes: number) => void): Promise<Uint8Array<ArrayBuffer>> {
    // With a token: by the id of the content, as bytes, from the host that the token goes to
    const response = options.withToken ? await ask(blobUrl(address, file.sha), "application/vnd.github.raw+json", options) :
        await ask(fileUrl(address, commit, file.path), null, options);
    if (response.status !== 200) {
        refuse(response, new GithubError("file-missing", file.path, { detail: `A file of the repository could not be fetched: GitHub answered with the error ${response.status}.` }));
    }
    const bytes = new Uint8Array(file.size);
    const length = await readInto(response, bytes, options.signal, () => new GithubError("wrong-size", file.path), count);
    if (length !== file.size) {
        throw new GithubError("wrong-size", file.path);
    }
    if (await blobId(bytes, file.sha.length) !== file.sha) {
        throw new GithubError("wrong-content", file.path);
    }
    return bytes;
}

export interface FetchedRepository {
    readonly commit: string;
    readonly listing: Listing;
    /** With a token: what GitHub said of the repository. Null without one */
    readonly access: Access | null;
    /**
     * The files, in the order of the list. Each is fetched when it is read, and
     * a few of those after it are asked for at the same time. Read them in
     * order. The limit of bytes counts what arrives, for all files together.
     */
    readonly files: ProjectFile[];
}

/**
 * Asks GitHub for the commit and its list of files. Rejects with a
 * `GithubError`, or with `Cancelled` once `signal` is aborted. No file has
 * been fetched when this resolves.
 */
export async function readRepository(address: RepositoryAddress, given: FetchOptions): Promise<FetchedRepository> {
    const options: FetchOptions = { ...given, state: { badToken: null } };
    const limits = options.limits ?? GITHUB_LIMITS;
    const access = options.withToken ? await fetchAccess(address, options) : null;
    const commit = await resolveCommit(address, options);
    const listing = await fetchListing(address, commit, options);
    let total = 0;
    const own = listing.files.map(() => 0);
    const started = new Map<number, Promise<Uint8Array<ArrayBuffer>>>();
    const start = (index: number) => {
        // Reading a file again does not count it twice
        total -= own[index]!;
        own[index] = 0;
        const fetched = fetchFile(address, commit, listing.files[index]!, options, (bytes) => {
            own[index]! += bytes;
            total += bytes;
            if (total > limits.bytes) {
                throw new GithubError("too-large", null, {
                    detail: `The repository's files are more than ${(limits.bytes / 1e6).toLocaleString("en")} MB together, the most that jZed opens.`
                });
            }
        });
        // One that fails before it is read is reported when it is read
        fetched.catch(() => {});
        started.set(index, fetched);
        return fetched;
    };
    const files = listing.files.map(({ path }, index) => ({
        path,
        async read() {
            const last = Math.min(index + AT_A_TIME, listing.files.length);
            for (let next = index + 1; next < last; next++) {
                if (!started.has(next)) {
                    start(next);
                }
            }
            const fetched = started.get(index) ?? start(index);
            try {
                return await fetched;
            } finally {
                started.delete(index);
            }
        }
    }));
    return { commit, listing, access, files };
}
