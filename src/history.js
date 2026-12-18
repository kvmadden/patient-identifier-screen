// history.js: scan every commit of a git repository for identifiers.
//
// A file deleted from the tip still lives in history, and anyone who clones the
// repository can read it. This reads every line ever added on every ref
// (`git log --all -p`), runs the same gate the library ships, and reports what
// kind of identifier was found, how many, in which file and the first commit
// that added it. It never returns, prints or writes a matched value.
//
// Before a real scan, selfTest() plants synthetic values in a file, deletes the
// file in the next commit and requires the scan to see them, so an empty result
// can not be a blind one. Every result also reports how many commits and added
// lines it read.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { redactText } from "./engine.js";

export const HISTORY_SKIP_PATH = /(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|\.min\.js|\.map|\.(?:png|jpe?g|gif|webp|ico|pdf|woff2?|ttf|mp3|wav|m4a|zip))$/i;
const BATCH_LINES = 400;
const BATCH_CHARS = 500_000;
// The invocation contract a caller such as Toolbench relies on. docs/scan-history.md
// documents it and test/history-contract.test.js holds the two together.
export const HISTORY_CONTRACT = Object.freeze({
  tool: "scan-history",
  schemaVersion: 1,
  exitCodes: Object.freeze({ clean: 0, hits: 1, error: 2 }),
});
export const EXPECTED_SELF_TEST_TYPES = Object.freeze(["name:name", "pattern:dob", "pattern:email", "pattern:phone", "pattern:ssn"]);

/** Counts identifier hits by "tier:type". Only counts leave this function. */
export function scanHistoryText(text, { profile = "identifiers" } = {}) {
  const types = new Map();
  const result = redactText(text, { profile, peopleMap: { people: [], safe: [] } });
  if (result.status === "blocked") {
    types.set("blocked", 1);
    return types;
  }
  for (const hit of result.hits || []) {
    const key = `${hit.tier}:${hit.type}`;
    types.set(key, (types.get(key) || 0) + (hit.count || 1));
  }
  return types;
}

// "+++ b/path", "+++ \"b/path\"" or "+++ /dev/null" -> path or null.
function headerPath(line) {
  let p = line.slice(4).replace(/\t$/, "");
  if (p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1);
  if (!p.startsWith("b/")) return null;
  p = p.slice(2);
  return HISTORY_SKIP_PATH.test(p) ? null : p;
}

// Read-only git: no optional lock writes, no lazy fetch into a partial clone, and no
// replacement refs or grafts, which could show a clean stand-in for a commit that still
// holds a leak.
export const GIT_READ_ENV = Object.freeze({
  GIT_OPTIONAL_LOCKS: "0",
  GIT_NO_LAZY_FETCH: "1",
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_GRAFT_FILE: os.devNull,
  GIT_TERMINAL_PROMPT: "0",
});

// Variables git exports to hooks (`git rev-parse --local-env-vars`). Inherited, they would
// point every git call here, the self-test's commits included, at the caller's repository.
const GIT_LOCAL_ENV = ["GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_CONFIG", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT",
  "GIT_OBJECT_DIRECTORY", "GIT_DIR", "GIT_WORK_TREE", "GIT_IMPLICIT_WORK_TREE", "GIT_GRAFT_FILE", "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS", "GIT_REPLACE_REF_BASE", "GIT_PREFIX", "GIT_SHALLOW_FILE", "GIT_COMMON_DIR"];

export function gitEnv(extra = {}) {
  const env = { ...process.env };
  for (const name of GIT_LOCAL_ENV) delete env[name];
  for (const name of Object.keys(env)) if (name.startsWith("GIT_CONFIG_KEY_") || name.startsWith("GIT_CONFIG_VALUE_")) delete env[name];
  return { ...env, ...GIT_READ_ENV, ...extra };
}

const firstGitLine = (stderr) => (stderr || "").split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("hint:")) || "no message";

// A shallow clone holds only part of its history, so a clean scan of it would be a partial
// one. A folder inside a repository would scan the enclosing repository under its own name.
function assertFullHistory(repo) {
  const r = spawnSync("git", ["-C", repo, "rev-parse", "--is-shallow-repository", "--is-bare-repository", "--show-prefix"], { encoding: "utf8", env: gitEnv() });
  if (r.error) throw new Error(`git could not start: ${r.error.code || r.error.message}`);
  if (r.status !== 0) throw new Error(`git rev-parse failed in ${repo} (exit ${r.status}): ${firstGitLine(r.stderr)}`);
  const [shallow, bare, prefix = ""] = r.stdout.split("\n");
  if (shallow !== "false") throw new Error(`${repo} is a shallow clone, so part of its history is missing. Fetch the full history (git fetch --unshallow) and scan again`);
  if (bare !== "true" && prefix.trim()) throw new Error(`${repo} is a folder inside a repository, not its top level. Pass the repository's top folder`);
}

