use crate::db::{AppError, CURRENT_SCHEMA_VERSION, LIBRARY_APPLICATION_ID};
use crate::documents::{DocumentMeta, load_document_index};
use crate::read::{BookData, load_books};
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// 只读预览：用 SQLite `VACUUM INTO` 在临时目录生成一致快照，读取后立即删除。
/// 不获取项目锁、不迁移、不写回原项目，因此可与另一个写窗口并存。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewProject {
    pub path: String,
    pub book_count: i64,
    pub format_version: i64,
    pub books: Vec<BookData>,
    pub documents: Vec<DocumentMeta>,
}

fn cleanup_snapshot(path: &Path) {
    let _ = std::fs::remove_file(path);
    for suffix in ["-wal", "-shm", "-journal"] {
        let _ = std::fs::remove_file(PathBuf::from(format!("{}{suffix}", path.to_string_lossy())));
    }
}

pub fn preview_project(path: &Path) -> Result<PreviewProject, AppError> {
    if !path.exists() {
        return Err(AppError::Other("项目文件不存在".into()));
    }

    let source = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    source.busy_timeout(std::time::Duration::from_millis(5000))?;

    let application_id: i64 = source.query_row("PRAGMA application_id", [], |row| row.get(0))?;
    if application_id != LIBRARY_APPLICATION_ID {
        return Err(AppError::NotALibrary);
    }
    let schema_version: i64 = source.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if schema_version > CURRENT_SCHEMA_VERSION {
        return Err(AppError::Other(format!(
            "项目 schema 为 {schema_version}，高于当前应用支持的 {CURRENT_SCHEMA_VERSION}，请升级应用"
        )));
    }
    if schema_version < CURRENT_SCHEMA_VERSION {
        return Err(AppError::Other(
            "项目需要升级后才能只读预览，请先用当前应用正常打开一次".into(),
        ));
    }

    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let snapshot_path = std::env::temp_dir().join(format!(
        "mckee-preview-{}-{nonce}.plotloom",
        std::process::id()
    ));
    if snapshot_path.exists() {
        cleanup_snapshot(&snapshot_path);
    }

    let escaped = snapshot_path.to_string_lossy().replace('\'', "''");
    let vacuum = source.execute_batch(&format!("VACUUM INTO '{escaped}'"));
    drop(source);
    if let Err(error) = vacuum {
        cleanup_snapshot(&snapshot_path);
        return Err(AppError::Other(format!(
            "项目正在写入或无法生成只读快照: {error}"
        )));
    }

    let result = (|| -> Result<PreviewProject, AppError> {
        let copy = Connection::open_with_flags(&snapshot_path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        copy.busy_timeout(std::time::Duration::from_millis(5000))?;
        let books = load_books(&copy)?;
        let documents = load_document_index(&copy)?;
        let format_version: i64 = copy
            .query_row(
                "SELECT format_version FROM library_meta WHERE id = 1",
                [],
                |row| row.get(0),
            )
            .unwrap_or(1);
        Ok(PreviewProject {
            path: path.to_string_lossy().into_owned(),
            book_count: books.len() as i64,
            format_version,
            books,
            documents,
        })
    })();

    cleanup_snapshot(&snapshot_path);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::open_library;
    use crate::import::import_workspace;

    const FIXTURE: &str = include_str!("../tests/fixtures/workspace.json");

    fn imported(dir: &Path) -> crate::db::LibraryConnection {
        let json_path = dir.join("workspace.json");
        std::fs::write(&json_path, FIXTURE).unwrap();
        let library_path = dir.join("preview.plotloom");
        let mut library = open_library(&library_path).unwrap();
        import_workspace(&mut library.conn, &json_path).unwrap();
        library
    }

    #[test]
    fn previews_a_closed_project_and_cleans_the_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let library = imported(dir.path());
        let path = library.path.clone();
        drop(library);

        let preview = preview_project(&path).unwrap();
        assert_eq!(preview.book_count, 2);
        assert_eq!(preview.books.len(), 2);
        assert_eq!(preview.documents.len(), 153);
        assert_eq!(preview.format_version, 1);
        assert_eq!(preview.path, path.to_string_lossy());
    }

    #[test]
    fn previews_while_another_connection_holds_the_project() {
        let dir = tempfile::tempdir().unwrap();
        let library = imported(dir.path());
        let preview = preview_project(&library.path).unwrap();
        assert_eq!(preview.book_count, 2);
        assert_eq!(preview.books[0].volumes.len(), 3);
        assert_eq!(library.summary().unwrap().book_count, 2);
    }

    #[test]
    fn rejects_unrelated_and_newer_projects() {
        let dir = tempfile::tempdir().unwrap();
        let unrelated = dir.path().join("unrelated.plotloom");
        let conn = Connection::open(&unrelated).unwrap();
        conn.execute_batch("CREATE TABLE unrelated (id INTEGER);")
            .unwrap();
        drop(conn);
        assert!(matches!(
            preview_project(&unrelated),
            Err(AppError::NotALibrary)
        ));

        let library = imported(dir.path());
        library
            .conn
            .pragma_update(None, "user_version", CURRENT_SCHEMA_VERSION + 1)
            .unwrap();
        let path = library.path.clone();
        drop(library);
        assert!(preview_project(&path).is_err());
    }
}
