/**
 * The token for GitHub (app/js/zip/github_token.ts) and a private repository
 * fetched with it, with a stand-in for `fetch`: nothing here asks GitHub. The
 * token is made up: see `canaryToken`.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GithubError } from "../app/js/zip/github_errors.ts";
import { readRepository, type Fetcher } from "../app/js/zip/github_fetch.ts";
import { vetAccess } from "../app/js/zip/github_listing.ts";
import { makeFromGithub } from "../app/js/zip/github_make.ts";
import { describeSource, originOf, sourceOf } from "../app/js/zip/github_origin.ts";
import { newProgress } from "../app/js/zip/progress.ts";
import { ProjectStore } from "../app/js/zip/store.ts";
import * as tokens from "../app/js/zip/github_token.ts";
import { forgetToken, hasToken, isTokenAddress, looksLikeToken, scrub, setToken, tokenFetcher, tokenProblem, TokenRefusal } from "../app/js/zip/github_token.ts";
import type { FakeDirectory, FakeFile } from "./fake_fs";
import { FakeLocks, FakeStorage } from "./support/fake_storage";
import { ABOUT, aboutRepo, API, blob, blobSha, bytesOf, canaryToken, COMMIT, otherToken, OWNER, RAW, REPO, SITE, SITE_WITH_MORE, treeOf, type RepoEntry } from "./support/github_repo";

const CANARY = canaryToken();
const ADDRESS = { owner: OWNER, repo: REPO, ref: null };
const HEAD = `${API}/repos/${OWNER}/${REPO}/commits/HEAD`;
const TREE = `${API}/repos/${OWNER}/${REPO}/git/trees/${COMMIT}?recursive=1`;

type Answer = () => Response;

/** A stand-in for GitHub that knows a private repository: it answers only at api.github.com, and only to the token */
class PrivateGithub {
    readonly asked: { url: string; init: RequestInit }[] = [];
    readonly answers = new Map<string, Answer>();

    constructor(entries: readonly RepoEntry[] = SITE, push = false) {
        this.answers.set(ABOUT, () => Response.json(aboutRepo(true, push)));
        this.answers.set(HEAD, () => new Response(COMMIT));
        this.answers.set(TREE, () => Response.json(treeOf(entries)));
        for (const { data, mode } of entries) {
            if (mode === undefined) {
                this.answers.set(blob(data), () => new Response(bytesOf(data) as Uint8Array<ArrayBuffer>));
            }
        }
    }

    /** What `fetch` would be: the fetcher with the token is made of it */
    readonly plain: Fetcher = async (url, init) => {
        this.asked.push({ url, init });
        await new Promise((resolve) => setTimeout(resolve, 1));
        if (init.signal?.aborted) {
            throw new DOMException("Stopped", "AbortError");
        }
        if (new Headers(init.headers).get("authorization") !== "Bearer " + CANARY) {
            return Response.json({ message: "Not Found" }, { status: 404 });
        }
        const answer = this.answers.get(url);
        if (!answer) {
            throw new Error("Not expected: " + url);
        }
        return answer();
    };

    readonly fetcher = tokenFetcher(this.plain);

    get urls() {
        return this.asked.map(({ url }) => url);
    }
}

const options = (github: PrivateGithub, more: object = {}) => ({ fetcher: github.fetcher, withToken: true, signal: new AbortController().signal, ...more });
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

async function readAll(github: PrivateGithub, more: object = {}) {
    const { files } = await readRepository(ADDRESS, options(github, more));
    const read: string[] = [];
    for (const file of files) {
        read.push(text(await file.read()));
    }
    return read;
}

/** What went wrong, whatever it is */
const caught = async (action: Promise<unknown>): Promise<unknown> => action.then(() => {
    throw new Error("It did not fail");
}, (error: unknown) => error);

