# 麦基创作 生产化技术选型与迁移路线（v1.0）

## Context

**麦基创作**目前是验证领域模型的浏览器原型：Vite + React 19 + TypeScript + Zustand/Immer + 整库 localStorage；正文/大纲/雏形共用 textarea；保存是 10 分钟 JSON 镜像 + File System Access 句柄。领域模型（卷/幕/场段/场景/章映射/大纲版本/关系网时期）已验证，但存储、编辑内核、版本、备份、导入迁移仍是原型级。

已确认的产品方向：

- **Tauri 2 桌面**，单机、本地-first。
- **Windows 优先**。
- **Markdown/纯文本**，选择 CodeMirror 6。
- 首版不做云同步、账号、多人协作。
- 系统层可采用 Rust。

关键判断：**不能只给现有 Web 原型套一个 Tauri 壳。** 换桌面壳只解决文件路径与后台写盘；整库序列化、textarea、保存/历史/迁移仍必须重做。推荐路线是：保留 React UI 与领域概念，重建数据层、文档层和保存协调器。

> **命名说明**：产品名为「麦基创作」，英文名为 **McKee**。正式工程目录为 `D:\McKeeCreation`，npm 包名为 `mckee-creation`；`plotloom-v6` localStorage key 与 `.plotloom` SQLite 扩展名暂保留为原型迁移标识，待 SQLite/文件关联落地后统一更名。

## 候选技术对比

| 方案 | 组成 | 优点 | 代价 / 适用边界 |
|---|---|---|---|
| **A. Tauri 2 桌面（选定）** | React + Tauri 2 + Rust + SQLite + CodeMirror 6 | 小体积、原生文件路径/对话框/快捷键、后台保存可靠、SQLite 事务、离线隐私好 | 需要维护少量 Rust/原生构建；WebView2/IME 兼容需测试；富文本/DOCX 生态不如 Electron |
| B. Electron 桌面 | React + Electron + Node + better-sqlite3 + Drizzle + CodeMirror/TipTap | 全 TypeScript、迁移最快、Node 文件/打印/DOCX 生态成熟 | 安装包/内存/启动成本更大；需要主进程/preload/IPC 安全设计；仍不解决云同步 |
| C. PWA / Web | React + IndexedDB/Dexie 或 SQLite WASM + OPFS + FSA | 免安装、易分发；可作演示/伴随端 | 存储可能被清理、无绝对路径、关闭页面不能后台写、系统菜单/快捷键受限、跨浏览器差异 |
| D. Web + 云端 | React + Postgres/Supabase + 后端 API + 账号/同步 | 多设备、备份、未来协作 | 服务器/隐私/离线冲突/运维成本；非首版目标 |

**编辑器候选**：

- **CodeMirror 6（选定）**：Markdown/纯文本、大文档、查找替换、撤销、IME 友好；内容保持 string，迁移成本最低。
- **TipTap/ProseMirror**：WYSIWYG、插件生态丰富；内容 JSON/HTML，导出/版本迁移复杂，适合以后升级。
- **Lexical**：性能好，但生态和迁移资料少于 ProseMirror；需要富文本/协作时再评估。
- **Monaco**：代码编辑器，不适合小说正文；不推荐。

**结论**：选 **Tauri 2 + Rust/SQLite + CodeMirror 6**。若完全不能维护 Rust，才考虑 Electron 作为兜底；PWA 不作为长篇主存储；云端等确有同步/协作需求时再加。

## 一、推荐总栈

