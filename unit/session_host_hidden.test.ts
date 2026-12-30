/** The files hidden from guests are the user's setting: its default, what it cannot open, and every place where it counts */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { hostFolder } from "../app/js/fs/session_host_folder.ts";
import { DEFAULT_HIDDEN_FILES, hiddenInForce, isUsable, PREFERENCES } from "../app/js/preferences/schema.ts";
import { parseTyped } from "../app/js/preferences/state.ts";
import { preferenceRefusal } from "../app/js/sandbox/policy.ts";
import { docOf, HostWorld, PROJECT } from "./support/host_world.ts";
import { quiet, until, untilClock } from "./support/session_env.ts";

const folderWith = (hidden?: unknown) => hostFolder(PROJECT, new HostWorld().localFs(), undefined, hidden);
const hiddenOf = (hidden: unknown, paths: string[]) => paths.filter((path) => folderWith(hidden).closed(path) !== null);

const HIDDEN = [
    "id_rsa", "ID_ED25519", "id_", "keys/id_work", "id_rsa.", "id_rsa~", "id_rsa.bak", "id_rsa.old.bak2",
    ".env", ".ENV", ".env.local", ".env.production", ".env.example", ".env.d/x", "sub/.env", ".env~", ".env-old", ".envrc", "prod.env", ".dev.vars", ".dev.vars.local",
    "server.pem", "Server.PEM", "a.key", "a.p12", "a.pfx", "a.ppk", "a.jks", "a.keystore", "a.kdbx", "server.key.bak", "server.pem~", ".server.key.swp",
    ".netrc", "_netrc", ".npmrc", ".pypirc", ".pgpass", ".my.cnf", ".htpasswd", ".git-credentials", ".dockercfg",
    "credentials.json", "secrets.yaml", "secrets.yml", "secrets.toml", "prod.tfvars", "x.tfstate", "x.tfstate.backup"
];
const VISIBLE = [
    "id_card.html", "id_rsa.pub", "id_ed25519.pub", "id_x.js", "identity", "grid_a", "environment.ts", ".environment", ".envoy", "env.txt",
    "readme.md", "key.txt", "key.ts", "monkey", "pem.md", "npmrc.md", "secrets.md", "credentials.ts", "my.backup", "notes.bak"
];
/** Closed whatever the user sets */
const FIXED = [
    ".git/config", ".GIT/config", ".hg/hgrc", ".svn/x", ".jj/x", ".ssh/id.txt", ".aws/x", ".gnupg/x", ".kube/config", ".docker/config.json",
    "zedconfig.json", ".zedstate", "node_modules/x.js", "__pycache__/x", ".DS_Store", "x.crswap"
];

describe("the default", () => {
    it("hides these names and shows those", () => {
        expect(hiddenOf(undefined, HIDDEN)).toEqual(HIDDEN);
        expect(hiddenOf(undefined, VISIBLE)).toEqual([]);
    });

    it("is what counts for nothing stored and for what cannot be used, never nothing", () => {
        for (const stored of [undefined, "", "   "]) {
            expect(hiddenInForce(stored), String(stored)).toEqual({ expression: DEFAULT_HIDDEN_FILES, invalid: false });
        }
        for (const stored of ["(", "[a-", "a{2,1}", "x".repeat(1001), "a\nb", 5, null, true, {}, ["x"]]) {
            expect(hiddenInForce(stored), JSON.stringify(stored)).toEqual({ expression: DEFAULT_HIDDEN_FILES, invalid: true });
            expect(isUsable("hostHiddenFiles", stored), JSON.stringify(stored)).toBe(false);
            expect(hiddenOf(stored, ["id_rsa", ".env", "readme.md"]), JSON.stringify(stored)).toEqual(["id_rsa", ".env"]);
        }
        expect(hiddenInForce("x".repeat(1000))).toEqual({ expression: "x".repeat(1000), invalid: false });
    });
});

