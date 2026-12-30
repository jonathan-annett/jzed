/** Documents of the real ACE, bound to the files of a session over the relay stand-in. ACE needs no page for this part */
import { createRequire } from "node:module";
import type { Ace } from "ace-builds";
import { SessionFs, type SessionFsEnvironment, type SessionTrouble } from "../../app/js/fs/session_fs.ts";
import { importKey } from "../../app/js/session/crypto.ts";
import { MemoryStorage, SessionClient, textEdits, undoManager, wellFormed, type SessionOptions } from "../../app/js/session/index.ts";
import type { LiveHost, LiveText, RecoveryCopy } from "../../app/types/fs.ts";
import { RelayStandIn, type StandInSocket } from "./relay_room.ts";
import { Clock, quiet, testEnvironment, until } from "./session_env.ts";
import { SessionHolder } from "./session_holder.ts";

const RELAY = "https://relay.example";

type AceModules = {
    require(name: "ace/edit_session"): { EditSession: new (text: string) => Ace.EditSession };
    require(name: "ace/undomanager"): { UndoManager: new () => Ace.UndoManager };
};
Object.assign(globalThis, { window: globalThis });
createRequire(import.meta.url)("ace-builds/src-noconflict/ace.js");
const { ace } = globalThis as unknown as { ace: AceModules };

export function aceSession(text: string): Ace.EditSession {
    const session = new (ace.require("ace/edit_session").EditSession)(text);
    session.setUndoManager(new (ace.require("ace/undomanager").UndoManager)());
    return session;
}

export async function hold(files: Record<string, string>, relay = new RelayStandIn()) {
    const holder = new SessionHolder(relay);
    for (const [path, text] of Object.entries(files)) {
        holder.put(path, text);
    }
    await quiet();
    return holder;
}

export interface OpenDocument {
    ace: Ace.EditSession;
    live: LiveText;
    /** What the editor was told, in order */
    told: string[];
}

/** One user: a client, the project's filesystem, and the documents that are open */
export async function join(holder: SessionHolder, clock = new Clock(), environment: Partial<SessionFsEnvironment> = {}, options: SessionOptions = {}) {
    const { relay } = holder;
    let socket!: StandInSocket;
    let online = true;
    const env = testEnvironment(relay, clock, {
        WebSocket: class extends relay.WebSocket {
            constructor(address: string) {
                super(address);
                socket = this;
                if (!online) {
                    relay.cut(this);
                }
            }
        } as never
    });
    const storage = new MemoryStorage();
    await storage.keep({ id: holder.id, relay: RELAY, key: await importKey(crypto, holder.key), name: "", device: "", added: 1 });
    const client = new SessionClient({ relays: [RELAY], storage, env });
    const session = await client.open(holder.id, options);
    await until(() => session.state === "synced", "the first sync");
    await quiet();
    const troubles: SessionTrouble[] = [];
    const copies = new Map<string, Pick<RecoveryCopy, "text" | "base">>();
    const fs = new SessionFs(session, {
        state: { read: async () => undefined, write: async () => {} },
        tools: { textEdits, undoManager, wellFormed },
        recovery: {
            keep: (path, text, base) => void copies.set(path, { text, ...(base === undefined ? {} : { base }) }),
            drop: (path) => void copies.delete(path),
            list: async () => [],
            discard: async () => {}
        },
        report: (trouble) => troubles.push(trouble),
        notifyDelay: 0,
        ...environment
    });
    return {
        fs, session, client, clock, troubles, copies,
        cut: () => relay.cut(socket),
        network: (on: boolean) => void (online = on),
        /** Without a network until told otherwise */
        async offline() {
            online = false;
            relay.cut(socket);
            await until(() => session.state === "offline");
        },
        async back() {
            online = true;
            session.reconnectNow();
            await until(() => session.state === "synced");
            await quiet(20);
        },
        async open(path: string, view: LiveHost["view"] = () => null): Promise<OpenDocument> {
            const text = await fs.readFile(path);
            const document = aceSession(text);
            const told: string[] = [];
            const live = fs.openLive!(path, document, {
                view,
                received: () => void told.push("received"),
                stateChanged: () => void told.push(live.state),
                moved: (to) => void told.push(`moved ${to}`)
            });
            live.start(text);
            return { ace: document, live, told };
        }
    };
}
export type User = Awaited<ReturnType<typeof join>>;
