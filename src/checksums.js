// checksums.js: deterministic healthcare identifier checksum validators and
// HIPAA Safe Harbor (45 CFR 164.514(b)(2)) quasi-identifier normalizers.
//
// Pure: no I/O, no env, no Date. Browser and Deno portable.

import { asciiDigits } from "./shapes.js";

/** ISO/IEC 7812 healthcare issuer prefix prepended conceptually to every 10-digit CMS NPI. */
export const NPI_ISO_PREFIX = "80840";

/**
 * Constant Luhn sum contributed by the 5-digit prefix "80840" ahead of a 9-digit NPI base:
 *   pos 15 ("8", doubled=false -> 8) + pos 14 ("0", doubled=true -> 0) +
 *   pos 13 ("8", doubled=false -> 8) + pos 12 ("4", doubled=true -> 8) +
 *   pos 11 ("0", doubled=false -> 0) = 24.
 */
export const NPI_LUHN_PREFIX_CONSTANT = 24;

/** Active DEA registrant type prefixes under 21 CFR 1301. */
export const DEA_REGISTRANT_CLASSES = Object.freeze(["A", "B", "F", "G", "M", "P", "R"]);
const DEA_CLASS_SET = new Set(DEA_REGISTRANT_CLASSES);

/** Letters strictly excluded from CMS Medicare Beneficiary Identifiers (MLN909361). */
export const MBI_EXCLUDED_LETTERS = Object.freeze(["S", "L", "O", "I", "B", "Z"]);

// Allowed uppercase MBI letters: [AC-HJKMNP-RT-Y] (20 characters).
const MBI_ALPHA_RE = /^[AC-HJKMNP-RT-Y]$/;
const MBI_ALNUM_RE = /^[AC-HJKMNP-RT-Y0-9]$/;
const MBI_DIGIT_RE = /^[0-9]$/;
const MBI_NONZERO_DIGIT_RE = /^[1-9]$/;

const MBI_POSITION_RULES = Object.freeze([
  MBI_NONZERO_DIGIT_RE, // 1: C (1..9)
  MBI_ALPHA_RE,         // 2: A
  MBI_ALNUM_RE,         // 3: AN
  MBI_DIGIT_RE,         // 4: N
  MBI_ALPHA_RE,         // 5: A
  MBI_ALNUM_RE,         // 6: AN
  MBI_DIGIT_RE,         // 7: N
  MBI_ALPHA_RE,         // 8: A
  MBI_ALPHA_RE,         // 9: A
  MBI_DIGIT_RE,         // 10: N
  MBI_DIGIT_RE,         // 11: N
]);

/**
 * Restricted 3-digit US ZIP prefixes whose 2000 Census geographic units contained
 * fewer than 20,000 people and must be zeroed to "000" under 45 CFR 164.514(b)(2)(i)(B).
 */
export const SAFE_HARBOR_RESTRICTED_ZIP3 = Object.freeze([
  "036", "059", "063", "102", "203", "556", "692", "790",
  "821", "823", "830", "831", "878", "879", "884", "890", "893",
]);
const RESTRICTED_ZIP3_SET = new Set(SAFE_HARBOR_RESTRICTED_ZIP3);

/**
 * Compute the ISO/IEC 7812 Luhn check digit (0..9) for a 9-digit NPI base string
 * using the mandatory "80840" healthcare prefix constant (+24).
 *
 * @param {string} nineDigits
 * @returns {number|null}
 */
