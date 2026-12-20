import { chromium } from 'playwright-core'
import { getEditorText, setEditorText } from './editor-helpers.mjs'

const executablePath =
  process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'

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

async function ensureSegment(segmentId, actId) {
  if (
    (await page
      .locator(`[data-node-type="segment"][data-node-id="${segmentId}"]`)
      .count()) === 0
  ) {
    await page
      .locator(`[data-node-type="act"][data-node-id="${actId}"]`)
      .click()
  }
}

await page.goto('http://127.0.0.1:5173', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=书总大纲', { timeout: 20000 })
await ensureSegment('v1-main-qi-seg-2', 'v1-main-qi')

// 新增场景：打开场景大纲文档
await page
  .locator('[data-node-type="segment"][data-node-id="v1-main-qi-seg-2"] .tree-mini-btn')
  .click()
await page.waitForSelector('.doc-editor[data-doc-type="sceneOutline"]', {
  timeout: 8000,
})
await page.locator('.doc-title-input').fill('冒烟测试场景')
await setEditorText(page, '冒烟场景大纲。')
await page.waitForSelector('text=冒烟测试场景', { timeout: 8000 })
const sceneRow = page.locator('.tree-row', { hasText: '冒烟测试场景' }).first()
const sceneId = await sceneRow.getAttribute('data-node-id')
if (!sceneId) errors.push('new scene id missing')
console.log('ok: add scene + scene outline doc')

// 新增章：卷行 +章
await page.locator('.wb-left-head .segmented button', { hasText: '章' }).click()
await page.waitForSelector('[data-node-type="chapterVolume"]', { timeout: 8000 })
await page
  .locator('[data-node-type="chapterVolume"][data-node-id="v1"] .tree-mini-btn')
  .click()
await page.waitForSelector('.doc-editor[data-doc-type="chapter"]', {
  timeout: 8000,
})
const newChapterTitle = await page.locator('.doc-title-input').inputValue()
if (!newChapterTitle.includes('第 4 章')) {
  errors.push(`new chapter title: ${newChapterTitle}`)
}
console.log('ok: add chapter to volume')

// 编辑第 2 章正文
await page.locator('[data-node-type="chapter"][data-node-id="v1-ch2"]').click()
await page.waitForSelector('.doc-editor[data-doc-type="chapter"]', {
  timeout: 8000,
})
const original = await getEditorText(page)
await setEditorText(page, `${original}\n\n冒烟正文。`)
await page.waitForTimeout(300)
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForSelector('[data-node-type="chapterVolume"]', { timeout: 20000 })
const persisted = await getEditorText(page)
if (!persisted.includes('冒烟正文。')) {
  errors.push('chapter text lost after reload')
}
console.log('ok: chapter text + reload persistence')

// 回到结构：新增场景与大纲仍在
await page.locator('.wb-left-head .segmented button', { hasText: '结构' }).click()
await ensureSegment('v1-main-qi-seg-2', 'v1-main-qi')
const segmentRow = page.locator(
  '[data-node-type="segment"][data-node-id="v1-main-qi-seg-2"]',
)
if ((await segmentRow.locator('.tree-chevron').getAttribute('aria-label')) === '展开') {
  await segmentRow.click()
}
await page.waitForSelector('text=冒烟测试场景', { timeout: 8000 })
const persistedRow = page
  .locator('.tree-row', { hasText: '冒烟测试场景' })
  .first()
const persistedSceneId = await persistedRow.getAttribute('data-node-id')
if (!persistedSceneId) errors.push('persisted scene id missing')
await page
  .locator(`[data-node-type="scene"][data-node-id="${persistedSceneId}"]`)
  .click()
await page
  .locator(
    `[data-node-type="sceneOutline"][data-node-id="${persistedSceneId}"]`,
  )
  .click()
await page.waitForSelector('.doc-editor[data-doc-type="sceneOutline"]', {
  timeout: 8000,
})
const outlineText = await getEditorText(page)
if (!outlineText.includes('冒烟场景大纲')) {
  errors.push('scene outline lost after reload')
}
console.log('ok: scene + outline persistence')

console.log(JSON.stringify({ errors }, null, 2))
await browser.close()