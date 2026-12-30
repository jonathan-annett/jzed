/**
 * Who takes part in a session.
 *
 * Version 1 of the protocol knows two roles and a random id for each opened
 * session, no more: no name, no kind, and everybody may do everything. The types
 * here are wider, so that the code around them need not change when a later
 * version says more. An addition (`awareness.ts`) carries a name, the kind and
 * the Yjs client id of the sender, which ties edits to a participant. All of it
 * is only what that device says of itself.
 *
 * Where later fields would go (the session protocol, section 10):
 * - The features spoken: after the client id in a presence message, which
 *   version 1 ignores there.
 * - Permissions: only the holder can enforce them, and only once each
 *   participant has a key or signature of its own. Until then they are a promise
 *   that this library keeps for its own side (`LocalParticipant`).
 * - Annotations and proposals: messages or document entries of their own, each
 *   with an id, an author and a state. A proposal is not an edit, so it must not
 *   be written into `files`; accepting one is an edit by who accepts it.
 */
import type { WireRole } from "./relay.ts";

export type ParticipantKind = "person" | "device" | "agent";

/** From least to most; each is given by itself, `edit` does not include the others. */
export type Permission = "read" | "annotate" | "propose" | "edit";

export const ALL_PERMISSIONS: readonly Permission[] = ["read", "annotate", "propose", "edit"];

/** Somebody else in the session, as far as presence tells. */
export interface Participant {
    /** Stays the same across reconnections, and is new each time the session is opened */
    clientId: string;
    role: WireRole;
    /** Null: presence does not say. See `Peer` in `awareness.ts` */
    kind: ParticipantKind | null;
    /** In version 1 always all of them: everybody has the same key */
    permissions: readonly Permission[];
}

/** This side. */
export interface LocalParticipant {
    kind: ParticipantKind;
    /** Kept by this library: without `edit` it changes no file of the session */
    permissions: readonly Permission[];
}

export const LOCAL_PERSON: LocalParticipant = { kind: "person", permissions: ALL_PERMISSIONS };
