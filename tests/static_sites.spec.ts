/**
 * The three static sites exactly as the build makes them (`dist-sandbox/`,
 * `dist-serve/` and `dist-editor/`, with the production addresses in their headers), each served
 * by `wrangler dev` with its own configuration file, over real HTTP. How the
 * editor and its extensions work on them is what the Playwright project
 * "static" tests (see `static_server.ts`). Only for the built site.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import path from "node:path";
import { CHECK_WORKER_FILES } from "../app/ace_files";
import { DEPLOYMENTS } from "../app/deployment.ts";
import { SANDBOX_FILES } from "../app/sandbox_files.ts";
import { APP_FILE_HEADERS, editorHeaders, IMMUTABLE_HEADERS, sandboxHeaders, serveHeaders } from "../app/security_headers.ts";
import { SERVE_FILES } from "../app/serve_files.ts";
import { BUILD_MARKER } from "../scripts/static_sites.ts";
import { test, expect } from "./fixtures";
import { startWrangler, type WranglerDev } from "./wrangler_dev";

const EDITOR_PORT = 4179;
const SANDBOX_PORT = 4180;
const SERVE_PORT = 4181;
const deployment = DEPLOYMENTS[0]!;
const servers: WranglerDev[] = [];

interface Answer {
    status: number;
    headers: IncomingHttpHeaders;
    body: string;
}

/** A request with the path sent exactly as written: nothing resolves ".." first */
function send(port: number, file: string, method = "GET"): Promise<Answer> {
    return new Promise((resolve, reject) => {
        httpRequest({ host: "127.0.0.1", port, path: file, method }, (response) => {
            let body = "";
            response.setEncoding("utf8");
            response.on("data", (data) => (body += data));
            response.on("end", () => resolve({ status: response.statusCode!, headers: response.headers, body }));
        }).on("error", reject).end();
    });
}

function files(directory: string, prefix = ""): string[] {
    return readdirSync(directory + prefix).flatMap((name) => {
        const file = `${prefix}/${name}`;
        return statSync(directory + file).isDirectory() ? files(directory, file) : [file];
    });
}

/** Fails unless the answer has exactly these values: a second rule would add to them */
function expectHeaders(answer: Answer, headers: Record<string, string>, label: string) {
    for (const [name, value] of Object.entries(headers)) {
        expect(answer.headers[name.toLowerCase()], `${label} ${name}`).toBe(value);
    }
    expect(answer.headers["set-cookie"], label).toBeUndefined();
}

test.beforeAll(async ({}, testInfo) => {
    test.skip(testInfo.project.name !== "built", "needs the built site");
    test.setTimeout(400_000);
    servers.push(
        startWrangler("wrangler.sandbox.jsonc", path.resolve("dist-sandbox"), SANDBOX_PORT),
        startWrangler("wrangler.jsonc", path.resolve("dist-editor"), EDITOR_PORT),
        startWrangler("wrangler.serve.jsonc", path.resolve("dist-serve"), SERVE_PORT));
    for (const port of [SANDBOX_PORT, EDITOR_PORT, SERVE_PORT]) {
        await expect.poll(() => send(port, "/").then(() => true, () => false), { timeout: 180_000 }).toBe(true);
    }
});

test.afterAll(() => {
    servers.splice(0).forEach((server) => server.stop());
});

test("wrangler reads every header and redirect rule of the static sites, without a script", () => {
    const [sandbox, editor, serving] = servers.map((server) => server.output());
    expect(sandbox).toContain(`Parsed ${SANDBOX_FILES.size + 2} valid header rules`);
    expect(sandbox).toContain("Parsed 1 valid redirect rule");
    // The security headers, one rule for each file that may be kept, those of the manifest and icons,
    // and those of the syntax-checking workers
    expect(editor).toContain(`Parsed ${readdirSync("dist-editor/assets").length + 1 + Object.keys(APP_FILE_HEADERS).length + CHECK_WORKER_FILES.length} valid header rules`);
    expect(serving).toContain("Parsed 2 valid header rules");
    for (const output of [sandbox!, editor!, serving!]) {
        expect(output).not.toMatch(/invalid (header|redirect) rule/);
        // No script and no binding
        expect(output).not.toContain("env.");
    }
});

test("the static sandbox site serves its files with their headers", async () => {
    for (const file of [...SANDBOX_FILES, BUILD_MARKER]) {
        const answer = await send(SANDBOX_PORT, file);
        expect(answer.status, file).toBe(200);
        expect(answer.body, file).toBe(readFileSync("dist-sandbox" + file, "utf8"));
        expectHeaders(answer, sandboxHeaders(deployment, file), file);
        const head = await send(SANDBOX_PORT, file, "HEAD");
        expect([head.status, head.body], file).toEqual([200, ""]);
        expectHeaders(head, sandboxHeaders(deployment, file), "HEAD " + file);
        expect((await send(SANDBOX_PORT, file, "POST")).status, "POST " + file).toBe(405);
    }
    const root = await send(SANDBOX_PORT, "/");
    expect([root.status, root.headers.location]).toEqual([302, deployment.editor + "/"]);
});

