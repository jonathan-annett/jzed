/**
 * What extension code may do through `zed/*`: pure decisions, without the
 * editor's services, so that they can be tested on their own. Functions named
 * `...Refusal` return the reason to refuse, or `null` to allow.
 *
 * docs/sandbox-isolation.md lists every method with its rule.
 */
import { NEVER_FROM_PROJECT } from "../lib/project_trust.js";
import { expectation, isUsable, preferenceNamed } from "../preferences/schema.ts";
import { isRestricted, ownerOfPath, PACKAGE_MANAGER, SHIPPED, type Principal } from "./principal.ts";

/* ------------------------------------------------------------------- paths */

/**
 * The normal form of an absolute path, or `null` if it is not one: ".." and
 * backslashes are refused rather than resolved, since nothing needs them.
 */
export function cleanPath(path: string): string | null {
    const parts = path.split("/");
    if (!path.startsWith("/") || parts.includes("..") || /[\\\0]/.test(path)) {
        return null;
    }
    return "/" + parts.filter((part) => part !== "" && part !== ".").join("/");
}

/** Version control data (hooks and settings in it run programs) and credentials. */
const CLOSED_NAMES = new Set([".git", ".hg", ".svn", ".jj", ".ssh", ".aws", ".gnupg", ".kube", ".docker"]);

/** Compares names the way case-insensitive and Windows disks do. */
export function foldName(name: string): string {
    // Characters that HFS+ ignores in names, then the dots and spaces that Windows drops at the end
    const folded = name.normalize("NFKC").replace(/[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g, "")
        .toLowerCase().replace(/[. ]+$/, "").replace(/:.*$/, "");
    // The short name that Windows gives to ".git"
    return /^git~\d+$/.test(folded) ? ".git" : folded;
}

function isClosed(path: string): boolean {
    return path.split("/").some((part) => CLOSED_NAMES.has(foldName(part)));
}

/** Files with which a project configures the editor itself. */
function isProjectControlFile(path: string): boolean {
    return ["/zedconfig.json", "/.zedstate"].includes("/" + path.split("/").filter(Boolean).map(foldName).join("/"));
}

/** Access of extension code, whoever wrote it, to a file of the open project. */
export function projectFileRefusal(path: string, write: boolean): string | null {
    const clean = cleanPath(path);
    if (clean === null) {
        return "Not a path in the project: " + path;
    }
    if (isClosed(clean)) {
        return "Extensions cannot use " + path;
    }
    return write && isProjectControlFile(clean) ? "Extensions cannot change " + path : null;
}

/* ----------------------------------------------------------- configuration */

/** The folder in the configuration where this principal may keep files, or `null`. */
export function dataFolder(caller: Principal): string | null {
    return caller.kind === "package" || caller.kind === "user" ? "/data/" + caller.id.replace(/:/g, "/") + "/" : null;
}

/** Reading a configuration file: everything but the data of others. */
export function configReadRefusal(caller: Principal, path: string): string | null {
    const clean = cleanPath(path);
    if (clean === null) {
        return "Not a path in the configuration: " + path;
    }
    const own = dataFolder(caller);
    return isRestricted(caller) && clean.startsWith("/data/") && !(own && clean.startsWith(own)) ?
        `${path} belongs to another extension` : null;
}

/**
 * Loading a module. Code with special rights must not load files that others
 * can write, or it would hand its rights to them.
 */
export function moduleRefusal(caller: Principal, path: string, isShippedPackage: (id: string) => boolean): string | null {
    const refusal = configReadRefusal(caller, path);
    if (refusal || isRestricted(caller)) {
        return refusal;
    }
    const owner = ownerOfPath(cleanPath(path) as string, isShippedPackage);
    return isRestricted(owner) ? `Code that ships with jZed cannot load ${path}` : null;
}

/** What has to be checked before a configuration file is written. */
export type ConfigWrite =
    | { readonly refused: string }
    /** `content`: compare or clean the content first, with the function of that name below. */
    | { readonly content: "any" | "user.json" | "package.json" };

/**
 * Writing or deleting a configuration file. `inProject` is true when the call
 * is `zed/fs` with the configuration open as the project, where shipped
 * commands also work on the user's own files.
 */
export function configWrite(caller: Principal, path: string, inProject = false): ConfigWrite {
    const clean = cleanPath(path);
    const refused = { refused: `${caller.label} cannot change ${path} in the configuration` };
    if (clean === null) {
        return refused;
    }
    switch (caller.kind) {
        case "packages":
            if (clean === "/user.json") {
                return { content: "user.json" };
            }
            if (clean === "/packages/last.update") {
                return { content: "any" };
            }
            // At least source, user, repository and a file name
            return /^\/packages(\/[^/]+){4,}$/.test(clean) ?
                { content: clean.endsWith("/package.json") ? "package.json" : "any" } : refused;
        case "shipped":
            if (clean === "/user.json") {
                return { content: "user.json" };
            }
            return inProject && !/^\/(default|api|data|packages)([/.]|$)/i.test(clean) && !isProjectControlFile(clean) &&
                clean !== "/user.css" || inProject && /^\/packages\/.+\.js$/.test(clean) ? { content: "any" } : refused;
        default: {
            const own = dataFolder(caller);
            return own && clean.startsWith(own) ? { content: "any" } : refused;
        }
    }
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Equality of JSON values; the order of object keys does not matter. */
export function sameJson(a: unknown, b: unknown): boolean {
    if (Array.isArray(a) && Array.isArray(b)) {
        return a.length === b.length && a.every((item, i) => sameJson(item, b[i]));
    }
    if (isObject(a) && isObject(b)) {
        const keys = Object.keys(a);
        return keys.length === Object.keys(b).length &&
            keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]));
    }
    return a === b;
}

