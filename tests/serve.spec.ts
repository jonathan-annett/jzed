/**
 * The serving site in a real browser, with a stand-in for the editor (see
 * `serve_stand_in.ts`): server tab, service worker, and what goes over the
 * network. docs/static-server.md, stage A, and stage B end to end.
 */
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";
import { newServeLabel } from "../app/deployment.ts";
import { expect, hardReload, openEditor, openSite, serve, start, stopWorkers, test } from "./serve_host";

const PNG = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65,
    84, 120, 156, 99, 248, 255, 255, 255, 127, 0, 9, 251, 3, 253, 5, 67, 69, 202, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130];

const SITE = {
    "/index.html": `<!doctype html><link rel=icon href=img/dot.png><link rel=stylesheet href=css/site.css><h1>Home</h1><img id=image src=img/dot.png>
        <script type=module src=js/main.js></script><script>window.inline = true</script>`,
    "/css/site.css": "h1 { color: rgb(1, 2, 3) }",
    "/js/main.js": `import { name } from "./part.mjs"; const data = await (await fetch("data/a%20b.json?x=1")).json(); document.title = name + data.value;`,
    "/js/part.mjs": `export const name = "loaded ";`,
    "/data/a b.json": `{"value": 42}`,
    "/img/dot.png": PNG,
    "/docs/index.html": "<link rel=icon href=/img/dot.png><h1>Docs</h1><a href=other.html>other</a>",
    "/docs/other.html": "<link rel=icon href=/img/dot.png><h1>Other</h1>",
    "/.git/config": "secret",
    "/zedconfig.json": "{}"
};

/** What the host saw, without its own files */
function leaked(network: string[]): string[] {
    return network.filter((line) => !line.includes(" /__jzed__/"));
}

/** Status, some headers and the text, as a script of the page gets them */
function get(page: Page, address: string, init: RequestInit = {}) {
    return page.evaluate(async ([address, init]) => {
        const response = await fetch(address, init);
        return { status: response.status, headers: Object.fromEntries(response.headers), text: await response.text() };
    }, [address, init] as const);
}

for (const scratch of [false, true]) {
    test(`a site is served from the editor and nothing of it goes over the network (${scratch ? "scratch" : "folder"})`, async ({ context, host }) => {
        const problems: string[] = [];
        context.on("console", (message) => message.type() === "error" && problems.push(`${message.text()} ${message.location().url}`));
        context.on("weberror", (error) => problems.push(error.error().message));
        const { control, editor } = await serve(context, host, SITE, { scratch });
        await expect(control.locator("h1")).toHaveText("My <b>project</b>");
        await expect(control).toHaveTitle("My <b>project</b> – jZed static server");

        const site = await openSite(control);
        await expect(site).toHaveTitle("loaded 42");
        await expect(site.locator("h1")).toHaveCSS("color", "rgb(1, 2, 3)");
        expect(await site.evaluate(() => [(window as any).inline, (document.getElementById("image") as HTMLImageElement).naturalWidth, window.opener]))
            .toEqual([true, 1, null]);

        // A folder gets its slash, and the query is kept
        await site.goto(new URL("/docs?a=1", site.url()).href);
        expect(new URL(site.url()).pathname + new URL(site.url()).search).toBe("/docs/?a=1");
        await site.locator("a").click();
        await expect(site.locator("h1")).toHaveText("Other");
        expect(problems).toEqual([]);

        for (const address of ["/.git/config", "/zedconfig.json", "/nothing", "/%2e%67it/config", "/__jzed__/secret", "/__jzed__"]) {
            expect((await get(site, address)).status, address).toBe(404);
        }
        expect(leaked(host.network)).toEqual([]);
        expect(await editor.evaluate(() => [window.standIn.accepted, window.standIn.strangers])).toEqual([1, 0]);
        // Reading for the site left no record
        if (!scratch) {
            expect(await editor.evaluate(async () => {
                const root = await navigator.storage.getDirectory();
                const folder = await root.getDirectoryHandle(new URLSearchParams(location.search).get("label")!);
                const writable = await (await folder.getFileHandle("index.html")).createWritable();
                await writable.write("theirs");
                await writable.close();
                await fetch("/?").catch(() => {});
                return window.standIn.fs!.writeFile("/index.html", "mine").then(() => "written", (error) => error.code);
            })).toBe("conflict");
        }
    });
}

