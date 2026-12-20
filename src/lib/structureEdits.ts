import type {
  ActKindAssignment,
  BookEntitiesData,
  StructureEdit,
} from '../data/gateway'
import type {
  Act,
  ActKind,
  BookData,
  Chapter,
  Character,
  CharacterRelation,
  Connection,
  FreeZone,
  LineData,
  LocationData,
  Membership,
  Organization,
  Scene,
  Segment,
  StoryEvent,
  VolumeData,
} from '../types'

/**
 * 细粒度结构命令的差异规划。
 *
 * 只有在前端能证明“自上次落盘以来的全部结构差异都能用细粒度命令表达”时
 * 才返回编辑列表；任何其他结构变化（书籍元数据、章增删、组织/归属/关系、
 * 删除卷等）返回 null，调用方回退到整库快照同步。
 */

export interface StructureSublineSnapshot {
  id: string
  metadata: string
  acts: Record<string, StructureActSnapshot>
}

export interface StructureActSnapshot {
  kind: ActKind
  signature: string
}

export interface StructureVolumeSnapshot {
  id: string
  /** 幕/场段/支线/游离区与场景引用是否自洽；不自洽时不做细粒度同步。 */
  supported: boolean
  metadata: string
  actOrder: string[]
  acts: Record<string, StructureActSnapshot>
  segments: Record<string, { actId: string; signature: string }>
  sublines: Record<string, StructureSublineSnapshot>
  freeZoneId: string | null
  freeZone: string | null
  scenes: Record<string, string>
  chapters: Record<string, string>
}

export interface StructureBookSnapshot {
  id: string
  metadata: string
  protagonistId: string | null
  organizations: Record<string, string>
  characters: Record<string, string>
  locations: Record<string, string>
  events: Record<string, string>
  connections: Record<string, string>
  memberships: Record<string, string>
  characterRelations: Record<string, string>
  volumes: StructureVolumeSnapshot[]
}

export interface StructureSnapshot {
  books: StructureBookSnapshot[]
}

export interface StructurePlan {
  edits: StructureEdit[]
  /** 实体命令落盘后用于刷新 `books.entities_hash`。 */
  bookEntities: BookEntitiesData[]
}

interface EntityPlan {
  edits: StructureEdit[]
  changed: boolean
}

function stable(value: unknown): string {
  return JSON.stringify(value)
}

function bookMetadata(book: BookData): string {
  return stable({
    id: book.id,
    title: book.title,
    subtitle: book.subtitle,
    genre: book.genre,
    targetWords: book.targetWords,
  })
}

function characterSignature(character: Character): string {
  return stable({
    id: character.id,
    name: character.name,
    role: character.role,
    description: character.description,
    arc: character.arc,
  })
}

function locationSignature(location: LocationData): string {
  return stable({
    id: location.id,
    name: location.name,
    type: location.type,
    description: location.description,
  })
}

function eventSignature(event: StoryEvent): string {
  return stable({
    id: event.id,
    title: event.title,
    time: event.time,
    locationId: event.locationId ?? null,
    characterIds: event.characterIds,
    sceneId: event.sceneId ?? null,
    note: event.note,
  })
}

function connectionSignature(connection: Connection): string {
  return stable({
    id: connection.id,
    fromType: connection.fromType,
    fromId: connection.fromId,
    toType: connection.toType,
    toId: connection.toId,
    kind: connection.kind,
    note: connection.note,
    fulfilled: connection.fulfilled,
  })
}

function organizationSignature(organization: Organization): string {
  return stable({
    id: organization.id,
    name: organization.name,
    type: organization.type,
    description: organization.description,
  })
}

function membershipSignature(membership: Membership): string {
  return stable({
    id: membership.id,
    characterId: membership.characterId,
    organizationId: membership.organizationId,
    role: membership.role,
    fromVolumeId: membership.fromVolumeId,
    toVolumeId: membership.toVolumeId ?? null,
    note: membership.note,
  })
}

function relationSignature(relation: CharacterRelation): string {
  return stable({
    id: relation.id,
    fromCharacterId: relation.fromCharacterId,
    toCharacterId: relation.toCharacterId,
    kind: relation.kind,
    direction: relation.direction,
    fromVolumeId: relation.fromVolumeId,
    toVolumeId: relation.toVolumeId ?? null,
    note: relation.note,
  })
}

