import { afterEach, describe, expect, it, vi } from "vitest";
import * as c from "../app/js/session/crypto.ts";
import { readPairingLink, readTicket, startPairing, type PairingOptions, type SessionTicket } from "../app/js/session/pairing.ts";
import { label } from "../app/js/session/untrusted.ts";
import { RelayStandIn, type StandInOptions } from "./support/relay_room.ts";
import { Clock, fixedCrypto, fromHex, hex, quiet, testEnvironment, until, vectors } from "./support/session_env.ts";
import { goodPayload, Line, PairingHolder } from "./support/session_holder.ts";

const RELAYS = ["https://relay.example"];
const pairing = vectors("pairing");
const { crypto } = globalThis;

async function setup(options: Partial<PairingOptions> = {}, relayOptions?: StandInOptions) {
    const relay = new RelayStandIn(relayOptions);
    const clock = new Clock();
    const env = testEnvironment(relay, clock);
    const holder = new PairingHolder(relay);
    await quiet();
    const link = await readPairingLink(env, holder.link, RELAYS);
    const attempt = await startPairing(env, link, { device: "Linux · jzed", ...options });
    await until(() => holder.hellos.length > 0);
    return { relay, clock, env, holder, link, attempt };
}

describe("aceedit's vectors, through the library", () => {
    const jwkPair = async ({ privateJwk: { kty, crv, x, y, d } }: { privateJwk: JsonWebKey }) => {
        const curve = { name: "ECDH", namedCurve: "P-256" };
        return {
            privateKey: await crypto.subtle.importKey("jwk", { kty, crv, x, y, d } as JsonWebKey, curve, false, ["deriveKey"]),
            publicKey: await crypto.subtle.importKey("jwk", { kty, crv, x, y } as JsonWebKey, curve, true, [])
        } as CryptoKeyPair;
    };

    it("codes and commitments", async () => {
        for (const { random, code, commit } of pairing.codes) {
            expect(c.createCode(fixedCrypto([Uint32Array.of(random)]))).toBe(code);
            expect(await c.commitment(crypto, code, pairing.joiner.pub)).toBe(commit);
        }
    });

    it("sealed records, from both sides", async () => {
        const joiner = await c.createPairingKeys(fixedCrypto([], await jwkPair(pairing.joiner)));
        const holder = await c.createPairingKeys(fixedCrypto([], await jwkPair(pairing.holder)));
        expect([joiner.pub, holder.pub]).toEqual([pairing.joiner.pub, pairing.holder.pub]);
        const ours = (await c.agreeKey(crypto, joiner.privateKey, holder.pub))!;
        const theirs = (await c.agreeKey(crypto, holder.privateKey, joiner.pub))!;
        const env = testEnvironment(new RelayStandIn());
        for (const { payload, plaintext, nonce, box } of pairing.sealed) {
            expect(c.toBase64Url(await c.seal(fixedCrypto([fromHex(nonce)]), theirs, c.utf8(plaintext)))).toBe(box);
            const text = c.fromUtf8((await c.unseal(crypto, ours, c.fromBase64Url(box)!))!);
            expect(text).toBe(plaintext);
            const { key, ...ticket } = await readTicket(env, text, RELAYS[0]!);
            expect(ticket).toEqual({ id: payload.record.id, name: payload.record.name, device: payload.record.device, ephemeral: payload.ephemeral, relay: RELAYS[0] });
            expect(await c.sameKey(crypto, key, await c.importKey(crypto, payload.record.key))).toBe(true);
        }
    });

    it("a whole pairing: the same frames as aceedit's, and the session out of its approval", async () => {
        const { channel, joiner } = pairing;
        const [hello, approved, , ack] = channel.messages;
        const relay = new RelayStandIn();
        const nonce = (frame: string) => fromHex(frame.slice(0, 24));
        // The link first needs none, then the code, the nonce of hello, that of ack
        const env = testEnvironment(relay, new Clock(), {
            crypto: fixedCrypto([Uint32Array.of(4821), nonce(hello.frame), nonce(ack.frame)], await jwkPair(joiner))
        });
        const holder = new Line(relay, channel.room, "desktop", channel.key);
        await quiet();
        const link = await readPairingLink(env, `https://relay.example/pair/${channel.room}#${channel.key}`, RELAYS);
        const attempt = await startPairing(env, link, { device: hello.message.device });
        expect(attempt.code).toBe("4821");
        await until(() => holder.frames.length === 1);
        expect(hex(holder.frames[0]!)).toBe(hello.frame);
        holder.socket.send(fromHex(approved.frame));
        const outcome = await attempt.result;
        expect(outcome).toMatchObject({ outcome: "approved", session: { id: pairing.sealed[0].payload.record.id, name: "my-project", ephemeral: false } });
        await until(() => holder.frames.length === 2);
        expect(hex(holder.frames[1]!)).toBe(ack.frame);
    });

    it("a rejection", async () => {
        const { channel } = pairing;
        const relay = new RelayStandIn();
        const env = testEnvironment(relay);
        const holder = new Line(relay, channel.room, "desktop", channel.key);
        const link = await readPairingLink(env, `https://relay.example/pair/${channel.room}#${channel.key}`, RELAYS);
        const attempt = await startPairing(env, link, { device: "x" });
        await until(() => holder.frames.length === 1);
        holder.socket.send(fromHex(channel.messages[2].frame));
        expect(await attempt.result).toEqual({ outcome: "rejected", reason: channel.messages[2].message.reason });
    });
});

