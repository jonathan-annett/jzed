/**
 * This module implements a union fs, it will do fall-through for various operations
 * such as reads and writes, attempting them one by one until one succeeds.
 *
 * Note: currently unionfs overrides file watching behavior and does manual
 *       watching based on content.
 */
/* global _ */
import async from "../lib/async.js";
import poll_watcher from "./poll_watcher.js";

plugin.provides = ["fs"];
export default plugin;

function plugin(options, imports, register) {
    var fileSystems = options.fileSystems;
    var watchSelf = options.watchSelf;

    /**
     * @param options:
     *    - watchSelf: emit change events on things written by this fs
     */
    // Only these mean "try the next layer": the file is not in this one (404),
    // or this one cannot write (405). Any other error must reach the caller: a
    // read that failed must not be answered with the shipped file below, which
    // could then be saved over the real one.
    function attempt(fnName, args, passOn) {
        var index = 0;

        function attemptOne() {
            return fileSystems[index][fnName].apply(fileSystems[index], args).catch(function(err) {
                index++;
                if (err !== passOn || index >= fileSystems.length) {
                    return Promise.reject(err);
                } else {
                    return attemptOne();
                }
            });
        }
        return attemptOne();
    }

    var api = {
        listFiles: function() {
            var files = [];
            return Promise.all(fileSystems.map(function(fs) {
                return fs.listFiles().then(function(files_) {
                    files_.forEach(function(filename) {
                        if (files.indexOf(filename) === -1) {
                            files.push(filename);
                        }
                    });
                }, function(err) {
                    console.error("Got error from filesystem", fs, err);
                });
            })).then(function() {
                return files;
            });
        },
        readFile: function(path, binary) {
            return attempt("readFile", [path, binary], 404).then(function(d) {
                api.getCacheTag(path).then(function(tag) {
                    watcher.setCacheTag(path, tag);
                }, function(err) {
                    console.warn("Could not get the version of", path, err);
                });
                return d;
            });
        },
        writeFile: function(path, content, binary) {
            return attempt("writeFile", [path, content, binary], 405).then(function() {
                if (!watchSelf) {
                    api.getCacheTag(path).then(function(tag) {
                        watcher.setCacheTag(path, tag);
                    }, function(err) {
                        console.warn("Could not get the version of", path, err);
                    });
                }
            });
        },
        deleteFile: function(path) {
            return attempt("deleteFile", [path], 405);
        },
        watchFile: function(path, callback) {
            watcher.watchFile(path, callback);
        },
        unwatchFile: function(path, callback) {
            watcher.unwatchFile(path, callback);
        },
        getCacheTag: function(path) {
            return attempt("getCacheTag", [path], 404);
        },
        getCapabilities: function() {
            return {};
        }
    };

    var watcher = poll_watcher(api, 2000);

    register(null, {
        fs: api
    });
}
