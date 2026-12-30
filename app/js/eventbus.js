import events from "./lib/events.js";

plugin.provides = ["eventbus"];
export default plugin;

function plugin(options, imports, register) {
    var api = new events.EventEmitter(false);

    window.eventbus = api;
    register(null, {
        eventbus: api
    });
}
