import { chromium } from 'playwright-core'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// 大库冷启动与重复打开基准。
//
// 每次冷启动都使用全新的 WebView2 用户目录和独立 CDP 端口，测量：
//   进程启动 → CDP 可用 → 应用就绪 → 点击最近项目 → 工作台/编辑器可用
// 然后关闭并重复打开同一项目，记录打开耗时分布。
//
// 需要先生成大库：
//   MCKEE_BENCH_LIBRARY="D:\McKeeCreation\.bench\large.plotloom" \
//     cargo test --manifest-path src-tauri/Cargo.toml \
//     generate_large_benchmark_library -- --ignored --nocapture

const root = resolve(import.meta.dirname, '..')
const libraryPath = process.env.MCKEE_BENCH_LIBRARY
if (!libraryPath) {
  console.error('请设置 MCKEE_BENCH_LIBRARY 指向已生成的大库 .plotloom')
  process.exit(1)
}
const appPath =
  process.env.MCKEE_APP ||
  join(root, 'src-tauri', 'target', 'release', 'mckee-creation.exe')
if (!existsSync(appPath)) {
  console.error(`找不到 release 应用: ${appPath}`)
  process.exit(1)
}
if (!existsSync(libraryPath)) {
  console.error(`找不到基准库: ${libraryPath}`)
  process.exit(1)
}

const coldRuns = Number(process.env.BENCH_COLD_RUNS || 3)
const repeatRuns = Number(process.env.BENCH_REPEAT_RUNS || 10)
const basePort = Number(process.env.BENCH_CDP_PORT || 9410)
// 冷磁盘基准需要在 Windows 重启后立即运行；用开机时长判断缓存是否可能已热。
const coldDiskRequested = process.env.BENCH_DISK_COLD === '1'
const maxUptimeSeconds = Number(process.env.BENCH_MAX_UPTIME_SECONDS || 900)
const stamp = new Date()
  .toISOString()
  .replace(/[-:]/g, '')
  .replace(/\..+$/, '')
const outPath =
  process.env.BENCH_OUT ||
  join(root, '.bench', `desktop-cold-${stamp}.json`)
mkdirSync(join(root, '.bench'), { recursive: true })

function readBootInfo() {
  try {
    const output = execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$os = Get-CimInstance Win32_OperatingSystem; $boot = $os.LastBootUpTime.ToUniversalTime(); $uptime = [int]((Get-Date).ToUniversalTime() - $boot).TotalSeconds; Write-Output ($boot.ToString('o') + '|' + $uptime)",
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 15000 },
    ).trim()
    const [bootTime, uptime] = output.split('|')
    return { bootTime, uptimeSeconds: Number(uptime) }
  } catch {
    return null
  }
}

const boot = readBootInfo()
const coldDiskLikely = boot !== null && boot.uptimeSeconds <= maxUptimeSeconds
const environment = {
  bootTime: boot?.bootTime ?? null,
  uptimeSeconds: boot?.uptimeSeconds ?? null,
  coldDiskRequested,
  coldDiskLikely,
  maxUptimeSeconds,
}
if (coldDiskRequested && !coldDiskLikely) {
  console.warn(
    `警告：请求冷磁盘基准，但系统已运行 ${
      boot?.uptimeSeconds ?? '未知'
    } 秒（上限 ${maxUptimeSeconds}）；结果仍会记录，但可能受 OS 文件缓存影响。`,
  )
}
console.log(
  `环境：开机 ${boot?.bootTime ?? '未知'}，已运行 ${
    boot?.uptimeSeconds ?? '未知'
  } 秒；冷磁盘请求=${coldDiskRequested}，判定=${coldDiskLikely}`,
)

function summary(values) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const median =
    sorted.length % 2 === 1
      ? sorted[middle]
      : (sorted[middle - 1] + sorted[middle]) / 2
  const p95Index = Math.max(0, Math.ceil(sorted.length * 0.95) - 1)
  return {
    count: values.length,
    min: sorted[0],
    median,
    mean: values.reduce((sum, value) => sum + value, 0) / values.length,
    p95: sorted[p95Index],
    max: sorted[sorted.length - 1],
  }
}

