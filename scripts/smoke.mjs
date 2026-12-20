import { chromium } from 'playwright-core'

const executablePath =
  process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
})
const page = await context.newPage()
const errors = []
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(`console: ${message.text()}`)
})
page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))

async function ensureSceneTree(sceneId, segmentId, actId) {
  if (
    (await page
      .locator(`[data-node-type="segment"][data-node-id="${segmentId}"]`)
      .count()) === 0
  ) {
    await page
      .locator(`[data-node-type="act"][data-node-id="${actId}"]`)
      .click()
  }
  if (
    (await page
      .locator(`[data-node-type="scene"][data-node-id="${sceneId}"]`)
      .count()) === 0
  ) {
    await page
      .locator(`[data-node-type="segment"][data-node-id="${segmentId}"]`)
      .click()
  }
}

await page.goto('http://127.0.0.1:5173', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=书总大纲', { timeout: 20000 })

const navLabels = await page.locator('.nav button').allTextContents()
const expectedNav = ['书架', '剧情线', '工作台', '设定']
if (JSON.stringify(navLabels) !== JSON.stringify(expectedNav)) {
  errors.push(`nav labels: ${JSON.stringify(navLabels)}`)
}

await ensureSceneTree('v1-qi-s2', 'v1-main-qi-seg-2', 'v1-main-qi')
const sceneCount = await page
  .locator('[data-node-type="scene"][data-node-id="v1-qi-s2"]')
  .count()
if (sceneCount !== 1) errors.push(`scene appears ${sceneCount} times in tree`)

// 场景雏形 → 卷总大纲 + 场景大纲
await page
  .locator('[data-node-type="scene"][data-node-id="v1-qi-s2"]')
  .click()
await page
  .locator('[data-node-type="sceneDraft"][data-node-id="v1-qi-s2"]')
  .click()
await page.waitForSelector('.doc-editor[data-doc-type="sceneDraft"]', {
  timeout: 8000,
})
const draftPanes = await page.locator('.context-pane-title').allTextContents()
if (JSON.stringify(draftPanes) !== JSON.stringify(['卷总大纲', '场景大纲'])) {
  errors.push(`draft panes: ${JSON.stringify(draftPanes)}`)
}

// 场景大纲 → 卷总大纲 + 书总大纲
await page
  .locator('[data-node-type="sceneOutline"][data-node-id="v1-qi-s2"]')
  .click()
await page.waitForSelector('.doc-editor[data-doc-type="sceneOutline"]', {
  timeout: 8000,
})
const outlinePanes = await page.locator('.context-pane-title').allTextContents()
if (JSON.stringify(outlinePanes) !== JSON.stringify(['卷总大纲', '书总大纲'])) {
  errors.push(`outline panes: ${JSON.stringify(outlinePanes)}`)
}

// 书总大纲 / 卷总大纲
await page.locator('[data-node-type="bookOutline"]').click()
await page.waitForSelector('.doc-editor[data-doc-type="bookOutline"]', {
  timeout: 8000,
})
await page
  .locator('[data-node-type="volumeOutline"][data-node-id="v1"]')
  .click()
await page.waitForSelector('.doc-editor[data-doc-type="volumeOutline"]', {
  timeout: 8000,
})

// 章模式：卷 → 章
await page.locator('.wb-left-head .segmented button', { hasText: '章' }).click()
await page.waitForSelector('[data-node-type="chapterVolume"]', { timeout: 8000 })
const volumeCount = await page.locator('[data-node-type="chapterVolume"]').count()
if (volumeCount !== 3) errors.push(`chapter volumes: ${volumeCount}`)
await page.locator('[data-node-type="chapter"][data-node-id="v1-ch2"]').click()
await page.waitForSelector('.doc-editor[data-doc-type="chapter"]', {
  timeout: 8000,
})
console.log('ok: tree docs + context panes + chapter volumes')

// 剧情线：主线场景不重复、不含游离区；支线单独成线；前史对齐
await page.getByRole('button', { name: '剧情线', exact: true }).click()
await page.waitForSelector('.timeline-canvas', { timeout: 8000 })
const sceneBlocks = await page.locator('.timeline-scene').count()
if (sceneBlocks !== 20) errors.push(`timeline scene blocks: ${sceneBlocks}`)
const threadRows = await page.locator('.timeline-thread-row').count()
if (threadRows !== 3) errors.push(`timeline thread rows: ${threadRows}`)
const threadLabels = page.locator('.timeline-label-row.thread')
if ((await threadLabels.count()) !== 3) {
  errors.push('timeline thread labels mismatch')
}
const linLabel = page.locator(
  '.timeline-label-row.thread[data-thread-id="v1-lin"]',
)
if ((await linLabel.getAttribute('data-pre-main')) !== 'true') {
  errors.push('v1-lin pre-main flag missing')
}
if ((await linLabel.getAttribute('data-thread-start')) !== '0') {
  errors.push('v1-lin thread does not start at main start')
}
if ((await linLabel.getAttribute('data-end-after')) !== 'false') {
  errors.push('v1-lin ends after main plot')
}
const recallMarkers = await page.locator('.timeline-recall-marker').count()
if (recallMarkers !== 1) errors.push(`recall markers: ${recallMarkers}`)
const markers = await page.locator('.timeline-thread-marker').count()
if (markers !== 16) errors.push(`thread markers: ${markers}`)
if ((await page.locator('.timeline-free').count()) !== 0) {
  errors.push('free zone rendered in timeline')
}

await linLabel.click()
const dimmed = await page.locator('.timeline-scene.dimmed').count()
if (dimmed === 0) errors.push('timeline highlight did not dim any scenes')
await linLabel.click()

await page.locator('.timeline-thread-marker').first().click()
await page.waitForSelector('.drawer', { timeout: 8000 })
await page.locator('.drawer .icon-btn').click()
await page.locator('.timeline-recall-marker').click()
await page.waitForSelector('.drawer', { timeout: 8000 })
await page.locator('.drawer .icon-btn').click()

// 第二卷：仍 20 场景，无游离区；线程结束早于主线结束
await page
  .locator('.volume-switch.inline button', { hasText: '第二卷' })
  .click()
await page.waitForTimeout(300)
if ((await page.locator('.timeline-scene').count()) !== 20) {
  errors.push('v2 timeline scene count mismatch')
}
if ((await page.locator('[data-scene-id="v2-free-1"]').count()) !== 0) {
  errors.push('v2 free scene rendered in timeline')
}
const v2Threads = page.locator('.timeline-label-row.thread')
for (const label of await v2Threads.all()) {
  const end = Number(await label.getAttribute('data-thread-end'))
  const endAfter = await label.getAttribute('data-end-after')
  if (!(end < 19) || endAfter !== 'false') {
    errors.push(`v2 thread end invalid: ${end} / ${endAfter}`)
  }
}
console.log('ok: timeline threads + pre-main + no free zone')

// 切书
await page.getByRole('button', { name: '书架', exact: true }).click()
await page.waitForSelector('text=雾港纪事', { timeout: 8000 })
await page.locator('.book-card', { hasText: '夜航' }).click()
await page.waitForFunction(
  () => document.querySelector('.book-select')?.value === 'book-night',
)
await page.locator('.book-select').selectOption({ label: '雾港纪事' })
await page.waitForFunction(
  () => document.querySelector('.book-select')?.value === 'book-mist',
)
console.log('ok: book switch')

console.log(JSON.stringify({ errors }, null, 2))
await browser.close()