| 层 | 推荐 | 说明 |
|---|---|---|
| 桌面壳 | **Tauri 2** | 原生文件路径/对话框/快捷键/菜单；Windows 使用 WebView2 |
| UI | **React 19 + TypeScript + Vite** | 保留现有 UI/CSS 和领域概念 |
| 系统/数据 | **Rust + SQLite** | Rust 负责事务、级联、迁移、文件/备份、FTS |
| SQLite 驱动 | **rusqlite（bundled）+ rusqlite_migration** | 单机单用户，同步 API + `spawn_blocking` 足够；WAL/FTS5/backup 更可控。`sqlx` 是替代，不建议同时上 ORM |
| IPC | **tauri-specta / specta 生成 TypeScript 绑定** | Rust DTO 为源头；CI 校验 bindings 漂移；统一 `Result<T, AppError>` |
| 前端状态 | **Zustand 归一化 store**：library/UI/结构实体/文档元数据 | **文档正文不进 Zustand**；CodeMirror `DocumentSession` + LRU 缓存持有内容 |
| 文档编辑 | **CodeMirror 6 + Markdown** | 五类文档保持 string；Markdown 参考窗只读渲染 |
| 全文搜索 | **SQLite FTS5（trigram + LIKE 回退）** | 3 字以上 trigram；1–2 字回退；基准不达标再评估 jieba/Tantivy |
| 版本/备份 | `document_history` + SQLite 在线备份/VACUUM INTO | 自动保存与历史解耦，轮转备份与恢复入口 |
| 测试/质量 | **Vitest + Rust 单测 + Playwright + WebdriverIO/tauri-driver + ESLint/Prettier + rustfmt/clippy** | Rust 事务/迁移/导入单测；Web E2E + Windows 原生 E2E |
| 发布 | **Tauri Bundler + tauri-updater** | Windows NSIS/MSI、签名、WebView2 bootstrapper、自动更新 |

不引入：TanStack Query（v1 本地数据源不需要；云/搜索多数据源后再评估）、ORM、Redux、Electron、IndexedDB、每书一个文件、云同步。

## 二、目标架构

```text
React UI / CodeMirror / Markdown 参考窗 / 布局 Worker / 保存调度
  │ typed invoke + events（tauri-specta）
Tauri Commands（薄层，只做参数校验与调用）
  │
Rust Services：Library / Structure / Document / Settings / Search / Backup / Import
  │
Rust Repositories（手写 SQL，事务）
  │
SQLite（WAL）→ .plotloom 单书库文件
```

职责边界：

- **Rust**：打开/新建/另存书库、文件锁、SQLite 连接与迁移、结构级联与引用清理、文档保存/字数/历史、FTS、备份恢复、导入规范化、完整性检查。
- **TypeScript**：CodeMirror 编辑会话、撤销/IME/选区、UI 状态、只读派生选择器、关系网布局 Worker、保存 debounce/状态展示。
- 业务写操作不在前端重复实现；命令返回小而明确的 DTO。

### 前端状态

- `libraryStore`：最近书库、路径、保存状态、只读书库等。
- `bookStore`：当前书的**归一化**实体（volumes/acts/segments/scenes/chapters 等），以 id 索引；保存结构版本。
- `uiStore`：view、activeDoc、selectedSceneId、面板展开等。
- 文档正文不放在这三者里：`DocumentSession` 保存 CodeMirror `EditorState`、base revision、dirty；参考窗用 LRU `DocumentCache`。
- 删除 `useActiveBook/useActiveVolume`；改为 `useBookMeta/useVolumeStructure/useScene/useChapter/useDocumentMeta` 等细粒度 hooks。
- 结构命令返回受影响卷 `VolumeBundle` + 书摘要；文档保存只返回 `DocumentMeta`（revision/wordCount/updatedAt）。
- 保留现有 `selectors.ts` / `network.ts` 的纯算法，输入改为 `VolumeBundle`/签名快照，方便单测和 Worker。

## 三、SQLite 数据模型

### 3.1 唯一事实来源

