use crate::db::AppError;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// SQLite 规范化数据反序列化为前端 `BookData` 的读模型。
///
/// 唯一的派生规则与前端 `selectors.ts` 保持一致：
/// - 主幕的场景由场段下场景的 `order_index` 推回 `segment.sceneIds`
/// - 支线幕的场景来自 `scene_subline_tags`
/// - 游离区场景由 `container_type = 'free'` 的场次推回
///
/// 文本一律来自 `documents`，结构表不保存正文。

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookData {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub genre: String,
    pub target_words: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub protagonist_id: Option<String>,
    pub book_outline: String,
    pub volumes: Vec<VolumeData>,
    pub characters: Vec<CharacterData>,
    pub locations: Vec<LocationData>,
    pub events: Vec<EventData>,
    pub connections: Vec<ConnectionData>,
    pub organizations: Vec<OrganizationData>,
    pub memberships: Vec<MembershipData>,
    pub character_relations: Vec<RelationData>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeData {
    pub id: String,
    pub book_id: String,
    pub title: String,
    pub order: i64,
    pub main_conflict: String,
    pub volume_outline: String,
    pub acts: Vec<ActData>,
    pub sublines: Vec<LineData>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub free_zone: Option<FreeZoneData>,
    pub scenes: Vec<SceneData>,
    pub chapters: Vec<ChapterData>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActData {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_id: Option<String>,
    pub id: String,
    pub kind: String,
    pub summary: String,
    pub entry: String,
    pub exit: String,
    pub turning_point: String,
    pub target_words: i64,
    pub segments: Vec<SegmentData>,
    pub scene_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SegmentData {
    pub id: String,
    pub act_id: String,
    pub index: i64,
    pub title: String,
    pub beat: String,
    pub pace: String,
    pub scene_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LineData {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub color: String,
    pub theme: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_before_main: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recall_scene_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_note: Option<String>,
    pub acts: Vec<ActData>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FreeZoneData {
    pub id: String,
    pub title: String,
    pub note: String,
    pub position: i64,
    pub scene_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneData {
    pub id: String,
    pub volume_id: String,
    pub container: SceneContainer,
    pub order: i64,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location_id: Option<String>,
    pub story_time: String,
    pub character_ids: Vec<String>,
    pub outline_versions: Vec<OutlineVersionData>,
    pub active_outline_version_id: String,
    pub draft: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub draft_based_on_outline_version_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub draft_based_on_revision: Option<i64>,
    pub status: String,
    pub sub_act_ids: Vec<String>,
    pub notes: String,
    pub stale_body: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum SceneContainer {
    #[serde(rename = "segment")]
    Segment {
        #[serde(rename = "segmentId")]
        segment_id: String,
    },
    #[serde(rename = "free")]
    Free {
        #[serde(rename = "freeZoneId")]
        free_zone_id: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutlineVersionData {
    pub id: String,
    pub name: String,
    pub text: String,
    pub revision: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterData {
    pub id: String,
    pub volume_id: String,
    pub index: i64,
    pub title: String,
    pub text: String,
    pub target_words: i64,
    pub status: String,
    pub mappings: Vec<MappingData>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MappingData {
    pub id: String,
    pub scene_id: String,
    pub coverage: String,
    pub note: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub words: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterData {
    pub id: String,
    pub name: String,
    pub role: String,
    pub description: String,
    pub arc: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocationData {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventData {
    pub id: String,
    pub title: String,
    pub time: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location_id: Option<String>,
    pub character_ids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scene_id: Option<String>,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizationData {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MembershipData {
    pub id: String,
    pub character_id: String,
    pub organization_id: String,
    pub role: String,
    pub from_volume_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to_volume_id: Option<String>,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelationData {
    pub id: String,
    pub from_character_id: String,
    pub to_character_id: String,
    pub kind: String,
    pub direction: String,
    pub from_volume_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to_volume_id: Option<String>,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionData {
    pub id: String,
    pub from_type: String,
    pub from_id: String,
    pub to_type: String,
    pub to_id: String,
    pub kind: String,
    pub note: String,
    pub fulfilled: bool,
}

struct BookRow {
    id: String,
    title: String,
    subtitle: String,
    genre: String,
    target_words: i64,
    protagonist_id: Option<String>,
}

struct VolumeRow {
    id: String,
    title: String,
    order_index: i64,
    main_conflict: String,
}

struct SceneRow {
    id: String,
    container_type: String,
    segment_id: Option<String>,
    free_zone_id: Option<String>,
    order_index: i64,
    title: String,
    location_id: Option<String>,
    story_time: String,
    active_outline_document_id: Option<String>,
    draft_based_on_document_id: Option<String>,
    draft_based_on_revision: Option<i64>,
    status: String,
    notes: String,
    stale_body: bool,
}

pub fn load_books(conn: &Connection) -> Result<Vec<BookData>, AppError> {
    let mut statement = conn.prepare(
        "SELECT id, title, subtitle, genre, target_words, protagonist_character_id
         FROM books
         WHERE deleted_at IS NULL
         ORDER BY rowid",
    )?;
    let rows = statement
        .query_map([], |row| {
            Ok(BookRow {
                id: row.get(0)?,
                title: row.get(1)?,
                subtitle: row.get(2)?,
                genre: row.get(3)?,
                target_words: row.get(4)?,
                protagonist_id: row.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(statement);

    let mut books = Vec::with_capacity(rows.len());
    for row in rows {
        books.push(load_book(conn, row)?);
    }
    Ok(books)
}

fn load_book(conn: &Connection, row: BookRow) -> Result<BookData, AppError> {
    let book_outline = document_content(conn, "book_outline", &row.id)?.unwrap_or_default();

    let mut statement = conn.prepare(
        "SELECT id, name, role, description, arc
         FROM characters
         WHERE book_id = ?1
         ORDER BY rowid",
    )?;
    let characters = statement
        .query_map([&row.id], |row| {
            Ok(CharacterData {
                id: row.get(0)?,
                name: row.get(1)?,
                role: row.get(2)?,
                description: row.get(3)?,
                arc: row.get(4)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(statement);

    let mut statement = conn.prepare(
        "SELECT id, name, type, description
         FROM locations
         WHERE book_id = ?1
         ORDER BY rowid",
    )?;
    let locations = statement
        .query_map([&row.id], |row| {
            Ok(LocationData {
                id: row.get(0)?,
                name: row.get(1)?,
                kind: row.get(2)?,
                description: row.get(3)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(statement);

    let mut statement = conn.prepare(
        "SELECT id, title, time, location_id, scene_id, note
         FROM events
         WHERE book_id = ?1
         ORDER BY rowid",
    )?;
    let event_rows = statement
        .query_map([&row.id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, String>(5)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(statement);
    let mut events = Vec::with_capacity(event_rows.len());
    for (id, title, time, location_id, scene_id, note) in event_rows {
        events.push(EventData {
            character_ids: event_character_ids(conn, &id)?,
            id,
            title,
            time,
            location_id,
            scene_id,
            note,
        });
    }

    let mut statement = conn.prepare(
        "SELECT id, name, type, description
         FROM organizations
         WHERE book_id = ?1
         ORDER BY rowid",
    )?;
    let organizations = statement
        .query_map([&row.id], |row| {
            Ok(OrganizationData {
                id: row.get(0)?,
                name: row.get(1)?,
                kind: row.get(2)?,
                description: row.get(3)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(statement);

    let mut statement = conn.prepare(
        "SELECT id, character_id, organization_id, role, from_volume_id,
                to_volume_id, note
         FROM memberships
         WHERE book_id = ?1
         ORDER BY rowid",
    )?;
    let memberships = statement
        .query_map([&row.id], |row| {
            Ok(MembershipData {
                id: row.get(0)?,
                character_id: row.get(1)?,
                organization_id: row.get(2)?,
                role: row.get(3)?,
                from_volume_id: row.get(4)?,
                to_volume_id: row.get(5)?,
                note: row.get(6)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(statement);

    let mut statement = conn.prepare(
        "SELECT id, from_character_id, to_character_id, kind, direction,
                from_volume_id, to_volume_id, note
         FROM character_relations
         WHERE book_id = ?1
         ORDER BY rowid",
    )?;
    let character_relations = statement
        .query_map([&row.id], |row| {
            Ok(RelationData {
                id: row.get(0)?,
                from_character_id: row.get(1)?,
                to_character_id: row.get(2)?,
                kind: row.get(3)?,
                direction: row.get(4)?,
                from_volume_id: row.get(5)?,
                to_volume_id: row.get(6)?,
                note: row.get(7)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(statement);

    let mut statement = conn.prepare(
        "SELECT id, from_type, from_id, to_type, to_id, kind, note, fulfilled
         FROM connections
         WHERE book_id = ?1
         ORDER BY rowid",
    )?;
    let connections = statement
        .query_map([&row.id], |row| {
            Ok(ConnectionData {
                id: row.get(0)?,
                from_type: row.get(1)?,
                from_id: row.get(2)?,
                to_type: row.get(3)?,
                to_id: row.get(4)?,
                kind: row.get(5)?,
                note: row.get(6)?,
                fulfilled: row.get::<_, i64>(7)? != 0,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(statement);

    let mut statement = conn.prepare(
        "SELECT id, title, order_index, main_conflict
         FROM volumes
         WHERE book_id = ?1 AND deleted_at IS NULL
         ORDER BY order_index, rowid",
    )?;
    let volume_rows = statement
        .query_map([&row.id], |row| {
            Ok(VolumeRow {
                id: row.get(0)?,
                title: row.get(1)?,
                order_index: row.get(2)?,
                main_conflict: row.get(3)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(statement);

    let mut volumes = Vec::with_capacity(volume_rows.len());
    for volume_row in volume_rows {
        volumes.push(load_volume(conn, &row.id, volume_row)?);
    }

    Ok(BookData {
        id: row.id,
        title: row.title,
        subtitle: row.subtitle,
        genre: row.genre,
        target_words: row.target_words,
        protagonist_id: row.protagonist_id,
        book_outline,
        volumes,
        characters,
        locations,
        events,
        connections,
        organizations,
        memberships,
        character_relations,
    })
}

fn load_volume(conn: &Connection, book_id: &str, row: VolumeRow) -> Result<VolumeData, AppError> {
    let volume_outline = document_content(conn, "volume_outline", &row.id)?.unwrap_or_default();
    let scenes = scene_rows(conn, &row.id)?;

    let mut segment_scene_ids: HashMap<String, Vec<(i64, String)>> = HashMap::new();
    let mut free_scene_ids: Vec<(i64, String)> = Vec::new();
    for scene in &scenes {
        match (&scene.container_type[..], scene.segment_id.as_ref()) {
            ("segment", Some(segment_id)) => segment_scene_ids
                .entry(segment_id.clone())
                .or_default()
                .push((scene.order_index, scene.id.clone())),
            ("free", _) => free_scene_ids.push((scene.order_index, scene.id.clone())),
            _ => {}
        }
    }
    for ids in segment_scene_ids.values_mut() {
        ids.sort_by_key(|(order, _)| *order);
    }
    free_scene_ids.sort_by_key(|(order, _)| *order);
    let segment_scene_ids = segment_scene_ids
        .into_iter()
        .map(|(segment_id, scenes)| (segment_id, scenes.into_iter().map(|(_, id)| id).collect()))
        .collect::<HashMap<_, Vec<String>>>();
    let free_scene_ids = free_scene_ids
        .into_iter()
        .map(|(_, id)| id)
        .collect::<Vec<String>>();

    let acts = load_main_acts(conn, &row.id, &segment_scene_ids)?;
    let sublines = load_sublines(conn, &row.id)?;
    let free_zone = load_free_zone(conn, &row.id, &free_scene_ids)?;

    let mut scene_data = Vec::with_capacity(scenes.len());
    for scene in &scenes {
        scene_data.push(load_scene(conn, &row.id, scene)?);
    }
    // 场景顺序按结构（幕→场段→场景，再游离区）而不是 rowid，
    // 增量同步只重建变化行时也不会打乱前端场景数组顺序。
    let mut structure_order: HashMap<String, usize> = HashMap::new();
    let mut ordered_ids = Vec::new();
    for act in &acts {
        for segment in &act.segments {
            ordered_ids.extend(segment.scene_ids.iter().cloned());
        }
    }
    if let Some(zone) = &free_zone {
        ordered_ids.extend(zone.scene_ids.iter().cloned());
    }
    for (index, scene_id) in ordered_ids.into_iter().enumerate() {
        structure_order.entry(scene_id).or_insert(index);
    }
    scene_data.sort_by_key(|scene| {
        structure_order
            .get(&scene.id)
            .copied()
            .unwrap_or(usize::MAX)
    });

    let chapters = load_chapters(conn, &row.id)?;

    Ok(VolumeData {
        id: row.id,
        book_id: book_id.to_string(),
        title: row.title,
        order: row.order_index,
        main_conflict: row.main_conflict,
        volume_outline,
        acts,
        sublines,
        free_zone,
        scenes: scene_data,
        chapters,
    })
}

fn scene_rows(conn: &Connection, volume_id: &str) -> Result<Vec<SceneRow>, AppError> {
    let mut statement = conn.prepare(
        "SELECT id, volume_id, container_type, segment_id, free_zone_id,
                order_index, title, location_id, story_time,
                active_outline_document_id, draft_based_on_document_id,
                draft_based_on_revision, status, notes, stale_body
         FROM scenes
         WHERE volume_id = ?1 AND deleted_at IS NULL
         ORDER BY rowid",
    )?;
    let rows = statement
        .query_map([volume_id], |row| {
            Ok(SceneRow {
                id: row.get(0)?,
                container_type: row.get(2)?,
                segment_id: row.get(3)?,
                free_zone_id: row.get(4)?,
                order_index: row.get(5)?,
                title: row.get(6)?,
                location_id: row.get(7)?,
                story_time: row.get(8)?,
                active_outline_document_id: row.get(9)?,
                draft_based_on_document_id: row.get(10)?,
                draft_based_on_revision: row.get(11)?,
                status: row.get(12)?,
                notes: row.get(13)?,
                stale_body: row.get::<_, i64>(14)? != 0,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn load_main_acts(
    conn: &Connection,
    volume_id: &str,
    segment_scene_ids: &HashMap<String, Vec<String>>,
) -> Result<Vec<ActData>, AppError> {
    let mut statement = conn.prepare(
        "SELECT id, kind, summary, entry, exit, turning_point, target_words
         FROM acts
         WHERE volume_id = ?1 AND line_id IS NULL
         ORDER BY CASE kind
                    WHEN 'qi' THEN 0 WHEN 'cheng' THEN 1
                    WHEN 'zhuan' THEN 2 WHEN 'he' THEN 3 ELSE 4
                  END, rowid",
    )?;
    let rows = statement
        .query_map([volume_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, i64>(6)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(statement);

    let mut acts = Vec::with_capacity(rows.len());
    for (id, kind, summary, entry, exit, turning_point, target_words) in rows {
        let mut statement = conn.prepare(
            "SELECT id, position, title, beat, pace
             FROM segments
             WHERE act_id = ?1
             ORDER BY position, rowid",
        )?;
        let segment_rows = statement
            .query_map([&id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        drop(statement);

        let segments = segment_rows
            .into_iter()
            .map(|(segment_id, position, title, beat, pace)| SegmentData {
                scene_ids: segment_scene_ids
                    .get(&segment_id)
                    .cloned()
                    .unwrap_or_default(),
                id: segment_id,
                act_id: id.clone(),
                index: position,
                title,
                beat,
                pace,
            })
            .collect();

        acts.push(ActData {
            line_id: None,
            id,
            kind,
            summary,
            entry,
            exit,
            turning_point,
            target_words,
            segments,
            scene_ids: Vec::new(),
        });
    }
    Ok(acts)
}

fn load_sublines(conn: &Connection, volume_id: &str) -> Result<Vec<LineData>, AppError> {
    let mut statement = conn.prepare(
        "SELECT id, name, kind, color, theme, parent_id, start_before_main,
                recall_scene_id, start_note
         FROM lines
         WHERE volume_id = ?1
         ORDER BY rowid",
    )?;
    let rows = statement
        .query_map([volume_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, i64>(6)? != 0,
                row.get::<_, Option<String>>(7)?,
                row.get::<_, String>(8)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(statement);

    let mut lines = Vec::with_capacity(rows.len());
    for (id, name, kind, color, theme, parent_id, start_before_main, recall_scene_id, start_note) in
        rows
    {
        let mut statement = conn.prepare(
            "SELECT id, kind, summary, entry, exit, turning_point, target_words
             FROM acts
             WHERE line_id = ?1
             ORDER BY CASE kind
                        WHEN 'qi' THEN 0 WHEN 'cheng' THEN 1
                        WHEN 'zhuan' THEN 2 WHEN 'he' THEN 3 ELSE 4
                      END, rowid",
        )?;
        let act_rows = statement
            .query_map([&id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, i64>(6)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        drop(statement);

        let mut acts = Vec::with_capacity(act_rows.len());
        for (act_id, act_kind, summary, entry, exit, turning_point, target_words) in act_rows {
            let mut statement = conn.prepare(
                "SELECT t.scene_id
                 FROM scene_subline_tags t
                 JOIN scenes s ON s.id = t.scene_id
                 WHERE t.act_id = ?1 AND s.deleted_at IS NULL
                 ORDER BY t.position, s.rowid",
            )?;
            let scene_ids = statement
                .query_map([&act_id], |row| row.get::<_, String>(0))?
                .collect::<Result<Vec<_>, _>>()?;
            drop(statement);

            acts.push(ActData {
                line_id: Some(id.clone()),
                id: act_id,
                kind: act_kind,
                summary,
                entry,
                exit,
                turning_point,
                target_words,
                segments: Vec::new(),
                scene_ids,
            });
        }

        lines.push(LineData {
            id,
            name,
            kind,
            color,
            theme,
            parent_id,
            start_before_main: Some(start_before_main),
            recall_scene_id,
            start_note: Some(start_note),
            acts,
        });
    }
    Ok(lines)
}

fn load_free_zone(
    conn: &Connection,
    volume_id: &str,
    scene_ids: &[String],
) -> Result<Option<FreeZoneData>, AppError> {
    conn.query_row(
        "SELECT id, title, note, position
         FROM free_zones
         WHERE volume_id = ?1",
        [volume_id],
        |row| {
            Ok(FreeZoneData {
                id: row.get(0)?,
                title: row.get(1)?,
                note: row.get(2)?,
                position: row.get(3)?,
                scene_ids: scene_ids.to_vec(),
            })
        },
    )
    .optional()
    .map_err(AppError::from)
}

fn load_scene(conn: &Connection, volume_id: &str, row: &SceneRow) -> Result<SceneData, AppError> {
    let mut statement = conn.prepare(
        "SELECT d.id, v.name, d.content, d.revision, v.created_at, v.updated_at
         FROM scene_outline_versions v
         JOIN documents d ON d.id = v.document_id
         WHERE v.scene_id = ?1
         ORDER BY v.rowid",
    )?;
    let outline_versions = statement
        .query_map([&row.id], |row| {
            Ok(OutlineVersionData {
                id: row.get(0)?,
                name: row.get(1)?,
                text: row.get(2)?,
                revision: row.get(3)?,
                created_at: row.get(4)?,
                updated_at: row.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(statement);

    let active_outline_version_id = row
        .active_outline_document_id
        .as_ref()
        .filter(|id| outline_versions.iter().any(|version| &version.id == *id))
        .cloned()
        .or_else(|| outline_versions.first().map(|version| version.id.clone()))
        .unwrap_or_default();

    let draft = document_content(conn, "scene_draft", &row.id)?.unwrap_or_default();

    let mut statement = conn.prepare(
        "SELECT character_id
         FROM scene_characters
         WHERE scene_id = ?1
         ORDER BY rowid",
    )?;
    let character_ids = statement
        .query_map([&row.id], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    drop(statement);

    let mut statement = conn.prepare(
        "SELECT act_id
         FROM scene_subline_tags
         WHERE scene_id = ?1
         ORDER BY position, rowid",
    )?;
    let sub_act_ids = statement
        .query_map([&row.id], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    drop(statement);

    let container = match (&row.container_type[..], &row.segment_id, &row.free_zone_id) {
        ("segment", Some(segment_id), _) => SceneContainer::Segment {
            segment_id: segment_id.clone(),
        },
        ("free", _, Some(free_zone_id)) => SceneContainer::Free {
            free_zone_id: free_zone_id.clone(),
        },
        _ => {
            return Err(AppError::Other(format!("场景 {} 的容器数据不完整", row.id)));
        }
    };

    Ok(SceneData {
        id: row.id.clone(),
        volume_id: volume_id.to_string(),
        container,
        order: row.order_index,
        title: row.title.clone(),
        location_id: row.location_id.clone(),
        story_time: row.story_time.clone(),
        character_ids,
        outline_versions,
        active_outline_version_id,
        draft,
        draft_based_on_outline_version_id: row.draft_based_on_document_id.clone(),
        draft_based_on_revision: row.draft_based_on_revision,
        status: row.status.clone(),
        sub_act_ids,
        notes: row.notes.clone(),
        stale_body: row.stale_body,
    })
}

fn load_chapters(conn: &Connection, volume_id: &str) -> Result<Vec<ChapterData>, AppError> {
    let mut statement = conn.prepare(
        "SELECT id, order_index, title, target_words, status
         FROM chapters
         WHERE volume_id = ?1 AND deleted_at IS NULL
         ORDER BY order_index, rowid",
    )?;
    let rows = statement
        .query_map([volume_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, String>(4)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(statement);

    let mut chapters = Vec::with_capacity(rows.len());
    for (id, index, title, target_words, status) in rows {
        let text = document_content(conn, "chapter_text", &id)?.unwrap_or_default();

        let mut statement = conn.prepare(
            "SELECT id, scene_id, coverage, note, words
             FROM mappings
             WHERE chapter_id = ?1
             ORDER BY position, rowid",
        )?;
        let mappings = statement
            .query_map([&id], |row| {
                Ok(MappingData {
                    id: row.get(0)?,
                    scene_id: row.get(1)?,
                    coverage: row.get(2)?,
                    note: row.get(3)?,
                    words: row.get(4)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        drop(statement);

        chapters.push(ChapterData {
            id,
            volume_id: volume_id.to_string(),
            index,
            title,
            text,
            target_words,
            status,
            mappings,
        });
    }
    Ok(chapters)
}

fn event_character_ids(conn: &Connection, event_id: &str) -> Result<Vec<String>, AppError> {
    let mut statement = conn.prepare(
        "SELECT character_id
         FROM event_characters
         WHERE event_id = ?1
         ORDER BY rowid",
    )?;
    let ids = statement
        .query_map([event_id], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(ids)
}

fn document_content(
    conn: &Connection,
    kind: &str,
    owner_id: &str,
) -> Result<Option<String>, AppError> {
    conn.query_row(
        "SELECT content
         FROM documents
         WHERE kind = ?1 AND owner_id = ?2
         ORDER BY rowid
         LIMIT 1",
        rusqlite::params![kind, owner_id],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .map_err(AppError::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::open_library;
    use crate::import::import_workspace;
    use std::path::Path;

    const FIXTURE: &str = include_str!("../tests/fixtures/workspace.json");

    fn import_fixture(dir: &Path, name: &str) -> rusqlite::Connection {
        let json_path = dir.join("workspace.json");
        std::fs::write(&json_path, FIXTURE).unwrap();
        let library_path = dir.join(format!("{name}.plotloom"));
        let mut library = open_library(&library_path).unwrap();
        import_workspace(&mut library.conn, &json_path).unwrap();
        library.conn
    }

    #[test]
    fn reads_the_seed_workspace_into_book_data() {
        let dir = tempfile::tempdir().unwrap();
        let conn = import_fixture(dir.path(), "read");
        let books = load_books(&conn).unwrap();

        assert_eq!(books.len(), 2);
        assert_eq!(books[0].title, "雾港纪事");
        assert_eq!(books[0].volumes.len(), 3);
        assert_eq!(
            books.iter().map(|book| book.volumes.len()).sum::<usize>(),
            4
        );
        assert_eq!(
            books
                .iter()
                .flat_map(|book| book.volumes.iter())
                .flat_map(|volume| volume.scenes.iter())
                .count(),
            70
        );
        assert_eq!(
            books
                .iter()
                .flat_map(|book| book.volumes.iter())
                .flat_map(|volume| volume.chapters.iter())
                .count(),
            6
        );

        let volume = &books[0].volumes[0];
        assert_eq!(volume.acts.len(), 4);
        assert!(!volume.volume_outline.is_empty());

        let second_volume = &books[0].volumes[1];
        assert!(second_volume.free_zone.is_some());
        let free_zone = second_volume.free_zone.as_ref().unwrap();
        assert!(!free_zone.scene_ids.is_empty());

        let scene = volume
            .scenes
            .iter()
            .find(|scene| scene.id == "v1-qi-s1")
            .expect("seed scene");
        assert_eq!(scene.title, "雾中来客");
        assert_eq!(scene.active_outline_version_id, "v1-qi-s1-ov1");
        assert_eq!(scene.outline_versions.len(), 1);
        assert!(!scene.draft.is_empty());
        assert_eq!(
            scene.draft_based_on_outline_version_id.as_deref(),
            Some("v1-qi-s1-ov1")
        );

        let segment = &volume.acts[0].segments[0];
        assert!(segment.scene_ids.contains(&scene.id));

        let chapter = &volume.chapters[0];
        assert!(!chapter.text.is_empty());
        assert!(!chapter.mappings.is_empty());
        assert!(
            volume
                .scenes
                .iter()
                .any(|scene| !scene.sub_act_ids.is_empty())
        );

        assert!(books[0].characters.len() >= 5);
        assert!(books[0].locations.len() >= 5);
        assert!(books[0].organizations.len() >= 5);
        assert!(!books[0].memberships.is_empty());
        assert!(!books[0].character_relations.is_empty());
        assert!(!books[0].connections.is_empty());
    }

    #[test]
    fn read_model_roundtrips_through_json() {
        let dir = tempfile::tempdir().unwrap();
        let conn = import_fixture(dir.path(), "roundtrip-one");
        let first = load_books(&conn).unwrap();

        let json_path = dir.path().join("read-model.json");
        std::fs::write(&json_path, serde_json::to_string(&first).unwrap()).unwrap();
        let second_path = dir.path().join("roundtrip-two.plotloom");
        let mut second_library = open_library(&second_path).unwrap();
        import_workspace(&mut second_library.conn, &json_path).unwrap();
        let second = load_books(&second_library.conn).unwrap();

        assert_eq!(
            serde_json::to_value(&first).unwrap(),
            serde_json::to_value(&second).unwrap()
        );
    }

    #[test]
    fn empty_library_reads_as_no_books() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("empty.plotloom");
        let library = open_library(&path).unwrap();
        assert!(load_books(&library.conn).unwrap().is_empty());
    }

    /// 构造大库工作区：第一卷替换为按场段分组的 1000 个场景，
    /// 每个场景约 1k 字大纲，用于读模型与桌面打开路径基准。
    fn build_large_books(
        dir: &Path,
        name: &str,
        scene_count: usize,
        scenes_per_segment: usize,
    ) -> Vec<BookData> {
        assert!(scene_count.is_multiple_of(scenes_per_segment));
        let source = import_fixture(dir, name);
        let mut books = load_books(&source).unwrap();
        drop(source);

        let book = &mut books[0];
        let volume = &mut book.volumes[0];
        let template_scene = volume.scenes[0].clone();
        let template_act = volume.acts[0].clone();
        let outline_text = "场景大纲内容".repeat(170);
        let segment_count = scene_count / scenes_per_segment;

        let mut scenes = Vec::with_capacity(scene_count);
        let mut segments = Vec::new();
        for segment_index in 0..segment_count {
            let segment_id = format!("large-seg-{segment_index}");
            let mut scene_ids = Vec::new();
            for offset in 0..scenes_per_segment {
                let index = segment_index * scenes_per_segment + offset;
                let scene_id = format!("large-scene-{index}");
                let version_id = format!("large-ov-{index}");
                let mut scene = template_scene.clone();
                scene.id = scene_id.clone();
                scene.title = format!("压力场景 {index}");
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
        books
    }

    /// SQLite 读模型的大库基线：1000 场景 / 40 场段 / 约 100 万字大纲。
    /// 目标是把纯读模型 + 反序列化控制在 300 ms 以内（前端 IPC 与渲染另计）。
    #[test]
    fn large_library_read_stays_within_budget() {
        let dir = tempfile::tempdir().unwrap();
        let books = build_large_books(dir.path(), "large-source", 1000, 25);

        let json_path = dir.path().join("large.json");
        std::fs::write(&json_path, serde_json::to_string(&books).unwrap()).unwrap();
        let library_path = dir.path().join("large.plotloom");
        let mut library = open_library(&library_path).unwrap();
        import_workspace(&mut library.conn, &json_path).unwrap();

        let started = std::time::Instant::now();
        let loaded = load_books(&library.conn).unwrap();
        let elapsed = started.elapsed();
        println!("load_books(1000 scenes): {elapsed:?}");

        let loaded_volume = &loaded[0].volumes[0];
        assert_eq!(loaded_volume.scenes.len(), 1000);
        assert_eq!(loaded_volume.acts[0].segments.len(), 40);
        assert_eq!(loaded_volume.scenes[999].title, "压力场景 999");
        assert_eq!(
            loaded_volume.scenes[999].outline_versions[0].text,
            "场景大纲内容".repeat(170)
        );
        assert!(
            elapsed < std::time::Duration::from_millis(300),
            "读模型耗时 {elapsed:?} 超过 300ms"
        );
    }

    /// 生成桌面打开路径基准用的 1000 场段 / 1000 场景 `.plotloom`。
    ///
    /// ```text
    /// MCKEE_BENCH_LIBRARY=D:\McKeeCreation\.bench\large.plotloom \
    ///   cargo test generate_large_benchmark_library -- --ignored --nocapture
    /// ```
    #[test]
    #[ignore = "生成桌面大库基准文件，需设置 MCKEE_BENCH_LIBRARY"]
    fn generate_large_benchmark_library() {
        let target = std::env::var("MCKEE_BENCH_LIBRARY")
            .expect("请先设置 MCKEE_BENCH_LIBRARY 指向目标 .plotloom 路径");
        let target = Path::new(&target);
        if target.exists() {
            std::fs::remove_file(target).unwrap();
        }
        let dir = tempfile::tempdir().unwrap();
        // 每场段一个场景，让结构树在展开单幕时达到 1000+ 行。
        // 可用 MCKEE_BENCH_SCENES 缩小规模，供桌面端功能冒烟使用。
        let scene_count = std::env::var("MCKEE_BENCH_SCENES")
            .ok()
            .and_then(|value| value.parse::<usize>().ok())
            .unwrap_or(1000);
        assert!(scene_count > 0);
        let books = build_large_books(dir.path(), "bench-source", scene_count, 1);
        let json_path = dir.path().join("bench.json");
        std::fs::write(&json_path, serde_json::to_string(&books).unwrap()).unwrap();

        let mut library = open_library(target).unwrap();
        import_workspace(&mut library.conn, &json_path).unwrap();
        drop(library);
        let bytes = std::fs::metadata(target).unwrap().len();
        println!(
            "generated {} ({:.2} MiB)",
            target.display(),
            bytes as f64 / 1048576.0
        );
    }
}
