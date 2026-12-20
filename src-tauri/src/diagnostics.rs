use crate::backups::{BackupInfo, list_backups};
use crate::db::{AppError, CURRENT_SCHEMA_VERSION, LIBRARY_APPLICATION_ID};
use crate::import::content_hash;
use crate::read::load_books;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use std::time::Instant;

/// 项目诊断：只读检查，不修改数据。
///
/// 用于故障排查与恢复演练：文件/WAL 大小、schema、完整性、备份与计数。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDiagnostics {
    pub path: String,
    pub app_version: String,
    pub format_version: i64,
    pub schema_version: i64,
    pub journal_mode: String,
    pub page_size: i64,
    pub page_count: i64,
    pub file_bytes: i64,
    pub wal_bytes: i64,
    pub shm_bytes: i64,
    pub file_missing: bool,
    pub read_only: bool,
    pub quick_check: String,
    pub book_count: i64,
    pub volume_count: i64,
    pub scene_count: i64,
    pub chapter_count: i64,
    pub document_count: i64,
    pub history_entries: i64,
    pub history_bytes: i64,
    pub trash_entries: i64,
    pub backup_count: i64,
    pub last_backup: Option<BackupInfo>,
    pub warnings: Vec<String>,
}

const WAL_WARN_BYTES: i64 = 64 * 1024 * 1024;
const HISTORY_WARN_BYTES: i64 = 512 * 1024 * 1024;

fn file_len(path: &Path) -> Option<i64> {
    std::fs::metadata(path)
        .ok()
        .map(|metadata| metadata.len() as i64)
}

fn count(conn: &Connection, sql: &str) -> Result<i64, AppError> {
    Ok(conn.query_row(sql, [], |row| row.get(0))?)
}

