// fhirRedactor.js: structure-preserving HL7 FHIR R4 and arbitrary JSON
// redaction under HIPAA Safe Harbor (45 CFR 164.514(b)(2)).
//
// Pure ES module with zero Node built-in imports so browser, Deno, edge, and
// server callers share one implementation. Returns capability-sealed, frozen
// results built via composeStructuredGate() that work directly with
// assertSendable().

import {
  redactText,
  composeStructuredGate,
  blockedStructuredGate,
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
import { validDate } from "./shapes.js";

/** Canonical clinical coding and HL7 FHIR terminology system URIs preserved intact. */
export const CANONICAL_FHIR_CODING_SYSTEMS = Object.freeze([
  "http://loinc.org",
  "https://loinc.org",
  "http://snomed.info/sct",
  "https://snomed.info/sct",
  "http://www.nlm.nih.gov/research/umls/rxnorm",
  "https://www.nlm.nih.gov/research/umls/rxnorm",
  "http://hl7.org/fhir/sid/icd-10-cm",
  "https://hl7.org/fhir/sid/icd-10-cm",
  "http://hl7.org/fhir/sid/icd-10",
  "http://hl7.org/fhir/sid/icd-9-cm",
  "http://hl7.org/fhir/sid/ndc",
  "http://hl7.org/fhir/sid/cvx",
  "http://unitsofmeasure.org",
  "https://unitsofmeasure.org",
  "http://www.ama-assn.org/go/cpt",
  "https://www.ama-assn.org/go/cpt",
  "http://hl7.org/fhir/sid/us-ssn",
  "http://hl7.org/fhir/sid/us-mbi",
  "http://hl7.org/fhir/sid/us-npi",
  "urn:ietf:bcp:47",
  "urn:ietf:bcp:13",
  "urn:iso:std:iso:3166",
  "urn:iso:std:iso:4217",
  "urn:oid:2.16.840.1.113883.6.96",
  "urn:oid:2.16.840.1.113883.6.1",
  "urn:oid:2.16.840.1.113883.6.88",
  "urn:oid:2.16.840.1.113883.6.90",
  "urn:oid:2.16.840.1.113883.4.6",
  "urn:oid:2.16.840.1.113883.4.814",
]);

const CANONICAL_EXACT_SET = new Set(CANONICAL_FHIR_CODING_SYSTEMS);
const CANONICAL_PREFIX_RE = /^https?:\/\/(?:hl7\.org\/fhir\/(?:sid\/(?:icd-10-cm|icd-10|icd-9-cm|ndc|cvx|us-ssn|us-mbi|us-npi)|StructureDefinition\/[A-Za-z0-9._-]+|[A-Za-z0-9/._-]+)|terminology\.hl7\.org\/(?:CodeSystem|ValueSet)\/[A-Za-z0-9._-]+)$/;

/** All 18 HIPAA Safe Harbor identifier categories (45 CFR 164.514(b)(2)(i)(A)-(R)). */
export const FHIR_SAFE_HARBOR_CATEGORIES = Object.freeze([
  "names",
  "geographic-subdivisions-smaller-than-state",
  "dates-and-ages-over-89",
  "telephone-numbers",
  "fax-numbers",
  "email-addresses",
  "social-security-numbers",
  "medical-record-numbers",
  "health-plan-beneficiary-numbers",
  "account-numbers",
  "certificate-and-license-numbers",
  "vehicle-identifiers-and-plates",
  "device-identifiers-and-serials",
  "web-urls",
  "ip-addresses",
  "biometric-identifiers",
  "full-face-photographs",
  "other-unique-identifying-codes",
]);

const SUPPORTED_RESOURCE_TYPES = new Set([
  "Bundle", "Patient", "Practitioner", "PractitionerRole", "RelatedPerson", "Person",
  "Organization", "Location", "Coverage", "Claim", "ClaimResponse", "ExplanationOfBenefit",
  "Observation", "DiagnosticReport", "DocumentReference", "Medication", "MedicationRequest",
  "MedicationStatement", "MedicationAdministration", "MedicationDispense", "Condition",
  "Procedure", "Encounter", "AllergyIntolerance", "Immunization", "CarePlan", "CareTeam",
  "Goal", "ServiceRequest", "Specimen", "Device", "Media", "Binary", "Composition",
  "Provenance", "AuditEvent", "Consent", "Account", "Appointment", "QuestionnaireResponse",
]);

const FHIR_ENUM_VALUES = new Set([
  "final", "preliminary", "amended", "corrected", "cancelled", "entered-in-error", "unknown",
  "registered", "partial", "active", "inactive", "resolved", "remission", "recurrence", "relapse",
  "unconfirmed", "provisional", "differential", "confirmed", "refuted", "completed", "in-progress",
  "on-hold", "stopped", "draft", "current", "superseded", "male", "female", "other",
  "collection", "document", "message", "transaction", "transaction-response", "batch",
  "batch-response", "history", "searchset", "generated", "extensions", "additional", "empty",
  "anonymous", "masked", "usual", "official", "temp", "nickname", "old", "maiden", "secondary",
  "phone", "fax", "email", "pager", "url", "sms", "home", "work", "mobile", "billing",
  "postal", "physical", "both", "order", "plan", "proposal", "original-order", "reflex-order",
  "filler-order", "instance-order", "option", "claim", "preauthorization", "predetermination",
  "institutional", "oral", "pharmacy", "professional", "vision", "self", "related", "spouse",
  "child", "other-relationship", "USD", "EUR", "CAD", "GBP", "AUD", "CHF", "JPY",
  "s", "min", "h", "d", "wk", "mo", "a",
]);

const ALLOWED_IDENTIFIER_KEYS = new Set([
  "id", "extension", "use", "type", "system", "value", "period", "assigner", "_value", "_system", "_use",
]);

const REFERENCE_FIELD_NAMES = new Set([
  "subject", "patient", "beneficiary", "subscriber", "policyHolder", "requester", "recorder",
  "asserter", "enterer", "insurer", "provider", "referral", "facility", "custodian",
  "authenticator", "individual", "organization", "practitioner", "encounter", "device",
  "specimen", "assigner", "actor", "who", "onBehalfOf", "location",
]);

const REFERENCE_ARRAY_FIELD_NAMES = new Set([
  "performer", "author", "payor", "generalPractitioner", "managingOrganization",
  "partOf", "basedOn", "focus", "result", "recipient", "informationSource",
]);

const EVENT_DATE_FIELD_NAMES = new Set([
  "effectiveDateTime", "authoredOn", "recordedDate", "onsetDateTime", "abatementDateTime",
  "occurrenceDateTime", "created", "date", "servicedDate", "sent", "received", "recorded",
]);

const INSTANT_FIELD_NAMES = new Set(["issued", "timestamp", "lastUpdated"]);

const MAX_DEPTH = 32;
const MAX_NODES = 200_000;
const INDEX_KEY = /^(?:0|[1-9]\d*)$/;
const FHIR_DATE_RE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;
const FHIR_DATETIME_RE = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d|60)(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?)?)?)?$/;
const SSN_RE = /^\d{3}[-\s.]?\d{2}[-\s.]?\d{4}$/;

/** True when uri is a canonical HL7 FHIR or clinical terminology system URI. */
export function isCanonicalCodingSystem(uri) {
  return typeof uri === "string" && (CANONICAL_EXACT_SET.has(uri) || CANONICAL_PREFIX_RE.test(uri));
}

