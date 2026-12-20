# 麦基创作（McKee） · 技术方案与原型说明

> **2026-11-24 模型修订（v0.3 简化）**：本书是单主角、第三人称，视角几乎不离开主角。因此已移除 POV 字段与所有 POV 相关设计；主线收敛为「每卷主角面对的主要矛盾」，支线是「次要矛盾」；移除书级主线、书级支线和书级总览。以下内容已按新模型更新。

> **2026-11-25 v0.8**：工作台新增卷/场段/场景删除（含级联与人物关系网区间修复）；保存改为 localStorage + File System Access 本地 JSON 镜像，10 分钟自动保存与工作台 Ctrl/Cmd+S。详见 5.7、5.8 与第 7 节限制。

## 1. 目标与非目标

**目标**：用可运行的原型验证三件事。

1. 三层模型是否成立：叙述层（书/卷总大纲）→ 结构层（每卷：主线四幕 × 场段；支线幕引用场景；游离区）→ 成稿层（章 + 映射）。
2. 「场景只存一份、支线只做标签」能否同时支撑结构树、单线剧情时间轴与写作工作台，同时保持单主角、不切视角。
3. 正文连续写、章按字数切、场景可跨章时，映射与统计是否还讲得通。

**非目标（本原型不做）**：多人协作、云同步、账号体系、发布平台、AI 生成、富文本排版、正式导出 DOCX、移动端适配到可发布程度。

## 2. 技术栈与架构

- **Vite 6 + React 19 + TypeScript 5**：本地 Web 原型，`npm run dev` 启动。
- **Zustand 5 + Immer**：单一 store，嵌套数据模型；Immer 负责不可变更新。
- **localStorage + Zustand persist**：原型启动数据源；整本数据序列化为一个 key（`plotloom-v6`）。
- **File System Access API + IndexedDB**：Chrome/Edge 可绑定本地 JSON 文件；句柄存 IndexedDB，10 分钟自动镜像保存；localStorage 仍是安全网。
- **纯 CSS**：暖纸色主题，无 UI 框架依赖；`src/styles.css` + 各版本增量样式。
- **自绘单线剧情时间轴**：CSS 绝对定位 + SVG 叠加层；不引入图形库。
- **自绘人物关系网**：纯 SVG 组织圈 + 人物点 + 关系箭头；布局是启发式 Euler 风格，不引入图形库。
- **无后端**：所有数据在浏览器本地；顶部「保存位置」可绑定本地 JSON，菜单仍可下载副本。

生产化路径：同一套领域模型可原样迁到 Tauri + SQLite；编辑器可替换为 TipTap/Lexical；持久化改为增量写入。

## 3. 目录结构

```
McKeeCreation/
├─ docs/technical-plan.md
├─ index.html
├─ package.json
├─ vite.config.ts
├─ tsconfig.json
└─ src/
   ├─ main.tsx / App.tsx / styles.css / styles-v04.css / styles-v05.css
   │  / styles-v06.css / styles-v07.css / styles-v08.css
   ├─ types.ts                 领域类型
   ├─ data/seed.ts             两本示例书的种子数据
   ├─ store/useStore.ts        Zustand store + 所有动作
   ├─ lib/
   │  ├─ selectors.ts          场景真序、支线标签、统计
   │  ├─ labels.ts             枚举中文标签与配色
   │  ├─ network.ts            组织/关系时间过滤、集合关系、关系网布局
   │  ├─ libraryFile.ts        序列化/下载、FSA 句柄、IDB、自动保存
   │  ├─ words.ts              字数统计
   │  └─ id.ts                 id 生成
   └─ components/
      ├─ Header.tsx            顶部导航、切书、保存位置/重置
      ├─ BookshelfView.tsx     书架
      ├─ Workbench.tsx         三栏：左树/章 + 文档编辑 + 参考窗
      ├─ WorkbenchTree.tsx     结构树：书总/卷总/四幕/场段/场景/文档节点
      ├─ ChapterTree.tsx       卷 → 章两级树
      ├─ DocumentEditor.tsx    正文/场景大纲/场景雏形/卷总大纲/书总大纲
      ├─ ContextPanes.tsx      按文档类型渲染两个只读参考窗
      ├─ PlotTimelineView.tsx  单条剧情时间轴 + 支线标签/图例 + 交汇
      ├─ SceneCard.tsx         场景信息卡 + 文档跳转
      ├─ SettingsView.tsx      人物、关系网、地点、时间线
      ├─ RelationshipNetwork.tsx 关系网 SVG + 时期 + inspector
      ├─ SaveControl.tsx       保存位置按钮/状态/菜单
      └─ ui.tsx                状态点、标签、空状态、进度条
```

