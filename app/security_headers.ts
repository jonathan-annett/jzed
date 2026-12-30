/**
 * The security headers of the editor, the sandbox and the serving site. THIS IS THE ONE PLACE that defines
 * them: the routing (`routing.ts`, used by the dev and preview servers only:
 * in production nothing routes) and the generator of the static sites' `_headers` files
 * (`scripts/static_sites.ts`) both read it.
 *
 * Every directive is explained in docs/sandbox-isolation.md, those of
 * the serving site in docs/static-server.md. The files of a served
 * project are not in here: `serve/answers.ts` makes their headers.
 */
import { CHECK_WORKER_FILES } from "./ace_files.ts";
import { relaySource, type Deployment } from "./deployment.ts";
import { FRAME_PAGE, FRAME_SCRIPT, PREVIEW_PAGE, PREVIEW_SCRIPT, PREVIEW_STYLE, WORKER_SCRIPTS } from "./sandbox_files.ts";
import { SERVE_WORKER } from "./serve_files.ts";

/** Everything a page could otherwise ask permission for. */
const NO_PERMISSIONS = [
    "accelerometer", "autoplay", "camera", "display-capture", "encrypted-media", "fullscreen", "geolocation",
    "gyroscope", "hid", "idle-detection", "local-fonts", "magnetometer", "microphone", "midi", "payment",
    "picture-in-picture", "publickey-credentials-get", "screen-wake-lock", "serial", "usb",
    "xr-spatial-tracking"
].map((feature) => feature + "=()").join(", ");

/** Sent with every answer, of every origin. */
export const COMMON_HEADERS: Readonly<Record<string, string>> = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer"
};

function policy(directives: Record<string, string>): string {
    return Object.entries(directives).map(([name, value]) => `${name} ${value}`).join("; ");
}

/** The policy of the frame that owns the extension workers. Blob workers inherit it. */
export function framePolicy({ editor, sandbox }: Deployment): string {
    return policy({
        "default-src": "'none'",
        "script-src": [FRAME_SCRIPT, ...WORKER_SCRIPTS].map((path) => sandbox + path).join(" ") + " 'unsafe-eval'",
        "worker-src": "blob:",
        "connect-src": "'none'",
        "base-uri": "'none'",
        "form-action": "'none'",
        "frame-ancestors": editor
    });
}

/** The policy of the preview frame: its own script only, and no network. */
export function previewPolicy({ editor, sandbox }: Deployment): string {
    return policy({
        "default-src": "'none'",
        "script-src": sandbox + PREVIEW_SCRIPT,
        "style-src": sandbox + PREVIEW_STYLE + " 'unsafe-inline'",
        "img-src": "data: blob:",
        "media-src": "data: blob:",
        "font-src": "data:",
        "connect-src": "'none'",
        "base-uri": "'none'",
        "form-action": "'none'",
        "frame-ancestors": editor
    });
}

/** The policy of the editor itself. */
export function editorPolicy({ sandbox, relay }: Deployment): string {
    return policy({
        "default-src": "'none'",
        "script-src": "'self'",
        "style-src": "'self' 'unsafe-inline'",
        "img-src": "'self' data: blob:",
        "font-src": "'self' data:",
        // `https:` does not cover a WebSocket. The one relay, by name: never `wss:`
        "connect-src": "'self' https:" + (relay === undefined ? "" : " " + relaySource(relay)),
        "frame-src": sandbox,
        "worker-src": "'self'",
        "manifest-src": "'self'",
        "base-uri": "'none'",
        "form-action": "'none'",
        "frame-ancestors": "'none'"
    });
}

/**
 * For a file whose name changes with its content (the editor's `assets/`).
 * Everything else is revalidated on each load, which is the host's default.
 * Sent only for files that exist: see `scripts/static_sites.ts`.
 */
export const IMMUTABLE_HEADERS: Readonly<Record<string, string>> = {
    "Cache-Control": "public, max-age=31536000, immutable"
};

/**
 * Added for the files that make the editor installable: the web app manifest
 * and the icons it names. Their names do not change with their content, so the
 * manifest is revalidated each time and an icon is kept for a day at most.
 * Sent, like `IMMUTABLE_HEADERS`, only for files that exist.
 */
export const APP_FILE_HEADERS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    "/manifest.webmanifest": {
        "Content-Type": "application/manifest+json",
        "Cache-Control": "public, max-age=0, must-revalidate"
    },
    ...Object.fromEntries(["icon-192", "icon-512", "maskable-192", "maskable-512"]
        .map((name) => [`/img/app/${name}.png`, { "Cache-Control": "public, max-age=86400" }]))
};

/**
 * A second policy for the scripts of the syntax-checking workers, on top of the
 * editor's: a worker has the policies that its script came with, and both must
 * allow a thing. These workers read the document and nothing else, so they get
 * no network, and start no workers of their own.
 */
export const CHECK_WORKER_POLICY = policy({
    "default-src": "'none'",
    "script-src": "'self'",
    "worker-src": "'none'"
});

/** Headers of the file at `path` on the editor's origin. */
export function editorHeaders(deployment: Deployment, path = "/"): Record<string, string> {
    return {
        ...COMMON_HEADERS,
        // Two policies in one header are separated by a comma
        "Content-Security-Policy": editorPolicy(deployment) +
            (CHECK_WORKER_FILES.includes(path) ? ", " + CHECK_WORKER_POLICY : ""),
        // A page of another site that opens the editor is cut off from it, as with "same-origin". A page that the
        // editor opens is not, unless it is opened with "noopener": only the server tab may be opened without
        // (docs/static-server.md, section 4.4; unit/opened_windows.test.ts)
        "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
        "Cross-Origin-Resource-Policy": "same-origin"
    };
}

/** Headers of the file at `path` on the sandbox origin. */
export function sandboxHeaders(deployment: Deployment, path: string): Record<string, string> {
    return {
        ...COMMON_HEADERS,
        "Content-Security-Policy": path === PREVIEW_PAGE ? previewPolicy(deployment) :
            path === FRAME_PAGE ? framePolicy(deployment) :
            "default-src 'none'; frame-ancestors 'none'",
        // The frames have an opaque origin, so even their own files are cross-origin to them
        "Cross-Origin-Resource-Policy": "cross-origin",
        "Permissions-Policy": NO_PERMISSIONS,
        "X-DNS-Prefetch-Control": "off"
    };
}

/**
 * Headers of our own files on the host of a served project, and of its answer
 * for an address without a file. No `Cross-Origin-Opener-Policy`: it would cut
 * the server tab off from the editor that opened it.
 */
export function serveHeaders(path: string): Record<string, string> {
    return {
        ...COMMON_HEADERS,
        "Content-Security-Policy": policy({
            "default-src": "'none'",
            "script-src": "'self'",
            "style-src": "'self'",
            "worker-src": "'self'",
            "base-uri": "'none'",
            "form-action": "'none'",
            "frame-ancestors": "'none'"
        }),
        "Cross-Origin-Resource-Policy": "same-origin",
        "Origin-Agent-Cluster": "?1",
        // The worker may answer for the whole host, though it is in a folder
        ...(path === SERVE_WORKER ? { "Service-Worker-Allowed": "/" } : {})
    };
}
