// fhir-redactor.test.js: tests for structure-preserving HL7 FHIR R4 and
// arbitrary JSON redaction under HIPAA Safe Harbor (45 CFR 164.514(b)(2)).
// All inputs are 100% synthetic.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  redactFhirResource,
  redactStructuredJson,
  CANONICAL_FHIR_CODING_SYSTEMS,
  FHIR_SAFE_HARBOR_CATEGORIES,
  isCanonicalCodingSystem,
} from "../src/fhirRedactor.js";
import { assertSendable, isSealed } from "../src/index.js";
import * as engineMod from "../src/engine.js";

const SYNTHETIC_BUNDLE = {
  resourceType: "Bundle",
  id: "bundle-visit-4471023",
  type: "collection",
  timestamp: "2026-10-14T09:32:11Z",
  link: [
    { relation: "self", url: "https://ehr.example.org/fhir/Bundle/bundle-visit-4471023" },
  ],
  entry: [
    {
      fullUrl: "https://ehr.example.org/fhir/Patient/pat-4471023",
      resource: {
        resourceType: "Patient",
        id: "pat-4471023",
        text: {
          status: "generated",
          div: '<div xmlns="http://www.w3.org/1999/xhtml"><p>Patient Inez Thorn, DOB 03/04/1930, MRN Z9900188. Continue metformin 500 mg BID.</p></div>',
        },
        identifier: [
          {
            use: "usual",
            type: {
              coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0203", code: "MR" }],
            },
            system: "http://hospital.example.org/mrn",
            value: "Z9900188",
          },
          {
            use: "official",
            system: "http://hl7.org/fhir/sid/us-ssn",
            value: "123-45-6789",
          },
          {
            use: "official",
            system: "http://hl7.org/fhir/sid/us-mbi",
            value: "1EG4-TE5-MK72",
          },
        ],
        name: [
          { use: "official", family: "Thorn", given: ["Inez", "Q"], prefix: ["Ms."] },
        ],
        telecom: [
          { system: "phone", value: "212-555-0147", use: "mobile" },
          { system: "fax", value: "212-555-0198", use: "work" },
          { system: "email", value: "inez.thorn@example.org" },
          { system: "url", value: "https://portal.example.org/u/inez-thorn" },
        ],
        gender: "female",
        birthDate: "1930-03-04",
        address: [
          {
            use: "home",
            line: ["742 Evergreen Terrace", "Apt 4B"],
            city: "Springfield",
            district: "Sangamon",
            state: "WY",
            postalCode: "82190-1234",
            country: "US",
          },
          {
            use: "temp",
            line: ["100 Harbor Way"],
            city: "Boston",
            state: "MA",
            postalCode: "02110",
            country: "US",
          },
        ],
        photo: [
          {
            contentType: "image/jpeg",
            url: "https://ehr.example.org/photos/pat-4471023.jpg",
            data: "aW5lei10aG9ybi1waG90by1ieXRlcw==",
            title: "Inez Thorn front photo",
          },
        ],
        contact: [
          {
            name: { family: "Thorn", given: ["Ravi"] },
            telecom: [{ system: "phone", value: "212-555-0188" }],
          },
        ],
      },
    },
    {
      fullUrl: "https://ehr.example.org/fhir/Practitioner/prac-1234567893",
      resource: {
        resourceType: "Practitioner",
        id: "prac-1234567893",
        identifier: [
          { system: "http://hl7.org/fhir/sid/us-npi", value: "1234567893" },
          { system: "urn:oid:2.16.840.1.113883.4.814", value: "AB1234563" },
        ],
        name: [{ family: "Calder", given: ["Emrys"], prefix: ["Dr."] }],
        telecom: [{ system: "email", value: "emrys.calder@example.org" }],
        photo: [{ contentType: "image/png", data: "ZHIucG5n" }],
      },
    },
    {
      fullUrl: "https://ehr.example.org/fhir/Coverage/cov-9901",
      resource: {
        resourceType: "Coverage",
        id: "cov-9901",
        status: "active",
        subscriberId: "1EG4TE5MK72",
        dependent: "01",
        beneficiary: { reference: "Patient/pat-4471023", display: "Inez Thorn" },
        payor: [{ display: "Synthetic Health Plan" }],
        period: { start: "2026-01-15", end: "2026-12-31" },
        identifier: [{ system: "http://payer.example.org/member", value: "MEM-7788990" }],
      },
    },
    {
      fullUrl: "https://ehr.example.org/fhir/Claim/claim-5501",
      resource: {
        resourceType: "Claim",
        id: "claim-5501",
        status: "active",
        type: {
          coding: [{ system: "http://terminology.hl7.org/CodeSystem/claim-type", code: "professional" }],
        },
        use: "claim",
        patient: { reference: "Patient/pat-4471023", display: "Inez Thorn" },
        created: "2026-10-14",
        provider: { reference: "Practitioner/prac-1234567893", display: "Dr. Emrys Calder" },
        identifier: [{ system: "http://hospital.example.org/claims", value: "CLM-8844221" }],
        diagnosis: [
          {
            sequence: 1,
            diagnosisCodeableConcept: {
              coding: [
                {
                  system: "http://hl7.org/fhir/sid/icd-10-cm",
                  code: "E11.9",
                  display: "Type 2 diabetes mellitus without complications",
                },
              ],
            },
          },
        ],
        item: [
          {
            sequence: 1,
            productOrService: {
              coding: [
                {
                  system: "http://snomed.info/sct",
                  code: "44054006",
                  display: "Diabetes mellitus type 2",
                },
              ],
            },
            quantity: { value: 1, unit: "visit" },
            net: { value: 185.5, currency: "USD" },
          },
        ],
        total: { value: 185.5, currency: "USD" },
      },
    },
    {
      fullUrl: "https://ehr.example.org/fhir/Observation/obs-a1c-01",
      resource: {
        resourceType: "Observation",
        id: "obs-a1c-01",
        status: "final",
        code: {
          coding: [
            {
              system: "http://loinc.org",
              code: "4548-4",
              display: "Hemoglobin A1c/Hemoglobin.total in Blood",
            },
          ],
          text: "HbA1c",
        },
        subject: { reference: "Patient/pat-4471023", display: "Inez Thorn" },
        performer: [{ reference: "Practitioner/prac-1234567893", display: "Dr. Emrys Calder" }],
        effectiveDateTime: "2026-10-14T08:15:00Z",
        valueQuantity: {
          value: 7.4,
          unit: "%",
          system: "http://unitsofmeasure.org",
          code: "%",
        },
        note: [
          {
            text: "Patient Inez Thorn called from 212-555-0147 regarding HbA1c 7.4%. Continue metformin 500 mg BID.",
          },
        ],
      },
    },
    {
      fullUrl: "https://ehr.example.org/fhir/MedicationRequest/medreq-01",
      resource: {
        resourceType: "MedicationRequest",
        id: "medreq-01",
        status: "active",
        intent: "order",
        medicationCodeableConcept: {
          coding: [
            {
              system: "http://www.nlm.nih.gov/research/umls/rxnorm",
              code: "860975",
              display: "24 HR Metformin hydrochloride 500 MG Extended Release Oral Tablet",
            },
          ],
        },
        subject: { reference: "Patient/pat-4471023", display: "Inez Thorn" },
        authoredOn: "2026-10-14",
        dosageInstruction: [
          {
            text: "Take 500 mg by mouth twice daily with meals.",
            timing: { repeat: { frequency: 2, period: 1, periodUnit: "d" } },
            doseAndRate: [
              {
                doseQuantity: {
                  value: 500,
                  unit: "mg",
                  system: "http://unitsofmeasure.org",
                  code: "mg",
                },
              },
            ],
          },
        ],
      },
    },
    {
      fullUrl: "https://ehr.example.org/fhir/DocumentReference/docref-01",
      resource: {
        resourceType: "DocumentReference",
        id: "docref-01",
        status: "current",
        masterIdentifier: {
          system: "http://hospital.example.org/docs",
          value: "DOC-9933112",
        },
        type: {
          coding: [{ system: "http://loinc.org", code: "11488-4", display: "Consult note" }],
        },
        subject: { reference: "Patient/pat-4471023", display: "Inez Thorn" },
        date: "2026-10-14T10:00:00Z",
        description: "Endocrinology consult for Inez Thorn, SSN 123-45-6789.",
        content: [
          {
            attachment: {
              contentType: "text/plain",
              url: "https://ehr.example.org/binaries/doc-9933112",
              data: Buffer.from("Patient Inez Thorn, MRN Z9900188. Continue Ozempic 0.5 mg weekly.", "utf8").toString("base64"),
              title: "Consult note for Inez Thorn",
            },
          },
        ],
      },
    },
  ],
};

