/**
 * What the dialogs for shared sessions have in common. They are the editor's own
 * (`lib/modal.ts`): style sheets cannot restyle them, no extension reaches them,
 * and only a real click or key press works their buttons.
 */
import { plainLine } from "../lib/command_failure.ts";
import { button, element, openModal, type Colors, type Modal } from "../lib/modal.ts";

const MAX_NAME = 80;

/** A stranger's text on one line, cut short. Insert it as text */
export const strangers = (text: string) => plainLine(text, MAX_NAME);

export const dialogStyle = (c: Colors) => `
h2 { font-size: 16px; }
.body { flex: 1 1 auto; min-height: 0; overflow-y: auto; }
.name { margin: 0 0 2px; font-weight: 600; }
.muted { color: ${c.muted}; }
.bad { color: ${c.bad}; font-weight: 600; }
ul { margin: 0 0 8px; padding-left: 20px; overflow-wrap: anywhere; }
.footer { justify-content: flex-end; }
`;

/** Opens a dialog in the colours of the editor's theme */
export function openDialog(label: string, options: { style?: (colors: Colors) => string; onEscape(): void; onClose(): void }): Modal {
    const config = zed.getService("config");
    return openModal({
        label, dark: config.getEditorTheme(String(config.getPreference("editorTheme")))?.dark ?? true,
        style: (colors) => dialogStyle(colors) + (options.style?.(colors) ?? ""),
        onEscape: options.onEscape, onClose: options.onClose
    });
}

/** Gives the keyboard back to the project picker, or to the editor if that is not open */
export function returnFocus(): void {
    const phrase = document.querySelector<HTMLElement>("#phrase");
    if (phrase) {
        phrase.focus();
    } else {
        zed.getService("editor").getActiveEditor().focus();
    }
}

/** Long enough for a click or key press meant for something else to miss the button */
export const BUTTON_DELAY = 500;

export interface Question {
    title: string;
    about: (Node | string)[];
    /** The button that says yes */
    confirm: string;
    /** Prefix of the ids of the buttons */
    id: string;
    /** Yes deletes something */
    danger?: true;
}

/** Resolves to true only for a yes. "Cancel" has the focus, and is what Escape and a click outside do */
export function askQuestion({ title, about, confirm: label, id, danger }: Question): Promise<boolean> {
    return new Promise((resolve) => {
        let answer = false;
        const modal = openDialog(title, {
            style: (c) => danger ? `#${id}-confirm { color: ${c.bad}; border-color: ${c.bad}; font-weight: 600; }` : "",
            onEscape: () => modal.close(),
            onClose: () => resolve(answer)
        });
        const confirm = button(label, () => {
            answer = true;
            modal.close();
        }, { id: id + "-confirm", disabled: "" });
        setTimeout(() => (confirm.disabled = false), BUTTON_DELAY);
        const cancel = button("Cancel", () => modal.close(), { id: id + "-cancel" });
        modal.dialog.append(
            element("h2", {}, title),
            element("div", { class: "body", id: "about" }, ...about),
            element("div", { class: "footer" }, confirm, cancel));
        modal.dialog.setAttribute("aria-describedby", "about");
        // A press outside the dialog cancels
        modal.dialog.addEventListener("click", (event) => {
            const box = modal.dialog.getBoundingClientRect();
            if (event.isTrusted && event.target === modal.dialog && event.detail > 0 &&
                (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom)) {
                modal.close();
            }
        });
        cancel.focus();
    });
}
