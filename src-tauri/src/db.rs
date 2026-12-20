use rusqlite::{Connection, OpenFlags, params};
use rusqlite_migration::{M, Migrations};
use serde::Serialize;
use std::fs::{File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use thiserror::Error;

// "MCKE" in ASCII, used to reject arbitrary SQLite databases.
pub(crate) const LIBRARY_APPLICATION_ID: i64 = 0x4D43_4B45;
const CURRENT_FORMAT_VERSION: i64 = 1;
/// rusqlite_migration 的 user_version。新增迁移时同步递增。
pub(crate) const CURRENT_SCHEMA_VERSION: i64 = 7;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("文件操作失败: {0}")]
    Io(#[from] io::Error),
    #[error("数据库操作失败: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("数据库迁移失败: {0}")]
    Migration(String),
    #[error("JSON 格式错误: {0}")]
    Json(String),
    #[error("项目文件已被另一个麦基创作窗口占用")]
    Locked,
    #[error("不是有效的麦基创作项目文件")]
    NotALibrary,
    #[error("当前已有打开的项目: {0}")]
    AlreadyOpen(String),
    #[error("内容已在别处修改: {0}")]
    Conflict(String),
    #[error("{0}")]
    Other(String),
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        let code = match self {
            AppError::Io(_) => "io",
            AppError::Sqlite(_) => "sqlite",
            AppError::Migration(_) => "migration",
            AppError::Json(_) => "json",
            AppError::Locked => "locked",
            AppError::NotALibrary => "not-a-library",
            AppError::AlreadyOpen(_) => "already-open",
            AppError::Conflict(_) => "conflict",
            AppError::Other(_) => "other",
        };
        (code, self.to_string()).serialize(serializer)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySummary {
    pub path: String,
    pub book_count: i64,
    pub format_version: i64,
    /// 上次会话没有走正常关闭流程（进程被结束、崩溃等）。
    pub unclean_shutdown: bool,
    /// 上次会话开始时间（Unix 秒）。
    pub previous_session_at: Option<i64>,
    /// 本次打开是否创建了新文件（之前不存在）。
    pub created_new_file: bool,
}

pub struct LibraryConnection {
    pub conn: Connection,
    pub path: PathBuf,
    _lock_file: File,
    _session: SessionMarker,
    unclean_shutdown: bool,
    previous_session_at: Option<i64>,
    created_new_file: bool,
}

/// 正常释放连接时删除会话标记；进程被强制结束时标记会留下。
struct SessionMarker {
    path: PathBuf,
}

impl Drop for SessionMarker {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

fn session_marker_path(path: &Path) -> PathBuf {
    PathBuf::from(format!("{}.session", path.to_string_lossy()))
}

impl LibraryConnection {
    pub fn summary(&self) -> Result<LibrarySummary, AppError> {
        let book_count = self
            .conn
            .query_row(
                "SELECT COUNT(*) FROM books WHERE deleted_at IS NULL",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap_or(0);
        let format_version = self
            .conn
            .query_row(
                "SELECT format_version FROM library_meta WHERE id = 1",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap_or(CURRENT_FORMAT_VERSION);
        Ok(LibrarySummary {
            path: self.path.to_string_lossy().into_owned(),
            book_count,
            format_version,
            unclean_shutdown: self.unclean_shutdown,
            previous_session_at: self.previous_session_at,
            created_new_file: self.created_new_file,
        })
    }
}

pub fn open_library(path: &Path) -> Result<LibraryConnection, AppError> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent)?;
    }

    let created_new_file = !path.exists();
    let lock_path = PathBuf::from(format!("{}.lock", path.to_string_lossy()));
    let lock_file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(&lock_path)?;
    lock_file.try_lock().map_err(|_| AppError::Locked)?;

    let mut conn = Connection::open(path)?;
    conn.pragma_update(None, "foreign_keys", true)?;
    conn.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()))?;
    conn.pragma_update(None, "synchronous", "FULL")?;
    conn.pragma_update(None, "temp_store", "MEMORY")?;
    conn.busy_timeout(std::time::Duration::from_millis(5000))?;

    let application_id = conn.query_row("PRAGMA application_id", [], |row| row.get::<_, i64>(0))?;
    if application_id != 0 && application_id != LIBRARY_APPLICATION_ID {
        return Err(AppError::NotALibrary);
    }
    if application_id == 0 {
        let existing_objects: i64 = conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name <> 'sqlite_sequence'",
            [],
            |row| row.get(0),
        )?;
        if existing_objects > 0 {
            return Err(AppError::NotALibrary);
        }
        conn.pragma_update(None, "application_id", LIBRARY_APPLICATION_ID)?;
    }

    let user_version: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if user_version > CURRENT_SCHEMA_VERSION {
        return Err(AppError::Migration(format!(
            "项目数据库版本 {user_version} 高于当前应用支持的 {CURRENT_SCHEMA_VERSION}，请升级麦基创作"
        )));
    }
    if application_id == LIBRARY_APPLICATION_ID
        && user_version > 0
        && user_version < CURRENT_SCHEMA_VERSION
    {
        crate::backups::create_backup(&conn, path, "pre-migrate")
            .map_err(|error| AppError::Migration(format!("数据库迁移前备份失败: {error}")))?;
    }

    let migrations = Migrations::new(vec![
        M::up(include_str!("../migrations/0001_initial.sql")),
        M::up(include_str!("../migrations/0002_search.sql")),
        M::up(include_str!("../migrations/0003_trash.sql")),
        M::up(include_str!("../migrations/0004_structure_hash.sql")),
        M::up(include_str!("../migrations/0005_scene_hash.sql")),
        M::up(include_str!("../migrations/0006_scene_commands.sql")),
        M::up(include_str!("../migrations/0007_structure_hash_list.sql")),
    ]);
    migrations
        .to_latest(&mut conn)
        .map_err(|error| AppError::Migration(error.to_string()))?;

    let format_version: i64 = conn.query_row(
        "SELECT format_version FROM library_meta WHERE id = 1",
        [],
        |row| row.get(0),
    )?;
    if format_version > CURRENT_FORMAT_VERSION {
        return Err(AppError::Migration(format!(
            "项目格式版本 {format_version} 高于当前应用支持的 {CURRENT_FORMAT_VERSION}，请升级麦基创作"
        )));
    }

    let _ = conn.execute(
        "UPDATE library_meta SET updated_at = unixepoch() WHERE id = 1",
        params![],
    );

    // 会话标记放在项目文件旁，而不是数据库里：备份/恢复不会带上它，
    // 进程被强制结束时标记会遗留，下次打开即可提示异常退出。
    let session_marker = session_marker_path(path);
    let previous_marker = std::fs::read_to_string(&session_marker).ok();
    let unclean_shutdown = previous_marker.is_some();
    let previous_session_at = previous_marker
        .as_deref()
        .and_then(|text| text.trim().parse::<i64>().ok());
    let opened_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0);
    if let Err(error) = std::fs::write(&session_marker, opened_at.to_string()) {
        log::warn!("无法写入会话标记 {}: {error}", session_marker.display());
    }

    Ok(LibraryConnection {
        conn,
        path: path.to_path_buf(),
        _lock_file: lock_file,
        _session: SessionMarker {
            path: session_marker,
        },
        unclean_shutdown,
        previous_session_at,
        created_new_file,
    })
}

