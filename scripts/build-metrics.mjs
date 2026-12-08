// Publishes the blind held-out headline numbers as docs/metrics.json, so other apps
// read them from this repo at a pinned tag instead of copying them by hand.
//
//   node scripts/build-metrics.mjs           write docs/metrics.json
//   node scripts/build-metrics.mjs --check   fail if docs/metrics.json is stale
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

export const SCORED_RUN = 'fresh-test/v1/results/scored-2d2011ff449da01b.json'
const OUT = 'docs/metrics.json'

export function buildMetrics(scored) {
  const engine = (id) => {
    const found = scored.engines.find((e) => e.id === id)
    if (!found) throw new Error(`scored run has no ${id} engine`)
    return found.score.overall.counts
  }
  const gate = engine('gate-empty')
  const presidio = engine('presidio')
  return {
    schemaVersion: 1,
    note: 'Blind held-out run on synthetic notes, scored once. Counts only. Not HIPAA de-identification.',
    source: SCORED_RUN,
    documents: scored.set.documents,
    setHash: scored.set.setHash,
    scoredAt: scored.run.at,
    scorerCommit: scored.run.scorer.commit,
    gateVersion: scored.run.gate,
    gate: {
      engine: 'gate-empty',
      identifiers: gate.mentions,
      removed: gate.removed,
      leftInClean: gate.leftInClean,
      leftInReview: gate.leftInReview,
      reviewDocuments: gate.review,
      cleanDocuments: gate.clean,
      cleanDocumentsWithLeak: gate.cleanWithLeak,
      clinicalSpans: gate.keep,
      clinicalSpansIntact: gate.keepIntact,
    },
    presidio: {
      engine: 'presidio',
      identifiers: presidio.mentions,
      removed: presidio.removed,
      leftInClean: presidio.leftInClean,
      clinicalSpans: presidio.keep,
      clinicalSpansIntact: presidio.keepIntact,
    },
  }
}

export function renderMetrics(root = new URL('../', import.meta.url)) {
  const scored = JSON.parse(fs.readFileSync(new URL(SCORED_RUN, root), 'utf8'))
  return JSON.stringify(buildMetrics(scored), null, 2) + '\n'
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = new URL('../', import.meta.url)
  const want = renderMetrics(root)
  const target = new URL(OUT, root)
  if (process.argv.includes('--check')) {
    const have = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : ''
    if (have !== want) {
      console.error(`${OUT} is stale. Run: node scripts/build-metrics.mjs`)
      process.exit(1)
    }
    console.log(`${OUT} matches ${SCORED_RUN}`)
  } else {
    fs.writeFileSync(target, want)
    console.log(`wrote ${OUT}`)
  }
}
