import { chromium } from 'playwright-core'

// 桌面实体结构命令冒烟：设定页新增/改名人物 → 细粒度命令落盘 → 刷新实体哈希。
// 需要 release 应用（CDP）与 MCKEE_BENCH_LIBRARY 小项目。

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

await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForSelector('.app', { timeout: 20000 })
await page.waitForSelector('[data-project-action="recent"]', { timeout: 20000 })
await page.locator('[data-project-action="recent"]').click()
await page.waitForSelector('[data-project-action="close"]', { timeout: 60000 })
await page.waitForSelector('.wb-tree', { timeout: 60000 })

await page.locator('.nav button', { hasText: '设定' }).click()
await page.waitForSelector('.settings-view', { timeout: 10000 })
await page.waitForSelector('.section-toolbar', { timeout: 10000 })
const beforeCount = await page.locator('.setting-card').count()
await page.locator('.section-toolbar button', { hasText: '+ 人物' }).click()
await page.waitForTimeout(300)
const cards = page.locator('.setting-card')
const card = cards.nth(beforeCount)
await card.waitFor({ timeout: 10000 })
const nameInput = card.locator('.setting-name')
await nameInput.fill('E2E 命令人物')
const protagonistButton = card.locator('button', { hasText: '设为主角' })
if ((await protagonistButton.count()) > 0) {
  await protagonistButton.click()
  await page.waitForTimeout(300)
}

// 关系网：新增组织、归属与关系，分别走 saveOrganization / saveMembership /
// saveCharacterRelation 命令。
await page.locator('.settings-tabs button', { hasText: '关系网' }).click()
await page.waitForSelector('.network-toolbar', { timeout: 15000 })
await page.locator('.network-toolbar button', { hasText: '+ 组织' }).click()
await page.waitForSelector('.net-title-input', { timeout: 10000 })
await page.locator('.net-title-input').fill('E2E 命令组织')
await page.waitForTimeout(300)

const memberForm = page.locator('form.net-form', { hasText: '添加成员' }).first()
await memberForm.locator('input[name="role"]').fill('E2E 成员')
await memberForm.locator('button[type="submit"]').click()
await page.waitForTimeout(500)

const relationIdsBefore = await page.evaluate(async () => {
  const books = await window.__TAURI_INTERNALS__.invoke('load_library_books')
  return books.flatMap((book) =>
    book.characterRelations.map((relation) => relation.id),
  )
})

const characterPoint = page.locator('[data-char-id]').first()
await characterPoint.waitFor({ timeout: 20000 })
const fromCharacterId = await characterPoint.getAttribute('data-char-id')
await characterPoint.click({ force: true })
const relationForm = page
  .locator('form.net-form', { hasText: '添加关系' })
  .first()
await relationForm.waitFor({ timeout: 10000 })
await relationForm
  .locator('select[name="toCharacter"]')
  .selectOption({ index: 0 })
await relationForm.locator('button[type="submit"]').click()

await page.waitForTimeout(3000)
const structureState = page.locator('[data-project-structure-state]')
const structureMode = await structureState.getAttribute(
  'data-project-structure-mode',
)
const structurePhase = await structureState.getAttribute(
  'data-project-structure-state',
)

const persisted = await page.evaluate(async ({ fromCharacterId, relationIdsBefore }) => {
  const books = await window.__TAURI_INTERNALS__.invoke('load_library_books')
  for (const book of books) {
    const character = book.characters.find((item) => item.name === 'E2E 命令人物')
    if (!character) continue
    const organization = book.organizations.find(
      (item) => item.name === 'E2E 命令组织',
    )
    const membership = organization
      ? book.memberships.find(
          (item) =>
            item.organizationId === organization.id &&
            item.role === 'E2E 成员',
        )
      : null
    const relation = book.characterRelations.find(
      (item) =>
        item.fromCharacterId === fromCharacterId &&
        !relationIdsBefore.includes(item.id),
    )
    return {
      bookId: book.id,
      characterId: character.id,
      isProtagonist: book.protagonistId === character.id,
      organizationId: organization?.id ?? null,
      membershipId: membership?.id ?? null,
      relationId: relation?.id ?? null,
    }
  }
  return null
}, { fromCharacterId, relationIdsBefore })

