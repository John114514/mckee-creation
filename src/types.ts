export type ActKind = 'qi' | 'cheng' | 'zhuan' | 'he'
export type LineKind = 'main' | 'sub'
export type SceneStatus = 'empty' | 'outlined' | 'drafted' | 'written'
export type Coverage = 'full' | 'partial' | 'cross'
export type ConnectionKind =
  | 'causal'
  | 'character'
  | 'theme'
  | 'reveal'
  | 'time'
  | 'foreshadow'
export type EndpointType = 'act' | 'segment' | 'scene'

export type DocumentKind =
  | 'book_outline'
  | 'volume_outline'
  | 'scene_outline_version'
  | 'scene_draft'
  | 'chapter_text'

export interface Segment {
  id: string
  actId: string
  index: number
  title: string
  beat: string
  pace: 'slow' | 'normal' | 'fast'
  sceneIds: string[]
}

export interface Act {
  id: string
  /** 支线幕才有；卷内主线幕不填 */
  lineId?: string
  kind: ActKind
  summary: string
  entry: string
  exit: string
  turningPoint: string
  targetWords: number
  /** 主线幕：场段；支线幕：场景引用 */
  segments: Segment[]
  sceneIds: string[]
}

export interface LineData {
  id: string
  name: string
  kind: LineKind
  color: string
  theme: string
  parentId?: string
  /** 支线起点早于本卷主线第一场；线程左端与主线左端对齐 */
  startBeforeMain?: boolean
  /** 主线中引出该支线前史的场景 */
  recallSceneId?: string
  /** 前史说明 */
  startNote?: string
  acts: Act[]
}

export interface FreeZone {
  id: string
  title: string
  note: string
  position: number
  sceneIds: string[]
}

export interface SceneOutlineVersion {
  id: string
  /** V1 / V2 / 自定义 */
  name: string
  text: string
  /** 文本每次修改 +1；重命名不变 */
  revision: number
  createdAt: number
  updatedAt: number
}

export interface Scene {
  id: string
  volumeId: string
  container:
    | { type: 'segment'; segmentId: string }
    | { type: 'free'; freeZoneId: string }
  order: number
  title: string
  locationId?: string
  storyTime: string
  characterIds: string[]
  outlineVersions: SceneOutlineVersion[]
  activeOutlineVersionId: string
  draft: string
  draftBasedOnOutlineVersionId?: string
  draftBasedOnRevision?: number
  status: SceneStatus
  /** 场景涉及的支线幕标签；不再有「属于主线」字段 */
  subActIds: string[]
  notes: string
  staleBody: boolean
}

export interface Mapping {
  id: string
  sceneId: string
  coverage: Coverage
  note: string
  words?: number
}

export interface Chapter {
  id: string
  volumeId: string
  index: number
  title: string
  text: string
  targetWords: number
  status: 'draft' | 'revise' | 'final'
  mappings: Mapping[]
}

export interface Character {
  id: string
  name: string
  role: string
  description: string
  arc: string
}

export interface LocationData {
  id: string
  name: string
  type: string
  description: string
}

export type OrganizationType =
  | 'country'
  | 'government'
  | 'institution'
  | 'company'
  | 'association'
  | 'other'

export interface Organization {
  id: string
  name: string
  type: OrganizationType
  description: string
}

export interface Membership {
  id: string
  characterId: string
  organizationId: string
  role: string
  fromVolumeId: string
  toVolumeId?: string
  note: string
}

export type RelationKind =
  | 'family'
  | 'friend'
  | 'colleague'
  | 'superior'
  | 'rival'
  | 'lover'
  | 'mentor'
  | 'partner'
  | 'other'

export type RelationDirection = 'one-way' | 'two-way'

export interface CharacterRelation {
  id: string
  fromCharacterId: string
  toCharacterId: string
  kind: RelationKind
  direction: RelationDirection
  fromVolumeId: string
  toVolumeId?: string
  note: string
}

export interface StoryEvent {
  id: string
  title: string
  time: string
  locationId?: string
  characterIds: string[]
  sceneId?: string
  note: string
}

export interface Connection {
  id: string
  fromType: EndpointType
  fromId: string
  toType: EndpointType
  toId: string
  kind: ConnectionKind
  note: string
  fulfilled: boolean
}

export interface VolumeData {
  id: string
  bookId: string
  title: string
  order: number
  /** 本卷主角面对的主要矛盾 */
  mainConflict: string
  /** 卷总大纲：与卷内各幕平级的文本 */
  volumeOutline: string
  /** 本卷剧情四幕，直接属于卷 */
  acts: Act[]
  /** 次要矛盾：只用于场景标签，不进入结构树 */
  sublines: LineData[]
  freeZone?: FreeZone
  scenes: Scene[]
  chapters: Chapter[]
}

export interface BookData {
  id: string
  title: string
  subtitle: string
  genre: string
  targetWords: number
  /** 唯一主角；视角始终跟随他 */
  protagonistId?: string
  /** 书总大纲：与各卷平级的文本 */
  bookOutline: string
  volumes: VolumeData[]
  characters: Character[]
  locations: LocationData[]
  events: StoryEvent[]
  connections: Connection[]
  organizations: Organization[]
  memberships: Membership[]
  characterRelations: CharacterRelation[]
}