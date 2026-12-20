import type {
  Act,
  ActKind,
  BookData,
  Chapter,
  Character,
  CharacterRelation,
  Connection,
  FreeZone,
  LineData,
  LocationData,
  Mapping,
  Membership,
  Organization,
  RelationDirection,
  RelationKind,
  Scene,
  SceneOutlineVersion,
  SceneStatus,
  Segment,
  StoryEvent,
  VolumeData,
} from '../types'
import { ACT_LABELS, ACT_ORDER } from '../lib/labels'

const COLORS = {
  main: '#2f5d62',
  v1: '#4f7cac',
  v2: '#b07d3a',
  v3: '#9a5b74',
  free: '#7d8a6a',
  night: '#3f5f8a',
}

function makeAct(
  id: string,
  lineId: string | undefined,
  kind: ActKind,
  patch: Partial<Act> = {},
): Act {
  return {
    id,
    lineId,
    kind,
    summary: '',
    entry: '',
    exit: '',
    turningPoint: '',
    targetWords: 0,
    segments: [],
    sceneIds: [],
    ...patch,
  }
}

function makeSegment(
  id: string,
  actId: string,
  index: number,
  title: string,
  beat = '',
): Segment {
  return { id, actId, index, title, beat, pace: 'normal', sceneIds: [] }
}

type SceneSeedPatch = Partial<Scene> & { outline?: string }

function makeScene(
  id: string,
  volumeId: string,
  container: Scene['container'],
  order: number,
  title: string,
  patch: SceneSeedPatch = {},
): Scene {
  const { outline = '', ...rest } = patch
  const versionId = `${id}-ov1`
  const versions: SceneOutlineVersion[] = [
    {
      id: versionId,
      name: 'V1',
      text: outline,
      revision: 1,
      createdAt: 0,
      updatedAt: 0,
    },
  ]
  const hasDraft = Boolean(rest.draft)

  return {
    id,
    volumeId,
    container,
    order,
    title,
    storyTime: '',
    characterIds: [],
    outlineVersions: versions,
    activeOutlineVersionId: versionId,
    draft: '',
    draftBasedOnOutlineVersionId: hasDraft ? versionId : undefined,
    draftBasedOnRevision: hasDraft ? 1 : undefined,
    status: 'empty',
    subActIds: [],
    notes: '',
    staleBody: false,
    ...rest,
  }
}

function pickStatus(i: number): SceneStatus {
  if (i < 2) return 'written'
  if (i < 7) return 'drafted'
  if (i < 10) return 'outlined'
  return 'empty'
}

function makeLine(
  id: string,
  name: string,
  kind: 'main' | 'sub',
  color: string,
  theme: string,
  parentId?: string,
): LineData {
  return { id, name, kind, color, theme, parentId, acts: [] }
}

function makeSubActs(
  line: LineData,
  summaries: Record<ActKind, string>,
  targetWords = 20000,
): void {
  line.acts = ACT_ORDER.map((kind) =>
    makeAct(`${line.id}-${kind}`, line.id, kind, {
      summary: summaries[kind],
      targetWords,
    }),
  )
}

function assign(
  line: LineData,
  kind: ActKind,
  sceneIds: string[],
  volume: VolumeData,
): void {
  const act = line.acts.find((a) => a.kind === kind)
  if (!act) return
  act.sceneIds = sceneIds
  const byId = new Map(volume.scenes.map((scene) => [scene.id, scene]))
  for (const id of sceneIds) {
    const scene = byId.get(id)
    if (scene && !scene.subActIds.includes(act.id)) {
      scene.subActIds.push(act.id)
    }
  }
}

function makeChapter(
  id: string,
  volumeId: string,
  index: number,
  title: string,
  text: string,
  targetWords = 3000,
): Chapter {
  return {
    id,
    volumeId,
    index,
    title,
    text,
    targetWords,
    status: index === 1 ? 'draft' : 'revise',
    mappings: [],
  }
}

function membership(
  id: string,
  characterId: string,
  organizationId: string,
  role: string,
  fromVolumeId: string,
  toVolumeId?: string,
  note = '',
): Membership {
  return {
    id,
    characterId,
    organizationId,
    role,
    fromVolumeId,
    toVolumeId,
    note,
  }
}

function characterRelation(
  id: string,
  fromCharacterId: string,
  toCharacterId: string,
  kind: RelationKind,
  direction: RelationDirection,
  fromVolumeId: string,
  toVolumeId?: string,
  note = '',
): CharacterRelation {
  return {
    id,
    fromCharacterId,
    toCharacterId,
    kind,
    direction,
    fromVolumeId,
    toVolumeId,
    note,
  }
}

function mapScene(
  chapter: Chapter,
  sceneId: string,
  coverage: Mapping['coverage'],
  note = '',
): void {
  chapter.mappings.push({
    id: `${chapter.id}-m${chapter.mappings.length + 1}`,
    sceneId,
    coverage,
    note,
  })
}

interface VolumeSpec {
  id: string
  bookId: string
  title: string
  order: number
  mainConflict: string
  mainColor: string
  outlineTexts: string[]
  actSummaries: Record<ActKind, string>
  sceneTitles: Record<ActKind, string[]>
  segmentCounts?: Partial<Record<ActKind, number>>
  locationIds: string[]
  protagonistId: string
  supportingIds: string[]
}

