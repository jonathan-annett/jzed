/**
 * The sign of an open browser project in the bar with the file names, and the text
 * about where its files are, which has to be acknowledged once for each project.
 */
import { openDialog, returnFocus } from "../fs/session_dialog.ts";
import { zipMarker } from "../fs/zip_address.ts";
import { button, element } from "../lib/modal.ts";
import { describeError, showNotice } from "../lib/notices.js";
import { keepSentence } from "./keep.ts";
import { isGone, kindOf, openedProject, originOf, projectTitle, refreshOpened, removeFromRecent, setReadOnly } from "./project.ts";
import { isChanged, isReadOnly, type ProjectRecord } from "./store.ts";

const SEEN = "seen";

const about = ({ hasZip, source }: ProjectRecord) => [
    "The files of this project are on this computer, inside the browser's private storage for this site.",
    "That is not a folder that you can open in a file manager.",
    "jZed does not send them anywhere.",
    "They are removed if you clear this site's data in the browser.",
    keepSentence(hasZip),
    hasZip ? "Your changes are not in the zip file until you choose \u201cSave Zip\u201d. Closing this tab writes nothing to it." :
        "They do not follow you to another browser or computer. To take them out, choose \u201cDownload as Zip\u201d or \u201cConvert to Local Folder\u201d.",
    ...source.kind === "github" ? ["They are a copy of what was on GitHub when they were fetched. Nothing that you change here is saved back to GitHub."] : [],
    ...source.kind === "github" && source.private === true ? ["They came from a private repository. The token that they were fetched with is not kept with them, " +
        "and a zip or a folder that you make of them holds the files only."] : []
];

/** Whether the user has the project as it is now */
function stateOf(record: ProjectRecord): string {
    if (!record.hasZip && record.saved === null) {
        return "You have not downloaded this project yet.";
    }
    return (isChanged(record) ? "Changed" : "Not changed") + (!record.hasZip ? " since you downloaded it as a zip." :
        record.saved === null ? " since the zip was opened." : " since the zip was saved.");
}

/** The sign, and its colour */
function signOf(record: ProjectRecord): [string, "good" | "some" | "plain"] {
    const readOnly = isReadOnly(record);
    if (!record.hasZip) {
        return ["Browser project" + (readOnly ? ": read only" : ""), "plain"];
    }
    const [state, tone] = isChanged(record) ? ["changed", "some"] as const : [record.saved === null ? "not changed" : "saved", "good"] as const;
    return [`Zip project: ${state}${readOnly ? ", read only" : ""}`, tone];
}

/** Said beside the box that makes the project read only */
const READ_ONLY_ABOUT = "While this is ticked, nothing in the project can be changed: the editors take no typing, and no file is saved, " +
    "made, renamed or deleted. Reading, searching, checking, the preview, serving the project, a zip of it and a copy into a folder all still work. " +
    "Untick it at any time to change files again.";

/** Shows the present state in the dialog, if it is open */
let updateDialog = () => {};

export function showZipIndicator(): void {
    const project = openedProject();
    const bar = document.getElementById("pathbar-wrapper");
    if (!project || !bar || document.getElementById("zip-status")) {
        return;
    }
    const press = element("button", { type: "button", title: "Where the files of this project are" });
    press.addEventListener("click", () => showAbout(false));
    const holder = element("div", { id: "zip-status", role: "status" }, press);
    bar.classList.add("shared");
    bar.append(holder);
    const update = () => {
        const [label, tone] = signOf(project.record);
        if (press.textContent !== label) {
            press.textContent = label;
        }
        holder.dataset.tone = tone;
        // The names of the files make room for it
        bar.style.setProperty("--session-status", holder.offsetWidth + "px");
        updateDialog();
    };
    project.onChange = update;
    update();
    window.addEventListener("resize", update);
    // Another tab may have the project open, too
    window.addEventListener("focus", () => {
        refreshOpened().catch((error: unknown) => {
            if (!isGone(error)) {
                console.warn("Could not look at the browser project", describeError(error));
            }
        });
    });
    if (localStorage.getItem(zipMarker(project.record.id)) !== SEEN) {
        showAbout(true);
    }
}

