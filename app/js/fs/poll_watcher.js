export default function(fs, pollInterval) {
    var tagCache = {};
    var fileWatchers = {};
    var fileLocks = {};

    var LOCK_TIMEOUT = 30 * 1000; // 30 seconds

    function pollFiles() {
        Object.keys(fileWatchers).forEach(function(path) {
            // If nobody's listening, let's not poll
            if (fileWatchers[path].length === 0) {
                return;
            }

            // If the file is locked (e.g. write going on), let's not poll
            if (fileLocks[path] && fileLocks[path] > Date.now() - LOCK_TIMEOUT) {
                return;
            }

            fs.getCacheTag(path).then(function(tag) {
                if (tagCache[path] !== tag) {
                    notify(path, "changed");
                    tagCache[path] = tag;
                }
            }, function(err) {
                delete tagCache[path];
                if (err === 404) {
                    var gone = notify(path, "deleted");
                    // Drop those who were told, not any added since
                    gone.forEach(function(fn) {
                        remove(path, fn);
                    });
                } else if (err === 410) {
                    notify(path, "disconnected");
                } else {
                    notify(path, "error");
                }
            });
        });
    }

    // A callback may watch or unwatch, so go through a copy of the list
    function notify(path, kind) {
        var watchers = (fileWatchers[path] || []).slice();
        watchers.forEach(function(fn) {
            fn(path, kind);
        });
        return watchers;
    }

    function remove(path, callback) {
        var index = (fileWatchers[path] || []).indexOf(callback);
        if (index !== -1) {
            fileWatchers[path].splice(index, 1);
        }
    }

    setInterval(pollFiles, pollInterval);

    return {
        watchFile: function(path, callback) {
            fileWatchers[path] = fileWatchers[path] || [];
            fileWatchers[path].push(callback);
        },
        unwatchFile: function(path, callback) {
            remove(path, callback);
        },
        setCacheTag: function(path, tag) {
            tagCache[path] = tag;
        },
        clearTagCache: function() {
            tagCache = {};
        },
        lockFile: function(path) {
            fileLocks[path] = Date.now();
        },
        unlockFile: function(path) {
            delete fileLocks[path];
        }
    };
};
