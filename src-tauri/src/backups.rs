use crate::db::{AppError, CURRENT_SCHEMA_VERSION};
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// SQLite 项目备份。
///
/// 备份与项目文件放在同一个目录：`项目.plotloom.backups/`；目录不可写时
/// 回退到 `%LOCALAPPDATA%\McKeeCreation\backups\<路径哈希>`。
/// 备份通过 `VACUUM INTO` 生成一致性快照，再 fsync + 原子 rename。
const DAY_MS: i64 = 24 * 60 * 60 * 1000;
const WEEK_MS: i64 = 7 * DAY_MS;

const DAILY_LIMIT: usize = 7;
const WEEKLY_LIMIT: usize = 4;
const PRE_MIGRATE_LIMIT: usize = 3;
const MANUAL_LIMIT: usize = 10;
const PRE_RESTORE_LIMIT: usize = 10;
const PRE_IMPORT_LIMIT: usize = 10;
const OTHER_LIMIT: usize = 10;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub file_name: String,
    pub path: String,
    /// 文件创建时间（Unix 毫秒）。
    pub created_at: i64,
    pub size_bytes: i64,
    pub kind: String,
    pub schema_version: i64,
    /// 只做轻量校验（application_id / schema 版本）；恢复时会做 quick_check。
    pub valid: bool,
}

pub fn create_backup(
    conn: &Connection,
    library_path: &Path,
    kind: &str,
) -> Result<BackupInfo, AppError> {
    validate_kind(kind)?;
    let dir = ensure_backup_directory(library_path)?;
    create_in_directory(conn, &dir, kind)
}

fn create_in_directory(conn: &Connection, dir: &Path, kind: &str) -> Result<BackupInfo, AppError> {
    let mut stamp = now_millis();
    let mut file_name = format!("backup-{stamp}-{kind}.plotloom");
    while dir.join(&file_name).exists() {
        stamp += 1;
        file_name = format!("backup-{stamp}-{kind}.plotloom");
    }
    let final_path = dir.join(&file_name);
    let temp_path = dir.join(format!(".backup-{}-{}.tmp", now_millis(), now_nanos()));

    let result = (|| -> Result<(), AppError> {
        vacuum_into(conn, &temp_path)
            .map_err(|error| AppError::Other(format!("VACUUM INTO 失败: {error}")))?;
        sync_file(&temp_path)
            .map_err(|error| AppError::Other(format!("备份文件 fsync 失败: {error}")))?;
        fs::rename(&temp_path, &final_path)
            .map_err(|error| AppError::Other(format!("备份文件重命名失败: {error}")))?;
        Ok(())
    })();

    if let Err(error) = result {
        let _ = fs::remove_file(&temp_path);
        return Err(error);
    }

    if let Err(error) = rotate_directory(dir) {
        log::warn!("备份轮转失败: {error}");
    }

    backup_info(&final_path)
}

pub fn list_backups(library_path: &Path) -> Result<Vec<BackupInfo>, AppError> {
    let mut all = Vec::new();
    for dir in existing_backup_directories(library_path) {
        all.extend(list_directory(&dir).unwrap_or_default());
    }
    all.sort_by_key(|backup| std::cmp::Reverse(backup.created_at));
    Ok(all)
}

pub fn maybe_startup_backup(conn: &Connection, library_path: &Path) -> Result<(), AppError> {
    let book_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM books WHERE deleted_at IS NULL",
        [],
        |row| row.get(0),
    )?;
    if book_count == 0 {
        return Ok(());
    }

    let backups = list_backups(library_path).unwrap_or_default();
    let now = now_millis();
    let last_of = |kind: &str| {
        backups
            .iter()
            .filter(|backup| backup.kind == kind)
            .map(|backup| backup.created_at)
            .max()
    };

    if last_of("daily").is_none_or(|last| now - last >= DAY_MS) {
        create_backup(conn, library_path, "daily")?;
    }

    // 首日不额外复制一份 weekly；项目积累一周后才开始保留周备份。
    let has_old_backup = backups
        .iter()
        .any(|backup| now - backup.created_at >= WEEK_MS);
    let needs_weekly = last_of("weekly")
        .map(|last| now - last >= WEEK_MS)
        .unwrap_or(has_old_backup);
    if needs_weekly {
        create_backup(conn, library_path, "weekly")?;
    }

    Ok(())
}

