/**
 * This module implements miscelaneous file operations (delete, rename)
 */
/* global _*/
import path from "./lib/path.js";
import { describeError } from "./lib/notices.js";
import { isInternalDocument, isProjectFile } from "./lib/internal_docs.ts";
import { showCommandFailure } from "./lib/command_failure.ts";
import { debug } from "./lib/debug_log.ts";

plugin.consumes = ["ui", "eventbus", "command", "fs", "session_manager", "goto"];
export default plugin;

function plugin(options, imports, register) {
    var useragent = ace.require("ace/lib/useragent");

    var ui = imports.ui;
    var eventbus = imports.eventbus;
    var command = imports.command;
    var fs = imports.fs;
    var session_manager = imports.session_manager;
    var goto = imports.goto;

    // The start page, the log and the like are not files of the project
    function refuseInternal(command, edit, path) {
        if (!isProjectFile(path)) {
            showCommandFailure(command, path ? path + " is not a file of the project." : "No file is open here.");
            return true;
        }
        return false;
    }

    // Before the user is asked anything about what cannot be done here
    function refuseHere(command, operation) {
        var reason = fs.refuses && fs.refuses[operation];
        if (reason) {
            showCommandFailure(command, reason);
        }
        return !!reason;
    }

    function confirmDelete(edit, path) {
        return ui.prompt({
            message: "Are you sure you want to delete " + path + "?"
        }).then(function(yes) {
            if (yes) {
                // Of another file nothing would say that it has ended
                if (edit.getSession().filename === path) {
                    eventbus.emit("sessionactivitystarted", edit.getSession(), "Deleting");
                }
                return session_manager.deleteFile(path).catch(function(err) {
                    return report(edit, "Could not delete " + path, err);
                });
            }
        });
    }

    function report(edit, what, err) {
        var message = what + ": " + describeError(err);
        eventbus.emit("sessionactivityfailed", edit.getSession(), message);
        return ui.prompt({
            message: message,
            height: 130
        });
    }

    // Paths typed by the user, in the form the editor uses
    function absolute(newPath) {
        return newPath[0] === "/" ? newPath : "/" + newPath;
    }

    /**
     * Resolves to true if `newPath` may be written: nothing is there, on disk
     * or unsaved in the editor, or the user agrees to replace it. If that
     * cannot be found out, it rejects.
     */
    function mayWrite(newPath) {
        if (newPath[newPath.length - 1] === "/") {
            return Promise.reject("Cannot create files ending with /");
        }
        function confirm() {
            return ui.prompt({
                message: "Are you sure you want to replace the current file at " + newPath + "?"
            });
        }
        return fs.readFile(newPath, true).then(confirm, function(err) {
            if (err !== 404) {
                return Promise.reject(err);
            }
            var open = session_manager.getSessions()[newPath];
            return open && session_manager.hasUnsavedChanges(open) ? confirm() : true;
        });
    }

    function renameFile(edit) {
        var session = edit.getSession();
        var path = session.filename;
        debug("Filename", path);
        return ui.prompt({
            message: "New name:",
            input: path
        }).then(function(newPath) {
            if (!newPath || session.dontPersist) {
                return;
            }
            newPath = absolute(newPath);
            var same = useragent.isMac ? path.toLowerCase() === newPath.toLowerCase() : path === newPath;
            if (same) {
                return;
            }
            eventbus.emit("sessionactivitystarted", session, "Renaming");
            // On a case-insensitive disk "a.txt" and "A.txt" are one file:
            // writing the new one and deleting the old would delete both
            var sameFile = fs.isSameFile ? fs.isSameFile(path, newPath) : Promise.resolve(false);
            return sameFile.then(function(one) {
                return one ? Promise.reject("the disk does not tell " + path + " and " + newPath +
                    " apart; rename it to something else first") : mayWrite(newPath);
            }).then(function(yes) {
                if (!yes) {
                    eventbus.emit("sessionactivitycompleted", session);
                    return;
                }
                // TODO: Copy session state
                return session_manager.renameFile(path, newPath).then(function() {
                    return session_manager.go(newPath, edit);
                });
            }).catch(function(err) {
                return report(edit, "Could not rename " + path, err);
            });
        });
    }

    function copyFile(edit) {
        var session = edit.getSession();
        var path = session.filename;
        debug("Filename", path);
        ui.prompt({
            message: "Copy to path:",
            // Text of the editor's own documents can be copied into a file
            input: isInternalDocument(path) ? "/" : path
        }).then(function(newPath) {
            if (!newPath || absolute(newPath) === path) {
                return;
            }
            newPath = absolute(newPath);
            eventbus.emit("sessionactivitystarted", session, "Copying");
            return mayWrite(newPath).then(function(yes) {
                if (!yes) {
                    eventbus.emit("sessionactivitycompleted", session);
                    return;
                }
                return session_manager.replaceFile(newPath, session.getValue()).then(function() {
                    // TODO: Copy session state
                    eventbus.emit("sessionactivitycompleted", session);
                    return session_manager.go(newPath, edit);
                });
            }).catch(function(err) {
                return report(edit, "Could not copy to " + newPath, err);
            });
        });
    }

    command.define("File:New", {
        doc: "Create a new file",
        exec: function(edit, session) {
            var currentPath = session.filename;
            var dir = path.dirname(currentPath);
            command.exec("Navigate:Goto", edit, session, dir + "/");
        },
        readOnly: true
    });

    command.define("File:Delete", {
        doc: "Remove the current file from disk.",
        // The file tree names another file than the one shown
        exec: function(edit, session, target) {
            var path = typeof target === "string" ? target : edit.getSession().filename;
            if (refuseInternal("File:Delete", edit, path) || refuseHere("File:Delete", "delete")) {
                return;
            }
            confirmDelete(edit, path);
        }
    });

    command.define("File:Rename", {
        doc: "Rename the current file on disk.",
        exec: function(edit) {
            if (refuseInternal("File:Rename", edit, edit.getSession().filename) || refuseHere("File:Rename", "rename")) {
                return;
            }
            renameFile(edit);
        }
    });

    command.define("File:Copy", {
        doc: "Copy the current file to a new path on disk.",
        exec: function(edit) {
            copyFile(edit);
        }
    });

    command.define("File:Delete Tree", {
        doc: "Recursively delete a directory, and all subdirectories and files contained within.",
        exec: function(edit, session, folder) {
            if (refuseHere("File:Delete Tree", "delete")) {
                return;
            }
            ui.prompt({
                message: "Prefix of tree to delete:",
                // Filled in by the file tree
                input: typeof folder === "string" ? folder : ""
            }).then(function(prefix) {
                if (prefix) {
                    ui.prompt({
                        message: "Are you sure you want to delete all files under " + prefix + "?"
                    }).then(function(yes) {
                        if (!yes) {
                            return;
                        }
                        // A directory: "/dir" does not take "/directory" along
                        var directory = prefix.replace(/\/*$/, "/");
                        return fs.listFiles().then(function(files) {
                            files = _.filter(files, function(path) {
                                return path === prefix || path.indexOf(directory) === 0;
                            });
                            return Promise.all(files.map(function(file) {
                                return session_manager.deleteFile(file);
                            })).then(function() {
                                goto.fetchFileList();
                                debug("All files under", prefix, "removed!");
                            });
                        }).catch(function(err) {
                            goto.fetchFileList();
                            return ui.prompt({
                                message: "Could not delete everything under " + prefix + ": " + describeError(err),
                                height: 130
                            });
                        });
                    });
                }
            });
        },
        readOnly: true
    });

    register();
}
