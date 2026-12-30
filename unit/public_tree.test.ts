/**
 * The working notes of the project are private: `HANDOFF.md`, `ROADMAP.md` and
 * all of `docs/revival/`. The public tree is the same code without them.
 *
 * In every tree: no file outside those notes may name them, since such a line
 * would point at nothing in the public tree, and would say there that the notes
 * exist. A comment has to say the fact itself. The same holds for the names of
 * three documents that are among the notes for now: the description of the
 * session protocol, the one of the bridge to aceedit and the threat model of
 * shared sessions. Code speaks of "the session protocol, section 5.8", with no
 * file name.
 *
 * In the public tree only: the notes are not there. A tree says that it is the
 * public one with a file `PUBLIC-TREE` at the top (its text does not matter).
 * A file, and not a field of `package.json` or a variable of the environment:
 * the private tree then has no file that differs from the public one, so
 * carrying a change across never touches the marker, and the test asks the same
 * on every machine. Without the marker that part is skipped, and says so.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const MARKER = "PUBLIC-TREE";
const isPublic = existsSync(path.join(root, MARKER));

/** The private notes, as paths from the top */
const isPrivate = (file: string) => file === "HANDOFF.md" || file === "ROADMAP.md" || file === "docs/revival" || file.startsWith("docs/revival/");

/** What nothing else may contain: the notes, and three documents among them by their file names */
const NAMES = ["docs/revival", "HANDOFF.md", "ROADMAP.md", "SESSION-PROTOCOL.md", "ACEEDIT-BRIDGE.md", "THREAT-MODEL.md"];

/** Files that may contain them: the path, and why */
const ALLOWED: Record<string, string> = {
    "unit/public_tree.test.ts": "this test, which has to name what it looks for"
};

/** Not in the repository: what is installed, built or left by a test run */
const NOT_OURS = /^(\.git|node_modules|dist(-[a-z]+)?|test-results|playwright-report)$/;

function walk(folder: string): string[] {
    return readdirSync(path.join(root, folder), { withFileTypes: true }).flatMap((entry) => {
        const name = path.posix.join(folder, entry.name);
        if (folder === "" && NOT_OURS.test(entry.name)) {
            return [];
        }
        return entry.isDirectory() ? walk(name) : [name];
    });
}

/**
 * The files of the repository, with those that are new and not added yet (and not ignored);
 * without git (an unpacked archive), every file but what is built or installed
 */
function files(): string[] {
    try {
        return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] })
            .split("\0").filter(Boolean);
    } catch {
        return walk("");
    }
}

const all = files();

test("no file outside the private notes names them", () => {
    // The list is that of the repository, not an empty one
    expect(all).toEqual(expect.arrayContaining(["package.json", "unit/public_tree.test.ts", "app/editor.html"]));
    const found: string[] = [];
    const used = new Set<string>();
    for (const file of all) {
        if (isPrivate(file)) {
            continue;
        }
        const full = path.join(root, file);
        // A submodule is one entry that is a folder; a file may be deleted and not committed yet
        if (!existsSync(full) || !statSync(full).isFile()) {
            continue;
        }
        const bytes = readFileSync(full);
        if (!NAMES.some((name) => bytes.includes(name))) {
            continue;
        }
        if (ALLOWED[file]) {
            used.add(file);
            continue;
        }
        bytes.toString("utf8").split("\n").forEach((line, index) => {
            for (const name of NAMES.filter((name) => line.includes(name))) {
                found.push(`${file}:${index + 1}: ${name}`);
            }
        });
    }
    expect(found, "say the fact in the comment itself, without the name of a private note").toEqual([]);
    // An entry that is not needed any more goes
    expect(Object.keys(ALLOWED).filter((file) => !used.has(file))).toEqual([]);
});

test.skipIf(!isPublic)(`the public tree has none of the private notes${isPublic ? "" : ` (skipped: there is no file ${MARKER} at the top, so this is not the public tree)`}`, () => {
    // Tracked, and on the disk whether tracked or not
    const there = all.filter(isPrivate);
    for (const name of ["HANDOFF.md", "ROADMAP.md", "docs/revival"]) {
        if (existsSync(path.join(root, name)) && !there.some((file) => file === name || file.startsWith(`${name}/`))) {
            there.push(`${name} (on the disk)`);
        }
    }
    expect(there, `remove them, or remove ${MARKER} if this is the private tree`).toEqual([]);
});