## 4. 数据模型

以 `BookData` 为根，嵌套 `volumes`；所有场景都挂在某个卷内。全书只有一个主角，不再有 POV 字段；一个卷只有一条剧情线，支线只做场景标签。

```ts
BookData {
  id, title, subtitle, genre, targetWords
  protagonistId?: string               // 唯一主角；视角始终跟随
  bookOutline: string                  // 书总大纲：与各卷平级的文本
  volumes: VolumeData[]
  characters, locations, events, connections
  organizations: Organization[]        // 扁平组织，不存父子
  memberships: Membership[]            // 人物—组织，带卷区间
  characterRelations: CharacterRelation[] // 人物—人物，带方向与卷区间
}

VolumeData {
  id, title, order
  mainConflict: string                 // 本卷主角面对的主要矛盾
  volumeOutline: string                // 卷总大纲：与卷内各幕平级的文本
  acts: Act[]                          // 起承转合，直接属于卷
  sublines: LineData[]                 // 次要矛盾，只用于场景标签
  freeZone?: FreeZone                  // 四幕之外的幕级容器
  scenes: Scene[]                      // 全卷场景，容器字段指向场段/游离区
  chapters: Chapter[]                  // 成稿层：连续正文 + mappings
}

SceneOutlineVersion {
  id, name, text
  revision: number                      // 文本每次修改 +1；重命名不变
  createdAt, updatedAt
}

Scene {
  container: { type:'segment', segmentId } | { type:'free', freeZoneId }
  outlineVersions: SceneOutlineVersion[]
  activeOutlineVersionId: string
  draft: string
  draftBasedOnOutlineVersionId?: string
  draftBasedOnRevision?: number
  status: SceneStatus
  subActIds: string[]                   // 支线标签（多对多），没有 main 字段
  staleBody: boolean                    // 章正文的待复核
}
```

三类关系在类型上分开表达：**结构位置**（`container`，唯一）、**支线标签**（`subActIds`，多对多）、**交汇连接**（`connections`，独立边）。场景不因支线而复制；所有场景都属于本卷剧情。

### 4.1 人物关系网

```ts
Organization {
  id, name
  type: 'country' | 'government' | 'institution'
      | 'company' | 'association' | 'other'
  description
  // 没有 parentId；包含关系由成员集合自动推导
}

Membership {
  id, characterId, organizationId
  role
  fromVolumeId: string        // 必填
  toVolumeId?: string         // 含本卷；缺省 = 持续
  note
}

CharacterRelation {
  id, fromCharacterId, toCharacterId
  kind: 'family' | 'friend' | 'colleague' | 'superior'
      | 'rival' | 'lover' | 'mentor' | 'partner' | 'other'
  direction: 'one-way' | 'two-way'
  fromVolumeId, toVolumeId?
  note
}
```

- 组织是**扁平**的，没有父子树。系统按当前卷的成员集合推导：A 的成员集是 B 的真子集 → A 圈完全落在 B 圈内；部分重叠 → 两圈相交；无共享 → 两圈分离。
- 一个人物可有多条 `Membership`，落在多个圈的交集即表示兼属多组织。批量加入用于快速形成“大组织包含小组织”的成员数据。
- 时期粒度是卷：`fromOrder <= 当前卷 <= toOrder`（`to` 缺省表示持续）。切换时期只过滤显示，不删除历史；同一人物可在不同卷有分段归属。
- 关系方向：单向 `from → to`，双向两端都画箭头。`fromCharacterId !== toCharacterId`。

