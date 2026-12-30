/* global DTNodeStatus_Ok */
import preferencesJsonText from "../config/default/preferences.json?raw";
import version from "./version.js";
import options from "./lib/options.js";
import icons from "./lib/icons.js";
import filterList from "./lib/filter_list.js";
import githubUi from "./open/github.js";
import { canOpenFolders, forgetFolder, folderId, pickFolder, rememberFolder } from "./fs/local_folders.ts";
import { showNotice, describeError } from "./lib/notices.js";
import { SESSION_PREFERENCE, sessionProjectId, sessionsKept } from "./fs/session_address.ts";
import { BROWSER_SCHEME, browserProjectId, canOpenZips, ZIP_SCHEME, zipsKept } from "./fs/zip_address.ts";
import { CANNOT_OPEN_ZIPS, chooseAndOpenZip, makeBrowserProject } from "./fs/zip_choose.ts";
import { heldSessionsKept } from "./fs/session_host_rules.ts";
import zedb from "../dep/zedb.js";
import urlExtractorModule from "./lib/url_extractor.js";
import { markFirst } from "./lib/marks.ts";
import { askLayout } from "./first_run.ts";
import { debug } from "./lib/debug_log.ts";

plugin.consumes = ["eventbus", "history", "local_store", "fs", "editor", "config", "background", "menu"];
plugin.provides = ["open_ui"];
export default plugin;

