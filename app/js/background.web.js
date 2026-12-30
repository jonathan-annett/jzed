/**
 * Web platform: there is no background page. Projects open in new tabs, and
 * there is no zedrem editor socket yet.
 */
export default function() {
    return Promise.resolve({
        registerWindow: function() {},
        openProject: function(title, url) {
            var target = "editor.html";
            if (url) {
                target += "?url=" + encodeURIComponent(url) + (title ? "&title=" + encodeURIComponent(title) : "");
            }
            // Not "noopener", with which a blocked tab cannot be told from an open one
            var opened = window.open(target, "_blank");
            if (opened) {
                // No tab needs a way back to the one that it was opened from
                opened.opener = null;
            } else {
                // Popup blocked: use this tab instead
                location.href = target;
            }
        },
        getOpenWindows: function() {
            return [];
        },
        closeAllWindows: function() {
            window.close();
        },
        getSocketOptions: function() {
            return {};
        }
    });
};
