/**
 * One dialog for a task with several steps: questions, each with its buttons,
 * and work that takes a while, with its progress and a Cancel.
 *
 * Names from a zip or a disk are inserted as text only.
 */
import { BUTTON_DELAY, openDialog, returnFocus } from "../fs/session_dialog.ts";
import { button, element, type Modal } from "../lib/modal.ts";
import { Cancelled, describeProgress, type Progress } from "./progress.ts";

/** How often the numbers on the screen follow */
const SHOW_EVERY = 100;

export interface Press<Answer extends string> {
    /** What `ask` resolves to; `zip-` and this is the id of the button */
    readonly answer: Answer;
    readonly label: string;
    /** Has the keyboard at first. The last button has it if none does */
    readonly focus?: true;
    /** Not ready at once, so that a press meant for something else misses it */
    readonly careful?: true;
}

export class WorkDialog {
    private readonly modal: Modal;
    private readonly title = element("h2", { id: "zip-title" });
    private readonly body = element("div", { class: "body", id: "about" });
    private readonly footer = element("div", { class: "footer" });
    private onEscape = () => {};
    /** Also if the browser has closed it by itself */
    private closed = false;

    constructor(label: string) {
        this.modal = openDialog(label, {
            style: () => "progress { width: 100%; } label { display: block; margin-bottom: 4px; font-weight: 600; } #zip-problem:empty { display: none; } " +
                "label.check { display: flex; align-items: center; gap: 6px; margin: 4px 0 8px; font-weight: 400; } input[type=checkbox] { width: auto; margin: 0; } [hidden] { display: none; }",
            onEscape: () => this.onEscape(),
            onClose: () => {
                this.closed = true;
                this.onEscape();
                returnFocus();
            }
        });
        this.modal.dialog.append(this.title, this.body, this.footer);
        this.modal.dialog.setAttribute("aria-describedby", "about");
    }

    /**
     * Shows a question or a result. Resolves to the button that was pressed, or
     * to "close" for Escape. What the browser allows only after a press can be
     * asked for right after it.
     */
    ask<Answer extends string>(heading: string, about: (Node | string)[], presses: readonly Press<Answer>[]): Promise<Answer | "close"> {
        return new Promise((resolve) => {
            if (this.closed) {
                resolve("close");
                return;
            }
            this.onEscape = () => resolve("close");
            this.title.textContent = heading;
            this.body.replaceChildren(element("div", { id: "zip-result", role: "status" },
                ...about.map((part) => typeof part === "string" ? element("p", {}, part) : part)));
            const buttons = presses.map(({ answer, label, careful }) => {
                const press = button(label, () => resolve(answer), { id: "zip-" + answer, ...careful ? { disabled: "" } : {} });
                if (careful) {
                    setTimeout(() => (press.disabled = false), BUTTON_DELAY);
                }
                return press;
            });
            this.footer.replaceChildren(...buttons);
            buttons.at(presses.findIndex(({ focus }) => focus))?.focus();
        });
    }

    /** Asks for a line of text, `first` to begin with, until `problem` has nothing to say about it. `about`: one paragraph, or several. Resolves to null for Cancel */
    askText(heading: string, label: string, confirm: string, about: string | readonly string[], problem: (text: string) => string | null, first = ""): Promise<string | null> {
        return new Promise((resolve) => {
            if (this.closed) {
                resolve(null);
                return;
            }
            const done = (text: string | null) => {
                this.onEscape = () => {};
                resolve(text);
            };
            this.onEscape = () => done(null);
            const input = element("input", {
                id: "zip-text", type: "text", autocomplete: "off", spellcheck: "false", "aria-describedby": "zip-hint zip-problem"
            });
            input.value = first;
            const said = element("p", { id: "zip-problem", class: "bad", role: "alert" }, first && (problem(first) ?? ""));
            const send = () => {
                const text = input.value.trim();
                const wrong = problem(text);
                said.textContent = wrong ?? "";
                if (wrong === null) {
                    done(text);
                } else {
                    input.focus();
                }
            };
            input.addEventListener("keydown", (event) => {
                if (event.key === "Enter" && event.isTrusted && !event.repeat && !event.isComposing) {
                    event.preventDefault();
                    send();
                }
            });
            this.title.textContent = heading;
            this.body.replaceChildren(element("label", { for: "zip-text" }, label), input, said, typeof about === "string" ? element("p", { class: "muted", id: "zip-hint" }, about) :
                    element("div", { id: "zip-hint" }, ...about.map((text) => element("p", { class: "muted" }, text))));
            this.footer.replaceChildren(button(confirm, send, { id: "zip-confirm" }), button("Cancel", () => done(null), { id: "zip-cancel" }));
            input.focus();
        });
    }

    /**
     * Shows a form that the caller has made: `parts`, then `confirm` and Cancel.
     * `send` is called for `confirm`, and for Enter in a field: it says what is
     * wrong and returns false, or returns true, and the form is done. `first`
     * has the keyboard. Resolves to false for Cancel and Escape.
     */
    askForm(heading: string, parts: readonly Node[], confirm: string, send: () => boolean, first: HTMLElement): Promise<boolean> {
        return new Promise((resolve) => {
            if (this.closed) {
                resolve(false);
                return;
            }
            const done = (sent: boolean) => {
                this.onEscape = () => {};
                resolve(sent);
            };
            const trySend = () => {
                if (send()) {
                    done(true);
                }
            };
            this.onEscape = () => done(false);
            const form = element("div", {}, ...parts);
            form.addEventListener("keydown", (event) => {
                const { target } = event;
                if (event.key === "Enter" && event.isTrusted && !event.repeat && !event.isComposing &&
                    target instanceof HTMLInputElement && target.type !== "checkbox") {
                    event.preventDefault();
                    trySend();
                }
            });
            this.title.textContent = heading;
            this.body.replaceChildren(form);
            this.footer.replaceChildren(button(confirm, trySend, { id: "zip-confirm" }), button("Cancel", () => done(false), { id: "zip-cancel" }));
            first.focus();
        });
    }

    /**
     * Shows how far `action` is until it has ended. After Cancel it is told so by
     * `cancelled()`; it is to leave things tidy and reject with `Cancelled`.
     */
    async work<T>(heading: string, note: string, progress: Progress, action: (cancelled: () => boolean) => Promise<T>): Promise<T> {
        if (this.closed) {
            throw new Cancelled();
        }
        let cancelled = false;
        const said = element("p", { id: "zip-progress" });
        const bar = element("progress", { "aria-label": "Files done", max: "1" });
        const stop = () => {
            cancelled = true;
            cancel.disabled = true;
            said.textContent = "Stopping\u2026";
        };
        const cancel = button("Cancel", stop, { id: "zip-cancel" });
        this.onEscape = stop;
        this.title.textContent = heading;
        this.body.replaceChildren(said, bar, element("p", { class: "muted" }, note));
        this.footer.replaceChildren(cancel);
        cancel.focus();
        const show = () => {
            if (!cancelled) {
                said.textContent = describeProgress(progress);
                bar.value = progress.total ? progress.files / progress.total : 0;
            }
        };
        show();
        const timer = setInterval(show, SHOW_EVERY);
        try {
            return await action(() => cancelled);
        } finally {
            clearInterval(timer);
            this.onEscape = () => {};
        }
    }

    close(): void {
        this.modal.close();
    }
}

/** A list of what a question is about */
export const list = (items: readonly string[]) => element("ul", {}, ...items.map((text) => element("li", {}, text)));
/** A sentence that must not be missed */
export const warning = (text: string) => element("p", { class: "bad" }, text);
