/*global _, chrome, zed */
import path from "./lib/path.js";
import opts from "./lib/options.js";
import { isBuiltinProject, isProjectTrusted, filterTrusted, filterUntrusted } from "./lib/project_trust.js";
import { cleanAddedConfig, renameDatabases } from "./sandbox/package_config.ts";
import { clamp, isUsable, mergePatterns, preferenceNamed, withDefaultsForInvalid } from "./preferences/schema.ts";
import { packageOf, packageOfUri, principalOfOrigin } from "./sandbox/principal.ts";
import "./lib/vim_patch.js";
import { showNotice, clearNotice, describeError } from "./lib/notices.js";
import { mark, markFirst } from "./lib/marks.ts";
import { debug } from "./lib/debug_log.ts";

plugin.consumes = ["eventbus", "command", "sandboxes", "configfs", "local_store", "background"];
plugin.provides = ["config"];
export default plugin;

function plugin(options, imports, register) {

    var eventbus = imports.eventbus;
    var command = imports.command;
    var sandboxes = imports.sandboxes;
    var configfs = imports.configfs;
    var tokenStore = imports.local_store;
    var background = imports.background;

    eventbus.declare("configchanged");
    eventbus.declare("configneedsreloading");

    var minimumConfiguration = {
        imports: [
            "/default.json"],
        databases: {},
        preferences: {},
        modes: {},
        keys: {},
        commands: {},
        handlers: {},
        window_themes: {},
        editor_themes: {},
        packages: []
    };

    var firstLoadDone;
    var firstLoad = new Promise(function(resolve) {
        firstLoadDone = resolve;
    });

    var config = _.extend({}, minimumConfiguration);
    var userConfig = _.extend({}, minimumConfiguration); // Cache of user.json file

    var expandedConfiguration = _.extend({}, config);

    // The project this editor was loaded for: decides how far its
    // zedconfig.json is trusted (see lib/project_trust.js)
    var projectUrl = opts.get("url") || "";
    // What became of the project's zedconfig.json in the last load
    var projectReport = {
        trusted: isProjectTrusted(projectUrl),
        ignored: []
    };
    // The preferences the project sets, as far as it may
    var projectPreferences = {};

    var api = {
        hook: function() {
            // The project picker: a project is opened in this same tab, by
            // another application. This one must not go on acting on the page,
            // which it would by redrawing the menu bar and the file tree
            eventbus.on("urlchanged", function() {
                superseded = true;
                clearWatchers();
            });
            eventbus.on("loadedfilelist", function() {
                loadForFileList();
            });
            eventbus.on("configneedsreloading", function() {
                loadConfiguration("requested");
            });

            eventbus.on("sessionsaved", function(session) {
                if (session.filename === "/zedconfig.json") {
                    loadConfiguration("project-config-saved");
                }
            });
        },
        loadConfiguration: loadConfiguration,
        /** Resolves once a configuration is in force, without loading one */
        whenLoaded: function() {
            return firstLoad;
        },
        getPreference: function(key, session) {
            if (session && session.mode) {
                var mode = session.mode;
                if (mode.preferences[key] !== undefined && isUsable(key, mode.preferences[key])) {
                    return mode.preferences[key];
                }
            }
            return expandedConfiguration.preferences[key];
        },
        /**
         * Sets a preference in /user.json. getPreference gives the new value at
         * once, unless the project overrides it; the rest of the editor follows
         * when the file has been written, by loading the configuration again.
         * Resolves to whether it was saved; if not, the user has been told.
         */
        setPreference: function(key, value) {
            return changeUserPref(key, value);
        },
        /** Takes a preference out of /user.json, so that the default applies again */
        resetPreference: function(key) {
            var preference = preferenceNamed(key);
            return changeUserPref(key, preference && preference.keepOnReset ? preference.default : undefined);
        },
        /** Where the value of a preference comes from: see PreferenceSources */
        getPreferenceSources: function(key) {
            return {
                user: api.getUserPreference(key),
                project: projectPreferences[key],
                effective: expandedConfiguration.preferences[key]
            };
        },
        togglePreference: function(key, session) {
            var newvalue = !api.getPreference(key, session);
            api.setPreference(key, newvalue);
            return newvalue;
        },
        incrementInteger: function(key, amount, session) {
            var newvalue = clamp(key, api.getPreference(key, session) + amount);
            api.setPreference(key, newvalue);
            return newvalue;
        },
        getDatabases: function() {
            return expandedConfiguration.databases;
        },
        getModes: function() {
            return expandedConfiguration.modes;
        },
        getKeys: function() {
            return expandedConfiguration.keys;
        },
        getCommands: function() {
            return expandedConfiguration.commands;
        },
        getPreferences: function() {
            return expandedConfiguration.preferences;
        },
        /**
         * A preference as set in the user's own /user.json only, ignoring
         * the project's zedconfig.json and packages. For settings that an
         * opened project must not be able to switch on.
         */
        getUserPreference: function(key) {
            return userConfig.preferences ? userConfig.preferences[key] : undefined;
        },
        /** {trusted: boolean, ignored: [settings left out of zedconfig.json]} */
        getProjectReport: function() {
            return projectReport;
        },
        /**
         * Which document defined a command (see sandbox/principal.ts), for a
         * command object of the current configuration. `undefined` for others.
         */
        getOrigin: function(commandSpec) {
            return origins.get(commandSpec);
        },
        /** Is this package part of Zed, with none of its files replaced? */
        isShippedPackage: function(id) {
            return shippedPackages.has(id) && !replacedPackages.has(id);
        },
        /** To be called before a file of a package is written or deleted */
        packageChanged: function(id) {
            replacedPackages.add(id);
        },
        getHandlers: function() {
            return expandedConfiguration.handlers;
        },
        getEditorTheme: function(name) {
            return expandedConfiguration.editor_themes[name];
        },
        getEditorThemes: function() {
            return expandedConfiguration.editor_themes;
        },
        getWindowTheme: function(name) {
            return expandedConfiguration.window_themes[name];
        },
        getWindowThemes: function() {
            return expandedConfiguration.window_themes;
        },
        getConfiguration: function() {
            return expandedConfiguration;
        }
    };

    /**
     * This is a super-charged version of _.extend, it recursively merges
     * objects and concatenates arrays (but does not add duplicates).
     * If an array contains a string element starting with "!" that element (without !)
     * will be removed from the merged array if present.
     *
     * This function does not modify either dest or source, it creates a new
     * object
     */
    function superExtend(dest, source) {
        if (_.isArray(dest)) {
            if (!source) {
                return dest;
            }
            var removals = {};
            var newArray = [];
            var el, i;
            for (i = 0; i < dest.length; i++) {
                el = dest[i];
                if (_.isString(el) && el[0] === "!") {
                    removals[el.substring(1)] = true;
                } else {
                    newArray.push(el);
                }
            }
            for (i = 0; i < source.length; i++) {
                el = source[i];
                if (_.isString(el) && el[0] === "!") {
                    var idx = newArray.indexOf(el.substring(1));
                    if (idx !== -1) {
                        // Remove from newArray
                        newArray.splice(idx, 1);
                    }
                } else if (newArray.indexOf(el) === -1 && !removals[el]) {
                    newArray.push(el);
                }
            }
            return newArray;
        } else if (_.isObject(dest)) {
            dest = _.extend({}, dest); // shallow clone
            if (source) {
                for (var p in source) {
                    if (source.hasOwnProperty(p)) {
                        if (dest[p] === undefined) {
                            dest[p] = source[p];
                        } else {
                            dest[p] = superExtend(dest[p], source[p]);
                        }
                    }
                }
            }
            return dest;
        } else {
            return dest !== undefined ? dest : source;
        }
    }

    // ======= ORIGINS =============
    // Commands run with the rights of whoever defined them, so remember which
    // document each one came from: while loading by its place in the
    // configuration, afterwards by the finished object.
    var origins = new WeakMap();
    var pendingOrigins = {};
    var shippedPackages = new Set();
    var replacedPackages = new Set();

    function isAdded(origin) {
        return origin.kind === "package" || origin.kind === "project";
    }

    function forEachCommand(json, fn) {
        function inside(owner, prefix) {
            _.each(owner.commands, function(cmd, name) {
                fn(prefix + name, cmd, name, owner);
            });
        }
        inside(json, "");
        _.each(json.modes, function(mode, modeName) {
            if (mode) {
                inside(mode, modeName + "\n");
            }
        });
    }

    /**
     * Notes `origin` for the commands in `json`, which is about to be merged.
     * Several documents can define parts of one command: it then belongs to
     * the least trusted of them, and never to two packages at once.
     */
    function claimCommands(json, origin) {
        forEachCommand(json, function(key, cmd, name, owner) {
            var old = Object.prototype.hasOwnProperty.call(pendingOrigins, key) ? pendingOrigins[key] : null;
            if (!old || (isAdded(origin) && !isAdded(old)) || (origin.kind === "shipped" && old.kind === "user")) {
                pendingOrigins[key] = origin;
            } else if (isAdded(origin) && (old.kind !== origin.kind || old.id !== origin.id)) {
                console.warn("Ignored the command", name, "of", origin.id + ":", old.id, "defines it too");
                delete owner.commands[name];
            }
        });
    }

    /** Where a configuration file comes from; `importer` is the origin of the file that names it */
    function originOf(path_, importer) {
        var id = packageOf(path_);
        if (id) {
            return api.isShippedPackage(id) ? {
                kind: "shipped"
            } : {
                kind: "package",
                id: id
            };
        }
        if (path_.indexOf("/default") === 0) {
            return {
                kind: "shipped"
            };
        }
        return importer && isAdded(importer) ? importer : {
            kind: "user"
        };
    }

    // ======= WATCHERS =============
    // Setting file watchers (reload config when any of them change)
    var watchers = [];

    function clearWatchers() {
        watchers.forEach(function(watcher) {
            watcher.fs.unwatchFile(watcher.path, watcher.callback);
        });
        watchers = [];
    }

    function watchFile(fs, path, callback) {
        fs.watchFile(path, callback);
        watchers.push({
            fs: fs,
            path: path,
            callback: callback
        });
    }

    /**
     * Merges `documents` ({json, shipped, origin}) into the
     * `pendingConfiguration` variable and then what they import. Mode names
     * defined under /default.json are recorded in `shippedModes`.
     *
     * The first value of a setting wins, and lists grow in the order of the
     * merging, so that order must not depend on which file arrives first: the
     * same files have to give the same configuration in every load. Files are
     * read together, level by level, and merged in the order in which they
     * are named: first all that ships with the editor, then what was added,
     * which so adds to a shipped setting but does not replace it.
     */
    function expandConfiguration(documents, importedPackages, shippedModes, waiting) {
        var reads = [];
        documents.forEach(function(doc) {
            var setts = _.extend({}, doc.json);
            var imports = setts.imports;
            delete setts.imports;
            pendingConfiguration = superExtend(pendingConfiguration, setts);
            if (doc.shipped) {
                _.each(setts.modes, function(mode, name) {
                    shippedModes[name] = true;
                });
            }

            if (setts.packages && setts.packages.length > 0) {
                _.each(setts.packages, function(uri) {
                    if (!importedPackages[uri]) {
                        imports.push("/packages/" + uri.replace(/:/g, '/') + "/config.json");
                        importedPackages[uri] = true;
                    }
                });
            }

            _.each(imports, function(imp) {
                reads.push(readShared(imp).then(function(text) {
                    return {
                        imp: imp,
                        text: text,
                        importer: doc
                    };
                }, function(err) {
                    console.warn("Error loading", imp, err);
                }));
            });
        });
        return Promise.all(reads).then(function(files) {
            files = files.filter(Boolean);
            // The ones that were put off by earlier levels are due first
            var added = (waiting || []).concat(files.filter(function(file) {
                return !isShippedFile(file);
            }));
            var next = files.filter(isShippedFile);
            if (!next.length) {
                next = added;
                added = [];
            }
            if (next.length) {
                return expandConfiguration(next.map(readImport).filter(Boolean), importedPackages, shippedModes, added);
            }
        });
    }

    function isShippedFile(file) {
        return originOf(file.imp, file.importer.origin).kind === "shipped";
    }

    /** A file named in "imports" as a document for expandConfiguration; undefined if it is not valid */
    function readImport(file) {
        var imp = file.imp;
        var json;
        try {
            json = JSON5.parse(file.text);
        } catch (e) {
            console.error("In file", imp, e);
            return;
        }
        var from = originOf(imp, file.importer.origin);
        try {
            resolveRelativePaths(json, imp);
        } catch (e) {
            // Whoever wrote it, it must not take the rest of the
            // configuration down
            console.error("Ignored", imp + ", which is not a valid configuration:", e);
            return;
        }
        if (isAdded(from)) {
            var cleaned = cleanAddedConfig(json, from, command.facts);
            json = cleaned.config;
            if (cleaned.dropped.length) {
                console.warn("Ignored in", imp + ":", cleaned.dropped.join(", "));
            }
        }
        json = renameDatabases(json, principalOfOrigin(from));
        claimCommands(json, from);
        return {
            json: json,
            shipped: file.importer.shipped || imp === "/default.json",
            origin: from
        };
    }

    var prefWrites = Promise.resolve();

    // Changes that are not in the file yet
    var unwritten = [];
    // Changes that the current load may not find in the file when it reads it,
    // and so has to make itself. (Loads run one at a time.)
    var missedByLoad = [];

    /** For checking theme names; undefined while no themes are loaded */
    function themeNames(configuration) {
        var names = {
            editorThemes: Object.keys(configuration.editor_themes || {}),
            windowThemes: Object.keys(configuration.window_themes || {})
        };
        return names.editorThemes.length && names.windowThemes.length ? names : undefined;
    }

    function applyChange(preferences, change) {
        preferences = _.extend({}, preferences);
        if (change.value === undefined) {
            delete preferences[change.key];
        } else {
            preferences[change.key] = change.value;
        }
        return preferences;
    }

    /** The value a user's setting (`undefined`: none) leads to, without a project */
    function effectiveValue(key, value) {
        var preference = preferenceNamed(key);
        if (!preference) {
            return value;
        }
        if (value === undefined || !isUsable(key, value, themeNames(expandedConfiguration))) {
            return preference.notInDefaults && value === undefined ? undefined : preference.default;
        }
        return preference.type === "patterns" ? mergePatterns(value, preference.default) : value;
    }

    /** Makes a change in the configuration in force, unless the project overrides it */
    function applyNow(change) {
        if (projectPreferences[change.key] === undefined) {
            expandedConfiguration.preferences = applyChange(expandedConfiguration.preferences, {
                key: change.key,
                value: effectiveValue(change.key, change.value)
            });
        }
    }

    /** Sets, or with `undefined` removes, one of the user's preferences, now and in /user.json */
    function changeUserPref(key, value) {
        var change = {
            key: key,
            value: value
        };
        unwritten.push(change);
        missedByLoad.push(change);
        config.preferences = applyChange(config.preferences, change);
        userConfig.preferences = applyChange(userConfig.preferences, change);
        applyNow(change);
        return writeUserPref(change).then(function(saved) {
            unwritten.splice(unwritten.indexOf(change), 1);
            if (saved && !unwritten.length) {
                // The watcher would do this, but up to two seconds later. It
                // does not do it again, because the file is read here
                loadConfiguration("preference-saved").catch(function(err) {
                    console.error("Could not load the configuration again", err);
                });
            }
            return saved;
        });
    }

    /**
     * Makes one change in /user.json. The file is read for each change, so
     * that nothing written to it in the meantime (by the user, a package or
     * another window) is undone, and it is not touched if it cannot be read.
     */
    function writeUserPref(change) {
        var key = change.key;
        var result = prefWrites.then(function() {
            return configfs.readFile("/user.json").then(function(text) {
                try {
                    return JSON5.parse(text);
                } catch (e) {
                    // It's important to _still_ save this preference: replace
                    // the broken file, but keep a copy of it
                    console.error("Error parsing /user.json", e);
                    return configfs.writeFile("/user.backup.json", text).then(function() {
                        return {};
                    });
                }
            }, function(err) {
                return err === 404 ? {} : Promise.reject(err);
            }).then(function(json) {
                json.preferences = applyChange(json.preferences, change);
                return configfs.writeFile("/user.json", JSON5.stringify(json, null, 4) + "\n");
            }).then(function() {
                clearNotice("preference:" + key);
                return true;
            });
        }).catch(function(err) {
            console.error("Error during writing config:", err);
            showNotice("preference:" + key, "Could not save the preference " + key + " (" + describeError(err) +
                "). /user.json was not changed.");
            return false;
        });
        prefWrites = result;
        return result;
    }

    // Loads run one at a time and build pendingConfiguration, which replaces
    // expandedConfiguration only when complete. Readers (key bindings,
    // themes) never see a half-built configuration during a reload.
    var pendingConfiguration;
    // Files read ahead of their turn in the current load
    var readAhead = {};

    function readShared(path_) {
        var reading = readAhead[path_];
        delete readAhead[path_];
        if (reading) {
            return reading;
        }
        // The load has listed what browser storage holds. Asking it for every
        // other file as well takes most of the load's time on a slow device
        return storedFiles.has(path_) ? configfs.readFile(path_) : configfs.readShipped(path_);
    }

    /**
     * Finds out which packages are Zed's own: those that the shipped
     * configuration names and that have no file in browser storage.
     */
    function readShippedPackages() {
        readAhead = {
            "/default.json": configfs.readFile("/default.json")
        };
        return Promise.all([
            readAhead["/default.json"].then(JSON5.parse).then(function(json) {
                return json.packages || [];
            }).catch(function(err) {
                console.error("Error reading /default.json", err);
                return [];
            }),
            configfs.listReplaced()
        ]).then(function(results) {
            storedFiles = new Set(results[1]);
            shippedPackages = new Set(results[0].map(packageOfUri));
            replacedPackages = new Set(results[1].map(packageOf).filter(Boolean));
        });
    }
    var storedFiles = new Set();
    var superseded = false;
    var loadQueue = Promise.resolve();

    var loadedOnce = false;
    // /zedconfig.json as the last load read it; undefined if there was none
    var projectFile;

    /** `reason` is for the start-up marks (lib/marks.ts) */
    function loadConfiguration(reason) {
        reason = reason || "requested";
        var result = loadQueue.then(function() {
            mark("config-load", reason);
            return readProjectFile().then(function(text) {
                return readConfiguration(reason, text);
            });
        });
        loadQueue = result.catch(function() {});
        return result;
    }

    /**
     * The file list is what says whether the project has a configuration. A
     * new list is a reason to load only the first time, or if that file has
     * appeared, gone or changed: loading redraws and reruns much.
     */
    function loadForFileList() {
        var result = loadQueue.then(function() {
            return readProjectFile().then(function(text) {
                if (loadedOnce && text === projectFile) {
                    return;
                }
                mark("config-load", "files-listed");
                return readConfiguration("files-listed", text);
            });
        });
        loadQueue = result.catch(function(err) {
            console.error("Could not load the configuration", err);
        });
    }

    /** Resolves to the text of /zedconfig.json, or undefined without one */
    function readProjectFile() {
        var fs = zed.services.fs;
        // Of a shared folder, it counts once somebody has opened it: nothing is asked for unasked
        if (zed.services.goto && zed.getService("goto").getFileCache().indexOf("/zedconfig.json") !== -1 &&
            !(fs.listedOnly && fs.listedOnly("/zedconfig.json"))) {
            return fs.readFile("/zedconfig.json");
        }
        return Promise.resolve(undefined);
    }

    /**
     * Loads config: the user's /user.json and what it imports, plus as much of
     * the project's /zedconfig.json (if there is one) as the project trust
     * rule allows. A trusted project's file is the root the user's settings
     * are merged onto; of an untrusted one, only an allowed subset is laid
     * over the finished configuration.
     */
    function readConfiguration(reason, text) {
        projectFile = text;
        if (text !== undefined) {
            var json = {};
            try {
                json = JSON5.parse(text);
            } catch (e) {
                console.error("Error parsing zedconfig.json", e);
            }
            return prepareProjectConfiguration(json).then(function(project) {
                return loadUserConfiguration(project, reason);
            });
        } else {
            return loadUserConfiguration({
                base: {},
                report: {
                    trusted: isProjectTrusted(projectUrl),
                    ignored: []
                }
            }, reason);
        }
    }

    function prepareProjectConfiguration(json) {
        if (!isProjectTrusted(projectUrl)) {
            var allowed = filterUntrusted(json);
            return Promise.resolve({
                base: {},
                overlay: allowed,
                report: {
                    trusted: false,
                    ignored: allowed.ignored
                }
            });
        }
        var builtin = isBuiltinProject(projectUrl);
        var filtered = filterTrusted(json, builtin);
        var origin = projectUrl.indexOf("manual:") === 0 ? {
            kind: "shipped"
        } : builtin ? {
            kind: "user"
        } : {
            kind: "project",
            id: projectUrl
        };
        var cleaned = builtin ? {
            config: filtered.config,
            dropped: []
        } : cleanAddedConfig(filtered.config, origin, command.facts);
        var project = {
            base: renameDatabases(cleaned.config, principalOfOrigin(origin)),
            origin: origin,
            report: {
                trusted: true,
                ignored: filtered.ignored.concat(cleaned.dropped)
            }
        };
        if (builtin || !_.isArray(project.base.packages)) {
            return Promise.resolve(project);
        }
        // A project must not name a new package source: only packages that
        // are installed already. ("!uri" entries remove a package.)
        return configfs.listFiles().then(function(files) {
            project.base.packages = project.base.packages.filter(function(uri) {
                if (_.isString(uri) && (uri[0] === "!" || isInstalledPackage(uri, files))) {
                    return true;
                }
                project.report.ignored.push("packages: " + uri + " (not installed)");
                return false;
            });
            return project;
        });
    }

    function isInstalledPackage(uri, configFiles) {
        return /^(gh|bb):[\w\-.\/:]+$/.test(uri) && uri.indexOf("..") === -1 &&
            configFiles.indexOf("/packages/" + uri.replace(/:/g, '/') + "/config.json") !== -1;
    }

    /**
     * Applies what an untrusted project may set on top of the user's
     * configuration. Extensions can only be mapped to file type modes that
     * ship with the editor, and not to ones that run a command on a click.
     */
    function applyUntrustedOverlay(overlay, shippedModes, ignored) {
        var preferences = _.extend({}, pendingConfiguration.preferences);
        _.each(overlay.preferences, function(value, name) {
            preferences[name] = name === "gotoExclude" ? superExtend(value, preferences[name]) : value;
        });
        pendingConfiguration.preferences = preferences;

        var modes = _.extend({}, pendingConfiguration.modes);
        _.each(overlay.extensions, function(extensions, modeName) {
            var mode = Object.prototype.hasOwnProperty.call(shippedModes, modeName) && modes[modeName];
            if (!mode || !mode.extensions || !mode.extensions.length || (mode.handlers && mode.handlers.click)) {
                ignored.push("modes." + modeName + ".extensions (not a shipped file type)");
                return;
            }
            _.each(extensions, function(extension) {
                if (extension[0] === "!") {
                    modes[modeName] = _.extend({}, modes[modeName], {
                        extensions: _.without(modes[modeName].extensions, extension.substring(1))
                    });
                    return;
                }
                // Take it away from other modes, so the mapping takes effect
                _.each(modes, function(other, otherName) {
                    var list = other.extensions || [];
                    var has = list.indexOf(extension) !== -1;
                    if (otherName === modeName ? !has : has) {
                        modes[otherName] = _.extend({}, other, {
                            extensions: otherName === modeName ? list.concat(extension) : _.without(list, extension)
                        });
                    }
                });
            });
        });
        pendingConfiguration.modes = modes;
    }

    /**
     * Extend the project config (or the empty object, if not present or not
     * trusted) with config from /user.json from the config project
     */
    function loadUserConfiguration(project, reason) {
        var rootFile = "/user.json";
        var shippedModes = {};
        config = superExtend(project.base, minimumConfiguration);
        pendingConfiguration = _.extend({}, config);
        pendingOrigins = {};
        if (project.origin) {
            claimCommands(project.base, project.origin);
        }
        clearWatchers();
        if (!superseded) {
            watchFile(configfs, rootFile, function() {
                loadConfiguration("user-config-changed");
            });
        }
        missedByLoad = unwritten.slice();
        var madeUpFor = 0;
        return Promise.all([configfs.readFile(rootFile), readShippedPackages()]).then(function(results) {
            var config_ = results[0];
            var json = {};
            try {
                json = JSON5.parse(config_);
                resolveRelativePaths(json, rootFile);
            } catch (e) {
                console.error("Error parsing /user.json", e);
            }
            json = renameDatabases(json, principalOfOrigin({
                kind: "user"
            }));
            if (missedByLoad.length) {
                json = _.extend({}, json, {
                    preferences: missedByLoad.reduce(applyChange, json.preferences)
                });
            }
            madeUpFor = missedByLoad.length;
            userConfig = json;
            claimCommands(json, {
                kind: "user"
            });
            config = superExtend(config, json);
            return expandConfiguration([{
                json: config
            }], {}, shippedModes);
        }).then(function() {
            if (project.overlay) {
                applyUntrustedOverlay(project.overlay, shippedModes, project.report.ignored);
            }
            // Earlier command objects stay in the map: a command of a mode can
            // outlive the configuration it came from
            forEachCommand(pendingConfiguration, function(key, cmd) {
                if (_.isObject(cmd)) {
                    origins.set(cmd, pendingOrigins[key]);
                }
            });
            // Not valid: the default is used. (The file stays as it is.)
            pendingConfiguration.preferences = withDefaultsForInvalid(pendingConfiguration.preferences, themeNames(pendingConfiguration));
            expandedConfiguration = pendingConfiguration;
            projectPreferences = (project.overlay || project.base).preferences || {};
            // Made since the file was read
            missedByLoad.slice(madeUpFor).forEach(applyNow);
            projectReport = project.report;
            if (loadedOnce) {
                mark("config-reload", reason);
            } else {
                loadedOnce = true;
                markFirst("config-ready");
            }
            firstLoadDone();
            if (!superseded) {
                eventbus.emit("configchanged", api);
            }
            return api;
        });
    }

    /**
     * This function finds all relative script and import paths
     * (scriptUrl keys and for imports) and replaces them with
     * absolute ones
     */
    function resolveRelativePaths(configJson, jsonPath) {
        var dir = path.dirname(jsonPath);
        if (configJson.imports) {
            configJson.imports = _.map(configJson.imports, function(imp) {
                if (imp[0] === '.' && imp[1] === '/') {
                    return dir + imp.substring(1);
                } else {
                    return imp;
                }
            });
        }
        if (configJson.commands) {
            _.each(configJson.commands, function(cmd, name) {
                if (cmd.scriptUrl && cmd.scriptUrl[0] === '.' && cmd.scriptUrl[1] === '/') {
                    configJson.commands[name].scriptUrl = dir + cmd.scriptUrl.substring(1);
                }
            });
        }
        if (configJson.modes) {
            _.each(configJson.modes, function(mode) {
                resolveRelativePaths(mode, jsonPath);
            });
        }
        if (configJson.editor_themes) {
            resolveThemes(configJson.editor_themes);
        }
        if (configJson.window_themes) {
            resolveThemes(configJson.window_themes);
        }
        function resolveThemes(themes) {
            _.each(themes, function(theme) {
                if (!_.isArray(theme.css)) {
                    theme.css = [theme.css];
                }
                theme.css = _.map(theme.css, function(file) {
                    if (file[0] === '.' && file[1] === '/') {
                        return dir + file.substring(1);
                    } else {
                        return file;
                    }
                });
            });
        }
        return configJson;
    }

    command.define("Configuration:Reload", {
        doc: "Reload jZed's configuration from disk.",
        exec: function() {
            loadConfiguration("command");
        },
        readOnly: true
    });

    command.define("Configuration:Reset", {
        doc: "Discard all jZed configuration and revert to factory settings.",
        exec: function() {
            zed.getService("ui").prompt({
                message: "Are you sure you reset all config?"
            }).then(function(yes) {
                if (yes) {
                    configfs.listFiles().then(function(files) {
                        return Promise.all(files.map(function(path) {
                            return configfs.deleteFile(path);
                        })).then(function() {
                            debug("All files removed!");
                            return loadConfiguration("reset");
                        });
                    });
                }
            });
        },
        readOnly: true
    });

    command.define("Configuration:Show Full", {
        doc: "Dump all configuration data into a temporary buffer called " + "`zed::config` for ready-only inspection.",
        exec: function(edit, session) {
            return zed.getService("session_manager").go("zed::config", edit, session).then(function(session) {
                session.setMode("ace/mode/json");
                session.setValue(JSON5.stringify(expandedConfiguration, null, 4));
            });
        },
        readOnly: true
    });

    command.define("Configuration:Open Configuration Project", {
        doc: "Open a jZed window with the Configuration project",
        exec: function() {
            background.openProject("Configuration", window.isNodeWebkit ? "nwconfig:" : "config:");
        },
        readOnly: true
    });

    command.define("Zedrem:Get User Key", {
        exec: function() {
            tokenStore.get("zedremUserKey").then(function(userKey) {
                zed.getService("ui").prompt({
                    message: "Your user key:",
                    input: userKey
                });
            });
        },
        readOnly: true
    });

    command.define("Zedrem:Generate New User Key", {
        exec: function() {
            function createUUID() {
                var s = [];
                var hexDigits = "0123456789ABCDEF";
                for (var i = 0; i < 32; i++) {
                    s[i] = hexDigits.substr(Math.floor(Math.random() * 0x10), 1);
                }
                s[12] = "4";
                s[16] = hexDigits.substr((s[16] & 0x3) | 0x8, 1);

                var uuid = s.join("");
                return uuid;
            }
            var userKey = createUUID();
            tokenStore.set("zedremUserKey", userKey);
            zed.getService("ui").prompt({
                message: "Your new user key (restart for it to take effect):",
                input: userKey
            });
        },
        readOnly: true
    });

    sandboxes.defineInputable("preferences", function() {
        return expandedConfiguration.preferences;
    });

    register(null, {
        config: api
    });
}
