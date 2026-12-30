/**
 * The cursors of the others in a shared session, drawn in the editor, and what
 * this side tells of its own. All of it is for the screen: nothing here touches a
 * document, its selection, its undo steps or where it is scrolled to.
 *
 * The others send positions in the shared text (`session/awareness.ts`), which
 * move with every edit; `LiveText` knows where they are in the document. They are
 * looked up when they are drawn, as text and document are then the same.
 *
 * Names are a stranger's: they are inserted as text. Of a colour only its number
 * comes from outside.
 */
import type { Ace } from "ace-builds";
import type { AceEditor, ZedSession } from "../../types/ace";
import type { Place } from "../../types/fs";
import type { Awareness, Peer } from "../session/index.ts";
import { UNNAMED } from "./session_status.ts";

/** A classic script of the page */
const { ace } = globalThis as unknown as { ace: { require(name: "ace/range"): { Range: { fromPoints(start: Place, end: Place): Ace.Range } } } };

/** Each can be told from light and dark backgrounds (3:1), and black text can be read on it (4.5:1) */
export const PALETTE = ["#3b82f6", "#e5484d", "#1f9d55", "#c97a12", "#a259f0", "#0f95a3", "#d9489b", "#8a8a1f"] as const;

/** So long a name is shown after its cursor has moved */
const NAME_LASTS = 2_000;
/** So near to a cursor, in pixels, the mouse makes its name visible */
const NEAR = 8;

const STYLE = `
.session-caret, .session-selection { position: absolute; }
.session-caret { width: 2px !important; margin-left: -1px; }
.session-selection { opacity: .28; }
.session-names { position: absolute; top: 0; left: 0; z-index: 5; pointer-events: none; }
.session-name {
    position: absolute; max-width: 240px; padding: 0 4px; border-radius: 2px; overflow: hidden; text-overflow: ellipsis;
    white-space: nowrap; direction: ltr; unicode-bidi: isolate; font: 11px/15px sans-serif; color: #000;
    opacity: 0; transition: opacity .3s;
}
.session-name.shown { opacity: 1; transition: none; }
#session-count { padding: 0 5px; font: 12px sans-serif; }
@media (prefers-reduced-motion: reduce) { .session-name { transition: none; } }
` + PALETTE.map((color, i) => `.session-color-${i} { background: ${color}; }`).join("\n");

/** What ACE hands to a marker that draws itself. Not in its types */
interface Layer {
    element: HTMLElement;
    $padding: number;
    $getTop(row: number, config: LayerConfig): number;
    elt(className: string, css: string): void;
    drawTextMarker(html: unknown, range: Ace.Range, className: string, config: LayerConfig): void;
    drawSingleLineMarker(html: unknown, range: Ace.Range, className: string, config: LayerConfig): void;
}
interface LayerConfig {
    firstRow: number;
    lastRow: number;
    firstRowScreen: number;
    lineHeight: number;
    fontMetrics: { textWidth(row: number, column: number): number };
}

interface Placed {
    peer: Peer;
    head: Place;
    range: Ace.Range;
}
interface Marked {
    /** Null: something has changed since they were looked up */
    placed: Placed[] | null;
    remove(): void;
}
interface Label {
    id: number;
    element: HTMLElement;
    left: number;
    top: number;
    height: number;
}

/** What is used of a session, whether it was joined or is held here */
export interface CursorSession {
    readonly awareness: Awareness;
    on(name: "peers" | "files", listener: () => void): () => void;
}

const before = (a: Place, b: Place) => a.row < b.row || a.row === b.row && a.column < b.column;

export class SessionCursors {
    private readonly marked = new Map<ZedSession, Marked>();
    private readonly names = new Map<HTMLElement, { layer: HTMLElement; labels: Label[] }>();
    /** Whose names are shown because they have moved */
    private readonly moved = new Map<number, { moved: number; timer?: ReturnType<typeof setTimeout> | undefined }>();
    private hovered: number | null = null;
    private followed: ZedSession | null = null;
    private readonly over = new AbortController();

    /** What to undo when no session is shown any more */
    private readonly undo: (() => void)[] = [];

