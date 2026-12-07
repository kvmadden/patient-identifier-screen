// sarif.js: OASIS SARIF 2.1.0 scanner for .json, .ndjson, .txt, .md, and .csv
// fixtures. Reports 1-based physical locations and rule IDs without ever
// echoing raw PHI or secret values in messages, snippets, or fingerprints.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

import {
  redactText,
  splitCodeSegments,
  REDACTION_VERSION,
} from "./engine.js";
import { resolveProfile } from "./profiles.js";
import {
  isValidNpi,
  isValidDea,
  isValidMbi,
  normalizeSafeHarborAge,
  normalizeSafeHarborZip,
  checksumPatternRules,
} from "./checksums.js";
import { isCanonicalCodingSystem } from "./fhirRedactor.js";

export const SARIF_VERSION = "2.1.0";
export const SARIF_SCHEMA = "https://json.schemastore.org/sarif-2.1.0.json";
export const SCANNABLE_EXTENSIONS = Object.freeze([".json", ".ndjson", ".txt", ".md", ".csv"]);

function rule(id, name, shortText, severity = "8.0", defaultLevel = "error") {
  return Object.freeze({
    id,
    name,
    shortDescription: Object.freeze({ text: shortText }),
    fullDescription: Object.freeze({
      text: `${shortText}. Matched characters are never echoed in SARIF output.`,
    }),
    defaultConfiguration: Object.freeze({ level: defaultLevel }),
    properties: Object.freeze({
      tags: Object.freeze(["security", "privacy", "hipaa", "pii"]),
      "security-severity": severity,
    }),
  });
}

export const SARIF_RULES = Object.freeze([
  rule("pii-gate/ssn", "SocialSecurityNumber", "US Social Security number detected in fixture", "9.5"),
  rule("pii-gate/mbi", "MedicareBeneficiaryIdentifier", "CMS Medicare Beneficiary Identifier detected in fixture", "9.0"),
  rule("pii-gate/mrn", "MedicalRecordNumber", "Medical record number detected in fixture", "9.0"),
  rule("pii-gate/npi", "NationalProviderIdentifier", "CMS National Provider Identifier detected in fixture", "7.5"),
  rule("pii-gate/dea", "DeaRegistrationNumber", "DEA practitioner registration number detected in fixture", "8.5"),
  rule("pii-gate/dob", "DateOfBirth", "Birth date or deceased timestamp detected in fixture", "8.5"),
  rule("pii-gate/date", "ClinicalDate", "Individual-linked calendar date detected in fixture", "7.0"),
  rule("pii-gate/age", "AgeOver89", "Age strictly above 89 years detected under HIPAA Safe Harbor", "8.0"),
  rule("pii-gate/name", "PersonOrFacilityName", "Person or entity name detected in fixture", "8.0"),
  rule("pii-gate/phone", "TelephoneNumber", "Telephone number detected in fixture", "7.5"),
  rule("pii-gate/fax", "FaxNumber", "Fax number detected in fixture", "7.5"),
  rule("pii-gate/email", "EmailAddress", "Email address detected in fixture", "7.5"),
  rule("pii-gate/address", "GeographicAddress", "Street address, city, or unnormalized postal code detected in fixture", "8.0"),
  rule("pii-gate/card", "PaymentCardNumber", "Luhn-validated payment card number detected in fixture", "9.0"),
  rule("pii-gate/account", "AccountOrMemberIdentifier", "Account, claim, member, or license identifier detected in fixture", "8.0"),
  rule("pii-gate/license", "CertificateOrLicenseNumber", "Clinical license or certificate number detected in fixture", "8.0"),
  rule("pii-gate/device", "DeviceSerialOrUdi", "Medical device serial, lot, or UDI identifier detected in fixture", "7.5"),
  rule("pii-gate/vehicle", "VehicleIdentifier", "Vehicle VIN or license plate detected in fixture", "7.5"),
  rule("pii-gate/url", "IdentifyingWebUrl", "Non-canonical web URL detected in clinical fixture", "6.5"),
  rule("pii-gate/ip", "IpAddress", "IPv4 or IPv6 network address detected in fixture", "7.0"),
  rule("pii-gate/coords", "GeographicCoordinates", "Latitude/longitude coordinates detected in fixture", "8.0"),
  rule("pii-gate/photo", "BiometricOrPhotoAttachment", "Unredacted photo or binary attachment detected in FHIR resource", "8.5"),
  rule("pii-gate/topic", "SensitiveTopicSentence", "Sensitive personal topic sentence detected under topic tier", "6.5"),
  rule("pii-gate/fhir-identifier", "FhirStructuralIdentifier", "Unredacted HL7 FHIR structural identifier or reference detected", "8.5"),
  rule("pii-gate/malformed-identifier", "MalformedFhirIdentifier", "Malformed or unhandled HL7 FHIR Identifier node failed closed", "9.0"),
  rule("pii-gate/malformed-input", "MalformedFixtureInput", "Malformed UTF-8, JSON, or unreadable fixture input failed closed", "8.5"),
  rule("pii-gate/review-span", "ResidualReviewSpan", "Uncertain span flagged by residual scan for human review", "5.5", "warning"),
]);

