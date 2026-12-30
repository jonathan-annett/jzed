/**
 * Who else is here, under which name, and where their cursor is
 * (the session protocol, section 6.1). It is a hint for the screen: nothing of it is
 * stored, and nothing of the document depends on it.
 *
 * The bytes are those of `y-protocols/awareness`, but its code is not used: it
 * takes any number of states of any size for anybody, and remembers every sender
 * for ever. Here a message has the state of its sender only.
 *
 * What a message says about its sender proves nothing. Everybody in a session
 * has the same key, so everybody can send this in anybody's name.
 */
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";
import type { Environment, Timer } from "./environment.ts";
import type { ParticipantKind } from "./participants.ts";
import { label, pathProblem } from "./untrusted.ts";

/** After the last message with a state of a device it is taken for gone, as in `y-protocols` */
export const STATE_LASTS = 30_000;
/** Looked at every five seconds, so one message can get lost */
const REPEAT_EVERY = 10_000;
const SEND_EVERY = 250;
/** Changes of others are told together */
const TELL_EVERY = 100;
/** Bytes of the update in a message */
export const MAX_STATE_BYTES = 4096;
/** More are not shown, whoever they are */
export const MAX_PEERS = 32;
/** Senders that are remembered, also after they have gone, so that an old message does not bring them back */
const MAX_KNOWN = 2 * MAX_PEERS;
const MAX_CLOCK = 2 ** 32 - 1;
export const MAX_NAME = 40;
/** The colours themselves are the receiver's own */
export const COLORS = 8;
const KINDS: readonly unknown[] = ["person", "device", "agent"] satisfies ParticipantKind[];

/** What this side shows of itself. The places are positions in the shared text */
export interface OwnView {
    name: string;
    /** Path of the shared file that is open, if one is */
    file?: string | null;
    anchor?: number;
    /** Where the cursor is: one of the two ends of the selection */
    head?: number;
}

/** Another device, as it describes itself */
export interface Peer {
    /** The id under which Yjs records its edits */
    id: number;
    /** As in presence (`Participant.clientId`) */
    clientId: string;
    /** One line without control characters, or empty. A stranger's text */
    name: string;
    /** From 0 to `COLORS` - 1 */
    color: number;
    kind: ParticipantKind;
    /** Checked like every path, but there may be no such file */
    file: string | null;
    /** Another number when its file or cursor is another */
    moved: number;
}

interface Cursor {
    anchor: Y.RelativePosition;
    head: Y.RelativePosition;
}

interface Known {
    clientId: string;
    clock: number;
    at: number;
    /** Null: gone */
    peer: Peer | null;
    cursor: Cursor | null;
}

export interface AwarenessOptions {
    env: Environment;
    doc: Y.Doc;
    /** This side in presence */
    clientId: string;
    kind: ParticipantKind;
    /** The shared text of a path. Throws if there is none */
    text(path: string): Y.Text;
    /** Encrypts and sends */
    send(update: Uint8Array): void;
    /** Encrypts a last message, to be sent by `sendLast` at once, when there is no time to encrypt */
    prepareLast(update: Uint8Array): void;
    sendLast(): void;
    changed(): void;
}

/** A name fit to be shown: also without invisible characters, and with few accents on one letter */
export function displayName(value: unknown): string {
    return label(typeof value === "string" ? value.replace(/[\p{Cf}\p{Co}\p{Cn}]/gu, "").replace(/(\p{M}{2})\p{M}+/gu, "$1") : "", MAX_NAME);
}

export class Awareness {
    private readonly known = new Map<number, Known>();
    private describe: (() => OwnView) | null = null;
    private connected = false;
    private ended = false;
    private clock = 0;
    private sentAt = -Infinity;
    private sent = "";
    private repeat = false;
    private color: number;
    private moves = 0;
    private sending: Timer = null;
    private telling: Timer = null;

    constructor(private readonly options: AwarenessOptions) {
        this.color = options.doc.clientID % COLORS;
    }

    /** From now on the others are told what `describe` returns. It is asked when something is sent */
    show(describe: () => OwnView): void {
        this.describe = describe;
        this.changed();
    }

    /** What `describe` returns may be another */
    changed(): void {
        if (this.describe && this.connected && !this.ended && this.sending === null) {
            const { env } = this.options;
            this.sending = env.setTimeout(() => {
                this.sending = null;
                this.sendState();
            }, Math.max(0, this.sentAt + SEND_EVERY - env.now()));
        }
    }

