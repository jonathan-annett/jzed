/** What a device in a session cannot make the holder do. It has the key, so it can write anything into the document */
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { hostFolder } from "../app/js/fs/session_host_folder.ts";
import { HOST_FEATURES } from "../app/js/session/host_share.ts";
import { MAX_CREATED, MAX_PULLED, MAX_REQUESTED, MAX_SHARED } from "../app/js/session/host_files.ts";
import { FakeDirectory } from "./fake_fs.ts";
import { hashOf } from "./support/folder_holder.ts";
import { docOf, HostWorld, PROJECT } from "./support/host_world.ts";
import { quiet, until, untilClock } from "./support/session_env.ts";

/** A holder and a device whose document can be changed at will */
async function attacked(files: Record<string, string> = { "a.txt": "a" }, options = {}) {
    const world = new HostWorld();
    const held = await world.hold(files, options);
    const joiner = await world.join("attacker");
    const doc = docOf(joiner);
    const map = (name: string) => doc.getMap<unknown>(name);
    const put = (path: string, value: unknown = new Y.Text("theirs")) => doc.transact(() => map("files").set(path, value));
    return { world, held, joiner, doc, map, put };
}

const CLOSED = [
    ".git/hooks/pre-commit", ".GIT/config", "sub/.git/config", "GIT~1/config", ".g\u200dit/config", ".ssh/authorized_keys", ".aws/credentials", ".hg/hgrc", ".svn/x", ".docker/config.json",
    "node_modules/x/index.js", "Node_Modules/x", ".DS_Store", "__pycache__/x", ".venv/x", "zedconfig.json", "ZedConfig.json", ".zedstate", "x.crswap"
];
/**
 * Files that often hold passwords or keys. That guests do not get them is a security decision
 * (December 2026): a change of this list is a change of the policy, not an adjustment of the test
 */
const SECRET = [
    ".env", ".ENV", ".env.local", ".env.example", ".env~", ".env-old", ".envrc", "sub/.env", "prod.env", ".dev.vars", ".env.d/x.txt",
    "server.pem", "Server.PEM", "server.key", "server.key.bak", "server.key.bak2", "server.pem~", ".server.key.swp", "a.p12", "a.pfx", "a.ppk", "a.jks", "a.keystore", "a.kdbx",
    "id_rsa", "id_rsa.bak", "id_ed25519", "keys/id_work", ".netrc", "_netrc", ".npmrc", ".pypirc", ".pgpass", ".my.cnf", ".htpasswd", ".git-credentials", ".dockercfg",
    "credentials.json", "secrets.yml", "secrets.yaml", "secrets.toml", "prod.tfvars", "x.tfstate", "x.tfstate.backup"
];
/** Names near to those, which stay open */
const ORDINARY = [".environment", "env.txt", "environment.ts", "key.ts", "monkey", "pem.md", "keys.json5", "grid_a.css", "identity.txt", "npmrc.md", "secrets.md", "my.backup",
    "id_rsa.pub", "id_card.html"];
const INVALID = ["../out.txt", "a/../../out.txt", "/etc/passwd", "a//b", "a/", ".", "a\\b", "C:/x", "a\nb", "x".repeat(2000), "", "a/./b", "abc\u202etxt"];

