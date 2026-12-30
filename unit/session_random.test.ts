/** Random edits on two clients whose connections come and go end with the same text on both, and with the holder */
import { expect, it } from "vitest";
import { importKey } from "../app/js/session/crypto.ts";
import { MemoryStorage, SessionClient, type Session } from "../app/js/session/index.ts";
import { RelayStandIn, type StandInSocket } from "./support/relay_room.ts";
import { Clock, quiet, testEnvironment, until } from "./support/session_env.ts";
import { SessionHolder } from "./support/session_holder.ts";

const RELAY = "https://relay.example";
const ITERATIONS = 300;

/** Numbers that are the same on each run (mulberry32) */
function random(seed: number) {
    return (below: number) => {
        seed = seed + 0x6d2b79f5 | 0;
        let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) % below;
    };
}

const PIECES = ["a", "word ", "é", "🙂", "👨‍👩‍👧", "\u{1fa42}", "\n", "\n\n", "line\n", "{\n    x;\n}\n"];

/** Another text, a few random places changed; places are whole characters */
function change(text: string, dice: (below: number) => number, end: string): string {
    const characters = text.match(/\r\n|./gsu) ?? [];
    for (let i = 1 + dice(3); i > 0; i--) {
        const insert = Array.from({ length: dice(4) }, () => PIECES[dice(PIECES.length)]!.replaceAll("\n", end));
        characters.splice(dice(characters.length + 1), dice(3) ? dice(4) : 0, ...insert);
    }
    return characters.join("");
}

it.each([["LF", "\n", 1], ["CRLF", "\r\n", 2]])(`${ITERATIONS} rounds with %s`, async (_name, end, seed) => {
    const dice = random(seed);
    let faults = false;
    const relay = new RelayStandIn({ deliver: (frame) => faults && !dice(10) ? [] : faults && !dice(10) ? [frame, frame] : [frame] });
    const clock = new Clock();
    const holder = new SessionHolder(relay);
    const start = ["first", "second 🙂", "third", ""].join(end);
    holder.put("a.txt", start);
    const clients = await Promise.all(["one", "two"].map(async () => {
        let socket!: StandInSocket;
        const env = testEnvironment(relay, clock, {
            WebSocket: class extends relay.WebSocket {
                constructor(address: string) {
                    super(address);
                    socket = this;
                }
            } as never
        });
        const storage = new MemoryStorage();
        await storage.keep({ id: holder.id, relay: RELAY, key: await importKey(crypto, holder.key), name: "", device: "", added: 1 });
        const client = new SessionClient({ relays: [RELAY], storage, env });
        const state = { client, session: await client.open(holder.id), cut: () => relay.cut(socket) };
        await until(() => state.session.files.has("a.txt"), "the first sync");
        return state;
    }));
    const texts = () => [holder.text("a.txt")!, ...clients.map(({ session }) => session.files.read("a.txt"))];
    let offline = 0;
    let edits = 0;
    let reopened = 0;
    for (let round = 0; round < ITERATIONS; round++) {
        faults = true;
        for (let step = 1 + dice(6); step > 0; step--) {
            const state = clients[dice(2)]!;
            const { session } = state as { session: Session };
            switch (dice(6)) {
                case 0:
                    state.cut();
                    await quiet(1);
                    break;
                case 1:
                    await clock.pass(dice(3000));
                    break;
                case 2:
                    await quiet(1);
                    break;
                default: {
                    const wanted = change(session.files.read("a.txt"), dice, end);
                    expect(session.files.write("a.txt", wanted)).toBe(wanted);
                    edits++;
                    offline += session.state === "synced" ? 0 : 1;
                }
            }
        }
        if (!dice(20)) {
            // The page is closed and opened again, perhaps without a connection
            const state = clients[dice(2)]!;
            const before = state.session.files.read("a.txt");
            await state.session.leave();
            state.session = await state.client.open(holder.id);
            if (state.session.state !== "synced") {
                expect(state.session.files.read("a.txt")).toBe(before);
            }
            reopened++;
        }
        faults = false;
        for (let wait = 0; new Set(texts()).size > 1 && wait < 40; wait++) {
            await clock.pass(5_000);
            const [held, one, two] = texts();
            if (wait % 10 === 9 && one === two && held !== one) {
                // aceedit asks for what it missed only when somebody joins
                clients[0]!.cut();
            }
        }
        const [first, ...others] = texts();
        expect(others, `round ${round}`).toEqual([first, first]);
        expect(first).not.toContain("\ufffd");
        if (first!.length > 3000) {
            clients[0]!.session.files.write("a.txt", start);
        }
    }
    expect(Math.min(edits / ITERATIONS, offline / 50, reopened / 5), `${edits} edits, ${offline} offline, ${reopened} reopened`).toBeGreaterThan(1);
    if (end === "\r\n") {
        // Nobody inserted another kind of line break, and no pair was torn apart
        expect(texts()[0]!.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
    }
}, 120_000);
