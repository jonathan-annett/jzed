/** Web platform: small settings in localStorage, JSON encoded. */
export default function() {
    // The GitHub projects of the original editor kept the user's token here. Nothing
    // reads it any more, and it is a secret: it is removed, once, when the editor starts
    localStorage.removeItem("githubToken");
    return {
        set: function(key, value) {
            localStorage[key] = JSON.stringify(value);
            return Promise.resolve();
        },
        get: function(key) {
            var val = localStorage[key];
            return Promise.resolve(val ? JSON.parse(val) : val);
        },
        delete: function(key) {
            delete localStorage[key];
            return Promise.resolve();
        }
    };
};