| 事实 | 唯一来源 | 不再落库的派生 |
|---|---|---|
| 场景位置/顺序 | `scenes.container_type` + `segment_id`/`free_zone_id` + `order_index` | 各容器 `sceneIds` |
| 支线标签 | `scene_subline_tags` | `scene.subActIds`、支线 `act.sceneIds` |
| 章节映射 | `mappings` | `chapter.mappings` |
| 五类正文 | `documents(kind, owner_id)` | 嵌套 `text/draft/outline` |
| 当前大纲版本 | `scenes.active_outline_document_id` | `activeOutlineVersionId` |
| 雏形依据 | `scenes.draft_based_on_document_id` + revision | `draftBasedOn...` |
| 关系网时期 | memberships/character_relations 行 | 切卷过滤结果 |
| 连接端点 | `connections.from_type/from_id/to_type/to_id` | 端点解析结果 |

- 公开 id 继续使用字符串；新实体可用 ULID。
- 不把整本书/整卷 JSON 作为兼容列；旧 JSON 只存在于导入器。

### 3.2 核心表

```text
library_meta, schema_migrations
books(id, title, subtitle, genre, target_words, protagonist_character_id, ...)
documents(id, book_id, kind, owner_id, content, content_format, word_count,
          revision, content_hash, updated_at)
documents.kind: book_outline | volume_outline | scene_outline_version |
                scene_draft | chapter_text
scene_outline_versions(document_id PK, name, created_at, updated_at)
document_history(document_id, revision, content(zstd), hash, cause, created_at)

volumes(id, book_id, title, order_index, main_conflict, ...)
acts(id, volume_id, line_id?, kind, summary, ..., position)
lines(id, volume_id, ...)
line_acts(id, line_id, ...)
segments(id, act_id, position, title, beat, pace)
free_zones(id, volume_id UNIQUE, title, note, position)
scenes(id, volume_id, container_type, segment_id?, free_zone_id?, order_index,
       active_outline_document_id?, draft_based_on_document_id?,
       draft_based_on_revision?, status, stale_body, ...)
scene_characters(scene_id, character_id)
scene_subline_tags(scene_id, act_id, position)
chapters(id, volume_id, order_index, title, ...)
mappings(id, chapter_id, scene_id, coverage, note, words, position)

characters, locations, events, event_characters
organizations, memberships, character_relations, connections
```

- 单例文档唯一约束：`UNIQUE(kind, owner_id)`（book/volume/scene_draft/chapter_text）。
- 约束：容器类型与 segment/free_zone 二选一；文档指针外键 `SET NULL`；场景在容器内 `order_index` 唯一。
- 连接端点为多态，无普通外键；Rust service 统一校验/清理 + 完整性检查。
- 软删除/回收站：volumes/segments/scenes/chapters 加 `deleted_at`；查询按祖先可见性过滤；30 天后或手动清空再做级联硬删除与关系网区间修复。
- 保留当前 domain 语义：场景大纲多版本、雏形依据/修订、待复核、关系网卷区间。

### 3.3 PRAGMA / 索引 / FTS / 文件

- `journal_mode=WAL`、`foreign_keys=ON`、`busy_timeout=5000`、`synchronous=FULL`（首版安全优先）、`wal_autocheckpoint=1000`；关闭/Ctrl+S 时 `wal_checkpoint(TRUNCATE)`。
- 索引：卷/幕/场段/章顺序、场景容器+order、mapping 双向、scene_subline_tags(act_id)、memberships/relations 外键、connections 双端点、documents(kind,owner_id)。
- FTS5 外部内容表：`documents_fts(content, content='documents', content_rowid='rowid', tokenize='trigram')`；触发器同步。3 字以上中文走 trigram；1–2 字用 `LIKE '%q%'` 回退并限制条数；批量导入后 rebuild。打包前必须验证 bundled SQLite 含 FTS5/trigram，否则改 jieba 预分词/Tantivy。
- 文件格式：`.plotloom` 就是 SQLite；设置 `application_id`、`user_version`/`library_meta.format_version`；UTF-8 Markdown；无 UI 状态；v1 不加密。
- 单个书库文件（与当前书架模型一致）；不做每书一个文件。UI 偏好/最近书库用 `tauri-plugin-store`。
- 迁移：`rusqlite_migration` 嵌入 SQL，前向迁移 + 校验和。打开顺序：文件锁 → PRAGMA → 读版本 → 新版本则备份 → 事务迁移 → `foreign_key_check`/`quick_check`；失败保留备份。高于支持版本的文件拒绝打开。

