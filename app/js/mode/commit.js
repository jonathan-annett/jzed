import commitHighlightRulesModule from "./commit_highlight_rules.js";
var exports = {};

var oop = ace.require("ace/lib/oop");
var TextMode = ace.require("ace/mode/text").Mode;
var CommitHighlightRules = commitHighlightRulesModule.CommitHighlightRules;

var Mode = function() {
    this.HighlightRules = CommitHighlightRules;
};
oop.inherits(Mode, TextMode);

(function() {
    this.type = "text";

    this.getNextLineIndent = function(state, line) {
        return this.$getIndent(line);
    };
    this.$id = "mode/commit";
}).call(Mode.prototype);

exports.Mode = Mode;

export default exports;