test("the static sandbox site serves nothing else", async () => {
    const others = [
        ...files("dist").filter((file) => !SANDBOX_FILES.has(file)),
        "/version.json", "/_headers", "/_redirects", "/.assetsignore",
        "/editor", "/index", "/sandbox", "/sandbox/", "/sandbox/frame", "/sandbox/preview", "/sandbox/frame.html/",
        "/sandbox/worker.js/", "/SANDBOX/frame.html", "/sandbox/frame.HTML", "/%5Fheaders",
        "/sandbox/../editor.html", "/sandbox/%2e%2e/editor.html", "/sandbox%2f..%2feditor.html", "/..%2f..%2fwrangler.jsonc",
        "/sandbox/%2e%2e%2f_headers", "/dep/%2e%2e/version.json"
    ];
    expect(others).toContain("/config/default.json");
    for (const file of others) {
        expect((await send(SANDBOX_PORT, file)).status, file).toBe(404);
    }
    // Other spellings of a file that is served are sent to its one name, where
    // the headers apply: none of them answers with the file itself
    for (const file of ["/sandbox/%66rame.html", "//sandbox/frame.html", "/sandbox%2fframe.html"]) {
        const answer = await send(SANDBOX_PORT, file);
        expect([404, 307], file).toContain(answer.status);
        expect(answer.body, file).toBe("");
        if (answer.status === 307) {
            expect(answer.headers.location, file).toBe("/sandbox/frame.html");
        }
    }
});

test("the static serving site has its few files, and one page for every other address", async () => {
    for (const file of SERVE_FILES) {
        const answer = await send(SERVE_PORT, file);
        expect(answer.status, file).toBe(200);
        expect(answer.body, file).toBe(readFileSync("dist-serve" + file, "utf8"));
        expectHeaders(answer, serveHeaders(file), file);
        expect(answer.headers["service-worker-allowed"], file).toBe(file === "/__jzed__/worker.js" ? "/" : undefined);
        expect(answer.headers["cross-origin-opener-policy"], file).toBeUndefined();
        // A new release reaches the browser at once
        expect(answer.headers["cache-control"], file).toBe("public, max-age=0, must-revalidate");
        expect((await send(SERVE_PORT, file, "POST")).status, "POST " + file).toBe(405);
    }
    const missing = readFileSync("dist-serve/404.html", "utf8");
    for (const file of ["/", "/index.html", "/some/file.html", "/404", "/__jzed__", "/__jzed__/", "/__jzed__/control", "/__JZED__/control.html", "/_headers",
        "/editor.html", "/sandbox/frame.html", "/serve/404.html", "/%2e%2e/wrangler.jsonc"]) {
        const answer = await send(SERVE_PORT, file);
        expect([answer.status, answer.body], file).toEqual([404, missing]);
        expectHeaders(answer, serveHeaders(file), file);
        expect(answer.headers["content-type"], file).toContain("text/html");
        expect(answer.headers["cache-control"] ?? "", file).not.toMatch(/immutable|max-age=[1-9]/);
    }
    // Another spelling is sent to the plain one, which is not there either
    const spelled = await send(SERVE_PORT, "/..%2f..%2fwrangler.jsonc");
    expect([spelled.status, new URL(spelled.headers.location!, "http://host").pathname, spelled.body]).toEqual([307, "/wrangler.jsonc", ""]);
    expect((await send(SERVE_PORT, "/wrangler.jsonc")).status).toBe(404);
});

test("the static editor site lets the files of assets/ be kept, and nothing else", async () => {
    const assets = files("dist-editor/assets").map((file) => "/assets" + file);
    expect(assets.length).toBeGreaterThan(20);
    for (const file of assets) {
        const answer = await send(EDITOR_PORT, file, "HEAD");
        expect(answer.status, file).toBe(200);
        expect(answer.headers["cache-control"], file).toBe(IMMUTABLE_HEADERS["Cache-Control"]);
        expectHeaders(answer, editorHeaders(deployment), file);
    }
    for (const file of ["/editor", "/", "/config/default.json", "/dep/json5.js", "/ace/ace.js"]) {
        expect((await send(EDITOR_PORT, file)).headers["cache-control"], file).toBe("public, max-age=0, must-revalidate");
    }
    // A "not found" that a browser kept would break the editor for that user
    for (const file of ["/assets/editor-00000000.js", "/assets/", "/assets/config-00000000.json"]) {
        const answer = await send(EDITOR_PORT, file);
        expect(answer.status, file).toBe(404);
        expect(answer.headers["cache-control"] ?? "", file).not.toMatch(/immutable|max-age=[1-9]/);
    }
});

test("the static editor site serves the manifest and icons with their types and cache times", async () => {
    for (const [file, headers] of Object.entries(APP_FILE_HEADERS)) {
        const answer = await send(EDITOR_PORT, file);
        expect(answer.status, file).toBe(200);
        expectHeaders(answer, { ...editorHeaders(deployment), ...headers }, file);
        expect((await send(SANDBOX_PORT, file)).status, "sandbox " + file).toBe(404);
    }
});

test("the static editor site serves the editor with its headers, and nothing of the sandbox's pages", async () => {
    const headers = editorHeaders(deployment);
    for (const file of ["/editor", "/", "/config/default.json", "/dep/json5.js"]) {
        const answer = await send(EDITOR_PORT, file);
        expect(answer.status, file).toBe(200);
        expectHeaders(answer, headers, file);
    }
    // As with the script: the short name, with the query kept
    const long = await send(EDITOR_PORT, "/editor.html?url=x");
    expect([long.status, long.headers.location]).toEqual([307, "/editor?url=x"]);
    expectHeaders(long, headers, "redirect");

    const sandboxOnly = [...SANDBOX_FILES].filter((file) => file.startsWith("/sandbox/"));
    expect(sandboxOnly).toHaveLength(6);
    for (const file of [...sandboxOnly, "/sandbox/frame", "/sandbox/preview", "/%73andbox/frame.html", "/x/../sandbox/worker.js",
        "/_headers", "/missing"]) {
        const answer = await send(EDITOR_PORT, file);
        expect(answer.status, file).toBe(404);
        expect(answer.body, file).toBe("");
    }
});
