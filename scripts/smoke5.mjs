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

async function confirmCurrentDialog() {
  await page.waitForSelector('.dialog-panel', { timeout: 5000 })
  await page.locator('[data-dialog-action="confirm"]').click()
}

async function cancelCurrentDialog() {
  await page.waitForSelector('.dialog-panel', { timeout: 5000 })
  await page.locator('[data-dialog-action="cancel"]').click()
}

const checks = []
function check(name, condition, detail = '') {
  checks.push({ name, ok: Boolean(condition), detail })
  if (!condition) console.log(`FAIL ${name}${detail ? `: ${detail}` : ''}`)
}

async function readState() {
  return page.evaluate(() => {
    const raw = localStorage.getItem('plotloom-v6')
    return raw ? JSON.parse(raw).state : null
  })
}

async function openWorkbench() {
  await page.getByRole('button', { name: '工作台', exact: true }).click()
  await page.waitForSelector('.workbench-layout', { timeout: 8000 })
}

function volumeRefs(volume) {
  return {
    scenes: volume.scenes.map((scene) => scene.id),
    acts: [
      ...volume.acts.map((act) => act.id),
      ...volume.sublines.flatMap((line) => line.acts.map((act) => act.id)),
    ],
    segments: volume.acts.flatMap((act) =>
      act.segments.map((segment) => segment.id),
    ),
    chapters: volume.chapters.map((chapter) => chapter.id),
  }
}

function danglingRefs(book, refs) {
  const sceneIds = new Set(refs.scenes)
  const actIds = new Set(refs.acts)
  const segmentIds = new Set(refs.segments)
  return {
    connections: book.connections.filter(
      (connection) =>
        (connection.fromType === 'scene' && sceneIds.has(connection.fromId)) ||
        (connection.fromType === 'act' && actIds.has(connection.fromId)) ||
        (connection.fromType === 'segment' &&
          segmentIds.has(connection.fromId)) ||
        (connection.toType === 'scene' && sceneIds.has(connection.toId)) ||
        (connection.toType === 'act' && actIds.has(connection.toId)) ||
        (connection.toType === 'segment' && segmentIds.has(connection.toId)),
    ),
    events: book.events.filter(
      (event) => event.sceneId && sceneIds.has(event.sceneId),
    ),
    memberships: book.memberships.filter(
      (membership) =>
        membership.fromVolumeId === 'v2' || membership.toVolumeId === 'v2',
    ),
    relations: book.characterRelations.filter(
      (relation) =>
        relation.fromVolumeId === 'v2' || relation.toVolumeId === 'v2',
    ),
    scenes: book.volumes.flatMap((volume) =>
      volume.scenes.filter((scene) => sceneIds.has(scene.id)),
    ),
  }
}

function docTargetExists(book, doc, activeVolumeId) {
  if (!book || !doc) return false
  if (doc.type === 'bookOutline') return true
  if (doc.type === 'volumeOutline') {
    return book.volumes.some((volume) => volume.id === doc.volumeId)
  }
  if (doc.type === 'chapter') {
    return book.volumes.some((volume) =>
      volume.chapters.some((chapter) => chapter.id === doc.chapterId),
    )
  }
  return book.volumes.some(
    (volume) =>
      volume.id === activeVolumeId &&
      volume.scenes.some((scene) => scene.id === doc.sceneId),
  )
}