export async function scanRepo(repo, { scanText = scanHistoryText } = {}) {
  assertFullHistory(repo);
  // Per-run markers, so a commit message can not end its own scan or forge a commit line.
  const nonce = randomBytes(12).toString("hex");
  const COMMIT_START = `@@COMMIT-${nonce} `;
  const MESSAGE_END = `@@END-${nonce}`;
  const git = spawn(
    "git",
    // Each flag closes a way to read nothing and still say clean: --text reads files a
    // .gitattributes marks binary, --diff-merges shows lines typed during a merge or kept in a
    // stash, --no-renames shows a renamed file's content, and the explicit prefixes ignore a
    // diff.noprefix or mnemonicPrefix in the target's own config. --root shows the first
    // commit's lines whatever log.showRoot says, and --reflog reads older stashes and
    // commits that were amended away but are still in the object store.
    ["-C", repo, "-c", "core.quotePath=false", "-c", "advice.graftFileDeprecated=false", "-c", "log.showSignature=false",
      "log", "--all", "--reflog", "--root", "-p", "--text", "--diff-merges=first-parent", "--no-renames",
      "--src-prefix=a/", "--dst-prefix=b/", "--no-color", "-U0", "--no-ext-diff", "--no-textconv",
      `--format=${COMMIT_START}%h %ad%n%B%n${MESSAGE_END}`, "--date=short"],
    { stdio: ["ignore", "pipe", "pipe"], env: gitEnv() },
  );
  git.stdout.setEncoding("utf8");
  const spawnError = new Promise((_, reject) => git.on("error", (e) => reject(new Error(`git could not start: ${e.code || e.message}`))));
  spawnError.catch(() => {});
  let stderr = "";
  git.stderr.on("data", (d) => { stderr += d; });
  const result = { repo, commits: 0, addedLines: 0, diffLines: 0, skippedChanges: 0, byType: {}, files: {} };
  let commit = null;
  let date = null;
  let file = null;
  let inHeader = false;
  let inMessage = false;
  let buffer = [];
  let chars = 0;
  const flush = () => {
    if (!file || buffer.length === 0) { buffer = []; return; }
    const types = scanText(buffer.join("\n"));
    buffer = [];
    chars = 0;
    for (const [type, n] of types) {
      result.byType[type] = (result.byType[type] || 0) + n;
      const entry = (result.files[file] ||= { hits: 0, types: {}, first: date, commit });
      entry.hits += n;
      entry.types[type] = (entry.types[type] || 0) + n;
      // git log lists newest first, so the last commit seen on or before a date is the oldest.
      if (date <= entry.first) { entry.first = date; entry.commit = commit; }
    }
  };
  let rest = "";
  const consume = (line) => {
    if (line.startsWith(COMMIT_START)) {
      flush();
      [commit, date] = line.slice(COMMIT_START.length).split(" ");
      result.commits += 1;
      file = "(commit message)";
      inHeader = false;
      inMessage = true;
      return;
    }
    if (inMessage) {
      if (line === MESSAGE_END) { flush(); file = null; inMessage = false; return; }
      if (line.trim()) { buffer.push(line); result.addedLines += 1; }
      return;
    }
    if (line.startsWith("diff --git ")) { flush(); file = null; inHeader = true; return; }
    if (inHeader) {
      if (line.startsWith("+++ ")) {
        file = headerPath(line);
        if (file === null && !line.startsWith("+++ /dev/null")) result.skippedChanges += 1;
      }
      else if (line.startsWith("@@ ")) inHeader = false;
      return;
    }
    if (file && line.startsWith("+")) {
      // Split very long lines so one batch stays under the engine's input limit.
      for (let i = 1; i < line.length || i === 1; i += BATCH_CHARS) {
        const piece = line.slice(i, i + BATCH_CHARS);
        buffer.push(piece);
        chars += piece.length + 1;
        if (buffer.length >= BATCH_LINES || chars >= BATCH_CHARS) flush();
      }
      result.addedLines += 1;
      result.diffLines += 1;
    }
  };
  const read = async () => { for await (const chunk of git.stdout) handle(chunk); };
  const handle = (chunk) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop();
    for (const line of lines) consume(line);
  };
  await Promise.race([read(), spawnError]);
  if (rest) consume(rest);
  flush();
  const code = await Promise.race([spawnError, new Promise((resolve) => (git.exitCode !== null ? resolve(git.exitCode) : git.on("close", resolve)))]);
  // git's own message can quote a path but never file content.
  if (code !== 0) throw new Error(`git log failed in ${repo} (exit ${code}): ${firstGitLine(stderr)}`);
  return result;
}

// Synthetic values only: an invented name, the SSA's retired advertising SSN, a 555-01xx
// phone and an example.com address.
export function syntheticLeak() {
  return [
    "Patient: Quillon Ferraby",
    `DOB ${["02", "29", "1952"].join("/")}`,
    `SSN ${["219", "09", "9999"].join("-")}`,
    `phone (813) ${["555", "0142"].join("-")}`,
    `email ${["q.ferraby", "example.com"].join("@")}`,
  ].join("\n") + "\n";
}

export function commitAll(dir, message) {
  const env = gitEnv({ GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" });
  const run = (...args) => {
    const r = spawnSync("git", ["-C", dir, "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8", env });
    if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${(r.stderr || "").trim()}`);
  };
  run("add", "-A");
  run("commit", "-qm", message);
}

/** Plants synthetic values, deletes them from the tip, and requires the scan to see them. */
export async function selfTest({ scanText = scanHistoryText } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "history-scan-self-test-"));
  try {
    const init = spawnSync("git", ["-C", dir, "init", "-q"], { encoding: "utf8", env: gitEnv() });
    if (init.status !== 0) throw new Error(`git init failed: ${init.error?.code || firstGitLine(init.stderr)}`);
    fs.writeFileSync(path.join(dir, "planted.txt"), syntheticLeak());
    commitAll(dir, "plant");
    fs.rmSync(path.join(dir, "planted.txt"));
    commitAll(dir, "unplant");
    const result = await scanRepo(dir, { scanText });
    const seenHits = Object.values(result.byType).reduce((a, b) => a + b, 0);
    const types = Object.keys(result.byType).sort();
    const missing = EXPECTED_SELF_TEST_TYPES.filter((t) => !types.includes(t));
    return { ok: missing.length === 0 && Boolean(result.files["planted.txt"]), seenHits, types, missing };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
