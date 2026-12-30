/**
 * The address of a project that is a shared session: `aceedit:` and an id that
 * this browser made up. It is shown in the address bar and kept in the history,
 * so it never holds the id of the session, its key or the pairing link; what it
 * stands for is in `session_store.ts`.
 *
 * Small on purpose, as it is loaded with the editor. The rest of the project
 * type is not (`session_project.ts`).
 */

/** What a session project's address begins with */
export const SESSION_SCHEME = "aceedit:";

/** The preference without which no session can be opened or joined */
export const SESSION_PREFERENCE = "joinSessions";

/** The preference with the name that the others see */
export const SESSION_NAME = "sessionName";

/** The local id in the address of a session project, or null */
export function sessionProjectId(url: string): string | null {
    const found = /^aceedit:([A-Za-z0-9-]{1,64})$/.exec(url);
    return found ? found[1]! : null;
}

/**
 * Whether the user has turned shared sessions on, in their own `/user.json`:
 * nothing that a project or an extension sets counts. Read from the file, since
 * the filesystem of a project is there before the configuration is loaded.
 */
export async function sessionsTurnedOn(configfs: { readFile(path: string): Promise<string> }): Promise<boolean> {
    try {
        const { JSON5 } = globalThis as unknown as { JSON5: { parse(text: string): { preferences?: Record<string, unknown> } | null } };
        return JSON5.parse(await configfs.readFile("/user.json"))?.preferences?.[SESSION_PREFERENCE] === true;
    } catch {
        return false;
    }
}

/**
 * The key in localStorage that says project `id` is kept in this browser. It goes
 * first when the project is deleted, so that every tab can see at once.
 */
export const projectMarker = (id: string) => "zedSessionProject:" + id;

/** Whether this browser keeps any session project, opened or not. Asks no database, so it can be asked while the editor starts */
export const sessionsKept = () => Object.keys(localStorage).some((key) => key.startsWith(projectMarker("")));

/** Whether this address is of a session project that has been deleted here */
export function sessionProjectGone(url: string): boolean {
    const id = sessionProjectId(url);
    return id !== null && localStorage.getItem(projectMarker(id)) === null;
}

/** The database of the editor's own things for a project, such as its symbols (`db.js`) */
export const projectDatabaseName = (url: string) => url.replace(/[^\w]+/g, "_");
