import { chromium } from 'playwright-core'
import fs from 'node:fs'
import path from 'node:path'

const executablePath =
  process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const outDir = path.resolve('screenshots')
fs.mkdirSync(outDir, { recursive: true })

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
})
const page = await context.newPage()
const errors = []
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(`console: ${message.text()}`)
})
page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))

async function shot(name) {
  await page.waitForTimeout(400)
  await page.screenshot({ path: path.join(outDir, name) })
  console.log(`shot ${name}`)
}

await page.goto('http://127.0.0.1:5173', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=书总大纲', { timeout: 20000 })
await page.getByRole('button', { name: '剧情线', exact: true }).click()
await page.waitForSelector('.timeline-canvas', { timeout: 8000 })
await shot('inspect-v05-01.png')

const counts = {
  scenes: await page.locator('.timeline-scene').count(),
  threadRows: await page.locator('.timeline-thread-row').count(),
  labels: await page.locator('.timeline-label-row.thread').allTextContents(),
  markers: await page.locator('.timeline-thread-marker').count(),
  recall: await page.locator('.timeline-recall-marker').count(),
  free: await page.locator('.timeline-free, .timeline-act.timeline-free').count(),
  freeScene: await page.locator('[data-scene-id="v2-free-1"]').count(),
}
console.log(JSON.stringify(counts, null, 2))

const firstThreadLabel = page.locator('.timeline-label-row.thread').first()
await firstThreadLabel.click()
await shot('inspect-v05-02-highlight.png')
console.log(
  'dimmed:',
  await page.locator('.timeline-scene.dimmed').count(),
)
console.log(
  'recall box:',
  await page.locator('.timeline-recall-marker').boundingBox(),
)
console.log(
  'first scene box:',
  await page.locator('[data-scene-id="v1-qi-s1"]').boundingBox(),
)

await page.locator('.timeline-recall-marker').click()
await page.waitForSelector('.drawer', { timeout: 8000 })
console.log('recall marker opens scene card')
await page.locator('.drawer .icon-btn').click()

// 第二卷：不含游离区
await page
  .locator('.volume-switch.inline button', { hasText: '第二卷' })
  .click()
await page.waitForTimeout(300)
const v2 = {
  scenes: await page.locator('.timeline-scene').count(),
  threadRows: await page.locator('.timeline-thread-row').count(),
  labels: await page.locator('.timeline-label-row.thread').allTextContents(),
  freeScene: await page.locator('[data-scene-id="v2-free-1"]').count(),
}
console.log(JSON.stringify(v2, null, 2))
await shot('inspect-v05-03-v2.png')

console.log(JSON.stringify({ errors }, null, 2))
await browser.close()