function makeVolume(spec: VolumeSpec): VolumeData {
  const scenes: Scene[] = []
  let counter = 0

  const acts = ACT_ORDER.map((kind) => {
    const actId = `${spec.id}-main-${kind}`
    const count = spec.segmentCounts?.[kind] ?? (kind === 'he' ? 2 : 6)
    const segments: Segment[] = []

    for (let i = 0; i < count; i++) {
      const segment = makeSegment(
        `${actId}-seg-${i + 1}`,
        actId,
        i + 1,
        `场段 ${i + 1}`,
      )
      const sceneId = `${spec.id}-${kind}-s${i + 1}`
      const title = spec.sceneTitles[kind][i] ?? `${ACT_LABELS[kind]} · ${i + 1}`
      const status = pickStatus(counter)
      const locationId =
        spec.locationIds[counter % spec.locationIds.length]
      const supporting =
        spec.supportingIds[counter % spec.supportingIds.length]
      const characterIds =
        counter % 2 === 0
          ? [spec.protagonistId, supporting]
          : [spec.protagonistId]

      const scene = makeScene(
        sceneId,
        spec.id,
        { type: 'segment', segmentId: segment.id },
        1,
        title,
        {
          outline:
            status === 'empty'
              ? ''
              : `${title}｜目标：沈砚推进调查；冲突：线索被人先一步抹去；结果：留下新的疑问。`,
          draft:
            status === 'drafted' || status === 'written'
              ? `节拍 1：沈砚进入现场，注意到异常。\n节拍 2：与在场者发生试探性对话。\n节拍 3：线索出现，但代价是新的疑问。`
              : '',
          status,
          locationId,
          storyTime: ['十日前', '九日前', '七日前', '六日前', '五日前', '当夜'][
            counter % 6
          ],
          characterIds,
        },
      )

      segment.sceneIds = [scene.id]
      segments.push(segment)
      scenes.push(scene)
      counter++
    }

    return makeAct(actId, undefined, kind, {
      summary: spec.actSummaries[kind],
      targetWords: kind === 'he' ? 30000 : 60000,
      segments,
    })
  })

  return {
    id: spec.id,
    bookId: spec.bookId,
    title: spec.title,
    order: spec.order,
    mainConflict: spec.mainConflict,
    volumeOutline: spec.outlineTexts.join('\n\n'),
    acts,
    sublines: [],
    scenes,
    chapters: [],
  }
}

function makeFreeZone(
  volume: VolumeData,
  id: string,
  title: string,
  note: string,
  scenes: Scene[],
): void {
  const zone: FreeZone = {
    id,
    title,
    note,
    position: 999,
    sceneIds: scenes.map((scene) => scene.id),
  }
  volume.freeZone = zone
  for (const scene of scenes) {
    scene.container = { type: 'free', freeZoneId: id }
    volume.scenes.push(scene)
  }
}

function findScene(volume: VolumeData, sceneId: string): Scene | undefined {
  return volume.scenes.find((scene) => scene.id === sceneId)
}

