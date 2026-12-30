/**
 * The entries of the menu bar (the "Traditional" layout). Every command named
 * here must exist: an entry without one is silently left out of the menu
 * (tests/menu.spec.ts checks). Commands that a web page cannot carry out
 * (version control, listing, maximizing or minimizing windows) have no entry.
 */

export interface MenuItem {
    /** Left out for a separator. */
    readonly name?: string;
    readonly command?: string;
    readonly items?: readonly MenuItem[];
}

const menu: readonly MenuItem[] = [{
    name: "File",
    items: [{
        name: "New",
        command: "File:New"
    }, {
        name: "Open (Goto)",
        command: "Navigate:Goto"
    }, {
        name: "Open (Tree)",
        command: "Navigate:File Tree"
    }, {}, {
        name: "Delete",
        command: "File:Delete"
    }, {
        name: "Rename",
        command: "File:Rename"
    }, {
        name: "Copy",
        command: "File:Copy"
    }, {}, {
        name: "Reload Filelist",
        command: "Navigate:Reload Filelist"
    }, {
        // These three only in a browser project: the first if it has a zip, the second if not
        name: "Save Zip\u2026",
        command: "Project:Save Zip"
    }, {
        name: "Download as Zip\u2026",
        command: "Project:Download As Zip"
    }, {
        name: "Convert to Local Folder\u2026",
        command: "Project:Convert To Local Folder"
    }, {
        // Only while sharing folders is turned on
        name: "Share This Folder\u2026",
        command: "Session:Share This Folder"
    }, {
        // These three only while shared sessions are turned on
        name: "Get All Files of the Session",
        command: "Session:Get All Files"
    }, {
        name: "Join a Shared Session",
        command: "Session:Join a Shared Session"
    }, {
        name: "Shared Sessions",
        command: "Session:Shared Sessions"
    }, {}, {
        name: "Close",
        command: "Window:Close"
    }]
}, {
    name: "Edit",
    items: [{
        name: "Undo",
        command: "Edit:Undo"
    }, {
        name: "Redo",
        command: "Edit:Redo"
    }, {
        name: "Complete",
        command: "Edit:Complete"
    }, {
        name: "Multiple Cursors",
        items: [{
            name: "Add At Next Instance",
            command: "Cursor:Multiple:Add At Next Instance Of Identifier"
        }, {
            name: "Add At Previous Instance",
            command: "Cursor:Multiple:Add At Previous Instance Of Identifier"
        }, {
            name: "Add Above",
            command: "Cursor:Multiple:Add Above"
        }, {
            name: "Add Below",
            command: "Cursor:Multiple:Add Below"
        }, {
            name: "Add Above Skip Current",
            command: "Cursor:Multiple:Add Above Skip Current"
        }, {
            name: "Add Below Skip Current",
            command: "Cursor:Multiple:Add Below Skip Current"
        }, {
            name: "Align cursors",
            command: "Cursor:Multiple:Align cursors"
        }]
    }, {
        name: "Macro",
        items: [{
            name: "Toggle Recording",
            command: "Macro:Toggle Recording"
        }, {
            name: "Replay",
            command: "Macro:Replay"
        }]
    }, {}, {
        name: "Remove Line",
        command: "Edit:Remove Line"
    }, {
        name: "Toggle Comment",
        command: "Edit:Toggle Comment"
    }, {
        name: "Copy Lines Up",
        command: "Edit:Copy Lines Up"
    }, {
        name: "Move Lines Up",
        command: "Edit:Move Lines Up"
    }, {
        name: "Copy Lines Down",
        command: "Edit:Copy Lines Down"
    }, {
        name: "Move Lines Down",
        command: "Edit:Move Lines Down"
    }]
}, {
    name: "Goto",
    items: [{
        name: "Anything",
        command: "Navigate:Goto"
    }, {
        name: "Line",
        command: "Navigate:Line"
    }, {
        name: "Path Under Cursor",
        command: "Navigate:Path Under Cursor"
    }, {}, {
        name: "Lookup Symbol",
        command: "Navigate:Lookup Symbol"
    }, {
        name: "Lookup Symbol In File",
        command: "Navigate:Lookup Symbol In File"
    }, {
        name: "Lookup Symbol Under Cursor",
        command: "Navigate:Lookup Symbol Under Cursor"
    }]
}, {
    name: "Find",
    items: [{
        name: "Find",
        command: "Find:Find"
    }, {
        name: "Find Case Insensitive",
        command: "Find:Find Case Insensitive"
    }, {}, {
        name: "Next",
        command: "Find:Next"
    }, {
        name: "Previous",
        command: "Find:Previous"
    }, {
        name: "All",
        command: "Find:All"
    }, {}, {
        name: "Next Instance Of Identifier",
        command: "Find:Next Instance Of Identifier"
    }, {
        name: "Previous Instance Of Identifier",
        command: "Find:Previous Instance Of Identifier"
    }, {}, {
        name: "Find In Project",
        command: "Find:Find In Project"
    }]
}, {
    name: "Split",
    items: [{
        name: "One",
        command: "Split:One"
    }, {
        name: "Vertical Two",
        command: "Split:Vertical Two"
    }, {
        name: "Vertical Three",
        command: "Split:Vertical Three"
    }, {
        name: "Preview",
        command: "Split:Preview"
    }, {}, {
        name: "Switch Focus",
        command: "Split:Switch Focus"
    }, {}, {
        name: "Move To First",
        command: "Split:Move To First"
    }, {
        name: "Move To Second",
        command: "Split:Move To Second"
    }, {
        name: "Move To Third",
        command: "Split:Move To Third"
    }]
}, {
    name: "Tools",
    items: [{
        name: "Run Command",
        command: "Command:Enter Command"
    }, {}, {
        name: "Beautify",
        command: "Tools:Beautify"
    }, {
        name: "Preview",
        command: "Tools:Preview"
    }, {
        name: "Compile",
        command: "Tools:Compile"
    }, {
        name: "Document Stats",
        command: "Tools:Document Statistics"
    }, {}, {
        name: "Static Server",
        items: [{
            name: "Start",
            command: "Tools:Static Server:Start"
        }, {
            name: "Stop",
            command: "Tools:Static Server:Stop"
        }]
    }, {}, {
        name: "Package Manager",
        command: "Tools:Zpm:Installed Packages"
    }, {
        name: "Reindex Project",
        command: "Tools:Index Project"
    }]
}, {
    name: "Configuration",
    items: [{
        name: "Preferences",
        command: "Configuration:Preferences"
    }, {
        name: "Snippets",
        command: "Snippets:List"
    }, {
        name: "Themes",
        command: "Configuration:Preferences:Themes"
    }, {}, {
        name: "Increase Font Size",
        command: "Configuration:Preferences:Increase Font Size"
    }, {
        name: "Decrease Font Size",
        command: "Configuration:Preferences:Decrease Font Size"
    }, {
        name: "Toggle Show Gutter",
        command: "Configuration:Preferences:Toggle Show Gutter"
    }, {
        name: "Toggle Show Invisibles",
        command: "Configuration:Preferences:Toggle Show Invisibles"
    }, {
        name: "Toggle Show Print Margin",
        command: "Configuration:Preferences:Toggle Show Print Margin"
    }, {
        name: "Toggle Word Wrap",
        command: "Configuration:Preferences:Toggle Word Wrap"
    }, {
        name: "Toggle Persistent Tree",
        command: "Configuration:Preferences:Toggle Persistent Tree"
    }, {
        name: "Toggle Menus",
        command: "Configuration:Preferences:Toggle Menus"
    }, {
        name: "Toggle Native Scroll Bars",
        command: "Configuration:Preferences:Toggle Native Scroll Bars"
    }, {
        name: "KeyBinding",
        items: [{
            name: "Zed",
            command: "Configuration:Preferences:KeyBinding:Zed"
        }, {
            name: "Vim",
            command: "Configuration:Preferences:KeyBinding:Vim"
        }]
    }, {
        name: "Reload",
        command: "Configuration:Reload"
    }]
}, {
    name: "Window",
    items: [{
        name: "New",
        command: "Window:New"
    }, {}, {
        name: "Close",
        command: "Window:Close"
    }, {
        name: "Full Screen",
        command: "Window:Fullscreen"
    }]
}, {
    name: "Help",
    items: [{
        name: "Introduction",
        command: "Help:Intro"
    }, {
        name: "Command Reference",
        command: "Help:Commands"
    }, {
        name: "View Log",
        command: "Help:View Log"
    }, {}, {
        name: "Install as an App",
        command: "Help:Install as an App"
    }]
}];

export default menu;