function isPlainObject(v) {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function isPlainArray(v) {
  if (!Array.isArray(v) || Object.getPrototypeOf(v) !== Array.prototype || v.length > 100_000) return false;
  for (const k of Reflect.ownKeys(v)) {
    if (k !== "length" && (typeof k !== "string" || !INDEX_KEY.test(k))) return false;
  }
  return true;
}

function defineOwn(obj, key, value) {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
}

class RedactStructureError extends Error {
  constructor(field, reason) {
    super(reason);
    this.name = "RedactStructureError";
    this.field = field;
  }
}

const sealedTextLeaf = (part) => ({ __structuredLeaf: "sealed-text", part });
const xhtmlDivLeaf = (part) => ({ __structuredLeaf: "xhtml-div", part });
const redactedTokenLeaf = (token, hitType) => ({ __structuredLeaf: "redacted-token", token, hitType });
const clinicalNumberLeaf = (value) => ({ __structuredLeaf: "clinical-number", value });
const safeHarborLeaf = (subkind, value, extra = {}) => ({ __structuredLeaf: "safe-harbor-value", subkind, value, ...extra });
const canonicalUriLeaf = (uri) => ({ __structuredLeaf: "canonical-uri", uri });
const clinicalCodeLeaf = (subkind, code, extra = {}) => ({ __structuredLeaf: "clinical-code", subkind, code, ...extra });

function maskedExtensionNode() {
  return {
    extension: [
      {
        url: canonicalUriLeaf("http://hl7.org/fhir/StructureDefinition/data-absent-reason"),
        valueCode: clinicalCodeLeaf("fhir-enum", "masked"),
      },
    ],
  };
}

function parseValidFhirDate(value, allowTime) {
  if (typeof value !== "string") return null;
  const m = (allowTime ? FHIR_DATETIME_RE : FHIR_DATE_RE).exec(value);
  if (!m) return null;
  const year = Number(m[1]);
  if (year < 1800 || year > 2200) return null;
  if (m[2] !== undefined) {
    const month = Number(m[2]);
    const day = m[3] !== undefined ? Number(m[3]) : 1;
    if (!validDate(month, day, year)) return null;
  }
  return { year, yearStr: m[1] };
}

function stripXhtmlTags(div) {
  return div
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeUtf8Base64(b64) {
  if (typeof b64 !== "string" || b64.trim() === "") return null;
  const clean = b64.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 === 1) return null;
  try {
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function classifyIdentifierToken(node, contextKind) {
  const sys = typeof node.system === "string" ? node.system.toLowerCase() : "";
  const val = typeof node.value === "string" ? node.value.trim() : "";
  const typeCodes = [];
  if (isPlainObject(node.type) && Array.isArray(node.type.coding)) {
    for (const c of node.type.coding) {
      if (isPlainObject(c) && typeof c.code === "string") typeCodes.push(c.code.toUpperCase());
    }
  }
  if (sys.endsWith("/us-ssn") || sys.endsWith("2.16.840.1.113883.4.1") || typeCodes.includes("SS") || typeCodes.includes("SB") || SSN_RE.test(val)) {
    return { token: "[ssn]", hitType: "ssn" };
  }
  if (sys.endsWith("/us-mbi") || typeCodes.includes("MB") || typeCodes.includes("MC") || isValidMbi(val, { allowLowercase: true })) {
    return { token: "[mbi]", hitType: "mbi" };
  }
  if (sys.endsWith("/us-npi") || sys.endsWith("2.16.840.1.113883.4.6") || typeCodes.includes("NPI") || typeCodes.includes("PRN") || isValidNpi(val)) {
    return { token: "[npi]", hitType: "npi" };
  }
  if (sys.endsWith("2.16.840.1.113883.4.814") || typeCodes.includes("DEA") || isValidDea(val, { allowLowercase: true })) {
    return { token: "[dea]", hitType: "dea" };
  }
  if (typeCodes.includes("MR") || sys.includes("/mrn") || sys.includes("mrn")) {
    return { token: "[mrn]", hitType: "mrn" };
  }
  if (contextKind === "qualification" || typeCodes.includes("DL") || typeCodes.includes("SL") || typeCodes.includes("MD") || sys.includes("license")) {
    return { token: "[license]", hitType: "license" };
  }
  return { token: "[account]", hitType: "account" };
}

function createTraversalContext(opts) {
  const profile = resolveProfile(opts);
  if (!profile || typeof profile !== "object" || !Array.isArray(profile.tiers)) {
    throw new RedactStructureError("profile", "invalid profile");
  }
  let refYear = null;
  if (opts.referenceDate !== undefined && opts.referenceDate !== null) {
    const d = opts.referenceDate instanceof Date ? opts.referenceDate : new Date(String(opts.referenceDate));
    if (!Number.isFinite(d.getTime())) throw new RedactStructureError("referenceDate", "invalid referenceDate");
    refYear = d.getUTCFullYear();
  }
  const extraRules = [
    ...checksumPatternRules(),
    ...(Array.isArray(opts.extraPatternRules) ? opts.extraPatternRules : []),
  ];
  const engineOpts = {
    ...opts,
    profile: profile.name,
    extraPatternRules: extraRules,
  };
  delete engineOpts.preserveSafeHarborYear;

  const changes = [];
  const refMap = new Map();
  const ancestors = new Set();
  let nextRefIndex = 1;
  let nodes = 0;

  const recordChange = (field, before, after) => {
    if (String(before) !== String(after)) {
      changes.push({ field, before: String(before), after: String(after) });
    }
  };

  const pseudonymId = (resourceType, rawId, field) => {
    if (!SUPPORTED_RESOURCE_TYPES.has(resourceType) || typeof rawId !== "string" || rawId.trim() === "") {
      throw new RedactStructureError(field, "invalid resource id");
    }
    const key = `${resourceType}/${rawId.trim()}`;
    let pseudo = refMap.get(key);
    if (!pseudo) {
      pseudo = `redacted-${nextRefIndex++}`;
      refMap.set(key, pseudo);
    }
    recordChange(field, rawId, pseudo);
    return pseudo;
  };

  const redactString = (str, field) => {
    if (typeof str !== "string") throw new RedactStructureError(field, "expected string");
    const r = redactText(str, engineOpts);
    if (r.blocked) throw new RedactStructureError(field, "engine blocked string");
    if (r.text !== str) recordChange(field, str, r.text);
    return sealedTextLeaf(r);
  };

  const redactPeriod = (period, field) => {
    if (!isPlainObject(period)) throw new RedactStructureError(field, "malformed Period");
    const out = {};
    for (const k of Object.keys(period)) {
      if (k === "start" || k === "end") {
        const parsed = parseValidFhirDate(period[k], true);
        if (!parsed) throw new RedactStructureError(`${field}.${k}`, "invalid Period date");
        recordChange(`${field}.${k}`, period[k], parsed.yearStr);
        defineOwn(out, k, safeHarborLeaf("event-year", parsed.yearStr, { scrubbed: period[k] !== parsed.yearStr }));
      } else if (k === "extension") {
        defineOwn(out, k, redactExtensionArray(period[k], `${field}.extension`));
      } else {
        throw new RedactStructureError(`${field}.${k}`, "unhandled Period key");
      }
    }
    return out;
  };

  const redactCoding = (coding, field, depth) => {
    if (!isPlainObject(coding)) throw new RedactStructureError(field, "malformed Coding");
    const out = {};
    const sys = typeof coding.system === "string" ? coding.system : null;
    const isCanon = sys !== null && isCanonicalCodingSystem(sys);
    for (const k of Object.keys(coding)) {
      const v = coding[k];
      if (k === "system") {
        if (typeof v !== "string") throw new RedactStructureError(`${field}.system`, "invalid system");
        if (isCanon) defineOwn(out, k, canonicalUriLeaf(v));
        else {
          recordChange(`${field}.system`, v, "[url]");
          defineOwn(out, k, redactedTokenLeaf("[url]", "url"));
        }
      } else if (k === "code") {
        if (typeof v !== "string") throw new RedactStructureError(`${field}.code`, "invalid code");
        if (isCanon && /^[A-Za-z0-9._:/%+*[\]()-]{1,40}$/.test(v) && !SSN_RE.test(v)) {
          defineOwn(out, k, clinicalCodeLeaf("coding-code", v, { system: sys }));
        } else if (FHIR_ENUM_VALUES.has(v)) {
          defineOwn(out, k, clinicalCodeLeaf("fhir-enum", v));
        } else {
          defineOwn(out, k, redactString(v, `${field}.code`));
        }
      } else if (k === "display") {
        if (typeof v !== "string") throw new RedactStructureError(`${field}.display`, "invalid display");
        if (isCanon && v.length <= 240) {
          const lightCheck = redactText(v, { profile: "light" });
          if (lightCheck.status === "clean" && lightCheck.text === v) {
            defineOwn(out, k, clinicalCodeLeaf("coding-display", v, { system: sys, display: v }));
            continue;
          }
        }
        defineOwn(out, k, redactString(v, `${field}.display`));
      } else if (k === "userSelected") {
        if (typeof v !== "boolean") throw new RedactStructureError(`${field}.userSelected`, "invalid boolean");
        defineOwn(out, k, v);
      } else if (k === "version") {
        if (typeof v !== "string") throw new RedactStructureError(`${field}.version`, "invalid version");
        defineOwn(out, k, redactString(v, `${field}.version`));
      } else if (k === "extension") {
        defineOwn(out, k, redactExtensionArray(v, `${field}.extension`, depth + 1));
      } else {
        defineOwn(out, k, redactFhirGenericValue(v, `${field}.${k}`, depth + 1, k));
      }
    }
    return out;
  };

  const redactCodeableConcept = (cc, field, depth) => {
    if (!isPlainObject(cc)) throw new RedactStructureError(field, "malformed CodeableConcept");
    const out = {};
    for (const k of Object.keys(cc)) {
      const v = cc[k];
      if (k === "coding") {
        if (!isPlainArray(v)) throw new RedactStructureError(`${field}.coding`, "malformed coding array");
        defineOwn(out, k, v.map((item, i) => redactCoding(item, `${field}.coding[${i}]`, depth + 1)));
      } else if (k === "text") {
        defineOwn(out, k, redactString(v, `${field}.text`));
      } else if (k === "extension") {
        defineOwn(out, k, redactExtensionArray(v, `${field}.extension`, depth + 1));
      } else {
        defineOwn(out, k, redactFhirGenericValue(v, `${field}.${k}`, depth + 1, k));
      }
    }
    return out;
  };

  const redactIdentifierNode = (node, field, depth, contextKind = "default") => {
    if (!isPlainObject(node)) throw new RedactStructureError(field, "Identifier must be a plain object");
    const keys = Object.keys(node);
    if (keys.length === 0) throw new RedactStructureError(field, "empty Identifier node");
    for (const k of keys) {
      if (!ALLOWED_IDENTIFIER_KEYS.has(k)) {
        throw new RedactStructureError(`${field}.${k}`, "unhandled property on Identifier node");
      }
    }
    const hasClassifiedContent =
      node.value !== undefined ||
      node.system !== undefined ||
      node.type !== undefined ||
      node.extension !== undefined ||
      node._value !== undefined;
    if (!hasClassifiedContent) throw new RedactStructureError(field, "Identifier lacks classifiable fields");
    if (node.value !== undefined && (typeof node.value !== "string" || node.value.trim() === "")) {
      throw new RedactStructureError(`${field}.value`, "Identifier.value must be a non-empty string");
    }
    if (node.system !== undefined && typeof node.system !== "string") {
      throw new RedactStructureError(`${field}.system`, "Identifier.system must be a string");
    }

    const { token, hitType } = classifyIdentifierToken(node, contextKind);
    const out = {};
    if (node.use !== undefined) {
      if (typeof node.use !== "string" || !FHIR_ENUM_VALUES.has(node.use)) {
        throw new RedactStructureError(`${field}.use`, "invalid Identifier.use");
      }
      defineOwn(out, "use", clinicalCodeLeaf("fhir-enum", node.use));
    }
    if (node.type !== undefined) {
      defineOwn(out, "type", redactCodeableConcept(node.type, `${field}.type`, depth + 1));
    }
    if (node.system !== undefined) {
      if (isCanonicalCodingSystem(node.system)) {
        defineOwn(out, "system", canonicalUriLeaf(node.system));
      } else {
        recordChange(`${field}.system`, node.system, "[url]");
        defineOwn(out, "system", redactedTokenLeaf("[url]", "url"));
      }
    }
    if (node.value !== undefined) {
      recordChange(`${field}.value`, node.value, token);
      defineOwn(out, "value", redactedTokenLeaf(token, hitType));
    } else {
      defineOwn(out, "value", redactedTokenLeaf(token, hitType));
    }
    if (node.period !== undefined) {
      defineOwn(out, "period", redactPeriod(node.period, `${field}.period`));
    }
    if (node.assigner !== undefined) {
      defineOwn(out, "assigner", redactReference(node.assigner, `${field}.assigner`, depth + 1));
    }
    if (node.extension !== undefined) {
      defineOwn(out, "extension", redactExtensionArray(node.extension, `${field}.extension`, depth + 1));
    }
    return out;
  };

  const redactIdentifierArray = (arr, field, depth, contextKind = "default") => {
    if (!isPlainArray(arr)) throw new RedactStructureError(field, "identifier must be an array");
    return arr.map((item, i) => redactIdentifierNode(item, `${field}[${i}]`, depth + 1, contextKind));
  };

  const redactHumanNameNode = (node, field) => {
    if (!isPlainObject(node)) throw new RedactStructureError(field, "HumanName must be an object");
    recordChange(field, "[HumanName]", "[name]");
    return {
      use: clinicalCodeLeaf("fhir-enum", "anonymous"),
      text: redactedTokenLeaf("[name]", "name"),
    };
  };

  const redactContactPointNode = (node, field) => {
    if (!isPlainObject(node)) throw new RedactStructureError(field, "ContactPoint must be an object");
    const sys = typeof node.system === "string" && FHIR_ENUM_VALUES.has(node.system) ? node.system : null;
    let token = "[phone]";
    let hitType = "phone";
    if (sys === "email") {
      token = "[email]";
      hitType = "email";
    } else if (sys === "fax") {
      token = "[fax]";
      hitType = "fax";
    } else if (sys === "url") {
      token = "[url]";
      hitType = "url";
    }
    if (node.value !== undefined && typeof node.value !== "string") {
      throw new RedactStructureError(`${field}.value`, "ContactPoint.value must be a string");
    }
    recordChange(`${field}.value`, node.value ?? "", token);
    const out = {};
    if (sys) defineOwn(out, "system", clinicalCodeLeaf("fhir-enum", sys));
    if (typeof node.use === "string" && FHIR_ENUM_VALUES.has(node.use)) {
      defineOwn(out, "use", clinicalCodeLeaf("fhir-enum", node.use));
    }
    defineOwn(out, "value", redactedTokenLeaf(token, hitType));
    return out;
  };

  const redactAddressNode = (node, field) => {
    if (!isPlainObject(node)) throw new RedactStructureError(field, "Address must be an object");
    const out = {};
    if (typeof node.use === "string" && FHIR_ENUM_VALUES.has(node.use)) {
      defineOwn(out, "use", clinicalCodeLeaf("fhir-enum", node.use));
    }
    if (typeof node.type === "string" && FHIR_ENUM_VALUES.has(node.type)) {
      defineOwn(out, "type", clinicalCodeLeaf("fhir-enum", node.type));
    }
    if (node.state !== undefined) {
      if (typeof node.state !== "string") throw new RedactStructureError(`${field}.state`, "invalid state");
      if (/^[A-Z]{2}$/.test(node.state.trim())) {
        defineOwn(out, "state", redactString(node.state.trim(), `${field}.state`));
      }
    }
    if (node.postalCode !== undefined) {
      if (typeof node.postalCode !== "string") throw new RedactStructureError(`${field}.postalCode`, "invalid postalCode");
      const zip3 = normalizeSafeHarborZip(node.postalCode);
      if (zip3 !== null) {
        recordChange(`${field}.postalCode`, node.postalCode, zip3);
        defineOwn(out, "postalCode", safeHarborLeaf("zip3", zip3));
      } else {
        recordChange(`${field}.postalCode`, node.postalCode, "[address]");
      }
    }
    if (node.country !== undefined) {
      if (typeof node.country !== "string") throw new RedactStructureError(`${field}.country`, "invalid country");
      if (/^[A-Z]{2,3}$/.test(node.country.trim())) {
        defineOwn(out, "country", redactString(node.country.trim(), `${field}.country`));
      }
    }
    recordChange(field, "[Address]", "[address]");
    defineOwn(out, "text", redactedTokenLeaf("[address]", "address"));
    return out;
  };

  const redactAttachmentNode = (node, field, { isPhoto = false } = {}) => {
    if (!isPlainObject(node)) throw new RedactStructureError(field, "Attachment must be an object");
    const out = {};
    const contentType = typeof node.contentType === "string" ? node.contentType.trim() : null;
    if (contentType && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(contentType)) {
      defineOwn(out, "contentType", redactString(contentType, `${field}.contentType`));
    }
    if (isPhoto) {
      recordChange(field, "[PhotoAttachment]", "[photo-redacted]");
      defineOwn(out, "title", redactedTokenLeaf("[photo-redacted]", "photo"));
      return out;
    }
    if (node.url !== undefined) recordChange(`${field}.url`, node.url, "[url]");
    if (node.hash !== undefined) recordChange(`${field}.hash`, node.hash, "[redacted]");
    if (node.data !== undefined) {
      if (typeof node.data !== "string") throw new RedactStructureError(`${field}.data`, "Attachment.data must be base64 string");
      if (contentType && contentType.toLowerCase().startsWith("text/")) {
        const decoded = decodeUtf8Base64(node.data);
        if (decoded === null) throw new RedactStructureError(`${field}.data`, "invalid UTF-8 base64 text attachment");
        const redactedPart = redactText(decoded, engineOpts);
        if (redactedPart.blocked) throw new RedactStructureError(`${field}.data`, "blocked attachment text");
        recordChange(`${field}.data`, "[base64-text]", "[base64-redacted-text]");
        defineOwn(out, "data", safeHarborLeaf("base64-sealed-text", null, { part: redactedPart }));
      } else {
        recordChange(`${field}.data`, "[binary-attachment]", "[redacted]");
      }
    }
    if (node.title !== undefined) {
      defineOwn(out, "title", redactString(node.title, `${field}.title`));
    } else {
      defineOwn(out, "title", redactedTokenLeaf("[redacted]", "account"));
    }
    return out;
  };

  const redactNarrative = (narrative, field) => {
    if (!isPlainObject(narrative)) throw new RedactStructureError(field, "Narrative must be an object");
    const out = {};
    const st = typeof narrative.status === "string" && FHIR_ENUM_VALUES.has(narrative.status) ? narrative.status : "generated";
    defineOwn(out, "status", clinicalCodeLeaf("fhir-enum", st));
    if (narrative.div !== undefined) {
      if (typeof narrative.div !== "string") throw new RedactStructureError(`${field}.div`, "Narrative.div must be string");
      const plain = stripXhtmlTags(narrative.div);
      const part = redactText(plain, engineOpts);
      if (part.blocked) throw new RedactStructureError(`${field}.div`, "Narrative.div blocked");
      recordChange(`${field}.div`, narrative.div, part.text);
      defineOwn(out, "div", xhtmlDivLeaf(part));
    }
    return out;
  };

  const redactReference = (ref, field, depth) => {
    if (!isPlainObject(ref)) throw new RedactStructureError(field, "Reference must be an object");
    const out = {};
    if (ref.reference !== undefined) {
      if (typeof ref.reference !== "string") throw new RedactStructureError(`${field}.reference`, "Reference.reference must be string");
      const relMatch = /^([A-Z][A-Za-z]{1,40})\/([^\s/]+)$/.exec(ref.reference.trim());
      if (relMatch && SUPPORTED_RESOURCE_TYPES.has(relMatch[1])) {
        const pseudo = pseudonymId(relMatch[1], relMatch[2], `${field}.reference`);
        defineOwn(out, "reference", safeHarborLeaf("pseudonym-ref", `${relMatch[1]}/${pseudo}`));
      } else {
        recordChange(`${field}.reference`, ref.reference, "[url]");
        defineOwn(out, "reference", redactedTokenLeaf("[url]", "url"));
      }
    }
    if (ref.type !== undefined) {
      if (typeof ref.type === "string" && SUPPORTED_RESOURCE_TYPES.has(ref.type)) {
        defineOwn(out, "type", clinicalCodeLeaf("resource-type", ref.type));
      } else {
        defineOwn(out, "type", redactString(ref.type, `${field}.type`));
      }
    }
    if (ref.identifier !== undefined) {
      defineOwn(out, "identifier", redactIdentifierNode(ref.identifier, `${field}.identifier`, depth + 1));
    }
    if (ref.display !== undefined) {
      if (typeof ref.display !== "string") throw new RedactStructureError(`${field}.display`, "Reference.display must be string");
      recordChange(`${field}.display`, ref.display, "[name]");
      defineOwn(out, "display", redactedTokenLeaf("[name]", "name"));
    }
    return out;
  };

  const redactQuantity = (qty, field, depth, isAge = false) => {
    if (!isPlainObject(qty)) throw new RedactStructureError(field, "Quantity must be an object");
    const out = {};
    if (qty.value !== undefined) {
      if (typeof qty.value !== "number" || !Number.isFinite(qty.value)) {
        throw new RedactStructureError(`${field}.value`, "Quantity.value must be finite number");
      }
      if (isAge) {
        const norm = normalizeSafeHarborAge(qty.value);
        if (norm === "90+") {
          recordChange(`${field}.value`, qty.value, "90+");
          defineOwn(out, "value", clinicalNumberLeaf(90));
          defineOwn(out, "comparator", redactString(">=", `${field}.comparator`));
        } else {
          defineOwn(out, "value", clinicalNumberLeaf(qty.value));
        }
      } else {
        defineOwn(out, "value", clinicalNumberLeaf(qty.value));
      }
    }
    if (qty.unit !== undefined) {
      if (typeof qty.unit !== "string") throw new RedactStructureError(`${field}.unit`, "Quantity.unit must be string");
      if (/^[A-Za-z0-9/%.*[\]()_^+-]{1,24}$/.test(qty.unit) && !/\d{5}/.test(qty.unit)) {
        defineOwn(out, "unit", clinicalCodeLeaf("ucum-unit", qty.unit));
      } else {
        defineOwn(out, "unit", redactString(qty.unit, `${field}.unit`));
      }
    }
    if (qty.system !== undefined) {
      if (typeof qty.system !== "string") throw new RedactStructureError(`${field}.system`, "Quantity.system must be string");
      if (isCanonicalCodingSystem(qty.system)) defineOwn(out, "system", canonicalUriLeaf(qty.system));
      else defineOwn(out, "system", redactedTokenLeaf("[url]", "url"));
    }
    if (qty.code !== undefined) {
      if (typeof qty.code !== "string") throw new RedactStructureError(`${field}.code`, "Quantity.code must be string");
      if (/^[A-Za-z0-9/%.*[\]()_^+-]{1,24}$/.test(qty.code) && !/\d{5}/.test(qty.code)) {
        defineOwn(out, "code", clinicalCodeLeaf("ucum-unit", qty.code));
      } else {
        defineOwn(out, "code", redactString(qty.code, `${field}.code`));
      }
    }
    if (qty.currency !== undefined) {
      if (typeof qty.currency !== "string") throw new RedactStructureError(`${field}.currency`, "Money.currency must be string");
      if (FHIR_ENUM_VALUES.has(qty.currency)) defineOwn(out, "currency", clinicalCodeLeaf("fhir-enum", qty.currency));
      else defineOwn(out, "currency", redactString(qty.currency, `${field}.currency`));
    }
    if (qty.extension !== undefined) {
      defineOwn(out, "extension", redactExtensionArray(qty.extension, `${field}.extension`, depth + 1));
    }
    return out;
  };

  const redactExtensionArray = (arr, field, depth = 0) => {
    if (!isPlainArray(arr)) throw new RedactStructureError(field, "extension must be an array");
    return arr.map((ext, i) => {
      const f = `${field}[${i}]`;
      if (!isPlainObject(ext)) throw new RedactStructureError(f, "Extension must be an object");
      const out = {};
      for (const k of Object.keys(ext)) {
        const v = ext[k];
        if (k === "url") {
          if (typeof v !== "string") throw new RedactStructureError(`${f}.url`, "Extension.url must be string");
          if (isCanonicalCodingSystem(v)) defineOwn(out, k, canonicalUriLeaf(v));
          else {
            recordChange(`${f}.url`, v, "[url]");
            defineOwn(out, k, redactedTokenLeaf("[url]", "url"));
          }
        } else if (k === "valueCode" && typeof v === "string" && FHIR_ENUM_VALUES.has(v)) {
          defineOwn(out, k, clinicalCodeLeaf("fhir-enum", v));
        } else if (k === "valueIdentifier") {
          defineOwn(out, k, redactIdentifierNode(v, `${f}.${k}`, depth + 1));
        } else if (k === "valueHumanName") {
          defineOwn(out, k, redactHumanNameNode(v, `${f}.${k}`));
        } else if (k === "valueAddress") {
          defineOwn(out, k, redactAddressNode(v, `${f}.${k}`));
        } else if (k === "valueContactPoint") {
          defineOwn(out, k, redactContactPointNode(v, `${f}.${k}`));
        } else if (k === "valueReference") {
          defineOwn(out, k, redactReference(v, `${f}.${k}`, depth + 1));
        } else if (k === "extension") {
          defineOwn(out, k, redactExtensionArray(v, `${f}.extension`, depth + 1));
        } else {
          defineOwn(out, k, redactFhirGenericValue(v, `${f}.${k}`, depth + 1, k));
        }
      }
      return out;
    });
  };

  const redactFhirGenericValue = (value, field, depth, key) => {
    if (value === null) return null;
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) throw new RedactStructureError(field, "depth or node limit exceeded");
    const t = typeof value;
    if (t === "boolean") return value;
    if (t === "number") {
      if (!Number.isFinite(value)) throw new RedactStructureError(field, "non-finite number");
      return clinicalNumberLeaf(value);
    }
    if (t === "string") {
      if (FHIR_ENUM_VALUES.has(value) && (key === "status" || key === "intent" || key === "use" || key === "gender" || key === "periodUnit" || key === "relation" || key === "currency" || key === "mode")) {
        return clinicalCodeLeaf("fhir-enum", value);
      }
      if (EVENT_DATE_FIELD_NAMES.has(key)) {
        const parsed = parseValidFhirDate(value, true);
        if (!parsed) throw new RedactStructureError(field, "invalid FHIR date/dateTime");
        recordChange(field, value, parsed.yearStr);
        return safeHarborLeaf("event-year", parsed.yearStr, { scrubbed: value !== parsed.yearStr });
      }
      if (key === "url" || key === "fullUrl" || key === "uri" || key === "valueUri" || key === "valueUrl") {
        if (isCanonicalCodingSystem(value)) return canonicalUriLeaf(value);
        recordChange(field, value, "[url]");
        return redactedTokenLeaf("[url]", "url");
      }
      return redactString(value, field);
    }
    if (t !== "object") throw new RedactStructureError(field, "unsupported value type");
    if (isPlainObject(value) && typeof value.resourceType === "string") {
      return redactResourceNode(value, field, depth + 1);
    }
    if (ancestors.has(value)) throw new RedactStructureError(field, "cycle detected");
    ancestors.add(value);
    try {
      if (Array.isArray(value)) {
        if (!isPlainArray(value)) throw new RedactStructureError(field, "non-plain array");
        return value.map((item, i) => redactFhirGenericValue(item, `${field}[${i}]`, depth + 1, key));
      }
      if (!isPlainObject(value)) throw new RedactStructureError(field, "non-plain object");
      if (Array.isArray(value.coding)) {
        return redactCodeableConcept(value, field, depth + 1);
      }
      if (typeof value.system === "string" && typeof value.code === "string" && value.value === undefined) {
        return redactCoding(value, field, depth + 1);
      }
      if (typeof value.value === "number" && (value.unit !== undefined || value.currency !== undefined || value.system !== undefined || key === "quantity" || key === "valueQuantity" || key === "doseQuantity" || key === "total" || key === "net" || key === "unitPrice" || key === "low" || key === "high")) {
        return redactQuantity(value, field, depth + 1, key === "valueAge" || key === "age");
      }

      const out = {};
      for (const k of Object.keys(value)) {
        const v = value[k];
        const f = `${field}.${k}`;
        if (k === "identifier") {
          defineOwn(out, k, Array.isArray(v)
            ? redactIdentifierArray(v, f, depth + 1, key === "qualification" ? "qualification" : "default")
            : redactIdentifierNode(v, f, depth + 1));
        } else if (k === "name" && isPlainObject(v)) {
          defineOwn(out, k, redactHumanNameNode(v, f));
        } else if (k === "telecom") {
          if (!isPlainArray(v)) throw new RedactStructureError(f, "telecom must be an array");
          defineOwn(out, k, v.map((cp, i) => redactContactPointNode(cp, `${f}[${i}]`)));
        } else if (k === "address" || k === "locationAddress") {
          defineOwn(out, k, Array.isArray(v)
            ? v.map((addr, i) => redactAddressNode(addr, `${f}[${i}]`))
            : redactAddressNode(v, f));
        } else if (k === "attachment") {
          defineOwn(out, k, redactAttachmentNode(v, f));
        } else if ((k === "period" && isPlainObject(v)) || k === "effectivePeriod" || k === "billablePeriod" || k === "servicedPeriod") {
          defineOwn(out, k, redactPeriod(v, f));
        } else if (REFERENCE_FIELD_NAMES.has(k) && isPlainObject(v)) {
          defineOwn(out, k, redactReference(v, f, depth + 1));
        } else if (REFERENCE_ARRAY_FIELD_NAMES.has(k) && Array.isArray(v)) {
          if (!isPlainArray(v)) throw new RedactStructureError(f, "invalid reference array");
          defineOwn(out, k, v.map((r, i) => redactReference(r, `${f}[${i}]`, depth + 1)));
        } else if (k === "deviceIdentifier" || k === "carrierHRF" || k === "carrierAIDC") {
          recordChange(f, v, "[device]");
          defineOwn(out, k, redactedTokenLeaf("[device]", "device"));
        } else if (k === "extension") {
          defineOwn(out, k, redactExtensionArray(v, f, depth + 1));
        } else {
          defineOwn(out, k, redactFhirGenericValue(v, f, depth + 1, k));
        }
      }
      return out;
    } finally {
      ancestors.delete(value);
    }
  };

  const redactResourceNode = (res, field, depth) => {
    if (!isPlainObject(res)) throw new RedactStructureError(field, "FHIR resource must be a plain object");
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) throw new RedactStructureError(field, "depth or node limit exceeded");
    if (ancestors.has(res)) throw new RedactStructureError(field, "cycle detected");
    const rt = res.resourceType;
    if (typeof rt !== "string" || !SUPPORTED_RESOURCE_TYPES.has(rt)) {
      throw new RedactStructureError(`${field}.resourceType`, "unsupported or missing FHIR resourceType");
    }

    ancestors.add(res);
    try {
      const out = {};
      defineOwn(out, "resourceType", clinicalCodeLeaf("resource-type", rt));

      if (res.id !== undefined) {
        const pseudo = pseudonymId(rt, res.id, `${field}.id`);
        defineOwn(out, "id", safeHarborLeaf("pseudonym-ref", pseudo));
      }

      for (const k of Object.keys(res)) {
        if (k === "resourceType" || k === "id") continue;
        const v = res[k];
        const f = `${field}.${k}`;

        if (k === "meta") {
          if (!isPlainObject(v)) throw new RedactStructureError(f, "meta must be an object");
          const metaOut = {};
          for (const mk of Object.keys(v)) {
            if (mk === "lastUpdated" || mk === "source") {
              recordChange(`${f}.${mk}`, v[mk], "[redacted]");
            } else if (mk === "profile" && isPlainArray(v[mk])) {
              defineOwn(metaOut, mk, v[mk].map((u) => (isCanonicalCodingSystem(u) ? canonicalUriLeaf(u) : redactedTokenLeaf("[url]", "url"))));
            } else if (mk === "versionId" && typeof v[mk] === "string") {
              defineOwn(metaOut, mk, redactString(v[mk], `${f}.versionId`));
            } else {
              defineOwn(metaOut, mk, redactFhirGenericValue(v[mk], `${f}.${mk}`, depth + 1, mk));
            }
          }
          if (Object.keys(metaOut).length > 0) defineOwn(out, "meta", metaOut);
          continue;
        }

        if (k === "text") {
          defineOwn(out, k, redactNarrative(v, f));
          continue;
        }

        if (k === "contained") {
          if (!isPlainArray(v)) throw new RedactStructureError(f, "contained must be an array");
          defineOwn(out, k, v.map((c, i) => redactResourceNode(c, `${f}[${i}]`, depth + 1)));
          continue;
        }

        if (k === "extension" || k === "modifierExtension") {
          defineOwn(out, k, redactExtensionArray(v, f, depth + 1));
          continue;
        }

        if (k === "identifier") {
          if (rt === "Bundle") {
            defineOwn(out, k, redactIdentifierNode(v, f, depth + 1));
          } else {
            defineOwn(out, k, redactIdentifierArray(v, f, depth + 1));
          }
          continue;
        }

        if (k === "masterIdentifier") {
          defineOwn(out, k, redactIdentifierNode(v, f, depth + 1));
          continue;
        }

        if (k === "name") {
          if (rt === "Patient" || rt === "Practitioner" || rt === "RelatedPerson" || rt === "Person") {
            if (!isPlainArray(v)) throw new RedactStructureError(f, "name must be a HumanName array");
            defineOwn(out, k, v.map((hn, i) => redactHumanNameNode(hn, `${f}[${i}]`)));
          } else if (typeof v === "string") {
            recordChange(f, v, "[name]");
            defineOwn(out, k, redactedTokenLeaf("[name]", "name"));
          } else {
            throw new RedactStructureError(f, "malformed name field");
          }
          continue;
        }

        if (k === "telecom") {
          if (!isPlainArray(v)) throw new RedactStructureError(f, "telecom must be an array");
          defineOwn(out, k, v.map((cp, i) => redactContactPointNode(cp, `${f}[${i}]`)));
          continue;
        }

        if (k === "address") {
          if (rt === "Organization" || rt === "Patient" || rt === "Practitioner" || rt === "RelatedPerson" || rt === "Person") {
            if (!isPlainArray(v)) throw new RedactStructureError(f, "address must be an Address array");
            defineOwn(out, k, v.map((addr, i) => redactAddressNode(addr, `${f}[${i}]`)));
          } else if (isPlainObject(v)) {
            defineOwn(out, k, redactAddressNode(v, f));
          } else {
            throw new RedactStructureError(f, "malformed address field");
          }
          continue;
        }

        if (k === "photo") {
          if (!isPlainArray(v)) throw new RedactStructureError(f, "photo must be an Attachment array");
          defineOwn(out, k, v.map((att, i) => redactAttachmentNode(att, `${f}[${i}]`, { isPhoto: true })));
          continue;
        }

        if (k === "birthDate") {
          const parsed = parseValidFhirDate(v, false);
          if (!parsed) throw new RedactStructureError(f, "invalid FHIR birthDate");
          if (opts.preserveSafeHarborYear === true && refYear !== null && refYear - parsed.year >= 0 && refYear - parsed.year <= 89) {
            recordChange(f, v, parsed.yearStr);
            defineOwn(out, "birthDate", safeHarborLeaf("birth-year", parsed.yearStr, { refYear }));
          } else {
            recordChange(f, v, "[masked-birthDate]");
            defineOwn(out, "_birthDate", maskedExtensionNode());
          }
          continue;
        }

        if (k === "deceasedDateTime") {
          const parsed = parseValidFhirDate(v, true);
          if (!parsed) throw new RedactStructureError(f, "invalid FHIR deceasedDateTime");
          recordChange(f, v, "deceasedBoolean:true");
          defineOwn(out, "deceasedBoolean", true);
          continue;
        }

        if (INSTANT_FIELD_NAMES.has(k)) {
          const parsed = parseValidFhirDate(v, true);
          if (!parsed) throw new RedactStructureError(f, `invalid FHIR instant ${k}`);
          recordChange(f, v, `[masked-${k}]`);
          if (k === "issued") defineOwn(out, "_issued", maskedExtensionNode());
          continue;
        }

        if (EVENT_DATE_FIELD_NAMES.has(k)) {
          const parsed = parseValidFhirDate(v, true);
          if (!parsed) throw new RedactStructureError(f, `invalid FHIR date/dateTime ${k}`);
          recordChange(f, v, parsed.yearStr);
          defineOwn(out, k, safeHarborLeaf("event-year", parsed.yearStr, { scrubbed: v !== parsed.yearStr }));
          continue;
        }

        if (k === "period" || k === "effectivePeriod" || k === "billablePeriod" || k === "servicedPeriod") {
          defineOwn(out, k, redactPeriod(v, f));
          continue;
        }

        if (k === "subscriberId") {
          if (typeof v !== "string" || v.trim() === "") throw new RedactStructureError(f, "invalid subscriberId");
          const isMbi = isValidMbi(v, { allowLowercase: true });
          const tok = isMbi ? "[mbi]" : "[account]";
          recordChange(f, v, tok);
          defineOwn(out, k, redactedTokenLeaf(tok, isMbi ? "mbi" : "account"));
          continue;
        }

        if (k === "dependent") {
          if (typeof v !== "string") throw new RedactStructureError(f, "invalid dependent");
          recordChange(f, v, "[account]");
          defineOwn(out, k, redactedTokenLeaf("[account]", "account"));
          continue;
        }

        if (k === "serialNumber" || k === "lotNumber" || k === "distinctiveIdentifier" || k === "manufactureDate" || k === "expirationDate") {
          if (typeof v !== "string") throw new RedactStructureError(f, `invalid ${k}`);
          recordChange(f, v, "[device]");
          defineOwn(out, k, redactedTokenLeaf("[device]", "device"));
          continue;
        }

        if (k === "signature") {
          recordChange(f, "[Signature]", "[redacted]");
          continue;
        }

        if (k === "entry" && rt === "Bundle") {
          if (!isPlainArray(v)) throw new RedactStructureError(f, "Bundle.entry must be an array");
          defineOwn(out, k, v.map((entry, idx) => {
            const ef = `${f}[${idx}]`;
            if (!isPlainObject(entry)) throw new RedactStructureError(ef, "Bundle.entry item must be an object");
            const entryOut = {};
            if (entry.fullUrl !== undefined) {
              if (typeof entry.fullUrl !== "string") throw new RedactStructureError(`${ef}.fullUrl`, "invalid fullUrl");
              const hex = String(idx + 1).padStart(12, "0");
              const uuid = `urn:uuid:00000000-0000-4000-8000-${hex}`;
              recordChange(`${ef}.fullUrl`, entry.fullUrl, uuid);
              defineOwn(entryOut, "fullUrl", safeHarborLeaf("pseudonym-ref", uuid));
            }
            if (entry.resource !== undefined) {
              defineOwn(entryOut, "resource", redactResourceNode(entry.resource, `${ef}.resource`, depth + 1));
            }
            if (entry.search !== undefined && isPlainObject(entry.search)) {
              defineOwn(entryOut, "search", redactFhirGenericValue(entry.search, `${ef}.search`, depth + 1, "search"));
            }
            if (entry.request !== undefined && isPlainObject(entry.request)) {
              const reqOut = {};
              if (typeof entry.request.method === "string") defineOwn(reqOut, "method", redactString(entry.request.method, `${ef}.request.method`));
              if (typeof entry.request.url === "string") {
                recordChange(`${ef}.request.url`, entry.request.url, "[url]");
                defineOwn(reqOut, "url", redactedTokenLeaf("[url]", "url"));
              }
              defineOwn(entryOut, "request", reqOut);
            }
            return entryOut;
          }));
          continue;
        }

        if (k === "note") {
          if (!isPlainArray(v)) throw new RedactStructureError(f, "note must be an Annotation array");
          defineOwn(out, k, v.map((ann, idx) => {
            const af = `${f}[${idx}]`;
            if (!isPlainObject(ann) || typeof ann.text !== "string") {
              throw new RedactStructureError(af, "Annotation requires string text");
            }
            const annOut = {};
            if (ann.time !== undefined) {
              const parsed = parseValidFhirDate(ann.time, true);
              if (!parsed) throw new RedactStructureError(`${af}.time`, "invalid Annotation.time");
              recordChange(`${af}.time`, ann.time, parsed.yearStr);
              defineOwn(annOut, "time", safeHarborLeaf("event-year", parsed.yearStr, { scrubbed: ann.time !== parsed.yearStr }));
            }
            defineOwn(annOut, "text", redactString(ann.text, `${af}.text`));
            return annOut;
          }));
          continue;
        }

        if (REFERENCE_FIELD_NAMES.has(k)) {
          defineOwn(out, k, redactReference(v, f, depth + 1));
          continue;
        }

        if (REFERENCE_ARRAY_FIELD_NAMES.has(k)) {
          if (!isPlainArray(v)) throw new RedactStructureError(f, `${k} must be a Reference array`);
          defineOwn(out, k, v.map((r, i) => redactReference(r, `${f}[${i}]`, depth + 1)));
          continue;
        }

        defineOwn(out, k, redactFhirGenericValue(v, f, depth + 1, k));
      }
      return out;
    } finally {
      ancestors.delete(res);
    }
  };

  // Arbitrary JSON key classifiers for redactStructuredJson()
  const JSON_NAME_KEY_RE = /^(?:patient_?name|practitioner_?name|provider_?name|member_?name|subscriber_?name|first_?name|last_?name|given_?name|family_?name|full_?name|middle_?name|maiden_?name)$/i;
  const JSON_SSN_KEY_RE = /^(?:ssn|social_?security(?:_?number)?|tax_?id)$/i;
  const JSON_MRN_KEY_RE = /^(?:mrn|medical_?record(?:_?number)?|chart_?number|patient_?id)$/i;
  const JSON_MBI_KEY_RE = /^(?:mbi|medicare_?beneficiary_?id)$/i;
  const JSON_NPI_KEY_RE = /^npi$/i;
  const JSON_DEA_KEY_RE = /^dea(?:_?number)?$/i;
  const JSON_ACCOUNT_KEY_RE = /^(?:account_?(?:id|number)?|member_?id|subscriber_?id|claim_?(?:id|number)|policy_?number|license_?number|vin|device_?serial|serial_?number)$/i;
  const JSON_DOB_KEY_RE = /^(?:dob|date_?of_?birth|birth_?date|birthdate)$/i;
  const JSON_PHONE_KEY_RE = /^(?:phone|phone_?number|mobile|cell|telephone)$/i;
  const JSON_FAX_KEY_RE = /^fax(?:_?number)?$/i;
  const JSON_EMAIL_KEY_RE = /^e?_?mail(?:_?address)?$/i;
  const JSON_ADDRESS_KEY_RE = /^(?:street|street_?address|address_?line\d?|city|town|county|district)$/i;
  const JSON_ZIP_KEY_RE = /^(?:zip|zip_?code|postal|postal_?code)$/i;
  const JSON_AGE_KEY_RE = /^(?:age|patient_?age)$/i;
  const JSON_PHOTO_KEY_RE = /^(?:photo|avatar|headshot|biometric|face_?image)$/i;
  const JSON_IP_KEY_RE = /^(?:ip|ip_?address|client_?ip|remote_?ip)$/i;

  const redactJsonNode = (value, field, depth, key) => {
    if (value === null) return null;
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) throw new RedactStructureError(field, "depth or node limit exceeded");
    const t = typeof value;
    if (t === "boolean") return value;

    if (key) {
      if (JSON_SSN_KEY_RE.test(key)) {
        if (t !== "string" && t !== "number") throw new RedactStructureError(field, "invalid ssn value");
        recordChange(field, value, "[ssn]");
        return redactedTokenLeaf("[ssn]", "ssn");
      }
      if (JSON_MRN_KEY_RE.test(key)) {
        if (t !== "string" && t !== "number") throw new RedactStructureError(field, "invalid mrn value");
        recordChange(field, value, "[mrn]");
        return redactedTokenLeaf("[mrn]", "mrn");
      }
      if (JSON_MBI_KEY_RE.test(key)) {
        if (t !== "string") throw new RedactStructureError(field, "invalid mbi value");
        recordChange(field, value, "[mbi]");
        return redactedTokenLeaf("[mbi]", "mbi");
      }
      if (JSON_NPI_KEY_RE.test(key)) {
        if (t !== "string" && t !== "number") throw new RedactStructureError(field, "invalid npi value");
        recordChange(field, value, "[npi]");
        return redactedTokenLeaf("[npi]", "npi");
      }
      if (JSON_DEA_KEY_RE.test(key)) {
        if (t !== "string") throw new RedactStructureError(field, "invalid dea value");
        recordChange(field, value, "[dea]");
        return redactedTokenLeaf("[dea]", "dea");
      }
      if (JSON_ACCOUNT_KEY_RE.test(key)) {
        if (t !== "string" && t !== "number") throw new RedactStructureError(field, "invalid account value");
        recordChange(field, value, "[account]");
        return redactedTokenLeaf("[account]", "account");
      }
      if (JSON_NAME_KEY_RE.test(key)) {
        if (t !== "string") throw new RedactStructureError(field, "invalid name value");
        recordChange(field, value, "[name]");
        return redactedTokenLeaf("[name]", "name");
      }
      if (JSON_DOB_KEY_RE.test(key)) {
        if (t !== "string") throw new RedactStructureError(field, "invalid dob value");
        recordChange(field, value, "[dob]");
        return redactedTokenLeaf("[dob]", "dob");
      }
      if (JSON_PHONE_KEY_RE.test(key)) {
        if (t !== "string" && t !== "number") throw new RedactStructureError(field, "invalid phone value");
        recordChange(field, value, "[phone]");
        return redactedTokenLeaf("[phone]", "phone");
      }
      if (JSON_FAX_KEY_RE.test(key)) {
        if (t !== "string" && t !== "number") throw new RedactStructureError(field, "invalid fax value");
        recordChange(field, value, "[fax]");
        return redactedTokenLeaf("[fax]", "fax");
      }
      if (JSON_EMAIL_KEY_RE.test(key)) {
        if (t !== "string") throw new RedactStructureError(field, "invalid email value");
        recordChange(field, value, "[email]");
        return redactedTokenLeaf("[email]", "email");
      }
      if (JSON_ADDRESS_KEY_RE.test(key)) {
        if (t !== "string") throw new RedactStructureError(field, "invalid address value");
        recordChange(field, value, "[address]");
        return redactedTokenLeaf("[address]", "address");
      }
      if (JSON_ZIP_KEY_RE.test(key)) {
        const zip3 = normalizeSafeHarborZip(String(value));
        if (zip3 !== null) {
          recordChange(field, value, zip3);
          return safeHarborLeaf("zip3", zip3);
        }
        recordChange(field, value, "[address]");
        return redactedTokenLeaf("[address]", "address");
      }
      if (JSON_AGE_KEY_RE.test(key) && (t === "number" || t === "string")) {
        const norm = normalizeSafeHarborAge(value);
        if (norm === null) throw new RedactStructureError(field, "invalid age value");
        if (norm === "90+") {
          recordChange(field, value, "90+");
          return safeHarborLeaf("age", "90+");
        }
        return t === "number" ? clinicalNumberLeaf(Number(norm)) : safeHarborLeaf("age", norm);
      }
      if (JSON_PHOTO_KEY_RE.test(key) && t === "string") {
        recordChange(field, value, "[photo-redacted]");
        return redactedTokenLeaf("[photo-redacted]", "photo");
      }
      if (JSON_IP_KEY_RE.test(key) && t === "string") {
        recordChange(field, value, "[ip]");
        return redactedTokenLeaf("[ip]", "ip");
      }
    }

    if (t === "number") {
      if (!Number.isFinite(value)) throw new RedactStructureError(field, "non-finite number");
      return clinicalNumberLeaf(value);
    }
    if (t === "string") {
      if (key === "system" && isCanonicalCodingSystem(value)) return canonicalUriLeaf(value);
      return redactString(value, field);
    }
    if (t !== "object") throw new RedactStructureError(field, "unsupported value");
    if (isPlainObject(value) && typeof value.resourceType === "string") {
      return redactResourceNode(value, field, depth + 1);
    }
    if (ancestors.has(value)) throw new RedactStructureError(field, "cycle detected");
    ancestors.add(value);
    try {
      if (Array.isArray(value)) {
        if (!isPlainArray(value)) throw new RedactStructureError(field, "non-plain array");
        return value.map((item, i) => redactJsonNode(item, `${field}[${i}]`, depth + 1, key));
      }
      if (!isPlainObject(value)) throw new RedactStructureError(field, "non-plain object");
      if (typeof value.system === "string" && isCanonicalCodingSystem(value.system) && typeof value.code === "string" && value.value === undefined) {
        return redactCoding(value, field, depth + 1);
      }
      const out = {};
      for (const k of Object.keys(value)) {
        defineOwn(out, k, redactJsonNode(value[k], field ? `${field}.${k}` : k, depth + 1, k));
      }
      return out;
    } finally {
      ancestors.delete(value);
    }
  };

  return { profile, changes, redactResourceNode, redactJsonNode };
}

