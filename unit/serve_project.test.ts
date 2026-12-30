/** The editor's side of the static server: which files it gives out, and that it leaves no trace of it */
import { afterEach, describe, expect, it, test, vi } from "vitest";
import { LocalFs } from "../app/js/fs/local.ts";
import { contentTypeOf } from "../app/js/serve/content_types.ts";
import { listingPage, ProjectServer, type OpenDocument, type ServedProject } from "../app/js/serve/project_server.ts";
import { isServable, servedOriginFor } from "../app/js/serve/target.ts";
import { addressOf, fileRefusal, readRequestPath } from "../app/js/serve/request_path.ts";
import { serveOverPort } from "../app/js/serve/serve_port.ts";
import { FakeDirectory } from "./fake_fs";

/** Addresses that must never give a file, with the encoding as a hostile page would send it */
const HOSTILE = [
    // Out of the project, or not a path
    "", "a", "a/b", "https://evil.example/", "//evil.example/a", "/..", "/../a", "/a/../../b", "/a/..", "/.", "/./a", "/a/./b", "//", "//a", "/a//b", "/a//",
    "/%2e%2e/a", "/%2E%2E/a", "/.%2e/a", "/a/%2e%2e/%2e%2e/b", "/%2e", "/%2e/a", "/%2e%2e%2fa", "/..%2fa", "/a%2fb", "/a%2F..%2Fb", "/%2fetc%2fpasswd", "/a%2f",
    // Backslashes, NUL and other characters that no name has
    "/..\\a", "/a\\b", "/a%5cb", "/..%5c..%5ca", "/%5c%5cserver%5cshare", "/a%00", "/a%00.html", "/index.html%00.js", "/a%0ab", "/a%0d", "/%7f", "/a%09",
    // Badly encoded
    "/%", "/%zz", "/a%2", "/%c0%ae%c0%ae/a", "/%ff", "/%ed%a0%80",
    // The editor's own state, version control, credentials
    "/.zedstate", "/%2ezedstate", "/.%7aedstate", "/.ZedState", "/.zedstate/", "/.zedstate.", "/.zedstate%20", "/.zedstate::$DATA", "/sub/.zedstate",
    "/.git", "/.git/", "/.git/config", "/.GIT/config", "/.git./config", "/.git%20/config", "/.git%20./config", "/.g%69t/config", "/a/.git/HEAD", "/.gitignore",
    "/.git::$INDEX_ALLOCATION/config", "/GIT~1/config", "/git~1/config", "/git~2/config", "/%E2%80%8C.git/config", "/.g%E2%80%8Cit/config", "/%EF%BC%8Egit/config",
    "/.env", "/.env.local", "/.ssh/id_rsa", "/.aws/credentials", "/.hidden/a.html", "/.htaccess", "/.DS_Store", "/...", "/....", "/%20", "/%20.", "/.%20",
    "/ENV~1", "/ZEDSTA~1", "/zedsta~1", "/SSH~1/id_rsa", "/HTACCE~1", "/ZEDCON~1.JSO", "/zedcon~1.jso", "/a/ENV~1.LOC",
    "/.well-known/.secret", "/.Well-Known/x", "/.well-known./x", "/.well-known/../.env",
    // The project's settings
    "/zedconfig.json", "/ZedConfig.json", "/ZEDCONFIG.JSON", "/zedconfig.json/", "/zedconfig.json.", "/zedconfig.json%20", "/zedconfig%2ejson", "/zedconfig.json::$DATA",
    "/%7Aedconfig.json", "/zedconfig.json:x", "/%EF%BD%9Aedconfig.json",
    // The server's own folder
    "/__jzed__", "/__jzed__/", "/__jzed__/control.html", "/__JZED__/worker.js", "/%5F_jzed__/worker.js", "/__jzed__./worker.js",
    // Very long
    "/" + "a".repeat(4096), "/" + "a/".repeat(3000), "/" + "%61".repeat(1400)
];

