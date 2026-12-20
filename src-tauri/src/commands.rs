use crate::ai::{
    AiError, AiJobState, AiReviewProgress, AiReviewRequest, AiReviewResponse, AiStatus,
    AI_PROGRESS_EVENT,
};
use crate::backups::{
    BackupInfo, create_backup as create_library_backup, list_backups as list_library_backups,
    maybe_startup_backup, replace_with_backup, validate_backup_for_library,
};
use crate::db::{
    AppError, LibraryConnection, LibrarySummary, checkpoint,
    discard_empty_project as discard_project, open_library as open_library_db,
};
use crate::diagnostics::{
    DrillComparison, DrillReport, ProjectDiagnostics, WriteProbeReport,
    compare_backup as compare_with_backup, drill_backup as run_drill,
    probe_write as run_write_probe, project_diagnostics as read_diagnostics,
};
use crate::documents::{
    DocumentHistoryContent, DocumentHistoryEntry, DocumentHistoryRestore, DocumentMeta,
    DocumentWrite, PruneHistoryReport, SnapshotReport, list_document_history as read_history,
    load_document_history as read_history_content, load_document_index as read_document_index,
    prune_document_history as prune_history, restore_document_history as restore_history,
    save_documents as write_documents, snapshot_documents as write_snapshot,
};
use crate::import::{
    ExportReport, ImportReport, TextExportReport, WorkspaceDiagnostics,
    diagnose_workspace as run_diagnose, export_text_file as write_text_export,
    export_workspace_file as write_export, import_workspace as import_workspace_file,
    preview_workspace_import as preview_import,
};
use crate::preview::{PreviewProject, preview_project as read_preview};
use crate::read::{BookData, load_books};
use crate::search::{SearchHit, search_documents as search_library};
use crate::read::{
    ActData, CharacterData, ConnectionData, EventData, FreeZoneData, LineData, LocationData,
    MembershipData, OrganizationData, RelationData, SegmentData, VolumeData,
};
use crate::structure::{
    ActKindAssignment, BookEntitiesData, StructureEdit, StructureSyncReport,
    apply_structure_edits as write_structure_edits, sync_structure as write_structure,
};
use crate::trash::{
    DeletedEntityMeta, DeletedEntityPayload, archive_deleted_entity as archive_trash,
    delete_deleted_entity as delete_trash, list_deleted_entities as list_trash,
    load_deleted_entity as load_trash,
};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, State};

#[derive(Default)]
pub struct AppState {
    pub current: Mutex<Option<LibraryConnection>>,
}

fn lock_state<'a>(
    state: &'a State<'_, AppState>,
) -> Result<std::sync::MutexGuard<'a, Option<LibraryConnection>>, AppError> {
    state
        .inner()
        .current
        .lock()
        .map_err(|_| AppError::Other("项目状态锁已损坏，请重启应用".into()))
}

#[tauri::command]
pub fn preview_library(path: String) -> Result<PreviewProject, AppError> {
    read_preview(Path::new(&path))
}

#[tauri::command]
pub fn discard_empty_project(path: String, state: State<'_, AppState>) -> Result<bool, AppError> {
    let current = lock_state(&state)?;
    if current
        .as_ref()
        .is_some_and(|library| library.path == Path::new(&path))
    {
        return Err(AppError::Other("项目仍处于打开状态，无法清理".into()));
    }
    drop(current);
    discard_project(Path::new(&path))
}

#[tauri::command]
pub fn open_library(path: String, state: State<'_, AppState>) -> Result<LibrarySummary, AppError> {
    let mut current = lock_state(&state)?;
    if let Some(existing) = current.as_ref() {
        return Err(AppError::AlreadyOpen(
            existing.path.to_string_lossy().into_owned(),
        ));
    }
    let library = open_library_db(Path::new(&path))?;
    let summary = library.summary()?;
    if let Err(error) = maybe_startup_backup(&library.conn, &library.path) {
        log::warn!("自动备份失败: {error}");
    }
    *current = Some(library);
    Ok(summary)
}

#[tauri::command]
pub fn close_library(state: State<'_, AppState>) -> Result<(), AppError> {
    let mut current = lock_state(&state)?;
    if let Some(library) = current.as_ref() {
        checkpoint(&library.conn)?;
    }
    *current = None;
    Ok(())
}

