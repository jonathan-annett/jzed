/*global _, zed */
import { isReplaced } from "./checker/ace_checks.ts";
import { Checker } from "./checker/checker.ts";
import { setFindings } from "./lib/findings.ts";
import opts from "./lib/options.js";
import async from "./lib/async.js";
import { debug } from "./lib/debug_log.ts";

plugin.consumes = ["eventbus", "config", "command", "editor"];
plugin.provides = ["handlers"];
export default plugin;

function plugin(options, imports, register) {

    var eventbus = imports.eventbus;
    var config = imports.config;
    var command = imports.command;
    var editor = imports.editor;

    /**
     * This parts handles mode handlers, e.g. "change", "preview" etc.
     */

    // Package manager commands that download code without being asked to.
    // Off on the web unless the user sets "autoUpdatePackages": true in the
    // preferences of /user.json.
    var automaticPackageCommands = ["Tools:Zpm:Install From Config", "Tools:Zpm:Auto Update"];

    function isAllowedAutomatically(commandName) {
        return !window.isWeb || automaticPackageCommands.indexOf(commandName) === -1 ||
            config.getUserPreference("autoUpdatePackages") === true;
    }

    var timeOutIds = {};
    // Handlers whose findings depend only on the document and the
    // configuration, so that running them again on the same is wasted work
    var REPEATABLE = ["index", "check"];
    // What a run that was not needed resolves to
    var NOT_RUN = {};
    var timeOutMultiplicationFactor = 3;

    // ACE's own checking of the documents on screen
    var checker = new Checker({
        found: function(session, findings) {
            setFindings(session, "ace", findings);
        },
        tooLarge: function(session, tooLarge) {
            eventbus.emit("sessiontoolargetocheck", session, tooLarge);
        }
    });
    var checkerTimer = null;

    // A moment later, so that going through files starts no worker for each,
    // and one that loads is on screen before it is checked
    function updateChecker(delay) {
        checkerTimer = checkerTimer || setTimeout(function() {
            checkerTimer = null;
            checker.update(editor.getEditors().map(function(edit) {
                return edit.getSession();
            }));
        }, delay);
    }

    var api = {
        hook: function() {
            eventbus.on("configchanged", function() {
                // This looks bad, the reason we need to do this is to allow
                // The command handler to update its sandbox commands, which happens
                // within a tick
                setTimeout(function() {
                    runSessionHandler(null, "configchanged");
                });
            });
            eventbus.on("sessionbeforesave", function(session) {
                runSessionHandler(session, "save");
            });
            eventbus.on("sessionchanged", function(session) {
                analyze(session, null, true);
                // The worker follows the text by itself. This is for its size
                updateChecker(1000);
            });
            // Changed by somebody else. No "change" handler, which may edit: the
            // two editors would answer each other
            eventbus.on("sessionupdated", function(session) {
                analyze(session);
                updateChecker(1000);
            });
            // Sent when a document is created, and for every open one each
            // time the configuration is loaded
            eventbus.on("modeset", function(session) {
                analyze(session, false, false, true);
                updateChecker(300);
            });
            eventbus.on("switchsession", function(edit, session) {
                analyze(session, true);
                updateChecker(300);
            });
            eventbus.on("splitchange", function() {
                updateChecker(300);
            });
            eventbus.on("preview", function(session) {
                var didPreview = runSessionHandler(session, "preview");
                if (!didPreview) {
                    zed.getService("preview").showPreview("Not supported.", false, true);
                    eventbus.emit("sessionactivityfailed", session, "No preview available");
                }
            });
            eventbus.on("sessionclicked", function(edit, session) {
                // We setTimeout this to make sure the cursor moved to the clicked
                // position already
                setTimeout(function() {
                    runSessionHandler(session, "click");
                });
            });
            eventbus.on("dbavailable", function(db) {
                setTimeout(function() {
                    // Closed since: its project was forgotten
                    if (db.closed) {
                        return;
                    }
                    db.readStore("_meta").get("meta").then(function(metaObj) {
                        if (!metaObj.initialIndex && opts.get('url').indexOf("http") !== 0) {
                            metaObj.initialIndex = true;
                            db.writeStore("_meta").put(metaObj);
                            indexProject(editor.getActiveEditor(), editor.getActiveSession(), true);
                        }
                    });
                }, 5000); // Don't start indexing immediately, give it a rest
            });
        },
        runSessionHandler: runSessionHandler,
        /**
         * Whether an event of this name would run anything for a file, in the
         * mode that it is open in or would be opened in. The text is not
         * looked at, so a mode that only its first line gives does not count.
         */
        handlesFile: function(handlerName, path) {
            var session = zed.getService("session_manager").getSessions()[path];
            var mode = session && session.mode || zed.getService("modes").getModeForPath(path) || { language: "text", handlers: {} };
            return getHandlerCommandsForMode(handlerName, mode).length > 0;
        },
        /**
         * Used to implement adaptive timing. This method records the time it took
         * to execute a particular handler and multiplies it with a multiplciation factor
         * to be used in the next timeout, making sure that expensive handlers aren't
         * using up all CPU cycles in the sandbox.
         */
        updateHandlerTimeout: function(handlerName, path, startTime, minTimeout) {
            if (!timeOuts[handlerName]) {
                timeOuts[handlerName] = {};
            }
            timeOuts[handlerName][path] = Math.max(minTimeout, (Date.now() - startTime) * timeOutMultiplicationFactor);
        },
        getHandlerTimeout: function(handlerName, path, defaultTimeout) {
            if (!timeOuts[handlerName]) {
                return defaultTimeout;
            }
            var timeOut = timeOuts[handlerName][path];
            return timeOut ? Math.max(defaultTimeout, timeOut) : defaultTimeout;
        },
    };

    function getHandlerCommandsForMode(handlerName, mode) {
        var commandNames = [];

        if (mode && mode.handlers[handlerName]) {
            commandNames = commandNames.concat(mode.handlers[handlerName]);
        }
        if (config.getHandlers()[handlerName]) {
            commandNames = commandNames.concat(config.getHandlers()[handlerName]);
        }
        commandNames = commandNames.filter(function(cmdName) {
            var def = command.lookup(cmdName);
            return def && command.isVisible({ // Fake session
                mode: mode
            }, def, true);
        });
        return commandNames;
    }

    // Changes whenever the text does, also when it is replaced from disk
    function revision(session) {
        if (session.analysisRevision === undefined) {
            session.analysisRevision = 0;
            session.on("change", function() {
                session.analysisRevision++;
            });
        }
        return session.analysisRevision;
    }

    // Everything a run of these commands depends on
    function fingerprint(session, commandNames) {
        var commands = config.getCommands();
        return JSON.stringify([revision(session), session.mode && session.mode.language,
            commandNames.map(function(name) {
                return [name, commands[name] || session.mode.commands[name]];
            }),
            config.getPreferences(), config.getDatabases()]);
    }

    /**
     * With `unlessRun`, an "index" or "check" is left out if nothing that it
     * depends on changed since the last one of this document: NOT_RUN then.
     */
    function runSessionHandler(session, handlerName, debounceTimeout, unlessRun) {
        var path, commandNames = [];
        if (session) {
            path = session.filename;
            commandNames = getHandlerCommandsForMode(handlerName, session.mode);
            if (handlerName === "check") {
                commandNames = commandNames.filter(function(name) {
                    return !isReplaced(session.mode, path, name);
                });
            }
        } else {
            path = "";
            if (config.getHandlers()[handlerName]) {
                commandNames = config.getHandlers()[handlerName];
            }
            session = editor.getActiveSession();
        }
        commandNames = commandNames.filter(isAllowedAutomatically);

        function runCommands() {
            var results = [];
            var edit = editor.getActiveEditor();
            var before = Date.now();

            // Decided now, not when the run was scheduled: a debounced run can
            // outlive a mode change
            var runnable = commandNames.filter(function(commandName) {
                var def = command.lookup(commandName);
                return def && !command.isUserOnly(commandName) &&
                    !(def.modeCommand && session.mode && !def.modeCommand[session.mode.language]);
            });

            // Documents that are open, not the stand-ins of indexProject
            var print = REPEATABLE.indexOf(handlerName) !== -1 && session.on && session.mode ?
                fingerprint(session, runnable) : undefined;
            if (print !== undefined) {
                session.analyzed = session.analyzed || {};
                if (unlessRun && session.analyzed[handlerName] === print) {
                    return Promise.resolve(NOT_RUN);
                }
                session.analyzed[handlerName] = print;
                if (handlerName === "index") {
                    session.indexedIn = zed.getService("db").get();
                }
            }

            return Promise.all(runnable.map(function(commandName) {
                return command.execWith({
                    // A click is the user's doing, the rest happens by itself
                    background: handlerName !== "click" && handlerName !== "action"
                }, commandName, edit, session).then(function(results_) {
                    results = results.concat(results_);
                });
            })).then(function() {
                api.updateHandlerTimeout(handlerName, session.filename, before, debounceTimeout);
                return results;
            }, function(err) {
                // It did not get done: the next occasion tries again
                if (print !== undefined) {
                    delete session.analyzed[handlerName];
                }
                return Promise.reject(err);
            });
        }

        if (commandNames.length > 0) {
            var id = path + ':' + handlerName;
            // A run now stands in for one that is still waiting
            if (session.on) {
                clearTimeout(timeOutIds[id]);
            }
            if (debounceTimeout) {
                return new Promise(function(resolve, reject) {
                    timeOutIds[id] = setTimeout(function() {
                        runCommands().then(resolve, reject);
                    }, debounceTimeout);
                });
            } else {
                return runCommands();
            }
        } else {
            return Promise.resolve(false);
        }
    }

    // JSHint says this about an option in the shipped configuration of JSX and
    // JavaScript, in every file, and as if it were about the file
    function isAboutConfiguration(finding) {
        return !!finding && finding.text === "ES5 option is now set per default";
    }

    // handlerName -> { path -> timeout }
    var timeOuts = {};
    window.timeOuts = timeOuts;

    // window.timeOuts = timeOuts;

    /**
     * Analyzes session and sets findings as annotations
     * @param session session object
     * @param instant perform handler instantly
     * @param isChange the document was just edited
     * @param unlessRun nothing was done to the document, so that a run is only
     *     needed if the mode or the configuration asks for something new
     */
    function analyze(session, instant, isChange, unlessRun) {
        if(isChange) {
            runSessionHandler(session, "change", 1000);
        }
        runSessionHandler(session, "index", instant ? null : api.getHandlerTimeout("index", session.filename, 1000), unlessRun);
        runSessionHandler(session, "check", instant ? null : api.getHandlerTimeout("check", session.filename, 2000), unlessRun).then(function(annos) {
            if (annos !== NOT_RUN) {
                setFindings(session, "extensions", _.reject([].concat(annos || []), isAboutConfiguration));
            }
        });
    }

    /**
     * With `skipOpen`, documents that have been indexed into the database as it
     * is now are left to their own handlers
     */
    function indexProject(edit, session, skipOpen) {
        var modes = zed.getService("modes");
        var fs = zed.getService("fs");
        var allFiles = zed.getService("goto").getFileCache();
        var open = zed.getService("session_manager").getSessions();
        var db = zed.getService("db").get();
        var filesToIndex = allFiles.filter(function(path) {
            if (fs.listedOnly && fs.listedOnly(path)) {
                return false;
            }
            if (skipOpen && open[path] && open[path].indexedIn === db) {
                return false;
            }
            var mode = modes.getModeForPath(path);
            return getHandlerCommandsForMode("index", mode).length > 0;
        });

        var num = 0;

        async.forEach(filesToIndex, function(path, next) {
            num++;
            eventbus.emit("sessionactivitystarted", session, "Indexing " + num + " of " + filesToIndex.length);
            var mode = modes.getModeForPath(path);
            debug("Indexing", path);
            fs.readFile(path).then(function(text) {
                var fakeSession = {
                    filename: path,
                    mode: mode,
                    getTokenAt: true,
                    getValue: function() {
                        return text;
                    },
                    getLines: function() {
                        return text.split("\n");
                    }
                };
                runSessionHandler(fakeSession, "index", null).then(next);
            }, function(err) {
                console.log("Could not load", path, err);
                next();
            });
        }, function done() {
            eventbus.emit("sessionactivitystarted", session, "Indexing complete");
            setTimeout(function() {
                eventbus.emit("sessionactivitycompleted", session);
            }, 2000);
        });
    }

    command.define("Tools:Index Project", {
        exec: function(edit, session) {
            indexProject(edit, session);
        },
        readOnly: true
    });

    register(null, {
        handlers: api
    });
}
