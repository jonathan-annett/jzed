import zedUiHighlightRulesModule from "./zed_ui_highlight_rules.js";
var exports = {};

var oop = ace.require("ace/lib/oop");
var TextMode = ace.require("ace/mode/text").Mode;
var ZedUiHighlightRules = zedUiHighlightRulesModule.ZedUiHighlightRules;

var Mode = function() {
    this.HighlightRules = ZedUiHighlightRules;
};
oop.inherits(Mode, TextMode);

(function() {
    this.type = "text";

    this.getNextLineIndent = function(state, line, tab) {
        return this.$getIndent(line);
    };
    this.$id = "mode/zed_ui";
}).call(Mode.prototype);

exports.Mode = Mode;

export default exports;
