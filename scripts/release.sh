#!/usr/bin/env bash
# Release gate: build, test, and only then publish the built site to `main`.
#
# `revival` is the working branch and never contains built files. `main` is
# `revival` at a tested commit plus three folders of built files: `public/`, the
# PWA, `public-sandbox/`, the few files of the sandbox origin, and
# `public-serve/`, those of the host of served projects, each with their
# headers. Cloudflare serves them from `main` with no build step, so pushing
# `main` is what deploys. This script is the only thing that should push it.
#
# Usage: npm run release        (REMOTE=<name> to override the git remote)
# or push a commit to the `release-request` branch: see .github/workflows/release.yml
set -euo pipefail
cd "$(dirname "$0")/.."

REMOTE="${REMOTE:-jzed}"
SOURCE_BRANCH="revival"
RELEASE_BRANCH="main"
# What becomes `public/`: the editor's files without the sandbox's, with their
# headers in `_headers` (see docs/sandbox-isolation.md)
EDITOR_BUILD="dist-editor"

die() { echo "release: $*" >&2; exit 1; }

# In the release workflow (.github/workflows/release.yml) the tests have already
# run, on other machines, for exactly this commit: RELEASE_GATE=passed-in-ci
# skips them here, and the branch check, since a workflow has no branch checked out
IN_CI=""
[ "${RELEASE_GATE:-}" = "passed-in-ci" ] && [ -n "${GITHUB_ACTIONS:-}" ] && IN_CI=1
[ -n "$IN_CI" ] || [ "$(git rev-parse --abbrev-ref HEAD)" = "$SOURCE_BRANCH" ] || die "run from the $SOURCE_BRANCH branch"
[ -z "$(git status --porcelain)" ] || die "working tree is not clean; commit or stash first"

SOURCE_COMMIT="$(git rev-parse HEAD)"
SOURCE_SHORT="$(git rev-parse --short HEAD)"

echo "release: gate for $SOURCE_SHORT (typecheck, build, all tests on dev server and built site)"
npm run typecheck
npm run build
if [ -n "$IN_CI" ]; then echo "release: tests passed in the workflow's other jobs"; else npm test; fi
[ -f "$EDITOR_BUILD/index.html" ] && [ -f "$EDITOR_BUILD/editor.html" ] || die "build output is incomplete"
[ -f dist-sandbox/sandbox/frame.js ] && [ -f dist-sandbox/_headers ] || die "build output of the sandbox site is incomplete"
[ -f dist-serve/__jzed__/worker.js ] && [ -f dist-serve/404.html ] && [ -f dist-serve/_headers ] ||
    die "build output of the serving site is incomplete"

WORKTREE="$(mktemp -d)"
cleanup() { git worktree remove --force "$WORKTREE" 2>/dev/null || true; }
trap cleanup EXIT

if git fetch -q "$REMOTE" "$RELEASE_BRANCH" 2>/dev/null; then
    git worktree add -q -B "$RELEASE_BRANCH" "$WORKTREE" FETCH_HEAD
else
    echo "release: $RELEASE_BRANCH does not exist on $REMOTE yet; creating it"
    git worktree add -q -B "$RELEASE_BRANCH" "$WORKTREE" "$SOURCE_COMMIT"
fi

# Bring the tested source across. The built folders exist only on the release
# branch, so this cannot conflict with them.
git -C "$WORKTREE" merge -q --no-edit "$SOURCE_COMMIT"

rm -rf "$WORKTREE/public" "$WORKTREE/public-sandbox" "$WORKTREE/public-serve"
cp -r "$EDITOR_BUILD" "$WORKTREE/public"
cp -r dist-sandbox "$WORKTREE/public-sandbox"
cp -r dist-serve "$WORKTREE/public-serve"
BUILT_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
printf '{\n  "commit": "%s",\n  "builtAt": "%s"\n}\n' \
    "$SOURCE_COMMIT" "$BUILT_AT" > "$WORKTREE/public/version.json"
# Which build the other two sites serve
for marker in public-sandbox/build.txt public-serve/__jzed__/build.txt; do
    printf 'commit %s\nbuiltAt %s\n' "$SOURCE_COMMIT" "$BUILT_AT" > "$WORKTREE/$marker"
done

# -f: the repository's .gitignore has broad patterns that would skip some files
git -C "$WORKTREE" add -f -A public public-sandbox public-serve
if git -C "$WORKTREE" diff --cached --quiet; then
    echo "release: built site is unchanged"
else
    git -C "$WORKTREE" commit -q -m "Release: built site from $SOURCE_SHORT"
fi

git -C "$WORKTREE" push "$REMOTE" "HEAD:$RELEASE_BRANCH"
echo "release: pushed $RELEASE_BRANCH ($(git -C "$WORKTREE" rev-parse --short HEAD)) built from $SOURCE_SHORT"