const ORDINARY: [string, string, boolean][] = [
    ["/", "/", true], ["/a", "/a", false], ["/index.html", "/index.html", false], ["/css/site.css", "/css/site.css", false], ["/docs/", "/docs", true],
    ["/a%20b/%C3%BC.txt", "/a b/ü.txt", false], ["/50%25.txt", "/50%.txt", false],
    // Decoded once: this is a file with a percent sign in its name
    ["/%252e%252e/a", "/%2e%2e/a", false], ["/a%252fb", "/a%2fb", false],
    ["/.well-known/security.txt", "/.well-known/security.txt", false], ["/sub/zedconfig.json", "/sub/zedconfig.json", false],
    ["/a..b", "/a..b", false], ["/a.git/x", "/a.git/x", false], ["/git/config", "/git/config", false], ["/sub/__jzed__/x", "/sub/__jzed__/x", false],
    ["/backup~/a", "/backup~/a", false], ["/version~12345678", "/version~12345678", false], ["/a%3Fb%23c", "/a?b#c", false], ["/" + "a".repeat(4095), "/" + "a".repeat(4095), false],
    ["/secrets.json", "/secrets.json", false], ["/__proto__", "/__proto__", false], ["/constructor/toString", "/constructor/toString", false]
];

describe("paths", () => {
    it("that are hostile or internal are refused", () => {
        for (const address of HOSTILE) {
            expect(readRequestPath(address), address.slice(0, 60)).toEqual({ refused: expect.any(String) });
        }
    });

    it("of ordinary files are decoded once, segment by segment", () => {
        for (const [address, path, folder] of ORDINARY) {
            expect(readRequestPath(address), address.slice(0, 60)).toEqual({ path, folder });
            if (!folder) {
                expect(readRequestPath(addressOf(path)), address.slice(0, 60)).toEqual({ path, folder });
                expect(fileRefusal(path)).toBeNull();
            }
        }
        expect(addressOf("/a\ud800.txt")).toBe("/a%EF%BF%BD.txt");
    });
});

test("content types", () => {
    const types = {
        "/a.html": "text/html; charset=utf-8", "/a.HTM": "text/html; charset=utf-8", "/a.css": "text/css; charset=utf-8", "/a.js": "text/javascript; charset=utf-8",
        "/a.mjs": "text/javascript; charset=utf-8", "/a.json": "application/json; charset=utf-8", "/a.svg": "image/svg+xml; charset=utf-8",
        "/a.xml": "application/xml; charset=utf-8", "/a.md": "text/markdown; charset=utf-8", "/a.wasm": "application/wasm", "/a.webp": "image/webp",
        "/a.avif": "image/avif", "/a.woff2": "font/woff2", "/a.mp4": "video/mp4", "/a.webm": "video/webm", "/a.mp3": "audio/mpeg", "/a.png": "image/png",
        "/a.webmanifest": "application/manifest+json; charset=utf-8", "/a.xhtml": "application/xhtml+xml; charset=utf-8",
        "/a.min.js": "text/javascript; charset=utf-8", "/a.js/b": "application/octet-stream", "/LICENSE": "application/octet-stream",
        "/a.unknown": "application/octet-stream", "/a.constructor": "application/octet-stream", "/a.docx": "application/octet-stream"
    };
    for (const [path, type] of Object.entries(types)) {
        expect(contentTypeOf(path), path).toBe(type);
    }
    // The text of an open document is text, whatever it is called
    expect(contentTypeOf("/LICENSE", true)).toBe("text/plain; charset=utf-8");
    expect(contentTypeOf("/a.html", true)).toBe("text/html; charset=utf-8");
});

test("only folders on this device and the scratch project can be served", () => {
    expect(["scratch:", "local:3b0a-4c"].map(isServable)).toEqual([true, true]);
    for (const url of ["config:", "config:user", "manual:", "", "gh:a/b", "local:", "local:../x", "https://example.com/", "scratch:x"]) {
        expect(isServable(url), url).toBe(false);
    }
});

