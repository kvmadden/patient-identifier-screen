// Capture the showcase page at three viewports for review and for the README.
// Synthetic-only: the page runs the local engine on one fictional note.
//
// Playwright is not an app dependency. Use a copy already on the machine, for
// example: NODE_PATH=<folder holding node_modules/playwright> node scripts/capture-showcase.mjs
// The script uses the same local static server as `npm run demo` (docs/ only,
// loopback, a free port), writes viewport PNGs at device scale 2 to
// docs/showcase/media/, and fails if any viewport scrolls in either direction or
// any visible page clips its text. The showcase is meant to fit one screen.
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const OUT = fileURLToPath(new URL('../docs/showcase/media/', import.meta.url))

const SHOTS = [
  { name: 'showcase-1600x1000@2x.png', width: 1600, height: 1000, fullPage: false },
  { name: 'showcase-1440x900@2x.png', width: 1440, height: 900, fullPage: false },
  { name: 'showcase-390x844@2x.png', width: 390, height: 844, fullPage: false },
]

function startServer() {
  const child = spawn(process.execPath, ['scripts/serve-demo.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return new Promise((resolve, reject) => {
    let out = ''
    const timer = setTimeout(() => reject(new Error('Static server did not start: ' + out)), 10000)
    child.stdout.on('data', (chunk) => {
      out += chunk
      const m = out.match(/(http:\/\/127\.0\.0\.1:\d+)/)
      if (m) { clearTimeout(timer); resolve({ child, url: m[1] }) }
    })
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error('Static server exited ' + code)) })
  })
}

mkdirSync(OUT, { recursive: true })
const { child, url } = await startServer()
const browser = await chromium.launch()
let failed = false
try {
  for (const shot of SHOTS) {
    const context = await browser.newContext({ viewport: { width: shot.width, height: shot.height }, deviceScaleFactor: 2 })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(url + '/showcase/index.html', { waitUntil: 'networkidle' })
    await page.waitForFunction(() => ['clean', 'review', 'blocked'].includes(document.body.dataset.status))
    await page.evaluate(() => document.fonts.ready)
    const m = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      scrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
      clipped: [...document.querySelectorAll('.doc, .sheet, .evidence')].filter((d) => d.offsetParent && d.scrollHeight > d.clientHeight + 1).map((d) => d.id || d.className),
      status: document.body.dataset.status,
    }))
    const sideways = m.scrollWidth > m.innerWidth
    const tall = m.scrollHeight > m.innerHeight
    if (sideways || tall || m.clipped.length || errors.length) failed = true
    await page.screenshot({ path: OUT + shot.name, fullPage: shot.fullPage })
    console.log(`${shot.name}  status=${m.status}  scrollWidth=${m.scrollWidth} innerWidth=${m.innerWidth} scrollHeight=${m.scrollHeight} innerHeight=${m.innerHeight}${sideways ? '  SIDEWAYS SCROLL' : ''}${tall ? '  VERTICAL SCROLL' : ''}${m.clipped.length ? '  CLIPPED ' + m.clipped.join(',') : ''}${errors.length ? '  ERRORS ' + errors.join(' | ') : ''}`)
    await context.close()
  }
} finally {
  await browser.close()
  child.kill()
}
if (failed) {
  console.error('Capture failed: scrolling, clipped text or page errors.')
  process.exit(1)
}
