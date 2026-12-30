/**
 * The worker that checks JavaScript and JSX: ACE's own, unchanged, with two
 * things around it that it lacks. A classic script, started by
 * `js/checker/checker.ts`; it runs no code of the document it reads.
 *
 * 1. ACE 1.45.2 reports each class field and private name as an undefined
 *    variable. Its parser (Babel) names them `ClassProperty` and `PrivateName`,
 *    as its option `classFeatures` is not set, and its scope analysis
 *    (eslint-scope) only knows the standard `PropertyDefinition` and
 *    `PrivateIdentifier`. No option of the worker reaches the parser's, so the
 *    names are put right between the two.
 * 2. It calls `React` unused in a file with JSX, which needs it in scope.
 * 3. Comments that say which names are defined elsewhere, or meant for
 *    elsewhere, as JSHint had them (ESLint reads most of them too).
 */
/* global importScripts, require */
importScripts("../ace/worker-javascript.js");

(function() {
    "use strict";

    var STANDARD = {
        ClassProperty: "PropertyDefinition",
        ClassPrivateProperty: "PropertyDefinition",
        ClassAccessorProperty: "PropertyDefinition",
        PrivateName: "PrivateIdentifier"
    };

    /**
     * Gives the nodes in question their standard names, and returns whether
     * there is any JSX. Not recursive: a tree can be deep.
     */
    function standardize(program) {
        var pending = [program];
        var jsx = false;
        while (pending.length) {
            var node = pending.pop();
            if (Object.hasOwn(STANDARD, node.type)) {
                node.type = STANDARD[node.type];
                if (node.type === "PrivateIdentifier") {
                    node.name = node.id.name;
                    delete node.id;
                }
            }
            jsx = jsx || node.type === "JSXElement" || node.type === "JSXFragment";
            for (var key in node) {
                var value = node[key];
                if (value && typeof value === "object" && key !== "loc" && key !== "range" && key !== "parent") {
                    // An array stands in for its elements: it has no type
                    pending.push(value);
                }
            }
        }
        return jsx;
    }

    /** What the comments of the document say about names. */
    function readComments(text) {
        var said = { globals: {}, exported: [], options: {} };
        var comment = /\/\*\s*(globals?|exported|jshint)\s([^*]*)\*\//g;
        var match;
        while ((match = comment.exec(text))) {
            var kind = match[1];
            match[2].split(",").forEach(function(entry) {
                var parts = entry.split(":");
                var name = parts[0].trim();
                var value = (parts[1] || "").trim();
                if (kind === "jshint") {
                    var rule = { undef: "no-undef", unused: "no-unused-vars" }[name];
                    if (rule) {
                        said.options[rule] = value !== "false";
                    }
                } else if (kind === "exported") {
                    said.exported.push(name);
                } else if (/^[\w$]+$/.test(name)) {
                    said.globals[name] = "readonly";
                }
            });
        }
        return said;
    }

    var module = require("ace/mode/javascript_worker");

    module.JavaScriptWorker = class extends module.JavaScriptWorker {
        constructor(sender) {
            super(sender);
            var worker = this;
            var analyzer = this.analyzer;
            var analyze = analyzer.analyze;
            analyzer.analyze = function(program) {
                var jsx = standardize(program);
                var said = readComments(worker.doc.getValue());
                analyzer.setOptions(Object.assign({}, worker.options, said.options, {
                    globals: Object.assign({}, worker.options.globals, said.globals)
                }));
                return analyze.call(analyzer, program).filter(function(finding) {
                    var unused = /^'(.+)' is .* but never used/.exec(finding.text);
                    return !unused || said.exported.indexOf(unused[1]) === -1 && !(jsx && unused[1] === "React");
                });
            };
        }
    };
})();