## 5. 关键算法

### 5.1 场景真序

`volumeSequence(volume)`：

1. 按 `起 → 承 → 转 → 合` 遍历卷内四幕；
2. 每个幕内按场段 `index`、场段内按 `sceneIds` 顺序展开；
3. 游离区按 `position` 插入（原型默认卷末，`position=999`）。

剧情线横轴、章节刻度和连接端点都从这一条序列取坐标。章不参与排序。剧情线另用 `plotSequence(volume)`：`volumeSequence` 去掉游离区场景，只保留四幕。

### 5.2 主线场景行 + 支线线程行

固定几何参数：`CELL_W=160`、`CELL_GAP=10`、`ROW_H=88`、`ARC_H=78`、`CHAPTER_H=42`、标签列约 170px。

- 行 0 = 主线场景行：每个场景只出现一次；背景是四幕幕带 + 场段分隔；场景块显示状态、标题、地点、支线标签（最多 2 个 + `+N`）。
- 行 1..n = 支线线程行：每条支线一条连续线，从起点到合落点；线上画起/承/转/合阶段带，每个被该支线标记的场景画一个标记点。**不复制场景块**。
- 早于主线开始的支线：`startBeforeMain=true`，线程左端与主线左端对齐；主线左端到回顾点/首个标记之间用虚线；`recallSceneId` 上画空心「回」标记。
- 支线合落点必须在四幕最后一场之前；`sublineThreads` 返回 `endAfterMainEnd` 供行标签软提示。
- 左侧标签列显示主线/支线行名、场数、幕数与「前史起」；点支线行标签高亮该线程及主线上的对应场景。
- **游离区不进入剧情线**：不画游离区带、场景、章刻度；支线标记/阶段也不使用游离区场景。

### 5.3 连接端点

`endpointPoint(type, id)`：

- `scene`：主线行，场景列中点；
- 主线 `act` / `segment`：主线行，场景列范围中点；
- 支线 `act`：该支线线程行，x 取该幕阶段带中点；
- 支线起幕若为前史：x 取前史起阶段带中点。

端点的 y 按所在行计算；连接以弧线跨行绘制。端点不在当前卷/四幕序列时不画线，在下方连接列表标「跨卷/跨层」。游离区相关连接不进入剧情线列表。SVG 使用三次贝塞尔曲线，颜色按连接类型，未兑现为虚线。

### 5.4 章-场景映射与字数

- 正文连续保存在 `Chapter.text`；映射保存在 `chapter.mappings`，字段为 `sceneId + coverage + note`。
- `coverage`：`full / partial / cross`，用于表达跨章与场景被切分。
- 场景字数：遍历本卷所有章，若一章映射了 N 个场景，则每个场景按章字数均摊；映射显式填了 `words` 时以 `words` 为准。界面统一标「≈」。
- 原型不做自动切章；工作台底部按目标字数给「低于/高于 20%」的提示。

### 5.5 待复核与统计口径

- 场景大纲是版本列表；`activeOutlineVersionId` 是当前选中版本。
- 雏形记录 `draftBasedOnOutlineVersionId` 与 `draftBasedOnRevision`。
- `isDraftStale(scene)` 派生：无雏形 → false；无依据/依据被删 → true；当前选中 ≠ 依据版本 → true；依据版本 revision 变了 → true。切回依据版本且 revision 未变会自动恢复。
- 编辑雏形会把它重新落到当前选中版本（更新依据 id/revision）；“标记已复核”只更新依据，不改雏形文本。
- 场景状态人工确认，四档：空白 / 大纲完成 / 雏形完成 / 正文完成。
- 全局统计按场景去重；支线标签可以多个，但场景只算一次。体检只看游离区未归属、支线合无交汇、空白卡场景等软提示。

### 5.6 关系网布局

`buildNetworkLayout(book, volumeId)` 是纯函数：

