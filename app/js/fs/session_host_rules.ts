/**
 * Which projects this browser may share. This is a security decision: folders on
 * this device only, and none that brings extensions of its own and is trusted,
 * since whoever is let in could then have a hand in code that the editor runs.
 *
 * Small, as it is loaded with the editor, which has to say why a menu entry is
 * off. It is ENFORCED in the engine, whatever an interface asks: in the entrance to
 * the holder's library and in what fits a folder to it, which also closes files.
 */

/** The preference without which nothing can be shared from here */
export const HOST_PREFERENCE = "hostSessions";

/** Also in the engine: nothing but these is ever held */
export const isShareable = (project: string) => /^local:[A-Za-z0-9-]+$/.test(project);

/** Why a project of this kind cannot be shared, or null */
export function shareRefusal(project: string): string | null {
    if (isShareable(project)) {
        return null;
    }
    if (project.startsWith("scratch:")) {
        return "The scratch project cannot be shared. Put the files into a folder on this device and share that.";
    }
    // See zip_address.ts
    if (/^(browser|zip):/.test(project)) {
        return "Browser projects cannot be shared, and neither can those from a zip. Choose \u201cConvert to Local Folder\u201d and share that folder.";
    }
    if (project.startsWith("aceedit:")) {
        return "This session was shared with you. Only the computer that has the folder can invite others.";
    }
    if (project.startsWith("config:")) {
        return "The configuration cannot be shared: it decides what the editor does.";
    }
    if (project.startsWith("manual:")) {
        return "The manual cannot be shared. Open a folder of your own.";
    }
    return "Only a folder on this device can be shared.";
}

export const EXTENSIONS_REFUSAL = "This folder is trusted, and its zedconfig.json brings commands or extensions of its own. " +
    "Such a folder cannot be shared. Run the command Project:Untrust first.";

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** Whether anything is there, of whatever kind */
const given = (value: unknown) => typeof value === "object" && value !== null ? Object.keys(value).length > 0 : value !== undefined && value !== null;

/** Whether a project's zedconfig.json makes the editor run something, if the project is trusted */
export function hasOwnExtensions(config: unknown): boolean {
    if (!isObject(config)) {
        return false;
    }
    return ["commands", "handlers", "imports", "packages"].some((section) => given(config[section])) ||
        isObject(config.modes) && Object.values(config.modes).some((mode) => isObject(mode) && (given(mode.commands) || given(mode.handlers)));
}

const MARK = "zedHeldSessions";

/** Whether this browser has shared a folder and keeps the session. Asks no database, so it can be asked while the editor starts */
export const heldSessionsKept = () => localStorage.getItem(MARK) !== null;

export function markHeldSessions(some: boolean): void {
    if (some) {
        localStorage.setItem(MARK, "1");
    } else {
        localStorage.removeItem(MARK);
    }
}
