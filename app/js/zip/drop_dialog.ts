/** The question about a zip that was dropped on an open project: both answers make sense */
import { plainLine } from "../lib/command_failure.ts";
import { WorkDialog } from "./work_dialog.ts";

export async function askAboutDroppedZip(name: string): Promise<"open" | "add" | "close"> {
    const dialog = new WorkDialog("A zip file was dropped");
    try {
        return await dialog.ask("What should happen with " + plainLine(name, 80) + "?", [
            "It can be opened as a project of its own, in a new tab. Or the zip file itself is added to the project that is open here, as it is."
        ], [
            { answer: "open", label: "Open as a zip project" },
            { answer: "add", label: "Add the file to this project" },
            { answer: "close", label: "Cancel" }
        ]);
    } finally {
        dialog.close();
    }
}
