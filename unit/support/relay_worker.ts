/** The real relay under `wrangler dev --local`, and a client for it. Nothing here leaves this computer. */
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { startWrangler } from "../../tests/wrangler_dev.ts";
import { logged, type RelayClient, type RelayWorld } from "./relay_cases.ts";

/** Node's WebSocket takes headers, which a page's does not */
const NodeWebSocket = WebSocket as unknown as new(address: string, options: { headers: Record<string, string> }) => WebSocket;

/** Starts a frame that only `settle` sends. The rest of it is a number */
const MARK = [0xfe, 0xed, 0xfa, 0xce];

class WorkerClient implements RelayClient {
    readonly log: unknown[] = [];
    /** The relay takes nothing from it any more, or it is gone */
    over = false;
    private marks = new Set<number>();
    private pongs = 0;
    private waiting: (() => void)[] = [];

    constructor(private readonly socket: WebSocket) {
        socket.binaryType = "arraybuffer";
        socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
            const mark = typeof data !== "string" && data.byteLength === 8 ? new DataView(data) : null;
            if (mark && MARK.every((byte, index) => mark.getUint8(index) === byte)) {
                this.marks.add(mark.getUint32(4));
            } else if (data === "pong" && this.pongs > 0) {
                this.pongs--;
            } else {
                this.log.push(logged(data));
                this.over ||= data === '{"t":"revoked"}';
            }
            this.wake();
        };
        socket.onclose = ({ code }) => {
            this.log.push(code);
            this.over = true;
            this.wake();
        };
    }

    send(data: string | Uint8Array<ArrayBuffer>) {
        this.socket.send(data);
    }

    close() {
        this.over = true;
        this.socket.close();
    }

    /** Everything sent before has arrived at the relay, and its answer to a ping here */
    async pong() {
        this.pongs++;
        this.socket.send("ping");
        await this.until(() => this.pongs === 0);
    }

    mark(number: number) {
        const frame = new DataView(new ArrayBuffer(8));
        MARK.forEach((byte, index) => frame.setUint8(index, byte));
        frame.setUint32(4, number);
        this.socket.send(frame);
    }

    marked(number: number) {
        return this.until(() => this.marks.has(number));
    }

    private async until(done: () => boolean) {
        let late = false;
        const timer = setTimeout(() => {
            late = true;
            this.wake();
        }, 10_000);
        while (!this.over && !done() && !late) {
            await new Promise<void>((resolve) => this.waiting.push(resolve));
        }
        clearTimeout(timer);
        if (late) {
            throw new Error("The relay did not answer a ping, or did not pass on a frame");
        }
    }

    private wake() {
        this.waiting.splice(0).forEach((resolve) => resolve());
    }
}

export class RelayWorker implements RelayWorld {
    private marks = 0;

    private constructor(private readonly port: number, readonly origin: string, readonly stop: () => void) {}

    /** `variables` are those of TestSettings in relay/rules.ts. `origin` is what `connect` sends */
    static async start(port: number, origin: string, variables: Record<string, string> = {}): Promise<RelayWorker> {
        const state = mkdtempSync(path.join(tmpdir(), "jzed-relay-"));
        const server = startWrangler("wrangler.relay.jsonc", null, port, true,
            ["--persist-to", state, ...Object.entries(variables).flatMap(([name, value]) => ["--var", `${name}:${value}`])]);
        const stop = () => {
            process.off("exit", stop);
            server.stop();
            rmSync(state, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        };
        process.on("exit", stop);
        // Its own word, not an answer on the port: another program could give that
        const end = Date.now() + 60_000;
        while (!server.output().includes(`Ready on http://127.0.0.1:${port}`)) {
            if (server.process.exitCode !== null || Date.now() > end) {
                stop();
                throw new Error(`wrangler dev did not start:\n${server.output()}`);
            }
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        return new RelayWorker(port, origin, stop);
    }

    async connect(pathAndQuery: string): Promise<RelayClient> {
        const socket = new NodeWebSocket(`ws://127.0.0.1:${this.port}${pathAndQuery}`, { headers: { Origin: this.origin } });
        const client = new WorkerClient(socket);
        await new Promise((resolve) => {
            socket.addEventListener("open", resolve);
            socket.addEventListener("close", resolve);
        });
        return client;
    }

    /**
     * A room takes messages one after the other, so a frame from each
     * connection to each other one shows that all before it is done. Twice,
     * because checking a secret lets the next message overtake.
     */
    async settle(clients: readonly RelayClient[]) {
        for (let round = 0; round < 2; round++) {
            const open = (clients as WorkerClient[]).filter((client) => !client.over);
            await Promise.all(open.map(async (client) => {
                const number = ++this.marks;
                client.mark(number);
                await client.pong();
                await Promise.all(open.map((other) => other === client ? null : other.marked(number)));
            }));
        }
    }

    /** The bare answer to a request: status and headers. A page cannot see these for a WebSocket */
    knock(pathAndQuery: string, headers: Record<string, string> = {}, upgrade = true): Promise<{ status: number; headers: NodeJS.Dict<string | string[]> }> {
        return new Promise((resolve, reject) => {
            const handshake = { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "AAAAAAAAAAAAAAAAAAAAAA==" };
            const asked = request({ host: "127.0.0.1", port: this.port, path: pathAndQuery, agent: false, headers: { ...(upgrade ? handshake : {}), ...headers } });
            asked.on("response", (answer) => {
                answer.resume();
                resolve({ status: answer.statusCode!, headers: answer.headers });
            });
            asked.on("upgrade", (answer, socket) => {
                socket.destroy();
                resolve({ status: answer.statusCode!, headers: answer.headers });
            });
            asked.on("error", reject);
            asked.end();
        });
    }
}