if (!persisted) errors.push('SQLite 读回找不到新增人物')
if (!persisted?.isProtagonist) errors.push('新人物未成为主角')
if (!persisted?.organizationId) errors.push('SQLite 读回找不到新增组织')
if (!persisted?.membershipId) errors.push('SQLite 读回找不到新增归属')
if (!persisted?.relationId) errors.push('SQLite 读回找不到新增关系')
if (structureMode !== 'command') {
  errors.push(`人物编辑应走细粒度命令，实际为 ${structureMode}`)
}
if (structurePhase !== 'saved' && structurePhase !== 'synced') {
  errors.push(`结构状态未落盘: ${structurePhase}`)
}

// 刷新实体哈希后，下一次整库同步不应把人物变更当作全量实体重建。
const syncCheck = await page.evaluate(async ({ bookId, relationId }) => {
  const books = await window.__TAURI_INTERNALS__.invoke('load_library_books')
  const report = await window.__TAURI_INTERNALS__.invoke('sync_structure', {
    books,
  })
  const after = await window.__TAURI_INTERNALS__.invoke('load_library_books')
  const book = after.find((item) => item.id === bookId)
  const organization = book?.organizations.find(
    (item) => item.name === 'E2E 命令组织',
  )
  return {
    createdDocuments: report.createdDocuments,
    deletedDocuments: report.deletedDocuments,
    warnings: report.warnings,
    stillHasCharacter: Boolean(
      book?.characters.some((item) => item.name === 'E2E 命令人物'),
    ),
    stillHasEntities: Boolean(
      organization &&
        book?.memberships.some(
          (item) =>
            item.organizationId === organization.id &&
            item.role === 'E2E 成员',
        ) &&
        book?.characterRelations.some((item) => item.id === relationId),
    ),
  }
}, { bookId: persisted?.bookId, relationId: persisted?.relationId })
if (syncCheck.createdDocuments !== 0) {
  errors.push(`整库同步不应重建文档: ${syncCheck.createdDocuments}`)
}
if (!syncCheck.stillHasCharacter) {
  errors.push('整库同步后人物丢失')
}
if (!syncCheck.stillHasEntities) {
  errors.push('整库同步后组织/归属/关系丢失')
}

