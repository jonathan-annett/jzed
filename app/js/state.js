/**
 * The state module keeps track of the editor state, saved to the /.zedstate file
 * state that is typically being tracked includes open files, which file is open in
 * which split, the split config itself, cursor positions, selections, part of the
 * undo stack etc.
 */
/*global chrome, zed*/
import opts from "./lib/options.js";
import { markFirst } from "./lib/marks.ts";

plugin.consumes = ["eventbus", "fs", "config", "window"];
plugin.provides = ["state"];
export default plugin;

function plugin(options, imports, register) {

    var eventbus = imports.eventbus;
    var fs = imports.fs;
    var config = imports.config;
    var win = imports.window;
    var state = {};
    // Set when /.zedstate is there but could not be read: it is then not
    // written, so that what it holds is not replaced by an empty state
    var unreadable = false;
    var saving = Promise.resolve();

    eventbus.declare("stateloaded");

    function isHygienic() {
        return config.getPreference("hygienicMode") || (config.getPreference("hygienicModeRemote") && opts.get("url").indexOf("http") === 0);
    }

    function stateLoaded() {
        markFirst("state-loaded");
        eventbus.emit("stateloaded", api);
    }

    var api = {
        hook: function() {
            eventbus.once("stateloaded", function() {
                var bounds = api.get('window');
                if (bounds) {
                    bounds.width = Math.min(Math.max(300, bounds.width), window.screen.availWidth);
                    bounds.height = Math.min(Math.max(300, bounds.height), window.screen.availHeight);
                    bounds.left = Math.max(window.screen.availLeft, Math.min(bounds.left, window.screen.availWidth - bounds.width));
                    bounds.top = Math.max(window.screen.availTop, Math.min(bounds.top, window.screen.availHeight - bounds.height));
                    win.setBounds(bounds);
                }
                win.addResizeListener(function() {
                    var bounds = win.getBounds();
                    // on windows minimized window reports left=-32000
                    if (bounds.left != -32000) {
                        api.set("window", bounds);
                    }
                });
            });
        },
        init: function() {
            // Delaying loading a bit for other plug-ins to run their inits
            setTimeout(function() {
                api.load();
            });
        },
        set: function(key, value) {
            state[key] = value;
        },
        get: function(key) {
            return state[key];
        },
        load: function() {
            // The project picker has no project, so no state to keep
            if (fs.isEmpty || isHygienic()) {
                state = {};
                stateLoaded();
                return Promise.resolve({});
            }
            return fs.readFile("/.zedstate").then(function(json) {
                try {
                    return JSON.parse(json);
                } catch (e) {
                    console.warn("Starting afresh, /.zedstate is not valid", e);
                    return {};
                }
            }, function(err) {
                if (err !== 404) {
                    unreadable = true;
                    console.warn("Could not read /.zedstate, so it is not written", err);
                }
                return {};
            }).then(function(loaded) {
                state = loaded;
                stateLoaded();
                return state;
            });
        },
        save: function() {
            if (fs.isEmpty || isHygienic() || unreadable) {
                return Promise.resolve();
            }
            var json = api.toJSON();
            // One write at a time, so that an older state cannot land last
            var result = saving.then(function() {
                return fs.writeFile("/.zedstate", json);
            }).catch(function(err) {
                // Read-only filesystems (manual, project picker)
                // cannot keep state: that is not an error
                if (err !== 405) {
                    return Promise.reject(err);
                }
            });
            saving = result.catch(function() {});
            return result;
        },
        toJSON: function() {
            return JSON.stringify(state);
        },
        reset: function() {
            state = {};
            return api.save();
        }
    };

    register(null, {
        state: api
    });
}