const PACKAGE_URI = /^(gh|bb):[\w.-]+\/[\w.-]+([/:][\w./-]+)?$|^https:\/\/[\w.-]+\/[\w./-]+$/;

function packageListRefusal(before: Json, after: Json): string | null {
    const { packages: old = [], ...oldRest } = before;
    const { packages: next = [], ...nextRest } = after;
    if (!sameJson(oldRest, nextRest)) {
        return "The package manager can only change the list of packages in /user.json";
    }
    if (!Array.isArray(old) || !Array.isArray(next)) {
        return "The list of packages in /user.json is not a list";
    }
    const added = next.filter((uri) => !old.includes(uri));
    const removed = old.filter((uri) => !next.includes(uri));
    if (added.length + removed.length > 1) {
        return "The package manager can add or remove only one package at a time";
    }
    const bad = added.find((uri) => typeof uri !== "string" || !PACKAGE_URI.test(uri) || uri.includes(".."));
    return bad === undefined ? null : "Not a package address: " + JSON.stringify(bad);
}

const SNIPPETS = "Tools:Complete:Snippet";

/** /user.json without anything the snippet manager may write, and without the empty objects it leaves */
function withoutSnippets(json: Json): Json {
    const modes: Json = {};
    for (const [name, mode] of Object.entries(isObject(json.modes) ? json.modes : {})) {
        if (!isObject(mode)) {
            modes[name] = mode;
            continue;
        }
        const rest: Json = { ...mode };
        if (isObject(rest.commands)) {
            const { [SNIPPETS]: _snippets, ...commands } = rest.commands;
            rest.commands = commands;
        }
        if (isObject(rest.handlers) && Array.isArray(rest.handlers.complete)) {
            const complete = rest.handlers.complete.filter((command) => command !== SNIPPETS);
            const { complete: _complete, ...handlers } = rest.handlers;
            rest.handlers = complete.length ? { ...handlers, complete } : handlers;
        }
        for (const part of ["commands", "handlers"]) {
            if (isObject(rest[part]) && Object.keys(rest[part]).length === 0) {
                delete rest[part];
            }
        }
        if (Object.keys(rest).length) {
            modes[name] = rest;
        }
    }
    const { modes: _modes, ...others } = json;
    return Object.keys(modes).length ? { ...others, modes } : others;
}

function snippetCommand(json: Json, mode: string): unknown {
    const modes = isObject(json.modes) ? json.modes : {};
    const settings = Object.hasOwn(modes, mode) ? modes[mode] : undefined;
    return isObject(settings) && isObject(settings.commands) && Object.hasOwn(settings.commands, SNIPPETS) ?
        settings.commands[SNIPPETS] : undefined;
}

