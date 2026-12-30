/**
 * Implements the preview split mode
 */
// TODO: Redo all of this, it's messy and buggy
/*global $, _ */
import { connectFrame } from "./sandbox/frame_link.ts";
import { readPreviewColors } from "./lib/preview_colors.ts";
import { PREVIEW_PAGE } from "../sandbox_files.ts";
import { webUrl } from "./lib/urls.js";
import opts from "./lib/options.js";
import { isProjectTrusted } from "./lib/project_trust.js";

plugin.consumes = ["split", "state", "editor", "command", "eventbus"];
plugin.provides = ["preview"];
export default plugin;

function plugin(options, imports, register) {
    var resetEditorDiv = imports.split.resetEditorDiv;
    var switchSplit = imports.split.switchSplit;
    var state = imports.state;
    var editor = imports.editor;
    var command = imports.command;
    var eventbus = imports.eventbus;

    var previewWrapperEl;
    var previewEl;
    var previewScrollY = 0;
    // Set while the page in the frame is loading or loaded
    var previewPort = null;
    // What was last given to the frame, to give it again in another theme's colours
    var shown = null;
    var shownColors = null;
    var recolourTimer = null;

    eventbus.declare("preview");

    var api = {
        hook: function() {
            eventbus.on("allsessionsloaded", function() {
                previewScrollY = state.get("preview.scrollY") || 0;
                var splitState = state.get("split");
                if (splitState && ("" + splitState).indexOf("preview-") === 0) {
                    splitPreview(parseInt(splitState.substring("preview-".length), 10));
                }
            });
            // The saved state is a file in the project. Previewing runs the
            // preview command over the document, so only a trusted project gets
            // a preview split back unasked. The state must be changed: while it
            // says "preview", the document is rendered even if the frame is
            // hidden.
            eventbus.on("stateloaded", function() {
                if (("" + state.get("split")).indexOf("preview-") === 0 && !isProjectTrusted(opts.get("url") || "")) {
                    state.set("split", "1");
                }
            });
            eventbus.on("splitchange", function(type) {
                if (type.indexOf("preview-") === -1) {
                    // Not a preview split, hide the preview
                    previewWrapperEl.hide();
                }
            });
            eventbus.on("sessionchanged", delayedUpdate);
            eventbus.on("sessionupdated", delayedUpdate);
            eventbus.on("switchsession", delayedUpdate);
        },
        init: function() {
            previewWrapperEl = $("<div id='preview-wrapper' class='preview-vsplit2-right'>").hide();
            $("#editor-wrapper").append(previewWrapperEl);
            watchTheme();
        },
        /**
         * `themed`: the markup was generated and has no colours of its own, so
         * it is shown in those of the editor theme. A user's page is not.
         */
        showPreview: function(html, open, themed) {
            if (open && !isPreviewing()) {
                splitPreview();
                // TODO: Opening the split also asks for a preview of the
                // document, which must not come after this one
                return setTimeout(function() {
                    api.showPreview(html, false, themed);
                }, 800);
            }
            if (!previewPort) {
                previewPort = loadFrame();
            }
            previewPort.then(function(port) {
                shown = {
                    html: html,
                    themed: !!themed
                };
                post(port);
            }, function(err) {
                previewPort = null;
                previewWrapperEl.text("No preview: " + err.message);
            });
        },
    };

    function post(port) {
        shownColors = shown.themed ? readPreviewColors() : null;
        port.postMessage({
            html: shown.html,
            colors: shownColors
        });
        previewEl.style.visibility = "";
    }

    /**
     * The theme is a style sheet and a class on the body (theme.js), and the
     * user's own CSS can change its colours. Style sheets are also switched off
     * while a security question is shown.
     */
    function watchTheme() {
        var observer = new MutationObserver(function() {
            clearTimeout(recolourTimer);
            recolourTimer = setTimeout(recolour);
        });
        ["window-theme-css", "editor-theme-css", "user-css"].forEach(function(id) {
            observer.observe(document.getElementById(id), {
                childList: true,
                attributes: true
            });
        });
        observer.observe(document.body, {
            attributes: true,
            attributeFilter: ["class"]
        });
    }

    function recolour() {
        if (!previewPort || !shown || !shown.themed) {
            return;
        }
        previewPort.then(function(port) {
            if (shown.themed && JSON.stringify(readPreviewColors()) !== JSON.stringify(shownColors)) {
                post(port);
            }
        }, function() {
            // Said when the preview was asked for
        });
    }

    /**
     * The content is untrusted. It is shown by a page on the sandbox origin
     * (app/sandbox/preview.ts), which runs no scripts of the content and loads
     * nothing from the network. Loaded for the first preview only.
     */
    function loadFrame() {
        previewEl = document.createElement("iframe");
        previewEl.id = "preview";
        previewEl.title = "Preview";
        // The empty page is white: not shown before it has content and colours
        previewEl.style.visibility = "hidden";
        var port = connectFrame(previewEl, PREVIEW_PAGE, "jzed-preview-ready").then(function(port) {
            port.onmessage = function(event) {
                var url = event.data && event.data.type === "link" && webUrl(event.data.url);
                if (url) {
                    window.open(url, "_blank", "noopener");
                }
            };
            return port;
        });
        previewWrapperEl.empty().append(previewEl);
        return port;
    }

    function isPreviewing() {
        var splitState = state.get("split");
        return splitState && ("" + splitState).indexOf("preview-") === 0;
    }

    function update() {
        if (!isPreviewing()) {
            return;
        }
        var session = editor.getActiveSession();
        eventbus.emit("preview", session);
    }

    var delayedUpdate = _.debounce(update, 500);

    function splitPreview(style) {
        if (style === undefined) {
            var currentSplit = "" + state.get("split") || "";
            if (currentSplit.indexOf("preview-") === 0) {
                // Increase by one
                style = (parseInt(currentSplit.substring("preview-".length), 10) + 1) % 3;
            } else {
                style = 0;
            }
        }
        state.set("split", "preview-" + style);
        resetEditorDiv($("#editor0")).addClass("editor-vsplit2-left-" + style);
        resetEditorDiv($("#editor1")).addClass("editor-disabled");
        resetEditorDiv($("#editor2")).addClass("editor-disabled");
        previewWrapperEl.attr("class", "preview-vsplit2-right-" + style);
        previewWrapperEl.show();

        var editors = editor.getEditors(true);
        var activeEditor = editor.getActiveEditor();
        if (editors[0] !== activeEditor) {
            var session = activeEditor.getSession();
            activeEditor.setSession(editors[0].getSession());
            editors[0].setSession(session);
        }

        editor.getEditors(true).forEach(function(editor) {
            editor.resize();
        });
        switchSplit();
        eventbus.emit("splitchange", "preview-" + style);
        setTimeout(update, 200);
    }

    command.define("Split:Preview", {
        doc: "Open a split pane with a preview of the current document.",
        exec: function() {
            splitPreview();
        },
        readOnly: true
    });

    return register(null, {
        preview: api
    });
}