#[tauri::command]
pub fn library_status(state: State<'_, AppState>) -> Result<Option<LibrarySummary>, AppError> {
    let current = lock_state(&state)?;
    current.as_ref().map(LibraryConnection::summary).transpose()
}

#[tauri::command]
pub fn load_library_books(state: State<'_, AppState>) -> Result<Vec<BookData>, AppError> {
    let current = lock_state(&state)?;
    let library = current
        .as_ref()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    load_books(&library.conn)
}

#[tauri::command]
pub fn load_document_index(state: State<'_, AppState>) -> Result<Vec<DocumentMeta>, AppError> {
    let current = lock_state(&state)?;
    let library = current
        .as_ref()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    read_document_index(&library.conn)
}

#[tauri::command]
pub fn save_documents(
    documents: Vec<DocumentWrite>,
    state: State<'_, AppState>,
) -> Result<Vec<DocumentMeta>, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_documents(&mut library.conn, &documents)
}

#[tauri::command]
pub fn sync_structure(
    books: Vec<BookData>,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure(&mut library.conn, &books)
}

#[tauri::command]
pub fn apply_structure_edits(
    edits: Vec<StructureEdit>,
    book_entities: Vec<BookEntitiesData>,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(&mut library.conn, &edits, &book_entities)
}

#[tauri::command]
pub fn save_scene_structure(
    book_id: String,
    volume_id: String,
    scene: crate::read::SceneData,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::SaveScene {
            book_id,
            volume_id,
            scene: Box::new(scene),
        }],
        &[],
    )
}

#[tauri::command]
pub fn delete_scene_structure(
    book_id: String,
    scene_id: String,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::DeleteScene { book_id, scene_id }],
        &[],
    )
}

#[tauri::command]
pub fn sync_chapter_mappings(
    book_id: String,
    volume_id: String,
    chapter: crate::read::ChapterData,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::SaveChapter {
            book_id,
            volume_id,
            chapter: Box::new(chapter),
        }],
        &[],
    )
}

#[tauri::command]
pub fn save_volume_structure(
    book_id: String,
    volume: VolumeData,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::SaveVolume {
            book_id,
            volume: Box::new(volume),
        }],
        &[],
    )
}

#[tauri::command]
pub fn save_free_zone_structure(
    book_id: String,
    volume_id: String,
    free_zone: FreeZoneData,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::SaveFreeZone {
            book_id,
            volume_id,
            free_zone,
        }],
        &[],
    )
}

#[tauri::command]
pub fn save_segment_structure(
    book_id: String,
    volume_id: String,
    act_id: String,
    segment: SegmentData,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::SaveSegment {
            book_id,
            volume_id,
            act_id,
            segment,
        }],
        &[],
    )
}

#[tauri::command]
pub fn delete_segment_structure(
    book_id: String,
    segment_id: String,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::DeleteSegment { book_id, segment_id }],
        &[],
    )
}

#[tauri::command]
pub fn save_character_structure(
    book_id: String,
    character: CharacterData,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::SaveCharacter { book_id, character }],
        &[],
    )
}

#[tauri::command]
pub fn delete_character_structure(
    book_id: String,
    character_id: String,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::DeleteCharacter { book_id, character_id }],
        &[],
    )
}

#[tauri::command]
pub fn save_location_structure(
    book_id: String,
    location: LocationData,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::SaveLocation { book_id, location }],
        &[],
    )
}

#[tauri::command]
pub fn delete_location_structure(
    book_id: String,
    location_id: String,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::DeleteLocation { book_id, location_id }],
        &[],
    )
}

#[tauri::command]
pub fn save_event_structure(
    book_id: String,
    event: EventData,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::SaveEvent { book_id, event }],
        &[],
    )
}

#[tauri::command]
pub fn delete_event_structure(
    book_id: String,
    event_id: String,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::DeleteEvent { book_id, event_id }],
        &[],
    )
}

#[tauri::command]
pub fn save_connection_structure(
    book_id: String,
    connection: ConnectionData,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::SaveConnection { book_id, connection }],
        &[],
    )
}

#[tauri::command]
pub fn delete_connection_structure(
    book_id: String,
    connection_id: String,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::DeleteConnection { book_id, connection_id }],
        &[],
    )
}

#[tauri::command]
pub fn save_organization_structure(
    book_id: String,
    organization: OrganizationData,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::SaveOrganization {
            book_id,
            organization,
        }],
        &[],
    )
}

#[tauri::command]
pub fn delete_organization_structure(
    book_id: String,
    organization_id: String,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::DeleteOrganization {
            book_id,
            organization_id,
        }],
        &[],
    )
}