## 四、保存、版本、备份

- **自动保存**：
  - CodeMirror 变更 → 标记 dirty → 按文档合并，trailing debounce 800–1200ms，maxWait 3–5s，同文档单飞。
  - `save_documents([{docId, baseRevision, content}])`；Rust 单事务更新 content/revision/word_count/hash/updated_at/FTS/所有者字数；revision 冲突返回 `Conflict`。
  - 结构编辑立即事务提交，不 debounce。
  - 前端状态：`opening/ready/dirty/saving/saved/error/read-only/locked/recovering`。
- **Ctrl/Cmd+S**：flush 编辑器 → 等保存队列 → 写手动快照 → `wal_checkpoint` → 显示 saved；快捷键只注册一处（系统菜单 + CodeMirror keymap 不重复）。
- **10 分钟**：只对内容哈希变化的文档写 `document_history`（逻辑快照），不是整库复制。
- **文件备份**：启动距上次 >24h、迁移前、导入前、恢复前、更新后首次启动、手动触发；目录 `书名.plotloom.backups/`，不可写则回退 `%LOCALAPPDATA%`；online backup/`VACUUM INTO` → 临时文件 → fsync → 原子 rename。
- **轮转**：7 个每日 + 4 个每周 + 3 个迁移前备份；超额删最旧。
- **恢复**：列出时间/大小/schema 版本 → 校验 app id/quick_check → 当前文件先备份 → 原子替换 → 重开。损坏文件保留诊断副本。
- **错误**：磁盘满停止自动保存并保留脏内容/提示导出；文件移动提示另存；只读锁显示横幅；网络盘/WAL 警告，v1 只建议本地 NTFS。
- **多开**：Tauri 单实例 + `fs4` 文件锁；锁失败只读；v1 单窗口；外部修改靠锁 + revision 检测，不做合并。
- **导入迁移**：
  - 支持旧 `localStorage plotloom-v6`、FSA 导出的 raw `BookData[]`、其他 `.plotloom`。
  - **Web 浏览器与 Tauri 不同 origin，桌面不能直接读取浏览器 localStorage**：用户先从当前 Web 原型「下载 JSON」，再导入桌面。
  - 导入流程：识别格式 → dry-run（数量、修复/丢弃引用）→ 用户确认 → 迁移前备份 → 单事务写入 → rebuild FTS → 完整性检查。
  - 规范化：容器优先于 sceneIds；主幕无场段但有 sceneIds 时创建合成场段；支线标签合并两套旧字段；缺失容器场景进入“导入·未归档”游离区；无效映射/连接/时期丢弃并报告；保留旧 id。
- 不再使用浏览器 FSA/IndexedDB 句柄作为主保存路径；真实路径由 Tauri 项目文件承担。

## 五、编辑器与文档服务

- **CodeMirror 6**：`@codemirror/state/view/commands/search/lang-markdown`；行折行、Markdown 高亮、自绘选区、查找替换、撤销、IME。
- 五类文档统一 `DocumentRecord`/`DocumentService`：
  - `book_outline`、`volume_outline`、`chapter_text`、`scene_outline`（每个版本一条）、`scene_draft`。
  - 按 docId 或 `(kind, ownerId)` 加载；保存统一 revision/字数/历史/FTS。
- `DocumentSession` 持有 CodeMirror state、base revision、dirty、保存调度；LRU 保留最近 3–5 个文档的撤销历史。
- 当前文档内容不逐键进 Zustand；切换文档/失焦/关闭前 flush。
- 参考窗：Markdown 只读渲染（`markdown-it`，`html:false`）；后续如允许 HTML 再加 sanitize。
- 字数：CM 300ms 防抖估算；Rust 保存时权威计算（非空白字符数）并缓存。
- 场景大纲多版本、雏形依据/待复核语义保留；编辑器不猜 active version。
- 文档内搜索用 CodeMirror search；全局搜索走 FTS，返回 doc/owner/offset 后跳转并选中。
- 暂不做富文本；若以后需要 WYSIWYG，再评估 TipTap/Lexical，并在 documents 上加 content_format 版本迁移。

