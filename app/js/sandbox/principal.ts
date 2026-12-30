/**
 * Who a piece of extension code acts for. The editor decides this, never the
 * sandbox: each sandbox worker belongs to one principal and has a message port
 * of its own, so a request's sender is known from the port it arrives on.
 *
 * The rule: a command that a package or a project defines runs as that package
 * or project, whatever script it names. Any other command runs as the owner of
 * its script. A command that extension code starts through
 * `session.callCommand` runs as the caller, unless the caller ships with Zed.
 */

/** Who defined a command: the configuration document it came from. */
export type Origin =
    /** `/default.json` and what it imports. */
    | { readonly kind: "shipped" }
    /** `/user.json` and other files the user wrote. */
    | { readonly kind: "user" }
    /** An installed package, or a shipped one that has been changed. */
    | { readonly kind: "package"; readonly id: string }
    /** The `/zedconfig.json` of a trusted project. */
    | { readonly kind: "project"; readonly id: string };

/** What a sandbox may do depends on this alone. */
export interface Principal {
    /**
     * - `packages`: the package manager. May write packages.
     * - `shipped`: code that ships with Zed, unchanged.
     * - `user`, `package`, `project`, `remote`: everything else ("restricted").
     */
    readonly kind: "packages" | "shipped" | "user" | "package" | "project" | "remote";
    /** Unique; also the key of stored network permissions. */
    readonly id: string;
    /** How the user is told about it. */
    readonly label: string;
}

/** The package manager, `/default/zpm/`. */
export const PACKAGE_MANAGER: Principal = { kind: "packages", id: "zed:packages", label: "The package manager" };
/** All unchanged code that ships with the editor. */
export const SHIPPED: Principal = { kind: "shipped", id: "zed", label: "jZed" };
/** Scripts that the user wrote in the configuration project. */
export const USER: Principal = { kind: "user", id: "user", label: "A script in your configuration" };

/** Whether hostile code may be behind it, so that the strict rules apply. */
export function isRestricted(principal: Principal): boolean {
    return principal.kind !== "packages" && principal.kind !== "shipped";
}

/** The principal of the package with this id, e.g. "gh/zedapp/snippets". */
export function packagePrincipal(id: string): Principal {
    return { kind: "package", id: "package:" + id, label: "The package " + id };
}

/** The principal of a project the user trusts, by its address. */
export function projectPrincipal(id: string): Principal {
    return { kind: "project", id: "project:" + id, label: "This project's configuration" };
}

/** The principal of a script from another server (`allowRemoteScripts`). */
export function remotePrincipal(address: string): Principal {
    const { origin } = new URL(address);
    return { kind: "remote", id: "remote:" + origin, label: "A script from " + origin };
}

/** Whom the commands and databases of a configuration document belong to. */
export function principalOfOrigin(origin: Origin): Principal {
    switch (origin.kind) {
        case "package":
            return packagePrincipal(origin.id);
        case "project":
            return projectPrincipal(origin.id);
        case "user":
            return USER;
        case "shipped":
            return SHIPPED;
    }
}

/**
 * The id of the package that a configuration path belongs to: source, user and
 * repository, so all parts and branches of a repository are one package.
 * `null` for a path outside `/packages/`.
 */
export function packageOf(path: string): string | null {
    const parts = path.split("/").filter(Boolean);
    return parts[0] === "packages" && parts.length > 1 ? parts.slice(1, 4).join("/") : null;
}

/** The package id for a package address from the configuration, e.g. "gh:user/repo:branch". */
export function packageOfUri(uri: string): string | null {
    return packageOf("/packages/" + uri.replace(/:/g, "/"));
}

/**
 * Who owns a file of the configuration filesystem.
 * `isShippedPackage(id)` must be true only for packages that ship with the
 * editor and of which no file has been replaced.
 */
export function ownerOfPath(path: string, isShippedPackage: (id: string) => boolean): Principal {
    const id = packageOf(path);
    if (id !== null) {
        return isShippedPackage(id) ? SHIPPED : packagePrincipal(id);
    }
    if (path.startsWith("/default/zpm/")) {
        return PACKAGE_MANAGER;
    }
    return path.startsWith("/default/") || path.startsWith("/api/") ? SHIPPED : USER;
}

/** The principal that a command runs as. `script` is an absolute configuration path or an http(s) URL. */
export function principalFor(
    script: string,
    origin: Origin | undefined,
    isShippedPackage: (id: string) => boolean
): Principal {
    if (origin?.kind === "package" || origin?.kind === "project") {
        return principalOfOrigin(origin);
    }
    if (!script.startsWith("/")) {
        return remotePrincipal(script);
    }
    const owner = ownerOfPath(script, isShippedPackage);
    // Only commands known to be Zed's own get the package manager's rights
    return owner.kind === "packages" && origin?.kind !== "shipped" ? USER : owner;
}
