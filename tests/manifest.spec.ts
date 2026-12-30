/**
 * The web app manifest, which makes the editor installable from Chrome and
 * Edge: that it is served and linked, what it says, that its icons are what it
 * says they are, and that Chrome itself finds nothing in the way.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { APP_FILE_HEADERS } from "../app/security_headers.ts";
import { test, expect, openProject, stubExternal } from "./fixtures";

interface Icon {
    src: string;
    sizes: string;
    type: string;
    purpose: string;
}

test("the manifest is served, has what installing needs, and its icons are as stated", async ({ request, baseURL }, testInfo) => {
    const answer = await request.get("/manifest.webmanifest");
    expect(answer.status()).toBe(200);
    expect(answer.headers()["content-type"]).toContain("application/manifest+json");
    expect(answer.headers()["set-cookie"]).toBeUndefined();
    const manifest = JSON.parse(await answer.text());
    expect(manifest).toMatchObject({
        id: "/", name: "jZed", short_name: "jZed", start_url: "editor.html", scope: "./",
        display: "standalone", theme_color: "#222222", background_color: "#222222"
    });
    expect(manifest.prefer_related_applications ?? false).toBe(false);
    // Nothing that was not decided on
    expect(manifest).not.toHaveProperty("display_override");
    expect(manifest).not.toHaveProperty("file_handlers");

    const start = new URL(manifest.start_url, answer.url());
    expect(start.href.startsWith(new URL(manifest.scope, answer.url()).href)).toBe(true);
    expect((await request.get(start.href)).status()).toBe(200);

    const icons = manifest.icons as Icon[];
    expect(icons.map((icon) => `${icon.purpose} ${icon.sizes}`).sort())
        .toEqual(["any 192x192", "any 512x512", "maskable 192x192", "maskable 512x512"]);
    for (const icon of icons) {
        const url = new URL(icon.src, answer.url());
        expect(url.origin).toBe(new URL(baseURL!).origin);
        const file = await request.get(url.href);
        expect(file.status(), icon.src).toBe(200);
        expect(file.headers()["content-type"], icon.src).toBe("image/png");
        expect(icon.type).toBe("image/png");
        // The signature, then the header chunk: width, height, depth, colour type
        const bytes = await file.body();
        expect(bytes.subarray(1, 4).toString(), icon.src).toBe("PNG");
        expect(`${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`, icon.src).toBe(icon.sizes);
        // A maskable icon is cut to a shape by the system: it has no transparency
        if (icon.purpose === "maskable") {
            expect(bytes[25], icon.src).toBe(2);
        }
        if (testInfo.project.name === "static") {
            const rule = APP_FILE_HEADERS[url.pathname]!;
            expect(file.headers()["cache-control"], icon.src).toBe(rule["Cache-Control"]);
        }
    }
    if (testInfo.project.name === "static") {
        expect(answer.headers()["cache-control"]).toBe(APP_FILE_HEADERS["/manifest.webmanifest"]!["Cache-Control"]);
    }
});

test("the editor page and the root page link the manifest", async ({ page, request }) => {
    for (const file of ["/editor.html", "/index.html"]) {
        const answer = await request.get(file);
        expect(await answer.text(), file).toMatch(/<link\s+rel="manifest" href="manifest\.webmanifest">/);
    }
    await openProject(page, "scratch:");
    expect(await page.locator("link[rel=manifest]").evaluate((link: HTMLLinkElement) => link.href))
        .toBe(new URL("/manifest.webmanifest", page.url()).href);
});

test("the sandbox's host has no manifest", async ({ request, baseURL }) => {
    // By the Host header: Node need not resolve sandbox.localhost
    const host = "sandbox." + new URL(baseURL!).host;
    for (const file of ["/manifest.webmanifest", "/img/app/icon-192.png"]) {
        expect((await request.get(file, { headers: { host } })).status(), file).toBe(404);
    }
});

test("Chrome finds the editor installable, with no service worker", async ({ playwright, baseURL, launchOptions, channel, headless }) => {
    // A profile of its own: in Playwright's usual contexts, which are like
    // incognito windows, nothing can be installed
    const profile = mkdtempSync(path.join(tmpdir(), "jzed-install-"));
    const context = await playwright.chromium.launchPersistentContext(profile, {
        ...launchOptions, channel, headless, baseURL,
        // Chrome otherwise waits for a click and half a minute on the page
        args: ["--bypass-app-banner-engagement-checks"]
    });
    try {
        const external: string[] = [];
        await stubExternal(context, external);
        const page = context.pages()[0] ?? await context.newPage();
        // What Chrome sends a page that it offers to install
        await page.addInitScript(() => {
            window.addEventListener("beforeinstallprompt", () => Object.assign(window, { offered: true }));
        });
        await openProject(page, "scratch:");
        const session = await context.newCDPSession(page);
        expect((await session.send("Page.getAppManifest")).errors).toEqual([]);
        await expect.poll(() => page.evaluate(() => "offered" in window)).toBe(true);
        expect((await session.send("Page.getInstallabilityErrors")).installabilityErrors).toEqual([]);
        expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
        expect(external).toEqual([]);
    } finally {
        await context.close();
        rmSync(profile, { recursive: true, force: true });
    }
});
