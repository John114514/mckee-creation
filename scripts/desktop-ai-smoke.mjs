import { chromium } from 'playwright-core'

// 桌面 AI 校对冒烟。应用必须以 MCKEE_AI_STUB=1 启动，避免真实网络请求。
// 需要 MCKEE_BENCH_LIBRARY 指向已生成的小项目；脚本会为本次运行新建一章。
//
// 流程：命令创建含固定错字的章 → 打开项目 → 进入章 → AI 校对 →
// 下一处/上一处 → 采用第一处 → 关闭 → SQLite 读回验证。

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

const testChapterId = `ai-smoke-chapter-${Date.now()}`
const originalText =
  '雾从海面上漫过来的时候，他快速的跑向旧警局门口。他既使这样，做为唯一的目击者，仍然没有放弃。周放说：“别急，潮水会把埋下去的东西送回来”。'

await page.waitForSelector('.app', { timeout: 20000 })
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForSelector('.app', { timeout: 20000 })

const expandProjectBar = page.locator(
  '[data-project-action="expand-project-bar"]',
)
if ((await expandProjectBar.count()) > 0) await expandProjectBar.click()
if ((await page.locator('[data-project-action="close"]').count()) > 0) {
  await page.locator('[data-project-action="close"]').click()
  await page.waitForSelector('[data-project-action="recent"]', { timeout: 60000 })
}

const seeded = await page.evaluate(
  async ({ path, chapterId, text }) => {
    const invoke = window.__TAURI_INTERNALS__.invoke
    const status = await invoke('ai_get_status')
    if (!status.stub) throw new Error('应用未以 MCKEE_AI_STUB=1 启动')
    await invoke('open_library', { path })
    const books = await invoke('load_library_books')
    const book = books[0]
    const volume = book.volumes[0]
    const chapter = {
      id: chapterId,
      volumeId: volume.id,
      index: volume.chapters.length + 1,
      title: 'AI 校对测试章',
      text,
      targetWords: 3000,
      status: 'draft',
      mappings: [],
    }
    const report = await invoke('apply_structure_edits', {
      edits: [
        {
          kind: 'saveChapter',
          bookId: book.id,
          volumeId: volume.id,
          chapter,
        },
      ],
      bookEntities: [],
    })
    await invoke('close_library')
    localStorage.setItem('mckee-recent-project', path)
    localStorage.removeItem('mckee-project-positions')
    return { status, report, bookId: book.id, volumeId: volume.id }
  },
  { path: libraryPath, chapterId: testChapterId, text: originalText },
)
if (!seeded.report?.createdDocuments) {
  errors.push(`测试章文档未创建: ${JSON.stringify(seeded.report)}`)
}

await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForSelector('.app', { timeout: 20000 })
const expandAfterReload = page.locator(
  '[data-project-action="expand-project-bar"]',
)
if ((await expandAfterReload.count()) > 0) await expandAfterReload.click()
await page.waitForSelector('[data-project-action="recent"]', { timeout: 20000 })
await page.locator('[data-project-action="recent"]').click()
await page.waitForSelector('[data-project-action="close"]', { timeout: 60000 })
await page.waitForSelector('.wb-tree', { timeout: 60000 })

await page.locator('.wb-left-head .segmented button', { hasText: '章' }).click()
const chapterRow = page.locator(
  `[data-node-type="chapter"][data-node-id="${testChapterId}"]`,
)
await chapterRow.waitFor({ timeout: 20000 })
await chapterRow.click()
await page.waitForSelector('.doc-editor[data-doc-type="chapter"]', {
  timeout: 20000,
})

await page.locator('[data-ai-action="review"]').click()
await page.waitForSelector(
  '[data-ai-panel="review"][data-ai-state="ready"]',
  { timeout: 30000 },
)
const initial = await page.evaluate(() => ({
  hunks: document.querySelectorAll(
    '[data-ai-side="original"] [data-ai-hunk-id]',
  ).length,
  footer: document.querySelector('.ai-review-footer')?.textContent,
  skipButtons: document.querySelectorAll('[data-ai-action="skip"]').length,
}))
if (initial.hunks !== 4) {
  errors.push(`AI 校对 hunk 数量异常: ${JSON.stringify(initial)}`)
}
if (initial.skipButtons !== 0) errors.push('不应存在跳过按钮')

await page.locator('[data-ai-action="next"]').click()
await page.waitForTimeout(100)
const afterNext = await page
  .locator('.ai-review-footer')
  .textContent()
if (!afterNext?.includes('第 2 / 4 处')) {
  errors.push(`下一处未推进: ${afterNext}`)
}
await page.locator('[data-ai-action="previous"]').click()
await page.waitForTimeout(100)
const afterPrevious = await page
  .locator('.ai-review-footer')
  .textContent()
if (!afterPrevious?.includes('第 1 / 4 处')) {
  errors.push(`上一处未回退: ${afterPrevious}`)
}

await page.locator('[data-ai-action="accept"]').click()
await page.waitForTimeout(200)
const afterAccept = await page.evaluate(() => ({
  footer: document.querySelector('.ai-review-footer')?.textContent,
  accepted: document.querySelectorAll(
    '[data-ai-side="original"] [data-ai-accepted="true"]',
  ).length,
  currentText: document.querySelector('[data-ai-side="original"]')?.textContent,
}))
if (afterAccept.accepted !== 1) {
  errors.push(`采用后 hunk 状态异常: ${JSON.stringify(afterAccept)}`)
}
if (!afterAccept.currentText?.includes('快速地跑')) {
  errors.push(`采用后当前正文未对齐右侧: ${afterAccept.currentText}`)
}
if (!afterAccept.footer?.includes('第 2 / 4 处')) {
  errors.push(`采用后未自动前进: ${afterAccept.footer}`)
}

await page.locator('[data-ai-action="close"]').first().click()
await page.waitForSelector('[data-ai-panel="review"]', {
  state: 'detached',
  timeout: 10000,
})
await page.waitForTimeout(2500)

const persisted = await page.evaluate(async (chapterId) => {
  const invoke = window.__TAURI_INTERNALS__.invoke
  const books = await invoke('load_library_books')
  for (const book of books) {
    for (const volume of book.volumes) {
      const chapter = volume.chapters.find((item) => item.id === chapterId)
      if (chapter) return chapter.text
    }
  }
  return null
}, testChapterId)
if (!persisted?.includes('快速地跑')) {
  errors.push(`采用后的文本未落盘: ${persisted}`)
}
if (persisted?.includes('快速的跑')) {
  errors.push(`原文错误仍在: ${persisted}`)
}
if (!persisted?.includes('既使') || !persisted?.includes('做为')) {
  errors.push(`未采用的修正不应改变原文: ${persisted}`)
}

await page.evaluate((previous) => {
  if (previous) localStorage.setItem('mckee-recent-project', previous)
  else localStorage.removeItem('mckee-recent-project')
}, null)
await page.locator('[data-project-action="close"]').click()
await page.waitForSelector('[data-project-action="recent"]', { timeout: 60000 })

console.log(
  JSON.stringify(
    {
      libraryPath,
      testChapterId,
      seeded,
      initial,
      afterNext,
      afterPrevious,
      afterAccept,
      persisted,
      errors,
    },
    null,
    2,
  ),
)
process.exit(errors.length > 0 ? 1 : 0)