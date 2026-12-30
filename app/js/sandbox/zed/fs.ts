import type { ZedFsModule } from "../../../types/sandbox";
import { allow, method, Refused, type HostModule } from "../api.ts";
import { checkConfigWrite } from "../config_files.ts";
import { configReadRefusal, projectFileRefusal } from "../policy.ts";
import { isRestricted } from "../principal.ts";
import { inConfigProject } from "../run_command.ts";
import { flag, list, optional, path, text } from "../validate.ts";

/** Rejects with a string: the message, or e.g. "404" */
function asText(error: unknown): never {
    throw error instanceof Error ? error.message : String(error);
}

export default {
    readFile: method([path, flag], (caller, file, binary) => {
        allow(inConfigProject() ? configReadRefusal(caller, file) : projectFileRefusal(file, false));
        return zed.getService("fs").readFile(file, binary).catch(asText);
    }),
    writeFile: method([path, text(), flag], async (caller, file, content, binary) => {
        let checked = content;
        if (inConfigProject()) {
            checked = await checkConfigWrite(caller, file, content, true);
        } else {
            allow(projectFileRefusal(file, true));
        }
        await zed.getService("fs").writeFile(file, checked, binary).catch(asText);
        // TODO: perhaps replace with different event?
        zed.getService("eventbus").emit("newfilecreated", file);
    }),
    listFiles: method([], () => zed.getService("goto").getFileCache()),
    listFilesOfKnownFileTypes: method([], () => zed.getService("goto").getFileListKnownTypes()),
    reloadFileList: method([], () => zed.getService("goto").fetchFileList()),
    isConfig: method([], () => inConfigProject()),
    getCapabilities: method([], () => zed.getService("fs").getCapabilities()),
    run: method([list(text(100_000), 1000), optional(text())], (caller, command, stdin) => {
        const fs = zed.getService("fs");
        if (!fs.getCapabilities().run || !fs.run) {
            throw new Error("not-supported");
        }
        if (isRestricted(caller)) {
            // No backend can run programs today. One that can needs a rule of its own
            throw new Refused("Only commands that ship with jZed can run programs");
        }
        return fs.run(command, stdin);
    })
} satisfies HostModule<ZedFsModule>;
