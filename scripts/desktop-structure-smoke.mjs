import { chromium } from 'playwright-core'
import { selectLeftPanel } from './editor-helpers.mjs'

// 桌面细粒度结构命令冒烟：打开项目 → 改场景标题 → 结构化命令落盘。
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

console.log('reloading')
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForSelector('.app', { timeout: 20000 })
const expandProjectBar = page.locator(
  '[data-project-action="expand-project-bar"]',
)
if ((await expandProjectBar.count()) > 0) {
  await expandProjectBar.click()
  await page.waitForSelector('[data-project-action="collapse-project-bar"]', {
    timeout: 10000,
  })
}
await page.waitForSelector('[data-project-action="recent"]', { timeout: 20000 })
console.log('opening recent project')
await page.locator('[data-project-action="recent"]').click()
await page.waitForSelector('[data-project-action="close"]', { timeout: 60000 })
await page.waitForSelector('.wb-tree', { timeout: 60000 })
await selectLeftPanel(page, '结构')
console.log('project opened')

// 默认只展开书与当前卷；依次展开第一个幕与场段，露出场景行。
for (const nodeType of ['act', 'segment']) {
  const row = page.locator(`[data-node-type="${nodeType}"]`).first()
  if ((await row.count()) === 0) continue
  const chevron = row.locator('.tree-chevron')
  if ((await chevron.getAttribute('aria-label')) === '展开') {
    await chevron.click()
    await page.waitForTimeout(200)
  }
}

const sceneRow = page.locator('[data-node-type="scene"]').first()
await sceneRow.waitFor({ timeout: 30000 })
const sceneId = await sceneRow.getAttribute('data-node-id')
if (!sceneId) errors.push('结构树没有场景节点')

await sceneRow.locator('[data-action="open-scene-card"]').click()
await page.waitForSelector('.drawer-title-input', { timeout: 10000 })
const drawerLayout = await page.evaluate(() => {
  const bar = document.querySelector('.project-bar')
  const drawer = document.querySelector('.drawer')
  return {
    barState: bar?.getAttribute('data-project-bar-state'),
    barVisible: bar ? bar.getClientRects().length > 0 : false,
    drawerTop: drawer?.getBoundingClientRect().top ?? null,
  }
})
if (drawerLayout.barState !== 'hidden' || drawerLayout.barVisible) {
  errors.push(`打开场景卡后项目栏未隐藏: ${JSON.stringify(drawerLayout)}`)
}
if (
  drawerLayout.drawerTop === null ||
  Math.abs(drawerLayout.drawerTop - 58) > 1
) {
  errors.push(`场景卡抽屉顶部位置异常: ${JSON.stringify(drawerLayout)}`)
}
const ownershipEmpty = await page
  .locator('[data-ownership-empty]')
  .count()
const lineName = `E2E 支线 ${Date.now()}`
await page.locator('[data-action="add-subline"]').click()
await page.waitForSelector('[data-dialog-input]', { timeout: 10000 })
await page.locator('[data-dialog-input]').fill(lineName)
await page.locator('[data-dialog-action="confirm"]').click()
const lineGroup = page.locator('.ownership-group', { hasText: lineName })
await lineGroup.waitFor({ timeout: 10000 })
const actChip = lineGroup.locator('.act-chip').first()
const sublineActId = await actChip.getAttribute('data-act-id')
await actChip.click()
await page.waitForTimeout(3000)
const sublinePersisted = await page.evaluate(
  async ({ sceneId, lineName }) => {
    const invoke = window.__TAURI_INTERNALS__.invoke
    const books = await invoke('load_library_books')
    for (const book of books) {
      for (const volume of book.volumes) {
        const scene = volume.scenes.find((item) => item.id === sceneId)
        const line = volume.sublines?.find((item) => item.name === lineName)
        if (scene && line) {
          return {
            sceneSubActIds: scene.subActIds,
            lineActs: line.acts.map((act) => ({
              id: act.id,
              sceneIds: act.sceneIds,
            })),
          }
        }
      }
    }
    return null
  },
  { sceneId, lineName },
)
if (!sublinePersisted?.sceneSubActIds.includes(sublineActId)) {
  errors.push(`场景支线标签未落盘: ${JSON.stringify(sublinePersisted)}`)
}
if (
  !sublinePersisted?.lineActs
    .find((act) => act.id === sublineActId)
    ?.sceneIds.includes(sceneId)
) {
  errors.push(`支线幕场景引用未落盘: ${JSON.stringify(sublinePersisted)}`)
}