test("answers have the headers of a server, ranges included", async ({ context, host }) => {
    const { control, editor } = await serve(context, host, { "/index.html": "<h1>Home</h1>", "/a.txt": "0123456789", "/404.html": "<h1>Own</h1>" });
    const site = await openSite(control);
    const whole = await get(site, "/a.txt");
    expect(whole).toMatchObject({ status: 200, text: "0123456789" });
    expect(whole.headers).toMatchObject({
        "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "content-length": "10", "accept-ranges": "bytes", "origin-agent-cluster": "?1"
    });
    expect(whole.headers).not.toHaveProperty("content-security-policy");
    expect(await get(site, "/a.txt", { headers: { Range: "bytes=2-4" } })).toMatchObject({ status: 206, text: "234", headers: { "content-range": "bytes 2-4/10" } });
    expect(await get(site, "/a.txt", { headers: { Range: "bytes=-2" } })).toMatchObject({ status: 206, text: "89" });
    expect(await get(site, "/a.txt", { headers: { Range: "bytes=10-" } })).toMatchObject({ status: 416, headers: { "content-range": "bytes */10" } });
    expect(await get(site, "/a.txt", { method: "HEAD" })).toMatchObject({ status: 200, text: "", headers: { "content-length": "10" } });
    expect(await get(site, "/nothing")).toMatchObject({ status: 404, text: "<h1>Own</h1>" });
    for (const method of ["POST", "PUT", "DELETE"]) {
        expect(await get(site, "/a.txt", { method }), method).toMatchObject({ status: 405, headers: { allow: "GET, HEAD" } });
    }

    // Always the file as it is now, and before that what is on screen
    await editor.evaluate(() => (window.standIn.documents["/a.txt"] = { dirty: true, getValue: () => "typed" }));
    expect((await get(site, "/a.txt")).text).toBe("typed");
    await editor.evaluate(async () => {
        delete window.standIn.documents["/a.txt"];
        await window.standIn.write("/a.txt", "saved");
    });
    expect((await get(site, "/a.txt")).text).toBe("saved");
    // The file changes between being opened and being read: asked for once more
    await editor.evaluate(() => (window.standIn.spoil = 1));
    expect(await get(site, "/a.txt")).toMatchObject({ status: 200, text: "changed meanwhile" });
    expect(leaked(host.network)).toEqual([]);
});

test("a sound can be played from the middle", async ({ context, host }) => {
    // 20 seconds of silence, 8,000 bytes each
    const size = 160_000;
    const text = (value: string) => [...value].map((character) => character.charCodeAt(0));
    const number = (value: number, bytes: number) => Array.from({ length: bytes }, (_, i) => (value >> (8 * i)) & 255);
    const wav = [...text("RIFF"), ...number(36 + size, 4), ...text("WAVEfmt "), ...number(16, 4), ...number(1, 2), ...number(1, 2), ...number(8000, 4),
        ...number(8000, 4), ...number(1, 2), ...number(8, 2), ...text("data"), ...number(size, 4)];
    const { control, editor } = await serve(context, host, { "/index.html": "<audio src=a.wav preload=metadata></audio>" });
    await editor.evaluate(async ([head, size]) => {
        await window.standIn.write("/a.wav", [...head]);
        const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(new URLSearchParams(location.search).get("label")!);
        const writable = await (await folder.getFileHandle("a.wav")).createWritable();
        await writable.write(new Uint8Array([...head, ...new Uint8Array(size).fill(128)]));
        await writable.close();
    }, [wav, size] as const);
    const site = await openSite(control);
    expect(await site.evaluate(async () => {
        const audio = document.querySelector("audio")!;
        const event = (name: string) => new Promise((resolve) => audio.addEventListener(name, resolve, { once: true }));
        if (audio.readyState < 1) {
            await event("loadedmetadata");
        }
        const seeked = event("seeked");
        audio.currentTime = 15;
        await seeked;
        return [Math.round(audio.duration), audio.currentTime];
    })).toEqual([20, 15]);
});