pub fn project_diagnostics(conn: &Connection, path: &Path) -> Result<ProjectDiagnostics, AppError> {
    let file_missing = file_len(path).is_none();
    let file_bytes = file_len(path).unwrap_or(0);
    let wal_path = format!("{}-wal", path.to_string_lossy());
    let shm_path = format!("{}-shm", path.to_string_lossy());
    let wal_bytes = file_len(Path::new(&wal_path)).unwrap_or(0);
    let shm_bytes = file_len(Path::new(&shm_path)).unwrap_or(0);

    let read_only = std::fs::metadata(path)
        .map(|metadata| metadata.permissions().readonly())
        .unwrap_or(false);

    let schema_version: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    let format_version: i64 = conn
        .query_row(
            "SELECT format_version FROM library_meta WHERE id = 1",
            [],
            |row| row.get(0),
        )
        .unwrap_or(1);
    let journal_mode: String = conn.query_row("PRAGMA journal_mode", [], |row| row.get(0))?;
    let page_size: i64 = conn.pragma_query_value(None, "page_size", |row| row.get(0))?;
    let page_count: i64 = conn.pragma_query_value(None, "page_count", |row| row.get(0))?;

    let quick_check = {
        let mut statement = conn.prepare("PRAGMA quick_check")?;
        let messages = statement
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        if messages.is_empty() {
            "ok".to_string()
        } else {
            messages.join("; ")
        }
    };

    let history_bytes: i64 = conn
        .query_row(
            "SELECT COALESCE(SUM(LENGTH(content)), 0) FROM document_history",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0);

    let backups = list_backups(path).unwrap_or_default();
    let last_backup = backups.first().cloned();
    let backup_count = backups.len() as i64;

    let mut warnings = Vec::new();
    if file_missing {
        warnings.push("项目主文件不可访问，可能已被移动或删除".to_string());
    }
    if read_only {
        warnings.push("项目文件带只读属性，保存会失败".to_string());
    }
    if quick_check != "ok" {
        warnings.push(format!("SQLite 完整性检查发现问题：{quick_check}"));
    }
    if schema_version != CURRENT_SCHEMA_VERSION {
        warnings.push(format!(
            "项目 schema 为 {schema_version}，当前应用期望 {CURRENT_SCHEMA_VERSION}"
        ));
    }
    if journal_mode.to_lowercase() != "wal" {
        warnings.push(format!("journal_mode 为 {journal_mode}，不是 WAL"));
    }
    if wal_bytes > WAL_WARN_BYTES {
        warnings.push(format!(
            "WAL 文件偏大（{}），建议完全关闭项目后重新打开",
            human_bytes(wal_bytes)
        ));
    }
    if history_bytes > HISTORY_WARN_BYTES {
        warnings.push(format!(
            "历史快照占用偏大（{}），可在历史对话框清理",
            human_bytes(history_bytes)
        ));
    }

    Ok(ProjectDiagnostics {
        path: path.to_string_lossy().into_owned(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        format_version,
        schema_version,
        journal_mode,
        page_size,
        page_count,
        file_bytes,
        wal_bytes,
        shm_bytes,
        file_missing,
        read_only,
        quick_check,
        book_count: count(conn, "SELECT COUNT(*) FROM books WHERE deleted_at IS NULL")?,
        volume_count: count(conn, "SELECT COUNT(*) FROM volumes")?,
        scene_count: count(conn, "SELECT COUNT(*) FROM scenes")?,
        chapter_count: count(conn, "SELECT COUNT(*) FROM chapters")?,
        document_count: count(conn, "SELECT COUNT(*) FROM documents")?,
        history_entries: count(conn, "SELECT COUNT(*) FROM document_history")?,
        history_bytes,
        trash_entries: count(conn, "SELECT COUNT(*) FROM deleted_entities")?,
        backup_count,
        last_backup,
        warnings,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrillReport {
    pub ok: bool,
    pub duration_ms: i64,
    pub schema_version: i64,
    pub quick_check: String,
    pub book_count: i64,
    pub volume_count: i64,
    pub scene_count: i64,
    pub chapter_count: i64,
    pub document_count: i64,
    /// 正文与大纲合计字符数（不含历史快照）。
    pub document_chars: i64,
    pub word_count: i64,
    pub history_entries: i64,
    pub history_bytes: i64,
    pub trash_entries: i64,
    /// 与当前打开项目逐文档对比的结果；演练阶段尚未比较时为 null。
    pub comparison: Option<DrillComparison>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CountComparison {
    pub backup: i64,
    pub current: i64,
    pub delta: i64,
}

impl CountComparison {
    fn new(backup: i64, current: i64) -> Self {
        Self {
            backup,
            current,
            delta: current - backup,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryComparison {
    pub entries: CountComparison,
    pub bytes: CountComparison,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DocumentChangeKind {
    Changed,
    OnlyBackup,
    OnlyCurrent,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentDiffSample {
    pub document_id: String,
    pub kind: String,
    pub owner_id: String,
    pub title: String,
    pub change: DocumentChangeKind,
    pub backup_chars: i64,
    pub current_chars: i64,
    pub backup_revision: i64,
    pub current_revision: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentComparison {
    pub backup: i64,
    pub current: i64,
    pub delta: i64,
    pub unchanged: i64,
    pub changed: i64,
    pub only_backup: i64,
    pub only_current: i64,
    pub backup_chars: i64,
    pub current_chars: i64,
    pub char_delta: i64,
    pub backup_words: i64,
    pub current_words: i64,
    pub word_delta: i64,
    pub samples: Vec<DocumentDiffSample>,
    pub samples_truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrillComparison {
    pub documents: DocumentComparison,
    pub history: HistoryComparison,
    pub trash: CountComparison,
}

/// 逐文档对比最多列出的样本数；总差异数仍在计数字段里。
const MAX_DIFF_SAMPLES: usize = 20;

struct DocumentRow {
    id: String,
    kind: String,
    owner_id: String,
    title: String,
    hash: String,
    revision: i64,
    chars: i64,
    words: i64,
}

/// 读取文档正文摘要；标题按文档类型关联到书/卷/场景/章/大纲版本。
/// 旧项目可能没有 content_hash，此时只在缺少哈希的行上读取正文重算。
const DOCUMENT_DIFF_SQL: &str = "
SELECT d.id, d.kind, d.owner_id,
       COALESCE(
         CASE d.kind
           WHEN 'book_outline' THEN (SELECT b.title FROM books b WHERE b.id = d.owner_id)
           WHEN 'volume_outline' THEN (SELECT v.title FROM volumes v WHERE v.id = d.owner_id)
           WHEN 'scene_draft' THEN (SELECT s.title FROM scenes s WHERE s.id = d.owner_id)
           WHEN 'scene_outline_version' THEN (
             SELECT s.title || ' · ' || ov.name
             FROM scene_outline_versions ov
             JOIN scenes s ON s.id = ov.scene_id
             WHERE ov.document_id = d.id
           )
           WHEN 'chapter_text' THEN (SELECT c.title FROM chapters c WHERE c.id = d.owner_id)
         END,
         d.owner_id
       ) AS title,
       COALESCE(d.content_hash, '') AS content_hash,
       d.revision,
       LENGTH(d.content) AS chars,
       d.word_count,
       CASE WHEN COALESCE(d.content_hash, '') = '' THEN d.content ELSE NULL END AS raw
FROM documents d";

fn load_document_rows(conn: &Connection) -> Result<HashMap<String, DocumentRow>, AppError> {
    let mut statement = conn.prepare(DOCUMENT_DIFF_SQL)?;
    let rows = statement
        .query_map([], |row| {
            let stored_hash: String = row.get(4)?;
            let raw: Option<String> = row.get(8)?;
            let hash = if stored_hash.is_empty() {
                content_hash(raw.as_deref().unwrap_or(""))
            } else {
                stored_hash
            };
            Ok(DocumentRow {
                id: row.get(0)?,
                kind: row.get(1)?,
                owner_id: row.get(2)?,
                title: row.get(3)?,
                hash,
                revision: row.get(5)?,
                chars: row.get(6)?,
                words: row.get(7)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows.into_iter().map(|row| (row.id.clone(), row)).collect())
}

fn diff_sample(
    change: DocumentChangeKind,
    backup: Option<&DocumentRow>,
    current: Option<&DocumentRow>,
) -> DocumentDiffSample {
    let document = current.or(backup).expect("至少一侧存在文档");
    DocumentDiffSample {
        document_id: document.id.clone(),
        kind: document.kind.clone(),
        owner_id: document.owner_id.clone(),
        title: document.title.clone(),
        change,
        backup_chars: backup.map(|row| row.chars).unwrap_or(0),
        current_chars: current.map(|row| row.chars).unwrap_or(0),
        backup_revision: backup.map(|row| row.revision).unwrap_or(0),
        current_revision: current.map(|row| row.revision).unwrap_or(0),
    }
}

fn count_or_zero(conn: &Connection, sql: &str) -> i64 {
    // 回收站表在 schema v3 才出现；旧备份缺少该表时按 0 处理。
    conn.query_row(sql, [], |row| row.get(0)).unwrap_or(0)
}

fn compare_connections(
    backup: &Connection,
    current: &Connection,
) -> Result<DrillComparison, AppError> {
    let backup_docs = load_document_rows(backup)?;
    let current_docs = load_document_rows(current)?;

    let mut unchanged = 0i64;
    let mut changed = 0i64;
    let mut only_backup = 0i64;
    let mut only_current = 0i64;
    let mut samples = Vec::new();
    let mut backup_chars = 0i64;
    let mut current_chars = 0i64;
    let mut backup_words = 0i64;
    let mut current_words = 0i64;

    for row in backup_docs.values() {
        backup_chars += row.chars;
        backup_words += row.words;
    }
    for row in current_docs.values() {
        current_chars += row.chars;
        current_words += row.words;
    }

    for (id, backup_row) in &backup_docs {
        match current_docs.get(id) {
            Some(current_row) if current_row.hash == backup_row.hash => unchanged += 1,
            Some(current_row) => {
                changed += 1;
                samples.push(diff_sample(
                    DocumentChangeKind::Changed,
                    Some(backup_row),
                    Some(current_row),
                ));
            }
            None => {
                only_backup += 1;
                samples.push(diff_sample(
                    DocumentChangeKind::OnlyBackup,
                    Some(backup_row),
                    None,
                ));
            }
        }
    }
    for (id, current_row) in &current_docs {
        if !backup_docs.contains_key(id) {
            only_current += 1;
            samples.push(diff_sample(
                DocumentChangeKind::OnlyCurrent,
                None,
                Some(current_row),
            ));
        }
    }

    samples.sort_by(|left, right| {
        left.change
            .cmp(&right.change)
            .then_with(|| left.kind.cmp(&right.kind))
            .then_with(|| left.title.cmp(&right.title))
            .then_with(|| left.document_id.cmp(&right.document_id))
    });
    let samples_truncated = samples.len() > MAX_DIFF_SAMPLES;
    samples.truncate(MAX_DIFF_SAMPLES);

    let backup_count = backup_docs.len() as i64;
    let current_count = current_docs.len() as i64;
    let history_entries_backup = count_or_zero(backup, "SELECT COUNT(*) FROM document_history");
    let history_entries_current = count_or_zero(current, "SELECT COUNT(*) FROM document_history");
    let history_bytes_backup = count_or_zero(
        backup,
        "SELECT COALESCE(SUM(LENGTH(content)), 0) FROM document_history",
    );
    let history_bytes_current = count_or_zero(
        current,
        "SELECT COALESCE(SUM(LENGTH(content)), 0) FROM document_history",
    );

    Ok(DrillComparison {
        documents: DocumentComparison {
            backup: backup_count,
            current: current_count,
            delta: current_count - backup_count,
            unchanged,
            changed,
            only_backup,
            only_current,
            backup_chars,
            current_chars,
            char_delta: current_chars - backup_chars,
            backup_words,
            current_words,
            word_delta: current_words - backup_words,
            samples,
            samples_truncated,
        },
        history: HistoryComparison {
            entries: CountComparison::new(history_entries_backup, history_entries_current),
            bytes: CountComparison::new(history_bytes_backup, history_bytes_current),
        },
        trash: CountComparison::new(
            count_or_zero(backup, "SELECT COUNT(*) FROM deleted_entities"),
            count_or_zero(current, "SELECT COUNT(*) FROM deleted_entities"),
        ),
    })
}

/// 只读打开备份并与当前项目逐文档对比正文、历史与回收站。
pub fn compare_backup(path: &Path, current: &Connection) -> Result<DrillComparison, AppError> {
    if !path.exists() {
        return Err(AppError::Other("备份文件不存在".into()));
    }
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    conn.busy_timeout(std::time::Duration::from_millis(5000))?;
    let application_id: i64 = conn.query_row("PRAGMA application_id", [], |row| row.get(0))?;
    if application_id != LIBRARY_APPLICATION_ID {
        return Err(AppError::NotALibrary);
    }
    let schema_version: i64 =
        conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if schema_version <= 0 || schema_version > CURRENT_SCHEMA_VERSION {
        return Err(AppError::Other(format!(
            "备份 schema 为 {schema_version}，当前应用支持到 {CURRENT_SCHEMA_VERSION}"
        )));
    }
    compare_connections(&conn, current)
}

/// 恢复演练：以只读方式打开备份文件，跑完整性与读模型，不改动任何文件。
pub fn drill_backup(path: &Path) -> DrillReport {
    let started = Instant::now();
    let mut report = DrillReport {
        ok: false,
        duration_ms: 0,
        schema_version: 0,
        quick_check: "未检查".into(),
        book_count: 0,
        volume_count: 0,
        scene_count: 0,
        chapter_count: 0,
        document_count: 0,
        document_chars: 0,
        word_count: 0,
        history_entries: 0,
        history_bytes: 0,
        trash_entries: 0,
        comparison: None,
        error: None,
    };

    if !path.exists() {
        report.error = Some("备份文件不存在".into());
        report.duration_ms = started.elapsed().as_millis() as i64;
        return report;
    }

    let result = (|| -> Result<(), AppError> {
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        conn.busy_timeout(std::time::Duration::from_millis(5000))?;
        let application_id: i64 = conn.query_row("PRAGMA application_id", [], |row| row.get(0))?;
        if application_id != LIBRARY_APPLICATION_ID {
            return Err(AppError::NotALibrary);
        }
        report.schema_version = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
        if report.schema_version <= 0 || report.schema_version > CURRENT_SCHEMA_VERSION {
            return Err(AppError::Other(format!(
                "备份 schema 为 {}，当前应用支持到 {}",
                report.schema_version, CURRENT_SCHEMA_VERSION
            )));
        }

        let messages = {
            let mut statement = conn.prepare("PRAGMA quick_check")?;
            statement
                .query_map([], |row| row.get::<_, String>(0))?
                .collect::<Result<Vec<_>, _>>()?
        };
        report.quick_check = if messages.is_empty() {
            "ok".into()
        } else {
            messages.join("; ")
        };
        if report.quick_check != "ok" {
            return Err(AppError::Other(format!(
                "完整性检查失败：{}",
                report.quick_check
            )));
        }

        let books = load_books(&conn)?;
        report.book_count = books.len() as i64;
        report.volume_count = books.iter().map(|book| book.volumes.len() as i64).sum();
        report.scene_count = books
            .iter()
            .flat_map(|book| &book.volumes)
            .map(|volume| volume.scenes.len() as i64)
            .sum();
        report.chapter_count = books
            .iter()
            .flat_map(|book| &book.volumes)
            .map(|volume| volume.chapters.len() as i64)
            .sum();
        report.document_count =
            conn.query_row("SELECT COUNT(*) FROM documents", [], |row| row.get(0))?;
        report.document_chars = count_or_zero(
            &conn,
            "SELECT COALESCE(SUM(LENGTH(content)), 0) FROM documents",
        );
        report.word_count = count_or_zero(
            &conn,
            "SELECT COALESCE(SUM(word_count), 0) FROM documents",
        );
        report.history_entries =
            count_or_zero(&conn, "SELECT COUNT(*) FROM document_history");
        report.history_bytes = count_or_zero(
            &conn,
            "SELECT COALESCE(SUM(LENGTH(content)), 0) FROM document_history",
        );
        report.trash_entries =
            count_or_zero(&conn, "SELECT COUNT(*) FROM deleted_entities");
        Ok(())
    })();

    if let Err(error) = result {
        report.error = Some(error.to_string());
    } else {
        report.ok = true;
    }
    report.duration_ms = started.elapsed().as_millis() as i64;
    report
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteProbeReport {
    pub ok: bool,
    pub duration_ms: i64,
    pub error: Option<String>,
}

/// 写入探测：在主库事务里建/删一张临时表并提交，确认文件/权限/磁盘可写。
/// 表在提交前删除，不会留下业务数据；失败时保留错误给诊断面板。
pub fn probe_write(conn: &mut Connection) -> WriteProbeReport {
    let started = Instant::now();
    let result = (|| -> Result<(), AppError> {
        let tx = conn.transaction()?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS __mckee_write_probe (value INTEGER);
             INSERT INTO __mckee_write_probe (value) VALUES (1);
             DELETE FROM __mckee_write_probe;
             DROP TABLE __mckee_write_probe;",
        )?;
        tx.commit()?;
        Ok(())
    })();
    WriteProbeReport {
        ok: result.is_ok(),
        duration_ms: started.elapsed().as_millis() as i64,
        error: result.err().map(|error| error.to_string()),
    }
}

fn human_bytes(bytes: i64) -> String {
    if bytes >= 1024 * 1024 {
        format!("{:.2} MiB", bytes as f64 / 1048576.0)
    } else if bytes >= 1024 {
        format!("{:.1} KiB", bytes as f64 / 1024.0)
    } else {
        format!("{bytes} B")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backups::create_backup;
    use crate::db::open_library;
    use crate::documents::{DocumentWrite, save_documents, snapshot_documents};
    use crate::import::import_workspace;
    use crate::trash::archive_deleted_entity;
    use rusqlite::params;
    use std::path::Path;

    const FIXTURE: &str = include_str!("../tests/fixtures/workspace.json");

    fn imported(dir: &Path) -> crate::db::LibraryConnection {
        let json_path = dir.join("workspace.json");
        std::fs::write(&json_path, FIXTURE).unwrap();
        let library_path = dir.join("diagnostics.plotloom");
        let mut library = open_library(&library_path).unwrap();
        import_workspace(&mut library.conn, &json_path).unwrap();
        library
    }

    #[test]
    fn reports_library_state_without_warnings() {
        let dir = tempfile::tempdir().unwrap();
        let mut library = imported(dir.path());
        assert_eq!(
            library
                .conn
                .query_row("SELECT COUNT(*) FROM documents", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            153
        );
        snapshot_documents(&mut library.conn, "manual").unwrap();
        archive_deleted_entity(
            &mut library.conn,
            "book-mist",
            Some("v1"),
            "scene",
            "诊断场景",
            "{}",
        )
        .unwrap();
        create_backup(&library.conn, &library.path, "manual").unwrap();

        let diagnostics = project_diagnostics(&library.conn, &library.path).unwrap();
        assert_eq!(diagnostics.format_version, 1);
        assert_eq!(diagnostics.schema_version, CURRENT_SCHEMA_VERSION);
        assert_eq!(diagnostics.journal_mode.to_lowercase(), "wal");
        assert_eq!(diagnostics.quick_check, "ok");
        assert!(!diagnostics.file_missing);
        assert!(diagnostics.file_bytes > 0);
        assert!(diagnostics.page_size > 0);
        assert!(diagnostics.page_count > 0);
        assert_eq!(diagnostics.book_count, 2);
        assert_eq!(diagnostics.scene_count, 70);
        assert_eq!(diagnostics.chapter_count, 6);
        assert_eq!(diagnostics.document_count, 153);
        assert_eq!(diagnostics.history_entries, 153);
        assert!(diagnostics.history_bytes > 0);
        assert_eq!(diagnostics.trash_entries, 1);
        assert!(diagnostics.backup_count >= 1);
        assert!(diagnostics.last_backup.as_ref().unwrap().valid);
        assert!(
            diagnostics.warnings.is_empty(),
            "{:?}",
            diagnostics.warnings
        );
    }

    #[test]
    fn drills_a_valid_backup() {
        let dir = tempfile::tempdir().unwrap();
        let library = imported(dir.path());
        let backup = create_backup(&library.conn, &library.path, "manual").unwrap();
        let report = drill_backup(Path::new(&backup.path));
        assert!(report.ok, "{:?}", report.error);
        assert_eq!(report.quick_check, "ok");
        assert_eq!(report.schema_version, CURRENT_SCHEMA_VERSION);
        assert_eq!(report.book_count, 2);
        assert_eq!(report.scene_count, 70);
        assert_eq!(report.chapter_count, 6);
        assert_eq!(report.document_count, 153);
        assert!(report.document_chars > 0);
        assert!(report.word_count > 0);
        assert_eq!(report.history_entries, 0);
        assert_eq!(report.history_bytes, 0);
        assert_eq!(report.trash_entries, 0);
        assert!(report.comparison.is_none());
        assert!(report.duration_ms >= 0);
    }

    #[test]
    fn drill_reports_document_history_and_trash_totals() {
        let dir = tempfile::tempdir().unwrap();
        let mut library = imported(dir.path());
        snapshot_documents(&mut library.conn, "manual").unwrap();
        archive_deleted_entity(
            &mut library.conn,
            "book-mist",
            Some("v1"),
            "scene",
            "演练统计场景",
            "{}",
        )
        .unwrap();
        let backup = create_backup(&library.conn, &library.path, "manual").unwrap();

        let report = drill_backup(Path::new(&backup.path));
        assert!(report.ok, "{:?}", report.error);
        assert!(report.document_chars > 0);
        assert!(report.word_count > 0);
        assert_eq!(report.history_entries, 153);
        assert!(report.history_bytes > 0);
        assert_eq!(report.trash_entries, 1);
    }

    #[test]
    fn compares_backup_with_current_documents_history_and_trash() {
        let dir = tempfile::tempdir().unwrap();
        let mut library = imported(dir.path());
        let backup = create_backup(&library.conn, &library.path, "manual").unwrap();

        snapshot_documents(&mut library.conn, "manual").unwrap();
        archive_deleted_entity(
            &mut library.conn,
            "book-mist",
            Some("v1"),
            "scene",
            "对比场景",
            "{}",
        )
        .unwrap();

        let (document_id, revision): (String, i64) = library
            .conn
            .query_row(
                "SELECT id, revision FROM documents
                 WHERE kind = 'book_outline' ORDER BY rowid LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        let metas = save_documents(
            &mut library.conn,
            &[DocumentWrite {
                document_id: document_id.clone(),
                base_revision: revision,
                content: "演练对比中修改过的书总大纲正文。".into(),
                content_revision: None,
            }],
        )
        .unwrap();
        assert_eq!(metas.len(), 1);

        let (scene_id, volume_id): (String, String) = library
            .conn
            .query_row("SELECT id, volume_id FROM scenes ORDER BY rowid LIMIT 1", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .unwrap();
        let book_id: String = library
            .conn
            .query_row("SELECT book_id FROM volumes WHERE id = ?1", [&volume_id], |row| {
                row.get(0)
            })
            .unwrap();
        library
            .conn
            .execute(
                "INSERT INTO documents
                   (id, book_id, kind, owner_id, content, content_format,
                    word_count, revision, content_hash, created_at, updated_at)
                 VALUES ('doc-only-current', ?1, 'scene_outline_version', ?2,
                         '新增大纲版本文本', 'markdown', 7, 1, '', unixepoch(), unixepoch())",
                params![book_id, scene_id],
            )
            .unwrap();
        let deleted_document: String = library
            .conn
            .query_row(
                "SELECT id FROM documents
                 WHERE kind = 'scene_outline_version' AND id <> 'doc-only-current'
                 ORDER BY rowid LIMIT 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        library
            .conn
            .execute("DELETE FROM documents WHERE id = ?1", [&deleted_document])
            .unwrap();

        let comparison = compare_backup(Path::new(&backup.path), &library.conn).unwrap();
        assert_eq!(comparison.documents.backup, 153);
        assert_eq!(comparison.documents.current, 153);
        assert_eq!(comparison.documents.delta, 0);
        assert_eq!(comparison.documents.only_backup, 1);
        assert_eq!(comparison.documents.only_current, 1);
        assert!(comparison.documents.changed >= 1);
        assert!(comparison.documents.unchanged >= 1);
        assert_ne!(comparison.documents.char_delta, 0);
        assert_ne!(comparison.documents.word_delta, 0);
        assert!(comparison.history.entries.current > comparison.history.entries.backup);
        assert!(comparison.history.bytes.current > comparison.history.bytes.backup);
        assert_eq!(comparison.trash.backup, 0);
        assert_eq!(comparison.trash.current, 1);
        assert_eq!(comparison.trash.delta, 1);

        let changed_sample = comparison
            .documents
            .samples
            .iter()
            .find(|sample| sample.document_id == document_id)
            .expect("修改过的文档应出现在样本中");
        assert_eq!(changed_sample.change, DocumentChangeKind::Changed);
        assert!(!changed_sample.title.is_empty());
        assert!(changed_sample.backup_revision < changed_sample.current_revision);
        assert!(
            comparison
                .documents
                .samples
                .iter()
                .any(|sample| sample.change == DocumentChangeKind::OnlyBackup)
        );
        assert!(
            comparison
                .documents
                .samples
                .iter()
                .any(|sample| sample.change == DocumentChangeKind::OnlyCurrent)
        );
    }

    #[test]
    fn drill_reports_missing_and_corrupt_backup() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("missing.plotloom");
        let report = drill_backup(&missing);
        assert!(!report.ok);
        assert!(report.error.unwrap().contains("不存在"));

        let corrupt = dir.path().join("corrupt.plotloom");
        std::fs::write(&corrupt, b"not a sqlite database").unwrap();
        let report = drill_backup(&corrupt);
        assert!(!report.ok);
        assert!(report.error.is_some());
    }

    #[test]
    fn write_probe_succeeds_without_leaving_tables() {
        let dir = tempfile::tempdir().unwrap();
        let mut library = imported(dir.path());
        let report = probe_write(&mut library.conn);
        assert!(report.ok, "{:?}", report.error);
        let leftovers: i64 = library
            .conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'table' AND name = '__mckee_write_probe'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(leftovers, 0);
    }

    #[test]
    fn write_probe_reports_readonly_failure() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "query_only", true).unwrap();
        let report = probe_write(&mut conn);
        assert!(!report.ok);
        assert!(report.error.is_some());
    }

    #[test]
    fn warns_when_file_is_missing() {
        let dir = tempfile::tempdir().unwrap();
        let library = imported(dir.path());
        let missing_path = dir.path().join("missing.plotloom");
        let diagnostics = project_diagnostics(&library.conn, &missing_path).unwrap();
        assert!(diagnostics.file_missing);
        assert!(
            diagnostics
                .warnings
                .iter()
                .any(|warning| warning.contains("不可访问"))
        );
    }
}