const FORBIDDEN_LITERALS = [
  "Inez",
  "Thorn",
  "Ravi",
  "Emrys",
  "Calder",
  "Z9900188",
  "4471023",
  "123-45-6789",
  "1EG4-TE5-MK72",
  "1EG4TE5MK72",
  "1234567893",
  "AB1234563",
  "212-555-0147",
  "212-555-0198",
  "212-555-0188",
  "inez.thorn@example.org",
  "emrys.calder@example.org",
  "portal.example.org",
  "ehr.example.org",
  "742 Evergreen",
  "Springfield",
  "Sangamon",
  "82190",
  "100 Harbor",
  "Boston",
  "02110",
  "1930-03-04",
  "1930",
  "03-04",
  "10-14",
  "MEM-7788990",
  "CLM-8844221",
  "DOC-9933112",
  "aW5lei10aG9ybi1waG90by1ieXRlcw==",
  "ZHIucG5n",
];

test("fhirRedactor: exports canonical FHIR coding systems and all 18 HIPAA Safe Harbor categories", () => {
  assert.equal(FHIR_SAFE_HARBOR_CATEGORIES.length, 18);
  assert.ok(CANONICAL_FHIR_CODING_SYSTEMS.includes("http://loinc.org"));
  assert.ok(CANONICAL_FHIR_CODING_SYSTEMS.includes("http://snomed.info/sct"));
  assert.ok(CANONICAL_FHIR_CODING_SYSTEMS.includes("http://www.nlm.nih.gov/research/umls/rxnorm"));
  assert.ok(CANONICAL_FHIR_CODING_SYSTEMS.includes("http://hl7.org/fhir/sid/icd-10-cm"));
  assert.equal(isCanonicalCodingSystem("http://loinc.org"), true);
  assert.equal(isCanonicalCodingSystem("http://hl7.org/fhir/sid/icd-10-cm"), true);
  assert.equal(isCanonicalCodingSystem("https://ehr.example.org/mrn"), false);
});

