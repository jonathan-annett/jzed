/**
 * A private repository on GitHub, opened with a token that jZed holds in the
 * memory of the tab and nowhere else.
 *
 * No test here asks GitHub, or any other site, for anything. The two hosts are
 * played by the test: every request to them that the test did not expect is
 * stopped and fails the test. After every test it is checked that a request
 * which carried a token went to api.github.com, and that none had a cookie, a
 * referrer or the token in its address.
 *
 * The token is made up (`canaryToken`): it is put together from parts, so that
 * no file here has a text of a token's shape in it. The rules for tokens, the
 * requests and the record are in unit/github_token.test.ts.
 */
import { readFileSync } from "node:fs";
import type { BrowserContext, Page, Route } from "@playwright/test";
import { openZip } from "../app/js/zip/read.ts";
import { ABOUT, aboutRepo, API, blob, bytesOf, canaryToken, COMMIT, encodePath, otherToken, OWNER, RAW, REPO, SITE, treeOf, type RepoEntry } from "../unit/support/github_repo.ts";
import { expect, openPicker, openProject, pickerEntry, runCommand, test as base, waitForProject, type Problems } from "./fixtures";
import { fileList } from "./local_folder";
import { dialog, edit, indicator, kept, notices, NOTHING, press } from "./zip_files";

const OPEN = "Project:Open GitHub Repository";
const SET = "GitHub:Set Token";
const FORGET = "GitHub:Forget Token";
const CANARY = canaryToken();
const SECOND = canaryToken("SECOND");
/** How both begin: more than the prefix, which the dialog names */
const START = CANARY.slice(0, 15);
const CORS = {
    "access-control-allow-origin": "*",
    "access-control-expose-headers": "ETag, Link, Location, Retry-After, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Used, X-RateLimit-Resource, X-RateLimit-Reset, X-GitHub-SSO"
};
/** What GitHub answers when a browser asks whether it may send the token along */
const PREFLIGHT = { ...CORS, "access-control-allow-headers": "Authorization, Accept", "access-control-allow-methods": "GET", "access-control-max-age": "600" };

type Answer = { status?: number; body?: string | Buffer; headers?: Record<string, string>; contentType?: string };
type Play = Answer | ((route: Route) => Promise<void>);

const commitUrl = (ref = "HEAD") => `${API}/repos/${OWNER}/${REPO}/commits/${ref}`;
const TREE = `${API}/repos/${OWNER}/${REPO}/git/trees/${COMMIT}?recursive=1`;
const raw = (path: string) => `${RAW}/${OWNER}/${REPO}/${COMMIT}/${encodePath(path)}`;
const FILES = ["/README.md", "/empty.txt", "/src/main.js", "/src/naïve file #1.txt"];
const BLOBS = SITE.map(({ data }) => blob(data)).sort();

/** The two hosts, played. `asked`: every request to them, with all that the browser sent along */
class Github {
    /** For anybody */
    readonly answers = new Map<string, Play>();
    /** Only for a request with one of `tokens`: as GitHub, which answers 404 without and 401 with another */
    readonly secret = new Map<string, Play>();
    readonly tokens = new Set<string>();
    readonly asked: { url: string; method: string; headers: Record<string, string> }[] = [];
    readonly unexpected: string[] = [];

    /** A private repository, which `token` can read */
    servePrivate(entries: readonly RepoEntry[], token = CANARY, push = false) {
        this.tokens.add(token);
        this.secret.set(ABOUT, { body: JSON.stringify(aboutRepo(true, push)) });
        this.secret.set(commitUrl(), { body: COMMIT, contentType: "application/vnd.github.sha; charset=utf-8" });
        this.secret.set(TREE, { body: JSON.stringify(treeOf(entries)) });
        for (const { data, mode } of entries) {
            if (mode === undefined) {
                this.secret.set(blob(data), { body: Buffer.from(bytesOf(data)), contentType: "application/vnd.github.raw+json; charset=utf-8" });
            }
        }
    }

    /** A public one, as in github_repository.spec.ts */
    servePublic(entries: readonly RepoEntry[]) {
        this.answers.set(commitUrl(), { body: COMMIT, contentType: "application/vnd.github.sha; charset=utf-8" });
        this.answers.set(TREE, { body: JSON.stringify(treeOf(entries)) });
        for (const { path, data, mode } of entries) {
            if (mode === undefined) {
                this.answers.set(raw(path), { body: Buffer.from(bytesOf(data)), contentType: "text/plain; charset=utf-8" });
            }
        }
    }

    /** The requests that are no question of the browser's own */
    get gets() {
        return this.asked.filter(({ method }) => method !== "OPTIONS");
    }

    get urls() {
        return this.gets.map(({ url }) => url);
    }

    /** Those that carried a token */
    get withToken() {
        return this.gets.filter(({ headers }) => "authorization" in headers);
    }

    private find(url: string, authorization: string | undefined): Play | undefined {
        const open = this.answers.get(url);
        if (open || !this.secret.has(url)) {
            return open;
        }
        if (authorization === undefined) {
            return { status: 404, body: '{"message":"Not Found"}' };
        }
        return this.tokens.has(authorization.replace(/^Bearer /, "")) ? this.secret.get(url) : { status: 401, body: '{"message":"Bad credentials"}' };
    }

    async handle(route: Route) {
        const request = route.request();
        const url = request.url();
        const headers = await request.allHeaders();
        this.asked.push({ url, method: request.method(), headers });
        if (request.method() === "OPTIONS" && url.startsWith(API + "/")) {
            return route.fulfill({ status: 204, headers: PREFLIGHT });
        }
        const play = request.method() === "GET" ? this.find(url, headers.authorization) : undefined;
        if (!play) {
            this.unexpected.push(`${request.method()} ${url}`);
            return route.abort();
        }
        if (typeof play === "function") {
            return play(route);
        }
        return route.fulfill({ status: play.status ?? 200, body: play.body ?? "", contentType: play.contentType ?? "application/json", headers: { ...CORS, ...play.headers } });
    }
}

