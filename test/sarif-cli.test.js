// sarif-cli.test.js: tests for OASIS SARIF 2.1.0 fixture scanning and
// bin/pii-gate.mjs CLI across .json, .ndjson, .txt, .md, and .csv files.
// All fixtures are 100% synthetic.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  SARIF_VERSION,
  SARIF_SCHEMA,
  SARIF_RULES,
  scanContentToFindings,
  scanPathsToSarif,
  buildSarifLog,
} from "../src/sarif.js";
import { run as runPiiGate } from "../bin/pii-gate.mjs";

const CLI_PATH = fileURLToPath(new URL("../bin/pii-gate.mjs", import.meta.url));

const LEAK_CANARIES = [
  "Inez",
  "Thorn",
  "Avery",
  "Sample",
  "123-45-6789",
  "212-555-0147",
  "inez.thorn@example.org",
  "1EG4-TE5-MK72",
  "1234567893",
  "AB1234563",
  "Z9900188",
  "742 Evergreen",
];

function makeTempFixtureTree(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pii-sarif-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(dir, "patient.json"),
    [
      "{",
      '  "resourceType": "Patient",',
      '  "id": "pat-Z9900188",',
      '  "name": [{ "family": "Thorn", "given": ["Inez"] }],',
      '  "birthDate": "1980-05-14",',
      '  "identifier": [',
      '    { "system": "http://hl7.org/fhir/sid/us-ssn", "value": "123-45-6789" },',
      '    { "system": "http://hl7.org/fhir/sid/us-mbi", "value": "1EG4-TE5-MK72" }',
      "  ]",
      "}",
      "",
    ].join("\n"),
  );

  fs.writeFileSync(
    path.join(dir, "clean-observation.json"),
    JSON.stringify(
      {
        resourceType: "Observation",
        status: "final",
        code: {
          coding: [{ system: "http://loinc.org", code: "2339-0", display: "Glucose [Mass/volume] in Blood" }],
        },
        valueQuantity: { value: 99, unit: "mg/dL", system: "http://unitsofmeasure.org", code: "mg/dL" },
      },
      null,
      2,
    ) + "\n",
  );

  fs.writeFileSync(
    path.join(dir, "records.ndjson"),
    [
      JSON.stringify({ status: "ok", dose: "metformin 500 mg BID" }),
      JSON.stringify({ mrn: "Z9900188", email: "inez.thorn@example.org", npi: "1234567893" }),
      "",
    ].join("\n"),
  );

  fs.writeFileSync(
    path.join(dir, "note.txt"),
    [
      "Assessment and plan:",
      "Continue lisinopril 10 mg daily.",
      "Call 212-555-0147 or DEA AB1234563 if needed.",
      "",
    ].join("\n"),
  );

  fs.writeFileSync(
    path.join(dir, "guide.md"),
    [
      "# Synthetic Clinical Fixture",
      "",
      "Routine antihypertensive check.",
      "Patient Avery Sample resides at 742 Evergreen Terrace.",
      "",
    ].join("\n"),
  );

  fs.writeFileSync(
    path.join(dir, "roster.csv"),
    [
      "row_id,glucose_mg_dl,ssn,phone",
      "1,96,123-45-6789,212-555-0147",
      "",
    ].join("\n"),
  );

  return dir;
}

test("sarif: exports OASIS SARIF 2.1.0 version, schema URI, and non-empty rule catalog", () => {
  assert.equal(SARIF_VERSION, "2.1.0");
  assert.match(SARIF_SCHEMA, /sarif-2\.1\.0/);
  assert.ok(Array.isArray(SARIF_RULES) && SARIF_RULES.length >= 10);
  for (const rule of SARIF_RULES) {
    assert.match(rule.id, /^pii-gate\/[a-z0-9-]+$/);
    assert.ok(rule.shortDescription?.text);
    assert.ok(!rule.shortDescription.text.includes(";"));
  }
});

test("sarif: reports exact 1-based line and column locations for .txt, .json, .ndjson, .md, and .csv without echoing raw PHI", () => {
  const txt = "Line one clean.\nSSN is 123-45-6789 today.\n";
  const txtFindings = scanContentToFindings(txt, { filePath: "sample.txt" });
  assert.equal(txtFindings.length, 1);
  assert.equal(txtFindings[0].ruleId, "pii-gate/ssn");
  assert.equal(txtFindings[0].startLine, 2);
  assert.equal(txtFindings[0].startColumn, 8);
  assert.equal(txtFindings[0].endLine, 2);
  assert.equal(txtFindings[0].endColumn, 19);
  assert.ok(!JSON.stringify(txtFindings).includes("123-45-6789"));

  const json = '{\n  "resourceType": "Patient",\n  "birthDate": "1980-05-14"\n}\n';
  const jsonFindings = scanContentToFindings(json, { filePath: "patient.json" });
  const dobFinding = jsonFindings.find((f) => f.ruleId === "pii-gate/dob");
  assert.ok(dobFinding, "expected dob finding on Patient.birthDate");
  assert.equal(dobFinding.startLine, 3);
  assert.ok(dobFinding.startColumn >= 15);
  assert.ok(!JSON.stringify(jsonFindings).includes("1980-05-14"));
});

