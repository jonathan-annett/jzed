/**
 * Which file is shown when a project that was fetched or unpacked is opened for
 * the first time: its readme, if it has one at the top.
 */

/** Without regard to case, the most wanted first. `preview`: Markdown, which is shown with its preview beside it */
const WANTED: readonly { readonly name: string; readonly preview: boolean }[] = [
    { name: "readme.md", preview: true },
    { name: "readme.markdown", preview: true },
    { name: "readme.mdown", preview: true },
    { name: "readme.txt", preview: false },
    { name: "readme.rst", preview: false },
    { name: "readme", preview: false }
];

export interface Readme {
    /** As it is written in the project */
    readonly name: string;
    /** Whether it is to be shown with its preview, if the editor has one for it */
    readonly preview: boolean;
}

/**
 * `names`: of the files at the top of the project, not of its folders and of
 * nothing below. Null if none of them is a readme. Of names that differ only
 * by case, the one that sorts first, character by character (`README.md`
 * before `Readme.md` before `readme.md`).
 */
export function chooseReadme(names: Iterable<string>): Readme | null {
    const all = [...names];
    for (const { name, preview } of WANTED) {
        const found = all.filter((candidate) => candidate.toLowerCase() === name).sort((a, b) => a < b ? -1 : a > b ? 1 : 0)[0];
        if (found !== undefined) {
            return { name: found, preview };
        }
    }
    return null;
}
