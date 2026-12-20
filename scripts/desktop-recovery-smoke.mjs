import fs from 'node:fs'
import { chromium } from 'playwright-core'

// 桌面异常退出提示冒烟：打开项目前写入遗留 .session 标记，模拟上次崩溃。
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

// 模拟进程被强制结束留下的会话标记。
fs.writeFileSync(`${libraryPath}.session`, '1700000000')

await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForSelector('.app', { timeout: 20000 })
await page.waitForSelector('[data-project-action="recent"]', { timeout: 20000 })
await page.locator('[data-project-action="recent"]').click()
await page.waitForSelector('[data-project-action="close"]', { timeout: 60000 })
await page.waitForSelector('[data-project-action="recovery"]', {
  timeout: 20000,
})

const recovery = await page.evaluate(() => {
  const button = document.querySelector('[data-project-action="recovery"]')
  return {
    text: button?.textContent ?? '',
    title: button?.getAttribute('title') ?? '',
  }
})
if (!recovery.text.includes('异常退出')) {
  errors.push(`unexpected recovery text: ${recovery.text}`)
}
if (!recovery.title.includes('上次会话')) {
  errors.push('recovery title missing session time')
}

// 点击异常退出提示直接打开诊断。
await page.locator('[data-project-action="recovery"]').click()
await page.waitForSelector('.diagnostics-panel', { timeout: 10000 })
await page.waitForSelector('[data-diagnostics-quick-check]', {
  timeout: 10000,
})
const quickCheck = await page
  .locator('[data-diagnostics-quick-check]')
  .getAttribute('data-diagnostics-quick-check')
if (quickCheck !== 'ok') errors.push(`quick_check is ${quickCheck}`)
await page.locator('.diagnostics-panel .search-close').click()

// 恢复原来的最近项目记录；项目保持打开，由外部关闭应用。
await page.evaluate((previous) => {
  if (previous) localStorage.setItem('mckee-recent-project', previous)
  else localStorage.removeItem('mckee-recent-project')
}, previousRecent)

// 保持项目打开，由外部关闭应用；清理会随测试项目一起删除。
console.log(
  JSON.stringify(
    {
      libraryPath,
      recovery,
      quickCheck,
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