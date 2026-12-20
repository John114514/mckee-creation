use crate::db::AppError;
use crate::import::{content_hash, word_count};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::time::{SystemTime, UNIX_EPOCH};

/// 文档增量保存与历史快照。
///
/// M2 只写 `documents`，结构表仍由导入/后续结构命令维护。所有写入使用
/// `base_revision` 做乐观并发检查，避免两个窗口互相覆盖。

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentMeta {
    pub id: String,
    pub kind: String,
    pub owner_id: String,
    pub revision: i64,
    pub word_count: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentWrite {
    pub document_id: String,
    pub base_revision: i64,
    pub content: String,
    /// 场景大纲版本的语义 revision（每次文本修改 +1）；其他文档不传。
    #[serde(default)]
    pub content_revision: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotReport {
    pub inserted: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentHistoryEntry {
    pub id: i64,
    pub document_id: String,
    pub revision: i64,
    pub word_count: i64,
    pub cause: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentHistoryContent {
    pub entry: DocumentHistoryEntry,
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentHistoryRestore {
    pub meta: DocumentMeta,
    pub content: String,
}

pub fn load_document_index(conn: &Connection) -> Result<Vec<DocumentMeta>, AppError> {
    let mut statement = conn.prepare(
        "SELECT id, kind, owner_id, revision, word_count, updated_at
         FROM documents
         ORDER BY rowid",
    )?;
    let documents = statement
        .query_map([], |row| {
            Ok(DocumentMeta {
                id: row.get(0)?,
                kind: row.get(1)?,
                owner_id: row.get(2)?,
                revision: row.get(3)?,
                word_count: row.get(4)?,
                updated_at: row.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(documents)
}

/// 按 id 读取文档元数据，供结构同步只返回增量文档。顺序与传入 id 一致，
/// 已被同一事务删除的 id 会被跳过。
pub fn load_document_metas(
    conn: &Connection,
    ids: &[String],
) -> Result<Vec<DocumentMeta>, AppError> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut statement = conn.prepare(
        "SELECT id, kind, owner_id, revision, word_count, updated_at
         FROM documents
         WHERE id = ?1",
    )?;
    let mut documents = Vec::with_capacity(ids.len());
    for id in ids {
        let document = statement
            .query_row([id], |row| {
                Ok(DocumentMeta {
                    id: row.get(0)?,
                    kind: row.get(1)?,
                    owner_id: row.get(2)?,
                    revision: row.get(3)?,
                    word_count: row.get(4)?,
                    updated_at: row.get(5)?,
                })
            })
            .optional()?;
        if let Some(document) = document {
            documents.push(document);
        }
    }
    Ok(documents)
}

pub fn save_documents(
    conn: &mut Connection,
    writes: &[DocumentWrite],
) -> Result<Vec<DocumentMeta>, AppError> {
    if writes.is_empty() {
        return Ok(Vec::new());
    }

    let tx = conn.transaction()?;
    let now = now_secs();
    let mut metas = Vec::with_capacity(writes.len());
    let mut book_ids = HashSet::new();

    for write in writes {
        let current: Option<(String, String, i64, String, String, i64, i64)> = tx
            .query_row(
                "SELECT kind, owner_id, revision, book_id, content_hash,
                        word_count, updated_at
                 FROM documents
                 WHERE id = ?1",
                [&write.document_id],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                        row.get(6)?,
                    ))
                },
            )
            .optional()?;

        let Some((
            kind,
            owner_id,
            current_revision,
            book_id,
            current_hash,
            current_words,
            current_updated_at,
        )) = current
        else {
            return Err(AppError::Other(format!(
                "文档 {} 不存在，请先同步结构",
                write.document_id
            )));
        };

        if write.base_revision != current_revision {
            return Err(AppError::Conflict(format!(
                "文档 {kind}:{owner_id} 的基准 revision 为 {}，项目里已是 {}",
                write.base_revision, current_revision
            )));
        }

        let hash = content_hash(&write.content);
        if hash == current_hash {
            // 结构同步后重新登记的新文档可能立刻跑一次保存；内容未变时
            // 不做无意义的 revision 增长。
            let next_revision = write
                .content_revision
                .unwrap_or(current_revision)
                .max(current_revision);
            if next_revision > current_revision {
                tx.execute(
                    "UPDATE documents SET revision = ?1, updated_at = ?2 WHERE id = ?3",
                    params![next_revision, now, write.document_id],
                )?;
            }
            metas.push(DocumentMeta {
                id: write.document_id.clone(),
                kind,
                owner_id,
                revision: next_revision,
                word_count: current_words,
                updated_at: if next_revision > current_revision {
                    now
                } else {
                    current_updated_at
                },
            });
            continue;
        }

        // 场景大纲版本按“每次文本修改 +1”显示；普通文档按保存次数 +1。
        let next_revision = write
            .content_revision
            .unwrap_or(current_revision + 1)
            .max(current_revision + 1);
        let words = word_count(&write.content);

        tx.execute(
            "UPDATE documents
             SET content = ?1,
                 word_count = ?2,
                 revision = ?3,
                 content_hash = ?4,
                 updated_at = ?5
             WHERE id = ?6",
            params![
                write.content,
                words,
                next_revision,
                hash,
                now,
                write.document_id
            ],
        )?;

        book_ids.insert(book_id);
        metas.push(DocumentMeta {
            id: write.document_id.clone(),
            kind,
            owner_id,
            revision: next_revision,
            word_count: words,
            updated_at: now,
        });
    }

    for book_id in book_ids {
        tx.execute(
            "UPDATE books SET updated_at = ?1 WHERE id = ?2",
            params![now, book_id],
        )?;
    }

    tx.commit()?;
    Ok(metas)
}

pub fn snapshot_documents(conn: &mut Connection, cause: &str) -> Result<SnapshotReport, AppError> {
    let cause = match cause {
        "autosave" | "manual" | "pre_migrate" | "pre_restore" => cause,
        other => {
            return Err(AppError::Other(format!("不支持的历史快照原因: {other}")));
        }
    };

    let documents: Vec<(String, String, i64, i64)> = {
        let mut statement = conn.prepare(
            "SELECT id, content, revision, word_count
             FROM documents
             ORDER BY rowid",
        )?;
        statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?
    };

    let tx = conn.transaction()?;
    let now = now_secs();
    let mut inserted = 0i64;
    let mut touched = Vec::new();

    for (document_id, content, revision, words) in documents {
        let hash = content_hash(&content);
        let last_hash: Option<String> = tx
            .query_row(
                "SELECT content_hash
                 FROM document_history
                 WHERE document_id = ?1
                 ORDER BY id DESC
                 LIMIT 1",
                [&document_id],
                |row| row.get(0),
            )
            .optional()?;
        if last_hash.as_deref() == Some(hash.as_str()) {
            continue;
        }

        let compressed = zstd::stream::encode_all(content.as_bytes(), 3)?;
        tx.execute(
            "INSERT INTO document_history
               (document_id, revision, content, content_hash, word_count,
                cause, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![document_id, revision, compressed, hash, words, cause, now],
        )?;
        inserted += 1;
        touched.push(document_id);
    }

    for document_id in &touched {
        prune_history_limits(
            &tx,
            document_id,
            HISTORY_KEEP_AUTOSAVE,
            HISTORY_KEEP_MANUAL,
            HISTORY_KEEP_PRE_RESTORE,
        )?;
    }

    tx.commit()?;
    Ok(SnapshotReport { inserted })
}

/// 每个文档保留的历史快照数量。迁移前快照不设上限。
pub const HISTORY_KEEP_AUTOSAVE: i64 = 30;
pub const HISTORY_KEEP_MANUAL: i64 = 100;
pub const HISTORY_KEEP_PRE_RESTORE: i64 = 20;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PruneHistoryReport {
    pub deleted: i64,
}

fn prune_history_limits(
    tx: &rusqlite::Transaction<'_>,
    document_id: &str,
    autosave_keep: i64,
    manual_keep: i64,
    pre_restore_keep: i64,
) -> Result<i64, AppError> {
    let mut deleted = 0i64;
    for (cause, keep) in [
        ("autosave", autosave_keep),
        ("manual", manual_keep),
        ("pre_restore", pre_restore_keep),
    ] {
        deleted += tx.execute(
            "DELETE FROM document_history
             WHERE id IN (
               SELECT id FROM document_history
               WHERE document_id = ?1 AND cause = ?2
               ORDER BY id DESC
               LIMIT -1 OFFSET ?3
             )",
            params![document_id, cause, keep.max(0)],
        )? as i64;
    }
    Ok(deleted)
}

/// 手动清理某个文档的历史快照。
pub fn prune_document_history(
    conn: &mut Connection,
    document_id: &str,
) -> Result<PruneHistoryReport, AppError> {
    let tx = conn.transaction()?;
    let deleted = prune_history_limits(
        &tx,
        document_id,
        HISTORY_KEEP_AUTOSAVE,
        HISTORY_KEEP_MANUAL,
        HISTORY_KEEP_PRE_RESTORE,
    )?;
    tx.commit()?;
    Ok(PruneHistoryReport { deleted })
}

pub fn list_document_history(
    conn: &Connection,
    document_id: &str,
    limit: i64,
) -> Result<Vec<DocumentHistoryEntry>, AppError> {
    let limit = limit.clamp(1, 500);
    let mut statement = conn.prepare(
        "SELECT id, document_id, revision, word_count, cause, created_at
         FROM document_history
         WHERE document_id = ?1
         ORDER BY id DESC
         LIMIT ?2",
    )?;
    let entries = statement
        .query_map(params![document_id, limit], |row| {
            Ok(DocumentHistoryEntry {
                id: row.get(0)?,
                document_id: row.get(1)?,
                revision: row.get(2)?,
                word_count: row.get(3)?,
                cause: row.get(4)?,
                created_at: row.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(entries)
}

fn history_content(compressed: &[u8]) -> Result<String, AppError> {
    let bytes = zstd::stream::decode_all(compressed)?;
    String::from_utf8(bytes)
        .map_err(|error| AppError::Other(format!("历史正文不是有效 UTF-8: {error}")))
}

type HistoryRow = (i64, String, i64, i64, String, i64, Vec<u8>);

pub fn load_document_history(
    conn: &Connection,
    history_id: i64,
) -> Result<DocumentHistoryContent, AppError> {
    let row: Option<HistoryRow> = conn
        .query_row(
            "SELECT id, document_id, revision, word_count, cause, created_at, content
             FROM document_history
             WHERE id = ?1",
            [history_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                ))
            },
        )
        .optional()?;
    let Some((id, document_id, revision, word_count, cause, created_at, compressed)) = row else {
        return Err(AppError::Other(format!("历史版本 {history_id} 不存在")));
    };
    Ok(DocumentHistoryContent {
        entry: DocumentHistoryEntry {
            id,
            document_id,
            revision,
            word_count,
            cause,
            created_at,
        },
        content: history_content(&compressed)?,
    })
}

/// 把某个历史版本写回当前文档。
///
/// 覆盖前会在历史里补一条 `pre_restore` 快照，避免“恢复旧版后新版丢失”。
/// 场景大纲版本的 revision 同时是语义版本，恢复会让基于新版的雏形变为待复核。
pub fn restore_document_history(
    conn: &mut Connection,
    history_id: i64,
    base_revision: i64,
) -> Result<DocumentHistoryRestore, AppError> {
    let tx = conn.transaction()?;
    let snapshot: Option<(String, Vec<u8>)> = tx
        .query_row(
            "SELECT document_id, content FROM document_history WHERE id = ?1",
            [history_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((document_id, compressed)) = snapshot else {
        return Err(AppError::Other(format!("历史版本 {history_id} 不存在")));
    };

    let current: Option<(String, String, i64, String, i64, String)> = tx
        .query_row(
            "SELECT kind, owner_id, revision, content, word_count, content_hash
             FROM documents WHERE id = ?1",
            [&document_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            },
        )
        .optional()?;
    let Some((kind, owner_id, current_revision, current_content, current_words, current_hash)) =
        current
    else {
        return Err(AppError::Other(format!(
            "文档 {document_id} 不存在，历史版本无法恢复"
        )));
    };
    if base_revision != current_revision {
        return Err(AppError::Conflict(format!(
            "文档 {kind}:{owner_id} 的基准 revision 为 {base_revision}，项目里已是 {current_revision}"
        )));
    }

    let content = history_content(&compressed)?;
    let hash = content_hash(&content);
    let now = now_secs();

    if hash == current_hash {
        tx.commit()?;
        return Ok(DocumentHistoryRestore {
            meta: DocumentMeta {
                id: document_id,
                kind,
                owner_id,
                revision: current_revision,
                word_count: current_words,
                updated_at: now,
            },
            content,
        });
    }

    let last_hash: Option<String> = tx
        .query_row(
            "SELECT content_hash
             FROM document_history
             WHERE document_id = ?1
             ORDER BY id DESC
             LIMIT 1",
            [&document_id],
            |row| row.get(0),
        )
        .optional()?;
    if last_hash.as_deref() != Some(current_hash.as_str()) {
        let compressed_current = zstd::stream::encode_all(current_content.as_bytes(), 3)?;
        tx.execute(
            "INSERT INTO document_history
               (document_id, revision, content, content_hash, word_count,
                cause, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'pre_restore', ?6)",
            params![
                document_id,
                current_revision,
                compressed_current,
                current_hash,
                current_words,
                now
            ],
        )?;
    }

    let next_revision = current_revision + 1;
    let words = word_count(&content);
    tx.execute(
        "UPDATE documents
         SET content = ?1,
             word_count = ?2,
             revision = ?3,
             content_hash = ?4,
             updated_at = ?5
         WHERE id = ?6",
        params![content, words, next_revision, hash, now, document_id],
    )?;
    tx.execute(
        "UPDATE books SET updated_at = ?1
         WHERE id = (SELECT book_id FROM documents WHERE id = ?2)",
        params![now, document_id],
    )?;
    tx.commit()?;

    Ok(DocumentHistoryRestore {
        meta: DocumentMeta {
            id: document_id,
            kind,
            owner_id,
            revision: next_revision,
            word_count: words,
            updated_at: now,
        },
        content,
    })
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::open_library;
    use crate::import::import_workspace;
    use crate::read::load_books;
    use std::collections::HashMap;
    use std::path::Path;

    const FIXTURE: &str = include_str!("../tests/fixtures/workspace.json");

    fn imported(dir: &Path, name: &str) -> Connection {
        let json_path = dir.join("workspace.json");
        std::fs::write(&json_path, FIXTURE).unwrap();
        let library_path = dir.join(format!("{name}.plotloom"));
        let mut library = open_library(&library_path).unwrap();
        import_workspace(&mut library.conn, &json_path).unwrap();
        library.conn
    }

    fn chapter_document(conn: &Connection) -> DocumentMeta {
        load_document_index(conn)
            .unwrap()
            .into_iter()
            .find(|document| document.kind == "chapter_text")
            .unwrap()
    }

    #[test]
    fn loads_the_document_index() {
        let dir = tempfile::tempdir().unwrap();
        let conn = imported(dir.path(), "index");
        let index = load_document_index(&conn).unwrap();
        assert_eq!(index.len(), 153);
        assert_eq!(
            index
                .iter()
                .filter(|document| document.kind == "scene_outline_version")
                .count(),
            71
        );
        assert!(index.iter().all(|document| document.revision >= 1));
    }

    #[test]
    fn saves_a_document_and_updates_the_read_model() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path(), "save");
        let document = chapter_document(&conn);
        let original = load_books(&conn).unwrap()[0].volumes[0].chapters[0]
            .text
            .clone();

        let metas = save_documents(
            &mut conn,
            &[DocumentWrite {
                document_id: document.id.clone(),
                base_revision: document.revision,
                content: format!("{original}\n新增一行"),
                content_revision: None,
            }],
        )
        .unwrap();
        assert_eq!(metas.len(), 1);
        assert_eq!(metas[0].revision, document.revision + 1);
        assert!(metas[0].word_count > document.word_count);
        assert!(metas[0].updated_at >= document.updated_at);

        let books = load_books(&conn).unwrap();
        assert!(books[0].volumes[0].chapters[0].text.ends_with("新增一行"));

        let updated = load_document_index(&conn)
            .unwrap()
            .into_iter()
            .find(|item| item.id == document.id)
            .unwrap();
        assert_eq!(updated.revision, document.revision + 1);
    }

    #[test]
    fn stale_revisions_are_rejected_atomically() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path(), "conflict");
        let document = chapter_document(&conn);
        let current = load_books(&conn).unwrap()[0].volumes[0].chapters[0]
            .text
            .clone();

        let ok = save_documents(
            &mut conn,
            &[DocumentWrite {
                document_id: document.id.clone(),
                base_revision: document.revision,
                content: format!("{current}\n第一版"),
                content_revision: None,
            }],
        )
        .unwrap();
        assert_eq!(ok[0].revision, document.revision + 1);

        let stale = save_documents(
            &mut conn,
            &[
                DocumentWrite {
                    document_id: document.id.clone(),
                    base_revision: document.revision,
                    content: "不应写入".into(),
                    content_revision: None,
                },
                DocumentWrite {
                    document_id: document.id,
                    base_revision: document.revision + 1,
                    content: "也不应写入".into(),
                    content_revision: None,
                },
            ],
        );
        assert!(matches!(stale, Err(AppError::Conflict(_))));
        assert!(
            load_books(&conn).unwrap()[0].volumes[0].chapters[0]
                .text
                .ends_with("第一版")
        );
    }

    #[test]
    fn scene_outline_version_keeps_its_semantic_revision() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path(), "version-revision");
        let document = load_document_index(&conn)
            .unwrap()
            .into_iter()
            .find(|item| item.kind == "scene_outline_version")
            .unwrap();

        let metas = save_documents(
            &mut conn,
            &[DocumentWrite {
                document_id: document.id,
                base_revision: document.revision,
                content: "改过的场景大纲".into(),
                content_revision: Some(document.revision + 7),
            }],
        )
        .unwrap();
        assert_eq!(metas[0].revision, document.revision + 7);
    }

    #[test]
    fn history_snapshots_only_changed_documents() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path(), "history");
        assert_eq!(
            snapshot_documents(&mut conn, "autosave").unwrap().inserted,
            153
        );
        assert_eq!(
            snapshot_documents(&mut conn, "autosave").unwrap().inserted,
            0
        );

        let document = chapter_document(&conn);
        save_documents(
            &mut conn,
            &[DocumentWrite {
                document_id: document.id.clone(),
                base_revision: document.revision,
                content: "新的正文".into(),
                content_revision: None,
            }],
        )
        .unwrap();
        assert_eq!(snapshot_documents(&mut conn, "manual").unwrap().inserted, 1);

        let (cause, content): (String, Vec<u8>) = conn
            .query_row(
                "SELECT cause, content
                 FROM document_history
                 WHERE document_id = ?1
                 ORDER BY id DESC
                 LIMIT 1",
                [&document.id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(cause, "manual");
        let decoded = zstd::stream::decode_all(content.as_slice()).unwrap();
        assert_eq!(String::from_utf8(decoded).unwrap(), "新的正文");
    }

    #[test]
    fn rejects_unknown_history_cause() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path(), "cause");
        assert!(snapshot_documents(&mut conn, "whatever").is_err());
    }

    #[test]
    fn lists_previews_and_restores_document_history() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path(), "restore");
        let document = chapter_document(&conn);
        let original = load_books(&conn).unwrap()[0].volumes[0].chapters[0]
            .text
            .clone();

        let first = save_documents(
            &mut conn,
            &[DocumentWrite {
                document_id: document.id.clone(),
                base_revision: document.revision,
                content: format!("{original}\n第一版"),
                content_revision: None,
            }],
        )
        .unwrap()
        .remove(0);
        snapshot_documents(&mut conn, "manual").unwrap();

        let second = save_documents(
            &mut conn,
            &[DocumentWrite {
                document_id: document.id.clone(),
                base_revision: first.revision,
                content: format!("{original}\n第二版"),
                content_revision: None,
            }],
        )
        .unwrap()
        .remove(0);

        let history = list_document_history(&conn, &document.id, 20).unwrap();
        let snapshot = history
            .iter()
            .find(|entry| entry.revision == first.revision)
            .expect("manual snapshot");
        assert_eq!(snapshot.cause, "manual");
        assert!(snapshot.word_count > 0);

        let preview = load_document_history(&conn, snapshot.id).unwrap();
        assert_eq!(preview.entry.id, snapshot.id);
        assert!(preview.content.ends_with("第一版"));

        let restored = restore_document_history(&mut conn, snapshot.id, second.revision).unwrap();
        assert_eq!(restored.meta.revision, second.revision + 1);
        assert!(restored.content.ends_with("第一版"));
        let books = load_books(&conn).unwrap();
        assert!(books[0].volumes[0].chapters[0].text.ends_with("第一版"));

        // 覆盖前会自动补一条 pre_restore 快照，保留刚被替换的第二版。
        let history = list_document_history(&conn, &document.id, 20).unwrap();
        let pre_restore = history
            .iter()
            .find(|entry| entry.cause == "pre_restore")
            .expect("pre_restore snapshot");
        assert_eq!(pre_restore.revision, second.revision);
        assert!(
            load_document_history(&conn, pre_restore.id)
                .unwrap()
                .content
                .ends_with("第二版")
        );
    }

    fn insert_history(conn: &Connection, document_id: &str, revision: i64, cause: &str) {
        conn.execute(
            "INSERT INTO document_history
               (document_id, revision, content, content_hash, word_count,
                cause, created_at)
             VALUES (?1, ?2, X'', ?3, 1, ?4, 0)",
            params![
                document_id,
                revision,
                format!("history-{cause}-{revision}"),
                cause
            ],
        )
        .unwrap();
    }

    #[test]
    fn snapshot_prunes_autosave_history_to_limit() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path(), "retention");
        let document = chapter_document(&conn);
        for revision in 0..35 {
            insert_history(&conn, &document.id, revision, "autosave");
        }

        let saved = save_documents(
            &mut conn,
            &[DocumentWrite {
                document_id: document.id.clone(),
                base_revision: document.revision,
                content: "修剪后的正文".into(),
                content_revision: None,
            }],
        )
        .unwrap()
        .remove(0);
        snapshot_documents(&mut conn, "autosave").unwrap();

        let autosave = list_document_history(&conn, &document.id, 500)
            .unwrap()
            .into_iter()
            .filter(|entry| entry.cause == "autosave")
            .collect::<Vec<_>>();
        assert_eq!(autosave.len(), HISTORY_KEEP_AUTOSAVE as usize);
        assert_eq!(autosave[0].revision, saved.revision);
        assert!(
            load_document_history(&conn, autosave[0].id)
                .unwrap()
                .content
                .contains("修剪后的正文")
        );
    }

    #[test]
    fn manual_prune_respects_limits_per_cause() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path(), "prune");
        let document = chapter_document(&conn);
        for revision in 0..5 {
            insert_history(&conn, &document.id, revision, "autosave");
        }
        for revision in 0..4 {
            insert_history(&conn, &document.id, revision, "manual");
        }
        for revision in 0..3 {
            insert_history(&conn, &document.id, revision, "pre_restore");
        }
        for revision in 0..2 {
            insert_history(&conn, &document.id, revision, "pre_migrate");
        }

        let tx = conn.transaction().unwrap();
        let deleted = prune_history_limits(&tx, &document.id, 2, 3, 1).unwrap();
        tx.commit().unwrap();
        assert_eq!(deleted, 6);

        let counts = list_document_history(&conn, &document.id, 500)
            .unwrap()
            .into_iter()
            .fold(HashMap::new(), |mut map, entry| {
                *map.entry(entry.cause).or_insert(0) += 1;
                map
            });
        assert_eq!(counts.get("autosave"), Some(&2));
        assert_eq!(counts.get("manual"), Some(&3));
        assert_eq!(counts.get("pre_restore"), Some(&1));
        assert_eq!(counts.get("pre_migrate"), Some(&2));
    }

    #[test]
    fn prune_document_history_reports_deleted_rows() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path(), "prune-command");
        let document = chapter_document(&conn);
        for revision in 0..HISTORY_KEEP_AUTOSAVE + 5 {
            insert_history(&conn, &document.id, revision, "autosave");
        }
        assert_eq!(
            prune_document_history(&mut conn, &document.id)
                .unwrap()
                .deleted,
            5
        );
        assert_eq!(
            prune_document_history(&mut conn, &document.id)
                .unwrap()
                .deleted,
            0
        );
    }

    #[test]
    fn history_restore_rejects_stale_revision() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path(), "restore-conflict");
        let document = chapter_document(&conn);
        let original = load_books(&conn).unwrap()[0].volumes[0].chapters[0]
            .text
            .clone();

        let first = save_documents(
            &mut conn,
            &[DocumentWrite {
                document_id: document.id.clone(),
                base_revision: document.revision,
                content: format!("{original}\n可恢复版本"),
                content_revision: None,
            }],
        )
        .unwrap()
        .remove(0);
        snapshot_documents(&mut conn, "manual").unwrap();
        let snapshot = list_document_history(&conn, &document.id, 20)
            .unwrap()
            .into_iter()
            .find(|entry| entry.revision == first.revision)
            .unwrap();

        let stale = restore_document_history(&mut conn, snapshot.id, document.revision);
        assert!(matches!(stale, Err(AppError::Conflict(_))));
        assert!(
            load_books(&conn).unwrap()[0].volumes[0].chapters[0]
                .text
                .ends_with("可恢复版本")
        );
        assert_eq!(
            list_document_history(&conn, &document.id, 20)
                .unwrap()
                .iter()
                .filter(|entry| entry.cause == "pre_restore")
                .count(),
            0
        );
    }
}
