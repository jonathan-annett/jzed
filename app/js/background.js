import createApi from "./background.web.js";

plugin.provides = ["background"];
export default plugin;

function plugin(opts, imports, register) {
    createApi().then(function(api) {
        register(null, {
            background: api
        });
    });
}
