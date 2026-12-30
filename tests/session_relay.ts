/**
 * Shared sessions in browser tests: the relay stand-in of the unit tests in this
 * process, in the place of the local relay address of `app/deployment.ts`. No
 * connection leaves the page: Playwright takes the page's WebSockets. (So the
 * content policy is not asked either; `shared_sessions.spec.ts` checks it apart.)
 */
import type { BrowserContext, Page } from "@playwright/test";
import { RelayStandIn, type StandInSocket } from "../unit/support/relay_room.ts";
import { FolderHolder, type FolderHolderOptions } from "../unit/support/folder_holder.ts";
import { goodPayload, PairingHolder, SessionHolder } from "../unit/support/session_holder.ts";
import { expect, openPicker, waitForProject } from "./fixtures";

export const LOCAL_RELAY = "http://localhost:8787";

export class TestRelay {
    readonly relay = new RelayStandIn();
    /** Without it, connections fail as without a network */
    online = true;
    connections = 0;
    private readonly sockets = new Set<StandInSocket>();

    /** Cuts the pages off, as a lost network does; the holder stays */
    lose() {
        this.online = false;
        this.sockets.forEach((socket) => this.relay.cut(socket));
    }

    /** The connection that was made last breaks, as when its page is gone. (Playwright does not tell of that) */
    loseLast() {
        this.relay.cut([...this.sockets].at(-1)!);
    }

    async serve(context: BrowserContext) {
        await context.routeWebSocket(/^wss?:\/\/(localhost:8787|([^/]+\.)?aceedit\.net)\//, (page) => {
            const url = new URL(page.url());
            this.connections++;
            if (!this.online || url.host !== new URL(LOCAL_RELAY).host) {
                void page.close({ code: 1001 });
                return;
            }
            const socket = new this.relay.WebSocket(url);
            this.sockets.add(socket);
            socket.binaryType = "arraybuffer";
            const waiting: (string | Uint8Array)[] = [];
            const pass = (data: string | Uint8Array) => socket.readyState === 0 ? void waiting.push(data) : socket.send(data);
            socket.onopen = () => waiting.splice(0).forEach((data) => socket.send(data));
            socket.onmessage = ({ data }) => page.send(typeof data === "string" ? data : Buffer.from(data as ArrayBuffer));
            socket.onclose = ({ code, reason }) => {
                this.sockets.delete(socket);
                void page.close({ code: code === 1005 || code === 1006 ? 1001 : code, reason });
            };
            page.onMessage(pass);
            page.onClose(() => socket.close());
        });
    }

    /** A device that shares these files */
    holder(files: Record<string, string>) {
        const holder = new SessionHolder(this.relay);
        for (const [path, text] of Object.entries(files)) {
            holder.put(path, text);
        }
        return holder;
    }

    /** One with the additions of aceedit's stages 6 and 7. Its folder has these files; those in `open` are shared */
    folder(folder: Record<string, string | number>, open: string[] = [], options: FolderHolderOptions = {}) {
        const holder = new FolderHolder(this.relay, folder, options);
        open.forEach((path) => holder.put(path, String(folder[path])));
        return holder;
    }
}

/** Turns the preference on, as its dialog would, and waits until it is stored */
export async function allowSessions(page: Page) {
    await openPicker(page);
    expect(await page.evaluate(() => window.zed!.getService("config").setPreference("joinSessions", true))).toBe(true);
}

/** Pairs through the service, with the holder's user typing the code. Returns the project's address and title */
export async function joinSession(page: Page, { relay }: TestRelay, holder: SessionHolder, names: { name?: string; device?: string } = {}) {
    const pairing = new PairingHolder(relay);
    const code = await page.evaluate(async (link) => {
        const joining = await window.zed!.getService("session_projects").pair(link);
        Object.assign(window, { joining });
        return joining.code as string;
    }, pairing.link.replace("https://relay.example", LOCAL_RELAY));
    await expect.poll(() => pairing.hellos.length).toBe(1);
    expect(pairing.codeFits(code)).toBe(true);
    await pairing.approve(goodPayload({ id: holder.id, key: holder.key, ...names }));
    const outcome = await page.evaluate(async () => (window as unknown as { joining: { result: Promise<any> } }).joining.result);
    expect(outcome).toMatchObject({ outcome: "approved", url: expect.stringMatching(/^aceedit:[0-9a-f-]{36}$/) });
    return { ...outcome as { url: string; title: string }, link: pairing.link, linkKey: pairing.key };
}

