/**
 * Stands between the browser and a test server and counts what the server
 * sends: every request, also those of workers and frames, and bytes as they
 * cross the network (compressed), headers included.
 */
import { createServer, request, type Server } from "node:http";

/** One answered request. */
export interface Sent {
    readonly path: string;
    bytes: number;
}

/** A running proxy. */
export interface CountingProxy {
    /** Answered so far, in order; empty it to count anew. */
    readonly sent: Sent[];
    close(): Promise<void>;
}

/** Listens on `port` for "localhost" and "sandbox.localhost" and passes on to the server on `target`. */
export async function countingProxy(port: number, target: number): Promise<CountingProxy> {
    const sent: Sent[] = [];
    const server: Server = createServer((incoming, outgoing) => {
        // The Host header is passed on as it is: the server routes by host name
        // and puts the address into its policies
        const upstream = request(
            { host: "localhost", port: target, method: incoming.method, path: incoming.url, headers: incoming.headers },
            (response) => {
                const record = { path: incoming.url!, bytes: response.rawHeaders.join("\r\n").length };
                sent.push(record);
                outgoing.writeHead(response.statusCode!, response.rawHeaders);
                response.on("data", (data: Buffer) => (record.bytes += data.length));
                response.pipe(outgoing);
            });
        upstream.on("error", () => outgoing.destroy());
        incoming.pipe(upstream);
    });
    await new Promise<void>((resolve) => server.listen(port, "localhost", resolve));
    return {
        sent,
        close() {
            server.closeAllConnections();
            return new Promise((resolve) => server.close(() => resolve()));
        }
    };
}
