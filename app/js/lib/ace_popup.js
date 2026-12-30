var exports = {};

var AcePopupExisting = ace.require("ace/autocomplete/popup").AcePopup;

// So this is some insane monkey patching magic. We have to override the tokenizer
// in order to add the icon tokens

exports.AcePopup = function() {
    var popup = AcePopupExisting.apply(this, arguments);
    var bgTokenizer = popup.session.bgTokenizer;
    bgTokenizer.$tokenizeRow = function(row) {
        var data = popup.data[row];
        var tokens = [];
        if (!data)
            return tokens;
        if (typeof data == "string")
            data = {value: data};
        if (!data.caption)
            data.caption = data.value || data.name;

        // ACE writes token types into class attributes unescaped, and these
        // two come from extension code (completions and symbols)
        var className = /^[\w\-.]*$/.test(data.className) ? data.className : "";
        var icon = /^[\w\-]+$/.test(data.icon) ? data.icon : "";

        var last = -1;
        var flag, c;
        for (var i = 0; i < data.caption.length; i++) {
            c = data.caption[i];
            flag = data.matchMask & (1 << i) ? 1 : 0;
            if (last !== flag) {
                tokens.push({type: className || "" + ( flag ? "completion-highlight" : ""), value: c});
                last = flag;
            } else {
                tokens[tokens.length - 1].value += c;
            }
        }

        // What follows goes to the right edge
        tokens.push({type: "completion-spacer", value: " "});
        if (data.meta) {
            var maxW = popup.renderer.$size.scrollerWidth / popup.renderer.layerConfig.characterWidth;
            if (data.meta.length + data.caption.length < maxW - 2)
                tokens.push({type: "rightAlignedText", value: data.meta});
        }
        // This is the new stuff: add icon tokens (css/editor.css)
        if (icon) {
            tokens.push({type: "icon_" + icon, value: ""});
        }

        return tokens;
    };

    return popup;
};

export default exports;
