/** Makes a browser project of a repository on GitHub: all of its files, or nothing */
import { Cancelled, checkOf, counted, startPhase, type Progress } from "./progress.ts";
import type { ProjectRecord, ProjectStore } from "./store.ts";
import type { ZipLimits } from "./read.ts";
import type { RepositoryAddress } from "./github_address.ts";
import { readRepository, type Fetcher } from "./github_fetch.ts";
import type { LeftOut } from "./github_listing.ts";
import { originOf, sourceOf } from "./github_origin.ts";

/** How often it is looked whether the user has pressed Cancel, to stop requests that are under way */
const LOOK_EVERY = 50;

export interface MadeProject {
    readonly record: ProjectRecord;
    /** What the repository has and the project does not */
    readonly leftOut: readonly LeftOut[];
}

export interface MakeOptions {
    readonly fetcher: Fetcher;
    readonly progress: Progress;
    readonly cancelled: () => boolean;
    readonly limits?: ZipLimits;
    /** True if `fetcher` adds a token: see `FetchOptions` */
    readonly withToken?: boolean;
    /** Called when the list of files is known, with the bytes that it states, before a file is fetched. May throw */
    readonly beforeFiles?: (bytes: number) => Promise<void>;
    /** The project is read only from the start: the user can switch that off in its sign */
    readonly readOnly?: boolean;
}

/**
 * Fetches the repository and makes the project, named after the repository.
 * Rejects with `Cancelled` soon after `cancelled()` is true, and then, as
 * after any other failure, nothing of it is in the store.
 */
export async function makeFromGithub(store: ProjectStore, address: RepositoryAddress, { fetcher, progress, cancelled, limits, withToken, beforeFiles, readOnly }: MakeOptions): Promise<MadeProject> {
    const stop = new AbortController();
    const look = setInterval(() => {
        if (cancelled()) {
            stop.abort();
        }
    }, LOOK_EVERY);
    const check = checkOf(cancelled);
    let failure: unknown;
    try {
        startPhase(progress, "list", 0);
        const { commit, listing, access, files } = await readRepository(address, { fetcher, signal: stop.signal, ...limits ? { limits } : {}, ...withToken ? { withToken } : {} });
        check();
        await beforeFiles?.(listing.bytes);
        check();
        const fetched = Date.now();
        // The store reports what a file's `read` throws as trouble of its own: the first is kept, to be said as it is
        const watched = files.map(({ path, read }) => ({
            path,
            read: () => read().catch((error: unknown) => {
                failure ??= error;
                throw error;
            })
        }));
        const record = await store.create(counted(watched, progress, "fetch", check), address.repo,
            sourceOf(address, commit, fetched, access), originOf(address, commit, fetched, listing, access), true, readOnly === true);
        if (cancelled()) {
            await store.delete(record.id);
            throw new Cancelled();
        }
        return { record, leftOut: listing.leftOut };
    } catch (error) {
        throw cancelled() ? new Cancelled() : failure ?? error;
    } finally {
        clearInterval(look);
        // Whatever is still under way stops
        stop.abort();
    }
}
