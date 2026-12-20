import { describe, expect, it } from 'vitest'
import {
  backupKindLabel,
  formatBackupSize,
  formatBackupTime,
} from './backupMeta'

describe('备份展示', () => {
  it('把备份类型转成中文标签', () => {
    expect(backupKindLabel('daily')).toBe('每日自动')
    expect(backupKindLabel('pre-restore')).toBe('恢复前')
    expect(backupKindLabel('manual')).toBe('手动')
  })

  it('格式化大小和本地时间', () => {
    expect(formatBackupSize(512)).toBe('512 B')
    expect(formatBackupSize(2048)).toBe('2.0 KB')
    expect(formatBackupSize(3 * 1024 * 1024)).toBe('3.00 MB')
    expect(formatBackupTime(0)).toMatch(/1970|1970年/)
  })
})