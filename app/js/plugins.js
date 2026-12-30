// Every plugin the editor can be assembled from, by the name boot.js,
// fs_picker.js and the filesystem layers use for it. Each module's default
// export is the plugin function, with its consumes and provides lists.
import eventbusPlugin from "./eventbus.js";
import uiPlugin from "./ui.js";
import commandPlugin from "./command.js";
import editorPlugin from "./editor.js";
import titleBarPlugin from "./title_bar.js";
import symbolPlugin from "./symbol.js";
import preferencesPlugin from "./preferences/plugin.ts";
import configPlugin from "./config.js";
import gotoPlugin from "./goto.js";
import treePlugin from "./tree.js";
import statePlugin from "./state.js";
import projectPlugin from "./project.js";
import keysPlugin from "./keys.js";
import completePlugin from "./complete.js";
import sessionManagerPlugin from "./session_manager.js";
import modesPlugin from "./modes.js";
import splitPlugin from "./split.js";
import filePlugin from "./file.js";
import previewPlugin from "./preview.js";
import dndPlugin from "./dnd.js";
import handlersPlugin from "./handlers.js";
import actionPlugin from "./action.js";
import themePlugin from "./theme.js";
import logPlugin from "./log.js";
import windowCommandsPlugin from "./window_commands.js";
import menuPlugin from "./menu.ts";
import dbPlugin from "./db.js";
import webserversPlugin from "./webservers.js";
import staticServerPlugin from "./static_server.ts";
import versionControlPlugin from "./version_control.js";
import sandboxesPlugin from "./sandboxes.ts";
import openUiPlugin from "./open_ui.js";
import backgroundPlugin from "./background.js";
import historyPlugin from "./history.js";
import localStorePlugin from "./local_store.js";
import sandboxPlugin from "./sandbox.ts";
import webserverPlugin from "./webserver.js";
import windowPlugin from "./window.js";
import windowsPlugin from "./windows.js";
import configfsPlugin from "./configfs.js";
import sessionProjectsPlugin from "./session_projects.ts";
import sharedSessionCommandsPlugin from "./shared_session_commands.ts";
import zipCommandsPlugin from "./zip_commands.ts";
import fsBrowserPlugin from "./fs/browser.js";
import fsConfigWebPlugin from "./fs/config.web.js";
import fsEmptyPlugin from "./fs/empty.js";
import fsGithubPlugin from "./fs/github.js";
import fsLocalPlugin from "./fs/local_plugin.ts";
import fsSessionPlugin from "./fs/session_plugin.ts";
import fsStaticPlugin from "./fs/static.js";
import fsTextareaPlugin from "./fs/textarea.js";
import fsUnionPlugin from "./fs/union.js";
import fsWebPlugin from "./fs/web.js";
import fsZipPlugin from "./fs/zip_plugin.ts";

export default {
    "eventbus": eventbusPlugin,
    "ui": uiPlugin,
    "command": commandPlugin,
    "editor": editorPlugin,
    "title_bar": titleBarPlugin,
    "symbol": symbolPlugin,
    "preferences/plugin": preferencesPlugin,
    "config": configPlugin,
    "goto": gotoPlugin,
    "tree": treePlugin,
    "state": statePlugin,
    "project": projectPlugin,
    "keys": keysPlugin,
    "complete": completePlugin,
    "session_manager": sessionManagerPlugin,
    "modes": modesPlugin,
    "split": splitPlugin,
    "file": filePlugin,
    "preview": previewPlugin,
    "dnd": dndPlugin,
    "handlers": handlersPlugin,
    "action": actionPlugin,
    "theme": themePlugin,
    "log": logPlugin,
    "window_commands": windowCommandsPlugin,
    "menu": menuPlugin,
    "db": dbPlugin,
    "webservers": webserversPlugin,
    "static_server": staticServerPlugin,
    "version_control": versionControlPlugin,
    "sandboxes": sandboxesPlugin,
    "open_ui": openUiPlugin,
    "background": backgroundPlugin,
    "history": historyPlugin,
    "local_store": localStorePlugin,
    "sandbox": sandboxPlugin,
    "webserver": webserverPlugin,
    "window": windowPlugin,
    "windows": windowsPlugin,
    "configfs": configfsPlugin,
    "session_projects": sessionProjectsPlugin,
    "shared_session_commands": sharedSessionCommandsPlugin,
    "zip_commands": zipCommandsPlugin,
    "fs/browser": fsBrowserPlugin,
    "fs/config.web": fsConfigWebPlugin,
    "fs/empty": fsEmptyPlugin,
    "fs/github": fsGithubPlugin,
    "fs/local": fsLocalPlugin,
    "fs/session": fsSessionPlugin,
    "fs/static": fsStaticPlugin,
    "fs/textarea": fsTextareaPlugin,
    "fs/union": fsUnionPlugin,
    "fs/web": fsWebPlugin,
    "fs/zip": fsZipPlugin
};
