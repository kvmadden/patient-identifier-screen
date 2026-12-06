import { test } from "node:test";
import assert from "node:assert/strict";

import {
  NPI_ISO_PREFIX,
  NPI_LUHN_PREFIX_CONSTANT,
  DEA_REGISTRANT_CLASSES,
  MBI_EXCLUDED_LETTERS,
  SAFE_HARBOR_RESTRICTED_ZIP3,
  computeNpiCheckDigit,
  isValidNpi,
  computeDeaCheckDigit,
  isValidDea,
  isValidMbi,
  normalizeMbi,
  isRestrictedSafeHarborZip,
  normalizeSafeHarborAge,
  normalizeSafeHarborZip,
  normalizeSafeHarborQuasiIdentifiers,
  checksumPatternRules,
  redactText,
} from "../src/index.js";

test("NPI validator enforces ISO/IEC 7812 80840 prefix +24 Luhn constant", () => {
  assert.equal(NPI_ISO_PREFIX, "80840");
  assert.equal(NPI_LUHN_PREFIX_CONSTANT, 24);

  // CMS canonical synthetic example: base 123456789 -> check digit 3
  assert.equal(computeNpiCheckDigit("123456789"), 3);
  assert.equal(isValidNpi("1234567893"), true);
  assert.equal(isValidNpi("808401234567893"), true);
  assert.equal(isValidNpi("１２３４５６７８９３"), true);

  // Type 2 organization NPI starting with 2: base 209182736 -> check digit
  const orgCheck = computeNpiCheckDigit("209182736");
  assert.equal(typeof orgCheck, "number");
  assert.equal(isValidNpi(`209182736${orgCheck}`), true);

  // Single-digit corruption and adjacent transposition must fail
  assert.equal(isValidNpi("1234567894"), false);
  assert.equal(isValidNpi("1234567983"), false);

  // A 10-digit number that passes standard card Luhn (without +24) MUST fail NPI Luhn
  // Base 123456789 has doubled-sum 23 + undoubled-sum 20 = 43 -> card Luhn check digit is 7 (43+7=50)
  assert.equal(isValidNpi("1234567897"), false);

  // Ordinary clinical 10-digit runs, lot numbers starting with 0 or 9, and non-strings fail
  assert.equal(isValidNpi("0000000006"), false);
  assert.equal(isValidNpi("9876543210"), false);
  assert.equal(isValidNpi("123456789"), false);
  assert.equal(isValidNpi("12345678930"), false);
  assert.equal(isValidNpi(1234567893), false);
  assert.equal(computeNpiCheckDigit("12345"), null);
});

test("DEA validator enforces [A,B,F,G,M,P,R] registrant class and mod-10 weighted checksum", () => {
  assert.deepEqual(DEA_REGISTRANT_CLASSES, ["A", "B", "F", "G", "M", "P", "R"]);

  // Synthetic digits 123456: (1+3+5) + 2*(2+4+6) = 9 + 24 = 33 -> check digit 3
  assert.equal(computeDeaCheckDigit("123456"), 3);
  for (const cls of DEA_REGISTRANT_CLASSES) {
    assert.equal(isValidDea(`${cls}Z1234563`), true, `class ${cls}`);
  }
  // Agency / DoD 9-second-character syntax
  assert.equal(isValidDea("G91234563"), true);
  assert.equal(isValidDea("FM-2468135"), false);
  // Check (2+6+1) + 2*(4+8+3) = 9 + 30 = 39 -> check digit 9
  assert.equal(computeDeaCheckDigit("246813"), 9);
  assert.equal(isValidDea("FM-2468139"), true);
  assert.equal(isValidDea("FM 2468139"), true);

  // Invalid registrant prefix letters (e.g., retired X waiver, C, D, Z) fail
  for (const bad of ["XZ1234563", "CZ1234563", "DZ1234563", "ZZ1234563", "A01234563"]) {
    assert.equal(isValidDea(bad), false, `rejected ${bad}`);
  }

  // Wrong check digit fails
  assert.equal(isValidDea("AZ1234564"), false);

  // Case sensitivity default vs opt-in
  assert.equal(isValidDea("az1234563"), false);
  assert.equal(isValidDea("az1234563", { allowLowercase: true }), true);
  assert.equal(computeDeaCheckDigit("12345"), null);
});

