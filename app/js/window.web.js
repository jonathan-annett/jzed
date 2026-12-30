/* global zed */
/** Web platform: the "window" is the browser tab. */
export default function(eventbus, background) {
    var closeHandler = null;

    eventbus.declare("windowclose");

    // Auto-save is debounced, so a reload or tab close can arrive before
    // the last edit is written. Start the save and ask the browser to
    // confirm leaving.
    window.addEventListener("beforeunload", function(event) {
        if (!window.zed) {
            return;
        }
        var sessionManager = zed.getService("session_manager");
        var sessions = sessionManager.getSessions();
        var unsaved = Object.keys(sessions).filter(function(path) {
            return sessionManager.hasUnsavedChanges(sessions[path]);
        });
        if (unsaved.length > 0) {
            unsaved.forEach(function(path) {
                sessionManager.saveSession(sessions[path], {
                    now: true
                });
            });
            event.preventDefault();
            event.returnValue = "";
        }
    });

    return {
        close: function(force) {
            if (force || !closeHandler) {
                window.close();
                // Browsers only let scripts close tabs that scripts
                // opened. If we are still here, go back to the picker.
                setTimeout(function() {
                    location.href = "editor.html";
                }, 200);
            } else {
                eventbus.emit("windowclose");
                closeHandler();
            }
        },
        setCloseHandler: function(handler) {
            closeHandler = handler;
        },
        useNativeFrame: function() {
            return true;
        },
        fullScreen: function() {
            if (document.fullscreenElement) {
                document.exitFullscreen();
            } else {
                document.documentElement.requestFullscreen();
            }
        },
        // A web page cannot maximize, minimize, move or resize its window
        maximize: function() {},
        minimize: function() {},
        setBounds: function() {},
        getBounds: function() {
            return {
                width: window.outerWidth,
                height: window.outerHeight,
                top: window.screenY,
                left: window.screenX,
                isMaximized: false
            };
        },
        addResizeListener: function(listener) {
            window.addEventListener("resize", listener);
        },
        focus: function() {
            window.focus();
        }
    };
};
