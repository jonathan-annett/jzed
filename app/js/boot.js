/* global _, $ */
// First: the browser may offer to install the editor as soon as the page has loaded
import "./lib/install.ts";
import "./platform.js";
import architect from "../dep/architect.js";
import plugins from "./plugins.js";
import { prepareConfigFs } from "./fs/config.web.js";
import options from "./lib/options.js";
import fsPicker from "./fs_picker.js";
import { sessionProjectId } from "./fs/session_address.ts";
import { browserProjectId } from "./fs/zip_address.ts";
import introText from "../manual/intro.md?raw";
import { markFirst, startMarks } from "./lib/marks.ts";
import { debug } from "./lib/debug_log.ts";
import { watchForUpdate } from "./lib/notices.js";
import { isUpdated, UPDATED } from "./lib/updated.ts";

watchForUpdate();

architect.definePlugins(plugins);
prepareConfigFs();

var baseModules = [
    "./eventbus",
    "./ui",
    "./command",
    "./editor",
    "./title_bar",
    "./symbol",
    "./config",
    "./preferences/plugin",
    "./goto",
    "./tree",
    "./state",
    "./project",
    "./keys",
    "./complete",
    "./session_manager",
    "./modes",
    "./split",
    "./file",
    "./preview",
    "./dnd",
    "./handlers",
    "./action",
    "./theme",
    "./log",
    "./window_commands",
    "./menu",
    "./db",
    "./webservers",
    "./static_server",
    "./version_control",
    "./sandboxes",
    "./open_ui",
    "./background",
    "./history",
    "./local_store",
    "./sandbox",
    "./webserver",
    "./window",
    "./windows",
    "./configfs",
    "./session_projects",
    "./shared_session_commands",
    "./zip_commands"];

// A visit may have no query string at all
if (options.get("url") === undefined) {
    options.set("url", "");
}

if (options.get("url")) {
    openUrl(options.get("url"));
} else {
    projectPicker();
}

function projectPicker() {
    var modules = baseModules.slice();
    modules.push("./fs/empty");
    return boot(modules, false).then(function(app) {
        app.getService("open_ui").boot();
    });
}

window.projectPicker = projectPicker;

function openUrl(url) {
    fsPicker(url).then(function(fsConfig) {
        var modules = baseModules.slice();
        modules.push(fsConfig);
        return boot(modules, true).then(function() {
            if (window.isWeb) {
                // So that reloading the tab reopens this project
                var title = options.get("title");
                window.history.replaceState(null, "", "?url=" + encodeURIComponent(url) + (title ? "&title=" + encodeURIComponent(title) : ""));
            }
        });
    }).
    catch (function(err) {
        console.warn("Could not open the project", err);
        if (window.isWeb) {
            window.history.replaceState(null, "", location.pathname);
        }
        var modules = baseModules.slice();
        modules.push("./fs/empty");
        boot(modules, false).then(function(zed) {
            // Remove this project from history. A folder stays: its handle
            // would be left behind with no way to forget it. So does a
            // session, with its key, and a browser project, with its files
            // Nor is anything removed when it is this page that is out of date
            if (!isUpdated(err) && url.indexOf("local:") !== 0 && !sessionProjectId(url) && !browserProjectId(url)) {
                zed.getService("history").removeProject(url);
            }
            zed.getService("ui").prompt({
                message: isUpdated(err) ? UPDATED : "Project not longer accessible by jZed. Will now return to project picker."
            }).then(projectPicker);
        });
    });
}


function boot(modules, bootEditor) {
    startMarks();
    $("div").remove();
    $("span").remove();
    $("webview").remove();
    $("body").append("<img src='/Icon.png' id='wait-logo'>");
    return new Promise(function(resolve, reject) {
        architect.resolveConfig(modules, function(err, config) {
            if (err) {
                console.error("Architect resolve error", err);
                return reject(err);
            }
            debug("Architect resolved");
            try {
                var app = architect.createApp(config, function(err, app) {
                    if (err) {
                        window.err = err;
                        console.error("Architect createApp error", err, err.stack);
                        return reject(err);
                    }
                    markFirst("plugins-ready");
                    $("#wait-logo").remove();
                    try {
                        window.zed = app;

                        // Run hook on each service (if exposed)
                        _.each(app.services, function(service) {
                            if (service.hook) {
                                service.hook();
                            }
                        });
                        // Run init on each service (if exposed)
                        _.each(app.services, function(service) {
                            if (service.init) {
                                service.init();
                            }
                        });

                        if (bootEditor) {
                            setupBuiltinDoc("zed::start", introText);
                            setupBuiltinDoc("zed::log", "jZed Log\n===========\n");

                        } else {
                            app.getService("eventbus").on("urlchanged", function() {
                                openUrl(options.get("url"));
                            });
                        }

                        markFirst("app-started");
                        debug("App started");
                        resolve(app);
                    } catch (e) {
                        console.error("Error booting", e);
                        reject(e);
                    }

                    function setupBuiltinDoc(path, text) {
                        var session_manager = app.getService("session_manager");
                        var editor = app.getService("editor");
                        var eventbus = app.getService("eventbus");

                        var session = editor.createSession(path, text);
                        session.readOnly = true;

                        eventbus.on("modesloaded", function modesLoaded(modes) {
                            if (modes.get("markdown")) {
                                modes.setSessionMode(session, "markdown");
                                eventbus.removeListener("modesloaded", modesLoaded);
                            }
                        });

                        session_manager.specialDocs[path] = session;
                    }
                });

                app.on("service", function(name) {
                    debug("Loaded " + name);
                });
                app.on("error", function(err) {
                    console.error("Error", err);
                });

                window.zed_app = app;
            } catch (err) {
                console.error("Exception while creating architect app", err);
                reject(err);
            }
        });
    });
}
