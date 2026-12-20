import fs from 'node:fs'
import { chromium } from 'playwright-core'
import { selectLeftPanel } from './editor-helpers.mjs'

// 桌面只读预览冒烟：从最近项目生成临时快照浏览，验证不写回、编辑器只读、可关闭。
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

const before = fs.statSync(libraryPath)
const sessionPath = `${libraryPath}.session`
if (fs.existsSync(sessionPath)) errors.push('session marker exists before preview')

await page.waitForSelector('.app', { timeout: 20000 })
const previousRecent = await page.evaluate((path) => {
  const previous = localStorage.getItem('mckee-recent-project')
  localStorage.setItem('mckee-recent-project', path)
  localStorage.removeItem('mckee-project-positions')
  return previous
}, libraryPath)

await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForSelector('.app', { timeout: 20000 })
await page.waitForSelector('[data-project-action="preview-recent"]', {
  timeout: 20000,
})
await page.locator('[data-project-action="preview-recent"]').click()
await page.waitForSelector('[data-project-readonly="true"]', {
  timeout: 60000,
})
await page.waitForSelector('.wb-tree', { timeout: 60000 })
const previewLeftPanel = (
  await page.locator('.wb-left-head .segmented button.active').textContent()
)?.trim()
const previewDocType = await page
  .locator('.doc-editor')
  .getAttribute('data-doc-type')
const expectedPreviewPanel = previewDocType === 'chapter' ? '章' : '结构'
if (previewLeftPanel !== expectedPreviewPanel) {
  errors.push(
    `只读预览左栏为 ${previewLeftPanel ?? '空'}，应为 ${expectedPreviewPanel}`,
  )
}
await selectLeftPanel(page, '结构')
await page.waitForSelector('.markdown-editor .cm-content', { timeout: 60000 })

const opened = await page.evaluate(() => ({
  source: document.querySelector('.app')?.getAttribute('data-source'),
  badge: document.querySelector('[data-project-readonly="true"]')
    ?.textContent,
  saveStatus: document.querySelector('.save-status-readonly')?.textContent,
  editable: document
    .querySelector('.markdown-editor .cm-content')
    ?.getAttribute('contenteditable'),
  projectFile: document.querySelector('.project-file')?.textContent,
}))
if (opened.source !== 'sqlite-readonly') {
  errors.push(`app source is ${opened.source}`)
}
if (!opened.badge?.includes('只读预览')) errors.push('readonly badge missing')
if (!opened.saveStatus?.includes('只读预览')) {
  errors.push('readonly save status missing')
}
if (opened.editable !== 'false') {
  errors.push(`editor contenteditable is ${opened.editable}`)
}
if (!opened.projectFile?.includes('preview.plotloom')) {
  errors.push(`unexpected project file: ${opened.projectFile}`)
}

// 展开结构树：chevron 可交互；新增/删除按钮与输入框呈禁用样式。
await page.locator('[data-node-type="act"] .tree-chevron').first().click()
await page.waitForSelector('[data-node-type="segment"]', { timeout: 8000 })
const disabledStyles = await page.evaluate(() => {
  const action = document.querySelector(
    '[data-node-type="act"] [data-action="add-segment"]',
  )
  const chevron = document.querySelector(
    '[data-node-type="act"] .tree-chevron',
  )
  const actionStyle = action ? getComputedStyle(action) : null
  return {
    actionPointer: actionStyle?.pointerEvents,
    actionOpacity: actionStyle?.opacity,
    actionDisabled: action?.disabled,
    actionAria: action?.getAttribute('aria-disabled'),
    chevronPointer: chevron ? getComputedStyle(chevron).pointerEvents : null,
    chevronDisabled: chevron?.disabled,
  }
})
if (disabledStyles.actionPointer !== 'none') {
  errors.push(`mutation button is interactive: ${disabledStyles.actionPointer}`)
}
if (disabledStyles.actionDisabled !== true) errors.push('mutation button not disabled')
if (disabledStyles.actionAria !== 'true') errors.push('aria-disabled missing')
if (disabledStyles.chevronPointer === 'none' || disabledStyles.chevronDisabled) {
  errors.push('tree chevron is disabled')
}

// 设定页输入框应呈现禁用样式。
await page.locator('.nav button', { hasText: '设定' }).click()
await page.waitForSelector('.settings-view', { timeout: 15000 })
await page.waitForSelector('.settings-view input', { timeout: 8000 })
const settingsState = await page.evaluate(() => {
  const input = document.querySelector('.settings-view input')
  return input
    ? {
        pointer: getComputedStyle(input).pointerEvents,
        disabled: input.disabled,
        aria: input.getAttribute('aria-disabled'),
      }
    : null
})
if (settingsState?.pointer !== 'none') {
  errors.push(`settings input is interactive: ${settingsState?.pointer}`)
}
if (settingsState?.disabled !== true) errors.push('settings input not disabled')
if (settingsState?.aria !== 'true') errors.push('settings aria-disabled missing')

// 浏览其他视图后回到工作台。
await page.locator('.nav button', { hasText: '剧情线' }).click()
await page.waitForSelector('.timeline-scroll', { timeout: 15000 })
await page.locator('.nav button', { hasText: '工作台' }).click()
await page.waitForSelector('.wb-tree', { timeout: 15000 })

await page.locator('[data-project-action="close-preview"]').click()
await page.waitForSelector('[data-project-action="close-preview"]', {
  state: 'detached',
  timeout: 15000,
})
await page.waitForTimeout(500)

const after = fs.statSync(libraryPath)
if (after.size !== before.size) errors.push('project file size changed')
if (after.mtimeMs !== before.mtimeMs) errors.push('project file mtime changed')
if (fs.existsSync(sessionPath)) errors.push('session marker created by preview')

const closed = await page.evaluate(() => ({
  source: document.querySelector('.app')?.getAttribute('data-source'),
  readonlyBadge: !!document.querySelector('[data-project-readonly="true"]'),
}))
if (closed.source !== 'local') errors.push(`source after close: ${closed.source}`)
if (closed.readonlyBadge) errors.push('readonly badge still visible')

// 退出只读后，之前被禁用的按钮应恢复可用。
await page.locator('.nav button', { hasText: '工作台' }).click()
await page.waitForSelector('.wb-tree [data-action="add-segment"]', {
  timeout: 8000,
})
const restoredControls = await page.evaluate(() => {
  const button = document.querySelector(
    '.wb-tree [data-action="add-segment"]',
  )
  return button
    ? {
        disabled: button.disabled,
        aria: button.getAttribute('aria-disabled'),
        flag: button.hasAttribute('data-readonly-disabled'),
      }
    : null
})
if (restoredControls?.disabled || restoredControls?.flag) {
  errors.push('mutation button still disabled after preview close')
}
if (restoredControls?.aria === 'true') {
  errors.push('aria-disabled not restored after preview close')
}

await page.evaluate((previous) => {
  if (previous) localStorage.setItem('mckee-recent-project', previous)
  else localStorage.removeItem('mckee-recent-project')
}, previousRecent)

console.log(
  JSON.stringify(
    {
      libraryPath,
      opened,
      beforeSize: before.size,
      afterSize: after.size,
      disabledStyles,
      settingsState,
      closed,
      restoredControls,
      errors,
    },
    null,
    2,
  ),
)
process.exit(errors.length > 0 ? 1 : 0)