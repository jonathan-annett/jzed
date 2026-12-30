/**
 * ACE's files as they are on disk: in the `ace-builds` package, which npm
 * installs at the exact version in `package.json`. `app/ace_files.ts` says
 * which of them the site has.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import { ACE_BUILD, ACE_PACKAGE, aceFile } from "../app/ace_files.ts";

const PACKAGE = path.resolve(import.meta.dirname, "..", ACE_PACKAGE);

/** The file on disk for an address on the site such as `ace/mode-json.js`; null if it is not one of ACE's. */
export function aceSource(address: string): string | null {
    const file = address.startsWith("ace/") ? aceFile(address.slice("ace/".length)) : null;
    return file && path.join(PACKAGE, file);
}

/** Every file of the site's `ace/`: its name there, and where it is on disk. */
export function aceFiles(): [name: string, source: string][] {
    return ["LICENSE", ...readdirSync(path.join(PACKAGE, ACE_BUILD)).sort()].flatMap((name) => {
        const file = aceFile(name);
        return file ? [[name, path.join(PACKAGE, file)] satisfies [string, string]] : [];
    });
}
