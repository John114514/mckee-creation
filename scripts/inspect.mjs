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
await shot('inspect-01-workbench.png')

await page.locator('[data-node-type="act"][data-node-id="v1-main-qi"]').click()
await page.locator('[data-node-type="segment"][data-node-id="v1-main-qi-seg-1"]').click()
await page.locator('[data-node-type="scene"][data-node-id="v1-qi-s1"]').click()
await page.locator('[data-node-type="sceneDraft"][data-node-id="v1-qi-s1"]').click()
await page.waitForSelector('.doc-editor[data-doc-type="sceneDraft"]', { timeout: 8000 })
await shot('inspect-02-scene-draft.png')
console.log(
  'panes after draft:',
  await page.locator('.context-pane-title').allTextContents(),
)

await page.locator('[data-node-type="sceneOutline"][data-node-id="v1-qi-s1"]').click()
await page.waitForSelector('.doc-editor[data-doc-type="sceneOutline"]', { timeout: 8000 })
await shot('inspect-03-scene-outline.png')
console.log(
  'panes after outline:',
  await page.locator('.context-pane-title').allTextContents(),
)

await page.locator('[data-node-type="bookOutline"]').click()
await page.waitForSelector('.doc-editor[data-doc-type="bookOutline"]', { timeout: 8000 })
await shot('inspect-04-book-outline.png')

await page.locator('[data-node-type="volumeOutline"][data-node-id="v1"]').click()
await page.waitForSelector('.doc-editor[data-doc-type="volumeOutline"]', { timeout: 8000 })
await shot('inspect-05-volume-outline.png')

await page.locator('.wb-left-head .segmented button', { hasText: '章' }).click()
await page.waitForSelector('[data-node-type="chapterVolume"]', { timeout: 8000 })
await shot('inspect-06-chapters.png')

await page.getByRole('button', { name: '剧情线', exact: true }).click()
await page.waitForSelector('.timeline-canvas', { timeout: 8000 })
await shot('inspect-07-timeline.png')
console.log(
  'timeline scene blocks:',
  await page.locator('.timeline-scene').count(),
)

console.log(JSON.stringify({ errors }, null, 2))
await browser.close()