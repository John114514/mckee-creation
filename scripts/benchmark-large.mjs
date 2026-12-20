import { chromium } from 'playwright-core'

const executablePath =
  process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const baseUrl = process.env.BENCH_URL || 'http://127.0.0.1:5173'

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

await page.goto(baseUrl, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=书总大纲', { timeout: 20000 })
await page.locator('.nav button', { hasText: '剧情线' }).click()
await page.waitForSelector('.timeline-scroll', { timeout: 10000 })

const payload = await page.evaluate(() => {
  const raw = localStorage.getItem('plotloom-v6')
  if (!raw) throw new Error('missing plotloom state')
  const parsed = JSON.parse(raw)
  const state = parsed.state
  const book = state.books.find((item) => item.id === 'book-mist')
  const volume = book.volumes.find((item) => item.id === 'v1')
  const act = volume.acts.find((item) => item.kind === 'qi')
  const baseSegment = act.segments[0]
  const template = volume.scenes[0]
  const outline = '场景大纲内容'.repeat(170)
  const segments = []
  const clones = Array.from({ length: 1000 }, (_, index) => {
    const versionId = `bench-ov-${index}`
    const sceneId = `bench-scene-${index}`
    const segmentId = `bench-seg-${index}`
    segments.push({
      ...baseSegment,
      id: segmentId,
      index: index + 1,
      title: `场段 ${index + 1}`,
      sceneIds: [sceneId],
    })
    return {
      ...template,
      id: sceneId,
      title: `压力场景 ${index}`,
      order: index + 1,
      container: { type: 'segment', segmentId },
      characterIds: [],
      outlineVersions: [
        {
          id: versionId,
          name: 'V1',
          text: outline,
          revision: 1,
          createdAt: 0,
          updatedAt: 0,
        },
      ],
      activeOutlineVersionId: versionId,
      draft: '',
      draftBasedOnOutlineVersionId: undefined,
      draftBasedOnRevision: undefined,
      status: 'empty',
      subActIds: [],
      notes: '',
      staleBody: false,
    }
  })
  volume.acts = [{ ...act, segments, sceneIds: [] }]
  volume.scenes = clones
  volume.sublines = []
  volume.chapters = []
  delete volume.freeZone
  state.view = 'timeline'
  state.activeBookId = 'book-mist'
  state.activeVolumeId = 'v1'
  state.activeDoc = { type: 'volumeOutline', volumeId: 'v1' }
  const next = JSON.stringify(parsed)
  localStorage.setItem('plotloom-v6', next)
  return { bytes: next.length, scenes: clones.length }
})

const started = Date.now()
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForSelector('.timeline-scroll', { timeout: 30000 })
await page.waitForSelector('.timeline-scroll[data-virtualized="true"]', {
  timeout: 15000,
})
await page.waitForTimeout(150)
const loadMs = Date.now() - started

const initial = await page.evaluate(() => {
  const scroll = document.querySelector('.timeline-scroll')
  const memory = performance.memory
  return {
    scenes: document.querySelectorAll('.timeline-scene').length,
    segments: document.querySelectorAll('.timeline-segment').length,
    totalElements: document.querySelectorAll('*').length,
    windowStart: Number(scroll?.getAttribute('data-virtual-start')),
    windowEnd: Number(scroll?.getAttribute('data-virtual-end')),
    label: document.querySelector('.timeline-label-sub')?.textContent,
    heapMB: memory ? Math.round(memory.usedJSHeapSize / 1048576) : null,
  }
})

const scrollMs = await page.evaluate(async () => {
  const element = document.querySelector('.timeline-scroll')
  if (!element) return null
  const startedAt = performance.now()
  await new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      observer.disconnect()
      resolve()
    })
    observer.observe(element, {
      attributes: true,
      attributeFilter: ['data-virtual-start'],
    })
    element.scrollLeft = element.scrollWidth
    setTimeout(() => {
      observer.disconnect()
      resolve()
    }, 500)
  })
  return performance.now() - startedAt
})

const afterScroll = await page.evaluate(() => {
  const scroll = document.querySelector('.timeline-scroll')
  return {
    scenes: document.querySelectorAll('.timeline-scene').length,
    windowStart: Number(scroll?.getAttribute('data-virtual-start')),
    windowEnd: Number(scroll?.getAttribute('data-virtual-end')),
    hasLastScene: [...document.querySelectorAll('.timeline-scene')].some(
      (element) => element.textContent?.includes('压力场景 999'),
    ),
  }
})

// 工作台结构树：1000 个场段应只挂载窗口内的行。
await page.locator('.nav button', { hasText: '工作台' }).click()
await page.waitForSelector('.wb-tree [data-node-type="act"]', { timeout: 10000 })
const actChevron = page
  .locator('[data-node-type="act"] .tree-chevron')
  .first()
if ((await actChevron.getAttribute('aria-label')) === '展开') {
  await actChevron.click()
}
await page.waitForSelector('.wb-tree .tree-scroll[data-virtualized="true"]', {
  timeout: 15000,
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

await page.locator('.wb-tree .tree-scroll').evaluate((element) => {
  element.scrollTop = element.scrollHeight
})
await page.waitForTimeout(300)
const treeEnd = await page.evaluate(() => {
  const scroll = document.querySelector('.wb-tree .tree-scroll')
  return {
    start: Number(scroll?.getAttribute('data-virtual-start')),
    end: Number(scroll?.getAttribute('data-virtual-end')),
    mountedSegments: document.querySelectorAll(
      '[data-node-type="segment"]',
    ).length,
    hasLast: [...document.querySelectorAll('[data-node-type="segment"]')].some(
      (element) => element.textContent?.includes('场段 1000'),
    ),
  }
})

console.log(
  JSON.stringify(
    {
      url: baseUrl,
      payloadMB: Number((payload.bytes / 1048576).toFixed(2)),
      scenes: payload.scenes,
      loadMs,
      scrollFrameMs: scrollMs,
      initial,
      afterScroll,
      tree,
      treeEnd,
      errors,
    },
    null,
    2,
  ),
)
await browser.close()