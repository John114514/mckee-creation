use crate::db::AppError;
use crate::documents::{DocumentMeta, load_document_metas};
use crate::import::{content_hash, word_count};
use crate::read::{
    ActData, BookData, ChapterData, CharacterData, ConnectionData, EventData, FreeZoneData,
    LineData, LocationData, MembershipData, OrganizationData, RelationData, SceneContainer, SceneData,
    SegmentData, VolumeData,
};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

/// M3 结构同步。
///
/// 前端把完整结构快照发过来；Rust 在一个事务里重建该书的规范化结构行，
/// 但保留已有文档正文/revision。新增实体会创建缺失文档，删除实体会清理
/// 孤立文档与历史。正文保存仍由 `documents.rs` 负责。

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StructureSyncReport {
    pub created_documents: i64,
    pub deleted_documents: i64,
    /// 本次新建的文档 id，供前端标记为待保存。
    pub created_document_ids: Vec<String>,
    /// 仅新建文档的元数据，不再回传整库文档索引。
    pub created_document_metas: Vec<DocumentMeta>,
    /// 本次删除的文档 id；前端从本地索引中移除。
    pub deleted_document_ids: Vec<String>,
    pub warnings: Vec<String>,
}

/// 书籍级实体（人物/地点/事件/组织/关系/连接/主角）的规范哈希。
/// 不包含书名等纯元数据，避免改标题触发全量结构重建。
fn entities_hash(book: &BookData) -> String {
    entities_hash_parts(
        &book.protagonist_id,
        &book.characters,
        &book.locations,
        &book.events,
        &book.organizations,
        &book.memberships,
        &book.character_relations,
        &book.connections,
    )
}

#[allow(clippy::too_many_arguments)]
fn entities_hash_parts(
    protagonist_id: &Option<String>,
    characters: &[CharacterData],
    locations: &[LocationData],
    events: &[EventData],
    organizations: &[OrganizationData],
    memberships: &[MembershipData],
    character_relations: &[RelationData],
    connections: &[ConnectionData],
) -> String {
    let value = json!({
        "protagonistId": protagonist_id,
        "characters": characters,
        "locations": locations,
        "events": events,
        "organizations": organizations,
        "memberships": memberships,
        "characterRelations": character_relations,
        "connections": connections,
    });
    content_hash(&serde_json::to_string(&value).unwrap_or_default())
}

/// 哈希视图：只借用结构字段，不复制正文与大纲文本。
/// 字段顺序与 `read.rs` 中的 `Serialize` 结构保持一致，保证哈希值可迁移。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OutlineVersionHashView<'a> {
    id: &'a str,
    name: &'a str,
    text: &'a str,
    revision: i64,
    created_at: i64,
    updated_at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SceneHashView<'a> {
    id: &'a str,
    volume_id: &'a str,
    container: &'a SceneContainer,
    order: i64,
    title: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    location_id: Option<&'a str>,
    story_time: &'a str,
    character_ids: &'a [String],
    outline_versions: Vec<OutlineVersionHashView<'a>>,
    active_outline_version_id: &'a str,
    draft: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    draft_based_on_outline_version_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    draft_based_on_revision: Option<i64>,
    status: &'a str,
    sub_act_ids: &'a [String],
    notes: &'a str,
    stale_body: bool,
}

fn scene_hash_view(scene: &SceneData) -> SceneHashView<'_> {
    SceneHashView {
        id: &scene.id,
        volume_id: &scene.volume_id,
        container: &scene.container,
        order: scene.order,
        title: &scene.title,
        location_id: scene.location_id.as_deref(),
        story_time: &scene.story_time,
        character_ids: &scene.character_ids,
        outline_versions: scene
            .outline_versions
            .iter()
            .map(|version| OutlineVersionHashView {
                id: &version.id,
                name: &version.name,
                text: "",
                revision: 0,
                created_at: 0,
                updated_at: 0,
            })
            .collect(),
        active_outline_version_id: &scene.active_outline_version_id,
        draft: "",
        draft_based_on_outline_version_id: scene
            .draft_based_on_outline_version_id
            .as_deref(),
        draft_based_on_revision: scene.draft_based_on_revision,
        status: &scene.status,
        sub_act_ids: &scene.sub_act_ids,
        notes: &scene.notes,
        stale_body: scene.stale_body,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MappingHashView<'a> {
    id: &'a str,
    scene_id: &'a str,
    coverage: &'a str,
    note: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    words: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChapterHashView<'a> {
    id: &'a str,
    volume_id: &'a str,
    index: i64,
    title: &'a str,
    text: &'a str,
    target_words: i64,
    status: &'a str,
    mappings: Vec<MappingHashView<'a>>,
}

fn chapter_hash_view(chapter: &ChapterData) -> ChapterHashView<'_> {
    ChapterHashView {
        id: &chapter.id,
        volume_id: &chapter.volume_id,
        index: chapter.index,
        title: &chapter.title,
        text: "",
        target_words: chapter.target_words,
        status: &chapter.status,
        mappings: chapter
            .mappings
            .iter()
            .map(|mapping| MappingHashView {
                id: &mapping.id,
                scene_id: &mapping.scene_id,
                coverage: &mapping.coverage,
                note: &mapping.note,
                words: mapping.words,
            })
            .collect(),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SegmentHashView<'a> {
    id: &'a str,
    act_id: &'a str,
    index: i64,
    title: &'a str,
    beat: &'a str,
    pace: &'a str,
    scene_ids: &'a [String],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ActHashView<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    line_id: Option<&'a str>,
    id: &'a str,
    kind: &'a str,
    summary: &'a str,
    entry: &'a str,
    exit: &'a str,
    turning_point: &'a str,
    target_words: i64,
    segments: Vec<SegmentHashView<'a>>,
    scene_ids: &'a [String],
}

fn act_hash_view(act: &ActData, clear_scene_ids: bool) -> ActHashView<'_> {
    ActHashView {
        line_id: act.line_id.as_deref(),
        id: &act.id,
        kind: &act.kind,
        summary: &act.summary,
        entry: &act.entry,
        exit: &act.exit,
        turning_point: &act.turning_point,
        target_words: act.target_words,
        segments: act
            .segments
            .iter()
            .map(|segment| SegmentHashView {
                id: &segment.id,
                act_id: &segment.act_id,
                index: segment.index,
                title: &segment.title,
                beat: &segment.beat,
                pace: &segment.pace,
                scene_ids: if clear_scene_ids {
                    &[]
                } else {
                    &segment.scene_ids
                },
            })
            .collect(),
        scene_ids: if clear_scene_ids {
            &[]
        } else {
            &act.scene_ids
        },
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LineHashView<'a> {
    id: &'a str,
    name: &'a str,
    kind: &'a str,
    color: &'a str,
    theme: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    parent_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    start_before_main: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    recall_scene_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    start_note: Option<&'a str>,
    acts: Vec<ActHashView<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FreeZoneHashView<'a> {
    id: &'a str,
    title: &'a str,
    note: &'a str,
    position: i64,
    scene_ids: &'a [String],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VolumeHashView<'a> {
    id: &'a str,
    book_id: &'a str,
    title: &'a str,
    order: i64,
    main_conflict: &'a str,
    volume_outline: &'a str,
    acts: Vec<ActHashView<'a>>,
    sublines: Vec<LineHashView<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    free_zone: Option<FreeZoneHashView<'a>>,
    scenes: Vec<SceneHashView<'a>>,
    chapters: Vec<ChapterHashView<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HashEntry<'a> {
    id: &'a str,
    hash: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VolumeStructureHashView<'a> {
    id: &'a str,
    book_id: &'a str,
    title: &'a str,
    order: i64,
    main_conflict: &'a str,
    volume_outline: &'a str,
    acts: Vec<ActHashView<'a>>,
    sublines: Vec<LineHashView<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    free_zone: Option<FreeZoneHashView<'a>>,
    scenes: Vec<HashEntry<'a>>,
    chapters: Vec<HashEntry<'a>>,
}

fn volume_hash_view(volume: &VolumeData) -> VolumeHashView<'_> {
    VolumeHashView {
        id: &volume.id,
        book_id: &volume.book_id,
        title: &volume.title,
        order: volume.order,
        main_conflict: &volume.main_conflict,
        volume_outline: "",
        acts: volume
            .acts
            .iter()
            .map(|act| act_hash_view(act, true))
            .collect(),
        sublines: volume
            .sublines
            .iter()
            .map(|line| LineHashView {
                id: &line.id,
                name: &line.name,
                kind: &line.kind,
                color: &line.color,
                theme: &line.theme,
                parent_id: line.parent_id.as_deref(),
                start_before_main: line.start_before_main,
                recall_scene_id: line.recall_scene_id.as_deref(),
                start_note: line.start_note.as_deref(),
                acts: line.acts.iter().map(|act| act_hash_view(act, true)).collect(),
            })
            .collect(),
        free_zone: volume.free_zone.as_ref().map(|zone| FreeZoneHashView {
            id: &zone.id,
            title: &zone.title,
            note: &zone.note,
            position: zone.position,
            scene_ids: &[],
        }),
        scenes: Vec::new(),
        chapters: Vec::new(),
    }
}

fn scene_structure_hash(scene: &SceneData) -> String {
    content_hash(&serde_json::to_string(&scene_hash_view(scene)).unwrap_or_default())
}

fn chapter_structure_hash(chapter: &ChapterData) -> String {
    content_hash(&serde_json::to_string(&chapter_hash_view(chapter)).unwrap_or_default())
}

/// 卷容器哈希：卷元数据、幕/场段/支线/游离区，不含场景与章。
///
/// 场段与游离区里的 `sceneIds` 由 scenes 行按 order_index 派生，不进入哈希；
/// 否则新增/删除/移动场景都会让整卷回退全量重建。
fn volume_container_hash(volume: &VolumeData) -> String {
    content_hash(&serde_json::to_string(&volume_hash_view(volume)).unwrap_or_default())
}

/// 卷结构哈希：由场景/章的结构哈希列表组成，不再重复序列化整卷场景。
fn volume_structure_hash(
    volume: &VolumeData,
    scene_hashes: &HashMap<String, String>,
    chapter_hashes: &HashMap<String, String>,
) -> String {
    let acts = volume
        .acts
        .iter()
        .map(|act| act_hash_view(act, false))
        .collect();
    let sublines = volume
        .sublines
        .iter()
        .map(|line| LineHashView {
            id: &line.id,
            name: &line.name,
            kind: &line.kind,
            color: &line.color,
            theme: &line.theme,
            parent_id: line.parent_id.as_deref(),
            start_before_main: line.start_before_main,
            recall_scene_id: line.recall_scene_id.as_deref(),
            start_note: line.start_note.as_deref(),
            acts: line
                .acts
                .iter()
                .map(|act| act_hash_view(act, false))
                .collect(),
        })
        .collect();
    let view = VolumeStructureHashView {
        id: &volume.id,
        book_id: &volume.book_id,
        title: &volume.title,
        order: volume.order,
        main_conflict: &volume.main_conflict,
        volume_outline: "",
        acts,
        sublines,
        free_zone: volume.free_zone.as_ref().map(|zone| FreeZoneHashView {
            id: &zone.id,
            title: &zone.title,
            note: &zone.note,
            position: zone.position,
            scene_ids: &zone.scene_ids,
        }),
        scenes: volume
            .scenes
            .iter()
            .map(|scene| HashEntry {
                id: &scene.id,
                hash: scene_hashes.get(&scene.id).map(String::as_str).unwrap_or(""),
            })
            .collect(),
        chapters: volume
            .chapters
            .iter()
            .map(|chapter| HashEntry {
                id: &chapter.id,
                hash: chapter_hashes
                    .get(&chapter.id)
                    .map(String::as_str)
                    .unwrap_or(""),
            })
            .collect(),
    };
    content_hash(&serde_json::to_string(&view).unwrap_or_default())
}

pub fn sync_structure(
    conn: &mut Connection,
    books: &[BookData],
) -> Result<StructureSyncReport, AppError> {
    let tx = conn.transaction()?;
    let now = now_secs();
    let mut report = StructureSyncReport {
        created_documents: 0,
        deleted_documents: 0,
        created_document_ids: Vec::new(),
        created_document_metas: Vec::new(),
        deleted_document_ids: Vec::new(),
        warnings: Vec::new(),
    };

    for book in books {
        sync_book(&tx, book, now, &mut report)?;
    }

    let fk_errors: i64 = tx
        .prepare("SELECT COUNT(*) FROM pragma_foreign_key_check")?
        .query_row([], |row| row.get(0))
        .unwrap_or(0);
    if fk_errors > 0 {
        return Err(AppError::Other(format!(
            "结构同步后外键检查失败：{fk_errors} 处"
        )));
    }

    tx.commit()?;
    report.created_document_metas =
        load_document_metas(conn, &report.created_document_ids)?;
    Ok(report)
}

/// 细粒度结构命令。
///
/// 场景增删改与章映射各自独立提交，不再要求前端发送整库快照。
/// 命令只写目标实体：场景不删除行（避免级联丢失章映射），章映射只替换
/// 目标章的映射；卷结构哈希置空，下一次整库同步会用增量 diff 校准。
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum StructureEdit {
    SaveScene {
        book_id: String,
        volume_id: String,
        scene: Box<SceneData>,
    },
    DeleteScene {
        book_id: String,
        scene_id: String,
    },
    SaveChapter {
        book_id: String,
        volume_id: String,
        chapter: Box<ChapterData>,
    },
    SaveVolume {
        book_id: String,
        volume: Box<VolumeData>,
    },
    SaveFreeZone {
        book_id: String,
        volume_id: String,
        free_zone: FreeZoneData,
    },
    SaveSegment {
        book_id: String,
        volume_id: String,
        act_id: String,
        segment: SegmentData,
    },
    DeleteSegment {
        book_id: String,
        segment_id: String,
    },
    SaveCharacter {
        book_id: String,
        character: CharacterData,
    },
    DeleteCharacter {
        book_id: String,
        character_id: String,
    },
    SaveLocation {
        book_id: String,
        location: LocationData,
    },
    DeleteLocation {
        book_id: String,
        location_id: String,
    },
    SaveEvent {
        book_id: String,
        event: EventData,
    },
    DeleteEvent {
        book_id: String,
        event_id: String,
    },
    SaveConnection {
        book_id: String,
        connection: ConnectionData,
    },
    DeleteConnection {
        book_id: String,
        connection_id: String,
    },
    SaveOrganization {
        book_id: String,
        organization: OrganizationData,
    },
    DeleteOrganization {
        book_id: String,
        organization_id: String,
    },
    SaveMembership {
        book_id: String,
        membership: MembershipData,
    },
    DeleteMembership {
        book_id: String,
        membership_id: String,
    },
    SaveCharacterRelation {
        book_id: String,
        relation: RelationData,
    },
    DeleteCharacterRelation {
        book_id: String,
        relation_id: String,
    },
    SaveAct {
        book_id: String,
        volume_id: String,
        act: Box<ActData>,
    },
    DeleteAct {
        book_id: String,
        act_id: String,
    },
    DeleteVolume {
        book_id: String,
        volume_id: String,
    },
    DeleteChapter {
        book_id: String,
        chapter_id: String,
    },
    SaveProtagonist {
        book_id: String,
        protagonist_id: Option<String>,
    },
    SaveSubline {
        book_id: String,
        volume_id: String,
        line: Box<LineData>,
    },
    DeleteSubline {
        book_id: String,
        line_id: String,
    },
    SaveSublineAct {
        book_id: String,
        volume_id: String,
        line_id: String,
        act: Box<ActData>,
    },
    DeleteSublineAct {
        book_id: String,
        act_id: String,
    },
    SaveBookMeta {
        book_id: String,
        title: String,
        subtitle: String,
        genre: String,
        target_words: i64,
    },
    SaveActKinds {
        book_id: String,
        volume_id: String,
        assignments: Vec<ActKindAssignment>,
    },
    SaveSublineActKinds {
        book_id: String,
        line_id: String,
        assignments: Vec<ActKindAssignment>,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActKindAssignment {
    pub act_id: String,
    pub kind: String,
}

/// 批量命令携带的书籍实体快照，用于在细粒度实体编辑后刷新
/// `books.entities_hash`，避免下一次整库同步误判为“实体变化”而全量重建。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookEntitiesData {
    pub book_id: String,
    pub protagonist_id: Option<String>,
    pub characters: Vec<CharacterData>,
    pub locations: Vec<LocationData>,
    pub events: Vec<EventData>,
    pub organizations: Vec<OrganizationData>,
    pub memberships: Vec<MembershipData>,
    pub character_relations: Vec<RelationData>,
    pub connections: Vec<ConnectionData>,
}

pub fn apply_structure_edits(
    conn: &mut Connection,
    edits: &[StructureEdit],
    book_entities: &[BookEntitiesData],
) -> Result<StructureSyncReport, AppError> {
    let tx = conn.transaction()?;
    let now = now_secs();
    let mut report = StructureSyncReport {
        created_documents: 0,
        deleted_documents: 0,
        created_document_ids: Vec::new(),
        created_document_metas: Vec::new(),
        deleted_document_ids: Vec::new(),
        warnings: Vec::new(),
    };

    for edit in edits {
        match edit {
            StructureEdit::SaveScene {
                book_id,
                volume_id,
                scene,
            } => apply_save_scene(&tx, book_id, volume_id, scene, now, &mut report)?,
            StructureEdit::DeleteScene { book_id, scene_id } => {
                apply_delete_scene(&tx, book_id, scene_id, &mut report)?
            }
            StructureEdit::SaveChapter {
                book_id,
                volume_id,
                chapter,
            } => apply_save_chapter(&tx, book_id, volume_id, chapter, now, &mut report)?,
            StructureEdit::SaveVolume { book_id, volume } => {
                apply_save_volume(&tx, book_id, volume, now, &mut report)?
            }
            StructureEdit::SaveFreeZone {
                book_id,
                volume_id,
                free_zone,
            } => apply_save_free_zone(&tx, book_id, volume_id, free_zone)?,
            StructureEdit::SaveSegment {
                book_id,
                volume_id,
                act_id,
                segment,
            } => apply_save_segment(&tx, book_id, volume_id, act_id, segment, now)?,
            StructureEdit::DeleteSegment {
                book_id,
                segment_id,
            } => apply_delete_segment(&tx, book_id, segment_id, &mut report)?,
            StructureEdit::SaveCharacter { book_id, character } => {
                apply_save_character(&tx, book_id, character, now)?
            }
            StructureEdit::DeleteCharacter {
                book_id,
                character_id,
            } => apply_delete_character(&tx, book_id, character_id)?,
            StructureEdit::SaveLocation { book_id, location } => {
                apply_save_location(&tx, book_id, location, now)?
            }
            StructureEdit::DeleteLocation {
                book_id,
                location_id,
            } => apply_delete_location(&tx, book_id, location_id)?,
            StructureEdit::SaveEvent { book_id, event } => {
                apply_save_event(&tx, book_id, event, now, &mut report)?
            }
            StructureEdit::DeleteEvent { book_id, event_id } => {
                apply_delete_event(&tx, book_id, event_id)?
            }
            StructureEdit::SaveConnection {
                book_id,
                connection,
            } => apply_save_connection(&tx, book_id, connection, now, &mut report)?,
            StructureEdit::DeleteConnection {
                book_id,
                connection_id,
            } => apply_delete_connection(&tx, book_id, connection_id)?,
            StructureEdit::SaveOrganization {
                book_id,
                organization,
            } => apply_save_organization(&tx, book_id, organization, now)?,
            StructureEdit::DeleteOrganization {
                book_id,
                organization_id,
            } => apply_delete_organization(&tx, book_id, organization_id)?,
            StructureEdit::SaveMembership {
                book_id,
                membership,
            } => apply_save_membership(&tx, book_id, membership, now, &mut report)?,
            StructureEdit::DeleteMembership {
                book_id,
                membership_id,
            } => apply_delete_membership(&tx, book_id, membership_id)?,
            StructureEdit::SaveCharacterRelation {
                book_id,
                relation,
            } => apply_save_relation(&tx, book_id, relation, now, &mut report)?,
            StructureEdit::DeleteCharacterRelation {
                book_id,
                relation_id,
            } => apply_delete_relation(&tx, book_id, relation_id)?,
            StructureEdit::SaveAct {
                book_id,
                volume_id,
                act,
            } => apply_save_act(&tx, book_id, volume_id, act, now)?,
            StructureEdit::DeleteAct { book_id, act_id } => {
                apply_delete_act(&tx, book_id, act_id, &mut report)?
            }
            StructureEdit::DeleteVolume {
                book_id,
                volume_id,
            } => apply_delete_volume(&tx, book_id, volume_id, &mut report)?,
            StructureEdit::DeleteChapter {
                book_id,
                chapter_id,
            } => apply_delete_chapter(&tx, book_id, chapter_id, &mut report)?,
            StructureEdit::SaveProtagonist {
                book_id,
                protagonist_id,
            } => apply_save_protagonist(&tx, book_id, protagonist_id.as_deref())?,
            StructureEdit::SaveSubline {
                book_id,
                volume_id,
                line,
            } => apply_save_subline(&tx, book_id, volume_id, line, now, &mut report)?,
            StructureEdit::DeleteSubline { book_id, line_id } => {
                apply_delete_subline(&tx, book_id, line_id)?
            }
            StructureEdit::SaveSublineAct {
                book_id,
                volume_id,
                line_id,
                act,
            } => apply_save_subline_act(&tx, book_id, volume_id, line_id, act, now, &mut report)?,
            StructureEdit::DeleteSublineAct { book_id, act_id } => {
                apply_delete_subline_act(&tx, book_id, act_id)?
            }
            StructureEdit::SaveBookMeta {
                book_id,
                title,
                subtitle,
                genre,
                target_words,
            } => apply_save_book_meta(
                &tx,
                book_id,
                title,
                subtitle,
                genre,
                *target_words,
                now,
            )?,
            StructureEdit::SaveActKinds {
                book_id,
                volume_id,
                assignments,
            } => apply_save_act_kinds(&tx, book_id, volume_id, assignments)?,
            StructureEdit::SaveSublineActKinds {
                book_id,
                line_id,
                assignments,
            } => apply_save_subline_act_kinds(&tx, book_id, line_id, assignments)?,
        }
    }

    for entities in book_entities {
        let hash = entities_hash_parts(
            &entities.protagonist_id,
            &entities.characters,
            &entities.locations,
            &entities.events,
            &entities.organizations,
            &entities.memberships,
            &entities.character_relations,
            &entities.connections,
        );
        tx.execute(
            "UPDATE books SET entities_hash = ?1, updated_at = ?2 WHERE id = ?3",
            params![hash, now, entities.book_id],
        )?;
    }

    let fk_errors: i64 = tx
        .prepare("SELECT COUNT(*) FROM pragma_foreign_key_check")?
        .query_row([], |row| row.get(0))
        .unwrap_or(0);
    if fk_errors > 0 {
        return Err(AppError::Other(format!(
            "结构命令执行后外键检查失败：{fk_errors} 处"
        )));
    }

    tx.commit()?;
    report.created_document_metas =
        load_document_metas(conn, &report.created_document_ids)?;
    Ok(report)
}

fn ensure_book(tx: &Transaction<'_>, book_id: &str) -> Result<(), AppError> {
    let exists: bool = tx
        .query_row(
            "SELECT 1 FROM books WHERE id = ?1",
            [book_id],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);
    if exists {
        Ok(())
    } else {
        Err(AppError::Other(format!("结构命令的书 {book_id} 不存在")))
    }
}

fn ensure_volume(
    tx: &Transaction<'_>,
    book_id: &str,
    volume_id: &str,
) -> Result<(), AppError> {
    let exists: bool = tx
        .query_row(
            "SELECT 1 FROM volumes WHERE id = ?1 AND book_id = ?2",
            params![volume_id, book_id],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);
    if exists {
        Ok(())
    } else {
        Err(AppError::Other(format!(
            "结构命令的卷 {volume_id} 不属于书 {book_id}"
        )))
    }
}

#[allow(clippy::too_many_arguments)]
fn ensure_scene_document(
    tx: &Transaction<'_>,
    book_id: &str,
    id: &str,
    kind: &str,
    owner_id: &str,
    content: &str,
    revision: i64,
    created_at: i64,
    updated_at: i64,
    report: &mut StructureSyncReport,
) -> Result<(), AppError> {
    let exists: bool = tx
        .query_row("SELECT 1 FROM documents WHERE id = ?1", [id], |_| Ok(true))
        .optional()?
        .unwrap_or(false);
    if exists {
        return Ok(());
    }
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
            word_count(content),
            revision,
            content_hash(content),
            created_at,
            updated_at
        ],
    )?;
    report.created_documents += 1;
    report.created_document_ids.push(id.to_string());
    Ok(())
}

