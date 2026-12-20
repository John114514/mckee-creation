use crate::db::AppError;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::Value;
use std::time::{SystemTime, UNIX_EPOCH};

// 回收站：卷 / 场段 / 场景 / 章删除时由前端提交 JSON 快照。
// 这里只负责保存与取出，恢复由前端合并回 `BookData`，再走结构同步，
// 因此无需在 Rust 侧复制整套级联与文档创建逻辑。

pub const TRASH_KEEP_PER_BOOK: i64 = 100;

const KINDS: [&str; 4] = ["volume", "segment", "scene", "chapter"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeletedEntityMeta {
    pub id: i64,
    pub book_id: String,
    pub volume_id: Option<String>,
    pub kind: String,
    pub title: String,
    /// Unix 秒
    pub deleted_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeletedEntityPayload {
    pub meta: DeletedEntityMeta,
    pub payload: String,
}

fn validate_kind(kind: &str) -> Result<(), AppError> {
    if KINDS.contains(&kind) {
        Ok(())
    } else {
        Err(AppError::Other(format!("不支持的回收站类型: {kind}")))
    }
}

fn parse_meta(row: &rusqlite::Row<'_>) -> rusqlite::Result<DeletedEntityMeta> {
    Ok(DeletedEntityMeta {
        id: row.get(0)?,
        book_id: row.get(1)?,
        volume_id: row.get(2)?,
        kind: row.get(3)?,
        title: row.get(4)?,
        deleted_at: row.get(5)?,
    })
}

pub fn archive_deleted_entity(
    conn: &mut Connection,
    book_id: &str,
    volume_id: Option<&str>,
    kind: &str,
    title: &str,
    payload: &str,
) -> Result<DeletedEntityMeta, AppError> {
    validate_kind(kind)?;
    serde_json::from_str::<Value>(payload)
        .map_err(|error| AppError::Json(format!("回收站快照不是有效 JSON: {error}")))?;

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0);
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO deleted_entities
           (book_id, volume_id, kind, title, payload, deleted_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![book_id, volume_id, kind, title, payload, now],
    )?;
    let id = tx.last_insert_rowid();

    // 每本书只保留最近 100 条，避免回收站无限增长。
    tx.execute(
        "DELETE FROM deleted_entities
         WHERE book_id = ?1
           AND id NOT IN (
             SELECT id FROM deleted_entities
             WHERE book_id = ?1
             ORDER BY id DESC
             LIMIT ?2
           )",
        params![book_id, TRASH_KEEP_PER_BOOK],
    )?;
    tx.commit()?;

    Ok(DeletedEntityMeta {
        id,
        book_id: book_id.to_string(),
        volume_id: volume_id.map(str::to_string),
        kind: kind.to_string(),
        title: title.to_string(),
        deleted_at: now,
    })
}

pub fn list_deleted_entities(
    conn: &Connection,
    limit: i64,
) -> Result<Vec<DeletedEntityMeta>, AppError> {
    let limit = limit.clamp(1, 500);
    let mut statement = conn.prepare(
        "SELECT id, book_id, volume_id, kind, title, deleted_at
         FROM deleted_entities
         ORDER BY id DESC
         LIMIT ?1",
    )?;
    let entries = statement
        .query_map([limit], parse_meta)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(entries)
}

pub fn load_deleted_entity(conn: &Connection, id: i64) -> Result<DeletedEntityPayload, AppError> {
    let row: Option<(DeletedEntityMeta, String)> = conn
        .query_row(
            "SELECT id, book_id, volume_id, kind, title, deleted_at, payload
             FROM deleted_entities
             WHERE id = ?1",
            [id],
            |row| Ok((parse_meta(row)?, row.get(6)?)),
        )
        .optional()?;
    let Some((meta, payload)) = row else {
        return Err(AppError::Other(format!("回收站条目 {id} 不存在")));
    };
    Ok(DeletedEntityPayload { meta, payload })
}

pub fn delete_deleted_entity(conn: &Connection, id: i64) -> Result<(), AppError> {
    let deleted = conn.execute("DELETE FROM deleted_entities WHERE id = ?1", [id])?;
    if deleted == 0 {
        return Err(AppError::Other(format!("回收站条目 {id} 不存在")));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::open_library;
    use std::path::Path;

    fn library(dir: &Path) -> Connection {
        let path = dir.join("trash.plotloom");
        open_library(&path).unwrap().conn
    }

    #[test]
    fn archives_lists_loads_and_deletes_entities() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = library(dir.path());
        let archived = archive_deleted_entity(
            &mut conn,
            "book-1",
            Some("v1"),
            "scene",
            "被删除的场景",
            r#"{"scene":{"id":"s1"}}"#,
        )
        .unwrap();
        assert_eq!(archived.kind, "scene");

        let list = list_deleted_entities(&conn, 10).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].title, "被删除的场景");
        assert_eq!(list[0].volume_id.as_deref(), Some("v1"));

        let loaded = load_deleted_entity(&conn, archived.id).unwrap();
        assert_eq!(loaded.meta.id, archived.id);
        assert!(loaded.payload.contains("\"s1\""));

        delete_deleted_entity(&conn, archived.id).unwrap();
        assert!(list_deleted_entities(&conn, 10).unwrap().is_empty());
        assert!(delete_deleted_entity(&conn, archived.id).is_err());
    }

    #[test]
    fn rejects_unknown_kind_and_invalid_payload() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = library(dir.path());
        assert!(archive_deleted_entity(&mut conn, "book-1", None, "act", "幕", "{}").is_err());
        assert!(
            archive_deleted_entity(&mut conn, "book-1", None, "scene", "场景", "not-json").is_err()
        );
    }

    #[test]
    fn keeps_only_the_latest_hundred_entries_per_book() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = library(dir.path());
        for index in 0..TRASH_KEEP_PER_BOOK + 5 {
            archive_deleted_entity(
                &mut conn,
                "book-1",
                None,
                "scene",
                &format!("场景 {index}"),
                "{}",
            )
            .unwrap();
        }
        archive_deleted_entity(&mut conn, "book-2", None, "chapter", "另一本书", "{}").unwrap();

        let book_one = list_deleted_entities(&conn, 500)
            .unwrap()
            .into_iter()
            .filter(|entry| entry.book_id == "book-1")
            .collect::<Vec<_>>();
        assert_eq!(book_one.len(), TRASH_KEEP_PER_BOOK as usize);
        assert_eq!(book_one[0].title, "场景 104");
        assert_eq!(
            list_deleted_entities(&conn, 500)
                .unwrap()
                .iter()
                .filter(|entry| entry.book_id == "book-2")
                .count(),
            1
        );
    }
}