describe("links", () => {
    const env = testEnvironment(new RelayStandIn());

    it("are read as aceedit reads them", async () => {
        for (const { name, link, result, room, key } of vectors("links").links) {
            const read = readPairingLink(env, link, RELAYS);
            if (result === "accepted") {
                const found = await read;
                expect({ room: found.room, relay: found.relay }, name).toEqual({ room, relay: RELAYS[0] });
                expect(await c.sameKey(crypto, found.key, await c.importKey(crypto, key))).toBe(true);
                expect(found.key.extractable).toBe(false);
            } else {
                await expect(read, name).rejects.toMatchObject({ code: "bad-link" });
            }
        }
    });

    const room = "QEFCQ0RFRkdISUpLTE1OTw";
    const key = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
    it.each([
        ["another host", `https://evil.example/pair/${room}#${key}`, "unknown-relay"],
        ["another port", `https://relay.example:8443/pair/${room}#${key}`, "unknown-relay"],
        ["without encryption", `http://relay.example/pair/${room}#${key}`, "unknown-relay"],
        ["a host that looks alike", `https://relay.example.evil.test/pair/${room}#${key}`, "unknown-relay"],
        ["the known host as a user name", `https://relay.example@evil.test/pair/${room}#${key}`, "bad-link"],
        ["a script", `javascript:alert(1)//pair/${room}#${key}`, "bad-link"],
        ["not an address", `pair ${room} ${key}`, "bad-link"],
        ["nothing", "", "bad-link"]
    ])("are refused: %s", async (_name, link, code) => {
        const error = await readPairingLink(env, link, RELAYS).then(() => null, (reason) => reason);
        expect(error).toMatchObject({ code });
        // The key never gets into an error
        expect(`${error.message} ${error.stack} ${JSON.stringify(error)} ${error.cause}`).not.toContain(key.slice(4));
    });

    it("may have white space around them, and http only on this computer", async () => {
        expect((await readPairingLink(env, ` \n${RELAYS[0]}/pair/${room}#${key}\r\n`, RELAYS)).room).toBe(room);
        expect((await readPairingLink(env, `http://localhost:5173/pair/${room}#${key}`, ["http://localhost:5173"])).relay).toBe("http://localhost:5173");
        await expect(readPairingLink(env, `http://192.168.1.2/pair/${room}#${key}`, ["http://192.168.1.2"])).rejects.toMatchObject({ code: "unknown-relay" });
    });
});