fn apply_save_scene(
    tx: &Transaction<'_>,
    book_id: &str,
    volume_id: &str,
    scene: &SceneData,
    now: i64,
    report: &mut StructureSyncReport,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    ensure_volume(tx, book_id, volume_id)?;
    if scene.volume_id != volume_id {
        return Err(AppError::Other(format!(
            "场景 {} 属于卷 {}，与命令指定的卷 {volume_id} 不一致",
            scene.id, scene.volume_id
        )));
    }

    let (container_type, segment_id, free_zone_id) = match &scene.container {
        SceneContainer::Segment { segment_id } => {
            let valid: bool = tx
                .query_row(
                    "SELECT 1
                     FROM segments s
                     JOIN acts a ON a.id = s.act_id
                     WHERE s.id = ?1 AND a.volume_id = ?2 AND a.line_id IS NULL",
                    params![segment_id, volume_id],
                    |_| Ok(true),
                )
                .optional()?
                .unwrap_or(false);
            if !valid {
                return Err(AppError::Other(format!(
                    "场景 {} 指向不属于本卷的场段 {}",
                    scene.id, segment_id
                )));
            }
            ("segment", Some(segment_id.clone()), None)
        }
        SceneContainer::Free { free_zone_id } => {
            let valid: bool = tx
                .query_row(
                    "SELECT 1 FROM free_zones WHERE id = ?1 AND volume_id = ?2",
                    params![free_zone_id, volume_id],
                    |_| Ok(true),
                )
                .optional()?
                .unwrap_or(false);
            if !valid {
                return Err(AppError::Other(format!(
                    "场景 {} 指向不存在的游离区 {}",
                    scene.id, free_zone_id
                )));
            }
            ("free", None, Some(free_zone_id.clone()))
        }
    };

    let location_id = match &scene.location_id {
        Some(id) => {
            let valid: bool = tx
                .query_row(
                    "SELECT 1 FROM locations WHERE id = ?1 AND book_id = ?2",
                    params![id, book_id],
                    |_| Ok(true),
                )
                .optional()?
                .unwrap_or(false);
            if valid {
                Some(id.clone())
            } else {
                report
                    .warnings
                    .push(format!("场景 {} 的地点不存在，已置空", scene.id));
                None
            }
        }
        None => None,
    };

    for version in &scene.outline_versions {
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
        ensure_scene_document(
            tx,
            book_id,
            &version.id,
            "scene_outline_version",
            &scene.id,
            &version.text,
            version.revision.max(1),
            created,
            updated,
            report,
        )?;
    }
    ensure_scene_document(
        tx,
        book_id,
        &document_id("scene-draft", &scene.id),
        "scene_draft",
        &scene.id,
        &scene.draft,
        1,
        now,
        now,
        report,
    )?;

    let active_outline = scene
        .outline_versions
        .iter()
        .any(|version| version.id == scene.active_outline_version_id)
        .then(|| scene.active_outline_version_id.clone());
    let draft_based_on = scene
        .draft_based_on_outline_version_id
        .as_ref()
        .filter(|id| scene.outline_versions.iter().any(|version| &version.id == *id))
        .cloned();

    let existing_volume: Option<String> = tx
        .query_row("SELECT volume_id FROM scenes WHERE id = ?1", [&scene.id], |row| {
            row.get(0)
        })
        .optional()?;
    if let Some(existing) = existing_volume {
        if existing != volume_id {
            return Err(AppError::Other(format!(
                "场景 {} 已存在于卷 {existing}，不能移动到卷 {volume_id}",
                scene.id
            )));
        }
        tx.execute(
            "UPDATE scenes
             SET container_type = ?1, segment_id = ?2, free_zone_id = ?3,
                 order_index = ?4, title = ?5, location_id = ?6,
                 story_time = ?7, active_outline_document_id = ?8,
                 draft_based_on_document_id = ?9, draft_based_on_revision = ?10,
                 status = ?11, notes = ?12, stale_body = ?13,
                 updated_at = ?14, structure_hash = ?15
             WHERE id = ?16",
            params![
                container_type,
                segment_id,
                free_zone_id,
                scene.order,
                scene.title,
                location_id,
                scene.story_time,
                active_outline,
                draft_based_on,
                scene.draft_based_on_revision,
                scene.status,
                scene.notes,
                i64::from(scene.stale_body),
                now,
                scene_structure_hash(scene),
                scene.id
            ],
        )?;
    } else {
        tx.execute(
            "INSERT INTO scenes
               (id, volume_id, container_type, segment_id, free_zone_id,
                order_index, title, location_id, story_time,
                active_outline_document_id, draft_based_on_document_id,
                draft_based_on_revision, status, notes, stale_body,
                created_at, updated_at, structure_hash)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11,
                     ?12, ?13, ?14, ?15, ?16, ?16, ?17)",
            params![
                scene.id,
                volume_id,
                container_type,
                segment_id,
                free_zone_id,
                scene.order,
                scene.title,
                location_id,
                scene.story_time,
                active_outline,
                draft_based_on,
                scene.draft_based_on_revision,
                scene.status,
                scene.notes,
                i64::from(scene.stale_body),
                now,
                scene_structure_hash(scene)
            ],
        )?;
    }

    // 大纲版本：已有文档保留正文与 revision，只同步名称与版本行；移除的版本
    // 连同文档一起清理。
    let existing_versions: HashSet<String> = {
        let mut statement =
            tx.prepare("SELECT document_id FROM scene_outline_versions WHERE scene_id = ?1")?;
        statement
            .query_map([&scene.id], |row| row.get::<_, String>(0))?
            .collect::<Result<_, _>>()?
    };
    let incoming_versions: HashSet<String> = scene
        .outline_versions
        .iter()
        .map(|version| version.id.clone())
        .collect();
    for version in &scene.outline_versions {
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
        if existing_versions.contains(&version.id) {
            tx.execute(
                "UPDATE scene_outline_versions
                 SET name = ?1, updated_at = MAX(updated_at, ?2)
                 WHERE document_id = ?3",
                params![version.name, updated, version.id],
            )?;
        } else {
            tx.execute(
                "INSERT INTO scene_outline_versions
                   (document_id, scene_id, name, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![version.id, scene.id, version.name, created, updated],
            )?;
        }
    }
    for document_id in existing_versions {
        if incoming_versions.contains(&document_id) {
            continue;
        }
        delete_document_row(tx, &document_id, report)?;
    }

    tx.execute(
        "DELETE FROM scene_characters WHERE scene_id = ?1",
        [&scene.id],
    )?;
    for character_id in &scene.character_ids {
        let valid: bool = tx
            .query_row(
                "SELECT 1 FROM characters WHERE id = ?1 AND book_id = ?2",
                params![character_id, book_id],
                |_| Ok(true),
            )
            .optional()?
            .unwrap_or(false);
        if valid {
            tx.execute(
                "INSERT OR IGNORE INTO scene_characters (scene_id, character_id)
                 VALUES (?1, ?2)",
                params![scene.id, character_id],
            )?;
        } else {
            report.warnings.push(format!(
                "场景 {} 的人物 {} 不存在，已跳过",
                scene.id, character_id
            ));
        }
    }

    tx.execute(
        "DELETE FROM scene_subline_tags WHERE scene_id = ?1",
        [&scene.id],
    )?;
    let mut act_ids = BTreeSet::new();
    for act_id in &scene.sub_act_ids {
        let valid: bool = tx
            .query_row(
                "SELECT 1
                 FROM acts a
                 JOIN volumes v ON v.id = a.volume_id
                 WHERE a.id = ?1 AND v.book_id = ?2 AND a.line_id IS NOT NULL",
                params![act_id, book_id],
                |_| Ok(true),
            )
            .optional()?
            .unwrap_or(false);
        if valid {
            act_ids.insert(act_id.clone());
        } else {
            report.warnings.push(format!(
                "场景 {} 的支线标记 {} 不存在，已跳过",
                scene.id, act_id
            ));
        }
    }
    for (position, act_id) in act_ids.into_iter().enumerate() {
        tx.execute(
            "INSERT OR IGNORE INTO scene_subline_tags (scene_id, act_id, position)
             VALUES (?1, ?2, ?3)",
            params![scene.id, act_id, position as i64],
        )?;
    }

    // 卷结构哈希失效，下一次整库同步会走卷内增量 diff。
    tx.execute(
        "UPDATE volumes SET structure_hash = '' WHERE id = ?1",
        [volume_id],
    )?;
    Ok(())
}

fn apply_delete_scene(
    tx: &Transaction<'_>,
    book_id: &str,
    scene_id: &str,
    report: &mut StructureSyncReport,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    let volume_id: Option<String> = tx
        .query_row(
            "SELECT s.volume_id
             FROM scenes s
             JOIN volumes v ON v.id = s.volume_id
             WHERE s.id = ?1 AND v.book_id = ?2",
            params![scene_id, book_id],
            |row| row.get(0),
        )
        .optional()?;
    let volume_id = match volume_id {
        Some(id) => id,
        None => {
            report
                .warnings
                .push(format!("要删除的场景 {scene_id} 已不存在，已跳过"));
            return Ok(());
        }
    };

    let version_documents: Vec<String> = {
        let mut statement =
            tx.prepare("SELECT document_id FROM scene_outline_versions WHERE scene_id = ?1")?;
        statement
            .query_map([scene_id], |row| row.get::<_, String>(0))?
            .collect::<Result<_, _>>()?
    };

    tx.execute(
        "DELETE FROM connections
         WHERE book_id = ?1
           AND ((from_type = 'scene' AND from_id = ?2)
                OR (to_type = 'scene' AND to_id = ?2))",
        params![book_id, scene_id],
    )?;
    tx.execute(
        "UPDATE events SET scene_id = NULL WHERE scene_id = ?1 AND book_id = ?2",
        params![scene_id, book_id],
    )?;
    let deleted = tx.execute("DELETE FROM scenes WHERE id = ?1", [scene_id])?;
    if deleted == 0 {
        report
            .warnings
            .push(format!("要删除的场景 {scene_id} 已不存在，已跳过"));
        return Ok(());
    }

    for document_id in version_documents
        .into_iter()
        .chain(std::iter::once(document_id("scene-draft", scene_id)))
    {
        delete_document_row(tx, &document_id, report)?;
    }

    tx.execute(
        "UPDATE volumes SET structure_hash = '' WHERE id = ?1",
        [&volume_id],
    )?;
    Ok(())
}

fn apply_save_chapter(
    tx: &Transaction<'_>,
    book_id: &str,
    volume_id: &str,
    chapter: &ChapterData,
    now: i64,
    report: &mut StructureSyncReport,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    ensure_volume(tx, book_id, volume_id)?;
    if chapter.volume_id != volume_id {
        return Err(AppError::Other(format!(
            "章 {} 属于卷 {}，与命令指定的卷 {volume_id} 不一致",
            chapter.id, chapter.volume_id
        )));
    }
    let exists: bool = tx
        .query_row(
            "SELECT 1
             FROM chapters c
             JOIN volumes v ON v.id = c.volume_id
             WHERE c.id = ?1 AND v.book_id = ?2",
            params![chapter.id, book_id],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);

    ensure_scene_document(
        tx,
        book_id,
        &document_id("chapter-text", &chapter.id),
        "chapter_text",
        &chapter.id,
        &chapter.text,
        1,
        now,
        now,
        report,
    )?;

    if exists {
        tx.execute(
            "UPDATE chapters
             SET order_index = ?1, title = ?2, target_words = ?3, status = ?4,
                 updated_at = ?5, structure_hash = ?6
             WHERE id = ?7",
            params![
                chapter.index,
                chapter.title,
                chapter.target_words,
                chapter.status,
                now,
                chapter_structure_hash(chapter),
                chapter.id
            ],
        )?;
    } else {
        tx.execute(
            "INSERT INTO chapters
               (id, volume_id, order_index, title, target_words, status,
                created_at, updated_at, structure_hash)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?8)",
            params![
                chapter.id,
                volume_id,
                chapter.index,
                chapter.title,
                chapter.target_words,
                chapter.status,
                now,
                chapter_structure_hash(chapter)
            ],
        )?;
    }

    tx.execute("DELETE FROM mappings WHERE chapter_id = ?1", [&chapter.id])?;
    for (position, mapping) in chapter.mappings.iter().enumerate() {
        let valid: bool = tx
            .query_row(
                "SELECT 1
                 FROM scenes s
                 JOIN volumes v ON v.id = s.volume_id
                 WHERE s.id = ?1 AND v.book_id = ?2",
                params![mapping.scene_id, book_id],
                |_| Ok(true),
            )
            .optional()?
            .unwrap_or(false);
        if !valid {
            report.warnings.push(format!(
                "章 {} 的映射场景 {} 不存在，已跳过",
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

    tx.execute(
        "UPDATE volumes SET structure_hash = '' WHERE id = ?1",
        [volume_id],
    )?;
    Ok(())
}

fn invalidate_volume(
    tx: &Transaction<'_>,
    volume_id: &str,
    container_changed: bool,
) -> Result<(), AppError> {
    if container_changed {
        tx.execute(
            "UPDATE volumes SET structure_hash = '', container_hash = '' WHERE id = ?1",
            [volume_id],
        )?;
    } else {
        tx.execute(
            "UPDATE volumes SET structure_hash = '' WHERE id = ?1",
            [volume_id],
        )?;
    }
    Ok(())
}

fn apply_save_volume(
    tx: &Transaction<'_>,
    book_id: &str,
    volume: &VolumeData,
    now: i64,
    report: &mut StructureSyncReport,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    if volume.book_id != book_id {
        return Err(AppError::Other(format!(
            "卷 {} 属于书 {}，与命令指定的书 {book_id} 不一致",
            volume.id, volume.book_id
        )));
    }
    let existing_book: Option<String> = tx
        .query_row(
            "SELECT book_id FROM volumes WHERE id = ?1",
            [&volume.id],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(existing_book) = existing_book {
        if existing_book != book_id {
            return Err(AppError::Other(format!(
                "卷 {} 属于书 {existing_book}，与命令指定的书 {book_id} 不一致",
                volume.id
            )));
        }
        // 已有卷只更新元数据；幕/场段/支线由各自命令维护。
        tx.execute(
            "UPDATE volumes
             SET title = ?1, order_index = ?2, main_conflict = ?3, updated_at = ?4
             WHERE id = ?5",
            params![
                volume.title,
                volume.order,
                volume.main_conflict,
                now,
                volume.id
            ],
        )?;
        return invalidate_volume(tx, &volume.id, true);
    }

    tx.execute(
        "INSERT INTO volumes
           (id, book_id, title, order_index, main_conflict, created_at,
            updated_at, structure_hash, container_hash)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, '', ?7)",
        params![
            volume.id,
            book_id,
            volume.title,
            volume.order,
            volume.main_conflict,
            now,
            volume_container_hash(volume)
        ],
    )?;
    ensure_scene_document(
        tx,
        book_id,
        &document_id("volume-outline", &volume.id),
        "volume_outline",
        &volume.id,
        &volume.volume_outline,
        1,
        now,
        now,
        report,
    )?;

    for act in &volume.acts {
        insert_act(tx, &volume.id, None, act, now)?;
    }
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
                i64::from(line.start_before_main.unwrap_or(false)),
                line.recall_scene_id,
                line.start_note.as_deref().unwrap_or(""),
                now
            ],
        )?;
        for act in &line.acts {
            insert_act(tx, &volume.id, Some(&line.id), act, now)?;
        }
    }
    if let Some(zone) = &volume.free_zone {
        tx.execute(
            "INSERT INTO free_zones (id, volume_id, title, note, position)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![zone.id, volume.id, zone.title, zone.note, zone.position],
        )?;
    }
    Ok(())
}

fn apply_save_free_zone(
    tx: &Transaction<'_>,
    book_id: &str,
    volume_id: &str,
    free_zone: &FreeZoneData,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    ensure_volume(tx, book_id, volume_id)?;
    let existing: Option<String> = tx
        .query_row(
            "SELECT id FROM free_zones WHERE volume_id = ?1",
            [volume_id],
            |row| row.get(0),
        )
        .optional()?;
    match existing {
        Some(id) if id != free_zone.id => Err(AppError::Other(format!(
            "卷 {volume_id} 已有游离区 {id}，不能替换为 {}",
            free_zone.id
        ))),
        Some(_) => {
            tx.execute(
                "UPDATE free_zones SET title = ?1, note = ?2, position = ?3 WHERE id = ?4",
                params![free_zone.title, free_zone.note, free_zone.position, free_zone.id],
            )?;
            Ok(())
        }
        None => {
            tx.execute(
                "INSERT INTO free_zones (id, volume_id, title, note, position)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    free_zone.id,
                    volume_id,
                    free_zone.title,
                    free_zone.note,
                    free_zone.position
                ],
            )?;
            Ok(())
        }
    }?;
    invalidate_volume(tx, volume_id, true)
}

