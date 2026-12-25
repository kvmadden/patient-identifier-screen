// history-checkout.test.js: the read-only invocation a caller such as Toolbench runs.
// One synthetic repository commits a fake identifier and deletes the file in the very next
// commit. A second repository never held one (the negative control). For each, the CLI must
// give the documented verdict, never print a seeded value, and leave the checkout exactly as
// it found it: same HEAD, same branch, same index, same working tree, nothing new under .git.
// The checkout is left dirty on purpose (staged, unstaged, untracked and ignored changes) so
// the index and working tree checks have something real to compare.
// Every repository is built in a temp folder and removed afterwards.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HISTORY_CONTRACT, syntheticLeak, commitAll, gitEnv } from "../src/history.js";

const CLI = fileURLToPath(new URL("../bin/scan-history.mjs", import.meta.url));
const LEAK = syntheticLeak();
const SEEDED = [...LEAK.trim().split("\n").map((l) => l.replace(/^[A-Za-z]+:? /, "")), "Quillon", "Ferraby"];
const GIT_ID = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };

function tmp(t, label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `history-checkout-${label}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// gitEnv drops inherited repository variables such as GIT_DIR. GIT_OPTIONAL_LOCKS=0 keeps
// `git status` from refreshing the index, so the checks can't write to the repository they check.
function git(dir, ...args) {
  const r = spawnSync("git", ["-C", dir, "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args], {
    encoding: "utf8",
    env: gitEnv({ ...GIT_ID, GIT_OPTIONAL_LOCKS: "0" }),
  });
  assert.equal(r.status, 0, `git ${args[0]} failed: ${r.stderr}`);
  return r.stdout.trim();
}

// Every file in the repository, .git included, with a content hash, size and mtime.
function snapshot(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        const s = fs.statSync(p);
        const sha = crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
        out.push(`${path.relative(dir, p)} ${s.size} ${s.mtimeMs} ${sha}`);
      }
    }
  };
  walk(dir);
  return out.sort().join("\n");
}

function checkoutState(dir) {
  return {
    head: git(dir, "rev-parse", "HEAD"),
    branch: git(dir, "symbolic-ref", "--short", "HEAD"),
    status: git(dir, "status", "--porcelain=v1", "--untracked-files=all", "--ignored"),
    refs: git(dir, "for-each-ref", "--format=%(refname) %(objectname)"),
  };
}

function scanJson(dir) {
  const r = spawnSync(process.execPath, [CLI, "--json", dir], { encoding: "utf8", timeout: 60_000 });
  assert.ok(r.status === 0 || r.status === 1 || r.status === 2, `the CLI crashed: ${r.signal || r.status}`);
  const all = (r.stdout || "") + (r.stderr || "");
  for (const value of SEEDED) assert.ok(!all.includes(value), "a seeded value reached the output");
  const body = JSON.parse(r.stdout);
  assert.equal(body.tool, HISTORY_CONTRACT.tool);
  assert.equal(body.schemaVersion, HISTORY_CONTRACT.schemaVersion);
  assert.equal(body.exitCode, r.status, "the JSON exit code disagrees with the process");
  return { code: r.status, body };
}

// Leaves one of each kind of uncommitted change, all with clean synthetic text.
function dirty(dir) {
  fs.writeFileSync(path.join(dir, ".gitignore"), "build/\n");
  fs.writeFileSync(path.join(dir, "readme.md"), "Sorts lab orders by priority and date.\n");
  git(dir, "add", ".gitignore", "readme.md");
  fs.appendFileSync(path.join(dir, "readme.md"), "Draft: add a filter.\n");
  fs.writeFileSync(path.join(dir, "todo.txt"), "Check column widths.\n");
  fs.mkdirSync(path.join(dir, "build"));
  fs.writeFileSync(path.join(dir, "build", "out.txt"), "generated\n");
}

// Scans once, and proves the scan changed nothing about the checkout.
function scanUnchanged(dir) {
  dirty(dir);
  const state = checkoutState(dir);
  assert.deepEqual(state.status.split("\n").map((l) => l.slice(0, 2)).sort(), ["!!", "??", "A ", "MM"], "the dirty checkout was not set up");
  const files = snapshot(dir);
  const result = scanJson(dir);
  assert.equal(snapshot(dir), files, "the scan changed a file in the repository");
  assert.deepEqual(checkoutState(dir), state, "the scan moved HEAD, a ref, the index or the working tree");
  return result;
}

test("checkout: a fake identifier committed then deleted next commit is flagged, never printed, checkout untouched", (t) => {
  const dir = tmp(t, "deleted");
  git(dir, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "readme.md"), "Sorts lab orders by priority.\n");
  commitAll(dir, "readme");
  fs.writeFileSync(path.join(dir, "intake.txt"), LEAK);
  commitAll(dir, "add intake");
  const leakCommit = git(dir, "rev-parse", "HEAD");
  fs.rmSync(path.join(dir, "intake.txt"));
  commitAll(dir, "remove intake");
  const tip = git(dir, "rev-parse", "HEAD");

  // The identifier is gone from the checkout: it survives only in history.
  assert.equal(fs.existsSync(path.join(dir, "intake.txt")), false);
  assert.equal(git(dir, "ls-files"), "readme.md");

  const { code, body } = scanUnchanged(dir);
  assert.equal(code, HISTORY_CONTRACT.exitCodes.hits);
  assert.equal(body.status, "hits");
  assert.equal(body.selfTest.ok, true);
  const repo = body.results[0];
  assert.equal(repo.commits, 3);
  assert.ok(repo.byType["pattern:ssn"] > 0, "the fake identifier was not flagged");
  const entry = repo.files["intake.txt"];
  assert.ok(entry, "the deleted file was not reported");
  assert.ok(leakCommit.startsWith(entry.commit), "the finding does not point at the commit that added it");
  assert.ok(!tip.startsWith(entry.commit));
  assert.equal(repo.files["readme.md"], undefined);
});

test("checkout: negative control, a history that never held an identifier is clean and untouched", (t) => {
  const dir = tmp(t, "control");
  git(dir, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "readme.md"), "Sorts lab orders by priority.\n");
  commitAll(dir, "readme");
  fs.writeFileSync(path.join(dir, "intake.txt"), "Intake form layout: three columns, large type.\n");
  commitAll(dir, "add intake");
  fs.rmSync(path.join(dir, "intake.txt"));
  commitAll(dir, "remove intake");

  const { code, body } = scanUnchanged(dir);
  assert.equal(code, HISTORY_CONTRACT.exitCodes.clean);
  assert.equal(body.status, "clean");
  assert.equal(body.selfTest.ok, true);
  const repo = body.results[0];
  assert.equal(repo.commits, 3);
  assert.ok(repo.diffLines > 0, "clean must mean real lines were read");
  assert.deepEqual(repo.byType, {});
  assert.deepEqual(repo.files, {});
});
