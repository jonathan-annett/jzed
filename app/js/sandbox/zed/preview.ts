import type { ZedPreviewModule } from "../../../types/sandbox";
import { method, type HostModule } from "../api.ts";
import { flag, text } from "../validate.ts";

export default {
    // Any markup: it is shown in a frame of its own, without scripts or network
    showPreview: method([text(), flag, flag], async (caller, html, open, themed) => {
        zed.getService("preview").showPreview(html, open, themed);
    })
} satisfies HostModule<ZedPreviewModule>;
