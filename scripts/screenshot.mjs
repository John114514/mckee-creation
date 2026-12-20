import { chromium } from 'playwright-core'
import fs from 'node:fs'
import path from 'node:path'

const executablePath =
  process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const outDir = path.resolve('screenshots')
fs.mkdirSync(outDir, { recursive: true })
for (const file of fs.readdirSync(outDir)) {
  if (file.endsWith('.png')) fs.unlinkSync(path.join(outDir, file))
}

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
  await page.waitForTimeout(350)
  await page.screenshot({ path: path.join(outDir, name) })
  console.log(`shot ${name}`)
}

async function ensureSceneTree(sceneId, segmentId, actId) {
  if (
    (await page
      .locator(`[data-node-type="segment"][data-node-id="${segmentId}"]`)
      .count()) === 0
  ) {
    await page
      .locator(`[data-node-type="act"][data-node-id="${actId}"]`)
      .click()
  }
  if (
    (await page
      .locator(`[data-node-type="scene"][data-node-id="${sceneId}"]`)
      .count()) === 0
  ) {
    await page
      .locator(`[data-node-type="segment"][data-node-id="${segmentId}"]`)
      .click()
  }
  if (
    (await page
      .locator(`[data-node-type="sceneOutline"][data-node-id="${sceneId}"]`)
      .count()) === 0
  ) {
    await page.locator(`[data-node-type="scene"][data-node-id="${sceneId}"]`).click()
  }
}

await page.goto('http://127.0.0.1:5173', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=书总大纲', { timeout: 20000 })
await shot('01-workbench-tree.png')

await ensureSceneTree('v1-qi-s2', 'v1-main-qi-seg-2', 'v1-main-qi')

await page
  .locator('[data-node-type="scene"][data-node-id="v1-qi-s2"] .tree-mini-btn')
  .click()
await page.waitForSelector('.drawer', { timeout: 8000 })
await shot('02-scene-card.png')
await page.locator('.drawer .icon-btn').click()

await page
  .locator('[data-node-type="sceneDraft"][data-node-id="v1-qi-s2"]')
  .click()
await page.waitForSelector('.doc-editor[data-doc-type="sceneDraft"]', {
  timeout: 8000,
})
await shot('03-scene-draft.png')

await page
  .locator('[data-node-type="sceneOutline"][data-node-id="v1-qi-s2"]')
  .click()
await page.waitForSelector('.doc-editor[data-doc-type="sceneOutline"]', {
  timeout: 8000,
})
await shot('04-scene-outline.png')

await page.locator('[data-node-type="bookOutline"]').click()
await page.waitForSelector('.doc-editor[data-doc-type="bookOutline"]', {
  timeout: 8000,
})
await shot('05-book-outline.png')

await page
  .locator('[data-node-type="volumeOutline"][data-node-id="v1"]')
  .click()
await page.waitForSelector('.doc-editor[data-doc-type="volumeOutline"]', {
  timeout: 8000,
})
await shot('06-volume-outline.png')

await page.locator('.wb-left-head .segmented button', { hasText: '章' }).click()
await page.waitForSelector('[data-node-type="chapterVolume"]', { timeout: 8000 })
await page.locator('[data-node-type="chapter"][data-node-id="v1-ch2"]').click()
await page.waitForSelector('.doc-editor[data-doc-type="chapter"]', {
  timeout: 8000,
})
await shot('07-chapter-tree.png')

await page.getByRole('button', { name: '剧情线', exact: true }).click()
await page.waitForSelector('.timeline-canvas', { timeout: 8000 })
await shot('08-timeline.png')

await page.locator('.timeline-scroll').evaluate((element) => {
  element.scrollLeft = element.scrollWidth
})
await shot('09-timeline-end.png')

await page.getByRole('button', { name: '设定', exact: true }).click()
await page.waitForSelector('.settings-tabs', { timeout: 8000 })
await shot('10-settings.png')

await page.getByRole('button', { name: '关系网', exact: true }).click()
await page.waitForSelector('.network-svg', { timeout: 8000 })
await page.waitForTimeout(400)
await shot('11-network-v1.png')

await page
  .locator('.network-toolbar .volume-switch button')
  .filter({ hasText: '第二卷' })
  .click()
await page.waitForTimeout(400)
await shot('12-network-v2.png')

await page
  .locator('.network-toolbar .volume-switch button')
  .filter({ hasText: '第三卷' })
  .click()
await page.waitForTimeout(400)
await shot('13-network-v3.png')

await page.locator('.network-change-more').click()
await page.waitForTimeout(250)
await shot('14-network-v3-changes.png')

await page.getByRole('button', { name: '书架', exact: true }).click()
await page.waitForSelector('text=雾港纪事', { timeout: 8000 })
await shot('15-shelf.png')

console.log(JSON.stringify({ errors }, null, 2))
await browser.close()