const test = base.extend<{ github: Github; said: string[] }>({
    // After `problems`, whose own stand-in for other hosts then never sees these two
    github: [async ({ context, problems }: { context: BrowserContext; problems: Problems }, use: (github: Github) => Promise<void>) => {
        void problems;
        const github = new Github();
        // Cookies that a browser would send along if it were allowed to
        await context.addCookies(["api.github.com", "raw.githubusercontent.com"].map((domain) =>
            ({ name: "user_session", value: "secret", domain, path: "/", secure: true, sameSite: "None" as const })));
        for (const host of [API, RAW]) {
            await context.route(host + "/**", (route) => github.handle(route));
        }
        await use(github);
        expect(github.unexpected, "requests to GitHub that the test did not expect").toEqual([]);
        for (const { url, method, headers } of github.asked) {
            expect(["GET", "OPTIONS"], url).toContain(method);
            // A token goes to api.github.com, and to no other host
            if ("authorization" in headers) {
                expect(url.startsWith(API + "/"), `a token was sent to ${url}`).toBe(true);
                expect(new URL(url).hostname).toBe("api.github.com");
                expect(headers.authorization).toMatch(/^Bearer github_pat_[A-Za-z0-9_]+$/);
            }
            if (!url.startsWith(API + "/")) {
                expect(JSON.stringify(headers), url).not.toContain(START);
            }
            expect(Object.keys(headers).filter((name) => ["cookie", "referer", "proxy-authorization"].includes(name)), url).toEqual([]);
            expect(JSON.stringify(headers), url).not.toContain("secret");
            expect(url, "a token in an address").not.toContain(START);
            expect(new URL(url).search.replace("?recursive=1", ""), url).toBe("");
        }
    }, { auto: true }],
    // Everything that any page writes to its console, of every kind
    said: [async ({ context }: { context: BrowserContext }, use: (said: string[]) => Promise<void>) => {
        const said: string[] = [];
        context.on("console", (message) => said.push(`${message.type()}: ${message.text()} ${message.location().url}`));
        context.on("weberror", (error) => said.push(String(error.error().stack ?? error.error())));
        await use(said);
        expect(said.join("\n"), "the token on the console").not.toContain(START);
    }, { auto: true }]
});

const heading = (page: Page) => dialog(page).locator("h2");
const field = (page: Page) => dialog(page).getByLabel("Repository");
const box = (page: Page) => dialog(page).getByLabel("It is private (needs a token)");
const tokenField = (page: Page) => dialog(page).getByLabel("Token", { exact: true });
const problem = (page: Page) => dialog(page).getByRole("alert");
const today = (page: Page) => page.evaluate(() => new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }));

/** On the picker or with the dialog open: names the repository, as a private one, with `token` if one is given */
async function askPrivate(page: Page, text: string, token: string | null, opened = false) {
    if (!opened) {
        await pickerEntry(page, "GitHub Repository").click();
    }
    await expect(field(page)).toBeVisible();
    await field(page).fill(text);
    await box(page).check();
    if (token !== null) {
        await tokenField(page).fill(token);
    }
    await press(page, "Open");
}

/** On the project that opens: reads the notice, and acknowledges it */
async function acknowledge(page: Page) {
    await expect(page).toHaveURL(/url=browser%3A[0-9a-f-]{36}&title=/);
    await expect(heading(page)).toHaveText("Where the files of this browser project are");
    await press(page, "I understand");
    await expect(dialog(page)).toHaveCount(0);
    await waitForProject(page);
}

/** What the store has about the one project that is there */
const stored = (page: Page) => page.evaluate(async () => {
    const store = await (await navigator.storage.getDirectory()).getDirectoryHandle("zip-projects");
    const read = async (folder: FileSystemDirectoryHandle, name: string) => JSON.parse(await (await (await folder.getFileHandle(name)).getFile()).text());
    for await (const project of (store as any).values()) {
        return { record: await read(project, "project.json"), origin: await read(project, "origin.json") };
    }
    throw new Error("No project");
});

/** The message that says the repository was not opened: its sentence, nothing kept. Leaves the dialog open */
async function notOpened(page: Page, problems: Problems, sentence: string | RegExp, statuses: number[] = []) {
    await expect(heading(page)).toHaveText(`${OWNER}/${REPO} was not opened`);
    await expect(dialog(page)).toContainText(sentence);
    await expect(dialog(page)).toContainText("Nothing of it was kept.");
    expect(await kept(page)).toEqual(NOTHING);
    // The browser itself notes an answer that is an error on the console
    expect(problems.errors.splice(0).map((text) => /status of (\d+)/.exec(text)?.[1] ?? text)).toEqual(statuses.map(String));
}

/**
 * Everything that a page keeps, or shows, in which a token could be: the two
 * storages, every database of the site, every file of the private storage with
 * its name, the caches, the page with what its dialogs hold and what is typed
 * in any field, its address and its history.
 */
const everywhere = (page: Page) => page.evaluate(async () => {
    const found: Record<string, string> = {};
    const text = (value: unknown): string => {
        try {
            return JSON.stringify(value, (_, part: unknown) => part instanceof ArrayBuffer ? new TextDecoder("latin1").decode(part) :
                ArrayBuffer.isView(part) ? new TextDecoder("latin1").decode(part as Uint8Array) : part) ?? String(value);
        } catch {
            return String(value);
        }
    };
    found.localStorage = text({ ...localStorage });
    found.sessionStorage = text({ ...sessionStorage });
    found.cookie = document.cookie;
    found.address = location.href;
    found.history = text(history.state);
    found.name = window.name;
    found.title = document.title;
    const done = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    const databases = await indexedDB.databases();
    found.databases = text(databases);
    for (const { name } of databases) {
        const database = await done(indexedDB.open(name!));
        for (const store of Array.from(database.objectStoreNames)) {
            const from = database.transaction(store).objectStore(store);
            found[`database ${name} ${store}`] = text(await done(from.getAllKeys())) + text(await done(from.getAll()));
        }
        database.close();
    }
    async function look(folder: any, prefix: string) {
        for await (const entry of folder.values()) {
            if (entry.kind === "directory") {
                await look(entry, prefix + entry.name + "/");
            } else {
                found["file " + prefix + entry.name] = new TextDecoder("latin1").decode(await (await entry.getFile()).arrayBuffer());
            }
        }
    }
    await look(await navigator.storage.getDirectory(), "");
    for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        found["cache " + name] = (await cache.keys()).map(({ url }) => url).join("\n");
    }
    // The page, and what is inside its dialogs, which `outerHTML` leaves out
    const pages: string[] = [document.documentElement.outerHTML];
    const fields: string[] = [];
    const walk = (root: Document | ShadowRoot) => {
        for (const element of Array.from(root.querySelectorAll("*"))) {
            if (element.shadowRoot) {
                pages.push(element.shadowRoot.innerHTML);
                walk(element.shadowRoot);
            }
            if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
                fields.push(element.value);
            }
        }
    };
    walk(document);
    found.page = pages.join("\n");
    found.fields = fields.join("\n");
    return found;
});

