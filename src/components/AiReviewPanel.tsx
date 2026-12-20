import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import {
  acceptAiReviewHunk,
  aiReviewAcceptedCount,
  aiReviewCurrentIndex,
  cancelAiReview,
  closeAiReview,
  moveAiReview,
  openAiReviewSettings,
  retryAiReview,
  useAiReviewSnapshot,
  type AiReviewSnapshot,
} from '../lib/aiReviewSession'
import { aiErrorTitle } from '../lib/aiGateway'
import { pendingHunks } from '../lib/textDiff'
import { diffGraphemeSpans, applyHunks } from '../lib/textDiff'
import {
  projectSaveStatusText,
  useProjectSaveSnapshot,
} from '../lib/projectDocuments'
import { useStore } from '../store/useStore'

function HunkMarks({
  text,
  hunks,
  accepted,
  currentId,
  side,
}: {
  text: string
  hunks: AiReviewSnapshot['hunks']
  accepted: Set<string>
  currentId: string | null
  side: 'original' | 'revised'
}) {
  if (side === 'original') {
    const nodes: ReactNode[] = []
    let cursor = 0
    for (const hunk of hunks) {
      if (hunk.start < cursor) continue
      if (hunk.start > cursor) nodes.push(text.slice(cursor, hunk.start))
      const active = hunk.id === currentId
      const alreadyAccepted = accepted.has(hunk.id)
      const spans = alreadyAccepted
        ? [{ kind: 'equal' as const, text: hunk.replacement }]
        : active
          ? diffGraphemeSpans(hunk.original, hunk.replacement).left
          : [{ kind: 'equal' as const, text: hunk.original }]
      nodes.push(
        <mark
          key={hunk.id}
          className={`ai-hunk ${active ? 'ai-hunk-current' : ''} ${
            alreadyAccepted ? 'ai-hunk-accepted' : 'ai-hunk-pending'
          }`}
          data-ai-hunk-id={hunk.id}
          data-ai-accepted={alreadyAccepted ? 'true' : 'false'}
        >
          {spans.map((span, index) => (
            <span
              key={`${hunk.id}-${index}`}
              className={
                span.kind === 'del' ? 'ai-diff-del' : undefined
              }
            >
              {span.text}
            </span>
          ))}
        </mark>,
      )
      cursor = hunk.end
    }
    if (cursor < text.length) nodes.push(text.slice(cursor))
    return <>{nodes}</>
  }

  const allIds = new Set(hunks.map((hunk) => hunk.id))
  const applied = applyHunks(text, hunks, allIds)
  const nodes: ReactNode[] = []
  let cursor = 0
  for (const range of applied.ranges) {
    if (range.start > cursor) nodes.push(applied.text.slice(cursor, range.start))
    const hunk = hunks.find((item) => item.id === range.hunkId)
    if (!hunk) continue
    const active = hunk.id === currentId
    const spans = active
      ? diffGraphemeSpans(hunk.original, hunk.replacement).right
      : [{ kind: 'equal' as const, text: hunk.replacement }]
    nodes.push(
      <mark
        key={hunk.id}
        className={`ai-hunk ${active ? 'ai-hunk-current' : ''} ${
          accepted.has(hunk.id) ? 'ai-hunk-accepted' : 'ai-hunk-pending'
        }`}
        data-ai-hunk-id={hunk.id}
        data-ai-accepted={accepted.has(hunk.id) ? 'true' : 'false'}
      >
        {spans.map((span, index) => (
          <span
            key={`${hunk.id}-${index}`}
            className={span.kind === 'ins' ? 'ai-diff-ins' : undefined}
          >
            {span.text}
          </span>
        ))}
      </mark>,
    )
    cursor = range.end
  }
  if (cursor < applied.text.length) nodes.push(applied.text.slice(cursor))
  return <>{nodes}</>
}