#[tauri::command]
pub fn save_membership_structure(
    book_id: String,
    membership: MembershipData,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::SaveMembership { book_id, membership }],
        &[],
    )
}

#[tauri::command]
pub fn delete_membership_structure(
    book_id: String,
    membership_id: String,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::DeleteMembership {
            book_id,
            membership_id,
        }],
        &[],
    )
}

#[tauri::command]
pub fn save_character_relation_structure(
    book_id: String,
    relation: RelationData,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::SaveCharacterRelation { book_id, relation }],
        &[],
    )
}

#[tauri::command]
pub fn delete_character_relation_structure(
    book_id: String,
    relation_id: String,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::DeleteCharacterRelation {
            book_id,
            relation_id,
        }],
        &[],
    )
}

#[tauri::command]
pub fn save_act_structure(
    book_id: String,
    volume_id: String,
    act: ActData,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::SaveAct {
            book_id,
            volume_id,
            act: Box::new(act),
        }],
        &[],
    )
}

#[tauri::command]
pub fn delete_act_structure(
    book_id: String,
    act_id: String,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::DeleteAct { book_id, act_id }],
        &[],
    )
}

#[tauri::command]
pub fn delete_volume_structure(
    book_id: String,
    volume_id: String,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::DeleteVolume { book_id, volume_id }],
        &[],
    )
}

#[tauri::command]
pub fn delete_chapter_structure(
    book_id: String,
    chapter_id: String,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::DeleteChapter { book_id, chapter_id }],
        &[],
    )
}

#[tauri::command]
pub fn save_protagonist_structure(
    book_id: String,
    protagonist_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::SaveProtagonist {
            book_id,
            protagonist_id,
        }],
        &[],
    )
}

#[tauri::command]
pub fn save_subline_structure(
    book_id: String,
    volume_id: String,
    line: LineData,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::SaveSubline {
            book_id,
            volume_id,
            line: Box::new(line),
        }],
        &[],
    )
}

#[tauri::command]
pub fn delete_subline_structure(
    book_id: String,
    line_id: String,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::DeleteSubline { book_id, line_id }],
        &[],
    )
}

#[tauri::command]
pub fn save_subline_act_structure(
    book_id: String,
    volume_id: String,
    line_id: String,
    act: ActData,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::SaveSublineAct {
            book_id,
            volume_id,
            line_id,
            act: Box::new(act),
        }],
        &[],
    )
}

#[tauri::command]
pub fn delete_subline_act_structure(
    book_id: String,
    act_id: String,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::DeleteSublineAct { book_id, act_id }],
        &[],
    )
}

#[tauri::command]
pub fn save_act_kinds_structure(
    book_id: String,
    volume_id: String,
    assignments: Vec<ActKindAssignment>,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::SaveActKinds {
            book_id,
            volume_id,
            assignments,
        }],
        &[],
    )
}

#[tauri::command]
pub fn save_subline_act_kinds_structure(
    book_id: String,
    line_id: String,
    assignments: Vec<ActKindAssignment>,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::SaveSublineActKinds {
            book_id,
            line_id,
            assignments,
        }],
        &[],
    )
}

#[tauri::command]
pub fn save_book_meta_structure(
    book_id: String,
    title: String,
    subtitle: String,
    genre: String,
    target_words: i64,
    state: State<'_, AppState>,
) -> Result<StructureSyncReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_structure_edits(
        &mut library.conn,
        &[StructureEdit::SaveBookMeta {
            book_id,
            title,
            subtitle,
            genre,
            target_words,
        }],
        &[],
    )
}

#[tauri::command]
pub fn snapshot_documents(
    cause: String,
    state: State<'_, AppState>,
) -> Result<SnapshotReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    write_snapshot(&mut library.conn, &cause)
}

#[tauri::command]
pub fn list_document_history(
    document_id: String,
    limit: Option<i64>,
    state: State<'_, AppState>,
) -> Result<Vec<DocumentHistoryEntry>, AppError> {
    let current = lock_state(&state)?;
    let library = current
        .as_ref()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    read_history(&library.conn, &document_id, limit.unwrap_or(100))
}

#[tauri::command]
pub fn load_document_history(
    history_id: i64,
    state: State<'_, AppState>,
) -> Result<DocumentHistoryContent, AppError> {
    let current = lock_state(&state)?;
    let library = current
        .as_ref()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    read_history_content(&library.conn, history_id)
}

