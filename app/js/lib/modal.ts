/**
 * A dialog over the editor that style sheets from the configuration (themes,
 * `/user.css`, and so possibly an installed package) cannot restyle:
 *
 * - it is in a shadow tree, which selectors of the page do not reach;
 * - the element that holds the tree has `all: initial !important` in its style
 *   attribute, which wins over every rule of a style sheet, so nothing is
 *   inherited either (but for the direction of text, which the dialog sets);
 * - that element is not in `<body>`, and the dialog is in the browser's top
 *   layer: hiding or fading the body does not hide it, and nothing drawn by
 *   the page can be put over it;
 * - it uses only the generic fonts. A style sheet can define a font called
 *   "Monaco" with other letters in it, but not one that replaces `monospace`;
 * - it uses no custom properties: `@property` of any style sheet would apply to
 *   those, too.
 *
 * Extension code runs on another origin and never reaches the page. What it can
 * do, open a prompt through the editor, ends up under the dialog, out of reach
 * until this closes; and no key pressed here gets there.
 *
 * Its colours are one of two fixed sets, for dark and light themes.
 */

/** Marks the element of an open dialog. `trust_ui.js` looks for it: keys then belong to the dialog. */
const MARK = "data-editor-modal";

/**
 * Marks what has the focus because the dialog, or a key, put it there. The
 * browser shows the ring of `:focus-visible` only if the keyboard was used
 * last: a dialog opened by a click would not show which button Enter presses.
 */
const SHOWN = "data-focus-shown";

export interface Colors {
    readonly scheme: "light" | "dark";
    readonly back: string;
    readonly text: string;
    /** Less important text. */
    readonly muted: string;
    readonly line: string;
    /** Behind text that is typed. */
    readonly field: string;
    /** Behind the active row. */
    readonly active: string;
    readonly accent: string;
    /** A warning: text, and what is behind it. */
    readonly warn: string;
    readonly warnBack: string;
    /** Text that says something is wrong. */
    readonly bad: string;
}

/** Every text colour has a contrast of at least 4.5 on each background it is used on. */
export const LIGHT: Colors = {
    scheme: "light", back: "#ffffff", text: "#1a1a1a", muted: "#505050", line: "#b5b5b5", field: "#ffffff",
    active: "#d5e5fb", accent: "#0b57d0", warn: "#3b2a00", warnBack: "#ffe08a", bad: "#a50e0e"
};
export const DARK: Colors = {
    scheme: "dark", back: "#262626", text: "#f0f0f0", muted: "#bdbdbd", line: "#5a5a5a", field: "#161616",
    active: "#2f4a70", accent: "#8ab4f8", warn: "#2b1f00", warnBack: "#ffd35c", bad: "#ffb0a8"
};

/** Shared by everything that is shown in one. */
const baseStyle = (c: Colors) => `
dialog {
    box-sizing: border-box; width: min(640px, calc(100vw - 16px)); max-width: none;
    max-height: min(560px, calc(100dvh - 16px)); margin: max(8px, 6vh) auto auto; padding: 0; overflow: hidden;
    border: 1px solid ${c.line}; border-radius: 6px; box-shadow: 0 6px 30px rgba(0, 0, 0, .45);
    background: ${c.back}; color: ${c.text}; font: 13px/1.45 system-ui, sans-serif;
    color-scheme: ${c.scheme}; direction: ltr;
}
@media (max-height: 640px) { dialog { margin-top: 8px; } }
dialog[open] { display: flex; flex-direction: column; }
dialog::backdrop { background: transparent; }
* { box-sizing: border-box; }
h2 { margin: 0; padding: 10px 12px 6px; font-size: 14px; }
p { margin: 0 0 8px; overflow-wrap: anywhere; }
input {
    width: 100%; padding: 7px 8px; border: 1px solid ${c.line}; border-radius: 4px;
    background: ${c.field}; color: ${c.text}; font: 14px monospace;
}
button {
    min-height: 30px; padding: 4px 12px; border: 1px solid ${c.line}; border-radius: 4px;
    background: ${c.back}; color: ${c.text}; font: inherit; cursor: pointer;
}
button:disabled { opacity: .5; cursor: default; }
:focus-visible, [${SHOWN}]:focus { outline: 2px solid ${c.accent}; outline-offset: 1px; }
.body { flex: none; padding: 0 12px 4px; }
.footer { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 12px; border-top: 1px solid ${c.line}; }
.hint { flex: 1 1 200px; color: ${c.muted}; font-size: 12px; }
@media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; scroll-behavior: auto !important; } }
@media (forced-colors: active) { :focus-visible, [${SHOWN}]:focus { outline-color: Highlight; } }
`;

