import createApi from "./configfs.web.js";

plugin.consumes = ["command"];
plugin.provides = ["configfs"];
export default plugin;

function plugin(options, imports, register) {
    var api = createApi(imports.command);
    register(null, {
        configfs: api
    });
}
