// history-contract.test.js: the scan-history invocation contract a caller such as
// Toolbench relies on. Every repository here is synthetic and built in a temp folder.
// Each test proves one of: a leak replaced with clean text is still found in the earlier
// commit, a clean history passes, a git read error or partial history can never report
// clean, the scan writes nothing to the target, and no seeded value reaches any output.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HISTORY_CONTRACT, syntheticLeak, commitAll } from "../src/history.js";

const CLI = fileURLToPath(new URL("../bin/scan-history.mjs", import.meta.url));
const DOC = fileURLToPath(new URL("../docs/scan-history.md", import.meta.url));
const LEAK = syntheticLeak();
const SEEDED = [...LEAK.trim().split("\n").map((l) => l.replace(/^[A-Za-z]+:? /, "")), "Quillon", "Ferraby"];
const PATTERN_TYPES = ["pattern:ssn", "pattern:phone", "pattern:email", "pattern:dob"];
const GIT_ID = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };

function tmp(t, label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `history-contract-${label}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function git(dir, ...args) {
  const r = spawnSync("git", ["-C", dir, "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8", env: { ...process.env, ...GIT_ID } });
  assert.equal(r.status, 0, `git ${args[0]} failed: ${r.stderr}`);
  return r.stdout.trim();
}

// A leak committed to notes.txt, then the same file overwritten with clean text.
function replacedLeakRepo(t) {
  const dir = tmp(t, "replaced");
  git(dir, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "notes.txt"), LEAK);
  commitAll(dir, "add notes");
  const leakCommit = git(dir, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(dir, "notes.txt"), "Shift notes moved to the shared drive.\n");
  commitAll(dir, "clean notes");
  return { dir, leakCommit, cleanCommit: git(dir, "rev-parse", "HEAD") };
}

function cleanRepo(t) {
  const dir = tmp(t, "clean");
  git(dir, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "readme.txt"), "A tool that sorts lab orders by priority.\n");
  commitAll(dir, "first");
  fs.writeFileSync(path.join(dir, "readme.txt"), "A tool that sorts lab orders by priority and date.\n");
  commitAll(dir, "second");
  return dir;
}

function run(args, env = process.env) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, all: r.stdout + r.stderr };
}

function assertNoSeeded(output) {
  for (const value of SEEDED) assert.ok(!output.includes(value), "a seeded value reached the output");
}

function assertEnvelope(out, status) {
  const body = JSON.parse(out.stdout);
  assert.equal(body.tool, HISTORY_CONTRACT.tool);
  assert.equal(body.schemaVersion, HISTORY_CONTRACT.schemaVersion);
  assert.equal(body.status, status);
  assert.equal(body.exitCode, HISTORY_CONTRACT.exitCodes[status]);
  assert.equal(out.code, HISTORY_CONTRACT.exitCodes[status]);
  return body;
}

// Every file under .git with its size and mtime, so any write shows up.
function snapshot(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else { const s = fs.statSync(p); out.push(`${path.relative(dir, p)} ${s.size} ${s.mtimeMs}`); }
    }
  };
  walk(dir);
  return out.sort().join("\n");
}

test("contract: a leak replaced with clean text is still flagged at the earlier commit, value never printed", (t) => {
  const { dir, leakCommit, cleanCommit } = replacedLeakRepo(t);
  // The tip is clean: the leak lives only in history.
  assert.ok(!fs.readFileSync(path.join(dir, "notes.txt"), "utf8").includes("Ferraby"));
  const out = run(["--json", dir]);
  assertNoSeeded(out.all);
  const body = assertEnvelope(out, "hits");
  const entry = body.results[0].files["notes.txt"];
  assert.ok(entry, "notes.txt was not flagged");
  assert.ok(leakCommit.startsWith(entry.commit), "the flagged commit is not the one that added the leak");
  assert.ok(!cleanCommit.startsWith(entry.commit));
  for (const type of PATTERN_TYPES) assert.ok(body.results[0].byType[type] > 0, `missed ${type}`);

  const text = run([dir]);
  assert.equal(text.code, 1);
  assert.match(text.stdout, /notes\.txt/);
  assertNoSeeded(text.all);
});

test("contract: a clean history passes with exit 0 and real coverage", (t) => {
  const dir = cleanRepo(t);
  const out = run(["--json", dir]);
  const body = assertEnvelope(out, "clean");
  assert.equal(body.selfTest.ok, true);
  assert.equal(body.results[0].commits, 2);
  assert.ok(body.results[0].addedLines > 0);
  assert.deepEqual(body.results[0].byType, {});
});

test("contract: the scan writes nothing to the target repository", (t) => {
  const { dir } = replacedLeakRepo(t);
  const before = snapshot(dir);
  assert.equal(run([dir]).code, 1);
  assert.equal(snapshot(dir), before);
});

test("contract: a git read error on a corrupt object store exits 2, never clean", (t) => {
  const { dir } = replacedLeakRepo(t);
  const copy = path.join(tmp(t, "corrupt"), "repo");
  spawnSync("git", ["clone", "-q", "--no-local", dir, copy]);
  const packs = path.join(copy, ".git", "objects", "pack");
  const files = fs.readdirSync(packs).filter((f) => f.endsWith(".pack"));
  assert.ok(files.length > 0, "the clone has no pack to corrupt");
  for (const f of files) { fs.chmodSync(path.join(packs, f), 0o644); fs.writeFileSync(path.join(packs, f), ""); }
  const out = run(["--json", copy]);
  const body = assertEnvelope(out, "error");
  assert.match(body.error, /git log failed/);
  assert.doesNotMatch(body.error, /hint:|deprecated/i, "a deprecation hint replaced git's real error");
  assertNoSeeded(out.all);
  assert.equal(run([copy]).code, 2);
});

test("contract: git missing from PATH exits 2, never clean", (t) => {
  const dir = cleanRepo(t);
  const out = run(["--json", dir], { ...process.env, PATH: path.join(tmp(t, "nogit"), "empty") });
  assertEnvelope(out, "error");
});

test("contract: a path that is not a repository exits 2 with a JSON error", (t) => {
  const out = run(["--json", tmp(t, "notrepo")]);
  assertEnvelope(out, "error");
});

test("contract: a shallow clone is partial history and exits 2", (t) => {
  const { dir } = replacedLeakRepo(t);
  const copy = path.join(tmp(t, "shallow"), "repo");
  spawnSync("git", ["clone", "-q", "--depth", "1", `file://${dir}`, copy]);
  assert.equal(git(copy, "rev-parse", "--is-shallow-repository"), "true");
  const out = run(["--json", copy]);
  const body = assertEnvelope(out, "error");
  assert.match(body.error, /shallow/);
});