    constructor(private readonly session: CursorSession, private readonly name: () => string) {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(STYLE);
        // After the style sheets of the page
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
        this.undo.push(() => document.adoptedStyleSheets = document.adoptedStyleSheets.filter((other) => other !== sheet));
        const { signal } = this.over;
        const { awareness } = session;
        const editor = zed.getService("editor");
        const eventbus = zed.getService("eventbus");
        const look = () => {
            if (signal.aborted) {
                return;
            }
            this.follow(editor.getActiveSession());
            awareness.changed();
            this.draw();
        };
        // The first also when a document can no longer be edited, as at the end of the session
        // Both are told before the editor is the active one
        const later = () => void setTimeout(look);
        const changed = () => awareness.changed();
        const listen = (name: "switchsession" | "splitswitched" | "configchanged", listener: () => void) => {
            eventbus.on(name, listener);
            this.undo.push(() => eventbus.removeListener(name, listener));
        };
        listen("switchsession", later);
        listen("splitswitched", later);
        listen("configchanged", changed);
        // The second also for every edit, whoever makes it
        this.undo.push(session.on("peers", () => this.draw()), session.on("files", () => this.draw()));
        window.addEventListener("pagehide", () => awareness.hide(), { signal });
        window.addEventListener("pageshow", changed, { signal });
        for (const edit of editor.getEditors(true)) {
            const move = (event: unknown) => this.hover(edit, event as { clientX: number; clientY: number });
            edit.on("mousemove", move);
            this.undo.push(() => edit.off("mousemove", move));
        }
        awareness.show(() => this.view(editor.getActiveSession()));
        look();
    }

    /** Takes everything out of the page again */
    dispose(): void {
        this.over.abort();
        this.undo.splice(0).forEach((undo) => undo());
        this.followed?.selection.off("changeCursor", this.onCursor);
        this.followed?.selection.off("changeSelection", this.onCursor);
        this.followed = null;
        this.moved.forEach(({ timer }) => clearTimeout(timer));
        this.moved.clear();
        [...this.marked.values()].forEach(({ remove }) => remove());
        this.names.forEach(({ layer }) => layer.remove());
        this.names.clear();
    }

    // ---- this side ---------------------------------------------------------------

    /** With several cursors, the one that was made last */
    private view(session: ZedSession) {
        const { live, selection } = session;
        const name = this.name();
        return live?.state !== "live" ? { name } : {
            name, file: live.path.slice(1),
            anchor: live.offset(selection.getSelectionAnchor()), head: live.offset(selection.getSelectionLead())
        };
    }

    private readonly onCursor = () => this.session.awareness.changed();

    private follow(session: ZedSession) {
        if (session !== this.followed) {
            this.followed?.selection.off("changeCursor", this.onCursor);
            this.followed?.selection.off("changeSelection", this.onCursor);
            this.followed = session;
            session.selection.on("changeCursor", this.onCursor);
            session.selection.on("changeSelection", this.onCursor);
        }
    }

    // ---- the others ----------------------------------------------------------------

    /** Draws all again, a moment later, as ACE does */
    private draw(): void {
        const { peers } = this.session.awareness;
        this.noteMoves(peers);
        const shown = new Set<ZedSession>();
        const layers = new Set<HTMLElement>();
        for (const edit of zed.getService("editor").getEditors(true)) {
            const session = edit.getSession() as ZedSession;
            if (session.live?.state === "live" && peers.some(({ file }) => "/" + file === session.live!.path)) {
                shown.add(session);
                layers.add(contentOf(edit));
            }
        }
        for (const [session, { remove }] of this.marked) {
            if (!shown.has(session)) {
                remove();
            }
        }
        for (const [content, { layer }] of this.names) {
            if (!layers.has(content)) {
                layer.remove();
                this.names.delete(content);
            }
        }
        shown.forEach((session) => this.mark(session));
    }

    private noteMoves(peers: Peer[]) {
        for (const { id, moved } of peers) {
            const known = this.moved.get(id);
            if (known?.moved !== moved) {
                clearTimeout(known?.timer);
                this.moved.set(id, {
                    moved, timer: setTimeout(() => {
                        this.moved.set(id, { moved });
                        this.showNames();
                    }, NAME_LASTS)
                });
            }
        }
        for (const [id, { timer }] of this.moved) {
            if (!peers.some((peer) => peer.id === id)) {
                clearTimeout(timer);
                this.moved.delete(id);
            }
        }
    }

    private mark(session: ZedSession) {
        let marked = this.marked.get(session);
        if (!marked) {
            const { id } = session.addDynamicMarker({
                update: (html: unknown, layer: Layer, _: unknown, config: LayerConfig) => this.paint(session, html, layer, config)
            } as unknown as Ace.MarkerLike, true) as unknown as { id: number };
            this.marked.set(session, marked = {
                placed: null,
                remove: () => {
                    this.marked.delete(session);
                    session.removeMarker(id);
                }
            });
        }
        redraw(session, marked);
    }

