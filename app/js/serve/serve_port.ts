/**
 * Connects a project server to the port of its server tab. The port belongs to
 * one project, so a message never says which project it means.
 */
import { parseTabMessage, type EditorMessage, type ServeReply } from "../../serve_protocol.ts";
import type { ProjectServer } from "./project_server.ts";

/** What the server tab shows, and who hears that its user pressed Stop. */
export interface ServeOptions {
    readonly project: string;
    readonly network: boolean;
    /** The switch for live reload: the server tab's user may move it. */
    readonly reload: { on: boolean };
    /** Also when that tab is closed or goes to another page. */
    onStop(why: "stop" | "closing"): void;
}

/**
 * Answers everything that comes from the port, until the returned function is
 * called or the user stops the server in its tab.
 */
export function serveOverPort(port: MessagePort, server: ProjectServer, options: ServeOptions): () => void {
    const send = (message: EditorMessage) => port.postMessage(message);
    port.onmessage = (event: MessageEvent) => {
        const message = parseTabMessage(event.data);
        switch (message?.type) {
            case "ping":
                return send({ type: "pong" });
            case "stop":
            case "closing":
                port.close();
                return options.onStop(message.type);
            case "reload":
                options.reload.on = message.on;
                return;
            case "get": {
                const reply = event.ports[0];
                if (!reply) {
                    return;
                }
                const answer = (message: ServeReply) => reply.postMessage(message);
                answer({ type: "accepted" });
                void server.answer(message.path).then((result) => {
                    answer(result);
                    reply.close();
                });
            }
        }
    };
    send({ type: "welcome", project: options.project, network: options.network, reload: options.reload.on });
    return () => {
        send({ type: "stopped" });
        port.close();
    };
}
