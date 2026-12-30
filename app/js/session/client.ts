/**
 * The entrance to the session library: pair, list, open, forget.
 */
import { sameKey } from "./crypto.ts";
import { environment, type Environment } from "./environment.ts";
import { SessionError } from "./errors.ts";
import { readPairingLink, startPairing, type Pairing, type PairingOptions, type SessionTicket } from "./pairing.ts";
import { relayOrigin } from "./relay.ts";
import { Session, type SessionOptions } from "./session.ts";
import type { SessionStorage } from "./storage.ts";

export interface SessionClientOptions {
    /** Origins of the relays that may be contacted, such as `https://relay.example` */
    relays: readonly string[];
    storage: SessionStorage;
    env?: Partial<Environment>;
}

/** What may be shown of a session. The key is not in it. */
export interface SessionSummary {
    id: string;
    relay: string;
    /** From the other side: text only */
    name: string;
    /** From the other side: text only */
    device: string;
    /** When it was paired, in ms */
    added: number;
    /** Only in memory: gone when the program ends */
    ephemeral: boolean;
}

export class SessionClient {
    private readonly env: Environment;
    private readonly storage: SessionStorage;
    private readonly relays: readonly string[];
    /** Private notes: never stored */
    private readonly ephemeral = new Map<string, SessionTicket & { added: number }>();
    private readonly opened = new Map<string, Promise<Session>>();
    /** Sessions that ended, but may still be storing or deleting */
    private readonly closing = new Map<string, Promise<unknown>>();

    constructor({ relays, storage, env }: SessionClientOptions) {
        this.env = environment(env);
        this.storage = storage;
        this.relays = relays.map(relayOrigin);
    }

    /**
     * Starts pairing with a link that was pasted or scanned. A wrong link is an
     * error (`bad-link`, `unknown-relay`); everything later is an outcome. When it
     * is `approved`, the session is stored already, unless it is ephemeral.
     */
    async pair(link: string, options: Omit<PairingOptions, "keep" | "discard">): Promise<Pairing> {
        let isNew = false;
        return startPairing(this.env, await readPairingLink(this.env, link, this.relays), {
            ...options,
            keep: async (ticket) => isNew = await this.keep(ticket),
            discard: async ({ id }) => {
                if (isNew) {
                    await this.forget(id);
                }
            }
        });
    }

    async sessions(): Promise<SessionSummary[]> {
        const summary = ({ id, relay, name, device, added }: Omit<SessionSummary, "ephemeral">, ephemeral: boolean) =>
            ({ id, relay, name, device, added, ephemeral });
        return [
            ...(await this.storage.records()).map((record) => summary(record, false)),
            ...[...this.ephemeral.values()].map((ticket) => summary(ticket, true))
        ].sort((a, b) => b.added - a.added);
    }

    /** Opens a session, or returns it if it is open already. The options count only the first time. */
    open(id: string, options?: SessionOptions): Promise<Session> {
        let session = this.opened.get(id);
        if (!session) {
            session = this.start(id, options);
            this.opened.set(id, session);
            const over = () => {
                if (this.opened.get(id) === session) {
                    this.opened.delete(id);
                }
            };
            session.then((open) => {
                // At once, so that nobody gets a session that has ended
                open.on("ended", (reason) => {
                    over();
                    this.closing.set(id, open.closed);
                    if (reason !== "left") {
                        this.ephemeral.delete(id);
                    }
                });
            }, over);
        }
        return session;
    }

    /** Deletes the record, with the key, and the offline copy, whether the session is open or not. */
    async forget(id: string): Promise<void> {
        const open = await this.opened.get(id)?.catch(() => null);
        await open?.forget();
        this.ephemeral.delete(id);
        // Again if it was open: here a failure is an error of the caller's
        await this.storage.remove(id);
    }

    private async start(id: string, options?: SessionOptions): Promise<Session> {
        await this.closing.get(id);
        const ephemeral = this.ephemeral.get(id);
        const source = ephemeral ?? await this.storage.record(id);
        if (!source) {
            throw new SessionError("bad-record", "There is no such session on this device");
        }
        if (!this.relays.includes(source.relay)) {
            throw new SessionError("unknown-relay", "The session is on a server that is no longer known here");
        }
        return Session.open(this.env, source, ephemeral ? null : this.storage, options);
    }

    /** Returns whether the session was not there before. */
    private async keep(ticket: SessionTicket): Promise<boolean> {
        const { id, relay, key, name, device, ephemeral } = ticket;
        const old = this.ephemeral.get(id) ?? await this.storage.record(id);
        // The id is chosen by the other side, which must not be able to replace
        // the key of a session with somebody else
        if (old && (old.relay !== relay || this.ephemeral.has(id) !== ephemeral || !await sameKey(this.env.crypto, old.key, key))) {
            throw new SessionError("bad-record", "Another session has the same id");
        }
        const added = this.env.now();
        if (ephemeral) {
            this.ephemeral.set(id, { ...ticket, added });
        } else {
            await this.storage.keep({ id, relay, key, name, device, added });
        }
        return !old;
    }
}
