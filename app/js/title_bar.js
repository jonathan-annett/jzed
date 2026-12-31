/*global $, _, chrome */
import opts from "./lib/options.js";

plugin.consumes = ["eventbus", "editor", "command", "window"];
plugin.provides = ["title_bar"];
export default plugin;

function plugin(options, imports, register) {
    var useragent = ace.require("ace/lib/useragent");

    var eventbus = imports.eventbus;
    var editor = imports.editor;
    var command = imports.command;
    var window = imports.window;

    eventbus.declare("projecttitlechanged");
    eventbus.declare("sessionactivitystarted"); // session, name
    eventbus.declare("sessionactivitycompleted"); // session, name
    eventbus.declare("sessionactivityfailed"); // session, error
    eventbus.declare("sessiontoolargetocheck"); // session, whether it is

    var winButtons;
    var barEl, pathBarEl;

    var api = {
        hook: function() {
            if (!window.useNativeFrame()) {
                if (useragent.isMac) {
                    winButtons = "<div class='close'></div><div class='minimize'></div><div class='maximize'></div>";
                } else {
                    winButtons = "<div class='minimize'></div><div class='maximize'></div><div class='close'></div>";
                }
                barEl = $("<div id='titlebar'><div class='windowbuttons'>" + winButtons + "</div><div class='title'></div><div class='fullscreen'></div>");
                $("body").append(barEl);

                // TODO: Rework this to toggle CSS styles
                var buttonsEl = barEl.find(".windowbuttons");
                if (useragent.isMac) {
                    buttonsEl.mousemove(function() {
                        buttonsEl.find("div").css("background-position-y", '-16px');
                    });
                    buttonsEl.mouseout(function() {
                        buttonsEl.find("div").css("background-position-y", '0');
                    });
                    $(window).blur(function() {
                        buttonsEl.find("div").css("background-position-y", '-31px');
                    });
                    $(window).focus(function() {
                        buttonsEl.find("div").css("background-position-y", '0');
                    });
                }
                buttonsEl.find(".close").click(function() {
                    window.close();
                });
                buttonsEl.find(".minimize").click(function() {
                    window.minimize();
                });
                buttonsEl.find(".maximize").click(function() {
                    window.maximize();
                });
                barEl.find(".fullscreen").click(function() {
                    window.fullScreen();
                });
            }

            pathBarEl = $("<div id='pathbar-wrapper'>");
            $("#editor-wrapper").append(pathBarEl);
            eventbus.on("configchanged", update);
            eventbus.on("projecttitlechanged", update);

            // Editbar stuff
            eventbus.on("splitchange", function() {
                editor.getEditors(true).forEach(function(edit) {
                    if (!edit.pathBarEl) {
                        // Bit too early
                        return;
                    }
                    placePathBar(edit);
                });
            });
            eventbus.on("switchsession", switchSession);

            eventbus.once("editorloaded", function() {
                update();
                editor.getEditors(true).forEach(function(edit) {
                    var el = $("<div class='pathbar'><div class='path'>No file</div><div class='unchecked' title='This file is too large to be checked for mistakes: it would slow the computer down.' hidden>not checked: large file</div><div class='info' 'display: none;'></div>");
                    pathBarEl.append(el);
                    el.find(".path").click(function() {
                        editor.setActiveEditor(edit);
                        eventbus.emit("splitswitched", edit);
                        setTimeout(function() {
                            command.exec("Navigate:Goto", edit, edit.session);
                        });
                    });
                    edit.pathBarEl = el;
                    // Now, not at the first change of the splits: until then
                    // all of them would lie on one spot. A saved state can
                    // also name a split that is not restored, and then no
                    // change is announced at all
                    placePathBar(edit);
                });
            });

            eventbus.on("sessiontoolargetocheck", function(session, tooLarge) {
                editor.getEditors().forEach(function(edit) {
                    if (edit.getSession() === session) {
                        edit.pathBarEl.find(".unchecked").prop("hidden", !tooLarge);
                    }
                });
            });
            eventbus.on("sessionactivitystarted", function(session, description) {
                editor.getEditors().forEach(function(edit) {
                    if (edit.getSession() === session) {
                        var infoEl = edit.pathBarEl.find(".info");
                        // Text, not markup: extensions flash messages here
                        infoEl.text(String(description));
                        infoEl.show();
                    }
                });
            });
            eventbus.on("sessionactivitycompleted", function(session) {
                editor.getEditors().forEach(function(edit) {
                    if (edit.getSession() === session) {
                        var infoEl = edit.pathBarEl.find(".info");
                        infoEl.hide();
                    }
                });
            });
            eventbus.on("sessionactivityfailed", function(session, error) {
                editor.getEditors().forEach(function(edit) {
                    if (edit.getSession() === session) {
                        var infoEl = edit.pathBarEl.find(".info");
                        infoEl.fadeIn();
                        infoEl.empty().append($('<span class="error">').text(String(error)));
                        setTimeout(function() {
                            infoEl.hide();
                        }, 3000);
                    }
                });
            });
            eventbus.on("splitswitched", function(activeEdit) {
                editor.getEditors(true).forEach(function(edit) {
                    if (!edit.pathBarEl) {
                        // Bit too early
                        return;
                    }
                    if (edit !== activeEdit) {
                        edit.pathBarEl.removeClass("active");
                    } else {
                        edit.pathBarEl.addClass("active");
                    }
                });
            });
        }
    };

    /**
     * Puts the path bar of an editor where the editor is: `editor-single`
     * makes `pathbar-single`, and so on. It has one such class at a time.
     */
    function placePathBar(edit) {
        var editorClasses = _.filter(edit.container.getAttribute("class").split(" "), function(cls) {
            return cls.indexOf("editor-") === 0;
        });
        var clsToAdd = "pathbar-" + editorClasses[0].substring("editor-".length);
        // Remove old pathbar-* classes
        var pathBarEl = edit.pathBarEl;
        _.each(pathBarEl.attr("class").split(" "), function(cls) {
            if (cls.indexOf("pathbar-") === 0) {
                pathBarEl.removeClass(cls);
            }
        });
        pathBarEl.addClass(clsToAdd);
    }

    function update() {
        var title = opts.get('title');
        if (barEl) {
            var titleEl = barEl.find(".title");

            titleEl.html("<img src='img/zed-small.png'/>" + _.escape(title) + " ");
        } else {
            $("title").text(title);
        }
        // var config = zed.getService("config");
        // pathBarEl.css("height", (config.getPreference("fontSize") + 7) + "px");
        // editor.getEditors(true).forEach(function(edit) {
        //     if (!edit.pathBarEl) {
        //         // Bit too early
        //         return;
        //     }
        //     pathBarEl.find("div").css("font-size", config.getPreference("fontSize") + "px");
        // });
    }

    function switchSession(edit, session) {
        var filename = session.filename || "No file";
        edit.pathBarEl.find('.path').text(filename + (session.readOnly ? " [Read Only]" : ""));
        edit.pathBarEl.find('.unchecked').prop("hidden", true);
        edit.pathBarEl.find('.info').html("");
    }

    register(null, {
        title_bar: api
    });
}
