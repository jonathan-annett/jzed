/**
 * The context menu of the file tree, with the keys of the menu bar
 * (`menu_bar.ts`): Up and Down, Home and End, a first letter, Return or Space,
 * Escape and Tab.
 *
 * It is shown in the dialog of `modal.ts`, so that no style sheet of the
 * configuration can hide it or change what it says, and no key pressed in it
 * reaches the editor. Names of files are a stranger's text: only ever text.
 * Loaded when the first context menu is opened.
 */
import { element, openModal, type Colors } from "./modal.ts";
import type { ContextItem, TreeAction } from "./menu_tree_items.ts";

export { treeMenuItems } from "./menu_tree_items.ts";

export interface ContextMenuOptions {
    /** The name of what the menu is for. */
    readonly title: string;
    readonly items: readonly ContextItem[];
    /** Where its corner should be, in the window. */
    readonly x: number;
    readonly y: number;
    readonly dark: boolean;
    /**
     * After it was closed: with the entry that was chosen, or with nothing.
     * Called within the click or key press that chose it.
     */
    onClose(action?: TreeAction): void;
}

export interface ContextMenu {
    close(): void;
}

const MAX_TITLE = 80;

const style = (c: Colors) => `
dialog {
    position: fixed; margin: 0 !important; width: max-content; min-width: min(180px, calc(100vw - 8px));
    max-width: min(320px, calc(100vw - 8px)); max-height: calc(100vh - 8px); max-height: calc(100dvh - 8px);
    user-select: none; -webkit-user-select: none; -webkit-touch-callout: none;
}
.title {
    flex: none; padding: 5px 12px; border-bottom: 1px solid ${c.line}; color: ${c.muted};
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; unicode-bidi: isolate;
}
[role=menu] { overflow-y: auto; min-height: 0; padding: 4px 0; }
button {
    display: block; width: 100%; border: 0; border-radius: 0; padding: 5px 12px; text-align: left; cursor: default;
}
button:focus { background: ${c.active}; outline: none; }
button:focus-visible { outline: 2px solid ${c.accent}; outline-offset: -2px; }
button[aria-disabled=true] { color: ${c.muted}; }
.reason { display: block; font-size: 11px; font-style: italic; overflow-wrap: anywhere; }
[role=separator] { border-top: 1px solid ${c.line}; margin: 4px 0; }
`;

/** One line of bounded length, without characters that turn the text around. */
function shortName(name: string): string {
    const line = name.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ");
    return line.length > MAX_TITLE ? line.slice(0, MAX_TITLE) + "\u2026" : line;
}

export function openContextMenu(options: ContextMenuOptions): ContextMenu {
    let chosen: TreeAction | undefined;
    /** A click counts only if its press was in the menu: not the end of a long press. */
    let pressed = false;
    const title = shortName(options.title);
    const modal = openModal({
        label: title, style, dark: options.dark, ownFocus: true,
        onEscape: () => close(),
        onClose() {
            window.removeEventListener("blur", close);
            window.removeEventListener("resize", close);
            options.onClose(chosen);
        }
    });
    const { dialog } = modal;
    function close(): void {
        modal.close();
    }

    const list = element("div", { role: "menu", "aria-label": title });
    const entries: HTMLButtonElement[] = [];
    for (const item of options.items) {
        if (!item.action) {
            list.append(element("div", { role: "separator" }));
            continue;
        }
        const label = item.label!;
        const button = element("button", {
            type: "button", role: "menuitem", tabindex: "-1", "data-action": item.action, "aria-label": label
        }, label);
        if (item.reason) {
            const id = "reason-" + item.action;
            button.setAttribute("aria-disabled", "true");
            button.setAttribute("aria-describedby", id);
            button.title = item.reason;
            button.append(element("span", { class: "reason", id }, item.reason));
        }
        button.addEventListener("click", (event) => {
            // detail is 0 for Return and Space
            if (!event.isTrusted || item.reason || (event.detail > 0 && !pressed)) {
                return;
            }
            chosen = item.action;
            close();
        });
        button.addEventListener("pointermove", (event) => {
            if (event.pointerType === "mouse") {
                button.focus();
            }
        });
        entries.push(button);
        list.append(button);
    }
    dialog.append(element("div", { class: "title", "aria-hidden": "true" }, title), list);

    list.addEventListener("keydown", (event) => {
        if (event.ctrlKey || event.metaKey || event.altKey) {
            return;
        }
        const at = entries.indexOf(event.target as HTMLButtonElement);
        const count = entries.length;
        let next: HTMLButtonElement | undefined;
        if (event.key === "ArrowDown") {
            next = entries[(at + 1) % count];
        } else if (event.key === "ArrowUp") {
            next = entries[(at + count - 1) % count];
        } else if (event.key === "Home") {
            next = entries[0];
        } else if (event.key === "End") {
            next = entries[count - 1];
        } else if (event.key === "Tab") {
            event.preventDefault();
            event.stopPropagation();
            close();
            return;
        } else if (event.key.length === 1 && event.key !== " ") {
            const letter = event.key.toLowerCase();
            next = [...entries.slice(at + 1), ...entries.slice(0, at + 1)]
                .find((entry) => entry.getAttribute("aria-label")!.toLowerCase().startsWith(letter));
        } else {
            // Return and Space click the button; Escape is the dialog's
            return;
        }
        event.preventDefault();
        next?.focus();
    });
    // The menu key of Windows asks for the browser's menu when it is let go
    dialog.addEventListener("contextmenu", (event) => event.preventDefault());
    // A dialog that is modal gets the presses and the wheel of all around it
    function outside(event: MouseEvent): boolean {
        const box = dialog.getBoundingClientRect();
        return event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
    }
    dialog.addEventListener("pointerdown", (event) => {
        pressed = true;
        if (outside(event)) {
            event.preventDefault();
            close();
        }
    });
    dialog.addEventListener("wheel", (event) => {
        if (outside(event)) {
            close();
        }
    }, { passive: true });
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);

    const size = dialog.getBoundingClientRect();
    const place = (at: number, length: number, room: number) => Math.max(4, Math.min(at, room - length - 4)) + "px";
    dialog.style.left = place(options.x, size.width, document.documentElement.clientWidth);
    dialog.style.top = place(options.y, size.height, document.documentElement.clientHeight);
    entries[0]?.focus();
    return { close };
}