/** Everything that an error can say, in one text: its sentence, its fields, what caused it, and how it is written down */
function allOf(error: unknown, seen = new Set<unknown>()): string {
    if (typeof error !== "object" || error === null || seen.has(error)) {
        return String(error);
    }
    seen.add(error);
    const own = Object.getOwnPropertyNames(error).map((name) => `${name}=${allOf((error as Record<string, unknown>)[name], seen)}`);
    return [String(error), JSON.stringify(error), ...own, allOf((error as Error).cause, seen)].join("\n");
}

beforeEach(() => {
    forgetToken();
});
afterEach(() => {
    forgetToken();
});

describe("which tokens are taken", () => {
    it("takes a fine-grained token, also with spaces around it, and holds it", () => {
        expect(hasToken()).toBe(false);
        expect(tokenProblem(CANARY)).toBeNull();
        expect(CANARY).toHaveLength(93);
        expect(setToken(`  ${CANARY}\n`)).toBeNull();
        expect(hasToken()).toBe(true);
        expect(forgetToken()).toBe(true);
        expect(hasToken()).toBe(false);
        expect(forgetToken()).toBe(false);
        // Shorter and longer ones, should GitHub change their length
        expect(tokenProblem(["github", "pat", "A".repeat(29)].join("_"))).toBeNull();
        expect(tokenProblem(["github", "pat", "A".repeat(244)].join("_"))).toBeNull();
    });

    it.each([
        ["a classic token", otherToken("p"), "This is a classic token. A classic token reaches every repository that you can reach, so jZed does not take it."],
        ["a classic token of the old kind", "0123456789abcdef0123456789abcdef01234567", "This is a classic token."],
        ["a token of an OAuth app", otherToken("o"), "This is not a personal access token"],
        ["a token of a GitHub app for a user", otherToken("u"), "This is not a personal access token"],
        ["a token of a GitHub app", otherToken("s"), "This is not a personal access token"],
        ["a refresh token", otherToken("r"), "This is not a personal access token"],
        ["nothing", "   ", "Paste the token."],
        ["a fine-grained token that is cut short", CANARY.slice(0, 30), "This is not a whole fine-grained token"],
        ["a fine-grained token with something after it", CANARY + " x", "This is not a whole fine-grained token"],
        ["a fine-grained token with another character in it", CANARY.slice(0, 50) + "-" + CANARY.slice(51), "This is not a whole fine-grained token"],
        ["a fine-grained token that is far too long", CANARY + "A".repeat(200), "This is not a whole fine-grained token"],
        ["a password", "correct horse battery staple", "This is not a fine-grained token of GitHub: those begin with github_pat_."],
        ["the header instead of the token", "Bearer " + CANARY, "This is not a fine-grained token of GitHub"]
    ])("refuses %s, and says why without repeating it", (_, typed, sentence) => {
        const problem = tokenProblem(typed);
        expect(problem).toContain(sentence);
        if (typed.trim()) {
            expect(problem).not.toContain(typed.trim());
            expect(problem).not.toContain(typed.trim().slice(0, 12));
        }
        // What was held before stays
        expect(setToken(CANARY)).toBeNull();
        expect(setToken(typed)).toBe(problem);
        expect(hasToken()).toBe(true);
    });

    it("says for every refusal of another kind what to make instead", () => {
        for (const kind of ["p", "o", "u", "s", "r"]) {
            expect(tokenProblem(otherToken(kind))).toContain("make a fine-grained token for the one repository only, with the repository permission \u201cContents\u201d");
        }
    });

    it("knows what looks like a token, where none belongs", () => {
        for (const typed of [CANARY, `${OWNER}/${REPO}@${CANARY}`, otherToken("p"), `x ${otherToken("s")}`]) {
            expect(looksLikeToken(typed), typed.slice(0, 8)).toBe(true);
        }
        for (const typed of [`${OWNER}/${REPO}`, `${OWNER}/${REPO}@main`, "github_pat_/x", "ghp_/x", `https://github.com/${OWNER}/${REPO}/tree/feature/one`]) {
            expect(looksLikeToken(typed), typed).toBe(false);
        }
    });

    it("has no way to hand the token out", () => {
        setToken(CANARY);
        for (const [name, value] of Object.entries(tokens)) {
            expect(typeof value === "string" ? value : "", name).not.toContain(CANARY);
            expect(JSON.stringify(value) ?? "", name).not.toContain(CANARY);
        }
        for (const result of [hasToken(), tokenProblem(CANARY), setToken(CANARY), isTokenAddress(API + "/"), looksLikeToken(CANARY), scrub("x")]) {
            expect(String(result)).not.toContain(CANARY);
        }
        // Only these leave the module; none of them returns what is held
        expect(Object.keys(tokens).sort()).toEqual(["TOKEN_HOST", "TokenRefusal", "forgetToken", "hasToken", "isTokenAddress", "looksLikeToken", "scrub", "setToken",
            "tokenFetcher", "tokenIsIn", "tokenProblem"].sort());
    });

    it("takes the token out of a text", () => {
        expect(scrub(`a ${CANARY} b`)).toBe(`a ${CANARY} b`);
        setToken(CANARY);
        expect(scrub(`a ${CANARY} b ${CANARY}`)).toBe("a [token] b [token]");
        expect(scrub("nothing")).toBe("nothing");
        expect(new GithubError("refused", `src/${CANARY}.txt`, { detail: `GitHub said ${CANARY}` })).toMatchObject({
            message: "GitHub said [token] (src/[token].txt)", path: "src/[token].txt"
        });
        // Also where a long path is cut short
        expect(new GithubError("bad-path", "x".repeat(100) + CANARY).message).not.toContain(CANARY.slice(0, 15));
    });
});

