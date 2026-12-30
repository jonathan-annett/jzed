import { DurableObject } from "cloudflare:workers";
import { MAX_CONNECTIONS, MAX_FRAME_BYTES, MAX_TEXT_UNITS, REVOKED_CODE, TOO_LARGE_CODE } from "./rules.ts";

type Role = "desktop" | "phone";

/**
 * One room, as in section 3 of the session protocol. Binary messages are
 * ciphertext to the relay: they go unchanged to the other connections and are
 * never stored. Stored are only the hash of the owner's secret and the mark
 * that the room was revoked.
 *
 * The object may be removed from memory while its connections stay open
 * (hibernation), so nothing is kept in fields.
 */
export class RelayRoom extends DurableObject {
    constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
        super(ctx, env);
        // Answered without waking the object
        ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    }

    override async fetch(request: Request): Promise<Response> {
        const role: Role = new URL(request.url).searchParams.get("role") === "desktop" ? "desktop" : "phone";
        const { 0: client, 1: server } = new WebSocketPair();
        // Before the count: "revoked" is final, "full" is not
        if (await this.ctx.storage.get<boolean>("revoked")) {
            server.accept();
            server.send(JSON.stringify({ t: "revoked" }));
            server.close(REVOKED_CODE, "revoked");
            return new Response(null, { status: 101, webSocket: client });
        }
        // No `await` from here on, so that two newcomers cannot both be the last
        const others = this.ctx.getWebSockets();
        if (others.length >= MAX_CONNECTIONS) {
            return new Response("Room is full", { status: 429 });
        }
        this.ctx.acceptWebSocket(server, [role]);
        server.send(JSON.stringify({ t: "peers", peers: others.map((other) => this.roleOf(other)) }));
        this.tellOthers(server, JSON.stringify({ t: "join", role }));
        return new Response(null, { status: 101, webSocket: client });
    }

    override async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
        // Messages can still arrive from a connection that the relay has closed
        if (socket.readyState !== WebSocket.OPEN) {
            return;
        }
        if (typeof message === "string") {
            await this.control(socket, message);
        } else if (message.byteLength > MAX_FRAME_BYTES) {
            socket.close(TOO_LARGE_CODE, "Frame too large");
        } else {
            this.tellOthers(socket, message);
        }
    }

    override async webSocketClose(socket: WebSocket, code: number): Promise<void> {
        this.left(socket);
        try {
            // 1005 and 1006 may not be sent
            socket.close(code === 1005 || code === 1006 ? 1000 : code, "closing");
        } catch {
            // Closed already
        }
    }

    override async webSocketError(socket: WebSocket): Promise<void> {
        this.left(socket);
    }

    private async control(socket: WebSocket, text: string): Promise<void> {
        if (text.length > MAX_TEXT_UNITS) {
            return;
        }
        let message: { t?: unknown; h?: unknown; secret?: unknown } | null;
        try {
            message = JSON.parse(text);
        } catch {
            return;
        }
        if (message?.t === "claim") {
            if (this.roleOf(socket) === "desktop" && typeof message.h === "string" && /^[0-9a-f]{64}$/.test(message.h) &&
                !(await this.ctx.storage.get("owner"))) {
                await this.ctx.storage.put("owner", message.h);
            }
        } else if (message?.t === "revoke" && typeof message.secret === "string") {
            const owner = await this.ctx.storage.get<string>("owner");
            // By the protocol, anybody may revoke a room that nobody claimed
            if (owner && owner !== await sha256Hex(message.secret)) {
                return;
            }
            await this.ctx.storage.put("revoked", true);
            for (const each of this.ctx.getWebSockets()) {
                try {
                    each.send(JSON.stringify({ t: "revoked" }));
                    each.close(REVOKED_CODE, "revoked");
                } catch {
                    // Closing already
                }
            }
        }
    }

    private left(socket: WebSocket) {
        this.tellOthers(socket, JSON.stringify({ t: "leave", role: this.roleOf(socket) }));
    }

    private roleOf(socket: WebSocket): Role {
        return this.ctx.getTags(socket).includes("desktop") ? "desktop" : "phone";
    }

    private tellOthers(socket: WebSocket, message: string | ArrayBuffer) {
        for (const other of this.ctx.getWebSockets()) {
            if (other !== socket) {
                try {
                    other.send(message);
                } catch {
                    // Closing: its own end is announced when it is over
                }
            }
        }
    }
}

async function sha256Hex(text: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