describe("closed and invalid paths", () => {
    it.each([["closed", CLOSED], ["secret", SECRET], ["invalid", INVALID]])("%s ones written into the document are taken out and never reach the folder", async (_name, paths) => {
        const { world, held, joiner, put } = await attacked();
        const asked: string[] = [];
        const { getFileHandle, getDirectoryHandle } = world.root;
        vi.spyOn(world.root, "getFileHandle").mockImplementation(function(this: typeof world.root, name, options) { asked.push(name); return getFileHandle.call(world.root, name, options); });
        vi.spyOn(world.root, "getDirectoryHandle").mockImplementation((name, options) => { asked.push(name); return getDirectoryHandle.call(world.root, name, options); });
        paths.forEach((path) => put(path));
        await until(() => world.notices().length >= Math.min(20, paths.length));
        await world.settle();
        await until(() => docOf(joiner).getMap("files").size === 0);
        expect(docOf(held).getMap("files").size).toBe(0);
        expect(asked).toEqual([]);
        expect(world.files()).toEqual(["a.txt"]);
        expect(world.notices().every(({ kind }) => kind === "refused")).toBe(true);
    });

    it("names that only look like secret ones are open", async () => {
        const { world, joiner } = await attacked(Object.fromEntries(ORDINARY.map((path) => [path, "x"])));
        joiner.files.requestAllFiles();
        await until(() => joiner.files.files().length === ORDINARY.length);
        expect(world.notices()).toEqual([]);
    });

    it("a secret file is neither read nor written, whatever a guest does, and its text is in no message to them", async () => {
        const { world, held, joiner, put } = await attacked({ ".env": "TOKEN=1", "a.txt": "a" });
        await expect(held.open(".env")).rejects.toMatchObject({ code: "not-shared" });
        put(".env");
        put(".env.bak");
        await until(() => world.notices().length === 2);
        joiner.files.requestAllFiles();
        joiner.folder.requestList();
        await quiet();
        await world.clock.pass(3_000);
        await untilClock(world.clock, () => joiner.folder.list() !== null);
        await world.settle();
        expect(world.disk(".env")).toBe("TOKEN=1");
        expect(world.files()).toEqual([".env", "a.txt"]);
        expect(JSON.stringify(docOf(joiner).toJSON())).not.toMatch(/TOKEN|"\.env/);
        expect(world.notices()[0]!.reason).toContain("passwords or keys");
    });

    it("are not opened by request, not listed and not in all files", async () => {
        const CLOSED_HERE = [...CLOSED, ...SECRET];
        const { world, joiner, doc, map } = await attacked(Object.fromEntries([...CLOSED_HERE.filter((path) => !path.includes("\u200d")), "ok.txt"].map((path) => [path, "secret"])));
        const answers = async (values: unknown[]) => {
            const ids = values.map((_, i) => `request-number-${i}-${Math.random().toString(36).slice(2)}`);
            doc.transact(() => ids.forEach((id, i) => map("requests").set(id, values[i])));
            await until(() => ids.every((id) => map("answers").has(id)));
            return ids.map((id) => (map("answers").get(id) as { reason?: string }).reason ?? "ok");
        };
        for (let i = 0; i < CLOSED_HERE.length; i += 10) {
            const some = CLOSED_HERE.slice(i, i + 10);
            // The invisible character is not allowed in a path in the first place, or folds to a closed name
            expect((await answers(some.map((path) => ({ op: "open", path })))).every((reason) => reason === "skipped" || reason === "bad-path")).toBe(true);
        }
        expect(await answers(INVALID.map((path) => ({ op: "open", path })))).toEqual(INVALID.map(() => "bad-path"));
        expect(await answers([null, 5, "x", { op: "delete", path: "ok.txt" }, { op: "open" }, { op: "open", path: 5 }])).toEqual(Array(6).fill("bad-request"));
        expect(await answers([{ op: "open", path: "OK.txt" }, { op: "open", path: "ok.txt" }])).toEqual(["not-found", "ok"]);
        joiner.folder.requestList();
        joiner.files.requestAllFiles();
        await quiet();
        await world.clock.pass(3_000);
        await untilClock(world.clock, () => joiner.folder.list() !== null);
        expect(joiner.folder.list()!.files.map(({ path }) => path)).toEqual(["ok.txt"]);
        expect(joiner.files.files().map(({ path }) => path)).toEqual(["ok.txt"]);
    });

    it("entries of a stopped holder are looked at before anybody is told of them", async () => {
        const { world, held, put, joiner } = await attacked();
        await held.stop();
        put(".git/hooks/pre-commit");
        put("fine.txt");
        await quiet();
        await world.hold();
        await until(() => world.held.files.has("fine.txt"));
        await world.settle();
        await until(() => !docOf(joiner).getMap("files").has(".git/hooks/pre-commit"));
        expect(world.files()).toEqual(["a.txt", "fine.txt"]);
    });

    it("nor what is in the stored copy, even without a connection", async () => {
        const { world, held } = await attacked();
        await held.stop();
        const { id } = (await held.host.sessions())[0]!;
        const doc = new Y.Doc();
        (await world.storage.load(id)).forEach((update) => Y.applyUpdate(doc, update));
        doc.getMap("files").set(".git/config", new Y.Text("theirs"));
        doc.getMap("files").set("map", new Y.Map());
        await world.storage.append(id, Y.encodeStateAsUpdate(doc));
        world.relay.accept = (socket) => socket.finish(1006, "");
        const again = world.watch(await world.host().hold(PROJECT, { name: "x", device: "y", folder: hostFolder(PROJECT, world.localFs()) }));
        expect([...docOf(again).getMap("files").keys()]).toEqual([]);
        await world.settle();
        expect(world.files()).toEqual(["a.txt"]);
    });

    it("the last check before the folder does not rely on the others", async () => {
        const { held } = await attacked();
        const hosted = (held as unknown as { hosted: { read(path: string, most: number): Promise<unknown>; write(path: string, text: string, expected?: string): Promise<void>; halt(): void } }).hosted;
        for (const path of [".git/config", "../a.txt", "/a.txt"]) {
            await expect(hosted.read(path, 100)).rejects.toThrow("closed");
            await expect(hosted.write(path, "x")).rejects.toThrow("closed");
        }
        expect(await hosted.read("a.txt", 100)).toMatchObject({ text: "a" });
        hosted.halt();
        await expect(hosted.read("a.txt", 100)).rejects.toThrow("no longer held");
        await expect(hosted.write("a.txt", "x", "a")).rejects.toThrow("no longer held");
    });

    it("a name that differs only in case or accents from one on the disk does not reach that file", async () => {
        const { world, put } = await attacked({ "Makefile": "mine", "caf\u00e9.txt": "mine" });
        put("makefile");
        put("cafe\u0301.txt");
        await quiet();
        await world.settle();
        await world.settle();
        expect(world.files()).toEqual(["Makefile", "caf\u00e9.txt", "cafe\u0301 (guest).txt", "makefile (guest)"].sort());
        expect([world.disk("Makefile"), world.disk("caf\u00e9.txt")]).toEqual(["mine", "mine"]);
        expect(world.disk("makefile (guest)")).toBe("theirs");
    });

    it("nor do two new ones that are one file on many disks", async () => {
        const { world, put } = await attacked({});
        put("new.txt", new Y.Text("one"));
        put("NEW.txt", new Y.Text("two"));
        await quiet();
        await world.settle();
        await world.settle();
        expect(world.files().map((path) => path.toLowerCase())).toEqual(["new (guest).txt", "new.txt"]);
        expect(world.files().map((path) => world.disk(path)).sort()).toEqual(["one", "two"]);
    });

    it("another spelling does not open a file, although such a disk would", async () => {
        const world = new HostWorld({}, new FakeDirectory("root", true));
        const held = await world.hold({ "a.txt": "a" });
        await expect(held.open("A.txt")).rejects.toThrow("not-found");
        await held.open("a.txt");
    });

    it("nor a file in a folder whose name differs like that", async () => {
        const { world, held, put } = await attacked({ "src/a.js": "mine" });
        put("SRC/a.js");
        put("SRC/b.js");
        put("src/c.js");
        await quiet();
        await world.settle();
        expect(world.files()).toEqual(["src/a.js", "src/c.js"]);
        expect(world.disk("src/a.js")).toBe("mine");
        expect([...held.unsaved().keys()]).toEqual(["SRC/a.js", "SRC/b.js"]);
    });

    it("names that Windows would change are said not to be saved", async () => {
        const { world, held, put } = await attacked({});
        put("dot.");
        await quiet();
        await world.settle();
        expect(world.files()).toEqual([]);
        expect(held.unsaved().get("dot.")?.code).toBe("error");
    });
});

describe("other things than text", () => {
    it("are taken out or not written", async () => {
        const { world, held, doc, put, map } = await attacked({});
        put("map", new Y.Map());
        put("string", "x");
        put("xml", new Y.XmlText("x"));
        put("embed", new Y.Text("x"));
        doc.transact(() => (map("files").get("embed") as Y.Text).insertEmbed(0, { evil: true }));
        put("zero", new Y.Text("a\0b"));
        await until(() => docOf(held).getMap("files").has("zero"));
        await world.settle();
        expect([...docOf(held).getMap("files").keys()].sort()).toEqual(["embed", "zero"]);
        expect([...held.unsaved().values()].map(({ code }) => code)).toEqual(["not-text", "not-text"]);
        expect(world.files().filter((path) => world.disk(path) !== "x")).toEqual([]);
    });
});

describe("what the holder says", () => {
    it("is put back when somebody else changes it", async () => {
        const { world, held, joiner, doc, map } = await attacked();
        await held.open("a.txt");
        held.show("a.txt");
        joiner.folder.requestList();
        await quiet();
        await world.clock.pass(3_000);
        await untilClock(world.clock, () => joiner.folder.receipt("a.txt")?.state === "written" && joiner.folder.list() !== null);
        const state = () => JSON.stringify([held, joiner].map((session) => ["meta", "list", "answers", "disk"].map((name) => {
            const all = docOf(session).getMap(name).toJSON();
            return Object.fromEntries(Object.entries(all).sort(([a], [b]) => a < b ? -1 : 1));
        })));
        const before = state();
        const mended = async () => {
            await quiet();
            await world.clock.pass(2_000);
            await quiet();
            expect(state()).toBe(before);
        };
        doc.transact(() => {
            map("disk").set("a.txt", { state: "written", hash: hashOf("forged"), at: 1 });
            map("disk").set("other.txt", { state: "written", hash: hashOf("forged"), at: 1 });
            map("answers").set("forged-answer-0001", { ok: true, path: "x" });
            map("list").set("0", [["forged.txt", 1, "text"]]);
        });
        await mended();
        doc.transact(() => {
            // It looks the same as text, but no device can read it
            map("meta").set("features", Y.Array.from([...HOST_FEATURES]));
            map("meta").set("protocol", 9);
            map("meta").set("diskState", "none");
            map("meta").set("lastRename", { from: "a.txt", to: "b.txt" });
            map("meta").delete("device");
            map("meta").delete("active");
        });
        await mended();
        expect(docOf(held).getMap("meta").get("features")).toEqual([...HOST_FEATURES]);
    });

    it("whoever goes on changing it does not keep the holder busy", async () => {
        const { world, held, map, doc } = await attacked();
        await world.clock.pass(2_000);
        let mended = 0;
        docOf(held).on("update", (_update: unknown, _origin: unknown, _doc: unknown, transaction: Y.Transaction) => mended += transaction.local ? 1 : 0);
        for (let i = 0; i < 50; i++) {
            doc.transact(() => map("meta").set("protocol", i + 2));
            await quiet(2);
            await world.clock.pass(100);
        }
        expect(mended).toBeGreaterThan(0);
        expect(mended).toBeLessThanOrEqual(7);
    });
});

describe("limits", () => {
    it("requests: twenty wait, the rest are refused, and answers do not pile up", async () => {
        const { world, held, joiner, doc, map } = await attacked();
        doc.transact(() => {
            for (let i = 0; i < 400; i++) {
                map("requests").set(`flood-of-requests-${i}`, { op: "open", path: `none${i}` });
            }
            map("requests").set("short", { op: "open", path: "a.txt" });
        });
        await until(() => docOf(held).getMap("answers").size > 0 && docOf(held).getMap("requests").size === 0);
        const answers = Object.values(docOf(held).getMap("answers").toJSON()) as { reason: string }[];
        expect(answers.length).toBeLessThanOrEqual(100);
        expect(answers.filter(({ reason }) => reason === "not-found").length).toBeLessThanOrEqual(20);
        expect(docOf(held).getMap("answers").has("short")).toBe(false);
        doc.transact(() => map("requests").set("short", { op: "open", path: "a.txt" }));
        await until(() => docOf(joiner).getMap("requests").has("short") === false);
        expect(docOf(held).getMap("answers").has("short")).toBe(false);
        await world.clock.pass(121_000);
        expect(docOf(held).getMap("answers").size).toBe(0);
        expect(docOf(held).getMap("files").size).toBe(0);
    });

    it("new files on the disk, and entries in the session", async () => {
        const { world, held, doc, map } = await attacked({});
        doc.transact(() => {
            for (let i = 0; i < MAX_SHARED + 50; i++) {
                map("files").set(`f${i}`, new Y.Text("x"));
            }
        });
        await until(() => docOf(held).getMap("files").size === MAX_SHARED);
        for (let i = 0; i < 400 && world.files().length + held.unsaved().size < MAX_SHARED; i++) {
            await world.clock.pass(500);
            await quiet(50);
        }
        expect(world.files()).toHaveLength(MAX_CREATED);
        expect(held.unsaved().size).toBe(MAX_SHARED - MAX_CREATED);
        expect(world.notices().some(({ kind }) => kind === "limit")).toBe(true);
        // A taken name makes no further entry when there is no room for one
        doc.transact(() => map("files").set("f0", new Y.Text("another")));
        await until(() => held.files.read("f0") === "another");
        await world.clock.pass(3_000);
        await until(() => held.unsaved().has("f0"));
        expect(docOf(held).getMap("files").size).toBe(MAX_SHARED);
        expect(world.disk("f0")).toBe("x");
    }, 60_000);

    it("all files: so many, and so many bytes for everything that others ask for", async () => {
        const { world, held, joiner } = await attacked(Object.fromEntries(Array.from({ length: MAX_PULLED + 5 }, (_, i) => [`f${i}`, "xx"])));
        joiner.files.requestAllFiles();
        await until(() => world.notices().length > 0);
        expect(world.notices()).toEqual([{ kind: "limit", reason: expect.any(String) }]);
        expect(docOf(held).getMap("files").size).toBe(MAX_PULLED);
        const hosted = (held as unknown as { hosted: { requested: number; open(path: string, asked: boolean): Promise<unknown> } }).hosted;
        expect(hosted.requested).toBe(2 * MAX_PULLED);
        hosted.requested = MAX_REQUESTED - 1;
        const free = Array.from({ length: MAX_PULLED + 5 }, (_, i) => `f${i}`).filter((path) => !held.files.has(path));
        expect(await hosted.open(free[0]!, true)).toBe("limit");
        // The user of the holder is not bound by it
        expect(await hosted.open(free[0]!, false)).toBeNull();
    }, 30_000);

    it("what others send altogether: the connection ends, and what came is saved", async () => {
        const { world, held, joiner, put, map, doc } = await attacked({}, { maxReceived: 100_000 });
        put("kept.txt", new Y.Text("kept"));
        await until(() => held.files.has("kept.txt"));
        for (let i = 0; i < 12; i++) {
            doc.transact(() => map("unknown").set("key", "x".repeat(10_000) + i));
        }
        await until(() => held.state === "ended");
        await world.settle();
        expect(world.log).toContainEqual(["error", "session-too-large"]);
        expect(world.disk("kept.txt")).toBe("kept");
        expect(joiner.state).not.toBe("ended");
        await expect(held.invite()).rejects.toMatchObject({ code: "unreachable" });
    });

    it("changes that build on something that never comes count as well", async () => {
        const { held, joiner, world } = await attacked({}, { maxReceived: 100_000 });
        const other = new Y.Doc();
        other.getText("x").insert(0, "missing");
        const before = Y.encodeStateVector(other);
        other.getText("x").insert(7, "y".repeat(200_000));
        const provider = (joiner as unknown as { provider: { sendUpdate(type: number, update: Uint8Array): void } }).provider;
        provider.sendUpdate(2, Y.encodeStateAsUpdate(other, before));
        await until(() => held.state === "ended");
        expect(world.log).toContainEqual(["error", "session-too-large"]);
    });
});

describe("revoking", () => {
    it("a joiner cannot: the room is claimed before anybody is invited", async () => {
        const { world, held, joiner } = await attacked();
        const { id } = (await held.host.sessions())[0]!;
        world.latest("attacker").send(JSON.stringify({ t: "claim", h: "0".repeat(64) }));
        world.latest("attacker").send(JSON.stringify({ t: "revoke", secret: "x".repeat(43) }));
        await quiet();
        expect(world.relay.look(id).revoked).toBe(false);
        expect(joiner.state).toBe("synced");
    });
});

describe("cursors", () => {
    it("the holder is seen by the name it gives, and sees the others", async () => {
        const { world, held, joiner } = await attacked(undefined, { userName: "Ann" });
        joiner.awareness.show(() => ({ name: "Bob" }));
        await quiet();
        await world.clock.pass(1_000);
        expect(joiner.awareness.peers.map(({ name }) => name)).toEqual(["Ann"]);
        expect(held.awareness.peers.map(({ name }) => name)).toEqual(["Bob"]);
        expect(held.participants).toHaveLength(1);
    });
});

describe("the stored copy", () => {
    it("has no deleted text soon after, and the texts of the disk are kept up to date", async () => {
        const { world, held, joiner } = await attacked({ "a.txt": "start\n" });
        await held.open("a.txt");
        await until(() => joiner.files.has("a.txt"));
        joiner.files.write("a.txt", "start\npassword-123\n");
        await until(() => held.files.read("a.txt").includes("password"));
        await world.settle();
        joiner.files.write("a.txt", "start\n");
        await until(() => held.files.read("a.txt") === "start\n");
        await world.settle();
        await world.clock.pass(2_000);
        await held.flush();
        const { id } = (await held.host.sessions())[0]!;
        const stored = Buffer.concat(await world.storage.load(id)).toString("latin1") + JSON.stringify([...await world.storage.bases(id)]);
        expect(stored).toContain("start");
        expect(stored).not.toContain("password-123");
    });
});

describe("a trusted folder with extensions of its own", () => {
    const COMMAND = '{ commands: { "X:Y": { scriptUrl: "/default/x.js" } } }';
    /** Trust that the test decides */
    function rules(trusted: boolean) {
        return { now: trusted, trusted() { return this.now; }, parse: (text: string) => (0, eval)("(" + text + ")") as unknown };
    }

    it.each([
        ["a command", COMMAND], ["a handler", '{ handlers: { save: ["X:Y"] } }'], ["an import", '{ imports: ["/x.json"] }'], ["a package", '{ packages: ["gh:a/b"] }'],
        ["a command of a mode", '{ modes: { php: { commands: { x: {} } } } }'], ["a handler of a mode", '{ modes: { php: { handlers: { check: ["x"] } } } }'], ["what cannot be read", "{{"]
    ])("is not held: %s", async (_name, config) => {
        const world = new HostWorld();
        await world.root.put("zedconfig.json", config);
        const options = { name: "x", device: "y", folder: hostFolder(PROJECT, world.localFs(), rules(true)) };
        await expect(world.host().hold(PROJECT, options)).rejects.toMatchObject({ code: "has-extensions" });
        expect(world.locks.names).toEqual([]);
        expect(world.sockets).toEqual([]);
        expect(await world.storage.records()).toEqual([]);
    });

    it.each([["not trusted", COMMAND, false], ["without a configuration", null, true], ["with settings only", '{ preferences: { tabSize: 2 }, modes: { php: { extensions: ["x"], commands: {} } }, commands: {} }', true]])(
        "is held if it is %s", async (_name, config, trusted) => {
            const world = new HostWorld();
            if (config) {
                await world.root.put("zedconfig.json", config);
            }
            await world.hold({ "a.txt": "a" }, { folder: hostFolder(PROJECT, world.localFs(), rules(trusted)) });
            await world.held.open("a.txt");
            await world.clock.pass(10_000);
            expect(world.held.state).toBe("syncing");
        });

    it.each(["trusted", "extended"])("holding stops at once when it becomes %s, and nothing is written any more", async (what) => {
        const world = new HostWorld();
        const trust = rules(what === "extended");
        await world.hold({ "a.txt": "a", "zedconfig.json": what === "trusted" ? COMMAND : "{ preferences: {} }" }, { folder: hostFolder(PROJECT, world.localFs(), trust) });
        const joiner = await world.join();
        await world.held.open("a.txt");
        await until(() => joiner.files.has("a.txt"));
        await world.settle();
        if (what === "trusted") {
            trust.now = true;
        } else {
            await world.root.put("zedconfig.json", COMMAND);
        }
        joiner.files.write("a.txt", "from a guest");
        await until(() => world.held.files.read("a.txt") === "from a guest");
        await world.clock.pass(1_000);
        expect(await world.held.closed).toBe("not-allowed");
        expect(world.disk("a.txt")).toBe("a");
        expect(world.locks.names).toEqual([]);
    });

    it("also while nobody does anything", async () => {
        const world = new HostWorld();
        const trust = rules(false);
        await world.hold({ "zedconfig.json": COMMAND }, { folder: hostFolder(PROJECT, world.localFs(), trust) });
        trust.now = true;
        await world.clock.pass(4_000);
        expect(await world.held.closed).toBe("not-allowed");
    });

    it("the editor's own trust is what counts if nothing else is given", async () => {
        vi.stubGlobal("localStorage", { getItem: () => JSON.stringify({ [PROJECT]: true }) });
        vi.stubGlobal("JSON5", { parse: (text: string) => (0, eval)("(" + text + ")") as unknown });
        const world = new HostWorld();
        await world.root.put("zedconfig.json", COMMAND);
        expect(await hostFolder(PROJECT, world.localFs()).refusal()).toBe("has-extensions");
        vi.unstubAllGlobals();
        expect(await hostFolder(PROJECT, world.localFs()).refusal()).toBeNull();
    });
});

describe("the folder on this device", () => {
    it("write does not make a file again that has been deleted", async () => {
        const world = new HostWorld();
        const folder = hostFolder("local:x", world.localFs());
        await expect(folder.write("gone", "text", "expected")).rejects.toMatchObject({ code: "conflict" });
        expect(world.files()).toEqual([]);
    });

    it("merge: other lines only, and never with more than one kind of line break", () => {
        const { merge } = hostFolder("local:x", new HostWorld().localFs());
        expect(merge("1\n2\n3\n4\n5", "1\n2\n3\n4\nfive\n", "one\n2\n3\n4\n5")).toBe("one\n2\n3\n4\nfive\n");
        expect(merge("1\r\n2\r\n3\r\n", "0\r\n1\r\n2\r\n3\r\n", "1\r\n2\r\n")).toBe("0\r\n1\r\n2\r\n");
        // Joining the lines would change the breaks that nobody touched, or lose one that somebody did
        expect(merge("1\n2\r\n3\n4\n", "1\n2\r\n3\nfour\n", "one\n2\r\n3\n4\n")).toBeNull();
        expect(merge("1\n2\n3\n4\n", "1\n2\n3\nfour\n", "1\n2\r\n3\n4\n")).toBeNull();
        expect(merge("1\n2\n3\n", "1\n2\nx\n", "1\n2\ny\n")).toBeNull();
        expect(merge("1\n2\n3\n4\n", "1\n2\n3\nfour\n", "1\r\n2\r\n3\r\n4\r\n")).toBeNull();
        expect(merge("1\n2\n3\n4\n", "1\n2\n3\nfour\n", "1\r\n2\n3\n4\n")).toBeNull();
    });
});
