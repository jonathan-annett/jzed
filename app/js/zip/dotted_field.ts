/**
 * A text field that never holds what is typed into it. It shows one dot for
 * each character, and the dots are its text: there is nothing else in it that
 * a browser could save, complete, copy or read out.
 *
 * What is typed, pasted or dropped is taken from the event (`beforeinput`),
 * which is then cancelled, so the browser puts none of it into the field. It is
 * kept in a variable here. What takes characters away only takes dots: the
 * browser does that by itself, and the variable follows.
 *
 * Some text cannot be stopped: what an input method is composing, and what a
 * browser or an extension fills in. That is taken out of the field in the
 * `input` event that tells of it, before the page is drawn again.
 *
 * Nothing here returns the text. It goes to the function that the field was
 * made with, and nowhere else.
 */

export const DOT = "\u2022";

/** What was typed, and where the caret is in it. A position counts as in the field: in UTF-16 units, a dot for each */
export interface Typed {
    readonly text: string;
    readonly caret: number;
}

/** `text` with `insert` in place of what is between `start` and `end`. As in any field of one line, line breaks at the end go and others become spaces */
export function insertInto(text: string, start: number, end: number, insert: string): Typed {
    const line = insert.replace(/[\r\n]+$/, "").replace(/\r\n|[\r\n]/g, " ");
    return { text: text.slice(0, start) + line + text.slice(end), caret: start + line.length };
}

/**
 * After the browser has changed the field by itself: the field had a dot for
 * each character of `text`, and now has `shown`, with the caret at `caret`.
 * The dots at both ends stand for what they stood for, the rest is new.
 */
export function followField(text: string, shown: string, caret: number): Typed {
    let after = 0;
    while (after < shown.length - caret && after < text.length && shown.at(-1 - after) === DOT) {
        after++;
    }
    let before = 0;
    while (before < shown.length - after && before < caret && before < text.length - after && shown[before] === DOT) {
        before++;
    }
    return { text: text.slice(0, before) + shown.slice(before, shown.length - after) + text.slice(text.length - after), caret };
}

/** The last that an input method put into the text while composing, and where it begins */
export interface Composed {
    readonly start: number;
    readonly text: string;
}

/**
 * Where `data` of an input method belongs, with the caret at `at`. Taking the
 * text out of the field ends the composing, but an input method may not notice:
 * it then sends all of its text again ("a", "ab", "abc"), which takes the place
 * of what it sent before. One that noticed sends only what is new ("a", "b",
 * "c"). `whole`: the same text again is the end of the composing, not a letter twice.
 */
export function composedFrom(before: Composed | null, at: number, data: string, whole = false): number {
    const again = before !== null && before.start + before.text.length === at &&
        (data === before.text ? whole : data.startsWith(before.text) || before.text.startsWith(data));
    return again ? before.start : at;
}

export interface DottedField<Result> {
    /** Empties the field, and gives what was typed to the function that the field was made with */
    take(): Result;
    empty(): void;
}

/** Makes `input`, an empty text field, show dots only. `receive` gets what was typed when it is taken */
export function dottedField<Result>(input: HTMLInputElement, receive: (typed: string) => Result): DottedField<Result> {
    let text = "";
    let composed: Composed | null = null;

    function show(typed: Typed): void {
        text = typed.text;
        const dots = DOT.repeat(text.length);
        if (input.value !== dots) {
            input.value = dots;
        }
        // Also if there are as many dots as before: other characters may have taken the place of the selected ones
        input.setSelectionRange(typed.caret, typed.caret);
        if (typed.caret === dots.length) {
            // The browser does so itself only for what it has typed
            input.scrollLeft = input.scrollWidth;
        }
    }
    const caret = () => input.selectionEnd ?? input.value.length;

    input.addEventListener("beforeinput", (event) => {
        if (event.inputType.startsWith("history")) {
            // The steps that the browser remembers are not those of the text
            event.preventDefault();
        } else if (event.inputType.startsWith("insert") && event.cancelable) {
            event.preventDefault();
            const insert = event.data ?? event.dataTransfer?.getData("text/plain") ?? "";
            if (insert) {
                const start = input.selectionStart ?? text.length;
                const end = caret();
                show(insertInto(text, start === end ? composedFrom(composed, start, insert, true) : start, end, insert));
            }
            composed = null;
        }
    });
    input.addEventListener("input", (event) => {
        const typed = followField(text, input.value, caret());
        const data = event instanceof InputEvent && event.inputType === "insertCompositionText" ? event.data : null;
        const at = typed.caret - (data?.length ?? 0);
        if (data && typed.text.slice(0, typed.caret).endsWith(data)) {
            const start = composedFrom(composed, at, data);
            composed = { start, text: data };
            show({ text: typed.text.slice(0, start) + typed.text.slice(at), caret: start + data.length });
        } else {
            composed = null;
            show(typed);
        }
    });
    input.addEventListener("compositionend", () => composed = null);
    input.addEventListener("keydown", (event) => {
        // The editor's own "Select all" has this key in a dialog, and the browser then does nothing with it
        const control = /mac/i.test(navigator.platform) ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
        if (control && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "a") {
            event.preventDefault();
            input.select();
        }
    });
    // There are only dots to copy or to drag: what is on the clipboard stays
    for (const type of ["copy", "cut", "dragstart"]) {
        input.addEventListener(type, (event) => event.preventDefault());
    }

    const empty = () => {
        text = "";
        composed = null;
        input.value = "";
    };
    return {
        empty,
        take() {
            const typed = text;
            empty();
            return receive(typed);
        }
    };
}
