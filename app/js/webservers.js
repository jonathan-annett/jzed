// @ts-check
plugin.consumes = ["webserver", "eventbus"];
plugin.provides = ["webservers"];
export default plugin;

/**
 * @param {import("../types/services").PluginOptions} options
 * @param {Pick<import("../types/services").ZedServices, "webserver" | "eventbus">} imports
 * @param {import("../types/services").Register<"webservers">} register
 */
function plugin(options, imports, register) {
    // Only used after the "unsupported" check below
    var HttpServer = /** @type {NonNullable<import("../types/platform").WebServerService["HttpServer"]>} */ (imports.webserver.HttpServer);
    var eventbus = imports.eventbus;

    /** @type {Record<string, import("../types/platform").HttpServer>} */
    var servers = {};

    var availablePort = 8022;

    /** @type {import("../types/services").WebServersService} */
    var api = {
        hook: function() {
            eventbus.on("windowclose", function() {
                _.each(servers, function(server) {
                    server.stop();
                });
            });
        },
        // Returns (via promise) URL to server
        startServer: function(id, requestHandler) {
            // Checked first: the retry below would otherwise never end
            if (imports.webserver.unsupported) {
                return Promise.reject(imports.webserver.unsupported);
            }
            servers[id] = new HttpServer("127.0.0.1", availablePort, requestHandler);
            return servers[id].start().
            catch (function(e) {
                console.log("Couldn't listen to", availablePort, e);
                availablePort++;
                return api.startServer(id, requestHandler);
            }).then(function() {
                var server = servers[id];
                availablePort++;
                return "http://" + server.host + ":" + server.port;
            });
        },
        stopServer: function(id) {
            if (servers[id]) {
                servers[id].stop();
            }
            return Promise.resolve();
        }
    };

    register(null, {
        webservers: api
    });
}
