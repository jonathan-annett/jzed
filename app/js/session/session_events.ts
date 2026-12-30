import type { Peer } from "./awareness.ts";
import type { SessionError } from "./errors.ts";
import type { Feature } from "./features.ts";
import type { Participant } from "./participants.ts";

/**
 * - `connecting`: no connection yet
 * - `syncing`: connected, nobody has answered. Lasts as long as we are alone
 * - `synced`: some device answered on this connection. That is weak: it may lack
 *   things itself, so a missing file may still come
 * - `offline`: connection lost, trying again after a while
 * - `ended`: for good
 */
export type ConnectionState = "connecting" | "syncing" | "synced" | "offline" | "ended";

export type EndReason =
    /** Closed on this side; record and offline copy stay */
    | "left"
    /** Deleted on this side, here or in another tab */
    | "forgotten"
    /** Ended by the holder; record and offline copy are deleted */
    | "revoked";

export interface FilesChange {
    added: string[];
    removed: string[];
    /** The path has another text now: whoever held on to the old one must take the new */
    replaced: string[];
    /** The text itself changed */
    changed: string[];
    /** The holder renamed a file in this very change. `to` is also in `added` */
    renamed: { from: string; to: string } | null;
    /** Made by this side */
    local: boolean;
    /**
     * Yjs ids of those who inserted something. Deletions carry no author in Yjs,
     * so a change that only deletes names nobody.
     */
    clients: number[];
}

export interface SessionInfo {
    /** Name of the folder, or null. From the other side: text only */
    folder: string | null;
    /** The holder's description. From the other side: text only */
    device: string;
    /** File that the holder showed last; it may not be in the list */
    active: string | null;
}

export interface SessionEvents {
    state: ConnectionState;
    /** Presence changed */
    participants: readonly Participant[];
    /** What the others tell of themselves is another: names, open files, cursors. At most ten times a second */
    peers: readonly Peer[];
    files: FilesChange;
    info: SessionInfo;
    /** The holder announced something else than before */
    features: ReadonlySet<Feature>;
    /** The list of the folder may be another: `folder.list()` */
    list: null;
    /** What is known of the holder's disk may be another: `folder.receipt()`, `folder.diskState()` */
    disk: null;
    /** The session goes on, except where an `ended` follows */
    error: SessionError;
    /** Comes once, and nothing after it but an `error` with the code `not-deleted` */
    ended: EndReason;
}
