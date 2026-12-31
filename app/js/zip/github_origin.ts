/**
 * Where a project that was fetched from GitHub came from. Two things are kept,
 * both beside the project's files and not among them:
 *
 * - in the project's record (`project.json`), its `source`: owner, repository,
 *   the branch, tag or commit as it was asked for, the commit, and when;
 * - in `origin.json`, the same and the list of the files as they were fetched,
 *   each with the id of its content in git. A later step that saves back to
 *   GitHub can tell from it what has changed since.
 */
import { plainLine } from "../lib/command_failure.ts";
import type { ProjectSource } from "./store.ts";
import { isOwner, isRepo, type RepositoryAddress } from "./github_address.ts";
import type { LeftOut, ListedFile, Listing } from "./github_listing.ts";

export type GithubSource = Extract<ProjectSource, { kind: "github" }>;

/** The `source` of the project's record. `ref` is "" if none was asked for */
export const sourceOf = ({ owner, repo, ref }: RepositoryAddress, commit: string, fetched: number): GithubSource =>
    ({ kind: "github", owner, repo, ref: ref ?? "", commit, fetched });

/** What `origin.json` holds */
export interface GithubOrigin {
    readonly version: 1;
    readonly host: "github.com";
    readonly owner: string;
    readonly repo: string;
    /** As it was asked for. Null: none, so the branch that the repository shows first */
    readonly ref: string | null;
    /** The commit that all files are of */
    readonly commit: string;
    /** When, in milliseconds since 1970 */
    readonly fetched: number;
    /** Every file that was fetched, as it was then: `sha` is the id of its content in git */
    readonly files: readonly ListedFile[];
    /** What the commit has and the project does not: links, submodules */
    readonly leftOut: readonly LeftOut[];
}

export const originOf = ({ owner, repo, ref }: RepositoryAddress, commit: string, fetched: number, { files, leftOut }: Listing): GithubOrigin =>
    ({ version: 1, host: "github.com", owner, repo, ref, commit, fetched, files, leftOut });

const day = (time: number) => new Date(time).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

/**
 * "from github.com/owner/name, branch or tag main, commit 1a2b3c4, fetched 1 Jan 2027".
 * The record is read from storage: what does not look right in it is not shown.
 * `opened`: when the project was made, for a record that does not say when it was fetched.
 */
export function describeSource(source: GithubSource, opened: number): string {
    const { owner, repo, ref, commit } = source;
    const hex = /^[0-9a-f]{7,64}$/.test(commit);
    const fetched = typeof source.fetched === "number" && Number.isFinite(source.fetched) ? source.fetched : opened;
    return [
        isOwner(owner) && isRepo(repo) ? `from github.com/${owner}/${repo}` : "from GitHub",
        // A commit that was asked for by its id is named once
        ...ref === "" ? ["default branch"] : hex && commit.startsWith(ref.toLowerCase()) && ref.length >= 7 ? [] : ["branch or tag " + plainLine(ref, 60)],
        ...hex ? ["commit " + commit.slice(0, 7)] : [],
        "fetched " + day(fetched)
    ].join(", ");
}
