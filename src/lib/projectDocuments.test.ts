import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DocumentMeta, DocumentWrite } from '../data/gateway'

const gatewayState = vi.hoisted(() => ({
  metas: new Map<string, DocumentMeta>(),
  writes: [] as DocumentWrite[][],
  failWith: null as unknown,
}))

vi.mock('../data/gateway', () => ({
  currentGateway: () => ({
    saveDocuments: async (writes: DocumentWrite[]) => {
      gatewayState.writes.push(writes)
      if (gatewayState.failWith) throw gatewayState.failWith
      return writes.map((write) => {
        const meta = gatewayState.metas.get(write.documentId)
        if (!meta) throw new Error('missing meta')
        const next = {
          ...meta,
          revision: Math.max(
            write.baseRevision + 1,
            write.contentRevision ?? 0,
          ),
          updatedAt: Date.now(),
        }
        gatewayState.metas.set(write.documentId, next)
        return next
      })
    },
    snapshotDocuments: async () => ({ inserted: 0 }),
  }),
}))

const localStore = new Map<string, string>()

function installLocalStorage(): void {
  localStore.clear()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => localStore.get(key) ?? null,
      setItem: (key: string, value: string) => localStore.set(key, value),
      removeItem: (key: string) => localStore.delete(key),
    },
  })
}

