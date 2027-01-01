/*global $, _, ace */
import path from "./lib/path.js";
import keyCode from "./lib/key_code.js";
import acePopupModule from "./lib/ace_popup.js";

plugin.consumes = ["eventbus"];
plugin.provides = ["ui"];
export default plugin;

function plugin(options, imports, register) {
    var AcePopup = acePopupModule.AcePopup;
    // var AcePopup = ace.require("ace/autocomplete/popup").AcePopup;

    var eventbus = imports.eventbus;
    // The goto and command bar that is open, if one is: the command it belongs
    // to and a function that closes it without choosing
    var openBox = null;

    var blockedEl = null;
    // The end of the line of dialogs, and whether one is open or waiting
    var lastPrompt = Promise.resolve();
    var pendingPrompts = 0;
    var webviewEl = null;

    var api = {
        /**
         * Supported options
         * - placeholder
         * - text (initial text in input)
         * - currentPath
         * - filter (function)
         * - hint (function)
         * - onSelect (function)
         * - onCancel (function)
         * - command (the command that the bar belongs to)
         *
         * The bar is a drop-down: it closes when the user turns to something
         * else, and there is only ever one.
         */
        // TODO: Clean up this mess
        /** Closes the goto and command bar, if it is open, without choosing */
        closeFilterBox: function() {
            if (openBox) {
                openBox.cancel();
            }
        },
        /** The command whose bar is open, or `null` */
        openFilterBoxCommand: function() {
            return openBox ? openBox.command : null;
        },
        filterBox: function(options) {
            // Without giving the editor the keyboard: it would take it back a
            // moment later, from the new bar, which that closes
            if (openBox) {
                openBox.dismiss();
            }
            var editor = zed.getService("editor");
            var placeholder = options.placeholder || "";
            var filter = options.filter;
            var onSelect = function(selection, inputVal) {
                setTimeout(function() {
                    options.onSelect(selection, inputVal);
                });
            };
            var onChange = options.onChange;
            var onCancel = options.onCancel || function() {};
            var hint = options.hint;
            var currentPath = options.currentPath;

            var edit = editor.getActiveEditor();
            var editorWrapperEl = $("#editor-wrapper");
            editorWrapperEl.append("<div id='goto'><input type='text' id='gotoinput' spellcheck='false' autocomplete='off' placeholder='" + placeholder + "'/><div id='gotohint'></div><div id='results'>");

            var editorEl = $(edit.container);
            var gotoEl = $("#goto");
            var hintEl = $("#gotohint");
            var box = $("#goto");
            var input = $("#gotoinput");

            gotoEl.css("left", (editorEl.offset().left - editorWrapperEl.offset().left + 40) + "px");
            gotoEl.css("width", (editorEl.width() - 80) + "px");
            var popup = new AcePopup($("#results")[0]);
            popup.on("click", function(e) {
                select();
                e.stop();
            });
            // Initialize with some dummy data (works around an ACE bug)
            popup.setData([{
                name: "1"
            }, {
                name: "2"
            }, {
                name: "3"
            }]);

            var handleSelect = false;

            popup.on("select", function() {
                if (!handleSelect) {
                    return;
                }
                input.val(getCurrentHighlightedItem());
                triggerOnChange();
                updateHint();
            });

            var lastPhrase = null;
            var results = [];

            if (options.text) {
                input.val(options.text);
            }

            var ignoreKeyup = false;

            input.keyup(function(event) {
                if (ignoreKeyup) {
                    ignoreKeyup = false;
                    event.preventDefault();
                    event.stopPropagation();
                    return;
                }
                if (event.keyCode === keyCode('Return')) {
                    select();
                } else if (lastPhrase != input.val()) {
                    updateResults().then(triggerOnChange);
                }
            });

            input.keydown(function(event) {
                switch (event.keyCode) {
                    case keyCode('Space'):
                        var phrase = input.val();
                        if (phrase) {
                            break;
                        }
                        if (currentPath) {
                            input.val(path.dirname(currentPath) + "/");
                            event.preventDefault();
                        }
                        break;
                    case keyCode('Tab'):
                        // Tab
                        if (event.shiftKey) {
                            go('up');
                        } else {
                            doTab();
                        }
                        event.preventDefault();
                        event.stopPropagation();
                        ignoreKeyup = true;
                        break;
                    case keyCode('Esc'):
                        cancel();
                        break;
                    case keyCode('Up'):
                        go('up');
                        ignoreKeyup = true;
                        break;
                    case keyCode('Down'):
                        go('down');
                        ignoreKeyup = true;
                        break;
                    case keyCode('PgUp'):
                        for (var i = 0; i < 10; i++) {
                            go('up');
                        }
                        ignoreKeyup = true;
                        break;
                    case keyCode('PgDown'):
                        for (var i = 0; i < 10; i++) {
                            go('down');
                        }
                        ignoreKeyup = true;
                        break;
                    case keyCode('Home'):
                    case keyCode('End'):
                        ignoreKeyup = true;
                        break;
                    case keyCode('Backspace'):
                        // backspace
                        var val = input.val();
                        var caret = input.caret();
                        if (val === '/') {
                            input.val('');
                        } else if (val[caret.start - 1] === '/') {
                            input.val(path.dirname(input.val()) + "/");
                            event.preventDefault();
                        }
                        break;
                }
            });
            var closed = false;
            input.focus();
            updateResults().then(triggerOnChange);
            // An editor that is clicked takes the keyboard, and says so
            eventbus.on("splitswitched", cancel);
            // A press anywhere else. Looked at a moment later, when an editor
            // that was pressed has closed the bar in its own way
            document.addEventListener("mousedown", pressed, true);
            // And the keyboard going elsewhere without one: into the preview,
            // whose frame keeps its presses to itself, or by a script
            box[0].addEventListener("focusout", focusLeft);

            function pressed(event) {
                if (box[0].contains(event.target)) {
                    return;
                }
                // Where the press leaves the keyboard with nothing, it goes
                // back to where closing the bar otherwise puts it
                window.addEventListener("mouseup", function() {
                    setTimeout(function() {
                        if (!openBox && (!document.activeElement || document.activeElement === document.body)) {
                            giveKeyboardBack();
                        }
                    });
                }, { capture: true, once: true });
                setTimeout(dismiss);
            }

            function focusLeft() {
                setTimeout(function() {
                    var focused = document.activeElement;
                    // Nothing has it after a press on a place that takes none
                    // (seen to above); the box still does when the whole window
                    // has lost it
                    if (focused && focused !== document.body && !box[0].contains(focused)) {
                        dismiss();
                    }
                });
            }

            /** Closes the bar and leaves the keyboard where it is going */
            function dismiss() {
                if (!closed) {
                    onCancel();
                    close(true);
                }
            }

            function triggerOnChange() {
                // The list of a bar that was closed may still arrive
                if (closed) {
                    return;
                }
                onChange && onChange(input.val(), getCurrentHighlightedItem());
            }

            function getCurrentHighlightedItem() {
                if (results.length === 0) {
                    return null;
                }
                return popup.getData(popup.getRow()).path;
            }

            function go(where) {
                var row = popup.getRow();
                var max = popup.session.getLength() - 1;

                switch (where) {
                    case "up":
                        row = Math.max(0, row - 1);
                        break;
                    case "down":
                        row = Math.min(max, row + 1);
                        break;
                    case "start":
                        row = 0;
                        break;
                    case "end":
                        row = max;
                        break;
                }

                popup.setRow(row);
            }

            function select(event) {
                var inputVal = input.val();
                var selection = inputVal;
                var selectedPath = getCurrentHighlightedItem();
                close();
                if (selection) {
                    if (selection[0] !== '/' && selectedPath) {
                        selection = selectedPath;
                    }
                    onSelect(selection, inputVal);
                } else {
                    // By default pick the item at the top of the list
                    if (selectedPath) {
                        onSelect(selectedPath, inputVal);
                    } else {
                        onCancel();
                    }
                }
                event && event.preventDefault();
            }

            openBox = { command: options.command || null, cancel: cancel, dismiss: dismiss };

            function close(leaveKeyboard) {
                closed = true;
                openBox = null;
                eventbus.removeListener("splitswitched", cancel);
                document.removeEventListener("mousedown", pressed, true);
                box[0].removeEventListener("focusout", focusLeft);
                popup.hide();
                box.remove();
                if (!leaveKeyboard) {
                    giveKeyboardBack();
                }
            }

            function giveKeyboardBack() {
                // Opened over the project picker, it gives the keyboard back to it
                var phrase = document.querySelector("#phrase");
                if (phrase) {
                    phrase.focus();
                } else {
                    editor.getActiveEditor().focus();
                }
            }

            function updateHint() {
                if (hint) {
                    hintEl.html(hint(input.val(), results));
                }
            }

            function cancel() {
                onCancel();
                close();
            }

            // Counts the lists that were asked for. An answer may come later
            // than that of a list asked for after it (the files and symbols for
            // an empty bar are looked up; "#text" is answered at once): only the
            // answer for what was asked last is shown
            var asked = 0;

            function updateResults() {
                var phrase = input.val();
                var mine = ++asked;
                return filter(phrase).then(function(results_) {
                    if (mine !== asked) {
                        return;
                    }
                    results = results_.slice(0, 500);
                    if (results.length > 0) {
                        _.each(results, function(result) {
                            result.caption = result.name;
                        });
                        handleSelect = false;
                        if (!popup.isOpen) {
                            popup.show({
                                left: 0,
                                top: 0
                            }, 14);
                            // ACE places it for the window; this one belongs
                            // in the box
                            $(popup.container).css({ top: 0, left: 0 });
                        }
                        window.results = results;
                        popup.setData(results);
                        handleSelect = true;
                    } else {
                        popup.hide();
                    }
                    updateHint();
                    lastPhrase = phrase;
                });
            }
            window.popup = popup;

            function doTab() {
                var phrase = input.val();
                if (phrase[0] === "/") {
                    // We're going to attempt to complete the next path component
                    // here.
                    var phraseParts = phrase.split("/");
                    for (var i = 0; i < results.length; i++) {
                        var result = results[i];
                        // If the prefix doesn't match: not interested
                        if (result.path.indexOf(phrase) !== 0) {
                            continue;
                        }
                        var parts = results[i].path.split("/");
                        // If the path has 1+ more path components
                        if (phraseParts.length < parts.length) {
                            input.val(phraseParts.slice(0, -1).join("/") + "/" + parts[phraseParts.length - 1] + "/");
                            updateResults();
                            return;
                        }
                    }
                    // No match? Just go down one, as usual
                    go("down");
                } else {
                    go("down");
                }
            }

        },
        /**
         * Options
         * - width
         * - height
         * - message
         * - input (if left undefined there's no input element)
         * - clickOnly: Return and Esc do not answer it, for a question that
         *   key presses meant for the editor must not decide
         *
         * One dialog is shown at a time; the next when this one is answered.
         */
        prompt: function(options) {
            var result = pendingPrompts ? lastPrompt.then(function() {
                return showPrompt(options);
            }) : showPrompt(options);
            pendingPrompts++;
            lastPrompt = result.then(function() {
                pendingPrompts--;
            });
            return result;
        },
        blockUI: function(message, noSpin) {
            $("#blockui").remove();
            blockedEl = $("<div id='blockui'>");
            $("body").append(blockedEl);
            // Text, not markup: messages can come from extension code
            blockedEl.text(message === undefined ? "" : String(message));
            if (!noSpin) {
                blockedEl.append(" <img src='/Icon.png' id='wait-logo'/>");
            }
        },
        unblockUI: function() {
            $("#blockui").remove();
        },
        showWebview: function(url) {
            if (webviewEl) {
                webviewEl.remove();
            }
            if (window.isWeb) {
                webviewEl = $("<div class='webview-wrapper'><iframe class='webview' sandbox='allow-scripts allow-forms allow-popups'>");
            } else if (window.isNodeWebkit) {
                webviewEl = $("<div class='webview-wrapper'><iframe nwdisable nwfaketop class='webview'>");
            } else {
                webviewEl = $("<div class='webview-wrapper'><webview class='webview'>");
            }
            webviewEl.find(".webview").attr("src", url);
            $("#editor-wrapper").append(webviewEl);
            webviewEl.find(".webview")[0].addEventListener(window.isWeb ? "load" : "loadstop", function() {
                webviewEl.find(".webview").focus();
            });
        },
        hideWebview: function() {
            if (webviewEl) {
                webviewEl.remove();
                zed.getService("editor").getActiveEditor().focus();
            }
        }
    };

    function showPrompt(options) {
        var editor = zed.getService("editor");
        var message = options.message || "";
        var inputText = options.input;
        var input;

        var dialogEl = makeDialog(options.width || 300, options.height || 100);
        dialogEl.html("<div>" + _.escape(message) + "</div>");
        var okButton = $("<button>OK</button>");
        var cancelButton = $("<button>Cancel</button>");

        return new Promise(function(resolve) {
            okButton.click(ok);
            cancelButton.click(cancel);

            var buttonWrapEl = $("<div class='buttons'>");
            buttonWrapEl.append(okButton);
            buttonWrapEl.append(cancelButton);

            if (inputText !== undefined) {
                input = $("<input type='text'>");
                input.val(inputText);
                dialogEl.append(input);
                input.focus();
                input.select();
            }

            dialogEl.append(buttonWrapEl);

            editor.getActiveEditor().blur();
            dialogEl.focus();
            var closed = false;
            setTimeout(function() {
                if (!closed && !options.clickOnly) {
                    $("body").bind("keyup", keyHandler);
                }
            }, 100);

            function keyHandler(event) {
                switch (event.keyCode) {
                    case keyCode('Return'):
                        ok();
                        break;
                    case keyCode('Esc'):
                        cancel();
                        break;
                }
            }

            function ok() {
                close();
                resolve(input ? input.val() : true);
            }

            function cancel() {
                close();
                resolve();
            }

            function close() {
                closed = true;
                dialogEl.remove();
                editor.getActiveEditor().focus();
                $("body").unbind("keyup", keyHandler);
            }
        });
    }

    function makeDialog(width, height) {
        var dialogEl = $('<div id="dialog">');
        dialogEl.css("height", height + "px");
        dialogEl.css("margin-top", -Math.round(height / 2) + "px");
        dialogEl.css("width", width + "px");
        dialogEl.css("margin-left", -Math.round(height / 2) + "px");

        $("body").append(dialogEl);
        return dialogEl;
    }

    register(null, {
        ui: api
    });
}