## 六、性能设计

- 打开书库只查 `LibraryOverview`；打开书查 `BookOverview`；仅加载当前卷 `VolumeBundle`；其他卷展开时再加载；文档正文按需加载。
- 树用虚拟列表（`@tanstack/react-virtual`），默认只展开当前卷/活动路径；行组件按 id 订阅。
- 剧情线水平 + 垂直虚拟化，只渲染可视列及邻近连接；`sublineThreads/plotSequence` 按卷 revision memo。
- 统计：`documents.word_count` 权威；章/卷/书用索引聚合；场景估算字数按卷 mapping 与章字数 memo。
- 关系网：`buildNetworkLayout` 保留纯函数并移入 Web Worker；按“书 + 时期卷 + 成员/关系签名”缓存；丢弃过期请求。
- 搜索：Rust FTS，前端 150–250ms 防抖 + 取消。
- 保存：只传变化文档全文；IPC 压力大再评估 delta。
- 目标基准（100 万字/约 1000 场景/300 章）：打开书 <300ms、切卷 <100ms、按键 <16ms、自动保存 <100ms、FTS <100ms、内存 <300MB；CI nightly 合成大库基准。

## 七、测试与发布

- **Rust**：迁移、导入规范化、字数、级联、关系网区间修复、连接清理、FTS（1/2/3 字中文）、备份轮转、锁/只读/磁盘满、`foreign_key_check`；`tempfile` 临时库 + `insta` 快照。
- **TS**：Vitest + Testing Library：保存调度（fake timers）、DocumentService、selectors、network 不变量、Markdown 渲染、订阅粒度。
- **E2E**：Playwright 在 Web 模式用 FixtureGateway 做 UI smoke；打包后的 Windows 应用用 **WebdriverIO + tauri-driver** 跑原生流程（新建/打开/输入/自动保存/重开/Ctrl+S/导入/恢复/锁只读）。
- **迁移 golden**：旧 `plotloom-v6` 与 raw JSON fixtures → Rust 导入 → 稳定排序快照；旧 schema → 最新迁移 → 语义快照。
- **CI**（GitHub Actions Windows）：`npm ci`、typecheck、Vitest、`cargo fmt --check`、clippy、cargo test、bindings 漂移检查、`tauri build`。
- **发布**：Windows 10/11 x64；NSIS 主包，MSI 可选；`.plotloom` 文件关联；WebView2 evergreen；Authenticode 签名、tauri-updater + minisign，密钥入 CI secret；日志本地滚动，无遥测。

## 八、迁移里程碑（风险排序）

| 阶段 | 内容 | 出口 |
|---|---|---|
| M0 基线（1–2 周） | 加 Vitest/测试夹具；抽出 Gateway 接口；保留 Web 原型；保留迁移 JSON 导出 | 纯函数/现有 smoke 有回归保护 |
| M1 数据地基（2–3 周） | Tauri 壳、`.plotloom` schema、迁移、文件锁、导入 dry-run、SQLite 只读加载书架/工作台/剧情线/设定 | 旧 JSON 可导入；视图从 SQLite 读出；备份可恢复 |
| M2 持久化核心（2 周） | DocumentService、增量保存、Ctrl+S、10 分钟历史、备份轮转、错误状态；先接 textarea | 五类文档编辑后关闭重开不丢；恢复演练通过 |
| M3 结构命令（3–4 周） | store 动作移植到 Rust（卷/场段/场景/章/映射/版本/连接/设定/时期）；删 persist；归一化 store；移除整书 hook | 现有 Playwright 流程等价；级联/时期集成测试通过 |
| M4 编辑器与性能（2–3 周） | CodeMirror 6、Markdown 参考窗、FTS、树/剧情线虚拟化、关系网 Worker + 缓存、按卷/文档加载 | 100 万字基准达标；中文 IME 测试通过 |
| M5 生产缺口（2 周） | 历史 UI/恢复、回收站、导入导出、只读/锁/诊断 UX、崩溃恢复 | 故障注入通过；恢复演练通过 |
| M6 Windows 发布（1–2 周） | NSIS/MSI、签名、更新、文件关联、单实例、CI/E2E、文档 | 签名安装包 + 1.0.0→1.0.1 更新/迁移成功 |

