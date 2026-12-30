/** Typed events, without a page's EventTarget. */
export class Emitter<Events extends object> {
    private readonly listeners = new Map<keyof Events, Set<(event: never) => void>>();

    /** Returns what ends the subscription. */
    on<Name extends keyof Events>(name: Name, listener: (event: Events[Name]) => void): () => void {
        let set = this.listeners.get(name);
        if (!set) {
            this.listeners.set(name, set = new Set());
        }
        set.add(listener);
        return () => void set.delete(listener);
    }

    /** A listener that throws disturbs neither the others nor the session. */
    emit<Name extends keyof Events>(name: Name, event: Events[Name]) {
        for (const listener of [...this.listeners.get(name) ?? []]) {
            try {
                (listener as (event: Events[Name]) => void)(event);
            } catch (error) {
                console.error("A listener of a session failed", error);
            }
        }
    }
}