function snippetsRefusal(before: Json, after: Json): string | null {
    const refusal = "Extensions can only change snippets in /user.json";
    if (!sameJson(withoutSnippets(before), withoutSnippets(after))) {
        return refusal;
    }
    for (const mode of Object.keys(isObject(after.modes) ? after.modes : {})) {
        const old = snippetCommand(before, mode);
        const next = snippetCommand(after, mode);
        if (next === undefined) {
            continue;
        }
        const { snippets, ...rest } = isObject(next) ? next : { snippets: null };
        const { snippets: _old, ...expected } = isObject(old) ? old :
            { snippets: null, scriptUrl: "/default/command/snippet_completer.js", sandbox: "complete" };
        if (!isObject(snippets) || !Object.values(snippets).every((snippet) => typeof snippet === "string") ||
            !sameJson(rest, expected)) {
            return refusal;
        }
    }
    return null;
}

/**
 * Whether extension code may replace `/user.json` with this. The package
 * manager may add or remove one package, other shipped code (the snippet
 * manager) may change snippets, and nothing else may differ.
 */
export function userJsonRefusal(caller: Principal, before: string, after: string, parse: (text: string) => unknown): string | null {
    let old: unknown;
    let next: unknown;
    try {
        old = parse(before);
        next = parse(after);
    } catch {
        return "/user.json is not valid";
    }
    if (!isObject(old) || !isObject(next)) {
        return "/user.json is not an object";
    }
    switch (caller.kind) {
        case "packages":
            return packageListRefusal(old, next);
        case "shipped":
            return snippetsRefusal(old, next);
        default:
            return "Extensions cannot change /user.json";
    }
}

/** One line of text, whatever a package claims about itself */
function line(value: unknown): string {
    return (["string", "number"].includes(typeof value) ? String(value) : "").replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").slice(0, 500);
}

/**
 * A package describes itself in its `package.json`, and the list of installed
 * packages, with its Uninstall buttons, is built from that. So a package must
 * not name another package's address, forge lines of the list, or name files
 * outside its folder. Returns the content to write; throws if it is no object.
 */
export function cleanPackageJson(path: string, content: string, parse: (text: string) => unknown): string {
    const json = parse(content);
    if (!isObject(json)) {
        throw new Error("package.json is not an object");
    }
    const files = (Array.isArray(json.files) ? json.files : []).filter((file): file is string =>
        typeof file === "string" && file !== "" && cleanPath("/" + file) !== null);
    const cleaned: Json = {
        ...json,
        name: line(json.name),
        version: line(json.version),
        description: line(json.description),
        files: [...new Set(files)].filter((file) => file !== "package.json" && file !== "config.json")
    };
    if (json.uri !== undefined) {
        // While updating, the files are in folders with these endings
        const folder = (cleanPath(path) as string).replace(/\/package\.json$/, "").replace(/\.(update|old)$/, "");
        const [source, user, repository, ...branch] = folder.split("/").slice(2);
        const claimed = cleanPath("/packages/" + (typeof json.uri === "string" ? json.uri : "").replace(/:/g, "/"));
        if (typeof json.uri !== "string" || line(json.uri) !== json.uri || claimed !== folder) {
            cleaned.uri = `${source}:${user}/${repository}` + (branch.length ? ":" + branch.join("/") : "");
        }
    }
    return sameJson(json, cleaned) ? content : JSON.stringify(cleaned, null, 4);
}

/* ------------------------------------------------------------- preferences */

/** Changing one preference in `/user.json`. `value`: the new value, where the caller gives one. */
export function preferenceRefusal(name: string, value?: unknown): string | null {
    if (!/^[A-Za-z][\w.-]{0,99}$/.test(name) || NEVER_FROM_PROJECT.includes(name)) {
        return "Extensions cannot change the preference " + name;
    }
    return value === undefined || isUsable(name, value) ? null :
        `The preference ${name} must be ${expectation(preferenceNamed(name)!)}`;
}

/* --------------------------------------------------------------- documents */