1. **取时期切片**：过滤当前卷有效的 `Membership` / `CharacterRelation`；没有有效成员的组织不画圈（但仍保留在组织列表/inspector 中）。
2. **成员集合关系**：`organizationSetRelations` 计算 contains / containedBy / equal / overlaps，inspector 直接展示。
3. **组织圈**：
   - 半径按成员数取基础值；有真包含关系的圈按 0.62 逐层收缩，保证子圈能放进父圈。
   - 初始按成员数从大到小环布，然后做约 320 次松弛：真包含拉向内、相交圈保持重叠、无共享圈互相排斥，并施加轻微向心引力，避免孤立组织被推到画布边缘。
   - 松弛后做一次**包含投影**：对每个真子集圈，在所有超集圈的约束内找离当前位置最近的可行中心；放不下才继续缩小半径。这样“圈中圈”在界面上是几何事实，而不只是集合摘要。
   - 画布 1000×680；React 端按实际内容外接框（含人物标签宽度）计算基准 `viewBox`，关系网 tab 内让 SVG 填满视口剩余高度，底部距视口 20px。
4. **人物点**：对每个人物在当前卷的成员组织集合，在网格上采样候选点；硬约束为“在所有成员圈内、在所有非成员圈外”，再按靠近交集、远离其他人物的距离评分。这样兼属多组织的人自然落在交集。视觉上主点 r=8（选中 10）、白描边 2.5，命中区 r=17；保持“命中圆 → 主点 → 选中环”的 DOM 顺序。
5. **关系箭头**：人物点之间的二次贝塞尔弧线，两端从点外缘回缩约 11 用户单位；单向一个终点箭头，双向两端箭头；同对人物多条关系自动错开弧度。marker 为 6×6 且 `markerUnits="userSpaceOnUse"`，普通线宽 1.15、选中 1.8，箭头不再随选中线宽放大。关系类型标签默认隐藏，悬停/选中显示。
6. **标签**：组织名在圈内按候选位置避让其它标签和人物点；人物名按右/左/上/下候选避让，减少重叠。
7. **变化摘要**：`networkChanges` 比较当前卷与上一卷的有效集合；新增按 `fromVolumeId === 当前卷` 取，结束取上一卷有效、当前卷失效的记录。界面默认显示前 6 条，可展开。
8. **视口交互**：缩放只改当前 `viewBox`，不重新布局；缩放范围 50%–400%，以鼠标为锚点。滚轮用原生 `{passive:false}` 监听，屏幕坐标经 `getScreenCTM().inverse()` 转 SVG 坐标。放大后可在 SVG 空白背景拖拽平移，`viewBox` 限制在基准范围内。右下工具条提供缩小/百分比/放大/适应；切换书/卷或基准外接框变化时自动适应。窄屏/矮屏回退为页面滚动，避免 inspector 被裁掉。

这是**启发式集合布局**，不承诺任意集合系统都能画出数学上完美的 Euler 图；极端冲突时人物落点会退化为最优近似并在图下方提示，不阻塞编辑。

### 5.7 结构删除与引用清理

- **场景删除**：统一走 `purgeSceneReferences`；从 `volume.scenes`、主线场段 `sceneIds`、支线幕 `sceneIds`、`freeZone.sceneIds` 删除；清理所有卷章 `mappings`、`book.connections` 的 scene 端点、`events.sceneId`，并把支线 `recallSceneId` 置空。最后一个游离场景删除后移除空 `freeZone`。
- **场段新增**：`addSegment(actId)` 在整本书主线幕中定位 act；`index = max + 1`，`title = 场段 N`，空 `sceneIds`。UI 只给主线幕入口，动作拒绝支线幕。
- **场段删除**：收集场段场景 → `purgeSceneReferences` → 删除场段 → 清理 segment 端点连接 → 重排剩余 `index` 并同步自动标题 `场段 N`。无场景场段可直接删。
- **卷删除**：
  - 至少保留一卷；
  - 收集卷内 scene/act/segment/chapter ID，删除卷后过滤 `book.connections` 的 act/segment/scene 端点；
  - `purgeSceneReferences` 清理事件/跨卷映射等；
  - 清除剩余场景 `subActIds` 中属于被删卷支线幕的标签；
  - 修复 `memberships` / `characterRelations`：起止都在被删卷则删除；起点为被删卷改到下一卷；终点为被删卷改到上一卷；没有相邻卷可映射则删除；
  - 选择回退：被删卷 activeDoc/chapter/scene 回退到相邻卷（优先原位置后一卷）；最后一章/卷大纲兜底；清 `selectedSceneId` 并关闭 drawer；
  - 不自动重命名已有卷标题；`order` 允许空洞，新卷用 `max(order)+1`。
