import { chromium } from 'playwright-core'

const executablePath =
  process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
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

async function geometry() {
  return page.evaluate(() => {
    const parsePoint = (value) => {
      const match = value.match(/translate\(([-\d.]+) ([-\d.]+)\)/)
      return match ? { x: Number(match[1]), y: Number(match[2]) } : null
    }
    const circles = [...document.querySelectorAll('.net-org')].map((group) => {
      const circle = group.querySelector('circle')
      return {
        id: group.dataset.orgId,
        members: (group.dataset.memberIds || '').split(',').filter(Boolean),
        r: Number(circle.getAttribute('r')),
        cx: Number(circle.getAttribute('cx')),
        cy: Number(circle.getAttribute('cy')),
      }
    })
    const points = [...document.querySelectorAll('.net-person')].map((group) => ({
      id: group.dataset.charId,
      orgIds: (group.dataset.orgIds || '').split(',').filter(Boolean),
      ...parsePoint(group.getAttribute('transform')),
    }))
    return { circles, points }
  })
}

function inside(point, circle, margin = 0.6) {
  return (
    Math.hypot(point.x - circle.cx, point.y - circle.cy) <=
    circle.r + margin
  )
}

function contains(inner, outer, margin = 0.75) {
  return (
    Math.hypot(inner.cx - outer.cx, inner.cy - outer.cy) + inner.r <=
    outer.r + margin
  )
}

async function openNetwork() {
  await page.getByRole('button', { name: '设定', exact: true }).click()
  await page.getByRole('button', { name: '关系网', exact: true }).click()
  await page.waitForSelector('.network-svg', { timeout: 8000 })
}

async function chooseVolume(label) {
  await page
    .locator('.network-toolbar .volume-switch button')
    .filter({ hasText: label })
    .click()
  await page.waitForTimeout(350)
}