function actMetadataSignature(act: VolumeData['acts'][number]): string {
  return stable({
    id: act.id,
    lineId: act.lineId ?? null,
    summary: act.summary,
    entry: act.entry,
    exit: act.exit,
    turningPoint: act.turningPoint,
    targetWords: act.targetWords,
  })
}

function segmentSignature(segment: Segment): string {
  return stable({
    id: segment.id,
    actId: segment.actId,
    index: segment.index,
    title: segment.title,
    beat: segment.beat,
    pace: segment.pace,
  })
}

function sublineMetadataSignature(line: LineData): string {
  return stable({
    id: line.id,
    name: line.name,
    kind: line.kind,
    color: line.color,
    theme: line.theme,
    parentId: line.parentId ?? null,
    startBeforeMain: line.startBeforeMain ?? false,
    recallSceneId: line.recallSceneId ?? null,
    startNote: line.startNote ?? null,
  })
}

function sublineActMetadataSignature(act: Act): string {
  return stable({
    id: act.id,
    summary: act.summary,
    entry: act.entry,
    exit: act.exit,
    turningPoint: act.turningPoint,
    targetWords: act.targetWords,
    sceneIds: [...act.sceneIds].sort(),
  })
}

function volumeMetadata(volume: VolumeData): string {
  return stable({
    id: volume.id,
    bookId: volume.bookId,
    title: volume.title,
    order: volume.order,
    mainConflict: volume.mainConflict,
  })
}

function freeZoneSignature(zone: FreeZone | undefined): string | null {
  if (!zone) return null
  return stable({
    id: zone.id,
    title: zone.title,
    note: zone.note,
    position: zone.position,
  })
}

function sceneSignature(scene: Scene): string {
  return stable({
    id: scene.id,
    volumeId: scene.volumeId,
    container: scene.container,
    order: scene.order,
    title: scene.title,
    locationId: scene.locationId ?? null,
    storyTime: scene.storyTime,
    characterIds: scene.characterIds,
    activeOutlineVersionId: scene.activeOutlineVersionId,
    status: scene.status,
    subActIds: scene.subActIds,
    notes: scene.notes,
    staleBody: scene.staleBody,
    outlineVersions: scene.outlineVersions.map((version) => ({
      id: version.id,
      name: version.name,
    })),
  })
}

function chapterSignature(chapter: Chapter): string {
  return stable({
    id: chapter.id,
    volumeId: chapter.volumeId,
    index: chapter.index,
    title: chapter.title,
    targetWords: chapter.targetWords,
    status: chapter.status,
    mappings: chapter.mappings.map((mapping) => ({
      id: mapping.id,
      sceneId: mapping.sceneId,
      coverage: mapping.coverage,
      note: mapping.note,
      words: mapping.words ?? null,
    })),
  })
}

/**
 * 场段/游离区的 `sceneIds` 由场景的 order 派生；支线幕的 `sceneIds` 由
 * `scene.subActIds` 派生。若前端数据不自洽，细粒度命令无法可靠重建，
 * 直接回退整库同步。
 */
function volumeIsSupported(volume: VolumeData): boolean {
  const segmentIds = new Set<string>()
  for (const act of volume.acts) {
    for (const segment of act.segments) segmentIds.add(segment.id)
  }
  const freeZoneId = volume.freeZone?.id ?? null
  const scenes = [...volume.scenes]
  for (const scene of scenes) {
    if (scene.container.type === 'segment') {
      if (!segmentIds.has(scene.container.segmentId)) return false
    } else if (scene.container.freeZoneId !== freeZoneId) {
      return false
    }
  }

  const ordered = scenes
    .map((scene, index) => ({ scene, index }))
    .sort((left, right) => {
      if (left.scene.order !== right.scene.order) {
        return left.scene.order - right.scene.order
      }
      return left.index - right.index
    })
    .map((entry) => entry.scene)

  for (const act of volume.acts) {
    for (const segment of act.segments) {
      const derived = ordered
        .filter(
          (scene) =>
            scene.container.type === 'segment' &&
            scene.container.segmentId === segment.id,
        )
        .map((scene) => scene.id)
      if (
        derived.length !== segment.sceneIds.length ||
        derived.some((id, index) => id !== segment.sceneIds[index])
      ) {
        return false
      }
    }
  }
  if (volume.freeZone) {
    const derived = ordered
      .filter(
        (scene) =>
          scene.container.type === 'free' &&
          scene.container.freeZoneId === volume.freeZone?.id,
      )
      .map((scene) => scene.id)
    const explicit = volume.freeZone.sceneIds
    if (
      derived.length !== explicit.length ||
      derived.some((id, index) => id !== explicit[index])
    ) {
      return false
    }
  }

  const sublineActs = new Map<string, Set<string>>()
  for (const line of volume.sublines) {
    for (const act of line.acts) sublineActs.set(act.id, new Set(act.sceneIds))
  }
  for (const scene of scenes) {
    for (const actId of scene.subActIds) {
      const tagged = sublineActs.get(actId)
      if (!tagged) return false
      if (!tagged.has(scene.id)) return false
    }
  }
  for (const [actId, tagged] of sublineActs) {
    for (const sceneId of tagged) {
      const scene = scenes.find((item) => item.id === sceneId)
      if (!scene || !scene.subActIds.includes(actId)) return false
    }
  }
  return true
}