function DiffBody({
  session,
  readOnly,
}: {
  session: AiReviewSnapshot
  readOnly: boolean
}) {
  const accepted = useMemo(
    () => new Set(session.acceptedIds),
    [session.acceptedIds],
  )
  const currentIndex = aiReviewCurrentIndex(session)
  const pending = pendingHunks(session.hunks, accepted)
  const pendingIndex = pending.findIndex(
    (hunk) => hunk.id === session.currentId,
  )
  const current = session.hunks.find(
    (hunk) => hunk.id === session.currentId,
  )
  const originalRef = useRef<HTMLDivElement>(null)
  const revisedRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!session.currentId) return
    for (const container of [originalRef.current, revisedRef.current]) {
      if (!container) continue
      const mark = container.querySelector(
        `[data-ai-hunk-id="${session.currentId}"]`,
      )
      mark?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  }, [session.currentId])

  return (
    <div className="ai-review-body" data-ai-body>
      <section className="ai-review-pane">
        <div className="ai-review-pane-head">
          <span>当前正文</span>
          <span className="ai-pane-meta">采用后即时更新</span>
        </div>
        <div className="ai-review-scroll" ref={originalRef}>
          <div className="ai-prose" data-ai-side="original">
            <HunkMarks
              text={session.originalText}
              hunks={session.hunks}
              accepted={accepted}
              currentId={session.currentId}
              side="original"
            />
          </div>
        </div>
      </section>
      <section className="ai-review-pane">
        <div className="ai-review-pane-head">
          <span>AI 修正版</span>
          <span className="ai-pane-meta">未采用处仅供参考</span>
        </div>
        <div className="ai-review-scroll" ref={revisedRef}>
          <div className="ai-prose" data-ai-side="revised">
            <HunkMarks
              text={session.originalText}
              hunks={session.hunks}
              accepted={accepted}
              currentId={session.currentId}
              side="revised"
            />
          </div>
        </div>
      </section>
      <div className="ai-review-footer">
        <div className="ai-current-issue">
          {current ? (
            <>
              <span className="ai-issue-index">
                第 {currentIndex + 1} / {session.hunks.length} 处
              </span>
              <span className="ai-issue-category">
                {current.issues[0]?.category ?? '其他'}
              </span>
              {current.issues[0]?.reason && (
                <span className="ai-issue-reason">
                  {current.issues[0].reason}
                </span>
              )}
              {current.issues.length > 1 && (
                <span className="ai-issue-more">
                  本处含 {current.issues.length} 个修改
                </span>
              )}
            </>
          ) : (
            <span className="ai-issue-done">全部处理完成</span>
          )}
        </div>
        <div className="ai-review-actions">
          <button
            type="button"
            className="btn small ghost"
            data-ai-action="previous"
            disabled={pendingIndex <= 0}
            onClick={() => moveAiReview(-1)}
          >
            上一处
          </button>
          <button
            type="button"
            className="btn small ghost"
            data-ai-action="next"
            disabled={pendingIndex < 0 || pendingIndex >= pending.length - 1}
            onClick={() => moveAiReview(1)}
          >
            下一处
          </button>
          <button
            type="button"
            className="btn small primary"
            data-ai-action="accept"
            disabled={!current || readOnly || session.phase !== 'ready'}
            onClick={() => acceptAiReviewHunk()}
          >
            采用
          </button>
        </div>
      </div>
    </div>
  )
}

function StatusActions({
  children,
}: {
  children: ReactNode
}) {
  return <div className="ai-status-actions">{children}</div>
}

