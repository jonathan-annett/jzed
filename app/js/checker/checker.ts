/**
 * Runs ACE's syntax-checking workers: one for each document on screen that has
 * a plan (`ace_checks.ts`) and is not too large. A worker keeps a copy of the
 * document, gets each change, and checks the whole text half a second after the
 * last one. It cannot be told to stop, so it is ended when the document goes
 * off screen.
 */
import type { ZedSession } from "../../types/ace";
import type { Annotation } from "../../types/sandbox";
import { planCheck, readFindings, type CheckPlan } from "./ace_checks.ts";

/** ACE's end of the connection to a worker, as far as it is used here. */
interface WorkerClient {
    on(name: string, listener: (event: { data: unknown }) => void): void;
    call(command: string, args: unknown[]): void;
    attachToDocument(document: unknown): void;
    terminate(): void;
}

interface Running {
    /** The plan as text, to notice when it changes. */
    readonly key: string;
    readonly client: WorkerClient;
}

export interface CheckerEvents {
    /** The findings, whenever there are new ones; null when they no longer hold. */
    found(session: ZedSession, findings: Annotation[] | null): void;
    /** Whether the document would be checked, were it not so large. */
    tooLarge(session: ZedSession, tooLarge: boolean): void;
}

export class Checker {
    readonly #events: CheckerEvents;
    readonly #running = new Map<ZedSession, Running>();

    constructor(events: CheckerEvents) {
        this.#events = events;
    }

    /** Starts, changes and ends workers so that these documents are checked and no others. */
    update(shown: readonly ZedSession[]): void {
        for (const [session, { client }] of this.#running) {
            if (!shown.includes(session)) {
                // What was found stays, as nothing changes it now
                this.#running.delete(session);
                client.terminate();
            }
        }
        for (const session of new Set(shown)) {
            this.#updateOne(session);
        }
    }

    #updateOne(session: ZedSession): void {
        const plan = session.mode ? planCheck(session.mode, session.filename) : null;
        const tooLarge = !!plan && !fits(session, plan.check.maxLength);
        const running = this.#running.get(session);
        const key = plan && !tooLarge ? JSON.stringify([plan.check.file, plan.options, plan.settings]) : null;
        this.#events.tooLarge(session, tooLarge);
        if (running?.key === key) {
            return;
        }
        if (running) {
            this.#running.delete(session);
            running.client.terminate();
        }
        if (plan && key !== null) {
            this.#running.set(session, { key, client: this.#start(session, plan) });
        } else {
            this.#events.found(session, null);
        }
    }

    #start(session: ZedSession, plan: CheckPlan): WorkerClient {
        const { check, settings } = plan;
        // Not by ACE, which makes the address out of settings of its own
        const worker = new Worker(check.file);
        const client: WorkerClient = new (aceWorkerClient())(worker);
        const { mode } = session;
        const report = ({ data }: { data: unknown }) => {
            // Not one that comes between a change of mode and the next update
            if (this.#running.get(session)?.client === client && session.mode.language === mode.language) {
                this.#events.found(session, readFindings(plan, data, (row) => session.getLine(row) ?? ""));
            }
        };
        // Each worker uses one of these names for the same thing
        for (const name of ["annotate", "error", "markers"]) {
            client.on(name, report);
        }
        worker.postMessage({ init: true, module: check.module, classname: check.className });
        if (settings) {
            client.call("setOptions", [settings]);
        }
        client.attachToDocument(session.getDocument());
        return client;
    }
}

function fits(session: ZedSession, maxLength: number): boolean {
    let length = 0;
    const document = session.getDocument();
    for (let row = 0, rows = document.getLength(); row < rows; row++) {
        length += document.getLine(row).length + 1;
        if (length > maxLength) {
            return false;
        }
    }
    return true;
}

/** ACE is a classic script of the page. */
function aceWorkerClient(): new (worker: Worker) => WorkerClient {
    const { ace } = globalThis as unknown as { ace: { require(name: string): Record<string, unknown> } };
    return ace.require("ace/worker/worker_client").WorkerClient as new (worker: Worker) => WorkerClient;
}