await page.goto('http://127.0.0.1:5173', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=书总大纲', { timeout: 20000 })
// 触发一次状态写入，保证 localStorage 有初始快照
await page
  .locator('[data-node-type="volumeOutline"][data-node-id="v1"]')
  .click()
await page.waitForTimeout(200)

let state = await readState()
check('初始卷数=3', state?.books?.[0]?.volumes?.length === 3)
check(
  '卷行有删除卷按钮',
  (await page.locator('[data-action="remove-volume"]').count()) === 3,
)

// 取消删除
await page
  .locator('[data-node-type="volume"][data-node-id="v2"] [data-action="remove-volume"]')
  .click()
await page.waitForSelector('.dialog-panel', { timeout: 5000 })
const cancelMessage = await page.locator('.dialog-message').innerText()
check(
  '确认框打开时节点仍存在',
  (await page.locator('[data-node-type="volume"][data-node-id="v2"]').count()) === 1,
)
state = await readState()
check('取消前状态仍为 3 卷', state?.books?.[0]?.volumes?.length === 3)
await cancelCurrentDialog()
await page.waitForTimeout(200)
state = await readState()
check('取消删除后仍有 3 卷', state?.books?.[0]?.volumes?.length === 3)
check(
  '删除卷确认文案说明不可撤销',
  cancelMessage.includes('不可撤销') && cancelMessage.includes('人物关系'),
  cancelMessage,
)

// 新增场段
const act = '[data-node-type="act"][data-node-id="v1-main-qi"]'
if ((await page.locator(`${act} [data-action="add-segment"]`).count()) === 0) {
  await page.locator('[data-node-type="volume"][data-node-id="v1"]').click()
  await page.waitForTimeout(150)
}
const segmentCountBefore = state.books[0].volumes
  .find((volume) => volume.id === 'v1')
  .acts.find((item) => item.id === 'v1-main-qi').segments.length
await page.locator(`${act} [data-action="add-segment"]`).click()
await page.waitForTimeout(250)
state = await readState()
const v1 = state.books[0].volumes.find((volume) => volume.id === 'v1')
const qi = v1.acts.find((item) => item.id === 'v1-main-qi')
const newSegment = qi.segments[qi.segments.length - 1]
check(
  '新增场段 index/title 正确',
  newSegment &&
    newSegment.index === segmentCountBefore + 1 &&
    newSegment.title === `场段 ${newSegment.index}`,
  JSON.stringify(newSegment),
)
check(
  '场段行可渲染新增场段',
  (await page
    .locator(`[data-node-type="segment"][data-node-id="${newSegment.id}"]`)
    .count()) === 1,
)

// 在新场段新增场景，然后删场景
const segmentRow = `[data-node-type="segment"][data-node-id="${newSegment.id}"]`
await page.locator(`${segmentRow} [data-action="add-scene"]`).click()
await page.waitForTimeout(300)
state = await readState()
const firstNewSceneId = state.activeDoc.sceneId
check(
  '跨卷/新增场段新增场景落入正确卷',
  state.books[0].volumes
    .find((volume) => volume.id === 'v1')
    .scenes.some((scene) => scene.id === firstNewSceneId),
)
await page
  .locator(
    `[data-node-type="scene"][data-node-id="${firstNewSceneId}"] [data-action="remove-scene"]`,
  )
  .click()
await page.waitForSelector('.dialog-panel', { timeout: 5000 })
const deleteSceneMessage = await page.locator('.dialog-message').innerText()
check(
  '删除场景确认框打开时场景仍存在',
  (await page.locator(`[data-node-type="scene"][data-node-id="${firstNewSceneId}"]`).count()) === 1,
)
await confirmCurrentDialog()
await page.waitForTimeout(250)
state = await readState()
const allVolumes = state.books[0].volumes
const noSceneRefs =
  !allVolumes.some((volume) =>
    volume.scenes.some((scene) => scene.id === firstNewSceneId),
  ) &&
  !allVolumes.some((volume) =>
    volume.acts.some((item) =>
      item.segments.some((segment) =>
        segment.sceneIds.includes(firstNewSceneId),
      ),
    ),
  ) &&
  !state.books[0].connections.some(
    (connection) =>
      (connection.fromType === 'scene' &&
        connection.fromId === firstNewSceneId) ||
      (connection.toType === 'scene' && connection.toId === firstNewSceneId),
  ) &&
  !state.books[0].events.some((event) => event.sceneId === firstNewSceneId)
check('删除场景清理所有引用', noSceneRefs)
check('删除场景有确认文案', deleteSceneMessage.includes('正文不会自动删除'))

// 再新增一个场景，然后删除场段级联
await page.locator(`${segmentRow} [data-action="add-scene"]`).click()
await page.waitForTimeout(300)
state = await readState()
const secondNewSceneId = state.activeDoc.sceneId
await page.locator(`${segmentRow} [data-action="remove-segment"]`).click()
await page.waitForSelector('.dialog-panel', { timeout: 5000 })
const deleteSegmentMessage = await page.locator('.dialog-message').innerText()
await confirmCurrentDialog()
await page.waitForTimeout(250)
state = await readState()
const v1AfterSegment = state.books[0].volumes.find(
  (volume) => volume.id === 'v1',
)
const qiAfterSegment = v1AfterSegment.acts.find(
  (item) => item.id === 'v1-main-qi',
)
check(
  '删除场段后场段数恢复',
  qiAfterSegment.segments.length === segmentCountBefore,
  `${qiAfterSegment.segments.length}/${segmentCountBefore}`,
)
check(
  '删除场段级联删除场景',
  !v1AfterSegment.scenes.some((scene) => scene.id === secondNewSceneId),
)
check(
  '删除场段场段 index 连续',
  qiAfterSegment.segments.every(
    (segment, index) => segment.index === index + 1,
  ),
)
check('删除场段有确认文案', deleteSegmentMessage.includes('场景会一并删除'))

// 删除中间卷 v2
await page
  .locator('[data-node-type="volume"][data-node-id="v2"]')
  .click()
await page.waitForTimeout(200)
await page
  .locator('[data-node-type="volumeOutline"][data-node-id="v2"]')
  .click()
await page.waitForTimeout(200)
state = await readState()
const bookBefore = state.books[0]
const v2 = bookBefore.volumes.find((volume) => volume.id === 'v2')
const refs = volumeRefs(v2)
await page
  .locator('[data-node-type="volume"][data-node-id="v2"] [data-action="remove-volume"]')
  .click()
await page.waitForSelector('.dialog-panel', { timeout: 5000 })
const volumeMessage = await page.locator('.dialog-message').innerText()
await confirmCurrentDialog()
await page.waitForTimeout(400)
state = await readState()
const bookAfter = state.books[0]
const ids = bookAfter.volumes.map((volume) => volume.id)
const dangling = danglingRefs(bookAfter, refs)
check('删除卷后剩余 v1/v3', ids.join(',') === 'v1,v3', ids.join(','))
check('删除卷清理连接端点', dangling.connections.length === 0)
check('删除卷清理事件场景引用', dangling.events.length === 0)
check('删除卷修复人物归属区间', dangling.memberships.length === 0)
check('删除卷修复人物关系区间', dangling.relations.length === 0)
check('删除卷清理剩余卷中的被删场景', dangling.scenes.length === 0)
check(
  '删除卷 activeDoc 有效',
  docTargetExists(bookAfter, state.activeDoc, state.activeVolumeId),
  JSON.stringify(state.activeDoc),
)
check(
  '删除卷 activeVolume 有效',
  bookAfter.volumes.some((volume) => volume.id === state.activeVolumeId),
)
check('删除卷确认文案含场景/章/不可撤销', volumeMessage.includes('不可撤销'))
check(
  '结构树卷行变为 2',
  (await page.locator('[data-node-type="volume"]').count()) === 2,
)

await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=书总大纲', { timeout: 20000 })
await page.waitForTimeout(200)
state = await readState()
check(
  '刷新后删除卷仍持久化',
  state.books[0].volumes.map((volume) => volume.id).join(',') === 'v1,v3',
)

// 关系网只剩两个时期
await page.getByRole('button', { name: '设定', exact: true }).click()
await page.getByRole('button', { name: '关系网', exact: true }).click()
await page.waitForSelector('.network-svg', { timeout: 8000 })
check(
  '关系网时期按钮剩 2 个',
  (await page.locator('.network-toolbar .volume-switch button').count()) === 2,
)

// 回到工作台，删除到只剩一卷，检查护栏
await openWorkbench()
await page.waitForTimeout(200)
await page
  .locator('[data-node-type="volume"][data-node-id="v1"] [data-action="remove-volume"]')
  .click()
await confirmCurrentDialog()
await page.waitForTimeout(350)
state = await readState()
check('至少保留一卷', state.books[0].volumes.length === 1)
const lastDelete = page.locator('[data-action="remove-volume"]')
check(
  '最后一卷删除按钮禁用',
  (await lastDelete.count()) === 1 && (await lastDelete.isDisabled()),
)

console.log(
  JSON.stringify(
    {
      total: checks.length,
      failed: checks.filter((item) => !item.ok).length,
      failures: checks.filter((item) => !item.ok),
      errors,
    },
    null,
    2,
  ),
)
await browser.close()
if (checks.some((item) => !item.ok) || errors.length > 0) {
  process.exitCode = 1
}