test("a stopped worker is started by the next request and finds the server tab again", async ({ context, host }) => {
    const { control } = await serve(context, host, { "/index.html": "<h1>Home</h1>", "/plans/secret.txt": "x" });
    const site = await openSite(control);
    for (let i = 0; i < 2; i++) {
        await stopWorkers(site);
        await site.reload();
        await expect(site.locator("h1")).toHaveText("Home");
        // The same for what a page asks for itself
        await stopWorkers(site);
        expect((await get(site, "/plans/secret.txt")).status).toBe(200);
    }
    // Chrome would send the address of a page to the network while it starts the worker
    expect(leaked(host.network)).toEqual([]);
});

test("a hard reload goes to the host, which learns the address, and then shows the site again", async ({ context, host }) => {
    const { control } = await serve(context, host, { "/index.html": "<h1>Home</h1>", "/plans/secret.html": "<script src=code.js></script><h1>Secret</h1>", "/plans/code.js": "" });
    const site = await openSite(control);
    await site.goto(new URL("/plans/secret.html?q=1", site.url()).href);
    expect(leaked(host.network)).toEqual([]);
    for (let i = 1; i <= 2; i++) {
        await hardReload(site);
        await expect.poll(() => leaked(host.network)).toHaveLength(i);
        await expect(site.locator("h1")).toHaveText("Secret");
        // Beyond the time in which the page does not load itself again
        await site.evaluate(() => sessionStorage.setItem("__jzed__:loaded-again", "0"));
    }
    // The address with its query, and nothing that the page would load
    expect(leaked(host.network)).toEqual(["GET /plans/secret.html?q=1", "GET /plans/secret.html?q=1"]);
});

test("a worker that the page removes is registered again", async ({ context, host }) => {
    const { control } = await serve(context, host, {
        "/index.html": "<h1>Home</h1>", "/clean.html": `<script>navigator.serviceWorker.getRegistrations()
            .then((all) => Promise.all(all.map((one) => one.unregister()))).then(() => document.title = "removed")</script><h1>Clean</h1>`
    });
    const site = await openSite(control);
    const removeAndReload = async () => {
        await site.goto(new URL("/clean.html", site.url()).href);
        await expect(site).toHaveTitle("removed");
        await control.bringToFront();
        await expect.poll(() => control.evaluate(() => navigator.serviceWorker.getRegistration("/").then((found) => found?.active?.state)),
            { timeout: 15_000 }).toBe("activated");
        await site.bringToFront();
        await site.goto(new URL("/index.html", site.url()).href);
        await expect(site.locator("h1")).toHaveText("Home");
        // And it stays: the end of the old registration must not take the new one with it
        await site.reload();
        await expect(site.locator("h1")).toHaveText("Home");
    };
    await removeAndReload();
    await removeAndReload();
    expect(leaked(host.network)).toEqual([]);
});

test("the site cannot be opened before the worker answers for the host", async ({ context, host }) => {
    const { editor, label } = await openEditor(context, host, { "/index.html": "<h1>Home</h1>", "/plans/secret.html": "<h1>Secret</h1>" });
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    host.hold = (path) => path === "/__jzed__/worker.js" ? gate : Promise.resolve();
    const [control] = await Promise.all([context.waitForEvent("page"), editor.locator("#start").click()]);
    await expect.poll(() => host.network).toContain("GET /__jzed__/worker.js");
    await expect(control.locator("#open")).toBeDisabled();
    await expect(control.locator("#status")).toHaveText("Starting…");
    expect(await editor.evaluate(() => window.standIn.accepted)).toBe(0);

    // What it guards against: a page of the project that is asked for now goes to the host, path and all
    const early = await context.newPage();
    const answer = await early.goto(host.origin(label) + "/plans/secret.html");
    expect(answer!.status()).toBe(404);
    await expect(early.locator("h1")).toHaveText("Nothing is served here");
    expect(leaked(host.network)).toEqual(["GET /plans/secret.html"]);

    host.network.length = 0;
    release();
    const site = await openSite(control);
    await expect(site.locator("h1")).toHaveText("Home");
    await site.goto(host.origin(label) + "/plans/secret.html");
    await expect(site.locator("h1")).toHaveText("Secret");
    expect(leaked(host.network)).toEqual([]);
});

