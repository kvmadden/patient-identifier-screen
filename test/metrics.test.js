import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { renderMetrics } from '../scripts/build-metrics.mjs'

const published = JSON.parse(fs.readFileSync(new URL('../docs/metrics.json', import.meta.url), 'utf8'))

test('docs/metrics.json is generated from the scored blind run', () => {
  assert.equal(fs.readFileSync(new URL('../docs/metrics.json', import.meta.url), 'utf8'), renderMetrics())
})

test('published metrics carry the blind headline numbers other apps quote', () => {
  assert.equal(published.documents, 132)
  assert.equal(published.gate.identifiers, 2577)
  assert.equal(published.gate.leftInClean, 12)
  assert.equal(published.gate.removed, 2037)
  assert.equal(published.gate.reviewDocuments, 120)
  assert.equal(published.gate.clinicalSpansIntact, 9142)
  assert.equal(published.gate.clinicalSpans, 9198)
  assert.equal(published.presidio.leftInClean, 701)
  assert.equal(published.gate.identifiers, published.presidio.identifiers)
})
