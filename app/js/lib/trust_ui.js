/**
 * The two pieces of UI for the project trust rule: a notice that settings were
 * left out, and the question whether to trust the project. Everything is
 * inserted as text: setting names come from the project.
 */
var dismissed = null;

function element(tag, attributes, text) {
    var el = document.createElement(tag);
    Object.keys(attributes || {}).forEach(function(name) {
        el.setAttribute(name, attributes[name]);
    });
    if (text !== undefined) {
        el.textContent = text;
    }
    return el;
}

function remove(id) {
    var el = document.getElementById(id);
    if (el) {
        el.remove();
    }
}

function summary(ignored) {
    var names = ignored.slice(0, 12).join(", ");
    return ignored.length > 12 ? names + " and " + (ignored.length - 12) + " more" : names;
}

/**
 * A button press counts only if it comes from the user, not from a script.
 * The button is never given the focus, so a key press aimed at something else
 * cannot press it.
 */
function button(id, label, onPress) {
    var el = element("button", {
        id: id,
        type: "button"
    }, label);
    el.addEventListener("click", function(event) {
        if (event.isTrusted) {
            onPress();
        }
    });
    return el;
}

/**
 * Style sheets that come from the configuration, and so perhaps from a
 * package. They are off while a security question is open: they could hide or
 * relabel it.
 */
var CONFIGURED_STYLES = ["window-theme-css", "editor-theme-css", "user-css"];
// id of an open dialog -> function that closes it
var openDialogs = {};
var questions = 0;

/**
 * Switches these style sheets off while a security question is open. Returns
 * the function to call when it is answered.
 */
export function holdConfiguredStyles() {
    var held = true;
    function update() {
        CONFIGURED_STYLES.forEach(function(id) {
            var style = document.getElementById(id);
            if (style) {
                // Unlike "disabled", this lasts when the theme is loaded again
                style.media = questions ? "not all" : "";
            }
        });
    }
    questions++;
    update();
    return function() {
        if (held) {
            held = false;
            questions--;
            update();
        }
    };
}

/** Long enough for a click meant for something else to miss the button */
var BUTTON_DELAY = 500;

/**
 * Asks a question that only the user may answer. Resolves to true if the
 * confirming button was clicked, to false for the other one or Escape.
 *
 * @param {{id: string, title: string, lines: string[], confirm?: string, cancel: string}} options
 * @returns {Promise<boolean>}
 */
export function securityDialog(options) {
    if (openDialogs[options.id]) {
        openDialogs[options.id](false);
    }
    var dialog = element("div", {
        id: options.id,
        class: "security-dialog",
        role: "dialog",
        "aria-label": options.title
    });
    dialog.appendChild(element("h2", {}, options.title));
    options.lines.forEach(function(line) {
        dialog.appendChild(element("p", {}, line));
    });
    // The buttons of the trust dialog are "trust-confirm" and "trust-cancel"
    var prefix = options.id.replace(/-dialog$/, "");
    return new Promise(function(resolve) {
        var releaseStyles;

        function close(answer) {
            document.removeEventListener("keydown", onKey, true);
            dialog.remove();
            delete openDialogs[options.id];
            releaseStyles();
            resolve(answer);
        }

        function onKey(event) {
            // A modal dialog (lib/modal.ts) over this one gets the key
            if (event.key === "Escape" && !document.querySelector("[data-editor-modal]")) {
                event.stopPropagation();
                close(false);
            }
        }
        if (options.confirm) {
            var confirm = button(prefix + "-confirm", options.confirm, function() {
                close(true);
            });
            confirm.disabled = true;
            setTimeout(function() {
                confirm.disabled = false;
            }, BUTTON_DELAY);
            dialog.appendChild(confirm);
        }
        dialog.appendChild(button(prefix + "-cancel", options.cancel, function() {
            close(false);
        }));
        document.addEventListener("keydown", onKey, true);
        openDialogs[options.id] = close;
        releaseStyles = holdConfiguredStyles();
        document.body.appendChild(dialog);
    });
}

export default {
    /** `onTrust` null: this project cannot be trusted, so that is not offered */
    showNotice: function(report, onTrust) {
        remove("project-trust-notice");
        var key = report.ignored.join("\n");
        if (!report.ignored.length || key === dismissed) {
            return;
        }
        var notice = element("div", {
            id: "project-trust-notice",
            role: "status"
        });
        notice.appendChild(element("div", {}, report.trusted ?
            "Some settings in this project's zedconfig.json are never taken from a project:" :
            "This project is not trusted, so part of its zedconfig.json was ignored:"));
        notice.appendChild(element("div", {
            class: "ignored"
        }, summary(report.ignored)));
        if (!report.trusted && onTrust) {
            notice.appendChild(element("div", {}, "If you trust its authors, run the command Project:Trust."));
            notice.appendChild(button("project-trust-open", "Trust this project...", onTrust));
        }
        notice.appendChild(button("project-trust-dismiss", "Dismiss", function() {
            dismissed = key;
            notice.remove();
        }));
        document.body.appendChild(notice);
    },

    /** Resolves to true only if the user presses the button to trust */
    confirmTrust: function(url, ignored) {
        return securityDialog({
            id: "trust-dialog",
            title: "Trust this project?",
            lines: [url, "Its zedconfig.json will be able to add commands, key bindings, " +
                "handlers and themes. Commands run code that can read and change the files of this project " +
                "and, if you allow it, use the network. Trust it only if you trust everyone who can change it."
            ].concat(ignored.length ? ["Ignored now: " + summary(ignored)] : []),
            confirm: "Trust project",
            cancel: "Cancel"
        });
    }
};
