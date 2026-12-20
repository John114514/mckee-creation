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

await page.goto('http://127.0.0.1:5173', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=书总大纲', { timeout: 20000 })

// 展开起 / 场段2 / 码头问话，检查标签
await page.locator('[data-node-type="act"][data-node-id="v1-main-qi"]').click()
await page.locator('[data-node-type="segment"][data-node-id="v1-main-qi-seg-2"]').click()
await page.locator('[data-node-type="scene"][data-node-id="v1-qi-s2"]').click()
await shot('inspect2-01-tree-tags.png')
console.log(
  'tree scene text:',
  await page
    .locator('[data-node-type="scene"][data-node-id="v1-qi-s2"]')
    .innerText(),
)

// 场景卡
await page
  .locator('[data-node-type="scene"][data-node-id="v1-qi-s2"] .tree-mini-btn')
  .click()
await page.waitForSelector('.drawer', { timeout: 8000 })
await shot('inspect2-02-scene-card.png')
console.log('tabs in scene card:', await page.locator('.drawer .tabs').count())
console.log(
  'drawer buttons:',
  await page.locator('.drawer .drawer-doc-actions button').allTextContents(),
)
await page.getByRole('button', { name: '打开场景大纲', exact: true }).click()
await page.waitForSelector('.doc-editor[data-doc-type="sceneOutline"]', {
  timeout: 8000,
})
console.log('opened outline from card')

// 章模式：卷 → 章
await page.locator('.wb-left-head .segmented button', { hasText: '章' }).click()
await page.waitForSelector('[data-node-type="chapterVolume"]', { timeout: 8000 })
await page.locator('[data-node-type="chapter"][data-node-id="v1-ch2"]').click()
await page.waitForSelector('.doc-editor[data-doc-type="chapter"]', { timeout: 8000 })
await shot('inspect2-03-chapter-tree.png')

// 剧情线图例高亮
await page.getByRole('button', { name: '剧情线', exact: true }).click()
await page.waitForSelector('.timeline-canvas', { timeout: 8000 })
await page.locator('.timeline-legend-item').first().click()
await shot('inspect2-04-timeline-highlight.png')
console.log(
  'dimmed scenes:',
  await page.locator('.timeline-scene.dimmed').count(),
)
console.log(
  'scene blocks:',
  await page.locator('.timeline-scene').count(),
)

console.log(JSON.stringify({ errors }, null, 2))
await browser.close()