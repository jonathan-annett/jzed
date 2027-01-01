/**
 * This module implements all key handing within the editor, overriding ACE's
 * own key handlers.
 */
/*global ace, _, zed*/
import keysJsonText from "../config/default/keys.json?raw";
import { stepPerCommand } from "./lib/undo_step.js";

plugin.consumes = ["eventbus"];
plugin.provides = ["keys"];
export default plugin;

function plugin(options, imports, register) {
    var lang = ace.require("ace/lib/lang");
    var CommandManager = ace.require("ace/commands/command_manager").CommandManager;
    var useragent = ace.require("ace/lib/useragent");

    var eventbus = imports.eventbus;

    var keys = JSON5.parse(keysJsonText);

    var api = {
        hook: function() {
            eventbus.on("commandsloaded", function() {
                updateAllEditors();
            });
            eventbus.on("configchanged", function(config) {
                keys = config.getKeys();
                updateAllEditors();
            });
            eventbus.on("switchsession", function(edit, session) {
                var mode = session.mode;
                if (!mode) {
                    return;
                }

                keys = _.extend({}, zed.getService("config").getKeys(), mode.keys);
                updateEditor(edit);
            });
        },
        getCommandKeys: function() {
            return _.extend({}, zed.getService("command").getCoreKeys(), keys);
        }
    };

    function updateAllEditors() {
        zed.services.editor && zed.getService("editor").getEditors(true).forEach(function(edit) {
            updateEditor(edit);
        });
    }

    function updateEditor(edit) {
        var commands = loadCommands(edit.getSession().mode);
        edit.commands = new CommandManager(useragent.isMac ? "mac" : "win", commands);
        stepPerCommand(edit.commands, edit);
        edit.$mergeableCommands = ["insertstring", "Edit:Backspace", "Edit:Delete", "backspace", "del"];
        edit.commands.on("exec", edit.$historyTracker.bind(edit));
        edit.$initOperationListeners();
        edit.keyBinding.setDefaultHandler(edit.commands);
        edit.getKeyboardHandler();
    }

    function bindCommand(commands, cmd, bindKey) {
        var command = zed.getService("command");
        var c = command.lookup(cmd);
        if (!c) {
            // Command not yet available, maybe sandbox hasn't booted up yet
            return;
            // return console.warn("Failed to bind keys to command", cmd, ", maybe not yet defined?");
        }
        commands.push({
            name: cmd,
            bindKey: bindKey,
            exec: function(edit, args) {
                return command.exec(cmd, edit, edit.getSession(), args);
            },
            multiSelectAction: c.multiSelectAction,
            readOnly: c.readOnly,
            scrollIntoView: c.scrollIntoView === undefined ? "cursor" : c.scrollIntoView
        });
    }

    function loadCommands(mode) {
        // Some special builtin commands
        var commands = [{
            name: "cut",
            exec: function(editor) {
                var range = editor.getSelectionRange();
                editor._emit("cut", range);

                if (!editor.selection.isEmpty()) {
                    editor.session.remove(range);
                    editor.clearSelection();
                }
            },
            multiSelectAction: "forEach",
            scrollIntoView: "cursor"
        }, {
            // Its text input asks for these two by name as well. The browser
            // does the copying
            name: "copy",
            exec: function() {},
            readOnly: true
        }, {
            name: "paste",
            exec: function(editor, args) {
                editor.$handlePaste(args);
            },
            scrollIntoView: "cursor"
        }, {
            // And for these when they do not come from a key: from an on-screen
            // keyboard, the browser's Edit menu, or its own menu for touch
            name: "backspace",
            exec: function(editor) {
                editor.remove("left");
            },
            multiSelectAction: "forEach",
            scrollIntoView: "cursor"
        }, {
            name: "del",
            exec: function(editor) {
                editor.remove("right");
            },
            multiSelectAction: "forEach",
            scrollIntoView: "cursor"
        }, {
            name: "undo",
            exec: function(editor) {
                editor.undo();
            }
        }, {
            name: "redo",
            exec: function(editor) {
                editor.redo();
            }
        }, {
            name: "selectall",
            exec: function(editor) {
                editor.selectAll();
            },
            readOnly: true
        }, {
            name: "insertstring",
            exec: function(editor, str) {
                editor.insert(str);
            },
            multiSelectAction: "forEach",
            scrollIntoView: "cursor"
        }, {
            name: "inserttext",
            exec: function(editor, session, args) {
                editor.insert(lang.stringRepeat(args.text || "", args.times || 1));
            },
            multiSelectAction: "forEach",
            scrollIntoView: "cursor"
        }];

        var coreKeys = zed.getService("command").getCoreKeys();

        function bindAll(keys) {
            _.each(keys, function(cmd, name) {
                if (!coreKeys[name]) {
                    bindCommand(commands, name, cmd);
                }
            });
        }
        bindAll(keys);
        if (mode) {
            bindAll(mode.keys);
        }
        // Of the commands with the same key, ACE runs the last one. The
        // configuration can give these another key, not take their key away:
        // only the user and Zed's own configuration can name them at all,
        // because they are userOnly
        _.each(coreKeys, function(key, name) {
            bindCommand(commands, name, keys[name] || key);
        });

        return commands;
    }

    /*
     * One rule for the keys that a command is bound to: the browser never gets
     * one, wherever the keyboard is in the editor's own page. (The exception
     * is what the browser takes before the page sees it: lib/reserved_keys.ts.
     * And keys pressed inside a frame, such as the preview, never get here.)
     * What happens with the key depends on where it was pressed:
     *
     * - In an editor, ACE runs the command. What ACE leaves alone (a change to
     *   a read-only document) is swallowed.
     * - In a dialog or a question, which has to be answered first: swallowed.
     * - In the goto and command bar: the bar closes and the command runs. But
     *   the bar's own key leaves it as it is, with what has been typed.
     * - In the project picker: a command that needs no project runs, over the
     *   picker; the others are swallowed.
     * - Anywhere else (file tree, menu bar, nothing at all): the command runs.
     *
     * Commands that type, move the cursor, select or change the text where the
     * cursor is run only in an editor; elsewhere their keys are swallowed. A
     * text field keeps the keys that edit and move in it (copy, paste, undo,
     * select all, word by word...), and AltGr keeps typing characters.
     */
    var TEXT_COMMANDS = /^(Edit|Cursor|Select|Scroll|Macro):|^Tools:(Beautify|Action)$/;
    var PICKER_COMMANDS = /^(Command|Configuration|Help|Window|Project|Zed):/;
    var TEXT_FIELD = "input:not([type]), input[type=text], input[type=search], textarea, [contenteditable=true]";
    var MUST_ANSWER = "[data-editor-modal], #dialog, .security-dialog";

    function listenForCommandKeys() {
        var HashHandler = ace.require("ace/keyboard/hash_handler").HashHandler;
        var keyUtil = ace.require("ace/lib/keys");
        var platform = useragent.isMac ? "mac" : "win";

        /** The command that the key is bound to, if it is one the browser could take */
        function boundCommand(event) {
            var keyString = keyUtil.keyCodeToString(event.keyCode);
            // Without these it is a key of whatever has the keyboard
            if (!event.isTrusted || !zed.services.editor || event.getModifierState("AltGraph") ||
                    !(event.ctrlKey || event.metaKey || event.altKey || /^f\d+$/i.test(keyString))) {
                return null;
            }
            var hashId = (event.ctrlKey ? 1 : 0) | (event.altKey ? 2 : 0) |
                (event.shiftKey ? 4 : 0) | (event.metaKey ? 8 : 0);
            var mode = zed.getService("editor").getActiveEditor().getSession().mode;
            var commands = loadCommands(mode).filter(function(c) {
                return c.bindKey;
            });
            var found = new HashHandler(commands, platform).handleKeyboard({}, hashId, keyString, event.keyCode)?.command;
            // Of several with the same key, ACE runs the last
            return (Array.isArray(found) ? found[found.length - 1] : found) || null;
        }

        /** Whether a text field needs this key for itself */
        function editsTheField(event) {
            var moves = /^(Arrow|Home$|End$|Backspace$|Delete$|Insert$)/.test(event.key);
            var letters = /^Key[ACVXZ]$/;
            if (useragent.isMac) {
                return !event.ctrlKey && (event.metaKey && !event.altKey && (moves || letters.test(event.code)) ||
                    event.altKey && !event.metaKey && moves);
            }
            return event.ctrlKey && !event.altKey && !event.metaKey &&
                (moves || letters.test(event.code) || event.code === "KeyY");
        }

        /**
         * The element that the key was pressed in. The `target` of an event from
         * inside a shadow tree is, for a listener on the window, the element that
         * holds the tree: for the dialogs of lib/modal.ts, not the field in one
         */
        function pressedIn(event) {
            return event.composedPath()[0] || event.target;
        }

        /** Where the key was pressed, if not in an editor */
        function placeOf(target) {
            var picker = document.querySelector("#item-list");
            if (document.querySelector(MUST_ANSWER) || !picker && document.querySelector(".modal-view")) {
                return "dialog";
            }
            if (target.closest("#goto")) {
                return "bar";
            }
            if (target.closest(".ace_editor") && !target.closest(".ace_search")) {
                return "editor";
            }
            return picker ? "picker" : "page";
        }

        function run(cmd) {
            var edit = zed.getService("editor").getActiveEditor();
            if (!edit.getReadOnly() || cmd.readOnly) {
                zed.getService("command").exec(cmd.name, edit, edit.getSession());
            }
        }

        // Before anything that could stop the event, or act on it as well
        window.addEventListener("keydown", function(event) {
            var cmd = boundCommand(event);
            var target = cmd && pressedIn(event);
            if (!cmd || target.closest(TEXT_FIELD) && editsTheField(event)) {
                return;
            }
            var place = placeOf(target);
            if (place === "editor") {
                return;
            }
            event.preventDefault();
            // A dialog may close by its own key, as the preferences do
            if (place === "dialog") {
                return;
            }
            event.stopPropagation();
            if (TEXT_COMMANDS.test(cmd.name) || place === "picker" && !PICKER_COMMANDS.test(cmd.name)) {
                return;
            }
            if (place === "bar") {
                if (cmd.name === zed.getService("ui").openFilterBoxCommand()) {
                    return;
                }
                zed.getService("ui").closeFilterBox();
                // Closing gives the editor the keyboard, and once more a
                // moment later: whatever the command opens comes after that
                setTimeout(function() {
                    run(cmd);
                }, 10);
            } else {
                run(cmd);
            }
        }, true);

        // What ACE did not take from the browser
        window.addEventListener("keydown", function(event) {
            if (event.defaultPrevented || !boundCommand(event)) {
                return;
            }
            var target = pressedIn(event);
            if (!(target.closest(TEXT_FIELD) && !target.closest(".ace_editor") && editsTheField(event))) {
                event.preventDefault();
            }
        });
    }
    listenForCommandKeys();

    register(null, {
        keys: api
    });
}
