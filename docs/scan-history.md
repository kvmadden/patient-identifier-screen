# scan-history invocation contract

`scan-history` reports identifiers anywhere in a git repository's history: every line ever added on every branch, tag, merge and stash, every commit still in a reflog (older stashes, amended or reset commits), plus every commit message. A value that was committed and later deleted or overwritten with clean text is still found, at the commit that first added it. Matched values are never printed, returned or written.

This page is the contract a caller such as Toolbench can rely on. `HISTORY_CONTRACT` in `src/history.js` holds the same schema version and exit codes, and `test/history-contract.test.js` fails if those drift from this page.

## Invoke

```sh
node bin/scan-history.mjs --json <repo> [...more]
node bin/scan-history.mjs --self-test [--json]
node bin/scan-history.mjs --help
```

Pass one or more local repository paths, each the top folder of a repository (or a bare repository). Use `--json` for machine reading. Unknown options, an empty path, and `--help` combined with anything else are refused, never ignored. Only `--help` on its own prints usage and exits 0.

### Read-only invocation for a catalog such as Toolbench

```sh
node /abs/path/to/pii-redaction-gate/bin/scan-history.mjs --json /abs/path/to/target-repo
```

- Use absolute paths. The working folder doesn't matter and the scanner needs no install step, network or credentials (Node 22 or later and `git` on `PATH`).
- Read the verdict from the exit code and the one JSON object on stdout: `0` clean, `1` hits, anything else a failed check. Never treat a missing or unparsable result as clean.
- The output names the repository path, file paths, short commit hashes, dates and hit types. It never contains a matched value. File paths are printed as they are, so check Limits before keeping the output where others can read it.
- Running it leaves the target's checkout as it was: same `HEAD`, branch, refs, index and working tree. `test/history-checkout.test.js` proves this on a synthetic repository where a fake identifier is committed and deleted in the next commit, with a clean-history negative control.

## Read-only

The scanner runs `git rev-parse` and `git log` against the target and nothing else. It does not fetch (`GIT_NO_LAZY_FETCH=1`, so a partial clone is never filled in), check out, write refs, write the index or take optional locks (`GIT_OPTIONAL_LOCKS=0`). It drops the repository variables git exports to hooks (`GIT_DIR`, `GIT_INDEX_FILE` and the rest of `git rev-parse --local-env-vars`), so running it from a hook can't point it, or its self-test, at the caller's repository. The tests compare every file under the target's `.git` folder before and after a scan. The self-test builds its own throwaway repository in the system temp folder and deletes it afterwards.

## Exit codes

| Code | `status` | Meaning |
| --- | --- | --- |
| `0` | `clean` | The self-test passed and every repository was read in full with no hit. With `--self-test` alone, only the self-test ran and `results` is empty. |
| `1` | `hits` | At least one repository has an identifier somewhere in its history. |
| `2` | `error` | Nothing trustworthy was scanned. Treat it as a failed check, never as clean. |

Exit `2` covers: bad arguments, a failed self-test, git missing from `PATH`, any git read error (not a repository, a folder inside one, corrupt or missing objects, a partial clone missing blobs, git exiting non-zero), a shallow clone, and a history with no commits or no added file lines.

With several repositories, every one is scanned even after one fails. Hits outrank errors and errors outrank clean, so a later error can't hide an earlier hit. Any other exit code, or stdout that isn't one JSON object, means the run crashed: treat it as an error.

## JSON output

With `--json`, stdout is always exactly one JSON object, errors included. Human messages go to stderr.

```json
{
  "tool": "scan-history",
  "schemaVersion": 1,
  "status": "hits",
  "exitCode": 1,
  "selfTest": { "ok": true, "seenHits": 5, "types": ["name:name", "pattern:dob"], "missing": [] },
  "results": [
    {
      "repo": "<absolute path>",
      "commits": 2,
      "addedLines": 7,
      "diffLines": 5,
      "skippedChanges": 0,
      "byType": { "pattern:ssn": 1 },
      "files": {
        "notes.txt": { "hits": 1, "types": { "pattern:ssn": 1 }, "first": "2026-01-02", "commit": "abc1234" }
      }
    }
  ]
}
```

- `schemaVersion`: 1. A field is added without a bump. Removing or renaming a field, or changing an exit code, bumps it.
- `status` and `exitCode` always agree with the process exit code.
- `error` is present whenever a repository failed, so also on `hits` when another repository failed. `errors` lists each failure. They can quote a path or git's own first error line, never file content.
- `addedLines` counts every line read, commit messages included. `diffLines` counts added file lines only, and a history with `diffLines` 0 is an error, not clean.
- `skippedChanges` counts file changes skipped by path (see Limits).
- `selfTest` is present once the self-test has run. `results` is present once scanning started, with one entry per repository that git read.
- `files` keys are repository paths. `(commit message)` stands for hits in commit messages. `first` and `commit` are the date and short hash of the oldest commit that added a hit to that path.

## What cannot fake a clean result

- The self-test plants synthetic values, deletes them, and refuses to scan unless it finds every planted type.
- Replacement refs (`git replace`) and grafts are ignored, so a clean stand-in can't hide the real commit.
- A shallow clone is refused, because its missing history was never read.
- The first commit is read whatever the target's `log.showRoot` says.
- Commit messages can't end their own scan or forge a commit line, because the markers are random per run.
- Files that `.gitattributes` marks binary, renames, merge resolutions, stashes and a target's own `diff.noprefix` config are all read through.

## Limits

Lockfiles, source maps, minified bundles and media files are skipped by path, and `skippedChanges` says how many changes that was. Submodule histories are not read, so scan each submodule repository on its own. Commits no ref or reflog reaches (after `git gc`, or already pruned) can't be read.

It is the same rule-based `identifiers` profile the library ships, not certified de-identification. Synthetic test data counts as a hit, so read the file list before acting. File paths and short commit hashes are printed, so a repository whose file names are themselves identifiers will show them.
