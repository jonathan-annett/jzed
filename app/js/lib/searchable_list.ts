/**
 * A list with a box above it that narrows it, for the keyboard first: the box
 * keeps the focus, typing filters, the arrow keys move, Return picks. Space
 * picks too, unless the user is in the middle of typing words into the box.
 *
 * To screen readers it is a combobox with a listbox: the active row is announced
 * although the focus stays in the box.
 */
import { element, type Colors } from "./modal.ts";

/** One row. */
export interface ListItem {
    /** Unique in the list. */
    readonly id: string;
    /** What the words typed into the box are looked for in. */
    readonly search: string;
    /** Rows next to each other with the same group get one heading. */
    readonly group?: string;
    /** For rows that are on or off, or of which one is the current one. */
    readonly checked?: boolean;
    /** The content of the row. */
    readonly content: readonly (Node | string)[];
}

export interface SearchableListOptions {
    readonly label: string;
    readonly placeholder: string;
    /** The user picked this row. */
    onPick(id: string): void;
    /** Another row became active; `null` if none is left. Also called for the first one. */
    onMove?(id: string | null): void;
}

export interface SearchableList {
    /** The box. Focus this. */
    readonly input: HTMLInputElement;
    /** The scrolling list. */
    readonly list: HTMLElement;
    /** Replaces the rows. The active row stays, if it is still there; `active` chooses another. */
    setItems(items: readonly ListItem[], active?: string): void;
}

export const listStyle = (c: Colors) => `
.search { padding: 0 12px 8px; }
[role=listbox] { flex: 1 1 auto; min-height: 60px; overflow-y: auto; overscroll-behavior: contain; border-top: 1px solid ${c.line}; }
.group { padding: 8px 12px 3px; color: ${c.muted}; font-size: 11px; font-weight: bold; }
[role=option] { padding: 6px 12px; border-left: 4px solid transparent; cursor: pointer; overflow-wrap: anywhere; }
[role=option].active { background: ${c.active}; border-left-color: ${c.accent}; }
.empty { padding: 12px; color: ${c.muted}; }
@media (forced-colors: active) { [role=option].active { outline: 2px solid Highlight; outline-offset: -2px; } }
`;

const PAGE = 8;

/** The rows that contain every word of `phrase`, in their order. */
export function matching<T extends { readonly search: string }>(items: readonly T[], phrase: string): T[] {
    const words = phrase.toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter(({ search }) => {
        const text = search.toLowerCase();
        return words.every((word) => text.includes(word));
    });
}

export function searchableList(options: SearchableListOptions): SearchableList {
    const list = element("div", { role: "listbox", id: "list", "aria-label": options.label });
    const input = element("input", {
        type: "text", role: "combobox", "aria-label": options.placeholder, placeholder: options.placeholder,
        "aria-controls": "list", "aria-expanded": "true", "aria-autocomplete": "list",
        autocomplete: "off", autocapitalize: "off", spellcheck: "false"
    });

    let items: readonly ListItem[] = [];
    let shown: ListItem[] = [];
    let rows: HTMLElement[] = [];
    let active: string | null = null;
    /** Whether the last thing the user did was typing, so that Space belongs to it. */
    let typing = false;

    function setActive(id: string | null, scroll = true): void {
        const changed = id !== active;
        active = id;
        input.removeAttribute("aria-activedescendant");
        shown.forEach((item, i) => {
            const row = rows[i]!;
            const isActive = item.id === id;
            row.classList.toggle("active", isActive);
            row.setAttribute("aria-selected", String(isActive));
            if (isActive) {
                input.setAttribute("aria-activedescendant", row.id);
                if (scroll) {
                    // With the first row its heading comes into view, too
                    i === 0 ? list.scrollTo(0, 0) : row.scrollIntoView({ block: "nearest" });
                }
            }
        });
        if (changed) {
            options.onMove?.(id);
        }
    }

    function render(): void {
        const position = list.scrollTop;
        shown = matching(items, input.value);
        rows = shown.map((item, i) => {
            const row = element("div", { role: "option", id: "row" + i, "data-id": item.id }, ...item.content);
            if (item.checked !== undefined) {
                row.setAttribute("aria-checked", String(item.checked));
            }
            row.addEventListener("click", () => {
                typing = false;
                setActive(item.id, false);
                options.onPick(item.id);
            });
            return row;
        });
        const children: HTMLElement[] = [];
        let group: HTMLElement | null = null;
        shown.forEach((item, i) => {
            if (item.group === undefined) {
                children.push(rows[i]!);
                return;
            }
            if (group?.getAttribute("aria-label") !== item.group) {
                group = element("div", { role: "group", "aria-label": item.group },
                    element("div", { class: "group", "aria-hidden": "true" }, item.group));
                children.push(group);
            }
            group.append(rows[i]!);
        });
        list.replaceChildren(...(children.length ? children : [element("div", { class: "empty" }, "Nothing matches.")]));
        list.scrollTop = position;
    }

    function move(by: number): void {
        if (shown.length) {
            const at = shown.findIndex(({ id }) => id === active);
            setActive(shown[Math.min(shown.length - 1, Math.max(0, at + by))]!.id);
        }
    }

    // A press on a row must not take the focus out of the box
    list.addEventListener("mousedown", (event) => event.preventDefault());
    input.addEventListener("input", () => {
        typing = input.value !== "";
        render();
        setActive(shown[0]?.id ?? null);
    });
    input.addEventListener("keydown", (event) => {
        if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) {
            return;
        }
        const step = { ArrowDown: 1, ArrowUp: -1, PageDown: PAGE, PageUp: -PAGE }[event.key];
        if (step !== undefined) {
            typing = false;
            move(step);
        } else if (event.key === "Enter" || (event.key === " " && !typing)) {
            if (active !== null && !event.repeat) {
                options.onPick(active);
            }
        } else {
            return;
        }
        event.preventDefault();
    });

    return {
        input,
        list,
        setItems(next, wanted) {
            items = next;
            render();
            const id = wanted ?? active;
            setActive(shown.some((item) => item.id === id) ? id : shown[0]?.id ?? null, wanted !== undefined);
        }
    };
}
