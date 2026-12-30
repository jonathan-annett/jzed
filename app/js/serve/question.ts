/**
 * The question before a project that is not trusted is served. In a dialog that
 * style sheets of the configuration cannot restyle (lib/modal.ts). "Cancel" has
 * the focus and is what Escape does.
 *
 * What is said about the network is what tests/serve_network.spec.ts found. It
 * must not promise more.
 */
import { button, element, openModal, type Colors } from "../lib/modal.ts";

/** Long enough for a click meant for something else to miss the buttons */
const BUTTON_DELAY = 500;

const style = (c: Colors) => `
h2 { font-size: 16px; }
.body { flex: 1 1 auto; min-height: 0; overflow-y: auto; }
.project { font-weight: 600; }
.choice { margin: 0 0 10px; }
.choice button { font-weight: 600; }
.choice p { margin: 4px 0 0; color: ${c.muted}; }
.footer { justify-content: flex-end; }
`;

/**
 * Resolves to whether the pages get the network, or to `null` if the project is
 * not to be served. "trust": not served either, the user wants to be asked
 * whether to trust it. Offered only with `canTrust`; nothing is trusted here.
 */
export function askToServe(project: string, canTrust: boolean): Promise<{ readonly network: boolean } | "trust" | null> {
    const config = zed.getService("config");
    const theme = config.getEditorTheme(String(config.getPreference("editorTheme")));
    return new Promise((resolve) => {
        let answer: { network: boolean } | "trust" | null = null;
        const modal = openModal({
            label: "Serve a project you have not trusted?", style, dark: theme?.dark ?? true,
            onEscape: () => modal.close(),
            onClose() {
                zed.getService("editor").getActiveEditor().focus();
                resolve(answer);
            }
        });
        /** Closes with this answer, but not at once */
        const delayed = (id: string, name: string, value: typeof answer, describedBy: string) => {
            const press = button(name, () => {
                answer = value;
                modal.close();
            }, { id, "aria-describedby": describedBy, disabled: "" });
            setTimeout(() => (press.disabled = false), BUTTON_DELAY);
            return press;
        };
        const choice = (id: string, name: string, network: boolean, text: string) =>
            element("div", { class: "choice" }, delayed(id, name, { network }, id + "-text"), element("p", { id: id + "-text" }, text));
        const cancel = button("Cancel", () => modal.close(), { id: "cancel" });
        modal.dialog.append(
            element("h2", {}, "Serve a project you have not trusted?"),
            element("div", { class: "body" },
                element("div", { id: "about" },
                    element("p", { class: "project" }, project),
                    element("p", {}, "Its pages run their own code in your browser. That code can read every file in this project " +
                        "and, with network access, send them anywhere. It cannot reach the editor or your other projects.")),
                choice("with-network", "Serve with network", true, "For sites that load fonts, libraries or data from elsewhere."),
                choice("without-network", "Serve, blocking most network access", false,
                    "Stops ordinary requests. A page built to get data out can still do it.")),
            element("div", { class: "footer" },
                element("span", { class: "hint", id: "trust-text" }, "Serving does not make the project trusted." +
                    (canTrust ? " Trusting it is a separate step: you are asked first, and nothing is served." : "")),
                ...(canTrust ? [delayed("trust", "Trust this project...", "trust", "trust-text")] : []), cancel));
        modal.dialog.setAttribute("aria-describedby", "about");
        cancel.focus();
    });
}
