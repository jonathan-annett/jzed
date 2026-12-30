/**
 * A stand-in for the session relay, for tests only. It keeps the rules of
 * section 3 of the session protocol, in this process and
 * without any network port. Rooms last as long as the RelayStandIn.
 *
 * `relay.WebSocket` takes the place of the browser's WebSocket. Everything
 * arrives in microtasks, so that tests with fake timers work too.
 */
import { createHash } from "node:crypto";

export type Role = "desktop" | "phone";

export const REVOKED_CODE = 4001;
export const TOO_LARGE_CODE = 1009;
export const MAX_FRAME = 16 * 1024 * 1024;
/** Longer text messages are ignored (UTF-16 units) */
export const MAX_TEXT = 512;

const ROOM_PATH = /^\/ws\/([A-Za-z0-9_-]{22})$/;
const CONNECTING = 0, OPEN = 1, CLOSING = 2, CLOSED = 3;

interface Room {
    /** Oldest first */
    sockets: StandInSocket[];
    owner?: string;
    revoked: boolean;
}

export interface StandInOptions {
    maxFrame?: number;
    /**
     * After a revocation the development server closes the revoking connection
     * at once and the others about ten seconds after telling them. With this
     * option the others are told, and closed only by closeRevoked().
     */
    lateClose?: boolean;
    /** What arrives of a relayed frame: [] loses it, [frame, frame] repeats it */
    deliver?: (frame: Uint8Array<ArrayBuffer>, from: StandInSocket, to: StandInSocket) => Uint8Array<ArrayBuffer>[];
}

export class RelayStandIn {
    private rooms = new Map<string, Room>();
    readonly WebSocket: { new(address: string | URL): StandInSocket; readonly CONNECTING: 0; readonly OPEN: 1; readonly CLOSING: 2; readonly CLOSED: 3 };

    /** The options may be changed while the relay is in use */
    constructor(readonly options: StandInOptions = {}) {
        const relay = this;
        this.WebSocket = class extends StandInSocket {
            constructor(address: string | URL) {
                super(relay, address);
            }
        };
    }

    /** What the relay keeps of a room, and who is there */
    look(id: string): { owner?: string; revoked: boolean; roles: Role[] } {
        const room = this.rooms.get(id);
        return { ...(room?.owner ? { owner: room.owner } : {}), revoked: !!room?.revoked, roles: room?.sockets.map((socket) => socket.role) ?? [] };
    }

    /** Ends a connection as a lost network does */
    cut(socket: StandInSocket) {
        this.leave(socket);
        socket.finish(1006, "");
    }

    /** With lateClose: closes the connections that were told of a revocation */
    closeRevoked(id: string) {
        for (const socket of this.rooms.get(id)?.sockets.splice(0) ?? []) {
            socket.finish(REVOKED_CODE, "revoked");
        }
    }

    /** @internal */
    accept(socket: StandInSocket) {
        const url = new URL(socket.url);
        const id = ROOM_PATH.exec(url.pathname)?.[1];
        if (!id) {
            return socket.finish(1006, "");
        }
        let room = this.rooms.get(id);
        if (!room) {
            this.rooms.set(id, room = { sockets: [], revoked: false });
        }
        socket.role = url.searchParams.get("role") === "desktop" ? "desktop" : "phone";
        socket.opened();
        if (room.revoked) {
            socket.receive(JSON.stringify({ t: "revoked" }));
            return socket.finish(REVOKED_CODE, "revoked");
        }
        socket.receive(JSON.stringify({ t: "peers", peers: room.sockets.map((other) => other.role).reverse() }));
        this.tellOthers(room, socket, JSON.stringify({ t: "join", role: socket.role }));
        room.sockets.push(socket);
        socket.room = room;
    }

    /** @internal */
    take(socket: StandInSocket, data: string | Uint8Array<ArrayBuffer>) {
        const room = socket.room;
        if (!room || room.revoked || !room.sockets.includes(socket)) {
            return;
        }
        if (typeof data === "string") {
            if (data === "ping") {
                socket.receive("pong");
            } else {
                this.control(room, socket, data);
            }
        } else if (data.byteLength > (this.options.maxFrame ?? MAX_FRAME)) {
            this.leave(socket);
            socket.finish(TOO_LARGE_CODE, "Frame too large");
        } else {
            for (const other of room.sockets) {
                if (other !== socket) {
                    for (const frame of this.options.deliver?.(data.slice(), socket, other) ?? [data]) {
                        other.receive(frame.slice().buffer);
                    }
                }
            }
        }
    }

