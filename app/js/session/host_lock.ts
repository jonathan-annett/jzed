/** Only one tab may hold the session of a project: two that write the same files would undo each other's work. */

export interface HostLocks {
    /**
     * Null if somebody else has it: there is no waiting and no taking over.
     * `lost` is called at once when it is taken away. The result gives it back.
     */
    take(name: string, lost: () => void): Promise<(() => void) | null>;
}

/** The part of `navigator.locks` that is used */
type LockManagerLike = Pick<LockManager, "request">;

/** Locks of the browser, over all tabs and workers of this origin. Without them nothing can be held. */
export function webLocks(manager: LockManagerLike | undefined = globalThis.navigator?.locks): HostLocks {
    return {
        take: (name, lost) => new Promise((resolve) => {
            if (!manager) {
                resolve(null);
                return;
            }
            let held = false;
            manager.request(name, { ifAvailable: true }, (lock) => {
                if (!lock) {
                    resolve(null);
                    return;
                }
                held = true;
                return new Promise<void>((release) => resolve(() => {
                    held = false;
                    release();
                }));
            }).catch(() => {
                // Refused before there was one, or stolen from this tab
                resolve(null);
                if (held) {
                    lost();
                }
            });
        })
    };
}
