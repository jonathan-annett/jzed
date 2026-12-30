/** Inviting a device, ending a session, and who may hold one */
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { claimOf } from "../app/js/session/crypto.ts";
import { SessionHost } from "../app/js/session/host.ts";
import { invite, MAX_ATTEMPTS, type InvitationOptions } from "../app/js/session/host_pairing.ts";
import { webLocks } from "../app/js/session/host_lock.ts";
import { openSecrets } from "../app/js/session/host_storage.ts";
import { revokeRoom } from "../app/js/session/relay_revoke.ts";
import { hostFolder } from "../app/js/fs/session_host_folder.ts";
import { docOf, HostWorld, PROJECT, RELAY } from "./support/host_world.ts";
import { RelayStandIn } from "./support/relay_room.ts";
import { Clock, fromHex, quiet, testEnvironment, until, vectors } from "./support/session_env.ts";
import { Line, randomText } from "./support/session_holder.ts";

const partsOf = (link: string) => {
    const [, room, key] = /^https:\/\/relay\.example\/pair\/([\w-]{22})#([\w-]{43})$/.exec(link)!;
    return { room: room!, key: key! };
};
const wrongCode = (code: string) => code === "0000" ? "0001" : "0000";

async function invited(options?: InvitationOptions) {
    const world = new HostWorld();
    await world.hold({ "a.txt": "a" });
    const onDevice = vi.fn();
    const invitation = await world.held.invite({ onDevice, ...options });
    const client = world.client("joiner");
    const { room, key } = partsOf(invitation.link);
    return { world, invitation, client, onDevice, room, key };
}

/** A device that has used the link and shows its code */
async function asking(options?: InvitationOptions) {
    const setup = await invited(options);
    const pairing = await setup.client.pair(setup.invitation.link, { device: "Phone <b>\n" });
    await until(() => setup.onDevice.mock.calls.length > 0);
    return { ...setup, pairing };
}

/** A joiner made from the rules, which asks and then does only what the test says */
async function helloWith(relay: RelayStandIn, room: string, key: string, code: string, change: object = {}) {
    const line = new Line(relay, room, "phone", key);
    await quiet();
    const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey"]) as CryptoKeyPair;
    const pub = Buffer.from(await crypto.subtle.exportKey("raw", keys.publicKey)).toString("base64url");
    const commit = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`aceedit-pair:${code}:${pub}`))).toString("base64url");
    const hello = { t: "hello", pub, commit, device: "x" };
    await line.json({ ...hello, ...change });
    await quiet();
    return { line, hello };
}

const dead = async (world: HostWorld, link: string, room: string) => {
    await until(() => world.relay.look(room).revoked, "the pairing room to be revoked");
    const late = await world.client("late").pair(link, { device: "late" });
    expect((await late.result).outcome).toBe("revoked");
};

