/** Checks on URLs and script locations that come from configuration or extensions. */

/** The normalised form of an absolute http or https URL, otherwise null */
export function webUrl(url) {
    var parsed;
    try {
        parsed = new URL(String(url));
    } catch (e) {
        return null;
    }
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
}

/**
 * What the sandbox loader is given for a command's scriptUrl. A path
 * starting with "/" is a file in the configuration filesystem: the shipped
 * configuration, installed packages and the user's own files. An http(s) URL
 * is accepted only if the user has allowed remote scripts. Anything else
 * (relative paths, which RequireJS would fetch from the editor's own site,
 * other schemes, "//host/..." and module names) is refused.
 */
export function scriptLocation(scriptUrl, allowRemote) {
    if (typeof scriptUrl === "string" && scriptUrl.charAt(0) === "/") {
        var parts = [];
        scriptUrl.split("/").forEach(function(part) {
            if (part === "..") {
                parts.pop();
            } else if (part && part !== ".") {
                parts.push(part);
            }
        });
        return "configfs!/" + parts.join("/");
    }
    if (allowRemote && typeof scriptUrl === "string" && /^https?:\/\//i.test(scriptUrl) && webUrl(scriptUrl)) {
        return webUrl(scriptUrl);
    }
    throw new Error("Refused to load a script from " + JSON.stringify(scriptUrl) +
        ": only files in the configuration can be used" +
        (allowRemote ? "" : " (the allowRemoteScripts preference in user.json is off)"));
}
