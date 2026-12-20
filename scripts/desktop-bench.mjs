import { chromium } from 'playwright-core'
import { selectLeftPanel } from './editor-helpers.mjs'

// 桌面打开路径基准：需要先启动带 CDP 的 release 应用：
//   WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222 \
//     src-tauri/target/release/mckee-creation.exe
// 再用 MCKEE_BENCH_LIBRARY 生成的大库路径设置“最近项目”。

const cdpUrl = process.env.CDP_URL || 'http://127.0.0.1:9222'
const libraryPath = process.env.MCKEE_BENCH_LIBRARY
if (!libraryPath) {
  console.error('请设置 MCKEE_BENCH_LIBRARY 指向已生成的大库 .plotloom')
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

const openStarted = await page.evaluate(() => {
  window.__benchOpenStart = performance.now()
  document.querySelector('[data-project-action="recent"]')?.click()
  return window.__benchOpenStart
})

await page.waitForSelector('[data-project-action="close"]', { timeout: 60000 })
await page.waitForSelector('.wb-tree', { timeout: 60000 })
await page.waitForSelector('.markdown-editor', { timeout: 60000 })
const openMs = await page.evaluate(
  () => performance.now() - window.__benchOpenStart,
)

// 项目打开后左栏会按文档切到“章”；结构树指标需要显式切回“结构”。
await selectLeftPanel(page, '结构')

const opened = await page.evaluate(() => {
  const memory = performance.memory
  const scroll = document.querySelector('.wb-tree .tree-scroll')
  return {
    bookTitle: document.querySelector(
      '[data-node-type="book"] .tree-label',
    )?.textContent,
    message: document.querySelector('.project-message')?.textContent,
    treeRows: Number(scroll?.getAttribute('data-tree-rows')),
    treeVirtualized: scroll?.getAttribute('data-virtualized'),
    heapMB: memory ? Math.round(memory.usedJSHeapSize / 1048576) : null,
    totalElements: document.querySelectorAll('*').length,
  }
})

// 展开唯一的一幕，验证 1000+ 行结构树只挂载窗口内的行。
const actChevron = page
  .locator('[data-node-type="act"] .tree-chevron')
  .first()
if ((await actChevron.getAttribute('aria-label')) === '展开') {
  await actChevron.click()
}
await page.waitForSelector('.wb-tree .tree-scroll[data-virtualized="true"]', {
  timeout: 20000,
})
await page.waitForTimeout(150)

const tree = await page.evaluate(() => {
  const scroll = document.querySelector('.wb-tree .tree-scroll')
  const memory = performance.memory
  return {
    rows: Number(scroll?.getAttribute('data-tree-rows')),
    start: Number(scroll?.getAttribute('data-virtual-start')),
    end: Number(scroll?.getAttribute('data-virtual-end')),
    mountedSegments: document.querySelectorAll(
      '[data-node-type="segment"]',
    ).length,
    domRows: document.querySelectorAll('.wb-tree .tree-row').length,
    totalElements: document.querySelectorAll('*').length,
    heapMB: memory ? Math.round(memory.usedJSHeapSize / 1048576) : null,
  }
})

const timelineStarted = await page.evaluate(() => {
  window.__benchTimelineStart = performance.now()
  const button = [...document.querySelectorAll('.nav button')].find((item) =>
    item.textContent?.includes('剧情线'),
  )
  button?.click()
  return window.__benchTimelineStart
})
await page.waitForSelector('.timeline-scroll[data-virtualized="true"]', {
  timeout: 30000,
})
const timelineMs = await page.evaluate(
  () => performance.now() - window.__benchTimelineStart,
)
const timeline = await page.evaluate(() => {
  const scroll = document.querySelector('.timeline-scroll')
  const memory = performance.memory
  return {
    scenes: document.querySelectorAll('.timeline-scene').length,
    segments: document.querySelectorAll('.timeline-segment').length,
    start: Number(scroll?.getAttribute('data-virtual-start')),
    end: Number(scroll?.getAttribute('data-virtual-end')),
    label: document.querySelector('.timeline-label-sub')?.textContent,
    domElements: document.querySelectorAll('*').length,
    heapMB: memory ? Math.round(memory.usedJSHeapSize / 1048576) : null,
  }
})

// 恢复原来的最近项目记录，避免基准库留在桌面应用里。
await page.evaluate((previous) => {
  if (previous) localStorage.setItem('mckee-recent-project', previous)
  else localStorage.removeItem('mckee-recent-project')
}, previousRecent)

console.log(
  JSON.stringify(
    {
      libraryPath,
      openMs,
      openStarted,
      opened,
      tree,
      timelineMs,
      timelineStarted,
      timeline,
      errors,
    },
    null,
    2,
  ),
)
// 保留桌面应用进程，只断开 CDP 连接，方便重复跑基准。
process.exit(0)