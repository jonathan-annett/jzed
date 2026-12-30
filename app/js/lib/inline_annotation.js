/* global ace*/
var Anchor = ace.require("ace/anchor").Anchor;
var Range = ace.require("ace/range").Range;

function InlineAnnotation(session, info) {
    this.session = session;
    this.info = info;
    this.startAnchor = new Anchor(session.getDocument(), info.row, info.column);
    this.endAnchor = new Anchor(session.getDocument(), info.row, info.endColumn - 1);
    this.startAnchor.on("change", this.update.bind(this));
    this.endAnchor.on("change", this.update.bind(this));
    this.marker = null;
    this.update();
}

InlineAnnotation.prototype = {
    update: function() {
        var endPos = this.endAnchor.getPosition();
        var range = Range.fromPoints(this.startAnchor.getPosition(), {
            row: endPos.row,
            column: endPos.column + 1
        });
        if (this.marker) {
            this.session.removeMarker(this.marker);
        }
        this.marker = this.session.addMarker(range, "marker-highlight-" + this.info.type);
    },
    remove: function() {
        this.startAnchor.detach();
        this.endAnchor.detach();
        if (this.marker) {
            this.session.removeMarker(this.marker);
        }
    }
};

/**
 * Annotations come from extension code. ACE inserts an annotation's "html"
 * into the page as it is, and its type into a class attribute: keep only
 * plain data.
 */
export function cleanAnnotations(annos) {
    return [].concat(annos || []).filter(Boolean).map(function(anno) {
        var clean = {
            row: Number(anno.row) || 0,
            column: Number(anno.column) || 0,
            text: String(anno.text === undefined ? "" : anno.text),
            type: /^[\w-]+$/.test(anno.type) ? String(anno.type) : "info"
        };
        if (anno.endColumn) {
            clean.endColumn = Number(anno.endColumn) || 0;
        }
        return clean;
    });
}

export default InlineAnnotation;