/** Nowhere in the page, in what it keeps or in what the browser keeps for it is anything of a token */
async function expectNoToken(page: Page, context: BrowserContext, where: string) {
    const found = await everywhere(page);
    expect(Object.keys(found), where).toEqual(expect.arrayContaining(["localStorage", "sessionStorage", "address", "history", "page", "fields", "databases"]));
    for (const [place, text] of Object.entries(found)) {
        for (const part of [CANARY, SECOND, START, CANARY.slice(-24), "Bearer "]) {
            expect(text.includes(part), `${where}: ${part.slice(0, 12)}… in ${place}`).toBe(false);
        }
    }
    expect(JSON.stringify(await context.cookies()), where).not.toContain(START);
    expect(JSON.stringify(await context.storageState()), where).not.toContain(START);
    return found;
}

test("a private repository opens with a token: every request goes to api.github.com, and the token is kept nowhere", async ({ page, context, github, said }) => {
    // Without the browser's dialog for saving, which cannot be automated, the zip is a download
    await page.addInitScript(() => {
        delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
    });
    github.servePrivate(SITE);
    await openPicker(page);
    await pickerEntry(page, "GitHub Repository").click();
    await expect(heading(page)).toHaveText("Open a GitHub repository");
    await expect(dialog(page)).toContainText("A public repository is opened without a token. jZed does not sign in to GitHub: a private repository needs a token that you make there.");
    // Nothing about a token until the box is ticked
    await expect(box(page)).not.toBeChecked();
    await expect(tokenField(page)).toBeHidden();
    await field(page).fill(`${OWNER}/${REPO}`);
    await box(page).check();
    await expect(tokenField(page)).toBeVisible();
    expect(await tokenField(page).evaluate((input: HTMLInputElement) => [input.type, input.autocomplete, input.getAttribute("spellcheck"), input.name, input.form]))
        .toEqual(["text", "off", "false", "", null]);
    for (const text of ["Paste a fine-grained personal access token of GitHub (it begins with github_pat_).", "for this one repository only (\u201cOnly select repositories\u201d)",
        "with the repository permission \u201cContents\u201d", "let it expire in a day to 30 days",
        "jZed keeps the token in the memory of this tab only, and sends it to api.github.com only.", "It is never stored, and it is gone when the tab is closed or loaded again."]) {
        await expect(dialog(page)).toContainText(text);
    }
    // Unticked, the field goes, and what was typed in it with it
    await tokenField(page).fill(CANARY);
    await box(page).uncheck();
    await expect(tokenField(page)).toBeHidden();
    await box(page).check();
    await expect(tokenField(page)).toHaveValue("");
    // Without a token nothing is asked
    await press(page, "Open");
    await expect(problem(page)).toContainText("Paste the token.");
    await expect(tokenField(page)).toBeFocused();
    expect(github.asked).toEqual([]);

    await tokenField(page).fill(CANARY);
    // Before it is taken, too, it is nowhere in the page, and not in the field
    await expectNoToken(page, context, "with a token typed");
    await page.keyboard.press("Enter");
    await acknowledge(page);
    await expect(indicator(page)).toHaveText("Browser project");
    await expect.poll(() => fileList(page)).toEqual(FILES);

    // First the repository itself, then the commit, the list, and each file by the id of its content
    expect(github.urls.slice(0, 3)).toEqual([ABOUT, commitUrl(), TREE]);
    expect(github.urls.slice(3).sort()).toEqual(BLOBS);
    expect(github.gets.map(({ headers }) => headers.authorization)).toEqual(github.gets.map(() => "Bearer " + CANARY));
    expect(github.withToken).toHaveLength(3 + SITE.length);
    expect(github.asked.filter(({ url }) => !url.startsWith(API + "/"))).toEqual([]);
    expect(github.urls.filter((url) => url.startsWith(RAW))).toEqual([]);
    expect(github.gets.slice(3).map(({ headers }) => headers.accept)).toEqual(SITE.map(() => "application/vnd.github.raw+json"));

    // The sign says where it came from, and that this is a private repository
    const origin = `From the private repository github.com/${OWNER}/${REPO}, default branch, commit ${COMMIT.slice(0, 7)}, fetched ${await today(page)}.`;
    await indicator(page).click();
    await expect(dialog(page).locator("#zip-origin")).toHaveText(origin);
    await expect(dialog(page)).toContainText("They came from a private repository. The token that they were fetched with is not kept with them, and a zip or a folder that you make of them holds the files only.");
    await expect(dialog(page).getByRole("button")).toHaveText(["Download as Zip…", "Convert to Local Folder…", "Remove this project…", "Close"]);
    await press(page, "Close");

    // The record: private, whether it could be written to, and nothing else that is new
    const { record, origin: file } = await stored(page);
    expect(record.source).toEqual({ kind: "github", owner: OWNER, repo: REPO, ref: "", commit: COMMIT, fetched: file.fetched, private: true, canPush: false });
    expect(Object.keys(file).sort()).toEqual(["canPush", "commit", "fetched", "files", "host", "leftOut", "owner", "private", "ref", "repo", "version"]);
    expect(file).toMatchObject({ private: true, canPush: false });

    // Nothing of the token is anywhere
    const found = await expectNoToken(page, context, "after the open");
    expect(Object.keys(found).filter((place) => /^file zip-projects\/[^/]+\/(project|origin)\.json$/.test(place))).toHaveLength(2);
    expect(Object.keys(found).some((place) => place.startsWith("database "))).toBe(true);

    // Nor in a zip of the project, which is made without a question about the token
    await edit(page, "/README.md", "changed here\n");
    await runCommand(page, "Project:Download As Zip");
    await expect(heading(page)).toHaveText("The zip is ready");
    const [download] = await Promise.all([page.waitForEvent("download"), press(page, "Download")]);
    await expect(heading(page)).toHaveText("Downloaded");
    const bytes = readFileSync(await download.path());
    expect(bytes.toString("latin1")).not.toContain(START);
    const files = await openZip(new Blob([new Uint8Array(bytes)]));
    expect(files.map(({ path }) => path)).toEqual(FILES.map((path) => path.slice(1)));
    for (const entry of files) {
        expect(new TextDecoder().decode(await entry.read()), entry.path).not.toContain(START);
    }
    await press(page, "Close");

    // The picker says that it is private; opening it again asks GitHub for nothing
    const before = github.asked.length;
    await page.goto("/editor.html");
    await expect(pickerEntry(page, REPO)).toHaveText(`${REPO} (${origin[0]!.toLowerCase()}${origin.slice(1, -1)})`);
    await expectNoToken(page, context, "on the picker");

    // After a reload no token is held
    await page.reload();
    await expect(pickerEntry(page, REPO)).toBeVisible();
    await openProject(page, "scratch:");
    await runCommand(page, FORGET);
    await expect(notices(page)).toContainText("No GitHub token is held in this tab.");
    await runCommand(page, OPEN);
    await box(page).check();
    await expect(tokenField(page)).toBeVisible();
    await expect(dialog(page)).not.toContainText("A token is held in this tab.");
    await press(page, "Cancel");
    expect(github.asked.length).toBe(before);
    expect(said.join("\n")).not.toContain(CANARY);
});

