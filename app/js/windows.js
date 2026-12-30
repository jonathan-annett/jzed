import createApi from "./windows.web.js";

plugin.provides = ["windows"];
export default plugin;

function plugin(options, imports, register) {
    createApi().then(function(api) {
        register(null, {
            windows: api
        });
    });
}