test("pressing Open site right after the worker is gone waits for a new one", async ({ context, host }) => {
    const { control } = await serve(context, host, { "/index.html": "<h1>Home</h1>" });
    // Nothing of the host is controlled, so the registration ends at once
    await control.evaluate(() => navigator.serviceWorker.getRegistration("/").then((found) => found!.unregister()));
    const site = await openSite(control);
    await expect(site.locator("h1")).toHaveText("Home");
    expect(leaked(host.network)).toEqual([]);
});

test("an address that was never served says so, and does not load itself again", async ({ page, host }) => {
    for (const path of ["/", "/some/file.html"]) {
        host.network.length = 0;
        const answer = await page.goto(host.origin(newServeLabel()) + path);
        expect(answer!.status()).toBe(404);
        expect(answer!.headers()["content-security-policy"]).toContain("default-src 'none'; script-src 'self'");
        await expect(page.locator("h1")).toHaveText("Nothing is served here");
        await page.waitForTimeout(300);
        expect(leaked(host.network)).toEqual([`GET ${path}`]);
    }
    // The server tab without an editor
    await page.goto(host.origin(newServeLabel()) + "/__jzed__/control.html");
    await expect(page.locator("#status")).toContainText("no connection to the editor");
    if (!["static", "partitioned"].includes(test.info().project.name)) {
        // The other servers send names that no project can have to the editor
        return;
    }
    await page.goto(host.origin("livecheck1") + "/__jzed__/control.html");
    await expect(page.locator("#status")).toHaveText("Nothing can be served from this address.");
    await expect(page.locator("#open")).toBeDisabled();
});

test("without the editor there is a page that says so, and Start connects again", async ({ context, host }) => {
    test.setTimeout(90_000);
    const { control, editor } = await serve(context, host, { "/index.html": "<h1>Home</h1>" });
    const site = await openSite(control);
    await editor.reload();
    await expect(editor).toHaveTitle("ready");
    const answer = await site.reload();
    expect(answer!.status()).toBe(503);
    await expect(site.locator("h1")).toHaveText("The editor is not connected");
    await expect(control.locator("#status")).toContainText("The editor does not answer");

    // A second server tab, as the first one gave up its opener. That one then goes
    await editor.locator("#start").click();
    await expect.poll(() => editor.evaluate(() => window.standIn.accepted)).toBe(1);
    await site.reload();
    await expect(site.locator("h1")).toHaveText("Home");
    await expect.poll(() => control.isClosed()).toBe(true);
    expect(context.pages()).toHaveLength(3);
    // The new one answers without a wait for the old one
    const before = Date.now();
    await site.reload();
    expect(Date.now() - before).toBeLessThan(900);

    // A closed server tab gives the same page
    await editor.close();
    for (const page of context.pages()) {
        if (page.url().includes("control.html")) {
            await page.close();
        }
    }
    expect((await site.reload())!.status()).toBe(503);
    expect(leaked(host.network)).toEqual([]);
});

test("Stop ends the server from either side, and the project's paths stay in the browser", async ({ context, host }) => {
    const { control, editor } = await serve(context, host, { "/index.html": "<h1>Home</h1>" });
    const site = await openSite(control);
    await control.locator("#stop").click();
    await expect(control.locator("#status")).toContainText("Stopped");
    await expect.poll(() => editor.evaluate(() => window.standIn.stops)).toBe(1);
    expect((await site.reload())!.status()).toBe(503);

    const second = await serve(context, host, { "/index.html": "<h1>Second</h1>" });
    await second.editor.evaluate(() => window.standIn.stop());
    await expect(second.control.locator("#status")).toContainText("Stopped");
    await expect(second.control.locator("#open")).toBeDisabled();
    expect(leaked(host.network)).toEqual([]);
});