    /** The page may be gone in a moment. If it is not, the next change says so */
    hide(): void {
        if (this.connected && this.clock && !this.ended) {
            this.clock++;
            this.sent = "";
            // A change that waits for its turn would take the goodbye back
            this.options.env.clearTimeout(this.sending);
            this.sending = null;
            this.options.sendLast();
        }
    }

    /** This side as the others see it, or null if they are told nothing */
    get own(): Pick<Peer, "name" | "color" | "kind" | "file"> | null {
        if (!this.describe) {
            return null;
        }
        const { name, file } = this.describe();
        return { name: displayName(name), color: this.color, kind: this.options.kind, file: file && !pathProblem(file) ? file : null };
    }

    get peers(): Peer[] {
        return [...this.known.values()].flatMap(({ peer }) => peer ?? []);
    }

    /** Where the cursor of a peer is now, in the text of the file that it names. Null if that cannot be told */
    cursorOf(id: number): { anchor: number; head: number } | null {
        const { peer, cursor } = this.known.get(id) ?? {};
        if (!peer?.file || !cursor) {
            return null;
        }
        let text: Y.Text;
        try {
            text = this.options.text(peer.file);
        } catch {
            return null;
        }
        const anchor = this.resolve(cursor.anchor, text);
        const head = this.resolve(cursor.head, text);
        return anchor === null || head === null ? null : { anchor, head };
    }

    private resolve(position: Y.RelativePosition, text: Y.Text): number | null {
        try {
            const found = Y.createAbsolutePositionFromRelativePosition(position, this.options.doc, false);
            return found?.type === text && found.index <= text.length ? found.index : null;
        } catch {
            return null;
        }
    }

    // ---- sending -------------------------------------------------------------------

    private state(): string {
        const { name, file, anchor, head } = this.describe!();
        const state: Record<string, unknown> = { name: displayName(name), color: this.color, kind: this.options.kind };
        if (typeof file === "string" && !pathProblem(file)) {
            state.file = file;
            if (anchor !== undefined && head !== undefined) {
                try {
                    const text = this.options.text(file);
                    // The ends of a selection do not take in what others type beside it
                    const place = (index: number, other: number) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, index, index > other ? -1 : 0));
                    state.cursor = { anchor: place(anchor, head), head: place(head, anchor) };
                } catch {
                    // Not in the session any more
                }
            }
        }
        return JSON.stringify(state);
    }

    private sendState() {
        if (!this.connected) {
            return;
        }
        this.avoidColors();
        const state = this.state();
        if (state !== this.sent || this.repeat) {
            this.repeat = false;
            this.sent = state;
            this.sentAt = this.options.env.now();
            this.options.send(encodeState(this.options.doc.clientID, ++this.clock, state));
            this.options.prepareLast(encodeState(this.options.doc.clientID, this.clock + 1, "null"));
        }
    }

    /** Of two with the same colour the one with the higher id takes another, if there is one */
    private avoidColors() {
        const others = this.peers;
        if (others.some(({ id, color }) => color === this.color && id < this.options.doc.clientID)) {
            const taken = new Set(others.map(({ color }) => color));
            const free = Array.from({ length: COLORS }, (_, i) => (this.color + i) % COLORS).find((color) => !taken.has(color));
            this.color = free ?? this.color;
        }
    }

    // ---- told by the provider ----------------------------------------------------------

    /** Somebody may not have heard of this side yet */
    greet(): void {
        this.connected = true;
        this.repeat = true;
        this.changed();
    }

    /** No connection, or nobody else on it */
    alone(connected: boolean): void {
        this.connected = connected;
        for (const known of this.known.values()) {
            this.gone(known);
        }
    }

    /** It has lost its connection, or closed without a word */
    left(clientId: string): void {
        for (const known of this.known.values()) {
            if (known.clientId === clientId) {
                this.gone(known);
            }
        }
    }

    tick(now: number): void {
        for (const known of this.known.values()) {
            if (now - known.at >= STATE_LASTS) {
                this.gone(known);
            }
        }
        if (now - this.sentAt >= REPEAT_EVERY) {
            this.repeat = true;
            this.changed();
        }
    }

    /** Leaves the session: says so, and then nothing more */
    end(): void {
        if (this.ended) {
            return;
        }
        if (this.connected && this.clock) {
            this.options.send(encodeState(this.options.doc.clientID, ++this.clock, "null"));
        }
        this.ended = true;
        this.known.clear();
        this.options.env.clearTimeout(this.sending);
        this.options.env.clearTimeout(this.telling);
    }

    private gone(known: Known) {
        if (known.peer) {
            known.peer = known.cursor = null;
            this.tell();
        }
    }

    private tell() {
        this.telling ??= this.options.env.setTimeout(() => {
            this.telling = null;
            this.options.changed();
        }, TELL_EVERY);
    }

    // ---- receiving ------------------------------------------------------------------------

    /**
     * Everything in it is a stranger's. Returns true if it says that its sender has
     * gone. Throws if it is damaged.
     */
    receive(clientId: string, update: Uint8Array): boolean {
        const { doc, env } = this.options;
        if (this.ended || update.length > MAX_STATE_BYTES || clientId === this.options.clientId) {
            return false;
        }
        const decoder = decoding.createDecoder(update);
        // One state: that of the sender
        if (decoding.readVarUint(decoder) !== 1) {
            return false;
        }
        const id = decoding.readVarUint(decoder);
        const clock = decoding.readVarUint(decoder);
        const known = this.known.get(id);
        if (id === doc.clientID || clock > MAX_CLOCK || clock <= (known?.clock ?? 0)) {
            return false;
        }
        // Nobody takes over the place of another by a slip. On purpose it can be done
        for (const [otherId, other] of this.known) {
            if (other.peer && (otherId === id) !== (other.clientId === clientId)) {
                return false;
            }
        }
        const state: unknown = JSON.parse(decoding.readVarString(decoder));
        if (typeof state !== "object" || Array.isArray(state)) {
            return false;
        }
        const at = env.now();
        if (state === null) {
            if (known?.peer) {
                known.clock = clock;
                this.gone(known);
                return true;
            }
            return false;
        }
        if (!known?.peer && this.peers.length >= MAX_PEERS) {
            return false;
        }
        const { peer, cursor } = readState(state as Record<string, unknown>, id, clientId);
        const before = known?.peer;
        const same = before?.file === peer.file && JSON.stringify(known?.cursor) === JSON.stringify(cursor);
        peer.moved = same ? before!.moved : ++this.moves;
        // Last in the order of the map, so that those who went first are forgotten first
        this.known.delete(id);
        this.known.set(id, { clientId, clock, at, peer, cursor });
        this.forgetOld();
        if (JSON.stringify(before) !== JSON.stringify(peer)) {
            this.tell();
            if (peer.color === this.color) {
                this.changed();
            }
        }
        return false;
    }

    private forgetOld() {
        for (const [id, { peer }] of this.known) {
            if (this.known.size <= MAX_KNOWN) {
                return;
            }
            if (!peer) {
                this.known.delete(id);
            }
        }
    }
}