- `addScene`/`addFreeScene` 通过全库 id 定位所属卷并同步 `activeVolumeId`，修复非当前卷新增场景落错卷的问题。

### 5.8 本地文件镜像保存

- 序列化仍为 `JSON.stringify(books, null, 2)`，只写 `books`，不含 UI 状态；`localStorage` 仍是启动数据源，文件只是额外镜像，不自动加载。
- `File System Access API`：
  - `showSaveFilePicker` 由「保存位置」或 Ctrl+S 的用户手势调用；
  - 成功后 `createWritable` 覆盖写；
  - 句柄存 IndexedDB（`mckee-fs` / `handles` / `save-target`），刷新后可恢复；
  - `queryPermission` 检查权限；`requestPermission` 只在用户手势内调用；自动保存不弹权限。
- 保存状态放在独立的非 persist 外部 store（`useSyncExternalStore`），状态机：
  `unsupported / unbound / ready / dirty / saving / saved / needs-permission / error`；只显示文件名，不显示绝对路径。
- 变化追踪：订阅 `useStore`，仅 `books` 引用变化记为 dirty；切换视图/选择文档不触发文件保存。
- 自动保存：`AUTO_SAVE_INTERVAL_MS = 600000`，仅当 dirty、已绑定、权限 granted 时写入；单飞 Promise 防止手动与定时并发写；写入期间产生的新修改保持 dirty，必要时排队一次交互保存。
- 手动保存：
  - Header 主按钮未绑定 → 打开 picker；已绑定 → 立即保存；不支持 API → 下载 JSON；
  - 菜单支持更换文件、立即保存、重新授权、断开绑定、下载副本；
  - 工作台根节点 `onKeyDownCapture` 处理 Ctrl/Cmd+S，阻止浏览器默认保存；只有工作台子树获得键盘事件时触发。
- 不支持 API / 权限丢失 / 文件被移动：状态明确提示，保留 localStorage 兜底；不自动下载、不自动请求权限。

## 6. 原型已实现

- 书架：两本示例书、新建书、切书、重置示例；JSON 下载在 Header 保存菜单里。
- 工作台三栏：左侧 `结构 / 章` 切换；中间是唯一文字编辑区；右侧本章映射 + 两个只读参考小窗。
- 结构树：书 → 书总大纲 + 各卷；卷 → 卷总大纲 + 四幕 + 游离区；幕 → 场段 → 场景 → [场景大纲, 场景雏形]。没有主线/支线层，支线只显示为场景标签；同一场景只出现一次。
- 结构增删：删除卷/场段/场景（原生 confirm）；场段可新增；场段/卷删除级联清理映射、支线标记、连接、事件；卷删除修复人物关系网时期区间；最后一卷禁止删除。
- 文档切换：场景雏形 → 卷总大纲 + 场景大纲；场景大纲 → 卷总大纲 + 书总大纲；正文 → 场景雏形 + 场景大纲；每个参考窗可「打开」跳到对应文档。
- 场景大纲多版本：同一场景可有多个 `SceneOutlineVersion`；大纲文档版本栏支持新增空版、复制当前、重命名、删除、切换；雏形文档可选“写作依据”版本。换版/改版只派生待复核，不覆盖雏形；编辑雏形或“标记已复核”才更新依据。
- 卷 → 章视图：卷可展开/收起，每卷带自己的 `+章`；点击章打开正文；不再需要卷下拉框。
- 剧情线：主线场景行（每个场景只出现一次）+ 每条支线一条线程行；线程从起点到合落点，起承转合阶段带 + 场景标记点；前史支线与主线左端对齐并用虚线/「回」标记表达；支线合落点早于主线最后一场；游离区不进入剧情线；点线程标签高亮，点标记打开场景卡。
- 场景卡：信息卡 + 文档跳转；状态、故事时间/地点/人物、支线标记、正文映射、交汇连接、上下移/删除；不再内嵌大纲/雏形编辑。
- 设定：单主角选择（设为主角）、配角、地点、时间线；人物与地点反查出场景数；事件关联场景与人物。
- Header 保存位置：绑定本地 JSON、状态徽标、保存菜单、下载回退；10 分钟自动镜像保存；工作台 Ctrl/Cmd+S 立即保存；句柄存 IndexedDB，刷新后可恢复（可能需要重新授权）。
- 设定 → 关系网：
  - 人物是点、组织是圈、人物关系是单向/双向箭头；不画归属连线，归属由“点落在圈里”表达。
  - 按卷切换时期；圈按成员集合自动嵌套/相交/分离；兼属多组织者落在交集。
  - 组织列表可新增组织、改名/改类型/写描述、删除（级联删除归属）；组织 inspector 显示成员、集合关系（完全包含/被包含/成员集相同/相交共享人数）。
  - 可添加/结束/删除组织归属与人物关系；可把当前组织成员批量加入另一个组织；归属和关系都带起止卷。
  - “本卷变化”摘要列出新增/结束的归属与关系，可展开；示例数据覆盖沈砚停职、复职，林栀离开日报，林父/艾琳退出港务局等跨卷变化。
  - 关系图区域自适应窗口，底部距视口 20px；滚轮以光标为锚点缩放 50%–400%，放大后可空白拖拽平移，右下 `− / 百分比 / ＋ / 适应` 工具条复位；窄屏/矮屏回退页面滚动。