pub fn validate_backup_for_library(
    library_path: &Path,
    backup_path: &Path,
) -> Result<BackupInfo, AppError> {
    let canonical_backup = backup_path
        .canonicalize()
        .map_err(|_| AppError::Other("备份文件不存在".into()))?;
    let canonical_library = library_path
        .canonicalize()
        .map_err(|_| AppError::Other("当前项目文件不存在".into()))?;
    if canonical_backup == canonical_library {
        return Err(AppError::Other("不能把项目文件本身当作备份恢复".into()));
    }

    let allowed = existing_backup_directories(library_path)
        .into_iter()
        .filter_map(|dir| dir.canonicalize().ok())
        .collect::<Vec<_>>();
    let parent_ok = canonical_backup
        .parent()
        .is_some_and(|parent| allowed.iter().any(|dir| dir == parent));
    if !parent_ok {
        return Err(AppError::Other("只能恢复当前项目的备份目录中的文件".into()));
    }
    parse_backup_name(
        canonical_backup
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| AppError::Other("备份文件名无效".into()))?,
    )?;

    let conn = Connection::open_with_flags(&canonical_backup, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let application_id: i64 = conn.query_row("PRAGMA application_id", [], |row| row.get(0))?;
    if application_id != crate::db::LIBRARY_APPLICATION_ID {
        return Err(AppError::NotALibrary);
    }
    let schema_version: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if schema_version <= 0 || schema_version > CURRENT_SCHEMA_VERSION {
        return Err(AppError::Other(format!(
            "备份的数据库版本 {schema_version} 不受当前应用支持"
        )));
    }
    let check: String = conn.query_row("PRAGMA quick_check", [], |row| row.get(0))?;
    if check != "ok" {
        return Err(AppError::Other(format!("备份完整性检查失败: {check}")));
    }
    drop(conn);

    backup_info(&canonical_backup)
}

pub fn replace_with_backup(library_path: &Path, backup_path: &Path) -> Result<(), AppError> {
    let temp_path = library_path.with_file_name(format!(".mckee-restore-{}.tmp", now_nanos()));
    let result = (|| -> Result<(), AppError> {
        fs::copy(backup_path, &temp_path)?;
        sync_file(&temp_path)?;
        for suffix in ["-wal", "-shm", "-journal"] {
            let sidecar = PathBuf::from(format!("{}{suffix}", library_path.to_string_lossy()));
            if sidecar.exists() {
                fs::remove_file(&sidecar)?;
            }
        }
        fs::rename(&temp_path, library_path)?;
        Ok(())
    })();

    if result.is_err() {
        let _ = fs::remove_file(&temp_path);
    }
    result
}

fn sync_file(path: &Path) -> std::io::Result<()> {
    // Windows 的 FlushFileBuffers 需要可写句柄；只读 File 会在 sync_all 时
    // 返回 Access Denied。
    let file = OpenOptions::new().read(true).write(true).open(path)?;
    file.sync_all()
}

fn vacuum_into(conn: &Connection, target: &Path) -> Result<(), AppError> {
    if target.exists() {
        fs::remove_file(target)?;
    }
    let escaped = target.to_string_lossy().replace('\'', "''");
    conn.execute_batch(&format!("VACUUM INTO '{escaped}'"))?;
    Ok(())
}

fn validate_kind(kind: &str) -> Result<(), AppError> {
    match kind {
        "daily" | "weekly" | "manual" | "pre-restore" | "pre-import" | "pre-migrate" => Ok(()),
        other => Err(AppError::Other(format!("未知的备份类型: {other}"))),
    }
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn now_nanos() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0)
}

fn primary_backup_directory(library_path: &Path) -> PathBuf {
    PathBuf::from(format!("{}.backups", library_path.to_string_lossy()))
}

fn fallback_backup_directory(library_path: &Path) -> PathBuf {
    let mut hasher = Sha256::new();
    hasher.update(library_path.to_string_lossy().as_bytes());
    let hash = hasher
        .finalize()
        .iter()
        .take(8)
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    base.join("McKeeCreation").join("backups").join(hash)
}

fn existing_backup_directories(library_path: &Path) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    for dir in [
        primary_backup_directory(library_path),
        fallback_backup_directory(library_path),
    ] {
        if dir.is_dir() && !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    dirs
}

fn ensure_backup_directory(library_path: &Path) -> Result<PathBuf, AppError> {
    let primary = primary_backup_directory(library_path);
    if fs::create_dir_all(&primary).is_ok() && directory_writable(&primary) {
        return Ok(primary);
    }

    let fallback = fallback_backup_directory(library_path);
    fs::create_dir_all(&fallback)?;
    if directory_writable(&fallback) {
        Ok(fallback)
    } else {
        Err(AppError::Other(
            "项目目录和本地备份目录都不可写，无法创建备份".into(),
        ))
    }
}

