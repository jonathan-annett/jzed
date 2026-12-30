import createApi from "./window.web.js";

plugin.consumes = ["eventbus", "background", "command"];
plugin.provides = ["window"];
export default plugin;

function plugin(options, imports, register) {
    var api = createApi(imports.eventbus, imports.background);
    register(null, {
        window: api
    });
}