describe("the fetcher with the token", () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const plain: Fetcher = async (url, init) => {
        seen.push({ url, init });
        return new Response("ok");
    };
    const fetcher = tokenFetcher(plain);
    beforeEach(() => {
        seen.length = 0;
    });

    it("sends the token to api.github.com, with nothing else that says who asks, and follows no redirect", async () => {
        setToken(CANARY);
        const signal = new AbortController().signal;
        await fetcher(API + "/repos/a/b", { headers: { Accept: "text/plain", Cookie: "a=b", authorization: "Basic other" }, credentials: "include", redirect: "follow", referrerPolicy: "unsafe-url", signal });
        expect(seen).toEqual([{
            url: API + "/repos/a/b",
            init: {
                method: "GET", headers: { accept: "text/plain", Authorization: "Bearer " + CANARY }, mode: "cors", credentials: "omit",
                referrerPolicy: "no-referrer", redirect: "manual", cache: "no-store", signal
            }
        }]);
    });

    it.each([
        RAW + "/a/b/c/file.txt",
        "https://raw.githubusercontent.com/",
        "https://github.com/a/b",
        "https://api.github.com",
        "http://api.github.com/repos/a/b",
        "https://api.github.com.example.com/repos/a/b",
        "https://api.github.com@example.com/repos/a/b",
        "https://api.github.com:444/repos/a/b",
        "https://api.github.com/@example.com/",
        "https://api.github.com/\\@example.com/",
        "https://user:pass@api.github.com/repos/a/b",
        "https://API.github.com/repos/a/b",
        " https://api.github.com/repos/a/b",
        "https://api.github.com/repos/a/b\n",
        "https://api.github.com/re\tpos/a/b",
        "https://api.github.com/../x",
        "//api.github.com/repos/a/b",
        "/repos/a/b",
        "wss://api.github.com/",
        "https://example.com/?https://api.github.com/",
        ""
    ])("refuses %j before any request is made", async (url) => {
        setToken(CANARY);
        expect(isTokenAddress(url)).toBe(false);
        const error = await caught(fetcher(url, {}));
        expect(error).toBeInstanceOf(TokenRefusal);
        expect((error as Error).message).toBe("A request with the token goes to api.github.com only.");
        expect(allOf(error)).not.toContain(CANARY);
        expect(seen).toEqual([]);
        // And the token is still held
        expect(hasToken()).toBe(true);
    });

    it("takes the addresses that are asked for", () => {
        for (const url of [ABOUT, HEAD, TREE, blob("x"), `${API}/repos/${OWNER}/${REPO}/commits/feature/one`, `${API}/repos/${OWNER}/${REPO}/commits/v1.0%20x`]) {
            expect(isTokenAddress(url), url).toBe(true);
        }
    });

    it("makes no request without a token, and none that is not a GET", async () => {
        expect(await caught(fetcher(ABOUT, {}))).toMatchObject({ name: "TokenRefusal", message: "No token is held in this tab." });
        setToken(CANARY);
        for (const method of ["POST", "PUT", "PATCH", "DELETE", "get"]) {
            expect(await caught(fetcher(ABOUT, { method })), method).toMatchObject({ message: "A request with the token only reads." });
        }
        expect(seen).toEqual([]);
    });

    it("reads the token when a request is made: one that is forgotten is not sent again, and a new one is", async () => {
        setToken(CANARY);
        await fetcher(ABOUT, {});
        forgetToken();
        expect(await caught(fetcher(ABOUT, {}))).toBeInstanceOf(TokenRefusal);
        const other = canaryToken("OTHER");
        setToken(other);
        await fetcher(ABOUT, {});
        expect(seen.map(({ init }) => (init.headers as Record<string, string>).Authorization)).toEqual(["Bearer " + CANARY, "Bearer " + other]);
    });

    it("forgets the token when GitHub does not take it, and for no other answer", async () => {
        for (const status of [200, 301, 403, 404, 409, 422, 429, 500]) {
            setToken(CANARY);
            await tokenFetcher(async () => new Response(null, { status }))(ABOUT, {});
            expect(hasToken(), String(status)).toBe(true);
        }
        await tokenFetcher(async () => new Response("", { status: 401 }))(ABOUT, {});
        expect(hasToken()).toBe(false);
    });

    it("does not forget a new token for the answer to an old one", async () => {
        setToken(CANARY);
        let answer = (_: Response) => {};
        const asked = tokenFetcher(() => new Promise<Response>((resolve) => (answer = resolve)))(ABOUT, {});
        setToken(canaryToken("NEWER"));
        answer(new Response("", { status: 401 }));
        await asked;
        expect(hasToken()).toBe(true);
    });

    it("does not pass on a failure that names the token", async () => {
        setToken(CANARY);
        const naming = await caught(tokenFetcher(async (_, init) => {
            throw new TypeError("Failed with " + JSON.stringify(init.headers));
        })(ABOUT, {}));
        expect(allOf(naming)).not.toContain(CANARY);
        expect(naming).toBeInstanceOf(TypeError);
        const inCause = await caught(tokenFetcher(async (_, init) => {
            throw new Error("Failed", { cause: (init.headers as Record<string, string>).Authorization });
        })(ABOUT, {}));
        expect(allOf(inCause)).not.toContain(CANARY);
        // Any other failure is passed on as it is
        const lost = new TypeError("Failed to fetch");
        expect(await caught(tokenFetcher(async () => {
            throw lost;
        })(ABOUT, {}))).toBe(lost);
    });
});

