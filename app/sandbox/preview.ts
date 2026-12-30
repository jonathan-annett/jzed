/**
 * The page behind the preview pane. It shows HTML made from whatever document
 * is being edited, so all of it is untrusted. It is served from the sandbox
 * origin and has an opaque origin of its own. The content's scripts do not run
 * and nothing is loaded from the network: the content security policy of this
 * page sees to that. Removing the elements below only keeps the console quiet
 * and covers what a policy does not (a "refresh" that navigates).
 */
import { editorOriginFor } from "../deployment.ts";
import { PROTOCOL_VERSION, type FrameReady, type PreviewColors, type PreviewContent, type PreviewLink } from "../sandbox_protocol.ts";

const REMOVED = "script, iframe, frame, frameset, object, embed, applet, portal, base, meta, link, noscript";

/** Parses in a document of its own, where nothing loads or runs. */
function clean(html: string): DocumentFragment {
    const parsed = new DOMParser().parseFromString(html, "text/html");
    parsed.querySelectorAll(REMOVED).forEach((element) => element.remove());
    for (const element of parsed.querySelectorAll("*")) {
        for (const { name } of [...element.attributes]) {
            if (/^on/i.test(name) || name === "srcdoc") {
                element.removeAttribute(name);
            }
        }
    }
    const content = document.createDocumentFragment();
    // Styles may be in the head
    content.append(...parsed.head.childNodes, ...parsed.body.childNodes);
    return content;
}

function show(html: string): void {
    // Replacing the content keeps the scroll position while typing
    document.body.replaceChildren(document.importNode(clean(html), true));
}

/**
 * The colours are variables on the root element; what they colour is in
 * preview.css, in rules that the content's own styles override.
 */
function colour(colors: PreviewColors | null): void {
    const root = document.documentElement;
    root.removeAttribute("data-themed");
    root.removeAttribute("style");
    if (!colors) {
        return;
    }
    const { dark, ...values } = colors;
    root.setAttribute("data-themed", "");
    root.style.colorScheme = dark ? "dark" : "light";
    for (const [name, value] of Object.entries(values)) {
        root.style.setProperty("--preview-" + name, value);
    }
}

/** Links open in a new tab, through the editor, instead of in this frame. */
function followLinks(editor: MessagePort): void {
    document.addEventListener("click", (event) => {
        const link = event.target instanceof Element ? event.target.closest("a[href], area[href]") : null;
        const address = link?.getAttribute("href");
        if (!address || address.startsWith("#")) {
            return;
        }
        event.preventDefault();
        if (event.isTrusted) {
            const message: PreviewLink = { type: "link", url: address };
            editor.postMessage(message);
        }
    });
}

const editorOrigin = editorOriginFor(location.origin);
if (editorOrigin && parent !== window) {
    const channel = new MessageChannel();
    channel.port1.onmessage = (event: MessageEvent<PreviewContent>) => {
        colour(event.data.colors ?? null);
        show(event.data.html);
    };
    followLinks(channel.port1);
    const ready: FrameReady = { type: "jzed-preview-ready", version: PROTOCOL_VERSION };
    parent.postMessage(ready, editorOrigin, [channel.port2]);
}
