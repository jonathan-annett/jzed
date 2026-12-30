/**
 * The files of the serving site: the whole of what the host of a served project
 * may answer itself. Everything else on that host comes from the project,
 * through the service worker. Read by the control page and the worker, by the
 * headers (`security_headers.ts`), the routing and the build
 * (`scripts/static_sites.ts`). See docs/static-server.md.
 */

/** The top folder that is ours. A project's folder of that name cannot be served. */
export const SERVE_FOLDER = "__jzed__";

/** The server tab: it holds the connection to the editor. */
export const CONTROL_PAGE = "/__jzed__/control.html";
export const CONTROL_SCRIPT = "/__jzed__/control.js";
export const CONTROL_STYLE = "/__jzed__/control.css";
/** The service worker, which answers for the whole host. */
export const SERVE_WORKER = "/__jzed__/worker.js";
/** What the host itself answers for every address that it has no file for. */
export const MISSING_PAGE = "/404.html";
export const MISSING_SCRIPT = "/__jzed__/missing.js";
/** Says which build is served. */
export const SERVE_BUILD_MARKER = "/__jzed__/build.txt";

/** Every file of the serving site. */
export const SERVE_FILES: ReadonlySet<string> = new Set([
    CONTROL_PAGE, CONTROL_SCRIPT, CONTROL_STYLE, SERVE_WORKER, MISSING_PAGE, MISSING_SCRIPT, SERVE_BUILD_MARKER
]);