export async function openSession(page: Page, { url, title }: { url: string; title: string }) {
    await page.goto(`/editor.html?url=${encodeURIComponent(url)}&title=${encodeURIComponent(title)}`);
    await waitForProject(page);
}

/** A page with one session open, and its holder */
export async function shared(page: Page, files: Record<string, string>, names?: { name?: string; device?: string }) {
    const relay = new TestRelay();
    await relay.serve(page.context());
    const holder = relay.holder(files);
    await allowSessions(page);
    const project = await joinSession(page, relay, holder, names);
    await openSession(page, project);
    return { relay, holder, project };
}

/** The same with a holder that shares its folder's list, and more */
export async function sharedFolder(page: Page, folder: Record<string, string | number>, open: string[] = [], options: FolderHolderOptions = {}) {
    const relay = new TestRelay();
    await relay.serve(page.context());
    const holder = relay.folder(folder, open, options);
    await allowSessions(page);
    const project = await joinSession(page, relay, holder);
    await openSession(page, project);
    return { relay, holder, project };
}

/** Everything that the two databases and localStorage hold */
export function kept(page: Page) {
    return page.evaluate(async () => {
        const databases: Record<string, Record<string, unknown[]>> = {};
        let text = JSON.stringify(localStorage);
        const keys: { extractable: boolean; type: string; exported: boolean }[] = [];
        const listed = (await indexedDB.databases()).map(({ name }) => name!);
        const names: string[] = [];
        const walk = async (value: unknown): Promise<void> => {
            if (value instanceof CryptoKey) {
                const exported = await Promise.any(["raw", "jwk"].map((format) => crypto.subtle.exportKey(format as "raw", value))).then(() => true, () => false);
                keys.push({ extractable: value.extractable, type: value.type, exported });
            } else if (value instanceof Uint8Array) {
                // As text, and as the base64url of a key would look
                text += new TextDecoder().decode(value) + btoa(String.fromCharCode(...value)).replace(/\+/g, "-").replace(/\//g, "_");
            } else if (typeof value === "object" && value !== null) {
                for (const [key, member] of Object.entries(value)) {
                    text += key;
                    await walk(member);
                }
            } else {
                text += `\n${String(value)}`;
            }
        };
        for (const name of listed) {
            // A database that was deleted since it was listed must not be made anew by looking at
            // it: opening one that is not there creates it, empty (seen: one run in twelve)
            const database = await new Promise<IDBDatabase | null>((resolve, reject) => {
                const request = indexedDB.open(name);
                let absent = false;
                request.onupgradeneeded = () => {
                    absent = true;
                    request.transaction!.abort();
                };
                request.onsuccess = () => resolve(request.result);
                request.onerror = (event) => {
                    event.preventDefault();
                    absent ? resolve(null) : reject(request.error);
                };
            });
            if (!database) {
                continue;
            }
            names.push(name);
            for (const store of database.objectStoreNames) {
                const found = await new Promise<unknown[]>((resolve) => {
                    const request = database.transaction(store).objectStore(store).getAll();
                    request.onsuccess = () => resolve(request.result);
                });
                await walk(found);
                if (name.startsWith("jzed-session")) {
                    (databases[name] ??= {})[store] = found.map((entry) => entry instanceof Object ? Object.keys(entry).sort().join() : String(entry));
                }
            }
            database.close();
        }
        return { names, text, keys, databases, count: Object.fromEntries(Object.entries(databases).map(([name, stores]) =>
            [name, Object.fromEntries(Object.entries(stores).map(([store, entries]) => [store, entries.length]))])) };
    });
}