const DOT = "\u2022";
const dots = (count: number) => DOT.repeat(count);

/** What the page says about the field for the token, after `typed` went into it */
const lookAtField = (page: Page, typed: string) => tokenField(page).evaluate((input: HTMLInputElement, typed) => {
    const everywhere = (start: ParentNode): Element[] => [...start.querySelectorAll("*")].flatMap((el) => [el, ...el.shadowRoot ? everywhere(el.shadowRoot) : []]);
    const all = everywhere(document);
    const dialog = (input.getRootNode() as ShadowRoot).querySelector("dialog")!;
    return {
        type: input.type,
        value: input.value,
        // A browser takes a text field that hides its text by style for a password field
        hidesByStyle: getComputedStyle(input).getPropertyValue("-webkit-text-security"),
        // What a browser or a password manager goes by to see a login
        telling: [...input.attributes].filter(({ name, value }) => /pass|token|user|login/i.test(name + " " + value)).map(({ name }) => name),
        name: input.getAttribute("name"),
        inForm: input.form !== null || input.closest("form") !== null,
        forms: all.filter((el) => el.localName === "form").length,
        passwordFields: all.filter((el) => el instanceof HTMLInputElement && el.type === "password").length,
        completion: [...dialog.querySelectorAll("input:not([type=checkbox])")].map((el) => el.getAttribute("autocomplete")),
        hints: ["spellcheck", "autocapitalize", "autocorrect", "data-1p-ignore", "data-lpignore", "data-bwignore", "data-form-type"].map((name) => input.getAttribute(name)),
        // Nothing has what was typed: no text, no attribute, no field
        inText: all.filter((el) => (el.textContent ?? "").includes(typed)).length + ((document.body.innerText + dialog.innerText).includes(typed) ? 1 : 0),
        inAttributes: all.filter((el) => [...el.attributes].some(({ value }) => value.includes(typed))).length,
        inFields: all.filter((el) => "value" in el && String(el.value).includes(typed)).length,
        title: document.title.includes(typed), address: location.href.includes(typed)
    };
}, typed);

/** From now on notes what the field has in it: at every event of typing, before anything else sees the event, and whenever the page is drawn */
const watchField = (page: Page) => tokenField(page).evaluate((input: HTMLInputElement) => {
    const seen = new Set<string>();
    const note = () => {
        seen.add(input.value);
    };
    for (const type of ["keydown", "keypress", "beforeinput", "input", "keyup", "paste", "select"]) {
        window.addEventListener(type, note, true);
    }
    const drawn = () => {
        note();
        requestAnimationFrame(drawn);
    };
    drawn();
    (window as unknown as { fieldHad: Set<string> }).fieldHad = seen;
});
/** All that was noted and is not dots only */
const otherThanDots = (page: Page) => page.evaluate((dot) =>
    [...(window as unknown as { fieldHad: Set<string> }).fieldHad].filter((value) => value.replaceAll(dot, "") !== ""), DOT);

const copied = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
const putOnClipboard = (page: Page, text: string) => page.evaluate((text) => navigator.clipboard.writeText(text), text);

/** Opens the repository with what is in the field: GitHub, as played, gets exactly the made-up token */
async function opensWithCanary(page: Page, github: Github) {
    await page.keyboard.press("Enter");
    await acknowledge(page);
    expect(github.gets.map(({ headers }) => headers.authorization)).toEqual(Array.from({ length: 3 + SITE.length }, () => "Bearer " + CANARY));
}

/** On the picker: the dialog with the field for the token, and the keyboard in it */
async function openField(page: Page) {
    await pickerEntry(page, "GitHub Repository").click();
    await field(page).fill(`${OWNER}/${REPO}`);
    await box(page).check();
    await tokenField(page).focus();
}

test("the field for the token has a dot for each character that is typed or pasted, and what was typed is nowhere in the page", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const expected = {
        type: "text", value: dots(CANARY.length), hidesByStyle: "none", telling: [], name: null, inForm: false, forms: 0, passwordFields: 0,
        hints: ["false", "off", "off", "", "true", "", "other"],
        inText: 0, inAttributes: 0, inFields: 0, title: false, address: false
    };
    // In the dialog that opens a repository: the field for its name is beside it
    await openPicker(page);
    await openField(page);
    await watchField(page);
    await page.keyboard.type(CANARY);
    expect(await lookAtField(page, CANARY)).toEqual({ ...expected, completion: ["off", "off"] });
    expect(await lookAtField(page, START)).toEqual({ ...expected, completion: ["off", "off"] });
    // Not for a moment either
    expect(await otherThanDots(page)).toEqual([]);
    // The field for the repository is not to be completed either, and is an ordinary text field
    expect(await field(page).evaluate((input: HTMLInputElement) => [input.type, input.autocomplete, input.name, input.form])).toEqual(["text", "off", "", null]);
    await press(page, "Cancel");
    await expect(dialog(page)).toHaveCount(0);

    // And in the dialog of GitHub:Set Token
    await openProject(page, "scratch:");
    await putOnClipboard(page, CANARY + "\n");
    await runCommand(page, SET);
    await expect(tokenField(page)).toBeFocused();
    await watchField(page);
    await page.keyboard.press("ControlOrMeta+v");
    // The line break at the end is no character of it, as in any field of one line
    await expect(tokenField(page)).toHaveValue(dots(CANARY.length));
    expect(await lookAtField(page, CANARY)).toEqual({ ...expected, completion: ["off"] });
    expect(await lookAtField(page, START)).toEqual({ ...expected, completion: ["off"] });
    expect(await otherThanDots(page)).toEqual([]);
    await expectNoToken(page, context, "with a token pasted");

    // For a screen reader it is a field for text with a name and a description, and has dots in it
    await expect(dialog(page).getByRole("textbox", { name: "Token", exact: true })).toBeFocused();
    await expect(tokenField(page)).toHaveAccessibleDescription(/^Paste a fine-grained personal access token of GitHub/);
    expect(await dialog(page).ariaSnapshot()).not.toContain(START);
    // The dialog takes what was pasted
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toHaveCount(0);
    await expect(notices(page)).toContainText("A GitHub token is held in this tab");
    await putOnClipboard(page, "");
});

