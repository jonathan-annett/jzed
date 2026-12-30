/**
 * Questions about what extension code wants to do, answered only by the user:
 * a button counts only for a real click, never has the focus, and works only
 * after it has been on screen for a moment. Everything is inserted as text.
 */
import { securityDialog } from "../lib/trust_ui.js";
import { isRestricted, type Principal } from "./principal.ts";

/** Permanent permissions: principal id, then origin. In localStorage, out of reach of the sandbox. */
const STORAGE_KEY = "zedNetworkAccess";

/** After this many refusals an extension is not asked about again until the page is loaded again. */
const MAX_REFUSALS = 3;

type Grants = Record<string, Record<string, true>>;

const refusals = new Map<string, number>();
const refusedOrigins = new Set<string>();
const open = new Map<string, Promise<boolean>>();
let queue: Promise<unknown> = Promise.resolve();

function readGrants(): Grants {
    try {
        const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
        return typeof stored === "object" && stored !== null && !Array.isArray(stored) ? stored as Grants : {};
    } catch {
        return {};
    }
}

function writeGrants(grants: Grants): void {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(grants));
}

function isGranted(id: string, origin: string): boolean {
    const grants = readGrants();
    return Object.hasOwn(grants, id) && Object.hasOwn(grants[id]!, origin) && grants[id]![origin] === true;
}

/** One question at a time. `key` joins equal questions into one. */
function ask(caller: Principal, key: string, title: string, lines: string[], confirm: string): Promise<boolean> {
    if ((refusals.get(caller.id) ?? 0) >= MAX_REFUSALS) {
        return Promise.resolve(false);
    }
    const pending = open.get(key);
    if (pending) {
        return pending;
    }
    const answer = queue.then(async () => {
        const yes = (refusals.get(caller.id) ?? 0) < MAX_REFUSALS &&
            await securityDialog({ id: "extension-question", title, lines, confirm, cancel: "Do not allow" });
        if (yes) {
            refusals.delete(caller.id);
        } else {
            refusals.set(caller.id, (refusals.get(caller.id) ?? 0) + 1);
        }
        return yes;
    }).finally(() => open.delete(key));
    open.set(key, answer);
    queue = answer.catch(() => false);
    return answer;
}

/** Whether `caller` may exchange data with `origin`. Asks once; "yes" is remembered. */
export async function mayConnect(caller: Principal, origin: string): Promise<boolean> {
    const key = JSON.stringify([caller.id, origin]);
    if (isGranted(caller.id, origin)) {
        return true;
    }
    if (refusedOrigins.has(key)) {
        return false;
    }
    const yes = await ask(caller, key, "Allow network access?", [
        `${caller.label} wants to connect to`, origin,
        "It could send the contents of your files there. If you allow it, it is not asked again. " +
        "The command Extensions:Network Access takes the permission back."
    ], "Allow");
    if (yes) {
        const grants = readGrants();
        grants[caller.id] = { ...grants[caller.id], [origin]: true };
        writeGrants(grants);
    } else {
        refusedOrigins.add(key);
    }
    return yes;
}

/** Whether `caller` may open this address in a new tab. The address can carry data, so it is always asked. */
export function mayOpen(caller: Principal, address: string): Promise<boolean> {
    return isRestricted(caller) ? ask(caller, JSON.stringify([caller.id, "open", address]), "Open this address?", [
        `${caller.label} wants to open`, address.length > 1000 ? address.slice(0, 1000) + "..." : address
    ], "Open") : Promise.resolve(true);
}

/** Shows the permissions that were given and offers to take them all back. */
export async function showGrants(): Promise<void> {
    const lines = Object.entries(readGrants()).flatMap(([id, origins]) =>
        Object.keys(origins).map((origin) => `${id}: ${origin}`));
    const remove = await securityDialog({
        id: "extension-question",
        title: "Network access of extensions",
        lines: lines.length ? lines : ["No extension may use the network without asking."],
        ...(lines.length ? { confirm: "Take all back" } : {}),
        cancel: "Close"
    });
    if (remove) {
        writeGrants({});
        refusals.clear();
        refusedOrigins.clear();
    }
}
