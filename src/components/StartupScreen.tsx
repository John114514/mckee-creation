export function StartupScreen({ fileName }: { fileName: string | null }) {
  return (
    <div
      className="app-boot"
      data-startup="opening"
      role="status"
      aria-live="polite"
    >
      <div className="app-boot-brand">麦基创作</div>
      <div className="app-boot-title">正在打开项目</div>
      {fileName && <div className="app-boot-file">{fileName}</div>}
      <div className="app-boot-bar" aria-hidden="true" />
    </div>
  )
}