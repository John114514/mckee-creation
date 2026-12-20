import { useEffect, useState } from 'react'
import { useStore, useActiveBook } from '../store/useStore'
import { confirmDialog, promptDialog } from '../lib/dialog'
import type {
  ConnectionKind,
  EndpointType,
  Scene,
  VolumeData,
} from '../types'
import {
  ACT_LABELS,
  CONNECTION_COLORS,
  CONNECTION_LABELS,
  COVERAGE_LABELS,
  STATUS_LABELS,
  STATUS_ORDER,
} from '../lib/labels'
import {
  activeOutlineVersion,
  allActs,
  allScenes,
  connectionsForScene,
  containerLabel,
  findScene,
  isDraftStale,
  outlineVersionLabel,
  sceneChapterRefs,
  sceneEstimatedWords,
  subActGroups,
  targetLabel,
} from '../lib/selectors'
import { sceneMoveTargets } from '../lib/sceneMove'
import { StatusPill } from './ui'

function StatusSwitcher({ scene }: { scene: Scene }) {
  const setSceneStatus = useStore((s) => s.setSceneStatus)
  return (
    <div className="status-switcher">
      {STATUS_ORDER.map((status) => (
        <button
          key={status}
          type="button"
          className={`status-btn ${scene.status === status ? 'active' : ''}`}
          onClick={() => setSceneStatus(scene.id, status)}
        >
          <span className={`status-dot status-${status}`} />
          {STATUS_LABELS[status]}
        </button>
      ))}
    </div>
  )
}