test("what is typed for the token can be corrected, by the keyboard and by a paste, and what is sent is what was meant", async ({ page, context, github }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    github.servePrivate(SITE);
    await openPicker(page);
    await openField(page);
    await watchField(page);
    const has = (count: number) => expect(tokenField(page)).toHaveValue(dots(count));
    // All of it at once, and a word
    await page.keyboard.type("wrong");
    await has(5);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Delete");
    await has(0);
    // What was taken away does not come back: the field remembers no steps
    await page.keyboard.press("ControlOrMeta+z");
    await has(0);
    await page.keyboard.press("Enter");
    await expect(problem(page)).toContainText("Paste the token.");

    // As many characters as were selected: the caret is after them, and nothing is selected any more
    await page.keyboard.type("ab");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.type("cd");
    await has(3);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await has(0);

    // One character too many at each end, one in the middle, and one that is missing
    const at = 30;
    await page.keyboard.type("x" + CANARY.slice(0, at) + "y" + CANARY.slice(at, -2) + "z");
    await has(CANARY.length + 1);
    await page.keyboard.press("Backspace");
    await page.keyboard.type(CANARY.slice(-2));
    await page.keyboard.press("Home");
    await page.keyboard.press("Delete");
    for (let step = 0; step < at; step++) {
        await page.keyboard.press("ArrowRight");
    }
    await page.keyboard.press("Delete");
    await has(CANARY.length);
    await page.keyboard.press("Backspace");
    await page.keyboard.type(CANARY[at - 1]!);
    await has(CANARY.length);

    // A paste takes the place of what is selected, and the caret is after it
    await putOnClipboard(page, CANARY.slice(3, 8));
    await page.keyboard.press("Home");
    for (let step = 0; step < 4; step++) {
        await page.keyboard.press("ArrowRight");
    }
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("ArrowLeft");
    for (let step = 0; step < 3; step++) {
        await page.keyboard.press("Shift+ArrowRight");
    }
    await has(CANARY.length - 2);
    await page.keyboard.press("ControlOrMeta+v");
    await has(CANARY.length);
    expect(await tokenField(page).evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd])).toEqual([8, 8]);
    expect(await otherThanDots(page)).toEqual([]);
    await opensWithCanary(page, github);
});

test("nothing of a typed token can be copied, cut or dragged out of its field, and text can be dropped into it", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openPicker(page);
    await openField(page);
    await putOnClipboard(page, "from before");
    await page.keyboard.type(CANARY);
    // That the browser was asked: nothing in the page has taken the keys
    await page.evaluate(() => {
        const asked: string[] = [];
        for (const type of ["copy", "cut", "dragstart"]) {
            window.addEventListener(type, () => asked.push(type), true);
        }
        (window as unknown as { asked: string[] }).asked = asked;
    });
    for (const key of ["ControlOrMeta+c", "ControlOrMeta+x"]) {
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.press(key);
        expect(await copied(page), key).toBe("from before");
        await expect(tokenField(page)).toHaveValue(dots(CANARY.length));
    }
    await page.keyboard.press("ControlOrMeta+a");
    await tokenField(page).dragTo(field(page), { sourcePosition: { x: 20, y: 12 } });
    await expect(field(page)).toHaveValue(`${OWNER}/${REPO}`);
    await expect(tokenField(page)).toHaveValue(dots(CANARY.length));
    expect(await page.evaluate(() => (window as unknown as { asked: string[] }).asked)).toEqual(["copy", "cut", "dragstart"]);

    // Dropped text becomes dots as well
    await tokenField(page).fill("");
    await watchField(page);
    await field(page).selectText();
    await field(page).dragTo(tokenField(page), { sourcePosition: { x: 20, y: 12 } });
    await expect(tokenField(page)).toHaveValue(dots(`${OWNER}/${REPO}`.length));
    expect(await otherThanDots(page)).toEqual([]);
});

test("what an input method composes in the field for the token is dots before the page is drawn, and is sent as it was meant", async ({ page, context, github }) => {
    github.servePrivate(SITE);
    await openPicker(page);
    await openField(page);
    await page.keyboard.type(CANARY.slice(0, 20) + CANARY.slice(24));
    await page.keyboard.press("Home");
    for (let step = 0; step < 20; step++) {
        await page.keyboard.press("ArrowRight");
    }
    // Such text cannot be stopped: it is taken out again in the event that tells of it. Here it is looked for after that event
    await tokenField(page).evaluate((input: HTMLInputElement) => {
        const seen = new Set<string>();
        const note = () => {
            seen.add(input.value);
        };
        window.addEventListener("input", note);
        const drawn = () => {
            note();
            requestAnimationFrame(drawn);
        };
        drawn();
        (window as unknown as { fieldHad: Set<string> }).fieldHad = seen;
    });
    const keyboard = await context.newCDPSession(page);
    const part = CANARY.slice(20, 24);
    // As an input method that sends all of its text again with each letter
    for (let length = 1; length <= part.length; length++) {
        await keyboard.send("Input.imeSetComposition", { text: part.slice(0, length), selectionStart: length, selectionEnd: length });
        await expect(tokenField(page)).toHaveValue(dots(CANARY.length - 4 + length));
    }
    await keyboard.send("Input.insertText", { text: part });
    await expect(tokenField(page)).toHaveValue(dots(CANARY.length));
    expect(await otherThanDots(page)).toEqual([]);
    await opensWithCanary(page, github);
});