#[tauri::command]
pub fn restore_document_history(
    history_id: i64,
    base_revision: i64,
    state: State<'_, AppState>,
) -> Result<DocumentHistoryRestore, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    restore_history(&mut library.conn, history_id, base_revision)
}

#[tauri::command]
pub fn prune_document_history(
    document_id: String,
    state: State<'_, AppState>,
) -> Result<PruneHistoryReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    prune_history(&mut library.conn, &document_id)
}

#[tauri::command]
pub fn project_diagnostics(state: State<'_, AppState>) -> Result<ProjectDiagnostics, AppError> {
    let current = lock_state(&state)?;
    let library = current
        .as_ref()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    read_diagnostics(&library.conn, &library.path)
}

#[tauri::command]
pub fn drill_backup(backup_path: String) -> DrillReport {
    run_drill(Path::new(&backup_path))
}

#[tauri::command]
pub fn compare_backup_content(
    backup_path: String,
    state: State<'_, AppState>,
) -> Result<DrillComparison, AppError> {
    let current = lock_state(&state)?;
    let library = current
        .as_ref()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    compare_with_backup(Path::new(&backup_path), &library.conn)
}

#[tauri::command]
pub fn probe_project_write(state: State<'_, AppState>) -> Result<WriteProbeReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    Ok(run_write_probe(&mut library.conn))
}

#[tauri::command]
pub fn archive_deleted_entity(
    book_id: String,
    volume_id: Option<String>,
    kind: String,
    title: String,
    payload: String,
    state: State<'_, AppState>,
) -> Result<DeletedEntityMeta, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    archive_trash(
        &mut library.conn,
        &book_id,
        volume_id.as_deref(),
        &kind,
        &title,
        &payload,
    )
}

#[tauri::command]
pub fn list_deleted_entities(
    limit: Option<i64>,
    state: State<'_, AppState>,
) -> Result<Vec<DeletedEntityMeta>, AppError> {
    let current = lock_state(&state)?;
    let library = current
        .as_ref()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    list_trash(&library.conn, limit.unwrap_or(200))
}

#[tauri::command]
pub fn load_deleted_entity(
    id: i64,
    state: State<'_, AppState>,
) -> Result<DeletedEntityPayload, AppError> {
    let current = lock_state(&state)?;
    let library = current
        .as_ref()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    load_trash(&library.conn, id)
}

#[tauri::command]
pub fn delete_deleted_entity(id: i64, state: State<'_, AppState>) -> Result<(), AppError> {
    let current = lock_state(&state)?;
    let library = current
        .as_ref()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    delete_trash(&library.conn, id)
}

#[tauri::command]
pub fn preview_workspace_import(path: String) -> Result<ImportReport, AppError> {
    preview_import(Path::new(&path))
}

#[tauri::command]
pub fn export_workspace_file(path: String, contents: String) -> Result<ExportReport, AppError> {
    write_export(Path::new(&path), &contents)
}

#[tauri::command]
pub fn diagnose_workspace_import(path: String) -> WorkspaceDiagnostics {
    run_diagnose(Path::new(&path))
}

#[tauri::command]
pub fn export_text_file(path: String, contents: String) -> Result<TextExportReport, AppError> {
    write_text_export(Path::new(&path), &contents)
}

#[tauri::command]
pub fn import_workspace(
    path: String,
    state: State<'_, AppState>,
) -> Result<ImportReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .as_mut()
        .ok_or_else(|| AppError::Other("请先打开一个空项目文件".into()))?;
    let report = import_workspace_file(&mut library.conn, Path::new(&path))?;
    if let Err(error) = maybe_startup_backup(&library.conn, &library.path) {
        log::warn!("导入后自动备份失败: {error}");
    }
    Ok(report)
}

#[tauri::command]
pub fn search_documents(
    query: String,
    limit: Option<i64>,
    state: State<'_, AppState>,
) -> Result<Vec<SearchHit>, AppError> {
    let current = lock_state(&state)?;
    let library = current
        .as_ref()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    search_library(&library.conn, &query, limit.unwrap_or(30))
}

#[tauri::command]
pub fn list_backups(state: State<'_, AppState>) -> Result<Vec<BackupInfo>, AppError> {
    let current = lock_state(&state)?;
    let library = current
        .as_ref()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    list_library_backups(&library.path)
}

