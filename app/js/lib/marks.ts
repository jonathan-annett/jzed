/**
 * User Timing marks that say where the time of a start goes. They are always
 * on: a mark costs microseconds. Read them on any device with
 * `performance.getEntriesByType("mark")`; times are in milliseconds since the
 * navigation. THE NAMES ARE READ FROM OUTSIDE THIS REPOSITORY, by the check
 * that is run over the deployed site on each test device: keep them stable.
 *
 * "First" marks are recorded once for each application the page starts (the
 * project picker and then a project in the same tab are two, each beginning
 * with `jzed:boot-start`).
 *
 * | Name                    | When                                                          |
 * | ----------------------- | ------------------------------------------------------------- |
 * | `jzed:boot-start`       | The application starts to be assembled                        |
 * | `jzed:plugins-ready`    | Every plugin has registered (the project's filesystem is open)|
 * | `jzed:app-started`      | Hooks and inits of the plugins have run                       |
 * | `jzed:config-archive`   | The configuration archive is fetched and parsed (built only)  |
 * | `jzed:files-listed`     | The project's file list is there                              |
 * | `jzed:config-load`      | Every time the configuration starts loading. detail: reason   |
 * | `jzed:config-ready`     | The first configuration is merged; `configchanged` is sent    |
 * | `jzed:config-reload`    | A later load is in force. detail: reason                      |
 * | `jzed:modes-ready`      | The file type modes are available                             |
 * | `jzed:state-loaded`     | The project's saved editor state is read                      |
 * | `jzed:editor-ready`     | A project takes input: modes, and a document on screen        |
 * | `jzed:sessions-loaded`  | The documents of the last visit are open again                |
 * | `jzed:picker-shown`     | The project picker lists the projects                         |
 * | `jzed:first-run-shown`  | The first-visit choice of layout is on screen                 |
 * | `jzed:sandbox-frame`    | The frame for extension code has loaded                       |
 * | `jzed:sandbox-worker`   | The first worker of extension code answers                    |
 * | `jzed:first-result`     | The first command of an extension has returned                |
 *
 * The reasons: `files-listed`, `user-config-changed` (seen by the watcher),
 * `preference-saved`, `project-config-saved`, `requested`, `command`, `reset`,
 * `extension`.
 */

const PREFIX = "jzed:";

const recorded = new Set<string>();

/** Records a mark, every time it is called. */
export function mark(name: string, detail?: string): void {
    performance.mark(PREFIX + name, detail === undefined ? {} : { detail });
}

/** Records a mark the first time in this application. */
export function markFirst(name: string, detail?: string): void {
    if (!recorded.has(name)) {
        recorded.add(name);
        mark(name, detail);
    }
}

/** A new application is being assembled: its "first" marks are to be recorded again. */
export function startMarks(): void {
    recorded.clear();
    markFirst("boot-start");
}