describe("a private repository, fetched with the token", () => {
    beforeEach(() => {
        setToken(CANARY);
    });

    it("asks api.github.com for everything, and no other host", async () => {
        const github = new PrivateGithub(SITE_WITH_MORE);
        const { commit, access, listing } = await readRepository(ADDRESS, options(github));
        expect([commit, access]).toEqual([COMMIT, { private: true, canPush: false }]);
        expect(listing.leftOut).toHaveLength(2);
        // First whether the token is taken for the repository, then the commit, then the list
        expect(github.urls).toEqual([ABOUT, HEAD, TREE]);
        expect(await readAll(github)).toEqual(["# Example\n", "", "console.log('hello');\n", "café\n"]);
        expect(github.urls.slice(6).sort()).toEqual(SITE.map(({ data }) => blob(data)).sort());
        expect(blob("")).toBe(`${API}/repos/${OWNER}/${REPO}/git/blobs/${blobSha("")}`);
        for (const { url, init } of github.asked) {
            expect(url.startsWith(API + "/"), url).toBe(true);
            expect(new URL(url).hostname).toBe("api.github.com");
            expect(init).toMatchObject({ method: "GET", mode: "cors", credentials: "omit", referrerPolicy: "no-referrer", redirect: "manual", cache: "no-store" });
            const headers = init.headers as Record<string, string>;
            expect(Object.keys(headers).sort()).toEqual(["Authorization", "accept"]);
            expect(headers.Authorization).toBe("Bearer " + CANARY);
            expect(url).not.toContain(CANARY);
        }
        expect(github.asked.map(({ init }) => (init.headers as Record<string, string>).accept)).toEqual([
            "application/vnd.github+json", "application/vnd.github.sha", "application/vnd.github+json",
            "application/vnd.github+json", "application/vnd.github.sha", "application/vnd.github+json",
            ...SITE.map(() => "application/vnd.github.raw+json")
        ]);
    });

    it("cannot send the token to the host of the files of public repositories: such a request is refused, not made", async () => {
        const github = new PrivateGithub();
        // The mistake that the fetcher is there to stop: the token's fetcher, used as for a public repository
        const { files } = await readRepository(ADDRESS, { fetcher: github.fetcher, signal: new AbortController().signal });
        const error = await caught(files[0]!.read());
        expect(error).toMatchObject({ code: "no-token", message: "A request with the token goes to api.github.com only." });
        expect(github.urls.filter((url) => !url.startsWith(API + "/"))).toEqual([]);
    });

    it("still checks every file against the size and the id of the list", async () => {
        const larger = new PrivateGithub();
        larger.answers.set(blob("console.log('hello');\n"), () => new Response("console.log('hello');\n// more"));
        expect(await caught(readAll(larger))).toMatchObject({ code: "wrong-size", path: "src/main.js" });
        const other = new PrivateGithub();
        other.answers.set(blob("console.log('hello');\n"), () => new Response("console.log('HELLO');\n"));
        expect(await caught(readAll(other))).toMatchObject({ code: "wrong-content", path: "src/main.js" });
        const gone = new PrivateGithub();
        gone.answers.set(blob("console.log('hello');\n"), () => new Response("", { status: 404 }));
        expect(await caught(readAll(gone))).toMatchObject({ code: "file-missing", message: "A file of the repository could not be fetched: GitHub answered with the error 404. (src/main.js)" });
    });

    it("reads what GitHub says of the repository as a stranger's answer", () => {
        expect(vetAccess(aboutRepo(true, true))).toEqual({ private: true, canPush: true });
        expect(vetAccess(aboutRepo(false, false))).toEqual({ private: false, canPush: false });
        expect(vetAccess({ private: true })).toEqual({ private: true, canPush: false });
        expect(vetAccess({ private: true, permissions: {} })).toEqual({ private: true, canPush: false });
        for (const answer of [null, [], "private", {}, { private: "true" }, { private: 1 }, { private: true, permissions: "all" }, { private: true, permissions: { push: "yes" } },
            { private: true, permissions: [] }]) {
            expect(() => vetAccess(answer), JSON.stringify(answer)).toThrow(GithubError);
        }
    });

    /** Every answer of GitHub that is refused has the token in it, wherever a server could put it */
    const echo = (status: number, headers: Record<string, string> = {}) => () => Response.json({ message: `Bad credentials ${CANARY}`, token: CANARY, documentation_url: `https://example.com/${CANARY}` },
        { status, statusText: CANARY, headers: { "x-echo": CANARY, ...headers } });

    it.each([
        ["the token is wrong, expired or revoked", ABOUT, echo(401), "bad-token", "GitHub did not take the token: it is wrong, it has expired, or it was revoked. jZed has forgotten it.", false],
        ["the token is refused later, with the list", TREE, echo(401), "bad-token", "GitHub did not take the token: it is wrong, it has expired, or it was revoked. jZed has forgotten it.", false],
        ["the token is refused with a file", blob("# Example\n"), echo(401), "bad-token", "jZed has forgotten it.", false],
        ["the token is not for the repository (404)", ABOUT, echo(404), "no-access", "GitHub does not show this repository to the token. The token may not be for this repository, it may lack the repository permission " +
            "\u201cContents: Read-only\u201d, an organisation that owns the repository may not have approved it yet, or the name may be spelled another way.", true],
        ["the token is not for the repository (403)", ABOUT, echo(403), "no-access", "GitHub does not show this repository to the token.", true],
        ["the token may not read the files", HEAD, echo(403), "no-access", "GitHub does not show the files of this repository to the token. To read them, the token needs the repository permission \u201cContents: Read-only\u201d.", true],
        ["the commit is not shown", HEAD, echo(404), "no-access", "GitHub does not show the files of this repository to the token.", true],
        ["the list is not shown", TREE, echo(404), "no-access", "GitHub does not show this repository to the token.", true],
        ["the limit on requests is reached", ABOUT, echo(403, { "x-ratelimit-remaining": "0", "x-ratelimit-limit": "5000" }), "limit",
            "GitHub's limit on requests has been reached. With a token it is 5,000 requests an hour, counted for the account that the token belongs to, and every file is one request. Try again later.", true],
        ["the limit on requests is reached with a file", blob("# Example\n"), echo(429, { "retry-after": "60" }), "limit", "With a token it is 5,000 requests an hour", true],
        ["an organisation wants single sign-on", ABOUT, echo(403, { "x-github-sso": `required; url=https://github.com/orgs/example-owner/sso?authorization_request=${CANARY}` }), "sso",
            "The organisation that owns this repository wants the token to be authorised for single sign-on. That is done at GitHub, where the token is listed " +
            "(Settings, Developer settings, Personal access tokens).", true],
        ["GitHub has an error of its own", TREE, echo(500), "refused", "GitHub answered with the error 500.", true],
        ["GitHub answers with another address", ABOUT, echo(301, { location: `https://example.com/${CANARY}` }), "redirect", "The repository may have been renamed or moved", true]
    ])("when %s: says so in a sentence, and nothing of the token is in what is thrown", async (_, url, answer, code, sentence, held) => {
        const github = new PrivateGithub();
        github.answers.set(url, answer);
        const error = await caught(readAll(github));
        expect(error).toBeInstanceOf(GithubError);
        expect(error).toMatchObject({ code });
        expect((error as Error).message).toContain(sentence);
        const all = allOf(error);
        expect(all).not.toContain(CANARY);
        expect(all).not.toContain(CANARY.slice(0, 20));
        expect(all).not.toContain(CANARY.slice(-20));
        expect(all).not.toContain("Bearer");
        expect(hasToken()).toBe(held);
    });

    it("says of a branch that is not there that it may also be the token", async () => {
        const github = new PrivateGithub();
        const error = await caught(readRepository({ ...ADDRESS, ref: "no-such" }, options(github)).then(({ files }) => files));
        // The stand-in has no answer for it: as the network failing
        expect(error).toMatchObject({ code: "offline" });
        github.answers.set(`${API}/repos/${OWNER}/${REPO}/commits/no-such`, () => new Response("", { status: 404 }));
        expect(await caught(readRepository({ ...ADDRESS, ref: "no-such" }, options(github)))).toMatchObject({
            code: "no-access",
            message: "The repository has no branch, tag or commit called no-such, or GitHub does not show its files to the token. To read them, the token needs the repository permission \u201cContents: Read-only\u201d."
        });
    });

    it("after GitHub has refused the token, the requests that follow say the same, and none is made", async () => {
        const github = new PrivateGithub();
        github.answers.set(blob(""), () => new Response("", { status: 401 }));
        const { files } = await readRepository(ADDRESS, options(github));
        const before = github.asked.length;
        // empty.txt is the second file: the first is fine, the second is refused, and with it the token is gone
        expect(text(await files[0]!.read())).toBe("# Example\n");
        expect(await caught(files[1]!.read())).toMatchObject({ code: "bad-token" });
        expect(hasToken()).toBe(false);
        const asked = github.asked.length;
        expect(asked).toBeGreaterThan(before);
        // A file that was not asked for yet
        const again = await readRepository(ADDRESS, options(github)).catch((error: unknown) => error);
        expect(again).toMatchObject({ code: "no-token", message: "No token is held in this tab." });
        expect(github.asked.length).toBe(asked);
    });

    it("does not read an answer that has the token in it: nothing of it could be kept or shown", async () => {
        const inPath = new PrivateGithub([...SITE, { path: `notes/${CANARY}.txt`, data: "x" }]);
        const error = await caught(readRepository(ADDRESS, options(inPath)));
        expect(error).toMatchObject({ code: "bad-answer" });
        expect(allOf(error)).not.toContain(CANARY);
        const about = new PrivateGithub();
        about.answers.set(ABOUT, () => Response.json({ ...aboutRepo(), description: CANARY }));
        expect(await caught(readRepository(ADDRESS, options(about)))).toMatchObject({ code: "bad-answer" });
        // A hostile path is still said with its name, and that name is not the token
        const bad = new PrivateGithub([...SITE, { path: "../outside.txt", data: "x" }]);
        expect(await caught(readRepository(ADDRESS, options(bad)))).toMatchObject({ code: "bad-path", message: expect.stringContaining("which could lead out of the project's folder. (..)") });
    });

    it("says that no token is held, and asks nothing, when there is none", async () => {
        forgetToken();
        const github = new PrivateGithub();
        expect(await caught(readRepository(ADDRESS, options(github)))).toMatchObject({ code: "no-token", message: "No token is held in this tab." });
        expect(github.asked).toEqual([]);
    });
});

