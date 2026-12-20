import { useStore, useActiveBook, type ViewKey } from '../store/useStore'
import { isTauriRuntime } from '../data/gateway'
import { openAiSettings } from '../lib/aiSettings'
import { SaveControl } from './SaveControl'

const VIEWS: { key: ViewKey; label: string }[] = [
  { key: 'shelf', label: '书架' },
  { key: 'timeline', label: '剧情线' },
  { key: 'workbench', label: '工作台' },
  { key: 'settings', label: '设定' },
]

export function Header() {
  const view = useStore((s) => s.view)
  const setView = useStore((s) => s.setView)
  const books = useStore((s) => s.books)
  const activeBookId = useStore((s) => s.activeBookId)
  const setActiveBook = useStore((s) => s.setActiveBook)
  const resetDemo = useStore((s) => s.resetDemo)
  const source = useStore((s) => s.source)
  const book = useActiveBook()

  return (
    <header className="topbar">
      <div className="brand">
        <div className="brand-mark">麦</div>
        <div className="brand-text">
          <div className="brand-name">麦基创作</div>
          <div className="brand-sub">McKEE</div>
        </div>
      </div>

      <nav className="nav">
        {VIEWS.map((item) => (
          <button
            key={item.key}
            type="button"
            className={view === item.key ? 'active' : ''}
            onClick={() => setView(item.key)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      <div className="topbar-right">
        {book && <span className="topbar-book">{book.title}</span>}
        <select
          className="book-select"
          value={activeBookId}
          onChange={(event) => setActiveBook(event.target.value)}
          title="切换书籍"
        >
          {books.map((item) => (
            <option key={item.id} value={item.id}>
              {item.title}
            </option>
          ))}
        </select>
        {isTauriRuntime() && (
          <button
            type="button"
            className="btn small ghost"
            data-ai-settings-action="open"
            onClick={openAiSettings}
          >
            AI 设置
          </button>
        )}
        <SaveControl />
        {source === 'local' && (
          <button type="button" className="btn small ghost" onClick={resetDemo}>
            重置示例
          </button>
        )}
      </div>
    </header>
  )
}