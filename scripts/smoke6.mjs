import { chromium } from 'playwright-core'
import { focusEditor, setEditorText } from './editor-helpers.mjs'

const executablePath =
  process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
const checks = []
function check(name, condition, detail = '') {
  checks.push({ name, ok: Boolean(condition), detail })
  if (!condition) console.log(`FAIL ${name}${detail ? `: ${detail}` : ''}`)
}

const errors = []
function watchErrors(page, label) {
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${label} console: ${message.text()}`)
  })
  page.on('pageerror', (error) => errors.push(`${label} pageerror: ${error.message}`))
}

async function addPickerMock(context, autoSaveMs = null) {
  await context.addInitScript(({ autoSaveMs }) => {
    Object.defineProperty(window, 'showSaveFilePicker', {
      configurable: true,
      value: async () => {
        window.__pickerCalls = (window.__pickerCalls || 0) + 1
        const root = await navigator.storage.getDirectory()
        return root.getFileHandle('mckee-smoke.json', { create: true })
      },
    })
    if (autoSaveMs) {
      const realSetInterval = window.setInterval.bind(window)
      window.setInterval = (handler, timeout, ...args) =>
        realSetInterval(handler, timeout === 600000 ? autoSaveMs : timeout, ...args)
    }
  }, { autoSaveMs })
}

async function openApp(page) {
  await page.goto('http://127.0.0.1:5173', { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('text=书总大纲', { timeout: 20000 })
  await page.waitForSelector('.save-control', { timeout: 8000 })
}

async function readSaveState(page) {
  return page.evaluate(() => ({
    state: document.querySelector('[data-save-state]')?.getAttribute('data-save-state'),
    primary: document.querySelector('.save-location-btn')?.textContent,
    pickerCalls: window.__pickerCalls || 0,
  }))
}

async function readSavedFile(page) {
  return page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    const handle = await root.getFileHandle('mckee-smoke.json')
    const file = await handle.getFile()
    return file.text()
  })
}

// ---------- 主流程：绑定、Ctrl+S、刷新 ----------
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
await addPickerMock(context)
const page = await context.newPage()
watchErrors(page, 'main')
await openApp(page)
await page.waitForTimeout(300)
check(
  '初始保存状态为未绑定',
  (await readSaveState(page)).state === 'unbound',
)
await page.locator('[data-save-action="primary"]').click()
await page.waitForSelector('[data-save-state="saved"]', { timeout: 8000 })
const bound = await readSaveState(page)
check('选择保存位置后写入成功', bound.state === 'saved')
check('picker 只调用一次', bound.pickerCalls === 1)
check('绑定后主按钮变为保存', bound.primary === '保存')
const initialFile = await readSavedFile(page)
check(
  '保存文件为工作区格式（两本书）',
  JSON.parse(initialFile).format === 'mckee-creation' &&
    JSON.parse(initialFile).books.length === 2,
)

await setEditorText(page, 'Ctrl+S 本地文件保存测试')
await page.waitForTimeout(150)
check(
  '编辑后状态为待保存',
  (await readSaveState(page)).state === 'dirty',
)
await focusEditor(page)
await page.keyboard.press('Control+s')
await page.waitForTimeout(600)
check(
  '工作台 Ctrl+S 后状态已保存',
  (await readSaveState(page)).state === 'saved',
)
check(
  'Ctrl+S 写入正文到文件',
  (await readSavedFile(page)).includes('Ctrl+S 本地文件保存测试'),
)

// 设定页按 Ctrl+S 不应由工作台劫持
await setEditorText(page, '设定页不应保存这段文字')
await page.waitForTimeout(120)
await page.getByRole('button', { name: '设定', exact: true }).click()
await page.waitForSelector('.settings-tabs', { timeout: 8000 })
await page.keyboard.press('Control+s')
await page.waitForTimeout(300)
check(
  '离开工作台后 Ctrl+S 不写文件',
  !(await readSavedFile(page)).includes('设定页不应保存这段文字'),
)
await page.getByRole('button', { name: '工作台', exact: true }).click()
await focusEditor(page)
await page.keyboard.press('Control+s')
await page.waitForTimeout(500)
check(
  '回到工作台 Ctrl+S 继续保存',
  (await readSavedFile(page)).includes('设定页不应保存这段文字'),
)

check(
  '保存状态不进入 localStorage persist',
  await page.evaluate(() => {
    const raw = localStorage.getItem('plotloom-v6')
    if (!raw) return false
    const state = JSON.parse(raw).state
    return !('fileName' in state) &&
      !('saveStatus' in state) &&
      !('lastSavedAt' in state) &&
      !('handle' in state)
  }),
)

await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForSelector('text=书总大纲', { timeout: 20000 })
await page.waitForTimeout(500)
const reloaded = await readSaveState(page)
check(
  '刷新后从 IndexedDB 恢复句柄',
  reloaded.state === 'ready' || reloaded.state === 'needs-permission',
  reloaded.state,
)
check('刷新后主按钮仍为保存', reloaded.primary === '保存')
await page.locator('[data-save-action="menu"]').click()
check(
  '保存菜单显示文件名',
  (await page.locator('.save-menu-head').innerText()).includes('mckee-smoke.json'),
)
await page.keyboard.press('Escape')

// ---------- 自动保存（缩短定时器，仅测试） ----------
const autoContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
await addPickerMock(autoContext, 120)
const autoPage = await autoContext.newPage()
watchErrors(autoPage, 'auto')
await openApp(autoPage)
await autoPage.locator('[data-save-action="primary"]').click()
await autoPage.waitForSelector('[data-save-state="saved"]', { timeout: 8000 })
await setEditorText(autoPage, '自动保存定时器写入测试')
await autoPage.waitForTimeout(600)
check(
  '定时自动保存写入文件',
  (await readSavedFile(autoPage)).includes('自动保存定时器写入测试'),
)
check(
  '自动保存后状态为已保存',
  (await readSaveState(autoPage)).state === 'saved',
)

// ---------- 不支持 FSA 的下载回退 ----------
const fallbackContext = await browser.newContext({
  viewport: { width: 1440, height: 900 },
})
await fallbackContext.addInitScript(() => {
  Object.defineProperty(window, 'showSaveFilePicker', {
    configurable: true,
    value: undefined,
  })
})
const fallbackPage = await fallbackContext.newPage()
watchErrors(fallbackPage, 'fallback')
await openApp(fallbackPage)
await fallbackPage.waitForTimeout(300)
const fallbackState = await readSaveState(fallbackPage)
check('不支持 API 时状态为仅下载', fallbackState.state === 'unsupported')
check('不支持 API 时主按钮为下载 JSON', fallbackState.primary === '下载 JSON')
const downloadPromise = fallbackPage.waitForEvent('download')
await fallbackPage.locator('[data-save-action="primary"]').click()
const download = await downloadPromise
check(
  '下载回退文件名正确',
  download.suggestedFilename() === 'mckee-data.json',
  download.suggestedFilename(),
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