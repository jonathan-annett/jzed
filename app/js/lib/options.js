/** @type {{get(name: string): string | undefined, set(name: string, value: string | undefined): void}} */
var exports = /** @type {any} */ ({});

var options = {};

var urlReq = location.search.substring(1);
var parts = urlReq.split("&");

parts.forEach(function(part) {
    var spl = part.split('=');
    options[spl[0]] = decodeURIComponent(spl[1]);
});

exports.get = function(name) {
    return options[name];
};

exports.set = function(name, value) {
    options[name] = value;
};

export default exports;
