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
await page.locator('.nav button', { hasText: '工作台' }).click()
await page.waitForSelector('.wb-tree', { timeout: 10000 })

// 构造一个大卷：单场段 400 场景 + 400 章，用于验证树和章树的垂直虚拟化。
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
  const outline = '场景大纲内容'.repeat(40)
  const segmentId = 'tree-seg-0'
  const sceneIds = []
  const scenes = Array.from({ length: 400 }, (_, index) => {
    const versionId = `tree-ov-${index}`
    const sceneId = `tree-scene-${index}`
    sceneIds.push(sceneId)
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
  volume.acts = [
    {
      ...act,
      segments: [
        {
          ...baseSegment,
          id: segmentId,
          index: 1,
          title: '大场段',
          sceneIds,
        },
      ],
      sceneIds: [],
    },
  ]
  volume.scenes = scenes
  volume.sublines = []
  volume.chapters = Array.from({ length: 400 }, (_, index) => ({
    id: `tree-chapter-${index}`,
    volumeId: 'v1',
    index: index + 1,
    title: `虚拟章 ${index}`,
    text: '正文内容'.repeat(20),
    targetWords: 0,
    status: 'draft',
    mappings: [],
  }))
  delete volume.freeZone
  state.view = 'workbench'
  state.leftPanel = 'structure'
  state.activeBookId = 'book-mist'
  state.activeVolumeId = 'v1'
  state.activeDoc = { type: 'volumeOutline', volumeId: 'v1' }
  localStorage.setItem('plotloom-v6', JSON.stringify(parsed))
})

await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForSelector('.wb-tree [data-node-type="act"]', { timeout: 20000 })

const structure = await page.evaluate(async () => {
  const clickChevron = async (selector) => {
    const row = document.querySelector(selector)
    if (!row) throw new Error(`missing row ${selector}`)
    const chevron = row.querySelector('.tree-chevron')
    if (chevron && chevron.getAttribute('aria-label') === '展开') {
      chevron.click()
      await new Promise((resolve) => setTimeout(resolve, 60))
    }
  }
  await clickChevron('[data-node-type="act"]')
  await clickChevron('[data-node-type="segment"]')
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const scroll = document.querySelector('.wb-tree .tree-scroll')
    if (scroll?.getAttribute('data-virtualized') === 'true') break
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  const scroll = document.querySelector('.wb-tree .tree-scroll')
  return {
    virtualized: scroll?.getAttribute('data-virtualized'),
    rows: Number(scroll?.getAttribute('data-tree-rows')),
    start: Number(scroll?.getAttribute('data-virtual-start')),
    end: Number(scroll?.getAttribute('data-virtual-end')),
    sceneRows: document.querySelectorAll('[data-node-type="scene"]').length,
    domRows: document.querySelectorAll('.tree-row').length,
  }
})

if (structure.virtualized !== 'true') {
  errors.push('structure tree not virtualized')
}
if (!(structure.rows > 400)) {
  errors.push(`structure tree row count: ${structure.rows}`)
}
if (structure.end - structure.start > 80) {
  errors.push(`structure tree window too wide: ${structure.start}-${structure.end}`)
}
if (structure.sceneRows < 1 || structure.sceneRows > 80) {
  errors.push(`structure tree scene rows: ${structure.sceneRows}`)
}

await page.locator('.wb-tree .tree-scroll').evaluate((element) => {
  element.scrollTop = element.scrollHeight
})
await page.waitForTimeout(400)
const structureEnd = await page.evaluate(() => {
  const scroll = document.querySelector('.wb-tree .tree-scroll')
  return {
    start: Number(scroll?.getAttribute('data-virtual-start')),
    end: Number(scroll?.getAttribute('data-virtual-end')),
    sceneRows: document.querySelectorAll('[data-node-type="scene"]').length,
    hasLast: [...document.querySelectorAll('[data-node-type="scene"]')].some(
      (element) => element.textContent?.includes('虚拟场景 399'),
    ),
  }
})
if (!(structureEnd.start > 0)) {
  errors.push('structure tree window did not advance')
}
if (!structureEnd.hasLast) {
  errors.push('structure tree missing last scene after scroll')
}
if (structureEnd.sceneRows > 80) {
  errors.push(`structure tree end scene rows: ${structureEnd.sceneRows}`)
}

// 章树：400 章应同样只挂载窗口内的行。
await page.locator('.wb-left-head .segmented button', { hasText: '章' }).click()
await page.waitForSelector(
  '.chapter-tree .tree-scroll[data-virtualized="true"]',
  { timeout: 10000 },
)
await page.waitForTimeout(200)

const chapters = await page.evaluate(() => {
  const scroll = document.querySelector('.chapter-tree .tree-scroll')
  return {
    virtualized: scroll?.getAttribute('data-virtualized'),
    rows: Number(scroll?.getAttribute('data-tree-rows')),
    start: Number(scroll?.getAttribute('data-virtual-start')),
    end: Number(scroll?.getAttribute('data-virtual-end')),
    chapterRows: document.querySelectorAll('[data-node-type="chapter"]').length,
    domRows: document.querySelectorAll('.chapter-tree .tree-row').length,
  }
})
if (chapters.virtualized !== 'true') {
  errors.push('chapter tree not virtualized')
}
if (!(chapters.rows >= 400)) {
  errors.push(`chapter tree row count: ${chapters.rows}`)
}
if (chapters.end - chapters.start > 80) {
  errors.push(`chapter tree window too wide: ${chapters.start}-${chapters.end}`)
}
if (chapters.chapterRows < 1 || chapters.chapterRows > 80) {
  errors.push(`chapter tree chapter rows: ${chapters.chapterRows}`)
}

await page.locator('.chapter-tree .tree-scroll').evaluate((element) => {
  element.scrollTop = element.scrollHeight
})
await page.waitForTimeout(400)
const chaptersEnd = await page.evaluate(() => {
  const scroll = document.querySelector('.chapter-tree .tree-scroll')
  return {
    start: Number(scroll?.getAttribute('data-virtual-start')),
    chapterRows: document.querySelectorAll('[data-node-type="chapter"]').length,
    hasLast: [...document.querySelectorAll('[data-node-type="chapter"]')].some(
      (element) => element.textContent?.includes('虚拟章 399'),
    ),
  }
})
if (!(chaptersEnd.start > 0)) {
  errors.push('chapter tree window did not advance')
}
if (!chaptersEnd.hasLast) {
  errors.push('chapter tree missing last chapter after scroll')
}
if (chaptersEnd.chapterRows > 80) {
  errors.push(`chapter tree end chapter rows: ${chaptersEnd.chapterRows}`)
}

console.log(
  JSON.stringify(
    {
      structure,
      structureEnd,
      chapters,
      chaptersEnd,
      errors,
    },
    null,
    2,
  ),
)
await browser.close()