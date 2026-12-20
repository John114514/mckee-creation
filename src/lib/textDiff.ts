export interface Grapheme {
  text: string
  /** UTF-16 code unit offset */
  start: number
  /** UTF-16 code unit offset */
  end: number
}

export interface DiffSpan {
  kind: 'equal' | 'del' | 'ins'
  text: string
}

export interface AiIssueInput {
  original: string
  replacement: string
  category?: string
  reason?: string
  startUtf16?: number
  occurrence?: number
}

export interface ReviewIssue {
  id: string
  original: string
  replacement: string
  category: string
  reason: string
  start: number
  end: number
}

export interface DiffHunk {
  id: string
  /** UTF-16 offset in the original text */
  start: number
  end: number
  original: string
  replacement: string
  issues: ReviewIssue[]
}

export interface HunkRange {
  hunkId: string
  start: number
  end: number
}

export interface HunkBuildResult {
  hunks: DiffHunk[]
  dropped: number
}

export interface AppliedHunks {
  text: string
  ranges: HunkRange[]
}

interface SegmenterLike {
  segment(text: string): Iterable<{ segment: string; index: number }>
}

const SegmenterCtor = (
  Intl as unknown as {
    Segmenter?: new (
      locale?: string,
      options?: { granularity: 'grapheme' },
    ) => SegmenterLike
  }
).Segmenter

const graphemeSegmenter = SegmenterCtor
  ? new SegmenterCtor(undefined, { granularity: 'grapheme' })
  : null

/** 按 grapheme cluster 切分，返回 UTF-16 偏移。 */
export function splitGraphemes(text: string): Grapheme[] {
  if (!text) return []
  if (graphemeSegmenter) {
    const result: Grapheme[] = []
    for (const part of graphemeSegmenter.segment(text)) {
      result.push({
        text: part.segment,
        start: part.index,
        end: part.index + part.segment.length,
      })
    }
    return result
  }
  const result: Grapheme[] = []
  let offset = 0
  for (const char of Array.from(text)) {
    result.push({
      text: char,
      start: offset,
      end: offset + char.length,
    })
    offset += char.length
  }
  return result
}

function mergeSpans(spans: DiffSpan[]): DiffSpan[] {
  const merged: DiffSpan[] = []
  for (const span of spans) {
    if (!span.text) continue
    const previous = merged[merged.length - 1]
    if (previous && previous.kind === span.kind) {
      previous.text += span.text
    } else {
      merged.push({ ...span })
    }
  }
  return merged
}

/**
 * 对单条短修改做 grapheme 级 LCS 差分。
 * 输入长度已被后端限制；异常大的输入退化为整段删除/插入。
 */
export function diffGraphemeSpans(
  original: string,
  revised: string,
): { left: DiffSpan[]; right: DiffSpan[] } {
  const a = splitGraphemes(original)
  const b = splitGraphemes(revised)
  if (a.length === 0) {
    return {
      left: [],
      right: [{ kind: 'ins', text: revised }],
    }
  }
  if (b.length === 0) {
    return {
      left: [{ kind: 'del', text: original }],
      right: [],
    }
  }
  if (a.length * b.length > 200_000) {
    return {
      left: [{ kind: 'del', text: original }],
      right: [{ kind: 'ins', text: revised }],
    }
  }

  const rows = a.length + 1
  const cols = b.length + 1
  const table = new Uint32Array(rows * cols)
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      table[i * cols + j] =
        a[i - 1].text === b[j - 1].text
          ? table[(i - 1) * cols + (j - 1)] + 1
          : Math.max(
              table[(i - 1) * cols + j],
              table[i * cols + (j - 1)],
            )
    }
  }

  const ops: DiffSpan[] = []
  let i = a.length
  let j = b.length
  while (i > 0 && j > 0) {
    if (a[i - 1].text === b[j - 1].text) {
      ops.push({ kind: 'equal', text: a[i - 1].text })
      i -= 1
      j -= 1
    } else if (
      table[(i - 1) * cols + j] >= table[i * cols + (j - 1)]
    ) {
      ops.push({ kind: 'del', text: a[i - 1].text })
      i -= 1
    } else {
      ops.push({ kind: 'ins', text: b[j - 1].text })
      j -= 1
    }
  }
  while (i > 0) {
    ops.push({ kind: 'del', text: a[i - 1].text })
    i -= 1
  }
  while (j > 0) {
    ops.push({ kind: 'ins', text: b[j - 1].text })
    j -= 1
  }
  ops.reverse()

  const left = mergeSpans(
    ops
      .filter((op) => op.kind !== 'ins')
      .map((op) => ({ kind: op.kind, text: op.text })),
  )
  const right = mergeSpans(
    ops
      .filter((op) => op.kind !== 'del')
      .map((op) => ({ kind: op.kind === 'del' ? 'ins' : op.kind, text: op.text })),
  )
  return { left, right }
}

function occurrencePositions(text: string, needle: string): number[] {
  if (!needle) return []
  const positions: number[] = []
  let from = 0
  while (from <= text.length) {
    const index = text.indexOf(needle, from)
    if (index < 0) break
    positions.push(index)
    from = index + Math.max(1, needle.length)
  }
  return positions
}

