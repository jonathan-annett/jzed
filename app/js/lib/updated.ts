/**
 * A release replaces the editor's script files, whose names then change. A page
 * that was loaded before cannot load the parts that it has not used yet. This
 * tells that failure from others.
 */

/**
 * The page is never loaded again by itself: there may be text in it that is not
 * saved, and only the user knows when it is a good moment.
 */
export const UPDATED = "jZed has been updated. Load the page again.";

/** What Chrome, Firefox and Safari say, in this order. The first two add the address */
const NOT_FETCHED = /^(?:Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed)\b/i;

/** Whether `error` is of an `import()` whose file could not be fetched */
export function isUpdated(error: unknown): boolean {
    if (!(error instanceof TypeError) || !NOT_FETCHED.test(error.message)) {
        return false;
    }
    // Without a network nothing can be fetched, and loading the page again would lose it
    return globalThis.navigator?.onLine !== false;
}
