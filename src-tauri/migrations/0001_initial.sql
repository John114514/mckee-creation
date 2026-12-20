-- 麦基创作 initial schema.
-- SQLite is the only source of truth. Documents hold all long-form text;
-- structural tables hold identity, ordering and relationships only.

PRAGMA foreign_keys = ON;

CREATE TABLE library_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  format_version INTEGER NOT NULL,
  app_version TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
INSERT INTO library_meta (id, format_version, app_version, created_at, updated_at)
VALUES (1, 1, '0.2.0', unixepoch(), unixepoch());

CREATE TABLE books (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  genre TEXT NOT NULL DEFAULT '',
  target_words INTEGER NOT NULL DEFAULT 0,
  protagonist_character_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (
    kind IN (
      'book_outline',
      'volume_outline',
      'scene_outline_version',
      'scene_draft',
      'chapter_text'
    )
  ),
  owner_id TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  content_format TEXT NOT NULL DEFAULT 'markdown' CHECK (content_format IN ('markdown', 'plain')),
  word_count INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1,
  content_hash TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX documents_book_idx ON documents (book_id);
CREATE INDEX documents_owner_idx ON documents (kind, owner_id);
CREATE UNIQUE INDEX documents_singleton_idx
  ON documents (kind, owner_id)
  WHERE kind IN ('book_outline', 'volume_outline', 'scene_draft', 'chapter_text');

CREATE TABLE scene_outline_versions (
  document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX scene_outline_versions_scene_idx ON scene_outline_versions (scene_id);

CREATE TABLE document_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  content BLOB NOT NULL,
  content_hash TEXT NOT NULL,
  word_count INTEGER NOT NULL,
  cause TEXT NOT NULL CHECK (cause IN ('autosave', 'manual', 'pre_migrate', 'pre_restore')),
  created_at INTEGER NOT NULL
);
CREATE INDEX document_history_document_idx
  ON document_history (document_id, revision, created_at);

CREATE TABLE volumes (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  order_index INTEGER NOT NULL,
  main_conflict TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE UNIQUE INDEX volumes_order_idx ON volumes (book_id, order_index);

CREATE TABLE lines (
  id TEXT PRIMARY KEY,
  volume_id TEXT NOT NULL REFERENCES volumes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'sub' CHECK (kind IN ('main', 'sub')),
  color TEXT NOT NULL DEFAULT '',
  theme TEXT NOT NULL DEFAULT '',
  parent_id TEXT,
  start_before_main INTEGER NOT NULL DEFAULT 0 CHECK (start_before_main IN (0, 1)),
  recall_scene_id TEXT,
  start_note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX lines_volume_idx ON lines (volume_id);

CREATE TABLE acts (
  id TEXT PRIMARY KEY,
  volume_id TEXT NOT NULL REFERENCES volumes(id) ON DELETE CASCADE,
  line_id TEXT REFERENCES lines(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('qi', 'cheng', 'zhuan', 'he')),
  summary TEXT NOT NULL DEFAULT '',
  entry TEXT NOT NULL DEFAULT '',
  exit TEXT NOT NULL DEFAULT '',
  turning_point TEXT NOT NULL DEFAULT '',
  target_words INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX acts_volume_idx ON acts (volume_id);
CREATE UNIQUE INDEX acts_main_kind_idx ON acts (volume_id, kind) WHERE line_id IS NULL;
CREATE UNIQUE INDEX acts_line_kind_idx ON acts (line_id, kind) WHERE line_id IS NOT NULL;

CREATE TABLE segments (
  id TEXT PRIMARY KEY,
  act_id TEXT NOT NULL REFERENCES acts(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  title TEXT NOT NULL,
  beat TEXT NOT NULL DEFAULT '',
  pace TEXT NOT NULL DEFAULT 'normal' CHECK (pace IN ('slow', 'normal', 'fast')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX segments_order_idx ON segments (act_id, position);

CREATE TABLE free_zones (
  id TEXT PRIMARY KEY,
  volume_id TEXT NOT NULL UNIQUE REFERENCES volumes(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '游离区',
  note TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 999
);

CREATE TABLE characters (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  arc TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX characters_book_idx ON characters (book_id);

CREATE TABLE locations (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX locations_book_idx ON locations (book_id);

CREATE TABLE scenes (
  id TEXT PRIMARY KEY,
  volume_id TEXT NOT NULL REFERENCES volumes(id) ON DELETE CASCADE,
  container_type TEXT NOT NULL CHECK (container_type IN ('segment', 'free')),
  segment_id TEXT REFERENCES segments(id) ON DELETE CASCADE,
  free_zone_id TEXT REFERENCES free_zones(id) ON DELETE CASCADE,
  order_index INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  location_id TEXT REFERENCES locations(id) ON DELETE SET NULL,
  story_time TEXT NOT NULL DEFAULT '',
  active_outline_document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
  draft_based_on_document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
  draft_based_on_revision INTEGER,
  status TEXT NOT NULL DEFAULT 'empty' CHECK (status IN ('empty', 'outlined', 'drafted', 'written')),
  notes TEXT NOT NULL DEFAULT '',
  stale_body INTEGER NOT NULL DEFAULT 0 CHECK (stale_body IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  CHECK (
    (container_type = 'segment' AND segment_id IS NOT NULL AND free_zone_id IS NULL)
    OR
    (container_type = 'free' AND segment_id IS NULL AND free_zone_id IS NOT NULL)
  )
);
CREATE INDEX scenes_volume_idx ON scenes (volume_id);
CREATE INDEX scenes_segment_idx ON scenes (segment_id);
CREATE INDEX scenes_free_zone_idx ON scenes (free_zone_id);
CREATE UNIQUE INDEX scenes_segment_order_idx
  ON scenes (segment_id, order_index) WHERE segment_id IS NOT NULL;
CREATE UNIQUE INDEX scenes_free_order_idx
  ON scenes (free_zone_id, order_index) WHERE free_zone_id IS NOT NULL;

CREATE TABLE scene_characters (
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  PRIMARY KEY (scene_id, character_id)
);
CREATE INDEX scene_characters_character_idx ON scene_characters (character_id);

CREATE TABLE scene_subline_tags (
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  act_id TEXT NOT NULL REFERENCES acts(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (scene_id, act_id)
);
CREATE INDEX scene_subline_tags_act_idx ON scene_subline_tags (act_id);

CREATE TABLE chapters (
  id TEXT PRIMARY KEY,
  volume_id TEXT NOT NULL REFERENCES volumes(id) ON DELETE CASCADE,
  order_index INTEGER NOT NULL,
  title TEXT NOT NULL,
  target_words INTEGER NOT NULL DEFAULT 3000,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'revise', 'final')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE UNIQUE INDEX chapters_order_idx ON chapters (volume_id, order_index);

CREATE TABLE mappings (
  id TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  coverage TEXT NOT NULL DEFAULT 'full' CHECK (coverage IN ('full', 'partial', 'cross')),
  note TEXT NOT NULL DEFAULT '',
  words INTEGER,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX mappings_chapter_scene_idx ON mappings (chapter_id, scene_id);
CREATE INDEX mappings_scene_idx ON mappings (scene_id);

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  time TEXT NOT NULL DEFAULT '',
  location_id TEXT REFERENCES locations(id) ON DELETE SET NULL,
  scene_id TEXT REFERENCES scenes(id) ON DELETE SET NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX events_book_idx ON events (book_id);
CREATE INDEX events_scene_idx ON events (scene_id);

CREATE TABLE event_characters (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  PRIMARY KEY (event_id, character_id)
);

CREATE TABLE organizations (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'other',
  description TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX organizations_book_idx ON organizations (book_id);

CREATE TABLE memberships (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT '',
  from_volume_id TEXT NOT NULL REFERENCES volumes(id) ON DELETE CASCADE,
  to_volume_id TEXT REFERENCES volumes(id) ON DELETE SET NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX memberships_character_idx ON memberships (character_id);
CREATE INDEX memberships_org_idx ON memberships (organization_id);
CREATE INDEX memberships_volume_idx ON memberships (from_volume_id, to_volume_id);

CREATE TABLE character_relations (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  from_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  to_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'other',
  direction TEXT NOT NULL DEFAULT 'one-way' CHECK (direction IN ('one-way', 'two-way')),
  from_volume_id TEXT NOT NULL REFERENCES volumes(id) ON DELETE CASCADE,
  to_volume_id TEXT REFERENCES volumes(id) ON DELETE SET NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX character_relations_from_idx ON character_relations (from_character_id);
CREATE INDEX character_relations_volume_idx ON character_relations (from_volume_id, to_volume_id);

CREATE TABLE connections (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  from_type TEXT NOT NULL CHECK (from_type IN ('act', 'segment', 'scene')),
  from_id TEXT NOT NULL,
  to_type TEXT NOT NULL CHECK (to_type IN ('act', 'segment', 'scene')),
  to_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'other',
  note TEXT NOT NULL DEFAULT '',
  fulfilled INTEGER NOT NULL DEFAULT 0 CHECK (fulfilled IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX connections_book_idx ON connections (book_id);
CREATE INDEX connections_from_idx ON connections (from_type, from_id);
CREATE INDEX connections_to_idx ON connections (to_type, to_id);