test("a token that was typed and not taken is gone with its dots", async ({ page, github }) => {
    await openPicker(page);
    await openField(page);
    const nothingIn = async () => {
        await expect(tokenField(page)).toHaveValue("");
        await tokenField(page).focus();
        await page.keyboard.press("Enter");
        await expect(problem(page)).toContainText("Paste the token.");
    };
    // The box unticked
    await page.keyboard.type(CANARY);
    await box(page).uncheck();
    await box(page).check();
    await nothingIn();
    // Refused: nothing of it is left to be sent with the next one
    await page.keyboard.type(CANARY.slice(0, 25));
    await page.keyboard.press("Enter");
    await expect(problem(page)).toContainText("This is not a whole fine-grained token");
    await expect(tokenField(page)).toBeFocused();
    await nothingIn();
    // The dialog cancelled, with the key that does so
    await page.keyboard.type(CANARY);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await openField(page);
    await nothingIn();
    expect(github.asked).toEqual([]);
});

test("a public repository that is opened while a token is held is asked for without the token", async ({ page, context, github }) => {
    github.servePublic(SITE);
    await openProject(page, "scratch:");
    await runCommand(page, SET);
    await expect(heading(page)).toHaveText("Set the GitHub token");
    await tokenField(page).fill(CANARY);
    await press(page, "Set token");
    await expect(dialog(page)).toHaveCount(0);
    await expect(notices(page)).toContainText("A GitHub token is held in this tab, until the tab is closed or loaded again.");
    // Setting it asks GitHub for nothing
    expect(github.asked).toEqual([]);

    await runCommand(page, OPEN);
    // The box is not ticked for the user: the token is used only where they say so
    await expect(box(page)).not.toBeChecked();
    await field(page).fill(`${OWNER}/${REPO}`);
    await press(page, "Open");
    await expect(heading(page)).toHaveText(REPO);
    await expect(dialog(page)).toContainText("The repository is fetched.");
    await press(page, "Not now");
    await expect(dialog(page)).toHaveCount(0);

    // Exactly the requests of a public open: none with a token, and the files from the other host
    expect(github.urls.slice(0, 2)).toEqual([commitUrl(), TREE]);
    expect(github.urls.slice(2).sort()).toEqual(SITE.map(({ path }) => raw(path)).sort());
    expect(github.withToken).toEqual([]);
    expect(github.asked.filter(({ method }) => method === "OPTIONS")).toEqual([]);
    for (const { headers } of github.asked) {
        expect(Object.keys(headers).filter((name) => /authorization/.test(name))).toEqual([]);
    }
    const { record, origin } = await stored(page);
    expect(Object.keys(record.source).sort()).toEqual(["commit", "fetched", "kind", "owner", "ref", "repo"]);
    expect(origin).not.toHaveProperty("private");
    await expectNoToken(page, context, "after a public open with a token held");

    // The token is still held: the dialog says so in place of asking again, and can forget it
    await runCommand(page, OPEN);
    await box(page).check();
    await expect(dialog(page)).toContainText("A token is held in this tab. It is sent to api.github.com to open this repository.");
    await expect(tokenField(page)).toHaveCount(0);
    await press(page, "Forget token");
    await expect(tokenField(page)).toBeFocused();
    await expect(dialog(page)).not.toContainText("A token is held in this tab.");
    await press(page, "Cancel");
    await runCommand(page, FORGET);
    await expect(notices(page)).toContainText("No GitHub token is held in this tab.");
});

test("a private repository asked for without the token is not found, and the message says that it needs one", async ({ page, github, problems }) => {
    github.servePrivate(SITE);
    await openPicker(page);
    await pickerEntry(page, "GitHub Repository").click();
    await field(page).fill(`${OWNER}/${REPO}`);
    await press(page, "Open");
    await notOpened(page, problems, "GitHub has no public repository with this name. It may be private, or the name may be spelled another way. " +
        "To open a private repository, tick \u201cIt is private (needs a token)\u201d and give a token. Nothing of it was kept.", [404]);
    expect(github.urls).toEqual([commitUrl()]);
    expect(github.withToken).toEqual([]);
    // "Change the address" leads back; with the box ticked and a token it opens
    await press(page, "Change the address");
    await expect(field(page)).toHaveValue(`${OWNER}/${REPO}`);
    await askPrivate(page, `${OWNER}/${REPO}`, CANARY, true);
    await acknowledge(page);
    await expect.poll(() => fileList(page)).toEqual(FILES);

    // Opening the project loaded the page: the token went with the page that had it
    await runCommand(page, FORGET);
    await expect(notices(page)).toContainText("No GitHub token is held in this tab.");

    // With a token held and the box not ticked, the message says that the token was not used
    await runCommand(page, SET);
    await tokenField(page).fill(CANARY);
    await press(page, "Set token");
    await expect(dialog(page)).toHaveCount(0);
    await runCommand(page, OPEN);
    await field(page).fill(`${OWNER}/${REPO}`);
    const before = github.withToken.length;
    await press(page, "Open");
    await expect(heading(page)).toHaveText(`${OWNER}/${REPO} was not opened`);
    await expect(dialog(page)).toContainText("A token is held in this tab, but it was not used. To open a private repository, tick \u201cIt is private (needs a token)\u201d and give a token.");
    expect(problems.errors.splice(0)).toHaveLength(1);
    expect(github.withToken.length).toBe(before);
    await press(page, "Close");
});

