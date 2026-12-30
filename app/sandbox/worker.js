/*global define, sandboxRequest, _, self, Promise, onmessage*/
/**
 * The worker that extension code runs in. It is started by the sandbox frame
 * (frame.ts) from a blob that first imports RequireJS, Underscore and JSON5.
 *
 * It shares its global scope with extension code, so nothing in here protects
 * anything: the editor treats every message from this worker as hostile (see
 * js/sandbox/host.ts). What confines it is its opaque origin and the content
 * security policy it inherits from the frame.
 */
var debug = false;

self.window = self;

// The editor answers every request for a module, with an error if need be. A
// time limit would only fail large modules on slow machines
require.config({
    waitSeconds: 0
});

// This worker's own channel to the editor. The frame sends it first
var editorPort = null;
var unsent = [];

function send(message) {
    if (editorPort) {
        editorPort.postMessage(message);
    } else {
        unsent.push(message);
    }
}

define("configfs", [], {
    load: function(name, req, onload, config) {
        sandboxRequest("zed/loader", "source", [name]).then(function(text) {
            onload.fromText(amdTransformer(name, text));
        }, function(err) {
            console.error("Error while loading file", name, err);
            onload.error(new Error("Could not load " + name + ": " + err));
        });
    }
});

function absPath(abs, rel) {
    var absParts = abs.split('/');
    var relParts = rel.split('/');
    absParts.pop(); // dir
    for(var i = 0; i < relParts.length; i++) {
        if(relParts[i] === '.') {
            continue;
        }
        if(relParts[i] === '..') {
            absParts.pop();
            continue;
        }
        absParts = absParts.concat(relParts.slice(i));
        break;
    }
    return absParts.join('/');
}

/**
 * This rewrites extension code in two minor ways:
 * - requires are rewritten to all point to configfs!
 * - AMD wrappers are added if they're not already there'
 */
function amdTransformer(moduleAbsPath, source) {
    // If this source file is not doing funky stuff like overriding require
    if (!/require\s*=/.exec(source)) {
        source = source.replace(/require\s*\((["'])(.+)["']\)/g, function(all, q, mod) {
            var newMod = mod;
            if (mod.indexOf("zed/") === 0) {
                newMod = "configfs!/api/" + mod;
            } else if (mod.indexOf(".") === 0) {
                newMod = "configfs!" + absPath(moduleAbsPath, mod);
            } else {
                return all;
            }
            return "require(" + q + newMod + (/\.js$/.exec(newMod) ? "" : ".js") + q + ")";
        });
    }
    // If no AMD wrapper is there yet, add it
    if (source.indexOf("define(function(") === -1) {
        source = "define(function(require, exports, module) {" + source + "\n});";
    }
    return source;
}

var id = 0;
var waitingForReply = {};

self.sandboxRequest = function(module, call, args) {
    return new Promise(function(resolve, reject) {
        id++;
        waitingForReply[id] = {
            resolve: resolve,
            reject: reject
        };
        send({
            type: "request",
            id: id,
            module: module,
            call: call,
            args: args
        });
    });
};

function handleApiResponse(event) {
    var data = event.data;
    var p = waitingForReply[data.replyTo];

    if (undefined !== data.err && null !== data.err) {
        p.reject(data.err);
    } else {
        p.resolve(data.result);
    }
    delete waitingForReply[data.replyTo];
}

onmessage = function(event) {
    onmessage = null;
    editorPort = event.ports[0];
    editorPort.onmessage = handleMessage;
    editorPort.postMessage({
        type: "ready"
    });
    unsent.forEach(send);
    unsent = [];
};

function handleMessage(event) {
    var data = event.data;
    var id = data.id;
    var url = data.url;

    if (data.replyTo) {
        return handleApiResponse(event);
    }
    if (!url) {
        return;
    }

    require([url], function(fn) {
        Promise.resolve(data.data).then(fn).then(function(result) {
            var message = {
                replyTo: id,
                result: result
            };
            if (debug) {
                console.log(message);
            }
            send(message);
        }, function(err) {
            var message = {
                replyTo: id,
                err: err
            };
            send(message);
        });
    }, function(err) {
        // Forget what failed, so that the next try loads it again
        (err.requireModules || []).forEach(function(name) {
            require.undef(name);
        });
        send({
            replyTo: id,
            err: err.message
        });
    });
}

// Override console.log etc
var oldLog = console.log;
var oldWarn = console.warn;
var oldError = console.error;
var oldInfo = console.info;
var noop = function() {};
console.log = log("log", oldLog);
console.warn = log("warn", oldWarn);
console.error = log("error", oldError);
console.info = log("info", oldInfo);

onerror = function(err) {
    log("error", noop)(err.message, err.filename, err.lineno, err.stack);
};

function log(level, oldFn) {
    function toLogEntry(args) {
        var s = '';
        _.each(args, function(arg) {
            if (_.isString(arg)) {
                s += arg;
            } else {
                s += JSON5.stringify(arg, null, 2);
            }
            s += ' ';
        });
        return s;
    }
    return function() {
        send({
            type: "log",
            level: level,
            message: toLogEntry(arguments)
        });
        // sandboxRequest("zed/log", "log", [level, toLogEntry(arguments)]).then(function() {});
    };
}