describe("an invitation", () => {
    it("lets in the device whose code is entered, once", async () => {
        const { world, invitation, pairing, client, onDevice, room } = await asking();
        expect(onDevice).toHaveBeenCalledWith("Phone <b>");
        expect(await invitation.enter("12")).toBe("malformed");
        expect(await invitation.enter(wrongCode(pairing.code))).toBe("wrong");
        expect(invitation.attemptsLeft).toBe(MAX_ATTEMPTS - 1);
        expect(await invitation.enter(pairing.code)).toBe("right");
        expect(await invitation.result).toEqual({ outcome: "approved", device: "Phone <b>", confirmed: true });
        const outcome = await pairing.result;
        expect(outcome).toMatchObject({ outcome: "approved", session: { name: "my-project", device: "Linux · jzed", ephemeral: false } });
        expect(await invitation.enter(pairing.code)).toBe("ignored");
        await dead(world, invitation.link, room);
        const session = await client.open((await client.sessions())[0]!.id);
        await until(() => session.state === "synced");
        await until(() => world.held.joined);
    });

    it("ends after five wrong codes, also when they come at once", async () => {
        const { world, invitation, pairing, room } = await asking();
        const wrong = wrongCode(pairing.code);
        const together = await Promise.all(Array.from({ length: 8 }, () => invitation.enter(wrong)));
        expect(together.filter((answer) => answer === "wrong")).toHaveLength(1);
        for (let i = 1; i < MAX_ATTEMPTS; i++) {
            expect(await invitation.enter(wrong)).toBe("wrong");
        }
        expect(await invitation.enter(pairing.code)).toBe("ignored");
        expect(await invitation.result).toEqual({ outcome: "too-many-attempts" });
        expect(await pairing.result).toMatchObject({ outcome: "rejected", reason: expect.stringContaining("Too many") });
        await dead(world, invitation.link, room);
    });

    it("ends for everybody when a second device uses the link", async () => {
        const { world, invitation, pairing, room } = await asking();
        const second = await world.client("second").pair(invitation.link, { device: "second" });
        expect(await invitation.result).toEqual({ outcome: "second-device" });
        expect([(await pairing.result).outcome, (await second.result).outcome]).toEqual(["second-device", "second-device"]);
        expect(await invitation.enter(pairing.code)).toBe("ignored");
        await dead(world, invitation.link, room);
    });

    it("also when the second one only listens", async () => {
        const { world, invitation, room, key } = await asking();
        new Line(world.relay, room, "phone", key);
        expect(await invitation.result).toEqual({ outcome: "second-device" });
    });

    it("and by its hello alone, if the relay says nothing of it", async () => {
        const { world, invitation, pairing, room, key } = await asking();
        const line = world.latest("joiner");
        const other = new Line(new RelayStandIn(), room, "phone", key);
        await quiet();
        // Another hello over the connection of the first
        const send = vi.spyOn(other.socket, "send").mockImplementation((data) => line.send(data));
        await other.json({ t: "hello", pub: "B" + "A".repeat(86), commit: "x", device: "y" });
        send.mockRestore();
        expect(await invitation.result).toEqual({ outcome: "second-device" });
        expect((await pairing.result).outcome).not.toBe("approved");
    });

    it("ends by itself, by the user, and with its connection", async () => {
        const late = await asking({ timeout: 60_000 });
        await late.world.clock.pass(60_000);
        expect(await late.invitation.result).toEqual({ outcome: "timed-out" });
        expect((await late.pairing.result).outcome).toBe("rejected");
        await dead(late.world, late.invitation.link, late.room);

        const cancelled = await asking();
        cancelled.invitation.cancel();
        expect(await cancelled.invitation.result).toEqual({ outcome: "cancelled" });
        expect((await cancelled.pairing.result).outcome).toBe("rejected");
        await dead(cancelled.world, cancelled.invitation.link, cancelled.room);

        const lost = await asking();
        lost.world.cut("holder");
        expect(await lost.invitation.result).toEqual({ outcome: "unreachable", wasConnected: true });
        // Another connection still closes the room
        await dead(lost.world, lost.invitation.link, lost.room);
    });

    it("says so when nobody has asked, when nobody confirms, and when the relay closed the room", async () => {
        const { invitation, world, room, key } = await invited();
        expect(await invitation.enter("1234")).toBe("nobody");
        await helloWith(world.relay, room, key, "1234", { device: 7 });
        expect(await invitation.enter("1234")).toBe("right");
        await world.clock.pass(10_000);
        expect(await invitation.result).toEqual({ outcome: "approved", device: "Unknown device", confirmed: false });

        const closed = await invited();
        const owner = (closed.invitation as unknown as { room: { owner: string } }).room.owner;
        expect(await revokeRoom(closed.world.environment("x"), RELAY, closed.room, owner)).toBe(true);
        expect(await closed.invitation.result).toEqual({ outcome: "revoked" });
    });

    it("a second device that comes while the approval is being made still stops it", async () => {
        const relay = new RelayStandIn();
        const env = testEnvironment(relay, new Clock());
        let give!: (record: string) => void;
        const invitation = await invite(env, RELAY, () => new Promise((resolve) => give = resolve));
        const { room, key } = partsOf(invitation.link);
        const { line } = await helloWith(relay, room, key, "1234");
        const answer = invitation.enter("1234");
        await until(() => give !== undefined);
        // The revocation is slow, so the connection is still there
        const take = relay.take.bind(relay);
        relay.take = (socket, data) => typeof data === "string" && data.includes("revoke") ? undefined : take(socket, data);
        new Line(relay, room, "phone", key);
        expect(await invitation.result).toEqual({ outcome: "second-device" });
        give("{}");
        await answer;
        await quiet();
        expect(line.frames).toHaveLength(1);
    });

    it("only the approved device can confirm, and a message of a size that no hello has is not read", async () => {
        const { invitation, world, room, key, onDevice } = await invited();
        const { line, hello } = await helloWith(world.relay, room, key, "1234", { more: "x".repeat(5_000) });
        expect(onDevice).not.toHaveBeenCalled();
        await line.json(hello);
        await until(() => onDevice.mock.calls.length > 0);
        await invitation.enter("1234");
        await line.json({ t: "ack", pub: "somebody" });
        await quiet();
        await world.clock.pass(10_000);
        expect(await invitation.result).toMatchObject({ outcome: "approved", confirmed: false });
    });

    it("a relay that never answers is given up", async () => {
        const world = new HostWorld();
        await world.hold();
        world.relay.accept = () => {};
        const invitation = world.held.invite();
        await quiet();
        await world.clock.pass(20_000);
        expect(await (await invitation).result).toEqual({ outcome: "unreachable", wasConnected: false });
    });

    it("a key that is no point of the curve, or a record that cannot be read, lets nobody in", async () => {
        const relay = new RelayStandIn();
        const env = testEnvironment(relay, new Clock());
        const invitation = await invite(env, RELAY, async () => { throw new Error("secret detail"); });
        const { room, key } = partsOf(invitation.link);
        const line = new Line(relay, room, "phone", key);
        await quiet();
        const pub = "B" + "A".repeat(86);
        const commit = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`aceedit-pair:1234:${pub}`))).toString("base64url");
        await line.json({ t: "hello", pub, commit, device: "x" });
        await quiet();
        await invitation.enter("1234");
        const outcome = await invitation.result;
        expect(outcome).toMatchObject({ outcome: "failed", error: { code: "bad-record" } });
        expect(JSON.stringify(outcome) + (outcome as unknown as { error: Error }).error.message).not.toContain("secret");
        await quiet();
        expect(line.frames).toHaveLength(1);
    });

    it("without a relay there is none, and a new one ends the one before", async () => {
        const { world, invitation } = await invited();
        const next = await world.held.invite();
        expect(await invitation.result).toEqual({ outcome: "cancelled" });
        expect(next.link).not.toBe(invitation.link);
        world.cut("holder");
        const outcome = await next.result;
        expect(outcome.outcome).toBe("unreachable");
        const session = world.sockets.find(({ who, socket }) => who === "holder" && socket.url.includes("/ws/"))!.socket;
        world.relay.cut(session);
        await quiet();
        await expect(world.held.invite()).rejects.toMatchObject({ code: "unreachable" });
    });

    it("aceedit's vectors: its hello is understood, and the code of its example is right", async () => {
        const { channel, codes, joiner } = vectors("pairing");
        const relay = new RelayStandIn();
        const env = testEnvironment(relay, new Clock());
        // The room and key of the example instead of random ones
        const bytes = [channel.room, channel.key].map((text: string) => new Uint8Array(Buffer.from(text, "base64url")));
        const crypto = { subtle: env.crypto.subtle, getRandomValues: <T extends Uint8Array | Uint32Array>(array: T): T => {
            const next = bytes.shift();
            next ? array.set(next) : globalThis.crypto.getRandomValues(array as Uint8Array<ArrayBuffer>);
            return array;
        } };
        const onDevice = vi.fn();
        const invitation = await invite({ ...env, WebSocket: env.WebSocket, crypto } as typeof env, RELAY, async () => "{}", { onDevice });
        expect(invitation.link).toBe(`${RELAY}/pair/${channel.room}#${channel.key}`);
        const phone = new Line(relay, channel.room, "phone", channel.key);
        await quiet();
        const [hello] = channel.messages;
        phone.socket.send(fromHex(hello.frame));
        await until(() => onDevice.mock.calls.length > 0);
        expect(onDevice).toHaveBeenCalledWith(hello.message.device);
        const { code } = codes.find(({ commit }: { commit: string }) => commit === hello.message.commit);
        expect(hello.message.pub).toBe(joiner.pub);
        expect(await invitation.enter(code)).toBe("right");
        phone.socket.send(fromHex(channel.messages.at(-1).frame));
        expect(await invitation.result).toMatchObject({ outcome: "approved", confirmed: true });
    });
});

