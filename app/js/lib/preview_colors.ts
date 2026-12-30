/**
 * The colours of the preview pane for generated previews (Markdown and the
 * like), taken from the editor theme that is shown. The theme's own colours
 * are kept unless they would be hard to read.
 */
import type { PreviewColors } from "../../sandbox_protocol.ts";

export type Rgb = readonly [number, number, number];

/** WCAG's level AA for text of normal size. */
export const MIN_CONTRAST = 4.5;

const BLACK: Rgb = [0, 0, 0];
const WHITE: Rgb = [255, 255, 255];
/** For a theme whose keywords look like its text. */
const BLUE: Rgb = [66, 139, 202];

function luminance([r, g, b]: Rgb): number {
    const [x, y, z] = [r, g, b].map((value) => {
        const c = value / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * x + 0.7152 * y + 0.0722 * z;
}

export function contrast(one: Rgb, other: Rgb): number {
    const [low, high] = [luminance(one), luminance(other)].sort((a, b) => a - b) as [number, number];
    return (high + 0.05) / (low + 0.05);
}

/** `from` moved towards `to`: 0 is `from`, 1 is `to`. */
function mix(from: Rgb, to: Rgb, amount: number): Rgb {
    return from.map((value, i) => Math.round(value + (to[i]! - value) * amount)) as unknown as Rgb;
}

/** Black or white, whichever reads better on all of `backgrounds`; and by how much. */
function best(backgrounds: Rgb[]): [Rgb, number] {
    const worst = (end: Rgb) => Math.min(...backgrounds.map((background) => contrast(end, background)));
    return worst(WHITE) > worst(BLACK) ? [WHITE, worst(WHITE)] : [BLACK, worst(BLACK)];
}

/** `color`, moved towards black or white only as far as reading it needs. */
function readable(color: Rgb, backgrounds: Rgb[]): Rgb {
    const worst = (c: Rgb) => Math.min(...backgrounds.map((background) => contrast(c, background)));
    const [end] = best(backgrounds);
    let result = color;
    for (let step = 1; step <= 20 && worst(result) < MIN_CONTRAST; step++) {
        result = mix(color, end, step / 20);
    }
    return result;
}

/** A computed colour (`rgb()` or `rgba()`) over `under`; `under` for anything else. */
export function parseColor(value: string, under: Rgb): Rgb {
    const match = /^rgba?\(\s*([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/.exec(value);
    if (!match) {
        return under;
    }
    const color: Rgb = [Number(match[1]), Number(match[2]), Number(match[3])];
    return mix(under, color, match[4] === undefined ? 1 : Number(match[4]));
}

const css = (color: Rgb) => `rgb(${color.join(", ")})`;

/** `accents` are the theme's colours that a link may take, the best first. */
export function previewColors(background: Rgb, foreground: Rgb, accents: Rgb[]): PreviewColors {
    // A shade towards the text; but on a middling background that could leave
    // no colour readable, and then away from it
    let codeBackground = mix(background, foreground, 0.07);
    const [end] = best([background]);
    if (best([background, codeBackground])[1] < MIN_CONTRAST) {
        codeBackground = mix(background, end === WHITE ? BLACK : WHITE, 0.07);
    }
    const backgrounds = [background, codeBackground];
    const text = readable(foreground, backgrounds);
    const apart = (color: Rgb) => Math.hypot(...color.map((value, i) => value - foreground[i]!)) > 50;
    return {
        dark: contrast(background, WHITE) > contrast(background, BLACK),
        background: css(background),
        text: css(text),
        muted: css(readable(mix(foreground, background, 0.3), [background])),
        link: css(readable(accents.find(apart) ?? BLUE, backgrounds)),
        codeBackground: css(codeBackground),
        border: css(mix(background, foreground, 0.25))
    };
}

/**
 * The colours of the theme on the page: its style sheet applies to the body and
 * to what is in it.
 */
export function readPreviewColors(): PreviewColors {
    const probe = document.createElement("div");
    probe.hidden = true;
    const accents = ["ace_keyword", "ace_support ace_function", "ace_constant"].map((name) => {
        const token = probe.appendChild(document.createElement("span"));
        token.className = name;
        return token;
    });
    document.body.appendChild(probe);
    const style = getComputedStyle(document.body);
    const background = parseColor(style.backgroundColor, WHITE);
    const colors = previewColors(background, parseColor(style.color, background),
        accents.map((token) => parseColor(getComputedStyle(token).color, background)));
    probe.remove();
    return colors;
}