fn apply_save_segment(
    tx: &Transaction<'_>,
    book_id: &str,
    volume_id: &str,
    act_id: &str,
    segment: &SegmentData,
    now: i64,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    ensure_volume(tx, book_id, volume_id)?;
    let act_valid: bool = tx
        .query_row(
            "SELECT 1 FROM acts
             WHERE id = ?1 AND volume_id = ?2 AND line_id IS NULL",
            params![act_id, volume_id],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);
    if !act_valid {
        return Err(AppError::Other(format!(
            "幕 {act_id} 不属于卷 {volume_id} 或不是主线幕"
        )));
    }
    if segment.act_id != act_id {
        return Err(AppError::Other(format!(
            "场段 {} 属于幕 {}，与命令指定的幕 {act_id} 不一致",
            segment.id, segment.act_id
        )));
    }
    let existing: Option<String> = tx
        .query_row(
            "SELECT act_id FROM segments WHERE id = ?1",
            [&segment.id],
            |row| row.get(0),
        )
        .optional()?;
    match existing {
        Some(existing_act) if existing_act != act_id => {
            return Err(AppError::Other(format!(
                "场段 {} 不能移动到其他幕",
                segment.id
            )));
        }
        Some(_) => {
            tx.execute(
                "UPDATE segments
                 SET position = ?1, title = ?2, beat = ?3, pace = ?4, updated_at = ?5
                 WHERE id = ?6",
                params![
                    segment.index,
                    segment.title,
                    segment.beat,
                    segment.pace,
                    now,
                    segment.id
                ],
            )?;
        }
        None => {
            tx.execute(
                "INSERT INTO segments
                   (id, act_id, position, title, beat, pace, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                params![
                    segment.id,
                    act_id,
                    segment.index,
                    segment.title,
                    segment.beat,
                    segment.pace,
                    now
                ],
            )?;
        }
    }
    // 幕/场段属于卷容器，容器哈希必须失效并在下次整库同步重建。
    invalidate_volume(tx, volume_id, true)
}

fn apply_delete_segment(
    tx: &Transaction<'_>,
    book_id: &str,
    segment_id: &str,
    report: &mut StructureSyncReport,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    let volume_id: Option<String> = tx
        .query_row(
            "SELECT a.volume_id
             FROM segments s
             JOIN acts a ON a.id = s.act_id
             JOIN volumes v ON v.id = a.volume_id
             WHERE s.id = ?1 AND v.book_id = ?2",
            params![segment_id, book_id],
            |row| row.get(0),
        )
        .optional()?;
    let volume_id = match volume_id {
        Some(id) => id,
        None => {
            report
                .warnings
                .push(format!("要删除的场段 {segment_id} 已不存在，已跳过"));
            return Ok(());
        }
    };

    let scene_ids: Vec<String> = {
        let mut statement = tx.prepare("SELECT id FROM scenes WHERE segment_id = ?1")?;
        statement
            .query_map([segment_id], |row| row.get::<_, String>(0))?
            .collect::<Result<_, _>>()?
    };
    let mut documents = Vec::new();
    for scene_id in &scene_ids {
        let mut statement =
            tx.prepare("SELECT document_id FROM scene_outline_versions WHERE scene_id = ?1")?;
        for document in statement.query_map([scene_id], |row| row.get::<_, String>(0))? {
            documents.push(document?);
        }
        documents.push(document_id("scene-draft", scene_id));
    }

    tx.execute(
        "DELETE FROM connections
         WHERE book_id = ?1
           AND ((from_type = 'segment' AND from_id = ?2)
                OR (to_type = 'segment' AND to_id = ?2))",
        params![book_id, segment_id],
    )?;
    for scene_id in &scene_ids {
        tx.execute(
            "DELETE FROM connections
             WHERE book_id = ?1
               AND ((from_type = 'scene' AND from_id = ?2)
                    OR (to_type = 'scene' AND to_id = ?2))",
            params![book_id, scene_id],
        )?;
        tx.execute(
            "UPDATE events SET scene_id = NULL WHERE scene_id = ?1 AND book_id = ?2",
            params![scene_id, book_id],
        )?;
    }

    let deleted = tx.execute("DELETE FROM segments WHERE id = ?1", [segment_id])?;
    if deleted == 0 {
        report
            .warnings
            .push(format!("要删除的场段 {segment_id} 已不存在，已跳过"));
        return Ok(());
    }
    for document in documents {
        delete_document_row(tx, &document, report)?;
    }
    invalidate_volume(tx, &volume_id, true)
}

fn apply_save_character(
    tx: &Transaction<'_>,
    book_id: &str,
    character: &CharacterData,
    now: i64,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    let exists: bool = tx
        .query_row(
            "SELECT 1 FROM characters WHERE id = ?1 AND book_id = ?2",
            params![character.id, book_id],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);
    if exists {
        tx.execute(
            "UPDATE characters
             SET name = ?1, role = ?2, description = ?3, arc = ?4, updated_at = ?5
             WHERE id = ?6",
            params![
                character.name,
                character.role,
                character.description,
                character.arc,
                now,
                character.id
            ],
        )?;
    } else {
        tx.execute(
            "INSERT INTO characters
               (id, book_id, name, role, description, arc, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            params![
                character.id,
                book_id,
                character.name,
                character.role,
                character.description,
                character.arc,
                now
            ],
        )?;
        let protagonist: Option<String> = tx
            .query_row(
                "SELECT protagonist_character_id FROM books WHERE id = ?1",
                [book_id],
                |row| row.get(0),
            )
            .optional()?
            .flatten();
        if protagonist.is_none() {
            tx.execute(
                "UPDATE books SET protagonist_character_id = ?1 WHERE id = ?2",
                params![character.id, book_id],
            )?;
        }
    }
    Ok(())
}

fn apply_delete_character(
    tx: &Transaction<'_>,
    book_id: &str,
    character_id: &str,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    tx.execute(
        "DELETE FROM characters WHERE id = ?1 AND book_id = ?2",
        params![character_id, book_id],
    )?;
    tx.execute(
        "UPDATE books SET protagonist_character_id = NULL
         WHERE id = ?1 AND protagonist_character_id = ?2",
        params![book_id, character_id],
    )?;
    Ok(())
}

fn apply_save_location(
    tx: &Transaction<'_>,
    book_id: &str,
    location: &LocationData,
    now: i64,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    let exists: bool = tx
        .query_row(
            "SELECT 1 FROM locations WHERE id = ?1 AND book_id = ?2",
            params![location.id, book_id],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);
    if exists {
        tx.execute(
            "UPDATE locations
             SET name = ?1, type = ?2, description = ?3, updated_at = ?4
             WHERE id = ?5",
            params![
                location.name,
                location.kind,
                location.description,
                now,
                location.id
            ],
        )?;
    } else {
        tx.execute(
            "INSERT INTO locations
               (id, book_id, name, type, description, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
            params![
                location.id,
                book_id,
                location.name,
                location.kind,
                location.description,
                now
            ],
        )?;
    }
    Ok(())
}

fn apply_delete_location(
    tx: &Transaction<'_>,
    book_id: &str,
    location_id: &str,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    tx.execute(
        "DELETE FROM locations WHERE id = ?1 AND book_id = ?2",
        params![location_id, book_id],
    )?;
    Ok(())
}

fn apply_save_event(
    tx: &Transaction<'_>,
    book_id: &str,
    event: &EventData,
    now: i64,
    report: &mut StructureSyncReport,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    let location_id = match &event.location_id {
        Some(id) => {
            let valid: bool = tx
                .query_row(
                    "SELECT 1 FROM locations WHERE id = ?1 AND book_id = ?2",
                    params![id, book_id],
                    |_| Ok(true),
                )
                .optional()?
                .unwrap_or(false);
            if valid { Some(id.clone()) } else {
                report
                    .warnings
                    .push(format!("事件 {} 的地点不存在，已置空", event.id));
                None
            }
        }
        None => None,
    };
    let scene_id = match &event.scene_id {
        Some(id) => {
            let valid: bool = tx
                .query_row(
                    "SELECT 1
                     FROM scenes s
                     JOIN volumes v ON v.id = s.volume_id
                     WHERE s.id = ?1 AND v.book_id = ?2",
                    params![id, book_id],
                    |_| Ok(true),
                )
                .optional()?
                .unwrap_or(false);
            if valid { Some(id.clone()) } else {
                report
                    .warnings
                    .push(format!("事件 {} 的场景不存在，已置空", event.id));
                None
            }
        }
        None => None,
    };

    let exists: bool = tx
        .query_row(
            "SELECT 1 FROM events WHERE id = ?1 AND book_id = ?2",
            params![event.id, book_id],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);
    if exists {
        tx.execute(
            "UPDATE events
             SET title = ?1, time = ?2, location_id = ?3, scene_id = ?4,
                 note = ?5, updated_at = ?6
             WHERE id = ?7",
            params![
                event.title,
                event.time,
                location_id,
                scene_id,
                event.note,
                now,
                event.id
            ],
        )?;
    } else {
        tx.execute(
            "INSERT INTO events
               (id, book_id, title, time, location_id, scene_id, note,
                created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
            params![
                event.id,
                book_id,
                event.title,
                event.time,
                location_id,
                scene_id,
                event.note,
                now
            ],
        )?;
    }
    tx.execute(
        "DELETE FROM event_characters WHERE event_id = ?1",
        [&event.id],
    )?;
    for character_id in &event.character_ids {
        let valid: bool = tx
            .query_row(
                "SELECT 1 FROM characters WHERE id = ?1 AND book_id = ?2",
                params![character_id, book_id],
                |_| Ok(true),
            )
            .optional()?
            .unwrap_or(false);
        if valid {
            tx.execute(
                "INSERT OR IGNORE INTO event_characters (event_id, character_id)
                 VALUES (?1, ?2)",
                params![event.id, character_id],
            )?;
        } else {
            report.warnings.push(format!(
                "事件 {} 的人物 {} 不存在，已跳过",
                event.id, character_id
            ));
        }
    }
    Ok(())
}

fn apply_delete_event(
    tx: &Transaction<'_>,
    book_id: &str,
    event_id: &str,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    tx.execute(
        "DELETE FROM events WHERE id = ?1 AND book_id = ?2",
        params![event_id, book_id],
    )?;
    Ok(())
}

fn connection_endpoint_exists(
    tx: &Transaction<'_>,
    book_id: &str,
    endpoint_type: &str,
    endpoint_id: &str,
) -> Result<bool, AppError> {
    let sql = match endpoint_type {
        "act" => {
            "SELECT 1 FROM acts a JOIN volumes v ON v.id = a.volume_id
             WHERE a.id = ?1 AND v.book_id = ?2"
        }
        "segment" => {
            "SELECT 1 FROM segments s JOIN acts a ON a.id = s.act_id
             JOIN volumes v ON v.id = a.volume_id
             WHERE s.id = ?1 AND v.book_id = ?2"
        }
        "scene" => {
            "SELECT 1 FROM scenes s JOIN volumes v ON v.id = s.volume_id
             WHERE s.id = ?1 AND v.book_id = ?2"
        }
        _ => return Ok(false),
    };
    Ok(tx
        .query_row(sql, params![endpoint_id, book_id], |_| Ok(true))
        .optional()?
        .unwrap_or(false))
}

fn apply_save_connection(
    tx: &Transaction<'_>,
    book_id: &str,
    connection: &ConnectionData,
    now: i64,
    report: &mut StructureSyncReport,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    if !connection_endpoint_exists(tx, book_id, &connection.from_type, &connection.from_id)?
        || !connection_endpoint_exists(tx, book_id, &connection.to_type, &connection.to_id)?
    {
        report.warnings.push(format!(
            "交汇连接 {} 的端点不存在，已跳过",
            connection.id
        ));
        return Ok(());
    }
    let exists: bool = tx
        .query_row(
            "SELECT 1 FROM connections WHERE id = ?1 AND book_id = ?2",
            params![connection.id, book_id],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);
    if exists {
        tx.execute(
            "UPDATE connections
             SET from_type = ?1, from_id = ?2, to_type = ?3, to_id = ?4,
                 kind = ?5, note = ?6, fulfilled = ?7, updated_at = ?8
             WHERE id = ?9",
            params![
                connection.from_type,
                connection.from_id,
                connection.to_type,
                connection.to_id,
                connection.kind,
                connection.note,
                i64::from(connection.fulfilled),
                now,
                connection.id
            ],
        )?;
    } else {
        tx.execute(
            "INSERT INTO connections
               (id, book_id, from_type, from_id, to_type, to_id, kind,
                note, fulfilled, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
            params![
                connection.id,
                book_id,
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
    }
    Ok(())
}

fn apply_delete_connection(
    tx: &Transaction<'_>,
    book_id: &str,
    connection_id: &str,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    tx.execute(
        "DELETE FROM connections WHERE id = ?1 AND book_id = ?2",
        params![connection_id, book_id],
    )?;
    Ok(())
}

fn row_belongs(
    tx: &Transaction<'_>,
    table: &str,
    id: &str,
    book_id: &str,
) -> Result<bool, AppError> {
    // table 只来自本文件内的固定字面量，不接受外部输入。
    let sql = format!("SELECT 1 FROM {table} WHERE id = ?1 AND book_id = ?2");
    Ok(tx
        .query_row(&sql, params![id, book_id], |_| Ok(true))
        .optional()?
        .unwrap_or(false))
}

fn apply_save_organization(
    tx: &Transaction<'_>,
    book_id: &str,
    organization: &OrganizationData,
    now: i64,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    let exists = row_belongs(tx, "organizations", &organization.id, book_id)?;
    if exists {
        tx.execute(
            "UPDATE organizations
             SET name = ?1, type = ?2, description = ?3, updated_at = ?4
             WHERE id = ?5",
            params![
                organization.name,
                organization.kind,
                organization.description,
                now,
                organization.id
            ],
        )?;
    } else {
        tx.execute(
            "INSERT INTO organizations
               (id, book_id, name, type, description, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
            params![
                organization.id,
                book_id,
                organization.name,
                organization.kind,
                organization.description,
                now
            ],
        )?;
    }
    Ok(())
}

fn apply_delete_organization(
    tx: &Transaction<'_>,
    book_id: &str,
    organization_id: &str,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    // memberships.organization_id 为 ON DELETE CASCADE，归属自动清理。
    tx.execute(
        "DELETE FROM organizations WHERE id = ?1 AND book_id = ?2",
        params![organization_id, book_id],
    )?;
    Ok(())
}

fn volume_belongs(
    tx: &Transaction<'_>,
    book_id: &str,
    volume_id: &str,
) -> Result<bool, AppError> {
    Ok(tx
        .query_row(
            "SELECT 1 FROM volumes WHERE id = ?1 AND book_id = ?2",
            params![volume_id, book_id],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false))
}

fn apply_save_membership(
    tx: &Transaction<'_>,
    book_id: &str,
    membership: &MembershipData,
    now: i64,
    report: &mut StructureSyncReport,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    let valid = row_belongs(tx, "characters", &membership.character_id, book_id)?
        && row_belongs(tx, "organizations", &membership.organization_id, book_id)?
        && volume_belongs(tx, book_id, &membership.from_volume_id)?
        && match &membership.to_volume_id {
            Some(id) => volume_belongs(tx, book_id, id)?,
            None => true,
        };
    if !valid {
        report
            .warnings
            .push(format!("人物归属 {} 引用无效，已跳过", membership.id));
        return Ok(());
    }
    let exists: bool = tx
        .query_row(
            "SELECT 1 FROM memberships WHERE id = ?1 AND book_id = ?2",
            params![membership.id, book_id],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);
    if exists {
        tx.execute(
            "UPDATE memberships
             SET character_id = ?1, organization_id = ?2, role = ?3,
                 from_volume_id = ?4, to_volume_id = ?5, note = ?6, updated_at = ?7
             WHERE id = ?8",
            params![
                membership.character_id,
                membership.organization_id,
                membership.role,
                membership.from_volume_id,
                membership.to_volume_id,
                membership.note,
                now,
                membership.id
            ],
        )?;
    } else {
        tx.execute(
            "INSERT INTO memberships
               (id, book_id, character_id, organization_id, role,
                from_volume_id, to_volume_id, note, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
            params![
                membership.id,
                book_id,
                membership.character_id,
                membership.organization_id,
                membership.role,
                membership.from_volume_id,
                membership.to_volume_id,
                membership.note,
                now
            ],
        )?;
    }
    Ok(())
}

fn apply_delete_membership(
    tx: &Transaction<'_>,
    book_id: &str,
    membership_id: &str,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    tx.execute(
        "DELETE FROM memberships WHERE id = ?1 AND book_id = ?2",
        params![membership_id, book_id],
    )?;
    Ok(())
}

fn apply_save_relation(
    tx: &Transaction<'_>,
    book_id: &str,
    relation: &RelationData,
    now: i64,
    report: &mut StructureSyncReport,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    let valid = row_belongs(tx, "characters", &relation.from_character_id, book_id)?
        && row_belongs(tx, "characters", &relation.to_character_id, book_id)?
        && volume_belongs(tx, book_id, &relation.from_volume_id)?
        && match &relation.to_volume_id {
            Some(id) => volume_belongs(tx, book_id, id)?,
            None => true,
        };
    if !valid {
        report
            .warnings
            .push(format!("人物关系 {} 引用无效，已跳过", relation.id));
        return Ok(());
    }
    let exists: bool = tx
        .query_row(
            "SELECT 1 FROM character_relations WHERE id = ?1 AND book_id = ?2",
            params![relation.id, book_id],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);
    if exists {
        tx.execute(
            "UPDATE character_relations
             SET from_character_id = ?1, to_character_id = ?2, kind = ?3,
                 direction = ?4, from_volume_id = ?5, to_volume_id = ?6,
                 note = ?7, updated_at = ?8
             WHERE id = ?9",
            params![
                relation.from_character_id,
                relation.to_character_id,
                relation.kind,
                relation.direction,
                relation.from_volume_id,
                relation.to_volume_id,
                relation.note,
                now,
                relation.id
            ],
        )?;
    } else {
        tx.execute(
            "INSERT INTO character_relations
               (id, book_id, from_character_id, to_character_id, kind,
                direction, from_volume_id, to_volume_id, note,
                created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
            params![
                relation.id,
                book_id,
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
    }
    Ok(())
}

fn apply_delete_relation(
    tx: &Transaction<'_>,
    book_id: &str,
    relation_id: &str,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    tx.execute(
        "DELETE FROM character_relations WHERE id = ?1 AND book_id = ?2",
        params![relation_id, book_id],
    )?;
    Ok(())
}

fn apply_save_act(
    tx: &Transaction<'_>,
    book_id: &str,
    volume_id: &str,
    act: &ActData,
    now: i64,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    ensure_volume(tx, book_id, volume_id)?;
    let stored: Option<(Option<String>, String)> = tx
        .query_row(
            "SELECT line_id, kind FROM acts WHERE id = ?1 AND volume_id = ?2",
            params![act.id, volume_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    match stored {
        Some((Some(_), _)) => {
            return Err(AppError::Other(format!(
                "细粒度命令暂不支持用主线幕命令编辑支线幕 {}",
                act.id
            )));
        }
        Some((None, kind)) => {
            if kind != act.kind {
                return Err(AppError::Other(format!(
                    "幕 {} 的起承转合类型不能修改",
                    act.id
                )));
            }
            tx.execute(
                "UPDATE acts
                 SET summary = ?1, entry = ?2, exit = ?3, turning_point = ?4,
                     target_words = ?5, updated_at = ?6
                 WHERE id = ?7 AND volume_id = ?8",
                params![
                    act.summary,
                    act.entry,
                    act.exit,
                    act.turning_point,
                    act.target_words,
                    now,
                    act.id,
                    volume_id
                ],
            )?;
        }
        None => {
            if !matches!(act.kind.as_str(), "qi" | "cheng" | "zhuan" | "he") {
                return Err(AppError::Other(format!(
                    "主线幕 {} 的起承转合类型无效: {}",
                    act.id, act.kind
                )));
            }
            tx.execute(
                "INSERT INTO acts
                   (id, volume_id, line_id, kind, summary, entry, exit,
                    turning_point, target_words, position, created_at, updated_at)
                 VALUES (?1, ?2, NULL, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
                params![
                    act.id,
                    volume_id,
                    act.kind,
                    act.summary,
                    act.entry,
                    act.exit,
                    act.turning_point,
                    act.target_words,
                    act.segments
                        .first()
                        .map(|segment| segment.index)
                        .unwrap_or(0),
                    now
                ],
            )?;
        }
    }
    // 幕元数据属于卷容器，容器哈希需要重建。
    invalidate_volume(tx, volume_id, true)
}

fn apply_delete_act(
    tx: &Transaction<'_>,
    book_id: &str,
    act_id: &str,
    report: &mut StructureSyncReport,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    let found: Option<(Option<String>, String)> = tx
        .query_row(
            "SELECT a.line_id, a.volume_id
             FROM acts a
             JOIN volumes v ON v.id = a.volume_id
             WHERE a.id = ?1 AND v.book_id = ?2",
            params![act_id, book_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((line_id, volume_id)) = found else {
        report
            .warnings
            .push(format!("要删除的幕 {act_id} 已不存在，已跳过"));
        return Ok(());
    };
    if line_id.is_some() {
        return Err(AppError::Other(format!(
            "{act_id} 是支线幕，请使用支线幕命令删除"
        )));
    }

    let segment_ids: Vec<String> = {
        let mut statement = tx.prepare("SELECT id FROM segments WHERE act_id = ?1")?;
        statement
            .query_map([act_id], |row| row.get::<_, String>(0))?
            .collect::<Result<_, _>>()?
    };
    let scene_ids: Vec<String> = {
        let mut statement =
            tx.prepare("SELECT id FROM scenes WHERE volume_id = ?1 AND container_type = 'segment'
                        AND segment_id IN (SELECT id FROM segments WHERE act_id = ?2)")?;
        statement
            .query_map(params![volume_id, act_id], |row| row.get::<_, String>(0))?
            .collect::<Result<_, _>>()?
    };
    let mut documents = Vec::new();
    for scene_id in &scene_ids {
        let mut statement =
            tx.prepare("SELECT document_id FROM scene_outline_versions WHERE scene_id = ?1")?;
        for document in statement.query_map([scene_id], |row| row.get::<_, String>(0))? {
            documents.push(document?);
        }
        documents.push(document_id("scene-draft", scene_id));
    }

    tx.execute(
        "DELETE FROM connections
         WHERE book_id = ?1
           AND (
             (from_type = 'act' AND from_id = ?2)
             OR (to_type = 'act' AND to_id = ?2)
           )",
        params![book_id, act_id],
    )?;
    for segment_id in &segment_ids {
        tx.execute(
            "DELETE FROM connections
             WHERE book_id = ?1
               AND ((from_type = 'segment' AND from_id = ?2)
                    OR (to_type = 'segment' AND to_id = ?2))",
            params![book_id, segment_id],
        )?;
    }
    for scene_id in &scene_ids {
        tx.execute(
            "DELETE FROM connections
             WHERE book_id = ?1
               AND ((from_type = 'scene' AND from_id = ?2)
                    OR (to_type = 'scene' AND to_id = ?2))",
            params![book_id, scene_id],
        )?;
        tx.execute(
            "UPDATE events SET scene_id = NULL WHERE scene_id = ?1 AND book_id = ?2",
            params![scene_id, book_id],
        )?;
    }

    tx.execute("DELETE FROM acts WHERE id = ?1", [act_id])?;
    for document in documents {
        delete_document_row(tx, &document, report)?;
    }
    invalidate_volume(tx, &volume_id, true)
}

fn apply_delete_volume(
    tx: &Transaction<'_>,
    book_id: &str,
    volume_id: &str,
    report: &mut StructureSyncReport,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    let exists: bool = tx
        .query_row(
            "SELECT 1 FROM volumes WHERE id = ?1 AND book_id = ?2",
            params![volume_id, book_id],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);
    if !exists {
        report
            .warnings
            .push(format!("要删除的卷 {volume_id} 已不存在，已跳过"));
        return Ok(());
    }
    let volume_count: i64 = tx.query_row(
        "SELECT COUNT(*) FROM volumes WHERE book_id = ?1",
        [book_id],
        |row| row.get(0),
    )?;
    if volume_count <= 1 {
        return Err(AppError::Other("至少保留一卷".into()));
    }

    // 归属/关系必须先由批量命令改到相邻卷；仍有引用时整批回滚并改用整库同步，
    // 避免外键级联悄悄删掉记录、导致与前端数据不一致。
    let membership_refs: i64 = tx.query_row(
        "SELECT COUNT(*) FROM memberships
         WHERE book_id = ?1 AND (from_volume_id = ?2 OR to_volume_id = ?2)",
        params![book_id, volume_id],
        |row| row.get(0),
    )?;
    let relation_refs: i64 = tx.query_row(
        "SELECT COUNT(*) FROM character_relations
         WHERE book_id = ?1 AND (from_volume_id = ?2 OR to_volume_id = ?2)",
        params![book_id, volume_id],
        |row| row.get(0),
    )?;
    if membership_refs > 0 || relation_refs > 0 {
        return Err(AppError::Other(format!(
            "卷 {volume_id} 仍被 {membership_refs} 条归属、{relation_refs} 条关系引用，请先调整时期"
        )));
    }

    let scene_ids: Vec<String> = {
        let mut statement = tx.prepare("SELECT id FROM scenes WHERE volume_id = ?1")?;
        statement
            .query_map([volume_id], |row| row.get::<_, String>(0))?
            .collect::<Result<_, _>>()?
    };
    let chapter_ids: Vec<String> = {
        let mut statement = tx.prepare("SELECT id FROM chapters WHERE volume_id = ?1")?;
        statement
            .query_map([volume_id], |row| row.get::<_, String>(0))?
            .collect::<Result<_, _>>()?
    };

    let mut documents = vec![document_id("volume-outline", volume_id)];
    for scene_id in &scene_ids {
        let mut statement =
            tx.prepare("SELECT document_id FROM scene_outline_versions WHERE scene_id = ?1")?;
        for document in statement.query_map([scene_id], |row| row.get::<_, String>(0))? {
            documents.push(document?);
        }
        documents.push(document_id("scene-draft", scene_id));
    }
    for chapter_id in &chapter_ids {
        documents.push(document_id("chapter-text", chapter_id));
    }

    tx.execute(
        "DELETE FROM connections
         WHERE book_id = ?1
           AND (
             (from_type = 'act' AND from_id IN
               (SELECT id FROM acts WHERE volume_id = ?2))
             OR (to_type = 'act' AND to_id IN
               (SELECT id FROM acts WHERE volume_id = ?2))
             OR (from_type = 'segment' AND from_id IN
               (SELECT s.id FROM segments s
                JOIN acts a ON a.id = s.act_id WHERE a.volume_id = ?2))
             OR (to_type = 'segment' AND to_id IN
               (SELECT s.id FROM segments s
                JOIN acts a ON a.id = s.act_id WHERE a.volume_id = ?2))
             OR (from_type = 'scene' AND from_id IN
               (SELECT id FROM scenes WHERE volume_id = ?2))
             OR (to_type = 'scene' AND to_id IN
               (SELECT id FROM scenes WHERE volume_id = ?2))
           )",
        params![book_id, volume_id],
    )?;
    tx.execute(
        "UPDATE events SET scene_id = NULL
         WHERE book_id = ?1 AND scene_id IN
           (SELECT id FROM scenes WHERE volume_id = ?2)",
        params![book_id, volume_id],
    )?;

    tx.execute("DELETE FROM volumes WHERE id = ?1", [volume_id])?;
    for document in documents {
        delete_document_row(tx, &document, report)?;
    }
    Ok(())
}

fn apply_delete_chapter(
    tx: &Transaction<'_>,
    book_id: &str,
    chapter_id: &str,
    report: &mut StructureSyncReport,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    let volume_id: Option<String> = tx
        .query_row(
            "SELECT c.volume_id
             FROM chapters c
             JOIN volumes v ON v.id = c.volume_id
             WHERE c.id = ?1 AND v.book_id = ?2",
            params![chapter_id, book_id],
            |row| row.get(0),
        )
        .optional()?;
    let volume_id = match volume_id {
        Some(id) => id,
        None => {
            report
                .warnings
                .push(format!("要删除的章 {chapter_id} 已不存在，已跳过"));
            return Ok(());
        }
    };
    let removed = tx.execute("DELETE FROM chapters WHERE id = ?1", [chapter_id])?;
    if removed > 0 {
        let document = document_id("chapter-text", chapter_id);
        delete_document_row(tx, &document, report)?;
    }
    tx.execute(
        "UPDATE volumes SET structure_hash = '' WHERE id = ?1",
        [&volume_id],
    )?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn apply_save_book_meta(
    tx: &Transaction<'_>,
    book_id: &str,
    title: &str,
    subtitle: &str,
    genre: &str,
    target_words: i64,
    now: i64,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    tx.execute(
        "UPDATE books
         SET title = ?1, subtitle = ?2, genre = ?3, target_words = ?4,
             updated_at = ?5
         WHERE id = ?6",
        params![title, subtitle, genre, target_words, now, book_id],
    )?;
    Ok(())
}

fn valid_act_kind(kind: &str) -> bool {
    matches!(kind, "qi" | "cheng" | "zhuan" | "he")
}

fn apply_kind_assignments(
    current: &HashMap<String, String>,
    assignments: &[ActKindAssignment],
) -> Result<(), AppError> {
    let mut result = current.clone();
    for assignment in assignments {
        if !valid_act_kind(&assignment.kind) {
            return Err(AppError::Other(format!(
                "幕 {} 的起承转合类型无效: {}",
                assignment.act_id, assignment.kind
            )));
        }
        if !result.contains_key(&assignment.act_id) {
            return Err(AppError::Other(format!(
                "幕 {} 不属于命令指定的范围",
                assignment.act_id
            )));
        }
        result.insert(assignment.act_id.clone(), assignment.kind.clone());
    }
    let mut kinds = HashSet::new();
    for kind in result.values() {
        if !kinds.insert(kind.clone()) {
            return Err(AppError::Other(format!(
                "幕类型调整后出现重复的 {kind}"
            )));
        }
    }
    Ok(())
}

fn apply_save_act_kinds(
    tx: &Transaction<'_>,
    book_id: &str,
    volume_id: &str,
    assignments: &[ActKindAssignment],
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    ensure_volume(tx, book_id, volume_id)?;
    let current: HashMap<String, String> = {
        let mut statement =
            tx.prepare("SELECT id, kind FROM acts WHERE volume_id = ?1 AND line_id IS NULL")?;
        statement
            .query_map([volume_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<Result<_, _>>()?
    };
    apply_kind_assignments(&current, assignments)?;
    if assignments.is_empty() {
        return Ok(());
    }
    // 唯一索引不是 deferred；互换起承转合时先移除、更新后再重建，
    // 整个过程在同一事务内，失败会连同索引一起回滚。
    tx.execute("DROP INDEX IF EXISTS acts_main_kind_idx", [])?;
    for assignment in assignments {
        tx.execute(
            "UPDATE acts SET kind = ?1 WHERE id = ?2 AND volume_id = ?3 AND line_id IS NULL",
            params![assignment.kind, assignment.act_id, volume_id],
        )?;
    }
    tx.execute(
        "CREATE UNIQUE INDEX acts_main_kind_idx
         ON acts (volume_id, kind) WHERE line_id IS NULL",
        [],
    )?;
    invalidate_volume(tx, volume_id, true)
}

fn apply_save_subline_act_kinds(
    tx: &Transaction<'_>,
    book_id: &str,
    line_id: &str,
    assignments: &[ActKindAssignment],
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    let volume_id: Option<String> = tx
        .query_row(
            "SELECT l.volume_id
             FROM lines l
             JOIN volumes v ON v.id = l.volume_id
             WHERE l.id = ?1 AND v.book_id = ?2",
            params![line_id, book_id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(volume_id) = volume_id else {
        return Err(AppError::Other(format!(
            "支线 {line_id} 不属于书 {book_id}"
        )));
    };
    let current: HashMap<String, String> = {
        let mut statement =
            tx.prepare("SELECT id, kind FROM acts WHERE line_id = ?1")?;
        statement
            .query_map([line_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<Result<_, _>>()?
    };
    apply_kind_assignments(&current, assignments)?;
    if assignments.is_empty() {
        return Ok(());
    }
    tx.execute("DROP INDEX IF EXISTS acts_line_kind_idx", [])?;
    for assignment in assignments {
        tx.execute(
            "UPDATE acts SET kind = ?1 WHERE id = ?2 AND line_id = ?3",
            params![assignment.kind, assignment.act_id, line_id],
        )?;
    }
    tx.execute(
        "CREATE UNIQUE INDEX acts_line_kind_idx
         ON acts (line_id, kind) WHERE line_id IS NOT NULL",
        [],
    )?;
    invalidate_volume(tx, &volume_id, true)
}

fn apply_save_protagonist(
    tx: &Transaction<'_>,
    book_id: &str,
    protagonist_id: Option<&str>,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    if let Some(id) = protagonist_id {
        let valid = row_belongs(tx, "characters", id, book_id)?;
        if !valid {
            return Err(AppError::Other(format!(
                "主角 {id} 不属于书 {book_id}"
            )));
        }
    }
    tx.execute(
        "UPDATE books SET protagonist_character_id = ?1 WHERE id = ?2",
        params![protagonist_id, book_id],
    )?;
    Ok(())
}

fn scene_belongs_to_book(
    tx: &Transaction<'_>,
    book_id: &str,
    scene_id: &str,
) -> Result<bool, AppError> {
    Ok(tx
        .query_row(
            "SELECT 1
             FROM scenes s
             JOIN volumes v ON v.id = s.volume_id
             WHERE s.id = ?1 AND v.book_id = ?2",
            params![scene_id, book_id],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false))
}

/// 重建单个支线幕的场景标签，并按 act_id 顺序重算受影响场景的位置。
/// 与整库同步的 BTreeSet 位置规则保持一致。
fn sync_subline_act_tags(
    tx: &Transaction<'_>,
    book_id: &str,
    act_id: &str,
    scene_ids: &[String],
    report: &mut StructureSyncReport,
) -> Result<(), AppError> {
    let existing: Vec<String> = {
        let mut statement =
            tx.prepare("SELECT scene_id FROM scene_subline_tags WHERE act_id = ?1")?;
        statement
            .query_map([act_id], |row| row.get::<_, String>(0))?
            .collect::<Result<_, _>>()?
    };
    let mut affected: BTreeSet<String> = existing.into_iter().collect();
    for scene_id in scene_ids {
        affected.insert(scene_id.clone());
    }

    tx.execute(
        "DELETE FROM scene_subline_tags WHERE act_id = ?1",
        [act_id],
    )?;
    let mut tagged = BTreeSet::new();
    for scene_id in scene_ids {
        if !scene_belongs_to_book(tx, book_id, scene_id)? {
            report.warnings.push(format!(
                "支线幕 {act_id} 引用的场景 {scene_id} 不存在，已跳过"
            ));
            continue;
        }
        if !tagged.insert(scene_id.clone()) {
            continue;
        }
        let position: i64 = tx.query_row(
            "SELECT COUNT(*) FROM scene_subline_tags WHERE scene_id = ?1",
            [scene_id],
            |row| row.get(0),
        )?;
        tx.execute(
            "INSERT INTO scene_subline_tags (scene_id, act_id, position)
             VALUES (?1, ?2, ?3)",
            params![scene_id, act_id, position],
        )?;
    }

    for scene_id in affected {
        let act_ids: Vec<String> = {
            let mut statement = tx.prepare(
                "SELECT act_id FROM scene_subline_tags
                 WHERE scene_id = ?1 ORDER BY act_id",
            )?;
            statement
                .query_map([&scene_id], |row| row.get::<_, String>(0))?
                .collect::<Result<_, _>>()?
        };
        for (position, tag_act_id) in act_ids.into_iter().enumerate() {
            tx.execute(
                "UPDATE scene_subline_tags SET position = ?1
                 WHERE scene_id = ?2 AND act_id = ?3",
                params![position as i64, scene_id, tag_act_id],
            )?;
        }
    }
    Ok(())
}

fn apply_save_subline(
    tx: &Transaction<'_>,
    book_id: &str,
    volume_id: &str,
    line: &LineData,
    now: i64,
    report: &mut StructureSyncReport,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    ensure_volume(tx, book_id, volume_id)?;
    let exists: bool = tx
        .query_row(
            "SELECT 1 FROM lines WHERE id = ?1 AND volume_id = ?2",
            params![line.id, volume_id],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);
    if exists {
        tx.execute(
            "UPDATE lines
             SET name = ?1, kind = ?2, color = ?3, theme = ?4, parent_id = ?5,
                 start_before_main = ?6, recall_scene_id = ?7, start_note = ?8,
                 updated_at = ?9
             WHERE id = ?10 AND volume_id = ?11",
            params![
                line.name,
                line.kind,
                line.color,
                line.theme,
                line.parent_id,
                i64::from(line.start_before_main.unwrap_or(false)),
                line.recall_scene_id,
                line.start_note.as_deref().unwrap_or(""),
                now,
                line.id,
                volume_id
            ],
        )?;
        invalidate_volume(tx, volume_id, true)?;
        return Ok(());
    }

    tx.execute(
        "INSERT INTO lines
           (id, volume_id, name, kind, color, theme, parent_id,
            start_before_main, recall_scene_id, start_note,
            created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)",
        params![
            line.id,
            volume_id,
            line.name,
            line.kind,
            line.color,
            line.theme,
            line.parent_id,
            i64::from(line.start_before_main.unwrap_or(false)),
            line.recall_scene_id,
            line.start_note.as_deref().unwrap_or(""),
            now
        ],
    )?;
    for act in &line.acts {
        insert_subline_act_row(tx, volume_id, &line.id, act, now, report)?;
    }
    invalidate_volume(tx, volume_id, true)
}

fn insert_subline_act_row(
    tx: &Transaction<'_>,
    volume_id: &str,
    line_id: &str,
    act: &ActData,
    now: i64,
    report: &mut StructureSyncReport,
) -> Result<(), AppError> {
    tx.execute(
        "INSERT INTO acts
           (id, volume_id, line_id, kind, summary, entry, exit, turning_point,
            target_words, position, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, ?10, ?10)",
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
            now
        ],
    )?;
    let book_id: String = tx.query_row(
        "SELECT book_id FROM volumes WHERE id = ?1",
        [volume_id],
        |row| row.get(0),
    )?;
    sync_subline_act_tags(tx, &book_id, &act.id, &act.scene_ids, report)
}

fn apply_delete_subline(
    tx: &Transaction<'_>,
    book_id: &str,
    line_id: &str,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    let volume_id: Option<String> = tx
        .query_row(
            "SELECT l.volume_id
             FROM lines l
             JOIN volumes v ON v.id = l.volume_id
             WHERE l.id = ?1 AND v.book_id = ?2",
            params![line_id, book_id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(volume_id) = volume_id else {
        return Ok(());
    };
    let act_ids: Vec<String> = {
        let mut statement = tx.prepare("SELECT id FROM acts WHERE line_id = ?1")?;
        statement
            .query_map([line_id], |row| row.get::<_, String>(0))?
            .collect::<Result<_, _>>()?
    };
    for act_id in &act_ids {
        tx.execute(
            "DELETE FROM connections
             WHERE book_id = ?1
               AND ((from_type = 'act' AND from_id = ?2)
                    OR (to_type = 'act' AND to_id = ?2))",
            params![book_id, act_id],
        )?;
    }
    tx.execute("DELETE FROM lines WHERE id = ?1", [line_id])?;
    invalidate_volume(tx, &volume_id, true)
}

fn apply_save_subline_act(
    tx: &Transaction<'_>,
    book_id: &str,
    volume_id: &str,
    line_id: &str,
    act: &ActData,
    now: i64,
    report: &mut StructureSyncReport,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    ensure_volume(tx, book_id, volume_id)?;
    let line_valid: bool = tx
        .query_row(
            "SELECT 1 FROM lines WHERE id = ?1 AND volume_id = ?2",
            params![line_id, volume_id],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);
    if !line_valid {
        return Err(AppError::Other(format!(
            "支线 {line_id} 不属于卷 {volume_id}"
        )));
    }
    if let Some(act_line_id) = &act.line_id
        && act_line_id != line_id
    {
        return Err(AppError::Other(format!(
            "支线幕 {} 属于支线 {act_line_id}，与命令指定的 {line_id} 不一致",
            act.id
        )));
    }
    let existing: Option<(Option<String>, String)> = tx
        .query_row(
            "SELECT line_id, kind FROM acts WHERE id = ?1 AND volume_id = ?2",
            params![act.id, volume_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    match existing {
        Some((Some(existing_line), kind)) => {
            if existing_line != line_id {
                return Err(AppError::Other(format!(
                    "支线幕 {} 不能移动到其他支线",
                    act.id
                )));
            }
            if kind != act.kind {
                return Err(AppError::Other(format!(
                    "支线幕 {} 的起承转合类型不能修改",
                    act.id
                )));
            }
            tx.execute(
                "UPDATE acts
                 SET summary = ?1, entry = ?2, exit = ?3, turning_point = ?4,
                     target_words = ?5, updated_at = ?6
                 WHERE id = ?7 AND volume_id = ?8",
                params![
                    act.summary,
                    act.entry,
                    act.exit,
                    act.turning_point,
                    act.target_words,
                    now,
                    act.id,
                    volume_id
                ],
            )?;
            sync_subline_act_tags(tx, book_id, &act.id, &act.scene_ids, report)?;
        }
        Some((None, _)) => {
            return Err(AppError::Other(format!(
                "{} 是主线幕，不能用支线命令编辑",
                act.id
            )));
        }
        None => {
            insert_subline_act_row(tx, volume_id, line_id, act, now, report)?;
        }
    }
    invalidate_volume(tx, volume_id, true)
}

fn apply_delete_subline_act(
    tx: &Transaction<'_>,
    book_id: &str,
    act_id: &str,
) -> Result<(), AppError> {
    ensure_book(tx, book_id)?;
    let found: Option<(Option<String>, String)> = tx
        .query_row(
            "SELECT a.line_id, a.volume_id
             FROM acts a
             JOIN volumes v ON v.id = a.volume_id
             WHERE a.id = ?1 AND v.book_id = ?2",
            params![act_id, book_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((line_id, volume_id)) = found else {
        return Ok(());
    };
    if line_id.is_none() {
        return Err(AppError::Other(format!(
            "{act_id} 是主线幕，不能用支线命令删除"
        )));
    }
    tx.execute(
        "DELETE FROM connections
         WHERE book_id = ?1
           AND ((from_type = 'act' AND from_id = ?2)
                OR (to_type = 'act' AND to_id = ?2))",
        params![book_id, act_id],
    )?;
    tx.execute("DELETE FROM acts WHERE id = ?1", [act_id])?;
    invalidate_volume(tx, &volume_id, true)
}

type ExistingSceneRow = (String, String, Option<String>, Option<String>, i64);

fn sync_book(
    tx: &Transaction<'_>,
    book: &BookData,
    now: i64,
    report: &mut StructureSyncReport,
) -> Result<(), AppError> {
    let existing_entities_hash: Option<String> = tx
        .query_row(
            "SELECT entities_hash FROM books WHERE id = ?1",
            [&book.id],
            |row| row.get(0),
        )
        .optional()?;
    let exists = existing_entities_hash.is_some();
    let incoming_entities_hash = entities_hash(book);
    let entities_changed = existing_entities_hash
        .as_deref()
        .is_none_or(|stored| stored != incoming_entities_hash);
    if exists {
        tx.execute(
            "UPDATE books
             SET title = ?1, subtitle = ?2, genre = ?3, target_words = ?4,
                 deleted_at = NULL, updated_at = ?5, entities_hash = ?6
             WHERE id = ?7",
            params![
                book.title,
                book.subtitle,
                book.genre,
                book.target_words,
                now,
                incoming_entities_hash,
                book.id
            ],
        )?;
    } else {
        tx.execute(
            "INSERT INTO books
               (id, title, subtitle, genre, target_words, protagonist_character_id,
                created_at, updated_at, entities_hash)
             VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, ?6, ?7)",
            params![
                book.id,
                book.title,
                book.subtitle,
                book.genre,
                book.target_words,
                now,
                incoming_entities_hash
            ],
        )?;
    }

    let existing_volume_hashes: HashMap<String, (String, String)> = {
        let mut statement = tx
            .prepare("SELECT id, structure_hash, container_hash FROM volumes WHERE book_id = ?1")?;
        statement
            .query_map([&book.id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    (row.get::<_, String>(1)?, row.get::<_, String>(2)?),
                ))
            })?
            .collect::<Result<_, _>>()?
    };
    let mut incoming_volume_hashes = HashMap::new();
    let mut incoming_container_hashes = HashMap::new();
    let mut kept_volume_ids = HashSet::new();
    let mut incremental_volume_ids = HashSet::new();
    let mut incremental_scene_hashes: HashMap<String, HashMap<String, String>> = HashMap::new();
    let mut incremental_chapter_hashes: HashMap<String, HashMap<String, String>> = HashMap::new();
    for volume in &book.volumes {
        let container_hash = volume_container_hash(volume);
        incoming_container_hashes.insert(volume.id.clone(), container_hash.clone());
        let stored = existing_volume_hashes.get(&volume.id);
        let container_matches = stored.is_some_and(|(_, stored_container)| {
            !stored_container.is_empty() && stored_container == &container_hash
        });
        // 实体变化、新卷或容器变化都会整卷重建，不必再计算昂贵的整卷结构哈希；
        // 落库时写空串，让下一次同步用增量 diff 校准。
        if entities_changed || !container_matches {
            incoming_volume_hashes.insert(volume.id.clone(), String::new());
            continue;
        }
        let scene_hashes: HashMap<String, String> = volume
            .scenes
            .iter()
            .map(|scene| (scene.id.clone(), scene_structure_hash(scene)))
            .collect();
        let chapter_hashes: HashMap<String, String> = volume
            .chapters
            .iter()
            .map(|chapter| (chapter.id.clone(), chapter_structure_hash(chapter)))
            .collect();
        let structure_hash = volume_structure_hash(volume, &scene_hashes, &chapter_hashes);
        incoming_volume_hashes.insert(volume.id.clone(), structure_hash.clone());
        if stored.is_some_and(|(stored_structure, _)| stored_structure == &structure_hash) {
            kept_volume_ids.insert(volume.id.clone());
        } else {
            incremental_volume_ids.insert(volume.id.clone());
            incremental_scene_hashes.insert(volume.id.clone(), scene_hashes);
            incremental_chapter_hashes.insert(volume.id.clone(), chapter_hashes);
        }
    }

    // 只删除变化/移除的卷；未变化卷的结构行与文档原样保留。
    if entities_changed {
        // 书籍级实体变化会重建场景引用，保守地重建全部卷。
        tx.execute("DELETE FROM connections WHERE book_id = ?1", [&book.id])?;
        tx.execute("DELETE FROM memberships WHERE book_id = ?1", [&book.id])?;
        tx.execute(
            "DELETE FROM character_relations WHERE book_id = ?1",
            [&book.id],
        )?;
        tx.execute("DELETE FROM events WHERE book_id = ?1", [&book.id])?;
        tx.execute("DELETE FROM volumes WHERE book_id = ?1", [&book.id])?;
        tx.execute("DELETE FROM characters WHERE book_id = ?1", [&book.id])?;
        tx.execute("DELETE FROM locations WHERE book_id = ?1", [&book.id])?;
        tx.execute("DELETE FROM organizations WHERE book_id = ?1", [&book.id])?;
        tx.execute(
            "DELETE FROM scene_outline_versions
             WHERE document_id IN (SELECT id FROM documents WHERE book_id = ?1)",
            [&book.id],
        )?;
        tx.execute(
            "UPDATE books SET protagonist_character_id = NULL WHERE id = ?1",
            [&book.id],
        )?;
    } else {
        // 人物/地点/组织不能重建（会级联清空保留卷的场景引用），
        // 但连接、事件、归属与关系可以安全重建。
        tx.execute("DELETE FROM connections WHERE book_id = ?1", [&book.id])?;
        tx.execute("DELETE FROM memberships WHERE book_id = ?1", [&book.id])?;
        tx.execute(
            "DELETE FROM character_relations WHERE book_id = ?1",
            [&book.id],
        )?;
        tx.execute("DELETE FROM events WHERE book_id = ?1", [&book.id])?;
        for volume_id in existing_volume_hashes.keys() {
            if kept_volume_ids.contains(volume_id) || incremental_volume_ids.contains(volume_id) {
                continue;
            }
            let scene_ids: Vec<String> = {
                let mut statement = tx.prepare("SELECT id FROM scenes WHERE volume_id = ?1")?;
                statement
                    .query_map([volume_id], |row| row.get::<_, String>(0))?
                    .collect::<Result<_, _>>()?
            };
            for scene_id in &scene_ids {
                tx.execute(
                    "DELETE FROM scene_outline_versions WHERE scene_id = ?1",
                    [scene_id],
                )?;
            }
            tx.execute("DELETE FROM volumes WHERE id = ?1", [volume_id])?;
        }
    }

    // 文档存在性一次预取，后续 ensure_document 不再逐条 SELECT。
    let mut existing_documents = HashSet::new();
    {
        let mut statement = tx.prepare("SELECT id FROM documents WHERE book_id = ?1")?;
        for row in statement.query_map([&book.id], |row| row.get::<_, String>(0))? {
            existing_documents.insert(row?);
        }
    }

    let mut expected_documents = HashSet::new();
    ensure_document(
        tx,
        &book.id,
        &document_id("book-outline", &book.id),
        "book_outline",
        &book.id,
        &book.book_outline,
        1,
        now,
        now,
        &mut existing_documents,
        &mut expected_documents,
        report,
    )?;
    for volume in &book.volumes {
        ensure_document(
            tx,
            &book.id,
            &document_id("volume-outline", &volume.id),
            "volume_outline",
            &volume.id,
            &volume.volume_outline,
            1,
            now,
            now,
            &mut existing_documents,
            &mut expected_documents,
            report,
        )?;
        for scene in &volume.scenes {
            for version in &scene.outline_versions {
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
                ensure_document(
                    tx,
                    &book.id,
                    &version.id,
                    "scene_outline_version",
                    &scene.id,
                    &version.text,
                    version.revision.max(1),
                    created,
                    updated,
                    &mut existing_documents,
                    &mut expected_documents,
                    report,
                )?;
            }
            ensure_document(
                tx,
                &book.id,
                &document_id("scene-draft", &scene.id),
                "scene_draft",
                &scene.id,
                &scene.draft,
                1,
                now,
                now,
                &mut existing_documents,
                &mut expected_documents,
                report,
            )?;
        }
        for chapter in &volume.chapters {
            ensure_document(
                tx,
                &book.id,
                &document_id("chapter-text", &chapter.id),
                "chapter_text",
                &chapter.id,
                &chapter.text,
                1,
                now,
                now,
                &mut existing_documents,
                &mut expected_documents,
                report,
            )?;
        }
    }

    let mut character_ids = HashSet::new();
    for character in &book.characters {
        character_ids.insert(character.id.clone());
        if !entities_changed {
            continue;
        }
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
    }
    if entities_changed {
        if let Some(protagonist_id) = book
            .protagonist_id
            .as_ref()
            .filter(|id| character_ids.contains(*id))
        {
            tx.execute(
                "UPDATE books SET protagonist_character_id = ?1 WHERE id = ?2",
                params![protagonist_id, book.id],
            )?;
        } else if book.protagonist_id.is_some() {
            report
                .warnings
                .push(format!("书 {} 的主角引用不存在，已置空", book.id));
        }
    }

    let mut location_ids = HashSet::new();
    for location in &book.locations {
        location_ids.insert(location.id.clone());
        if !entities_changed {
            continue;
        }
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
    }

    let mut organization_ids = HashSet::new();
    for organization in &book.organizations {
        organization_ids.insert(organization.id.clone());
        if !entities_changed {
            continue;
        }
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
    }

    let mut act_ids = HashSet::new();
    let mut segment_ids = HashSet::new();
    let mut scene_ids = HashSet::new();
    let mut volume_ids = HashSet::new();
    let mut chapters_to_insert = HashSet::new();

    for volume in &book.volumes {
        volume_ids.insert(volume.id.clone());
        let mut volume_segment_ids = HashSet::new();
        for act in &volume.acts {
            act_ids.insert(act.id.clone());
            for segment in &act.segments {
                volume_segment_ids.insert(segment.id.clone());
                segment_ids.insert(segment.id.clone());
            }
        }
        for line in &volume.sublines {
            for act in &line.acts {
                act_ids.insert(act.id.clone());
            }
        }
        if kept_volume_ids.contains(&volume.id) {
            for scene in &volume.scenes {
                scene_ids.insert(scene.id.clone());
            }
            continue;
        }

        if incremental_volume_ids.contains(&volume.id) {
            // 卷容器（幕/场段/支线/游离区/卷元数据）未变化：只同步场景与章。
            let existing_scenes: HashMap<String, ExistingSceneRow> = {
                let mut statement = tx.prepare(
                    "SELECT id, structure_hash, container_type, segment_id,
                            free_zone_id, order_index
                     FROM scenes WHERE volume_id = ?1",
                )?;
                statement
                    .query_map([&volume.id], |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            (
                                row.get::<_, String>(1)?,
                                row.get::<_, String>(2)?,
                                row.get::<_, Option<String>>(3)?,
                                row.get::<_, Option<String>>(4)?,
                                row.get::<_, i64>(5)?,
                            ),
                        ))
                    })?
                    .collect::<Result<_, _>>()?
            };
            let incoming_scene_ids: HashSet<String> =
                volume.scenes.iter().map(|scene| scene.id.clone()).collect();
            let mut scenes_changed = false;
            for scene_id in existing_scenes.keys() {
                if incoming_scene_ids.contains(scene_id) {
                    continue;
                }
                scenes_changed = true;
                tx.execute(
                    "DELETE FROM scene_outline_versions WHERE scene_id = ?1",
                    [scene_id],
                )?;
                tx.execute("DELETE FROM scenes WHERE id = ?1", [scene_id])?;
            }
            for scene in &volume.scenes {
                let hash = incremental_scene_hashes
                    .get(&volume.id)
                    .and_then(|hashes| hashes.get(&scene.id))
                    .cloned()
                    .unwrap_or_else(|| scene_structure_hash(scene));
                let unchanged = existing_scenes
                    .get(&scene.id)
                    .is_some_and(|(stored, _, _, _, _)| stored == &hash);
                scene_ids.insert(scene.id.clone());
                if unchanged {
                    continue;
                }
                scenes_changed = true;
                if existing_scenes.contains_key(&scene.id) {
                    tx.execute(
                        "DELETE FROM scene_outline_versions WHERE scene_id = ?1",
                        [&scene.id],
                    )?;
                    tx.execute("DELETE FROM scenes WHERE id = ?1", [&scene.id])?;
                }
                insert_scene_row(
                    tx,
                    volume,
                    scene,
                    &location_ids,
                    &volume_segment_ids,
                    now,
                    report,
                )?;
            }

            let structure_hash = incoming_volume_hashes
                .get(&volume.id)
                .cloned()
                .unwrap_or_default();
            let container_hash = incoming_container_hashes
                .get(&volume.id)
                .cloned()
                .unwrap_or_default();
            tx.execute(
                "UPDATE volumes
                 SET structure_hash = ?1, container_hash = ?2, updated_at = ?3
                 WHERE id = ?4",
                params![structure_hash, container_hash, now, volume.id],
            )?;

            if scenes_changed {
                tx.execute("DELETE FROM chapters WHERE volume_id = ?1", [&volume.id])?;
                for chapter in &volume.chapters {
                    chapters_to_insert.insert(chapter.id.clone());
                }
            } else {
                let existing_chapters: HashMap<String, String> = {
                    let mut statement =
                        tx.prepare("SELECT id, structure_hash FROM chapters WHERE volume_id = ?1")?;
                    statement
                        .query_map([&volume.id], |row| {
                            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                        })?
                        .collect::<Result<_, _>>()?
                };
                let incoming_chapter_ids: HashSet<String> = volume
                    .chapters
                    .iter()
                    .map(|chapter| chapter.id.clone())
                    .collect();
                for chapter_id in existing_chapters.keys() {
                    if !incoming_chapter_ids.contains(chapter_id) {
                        tx.execute("DELETE FROM chapters WHERE id = ?1", [chapter_id])?;
                    }
                }
                for chapter in &volume.chapters {
                    let hash = incremental_chapter_hashes
                        .get(&volume.id)
                        .and_then(|hashes| hashes.get(&chapter.id))
                        .cloned()
                        .unwrap_or_else(|| chapter_structure_hash(chapter));
                    if existing_chapters
                        .get(&chapter.id)
                        .is_some_and(|stored| stored == &hash)
                    {
                        continue;
                    }
                    if existing_chapters.contains_key(&chapter.id) {
                        tx.execute("DELETE FROM chapters WHERE id = ?1", [&chapter.id])?;
                    }
                    chapters_to_insert.insert(chapter.id.clone());
                }
            }
            continue;
        }

        tx.execute(
            "INSERT INTO volumes
               (id, book_id, title, order_index, main_conflict, created_at,
                updated_at, structure_hash, container_hash)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7, ?8)",
            params![
                volume.id,
                book.id,
                volume.title,
                volume.order,
                volume.main_conflict,
                now,
                incoming_volume_hashes
                    .get(&volume.id)
                    .cloned()
                    .unwrap_or_default(),
                incoming_container_hashes
                    .get(&volume.id)
                    .cloned()
                    .unwrap_or_default()
            ],
        )?;
        for chapter in &volume.chapters {
            chapters_to_insert.insert(chapter.id.clone());
        }

        for act in &volume.acts {
            insert_act(tx, &volume.id, None, act, now)?;
        }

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
                    i64::from(line.start_before_main.unwrap_or(false)),
                    line.recall_scene_id,
                    line.start_note.as_deref().unwrap_or(""),
                    now
                ],
            )?;
            for act in &line.acts {
                insert_act(tx, &volume.id, Some(&line.id), act, now)?;
                act_ids.insert(act.id.clone());
            }
        }

        let free_zone = volume.free_zone.as_ref();
        if let Some(zone) = free_zone {
            tx.execute(
                "INSERT INTO free_zones (id, volume_id, title, note, position)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![zone.id, volume.id, zone.title, zone.note, zone.position],
            )?;
        }

        for scene in &volume.scenes {
            insert_scene_row(
                tx,
                volume,
                scene,
                &location_ids,
                &volume_segment_ids,
                now,
                report,
            )?;
            scene_ids.insert(scene.id.clone());
        }
    }

    // 人物/场景关联统一在场景行存在后重建；保留卷的已有链接保持不动。
    let mut scene_character_links = Vec::new();
    for volume in &book.volumes {
        if kept_volume_ids.contains(&volume.id) {
            continue;
        }
        for scene in &volume.scenes {
            for character_id in &scene.character_ids {
                if character_ids.contains(character_id) {
                    scene_character_links.push((scene.id.clone(), character_id.clone()));
                } else {
                    report.warnings.push(format!(
                        "场景 {} 的人物 {} 不存在，已跳过",
                        scene.id, character_id
                    ));
                }
            }
        }
    }
    for (scene_id, character_id) in scene_character_links {
        tx.execute(
            "INSERT OR IGNORE INTO scene_characters (scene_id, character_id)
             VALUES (?1, ?2)",
            params![scene_id, character_id],
        )?;
    }

    let mut subline_tags: HashMap<String, BTreeSet<String>> = HashMap::new();
    for volume in &book.volumes {
        if kept_volume_ids.contains(&volume.id) {
            continue;
        }
        for line in &volume.sublines {
            for act in &line.acts {
                for scene_id in &act.scene_ids {
                    if act_ids.contains(&act.id) && scene_ids.contains(scene_id) {
                        subline_tags
                            .entry(scene_id.clone())
                            .or_default()
                            .insert(act.id.clone());
                    } else if !scene_ids.contains(scene_id) {
                        report.warnings.push(format!(
                            "支线幕 {} 引用的场景 {} 不存在，已跳过",
                            act.id, scene_id
                        ));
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
                } else if !act_ids.contains(act_id) {
                    report.warnings.push(format!(
                        "场景 {} 的支线标记 {} 不存在，已跳过",
                        scene.id, act_id
                    ));
                }
            }
        }
    }
    for (scene_id, act_ids) in subline_tags {
        for (position, act_id) in act_ids.into_iter().enumerate() {
            tx.execute(
                "INSERT OR IGNORE INTO scene_subline_tags (scene_id, act_id, position)
                 VALUES (?1, ?2, ?3)",
                params![scene_id, act_id, position as i64],
            )?;
        }
    }

    for volume in &book.volumes {
        if kept_volume_ids.contains(&volume.id) {
            continue;
        }
        for chapter in &volume.chapters {
            if !chapters_to_insert.contains(&chapter.id) {
                continue;
            }
            tx.execute(
                "INSERT INTO chapters
                   (id, volume_id, order_index, title, target_words, status,
                    created_at, updated_at, structure_hash)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?8)",
                params![
                    chapter.id,
                    volume.id,
                    chapter.index,
                    chapter.title,
                    chapter.target_words,
                    chapter.status,
                    now,
                    chapter_structure_hash(chapter)
                ],
            )?;
            for (position, mapping) in chapter.mappings.iter().enumerate() {
                if !scene_ids.contains(&mapping.scene_id) {
                    report.warnings.push(format!(
                        "章 {} 的映射场景 {} 不存在，已跳过",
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
            report
                .warnings
                .push(format!("人物归属 {} 引用无效，已跳过", membership.id));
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
            report
                .warnings
                .push(format!("人物关系 {} 引用无效，已跳过", relation.id));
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
    }

    for connection in &book.connections {
        if !endpoint_exists(
            &connection.from_type,
            &connection.from_id,
            &act_ids,
            &segment_ids,
            &scene_ids,
        ) || !endpoint_exists(
            &connection.to_type,
            &connection.to_id,
            &act_ids,
            &segment_ids,
            &scene_ids,
        ) {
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
    }

    prune_orphan_documents(
        tx,
        &expected_documents,
        &existing_documents,
        report,
    )?;

    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn ensure_document(
    tx: &Transaction<'_>,
    book_id: &str,
    id: &str,
    kind: &str,
    owner_id: &str,
    content: &str,
    revision: i64,
    created_at: i64,
    updated_at: i64,
    existing: &mut HashSet<String>,
    expected: &mut HashSet<String>,
    report: &mut StructureSyncReport,
) -> Result<(), AppError> {
    expected.insert(id.to_string());
    if existing.contains(id) {
        return Ok(());
    }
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
            word_count(content),
            revision,
            content_hash(content),
            created_at,
            updated_at
        ],
    )?;
    existing.insert(id.to_string());
    report.created_documents += 1;
    report.created_document_ids.push(id.to_string());
    Ok(())
}

/// 删除文档并记录 id；已有文档正文与历史由外键级联清理。
fn delete_document_row(
    tx: &Transaction<'_>,
    document_id: &str,
    report: &mut StructureSyncReport,
) -> Result<bool, AppError> {
    if tx.execute("DELETE FROM documents WHERE id = ?1", [document_id])? == 0 {
        return Ok(false);
    }
    report.deleted_documents += 1;
    report.deleted_document_ids.push(document_id.to_string());
    Ok(true)
}

fn prune_orphan_documents(
    tx: &Transaction<'_>,
    expected: &HashSet<String>,
    existing: &HashSet<String>,
    report: &mut StructureSyncReport,
) -> Result<(), AppError> {
    for document_id in existing {
        if expected.contains(document_id) {
            continue;
        }
        delete_document_row(tx, document_id, report)?;
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn insert_scene_row(
    tx: &Transaction<'_>,
    volume: &VolumeData,
    scene: &SceneData,
    location_ids: &HashSet<String>,
    volume_segment_ids: &HashSet<String>,
    now: i64,
    report: &mut StructureSyncReport,
) -> Result<(), AppError> {
    let container = match &scene.container {
        SceneContainer::Segment { segment_id } => {
            if !volume_segment_ids.contains(segment_id) {
                return Err(AppError::Other(format!(
                    "场景 {} 指向不属于本卷的场段 {}",
                    scene.id, segment_id
                )));
            }
            ("segment", Some(segment_id.clone()), None)
        }
        SceneContainer::Free { free_zone_id } => {
            if volume
                .free_zone
                .as_ref()
                .is_none_or(|zone| &zone.id != free_zone_id)
            {
                return Err(AppError::Other(format!(
                    "场景 {} 指向不存在的游离区 {}",
                    scene.id, free_zone_id
                )));
            }
            ("free", None, Some(free_zone_id.clone()))
        }
    };

    let location_id = scene
        .location_id
        .as_ref()
        .filter(|id| location_ids.contains(*id))
        .cloned();
    if scene.location_id.is_some() && location_id.is_none() {
        report
            .warnings
            .push(format!("场景 {} 的地点不存在，已置空", scene.id));
    }

    let active_outline = if scene.active_outline_version_id.is_empty() {
        None
    } else {
        scene
            .outline_versions
            .iter()
            .any(|version| version.id == scene.active_outline_version_id)
            .then(|| scene.active_outline_version_id.clone())
    };
    let draft_based_on = scene
        .draft_based_on_outline_version_id
        .as_ref()
        .filter(|id| {
            scene
                .outline_versions
                .iter()
                .any(|version| &version.id == *id)
        })
        .cloned();

    tx.execute(
        "INSERT INTO scenes
           (id, volume_id, container_type, segment_id, free_zone_id,
            order_index, title, location_id, story_time,
            active_outline_document_id, draft_based_on_document_id,
            draft_based_on_revision, status, notes, stale_body,
            created_at, updated_at, structure_hash)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11,
                 ?12, ?13, ?14, ?15, ?16, ?16, ?17)",
        params![
            scene.id,
            volume.id,
            container.0,
            container.1,
            container.2,
            scene.order,
            scene.title,
            location_id,
            scene.story_time,
            active_outline,
            draft_based_on,
            scene.draft_based_on_revision,
            scene.status,
            scene.notes,
            i64::from(scene.stale_body),
            now,
            scene_structure_hash(scene)
        ],
    )?;

    for version in &scene.outline_versions {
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
        tx.execute(
            "INSERT INTO scene_outline_versions
               (document_id, scene_id, name, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![version.id, scene.id, version.name, created, updated],
        )?;
    }
    Ok(())
}

fn insert_act(
    tx: &Transaction<'_>,
    volume_id: &str,
    line_id: Option<&str>,
    act: &ActData,
    now: i64,
) -> Result<(), AppError> {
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
            act.segments
                .first()
                .map(|segment| segment.index)
                .unwrap_or(0),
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

fn document_id(prefix: &str, id: &str) -> String {
    format!("doc-{prefix}-{id}")
}

fn to_seconds(value: i64) -> i64 {
    if value > 10_000_000_000 {
        value / 1000
    } else {
        value
    }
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
    use crate::documents::{DocumentWrite, save_documents};
    use crate::import::import_workspace;
    use crate::read::{ActData, OutlineVersionData, SceneContainer, SceneData, load_books};
    use std::path::Path;

    const FIXTURE: &str = include_str!("../tests/fixtures/workspace.json");

    fn imported(dir: &Path) -> Connection {
        let json_path = dir.join("workspace.json");
        std::fs::write(&json_path, FIXTURE).unwrap();
        let library_path = dir.join("structure.plotloom");
        let mut library = open_library(&library_path).unwrap();
        import_workspace(&mut library.conn, &json_path).unwrap();
        library.conn
    }

    fn doc_count(conn: &Connection) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM documents", [], |row| row.get(0))
            .unwrap()
    }

    fn entities_from(book: &BookData) -> BookEntitiesData {
        BookEntitiesData {
            book_id: book.id.clone(),
            protagonist_id: book.protagonist_id.clone(),
            characters: book.characters.clone(),
            locations: book.locations.clone(),
            events: book.events.clone(),
            organizations: book.organizations.clone(),
            memberships: book.memberships.clone(),
            character_relations: book.character_relations.clone(),
            connections: book.connections.clone(),
        }
    }

    #[test]
    fn unchanged_structure_sync_is_idempotent() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        let before_docs = doc_count(&conn);

        let report = sync_structure(&mut conn, &books).unwrap();
        assert_eq!(report.created_documents, 0);
        assert_eq!(report.deleted_documents, 0);
        assert_eq!(doc_count(&conn), before_docs);
        assert!(report.created_document_metas.is_empty());
        assert!(report.deleted_document_ids.is_empty());
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );

        let after = load_books(&conn).unwrap();
        assert_eq!(after.len(), books.len());
        assert_eq!(
            after[0].volumes[0].scenes[0].title,
            books[0].volumes[0].scenes[0].title
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM memberships", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            25
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM character_relations", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            10
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM connections", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            8
        );
    }

    #[test]
    fn syncs_structure_and_manages_documents() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let mut books = load_books(&conn).unwrap();

        books[0].title = "结构同步后的书名".into();
        books[0].volumes[0].title = "结构同步后的卷名".into();
        books[0].volumes[0].scenes[0].title = "结构同步后的场景".into();
        books[0].characters[0].name = "结构同步后的角色".into();

        let protagonist_id = books[0].characters[0].id.clone();
        let volume = &mut books[0].volumes[0];
        let segment_id = volume.acts[0].segments[0].id.clone();
        let new_version_id = "test-structure-new-ov".to_string();
        let new_scene_id = "test-structure-new-scene".to_string();
        volume.scenes.push(SceneData {
            id: new_scene_id.clone(),
            volume_id: volume.id.clone(),
            container: SceneContainer::Segment {
                segment_id: segment_id.clone(),
            },
            order: 99,
            title: "新增场景".into(),
            location_id: None,
            story_time: "测试时间".into(),
            character_ids: vec![protagonist_id],
            outline_versions: vec![crate::read::OutlineVersionData {
                id: new_version_id.clone(),
                name: "V1".into(),
                text: "新增场景的大纲".into(),
                revision: 3,
                created_at: 0,
                updated_at: 0,
            }],
            active_outline_version_id: new_version_id.clone(),
            draft: "新增场景的雏形".into(),
            draft_based_on_outline_version_id: Some(new_version_id.clone()),
            draft_based_on_revision: Some(3),
            status: "drafted".into(),
            sub_act_ids: vec![],
            notes: "同步测试".into(),
            stale_body: false,
        });
        let removed_scene_id = volume.scenes[1].id.clone();
        volume.scenes.remove(1);
        for chapter in &mut volume.chapters {
            chapter
                .mappings
                .retain(|mapping| mapping.scene_id != removed_scene_id);
        }

        let report = sync_structure(&mut conn, &books).unwrap();
        assert!(report.created_documents >= 2, "{report:?}");
        assert!(report.deleted_documents >= 1);
        assert!(
            report
                .created_document_metas
                .iter()
                .any(|document| document.id == new_version_id)
        );
        assert!(!report.deleted_document_ids.is_empty());

        let after = load_books(&conn).unwrap();
        assert_eq!(after[0].title, "结构同步后的书名");
        assert_eq!(after[0].volumes[0].title, "结构同步后的卷名");
        assert_eq!(after[0].volumes[0].scenes[0].title, "结构同步后的场景");
        assert_eq!(after[0].characters[0].name, "结构同步后的角色");
        let added = after[0].volumes[0]
            .scenes
            .iter()
            .find(|scene| scene.id == new_scene_id)
            .unwrap();
        assert_eq!(added.outline_versions[0].text, "新增场景的大纲");
        assert_eq!(added.draft, "新增场景的雏形");
        let segment = after[0].volumes[0].acts[0]
            .segments
            .iter()
            .find(|segment| segment.id == segment_id)
            .unwrap();
        assert_eq!(segment.scene_ids.last(), Some(&new_scene_id));
        assert!(
            !after[0].volumes[0]
                .scenes
                .iter()
                .any(|scene| scene.id == removed_scene_id)
        );
        assert!(
            report
                .created_document_metas
                .iter()
                .any(|document| document.owner_id == new_scene_id)
        );
        assert!(
            report
                .deleted_document_ids
                .iter()
                .any(|id| id == &document_id("scene-draft", &removed_scene_id))
        );
        assert!(
            !report
                .created_document_metas
                .iter()
                .any(|document| document.owner_id == removed_scene_id)
        );
    }

    #[test]
    fn structure_sync_preserves_existing_document_content() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let mut books = load_books(&conn).unwrap();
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
                content: "结构同步前保存的正文".into(),
                content_revision: None,
            }],
        )
        .unwrap();

        // 模拟前端结构快照里已有文档正文被清空。
        for volume in &mut books[0].volumes {
            for chapter in &mut volume.chapters {
                chapter.text.clear();
            }
        }
        sync_structure(&mut conn, &books).unwrap();
        let after = load_books(&conn).unwrap();
        assert!(
            after[0]
                .volumes
                .iter()
                .flat_map(|v| &v.chapters)
                .any(|chapter| chapter.id == document.owner_id
                    && chapter.text == "结构同步前保存的正文")
        );
    }

    #[test]
    fn deleting_a_volume_removes_its_structure_and_keeps_valid_documents() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let mut books = load_books(&conn).unwrap();
        let before_docs = doc_count(&conn);
        let removed_volume = books[0].volumes.pop().unwrap();
        let removed_scene_ids = removed_volume
            .scenes
            .iter()
            .map(|scene| scene.id.clone())
            .collect::<HashSet<_>>();

        let report = sync_structure(&mut conn, &books).unwrap();
        assert!(report.deleted_documents > 0);
        assert!(doc_count(&conn) < before_docs);

        let after = load_books(&conn).unwrap();
        assert_eq!(after[0].volumes.len(), books[0].volumes.len());
        assert!(
            !after[0]
                .volumes
                .iter()
                .flat_map(|volume| &volume.scenes)
                .any(|scene| removed_scene_ids.contains(&scene.id))
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM memberships WHERE from_volume_id = ?1",
                [&removed_volume.id],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
    }

    /// 大库整书快照同步基线：1000 场景 / 40 场段 / 约 100 万字大纲。
    /// 目前仍会重建全部结构行，这个测试用于约束回归，而不是增量性能目标。
    #[test]
    fn large_structure_sync_reports_duration() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let mut books = load_books(&conn).unwrap();

        let book = &mut books[0];
        let volume = &mut book.volumes[0];
        let template_scene = volume.scenes[0].clone();
        let template_act = volume.acts[0].clone();
        let outline_text = "场景大纲内容".repeat(170);

        let mut scenes = Vec::with_capacity(1000);
        let mut segments = Vec::new();
        for segment_index in 0..40 {
            let segment_id = format!("sync-seg-{segment_index}");
            let mut scene_ids = Vec::new();
            for offset in 0..25 {
                let index = segment_index * 25 + offset;
                let scene_id = format!("sync-scene-{index}");
                let version_id = format!("sync-ov-{index}");
                let mut scene = template_scene.clone();
                scene.id = scene_id.clone();
                scene.title = format!("同步场景 {index}");
                scene.order = index as i64;
                scene.container = SceneContainer::Segment {
                    segment_id: segment_id.clone(),
                };
                scene.outline_versions = vec![OutlineVersionData {
                    id: version_id.clone(),
                    name: "V1".into(),
                    text: outline_text.clone(),
                    revision: 1,
                    created_at: 0,
                    updated_at: 0,
                }];
                scene.active_outline_version_id = version_id;
                scene.draft.clear();
                scene.draft_based_on_outline_version_id = None;
                scene.draft_based_on_revision = None;
                scene.sub_act_ids.clear();
                scene.character_ids.clear();
                scenes.push(scene);
                scene_ids.push(scene_id);
            }
            let mut segment = template_act.segments[0].clone();
            segment.id = segment_id;
            segment.index = segment_index as i64 + 1;
            segment.title = format!("场段 {}", segment_index + 1);
            segment.scene_ids = scene_ids;
            segments.push(segment);
        }
        volume.acts = vec![ActData {
            segments,
            scene_ids: Vec::new(),
            ..template_act
        }];
        volume.scenes = scenes;
        volume.sublines.clear();
        volume.chapters.clear();
        volume.free_zone = None;

        let started = std::time::Instant::now();
        let report = sync_structure(&mut conn, &books).unwrap();
        let elapsed = started.elapsed();
        println!(
            "sync_structure(1000 scenes): {elapsed:?}, created={}, deleted={}",
            report.created_documents, report.deleted_documents
        );

        let loaded = load_books(&conn).unwrap();
        assert_eq!(loaded[0].volumes[0].scenes.len(), 1000);
        assert_eq!(loaded[0].volumes[0].acts[0].segments.len(), 40);

        // 真实编辑场景：结构 id 不变、文档不再重建，只改一个场景标题。
        let mut edited = books;
        edited[0].volumes[0].scenes[0].title = "改过的标题".into();
        let started = std::time::Instant::now();
        let report = sync_structure(&mut conn, &edited).unwrap();
        let report_json = serde_json::to_string(&report).unwrap();
        let full_index_json =
            serde_json::to_string(&crate::documents::load_document_index(&conn).unwrap()).unwrap();
        println!(
            "sync_structure(same ids): {:?}, created={}, deleted={}, report={} B, full index={} B",
            started.elapsed(),
            report.created_documents,
            report.deleted_documents,
            report_json.len(),
            full_index_json.len()
        );
        assert_eq!(report.created_documents, 0);
        assert_eq!(report.deleted_documents, 0);
        assert!(report.created_document_metas.is_empty());
        assert!(report.deleted_document_ids.is_empty());
        assert!(!report_json.contains("documentIndex"));
        assert!(
            report_json.len() * 20 < full_index_json.len(),
            "结构同步响应未压缩：{} B vs 全量索引 {} B",
            report_json.len(),
            full_index_json.len()
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
        assert!(
            elapsed < std::time::Duration::from_secs(5),
            "整书同步耗时 {elapsed:?} 超过 5s"
        );

        // 细粒度命令只更新目标场景，不扫描整卷。
        let mut command_books = load_books(&conn).unwrap();
        command_books[0].volumes[0].scenes[0].title = "命令改过的标题".into();
        let scene = command_books[0].volumes[0].scenes[0].clone();
        let started = std::time::Instant::now();
        apply_structure_edits(
            &mut conn,
            &[StructureEdit::SaveScene {
                book_id: command_books[0].id.clone(),
                volume_id: command_books[0].volumes[0].id.clone(),
                scene: Box::new(scene),
            }],
            &[],
        )
        .unwrap();
        let command_elapsed = started.elapsed();
        println!("apply_structure_edits(save one scene): {command_elapsed:?}");
        let loaded = load_books(&conn).unwrap();
        assert_eq!(loaded[0].volumes[0].scenes[0].title, "命令改过的标题");
        assert!(
            command_elapsed < std::time::Duration::from_millis(300),
            "单场景命令耗时 {command_elapsed:?} 超过 300ms"
        );
    }

    #[test]
    fn incremental_sync_keeps_unchanged_volumes() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        sync_structure(&mut conn, &books).unwrap();

        let stable_volume = books[0].volumes[1].clone();
        let stable_scene = stable_volume.scenes[0].clone();
        conn.execute(
            "UPDATE volumes SET created_at = 1 WHERE id = ?1",
            [&stable_volume.id],
        )
        .unwrap();
        conn.execute(
            "UPDATE scenes SET created_at = 1 WHERE id = ?1",
            [&stable_scene.id],
        )
        .unwrap();

        let same_volume_stable = books[0].volumes[0].scenes[1].clone();
        conn.execute(
            "UPDATE scenes SET created_at = 1 WHERE id = ?1",
            [&same_volume_stable.id],
        )
        .unwrap();
        conn.execute(
            "UPDATE volumes SET created_at = 1 WHERE id = ?1",
            [&books[0].volumes[0].id],
        )
        .unwrap();

        let mut edited = books;
        let edited_scene_id = edited[0].volumes[0].scenes[0].id.clone();
        edited[0].volumes[0].scenes[0].title = "增量修改标题".into();
        let report = sync_structure(&mut conn, &edited).unwrap();
        assert_eq!(report.created_documents, 0);
        assert_eq!(report.deleted_documents, 0);

        let volume_created: i64 = conn
            .query_row(
                "SELECT created_at FROM volumes WHERE id = ?1",
                [&stable_volume.id],
                |row| row.get(0),
            )
            .unwrap();
        let scene_created: i64 = conn
            .query_row(
                "SELECT created_at FROM scenes WHERE id = ?1",
                [&stable_scene.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(volume_created, 1, "未变化卷被错误重建");
        assert_eq!(scene_created, 1, "未变化卷的场景被错误重建");

        let same_volume_created: i64 = conn
            .query_row(
                "SELECT created_at FROM scenes WHERE id = ?1",
                [&same_volume_stable.id],
                |row| row.get(0),
            )
            .unwrap();
        let changed_created: i64 = conn
            .query_row(
                "SELECT created_at FROM scenes WHERE id = ?1",
                [&edited_scene_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(same_volume_created, 1, "同卷未变化场景被错误重建");
        assert_ne!(changed_created, 1, "变化场景应重建");

        let loaded = load_books(&conn).unwrap();
        assert_eq!(loaded[0].volumes[0].scenes[0].title, "增量修改标题");
        assert_eq!(loaded[0].volumes[0].scenes[1].id, same_volume_stable.id);
        assert_eq!(loaded[0].volumes[1].scenes[0].title, stable_scene.title);
    }

    #[test]
    fn entity_changes_force_a_full_volume_rebuild() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        sync_structure(&mut conn, &books).unwrap();

        let stable_volume = books[0].volumes[1].clone();
        let stable_scene = stable_volume.scenes[0].clone();
        conn.execute(
            "UPDATE volumes SET created_at = 1 WHERE id = ?1",
            [&stable_volume.id],
        )
        .unwrap();
        conn.execute(
            "UPDATE scenes SET created_at = 1 WHERE id = ?1",
            [&stable_scene.id],
        )
        .unwrap();

        let mut edited = books;
        edited[0].characters[0].name = "改名后的人物".into();
        sync_structure(&mut conn, &edited).unwrap();

        let volume_created: i64 = conn
            .query_row(
                "SELECT created_at FROM volumes WHERE id = ?1",
                [&stable_volume.id],
                |row| row.get(0),
            )
            .unwrap();
        let scene_created: i64 = conn
            .query_row(
                "SELECT created_at FROM scenes WHERE id = ?1",
                [&stable_scene.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_ne!(volume_created, 1, "实体变化后卷应重建");
        assert_ne!(scene_created, 1, "实体变化后场景应重建");
        let loaded = load_books(&conn).unwrap();
        assert!(
            loaded[0]
                .characters
                .iter()
                .any(|c| c.name == "改名后的人物")
        );
    }

    fn inflate_volume(volume: &mut crate::read::VolumeData, scene_count: usize, prefix: &str) {
        let template_scene = volume.scenes[0].clone();
        let mut act = volume.acts[0].clone();
        let segment_id = format!("{prefix}-seg");
        let mut scene_ids = Vec::new();
        let scenes = (0..scene_count)
            .map(|index| {
                let scene_id = format!("{prefix}-scene-{index}");
                let version_id = format!("{prefix}-ov-{index}");
                scene_ids.push(scene_id.clone());
                let mut scene = template_scene.clone();
                scene.id = scene_id;
                scene.title = format!("{prefix} 场景 {index}");
                scene.order = index as i64;
                scene.container = SceneContainer::Segment {
                    segment_id: segment_id.clone(),
                };
                scene.character_ids.clear();
                scene.sub_act_ids.clear();
                scene.draft.clear();
                scene.draft_based_on_outline_version_id = None;
                scene.draft_based_on_revision = None;
                scene.outline_versions = vec![OutlineVersionData {
                    id: version_id.clone(),
                    name: "V1".into(),
                    text: "场景大纲".repeat(80),
                    revision: 1,
                    created_at: 0,
                    updated_at: 0,
                }];
                scene.active_outline_version_id = version_id;
                scene
            })
            .collect::<Vec<_>>();
        let mut segment = act.segments[0].clone();
        segment.id = segment_id;
        segment.index = 1;
        segment.title = "大场段".into();
        segment.scene_ids = scene_ids;
        act.id = format!("{prefix}-act");
        act.segments = vec![segment];
        act.scene_ids.clear();
        volume.acts = vec![act];
        volume.scenes = scenes;
        volume.sublines.clear();
        volume.chapters.clear();
        volume.free_zone = None;
    }

    #[test]
    fn multi_volume_incremental_sync_skips_unchanged_volumes() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let mut books = load_books(&conn).unwrap();
        books[0].connections.clear();
        for (index, volume) in books[0].volumes.iter_mut().enumerate() {
            inflate_volume(volume, 300, &format!("multi-v{}", index + 1));
        }

        let first = std::time::Instant::now();
        sync_structure(&mut conn, &books).unwrap();
        println!("multi-volume full sync: {:?}", first.elapsed());

        for volume in &books[0].volumes[1..] {
            conn.execute(
                "UPDATE volumes SET created_at = 1 WHERE id = ?1",
                [&volume.id],
            )
            .unwrap();
            conn.execute(
                "UPDATE scenes SET created_at = 1 WHERE volume_id = ?1",
                [&volume.id],
            )
            .unwrap();
        }

        books[0].volumes[0].scenes[0].title = "多卷增量".into();
        let second = std::time::Instant::now();
        let report = sync_structure(&mut conn, &books).unwrap();
        println!("multi-volume incremental sync: {:?}", second.elapsed());
        assert_eq!(report.created_documents, 0);
        assert_eq!(report.deleted_documents, 0);

        for volume in &books[0].volumes[1..] {
            let volume_created: i64 = conn
                .query_row(
                    "SELECT created_at FROM volumes WHERE id = ?1",
                    [&volume.id],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(volume_created, 1, "未变化卷 {} 被重建", volume.id);
            let scenes: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM scenes
                     WHERE volume_id = ?1 AND created_at <> 1",
                    [&volume.id],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(scenes, 0, "未变化卷 {} 的场景被重建", volume.id);
        }
        let changed_created: i64 = conn
            .query_row(
                "SELECT created_at FROM volumes WHERE id = ?1",
                [&books[0].volumes[0].id],
                |row| row.get(0),
            )
            .unwrap();
        assert_ne!(changed_created, 1);
        let loaded = load_books(&conn).unwrap();
        assert_eq!(loaded[0].volumes[0].scenes[0].title, "多卷增量");
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
    }

    #[test]
    fn single_volume_scene_incremental_sync() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        sync_structure(&mut conn, &books).unwrap();

        let book_index = books
            .iter()
            .position(|book| book.volumes.len() == 1)
            .expect("single-volume seed book");
        let volume = books[book_index].volumes[0].clone();
        assert!(volume.scenes.len() >= 2);
        let changed_scene = volume.scenes[0].clone();
        let stable_scene = volume.scenes[1].clone();
        conn.execute(
            "UPDATE volumes SET created_at = 1 WHERE id = ?1",
            [&volume.id],
        )
        .unwrap();
        conn.execute(
            "UPDATE scenes SET created_at = 1 WHERE id = ?1",
            [&stable_scene.id],
        )
        .unwrap();

        let mut edited = books;
        edited[book_index].volumes[0].scenes[0].title = "单卷场景增量".into();
        let report = sync_structure(&mut conn, &edited).unwrap();
        assert_eq!(report.created_documents, 0);
        assert_eq!(report.deleted_documents, 0);

        let volume_created: i64 = conn
            .query_row(
                "SELECT created_at FROM volumes WHERE id = ?1",
                [&volume.id],
                |row| row.get(0),
            )
            .unwrap();
        let stable_created: i64 = conn
            .query_row(
                "SELECT created_at FROM scenes WHERE id = ?1",
                [&stable_scene.id],
                |row| row.get(0),
            )
            .unwrap();
        let changed_created: i64 = conn
            .query_row(
                "SELECT created_at FROM scenes WHERE id = ?1",
                [&changed_scene.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(volume_created, 1);
        assert_eq!(stable_created, 1);
        assert_ne!(changed_created, 1);
        let loaded = load_books(&conn).unwrap();
        assert_eq!(
            loaded[book_index].volumes[0].scenes[0].title,
            "单卷场景增量"
        );
        assert_eq!(loaded[book_index].volumes[0].scenes[1].id, stable_scene.id);
    }

    #[test]
    fn chapter_hash_rebuilds_only_changed_chapters() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        sync_structure(&mut conn, &books).unwrap();

        let volume = books[0].volumes[0].clone();
        assert!(volume.chapters.len() >= 2);
        let changed_chapter = volume.chapters[0].clone();
        let stable_chapter = volume.chapters[1].clone();
        conn.execute(
            "UPDATE chapters SET created_at = 1 WHERE id = ?1",
            [&stable_chapter.id],
        )
        .unwrap();

        let mut edited = books;
        edited[0].volumes[0].chapters[0].title = "只改这一章".into();
        let report = sync_structure(&mut conn, &edited).unwrap();
        assert_eq!(report.created_documents, 0);
        assert_eq!(report.deleted_documents, 0);

        let stable_created: i64 = conn
            .query_row(
                "SELECT created_at FROM chapters WHERE id = ?1",
                [&stable_chapter.id],
                |row| row.get(0),
            )
            .unwrap();
        let changed_created: i64 = conn
            .query_row(
                "SELECT created_at FROM chapters WHERE id = ?1",
                [&changed_chapter.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stable_created, 1, "未变化章被错误重建");
        assert_ne!(changed_created, 1, "变化章应重建");
        let loaded = load_books(&conn).unwrap();
        assert_eq!(loaded[0].volumes[0].chapters[0].title, "只改这一章");
    }

    #[test]
    fn incremental_sync_cleans_references_to_removed_scenes() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let mut books = load_books(&conn).unwrap();

        let volume = &books[0].volumes[0];
        let target_scene = volume.scenes[0].clone();
        let other_scene = volume.scenes[1].clone();
        let removed_id = target_scene.id.clone();
        let stable_volume = books[0].volumes[1].clone();
        let stable_scene = stable_volume.scenes[0].clone();

        let connection_id = books[0].connections[0].id.clone();
        books[0].connections[0].from_type = "scene".into();
        books[0].connections[0].from_id = target_scene.id.clone();
        books[0].connections[0].to_type = "scene".into();
        books[0].connections[0].to_id = other_scene.id.clone();
        let event_id = books[0].events[0].id.clone();
        books[0].events[0].scene_id = Some(target_scene.id.clone());

        sync_structure(&mut conn, &books).unwrap();
        conn.execute(
            "UPDATE volumes SET created_at = 1 WHERE id = ?1",
            [&stable_volume.id],
        )
        .unwrap();
        conn.execute(
            "UPDATE scenes SET created_at = 1 WHERE id = ?1",
            [&stable_scene.id],
        )
        .unwrap();

        let volume = &mut books[0].volumes[0];
        volume.scenes.retain(|scene| scene.id != removed_id);
        for act in &mut volume.acts {
            for segment in &mut act.segments {
                segment.scene_ids.retain(|id| id != &removed_id);
            }
        }
        if let Some(zone) = volume.free_zone.as_mut() {
            zone.scene_ids.retain(|id| id != &removed_id);
        }

        sync_structure(&mut conn, &books).unwrap();

        let connection_exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM connections WHERE id = ?1",
                [&connection_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(connection_exists, 0, "失效连接未清理");
        let event_scene: Option<String> = conn
            .query_row(
                "SELECT scene_id FROM events WHERE id = ?1",
                [&event_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(event_scene, None, "事件场景引用未清理");
        let scene_exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM scenes WHERE id = ?1",
                [&removed_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(scene_exists, 0);
        let docs: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM documents WHERE owner_id = ?1",
                [&removed_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(docs, 0, "删除场景的文档未清理");

        let volume_created: i64 = conn
            .query_row(
                "SELECT created_at FROM volumes WHERE id = ?1",
                [&stable_volume.id],
                |row| row.get(0),
            )
            .unwrap();
        let scene_created: i64 = conn
            .query_row(
                "SELECT created_at FROM scenes WHERE id = ?1",
                [&stable_scene.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(volume_created, 1);
        assert_eq!(scene_created, 1);
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
    }

    #[test]
    fn structure_edit_deserializes_camel_case_commands() {
        let edit: StructureEdit =
            serde_json::from_str(r#"{"kind":"deleteScene","bookId":"b1","sceneId":"s1"}"#)
                .unwrap();
        match edit {
            StructureEdit::DeleteScene { book_id, scene_id } => {
                assert_eq!(book_id, "b1");
                assert_eq!(scene_id, "s1");
            }
            other => panic!("unexpected edit: {other:?}"),
        }
    }

    #[test]
    fn scene_command_creates_scene_and_documents() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        let book = books[0].clone();
        let volume = book.volumes[0].clone();
        let segment_id = volume.acts[0].segments[0].id.clone();
        let scene_id = "test-command-new-scene".to_string();
        let version_id = "test-command-new-version".to_string();
        let scene = SceneData {
            id: scene_id.clone(),
            volume_id: volume.id.clone(),
            container: SceneContainer::Segment {
                segment_id: segment_id.clone(),
            },
            order: 999,
            title: "细粒度新增场景".into(),
            location_id: None,
            story_time: "测试时间".into(),
            character_ids: vec![book.characters[0].id.clone()],
            outline_versions: vec![OutlineVersionData {
                id: version_id.clone(),
                name: "V1".into(),
                text: "细粒度大纲".into(),
                revision: 4,
                created_at: 0,
                updated_at: 0,
            }],
            active_outline_version_id: version_id.clone(),
            draft: "细粒度雏形".into(),
            draft_based_on_outline_version_id: Some(version_id.clone()),
            draft_based_on_revision: Some(4),
            status: "drafted".into(),
            sub_act_ids: vec![],
            notes: "命令测试".into(),
            stale_body: false,
        };

        let report = apply_structure_edits(
            &mut conn,
            &[StructureEdit::SaveScene {
                book_id: book.id.clone(),
                volume_id: volume.id.clone(),
                scene: Box::new(scene.clone()),
            }],
            &[],
        )
        .unwrap();
        assert!(report.created_documents >= 2, "{report:?}");
        assert!(report.created_document_ids.contains(&version_id));
        assert!(report
            .created_document_metas
            .iter()
            .any(|document| document.owner_id == scene_id));

        let after = load_books(&conn).unwrap();
        let loaded = after[0].volumes[0]
            .scenes
            .iter()
            .find(|item| item.id == scene_id)
            .unwrap();
        assert_eq!(loaded.title, "细粒度新增场景");
        assert_eq!(loaded.outline_versions[0].text, "细粒度大纲");
        assert_eq!(loaded.draft, "细粒度雏形");
        assert_eq!(loaded.character_ids, scene.character_ids);
        let segment = after[0].volumes[0].acts[0]
            .segments
            .iter()
            .find(|item| item.id == segment_id)
            .unwrap();
        assert_eq!(segment.scene_ids.last(), Some(&scene_id));

        let stored_hash: String = conn
            .query_row(
                "SELECT structure_hash FROM volumes WHERE id = ?1",
                [&volume.id],
                |row| row.get(0),
            )
            .unwrap();
        assert!(stored_hash.is_empty(), "卷结构哈希应失效等待增量校准");

        let report = sync_structure(&mut conn, &after).unwrap();
        assert_eq!(report.created_documents, 0, "{report:?}");
        assert_eq!(report.deleted_documents, 0, "{report:?}");
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
    }

    #[test]
    fn scene_command_updates_without_touching_mappings_or_documents() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        let book = books[0].clone();
        let volume = books[0].volumes[0].clone();
        let mapped_scene = volume
            .chapters
            .iter()
            .flat_map(|chapter| chapter.mappings.iter())
            .find_map(|mapping| {
                volume
                    .scenes
                    .iter()
                    .find(|scene| scene.id == mapping.scene_id)
            })
            .cloned()
            .expect("夹具应含场景映射");
        assert!(!mapped_scene.outline_versions.is_empty());

        let mapping_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM mappings WHERE scene_id = ?1",
                [&mapped_scene.id],
                |row| row.get(0),
            )
            .unwrap();
        assert!(mapping_count > 0);
        let outline_document = mapped_scene.outline_versions[0].id.clone();
        let outline_content: String = conn
            .query_row(
                "SELECT content FROM documents WHERE id = ?1",
                [&outline_document],
                |row| row.get(0),
            )
            .unwrap();

        let mut updated = mapped_scene.clone();
        updated.title = "细粒度更新标题".into();
        updated.status = "written".into();
        updated.notes = "细粒度更新备注".into();
        if let Some(version) = updated.outline_versions.first_mut() {
            version.name = "改名版本".into();
        }
        let report = apply_structure_edits(
            &mut conn,
            &[StructureEdit::SaveScene {
                book_id: book.id.clone(),
                volume_id: volume.id.clone(),
                scene: Box::new(updated.clone()),
            }],
            &[],
        )
        .unwrap();
        assert_eq!(report.created_documents, 0, "{report:?}");
        assert_eq!(report.deleted_documents, 0, "{report:?}");

        let after = load_books(&conn).unwrap();
        let loaded = after[0].volumes[0]
            .scenes
            .iter()
            .find(|scene| scene.id == mapped_scene.id)
            .unwrap();
        assert_eq!(loaded.title, "细粒度更新标题");
        assert_eq!(loaded.status, "written");
        assert_eq!(loaded.notes, "细粒度更新备注");
        assert_eq!(loaded.outline_versions[0].name, "改名版本");
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM mappings WHERE scene_id = ?1",
                [&mapped_scene.id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            mapping_count,
            "场景更新不应丢失章映射"
        );
        assert_eq!(
            conn.query_row(
                "SELECT content FROM documents WHERE id = ?1",
                [&outline_document],
                |row| row.get::<_, String>(0),
            )
            .unwrap(),
            outline_content,
            "场景更新不应覆盖文档正文"
        );

        let report = sync_structure(&mut conn, &after).unwrap();
        assert_eq!(report.created_documents, 0, "{report:?}");
        assert_eq!(report.deleted_documents, 0, "{report:?}");

        let added_versions_before = after[0].volumes[0].scenes[0].outline_versions.len();
        assert!(added_versions_before > 0);
    }

    #[test]
    fn scene_command_moves_between_segments_without_losing_documents() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        let book = books[0].clone();
        let volume = books[0].volumes[0].clone();
        let scene = volume
            .scenes
            .iter()
            .find(|scene| matches!(scene.container, SceneContainer::Segment { .. }))
            .cloned()
            .expect("夹具应含场段场景");
        let source_segment_id = match &scene.container {
            SceneContainer::Segment { segment_id } => segment_id.clone(),
            SceneContainer::Free { .. } => unreachable!(),
        };
        let target = volume
            .acts
            .iter()
            .flat_map(|act| act.segments.iter())
            .find(|segment| segment.id != source_segment_id)
            .cloned()
            .expect("夹具应含其他场段");
        let target_max_order = volume
            .scenes
            .iter()
            .filter(|item| {
                matches!(
                    &item.container,
                    SceneContainer::Segment { segment_id }
                        if segment_id == &target.id
                )
            })
            .map(|item| item.order)
            .max()
            .unwrap_or(0);

        let mapping_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM mappings WHERE scene_id = ?1",
                [&scene.id],
                |row| row.get(0),
            )
            .unwrap();
        let outline_document = scene.outline_versions[0].id.clone();
        let outline_content: String = conn
            .query_row(
                "SELECT content FROM documents WHERE id = ?1",
                [&outline_document],
                |row| row.get(0),
            )
            .unwrap();

        let mut moved = scene.clone();
        moved.container = SceneContainer::Segment {
            segment_id: target.id.clone(),
        };
        moved.order = target_max_order + 1;
        let report = apply_structure_edits(
            &mut conn,
            &[StructureEdit::SaveScene {
                book_id: book.id.clone(),
                volume_id: volume.id.clone(),
                scene: Box::new(moved),
            }],
            &[],
        )
        .unwrap();
        assert_eq!(report.deleted_documents, 0, "{report:?}");

        let after = load_books(&conn).unwrap();
        let loaded = after[0].volumes[0]
            .scenes
            .iter()
            .find(|item| item.id == scene.id)
            .unwrap();
        assert!(matches!(
            &loaded.container,
            SceneContainer::Segment { segment_id } if segment_id == &target.id
        ));
        assert_eq!(loaded.order, target_max_order + 1);
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM mappings WHERE scene_id = ?1",
                [&scene.id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            mapping_count,
            "同卷移动不应丢失章映射"
        );
        assert_eq!(
            conn.query_row(
                "SELECT content FROM documents WHERE id = ?1",
                [&outline_document],
                |row| row.get::<_, String>(0),
            )
            .unwrap(),
            outline_content,
            "同卷移动不应覆盖文档正文"
        );
    }

    #[test]
    fn scene_command_deletes_scene_and_cleans_references() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let mut books = load_books(&conn).unwrap();
        let volume = books[0].volumes[0].clone();
        let target = volume.scenes[0].clone();
        let other = volume.scenes[1].clone();
        let connection_id = books[0].connections[0].id.clone();
        books[0].connections[0].from_type = "scene".into();
        books[0].connections[0].from_id = target.id.clone();
        books[0].connections[0].to_type = "scene".into();
        books[0].connections[0].to_id = other.id.clone();
        let event_id = books[0].events[0].id.clone();
        books[0].events[0].scene_id = Some(target.id.clone());
        sync_structure(&mut conn, &books).unwrap();

        let versions: Vec<String> = target
            .outline_versions
            .iter()
            .map(|version| version.id.clone())
            .collect();
        let report = apply_structure_edits(
            &mut conn,
            &[StructureEdit::DeleteScene {
                book_id: books[0].id.clone(),
                scene_id: target.id.clone(),
            }],
            &[],
        )
        .unwrap();
        assert!(report.deleted_documents >= 1, "{report:?}");

        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM scenes WHERE id = ?1",
                [&target.id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM mappings WHERE scene_id = ?1",
                [&target.id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM connections WHERE id = ?1",
                [&connection_id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            0
        );
        let event_scene: Option<String> = conn
            .query_row("SELECT scene_id FROM events WHERE id = ?1", [&event_id], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(event_scene, None);
        for document_id in versions {
            assert_eq!(
                conn.query_row(
                    "SELECT COUNT(*) FROM documents WHERE id = ?1",
                    [&document_id],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
                0
            );
        }

        let after = load_books(&conn).unwrap();
        assert!(!after[0].volumes[0]
            .scenes
            .iter()
            .any(|scene| scene.id == target.id));
        let report = sync_structure(&mut conn, &after).unwrap();
        assert_eq!(report.created_documents, 0, "{report:?}");
        assert_eq!(report.deleted_documents, 0, "{report:?}");
    }

    #[test]
    fn chapter_mapping_command_updates_only_target_chapter() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        let book = books[0].clone();
        let volume = books[0].volumes[0].clone();
        let chapter = volume.chapters[0].clone();
        let other_chapter = volume.chapters.get(1).cloned();
        let chapter_doc = document_id("chapter-text", &chapter.id);
        let chapter_content: String = conn
            .query_row(
                "SELECT content FROM documents WHERE id = ?1",
                [&chapter_doc],
                |row| row.get(0),
            )
            .unwrap();
        let other_mappings = other_chapter.as_ref().map(|item| item.mappings.len());

        let mut updated = chapter.clone();
        updated.title = "细粒度章名".into();
        updated.status = "final".into();
        if let Some(scene) = volume
            .scenes
            .iter()
            .find(|scene| !updated.mappings.iter().any(|mapping| mapping.scene_id == scene.id))
        {
            updated.mappings.push(crate::read::MappingData {
                id: "test-command-mapping".into(),
                scene_id: scene.id.clone(),
                coverage: "partial".into(),
                note: "细粒度映射".into(),
                words: Some(120),
            });
        }

        let report = apply_structure_edits(
            &mut conn,
            &[StructureEdit::SaveChapter {
                book_id: book.id.clone(),
                volume_id: volume.id.clone(),
                chapter: Box::new(updated.clone()),
            }],
            &[],
        )
        .unwrap();
        assert_eq!(report.created_documents, 0, "{report:?}");

        let after = load_books(&conn).unwrap();
        let loaded = after[0].volumes[0]
            .chapters
            .iter()
            .find(|item| item.id == chapter.id)
            .unwrap();
        assert_eq!(loaded.title, "细粒度章名");
        assert_eq!(loaded.status, "final");
        assert_eq!(loaded.mappings.len(), updated.mappings.len());
        assert!(loaded
            .mappings
            .iter()
            .any(|mapping| mapping.id == "test-command-mapping"));
        assert_eq!(
            conn.query_row(
                "SELECT content FROM documents WHERE id = ?1",
                [&chapter_doc],
                |row| row.get::<_, String>(0),
            )
            .unwrap(),
            chapter_content
        );
        if let Some(other) = other_chapter {
            let reloaded = after[0].volumes[0]
                .chapters
                .iter()
                .find(|item| item.id == other.id)
                .unwrap();
            assert_eq!(reloaded.mappings.len(), other_mappings.unwrap_or(0));
        }

        let report = sync_structure(&mut conn, &after).unwrap();
        assert_eq!(report.created_documents, 0, "{report:?}");
        assert_eq!(report.deleted_documents, 0, "{report:?}");
    }

    #[test]
    fn structure_edit_batch_rolls_back_on_invalid_scene() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        let book = books[0].clone();
        let volume = books[0].volumes[0].clone();
        let mut scene = volume.scenes[0].clone();
        scene.id = "test-command-rollback-scene".into();
        scene.volume_id = volume.id.clone();
        scene.order = 998;
        for (index, version) in scene.outline_versions.iter_mut().enumerate() {
            version.id = format!("test-command-rollback-version-{index}");
            version.text.clear();
        }
        if let Some(version) = scene.outline_versions.first() {
            scene.active_outline_version_id = version.id.clone();
        }
        scene.draft.clear();
        scene.draft_based_on_outline_version_id = None;
        scene.draft_based_on_revision = None;
        scene.character_ids.clear();
        scene.sub_act_ids.clear();

        let invalid_id = "test-command-invalid-segment-scene".to_string();
        let mut invalid = scene.clone();
        invalid.id = invalid_id.clone();
        invalid.container = SceneContainer::Segment {
            segment_id: "missing-segment".into(),
        };

        let error = apply_structure_edits(
            &mut conn,
            &[
                StructureEdit::SaveScene {
                    book_id: book.id.clone(),
                    volume_id: volume.id.clone(),
                    scene: Box::new(scene),
                },
                StructureEdit::SaveScene {
                    book_id: book.id.clone(),
                    volume_id: volume.id.clone(),
                    scene: Box::new(invalid),
                },
            ],
            &[],
        )
        .unwrap_err();
        assert!(error.to_string().contains("场段"));
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM scenes WHERE id IN
                   ('test-command-rollback-scene', 'test-command-invalid-segment-scene')",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            0,
            "批量命令失败必须整批回滚"
        );
    }

    #[test]
    fn entity_commands_update_rows_and_refresh_entities_hash() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        sync_structure(&mut conn, &books).unwrap();
        let mut book = books[0].clone();
        let volume = book.volumes[0].clone();
        conn.execute(
            "UPDATE volumes SET created_at = 1 WHERE id = ?1",
            [&volume.id],
        )
        .unwrap();

        let target = book
            .characters
            .iter()
            .find(|character| {
                Some(&character.id) != book.protagonist_id.as_ref()
                    && book
                        .volumes
                        .iter()
                        .flat_map(|item| item.scenes.iter())
                        .any(|scene| scene.character_ids.contains(&character.id))
            })
            .cloned()
            .expect("夹具应含被场景引用且非主角的人物");
        let target_id = target.id.clone();

        book.characters
            .retain(|character| character.id != target_id);
        book.memberships
            .retain(|membership| membership.character_id != target_id);
        book.character_relations.retain(|relation| {
            relation.from_character_id != target_id && relation.to_character_id != target_id
        });
        for item in &mut book.volumes {
            for scene in &mut item.scenes {
                scene.character_ids.retain(|id| id != &target_id);
            }
        }
        for event in &mut book.events {
            event.character_ids.retain(|id| id != &target_id);
        }

        let new_character = CharacterData {
            id: "test-command-character".into(),
            name: "命令新人物".into(),
            role: "配角".into(),
            description: "细粒度命令新增".into(),
            arc: "".into(),
        };
        book.characters.push(new_character.clone());
        if let Some(first) = book.characters.first_mut() {
            first.role = "命令改过的角色".into();
        }

        let mut edits = vec![
            StructureEdit::DeleteCharacter {
                book_id: book.id.clone(),
                character_id: target_id.clone(),
            },
            StructureEdit::SaveCharacter {
                book_id: book.id.clone(),
                character: new_character.clone(),
            },
            StructureEdit::SaveCharacter {
                book_id: book.id.clone(),
                character: book.characters[0].clone(),
            },
        ];
        for item in &book.volumes {
            for scene in &item.scenes {
                if !scene.character_ids.is_empty() {
                    edits.push(StructureEdit::SaveScene {
                        book_id: book.id.clone(),
                        volume_id: item.id.clone(),
                        scene: Box::new(scene.clone()),
                    });
                }
            }
        }
        for event in &book.events {
            edits.push(StructureEdit::SaveEvent {
                book_id: book.id.clone(),
                event: event.clone(),
            });
        }
        let entities = BookEntitiesData {
            book_id: book.id.clone(),
            protagonist_id: book.protagonist_id.clone(),
            characters: book.characters.clone(),
            locations: book.locations.clone(),
            events: book.events.clone(),
            organizations: book.organizations.clone(),
            memberships: book.memberships.clone(),
            character_relations: book.character_relations.clone(),
            connections: book.connections.clone(),
        };

        apply_structure_edits(&mut conn, &edits, std::slice::from_ref(&entities)).unwrap();

        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM characters WHERE id = ?1",
                [&target_id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM memberships WHERE character_id = ?1",
                [&target_id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM character_relations
                 WHERE from_character_id = ?1 OR to_character_id = ?1",
                [&target_id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM scene_characters WHERE character_id = ?1",
                [&target_id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            0
        );
        let stored_hash: String = conn
            .query_row(
                "SELECT entities_hash FROM books WHERE id = ?1",
                [&book.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored_hash, entities_hash(&book));

        let after = load_books(&conn).unwrap();
        sync_structure(&mut conn, &after).unwrap();
        let volume_created: i64 = conn
            .query_row(
                "SELECT created_at FROM volumes WHERE id = ?1",
                [&volume.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            volume_created, 1,
            "实体命令已刷新哈希，整库同步不应重建卷"
        );
    }

    #[test]
    fn location_event_and_connection_commands_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        let book = books[0].clone();
        let volume = book.volumes[0].clone();
        let scene = volume.scenes[0].clone();

        let location = LocationData {
            id: "test-command-location".into(),
            name: "命令地点".into(),
            kind: "地点".into(),
            description: "".into(),
        };
        let event = EventData {
            id: "test-command-event".into(),
            title: "命令事件".into(),
            time: "第三日".into(),
            location_id: Some(location.id.clone()),
            character_ids: vec![],
            scene_id: Some(scene.id.clone()),
            note: "".into(),
        };
        let connection = ConnectionData {
            id: "test-command-connection".into(),
            from_type: "scene".into(),
            from_id: scene.id.clone(),
            to_type: "scene".into(),
            to_id: volume.scenes[1].id.clone(),
            kind: "causal".into(),
            note: "命令连接".into(),
            fulfilled: false,
        };
        apply_structure_edits(
            &mut conn,
            &[
                StructureEdit::SaveLocation {
                    book_id: book.id.clone(),
                    location: location.clone(),
                },
                StructureEdit::SaveEvent {
                    book_id: book.id.clone(),
                    event: event.clone(),
                },
                StructureEdit::SaveConnection {
                    book_id: book.id.clone(),
                    connection: connection.clone(),
                },
            ],
            &[],
        )
        .unwrap();

        let loaded = load_books(&conn).unwrap();
        assert!(loaded[0]
            .locations
            .iter()
            .any(|item| item.id == location.id));
        let loaded_event = loaded[0]
            .events
            .iter()
            .find(|item| item.id == event.id)
            .unwrap();
        assert_eq!(loaded_event.scene_id.as_deref(), Some(scene.id.as_str()));
        assert_eq!(
            loaded_event.location_id.as_deref(),
            Some(location.id.as_str())
        );
        assert!(loaded[0]
            .connections
            .iter()
            .any(|item| item.id == connection.id));

        // 更新事件与连接，再删除三者。
        let mut updated_event = event.clone();
        updated_event.note = "改过的备注".into();
        updated_event.location_id = None;
        let mut updated_connection = connection.clone();
        updated_connection.note = "改过的连接".into();
        updated_connection.fulfilled = true;
        apply_structure_edits(
            &mut conn,
            &[
                StructureEdit::SaveEvent {
                    book_id: book.id.clone(),
                    event: updated_event.clone(),
                },
                StructureEdit::SaveConnection {
                    book_id: book.id.clone(),
                    connection: updated_connection.clone(),
                },
            ],
            &[],
        )
        .unwrap();
        let loaded = load_books(&conn).unwrap();
        let saved_event = loaded[0]
            .events
            .iter()
            .find(|item| item.id == event.id)
            .unwrap();
        assert_eq!(saved_event.note, "改过的备注");
        assert_eq!(saved_event.location_id, None);
        let saved_connection = loaded[0]
            .connections
            .iter()
            .find(|item| item.id == connection.id)
            .unwrap();
        assert_eq!(saved_connection.note, "改过的连接");
        assert!(saved_connection.fulfilled);

        apply_structure_edits(
            &mut conn,
            &[
                StructureEdit::DeleteLocation {
                    book_id: book.id.clone(),
                    location_id: location.id.clone(),
                },
                StructureEdit::DeleteEvent {
                    book_id: book.id.clone(),
                    event_id: event.id.clone(),
                },
                StructureEdit::DeleteConnection {
                    book_id: book.id.clone(),
                    connection_id: connection.id.clone(),
                },
            ],
            &[],
        )
        .unwrap();
        let loaded = load_books(&conn).unwrap();
        assert!(!loaded[0].locations.iter().any(|item| item.id == location.id));
        assert!(!loaded[0].events.iter().any(|item| item.id == event.id));
        assert!(!loaded[0]
            .connections
            .iter()
            .any(|item| item.id == connection.id));
    }

    #[test]
    fn volume_and_segment_commands_create_rows() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        let book = books[0].clone();
        let volume_id = "test-command-volume".to_string();
        let act_id = "test-command-act".to_string();
        let segment_id = "test-command-segment".to_string();
        let scene_id = "test-command-volume-scene".to_string();
        let version_id = "test-command-volume-version".to_string();
        let volume = VolumeData {
            id: volume_id.clone(),
            book_id: book.id.clone(),
            title: "命令新建卷".into(),
            order: 99,
            main_conflict: "命令冲突".into(),
            volume_outline: "命令卷大纲".into(),
            acts: vec![ActData {
                line_id: None,
                id: act_id.clone(),
                kind: "qi".into(),
                summary: "命令幕".into(),
                entry: "".into(),
                exit: "".into(),
                turning_point: "".into(),
                target_words: 1000,
                segments: vec![SegmentData {
                    id: segment_id.clone(),
                    act_id: act_id.clone(),
                    index: 1,
                    title: "命令场段".into(),
                    beat: "".into(),
                    pace: "normal".into(),
                    scene_ids: vec![scene_id.clone()],
                }],
                scene_ids: vec![],
            }],
            sublines: vec![],
            free_zone: None,
            scenes: vec![],
            chapters: vec![],
        };
        let scene = SceneData {
            id: scene_id.clone(),
            volume_id: volume_id.clone(),
            container: SceneContainer::Segment {
                segment_id: segment_id.clone(),
            },
            order: 1,
            title: "命令卷场景".into(),
            location_id: None,
            story_time: "".into(),
            character_ids: vec![],
            outline_versions: vec![OutlineVersionData {
                id: version_id.clone(),
                name: "V1".into(),
                text: "命令大纲".into(),
                revision: 1,
                created_at: 0,
                updated_at: 0,
            }],
            active_outline_version_id: version_id.clone(),
            draft: "命令雏形".into(),
            draft_based_on_outline_version_id: Some(version_id.clone()),
            draft_based_on_revision: Some(1),
            status: "drafted".into(),
            sub_act_ids: vec![],
            notes: "".into(),
            stale_body: false,
        };

        let report = apply_structure_edits(
            &mut conn,
            &[
                StructureEdit::SaveVolume {
                    book_id: book.id.clone(),
                    volume: Box::new(volume.clone()),
                },
                StructureEdit::SaveScene {
                    book_id: book.id.clone(),
                    volume_id: volume_id.clone(),
                    scene: Box::new(scene),
                },
            ],
            &[],
        )
        .unwrap();
        assert!(report.created_documents >= 3, "{report:?}");

        let loaded = load_books(&conn).unwrap();
        let saved = loaded[0]
            .volumes
            .iter()
            .find(|item| item.id == volume_id)
            .unwrap();
        assert_eq!(saved.title, "命令新建卷");
        assert_eq!(saved.volume_outline, "命令卷大纲");
        assert_eq!(saved.acts[0].segments[0].scene_ids, vec![scene_id.clone()]);
        assert_eq!(saved.scenes[0].title, "命令卷场景");
        assert_eq!(saved.scenes[0].draft, "命令雏形");

        // 在已有卷新增场段。
        let existing_volume = loaded[0].volumes[0].clone();
        let act = existing_volume.acts[0].clone();
        let new_segment = SegmentData {
            id: "test-command-added-seg".into(),
            act_id: act.id.clone(),
            index: 99,
            title: "命令新增场段".into(),
            beat: "".into(),
            pace: "fast".into(),
            scene_ids: vec![],
        };
        apply_structure_edits(
            &mut conn,
            &[StructureEdit::SaveSegment {
                book_id: book.id.clone(),
                volume_id: existing_volume.id.clone(),
                act_id: act.id.clone(),
                segment: new_segment.clone(),
            }],
            &[],
        )
        .unwrap();
        let loaded = load_books(&conn).unwrap();
        let saved = loaded[0].volumes[0]
            .acts
            .iter()
            .flat_map(|item| item.segments.iter())
            .find(|item| item.id == new_segment.id)
            .unwrap();
        assert_eq!(saved.title, "命令新增场段");
        assert_eq!(saved.pace, "fast");
    }

    #[test]
    fn delete_segment_command_removes_scenes_and_documents() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        let book = books[0].clone();
        let volume = book.volumes[0].clone();
        let segment = volume.acts[0].segments[0].clone();
        assert!(!segment.scene_ids.is_empty());
        let scene_ids: Vec<String> = segment.scene_ids.clone();
        let docs_before: i64 = conn
            .query_row("SELECT COUNT(*) FROM documents", [], |row| row.get(0))
            .unwrap();

        let report = apply_structure_edits(
            &mut conn,
            &[StructureEdit::DeleteSegment {
                book_id: book.id.clone(),
                segment_id: segment.id.clone(),
            }],
            &[],
        )
        .unwrap();
        assert!(report.deleted_documents > 0, "{report:?}");

        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM segments WHERE id = ?1",
                [&segment.id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            0
        );
        for scene_id in &scene_ids {
            assert_eq!(
                conn.query_row(
                    "SELECT COUNT(*) FROM scenes WHERE id = ?1",
                    [scene_id],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
                0
            );
            assert_eq!(
                conn.query_row(
                    "SELECT COUNT(*) FROM mappings WHERE scene_id = ?1",
                    [scene_id],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
                0
            );
            assert_eq!(
                conn.query_row(
                    "SELECT COUNT(*) FROM documents WHERE owner_id = ?1",
                    [scene_id],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
                0
            );
        }
        let docs_after: i64 = conn
            .query_row("SELECT COUNT(*) FROM documents", [], |row| row.get(0))
            .unwrap();
        assert!(docs_after < docs_before);

        let after = load_books(&conn).unwrap();
        sync_structure(&mut conn, &after).unwrap();
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
    }

    #[test]
    fn free_zone_command_creates_zone_for_scene() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        let book = books[0].clone();
        let volume = book
            .volumes
            .iter()
            .find(|item| item.free_zone.is_none())
            .cloned()
            .expect("夹具应含无游离区的卷");
        let zone = FreeZoneData {
            id: "test-command-free-zone".into(),
            title: "命令游离区".into(),
            note: "命令备注".into(),
            position: 999,
            scene_ids: vec!["test-command-free-scene".into()],
        };
        apply_structure_edits(
            &mut conn,
            &[StructureEdit::SaveFreeZone {
                book_id: book.id.clone(),
                volume_id: volume.id.clone(),
                free_zone: zone.clone(),
            }],
            &[],
        )
        .unwrap();
        let loaded = load_books(&conn).unwrap();
        let saved = loaded[0]
            .volumes
            .iter()
            .find(|item| item.id == volume.id)
            .unwrap();
        assert_eq!(
            saved.free_zone.as_ref().map(|item| item.title.as_str()),
            Some("命令游离区")
        );

        let scene = SceneData {
            id: "test-command-free-scene".into(),
            volume_id: volume.id.clone(),
            container: SceneContainer::Free {
                free_zone_id: zone.id.clone(),
            },
            order: 1,
            title: "命令游离场景".into(),
            location_id: None,
            story_time: "".into(),
            character_ids: vec![],
            outline_versions: vec![],
            active_outline_version_id: "".into(),
            draft: "".into(),
            draft_based_on_outline_version_id: None,
            draft_based_on_revision: None,
            status: "empty".into(),
            sub_act_ids: vec![],
            notes: "".into(),
            stale_body: false,
        };
        apply_structure_edits(
            &mut conn,
            &[StructureEdit::SaveScene {
                book_id: book.id.clone(),
                volume_id: volume.id.clone(),
                scene: Box::new(scene),
            }],
            &[],
        )
        .unwrap();
        let loaded = load_books(&conn).unwrap();
        let saved = loaded[0]
            .volumes
            .iter()
            .find(|item| item.id == volume.id)
            .unwrap();
        assert!(saved
            .scenes
            .iter()
            .any(|item| item.id == "test-command-free-scene"));
    }

    #[test]
    fn organization_membership_and_relation_commands_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        sync_structure(&mut conn, &books).unwrap();
        let mut book = books[0].clone();
        let volume = book.volumes[0].clone();
        conn.execute(
            "UPDATE volumes SET created_at = 1 WHERE id = ?1",
            [&volume.id],
        )
        .unwrap();

        let organization = OrganizationData {
            id: "test-command-org".into(),
            name: "命令组织".into(),
            kind: "company".into(),
            description: "".into(),
        };
        book.organizations.push(organization.clone());
        let membership = MembershipData {
            id: "test-command-membership".into(),
            character_id: book.characters[0].id.clone(),
            organization_id: organization.id.clone(),
            role: "成员".into(),
            from_volume_id: volume.id.clone(),
            to_volume_id: None,
            note: "命令归属".into(),
        };
        book.memberships.push(membership.clone());
        let relation = RelationData {
            id: "test-command-relation".into(),
            from_character_id: book.characters[0].id.clone(),
            to_character_id: book.characters[1].id.clone(),
            kind: "friend".into(),
            direction: "one-way".into(),
            from_volume_id: volume.id.clone(),
            to_volume_id: None,
            note: "命令关系".into(),
        };
        book.character_relations.push(relation.clone());

        apply_structure_edits(
            &mut conn,
            &[
                StructureEdit::SaveOrganization {
                    book_id: book.id.clone(),
                    organization: organization.clone(),
                },
                StructureEdit::SaveMembership {
                    book_id: book.id.clone(),
                    membership: membership.clone(),
                },
                StructureEdit::SaveCharacterRelation {
                    book_id: book.id.clone(),
                    relation: relation.clone(),
                },
            ],
            std::slice::from_ref(&entities_from(&book)),
        )
        .unwrap();

        let loaded = load_books(&conn).unwrap();
        assert!(loaded[0]
            .organizations
            .iter()
            .any(|item| item.id == organization.id));
        let saved_membership = loaded[0]
            .memberships
            .iter()
            .find(|item| item.id == membership.id)
            .unwrap();
        assert_eq!(saved_membership.role, "成员");
        assert_eq!(saved_membership.organization_id, organization.id);
        let saved_relation = loaded[0]
            .character_relations
            .iter()
            .find(|item| item.id == relation.id)
            .unwrap();
        assert_eq!(saved_relation.note, "命令关系");

        // 更新三个实体。
        let mut updated_org = organization.clone();
        updated_org.name = "命令组织（改）".into();
        let organization_index = book
            .organizations
            .iter()
            .position(|item| item.id == organization.id)
            .unwrap();
        book.organizations[organization_index] = updated_org.clone();
        let mut updated_membership = membership.clone();
        updated_membership.role = "核心成员".into();
        book.memberships.last_mut().unwrap().role = "核心成员".into();
        let mut updated_relation = relation.clone();
        updated_relation.direction = "two-way".into();
        book.character_relations.last_mut().unwrap().direction = "two-way".into();
        apply_structure_edits(
            &mut conn,
            &[
                StructureEdit::SaveOrganization {
                    book_id: book.id.clone(),
                    organization: updated_org.clone(),
                },
                StructureEdit::SaveMembership {
                    book_id: book.id.clone(),
                    membership: updated_membership.clone(),
                },
                StructureEdit::SaveCharacterRelation {
                    book_id: book.id.clone(),
                    relation: updated_relation.clone(),
                },
            ],
            std::slice::from_ref(&entities_from(&book)),
        )
        .unwrap();
        let loaded = load_books(&conn).unwrap();
        assert_eq!(
            loaded[0]
                .organizations
                .iter()
                .find(|item| item.id == organization.id)
                .unwrap()
                .name,
            "命令组织（改）"
        );
        assert_eq!(
            loaded[0]
                .memberships
                .iter()
                .find(|item| item.id == membership.id)
                .unwrap()
                .role,
            "核心成员"
        );
        assert_eq!(
            loaded[0]
                .character_relations
                .iter()
                .find(|item| item.id == relation.id)
                .unwrap()
                .direction,
            "two-way"
        );

        // 删除归属与关系，再删除组织（级联归属也应清空）。
        book.organizations
            .retain(|item| item.id != organization.id);
        book.memberships
            .retain(|item| item.id != membership.id);
        book.character_relations
            .retain(|item| item.id != relation.id);
        apply_structure_edits(
            &mut conn,
            &[
                StructureEdit::DeleteMembership {
                    book_id: book.id.clone(),
                    membership_id: membership.id.clone(),
                },
                StructureEdit::DeleteCharacterRelation {
                    book_id: book.id.clone(),
                    relation_id: relation.id.clone(),
                },
                StructureEdit::DeleteOrganization {
                    book_id: book.id.clone(),
                    organization_id: organization.id.clone(),
                },
            ],
            std::slice::from_ref(&entities_from(&book)),
        )
        .unwrap();

        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM organizations WHERE id = ?1",
                [&organization.id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM memberships WHERE organization_id = ?1",
                [&organization.id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM character_relations WHERE id = ?1",
                [&relation.id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            0
        );
        let stored_hash: String = conn
            .query_row(
                "SELECT entities_hash FROM books WHERE id = ?1",
                [&book.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored_hash, entities_hash(&book));

        let after = load_books(&conn).unwrap();
        sync_structure(&mut conn, &after).unwrap();
        let volume_created: i64 = conn
            .query_row(
                "SELECT created_at FROM volumes WHERE id = ?1",
                [&volume.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(volume_created, 1, "实体命令已刷新哈希，整库同步不应重建卷");
    }

    #[test]
    fn act_chapter_and_protagonist_commands_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        sync_structure(&mut conn, &books).unwrap();
        let mut book = books[0].clone();
        let volume = book.volumes[0].clone();

        let mut act = volume.acts[0].clone();
        act.summary = "命令改过的幕概要".into();
        act.turning_point = "命令转折".into();
        book.volumes[0].acts[0] = act.clone();
        apply_structure_edits(
            &mut conn,
            &[StructureEdit::SaveAct {
                book_id: book.id.clone(),
                volume_id: volume.id.clone(),
                act: Box::new(act.clone()),
            }],
            &[],
        )
        .unwrap();
        let loaded = load_books(&conn).unwrap();
        assert_eq!(loaded[0].volumes[0].acts[0].summary, "命令改过的幕概要");
        assert_eq!(loaded[0].volumes[0].acts[0].turning_point, "命令转折");

        let chapter = ChapterData {
            id: "test-command-chapter".into(),
            volume_id: volume.id.clone(),
            index: volume.chapters.iter().map(|item| item.index).max().unwrap_or(0) + 1,
            title: "命令新增章".into(),
            text: "命令章正文".into(),
            target_words: 3000,
            status: "draft".into(),
            mappings: vec![],
        };
        let report = apply_structure_edits(
            &mut conn,
            &[StructureEdit::SaveChapter {
                book_id: book.id.clone(),
                volume_id: volume.id.clone(),
                chapter: Box::new(chapter.clone()),
            }],
            &[],
        )
        .unwrap();
        assert_eq!(report.created_documents, 1, "{report:?}");
        let loaded = load_books(&conn).unwrap();
        let saved_chapter = loaded[0].volumes[0]
            .chapters
            .iter()
            .find(|item| item.id == chapter.id)
            .unwrap();
        assert_eq!(saved_chapter.title, "命令新增章");
        assert_eq!(saved_chapter.text, "命令章正文");

        let report = apply_structure_edits(
            &mut conn,
            &[StructureEdit::DeleteChapter {
                book_id: book.id.clone(),
                chapter_id: chapter.id.clone(),
            }],
            &[],
        )
        .unwrap();
        assert_eq!(report.deleted_documents, 1, "{report:?}");
        let loaded = load_books(&conn).unwrap();
        assert!(!loaded[0].volumes[0]
            .chapters
            .iter()
            .any(|item| item.id == chapter.id));
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM documents WHERE id = ?1",
                [document_id("chapter-text", &chapter.id)],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            0
        );

        // 手动切换主角并刷新实体哈希。先把幕/章命令造成的哈希失效校准回来。
        let loaded = load_books(&conn).unwrap();
        sync_structure(&mut conn, &loaded).unwrap();
        let mut book = loaded[0].clone();
        let next_protagonist = book
            .characters
            .iter()
            .find(|item| Some(&item.id) != book.protagonist_id.as_ref())
            .cloned()
            .expect("夹具应含配角");
        book.protagonist_id = Some(next_protagonist.id.clone());
        conn.execute(
            "UPDATE volumes SET created_at = 1 WHERE id = ?1",
            [&volume.id],
        )
        .unwrap();
        apply_structure_edits(
            &mut conn,
            &[StructureEdit::SaveProtagonist {
                book_id: book.id.clone(),
                protagonist_id: Some(next_protagonist.id.clone()),
            }],
            std::slice::from_ref(&entities_from(&book)),
        )
        .unwrap();
        let loaded = load_books(&conn).unwrap();
        assert_eq!(
            loaded[0].protagonist_id.as_deref(),
            Some(next_protagonist.id.as_str())
        );
        sync_structure(&mut conn, &loaded).unwrap();
        let volume_created: i64 = conn
            .query_row(
                "SELECT created_at FROM volumes WHERE id = ?1",
                [&volume.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(volume_created, 1, "主角命令刷新哈希后不应重建卷");
    }

    #[test]
    fn delete_volume_command_cleans_documents_and_requires_interval_updates() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        sync_structure(&mut conn, &books).unwrap();
        let book = books[0].clone();
        let volume = book
            .volumes
            .last()
            .cloned()
            .expect("夹具应含多卷");
        let previous_volume = book
            .volumes
            .iter()
            .rev()
            .nth(1)
            .cloned()
            .expect("夹具应含前一卷");
        let scene_ids: HashSet<String> =
            volume.scenes.iter().map(|scene| scene.id.clone()).collect();
        let chapter_ids: HashSet<String> = volume
            .chapters
            .iter()
            .map(|chapter| chapter.id.clone())
            .collect();
        let docs_before: i64 = conn
            .query_row("SELECT COUNT(*) FROM documents", [], |row| row.get(0))
            .unwrap();

        // 未先调整归属/关系时应拒绝删除。
        let refs: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM memberships
                 WHERE from_volume_id = ?1 OR to_volume_id = ?1",
                [&volume.id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap()
            + conn
                .query_row(
                    "SELECT COUNT(*) FROM character_relations
                     WHERE from_volume_id = ?1 OR to_volume_id = ?1",
                    [&volume.id],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap();
        if refs > 0 {
            let error = apply_structure_edits(
                &mut conn,
                &[StructureEdit::DeleteVolume {
                    book_id: book.id.clone(),
                    volume_id: volume.id.clone(),
                }],
                &[],
            )
            .unwrap_err();
            assert!(error.to_string().contains("归属") || error.to_string().contains("关系"));
        }

        // 模拟前端把时期区间修到相邻卷，再删除。
        conn.execute(
            "UPDATE memberships SET from_volume_id = ?1
             WHERE from_volume_id = ?2",
            params![previous_volume.id, volume.id],
        )
        .unwrap();
        conn.execute(
            "UPDATE memberships SET to_volume_id = ?1
             WHERE to_volume_id = ?2",
            params![previous_volume.id, volume.id],
        )
        .unwrap();
        conn.execute(
            "UPDATE character_relations SET from_volume_id = ?1
             WHERE from_volume_id = ?2",
            params![previous_volume.id, volume.id],
        )
        .unwrap();
        conn.execute(
            "UPDATE character_relations SET to_volume_id = ?1
             WHERE to_volume_id = ?2",
            params![previous_volume.id, volume.id],
        )
        .unwrap();

        let report = apply_structure_edits(
            &mut conn,
            &[StructureEdit::DeleteVolume {
                book_id: book.id.clone(),
                volume_id: volume.id.clone(),
            }],
            &[],
        )
        .unwrap();
        assert!(report.deleted_documents > 0, "{report:?}");

        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM volumes WHERE id = ?1",
                [&volume.id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            0
        );
        for scene_id in &scene_ids {
            assert_eq!(
                conn.query_row(
                    "SELECT COUNT(*) FROM scenes WHERE id = ?1",
                    [scene_id],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
                0
            );
            assert_eq!(
                conn.query_row(
                    "SELECT COUNT(*) FROM documents WHERE owner_id = ?1",
                    [scene_id],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
                0
            );
        }
        for chapter_id in &chapter_ids {
            assert_eq!(
                conn.query_row(
                    "SELECT COUNT(*) FROM documents WHERE owner_id = ?1",
                    [chapter_id],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
                0
            );
        }
        let docs_after: i64 = conn
            .query_row("SELECT COUNT(*) FROM documents", [], |row| row.get(0))
            .unwrap();
        assert!(docs_after < docs_before);
        for scene_id in &scene_ids {
            assert_eq!(
                conn.query_row(
                    "SELECT COUNT(*) FROM connections
                     WHERE (from_type = 'scene' AND from_id = ?1)
                        OR (to_type = 'scene' AND to_id = ?1)",
                    [scene_id],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
                0,
                "被删卷内场景的连接应清理"
            );
        }
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
    }

    #[test]
    fn subline_commands_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        sync_structure(&mut conn, &books).unwrap();
        let book = books[0].clone();
        let volume = book.volumes[0].clone();
        let line = volume
            .sublines
            .first()
            .cloned()
            .expect("夹具应含支线");
        let act = line.acts.first().cloned().expect("支线应含幕");

        let mut updated_line = line.clone();
        updated_line.name = "命令支线（改）".into();
        updated_line.start_note = Some("命令前史说明".into());
        apply_structure_edits(
            &mut conn,
            &[StructureEdit::SaveSubline {
                book_id: book.id.clone(),
                volume_id: volume.id.clone(),
                line: Box::new(updated_line.clone()),
            }],
            &[],
        )
        .unwrap();
        let loaded = load_books(&conn).unwrap();
        let saved_line = loaded[0].volumes[0]
            .sublines
            .iter()
            .find(|item| item.id == line.id)
            .unwrap();
        assert_eq!(saved_line.name, "命令支线（改）");
        assert_eq!(saved_line.start_note.as_deref(), Some("命令前史说明"));

        let mut updated_act = act.clone();
        updated_act.summary = "命令支线幕概要".into();
        updated_act.turning_point = "命令支线转折".into();
        apply_structure_edits(
            &mut conn,
            &[StructureEdit::SaveSublineAct {
                book_id: book.id.clone(),
                volume_id: volume.id.clone(),
                line_id: line.id.clone(),
                act: Box::new(updated_act.clone()),
            }],
            &[],
        )
        .unwrap();
        let loaded = load_books(&conn).unwrap();
        let saved_act = loaded[0].volumes[0].sublines[0]
            .acts
            .iter()
            .find(|item| item.id == act.id)
            .unwrap();
        assert_eq!(saved_act.summary, "命令支线幕概要");
        assert_eq!(saved_act.turning_point, "命令支线转折");

        // 给支线幕新增一个场景标签。
        let scene = volume
            .scenes
            .iter()
            .find(|scene| !act.scene_ids.contains(&scene.id))
            .cloned()
            .expect("夹具应含未标记场景");
        let mut tagged_act = updated_act.clone();
        tagged_act.scene_ids.push(scene.id.clone());
        apply_structure_edits(
            &mut conn,
            &[StructureEdit::SaveSublineAct {
                book_id: book.id.clone(),
                volume_id: volume.id.clone(),
                line_id: line.id.clone(),
                act: Box::new(tagged_act.clone()),
            }],
            &[],
        )
        .unwrap();
        let loaded = load_books(&conn).unwrap();
        let tagged_scene = loaded[0]
            .volumes
            .iter()
            .flat_map(|item| item.scenes.iter())
            .find(|item| item.id == scene.id)
            .unwrap();
        assert!(tagged_scene.sub_act_ids.contains(&act.id));
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM scene_subline_tags
                 WHERE scene_id = ?1 AND act_id = ?2",
                params![scene.id, act.id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            1
        );

        // 新增整条支线（含支线幕与标签）。
        let new_line = LineData {
            id: "test-command-line".into(),
            name: "命令新增支线".into(),
            kind: "sub".into(),
            color: "#999999".into(),
            theme: "命令主题".into(),
            parent_id: None,
            start_before_main: Some(false),
            recall_scene_id: None,
            start_note: Some("命令前史".into()),
            acts: vec![ActData {
                line_id: Some("test-command-line".into()),
                id: "test-command-line-cheng".into(),
                kind: "cheng".into(),
                summary: "新增支线幕".into(),
                entry: "".into(),
                exit: "".into(),
                turning_point: "".into(),
                target_words: 1000,
                segments: vec![],
                scene_ids: vec![scene.id.clone()],
            }],
        };
        apply_structure_edits(
            &mut conn,
            &[StructureEdit::SaveSubline {
                book_id: book.id.clone(),
                volume_id: volume.id.clone(),
                line: Box::new(new_line.clone()),
            }],
            &[],
        )
        .unwrap();
        let loaded = load_books(&conn).unwrap();
        let saved_line = loaded[0].volumes[0]
            .sublines
            .iter()
            .find(|item| item.id == new_line.id)
            .unwrap();
        assert_eq!(saved_line.name, "命令新增支线");
        assert_eq!(saved_line.acts.len(), 1);
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM scene_subline_tags
                 WHERE scene_id = ?1 AND act_id = ?2",
                params![scene.id, "test-command-line-cheng"],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            1
        );

        // 删除支线幕与整条支线。
        apply_structure_edits(
            &mut conn,
            &[
                StructureEdit::DeleteSublineAct {
                    book_id: book.id.clone(),
                    act_id: act.id.clone(),
                },
                StructureEdit::DeleteSubline {
                    book_id: book.id.clone(),
                    line_id: new_line.id.clone(),
                },
            ],
            &[],
        )
        .unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM acts WHERE id = ?1",
                [&act.id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM scene_subline_tags WHERE act_id = ?1",
                [&act.id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM lines WHERE id = ?1",
                [&new_line.id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            0
        );

        let after = load_books(&conn).unwrap();
        let report = sync_structure(&mut conn, &after).unwrap();
        assert!(report.warnings.is_empty(), "{report:?}");
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
    }

    #[test]
    fn act_add_delete_and_volume_metadata_commands() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        sync_structure(&mut conn, &books).unwrap();
        let book = books[0].clone();
        let volume = book.volumes[0].clone();
        let removed_act = volume.acts.last().cloned().expect("夹具应含幕");
        let removed_scene_ids: HashSet<String> = removed_act
            .segments
            .iter()
            .flat_map(|segment| segment.scene_ids.iter().cloned())
            .collect();
        let docs_before: i64 = conn
            .query_row("SELECT COUNT(*) FROM documents", [], |row| row.get(0))
            .unwrap();

        let report = apply_structure_edits(
            &mut conn,
            &[StructureEdit::DeleteAct {
                book_id: book.id.clone(),
                act_id: removed_act.id.clone(),
            }],
            &[],
        )
        .unwrap();
        assert!(report.deleted_documents > 0, "{report:?}");
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM acts WHERE id = ?1",
                [&removed_act.id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            0
        );
        for scene_id in &removed_scene_ids {
            assert_eq!(
                conn.query_row(
                    "SELECT COUNT(*) FROM scenes WHERE id = ?1",
                    [scene_id],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
                0
            );
            assert_eq!(
                conn.query_row(
                    "SELECT COUNT(*) FROM documents WHERE owner_id = ?1",
                    [scene_id],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
                0
            );
            assert_eq!(
                conn.query_row(
                    "SELECT COUNT(*) FROM connections
                     WHERE (from_type = 'scene' AND from_id = ?1)
                        OR (to_type = 'scene' AND to_id = ?1)",
                    [scene_id],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
                0
            );
        }
        let docs_after: i64 = conn
            .query_row("SELECT COUNT(*) FROM documents", [], |row| row.get(0))
            .unwrap();
        assert!(docs_after < docs_before);

        // 重新加入同类型的主线幕，再挂场段与场景。
        let new_act_id = "test-command-new-act".to_string();
        let new_act = ActData {
            line_id: None,
            id: new_act_id.clone(),
            kind: removed_act.kind.clone(),
            summary: "命令新增幕".into(),
            entry: "".into(),
            exit: "".into(),
            turning_point: "命令转折".into(),
            target_words: 2000,
            segments: vec![],
            scene_ids: vec![],
        };
        apply_structure_edits(
            &mut conn,
            &[StructureEdit::SaveAct {
                book_id: book.id.clone(),
                volume_id: volume.id.clone(),
                act: Box::new(new_act.clone()),
            }],
            &[],
        )
        .unwrap();
        let loaded = load_books(&conn).unwrap();
        let saved_act = loaded[0].volumes[0]
            .acts
            .iter()
            .find(|item| item.id == new_act_id)
            .unwrap();
        assert_eq!(saved_act.summary, "命令新增幕");

        let segment_id = "test-command-new-act-seg".to_string();
        let scene_id = "test-command-new-act-scene".to_string();
        let version_id = "test-command-new-act-ov".to_string();
        apply_structure_edits(
            &mut conn,
            &[
                StructureEdit::SaveSegment {
                    book_id: book.id.clone(),
                    volume_id: volume.id.clone(),
                    act_id: new_act_id.clone(),
                    segment: SegmentData {
                        id: segment_id.clone(),
                        act_id: new_act_id.clone(),
                        index: 1,
                        title: "新增幕场段".into(),
                        beat: "".into(),
                        pace: "normal".into(),
                        scene_ids: vec![scene_id.clone()],
                    },
                },
                StructureEdit::SaveScene {
                    book_id: book.id.clone(),
                    volume_id: volume.id.clone(),
                    scene: Box::new(SceneData {
                        id: scene_id.clone(),
                        volume_id: volume.id.clone(),
                        container: SceneContainer::Segment {
                            segment_id: segment_id.clone(),
                        },
                        order: 1,
                        title: "新增幕场景".into(),
                        location_id: None,
                        story_time: "".into(),
                        character_ids: vec![],
                        outline_versions: vec![OutlineVersionData {
                            id: version_id.clone(),
                            name: "V1".into(),
                            text: "新增幕场景大纲".into(),
                            revision: 1,
                            created_at: 0,
                            updated_at: 0,
                        }],
                        active_outline_version_id: version_id.clone(),
                        draft: "".into(),
                        draft_based_on_outline_version_id: Some(version_id),
                        draft_based_on_revision: Some(1),
                        status: "outlined".into(),
                        sub_act_ids: vec![],
                        notes: "".into(),
                        stale_body: false,
                    }),
                },
            ],
            &[],
        )
        .unwrap();
        let loaded = load_books(&conn).unwrap();
        let saved_volume = loaded[0]
            .volumes
            .iter()
            .find(|item| item.id == volume.id)
            .unwrap();
        assert!(saved_volume.acts.iter().any(|item| {
            item.id == new_act_id
                && item
                    .segments
                    .iter()
                    .any(|segment| segment.scene_ids.contains(&scene_id))
        }));

        // 卷元数据更新。
        let mut updated_volume = saved_volume.clone();
        updated_volume.title = "命令卷名".into();
        updated_volume.main_conflict = "命令主矛盾".into();
        apply_structure_edits(
            &mut conn,
            &[StructureEdit::SaveVolume {
                book_id: book.id.clone(),
                volume: Box::new(updated_volume),
            }],
            &[],
        )
        .unwrap();
        let loaded = load_books(&conn).unwrap();
        let saved_volume = loaded[0]
            .volumes
            .iter()
            .find(|item| item.id == volume.id)
            .unwrap();
        assert_eq!(saved_volume.title, "命令卷名");
        assert_eq!(saved_volume.main_conflict, "命令主矛盾");

        let report = sync_structure(&mut conn, &loaded).unwrap();
        assert!(report.warnings.is_empty(), "{report:?}");
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
    }

    #[test]
    fn book_meta_command_updates_without_rebuilding_volumes() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        sync_structure(&mut conn, &books).unwrap();
        let book = books[0].clone();
        let volume = book.volumes[0].clone();
        conn.execute(
            "UPDATE volumes SET created_at = 1 WHERE id = ?1",
            [&volume.id],
        )
        .unwrap();

        apply_structure_edits(
            &mut conn,
            &[StructureEdit::SaveBookMeta {
                book_id: book.id.clone(),
                title: "命令书名".into(),
                subtitle: "命令副标题".into(),
                genre: "命令体裁".into(),
                target_words: 123_456,
            }],
            &[],
        )
        .unwrap();

        let loaded = load_books(&conn).unwrap();
        let saved = loaded
            .iter()
            .find(|item| item.id == book.id)
            .unwrap();
        assert_eq!(saved.title, "命令书名");
        assert_eq!(saved.subtitle, "命令副标题");
        assert_eq!(saved.genre, "命令体裁");
        assert_eq!(saved.target_words, 123_456);

        sync_structure(&mut conn, &loaded).unwrap();
        let volume_created: i64 = conn
            .query_row(
                "SELECT created_at FROM volumes WHERE id = ?1",
                [&volume.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(volume_created, 1, "书籍元数据更新不应重建卷");
    }

    #[test]
    fn act_kind_and_subline_act_kind_swaps() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        sync_structure(&mut conn, &books).unwrap();
        let book = books[0].clone();
        let volume = book.volumes[0].clone();
        let first_act = volume.acts[0].clone();
        let second_act = volume.acts[1].clone();
        let scene_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM scenes WHERE volume_id = ?1",
                [&volume.id],
                |row| row.get(0),
            )
            .unwrap();

        apply_structure_edits(
            &mut conn,
            &[StructureEdit::SaveActKinds {
                book_id: book.id.clone(),
                volume_id: volume.id.clone(),
                assignments: vec![
                    ActKindAssignment {
                        act_id: first_act.id.clone(),
                        kind: second_act.kind.clone(),
                    },
                    ActKindAssignment {
                        act_id: second_act.id.clone(),
                        kind: first_act.kind.clone(),
                    },
                ],
            }],
            &[],
        )
        .unwrap();

        let loaded = load_books(&conn).unwrap();
        let saved_volume = loaded[0]
            .volumes
            .iter()
            .find(|item| item.id == volume.id)
            .unwrap();
        assert_eq!(
            saved_volume
                .acts
                .iter()
                .find(|item| item.id == first_act.id)
                .unwrap()
                .kind,
            second_act.kind
        );
        assert_eq!(
            saved_volume
                .acts
                .iter()
                .find(|item| item.id == second_act.id)
                .unwrap()
                .kind,
            first_act.kind
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM scenes WHERE volume_id = ?1",
                [&volume.id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            scene_count,
            "幕类型互换不应影响场景"
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'index' AND name = 'acts_main_kind_idx'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            1,
            "幕类型唯一索引应重建"
        );

        // 支线幕类型互换。
        let line = volume
            .sublines
            .iter()
            .find(|line| line.acts.len() >= 2)
            .cloned()
            .expect("夹具应含至少两幕的支线");
        let first_line_act = line.acts[0].clone();
        let second_line_act = line.acts[1].clone();
        apply_structure_edits(
            &mut conn,
            &[StructureEdit::SaveSublineActKinds {
                book_id: book.id.clone(),
                line_id: line.id.clone(),
                assignments: vec![
                    ActKindAssignment {
                        act_id: first_line_act.id.clone(),
                        kind: second_line_act.kind.clone(),
                    },
                    ActKindAssignment {
                        act_id: second_line_act.id.clone(),
                        kind: first_line_act.kind.clone(),
                    },
                ],
            }],
            &[],
        )
        .unwrap();
        let loaded = load_books(&conn).unwrap();
        let saved_line = loaded[0].volumes[0]
            .sublines
            .iter()
            .find(|item| item.id == line.id)
            .unwrap();
        assert_eq!(
            saved_line
                .acts
                .iter()
                .find(|item| item.id == first_line_act.id)
                .unwrap()
                .kind,
            second_line_act.kind
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'index' AND name = 'acts_line_kind_idx'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            1,
            "支线幕类型唯一索引应重建"
        );

        let report = sync_structure(&mut conn, &loaded).unwrap();
        assert!(report.warnings.is_empty(), "{report:?}");
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
    }

    #[test]
    fn act_kind_and_metadata_batch_update() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        sync_structure(&mut conn, &books).unwrap();
        let book = books[0].clone();
        let volume = book.volumes[0].clone();
        let [first, second] = [
            volume.acts[0].clone(),
            volume.acts[1].clone(),
        ];

        let mut first_update = first.clone();
        first_update.summary = "类型与概要同时修改".into();
        apply_structure_edits(
            &mut conn,
            &[
                StructureEdit::SaveAct {
                    book_id: book.id.clone(),
                    volume_id: volume.id.clone(),
                    act: Box::new(first_update),
                },
                StructureEdit::SaveActKinds {
                    book_id: book.id.clone(),
                    volume_id: volume.id.clone(),
                    assignments: vec![
                        ActKindAssignment {
                            act_id: first.id.clone(),
                            kind: second.kind.clone(),
                        },
                        ActKindAssignment {
                            act_id: second.id.clone(),
                            kind: first.kind.clone(),
                        },
                    ],
                },
            ],
            &[],
        )
        .unwrap();
        let loaded = load_books(&conn).unwrap();
        let saved_volume = loaded[0]
            .volumes
            .iter()
            .find(|item| item.id == volume.id)
            .unwrap();
        let saved_first = saved_volume
            .acts
            .iter()
            .find(|item| item.id == first.id)
            .unwrap();
        assert_eq!(saved_first.summary, "类型与概要同时修改");
        assert_eq!(saved_first.kind, second.kind);
        assert_eq!(
            saved_volume
                .acts
                .iter()
                .find(|item| item.id == second.id)
                .unwrap()
                .kind,
            first.kind
        );

        // 支线幕同样支持类型与元数据同时修改。
        let line = volume
            .sublines
            .iter()
            .find(|line| line.acts.len() >= 2)
            .cloned()
            .expect("夹具应含至少两幕的支线");
        let first_line_act = line.acts[0].clone();
        let second_line_act = line.acts[1].clone();
        let mut first_line_update = first_line_act.clone();
        first_line_update.summary = "支线类型与概要同时修改".into();
        apply_structure_edits(
            &mut conn,
            &[
                StructureEdit::SaveSublineAct {
                    book_id: book.id.clone(),
                    volume_id: volume.id.clone(),
                    line_id: line.id.clone(),
                    act: Box::new(first_line_update),
                },
                StructureEdit::SaveSublineActKinds {
                    book_id: book.id.clone(),
                    line_id: line.id.clone(),
                    assignments: vec![
                        ActKindAssignment {
                            act_id: first_line_act.id.clone(),
                            kind: second_line_act.kind.clone(),
                        },
                        ActKindAssignment {
                            act_id: second_line_act.id.clone(),
                            kind: first_line_act.kind.clone(),
                        },
                    ],
                },
            ],
            &[],
        )
        .unwrap();
        let loaded = load_books(&conn).unwrap();
        let saved_line = loaded[0].volumes[0]
            .sublines
            .iter()
            .find(|item| item.id == line.id)
            .unwrap();
        let saved_line_act = saved_line
            .acts
            .iter()
            .find(|item| item.id == first_line_act.id)
            .unwrap();
        assert_eq!(saved_line_act.summary, "支线类型与概要同时修改");
        assert_eq!(saved_line_act.kind, second_line_act.kind);

        let report = sync_structure(&mut conn, &loaded).unwrap();
        assert!(report.warnings.is_empty(), "{report:?}");
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
    }

    #[test]
    fn hash_views_match_legacy_clone_serialization() {
        fn legacy_normalized_scene(scene: &SceneData) -> SceneData {
            let mut copy = scene.clone();
            copy.draft.clear();
            for version in &mut copy.outline_versions {
                version.text.clear();
                version.revision = 0;
                version.created_at = 0;
                version.updated_at = 0;
            }
            copy
        }

        let dir = tempfile::tempdir().unwrap();
        let conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        for book in &books {
            for volume in &book.volumes {
                for scene in &volume.scenes {
                    let legacy = content_hash(
                        &serde_json::to_string(&legacy_normalized_scene(scene)).unwrap(),
                    );
                    assert_eq!(scene_structure_hash(scene), legacy);
                }
                for chapter in &volume.chapters {
                    let mut copy = chapter.clone();
                    copy.text.clear();
                    let legacy = content_hash(&serde_json::to_string(&copy).unwrap());
                    assert_eq!(chapter_structure_hash(chapter), legacy);
                }

                let mut container = volume.clone();
                container.volume_outline.clear();
                container.scenes.clear();
                container.chapters.clear();
                for act in container
                    .acts
                    .iter_mut()
                    .chain(container.sublines.iter_mut().flat_map(|line| line.acts.iter_mut()))
                {
                    act.scene_ids.clear();
                    for segment in &mut act.segments {
                        segment.scene_ids.clear();
                    }
                }
                if let Some(zone) = &mut container.free_zone {
                    zone.scene_ids.clear();
                }
                let legacy = content_hash(&serde_json::to_string(&container).unwrap());
                assert_eq!(volume_container_hash(volume), legacy);
            }
        }
    }

    #[test]
    fn volume_structure_hash_tracks_structure_not_text() {
        fn compute(volume: &VolumeData) -> String {
            let scene_hashes: HashMap<String, String> = volume
                .scenes
                .iter()
                .map(|scene| (scene.id.clone(), scene_structure_hash(scene)))
                .collect();
            let chapter_hashes: HashMap<String, String> = volume
                .chapters
                .iter()
                .map(|chapter| (chapter.id.clone(), chapter_structure_hash(chapter)))
                .collect();
            volume_structure_hash(volume, &scene_hashes, &chapter_hashes)
        }

        let dir = tempfile::tempdir().unwrap();
        let conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        let volume = books[0].volumes[0].clone();
        let before = compute(&volume);

        let mut text_changed = volume.clone();
        text_changed.volume_outline.push_str("正文");
        text_changed.scenes[0].draft.push_str("雏形正文");
        text_changed.scenes[0].outline_versions[0]
            .text
            .push_str("大纲正文");
        text_changed.scenes[0].outline_versions[0].revision += 5;
        if let Some(chapter) = text_changed.chapters.first_mut() {
            chapter.text.push_str("章正文");
        }
        assert_eq!(compute(&text_changed), before);

        let mut structural = volume.clone();
        structural.scenes[0].title.push_str("（改）");
        assert_ne!(compute(&structural), before);
    }

    #[test]
    fn container_hash_ignores_derived_scene_ids() {
        let dir = tempfile::tempdir().unwrap();
        let conn = imported(dir.path());
        let books = load_books(&conn).unwrap();
        let mut volume = books[0].volumes[0].clone();
        let before = volume_container_hash(&volume);
        volume.acts[0].segments[0]
            .scene_ids
            .push("derived-only".into());
        if let Some(act) = volume
            .sublines
            .first_mut()
            .and_then(|line| line.acts.first_mut())
        {
            act.scene_ids.push("derived-subline".into());
        }
        assert_eq!(volume_container_hash(&volume), before);

        volume.title = "改过的卷名".into();
        assert_ne!(volume_container_hash(&volume), before);
    }
}