/**
 * Redact an HL7 FHIR R4 resource or Bundle under HIPAA Safe Harbor while
 * preserving FHIR structural validity, clinical coding systems, numeric
 * valueQuantity labs, medication dosages, and within-bundle references.
 * Fails closed on non-FHIR inputs and malformed or unhandled identifier nodes.
 *
 * @param {object} resource
 * @param {object} [opts]
 */
export function redactFhirResource(resource, opts = {}) {
  if (!opts || typeof opts !== "object") opts = {};
  let ctx;
  try {
    ctx = createTraversalContext(opts);
  } catch {
    return blockedStructuredGate("resource", null, "profile", ["data"]);
  }
  try {
    if (!isPlainObject(resource) || typeof resource.resourceType !== "string") {
      return blockedStructuredGate("resource", ctx.profile.name, "fhir-input", ["data"]);
    }
    const tree = ctx.redactResourceNode(resource, resource.resourceType, 0);
    return composeStructuredGate("resource", tree, {
      profileName: ctx.profile.name,
      aliasKeys: ["data"],
      changes: ctx.changes,
    });
  } catch (err) {
    const fields = err instanceof RedactStructureError && err.field ? [err.field] : undefined;
    return blockedStructuredGate("resource", ctx.profile.name, "fhir-structure", ["data"], fields);
  }
}

