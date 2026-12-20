import type { BackupKind } from '../data/gateway'

export const BACKUP_KIND_LABELS: Record<BackupKind, string> = {
  daily: '每日自动',
  weekly: '每周自动',
  manual: '手动',
  'pre-restore': '恢复前',
  'pre-import': '导入前',
  'pre-migrate': '迁移前',
}

export function backupKindLabel(kind: BackupKind): string {
  return BACKUP_KIND_LABELS[kind] ?? kind
}

export function formatBackupSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function formatBackupTime(createdAt: number): string {
  return new Date(createdAt).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}