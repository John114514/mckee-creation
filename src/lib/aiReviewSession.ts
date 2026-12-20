import { useSyncExternalStore } from 'react'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { isTauriRuntime } from '../data/gateway'
import { useStore } from '../store/useStore'
import type { Chapter } from '../types'
import {
  aiCancelReview,
  aiGetStatus,
  aiReviewChapter,
  parseAiFailure,
  type AiReviewProgress,
} from './aiGateway'
import {
  estimateChunks,
  isLocalAiBaseUrl,
  loadAiConfig,
  type AiConfig,
} from './aiConfig'
import { openAiSettings } from './aiSettings'
import { confirmDialog } from './dialog'
import { flushProjectDocuments } from './projectDocuments'
import {
  applyHunks,
  buildHunks,
  nextPendingHunkId,
  pendingHunks,
  type DiffHunk,
} from './textDiff'

export type AiReviewPhase =
  | 'idle'
  | 'unconfigured'
  | 'loading'
  | 'ready'
  | 'empty'
  | 'error'
  | 'stale'
  | 'done'

export interface AiReviewSnapshot {
  phase: AiReviewPhase
  visible: boolean
  chapterId: string | null
  chapterTitle: string
  originalText: string
  hunks: DiffHunk[]
  acceptedIds: string[]
  currentId: string | null
  dropped: number
  chunks: number
  progressDone: number
  progressTotal: number
  jobId: string | null
  errorCode: string | null
  errorMessage: string | null
}

const listeners = new Set<() => void>()
let snapshot: AiReviewSnapshot = {
  phase: 'idle',
  visible: false,
  chapterId: null,
  chapterTitle: '',
  originalText: '',
  hunks: [],
  acceptedIds: [],
  currentId: null,
  dropped: 0,
  chunks: 0,
  progressDone: 0,
  progressTotal: 0,
  jobId: null,
  errorCode: null,
  errorMessage: null,
}

function emit(patch: Partial<AiReviewSnapshot>): void {
  snapshot = { ...snapshot, ...patch }
  for (const listener of listeners) listener()
}

export function getAiReviewSnapshot(): AiReviewSnapshot {
  return snapshot
}

export function useAiReviewSnapshot(): AiReviewSnapshot {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getAiReviewSnapshot,
    getAiReviewSnapshot,
  )
}

let progressUnlisten: UnlistenFn | null = null

function detachProgressListener(): void {
  const unlisten = progressUnlisten
  progressUnlisten = null
  unlisten?.()
}

async function attachProgressListener(jobId: string): Promise<void> {
  if (!isTauriRuntime()) return
  detachProgressListener()
  try {
    progressUnlisten = await listen<AiReviewProgress>(
      'ai-review-progress',
      (event) => {
        if (event.payload.jobId !== jobId || snapshot.jobId !== jobId) return
        emit({
          progressDone: event.payload.done,
          progressTotal: event.payload.total,
        })
      },
    )
  } catch {
    progressUnlisten = null
  }
}

function findChapter(chapterId: string): Chapter | null {
  for (const book of useStore.getState().books) {
    for (const volume of book.volumes) {
      const chapter = volume.chapters.find((item) => item.id === chapterId)
      if (chapter) return chapter
    }
  }
  return null
}

function acceptedSet(ids: string[] = snapshot.acceptedIds): Set<string> {
  return new Set(ids)
}

function expectedText(
  original: string,
  hunks: DiffHunk[],
  accepted: string[],
): string {
  return applyHunks(original, hunks, acceptedSet(accepted)).text
}

function currentIndex(hunks: DiffHunk[], currentId: string | null): number {
  return hunks.findIndex((hunk) => hunk.id === currentId)
}

export function aiReviewCurrentIndex(state: AiReviewSnapshot): number {
  return currentIndex(state.hunks, state.currentId)
}

export function aiReviewAcceptedCount(state: AiReviewSnapshot): number {
  return state.acceptedIds.length
}

