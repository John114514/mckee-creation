-- M4: SQLite FTS5 全文搜索。
-- 外部内容表：正文只存一份，触发器保持索引同步。

CREATE VIRTUAL TABLE documents_fts USING fts5(
  content,
  content = 'documents',
  content_rowid = 'rowid',
  tokenize = 'trigram'
);

INSERT INTO documents_fts (rowid, content)
SELECT rowid, content FROM documents;

CREATE TRIGGER documents_fts_ai AFTER INSERT ON documents BEGIN
  INSERT INTO documents_fts (rowid, content)
  VALUES (new.rowid, new.content);
END;

CREATE TRIGGER documents_fts_ad AFTER DELETE ON documents BEGIN
  INSERT INTO documents_fts (documents_fts, rowid, content)
  VALUES ('delete', old.rowid, old.content);
END;

CREATE TRIGGER documents_fts_au AFTER UPDATE OF content ON documents BEGIN
  INSERT INTO documents_fts (documents_fts, rowid, content)
  VALUES ('delete', old.rowid, old.content);
  INSERT INTO documents_fts (rowid, content)
  VALUES (new.rowid, new.content);
END;