/**
 * Recursively redact arbitrary structured JSON (including any embedded HL7
 * FHIR R4 resources) under HIPAA Safe Harbor and return a capability-sealed,
 * assertSendable()-compatible result.
 *
 * @param {unknown} value
 * @param {object} [opts]
 */
export function redactStructuredJson(value, opts = {}) {
  if (!opts || typeof opts !== "object") opts = {};
  let ctx;
  try {
    ctx = createTraversalContext(opts);
  } catch {
    return blockedStructuredGate("data", null, "profile", ["value"]);
  }
  try {
    if (value === undefined) return blockedStructuredGate("data", ctx.profile.name, "json-input", ["value"]);
    const tree = isPlainObject(value) && typeof value.resourceType === "string"
      ? ctx.redactResourceNode(value, value.resourceType, 0)
      : ctx.redactJsonNode(value, "data", 0, undefined);
    const aliases = isPlainObject(value) && typeof value.resourceType === "string" ? ["value", "resource"] : ["value"];
    return composeStructuredGate("data", tree, {
      profileName: ctx.profile.name,
      aliasKeys: aliases,
      changes: ctx.changes,
    });
  } catch (err) {
    const fields = err instanceof RedactStructureError && err.field ? [err.field] : undefined;
    return blockedStructuredGate("data", ctx.profile.name, "json-structure", ["value"], fields);
  }
}

export default {
  CANONICAL_FHIR_CODING_SYSTEMS,
  FHIR_SAFE_HARBOR_CATEGORIES,
  isCanonicalCodingSystem,
  redactFhirResource,
  redactStructuredJson,
};