function gapGraphemes(text: string, start: number, end: number): number {
  if (end <= start) return 0
  return splitGraphemes(text.slice(start, end)).length
}

function buildHunk(group: ReviewIssue[], text: string): DiffHunk {
  const start = group[0].start
  const end = group[group.length - 1].end
  let cursor = start
  let replacement = ''
  for (const issue of group) {
    replacement += text.slice(cursor, issue.start)
    replacement += issue.replacement
    cursor = issue.end
  }
  replacement += text.slice(cursor, end)
  return {
    id: `h${start}-${end}`,
    start,
    end,
    original: text.slice(start, end),
    replacement,
    issues: group,
  }
}

/**
 * 依据后端返回的 UTF-16 位置构建逐处 hunk。
 * 已带 startUtf16 但原文不一致时视为 stale，不做模糊搜索，避免改错位置。
 */
export function buildHunks(
  text: string,
  issues: AiIssueInput[],
  mergeGapGraphemes = 0,
): HunkBuildResult {
  let dropped = 0
  const valid: ReviewIssue[] = []
  const seen = new Set<string>()

  for (const raw of issues) {
    if (!raw.original || !raw.replacement) {
      dropped += 1
      continue
    }
    let start: number | null = null
    if (typeof raw.startUtf16 === 'number') {
      if (
        raw.startUtf16 >= 0 &&
        raw.startUtf16 + raw.original.length <= text.length &&
        text.slice(
          raw.startUtf16,
          raw.startUtf16 + raw.original.length,
        ) === raw.original
      ) {
        start = raw.startUtf16
      } else {
        dropped += 1
        continue
      }
    } else {
      const positions = occurrencePositions(text, raw.original)
      if (raw.occurrence && raw.occurrence > 0) {
        start = positions[raw.occurrence - 1] ?? null
      } else if (positions.length === 1) {
        start = positions[0]
      }
      if (start === null) {
        dropped += 1
        continue
      }
    }
    const end = start + raw.original.length
    const key = `${start}:${end}:${raw.replacement}`
    if (seen.has(key)) continue
    seen.add(key)
    valid.push({
      id: `${start}:${end}:${raw.replacement}`,
      original: raw.original,
      replacement: raw.replacement,
      category: raw.category?.trim() || '其他',
      reason: raw.reason?.trim() || '',
      start,
      end,
    })
  }

  valid.sort((left, right) => left.start - right.start || left.end - right.end)
  const groups: ReviewIssue[][] = []
  for (const issue of valid) {
    const group = groups[groups.length - 1]
    if (!group) {
      groups.push([issue])
      continue
    }
    const previous = group[group.length - 1]
    if (issue.start < previous.end) {
      dropped += 1
      continue
    }
    const gap = gapGraphemes(text, previous.end, issue.start)
    if (gap <= mergeGapGraphemes) {
      group.push(issue)
    } else {
      groups.push([issue])
    }
  }

  return {
    hunks: groups
      .map((group) => buildHunk(group, text))
      .filter((hunk) => hunk.original !== hunk.replacement),
    dropped,
  }
}

/** 从不可变原文 + 已接受 hunk 重建文本；返回 hunk 在新文本中的区间。 */
export function applyHunks(
  original: string,
  hunks: DiffHunk[],
  acceptedIds: ReadonlySet<string>,
): AppliedHunks {
  const accepted = hunks
    .filter((hunk) => acceptedIds.has(hunk.id))
    .sort((left, right) => left.start - right.start)
  let sourceCursor = 0
  let text = ''
  const ranges: HunkRange[] = []
  for (const hunk of accepted) {
    if (hunk.start < sourceCursor) continue
    text += original.slice(sourceCursor, hunk.start)
    const start = text.length
    text += hunk.replacement
    ranges.push({ hunkId: hunk.id, start, end: text.length })
    sourceCursor = hunk.end
  }
  text += original.slice(sourceCursor)
  return { text, ranges }
}

/** 采用前校验当前正文是否仍与本次审阅快照一致。 */
export function isReviewStale(
  original: string,
  hunks: DiffHunk[],
  acceptedIds: ReadonlySet<string>,
  currentText: string,
): boolean {
  return applyHunks(original, hunks, acceptedIds).text !== currentText
}

export function pendingHunks(
  hunks: DiffHunk[],
  acceptedIds: ReadonlySet<string>,
): DiffHunk[] {
  return hunks.filter((hunk) => !acceptedIds.has(hunk.id))
}

/** 采用当前 hunk 后应前进到的位置；不会回退到前面已跳过的 hunk。 */
export function nextPendingHunkId(
  hunks: DiffHunk[],
  acceptedIds: ReadonlySet<string>,
  currentId: string,
): string | null {
  const currentIndex = hunks.findIndex((hunk) => hunk.id === currentId)
  if (currentIndex < 0) {
    return hunks.find((hunk) => !acceptedIds.has(hunk.id))?.id ?? null
  }
  for (let index = currentIndex + 1; index < hunks.length; index += 1) {
    const hunk = hunks[index]
    if (!acceptedIds.has(hunk.id)) return hunk.id
  }
  return null
}