describe("an attempt", () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((name) => vi.spyOn(console, name).mockImplementation(() => {}));
    afterEach(() => {
        for (const spy of spies) {
            expect(spy).not.toHaveBeenCalled();
        }
    });

    it("is approved: code bound to the hello, session kept before the ack, connection closed after it", async () => {
        const order: string[] = [];
        const { attempt, holder, clock, relay } = await setup({
            keep: async () => {
                await quiet();
                order.push(`kept with ${holder.acks.length} acks`);
            }
        });
        expect(attempt.code).toMatch(/^\d{4}$/);
        expect(holder.codeFits(attempt.code)).toBe(true);
        expect(holder.codeFits(attempt.code === "0000" ? "0001" : "0000")).toBe(false);
        expect(holder.hellos[0]).toEqual({ t: "hello", pub: expect.any(String), commit: expect.any(String), device: "Linux · jzed" });
        const payload = goodPayload();
        await holder.approve(payload);
        const outcome = await attempt.result;
        expect(outcome).toMatchObject({ outcome: "approved", session: { id: payload.record.id, relay: RELAYS[0], ephemeral: false } });
        expect((outcome as { session: SessionTicket }).session.key.extractable).toBe(false);
        await until(() => holder.acks.length === 1);
        expect(holder.acks[0]!.pub).toBe(holder.hellos[0]!.pub);
        expect(order).toEqual(["kept with 0 acks"]);
        expect(relay.look(holder.room).roles).toEqual(["desktop", "phone"]);
        await clock.pass(300);
        expect(relay.look(holder.room).roles).toEqual(["desktop"]);
        expect(clock.waiting).toBe(0);
    });

    it("says hello again, the same, when the holder comes back", async () => {
        const { holder, relay, link } = await setup();
        relay.cut(holder.line.socket);
        const back = new Line(relay, link.room, "desktop", holder.key, (plain) => void holder.messages.push(JSON.parse(new TextDecoder().decode(plain))));
        await until(() => holder.hellos.length === 2);
        expect(holder.hellos[1]).toEqual(holder.hellos[0]);
        back.socket.close();
    });

    it("ends as rejected, with the holder's reason as plain text", async () => {
        const { attempt, holder } = await setup();
        await holder.line.json({ t: "rejected", reason: "No\u202e\n<b>way</b> " + "x".repeat(5000) });
        const outcome = await attempt.result as { outcome: string; reason: string };
        expect(outcome.outcome).toBe("rejected");
        expect(outcome.reason).toMatch(/^No <b>way<\/b> x+…$/);
        expect(outcome.reason.length).toBeLessThanOrEqual(300);
    });

    it("ends when a second device says hello, without waiting for the holder", async () => {
        const { attempt, holder, relay } = await setup();
        const second = new Line(relay, holder.room, "phone", holder.key);
        await quiet();
        await second.json({ t: "hello", pub: "B" + "A".repeat(86), commit: "x", device: "y" });
        expect(await attempt.result).toEqual({ outcome: "second-device" });
        // An approval that was under way comes too late
        await holder.approve(goodPayload());
        expect(holder.acks).toEqual([]);
    });

    it.each([["the text", true], ["the close", false]])("knows a revocation after a second visitor by %s", async (_name, lateClose) => {
        const { attempt, holder, relay } = await setup({}, { lateClose });
        new Line(relay, holder.room, "phone", holder.key);
        await quiet();
        holder.revoke();
        expect(await attempt.result).toEqual({ outcome: "second-device" });
    });

    it("ignores its own hello coming back", async () => {
        const { attempt, holder } = await setup();
        await holder.line.json(holder.hellos[0]);
        await holder.approve(goodPayload());
        expect(await attempt.result).toMatchObject({ outcome: "approved" });
    });

    it.each([true, false])("ends as revoked on the text or the close (late close: %s)", async (lateClose) => {
        const { attempt, holder } = await setup({}, { lateClose });
        holder.revoke();
        expect(await attempt.result).toEqual({ outcome: "revoked" });
    });

    it("finds a link that was used before", async () => {
        const relay = new RelayStandIn();
        const env = testEnvironment(relay);
        const holder = new PairingHolder(relay);
        await quiet();
        holder.revoke();
        await quiet();
        const attempt = await startPairing(env, await readPairingLink(env, holder.link, RELAYS), { device: "x" });
        expect(await attempt.result).toEqual({ outcome: "revoked" });
    });

    it("ends after its time, however long the holder has been gone", async () => {
        const { attempt, holder, clock, relay } = await setup({ timeout: 60_000 });
        let ended = false;
        void attempt.result.then(() => ended = true);
        holder.line.socket.close();
        await clock.pass(59_000);
        expect(ended).toBe(false);
        await clock.pass(1_000);
        expect(await attempt.result).toEqual({ outcome: "timed-out" });
        expect(relay.look(holder.room).roles).toEqual([]);
        expect(clock.waiting).toBe(0);
    });

    it("can be cancelled, and then takes nothing", async () => {
        const kept: unknown[] = [];
        const { attempt, holder, relay, clock } = await setup({ keep: async (session) => void kept.push(session) });
        attempt.cancel();
        expect(await attempt.result).toEqual({ outcome: "cancelled" });
        await holder.approve(goodPayload());
        expect([kept, holder.acks, relay.look(holder.room).roles, clock.waiting]).toEqual([[], [], ["desktop"], 0]);
    });

    it("says when the relay cannot be reached, or is lost", async () => {
        const { attempt, relay, holder } = await setup({}, { deliver: (frame, from) => (sockets.push(from), [frame]) });
        relay.cut(sockets[0]!);
        expect(await attempt.result).toEqual({ outcome: "unreachable", wasConnected: true });
        const env = testEnvironment(relay, new Clock(), {
            WebSocket: class { constructor() { throw new Error("blocked"); } } as never
        });
        expect(await (await startPairing(env, await readPairingLink(env, holder.link, RELAYS), { device: "x" })).result)
            .toEqual({ outcome: "unreachable", wasConnected: false });
        const bad = testEnvironment({ WebSocket: class extends relay.WebSocket { constructor() { super("wss://relay.example/none"); } } } as unknown as RelayStandIn);
        expect(await (await startPairing(bad, await readPairingLink(bad, holder.link, RELAYS), { device: "x" })).result)
            .toEqual({ outcome: "unreachable", wasConnected: false });
    });
    const sockets: import("./support/relay_room.ts").StandInSocket[] = [];

    it("ignores what is damaged, meant for somebody else or unknown, and goes on waiting", async () => {
        const { attempt, holder } = await setup();
        const { line } = holder;
        line.socket.send(new Uint8Array(0));
        line.socket.send(new Uint8Array(100));
        await line.plain(Uint8Array.of(0xff, 0xfe));
        for (const message of [null, 5, "x", [], {}, { t: "later" }, { t: "ack", pub: "x" }, { t: "approved" }, { t: "hello" }, { t: "approved", to: holder.hellos[0]!.pub, pub: 1, box: 2 }]) {
            await line.json(message);
        }
        await holder.approve(goodPayload(), { to: "somebody else" });
        await holder.approve(goodPayload(), { box: "AAAA" });
        await holder.approve(goodPayload(), { pub: "B" + "A".repeat(86) });
        const payload = goodPayload();
        await holder.approve(payload, { extra: 1 });
        expect(await attempt.result).toMatchObject({ outcome: "approved", session: { id: payload.record.id } });
    });

    const good = goodPayload();
    it.each<[string, unknown]>([
        ["not JSON", "{"], ["null", null], ["a list", []], ["no record", { ephemeral: false }],
        ["id too short", goodPayload({ id: good.record.id.slice(1) })],
        ["id as a path", goodPayload({ id: "../../../../etc/passwd" })],
        ["id with a query", goodPayload({ id: good.record.id.slice(0, 13) + "?role=x&y" })],
        ["id not text", goodPayload({ id: [good.record.id] })],
        ["key too short", goodPayload({ key: "AAAA" })],
        ["key with padding", goodPayload({ key: "A".repeat(43) + "=" })],
        ["no key", goodPayload({ key: undefined })],
        ["name not text", goodPayload({ name: { toString: 1 } })],
        ["no device", goodPayload({ device: undefined })],
        ["ephemeral as text", goodPayload({}, "false")],
        ["ephemeral missing", { record: good.record }]
    ])("fails, without ack, when the sealed record is hostile: %s", async (_name, payload) => {
        const { attempt, holder } = await setup({ keep: () => Promise.reject(new Error("kept")) });
        await holder.approve(payload as object);
        expect(await attempt.result).toMatchObject({ outcome: "failed", error: { code: "bad-record" } });
        expect(holder.acks).toEqual([]);
    });

    it("cleans names instead of refusing them", async () => {
        const { attempt, holder } = await setup();
        await holder.approve({ ...goodPayload({ name: "a\u0000b\r\n\u202egpj.exe" + "🙂".repeat(500), device: "\t", owner: "x" }), more: 1 });
        const { session } = await attempt.result as { session: SessionTicket };
        expect(session.name).toMatch(/^a b gpj\.exe🙂+…$/u);
        expect([...session.name]).toHaveLength(100);
        expect(session.device).toBe("");
        expect(Object.keys(session).sort()).toEqual(["device", "ephemeral", "id", "key", "name", "relay"]);
        expect(label("\ud800x")).toBe("x");
    });

    it("fails, without ack, when the session cannot be kept", async () => {
        const { attempt, holder } = await setup({ keep: () => Promise.reject(new Error("full")) });
        await holder.approve(goodPayload());
        expect(await attempt.result).toMatchObject({ outcome: "failed", error: { code: "storage" } });
        expect(holder.acks).toEqual([]);
    });
});
