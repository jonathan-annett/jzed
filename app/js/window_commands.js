/*global chrome*/
import opts from "./lib/options.js";
import { showCommandFailure } from "./lib/command_failure.ts";
import { askToInstall, runsAsApp, wasInstalled } from "./lib/install.ts";
import { showNotice } from "./lib/notices.js";

plugin.consumes = ["window", "command", "ui", "background"];
export default plugin;

function plugin(options, imports, register) {
    var command = imports.command;
    var win = imports.window;
    var ui = imports.ui;
    var background = imports.background;

    command.define("Window:Close", {
        doc: "Closes the current window.",
        exec: function() {
            win.close();
        },
        readOnly: true
    });

    command.define("Zed:Quit", {
        doc: "Closes all jZed windows.",
        exec: function() {
            background.closeAllWindows();
        },
        readOnly: true
    });

    command.define("Window:Fullscreen", {
        doc: "Toggles between windowed and fullscreen for the current window.",
        exec: function() {
            win.fullScreen();
        },
        readOnly: true
    });

    // Said the way a command that did not work is (lib/command_failure.ts)
    function cannot(name, what) {
        showCommandFailure(name, "A web page cannot " + what + ".");
    }

    command.define("Window:Maximize", {
        doc: "Toggles between windowed and maximized for the current window.",
        exec: function() {
            if (window.isWeb) {
                return cannot("Window:Maximize", "maximize its window");
            }
            win.maximize();
        },
        readOnly: true
    });

    command.define("Window:Minimize", {
        doc: "Minimizes the current window.",
        exec: function() {
            if (window.isWeb) {
                return cannot("Window:Minimize", "minimize its window");
            }
            win.minimize();
        },
        readOnly: true
    });

    command.define("Window:New", {
        doc: "Opens a new jZed window.",
        exec: function() {
            background.openProject("", "");
        },
        readOnly: true
    });

    command.define("Window:List", {
        exec: function() {
            if (window.isWeb) {
                return cannot("Window:List", "list the other windows");
            }
            var wins = background.getOpenWindows();
            ui.filterBox({
                placeholder: "Filter window list",
                text: "",
                filter: function(phrase) {
                    var lcPhrase = phrase.toLowerCase();
                    return Promise.resolve(wins.filter(function(win) {
                        if(win.url === opts.get("url")) {
                            return false;
                        }
                        return win.title.toLowerCase().indexOf(lcPhrase) !== -1;
                    }).map(function(win) {
                        return {
                            name: win.title,
                            path: win.url,
                            icon: "action"
                        };
                    }));
                },
                hint: function() {
                    return "Press <tt>Enter</tt> to switch to the selected window.";
                },
                onSelect: function(url) {
                    background.openProject(null, url);
                }
            });
        },
        readOnly: true
    });

    command.define("Help:Install as an App", {
        doc: "Install jZed as an app with a window of its own, if the browser offers it.",
        exec: function() {
            function say(text) {
                showNotice("install", text, undefined, "info");
            }
            if (runsAsApp()) {
                return say("jZed is already running as an app.");
            }
            return askToInstall().then(function(outcome) {
                // The other two were the user's own answers to the browser
                if (outcome === "unavailable") {
                    say(wasInstalled() ? "jZed is installed as an app." :
                        "The browser has not offered to install jZed. It may be installed already, " +
                        "or the browser's own menu may have an entry for it.");
                }
            });
        },
        readOnly: true,
        // So no extension asks the user to install anything
        userOnly: true
    });

    register();
}