/** Makes an element. Text only ever becomes text. */
export function element<K extends keyof HTMLElementTagNameMap>(
    tag: K, attributes: Readonly<Record<string, string>> = {}, ...content: (Node | string)[]
): HTMLElementTagNameMap[K] {
    const el = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) {
        el.setAttribute(name, value);
    }
    el.append(...content);
    return el;
}

/** A button that only a real click or key press works, not a script. */
export function button(label: string, onPress: () => void, attributes: Readonly<Record<string, string>> = {}): HTMLButtonElement {
    const el = element("button", { type: "button", ...attributes }, label);
    el.addEventListener("click", (event) => {
        if (event.isTrusted) {
            onPress();
        }
    });
    return el;
}

export interface ModalOptions {
    /** Name of the dialog for screen readers. */
    readonly label: string;
    /** Added to the shared style. */
    readonly style: (colors: Colors) => string;
    readonly dark: boolean;
    /** Escape, or the "back" gesture of a phone. */
    onEscape(): void;
    /** After it was closed, in any way. */
    onClose(): void;
    /**
     * The dialog shows in its own way what has the focus (a menu, by the
     * background of the entry): the ring is left to the browser.
     */
    readonly ownFocus?: boolean;
}

export interface Modal {
    readonly dialog: HTMLDialogElement;
    setDark(dark: boolean): void;
    close(): void;
}

const HOST_STYLE = "all: initial !important; display: contents !important";

/** Everything in the dialog that can have the focus, in order. */
function focusable(dialog: HTMLElement): HTMLElement[] {
    return [...dialog.querySelectorAll<HTMLElement>("input, button")]
        .filter((el) => !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0);
}

/**
 * The key that closed the dialog is still down. A prompt that was opened behind
 * it (`ui.prompt`) would take its release as an answer.
 */
function swallowKeyUp(code: string): void {
    function onKeyUp(event: KeyboardEvent): void {
        if (event.code === code) {
            event.stopImmediatePropagation();
            window.removeEventListener("keyup", onKeyUp, true);
        }
    }
    window.addEventListener("keyup", onKeyUp, true);
}

/** Opens an empty dialog. The caller fills `dialog` and sets the focus. */
export function openModal(options: ModalOptions): Modal {
    const host = element("div", { [MARK]: "", style: HOST_STYLE });
    // Open, so that tests can look inside. Style sheets reach neither kind
    const root = host.attachShadow({ mode: "open" });
    const sheet = new CSSStyleSheet();
    root.adoptedStyleSheets = [sheet];
    const dialog = element("dialog", { "aria-label": options.label });
    root.append(dialog);

    function setDark(dark: boolean): void {
        const colors = dark ? DARK : LIGHT;
        sheet.replaceSync(baseStyle(colors) + options.style(colors));
    }

    let closed = false;
    /** The key that is down, by `code`. */
    let held: string | null = null;
    function close(): void {
        if (!closed) {
            closed = true;
            host.remove();
            if (held !== null) {
                swallowKeyUp(held);
            }
            options.onClose();
        }
    }

    dialog.addEventListener("keyup", () => {
        held = null;
    });
    dialog.addEventListener("keydown", (event) => {
        held = event.code;
        if (event.key === "Escape" && !event.isComposing) {
            event.preventDefault();
            options.onEscape();
        } else if (event.key === "Tab") {
            const all = focusable(dialog);
            const at = all.indexOf(root.activeElement as HTMLElement);
            const next = all[(at + (event.shiftKey ? all.length - 1 : 1)) % all.length];
            event.preventDefault();
            next?.focus();
        } else if (event.repeat && (event.key === "Enter" || event.key === " ") && root.activeElement instanceof HTMLButtonElement) {
            // Still held down from what opened this: it must not press a button
            event.preventDefault();
        }
    });
    if (!options.ownFocus) {
        // A press of the mouse gives the focus before anything else can run
        let byMouse = false;
        dialog.addEventListener("mousedown", () => {
            byMouse = true;
            setTimeout(() => (byMouse = false));
        }, true);
        dialog.addEventListener("focusin", (event) => {
            if (!byMouse && event.target instanceof HTMLElement && event.target !== dialog) {
                event.target.setAttribute(SHOWN, "");
            }
        });
        // Gone with the focus: the mouse may bring it back, and then the browser decides
        dialog.addEventListener("focusout", (event) => {
            (event.target as Element).removeAttribute(SHOWN);
        });
    }
    // The editor and jQuery listen on the document
    for (const type of ["keydown", "keyup", "keypress", "paste", "copy", "cut"]) {
        host.addEventListener(type, (event) => event.stopPropagation());
    }
    dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        options.onEscape();
    });
    // The browser closes it without asking if it was asked twice
    dialog.addEventListener("close", close);

    setDark(options.dark);
    document.documentElement.append(host);
    dialog.showModal();
    return { dialog, setDark, close };
}