const RULE_INDEX_BY_ID = new Map(SARIF_RULES.map((r, idx) => [r.id, idx]));

const TOKEN_TO_RULE = Object.freeze({
  ssn: "pii-gate/ssn",
  mbi: "pii-gate/mbi",
  mrn: "pii-gate/mrn",
  npi: "pii-gate/npi",
  dea: "pii-gate/dea",
  dob: "pii-gate/dob",
  date: "pii-gate/date",
  age: "pii-gate/age",
  name: "pii-gate/name",
  patient: "pii-gate/name",
  clinician: "pii-gate/name",
  family: "pii-gate/name",
  staff: "pii-gate/name",
  phone: "pii-gate/phone",
  fax: "pii-gate/fax",
  email: "pii-gate/email",
  address: "pii-gate/address",
  coords: "pii-gate/coords",
  card: "pii-gate/card",
  account: "pii-gate/account",
  license: "pii-gate/license",
  device: "pii-gate/device",
  vehicle: "pii-gate/vehicle",
  url: "pii-gate/url",
  ip: "pii-gate/ip",
  photo: "pii-gate/photo",
});

function buildLineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return {
    toLineCol(offset) {
      const clamped = Math.max(0, Math.min(offset, text.length));
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= clamped) lo = mid;
        else hi = mid - 1;
      }
      return { line: lo + 1, column: clamped - starts[lo] + 1 };
    },
  };
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const EMITTED_TOKEN_RE = /\[([a-z][a-z0-9_-]{1,24})\]/g;

function alignLineTokens(lineInput, lineOutput) {
  if (lineInput === lineOutput) return [];
  const pieces = [];
  const tokens = [];
  let last = 0;
  for (const m of lineOutput.matchAll(EMITTED_TOKEN_RE)) {
    pieces.push(lineOutput.slice(last, m.index));
    tokens.push(m[1]);
    last = m.index + m[0].length;
  }
  pieces.push(lineOutput.slice(last));
  if (tokens.length === 0) return [];

  if (lineInput.length <= 4096 && tokens.length <= 32) {
    try {
      const re = new RegExp("^" + pieces.map(escapeRe).join("([\\s\\S]+?)") + "$", "d");
      const m = re.exec(lineInput);
      if (m && m.indices) {
        return tokens.map((token, i) => {
          const [start, end] = m.indices[i + 1];
          return { start, end, token };
        });
      }
    } catch {
      // fall through to linear cursor alignment
    }
  }

  const spans = [];
  let cur = pieces[0].length;
  for (let i = 0; i < tokens.length; i++) {
    const nextPiece = pieces[i + 1];
    let nextPos;
    if (nextPiece === "") {
      nextPos = i + 1 === tokens.length ? lineInput.length : cur + 1;
    } else {
      nextPos = lineInput.indexOf(nextPiece, cur + 1);
      if (nextPos < 0) nextPos = lineInput.length;
    }
    spans.push({ start: cur, end: nextPos, token: tokens[i] });
    cur = nextPos + nextPiece.length;
  }
  return spans;
}