describe("an expression of the user's", () => {
    it("adds to the hidden names and takes away from them, for each name in a path, capitals or not", () => {
        expect(hiddenOf("^private$|\\.md$", ["private/a.txt", "a/PRIVATE/b", "readme.MD", "a/notes.md", ".env", "id_rsa", "privateer"]))
            .toEqual(["private/a.txt", "a/PRIVATE/b", "readme.MD", "a/notes.md"]);
        expect(hiddenOf("Private", ["private", "PRIVATE.txt"])).toEqual(["private", "PRIVATE.txt"]);
        // Unanchored, as a regular expression is
        expect(hiddenOf("secret", ["topsecrets.txt", "a.txt"])).toEqual(["topsecrets.txt"]);
    });

    it("is tried on a name as it is and as a disk may take it", () => {
        // A disk without case, Windows or macOS take these for "id_rsa" and ".env"
        expect(hiddenOf(undefined, ["id_rsa. ", ".e\u200cnv", "\uff49d_rsa"])).toEqual(["id_rsa. ", ".e\u200cnv", "\uff49d_rsa"]);
        expect(hiddenOf("\\.$", ["notes.", "notes"])).toEqual(["notes."]);
    });

    it("cannot open the fixed names, not with an expression that matches nothing", () => {
        expect(hiddenOf("(?!)", FIXED)).toEqual(FIXED);
        expect(hiddenOf("(?!)", HIDDEN.filter((path) => !path.startsWith(".env.d")))).toEqual([]);
    });

    it("is not asked about a very long name, which is hidden", () => {
        expect(hiddenOf("(?!)", ["a".repeat(255), "a".repeat(256), `b/${"a".repeat(256)}/c`, "\ufdfa".repeat(20)]))
            .toEqual(["a".repeat(256), `b/${"a".repeat(256)}/c`, "\ufdfa".repeat(20)]);
    });
});

