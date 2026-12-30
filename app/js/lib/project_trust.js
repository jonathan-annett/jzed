/**
 * The project trust rule.
 *
 * A project's own /zedconfig.json is written by whoever can write to the
 * project. This module decides how much of it is applied. It is THE place
 * that says what a project may configure:
 *
 * - Built-in projects ("config:", the user's own configuration, and
 *   "manual:", shipped with the editor): everything except the settings in
 *   NEVER_FROM_PROJECT.
 * - A project the user has trusted: as above, and in addition no command may
 *   name a script outside the configuration filesystem, and "packages" may
 *   only name packages that are already installed (checked in config.js).
 * - A shared session ("aceedit:"): always untrusted, whatever is stored. Any
 *   participant can change its zedconfig.json a minute after it was trusted.
 * - A browser project ("browser:", or "zip:" for one of the first version):
 *   untrusted until the user trusts it, like a folder. Its files change only by
 *   the user's own edits in this browser. A zip with other contents becomes another project, with a new address, and removing a
 *   project ends its trust.
 * - Any other project (untrusted, the default): only UNTRUSTED_PREFERENCES
 *   and file extension mappings (see filterUntrusted). Everything else is
 *   ignored: imports, packages, commands, handlers, keys, databases, themes,
 *   all other preferences and all other mode settings.
 *
 * Trust decisions are kept in localStorage. Sandboxed extension code runs on
 * another origin, and no zed/* call writes it.
 */
import { SESSION_SCHEME } from "../fs/session_address.ts";
import { untrustedChecks, USER_ONLY } from "../preferences/schema.ts";

var STORAGE_KEY = "zedTrustedProjects";

/**
 * Security settings: never read from a project's configuration, trusted or
 * not, and not settable through the sandbox API. In the schema of the
 * preferences they are the ones with a `risk`.
 */
export var NEVER_FROM_PROJECT = USER_ONLY;

/**
 * The preferences an untrusted project may set, each with the test its value
 * must pass. Nothing is applied that is not listed here. In the schema they are
 * the ones marked `untrustedProject`.
 */
export var UNTRUSTED_PREFERENCES = untrustedChecks();

// An extension to map to a mode, or with "!" in front, to unmap
var EXTENSION = /^!?[A-Za-z0-9_+\-][A-Za-z0-9_+\-.]{0,31}$/;

export function isBuiltinProject(url) {
    return url.indexOf("config:") === 0 || url.indexOf("manual:") === 0;
}

/** Whether the user may trust this project at all */
export function canBeTrusted(url) {
    return url.indexOf(SESSION_SCHEME) !== 0;
}

function trustedProjects() {
    try {
        var projects = JSON.parse(localStorage.getItem(STORAGE_KEY));
        return isObject(projects) ? projects : {};
    } catch (e) {
        return {};
    }
}

export function isProjectTrusted(url) {
    if (!url || !canBeTrusted(url)) {
        return false;
    }
    return isBuiltinProject(url) || (Object.prototype.hasOwnProperty.call(trustedProjects(), url) && trustedProjects()[url] === true);
}

export function setProjectTrusted(url, trusted) {
    var projects = trustedProjects();
    if (trusted && canBeTrusted(url)) {
        projects[url] = true;
    } else {
        delete projects[url];
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(projects));
}

export var TRUST_STORAGE_KEY = STORAGE_KEY;

function isObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isEmpty(value) {
    return value === null || value === undefined || (typeof value === "object" && Object.keys(value).length === 0);
}

/**
 * The allowed part of an untrusted project's configuration, built from
 * nothing: only what is copied here has any effect.
 *
 * Returns:
 *   preferences: {name: value} from UNTRUSTED_PREFERENCES
 *   extensions: {modeName: [extension, ...]}. config.js applies these only to
 *               shipped file type modes, after loading the user's own config.
 *   ignored: names of the settings that were left out
 */
export function filterUntrusted(json) {
    var preferences = {};
    var extensions = {};
    var ignored = [];

    Object.keys(isObject(json) ? json : {}).forEach(function(section) {
        var value = json[section];
        if (section === "preferences" && isObject(value)) {
            Object.keys(value).forEach(function(name) {
                if (Object.prototype.hasOwnProperty.call(UNTRUSTED_PREFERENCES, name) && UNTRUSTED_PREFERENCES[name](value[name])) {
                    preferences[name] = value[name];
                } else {
                    ignored.push("preferences." + name);
                }
            });
        } else if (section === "modes" && isObject(value)) {
            Object.keys(value).forEach(function(modeName) {
                var mode = value[modeName];
                if (!isObject(mode)) {
                    return ignored.push("modes." + modeName);
                }
                Object.keys(mode).forEach(function(key) {
                    var list = mode[key];
                    var valid = key === "extensions" && Array.isArray(list) && list.length <= 50 &&
                        list.every(function(extension) {
                            return typeof extension === "string" && EXTENSION.test(extension);
                        });
                    if (valid) {
                        extensions[modeName] = list.slice();
                    } else if (!isEmpty(list)) {
                        ignored.push("modes." + modeName + "." + key);
                    }
                });
            });
        } else if (!isEmpty(value)) {
            ignored.push(section);
        }
    });

    return {
        preferences: preferences,
        extensions: extensions,
        ignored: ignored
    };
}

/** Is this a path in the configuration filesystem (shipped or installed)? */
function isConfigPath(scriptUrl) {
    return typeof scriptUrl === "string" && scriptUrl.charAt(0) === "/";
}

/**
 * Removes from a trusted (or built-in) project's configuration what no
 * project may set. Changes nothing in `json`.
 */
export function filterTrusted(json, builtin) {
    var ignored = [];
    var result = copy(isObject(json) ? json : {});

    function copy(object) {
        var clone = {};
        Object.keys(object).forEach(function(key) {
            if (key !== "__proto__") {
                clone[key] = object[key];
            }
        });
        return clone;
    }

    function dropForeignScripts(owner, label) {
        if (!isObject(owner.commands)) {
            return;
        }
        var commands = copy(owner.commands);
        Object.keys(commands).forEach(function(name) {
            var command = commands[name];
            if (!isObject(command) || (command.scriptUrl !== undefined && !isConfigPath(command.scriptUrl))) {
                delete commands[name];
                ignored.push(label + "commands." + name + " (script outside the configuration)");
            }
        });
        owner.commands = commands;
    }

    if (isObject(result.preferences)) {
        result.preferences = copy(result.preferences);
        NEVER_FROM_PROJECT.forEach(function(name) {
            if (result.preferences[name] !== undefined) {
                delete result.preferences[name];
                ignored.push("preferences." + name);
            }
        });
    }

    // The user's own configuration may use remote scripts if the user's
    // allowRemoteScripts preference says so: sandbox.web.js checks that
    if (!builtin) {
        dropForeignScripts(result, "");
        if (isObject(result.modes)) {
            result.modes = copy(result.modes);
            Object.keys(result.modes).forEach(function(modeName) {
                if (isObject(result.modes[modeName])) {
                    result.modes[modeName] = copy(result.modes[modeName]);
                    dropForeignScripts(result.modes[modeName], "modes." + modeName + ".");
                }
            });
        }
    }

    return {
        config: result,
        ignored: ignored
    };
}
