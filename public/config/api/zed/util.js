// The line that was found last: indexers ask for one place after the
// other in the same text, and counting from its start each time takes minutes
// for a large file
var counted = null;

exports.indexToLine = function(text, index) {
    // As substring(0, index) understands it
    index = index === undefined ? text.length : Math.min(Math.max(index, 0) || 0, text.length);
    if (!counted || counted.text !== text || counted.start > index) {
        if (!counted) {
            // Not longer than the script that asks is running: the text may be large
            setTimeout(function() {
                counted = null;
            });
        }
        counted = {
            text: text,
            line: 1,
            // Where that line starts, and where the line break after it is
            start: 0,
            end: nextBreak(text, 0)
        };
    }
    while (counted.end < index) {
        counted.line++;
        counted.start = counted.end + 1;
        counted.end = nextBreak(text, counted.start);
    }
    return counted.line;
};

function nextBreak(text, from) {
    var at = text.indexOf("\n", from);
    return at === -1 ? Infinity : at;
}

exports.indexToPos = function(text, index) {
    var row = 0;
    var column = 0;
    for (var i = 0; i < index && i < text.length; i++) {
        if (text[i] === "\n") {
            row++;
            column = 0;
        } else {
            column++;
        }
    }
    return {
        row: row,
        column: column
    };
};