const titleInput = page.locator('.drawer-title-input')
const originalTitle = await titleInput.inputValue()
const nextTitle = `${originalTitle} · 增量命令`

await titleInput.fill(nextTitle)
await page.waitForTimeout(3500)

// 项目条会标注最近一次结构落盘走的是 command 还是 snapshot。
const structureState = page.locator('[data-project-structure-state]')
const structureMode = await structureState.getAttribute(
  'data-project-structure-mode',
)
const structurePhase = await structureState.getAttribute(
  'data-project-structure-state',
)
const persisted = await page.evaluate(async (id) => {
  const books = await window.__TAURI_INTERNALS__.invoke('load_library_books')
  for (const book of books) {
    for (const volume of book.volumes) {
      const scene = volume.scenes.find((item) => item.id === id)
      if (scene) return { title: scene.title, bookId: book.id, volumeId: volume.id }
    }
  }
  return null
}, sceneId)

if (!persisted) errors.push('SQLite 读回找不到场景')
else if (persisted.title !== nextTitle) {
  errors.push(`场景标题未落盘: ${persisted.title}`)
}
if (structureMode !== 'command') {
  errors.push(`场景编辑应走细粒度命令，实际为 ${structureMode}`)
}
if (structurePhase !== 'saved' && structurePhase !== 'synced') {
  errors.push(`结构状态未落盘: ${structurePhase}`)
}

// 整库同步只返回文档索引增量，不再回传全部文档元数据。
const syncProbe = await page.evaluate(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke
  const books = await invoke('load_library_books')
  const report = await invoke('sync_structure', { books })
  const index = await invoke('load_document_index')
  return {
    hasFullIndex: Object.hasOwn(report, 'documentIndex'),
    createdMetas: report.createdDocumentMetas?.length ?? -1,
    deletedIds: report.deletedDocumentIds?.length ?? -1,
    reportBytes: JSON.stringify(report).length,
    indexBytes: JSON.stringify(index).length,
  }
})
if (syncProbe.hasFullIndex) errors.push('structure report still returns documentIndex')
if (syncProbe.createdMetas !== 0 || syncProbe.deletedIds !== 0) {
  errors.push(`unexpected incremental documents: ${JSON.stringify(syncProbe)}`)
}
if (syncProbe.reportBytes * 10 >= syncProbe.indexBytes) {
  errors.push(`structure report not compressed: ${JSON.stringify(syncProbe)}`)
}

// 还原标题，避免同一测试库重复运行时标题不断变长。
if (persisted) {
  await titleInput.fill(originalTitle)
  await page.waitForTimeout(1800)
}
const restoredTitle = await titleInput.inputValue()

// 关闭场景卡后项目栏恢复；手动收起后保留 22px 展开入口。
await page.locator('.drawer-head-actions .icon-btn').click()
await page.waitForSelector('.drawer', { state: 'detached', timeout: 10000 })
const restoredBar = await page
  .locator('.project-bar')
  .getAttribute('data-project-bar-state')
if (restoredBar !== 'expanded') {
  errors.push(`关闭场景卡后项目栏未恢复: ${restoredBar}`)
}
await page.locator('[data-project-action="collapse-project-bar"]').click()
await page.waitForTimeout(150)
const collapsedBar = await page.evaluate(() => {
  const bar = document.querySelector('.project-bar')
  return {
    state: bar?.getAttribute('data-project-bar-state'),
    height: bar?.getBoundingClientRect().height ?? 0,
  }
})
if (collapsedBar.state !== 'collapsed' || collapsedBar.height > 24) {
  errors.push(`项目栏收起状态异常: ${JSON.stringify(collapsedBar)}`)
}
await page.locator('[data-project-action="expand-project-bar"]').click()
await page.waitForTimeout(150)
const expandedBar = await page
  .locator('.project-bar')
  .getAttribute('data-project-bar-state')
if (expandedBar !== 'expanded') {
  errors.push(`项目栏展开状态异常: ${expandedBar}`)
}

await page.evaluate((previous) => {
  if (previous) localStorage.setItem('mckee-recent-project', previous)
  else localStorage.removeItem('mckee-recent-project')
}, previousRecent)

console.log(
  JSON.stringify(
    {
      libraryPath,
      sceneId,
      originalTitle,
      nextTitle,
      ownershipEmpty,
      lineName,
      sublineActId,
      sublinePersisted,
      persisted,
      structureMode,
      structurePhase,
      syncProbe,
      drawerLayout,
      restoredBar,
      collapsedBar,
      expandedBar,
      restored: restoredTitle,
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