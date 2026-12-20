import { chromium } from 'playwright-core'
import { selectLeftPanel } from './editor-helpers.mjs'
import { mkdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// 桌面新建项目冒烟：
//   idle 项目条存在「新建项目」→ 命令层创建空 .plotloom →
//   打开空项目落到书架 → 新建一本书 → 结构同步写入 SQLite。
// 原生保存对话框无法由 Playwright 操作，因此不点击按钮本身。
// 需要 release 应用（CDP）。

const cdpUrl = process.env.CDP_URL || 'http://127.0.0.1:9222'
const root = resolve(import.meta.dirname, '..')
const libraryPath =
  process.env.MCKEE_CREATE_LIBRARY ||
  join(root, '.e2e', 'create-smoke.plotloom')

mkdirSync(dirname(libraryPath), { recursive: true })
for (const suffix of ['', '-wal', '-shm', '-lock', '-session', '.backups']) {
  rmSync(`${libraryPath}${suffix}`, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 200,
  })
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
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForSelector('.app', { timeout: 20000 })
const expandProjectBar = page.locator(
  '[data-project-action="expand-project-bar"]',
)
if ((await expandProjectBar.count()) > 0) await expandProjectBar.click()
await page.waitForSelector('[data-project-action="create"]', {
  timeout: 20000,
})

// 用命令创建空库，验证后端新建路径；按钮本身只检查存在性。
const createdByCommand = await page.evaluate(async (targetPath) => {
  const invoke = window.__TAURI_INTERNALS__.invoke
  const summary = await invoke('open_library', { path: targetPath })
  await invoke('close_library')
  return summary
}, libraryPath)
if (!createdByCommand?.createdNewFile) {
  errors.push(`命令创建空库未标记新文件: ${JSON.stringify(createdByCommand)}`)
}

await page.evaluate((path) => {
  localStorage.setItem('mckee-recent-project', path)
  localStorage.removeItem('mckee-project-positions')
}, libraryPath)
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForSelector('[data-project-action="recent"]', {
  timeout: 20000,
})
await page.locator('[data-project-action="recent"]').click()
await page.waitForSelector('[data-project-action="close"]', {
  timeout: 60000,
})
await page.waitForSelector('.view h1', { timeout: 20000 })

const opened = await page.evaluate(() => ({
  path: document
    .querySelector('.project-bar')
    ?.getAttribute('data-project-path'),
  text: document.querySelector('.project-bar')?.textContent ?? '',
  books: document.querySelectorAll('.book-card').length,
  heading: document.querySelector('.view h1')?.textContent ?? '',
  createButtons: document.querySelectorAll('[data-project-action="create"]')
    .length,
}))
if (opened.path !== libraryPath) {
  errors.push(`空项目路径不一致: ${opened.path}`)
}
if (opened.books !== 0) errors.push(`空项目仍有 ${opened.books} 本书`)
if (opened.heading !== '书架') {
  errors.push(`空项目未落到书架: ${opened.heading}`)
}
if (opened.createButtons !== 1) {
  errors.push(`项目打开后缺少「新建项目」按钮: ${opened.createButtons}`)
}
const shelfHints = await page.evaluate(() => ({
  shelfNote: document.querySelectorAll('.shelf-note').length,
  pageHint: document.querySelectorAll('.page-hint').length,
}))
if (shelfHints.shelfNote !== 0 || shelfHints.pageHint !== 0) {
  errors.push(`书架说明文案未清理: ${JSON.stringify(shelfHints)}`)
}

async function readBooks() {
  return page.evaluate(async () => {
    const books = await window.__TAURI_INTERNALS__.invoke(
      'load_library_books',
    )
    return books.map((book) => ({
      title: book.title,
      volumes: book.volumes.length,
      chapters: book.volumes.reduce(
        (total, volume) => total + volume.chapters.length,
        0,
      ),
    }))
  })
}

// 结构同步 debounce 700ms；轮询 SQLite，避免异步 waitForFunction 的时序差异。
async function waitForTitle(title, timeout = 20000) {
  let books = []
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    books = await readBooks()
    if (books.some((book) => book.title === title)) return books
    await delay(300)
  }
  return books
}

