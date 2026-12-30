/**
 * Maps a project URL to the filesystem plugin that serves it: a plugin name
 * from plugins.js, or an object with that name as packagePath plus options.
 *
 * Only projects the web platform can actually serve. Anything else is refused,
 * so that a crafted ?url= link cannot load a remote project (and the extension
 * code in its zedconfig.json).
 */
import options from "./lib/options.js";
import { folderId } from "./fs/local_folders.ts";
import { sessionProjectId } from "./fs/session_address.ts";
import { browserProjectId } from "./fs/zip_address.ts";

export default function(url) {
    if (folderId(url)) {
        return Promise.resolve({
            packagePath: "./fs/local",
            url: url,
            title: options.get("title")
        });
    }
    if (browserProjectId(url)) {
        return Promise.resolve({
            packagePath: "./fs/zip",
            url: url,
            title: options.get("title")
        });
    }
    // Whether the user has turned these on is asked there
    if (sessionProjectId(url)) {
        return Promise.resolve({
            packagePath: "./fs/session",
            url: url,
            title: options.get("title")
        });
    }
    if (url.indexOf("config:") === 0) {
        return Promise.resolve("./fs/config.web");
    } else if (url.indexOf("manual:") === 0) {
        return Promise.resolve({
            packagePath: "./fs/static",
            url: "manual",
            readOnlyFn: function() {
                return true;
            },
            optionalFiles: ["/.zedstate"]
        });
    } else if (url === "scratch:") {
        return Promise.resolve({
            packagePath: "./fs/browser",
            namespace: "scratch",
            title: "Scratch",
            url: "scratch:"
        });
    }
    return Promise.reject(new Error("Not supported in the browser yet: " + url));
}