describe("the address of a project", () => {
    const stored = new Map<string, string>();
    const at = (origin: string) => {
        vi.stubGlobal("location", { origin });
        vi.stubGlobal("localStorage", {
            getItem: (key: string) => stored.get(key) ?? null,
            setItem: (key: string, value: string) => stored.set(key, value)
        });
    };
    afterEach(() => {
        vi.unstubAllGlobals();
        stored.clear();
    });

    it("is random, stays the same, and is another one for each project", () => {
        at("https://jzed.dev");
        const first = servedOriginFor("local:a")!;
        expect(first).toMatch(/^https:\/\/[a-z2-7]{26}-static\.jzed\.net$/);
        expect(servedOriginFor("local:a")).toBe(first);
        expect(servedOriginFor("scratch:")).not.toBe(first);
        expect([...stored.keys()]).toEqual(["zedServeLabel:local:a", "zedServeLabel:scratch:"]);
    });

    it("is never made of a stored text that is not a label", () => {
        at("https://jzed.dev");
        for (const bad of ["", "x", "evil.example/", "a".repeat(27), "A".repeat(26), "evil.example/#aaaaaaaaaaaaa"]) {
            stored.set("zedServeLabel:scratch:", bad);
            expect(servedOriginFor("scratch:"), bad).toMatch(/^https:\/\/[a-z2-7]{26}-static\.jzed\.net$/);
        }
    });

    it("exists only for an editor on its own address", () => {
        for (const origin of ["https://example.org", "https://sandbox.jzed.net", "http://127.0.0.1:4173", "https://aaaaaaaaaaaaaaaaaaaaaaaaaa-static.jzed.net"]) {
            at(origin);
            expect(servedOriginFor("scratch:"), origin).toBeNull();
        }
        expect(stored.size).toBe(0);
    });
});

async function setup(files: Record<string, string>, more: Partial<ServedProject> = {}, root = new FakeDirectory()) {
    for (const [path, content] of Object.entries(files)) {
        await root.put(path, content);
    }
    const reported: string[] = [];
    const fs = new LocalFs(root as unknown as FileSystemDirectoryHandle, {
        state: { read: async () => '{"secret": 1}', write: async () => {} },
        report: (trouble) => reported.push(trouble)
    });
    const log: string[] = [];
    const documents: Record<string, OpenDocument> = {};
    const server = new ProjectServer({
        fs, documents: () => documents, files: () => fs.listFiles(), network: true, log: (message) => log.push(message), ...more
    });
    /** The answer in a form that is easy to compare */
    const get = async (address: string) => {
        const answer = await server.answer(address);
        switch (answer.type) {
            case "file": return `${answer.status} ${await answer.file.text()}`;
            case "moved": return "moved " + answer.location;
            default: return answer.reason;
        }
    };
    return { root, fs, server, get, log, documents, reported };
}

