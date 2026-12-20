use crate::db::AppError;
use rusqlite::{Connection, params};
use serde::Serialize;

/// SQLite FTS5 全局搜索。
///
/// 3 字及以上使用 trigram 索引；1–2 字中文无法命中 trigram，退回 LIKE。
/// 返回纯文本摘要，由前端负责高亮，避免把数据库内容当 HTML 注入。

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub document_id: String,
    pub kind: String,
    pub owner_id: String,
    pub book_id: String,
    pub book_title: String,
    pub owner_title: String,
    pub snippet: String,
    pub word_count: i64,
    /// 命中在完整文档中的起始字符位置；找不到时为 null。
    pub match_start: Option<i64>,
}

pub fn search_documents(
    conn: &Connection,
    query: &str,
    limit: i64,
) -> Result<Vec<SearchHit>, AppError> {
    let query = query.trim();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let limit = limit.clamp(1, 100);

    if query.chars().count() >= 3 {
        match search_fts(conn, query, limit) {
            Ok(hits) => return Ok(hits),
            Err(error) => log::warn!("FTS 查询失败，回退 LIKE: {error}"),
        }
    }
    search_like(conn, query, limit)
}

fn search_fts(conn: &Connection, query: &str, limit: i64) -> Result<Vec<SearchHit>, AppError> {
    let match_query = format!("\"{}\"", query.replace('"', "\"\""));
    let mut statement = conn.prepare(
        "SELECT d.id, d.kind, d.owner_id, d.book_id, b.title,
                COALESCE(
                  CASE d.kind
                    WHEN 'volume_outline' THEN
                      (SELECT title FROM volumes WHERE id = d.owner_id)
                    WHEN 'chapter_text' THEN
                      (SELECT title FROM chapters WHERE id = d.owner_id)
                    WHEN 'scene_draft' THEN
                      (SELECT title FROM scenes WHERE id = d.owner_id)
                    WHEN 'scene_outline_version' THEN
                      (SELECT title FROM scenes WHERE id = d.owner_id)
                    ELSE NULL
                  END,
                  b.title
                ),
                d.content, d.word_count
         FROM documents_fts
         JOIN documents d ON d.rowid = documents_fts.rowid
         JOIN books b ON b.id = d.book_id
         WHERE documents_fts MATCH ?1 AND b.deleted_at IS NULL
         ORDER BY bm25(documents_fts), d.updated_at DESC
         LIMIT ?2",
    )?;
    let rows = statement.query_map(params![match_query, limit], row_to_hit)?;
    let mut hits = Vec::new();
    for row in rows {
        let (document_id, kind, owner_id, book_id, book_title, owner_title, content, word_count) =
            row?;
        hits.push(SearchHit {
            document_id,
            kind,
            owner_id,
            book_id,
            book_title,
            owner_title,
            snippet: excerpt(&content, query),
            word_count,
            match_start: match_start(&content, query),
        });
    }
    Ok(hits)
}

fn search_like(conn: &Connection, query: &str, limit: i64) -> Result<Vec<SearchHit>, AppError> {
    let escaped = query
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    let pattern = format!("%{escaped}%");
    let mut statement = conn.prepare(
        "SELECT d.id, d.kind, d.owner_id, d.book_id, b.title,
                COALESCE(
                  CASE d.kind
                    WHEN 'volume_outline' THEN
                      (SELECT title FROM volumes WHERE id = d.owner_id)
                    WHEN 'chapter_text' THEN
                      (SELECT title FROM chapters WHERE id = d.owner_id)
                    WHEN 'scene_draft' THEN
                      (SELECT title FROM scenes WHERE id = d.owner_id)
                    WHEN 'scene_outline_version' THEN
                      (SELECT title FROM scenes WHERE id = d.owner_id)
                    ELSE NULL
                  END,
                  b.title
                ),
                d.content, d.word_count
         FROM documents d
         JOIN books b ON b.id = d.book_id
         WHERE d.content LIKE ?1 ESCAPE '\\' AND b.deleted_at IS NULL
         ORDER BY d.updated_at DESC
         LIMIT ?2",
    )?;
    let rows = statement.query_map(params![pattern, limit], row_to_hit)?;
    let mut hits = Vec::new();
    for row in rows {
        let (document_id, kind, owner_id, book_id, book_title, owner_title, content, word_count) =
            row?;
        hits.push(SearchHit {
            document_id,
            kind,
            owner_id,
            book_id,
            book_title,
            owner_title,
            snippet: excerpt(&content, query),
            word_count,
            match_start: match_start(&content, query),
        });
    }
    Ok(hits)
}

