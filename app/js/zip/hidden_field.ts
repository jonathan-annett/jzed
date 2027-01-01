/**
 * A field whose text is hidden as it is typed, and that a browser does not
 * take for the password of a login.
 *
 * A field of the type "password" hides its text, but a browser then offers to
 * save what was typed as a password, and fills it in later beside another name.
 * So the field is an ordinary text field whose characters are drawn as dots by
 * style. Where a browser cannot do that, it is a password field after all: what
 * is typed is hidden in every case, and never shown for want of the style.
 */

/** Chrome, Safari and Firefox know it by this name */
export const HIDING_PROPERTY = "-webkit-text-security";
export const HIDING_VALUE = "disc";

/** What is used of `CSS` */
export interface CssSupport {
    supports(property: string, value: string): boolean;
}

/** What is used of an `<input>` */
export interface HideableField {
    type: string;
    readonly style: {
        setProperty(property: string, value: string, priority?: string): void;
        getPropertyValue(property: string): string;
    };
}

function cssOfBrowser(): CssSupport | undefined {
    return typeof CSS === "object" && CSS !== null && typeof CSS.supports === "function" ? CSS : undefined;
}

/** Whether this browser draws the characters of a text field as dots when the style says so */
export function hidesByStyle(css: CssSupport | undefined = cssOfBrowser()): boolean {
    try {
        return css !== undefined && css.supports(HIDING_PROPERTY, HIDING_VALUE) === true;
    } catch {
        return false;
    }
}

/**
 * Hides what is typed into `input`, before it is put on the page. Returns how:
 * "style", and the field is a text field; or "password", if the browser does
 * not know the style or did not take it.
 *
 * The style is set on the field itself, with priority: no style sheet takes
 * it away, and it holds while style sheets are switched off.
 */
export function hideTyped(input: HideableField, css: CssSupport | undefined = cssOfBrowser()): "style" | "password" {
    // Until it is known that the style holds
    input.type = "password";
    try {
        if (hidesByStyle(css)) {
            input.style.setProperty(HIDING_PROPERTY, HIDING_VALUE, "important");
            if (input.style.getPropertyValue(HIDING_PROPERTY) === HIDING_VALUE) {
                input.type = "text";
                return "style";
            }
        }
    } catch {
        // A password field then
    }
    input.type = "password";
    return "password";
}
