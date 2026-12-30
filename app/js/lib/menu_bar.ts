/**
 * The menu bar as a widget, following the menu bar pattern of WAI-ARIA:
 *
 * - on the bar, Left and Right go from menu to menu; Down, Return or Space
 *   open one at its first entry, Up at its last;
 * - in a menu, Up and Down move, Return or Space activates, Right opens a
 *   submenu or goes to the next menu, Left closes a submenu or goes to the
 *   previous menu;
 * - a letter goes to the next entry that begins with it, Home and End to the
 *   first and last;
 * - Escape closes (a submenu: back to its entry) and gives the keyboard back
 *   to where it came from, as do Tab and activating an entry.
 *
 * The entries of a menu are made when it is opened, so that they say what
 * applies to the document that is shown then. Every text is inserted as text.
 */
import type { MenuItem } from "./menu_items.ts";

/** What an entry's command is worth just now; `null`: it has no entry. */
export interface EntryState {
    /** The key to show; none if no binding of the command reaches the page. */
    readonly key?: string | undefined;
    readonly disabled: boolean;
    /** Why it is disabled, where that is not plain to see. */
    readonly reason?: string | undefined;
}

export interface MenuBarContext {
    stateOf(command: string): EntryState | null;
    /** Runs a command. The keyboard is back where it was by now. */
    run(command: string): void;
    /** Gives the keyboard back to `previous`, or to the editor. */
    restoreFocus(previous: HTMLElement | null): void;
    /** False while something else has the page, such as the project picker. */
    enabled(): boolean;
}

export interface MenuBar {
    readonly element: HTMLElement;
    /** Whether the keyboard is in the bar or a menu is open. */
    active(): boolean;
    /** Puts the keyboard on the first menu. */
    enter(): void;
    /** Closes every menu and gives the keyboard back. */
    leave(): void;
    destroy(): void;
}

function make<K extends keyof HTMLElementTagNameMap>(
    tag: K, attributes: Readonly<Record<string, string>> = {}, ...content: (Node | string)[]
): HTMLElementTagNameMap[K] {
    const element = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) {
        element.setAttribute(name, value);
    }
    element.append(...content);
    return element;
}

/** The names of `aria-keyshortcuts`: "Ctrl-Shift-E" is "Control+Shift+E". */
function ariaKey(key: string): string {
    return key.replace(/(Ctrl|Command|Option)(?=[-+])/g, (name) => ({ Ctrl: "Control", Command: "Meta", Option: "Alt" })[name]!)
        .replace(/(?<=\w)-/g, "+");
}

/** The entry, or submenu entry, that an element of the bar belongs to. */
const itemOf = (target: EventTarget | null): HTMLElement | null =>
    target instanceof Element ? target.closest<HTMLElement>("li[data-menu-item]") : null;
const linkOf = (item: Element): HTMLElement => item.querySelector<HTMLElement>(":scope > a")!;
const submenuOf = (item: Element): HTMLElement | null => item.querySelector<HTMLElement>(":scope > ul");
const entriesOf = (list: Element): HTMLElement[] =>
    [...list.querySelectorAll<HTMLElement>(":scope > li[data-menu-item]")];

