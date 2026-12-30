// @ts-check
/* global indexedDB */
/**
 * A writable filesystem kept in the browser's IndexedDB. Used for the scratch
 * project and for user changes to the configuration on the web platform.
 *
 * options:
 *   - namespace: name of the store, one database per namespace
 *   - title, url: if given, the project is added to the recent projects
 */
import fsUtil from "./util.js";
import { decodeUtf8 } from "./text.js";
import poll_watcher from "./poll_watcher.js";

plugin.consumes = ["history"];
plugin.provides = ["fs"];
export default plugin;

/**
 * @typedef {{ path: string, content: string | Uint8Array<ArrayBuffer>, tag: string }} FileRecord
 *
 * @param {import("../../types/services").PluginOptions & import("../../types/fs").BrowserFsOptions} options
 * @param {Pick<import("../../types/services").ZedServices, "history">} imports
 * @param {import("../../types/services").Register<"fs">} register
 */
function plugin(options, imports, register) {

    var STORE = "files";

    /** @returns {Promise<IDBDatabase>} */
    function open() {
        return new Promise(function(resolve, reject) {
            var req = indexedDB.open("zed-fs-" + options.namespace, 1);
            req.onupgradeneeded = function() {
                req.result.createObjectStore(STORE, {
                    keyPath: "path"
                });
            };
            req.onsuccess = function() {
                resolve(req.result);
            };
            req.onerror = function() {
                reject(req.error);
            };
        });
    }

    open().then(function(db) {
        // Runs one request and resolves once its transaction has committed
        /**
         * @template T
         * @param {IDBTransactionMode} mode
         * @param {(store: IDBObjectStore) => IDBRequest<T>} fn
         * @returns {Promise<T>}
         */
        function run(mode, fn) {
            return new Promise(function(resolve, reject) {
                var tx = db.transaction(STORE, mode);
                var req = fn(tx.objectStore(STORE));
                tx.oncomplete = function() {
                    resolve(req.result);
                };
                // A failed request aborts its transaction. Waiting for the
                // abort gives the reason (QuotaExceededError when storage is
                // full); in an earlier "error" event tx.error is still null.
                tx.onabort = function() {
                    reject(tx.error || req.error);
                };
            });
        }

        /**
         * @param {string} path
         * @returns {Promise<FileRecord>}
         */
        function get(path) {
            return run("readonly", function(store) {
                return store.get(path);
            }).then(function(record) {
                return record || Promise.reject(404);
            });
        }

        /** @type {import("../../types/fs").FileSystemBackend} */
        var api = {
            listFiles: function() {
                return /** @type {Promise<string[]>} */ (run("readonly", function(store) {
                    return store.getAllKeys();
                }));
            },
            readFile: function(path, binary) {
                return get(path).then(function(record) {
                    watcher.setCacheTag(path, record.tag);
                    var content = record.content;
                    // Stored as text, or as bytes if written as binary
                    if (typeof content === "string") {
                        return binary ? fsUtil.uint8ArrayToBinaryString(new TextEncoder().encode(content)) : content;
                    }
                    return binary ? fsUtil.uint8ArrayToBinaryString(content) : decodeUtf8(content);
                });
            },
            // For the static server. The watcher is not told: the editor has not seen the content
            openFile: function(path) {
                if (path === "/.zedstate") {
                    return Promise.reject(404);
                }
                return get(path).then(function(record) {
                    return new File([record.content], path.slice(path.lastIndexOf("/") + 1));
                });
            },
            writeFile: function(path, content, binary) {
                var tag = Date.now() + "-" + Math.random().toString(36).slice(2);
                watcher.lockFile(path);
                return run("readwrite", function(store) {
                    return store.put({
                        path: path,
                        content: binary ? fsUtil.binaryStringAsUint8Array(content) : content,
                        tag: tag
                    });
                }).then(function() {
                    watcher.setCacheTag(path, tag);
                    watcher.unlockFile(path);
                }, function(err) {
                    watcher.unlockFile(path);
                    return Promise.reject(err);
                });
            },
            deleteFile: function(path) {
                return run("readwrite", function(store) {
                    return store.delete(path);
                }).then(function() {});
            },
            watchFile: function(path, callback) {
                watcher.watchFile(path, callback);
            },
            unwatchFile: function(path, callback) {
                watcher.unwatchFile(path, callback);
            },
            getCacheTag: function(path) {
                return get(path).then(function(record) {
                    return record.tag;
                });
            },
            getCapabilities: function() {
                return {};
            }
        };

        var watcher = poll_watcher(api, 2000);

        if (options.url) {
            imports.history.pushProject(/** @type {string} */ (options.title), options.url);
        }

        register(null, {
            fs: api
        });
    }).
    catch (function(err) {
        console.error("Could not open browser storage", err);
        register(err);
    });
}
