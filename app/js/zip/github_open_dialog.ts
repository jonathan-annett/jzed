/**
 * "GitHub Repository": asks which one, says where its files go, fetches them
 * with a count and a Cancel, and opens the project that they make. A fetch
 * that fails or is cancelled leaves nothing behind.
 *
 * Names in the sentences come from GitHub. They are inserted as text only.
 */
import { markZipsKept } from "../fs/zip_address.ts";
import { describeError } from "../lib/notices.js";
import { ZipError } from "./errors.ts";
import { askToKeep, checkRoom } from "./keep.ts";
import { Cancelled, newProgress } from "./progress.ts";
import { goTo, markUnpacked, projectStore, projectTitle } from "./project.ts";
import { list, WorkDialog } from "./work_dialog.ts";
import { addressProblem, addressText, parseAddress, type RepositoryAddress } from "./github_address.ts";
import { GithubError, shown } from "./github_errors.ts";
import type { Fetcher } from "./github_fetch.ts";
import type { LeftOut } from "./github_listing.ts";
import { makeFromGithub, type MadeProject } from "./github_make.ts";

const TITLE = "Open a GitHub repository";
/** Said before anything is fetched */
const ABOUT = [
    "Write owner/name, owner/name@branch, or paste the repository's address, such as https://github.com/owner/name.",
    "The files are fetched from GitHub by this browser. They are kept inside this browser, for this site: not in a folder on your disk, and they are not sent anywhere else.",
    "Nothing can be saved back to GitHub from here yet.",
    "Only public repositories can be opened. jZed does not sign in to GitHub."
];
/** Most names that are listed of what was left out */
const MAX_LISTED = 20;

/** The browser's own `fetch`. It gets nothing but the address and the options: see `github_fetch.ts` */
const fetcher: Fetcher = (url, init) => fetch(url, init);

/** Fetches into the store of this browser, and notes what the rest of the editor needs to know */
async function fetchProject(address: RepositoryAddress, progress: ReturnType<typeof newProgress>, cancelled: () => boolean): Promise<MadeProject> {
    try {
        const store = await projectStore();
        let answered: Promise<void> = Promise.resolve();
        const made = await makeFromGithub(store, address, {
            fetcher, progress, cancelled,
            async beforeFiles(bytes) {
                await checkRoom(bytes);
                // Before anything is written, so that the next start tidies up if this is interrupted
                markZipsKept(true);
                answered = askToKeep();
            }
        });
        markUnpacked(made.record.id);
        await answered;
        return made;
    } catch (error) {
        const store = await projectStore().catch(() => null);
        if (await store?.isEmpty().catch(() => false)) {
            markZipsKept(false);
        }
        throw error;
    }
}

const KINDS = { link: "link", submodule: "submodule", reserved: "a name that jZed does not keep" } as const;

/** What was left out, as sentences and a list */
function leftOutNote(leftOut: readonly LeftOut[]): (Node | string)[] {
    if (!leftOut.length) {
        return [];
    }
    const names = leftOut.slice(0, MAX_LISTED).map(({ path, kind }) => `${shown(path)} (${KINDS[kind]})`);
    if (leftOut.length > MAX_LISTED) {
        names.push(`and ${(leftOut.length - MAX_LISTED).toLocaleString("en")} more`);
    }
    return [leftOut.length === 1 ? "One thing in the repository is not in the project: jZed leaves out links to other files and submodules (other repositories inside this one)." :
        `${leftOut.length.toLocaleString("en")} things in the repository are not in the project: jZed leaves out links to other files and submodules (other repositories inside this one).`,
    list(names)];
}

/** Resolves when the dialog is closed; the page may be on its way to the project then */
export async function openGithubRepository(): Promise<void> {
    const dialog = new WorkDialog(TITLE);
    try {
        await open(dialog);
    } finally {
        dialog.close();
    }
}

async function open(dialog: WorkDialog): Promise<void> {
    let typed = "";
    for (;;) {
        const text = await dialog.askText(TITLE, "Repository", "Open", ABOUT, addressProblem, typed);
        if (text === null) {
            return;
        }
        typed = text;
        const parsed = parseAddress(text);
        if ("problem" in parsed) {
            continue;
        }
        const name = addressText(parsed.address);
        try {
            const progress = newProgress("list");
            const { record, leftOut } = await dialog.work("Opening " + name,
                "The files are fetched from GitHub and go into the browser's private storage on this computer.",
                progress, (cancelled) => fetchProject(parsed.address, progress, cancelled));
            const here = zed.getService("fs").isEmpty;
            if (here && !leftOut.length) {
                await goTo(record);
                return;
            }
            const answer = await dialog.ask(projectTitle(record), [
                "The repository is fetched." + (here ? "" : " A project is open in this tab, so it gets a tab of its own."),
                ...leftOutNote(leftOut)
            ], here ? [{ answer: "open", label: "Open the project", focus: true }] :
                [{ answer: "open", label: "Open in a new tab", focus: true }, { answer: "close", label: "Not now" }]);
            // On the picker the project is opened also after Escape: it is made, and the picker would only list it
            if (answer === "open" || here) {
                await goTo(record);
            }
            return;
        } catch (error) {
            if (error instanceof Cancelled) {
                return;
            }
            const known = error instanceof GithubError || error instanceof ZipError;
            if (!known) {
                console.error("Could not open a repository from GitHub:", error);
            }
            const answer = await dialog.ask(name + " was not opened", [(known ? error.message : describeError(error)) + " Nothing of it was kept."],
                [{ answer: "again", label: "Change the address" }, { answer: "close", label: "Close", focus: true }]);
            if (answer !== "again") {
                return;
            }
        }
    }
}
