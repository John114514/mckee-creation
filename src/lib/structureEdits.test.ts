import { describe, expect, it } from 'vitest'
import { makeSeed } from '../data/seed'
import type { LineData } from '../types'
import { planStructureEdits, snapshotStructure } from './structureEdits'

function seedBooks() {
  return structuredClone(makeSeed())
}

function segmentBook() {
  const books = seedBooks()
  const book = books[0]
  const volume = book.volumes[0]
  const act = volume.acts[0]
  const segments = act.segments
  const segment = segments[0]
  return { books, book, volume, act, segments, segment }
}

describe('细粒度结构差异规划', () => {
  it('只修改文档正文与版本 revision 时不产生命令', () => {
    const { books, book, volume, segment } = segmentBook()
    const snapshot = snapshotStructure(books)
    const scene = volume.scenes[0]
    const chapter = volume.chapters[0]
    book.bookOutline += '正文'
    volume.volumeOutline += '正文'
    scene.draft += '正文'
    scene.outlineVersions[0].text += '正文'
    scene.outlineVersions[0].revision += 1
    chapter.text += '正文'
    expect(segment.sceneIds.length).toBeGreaterThan(0)

    expect(planStructureEdits(snapshot, books)?.edits).toEqual([])
  })

  it('场景新增生成 saveScene，并保持场段自洽', () => {
    const { books, book, volume, segment } = segmentBook()
    const snapshot = snapshotStructure(books)
    const sceneId = 'test-fine-added'
    const versionId = 'test-fine-added-version'
    const now = Date.now()
    volume.scenes.push({
      id: sceneId,
      volumeId: volume.id,
      container: { type: 'segment', segmentId: segment.id },
      order: segment.sceneIds.length + 1,
      title: '增量新场景',
      storyTime: '',
      characterIds: [],
      outlineVersions: [
        {
          id: versionId,
          name: 'V1',
          text: '新场景大纲',
          revision: 1,
          createdAt: now,
          updatedAt: now,
        },
      ],
      activeOutlineVersionId: versionId,
      draft: '',
      status: 'empty',
      subActIds: [],
      notes: '',
      staleBody: false,
    })
    segment.sceneIds.push(sceneId)

    const edits = planStructureEdits(snapshot, books)?.edits
    expect(edits).toHaveLength(1)
    expect(edits?.[0]).toMatchObject({
      kind: 'saveScene',
      bookId: book.id,
      volumeId: volume.id,
      scene: { id: sceneId, title: '增量新场景' },
    })
  })

  it('场景删除生成 deleteScene', () => {
    const { books, book, volume, segment } = segmentBook()
    const snapshot = snapshotStructure(books)
    const removed = segment.sceneIds[0]
    segment.sceneIds = segment.sceneIds.filter((id) => id !== removed)
    volume.scenes = volume.scenes.filter((scene) => scene.id !== removed)
    for (const line of volume.sublines) {
      for (const act of line.acts) {
        act.sceneIds = act.sceneIds.filter((id) => id !== removed)
      }
    }
    for (const chapter of volume.chapters) {
      chapter.mappings = chapter.mappings.filter(
        (mapping) => mapping.sceneId !== removed,
      )
    }

    const edits = planStructureEdits(snapshot, books)?.edits
    expect(edits).toContainEqual({
      kind: 'deleteScene',
      bookId: book.id,
      sceneId: removed,
    })
  })

  it('章映射变化生成 saveChapter，其他章不动', () => {
    const { books, book, volume } = segmentBook()
    const snapshot = snapshotStructure(books)
    const chapter = volume.chapters[0]
    const scene = volume.scenes[0]
    if (!chapter.mappings.some((mapping) => mapping.sceneId === scene.id)) {
      chapter.mappings.push({
        id: 'test-fine-mapping',
        sceneId: scene.id,
        coverage: 'full',
        note: '增量映射',
      })
    } else {
      chapter.mappings[0].note = '增量映射'
    }

    const edits = planStructureEdits(snapshot, books)?.edits
    expect(edits).toHaveLength(1)
    expect(edits?.[0]).toMatchObject({
      kind: 'saveChapter',
      bookId: book.id,
      volumeId: volume.id,
      chapter: { id: chapter.id },
    })
  })

  it('书籍元数据生成 saveBookMeta，卷元数据生成 saveVolume', () => {
    {
      const { books, book } = segmentBook()
      const snapshot = snapshotStructure(books)
      book.title = '改过的书名'
      book.subtitle = '改过的副标题'
      book.genre = '改过的体裁'
      book.targetWords += 1000
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'saveBookMeta',
        bookId: book.id,
        title: book.title,
        subtitle: book.subtitle,
        genre: book.genre,
        targetWords: book.targetWords,
      })
      expect(plan?.bookEntities).toEqual([])
    }
    {
      const { books, book, volume } = segmentBook()
      const snapshot = snapshotStructure(books)
      volume.title = '改过的卷名'
      volume.mainConflict = '改过的主要矛盾'
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'saveVolume',
        bookId: book.id,
        volume,
      })
    }
  })

  it('新增章生成 saveChapter，场段自洽被破坏时回退整库同步', () => {
    {
      const { books, book, volume } = segmentBook()
      const snapshot = snapshotStructure(books)
      const chapter = structuredClone(volume.chapters[0])
      chapter.id = 'test-fine-new-chapter'
      chapter.index = volume.chapters.length + 1
      chapter.title = '新增章'
      volume.chapters.push(chapter)
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'saveChapter',
        bookId: book.id,
        volumeId: volume.id,
        chapter,
      })
    }
    {
      const { books, volume, segment } = segmentBook()
      const snapshot = snapshotStructure(books)
      segment.sceneIds.push('missing-scene')
      expect(planStructureEdits(snapshot, books)).toBeNull()
      expect(volume.scenes.some((scene) => scene.id === 'missing-scene')).toBe(
        false,
      )
    }
  })

  it('幕编辑生成 saveAct', () => {
    const { books, book, volume } = segmentBook()
    const snapshot = snapshotStructure(books)
    volume.acts[0].summary += '改过的幕概要'
    const plan = planStructureEdits(snapshot, books)
    expect(plan?.edits).toContainEqual({
      kind: 'saveAct',
      bookId: book.id,
      volumeId: volume.id,
      act: volume.acts[0],
    })
  })

  it('幕与支线幕的类型互换及类型加元数据批量调整', () => {
    {
      const { books, book, volume } = segmentBook()
      const [first, second] = volume.acts
      if (!first || !second) return
      const snapshot = snapshotStructure(books)
      const firstKind = first.kind
      first.kind = second.kind
      second.kind = firstKind
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'saveActKinds',
        bookId: book.id,
        volumeId: volume.id,
        assignments: [
          { actId: first.id, kind: first.kind },
          { actId: second.id, kind: second.kind },
        ],
      })
      expect(
        (plan?.edits ?? []).some((edit) => edit.kind === 'saveAct'),
      ).toBe(false)
    }
    {
      const { books, book, volume } = segmentBook()
      const line = volume.sublines[0]
      const [first, second] = line?.acts ?? []
      if (!line || !first || !second) return
      const snapshot = snapshotStructure(books)
      const firstKind = first.kind
      first.kind = second.kind
      second.kind = firstKind
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'saveSublineActKinds',
        bookId: book.id,
        lineId: line.id,
        assignments: [
          { actId: first.id, kind: first.kind },
          { actId: second.id, kind: second.kind },
        ],
      })
    }
    {
      const { books, book, volume } = segmentBook()
      const [first, second] = volume.acts
      if (!first || !second) return
      const snapshot = snapshotStructure(books)
      const oldKind = first.kind
      first.summary += '同时改概要'
      first.kind = second.kind
      second.kind = oldKind
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'saveAct',
        bookId: book.id,
        volumeId: volume.id,
        act: { ...first, kind: oldKind },
      })
      expect(plan?.edits).toContainEqual({
        kind: 'saveActKinds',
        bookId: book.id,
        volumeId: volume.id,
        assignments: [
          { actId: first.id, kind: first.kind },
          { actId: second.id, kind: second.kind },
        ],
      })
    }
    {
      const { books, book, volume } = segmentBook()
      const line = volume.sublines[0]
      const [first, second] = line?.acts ?? []
      if (!line || !first || !second) return
      const snapshot = snapshotStructure(books)
      const oldKind = first.kind
      first.summary += '同时改支线幕概要'
      first.kind = second.kind
      second.kind = oldKind
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'saveSublineAct',
        bookId: book.id,
        volumeId: volume.id,
        lineId: line.id,
        act: { ...first, kind: oldKind },
      })
      expect(plan?.edits).toContainEqual({
        kind: 'saveSublineActKinds',
        bookId: book.id,
        lineId: line.id,
        assignments: [
          { actId: first.id, kind: first.kind },
          { actId: second.id, kind: second.kind },
        ],
      })
    }
  })

  it('场景同卷换容器只生成 saveScene，不删除场景', () => {
    const books = seedBooks()
    const book = books[0]
    const volume = book.volumes.find(
      (item) =>
        item.freeZone &&
        item.scenes.some((scene) => scene.container.type === 'free'),
    )!
    const scene = volume.scenes.find(
      (item) => item.container.type === 'free',
    )!
    const target = volume.acts[0].segments[0]
    const maxOrder = volume.scenes
      .filter(
        (item) =>
          item.container.type === 'segment' &&
          item.container.segmentId === target.id,
      )
      .reduce((max, item) => Math.max(max, item.order), 0)
    const snapshot = snapshotStructure(books)

    volume.freeZone!.sceneIds = volume.freeZone!.sceneIds.filter(
      (id) => id !== scene.id,
    )
    scene.container = { type: 'segment', segmentId: target.id }
    scene.order = maxOrder + 1
    target.sceneIds = [...target.sceneIds, scene.id]

    const plan = planStructureEdits(snapshot, books)
    expect(plan).not.toBeNull()
    expect(
      plan!.edits.filter(
        (edit) =>
          edit.kind === 'saveScene' && edit.scene.id === scene.id,
      ),
    ).toHaveLength(1)
    expect(
      plan!.edits.some((edit) => edit.kind === 'deleteScene'),
    ).toBe(false)
  })

  it('场景跨卷移动回退整库同步，避免删除文档历史', () => {
    const { books, volume } = segmentBook()
    const targetVolume = books[0].volumes[1]
    if (!targetVolume) return
    const scene = volume.scenes.find(
      (item) => item.subActIds.length === 0,
    )
    const targetSegment = targetVolume.acts[0]?.segments[0]
    if (!scene || !targetSegment) return
    if (
      volume.sublines.some((line) =>
        line.acts.some((act) => act.sceneIds.includes(scene.id)),
      )
    ) {
      return
    }
    const snapshot = snapshotStructure(books)
    const container = scene.container
    if (container.type === 'segment') {
      const segmentId = container.segmentId
      const segment = volume.acts
        .flatMap((act) => act.segments)
        .find((item) => item.id === segmentId)
      if (segment) {
        segment.sceneIds = segment.sceneIds.filter((id) => id !== scene.id)
      }
    }
    volume.scenes = volume.scenes.filter((item) => item.id !== scene.id)
    targetSegment.sceneIds.push(scene.id)
    scene.volumeId = targetVolume.id
    scene.container = {
      type: 'segment',
      segmentId: targetSegment.id,
    }
    scene.order = targetSegment.sceneIds.length
    targetVolume.scenes.push(scene)
    expect(planStructureEdits(snapshot, books)).toBeNull()
  })

  it('幕增删生成 saveAct / deleteAct', () => {
    {
      const { books, book, volume } = segmentBook()
      const snapshot = snapshotStructure(books)
      const act = {
        id: 'test-fine-added-act',
        kind: 'he' as const,
        summary: '新增幕',
        entry: '',
        exit: '',
        turningPoint: '',
        targetWords: 1000,
        segments: [],
        sceneIds: [],
      }
      volume.acts.push(act)
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'saveAct',
        bookId: book.id,
        volumeId: volume.id,
        act,
      })
    }
    {
      const { books, book, volume } = segmentBook()
      const removed = volume.acts[volume.acts.length - 1]
      const snapshot = snapshotStructure(books)
      const removedSceneIds = new Set(
        removed.segments.flatMap((segment) => segment.sceneIds),
      )
      volume.acts = volume.acts.filter((act) => act.id !== removed.id)
      volume.scenes = volume.scenes.filter(
        (scene) => !removedSceneIds.has(scene.id),
      )
      for (const line of volume.sublines) {
        for (const act of line.acts) {
          act.sceneIds = act.sceneIds.filter(
            (id) => !removedSceneIds.has(id),
          )
        }
      }
      for (const chapter of volume.chapters) {
        chapter.mappings = chapter.mappings.filter(
          (mapping) => !removedSceneIds.has(mapping.sceneId),
        )
      }
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'deleteAct',
        bookId: book.id,
        actId: removed.id,
      })
    }
  })

  it('人物/地点/事件/连接各自生成独立命令', () => {
    const { books, book, volume } = segmentBook()
    const snapshot = snapshotStructure(books)
    const character = {
      id: 'test-fine-character',
      name: '新人物',
      role: '配角',
      description: '',
      arc: '',
    }
    book.characters.push(character)
    const location = {
      id: 'test-fine-location',
      name: '新地点',
      type: '地点',
      description: '',
    }
    book.locations.push(location)
    const event = {
      id: 'test-fine-event',
      title: '新事件',
      time: '',
      characterIds: [character.id],
      note: '',
    }
    book.events.push(event)
    book.connections.push({
      id: 'test-fine-connection',
      fromType: 'scene',
      fromId: volume.scenes[0].id,
      toType: 'scene',
      toId: volume.scenes[1].id,
      kind: 'causal',
      note: '',
      fulfilled: false,
    })

    const plan = planStructureEdits(snapshot, books)
    expect(plan).not.toBeNull()
    expect(plan?.edits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'saveCharacter', character }),
        expect.objectContaining({ kind: 'saveLocation', location }),
        expect.objectContaining({ kind: 'saveEvent', event }),
        expect.objectContaining({
          kind: 'saveConnection',
          connection: expect.objectContaining({ id: 'test-fine-connection' }),
        }),
      ]),
    )
    expect(plan?.bookEntities).toHaveLength(1)
    expect(plan?.bookEntities[0].characters).toContainEqual(character)
  })

  it('删除人物清理归属/关系并只更新受影响场景与事件', () => {
    const { books, book, volume } = segmentBook()
    const target = book.characters.find(
      (character) =>
        character.id !== book.protagonistId &&
        volume.scenes.some((scene) =>
          scene.characterIds.includes(character.id),
        ),
    )
    if (!target) return
    const snapshot = snapshotStructure(books)
    book.characters = book.characters.filter(
      (character) => character.id !== target.id,
    )
    book.memberships = book.memberships.filter(
      (membership) => membership.characterId !== target.id,
    )
    book.characterRelations = book.characterRelations.filter(
      (relation) =>
        relation.fromCharacterId !== target.id &&
        relation.toCharacterId !== target.id,
    )
    for (const scene of volume.scenes) {
      scene.characterIds = scene.characterIds.filter((id) => id !== target.id)
    }
    for (const event of book.events) {
      event.characterIds = event.characterIds.filter((id) => id !== target.id)
    }

    const plan = planStructureEdits(snapshot, books)
    expect(plan?.edits).toContainEqual({
      kind: 'deleteCharacter',
      bookId: book.id,
      characterId: target.id,
    })
    expect(
      plan?.edits.some((edit) => edit.kind === 'saveScene'),
    ).toBe(true)
    expect(plan?.bookEntities).toHaveLength(1)
  })

  it('删除地点会把场景与事件的地点引用一并更新', () => {
    const { books, book, volume } = segmentBook()
    const target = book.locations.find((location) =>
      volume.scenes.some((scene) => scene.locationId === location.id),
    )
    if (!target) return
    const snapshot = snapshotStructure(books)
    book.locations = book.locations.filter(
      (location) => location.id !== target.id,
    )
    for (const scene of volume.scenes) {
      if (scene.locationId === target.id) scene.locationId = undefined
    }
    for (const event of book.events) {
      if (event.locationId === target.id) event.locationId = undefined
    }

    const plan = planStructureEdits(snapshot, books)
    expect(plan?.edits).toContainEqual({
      kind: 'deleteLocation',
      bookId: book.id,
      locationId: target.id,
    })
    expect(
      plan?.edits.some((edit) => edit.kind === 'saveScene'),
    ).toBe(true)
  })

  it('场段新增与删除生成场段命令', () => {
    {
      const { books, book, volume, act } = segmentBook()
      const snapshot = snapshotStructure(books)
      const segment = {
        id: 'test-fine-segment',
        actId: act.id,
        index: act.segments.length + 100,
        title: '增量场段',
        beat: '',
        pace: 'normal' as const,
        sceneIds: [],
      }
      act.segments.push(segment)
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'saveSegment',
        bookId: book.id,
        volumeId: volume.id,
        actId: act.id,
        segment,
      })
    }
    {
      const { books, book, volume, act } = segmentBook()
      const snapshot = snapshotStructure(books)
      const removed = act.segments[0]
      const removedSceneIds = new Set(removed.sceneIds)
      act.segments = act.segments.filter(
        (segment) => segment.id !== removed.id,
      )
      volume.scenes = volume.scenes.filter(
        (scene) => !removedSceneIds.has(scene.id),
      )
      for (const line of volume.sublines) {
        for (const sublineAct of line.acts) {
          sublineAct.sceneIds = sublineAct.sceneIds.filter(
            (id) => !removedSceneIds.has(id),
          )
        }
      }
      for (const chapter of volume.chapters) {
        chapter.mappings = chapter.mappings.filter(
          (mapping) => !removedSceneIds.has(mapping.sceneId),
        )
      }
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'deleteSegment',
        bookId: book.id,
        segmentId: removed.id,
      })
      expect(
        plan?.edits.some((edit) => edit.kind === 'deleteScene'),
      ).toBe(true)
    }
  })

  it('新增卷与游离区生成结构命令', () => {
    {
      const { books, book, volume } = segmentBook()
      const snapshot = snapshotStructure(books)
      const act = {
        id: 'test-fine-volume-act',
        kind: 'qi' as const,
        summary: '',
        entry: '',
        exit: '',
        turningPoint: '',
        targetWords: 1000,
        segments: [],
        sceneIds: [],
      }
      book.volumes.push({
        id: 'test-fine-volume',
        bookId: book.id,
        title: '增量卷',
        order: volume.order + 100,
        mainConflict: '',
        volumeOutline: '',
        acts: [act],
        sublines: [],
        scenes: [],
        chapters: [],
      })
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual(
        expect.objectContaining({
          kind: 'saveVolume',
          bookId: book.id,
          volume: expect.objectContaining({ id: 'test-fine-volume' }),
        }),
      )
    }
    {
      const { books, book, volume } = segmentBook()
      const snapshot = snapshotStructure(books)
      const zone = {
        id: 'test-fine-free-zone',
        title: '新游离区',
        note: '',
        position: 999,
        sceneIds: [] as string[],
      }
      volume.freeZone = zone
      const scene = structuredClone(volume.scenes[0])
      scene.id = 'test-fine-free-scene'
      scene.container = { type: 'free', freeZoneId: zone.id }
      scene.order = 1
      zone.sceneIds.push(scene.id)
      volume.scenes.push(scene)
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'saveFreeZone',
        bookId: book.id,
        volumeId: volume.id,
        freeZone: zone,
      })
      expect(plan?.edits).toContainEqual(
        expect.objectContaining({
          kind: 'saveScene',
          scene: expect.objectContaining({ id: scene.id }),
        }),
      )
    }
  })

  it('组织、归属、关系生成独立命令，手动改主角生成 saveProtagonist', () => {
    {
      const { books, book } = segmentBook()
      const snapshot = snapshotStructure(books)
      const organization = book.organizations[0]
      if (!organization) return
      organization.description += '改过'
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'saveOrganization',
        bookId: book.id,
        organization,
      })
      expect(plan?.bookEntities).toHaveLength(1)
    }
    {
      const { books, book } = segmentBook()
      const snapshot = snapshotStructure(books)
      const membership = book.memberships[0]
      if (!membership) return
      membership.role += '改过'
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'saveMembership',
        bookId: book.id,
        membership,
      })
    }
    {
      const { books, book } = segmentBook()
      const snapshot = snapshotStructure(books)
      const relation = book.characterRelations[0]
      if (!relation) return
      relation.note += '改过'
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'saveCharacterRelation',
        bookId: book.id,
        relation,
      })
    }
    {
      const { books, book } = segmentBook()
      const snapshot = snapshotStructure(books)
      const candidate = book.characters.find(
        (character) => character.id !== book.protagonistId,
      )
      if (!candidate) return
      book.protagonistId = candidate.id
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'saveProtagonist',
        bookId: book.id,
        protagonistId: candidate.id,
      })
    }
  })

  it('删除组织先删除其归属，再删除组织', () => {
    const { books, book } = segmentBook()
    const target = book.organizations.find((organization) =>
      book.memberships.some(
        (membership) => membership.organizationId === organization.id,
      ),
    )
    if (!target) return
    const snapshot = snapshotStructure(books)
    const removedMemberships = book.memberships.filter(
      (membership) => membership.organizationId === target.id,
    )
    book.organizations = book.organizations.filter(
      (organization) => organization.id !== target.id,
    )
    book.memberships = book.memberships.filter(
      (membership) => membership.organizationId !== target.id,
    )

    const plan = planStructureEdits(snapshot, books)
    const edits = plan?.edits ?? []
    const organizationIndex = edits.findIndex(
      (edit) =>
        edit.kind === 'deleteOrganization' &&
        edit.organizationId === target.id,
    )
    expect(organizationIndex).toBeGreaterThanOrEqual(0)
    for (const membership of removedMemberships) {
      const membershipIndex = edits.findIndex(
        (edit) =>
          edit.kind === 'deleteMembership' &&
          edit.membershipId === membership.id,
      )
      expect(membershipIndex).toBeGreaterThanOrEqual(0)
      expect(membershipIndex).toBeLessThan(organizationIndex)
    }
  })

  it('删除卷生成 deleteVolume，不逐个删除卷内场景', () => {
    const { books, book } = segmentBook()
    if (book.volumes.length < 2) return
    book.memberships = []
    book.characterRelations = []
    const snapshot = snapshotStructure(books)
    const removed = book.volumes[0]
    const removedSceneIds = new Set(removed.scenes.map((scene) => scene.id))
    book.events.forEach((event) => {
      if (event.sceneId && removedSceneIds.has(event.sceneId)) {
        event.sceneId = undefined
      }
    })
    book.connections = book.connections.filter(
      (connection) =>
        !removedSceneIds.has(connection.fromId) &&
        !removedSceneIds.has(connection.toId),
    )
    book.volumes = book.volumes.filter((volume) => volume.id !== removed.id)

    const plan = planStructureEdits(snapshot, books)
    expect(plan?.edits).toContainEqual({
      kind: 'deleteVolume',
      bookId: book.id,
      volumeId: removed.id,
    })
    expect(
      (plan?.edits ?? []).some(
        (edit) =>
          edit.kind === 'deleteScene' && removedSceneIds.has(edit.sceneId),
      ),
    ).toBe(false)
  })

  it('章删除生成 deleteChapter', () => {
    const { books, book, volume } = segmentBook()
    const removed = volume.chapters[0]
    const snapshot = snapshotStructure(books)
    volume.chapters = volume.chapters.filter(
      (chapter) => chapter.id !== removed.id,
    )
    const plan = planStructureEdits(snapshot, books)
    expect(plan?.edits).toContainEqual({
      kind: 'deleteChapter',
      bookId: book.id,
      chapterId: removed.id,
    })
  })

  it('支线元数据与支线幕编辑生成独立命令', () => {
    {
      const { books, book, volume } = segmentBook()
      const line = volume.sublines[0]
      if (!line) return
      const snapshot = snapshotStructure(books)
      line.name += '（改）'
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'saveSubline',
        bookId: book.id,
        volumeId: volume.id,
        line,
      })
    }
    {
      const { books, book, volume } = segmentBook()
      const line = volume.sublines[0]
      const act = line?.acts[0]
      if (!line || !act) return
      const snapshot = snapshotStructure(books)
      act.summary += '（改）'
      act.turningPoint = '支线转折'
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'saveSublineAct',
        bookId: book.id,
        volumeId: volume.id,
        lineId: line.id,
        act,
      })
    }
    {
      const { books, book, volume } = segmentBook()
      const line = volume.sublines[0]
      const act = line?.acts[0]
      const scene = volume.scenes.find(
        (item) => !act?.sceneIds.includes(item.id),
      )
      if (!line || !act || !scene) return
      const snapshot = snapshotStructure(books)
      act.sceneIds.push(scene.id)
      scene.subActIds.push(act.id)
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'saveSublineAct',
        bookId: book.id,
        volumeId: volume.id,
        lineId: line.id,
        act,
      })
    }
  })

  it('支线幕与支线删除生成命令', () => {
    {
      const { books, book, volume } = segmentBook()
      const line = volume.sublines[0]
      const removedAct = line?.acts[0]
      if (!line || !removedAct) return
      const snapshot = snapshotStructure(books)
      line.acts = line.acts.filter((act) => act.id !== removedAct.id)
      for (const scene of volume.scenes) {
        scene.subActIds = scene.subActIds.filter(
          (id) => id !== removedAct.id,
        )
      }
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'deleteSublineAct',
        bookId: book.id,
        actId: removedAct.id,
      })
    }
    {
      const { books, book, volume } = segmentBook()
      const line = volume.sublines[0]
      if (!line) return
      const snapshot = snapshotStructure(books)
      const removedActIds = new Set(line.acts.map((act) => act.id))
      volume.sublines = volume.sublines.filter(
        (item) => item.id !== line.id,
      )
      for (const scene of volume.scenes) {
        scene.subActIds = scene.subActIds.filter(
          (id) => !removedActIds.has(id),
        )
      }
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'deleteSubline',
        bookId: book.id,
        lineId: line.id,
      })
    }
  })

  it('新增支线生成 saveSubline 并携带支线幕', () => {
    const { books, book, volume } = segmentBook()
    const scene = volume.scenes[0]
    if (!scene) return
    const snapshot = snapshotStructure(books)
    const actId = 'test-fine-line-act'
    const line: LineData = {
      id: 'test-fine-line',
      name: '新增支线',
      kind: 'sub',
      color: '#888',
      theme: '',
      startBeforeMain: false,
      startNote: '',
      acts: [
        {
          id: actId,
          lineId: 'test-fine-line',
          kind: 'qi',
          summary: '支线起点',
          entry: '',
          exit: '',
          turningPoint: '',
          targetWords: 1000,
          segments: [],
          sceneIds: [scene.id],
        },
      ],
    }
    volume.sublines.push(line)
    scene.subActIds.push(actId)
    const plan = planStructureEdits(snapshot, books)
    expect(plan?.edits).toContainEqual({
      kind: 'saveSubline',
      bookId: book.id,
      volumeId: volume.id,
      line,
    })
  })

  it('归属与关系的新增/删除生成命令', () => {
    {
      const { books, book, volume } = segmentBook()
      const snapshot = snapshotStructure(books)
      const membership = {
        id: 'test-fine-membership',
        characterId: book.characters[0].id,
        organizationId: book.organizations[0].id,
        role: '新归属',
        fromVolumeId: volume.id,
        note: '',
      }
      book.memberships.push(membership)
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'saveMembership',
        bookId: book.id,
        membership,
      })
    }
    {
      const { books, book } = segmentBook()
      const snapshot = snapshotStructure(books)
      const removed = book.memberships[0]
      if (!removed) return
      book.memberships = book.memberships.filter(
        (membership) => membership.id !== removed.id,
      )
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'deleteMembership',
        bookId: book.id,
        membershipId: removed.id,
      })
    }
    {
      const { books, book, volume } = segmentBook()
      const snapshot = snapshotStructure(books)
      const relation = {
        id: 'test-fine-relation',
        fromCharacterId: book.characters[0].id,
        toCharacterId: book.characters[1]?.id ?? book.characters[0].id,
        kind: 'friend' as const,
        direction: 'one-way' as const,
        fromVolumeId: volume.id,
        note: '',
      }
      book.characterRelations.push(relation)
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'saveCharacterRelation',
        bookId: book.id,
        relation,
      })
    }
    {
      const { books, book } = segmentBook()
      const snapshot = snapshotStructure(books)
      const removed = book.characterRelations[0]
      if (!removed) return
      book.characterRelations = book.characterRelations.filter(
        (relation) => relation.id !== removed.id,
      )
      const plan = planStructureEdits(snapshot, books)
      expect(plan?.edits).toContainEqual({
        kind: 'deleteCharacterRelation',
        bookId: book.id,
        relationId: removed.id,
      })
    }
  })
})