export function makeSeed(): BookData[] {
  const v1 = makeVolume({
    id: 'v1',
    bookId: 'book-mist',
    title: '第一卷 · 潮声',
    order: 1,
    mainConflict: '失踪案：港务局职员在潮汐旅馆失踪，沈砚追查第一具尸体。',
    mainColor: COLORS.main,
    outlineTexts: [
      '本卷主矛盾：沈砚调查第一起失踪案，线索指向十年前的沉船。',
      '次要矛盾：林栀掌握海难证据；周放隐瞒旧案；阿澈寻找失踪的姐姐。',
      '本卷结束：第一具尸体浮出水面，雾港封港。',
    ],
    actSummaries: {
      qi: '沈砚接手失踪案，进入潮汐旅馆 302。',
      cheng: '调查深入，林栀、周放、阿澈三条次要矛盾依次浮现。',
      zhuan: '航海日志出现，证人翻供，沈砚发现内部有人掩盖。',
      he: '第一具尸体浮出水面；雾港进入封港期。',
    },
    sceneTitles: {
      qi: ['雾中来客', '码头问话', '旧警局的钥匙', '海难纪念馆', '潮汐旅馆 302', '第一枚纽扣'],
      cheng: ['航海日志', '雨夜追踪', '证人翻供', '档案室的灰', '姐姐的项链', '暗流'],
      zhuan: ['沉船坐标', '林父的电话', '仓库对峙', '背叛', '潮水退去', '第二具尸体'],
      he: ['雾散之前', '封港'],
    },
    locationIds: ['loc-police', 'loc-hotel', 'loc-dock', 'loc-museum', 'loc-archive'],
    protagonistId: 'c-shen',
    supportingIds: ['c-lin', 'c-zhou', 'c-ache'],
  })
  
  const v2 = makeVolume({
    id: 'v2',
    bookId: 'book-mist',
    title: '第二卷 · 暗流',
    order: 2,
    mainConflict: '走私网：海难、港务局与七号仓库连成一张网，沈砚被停职。',
    mainColor: COLORS.main,
    outlineTexts: [
      '本卷主矛盾：沈砚追查港务局走私网，证据链在仓库大火中断裂。',
      '次要矛盾：林栀发现父亲的名字；阿澈进入夜班船；周放烧掉旧案卷。',
      '本卷结束：沈砚被停职，旧案卷成为唯一还能打开的门。',
    ],
    actSummaries: {
      qi: '新线索把沈砚推向港务局和夜班船。',
      cheng: '走私账本出现；林栀看见父亲的名字。',
      zhuan: '沈砚被停职；周放的旧案卷被烧。',
      he: '仓库大火；证据链断裂。',
    },
    sceneTitles: {
      qi: ['失踪者的房间', '港务局', '林栀的录音笔', '阿澈的码头', '夜班船', '一张旧船票'],
      cheng: ['走私账本', '父亲的姓名', '仓库入口', '周放的抽屉', '潮汐表', '暗号'],
      zhuan: ['停职通知', '烧毁的卷宗', '林栀的选择', '阿澈的姐姐', '雨夜码头', '枪声'],
      he: ['大火之后', '断链'],
    },
    locationIds: ['loc-dock', 'loc-archive', 'loc-warehouse', 'loc-police', 'loc-hotel'],
    protagonistId: 'c-shen',
    supportingIds: ['c-lin', 'c-ache', 'c-zhou'],
  })

  const v3 = makeVolume({
    id: 'v3',
    bookId: 'book-mist',
    title: '第三卷 · 回响',
    order: 3,
    mainConflict: '旧案真相：沈砚必须在封港前找出真凶，并决定公开多少。',
    mainColor: COLORS.main,
    outlineTexts: [
      '本卷主矛盾：旧案重开，沈砚把十年证据重新拼起来。',
      '次要矛盾：林父留下证词；阿澈做出选择；周放自白。',
      '本卷结束：真凶现形，秘密见光。',
    ],
    actSummaries: {
      qi: '沈砚复职，重新梳理十年旧案。',
      cheng: '三条次要矛盾在同一个夜晚汇合。',
      zhuan: '真凶浮出水面；沈砚付出代价。',
      he: '雾港退潮，秘密见光。',
    },
    sceneTitles: {
      qi: ['复职', '旧案重开', '三人的夜晚', '港务局地下室', '最后一盘录音', '潮汐线'],
      cheng: ['汇合', '林父的证词', '阿澈的决定', '仓库重逢', '沈砚的推理', '第二艘船'],
      zhuan: ['真凶', '林栀的代价', '码头终局', '周放的自白', '退潮', '最后一具尸体'],
      he: ['秘密见光', '新的潮声'],
    },
    locationIds: ['loc-police', 'loc-archive', 'loc-dock', 'loc-sea', 'loc-warehouse'],
    protagonistId: 'c-shen',
    supportingIds: ['c-lin', 'c-ache', 'c-zhou'],
  })

  const mistVolumes = [v1, v2, v3]

  // 第一卷：三条次要矛盾
  const v1Lin = makeLine('v1-lin', '支线 · 记者林栀', 'sub', COLORS.v1, '林栀掌握海难证据，牵出父亲的秘密')
  makeSubActs(v1Lin, {
    qi: '十年前的海难：林父把七号船舱的名单藏进海难档案。',
    cheng: '她拿到航海日志，开始怀疑父亲。',
    zhuan: '证人翻供，她的证据被指为伪造。',
    he: '封港前，她把最后一盘录音藏进旅馆。',
  })
  v1Lin.startBeforeMain = true
  v1Lin.recallSceneId = 'v1-qi-s3'
  v1Lin.startNote = '十年前的海难：林栀父亲与七号船舱'
  const v1Zhou = makeLine('v1-zhou', '支线 · 周放的旧案', 'sub', COLORS.v3, '周放隐瞒十年前自己做过的事')
  makeSubActs(v1Zhou, {
    qi: '周放把旧警局钥匙交给沈砚，却没有解释。',
    cheng: '档案柜少了一卷旧案。',
    zhuan: '周放在仓库外站了一夜。',
    he: '封港时，他第一次承认自己撒了谎。',
  })
  const v1Ache = makeLine('v1-ache', '支线 · 阿澈的姐姐', 'sub', COLORS.v2, '阿澈在码头寻找失踪的姐姐')
  makeSubActs(v1Ache, {
    qi: '阿澈把姐姐的纽扣交给沈砚。',
    cheng: '他在夜班船上看见姐姐的名字。',
    zhuan: '仓库对峙时，姐姐没有出现。',
    he: '封港前，他决定留在雾港。',
  })
  v1.sublines = [v1Lin, v1Zhou, v1Ache]

  assign(v1Lin, 'cheng', ['v1-cheng-s1', 'v1-cheng-s2'], v1)
  assign(v1Lin, 'zhuan', ['v1-zhuan-s3', 'v1-zhuan-s4'], v1)
  assign(v1Lin, 'he', ['v1-he-s1'], v1)

  assign(v1Zhou, 'qi', ['v1-qi-s3', 'v1-qi-s5'], v1)
  assign(v1Zhou, 'cheng', ['v1-cheng-s3', 'v1-cheng-s4'], v1)
  assign(v1Zhou, 'zhuan', ['v1-zhuan-s5'], v1)
  assign(v1Zhou, 'he', ['v1-he-s1'], v1)

  assign(v1Ache, 'qi', ['v1-qi-s6'], v1)
  assign(v1Ache, 'cheng', ['v1-cheng-s5'], v1)
  assign(v1Ache, 'zhuan', ['v1-zhuan-s4', 'v1-zhuan-s5'], v1)
  assign(v1Ache, 'he', ['v1-he-s1'], v1)

  // 第二卷：三条次要矛盾 + 游离区
  const v2Lin = makeLine('v2-lin', '支线 · 林父的秘密', 'sub', COLORS.v1, '林栀在账本里看见父亲的名字')
  makeSubActs(v2Lin, {
    qi: '林栀发现父亲每年初七都会失踪一晚。',
    cheng: '账本上的名字把林父与走私网连在一起。',
    zhuan: '林栀在雨夜码头做出选择。',
    he: '她把父亲的录音藏进旅馆。',
  })
  const v2Ache = makeLine('v2-ache', '支线 · 阿澈的姐姐', 'sub', COLORS.v2, '阿澈追到夜班船，发现姐姐还活着')
  makeSubActs(v2Ache, {
    qi: '阿澈在码头看见姐姐的背影。',
    cheng: '他混进夜班船，进入走私网络。',
    zhuan: '仓库后门，姐姐没有回头。',
    he: '无人接听的电话，成了他最后的线索。',
  })
  const v2Zhou = makeLine('v2-zhou', '支线 · 周放的自保', 'sub', COLORS.v3, '周放在停职与旧案之间自保')
  makeSubActs(v2Zhou, {
    qi: '周放把旧案卷从警局带走。',
    cheng: '他烧掉部分卷宗，却留下自己的笔记。',
    zhuan: '停职通知贴出，周放没有出现。',
    he: '大火之后，他彻底沉默。',
  })
  v2.sublines = [v2Lin, v2Ache, v2Zhou]

  const v2Free1 = makeScene(
    'v2-free-1',
    'v2',
    { type: 'free', freeZoneId: 'v2-free-zone' },
    1,
    '雨夜独白',
    {
      status: 'outlined',
      outline: '沈砚在雨夜整理录音，第一次听见林父的声音。',
      characterIds: ['c-shen'],
      locationId: 'loc-hotel',
      storyTime: '五日前 · 雨夜',
    },
  )
  const v2Free2 = makeScene(
    'v2-free-2',
    'v2',
    { type: 'free', freeZoneId: 'v2-free-zone' },
    2,
    '旧照片',
    {
      status: 'drafted',
      outline: '沈砚在阿澈的箱子里找到一张旧照片，背面写着七号船舱。',
      draft: '节拍 1：箱底的铁锈味。\n节拍 2：照片上的四个人。\n节拍 3：沈砚把照片折进证物袋。',
      characterIds: ['c-shen', 'c-ache'],
      locationId: 'loc-dock',
      storyTime: '四日前 · 黄昏',
    },
  )
  const v2Free3 = makeScene(
    'v2-free-3',
    'v2',
    { type: 'free', freeZoneId: 'v2-free-zone' },
    3,
    '无人接听的电话',
    {
      status: 'outlined',
      outline: '沈砚给林栀打了三次电话，第三次被挂断。',
      characterIds: ['c-shen', 'c-lin'],
      locationId: 'loc-police',
      storyTime: '三日前 · 夜',
    },
  )
  makeFreeZone(
    v2,
    'v2-free-zone',
    '游离区 · 雾港侧写',
    '四幕之外的侧写与间章；仍跟随沈砚。',
    [v2Free1, v2Free2, v2Free3],
  )

  assign(v2Lin, 'qi', ['v2-qi-s3', 'v2-qi-s5'], v2)
  assign(v2Lin, 'cheng', ['v2-cheng-s2', 'v2-cheng-s3'], v2)
  assign(v2Lin, 'zhuan', ['v2-zhuan-s3', 'v2-zhuan-s4'], v2)
  assign(v2Lin, 'he', ['v2-he-s1'], v2)

  assign(v2Ache, 'qi', ['v2-qi-s4'], v2)
  assign(v2Ache, 'cheng', ['v2-cheng-s5'], v2)
  assign(v2Ache, 'zhuan', ['v2-zhuan-s4', 'v2-zhuan-s5'], v2)
  assign(v2Ache, 'he', ['v2-he-s1'], v2)

  assign(v2Zhou, 'qi', ['v2-qi-s2', 'v2-qi-s6'], v2)
  assign(v2Zhou, 'cheng', ['v2-cheng-s4'], v2)
  assign(v2Zhou, 'zhuan', ['v2-zhuan-s2', 'v2-zhuan-s3'], v2)
  assign(v2Zhou, 'he', ['v2-he-s1'], v2)

  // 第三卷：三条次要矛盾
  const v3Linfu = makeLine('v3-linfu', '支线 · 林父的证词', 'sub', COLORS.v1, '林父留下证词，承认自己替人关门')
  makeSubActs(v3Linfu, {
    qi: '沈砚在港务局地下室找到林父的录音。',
    cheng: '林父的证词指向七号船舱。',
    zhuan: '证词公开前，林父失踪。',
    he: '录音成为定案的最后一环。',
  })
  const v3Ache = makeLine('v3-ache', '支线 · 阿澈的选择', 'sub', COLORS.v2, '阿澈在姐姐与真相之间做选择')
  makeSubActs(v3Ache, {
    qi: '阿澈带着项链回到雾港。',
    cheng: '他决定把姐姐的藏身点告诉沈砚。',
    zhuan: '码头终局，他挡在姐姐前面。',
    he: '他带着项链离开雾港。',
  })
  const v3Zhou = makeLine('v3-zhou', '支线 · 周放的自白', 'sub', COLORS.v3, '周放终于承认自己关上了七号船舱的门')
  makeSubActs(v3Zhou, {
    qi: '周放回到旧警局，翻出最后一份卷宗。',
    cheng: '他把卷宗交给沈砚，却没有解释。',
    zhuan: '码头终局前，他站在警戒线外。',
    he: '退潮后，他留下自白。',
  })
  v3.sublines = [v3Linfu, v3Ache, v3Zhou]

  assign(v3Linfu, 'qi', ['v3-qi-s2'], v3)
  assign(v3Linfu, 'cheng', ['v3-cheng-s2', 'v3-cheng-s3'], v3)
  assign(v3Linfu, 'zhuan', ['v3-zhuan-s4'], v3)
  assign(v3Linfu, 'he', ['v3-he-s1'], v3)

  assign(v3Ache, 'qi', ['v3-qi-s3'], v3)
  assign(v3Ache, 'cheng', ['v3-cheng-s3', 'v3-cheng-s4'], v3)
  assign(v3Ache, 'zhuan', ['v3-zhuan-s3'], v3)
  assign(v3Ache, 'he', ['v3-he-s1'], v3)

  assign(v3Zhou, 'qi', ['v3-qi-s4', 'v3-qi-s5'], v3)
  assign(v3Zhou, 'cheng', ['v3-cheng-s4'], v3)
  assign(v3Zhou, 'zhuan', ['v3-zhuan-s5'], v3)
  assign(v3Zhou, 'he', ['v3-he-s1'], v3)

  // 关键场景细化
  const s1 = findScene(v1, 'v1-qi-s1')
  if (s1) {
    const version = s1.outlineVersions[0]
    version.text =
      '雾夜，沈砚在旧警局接到周放的电话；失踪者最后出现在潮汐旅馆 302。沈砚拿到钥匙，第一次进入 302。'
    s1.draft =
      '节拍 1：雾夜旧警局，周放递来一把旧钥匙。\n节拍 2：302 房间整洁得反常，茶杯冷透，杯底压着一张十年前的船票。\n节拍 3：抽屉里的旧笔记写着周放的名字。'
    s1.draftBasedOnOutlineVersionId = version.id
    s1.draftBasedOnRevision = version.revision
    s1.status = 'written'
  }
  const s2 = findScene(v1, 'v1-qi-s2')
  if (s2) {
    const v1Version = s2.outlineVersions[0]
    v1Version.text =
      '码头问话：老板娘说 302 的客人每月初七来住一晚，登记簿上同一个假名写了十年。'
    const v2Version: SceneOutlineVersion = {
      id: 'v1-qi-s2-ov2',
      name: 'V2',
      text:
        '码头问话（备选版）：先写老板娘看见 302 的灯在初七深夜亮起；她记得那个客人只住一晚。沈砚在登记簿上发现同一个假名写了十年。',
      revision: 1,
      createdAt: 0,
      updatedAt: 0,
    }
    s2.outlineVersions.push(v2Version)
    s2.activeOutlineVersionId = v2Version.id
    s2.draft =
      '节拍 1：旅馆前台，老板娘擦杯子。\n节拍 2：登记簿上的假名与十年笔迹。\n节拍 3：沈砚把笔迹与某个人联系起来。'
    s2.draftBasedOnOutlineVersionId = v1Version.id
    s2.draftBasedOnRevision = v1Version.revision
    s2.status = 'written'
  }
  const s3 = findScene(v1, 'v1-qi-s3')
  if (s3) {
    const version = s3.outlineVersions[0]
    version.text =
      '旧警局的钥匙打不开档案柜；周放没有解释钥匙的来历。沈砚发现柜子里少了一卷旧案。'
    s3.draft = '节拍 1：钥匙与锁不匹配。\n节拍 2：空掉的档案格。\n节拍 3：周放回避问题。'
    s3.draftBasedOnOutlineVersionId = version.id
    s3.draftBasedOnRevision = version.revision
    s3.status = 'drafted'
  }
  for (const [id, status] of [
    ['v1-qi-s4', 'drafted'],
    ['v1-qi-s5', 'written'],
    ['v1-qi-s6', 'drafted'],
  ] as const) {
    const scene = findScene(v1, id)
    if (scene) scene.status = status
  }
  const s4 = findScene(v1, 'v1-qi-s4')
  if (s4) s4.staleBody = true

  // 章节与映射（正文连续；章按字数切）
  const ch1 = makeChapter(
    'v1-ch1',
    'v1',
    1,
    '第 1 章 · 雾中来客',
    `雾从海面上漫过来的时候，沈砚正站在旧警局门口。

钥匙是周放给他的。老警察没有解释，为什么一把十年没换的锁，今天忽然需要打开。

“失踪的是港务局的人。”周放说，“家属昨天来报案。人最后一次出现，在潮汐旅馆。”

沈砚抬头看了一眼天。雾把路灯裹成一团模糊的黄色，像一枚泡在水里的纽扣。

302 房间没有人。床铺得很整齐，桌上放着一只冷掉的茶杯，杯底压着一张船票。船票是十年前的，日期被水泡过，只剩下一个模糊的“七”字。

他拉开抽屉。里面躺着一本旧笔记，扉页上写着一个名字：周放。

沈砚把笔记合上，又打开。第一页只有一句话：潮水会把埋下去的东西送回来。

窗外，雾更浓了。`,
  )
  const ch2 = makeChapter(
    'v1-ch2',
    'v1',
    2,
    '第 2 章 · 潮汐旅馆',
    `潮汐旅馆的老板娘说，302 的客人从不退房。

“他每个月都来住一晚，只住一晚。”她一边擦杯子一边说，“上个月是初七，这个月也是初七。”

沈砚翻开登记簿。同一个名字，同一支笔迹，连续写了十年。名字是假的，笔迹却让他想起另一个人。

林栀在码头等他。她带来一盘录音，录音里有人反复提到“七号船舱”。

“我父亲也在那条船上。”她说这句话的时候，没有看他。

阿澈蹲在系缆桩旁边，手里攥着一枚生锈的纽扣。纽扣背面刻着一个“周”字。

沈砚忽然意识到，十年前的那场海难，可能从来没有结束。`,
  )
  const ch3 = makeChapter(
    'v1-ch3',
    'v1',
    3,
    '第 3 章 · 退潮之后',
    `退潮之后，码头露出大片黑色的淤泥。

沈砚在淤泥里找到了第二只箱子。箱子里没有尸体，只有一叠被海水泡烂的档案。最上面一页还能看清：港务局，七号船，失踪人员名单。

名单上有林栀父亲的名字，也有周放的名字。

周放站在警戒线外，手里撑着那把旧伞。他没有靠近。

“你早就知道。”沈砚说。

周放没有否认。他只是看着海面，像在看一扇关了很久的门。

远处，雾笛响了一声。封港期开始了。`,
  )
  mapScene(ch1, 'v1-qi-s1', 'full')
  mapScene(ch1, 'v1-qi-s2', 'partial')
  mapScene(ch2, 'v1-qi-s2', 'partial')
  mapScene(ch2, 'v1-qi-s3', 'full')
  mapScene(ch2, 'v1-qi-s4', 'partial')
  mapScene(ch3, 'v1-qi-s4', 'partial')
  mapScene(ch3, 'v1-qi-s5', 'full')
  mapScene(ch3, 'v1-qi-s6', 'partial')
  v1.chapters = [ch1, ch2, ch3]

  const ch4 = makeChapter(
    'v2-ch1',
    'v2',
    1,
    '第 1 章 · 仓库大火',
    `仓库的火烧了一整夜。

天亮的时候，沈砚在灰烬里找到半本账册。账册上有一串名字，其中一个被红笔圈了三次：林。

林栀没有接电话。她的录音笔留在旅馆房间里，最后一段录音只有风声。

停职通知贴在警局门口。沈砚站在通知下面，读完最后一行，忽然笑了。

周放的抽屉空了。旧案卷不见了，只剩一圈被烟头烫黑的木纹。

雨又开始下。雾港的雨总是从海上来的。`,
  )
  mapScene(ch4, 'v2-qi-s1', 'full')
  mapScene(ch4, 'v2-free-1', 'partial')
  v2.chapters = [ch4]

  const ch5 = makeChapter(
    'v3-ch1',
    'v3',
    1,
    '第 1 章 · 复职',
    `复职的第一天，沈砚把十年的旧案重新摊在桌上。

三份档案，三个人，三条线，最后都指向同一艘船。

林栀在傍晚出现。她瘦了很多，手里拿着最后一盘录音。

“我父亲不是凶手。”她说，“但他替凶手关了十年的门。”

阿澈站在门口，没有进来。他姐姐的项链挂在他脖子上，链坠是一枚小小的船锚。

沈砚按下播放键。录音里，周放的声音很轻：潮水会把埋下去的东西送回来。

窗外，雾正在退。`,
  )
  mapScene(ch5, 'v3-zhuan-s1', 'full')
  v3.chapters = [ch5]

  const connections: Connection[] = [
    {
      id: 'conn-v1-lin-main',
      fromType: 'act',
      fromId: 'v1-lin-qi',
      toType: 'act',
      toId: 'v1-main-qi',
      kind: 'theme',
      note: '林栀的录音与沈砚的失踪案同频。',
      fulfilled: true,
    },
    {
      id: 'conn-v1-zhou-main',
      fromType: 'act',
      fromId: 'v1-zhou-he',
      toType: 'act',
      toId: 'v1-main-zhuan',
      kind: 'character',
      note: '周放的旧案卷把本卷主线推向转。',
      fulfilled: true,
    },
    {
      id: 'conn-v2-ache-main',
      fromType: 'act',
      fromId: 'v2-ache-cheng',
      toType: 'act',
      toId: 'v2-main-qi',
      kind: 'theme',
      note: '阿澈进入夜班船，与沈砚的走私线同频。',
      fulfilled: false,
    },
    {
      id: 'conn-v2-free-lin',
      fromType: 'scene',
      fromId: 'v2-free-3',
      toType: 'act',
      toId: 'v2-lin-zhuan',
      kind: 'foreshadow',
      note: '无人接听的电话，是林栀线转的伏笔。',
      fulfilled: true,
    },
    {
      id: 'conn-v3-linfu-main',
      fromType: 'act',
      fromId: 'v3-linfu-zhuan',
      toType: 'act',
      toId: 'v3-main-zhuan',
      kind: 'reveal',
      note: '林父的证词揭开本卷主线的真凶方向。',
      fulfilled: false,
    },
    {
      id: 'conn-v3-linfu-ache',
      fromType: 'act',
      fromId: 'v3-linfu-he',
      toType: 'act',
      toId: 'v3-ache-zhuan',
      kind: 'causal',
      note: '证词公开，促使阿澈在码头做出选择。',
      fulfilled: true,
    },
    {
      id: 'conn-v2-ache-v3-ache',
      fromType: 'act',
      fromId: 'v2-ache-he',
      toType: 'act',
      toId: 'v3-ache-qi',
      kind: 'foreshadow',
      note: '第二卷的项链，在第三卷开头兑现。',
      fulfilled: false,
    },
  ]

  const locations: LocationData[] = [
    { id: 'loc-police', name: '旧警局', type: '地点', description: '十年没有换锁的旧楼。' },
    { id: 'loc-hotel', name: '潮汐旅馆', type: '地点', description: '302 的客人每月初七来住一晚。' },
    { id: 'loc-dock', name: '雾港码头', type: '地点', description: '退潮后露出黑色淤泥。' },
    { id: 'loc-museum', name: '海难纪念馆', type: '地点', description: '十年前那场海难的公开档案。' },
    { id: 'loc-archive', name: '港务局档案室', type: '地点', description: '七号船舱的旧卷宗存放处。' },
    { id: 'loc-warehouse', name: '七号仓库', type: '地点', description: '走私网络的终点。' },
    { id: 'loc-sea', name: '雾港外海', type: '地点', description: '沉船所在的海域。' },
  ]

  const characters: Character[] = [
    { id: 'c-shen', name: '沈砚', role: '主角 / 警探', description: '被停职又复职的旧案警探。', arc: '从追查者变成秘密的承担者。' },
    { id: 'c-lin', name: '林栀', role: '记者', description: '追查海难真相的记者。', arc: '从寻找父亲到接受父亲的沉默。' },
    { id: 'c-ache', name: '阿澈', role: '码头少年', description: '寻找失踪姐姐的少年。', arc: '从被保护者变成做选择的人。' },
    { id: 'c-zhou', name: '周放', role: '老警察', description: '把钥匙交给沈砚的人。', arc: '从掩盖者变成最后一个证人。' },
    { id: 'c-linfu', name: '林父', role: '港务局旧人', description: '七号船舱的守门人。', arc: '沉默十年后留下证词。' },
    { id: 'c-sister', name: '阿澈的姐姐', role: '失踪者', description: '十年前海难中失踪的人。', arc: '从失踪者变成走私网络的活口。' },
    { id: 'c-erin', name: '艾琳', role: '港务局外籍顾问', description: '港务局的美国籍顾问，掌握七号船舱的外部资料。', arc: '在港务局与沈砚之间提供一条外部线索。' },
  ]

  const events: StoryEvent[] = [
    {
      id: 'ev-1',
      title: '十年前的沉船夜',
      time: '十年前 · 七月初七',
      locationId: 'loc-sea',
      characterIds: ['c-linfu', 'c-sister', 'c-zhou'],
      note: '七号船舱沉没，三人各自带走了同一个秘密。',
    },
    {
      id: 'ev-2',
      title: '第一起失踪',
      time: '十日前',
      locationId: 'loc-hotel',
      characterIds: ['c-shen'],
      sceneId: 'v1-qi-s1',
      note: '港务局工作人员在潮汐旅馆 302 失踪。',
    },
    {
      id: 'ev-3',
      title: '林栀拿到航海日志',
      time: '七日前',
      locationId: 'loc-archive',
      characterIds: ['c-lin'],
      sceneId: 'v1-cheng-s1',
      note: '日志上出现七号船舱。',
    },
    {
      id: 'ev-4',
      title: '阿澈发现姐姐的项链',
      time: '五日前',
      locationId: 'loc-dock',
      characterIds: ['c-ache', 'c-sister'],
      sceneId: 'v1-cheng-s5',
      note: '项链背面刻着周字。',
    },
    {
      id: 'ev-5',
      title: '七号仓库对峙',
      time: '当夜',
      locationId: 'loc-warehouse',
      characterIds: ['c-shen', 'c-ache', 'c-zhou'],
      sceneId: 'v2-zhuan-s4',
      note: '仓库起火，证据链断裂。',
    },
  ]

  const organizations: Organization[] = [
    { id: 'org-cn', name: '中国', type: 'country', description: '雾港所属的国家。' },
    { id: 'org-gov', name: '中国政府', type: 'government', description: '中央政府。' },
    { id: 'org-city', name: '雾港市政府', type: 'government', description: '雾港地方政府的总称。' },
    { id: 'org-old-police', name: '旧警局', type: 'institution', description: '沈砚与周放工作过的旧警局。' },
    { id: 'org-port', name: '港务局', type: 'institution', description: '掌握七号船舱档案的港务机构。' },
    { id: 'org-daily', name: '雾港日报', type: 'company', description: '林栀任职的本地报社。' },
    { id: 'org-union', name: '雾港码头工会', type: 'association', description: '阿澈所在的码头工会。' },
    { id: 'org-us', name: '美国', type: 'country', description: '艾琳的国籍所属国家。' },
  ]

  const memberships: Membership[] = [
    // 国籍：持续
    membership('m-cn-shen', 'c-shen', 'org-cn', '国籍', 'v1'),
    membership('m-cn-lin', 'c-lin', 'org-cn', '国籍', 'v1'),
    membership('m-cn-zhou', 'c-zhou', 'org-cn', '国籍', 'v1'),
    membership('m-cn-ache', 'c-ache', 'org-cn', '国籍', 'v1'),
    membership('m-cn-linfu', 'c-linfu', 'org-cn', '国籍', 'v1'),
    membership('m-cn-sister', 'c-sister', 'org-cn', '国籍', 'v1'),

    // 沈砚：第一卷在职，第二卷停职，第三卷复职
    membership('m-gov-shen-v1', 'c-shen', 'org-gov', '警探', 'v1', 'v1'),
    membership('m-gov-shen-v3', 'c-shen', 'org-gov', '警探', 'v3'),
    membership('m-city-shen-v1', 'c-shen', 'org-city', '警探', 'v1', 'v1'),
    membership('m-city-shen-v3', 'c-shen', 'org-city', '警探', 'v3'),
    membership('m-police-shen-v1', 'c-shen', 'org-old-police', '警探', 'v1', 'v1'),
    membership('m-police-shen-v3', 'c-shen', 'org-old-police', '警探', 'v3'),

    // 周放：第一、二卷在职
    membership('m-gov-zhou', 'c-zhou', 'org-gov', '老警察', 'v1', 'v2'),
    membership('m-city-zhou', 'c-zhou', 'org-city', '老警察', 'v1', 'v2'),
    membership('m-police-zhou', 'c-zhou', 'org-old-police', '老警察', 'v1', 'v2'),

    // 林父：第一、二卷在港务局
    membership('m-gov-linfu', 'c-linfu', 'org-gov', '职员', 'v1', 'v2'),
    membership('m-city-linfu', 'c-linfu', 'org-city', '职员', 'v1', 'v2'),
    membership('m-port-linfu', 'c-linfu', 'org-port', '职员', 'v1', 'v2'),

    // 艾琳：第一、二卷在港务局与市政府，美国国籍持续
    membership('m-city-erin', 'c-erin', 'org-city', '外籍顾问', 'v1', 'v2'),
    membership('m-port-erin', 'c-erin', 'org-port', '外籍顾问', 'v1', 'v2'),
    membership('m-us-erin', 'c-erin', 'org-us', '国籍', 'v1'),

    // 林栀：第一卷在日报，之后离开
    membership('m-daily-lin', 'c-lin', 'org-daily', '记者', 'v1', 'v1'),
    // 阿澈：工会持续
    membership('m-union-ache', 'c-ache', 'org-union', '成员', 'v1'),
  ]

  const characterRelations: CharacterRelation[] = [
    characterRelation('r-zhou-shen', 'c-zhou', 'c-shen', 'mentor', 'one-way', 'v1'),
    characterRelation('r-shen-lin', 'c-shen', 'c-lin', 'partner', 'two-way', 'v1'),
    characterRelation('r-shen-ache', 'c-shen', 'c-ache', 'superior', 'one-way', 'v1'),
    characterRelation('r-lin-linfu', 'c-lin', 'c-linfu', 'family', 'two-way', 'v1', 'v2'),
    characterRelation('r-ache-sister', 'c-ache', 'c-sister', 'family', 'two-way', 'v1'),
    characterRelation('r-zhou-linfu', 'c-zhou', 'c-linfu', 'colleague', 'two-way', 'v1', 'v2'),
    characterRelation('r-shen-zhou-v2', 'c-shen', 'c-zhou', 'rival', 'one-way', 'v2'),
    characterRelation('r-erin-linfu', 'c-erin', 'c-linfu', 'colleague', 'two-way', 'v1', 'v2'),
    characterRelation('r-erin-shen', 'c-erin', 'c-shen', 'other', 'one-way', 'v2', 'v2'),
  ]

  const mistBookOutline = [
    '雾港纪事：沈砚调查十年前的沉船与今天的失踪案。',
    '三卷主矛盾：失踪案 → 走私网 → 旧案真相。每卷的主线，就是沈砚在本卷面对的主要矛盾。',
    '支线是围绕调查展开的次要矛盾：林栀的证据、周放的旧案、阿澈的姐姐、林父的秘密。',
    '全书只跟随沈砚，不切视角；配角通过他的调查与对话出现。',
    '叙述层与结构层独立：总大纲描述走向，卷内主线/支线描述本卷矛盾。',
  ].join('\n\n')

  const mist: BookData = {
    id: 'book-mist',
    title: '雾港纪事',
    subtitle: '关于潮汐、旧案与一个警探的悬疑',
    genre: '悬疑 / 单主角',
    targetWords: 320000,
    protagonistId: 'c-shen',
    bookOutline: mistBookOutline,
    volumes: mistVolumes,
    characters,
    locations,
    events,
    connections,
    organizations,
    memberships,
    characterRelations,
  }

  // 第二本书：小体量示例
  const n1 = makeVolume({
    id: 'n1',
    bookId: 'book-night',
    title: '第一卷 · 夜航',
    order: 1,
    mainConflict: '夜航船上的神秘箱子：顾临必须决定是否打开它。',
    mainColor: COLORS.night,
    outlineTexts: [
      '本卷主矛盾：顾临在夜航船上发现一只不在清单上的箱子。',
      '次要矛盾：轮机长知道箱子的事，却只敲了三下管道。',
      '本卷结束：天亮前，顾临打开箱子。',
    ],
    actSummaries: {
      qi: '夜航离港，货舱多了一只箱子。',
      cheng: '轮机长发现箱子里的声音。',
      zhuan: '船在雾中偏离航线。',
      he: '天亮前，顾临打开箱子。',
    },
    sceneTitles: {
      qi: ['凌晨两点', '不在清单上的箱子'],
      cheng: ['三下敲击', '货舱的声音'],
      zhuan: ['偏离航线', '雾中的灯'],
      he: ['天亮之前'],
    },
    segmentCounts: { qi: 2, cheng: 2, zhuan: 2, he: 1 },
    locationIds: ['loc-deck', 'loc-cabin', 'loc-night-port'],
    protagonistId: 'c-gu',
    supportingIds: ['c-ji'],
  })
  const nightSub = makeLine(
    'n1-ji',
    '支线 · 轮机长的三下敲击',
    'sub',
    COLORS.v2,
    '轮机长知道箱子的事，却选择改航线',
  )
  makeSubActs(nightSub, {
    qi: '轮机长在离港前就看见了那只箱子。',
    cheng: '他听见箱子里有声音，却没有报告。',
    zhuan: '他改了航线。',
    he: '他把自己锁进机舱。',
  })
  n1.sublines = [nightSub]
  assign(nightSub, 'cheng', ['n1-cheng-s2'], n1)
  assign(nightSub, 'zhuan', ['n1-zhuan-s1'], n1)
  assign(nightSub, 'he', ['n1-he-s1'], n1)

  const nightCh = makeChapter(
    'n1-ch1',
    'n1',
    1,
    '第 1 章 · 离港',
    `夜航船在凌晨两点离港。

顾临站在驾驶舱里，看着岸上的灯一盏一盏熄灭。轮机长在下面敲了三下管道，那是他们约定的信号。

货舱里多了一只箱子。清单上没有它。

顾临没有问。他只是把船头对准了更深的黑暗。`,
  )
  mapScene(nightCh, 'n1-qi-s1', 'full')
  n1.chapters = [nightCh]

  const nightBookOutline = [
    '一次夜航，一只不在清单上的箱子。',
    '顾临选择不问；轮机长在下面敲了三下。',
  ].join('\n\n')

  const night: BookData = {
    id: 'book-night',
    title: '夜航',
    subtitle: '一部短篇海上悬疑',
    genre: '悬疑 / 短篇',
    targetWords: 60000,
    protagonistId: 'c-gu',
    bookOutline: nightBookOutline,
    volumes: [n1],
    characters: [
      { id: 'c-gu', name: '顾临', role: '主角 / 船长', description: '选择不看的船长。', arc: '从回避到打开箱子。' },
      { id: 'c-ji', name: '轮机长', role: '轮机长', description: '敲了三下管道的人。', arc: '从沉默到改航线。' },
    ],
    locations: [
      { id: 'loc-deck', name: '驾驶舱', type: '地点', description: '夜航船的最高处。' },
      { id: 'loc-cabin', name: '货舱', type: '地点', description: '多了一只箱子的地方。' },
      { id: 'loc-night-port', name: '夜港', type: '地点', description: '凌晨两点离港的码头。' },
    ],
    events: [
      {
        id: 'ev-night-1',
        title: '离港',
        time: '凌晨两点',
        locationId: 'loc-night-port',
        characterIds: ['c-gu', 'c-ji'],
        sceneId: 'n1-qi-s1',
        note: '一只不在清单上的箱子被装上船。',
      },
    ],
    connections: [
      {
        id: 'conn-night-1',
        fromType: 'act',
        fromId: 'n1-ji-zhuan',
        toType: 'act',
        toId: 'n1-main-zhuan',
        kind: 'causal',
        note: '轮机长改航线，把本卷主线推进转。',
        fulfilled: false,
      },
    ],
    organizations: [
      {
        id: 'org-night-ship',
        name: '夜航船',
        type: 'company',
        description: '顾临与轮机长所在的货船。',
      },
    ],
    memberships: [
      membership('m-night-gu', 'c-gu', 'org-night-ship', '船长', 'n1'),
      membership('m-night-ji', 'c-ji', 'org-night-ship', '轮机长', 'n1'),
    ],
    characterRelations: [
      characterRelation(
        'r-night-gu-ji',
        'c-gu',
        'c-ji',
        'superior',
        'one-way',
        'n1',
      ),
    ],
  }

  return [mist, night]
}