    /** @internal */
    leave(socket: StandInSocket) {
        const room = socket.room;
        if (room && room.sockets.includes(socket)) {
            room.sockets = room.sockets.filter((other) => other !== socket);
            if (!room.revoked) {
                this.tellOthers(room, socket, JSON.stringify({ t: "leave", role: socket.role }));
            }
        }
    }

    private control(room: Room, socket: StandInSocket, text: string) {
        if (text.length > MAX_TEXT) {
            return;
        }
        let message: { t?: unknown; h?: unknown; secret?: unknown } | null;
        try {
            message = JSON.parse(text);
        } catch {
            return;
        }
        if (message?.t === "claim" && socket.role === "desktop" && typeof message.h === "string" && /^[0-9a-f]{64}$/.test(message.h)) {
            room.owner ??= message.h;
        } else if (message?.t === "revoke" && typeof message.secret === "string") {
            if (room.owner && room.owner !== createHash("sha256").update(message.secret).digest("hex")) {
                return;
            }
            room.revoked = true;
            const stay: StandInSocket[] = [];
            for (const other of room.sockets) {
                other.receive(JSON.stringify({ t: "revoked" }));
                if (this.options.lateClose && other !== socket) {
                    stay.push(other);
                } else {
                    other.finish(REVOKED_CODE, "revoked");
                }
            }
            room.sockets = stay;
        }
    }

    private tellOthers(room: Room, socket: StandInSocket, text: string) {
        for (const other of room.sockets) {
            if (other !== socket) {
                other.receive(text);
            }
        }
    }
}

/** The part of the browser's WebSocket that a session client needs */
export class StandInSocket extends EventTarget {
    static readonly CONNECTING = CONNECTING;
    static readonly OPEN = OPEN;
    static readonly CLOSING = CLOSING;
    static readonly CLOSED = CLOSED;

    readonly url: string;
    binaryType: "blob" | "arraybuffer" = "blob";
    readyState: number = CONNECTING;
    onopen: ((event: Event) => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    onclose: ((event: CloseEvent) => void) | null = null;
    /** @internal */
    role: Role = "phone";
    /** @internal */
    room: Room | null = null;

    constructor(private readonly relay: RelayStandIn, address: string | URL) {
        super();
        this.url = String(address);
        queueMicrotask(() => {
            if (this.readyState === CONNECTING) {
                relay.accept(this);
            }
        });
    }

    send(data: string | ArrayBuffer | ArrayBufferView) {
        if (this.readyState === CONNECTING) {
            throw new DOMException("Still connecting", "InvalidStateError");
        }
        if (this.readyState !== OPEN) {
            return;
        }
        const copy = typeof data === "string" ? data
            : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice() as Uint8Array<ArrayBuffer>
            : new Uint8Array(data.slice(0));
        queueMicrotask(() => this.relay.take(this, copy));
    }

    close(code = 1005, reason = "") {
        if (code !== 1005 && code !== 1000 && !(code >= 3000 && code <= 4999)) {
            throw new DOMException("Not a code that a client may use", "InvalidAccessError");
        }
        if (this.readyState >= CLOSING) {
            return;
        }
        const connecting = this.readyState === CONNECTING;
        this.readyState = CLOSING;
        // After everything that was sent before
        queueMicrotask(() => {
            this.relay.leave(this);
            this.finish(connecting ? 1006 : code, reason);
        });
    }

    /** @internal */
    opened() {
        this.readyState = OPEN;
        this.emit("open", new Event("open"));
    }

    /** @internal Data from the relay, in order */
    receive(data: string | ArrayBuffer) {
        queueMicrotask(() => {
            if (this.readyState === OPEN) {
                this.emit("message", new MessageEvent("message", { data: typeof data === "string" || this.binaryType === "arraybuffer" ? data : new Blob([data]) }));
            }
        });
    }

    /** @internal The connection is over, after what was sent before */
    finish(code: number, reason: string) {
        queueMicrotask(() => {
            if (this.readyState === CLOSED) {
                return;
            }
            const opened = this.readyState !== CONNECTING;
            this.readyState = CLOSED;
            if (!opened) {
                this.emit("error", new Event("error"));
            }
            this.emit("close", Object.assign(new Event("close"), { code, reason, wasClean: code !== 1006 }));
        });
    }

    private emit(type: "open" | "message" | "error" | "close", event: Event) {
        (this[`on${type}`] as ((event: Event) => void) | null)?.call(this, event);
        this.dispatchEvent(event);
    }
}
