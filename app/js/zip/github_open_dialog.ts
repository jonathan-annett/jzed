/**
 * "GitHub Repository": asks which one, says where its files go, fetches them
 * with a count and a Cancel, and opens the project that they make. A fetch
 * that fails or is cancelled leaves nothing behind.
 *
 * A private repository needs a token (`github_token.ts`). The token is used
 * only if the user ticks "It is private (needs a token)": a repository that is
 * opened without the tick is asked for exactly as if no token were held.
 *
 * Names in the sentences come from GitHub. They are inserted as text only.
 */
import { markZipsKept } from "../fs/zip_address.ts";
import { describeError } from "../lib/notices.js";
import { ZipError } from "./errors.ts";
import { askToKeep, checkRoom } from "./keep.ts";
import { Cancelled, newProgress } from "./progress.ts";
import { goTo, markUnpacked, projectStore, projectTitle } from "./project.ts";
import { element } from "../lib/modal.ts";
import { list, WorkDialog } from "./work_dialog.ts";
import { addressProblem, addressText, parseAddress, type RepositoryAddress } from "./github_address.ts";
import { GithubError, shown } from "./github_errors.ts";
import type { Fetcher } from "./github_fetch.ts";
import type { LeftOut } from "./github_listing.ts";
import { makeFromGithub, type MadeProject } from "./github_make.ts";
import { hasToken, looksLikeToken, tokenFetcher } from "./github_token.ts";
import { tokenPart } from "./github_token_dialog.ts";

const TITLE = "Open a GitHub repository";
/** Said before anything is fetched */
const ABOUT = [
    "Write owner/name, owner/name@branch, or paste the repository's address, such as https://github.com/owner/name.",
    "The files are fetched from GitHub by this browser. They are kept inside this browser, for this site: not in a folder on your disk, and they are not sent anywhere else.",
    "Nothing can be saved back to GitHub from here yet.",
    "A public repository is opened without a token. jZed does not sign in to GitHub: a private repository needs a token that you make there."
];
const PRIVATE_HINT = " To open a private repository, tick \u201cIt is private (needs a token)\u201d and give a token.";
/** Most names that are listed of what was left out */
const MAX_LISTED = 20;

/** The browser's own `fetch`. It gets nothing but the address and the options: see `github_fetch.ts` */
const fetcher: Fetcher = (url, init) => fetch(url, init);
/** The same with the token, to api.github.com only: see `github_token.ts` */
const withToken = tokenFetcher(fetcher);

/** Fetches into the store of this browser, and notes what the rest of the editor needs to know. `isPrivate`: with the token */
async function fetchProject(address: RepositoryAddress, isPrivate: boolean, progress: ReturnType<typeof newProgress>, cancelled: () => boolean): Promise<MadeProject> {
    try {
        const store = await projectStore();
        let answered: Promise<void> = Promise.resolve();
        const made = await makeFromGithub(store, address, {
            ...isPrivate ? { fetcher: withToken, withToken: true } : { fetcher }, progress, cancelled,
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

/** Why what is typed for the repository cannot be used, or null */
function repositoryProblem(typed: string): string | null {
    // It would end up in the project's record, and on the screen
    return looksLikeToken(typed) ? "This looks like a token, not a repository. It has been removed from this field: a token goes into the field under \u201cIt is private (needs a token)\u201d." :
        addressProblem(typed);
}

/** Asks for the repository, and whether it is private; then a token is held. Resolves to null for Cancel */
async function askWhich(dialog: WorkDialog, typed: string, ticked: boolean): Promise<{ text: string; isPrivate: boolean } | null> {
    const input = element("input", { id: "zip-text", type: "text", autocomplete: "off", spellcheck: "false", "aria-describedby": "zip-hint zip-problem" });
    input.value = typed;
    const said = element("p", { id: "zip-problem", class: "bad", role: "alert" }, typed && (repositoryProblem(typed) ?? ""));
    const token = tokenPart(ticked);
    try {
        const sent = await dialog.askForm(TITLE, [
            element("label", { for: "zip-text" }, "Repository"), input, said,
            element("div", { id: "zip-hint" }, ...ABOUT.map((text) => element("p", { class: "muted" }, text))),
            ...token.parts
        ], "Open", () => {
            const text = input.value.trim();
            const wrong = repositoryProblem(text);
            if (wrong !== null) {
                if (looksLikeToken(text)) {
                    input.value = "";
                }
                said.textContent = wrong;
                input.focus();
                return false;
            }
            const refused = token.take();
            said.textContent = refused?.problem ?? "";
            refused?.focus.focus();
            return refused === null;
        }, typed && ticked ? token.focus() ?? input : input);
        return sent ? { text: input.value.trim(), isPrivate: token.wanted() } : null;
    } finally {
        token.empty();
    }
}

async function open(dialog: WorkDialog): Promise<void> {
    let typed = "";
    let ticked = false;
    for (;;) {
        const which = await askWhich(dialog, typed, ticked);
        if (which === null) {
            return;
        }
        typed = which.text;
        ticked = which.isPrivate;
        const { isPrivate } = which;
        const parsed = parseAddress(typed);
        if ("problem" in parsed) {
            continue;
        }
        const name = addressText(parsed.address);
        try {
            const progress = newProgress("list");
            const { record, leftOut } = await dialog.work("Opening " + name,
                "The files are fetched from GitHub and go into the browser's private storage on this computer.",
                progress, (cancelled) => fetchProject(parsed.address, isPrivate, progress, cancelled));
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
            const code = error instanceof GithubError ? error.code : null;
            // Without a token GitHub answers for a private repository as for one that is not there
            const hint = code === "not-found" && !isPrivate ? (hasToken() ? " A token is held in this tab, but it was not used." : "") + PRIVATE_HINT : "";
            const tokenGone = isPrivate && !hasToken();
            const answer = await dialog.ask(name + " was not opened", [(known ? error.message : describeError(error)) + hint + " Nothing of it was kept."],
                [{ answer: "again", label: tokenGone ? "Give a new token" : "Change the address" }, { answer: "close", label: "Close", focus: true }]);
            if (answer !== "again") {
                return;
            }
        }
    }
}