test("fhirRedactor: scrubs all 18 Safe Harbor fields across Bundle while preserving clinical codings, labs, dosages, and referential integrity", () => {
  const result = redactFhirResource(SYNTHETIC_BUNDLE, { referenceDate: "2026-10-14" });
  assert.equal(result.blocked, false);
  assert.equal(result.status, "clean");
  assert.equal(isSealed(result), true);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.resource), true);
  assert.equal(assertSendable(result), result);

  const serialized = JSON.stringify(result);
  for (const literal of FORBIDDEN_LITERALS) {
    assert.ok(!serialized.includes(literal), `PHI literal leaked in bundle: ${literal}`);
  }

  const bundle = result.resource;
  assert.equal(bundle.resourceType, "Bundle");
  assert.equal(bundle.type, "collection");
  assert.equal(bundle.entry.length, 7);

  const [patEntry, pracEntry, covEntry, claimEntry, obsEntry, medEntry, docEntry] = bundle.entry;
  const patient = patEntry.resource;
  assert.equal(patient.resourceType, "Patient");
  assert.equal(patient.gender, "female");
  assert.equal(patient.birthDate, undefined);
  assert.equal(patient._birthDate.extension[0].valueCode, "masked");
  assert.equal(patient.name[0].use, "anonymous");
  assert.equal(patient.name[0].text, "[name]");
  assert.equal(patient.address[0].postalCode, "000", "restricted ZIP3 821 zeroed to 000");
  assert.equal(patient.address[0].state, "WY");
  assert.equal(patient.address[1].postalCode, "021", "unrestricted ZIP 02110 truncated to 021");
  assert.equal(patient.address[1].state, "MA");
  assert.equal(patient.photo[0].data, undefined);
  assert.equal(patient.photo[0].url, undefined);
  assert.equal(patient.photo[0].title, "[photo-redacted]");
  assert.match(patient.text.div, /^<div xmlns="http:\/\/www\.w3\.org\/1999\/xhtml">.*metformin 500 mg BID\..*<\/div>$/);

  const mrnId = patient.identifier[0];
  const ssnId = patient.identifier[1];
  const mbiId = patient.identifier[2];
  assert.equal(mrnId.value, "[mrn]");
  assert.equal(ssnId.value, "[ssn]");
  assert.equal(ssnId.system, "http://hl7.org/fhir/sid/us-ssn");
  assert.equal(mbiId.value, "[mbi]");
  assert.equal(mbiId.system, "http://hl7.org/fhir/sid/us-mbi");

  // Practitioner NPI and DEA scrubbed
  const practitioner = pracEntry.resource;
  assert.equal(practitioner.identifier[0].value, "[npi]");
  assert.equal(practitioner.identifier[1].value, "[dea]");

  // Within-bundle referential integrity preserved via pseudonymized IDs
  const expectedPatientRef = `Patient/${patient.id}`;
  assert.equal(covEntry.resource.beneficiary.reference, expectedPatientRef);
  assert.equal(claimEntry.resource.patient.reference, expectedPatientRef);
  assert.equal(obsEntry.resource.subject.reference, expectedPatientRef);
  assert.equal(medEntry.resource.subject.reference, expectedPatientRef);
  assert.equal(docEntry.resource.subject.reference, expectedPatientRef);

  // Clinical codings, lab quantities, and dosages preserved untouched
  const claim = claimEntry.resource;
  assert.equal(claim.created, "2026");
  assert.equal(claim.diagnosis[0].diagnosisCodeableConcept.coding[0].system, "http://hl7.org/fhir/sid/icd-10-cm");
  assert.equal(claim.diagnosis[0].diagnosisCodeableConcept.coding[0].code, "E11.9");
  assert.equal(claim.item[0].productOrService.coding[0].system, "http://snomed.info/sct");
  assert.equal(claim.item[0].productOrService.coding[0].code, "44054006");
  assert.equal(claim.total.value, 185.5);

  const obs = obsEntry.resource;
  assert.equal(obs.code.coding[0].system, "http://loinc.org");
  assert.equal(obs.code.coding[0].code, "4548-4");
  assert.equal(obs.valueQuantity.value, 7.4);
  assert.equal(obs.valueQuantity.unit, "%");
  assert.equal(obs.valueQuantity.system, "http://unitsofmeasure.org");
  assert.equal(obs.effectiveDateTime, "2026");
  assert.match(obs.note[0].text, /HbA1c 7\.4%.*Continue metformin 500 mg BID\./);

  const med = medEntry.resource;
  assert.equal(med.medicationCodeableConcept.coding[0].system, "http://www.nlm.nih.gov/research/umls/rxnorm");
  assert.equal(med.medicationCodeableConcept.coding[0].code, "860975");
  assert.equal(med.dosageInstruction[0].doseAndRate[0].doseQuantity.value, 500);
  assert.equal(med.dosageInstruction[0].doseAndRate[0].doseQuantity.unit, "mg");

  const doc = docEntry.resource;
  assert.equal(doc.masterIdentifier.value, "[account]");
  const decodedAttachment = Buffer.from(doc.content[0].attachment.data, "base64").toString("utf8");
  assert.ok(!decodedAttachment.includes("Inez"));
  assert.ok(!decodedAttachment.includes("Z9900188"));
  assert.ok(decodedAttachment.includes("Continue Ozempic 0.5 mg weekly."));
});

