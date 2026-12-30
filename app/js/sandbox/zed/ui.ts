import type { ZedUiModule } from "../../../types/sandbox";
import { webUrl } from "../../lib/urls.js";
import { method, Refused, type HostModule } from "../api.ts";
import { mayOpen } from "../consent.ts";
import { isRestricted, type Principal } from "../principal.ts";
import { flag, number, optional, text } from "../validate.ts";

const message = optional(text(10_000));
const address = text(100_000);

/** Says who is speaking, unless it is the editor's own code */
function signed(caller: Principal, words: string): string {
    return isRestricted(caller) ? `${caller.label} says: ${words}` : words;
}

export default {
    prompt: method([message, message, optional(number(100, 1000)), optional(number(50, 800))],
        (caller, words = "", input, width, height) => zed.getService("ui").prompt({
            message: signed(caller, words),
            ...(input === undefined ? {} : { input }),
            ...(width === undefined ? {} : { width }),
            ...(height === undefined ? {} : { height })
        })),
    blockUI: method([message, flag], async (caller, words = "", withSpinner) => {
        zed.getService("ui").blockUI(signed(caller, words), !withSpinner);
    }),
    unblockUI: method([], async () => {
        zed.getService("ui").unblockUI();
    }),
    openUrl: method([address], async (caller, url) => {
        const target = webUrl(url);
        if (!target) {
            throw new Refused("Only http and https URLs can be opened");
        }
        if (!await mayOpen(caller, target)) {
            throw new Refused("The user did not allow opening " + target);
        }
        const link = document.createElement("a");
        link.href = target;
        link.target = "_blank";
        link.rel = "noopener";
        link.click();
    }),
    showWebview: method([address], (caller, url) => {
        // A page of any site over the editor could pass for a part of it
        throw new Refused(webUrl(url) ? "Web pages cannot be shown inside the editor; use openUrl" :
            "Only http and https URLs can be shown");
    }),
    hideWebview: method([], async () => {
        zed.getService("ui").hideWebview();
    })
} satisfies HostModule<ZedUiModule>;
