/**
 * Installing jZed as an app. Chrome and Edge say that a page can be installed
 * with the event `beforeinstallprompt`. This keeps that event, so that a button
 * of the editor can show the browser's own question later. Other browsers have
 * no such event: there, only the browser's menu can install, if anything can.
 *
 * boot.js imports this module before every other: the browser sends the event
 * once the page has loaded, and it is lost if nobody listens yet.
 *
 * Only events of the browser count (`isTrusted`): a script in the page cannot
 * make the editor offer an installation that is none. There is no way round
 * that for tests in here. They stand between the browser and this module
 * instead, before the page's first script runs (tests/install.spec.ts).
 *
 * Extension code runs on another origin and cannot get here. No service of the
 * editor hands this out, and it should stay that way.
 */
import { isInstalledWindow } from "./reserved_keys.ts";

/** What TypeScript does not know yet: it is not in every browser. */
interface BeforeInstallPromptEvent extends Event {
    prompt(): Promise<unknown>;
    readonly userChoice: Promise<{ readonly outcome: "accepted" | "dismissed" }>;
}

/** The browser's offer. It can be used once. */
let offer: BeforeInstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();

function set(newOffer: BeforeInstallPromptEvent | null, nowInstalled: boolean): void {
    offer = newOffer;
    installed = nowInstalled;
    for (const listener of [...listeners]) {
        listener();
    }
}

window.addEventListener("beforeinstallprompt", (event) => {
    if (event.isTrusted) {
        // No banner of the browser's own: the editor has a button
        event.preventDefault();
        set(event as BeforeInstallPromptEvent, false);
    }
});
window.addEventListener("appinstalled", (event) => {
    if (event.isTrusted) {
        set(null, true);
    }
});

/** Has the browser offered to install the editor, and was that not used yet? */
export function canInstall(): boolean {
    return offer !== null;
}

/** Was the editor installed while this page was open, from here or from the browser's menu? */
export function wasInstalled(): boolean {
    return installed;
}

/** Is this page in the window of the installed app? */
export function runsAsApp(): boolean {
    // The second is what Safari has on iPhones and iPads
    return isInstalledWindow() || (navigator as { standalone?: boolean }).standalone === true;
}

/** Calls `listener` when `canInstall` or `wasInstalled` may have changed. Returns what ends that. */
export function onInstallChange(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/**
 * Shows the browser's question. To be called right from a click or key press:
 * the browser refuses it otherwise. "unavailable": there was no offer, or the
 * browser did not show the question.
 */
export async function askToInstall(): Promise<"accepted" | "dismissed" | "unavailable"> {
    const event = offer;
    if (!event) {
        return "unavailable";
    }
    set(null, installed);
    try {
        await event.prompt();
        const { outcome } = await event.userChoice;
        if (outcome === "accepted") {
            set(null, true);
        }
        return outcome;
    } catch (error) {
        console.warn("The browser did not ask about installing:", error);
        return "unavailable";
    }
}
