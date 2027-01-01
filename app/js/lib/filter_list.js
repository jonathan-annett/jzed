import keyCode from "./key_code.js";
import { debug } from "./debug_log.ts";

/**
 * - inputEl
 * - resultsEl
 * - list // {name: ..., html: ...}
 * - onSelect
 * - onUpdate
 * - onCancel
 * - onDelete
 * - canDelete // which entries onDelete takes: each of them gets an "x" to click
 */
export default function(options) {
    var inputEl = options.inputEl;
    var resultsEl = options.resultsEl;
    var list = options.list;
    var onSelect = options.onSelect;
    var onUpdate = options.onUpdate;
    var onCancel = options.onCancel;
    var onDelete = options.onDelete;
    var canDelete = options.canDelete;

    var lastFilterPhrase = inputEl.val();

    var selectIdx = 0;

    function getFilteredList() {
        var filterPhrase = inputEl.val().toLowerCase();
        return list.filter(function(p) {
            if (p.section) {
                return true;
            }
            return p.name.toLowerCase().indexOf(filterPhrase) !== -1;
        });
    }

    function getFilteredListLength() {
        var count = 0;
        var filterPhrase = inputEl.val().toLowerCase();
        list.forEach(function(p) {
            if (p.section) {
                return;
            }
            if (p.name.toLowerCase().indexOf(filterPhrase) !== -1) {
                count++;
            }
        });
        return count;
    }

    // The "x" at the right of an entry that can be removed. Not a Tab stop: the
    // keyboard has the remove keys
    function removeButton(item) {
        var button = document.createElement("button");
        button.type = "button";
        button.className = "remove";
        button.tabIndex = -1;
        button.textContent = "\u00d7";
        button.setAttribute("aria-label", "Remove " + item.name + " from this list");
        return button;
    }

    function update() {
        var filtered = getFilteredList();

        resultsEl.empty();
        var idx = 0;
        filtered.forEach(function(item) {
            var el;
            if (item.section) {
                el = $("<div class='section'>");
                el.text(item.section);
                resultsEl.append(el);
            } else {
                el = $("<a href='#'>");
                el.data("info", item);
                var html = item.html;
                if(item.key) {
                    html += '<span class="meta">Alt-' + item.key + '</span>';
                }
                el.html(html);
                el.data("idx", idx);
                if (idx === selectIdx) {
                    el.addClass("active");
                }
                if (onDelete && canDelete && canDelete(item)) {
                    // Beside the link, not in it: a click on it is no click on the entry
                    resultsEl.append($("<div class='removable'>").append(el, removeButton(item)));
                } else {
                    resultsEl.append(el);
                }
                idx++;
            }
        });

        onUpdate && onUpdate();
    }

    function updateSelection(noScroll) {
        var els = resultsEl.find("a");
        els.removeClass("active");
        var selectedEl = els.eq(selectIdx);
        if (selectedEl.length > 0) {
            selectedEl.addClass("active");
            if (!noScroll) {
                selectedEl[0].scrollIntoView(false);
            }
        }
    }

    function keyUpHandler() {
        if (lastFilterPhrase != inputEl.val()) {
            selectIdx = 0;
            lastFilterPhrase = inputEl.val();
            update();
        }
    }

    // Command (on a Mac, which may have no Delete key) or Ctrl, with Backspace or Delete
    function isRemoveKey(event) {
        if (event.altKey || event.shiftKey) {
            return false;
        }
        if (ace.require("ace/lib/useragent").isMac) {
            return event.ctrlKey !== event.metaKey;
        }
        return event.ctrlKey && !event.metaKey;
    }

    function keyHandler(event) {
        // The command prompt, open over the picker, has these keys
        if (event.target.closest("#goto")) {
            return;
        }
        var selectedEl;
        switch (event.keyCode) {
            case keyCode('Return'):
                // A screen reader can give an "x" the keyboard: Return then presses that
                if (event.target.closest("button.remove")) {
                    return;
                }
                selectedEl = resultsEl.find("a").eq(selectIdx);
                if (selectedEl.length > 0) {
                    selectedEl.click();
                    // inputEl.val("");
                    // update();
                    event.preventDefault();
                } else {
                    onSelect({
                        name: inputEl.val(),
                        notInList: true
                    });
                    cleanup();
                }
                break;
            case keyCode('PgUp'):
                selectIdx = Math.max(0, selectIdx - 10);
                break;
            case keyCode('Up'):
                selectIdx = Math.max(0, selectIdx - 1);
                break;
            case keyCode('Down'):
                selectIdx = Math.min(getFilteredListLength() - 1, selectIdx + 1);
                break;
            case keyCode('PgDown'):
                selectIdx = Math.min(getFilteredListLength() - 1, selectIdx + 10);
                break;
            case keyCode('Tab'):
                if (event.shiftKey) {
                    // Up
                    selectIdx = Math.max(0, selectIdx - 1);
                } else {
                    // Down
                    selectIdx = Math.min(getFilteredList().length - 1, selectIdx + 1);
                }
                event.preventDefault();
                event.stopPropagation();
                break;
            case keyCode('Esc'):
                inputEl.val("");
                update();
                onCancel && onCancel();
                cleanup();
                break;
            case keyCode('Backspace'):
            case keyCode('Delete'):
                // Alone these keys edit the filter's text, and remove nothing
                if (!onDelete || !isRemoveKey(event)) {
                    break;
                }
                event.preventDefault();
                selectedEl = resultsEl.find("a").eq(selectIdx);
                onDelete && onDelete(selectedEl.data("info"));
                update();
                break;
        }
        if(event.altKey) {
            debug("Key", event);
            var filteredItems = getFilteredList();
            filteredItems.forEach(function(item) {
                if(item.key && item.key.charCodeAt(0) === event.keyCode) {
                    cleanup();
                    onSelect(item);
                }
            });
        }
        updateSelection();
    }

    function clickHandler(event) {
        // The click may have hit the entry's picture or its key: the entry is the link around them
        var info = $(event.target).closest("a").data("info");
        if (!info) {
            return;
        }
        cleanup();
        onSelect(info);
    }

    // As the remove keys on that entry
    function removeClickHandler(event) {
        inputEl.focus();
        // The second click of a double click would take the entry that has moved up
        // under the pointer
        if (event.originalEvent.detail > 1) {
            return;
        }
        var entry = $(event.currentTarget).prev("a");
        selectIdx = entry.data("idx");
        onDelete(entry.data("info"));
        update();
    }

    function cleanup() {
        $("body").off("keydown", keyHandler);
        resultsEl.off("click", "a", clickHandler);
        resultsEl.off("click", "button.remove", removeClickHandler);
        resultsEl.off("mouseover", "a, button.remove", mouseOverHandler);
        inputEl.off("keyup", keyUpHandler);
        window.removeEventListener("mousemove", mouseMoveHandler, true);
    }

    // Where the mouse was last moved to, also over a dialog
    var mouse = null;

    function mouseMoveHandler(event) {
        mouse = event;
    }

    function mouseOverHandler(event) {
        // A dialog that closes uncovers the entry under a mouse that rests: the
        // next key would be for that one
        var at = event.originalEvent;
        if (mouse && at && at.clientX === mouse.clientX && at.clientY === mouse.clientY) {
            return;
        }
        // The pointer may be on the entry's picture, its key or its "x"
        var entry = $(event.currentTarget);
        selectIdx = (entry.is("button") ? entry.prev("a") : entry).data("idx");
        updateSelection(true);
    }

    inputEl.keyup(keyUpHandler);
    resultsEl.on("click", "a", clickHandler);
    resultsEl.on("click", "button.remove", removeClickHandler);
    resultsEl.on("mouseover", "a, button.remove", mouseOverHandler);
    $("body").keydown(keyHandler);
    window.addEventListener("mousemove", mouseMoveHandler, true);

    update();
    // For a list that changes later, after a question
    return {
        update: update
    };
};