describe("a project", () => {
    const site = {
        "/index.html": "home", "/css/site.css": "css", "/docs/index.html": "docs", "/docs/a b.html": "a b", "/empty/x.txt": "x",
        "/.git/config": "[remote]", "/.env": "KEY=1", "/zedconfig.json": "{}", "/sub/zedconfig.json": "sub", "/__jzed__/control.html": "fake", "/.zedstate": "on disk"
    };

    it("gives files, index pages, and a slash to folders", async () => {
        const { get } = await setup(site);
        expect(await get("/")).toBe("200 home");
        expect(await get("/css/site.css")).toBe("200 css");
        expect(await get("/docs/")).toBe("200 docs");
        expect(await get("/docs")).toBe("moved /docs/");
        expect(await get("/docs/a%20b.html")).toBe("200 a b");
        expect(await get("/sub/zedconfig.json")).toBe("200 sub");
        for (const address of ["/nothing", "/empty", "/empty/", "/docs/a%20b.html/", "/docs/a%20b.html/x", "/nothing/", "/index.html/"]) {
            expect(await get(address), address).toBe("not-found");
        }
    });

    it("gives nothing that is hostile or internal, and says so only to the editor", async () => {
        const { get, log } = await setup(site);
        for (const address of HOSTILE) {
            expect(await get(address), address.slice(0, 60)).toBe("not-found");
        }
        expect(log).toHaveLength(HOSTILE.length);
        expect(log).toContain("Not served: /.git/config (hidden files are not served)");
        // A page that asks again and again does not fill the console
        for (let i = 0; i < 300; i++) {
            await get("/.env");
        }
        expect(log).toHaveLength(200);
        // The same answer as for a file that is not there, with the project's own page too
        const own = await setup({ ...site, "/404.html": "own" });
        expect([await own.get("/.git/config"), await own.get("/nothing"), await own.get("/404.html")]).toEqual(["404 own", "404 own", "200 own"]);
    });

    it("shows a list instead of a missing index.html, without the refused files", async () => {
        const { index: _index, ...others } = { index: 0, "/a <b>&\"'.html": "x", "/docs/ü?#%.txt": "y", "/.env": "KEY=1", "/zedconfig.json": "{}", "/.git/config": "g" };
        const { get } = await setup(others);
        const page = await get("/");
        expect(page).toContain(`<a href="/a%20%3Cb%3E%26%22&#39;.html">a &#60;b&#62;&#38;&#34;&#39;.html</a>`);
        expect(page).toContain(`<a href="/docs/%C3%BC%3F%23%25.txt">docs/ü?#%.txt</a>`);
        expect(page.match(/<li>/g)).toHaveLength(2);
        const long = listingPage(Array.from({ length: 5010 }, (_, i) => `/${i}`));
        expect(long.match(/<li>/g)).toHaveLength(5000);
        expect(long).toContain("And 10 more.");
    });

    it("gives the text on screen where it is not saved, and writes nothing", async () => {
        const { get, documents, fs, root } = await setup(site);
        const text = (value: string, more = {}) => ({ dirty: true, getValue: () => value, ...more });
        documents["/index.html"] = text("typed");
        documents["/new.html"] = text("new");
        documents["/made/index.html"] = text("made");
        documents["/css/site.css"] = { dirty: false, getValue: () => "seen earlier" };
        documents["/docs/index.html"] = text("thrown away", { discarded: true });
        documents["/zed::log"] = text("log", { dontPersist: true });
        documents["/.zedstate"] = text("state");
        documents["/zedconfig.json"] = text("config");
        expect(await get("/")).toBe("200 typed");
        expect(await get("/index.html")).toBe("200 typed");
        expect(await get("/new.html")).toBe("200 new");
        expect([await get("/made"), await get("/made/")]).toEqual(["moved /made/", "200 made"]);
        // Saved: the file, which may have changed since
        expect(await get("/css/site.css")).toBe("200 css");
        expect(await get("/docs/")).toBe("200 docs");
        for (const address of ["/zed::log", "/.zedstate", "/zedconfig.json", "/__proto__"]) {
            expect(await get(address), address).toBe("not-found");
        }
        expect(await (await fs.openFile("/index.html")).text()).toBe("home");
        expect(root.entries.has("new.html")).toBe(false);
    });

    it("passes the choice about the network on with every file", async () => {
        const { server } = await setup({ "/a": "a", "/404.html": "own" }, { network: false });
        for (const address of ["/", "/a", "/nothing", "/.env"]) {
            expect(await server.answer(address), address).toMatchObject({ type: "file", network: false });
        }
    });

    it("says that it failed, and why only to the editor", async () => {
        const { root, get, log, reported } = await setup(site);
        (await root.getFileHandle("index.html")).failRead = "NotAllowedError";
        expect(await get("/")).toBe("permission");
        expect(reported).toEqual(["permission"]);
        (await root.getFileHandle("index.html")).failRead = "NotReadableError";
        expect(await get("/")).toBe("failed");
        root.gone = true;
        expect(await get("/css/site.css")).toBe("failed");
        expect(log).toHaveLength(3);
        const { get: none } = await setup({}, { fs: {} });
        expect(await none("/a")).toBe("failed");
    });

    it("works on a few requests at a time, and lets a bounded number wait", async () => {
        let running = 0;
        let most = 0;
        let release = () => {};
        const gate = new Promise<void>((resolve) => (release = resolve));
        const { get } = await setup({}, {
            fs: {
                openFile: async () => {
                    most = Math.max(most, ++running);
                    await gate;
                    running--;
                    return new File(["x"], "x");
                }
            }
        });
        const answers = Array.from({ length: 1010 }, () => get("/a"));
        // The first 8 are being worked on and 1000 wait: these two are not taken
        expect(await Promise.all(answers.slice(-2))).toEqual(["busy", "busy"]);
        release();
        expect(new Set(await Promise.all(answers.slice(0, -2)))).toEqual(new Set(["200 x"]));
        expect([most, running]).toEqual([8, 0]);
        expect(await get("/a")).toBe("200 x");
    });
});

