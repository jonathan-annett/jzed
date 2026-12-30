/**
 * Web platform configfs: the built-in config served over HTTP, with user
 * changes kept in browser storage (see fs/config.web).
 */
import fsUtil from "./fs/util.js";
import architect from "../dep/architect.js";

export default function() {

    var queueFs = fsUtil.queuedFilesystem();

    architect.resolveConfig([{
        packagePath: "./fs/config.web",
        watchSelf: true
    }], function(err, config) {
        if (err) {
            return console.error("Error", err);
        }
        architect.createApp(config, function(err, app) {
            if (err) {
                return console.error("Error", err);
            }
            try {
                queueFs.resolve(app.getService("fs"));
            } catch (e) {
                console.error("Couldn't resolve fs", e);
            }
        });
    });

    return queueFs;
};
