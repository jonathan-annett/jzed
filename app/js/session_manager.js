/**
 * This module handles all open editor sessions (i.e. all open files, opening them etc.)
 */
/*global ace, _ */
import async from "./lib/async.js";
import locator from "./lib/locator.js";
import opts from "./lib/options.js";
import keyedQueue from "./lib/keyed_queue.js";
import { offerRecovery } from "./lib/recovery_ui.js";
import { showNotice, clearNotice, describeError } from "./lib/notices.js";
import { markFirst } from "./lib/marks.ts";
import { debug } from "./lib/debug_log.ts";

plugin.consumes = ["config", "eventbus", "editor", "state", "ui", "command", "fs", "window"];
plugin.provides = ["session_manager"];
export default plugin;

function plugin(options, imports, register) {
    var Range = ace.require("ace/range").Range;
    var UndoManager = ace.require("ace/undomanager").UndoManager;

    var config = imports.config;
    var eventbus = imports.eventbus;
    var fs = imports.fs;
    var editor = imports.editor;
    var state = imports.state;
    var ui = imports.ui;
    var command = imports.command;
    var win = imports.window;

    eventbus.declare("switchsession");
    eventbus.declare("newfilecreated");
    eventbus.declare("filedeleted");
    eventbus.declare("newsession");
    eventbus.declare("sessionbeforesave");
    eventbus.declare("sessionsaved");
    eventbus.declare("filechanged");
    eventbus.declare("sessionchanged");
    eventbus.declare("sessionupdated");
    eventbus.declare("allsessionsloaded");
    eventbus.declare("inited");

    // How long a shared document has to be left alone, by everybody, until those
    // who wait for a saved file are told
    var QUIET = 1000;

    var sessions = {};
    // Reads, writes and deletes of one file happen one at a time
    var inTurn = keyedQueue();
    // path -> promise of the session being loaded
    var loading = {};
    // Saved state of documents that could not be read at start: kept as it is
    var unrestored = {};

    // Used to detect changes in editor state
    var oldstateJSON = null;

    var api = {
        specialDocs: {}, // {content: ..., mode: ..., readonly: true}
        hook: function() {
            async.waitForEvents(eventbus, ["loadedfilelist", "stateloaded", "configchanged"], function() {
                ui.unblockUI();
                eventbus.emit("inited");
            });

            // Modes have been loaded, let's iterate over all to setup the right one
            eventbus.on("modesloaded", function(modes) {
                _.each(sessions, function(session) {
                    modes.setSessionMode(session, modes.getModeForSession(session));
                });
            });

            eventbus.on("switchsession", function(edit, newSession, prevSession) {
                saveSession(prevSession);
            });

            // The page may be on its way out, without a later chance
            document.addEventListener("visibilitychange", function() {
                if (document.hidden) {
                    keepAllUnsaved();
                }
            });
            window.addEventListener("pagehide", keepAllUnsaved);

            eventbus.once("allsessionsloaded", function() {
                if (fs.recovery) {
                    offerRecovery(fs, restoreCopy).catch(function(err) {
                        console.error("Could not look for unsaved text", err);
                    });
                }
            });

            win.setCloseHandler(function() {
                saveAll().then(function(saved) {
                    if (saved) {
                        win.close(true);
                    }
                });
            });

        },
        saveSession: saveSession,
        saveAll: saveAll,
        hasUnsavedChanges: hasUnsavedChanges,
        go: go,
        handleChangedFile: handleChangedFile,
        renameFile: renameFile,
        deleteFile: deleteFile,
        replaceFile: replaceFile,
        bind: bind,
        unbind: unbind,
        holdAndSave: holdAndSave,
        refusalsChanged: refusalsChanged,
        backup: backup,
        getSession: function(path) {
            return sessions[path] || api.specialDocs[path];
        },
        getSessions: function() {
            return sessions;
        },
        deleteSession: function(path) {
            if (sessions[path]) {
                release(sessions[path]);
                delete sessions[path];
            }
        }
    };

    function setupSave(session) {
        session.editVersion = 0;
        session.on('change', function(delta) {
            // What others do is no edit of this user: `received` is told
            if (session.ignoreChange || session.live && session.live.receiving) {
                return;
            }
            eventbus.emit("sessionchanged", session, delta);
            if(session.dontPersist) {
                return;
            }
            if (session.live) {
                // It is in the shared text already. Nothing to save
                savedSoon(session);
                return;
            }
            session.editVersion++;
            session.dirty = true;
            scheduleSave(session);
        });
        sessions[session.filename] = session;
    }

    function scheduleSave(session) {
        clearTimeout(session.saveTimer);
        var saveTimeout = config.getPreference("saveTimeout");
        if (saveTimeout > 0) {
            session.saveTimer = setTimeout(function() {
                saveSession(session);
            }, saveTimeout);
        }
    }

    /**
     * A shared document is written nowhere from here, but others wait for a saved
     * file (the served pages, the configuration). They are told when nobody has
     * changed it for a moment.
     */
    function savedSoon(session) {
        clearTimeout(session.saveTimer);
        session.saveTimer = setTimeout(function() {
            if (session.live.state === "live") {
                eventbus.emit("sessionsaved", session);
            }
        }, QUIET);
    }

    /**
     * Binds the document to its shared text, where the project has such: from
     * then on it is never dirty, watched or written. It was made from `base`;
     * `own` if this user has just created the file.
     */
    function goLive(session, base, own) {
        if (!fs.openLive || session.live || session.dontPersist || session.discarded) {
            return;
        }
        var path = session.filename;
        var alwaysReadOnly = byItself(session);
        // Null: this file is not shared, though others of the project are
        var live = fs.openLive(path, session, {
            view: function() {
                // Hidden documents are scrolled in lines of the same height
                var editors = editor.getEditors(true);
                var edit = editors.filter(function(edit) {
                    return edit.getSession() === session;
                })[0] || editors[0];
                return edit ? { lineHeight: edit.renderer.lineHeight, height: edit.container.clientHeight } : null;
            },
            received: function() {
                eventbus.emit("sessionupdated", session);
                savedSoon(session);
            },
            stateChanged: function() {
                clearTimeout(session.saveTimer);
                showReadOnly(session, alwaysReadOnly || live.readOnly);
            },
            moved: function(to) {
                // Not inside the change that it was found in
                setTimeout(function() {
                    follow(session, to);
                });
            }
        });
        if (!live) {
            return;
        }
        session.live = live;
        try {
            live.start(base, own);
        } catch (err) {
            // Not only text. It can be read; writing it is refused
            console.error("Could not share the document", path, err);
            release(session);
            delete session.live;
            return;
        }
        clearTimeout(session.saveTimer);
        unwatch(session);
        session.dirty = false;
        session.conflict = false;
        if (live.readOnly && !alwaysReadOnly) {
            showReadOnly(session, true);
        }
    }

    /**
     * Binds an open document to the shared text that its file has got since, as when
     * the folder begins to be shared. Unsaved changes go into the shared text.
     * `prepare` brings that text up to date with the file. No save comes in between,
     * or the document would be given the text from before it.
     */
    function bind(path, prepare) {
        return inTurn(path, function() {
            return prepare().then(function() {
                var session = sessions[path];
                // Who has to answer a question about it first, or has not written it yet, stays apart
                if (session && !session.live && !session.conflict && !session.newFile && !session.readOnly && typeof session.savedValue === "string") {
                    goLive(session, session.savedValue);
                }
            });
        });
    }

    /**
     * Makes a bound document an ordinary one again, with the text that it has.
     * `base` is what its file is known to have. If that is another text, or not
     * known, the document is unsaved, and the usual rules decide what is written.
     */
    function unbind(path, base) {
        var session = sessions[path];
        if (!session || !session.live) {
            return Promise.resolve();
        }
        var wasReadOnly = session.live.readOnly;
        release(session);
        delete session.live;
        // The steps of the shared text went with it
        session.setUndoManager(new UndoManager());
        session.conflict = false;
        session.savedValue = base;
        session.newFile = base === undefined;
        session.dirty = base === undefined || lines(base) !== lines(session.getValue());
        if (wasReadOnly) {
            showReadOnly(session, false);
        }
        if (session.dirty) {
            session.editVersion++;
            keep(session);
            return saveSession(session);
        }
        watch(session);
        return fs.readFile(path).then(function() {
            return handleChangedFile(path);
        }, function(err) {
            if (err === 404 && sessions[path] === session && !session.dirty) {
                // Its text may be nowhere else, so it is not dropped as a saved document would be
                session.dirty = true;
                handleDeletedFile(path);
                keep(session);
            }
        });
    }

    function lines(text) {
        return text.replace(/\r\n|\r/g, "\n");
    }

    function release(session) {
        clearTimeout(session.saveTimer);
        if (session.live) {
            session.live.release();
        }
    }

    /**
     * True while the user has made the whole project read only, which its file
     * system says (`refuses.edit`): no document of it takes typing then
     */
    function projectReadOnly() {
        return !!(fs.refuses && fs.refuses.edit);
    }

    /** Whether the document would be read only in a project that is not */
    function byItself(session) {
        return "ownReadOnly" in session ? !!session.ownReadOnly : !!session.readOnly;
    }

    /** `readOnly`: by itself. In a read-only project it is so in any case */
    function setReadOnly(session, readOnly) {
        session.ownReadOnly = !!readOnly;
        session.readOnly = !!readOnly || projectReadOnly();
    }

    /**
     * For a project that is about to be made read only: stops the typing in
     * every editor, and saves what is unsaved. Resolves to true if nothing is
     * left to write. The caller then calls `refusalsChanged`, whatever came of
     * it: that gives the editors back what their documents allow.
     */
    function holdAndSave() {
        editor.getEditors(true).forEach(function(edit) {
            edit.setReadOnly(true);
        });
        return saveAll().then(function(saved) {
            // A write that was under way for another reason is over by now, too
            return saved && Object.keys(sessions).every(function(path) {
                return !hasUnsavedChanges(sessions[path]);
            });
        });
    }

    /**
     * The file system refuses something else than before (`refuses` in the
     * contract): the open documents and the editors follow.
     */
    function refusalsChanged() {
        var changed = [];
        Object.keys(sessions).forEach(function(path) {
            var session = sessions[path];
            if (session.dontPersist) {
                return;
            }
            if (session.moving) {
                // What it goes back to when the rename or delete is over
                var before = "ownReadOnly" in session ? !!session.ownReadOnly : !!session.wasReadOnly;
                session.ownReadOnly = before;
                session.wasReadOnly = before || projectReadOnly();
                return;
            }
            var was = !!session.readOnly;
            if (!was && session.dirty && projectReadOnly()) {
                // Unsaved text that nothing saved first: another tab made the
                // project read only. The document stays as it is, so that the
                // text still counts as unsaved, and each save says why it fails
                return;
            }
            setReadOnly(session, byItself(session));
            if (was !== session.readOnly) {
                changed.push(session);
            }
            if (was && !session.readOnly) {
                // Not watched while nothing could be written
                watch(session);
            }
        });
        editor.getEditors(true).forEach(function(edit) {
            var session = edit.getSession();
            // `holdAndSave` may have stopped an editor whose document is as it was
            if (changed.indexOf(session) !== -1 || edit.getReadOnly() !== !!session.readOnly) {
                // Also tells the title bar
                editor.switchSession(session, edit);
            }
        });
    }

    function showReadOnly(session, readOnly) {
        setReadOnly(session, readOnly);
        editor.getEditors(true).forEach(function(edit) {
            if (edit.getSession() === session) {
                // Also tells the title bar
                editor.switchSession(session, edit);
            }
        });
    }

    /** The file of a shared document was given another name by somebody else */
    function follow(session, to) {
        var path = session.filename;
        if (sessions[path] !== session) {
            return;
        }
        var shown = editor.getEditors(true).filter(function(edit) {
            return edit.getSession() === session;
        });
        var sessionState = editor.getSessionState(session);
        forgetSession(path);
        eventbus.emit("filedeleted", path);
        (shown.length ? go(to, shown[0]) : loadFile(to)).then(function(moved) {
            editor.setSessionState(moved, sessionState);
        }).catch(function(err) {
            console.error("Could not open the renamed file", err);
        });
    }

    // A copy of unsaved text in this browser, where the backend offers that
    function keep(session) {
        if (fs.recovery && session.dirty && !session.dontPersist && !session.discarded) {
            fs.recovery.keep(session.filename, session.getValue(), session.savedValue);
        }
    }

    function drop(path) {
        if (fs.recovery) {
            fs.recovery.drop(path);
        }
    }

    function keepAllUnsaved() {
        Object.keys(sessions).forEach(function(path) {
            keep(sessions[path]);
        });
    }

    /**
     * Puts recovered text back as unsaved changes. The file is only written if
     * it still is what it was when the copy was taken; otherwise the usual
     * conflict handling decides.
     */
    function restoreCopy(copy) {
        return go(copy.path).then(function(session) {
            if (session.live) {
                return restoreShared(session, copy);
            }
            setText(session, copy.text);
            session.savedValue = copy.base;
            session.newFile = session.newFile || copy.base === undefined;
            return saveSession(session);
        });
    }

    // The others may have gone on. What cannot be combined with their text is put
    // beside it, not over it
    function restoreShared(session, copy) {
        if (session.live.state === "live" && session.live.combine(copy.text, copy.base)) {
            return;
        }
        return backup(copy.path, copy.text).then(function(backupPath) {
            eventbus.emit("newfilecreated", backupPath);
            showNotice("restored:" + copy.path, copy.path + " has been changed since. The text that was kept is in " +
                backupPath + ".", undefined, "info");
        });
    }

    // Replaces the text as an edit: it can be undone and will be saved
    function setText(session, text) {
        if (session.live) {
            session.live.setText(text);
            return;
        }
        var last = session.getLength() - 1;
        session.replace(new Range(0, 0, last, session.getLine(last).length), text);
    }

    /**
     * Combines a change made on disk with the unsaved changes, if the backend
     * can do so without guessing. The document then has both, and is unsaved.
     */
    function merge(session, theirs) {
        if (!fs.merge || !session.dirty || typeof session.savedValue !== "string") {
            return false;
        }
        var change = fs.merge(session.savedValue, session.getValue(), theirs);
        if (change === "conflict") {
            return false;
        }
        session.savedValue = theirs;
        session.conflict = false;
        if (change) {
            replaceLines(session, change);
            showNotice("merge:" + session.filename, session.filename + " changed on disk. Those changes " +
                "were combined with your unsaved ones; undo takes them out again.");
        }
        return true;
    }

    function replaceLines(session, change) {
        var start = change.start;
        var end = start + change.remove;
        var length = session.getLength();
        var lines = change.lines;
        if (end < length) {
            session.replace(new Range(start, 0, end, 0), lines.map(function(line) {
                return line + "\n";
            }).join(""));
        } else if (start === 0) {
            setText(session, lines.join("\n"));
        } else {
            session.replace(
                new Range(start - 1, session.getLine(start - 1).length, length - 1, session.getLine(length - 1).length),
                lines.map(function(line) {
                    return "\n" + line;
                }).join(""));
        }
    }

    function hasUnsavedChanges(session) {
        return !!session.dirty && !session.dontPersist && (!session.readOnly || !!session.moving);
    }

    /**
     * Writes the document if it has unsaved changes. Resolves to true if
     * nothing is left to write and to false otherwise (the user has been told
     * why); never rejects.
     *
     * `options.now` is for a page that is going away: the write is started at
     * once, without first looking whether the file changed on disk.
     */
    function saveSession(session, options) {
        var path = session.filename;
        if (options && options.now && path) {
            // Before anything that might not finish
            keep(session);
        }
        if (!path || !session.dirty || session.readOnly || session.discarded) {
            return Promise.resolve(!hasUnsavedChanges(session));
        }
        if (options && options.now && !inTurn.busy(path) && !session.conflict) {
            var written = write(session);
            inTurn(path, function() {
                return written;
            });
            return written;
        }
        return inTurn(path, function() {
            return checkAndWrite(session);
        });
    }

    function saveAll() {
        return Promise.all(Object.keys(sessions).map(function(path) {
            return saveSession(sessions[path]);
        })).then(function(results) {
            return results.every(Boolean);
        });
    }

    // Never writes over a version of the file that the editor has not seen
    function checkAndWrite(session) {
        if (session.discarded || !session.dirty) {
            return true;
        }
        if (session.conflict) {
            return conflicted(session);
        }
        return fs.readFile(session.filename).then(function(text) {
            if (text !== session.savedValue && text !== session.getValue() && !merge(session, text)) {
                return conflicted(session);
            }
            return write(session);
        }, function(err) {
            // Not there: a new file, or one deleted since
            return err === 404 ? write(session) : saveFailed(session, err);
        });
    }

    function conflicted(session) {
        session.conflict = true;
        keep(session);
        askAboutConflict(session);
        return false;
    }

    function write(session) {
        var path = session.filename;
        eventbus.emit("sessionactivitystarted", session, "Saving");
        if (!fs.openLive) {
            eventbus.emit("sessionbeforesave", session);
        }
        // Edits made while the write is running are not part of it
        var version = session.editVersion;
        var content = session.getValue();
        return new Promise(function(resolve) {
            // A backend that can, refuses to replace anything but what the
            // document was read from
            resolve(fs.writeChecked ? fs.writeChecked(path, content, session.savedValue) : fs.writeFile(path, content));
        }).then(function(stored) {
            // The backend may have had to store another text (see the contract)
            session.savedValue = typeof stored === "string" ? stored : content;
            if (session.editVersion === version) {
                if (session.savedValue !== content) {
                    loadText(session, session.savedValue);
                }
                session.dirty = false;
                drop(path);
            }
            clearNotice("save:" + path);
            eventbus.emit("sessionactivitycompleted", session);
            if (session.newFile) {
                // Only now does it exist and belong in the file list
                session.newFile = false;
                eventbus.emit("newfilecreated", path, session);
                goLive(session, session.savedValue, true);
                watch(session);
            }
            eventbus.emit("sessionsaved", session);
            return !session.dirty;
        }, function(err) {
            if (err && err.code === "conflict") {
                // It changed between being looked at and being written
                eventbus.emit("sessionactivityfailed", session, "Changed on disk");
                return conflicted(session);
            }
            return saveFailed(session, err);
        });
    }

    function saveFailed(session, err) {
        keep(session);
        console.error("Failed to save", session.filename, err);
        eventbus.emit("sessionactivityfailed", session, "Failed to save");
        showNotice("save:" + session.filename, "Could not save " + session.filename + " (" + describeError(err) +
            "). The changes are still in the editor, not in the file. Keep this window open, and open the file and run File:Save to try again.");
        return false;
    }

    /** Replaces the whole document with what is on disk */
    function loadText(session, text) {
        if (session.live) {
            // Only what differs, or it would take away what others are typing
            session.live.setText(text);
            return;
        }
        clearTimeout(session.saveTimer);
        session.ignoreChange = true;
        try {
            // Save scroll/cursor state
            var scrollTop = session.getScrollTop();
            var scrollLeft = session.getScrollLeft();
            var cursorPos = session.selection.getCursor();

            var lineCount = session.getLength();
            var range = new Range(0, 0, lineCount, session.getLine(lineCount - 1).length);

            session.replace(range, text);

            // Restore
            session.selection.clearSelection();
            session.selection.moveCursorToPosition(cursorPos);
            session.setScrollTop(scrollTop);
            session.setScrollLeft(scrollLeft);
        } finally {
            session.ignoreChange = false;
        }
        session.savedValue = text;
        session.editVersion++;
        session.dirty = false;
        session.conflict = false;
        clearNotice("save:" + session.filename);
        drop(session.filename);
    }

    function isConfigProject() {
        return opts.get("url").indexOf("config:") === 0;
    }

    /**
     * Looks at a file that may have changed on disk. With `discard` the
     * document takes the disk version whatever it holds (File:Reload).
     */
    function readChanges(session, discard) {
        if (session.discarded) {
            return Promise.resolve();
        }
        return fs.readFile(session.filename).then(function(text) {
            if (text !== session.savedValue) {
                // Changed by something else than this editor's save
                eventbus.emit("filechanged", session.filename);
            }
            if (discard) {
                return loadText(session, text);
            }
            if (text === session.getValue()) {
                session.savedValue = text;
                session.dirty = false;
                session.conflict = false;
                drop(session.filename);
            } else if (text !== session.savedValue) {
                // Don't do the asking for a reload dance when this is the
                // config project, or if the preference to automatically revert
                // is set; but never drop unsaved changes without asking
                if (!session.dirty && !session.conflict && (isConfigProject() || config.getPreference("globalAutoRevert"))) {
                    loadText(session, text);
                } else if (!session.conflict && merge(session, text)) {
                    scheduleSave(session);
                } else {
                    conflicted(session);
                }
            }
        });
    }

    function askAboutConflict(session) {
        if (session.asking) {
            return;
        }
        session.asking = true;
        var path = session.filename;
        var unsaved = session.dirty;
        ui.prompt({
            message: "File '" + path + "' changed on disk" + (unsaved ? " and you have unsaved changes" : "") +
                ", reload (Ok) or keep " + (unsaved ? "yours" : "original") + " (Cancel)?",
            height: 130,
            clickOnly: unsaved
        }).then(function(reload) {
            session.asking = false;
            return inTurn(path, function() {
                return resolveConflict(session, reload);
            });
        }).catch(function(err) {
            console.error("Could not resolve the change to", path, err);
        });
    }

    function resolveConflict(session, reload) {
        var path = session.filename;
        if (!session.conflict || session.discarded) {
            return;
        }
        function keepMine() {
            session.conflict = false;
            session.dirty = true;
            return write(session);
        }
        return fs.readFile(path).then(function(text) {
            if (reload) {
                loadText(session, text);
                if (fs.openLive) {
                    session.newFile = false;
                    goLive(session, text);
                }
                return;
            }
            // Create backup of changed file on disk
            return backup(path, text).then(function(backupPath) {
                console.log("Did not reload file, saved backup of disk-version in", backupPath);
                eventbus.emit("newfilecreated", backupPath);
                session.savedValue = text;
                return keepMine();
            });
        }, function(err) {
            return err === 404 ? keepMine() : Promise.reject(err);
        }).catch(function(err) {
            // The conflict stays, so nothing is written until it is resolved
            showNotice("save:" + path, "Did not write " + path + ": the version on disk could not be " +
                (reload ? "read" : "backed up") + " (" + describeError(err) + ").");
        });
    }

    // Writes to the first of path.bak, path.bak2, ... that is free
    function backup(path, text, number) {
        number = number || 1;
        var backupPath = path + ".bak" + (number > 1 ? number : "");
        return fs.readFile(backupPath).then(function(existing) {
            return existing === text ? backupPath : backup(path, text, number + 1);
        }, function(err) {
            if (err !== 404) {
                return Promise.reject(err);
            }
            return fs.writeFile(backupPath, text).then(function() {
                return backupPath;
            });
        });
    }

    /**
     * Reloads a file when it has been changed on disk (observed by a file
     * watcher), or, with `options.discard`, because the user asks to
     */
    function handleChangedFile(path, options) {
        var session = sessions[path];
        if (!session || session.dontPersist || session.live) {
            return Promise.resolve();
        }
        return inTurn(path, function() {
            return readChanges(session, options && options.discard);
        }).catch(function(err) {
            console.error("Could not load file:", path, err);
            eventbus.emit("sessionactivityfailed", session, "Could not reload: " + describeError(err));
        });
    }

    function handleDeletedFile(path) {
        var session = sessions[path];
        if (!session || session.newFile || session.moving) {
            return;
        }
        if (session.dirty || session.conflict) {
            // Unsaved changes are not thrown away; saving creates the file again
            session.newFile = true;
            session.conflict = false;
            session.savedValue = undefined;
            showNotice("save:" + path, path + " was deleted on disk. It has unsaved changes, which are kept: " +
                "saving creates the file again.");
        } else {
            debug("File deleted", path);
            forgetSession(path);
            eventbus.emit("filedeleted", path);
        }
    }

    /** Drops an open document: it will not be written again */
    function forgetSession(path) {
        var session = sessions[path];
        if (session) {
            session.discarded = true;
            release(session);
            unwatch(session);
            delete sessions[path];
        }
        delete unrestored[path];
        drop(path);
        clearNotice("save:" + path);
    }

    // No edits while the file is being renamed or deleted: they would be lost
    function setMoving(session, moving) {
        if (moving === !!session.moving) {
            return;
        }
        if (moving) {
            session.wasReadOnly = session.readOnly;
        }
        session.moving = moving;
        session.readOnly = moving || session.wasReadOnly;
        editor.getEditors(true).forEach(function(edit) {
            if (edit.getSession() === session) {
                edit.setReadOnly(!!session.readOnly);
            }
        });
    }

    /**
     * Runs `task`, which does away with the file at `path`, after the reads and
     * writes of it that are under way. If it fails the document stays.
     */
    function retire(path, task) {
        var session = sessions[path];
        if (session) {
            clearTimeout(session.saveTimer);
            setMoving(session, true);
        }
        return inTurn(path, function() {
            return task(session).then(function() {
                forgetSession(path);
            });
        }).catch(function(err) {
            if (session) {
                setMoving(session, false);
                if (session.dirty) {
                    scheduleSave(session);
                }
            }
            return Promise.reject(err);
        });
    }

    function deleteFile(path) {
        return retire(path, function() {
            return fs.deleteFile(path);
        }).then(function() {
            eventbus.emit("filedeleted", path);
        });
    }

    /**
     * Writes `content` over whatever is at `path`. An open document for it is
     * dropped, so that it cannot save over the new content, and taken out of
     * any split that shows it.
     */
    function replaceFile(path, content) {
        var wasOpen = !!sessions[path];
        return retire(path, function() {
            return new Promise(function(resolve) {
                resolve(fs.writeFile(path, content));
            });
        }).then(function() {
            if (wasOpen) {
                eventbus.emit("filedeleted", path);
            }
            eventbus.emit("newfilecreated", path);
        });
    }

    /** Writes the open document to `newPath` and deletes the file at `path` */
    function renameFile(path, newPath) {
        if (fs.refuses && fs.refuses.rename) {
            return Promise.reject(new Error(fs.refuses.rename));
        }
        var content = sessions[path].getValue();
        return replaceFile(newPath, content).then(function() {
            return retire(path, function(session) {
                // It may have changed since it was written
                var latest = session.getValue();
                return (latest === content ? Promise.resolve() : fs.writeFile(newPath, latest)).then(function() {
                    return fs.deleteFile(path);
                });
            });
        }).then(function() {
            eventbus.emit("filedeleted", path);
        });
    }

    // TODO: Move this to state.js?
    function updateState() {
        state.set("session.current", editor.getEditors().map(function(e) {
            if (e.getSession().dontPersist) {
                return "zed::start";
            } else {
                return e.getSession().filename;
            }
        }));

        var openDocumentList = Object.keys(sessions);

        openDocumentList.sort(function(a, b) {
            var sessionA = sessions[a];
            var sessionB = sessions[b];
            return sessionB.lastUse - sessionA.lastUse;
        });

        var openDocuments = {};
        openDocumentList.slice(0, 25).forEach(function(path) {
            var session = sessions[path];
            if (!session.dontPersist) {
                openDocuments[path] = editor.getSessionState(session);
            }
        });
        Object.keys(unrestored).forEach(function(path) {
            if (!openDocuments[path]) {
                openDocuments[path] = unrestored[path];
            }
        });
        state.set("session.open", openDocuments);

        var stateJSON = state.toJSON();
        if (stateJSON !== oldstateJSON) {
            oldstateJSON = stateJSON;
            state.save().catch(function(err) {
                console.error("Could not save the editor state", err);
                // Try again next time
                oldstateJSON = null;
            });
        }
    }

    function createFileSession(path, content) {
        var session = editor.createSession(path, content);
        setupSave(session);
        return session;
    }

    /**
     * The open document for `path`, read from disk if there is none yet.
     * `fetch`: also if that means to ask another computer and to wait for it
     */
    function loadFile(path, fetch) {
        if (sessions[path]) {
            return Promise.resolve(sessions[path]);
        }
        if (!loading[path]) {
            loading[path] = inTurn(path, function() {
                return fetch && fs.fetchFile ? fs.fetchFile(path) : fs.readFile(path);
            }).then(function(text) {
                delete loading[path];
                if (sessions[path]) {
                    return sessions[path];
                }
                var session = createFileSession(path, text);
                session.savedValue = text;
                setReadOnly(session, window.readOnlyFiles && !!window.readOnlyFiles[path]);
                goLive(session, text);
                if (unrestored[path]) {
                    editor.setSessionState(session, unrestored[path]);
                    delete unrestored[path];
                }
                return session;
            }, function(err) {
                delete loading[path];
                return Promise.reject(err);
            });
        }
        return loading[path];
    }

    // Only a file that certainly does not exist is opened as a new, empty one:
    // otherwise the first edit would be saved over a file that was never read
    function openFile(path) {
        return loadFile(path, true).then(function(session) {
            eventbus.emit("newsession", session);
            return session;
        }, function(err) {
            if (err !== 404) {
                return Promise.reject(err);
            }
            if (sessions[path]) {
                return sessions[path];
            }
            debug("Creating new, empty file", path);
            var session = createFileSession(path, "");
            session.newFile = true;
            setReadOnly(session, false);
            return session;
        });
    }

    function openFailed(path, err) {
        console.error("Could not open", path, err);
        var message = "Could not open " + path + " (" + describeError(err) + "). It was left as it is.";
        ui.prompt({
            message: message,
            height: 130
        });
        return message;
    }

    function watch(session) {
        // A file that has not been saved yet is not on disk: a watcher would
        // report it as deleted. Its first save starts one
        if (session.newFile || session.readOnly || session.live || session.filename.indexOf("zed::") === 0) {
            return;
        }
        // Only a document on screen is watched
        var shown = editor.getEditors(true).some(function(edit) {
            return edit.getSession() === session;
        });
        if (!shown) {
            return;
        }
        unwatch(session);
        session.watcherFn = function(path, kind) {
            ui.unblockUI();
            debug("Got watcher fn", path, kind);
            if (kind === "changed") {
                handleChangedFile(path);
            } else if (kind === "deleted") {
                var session = sessions[path];
                handleDeletedFile(path);
                // The watcher is dropped with this notification
                if (session && sessions[path] === session) {
                    setTimeout(function() {
                        if (!session.newFile) {
                            watch(session);
                        }
                    });
                }
            } else {
                console.log("Other kind", kind);
                ui.blockUI("Disconnected, hang on... If this message doesn't disappear within a few seconds: close this window and restart your jZed client.");
            }
        };
        fs.watchFile(session.filename, session.watcherFn);
    }

    function unwatch(session) {
        if (session.watcherFn) {
            fs.unwatchFile(session.filename, session.watcherFn);
            session.watcherFn = null;
        }
    }

    /**
     * Navigates to a file, openeing it if hasn't been opened yet, switching to
     * it if it's already loaded in memory
     */
    function go(path, edit, previousSession) {
        edit = edit || editor.getActiveEditor();
        if (!path) {
            return Promise.reject("No path");
        }

        if (api.specialDocs[path]) {
            var session = api.specialDocs[path];
            show(session);
            return Promise.resolve(session);
        }
        var pathParts = path.split(':');
        if (pathParts[0] !== "zed") {
            path = pathParts[0];
            var loc = pathParts[1];
            if (path[0] !== '/') {
                // Normalize
                path = '/' + path;
            }
        }

        // See if this session is open in another editor, if so: swap 'em
        // This is to ensure you only have a file open in one editor at a time
        editor.getEditors(true).forEach(function(otherEdit) {
            if(edit === otherEdit) {
                return;
            }
            if(otherEdit.session.filename === path) {
                editor.switchSession(edit.session, otherEdit);
            }
        });

        // Check if somebody is not trying to create a file ending with '/'
        if (path[path.length - 1] === '/') {
            eventbus.emit("sessionactivityfailed", previousSession, "Cannot create files ending with /");
            return Promise.reject("Cannot create files ending with /");
        }

        if (sessions[path]) {
            return show(sessions[path]);
        } else if (path.indexOf("zed::") === 0) {
            var readOnly = true;
            if(path.indexOf("|write") !== -1) {
                path = path.substring(0, path.indexOf("|write"));
                readOnly = false;
            }
            var session = editor.createSession(path, "");
            session.readOnly = readOnly;
            session.dontPersist = true;
            sessions[path] = session;
            eventbus.emit("newfilecreated", path, session);
            setupSave(session); // Not really saving, but for listening to change events
            return show(session);
        } else {
            eventbus.emit("sessionactivitystarted", previousSession, "Loading...");
            return openFile(path).then(function(session) {
                eventbus.emit("sessionactivitycompleted", previousSession);
                return show(session);
            }, function(err) {
                eventbus.emit("sessionactivityfailed", previousSession, "Could not open " + path);
                return Promise.reject(openFailed(path, err));
            });
        }

        function show(session) {
            session.lastUse = Date.now();
            previousSession = previousSession || edit.getSession();
            unwatch(previousSession);
            editor.switchSession(session, edit);

            if (loc) {
                setTimeout(function() {
                    locator.jump(loc);
                });
            }

            // File watching
            watch(session);

            return Promise.resolve(session);
        }
    }

    async.waitForEvents(eventbus, ["stateloaded", "modesloaded"], function() {
        var sessionStates = state.get("session.open") || {};

        go("zed::start");
        if (!fs.isEmpty) {
            markFirst("editor-ready");
        }

        Promise.all(Object.keys(sessionStates).map(function(path) {
            var sessionState = sessionStates[path];
            return loadFile(path).then(function(session) {
                editor.setSessionState(session, sessionState);
            }, function(err) {
                // Gone: forget it. Unreadable: keep what was saved about it
                if (err !== 404) {
                    unrestored[path] = sessionState;
                }
            });
        })).then(function() {
            markFirst("sessions-loaded");
            debug("All sessions loaded.");
            var editors = editor.getEditors();
            if (state.get("session.current")) {
                state.get("session.current").forEach(function(path, idx) {
                    go(path, editors[idx]).catch(function(err) {
                        // openFailed has told the user
                        debug("Not reopened:", err);
                    });
                });
            }
            eventbus.emit("allsessionsloaded");
            // Not before: a state written now would be missing documents
            setInterval(updateState, 2500);
            if (fs.firstOpening) {
                var current = state.get("session.current") || [];
                showFirstFile(Object.keys(sessionStates).length > 0 || current.some(function(path) {
                    return path !== "zed::start";
                }));
            }
        });
    });

    /**
     * A project that was fetched or unpacked shows its readme when it is opened
     * for the first time, the way "Open as Preview" in the menu of the file tree
     * does: the file, and beside it its preview if the command for that is
     * there and the file's mode has one. The preview is the user's own or the
     * shipped command, as for any project that is not trusted, and the same
     * frame shows it. Nothing is written but the note that the project has
     * been opened.
     *
     * `remembered`: the project has open files from before, which then stay.
     * If the user has been faster and has opened a file or the bar for it,
     * that counts and the readme is not shown. Whatever fails, the start
     * page stays and nothing is said.
     */
    function showFirstFile(remembered) {
        Promise.resolve().then(function() {
            return fs.firstOpening();
        }).then(function(first) {
            if (!first || remembered || !untouched("")) {
                return;
            }
            // Not `go`, which asks the user what to do about a file that it cannot read
            return loadFile(first.path, true).then(function(session) {
                var edit = editor.getActiveEditor();
                // The user may have opened something in the meantime
                if (!untouched(first.path) || sessions[first.path] !== session) {
                    return;
                }
                eventbus.emit("newsession", session);
                return go(first.path, edit).then(function() {
                    if (first.preview && command.lookup("Split:Preview") &&
                        zed.getService("handlers").handlesFile("preview", first.path) &&
                        ("" + state.get("split")).indexOf("preview-") !== 0) {
                        command.exec("Split:Preview", edit, edit.getSession());
                    }
                });
            });
        }).catch(function(err) {
            debug("The readme was not shown:", err);
        });
    }

    /**
     * True while the user has done nothing yet: no file but `except` has been
     * opened, the start page is shown in every split, and the bar that goes to
     * files and runs commands (`ui.filterBox`) is not open. Showing a file
     * beside its preview would close that bar under the user's hands.
     */
    function untouched(except) {
        return !document.getElementById("goto") && Object.keys(sessions).every(function(path) {
            return path === except || path.indexOf("zed::") === 0;
        }) && editor.getEditors().every(function(edit) {
            return edit.getSession().filename === "zed::start";
        });
    }

    ui.blockUI("Loading. One moment please...");

    command.define("File:Reload", {
        doc: "Re-read this file from disk, reverting any unsaved changes.",
        exec: function(edit, session) {
            handleChangedFile(session.filename, {
                discard: true
            });
        },
        readOnly: true
    });

    /**
     * The only time that handlers may tidy a shared document: if they did it
     * whenever it is quiet, two editors would tidy it against each other.
     */
    function saveShared(session) {
        if (session.live && session.live.state === "removed") {
            // Creates the file again, which binds the document to it
            return inTurn(session.filename, function() {
                return write(session);
            });
        }
        if (session.readOnly || session.discarded || session.dontPersist || !session.live && !session.dirty) {
            return;
        }
        eventbus.emit("sessionbeforesave", session);
        if (session.live) {
            clearTimeout(session.saveTimer);
            eventbus.emit("sessionsaved", session);
        } else {
            saveSession(session);
        }
    }

    command.define("File:Save", {
        doc: "Explicitly saves a file, for those who don't trust auto-save",
        exec: function(edit, session) {
            if (fs.openLive) {
                saveShared(session);
            } else {
                saveSession(session);
            }
        },
        readOnly: true
    });

    register(null, {
        session_manager: api
    });
}
