/** The session library stays apart from the editor, from pages and from aceedit */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { build } from "vite";
import { expect, it } from "vitest";
import { firstLoad } from "../scripts/first_load.ts";

const root = path.resolve(import.meta.dirname, "..");
const library = path.join(root, "app/js/session");
const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.(ts|js|html)$/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
/** Everything that is imported, required or loaded late. `import type` is gone when it runs, so it does not count */
const imports = (file: string) =>
    [...readFileSync(file, "utf8").replace(/\b(?:import|export) type\s+(?:\{[^}]*\}|\w+)\s+from\s*["'][^"']+["']/g, "").matchAll(/(?:\bfrom|\bimport|\bimport\(|\brequire\()\s*["']([^"']+)["']/g)].map((match) => match[1]!);

it("one file of the editor loads the joiner's side and one the holder's, with import(), and none uses Yjs itself", () => {
    const files = sources(path.join(root, "app")).filter((file) => !file.startsWith(library + path.sep));
    expect(files.length).toBeGreaterThan(100);
    const found = files.flatMap((file) => imports(file)
        .filter((name) => /^(yjs|y-protocols|lib0)(\/|$)/.test(name) || path.resolve(path.dirname(file), name).startsWith(library + path.sep) || path.resolve(path.dirname(file), name) === library)
        .map((name) => `${path.relative(root, file)}: ${name}`));
    expect(found.sort()).toEqual([
        // The second is `typeof import()`, which is a type
        "app/js/fs/session_hosting.ts: ../session/host.ts", "app/js/fs/session_hosting.ts: ../session/host.ts", "app/js/fs/session_project.ts: ../session/index.ts"
    ]);
    const source = readFileSync(path.join(root, "app/js/fs/session_project.ts"), "utf8");
    expect(source.match(/["']\.\.\/session\/index\.ts["']/g)).toHaveLength(2);
    expect(source.match(/\bimport\("\.\.\/session\/index\.ts"\)/g)).toHaveLength(1);
    expect(source.match(/^import type .* from "\.\.\/session\/index\.ts";$/gm)).toHaveLength(1);
});

it("the built editor starts without the library, Yjs or the rest of the project type", async () => {
    const app = path.join(root, "app");
    const result = await build({
        configFile: false, root: app, base: "./", publicDir: false, logLevel: "silent", plugins: [firstLoad(app)],
        build: { write: false, rollupOptions: { input: path.join(app, "editor.html") } }
    });
    const chunks = new Map([result].flat().flatMap((part) => "output" in part ? part.output : [])
        .flatMap((file) => file.type === "chunk" ? [[file.fileName, file] as const] : []));
    /** What a chunk brings with it at once */
    const reach = (names: string[], seen = new Set<string>()): Set<string> => {
        for (const name of names) {
            if (chunks.has(name) && !seen.has(name)) {
                seen.add(name);
                reach(chunks.get(name)!.imports, seen);
            }
        }
        return seen;
    };
    const modules = (names: Iterable<string>) => [...names].flatMap((name) => chunks.get(name)!.moduleIds).map((id) => path.relative(root, id));
    const late = (id: string) => /node_modules\/(yjs|lib0|y-protocols)\/|^app\/js\/session\/|^app\/js\/fs\/session_(project|fs|store|live|undo|dialog|forget_dialog|join_dialog|list_dialog|indicator|status|disk|cursors|hosting|host_dialog|host_folder|host_status)\.ts/.test(id);
    const entries = [...chunks.values()].filter((chunk) => chunk.isEntry).map((chunk) => chunk.fileName);
    expect(entries).toHaveLength(1);
    const first = reach(entries);
    expect(modules(first)).toContain("app/js/boot.js");
    expect(modules(first).filter(late)).toEqual([]);
    expect(modules(first)).toContain("app/js/shared_session_commands.ts");
    // They are there, in chunks that begin with an import()
    const all = modules(chunks.keys()).filter(late);
    for (const name of ["app/js/session/client.ts", "app/js/fs/session_fs.ts", "app/js/fs/session_join_dialog.ts", "app/js/fs/session_indicator.ts", "app/js/session/host.ts", "app/js/fs/session_hosting.ts", "node_modules/yjs/dist/yjs.mjs"]) {
        expect(all).toContain(name);
    }
    // The library is not even loaded with the project type
    const project = [...chunks.values()].find((chunk) => chunk.moduleIds.some((id) => id.endsWith("/fs/session_project.ts")))!;
    expect(modules(reach([project.fileName])).filter((id) => /node_modules|js\/session\//.test(id))).toEqual([]);
}, 60_000);

it("the licences of the libraries are shipped", () => {
    const shipped = readFileSync(path.join(library, "LICENSES.txt"), "utf8");
    for (const name of ["yjs", "y-protocols", "lib0"]) {
        const folder = path.join(root, "node_modules", name);
        expect(shipped).toContain(`${name} ${JSON.parse(readFileSync(path.join(folder, "package.json"), "utf8")).version}\n`);
        expect(shipped).toContain(readFileSync(path.join(folder, "LICENSE"), "utf8").trim());
    }
    expect(readFileSync(path.join(root, "vite.config.ts"), "utf8")).toContain('"js/session/LICENSES.txt"');
});

it("the library imports itself, Yjs and its helpers only", () => {
    const names = new Set(sources(library).flatMap(imports).filter((name) => !name.startsWith("./")));
    expect([...names].sort()).toEqual(["lib0/decoding", "lib0/encoding", "y-protocols/sync", "yjs"]);
});

it("neither it nor its tests need aceedit", () => {
    const files = [...sources(library), ...sources(path.join(root, "unit")).filter((file) => file.includes("session"))];
    expect(files.flatMap(imports).filter((name) => name.includes("aceedit"))).toEqual([]);
});

it("the library compiles for a worker, which has no page", () => {
    const run = (...files: string[]) => execFileSync(process.execPath, [
        path.join(root, "node_modules/typescript/bin/tsc"), "--ignoreConfig", "--noEmit", "--strict", "--skipLibCheck", "--target", "ES2022",
        "--module", "ESNext", "--moduleResolution", "Bundler", "--allowImportingTsExtensions", "--types", "", "--lib", "ES2022,WebWorker", ...files
    ], { cwd: root, encoding: "utf8", stdio: "pipe" });
    try {
        run(path.join(library, "index.ts"));
    } catch (error) {
        throw new Error((error as { stdout: string }).stdout);
    }
    // The check does find what only a page has
    expect(() => run(path.join(root, "app/js/lib/modal.ts"))).toThrow();
}, 30_000);

it("the versions are those that aceedit uses, exactly", () => {
    const { dependencies } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    // fflate is for zip projects (app/js/zip), not for sessions; listed so that nothing else can slip in
    expect(dependencies).toEqual({ fflate: "0.8.4", lib0: "0.2.120", "y-protocols": "1.0.7", yjs: "13.6.33" });
    const { packages } = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8"));
    // A second copy of Yjs would not recognise the types of the first
    expect(Object.keys(packages).filter((name) => /\/(yjs|lib0)$/.test(name)).sort()).toEqual(["node_modules/lib0", "node_modules/yjs"]);
});