describe("serving a local file", () => {
    const conflict = expect.objectContaining({ code: "conflict" });

    it("does not count as the editor having seen it", async () => {
        const { fs, root, get } = await setup({ "/a": "one", "/b": "unread" });
        expect(await get("/b")).toBe("200 unread");
        expect(fs.baseOf("/b")).toBeUndefined();
        await expect(fs.writeFile("/b", "mine")).rejects.toEqual(conflict);

        // The editor reads it, another program changes it, a page is loaded, and the editor saves
        await fs.readFile("/a");
        const base = fs.baseOf("/a");
        (await root.getFileHandle("a")).set("theirs");
        expect(await get("/a")).toBe("200 theirs");
        expect(fs.baseOf("/a")).toBe(base);
        await expect(fs.writeFile("/a", "mine")).rejects.toEqual(conflict);
        await expect(fs.writeChecked("/a", "mine", "one")).rejects.toEqual(conflict);
        await expect(fs.deleteFile("/a")).rejects.toEqual(conflict);
        expect((await root.getFileHandle("a")).text).toBe("theirs");
    });

    it("does not hide a change from the watcher, before or after", async () => {
        const { fs, root, get } = await setup({ "/a": "one" });
        const seen: string[] = [];
        await fs.readFile("/a");
        fs.watchFile("/a", function watcher(_path, kind) {
            seen.push(kind);
        });
        (await root.getFileHandle("a")).set("two");
        await get("/a");
        // Nor do requests that never end
        const asking = Promise.all(Array.from({ length: 50 }, () => get("/a")));
        await fs.poll();
        expect(seen).toEqual(["changed"]);
        await asking;
    });

    it("waits for a write of the same file", async () => {
        const { fs, root, get } = await setup({});
        const create = root.getFileHandle.bind(root);
        let served: Promise<string> | undefined;
        root.getFileHandle = async (name, options) => {
            const handle = await create(name, options);
            // Now there is an empty file, about to be filled
            handle.onWritten = () => void (served = get("/new"));
            return handle;
        };
        await fs.writeChecked("/new", "whole", undefined);
        expect(await served).toBe("200 whole");
    });

    it("opens files and nothing else", async () => {
        const { fs } = await setup({ "/dir/a": "x", "/.zedstate": "on disk" });
        for (const path of ["/dir", "/dir/a/b", "/nothing", "/.zedstate"]) {
            await expect(fs.openFile(path), path).rejects.toBe(404);
        }
        for (const path of ["/../x", "/dir/../dir/a", "/dir/", "/"]) {
            await expect(fs.openFile(path), path).rejects.toMatchObject({ code: "io" });
        }
    });
});

test("the port answers requests, pings and a stop, and ignores the rest", async () => {
    const { server } = await setup({ "/a": "text", "/.env": "KEY=1" });
    const { port1: tab, port2: editor } = new MessageChannel();
    let stops = 0;
    const heard: unknown[] = [];
    let arrived = () => {};
    tab.onmessage = (event) => {
        heard.push(event.data);
        arrived();
    };
    const next = () => new Promise<void>((resolve) => (arrived = resolve));
    const welcomed = next();
    const reload = { on: true };
    serveOverPort(editor, server, { project: "P", network: true, reload, onStop: () => stops++ });
    await welcomed;
    expect(heard).toEqual([{ type: "welcome", project: "P", network: true, reload: true }]);

    const ask = (message: unknown) => new Promise<any[]>((resolve) => {
        const { port1, port2 } = new MessageChannel();
        const replies: any[] = [];
        port1.onmessage = (event) => {
            replies.push(event.data);
            if (event.data.type !== "accepted") {
                port1.close();
                resolve(replies);
            }
        };
        tab.postMessage(message, [port2]);
    });
    const [accepted, file] = await ask({ type: "get", path: "/a" });
    expect(accepted).toEqual({ type: "accepted" });
    expect([file.status, await file.file.text()]).toEqual([200, "text"]);
    expect((await ask({ type: "get", path: "/.env" })).at(-1)).toEqual({ type: "none", reason: "not-found" });

    for (const nonsense of [null, "x", { type: "get", path: 5 }, { type: "get", path: "/a" }, { type: "write", path: "/a" }, { type: "reload" }, { type: "reload", on: "no" }]) {
        tab.postMessage(nonsense);
    }
    const ponged = next();
    tab.postMessage({ type: "ping" });
    await ponged;
    expect(heard.slice(1)).toEqual([{ type: "pong" }]);
    expect(reload.on).toBe(true);
    tab.postMessage({ type: "reload", on: false });
    await expect.poll(() => reload.on).toBe(false);
    tab.postMessage({ type: "stop" });
    await expect.poll(() => stops).toBe(1);
    tab.close();
});
