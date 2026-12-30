import createApi from "./webserver.web.js";

plugin.provides = ["webserver"];
export default plugin;

function plugin(options, imports, register) {
    var api = createApi();
    register(null, {
        webserver: api
    });
}
