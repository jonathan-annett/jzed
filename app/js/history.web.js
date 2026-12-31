/* global zed, _ */
/** Web platform: the recently opened projects list, kept in localStorage. */
import { folderId, forgetFolder } from "./fs/local_folders.ts";
import { sessionProjectGone, sessionProjectId } from "./fs/session_address.ts";
import { browserProjectGone, browserProjectId } from "./fs/zip_address.ts";

export default function() {
    function read() {
        var projects;
        try {
            projects = JSON.parse(localStorage.recentProjects);
        } catch (e) {
            projects = [];
        }
        if (projects.length > 0 && !projects[0].url) {
            projects = [];
        }
        return projects;
    }

    function write(projects) {
        localStorage.recentProjects = JSON.stringify(projects);
    }

    // Deleted in this browser, perhaps by another tab
    function gone(url) {
        return sessionProjectGone(url) || browserProjectGone(url);
    }

    // Projects that this page has added: one that is removed meanwhile is not
    // touched again
    var coming = {};

    var api = {
        pushProject: function(name, url) {
            // Not one that was deleted in this browser
            if (gone(url)) {
                return;
            }
            coming[url] = true;
            // At once, and not when the editor is ready: a page that is left
            // before then would have written nothing, and the project would be
            // missing in the picker
            var projects = read();
            var existing = _.findWhere(projects, {
                url: url
            });
            if (existing) {
                projects.splice(projects.indexOf(existing), 1);
            }
            projects.unshift({
                name: existing ? existing.name : name,
                url: url
            });
            write(projects);
            if (existing) {
                return;
            }
            // The list has grown, and how long it may be is a preference: wait
            // until the whole architect app is initialized
            setTimeout(function trimIt() {
                if (!window.zed || !zed.getService("config")) {
                    return setTimeout(trimIt, 500);
                }
                var config = zed.getService("config");
                // Not loadConfiguration: loading it again closes the file
                // tree and runs the handlers once more
                config.whenLoaded().then(function() {
                    // Not one that another tab has forgotten meanwhile
                    if (!coming[url] || gone(url)) {
                        return;
                    }
                    // Read again, and only shorten: meanwhile others may have
                    // been added, renamed or removed, here or in another tab
                    var projects = read();
                    var max = config.getPreference("recentFolderHistory");
                    if (projects.length > max) {
                        // A folder that drops off the list is forgotten
                        // A session or a browser project does not drop off: that would
                        // delete its changes without a question
                        var dropped = projects.splice(max);
                        projects.push.apply(projects, dropped.filter(function(project) {
                            return sessionProjectId(project.url) || browserProjectId(project.url);
                        }));
                        dropped.forEach(function(project) {
                            if (folderId(project.url)) {
                                forgetFolder(folderId(project.url)).catch(function(err) {
                                    console.error("Could not forget the folder", err);
                                });
                            }
                        });
                        write(projects);
                    }
                });
            }, 500);
        },
        renameProject: function(url, name) {
            var projects = read();
            var project = _.findWhere(projects, {
                url: url
            });
            if (project) {
                project.name = name;
                write(projects);
            }
            return Promise.resolve();
        },
        removeProject: function(url) {
            delete coming[url];
            write(_.filter(read(), function(project) {
                return project.url !== url;
            }));
            return Promise.resolve();
        },
        lookupProjectByUrl: function(url) {
            return api.getProjects().then(function(projects) {
                return _.findWhere(projects, {
                    url: url
                });
            });
        },
        getProjects: function() {
            return Promise.resolve(read());
        },
        addProjectChangeListener: function(listener) {
            window.addEventListener("storage", listener, false);
        }
    };
    return api;
};
