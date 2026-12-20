import { chromium } from 'playwright-core'
import { selectLeftPanel } from './editor-helpers.mjs'

// 桌面历史恢复冒烟：需要先启动带 CDP 的 release 应用，并用
// MCKEE_BENCH_LIBRARY / MCKEE_BENCH_SCENES=20 生成一个可用项目。
//   WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222 \
//     src-tauri/target/release/mckee-creation.exe
//   MCKEE_BENCH_LIBRARY=... node scripts/desktop-history-smoke.mjs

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
await page.waitForSelector('.markdown-editor', { timeout: 60000 })

const editor = page.locator('.markdown-editor .cm-content')
await editor.click()
await page.keyboard.press('Control+End')
await page.keyboard.type('\n历史版本一')
await page.waitForTimeout(1500)

// Ctrl/Cmd+S：flush 文档并写一份手动历史快照。
await page.keyboard.press('Control+s')
await page.waitForTimeout(2500)

await page.keyboard.press('Control+End')
await page.keyboard.type('\n历史版本二')
await page.waitForTimeout(1500)

await page.locator('[data-history-action="open"]').click()
await page.waitForSelector('.history-panel', { timeout: 10000 })
await page.waitForSelector('[data-history-id]', { timeout: 10000 })
const historyLoaded = await page.evaluate(() => ({
  entries: document.querySelectorAll('[data-history-id]').length,
  hasManual: [...document.querySelectorAll('[data-history-id]')].some(
    (element) => element.textContent?.includes('手动'),
  ),
  previewHasFirst: document
    .querySelector('.history-preview-scroll')
    ?.textContent?.includes('历史版本一'),
  previewHasSecond: document
    .querySelector('.history-preview-scroll')
    ?.textContent?.includes('历史版本二'),
}))
if (historyLoaded.entries < 1) errors.push('history list is empty')
if (!historyLoaded.hasManual) errors.push('no manual snapshot in history')
if (!historyLoaded.previewHasFirst) errors.push('preview missing first version')
if (historyLoaded.previewHasSecond) {
  errors.push('preview unexpectedly contains second version')
}

await page.locator('[data-history-action="restore"]').click()
await page.waitForSelector('.dialog-panel', { timeout: 8000 })
await page.locator('[data-dialog-action="confirm"]').click()
await page.waitForSelector('.history-panel', {
  state: 'detached',
  timeout: 20000,
})
await page.waitForTimeout(1200)

const restoredText = await editor.evaluate((element) => element.textContent ?? '')
if (!restoredText.includes('历史版本一')) {
  errors.push('restored editor missing first version')
}
if (restoredText.includes('历史版本二')) {
  errors.push('restored editor still contains second version')
}

// 再写一份快照后重开历史，确认恢复前内容被保留为 pre_restore。
await page.keyboard.press('Control+s')
await page.waitForTimeout(2000)
await page.locator('[data-history-action="open"]').click()
await page.waitForSelector('.history-panel', { timeout: 10000 })
await page.waitForSelector('[data-history-id]', { timeout: 10000 })
const afterRestore = await page.evaluate(() => ({
  entries: document.querySelectorAll('[data-history-id]').length,
  hasPreRestore: [...document.querySelectorAll('[data-history-id]')].some(
    (element) => element.textContent?.includes('恢复前'),
  ),
}))
if (!afterRestore.hasPreRestore) {
  errors.push('pre_restore entry missing after restore')
}
await page.locator('.history-panel .search-close').click()

// 场景大纲版本的自动保存路径：展开树 → 打开场景大纲 → 修改 → 快照 → 历史预览。
await selectLeftPanel(page, '结构')
await page.locator('[data-node-type="act"]').first().click()
await page.waitForSelector('[data-node-type="segment"]', { timeout: 8000 })
await page.locator('[data-node-type="segment"]').first().click()
await page.waitForSelector('[data-node-type="scene"]', { timeout: 8000 })
await page.locator('[data-node-type="scene"]').first().click()
await page.waitForSelector('[data-node-type="sceneOutline"]', { timeout: 8000 })
await page.locator('[data-node-type="sceneOutline"]').first().click()
await page.waitForSelector('[data-doc-type="sceneOutline"]', { timeout: 8000 })
await page.waitForTimeout(300)

const outlineEditor = page.locator('[data-doc-type="sceneOutline"] .cm-content')
await outlineEditor.click()
await page.keyboard.press('Control+End')
await page.keyboard.type('\n大纲冒烟标记')
await page.waitForTimeout(1500)
await page.keyboard.press('Control+s')
await page.waitForTimeout(2500)

await page
  .locator('[data-doc-type="sceneOutline"] [data-history-action="open"]')
  .click()
await page.waitForSelector('.history-panel', { timeout: 10000 })
await page.waitForSelector('[data-history-id]', { timeout: 10000 })
const outlineHistory = await page.evaluate(() => ({
  entries: document.querySelectorAll('[data-history-id]').length,
  previewHasMarker: document
    .querySelector('.history-preview-scroll')
    ?.textContent?.includes('大纲冒烟标记'),
}))
if (outlineHistory.entries < 1) {
  errors.push('scene outline history is empty (autosave regression?)')
}
if (!outlineHistory.previewHasMarker) {
  errors.push('scene outline history missing edited text')
}

// 清理旧快照：本次只有少量快照，应提示没有可清理项且不报错。
await page.locator('[data-history-action="prune"]').click()
await page.waitForSelector('.dialog-panel', { timeout: 8000 })
await page.locator('[data-dialog-action="confirm"]').click()
await page.waitForSelector('.history-notice', { timeout: 10000 })
const pruneNotice = await page
  .locator('.history-notice')
  .textContent()
if (!pruneNotice || !/没有可清理|已清理/.test(pruneNotice)) {
  errors.push(`unexpected prune notice: ${pruneNotice}`)
}
await page.locator('.history-panel .search-close').click()

await page.evaluate((previous) => {
  if (previous) localStorage.setItem('mckee-recent-project', previous)
  else localStorage.removeItem('mckee-recent-project')
}, previousRecent)

console.log(
  JSON.stringify(
    {
      libraryPath,
      historyLoaded,
      restored: {
        hasFirst: restoredText.includes('历史版本一'),
        hasSecond: restoredText.includes('历史版本二'),
        length: restoredText.length,
      },
      afterRestore,
      outlineHistory,
      pruneNotice,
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