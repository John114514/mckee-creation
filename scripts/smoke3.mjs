import { chromium } from 'playwright-core'
import { getEditorText, setEditorText } from './editor-helpers.mjs'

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

async function ensureScene(sceneId, segmentId, actId) {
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
  if (
    (await page
      .locator(`[data-node-type="sceneOutline"][data-node-id="${sceneId}"]`)
      .count()) === 0
  ) {
    await page.locator(`[data-node-type="scene"][data-node-id="${sceneId}"]`).click()
  }
}

async function openOutline() {
  await page
    .locator('[data-node-type="sceneOutline"][data-node-id="v1-qi-s2"]')
    .click()
  await page.waitForSelector('.doc-editor[data-doc-type="sceneOutline"]', {
    timeout: 8000,
  })
}

async function openDraft() {
  await page
    .locator('[data-node-type="sceneDraft"][data-node-id="v1-qi-s2"]')
    .click()
  await page.waitForSelector('.doc-editor[data-doc-type="sceneDraft"]', {
    timeout: 8000,
  })
}

await page.goto('http://127.0.0.1:5173', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=书总大纲', { timeout: 20000 })
await ensureScene('v1-qi-s2', 'v1-main-qi-seg-2', 'v1-main-qi')

// 1. 大纲版本
await openOutline()
let chips = await page.locator('.doc-version-chip').allTextContents()
if (JSON.stringify(chips) !== JSON.stringify(['V1', 'V2'])) {
  errors.push(`seed chips: ${JSON.stringify(chips)}`)
}
if ((await page.locator('.doc-version-chip.active').textContent()) !== 'V2') {
  errors.push('seed active version is not V2')
}
if (!(await getEditorText(page)).includes('备选版')) {
  errors.push('seed active V2 text missing')
}
await page.locator('.doc-version-chip', { hasText: 'V1' }).click()
if (!(await getEditorText(page)).includes('码头问话：')) {
  errors.push('switch to V1 failed')
}
await page.locator('.doc-version-chip', { hasText: 'V2' }).click()

// 2. 雏形基于 V1 / 当前 V2
await openDraft()
let banner = await page.locator('.doc-banner').innerText()
if (!banner.includes('基于 V1') || !banner.includes('V2')) {
  errors.push(`draft banner: ${banner}`)
}
const select = page.locator('.doc-version-row.compact select')
if ((await select.inputValue()) !== 'v1-qi-s2-ov2') {
  errors.push('draft version selector not at V2')
}
const draftText = await getEditorText(page)

// 3. 标记已复核：不清空雏形
await page.getByRole('button', { name: '标记已复核', exact: true }).click()
if ((await page.locator('.doc-banner').count()) !== 0) {
  errors.push('banner remains after reconcile')
}
if ((await getEditorText(page)) !== draftText) {
  errors.push('draft text changed after reconcile')
}

// 4. 切换 V1 -> 待复核；编辑雏形后按 V1 落定；再切 V2 -> 重新待复核
await select.selectOption({ label: 'V1' })
if ((await page.locator('.doc-banner').count()) !== 1) {
  errors.push('no stale banner after switching to V1')
}
await setEditorText(page, `${await getEditorText(page)}（按 V1 复写）`)
if ((await page.locator('.doc-banner').count()) !== 0) {
  errors.push('editing draft did not reconcile basis')
}
await select.selectOption({ label: 'V2' })
if ((await page.locator('.doc-banner').count()) !== 1) {
  errors.push('no stale banner after switching to V2')
}
await page.getByRole('button', { name: '标记已复核', exact: true }).click()
if ((await page.locator('.doc-banner').count()) !== 0) {
  errors.push('stale banner remains after re-reconcile')
}

// 5. 修改当前大纲 -> 待复核
await openOutline()
const originalOutline = await getEditorText(page)
await setEditorText(page, `${originalOutline}（修订）`)
await openDraft()
banner = await page.locator('.doc-banner').innerText()
if (!banner.includes('已修改')) errors.push(`revision banner: ${banner}`)
await page.getByRole('button', { name: '标记已复核', exact: true }).click()

// 6. 新增空版本、复制、重命名、删除
await openOutline()
await page.getByRole('button', { name: '+ 空版本', exact: true }).click()
chips = await page.locator('.doc-version-chip').allTextContents()
if (chips.length !== 3 || chips[2] !== 'V3') errors.push(`add chips: ${chips}`)
if ((await page.locator('.doc-version-chip.active').textContent()) !== 'V3') {
  errors.push('new empty version not active')
}
await setEditorText(page, 'V3 备选大纲。')

await page.getByRole('button', { name: '复制当前', exact: true }).click()
chips = await page.locator('.doc-version-chip').allTextContents()
if (chips.length !== 4 || chips[3] !== 'V4') errors.push(`copy chips: ${chips}`)
if ((await getEditorText(page)) !== 'V3 备选大纲。') {
  errors.push('copy version text mismatch')
}

await page.getByRole('button', { name: '重命名', exact: true }).click()
await page.waitForSelector('.dialog-panel', { timeout: 5000 })
await page.locator('[data-dialog-input]').fill('备选四')
await page.locator('[data-dialog-action="confirm"]').click()
chips = await page.locator('.doc-version-chip').allTextContents()
if (!chips.includes('备选四')) errors.push(`rename chips: ${chips}`)

await page.getByRole('button', { name: '删除', exact: true }).click()
await confirmCurrentDialog()
chips = await page.locator('.doc-version-chip').allTextContents()
if (chips.length !== 3) errors.push(`delete chips: ${chips}`)

// 7. 删除基于版本 -> “基于已删除版本”
await page.locator('.doc-version-chip', { hasText: 'V2' }).click()
await page.getByRole('button', { name: '删除', exact: true }).click()
await confirmCurrentDialog()
chips = await page.locator('.doc-version-chip').allTextContents()
if (chips.includes('V2')) errors.push(`V2 not deleted: ${chips}`)
await page.locator('.doc-version-chip', { hasText: 'V3' }).click()
await openDraft()
banner = await page.locator('.doc-banner').innerText()
if (!banner.includes('已删除版本')) {
  errors.push(`deleted basis banner: ${banner}`)
}

// 8. 只剩一版时删除按钮禁用
await openOutline()
await page.getByRole('button', { name: '删除', exact: true }).click()
await confirmCurrentDialog()
chips = await page.locator('.doc-version-chip').allTextContents()
if (chips.length !== 1) errors.push(`last version chips: ${chips}`)
if (!(await page.getByRole('button', { name: '删除', exact: true }).isDisabled())) {
  errors.push('delete last version should be disabled')
}

console.log(JSON.stringify({ chips, errors }, null, 2))
await browser.close()