await page.goto('http://127.0.0.1:5173', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=书总大纲', { timeout: 20000 })
await openNetwork()
await chooseVolume('第一卷')

const v1 = await geometry()
check('v1 组织圈=8', v1.circles.length === 8, `${v1.circles.length}`)
check('v1 人物点=7', v1.points.length === 7, `${v1.points.length}`)

const byOrg = new Map(v1.circles.map((circle) => [circle.id, circle]))
const byChar = new Map(v1.points.map((point) => [point.id, point]))

for (const pair of [
  ['org-old-police', 'org-gov'],
  ['org-old-police', 'org-city'],
  ['org-old-police', 'org-cn'],
  ['org-gov', 'org-city'],
  ['org-gov', 'org-cn'],
  ['org-port', 'org-city'],
  ['org-us', 'org-port'],
  ['org-daily', 'org-cn'],
  ['org-union', 'org-cn'],
]) {
  const inner = byOrg.get(pair[0])
  const outer = byOrg.get(pair[1])
  check(
    `组织包含 ${pair[0]} ⊂ ${pair[1]}`,
    inner && outer && contains(inner, outer),
    inner && outer
      ? `d=${Math.hypot(inner.cx - outer.cx, inner.cy - outer.cy).toFixed(1)} r=${inner.r.toFixed(1)}+${outer.r.toFixed(1)}`
      : 'missing',
  )
}

for (const point of v1.points) {
  for (const orgId of point.orgIds) {
    const circle = byOrg.get(orgId)
    check(
      `v1 ${point.id} 在 ${orgId} 内`,
      circle && inside(point, circle),
      circle ? '' : '圆缺失',
    )
  }
}

check(
  'v1 艾琳兼属美国/市政府/港务局且不在中国',
  byChar.get('c-erin')?.orgIds.includes('org-us') &&
    byChar.get('c-erin')?.orgIds.includes('org-city') &&
    byChar.get('c-erin')?.orgIds.includes('org-port') &&
    !byChar.get('c-erin')?.orgIds.includes('org-cn'),
)
check(
  'v1 林父兼属中国/政府/市政府/港务局',
  ['org-cn', 'org-gov', 'org-city', 'org-port'].every((id) =>
    byChar.get('c-linfu')?.orgIds.includes(id),
  ),
)
check(
  'v1 林栀在中国圈与日报圈内',
  inside(byChar.get('c-lin'), byOrg.get('org-cn')) &&
    inside(byChar.get('c-lin'), byOrg.get('org-daily')),
)
check(
  'v1 艾琳不在中国圈内',
  !inside(byChar.get('c-erin'), byOrg.get('org-cn'), -1),
)

const edgeInfo = await page.evaluate(() => {
  const result = {}
  for (const group of document.querySelectorAll('.net-relation')) {
    const visible = group.querySelectorAll('path')[1]
    result[group.dataset.relId] = {
      markerStart: visible?.getAttribute('marker-start') || '',
      markerEnd: visible?.getAttribute('marker-end') || '',
    }
  }
  return result
})
check('v1 关系箭头=7', Object.keys(edgeInfo).length === 7, `${Object.keys(edgeInfo).length}`)
check(
  '单向师徒无起点箭头',
  edgeInfo['r-zhou-shen'] &&
    !edgeInfo['r-zhou-shen'].markerStart &&
    edgeInfo['r-zhou-shen'].markerEnd,
)
check(
  '双向合作两端箭头',
  edgeInfo['r-shen-lin'] &&
    edgeInfo['r-shen-lin'].markerStart &&
    edgeInfo['r-shen-lin'].markerEnd,
)

// 自适应布局 + 箭头/人物点视觉参数
const layoutInfo = await page.evaluate(() => {
  const get = (selector) => document.querySelector(selector)
  const box = (element) => {
    if (!element) return null
    const rect = element.getBoundingClientRect()
    return { x: rect.x, y: rect.y, w: rect.width, h: rect.height, bottom: rect.bottom }
  }
  const view = get('.settings-view')
  const svg = get('.network-svg')
  const visiblePath = get('[data-rel-id="r-zhou-shen"] path:nth-child(2)')
  const personCircle = get('[data-char-id="c-shen"] circle:nth-child(1)')
  const visualCircle = get('[data-char-id="c-shen"] circle:nth-child(2)')
  const markers = [...document.querySelectorAll('marker')].map((marker) => ({
    units: marker.getAttribute('markerUnits'),
    width: marker.getAttribute('markerWidth'),
  }))
  return {
    viewClass: view?.className || '',
    viewScrollHeight: view?.scrollHeight ?? 0,
    viewClientHeight: view?.clientHeight ?? 0,
    panel: box(get('.network-graph-panel')),
    svgHeight: box(svg)?.h ?? 0,
    svgMaxHeight: svg ? getComputedStyle(svg).maxHeight : '',
    visibleStrokeWidth: Number(visiblePath?.getAttribute('stroke-width')),
    hitRadius: Number(personCircle?.getAttribute('r')),
    visualRadius: Number(visualCircle?.getAttribute('r')),
    markers,
  }
})
check(
  '关系网使用自适应视图类',
  layoutInfo.viewClass.includes('settings-view-network'),
)
check(
  '关系图面板底边距视口 20px',
  layoutInfo.panel && Math.abs(layoutInfo.panel.bottom - (1000 - 20)) <= 2,
  layoutInfo.panel ? `${layoutInfo.panel.bottom}` : 'missing',
)
check(
  '关系网页面无整页纵向滚动',
  layoutInfo.viewScrollHeight <= layoutInfo.viewClientHeight + 1,
  `${layoutInfo.viewScrollHeight}/${layoutInfo.viewClientHeight}`,
)
check('关系图 SVG 无 660 高度上限', layoutInfo.svgMaxHeight === 'none')
check(
  '关系图高度吃掉可用空间',
  layoutInfo.svgHeight > 500,
  `${layoutInfo.svgHeight}`,
)
check(
  '关系箭头线宽已减细',
  layoutInfo.visibleStrokeWidth === 1.15,
  `${layoutInfo.visibleStrokeWidth}`,
)
check(
  '箭头 marker 固定 6px 且不随线宽缩放',
  layoutInfo.markers.length > 0 &&
    layoutInfo.markers.every(
      (marker) =>
        marker.units === 'userSpaceOnUse' &&
        Number(marker.width) === 6,
    ),
  JSON.stringify(layoutInfo.markers.slice(0, 3)),
)
check(
  '人物点为 r8、命中区 r17',
  layoutInfo.visualRadius === 8 && layoutInfo.hitRadius === 17,
  `${layoutInfo.visualRadius}/${layoutInfo.hitRadius}`,
)
check(
  '组织圈内部为透明（无填充）',
  (await page
    .locator('[data-org-id="org-cn"] circle')
    .first()
    .getAttribute('fill')) === 'none',
)
check(
  '设定页不再显示主角提示段',
  (await page.locator('.settings-view .page-hint').count()) === 0,
)

// 滚轮缩放：以光标为锚点，适应复位
const parseViewBox = (value) => value.split(/\s+/).map(Number)
const baseBox = parseViewBox(
  await page.locator('.network-svg').getAttribute('viewBox'),
)
const shenCircle = page.locator('[data-char-id="c-shen"] circle').nth(1)
const shenBefore = await shenCircle.boundingBox()
await page.mouse.move(
  shenBefore.x + shenBefore.width / 2,
  shenBefore.y + shenBefore.height / 2,
)
await page.mouse.wheel(0, -240)
await page.waitForTimeout(250)
const zoomed = await page.evaluate(() => {
  const svg = document.querySelector('.network-svg')
  return {
    viewBox: svg?.getAttribute('viewBox') || '',
    level: document.querySelector('.network-zoom-level')?.textContent || '',
    strokeWidth: Number(
      document
        .querySelector('[data-rel-id="r-zhou-shen"] path:nth-child(2)')
        ?.getAttribute('stroke-width'),
    ),
  }
})
const zoomedBox = parseViewBox(zoomed.viewBox)
check(
  '滚轮向上放大：viewBox 变窄',
  zoomedBox[2] < baseBox[2] * 0.98,
  `${baseBox[2]} -> ${zoomedBox[2]}`,
)
check('缩放百分比更新', zoomed.level !== '100%', zoomed.level)
const shenAfter = await shenCircle.boundingBox()
check(
  '滚轮缩放以光标为锚点',
  Math.hypot(
    shenAfter.x + shenAfter.width / 2 - (shenBefore.x + shenBefore.width / 2),
    shenAfter.y + shenAfter.height / 2 - (shenBefore.y + shenBefore.height / 2),
  ) < 2.5,
)
const svgBox = await page.locator('.network-svg').boundingBox()
await page.mouse.move(svgBox.x + 5, svgBox.y + svgBox.height / 2)
await page.mouse.down()
await page.mouse.move(
  svgBox.x + 45,
  svgBox.y + svgBox.height / 2 + 24,
  { steps: 5 },
)
await page.mouse.up()
await page.waitForTimeout(200)
const pannedBox = parseViewBox(
  await page.locator('.network-svg').getAttribute('viewBox'),
)
check(
  '放大后空白拖拽可平移视图',
  Math.abs(pannedBox[0] - zoomedBox[0]) > 1 ||
    Math.abs(pannedBox[1] - zoomedBox[1]) > 1,
  `${zoomedBox[0]},${zoomedBox[1]} -> ${pannedBox[0]},${pannedBox[1]}`,
)
await page.locator('[data-zoom-action="fit"]').click()
await page.waitForTimeout(250)
const fitBox = parseViewBox(
  await page.locator('.network-svg').getAttribute('viewBox'),
)
check(
  '适应按钮恢复基准 viewBox',
  fitBox.every((value, index) => Math.abs(value - baseBox[index]) < 0.5),
  `${baseBox.join(',')} vs ${fitBox.join(',')}`,
)
check(
  '适应后缩放显示 100%',
  (await page.locator('.network-zoom-level').innerText()) === '100%',
)

// 选中人物：高亮自己和所在组织，其它组织变淡
await page.locator('[data-char-id="c-shen"] circle').nth(1).click()
await page.waitForTimeout(200)
const dimmed = await page.evaluate(() => {
  const out = {}
  for (const group of document.querySelectorAll('.net-org')) {
    out[group.dataset.orgId] = group.getAttribute('opacity')
  }
  return out
})
check('选中沈砚后旧警局仍高亮', dimmed['org-old-police'] === '1')
check('选中沈砚后雾港日报变淡', dimmed['org-daily'] === '0.18')
check(
  '选中人物后主点放大到 r10',
  Number(
    await page
      .locator('[data-char-id="c-shen"] circle')
      .nth(1)
      .getAttribute('r'),
  ) === 10,
)
check(
  '人物 inspector 显示沈砚',
  await page.locator('.network-inspector-title').innerText() === '沈砚',
)

// 组织集合关系摘要
await page.locator('.network-svg').dispatchEvent('click')
await page.locator('.network-org-item').filter({ hasText: '旧警局' }).click()
await page.waitForTimeout(200)
const oldPoliceSetText = await page
  .locator('.network-inspector')
  .innerText()
check(
  '旧警局集合关系显示被中国/政府/市政府包含',
  oldPoliceSetText.includes('被包含于') &&
    oldPoliceSetText.includes('中国') &&
    oldPoliceSetText.includes('中国政府') &&
    oldPoliceSetText.includes('雾港市政府'),
)

// 第二卷
await chooseVolume('第二卷')
const v2 = await geometry()
check('v2 组织圈=7（日报消失）', v2.circles.length === 7, `${v2.circles.length}`)
check(
  'v2 旧警局不含沈砚',
  !v2.circles
    .find((circle) => circle.id === 'org-old-police')
    ?.members.includes('c-shen'),
)
check(
  'v2 旧警局含周放',
  v2.circles
    .find((circle) => circle.id === 'org-old-police')
    ?.members.includes('c-zhou'),
)
check(
  'v2 无雾港日报圈',
  !v2.circles.some((circle) => circle.id === 'org-daily'),
)
const v2Changes = await page.locator('.network-change-strip').innerText()
check('v2 变化含沈砚离开旧警局', v2Changes.includes('沈砚 离开 旧警局'))
check('v2 变化含林栀离开日报', v2Changes.includes('林栀 离开 雾港日报'))
check('v2 变化含沈砚→周放', v2Changes.includes('沈砚 → 周放'))
check(
  'v2 艾琳仍在港务局',
  v2.circles
    .find((circle) => circle.id === 'org-port')
    ?.members.includes('c-erin'),
)

// 第三卷
await chooseVolume('第三卷')
const v3 = await geometry()
check('v3 组织圈=6', v3.circles.length === 6, `${v3.circles.length}`)
check(
  'v3 沈砚回到旧警局',
  v3.circles
    .find((circle) => circle.id === 'org-old-police')
    ?.members.includes('c-shen'),
)
check(
  'v3 周放离开旧警局',
  !v3.circles
    .find((circle) => circle.id === 'org-old-police')
    ?.members.includes('c-zhou'),
)
const moreButton = page.locator('.network-change-more')
check('v3 出现展开更多变化', (await moreButton.count()) === 1)
if ((await moreButton.count()) === 1) {
  await moreButton.click()
  const v3Changes = await page.locator('.network-change-strip').innerText()
  check('v3 展开后含林父离开港务局', v3Changes.includes('林父 离开 港务局'))
  check('v3 展开后含艾琳离开市政府', v3Changes.includes('艾琳 离开 雾港市政府'))
  await moreButton.click()
}
check(
  'v3 林栀↔林父关系已结束',
  (await page.locator('[data-rel-id="r-lin-linfu"]').count()) === 0,
)

// 回到第一卷做编辑
await chooseVolume('第一卷')

// 添加组织、改名、删除
const beforeOrgCount = await page.locator('.net-org').count()
await page
  .locator('.network-toolbar button', { hasText: '+ 组织' })
  .click()
await page.waitForTimeout(150)
check(
  '添加组织后仍无成员圈（空组织不画圈）',
  (await page.locator('.net-org').count()) === beforeOrgCount,
)
await page.locator('.net-title-input').fill('临时组织')
check(
  '新组织 inspector 可改名',
  (await page.locator('.net-title-input').inputValue()) === '临时组织',
)
await page.getByRole('button', { name: '删除组织', exact: true }).click()
await confirmCurrentDialog()
await page.waitForTimeout(150)
const orgListCount = await page.locator('.network-org-item').count()
check('删除组织后组织列表恢复', orgListCount === 8, `${orgListCount}`)

// 为阿澈的姐姐添加日报归属
await page.locator('[data-char-id="c-sister"] circle').nth(1).click()
const addMembershipForm = page
  .locator('.net-form')
  .filter({ has: page.locator('select[name="organizationId"]') })
await addMembershipForm
  .locator('select[name="organizationId"]')
  .selectOption('org-daily')
await addMembershipForm.locator('button[type="submit"]').click()
await page.waitForTimeout(300)
const sister = (await geometry()).points.find((point) => point.id === 'c-sister')
check(
  '添加归属后姐姐属于日报',
  sister?.orgIds.includes('org-daily'),
)
const dailyCircle = (await geometry()).circles.find(
  (circle) => circle.id === 'org-daily',
)
check(
  '姐姐的点落在日报圈内',
  dailyCircle && sister && inside(sister, dailyCircle),
)

// 添加关系：林栀 ↔ 艾琳
await page.locator('[data-char-id="c-lin"] circle').nth(1).click()
const addRelationForm = page
  .locator('.net-form')
  .filter({ has: page.locator('select[name="toCharacter"]') })
await addRelationForm
  .locator('select[name="toCharacter"]')
  .selectOption('c-erin')
await addRelationForm
  .locator('select[name="kind"]')
  .selectOption('friend')
await addRelationForm
  .locator('select[name="direction"]')
  .selectOption('two-way')
const edgesBefore = await page.locator('.net-relation').count()
await addRelationForm.locator('button[type="submit"]').click()
await page.waitForTimeout(300)
check(
  '添加关系后箭头 +1',
  (await page.locator('.net-relation').count()) === edgesBefore + 1,
)

// 结束艾琳↔林父关系（从林父的人物 inspector 进入）
await page.locator('[data-char-id="c-linfu"] circle').nth(1).click()
const relationSection = page.locator('.network-inspector-section', {
  hasText: '人物关系',
})
await relationSection
  .locator('.network-link-row')
  .filter({ hasText: '艾琳' })
  .first()
  .click()
await page.waitForTimeout(150)
check(
  '关系 inspector 可打开',
  (await page.locator('.network-inspector-title').innerText()) === '人物关系',
)
await page.getByRole('button', { name: '结束于本卷', exact: true }).click()
await page.waitForTimeout(150)
await chooseVolume('第二卷')
check(
  '结束于第一卷后第二卷无艾琳↔林父箭头',
  (await page.locator('[data-rel-id="r-erin-linfu"]').count()) === 0,
)
await chooseVolume('第一卷')
check(
  '第一卷仍能看到艾琳↔林父箭头',
  (await page.locator('[data-rel-id="r-erin-linfu"]').count()) === 1,
)

// 批量加入：旧警局当前成员加入港务局
await page.locator('.network-svg').dispatchEvent('click')
await page.locator('.network-org-item').filter({ hasText: '旧警局' }).click()
const bulkForm = page
  .locator('.net-form')
  .filter({ has: page.locator('select[name="targetOrg"]') })
await bulkForm.locator('select[name="targetOrg"]').selectOption('org-port')
await bulkForm.locator('button[type="submit"]').click()
await page.waitForTimeout(300)
const portCircle = (await geometry()).circles.find(
  (circle) => circle.id === 'org-port',
)
check(
  '批量加入后港务局成员含沈砚/周放',
  portCircle?.members.includes('c-shen') &&
    portCircle?.members.includes('c-zhou'),
)
await page.locator('.network-svg').dispatchEvent('click')
await page.locator('.network-org-item').filter({ hasText: '港务局' }).click()
await page.waitForTimeout(200)
const bulkInspectorText = await page.locator('.network-inspector').innerText()
check(
  '批量加入后港务局包含旧警局',
  bulkInspectorText.includes('完全包含') &&
    bulkInspectorText.includes('旧警局'),
)

// 刷新持久化
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForSelector('.settings-tabs', { timeout: 20000 })
await openNetwork()
await chooseVolume('第一卷')
const reloaded = await geometry()
const reloadedPort = reloaded.circles.find(
  (circle) => circle.id === 'org-port',
)
check(
  '刷新后港务局成员区间仍保存',
  reloadedPort?.members.includes('c-shen') &&
    reloadedPort?.members.includes('c-zhou'),
)
const reloadedDaily = reloaded.circles.find(
  (circle) => circle.id === 'org-daily',
)
check(
  '刷新后姐姐的日报归属仍保存',
  reloadedDaily?.members.includes('c-sister'),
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