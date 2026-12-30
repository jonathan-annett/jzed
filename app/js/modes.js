/*global _, zed */
import path from "./lib/path.js";
import { markFirst } from "./lib/marks.ts";
import { clearFindings } from "./lib/findings.ts";
import { debug } from "./lib/debug_log.ts";

// Highlighters of our own, named by path in the configuration ("mode/commit").
// Configuration can come from the opened project, so only these are loadable.
var highlighters = {
    "mode/commit": () => import("./mode/commit.js"),
    "mode/zed_ui": () => import("./mode/zed_ui.js")
};

function setCustomHighlighter(session, name) {
    if (!Object.prototype.hasOwnProperty.call(highlighters, name)) {
        console.error("Unknown highlighter:", name);
        return;
    }
    // Both build on ACE's markdown rules, which ACE loads on demand
    ace.require("ace/config").loadModule(["mode", "ace/mode/markdown"], function() {
        highlighters[name]().then(function(mod) {
            session.setMode(new mod.default.Mode());
        });
    });
}

plugin.consumes = ["eventbus", "command"];
plugin.provides = ["modes"];
export default plugin;

function longestFirst(a, b) {
    return b.length - a.length;
}

function endsWith(str, suffix) {
    return str.indexOf(suffix, str.length - suffix.length) !== -1;
}

function plugin(options, imports, register) {

    var eventbus = imports.eventbus;
    var command = imports.command;

    eventbus.declare("modesloaded");
    eventbus.declare("modeset");

    var modes = {};

    // Mappings from file extension to mode name, e.g. "js" -> "javascript"
    var extensionMapping = {};
    var extensionsByLength = [];

    // Mappings from particular file names to mode name, e.g. "Makefile" -> "makefile"
    var filenameMapping = {};

    // Mappings from shebang lines to mode name, e.g. "python3" -> "python"
    var shebangMapping = {};

    // Mode to use if all else fails
    var fallbackMode = {
        language: "text",
        name: "Plain Text",
        highlighter: "ace/mode/text",
        handlers: {},
        commands: {},
        preferences: {},
        keys: {},
        isFallback: true
    };

    var api = {
        hook: function() {
            eventbus.on("configchanged", function(config) {
                modes = config.getModes();
                updateAllModes();
            });
        },
        allModes: function() {
            return Object.keys(modes);
        },
        get: function(language) {
            return modes[language];
        },
        getModeForSession: function(session) {
            var mode = api.getModeForPath(session.filename);
            if (mode) {
                return mode;
            }

            var shebang_line = session.getLine(0);
            if (shebang_line.slice(0, 2) == "#!") {
                for (var shebang in shebangMapping) {
                    if (shebang_line.indexOf(shebang) > 0) {
                        return api.get(shebangMapping[shebang]);
                    }
                }
            }

            return fallbackMode;
        },
        getModeForPath: function(path_) {
            var filename = path.filename(path_);
            // "zed::" names are the editor's own documents, which have no
            // folder. A project file of that name must not get their modes,
            // some of which run commands on a click.
            if (filenameMapping[filename] && (filename.indexOf("zed::") !== 0 || path_ === filename)) {
                return api.get(filenameMapping[filename]);
            }

            if (filename.indexOf(".") > -1) {
                for (var i = 0; i < extensionsByLength.length; ++i) {
                    var ext = extensionsByLength[i];
                    if (endsWith(filename, "." + ext)) {
                        return api.get(extensionMapping[ext]);
                    }
                }
            }

            return null;
        },
        setSessionMode: function(session, mode) {
            if (typeof mode === "string") {
                mode = api.get(mode);
            }
            if (mode) {
                var previous = session.mode && session.mode.language;
                session.mode = mode;
                if (mode.highlighter.indexOf("ace/mode") === 0) {
                    session.setMode(mode.highlighter);
                } else {
                    setCustomHighlighter(session, mode.highlighter);
                }
                // Findings stay through a configuration load, which may not
                // run the check again
                if (previous !== mode.language) {
                    clearFindings(session);
                }
                eventbus.emit("modeset", session, mode);
            }
        }
    };

    function normalizeModes() {
        _.each(modes, function(mode, name) {
            mode.language = name;

            // Normalize
            if (!mode.events) {
                mode.events = {};
            }
            if (!mode.commands) {
                mode.commands = {};
            }
            if (!mode.keys) {
                mode.keys = {};
            }
            if (!mode.preferences) {
                mode.preferences = {};
            }
            if (!mode.handlers) {
                mode.handlers = {};
            }
        });
    }

    function updateAllModes() {
        debug("Updating modes...");
        normalizeModes();
        updateMappings();
        markFirst("modes-ready");
        eventbus.emit("modesloaded", api);
        declareAllModeCommands();
    }

    function updateMappings() {
        extensionMapping = {};
        filenameMapping = {};
        shebangMapping = {};
        _.each(modes, function(mode) {
            if (mode.extensions) {
                mode.extensions.forEach(function(ext) {
                    extensionMapping[ext] = mode.language;
                });
            }
            if (mode.filenames) {
                mode.filenames.forEach(function(filename) {
                    filenameMapping[filename] = mode.language;
                });
            }
            shebangMapping[mode.language] = mode.language;
            if (mode.shebangs) {
                mode.shebangs.forEach(function(shebang) {
                    shebangMapping[shebang] = mode.language;
                });
            }
        });
        extensionsByLength = Object.keys(extensionMapping).sort(longestFirst);
    }

    function declareAllModeCommands() {
        command.resetModeCommands();
        _.each(api.allModes(), function(modeName) {
            declareModeCommands(api.get(modeName));
        });
        eventbus.emit("commandsloaded");
    }

    function declareModeCommands(mode) {
        command.define("Configuration:Mode:" + mode.name, {
            doc: "Begin using this mode for the current document.",
            exec: function(edit, session) {
                var editor = zed.getService("editor");
                api.setSessionMode(session, mode);
                editor.setEditorConfiguration(edit);
                editor.setSessionConfiguration(session);
            },
            readOnly: true
        });

        _.each(mode.commands, function(cmd, name) {
            // Configuration cannot stand in for (or hide) a user-only command
            if (command.isUserOnly(name)) {
                return;
            }
            var existingCommand = command.lookup(name);

            if (!existingCommand) {
                // Declare it as a special mode command, with an implementation
                // specific to the mode
                var modeCommands = {};
                modeCommands[mode.language] = cmd;
                var commandSpec = {
                    exec: function(edit, session) {
                        return commandSpec.sandboxed(session).catch(function() {
                            // The user has been told
                        });
                    },
                    sandboxed: function(session, context) {
                        // A split that nothing has been opened in has no mode
                        var cmd = session.mode && commandSpec.modeCommand[session.mode.language];
                        if (cmd) {
                            return command.runScript(name, cmd, session, context);
                        } else {
                            return Promise.reject("not-supported");
                        }
                    },
                    readOnly: true,
                    fromMode: true,
                    modeCommand: modeCommands
                };
                command.define(name, commandSpec);
            } else {
                if(!existingCommand.modeCommand) {
                    existingCommand.modeCommand = {};
                }
                existingCommand.modeCommand[mode.language] = cmd;
            }
        });
    }

    register(null, {
        modes: api
    });
}