export async function startAiReview(
  chapterId: string,
  chapterTitle: string,
  text: string,
): Promise<void> {
  if (!text.trim()) return
  if (snapshot.visible) return

  const existing =
    snapshot.chapterId === chapterId &&
    snapshot.originalText === text &&
    snapshot.phase !== 'loading' &&
    snapshot.phase !== 'idle'
  if (existing) {
    if (snapshot.hunks.length > 0) {
      const expected = expectedText(
        snapshot.originalText,
        snapshot.hunks,
        snapshot.acceptedIds,
      )
      if (expected !== text) {
        emit({ visible: true, phase: 'stale' })
        return
      }
    }
    emit({ visible: true })
    return
  }

  const config = await loadAiConfig()

  let status
  try {
    status = await aiGetStatus()
  } catch (error) {
    const failure = parseAiFailure(error)
    emit({
      phase: 'unconfigured',
      visible: true,
      chapterId,
      chapterTitle,
      originalText: text,
      errorCode: failure.code,
      errorMessage: failure.message,
    })
    return
  }
  if (!status.stub && (!config.baseUrl || !config.model)) {
    emit({
      phase: 'unconfigured',
      visible: true,
      chapterId,
      chapterTitle,
      originalText: text,
      hunks: [],
      acceptedIds: [],
      currentId: null,
      dropped: 0,
      chunks: 0,
      jobId: null,
      errorCode: 'ai-not-configured',
      errorMessage: '请先在 AI 设置中填写接口地址与模型。',
    })
    return
  }
  if (!status.stub && status.keyringError) {
    emit({
      phase: 'unconfigured',
      visible: true,
      chapterId,
      chapterTitle,
      originalText: text,
      errorCode: 'ai-keyring',
      errorMessage: status.keyringError,
    })
    return
  }
  if (
    !status.stub &&
    !status.hasKey &&
    !isLocalAiBaseUrl(config.baseUrl)
  ) {
    emit({
      phase: 'unconfigured',
      visible: true,
      chapterId,
      chapterTitle,
      originalText: text,
      errorCode: 'ai-key-missing',
      errorMessage: '尚未保存 API Key，请先在 AI 设置中配置。',
    })
    return
  }

  const estimated = estimateChunks(text.length, config.chunkChars)
  if (estimated > 3) {
    const confirmed = await confirmDialog({
      title: '本章较长',
      message: [
        `本章约 ${text.length} 字，将分成约 ${estimated} 段发送到 AI 服务。`,
        '',
        '这可能产生多次 API 调用与费用。继续吗？',
      ].join('\n'),
      confirmText: '继续校对',
      cancelText: '取消',
    })
    if (!confirmed) return
  }

  await beginReview(chapterId, chapterTitle, text, config)
}

