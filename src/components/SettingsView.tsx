import { useState } from 'react'
import { useStore, useActiveBook } from '../store/useStore'
import { allScenes } from '../lib/selectors'
import { EmptyState } from './ui'
import { RelationshipNetwork } from './RelationshipNetwork'
import { confirmDialog } from '../lib/dialog'

type SettingsTab = 'characters' | 'network' | 'locations' | 'timeline'

export function SettingsView() {
  const book = useActiveBook()
  const addCharacter = useStore((s) => s.addCharacter)
  const updateCharacter = useStore((s) => s.updateCharacter)
  const removeCharacter = useStore((s) => s.removeCharacter)
  const setProtagonist = useStore((s) => s.setProtagonist)
  const addLocation = useStore((s) => s.addLocation)
  const updateLocation = useStore((s) => s.updateLocation)
  const removeLocation = useStore((s) => s.removeLocation)
  const addEvent = useStore((s) => s.addEvent)
  const updateEvent = useStore((s) => s.updateEvent)
  const removeEvent = useStore((s) => s.removeEvent)
  const [tab, setTab] = useState<SettingsTab>('characters')

  if (!book) {
    return (
      <div className="view">
        <EmptyState title="还没有书" hint="先在书架新建一本书。" />
      </div>
    )
  }

  const scenes = allScenes(book)

  return (
    <div
      className={`view settings-view${
        tab === 'network' ? ' settings-view-network' : ''
      }`}
    >
      <div className="page-head">
        <div>
          <h1>设定</h1>
        </div>
        <div className="settings-tabs">
          <button
            type="button"
            className={tab === 'characters' ? 'active' : ''}
            onClick={() => setTab('characters')}
          >
            人物 {book.characters.length}
          </button>
          <button
            type="button"
            className={tab === 'network' ? 'active' : ''}
            onClick={() => setTab('network')}
          >
            关系网
          </button>
          <button
            type="button"
            className={tab === 'locations' ? 'active' : ''}
            onClick={() => setTab('locations')}
          >
            地点 {book.locations.length}
          </button>
          <button
            type="button"
            className={tab === 'timeline' ? 'active' : ''}
            onClick={() => setTab('timeline')}
          >
            时间线 {book.events.length}
          </button>
        </div>
      </div>

      {tab === 'characters' && (
        <>
          <div className="section-toolbar">
            <button type="button" className="btn small" onClick={addCharacter}>
              + 人物
            </button>
          </div>
          <div className="card-grid">
            {book.characters.map((character) => {
              const usage = scenes.filter((scene) =>
                scene.characterIds.includes(character.id),
              ).length
              const isProtagonist = book.protagonistId === character.id
              return (
                <article
                  className={`panel setting-card ${isProtagonist ? 'setting-card-protagonist' : ''}`}
                  key={character.id}
                >
                  <div className="setting-card-head">
                    <input
                      className="setting-name"
                      value={character.name}
                      onChange={(event) =>
                        updateCharacter(character.id, {
                          name: event.target.value,
                        })
                      }
                    />
                    <div className="setting-card-actions">
                      {isProtagonist ? (
                        <span className="protagonist-badge">主角</span>
                      ) : (
                        <button
                          type="button"
                          className="btn small ghost"
                          onClick={() => setProtagonist(character.id)}
                        >
                          设为主角
                        </button>
                      )}
                      <span className="soft-badge">{usage} 场景</span>
                    </div>
                  </div>
                  <label className="field">
                    <span>身份</span>
                    <input
                      className="input"
                      value={character.role}
                      onChange={(event) =>
                        updateCharacter(character.id, {
                          role: event.target.value,
                        })
                      }
                    />
                  </label>
                  <label className="field">
                    <span>描述</span>
                    <textarea
                      className="input"
                      rows={2}
                      value={character.description}
                      onChange={(event) =>
                        updateCharacter(character.id, {
                          description: event.target.value,
                        })
                      }
                    />
                  </label>
                  <label className="field">
                    <span>弧光</span>
                    <textarea
                      className="input"
                      rows={2}
                      value={character.arc}
                      onChange={(event) =>
                        updateCharacter(character.id, {
                          arc: event.target.value,
                        })
                      }
                    />
                  </label>
                  <button
                    type="button"
                    className="btn small ghost danger-text"
                    onClick={async () => {
                      const ok = await confirmDialog({
                        title: '删除人物',
                        message: `删除人物「${character.name}」？`,
                        confirmText: '删除人物',
                        danger: true,
                      })
                      if (ok) removeCharacter(character.id)
                    }}
                  >
                    删除
                  </button>
                </article>
              )
            })}
          </div>
        </>
      )}

      {tab === 'locations' && (
        <>
          <div className="section-toolbar">
            <button type="button" className="btn small" onClick={addLocation}>
              + 地点
            </button>
          </div>
          <div className="card-grid">
            {book.locations.map((location) => {
              const usage = scenes.filter(
                (scene) => scene.locationId === location.id,
              ).length
              return (
                <article className="panel setting-card" key={location.id}>
                  <div className="setting-card-head">
                    <input
                      className="setting-name"
                      value={location.name}
                      onChange={(event) =>
                        updateLocation(location.id, {
                          name: event.target.value,
                        })
                      }
                    />
                    <span className="soft-badge">{usage} 场景</span>
                  </div>
                  <label className="field">
                    <span>类型</span>
                    <input
                      className="input"
                      value={location.type}
                      onChange={(event) =>
                        updateLocation(location.id, {
                          type: event.target.value,
                        })
                      }
                    />
                  </label>
                  <label className="field">
                    <span>描述</span>
                    <textarea
                      className="input"
                      rows={3}
                      value={location.description}
                      onChange={(event) =>
                        updateLocation(location.id, {
                          description: event.target.value,
                        })
                      }
                    />
                  </label>
                  <button
                    type="button"
                    className="btn small ghost danger-text"
                    onClick={async () => {
                      const ok = await confirmDialog({
                        title: '删除地点',
                        message: `删除地点「${location.name}」？`,
                        confirmText: '删除地点',
                        danger: true,
                      })
                      if (ok) removeLocation(location.id)
                    }}
                  >
                    删除
                  </button>
                </article>
              )
            })}
          </div>
        </>
      )}

      {tab === 'timeline' && (
        <>
          <div className="section-toolbar">
            <button type="button" className="btn small" onClick={addEvent}>
              + 事件
            </button>
          </div>
          <div className="timeline">
            {book.events.map((event) => (
              <article className="panel event-card" key={event.id}>
                <div className="event-rail">
                  <span className="event-time">{event.time || '时间待定'}</span>
                  <span className="event-dot" />
                </div>
                <div className="event-body">
                  <div className="event-head">
                    <input
                      className="setting-name"
                      value={event.title}
                      onChange={(inputEvent) =>
                        updateEvent(event.id, {
                          title: inputEvent.target.value,
                        })
                      }
                    />
                    <button
                      type="button"
                      className="btn small ghost danger-text"
                      onClick={() => removeEvent(event.id)}
                    >
                      删除
                    </button>
                  </div>
                  <div className="event-grid">
                    <label className="field">
                      <span>时间</span>
                      <input
                        className="input"
                        value={event.time}
                        placeholder="如：十日前 · 夜"
                        onChange={(inputEvent) =>
                          updateEvent(event.id, {
                            time: inputEvent.target.value,
                          })
                        }
                      />
                    </label>
                    <label className="field">
                      <span>地点</span>
                      <select
                        className="input"
                        value={event.locationId ?? ''}
                        onChange={(inputEvent) =>
                          updateEvent(event.id, {
                            locationId: inputEvent.target.value || undefined,
                          })
                        }
                      >
                        <option value="">未定</option>
                        {book.locations.map((location) => (
                          <option key={location.id} value={location.id}>
                            {location.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>关联场景</span>
                      <select
                        className="input"
                        value={event.sceneId ?? ''}
                        onChange={(inputEvent) =>
                          updateEvent(event.id, {
                            sceneId: inputEvent.target.value || undefined,
                          })
                        }
                      >
                        <option value="">未关联</option>
                        {scenes.map((scene) => (
                          <option key={scene.id} value={scene.id}>
                            {scene.title}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div className="event-characters">
                    {book.characters.map((character) => {
                      const active = event.characterIds.includes(character.id)
                      return (
                        <button
                          key={character.id}
                          type="button"
                          className={`character-chip ${active ? 'active' : ''}`}
                          onClick={() =>
                            updateEvent(event.id, {
                              characterIds: active
                                ? event.characterIds.filter(
                                    (id) => id !== character.id,
                                  )
                                : [...event.characterIds, character.id],
                            })
                          }
                        >
                          {character.name}
                        </button>
                      )
                    })}
                  </div>
                  <textarea
                    className="input event-note"
                    rows={2}
                    value={event.note}
                    placeholder="事件说明"
                    onChange={(inputEvent) =>
                      updateEvent(event.id, {
                        note: inputEvent.target.value,
                      })
                    }
                  />
                </div>
              </article>
            ))}
          </div>
        </>
      )}
    {tab === 'network' && <RelationshipNetwork />}
    </div>
  )
}