pub fn checkpoint(conn: &Connection) -> Result<(), AppError> {
    conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))?;
    Ok(())
}

/// 导入失败后清理本次新建的空项目文件（以及 sidecar / 空备份目录）。
/// 只删除有效麦基项目且 books 为空；非空或无法确认时保留。
pub fn discard_empty_project(path: &Path) -> Result<bool, AppError> {
    if !path.exists() {
        return Ok(false);
    }
    let lock_path = PathBuf::from(format!("{}.lock", path.to_string_lossy()));
    let lock_file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(&lock_path)?;
    lock_file.try_lock().map_err(|_| AppError::Locked)?;

    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let application_id: i64 = conn.query_row("PRAGMA application_id", [], |row| row.get(0))?;
    if application_id != LIBRARY_APPLICATION_ID {
        return Err(AppError::NotALibrary);
    }
    let books: i64 = conn.query_row("SELECT COUNT(*) FROM books", [], |row| row.get(0))?;
    if books > 0 {
        return Err(AppError::Other(format!(
            "项目不是空书库，已保留: {}",
            path.display()
        )));
    }
    drop(conn);

    std::fs::remove_file(path)?;
    for suffix in ["-wal", "-shm", "-journal"] {
        let _ = std::fs::remove_file(PathBuf::from(format!("{}{suffix}", path.to_string_lossy())));
    }
    let _ = std::fs::remove_file(session_marker_path(path));
    drop(lock_file);
    let _ = std::fs::remove_file(&lock_path);
    let _ = std::fs::remove_dir_all(PathBuf::from(format!("{}.backups", path.to_string_lossy())));
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_path(name: &str) -> PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("mckee-{name}-{nonce}.plotloom"))
    }

    #[test]
    fn clean_close_removes_session_marker() {
        let path = temp_path("session-clean");
        let library = open_library(&path).unwrap();
        let marker = session_marker_path(&path);
        assert!(marker.exists());
        assert!(!library.summary().unwrap().unclean_shutdown);
        drop(library);
        assert!(!marker.exists());

        let library = open_library(&path).unwrap();
        let summary = library.summary().unwrap();
        assert!(!summary.unclean_shutdown);
        assert_eq!(summary.previous_session_at, None);
        drop(library);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(PathBuf::from(format!("{}.lock", path.display())));
        let _ = std::fs::remove_file(PathBuf::from(format!("{}-wal", path.display())));
        let _ = std::fs::remove_file(PathBuf::from(format!("{}-shm", path.display())));
    }

    #[test]
    fn migrates_v3_libraries_to_current_schema() {
        let path = temp_path("v3-to-v7");
        {
            let mut conn = Connection::open(&path).unwrap();
            conn.pragma_update(None, "application_id", LIBRARY_APPLICATION_ID)
                .unwrap();
            let migrations = Migrations::new(vec![
                M::up(include_str!("../migrations/0001_initial.sql")),
                M::up(include_str!("../migrations/0002_search.sql")),
                M::up(include_str!("../migrations/0003_trash.sql")),
            ]);
            migrations.to_latest(&mut conn).unwrap();
            conn.execute_batch(
                "INSERT INTO books (id, title, created_at, updated_at)
                   VALUES ('book-v3', 'V3 书', unixepoch(), unixepoch());
                 INSERT INTO volumes
                   (id, book_id, title, order_index, created_at, updated_at)
                   VALUES ('vol-v3', 'book-v3', '第一卷', 1, unixepoch(), unixepoch());",
            )
            .unwrap();
        }

        let library = open_library(&path).unwrap();
        let user_version: i64 = library
            .conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(user_version, CURRENT_SCHEMA_VERSION);
        let book_has_hash: i64 = library
            .conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('books')
                 WHERE name = 'entities_hash'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let volume_has_hash: i64 = library
            .conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('volumes')
                 WHERE name = 'structure_hash'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let scene_has_hash: i64 = library
            .conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('scenes')
                 WHERE name = 'structure_hash'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let chapter_has_hash: i64 = library
            .conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('chapters')
                 WHERE name = 'structure_hash'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let container_has_hash: i64 = library
            .conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('volumes')
                 WHERE name = 'container_hash'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(book_has_hash, 1);
        assert_eq!(volume_has_hash, 1);
        assert_eq!(scene_has_hash, 1);
        assert_eq!(chapter_has_hash, 1);
        assert_eq!(container_has_hash, 1);
        assert_eq!(
            library
                .conn
                .query_row("SELECT title FROM books WHERE id = 'book-v3'", [], |row| {
                    row.get::<_, String>(0)
                })
                .unwrap(),
            "V3 书"
        );

        drop(library);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(PathBuf::from(format!("{}.lock", path.display())));
        let _ = std::fs::remove_file(PathBuf::from(format!("{}-wal", path.display())));
        let _ = std::fs::remove_file(PathBuf::from(format!("{}-shm", path.display())));
        let _ = std::fs::remove_dir_all(PathBuf::from(format!("{}.backups", path.display())));
    }

    #[test]
    fn migrates_v6_and_clears_only_volume_structure_hash() {
        let path = temp_path("v6-to-v7");
        {
            let mut conn = Connection::open(&path).unwrap();
            conn.pragma_update(None, "application_id", LIBRARY_APPLICATION_ID)
                .unwrap();
            let migrations = Migrations::new(vec![
                M::up(include_str!("../migrations/0001_initial.sql")),
                M::up(include_str!("../migrations/0002_search.sql")),
                M::up(include_str!("../migrations/0003_trash.sql")),
                M::up(include_str!("../migrations/0004_structure_hash.sql")),
                M::up(include_str!("../migrations/0005_scene_hash.sql")),
                M::up(include_str!("../migrations/0006_scene_commands.sql")),
            ]);
            migrations.to_latest(&mut conn).unwrap();
            conn.execute_batch(
                "INSERT INTO books (id, title, created_at, updated_at)
                   VALUES ('book-v6', 'V6 书', unixepoch(), unixepoch());
                 INSERT INTO volumes
                   (id, book_id, title, order_index, structure_hash,
                    container_hash, created_at, updated_at)
                   VALUES ('vol-v6', 'book-v6', '第一卷', 1,
                           'old-structure', 'keep-container',
                           unixepoch(), unixepoch());",
            )
            .unwrap();
        }

        let library = open_library(&path).unwrap();
        let user_version: i64 = library
            .conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(user_version, CURRENT_SCHEMA_VERSION);
        let (structure, container): (String, String) = library
            .conn
            .query_row(
                "SELECT structure_hash, container_hash FROM volumes WHERE id = 'vol-v6'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert!(structure.is_empty(), "v7 应清空旧卷结构哈希");
        assert_eq!(container, "keep-container", "容器哈希语义未变，应保留");

        drop(library);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(PathBuf::from(format!("{}.lock", path.display())));
        let _ = std::fs::remove_file(PathBuf::from(format!("{}-wal", path.display())));
        let _ = std::fs::remove_file(PathBuf::from(format!("{}-shm", path.display())));
        let _ = std::fs::remove_dir_all(PathBuf::from(format!("{}.backups", path.display())));
    }

    #[test]
    fn reports_whether_the_file_was_created() {
        let path = temp_path("created-flag");
        let library = open_library(&path).unwrap();
        assert!(library.summary().unwrap().created_new_file);
        drop(library);

        let library = open_library(&path).unwrap();
        assert!(!library.summary().unwrap().created_new_file);
        drop(library);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(PathBuf::from(format!("{}.lock", path.display())));
        let _ = std::fs::remove_file(PathBuf::from(format!("{}-wal", path.display())));
        let _ = std::fs::remove_file(PathBuf::from(format!("{}-shm", path.display())));
    }

    #[test]
    fn discards_only_empty_projects() {
        let empty = temp_path("discard-empty");
        drop(open_library(&empty).unwrap());
        assert!(discard_empty_project(&empty).unwrap());
        assert!(!empty.exists());
        assert!(!session_marker_path(&empty).exists());
        assert!(!PathBuf::from(format!("{}.lock", empty.display())).exists());

        let used = temp_path("discard-used");
        let library = open_library(&used).unwrap();
        library
            .conn
            .execute(
                "INSERT INTO books (id, title, created_at, updated_at)
                 VALUES ('book-1', '非空项目', 0, 0)",
                [],
            )
            .unwrap();
        drop(library);
        assert!(discard_empty_project(&used).is_err());
        assert!(used.exists());
        let _ = std::fs::remove_file(&used);
        let _ = std::fs::remove_file(PathBuf::from(format!("{}.lock", used.display())));
        let _ = std::fs::remove_file(PathBuf::from(format!("{}-wal", used.display())));
        let _ = std::fs::remove_file(PathBuf::from(format!("{}-shm", used.display())));
        let _ = std::fs::remove_file(session_marker_path(&used));
    }

    #[test]
    fn reports_unclean_shutdown_from_leftover_marker() {
        let path = temp_path("session-crash");
        drop(open_library(&path).unwrap());
        let marker = session_marker_path(&path);
        assert!(!marker.exists());
        std::fs::write(&marker, "123456").unwrap();

        let library = open_library(&path).unwrap();
        let summary = library.summary().unwrap();
        assert!(summary.unclean_shutdown);
        assert_eq!(summary.previous_session_at, Some(123456));
        drop(library);
        assert!(!marker.exists());
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(PathBuf::from(format!("{}.lock", path.display())));
        let _ = std::fs::remove_file(PathBuf::from(format!("{}-wal", path.display())));
        let _ = std::fs::remove_file(PathBuf::from(format!("{}-shm", path.display())));
    }

    #[test]
    fn second_open_is_locked() {
        let path = temp_path("lock");
        let first = open_library(&path).unwrap();
        assert!(matches!(open_library(&path), Err(AppError::Locked)));
        drop(first);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(PathBuf::from(format!("{}.lock", path.display())));
        let _ = std::fs::remove_file(PathBuf::from(format!("{}-wal", path.display())));
        let _ = std::fs::remove_file(PathBuf::from(format!("{}-shm", path.display())));
    }

    #[test]
    fn creates_and_migrates_a_new_library() {
        let path = temp_path("new");
        let library = open_library(&path).unwrap();
        let summary = library.summary().unwrap();
        assert_eq!(summary.book_count, 0);
        assert_eq!(summary.format_version, 1);
        let tables: i64 = library
            .conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('books','scenes','documents','memberships')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(tables, 4);
        drop(library);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(PathBuf::from(format!("{}.lock", path.display())));
        let _ = std::fs::remove_file(PathBuf::from(format!("{}-wal", path.display())));
        let _ = std::fs::remove_file(PathBuf::from(format!("{}-shm", path.display())));
    }

    #[test]
    fn migrates_a_v1_library_and_creates_a_pre_migrate_backup() {
        let path = temp_path("migrate-v1");
        {
            let mut conn = Connection::open(&path).unwrap();
            conn.pragma_update(None, "application_id", LIBRARY_APPLICATION_ID)
                .unwrap();
            let migrations =
                Migrations::new(vec![M::up(include_str!("../migrations/0001_initial.sql"))]);
            migrations.to_latest(&mut conn).unwrap();
            conn.execute_batch(
                "INSERT INTO books (id, title, subtitle, genre, target_words, created_at, updated_at)
                 VALUES ('book-v1', 'V1 书', '', '', 1000, unixepoch(), unixepoch());
                 INSERT INTO documents
                   (id, book_id, kind, owner_id, content, content_format,
                    word_count, revision, content_hash, created_at, updated_at)
                 VALUES ('doc-v1', 'book-v1', 'book_outline', 'book-v1',
                         '迁移前的搜索索引内容', 'markdown', 10, 1, '', unixepoch(), unixepoch());",
            )
            .unwrap();
        }

        let library = open_library(&path).unwrap();
        let user_version: i64 = library
            .conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(user_version, CURRENT_SCHEMA_VERSION);
        let fts: i64 = library
            .conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'documents_fts'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(fts, 1);
        let backups = crate::backups::list_backups(&path).unwrap();
        assert!(backups.iter().any(|backup| backup.kind == "pre-migrate"));
        let hits = crate::search::search_documents(&library.conn, "搜索索引内容", 10).unwrap();
        assert!(hits.iter().any(|hit| hit.document_id == "doc-v1"));

        drop(library);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(PathBuf::from(format!("{}.lock", path.display())));
        let _ = std::fs::remove_file(PathBuf::from(format!("{}-wal", path.display())));
        let _ = std::fs::remove_file(PathBuf::from(format!("{}-shm", path.display())));
        let _ = std::fs::remove_dir_all(PathBuf::from(format!("{}.backups", path.display())));
    }

    #[test]
    fn rejects_an_unrelated_sqlite_file() {
        let path = temp_path("foreign");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("CREATE TABLE unrelated (id INTEGER);")
            .unwrap();
        drop(conn);
        assert!(matches!(open_library(&path), Err(AppError::NotALibrary)));
        let _ = std::fs::remove_file(&path);
    }
}
