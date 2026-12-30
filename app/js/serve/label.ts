/**
 * Where the random name of a project's host is kept: in localStorage, which no
 * `zed/*` call reaches. "Forget Folder" removes it.
 */
export function serveLabelKey(projectUrl: string): string {
    return "zedServeLabel:" + projectUrl;
}
