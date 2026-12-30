/**
 * What the holder says it can do (the session protocol, section 10). It is a hint,
 * not a promise: the names stay in the document when the holder goes back to an
 * older version. So whatever is asked for because of one needs a time limit.
 */

const KNOWN = [
    /** A large first sync comes in several messages, so any number of files can be joined */
    "split-sync",
    /** Files that have grown past 1,000,000 bytes are still saved */
    "save-over-1mb",
    "file-list",
    "open-request",
    "disk-receipts",
    "disk-watch"
] as const;

export type Feature = typeof KNOWN[number];

/** More names than this are not looked at */
const MOST_NAMES = 64;

/** From two values that a stranger wrote. Names that this version does not use are left out */
export function readFeatures(protocol: unknown, features: unknown): ReadonlySet<Feature> {
    const found = new Set<Feature>();
    if (Number.isSafeInteger(protocol) && protocol as number >= 1 && Array.isArray(features)) {
        for (const name of features.slice(0, MOST_NAMES)) {
            // Compared as a whole, so length and characters need no check of their own
            if ((KNOWN as readonly unknown[]).includes(name)) {
                found.add(name);
            }
        }
    }
    return found;
}
