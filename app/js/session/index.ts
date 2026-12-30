/**
 * Taking part in a session of aceedit, or of a later jzed: the joiner's side of
 * the session protocol, version 1, with the additions that a holder may
 * announce.
 *
 * The written description of the session protocol is not part of this
 * repository yet. The code and the test vectors under
 * `unit/fixtures/session-protocol/` are what there is. Comments name its
 * sections by number all the same.
 *
 * Load it with `import()` only when a session is used: it brings Yjs. It has no
 * interface of its own and needs no page; see environment.ts.
 */
export { COLORS, displayName, type Awareness, type OwnView, type Peer } from "./awareness.ts";
export { SessionClient, type SessionClientOptions, type SessionSummary } from "./client.ts";
export { LocalOrigin, MAX_FILE_BYTES, MAX_SAVED_BYTES, MAX_SESSION_BYTES, type RefusedEntry, type SharedDocument, type SharedFile } from "./document.ts";
export type { Environment, SocketConstructor, SocketLike } from "./environment.ts";
export { SessionError, type SessionErrorCode } from "./errors.ts";
export { DATABASE, IndexedDbStorage } from "./indexed_db.ts";
export type { Feature } from "./features.ts";
export type { DiskState, FolderList, ListedFile, OpenOutcome, OpenRefusal, Receipt, SharedFolder } from "./folder.ts";
export type { Pairing, PairingOutcome, SessionTicket } from "./pairing.ts";
export { ALL_PERMISSIONS, LOCAL_PERSON, type LocalParticipant, type Participant, type ParticipantKind, type Permission } from "./participants.ts";
export type { Session, SessionOptions } from "./session.ts";
export type { ConnectionState, EndReason, FilesChange, SessionEvents, SessionInfo } from "./session_events.ts";
export { textEdits, wellFormed, type TextEdit } from "./text_change.ts";
export { MemoryStorage, type SessionRecord, type SessionStorage } from "./storage.ts";
export { undoManager } from "./undo.ts";