function snapshotBookEntities(book: BookData): BookEntitiesData {
  return {
    bookId: book.id,
    protagonistId: book.protagonistId,
    characters: book.characters,
    locations: book.locations,
    events: book.events,
    organizations: book.organizations,
    memberships: book.memberships,
    characterRelations: book.characterRelations,
    connections: book.connections,
  }
}

export function snapshotStructure(books: BookData[]): StructureSnapshot {
  return {
    books: books.map((book) => ({
      id: book.id,
      metadata: bookMetadata(book),
      protagonistId: book.protagonistId ?? null,
      organizations: Object.fromEntries(
        book.organizations.map((organization) => [
          organization.id,
          organizationSignature(organization),
        ]),
      ),
      characters: Object.fromEntries(
        book.characters.map((character) => [
          character.id,
          characterSignature(character),
        ]),
      ),
      locations: Object.fromEntries(
        book.locations.map((location) => [
          location.id,
          locationSignature(location),
        ]),
      ),
      events: Object.fromEntries(
        book.events.map((event) => [event.id, eventSignature(event)]),
      ),
      connections: Object.fromEntries(
        book.connections.map((connection) => [
          connection.id,
          connectionSignature(connection),
        ]),
      ),
      memberships: Object.fromEntries(
        book.memberships.map((membership) => [
          membership.id,
          membershipSignature(membership),
        ]),
      ),
      characterRelations: Object.fromEntries(
        book.characterRelations.map((relation) => [
          relation.id,
          relationSignature(relation),
        ]),
      ),
      volumes: book.volumes.map((volume) => {
        const segments: Record<string, { actId: string; signature: string }> = {}
        for (const act of volume.acts) {
          for (const segment of act.segments) {
            segments[segment.id] = {
              actId: segment.actId,
              signature: segmentSignature(segment),
            }
          }
        }
        return {
          id: volume.id,
          supported: volumeIsSupported(volume),
          metadata: volumeMetadata(volume),
          actOrder: volume.acts.map((act) => act.id),
          acts: Object.fromEntries(
            volume.acts.map((act) => [
              act.id,
              {
                kind: act.kind,
                signature: actMetadataSignature(act),
              },
            ]),
          ),
          segments,
          sublines: Object.fromEntries(
            volume.sublines.map((line) => [
              line.id,
              {
                id: line.id,
                metadata: sublineMetadataSignature(line),
                acts: Object.fromEntries(
                  line.acts.map((act) => [
                    act.id,
                    {
                      kind: act.kind,
                      signature: sublineActMetadataSignature(act),
                    },
                  ]),
                ),
              },
            ]),
          ),
          freeZoneId: volume.freeZone?.id ?? null,
          freeZone: freeZoneSignature(volume.freeZone),
          scenes: Object.fromEntries(
            volume.scenes.map((scene) => [scene.id, sceneSignature(scene)]),
          ),
          chapters: Object.fromEntries(
            volume.chapters.map((chapter) => [
              chapter.id,
              chapterSignature(chapter),
            ]),
          ),
        }
      }),
    })),
  }
}

/**
 * 人物/地点/事件/连接的差异，以及删除人物导致的归属/关系级联。
 * 组织、归属、关系出现无法解释的差异时返回 null。
 */
