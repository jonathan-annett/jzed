import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { openConfigArchive, type ArchiveCode, type ArchiveIndex } from "../app/js/fs/config_archive.ts";
import { buildConfigArchive, listFiles, SMALL_SCRIPT, type BuiltArchive } from "../scripts/config_archive.ts";
import { instantiate } from "./plugin";

const temporary = mkdtempSync(path.join(tmpdir(), "jzed-archive-"));
afterAll(() => rmSync(temporary, { recursive: true, force: true }));

function tree(name: string, files: Record<string, string | Buffer>): string {
    const root = path.join(temporary, name);
    for (const [file, content] of Object.entries(files)) {
        mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
        writeFileSync(path.join(root, file), content);
    }
    return root;
}

const BOM = Buffer.from("\uFEFF{}");
const BINARY = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255]);
const BIG = "x".repeat(SMALL_SCRIPT + 1);
const FILES = {
    "/all": "/default.json\n",
    "/default.json": "{ \"é\": 1 }\r\n",
    "/a b.css": "",
    "/small.js": "1",
    "/large.js": BIG,
    "/logo.png": BINARY,
    "/bom.json": BOM,
    "/.hidden": "kept",
    "/.git": "gitdir: elsewhere",
    "/sub/.gitignore": "not published"
};

function parts(built: BuiltArchive) {
    const read = (name: string) => JSON.parse(String(built.files.find((file) => file.fileName === name)!.source));
    const index: ArchiveIndex = read(built.indexUrl);
    return { index, code: read(index.code.url) as ArchiveCode };
}

describe("the archives of the configuration", () => {
    it("hold every file of the shipped tree with exactly its bytes", () => {
        const root = path.resolve("app/config");
        const built = buildConfigArchive(root);
        const { index, code } = parts(built);
        const bytes = new Map(built.files.map((file) => [file.fileName, Buffer.from(file.source)]));
        const archived = [...Object.keys(index.files), ...Object.keys(code.files), ...Object.keys(index.separate)];

        expect(archived.sort()).toEqual(listFiles(root).sort());
        expect(archived.length).toBeGreaterThan(300);
        expect(Object.keys(code.files).sort()).toEqual([...index.code.paths].sort());
        for (const file of archived) {
            const content = index.files[file] ?? code.files[file];
            const found = content === undefined ? bytes.get(index.separate[file]!)! : Buffer.from(content);
            expect(found.equals(readFileSync(root + file)), file).toBe(true);
        }
    });

    it("sort files by what reads them", () => {
        const { index, code } = parts(buildConfigArchive(tree("sorted", FILES)));
        expect(Object.keys(index.files).sort()).toEqual(["/.hidden", "/a b.css", "/all", "/default.json"]);
        expect(Object.keys(code.files)).toEqual(["/small.js"]);
        // Too large, or not text that could be given back exactly
        expect(Object.keys(index.separate).sort()).toEqual(["/bom.json", "/large.js", "/logo.png"]);
        expect(index.separate["/large.js"]).toMatch(/^assets\/large-[\w-]{8}\.js$/);
    });

    it("change their names with any change of content, and only then", () => {
        const names = (files: Record<string, string | Buffer>, name: string) =>
            buildConfigArchive(tree(name, files)).files.map((file) => file.fileName).sort();
        const before = names(FILES, "before");
        expect(names(FILES, "again")).toEqual(before);
        for (const file of ["/default.json", "/small.js", "/large.js", "/logo.png"] as const) {
            const changed = names({ ...FILES, [file]: FILES[file].toString() + " " }, "changed" + file.replace(/\W/g, "-"));
            // The first archive names all the others
            expect(changed, file).not.toEqual(before);
            expect(changed.filter((name) => name.startsWith("assets/config-") && !name.startsWith("assets/config-code")),
                file).not.toEqual(before.filter((name) => name.startsWith("assets/config-") && !name.startsWith("assets/config-code")));
        }
    });
});