function plugin(opts, imports, register) {
    var eventbus = imports.eventbus;
    var history = imports.history;
    var localStore = imports.local_store;
    var fs = imports.fs;
    var editor = imports.editor;
    var config = imports.config;
    var background = imports.background;
    var menu = imports.menu;

    var niceName = urlExtractorModule.niceName;

    var defaultConfig = JSON.parse(preferencesJsonText);

    // The heading over Configuration and Manual; also how that place in the list is found
    var PRODUCT_SECTION = "jZed";
    var RECENT_SECTION = "Recently Opened";
    var OPEN_SECTION = "Open";

    eventbus.declare("urlchanged");

    var builtinProjects;

    if (window.isWeb) {
        builtinProjects = [{
            name: "Scratch",
            url: "scratch:",
            key: "S"
        }, canOpenFolders() ? {
            name: "Local Folder",
            url: "local:",
            key: "L"
        } : {
            section: "Local folders need Chrome or Edge: this browser cannot open them"
        }].concat(canOpenZips() ? [{
            name: "Browser Project",
            url: BROWSER_SCHEME
        }, {
            name: "Zip File",
            url: ZIP_SCHEME
        }] : [{
            section: CANNOT_OPEN_ZIPS
        }], [{
            section: PRODUCT_SECTION
        }, {
            name: "Configuration",
            url: "config:",
            key: "C"
        }, {
            name: "Manual",
            url: "manual:"
        }]);
    } else if (window.isNodeWebkit) {
        builtinProjects = [{
            name: "Local Folder",
            url: "node:",
            key: "L"
        }, {
            name: "Zedd Folder",
            url: "zedd:",
            key: "Z"
        }, {
            name: "Remote Folder",
            url: "zedrem:"
        }, {
            name: "Github Repository",
            url: "gh:"
        }, {
            section: PRODUCT_SECTION
        }, {
            name: "Configuration",
            html: "Configuration <img class='tool' data-info='set-config-dir' src='/img/edit.png'>",
            url: "nwconfig:",
            key: "C"
        }, {
            name: "Manual",
            url: "manual:"
        }];
    } else {
        builtinProjects = [{
            name: "Local Folder",
            url: "local:",
            key: "L",
        }, {
            name: "Local File(s)",
            url: "local_files:",
            key: "F"
        }, {
            name: "Zedd Folder",
            url: "zedd:",
            key: "Z"
        }, {
            name: "Remote Folder",
            url: "zedrem:",
        }, {
            name: "Github Repository",
            url: "gh:",
        }, {
            section: PRODUCT_SECTION
        }, {
            name: "Configuration",
            html: "Configuration <img class='tool' data-info='set-config-dir' src='/img/edit.png'>",
            url: "config:",
            key: "C"
        }, {
            name: "Manual",
            url: "manual:",
        }];
    }

    var viewEl, headerEl, phraseEl, listEl;

    var closed = false;
    // The list on the screen
    var shownItems = null;
    // The question whether to forget a session or remove a browser project is open
    var forgetting = false;

    // A shared session leaves the list only by being forgotten, after a question
    function forgetSession(item, removed) {
        if (forgetting) {
            return;
        }
        forgetting = true;
        import("./fs/session_project.ts").then(function(sessions) {
            return sessions.forgetByUser(sessionProjectId(item.url), item.name, function() {
                return history.removeProject(item.url);
            });
        }).then(function(forgotten) {
            if (forgotten) {
                removed();
            }
        }).catch(function(err) {
            console.error("Could not forget the session", describeError(err));
            showNotice("session:forget", "This session could not be forgotten (" + describeError(err) + ").");
        }).then(function() {
            forgetting = false;
            if (phraseEl) {
                phraseEl.focus();
            }
        });
    }

    // Nor does a browser project, which has its files nowhere else
    function removeBrowserProject(item, removed) {
        if (forgetting) {
            return;
        }
        forgetting = true;
        import("./zip/remove_dialog.ts").then(function(dialog) {
            return dialog.removeByUser(browserProjectId(item.url), item.name, function() {
                return history.removeProject(item.url);
            });
        }).then(function(gone) {
            if (gone) {
                removed();
            }
        }).catch(function(err) {
            console.error("Could not remove the browser project", describeError(err));
            showNotice("zip:remove", "This project could not be removed (" + describeError(err) + ").");
        }).then(function() {
            forgetting = false;
            if (phraseEl) {
                phraseEl.focus();
            }
        });
    }

    /**
     * Says of the browser projects in the list what they are, and adds those that
     * are not among the recent ones. Only if there are any is their code loaded.
     */
    function completeBrowserProjects(items, isShown, update) {
        if (!zipsKept()) {
            return;
        }
        import("./zip/project.ts").then(function(zips) {
            return zips.listProjects();
        }).then(function(projects) {
            if (!isShown() || !projects.length) {
                return;
            }
            projects.forEach(function(project) {
                var id = browserProjectId(project.url);
                var item = items.filter(function(item) {
                    return item.url && browserProjectId(item.url) === id;
                })[0];
                if (!item) {
                    item = toItem(project);
                    if (items[0].section === OPEN_SECTION) {
                        items.unshift({
                            section: RECENT_SECTION
                        });
                    }
                    items.splice(items.findIndex(function(other) {
                        return other.section === OPEN_SECTION;
                    }), 0, item);
                }
                item.html += _.escape(" (" + project.note + ")");
            });
            update();
        }).catch(function(err) {
            console.error("Could not list the browser projects", describeError(err));
            showNotice("zip:list", "The browser projects could not be listed (" + describeError(err) + ").");
        });
    }

    // Shared sessions are in the list only while the user has turned them on, and
    // the stored ones also for as long as there are any, to be forgotten
    var JOIN = "sessions:join";
    var STORED = "sessions:stored";

    function sessionEntries() {
        var on = config.getPreferenceSources(SESSION_PREFERENCE).user === true;
        return (on ? [{
            name: "Join a shared session",
            url: JOIN
        }] : []).concat(on || sessionsKept() || heldSessionsKept() ? [{
            name: "Shared sessions",
            url: STORED
        }] : []);
    }

    function isSessionEntry(item) {
        return item.url === JOIN || item.url === STORED;
    }

    function openEntries() {
        var section = builtinProjects.findIndex(function(project) {
            return project.section === PRODUCT_SECTION;
        });
        if (!window.isWeb || section === -1) {
            return builtinProjects;
        }
        return builtinProjects.slice(0, section).concat(sessionEntries(), builtinProjects.slice(section));
    }

    function toItem(project) {
        if (project.section) {
            return project;
        }
        return {
            name: project.name,
            url: project.url,
            html: "<img src='" + icons.protocolIcon(project.url) + "'/>" + (project.html ? project.html : _.escape(project.name)),
            key: project.key
        };
    }

    // Both dialogs open the project, or lead back to the list
    function sessionDialog(url) {
        var choices = {
            open: function(title, url) {
                api.close();
                api.open(title, url);
            },
            onCancel: function() {
                api.projectList();
            }
        };
        (url === JOIN ? import("./fs/session_join_dialog.ts").then(function(dialog) {
            dialog.openJoinDialog(_.extend(choices, {
                // Over an open project, a new tab is opened
                ask: api.openInNewWindow
            }));
        }) : import("./fs/session_list_dialog.ts").then(function(dialog) {
            return dialog.openSessionList(_.extend(choices, {
                mayOpen: config.getPreferenceSources(SESSION_PREFERENCE).user === true
            }));
        })).catch(function(err) {
            console.error("Could not open a dialog for shared sessions", describeError(err));
            showNotice("session:dialog", "The dialog could not be loaded (" + describeError(err) + "). Loading the page again may help.");
            api.projectList();
        });
    }

    // The list on the screen follows the preference
    var refreshSessionEntries = function() {};
    eventbus.on("configchanged", function() {
        refreshSessionEntries();
    });

    var api = {
        openInNewWindow: false,
        boot: function() {
            // Loaded because the (empty) file list is there: loading it here
            // as well would do the whole work twice
            config.whenLoaded().then(function() {
                if (closed) {
                    return;
                }
                api.showOpenUi();
                var showMenus = config.getPreference("showMenus");
                if (showMenus === undefined) {
                    askLayout(function() {
                        if (phraseEl) {
                            phraseEl.focus();
                        }
                    });
                }
            }).
            catch (function(err) {
                console.error("Error booting", err);
            });
        },
        showOpenUi: function() {
            menu.disabled = true;
            viewEl = $("<div class='modal-view'><img src='/img/zed-small.png' class='logo'><h1><span class='title'></span><span class='version'>v" + version + "</span></h1><input type='text' id='phrase' placeholder='Filter list'><div id='item-list'></div></div>");
            $("body").append(viewEl);
            headerEl = viewEl.find("h1 > span.title");
            phraseEl = viewEl.find("#phrase");
            listEl = viewEl.find("#item-list");
            api.fadeOutBackground();
            eventbus.once("editorloaded", function() {
                api.fadeOutBackground();
            });
            api.projectList();
            zedb.garbageCollect();
        },
        close: function() {
            menu.disabled = false;
            closed = true;
            shownItems = null;
            refreshSessionEntries = function() {};
            api.fadeInBackground();
            viewEl && viewEl.remove();
        },
        fadeOutBackground: function() {
            $(".ace_editor").css("opacity", 0.3);
            $(".pathbar").css("opacity", 0.3);
        },
        fadeInBackground: function() {
            $(".ace_editor").css("opacity", "");
            $(".pathbar").css("opacity", "");
        },
        projectList: function() {
            headerEl.text("jZed");
            history.getProjects().then(function(projects) {
                if (projects.length > 0) {
                    projects.splice(0, 0, {
                        section: RECENT_SECTION
                    });
                }
                projects.push({
                    section: OPEN_SECTION
                });
                projects = projects.concat(openEntries());

                var items = projects.map(toItem);

                markFirst("picker-shown");
                phraseEl.val("");
                phraseEl.focus();
                var list = filterList({
                    inputEl: phraseEl,
                    resultsEl: listEl,
                    list: items,
                    onSelect: function(b) {
                        if (b === "set-config-dir") {
                            api.close();
                            zed.getService("configfs").storeLocalFolder().then(function() {
                                api.showOpenUi();
                            });
                            return;
                        }
                        if (b.notInList) {
                            api.open(b.name, b.name);
                            return api.close();
                        }
                        switch (b.url) {
                            case "gh:":
                                api.github().then(function(repo) {
                                    if (repo) {
                                        api.open(repo.repo + " [" + repo.branch + "]", "gh:" + repo.repo + ":" + repo.branch);
                                        api.close();
                                    } else {
                                        api.showOpenUi();
                                    }
                                });
                                return; // Don't close the UI
                            case "zedd:":
                                api.zedd().then(function(url) {
                                    if (url) {
                                        api.open(niceName(url), url);
                                    } else {
                                        api.showOpenUi();
                                    }
                                });
                                break;
                            case JOIN:
                            case STORED:
                                sessionDialog(b.url);
                                return; // Stays open until something is chosen there
                            case "local:":
                                api.localFolder();
                                return; // Stays open until a folder is chosen
                            case ZIP_SCHEME:
                                api.zipFile();
                                return; // Stays open until the project is
                            case BROWSER_SCHEME:
                                api.browserProject();
                                return;
                            case "zedrem:":
                                api.zedrem().then(function(url) {
                                    if (url) {
                                        api.open("Zedrem Project", url);
                                    } else {
                                        api.showOpenUi();
                                    }
                                });
                                break;
                            case "manual:":
                                background.openProject("Manual", "manual:");
                                // Using return instead of break to avoid closing
                                return api.projectList();
                            default:
                                api.open(b.name, b.url);
                        }
                        api.close();
                    },
                    onCancel: function() {
                        if (!fs.isEmpty) {
                            viewEl.remove();
                            api.fadeInBackground();
                            editor.getActiveEditor().focus();
                        } else {
                            // Otherwise: cancel not allowed!
                            api.projectList();
                        }
                    },
                    onDelete: function(b) {
                        if (b && sessionProjectId(b.url)) {
                            forgetSession(b, function() {
                                items.splice(items.indexOf(b), 1);
                                list.update();
                            });
                            return;
                        }
                        if (b && browserProjectId(b.url)) {
                            removeBrowserProject(b, function() {
                                items.splice(items.indexOf(b), 1);
                                list.update();
                            });
                            return;
                        }
                        if (b && folderId(b.url)) {
                            // The entry goes when the folder is forgotten, not before: a tab
                            // closed or sent elsewhere in between would keep the access to it
                            forgetFolder(folderId(b.url)).then(function() {
                                history.removeProject(b.url);
                                if (items.indexOf(b) !== -1) {
                                    items.splice(items.indexOf(b), 1);
                                    list.update();
                                }
                            }, function(err) {
                                console.error("Could not forget the folder", err);
                                showNotice("folder:forget", "This folder could not be forgotten (" + describeError(err) + ").");
                            });
                            return;
                        }
                        items.splice(items.indexOf(b), 1);
                        history.removeProject(b.url);
                    }
                });
                shownItems = items;
                completeBrowserProjects(items, function() {
                    return shownItems === items;
                }, list.update);
                refreshSessionEntries = function() {
                    var wanted = sessionEntries();
                    var shown = items.filter(isSessionEntry);
                    if (_.pluck(wanted, "url").join() !== _.pluck(shown, "url").join()) {
                        shown.forEach(function(item) {
                            items.splice(items.indexOf(item), 1);
                        });
                        var section = items.findIndex(function(item) {
                            return item.section === PRODUCT_SECTION;
                        });
                        items.splice.apply(items, [section, 0].concat(wanted.map(toItem)));
                        list.update();
                    }
                };
            }).
            catch (function(err) {
                console.error("Error", err);
            });
        },
        open: function(title, url) {
            if (api.openInNewWindow) {
                background.openProject(title, url);
            } else {
                options.set("title", title);
                options.set("url", url);
                eventbus.emit("urlchanged");
            }
        },
        githubAuth: function(githubToken) {
            return new Promise(function(resolve, reject) {
                var el = $("<div class='modal-view'></div>");
                $("body").append(el);
                $.get("/open/github_token.html", function(html) {
                    el.html(html);
                    $("#token-form").submit(function(event) {
                        event.preventDefault();
                        verifyToken($("#token").val());
                    });
                    $("#cancel").click(function() {
                        close();
                    });

                    $("#token").val(githubToken);

                    function close() {
                        el.remove();
                        resolve();
                    }

                    function verifyToken(token) {
                        $.ajax({
                            type: "GET",
                            url: "https://api.github.com/user?access_token=" + token,
                            dataType: "json",
                            processData: false,
                            success: function() {
                                localStore.set("githubToken", token);
                                resolve(token);
                                close();
                            },
                            error: function() {
                                $("#hint").text("Invalid token");
                            }
                        });
                    }
                });

            });
        },
        github: function() {
            return localStore.get("githubToken").then(function(githubToken) {
                if (!githubToken) {
                    return api.githubAuth().then(function(githubToken) {
                        if (githubToken) {
                            return pick(githubToken);
                        } else {
                            debug("Shoing project list again");
                            api.projectList();
                            return;
                        }
                    });
                } else {
                    return pick(githubToken);
                }
            });

            function pick(githubToken) {
                return githubUi(githubToken)(headerEl, phraseEl, listEl);
            }
        },
        zedd: function() {
            return new Promise(function(resolve) {
                var el = $("<div class='modal-view'></div>");
                $("body").append(el);
                $.get("/open/zedd.html", function(html) {
                    el.html(html);
                    localStore.get("zedd").then(function(defaultValues) {
                        if (defaultValues) {
                            $("#zedd-url").val(defaultValues.url);
                            $("#zedd-user").val(defaultValues.user);
                            $("#zedd-pass").val(defaultValues.pass);
                            $("#zedd-form").submit();
                        }
                    });
                    $("#zedd-url").focus();
                    $("#cancel").click(function() {
                        close();
                        resolve();
                    });
                    $("#help").click(function() {
                        window.open("http://zedapp.org/zedd", "_blank", "noopener");
                    });

                    $("#zedd-form").submit(function(event) {
                        var url = $("#zedd-url").val();
                        var user = $("#zedd-user").val();
                        var pass = $("#zedd-pass").val();
                        check(url, user, pass).then(function() {
                            $("#hint").text("");
                            localStore.set("zedd", {
                                url: url,
                                user: user,
                                pass: pass
                            });
                            updateTree();
                        }, function(err) {
                            $("#hint").text("Couldn't connect: " + (err || "connection error"));
                        });
                        event.preventDefault();
                    });
                });

                function close() {
                    el.remove();
                }

                function check(url, user, pass) {
                    return new Promise(function(resolve, reject) {
                        // Only check http(s) links
                        if (url.indexOf("http") !== 0) {
                            return reject();
                        }
                        $.ajax({
                            type: "POST",
                            url: url,
                            data: {
                                action: 'version'
                            },
                            username: user || undefined,
                            password: pass || undefined,
                            success: function() {
                                resolve();
                            },
                            error: function(err) {
                                reject(err.statusText);
                            },
                            dataType: "text"
                        });
                    });
                }

                function updateTree() {
                    $("#zedd-tree").replaceWith('<div id="zedd-tree">');
                    var treeEl = $("#zedd-tree");
                    var rootUrl = $("#zedd-url").val();
                    var user = $("#zedd-user").val();
                    var pass = $("#zedd-pass").val();

                    function readDir(path) {
                        return new Promise(function(resolve, reject) {
                            $.ajax({
                                type: "GET",
                                url: rootUrl + path,
                                username: user || undefined,
                                password: pass || undefined,
                                success: function(text) {
                                    var entries = text.split("\n");
                                    var dirs = [];
                                    entries.forEach(function(entry) {
                                        if (entry[entry.length - 1] === '/') {
                                            dirs.push({
                                                title: entry.slice(0, -1),
                                                key: entry.slice(0, -1),
                                                path: path + "/" + entry.slice(0, -1),
                                                isFolder: true,
                                                isLazy: true
                                            });
                                        }
                                    });
                                    resolve(dirs);
                                },
                                error: function(err) {
                                    reject(err.statusText);
                                },
                                dataType: "text"
                            });
                        });
                    }

                    function renderInitialTree(children) {
                        var activatingPath = null;
                        treeEl.dynatree({
                            onActivate: function(node) {
                                localStore.set("zeddLastPath", node.data.path);
                                var path = node.data.path.slice(1); // Cut off first /
                                var url = rootUrl + path + "?keep=1";
                                if (user) {
                                    url += "&user=" + user + "&pass=" + pass;
                                }
                                resolve(url);
                                close();
                            },
                            onLazyRead: function(node) {
                                readDir(node.data.path).then(function(dirs) {
                                    dirs.forEach(function(dir) {
                                        var child = node.addChild(dir);
                                        if (activatingPath && activatingPath[0] === dir.key) {
                                            activatingPath = activatingPath.slice(1);
                                            if (activatingPath.length === 0) {
                                                child.focus();
                                                setTimeout(function() {
                                                    child.span.scrollIntoViewIfNeeded();
                                                    child.focus();
                                                });
                                            } else {
                                                child.expand();
                                            }
                                        }
                                    });
                                    node.setLazyNodeStatus(DTNodeStatus_Ok);
                                }, function(err) {
                                    console.error("Error loading node", err, node);
                                });
                            },
                            onKeydown: function(node, event) {
                                if (event.keyCode === 27) {
                                    close();
                                    resolve();
                                }
                            },
                            keyboard: true,
                            autoFocus: true,
                            activeVisible: true,
                            debugLevel: 0,
                            children: children,
                            minExpandLevel: 1
                        });
                        setTimeout(function() {
                            localStore.get("zeddLastPath").then(function(path) {
                                var tree = treeEl.dynatree("getTree");
                                if (path && path.length > 1) {
                                    activatingPath = path.slice(2).split('/');
                                    var node = tree.getNodeByKey("root");
                                    node.expand();
                                } else {
                                    var node = tree.getNodeByKey("root");
                                    node.expand();
                                }
                            });
                        }, 100);
                    }

                    renderInitialTree([{
                        title: niceName(rootUrl),
                        key: "root",
                        path: "/",
                        isFolder: true,
                        isLazy: true
                    }]);

                }

            });
        },
        // Called straight from the key press or click: the folder picker
        // requires it
        localFolder: function() {
            return pickFolder().then(rememberFolder).then(function(folder) {
                api.close();
                api.open(folder.name, "local:" + folder.id);
            }, function(err) {
                if (err.name !== "AbortError") {
                    console.error("Could not open a folder", err);
                    showNotice("local:pick", "Could not open a folder (" + describeError(err) + ").");
                }
                // The list stopped listening when the entry was chosen
                api.projectList();
            });
        },
        // As above. The page then goes to the project, or a new tab opens
        zipFile: function() {
            return chooseAndOpenZip().then(function() {
                api.projectList();
            });
        },
        browserProject: function() {
            return makeBrowserProject().then(function() {
                api.projectList();
            });
        },
        zedrem: function() {
            return new Promise(function(resolve, reject) {
                var sockOptions = background.getSocketOptions();
                var el = $("<div class='modal-view'></div>");
                $("body").append(el);
                $.get("/open/zedrem.html", function(html) {
                    el.html(html);
                    $("#zedrem-url").focus();
                    $("#cancel").click(function() {
                        close();
                        resolve();
                    });

                    $("#zedrem-form").submit(function(event) {
                        var url = $("#zedrem-url").val();
                        check(url).then(function() {
                            resolve(url);
                        }, function() {
                            $("#hint").text("Invalid Zedrem URL");
                        });
                        event.preventDefault();
                    });

                    if (sockOptions.status === "connected") {
                        $("#zedrem-command").text("$ ./zedrem -key " + sockOptions.userKey + (sockOptions.server !== defaultConfig.preferences.zedremServer ? (" -u " + sockOptions.server) : "") + " .");
                        $("#zedrem-explanation").text("After running this command, a jZed window should automatically pop up with your project loaded.");
                    }
                });

                function close() {
                    el.remove();
                }

                function check(url) {
                    return new Promise(function(resolve, reject) {
                        // Only check http(s) links
                        if (url.indexOf("http") !== 0) {
                            return reject();
                        }
                        $.ajax({
                            type: "POST",
                            url: url,
                            data: {
                                action: 'version'
                            },
                            success: function() {
                                resolve();
                            },
                            error: function() {
                                reject();
                            },
                            dataType: "text"
                        });
                    });
                }
            });
        }
    };

    register(null, {
        open_ui: api
    });
}
