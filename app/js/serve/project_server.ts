/**
 * The editor's side of the static server: which file, or which text, answers a
 * request of the project's host. It only reads, and leaves no trace of having
 * read: `openFile` of the backends does not count as the editor having seen a
 * file, since that is what allows a later save to replace it.
 * See docs/static-server.md.
 */
import type { FileSystemBackend, FsPath } from "../../types/fs";
import type { ServeReply } from "../../serve_protocol.ts";
import { FsError } from "../fs/fs_error.ts";
import { contentTypeOf } from "./content_types.ts";
import { addressOf, fileRefusal, readRequestPath } from "./request_path.ts";

/** Requests worked on at the same time. */
const MAX_ACTIVE = 8;
/** Requests that may wait for that: a page with more files than this is told to come back. */
const MAX_WAITING = 1000;
/** Most files on the page that lists the project. */
const MAX_LISTED = 5000;
/** Most messages for the log: a page can cause as many as it likes. */
const MAX_LOGGED = 200;

/** The last answer to a request. */
export type Answer = Exclude<ServeReply, { type: "accepted" }>;

/** The part of an editor session that says whether it has text that no file has. */
export interface OpenDocument {
    readonly dirty?: boolean;
    readonly dontPersist?: boolean;
    readonly discarded?: boolean;
    getValue(): string;
}

/** What is served, and how. */
export interface ServedProject {
    readonly fs: Pick<FileSystemBackend, "openFile">;
    /** The open documents by path: `getSessions()` of the session manager. */
    documents(): Readonly<Record<FsPath, OpenDocument>>;
    /**
     * The files of the project, for the page that lists them. Pass the list that
     * the editor already has: `listFiles` of a folder walks through it, and the
     * editor then no longer notices what is new in it.
     */
    files(): Promise<readonly FsPath[]>;
    /** Whether the pages may reach other sites. */
    readonly network: boolean;
    /** Hears why a request was refused or failed. The page is not told. */
    log?(message: string, error?: unknown): void;
}

function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

/** The page for a project without `index.html`: links to its files, except those that are not served. */
export function listingPage(files: readonly FsPath[]): string {
    const served = files.filter((path) => fileRefusal(path) === null).sort();
    const items = served.slice(0, MAX_LISTED).map((path) =>
        `<li><a href="${escapeHtml(addressOf(path))}">${escapeHtml(path.slice(1))}</a></li>`);
    const more = served.length - items.length;
    return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Files of this project</title>
<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;margin:2em}</style>
<h1>Files of this project</h1>
<p>There is no index.html, so here is a list.</p>
<ul>
${items.join("\n")}
</ul>
${more > 0 ? `<p>And ${more} more.</p>\n` : ""}`;
}

/** Answers requests for one project. */
export class ProjectServer {
    private readonly project: ServedProject;
    private active = 0;
    private logged = 0;
    private readonly waiting: (() => void)[] = [];

    constructor(project: ServedProject) {
        this.project = project;
    }

    /** The answer to a request for `address`, a percent-encoded path. Never rejects. */
    async answer(address: string): Promise<Answer> {
        if (this.active >= MAX_ACTIVE) {
            if (this.waiting.length >= MAX_WAITING) {
                return { type: "none", reason: "busy" };
            }
            // Its place is handed over by the request that ends
            await new Promise<void>((resolve) => this.waiting.push(resolve));
        } else {
            this.active++;
        }
        try {
            return await this.find(address);
        } catch (error) {
            this.log("Could not serve " + address.slice(0, 200), error);
            return { type: "none", reason: error instanceof FsError && error.code === "permission" ? "permission" : "failed" };
        } finally {
            const next = this.waiting.shift();
            if (next) {
                next();
            } else {
                this.active--;
            }
        }
    }

    private log(message: string, error?: unknown): void {
        if (this.logged++ < MAX_LOGGED) {
            this.project.log?.(message, error);
        }
    }

    private async find(address: string): Promise<Answer> {
        const request = readRequestPath(address);
        if ("refused" in request) {
            // The page sees no difference from a file that is not there
            this.log(`Not served: ${address.slice(0, 200)} (${request.refused})`);
            return this.notFound();
        }
        const { path, folder } = request;
        if (!folder) {
            return await this.open(path) ??
                // With the slash, relative links on the page work
                (await this.open(path + "/index.html") ? { type: "moved", location: addressOf(path) + "/" } : this.notFound());
        }
        const index = await this.open((path === "/" ? "" : path) + "/index.html");
        if (index) {
            return index;
        }
        return path === "/" ? this.page(listingPage(await this.project.files())) : this.notFound();
    }

    private async notFound(): Promise<Answer> {
        const page = await this.open("/404.html");
        return page ? { ...page, status: 404 } : { type: "none", reason: "not-found" };
    }

    private page(html: string): Answer & { type: "file" } {
        return this.reply(new Blob([html]), "text/html; charset=utf-8");
    }

    private reply(file: Blob, contentType: string): Answer & { type: "file" } {
        return { type: "file", status: 200, contentType, network: this.project.network, file };
    }

    /** The text on screen if it is not saved, else the file; `null` if there is neither. */
    private async open(path: FsPath): Promise<Answer & { type: "file" } | null> {
        const documents = this.project.documents();
        const document = Object.hasOwn(documents, path) ? documents[path] : undefined;
        if (document?.dirty && !document.dontPersist && !document.discarded) {
            return this.reply(new Blob([document.getValue()]), contentTypeOf(path, true));
        }
        if (!this.project.fs.openFile) {
            throw new FsError("unsupported", path, "This kind of project cannot be served");
        }
        try {
            return this.reply(await this.project.fs.openFile(path), contentTypeOf(path));
        } catch (error) {
            if (error === 404) {
                return null;
            }
            throw error;
        }
    }
}
