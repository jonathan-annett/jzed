/**
 * The files of the sandbox origin: the whole of what its host may serve. Read
 * by the editor and the frame (which load them by these paths), by the headers
 * (`security_headers.ts`), by the routing and by the build of the static
 * sandbox site (`scripts/static_sites.ts`).
 */

/** The frame that runs extension code, on the sandbox origin. */
export const FRAME_PAGE = "/sandbox/frame.html";
/** The frame that shows previews, on the sandbox origin. */
export const PREVIEW_PAGE = "/sandbox/preview.html";

/** Scripts that the sandboxed worker imports, in this order. */
export const WORKER_SCRIPTS = [
    "/dep/require.js", "/dep/underscore-min.js", "/dep/json5.js", "/sandbox/worker.js"
] as const;

/** The script of {@link FRAME_PAGE}. */
export const FRAME_SCRIPT = "/sandbox/frame.js";
/** The script of {@link PREVIEW_PAGE}. */
export const PREVIEW_SCRIPT = "/sandbox/preview.js";
/** The style sheet of {@link PREVIEW_PAGE}. */
export const PREVIEW_STYLE = "/sandbox/preview.css";

/** Every file the sandbox host serves. */
export const SANDBOX_FILES: ReadonlySet<string> = new Set([
    FRAME_PAGE, FRAME_SCRIPT, PREVIEW_PAGE, PREVIEW_SCRIPT, PREVIEW_STYLE, ...WORKER_SCRIPTS
]);
