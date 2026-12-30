/**
 * Reads the shipped configuration from the archives that the build makes of
 * `app/config` (`scripts/config_archive.ts`), instead of one request per file.
 *
 * The answers must be those of the static server that holds the same files. The
 * archives answer only for what they hold. For anything else (a file that is
 * not shipped, another spelling of a path, an archive that does not load) the
 * answer is "unknown", and the caller asks the server as it would without them.
 */

import { markFirst } from "../lib/marks.ts";

/** The first archive: fetched by every page that reads the configuration. */
export interface ArchiveIndex {
    /** Path in the configuration (`/default.json`) to content. */
    readonly files: Readonly<Record<string, string>>;
    /** The second archive: the small scripts, fetched when one is first read. */
    readonly code: { readonly url: string; readonly paths: readonly string[] };
    /** Files in neither archive: path to the address of a copy under its content's name. */
    readonly separate: Readonly<Record<string, string>>;
}

/** The second archive. */
export interface ArchiveCode {
    readonly files: Readonly<Record<string, string>>;
}

/** Where a file is found. */
export type Lookup =
    | { readonly kind: "text"; readonly text: string }
    /** To be fetched from `url`, which never changes its content. */
    | { readonly kind: "url"; readonly url: string }
    /** Not known here: ask the server. */
    | { readonly kind: "unknown" };

/** The archives of one build. */
export interface ConfigArchive {
    /**
     * Fetches and parses the first archive now, so that it is there when the
     * first read asks. A failure is left for that read to try again.
     */
    preload(): void;
    /** Where the content of `path` is. Fetches the archive that holds it. */
    read(path: string): Promise<Lookup>;
    /** Whether `path` is known to be a shipped file, without fetching more than the first archive. */
    has(path: string): Promise<boolean>;
}

function has(record: Readonly<Record<string, string>>, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(record, key);
}

/**
 * Fetches a JSON file once, when first asked for. A failure is not kept, so
 * that a later read tries again, except when the server says that the file is
 * gone (a newer release has replaced it).
 */
function once<T>(url: string): () => Promise<T | null> {
    let loading: Promise<T | null> | null = null;
    return () => loading ??= fetch(url).then(async (response) => {
        if (response.ok) {
            return await response.json() as T;
        }
        console.warn("Could not load", url, response.status);
        if (response.status !== 404) {
            loading = null;
        }
        return null;
    }).catch((error: unknown) => {
        console.warn("Could not load", url, error);
        loading = null;
        return null;
    });
}

/** The archives whose first one is at `indexUrl`. */
export function openConfigArchive(indexUrl: string): ConfigArchive {
    const fetchIndex = once<ArchiveIndex>(indexUrl);
    const index = () => fetchIndex().then((archive) => {
        markFirst("config-archive");
        return archive;
    });
    let code: (() => Promise<ArchiveCode | null>) | null = null;

    return {
        preload() {
            void index();
        },
        async read(path) {
            const archive = await index();
            if (!archive) {
                return { kind: "unknown" };
            }
            if (has(archive.files, path)) {
                return { kind: "text", text: archive.files[path]! };
            }
            if (has(archive.separate, path)) {
                return { kind: "url", url: archive.separate[path]! };
            }
            if (archive.code.paths.includes(path)) {
                code ??= once<ArchiveCode>(archive.code.url);
                const files = (await code())?.files;
                return files && has(files, path) ? { kind: "text", text: files[path]! } : { kind: "unknown" };
            }
            return { kind: "unknown" };
        },
        async has(path) {
            const archive = await index();
            return !!archive &&
                (has(archive.files, path) || has(archive.separate, path) || archive.code.paths.includes(path));
        }
    };
}
