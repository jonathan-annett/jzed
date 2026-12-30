/** Web platform: small settings in localStorage, JSON encoded. */
export default function() {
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