export function AiReviewPanel() {
  const session = useAiReviewSnapshot()
  const saveState = useProjectSaveSnapshot()
  const readOnly = useStore((state) => state.source === 'sqlite-readonly')

  useEffect(() => {
    if (!session.visible) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (document.querySelector('[data-ai-settings], .dialog-panel')) return
      event.preventDefault()
      void closeAiReview()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [session.visible])

  if (!session.visible) return null

  const close = () => {
    void closeAiReview()
  }

  return (
    <div className="ai-review-backdrop">
      <section
        className="ai-review-panel"
        role="dialog"
        aria-modal="true"
        aria-label="AI 校对审阅"
        data-ai-panel="review"
        data-ai-state={session.phase}
      >
        <header className="ai-review-head">
          <div>
            <div className="ai-review-title">
              AI 校对 · {session.chapterTitle || '当前章'}
            </div>
            <div className="ai-review-sub">
              {session.phase === 'ready' || session.phase === 'done'
                ? `共 ${session.hunks.length} 处 · 已采用 ${aiReviewAcceptedCount(
                    session,
                  )} 处`
                : session.phase === 'loading'
                  ? '正在校对…'
                  : '只检查低级错误，不改写正文'}
            </div>
          </div>
          <div className="ai-review-head-actions">
            <button
              type="button"
              className="btn small ghost"
              data-ai-action="close"
              onClick={close}
            >
              完成
            </button>
          </div>
        </header>

        {session.dropped > 0 &&
          (session.phase === 'ready' || session.phase === 'empty') && (
            <div className="ai-review-banner">
              {session.dropped} 处结果无法安全定位或疑似重写，已忽略。
            </div>
          )}
        {readOnly && session.phase === 'ready' && (
          <div className="ai-review-banner ai-review-warn">
            只读预览不能修改正文；采用按钮已禁用。
          </div>
        )}

        {session.phase === 'loading' && (
          <div className="ai-status-page" data-ai-status="loading">
            <div className="ai-spinner" aria-hidden="true" />
            <div className="ai-status-title">正在校对章节…</div>
            <div className="ai-status-text">
              {session.progressTotal > 1
                ? session.progressDone > 0
                  ? `第 ${Math.min(
                      session.progressDone,
                      session.progressTotal,
                    )}/${session.progressTotal} 段 · 请稍候。`
                  : `共 ${session.progressTotal} 段，正在请求…`
                : session.chunks > 1
                  ? `本章将分 ${session.chunks} 段请求，请稍候。`
                  : '只发送当前章节正文到配置的 AI 服务。'}
            </div>
            <StatusActions>
              <button
                type="button"
                className="btn small ghost"
                data-ai-action="cancel"
                onClick={cancelAiReview}
              >
                取消
              </button>
            </StatusActions>
          </div>
        )}

        {session.phase === 'unconfigured' && (
          <div className="ai-status-page" data-ai-status="unconfigured">
            <div className="ai-status-title">尚未完成 AI 配置</div>
            <div className="ai-status-text">
              {session.errorMessage ?? '请先在 AI 设置中填写接口地址与模型。'}
            </div>
            <StatusActions>
              <button
                type="button"
                className="btn small primary"
                data-ai-action="open-settings"
                onClick={openAiReviewSettings}
              >
                打开 AI 设置
              </button>
              <button
                type="button"
                className="btn small ghost"
                data-ai-action="retry"
                onClick={retryAiReview}
              >
                重试
              </button>
              <button
                type="button"
                className="btn small ghost"
                data-ai-action="close"
                onClick={close}
              >
                关闭
              </button>
            </StatusActions>
          </div>
        )}

        {session.phase === 'error' && (
          <div className="ai-status-page" data-ai-status="error">
            <div className="ai-status-title">
              {aiErrorTitle(session.errorCode ?? '')}
            </div>
            <div className="ai-status-text">{session.errorMessage}</div>
            <StatusActions>
              <button
                type="button"
                className="btn small primary"
                data-ai-action="retry"
                onClick={retryAiReview}
              >
                重试
              </button>
              <button
                type="button"
                className="btn small ghost"
                data-ai-action="open-settings"
                onClick={openAiReviewSettings}
              >
                AI 设置
              </button>
              <button
                type="button"
                className="btn small ghost"
                data-ai-action="close"
                onClick={close}
              >
                关闭
              </button>
            </StatusActions>
          </div>
        )}

        {session.phase === 'empty' && (
          <div className="ai-status-page" data-ai-status="empty">
            <div className="ai-status-title">未发现明显的低级错误</div>
            <div className="ai-status-text">
              本次检查没有返回可安全定位的修改。
              {session.dropped > 0
                ? ` ${session.dropped} 处结果已忽略。`
                : ''}
            </div>
            <StatusActions>
              <button
                type="button"
                className="btn small ghost"
                data-ai-action="retry"
                onClick={retryAiReview}
              >
                重新校对
              </button>
              <button
                type="button"
                className="btn small primary"
                data-ai-action="close"
                onClick={close}
              >
                关闭
              </button>
            </StatusActions>
          </div>
        )}

        {session.phase === 'stale' && (
          <div className="ai-status-page" data-ai-status="stale">
            <div className="ai-status-title">校对结果已失效</div>
            <div className="ai-status-text">
              {session.errorMessage ??
                '章节正文已变化，请重新校对后再采用修正。'}
            </div>
            <StatusActions>
              <button
                type="button"
                className="btn small primary"
                data-ai-action="retry"
                onClick={retryAiReview}
              >
                重新校对
              </button>
              <button
                type="button"
                className="btn small ghost"
                data-ai-action="close"
                onClick={close}
              >
                关闭
              </button>
            </StatusActions>
          </div>
        )}

        {session.phase === 'done' && (
          <div className="ai-status-page" data-ai-status="done">
            <div className="ai-status-title">本次校对已处理完成</div>
            <div className="ai-status-text">
              共采用 {session.acceptedIds.length} 处修正，保存状态：
              {projectSaveStatusText(saveState)}
            </div>
            <StatusActions>
              <button
                type="button"
                className="btn small primary"
                data-ai-action="close"
                onClick={close}
              >
                完成
              </button>
            </StatusActions>
          </div>
        )}

        {(session.phase === 'ready' && session.hunks.length > 0) && (
            <>
              <DiffBody session={session} readOnly={readOnly} />
              <div className="ai-save-status">
                保存状态：{projectSaveStatusText(saveState)}
              </div>
            </>
          )}
      </section>
    </div>
  )
}

export function AiReviewPanelHost() {
  return <AiReviewPanel />
}