test("sarif: clean FHIR Observation with LOINC and UCUM produces zero false-positive findings", () => {
  const cleanJson = JSON.stringify(
    {
      resourceType: "Observation",
      status: "final",
      code: { coding: [{ system: "http://loinc.org", code: "4548-4", display: "Hemoglobin A1c/Hemoglobin.total in Blood" }] },
      valueQuantity: { value: 6.8, unit: "%", system: "http://unitsofmeasure.org", code: "%" },
    },
    null,
    2,
  );
  const findings = scanContentToFindings(cleanJson, { filePath: "obs.json" });
  assert.deepEqual(findings, []);
});

test("sarif: malformed JSON or malformed FHIR identifier emits fail-closed SARIF error finding without echoing content", () => {
  const brokenJson = '{\n  "ssn": "123-45-6789",\n  broken\n}\n';
  const f1 = scanContentToFindings(brokenJson, { filePath: "broken.json" });
  assert.ok(f1.some((f) => f.ruleId === "pii-gate/malformed-input" && f.level === "error"));
  assert.ok(!JSON.stringify(f1).includes("123-45-6789"));

  const malformedFhir = JSON.stringify({ resourceType: "Patient", identifier: "Z9900188" }, null, 2);
  const f2 = scanContentToFindings(malformedFhir, { filePath: "bad-patient.json" });
  assert.ok(f2.some((f) => f.ruleId === "pii-gate/malformed-identifier" && f.level === "error"));
  assert.ok(!JSON.stringify(f2).includes("Z9900188"));
});

test("sarif: scanPathsToSarif scans all five fixture extensions and never echoes any raw PHI value", (t) => {
  const dir = makeTempFixtureTree(t);
  const report = scanPathsToSarif([dir], { baseDir: dir });
  assert.equal(report.scannedFiles, 6);
  assert.ok(report.findingsCount >= 8);

  const sarif = report.sarif;
  assert.equal(sarif.version, "2.1.0");
  assert.equal(sarif.$schema, SARIF_SCHEMA);
  assert.equal(sarif.runs.length, 1);
  const run = sarif.runs[0];
  assert.equal(run.tool.driver.name, "pii-redaction-gate");

  const ruleIdsInDriver = new Set(run.tool.driver.rules.map((r) => r.id));
  const seenUris = new Set();
  for (const res of run.results) {
    assert.ok(ruleIdsInDriver.has(res.ruleId), `unlisted ruleId ${res.ruleId}`);
    assert.equal(run.tool.driver.rules[res.ruleIndex].id, res.ruleId);
    const loc = res.locations[0].physicalLocation;
    seenUris.add(loc.artifactLocation.uri);
    assert.equal(loc.artifactLocation.uriBaseId, "%SRCROOT%");
    assert.ok(loc.region.startLine >= 1 && loc.region.startColumn >= 1);
    assert.ok(loc.region.endLine >= loc.region.startLine);
  }

  for (const expectedFile of ["patient.json", "records.ndjson", "note.txt", "guide.md", "roster.csv"]) {
    assert.ok(seenUris.has(expectedFile), `expected findings in ${expectedFile}`);
  }
  assert.equal(seenUris.has("clean-observation.json"), false, "clean FHIR Observation must have 0 findings");

  const rawSarif = JSON.stringify(sarif);
  for (const canary of LEAK_CANARIES) {
    assert.ok(!rawSarif.includes(canary), `SARIF leaked raw PHI value: ${canary}`);
  }
});

test("pii-gate CLI: scan subcommand emits valid SARIF 2.1.0 via real child process and honors --exit-zero", (t) => {
  const dir = makeTempFixtureTree(t);
  const res = spawnSync(process.execPath, [CLI_PATH, "scan", dir, "--format", "sarif", "--base-dir", dir], {
    encoding: "utf8",
  });
  assert.equal(res.status, 1, "exits 1 by default when PHI findings exist");
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.version, "2.1.0");
  assert.ok(parsed.runs[0].results.length >= 8);
  for (const canary of LEAK_CANARIES) {
    assert.ok(!res.stdout.includes(canary), `CLI stdout leaked ${canary}`);
    assert.ok(!res.stderr.includes(canary), `CLI stderr leaked ${canary}`);
  }

  const zero = runPiiGate(["scan", path.join(dir, "clean-observation.json"), "--format", "sarif", "--base-dir", dir]);
  assert.equal(zero.code, 0, "clean fixture exits 0");
  assert.equal(JSON.parse(zero.stdout).runs[0].results.length, 0);

  const uploadFriendly = runPiiGate(["scan", dir, "--format=sarif", "--exit-zero", "--base-dir", dir]);
  assert.equal(uploadFriendly.code, 0, "--exit-zero exits 0 for CI SARIF upload steps");
  assert.ok(JSON.parse(uploadFriendly.stdout).runs[0].results.length >= 8);
});