describe("the end of a session", () => {
    it("revoke: the devices delete their copies, and nothing is left here but the files", async () => {
        const world = new HostWorld();
        const held = await world.hold({ "a.txt": "a" });
        const { id } = (await held.host.sessions())[0]!;
        await held.open("a.txt");
        const joiner = await world.join();
        joiner.files.write("a.txt", "last");
        await until(() => held.files.read("a.txt") === "last");
        await held.host.revoke(held);
        expect(await joiner.closed).toBe("revoked");
        expect(await joiner.client.sessions()).toEqual([]);
        expect(await held.closed).toBe("revoked");
        expect(world.disk("a.txt")).toBe("last");
        expect(await held.host.sessions()).toEqual([]);
        expect(await world.storage.load(id)).toEqual([]);
        expect((await world.storage.bases(id)).size).toBe(0);
        expect(world.locks.names).toEqual([]);
    });

    it("not without a word if a text is nowhere else, nor without the relay", async () => {
        const world = new HostWorld();
        const held = await world.hold({ "a.txt": "a" });
        await held.open("a.txt");
        (world.root.entries.get("a.txt") as { failWrite?: string }).failWrite = "NotReadableError";
        held.files.write("a.txt", "only here");
        await expect(held.host.revoke(held)).rejects.toMatchObject({ code: "unsaved" });
        const { id } = (await held.host.sessions())[0]!;
        expect(world.relay.look(id).revoked).toBe(false);
        (world.root.entries.get("a.txt") as { failWrite?: string | null }).failWrite = null;
        // The relay does not answer
        const { accept } = world.relay;
        world.relay.accept = (socket) => socket.finish(1006, "");
        await expect(held.host.revoke(held)).rejects.toMatchObject({ code: "unreachable" });
        world.relay.accept = accept;
        expect(held.state).not.toBe("ended");
        const joiner = await world.join();
        expect(joiner.files.read("a.txt")).toBe("only here");
        await held.host.revoke(held);
        expect(world.relay.look(id).revoked).toBe(true);
    });

    it("unpair: a new session with the same files, without history, and the old one is dead", async () => {
        const world = new HostWorld();
        const held = await world.hold({ "a.txt": "one\n" });
        await held.open("a.txt");
        const joiner = await world.join();
        joiner.files.write("a.txt", "a secret that goes\n");
        joiner.files.requestAllFiles();
        joiner.folder.requestList();
        await until(() => held.files.read("a.txt").includes("secret"));
        joiner.files.write("a.txt", "two\n");
        await until(() => held.files.read("a.txt") === "two\n");
        const waiting = await held.invite();
        const [old] = await held.host.sessions();
        const next = world.watch(await held.host.unpair(held));
        await until(() => next.state === "syncing");
        expect((await waiting.result).outcome).toBe("cancelled");
        expect(await joiner.closed).toBe("revoked");
        const [now, ...more] = await held.host.sessions();
        expect(more).toEqual([]);
        expect(now!.id).not.toBe(old!.id);
        expect(world.relay.look(old!.id).revoked).toBe(true);
        expect(next.files.read("a.txt")).toBe("two\n");
        expect(next.joined).toBe(false);
        expect(Object.keys(docOf(next).getMap("meta").toJSON()).sort()).toEqual(["device", "diskState", "features", "folder", "protocol"]);
        expect(world.locks.names).toHaveLength(1);
        // Not unread: writing goes on without a copy
        const again = await world.join("again");
        again.files.write("a.txt", "three\n");
        await until(() => next.files.read("a.txt") === "three\n");
        await world.settle();
        expect(world.disk("a.txt")).toBe("three\n");
        expect(world.files()).toEqual(["a.txt"]);
        const [first] = await world.storage.load(now!.id);
        expect(Buffer.from(first!).includes("secret")).toBe(false);
        await next.stop();
        expect(world.locks.names).toEqual([]);
    });

    it("from elsewhere: it stops, and keeps what could not be saved", async () => {
        const world = new HostWorld();
        const held = await world.hold({ "a.txt": "a" });
        await held.open("a.txt");
        await world.settle();
        (world.root.entries.get("a.txt") as { failWrite?: string }).failWrite = "NotReadableError";
        held.files.write("a.txt", "only here");
        const [record] = await world.storage.records();
        const { owner } = await openSecrets(crypto, record!);
        expect(await revokeRoom(world.environment("x"), RELAY, record!.id, owner)).toBe(true);
        expect(await held.closed).toBe("revoked-elsewhere");
        expect(world.disk("a.txt")).toBe("a");
        const doc = new Y.Doc();
        (await world.storage.load(record!.id)).forEach((update) => Y.applyUpdate(doc, update));
        expect(doc.getMap("files").toJSON()).toEqual({ "a.txt": "only here" });
        expect(await held.host.forget(record!.id)).toBe(true);
        expect(await held.host.sessions()).toEqual([]);
    });

    it("from elsewhere, with everything saved: the project can be held anew", async () => {
        const world = new HostWorld();
        const held = await world.hold({ "a.txt": "a" });
        const [record] = await world.storage.records();
        const { owner } = await openSecrets(crypto, record!);
        await revokeRoom(world.environment("x"), RELAY, record!.id, owner);
        expect(await held.closed).toBe("revoked-elsewhere");
        expect(await held.host.sessions()).toEqual([]);
        await world.hold();
        expect((await world.host().sessions())[0]!.id).not.toBe(record!.id);
    });

    it("a session that is not being held can be ended, too", async () => {
        const world = new HostWorld();
        const held = await world.hold({ "a.txt": "a" });
        const joiner = await world.join();
        const { id } = (await held.host.sessions())[0]!;
        await expect(held.host.forget(id)).rejects.toMatchObject({ code: "held-elsewhere" });
        await held.stop();
        expect(await held.host.forget(id)).toBe(true);
        expect(await joiner.closed).toBe("revoked");
        expect(await held.host.sessions()).toEqual([]);
    });
});

