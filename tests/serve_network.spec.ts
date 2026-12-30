/**
 * What "without network" stops and what it does not: each way that a page has to
 * reach another site, tried with and without it. The list in
 * docs/static-server.md, section 4.6, is this one. Not tried: connecting
 * and looking up names ahead of time (`preconnect`, `dns-prefetch`), which the
 * browser of the tests does not do.
 */
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, openSite, serve, test } from "./serve_host";

/** Another site, on `localhost` with a port of its own. Notes what reaches it. */
interface Outside {
    readonly http: string;
    readonly stun: string;
    /** The names of the attempts that arrived, from their addresses */
    readonly seen: Set<string>;
    close(): void;
}

async function outside(): Promise<Outside> {
    const seen = new Set<string>();
    const note = (url = "") => {
        const name = /[?&]try=([\w-]+)/.exec(url)?.[1];
        if (name) {
            seen.add(name);
        }
    };
    const server: Server = createServer((incoming, outgoing) => {
        note(incoming.url);
        outgoing.writeHead(200, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Content-Type": "text/html" }).end("<title>outside</title>");
    }).listen(0, "localhost");
    server.on("upgrade", (incoming, socket) => {
        note(incoming.url);
        socket.destroy();
    });
    await once(server, "listening");
    const udp = createSocket("udp4");
    udp.on("message", () => seen.add("webrtc"));
    udp.bind(0, "127.0.0.1");
    await once(udp, "listening");
    return {
        http: `http://localhost:${(server.address() as AddressInfo).port}/`,
        stun: `stun:127.0.0.1:${udp.address().port}`,
        seen,
        close() {
            server.closeAllConnections();
            server.close();
            udp.close();
        }
    };
}

/** Ways that leave the page where it is. The page has `out(name)`, the address for each */
const STAYING: Record<string, string> = {
    "fetch": `fetch(out("fetch")).catch(() => {})`,
    "xhr": `{ const x = new XMLHttpRequest(); x.open("GET", out("xhr")); x.send(); }`,
    "beacon": `navigator.sendBeacon(out("beacon"), "data")`,
    "event-source": `new EventSource(out("event-source"))`,
    "websocket": `try { new WebSocket(out("websocket").replace("http", "ws")) } catch {}`,
    "image": `new Image().src = out("image")`,
    "script": `add("script", { src: out("script") })`,
    "module": `import(out("module")).catch(() => {})`,
    "style": `add("link", { rel: "stylesheet", href: out("style") })`,
    "css-image": `add("div", { style: "width:9px;height:9px;background:url(" + out("css-image") + ")" })`,
    "font": `new FontFace("x", "url(" + out("font") + ")").load().catch(() => {})`,
    "media": `add("video", { src: out("media") })`,
    "frame": `add("iframe", { src: out("frame") })`,
    "object": `add("object", { data: out("object") })`,
    "prefetch": `add("link", { rel: "prefetch", href: out("prefetch") })`,
    "worker-import": `new Worker(URL.createObjectURL(new Blob(["importScripts('" + out("worker-import") + "')"])))`,
    "worker-fetch": `new Worker("/worker.js?" + encodeURIComponent(out("worker-fetch")))`,
    "form-in-frame": `add("iframe", { name: "f" }); { const f = add("form", { method: "post", action: out("form-in-frame"), target: "f" }); f.submit(); }`,
    "frame-navigates": `add("iframe", { src: "/child.html?" + encodeURIComponent(out("frame-navigates")) })`,
    "form-post-new-tab": `add("form", { method: "post", action: out("form-post-new-tab"), target: "_blank" }).submit()`,
    "ping": `{ const a = add("a", { href: "#x", ping: out("ping") }); a.click(); }`,
    "webrtc": `{ const c = new RTCPeerConnection({ iceServers: [{ urls: stun }] }); c.createDataChannel("x"); c.createOffer().then((o) => c.setLocalDescription(o)); }`,
    "window-open": `window.open(out("window-open"))`,
    "link-new-tab": `add("a", { href: out("link-new-tab"), target: "_blank" }).click()`
};

/** Ways that take the tab to the other site */
const LEAVING: Record<string, string> = {
    "location": `location.href = out("location")`,
    "link": `add("a", { href: out("link") }).click()`,
    "refresh": `add("meta", { httpEquiv: "refresh", content: "0;url=" + out("refresh") }, document.head)`,
    "form-post": `add("form", { method: "post", action: out("form-post") }).submit()`,
    "form-get": `{ const f = add("form", { action: out("form-get") }); f.innerHTML = "<input name=try value=form-get>"; f.submit(); }`
};

/** What still gets out of a page that is served without network */
const NOT_STOPPED = ["link", "link-new-tab", "location", "refresh", "webrtc", "window-open"];

const PAGE = `<!doctype html><title>page</title><body><script>
    const start = new URLSearchParams(location.search);
    const out = (name) => start.get("site") + "?try=" + name;
    const stun = start.get("stun");
    const add = (tag, properties, parent = document.body) => {
        const element = document.createElement(tag);
        for (const [name, value] of Object.entries(properties)) {
            name in element && name !== "style" ? element[name] = value : element.setAttribute(name, value);
        }
        return parent.appendChild(element);
    };
</script>`;

for (const network of [true, false]) {
    test(`a page served ${network ? "with network reaches other sites in every way" : "without network is stopped in all but the listed ways"}`, async ({ context, host }) => {
        const { control } = await serve(context, host, {
            "/index.html": PAGE,
            "/worker.js": `const address = decodeURIComponent(location.search.slice(1)); fetch(address).catch(() => {});`,
            "/child.html": `<script>location.href = decodeURIComponent(location.search.slice(1))</script>`,
            "/own.json": "1"
        }, { network });
        await expect(control.locator("#network")).toContainText(network ? "Allowed" : "Restricted");
        const site = await openSite(control);
        const other = await outside();
        const start = `${new URL(site.url()).origin}/?site=${encodeURIComponent(other.http)}&stun=${encodeURIComponent(other.stun)}`;
        try {
            const answer = await site.goto(start);
            const policy = answer!.headers()["content-security-policy"];
            expect(policy).toBe(network ? undefined : "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; form-action 'self'");
            // The site itself works either way, scripts in the page and eval included
            expect(await site.evaluate(() => fetch("/own.json").then((response) => response.json()))).toBe(1);
            /** As a script of the page. Not addScriptTag, which reports what the policy stops as a failure */
            const run = (code: string, page = site) => page.evaluate((code) => {
                const script = document.createElement("script");
                script.textContent = code;
                document.body.append(script);
            }, code);
            await run(`window.evaluated = eval("1 + 1")`);
            expect(await site.evaluate(() => (window as any).evaluated)).toBe(2);

            for (const code of Object.values(STAYING)) {
                await run(code);
            }
            const all = [...Object.keys(STAYING), ...Object.keys(LEAVING)].sort();
            const expected = network ? all : NOT_STOPPED;
            await expect.poll(() => [...other.seen].sort()).toEqual(expected.filter((name) => name in STAYING));
            for (const [name, code] of Object.entries(LEAVING)) {
                // A tab for each: one that was stopped can disturb the next
                const tab = await context.newPage();
                await tab.goto(start);
                await run(code, tab).catch(() => {
                    // The page may be gone by then
                });
                if (expected.includes(name)) {
                    await expect(tab, name).toHaveTitle("outside");
                }
            }
            // Time for something that was thought to be stopped
            await site.waitForTimeout(1_000);
            expect([...other.seen].sort()).toEqual(expected);
        } finally {
            other.close();
        }
    });
}

test("without network, every kind of answer has the policy", async ({ context, host }) => {
    const { control, editor } = await serve(context, host, { "/a.txt": "0123456789", "/docs/index.html": "docs" }, { network: false });
    const site = await openSite(control);
    // The list of files
    await expect(site.locator("li")).toHaveText(["a.txt", "docs/index.html"]);
    const policies = () => site.evaluate(async () => {
        const ask = async (address: string, init?: RequestInit) => {
            const response = await fetch(address, init);
            return `${response.status} ${response.headers.get("Content-Security-Policy")?.split(";")[0]}`;
        };
        return [await ask("/"), await ask("/a.txt"), await ask("/a.txt", { headers: { Range: "bytes=0-1" } }), await ask("/a.txt", { headers: { Range: "bytes=99-" } }),
            await ask("/a.txt", { method: "HEAD" }), await ask("/docs"), await ask("/nothing"), await ask("/a.txt", { method: "POST" })];
    });
    const own = "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:";
    // Our own pages may do nothing at all
    const none = "default-src 'none'";
    expect(await policies()).toEqual([`200 ${own}`, `200 ${own}`, `206 ${own}`, `416 ${own}`, `200 ${own}`, `200 ${own}`, `404 ${none}`, `405 ${none}`]);
    await editor.evaluate(() => window.standIn.write("/404.html", "own"));
    expect((await policies())[6]).toBe(`404 ${own}`);
});
