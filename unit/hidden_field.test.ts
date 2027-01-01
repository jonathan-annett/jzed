/** A field that hides what is typed without being a password field, and what it is where a browser cannot do that */
import { afterEach, describe, expect, it, vi } from "vitest";
import { HIDING_PROPERTY, HIDING_VALUE, hidesByStyle, hideTyped, type CssSupport, type HideableField } from "../app/js/zip/hidden_field.ts";

/** An `<input>` as far as it is used. `takes`: whether it keeps a style that it is given */
function fakeInput(takes = true) {
    const properties = new Map<string, { value: string; priority: string | undefined }>();
    const input: HideableField & { properties: typeof properties } = {
        type: "text",
        properties,
        style: {
            setProperty(property, value, priority) {
                if (takes) {
                    properties.set(property, { value, priority });
                }
            },
            getPropertyValue: (property) => properties.get(property)?.value ?? ""
        }
    };
    return input;
}

const asked: [string, string][] = [];
const css = (answer: boolean): CssSupport => ({
    supports(property, value) {
        asked.push([property, value]);
        return answer;
    }
});

afterEach(() => {
    asked.length = 0;
    vi.unstubAllGlobals();
});

describe("a field that hides what is typed", () => {
    it("is a text field with the style, on the field itself and with priority, where the browser knows the style", () => {
        const input = fakeInput();
        expect(hideTyped(input, css(true))).toBe("style");
        expect(input.type).toBe("text");
        expect(input.properties.get("-webkit-text-security")).toEqual({ value: "disc", priority: "important" });
        expect(asked).toEqual([["-webkit-text-security", "disc"]]);
        expect([HIDING_PROPERTY, HIDING_VALUE]).toEqual(["-webkit-text-security", "disc"]);
    });

    it("is a password field where the browser says that it does not know the style, and gets no style", () => {
        const input = fakeInput();
        expect(hideTyped(input, css(false))).toBe("password");
        expect(input.type).toBe("password");
        expect(input.properties.size).toBe(0);
    });

    it("goes by `CSS.supports` of the browser if nothing else is given", () => {
        vi.stubGlobal("CSS", css(false));
        expect(hidesByStyle()).toBe(false);
        const refused = fakeInput();
        expect(hideTyped(refused)).toBe("password");
        expect(refused.type).toBe("password");

        vi.stubGlobal("CSS", css(true));
        expect(hidesByStyle()).toBe(true);
        const taken = fakeInput();
        expect(hideTyped(taken)).toBe("style");
        expect(taken.type).toBe("text");
    });

    it("is a password field where there is no `CSS` at all, or one without `supports`", () => {
        for (const none of [undefined, null, {}, { supports: "yes" }]) {
            vi.stubGlobal("CSS", none);
            expect(hidesByStyle(), String(none)).toBe(false);
            const input = fakeInput();
            expect(hideTyped(input), String(none)).toBe("password");
            expect(input.type).toBe("password");
        }
    });

    it("is a password field if the browser says yes and the field does not keep the style", () => {
        const input = fakeInput(false);
        expect(hideTyped(input, css(true))).toBe("password");
        expect(input.type).toBe("password");
    });

    it("is a password field if asking or setting throws, or the answer is not exactly true", () => {
        const throwing: CssSupport = {
            supports() {
                throw new Error("no");
            }
        };
        expect(hidesByStyle(throwing)).toBe(false);
        const first = fakeInput();
        expect(hideTyped(first, throwing)).toBe("password");
        expect(first.type).toBe("password");

        const second = fakeInput();
        second.style.setProperty = () => {
            throw new Error("no");
        };
        expect(hideTyped(second, css(true))).toBe("password");
        expect(second.type).toBe("password");

        const third = fakeInput();
        expect(hideTyped(third, { supports: () => "yes" as unknown as boolean })).toBe("password");
        expect(third.type).toBe("password");
    });

    it("is never a text field without the style: whatever it was before, it ends as one of the two", () => {
        for (const takes of [true, false]) {
            for (const answer of [true, false]) {
                const input = fakeInput(takes);
                input.type = "text";
                const how = hideTyped(input, css(answer));
                const styled = input.style.getPropertyValue("-webkit-text-security") === "disc";
                expect(input.type === "password" || (input.type === "text" && styled), `${takes} ${answer}`).toBe(true);
                expect(how).toBe(input.type === "text" ? "style" : "password");
            }
        }
    });
});