describe("reading the archives", () => {
    const built = buildConfigArchive(tree("served", FILES));
    const requests: string[] = [];
    let down: number | null = null;

    function serve() {
        requests.length = 0;
        down = null;
        vi.stubGlobal("fetch", async (url: string) => {
            requests.push(url);
            const file = built.files.find((emitted) => emitted.fileName === url);
            if (down === 0) {
                throw new TypeError("offline");
            }
            return down || !file ? new Response("", { status: down || 404 }) : new Response(String(file.source));
        });
        vi.spyOn(console, "warn").mockImplementation(() => {});
        return openConfigArchive(built.indexUrl);
    }
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("answers from the first archive, and fetches the second only for a script", async () => {
        const archive = serve();
        expect(await archive.read("/default.json")).toEqual({ kind: "text", text: FILES["/default.json"] });
        expect(await archive.has("/small.js")).toBe(true);
        expect(await archive.has("/large.js")).toBe(true);
        expect(requests).toEqual([built.indexUrl]);
        await Promise.all([archive.read("/small.js"), archive.read("/small.js")]);
        expect(requests).toHaveLength(2);
        expect(await archive.read("/large.js")).toMatchObject({ kind: "url" });
    });

    it("leaves what it does not hold to the server, however the path is spelled", async () => {
        const archive = serve();
        for (const file of ["/nothing", "/toString", "/x/../default.json", "//default.json", "/default.json?x",
            "/def%61ult.json", "default.json", "/sub/"]) {
            expect(await archive.read(file), JSON.stringify(file)).toEqual({ kind: "unknown" });
            expect(await archive.has(file), JSON.stringify(file)).toBe(false);
        }
    });

    it("knows nothing while an archive cannot be loaded, and tries again", async () => {
        const archive = serve();
        for (const status of [0, 500]) {
            down = status;
            expect(await archive.read("/default.json")).toEqual({ kind: "unknown" });
            expect(await archive.has("/default.json")).toBe(false);
        }
        down = null;
        expect(await archive.read("/default.json")).toMatchObject({ kind: "text" });
        down = 500;
        expect(await archive.read("/small.js")).toEqual({ kind: "unknown" });
        down = null;
        expect(await archive.read("/small.js")).toEqual({ kind: "text", text: "1" });
    });

    it("does not ask again for an archive that the server says is gone", async () => {
        const archive = serve();
        down = 404;
        await archive.read("/default.json");
        await archive.read("/default.json");
        expect(requests).toHaveLength(1);
    });
});

describe("the static filesystem with archives", () => {
    const files: Record<string, unknown> = {
        "/all": { kind: "text", text: "/a\n\n/b\n" },
        "/a": { kind: "text", text: "é" },
        "/big": { kind: "url", url: "assets/big-1" }
    };
    const archive = {
        read: async (file: string) => files[file] ?? { kind: "unknown" },
        has: async (file: string) => file in files
    };
    const requests: string[] = [];
    const status: Record<string, number> = {};

    async function load() {
        requests.length = 0;
        vi.stubGlobal("window", {});
        vi.stubGlobal("$", {
            ajax({ url, success, error }: { url: string; success(data: string): void; error(xhr: object): void }) {
                requests.push(url);
                if (status[url]) {
                    error({ status: status[url] });
                } else {
                    success("from " + url);
                }
            }
        });
        const { default: staticFs } = await import("../app/js/fs/static.js");
        return instantiate(staticFs, "fs", { url: "config", archive, readOnlyFn: (file: string) => file !== "/big" });
    }
    afterEach(() => vi.unstubAllGlobals());

    it("reads, lists and checks without a request, and marks what is read-only", async () => {
        const fs = await load();
        expect(await fs.listFiles()).toEqual(["/a", "/b"]);
        expect(await fs.readFile("/a")).toBe("é");
        expect(await fs.readFile("/a", true)).toBe("\u00c3\u00a9");
        await expect(fs.getCacheTag("/a")).resolves.toBe("unchanged");
        expect(requests).toEqual([]);
        expect((globalThis as any).window.readOnlyFiles).toEqual({ "/a": true });
    });

    it("fetches a file of its own, and by its path when that copy is gone", async () => {
        const fs = await load();
        expect(await fs.readFile("/big")).toBe("from assets/big-1");
        status["assets/big-1"] = 404;
        expect(await fs.readFile("/big")).toBe("from config/big");
        status["assets/big-1"] = 500;
        await expect(fs.readFile("/big")).rejects.toBe(500);
        delete status["assets/big-1"];
    });

    it("asks the server for what the archives do not hold", async () => {
        const fs = await load();
        expect(await fs.readFile("/x/../a")).toBe("from config/x/../a");
        status["config/gone"] = 404;
        await expect(fs.readFile("/gone")).rejects.toBe(404);
    });
});
