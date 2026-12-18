// history-scan.test.js: the git history scanner. Seeds synthetic identifiers
// into commits that later delete them, then proves the scan finds them by type
// and file without the matched values ever reaching its output.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanRepo, selfTest, syntheticLeak, commitAll } from "../src/history.js";

const CLI = fileURLToPath(new URL("../bin/scan-history.mjs", import.meta.url));
const LEAK = syntheticLeak();
// Every seeded value, and each name part on its own, must stay out of output.
const SEEDED = [
  ...LEAK.trim().split("\n").map((l) => l.replace(/^[A-Za-z]+:? /, "")),
  "Quillon",
  "Ferraby",
];

// files: [name, body, { remove, branch }]
function repoWith(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "history-scan-test-"));
  spawnSync("git", ["-C", dir, "init", "-q", "-b", "main"]);
  for (const [name, body, opts = {}] of files) {
    if (opts.branch) spawnSync("git", ["-C", dir, "checkout", "-q", "-b", opts.branch]);
    fs.writeFileSync(path.join(dir, name), body);
    commitAll(dir, `add ${name}`);
    if (opts.remove) {
      fs.rmSync(path.join(dir, name));
      commitAll(dir, `rm ${name}`);
    }
    if (opts.branch) spawnSync("git", ["-C", dir, "checkout", "-q", "main"]);
  }
  return dir;
}

function assertNoSeeded(output) {
  for (const value of SEEDED) assert.ok(!output.includes(value), "a seeded value reached the output");
}

test("history: the self-test sees a planted leak that was deleted from the tip", async () => {
  const proof = await selfTest();
  assert.equal(proof.ok, true);
  for (const t of ["pattern:ssn", "pattern:dob", "pattern:phone", "pattern:email", "name:name"]) assert.ok(proof.types.includes(t), t);
});

test("history: finds a leak that only exists in history, and reports coverage", async (t) => {
  const dir = repoWith([["clean.md", "Continue metformin.\n"], ["old.txt", LEAK, { remove: true }]]);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(fs.existsSync(path.join(dir, "old.txt")), false);
  const result = await scanRepo(dir);
  assert.ok(result.files["old.txt"].hits >= 5);
  assert.equal(result.files["clean.md"], undefined);
  assert.equal(result.commits, 3);
  assert.ok(result.addedLines >= 6);
  assert.match(result.files["old.txt"].commit, /^[0-9a-f]{7,}$/);
  assertNoSeeded(JSON.stringify(result));
});

test("history: finds a leak on a branch that was never merged", async (t) => {
  const dir = repoWith([["a.md", "plain words\n"], ["side.txt", LEAK, { branch: "side" }]]);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const result = await scanRepo(dir);
  assert.ok(result.files["side.txt"].hits > 0);
});

test("history: an added line that starts with ++ is content, not a file header", async (t) => {
  const dir = repoWith([["notes.txt", `++ ${LEAK}`]]);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const result = await scanRepo(dir);
  assert.ok(result.files["notes.txt"].hits > 0);
  assert.deepEqual(Object.keys(result.files), ["notes.txt"]);
});

test("history: lockfiles and images are skipped", async (t) => {
  const dir = repoWith([["package-lock.json", LEAK]]);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const result = await scanRepo(dir);
  assert.deepEqual(result.byType, {});
});

test("history: a clean history reports zero hits but nonzero coverage", async (t) => {
  const dir = repoWith([["a.md", "plain words\n"]]);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const result = await scanRepo(dir);
  assert.deepEqual(result.byType, {});
  assert.ok(result.addedLines > 0);
});

test("history: a path that is not a repository fails loudly", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "history-scan-norepo-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await assert.rejects(scanRepo(dir), /git (?:log|rev-parse) failed/);
});

test("history CLI: reports the leak by type and file, never prints a seeded value", async (t) => {
  const dir = repoWith([["old.txt", LEAK, { remove: true }]]);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const args of [[dir], [dir, "--json"]]) {
    const run = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stdout, /old\.txt/);
    assert.match(run.stdout, /pattern:ssn/);
    assertNoSeeded(run.stdout + run.stderr);
  }
});

test("history CLI: exit 0 on a clean history, 2 with no target", async (t) => {
  const dir = repoWith([["a.md", "plain words\n"]]);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(spawnSync(process.execPath, [CLI, dir], { encoding: "utf8" }).status, 0);
  const none = spawnSync(process.execPath, [CLI], { encoding: "utf8" });
  assert.equal(none.status, 2);
  assert.match(none.stderr, /nothing scanned/);
});