    private lookUp({ live }: ZedSession): Placed[] {
        const { awareness } = this.session;
        const { Range } = ace.require("ace/range");
        return live?.state !== "live" ? [] : awareness.peers.filter(({ file }) => "/" + file === live.path).flatMap((peer) => {
            const cursor = awareness.cursorOf(peer.id);
            const anchor = cursor && live.place(cursor.anchor);
            const head = cursor && live.place(cursor.head);
            // Not known here yet, or inside a line break
            return !anchor || !head ? [] : { peer, head, range: before(head, anchor) ? Range.fromPoints(head, anchor) : Range.fromPoints(anchor, head) };
        });
    }

    /** Called by ACE for each editor that shows the document, whenever it draws */
    private paint(session: ZedSession, html: unknown, layer: Layer, config: LayerConfig) {
        const marked = this.marked.get(session);
        if (!marked) {
            return;
        }
        marked.placed ??= this.lookUp(session);
        const labels: Omit<Label, "element">[] = [];
        for (const { peer, head, range } of marked.placed) {
            const color = ` session-color-${peer.color}`;
            const visible = range.clipRows(config.firstRow, config.lastRow);
            if (!visible.isEmpty()) {
                const onScreen = visible.toScreenRange(session);
                layer[onScreen.isMultiLine() ? "drawTextMarker" : "drawSingleLineMarker"](html, onScreen, "session-selection" + color, config);
            }
            if (head.row >= config.firstRow && head.row <= config.lastRow) {
                const { row, column } = session.documentToScreenPosition(head.row, head.column);
                const left = layer.$padding + config.fontMetrics.textWidth(row, column);
                const top = layer.$getTop(row, config);
                layer.elt("session-caret" + color, `left:${left}px;top:${top}px;height:${config.lineHeight}px;`);
                labels.push({ id: peer.id, left, top, height: config.lineHeight });
            }
        }
        this.putNames(layer.element.parentElement!, marked.placed, labels);
    }

    // ---- names -------------------------------------------------------------------------

    private putNames(content: HTMLElement, placed: Placed[], places: Omit<Label, "element">[]) {
        let names = this.names.get(content);
        if (!names) {
            const layer = document.createElement("div");
            layer.className = "session-names";
            // The dialog behind the indicator has them for screen readers
            layer.setAttribute("aria-hidden", "true");
            content.append(layer);
            this.names.set(content, names = { layer, labels: [] });
        }
        const old = new Map(names.labels.map((label) => [label.id, label.element]));
        names.labels = places.map((place) => {
            const { peer } = placed.find(({ peer }) => peer.id === place.id)!;
            const element = old.get(place.id) ?? document.createElement("div");
            old.delete(place.id);
            element.textContent = peer.name || UNNAMED;
            element.dataset.color = String(peer.color);
            element.style.left = place.left + "px";
            // Above its line, or under it if that is the first one
            element.style.top = (place.top < place.height ? place.top + place.height : place.top - 15) + "px";
            return { ...place, element };
        });
        old.forEach((element) => element.remove());
        this.showNames();
        for (const { element } of names.labels) {
            if (!element.isConnected) {
                names.layer.append(element);
            }
        }
    }

    private showNames() {
        for (const { labels } of this.names.values()) {
            for (const { id, element } of labels) {
                const shown = id === this.hovered || !!this.moved.get(id)?.timer;
                element.className = `session-name session-color-${element.dataset.color}${shown ? " shown" : ""}`;
            }
        }
    }

    private hover(edit: AceEditor, { clientX, clientY }: { clientX: number; clientY: number }) {
        const names = this.names.get(contentOf(edit));
        if (!names && this.hovered === null) {
            return;
        }
        const box = names?.layer.getBoundingClientRect();
        const near = names?.labels.find(({ left, top, height }) => {
            const [x, y] = [clientX - box!.left - left, clientY - box!.top - top];
            return Math.abs(x) <= NEAR && y >= 0 && y < height;
        })?.id ?? null;
        if (near !== this.hovered) {
            this.hovered = near;
            this.showNames();
        }
    }
}

const contentOf = (edit: AceEditor) => (edit.renderer as unknown as { content: HTMLElement }).content;

function redraw(session: ZedSession, marked: Marked) {
    marked.placed = null;
    (session as unknown as { _signal(name: string): void })._signal("changeFrontMarker");
}
