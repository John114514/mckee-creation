import fs from 'node:fs'
import { chromium } from 'playwright-core'

// 桌面空项目清理冒烟：open_library 创建的空项目可被 discard_empty_project 删除；
// 非空项目必须被拒绝。
const cdpUrl = process.env.CDP_URL || 'http://127.0.0.1:9222'
const libraryPath = process.env.MCKEE_BENCH_LIBRARY
if (!libraryPath) {
  console.error('请设置 MCKEE_BENCH_LIBRARY 指向已生成的小项目 .plotloom')
  process.exit(1)
}

const emptyPath = `${libraryPath}.empty-import.plotloom`
for (const suffix of ['', '-wal', '-shm', '-journal', '.lock', '.session']) {
  const target = `${emptyPath}${suffix}`
  if (fs.existsSync(target)) fs.unlinkSync(target)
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

const emptyResult = await page.evaluate(async (path) => {
  const invoke = window.__TAURI_INTERNALS__.invoke
  try {
    const summary = await invoke('open_library', { path })
    await invoke('close_library')
    const discarded = await invoke('discard_empty_project', { path })
    return { summary, discarded }
  } catch (error) {
    return { error: String(error?.[1] ?? error) }
  }
}, emptyPath)

if (!emptyResult.summary?.createdNewFile) {
  errors.push('createdNewFile flag missing for new empty project')
}
if (emptyResult.discarded !== true) errors.push('empty project not discarded')
if (fs.existsSync(emptyPath)) errors.push('empty project file remains')

const nonEmptyResult = await page.evaluate(async (path) => {
  const invoke = window.__TAURI_INTERNALS__.invoke
  try {
    const summary = await invoke('open_library', { path })
    await invoke('close_library')
    try {
      await invoke('discard_empty_project', { path })
      return { summary, discarded: true }
    } catch (error) {
      return {
        summary,
        discarded: false,
        error: String(error?.[1] ?? error),
      }
    }
  } catch (error) {
    return { error: String(error?.[1] ?? error) }
  }
}, libraryPath)

if (nonEmptyResult.summary?.createdNewFile !== false) {
  errors.push('createdNewFile should be false for existing project')
}
if (nonEmptyResult.discarded) errors.push('non-empty project was discarded')
if (!nonEmptyResult.error?.includes('空书库')) {
  errors.push(`unexpected non-empty error: ${nonEmptyResult.error}`)
}
if (!fs.existsSync(libraryPath)) errors.push('non-empty project disappeared')

console.log(
  JSON.stringify(
    {
      emptyPath,
      emptyResult,
      nonEmptyResult,
      errors,
    },
    null,
    2,
  ),
)
process.exit(errors.length > 0 ? 1 : 0)