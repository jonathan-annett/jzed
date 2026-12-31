/*global $, _ */
import { isInternalDocument } from "./lib/internal_docs.ts";
import { showNotice, clearNotice, silenceUpdateNotice } from "./lib/notices.js";
import urlOptions from "./lib/options.js";
import { refusal as serveRefusal } from "./static_server.ts";

var SHARE = "Session:Share This Folder";

plugin.consumes = ["eventbus", "goto", "command", "state", "session_manager", "editor", "config", "fs", "handlers"];
plugin.provides = ["tree"];
export default plugin;

function plugin(options, imports, register) {
    var eventbus = imports.eventbus;
    var goto = imports.goto;
    var command = imports.command;
    var session_manager = imports.session_manager;
    var editor = imports.editor;
    var config = imports.config;
    var fs = imports.fs;
    var handlers = imports.handlers;
    var state = imports.state;

    var ignoreActivate = false;
    var treeVisible = false;
    // Set while the tree is shown but has not taken the focus yet
    var pendingFocus = null;
    // The file list the tree was made from, to make it again only for another
    var shownList = null;
    // "Always show the file tree" as the last configuration had it
    var persistent = false;
    // The context menu that is open, and the count of those asked for
    var menu = null;
    var menuAsked = 0;
    // What the menu that is open, or being fetched, is for: kind and path, and
    // once it is open the note its entries were made with
    var menuTarget = null;
    // The code of the menu, as a promise, once it has been asked for: fetched
    // ahead when the tree is first shown, or with the first menu. A fetch that
    // failed is forgotten, so that the next one tries again
    var menuCode = null;
    // Whether fetching ahead has been arranged
    var menuAhead = false;
    // While a fetch ahead is under way that no menu is waiting for: ends the
    // silence about its failure
    var menuQuiet = null;
    // Waiting for a finger to have been down long enough
    var longPress = null;
    var LONG_PRESS = 550;

    var api = {
        buildDirectoryObject: buildDirectoryObject,
        hook: function() {
            eventbus.on("loadedfilelist", updateTree);
            eventbus.on("newfilecreated", updateTree);
            eventbus.on("filedeleted", updateTree);
            // A configuration load shows or hides the tree only if it changes
            // that preference: a tree the user opened stays open
            eventbus.on("configchanged", function() {
                var wanted = !!config.getPreference("persistentTree");
                var was = persistent;
                persistent = wanted;
                if (wanted) {
                    treeVisible = true;
                } else if (was) {
                    hideTree();
                }
                // The hidden files may be others
                updateTree();
            });
        }
    };

    eventbus.declare("tree");
    eventbus.declare("commandtree");

    function buildDirectoryObject(list, sep) {
        // Without a prototype: a folder can be called "__proto__" or "constructor"
        var root = Object.create(null);

        function addEntry(path) {
            var parts = path.split(sep);
            if (parts[0] === '') {
                parts.shift();
            }
            var currentDir = root;
            for (var i = 0; i < parts.length - 1; i++) {
                var p = parts[i];
                // A file of that name gives way: no disk has both, but a stranger's list can
                if (!currentDir[p] || currentDir[p] === true) {
                    currentDir[p] = Object.create(null);
                }
                currentDir = currentDir[p];
            }
            var lastPart = parts[parts.length - 1];
            currentDir[lastPart] = currentDir[lastPart] || true;
        }

        for (var i = 0; i < list.length; i++) {
            addEntry(list[i]);
        }

        return root;
    }

    function objToDynaTree(obj, sep, path, expanded) {
        var elements = [];
        _.each(obj, function(entry, filename) {
            var fullPath = path + sep + filename;
            if (entry !== true) {
                elements.push({
                    // dynatree inserts titles as HTML
                    title: _.escape(filename),
                    key: fullPath,
                    isFolder: true,
                    expand: !!expanded[fullPath],
                    children: objToDynaTree(entry, sep, fullPath, expanded)
                });
            }
        });
        _.each(obj, function(entry, filename) {
            var fullPath = path + sep + filename;
            if (entry === true) {
                var note = noteFor(fullPath);
                elements.push({
                    // dynatree inserts titles as HTML
                    title: _.escape(filename) + (note ? " <small>" + _.escape(note) + "</small>" : ""),
                    addClass: note ? "noted" : undefined,
                    key: fullPath
                });
            }
        });
        return elements;
    }

    /** What to say beside a file that is listed, but can probably not be opened */
    function noteFor(path) {
        var known = fs.listedOnly && fs.listedOnly(path);
        return known && known.note || "";
    }

    /** What the entries are made from */
    function listKey(list) {
        return list.map(function(path) {
            return path + "\t" + noteFor(path);
        }).join("\n");
    }

    /** The files of the project, without the editor's own documents */
    function projectFiles() {
        return goto.getFileCache().filter(function(path) {
            return !isInternalDocument(path);
        }).sort();
    }

    function updateTree() {
        setTimeout(function() {
            var treeEl = $("#file-tree");
            if (!treeVisible) {
                return;
            }
            // A tree that was closed is hidden, not gone: showTree shows it
            if (treeEl.length && treeEl.css("display") !== "none") {
                refill(treeEl);
            } else {
                var edit = editor.getActiveEditor();
                showTree("file-tree", edit, projectFiles(), "/", session_manager.go, !!pendingFocus);
            }
        });
    }

    /**
     * Makes the entries again if the files are others, keeping what is open,
     * marked, where the keyboard is and how far the list is scrolled
     */
    function refill(treeEl) {
        var list = projectFiles();
        var key = listKey(list);
        if (key === shownList) {
            return;
        }
        shownList = key;
        // A menu stays while what it is for is still there and its entries
        // still hold. Otherwise the keyboard goes back to the tree
        if (!menuStillHolds(list)) {
            closeMenu();
        }
        var tree = treeEl.dynatree("getTree");
        var expanded = {};
        tree.getRoot().visit(function(node) {
            if (node.isExpanded()) {
                expanded[node.data.key] = true;
            }
        });
        var active = tree.getActiveNode();
        var focused = treeHasFocus() && $.ui.dynatree.getNode(document.activeElement);
        var scroll = treeEl.find("ul.dynatree-container").scrollTop();

        tree.getRoot().removeChildren();
        tree.getRoot().addChild(objToDynaTree(buildDirectoryObject(list, "/"), "/", "", expanded));

        var node = active && tree.getNodeByKey(active.data.key);
        if (node) {
            node.activateSilently();
        }
        if (focused) {
            // Gone: the folder it was in, or the first entry
            var place = focused.data.key;
            node = tree.getNodeByKey(place);
            while (!node && place.lastIndexOf("/") > 0) {
                place = place.substring(0, place.lastIndexOf("/"));
                node = tree.getNodeByKey(place);
            }
            node = node || (tree.getRoot().childList || [])[0];
            if (node) {
                node.focus();
            }
        }
        treeEl.find("ul.dynatree-container").scrollTop(scroll);
    }

    /**
     * Whether the menu that is open, or being fetched, is still right for a new
     * list of files. It knows its entry by the path, not by the node, which is
     * made again with every list
     */
    function menuStillHolds(list) {
        var target = menuTarget;
        if (!target || target.kind === "root") {
            return true;
        }
        var inside = target.path + "/";
        var hasInside = list.some(function(path) {
            return path.lastIndexOf(inside, 0) === 0;
        });
        if (target.kind === "folder") {
            // A folder is there as long as a file is in it
            return hasInside;
        }
        // A file: still listed, not a folder now, and with the note that its
        // entries were made with (a pending menu reads the note when it opens)
        return list.indexOf(target.path) !== -1 && !hasInside &&
            (target.note === undefined || target.note === noteFor(target.path));
    }

    function treeHasFocus() {
        var tree = document.getElementById("file-tree");
        return !!tree && tree.contains(document.activeElement);
    }

    function cancelPendingFocus() {
        if (!pendingFocus) {
            return;
        }
        clearTimeout(pendingFocus.timer);
        window.removeEventListener("keydown", pendingFocus.onKeydown, true);
        pendingFocus = null;
        ignoreActivate = false;
    }

    function noLongerQuiet() {
        if (menuQuiet) {
            menuQuiet();
            menuQuiet = null;
        }
    }

    function fetchMenu() {
        if (!menuCode) {
            var fetching = menuCode = import("./lib/menu_context.ts");
            fetching.catch(function() {
                if (menuCode === fetching) {
                    menuCode = null;
                }
            });
        }
        return menuCode;
    }

    /**
     * Fetches the code of the menu before the first menu is asked for, so that
     * the first right click need not wait for it. Called when the tree is
     * shown, and done when the browser is idle: with "Always show the file
     * tree" the tree is filled while the editor starts, and a timer would put
     * the fetch into the middle of that. A browser without idle callbacks
     * gets a timer. If the fetch fails nothing is said, and the first menu
     * fetches again
     */
    function fetchMenuAhead() {
        if (menuAhead) {
            return;
        }
        menuAhead = true;
        function fetchNow() {
            if (!treeVisible) {
                // Hidden again before the browser was idle: when it is shown next
                menuAhead = false;
                return;
            }
            if (menuCode) {
                return;
            }
            menuQuiet = silenceUpdateNotice();
            fetchMenu().then(noLongerQuiet, noLongerQuiet);
        }
        if (window.requestIdleCallback) {
            // The limit is for a page that is never idle
            window.requestIdleCallback(fetchNow, { timeout: 5000 });
        } else {
            setTimeout(fetchNow, 0);
        }
    }

    function closeMenu() {
        menuAsked++;
        menuTarget = null;
        cancelLongPress();
        if (menu) {
            menu.close();
        }
    }

    function cancelLongPress() {
        if (longPress) {
            clearTimeout(longPress.timer);
            longPress = null;
        }
    }

    function hideTree() {
        closeMenu();
        var hadFocus = !!pendingFocus || treeHasFocus();
        cancelPendingFocus();
        $("#file-tree").hide();
        if (hadFocus || !zed.services.open_ui) {
            editor.getActiveEditor().focus();
        }
        treeVisible = false;
        $("#editor-wrapper-wrapper").removeClass("left-tree");
        editor.resizeEditors();
    }

    function showTree(treeId, edit, list, sep, onSelect, focus) {
        var treeEl = $("#" + treeId);
        treeVisible = true;

        $("#editor-wrapper-wrapper").addClass("left-tree");
        editor.resizeEditors();

        if (focus) {
            ignoreActivate = true;
        }
        function cancel() {
            if (!config.getPreference("persistentTree")) {
                hideTree();
            }
            editor.getActiveEditor().focus();
        }

        function focusTree() {
            if (!focus) {
                return;
            }
            cancelPendingFocus();
            ignoreActivate = true;
            // Until the tree has the focus, Escape still arrives elsewhere
            function onKeydown(event) {
                if (event.keyCode === 27) {
                    event.preventDefault();
                    event.stopPropagation();
                    cancelPendingFocus();
                    cancel();
                }
            }
            window.addEventListener("keydown", onKeydown, true);
            var timer = setTimeout(function() {
                window.removeEventListener("keydown", onKeydown, true);
                pendingFocus = null;
                var tree = treeEl.dynatree("getTree");
                editor.getActiveEditor().blur();
                ignoreActivate = true;
                tree.activateKey(editor.getActiveSession().filename);
                if (!tree.getActiveNode()) {
                    var first = (tree.getRoot().childList || [])[0];
                    if (first) {
                        first.focus();
                    } else {
                        // No files yet: the tree itself, so that Escape works
                        treeEl.focus();
                    }
                }
                setTimeout(function() {
                    ignoreActivate = false;
                });
            }, 100);
            pendingFocus = {
                timer: timer,
                onKeydown: onKeydown
            };
        }

        function open(node) {
            cancel();
            onSelect(node.data.key);
            editor.getActiveEditor().focus();
        }

        /** Says that an entry of the menu came to nothing */
        function refuse(message) {
            showNotice("tree-menu", message);
        }

        /** The tree can be behind the backend: asks it whether the file is still there */
        function stillThere(path) {
            var asked = fs.stat ? fs.stat(path) : fs.listFiles().then(function(files) {
                return files.indexOf(path) === -1 ? Promise.reject(404) : null;
            });
            return asked.then(function() {
                return true;
            }, function(err) {
                refuse(err === 404 ? path + " is not there any more." : "Could not look at " + path + ".");
                return false;
            });
        }

        function leaveTree() {
            cancel();
            editor.getActiveEditor().focus();
        }

        function run(name, argument) {
            var edit = editor.getActiveEditor();
            command.exec(name, edit, edit.getSession(), argument);
        }

        /** Carries out what was chosen, by way of the command for it */
        function choose(action, target) {
            clearNotice("tree-menu");
            var path = target.path;
            // These two at once: the browser allows them only within the click
            if (action === "copy-path") {
                var copy = navigator.clipboard ? navigator.clipboard.writeText(path.slice(1)) : Promise.reject();
                copy.catch(function() {
                    refuse("The browser did not let the path be copied.");
                });
            } else if (action === "serve") {
                run("Tools:Static Server:Start");
            } else if (action === "share") {
                run(SHARE);
            } else if (action === "new") {
                leaveTree();
                run("Navigate:Goto", path + "/");
            } else if (action === "delete-folder") {
                editor.getActiveEditor().focus();
                run("File:Delete Tree", path);
            } else {
                stillThere(path).then(function(there) {
                    if (!there) {
                        return;
                    }
                    if (action === "delete") {
                        editor.getActiveEditor().focus();
                        run("File:Delete", path);
                        return;
                    }
                    leaveTree();
                    var edit = editor.getActiveEditor();
                    if (action === "split") {
                        var shown = edit;
                        if (editor.getEditors().length === 1) {
                            run("Split:Vertical Two");
                        }
                        var panes = editor.getEditors();
                        edit = panes[(panes.indexOf(shown) + 1) % panes.length];
                        editor.setActiveEditor(edit);
                    }
                    return session_manager.go(path, edit).then(function(session) {
                        edit.focus();
                        if (action === "rename") {
                            // "a:1" opens "a": only the file of the menu is renamed
                            if (session.filename !== path || session.newFile) {
                                refuse(path + " could not be opened to be renamed.");
                            } else {
                                run("File:Rename");
                            }
                        } else if (action === "preview" && ("" + state.get("split")).indexOf("preview-") !== 0) {
                            // With a preview on screen the command would change its
                            // width; it follows the document by itself
                            run("Split:Preview");
                        }
                    });
                }).catch(function(err) {
                    // The user has been told
                    console.log(err);
                });
            }
        }

        /** Gives the keyboard back to the entry the menu was for */
        function focusEntry(path) {
            var node = treeEl.dynatree("getTree").getNodeByKey(path);
            if (node) {
                node.focus();
            } else {
                treeEl.focus();
            }
        }

        function openMenu(node, x, y) {
            closeMenu();
            var target = node ? {
                kind: node.data.isFolder ? "folder" : "file",
                path: node.data.key
            } : { kind: "root", path: "" };
            if (node) {
                node.focus();
            } else {
                treeEl.focus();
            }
            // From here on the path stands for the entry: the node may be
            // replaced before the menu opens, or while it is open
            menuTarget = target;
            var asked = menuAsked;
            // A fetch ahead that is under way is waited for, and is this menu's now
            noLongerQuiet();
            fetchMenu().then(function(lib) {
                if (asked !== menuAsked || !treeVisible) {
                    return;
                }
                var theme = config.getEditorTheme(String(config.getPreference("editorTheme")));
                var scroller = treeEl.find("ul.dynatree-container")[0];
                var scrolled = scroller && scroller.scrollTop;
                function onScroll() {
                    if (scroller.scrollTop !== scrolled) {
                        closeMenu();
                    }
                }
                if (scroller) {
                    scroller.addEventListener("scroll", onScroll);
                }
                if (target.kind === "file") {
                    target.note = noteFor(target.path);
                }
                menu = lib.openContextMenu({
                    title: target.kind !== "root" ? target.path.slice(target.path.lastIndexOf("/") + 1) : "Project",
                    items: lib.treeMenuItems(target, {
                        fs: fs,
                        hasCommand: function(name) {
                            return !!command.lookup(name);
                        },
                        // What the preview asks when it is to show a document
                        hasPreview: function(path) {
                            return handlers.handlesFile("preview", path);
                        },
                        serveRefusal: function() {
                            return serveRefusal(urlOptions.get("url") || "");
                        },
                        share: function() {
                            var cmd = command.lookup(SHARE);
                            return cmd && cmd.available() ? { reason: cmd.refusal() } : null;
                        }
                    }),
                    x: x,
                    y: y,
                    dark: theme ? theme.dark : true,
                    onClose: function(action) {
                        menu = null;
                        if (menuTarget === target) {
                            menuTarget = null;
                        }
                        if (scroller) {
                            scroller.removeEventListener("scroll", onScroll);
                        }
                        if (treeVisible) {
                            focusEntry(target.path);
                        }
                        if (action) {
                            choose(action, target);
                        }
                    }
                });
            }).catch(function(error) {
                if (menuTarget === target) {
                    menuTarget = null;
                }
                // For example, a new version of the editor has replaced the file
                console.error("Could not load the context menu:", error);
            });
        }

        function nodeOf(element) {
            return element === treeEl[0] ? null : $.ui.dynatree.getNode(element);
        }

        /**
         * Right click, the menu key, Shift+F10 and a long press. Only on the
         * tree: everywhere else the browser's menu stays
         */
        function contextEvents(el) {
            el.addEventListener("contextmenu", function(event) {
                if (!event.isTrusted) {
                    return;
                }
                event.preventDefault();
                var box = event.target.getBoundingClientRect();
                // From a key there is no pointer position
                var pointed = event.clientX || event.clientY;
                openMenu(nodeOf(event.target), pointed ? event.clientX : box.left + 16, pointed ? event.clientY : box.bottom);
            });
            el.addEventListener("keydown", function(event) {
                if (!event.isTrusted || !(event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) ||
                        event.ctrlKey || event.altKey || event.metaKey) {
                    return;
                }
                event.preventDefault();
                event.stopPropagation();
                var box = event.target.getBoundingClientRect();
                openMenu(nodeOf(event.target), box.left + 16, box.bottom);
            }, true);
            // Not every browser asks for a context menu after a long press
            el.addEventListener("pointerdown", function(event) {
                cancelLongPress();
                if (!event.isTrusted || event.pointerType !== "touch" || !event.isPrimary) {
                    return;
                }
                var target = event.target;
                var x = event.clientX;
                var y = event.clientY;
                longPress = {
                    x: x,
                    y: y,
                    timer: setTimeout(function() {
                        longPress = null;
                        openMenu(nodeOf(target), x + 2, y + 2);
                    }, LONG_PRESS)
                };
            });
            el.addEventListener("pointermove", function(event) {
                if (longPress && Math.abs(event.clientX - longPress.x) + Math.abs(event.clientY - longPress.y) > 12) {
                    cancelLongPress();
                }
            });
            el.addEventListener("pointerup", cancelLongPress);
            el.addEventListener("pointercancel", cancelLongPress);
        }

        if (treeEl.length === 0) {
            $("body").append("<div id='" + treeId + "' class='tree' tabindex='-1'>");

            treeEl = $("#" + treeId);
            // The entries see to their own keys; this is for a tree with none
            treeEl.on("keydown", function(event) {
                if (event.target === this && event.keyCode === 27) {
                    cancel();
                }
            });
            contextEvents(treeEl[0]);
            shownList = listKey(list);
            treeEl.dynatree({
                onActivate: function(node) {
                    if (ignoreActivate) {
                        return;
                    }
                    if (!node.data.isFolder) {
                        open(node);
                    }
                },
                // Activating the marked entry again says nothing, so that is
                // seen to here: another document may be shown by now
                onClick: function(node, event) {
                    var target = node.getEventTargetType(event);
                    if (node.isActive() && !node.data.isFolder && (target === "title" || target === "icon")) {
                        open(node);
                    }
                },
                onKeydown: function(node, event) {
                    if (event.keyCode === 27) {
                        cancel();
                    } else if ((event.keyCode === 13 || event.keyCode === 32) && node.isActive() && !node.data.isFolder) {
                        open(node);
                        return false;
                    }
                },
                keyboard: true,
                autoFocus: true,
                debugLevel: 0,
                children: objToDynaTree(buildDirectoryObject(list, sep), sep, "", {})
            });
            focusTree();
        } else {
            treeEl.show();
            refill(treeEl);
            focusTree();
        }
        fetchMenuAhead();
    }

    command.define("Navigate:File Tree", {
        doc: "Display the files of the current project in a tree heirarchy.",
        exec: function(edit) {
            eventbus.emit("tree");
            showTree("file-tree", edit, projectFiles(), "/", session_manager.go, true);
        },
        readOnly: true
    });

    register(null, {
        tree: api
    });
}
