/**
 * The editor's own documents (the start page, the log, the command reference
 * and so on) are named `zed::…`. They are not files of the project: the file
 * tree does not list them, and they cannot be renamed or deleted.
 */
export function isInternalDocument(path: string): boolean {
    return path.startsWith("zed::");
}

/**
 * Whether a document with this name stands for a file of the project. A split
 * that nothing has been opened in has a document with no name.
 */
export function isProjectFile(path: string | undefined): path is string {
    return !!path && !isInternalDocument(path);
}