## 7. 原型限制（有意留白）

1. **localStorage 持久化**：每次状态变更序列化整库；大文本长篇会变慢，正式版应换 IndexedDB/SQLite + 增量写入。文件 JSON 是额外镜像，不是启动数据源，也不会自动从文件恢复。
2. **纯 textarea 编辑**：无富文本、撤销栈、查找替换、拼写检查；正式版换 TipTap/Lexical。
3. **切章是建议不是操作**：没有“在光标处拆分章并迁移映射”的动作；跨章只能手动改覆盖程度。
4. **拖拽未做**：场景上下移用按钮；剧情线不做拖拽重排；树无虚拟滚动。
5. **自动保存无版本历史**：只有整库快照式持久化；正式版按章/场景做版本与差异。
6. **单主角固定**：原型没有 POV 切换；如果将来确实需要多视角，需要重新引入 POV 字段与视图，而不是在当前模型上打补丁。
7. **大纲无锚点**：书总/卷总大纲是单段多行文本，不设独立大纲页，也不保留段落锚点。
8. **剧情线边界**：游离区不进入剧情线；支线线程不复制场景块；支线合落点必须在主线最后一场之前（数据违反时行标签提示）。
9. **雏形不多版本**：场景大纲可多版，雏形仍是一份文本；不做雏形 diff/合并/自动改写。
10. **系列共享未实现**：数据结构未加 seriesId；正式版 v0.3 再做「链接/覆盖/分叉」。
11. **导出仅 JSON**：正文 Markdown/DOCX、剧情线 PNG/PDF 未做。
12. **关系网是启发式 Euler 布局**：支持滚轮缩放与空白拖拽平移；不做节点拖拽、小地图、缩放动画。不承诺任意集合系统都能完美嵌套/相交；极端冲突时保留近似落点并提示。时期粒度是卷，不做日期级时间或强度/自动抽取关系。
13. **本地文件镜像的限制**：仅 Chromium 系安全上下文支持静默写文件；浏览器不暴露绝对路径；刷新后权限可能由 granted 变 prompt；后台定时器可能被节流；关闭页面后不再写盘；无冲突检测、无文件历史、无自动导入。
14. **删除不可撤销**：卷/场段/场景确认后立即级联；人物关系网区间只覆盖被删卷的记录会丢失；不提供回收站。

## 8. 走向生产的顺序

