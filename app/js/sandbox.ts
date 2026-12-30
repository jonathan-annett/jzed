import type { ZedPlugin } from "../types/services";
import createSandboxService from "./sandbox/host.ts";

const plugin: ZedPlugin<never, "sandbox"> = (options, imports, register) => {
    register(null, { sandbox: createSandboxService() });
};
plugin.provides = ["sandbox"];
export default plugin;