// Review round 1: each case below used to report a clean history.
const g = (dir, ...args) => {
  const r = spawnSync("git", ["-C", dir, "-c", "core.hooksPath=/dev/null", "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};

test("history: a file .gitattributes marks binary is still read", async (t) => {
  const dir = repoWith([[".gitattributes", "*.csv -diff\n"], ["export.csv", LEAK, { remove: true }]]);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.ok((await scanRepo(dir)).files["export.csv"]?.hits > 0);
});

test("history: a leak typed during a merge resolution is read", async (t) => {
  const dir = repoWith([["a.txt", "base\n"]]);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  g(dir, "checkout", "-q", "-b", "side");
  fs.writeFileSync(path.join(dir, "a.txt"), "side\n"); g(dir, "commit", "-qam", "side");
  g(dir, "checkout", "-q", "main");
  fs.writeFileSync(path.join(dir, "a.txt"), "main\n"); g(dir, "commit", "-qam", "main");
  spawnSync("git", ["-C", dir, "merge", "-q", "side"], { encoding: "utf8" });
  fs.writeFileSync(path.join(dir, "a.txt"), LEAK); g(dir, "commit", "-qam", "merge");
  fs.writeFileSync(path.join(dir, "a.txt"), "clean\n"); g(dir, "commit", "-qam", "clean");
  assert.ok((await scanRepo(dir)).files["a.txt"]?.hits > 0);
});

test("history: a stashed leak is read", async (t) => {
  const dir = repoWith([["a.txt", "base\n"]]);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "a.txt"), LEAK);
  g(dir, "stash", "-q");
  assert.ok((await scanRepo(dir)).files["a.txt"]?.hits > 0);
});

test("history: the target's diff.noprefix config cannot blind the parser", async (t) => {
  const dir = repoWith([["old.txt", LEAK, { remove: true }]]);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  g(dir, "config", "diff.noprefix", "true");
  g(dir, "config", "diff.mnemonicPrefix", "true");
  assert.ok((await scanRepo(dir)).files["old.txt"]?.hits > 0);
});

test("history: a leak in a commit message is read", async (t) => {
  const dir = repoWith([["a.md", "plain words\n"]]);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "a.md"), "more words\n");
  g(dir, "commit", "-qam", `fix\n\n${LEAK}`);
  const result = await scanRepo(dir);
  assert.ok(result.files["(commit message)"]?.hits > 0);
  assertNoSeeded(JSON.stringify(result));
});

test("history: a leak renamed from a skipped name to a read one is read", async (t) => {
  const dir = repoWith([["notes.map", LEAK]]);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  g(dir, "mv", "notes.map", "notes.txt"); g(dir, "commit", "-qm", "rename");
  assert.ok((await scanRepo(dir)).files["notes.txt"]?.hits > 0);
});

test("history: first commit is the oldest even on the same day, and a path with a space keys cleanly", async (t) => {
  const dir = repoWith([["a b.txt", LEAK]]);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const oldest = g(dir, "rev-parse", "--short", "HEAD").trim();
  fs.appendFileSync(path.join(dir, "a b.txt"), LEAK.replace("Quillon", "Quillan"));
  g(dir, "commit", "-qam", "more");
  const result = await scanRepo(dir);
  assert.deepEqual(Object.keys(result.files).filter((f) => f !== "(commit message)"), ["a b.txt"]);
  assert.ok(oldest.startsWith(result.files["a b.txt"].commit) || result.files["a b.txt"].commit.startsWith(oldest));
});

test("history: a very long line is split instead of blocking the batch", async (t) => {
  const dir = repoWith([["dump.txt", "x".repeat(2_100_000) + "\n" + LEAK]]);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const result = await scanRepo(dir);
  assert.equal(result.byType.blocked, undefined);
  assert.ok(result.files["dump.txt"]?.types["pattern:ssn"] > 0);
});

test("history: the self-test requires every planted type, not any one hit", async () => {
  const onlySsn = (text) => new Map(/9999/.test(text) ? [["pattern:ssn", 1]] : []);
  const proof = await selfTest({ scanText: onlySsn });
  assert.equal(proof.ok, false);
  assert.ok(proof.missing.includes("name:name"));
});

test("history CLI: unknown options and --self-test with a repo refuse to run", () => {
  const bad = spawnSync(process.execPath, [CLI, "--jsno", "."], { encoding: "utf8" });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unknown option/);
  const mixed = spawnSync(process.execPath, [CLI, "--self-test", "."], { encoding: "utf8" });
  assert.equal(mixed.status, 2);
});
