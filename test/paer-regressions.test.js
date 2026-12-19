// paer-regressions.test.js: two redactions the Prior Auth Evidence Review
// still sees on current main. Clinical abbreviations stay words. A plain
// phrase in a person field stays a phrase. Real names in those fields still go.

import { test } from "node:test";
import assert from "node:assert/strict";
import { redactText } from "../src/engine.js";

const out = (s) => redactText(s).text;

const ABBREVIATIONS = ["CAD", "ASCVD", "MI", "CHD", "PCI", "CABG", "PAD", "TIA", "STEMI", "T2DM", "HTN"];

test("paer: a clinical abbreviation after Re: is not a name", () => {
  const text = "Re: CAD\nIndication: CAD with prior MI\nAge: 62\n";
  assert.equal(out(text), text);
});

test("paer: clinical abbreviations never become names", () => {
  for (const abbr of ABBREVIATIONS) {
    const reLine = `Re: ${abbr}\n`;
    assert.equal(out(reLine), reLine, reLine);
    const sentence = `History of ${abbr} with prior disease.\n`;
    assert.equal(out(sentence), sentence, sentence);
  }
  const paired = "History of CAD, MI, and HTN.\n";
  assert.equal(out(paired), paired);
  const note = "CAD, MI\nIndication: CAD with prior MI\n";
  assert.equal(out(note), note);
});

test("paer: see attached stays in Patient, Name and Re fields", () => {
  for (const label of ["Patient", "Name", "Re"]) {
    const text = `${label}: see attached\n`;
    assert.equal(out(text), text);
  }
});

test("paer: real names in those fields are still removed", () => {
  assert.equal(out("Patient: Rowan Vale\n"), "Patient: [name]\n");
  assert.equal(out("Re: Rowan Vale\n"), "Re: [name]\n");
  assert.equal(out("Patient: mira brookvale\n"), "Patient: [name] brookvale\n");
});

test("paer: a first name that opens an ordinary phrase is still removed", () => {
  // The see-attached fix must not let other first names through as phrases.
  assert.equal(out("Patient: grace period\n"), "Patient: [name] period\n");
  assert.equal(out("Pt: joy ride\n"), "Pt: [name] ride\n");
  assert.equal(out("Patient: rose garden\n"), "Patient: [name] garden\n");
  assert.equal(out("Name: faith rivers\n"), "Name: [name] rivers\n");
});
