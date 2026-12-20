import { describe, expect, it } from 'vitest'
import type {
  BackupInfo,
  DrillComparison,
  DrillReport,
  ProjectDiagnostics,
} from '../data/gateway'
import {
  buildDrillReport,
  drillReportFileName,
  serializeDrillReport,
} from './drillReport'

const backup: BackupInfo = {
  fileName: 'backup-123-manual.plotloom',
  path: 'D:/project.plotloom.backups/backup-123-manual.plotloom',
  createdAt: 1_700_000_000_000,
  sizeBytes: 1234,
  kind: 'manual',
  schemaVersion: 3,
  valid: true,
}

const comparison: DrillComparison = {
  documents: {
    backup: 153,
    current: 160,
    delta: 7,
    unchanged: 150,
    changed: 2,
    onlyBackup: 1,
    onlyCurrent: 8,
    backupChars: 12_000,
    currentChars: 13_500,
    charDelta: 1_500,
    backupWords: 6_000,
    currentWords: 6_750,
    wordDelta: 750,
    samples: [
      {
        documentId: 'doc-changed',
        kind: 'chapter_text',
        ownerId: 'chapter-1',
        title: '第一章',
        change: 'changed',
        backupChars: 100,
        currentChars: 180,
        backupRevision: 2,
        currentRevision: 3,
      },
      {
        documentId: 'doc-only-backup',
        kind: 'scene_draft',
        ownerId: 'scene-1',
        title: '码头问话',
        change: 'onlyBackup',
        backupChars: 90,
        currentChars: 0,
        backupRevision: 1,
        currentRevision: 0,
      },
    ],
    samplesTruncated: true,
  },
  history: {
    entries: { backup: 10, current: 14, delta: 4 },
    bytes: { backup: 2_048, current: 3_072, delta: 1_024 },
  },
  trash: { backup: 1, current: 3, delta: 2 },
}

const report: DrillReport = {
  ok: true,
  durationMs: 26,
  schemaVersion: 3,
  quickCheck: 'ok',
  bookCount: 2,
  volumeCount: 4,
  sceneCount: 70,
  chapterCount: 6,
  documentCount: 153,
  documentChars: 12_000,
  wordCount: 6_000,
  historyEntries: 10,
  historyBytes: 2_048,
  trashEntries: 1,
  comparison,
  error: null,
}

const current: ProjectDiagnostics = {
  path: 'D:/project.plotloom',
  appVersion: '0.2.0',
  formatVersion: 1,
  schemaVersion: 3,
  journalMode: 'wal',
  pageSize: 4096,
  pageCount: 150,
  fileBytes: 700_000,
  walBytes: 4096,
  shmBytes: 32768,
  fileMissing: false,
  readOnly: false,
  quickCheck: 'ok',
  bookCount: 3,
  volumeCount: 4,
  sceneCount: 80,
  chapterCount: 5,
  documentCount: 160,
  historyEntries: 10,
  historyBytes: 2048,
  trashEntries: 2,
  backupCount: 3,
  lastBackup: backup,
  warnings: [],
}

describe('恢复演练报告', () => {
  it('包含备份信息、演练结果与当前项目对比', () => {
    const built = buildDrillReport(backup, report, current)
    expect(built.generatedAt).toMatch(/T/)
    expect(built.backup.fileName).toBe(backup.fileName)
    expect(built.report).toEqual(report)
    expect(built.currentProject).toMatchObject({
      path: current.path,
      sceneCount: 80,
      trashEntries: 2,
    })
    expect(built.comparison).toMatchObject({
      schemaMatches: true,
      backupBytes: 1234,
      currentFileBytes: 700_000,
      books: { backup: 2, current: 3, delta: 1 },
      volumes: { backup: 4, current: 4, delta: 0 },
      scenes: { backup: 70, current: 80, delta: 10 },
      chapters: { backup: 6, current: 5, delta: -1 },
      documents: { backup: 153, current: 160, delta: 7 },
      content: {
        changed: 2,
        onlyBackup: 1,
        onlyCurrent: 8,
        charDelta: 1_500,
        wordDelta: 750,
      },
      history: {
        entries: { backup: 10, current: 14, delta: 4 },
        bytes: { backup: 2_048, current: 3_072, delta: 1_024 },
      },
      trash: { backup: 1, current: 3, delta: 2 },
    })
    expect(built.comparison?.content?.samples[0]).toMatchObject({
      documentId: 'doc-changed',
      change: 'changed',
    })
  })

  it('当前项目不可诊断时对比字段为空', () => {
    const built = buildDrillReport(backup, report, null)
    expect(built.currentProject).toBeNull()
    expect(built.comparison).toBeNull()
  })

  it('序列化为可读 JSON，文件名可安全导出', () => {
    const text = serializeDrillReport(backup, report, current)
    const parsed = JSON.parse(text)
    expect(parsed.report.ok).toBe(true)
    expect(parsed.report.sceneCount).toBe(70)
    expect(parsed.currentProject.sceneCount).toBe(80)
    expect(parsed.comparison.scenes.delta).toBe(10)
    expect(parsed.comparison.history.entries.delta).toBe(4)
    expect(parsed.comparison.trash.delta).toBe(2)
    expect(parsed.comparison.content.samplesTruncated).toBe(true)
    expect(parsed.report.historyEntries).toBe(10)
    expect(parsed.report.trashEntries).toBe(1)
    expect(drillReportFileName(backup)).toBe(
      'backup-123-manual.plotloom.drill.json',
    )
  })
})