describe('SQLite 文档自动保存队列', () => {
  beforeEach(() => {
    installLocalStorage()
    gatewayState.writes = []
    gatewayState.failWith = null
    gatewayState.metas = new Map([
      [
        'doc-chapter-text-v1-ch1',
        {
          id: 'doc-chapter-text-v1-ch1',
          kind: 'chapter_text',
          ownerId: 'v1-ch1',
          revision: 1,
          wordCount: 0,
          updatedAt: 0,
        },
      ],
    ])
  })

  afterEach(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage
  })

  it('debounce 保存正文，并把 revision 冲突暴露给 UI', async () => {
    const { useStore } = await import('../store/useStore')
    const docs = await import('./projectDocuments')
    useStore.getState().enterSqlitePreview(
      useStore.getState().books,
      'D:/project.plotloom',
    )
    docs.initializeProjectDocuments([...gatewayState.metas.values()])
    const payload = docs.buildStructurePayload(useStore.getState().books)
    expect(payload[0].bookOutline).toBe(useStore.getState().books[0].bookOutline)
    expect(payload[0].volumes[0].chapters[0].text).toBe('')
    expect(payload[0].volumes[0].scenes[0].draft).toBe(
      useStore.getState().books[0].volumes[0].scenes[0].draft,
    )

    useStore.getState().updateChapter('v1-ch1', {
      text: '自动保存测试正文',
    })
    expect(docs.getProjectSaveSnapshot().phase).toBe('dirty')
    expect(docs.getProjectSaveSnapshot().dirtyCount).toBe(1)

    await vi.waitFor(
      () => {
        expect(gatewayState.writes).toHaveLength(1)
        expect(docs.getProjectSaveSnapshot().phase).toBe('saved')
      },
      { timeout: 4000 },
    )
    expect(gatewayState.writes[0][0]).toMatchObject({
      documentId: 'doc-chapter-text-v1-ch1',
      baseRevision: 1,
      content: '自动保存测试正文',
    })

    gatewayState.failWith = ['conflict', '已被其他窗口修改']
    useStore.getState().updateChapter('v1-ch1', {
      text: '第二次修改',
    })
    await vi.waitFor(
      () => {
        expect(docs.getProjectSaveSnapshot().phase).toBe('conflict')
      },
      { timeout: 4000 },
    )
    expect(docs.getProjectSaveSnapshot().dirtyCount).toBe(1)

    docs.disposeProjectDocuments()
    useStore.getState().exitSqlitePreview()
  })

  it('历史恢复后同步 revision，并清掉待保存标记', async () => {
    const { useStore } = await import('../store/useStore')
    const docs = await import('./projectDocuments')
    useStore.getState().enterSqlitePreview(
      useStore.getState().books,
      'D:/project.plotloom',
    )
    docs.initializeProjectDocuments([...gatewayState.metas.values()])

    useStore.getState().updateChapter('v1-ch1', { text: '恢复前修改' })
    expect(docs.getProjectSaveSnapshot().dirtyCount).toBe(1)

    const meta = docs.getDocumentMeta('doc-chapter-text-v1-ch1')
    expect(meta?.revision).toBe(1)
    docs.applyRestoredDocument({
      id: 'doc-chapter-text-v1-ch1',
      kind: 'chapter_text',
      ownerId: 'v1-ch1',
      revision: 7,
      wordCount: 30,
      updatedAt: Date.now(),
    })
    expect(docs.getDocumentMeta('doc-chapter-text-v1-ch1')?.revision).toBe(7)
    expect(docs.getProjectSaveSnapshot().dirtyCount).toBe(0)

    useStore.getState().updateChapter('v1-ch1', { text: '恢复后继续修改' })
    await vi.waitFor(
      () => {
        expect(gatewayState.writes).toHaveLength(1)
      },
      { timeout: 4000 },
    )
    expect(gatewayState.writes[0][0]).toMatchObject({
      documentId: 'doc-chapter-text-v1-ch1',
      baseRevision: 7,
      content: '恢复后继续修改',
    })

    docs.disposeProjectDocuments()
    useStore.getState().exitSqlitePreview()
  })

  it('保存失败后自动重试，并保留未保存内容', async () => {
    const { useStore } = await import('../store/useStore')
    const docs = await import('./projectDocuments')
    useStore.getState().enterSqlitePreview(
      useStore.getState().books,
      'D:/project.plotloom',
    )
    docs.initializeProjectDocuments([...gatewayState.metas.values()])

    gatewayState.failWith = ['io', '磁盘写入失败']
    useStore.getState().updateChapter('v1-ch1', { text: '重试正文' })
    await vi.waitFor(
      () => {
        expect(docs.getProjectSaveSnapshot().phase).toBe('error')
      },
      { timeout: 4000 },
    )
    const failed = docs.getProjectSaveSnapshot()
    expect(failed.dirtyCount).toBe(1)
    expect(failed.retryAt).not.toBeNull()
    expect(docs.collectUnsavedDocuments()[0]).toMatchObject({
      documentId: 'doc-chapter-text-v1-ch1',
      content: '重试正文',
    })

    gatewayState.failWith = null
    await vi.waitFor(
      () => {
        expect(docs.getProjectSaveSnapshot().phase).toBe('saved')
      },
      { timeout: 9000 },
    )
    const saved = docs.getProjectSaveSnapshot()
    expect(saved.dirtyCount).toBe(0)
    expect(saved.retryAt).toBeNull()
    expect(gatewayState.writes.length).toBeGreaterThanOrEqual(2)

    docs.disposeProjectDocuments()
    useStore.getState().exitSqlitePreview()
  })

  it('场景大纲版本的修改事件能进入保存队列', async () => {
    const { useStore } = await import('../store/useStore')
    const docs = await import('./projectDocuments')
    useStore.getState().enterSqlitePreview(
      useStore.getState().books,
      'D:/project.plotloom',
    )
    docs.initializeProjectDocuments([
      ...gatewayState.metas.values(),
      {
        id: 'v1-qi-s2-ov1',
        kind: 'scene_outline_version',
        ownerId: 'v1-qi-s2',
        revision: 3,
        wordCount: 10,
        updatedAt: 0,
      },
    ])

    useStore
      .getState()
      .updateOutlineVersion('v1-qi-s2', 'v1-qi-s2-ov1', '新的大纲正文')
    expect(docs.getProjectSaveSnapshot().phase).toBe('dirty')
    expect(docs.getProjectSaveSnapshot().dirtyCount).toBe(1)

    await vi.waitFor(
      () => {
        expect(gatewayState.writes).toHaveLength(1)
      },
      { timeout: 4000 },
    )
    expect(gatewayState.writes[0][0]).toMatchObject({
      documentId: 'v1-qi-s2-ov1',
      baseRevision: 3,
      content: '新的大纲正文',
    })
    expect(gatewayState.writes[0][0].contentRevision).toBeGreaterThan(1)

    docs.disposeProjectDocuments()
    useStore.getState().exitSqlitePreview()
  })

  it('结构同步只合并文档索引增量，保留已有 revision 与脏标记', async () => {
    const { useStore } = await import('../store/useStore')
    const docs = await import('./projectDocuments')
    useStore.getState().enterSqlitePreview(
      useStore.getState().books,
      'D:/project.plotloom',
    )
    docs.initializeProjectDocuments([
      ...gatewayState.metas.values(),
      {
        id: 'doc-chapter-text-v1-ch2',
        kind: 'chapter_text',
        ownerId: 'v1-ch2',
        revision: 4,
        wordCount: 20,
        updatedAt: 1,
      },
    ])
    useStore.getState().updateChapter('v1-ch1', { text: '未保存的增量测试正文' })
    expect(docs.getProjectSaveSnapshot().dirtyCount).toBe(1)

    docs.refreshProjectDocuments({
      created: [
        {
          id: 'doc-chapter-text-v1-ch3',
          kind: 'chapter_text',
          ownerId: 'v1-ch3',
          revision: 1,
          wordCount: 0,
          updatedAt: 2,
        },
      ],
      deletedIds: ['doc-chapter-text-v1-ch2'],
    })

    expect(docs.getDocumentMeta('doc-chapter-text-v1-ch2')).toBeNull()
    expect(docs.getDocumentMeta('doc-chapter-text-v1-ch3')).toMatchObject({
      ownerId: 'v1-ch3',
      revision: 1,
    })
    expect(docs.getDocumentMeta('doc-chapter-text-v1-ch1')).toMatchObject({
      revision: 1,
    })
    expect(docs.getProjectSaveSnapshot().dirtyCount).toBe(1)

    docs.refreshProjectDocuments({
      created: [],
      deletedIds: ['doc-chapter-text-v1-ch1'],
    })
    expect(docs.getDocumentMeta('doc-chapter-text-v1-ch1')).toBeNull()
    expect(docs.getProjectSaveSnapshot().dirtyCount).toBe(0)

    docs.disposeProjectDocuments()
    useStore.getState().exitSqlitePreview()
  })
})