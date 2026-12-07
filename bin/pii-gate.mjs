#!/usr/bin/env node
// pii-gate.mjs: CI SARIF 2.1.0 fixture scanner and FHIR R4 / JSON redaction CLI.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadPeopleMap, BLOCKED_TEXT, DEFAULT_MAX_LENGTH } from "../src/index.js";
import { redactFhirResource, redactStructuredJson } from "../src/fhirRedactor.js";
import { scanPathsToSarif } from "../src/sarif.js";

const EXIT = { ok: 0, findingsOrUsage: 1, blocked: 2, review: 3 };

const HELP = [
  "usage:",
  "  pii-gate scan <paths...> [--format sarif|json|text] [--profile name]",
  "                           [--people-map path] [--reference-date YYYY-MM-DD]",
  "                           [--base-dir dir] [--out file] [--include-review] [--exit-zero]",
  "  pii-gate redact-fhir [file | -] [--profile name] [--people-map path] [--reference-date YYYY-MM-DD]",
  "  pii-gate redact-json [file | -] [--profile name] [--people-map path] [--reference-date YYYY-MM-DD]",
  "",
  "scan walks .json, .ndjson, .txt, .md, and .csv files without echoing raw PHI values.",
  "exit codes: 0 clean (or --exit-zero), 1 findings or usage error, 2 blocked or unreadable input, 3 review required",
].join("\n");

function parseCliArgs(argv) {
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    return { help: true };
  }
  const subcommand = argv[0];
  if (subcommand !== "scan" && subcommand !== "redact-fhir" && subcommand !== "redact-json") {
    return { error: `unknown subcommand ${subcommand}` };
  }
  const opts = {
    subcommand,
    targets: [],
    format: "sarif",
    profile: "identifiers",
    peopleMapPath: null,
    referenceDate: undefined,
    baseDir: process.cwd(),
    outFile: null,
    includeReview: false,
    exitZero: false,
  };

  const valueFlags = new Set([
    "--format",
    "--profile",
    "--people-map",
    "--reference-date",
    "--base-dir",
    "--out",
  ]);

  for (let i = 1; i < argv.length; i++) {
    let arg = argv[i];
    let inline;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq > 0) {
        inline = arg.slice(eq + 1);
        arg = arg.slice(0, eq);
      }
    }
    if (arg === "--include-review" && inline === undefined) {
      opts.includeReview = true;
    } else if (arg === "--exit-zero" && inline === undefined) {
      opts.exitZero = true;
    } else if (valueFlags.has(arg)) {
      const val = inline !== undefined ? inline : argv[++i];
      if (val === undefined || val === "" || (inline === undefined && val.startsWith("--"))) {
        return { error: `${arg} requires a value` };
      }
      if (arg === "--format") opts.format = val;
      else if (arg === "--profile") opts.profile = val;
      else if (arg === "--people-map") opts.peopleMapPath = val;
      else if (arg === "--reference-date") opts.referenceDate = val;
      else if (arg === "--base-dir") opts.baseDir = val;
      else if (arg === "--out") opts.outFile = val;
    } else if (arg.startsWith("--")) {
      return { error: `unknown option ${arg}` };
    } else {
      opts.targets.push(arg);
    }
  }

  if (opts.subcommand === "scan") {
    if (opts.targets.length === 0) return { error: "scan requires at least one file or directory path" };
    if (!["sarif", "json", "text"].includes(opts.format)) {
      return { error: `unsupported --format ${opts.format} (expected sarif, json, or text)` };
    }
  } else if (opts.targets.length > 1) {
    return { error: `${opts.subcommand} accepts at most one input file` };
  }

  return opts;
}

function readUtf8Input(file) {
  const fromStdin = !file || file === "-";
  const fd = fromStdin ? 0 : fs.openSync(file, "r");
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const buf = Buffer.allocUnsafe(64 * 1024);
    let text = "";
    let n;
    do {
      n = fs.readSync(fd, buf, 0, buf.length, null);
      text += n === 0 ? decoder.decode() : decoder.decode(buf.subarray(0, n), { stream: true });
      if (text.length > DEFAULT_MAX_LENGTH) throw new RangeError("input exceeds maximum length");
    } while (n !== 0);
    return text;
  } finally {
    if (!fromStdin) fs.closeSync(fd);
  }
}

