/** What a browser project that is made new may be called, and the file that it starts with */
import { plainLine } from "../lib/command_failure.ts";

const MAX_NAME = 60;

/** Two names that look the same in the picker are the same here */
const asShown = (name: string) => plainLine(name.normalize("NFC"), 80).toLowerCase();

/** Why `name` cannot be the name of a new project, or null. `existing`: the names there are */
export function projectNameError(name: string, existing: readonly string[]): string | null {
    if (!asShown(name)) {
        return "Give the project a name.";
    }
    if ([...name].length > MAX_NAME) {
        return `This name is too long. It can have ${MAX_NAME} characters.`;
    }
    if (/[/\\]/.test(name)) {
        return "A name cannot have slashes in it.";
    }
    // Control characters, and those that change the direction of text
    if (/[\p{Cc}\p{Cs}\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(name)) {
        return "This name has characters in it that cannot be shown.";
    }
    if (name.startsWith(".")) {
        return "A name cannot start with a dot.";
    }
    return existing.some((other) => asShown(other) === asShown(name)) ? "There is a browser project with this name already." : null;
}

/** `name`, or `name (2)` and so on: the first that no project in `existing` is shown as */
export function uniqueName(name: string, existing: readonly string[]): string {
    const taken = new Set(existing.map(asShown));
    for (let number = 2, unique = name; ; number++) {
        if (!taken.has(asShown(unique))) {
            return unique;
        }
        unique = `${name} (${number})`;
    }
}

export const README = "README.md";

export const readmeText = (name: string) => `# ${name}

This is a **browser project**. Its files are kept inside this browser, for this site.

- There is no folder that you can find in the Finder or the Explorer. Other programs do not
  see these files.
- The files stay here between visits.
- **If you clear this site's data in the browser, they are deleted.**
- They do not follow you to another browser or another computer.

## Getting your work out

Press "Browser project" at the top right of the editor. There you find:

- "Download as Zip…" makes one zip file of the project.
- "Convert to Local Folder…" copies the files into a folder on your disk, and you go on
  there. Not every browser can do this.

You can change or delete this file.
`;