describe("one holder", () => {
    it("the second tab is refused, and may when the first has stopped", async () => {
        const world = new HostWorld();
        const first = await world.hold({ "a.txt": "a" });
        const options = { name: "x", device: "y", folder: hostFolder(PROJECT, world.localFs()) };
        await expect(world.host().hold(PROJECT, options)).rejects.toMatchObject({ code: "held-elsewhere" });
        await first.stop();
        const second = await world.host().hold(PROJECT, options);
        expect(await world.host().sessions()).toHaveLength(1);
        await second.stop();
    });

    it("a lost lock stops writing at once, and storing", async () => {
        const world = new HostWorld();
        const held = await world.hold({ "a.txt": "a" });
        await held.open("a.txt");
        const joiner = await world.join();
        await world.settle();
        const { id } = (await held.host.sessions())[0]!;
        const stored = (await world.storage.load(id)).length;
        joiner.files.write("a.txt", "too late");
        await until(() => held.files.read("a.txt") === "too late");
        const append = vi.spyOn(world.storage, "append");
        world.locks.steal(world.locks.names[0]!);
        held.files.write("a.txt", "not even stored");
        expect(await held.closed).toBe("lock-lost");
        expect(append).not.toHaveBeenCalled();
        append.mockRestore();
        await world.clock.pass(20_000);
        expect(world.disk("a.txt")).toBe("a");
        expect((await world.storage.load(id)).length).toBeLessThanOrEqual(stored + 1);
        // Whoever has the lock now goes on with it
        await world.hold();
        await until(() => world.held.files.has("a.txt") && world.held.files.read("a.txt") === "too late");
        await world.settle();
        expect(world.disk("a.txt")).toBe("too late");
    });

    it("the locks of the browser: refused, lost and given back", async () => {
        type Request = LockManager["request"];
        let rejectHeld!: (error: Error) => void;
        const manager = { request: ((_name: string, _options: LockOptions, work: (lock: unknown) => unknown) =>
            new Promise((resolve, reject) => {
                rejectHeld = reject;
                void Promise.resolve(work({})).then(resolve);
            })) as unknown as Request };
        const lost = vi.fn();
        const release = await webLocks(manager).take("x", lost);
        expect(release).toBeTypeOf("function");
        rejectHeld(new DOMException("Stolen", "AbortError"));
        await quiet();
        expect(lost).toHaveBeenCalledOnce();
        const refusing = { request: (async (_name: string, _options: LockOptions, work: (lock: null) => unknown) => work(null)) as unknown as Request };
        expect(await webLocks(refusing).take("x", lost)).toBeNull();
        const broken = { request: (async () => { throw new Error("no"); }) as unknown as Request };
        expect(await webLocks(broken).take("x", lost)).toBeNull();
        vi.stubGlobal("navigator", {});
        expect(await webLocks().take("x", lost)).toBeNull();
        vi.unstubAllGlobals();
        expect(lost).toHaveBeenCalledOnce();
    });

    it.each(["aceedit:one", "gh:a/b", "config:", "manual:", "http://x", "local", "local:", "local:a/b", "scratch:", "scratch:x", "LOCAL:x", "zip:0b0e1c5a-0000-4000-8000-000000000001", "browser:0b0e1c5a-0000-4000-8000-000000000001"])("a project of another kind cannot be held, whatever the folder says: %s", async (project) => {
        const world = new HostWorld();
        expect(() => hostFolder(project, world.localFs())).toThrow(expect.objectContaining({ code: "unsupported" }));
        const folder = hostFolder(PROJECT, world.localFs());
        await expect(world.host().hold(project, { name: "x", device: "y", folder })).rejects.toMatchObject({ code: "cannot-host" });
        expect([world.locks.names, world.sockets, await world.storage.records()]).toEqual([[], [], []]);
    });

    it("nor one that says it cannot be written, nor on a relay that is no longer used", async () => {
        const world = new HostWorld();
        const fs = Object.assign(world.localFs(), { refuses: { write: "no" } });
        expect(() => hostFolder(PROJECT, fs)).toThrow(expect.objectContaining({ code: "unsupported" }));
        await (await world.hold()).stop();
        const other = new SessionHost({ relay: "https://other.example", storage: world.storage, locks: world.locks, env: world.environment("other") });
        await expect(other.hold(PROJECT, { name: "x", device: "y", folder: hostFolder(PROJECT, world.localFs()) })).rejects.toMatchObject({ code: "unknown-relay" });
        expect(world.locks.names).toEqual([]);
        expect(world.sockets.filter(({ who }) => who === "other")).toEqual([]);
    });

    it("nor a joined session, whatever the folder says", async () => {
        const world = new HostWorld();
        const folder = hostFolder(PROJECT, world.localFs());
        await expect(world.host().hold("aceedit:one", { name: "x", device: "y", folder })).rejects.toMatchObject({ code: "cannot-host" });
    });
});