function planBookEntities(
  previous: StructureBookSnapshot,
  book: BookData,
): EntityPlan | null {
  const previousCharacterIds = new Set(Object.keys(previous.characters))
  const currentCharacterIds = new Set(book.characters.map((item) => item.id))
  const removedCharacterIds = new Set(
    [...previousCharacterIds].filter((id) => !currentCharacterIds.has(id)),
  )
  const protagonistChanged =
    (book.protagonistId ?? null) !== previous.protagonistId

  const edits: StructureEdit[] = []
  const currentMembershipIds = new Set(
    book.memberships.map((membership) => membership.id),
  )
  const currentRelationIds = new Set(
    book.characterRelations.map((relation) => relation.id),
  )
  const currentOrganizationIds = new Set(
    book.organizations.map((organization) => organization.id),
  )
  const currentLocationIds = new Set(book.locations.map((item) => item.id))
  const currentEventIds = new Set(book.events.map((item) => item.id))
  const currentConnectionIds = new Set(
    book.connections.map((item) => item.id),
  )

  // 先删除子记录，再删除人物/组织等被引用实体。
  for (const id of Object.keys(previous.memberships)) {
    if (!currentMembershipIds.has(id)) {
      edits.push({ kind: 'deleteMembership', bookId: book.id, membershipId: id })
    }
  }
  for (const id of Object.keys(previous.characterRelations)) {
    if (!currentRelationIds.has(id)) {
      edits.push({
        kind: 'deleteCharacterRelation',
        bookId: book.id,
        relationId: id,
      })
    }
  }
  for (const id of removedCharacterIds) {
    edits.push({ kind: 'deleteCharacter', bookId: book.id, characterId: id })
  }
  for (const id of Object.keys(previous.organizations)) {
    if (!currentOrganizationIds.has(id)) {
      edits.push({
        kind: 'deleteOrganization',
        bookId: book.id,
        organizationId: id,
      })
    }
  }
  for (const id of Object.keys(previous.locations)) {
    if (!currentLocationIds.has(id)) {
      edits.push({ kind: 'deleteLocation', bookId: book.id, locationId: id })
    }
  }
  for (const id of Object.keys(previous.events)) {
    if (!currentEventIds.has(id)) {
      edits.push({ kind: 'deleteEvent', bookId: book.id, eventId: id })
    }
  }
  for (const id of Object.keys(previous.connections)) {
    if (!currentConnectionIds.has(id)) {
      edits.push({
        kind: 'deleteConnection',
        bookId: book.id,
        connectionId: id,
      })
    }
  }

  for (const character of book.characters) {
    if (
      previous.characters[character.id] === undefined ||
      previous.characters[character.id] !== characterSignature(character)
    ) {
      edits.push({ kind: 'saveCharacter', bookId: book.id, character })
    }
  }
  if (protagonistChanged) {
    edits.push({
      kind: 'saveProtagonist',
      bookId: book.id,
      protagonistId: book.protagonistId,
    })
  }
  for (const location of book.locations) {
    if (
      previous.locations[location.id] === undefined ||
      previous.locations[location.id] !== locationSignature(location)
    ) {
      edits.push({ kind: 'saveLocation', bookId: book.id, location })
    }
  }
  for (const organization of book.organizations) {
    if (
      previous.organizations[organization.id] === undefined ||
      previous.organizations[organization.id] !==
        organizationSignature(organization)
    ) {
      edits.push({
        kind: 'saveOrganization',
        bookId: book.id,
        organization,
      })
    }
  }
  for (const membership of book.memberships) {
    if (
      previous.memberships[membership.id] === undefined ||
      previous.memberships[membership.id] !== membershipSignature(membership)
    ) {
      edits.push({
        kind: 'saveMembership',
        bookId: book.id,
        membership,
      })
    }
  }
  for (const relation of book.characterRelations) {
    if (
      previous.characterRelations[relation.id] === undefined ||
      previous.characterRelations[relation.id] !== relationSignature(relation)
    ) {
      edits.push({
        kind: 'saveCharacterRelation',
        bookId: book.id,
        relation,
      })
    }
  }
  for (const event of book.events) {
    if (
      previous.events[event.id] === undefined ||
      previous.events[event.id] !== eventSignature(event)
    ) {
      edits.push({ kind: 'saveEvent', bookId: book.id, event })
    }
  }
  for (const connection of book.connections) {
    if (
      previous.connections[connection.id] === undefined ||
      previous.connections[connection.id] !== connectionSignature(connection)
    ) {
      edits.push({ kind: 'saveConnection', bookId: book.id, connection })
    }
  }

  return { edits, changed: edits.length > 0 }
}

