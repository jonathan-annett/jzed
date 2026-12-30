/**
 * On the page that the host itself gives for every address it has no file for.
 * That page is seen where nothing was ever served, and after a hard reload
 * (Shift and reload), which goes past the service worker. In the second case
 * loading the address again shows the project's file.
 */

/** When this page last loaded itself again, in the tab's storage. */
const KEY = "__jzed__:loaded-again";
/** Soon after that it does not try once more: the worker does not answer. */
const PAUSE = 5_000;

async function loadAgainOnce(): Promise<void> {
    const registration = await navigator.serviceWorker?.getRegistration("/");
    // Controlled: the worker did answer, with a page like this one of the project itself
    if (!registration?.active || navigator.serviceWorker.controller) {
        return;
    }
    if (Date.now() - Number(sessionStorage.getItem(KEY)) > PAUSE) {
        sessionStorage.setItem(KEY, String(Date.now()));
        location.reload();
    }
}

loadAgainOnce().catch(() => {
    // No storage or no workers: the page stays, and says what to do
});
