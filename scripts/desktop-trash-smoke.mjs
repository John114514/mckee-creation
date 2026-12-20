import { chromium } from 'playwright-core'
import { selectLeftPanel } from './editor-helpers.mjs'

// 桌面回收站冒烟：删除场景 → 回收站 → 恢复 → 结构/正文重建。
// 需要 release 应用（CDP 9222）与 MCKEE_BENCH_LIBRARY 小项目。

const cdpUrl = process.env.CDP_URL || 'http://127.0.0.1:9222'
const libraryPath = process.env.MCKEE_BENCH_LIBRARY
if (!libraryPath) {
  console.error('请设置 MCKEE_BENCH_LIBRARY 指向已生成的小项目 .plotloom')
  process.exit(1)
}

const browser = await chromium.connectOverCDP(cdpUrl)
const context = browser.contexts()[0]
if (!context) throw new Error('CDP 没有可用 context')
const page =
  context.pages().find((item) => /tauri\.localhost|tauri:\/\//.test(item.url())) ??
  context.pages()[0]
if (!page) throw new Error('CDP 没有可用页面')

const errors = []
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(`console: ${message.text()}`)
})
page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))

await page.waitForSelector('.app', { timeout: 20000 })
const previousRecent = await page.evaluate((path) => {
  const previous = localStorage.getItem('mckee-recent-project')
  localStorage.setItem('mckee-recent-project', path)
  localStorage.removeItem('mckee-project-positions')
  return previous
}, libraryPath)

await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForSelector('.app', { timeout: 20000 })
await page.waitForSelector('[data-project-action="recent"]', { timeout: 20000 })
await page.locator('[data-project-action="recent"]').click()
await page.waitForSelector('[data-project-action="close"]', { timeout: 60000 })
await page.waitForSelector('.wb-tree', { timeout: 60000 })
await selectLeftPanel(page, '结构')

// 展开第一幕 → 第一场段 → 第一个场景。
await page.locator('[data-node-type="act"]').first().click()
await page.waitForSelector('[data-node-type="segment"]', { timeout: 8000 })
await page.locator('[data-node-type="segment"]').first().click()
await page.waitForSelector('[data-node-type="scene"]', { timeout: 8000 })
const sceneRow = page.locator('[data-node-type="scene"]').first()
const sceneId = await sceneRow.getAttribute('data-node-id')
const sceneTitle = (await sceneRow.locator('.tree-label').textContent()) ?? ''
if (!sceneId) errors.push('missing scene id')

await sceneRow.locator('[data-action="remove-scene"]').click()
await page.waitForSelector('.dialog-panel', { timeout: 8000 })
await page.locator('[data-dialog-action="confirm"]').click()
await page.waitForTimeout(2000)

const afterDelete = await page.evaluate((id) => ({
  inTree: !!document.querySelector(
    `[data-node-type="scene"][data-node-id="${id}"]`,
  ),
}), sceneId)
if (afterDelete.inTree) errors.push('scene still in tree after delete')

await page.locator('[data-project-action="trash"]').click()
await page.waitForSelector('.trash-panel', { timeout: 8000 })
await page.waitForSelector('[data-trash-id]', { timeout: 10000 })
const trashLoaded = await page.evaluate(() => {
  const items = [...document.querySelectorAll('[data-trash-id]')]
  return {
    count: items.length,
    firstKind: items[0]?.getAttribute('data-trash-kind'),
    firstTitle: items[0]?.querySelector('.trash-title')?.textContent,
    firstId: items[0]?.getAttribute('data-trash-id'),
  }
})
if (trashLoaded.count < 1) errors.push('trash is empty after delete')
if (trashLoaded.firstKind !== 'scene') {
  errors.push(`unexpected trash kind: ${trashLoaded.firstKind}`)
}
if (!trashLoaded.firstTitle?.includes(sceneTitle)) {
  errors.push(`trash title mismatch: ${trashLoaded.firstTitle}`)
}

await page
  .locator('[data-trash-id] [data-trash-action="restore"]')
  .first()
  .click()
await page.waitForSelector('.dialog-panel', { timeout: 8000 })
await page.locator('[data-dialog-action="confirm"]').click()
await page.waitForSelector('.history-notice', { timeout: 20000 })
await page.waitForTimeout(1500)

const restored = await page.evaluate((id) => ({
  inTree: !!document.querySelector(
    `[data-node-type="scene"][data-node-id="${id}"]`,
  ),
  docType: document.querySelector('.doc-editor')?.getAttribute('data-doc-type'),
  editorText:
    document.querySelector('.doc-editor .cm-content')?.textContent ?? '',
}), sceneId)
if (!restored.inTree) errors.push('scene missing from tree after restore')
if (restored.docType !== 'sceneOutline') {
  errors.push(`restored doc type: ${restored.docType}`)
}
if (!restored.editorText.includes('场景大纲内容')) {
  errors.push('restored outline text missing')
}

// 回收站条目应在恢复后移除。
await page.waitForTimeout(500)
const trashAfterRestore = await page.evaluate(() => ({
  count: document.querySelectorAll('[data-trash-id]').length,
}))
if (trashAfterRestore.count !== 0) {
  errors.push(`trash still has ${trashAfterRestore.count} entries after restore`)
}
await page.locator('.trash-panel .search-close').click()

// 恢复结构后再删除一次，验证“永久删除”不会回到树里。
await page.locator(`[data-node-type="scene"][data-node-id="${sceneId}"] [data-action="remove-scene"]`).click()
await page.waitForSelector('.dialog-panel', { timeout: 8000 })
await page.locator('[data-dialog-action="confirm"]').click()
await page.waitForTimeout(1800)
await page.locator('[data-project-action="trash"]').click()
await page.waitForSelector('[data-trash-id]', { timeout: 10000 })
await page
  .locator('[data-trash-id] [data-trash-action="delete"]')
  .first()
  .click()
await page.waitForSelector('.dialog-panel', { timeout: 8000 })
await page.locator('[data-dialog-action="confirm"]').click()
await page.waitForTimeout(1200)
const permanent = await page.evaluate((id) => ({
  trashCount: document.querySelectorAll('[data-trash-id]').length,
  inTree: !!document.querySelector(
    `[data-node-type="scene"][data-node-id="${id}"]`,
  ),
}), sceneId)
if (permanent.trashCount !== 0) errors.push('trash not empty after permanent delete')
if (permanent.inTree) errors.push('permanently deleted scene returned to tree')
await page.locator('.trash-panel .search-close').click()

await page.evaluate((previous) => {
  if (previous) localStorage.setItem('mckee-recent-project', previous)
  else localStorage.removeItem('mckee-recent-project')
}, previousRecent)

console.log(
  JSON.stringify(
    {
      libraryPath,
      sceneId,
      sceneTitle,
      afterDelete,
      trashLoaded,
      restored,
      trashAfterRestore,
      permanent,
      errors,
    },
    null,
    2,
  ),
)
if (errors.length > 0) {
  process.exitCode = 1
} else {
  process.exit(0)
}