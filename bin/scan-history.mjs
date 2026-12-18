#!/usr/bin/env node
// scan-history: report identifiers anywhere in a repository's git history.
//
// Usage:
//   scan-history <repo> [...more] [--json]
//   scan-history --self-test [--json]
//   scan-history --help
//
// Read-only. Reads every added line, every commit message and every ref, including merges
// and stashes. Prints hit types, counts, file paths and the first commit only. Matched
// values are never printed. Exit codes follow HISTORY_CONTRACT: 0 when every history is
// clean, 1 when any hit is found, 2 when nothing trustworthy was scanned (self-test
// failure, bad arguments, a git read error, a shallow clone, or a history with no commits
// or no added lines). With --json, stdout is always one JSON object, errors included.
// The full contract is in docs/scan-history.md.
import path from "node:path";
import { HISTORY_CONTRACT, scanRepo, selfTest } from "../src/history.js";

const { exitCodes: EXIT } = HISTORY_CONTRACT;
const OPTIONS = ["--json", "--self-test", "--help"];
const USAGE = `usage: scan-history <repo> [...more] [--json]
       scan-history --self-test [--json]
       scan-history --help
exit 0 clean, 1 hits found, 2 error (nothing trustworthy scanned)`;

function envelope(status, fields) {
  return { tool: HISTORY_CONTRACT.tool, schemaVersion: HISTORY_CONTRACT.schemaVersion, status, exitCode: EXIT[status], ...fields };
}

async function main(argv) {
  const json = argv.includes("--json");
  const fail = (message, fields = {}) => {
    console.error(`scan-history: ${message}`);
    if (json) console.log(JSON.stringify(envelope("error", { error: message, ...fields }), null, 2));
    return EXIT.error;
  };
  if (argv.length === 1 && argv[0] === "--help") { console.log(USAGE); return EXIT.clean; }
  if (argv.includes("--help")) return fail("--help takes no other argument, nothing scanned");
  if (argv.includes("")) return fail("an empty repository path was given, nothing scanned");
  const repos = argv.filter((a) => !a.startsWith("--"));
  const unknown = argv.filter((a) => a.startsWith("--") && !OPTIONS.includes(a));
  if (unknown.length) return fail(`unknown option ${unknown.join(", ")}, nothing scanned`);
  if (argv.includes("--self-test") && repos.length) return fail("--self-test takes no repository, nothing scanned");
  if (!argv.includes("--self-test") && repos.length === 0) return fail("no repository given, nothing scanned");
  let proof;
  try {
    proof = await selfTest();
  } catch (error) {
    return fail(`self-test could not run (${error.message}). Nothing scanned.`);
  }
  if (!proof.ok) {
    return fail(`self-test FAILED, the scanner missed planted ${proof.missing.join(", ") || "values"}. Nothing scanned.`, { selfTest: proof });
  }
  if (argv.includes("--self-test")) {
    if (json) console.log(JSON.stringify(envelope("clean", { selfTest: proof, results: [] }), null, 2));
    else console.log(`scan-history: self-test passed (${proof.seenHits} planted hits seen: ${proof.types.join(", ")})`);
    return EXIT.clean;
  }
  // Every repository is scanned even after one fails, so a later error can't hide an
  // earlier hit. Hits outrank errors, and errors outrank clean.
  const results = [];
  const errors = [];
  for (const repo of repos) {
    try {
      const r = await scanRepo(path.resolve(repo));
      results.push(r);
      // Commit-message lines alone don't count: a history whose file lines were never read is blind.
      if (r.commits === 0 || r.diffLines === 0) errors.push(`read ${path.basename(r.repo)} (${r.commits} commits, ${r.diffLines} added file lines), so a clean result would be blind`);
    } catch (error) {
      errors.push(error.message);
    }
  }
  for (const message of errors) console.error(`scan-history: ${message}`);
  const anyHits = results.some((r) => Object.keys(r.byType).length > 0);
  const status = anyHits ? "hits" : errors.length ? "error" : "clean";
  if (json) {
    const extra = errors.length ? { error: errors.join("; "), errors } : {};
    console.log(JSON.stringify(envelope(status, { selfTest: proof, results, ...extra }), null, 2));
    return EXIT[status];
  }
  if (status === "error") return EXIT.error;
  console.log(`self-test passed (${proof.seenHits} planted hits seen)`);
  for (const r of results) {
    const total = Object.values(r.byType).reduce((a, b) => a + b, 0);
    console.log(`\n${path.basename(r.repo)}: ${r.commits} commits, ${r.addedLines} added lines scanned, ${total} hits`);
    for (const [type, n] of Object.entries(r.byType).sort((a, b) => b[1] - a[1])) console.log(`  ${type}: ${n}`);
    const top = Object.entries(r.files).sort((a, b) => b[1].hits - a[1].hits).slice(0, 8);
    for (const [file, e] of top) console.log(`    ${e.hits}  ${file}  (first ${e.first} ${e.commit})`);
  }
  return EXIT[status];
}

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (error) => { console.error(`scan-history: ${error.message}`); process.exitCode = EXIT.error; },
);
