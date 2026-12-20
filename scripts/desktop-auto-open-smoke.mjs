import { chromium } from 'playwright-core'
import { mkdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

// 桌面自动打开上次项目冒烟：
// 应用必须以 CDP 启动，且不要设置 MCKEE_DISABLE_AUTO_OPEN=1。
// 脚本创建空库 → 写入 recent → reload → 验证无需点击就进入该项目。

const cdpUrl = process.env.CDP_URL || 'http://127.0.0.1:9222'
const root = resolve(import.meta.dirname, '..')
const libraryPath =
  process.env.MCKEE_AUTO_OPEN_LIBRARY ||
  join(root, '.e2e', 'auto-open-smoke.plotloom')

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
const expandProjectBar = page.locator(
  '[data-project-action="expand-project-bar"]',
)
if ((await expandProjectBar.count()) > 0) await expandProjectBar.click()

// 启动时若已自动打开了其他项目，先关闭，保证从 idle 开始。
if ((await page.locator('[data-project-action="close"]').count()) > 0) {
  await page.locator('[data-project-action="close"]').click()
  await page.waitForSelector('[data-project-action="recent"]', {
    timeout: 60000,
  })
}

mkdirSync(dirname(libraryPath), { recursive: true })
for (const suffix of ['', '-wal', '-shm', '-lock', '-session', '.backups']) {
  rmSync(`${libraryPath}${suffix}`, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 200,
  })
}

const created = await page.evaluate(async (targetPath) => {
  const invoke = window.__TAURI_INTERNALS__.invoke
  const summary = await invoke('open_library', { path: targetPath })
  await invoke('close_library')
  return summary
}, libraryPath)
if (!created?.createdNewFile) {
  errors.push(`空库创建失败: ${JSON.stringify(created)}`)
}

await page.evaluate((path) => {
  localStorage.setItem('mckee-recent-project', path)
  localStorage.removeItem('mckee-project-positions')
}, libraryPath)

// 首次渲染必须先是启动页；本地草稿的 .app 不能在项目就绪前出现。
await page.addInitScript(() => {
  const trace = { sawStartup: false, appSources: [] }
  window.__mckeeBootTrace = trace
  const record = () => {
    if (document.querySelector('[data-startup="opening"]')) {
      trace.sawStartup = true
    }
    const source = document
      .querySelector('.app')
      ?.getAttribute('data-source')
    if (source && !trace.appSources.includes(source)) {
      trace.appSources.push(source)
    }
  }
  record()
  new MutationObserver(record).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['data-source'],
  })
})

await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForSelector('[data-project-action="close"]', {
  timeout: 60000,
})
await page.waitForSelector('.view h1', { timeout: 20000 })

const bootTrace = await page.evaluate(() => window.__mckeeBootTrace)
if (!bootTrace?.sawStartup) {
  errors.push('自动打开期间没有渲染启动页')
}
if (bootTrace?.appSources[0] !== 'sqlite-preview') {
  errors.push(
    `项目就绪前出现了 .app，data-source=${bootTrace?.appSources[0] ?? 'none'}`,
  )
}

const opened = await page.evaluate(() => ({
  path: document
    .querySelector('.project-bar')
    ?.getAttribute('data-project-path'),
  heading: document.querySelector('.view h1')?.textContent ?? '',
  books: document.querySelectorAll('.book-card').length,
}))
if (opened.path !== libraryPath) {
  errors.push(`自动打开路径不一致: ${opened.path}`)
}
if (opened.heading !== '书架') {
  errors.push(`自动打开后未进入书架: ${opened.heading}`)
}
if (opened.books !== 0) {
  errors.push(`自动打开的空项目仍有 ${opened.books} 本书`)
}

// 在空项目里新建一本书（章文档），左栏应自动切到“章”。
await page.locator('.page-head button', { hasText: '新建书' }).click()
await page.waitForSelector('[data-dialog-input]', { timeout: 10000 })
await page.locator('[data-dialog-input]').fill('E2E 自动打开章')
await page.locator('[data-dialog-action="confirm"]').click()
await page.waitForSelector('.doc-editor[data-doc-type="chapter"]', {
  timeout: 20000,
})
const createdPanel = (
  await page.locator('.wb-left-head .segmented button.active').textContent()
)?.trim()
if (createdPanel !== '章') {
  errors.push(`新建书后左栏为 ${createdPanel ?? '空'}，应为章`)
}

await page.locator('[data-project-action="close"]').click()
await page.waitForSelector('[data-project-action="recent"]', {
  timeout: 60000,
})

// 第二次 reload：自动打开含章项目，启动页后直接恢复章，左栏仍为章。
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForSelector('[data-project-action="close"]', {
  timeout: 60000,
})
await page.waitForSelector('.doc-editor[data-doc-type="chapter"]', {
  timeout: 60000,
})
const restoredPanel = (
  await page.locator('.wb-left-head .segmented button.active').textContent()
)?.trim()
if (restoredPanel !== '章') {
  errors.push(`自动打开恢复章后左栏为 ${restoredPanel ?? '空'}，应为章`)
}
const restoredBootTrace = await page.evaluate(() => window.__mckeeBootTrace)
if (!restoredBootTrace?.sawStartup) {
  errors.push('恢复章时没有渲染启动页')
}
if (restoredBootTrace?.appSources[0] !== 'sqlite-preview') {
  errors.push(
    `恢复章时项目就绪前出现了 .app，data-source=${restoredBootTrace?.appSources[0] ?? 'none'}`,
  )
}

await page.locator('[data-project-action="close"]').click()
await page.waitForSelector('[data-project-action="recent"]', {
  timeout: 60000,
})

for (const suffix of ['', '-wal', '-shm', '-lock', '-session', '.backups']) {
  rmSync(`${libraryPath}${suffix}`, {
    recursive: true,
    force: true,
    maxRetries: 20,
    retryDelay: 250,
  })
}

console.log(
  JSON.stringify(
    {
      libraryPath,
      created,
      bootTrace,
      opened,
      createdPanel,
      restoredPanel,
      restoredBootTrace,
      errors,
    },
    null,
    2,
  ),
)
process.exit(errors.length > 0 ? 1 : 0)