fn match_start(content: &str, query: &str) -> Option<i64> {
    if let Some(byte_index) = content.find(query) {
        return Some(content[..byte_index].chars().count() as i64);
    }
    let lower_content = content.to_lowercase();
    let lower_query = query.to_lowercase();
    lower_content
        .find(&lower_query)
        .map(|byte_index| lower_content[..byte_index].chars().count() as i64)
}

#[allow(clippy::type_complexity)]
fn row_to_hit(
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<(String, String, String, String, String, String, String, i64)> {
    Ok((
        row.get(0)?,
        row.get(1)?,
        row.get(2)?,
        row.get(3)?,
        row.get(4)?,
        row.get(5)?,
        row.get(6)?,
        row.get(7)?,
    ))
}

fn excerpt(content: &str, query: &str) -> String {
    let compact = content.split_whitespace().collect::<Vec<_>>().join(" ");
    let chars = compact.chars().collect::<Vec<_>>();
    if chars.is_empty() {
        return String::new();
    }

    let lower = compact.to_lowercase();
    let lower_query = query.to_lowercase();
    let match_char = if let Some(byte_index) = lower.find(&lower_query) {
        lower[..byte_index].chars().count()
    } else if let Some(byte_index) = compact.find(query) {
        compact[..byte_index].chars().count()
    } else {
        0
    };
    let query_chars = query.chars().count();

    let start = match_char.saturating_sub(50);
    let end = (match_char + query_chars + 100).min(chars.len());
    let mut text = chars[start..end].iter().collect::<String>();
    if start > 0 {
        text = format!("…{text}");
    }
    if end < chars.len() {
        text.push('…');
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::open_library;
    use crate::documents::{DocumentWrite, save_documents};
    use crate::import::import_workspace;
    use std::path::Path;

    const FIXTURE: &str = include_str!("../tests/fixtures/workspace.json");

    fn imported(dir: &Path) -> Connection {
        let json_path = dir.join("workspace.json");
        std::fs::write(&json_path, FIXTURE).unwrap();
        let library_path = dir.join("search.plotloom");
        let mut library = open_library(&library_path).unwrap();
        import_workspace(&mut library.conn, &json_path).unwrap();
        library.conn
    }

    #[test]
    fn trigram_search_finds_chinese_phrases() {
        let dir = tempfile::tempdir().unwrap();
        let conn = imported(dir.path());
        let hits = search_documents(&conn, "潮汐旅馆", 20).unwrap();
        assert!(!hits.is_empty());
        assert!(hits.iter().any(|hit| hit.snippet.contains("潮汐旅馆")));
        assert!(hits.iter().all(|hit| !hit.book_title.is_empty()));
        assert!(hits.iter().all(|hit| hit.match_start.is_some()));

        let fts_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM documents_fts", [], |row| row.get(0))
            .unwrap();
        assert_eq!(fts_count, 153);
    }

    #[test]
    fn short_queries_fall_back_to_like() {
        let dir = tempfile::tempdir().unwrap();
        let conn = imported(dir.path());
        let one = search_documents(&conn, "潮", 10).unwrap();
        assert!(!one.is_empty());
        assert!(one.iter().any(|hit| hit.snippet.contains('潮')));

        let two = search_documents(&conn, "沈砚", 10).unwrap();
        assert!(!two.is_empty());
        assert!(two.iter().any(|hit| hit.snippet.contains("沈砚")));
    }

    #[test]
    fn search_index_updates_when_documents_change() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let document = crate::documents::load_document_index(&conn)
            .unwrap()
            .into_iter()
            .find(|item| item.kind == "chapter_text")
            .unwrap();

        save_documents(
            &mut conn,
            &[DocumentWrite {
                document_id: document.id.clone(),
                base_revision: document.revision,
                content: "蓝鲸协议第一次出现".into(),
                content_revision: None,
            }],
        )
        .unwrap();
        let found = search_documents(&conn, "蓝鲸协议", 10).unwrap();
        assert!(found.iter().any(|hit| hit.document_id == document.id));

        save_documents(
            &mut conn,
            &[DocumentWrite {
                document_id: document.id.clone(),
                base_revision: document.revision + 1,
                content: "全文已经改写".into(),
                content_revision: None,
            }],
        )
        .unwrap();
        let removed = search_documents(&conn, "蓝鲸协议", 10).unwrap();
        assert!(!removed.iter().any(|hit| hit.document_id == document.id));
    }

    #[test]
    fn quoted_and_wildcard_text_is_safe() {
        let dir = tempfile::tempdir().unwrap();
        let conn = imported(dir.path());
        for query in ["\"测试", "%", "_", "100%"] {
            assert!(search_documents(&conn, query, 10).is_ok(), "{query}");
        }
        assert!(search_documents(&conn, "   ", 10).unwrap().is_empty());
    }
}