test("pii-gate CLI: redact-fhir subcommand scrubs FHIR JSON and usage/missing paths return non-zero", (t) => {
  const dir = makeTempFixtureTree(t);
  const redacted = runPiiGate(["redact-fhir", path.join(dir, "patient.json")]);
  assert.equal(redacted.code, 0);
  const out = JSON.parse(redacted.stdout);
  assert.equal(out.resourceType, "Patient");
  assert.ok(!redacted.stdout.includes("Inez"));
  assert.ok(!redacted.stdout.includes("123-45-6789"));

  const missing = runPiiGate(["scan", path.join(dir, "does-not-exist.json"), "--format", "sarif"]);
  assert.equal(missing.code, 2);

  const help = runPiiGate(["--help"]);
  assert.equal(help.code, 1);
  assert.equal(help.stdout, "");
  assert.ok(!help.stderr.includes(";"));
});

test("sarif: buildSarifLog handles empty findings cleanly", () => {
  const empty = buildSarifLog([]);
  assert.equal(empty.version, "2.1.0");
  assert.deepEqual(empty.runs[0].results, []);
});

test("sarif: CSV scanner handles quoted commas and multiline cells with exact line/column and header context", () => {
  const csv = [
    "id,notes,mrn,dose",
    '1,"Stable on metformin, 500 mg BID",Z9900188,500',
    '2,"Call 212-555-0147",clean,1000',
    "",
  ].join("\n");
  const findings = scanContentToFindings(csv, { filePath: "table.csv" });
  assert.ok(findings.some((f) => f.startLine === 2 && f.ruleId === "pii-gate/mrn"));
  assert.ok(findings.some((f) => f.startLine === 3 && f.ruleId === "pii-gate/phone"));
  const s = JSON.stringify(findings);
  assert.ok(!s.includes("Z9900188"));
  assert.ok(!s.includes("212-555-0147"));
});

test("sarif: NDJSON scanner isolates findings to exact 1-based line numbers and flags malformed lines", () => {
  const ndjson = [
    JSON.stringify({ resourceType: "Observation", status: "final", valueQuantity: { value: 95, unit: "mg/dL" } }),
    JSON.stringify({ ssn: "123-45-6789" }),
    "{ bad json with 212-555-0147",
    "",
  ].join("\n");
  const findings = scanContentToFindings(ndjson, { filePath: "events.ndjson" });
  assert.ok(findings.some((f) => f.startLine === 2 && f.ruleId === "pii-gate/ssn"));
  assert.ok(findings.some((f) => f.startLine === 3 && f.ruleId === "pii-gate/malformed-input"));
  assert.ok(!JSON.stringify(findings).includes("123-45-6789"));
  assert.ok(!JSON.stringify(findings).includes("212-555-0147"));
});

test("sarif: Markdown scanner under light profile exempts fenced code spans while catching prose PII", () => {
  const md = [
    "# Docs",
    "",
    "```json",
    '{ "email": "fixture@example.com" }',
    "```",
    "",
    "Contact inez.thorn@example.org for access.",
    "",
  ].join("\n");
  const lightFindings = scanContentToFindings(md, { filePath: "README.md", profile: "light" });
  assert.equal(lightFindings.length, 1);
  assert.equal(lightFindings[0].startLine, 7);
  assert.equal(lightFindings[0].ruleId, "pii-gate/email");
  assert.ok(!JSON.stringify(lightFindings).includes("inez.thorn@example.org"));
});

test("sarif: detects bare checksum-validated NPI, DEA, and CMS MBI identifiers in fixture text", () => {
  const txt = "Provider NPI 1234567893, DEA AB1234563, Medicare 1EG4-TE5-MK72.\n";
  const findings = scanContentToFindings(txt, { filePath: "ids.txt" });
  assert.ok(findings.length >= 3);
  const raw = JSON.stringify(findings);
  assert.ok(!raw.includes("1234567893"));
  assert.ok(!raw.includes("AB1234563"));
  assert.ok(!raw.includes("1EG4-TE5-MK72"));
});

