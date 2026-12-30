import { cpSync, createReadStream, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import path from "node:path";
import { build, defineConfig, type Connect, type Plugin } from "vite";
import { JAVASCRIPT_CHECKER } from "./app/ace_files.ts";
import { route } from "./app/routing.ts";
import { SERVE_BUILD_MARKER, SERVE_FILES } from "./app/serve_files.ts";
import { aceFiles, aceSource } from "./scripts/ace_source.ts";
import { firstLoad } from "./scripts/first_load.ts";
import { writeStaticSites } from "./scripts/static_sites.ts";

const appDir = path.resolve(import.meta.dirname, "app");
const outDir = path.resolve(import.meta.dirname, "dist");

/**
 * Parts of app/ that must reach the browser byte for byte: data the editor
 * fetches at run time (configuration, manual), the pages of the sandbox origin,
 * the sandbox worker with its RequireJS, and the classic scripts that define globals (ACE,
 * jQuery, Underscore, JSON5). ACE comes from its package, as `ace/`, and only
 * the files listed in `app/ace_files.ts`. The dev server serves them untransformed and the
 * build copies them. Everything else is reached through imports and bundled.
 * For the editor page the build also packs the classic scripts and the
 * configuration (`scripts/first_load.ts`).
 */
const staticDirs = ["config", "css", "img", "manual", "open"];
const staticFiles = [
    "sandbox/frame.html",
    "sandbox/preview.css",
    "sandbox/preview.html",
    "sandbox/worker.js",
    JAVASCRIPT_CHECKER,
    "checkers/LICENSES.txt",
    // For the libraries in the bundle that is loaded with a shared session
    "js/session/LICENSES.txt",
    // The same for zip projects
    "js/zip/LICENSES.txt",
    "dep/json5.js",
    "dep/jquery.js",
    "dep/jquery-binary-ajax.js",
    "dep/jquery.caret.js",
    "dep/jquery-ui.js",
    "dep/jquery.dynatree.min.js",
    "dep/require.js",
    "dep/underscore-min.js",
    "Icon.png",
    "Icon16.png",
    "Icon48.png",
    // Asked for by a browser that shows a file which is not a page, such as
    // version.json: a missing one would be an error in the console
    "favicon.ico",
    // What makes the editor installable; its icons are in img/app/
    "manifest.webmanifest",
    // Site root: forwards to editor.html so a bare host name opens the editor
    "index.html"
];

/** Scripts of the sandbox origin's pages, built from TypeScript on their own */
const sandboxScripts = ["sandbox/frame", "sandbox/preview"];

/**
 * Bundles a script of another origin than the editor's into a classic script.
 * Not part of the editor's build, which would share files between the origins.
 */
async function buildScript(name: string): Promise<string> {
    const result = await build({
        configFile: false,
        root: appDir,
        logLevel: "warn",
        publicDir: false,
        build: {
            write: false,
            rollupOptions: {
                input: path.join(appDir, name + ".ts"),
                output: { format: "iife" }
            }
        }
    });
    const chunk = [result].flat().flatMap((part) => "output" in part ? part.output : [])[0];
    if (chunk?.type !== "chunk") {
        throw new Error("No output for " + name);
    }
    return chunk.code;
}

/** A file of the serving site, from `app/serve/`: its pages as they are, its scripts bundled */
async function serveSiteFile(file: string): Promise<string> {
    const name = path.basename(file);
    return file === SERVE_BUILD_MARKER ? "development\n" :
        name.endsWith(".js") ? buildScript("serve/" + name.slice(0, -3)) :
        readFileSync(path.join(appDir, "serve", name), "utf8");
}

/** The same routing by host name, and the same headers, as in production */
function routing(): Plugin {
    const middleware = (serveFile: (file: string) => Promise<string>): Connect.NextHandleFunction => (req, res, next) => {
        // Host names are "localhost", "sandbox.localhost" and "<label>-static.localhost", on the port in use
        const decision = route(`http://${req.headers.host ?? "localhost"}${req.url ?? "/"}`, req.method ?? "GET");
        for (const [name, value] of Object.entries(decision.headers)) {
            res.setHeader(name, value);
        }
        if (decision.kind === "redirect") {
            res.writeHead(302, { Location: decision.location }).end();
        } else if (decision.kind === "refuse") {
            res.writeHead(decision.status).end();
        } else if (decision.kind === "serve") {
            serveFile(decision.path).then((content) => {
                res.writeHead(decision.status, { "Content-Type": mimeTypes[path.extname(decision.path)]!, "Cache-Control": "no-cache" });
                res.end(req.method === "HEAD" ? undefined : content);
            }, next);
        } else {
            next();
        }
    };
    return {
        name: "zed-routing",
        configureServer(server) {
            server.middlewares.use(middleware(serveSiteFile));
        },
        configurePreviewServer(server) {
            server.middlewares.use(middleware(async (file) => readFileSync(path.join(outDir + "-serve", file), "utf8")));
        }
    };
}

const mimeTypes: Record<string, string> = {
    ".css": "text/css; charset=utf-8",
    ".gif": "image/gif",
    ".html": "text/html; charset=utf-8",
    ".ico": "image/x-icon",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".txt": "text/plain; charset=utf-8",
    ".webmanifest": "application/manifest+json"
};

/** Git metadata of the submodules is never published */
function isHidden(file: string) {
    return file.split(/[\\/]/).some((part) => part.startsWith(".git"));
}

function staticFile(url: string): string | null {
    const [pathname = "", query = ""] = url.split("?");
    // `import x from "../config/...?raw"` is a module, not the file itself
    if (/(^|&)(raw|import)(&|=|$)/.test(query)) {
        return null;
    }
    let relative: string;
    try {
        relative = path.posix.normalize(decodeURIComponent(pathname)).replace(/^\/+/, "");
    } catch {
        return null;
    }
    if (relative.startsWith("ace/")) {
        // One that is not listed gets an address where there is nothing
        return aceSource(relative) ?? path.join(appDir, relative);
    }
    // No backslashes: on Windows they would be separators that normalize missed
    const listed = staticFiles.includes(relative) || staticDirs.includes(relative.split("/")[0]!);
    return listed && !relative.includes("\\") ? path.join(appDir, relative) : null;
}

function serveFile(file: string, res: ServerResponse): boolean {
    const stats = statSync(file, { throwIfNoEntry: false });
    if (!stats?.isFile()) {
        return false;
    }
    res.writeHead(200, {
        "Content-Type": mimeTypes[path.extname(file)] ?? "application/octet-stream",
        "Content-Length": stats.size,
        "Cache-Control": "no-cache"
    });
    createReadStream(file).pipe(res);
    return true;
}

function staticApp(): Plugin {
    return {
        name: "zed-static-files",
        configureServer(server) {
            server.middlewares.use((req, res, next) => {
                const script = sandboxScripts.find((name) => req.url === `/${name}.js`);
                if (script) {
                    buildScript(script).then((code) => {
                        res.writeHead(200, { "Content-Type": mimeTypes[".js"]!, "Cache-Control": "no-cache" }).end(code);
                    }, next);
                    return;
                }
                const file = staticFile(req.url ?? "");
                if (!file) {
                    return next();
                }
                // A missing static file is a 404: it must not fall through to
                // Vite, which would look for it elsewhere
                if (isHidden(path.relative(appDir, file)) || !serveFile(file, res)) {
                    res.writeHead(404).end();
                }
            });
        },
        async writeBundle() {
            for (const name of sandboxScripts) {
                const file = path.join(outDir, name + ".js");
                mkdirSync(path.dirname(file), { recursive: true });
                writeFileSync(file, await buildScript(name));
            }
            for (const name of SERVE_FILES) {
                const file = path.join(outDir, "serve", name);
                mkdirSync(path.dirname(file), { recursive: true });
                writeFileSync(file, await serveSiteFile(name));
            }
            for (const entry of [...staticDirs, ...staticFiles]) {
                cpSync(path.join(appDir, entry), path.join(outDir, entry), {
                    recursive: true,
                    dereference: true,
                    filter: (source) => !isHidden(path.relative(appDir, source))
                });
            }
            for (const [name, source] of aceFiles()) {
                const file = path.join(outDir, "ace", name);
                mkdirSync(path.dirname(file), { recursive: true });
                cpSync(source, file);
            }
            // dist-sandbox/, dist-serve/ and dist-editor/, for hosting without a script
            writeStaticSites(outDir);
        }
    };
}

function openEditorAtRoot(): Plugin {
    const redirect: Connect.NextHandleFunction = (req, res, next) => {
        if (req.url === "/" || req.url?.startsWith("/?")) {
            res.writeHead(302, { Location: "/editor.html" + req.url.slice(1) });
            res.end();
            return;
        }
        next();
    };
    return {
        name: "zed-root-redirect",
        configureServer(server) {
            server.middlewares.use(redirect);
        },
        configurePreviewServer(server) {
            server.middlewares.use(redirect);
        }
    };
}

export default defineConfig({
    root: appDir,
    // Relative URLs, so the built site can be hosted in a subdirectory
    base: "./",
    publicDir: false,
    // No SPA fallback: a missing file must be a 404, because the union
    // filesystem relies on that to fall through to the next layer.
    appType: "mpa",
    plugins: [routing(), openEditorAtRoot(), firstLoad(appDir), staticApp()],
    optimizeDeps: { noDiscovery: true, include: [] },
    build: {
        outDir,
        emptyOutDir: true,
        rollupOptions: { input: path.join(appDir, "editor.html") }
    },
    server: {
        host: "localhost",
        port: 5173,
        // Reload by hand, as before: an edit must not reload an open editor
        hmr: false,
        fs: { deny: [".env", ".env.*", "**/.git/**"] }
    },
    preview: {
        host: "localhost",
        port: 4174
    }
});