function classifySpanRuleId(token, rawSpan, contextBefore) {
  if (token === "account") {
    const trimmed = rawSpan.trim();
    if (isValidNpi(trimmed) || /\bnpi\b\s*[:=#]?\s*$/i.test(contextBefore)) return "pii-gate/npi";
    if (isValidDea(trimmed, { allowLowercase: true }) || /\bdea\b\s*[:=#]?\s*$/i.test(contextBefore)) return "pii-gate/dea";
    if (isValidMbi(trimmed, { allowLowercase: true }) || /\b(?:mbi|medicare)\b\s*[:=#]?\s*$/i.test(contextBefore)) return "pii-gate/mbi";
    if (/\b(?:mrn|mr\s*#|medical\s+record|chart)\b\s*[:=#]?\s*$/i.test(contextBefore)) return "pii-gate/mrn";
    if (/\b(?:licen[cs]e|dl\s*#)\b\s*[:=#]?\s*$/i.test(contextBefore)) return "pii-gate/license";
  }
  if (TOKEN_TO_RULE[token]) return TOKEN_TO_RULE[token];
  if (token.startsWith("topic")) return "pii-gate/topic";
  return "pii-gate/account";
}

function makeFinding(ruleId, level, startOffset, endOffset, lineIndex, detail = null) {
  const validRuleId = RULE_INDEX_BY_ID.has(ruleId) ? ruleId : "pii-gate/account";
  const start = lineIndex.toLineCol(startOffset);
  const end = lineIndex.toLineCol(Math.max(startOffset + 1, endOffset));
  const spanLength = Math.max(1, endOffset - startOffset);
  const suffix = detail ? ` (${detail})` : ` (span length ${spanLength})`;
  return {
    ruleId: validRuleId,
    level,
    message: `Detected ${validRuleId}${suffix}. Raw value omitted by redaction gate policy.`,
    startLine: start.line,
    startColumn: start.column,
    endLine: end.line,
    endColumn: end.column,
  };
}

function scanPlainSegment(segmentText, baseOffset, lineIndex, engineOpts, includeReview, outFindings) {
  let cursor = 0;
  const lines = segmentText.split("\n");
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const lineBase = baseOffset + cursor;
    cursor += line.length + 1;
    if (line.trim() === "") continue;

    const r = redactText(line, engineOpts);
    if (r.blocked) {
      outFindings.push(makeFinding("pii-gate/malformed-input", "error", lineBase, lineBase + line.length, lineIndex, "engine blocked segment"));
      continue;
    }
    if (r.text !== line) {
      const spans = alignLineTokens(line, r.text);
      if (spans.length === 0) {
        outFindings.push(makeFinding("pii-gate/topic", "error", lineBase, lineBase + line.length, lineIndex, "redacted line"));
      } else {
        for (const sp of spans) {
          const rawSpan = line.slice(sp.start, sp.end);
          const before = line.slice(Math.max(0, sp.start - 28), sp.start);
          const ruleId = classifySpanRuleId(sp.token, rawSpan, before);
          outFindings.push(makeFinding(ruleId, "error", lineBase + sp.start, lineBase + sp.end, lineIndex));
        }
      }
    }
    if (includeReview && r.review.length > 0) {
      for (const rev of r.review) {
        const approxStart = Math.min(rev.start, Math.max(0, line.length - 1));
        const approxEnd = Math.min(line.length, approxStart + Math.max(1, rev.end - rev.start));
        outFindings.push(makeFinding("pii-gate/review-span", "warning", lineBase + approxStart, lineBase + approxEnd, lineIndex, `check ${rev.check}`));
      }
    }
  }
}

// ── Offset-preserving recursive-descent JSON AST parser ───────────────

function parseJsonWithOffsets(source) {
  let i = 0;
  const len = source.length;

  const skipWs = () => {
    while (i < len) {
      const c = source.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13) i++;
      else break;
    }
  };

  const fail = () => {
    const err = new SyntaxError("invalid JSON");
    err.offset = i;
    throw err;
  };

  const parseString = () => {
    const start = i;
    if (source.charCodeAt(i) !== 34) fail();
    i++;
    let value = "";
    while (i < len) {
      const ch = source[i];
      if (ch === '"') {
        i++;
        return { type: "string", value, start, end: i };
      }
      if (ch === "\\") {
        i++;
        if (i >= len) fail();
        const esc = source[i++];
        if (esc === '"' || esc === "\\" || esc === "/") value += esc;
        else if (esc === "b") value += "\b";
        else if (esc === "f") value += "\f";
        else if (esc === "n") value += "\n";
        else if (esc === "r") value += "\r";
        else if (esc === "t") value += "\t";
        else if (esc === "u") {
          const hex = source.slice(i, i + 4);
          if (!/^[0-9A-Fa-f]{4}$/.test(hex)) fail();
          i += 4;
          value += String.fromCharCode(parseInt(hex, 16));
        } else fail();
      } else {
        if (ch.charCodeAt(0) < 0x20) fail();
        value += ch;
        i++;
      }
    }
    fail();
  };

  const parseValue = (depth) => {
    if (depth > 64) fail();
    skipWs();
    if (i >= len) fail();
    const ch = source[i];
    if (ch === '"') return parseString();
    if (ch === "{") {
      const start = i++;
      skipWs();
      const properties = [];
      if (source[i] === "}") {
        i++;
        return { type: "object", properties, start, end: i };
      }
      while (i < len) {
        skipWs();
        if (source[i] !== '"') fail();
        const keyNode = parseString();
        skipWs();
        if (source[i] !== ":") fail();
        i++;
        const valueNode = parseValue(depth + 1);
        properties.push({ key: keyNode, value: valueNode });
        skipWs();
        if (source[i] === ",") {
          i++;
          continue;
        }
        if (source[i] === "}") {
          i++;
          return { type: "object", properties, start, end: i };
        }
        fail();
      }
      fail();
    }
    if (ch === "[") {
      const start = i++;
      skipWs();
      const elements = [];
      if (source[i] === "]") {
        i++;
        return { type: "array", elements, start, end: i };
      }
      while (i < len) {
        elements.push(parseValue(depth + 1));
        skipWs();
        if (source[i] === ",") {
          i++;
          continue;
        }
        if (source[i] === "]") {
          i++;
          return { type: "array", elements, start, end: i };
        }
        fail();
      }
      fail();
    }
    if (source.startsWith("true", i)) {
      const start = i;
      i += 4;
      return { type: "boolean", value: true, start, end: i };
    }
    if (source.startsWith("false", i)) {
      const start = i;
      i += 5;
      return { type: "boolean", value: false, start, end: i };
    }
    if (source.startsWith("null", i)) {
      const start = i;
      i += 4;
      return { type: "null", value: null, start, end: i };
    }
    const numMatch = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(source.slice(i));
    if (numMatch) {
      const start = i;
      i += numMatch[0].length;
      return { type: "number", value: Number(numMatch[0]), raw: numMatch[0], start, end: i };
    }
    fail();
  };

  const ast = parseValue(0);
  skipWs();
  if (i !== len) fail();
  return ast;
}

const ALLOWED_IDENTIFIER_AST_KEYS = new Set([
  "id", "extension", "use", "type", "system", "value", "period", "assigner", "_value", "_system", "_use",
]);

function propMap(objNode) {
  const m = new Map();
  for (const p of objNode.properties) m.set(p.key.value, p.value);
  return m;
}

function isAlreadyRedactedPlaceholder(val) {
  return typeof val === "string" && /^\[[a-z0-9_-]+\]$/.test(val.trim());
}

function scanFhirIdentifierAst(node, baseOffset, lineIndex, outFindings) {
  if (node.type !== "object" || node.properties.length === 0) {
    outFindings.push(makeFinding("pii-gate/malformed-identifier", "error", baseOffset + node.start, baseOffset + node.end, lineIndex, "malformed Identifier node"));
    return;
  }
  for (const p of node.properties) {
    if (!ALLOWED_IDENTIFIER_AST_KEYS.has(p.key.value)) {
      outFindings.push(makeFinding("pii-gate/malformed-identifier", "error", baseOffset + p.key.start, baseOffset + p.value.end, lineIndex, "unhandled Identifier property"));
      return;
    }
  }
  const map = propMap(node);
  const valNode = map.get("value");
  const sysNode = map.get("system");
  if (valNode && (valNode.type !== "string" || valNode.value.trim() === "")) {
    outFindings.push(makeFinding("pii-gate/malformed-identifier", "error", baseOffset + valNode.start, baseOffset + valNode.end, lineIndex, "non-string Identifier.value"));
    return;
  }
  if (!valNode && !sysNode && !map.has("type") && !map.has("_value")) {
    outFindings.push(makeFinding("pii-gate/malformed-identifier", "error", baseOffset + node.start, baseOffset + node.end, lineIndex, "empty Identifier"));
    return;
  }
  if (valNode && !isAlreadyRedactedPlaceholder(valNode.value)) {
    const sys = sysNode && sysNode.type === "string" ? sysNode.value.toLowerCase() : "";
    const v = valNode.value.trim();
    let ruleId = "pii-gate/fhir-identifier";
    if (sys.endsWith("/us-ssn") || /^\d{3}[-\s.]?\d{2}[-\s.]?\d{4}$/.test(v)) ruleId = "pii-gate/ssn";
    else if (sys.endsWith("/us-mbi") || isValidMbi(v, { allowLowercase: true })) ruleId = "pii-gate/mbi";
    else if (sys.endsWith("/us-npi") || isValidNpi(v)) ruleId = "pii-gate/npi";
    else if (sys.endsWith("2.16.840.1.113883.4.814") || isValidDea(v, { allowLowercase: true })) ruleId = "pii-gate/dea";
    else if (sys.includes("mrn")) ruleId = "pii-gate/mrn";
    outFindings.push(makeFinding(ruleId, "error", baseOffset + valNode.start, baseOffset + valNode.end, lineIndex));
  }
}

const KEY_RULE_LOOKUP = [
  [/^(?:ssn|social_?security(?:_?number)?)$/i, "pii-gate/ssn"],
  [/^(?:mrn|medical_?record(?:_?number)?|chart_?number)$/i, "pii-gate/mrn"],
  [/^(?:mbi|medicare_?beneficiary_?id)$/i, "pii-gate/mbi"],
  [/^npi$/i, "pii-gate/npi"],
  [/^dea(?:_?number)?$/i, "pii-gate/dea"],
  [/^(?:dob|date_?of_?birth|birth_?date|birthdate|deceasedDateTime)$/i, "pii-gate/dob"],
  [/^(?:phone|phone_?number|mobile|cell|telephone)$/i, "pii-gate/phone"],
  [/^fax(?:_?number)?$/i, "pii-gate/fax"],
  [/^e?_?mail(?:_?address)?$/i, "pii-gate/email"],
  [/^(?:patient_?name|practitioner_?name|provider_?name|first_?name|last_?name|given_?name|family_?name|full_?name)$/i, "pii-gate/name"],
  [/^(?:street|street_?address|address_?line\d?|city|district)$/i, "pii-gate/address"],
  [/^(?:subscriber_?id|member_?id|account_?number|claim_?id|policy_?number)$/i, "pii-gate/account"],
  [/^(?:serial_?number|lot_?number|device_?serial)$/i, "pii-gate/device"],
  [/^vin$/i, "pii-gate/vehicle"],
  [/^(?:ip|ip_?address)$/i, "pii-gate/ip"],
];

function walkJsonAst(node, baseOffset, lineIndex, engineOpts, includeReview, outFindings, parentKey = null, inFhirResource = false) {
  if (!node) return;
  if (node.type === "array") {
    for (const el of node.elements) {
      walkJsonAst(el, baseOffset, lineIndex, engineOpts, includeReview, outFindings, parentKey, inFhirResource);
    }
    return;
  }
  if (node.type === "object") {
    const map = propMap(node);
    const rtNode = map.get("resourceType");
    const isFhir = rtNode && rtNode.type === "string" && /^[A-Z][A-Za-z]{2,40}$/.test(rtNode.value);
    const sysNode = map.get("system");
    const codeNode = map.get("code");
    if (sysNode && sysNode.type === "string" && isCanonicalCodingSystem(sysNode.value) && codeNode && !map.has("value")) {
      return;
    }

    for (const { key, value } of node.properties) {
      const k = key.value;
      if (k === "resourceType" || k === "status" || k === "gender" || k === "intent" || k === "use" || k === "currency") continue;

      if (isFhir && (k === "identifier" || k === "masterIdentifier")) {
        if (k === "identifier" && rtNode.value !== "Bundle") {
          if (value.type !== "array") {
            outFindings.push(makeFinding("pii-gate/malformed-identifier", "error", baseOffset + value.start, baseOffset + value.end, lineIndex, "identifier must be an array"));
          } else {
            for (const item of value.elements) scanFhirIdentifierAst(item, baseOffset, lineIndex, outFindings);
          }
        } else {
          scanFhirIdentifierAst(value, baseOffset, lineIndex, outFindings);
        }
        continue;
      }

      if ((isFhir || inFhirResource) && k === "id" && value.type === "string") {
        if (!/^redacted-\d+$/.test(value.value) && (/\d{4}/.test(value.value) || /mrn|ssn|pat-/i.test(value.value))) {
          outFindings.push(makeFinding("pii-gate/fhir-identifier", "error", baseOffset + value.start, baseOffset + value.end, lineIndex, "FHIR resource id"));
        }
        continue;
      }

      if ((isFhir || inFhirResource) && k === "name") {
        if (value.type === "array") {
          for (const hn of value.elements) {
            if (hn.type === "object") {
              const hm = propMap(hn);
              const useN = hm.get("use");
              if (!(useN && useN.type === "string" && useN.value === "anonymous")) {
                outFindings.push(makeFinding("pii-gate/name", "error", baseOffset + hn.start, baseOffset + hn.end, lineIndex, "FHIR HumanName"));
              }
            }
          }
        } else if (value.type === "object") {
          outFindings.push(makeFinding("pii-gate/name", "error", baseOffset + value.start, baseOffset + value.end, lineIndex, "FHIR HumanName"));
        }
        continue;
      }

      if ((isFhir || inFhirResource) && k === "telecom" && value.type === "array") {
        for (const cp of value.elements) {
          if (cp.type === "object") {
            const cm = propMap(cp);
            const valN = cm.get("value");
            const sysN = cm.get("system");
            if (valN && valN.type === "string" && !isAlreadyRedactedPlaceholder(valN.value)) {
              const s = sysN && sysN.type === "string" ? sysN.value : "phone";
              const rId = s === "email" ? "pii-gate/email" : s === "fax" ? "pii-gate/fax" : s === "url" ? "pii-gate/url" : "pii-gate/phone";
              outFindings.push(makeFinding(rId, "error", baseOffset + valN.start, baseOffset + valN.end, lineIndex));
            }
          }
        }
        continue;
      }

      if ((isFhir || inFhirResource) && (k === "address" || k === "locationAddress")) {
        const addrs = value.type === "array" ? value.elements : [value];
        for (const a of addrs) {
          if (a.type === "object") {
            const am = propMap(a);
            if (am.has("line") || am.has("city") || am.has("district")) {
              outFindings.push(makeFinding("pii-gate/address", "error", baseOffset + a.start, baseOffset + a.end, lineIndex, "FHIR Address"));
            } else if (am.has("postalCode")) {
              const pc = am.get("postalCode");
              if (pc.type === "string" && (pc.value.length > 3 || normalizeSafeHarborZip(pc.value) !== pc.value)) {
                outFindings.push(makeFinding("pii-gate/address", "error", baseOffset + pc.start, baseOffset + pc.end, lineIndex, "unnormalized postalCode"));
              }
            }
          }
        }
        continue;
      }

      if ((isFhir || inFhirResource) && k === "photo" && value.type === "array") {
        for (const p of value.elements) {
          if (p.type === "object") {
            const pm = propMap(p);
            if (pm.has("data") || pm.has("url")) {
              outFindings.push(makeFinding("pii-gate/photo", "error", baseOffset + p.start, baseOffset + p.end, lineIndex, "FHIR photo Attachment"));
            }
          }
        }
        continue;
      }

      if ((isFhir || inFhirResource) && k === "reference" && value.type === "string") {
        if (!/^[A-Z][A-Za-z]+\/redacted-\d+$/.test(value.value) && !isAlreadyRedactedPlaceholder(value.value)) {
          outFindings.push(makeFinding("pii-gate/fhir-identifier", "error", baseOffset + value.start, baseOffset + value.end, lineIndex, "FHIR Reference"));
        }
        continue;
      }

      let matchedKeyRule = null;
      for (const [re, rId] of KEY_RULE_LOOKUP) {
        if (re.test(k)) {
          matchedKeyRule = rId;
          break;
        }
      }
      if (matchedKeyRule && (value.type === "string" || value.type === "number")) {
        const strVal = String(value.value);
        if (strVal.trim() !== "" && strVal !== "clean" && !isAlreadyRedactedPlaceholder(strVal)) {
          outFindings.push(makeFinding(matchedKeyRule, "error", baseOffset + value.start, baseOffset + value.end, lineIndex));
        }
        continue;
      }

      if (/^(?:zip|zip_?code|postal_?code)$/i.test(k) && (value.type === "string" || value.type === "number")) {
        const rawZip = String(value.value);
        const norm = normalizeSafeHarborZip(rawZip);
        if (norm === null || norm !== rawZip) {
          outFindings.push(makeFinding("pii-gate/address", "error", baseOffset + value.start, baseOffset + value.end, lineIndex, "Safe Harbor ZIP"));
        }
        continue;
      }

      if (/^(?:age|patient_?age)$/i.test(k) && (value.type === "number" || value.type === "string")) {
        const normAge = normalizeSafeHarborAge(value.value);
        if (normAge === "90+" && String(value.value) !== "90+") {
          outFindings.push(makeFinding("pii-gate/age", "error", baseOffset + value.start, baseOffset + value.end, lineIndex, "age over 89"));
        }
        continue;
      }

      if (k === "system" && value.type === "string" && isCanonicalCodingSystem(value.value)) {
        continue;
      }

      if ((k === "unit" || k === "code") && value.type === "string" && map.has("value") && map.get("value").type === "number") {
        continue;
      }

      walkJsonAst(value, baseOffset, lineIndex, engineOpts, includeReview, outFindings, k, isFhir || inFhirResource);
    }
    return;
  }

  if (node.type === "string") {
    if (isAlreadyRedactedPlaceholder(node.value) || isCanonicalCodingSystem(node.value)) return;
    const textFindings = [];
    const subIndex = buildLineIndex(node.value);
    scanPlainSegment(node.value, 0, subIndex, engineOpts, includeReview, textFindings);
    for (const tf of textFindings) {
      outFindings.push(makeFinding(tf.ruleId, tf.level, baseOffset + node.start, baseOffset + node.end, lineIndex));
    }
  }
}

// ── Offset-preserving CSV parser ──────────────────────────────────────

function parseCsvRowsWithOffsets(source) {
  const rows = [];
  let row = [];
  let i = 0;
  const len = source.length;

  while (i < len) {
    if (source[i] === '"') {
      const start = i++;
      let val = "";
      while (i < len) {
        if (source[i] === '"') {
          if (source[i + 1] === '"') {
            val += '"';
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          val += source[i++];
        }
      }
      const end = i;
      row.push({ value: val, start, end });
      if (source[i] === ",") i++;
      else if (source[i] === "\r" && source[i + 1] === "\n") {
        rows.push(row);
        row = [];
        i += 2;
      } else if (source[i] === "\n" || source[i] === "\r") {
        rows.push(row);
        row = [];
        i++;
      }
    } else {
      const start = i;
      while (i < len && source[i] !== "," && source[i] !== "\n" && source[i] !== "\r") i++;
      const end = i;
      row.push({ value: source.slice(start, end), start, end });
      if (source[i] === ",") i++;
      else if (source[i] === "\r" && source[i + 1] === "\n") {
        rows.push(row);
        row = [];
        i += 2;
      } else if (source[i] === "\n" || source[i] === "\r") {
        rows.push(row);
        row = [];
        i++;
      }
    }
  }
  if (row.length > 0 && !(row.length === 1 && row[0].value === "")) rows.push(row);
  return rows;
}

/**
 * Scan one fixture's UTF-8 text content and return exact 1-based findings.
 * Never includes raw matched PHI/PII values in any returned object.
 */
export function scanContentToFindings(content, {
  filePath = "input.txt",
  formatHint = undefined,
  profile = "identifiers",
  peopleMap = { people: [], safe: [] },
  referenceDate = undefined,
  includeReview = false,
} = {}) {
  const lineIndex = buildLineIndex(typeof content === "string" ? content : "");
  if (typeof content !== "string") {
    return [makeFinding("pii-gate/malformed-input", "error", 0, 1, lineIndex, "non-string content")];
  }

  let resolved;
  try {
    resolved = resolveProfile({ profile });
  } catch {
    return [makeFinding("pii-gate/malformed-input", "error", 0, 1, lineIndex, "invalid profile")];
  }

  const engineOpts = {
    profile: resolved.name,
    peopleMap,
    referenceDate,
    extraPatternRules: checksumPatternRules(),
  };

  const ext = (formatHint || path.extname(filePath) || ".txt").toLowerCase();
  const findings = [];

  if (ext === ".json") {
    if (content.trim() === "") return [];
    try {
      const ast = parseJsonWithOffsets(content);
      walkJsonAst(ast, 0, lineIndex, engineOpts, includeReview, findings);
    } catch (err) {
      const off = typeof err.offset === "number" ? err.offset : 0;
      findings.push(makeFinding("pii-gate/malformed-input", "error", off, off + 1, lineIndex, "malformed JSON"));
    }
    return findings;
  }

  if (ext === ".ndjson") {
    let offset = 0;
    const lines = content.split("\n");
    for (const line of lines) {
      const lineStart = offset;
      offset += line.length + 1;
      if (line.trim() === "") continue;
      try {
        const ast = parseJsonWithOffsets(line);
        walkJsonAst(ast, lineStart, lineIndex, engineOpts, includeReview, findings);
      } catch {
        findings.push(makeFinding("pii-gate/malformed-input", "error", lineStart, lineStart + Math.max(1, line.length), lineIndex, "malformed NDJSON line"));
      }
    }
    return findings;
  }

  if (ext === ".csv") {
    const rows = parseCsvRowsWithOffsets(content);
    if (rows.length === 0) return [];
    const headers = rows[0].map((c) => c.value.trim());
    const colRules = headers.map((h) => {
      for (const [re, rId] of KEY_RULE_LOOKUP) if (re.test(h)) return rId;
      return null;
    });
    for (let rIdx = 1; rIdx < rows.length; rIdx++) {
      const row = rows[rIdx];
      for (let cIdx = 0; cIdx < row.length; cIdx++) {
        const cell = row[cIdx];
        const val = cell.value.trim();
        if (val === "" || val.toLowerCase() === "clean" || isAlreadyRedactedPlaceholder(val)) continue;
        const headerRule = colRules[cIdx];
        if (headerRule) {
          findings.push(makeFinding(headerRule, "error", cell.start, cell.end, lineIndex));
        } else {
          const cellSub = [];
          const subIdx = buildLineIndex(cell.value);
          scanPlainSegment(cell.value, 0, subIdx, engineOpts, includeReview, cellSub);
          for (const f of cellSub) {
            findings.push(makeFinding(f.ruleId, f.level, cell.start, cell.end, lineIndex));
          }
        }
      }
    }
    return findings;
  }

  // .md and .txt
  if (resolved.exemptCode) {
    const segments = splitCodeSegments(content);
    let segOffset = 0;
    for (const seg of segments) {
      if (!seg.code) {
        scanPlainSegment(seg.text, segOffset, lineIndex, engineOpts, includeReview, findings);
      }
      segOffset += seg.text.length;
    }
  } else {
    scanPlainSegment(content, 0, lineIndex, engineOpts, includeReview, findings);
  }

  return findings;
}

function normalizeArtifactUri(filePath, baseDir) {
  const rel = baseDir ? path.relative(baseDir, filePath) : filePath;
  const posix = rel.split(path.sep).join("/").replace(/^\.\//, "");
  if (posix.startsWith("..") || path.isAbsolute(posix)) {
    return path.basename(filePath);
  }
  return posix;
}

function locationFingerprint(uri, f) {
  return crypto
    .createHash("sha256")
    .update(`${uri}:${f.ruleId}:${f.startLine}:${f.startColumn}:${f.endLine}:${f.endColumn}`)
    .digest("hex")
    .slice(0, 32);
}

/**
 * Build a valid OASIS SARIF 2.1.0 log object from a list of { uri, ...finding } records.
 */
export function buildSarifLog(fileFindings, { toolVersion = `2.0.0-engine.${REDACTION_VERSION}` } = {}) {
  const results = fileFindings.map((item) => {
    const ruleId = RULE_INDEX_BY_ID.has(item.ruleId) ? item.ruleId : "pii-gate/account";
    const ruleIndex = RULE_INDEX_BY_ID.get(ruleId);
    const uri = item.uri || "input";
    return {
      ruleId,
      ruleIndex,
      level: item.level || "error",
      message: {
        text: item.message || `Detected ${ruleId}. Raw value omitted by redaction gate policy.`,
      },
      locations: [
        {
          physicalLocation: {
            artifactLocation: {
              uri,
              uriBaseId: "%SRCROOT%",
            },
            region: {
              startLine: item.startLine,
              startColumn: item.startColumn,
              endLine: item.endLine,
              endColumn: item.endColumn,
            },
          },
        },
      ],
      partialFingerprints: {
        primaryLocationLineHash: locationFingerprint(uri, item),
      },
    };
  });

  return {
    $schema: SARIF_SCHEMA,
    version: SARIF_VERSION,
    runs: [
      {
        tool: {
          driver: {
            name: "pii-redaction-gate",
            version: toolVersion,
            informationUri: "https://github.com/kvmadden/pii-redaction-gate",
            rules: SARIF_RULES,
          },
        },
        results,
      },
    ],
  };
}

function collectTargetFiles(paths) {
  const allowedExt = new Set(SCANNABLE_EXTENSIONS);
  const skipDirs = new Set([".git", "node_modules"]);
  const files = [];

  const visit = (targetPath, explicit) => {
    const st = fs.statSync(targetPath);
    if (st.isDirectory()) {
      const entries = fs.readdirSync(targetPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.isDirectory() && skipDirs.has(entry.name)) continue;
        visit(path.join(targetPath, entry.name), false);
      }
      return;
    }
    if (st.isFile()) {
      const ext = path.extname(targetPath).toLowerCase();
      if (explicit || allowedExt.has(ext)) files.push(targetPath);
    }
  };

  for (const p of paths) visit(path.resolve(p), true);
  return files;
}

/**
 * Scan one or more files or directories for PHI/PII across .json, .ndjson,
 * .txt, .md, and .csv fixtures and build an OASIS SARIF 2.1.0 report.
 */
export function scanPathsToSarif(targetPaths, {
  baseDir = process.cwd(),
  profile = "identifiers",
  peopleMap = { people: [], safe: [] },
  referenceDate = undefined,
  includeReview = false,
  toolVersion = undefined,
} = {}) {
  const resolvedBase = path.resolve(baseDir);
  const files = collectTargetFiles(targetPaths);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const allFindings = [];

  for (const file of files) {
    const uri = normalizeArtifactUri(file, resolvedBase);
    let content;
    try {
      content = decoder.decode(fs.readFileSync(file));
    } catch {
      allFindings.push({
        uri,
        ruleId: "pii-gate/malformed-input",
        level: "error",
        message: "Detected pii-gate/malformed-input (invalid UTF-8 or unreadable file). Raw bytes omitted.",
        startLine: 1,
        startColumn: 1,
        endLine: 1,
        endColumn: 2,
      });
      continue;
    }
    const items = scanContentToFindings(content, {
      filePath: file,
      profile,
      peopleMap,
      referenceDate,
      includeReview,
    });
    for (const f of items) {
      allFindings.push({ uri, ...f });
    }
  }

  const errorCount = allFindings.filter((f) => f.level === "error").length;
  const warningCount = allFindings.filter((f) => f.level === "warning").length;
  return {
    sarif: buildSarifLog(allFindings, { toolVersion }),
    findings: allFindings,
    findingsCount: allFindings.length,
    errorCount,
    warningCount,
    scannedFiles: files.length,
  };
}

export default {
  SARIF_VERSION,
  SARIF_SCHEMA,
  SARIF_RULES,
  SCANNABLE_EXTENSIONS,
  scanContentToFindings,
  buildSarifLog,
  scanPathsToSarif,
};
