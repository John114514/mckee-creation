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
  await page.waitForTimeout(350)
  await page.screenshot({ path: path.join(outDir, name) })
  console.log(`shot ${name}`)
}

async function ensureScene(sceneId, segmentId, actId) {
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
await ensureScene('v1-qi-s2', 'v1-main-qi-seg-2', 'v1-main-qi')

await page
  .locator('[data-node-type="sceneOutline"][data-node-id="v1-qi-s2"]')
  .click()
await page.waitForSelector('.doc-editor[data-doc-type="sceneOutline"]', {
  timeout: 8000,
})
await shot('inspect-v06-01-outline.png')
console.log(
  'chips:',
  await page.locator('.doc-version-chip').allTextContents(),
)
console.log(
  'active:',
  await page.locator('.doc-version-chip.active').textContent(),
)
console.log('text:', (await page.locator('.doc-textarea').inputValue()).slice(0, 60))
console.log(
  'tree outline row:',
  await page
    .locator('[data-node-type="sceneOutline"][data-node-id="v1-qi-s2"]')
    .innerText(),
)

await page.locator('.doc-version-chip', { hasText: 'V1' }).click()
await page.waitForTimeout(200)
console.log('V1 text:', (await page.locator('.doc-textarea').inputValue()).slice(0, 50))
await page.locator('.doc-version-chip', { hasText: 'V2' }).click()
await page.waitForTimeout(200)

await page
  .locator('[data-node-type="sceneDraft"][data-node-id="v1-qi-s2"]')
  .click()
await page.waitForSelector('.doc-editor[data-doc-type="sceneDraft"]', {
  timeout: 8000,
})
await shot('inspect-v06-02-draft.png')
console.log('banner:', await page.locator('.doc-banner').innerText())
console.log(
  'select:',
  await page.locator('.doc-version-row.compact select').inputValue(),
)
console.log(
  'draft text:',
  (await page.locator('.doc-textarea').inputValue()).slice(0, 50),
)

await page.getByRole('button', { name: '标记已复核', exact: true }).click()
await page.waitForTimeout(200)
console.log('banner after reconcile:', await page.locator('.doc-banner').count())
console.log(
  'select after reconcile:',
  await page.locator('.doc-version-row.compact select').inputValue(),
)

await page
  .locator('.doc-version-row.compact select')
  .selectOption({ label: 'V1' })
await page.waitForTimeout(200)
console.log('banner after switch:', await page.locator('.doc-banner').innerText())
await shot('inspect-v06-03-stale.png')

await page.getByRole('button', { name: '管理版本', exact: true }).click()
await page.waitForSelector('.doc-editor[data-doc-type="sceneOutline"]', {
  timeout: 8000,
})
await page.getByRole('button', { name: '+ 空版本', exact: true }).click()
await page.waitForTimeout(200)
console.log(
  'chips after add:',
  await page.locator('.doc-version-chip').allTextContents(),
)
console.log(
  'active after add:',
  await page.locator('.doc-version-chip.active').textContent(),
)
await page.locator('.doc-textarea').fill('V3 的空版本大纲。')
await page.waitForTimeout(200)
await shot('inspect-v06-04-version-bar.png')

page.once('dialog', (dialog) => dialog.accept('备选三'))
await page.getByRole('button', { name: '重命名', exact: true }).click()
await page.waitForTimeout(200)
console.log(
  'chips after rename:',
  await page.locator('.doc-version-chip').allTextContents(),
)

console.log(JSON.stringify({ errors }, null, 2))
await browser.close()