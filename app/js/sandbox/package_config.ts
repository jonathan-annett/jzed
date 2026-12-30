/**
 * Cleans the configuration that an installed package, or a project the user
 * trusts, adds to the editor. It may add commands, modes, keys and handlers of
 * its own, but not touch the package manager, stand in for built-in commands,
 * run the ones that only the user should, or change security settings.
 */
import { NEVER_FROM_PROJECT } from "../lib/project_trust.js";
import { isUsable } from "../preferences/schema.ts";
import { canDefineCommand, commandRefusal, isClosedDocument, storePrefix, type CommandFacts } from "./policy.ts";
import { packageOf, type Origin, type Principal } from "./principal.ts";

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The entries that `keep` accepts. "__proto__" never is one. */
function filterEntries(value: unknown, keep: (name: string, value: unknown) => boolean): Json {
    return Object.fromEntries(Object.entries(isObject(value) ? value : {})
        .filter(([name, entry]) => name !== "__proto__" && keep(name, entry)));
}

/** For messages. Not every value can be turned into a string */
function show(value: unknown): string {
    return typeof value === "string" ? value : typeof value;
}

/** Parts of a mode that the editor reads as lists of strings */
const MODE_LISTS = ["extensions", "filenames", "shebangs", "completionTriggers"];

/** Modes that show documents of the editor in which a click runs commands */
const CLOSED_MODES = ["installed-extensions", "command-reference"];

/** Gives the databases in `json` the names under which only their owner can reach them. */
export function renameDatabases(json: Json, owner: Principal): Json {
    return json.databases === undefined ? json : {
        ...json,
        databases: Object.fromEntries(Object.entries(filterEntries(json.databases, () => true))
            .map(([name, schema]) => [storePrefix(owner.id) + name, schema]))
    };
}

/** What is left of `json`, and the names of the settings that were dropped. */
export interface CleanedConfig {
    readonly config: Json;
    readonly dropped: readonly string[];
}

/** Applies the rules above. Changes nothing in `json`, whose relative paths are already absolute. */
export function cleanAddedConfig(
    json: Json,
    origin: Origin & { readonly kind: "package" | "project" },
    factsOf: (command: string) => CommandFacts
): CleanedConfig {
    const dropped: string[] = [];

    /** For filters: keeps, or notes what is dropped */
    function check(ok: boolean, label: string): boolean {
        if (!ok) {
            dropped.push(label);
        }
        return ok;
    }

    const mayRun = (name: string) => commandRefusal(null, name, factsOf(name)) === null;

    /** Commands, keys and handlers, of the document or of one mode */
    function actions(owner: Json, prefix: string): Json {
        const result = { ...owner };
        if (result.commands !== undefined) {
            result.commands = filterEntries(result.commands, (name, command) =>
                check(isObject(command) && canDefineCommand(name, factsOf(name)), `${prefix}commands.${name}`));
        }
        if (result.keys !== undefined) {
            result.keys = filterEntries(result.keys, (name) => check(mayRun(name), `${prefix}keys.${name}`));
        }
        if (result.handlers !== undefined) {
            result.handlers = Object.fromEntries(Object.entries(filterEntries(result.handlers, () => true))
                .map(([event, names]) => [event, (Array.isArray(names) ? names : []).filter((name) =>
                    check(typeof name === "string" && mayRun(name.replace(/^!/, "")), `${prefix}handlers.${event}: ${show(name)}`))]));
        }
        return result;
    }

    const config = actions(filterEntries(json, () => true), "");
    if (config.preferences !== undefined) {
        // One that is not valid would hide the user's own
        config.preferences = filterEntries(config.preferences, (name, value) =>
            check(!NEVER_FROM_PROJECT.includes(name) && isUsable(name, value), "preferences." + name));
    }
    if (config.modes !== undefined) {
        const modes = filterEntries(config.modes, (name, mode) =>
            check(isObject(mode) && !CLOSED_MODES.includes(name), "modes." + name));
        config.modes = Object.fromEntries(Object.entries(modes).map(([name, mode]) => {
            const cleaned = actions(mode as Json, `modes.${name}.`);
            for (const key of MODE_LISTS.filter((key) => cleaned[key] !== undefined)) {
                const list = cleaned[key];
                cleaned[key] = (Array.isArray(list) ? list : []).filter((item) =>
                    check(typeof item === "string" && !(key === "filenames" && isClosedDocument(item)), `modes.${name}.${key}: ${show(item)}`));
            }
            if (cleaned.preferences !== undefined) {
                cleaned.preferences = filterEntries(cleaned.preferences, (preference, value) =>
                    check(!NEVER_FROM_PROJECT.includes(preference) && isUsable(preference, value), `modes.${name}.preferences.${preference}`));
            }
            if (cleaned.highlighter !== undefined && typeof cleaned.highlighter !== "string") {
                delete cleaned.highlighter;
            }
            return [name, cleaned];
        }));
    }
    if (origin.kind === "package") {
        // Otherwise two packages could bring each other back after an uninstall
        if (config.packages !== undefined) {
            dropped.push("packages");
            delete config.packages;
        }
        if (config.imports !== undefined) {
            config.imports = (Array.isArray(config.imports) ? config.imports : []).filter((file) =>
                check(typeof file === "string" && !file.includes("..") &&
                    (packageOf(file) === origin.id || file.startsWith("/default/")), "imports: " + show(file)));
        }
    }
    return { config, dropped };
}
