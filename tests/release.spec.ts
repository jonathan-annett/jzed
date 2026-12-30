/**
 * A returning visitor after a new release: two real builds of the editor, one
 * after the other on the same address, served by `wrangler dev` with their
 * `_headers` files, in a browser that keeps its cache in between. Only for the
 * static sites.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import { writeEditorSite } from "../scripts/static_sites";
import { test, expect } from "./fixtures";
import { startWrangler, type WranglerDev } from "./wrangler_dev";

const PORT = 4182;
const ADDRESS = `http://localhost:${PORT}`;
const deployment = { editor: ADDRESS, sandbox: `http://sandbox.localhost:${PORT}` };

let temporary = "";
let server: WranglerDev | null = null;

/** A copy of the sources with a mark in the bundled code, in a classic script and in the configuration. */
function buildRelease(name: string): string {
    const copy = path.join(temporary, name);
    for (const entry of ["app", "scripts", "vite.config.ts", "package.json"]) {
        cpSync(entry, path.join(copy, entry), { recursive: true, filter: (source) => path.basename(source) !== ".git" });
    }
    symlinkSync(path.resolve("node_modules"), path.join(copy, "node_modules"));
    appendFileSync(path.join(copy, "app/js/boot.js"), `\nwindow.releaseOfCode = "${name}";\n`);
    appendFileSync(path.join(copy, "app/dep/jquery.caret.js"), `\nwindow.releaseOfScripts = "${name}";\n`);
    const style = path.join(copy, "app/config/user.css");
    writeFileSync(style, readFileSync(style, "utf8") + `/* configuration ${name} */\n`);
    for (const file of ["app/config/api/zed/ui.js", "app/config/default/mode/lua/lua_parse.js"]) {
        appendFileSync(path.join(copy, file), `\n// configuration ${name}\n`);
    }
    execFileSync("npx", ["vite", "build"], { cwd: copy, stdio: "pipe" });
    const site = path.join(temporary, "site-" + name);
    writeEditorSite(path.join(copy, "dist"), site, deployment);
    return site;
}

/** Puts a release in the place of the one being served. */
async function deploy(site: string) {
    server?.stop();
    await expect.poll(() => fetch(ADDRESS).then(() => true, () => false)).toBe(false);
    const live = path.join(temporary, "live");
    rmSync(live, { recursive: true, force: true });
    cpSync(site, live, { recursive: true });
    server = startWrangler("wrangler.jsonc", live, PORT);
    await expect.poll(() => fetch(ADDRESS).then(() => true, () => false), { timeout: 60_000 }).toBe(true);
}

/** Which release each part of the loaded page comes from. */
function releases(page: Page) {
    return page.evaluate(async () => {
        const fs = window.zed!.getService("configfs");
        const marked = async (file: string) => /configuration (\w)/.exec(await fs.readFile(file))?.[1];
        return {
            code: (window as any).releaseOfCode,
            scripts: (window as any).releaseOfScripts,
            configuration: await marked("/user.css"),
            extensionCode: await marked("/api/zed/ui.js")
        };
    });
}

/** The files under `assets/` that the page fetched over the network, and those it had. */
function assets(page: Page) {
    return page.evaluate(() => {
        const entries = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
        const used = entries.filter((entry) => entry.name.includes("/assets/"));
        return {
            used: used.length,
            fetched: used.filter((entry) => entry.transferSize > 0).map((entry) => new URL(entry.name).pathname)
        };
    });
}

test.afterAll(() => {
    server?.stop();
    if (temporary) {
        rmSync(temporary, { recursive: true, force: true });
    }
});

test("a new release reaches a returning visitor, who fetches unchanged files only once", async ({ browser }) => {
    test.setTimeout(240_000);
    // Not the fixtures' context: its request routing switches the HTTP cache off
    const context = await browser.newContext();
    const errors: string[] = [];
    const requested: string[] = [];
    context.on("console", (message) => {
        if (message.type() === "error") {
            errors.push(`${message.text()} (${message.location().url})`);
        }
    });
    context.on("weberror", (error) => errors.push(error.error().message));
    context.on("request", (request) => requested.push(request.url()));
    /** A new visit: a new tab, with what the browser has kept */
    const visit = async () => {
        await context.pages()[0]?.close();
        const page = await context.newPage();
        await page.goto(`${ADDRESS}/editor.html`);
        await expect(page.locator("#item-list a").first()).toBeVisible();
        return page;
    };
    temporary = mkdtempSync(path.join(tmpdir(), "jzed-release-"));
    const a = buildRelease("A");
    const b = buildRelease("B");
    const all = { code: "A", scripts: "A", configuration: "A", extensionCode: "A" };

    await deploy(a);
    let page = await visit();
    await page.locator("#done").click();
    expect(await releases(page)).toEqual(all);

    // A second visit: everything under assets/ comes from the browser's cache
    page = await visit();
    expect(await releases(page)).toEqual(all);
    const second = await assets(page);
    expect(second.used).toBeGreaterThanOrEqual(5);
    expect(second.fetched).toEqual([]);

    await deploy(b);
    // A page that is still open gets a file it had not loaded from the new release
    expect(errors).toEqual([]);
    const parser = await page.evaluate(() =>
        window.zed!.getService("configfs").readFile("/default/mode/lua/lua_parse.js"));
    expect(parser).toContain("// configuration B");
    // The browser reports the old copy, which is gone, as an error
    expect(errors).toEqual([expect.stringMatching(/404.*\/assets\/lua_parse-/)]);
    errors.length = 0;

    page = await visit();
    expect(await releases(page)).toEqual({ code: "B", scripts: "B", configuration: "B", extensionCode: "B" });
    expect(errors).toEqual([]);
    expect(requested.filter((url) => new URL(url).hostname !== "localhost")).toEqual([]);
    await context.close();
});