// 空项目应能直接新建书并触发结构同步。
await page.locator('.page-head button', { hasText: '新建书' }).click()
await page.waitForSelector('[data-dialog-input]', { timeout: 10000 })
await page.locator('[data-dialog-input]').fill('E2E 新建项目书')
await page.locator('[data-dialog-action="confirm"]').click()
await page.waitForSelector('.wb-tree', { timeout: 20000 })
const createLeftPanel = (
  await page.locator('.wb-left-head .segmented button.active').textContent()
)?.trim()
if (createLeftPanel !== '章') {
  errors.push(`新建书后左栏为 ${createLeftPanel ?? '空'}，应为章`)
}
await selectLeftPanel(page, '结构')
await page.waitForSelector('.wb-tree [data-action="rename-book"]', {
  timeout: 20000,
})
const workbenchHint = await page.locator('.wb-ref-sub').count()
if (workbenchHint !== 0) {
  errors.push(`工作台说明文案未清理: ${workbenchHint}`)
}
let persisted = await waitForTitle('E2E 新建项目书')
if (persisted.length !== 1 || persisted[0]?.title !== 'E2E 新建项目书') {
  errors.push(`新建书未写入 SQLite: ${JSON.stringify(persisted)}`)
}
if (persisted[0]?.volumes !== 1 || persisted[0]?.chapters !== 1) {
  errors.push(`新建书结构不完整: ${JSON.stringify(persisted)}`)
}

// 工作台树的书行重命名。
const workbenchTitle = 'E2E 工作台改名书'
await page.locator('.wb-tree [data-action="rename-book"]').first().click()
await page.waitForSelector('[data-dialog-input]', { timeout: 10000 })
await page.locator('[data-dialog-input]').fill(workbenchTitle)
await page.locator('[data-dialog-action="confirm"]').click()
persisted = await waitForTitle(workbenchTitle)
if (!persisted.some((book) => book.title === workbenchTitle)) {
  errors.push(`工作台重命名未写入 SQLite: ${JSON.stringify(persisted)}`)
}

// 书架卡片重命名；点击卡片内按钮不应跳转到工作台。
const shelfTitle = 'E2E 书架改名书'
await page.locator('.nav button', { hasText: '书架' }).click()
await page.waitForSelector('.book-card', { timeout: 10000 })
const shelfButtons = await page.locator(
  '.book-card [data-action="rename-book"]',
).count()
if (shelfButtons !== 1) {
  errors.push(`书架重命名按钮数量异常: ${shelfButtons}`)
}
await page.locator('.book-card [data-action="rename-book"]').first().click()
await page.waitForSelector('[data-dialog-input]', { timeout: 10000 })
await page.locator('[data-dialog-input]').fill(shelfTitle)
await page.locator('[data-dialog-action="confirm"]').click()
persisted = await waitForTitle(shelfTitle)
if (!persisted.some((book) => book.title === shelfTitle)) {
  errors.push(`书架重命名未写入 SQLite: ${JSON.stringify(persisted)}`)
}
const shelfHeading = await page.locator('.view h1').textContent()
if (shelfHeading !== '书架') {
  errors.push(`点击重命名误跳转到 ${shelfHeading}`)
}

await page.locator('.nav button', { hasText: '设定' }).click()
await page.waitForSelector('.settings-view', { timeout: 10000 })
const settingsHints = await page.evaluate(() => ({
  toolbarMuted: document.querySelectorAll('.settings-view .section-toolbar .muted')
    .length,
  protagonistNote: document.querySelectorAll('.settings-view .protagonist-note')
    .length,
  pageHint: document.querySelectorAll('.settings-view .page-hint').length,
}))
if (
  settingsHints.toolbarMuted !== 0 ||
  settingsHints.protagonistNote !== 0 ||
  settingsHints.pageHint !== 0
) {
  errors.push(`设定页说明文案未清理: ${JSON.stringify(settingsHints)}`)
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
      createdByCommand,
      opened,
      persisted,
      workbenchTitle,
      shelfTitle,
      shelfHeading,
      shelfHints,
      workbenchHint,
      settingsHints,
      errors,
    },
    null,
    2,
  ),
)
process.exit(errors.length > 0 ? 1 : 0)