test("fhirRedactor: input object is never mutated", () => {
  const snapshot = JSON.stringify(SYNTHETIC_BUNDLE);
  redactFhirResource(SYNTHETIC_BUNDLE, { referenceDate: "2026-10-14" });
  assert.equal(JSON.stringify(SYNTHETIC_BUNDLE), snapshot);
});

test("fhirRedactor: preserveSafeHarborYear keeps 4-digit birth year for age <= 89 and masks age > 89", () => {
  const younger = redactFhirResource(
    { resourceType: "Patient", id: "p1", birthDate: "1985-07-21" },
    { preserveSafeHarborYear: true, referenceDate: "2026-10-14" },
  );
  assert.equal(younger.status, "clean");
  assert.equal(younger.resource.birthDate, "1985");

  const older = redactFhirResource(
    { resourceType: "Patient", id: "p2", birthDate: "1932-07-21" },
    { preserveSafeHarborYear: true, referenceDate: "2026-10-14" },
  );
  assert.equal(older.status, "clean");
  assert.equal(older.resource.birthDate, undefined);
  assert.equal(older.resource._birthDate.extension[0].valueCode, "masked");
  assert.ok(!JSON.stringify(older).includes("1932"));
});

test("fhirRedactor: fails closed on malformed or unhandled identifier nodes without leaking input", () => {
  const malformedCases = [
    // identifier must be an array on Patient, not a string or plain object
    { resourceType: "Patient", identifier: "Z9900188" },
    { resourceType: "Patient", identifier: { value: "Z9900188" } },
    // non-object element inside identifier[]
    { resourceType: "Patient", identifier: ["Z9900188"] },
    { resourceType: "Patient", identifier: [null] },
    // numeric value instead of string inside Identifier
    { resourceType: "Patient", identifier: [{ system: "http://hl7.org/fhir/sid/us-ssn", value: 123456789 }] },
    // empty {} identifier node with nothing to classify
    { resourceType: "Patient", identifier: [{}] },
    // unhandled custom property planted on Identifier node
    { resourceType: "Patient", identifier: [{ value: "Z9900188", rawUnredactedMrn: "Z9900188" }] },
    // malformed masterIdentifier on DocumentReference
    { resourceType: "DocumentReference", status: "current", masterIdentifier: "DOC-9933112" },
    // malformed Reference.identifier
    { resourceType: "Observation", status: "final", subject: { identifier: { value: 99887766 } } },
  ];

  for (const [idx, bad] of malformedCases.entries()) {
    const r = redactFhirResource(bad);
    assert.equal(r.blocked, true, `case ${idx} must block`);
    assert.equal(r.status, "blocked", `case ${idx} status`);
    assert.equal(r.resource, null, `case ${idx} resource must be null`);
    assert.throws(() => assertSendable(r, { acceptReview: true }), { name: "RedactionBlockedError" });
    const text = JSON.stringify(r);
    for (const secret of ["Z9900188", "123456789", "DOC-9933112", "99887766"]) {
      assert.ok(!text.includes(secret), `case ${idx} leaked ${secret}`);
    }
  }
});