// 直接调用新增的幕/章命令，验证桌面端反序列化与落盘。
const extra = await page.evaluate(async (bookId) => {
  const invoke = window.__TAURI_INTERNALS__.invoke
  const books = await invoke('load_library_books')
  const book = books.find((item) => item.id === bookId)
  if (!book) return null
  const volume = book.volumes[0]
  const act = { ...volume.acts[0], summary: 'E2E 幕概要' }
  await invoke('save_act_structure', {
    bookId,
    volumeId: volume.id,
    act,
  })
  const chapter = {
    id: 'e2e-command-chapter',
    volumeId: volume.id,
    index:
      Math.max(0, ...volume.chapters.map((item) => item.index)) + 1,
    title: 'E2E 命令章',
    text: 'E2E 命令章正文',
    targetWords: 3000,
    status: 'draft',
    mappings: [],
  }
  await invoke('apply_structure_edits', {
    edits: [
      { kind: 'saveChapter', bookId, volumeId: volume.id, chapter },
    ],
    bookEntities: [],
  })
  const afterAdd = await invoke('load_library_books')
  const addedVolume = afterAdd
    .find((item) => item.id === bookId)
    ?.volumes.find((item) => item.id === volume.id)
  await invoke('delete_chapter_structure', {
    bookId,
    chapterId: chapter.id,
  })
  const afterDelete = await invoke('load_library_books')
  const deletedVolume = afterDelete
    .find((item) => item.id === bookId)
    ?.volumes.find((item) => item.id === volume.id)

  // 支线：新增整条支线，再更新支线与支线幕，最后删除。
  const sceneId = volume.scenes[0]?.id
  const newLine = {
    id: 'e2e-command-line',
    name: 'E2E 新增支线',
    kind: 'sub',
    color: '#888888',
    theme: 'E2E',
    startBeforeMain: false,
    startNote: '',
    acts: [
      {
        id: 'e2e-command-line-qi',
        lineId: 'e2e-command-line',
        kind: 'qi',
        summary: 'E2E 新增支线幕',
        entry: '',
        exit: '',
        turningPoint: '',
        targetWords: 1000,
        segments: [],
        sceneIds: sceneId ? [sceneId] : [],
      },
    ],
  }
  await invoke('apply_structure_edits', {
    edits: [
      {
        kind: 'saveSubline',
        bookId,
        volumeId: volume.id,
        line: newLine,
      },
    ],
    bookEntities: [],
  })
  const afterLineAdd = await invoke('load_library_books')
  const newLineAdded = Boolean(
    afterLineAdd
      .find((item) => item.id === bookId)
      ?.volumes.find((item) => item.id === volume.id)
      ?.sublines.some((item) => item.id === newLine.id),
  )

  const updatedLine = {
    ...newLine,
    name: 'E2E 支线',
    startNote: 'E2E 前史',
  }
  const updatedAct = {
    ...newLine.acts[0],
    summary: 'E2E 支线幕概要',
    turningPoint: 'E2E 支线转折',
  }
  await invoke('save_subline_structure', {
    bookId,
    volumeId: volume.id,
    line: updatedLine,
  })
  await invoke('save_subline_act_structure', {
    bookId,
    volumeId: volume.id,
    lineId: newLine.id,
    act: updatedAct,
  })
  const afterSublineUpdate = await invoke('load_library_books')
  const savedLine = afterSublineUpdate
    .find((item) => item.id === bookId)
    ?.volumes.find((item) => item.id === volume.id)
    ?.sublines.find((item) => item.id === newLine.id)
  const lineName = savedLine?.name ?? null
  const sublineActSummary =
    savedLine?.acts.find((item) => item.id === updatedAct.id)?.summary ?? null

  await invoke('delete_subline_structure', {
    bookId,
    lineId: newLine.id,
  })
  const afterLineDelete = await invoke('load_library_books')
  const newLineDeleted = !afterLineDelete
    .find((item) => item.id === bookId)
    ?.volumes.find((item) => item.id === volume.id)
    ?.sublines.some((item) => item.id === newLine.id)

  // 幕删除/新增与卷元数据更新。
  const latestVolume = afterLineDelete
    .find((item) => item.id === bookId)
    ?.volumes.find((item) => item.id === volume.id)
  let actDeleted = false
  let actAdded = false
  let actKind = null
  let kindOnly = null
  let originalActKind = null
  let mixedActSummary = null
  let volumeTitle = null
  if (latestVolume && latestVolume.acts.length > 0) {
    const removedAct = latestVolume.acts[latestVolume.acts.length - 1]
    await invoke('delete_act_structure', {
      bookId,
      actId: removedAct.id,
    })
    const afterActDelete = await invoke('load_library_books')
    actDeleted = !afterActDelete
      .find((item) => item.id === bookId)
      ?.volumes.find((item) => item.id === volume.id)
      ?.acts.some((item) => item.id === removedAct.id)
    const replacement = {
      ...removedAct,
      id: 'e2e-command-act',
      summary: 'E2E 新增幕',
      segments: [],
      sceneIds: [],
    }
    await invoke('save_act_structure', {
      bookId,
      volumeId: volume.id,
      act: replacement,
    })
    const afterActAdd = await invoke('load_library_books')
    const newVolume = afterActAdd
      .find((item) => item.id === bookId)
      ?.volumes.find((item) => item.id === volume.id)
    actAdded = Boolean(
      newVolume?.acts.some((item) => item.id === replacement.id),
    )
    if (newVolume) {
      const targetAct = newVolume.acts.find(
        (item) => item.id === replacement.id,
      )
      if (targetAct) {
        originalActKind = targetAct.kind
        const nextKind = ['qi', 'cheng', 'zhuan', 'he'].find(
          (kind) => kind !== targetAct.kind,
        )
        await invoke('save_act_kinds_structure', {
          bookId,
          volumeId: volume.id,
          assignments: [{ actId: targetAct.id, kind: nextKind }],
        })
        const afterKind = await invoke('load_library_books')
        const kindVolume = afterKind
          .find((item) => item.id === bookId)
          ?.volumes.find((item) => item.id === volume.id)
        const kindAct = kindVolume?.acts.find(
          (item) => item.id === targetAct.id,
        )
        kindOnly = kindAct?.kind ?? null
        actKind = kindOnly
        if (kindAct) {
          const mixedKind = ['qi', 'cheng', 'zhuan', 'he'].find(
            (kind) => kind !== kindAct.kind,
          )
          await invoke('apply_structure_edits', {
            edits: [
              {
                kind: 'saveAct',
                bookId,
                volumeId: volume.id,
                act: {
                  ...kindAct,
                  summary: 'E2E 类型与概要同时修改',
                },
              },
              {
                kind: 'saveActKinds',
                bookId,
                volumeId: volume.id,
                assignments: [
                  { actId: kindAct.id, kind: mixedKind },
                ],
              },
            ],
            bookEntities: [],
          })
          const afterMixed = await invoke('load_library_books')
          const mixedAct = afterMixed
            .find((item) => item.id === bookId)
            ?.volumes.find((item) => item.id === volume.id)
            ?.acts.find((item) => item.id === targetAct.id)
          actKind = mixedAct?.kind ?? null
          mixedActSummary = mixedAct?.summary ?? null
        }
      }
    }
    if (newVolume) {
      await invoke('save_volume_structure', {
        bookId,
        volume: {
          ...newVolume,
          title: 'E2E 卷名',
          mainConflict: 'E2E 主矛盾',
        },
      })
      const afterVolume = await invoke('load_library_books')
      volumeTitle =
        afterVolume
          .find((item) => item.id === bookId)
          ?.volumes.find((item) => item.id === volume.id)?.title ?? null
    }
  }

  // 书籍元数据更新。
  await invoke('save_book_meta_structure', {
    bookId,
    title: 'E2E 书名',
    subtitle: 'E2E 副标题',
    genre: 'E2E 体裁',
    targetWords: 123456,
  })
  const afterMeta = await invoke('load_library_books')
  const savedBook = afterMeta.find((item) => item.id === bookId)
  const bookTitle = savedBook?.title ?? null
  const bookTargetWords = savedBook?.targetWords ?? null

  return {
    actSummary: addedVolume?.acts.find((item) => item.id === act.id)?.summary,
    chapterAdded: Boolean(
      addedVolume?.chapters.some((item) => item.id === chapter.id),
    ),
    chapterDeleted: !deletedVolume?.chapters.some(
      (item) => item.id === chapter.id,
    ),
    lineName,
    sublineActSummary,
    newLineAdded,
    newLineDeleted,
    actDeleted,
    actAdded,
    actKind,
    kindOnly,
    originalActKind,
    mixedActSummary,
    volumeTitle,
    bookTitle,
    bookTargetWords,
  }
}, persisted?.bookId)

