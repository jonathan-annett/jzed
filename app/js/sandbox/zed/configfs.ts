import type { ZedConfigFsModule } from "../../../types/sandbox";
import { allow, method, type HostModule } from "../api.ts";
import { checkConfigWrite } from "../config_files.ts";
import { configReadRefusal } from "../policy.ts";
import { flag, path, text } from "../validate.ts";

export default {
    listFiles: method([], () => zed.getService("configfs").listFiles()),
    readFile: method([path, flag], (caller, file, binary) => {
        allow(configReadRefusal(caller, file));
        return zed.getService("configfs").readFile(file, binary);
    }),
    writeFile: method([path, text(), flag], async (caller, file, content, binary) => {
        const checked = await checkConfigWrite(caller, file, content);
        await zed.getService("configfs").writeFile(file, checked, binary);
    }),
    deleteFile: method([path], async (caller, file) => {
        await checkConfigWrite(caller, file, undefined);
        await zed.getService("configfs").deleteFile(file).catch((error: unknown) => {
            // The package manager deletes what a package says it consists of.
            // A file that is not there must not stop the package's removal
            if (caller.kind !== "packages" || error !== 404) {
                throw error;
            }
        });
    })
} satisfies HostModule<ZedConfigFsModule>;
