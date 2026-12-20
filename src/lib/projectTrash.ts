import { currentGateway } from '../data/gateway'
import { formatProjectError } from './errors'
import {
  subscribeTrashArchived,
  type TrashArchivedEntity,
} from './trashEvents'
import { useStore } from '../store/useStore'

let chain: Promise<void> = Promise.resolve()
let lastArchiveError: string | null = null

subscribeTrashArchived((entity) => {
  const state = useStore.getState()
  if (state.source !== 'sqlite-preview' || !state.projectPath) return

  const projectPath = state.projectPath
  let payload: string
  try {
    payload = JSON.stringify(entity.payload)
  } catch (error) {
    lastArchiveError = `无法序列化删除快照：${String(error)}`
    return
  }

  chain = chain.then(async () => {
    // 切换项目后不要写入新项目。
    const current = useStore.getState()
    if (current.projectPath !== projectPath) return
    try {
      await currentGateway().archiveDeletedEntity({
        bookId: entity.bookId,
        volumeId: entity.volumeId,
        kind: entity.kind,
        title: entity.title,
        payload,
      })
      lastArchiveError = null
    } catch (error) {
      lastArchiveError = formatProjectError(error)
    }
  })
})

/** 等待所有删除快照写入 SQLite；返回最近一次是否成功。 */
export function flushTrashArchive(): Promise<boolean> {
  return chain.then(() => lastArchiveError === null)
}

export function getTrashArchiveError(): string | null {
  return lastArchiveError
}

export type { TrashArchivedEntity }