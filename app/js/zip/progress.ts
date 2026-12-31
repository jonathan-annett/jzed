/** How far long work with a project's files is, and the way out of it */
import type { ProjectFile } from "./paths.ts";

export interface Progress {
    phase: keyof typeof PHASES;
    files: number;
    bytes: number;
    total: number;
}

const PHASES = {
    read: "Reading the zip",
    compare: "Comparing with the projects that are here",
    unpack: "Unpacking",
    zip: "Making the zip",
    write: "Writing the zip",
    copy: "Copying",
    check: "Checking what was written",
    list: "Asking GitHub for the list of files",
    fetch: "Fetching from GitHub"
};

export const newProgress = (phase: Progress["phase"]): Progress => ({ phase, files: 0, bytes: 0, total: 0 });

export class Cancelled extends Error {}

/** Throws `Cancelled` if the user has pressed Cancel */
export type Check = () => void;
export const checkOf = (cancelled: () => boolean): Check => () => {
    if (cancelled()) {
        throw new Cancelled();
    }
};

/** What the dialog says about `progress` */
export function describeProgress({ phase, files, bytes, total }: Progress): string {
    if (!total) {
        return PHASES[phase] + "\u2026";
    }
    const number = (value: number) => value.toLocaleString("en");
    return `${PHASES[phase]}: ${number(files)} of ${number(total)} files, ` +
        `${(bytes / 1e6).toLocaleString("en", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`;
}

/** Starts a phase over */
export const startPhase = (progress: Progress, phase: Progress["phase"], total: number) =>
    void Object.assign(progress, { phase, files: 0, bytes: 0, total });

/** Files that count themselves in `progress` when they are read, and stop at a Cancel */
export function counted(files: readonly ProjectFile[], progress: Progress, phase: Progress["phase"], check: Check): ProjectFile[] {
    startPhase(progress, phase, files.length);
    return files.map(({ path, read }) => ({
        path,
        async read() {
            check();
            const bytes = await read();
            check();
            progress.files++;
            progress.bytes += bytes.length;
            return bytes;
        }
    }));
}
