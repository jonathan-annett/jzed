/**
 * A device in a held session has the keyboard for the folder. So there is one way
 * to the holder's library, and this names every file on it:
 *
 *     the command (shared_session_commands.ts) -> the dialog (session_host_dialog.ts)
 *     the list of stored sessions (session_list_dialog.ts), to forget them
 *         -> session_hosting.ts, which asks for the preference -> the library
 *
 * Whoever adds a file here gives something else a way to share a folder.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { build } from "vite";
import { expect, it } from "vitest";
import { firstLoad } from "../scripts/first_load.ts";
import * as joiner from "../app/js/session/index.ts";

const root = path.resolve(import.meta.dirname, "..");
const HOLDER = /(?:^|\/)(?:host|host_[a-z]+|held_session|relay_revoke|session_host_folder)(?:\.ts)?$/;
const isHolder = (file: string) => (file.startsWith("app/js/session/") || file.startsWith("app/js/fs/")) && HOLDER.test(file);
const files = readdirSync(path.join(root, "app"), { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.(ts|js|html|json|css|md)$/.test(entry.name))
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)));

it("the holder's files are known here", () => {
    expect(files.filter(isHolder).sort()).toEqual([
        "app/js/fs/session_host_folder.ts", "app/js/session/held_session.ts", "app/js/session/host.ts", "app/js/session/host_files.ts",
        "app/js/session/host_folder.ts", "app/js/session/host_lock.ts", "app/js/session/host_pairing.ts", "app/js/session/host_share.ts",
        "app/js/session/host_storage.ts", "app/js/session/relay_revoke.ts"
    ]);
});

const importing = (name: RegExp) => files.filter((file) => name.test(readFileSync(path.join(root, file), "utf8"))).sort();
/** Loaded, now or later. A type does not count, as it is gone when it runs */
const loading = (name: string) => files.filter((file) =>
    new RegExp(`(?:from|import\\()\\s*["'][^"']*/${name}\\.ts["']`).test(readFileSync(path.join(root, file), "utf8").replace(/\b(?:import|export) type\s+\{[^}]*\}\s+from\s*["'][^"']+["']/g, ""))).sort();

it("one file of the editor names them, not even for a type any other", () => {
    expect(files.length).toBeGreaterThan(300);
    const names = /(?:from|import|import\()\s*["'][^"']*(?:session_host_folder|held_session|relay_revoke|host_(?:files|folder|lock|pairing|share|storage)|(?<!sandbox)\/host)(?:\.ts)?["']|\b(?:SessionHost|HeldSession|IndexedDbHostStorage)\b/;
    const inSandbox = (file: string) => /^app\/(js\/)?sandbox\//.test(file);
    expect(importing(names).filter((file) => !isHolder(file) && !inSandbox(file))).toEqual(["app/js/fs/session_hosting.ts"]);
    // The sandbox has a `host.ts` of its own, which has nothing to do with it
    expect(importing(/session\/host|SessionHost|HeldSession|session_host/).filter(inSandbox)).toEqual([]);
    expect(importing(names).filter(isHolder).length).toBeGreaterThan(5);
    const source = readFileSync(path.join(root, "app/js/fs/session_hosting.ts"), "utf8");
    expect(source.match(/\bimport\("\.\.\/session\/host\.ts"\)/g)).toHaveLength(2);
    expect(source.match(/typeof import\("\.\.\/session\/host\.ts"\)/g)).toHaveLength(1);
});

it("that file and the dialog are loaded by those who may, and by nobody else", () => {
    expect(loading("session_hosting")).toEqual(["app/js/fs/session_host_dialog.ts", "app/js/fs/session_list_dialog.ts"]);
    expect(loading("session_host_dialog")).toEqual(["app/js/shared_session_commands.ts"]);
    // From the list a session can be forgotten, and not begun
    expect(readFileSync(path.join(root, "app/js/fs/session_list_dialog.ts"), "utf8")).not.toMatch(/startSharing|new Hosting/);
    expect(files.filter((file) => readFileSync(path.join(root, file), "utf8").includes("startSharing"))).toEqual(["app/js/fs/session_host_dialog.ts", "app/js/fs/session_hosting.ts"]);
});

it("it begins only if the preference is on", () => {
    const source = readFileSync(path.join(root, "app/js/fs/session_hosting.ts"), "utf8");
    const start = source.slice(source.indexOf("export async function startSharing"));
    expect(start.slice(start.indexOf("{\n"))).toMatch(/^\{\n {4}if \(!hostingTurnedOn\(\)\) \{\n {8}throw/);
    // There is one call, and it is in there
    expect(source.match(/\.hold\(/g)).toHaveLength(1);
    expect(start).toContain(".hold(");
});

it("the joiner's entrance does not lead to them", () => {
    expect(Object.keys(joiner).filter((name) => /host|held|invit|revoke/i.test(name))).toEqual([]);
});

it("the built editor loads them only with that file, which is not loaded at the start", async () => {
    const app = path.join(root, "app");
    const result = await build({
        configFile: false, root: app, base: "./", publicDir: false, logLevel: "silent", plugins: [firstLoad(app)],
        build: { write: false, rollupOptions: { input: path.join(app, "editor.html") } }
    });
    const chunks = new Map([result].flat().flatMap((part) => "output" in part ? part.output : [])
        .flatMap((file) => file.type === "chunk" ? [[file.fileName, file] as const] : []));
    /** What a chunk brings with it at once */
    const reach = (name: string, seen = new Set<string>()): Set<string> => {
        if (chunks.has(name) && !seen.has(name)) {
            seen.add(name);
            chunks.get(name)!.imports.forEach((other) => reach(other, seen));
        }
        return seen;
    };
    const modules = (names: Iterable<string>) => [...names].flatMap((name) => chunks.get(name)!.moduleIds).map((id) => path.relative(root, id));
    const library = (id: string) => isHolder(id) || /\/session_(hosting|host_dialog)\.ts$/.test(id);
    const entry = [...chunks.values()].find((chunk) => chunk.isEntry)!;
    expect(modules(reach(entry.fileName))).toContain("app/js/fs/session_host_rules.ts");
    expect(modules(reach(entry.fileName)).filter(library)).toEqual([]);
    expect(modules(chunks.keys()).filter(isHolder)).toContain("app/js/session/held_session.ts");
    // Not with the dialog either, but when it has something to ask or to do
    const dialog = [...chunks.values()].find((chunk) => chunk.moduleIds.some((id) => id.endsWith("/session_host_dialog.ts")))!;
    expect(modules(reach(dialog.fileName)).filter(isHolder)).toEqual([]);
}, 60_000);

it("they compile for a worker, which has no page", () => {
    execFileSync(process.execPath, [
        path.join(root, "node_modules/typescript/bin/tsc"), "--ignoreConfig", "--noEmit", "--strict", "--skipLibCheck", "--target", "ES2022",
        "--module", "ESNext", "--moduleResolution", "Bundler", "--allowImportingTsExtensions", "--types", "", "--lib", "ES2022,WebWorker",
        path.join(root, "app/js/session/host.ts")
    ], { cwd: root, encoding: "utf8", stdio: "pipe" });
}, 30_000);

it("the rules that the picker and the commands load from the start import nothing", () => {
    // So they bring no part of the library with them (tests/shared_sessions.spec.ts lets this one file load early)
    const source = readFileSync("app/js/fs/session_host_rules.ts", "utf8");
    expect(source).not.toMatch(/^\s*import\b|\bimport\s*\(|\brequire\s*\(/m);
});
