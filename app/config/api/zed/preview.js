/* global sandboxRequest*/
module.exports = {
    /**
     * Renders a HTML snippet in the preview pane.
     *
     * @param {String} html The html snippet which should be injected into the preview pane.
     * @param {Boolean} open If true the method will also open the preview pane.
     * @param {Boolean} themed If true the snippet is shown in the colours of the editor theme. For
     *     generated markup without colours of its own; leave it out for a page the user wrote.
     *
     */
    showPreview: function(html, open, themed) {
        return sandboxRequest("zed/preview", "showPreview", [html, open, themed]);
    }
};
