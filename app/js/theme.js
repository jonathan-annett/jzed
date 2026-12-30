/* global $, _*/
plugin.consumes = ["config", "command", "eventbus", "configfs", "window"];
plugin.provides = ["theme"];
export default plugin;

function plugin(options, imports, register) {
    var useragent = ace.require("ace/lib/useragent");

    var config = imports.config;
    var command = imports.command;
    var eventbus = imports.eventbus;
    var configfs = imports.configfs;
    var win = imports.window;

    var defaultEditorTheme = 'zed_dark';
    var defaultWindowTheme = 'zed_dark';

    // Setting file watchers (reload theme when any of them change)
    var editorWatchers = [];
    var windowWatchers = [];

    // Themes load one file or more: one that was asked for earlier must not
    // replace a later one
    var editorLoads = 0;
    var windowLoads = 0;
    var userCssLoads = 0;
    var askedEditorTheme = null;
    var askedWindowTheme = null;
    var editorShown = null;
    var windowShown = null;

    // Shown instead of the ones that are set, also after a configuration load
    var previewedEditorTheme = null;
    var previewedWindowTheme = null;

    var api = {
        /** Shows an editor theme without setting it, or with null the one that is set */
        previewEditorTheme: function(name) {
            previewedEditorTheme = name;
            return setEditorTheme(name || config.getPreference("editorTheme")).then(refreshScrollBars);
        },
        /** The same for window themes */
        previewWindowTheme: function(name) {
            previewedWindowTheme = name;
            return setWindowTheme(name || config.getPreference("windowTheme")).then(refreshScrollBars);
        },
        hook: function() {
            eventbus.on("configchanged", function(config) {
                var editorTheme = previewedEditorTheme || config.getPreference("editorTheme");
                var windowTheme = previewedWindowTheme || config.getPreference("windowTheme");
                Promise.all([
                    setEditorTheme(editorTheme),
                    setWindowTheme(windowTheme),
                    loadUserCss()
                ]).then(function() {
                    refreshScrollBars();
                });
            });

            eventbus.on("configcommandsreset", function(config) {
                var allEditorThemes = config.getEditorThemes();
                _.each(allEditorThemes, function(theme, name) {
                    command.defineConfig("Configuration:Editor Theme:" + theme.name, {
                        doc: "Activate this editor theme. Change will take effect " +
                        "immediately, and also persist in jZed's configuration file.",
                        exec: function() {
                            config.setPreference("editorTheme", name);
                            setEditorTheme(name).then(function() {
                                refreshScrollBars();
                            });
                        },
                        readOnly: true
                    });
                });
                
                var allWindowThemes = config.getWindowThemes();
                _.each(allWindowThemes, function(theme, name) {
                    command.defineConfig("Configuration:Window Theme:" + theme.name, {
                        doc: "Activate this window theme. Change will take effect " +
                        "immediately, and also persist in jZed's configuration file.",
                        exec: function() {
                            config.setPreference("windowTheme", name);
                            setWindowTheme(name).then(function() {
                                refreshScrollBars();
                            });
                        },
                        readOnly: true
                    });
                });
            });
        }
    };

    /**
     * Shows an editor theme: its style sheet and the class on the body that the
     * sheet's rules need, always together. Whatever asks for a theme comes
     * through here, and the last to ask wins, however long each takes to load.
     * Resolves when the page shows the theme that was asked for last.
     */
    function setEditorTheme(name) {
        clearWatchers(editorWatchers);
        askedEditorTheme = name;
        var load = ++editorLoads;
        var theme = config.getEditorTheme(name) || config.getEditorTheme(defaultEditorTheme);
        var nativeScrollBars = config.getPreference("nativeScrollBars");
        var customScroll = '';
        if (!nativeScrollBars) {
            customScroll = ' custom-scroll';
        }

        editorShown = loadCss(theme.css, editorWatchers, reloadEditorTheme).then(function(cssCode) {
            if (load !== editorLoads) {
                return editorShown;
            }
            // .text(), because .html() parses, and runs, markup found in the CSS
            $('#editor-theme-css').text(cssCode);
            $("body").attr("class", theme.cssClass + (theme.dark ? " dark ace_dark" : " ") + (win.useNativeFrame() ? " native-chrome" : " ") + (!useragent.isMac ? " non_mac" : " mac") + customScroll);
        });
        return editorShown;
    }

    // The watcher says that a file of the theme changed: load it again. (The
    // theme that was asked for, which need not be the one in the preferences.)
    function reloadEditorTheme() {
        setEditorTheme(askedEditorTheme).then(refreshScrollBars);
    }

    /** Reads the files of a theme, in their order, and watches them for changes */
    function loadCss(cssFiles, watchers, changed) {
        return Promise.all(cssFiles.map(function(file) {
            watchFile(watchers, file, changed);
            return configfs.readFile(file);
        })).then(function(contents) {
            return contents.join("\n");
        });
    }

    /** As setEditorTheme, for the window */
    function setWindowTheme(name) {
        clearWatchers(windowWatchers);
        askedWindowTheme = name;
        var load = ++windowLoads;
        var theme = config.getWindowTheme(name) || config.getWindowTheme(defaultWindowTheme);

        windowShown = loadCss(theme.css, windowWatchers, reloadWindowTheme).then(function(cssCode) {
            if (load !== windowLoads) {
                return windowShown;
            }
            $('#window-theme-css').text(cssCode);
            // For what a theme's sheet does not say (css/editor.css)
            $("html").attr("data-window-theme", config.getWindowTheme(name) ? name : defaultWindowTheme);
        });
        return windowShown;
    }

    function reloadWindowTheme() {
        setWindowTheme(askedWindowTheme).then(refreshScrollBars);
    }

    function refreshScrollBars() {
        // hack to force scrollbars to refresh
        // found here: http://stackoverflow.com/a/15603340
        $('.ace_scrollbar-v').css('overflow-y', 'hidden').height();
        $('.ace_scrollbar-v').css('overflow-y', 'scroll');
        $('.ace_scrollbar-h').css('overflow-x', 'hidden').height();
        $('.ace_scrollbar-h').css('overflow-x', 'scroll');
    }

    function clearWatchers(watchers) {
        watchers.forEach(function(watcher) {
            configfs.unwatchFile(watcher.path, watcher.callback);
        });
        // Empty the caller's array, not the local variable
        watchers.length = 0;
    }

    function watchFile(watchers, path, callback) {
        configfs.watchFile(path, callback);
        watchers.push({
            path: path,
            callback: callback
        });
    }

    configfs.watchFile("/user.css", reloadUserCss);
    
    function reloadUserCss() {
        loadUserCss().then(function() {
            refreshScrollBars();
        });
    }

    function loadUserCss() {
        var load = ++userCssLoads;
        return configfs.readFile("/user.css").then(function(cssCode) {
            if (load === userCssLoads) {
                $("#user-css").text(cssCode);
            }
        }, function(err) {
            console.error("Error loading user css", err);
        });
    }

    command.define("Configuration:Preferences:Pick Editor Theme", {
        exec: function(edit, session) {
            return command.exec("Command:Enter Command", edit, session, "Configuration:Editor Theme:");
        },
        readOnly: true
    });
    
    command.define("Configuration:Preferences:Pick Window Theme", {
        exec: function(edit, session) {
            return command.exec("Command:Enter Command", edit, session, "Configuration:Window Theme:");
        },
        readOnly: true
    });

    register(null, {
        theme: api
    });
}