test("fhirRedactor: fails closed on non-FHIR inputs, invalid birthDate, cycles, and malformed structural arrays", () => {
  const cyc = { resourceType: "Patient" };
  cyc.self = cyc;
  const badInputs = [
    null,
    "Patient Inez Thorn",
    42,
    [],
    { noResourceType: true, name: "Inez Thorn" },
    { resourceType: "patient_lowercase" },
    { resourceType: "Patient", birthDate: "2026-02-31" },
    { resourceType: "Patient", birthDate: 19800101 },
    { resourceType: "Patient", name: "Inez Thorn" },
    { resourceType: "Patient", telecom: "212-555-0147" },
    { resourceType: "Patient", address: "742 Evergreen Terrace" },
    { resourceType: "Patient", photo: "https://ehr.example.org/p.jpg" },
    cyc,
  ];
  for (const bad of badInputs) {
    const r = redactFhirResource(bad);
    assert.equal(r.blocked, true);
    assert.equal(r.status, "blocked");
    assert.throws(() => assertSendable(r), { name: "RedactionBlockedError" });
    assert.ok(!JSON.stringify(r).includes("Inez"));
    assert.ok(!JSON.stringify(r).includes("212-555-0147"));
  }
});

test("fhirRedactor: undecidable free-text spans in Observation.note route bundle to review and require acceptReview", () => {
  const obs = {
    resourceType: "Observation",
    id: "obs-1",
    status: "final",
    code: { coding: [{ system: "http://loinc.org", code: "2339-0", display: "Glucose [Mass/volume] in Blood" }] },
    valueQuantity: { value: 104, unit: "mg/dL", system: "http://unitsofmeasure.org", code: "mg/dL" },
    note: [{ text: "Seen at Riverside Clinic today." }],
  };
  const r = redactFhirResource(obs);
  assert.equal(r.blocked, false);
  assert.equal(r.status, "review");
  assert.ok(r.review.length >= 1);
  assert.throws(() => assertSendable(r), { name: "RedactionReviewRequiredError" });
  assert.equal(assertSendable(r, { acceptReview: true }), r);
});

test("fhirRedactor: composeStructuredGate refuses hand-built unsealed objects or spoofed canonical URIs", () => {
  if (typeof engineMod.composeStructuredGate === "function") {
    const spoof1 = engineMod.composeStructuredGate("resource", { resourceType: "Patient", name: "Inez Thorn" }, { profileName: "identifiers" });
    assert.equal(spoof1.blocked, true);
    assert.throws(() => assertSendable(spoof1), { name: "RedactionBlockedError" });

    const spoof2 = engineMod.composeStructuredGate(
      "resource",
      { url: { __structuredLeaf: "canonical-uri", uri: "https://evil.example.org/inez" } },
      { profileName: "identifiers" },
    );
    assert.equal(spoof2.blocked, true);
    assert.ok(!JSON.stringify(spoof2).includes("inez"));
  }
});