function OwnershipPanel({ scene, volume }: { scene: Scene; volume: VolumeData }) {
  const updateScene = useStore((s) => s.updateScene)
  const toggleSceneSubAct = useStore((s) => s.toggleSceneSubAct)
  const addSubline = useStore((s) => s.addSubline)
  const groups = subActGroups(volume)

  const createSubline = async () => {
    const name = await promptDialog({
      title: '新建支线',
      message: '给这条次要矛盾线程一个名字。',
      defaultValue: `支线 ${volume.sublines.length + 1}`,
      confirmText: '创建',
    })
    if (name?.trim()) addSubline(volume.id, name.trim())
  }

  return (
    <section className="drawer-section" data-ownership-panel>
      <div className="drawer-section-title">
        <span>支线标记</span>
        <button
          type="button"
          className="btn small ghost"
          data-action="add-subline"
          onClick={() => void createSubline()}
        >
          + 支线
        </button>
      </div>
      {groups.length === 0 && (
        <div className="muted-block" data-ownership-empty>
          本卷还没有支线。点「+ 支线」创建后，在这里勾选起承转合。
        </div>
      )}
      <div className="ownership-groups">
        {groups.map(({ line, acts }) => (
          <div
            className="ownership-group"
            key={line.id}
            data-line-id={line.id}
          >
            <div className="ownership-line">
              <span className="line-dot" style={{ background: line.color }} />
              <span>{line.name}</span>
              <span className="ownership-scope">
                次要矛盾{line.parentId ? ' · 二级' : ''}
              </span>
            </div>
            <div className="ownership-acts">
              {acts.map((act) => {
                const active = scene.subActIds.includes(act.id)
                return (
                  <button
                    key={act.id}
                    type="button"
                    className={`act-chip ${active ? 'active' : ''}`}
                    data-act-id={act.id}
                    style={{
                      borderColor: active ? line.color : undefined,
                      color: active ? line.color : undefined,
                      background: active ? `${line.color}14` : undefined,
                    }}
                    onClick={() => toggleSceneSubAct(scene.id, act.id)}
                    title={act.summary || ACT_LABELS[act.kind]}
                  >
                    {ACT_LABELS[act.kind]}
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </div>
      <label className="field">
        <span>备注</span>
        <textarea
          className="input"
          value={scene.notes}
          rows={2}
          onChange={(event) =>
            updateScene(scene.id, { notes: event.target.value })
          }
        />
      </label>
    </section>
  )
}

function ChapterMappingPanel({ scene, volume }: { scene: Scene; volume: VolumeData }) {
  const selectChapter = useStore((s) => s.selectChapter)
  const setView = useStore((s) => s.setView)
  const closeSceneDrawer = useStore((s) => s.closeSceneDrawer)
  const refs = sceneChapterRefs(volume, scene.id)
  const words = sceneEstimatedWords(volume, scene.id)

  return (
    <section className="drawer-section">
      <div className="drawer-section-title">
        正文映射
        <span className="section-meta">≈ {words} 字</span>
      </div>
      {refs.length === 0 ? (
        <div className="muted-block">
          还没有映射到章。正文按章连续写，在工作台右栏把本章映射到场景。
        </div>
      ) : (
        <div className="mapping-list">
          {refs.map((ref) => (
            <div className="mapping-row" key={`${ref.chapter.id}-${ref.coverage}`}>
              <div>
                <div className="mapping-title">{ref.chapter.title}</div>
                <div className="mapping-sub">
                  {COVERAGE_LABELS[ref.coverage as keyof typeof COVERAGE_LABELS] ??
                    ref.coverage}
                  {` · ≈${ref.words} 字`}
                </div>
              </div>
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  selectChapter(ref.chapter.id)
                  setView('workbench')
                  closeSceneDrawer()
                }}
              >
                打开
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

function ConnectionPanel({ scene }: { scene: Scene }) {
  const book = useActiveBook()
  const addConnection = useStore((s) => s.addConnection)
  const updateConnection = useStore((s) => s.updateConnection)
  const removeConnection = useStore((s) => s.removeConnection)
  const selectScene = useStore((s) => s.selectScene)
  const openSceneDrawer = useStore((s) => s.openSceneDrawer)
  const [targetType, setTargetType] = useState<EndpointType>('act')
  const [targetId, setTargetId] = useState('')
  const [kind, setKind] = useState<ConnectionKind>('causal')
  const [note, setNote] = useState('')

  if (!book) return null
  const connections = connectionsForScene(book, scene.id)
  const options =
    targetType === 'act'
      ? allActs(book).map((act) => ({
          id: act.id,
          label: targetLabel(book, act.id),
        }))
      : allScenes(book)
          .filter((item) => item.id !== scene.id)
          .map((item) => ({ id: item.id, label: item.title }))

  return (
    <section className="drawer-section">
      <div className="drawer-section-title">交汇连接</div>
      {connections.map((connection) => {
        const outgoing =
          connection.fromType === 'scene' && connection.fromId === scene.id
        const otherType = outgoing ? connection.toType : connection.fromType
        const otherId = outgoing ? connection.toId : connection.fromId
        return (
          <div className="connection-row" key={connection.id}>
            <span className="conn-direction">{outgoing ? '→' : '←'}</span>
            <span
              className="conn-kind"
              style={{ color: CONNECTION_COLORS[connection.kind] }}
            >
              {CONNECTION_LABELS[connection.kind]}
            </span>
            <button
              type="button"
              className="conn-endpoint-link"
              onClick={() => {
                if (otherType === 'scene') {
                  selectScene(otherId)
                  openSceneDrawer()
                }
              }}
            >
              {targetLabel(book, otherId)}
            </button>
            <button
              type="button"
              className={`mini-tag ${connection.fulfilled ? 'ok' : 'warn'}`}
              onClick={() =>
                updateConnection(connection.id, {
                  fulfilled: !connection.fulfilled,
                })
              }
            >
              {connection.fulfilled ? '已兑现' : '未兑现'}
            </button>
            <button
              type="button"
              className="btn small ghost"
              onClick={() => removeConnection(connection.id)}
            >
              删除
            </button>
            {connection.note && (
              <div className="connection-note">{connection.note}</div>
            )}
          </div>
        )
      })}

      <div className="connection-form">
        <div className="connection-form-row">
          <select
            className="input small-input"
            value={targetType}
            onChange={(event) => {
              setTargetType(event.target.value as EndpointType)
              setTargetId('')
            }}
          >
            <option value="act">连到幕</option>
            <option value="scene">连到场景</option>
          </select>
          <select
            className="input small-input"
            value={targetId}
            onChange={(event) => setTargetId(event.target.value)}
          >
            <option value="">选择目标</option>
            {options.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div className="connection-form-row">
          <select
            className="input small-input"
            value={kind}
            onChange={(event) =>
              setKind(event.target.value as ConnectionKind)
            }
          >
            {Object.entries(CONNECTION_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <input
            className="input small-input"
            placeholder="说明（可选）"
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
        <button
          type="button"
          className="btn small"
          disabled={!targetId}
          onClick={() => {
            if (!targetId) return
            addConnection({
              fromType: 'scene',
              fromId: scene.id,
              toType: targetType,
              toId: targetId,
              kind,
              note,
              fulfilled: false,
            })
            setTargetId('')
            setNote('')
          }}
        >
          + 新建交汇
        </button>
      </div>
    </section>
  )
}

export function SceneCard() {
  const book = useActiveBook()
  const selectedSceneId = useStore((s) => s.selectedSceneId)
  const drawer = useStore((s) => s.sceneDrawer)
  const closeSceneDrawer = useStore((s) => s.closeSceneDrawer)
  const updateScene = useStore((s) => s.updateScene)
  const moveScene = useStore((s) => s.moveScene)
  const moveSceneTo = useStore((s) => s.moveSceneTo)
  const removeScene = useStore((s) => s.removeScene)
  const markDraftReconciled = useStore((s) => s.markDraftReconciled)
  const openDocument = useStore((s) => s.openDocument)
  const setView = useStore((s) => s.setView)
  const [moveTarget, setMoveTarget] = useState('')

  useEffect(() => {
    setMoveTarget('')
  }, [selectedSceneId])

  if (!book || !selectedSceneId || !drawer) return null
  const found = findScene(book, selectedSceneId)
  if (!found) return null
  const { scene, volume } = found
  const location = book.locations.find((item) => item.id === scene.locationId)
  const draftStale = isDraftStale(scene)
  const activeVersion = activeOutlineVersion(scene)
  const basedLabel = outlineVersionLabel(scene)
  const stale = draftStale || scene.staleBody
  const moveTargets = sceneMoveTargets(book, scene)

  const openText = (type: 'sceneOutline' | 'sceneDraft') => {
    openDocument({ type, sceneId: scene.id })
    setView('workbench')
    closeSceneDrawer()
  }

  return (
    <aside className="drawer">
      <div className="drawer-head">
        <div className="drawer-head-main">
          <input
            className="drawer-title-input"
            value={scene.title}
            onChange={(event) =>
              updateScene(scene.id, { title: event.target.value })
            }
          />
          <div className="drawer-sub">
            {volume.title} · {containerLabel(volume, scene)}
          </div>
        </div>
        <div className="drawer-head-actions">
          <StatusPill status={scene.status} />
          <button
            type="button"
            className="icon-btn"
            onClick={closeSceneDrawer}
            title="关闭"
          >
            ×
          </button>
        </div>
      </div>

      {(draftStale || scene.staleBody) && (
        <div className="stale-banner">
          <span>
            {draftStale && scene.draft && (
              <>
                雏形待复核（基于 {basedLabel} / 当前{' '}
                {activeVersion?.name ?? 'V1'}）
              </>
            )}
            {draftStale && scene.draft && scene.staleBody && ' · '}
            {scene.staleBody && '正文待复核'}
          </span>
          <button
            type="button"
            className="btn small ghost"
            onClick={() => markDraftReconciled(scene.id)}
          >
            标记已复核
          </button>
        </div>
      )}

      <div className="drawer-body">
        <section className="drawer-section">
          <div className="drawer-section-title">文本文档</div>
          <div className="drawer-doc-actions">
            <button
              type="button"
              className="btn small"
              onClick={() => openText('sceneOutline')}
            >
              打开场景大纲
            </button>
            <button
              type="button"
              className="btn small"
              onClick={() => openText('sceneDraft')}
            >
              打开场景雏形
            </button>
          </div>
          <div className="version-summary">
            <div>
              <span>场景大纲</span>
              <strong>
                {scene.outlineVersions.length} 版 · 当前{' '}
                {activeVersion?.name ?? 'V1'}
              </strong>
            </div>
            <div>
              <span>场景雏形</span>
              <strong>
                {scene.draft
                  ? `基于 ${basedLabel}${draftStale ? ' · 待复核' : ''}`
                  : '未写'}
              </strong>
            </div>
          </div>
          </section>

        <StatusSwitcher scene={scene} />

        <OwnershipPanel scene={scene} volume={volume} />

        <ChapterMappingPanel scene={scene} volume={volume} />

        <section className="drawer-section">
          <div className="drawer-section-title">场景信息</div>
          <div className="meta-grid">
            <label className="field">
              <span>故事时间</span>
              <input
                className="input"
                value={scene.storyTime}
                onChange={(event) =>
                  updateScene(scene.id, { storyTime: event.target.value })
                }
              />
            </label>
            <label className="field">
              <span>地点</span>
              <select
                className="input"
                value={scene.locationId ?? ''}
                onChange={(event) =>
                  updateScene(scene.id, {
                    locationId: event.target.value || undefined,
                  })
                }
              >
                <option value="">未定</option>
                {book.locations.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="field field-full">
              <span>在场人物</span>
              <div className="character-chips">
                {book.characters.map((character) => {
                  const active = scene.characterIds.includes(character.id)
                  return (
                    <button
                      key={character.id}
                      type="button"
                      className={`character-chip ${active ? 'active' : ''}`}
                      onClick={() =>
                        updateScene(scene.id, {
                          characterIds: active
                            ? scene.characterIds.filter(
                                (id) => id !== character.id,
                              )
                            : [...scene.characterIds, character.id],
                        })
                      }
                    >
                      {character.name}
                    </button>
                  )
                })}
              </div>
            </div>
          </div>
          {location && (
            <div className="hint-line">地点：{location.description}</div>
          )}
        </section>

        <section className="drawer-section">
          <div className="drawer-section-title">结构操作</div>
          <div className="drawer-actions">
            <select
              className="input small-input scene-move-select"
              data-action="move-scene-target"
              value={moveTarget}
              disabled={moveTargets.length === 0}
              onChange={(event) => setMoveTarget(event.target.value)}
            >
              <option value="">
                {moveTargets.length > 0 ? '移动到…' : '没有可移动的目标'}
              </option>
              {moveTargets.map((target) => (
                <option key={target.value} value={target.value}>
                  {target.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn small"
              data-action="move-scene-to"
              disabled={!moveTarget}
              onClick={() => {
                const target = moveTargets.find(
                  (item) => item.value === moveTarget,
                )
                if (!target) return
                moveSceneTo(scene.id, target.container)
                setMoveTarget('')
              }}
            >
              移动
            </button>
            <button
              type="button"
              className="btn small"
              onClick={() => moveScene(scene.id, -1)}
            >
              ↑ 上移
            </button>
            <button
              type="button"
              className="btn small"
              onClick={() => moveScene(scene.id, 1)}
            >
              ↓ 下移
            </button>
            <button
              type="button"
              className="btn small danger"
              onClick={async () => {
                const ok = await confirmDialog({
                  title: '删除场景',
                  message:
                    '删除这个场景？相关章映射与交汇连接会一并移除，正文不会自动删除。',
                  confirmText: '删除场景',
                  danger: true,
                })
                if (ok) removeScene(scene.id)
              }}
            >
              删除场景
            </button>
          </div>
        </section>

        <ConnectionPanel scene={scene} />
      </div>
    </aside>
  )
}