export function createMenuBar(items: readonly MenuItem[], context: MenuBarContext): MenuBar {
    const root = make("div", { id: "main-menu" });
    const bar = make("ul", { role: "menubar", "aria-label": "Main menu" });
    root.append(bar);
    const data = new WeakMap<HTMLElement, MenuItem>();
    /** Where the keyboard was before it came here. */
    let previous: HTMLElement | null = null;

    function itemFor(item: MenuItem, top: boolean): HTMLElement | null {
        if (!item.name) {
            return make("li", { role: "separator", class: "separator" });
        }
        const link = make("a", { role: "menuitem", tabindex: "-1" }, item.name);
        const li = make("li", { role: "none", "data-menu-item": "" }, link);
        data.set(li, item);
        if (item.command) {
            const state = context.stateOf(item.command);
            if (!state) {
                return null;
            }
            li.dataset.command = item.command;
            if (state.key) {
                link.append(make("span", { class: "key", "aria-hidden": "true" }, state.key));
                link.setAttribute("aria-keyshortcuts", ariaKey(state.key));
            }
            if (state.disabled) {
                link.setAttribute("aria-disabled", "true");
                if (state.reason) {
                    link.title = state.reason;
                }
            }
        }
        if (item.items) {
            li.classList.add(top ? "menu" : "has-children");
            link.setAttribute("aria-haspopup", "menu");
            link.setAttribute("aria-expanded", "false");
            li.append(make("ul", { role: "menu", "aria-label": item.name }));
        }
        return li;
    }

    for (const item of items) {
        bar.append(itemFor(item, true)!);
    }
    const tops = entriesOf(bar);
    // One stop for Tab
    linkOf(tops[0]!).tabIndex = 0;

    function close(item: HTMLElement): void {
        if (!item.classList.contains("open")) {
            return;
        }
        entriesOf(submenuOf(item)!).forEach(close);
        item.classList.remove("open");
        linkOf(item).setAttribute("aria-expanded", "false");
    }

    const closeAll = () => tops.forEach(close);

    /** Keeps a menu on the screen: beneath its entry, or beside the menu it is in. */
    function place(item: HTMLElement, list: HTMLElement): void {
        const entry = item.getBoundingClientRect();
        const width = document.documentElement.clientWidth;
        const height = document.documentElement.clientHeight;
        list.style.maxHeight = "";
        list.style.left = list.style.top = "0px";
        const size = list.getBoundingClientRect();
        let left: number;
        let top: number;
        if (item.parentElement === bar) {
            left = Math.min(entry.left, width - size.width);
            top = entry.bottom;
        } else {
            const parent = item.parentElement!.getBoundingClientRect();
            top = entry.top;
            if (parent.right + size.width <= width) {
                left = parent.right;
            } else if (parent.left - size.width >= 0) {
                left = parent.left - size.width;
            } else {
                // Neither side has room: below the entry, over the rest
                left = width - size.width;
                top = entry.bottom;
            }
            top = Math.max(0, Math.min(top, height - size.height));
        }
        list.style.left = Math.max(0, left) + "px";
        list.style.top = top + "px";
        list.style.maxHeight = Math.max(50, height - top - 2) + "px";
    }

    function open(item: HTMLElement): HTMLElement[] {
        const list = submenuOf(item);
        if (!list) {
            return [];
        }
        entriesOf(item.parentElement!).filter((other) => other !== item).forEach(close);
        if (!item.classList.contains("open")) {
            list.replaceChildren(...data.get(item)!.items!.map((child) => itemFor(child, false)).filter((li) => li !== null));
            item.classList.add("open");
            linkOf(item).setAttribute("aria-expanded", "true");
            place(item, list);
        }
        return entriesOf(list);
    }

    function focus(item: HTMLElement | undefined): void {
        if (!item) {
            return;
        }
        if (item.parentElement === bar) {
            for (const top of tops) {
                linkOf(top).tabIndex = top === item ? 0 : -1;
            }
        }
        linkOf(item).focus();
    }

    function remember(): void {
        const current = document.activeElement;
        if (current instanceof HTMLElement && !root.contains(current)) {
            previous = current;
        }
    }

    function leave(): void {
        closeAll();
        if (root.contains(document.activeElement)) {
            (document.activeElement as HTMLElement).blur();
            context.restoreFocus(previous);
        }
        previous = null;
    }

    function activate(item: HTMLElement, byKey: boolean): void {
        if (linkOf(item).getAttribute("aria-disabled") === "true") {
            return;
        }
        if (submenuOf(item)) {
            const first = open(item)[0];
            focus(byKey ? first : item);
            return;
        }
        const command = item.dataset.command;
        leave();
        if (command) {
            context.run(command);
        }
    }

    /**
     * The key that activated an entry is still down. What the command opens
     * (the file prompt, for one) must not take its release as an answer.
     */
    function swallowKeyUp(code: string): void {
        function onKeyUp(event: KeyboardEvent): void {
            if (event.code === code) {
                event.stopImmediatePropagation();
                event.preventDefault();
                window.removeEventListener("keyup", onKeyUp, true);
            }
        }
        window.addEventListener("keyup", onKeyUp, true);
    }

    /** The next entry after `from` in `list` whose name begins with `letter`. */
    function startingWith(list: HTMLElement[], from: HTMLElement, letter: string): HTMLElement | undefined {
        const at = list.indexOf(from);
        return [...list.slice(at + 1), ...list.slice(0, at + 1)]
            .find((item) => data.get(item)!.name!.toLowerCase().startsWith(letter.toLowerCase()));
    }

    function onKey(event: KeyboardEvent, item: HTMLElement): boolean {
        const list = item.parentElement!;
        const siblings = entriesOf(list);
        const at = siblings.indexOf(item);
        const step = (by: number) => siblings[(at + by + siblings.length) % siblings.length]!;
        const onBar = list === bar;
        /** The entry that the menu `item` is in belongs to */
        const parent = onBar ? null : list.parentElement!;
        /** The menu of the bar that all this is in */
        const top = tops.find((candidate) => candidate.contains(item))!;
        /** To the next or previous menu, which opens if one was open */
        const across = (by: number, into: boolean) => {
            const next = tops[(tops.indexOf(top) + by + tops.length) % tops.length]!;
            const wasOpen = top.classList.contains("open");
            closeAll();
            focus(next);
            if (wasOpen || into) {
                const first = open(next)[0];
                if (into) {
                    focus(first);
                }
            }
        };
        switch (event.key) {
            case "ArrowLeft":
                if (onBar) {
                    across(-1, false);
                } else if (parent!.parentElement === bar) {
                    across(-1, true);
                } else {
                    close(parent!);
                    focus(parent!);
                }
                return true;
            case "ArrowRight":
                if (onBar) {
                    across(1, false);
                } else if (submenuOf(item)) {
                    focus(open(item)[0]);
                } else {
                    across(1, true);
                }
                return true;
            case "ArrowDown":
            case "ArrowUp": {
                const down = event.key === "ArrowDown";
                if (onBar) {
                    const entries = open(item);
                    focus(entries[down ? 0 : entries.length - 1]);
                } else {
                    entries(list);
                    focus(step(down ? 1 : -1));
                }
                return true;
            }
            case "Home":
                focus(siblings[0]);
                return true;
            case "End":
                focus(siblings[siblings.length - 1]);
                return true;
            case "Enter":
            case " ":
                if (!event.repeat) {
                    swallowKeyUp(event.code);
                    activate(item, true);
                }
                return true;
            case "Escape":
                if (parent && parent.parentElement !== bar) {
                    close(parent);
                    focus(parent);
                } else {
                    swallowKeyUp(event.code);
                    leave();
                }
                return true;
            case "Tab":
                leave();
                return true;
        }
        if (event.key.length === 1) {
            const found = startingWith(siblings, item, event.key);
            if (found) {
                // A submenu that was open is left behind
                siblings.forEach(close);
                focus(found);
            }
            return true;
        }
        return false;
    }

    /** Moving within a menu closes a submenu that is left. */
    function entries(list: HTMLElement): void {
        entriesOf(list).forEach(close);
    }

    root.addEventListener("keydown", (event) => {
        const item = itemOf(event.target);
        if (!item || event.ctrlKey || event.metaKey || event.altKey || !context.enabled()) {
            return;
        }
        if (onKey(event, item)) {
            event.preventDefault();
            event.stopPropagation();
        }
    });
    // The keyboard stays where it was until the click says what is meant
    root.addEventListener("mousedown", (event) => event.preventDefault());
    root.addEventListener("click", (event) => {
        const item = itemOf(event.target);
        if (!item || !context.enabled()) {
            return;
        }
        remember();
        if (item.parentElement === bar && item.classList.contains("open")) {
            leave();
        } else if (item.parentElement === bar) {
            closeAll();
            open(item);
            focus(item);
        } else {
            activate(item, false);
        }
    });
    // With a mouse, a menu that is open follows the pointer
    root.addEventListener("pointerover", (event) => {
        const item = itemOf(event.target);
        if (!item || event.pointerType !== "mouse" || !tops.some((top) => top.classList.contains("open"))) {
            return;
        }
        const siblings = entriesOf(item.parentElement!);
        if (submenuOf(item)) {
            if (!item.classList.contains("open")) {
                open(item);
                focus(item);
            }
        } else if (item.parentElement !== bar) {
            siblings.forEach(close);
            focus(item);
        }
    });

    function onPress(event: Event): void {
        if (!root.contains(event.target as Node)) {
            // The click decides where the keyboard goes
            closeAll();
            previous = null;
        }
    }
    document.addEventListener("mousedown", onPress, true);
    root.addEventListener("focusout", (event) => {
        if (!root.contains(event.relatedTarget as Node | null)) {
            closeAll();
        }
    });
    window.addEventListener("resize", closeAll);

    return {
        element: root,
        active: () => root.contains(document.activeElement) || tops.some((top) => top.classList.contains("open")),
        enter() {
            remember();
            closeAll();
            focus(tops[0]);
        },
        leave,
        destroy() {
            document.removeEventListener("mousedown", onPress, true);
            window.removeEventListener("resize", closeAll);
            root.remove();
        }
    };
}