export function computeNpiCheckDigit(nineDigits) {
  if (typeof nineDigits !== "string") return null;
  const digits = asciiDigits(nineDigits.trim());
  if (!/^\d{9}$/.test(digits)) return null;
  let sum = NPI_LUHN_PREFIX_CONSTANT;
  for (let i = 8; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    // Rightmost base digit (index 8) is doubled, alternating leftward (indices 8, 6, 4, 2, 0).
    if ((8 - i) % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return (10 - (sum % 10)) % 10;
}

/**
 * Validate a 10-digit CMS National Provider Identifier (or 15-digit "80840"-prefixed ISO card form).
 * Standard CMS issuance begins with "1" (Type 1 individual) or "2" (Type 2 organization).
 *
 * @param {unknown} value
 * @param {{ allowIsoPrefix?: boolean, allowReservedFirstDigit?: boolean }} [opts]
 * @returns {boolean}
 */
export function isValidNpi(value, { allowIsoPrefix = true, allowReservedFirstDigit = false } = {}) {
  if (typeof value !== "string") return false;
  let digits = asciiDigits(value.trim());
  if (allowIsoPrefix && digits.length === 15 && digits.startsWith(NPI_ISO_PREFIX)) {
    digits = digits.slice(5);
  }
  if (!/^\d{10}$/.test(digits)) return false;
  const first = digits[0];
  if (allowReservedFirstDigit ? first === "0" : first !== "1" && first !== "2") return false;
  const expected = computeNpiCheckDigit(digits.slice(0, 9));
  return expected !== null && digits.charCodeAt(9) - 48 === expected;
}

/**
 * Compute the 9th-character check digit (0..9) for a 6-digit DEA serial string:
 *   ((d1 + d3 + d5) + 2 * (d2 + d4 + d6)) mod 10.
 *
 * @param {string} sixDigits
 * @returns {number|null}
 */
export function computeDeaCheckDigit(sixDigits) {
  if (typeof sixDigits !== "string") return null;
  const digits = asciiDigits(sixDigits.trim());
  if (!/^\d{6}$/.test(digits)) return null;
  const d1 = digits.charCodeAt(0) - 48;
  const d2 = digits.charCodeAt(1) - 48;
  const d3 = digits.charCodeAt(2) - 48;
  const d4 = digits.charCodeAt(3) - 48;
  const d5 = digits.charCodeAt(4) - 48;
  const d6 = digits.charCodeAt(5) - 48;
  return ((d1 + d3 + d5) + 2 * (d2 + d4 + d6)) % 10;
}

/**
 * Validate a 9-character DEA registration number ([A,B,F,G,M,P,R] registrant class,
 * surname initial or "9", 6 serial digits, and weighted mod-10 check digit).
 *
 * @param {unknown} value
 * @param {{ allowLowercase?: boolean }} [opts]
 * @returns {boolean}
 */
export function isValidDea(value, { allowLowercase = false } = {}) {
  if (typeof value !== "string") return false;
  const raw = asciiDigits(value.trim());
  const normalized = allowLowercase ? raw.toUpperCase() : raw;
  const m = /^([A-Z])([A-Z9])(?:[\s\-\u2010-\u2013])?(\d{6})(\d)$/.exec(normalized);
  if (!m) return false;
  const [, registrantClass, , serial, checkChar] = m;
  if (!DEA_CLASS_SET.has(registrantClass)) return false;
  const expected = computeDeaCheckDigit(serial);
  return expected !== null && checkChar.charCodeAt(0) - 48 === expected;
}

/**
 * Validate and canonicalize a CMS Medicare Beneficiary Identifier (MBI) to its
 * unseparated 11-character uppercase form, or null if invalid.
 *
 * Accepts unseparated "XXXXXXXXXXX" or 4-3-4 separated "XXXX-XXX-XXXX" / "XXXX XXX XXXX".
 *
 * @param {unknown} value
 * @param {{ allowLowercase?: boolean }} [opts]
 * @returns {string|null}
 */
export function normalizeMbi(value, { allowLowercase = false } = {}) {
  if (typeof value !== "string") return null;
  const raw = asciiDigits(value.trim());
  const candidate = allowLowercase ? raw.toUpperCase() : raw;
  let compact = null;
  if (/^[A-Z0-9]{11}$/.test(candidate)) {
    compact = candidate;
  } else {
    const grouped = /^([A-Z0-9]{4})([-\s\u2010-\u2013])([A-Z0-9]{3})\2([A-Z0-9]{4})$/.exec(candidate);
    if (grouped) compact = grouped[1] + grouped[3] + grouped[4];
  }
  if (!compact || compact.length !== 11) return null;
  for (let i = 0; i < 11; i++) {
    if (!MBI_POSITION_RULES[i].test(compact[i])) return null;
  }
  return compact;
}

/**
 * True when value satisfies the 11-character CMS MBI positional grammar
 * and contains none of the excluded letters S, L, O, I, B, Z.
 *
 * @param {unknown} value
 * @param {{ allowLowercase?: boolean }} [opts]
 * @returns {boolean}
 */
export function isValidMbi(value, opts = {}) {
  return normalizeMbi(value, opts) !== null;
}

/**
 * Normalize a patient age under HIPAA Safe Harbor (45 CFR 164.514(b)(2)(i)(C)):
 * ages strictly over 89 are aggregated into "90+", ages 0..89 return their integer string,
 * and out-of-range or non-numeric inputs return null.
 *
 * @param {unknown} age
 * @returns {string|null}
 */
export function normalizeSafeHarborAge(age) {
  if (age === "90+") return "90+";
  let n;
  if (typeof age === "number") {
    n = age;
  } else if (typeof age === "string") {
    const trimmed = asciiDigits(age.trim());
    if (!/^\d{1,3}$/.test(trimmed)) return null;
    n = Number(trimmed);
  } else {
    return null;
  }
  if (!Number.isFinite(n) || n < 0 || n > 150) return null;
  const years = Math.floor(n);
  return years > 89 ? "90+" : String(years);
}

function extractZip3(zip) {
  if (typeof zip !== "string") return null;
  const trimmed = asciiDigits(zip.trim());
  if (/^\d{3}$/.test(trimmed)) return trimmed;
  if (/^\d{5}(?:[-\u2010-\u2013]\d{4})?$/.test(trimmed)) return trimmed.slice(0, 3);
  return null;
}

/**
 * True when a 3-digit, 5-digit, or ZIP+4 US postal code falls in one of the 17
 * restricted Census <20,000-population geographic units.
 *
 * @param {unknown} zip
 * @returns {boolean}
 */
export function isRestrictedSafeHarborZip(zip) {
  const zip3 = extractZip3(zip);
  return zip3 !== null && RESTRICTED_ZIP3_SET.has(zip3);
}

/**
 * Normalize a US ZIP (3-digit, 5-digit, or ZIP+4) under HIPAA Safe Harbor
 * (45 CFR 164.514(b)(2)(i)(B)): returns "000" for the 17 restricted low-population
 * 3-digit prefixes, the initial 3 digits otherwise, or null on invalid input.
 *
 * @param {unknown} zip
 * @returns {string|null}
 */
export function normalizeSafeHarborZip(zip) {
  const zip3 = extractZip3(zip);
  if (zip3 === null) return null;
  if (zip3 === "000" || RESTRICTED_ZIP3_SET.has(zip3)) return "000";
  return zip3;
}

/**
 * Normalize structured quasi-identifiers (age and ZIP) under HIPAA Safe Harbor.
 *
 * @param {{ age?: unknown, zip?: unknown }} [record]
 * @returns {{ readonly age: string|null, readonly zip: string|null, readonly ageAggregated: boolean, readonly zipZeroed: boolean }}
 */
export function normalizeSafeHarborQuasiIdentifiers({ age = undefined, zip = undefined } = {}) {
  const normalizedAge = age === undefined || age === null ? null : normalizeSafeHarborAge(age);
  const normalizedZip = zip === undefined || zip === null ? null : normalizeSafeHarborZip(zip);
  return Object.freeze({
    age: normalizedAge,
    zip: normalizedZip,
    ageAggregated: normalizedAge === "90+",
    zipZeroed: normalizedZip === "000",
  });
}

/**
 * Build frozen extraPatternRules compatible with redactText(text, { extraPatternRules })
 * to redact bare checksum-verified NPIs, DEA numbers, and CMS MBIs while leaving
 * non-matching clinical numbers untouched.
 */
export function checksumPatternRules() {
  return Object.freeze([
    Object.freeze({
      type: "account",
      re: /(?<![A-Za-z0-9\uFF10-\uFF19-])(?:80840)?[12\uFF11\uFF12][0-9\uFF10-\uFF19]{9}(?![A-Za-z0-9\uFF10-\uFF19-])/g,
      validate: (m) => isValidNpi(m),
    }),
    Object.freeze({
      type: "account",
      re: /\b[ABFGMPR][A-Z9](?:[ -])?[0-9\uFF10-\uFF19]{7}\b/g,
      validate: (m) => isValidDea(m),
    }),
    Object.freeze({
      type: "account",
      re: /\b[1-9][AC-HJKMNP-RT-Y][AC-HJKMNP-RT-Y0-9][0-9](?:([- ])[AC-HJKMNP-RT-Y][AC-HJKMNP-RT-Y0-9][0-9]\1[AC-HJKMNP-RT-Y]{2}[0-9]{2}|[AC-HJKMNP-RT-Y][AC-HJKMNP-RT-Y0-9][0-9][AC-HJKMNP-RT-Y]{2}[0-9]{2})\b/g,
      validate: (m) => isValidMbi(m),
    }),
  ]);
}

export default {
  NPI_ISO_PREFIX,
  NPI_LUHN_PREFIX_CONSTANT,
  DEA_REGISTRANT_CLASSES,
  MBI_EXCLUDED_LETTERS,
  SAFE_HARBOR_RESTRICTED_ZIP3,
  computeNpiCheckDigit,
  isValidNpi,
  computeDeaCheckDigit,
  isValidDea,
  normalizeMbi,
  isValidMbi,
  normalizeSafeHarborAge,
  isRestrictedSafeHarborZip,
  normalizeSafeHarborZip,
  normalizeSafeHarborQuasiIdentifiers,
  checksumPatternRules,
};