test("a classic token, and every kind but a fine-grained one, is refused before anything is asked", async ({ page, context, github }) => {
    github.servePrivate(SITE);
    await openPicker(page);
    await pickerEntry(page, "GitHub Repository").click();
    await field(page).fill(`${OWNER}/${REPO}`);
    await box(page).check();
    for (const [typed, sentence] of [
        [otherToken("p"), "This is a classic token. A classic token reaches every repository that you can reach, so jZed does not take it. At GitHub, make a fine-grained token for the one repository only, " +
            "with the repository permission \u201cContents\u201d. The field has been emptied."],
        [otherToken("o"), "This is not a personal access token: GitHub gives tokens of this kind to apps."],
        [otherToken("s"), "This is not a personal access token"],
        [otherToken("u"), "This is not a personal access token"],
        [otherToken("r"), "This is not a personal access token"],
        ["0123456789abcdef0123456789abcdef01234567", "This is a classic token."],
        [CANARY.slice(0, 25), "This is not a whole fine-grained token"],
        ["hunter2", "This is not a fine-grained token of GitHub: those begin with github_pat_."]
    ] as const) {
        await tokenField(page).fill(typed);
        await press(page, "Open");
        await expect(problem(page)).toContainText(sentence);
        // What was typed is not repeated, and not left in the field
        await expect(problem(page)).not.toContainText(typed);
        await expect(tokenField(page)).toHaveValue("");
        await expect(tokenField(page)).toBeFocused();
        await expect(heading(page)).toHaveText("Open a GitHub repository");
    }
    // A token where the repository belongs would end up in the project's record: it is removed from the field
    await field(page).fill(`${OWNER}/${REPO}@${CANARY}`);
    await press(page, "Open");
    await expect(problem(page)).toContainText("This looks like a token, not a repository. It has been removed from this field");
    await expect(field(page)).toHaveValue("");
    await expectNoToken(page, context, "after a token in the wrong field");
    await press(page, "Cancel");
    await expect(dialog(page)).toHaveCount(0);

    // The same with the command, and no token is held after all that
    await openProject(page, "scratch:");
    await runCommand(page, SET);
    await tokenField(page).fill(otherToken("p"));
    await page.keyboard.press("Enter");
    await expect(problem(page)).toContainText("This is a classic token.");
    await expect(tokenField(page)).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await runCommand(page, FORGET);
    await expect(notices(page)).toContainText("No GitHub token is held in this tab.");
    expect(github.asked).toEqual([]);
    expect(await kept(page)).toEqual(NOTHING);
});

test("a token that GitHub does not take is forgotten, the message says so, and a new one opens the repository", async ({ page, context, github, problems }) => {
    // GitHub knows the second token only
    github.servePrivate(SITE, SECOND);
    await openPicker(page);
    await askPrivate(page, `${OWNER}/${REPO}`, CANARY);
    await notOpened(page, problems, "GitHub did not take the token: it is wrong, it has expired, or it was revoked. jZed has forgotten it. Nothing of it was kept.", [401]);
    expect(github.urls).toEqual([ABOUT]);
    await expect(dialog(page).getByRole("button")).toHaveText(["Give a new token", "Close"]);
    await expectNoToken(page, context, "after GitHub refused the token");

    // The token is gone: the dialog asks again, with the repository as it was typed and the box ticked
    await press(page, "Give a new token");
    await expect(field(page)).toHaveValue(`${OWNER}/${REPO}`);
    await expect(box(page)).toBeChecked();
    await expect(dialog(page)).not.toContainText("A token is held in this tab.");
    await expect(tokenField(page)).toBeFocused();
    await expect(tokenField(page)).toHaveValue("");
    await tokenField(page).fill(SECOND);
    await press(page, "Open");
    await acknowledge(page);
    await expect.poll(() => fileList(page)).toEqual(FILES);
    expect(github.gets.map(({ headers }) => headers.authorization)).toEqual(["Bearer " + CANARY, ...Array.from({ length: 3 + SITE.length }, () => "Bearer " + SECOND)]);
    await expectNoToken(page, context, "after the second token");
});

test("a token that is refused half way leaves no project, and is forgotten", async ({ page, github, problems }) => {
    github.servePrivate(SITE);
    github.secret.set(blob("console.log('hello');\n"), { status: 401, body: '{"message":"Bad credentials"}' });
    await openPicker(page);
    await askPrivate(page, `${OWNER}/${REPO}`, CANARY);
    await notOpened(page, problems, "GitHub did not take the token", [401]);
    await press(page, "Close");
    await expect(dialog(page)).toHaveCount(0);
    await page.reload();
    await expect(pickerEntry(page, "GitHub Repository")).toBeVisible();
    await expect(pickerEntry(page, REPO)).toHaveCount(0);
    expect(await kept(page)).toEqual(NOTHING);
});

