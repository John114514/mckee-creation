import fs from 'node:fs'
import { chromium } from 'playwright-core'

// 桌面工作区导出冒烟：通过 Tauri 命令把当前书库写成可重新导入的 JSON。
// 原生保存对话框不便于自动化，这里直接验证命令 + 文件内容。

const cdpUrl = process.env.CDP_URL || 'http://127.0.0.1:9222'
const libraryPath = process.env.MCKEE_BENCH_LIBRARY
if (!libraryPath) {
  console.error('请设置 MCKEE_BENCH_LIBRARY 指向已生成的小项目 .plotloom')
  process.exit(1)
}
const exportPath = process.env.MCKEE_EXPORT_PATH || `${libraryPath}.rescue.json`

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
if (fs.existsSync(exportPath)) fs.unlinkSync(exportPath)

const report = await page.evaluate(async (target) => {
  const invoke = window.__TAURI_INTERNALS__.invoke
  const books = await invoke('load_library_books')
  const contents = JSON.stringify(
    {
      format: 'mckee-creation',
      formatVersion: 1,
      appVersion: '0.2.0',
      exportedAt: new Date().toISOString(),
      books,
    },
    null,
    2,
  )
  return invoke('export_workspace_file', { path: target, contents })
}, exportPath)

if (!report || report.bookCount < 1) errors.push('export report invalid')
if (report?.bytes <= 0) errors.push('export bytes invalid')
if (!fs.existsSync(exportPath)) {
  errors.push('export file missing')
} else {
  const parsed = JSON.parse(fs.readFileSync(exportPath, 'utf8'))
  if (parsed.format !== 'mckee-creation') errors.push('export format mismatch')
  if (parsed.formatVersion !== 1) errors.push('export version mismatch')
  if (parsed.books.length !== report.bookCount) {
    errors.push('export book count mismatch')
  }
  const scenes = parsed.books
    .flatMap((book) => book.volumes)
    .reduce((sum, volume) => sum + volume.scenes.length, 0)
  if (scenes < 1) errors.push('export has no scenes')
}

// 诊断刚导出的文件，并额外验证一个坏文件。
const badPath = `${libraryPath}.bad.json`
fs.writeFileSync(badPath, '{ not json')
const diagnostics = await page.evaluate(
  async ({ good, bad }) => {
    const invoke = window.__TAURI_INTERNALS__.invoke
    return {
      good: await invoke('diagnose_workspace_import', { path: good }),
      bad: await invoke('diagnose_workspace_import', { path: bad }),
    }
  },
  { good: exportPath, bad: badPath },
)
if (!diagnostics.good.ok) errors.push('valid export diagnosed as invalid')
if (diagnostics.good.bookCount !== report.bookCount) {
  errors.push('diagnose book count mismatch')
}
if (diagnostics.good.format !== 'mckee-creation') {
  errors.push('diagnose format mismatch')
}
if (diagnostics.bad.ok || diagnostics.bad.jsonValid) {
  errors.push('broken json diagnosed as valid')
}
if (!diagnostics.bad.hint) errors.push('broken json missing hint')

// 通用文本导出（恢复演练报告走同一条命令）。
const textPath = `${libraryPath}.drill-report.json`
if (fs.existsSync(textPath)) fs.unlinkSync(textPath)
const textReport = await page.evaluate(
  async (target) => {
    const invoke = window.__TAURI_INTERNALS__.invoke
    return invoke('export_text_file', {
      path: target,
      contents: '{"report":"ok"}',
    })
  },
  textPath,
)
if (!fs.existsSync(textPath)) {
  errors.push('text export file missing')
} else if (fs.readFileSync(textPath, 'utf8') !== '{"report":"ok"}') {
  errors.push('text export contents mismatch')
}
if (textReport?.bytes !== 15) errors.push('text export bytes mismatch')

if (fs.existsSync(exportPath)) fs.unlinkSync(exportPath)
if (fs.existsSync(badPath)) fs.unlinkSync(badPath)
if (fs.existsSync(textPath)) fs.unlinkSync(textPath)

await page.evaluate((previous) => {
  if (previous) localStorage.setItem('mckee-recent-project', previous)
  else localStorage.removeItem('mckee-recent-project')
}, previousRecent)

console.log(
  JSON.stringify(
    {
      libraryPath,
      exportPath,
      report,
      diagnostics,
      textReport,
      errors,
    },
    null,
    2,
  ),
)
process.exit(errors.length > 0 ? 1 : 0)