#[tauri::command]
pub fn create_backup(kind: String, state: State<'_, AppState>) -> Result<BackupInfo, AppError> {
    if kind != "manual" {
        return Err(AppError::Other("界面只能创建手动备份".into()));
    }
    let current = lock_state(&state)?;
    let library = current
        .as_ref()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    create_library_backup(&library.conn, &library.path, &kind)
}

#[tauri::command]
pub fn restore_backup(
    backup_path: String,
    state: State<'_, AppState>,
) -> Result<RestoreReport, AppError> {
    let mut current = lock_state(&state)?;
    let library = current
        .take()
        .ok_or_else(|| AppError::Other("请先打开一个项目文件".into()))?;
    let library_path = library.path.clone();
    let backup_path = PathBuf::from(backup_path);

    let restored = validate_backup_for_library(&library_path, &backup_path)?;
    let pre_restore = create_library_backup(&library.conn, &library_path, "pre-restore")?;
    checkpoint(&library.conn)?;
    drop(library);

    if let Err(error) = replace_with_backup(&library_path, &backup_path) {
        if let Ok(original) = open_library_db(&library_path) {
            *current = Some(original);
        }
        return Err(AppError::Other(format!(
            "恢复备份失败，当前项目未替换: {error}"
        )));
    }

    match open_library_db(&library_path) {
        Ok(restored_library) => {
            let summary = restored_library.summary()?;
            *current = Some(restored_library);
            Ok(RestoreReport {
                summary,
                pre_restore_backup: pre_restore,
                restored,
            })
        }
        Err(error) => {
            let rollback = replace_with_backup(&library_path, Path::new(&pre_restore.path));
            match rollback.and_then(|_| open_library_db(&library_path)) {
                Ok(rollback_library) => {
                    *current = Some(rollback_library);
                    Err(AppError::Other(format!(
                        "恢复后无法打开项目（{error}），已回滚到恢复前备份"
                    )))
                }
                Err(rollback_error) => Err(AppError::Other(format!(
                    "恢复失败（{error}），回滚也失败（{rollback_error}）。恢复前备份仍保存在 {}",
                    pre_restore.path
                ))),
            }
        }
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreReport {
    pub summary: LibrarySummary,
    pub pre_restore_backup: BackupInfo,
    pub restored: BackupInfo,
}

/// 启动自动打开最近项目前检查文件是否存在，避免把已删除路径重新建成空库。
#[tauri::command]
pub fn project_file_exists(path: String) -> bool {
    Path::new(&path).is_file()
}

#[tauri::command]
pub fn ai_get_status() -> AiStatus {
    crate::ai::status()
}

#[tauri::command]
pub fn ai_set_api_key(key: String) -> Result<(), AiError> {
    crate::ai::set_api_key(&key)
}

#[tauri::command]
pub fn ai_delete_api_key() -> Result<(), AiError> {
    crate::ai::delete_api_key()
}

#[tauri::command]
pub async fn ai_review_chapter(
    app: AppHandle,
    jobs: State<'_, AiJobState>,
    request: AiReviewRequest,
) -> Result<AiReviewResponse, AiError> {
    let cancelled = jobs.cancelled.clone();
    let job_id = request.job_id.clone();
    let on_progress = move |done: usize, total: usize| {
        let _ = app.emit(
            AI_PROGRESS_EVENT,
            AiReviewProgress {
                job_id: job_id.clone(),
                done,
                total,
            },
        );
    };
    crate::ai::review_chapter(request, cancelled, on_progress).await
}

#[tauri::command]
pub fn ai_cancel_review(jobs: State<'_, AiJobState>, job_id: String) -> Result<(), AiError> {
    jobs.cancelled
        .lock()
        .map_err(|_| AiError {
            code: "ai-cancelled".into(),
            message: "取消状态锁已损坏".into(),
            retry_after: None,
        })?
        .insert(job_id);
    Ok(())
}

#[tauri::command]
pub fn app_info() -> AppInfo {
    AppInfo {
        name: "麦基创作".into(),
        version: env!("CARGO_PKG_VERSION").into(),
        schema_version: 7,
        auto_open_last_project: std::env::var("MCKEE_DISABLE_AUTO_OPEN")
            .map(|value| value != "1")
            .unwrap_or(true),
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub schema_version: i64,
    /// 桌面启动时是否自动打开最近项目；冒烟/基准可设环境变量关闭。
    pub auto_open_last_project: bool,
}