if (extra?.actSummary !== 'E2E 幕概要') {
  errors.push(`幕命令未落盘: ${extra?.actSummary}`)
}
if (!extra?.chapterAdded) errors.push('章新增命令未落盘')
if (!extra?.chapterDeleted) errors.push('章删除命令未清理')
if (extra?.lineName !== 'E2E 支线') errors.push('支线更新命令未落盘')
if (extra?.sublineActSummary !== 'E2E 支线幕概要') {
  errors.push('支线幕更新命令未落盘')
}
if (!extra?.newLineAdded) errors.push('新增支线命令未落盘')
if (!extra?.newLineDeleted) errors.push('删除支线命令未清理')
if (!extra?.actDeleted) errors.push('删除幕命令未清理')
if (!extra?.actAdded) errors.push('新增幕命令未落盘')
if (!extra?.kindOnly || extra.kindOnly === extra.originalActKind) {
  errors.push(
    `幕类型变更未落盘: ${extra?.originalActKind} → ${extra?.kindOnly}`,
  )
}
if (!extra?.actKind || extra.actKind === extra.kindOnly) {
  errors.push(
    `类型与概要同时修改未落盘: ${extra?.kindOnly} → ${extra?.actKind}`,
  )
}
if (extra?.mixedActSummary !== 'E2E 类型与概要同时修改') {
  errors.push(`幕类型与元数据同时修改未落盘: ${extra?.mixedActSummary}`)
}
if (extra?.volumeTitle !== 'E2E 卷名') {
  errors.push(`卷元数据更新命令未落盘: ${extra?.volumeTitle}`)
}
if (extra?.bookTitle !== 'E2E 书名') {
  errors.push(`书籍元数据更新命令未落盘: ${extra?.bookTitle}`)
}
if (extra?.bookTargetWords !== 123456) {
  errors.push(`书籍目标字数未落盘: ${extra?.bookTargetWords}`)
}

await page.evaluate((previous) => {
  if (previous) localStorage.setItem('mckee-recent-project', previous)
  else localStorage.removeItem('mckee-recent-project')
}, previousRecent)

console.log(
  JSON.stringify(
    {
      libraryPath,
      beforeCount,
      persisted,
      structureMode,
      structurePhase,
      syncCheck,
      extra,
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