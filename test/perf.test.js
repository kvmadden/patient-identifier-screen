// perf.test.js: the rules run in linear time on long and hostile input
// (register 31, 36). The old email rule took 17 seconds on 100 KB of "a.".
// Budgets are loose on purpose so a slow or busy machine does not fail them.
// The growth check catches a quadratic rule: eight times the input takes about
// eight times as long when linear and sixty-four times when quadratic. The test
// fails above twenty, with only a 30 ms floor for timer noise, so a quadratic
// path fails even when the small input is fast (review round 2, K22).
// The npm test command runs files serially to keep unrelated tests from
// competing for CPU while these measurements run.

import { test } from "node:test";
import assert from "node:assert/strict";
import { redactText } from "../src/engine.js";

const OPTS = { profile: "identifiers", peopleMap: { people: [], safe: [] } };
// Use thread time where available. Older Node 22 releases only expose
// process time, which also counts other threads and can hide interruptions.
const cpuUsage = process.threadCpuUsage ?? process.cpuUsage;
function sample(text) {
  const start = cpuUsage();
  const t0 = performance.now();
  const r = redactText(text, OPTS);
  const wall = performance.now() - t0;
  const { user, system } = cpuUsage(start);
  assert.notEqual(r.status, "blocked");
  return { wall, cpu: (user + system) / 1000 };
}

function measure(text, run) {
  const samples = [run(text), run(text), run(text)];
  return {
    wall: Math.min(...samples.map((s) => s.wall)),
    cpu: Math.min(...samples.map((s) => s.cpu)),
    interrupted: samples.every(({ wall, cpu }) => wall - cpu > Math.max(30, cpu)),
  };
}

function checkShape(unit, run = sample) {
  const small = measure(unit.repeat(2000), run);
  const text = unit.repeat(16000);
  const big = measure(text, run);
  const label = JSON.stringify(unit);
  assert.ok(big.wall < 15000, `${label} x16000 took ${big.wall.toFixed(0)} ms`);
  assert.ok(big.cpu < small.cpu * 20 + 30, `${label}: CPU grew from ${small.cpu.toFixed(1)} to ${big.cpu.toFixed(1)} ms`);
  // Only if all three large runs spent more than half their wall time off
  // CPU (and lost over 30 ms each), take one extra wall reading for growth.
  // The original absolute deadline and CPU growth must already have passed.
  const wall = big.interrupted ? Math.min(big.wall, run(text).wall) : big.wall;
  assert.ok(wall < small.wall * 20 + 30, `${label}: ${small.wall.toFixed(0)} ms, then ${wall.toFixed(0)} ms at eight times the size`);
}

redactText("warm up the lexicon", OPTS);

test("perf: hostile repeated shapes finish within budget and grow linearly", () => {
  // "A. " is a chain of initials with no surname (review round 2, G14).
  for (const unit of ["a.", "a@", "1-", "Dr. ", "Aa ", "1/", "aa@aa.", "x", "A. ", "A.B. ", "d-e-", "[x]"]) {
    checkShape(unit);
  }
});

test("perf: a realistic 100 KB note finishes within budget", () => {
  const note = "Patient Inez Thorn (MRN 4471023), DOB 03/14/1951, seen at Mercy Ridge Hospital by Dr. Emrys Calder.\n" +
    "Past Medical History: HTN, DM2, Parkinson's disease. Continue lisinopril 10 mg daily.\n" +
    "Phone (330) 555-0177. Email inez.thorn@example.org. Lives at 16 Rosewood Terrace, Akron, OH 44301.\n";
  const text = note.repeat(Math.ceil(100000 / note.length));
  assert.ok(measure(text, sample).wall < 20000);
});

// Scripted wall and CPU readings exercise scheduling noise without a busy loop.
test("perf sampling: only three interrupted runs permit one more wall measurement", () => {
  const readings = [
    ...Array(3).fill({ wall: 5, cpu: 5 }),
    ...Array(3).fill({ wall: 250, cpu: 40 }),
    { wall: 42, cpu: 40 },
  ];
  checkShape("x", () => readings.shift());
  assert.equal(readings.length, 0);
});

test("perf sampling: one uninterrupted large run rules out an extra attempt", () => {
  const readings = [
    ...Array(3).fill({ wall: 5, cpu: 5 }),
    { wall: 250, cpu: 40 },
    { wall: 130, cpu: 100 },
    { wall: 250, cpu: 40 },
    { wall: 42, cpu: 40 },
  ];
  assert.throws(() => checkShape("x", () => readings.shift()), /eight times/);
  assert.equal(readings.length, 1);
});

test("perf sampling: sustained delays, actual CPU growth and hard limits still fail", () => {
  function fails(small, large, expected, count) {
    let calls = 0;
    assert.throws(() => checkShape("x", () => (++calls <= 3 ? small : large)), expected);
    assert.equal(calls, count);
  }
  const fast = { wall: 5, cpu: 5 };
  fails(fast, { wall: 250, cpu: 40 }, /eight times/, 7);
  fails(fast, { wall: 130, cpu: 100 }, /eight times/, 6);
  fails({ wall: 100, cpu: 5 }, { wall: 500, cpu: 130 }, /CPU/, 6);
  fails(fast, { wall: 15000, cpu: 40 }, /15000 ms/, 6);
});
