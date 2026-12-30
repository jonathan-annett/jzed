/**
 * Decides, by host name, what is served and with which security headers. Pure.
 * Used by the dev and preview servers (`vite.config.ts`) only: in production
 * the origins are separate static sites, and what each folder holds and
 * its `_headers` file decide the same things. The headers
 * themselves are in `security_headers.ts`, the files of the sandbox in
 * `sandbox_files.ts` and those of the serving site in `serve_files.ts`.
 */
import { DEPLOYMENTS, roleOf, type Deployment } from "./deployment.ts";
import { SANDBOX_FILES } from "./sandbox_files.ts";
import { COMMON_HEADERS, editorHeaders, sandboxHeaders, serveHeaders } from "./security_headers.ts";
import { MISSING_PAGE, SERVE_FILES } from "./serve_files.ts";

/** What to do with a request. */
export type Decision =
    /** Serve the static file at `path`, with these headers added. */
    | { readonly kind: "asset"; readonly path: string; readonly headers: Readonly<Record<string, string>> }
    /** Serve the file at `path` of the serving site, which is a folder of its own. */
    | { readonly kind: "serve"; readonly path: string; readonly status: 200 | 404; readonly headers: Readonly<Record<string, string>> }
    | { readonly kind: "redirect"; readonly location: string; readonly headers: Readonly<Record<string, string>> }
    | { readonly kind: "refuse"; readonly status: 404 | 405; readonly headers: Readonly<Record<string, string>> };

/** Routes a request. `deployments` is a parameter for tests only. */
export function route(address: string, method: string, deployments: readonly Deployment[] = DEPLOYMENTS): Decision {
    const url = new URL(address);
    const role = roleOf(url.origin, deployments);
    const readOnly = method === "GET" || method === "HEAD";

    if (role?.kind === "editor") {
        const headers = editorHeaders(role.deployment, url.pathname);
        if (!readOnly) {
            return { kind: "refuse", status: 405, headers };
        }
        // Decoded, as the asset server decodes too
        return isOtherSitesPath(url.pathname) ?
            { kind: "refuse", status: 404, headers } :
            { kind: "asset", path: url.pathname, headers };
    }
    if (role?.kind === "sandbox") {
        const { deployment } = role;
        const headers = sandboxHeaders(deployment, url.pathname);
        if (SANDBOX_FILES.has(url.pathname)) {
            return readOnly ? { kind: "asset", path: url.pathname, headers } : { kind: "refuse", status: 405, headers };
        }
        // Somebody who typed the address wants the editor. Nothing else is here
        return readOnly && url.pathname === "/" ?
            { kind: "redirect", location: deployment.editor + "/", headers } :
            { kind: "refuse", status: 404, headers };
    }

    if (role?.kind === "serve") {
        const headers = serveHeaders(url.pathname);
        if (!readOnly) {
            return { kind: "refuse", status: 405, headers };
        }
        return SERVE_FILES.has(url.pathname) ?
            { kind: "serve", path: url.pathname, status: 200, headers } :
            { kind: "serve", path: MISSING_PAGE, status: 404, headers };
    }

    // *.workers.dev, preview and http:// addresses: never an editor of their own,
    // which would have its own storage and no sandbox
    const canonical = deployments[0];
    if (!canonical) {
        return { kind: "refuse", status: 404, headers: COMMON_HEADERS };
    }
    const known = deployments.find((deployment) =>
        [deployment.editor, deployment.sandbox].some((origin) => new URL(origin).host === url.host));
    const target = known ? "https://" + url.host : canonical.editor;
    return { kind: "redirect", location: target + url.pathname + url.search, headers: COMMON_HEADERS };
}

/** The built site and `app/` hold the files of the other two sites in folders of these names. */
function isOtherSitesPath(pathname: string): boolean {
    let path: string;
    try {
        path = decodeURIComponent(pathname);
    } catch {
        return true;
    }
    return /^\/+(sandbox|serve)(\/|$)/i.test(path.replace(/\\/g, "/"));
}
