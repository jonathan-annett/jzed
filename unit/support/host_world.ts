/** A jzed that holds a session over a folder, and devices that join it, for tests */
import { LocalFs } from "../../app/js/fs/local.ts";
import { hostFolder } from "../../app/js/fs/session_host_folder.ts";
import { MemoryHostStorage, SessionHost, type HeldSession, type HoldingOptions, type HostLocks } from "../../app/js/session/host.ts";
import { MemoryStorage, SessionClient, type Session, type SessionOptions } from "../../app/js/session/index.ts";
import type { FileSystemBackend } from "../../app/types/fs.ts";
import { FakeDirectory } from "../fake_fs.ts";
import { RelayStandIn, type StandInOptions, type StandInSocket } from "./relay_room.ts";
import { Clock, quiet, testEnvironment, until } from "./session_env.ts";

export const RELAY = "https://relay.example";
export const PROJECT = "local:folder";

/** Locks as the browser has them, over all hosts that share this */
export class FakeLocks implements HostLocks {
    private readonly held = new Map<string, () => void>();

    async take(name: string, lost: () => void) {
        if (this.held.has(name)) {
            return null;
        }
        this.held.set(name, lost);
        return () => {
            if (this.held.get(name) === lost) {
                this.held.delete(name);
            }
        };
    }

    get names() {
        return [...this.held.keys()];
    }

    steal(name: string) {
        const lost = this.held.get(name)!;
        this.held.delete(name);
        lost();
    }
}

export class HostWorld {
    readonly relay: RelayStandIn;
    readonly clock = new Clock();
    readonly storage = new MemoryHostStorage();
    readonly locks = new FakeLocks();
    /** All connections, with who made them */
    readonly sockets: { who: string; socket: StandInSocket }[] = [];
    held!: HeldSession;
    readonly log: [string, unknown][] = [];

    constructor(options: StandInOptions = {}, readonly root = new FakeDirectory()) {
        this.relay = new RelayStandIn(options);
    }

    environment(who: string) {
        const { relay, sockets } = this;
        return testEnvironment(relay, this.clock, {
            WebSocket: class extends relay.WebSocket {
                constructor(address: string) {
                    super(address);
                    sockets.push({ who, socket: this });
                }
            } as never
        });
    }

    /** A file system of its own each time, as another tab has it */
    localFs() {
        return new LocalFs(this.root as unknown as FileSystemDirectoryHandle, { state: { read: async () => undefined, write: async () => {} } });
    }

    host() {
        return new SessionHost({ relay: RELAY, storage: this.storage, locks: this.locks, env: this.environment("holder") });
    }

    async hold(files: Record<string, string> = {}, options: Partial<HoldingOptions> = {}, fs: FileSystemBackend = this.localFs(), project = PROJECT) {
        for (const [path, text] of Object.entries(files)) {
            await this.root.put(path, text);
        }
        const host = this.host();
        this.watch(await host.hold(project, { name: "my-project", device: "Linux · jzed", folder: hostFolder(project, fs), ...options }));
        await until(() => this.held.state === "syncing" || this.held.state === "synced", "the holder's connection");
        return Object.assign(this.held, { host });
    }

    /** Takes a session for the one that is held, and writes down what it tells */
    watch(held: HeldSession) {
        this.held = held;
        for (const name of ["notice", "ended"] as const) {
            held.on(name, (event) => void this.log.push([name, event]));
        }
        held.on("error", ({ code }) => void this.log.push(["error", code]));
        return held;
    }

    notices() {
        return this.log.flatMap(([name, event]) => name === "notice" ? [event as { kind: string; path?: string; copy?: string; reason?: string }] : []);
    }

    client(who: string, storage = new MemoryStorage()) {
        return new SessionClient({ relays: [RELAY], storage, env: this.environment(who) });
    }

    /** Pairs a device as people do it */
    async pair(who = "joiner", client = this.client(who)) {
        const invitation = await this.held.invite();
        const pairing = await client.pair(invitation.link, { device: who });
        await until(() => this.sockets.some((entry) => entry.who === who && entry.socket.readyState === 1));
        await quiet();
        const answer = await invitation.enter(pairing.code);
        const [here, there] = await Promise.all([invitation.result, pairing.result]);
        if (answer !== "right" || here.outcome !== "approved" || there.outcome !== "approved") {
            throw new Error(`Pairing ended with ${answer}, ${here.outcome}, ${there.outcome}`);
        }
        return { client, id: there.session.id };
    }

    /** A device that is in the session and has all that it has */
    async join(who = "joiner", options?: SessionOptions): Promise<Session & { client: SessionClient }> {
        const { client, id } = await this.pair(who);
        const session = await client.open(id, options);
        await until(() => session.state === "synced", who + " to be synced");
        await quiet();
        return Object.assign(session, { client });
    }

    /** Lets time pass until everything that was changed is on the disk, or known not to get there */
    async settle() {
        for (let i = 0; i < 100; i++) {
            await this.clock.pass(100);
            await quiet();
            if (i > 5 && (this.held.saved || this.held.unsaved().size)) {
                await this.clock.pass(100);
                return;
            }
        }
        throw new Error("Not settled");
    }

    /** What is on the disk, with a byte order mark if there is one, or null */
    disk(path: string): string | null {
        let node: any = this.root;
        for (const part of path.split("/")) {
            node = node?.entries?.get(part);
        }
        return node?.text ?? null;
    }

    /** All files on the disk */
    files(directory: any = this.root, prefix = ""): string[] {
        return [...directory.entries.values()].flatMap((node: any) => node.kind === "file" ? [prefix + node.name] : this.files(node, `${prefix}${node.name}/`)).sort();
    }

    latest(who: string) {
        return this.sockets.filter((entry) => entry.who === who).at(-1)!.socket;
    }

    cut(who: string) {
        this.relay.cut(this.latest(who));
    }
}

/** The document of a session, for what no honest client does */
export const docOf = (session: Session | HeldSession) => (session as unknown as { doc: import("yjs").Doc }).doc;
