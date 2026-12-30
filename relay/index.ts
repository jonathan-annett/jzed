/**
 * jzed's session relay: the Worker `jzed-relay` (wrangler.relay.jsonc). It
 * serves nothing but WebSocket rooms, sets no cookies and logs nothing.
 * Everything that is refused here is refused before any room is touched.
 */
import { clientVersion, minVersion, originAllowed, REFUSED_VERSION_CODE, ROOM_PATH, type TestSettings } from "./rules.ts";
import type { RelayRoom } from "./room.ts";

export { RelayRoom } from "./room.ts";

export interface Env extends TestSettings {
    readonly ROOMS: DurableObjectNamespace<RelayRoom>;
}

export default {
    async fetch(request, env): Promise<Response> {
        const url = new URL(request.url);
        const id = ROOM_PATH.exec(url.pathname)?.[1];
        if (!id) {
            return new Response("Not found", { status: 404 });
        }
        if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
            return new Response("Expected a WebSocket", { status: 426 });
        }
        if (!originAllowed(request.headers.get("Origin"), env)) {
            return new Response("Not for this origin", { status: 403 });
        }
        const min = minVersion(env);
        if (clientVersion(url.searchParams) < min) {
            return refuseVersion(min);
        }
        return env.ROOMS.getByName(id).fetch(request);
    }
} satisfies ExportedHandler<Env>;

/** A page cannot see the HTTP status of a refused WebSocket, so this one is opened, told why, and closed. */
function refuseVersion(min: number): Response {
    const { 0: client, 1: server } = new WebSocketPair();
    server.accept();
    server.send(JSON.stringify({ t: "refused", reason: "version", min }));
    server.close(REFUSED_VERSION_CODE, "version");
    return new Response(null, { status: 101, webSocket: client });
}
