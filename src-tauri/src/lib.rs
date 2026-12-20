mod ai;
mod backups;
mod commands;
mod db;
mod diagnostics;
mod documents;
mod import;
mod preview;
mod read;
mod search;
mod structure;
mod trash;

use commands::AppState;
use tauri::{Manager, RunEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(
            tauri_plugin_log::Builder::default()
                .level(log::LevelFilter::Info)
                .build(),
        )
        .manage(AppState::default())
        .manage(ai::AiJobState::default())
        .invoke_handler(tauri::generate_handler![
            commands::open_library,
            commands::preview_library,
            commands::discard_empty_project,
            commands::close_library,
            commands::library_status,
            commands::load_library_books,
            commands::load_document_index,
            commands::save_documents,
            commands::sync_structure,
            commands::apply_structure_edits,
            commands::save_scene_structure,
            commands::delete_scene_structure,
            commands::sync_chapter_mappings,
            commands::save_volume_structure,
            commands::save_free_zone_structure,
            commands::save_segment_structure,
            commands::delete_segment_structure,
            commands::save_character_structure,
            commands::delete_character_structure,
            commands::save_location_structure,
            commands::delete_location_structure,
            commands::save_event_structure,
            commands::delete_event_structure,
            commands::save_connection_structure,
            commands::delete_connection_structure,
            commands::save_organization_structure,
            commands::delete_organization_structure,
            commands::save_membership_structure,
            commands::delete_membership_structure,
            commands::save_character_relation_structure,
            commands::delete_character_relation_structure,
            commands::save_act_structure,
            commands::delete_act_structure,
            commands::delete_volume_structure,
            commands::delete_chapter_structure,
            commands::save_protagonist_structure,
            commands::save_subline_structure,
            commands::delete_subline_structure,
            commands::save_subline_act_structure,
            commands::delete_subline_act_structure,
            commands::save_book_meta_structure,
            commands::save_act_kinds_structure,
            commands::save_subline_act_kinds_structure,
            commands::search_documents,
            commands::snapshot_documents,
            commands::list_document_history,
            commands::load_document_history,
            commands::restore_document_history,
            commands::prune_document_history,
            commands::project_diagnostics,
            commands::drill_backup,
            commands::compare_backup_content,
            commands::probe_project_write,
            commands::archive_deleted_entity,
            commands::list_deleted_entities,
            commands::load_deleted_entity,
            commands::delete_deleted_entity,
            commands::list_backups,
            commands::create_backup,
            commands::restore_backup,
            commands::preview_workspace_import,
            commands::export_workspace_file,
            commands::diagnose_workspace_import,
            commands::export_text_file,
            commands::import_workspace,
            commands::project_file_exists,
            commands::ai_get_status,
            commands::ai_set_api_key,
            commands::ai_delete_api_key,
            commands::ai_review_chapter,
            commands::ai_cancel_review,
            commands::app_info
        ])
        .build(tauri::generate_context!())
        .expect("error while building the McKee application")
        .run(|app_handle, event| {
            if matches!(event, RunEvent::Exit) {
                // 窗口正常关闭也要清理会话标记，避免下次误报异常退出。
                if let Some(state) = app_handle.try_state::<AppState>()
                    && let Ok(mut current) = state.current.lock()
                    && let Some(library) = current.take()
                {
                    let _ = db::checkpoint(&library.conn);
                    drop(library);
                }
            }
        });
}