describe("secrets", () => {
    it("no key can be exported, and none is in what may be shown, sent openly or logged", async () => {
        const world = new HostWorld();
        const consoles = (["log", "warn", "error"] as const).map((name) => vi.spyOn(console, name).mockImplementation(() => {}));
        const held = await world.hold({ "a.txt": "a" });
        const [record] = await world.storage.records();
        const { key, owner } = await openSecrets(crypto, record!);
        for (const secret of [record!.key, record!.guard]) {
            await expect(crypto.subtle.exportKey("raw", secret)).rejects.toThrow();
        }
        expect(record!.claim).toBe(await claimOf(crypto, owner));
        expect(world.relay.look(record!.id).owner).toBe(record!.claim);
        const invitation = await held.invite();
        const shown = JSON.stringify([record, await held.host.sessions(), docOf(held).toJSON(), world.sockets.map(({ socket }) => socket.url)]);
        for (const secret of [key, owner, partsOf(invitation.link).key]) {
            expect(shown).not.toContain(secret);
        }
        await world.join();
        expect(consoles.flatMap((spy) => spy.mock.calls)).toEqual([]);
        vi.restoreAllMocks();
    });

    it("a damaged record is an error, not a session with another key", async () => {
        const world = new HostWorld();
        const held = await world.hold();
        await held.stop();
        const [record] = await world.storage.records();
        await expect(openSecrets(crypto, { ...record!, secrets: record!.secrets.slice(1) })).rejects.toMatchObject({ code: "bad-record" });
        expect(randomText(32)).toHaveLength(43);
    });
});