describe("what is kept of a private repository", () => {
    let storage: FakeStorage;
    let store: ProjectStore;
    beforeEach(async () => {
        setToken(CANARY);
        storage = new FakeStorage();
        store = await ProjectStore.open(storage as unknown as FileSystemDirectoryHandle, new FakeLocks());
    });
    const make = (github: PrivateGithub, more: object = {}) =>
        makeFromGithub(store, ADDRESS, { fetcher: github.fetcher, withToken: true, progress: newProgress("list"), cancelled: () => false, ...more });

    /** The text of every file in the storage, by its path */
    async function everything(folder: FakeDirectory = storage, prefix = ""): Promise<Record<string, string>> {
        const found: Record<string, string> = {};
        for (const entry of folder.entries.values()) {
            if ("entries" in entry) {
                Object.assign(found, await everything(entry as FakeDirectory, prefix + entry.name + "/"));
            } else {
                found[prefix + entry.name] = await (await (entry as FakeFile).getFile()).text();
            }
        }
        return found;
    }

    it("says that it is private and whether it could be written to, and has nothing of the token", async () => {
        const { record } = await make(new PrivateGithub(SITE, true));
        expect(record.source).toEqual({ kind: "github", owner: OWNER, repo: REPO, ref: "", commit: COMMIT, fetched: expect.any(Number), private: true, canPush: true });
        const origin = await store.origin(record.id) as Record<string, unknown>;
        expect(origin).toMatchObject({ version: 1, host: "github.com", owner: OWNER, repo: REPO, ref: null, commit: COMMIT, private: true, canPush: true });
        expect(Object.keys(origin).sort()).toEqual(["canPush", "commit", "fetched", "files", "host", "leftOut", "owner", "private", "ref", "repo", "version"]);
        expect(Object.keys(record.source).sort()).toEqual(["canPush", "commit", "fetched", "kind", "owner", "private", "ref", "repo"]);
        expect((await store.list())[0]!.source).toEqual(record.source);

        const files = await everything();
        const names = Object.keys(files).map((name) => name.split("/").slice(2).join("/")).sort();
        expect(names).toEqual(["files/README.md", "files/empty.txt", "files/src/main.js", "files/src/naïve file #1.txt", "origin.json", "project.json"]);
        const all = JSON.stringify(files) + JSON.stringify(record) + JSON.stringify(origin);
        // Not the token, not a part of it, and nothing that is made from it
        for (const part of [CANARY, CANARY.slice(0, 16), CANARY.slice(-16), "github_pat", "Bearer", "token", "authorization"]) {
            expect(all.toLowerCase(), part).not.toContain(part.toLowerCase());
        }
        const digest = async (name: string) => Array.from(new Uint8Array(await crypto.subtle.digest(name, new TextEncoder().encode(CANARY))), (byte) => byte.toString(16).padStart(2, "0")).join("");
        for (const name of ["SHA-1", "SHA-256"]) {
            expect(all, name).not.toContain((await digest(name)).slice(0, 12));
        }
    });

    it("a repository that the token cannot write to is kept as such", async () => {
        const { record } = await make(new PrivateGithub(SITE, false));
        expect(record.source).toMatchObject({ private: true, canPush: false });
        expect(await store.origin(record.id)).toMatchObject({ private: true, canPush: false });
    });

    it("a public repository that was fetched with a token is kept as any public one", async () => {
        const github = new PrivateGithub();
        github.answers.set(ABOUT, () => Response.json(aboutRepo(false, true)));
        const { record } = await make(github);
        expect(Object.keys(record.source).sort()).toEqual(["commit", "fetched", "kind", "owner", "ref", "repo"]);
        expect(Object.keys(await store.origin(record.id) as object).sort()).toEqual(["commit", "fetched", "files", "host", "leftOut", "owner", "ref", "repo", "version"]);
        expect(JSON.stringify(await everything())).not.toContain(CANARY);
    });

    it("is described as private, in the sign and in the picker", () => {
        const at = Date.UTC(2027, 0, 1, 12);
        const listing = { files: [], leftOut: [], bytes: 0 };
        const access = { private: true, canPush: false };
        expect(describeSource(sourceOf({ ...ADDRESS, ref: "main" }, COMMIT, at, access), 0))
            .toBe("from the private repository github.com/example-owner/example-repo, branch or tag main, commit 1a2b3c4, fetched 1 Jan 2027");
        expect(describeSource(sourceOf(ADDRESS, COMMIT, at, { private: false, canPush: true }), 0)).toBe("from github.com/example-owner/example-repo, default branch, commit 1a2b3c4, fetched 1 Jan 2027");
        expect(describeSource({ kind: "github", owner: "<b>", repo: "r", ref: "", commit: COMMIT, private: true }, at)).toBe("from the private repository on GitHub, default branch, commit 1a2b3c4, fetched 1 Jan 2027");
        // A record that says it in another way is not believed
        expect(describeSource({ kind: "github", owner: "o", repo: "r", ref: "", commit: COMMIT, private: "yes" as unknown as true }, at)).toMatch(/^from github\.com\/o\/r, /);
        expect(originOf(ADDRESS, COMMIT, at, listing, access)).toMatchObject({ private: true, canPush: false });
        expect(originOf(ADDRESS, COMMIT, at, listing)).not.toHaveProperty("private");
    });

    it("leaves nothing behind when the token is refused half way", async () => {
        const github = new PrivateGithub();
        github.answers.set(blob("console.log('hello');\n"), () => new Response("", { status: 401 }));
        expect(await caught(make(github))).toMatchObject({ code: "bad-token" });
        expect(storage.paths()).toEqual([]);
        expect(await store.list()).toEqual([]);
        expect(hasToken()).toBe(false);
    });
});