async function waitForCdp(port, child, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `应用在 CDP 就绪前退出（code ${child.exitCode}）；请先关闭其他麦基创作实例`,
      )
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`)
      if (response.ok) return
    } catch {
      // CDP 尚未启动。
    }
    await delay(100)
  }
  throw new Error(`等待 CDP ${port} 超时`)
}

async function findPage(browser) {
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    const context = browser.contexts()[0]
    if (context) {
      const page =
        context
          .pages()
          .find((item) => /tauri\.localhost|tauri:\/\//.test(item.url())) ??
        context.pages()[0]
      if (page) return page
    }
    await delay(100)
  }
  throw new Error('CDP 没有可用页面')
}

async function openRecent(page) {
  await page.evaluate(() => {
    window.__benchOpenStart = performance.now()
    document.querySelector('[data-project-action="recent"]')?.click()
  })
  await page.waitForSelector('[data-project-action="close"]', {
    timeout: 60000,
  })
  await page.waitForSelector('.wb-tree', { timeout: 60000 })
  await page.waitForSelector('.markdown-editor', { timeout: 60000 })
  return page.evaluate(() => performance.now() - window.__benchOpenStart)
}

async function closeProject(page) {
  await page.locator('[data-project-action="close"]').click()
  await page.waitForSelector('[data-project-action="recent"]', {
    timeout: 60000,
  })
}

function killTree(child) {
  if (!child || child.exitCode !== null) return
  try {
    execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    })
  } catch {
    // 进程可能已退出。
  }
}

const coldResults = []
for (let run = 0; run < coldRuns; run++) {
  const port = basePort + run
  const profile = join(root, '.bench', `webview-cold-${stamp}-${run}`)
  try {
    rmSync(profile, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    })
  } catch {
    // 旧目录可能被残留 WebView 子进程占用；使用唯一目录名继续。
  }
  const spawnAt = performance.now()
  const child = spawn(appPath, {
    cwd: root,
    env: {
      ...process.env,
      MCKEE_DISABLE_AUTO_OPEN: '1',
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
    },
    stdio: 'ignore',
    windowsHide: false,
  })
  let browser = null
  const errors = []
  try {
    await waitForCdp(port, child, 90000)
    const cdpAt = performance.now()
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
    const page = await findPage(browser)
    await page.waitForSelector('.app', { timeout: 30000 })
    const appAt = performance.now()

    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(`console: ${message.text()}`)
    })
    page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))

    await page.evaluate((path) => {
      localStorage.setItem('mckee-recent-project', path)
      localStorage.removeItem('mckee-project-positions')
    }, libraryPath)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.app', { timeout: 30000 })
    await page.waitForSelector('[data-project-action="recent"]', {
      timeout: 30000,
    })

    const firstOpenMs = await openRecent(page)
    const usableAt = performance.now()

    const repeated = []
    for (let index = 0; index < repeatRuns; index++) {
      await closeProject(page)
      repeated.push(await openRecent(page))
    }
    await closeProject(page)

    coldResults.push({
      run,
      spawnToCdpMs: cdpAt - spawnAt,
      cdpToAppMs: appAt - cdpAt,
      totalToUsableMs: usableAt - spawnAt,
      firstOpenMs,
      repeated,
      errors,
    })
    console.log(
      `cold run ${run + 1}/${coldRuns}: spawn→usable ${(
        usableAt - spawnAt
      ).toFixed(0)} ms, open ${firstOpenMs.toFixed(0)} ms, repeats ${repeated
        .map((value) => value.toFixed(0))
        .join('/')}`,
    )
  } finally {
    if (browser) {
      await browser.close().catch(() => undefined)
    }
    killTree(child)
    await delay(500)
    try {
      rmSync(profile, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 250,
      })
    } catch {
      // 清理失败不影响基准结果；目录留在 .bench 供后续手动删除。
    }
  }
}

const allRepeated = coldResults.flatMap((run) => run.repeated)
const report = {
  generatedAt: new Date().toISOString(),
  appPath,
  libraryPath,
  coldRuns,
  repeatRuns,
  environment,
  coldStart: {
    runs: coldResults.map((run) => ({
      spawnToCdpMs: run.spawnToCdpMs,
      cdpToAppMs: run.cdpToAppMs,
      totalToUsableMs: run.totalToUsableMs,
      firstOpenMs: run.firstOpenMs,
      repeated: run.repeated,
      errors: run.errors,
    })),
    spawnToCdp: summary(
      coldResults.map((run) => run.spawnToCdpMs),
    ),
    totalToUsable: summary(
      coldResults.map((run) => run.totalToUsableMs),
    ),
    firstOpen: summary(coldResults.map((run) => run.firstOpenMs)),
  },
  repeatedOpen: {
    values: allRepeated,
    summary: summary(allRepeated),
  },
  errors: coldResults.flatMap((run) => run.errors),
}

writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`)
console.log(JSON.stringify(report, null, 2))
console.log(`报告已写入 ${outPath}`)
process.exit(report.errors.length > 0 ? 1 : 0)