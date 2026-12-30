#!/usr/bin/env node
// Makes the zips in this folder again: the same contents, packed by Info-ZIP
// (`zip`), by Python's zipfile and by fflate, and a few that must be refused.
//
//     node unit/fixtures/zip/make.mjs
//
// Needs `zip` and `python3`. The zips are committed, so the tests do not run this.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { zipSync } from "fflate";

const out = import.meta.dirname;
const work = mkdtempSync(path.join(tmpdir(), "jzed-zip-"));
const project = path.join(work, "project");

const CONTENTS = {
    "README.md": "# A project\n" + "The same line again and again.\n".repeat(50),
    // "-" comes before "/": the whole path is sorted, not folder by folder
    "a-b/x.txt": "x",
    "a/b.txt": "b",
    "data.bin": Uint8Array.from({ length: 1000 }, (_, i) => i * i % 251),
    "empty.txt": "",
    "src/Main.js": "console.log(1);\r\n",
    "src/\u00e9t\u00e9/na\u00efve file.txt": "caf\u00e9\n",
    // U+FF5E comes before U+1F389, though not in the order of UTF-16
    "\uff5e.txt": "wave",
    "\u{1f389} party.txt": "\u{1f389}"
};
for (const [file, content] of Object.entries(CONTENTS)) {
    const target = path.join(project, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
    utimesSync(target, 1e9, 1e9);
}
// A folder without files is in some of the zips, and in no hash
mkdirSync(path.join(project, "nothing here"));

const env = { ...process.env, LC_ALL: "C.UTF-8", TZ: "UTC" };
const zip = (name, ...args) => {
    rmSync(path.join(out, name), { force: true });
    execFileSync("zip", ["-q", ...args.slice(0, 1), path.join(out, name), ...args.slice(1)], { cwd: project, env });
};
const files = Object.keys(CONTENTS);
zip("infozip-folders.zip", "-r", ".");
zip("infozip-stored.zip", "-0DX", ...files.toReversed());
writeFileSync(path.join(out, "fflate.zip"), zipSync(
    Object.fromEntries(files.map((file) => [file, new Uint8Array(readFileSync(path.join(project, file)))])),
    { level: 9, mtime: new Date(2010, 5, 5) }
));
execFileSync("python3", [path.join(out, "make.py"), project, out], { env });

// To be refused
symlinkSync("/etc/passwd", path.join(project, "link.txt"));
zip("link.zip", "-y", "link.txt");
zip("password.zip", "-Psecret", "README.md");
zip("zip64.zip", "-fz", "README.md");
rmSync(work, { recursive: true });
