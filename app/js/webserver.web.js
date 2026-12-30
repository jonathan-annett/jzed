/** Web platform: a web page cannot listen on a port. */
export default function() {
    return {
        unsupported: "This needs a built-in web server, which is not available in the browser yet"
    };
};
