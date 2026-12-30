/**
 * The place where the tests of the static server happen: one port with the
 * stand-in for the editor on `localhost` and, on the hosts of served projects,
 * the serving site of the server under test (dev, built or static). Everything
 * that reaches those hosts over the network is written down, as it is what
 * Cloudflare would see.
 */
import { once } from "node:events";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";
import { build } from "vite";
import { newServeLabel } from "../app/deployment.ts";
import { editorHeaders } from "../app/security_headers.ts";

let script: Promise<string> | undefined;

function standInScript(): Promise<string> {
    return (script ??= build({
        configFile: false,
        root: import.meta.dirname,
        logLevel: "warn",
        publicDir: false,
        build: { write: false, rollupOptions: { input: path.join(import.meta.dirname, "serve_stand_in.ts"), output: { format: "iife" } } }
    }).then((result) => {
        const chunk = [result].flat().flatMap((part) => "output" in part ? part.output : [])[0];
        if (chunk?.type !== "chunk") {
            throw new Error("No stand-in");
        }
        return chunk.code;
    }));
}

export interface ServeHost {
    readonly port: number;
    readonly editor: string;
    /** Requests that left the browser for a served project's host, as "GET /path" */
    readonly network: string[];
    /** Waited for before the host answers */
    hold: ((path: string) => Promise<void>) | null;
    origin(label: string): string;
}

/** A project that is being served */
export interface Served {
    readonly label: string;
    readonly origin: string;
    /** The stand-in for the editor */
    readonly editor: Page;
    /** The server tab */
    readonly control: Page;
}

export const test = base.extend<{ host: ServeHost }>({
    host: async ({ baseURL }, use) => {
        const upstream = new URL(baseURL!);
        const code = await standInScript();
        const network: string[] = [];
        const server = createServer(async (incoming, outgoing) => {
            const name = (incoming.headers.host ?? "").replace(/:\d+$/, "");
            const url = incoming.url!;
            if (name === "localhost") {
                const deployment = { editor: host.editor, sandbox: `http://sandbox.localhost:${host.port}` };
                const isScript = url === "/stand_in.js";
                outgoing.writeHead(url.startsWith("/?") || isScript ? 200 : 404, {
                    ...editorHeaders(deployment),
                    "Content-Type": isScript ? "text/javascript" : "text/html"
                });
                outgoing.end(isScript ? code : "<!doctype html><link rel=icon href=data:,><button id=start>Start</button><script src=/stand_in.js defer></script>");
                return;
            }
            network.push(`${incoming.method} ${url}`);
            await host.hold?.(url);
            const passed = request({
                host: "localhost", port: upstream.port, method: incoming.method, path: url,
                headers: { ...incoming.headers, host: `${name}:${upstream.port}` }
            }, (response) => {
                outgoing.writeHead(response.statusCode!, response.rawHeaders);
                response.pipe(outgoing);
            });
            passed.on("error", () => outgoing.destroy());
            incoming.pipe(passed);
        }).listen(0, "localhost");
        await once(server, "listening");
        const port = (server.address() as AddressInfo).port;
        const host: ServeHost = {
            port, editor: `http://localhost:${port}`, network, hold: null, origin: (label) => `http://${label}-static.localhost:${port}`
        };
        await use(host);
        server.closeAllConnections();
        server.close();
    }
});

export { expect };

export type Files = Record<string, string | number[]>;

/** Opens the stand-in with a project that holds these files */
export async function openEditor(context: BrowserContext, host: ServeHost, files: Files,
    { label = newServeLabel(), network = true, scratch = false } = {}): Promise<{ editor: Page; label: string }> {
    const editor = await context.newPage();
    await editor.goto(`${host.editor}/?label=${label}${network ? "" : "&network=no"}${scratch ? "&project=scratch" : ""}`);
    await expect(editor).toHaveTitle("ready");
    await editor.evaluate(async (files) => {
        for (const [path, content] of Object.entries(files)) {
            await window.standIn.write(path, content);
        }
    }, files);
    return { editor, label };
}

/** Presses Start, and returns the server tab once it says that it is serving */
export async function start(editor: Page): Promise<Page> {
    const [control] = await Promise.all([editor.context().waitForEvent("page"), editor.locator("#start").click()]);
    await expect(control.locator("#status")).toHaveText("Serving");
    return control;
}

export async function serve(context: BrowserContext, host: ServeHost, files: Files, options: Parameters<typeof openEditor>[3] = {}): Promise<Served> {
    const { editor, label } = await openEditor(context, host, files, options);
    return { label, origin: host.origin(label), editor, control: await start(editor) };
}

/** Presses "Open site" */
export async function openSite(control: Page): Promise<Page> {
    const [site] = await Promise.all([control.context().waitForEvent("page"), control.locator("#open").click()]);
    await site.waitForLoadState();
    return site;
}

/** Stops every service worker, as the browser does after half a minute without requests */
export async function stopWorkers(page: Page): Promise<void> {
    const session = await page.context().newCDPSession(page);
    const running = new Map<string, string>();
    session.on("ServiceWorker.workerVersionUpdated", ({ versions }) =>
        versions.forEach((version) => running.set(version.versionId, version.runningStatus)));
    await session.send("ServiceWorker.enable");
    await expect.poll(() => [...running.values()]).toContain("running");
    await session.send("ServiceWorker.stopAllWorkers");
    await expect.poll(() => [...running.values()].filter((status) => status !== "stopped")).toEqual([]);
    await session.detach();
}

/** Shift and reload: goes past the service worker */
export async function hardReload(page: Page): Promise<void> {
    const session = await page.context().newCDPSession(page);
    await session.send("Page.reload", { ignoreCache: true });
    await session.detach();
}