fn directory_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".mckee-write-test-{}", now_nanos()));
    match OpenOptions::new().write(true).create_new(true).open(&probe) {
        Ok(file) => {
            drop(file);
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

fn parse_backup_name(file_name: &str) -> Result<(i64, String), AppError> {
    let rest = file_name
        .strip_prefix("backup-")
        .and_then(|value| value.strip_suffix(".plotloom"))
        .ok_or_else(|| AppError::Other(format!("不是备份文件名: {file_name}")))?;
    let (millis, kind) = rest
        .split_once('-')
        .ok_or_else(|| AppError::Other(format!("备份文件名缺少时间或类型: {file_name}")))?;
    let created_at = millis
        .parse::<i64>()
        .map_err(|_| AppError::Other(format!("备份时间无效: {file_name}")))?;
    validate_kind(kind)?;
    Ok((created_at, kind.to_string()))
}

fn list_directory(dir: &Path) -> Result<Vec<BackupInfo>, AppError> {
    let mut backups = Vec::new();
    for entry in fs::read_dir(dir)? {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(file_name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        if !file_name.starts_with("backup-") || !file_name.ends_with(".plotloom") {
            continue;
        }
        if let Ok(info) = backup_info(&path) {
            backups.push(info);
        }
    }
    Ok(backups)
}

fn backup_info(path: &Path) -> Result<BackupInfo, AppError> {
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| AppError::Other("备份文件名无效".into()))?
        .to_string();
    let (created_at, kind) = parse_backup_name(&file_name)?;
    let metadata = fs::metadata(path)?;
    let (schema_version, valid) = match read_schema_version(path) {
        Ok(version) => (version, version > 0 && version <= CURRENT_SCHEMA_VERSION),
        Err(_) => (0, false),
    };
    Ok(BackupInfo {
        file_name,
        path: path.to_string_lossy().into_owned(),
        created_at,
        size_bytes: metadata.len() as i64,
        kind,
        schema_version,
        valid,
    })
}

fn read_schema_version(path: &Path) -> Result<i64, AppError> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let application_id: i64 = conn.query_row("PRAGMA application_id", [], |row| row.get(0))?;
    if application_id != crate::db::LIBRARY_APPLICATION_ID {
        return Err(AppError::NotALibrary);
    }
    conn.pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(AppError::from)
}

fn rotation_limit(kind: &str) -> usize {
    match kind {
        "daily" => DAILY_LIMIT,
        "weekly" => WEEKLY_LIMIT,
        "pre-migrate" => PRE_MIGRATE_LIMIT,
        "pre-restore" => PRE_RESTORE_LIMIT,
        "pre-import" => PRE_IMPORT_LIMIT,
        "manual" => MANUAL_LIMIT,
        _ => OTHER_LIMIT,
    }
}

fn rotate_directory(dir: &Path) -> Result<(), AppError> {
    let backups = list_directory(dir)?;
    let mut by_kind: HashMap<String, Vec<BackupInfo>> = HashMap::new();
    for backup in backups {
        by_kind.entry(backup.kind.clone()).or_default().push(backup);
    }
    for (kind, mut entries) in by_kind {
        entries.sort_by_key(|backup| std::cmp::Reverse(backup.created_at));
        let limit = rotation_limit(&kind);
        for backup in entries.into_iter().skip(limit) {
            if let Err(error) = fs::remove_file(&backup.path) {
                log::warn!("无法删除旧备份 {}: {error}", backup.file_name);
            }
            let wal = format!("{}-wal", backup.path);
            let shm = format!("{}-shm", backup.path);
            let _ = fs::remove_file(wal);
            let _ = fs::remove_file(shm);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::open_library;
    use crate::documents::{DocumentWrite, save_documents};
    use crate::import::import_workspace;
    use crate::read::load_books;

    const FIXTURE: &str = include_str!("../tests/fixtures/workspace.json");

    fn imported(dir: &Path) -> crate::db::LibraryConnection {
        let json_path = dir.join("workspace.json");
        std::fs::write(&json_path, FIXTURE).unwrap();
        let library_path = dir.join("project.plotloom");
        let mut library = open_library(&library_path).unwrap();
        import_workspace(&mut library.conn, &json_path).unwrap();
        library
    }

    #[test]
    fn creates_lists_and_validates_a_backup() {
        let dir = tempfile::tempdir().unwrap();
        let library = imported(dir.path());
        maybe_startup_backup(&library.conn, &library.path).unwrap();
        let backups = list_backups(&library.path).unwrap();
        assert_eq!(
            backups
                .iter()
                .filter(|backup| backup.kind == "daily")
                .count(),
            1
        );
        assert!(backups.iter().all(|backup| backup.valid));
        assert!(
            backups
                .iter()
                .all(|backup| backup.schema_version == CURRENT_SCHEMA_VERSION)
        );
        assert!(backups.iter().all(|backup| backup.size_bytes > 0));

        // 24 小时内再次启动不会重复每日备份。
        maybe_startup_backup(&library.conn, &library.path).unwrap();
        assert_eq!(
            list_backups(&library.path)
                .unwrap()
                .iter()
                .filter(|backup| backup.kind == "daily")
                .count(),
            1
        );

        let info = validate_backup_for_library(&library.path, Path::new(&backups[0].path)).unwrap();
        assert_eq!(info.file_name, backups[0].file_name);
    }

    #[test]
    fn rejects_a_corrupt_backup() {
        let dir = tempfile::tempdir().unwrap();
        let library = imported(dir.path());
        let backup_dir = ensure_backup_directory(&library.path).unwrap();
        let fake = backup_dir.join(format!("backup-{}-manual.plotloom", now_millis()));
        fs::write(&fake, b"not a sqlite database").unwrap();
        assert!(validate_backup_for_library(&library.path, &fake).is_err());
    }

    #[test]
    fn rotates_daily_weekly_and_pre_migrate_backups() {
        let dir = tempfile::tempdir().unwrap();
        let library = imported(dir.path());
        let backup_dir = ensure_backup_directory(&library.path).unwrap();
        let seed = create_backup(&library.conn, &library.path, "manual").unwrap();
        let seed_path = PathBuf::from(&seed.path);
        let seed_bytes = fs::read(&seed_path).unwrap();

        let sides = [
            ("daily", DAILY_LIMIT + 2),
            ("weekly", WEEKLY_LIMIT + 2),
            ("pre-migrate", PRE_MIGRATE_LIMIT + 2),
        ];
        for (kind, count) in sides {
            for index in 0..count {
                let path = backup_dir.join(format!(
                    "backup-{}-{kind}.plotloom",
                    now_millis() - (index as i64 + 1) * 1000
                ));
                fs::write(&path, &seed_bytes).unwrap();
            }
        }
        rotate_directory(&backup_dir).unwrap();
        let remaining = list_directory(&backup_dir).unwrap();
        for (kind, limit) in [
            ("daily", DAILY_LIMIT),
            ("weekly", WEEKLY_LIMIT),
            ("pre-migrate", PRE_MIGRATE_LIMIT),
        ] {
            assert_eq!(
                remaining
                    .iter()
                    .filter(|backup| backup.kind == kind)
                    .count(),
                limit,
                "{kind}"
            );
        }
    }

    #[test]
    fn restores_a_backup_and_keeps_content() {
        let dir = tempfile::tempdir().unwrap();
        let library = imported(dir.path());
        let original = load_books(&library.conn).unwrap()[0].volumes[0].chapters[0]
            .text
            .clone();
        let backup = create_backup(&library.conn, &library.path, "manual").unwrap();
        let document = crate::documents::load_document_index(&library.conn)
            .unwrap()
            .into_iter()
            .find(|item| item.kind == "chapter_text")
            .unwrap();

        let mut library = library;
        save_documents(
            &mut library.conn,
            &[DocumentWrite {
                document_id: document.id,
                base_revision: document.revision,
                content: "备份之后的改动".into(),
                content_revision: None,
            }],
        )
        .unwrap();
        assert_eq!(
            load_books(&library.conn).unwrap()[0].volumes[0].chapters[0].text,
            "备份之后的改动"
        );
        crate::db::checkpoint(&library.conn).unwrap();
        let library_path = library.path.clone();
        drop(library);

        let current = open_library(&library_path).unwrap();
        let pre_restore = create_backup(&current.conn, &library_path, "pre-restore").unwrap();
        crate::db::checkpoint(&current.conn).unwrap();
        drop(current);

        replace_with_backup(&library_path, Path::new(&backup.path)).unwrap();
        let restored = open_library(&library_path).unwrap();
        assert_eq!(
            load_books(&restored.conn).unwrap()[0].volumes[0].chapters[0].text,
            original
        );
        assert!(Path::new(&pre_restore.path).exists());
        assert_eq!(
            load_books(&restored.conn).unwrap()[0].volumes[0].chapters[0].text,
            original
        );
    }
}