单人约 13–18 周，留 20% 风险缓冲。最小可发布门禁：M0–M4 + M6；`document_history` 与备份必须在 M2 完成。

**保留**：`selectors.ts` 的场景真序/支线线程/统计算法，`network.ts` 的时期过滤/集合关系/布局，`labels.ts`、`words.ts`、CSS 与树/时间线/场景卡/关系网视图结构，`seed.ts` 作为 fixture。

**重写/删除**：`useStore.ts` 的动作与 persist（业务逻辑迁 Rust，前端只留缓存/UI）；`libraryFile.ts`（FSA/句柄/定时器删除，Web 仅保留测试适配器）；`DocumentEditor.tsx` 的 textarea；全部 `useActiveBook` 订阅；`SaveControl` 改为书库/保存/备份状态入口。

## 九、明确不做与风险

**暂不做**：云同步/协作/账号；移动端；macOS/Linux 首发；富文本对象/图片；多窗口；DOCX/PDF 导入导出；系列共享；POV；自动切章；数据库加密；网络盘/UNC 可写支持；外部修改合并；插件系统；遥测。

**主要风险与对策**：

| 风险 | 对策 |
|---|---|
| Rust/Tauri 维护成本 | 控制 Rust 只做数据/文件/事务；DTO 生成 TS；若完全不能维护 Rust，改 Electron 方案 |
| WebView2/IME | Windows 10/11 目标机实测；bootstrapper；CodeMirror composition 测试 |
| 自动保存/迁移丢数据 | WAL + FULL、事务、手动快照、迁移前备份、恢复演练；绝不双写 |
| WAL/文件语义 | 项目文件放本地 NTFS；备份用 SQLite backup/VACUUM INTO；Ctrl+S/退出 checkpoint；不建议 OneDrive 实时同步活跃库 |
| 旧 JSON 畸形/重复 | 唯一事实来源、dry-run 报告、golden fixture、合成“未归档”容器 |
| 中文 FTS | 3 字以上 trigram + 1–2 字 LIKE 回退；基准不达标改 jieba/Tantivy；验证 bundled FTS5 |
| 关系网布局阻塞 UI | Worker + 签名缓存 + 取消过期请求 |
| 单库损坏影响全部书 | 每日/迁移前备份、quick_check、保留损坏诊断副本、“导出单本”后续 |
| 签名/更新/SmartScreen | 尽早准备证书；更新密钥入 CI secret；签名验证测试 |
| 范围膨胀 | v1 只做数据安全、结构/文档编辑、搜索和 Windows 发布；不同时做富文本/云同步/DOCX |

## 十、最终建议

- **技术选择**：Tauri 2 + React/TS + Rust（rusqlite）+ SQLite `.plotloom` + CodeMirror 6 + Zustand 归一化缓存 + tauri-specta；Windows 优先，单机本地。
- **不选的路线**：Electron 仅在不能维护 Rust 时兜底；PWA 只做演示/伴随端；云同步/协作等有明确需求再做。
- **首要任务不是换壳**，而是把整库 localStorage 改为事务化 SQLite、把 textarea 改为 CodeMirror、把 10 分钟 JSON 覆盖改为增量保存 + 历史 + 备份 + 可恢复导入。
- **实施顺序**：先 JSON 导入/迁移与 Repository 边界，再 Tauri/SQLite，再结构命令/文档持久化，最后编辑器、搜索、性能与 Windows 发布。