async function beginReview(
  chapterId: string,
  chapterTitle: string,
  text: string,
  config: AiConfig,
): Promise<void> {
  const jobId =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`
  const estimatedChunks = estimateChunks(text.length, config.chunkChars)
  emit({
    phase: 'loading',
    visible: true,
    chapterId,
    chapterTitle,
    originalText: text,
    hunks: [],
    acceptedIds: [],
    currentId: null,
    dropped: 0,
    chunks: estimatedChunks,
    progressDone: 0,
    progressTotal: estimatedChunks,
    jobId,
    errorCode: null,
    errorMessage: null,
  })
  try {
    await attachProgressListener(jobId)
    const response = await aiReviewChapter({
      jobId,
      title: chapterTitle,
      text,
      baseUrl: config.baseUrl,
      model: config.model,
      maxTokens: config.maxTokens,
      temperature: config.temperature,
      timeoutMs: config.timeoutMs,
      chunkChars: config.chunkChars,
      jsonMode: config.jsonMode,
    })
    if (snapshot.jobId !== jobId) return
    const built = buildHunks(text, response.issues)
    if (built.hunks.length === 0) {
      emit({
        phase: 'empty',
        visible: true,
        hunks: [],
        dropped: response.dropped + built.dropped,
        chunks: response.chunks,
        currentId: null,
        jobId: null,
      })
      return
    }
    emit({
      phase: 'ready',
      visible: true,
      hunks: built.hunks,
      dropped: response.dropped + built.dropped,
      chunks: response.chunks,
      currentId: built.hunks[0].id,
      jobId: null,
    })
  } catch (error) {
    if (snapshot.jobId !== jobId) return
    const failure = parseAiFailure(error)
    if (failure.code === 'ai-cancelled') return
    emit({
      phase: 'error',
      visible: true,
      hunks: [],
      currentId: null,
      dropped: 0,
      jobId: null,
      errorCode: failure.code,
      errorMessage: failure.message,
    })
  } finally {
    detachProgressListener()
  }
}

export function moveAiReview(direction: -1 | 1): void {
  if (snapshot.phase !== 'ready') return
  const pending = pendingHunks(snapshot.hunks, acceptedSet())
  if (pending.length === 0) return
  const index = pending.findIndex((hunk) => hunk.id === snapshot.currentId)
  const nextIndex =
    index < 0 ? 0 : Math.min(pending.length - 1, Math.max(0, index + direction))
  emit({ currentId: pending[nextIndex].id })
}

export function acceptAiReviewHunk(): void {
  if (
    snapshot.phase !== 'ready' &&
    snapshot.phase !== 'stale'
  ) {
    return
  }
  if (!snapshot.chapterId || !snapshot.currentId) return
  const chapter = findChapter(snapshot.chapterId)
  if (!chapter) {
    emit({
      phase: 'stale',
      errorMessage: '章节已不存在，请重新校对。',
    })
    return
  }
  const hunk = snapshot.hunks.find((item) => item.id === snapshot.currentId)
  if (!hunk) return
  const currentExpected = expectedText(
    snapshot.originalText,
    snapshot.hunks,
    snapshot.acceptedIds,
  )
  if (chapter.text !== currentExpected) {
    emit({
      phase: 'stale',
      errorCode: 'ai-stale',
      errorMessage: '章节正文已变化，本次校对结果已失效，请重新校对。',
    })
    return
  }
  const accepted = [...snapshot.acceptedIds, hunk.id]
  const nextText = expectedText(
    snapshot.originalText,
    snapshot.hunks,
    accepted,
  )
  useStore.getState().updateChapter(chapter.id, { text: nextText })
  const nextId = nextPendingHunkId(
    snapshot.hunks,
    acceptedSet(accepted),
    hunk.id,
  )
  emit({
    acceptedIds: accepted,
    currentId: nextId,
    phase: nextId ? 'ready' : 'done',
    errorCode: null,
    errorMessage: null,
  })
}

export function openAiReviewSettings(): void {
  openAiSettings()
}

export function retryAiReview(): void {
  if (!snapshot.chapterId) return
  const chapter = findChapter(snapshot.chapterId)
  if (!chapter) return
  void startNewReview(chapter.id, chapter.title, chapter.text)
}

async function startNewReview(
  chapterId: string,
  chapterTitle: string,
  text: string,
): Promise<void> {
  detachProgressListener()
  snapshot = {
    ...snapshot,
    phase: 'idle',
    visible: false,
    chapterId: null,
    progressDone: 0,
    progressTotal: 0,
  }
  await startAiReview(chapterId, chapterTitle, text)
}

export function cancelAiReview(): void {
  const jobId = snapshot.jobId
  detachProgressListener()
  if (jobId) void aiCancelReview(jobId).catch(() => undefined)
  emit({
    phase: 'idle',
    visible: false,
    jobId: null,
    hunks: [],
    acceptedIds: [],
    currentId: null,
    progressDone: 0,
    progressTotal: 0,
    errorCode: null,
    errorMessage: null,
  })
}

export async function closeAiReview(): Promise<void> {
  const shouldFlush = snapshot.acceptedIds.length > 0
  const jobId = snapshot.jobId
  detachProgressListener()
  if (snapshot.phase === 'loading' && jobId) {
    void aiCancelReview(jobId).catch(() => undefined)
    emit({
      visible: false,
      phase: 'idle',
      jobId: null,
      progressDone: 0,
      progressTotal: 0,
    })
  } else {
    emit({ visible: false })
  }
  if (shouldFlush) await flushProjectDocuments()
}