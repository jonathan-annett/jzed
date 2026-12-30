/**
 * What is wrong with a document, in the gutter and as marks in the text. Two
 * sources add to it, each replacing only what it said before: ACE's workers
 * (`checker/`), and extensions (their `check` handlers and
 * `setAnnotations` of `zed/session`).
 */
import type { ZedSession } from "../../types/ace";
import type { Annotation } from "../../types/sandbox";
import InlineAnnotation, { cleanAnnotations } from "./inline_annotation.js";

export type FindingSource = "ace" | "extensions";

const found = new WeakMap<ZedSession, Record<FindingSource, Annotation[]>>();
const Marker = InlineAnnotation as unknown as new (session: ZedSession, finding: Annotation) => { remove(): void };

/** Shows these findings in place of the earlier ones of the same source. They are cleaned here. */
export function setFindings(session: ZedSession, source: FindingSource, findings: unknown): void {
    const before = found.get(session) ?? { ace: [], extensions: [] };
    const all = { ...before, [source]: cleanAnnotations(findings) as Annotation[] };
    if (!before[source].length && !all[source].length) {
        return;
    }
    found.set(session, all);
    session.annotations?.forEach((marker) => marker.remove());
    const shown = [...all.ace, ...all.extensions];
    // Without an end column there is no mark in the text
    session.annotations = shown.filter((finding) => finding.endColumn).map((finding) => new Marker(session, finding));
    session.setAnnotations(shown);
}

/** Forgets what both sources found: it was about another language. */
export function clearFindings(session: ZedSession): void {
    setFindings(session, "ace", null);
    setFindings(session, "extensions", null);
}