/** As `encodeAwarenessUpdate` of `y-protocols` does for one client */
export function encodeState(id: number, clock: number, state: string): Uint8Array {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 1);
    encoding.writeVarUint(encoder, id);
    encoding.writeVarUint(encoder, clock);
    encoding.writeVarString(encoder, state);
    return encoding.toUint8Array(encoder);
}

function readState({ name, color, kind, file, cursor }: Record<string, unknown>, id: number, clientId: string): { peer: Peer; cursor: Cursor | null } {
    const path = pathProblem(file) ? null : file as string;
    return {
        peer: {
            id, clientId, name: displayName(name),
            color: Number.isInteger(color) && color as number >= 0 && color as number < COLORS ? color as number : 0,
            kind: KINDS.includes(kind) ? kind as ParticipantKind : "device",
            file: path, moved: 0
        },
        cursor: path === null ? null : readCursor(cursor)
    };
}

function readCursor(value: unknown): Cursor | null {
    const { anchor, head } = (value ?? {}) as Record<string, unknown>;
    const from = readPosition(anchor);
    const to = readPosition(head);
    return from && to && { anchor: from, head: to };
}

/** A position in a text that is an entry of a map. One with a name of its own (`tname`) would make Yjs create that */
function readPosition(value: unknown): Y.RelativePosition | null {
    const { type, item, tname, assoc } = (value ?? {}) as Record<string, unknown>;
    const [typeId, itemId] = [readId(type), readId(item)];
    if (tname !== undefined || type !== undefined && !typeId || item !== undefined && !itemId || !typeId && !itemId) {
        return null;
    }
    return new Y.RelativePosition(typeId, null, itemId, assoc === -1 ? -1 : 0);
}

function readId(value: unknown): Y.ID | null {
    const { client, clock } = (value ?? {}) as Record<string, unknown>;
    const fits = (number: unknown) => Number.isSafeInteger(number) && number as number >= 0;
    return fits(client) && fits(clock) ? Y.createID(client as number, clock as number) : null;
}
