/**
 * The entries of the context menu of the file tree (`menu_context.ts` shows
 * them, `tree.js` carries them out). An entry that cannot be used here has the
 * reason; it is shown, but disabled. What a project cannot do is asked of its
 * backend (`app/types/fs.ts`), never read off its address.
 */
import type { FileSystemBackend, FsPath } from "../../types/fs";

export type TreeAction = "open" | "split" | "preview" | "new" | "rename" | "delete" | "delete-folder" | "copy-path" | "serve" | "share";

export interface TreeTarget {
    readonly kind: "file" | "folder" | "root";
    /** With a slash in front; "" for the root. */
    readonly path: FsPath;
}

export interface ContextItem {
    /** A separator has neither of these two. */
    readonly action?: TreeAction;
    readonly label?: string;
    /** Why the entry is disabled. */
    readonly reason?: string;
}

export interface TreeMenuContext {
    readonly fs: Pick<FileSystemBackend, "refuses" | "listedOnly">;
    hasCommand(name: string): boolean;
    /** Whether the mode of this file has a preview. */
    hasPreview(path: FsPath): boolean;
    /** Why this project cannot be served, or null. */
    serveRefusal(): string | null;
    /** Null while sharing folders is turned off: then there is no such entry. `reason`: why this project cannot be shared. */
    share?(): { readonly reason: string | null } | null;
}

function entry(action: TreeAction, label: string, reason?: string | null): ContextItem {
    return reason ? { action, label, reason } : { action, label };
}

export function treeMenuItems(target: TreeTarget, { fs, hasCommand, hasPreview, serveRefusal, share }: TreeMenuContext): ContextItem[] {
    const refuses = fs.refuses ?? {};
    const groups: ContextItem[][] = [];
    if (target.kind === "file") {
        const note = fs.listedOnly?.(target.path)?.note;
        const unopened = note ? "This file cannot be opened here: " + note : undefined;
        groups.push([
            entry("open", "Open", unopened),
            ...(hasCommand("Split:Vertical Two") ? [entry("split", "Open in Split", unopened)] : []),
            ...(hasCommand("Split:Preview") && hasPreview(target.path) ? [entry("preview", "Open as Preview", unopened)] : [])
        ]);
        // Renaming writes the text of the open document to the new name
        groups.push([entry("rename", "Rename\u2026", refuses.rename ?? unopened), entry("delete", "Delete\u2026", refuses.delete)]);
        groups.push([entry("copy-path", "Copy Path")]);
    } else {
        groups.push([entry("new", "New File Here\u2026", refuses.write)]);
        if (target.kind === "folder") {
            if (hasCommand("File:Delete Tree")) {
                groups.push([entry("delete-folder", "Delete\u2026", refuses.delete)]);
            }
            groups.push([entry("copy-path", "Copy Path")]);
        } else {
            const sharing = share?.();
            const entries = [
                ...hasCommand("Tools:Static Server:Start") ? [entry("serve", "Serve This Project", serveRefusal())] : [],
                ...sharing ? [entry("share", "Share This Folder\u2026", sharing.reason)] : []
            ];
            if (entries.length) {
                groups.push(entries);
            }
        }
    }
    return groups.flatMap((group, at) => at ? [{}, ...group] : group);
}
