/**
 * Where the editor, its extension sandbox and the projects it serves live. THIS IS THE ONE PLACE to
 * change when a domain changes: the editor page, the sandbox frame, the
 * generator of the static sites (`scripts/static_sites.ts`) and the dev server
 * all read it.
 *
 * To run a copy of your own, or to move the sandbox (or the editor) to another
 * domain: change the addresses below and build. Each of the three host names
 * then has to serve its folder of the build over https (`dist-editor/`,
 * `dist-sandbox/`, `dist-serve/`), with the headers of that folder's `_headers`
 * file. There is no server script: all three are static sites.
 *
 * The two must be different origins, and should be different sites
 * (registrable domains), so that the browser also puts them in different
 * processes. An editor on any other address does not run extension code.
 * See docs/sandbox-isolation.md.
 *
 * Served projects (docs/static-server.md) have a host name each: 26
 * random characters and then the `serveSuffix` below. To move them: change it,
 * and the route in wrangler.serve.jsonc to match.
 */

/** One editor address, the origin that runs its extensions, and the host names of served projects. */
export interface Deployment {
    /** Origin of the editor: scheme and host, no trailing slash. */
    readonly editor: string;
    /** Origin of the sandbox. */
    readonly sandbox: string;
    /**
     * What follows the random label in the host name of a served project, with
     * the port if there is one: "-static.example.net" (one level, within the
     * certificate for `*.example.net`) or ".example.net". Same scheme as the
     * editor. Without it, no project can be served.
     */
    readonly serveSuffix?: string;
    /**
     * Origin of the one relay for shared sessions (the session protocol, section 3).
     * From this value come both the entry in the editor's `connect-src`
     * (`relaySource`) and the only server that the session library may contact
     * (`relayFor`). Without it, no session can be joined.
     */
    readonly relay?: string;
}

/** The first entry is the canonical one: unknown host names are sent to it. */
export const DEPLOYMENTS: readonly Deployment[] = [
    { editor: "https://jzed.dev", sandbox: "https://sandbox.jzed.net", serveSuffix: "-static.jzed.net", relay: "https://aceedit.net" }
];

/** Host names for development and tests, on any port, both on the same port. */
const LOCAL_EDITOR = "localhost";
const LOCAL_SANDBOX = "sandbox.localhost";
const LOCAL_SERVE = "-static.localhost";
/** A relay on this computer. Only an editor that is itself at http://localhost gets it: never a `_headers` file */
const LOCAL_RELAY = "http://localhost:8787";

/** 128 random bits in lower-case base32: what a served project's host name starts with. */
const LABEL = /^[a-z2-7]{26}$/;
/** A suffix that leaves the label in the first level of the name, and has a domain of at least one level. */
const SUFFIX = /^(-[a-z0-9]+)*(\.[a-z0-9]+(-+[a-z0-9]+)*)+(:\d{1,5})?$/;

/** A new random label. It says nothing about the project, and is no secret. */
export function newServeLabel(): string {
    const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
    // 26 times 5 bits, taken from one byte each
    return Array.from(crypto.getRandomValues(new Uint8Array(26)), (byte) => alphabet[byte & 31]).join("");
}

/** The origin at which the project with this label is served, or `null` if it cannot be. */
export function serveOriginOf(deployment: Deployment, label: string): string | null {
    const { editor, serveSuffix } = deployment;
    return serveSuffix && SUFFIX.test(serveSuffix) && LABEL.test(label) ?
        `${new URL(editor).protocol}//${label}${serveSuffix}` : null;
}

/** True if `origin` is a served project's: exactly the scheme, a label and the suffix. */
function isServeOrigin(origin: string, deployment: Deployment): boolean {
    const label = origin.slice(origin.indexOf("//") + 2, -(deployment.serveSuffix?.length ?? 0));
    return serveOriginOf(deployment, label) === origin;
}

function localDeployment(origin: string): Deployment | null {
    let url: URL;
    try {
        url = new URL(origin);
    } catch {
        return null;
    }
    if (url.protocol !== "http:" || (url.hostname !== LOCAL_EDITOR && url.hostname !== LOCAL_SANDBOX &&
        !url.hostname.endsWith(LOCAL_SERVE))) {
        return null;
    }
    const port = url.port ? ":" + url.port : "";
    return {
        editor: `http://${LOCAL_EDITOR}${port}`,
        sandbox: `http://${LOCAL_SANDBOX}${port}`,
        serveSuffix: LOCAL_SERVE + port,
        relay: LOCAL_RELAY
    };
}

/** What an origin is used for. */
export interface Role {
    readonly kind: "editor" | "sandbox" | "serve";
    readonly deployment: Deployment;
}

/**
 * The role of `origin`, or `null` if it is not configured. An entry whose two
 * origins are equal counts as not configured: extension code must never run on
 * the editor's own origin. A served project's role needs a label of exactly the
 * right length and alphabet: any other name below the domain has no role.
 */
export function roleOf(origin: string, deployments: readonly Deployment[] = DEPLOYMENTS): Role | null {
    const local = localDeployment(origin);
    for (const deployment of local ? [local, ...deployments] : deployments) {
        if (deployment.editor === deployment.sandbox) {
            continue;
        }
        if (deployment.editor === origin) {
            return { kind: "editor", deployment };
        }
        if (deployment.sandbox === origin) {
            return { kind: "sandbox", deployment };
        }
        if (isServeOrigin(origin, deployment)) {
            return { kind: "serve", deployment };
        }
    }
    return null;
}

/** The sandbox origin for an editor served from `origin`, or `null`: then extensions do not run. */
export function sandboxOriginFor(origin: string, deployments: readonly Deployment[] = DEPLOYMENTS): string | null {
    const role = roleOf(origin, deployments);
    return role?.kind === "editor" ? role.deployment.sandbox : null;
}

/** The editor origin that a frame served from sandbox origin `origin` answers to, or `null`. */
export function editorOriginFor(origin: string, deployments: readonly Deployment[] = DEPLOYMENTS): string | null {
    const role = roleOf(origin, deployments);
    return role?.kind === "sandbox" ? role.deployment.editor : null;
}

/** The editor origin that the server tab on a served project's origin answers to, or `null`. */
export function editorOriginForServed(origin: string, deployments: readonly Deployment[] = DEPLOYMENTS): string | null {
    const role = roleOf(origin, deployments);
    return role?.kind === "serve" ? role.deployment.editor : null;
}

/** The relay that an editor served from `origin` may use, or `null`. */
export function relayFor(origin: string, deployments: readonly Deployment[] = DEPLOYMENTS): string | null {
    const role = roleOf(origin, deployments);
    return role?.kind === "editor" ? role.deployment.relay ?? null : null;
}

/**
 * The relay as one entry of a `connect-src`: scheme and host, exactly. Anything
 * else in its place, such as a scheme alone or a `*`, stops the build.
 */
export function relaySource(relay: string): string {
    if (!/^(https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+|http:\/\/localhost)(:\d{1,5})?$/.test(relay)) {
        throw new Error("Not the origin of a relay: " + relay);
    }
    return relay.replace(/^http/, "ws");
}

/** The origins of the editor and the sandbox: extension code may not send HTTP requests to them. */
export function ownOrigins(deployments: readonly Deployment[] = DEPLOYMENTS): string[] {
    return deployments.flatMap((deployment) => [deployment.editor, deployment.sandbox]);
}