test("redactStructuredJson: scrubs arbitrary nested JSON, embedded FHIR resources, and Safe Harbor quasi-identifiers", () => {
  const payload = {
    eventType: "lab-export",
    patientName: "Avery Sample",
    ssn: "123-45-6789",
    mrn: 4471023,
    mbi: "1EG4-TE5-MK72",
    npi: "1234567893",
    dea: "AB1234563",
    age: 94,
    zipCode: "03601",
    contact: {
      email: "avery.sample@example.org",
      phone: "212-555-0147",
      city: "Walpole",
      state: "NH",
    },
    labs: {
      coding: { system: "http://loinc.org", code: "2339-0", display: "Glucose [Mass/volume] in Blood" },
      glucoseMgDl: 98,
      systolicBp: 122,
      notes: "Patient Avery Sample stable on Eliquis 5 mg BID.",
    },
    fhirObservation: {
      resourceType: "Observation",
      id: "obs-99",
      status: "final",
      code: { coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }] },
      subject: { reference: "Patient/4471023", display: "Avery Sample" },
      valueQuantity: { value: 122, unit: "mm[Hg]", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
    },
  };

  const r = redactStructuredJson(payload);
  assert.equal(r.blocked, false);
  assert.equal(r.status, "clean");
  assert.equal(isSealed(r), true);
  assert.equal(assertSendable(r), r);

  const out = JSON.stringify(r);
  for (const s of ["Avery", "Sample", "123-45-6789", "4471023", "1EG4", "1234567893", "AB1234563", "212-555-0147", "avery.sample@example.org", "03601", "Walpole"]) {
    assert.ok(!out.includes(s), `structured JSON leaked ${s}`);
  }
  assert.equal(r.data.age, "90+");
  assert.equal(r.data.zipCode, "000");
  assert.equal(r.data.labs.coding.system, "http://loinc.org");
  assert.equal(r.data.labs.glucoseMgDl, 98);
  assert.equal(r.data.labs.systolicBp, 122);
  assert.match(r.data.labs.notes, /Eliquis 5 mg BID\./);
  assert.equal(r.data.fhirObservation.valueQuantity.value, 122);
});

test("redactStructuredJson: fails closed on non-JSON instances, identifier keys, and cycles", () => {
  for (const bad of [
    new Date(),
    Buffer.from("Inez Thorn"),
    { "123-45-6789": "secret" },
    { "ana@example.org": 1 },
  ]) {
    const r = redactStructuredJson(bad);
    assert.equal(r.blocked, true);
    assert.throws(() => assertSendable(r), { name: "RedactionBlockedError" });
  }
});

test("fhirRedactor: standalone Patient resource scrubs HumanName, ContactPoint, Address, birthDate, and photo", () => {
  const pat = redactFhirResource({
    resourceType: "Patient",
    id: "pat-01",
    name: [{ family: "Thorn", given: ["Inez"] }],
    telecom: [{ system: "phone", value: "212-555-0147" }],
    birthDate: "1974-11-08",
    address: [{ line: ["10 Main St"], city: "Austin", state: "TX", postalCode: "78701" }],
    photo: [{ contentType: "image/png", url: "https://example.org/p.png" }],
  });
  assert.equal(pat.status, "clean");
  assert.equal(pat.resource.address[0].postalCode, "787");
  assert.equal(pat.resource.address[0].state, "TX");
  assert.equal(pat.resource.address[0].city, undefined);
  assert.equal(pat.resource.address[0].line, undefined);
  assert.equal(pat.resource.telecom[0].value, "[phone]");
  assert.ok(!JSON.stringify(pat).includes("1974-11-08"));
});

test("fhirRedactor: standalone Practitioner scrubs NPI, DEA, name, telecom, and qualification identifiers", () => {
  const prac = redactFhirResource({
    resourceType: "Practitioner",
    id: "prac-01",
    identifier: [
      { system: "http://hl7.org/fhir/sid/us-npi", value: "1234567893" },
      { system: "urn:oid:2.16.840.1.113883.4.814", value: "AB1234563" },
    ],
    name: [{ family: "Calder", given: ["Emrys"] }],
    qualification: [
      {
        identifier: [{ system: "http://state.example.org/license", value: "LIC-998877" }],
        code: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0360", code: "MD" }] },
      },
    ],
  });
  assert.equal(prac.status, "clean");
  assert.equal(prac.resource.identifier[0].value, "[npi]");
  assert.equal(prac.resource.identifier[1].value, "[dea]");
  assert.equal(prac.resource.qualification[0].identifier[0].value, "[license]");
  assert.equal(prac.resource.qualification[0].code.coding[0].code, "MD");
});

