import { describe, expect, it } from 'vitest'
import { makeSeed } from '../data/seed'
import {
  parseWorkspaceJson,
  parseWorkspacePayload,
  serializeWorkspace,
  WORKSPACE_FORMAT,
  WORKSPACE_FORMAT_VERSION,
} from './workspaceFile'

const books = makeSeed()

describe('workspace envelope', () => {
  it('round-trips books through the versioned envelope', () => {
    const parsed = parseWorkspaceJson(serializeWorkspace(books))
    expect(parsed.legacy).toBe(false)
    expect(parsed.formatVersion).toBe(WORKSPACE_FORMAT_VERSION)
    expect(parsed.books.map((book) => book.id)).toEqual(['book-mist', 'book-night'])
  })

  it('accepts the legacy raw BookData[] array', () => {
    const parsed = parseWorkspacePayload(books)
    expect(parsed.legacy).toBe(true)
    expect(parsed.formatVersion).toBe(0)
    expect(parsed.books).toHaveLength(2)
  })

  it('rejects unknown payloads and future versions', () => {
    expect(() => parseWorkspacePayload({ hello: 'world' })).toThrow()
    expect(() =>
      parseWorkspacePayload({
        format: WORKSPACE_FORMAT,
        formatVersion: WORKSPACE_FORMAT_VERSION + 1,
        books,
      }),
    ).toThrow(/高于当前支持/)
  })

  it('rejects malformed JSON', () => {
    expect(() => parseWorkspaceJson('{oops')).toThrow(/JSON 解析失败/)
  })
})