test("contract: a repository with no commits exits 2, not clean", (t) => {
  const dir = tmp(t, "empty");
  git(dir, "init", "-q");
  const out = run(["--json", dir]);
  const body = assertEnvelope(out, "error");
  assert.match(body.error, /blind/);
});

test("contract: a replacement ref cannot show a clean stand-in for the leaking commit", (t) => {
  const { dir, leakCommit } = replacedLeakRepo(t);
  const standIn = git(dir, "commit-tree", git(dir, "mktree"), "-m", "stand-in");
  git(dir, "replace", leakCommit, standIn);
  const out = run(["--json", dir]);
  assertNoSeeded(out.all);
  const body = assertEnvelope(out, "hits");
  assert.ok(body.results[0].files["notes.txt"]);
});

test("contract: a graft cannot cut the leaking commit out of history", (t) => {
  const { dir, cleanCommit } = replacedLeakRepo(t);
  fs.writeFileSync(path.join(dir, ".git", "info", "grafts"), `${cleanCommit}\n`);
  const out = run(["--json", dir]);
  assertNoSeeded(out.all);
  const body = assertEnvelope(out, "hits");
  assert.ok(body.results[0].files["notes.txt"]);
});

test("contract: bad arguments still print one JSON object under --json", () => {
  assertEnvelope(run(["--json"]), "error");
  assertEnvelope(run(["--json", "--nope", "x"]), "error");
  assertEnvelope(run(["--json", "--self-test"]), "clean");
  const help = run(["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /usage: scan-history/);
});

test("contract: docs/scan-history.md states the same schema version and exit codes", () => {
  const doc = fs.readFileSync(DOC, "utf8");
  assert.match(doc, new RegExp(`schemaVersion\`?:? \`?${HISTORY_CONTRACT.schemaVersion}\\b`));
  for (const [status, code] of Object.entries(HISTORY_CONTRACT.exitCodes)) {
    assert.match(doc, new RegExp(`\\| \`${code}\` \\| \`${status}\` \\|`), `exit ${code} ${status} is not documented`);
  }
});

// Review round: each test below was a clean or wrong result before its guard.

test("contract: a root-only leak is read even when the target sets log.showRoot=false", (t) => {
  const dir = tmp(t, "showroot");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "log.showRoot", "false");
  fs.writeFileSync(path.join(dir, "notes.txt"), LEAK);
  commitAll(dir, "only commit");
  const out = run(["--json", dir]);
  assertNoSeeded(out.all);
  assert.ok(assertEnvelope(out, "hits").results[0].files["notes.txt"]);
});

test("contract: hook variables from a caller's repository can't redirect the self-test or the scan", (t) => {
  const { dir } = replacedLeakRepo(t);
  const caller = cleanRepo(t);
  const before = git(caller, "rev-parse", "HEAD");
  const indexBefore = fs.readFileSync(path.join(caller, ".git", "index"));
  const env = { ...process.env, GIT_DIR: path.join(caller, ".git"), GIT_WORK_TREE: caller, GIT_INDEX_FILE: path.join(caller, ".git", "index") };
  const out = run(["--json", dir], env);
  assertNoSeeded(out.all);
  assert.ok(assertEnvelope(out, "hits").results[0].files["notes.txt"], "the scan read the caller's repository, not the target");
  assert.equal(git(caller, "rev-parse", "HEAD"), before);
  assert.deepEqual(fs.readFileSync(path.join(caller, ".git", "index")), indexBefore);
});

test("contract: --help with anything else, or an empty path, refuses instead of exiting 0", () => {
  for (const args of [["--help", "--json"], ["--json", "x", "--help"], ["--json", "--bogus", "--help"], ["--json", ""]]) {
    assertEnvelope(run(args), "error");
  }
});

test("contract: a folder inside a repository is refused instead of scanning the parent", (t) => {
  const { dir } = replacedLeakRepo(t);
  fs.mkdirSync(path.join(dir, "sub"));
  assert.match(assertEnvelope(run(["--json", path.join(dir, "sub")]), "error").error, /top/);
});

test("contract: a later error can't hide an earlier hit", (t) => {
  const { dir } = replacedLeakRepo(t);
  const out = run(["--json", dir, tmp(t, "notrepo2")]);
  const body = assertEnvelope(out, "hits");
  assert.equal(body.errors.length, 1);
  assert.ok(body.results[0].files["notes.txt"]);
});

test("contract: git's error line reaches the caller, not a deprecation hint", (t) => {
  const out = run(["--json", tmp(t, "hint")]);
  const body = assertEnvelope(out, "error");
  assert.doesNotMatch(body.error, /hint:|deprecated/i);
  assert.match(body.error, /not a git repository/);
});

test("contract: an older stash and an amended-away commit are still read", (t) => {
  const dir = cleanRepo(t);
  fs.writeFileSync(path.join(dir, "readme.txt"), LEAK);
  git(dir, "stash", "-q");
  fs.writeFileSync(path.join(dir, "readme.txt"), "newer stash, clean\n");
  git(dir, "stash", "-q");
  const body = assertEnvelope(run(["--json", dir]), "hits");
  assert.ok(body.results[0].files["readme.txt"], "stash@{1} was not read");

  const amended = cleanRepo(t);
  fs.writeFileSync(path.join(amended, "plan.txt"), LEAK);
  commitAll(amended, "add plan");
  fs.writeFileSync(path.join(amended, "plan.txt"), "clean plan\n");
  git(amended, "add", "-A");
  git(amended, "commit", "-q", "--amend", "-m", "add plan");
  const out = run(["--json", amended]);
  assertNoSeeded(out.all);
  assert.ok(assertEnvelope(out, "hits").results[0].files["plan.txt"], "the amended-away commit was not read");
});

test("contract: a commit message can't end its own scan with a marker line", (t) => {
  const dir = cleanRepo(t);
  fs.writeFileSync(path.join(dir, "x.txt"), "x\n");
  git(dir, "add", "-A");
  const ssn = ["219", "09", "9999"].join("-");
  git(dir, "commit", "-q", "-m", `subject\n\n@@HISTORY-SCAN-END-OF-MESSAGE\n@@COMMIT forged 9999-99-99\nSSN ${ssn}`);
  const out = run(["--json", dir]);
  assert.ok(!out.all.includes(ssn));
  const body = assertEnvelope(out, "hits");
  assert.ok(body.results[0].files["(commit message)"]);
  assert.ok(!JSON.stringify(body).includes("forged"));
});

test("contract: a partial clone is not lazily fetched into", (t) => {
  const { dir } = replacedLeakRepo(t);
  git(dir, "config", "uploadpack.allowFilter", "true");
  const copy = path.join(tmp(t, "partial"), "repo");
  const c = spawnSync("git", ["clone", "-q", "--no-checkout", "--filter=blob:none", `file://${dir}`, copy], { encoding: "utf8" });
  assert.equal(c.status, 0, c.stderr);
  const before = snapshot(copy);
  const out = run(["--json", copy]);
  assert.equal(snapshot(copy), before, "the scan wrote into the partial clone");
  assert.notEqual(JSON.parse(out.stdout).status, "clean");
});

test("contract: changes skipped by path are counted, not silent", (t) => {
  const dir = cleanRepo(t);
  fs.writeFileSync(path.join(dir, "bundle.map"), LEAK);
  commitAll(dir, "map");
  const body = assertEnvelope(run(["--json", dir]), "clean");
  assert.equal(body.results[0].skippedChanges, 1);
});
