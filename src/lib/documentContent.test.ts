import { describe, expect, it } from 'vitest'
import { makeSeed } from '../data/seed'
import {
  findDocumentContent,
  structureFingerprint,
} from './documentContent'

function seedBook() {
  return makeSeed()[0]
}

describe('文档内容索引', () => {
  it('按五类文档从 BookData 取出正文', () => {
    const book = seedBook()
    const volume = book.volumes[0]
    const scene = volume.scenes[0]
    const chapter = volume.chapters[0]
    const version = scene.outlineVersions[0]

    expect(findDocumentContent([book], 'book_outline', book.id)).toEqual({
      content: book.bookOutline,
    })
    expect(
      findDocumentContent([book], 'volume_outline', volume.id),
    ).toEqual({ content: volume.volumeOutline })
    expect(findDocumentContent([book], 'scene_draft', scene.id)).toEqual({
      content: scene.draft,
    })
    expect(
      findDocumentContent([book], 'chapter_text', chapter.id),
    ).toEqual({ content: chapter.text })
    expect(
      findDocumentContent([book], 'scene_outline_version', version.id),
    ).toEqual({
      content: version.text,
      contentRevision: version.revision,
    })
    expect(findDocumentContent([book], 'chapter_text', 'missing')).toBeNull()
  })
})

describe('结构指纹', () => {
  it('忽略文档正文与随正文变化的版本字段', () => {
    const book = seedBook()
    const before = structureFingerprint([book])
    const volume = book.volumes[0]
    const scene = volume.scenes[0]
    const chapter = volume.chapters[0]
    const version = scene.outlineVersions[0]

    book.bookOutline += '正文修改'
    volume.volumeOutline += '正文修改'
    scene.draft += '正文修改'
    chapter.text += '正文修改'
    version.text += '正文修改'
    version.revision += 12
    version.updatedAt = Date.now()
    scene.draftBasedOnOutlineVersionId = version.id
    scene.draftBasedOnRevision = version.revision

    expect(structureFingerprint([book])).toBe(before)
  })

  it('检测场景、版本名称、设定等结构修改', () => {
    const book = seedBook()
    const before = structureFingerprint([book])
    book.volumes[0].scenes[0].title = '改过的场景标题'
    expect(structureFingerprint([book])).not.toBe(before)

    const book2 = seedBook()
    const reference = structureFingerprint([book2])
    book2.volumes[0].scenes[0].outlineVersions[0].name = '重新命名'
    expect(structureFingerprint([book2])).not.toBe(reference)

    const book3 = seedBook()
    const reference3 = structureFingerprint([book3])
    book3.characters[0].role = '改过的角色'
    expect(structureFingerprint([book3])).not.toBe(reference3)
  })
})