1. **存储与编辑内核**：Tauri + SQLite（或 IndexedDB）+ 增量保存；TipTap/Lexical；按章/场景的撤销与版本。
2. **映射片段化**：在正文中记录场景片段起止，换取精确场景字数与精确章边界；仍不要求作者插入场景分隔符。
3. **切章操作**：在光标处拆分/合并章，自动重算映射覆盖程度。
4. **剧情线性能**：虚拟化列、增量布局；大卷（数百场景）下保持 60fps。
5. **设定与系列**：seriesId、共享/覆盖/分叉；伏笔与回收追踪。
6. **导入导出**：既有稿件导入、Markdown/DOCX 导出、剧情线导出。

## 9. 验证

```bash
cd D:\McKeeCreation
npm install
npm run build     # tsc --noEmit + vite build
npm run dev       # 打开 Vite 地址
```

手工走查（对应设计文档第八节）：

1. 打开工作台：左侧默认结构树；书 → 书总大纲 + 各卷；卷 → 卷总大纲 + 起承转合 + 游离区；没有主线/支线层。
2. 展开一个场景，点「场景雏形」：中间显示雏形；右栏小窗为「卷总大纲 + 场景大纲」；点「场景大纲」：右栏变为「卷总大纲 + 书总大纲」。
3. 点书总大纲 / 卷总大纲：中间直接进入文本编辑；没有独立大纲页。
4. 切到「章」：左侧是卷 → 章两级树；每卷带 `+章`；点章打开正文。
5. 正文模式下右侧映射两个场景；小窗显示场景雏形与场景大纲；点映射行只切换参考场景。
6. 场景卡打开「码头问话」：不再有文字编辑 tab；「打开场景大纲/雏形」按钮跳到工作台文档。
7. 剧情线看第一卷：主线场景行每个场景只出现一次；三条支线各一条线程行；记者林栀从前史起、与主线左端对齐，经过「回」标记后在主线中反复出现，合落在主线最后一场之前；游离区不出现。
8. 打开「码头问话」场景大纲：版本栏 V1/V2，当前 V2；切到 V1 再切回。打开场景雏形：显示“基于 V1 / 当前 V2”的待复核条；标记已复核后消失；切换版本会重新出现；编辑雏形按当前版本落定。新增空版/复制/重命名/删除版本；删到只剩一版时删除按钮禁用。
9. 设定页看主角：沈砚卡片显示「主角」；点击其他角色的「设为主角」可切换全书主角。
10. 设定 → 关系网，第一卷：8 个组织圈、7 个人物点；中国圈包含政府/旧警局/日报/工会；市政府圈跨中国边界且包含港务局；美国圈在港务局内、不在中国圈内；艾琳落在市政府/港务局/美国交集。
11. 关系网切第二卷：日报圈消失，旧警局不再含沈砚；“本卷变化”列出结束与新增（沈砚→周放·敌对）。切第三卷：沈砚回到旧警局，周放/林父/艾琳退出相应组织；展开变化可看到全部结束项。
12. 点人物高亮其圈与关系；点组织看成员与集合关系；点箭头看方向/区间。添加组织归位、批量把旧警局成员加入港务局后，港务局圈应包含旧警局；添加关系、结束于本卷后下一卷箭头消失；刷新后归属区间与关系仍在。
13. 关系网在桌面视口应铺满到距底部 20px；滚轮上滚放大、下滚缩小，缩放围绕光标；放大后可在空白处拖拽平移；右下“适应”回到 100%。窄屏/矮屏应整页滚动而不是裁掉 inspector。关系线明显细于人物点，箭头 marker 不再巨大。
14. 工作台删除：删除一个含场景的场段/中间卷，确认后树、章映射、支线标记、连接、事件与人物关系网无悬挂引用；刷新后仍保持；只剩一卷时删卷按钮禁用。
15. 文件保存：右上「保存位置」选择 JSON 后立即写入；编辑后工作台 Ctrl/Cmd+S 写入最新 books；10 分钟定时只写有变化的 books；刷新后文件名/权限状态正确；不支持 FSA 的浏览器主按钮回退为下载 JSON。
16. 顶部「下载 JSON 副本」应得到完整两本书数据；「重置示例」恢复种子。