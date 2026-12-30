/**
 * Which files of the `ace-builds` package the editor's site has. Read by the
 * build and the dev server, which serve the files as `ace/`, and by the headers.
 */

/** Where the package is, from the root of the repository: the minified build that defines no globals but `ace`. */
export const ACE_PACKAGE = "node_modules/ace-builds";
export const ACE_BUILD = "src-min-noconflict";

/** ACE itself, what `editor.html` and the key binding preference load, and every mode. */
const NEEDED = /^(ace|ext-(language_tools|whitespace)|keybinding-vim|mode-\w+)\.js$/;

/**
 * ACE's syntax checkers: scripts of workers that run on the editor's origin,
 * where they are accepted because they are part of this site and
 * only read the document (the `check` handlers of extensions run on the sandbox
 * origin). `js/checker/ace_checks.ts` says which language each one is for.
 */
export const ACE_WORKERS = ["coffee", "css", "html", "javascript", "json", "lua", "php", "xml", "xquery", "yaml"] as const;

/**
 * Of this one the minified build is broken (`r.call is not a function` for
 * whatever it compiles, so that it never finds anything): the other one is used.
 */
const NOT_MINIFIED = "worker-coffee.js";

/** The script around ACE's JavaScript checker, from the root of the site. */
export const JAVASCRIPT_CHECKER = "checkers/javascript_worker.js";

/** Every script that a syntax-checking worker is started from, as paths on the site. */
export const CHECK_WORKER_FILES: readonly string[] =
    ["/" + JAVASCRIPT_CHECKER, ...ACE_WORKERS.map((name) => `/ace/worker-${name}.js`)];

/** The path in the package of the file served as `ace/<name>`, or null if there is none. */
export function aceFile(name: string): string | null {
    if (name === "LICENSE") {
        return name;
    }
    if (name === NOT_MINIFIED) {
        return `src-noconflict/${name}`;
    }
    return NEEDED.test(name) || CHECK_WORKER_FILES.includes(`/ace/${name}`) ? `${ACE_BUILD}/${name}` : null;
}