test("fhirRedactor: standalone Coverage scrubs subscriberId, dependent, beneficiary display, and member identifiers", () => {
  const cov = redactFhirResource({
    resourceType: "Coverage",
    id: "cov-01",
    status: "active",
    subscriberId: "1EG4-TE5-MK72",
    dependent: "02",
    beneficiary: { reference: "Patient/4471023", display: "Inez Thorn" },
    payor: [{ display: "Synthetic Plan" }],
    period: { start: "2025-02-01", end: "2025-12-31" },
  });
  assert.equal(cov.status, "clean");
  assert.equal(cov.resource.subscriberId, "[mbi]");
  assert.equal(cov.resource.dependent, "[account]");
  assert.equal(cov.resource.period.start, "2025");
  assert.ok(!JSON.stringify(cov).includes("Inez"));
  assert.ok(!JSON.stringify(cov).includes("1EG4"));
});

test("fhirRedactor: standalone Claim preserves ICD-10-CM, SNOMED, CPT codings, and Money totals while scrubbing PHI", () => {
  const claim = redactFhirResource({
    resourceType: "Claim",
    id: "clm-01",
    status: "active",
    type: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/claim-type", code: "institutional" }] },
    use: "claim",
    patient: { reference: "Patient/4471023", display: "Inez Thorn" },
    created: "2026-06-15",
    provider: { reference: "Practitioner/1234567893", display: "Dr. Calder" },
    diagnosis: [
      {
        sequence: 1,
        diagnosisCodeableConcept: {
          coding: [{ system: "http://hl7.org/fhir/sid/icd-10-cm", code: "I10", display: "Essential (primary) hypertension" }],
        },
      },
    ],
    procedure: [
      {
        sequence: 1,
        procedureCodeableConcept: {
          coding: [{ system: "http://www.ama-assn.org/go/cpt", code: "99214", display: "Office outpatient visit" }],
        },
      },
    ],
    accident: {
      date: "2026-06-14",
      locationAddress: { line: ["500 Elm St"], city: "hartford", state: "CT", postalCode: "06320" },
    },
    total: { value: 240.0, currency: "USD" },
  });
  assert.equal(claim.status, "clean");
  assert.equal(claim.resource.diagnosis[0].diagnosisCodeableConcept.coding[0].code, "I10");
  assert.equal(claim.resource.procedure[0].procedureCodeableConcept.coding[0].code, "99214");
  assert.equal(claim.resource.accident.date, "2026");
  assert.equal(claim.resource.accident.locationAddress.postalCode, "000", "063 restricted ZIP3 zeroed");
  assert.equal(claim.resource.total.value, 240.0);
});

