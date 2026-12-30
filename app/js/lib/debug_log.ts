/**
 * The editor's routine messages (plugins loading, files being indexed, ...).
 * They are not logged, unless debugging is on: open the editor with `?debug`
 * (or `&debug`) in its address. It stays on for that tab, also in projects
 * opened from it, until an address with `debug=0`. Errors and warnings do not
 * go through here: they are always logged.
 */

const KEY = "jzed-debug";

function read(): boolean {
    try {
        const asked = new URLSearchParams(location.search).get("debug");
        if (asked !== null) {
            sessionStorage.setItem(KEY, asked === "0" ? "" : "1");
        }
        return !!sessionStorage.getItem(KEY);
    } catch {
        // Not in a page (unit tests), or storage is not allowed
        return false;
    }
}

/** Read when the page loads: the application rewrites its address later. */
export const debugging = read();

export function debug(...args: unknown[]): void {
    if (debugging) {
        console.log(...args);
    }
}
