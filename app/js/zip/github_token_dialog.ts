/**
 * Where the user gives jZed a token for GitHub, and takes it back: the field
 * that the dialogs share, and the commands "GitHub:Set Token" and
 * "GitHub:Forget Token".
 *
 * What is typed goes from the field to `github_token.ts` and nowhere else. The
 * field is emptied as soon as it has been read, and whenever its dialog step
 * ends. It is never shown, logged or put into a sentence.
 */
import { button, element } from "../lib/modal.ts";
import { showNotice } from "../lib/notices.js";
import { forgetToken, hasToken, setToken } from "./github_token.ts";
import { hideTyped } from "./hidden_field.ts";
import { WorkDialog } from "./work_dialog.ts";

const NOTICE = "github:token";

/** Said beside the field */
export const TOKEN_ABOUT = [
    "Paste a fine-grained personal access token of GitHub (it begins with github_pat_). Make it at GitHub for this one repository only (\u201cOnly select repositories\u201d), " +
        "with the repository permission \u201cContents\u201d, and let it expire in a day to 30 days.",
    "jZed keeps the token in the memory of this tab only, and sends it to api.github.com only. It is never stored, and it is gone when the tab is closed or loaded again."
];
export const HELD = "A token is held in this tab.";
const STAYS_VALID = "At GitHub it stays valid until it expires or you revoke it there (Settings, Developer settings, Personal access tokens, Fine-grained tokens).";

export interface TokenField {
    /** The label, the field and what is said beside it */
    readonly parts: Node[];
    readonly input: HTMLInputElement;
    /** Reads the field, empties it, and holds the token. Returns why not, or null */
    take(): string | null;
    empty(): void;
}

/**
 * The field for a token. Its text is hidden as it is typed, and no browser is asked to remember it.
 *
 * It is not a password field (`hidden_field.ts`), so that with the field for the repository beside it a browser does
 * not see a login, offer to save the token, and fill it in later for another repository. For the same reason nothing
 * of the field says "token", "password" or "user" but the label that the user reads: it has no name, neither field of
 * the dialog is to be completed, and they are in no `<form>`.
 */
export function tokenField(): TokenField {
    const input = element("input", {
        id: "zip-hidden-text", autocomplete: "off", autocapitalize: "off", autocorrect: "off", spellcheck: "false",
        // Password managers that go by these leave the field alone
        "data-1p-ignore": "", "data-lpignore": "true", "data-bwignore": "", "data-form-type": "other",
        "aria-describedby": "zip-hidden-hint zip-problem"
    });
    hideTyped(input);
    const empty = () => {
        input.value = "";
    };
    return {
        parts: [element("label", { for: "zip-hidden-text" }, "Token"), input,
            element("div", { id: "zip-hidden-hint" }, ...TOKEN_ABOUT.map((text) => element("p", { class: "muted" }, text)))],
        input, empty,
        take() {
            const typed = input.value;
            empty();
            return setToken(typed);
        }
    };
}

/** "GitHub:Set Token": asks for a token and holds it, in place of one held before */
export async function setGithubToken(): Promise<void> {
    const dialog = new WorkDialog("GitHub token");
    const field = tokenField();
    try {
        const said = element("p", { id: "zip-problem", class: "bad", role: "alert" });
        const set = await dialog.askForm("Set the GitHub token", [
            ...field.parts.slice(0, 2), said, ...field.parts.slice(2),
            ...hasToken() ? [element("p", { class: "muted", id: "github-token-held" }, HELD + " The new one takes its place.")] : [],
            element("p", { class: "muted" }, "The token is used when you open a repository and say that it is private. Nothing is sent until then.")
        ], "Set token", () => {
            const problem = field.take();
            said.textContent = problem === null ? "" : problem + " The field has been emptied.";
            if (problem !== null) {
                field.input.focus();
            }
            return problem === null;
        }, field.input);
        if (set) {
            showNotice(NOTICE, "A GitHub token is held in this tab, until the tab is closed or loaded again.", undefined, "info");
        }
    } finally {
        field.empty();
        dialog.close();
    }
}

/** "GitHub:Forget Token" */
export function forgetGithubToken(): void {
    showNotice(NOTICE, forgetToken() ? "The GitHub token is forgotten. " + STAYS_VALID : "No GitHub token is held in this tab.", undefined, "info");
}

export interface TokenPart {
    /** The box "It is private (needs a token)", and under it the field, or the sentence that a token is held */
    readonly parts: Node[];
    /** Whether the box is ticked */
    wanted(): boolean;
    /**
     * With the box ticked and no token held: takes the one in the field.
     * Returns why not, and where the keyboard goes then, or null
     */
    take(): { problem: string; focus: HTMLElement } | null;
    empty(): void;
    /** What gets the keyboard if a token is to be typed, or null */
    focus(): HTMLElement | null;
}

/** For the dialog that opens a repository. `ticked`: how the box is at first */
export function tokenPart(ticked: boolean): TokenPart {
    const box = element("input", { id: "github-private", type: "checkbox" });
    box.checked = ticked;
    const field = tokenField();
    const under = element("div", { id: "github-token-part" });
    const show = () => {
        under.hidden = !box.checked;
        if (!box.checked) {
            field.empty();
        }
        under.replaceChildren(...hasToken() ? [
            element("p", { id: "github-token-held" }, HELD + " It is sent to api.github.com to open this repository."),
            button("Forget token", () => {
                forgetToken();
                show();
                field.input.focus();
            }, { id: "github-forget" })
        ] : field.parts);
    };
    box.addEventListener("change", show);
    show();
    return {
        // Without the word "repository", which is the label of the field above: a label names one thing
        parts: [element("label", { class: "check", for: "github-private" }, box, "It is private (needs a token)"), under],
        wanted: () => box.checked,
        take() {
            if (!box.checked || hasToken()) {
                field.empty();
                return null;
            }
            const problem = field.take();
            return problem === null ? null : { problem: problem + " The field has been emptied.", focus: field.input };
        },
        empty: field.empty,
        focus: () => box.checked && !hasToken() ? field.input : null
    };
}
