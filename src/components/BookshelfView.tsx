import { useStore } from '../store/useStore'
import { promptDialog } from '../lib/dialog'
import type { BookData } from '../types'
import {
  bookTotalWords,
  protagonistOf,
  sceneCount,
  sublineCount,
  writtenSceneCount,
} from '../lib/selectors'
import { formatWords, pct } from '../lib/words'
import { ProgressBar } from './ui'

function BookCard({ book }: { book: BookData }) {
  const setActiveBook = useStore((s) => s.setActiveBook)
  const setView = useStore((s) => s.setView)
  const renameBook = useStore((s) => s.renameBook)
  const activeBookId = useStore((s) => s.activeBookId)
  const scenes = sceneCount(book)
  const written = writtenSceneCount(book)
  const progress = pct(written, scenes)
  const active = activeBookId === book.id
  const protagonist = protagonistOf(book)
  const mainColor = '#2f5d62'

  const openBook = () => {
    setActiveBook(book.id)
    setView('workbench')
  }

  const rename = async () => {
    const title = await promptDialog({
      title: '重命名书',
      message: '输入新的书名。',
      defaultValue: book.title,
      confirmText: '重命名',
    })
    if (title?.trim()) renameBook(book.id, title.trim())
  }

  return (
    <div
      className={`book-card panel ${active ? 'book-card-active' : ''}`}
      role="button"
      tabIndex={0}
      aria-label={`打开《${book.title}》`}
      data-book-id={book.id}
      onClick={openBook}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          openBook()
        }
      }}
    >
      <div className="book-spine" style={{ background: mainColor }} />
      <div className="book-card-body">
        <div className="book-card-top">
          <div>
            <div className="book-title">{book.title}</div>
            <div className="book-subtitle">{book.subtitle}</div>
            <div className="book-protagonist">
              主角 · {protagonist?.name ?? '未设'}
            </div>
          </div>
          <div className="book-card-actions">
            {book.genre && <span className="book-genre">{book.genre}</span>}
            <button
              type="button"
              className="book-rename-btn"
              data-action="rename-book"
              title="重命名书"
              aria-label={`重命名《${book.title}》`}
              onClick={(event) => {
                event.stopPropagation()
                void rename()
              }}
              onKeyDown={(event) => event.stopPropagation()}
            >
              重命名
            </button>
          </div>
        </div>

        <div className="book-stats">
          <div>
            <span className="stat-value">{book.volumes.length}</span>
            <span className="stat-label">卷</span>
          </div>
          <div>
            <span className="stat-value">{scenes}</span>
            <span className="stat-label">场景</span>
          </div>
          <div>
            <span className="stat-value">{sublineCount(book)}</span>
            <span className="stat-label">支线</span>
          </div>
          <div>
            <span className="stat-value">{formatWords(bookTotalWords(book))}</span>
            <span className="stat-label">正文</span>
          </div>
        </div>

        <div className="book-progress">
          <div className="book-progress-line">
            <span>写作完成度</span>
            <span>{progress}%</span>
          </div>
          <ProgressBar value={progress} color={mainColor} />
        </div>
      </div>
    </div>
  )
}

export function BookshelfView() {
  const books = useStore((s) => s.books)
  const createBook = useStore((s) => s.createBook)

  return (
    <div className="view">
      <div className="page-head">
        <div>
          <h1>书架</h1>
        </div>
        <button
          type="button"
          className="btn primary"
          onClick={async () => {
            const title = await promptDialog({
              title: '新建书',
              message: '给这本书一个名字。',
              defaultValue: '未命名书',
              confirmText: '创建',
            })
            if (title?.trim()) createBook(title.trim())
          }}
        >
          新建书
        </button>
      </div>

      <div className="shelf-grid">
        {books.map((book) => (
          <BookCard key={book.id} book={book} />
        ))}
      </div>
    </div>
  )
}