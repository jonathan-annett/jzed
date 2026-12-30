import createApi from "./history.web.js";

plugin.provides = ["history"];
export default plugin;

function plugin(options, imports, register) {
    var api = createApi();
    register(null, {
        history: api
    });
}
