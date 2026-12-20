-- M5 回收站：删除的卷/场段/场景/章以 JSON 快照保留，
-- 恢复时由前端合并回结构，再经 sync_structure 重建规范行与文档。
CREATE TABLE deleted_entities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id TEXT NOT NULL,
  volume_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('volume', 'segment', 'scene', 'chapter')),
  title TEXT NOT NULL,
  payload TEXT NOT NULL,
  deleted_at INTEGER NOT NULL
);

CREATE INDEX deleted_entities_book_idx
  ON deleted_entities (book_id, deleted_at);