/**
 * Whether a project can be served, and at which address. Small, as it is loaded
 * with the editor; the rest of the static server comes with the first Start.
 */
import { newServeLabel, roleOf, serveOriginOf } from "../../deployment.ts";
import { folderId } from "../fs/local_folders.ts";
import { browserProjectId } from "../fs/zip_address.ts";
import { serveLabelKey } from "./label.ts";

/**
 * Folders on this device, browser projects and the scratch project. Not the configuration, which
 * holds the user's settings and the data of packages, nor the manual.
 */
export function isServable(projectUrl: string): boolean {
    return projectUrl === "scratch:" || folderId(projectUrl) !== null || browserProjectId(projectUrl) !== null;
}

/**
 * The origin at which this project is served, always the same one, so that a
 * site keeps its own storage. `null` if this editor's address has none.
 */
export function servedOriginFor(projectUrl: string): string | null {
    const role = roleOf(location.origin);
    if (role?.kind !== "editor") {
        return null;
    }
    const known = serveOriginOf(role.deployment, localStorage.getItem(serveLabelKey(projectUrl)) ?? "");
    if (known) {
        return known;
    }
    const label = newServeLabel();
    const origin = serveOriginOf(role.deployment, label);
    if (origin) {
        localStorage.setItem(serveLabelKey(projectUrl), label);
    }
    return origin;
}