test("two projects at once keep their files and storage apart", async ({ context, host }) => {
    const one = await serve(context, host, { "/index.html": "<h1>One</h1>", "/only-one.txt": "x" });
    const two = await serve(context, host, { "/index.html": "<h1>Two</h1>" });
    const siteOne = await openSite(one.control);
    const siteTwo = await openSite(two.control);
    await expect(siteOne.locator("h1")).toHaveText("One");
    await expect(siteTwo.locator("h1")).toHaveText("Two");
    await siteOne.evaluate(() => (localStorage.mine = "1"));
    expect(await siteTwo.evaluate(() => localStorage.mine)).toBeUndefined();
    expect((await get(siteTwo, "/only-one.txt")).status).toBe(404);
    // By its address it is out of reach too: that goes past the worker of the other host, which has no such file
    // (the preview server lets the answer be read, the real one does not)
    expect(await siteTwo.evaluate((address) => fetch(address).then((response) => response.status, () => "refused"), one.origin + "/only-one.txt"))
        .not.toBe(200);
    expect(leaked(host.network)).toEqual(["GET /only-one.txt"]);
});

test("one project open in two editors has two server tabs, and either will do", async ({ context, host }) => {
    const first = await serve(context, host, { "/index.html": "<h1>Home</h1>" });
    const second = await openEditor(context, host, {}, { label: first.label });
    const control = await start(second.editor);
    await expect(first.control.locator("#status")).toHaveText("Serving");
    const site = await openSite(control);
    await second.editor.close();
    await control.close();
    await site.reload();
    await expect(site.locator("h1")).toHaveText("Home");
    expect(first.control.isClosed()).toBe(false);
    expect(leaked(host.network)).toEqual([]);
});

test("a frame on another site is not served, as it has a worker of its own or none", async ({ context, host }) => {
    // Playwright switches partitioned storage off in the other projects, where this would be served
    test.skip(test.info().project.name !== "partitioned");
    const { control, label } = await serve(context, host, { "/index.html": "<h1>Home</h1>" });
    await openSite(control);
    const other = createServer((_request, response) =>
        response.writeHead(200, { "Content-Type": "text/html" }).end(`<iframe src="${host.origin(label)}/index.html"></iframe>`)).listen(0, "localhost");
    await once(other, "listening");
    const page = await context.newPage();
    await page.goto(`http://localhost:${(other.address() as AddressInfo).port}/`);
    await expect.poll(() => leaked(host.network)).toEqual(["GET /index.html"]);
    // The host's own answer, which refuses to be framed
    await expect.poll(() => page.frames()[1]?.url()).toBe("chrome-error://chromewebdata/");
    other.closeAllConnections();
    other.close();
});

test("a served page can neither replace the worker nor reach the editor", async ({ context, host }) => {
    const { control, editor } = await serve(context, host, { "/index.html": "<h1>Home</h1>", "/own.js": "addEventListener('fetch', () => {})" });
    const site = await openSite(control);
    expect(await site.evaluate(async () => {
        const register = (address: string, options?: RegistrationOptions) =>
            navigator.serviceWorker.register(address, options).then(() => "registered", () => "refused");
        return [await register("/own.js"), await register("/__jzed__/missing.js", { scope: "/" }), await register("/__jzed__/control.js"),
            window.opener];
    })).toEqual(["refused", "refused", "refused", null]);
    // Same origin as the server tab: it can find that, and there is no way on from it
    expect(await control.evaluate(() => window.opener)).toBeNull();
    // The path of a worker script is asked for past our worker
    expect(leaked(host.network)).toEqual(["GET /own.js"]);
    // Our worker's own way to the server tab is open to the page, and gives it what it can read anyway
    expect(await editor.evaluate(() => window.standIn.accepted)).toBe(1);
});