test("CMS MBI validator enforces 11-character positional grammar and excludes S, L, O, I, B, Z", () => {
  assert.deepEqual(MBI_EXCLUDED_LETTERS, ["S", "L", "O", "I", "B", "Z"]);

  // Canonical synthetic CMS MBI shape: C A AN N - A AN N - A A N N
  assert.equal(isValidMbi("1EG4TE5MK72"), true);
  assert.equal(isValidMbi("1EG4-TE5-MK72"), true);
  assert.equal(isValidMbi("1EG4 TE5 MK72"), true);
  assert.equal(normalizeMbi("1EG4-TE5-MK72"), "1EG4TE5MK72");

  // Position 3 and Position 6 allow digits as well as allowed letters (AN)
  assert.equal(isValidMbi("2C90-A41-PQ88"), true);

  // Position 1 cannot be 0
  assert.equal(isValidMbi("0EG4TE5MK72"), false);

  // Excluded letters S, L, O, I, B, Z must fail at every alphabetic or alphanumeric slot
  for (const banned of MBI_EXCLUDED_LETTERS) {
    assert.equal(isValidMbi(`1${banned}G4TE5MK72`), false, `pos 2 ${banned}`);
    assert.equal(isValidMbi(`1E${banned}4TE5MK72`), false, `pos 3 ${banned}`);
    assert.equal(isValidMbi(`1EG4${banned}E5MK72`), false, `pos 5 ${banned}`);
    assert.equal(isValidMbi(`1EG4T${banned}5MK72`), false, `pos 6 ${banned}`);
    assert.equal(isValidMbi(`1EG4TE5${banned}K72`), false, `pos 8 ${banned}`);
    assert.equal(isValidMbi(`1EG4TE5M${banned}72`), false, `pos 9 ${banned}`);
  }

  // Wrong positional types (digits in strict alpha slots or letters in strict numeric slots)
  assert.equal(isValidMbi("12G4TE5MK72"), false); // pos 2 must be A
  assert.equal(isValidMbi("1EGA-TE5-MK72"), false); // pos 4 must be N
  assert.equal(isValidMbi("1EG4-7E5-MK72"), false); // pos 5 must be A
  assert.equal(isValidMbi("1EG4-TEA-MK72"), false); // pos 7 must be N
  assert.equal(isValidMbi("1EG4-TE5-9K72"), false); // pos 8 must be A
  assert.equal(isValidMbi("1EG4-TE5-M972"), false); // pos 9 must be A
  assert.equal(isValidMbi("1EG4-TE5-MKA2"), false); // pos 10 must be N
  assert.equal(isValidMbi("1EG4-TE5-MK7A"), false); // pos 11 must be N

  // Malformed hyphenation or mixed separators fail
  assert.equal(isValidMbi("1EG-4TE5-MK72"), false);
  assert.equal(isValidMbi("1EG4-TE5 MK72"), false);
  assert.equal(normalizeMbi("1SO4-BI5-LZ72"), null);
});

test("HIPAA Safe Harbor (45 CFR 164.514(b)(2)) normalizes ages > 89 to 90+ and restricted 3-digit ZIPs to 000", () => {
  assert.equal(SAFE_HARBOR_RESTRICTED_ZIP3.length, 17);
  const expectedRestricted = [
    "036", "059", "063", "102", "203", "556", "692", "790",
    "821", "823", "830", "831", "878", "879", "884", "890", "893",
  ];
  assert.deepEqual(SAFE_HARBOR_RESTRICTED_ZIP3, expectedRestricted);

  // Age boundary: 89 stays "89", 90 and above collapse to "90+"
  assert.equal(normalizeSafeHarborAge(0), "0");
  assert.equal(normalizeSafeHarborAge(89), "89");
  assert.equal(normalizeSafeHarborAge("89"), "89");
  assert.equal(normalizeSafeHarborAge(90), "90+");
  assert.equal(normalizeSafeHarborAge(94), "90+");
  assert.equal(normalizeSafeHarborAge("102"), "90+");
  assert.equal(normalizeSafeHarborAge("90+"), "90+");
  assert.equal(normalizeSafeHarborAge(-1), null);
  assert.equal(normalizeSafeHarborAge(NaN), null);
  assert.equal(normalizeSafeHarborAge("unknown"), null);

  // Restricted <20,000-population Census 3-digit ZIP prefixes collapse to "000"
  for (const prefix of expectedRestricted) {
    assert.equal(isRestrictedSafeHarborZip(`${prefix}12`), true, prefix);
    assert.equal(normalizeSafeHarborZip(`${prefix}12`), "000", prefix);
    assert.equal(normalizeSafeHarborZip(`${prefix}12-4401`), "000", `${prefix}+4`);
  }

  // Unrestricted 5-digit and ZIP+4 codes truncate to initial 3 digits, and "000" is idempotent
  assert.equal(isRestrictedSafeHarborZip("02118"), false);
  assert.equal(normalizeSafeHarborZip("02118"), "021");
  assert.equal(normalizeSafeHarborZip("94107-1234"), "941");
  assert.equal(normalizeSafeHarborZip("000"), "000");
  assert.equal(normalizeSafeHarborZip("12"), null);
  assert.equal(normalizeSafeHarborZip("ABCDE"), null);

  // Combined quasi-identifier normalizer
  assert.deepEqual(
    normalizeSafeHarborQuasiIdentifiers({ age: 93, zip: "82190-0001" }),
    { age: "90+", zip: "000", ageAggregated: true, zipZeroed: true },
  );
  assert.deepEqual(
    normalizeSafeHarborQuasiIdentifiers({ age: 64, zip: "02118" }),
    { age: "64", zip: "021", ageAggregated: false, zipZeroed: false },
  );
});

test("checksumPatternRules composes with redactText extraPatternRules to catch bare NPIs, DEAs and MBIs without false-matching non-checksum digits", () => {
  const extraPatternRules = checksumPatternRules();
  const note = "Prescriber 1234567893, reg AZ1234563, coverage 1EG4-TE5-MK72, lot 1234567894.";
  const r = redactText(note, {
    profile: "identifiers",
    peopleMap: { people: [], safe: [] },
    extraPatternRules,
  });
  assert.ok(!r.text.includes("1234567893"), "valid bare NPI removed");
  assert.ok(!r.text.includes("AZ1234563"), "valid bare DEA removed");
  assert.ok(!r.text.includes("1EG4-TE5-MK72"), "valid bare MBI removed");
  assert.ok(r.text.includes("1234567894"), "invalid-checksum lot number not removed by NPI rule");
});
