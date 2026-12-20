use crate::db::AppError;
use rusqlite::{Connection, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

const WORKSPACE_FORMAT: &str = "mckee-creation";
const CURRENT_FORMAT_VERSION: i64 = 1;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    pub legacy: bool,
    pub book_count: i64,
    pub volume_count: i64,
    pub scene_count: i64,
    pub chapter_count: i64,
    pub document_count: i64,
    pub character_count: i64,
    pub location_count: i64,
    pub event_count: i64,
    pub organization_count: i64,
    pub membership_count: i64,
    pub relation_count: i64,
    pub connection_count: i64,
    pub warnings: Vec<String>,
}

impl ImportReport {
    fn new(legacy: bool) -> Self {
        Self {
            legacy,
            book_count: 0,
            volume_count: 0,
            scene_count: 0,
            chapter_count: 0,
            document_count: 0,
            character_count: 0,
            location_count: 0,
            event_count: 0,
            organization_count: 0,
            membership_count: 0,
            relation_count: 0,
            connection_count: 0,
            warnings: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyWorkspaceEnvelope {
    #[serde(default)]
    format: String,
    #[serde(default)]
    format_version: i64,
    #[serde(default)]
    books: Vec<LegacyBook>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyBook {
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    subtitle: String,
    #[serde(default)]
    genre: String,
    #[serde(default)]
    target_words: i64,
    #[serde(default)]
    protagonist_id: Option<String>,
    #[serde(default)]
    book_outline: String,
    #[serde(default)]
    volumes: Vec<LegacyVolume>,
    #[serde(default)]
    characters: Vec<LegacyCharacter>,
    #[serde(default)]
    locations: Vec<LegacyLocation>,
    #[serde(default)]
    events: Vec<LegacyEvent>,
    #[serde(default)]
    connections: Vec<LegacyConnection>,
    #[serde(default)]
    organizations: Vec<LegacyOrganization>,
    #[serde(default)]
    memberships: Vec<LegacyMembership>,
    #[serde(default)]
    character_relations: Vec<LegacyRelation>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyVolume {
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    order: i64,
    #[serde(default)]
    main_conflict: String,
    #[serde(default)]
    volume_outline: String,
    #[serde(default)]
    acts: Vec<LegacyAct>,
    #[serde(default)]
    sublines: Vec<LegacyLine>,
    #[serde(default)]
    free_zone: Option<LegacyFreeZone>,
    #[serde(default)]
    scenes: Vec<LegacyScene>,
    #[serde(default)]
    chapters: Vec<LegacyChapter>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyAct {
    id: String,
    #[serde(default)]
    #[allow(dead_code)]
    line_id: Option<String>,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    summary: String,
    #[serde(default)]
    entry: String,
    #[serde(default)]
    exit: String,
    #[serde(default)]
    turning_point: String,
    #[serde(default)]
    target_words: i64,
    #[serde(default)]
    segments: Vec<LegacySegment>,
    #[serde(default)]
    scene_ids: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacySegment {
    id: String,
    #[serde(default)]
    #[allow(dead_code)]
    act_id: String,
    #[serde(default)]
    index: i64,
    #[serde(default)]
    title: String,
    #[serde(default)]
    beat: String,
    #[serde(default)]
    pace: String,
    #[serde(default)]
    #[allow(dead_code)]
    scene_ids: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyLine {
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    color: String,
    #[serde(default)]
    theme: String,
    #[serde(default)]
    parent_id: Option<String>,
    #[serde(default)]
    start_before_main: bool,
    #[serde(default)]
    recall_scene_id: Option<String>,
    #[serde(default)]
    start_note: String,
    #[serde(default)]
    acts: Vec<LegacyAct>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyFreeZone {
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    note: String,
    #[serde(default)]
    position: i64,
    #[serde(default)]
    #[allow(dead_code)]
    scene_ids: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyScene {
    id: String,
    #[serde(default)]
    #[allow(dead_code)]
    volume_id: String,
    container: LegacyContainer,
    #[serde(default)]
    order: i64,
    #[serde(default)]
    title: String,
    #[serde(default)]
    location_id: Option<String>,
    #[serde(default)]
    story_time: String,
    #[serde(default)]
    character_ids: Vec<String>,
    #[serde(default)]
    outline_versions: Vec<LegacyOutlineVersion>,
    #[serde(default)]
    active_outline_version_id: String,
    #[serde(default)]
    draft: String,
    #[serde(default)]
    draft_based_on_outline_version_id: Option<String>,
    #[serde(default)]
    draft_based_on_revision: Option<i64>,
    #[serde(default)]
    status: String,
    #[serde(default)]
    sub_act_ids: Vec<String>,
    #[serde(default)]
    notes: String,
    #[serde(default)]
    stale_body: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyContainer {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    segment_id: Option<String>,
    #[serde(default)]
    free_zone_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyOutlineVersion {
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    text: String,
    #[serde(default = "default_revision")]
    revision: i64,
    #[serde(default)]
    created_at: i64,
    #[serde(default)]
    updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyChapter {
    id: String,
    #[serde(default)]
    #[allow(dead_code)]
    volume_id: String,
    #[serde(default)]
    index: i64,
    #[serde(default)]
    title: String,
    #[serde(default)]
    text: String,
    #[serde(default)]
    target_words: i64,
    #[serde(default)]
    status: String,
    #[serde(default)]
    mappings: Vec<LegacyMapping>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyMapping {
    id: String,
    #[serde(default)]
    scene_id: String,
    #[serde(default)]
    coverage: String,
    #[serde(default)]
    note: String,
    #[serde(default)]
    words: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyCharacter {
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    role: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    arc: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyLocation {
    id: String,
    #[serde(default)]
    name: String,
    #[serde(rename = "type", default)]
    kind: String,
    #[serde(default)]
    description: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyEvent {
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    time: String,
    #[serde(default)]
    location_id: Option<String>,
    #[serde(default)]
    character_ids: Vec<String>,
    #[serde(default)]
    scene_id: Option<String>,
    #[serde(default)]
    note: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyConnection {
    id: String,
    #[serde(default)]
    from_type: String,
    #[serde(default)]
    from_id: String,
    #[serde(default)]
    to_type: String,
    #[serde(default)]
    to_id: String,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    note: String,
    #[serde(default)]
    fulfilled: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyOrganization {
    id: String,
    #[serde(default)]
    name: String,
    #[serde(rename = "type", default)]
    kind: String,
    #[serde(default)]
    description: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyMembership {
    id: String,
    #[serde(default)]
    character_id: String,
    #[serde(default)]
    organization_id: String,
    #[serde(default)]
    role: String,
    #[serde(default)]
    from_volume_id: String,
    #[serde(default)]
    to_volume_id: Option<String>,
    #[serde(default)]
    note: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyRelation {
    id: String,
    #[serde(default)]
    from_character_id: String,
    #[serde(default)]
    to_character_id: String,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    direction: String,
    #[serde(default)]
    from_volume_id: String,
    #[serde(default)]
    to_volume_id: Option<String>,
    #[serde(default)]
    note: String,
}

fn default_revision() -> i64 {
    1
}

#[derive(Debug)]
struct ParsedWorkspace {
    books: Vec<LegacyBook>,
    legacy: bool,
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

fn to_seconds(value: i64) -> i64 {
    if value > 10_000_000_000 {
        value / 1000
    } else {
        value
    }
}

pub(crate) fn word_count(text: &str) -> i64 {
    text.chars()
        .filter(|character| !character.is_whitespace())
        .count() as i64
}

pub(crate) fn content_hash(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportReport {
    pub path: String,
    pub bytes: i64,
    pub book_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextExportReport {
    pub path: String,
    pub bytes: i64,
}

fn write_file_atomic(path: &Path, contents: &str) -> Result<(), AppError> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)?;
    }
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let temp_path = path.with_file_name(format!(".mckee-export-{nonce}.tmp"));
    let result = (|| -> Result<(), AppError> {
        fs::write(&temp_path, contents)?;
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&temp_path)?;
        file.sync_all()?;
        fs::rename(&temp_path, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp_path);
    }
    result
}

/// 导出任意文本报告（如恢复演练 JSON），只做原子写入，不校验业务格式。
pub fn export_text_file(path: &Path, contents: &str) -> Result<TextExportReport, AppError> {
    write_file_atomic(path, contents)?;
    Ok(TextExportReport {
        path: path.to_string_lossy().into_owned(),
        bytes: contents.len() as i64,
    })
}

/// 把前端序列化好的工作区 JSON 原子写入指定路径，供救援导出使用。
/// 写入前校验 JSON；文件先写临时文件、fsync、再 rename。
pub fn export_workspace_file(path: &Path, contents: &str) -> Result<ExportReport, AppError> {
    let value: Value = serde_json::from_str(contents)
        .map_err(|error| AppError::Json(format!("导出内容不是有效 JSON: {error}")))?;
    let book_count = if let Some(array) = value.as_array() {
        array.len() as i64
    } else {
        if let Some(format) = value.get("format").and_then(Value::as_str)
            && !format.is_empty()
            && format != WORKSPACE_FORMAT
        {
            return Err(AppError::Other(format!("不支持的工作区格式: {format}")));
        }
        if let Some(version) = value.get("formatVersion").and_then(Value::as_i64)
            && version > CURRENT_FORMAT_VERSION
        {
            return Err(AppError::Other(format!(
                "工作区格式版本 {version} 高于当前支持的 {CURRENT_FORMAT_VERSION}"
            )));
        }
        value
            .get("books")
            .and_then(Value::as_array)
            .map(|books| books.len() as i64)
            .ok_or_else(|| AppError::Json("导出内容缺少 books 数组".into()))?
    };

    write_file_atomic(path, contents)?;

    Ok(ExportReport {
        path: path.to_string_lossy().into_owned(),
        bytes: contents.len() as i64,
        book_count,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDiagnostics {
    pub ok: bool,
    pub path: String,
    pub exists: bool,
    pub bytes: i64,
    pub json_valid: bool,
    pub format: Option<String>,
    pub format_version: Option<i64>,
    pub legacy: bool,
    pub books_is_array: bool,
    pub book_count: i64,
    pub volume_count: i64,
    pub scene_count: i64,
    pub chapter_count: i64,
    pub document_count: i64,
    pub warnings: Vec<String>,
    pub error: Option<String>,
    pub hint: Option<String>,
}

/// 导入前诊断：不写库，只检查文件、JSON、格式与 dry-run 计数。
pub fn diagnose_workspace(path: &Path) -> WorkspaceDiagnostics {
    let mut diagnostics = WorkspaceDiagnostics {
        ok: false,
        path: path.to_string_lossy().into_owned(),
        exists: path.exists(),
        bytes: 0,
        json_valid: false,
        format: None,
        format_version: None,
        legacy: false,
        books_is_array: false,
        book_count: 0,
        volume_count: 0,
        scene_count: 0,
        chapter_count: 0,
        document_count: 0,
        warnings: Vec::new(),
        error: None,
        hint: None,
    };

    let Some(metadata) = fs::metadata(path).ok() else {
        diagnostics.error = Some("文件不存在或不可访问".into());
        diagnostics.hint = Some("确认路径、文件和权限后重试。".into());
        return diagnostics;
    };
    diagnostics.bytes = metadata.len() as i64;

    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) => {
            diagnostics.error = Some(format!("读取文件失败: {error}"));
            diagnostics.hint = Some("确认文件未被其他程序锁定，并以 UTF-8 保存。".into());
            return diagnostics;
        }
    };
    let value: Value = match serde_json::from_str(&text) {
        Ok(value) => value,
        Err(error) => {
            diagnostics.error = Some(format!("JSON 解析失败: {error}"));
            diagnostics.hint = Some("文件可能被截断或不是 JSON；可从浏览器原型重新导出。".into());
            return diagnostics;
        }
    };
    diagnostics.json_valid = true;
    diagnostics.legacy = value.is_array();

    let books_value = if value.is_array() {
        Some(&value)
    } else {
        diagnostics.format = value
            .get("format")
            .and_then(Value::as_str)
            .filter(|format| !format.is_empty())
            .map(str::to_string);
        diagnostics.format_version = value
            .get("formatVersion")
            .or_else(|| value.get("format_version"))
            .and_then(Value::as_i64);
        value.get("books")
    };
    diagnostics.books_is_array = books_value.map(Value::is_array).unwrap_or(false);
    diagnostics.book_count = books_value
        .and_then(Value::as_array)
        .map(|books| books.len() as i64)
        .unwrap_or(0);

    if let Some(format) = diagnostics.format.as_deref()
        && format != WORKSPACE_FORMAT
    {
        diagnostics.error = Some(format!("不支持的工作区格式: {format}"));
        diagnostics.hint = Some("请选择麦基创作导出的工作区 JSON。".into());
        return diagnostics;
    }
    if let Some(version) = diagnostics.format_version
        && version > CURRENT_FORMAT_VERSION
    {
        diagnostics.error = Some(format!(
            "工作区格式版本 {version} 高于当前支持的 {CURRENT_FORMAT_VERSION}"
        ));
        diagnostics.hint = Some("升级麦基创作后再导入这个文件。".into());
        return diagnostics;
    }
    if !diagnostics.books_is_array {
        diagnostics.error = Some("工作区缺少有效的 books 数组".into());
        diagnostics.hint = Some("文件结构不完整，或不是麦基创作工作区。".into());
        return diagnostics;
    }

    match preview_workspace_import(path) {
        Ok(report) => {
            diagnostics.ok = true;
            diagnostics.book_count = report.book_count;
            diagnostics.volume_count = report.volume_count;
            diagnostics.scene_count = report.scene_count;
            diagnostics.chapter_count = report.chapter_count;
            diagnostics.document_count = report.document_count;
            diagnostics.warnings = report.warnings;
            diagnostics.legacy = report.legacy;
            if !diagnostics.warnings.is_empty() {
                diagnostics.hint = Some("部分引用已跳过；导入前请确认 dry-run 警告。".into());
            }
        }
        Err(error) => {
            diagnostics.error = Some(error.to_string());
            diagnostics.hint =
                Some("JSON 结构可读但无法规范化导入，请检查场景容器与映射引用。".into());
        }
    }
    diagnostics
}

fn parse_workspace(path: &Path) -> Result<ParsedWorkspace, AppError> {
    let text = fs::read_to_string(path)?;
    let value: Value =
        serde_json::from_str(&text).map_err(|error| AppError::Json(error.to_string()))?;
    if value.is_array() {
        let books: Vec<LegacyBook> =
            serde_json::from_value(value).map_err(|error| AppError::Json(error.to_string()))?;
        return Ok(ParsedWorkspace {
            books,
            legacy: true,
        });
    }
    let envelope: LegacyWorkspaceEnvelope =
        serde_json::from_value(value).map_err(|error| AppError::Json(error.to_string()))?;
    if !envelope.format.is_empty() && envelope.format != WORKSPACE_FORMAT {
        return Err(AppError::Other(format!(
            "不支持的工作区格式: {}",
            envelope.format
        )));
    }
    if envelope.format_version > CURRENT_FORMAT_VERSION {
        return Err(AppError::Other(format!(
            "工作区格式版本 {} 高于当前支持的 {}",
            envelope.format_version, CURRENT_FORMAT_VERSION
        )));
    }
    Ok(ParsedWorkspace {
        books: envelope.books,
        legacy: false,
    })
}

fn document_id(prefix: &str, id: &str) -> String {
    format!("doc-{prefix}-{id}")
}

#[allow(clippy::too_many_arguments)]
fn insert_document(
    tx: &Transaction<'_>,
    book_id: &str,
    id: &str,
    kind: &str,
    owner_id: &str,
    content: &str,
    revision: i64,
    created_at: i64,
    updated_at: i64,
) -> Result<(), AppError> {
    let words = word_count(content);
    tx.execute(
        "INSERT INTO documents
           (id, book_id, kind, owner_id, content, content_format, word_count,
            revision, content_hash, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'markdown', ?6, ?7, ?8, ?9, ?10)",
        params![
            id,
            book_id,
            kind,
            owner_id,
            content,
            words,
            revision,
            content_hash(content),
            created_at,
            updated_at
        ],
    )?;
    Ok(())
}

pub fn preview_workspace_import(path: &Path) -> Result<ImportReport, AppError> {
    let parsed = parse_workspace(path)?;
    let mut report = ImportReport::new(parsed.legacy);
    for book in &parsed.books {
        report.book_count += 1;
        report.document_count += 1; // book outline
        report.character_count += book.characters.len() as i64;
        report.location_count += book.locations.len() as i64;
        report.event_count += book.events.len() as i64;
        report.organization_count += book.organizations.len() as i64;
        report.membership_count += book.memberships.len() as i64;
        report.relation_count += book.character_relations.len() as i64;
        report.connection_count += book.connections.len() as i64;
        for volume in &book.volumes {
            report.volume_count += 1;
            report.document_count += 1; // volume outline
            report.scene_count += volume.scenes.len() as i64;
            report.chapter_count += volume.chapters.len() as i64;
            report.document_count += volume.chapters.len() as i64;
            for scene in &volume.scenes {
                report.document_count += scene.outline_versions.len() as i64;
                report.document_count += 1; // draft
            }
        }
    }
    Ok(report)
}

pub fn import_workspace(conn: &mut Connection, path: &Path) -> Result<ImportReport, AppError> {
    let parsed = parse_workspace(path)?;
    let existing: i64 = conn.query_row(
        "SELECT COUNT(*) FROM books WHERE deleted_at IS NULL",
        [],
        |row| row.get(0),
    )?;
    if existing > 0 {
        return Err(AppError::Other(
            "导入只支持空书库。请新建一个空项目，再导入 JSON。".into(),
        ));
    }

    let now = now_secs();
    let tx = conn.transaction()?;
    let mut report = ImportReport::new(parsed.legacy);

    for book in &parsed.books {
        import_book(&tx, book, now, &mut report)?;
    }

    let fk_errors: i64 = tx
        .prepare("SELECT COUNT(*) FROM pragma_foreign_key_check")?
        .query_row([], |row| row.get(0))
        .unwrap_or(0);
    if fk_errors > 0 {
        return Err(AppError::Other(format!(
            "导入后外键检查失败：{fk_errors} 处"
        )));
    }

    tx.commit()?;
    Ok(report)
}

fn import_book(
    tx: &Transaction<'_>,
    book: &LegacyBook,
    now: i64,
    report: &mut ImportReport,
) -> Result<(), AppError> {
    tx.execute(
        "INSERT INTO books
           (id, title, subtitle, genre, target_words, protagonist_character_id,
            created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, ?6)",
        params![
            book.id,
            book.title,
            book.subtitle,
            book.genre,
            book.target_words,
            now
        ],
    )?;
    report.book_count += 1;

    insert_document(
        tx,
        &book.id,
        &document_id("book-outline", &book.id),
        "book_outline",
        &book.id,
        &book.book_outline,
        1,
        now,
        now,
    )?;
    report.document_count += 1;

    let mut character_ids = HashSet::new();
    for character in &book.characters {
        tx.execute(
            "INSERT INTO characters
               (id, book_id, name, role, description, arc, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            params![
                character.id,
                book.id,
                character.name,
                character.role,
                character.description,
                character.arc,
                now
            ],
        )?;
        character_ids.insert(character.id.clone());
        report.character_count += 1;
    }

    let mut location_ids = HashSet::new();
    for location in &book.locations {
        tx.execute(
            "INSERT INTO locations
               (id, book_id, name, type, description, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
            params![
                location.id,
                book.id,
                location.name,
                location.kind,
                location.description,
                now
            ],
        )?;
        location_ids.insert(location.id.clone());
        report.location_count += 1;
    }

    if let Some(protagonist) = &book.protagonist_id
        && character_ids.contains(protagonist)
    {
        tx.execute(
            "UPDATE books SET protagonist_character_id = ?1 WHERE id = ?2",
            params![protagonist, book.id],
        )?;
    }

    let mut organization_ids = HashSet::new();
    for organization in &book.organizations {
        tx.execute(
            "INSERT INTO organizations
               (id, book_id, name, type, description, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
            params![
                organization.id,
                book.id,
                organization.name,
                organization.kind,
                organization.description,
                now
            ],
        )?;
        organization_ids.insert(organization.id.clone());
        report.organization_count += 1;
    }

    let mut volume_ids = HashSet::new();
    let mut scene_ids = HashSet::new();
    let mut act_ids = HashSet::new();
    let mut segment_ids = HashSet::new();
    let mut scene_character_links = Vec::new();

    for volume in &book.volumes {
        let mut volume_segment_ids = HashSet::new();
        volume_ids.insert(volume.id.clone());
        tx.execute(
            "INSERT INTO volumes
               (id, book_id, title, order_index, main_conflict, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
            params![
                volume.id,
                book.id,
                volume.title,
                volume.order,
                volume.main_conflict,
                now
            ],
        )?;
        report.volume_count += 1;
        insert_document(
            tx,
            &book.id,
            &document_id("volume-outline", &volume.id),
            "volume_outline",
            &volume.id,
            &volume.volume_outline,
            1,
            now,
            now,
        )?;
        report.document_count += 1;

        for line in &volume.sublines {
            tx.execute(
                "INSERT INTO lines
                   (id, volume_id, name, kind, color, theme, parent_id,
                    start_before_main, recall_scene_id, start_note,
                    created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)",
                params![
                    line.id,
                    volume.id,
                    line.name,
                    line.kind,
                    line.color,
                    line.theme,
                    line.parent_id,
                    i64::from(line.start_before_main),
                    line.recall_scene_id,
                    line.start_note,
                    now
                ],
            )?;
        }

        for act in &volume.acts {
            insert_act(tx, &book.id, &volume.id, None, act, now)?;
            act_ids.insert(act.id.clone());
            for segment in &act.segments {
                segment_ids.insert(segment.id.clone());
                volume_segment_ids.insert(segment.id.clone());
            }
        }

        for line in &volume.sublines {
            for act in &line.acts {
                insert_act(tx, &book.id, &volume.id, Some(&line.id), act, now)?;
                act_ids.insert(act.id.clone());
            }
        }

        if let Some(zone) = &volume.free_zone {
            tx.execute(
                "INSERT INTO free_zones (id, volume_id, title, note, position)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![zone.id, volume.id, zone.title, zone.note, zone.position],
            )?;
        }

        let mut version_document_ids: HashMap<String, String> = HashMap::new();
        for scene in &volume.scenes {
            for version in &scene.outline_versions {
                let revision = version.revision.max(1);
                let created = if version.created_at > 0 {
                    to_seconds(version.created_at)
                } else {
                    now
                };
                let updated = if version.updated_at > 0 {
                    to_seconds(version.updated_at)
                } else {
                    created
                };
                insert_document(
                    tx,
                    &book.id,
                    &version.id,
                    "scene_outline_version",
                    &scene.id,
                    &version.text,
                    revision,
                    created,
                    updated,
                )?;
                tx.execute(
                    "INSERT INTO scene_outline_versions
                       (document_id, scene_id, name, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![version.id, scene.id, version.name, created, updated],
                )?;
                version_document_ids.insert(version.id.clone(), version.id.clone());
                report.document_count += 1;
            }

            let fallback_version = scene
                .outline_versions
                .first()
                .map(|version| version.id.clone());
            let active_document_id =
                if version_document_ids.contains_key(&scene.active_outline_version_id) {
                    Some(scene.active_outline_version_id.clone())
                } else {
                    fallback_version.clone()
                };
            if active_document_id.is_none() {
                report
                    .warnings
                    .push(format!("场景 {} 没有场景大纲版本，已使用空版本", scene.id));
            }
            let draft_document_id = document_id("scene-draft", &scene.id);
            insert_document(
                tx,
                &book.id,
                &draft_document_id,
                "scene_draft",
                &scene.id,
                &scene.draft,
                1,
                now,
                now,
            )?;
            report.document_count += 1;

            let container_type = scene.container.kind.as_str();
            let (segment_id, free_zone_id) = match container_type {
                "segment" => (scene.container.segment_id.clone(), None),
                "free" => (None, scene.container.free_zone_id.clone()),
                _ => {
                    report.warnings.push(format!(
                        "场景 {} 的容器类型 {} 无效，导入为未归档场景",
                        scene.id, scene.container.kind
                    ));
                    (None, None)
                }
            };
            let valid_container = match container_type {
                "segment" => segment_id
                    .as_ref()
                    .is_some_and(|id| volume_segment_ids.contains(id)),
                "free" => free_zone_id
                    .as_ref()
                    .is_some_and(|id| volume.free_zone.as_ref().is_some_and(|zone| &zone.id == id)),
                _ => false,
            };
            if !valid_container {
                return Err(AppError::Other(format!(
                    "场景 {} 指向不存在的场段/游离区，导入中止",
                    scene.id
                )));
            }

            let active_document_id = active_document_id.unwrap_or_default();
            if active_document_id.is_empty() {
                report.warnings.push(format!(
                    "场景 {} 缺少有效的大纲文档，已留空 active_outline_document_id",
                    scene.id
                ));
            }

            tx.execute(
                "INSERT INTO scenes
                   (id, volume_id, container_type, segment_id, free_zone_id,
                    order_index, title, location_id, story_time,
                    active_outline_document_id, draft_based_on_document_id,
                    draft_based_on_revision, status, notes, stale_body,
                    created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?16)",
                params![
                    scene.id,
                    volume.id,
                    container_type,
                    segment_id,
                    free_zone_id,
                    scene.order,
                    scene.title,
                    scene
                        .location_id
                        .as_ref()
                        .filter(|id| location_ids.contains(*id))
                        .cloned(),
                    scene.story_time,
                    if active_document_id.is_empty() {
                        None
                    } else {
                        Some(active_document_id)
                    },
                    scene
                        .draft_based_on_outline_version_id
                        .as_ref()
                        .filter(|id| version_document_ids.contains_key(*id)),
                    scene.draft_based_on_revision,
                    scene.status,
                    scene.notes,
                    i64::from(scene.stale_body),
                    now
                ],
            )?;
            scene_ids.insert(scene.id.clone());
            report.scene_count += 1;
            if scene
                .draft_based_on_outline_version_id
                .as_ref()
                .is_some_and(|id| !version_document_ids.contains_key(id))
            {
                report
                    .warnings
                    .push(format!("场景 {} 的雏形依据版本不存在，已置空", scene.id));
            }

            for character_id in &scene.character_ids {
                if character_ids.contains(character_id) {
                    scene_character_links.push((scene.id.clone(), character_id.clone()));
                }
            }
        }

        for chapter in &volume.chapters {
            let text_document_id = document_id("chapter-text", &chapter.id);
            insert_document(
                tx,
                &book.id,
                &text_document_id,
                "chapter_text",
                &chapter.id,
                &chapter.text,
                1,
                now,
                now,
            )?;
            report.document_count += 1;
            tx.execute(
                "INSERT INTO chapters
                   (id, volume_id, order_index, title, target_words, status,
                    created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                params![
                    chapter.id,
                    volume.id,
                    chapter.index,
                    chapter.title,
                    chapter.target_words,
                    chapter.status,
                    now
                ],
            )?;
            report.chapter_count += 1;
        }
    }

    for (scene_id, character_id) in scene_character_links {
        tx.execute(
            "INSERT OR IGNORE INTO scene_characters (scene_id, character_id)
             VALUES (?1, ?2)",
            params![scene_id, character_id],
        )?;
    }

    // Subline tags are the union of both legacy representations.
    let mut subline_tags: HashMap<String, BTreeSet<String>> = HashMap::new();
    for volume in &book.volumes {
        for line in &volume.sublines {
            for act in &line.acts {
                for scene_id in &act.scene_ids {
                    if scene_ids.contains(scene_id) {
                        subline_tags
                            .entry(scene_id.clone())
                            .or_default()
                            .insert(act.id.clone());
                    }
                }
            }
        }
        for scene in &volume.scenes {
            for act_id in &scene.sub_act_ids {
                if act_ids.contains(act_id) && scene_ids.contains(&scene.id) {
                    subline_tags
                        .entry(scene.id.clone())
                        .or_default()
                        .insert(act_id.clone());
                }
            }
        }
    }
    for (scene_id, tag_ids) in subline_tags {
        for (position, act_id) in tag_ids.into_iter().enumerate() {
            tx.execute(
                "INSERT OR IGNORE INTO scene_subline_tags (scene_id, act_id, position)
                 VALUES (?1, ?2, ?3)",
                params![scene_id, act_id, position as i64],
            )?;
        }
    }

    for volume in &book.volumes {
        for chapter in &volume.chapters {
            for (position, mapping) in chapter.mappings.iter().enumerate() {
                if !scene_ids.contains(&mapping.scene_id) {
                    report.warnings.push(format!(
                        "章节 {} 的映射场景 {} 不存在，已跳过",
                        chapter.id, mapping.scene_id
                    ));
                    continue;
                }
                tx.execute(
                    "INSERT INTO mappings
                       (id, chapter_id, scene_id, coverage, note, words, position)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        mapping.id,
                        chapter.id,
                        mapping.scene_id,
                        mapping.coverage,
                        mapping.note,
                        mapping.words,
                        position as i64
                    ],
                )?;
            }
        }
    }

    for event in &book.events {
        let scene_id = event
            .scene_id
            .as_ref()
            .filter(|id| scene_ids.contains(*id))
            .cloned();
        let location_id = event
            .location_id
            .as_ref()
            .filter(|id| location_ids.contains(*id))
            .cloned();
        tx.execute(
            "INSERT INTO events
               (id, book_id, title, time, location_id, scene_id, note,
                created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
            params![
                event.id,
                book.id,
                event.title,
                event.time,
                location_id,
                scene_id,
                event.note,
                now
            ],
        )?;
        report.event_count += 1;
        for character_id in &event.character_ids {
            if character_ids.contains(character_id) {
                tx.execute(
                    "INSERT OR IGNORE INTO event_characters (event_id, character_id)
                     VALUES (?1, ?2)",
                    params![event.id, character_id],
                )?;
            }
        }
    }

    for membership in &book.memberships {
        if !character_ids.contains(&membership.character_id)
            || !organization_ids.contains(&membership.organization_id)
            || !volume_ids.contains(&membership.from_volume_id)
            || membership
                .to_volume_id
                .as_ref()
                .is_some_and(|id| !volume_ids.contains(id))
        {
            report.warnings.push(format!(
                "人物归属 {} 引用了不存在的实体，已跳过",
                membership.id
            ));
            continue;
        }
        tx.execute(
            "INSERT INTO memberships
               (id, book_id, character_id, organization_id, role,
                from_volume_id, to_volume_id, note, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
            params![
                membership.id,
                book.id,
                membership.character_id,
                membership.organization_id,
                membership.role,
                membership.from_volume_id,
                membership.to_volume_id,
                membership.note,
                now
            ],
        )?;
        report.membership_count += 1;
    }

    for relation in &book.character_relations {
        if !character_ids.contains(&relation.from_character_id)
            || !character_ids.contains(&relation.to_character_id)
            || !volume_ids.contains(&relation.from_volume_id)
            || relation
                .to_volume_id
                .as_ref()
                .is_some_and(|id| !volume_ids.contains(id))
        {
            report.warnings.push(format!(
                "人物关系 {} 引用了不存在的实体，已跳过",
                relation.id
            ));
            continue;
        }
        tx.execute(
            "INSERT INTO character_relations
               (id, book_id, from_character_id, to_character_id, kind,
                direction, from_volume_id, to_volume_id, note,
                created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
            params![
                relation.id,
                book.id,
                relation.from_character_id,
                relation.to_character_id,
                relation.kind,
                relation.direction,
                relation.from_volume_id,
                relation.to_volume_id,
                relation.note,
                now
            ],
        )?;
        report.relation_count += 1;
    }

    for connection in &book.connections {
        let valid_from = endpoint_exists(
            &connection.from_type,
            &connection.from_id,
            &act_ids,
            &segment_ids,
            &scene_ids,
        );
        let valid_to = endpoint_exists(
            &connection.to_type,
            &connection.to_id,
            &act_ids,
            &segment_ids,
            &scene_ids,
        );
        if !valid_from || !valid_to {
            report
                .warnings
                .push(format!("交汇连接 {} 的端点不存在，已跳过", connection.id));
            continue;
        }
        tx.execute(
            "INSERT INTO connections
               (id, book_id, from_type, from_id, to_type, to_id, kind,
                note, fulfilled, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
            params![
                connection.id,
                book.id,
                connection.from_type,
                connection.from_id,
                connection.to_type,
                connection.to_id,
                connection.kind,
                connection.note,
                i64::from(connection.fulfilled),
                now
            ],
        )?;
        report.connection_count += 1;
    }

    Ok(())
}

fn insert_act(
    tx: &Transaction<'_>,
    _book_id: &str,
    volume_id: &str,
    line_id: Option<&str>,
    act: &LegacyAct,
    now: i64,
) -> Result<(), AppError> {
    let position = act
        .segments
        .iter()
        .map(|segment| segment.index)
        .max()
        .unwrap_or(0);
    tx.execute(
        "INSERT INTO acts
           (id, volume_id, line_id, kind, summary, entry, exit, turning_point,
            target_words, position, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)",
        params![
            act.id,
            volume_id,
            line_id,
            act.kind,
            act.summary,
            act.entry,
            act.exit,
            act.turning_point,
            act.target_words,
            position,
            now
        ],
    )?;
    for segment in &act.segments {
        tx.execute(
            "INSERT INTO segments
               (id, act_id, position, title, beat, pace, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            params![
                segment.id,
                act.id,
                segment.index,
                segment.title,
                segment.beat,
                segment.pace,
                now
            ],
        )?;
    }
    Ok(())
}

fn endpoint_exists(
    endpoint_type: &str,
    endpoint_id: &str,
    act_ids: &HashSet<String>,
    segment_ids: &HashSet<String>,
    scene_ids: &HashSet<String>,
) -> bool {
    match endpoint_type {
        "act" => act_ids.contains(endpoint_id),
        "segment" => segment_ids.contains(endpoint_id),
        "scene" => scene_ids.contains(endpoint_id),
        _ => false,
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::open_library;
    use std::fs::File;
    use std::io::Write;
    use tempfile::tempdir;

    const FIXTURE: &str = include_str!("../tests/fixtures/workspace.json");

    #[test]
    fn previews_the_legacy_raw_book_array() {
        let value: Value = serde_json::from_str(FIXTURE).unwrap();
        let raw = serde_json::to_string(&value["books"]).unwrap();
        let dir = tempdir().unwrap();
        let json_path = dir.path().join("legacy.json");
        std::fs::write(&json_path, raw).unwrap();
        let report = preview_workspace_import(&json_path).unwrap();
        assert!(report.legacy);
        assert_eq!(report.book_count, 2);
        assert_eq!(report.scene_count, 70);
        assert_eq!(report.document_count, 153);
    }

    #[test]
    fn previews_and_imports_the_seed_workspace() {
        let dir = tempdir().unwrap();
        let json_path = dir.path().join("workspace.json");
        let mut json_file = File::create(&json_path).unwrap();
        json_file.write_all(FIXTURE.as_bytes()).unwrap();

        let preview = preview_workspace_import(&json_path).unwrap();
        assert_eq!(preview.book_count, 2);
        assert_eq!(preview.volume_count, 4);
        assert_eq!(preview.scene_count, 70);
        assert_eq!(preview.chapter_count, 6);
        assert_eq!(preview.document_count, 153);
        assert_eq!(preview.membership_count, 25);
        assert_eq!(preview.relation_count, 10);
        assert_eq!(preview.connection_count, 8);

        let library_path = dir.path().join("library.plotloom");
        let library = open_library(&library_path).unwrap();
        drop(library);

        let mut library = open_library(&library_path).unwrap();
        let report = import_workspace(&mut library.conn, &json_path).unwrap();
        assert_eq!(report.book_count, 2);
        assert_eq!(report.volume_count, 4);
        assert_eq!(report.scene_count, 70);
        assert_eq!(report.chapter_count, 6);
        assert_eq!(report.document_count, 153);
        assert_eq!(report.character_count, 9);
        assert_eq!(report.location_count, 10);
        assert_eq!(report.event_count, 6);
        assert_eq!(report.organization_count, 9);
        assert_eq!(report.membership_count, 25);
        assert_eq!(report.relation_count, 10);
        assert_eq!(report.connection_count, 8);
        assert!(report.warnings.is_empty(), "{:?}", report.warnings);

        let scenes: i64 = library
            .conn
            .query_row("SELECT COUNT(*) FROM scenes", [], |row| row.get(0))
            .unwrap();
        let documents: i64 = library
            .conn
            .query_row("SELECT COUNT(*) FROM documents", [], |row| row.get(0))
            .unwrap();
        let versions: i64 = library
            .conn
            .query_row("SELECT COUNT(*) FROM scene_outline_versions", [], |row| {
                row.get(0)
            })
            .unwrap();
        let fk_errors: i64 = library
            .conn
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(scenes, 70);
        assert_eq!(documents, 153);
        assert_eq!(versions, 71);
        assert_eq!(fk_errors, 0);
        assert_eq!(library.summary().unwrap().book_count, 2);

        let second = import_workspace(&mut library.conn, &json_path);
        assert!(second.is_err());
    }

    #[test]
    fn exports_a_workspace_that_can_be_imported_again() {
        let dir = tempdir().unwrap();
        let target = dir.path().join("rescue.json");
        let report = export_workspace_file(&target, FIXTURE).unwrap();
        assert_eq!(report.book_count, 2);
        assert_eq!(report.bytes, FIXTURE.len() as i64);
        assert!(target.exists());

        let value: Value = serde_json::from_str(&fs::read_to_string(&target).unwrap()).unwrap();
        assert_eq!(value["format"], WORKSPACE_FORMAT);
        assert_eq!(value["books"].as_array().unwrap().len(), 2);

        let library_path = dir.path().join("rescue.plotloom");
        let mut library = open_library(&library_path).unwrap();
        import_workspace(&mut library.conn, &target).unwrap();
        let books = crate::read::load_books(&library.conn).unwrap();
        assert_eq!(books.len(), 2);
        assert_eq!(
            books
                .iter()
                .flat_map(|book| &book.volumes)
                .map(|volume| volume.scenes.len())
                .sum::<usize>(),
            70
        );
    }

    #[test]
    fn diagnoses_valid_legacy_and_broken_workspaces() {
        let dir = tempdir().unwrap();
        let target = dir.path().join("workspace.json");
        fs::write(&target, FIXTURE).unwrap();
        let diagnostics = diagnose_workspace(&target);
        assert!(diagnostics.ok);
        assert!(diagnostics.exists);
        assert!(diagnostics.json_valid);
        assert_eq!(diagnostics.format.as_deref(), Some(WORKSPACE_FORMAT));
        assert_eq!(diagnostics.format_version, Some(1));
        assert!(diagnostics.books_is_array);
        assert_eq!(diagnostics.book_count, 2);
        assert_eq!(diagnostics.volume_count, 4);
        assert_eq!(diagnostics.scene_count, 70);
        assert_eq!(diagnostics.chapter_count, 6);
        assert_eq!(diagnostics.document_count, 153);
        assert!(diagnostics.error.is_none());

        let value: Value = serde_json::from_str(FIXTURE).unwrap();
        let raw_path = dir.path().join("raw.json");
        fs::write(&raw_path, serde_json::to_string(&value["books"]).unwrap()).unwrap();
        let raw = diagnose_workspace(&raw_path);
        assert!(raw.ok);
        assert!(raw.legacy);
        assert_eq!(raw.format, None);
        assert_eq!(raw.book_count, 2);

        let broken_path = dir.path().join("broken.json");
        fs::write(&broken_path, "{ not json").unwrap();
        let broken = diagnose_workspace(&broken_path);
        assert!(!broken.ok);
        assert!(!broken.json_valid);
        assert!(broken.error.is_some());
        assert!(broken.hint.is_some());

        let missing = diagnose_workspace(&dir.path().join("missing.json"));
        assert!(!missing.ok);
        assert!(!missing.exists);
        assert!(missing.error.is_some());
    }

    #[test]
    fn diagnoses_unsupported_format_and_version() {
        let dir = tempdir().unwrap();
        let wrong_format = dir.path().join("other.json");
        fs::write(
            &wrong_format,
            r#"{"format":"other","formatVersion":1,"books":[]}"#,
        )
        .unwrap();
        let diagnostics = diagnose_workspace(&wrong_format);
        assert!(!diagnostics.ok);
        assert!(diagnostics.error.unwrap().contains("不支持"));

        let future = dir.path().join("future.json");
        fs::write(
            &future,
            format!(
                r#"{{"format":"mckee-creation","formatVersion":{},"books":[]}}"#,
                CURRENT_FORMAT_VERSION + 1
            ),
        )
        .unwrap();
        let diagnostics = diagnose_workspace(&future);
        assert!(!diagnostics.ok);
        assert!(diagnostics.error.unwrap().contains("高于"));
        assert!(diagnostics.hint.is_some());
    }

    #[test]
    fn exports_text_reports_atomically() {
        let dir = tempdir().unwrap();
        let target = dir.path().join("drill-report.json");
        fs::write(&target, "old").unwrap();
        let report = export_text_file(&target, "{\n  \"ok\": true\n}").unwrap();
        assert_eq!(report.bytes, 16);
        assert_eq!(fs::read_to_string(&target).unwrap(), "{\n  \"ok\": true\n}");
        assert!(
            fs::read_dir(dir.path())
                .unwrap()
                .filter_map(Result::ok)
                .all(|entry| !entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with(".mckee-export-"))
        );
    }

    #[test]
    fn export_rejects_invalid_json_without_touching_existing_file() {
        let dir = tempdir().unwrap();
        let target = dir.path().join("existing.json");
        fs::write(&target, "old contents").unwrap();
        assert!(export_workspace_file(&target, "not-json").is_err());
        assert_eq!(fs::read_to_string(&target).unwrap(), "old contents");
        assert!(
            fs::read_dir(dir.path())
                .unwrap()
                .filter_map(Result::ok)
                .all(|entry| !entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with(".mckee-export-"))
        );
    }
}
