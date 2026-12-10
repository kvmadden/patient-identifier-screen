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
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { redactText } from "./engine.js";

export const HISTORY_SKIP_PATH = /(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|\.min\.js|\.map|\.(?:png|jpe?g|gif|webp|ico|pdf|woff2?|ttf|mp3|wav|m4a|zip))$/i;
const BATCH_LINES = 400;
const BATCH_CHARS = 500_000;
const MESSAGE_END = "@@HISTORY-SCAN-END-OF-MESSAGE";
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

export async function scanRepo(repo, { scanText = scanHistoryText } = {}) {
  const git = spawn(
    "git",
    // Each flag closes a way to read nothing and still say clean: --text reads files a
    // .gitattributes marks binary, --diff-merges shows lines typed during a merge or kept in a
    // stash, --no-renames shows a renamed file's content, and the explicit prefixes ignore a
    // diff.noprefix or mnemonicPrefix in the target's own config.
    ["-C", repo, "-c", "core.quotePath=false", "log", "--all", "-p", "--text", "--diff-merges=first-parent", "--no-renames",
      "--src-prefix=a/", "--dst-prefix=b/", "--no-color", "-U0", "--no-ext-diff", "--no-textconv",
      `--format=@@COMMIT %h %ad%n%B%n${MESSAGE_END}`, "--date=short"],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  git.stdout.setEncoding("utf8");
  const spawnError = new Promise((_, reject) => git.on("error", (e) => reject(new Error(`git could not start: ${e.code || e.message}`))));
  spawnError.catch(() => {});
  let stderr = "";
  git.stderr.on("data", (d) => { stderr += d; });
  const result = { repo, commits: 0, addedLines: 0, byType: {}, files: {} };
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
    if (line.startsWith("@@COMMIT ")) {
      flush();
      [, commit, date] = line.split(" ");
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
      if (line.startsWith("+++ ")) file = headerPath(line);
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
  if (code !== 0) throw new Error(`git log failed in ${repo} (exit ${code}): ${stderr.trim().split("\n")[0] || "no message"}`);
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
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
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
    spawnSync("git", ["-C", dir, "init", "-q"]);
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