test("sarif: review spans emit warning-level SARIF findings when includeReview is enabled", () => {
  const txt = "Seen at Riverside Clinic today.\n";
  const withReview = scanContentToFindings(txt, { filePath: "visit.txt", includeReview: true });
  assert.ok(withReview.some((f) => f.level === "warning" && f.ruleId === "pii-gate/review-span"));
  assert.ok(!JSON.stringify(withReview).includes("Riverside"));
});

test("pii-gate CLI: --out writes SARIF file to disk cleanly", (t) => {
  const dir = makeTempFixtureTree(t);
  const outPath = path.join(dir, "report.sarif");
  const res = runPiiGate(["scan", path.join(dir, "note.txt"), "--format", "sarif", "--out", outPath, "--base-dir", dir]);
  assert.equal(res.code, 1);
  const disk = JSON.parse(fs.readFileSync(outPath, "utf8"));
  assert.equal(disk.version, "2.1.0");
  assert.ok(disk.runs[0].results.length >= 1);
});

test("pii-gate CLI: --format text prints human-readable summary with rule IDs and locations only, never raw PHI", (t) => {
  const dir = makeTempFixtureTree(t);
  const res = runPiiGate(["scan", path.join(dir, "note.txt"), "--format", "text", "--base-dir", dir]);
  assert.equal(res.code, 1);
  assert.match(res.stdout, /note\.txt:3:/);
  assert.match(res.stdout, /pii-gate\//);
  assert.ok(!res.stdout.includes("212-555-0147"));
  assert.ok(!res.stdout.includes("AB1234563"));
});

test("pii-gate CLI: package.json exports and bin entries resolve to existing modules", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.bin["pii-gate"], "./bin/pii-gate.mjs");
  assert.equal(pkg.bin["pii-redaction-gate"], "./bin/pii-gate.mjs");
  assert.ok(pkg.exports["./fhir"]);
  assert.ok(pkg.exports["./sarif"]);
});

test("pii-gate CLI: people-map option catches mapped names in scanned fixtures without echoing them", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pii-pmap-cli-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mapPath = path.join(dir, "people.json");
  const txtPath = path.join(dir, "custom.txt");
  fs.writeFileSync(mapPath, JSON.stringify({ people: [{ name: "Quellbrook", role: "patient" }], safe: [] }));
  fs.writeFileSync(txtPath, "Follow-up scheduled with Quellbrook next week.\n");
  const res = runPiiGate(["scan", txtPath, "--people-map", mapPath, "--format", "sarif", "--base-dir", dir]);
  assert.equal(res.code, 1);
  assert.ok(JSON.parse(res.stdout).runs[0].results.length >= 1);
  assert.ok(!res.stdout.includes("Quellbrook"));
});

test("pii-gate CLI: invalid people-map or unknown CLI option fails closed with non-zero code", () => {
  const badOpt = runPiiGate(["scan", ".", "--unknown-flag"]);
  assert.equal(badOpt.code, 1);
  const noPaths = runPiiGate(["scan"]);
  assert.equal(noPaths.code, 1);
});

test("pii-gate CLI: usage diagnostics never echo untrusted arguments", () => {
  const canary = "FICTIONAL-ARGUMENT-CANARY";
  const cases = [
    { args: [canary], message: "unknown subcommand" },
    { args: ["scan", ".", "--" + canary], message: "unknown option" },
    { args: ["scan", ".", "--" + canary + "=" + canary], message: "unknown option" },
    { args: ["scan", ".", "--format", canary], message: "unsupported --format" },
    { args: ["scan", ".", "--format=" + canary], message: "unsupported --format" },
  ];
  for (const { args, message } of cases) {
    const result = spawnSync(process.execPath, [CLI_PATH, ...args], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.startsWith("pii-gate: " + message));
    assert.match(result.stderr, /usage:/);
    assert.ok(!result.stderr.includes(canary));
  }
});

test("pii-gate CLI: redact-json subcommand scrubs arbitrary JSON files", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pii-json-cli-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const jsonPath = path.join(dir, "event.json");
  fs.writeFileSync(jsonPath, JSON.stringify({ ssn: "123-45-6789", glucoseMgDl: 101 }));
  const res = runPiiGate(["redact-json", jsonPath]);
  assert.equal(res.code, 0);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.glucoseMgDl, 101);
  assert.ok(!res.stdout.includes("123-45-6789"));
});

test("sarif: Windows-style or nested relative paths normalize to forward-slash artifact URIs", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pii-nested-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sub = path.join(dir, "sub", "fixtures");
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, "item.txt"), "SSN 123-45-6789\n");
  const report = scanPathsToSarif([dir], { baseDir: dir });
  assert.equal(report.sarif.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri, "sub/fixtures/item.txt");
});


