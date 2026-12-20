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

await page.goto('http://127.0.0.1:5173', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=书总大纲', { timeout: 20000 })
// 先触发一次 UI 状态写入，确保 localStorage 里已有持久化骨架。
await page.locator('.nav button', { hasText: '剧情线' }).click()
await page.waitForSelector('.timeline-scroll', { timeout: 10000 })

await page.evaluate(() => {
  const raw = localStorage.getItem('plotloom-v6')
  if (!raw) throw new Error('missing plotloom state')
  const parsed = JSON.parse(raw)
  const state = parsed.state
  const book = state.books.find((item) => item.id === 'book-mist')
  const volume = book.volumes.find((item) => item.id === 'v1')
  const act = volume.acts.find((item) => item.kind === 'qi')
  const baseSegment = act.segments[0]
  const template = volume.scenes[0]
  const segments = []
  const clones = Array.from({ length: 400 }, (_, index) => {
    const versionId = `virt-ov-${index}`
    const sceneId = `virt-scene-${index}`
    const segmentId = `virt-seg-${index}`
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
      title: `虚拟场景 ${index}`,
      order: index + 1,
      container: { type: 'segment', segmentId },
      characterIds: [],
      outlineVersions: [
        {
          id: versionId,
          name: 'V1',
          text: '',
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
  // 100 条跨场景交汇线，用于验证只渲染与可视列相交的连接。
  book.connections = Array.from({ length: 100 }, (_, index) => ({
    id: `virt-conn-${index}`,
    fromType: 'scene',
    fromId: `virt-scene-${index * 4}`,
    toType: 'scene',
    toId: `virt-scene-${index * 4 + 20}`,
    kind: 'foreshadow',
    note: '虚拟交汇',
    fulfilled: false,
  }))
  state.view = 'timeline'
  state.activeBookId = 'book-mist'
  state.activeVolumeId = 'v1'
  state.activeDoc = { type: 'volumeOutline', volumeId: 'v1' }
  localStorage.setItem('plotloom-v6', JSON.stringify(parsed))
})

await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForSelector('.timeline-scroll', { timeout: 20000 })
await page.waitForSelector('.timeline-scroll[data-virtualized="true"]', {
  timeout: 10000,
})
await page.waitForTimeout(300)

const initial = await page.evaluate(() => {
  const scroll = document.querySelector('.timeline-scroll')
  return {
    scenes: document.querySelectorAll('.timeline-scene').length,
    start: Number(scroll?.getAttribute('data-virtual-start')),
    end: Number(scroll?.getAttribute('data-virtual-end')),
    label: document.querySelector('.timeline-label-sub')?.textContent,
    segments: document.querySelectorAll('.timeline-segment').length,
    connections: document.querySelectorAll('svg g[data-connection-id]').length,
  }
})
if (initial.scenes < 1 || initial.scenes > 80) {
  errors.push(`virtual initial scenes: ${initial.scenes}`)
}
if (initial.end - initial.start > 80) {
  errors.push(`virtual initial window: ${initial.start}-${initial.end}`)
}
if (!initial.label?.includes('400 场景')) {
  errors.push(`timeline label missing: ${initial.label}`)
}
if (initial.segments < 1 || initial.segments > 80) {
  errors.push(`virtual initial segments: ${initial.segments}`)
}
if (initial.connections < 1 || initial.connections > 60) {
  errors.push(`virtual initial connections: ${initial.connections}`)
}

await page.locator('.timeline-scroll').evaluate((element) => {
  // 滚到虚拟场景 399 附近（CELL_W + CELL_GAP = 170）。
  element.scrollLeft = 399 * 170
})
await page.waitForTimeout(400)
const atEnd = await page.evaluate(() => {
  const scroll = document.querySelector('.timeline-scroll')
  return {
    scenes: document.querySelectorAll('.timeline-scene').length,
    start: Number(scroll?.getAttribute('data-virtual-start')),
    end: Number(scroll?.getAttribute('data-virtual-end')),
    hasLateScene: [...document.querySelectorAll('.timeline-scene')].some(
      (element) => element.textContent?.includes('虚拟场景 399'),
    ),
    connections: document.querySelectorAll('svg g[data-connection-id]').length,
    hasLateConnection: !!document.querySelector(
      'svg g[data-connection-id="virt-conn-94"]',
    ),
  }
})
if (atEnd.scenes < 1 || atEnd.scenes > 80) {
  errors.push(`virtual end scenes: ${atEnd.scenes}`)
}
if (!(atEnd.start > initial.start)) {
  errors.push(`virtual window did not advance: ${initial.start} -> ${atEnd.start}`)
}
if (!atEnd.hasLateScene) {
  errors.push('late scene missing after horizontal scroll')
}
if (atEnd.connections > 60) {
  errors.push(`virtual end connections: ${atEnd.connections}`)
}
if (!atEnd.hasLateConnection) {
  errors.push('late crossing connection missing after horizontal scroll')
}

console.log(
  JSON.stringify(
    {
      virtual: true,
      initial,
      atEnd,
      errors,
    },
    null,
    2,
  ),
)
await browser.close()