/*global _, nodeRequire */
import createApi from "./local_store.web.js";

plugin.consumes = [];
plugin.provides = ["local_store"];
export default plugin;

function plugin(options, imports, register) {
    var api = createApi();
    register(null, {
        local_store: api
    });
}
