import { describe, expect, it } from "vitest";
import { contrast, MIN_CONTRAST, parseColor, previewColors, type Rgb } from "../app/js/lib/preview_colors.ts";

const rgb = (value: string): Rgb => parseColor(value, [0, 0, 0]);

describe("preview colours", () => {
    it("keeps a theme's colours that read well", () => {
        const colors = previewColors([51, 51, 51], [237, 237, 237], [[150, 203, 254]]);
        expect(colors).toMatchObject({
            dark: true, background: "rgb(51, 51, 51)", text: "rgb(237, 237, 237)", link: "rgb(150, 203, 254)"
        });
    });

    it("makes every colour readable, whatever the theme has", () => {
        const levels = [0, 64, 128, 192, 255];
        const colors: Rgb[] = levels.flatMap((r) => levels.flatMap((g) => levels.map((b): Rgb => [r, g, b])));
        for (const background of colors) {
            for (const foreground of [background, [128, 128, 128], [255, 0, 0]] as Rgb[]) {
                const result = previewColors(background, foreground, [background]);
                for (const [color, on] of [
                    [result.text, result.background], [result.text, result.codeBackground],
                    [result.link, result.background], [result.link, result.codeBackground],
                    [result.muted, result.background]
                ] as const) {
                    expect(contrast(rgb(color), rgb(on)), `${background} ${foreground}`).toBeGreaterThanOrEqual(MIN_CONTRAST);
                }
            }
        }
    });

    it("does not make a link look like the text", () => {
        const colors = previewColors([255, 255, 255], [0, 0, 0], [[0, 0, 0], [170, 13, 145]]);
        expect(colors.link).toBe("rgb(170, 13, 145)");
        expect(previewColors([255, 255, 255], [0, 0, 0], [[0, 0, 0]]).link).not.toBe(colors.text);
    });

    it("reads computed colours", () => {
        expect(parseColor("rgb(1, 2, 3)", [9, 9, 9])).toEqual([1, 2, 3]);
        expect(parseColor("rgba(0, 0, 0, 0.5)", [200, 100, 0])).toEqual([100, 50, 0]);
        expect(parseColor("rgba(0, 0, 0, 0)", [1, 2, 3])).toEqual([1, 2, 3]);
        expect(parseColor("transparent", [1, 2, 3])).toEqual([1, 2, 3]);
    });
});