describe("in a session", () => {
    const CUSTOM = "^private$|\\.hide$";

    async function held(files: Record<string, string>, hidden: string = CUSTOM) {
        const world = new HostWorld();
        const session = await world.hold(files, { folder: hostFolder(PROJECT, world.localFs(), undefined, hidden) });
        const joiner = await world.join("guest");
        return { world, held: session, joiner };
    }

    it("is used for the list, for requests, for all files and for the host's own opening", async () => {
        const { world, held: session, joiner } = await held({ "a.txt": "a", "x.hide": "KEPT BACK 1", "private/b.txt": "KEPT BACK 2", "id_card.html": "card", ".env": "E" });
        joiner.folder.requestList();
        await quiet();
        await world.clock.pass(3_000);
        await untilClock(world.clock, () => joiner.folder.list() !== null);
        expect(joiner.folder.list()!.files.map(({ path }) => path).sort()).toEqual([".env", "a.txt", "id_card.html"]);
        for (const path of ["x.hide", "private/b.txt"]) {
            await expect(joiner.folder.open(path)).rejects.toMatchObject({ code: "no-such-file" });
            // A request made without the list
            const id = "asked-without-the-list-" + path.length;
            docOf(joiner).getMap("requests").set(id, { op: "open", path });
            await until(() => docOf(joiner).getMap("answers").has(id));
            expect(docOf(joiner).getMap("answers").get(id)).toMatchObject({ ok: false, reason: "skipped" });
            await expect(session.open(path)).rejects.toMatchObject({ code: "not-shared" });
        }
        expect(await joiner.folder.open("id_card.html")).toBe("opened");
        joiner.files.requestAllFiles();
        await untilClock(world.clock, () => joiner.files.files().length === 3);
        await world.settle();
        expect(JSON.stringify(docOf(joiner).toJSON())).not.toMatch(/KEPT BACK/);
    });

    it("is used for entries that a guest forces, which are not written and get no receipt", async () => {
        const { world, joiner } = await held({ "x.hide": "mine" });
        const doc = docOf(joiner);
        for (const path of ["x.hide", "new.hide", "private/new.txt"]) {
            doc.getMap("files").set(path, new Y.Text("theirs"));
        }
        await until(() => world.notices().length === 3);
        await quiet();
        await world.clock.pass(10_000);
        await world.settle();
        expect(world.disk("x.hide")).toBe("mine");
        expect(world.files()).toEqual(["x.hide"]);
        expect(doc.getMap("disk").size).toBe(0);
        expect(world.notices().every(({ kind, reason }) => kind === "refused" && reason!.includes("by your setting"))).toBe(true);
    });

    it("takes a file of a kept session out, which is then neither offered nor written nor watched", async () => {
        const world = new HostWorld();
        const folder = (hidden?: string) => hostFolder(PROJECT, world.localFs(), undefined, hidden);
        const first = await world.hold({ "a.txt": "a", "x.hide": "was shared" }, { folder: folder() });
        const joiner = await world.join("guest");
        joiner.folder.requestList();
        await quiet();
        await world.clock.pass(3_000);
        await untilClock(world.clock, () => joiner.folder.list() !== null);
        expect(await joiner.folder.open("x.hide")).toBe("opened");
        expect(await joiner.folder.open("a.txt")).toBe("opened");
        first.show("x.hide");
        await world.settle();
        docOf(joiner).getMap("modes").set("x.hide", "ace/mode/text");
        await quiet();
        await first.stop();

        const second = world.watch(await world.host().hold(PROJECT, { name: "p", device: "d", folder: folder(CUSTOM) }));
        expect(second.takenOut).toEqual([{ path: "x.hide", unwritten: null, base: "was shared" }]);
        expect(second.files.has("x.hide")).toBe(false);
        expect(second.baseOf("x.hide")).toBeUndefined();
        await until(() => second.state === "synced");
        await quiet();
        await world.clock.pass(2_000);
        await quiet();
        expect(docOf(joiner).getMap("files").has("x.hide")).toBe(false);
        expect(docOf(joiner).getMap("files").has("a.txt")).toBe(true);
        expect(docOf(joiner).getMap("modes").has("x.hide")).toBe(false);
        expect(docOf(joiner).getMap("disk").has("x.hide")).toBe(false);
        expect(docOf(joiner).getMap("meta").get("active")).not.toBe("x.hide");
        await untilClock(world.clock, () => !joiner.folder.list()!.files.some(({ path }) => path === "x.hide"));
        await world.root.put("x.hide", "changed on the disk");
        await world.clock.pass(10_000);
        await world.settle();
        expect(JSON.stringify(docOf(joiner).toJSON())).not.toMatch(/was shared|changed on the disk/);
        expect(world.disk("x.hide")).toBe("changed on the disk");
        // Nobody did anything wrong
        expect(world.notices()).toEqual([]);
    });

    it("hands the unwritten text of such a file to the one who holds it", async () => {
        const world = new HostWorld();
        const folder = (hidden?: string) => hostFolder(PROJECT, world.localFs(), undefined, hidden);
        const first = await world.hold({ "x.hide": "old" }, { folder: folder() });
        await first.open("x.hide");
        await world.settle();
        // Removed by another program: it is not made again, and the text stays in the session
        (world.root as unknown as { entries: Map<string, unknown> }).entries.delete("x.hide");
        first.files.text("x.hide").insert(0, "new ");
        await world.settle();
        await first.stop();
        const second = world.watch(await world.host().hold(PROJECT, { name: "p", device: "d", folder: folder(CUSTOM) }));
        expect(second.takenOut).toEqual([{ path: "x.hide", unwritten: "new old", base: "old" }]);
        expect(world.files()).toEqual([]);
    });
});

describe("the preference", () => {
    it("is not for extensions", () => {
        expect(preferenceRefusal("hostHiddenFiles", "(?!)")).toBe("Extensions cannot change the preference hostHiddenFiles");
        expect(preferenceRefusal("hostHiddenFiles")).not.toBeNull();
    });

    it("says what is wrong with what is typed, and takes nothing as the default", () => {
        const preference = PREFERENCES.hostHiddenFiles;
        expect(parseTyped(preference, "  ")).toEqual({ value: undefined });
        expect(parseTyped(preference, " a|b ")).toEqual({ value: "a|b" });
        expect(parseTyped(preference, "(")).toEqual({ problem: expect.stringMatching(/^This is not a regular expression that can be used \(.*group.*\)\. Nothing was changed\.$/) });
        expect(parseTyped(preference, "x".repeat(1001))).toEqual({ problem: "It must be a regular expression of at most 1000 characters." });
    });
});