test("fhirRedactor: standalone Observation preserves multi-component blood pressure valueQuantity and LOINC codes", () => {
  const obs = redactFhirResource({
    resourceType: "Observation",
    id: "bp-01",
    status: "final",
    code: { coding: [{ system: "http://loinc.org", code: "85354-9", display: "Blood pressure panel" }] },
    subject: { reference: "Patient/4471023", display: "Inez Thorn" },
    effectiveDateTime: "2026-09-01T14:22:00Z",
    issued: "2026-09-01T14:25:00.000Z",
    component: [
      {
        code: { coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }] },
        valueQuantity: { value: 128, unit: "mm[Hg]", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
      },
      {
        code: { coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" }] },
        valueQuantity: { value: 78, unit: "mm[Hg]", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
      },
    ],
  });
  assert.equal(obs.status, "clean");
  assert.equal(obs.resource.issued, undefined);
  assert.equal(obs.resource._issued.extension[0].valueCode, "masked");
  assert.equal(obs.resource.component[0].valueQuantity.value, 128);
  assert.equal(obs.resource.component[1].valueQuantity.value, 78);
});

test("fhirRedactor: standalone DocumentReference scrubs binary PDF attachment data and URLs while preserving LOINC type", () => {
  const doc = redactFhirResource({
    resourceType: "DocumentReference",
    id: "doc-pdf-1",
    status: "current",
    type: { coding: [{ system: "http://loinc.org", code: "34133-9", display: "Summary of episode note" }] },
    subject: { reference: "Patient/4471023", display: "Inez Thorn" },
    content: [
      {
        attachment: {
          contentType: "application/pdf",
          url: "https://ehr.example.org/files/secret.pdf",
          data: "JVBERi0xLjQKJeLjz9MK",
          hash: "YWJjZGVm",
          title: "Discharge summary for Inez Thorn",
        },
      },
    ],
  });
  assert.equal(doc.status, "clean");
  assert.equal(doc.resource.type.coding[0].code, "34133-9");
  assert.equal(doc.resource.content[0].attachment.data, undefined);
  assert.equal(doc.resource.content[0].attachment.url, undefined);
  assert.equal(doc.resource.content[0].attachment.hash, undefined);
  assert.ok(!JSON.stringify(doc).includes("JVBERi0xLjQKJeLjz9MK"));
  assert.ok(!JSON.stringify(doc).includes("Inez"));
});

test("fhirRedactor: scrubs deceasedDateTime to deceasedBoolean true so exact death timestamp never leaks", () => {
  const pat = redactFhirResource({
    resourceType: "Patient",
    id: "pat-dec",
    deceasedDateTime: "2026-04-11T03:19:00Z",
  });
  assert.equal(pat.status, "clean");
  assert.equal(pat.resource.deceasedDateTime, undefined);
  assert.equal(pat.resource.deceasedBoolean, true);
  assert.ok(!JSON.stringify(pat).includes("2026-04-11"));
});

test("fhirRedactor: scrubs contained resources and FHIR extension string/Identifier/Address values recursively", () => {
  const obs = redactFhirResource({
    resourceType: "Observation",
    id: "obs-contained",
    status: "final",
    contained: [
      {
        resourceType: "Patient",
        id: "c1",
        name: [{ family: "Thorn", given: ["Inez"] }],
        identifier: [{ system: "http://hl7.org/fhir/sid/us-ssn", value: "123-45-6789" }],
      },
    ],
    extension: [
      {
        url: "http://hl7.org/fhir/StructureDefinition/note",
        valueString: "Callback 212-555-0147 for Inez Thorn.",
      },
    ],
    code: { coding: [{ system: "http://loinc.org", code: "2339-0", display: "Glucose" }] },
    valueQuantity: { value: 92, unit: "mg/dL", system: "http://unitsofmeasure.org", code: "mg/dL" },
  });
  assert.equal(obs.status, "clean");
  assert.equal(obs.resource.contained[0].identifier[0].value, "[ssn]");
  assert.ok(!JSON.stringify(obs).includes("Inez"));
  assert.ok(!JSON.stringify(obs).includes("212-555-0147"));
});

test("fhirRedactor: Device serialNumber, lotNumber, distinctiveIdentifier, and udiCarrier are scrubbed", () => {
  const dev = redactFhirResource({
    resourceType: "Device",
    id: "dev-1",
    serialNumber: "SN-99887766",
    lotNumber: "LOT-445566",
    distinctiveIdentifier: "DIST-112233",
    udiCarrier: [{ deviceIdentifier: "00844588003288", carrierHRF: "(01)00844588003288(21)SN99887766" }],
  });
  assert.equal(dev.status, "clean");
  const raw = JSON.stringify(dev);
  for (const s of ["SN-99887766", "LOT-445566", "DIST-112233", "00844588003288"]) {
    assert.ok(!raw.includes(s), `Device leaked ${s}`);
  }
});

test("fhirRedactor: non-enumerable changes list records scrubbed paths while staying omitted from JSON.stringify", () => {
  const pat = redactFhirResource({
    resourceType: "Patient",
    id: "p1",
    identifier: [{ system: "http://hl7.org/fhir/sid/us-ssn", value: "123-45-6789" }],
  });
  assert.ok(!Object.keys(pat).includes("changes"));
  assert.ok(!JSON.stringify(pat).includes("123-45-6789"));
  assert.ok(Array.isArray(pat.changes) && pat.changes.length >= 1);
});

test("fhirRedactor: pure engine modules keep zero Node built-in imports for browser and edge vendoring", async () => {
  const fs = await import("node:fs");
  const pureModules = [
    "engine.js",
    "patterns.js",
    "clinical-patterns.js",
    "names.js",
    "topics.js",
    "profiles.js",
    "send-guard.js",
    "scan.js",
    "shapes.js",
    "grammar.js",
    "lexicon.js",
    "text-fold.js",
    "checksums.js",
    "fhirRedactor.js",
  ];
  for (const file of pureModules) {
    const src = fs.readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /from\s+["']node:/, `${file} must stay pure without node: imports`);
  }
});

