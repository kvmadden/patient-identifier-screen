#!/usr/bin/env node
// scan-history: report identifiers anywhere in a repository's git history.
//
// Usage:
//   scan-history <repo> [...more] [--json]
//   scan-history --self-test
//
// Reads every added line, every commit message and every ref, including merges
// and stashes. Prints hit types, counts, file paths and the first commit only. Matched
// values are never printed. Exits 2 when the self-test fails or no repository
// is given, or when a history with commits showed no added lines, 1 when any
// hit is found, 0 when every history is clean.
import path from "node:path";
import { scanRepo, selfTest } from "../src/history.js";

async function main(argv) {
  const json = argv.includes("--json");
  const repos = argv.filter((a) => !a.startsWith("--"));
  const unknown = argv.filter((a) => a.startsWith("--") && !["--json", "--self-test"].includes(a));
  if (unknown.length) { console.error(`scan-history: unknown option ${unknown.join(", ")}, nothing scanned`); return 2; }
  if (argv.includes("--self-test") && repos.length) { console.error("scan-history: --self-test takes no repository, nothing scanned"); return 2; }
  const proof = await selfTest();
  if (!proof.ok) {
    console.error(`scan-history: self-test FAILED, the scanner missed planted ${proof.missing.join(", ") || "values"}. Nothing scanned.`);
    return 2;
  }
  if (argv.includes("--self-test")) {
    console.log(`scan-history: self-test passed (${proof.seenHits} planted hits seen: ${proof.types.join(", ")})`);
    return 0;
  }
  if (repos.length === 0) {
    console.error("scan-history: no repository given, nothing scanned");
    return 2;
  }
  const results = [];
  for (const repo of repos) results.push(await scanRepo(path.resolve(repo)));
  const blind = results.filter((r) => r.commits > 0 && r.addedLines === 0);
  if (blind.length) {
    console.error(`scan-history: read ${blind.map((r) => path.basename(r.repo)).join(", ")} but saw no added lines, so a clean result would be blind`);
    return 2;
  }
  const anyHits = results.some((r) => Object.keys(r.byType).length > 0);
  if (json) {
    console.log(JSON.stringify({ selfTest: proof, results }, null, 2));
    return anyHits ? 1 : 0;
  }
  console.log(`self-test passed (${proof.seenHits} planted hits seen)`);
  for (const r of results) {
    const total = Object.values(r.byType).reduce((a, b) => a + b, 0);
    console.log(`\n${path.basename(r.repo)}: ${r.commits} commits, ${r.addedLines} added lines scanned, ${total} hits`);
    for (const [type, n] of Object.entries(r.byType).sort((a, b) => b[1] - a[1])) console.log(`  ${type}: ${n}`);
    const top = Object.entries(r.files).sort((a, b) => b[1].hits - a[1].hits).slice(0, 8);
    for (const [file, e] of top) console.log(`    ${e.hits}  ${file}  (first ${e.first} ${e.commit})`);
  }
  return anyHits ? 1 : 0;
}

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (error) => { console.error(`scan-history: ${error.message}`); process.exitCode = 2; },
);
