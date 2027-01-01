import { canOpenFolders, rememberFolder } from "./fs/local_folders.ts";
import { folderAddress } from "./fs/local_gate.ts";
import { askAboutDroppedZip, droppedZip } from "./fs/zip_choose.ts";
import { debug } from "./lib/debug_log.ts";

plugin.consumes = ["ui", "fs", "goto", "eventbus"];
plugin.provides = ["dnd"];
export default plugin;

function plugin(options, imports, register) {
    var ui = imports.ui;
    var fs = imports.fs;
    var goto = imports.goto;
    var eventbus = imports.eventbus;

    var api = {
        init: function() {
            var el = document.querySelector("body");

            function isFile(e) {
                var types = e.dataTransfer.types;
                if (types && Array.prototype.indexOf.call(types, "Files") !== -1)
                    return true;
            }

            function dragover(e) {
                if (!isFile(e)) return;
                e.stopPropagation();
                e.preventDefault();
            }

            function dragleave(e) {
                if (!isFile(e)) return;
                e.stopPropagation();
                e.preventDefault();
            }

            function drop(e) {
                if (!isFile(e)) return;
                debug("Dropped");
                e.stopPropagation();
                e.preventDefault();

                ui.unblockUI();

                filesDropped(e.dataTransfer);
            }

            el.addEventListener('dragover', dragover, false);
            el.addEventListener('dragleave', dragleave, false);
            el.addEventListener('drop', drop, false);
        }
    };

    function saveFile(file) {
        return new Promise(function(resolve, reject) {
            var fileReader = new FileReader();
            fileReader.onload = function(e) {
                var content = e.target.result;
                debug(file.path);
                fs.writeFile(file.path, content, true).then(function() {
                    eventbus.emit("filechanged", file.path);
                    resolve();
                }, reject);
            };
            fileReader.onerror = function() {
                reject(fileReader.error);
            };
            file.entry.file(function(blob) {
                fileReader.readAsBinaryString(blob);
            }, reject);
        });
    }

    // A directory reader hands out its entries in batches, until an empty one
    function readAllEntries(dir) {
        var reader = dir.createReader();
        var all = [];
        return new Promise(function(resolve, reject) {
            (function next() {
                reader.readEntries(function(entries) {
                    if (entries.length === 0) {
                        return resolve(all);
                    }
                    all = all.concat(Array.prototype.slice.call(entries));
                    next();
                }, reject);
            })();
        });
    }

    // The files of a dropped file or directory, with where each is to go
    function collect(entry, rootPath, files) {
        if (entry.isFile) {
            files.push({
                entry: entry,
                path: rootPath + entry.fullPath
            });
            return Promise.resolve(files);
        }
        return readAllEntries(entry).then(function(entries) {
            return Promise.all(entries.map(function(child) {
                return collect(child, rootPath, files);
            }));
        }).then(function() {
            return files;
        });
    }

    /**
     * Resolves to the files that may be written: those that are new, and the
     * existing ones if the user agrees to replace them. Cancel keeps them.
     */
    function confirmReplacing(files) {
        var existing = [];
        // One at a time: the reads of many large files would add up
        return files.reduce(function(done, file) {
            return done.then(function() {
                return fs.readFile(file.path, true).then(function() {
                    existing.push(file);
                }, function(err) {
                    // Not known to be absent: not written over either way
                    if (err !== 404) {
                        return Promise.reject(err);
                    }
                });
            });
        }, Promise.resolve()).then(function() {
            if (existing.length === 0) {
                return files;
            }
            var names = existing.slice(0, 3).map(function(file) {
                return file.path;
            }).join(", ") + (existing.length > 3 ? " and " + (existing.length - 3) + " more" : "");
            ui.unblockUI();
            return ui.prompt({
                message: "Already there: " + names + ". OK replaces; Cancel keeps what is there and uploads only new files.",
                width: 400,
                height: 150
            }).then(function(replace) {
                ui.blockUI("Uploading...");
                return replace ? files : files.filter(function(file) {
                    return existing.indexOf(file) === -1;
                });
            });
        });
    }

    /**
     * On the project picker there is nothing to upload into: a dropped folder
     * is opened instead, where the browser gives access to it.
     */
    function openDroppedFolder(data) {
        var item = data.items.length === 1 && data.items[0];
        if (!fs.isEmpty || !item || !item.getAsFileSystemHandle || !canOpenFolders()) {
            return false;
        }
        // Must be asked for before the event handler returns
        item.getAsFileSystemHandle().then(function(handle) {
            if (handle && handle.kind === "directory") {
                return rememberFolder(handle).then(function(folder) {
                    location.href = folderAddress(folder);
                });
            }
        }).catch(function(err) {
            console.error("Could not open the dropped folder", err);
        });
        return true;
    }

    function filesDropped(data) {
        var zip = droppedZip(data);
        if (zip && fs.isEmpty) {
            zip.open();
            return;
        }
        if (openDroppedFolder(data)) {
            return;
        }
        // Only there while the event is handled
        var entries = [];
        for (var i = 0; i < data.items.length; i++) {
            var item = data.items[i];
            entries.push(item.webkitGetAsEntry());
        }
        if (!zip) {
            upload(entries);
            return;
        }
        askAboutDroppedZip(zip.name).then(function(answer) {
            if (answer === "open") {
                zip.open();
            } else if (answer === "add") {
                upload(entries);
            }
        }).catch(function(err) {
            console.error("Could not ask about the dropped zip", err);
        });
    }

    function upload(entries) {
        // Before the user is asked where the files are to go
        if (fs.refuses && fs.refuses.write) {
            ui.prompt({
                message: "Nothing was added. " + fs.refuses.write,
                height: 130
            });
            return;
        }
        ui.prompt({
            message: "Uploading files. Desired path prefix:",
            input: "/"
        }).then(function(path) {
            if (!path) {
                return;
            }
            if (path[path.length - 1] === "/") {
                path = path.substring(0, path.length - 1);
            }
            ui.blockUI("Uploading...");
            return Promise.all(entries.map(function(entry) {
                return collect(entry, path, []);
            })).then(function(lists) {
                return confirmReplacing([].concat.apply([], lists));
            }).then(function(files) {
                return Promise.all(files.map(saveFile));
            }).then(function() {
                goto.fetchFileList();
                ui.unblockUI();
            }, function(err) {
                goto.fetchFileList();
                ui.unblockUI();
                return ui.prompt({
                    message: "Upload incomplete, some files were not written: " + ((err && err.message) || err)
                });
            });
        });
    }

    register(null, {
        dnd: api
    });
}