test("what GitHub refuses to a token is said in sentences: not for this repository, no permission, single sign-on, the limit", async ({ page, github, problems }) => {
    github.servePrivate(SITE);
    await openPicker(page);
    const again = async () => {
        await press(page, "Change the address");
        await expect(box(page)).toBeChecked();
        // The token is still held: nothing is typed again
        await expect(dialog(page)).toContainText("A token is held in this tab.");
        await press(page, "Open");
    };
    github.secret.set(ABOUT, { status: 404, body: '{"message":"Not Found"}' });
    await askPrivate(page, `${OWNER}/${REPO}`, CANARY);
    await notOpened(page, problems, "GitHub does not show this repository to the token. The token may not be for this repository, it may lack the repository permission \u201cContents: Read-only\u201d, " +
        "an organisation that owns the repository may not have approved it yet, or the name may be spelled another way.", [404]);

    github.secret.set(ABOUT, { status: 403, body: '{"message":"Resource not accessible by personal access token"}' });
    await again();
    await notOpened(page, problems, "GitHub does not show this repository to the token.", [403]);

    // The repository is shown, its files are not: the token has no permission for the contents
    github.secret.set(ABOUT, { body: JSON.stringify(aboutRepo()) });
    github.secret.set(commitUrl(), { status: 403, body: '{"message":"Resource not accessible by personal access token"}' });
    await again();
    await notOpened(page, problems, "GitHub does not show the files of this repository to the token. To read them, the token needs the repository permission \u201cContents: Read-only\u201d.", [403]);

    github.secret.set(ABOUT, { status: 403, body: '{"message":"Resource protected by organization SAML enforcement."}', headers: { "x-github-sso": "required; url=https://github.com/orgs/example-owner/sso" } });
    await again();
    await notOpened(page, problems, "The organisation that owns this repository wants the token to be authorised for single sign-on. That is done at GitHub, where the token is listed " +
        "(Settings, Developer settings, Personal access tokens).", [403]);

    github.secret.set(ABOUT, { status: 403, body: '{"message":"API rate limit exceeded"}', headers: { "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "0" } });
    await again();
    await notOpened(page, problems, "GitHub's limit on requests has been reached. With a token it is 5,000 requests an hour, counted for the account that the token belongs to, " +
        "and every file is one request. Try again later.", [403]);

    // And then it opens, with the token that was held all along
    github.servePrivate(SITE);
    await again();
    await acknowledge(page);
    await expect.poll(() => fileList(page)).toEqual(FILES);
    expect(github.urls.filter((url) => url.startsWith(RAW))).toEqual([]);
});

test("GitHub:Set Token and GitHub:Forget Token from the command box, and only the user can run them", async ({ page, context, github }) => {
    await openProject(page, "scratch:");
    expect(await page.evaluate((names) => names.map((name) => {
        const command = window.zed!.getService("command").lookup(name);
        return [command.userOnly, command.readOnly];
    }), [SET, FORGET])).toEqual([[true, true], [true, true]]);

    await runCommand(page, FORGET);
    await expect(notices(page)).toContainText("No GitHub token is held in this tab.");
    await runCommand(page, SET);
    await expect(heading(page)).toHaveText("Set the GitHub token");
    await expect(tokenField(page)).toBeFocused();
    expect(await tokenField(page).evaluate((input: HTMLInputElement) => [input.type, input.autocomplete])).toEqual(["text", "off"]);
    await expect(dialog(page)).toContainText("jZed keeps the token in the memory of this tab only, and sends it to api.github.com only.");
    await expect(dialog(page)).toContainText("Nothing is sent until then.");
    await expect(dialog(page)).not.toContainText("A token is held in this tab.");
    // Cancel holds nothing
    await tokenField(page).fill(CANARY);
    await press(page, "Cancel");
    await expect(dialog(page)).toHaveCount(0);
    // The notice from before says the same: without it, the next one is the answer to this command
    await notices(page).getByRole("button", { name: "Dismiss" }).click();
    await expect(notices(page)).not.toContainText("No GitHub token is held in this tab.");
    await runCommand(page, FORGET);
    await expect(notices(page)).toContainText("No GitHub token is held in this tab.");

    await runCommand(page, SET);
    await tokenField(page).fill(CANARY);
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toHaveCount(0);
    await expect(notices(page)).toContainText("A GitHub token is held in this tab, until the tab is closed or loaded again.");
    await expectNoToken(page, context, "with a token held");

    // Set again: it says that one is held, and the new one takes its place
    github.servePrivate(SITE, SECOND);
    await runCommand(page, SET);
    await expect(dialog(page)).toContainText("A token is held in this tab. The new one takes its place.");
    await tokenField(page).fill(SECOND);
    await press(page, "Set token");
    await expect(dialog(page)).toHaveCount(0);
    await runCommand(page, OPEN);
    await field(page).fill(`${OWNER}/${REPO}`);
    await box(page).check();
    await expect(dialog(page)).toContainText("A token is held in this tab.");
    await press(page, "Open");
    await expect(heading(page)).toHaveText(REPO);
    await press(page, "Not now");
    expect(github.gets.map(({ headers }) => headers.authorization)).toEqual(Array.from({ length: 3 + SITE.length }, () => "Bearer " + SECOND));

    await runCommand(page, FORGET);
    await expect(notices(page)).toContainText("The GitHub token is forgotten. At GitHub it stays valid until it expires or you revoke it there " +
        "(Settings, Developer settings, Personal access tokens, Fine-grained tokens).");
    await runCommand(page, FORGET);
    await expect(notices(page)).toContainText("No GitHub token is held in this tab.");
    // And the dialog asks for one again
    await runCommand(page, OPEN);
    await box(page).check();
    await expect(tokenField(page)).toBeVisible();
    await press(page, "Cancel");
    await expectNoToken(page, context, "after the token was forgotten");
});

test("GitHub:Set Token is not lost when GitHub:Forget Token has not ended yet", async ({ page }) => {
    await openProject(page, "scratch:");
    // What both commands need does not arrive until the test lets it
    let release = () => {};
    const waiting = new Promise<void>((resolve) => (release = resolve));
    let asked = 0;
    await page.route(/\/github_token_dialog\b/, async (route) => {
        asked++;
        await waiting;
        await route.continue();
    });
    await page.evaluate(() => {
        const ran: string[] = (window as any).ranCommands = [];
        window.zed!.getService("eventbus").on("executedcommand", (name: string) => ran.push(name));
    });
    const ran = () => page.evaluate(() => (window as any).ranCommands as string[]);
    await runCommand(page, FORGET);
    await expect.poll(() => asked).toBeGreaterThan(0);
    await runCommand(page, SET);
    await expect.poll(ran).toEqual([FORGET, SET]);
    await expect(dialog(page)).toHaveCount(0);
    release();
    await expect(heading(page)).toHaveText("Set the GitHub token");
    await expect(tokenField(page)).toBeFocused();
    await expect(notices(page)).toContainText("No GitHub token is held in this tab.");
    await press(page, "Cancel");
    await expect(dialog(page)).toHaveCount(0);
});

test("the token is held by the tab that got it, and by no other", async ({ page, context, github }) => {
    github.servePrivate(SITE);
    await openProject(page, "scratch:");
    await runCommand(page, SET);
    await tokenField(page).fill(CANARY);
    await press(page, "Set token");
    await expect(dialog(page)).toHaveCount(0);
    const other = await context.newPage();
    await openProject(other, "scratch:");
    await runCommand(other, FORGET);
    await expect(notices(other)).toContainText("No GitHub token is held in this tab.");
    await other.close();
    // The first still has it
    await runCommand(page, FORGET);
    await expect(notices(page)).toContainText("The GitHub token is forgotten.");
    expect(github.asked).toEqual([]);
});

test("Cancel while a private repository is fetched leaves no project, and the token stays held", async ({ page, github }) => {
    github.servePrivate(SITE);
    // One file does not arrive until the test lets it
    let release = () => {};
    const waiting = new Promise<void>((resolve) => (release = resolve));
    let held = 0;
    github.secret.set(blob("console.log('hello');\n"), async (route) => {
        held++;
        await waiting;
        // The page has stopped the request by then
        await route.fulfill({ body: "console.log('hello');\n", headers: CORS }).catch(() => {});
    });
    await openPicker(page);
    await askPrivate(page, `${OWNER}/${REPO}`, CANARY);
    await expect(heading(page)).toHaveText(`Opening ${OWNER}/${REPO}`);
    await expect.poll(() => held).toBe(1);
    await press(page, "Cancel");
    await expect(dialog(page)).toHaveCount(0);
    release();
    expect(await kept(page)).toEqual(NOTHING);
    await pickerEntry(page, "GitHub Repository").click();
    await box(page).check();
    await expect(dialog(page)).toContainText("A token is held in this tab.");
    await press(page, "Cancel");
});
