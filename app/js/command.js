/*global ace, _, chrome, zed */
import fuzzyfind from "./lib/fuzzyfind.js";
import { showCommandFailure, clearCommandFailure } from "./lib/command_failure.ts";
import { isRestricted } from "./sandbox/principal.ts";
import { isInstalledWindow, platformOf, shownBinding } from "./lib/reserved_keys.ts";
import { asOneStep } from "./lib/undo_step.js";

plugin.consumes = ["eventbus", "keys"];
plugin.provides = ["command"];
export default plugin;

function plugin(options, imports, register) {
    var eventbus = imports.eventbus;
    var keys = imports.keys;

    var commands = {};

    // Commands coming from configuration somehow (user commands, theme commands)
    var configCommands = {};

    // Triggered by mode.js when mode commands were loaded
    eventbus.declare("commandsloaded");
    // Triggered when config commands were reset and should be reloaded from config
    eventbus.declare("configcommandsreset");
    eventbus.declare("executedcommand");

    function defineUserCommand(name, cmd) {
        function run(session, context) {
            return api.runScript(name, cmd, session, context).catch(function() {
                // Logged, and shown to the user if they ran it
            });
        }
        api.defineConfig(name, {
            doc: cmd.doc,
            exec: function(edit, session) {
                return run(session);
            },
            sandboxed: run,
            readOnly: cmd.readOnly,
            internal: cmd.internal,
            requiredCapabilities: cmd.requiredCapabilities
        });
    }

    var api = {
        hook: function() {
            eventbus.on("configchanged", function(config) {
                configCommands = {};
                _.each(config.getCommands(), function(cmd, name) {
                    defineUserCommand(name, cmd);
                });
                eventbus.emit("configcommandsreset", config);
            });
        },
        /**
         * @param path in the form of 'Editor:Select All'
         * @param definition json object:
         *  {
         *      exec: function() { ... },
         *      readOnly: true
         *  }
         */
        define: function(path, def) {
            def.name = path;
            commands[path] = def;
        },

        /** Forgets the commands that modes contributed, before they are declared again */
        resetModeCommands: function() {
            Object.keys(commands).forEach(function(path) {
                if (commands[path].fromMode) {
                    delete commands[path];
                } else {
                    delete commands[path].modeCommand;
                }
            });
        },

        defineConfig: function(path, def) {
            // Configuration cannot stand in for a user-only command
            if (api.isUserOnly(path)) {
                return;
            }
            def.name = path;
            configCommands[path] = def;
        },

        /**
         * Commands defined with userOnly: extension code and event handlers
         * may not run them.
         */
        isUserOnly: function(path) {
            return !!(Object.prototype.hasOwnProperty.call(commands, path) && commands[path].userOnly);
        },

        /**
         * The keys of built-in commands that define one with `key` ({mac, win}):
         * they work without any configuration, and nothing but another key for
         * that command in the configuration changes them.
         */
        getCoreKeys: function() {
            var result = {};
            Object.keys(commands).forEach(function(path) {
                if (commands[path].key) {
                    result[path] = commands[path].key;
                }
            });
            return result;
        },

        /**
         * What the rules for extension code need to know about a command name:
         * whether it is built into the editor, whatever configuration adds to it,
         * and whether only the user may run it.
         */
        facts: function(path) {
            return {
                core: Object.prototype.hasOwnProperty.call(commands, path) && !commands[path].fromMode,
                userOnly: api.isUserOnly(path)
            };
        },

        lookup: function(path) {
            return configCommands[path] || commands[path];
        },

        isVisible: function(session, cmd, checkAvailabilityOnly) {
            if (cmd.available && !cmd.available()) {
                return false;
            }
            var requiredCapabilities = cmd.requiredCapabilities;
            // A session that was never given a mode (an empty split) has none
            var modeName = session.mode && session.mode.language;
            if(cmd.modeCommand && cmd.modeCommand[modeName]) {
                requiredCapabilities = cmd.modeCommand[modeName].requiredCapabilities;
            }
            if(requiredCapabilities) {
                var capabilities = zed.getService("fs").getCapabilities();
                var hasRequiredCapabilities = true;
                _.each(requiredCapabilities, function(val, key) {
                    if(!capabilities[key]) {
                        hasRequiredCapabilities = false;
                    }
                });
                if(!hasRequiredCapabilities) {
                    return false;
                }
            }
            if (cmd.modeCommand) {
                if (!session.mode) {
                    return true;
                }
                return cmd.modeCommand[modeName] && (!cmd.modeCommand[modeName].internal || checkAvailabilityOnly);
            }
            if (cmd.internal && !checkAvailabilityOnly) {
                return false;
            }
            return true;
        },

        /**
         * Why a command that changes text does not run now, or null. A key
         * never runs one in a document that takes no typing (keys.js). In a
         * project that the user has made read only the menus, the command box
         * and extensions keep to that too, and say why. Commands implemented by
         * a script are not marked reliably: what they try to change is refused
         * where they try it (zed/session, zed/fs).
         */
        readOnlyRefusal: function(def, edit) {
            var refuses = zed.getService("fs").refuses;
            return refuses && refuses.edit && def && !def.readOnly && !def.sandboxed &&
                edit && edit.getReadOnly && edit.getReadOnly() ? refuses.edit : null;
        },

        exec: function(path, edit, session) {
            var def = api.lookup(path);
            if (!session.getTokenAt) { // Check if this is a session object
                console.error("Did not pass in session to exec", arguments);
            }
            var refused = api.readOnlyRefusal(def, edit);
            if (refused) {
                showCommandFailure(path, refused);
                return Promise.resolve();
            }
            var args = _.toArray(arguments).slice(1);
            // From the menu or the command box this is the whole command
            return Promise.resolve(asOneStep(session, null, function() {
                return def.exec.apply(null, args);
            }));
        },

        /**
         * Runs a command with a context, which only matters for commands that
         * are implemented by a script:
         * - info: extra arguments
         * - caller: the extension that asked for it
         * - background: run by an event, so the user is not told if it fails
         */
        execWith: function(context, path, edit, session) {
            var def = api.lookup(path);
            var refused = api.readOnlyRefusal(def, edit);
            if (refused) {
                return Promise.reject(new Error(refused));
            }
            return Promise.resolve(def.sandboxed ? def.sandboxed(session, context) : def.exec(edit, session));
        },

        /**
         * Runs the script of a command. If that fails, says so in the console,
         * and to the user unless it was not the user who ran the command.
         */
        runScript: function(name, cmd, session, context) {
            var silent = context && (context.background || (context.caller && isRestricted(context.caller)));
            if (!silent) {
                clearCommandFailure();
            }
            return zed.getService("sandboxes").execCommand(name, cmd, session, context).catch(function(err) {
                console.error("Command", name, "failed:", err);
                if (!silent) {
                    showCommandFailure(name, err);
                }
                return Promise.reject(err);
            });
        },

        // The key to show: not one that the browser keeps for itself
        identifyCurrentKey: function(path) {
            return shownBinding(keys.getCommandKeys()[path], platformOf(navigator));
        },

        allCommands: function() {
            return Object.keys(configCommands).concat(Object.keys(commands));
        }
    };

    api.define("Command:Enter Command", {
        doc: "Prompts for a command to invoke, with a convenient searchable interface.",
        exec: function(edit, session, prefix) {
            if (typeof prefix !== "string") {
                prefix = undefined;
            }
            // Lazy loading these
            var recentCommands = zed.getService("state").get("recent.commands") || {};

            function filter(phrase) {
                var results = fuzzyfind(api.allCommands(), phrase);
                results = results.filter(function(result) {
                    result.meta = api.identifyCurrentKey(result.path);
                    result.icon = "action";
                    // Let's rename the `cmd` variable using multiple cursors...
                    // There are three instances
                    var command = api.lookup(result.path);
                    // Filter out commands that are language-specific and don't apply to this mode
                    return api.isVisible(session, command);
                });
                results.sort(function(a, b) {
                    if (a.score === b.score) {
                        var lastUseA = recentCommands[a.name] || 0;
                        var lastUseB = recentCommands[b.name] || 0;
                        if (lastUseA === lastUseB) {
                            return a.name < b.name ? -1 : 1;
                        } else {
                            return lastUseB - lastUseA;
                        }
                    } else {
                        return b.score - a.score;
                    }
                });
                return Promise.resolve(results);
            }
            zed.getService("ui").filterBox({
                command: "Command:Enter Command",
                placeholder: "Enter command",
                filter: filter,
                hint: function() {
                    return "Press <tt>Enter</tt> to run the selected command.";
                },
                text: prefix || "",
                onSelect: function(cmd) {
                    recentCommands[cmd] = Date.now();
                    zed.getService("state").set("recent.commands", recentCommands);
                    api.exec(cmd, edit, edit.getSession());
                    eventbus.emit("executedcommand", cmd);
                }
            });
        },
        readOnly: true
    });

    api.define("Help:Commands", {
        exec: function(edit, session) {
            return zed.getService("session_manager").go("zed::commands", edit, session).then(function(session) {
                var command_list = "> jZed Online Command Reference.\n" +
                    "\n   What follows is a complete reference of all commands " +
                    "known to jZed, and their current keybindings, even if " +
                    "you've modified the defaults. Click a command to activate it.\n\n" +
                    "   Keys that the browser keeps for itself in a tab are not shown." +
                    (isInstalledWindow() ? " In this\n   installed window some of them may work as well." : "") + "\n\n" +
                    "   `Fold:Fold All`\n   `Fold:Unfold All`\n\n\n";
                var prev_tree = [];
                api.allCommands().sort().forEach(function(command_name) {
                    // Ignore internal and wrong-mode commands.
                    var command = api.lookup(command_name) || {};
                    try {
                        if (command.modeCommand[session.mode.language].internal) {
                            return;
                        }
                    } catch (e) {}
                    if (command.internal || command.available && !command.available()) {
                        return;
                    }

                    // Add headers for different sections.
                    var command_tree = command_name.split(":");
                    var len = command_tree.length - 1;
                    for (var i = 0; i < len; ++i) {
                        if (prev_tree[i] !== command_tree[i]) {
                            command_list += "\n" + new Array(i + 2).join("#") +
                                " " + command_tree[i] + "\n\n";
                        }
                    }
                    prev_tree = command_tree;

                    // Get the command documentation.
                    var doc = command.doc ? "\n   " + command.doc.replace(/\n/g, "\n\n   ") + "\n" : "";

                    // Get the current keybinding.
                    var binding = api.identifyCurrentKey(command_name);
                    binding = binding ? "`" + binding + "`" : keys.getCommandKeys()[command_name] ?
                        "None that a browser tab lets the editor have" : "Not set";

                    // Add the full command details to the document.
                    command_list +=
                        "\n>    " + command_tree.slice(-1) + "\n" +
                        "\n   `" + command_name + "`" +
                        "\n   Current Key Binding:    " + binding +
                        "\n" + doc + "\n";
                });
                session.setValue(command_list);
            });
        },
        readOnly: true
    });

    api.define("Configuration:Reset Editor State", {
        doc: "Reset the editor to it's initial state.",
        exec: function() {
            zed.getService("state").reset();
        },
        readOnly: true
    });

    register(null, {
        command: api
    });
}
