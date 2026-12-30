/**
 * The project module exposes the same API as a file system module, but
 * picks an implementation based on the "url" argument passed to the editor URL
 */
/*global $, zed */
import opts from "./lib/options.js";
import { canBeTrusted, isBuiltinProject, isProjectTrusted, setProjectTrusted, TRUST_STORAGE_KEY } from "./lib/project_trust.js";
import trustUi from "./lib/trust_ui.js";
import { showCommandFailure } from "./lib/command_failure.ts";
import { showGrants } from "./sandbox/consent.ts";
import { folderId, forgetFolder } from "./fs/local_folders.ts";

plugin.consumes = ["eventbus", "command", "open_ui", "config", "editor", "session_manager"];
export default plugin;

function plugin(options, imports, register) {
    var command = imports.command;
    var config = imports.config;
    var eventbus = imports.eventbus;
    var openUi = imports.open_ui;
    var editor = imports.editor;
    var sessionManager = imports.session_manager;

    var projectUrl = opts.get("url") || "";
    var trustedAtStart = isProjectTrusted(projectUrl);

    $("title").text(opts.get("title"));

    command.define("Project:Open Project Picker", {
        doc: "Open the initial jZed window that allows you to switch between projects.",
        exec: function() {
            openUi.openInNewWindow = true;
            openUi.showOpenUi();
        },
        readOnly: true
    });

    command.define("Project:Rename", {
        doc: "Rename the current project on disk.",
        exec: function() {
            zed.getService("ui").prompt({
                message: "Rename project to:",
                input: opts.get('title')
            }).then(function(name) {
                if (!name) {
                    // canceled
                    return;
                }
                opts.set("title", name);
                zed.getService("history").renameProject(opts.get("url"), name);
                eventbus.emit("projecttitlechanged");
            });
        },
        readOnly: true
    });

    // Loading the whole editor again is the only way to be sure that nothing
    // of the old configuration (commands, modes, running sandboxes) stays
    function restart() {
        sessionManager.saveAll().then(function(saved) {
            if (saved) {
                location.reload();
            } else {
                // Loading again would throw away what could not be written
                console.error("Not reloading: there are unsaved changes");
            }
        });
    }

    function askToTrust() {
        if (!projectUrl || isProjectTrusted(projectUrl)) {
            return;
        }
        if (!canBeTrusted(projectUrl)) {
            showCommandFailure("Project:Trust", "A shared session cannot be trusted: everybody in it can change its zedconfig.json at any time.");
            return;
        }
        editor.getActiveEditor().blur();
        trustUi.confirmTrust(projectUrl, config.getProjectReport().ignored).then(function(yes) {
            if (yes) {
                setProjectTrusted(projectUrl, true);
                restart();
            } else {
                editor.getActiveEditor().focus();
            }
        });
    }

    command.define("Project:Trust", {
        doc: "Trust this project: apply everything in its zedconfig.json, including commands, which run code.",
        exec: askToTrust,
        readOnly: true,
        userOnly: true
    });

    command.define("Project:Untrust", {
        doc: "Stop trusting this project: apply only harmless settings from its zedconfig.json.",
        exec: function() {
            if (projectUrl && !isBuiltinProject(projectUrl) && isProjectTrusted(projectUrl)) {
                setProjectTrusted(projectUrl, false);
                restart();
            }
        },
        readOnly: true,
        userOnly: true
    });

    command.define("Extensions:Network Access", {
        doc: "Show which servers extensions may connect to without asking, and take these permissions back.",
        exec: function() {
            editor.getActiveEditor().blur();
            showGrants().then(function() {
                editor.getActiveEditor().focus();
            });
        },
        readOnly: true,
        userOnly: true
    });

    if (folderId(projectUrl)) {
        command.define("Project:Forget Folder", {
            doc: "Remove what this browser remembers about this folder. The files stay.",
            exec: function() {
                zed.getService("ui").prompt({
                    message: "Forget " + opts.get("title") + "? The folder and its files stay as they are."
                }).then(function(yes) {
                    if (!yes) {
                        return;
                    }
                    return sessionManager.saveAll().then(function(saved) {
                        if (!saved) {
                            return zed.getService("ui").prompt({
                                message: "Not forgotten: there are unsaved changes."
                            });
                        }
                        return forgetFolder(folderId(projectUrl)).then(function() {
                            return zed.getService("history").removeProject(projectUrl);
                        }).then(function() {
                            location.href = "editor.html";
                        });
                    });
                });
            },
            readOnly: true,
            userOnly: true
        });
    }

    // Tell the user when part of the project's configuration was left out
    eventbus.on("configchanged", function() {
        trustUi.showNotice(config.getProjectReport(), canBeTrusted(projectUrl) ? askToTrust : null);
    });

    // Another tab of this project changed the decision
    window.addEventListener("storage", function(event) {
        if (event.key === TRUST_STORAGE_KEY && isProjectTrusted(projectUrl) !== trustedAtStart) {
            restart();
        }
    });

    register();
}
