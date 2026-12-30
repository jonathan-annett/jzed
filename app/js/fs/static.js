/**
 * This module implements the read-only file system, essentially a simple
 * way to serve files from folders from within the Zed application
 */
import http_cache from "../lib/http_cache.js";
import fsUtil from "./util.js";

plugin.provides = ["fs"];
export default plugin;

function plugin(options, imports, register) {
    var root = options.url;
    var readOnlyFn = options.readOnlyFn;
    // Files that are expected to be absent: reported as missing without a
    // request (which would log a 404 in the browser console)
    var optionalFiles = options.optionalFiles || [];
    // The built site's archives of this folder (fs/config_archive.ts). Without
    // them, or for what they cannot answer, the server is asked file by file
    var archive = options.archive;
    var unknown = Promise.resolve({
        kind: "unknown"
    });

    function markReadOnly(path) {
        if (!window.readOnlyFiles) {
            window.readOnlyFiles = {};
        }
        if (readOnlyFn && readOnlyFn(path)) {
            window.readOnlyFiles[path] = true;
        }
    }

    function fetchFile(url, path, binary) {
        return new Promise(function(resolve, reject) {
            $.ajax({
                type: "GET",
                url: url,
                error: function(xhr) {
                    reject(xhr.status);
                },
                success: function(res) {
                    markReadOnly(path);
                    if (binary) {
                        res = fsUtil.uint8ArrayToBinaryString(new Uint8Array(res));
                    }
                    resolve(res);
                },
                dataType: binary ? "arraybuffer" : "text"
            });
        });
    }

    function lookUp(path) {
        return archive ? archive.read(path) : unknown;
    }

    function fetchList() {
        return lookUp("/all").then(function(found) {
            return found.kind === "text" ? found.text : http_cache.fetchUrl(root + "/all", {});
        });
    }

    var api = {
        listFiles: function() {
            return fetchList().then(function(res) {
                var items = res.split("\n");
                for (var i = 0; i < items.length; i++) {
                    if (!items[i]) {
                        items.splice(i, 1);
                        i--;
                    }
                }
                return items;
            });
        },
        readFile: function(path, binary) {
            if (optionalFiles.indexOf(path) !== -1) {
                return Promise.reject(404);
            }
            return lookUp(path).then(function(found) {
                if (found.kind === "text") {
                    markReadOnly(path);
                    return binary ? fsUtil.uint8ArrayToBinaryString(new TextEncoder().encode(found.text)) : found.text;
                }
                if (found.kind === "url") {
                    return fetchFile(found.url, path, binary).catch(function(err) {
                        // Gone since this page was loaded: a newer release
                        return err === 404 ? fetchFile(root + path, path, binary) : Promise.reject(err);
                    });
                }
                return fetchFile(root + path, path, binary);
            });
        },
        refuses: {
            write: "This project is read-only",
            delete: "This project is read-only: nothing in it can be deleted",
            rename: "This project is read-only: nothing in it can be renamed"
        },
        writeFile: function(path, content, binary) {
            return Promise.reject(405); // Method not allowed
        },
        deleteFile: function(path) {
            return Promise.reject(405); // Method not allowed
        },
        watchFile: function() {
            // Nop
        },
        unwatchFile: function() {
            // Nop
        },
        getCacheTag: function(path) {
            function ask() {
                return http_cache.fetchUrl(root + path, {}).then(function() {
                    return "unchanged";
                }, function(err) {
                    // 404 only if the server says so: not when it is unreachable
                    console.log("Could not check", path, err);
                    return Promise.reject(err);
                });
            }
            if (!archive) {
                return ask();
            }
            return archive.has(path).then(function(has) {
                return has ? "unchanged" : ask();
            });
        },
        getCapabilities: function() {
            return {};
        }
    };

    register(null, {
        fs: api
    });
}
