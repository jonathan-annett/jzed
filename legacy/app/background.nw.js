var inited = false;

// Editor socket
// TODO: Factor this out somehow
var timeOut = 2000;
var reconnectTimeout = null;
var pingInterval = null;
var pongTimeout = null;
var editorSocketConn;
var currentSocketOptions = {};
var openProjects = {}, ignoreClose = false;

function log() {
    for (var i = 0; i < arguments.length; i++) {
        var arg = arguments[i];
        if (typeof arg === "string") {
            process.stdout.write(arg);
        } else {
            process.stdout.write(JSON.stringify(arg));
        }
        process.stdout.write(' ');
    }
    process.stdout.write("\n");
}

function init() {
    if (inited) {
        return;
    }
    var require = window.require;
    var nodeRequire = window.nodeRequire;
    var gui = require("nw.gui");
    var Promise = window.Promise;
    var WebSocket = nodeRequire("ws");
    inited = true;

    if (gui.App.argv.length === 0) {
        restoreOpenWindows();
    }

    function openEditor(title, url) {
        var w = gui.Window.open('editor.html?url=' + encodeURIComponent(url) + '&title=' + encodeURIComponent(title), {
            position: 'center',
            width: 1024,
            height: 768,
            frame: true,
            toolbar: false,
            icon: "Icon.png"
        });
        return new Promise(function(resolve) {
            w.once("loaded", function() {
                w.focus();
                resolve({
                    addCloseListener: function(listener) {
                        w.on("closed", function() {
                            listener();
                        });
                    },
                    window: w.window,
                    focus: function() {
                        w.focus();
                    }
                });
            });
        });
    }


    function initEditorSocket(server) {
        function createUUID() {
            var s = [];
            var hexDigits = "0123456789ABCDEF";
            for (var i = 0; i < 32; i++) {
                s[i] = hexDigits.substr(Math.floor(Math.random() * 0x10), 1);
            }
            s[12] = "4";
            s[16] = hexDigits.substr((s[16] & 0x3) | 0x8, 1);

            var uuid = s.join("");
            return uuid;
        }

        var userKey = window.localStorage.zedremUserKey ? JSON.parse(window.localStorage.zedremUserKey) : null;
        if (!userKey) {
            userKey = createUUID();
            window.localStorage.zedremUserKey = JSON.stringify(userKey);
        }
        currentSocketOptions = {
            server: server,
            userKey: userKey
        };
        editorSocket(currentSocketOptions);
    }


    function closeSocket() {
        if (editorSocketConn) {
            currentSocketOptions.status = 'disconnected';
            if (reconnectTimeout) {
                clearTimeout(reconnectTimeout);
            }
            if (pingInterval) {
                clearInterval(pingInterval);
            }
            if (pongTimeout) {
                clearTimeout(pongTimeout);
            }
            editorSocketConn.onclose = function() {};
            editorSocketConn.close();
        }
    }

    function editorSocket(zedremConfig) {
        if (!zedremConfig.server) {
            // You can disable connecting to zedrem by setting server to null or false
            return;
        }
        log("Attempting to connect to", zedremConfig.server + "/editorsocket");
        editorSocketConn = new WebSocket(zedremConfig.server + '/editorsocket', {
            origin: zedremConfig.server,
            rejectUnauthorized: false
        });
        editorSocketConn.on("open", function() {
            log("Connected to zedrem server!");
            currentSocketOptions.status = 'connected';
            editorSocketConn.send(JSON.stringify({
                version: "1",
                UUID: zedremConfig.userKey
            }));
            timeOut = 2000;
            pingInterval = setInterval(function() {
                log("Ping");
                editorSocketConn.send(JSON.stringify({
                    type: "ping"
                }));
                pongTimeout = setTimeout(function() {
                    log("Ping timed out, reconnecting...");
                    closeSocket();
                    initEditorSocket(zedremConfig.server);
                }, 3000);
            }, 5000);
        });
        editorSocketConn.on("error", function(err) {
            log("Socket error", err.message);
            close(err);
        });
        editorSocketConn.on("message", function(message) {
            try {
                message = JSON.parse(message);
                switch (message.type) {
                    case 'pong':
                        clearTimeout(pongTimeout);
                        pongTimeout = null;
                        log("Got pong");
                        break;
                    case 'open':
                        var url = zedremConfig.server.replace("ws://", "http://").replace("wss://", "https://") + "/fs/" + message.url;
                        log("Now have ot open URL:", url);
                        openEditor("Remote", url);
                        break;
                }
            } catch (e) {
                log("Couldn't deserialize:", message, e);
            }
        });
        editorSocketConn.on("close", close);

        function close(e) {
            log("Close", e);
            if (timeOut < 5 * 60 * 1000) { // 5 minutes max
                timeOut *= 2;
            }
            closeSocket();
            log("Socket closed, retrying in", timeOut / 1000, "seconds");
            reconnectTimeout = setTimeout(function() {
                editorSocket(zedremConfig);
            }, timeOut);
        }
    }

    exports.initEditorSocket = initEditorSocket;

    // OPEN PROJECTS
    // Returns true if an editor needs to be opened, returns false is not (and focus has been handled already)
    exports.openProject = function(title, url) {
        log("Going to open", title, url);
        if (openProjects[url]) {
            var win = openProjects[url].win;
            win.focus();
            win.window.zed.services.editor.getActiveEditor().focus();
            return false;
        } else {
            // openEditor(title, url);
            return true;
        }
    };

    exports.registerWindow = function(title, url, win) {
        if (!url) {
            return;
        }
        openProjects[url] = {
            win: win,
            title: title
        };
        win.on("close", function() {
            process.stdout.write("Closed a window: " + url);
            delete openProjects[url];
            saveOpenWindows();
        });
        saveOpenWindows();
    };

    exports.getOpenWindows = function() {
        var wins = [];
        Object.keys(openProjects).forEach(function(url) {
            wins.push({
                title: openProjects[url].title,
                url: url
            });
        });
        return wins;
    };

    exports.closeAllWindows = function() {
        ignoreClose = true;
        for (var url in openProjects) {
            openProjects[url].win.close();
        }
    };

    function saveOpenWindows() {
        if (!ignoreClose) {
            try {
                window.localStorage.openWindows = JSON.stringify(exports.getOpenWindows());
            } catch (e) {
                log("Could save open windows");
            }
        }
    }

    function restoreOpenWindows() {
        ignoreClose = false;
        var openWindows = window.localStorage.openWindows;
        if (openWindows) {
            openWindows = JSON.parse(openWindows);
        } else {
            openWindows = [];
        }
        var first = true;
        openWindows.forEach(function(win) {
            if (first) {
                window.location = "editor.html?title=" + encodeURIComponent(win.title) + "&url=" + encodeURIComponent(win.url);
                first = false;
                return;
            }
            openEditor(win.title, win.url);
        });
    }


}

exports.init = init;

exports.configZedrem = function(newServer) {
    if (!inited) {
        init();
    }
    if (currentSocketOptions.server !== newServer) {
        exports.initEditorSocket(newServer);
    }
};

exports.getSocketOptions = function() {
    return currentSocketOptions;
};

process.on('uncaughtException', function(err) {
    process.stdout.write('Caught exception: ' + err);
});
