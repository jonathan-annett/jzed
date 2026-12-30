/**
 * Web platform configuration filesystem: browser storage layered over the
 * read-only config shipped with the application.
 */
import architect from "../../dep/architect.js";
import { openConfigArchive } from "./config_archive.ts";
import archiveUrl from "virtual:config-archive";

// One for every instance, so the archives are fetched once per page. The dev
// server has none
var archive = archiveUrl ? openConfigArchive(archiveUrl) : undefined;

// The layers that were opened ahead of the plugin that will use them
var prepared;

/**
 * Opens the configuration's storage and fetches its archive while the rest of
 * the application is still loading, instead of when the first file is read.
 * Call once the plugins are defined.
 */
export function prepareConfigFs() {
    if (archive) {
        archive.preload();
    }
    prepared = openLayers();
    // The plugin that takes them reports a failure
    prepared.catch(function() {});
}

plugin.provides = ["fs"];
export default plugin;

function openLayers() {
    return Promise.all([getFs({
        packagePath: "fs/browser",
        namespace: "config"
    }), getFs({
        packagePath: "fs/static",
        url: "config",
        archive: archive,
        readOnlyFn: function(path) {
            return path !== "/.zedstate" && path !== "/user.json" && path !== "/user.css";
        },
        optionalFiles: ["/.zedstate", "/packages/last.update"]
    })]);
}

function plugin(options, imports, register) {
    var opening = prepared || openLayers();
    prepared = undefined;
    opening.then(function(layers) {
        return getFs({
            packagePath: "fs/union",
            fileSystems: layers,
            watchSelf: options.watchSelf
        }).then(function(fs) {
            // The files in browser storage: added, or replacing shipped ones
            fs.listReplaced = function() {
                return layers[0].listFiles();
            };
            // A file known not to be in that list, without looking in browser
            // storage for it and then again for its version
            fs.readShipped = function(path) {
                return layers[1].readFile(path);
            };
            return fs;
        });
    }).then(function(fs) {
        register(null, {
            fs: fs
        });
    }, function(err) {
        register(err);
    });
}

// Creates local architect application with just the file system module
function getFs(config) {
    return new Promise(function(resolve, reject) {
        architect.resolveConfig([config, "./history"], function(err, config) {
            if (err) {
                return reject(err);
            }
            architect.createApp(config, function(err, app) {
                if (err) {
                    return reject(err);
                }
                resolve(app.getService("fs"));
            });
        });
    });
}
