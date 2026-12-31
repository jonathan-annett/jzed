import { isUpdated, UPDATED } from "./updated.ts";

/**
 * Messages that stay on screen until dismissed or no longer true, for things
 * the user must not miss: a file or setting that could not be written. They do
 * not take the focus, so typing goes on. Everything is inserted as text.
 */
function container() {
    var el = document.getElementById("data-notices");
    if (!el) {
        el = document.createElement("div");
        el.id = "data-notices";
        el.setAttribute("role", "alert");
        document.body.appendChild(el);
    }
    return el;
}

function find(key) {
    return Array.prototype.find.call(container().children, function(child) {
        return child.dataset.key === key;
    });
}

/**
 * `action` adds a button: {label, run}. The notice goes when run() resolves to
 * something other than false. `tone` "info" is for news that is no problem.
 *
 * @param {string} key
 * @param {string} message
 * @param {{label: string, run: () => unknown}} [action]
 * @param {"info"} [tone]
 */
export function showNotice(key, message, action, tone) {
    if (updated && message.indexOf(UPDATED) !== -1) {
        // Whatever it was that failed: said once, and without the rest
        key = "updated";
        message = UPDATED;
        action = tone = undefined;
    }
    var notice = find(key);
    if (!notice) {
        notice = document.createElement("div");
        notice.dataset.key = key;
        if (tone) {
            notice.dataset.tone = tone;
        }
        notice.appendChild(document.createElement("span"));
        var dismiss = document.createElement("button");
        dismiss.type = "button";
        dismiss.textContent = "Dismiss";
        dismiss.addEventListener("click", function() {
            notice.remove();
        });
        notice.appendChild(dismiss);
        if (action) {
            var button = document.createElement("button");
            button.type = "button";
            button.textContent = action.label;
            button.addEventListener("click", function() {
                Promise.resolve(action.run()).then(function(done) {
                    if (done !== false) {
                        notice.remove();
                    }
                }, function(err) {
                    console.error("Could not do that:", err);
                });
            });
            notice.appendChild(button);
        }
        container().appendChild(notice);
    }
    notice.firstChild.textContent = message;
}

export function clearNotice(key) {
    var notice = find(key);
    if (notice) {
        notice.remove();
    }
}

/** Set by a failure, so that nobody else's text can pass for the message */
var updated = false;

/**
 * Says that jZed has been updated also where a part of it is loaded without the
 * user asking, or where a failure is only logged. Vite's code sends this event
 * (in the built editor only) before the `import()` rejects.
 */
export function watchForUpdate() {
    window.addEventListener("vite:preloadError", function(event) {
        if (!silenced && isUpdated(event.payload)) {
            updated = true;
            showNotice("updated", UPDATED);
        }
    });
}

/** How many parts are being fetched ahead of their use, with nobody waiting for them */
var silenced = 0;

/**
 * For a part that is fetched before anybody has asked for it: until the
 * function that this returns is called, a part that cannot be fetched is not
 * announced. Whoever asks for it later fetches again, and that failure is said.
 * To be called before the `import()`, and its result once that has settled or
 * as soon as somebody waits for it.
 *
 * @returns {() => void}
 */
export function silenceUpdateNotice() {
    var over = false;
    silenced++;
    return function() {
        if (!over) {
            over = true;
            silenced--;
        }
    };
}

/** A short description of whatever a backend rejected with */
export function describeError(err) {
    if (isUpdated(err)) {
        updated = true;
        return UPDATED;
    }
    if (typeof err === "number") {
        return "error " + err;
    }
    if (err && (err.name || err.message)) {
        return [err.name, err.message].filter(Boolean).join(": ");
    }
    return String(err);
}