export function planStructureEdits(
  previous: StructureSnapshot,
  books: BookData[],
): StructurePlan | null {
  if (previous.books.length !== books.length) return null

  const bookMetaSaves: StructureEdit[] = []
  const volumeSaves: StructureEdit[] = []
  const volumeDeletes: StructureEdit[] = []
  const freeZoneSaves: StructureEdit[] = []
  const segmentSaves: StructureEdit[] = []
  const actSaves: StructureEdit[] = []
  const actKindSaves: StructureEdit[] = []
  const actDeletes: StructureEdit[] = []
  const sublineDeletes: StructureEdit[] = []
  const sublineSaves: StructureEdit[] = []
  const entityDeletes: StructureEdit[] = []
  const entityUpserts: StructureEdit[] = []
  const membershipSaves: StructureEdit[] = []
  const relationSaves: StructureEdit[] = []
  const eventSaves: StructureEdit[] = []
  const connectionSaves: StructureEdit[] = []
  const sceneDeletes: StructureEdit[] = []
  const segmentDeletes: StructureEdit[] = []
  const sceneSaves: StructureEdit[] = []
  const chapterDeletes: StructureEdit[] = []
  const chapterSaves: StructureEdit[] = []
  const bookEntities: BookEntitiesData[] = []

  for (let index = 0; index < books.length; index++) {
    const book = books[index]
    const previousBook = previous.books[index]
    if (!previousBook || previousBook.id !== book.id) return null
    if (previousBook.metadata !== bookMetadata(book)) {
      bookMetaSaves.push({
        kind: 'saveBookMeta',
        bookId: book.id,
        title: book.title,
        subtitle: book.subtitle,
        genre: book.genre,
        targetWords: book.targetWords,
      })
    }

    const entityPlan = planBookEntities(previousBook, book)
    if (!entityPlan) return null
    if (entityPlan.changed) bookEntities.push(snapshotBookEntities(book))
    for (const edit of entityPlan.edits) {
      if (
        edit.kind === 'deleteCharacter' ||
        edit.kind === 'deleteLocation' ||
        edit.kind === 'deleteEvent' ||
        edit.kind === 'deleteConnection' ||
        edit.kind === 'deleteOrganization' ||
        edit.kind === 'deleteMembership' ||
        edit.kind === 'deleteCharacterRelation'
      ) {
        entityDeletes.push(edit)
      } else if (
        edit.kind === 'saveCharacter' ||
        edit.kind === 'saveLocation' ||
        edit.kind === 'saveOrganization' ||
        edit.kind === 'saveProtagonist'
      ) {
        entityUpserts.push(edit)
      } else if (edit.kind === 'saveMembership') {
        membershipSaves.push(edit)
      } else if (edit.kind === 'saveCharacterRelation') {
        relationSaves.push(edit)
      } else if (edit.kind === 'saveEvent') {
        eventSaves.push(edit)
      } else if (edit.kind === 'saveConnection') {
        connectionSaves.push(edit)
      } else {
        return null
      }
    }

    const previousVolumes = new Map(
      previousBook.volumes.map((volume) => [volume.id, volume]),
    )
    const currentVolumeIds = new Set(book.volumes.map((volume) => volume.id))
    for (const previousVolume of previousBook.volumes) {
      if (!currentVolumeIds.has(previousVolume.id)) {
        volumeDeletes.push({
          kind: 'deleteVolume',
          bookId: book.id,
          volumeId: previousVolume.id,
        })
      }
    }
    const sharedCurrent = book.volumes
      .filter((volume) => previousVolumes.has(volume.id))
      .map((volume) => volume.id)
    const previousOrder = previousBook.volumes
      .filter((volume) => currentVolumeIds.has(volume.id))
      .map((volume) => volume.id)
    if (stable(sharedCurrent) !== stable(previousOrder)) return null

    for (const volume of book.volumes) {
      const previousVolume = previousVolumes.get(volume.id)
      if (!previousVolume) {
        if (volume.chapters.length > 0) return null
        if (!volumeIsSupported(volume)) return null
        volumeSaves.push({
          kind: 'saveVolume',
          bookId: book.id,
          volume,
        })
        for (const scene of volume.scenes) {
          sceneSaves.push({
            kind: 'saveScene',
            bookId: book.id,
            volumeId: volume.id,
            scene,
          })
        }
        continue
      }

      if (!previousVolume.supported || !volumeIsSupported(volume)) return null
      if (previousVolume.metadata !== volumeMetadata(volume)) {
        volumeSaves.push({
          kind: 'saveVolume',
          bookId: book.id,
          volume,
        })
      }

      const currentActs = new Map(
        volume.acts.map((act) => [act.id, act]),
      )
      for (const actId of Object.keys(previousVolume.acts)) {
        if (!currentActs.has(actId)) {
          actDeletes.push({
            kind: 'deleteAct',
            bookId: book.id,
            actId,
          })
        }
      }
      const mainKindAssignments: ActKindAssignment[] = []
      for (const act of volume.acts) {
        const previousAct = previousVolume.acts[act.id]
        if (!previousAct) {
          actSaves.push({
            kind: 'saveAct',
            bookId: book.id,
            volumeId: volume.id,
            act,
          })
        } else if (previousAct.kind !== act.kind) {
          if (previousAct.signature !== actMetadataSignature(act)) {
            // 元数据先按旧类型写入，再单独调整类型。
            actSaves.push({
              kind: 'saveAct',
              bookId: book.id,
              volumeId: volume.id,
              act: { ...act, kind: previousAct.kind },
            })
          }
          mainKindAssignments.push({ actId: act.id, kind: act.kind })
        } else if (previousAct.signature !== actMetadataSignature(act)) {
          actSaves.push({
            kind: 'saveAct',
            bookId: book.id,
            volumeId: volume.id,
            act,
          })
        }
      }
      if (mainKindAssignments.length > 0) {
        actKindSaves.push({
          kind: 'saveActKinds',
          bookId: book.id,
          volumeId: volume.id,
          assignments: mainKindAssignments,
        })
      }
      const currentLines = new Map(
        volume.sublines.map((line) => [line.id, line]),
      )
      for (const lineId of Object.keys(previousVolume.sublines)) {
        if (!currentLines.has(lineId)) {
          sublineDeletes.push({
            kind: 'deleteSubline',
            bookId: book.id,
            lineId,
          })
        }
      }
      for (const line of volume.sublines) {
        const previousLine = previousVolume.sublines[line.id]
        if (!previousLine) {
          sublineSaves.push({
            kind: 'saveSubline',
            bookId: book.id,
            volumeId: volume.id,
            line,
          })
          continue
        }
        if (previousLine.metadata !== sublineMetadataSignature(line)) {
          sublineSaves.push({
            kind: 'saveSubline',
            bookId: book.id,
            volumeId: volume.id,
            line,
          })
        }
        const currentActs = new Map(
          line.acts.map((act) => [act.id, act]),
        )
        for (const actId of Object.keys(previousLine.acts)) {
          if (!currentActs.has(actId)) {
            sublineDeletes.push({
              kind: 'deleteSublineAct',
              bookId: book.id,
              actId,
            })
          }
        }
        const sublineKindAssignments: ActKindAssignment[] = []
        for (const act of line.acts) {
          const previousAct = previousLine.acts[act.id]
          if (!previousAct) {
            sublineSaves.push({
              kind: 'saveSublineAct',
              bookId: book.id,
              volumeId: volume.id,
              lineId: line.id,
              act,
            })
          } else if (previousAct.kind !== act.kind) {
            if (
              previousAct.signature !== sublineActMetadataSignature(act)
            ) {
              sublineSaves.push({
                kind: 'saveSublineAct',
                bookId: book.id,
                volumeId: volume.id,
                lineId: line.id,
                act: { ...act, kind: previousAct.kind },
              })
            }
            sublineKindAssignments.push({ actId: act.id, kind: act.kind })
          } else if (
            previousAct.signature !== sublineActMetadataSignature(act)
          ) {
            sublineSaves.push({
              kind: 'saveSublineAct',
              bookId: book.id,
              volumeId: volume.id,
              lineId: line.id,
              act,
            })
          }
        }
        if (sublineKindAssignments.length > 0) {
          sublineSaves.push({
            kind: 'saveSublineActKinds',
            bookId: book.id,
            lineId: line.id,
            assignments: sublineKindAssignments,
          })
        }
      }

      const currentSegments = new Map<string, Segment>()
      for (const act of volume.acts) {
        for (const segment of act.segments) {
          currentSegments.set(segment.id, segment)
        }
      }
      for (const segmentId of Object.keys(previousVolume.segments)) {
        if (!currentSegments.has(segmentId)) {
          segmentDeletes.push({
            kind: 'deleteSegment',
            bookId: book.id,
            segmentId,
          })
        }
      }
      for (const segment of currentSegments.values()) {
        const previousSegment = previousVolume.segments[segment.id]
        if (previousSegment === undefined) {
          segmentSaves.push({
            kind: 'saveSegment',
            bookId: book.id,
            volumeId: volume.id,
            actId: segment.actId,
            segment,
          })
        } else if (previousSegment.signature !== segmentSignature(segment)) {
          if (previousSegment.actId !== segment.actId) return null
          segmentSaves.push({
            kind: 'saveSegment',
            bookId: book.id,
            volumeId: volume.id,
            actId: segment.actId,
            segment,
          })
        }
      }

      const currentFreeZone = freeZoneSignature(volume.freeZone)
      if (previousVolume.freeZone === null) {
        if (currentFreeZone !== null && volume.freeZone) {
          freeZoneSaves.push({
            kind: 'saveFreeZone',
            bookId: book.id,
            volumeId: volume.id,
            freeZone: volume.freeZone,
          })
        }
      } else {
        if (currentFreeZone === null || !volume.freeZone) return null
        if (previousVolume.freeZone !== currentFreeZone) {
          if (previousVolume.freeZoneId !== volume.freeZone.id) return null
          freeZoneSaves.push({
            kind: 'saveFreeZone',
            bookId: book.id,
            volumeId: volume.id,
            freeZone: volume.freeZone,
          })
        }
      }

      const currentScenes = new Map(
        volume.scenes.map((scene) => [scene.id, scene]),
      )
      for (const sceneId of Object.keys(previousVolume.scenes)) {
        if (!currentScenes.has(sceneId)) {
          sceneDeletes.push({
            kind: 'deleteScene',
            bookId: book.id,
            sceneId,
          })
        }
      }
      for (const scene of volume.scenes) {
        const previousSignature = previousVolume.scenes[scene.id]
        if (
          previousSignature === undefined ||
          previousSignature !== sceneSignature(scene)
        ) {
          sceneSaves.push({
            kind: 'saveScene',
            bookId: book.id,
            volumeId: volume.id,
            scene,
          })
        }
      }

      const currentChapters = new Map(
        volume.chapters.map((chapter) => [chapter.id, chapter]),
      )
      for (const chapterId of Object.keys(previousVolume.chapters)) {
        if (!currentChapters.has(chapterId)) {
          chapterDeletes.push({
            kind: 'deleteChapter',
            bookId: book.id,
            chapterId,
          })
        }
      }
      for (const chapter of volume.chapters) {
        const previousSignature = previousVolume.chapters[chapter.id]
        if (
          previousSignature === undefined ||
          previousSignature !== chapterSignature(chapter)
        ) {
          chapterSaves.push({
            kind: 'saveChapter',
            bookId: book.id,
            volumeId: volume.id,
            chapter,
          })
        }
      }
    }
  }

  // 场景跨卷移动会表现为“旧卷删除 + 新卷新增”；删除会丢失该场景的文档历史，
// 因此整批回退到整库快照，由快照重建时保留文档。
  const savedSceneIds = new Set(
    sceneSaves
      .filter(
        (edit): edit is Extract<StructureEdit, { kind: 'saveScene' }> =>
          edit.kind === 'saveScene',
      )
      .map((edit) => edit.scene.id),
  )
  for (const edit of sceneDeletes) {
    if (
      edit.kind === 'deleteScene' &&
      savedSceneIds.has(edit.sceneId)
    ) {
      return null
    }
  }

  return {
    edits: [
      ...bookMetaSaves,
      ...volumeSaves,
      ...freeZoneSaves,
      ...actSaves,
      ...actKindSaves,
      ...segmentSaves,
      ...entityDeletes,
      ...entityUpserts,
      ...membershipSaves,
      ...relationSaves,
      ...sublineDeletes,
      ...chapterDeletes,
      ...sceneDeletes,
      ...segmentDeletes,
      ...actDeletes,
      ...volumeDeletes,
      ...sublineSaves,
      ...sceneSaves,
      ...eventSaves,
      ...connectionSaves,
      ...chapterSaves,
    ],
    bookEntities,
  }
}