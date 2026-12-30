/** Closing a room for good, over a connection of its own (the session protocol, section 3.4). */
import type { Environment, SocketLike } from "./environment.ts";
import { readRelayMessage, REVOKED_CODE, roomAddress } from "./relay.ts";

const REVOKE_WITHIN = 10_000;

/** True when the relay has said that the room is closed. A wrong secret gets no answer, so that is false after a while. */
export function revokeRoom(env: Environment, relay: string, room: string, owner: string): Promise<boolean> {
    return new Promise((resolve) => {
        let socket: SocketLike | null = null;
        const done = (revoked: boolean) => {
            env.clearTimeout(timer);
            if (socket) {
                socket.onopen = socket.onmessage = socket.onclose = null;
                socket.close();
            }
            resolve(revoked);
        };
        const timer = env.setTimeout(() => done(false), REVOKE_WITHIN);
        try {
            socket = new env.WebSocket(roomAddress(relay, room, "desktop"));
        } catch {
            done(false);
            return;
        }
        const connection = socket;
        connection.onopen = () => connection.send(JSON.stringify({ t: "revoke", secret: owner }));
        connection.onmessage = ({ data }: { data: unknown }) => {
            if (typeof data === "string" && readRelayMessage(data)?.t === "revoked") {
                done(true);
            }
        };
        connection.onclose = ({ code }: { code?: number }) => done(code === REVOKED_CODE);
        connection.onerror = () => {};
    });
}
