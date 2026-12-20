import { chromium } from 'playwright-core'

// 桌面项目诊断冒烟：打开项目 → 诊断面板 → 完整性/schema/计数 → 刷新。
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

await page.locator('[data-project-action="diagnostics"]').click()
await page.waitForSelector('.diagnostics-panel', { timeout: 10000 })
await page.waitForSelector('.diag-section', { timeout: 10000 })

const first = await page.evaluate(() => {
  const panel = document.querySelector('.diagnostics-panel')
  return {
    quickCheck: document
      .querySelector('[data-diagnostics-quick-check]')
      ?.getAttribute('data-diagnostics-quick-check'),
    text: panel?.textContent ?? '',
    warnings: document.querySelectorAll('.diag-warning').length,
    sections: document.querySelectorAll('.diag-section').length,
  }
})
if (first.quickCheck !== 'ok') {
  errors.push(`quick_check is ${first.quickCheck}`)
}
if (first.warnings > 0) {
  errors.push(`unexpected diagnostics warnings: ${first.warnings}`)
}
if (first.sections < 3) errors.push('missing diagnostics sections')
if (!first.text.includes('v7')) errors.push('schema v7 missing')
if (!first.text.includes('文档')) errors.push('document count missing')
if (!first.text.includes('备份数量')) errors.push('backup section missing')

await page.locator('[data-diagnostics-action="refresh"]').click()
await page.waitForTimeout(600)
const refreshed = await page.evaluate(() => ({
  quickCheck: document
    .querySelector('[data-diagnostics-quick-check]')
    ?.getAttribute('data-diagnostics-quick-check'),
  loading: document.querySelector('[data-diagnostics-action="refresh"]')
    ?.hasAttribute('disabled'),
}))
if (refreshed.quickCheck !== 'ok') {
  errors.push(`refresh quick_check is ${refreshed.quickCheck}`)
}

await page.locator('[data-diagnostics-action="probe-write"]').click()
await page.waitForSelector('.history-notice', { timeout: 15000 })
const writeProbe = await page.locator('.history-notice').textContent()
if (!writeProbe?.includes('写入检查通过')) {
  errors.push(`write probe: ${writeProbe}`)
}

await page.locator('.diagnostics-panel .search-close').click()
const closed = (await page.locator('.diagnostics-panel').count()) === 0
if (!closed) errors.push('diagnostics panel did not close')

// 在演练前制造正文、历史与回收站差异，确认对比字段不是只对空库成立。
const prepared = await page.evaluate(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke
  const documents = await invoke('load_document_index')
  const outline = documents.find((document) => document.kind === 'book_outline')
  if (!outline) throw new Error('book outline document missing')
  const saved = await invoke('save_documents', {
    documents: [
      {
        documentId: outline.id,
        baseRevision: outline.revision,
        content: `演练对比新增正文 ${Date.now()}`,
      },
    ],
  })
  const snapshot = await invoke('snapshot_documents', { cause: 'manual' })
  const trash = await invoke('archive_deleted_entity', {
    bookId: outline.ownerId,
    volumeId: null,
    kind: 'scene',
    title: '演练对比回收站',
    payload: '{}',
  })
  return { saved: saved.length, snapshot, trashId: trash.id }
})

// 备份恢复演练：只读打开备份，跑完整性 + 读模型。
await page.locator('[data-project-action="backups"]').click()
await page.waitForSelector('.backup-panel', { timeout: 10000 })
await page.waitForSelector('[data-backup-file]', { timeout: 10000 })
await page.locator('[data-backup-action="drill"]').first().click()
await page.waitForSelector('[data-backup-drill]', { timeout: 20000 })
const drill = await page.evaluate(() => {
  const element = document.querySelector('[data-backup-drill]')
  return {
    result: element?.getAttribute('data-backup-drill'),
    text: element?.textContent ?? '',
  }
})
if (drill.result !== 'ok') errors.push(`backup drill failed: ${drill.text}`)
if (!drill.text.includes('演练通过')) {
  errors.push('backup drill result text missing')
}
if (!drill.text.includes('正文差异')) {
  errors.push('backup drill comparison summary missing')
}
// 逐文档对比命令：正文、历史与回收站字段应可直接从备份与当前项目算出。
const comparison = await page.evaluate(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke
  const backups = await invoke('list_backups')
  if (!backups?.length) throw new Error('no backups to compare')
  return invoke('compare_backup_content', {
    backupPath: backups[0].path,
  })
})
if (!comparison?.documents || !comparison.history || !comparison.trash) {
  errors.push('backup comparison fields missing')
} else if (
  typeof comparison.documents.changed !== 'number' ||
  typeof comparison.documents.charDelta !== 'number' ||
  typeof comparison.history.entries.delta !== 'number' ||
  typeof comparison.trash.delta !== 'number'
) {
  errors.push('backup comparison field types invalid')
} else {
  if (comparison.documents.changed < 1) {
    errors.push('backup comparison missed changed document')
  }
  if (comparison.documents.charDelta === 0) {
    errors.push('backup comparison missed character delta')
  }
  if (
    comparison.history.entries.current <= comparison.history.entries.backup
  ) {
    errors.push('backup comparison missed history delta')
  }
  if (comparison.trash.current < 1 || comparison.trash.delta < 1) {
    errors.push('backup comparison missed trash delta')
  }
}
await page.locator('.backup-close').click()
const backupClosed = (await page.locator('.backup-panel').count()) === 0
if (!backupClosed) errors.push('backup panel did not close')

await page.evaluate((previous) => {
  if (previous) localStorage.setItem('mckee-recent-project', previous)
  else localStorage.removeItem('mckee-recent-project')
}, previousRecent)

console.log(
  JSON.stringify(
    {
      libraryPath,
      first,
      refreshed,
      writeProbe,
      closed,
      prepared,
      drill,
      comparison,
      backupClosed,
      errors,
    },
    null,
    2,
  ),
)
process.exit(errors.length > 0 ? 1 : 0)