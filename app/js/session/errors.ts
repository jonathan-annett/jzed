/**
 * Errors of the session library, told apart by `code`. Messages are for
 * developers and never contain a key, a link or text of a file.
 */
export type SessionErrorCode =
    /** Not a pairing link, or not a complete one */
    | "bad-link"
    /** The link is for a relay that is not on the list */
    | "unknown-relay"
    /** A record, an id or a key that does not have the right form */
    | "bad-record"
    /** A path that must not be used */
    | "bad-path"
    /** Creating a file that is there, or differs only in case or Unicode form */
    | "file-exists"
    | "no-such-file"
    /** The shared entry holds something else than plain text */
    | "not-plain-text"
    /** Over what the holder saves (it stops saving without saying so) */
    | "file-too-large"
    /** Over what fits into one message, so that no new device could join */
    | "session-too-large"
    /** The text is no longer the one that the caller started from */
    | "changed"
    /** Creating a file before another device has answered */
    | "not-synced"
    /** This participant may not do that */
    | "not-permitted"
    /** The session was left, forgotten or revoked */
    | "ended"
    /**
     * Nobody answered though the holder keeps coming back: an answer that is one message over the relay's
     * limit closes its sender, each time anew (the session protocol, section 11, row 3)
     */
    | "cannot-sync"
    /** The offline copy could not be written or read */
    | "storage"
    /** The offline copy or the record could not be deleted */
    | "not-deleted"
    /** Holder only: this project cannot be shared */
    | "cannot-host"
    /** Holder only: the folder is trusted and has extensions of its own */
    | "has-extensions"
    /** Holder only: another tab holds the session of this project, or this one no longer may */
    | "held-elsewhere"
    /** Holder only: a file could not be shared; `reason` in the message */
    | "not-shared"
    /** Holder only: there is no connection to the relay, so nothing was changed there */
    | "unreachable"
    /** Holder only: some texts are nowhere but in the session, which was to be deleted */
    | "unsaved";

export class SessionError extends Error {
    override name = "SessionError";
    constructor(readonly code: SessionErrorCode, message: string, readonly path?: string) {
        super(message);
    }
}
