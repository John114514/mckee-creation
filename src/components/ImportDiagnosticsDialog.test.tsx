import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { WorkspaceDiagnostics } from '../data/gateway'
import { ImportDiagnosticsDialog } from './ImportDiagnosticsDialog'

const valid: WorkspaceDiagnostics = {
  ok: true,
  path: 'D:/workspace.json',
  exists: true,
  bytes: 1024,
  jsonValid: true,
  format: 'mckee-creation',
  formatVersion: 1,
  legacy: false,
  booksIsArray: true,
  bookCount: 2,
  volumeCount: 4,
  sceneCount: 70,
  chapterCount: 6,
  documentCount: 153,
  warnings: [],
  error: null,
  hint: null,
}

describe('导入诊断对话框', () => {
  it('文件可解析但写入失败时显示写入失败状态', () => {
    const html = renderToStaticMarkup(
      <ImportDiagnosticsDialog
        diagnostics={valid}
        failureMessage="磁盘已满"
        onClose={() => undefined}
      />,
    )
    expect(html).toContain('文件可解析，但导入写入失败')
    expect(html).toContain('导入失败：磁盘已满')
    expect(html).toContain('data-import-diagnostic="fail"')
    expect(html).toContain('70')
  })

  it('坏文件显示不可导入与错误提示', () => {
    const html = renderToStaticMarkup(
      <ImportDiagnosticsDialog
        diagnostics={{
          ...valid,
          ok: false,
          jsonValid: false,
          format: null,
          formatVersion: null,
          booksIsArray: false,
          bookCount: 0,
          error: 'JSON 解析失败',
          hint: '文件可能被截断',
        }}
        onClose={() => undefined}
      />,
    )
    expect(html).toContain('工作区不可导入')
    expect(html).toContain('JSON 解析失败')
    expect(html).toContain('文件可能被截断')
    expect(html).toContain('data-import-diagnostic="fail"')
  })
})