/** Says that something about the project did not work */
const failed = (what: string, sentence: string) => (error: unknown) => {
    console.error(sentence + ":", error);
    showNotice("zip:" + what, `${sentence} (${describeError(error)}).`);
};

/** `first`: only the button closes it, and that is remembered */
function showAbout(first: boolean): void {
    const project = openedProject()!;
    const { id, hasZip } = project.record;
    const title = `Where the files of this ${kindOf(project.record)} are`;
    const origin = originOf(project.record);
    const modal = openDialog(title, {
        style: () => "label.check { display: flex; align-items: center; gap: 6px; margin: 8px 0 4px; } input[type=checkbox] { width: auto; margin: 0; }",
        onEscape() {
            if (!first) {
                modal.close();
            }
        },
        onClose() {
            updateDialog = () => {};
            returnFocus();
        }
    });
    const state = element("p", { class: "name", id: "zip-state", role: "status" });
    const readOnly = element("input", { id: "zip-read-only", type: "checkbox", "aria-describedby": "zip-read-only-about" });
    /** A switch that is under way: the box follows the record again when it is over */
    let switching = false;
    readOnly.addEventListener("change", () => {
        const on = readOnly.checked;
        switching = readOnly.disabled = true;
        setReadOnly(on).catch(failed("read-only", on ? "This project could not be made read only" : "Read only could not be switched off")).finally(() => {
            switching = readOnly.disabled = false;
            updateDialog();
        });
    });
    updateDialog = () => {
        const text = stateOf(project.record);
        if (state.textContent !== text) {
            state.textContent = text;
        }
        if (!switching) {
            readOnly.checked = isReadOnly(project.record);
        }
    };
    const close = button(first ? "I understand" : "Close", () => {
        if (first) {
            localStorage.setItem(zipMarker(id), SEEN);
        }
        modal.close();
    }, { id: "zip-about-close" });
    const remove = button("Remove this project\u2026", () => {
        modal.close();
        import("./remove_dialog.ts").then(({ removeByUser }) => removeByUser(id, projectTitle(project.record),
            () => removeFromRecent(id))).then((removed) => {
            if (!removed) {
                returnFocus();
            }
        }).catch(failed("remove", "This project could not be removed"));
    }, { id: "zip-about-remove" });
    const save = button(hasZip ? "Save Zip\u2026" : "Download as Zip\u2026", () => {
        modal.close();
        import("./save_dialog.ts").then(({ saveZip }) => saveZip()).catch(failed("save", "This zip could not be saved"));
    }, { id: "zip-about-save" });
    const convert = button("Convert to Local Folder\u2026", () => {
        modal.close();
        import("./convert_dialog.ts").then(({ convertProject }) => convertProject()).catch(failed("convert", "This project could not be converted"));
    }, { id: "zip-about-convert" });
    modal.dialog.append(
        element("h2", {}, title),
        element("div", { class: "body", id: "about" }, element("p", { class: "name" }, projectTitle(project.record)),
            ...origin === null ? [] : [element("p", { id: "zip-origin" }, origin[0]!.toUpperCase() + origin.slice(1) + ".")],
            element("ul", {}, ...about(project.record).map((text) => element("li", {}, text))), state,
            element("label", { class: "check", for: "zip-read-only" }, readOnly, "Read only"),
            element("p", { class: "muted", id: "zip-read-only-about" }, READ_ONLY_ABOUT)),
        element("div", { class: "footer" }, ...first ? [] : [save, convert, remove], close));
    modal.dialog.setAttribute("aria-describedby", "about");
    updateDialog();
    close.focus();
}