/** Generated documents in which a click runs commands of the editor. */
const CLOSED_DOCUMENTS = /^zed::(zpm|commands|config|start)(::|\||$)/;

/** Whether a mode of a package may take over the document with this name. */
export function isClosedDocument(name: string): boolean {
    return CLOSED_DOCUMENTS.test(name);
}

/** Reading or changing an open document. `inConfig`: the open project is the configuration. */
export function documentRefusal(caller: Principal, name: string, write: boolean, inConfig: boolean): string | null {
    if (!isRestricted(caller)) {
        return null;
    }
    if (name.startsWith("zed::")) {
        return write && isClosedDocument(name) ? "Extensions cannot change " + name : null;
    }
    if (inConfig) {
        const plan = write ? configWrite(caller, name) : null;
        return plan && "refused" in plan ? plan.refused : configReadRefusal(caller, name);
    }
    return projectFileRefusal(name, write);
}

/* ---------------------------------------------------------------- commands */

/** Commands of the package manager and its list, which nobody else may define, bind or run */
const PACKAGE_COMMANDS = /^(Tools:Zpm|Installed Packages):/;

/** Built-in commands that only move, select, edit or show */
const RUNNABLE = /^(Cursor|Edit|Find|Fold|Navigate|Scroll|Select|Split):|^(File:Save|Tools:Index Project)$/;

/** What the policy needs to know about a command. */
export interface CommandFacts {
    /** Built into the editor, rather than defined by configuration. */
    readonly core: boolean;
    readonly userOnly: boolean;
}

/** Running a command by name. `caller` is `null` for handlers and keys that a package or project defines. */
export function commandRefusal(caller: Principal | null, name: string, facts: CommandFacts): string | null {
    const refused = "Only the user can run " + name;
    if (facts.userOnly) {
        return refused;
    }
    if (caller && !isRestricted(caller)) {
        return null;
    }
    return PACKAGE_COMMANDS.test(name) || (facts.core && !RUNNABLE.test(name)) ? refused : null;
}

/** Defining a command by this name in the configuration of a package or project. */
export function canDefineCommand(name: string, facts: CommandFacts): boolean {
    return name !== "__proto__" && !facts.core && !facts.userOnly && !PACKAGE_COMMANDS.test(name);
}

/* ----------------------------------------------------------------- network */

/** From where the package manager downloads without a question of its own. */
const PACKAGE_SOURCES = ["https://raw.githubusercontent.com", "https://bitbucket.org"];

/** What to do about an HTTP request of an extension. */
export type HttpRule = "allow" | "ask" | { readonly refused: string };

/** Methods that `zed/http` offers. */
export type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";

/** `own`: the origins of the editor and its sandbox, which are never answered. */
export function httpRule(caller: Principal, method: HttpMethod, address: string, own: readonly string[]): HttpRule {
    let url: URL;
    try {
        url = new URL(address);
    } catch {
        return { refused: "Not an address: " + address.slice(0, 200) };
    }
    if (url.protocol !== "https:") {
        // The editor's content security policy would stop plain http anyway
        return { refused: "Only https addresses can be used" };
    }
    if (url.username || url.password) {
        return { refused: "An address cannot contain a user name or password" };
    }
    if (own.includes(url.origin)) {
        return { refused: "Extensions cannot send requests to the editor itself" };
    }
    if (caller.kind === "packages" && method === "GET" && PACKAGE_SOURCES.includes(url.origin)) {
        return "allow";
    }
    return "ask";
}

/* --------------------------------------------------------------- databases */

/** The prefix of the stores of a package, a project or the user; "" for Zed's own. */
export function storePrefix(id: string): string {
    return id === SHIPPED.id || id === PACKAGE_MANAGER.id ? "" : id + "/";
}

/**
 * The object store that `name` means to this caller, or `null`. Stores are
 * renamed when their definition is loaded, so nobody can name another's.
 */
export function ownStore(caller: Principal, name: string): string | null {
    if (isRestricted(caller)) {
        return storePrefix(caller.id) + name;
    }
    // Kept by the editor, and reached through zed/symbol
    return name === "_meta" || name === "symbols" || name.includes("/") ? null : name;
}
