/** Web platform: tabs cannot enumerate or focus each other. */
export default function() {
    return Promise.resolve({
        openProjects: {},
        getOpenWindow: function() {
            return null;
        },
        setOpenWindow: function() {},
        closeAll: function() {
            window.close();
        }
    });
};
