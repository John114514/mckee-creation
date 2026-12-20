import { useStore, useActiveBook } from '../store/useStore'
import { isTauriRuntime } from '../data/gateway'
import { confirmDialog, promptDialog } from '../lib/dialog'
import { startAiReview } from '../lib/aiReviewSession'
import {
  CHAPTER_STATUS_LABELS,
  STATUS_LABELS,
} from '../lib/labels'
import {
  activeOutlineVersion,
  containerLabel,
  findChapter,
  findScene,
  findVolume,
  isDraftStale,
  outlineVersionLabel,
  protagonistOf,
  sceneChapterRefs,
} from '../lib/selectors'
import { countWords, formatWords } from '../lib/words'
import { useRevealRequest } from '../lib/reveal'
import type { DocumentKind } from '../types'
import { EmptyState, StatusPill } from './ui'
import { MarkdownEditor } from './MarkdownEditor'
import { DocumentHistoryButton } from './HistoryDialog'

function MissingDoc() {
  return (
    <div className="doc-editor" data-doc-type="missing">
      <EmptyState
        title="文档不存在"
        hint="它可能已被删除。请从左侧树重新选择。"
      />
    </div>
  )
}

export function DocumentEditor() {
  const book = useActiveBook()
  const activeDoc = useStore((state) => state.activeDoc)
  const updateScene = useStore((state) => state.updateScene)
  const updateChapter = useStore((state) => state.updateChapter)
  const removeChapter = useStore((state) => state.removeChapter)
  const updateBookOutline = useStore((state) => state.updateBookOutline)
  const updateVolumeOutline = useStore((state) => state.updateVolumeOutline)
  const updateOutlineVersion = useStore((state) => state.updateOutlineVersion)
  const setActiveOutlineVersion = useStore(
    (state) => state.setActiveOutlineVersion,
  )
  const addOutlineVersion = useStore((state) => state.addOutlineVersion)
  const renameOutlineVersion = useStore(
    (state) => state.renameOutlineVersion,
  )
  const removeOutlineVersion = useStore((state) => state.removeOutlineVersion)
  const markDraftReconciled = useStore(
    (state) => state.markDraftReconciled,
  )
  const openDocument = useStore((state) => state.openDocument)
  const selectScene = useStore((state) => state.selectScene)
  const openSceneDrawer = useStore((state) => state.openSceneDrawer)
  const source = useStore((state) => state.source)
  const revealRequest = useRevealRequest()

  const revealFor = (
    kind: DocumentKind,
    ownerId: string,
    versionId?: string,
  ) => {
    if (
      !revealRequest ||
      revealRequest.kind !== kind ||
      revealRequest.ownerId !== ownerId
    ) {
      return undefined
    }
    if (versionId !== undefined && revealRequest.versionId !== versionId) {
      return undefined
    }
    return {
      id: revealRequest.id,
      offset: revealRequest.offset,
      length: revealRequest.length,
    }
  }

  if (!book) return <MissingDoc />

  if (activeDoc.type === 'chapter') {
    const found = findChapter(book, activeDoc.chapterId)
    if (!found) return <MissingDoc />
    const { chapter, volume } = found
    const protagonist = protagonistOf(book)
    const words = countWords(chapter.text)
    const low = words < chapter.targetWords * 0.8
    const high = words > chapter.targetWords * 1.2
    const coverage = Array.from(
      new Set(
        chapter.mappings
          .map((mapping) => {
            const scene = volume.scenes.find((s) => s.id === mapping.sceneId)
            return scene ? containerLabel(volume, scene) : null
          })
          .filter((value): value is string => Boolean(value)),
      ),
    )

    return (
      <div className="doc-editor" data-doc-type="chapter">
        <div className="doc-head">
          <div className="doc-head-main">
            <div className="doc-breadcrumb">
              {volume.title} · 正文
            </div>
            <input
              className="doc-title-input"
              value={chapter.title}
              onChange={(event) =>
                updateChapter(chapter.id, { title: event.target.value })
              }
            />
          </div>
          <div className="doc-head-fields">
            <span className="wb-protagonist-badge">
              主角 · {protagonist?.name ?? '未设'}
            </span>
            <label className="inline-field">
              <span>目标</span>
              <input
                className="input tiny-input"
                type="number"
                value={chapter.targetWords}
                onChange={(event) =>
                  updateChapter(chapter.id, {
                    targetWords: Number(event.target.value) || 0,
                  })
                }
              />
            </label>
            <select
              className="input tiny-input"
              value={chapter.status}
              onChange={(event) =>
                updateChapter(chapter.id, {
                  status: event.target.value as typeof chapter.status,
                })
              }
            >
              {Object.entries(CHAPTER_STATUS_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <DocumentHistoryButton
              documentId={`doc-chapter-text-${chapter.id}`}
              title={chapter.title}
              onRestored={(text) => updateChapter(chapter.id, { text })}
            />
            {isTauriRuntime() && (
              <button
                type="button"
                className="btn small ghost"
                data-ai-action="review"
                disabled={
                  source === 'sqlite-readonly' ||
                  chapter.text.trim().length === 0
                }
                title="用 AI 检查标点、错别字等低级错误，逐处选择是否采用"
                onClick={() =>
                  void startAiReview(
                    chapter.id,
                    chapter.title,
                    chapter.text,
                  )
                }
              >
                AI 校对
              </button>
            )}
            <button
              type="button"
              className="btn small ghost danger-text"
              onClick={async () => {
                const ok = await confirmDialog({
                  title: '删除章',
                  message: '删除这一章？章内正文会一并删除。',
                  confirmText: '删除章',
                  danger: true,
                })
                if (ok) removeChapter(chapter.id)
              }}
            >
              删除章
            </button>
          </div>
        </div>

        <MarkdownEditor
          key={`chapter-${chapter.id}`}
          sessionKey={`chapter-${chapter.id}`}
          value={chapter.text}
          placeholder="从这里开始写正文。正文连续书写，不按场景切段。"
          ariaLabel={`${chapter.title} 正文`}
          reveal={revealFor('chapter_text', chapter.id)}
          onChange={(text) => updateChapter(chapter.id, { text })}
        />

        <div className="doc-footer">
          <span className={low || high ? 'wb-count warn' : 'wb-count'}>
            {formatWords(words)} / 目标 {formatWords(chapter.targetWords)}
            {low ? ' · 低于目标' : high ? ' · 高于目标' : ''}
          </span>
          <span>{chapter.mappings.length} 个场景映射</span>
          <span className="wb-coverage">
            {coverage.length > 0 ? coverage.join(' · ') : '尚未映射到任何场景'}
          </span>
        </div>
      </div>
    )
  }

  if (activeDoc.type === 'sceneOutline' || activeDoc.type === 'sceneDraft') {
    const found = findScene(book, activeDoc.sceneId)
    if (!found) return <MissingDoc />
    const { scene, volume } = found
    const isDraft = activeDoc.type === 'sceneDraft'
    const versions = scene.outlineVersions
    const activeVersion = activeOutlineVersion(scene)
    const activeLabel = activeVersion?.name ?? 'V1'
    const basedVersion = scene.outlineVersions.find(
      (version) => version.id === scene.draftBasedOnOutlineVersionId,
    )
    const basedLabel = outlineVersionLabel(scene)
    const stale = isDraftStale(scene)
    const text = isDraft ? scene.draft : activeVersion?.text ?? ''
    const refs = sceneChapterRefs(volume, scene.id)
    const staleMessage = !scene.draft
      ? ''
      : !scene.draftBasedOnOutlineVersionId
        ? `当前雏形还没有标记大纲依据，当前选中 ${activeLabel}。`
        : !basedVersion
          ? `当前雏形基于已删除版本，当前选中 ${activeLabel}。`
          : basedVersion.id !== activeVersion?.id
            ? `当前雏形基于 ${basedLabel}，当前选中 ${activeLabel}。`
            : `当前大纲 ${activeLabel} 已修改，雏形待复核。`

    return (
      <div className="doc-editor" data-doc-type={activeDoc.type}>
        <div className="doc-head">
          <div className="doc-head-main">
            <div className="doc-breadcrumb">
              {volume.title} / {containerLabel(volume, scene)}
            </div>
            <div className="doc-title-line">
              <input
                className="doc-title-input"
                value={scene.title}
                onChange={(event) =>
                  updateScene(scene.id, { title: event.target.value })
                }
              />
              <span className={`doc-type ${isDraft ? 'draft' : 'outline'}`}>
                {isDraft ? '场景雏形' : '场景大纲'}
              </span>
            </div>
          </div>
          <div className="doc-head-fields">
            <StatusPill status={scene.status} />
            {(isDraft || activeVersion) && (
              <DocumentHistoryButton
                documentId={
                  isDraft
                    ? `doc-scene-draft-${scene.id}`
                    : activeVersion!.id
                }
                title={`${scene.title} ${isDraft ? '雏形' : '大纲'}`}
                onRestored={(text) => {
                  if (isDraft) updateScene(scene.id, { draft: text })
                  else if (activeVersion) {
                    updateOutlineVersion(scene.id, activeVersion.id, text)
                  }
                }}
              />
            )}
            <button
              type="button"
              className="btn small"
              onClick={() => {
                selectScene(scene.id)
                openSceneDrawer()
              }}
            >
              场景卡
            </button>
          </div>
        </div>

        {isDraft ? (
          <div className="doc-version-row compact">
            <span className="doc-version-label">写作依据</span>
            {versions.length > 1 ? (
              <select
                className="input small-input"
                value={scene.activeOutlineVersionId}
                onChange={(event) =>
                  setActiveOutlineVersion(scene.id, event.target.value)
                }
              >
                {versions.map((version) => (
                  <option key={version.id} value={version.id}>
                    {version.name}
                  </option>
                ))}
              </select>
            ) : (
              <span className="doc-version-badge">基于 {activeLabel}</span>
            )}
            <button
              type="button"
              className="btn small ghost"
              onClick={() =>
                openDocument({ type: 'sceneOutline', sceneId: scene.id })
              }
            >
              管理版本
            </button>
            <span className="doc-version-hint">
              当前选中 {activeLabel}
              {basedVersion ? ` · 雏形基于 ${basedLabel}` : ''}
            </span>
          </div>
        ) : (
          <div className="doc-version-row">
            <div className="doc-version-chips">
              {versions.map((version) => (
                <button
                  key={version.id}
                  type="button"
                  className={`doc-version-chip ${version.id === activeVersion?.id ? 'active' : ''}`}
                  onClick={() =>
                    setActiveOutlineVersion(scene.id, version.id)
                  }
                  title={`revision ${version.revision}`}
                >
                  {version.name}
                </button>
              ))}
            </div>
            <div className="doc-version-actions">
              <button
                type="button"
                className="btn small ghost"
                onClick={() => addOutlineVersion(scene.id, false)}
              >
                + 空版本
              </button>
              <button
                type="button"
                className="btn small ghost"
                onClick={() => addOutlineVersion(scene.id, true)}
              >
                复制当前
              </button>
              <button
                type="button"
                className="btn small ghost"
                onClick={async () => {
                  if (!activeVersion) return
                  const name = await promptDialog({
                    title: '重命名版本',
                    message: '输入新的版本名。',
                    defaultValue: activeVersion.name,
                    confirmText: '重命名',
                  })
                  if (name?.trim()) {
                    renameOutlineVersion(
                      scene.id,
                      activeVersion.id,
                      name.trim(),
                    )
                  }
                }}
              >
                重命名
              </button>
              <button
                type="button"
                className="btn small ghost danger-text"
                disabled={versions.length <= 1}
                onClick={async () => {
                  if (!activeVersion) return
                  const ok = await confirmDialog({
                    title: '删除版本',
                    message: '删除当前版本？不会删除场景雏形。',
                    confirmText: '删除版本',
                    danger: true,
                  })
                  if (ok) removeOutlineVersion(scene.id, activeVersion.id)
                }}
              >
                删除
              </button>
            </div>
            <div className="doc-version-hint">
              当前选中 {activeLabel}；场景雏形将基于此版本写作。
            </div>
          </div>
        )}

        {stale && scene.draft && (
          <div className="doc-banner">
            <span>{staleMessage}</span>
            <button
              type="button"
              className="btn small ghost"
              onClick={() => markDraftReconciled(scene.id)}
            >
              标记已复核
            </button>
          </div>
        )}

        <MarkdownEditor
          key={`${isDraft ? 'draft' : 'outline'}-${scene.id}-${
            isDraft ? 'draft' : activeVersion?.id ?? 'none'
          }`}
          sessionKey={`${isDraft ? 'draft' : 'outline'}-${scene.id}-${
            isDraft ? 'draft' : activeVersion?.id ?? 'none'
          }`}
          value={text}
          placeholder={
            isDraft
              ? '把场景大纲细化成节拍、走位与潜台词提示。'
              : '这个场景发生了什么？目标 / 冲突 / 结果。'
          }
          ariaLabel={`${scene.title} ${isDraft ? '雏形' : '大纲'}`}
          reveal={
            isDraft
              ? revealFor('scene_draft', scene.id)
              : activeVersion
                ? revealFor(
                    'scene_outline_version',
                    scene.id,
                    activeVersion.id,
                  )
                : undefined
          }
          onChange={(next) => {
            if (isDraft) {
              updateScene(scene.id, { draft: next })
            } else if (activeVersion) {
              updateOutlineVersion(scene.id, activeVersion.id, next)
            }
          }}
        />

        <div className="doc-footer">
          {isDraft ? (
            <>
              <span>{countWords(scene.draft)} 字</span>
              <span>{refs.length} 章映射</span>
              <span className="wb-coverage">
                {scene.draft
                  ? `雏形基于 ${basedLabel}${stale ? ' · 待复核' : ' · 已按当前版本'}`
                  : '尚未写雏形'}
              </span>
            </>
          ) : (
            <>
              <span>
                {activeLabel} · {countWords(activeVersion?.text ?? '')} 字 ·{' '}
                {versions.length} 版
              </span>
              <span>{refs.length} 章映射</span>
              <span className="wb-coverage">
                {basedVersion
                  ? `雏形基于 ${basedLabel}`
                  : '雏形尚未标记大纲依据'}{' '}
                · 改动不会覆盖雏形
              </span>
            </>
          )}
        </div>
      </div>
    )
  }

  if (activeDoc.type === 'volumeOutline') {
    const volume = findVolume(book, activeDoc.volumeId)
    if (!volume) return <MissingDoc />
    return (
      <div className="doc-editor" data-doc-type="volumeOutline">
        <div className="doc-head">
          <div className="doc-head-main">
            <div className="doc-breadcrumb">{volume.title} · 卷级</div>
            <div className="doc-title-line">
              <span className="doc-static-title">卷总大纲</span>
            </div>
          </div>
          <div className="doc-head-fields">
            <DocumentHistoryButton
              documentId={`doc-volume-outline-${volume.id}`}
              title={`${volume.title} 卷总大纲`}
              onRestored={(text) => updateVolumeOutline(volume.id, text)}
            />
          </div>
        </div>
        {volume.mainConflict && (
          <div className="doc-context-note">
            本卷主矛盾：{volume.mainConflict}
          </div>
        )}
        <MarkdownEditor
          key={`volume-${volume.id}`}
          sessionKey={`volume-${volume.id}`}
          value={volume.volumeOutline}
          placeholder="写本卷的剧情走向。它与卷内各幕平级，不是幕的附属。"
          ariaLabel={`${volume.title} 卷总大纲`}
          reveal={revealFor('volume_outline', volume.id)}
          onChange={(text) => updateVolumeOutline(volume.id, text)}
        />
        <div className="doc-footer">
          <span>{countWords(volume.volumeOutline)} 字</span>
        </div>
      </div>
    )
  }

  return (
    <div className="doc-editor" data-doc-type="bookOutline">
      <div className="doc-head">
        <div className="doc-head-main">
          <div className="doc-breadcrumb">{book.title} · 书级</div>
          <div className="doc-title-line">
            <span className="doc-static-title">书总大纲</span>
          </div>
        </div>
        <div className="doc-head-fields">
          <DocumentHistoryButton
            documentId={`doc-book-outline-${book.id}`}
            title={`${book.title} 书总大纲`}
            onRestored={(text) => updateBookOutline(text)}
          />
        </div>
      </div>
      <MarkdownEditor
        key={`book-${book.id}`}
        sessionKey={`book-${book.id}`}
        value={book.bookOutline}
        placeholder="写整本书的剧情走向。它与各卷平级。"
        ariaLabel={`${book.title} 书总大纲`}
        reveal={revealFor('book_outline', book.id)}
        onChange={updateBookOutline}
      />
      <div className="doc-footer">
        <span>{countWords(book.bookOutline)} 字</span>
      </div>
    </div>
  )
}