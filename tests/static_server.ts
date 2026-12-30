/**
 * The three static sites as they would be hosted, for the end-to-end tests of
 * the Playwright project "static": each served by its own `wrangler dev`, with
 * its real configuration file and no script, its headers coming from its
 * `_headers` file.
 *
 * All host names must be on one port (see `app/deployment.ts`), which one
 * `wrangler dev` cannot do for several Workers. So a small proxy on that port picks
 * the server by host name and passes everything through unchanged.
 *
 * The sites are made from `dist/` by the build's own functions, into a
 * temporary folder, for the local addresses instead of the production ones.
 * One difference follows: `_redirects` takes only https destinations, so the
 * redirect from the sandbox's root to the editor does not exist here.
 * `static_sites.spec.ts` checks it with the production files.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeEditorSite, writeSandboxSite, writeServeSite } from "../scripts/static_sites.ts";
import { startWrangler } from "./wrangler_dev.ts";

const PORT = Number(process.argv[2]);
const EDITOR_PORT = PORT + 1;
const SANDBOX_PORT = PORT + 2;
// Not the next one: static_sites.spec.ts and release.spec.ts use those
const SERVE_PORT = PORT + 7;
const root = path.resolve(import.meta.dirname, "..");
const deployment = { editor: `http://localhost:${PORT}`, sandbox: `http://sandbox.localhost:${PORT}` };

const temporary = mkdtempSync(path.join(tmpdir(), "jzed-static-"));
const editor = path.join(temporary, "editor");
const sandbox = path.join(temporary, "sandbox");
writeEditorSite(path.join(root, "dist"), editor, deployment);
writeSandboxSite(path.join(root, "dist"), sandbox, deployment);
const served = path.join(temporary, "serve");
writeServeSite(path.join(root, "dist"), served);

async function serve(config: string, assets: string, port: number): Promise<void> {
    // In this process's group, which Playwright ends as a whole
    const server = startWrangler(path.join(root, config), assets, port, false);
    server.process.on("exit", (code) => {
        console.error(`wrangler dev ended (${code}):\n${server.output()}`);
        // The other servers must not stay behind on its port
        end();
    });
    while (!(await fetch(`http://127.0.0.1:${port}/`, { redirect: "manual" }).catch(() => null))) {
        await new Promise((resolve) => setTimeout(resolve, 200));
    }
}
/** Removes the folders and ends the whole process group, `wrangler dev` included */
function end(): void {
    rmSync(temporary, { recursive: true, force: true });
    process.kill(0, "SIGKILL");
}
process.on("SIGTERM", end);
// One after the other: started together, they can pick the same internal port
await serve("wrangler.jsonc", editor, EDITOR_PORT);
await serve("wrangler.sandbox.jsonc", sandbox, SANDBOX_PORT);
await serve("wrangler.serve.jsonc", served, SERVE_PORT);

createServer((incoming, outgoing) => {
    const host = incoming.headers.host ?? "";
    const port = host === `localhost:${PORT}` ? EDITOR_PORT : host === `sandbox.localhost:${PORT}` ? SANDBOX_PORT :
        // As the wildcard route does, whatever comes before it
        host.endsWith(`-static.localhost:${PORT}`) ? SERVE_PORT : null;
    if (!port) {
        outgoing.writeHead(421).end();
        return;
    }
    const upstream = request(
        { host: "127.0.0.1", port, method: incoming.method, path: incoming.url, headers: incoming.headers },
        (response) => {
            outgoing.writeHead(response.statusCode!, response.rawHeaders);
            response.pipe(outgoing);
        });
    upstream.on("error", () => outgoing.destroy());
    incoming.pipe(upstream);
}).listen(PORT, "localhost");