export function run(argv, { readText = readUtf8Input } = {}) {
  const opts = parseCliArgs(argv);
  if (opts.help) return { code: EXIT.findingsOrUsage, stdout: "", stderr: HELP + "\n" };
  if (opts.error) return { code: EXIT.findingsOrUsage, stdout: "", stderr: `pii-gate: ${opts.error}\n${HELP}\n` };

  let peopleMap = { people: [], safe: [] };
  if (opts.peopleMapPath) {
    try {
      peopleMap = loadPeopleMap({ mapPath: opts.peopleMapPath, required: true });
    } catch {
      return { code: EXIT.blocked, stdout: "", stderr: "pii-gate: BLOCKED (people-map)\n" };
    }
  }

  if (opts.subcommand === "scan") {
    for (const target of opts.targets) {
      if (!fs.existsSync(path.resolve(target))) {
        return { code: EXIT.blocked, stdout: "", stderr: "pii-gate: BLOCKED (missing scan target)\n" };
      }
    }
    let report;
    try {
      report = scanPathsToSarif(opts.targets, {
        baseDir: opts.baseDir,
        profile: opts.profile,
        peopleMap,
        referenceDate: opts.referenceDate,
        includeReview: opts.includeReview,
      });
    } catch {
      return { code: EXIT.blocked, stdout: "", stderr: "pii-gate: BLOCKED (scan failure)\n" };
    }

    let rendered;
    if (opts.format === "sarif") {
      rendered = JSON.stringify(report.sarif, null, 2) + "\n";
    } else if (opts.format === "json") {
      rendered = JSON.stringify({
        scannedFiles: report.scannedFiles,
        findingsCount: report.findingsCount,
        errorCount: report.errorCount,
        warningCount: report.warningCount,
        findings: report.findings,
      }, null, 2) + "\n";
    } else {
      const lines = report.findings.map(
        (f) => `${f.uri}:${f.startLine}:${f.startColumn} [${f.level}] ${f.ruleId}`,
      );
      lines.push(`scanned ${report.scannedFiles} file(s): ${report.findingsCount} finding(s)`);
      rendered = lines.join("\n") + "\n";
    }

    if (opts.outFile) {
      try {
        fs.writeFileSync(path.resolve(opts.outFile), rendered, "utf8");
      } catch {
        return { code: EXIT.blocked, stdout: "", stderr: "pii-gate: BLOCKED (cannot write output file)\n" };
      }
    }

    const code = opts.exitZero || report.findingsCount === 0 ? EXIT.ok : EXIT.findingsOrUsage;
    return {
      code,
      stdout: rendered,
      stderr: `pii-gate: scanned ${report.scannedFiles} file(s), ${report.findingsCount} finding(s)\n`,
    };
  }

  // redact-fhir / redact-json
  let rawText;
  let parsedJson;
  try {
    rawText = readText(opts.targets[0] || null);
    parsedJson = JSON.parse(rawText);
  } catch {
    return { code: EXIT.blocked, stdout: JSON.stringify({ status: "blocked", blocked: true, text: BLOCKED_TEXT }) + "\n", stderr: "pii-gate: BLOCKED (invalid input JSON)\n" };
  }

  const redactOpts = {
    profile: opts.profile,
    peopleMap,
    ...(opts.referenceDate ? { referenceDate: opts.referenceDate } : {}),
  };
  const result = opts.subcommand === "redact-fhir"
    ? redactFhirResource(parsedJson, redactOpts)
    : redactStructuredJson(parsedJson, redactOpts);

  if (result.blocked) {
    return { code: EXIT.blocked, stdout: JSON.stringify({ status: "blocked", blocked: true, text: BLOCKED_TEXT }) + "\n", stderr: "pii-gate: BLOCKED (structure or profile)\n" };
  }

  const payload = opts.subcommand === "redact-fhir" ? result.resource : result.data;
  const code = result.status === "review" ? EXIT.review : EXIT.ok;
  const stderr = result.status === "review"
    ? `pii-gate: REVIEW REQUIRED (${result.review.length} uncertain span(s))\n`
    : `pii-gate: redacted under ${result.profile} profile. Not proof that no identifier remains.\n`;

  return {
    code,
    stdout: JSON.stringify(payload, null, 2) + "\n",
    stderr,
  };
}

const isMain = process.argv[1] && fs.existsSync(process.argv[1]) &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));

if (isMain) {
  const out = run(process.argv.slice(2));
  process.stdout.write(out.stdout);
  process.stderr.write(out.stderr);
  process.exitCode = out.code;
}
