# Artifact Space（产物空间）跨会话聚合展示多阶段交付方案

> 日期：2026-12-26  
> 状态：已完成（Phase 0–5 全量实施、非 UI 契约验证与可见 GUI 双语明暗视觉复核通过）  
> 关联架构文档：`specs/current/architecture/02-data.md` · `specs/current/architecture/07-panel.md` · `specs/current/architecture/17-code-work-agent-platform.md`

---

## Recall（需求与约束回溯）

### 用户原始要求
1. 「codex的space功能感觉挺好，能够把所有的生成的artifacts都聚合展示，我们如果要做应该怎么设计方案实习并测试？」
2. 「你自己决定方向吧，设计多个阶段交付方案」
3. 「开始实现」

### 自主拍板的产品方向与默认值
1. **一级主工作面 + 默认跨项目聚合**：将 **Space（产物空间）** 建设为与 `conversation`、`mission-board` 并列的一级主工作面（`primarySurface: "conversation" | "mission-board" | "space"`），默认聚合展示全部已注册项目的产物，并在顶栏提供一键切换「全部项目 / 当前项目 / 指定项目」。
2. **默认降噪策略**：
   - `work_artifact_deliver` 一次交付的 Office 产物（PPTX / DOCX / XLSX）将交互预览（`presentation@1` / `file-preview@1`）、可编辑原件下载附件与第 1 页封面缩略图合并为 **1 条主产物记录**，过滤 `validation_receipt` 与其余中间分页渲染图；
   - 浏览器/桌面自动截图独立归类为 `screenshot`，默认不在「全部交付」画廊刷屏，切换到「截图」分类标签即可随时浏览；
   - 会话分支（Fork）复制的历史产物标记 `is_fork_copy = 1`，默认隐藏避免重复，支持显式筛选查看；
   - 默认过滤已归档会话/任务的产物，提供「包含已归档」显式开关；永久排除 RSI（Recursive Self-Improvement，递归自进化）回放项目（`project.replay_run_id IS NOT NULL`）与已逻辑删除会话。
3. **一期策展范围**：提供 **Pin（置顶收藏）** + 智能多维分面（项目、品类、来源模式 Chat / Work / Mission / Task、全文搜索、视图切换、排序），不引入过度设计的自定义文件夹表。

### 验收指标
1. **单一事实来源（Single Source of Truth）**：不复制产物正文或附件字节，不建第二套内容接口；正文与字节继续走既有权威端点（`/session/:sessionID/interactive-artifact/:artifactID`、`POST /task/:taskID/artifact-read`、`/attachment/:projectID/:name`）。
2. **无损数据库演进（`OCV2` v28）**：新增 `artifact_space_entry`（轻量可重建索引表）、`artifact_space_pin`（用户置顶表）与 `artifact_space_fts`（FTS5，Full-Text Search 5，第五代全文检索虚表）；通过 `bun run check:database-migrations` 全链路重放与外键校验，支持存量历史产物自动回填及 `opencorvus db repair --rebuild-fts` 确定性重建。
3. **四类权威产物源统一聚合**：完整覆盖（1）`work_artifact_deliver` Office 交付合并项、（2）全部 20 种 `interactive_artifact`（含 `mcp-app@1`）、（3）`engine_artifact` 传输信封声明资源（`expert_output` / `browser_preview_evidence` / `frontend_research_brief`）、（4）助手生成的 `FilePart` 与工具文件/媒体附件。
4. **后端契约与实时推送**：`GET /space/artifacts`（复合游标分页 + 分面计数 + FTS5 中英文检索）、`GET /space/artifacts/:entryID`、`PATCH /space/artifacts/:entryID/pin` 全部通过 OpenAPI / SDK 同步校验（`api:routes-check` / `docs:check`），并通过既有 `/work-ledger/events` SSE（Server-Sent Events，服务端推送事件）流实时下发 `space.artifact-changed`（零轮询、零多余长连接）。
5. **前端画廊、检视器与双向闭环**：
   - 左侧栏新增与「首页」「任务看板」并列的「产物空间（Space）」导航项与 `?surface=space` URL（Uniform Resource Locator，统一资源定位符）深链刷新恢复；
   - 支持虚拟滚动网格/列表切换、封面懒加载缩略图、多维筛选与搜索、右侧可展开详情检视器（100% 复用 `InteractiveArtifactPart`、`ConversationArtifactInspector`、`OfficePreview`、`PreviewableImage`、`ArtifactResourceDownload`）；
   - 支持从 Space 一键**跳转回来源会话/任务并定位对应消息**、**引用到对话继续迭代**、**下载可编辑原件**、**置顶/取消置顶**，并在 Right Dock `Deliveries` 提供「在 Space 查看全部」跳转入口；
   - 全量中英文双语国际化（Internationalization，i18n：`zh-CN.json` 与 `en-US.json`），保持产物原始标题与文件名不翻译。
6. **测试与验收红线**：
   - 非 UI（User Interface，用户界面）覆盖聚焦的正向单元测试与服务端集成测试（禁止负向断言测试）；
   - 严禁新增、修改或运行任何 UI 自动化测试（含 Playwright 测试用例、DOM/组件渲染测试、快照与像素差异断言）；
   - UI 验收必须在真实开发模式（`http://localhost:<port>/ui`）下以可见 GUI（Graphical User Interface，图形用户界面）浏览器实测、截图并逐张人工视觉复核（覆盖浅/深色主题与中/英文）。

### 已读资料与全仓搜索证据
- 架构事实源：`specs/current/architecture/02-data.md`、`07-panel.md`、`17-code-work-agent-platform.md`
- 数据库与迁移：`packages/opencorvus/src/storage/{ddl.ts,schema.ts,derived-index.ts,schema-migration.ts,migrations/index.ts,migrations/rsi-receipts-v27.ts}`、`packages/opencorvus/script/check/database-migrations.ts`
- 权威产物写入与读取：`packages/opencorvus/src/interactive-artifact/{schema.ts,persist.ts,mcp-app.ts}`、`packages/opencorvus/src/session/{session.sql.ts,index.ts}`、`packages/opencorvus/src/engine/{engine.sql.ts,artifact-catalog-metadata.ts,persist.ts,store.ts}`、`packages/opencorvus/src/tool/{work-artifact.ts,publish-interactive-artifact.ts}`、`packages/opencorvus/src/work-artifact/presentation.delivery.ts`、`packages/opencorvus/src/conversation/turn-artifacts.ts`、`packages/opencorvus/src/task-artifact/{snapshot-catalog.ts,publish.ts}`、`packages/opencorvus/src/storage/attachment-store.ts`
- 路由、协议与实时流：`packages/opencorvus/src/server/{server.ts,openapi.ts,project-route-context.ts,routes/app.ts,routes/work-ledger.ts,routes/interactive-artifact.ts,routes/orchestrator-artifacts.ts}`、`packages/opencorvus/src/work-ledger/projection.ts`、`packages/transport-protocol/src/route-policy.ts`、`packages/sdk/js/script/build.ts`、`packages/opencorvus/script/check/routes.ts`
- Overlay 前端壳层与复用组件：`packages/overlay/src/App.tsx`（`components/App.tsx`）、`packages/overlay/src/app/{OverlayRoot.tsx,WorkspacePanels.tsx,navigation.ts,work-ledger-stream.ts}`、`packages/overlay/src/components/{ProjectDeliveries.tsx,ConversationTurnArtifactSummary.tsx,ConversationArtifactInspector.tsx,ScreenshotBrowserPanel.tsx,MissionBoard.tsx,work-ledger/views.tsx,work-ledger/navigation.tsx,right-dock/model.ts}`、`packages/overlay/src/services/{workspace-location.ts,right-dock-artifact.ts,interactive-artifact.ts}`
- 共享工作区基线核查：`git status --short` 存在并行任务的 187 处 `packages/overlay/` 改动与 1 个未跟踪测试文件（`CommandPalette.tsx`、`ProjectDeliveries.tsx`、`work-ledger/views.tsx`、`work-ledger/rows.tsx` 等），本任务严格保留全部无关改动并在提交时按精确文件/差异隔离。

---

## 一、整体架构与数据模型

### 1.1 分类体系（`ArtifactSpaceCategory`）
将全部 20 种交互产物渲染器、Office 交付物与多模态文件归一为 9 个清晰用户品类：

| 品类 ID | 涵盖范围 | 默认主画廊显示 |
| :--- | :--- | :---: |
| `document` | `document@1`、`.docx` Office 交付、Markdown / PDF / 文本文档预览 | 是 |
| `presentation` | `presentation@1`、`.pptx` Office 交付 | 是 |
| `spreadsheet` | `spreadsheet@1`、`table@1`、`.xlsx` Office 交付、CSV / TSV | 是 |
| `chart_dashboard` | `chart@1`、`dashboard@1`、`candlestick@1`、`diagram@1`、`timeline@1`、`network@1`、`tree@1`、`map@1` | 是 |
| `code_diff` | `code@1`、`diff@1`、`notebook@1`、`terminal@1`、源码文件 | 是 |
| `interactive_app` | `mcp-app@1`、可交互 HTML 页面/站点交付 | 是 |
| `media` | `media@1`、`model-3d@1`、助手生成图片/音频/视频 | 是 |
| `file` | ZIP 归档及其他未细分的交付文件 | 是 |
| `screenshot` | 浏览器/桌面控制自动截屏附件 | 否（切至「截图」标签可见） |

### 1.2 `OCV2` v28 数据库增量结构
新增文件 `packages/opencorvus/src/artifact-space/artifact-space.sql.ts` 与迁移 `packages/opencorvus/src/storage/migrations/artifact-space-v28.ts`：

1. **`artifact_space_entry`**（可重建索引表，不存正文 payload）：
   - 主键：`id TEXT PRIMARY KEY`（确定性身份：`ia:<sessionID>:<artifactID>` / `er:<taskID>:<artifactID>:<resourceIdx>` / `sf:<messageID>:<partOrHash>`）
   - 归属外键（全部 `ON DELETE CASCADE`）：`project_id` → `project(id)`、`session_id`（可空）→ `session(id)`、`task_id`（可空）→ `engine_task(id)`、`message_id`（可空）→ `message(id)`
   - 检索与展示元数据：`directory`、`owner_kind`（`chat | work | mission | task`）、`owner_id`、`owner_title`、`source_kind`（`work_office | interactive | task_resource | session_file`）、`category`、`renderer_or_mime`、`title`、`subtitle`、`byte_size`、`cover_url`、`source_download_json`、`locator_json`、`is_fork_copy`（0/1）、`search_text`、`time_created`、`time_updated`
   - 索引：
     - `artifact_space_entry_project_time_idx (project_id, time_created DESC, id DESC)`
     - `artifact_space_entry_category_time_idx (category, time_created DESC, id DESC)`
     - `artifact_space_entry_owner_idx (owner_kind, owner_id)`
     - `artifact_space_entry_session_idx (session_id)`
     - `artifact_space_entry_task_idx (task_id)`
     - `artifact_space_entry_message_idx (message_id)`
2. **`artifact_space_pin`**（权威用户置顶状态表，独立于索引重建）：
   - `entry_id TEXT PRIMARY KEY`、`project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE`、`time_pinned INTEGER NOT NULL`
   - 索引：`artifact_space_pin_project_idx (project_id, time_pinned DESC)`
   - 当 `artifact_space_entry` 因业务对象级联删除时，仅在正常业务删除触发器或查询 join 时过滤；`db repair --rebuild-fts` 重建 `artifact_space_entry` 期间保留 `artifact_space_pin` 中仍对应有效权威产物的置顶记录。
3. **`artifact_space_fts`**（在 `derived-index.ts` 注册为受管 FTS5 虚表）：
   - `CREATE VIRTUAL TABLE IF NOT EXISTS artifact_space_fts USING fts5(title, subtitle, owner_title, search_text, entry_id UNINDEXED, project_id UNINDEXED);`
   - 配套 `AFTER DELETE ON artifact_space_entry` 触发器清理过期 FTS 行；`populateArtifactSpaceFts(sqlite)` 先确定性对账补齐 `artifact_space_entry`，再重建 FTS5 索引（经 `memoryIndexTextV1` 支持中英文分词与 `sanitizeConversationSearchText` 脱敏）。

### 1.3 权威单写者挂接与去噪合并规则
- **交互产物与 Office 交付**：在 `Session.persistCompletedToolResult`（[session/index.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/index.ts)）、`publishInteractiveArtifact`、`mcp-app` 写入和 `copyMessageInteractiveArtifactsInTransaction` 的同一 SQLite 事务内调用 `ArtifactSpaceIndex.syncInteractiveArtifactInTransaction`。若所属 `tool_part_request` 为 `work_artifact_deliver`，直接读取本次结算附件中的可编辑源文档（`.pptx`/`.docx`/`.xlsx`）写入 `source_download_json`，取第 1 张 PNG 渲染图作为 `cover_url`，并标记 `source_kind = "work_office"`，跳过把本次工具的回执 JSON 与逐页 PNG 重复建为独立 `session_file` 行。
- **助手工具附件与 `FilePart`**：在 `Session.persistCompletedToolResult` 与 `writePartInTransaction` 中，对非 `work_artifact_deliver` 工具产出的真实文件附件以及助手消息的 `FilePart`，过滤 `validation_receipt` / 内部截断日志后入库 `session_file`；浏览器/桌面截图工具（`browser_*`、`computer_*`）产出的图片归入 `category = "screenshot"`。
- **Task / Mission 引擎交付物**：在 `EngineArtifact` 单写者（[engine/persist.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/engine/persist.ts)）写入 `engineArtifactUsesTransportEnvelope(kind)` 的信封时，同步提取 `payload.resources[]` 中每份 `TaskArtifactRef` 写入 `artifact_space_entry`（`source_kind = "task_resource"`，附带规范 `ArtifactReadLocator`）。
- **会话/任务标题同步**：查询列表时直接联表读取最新 `session.title` / `engine_task.title` / `time_archived` / `project.worktree`（同时以 `artifact_space_entry.owner_title` 支撑 FTS 检索），保证改名、归档、恢复即时反映在 Space 中，不出现陈旧标题。

---

## 二、后端接口与实时推送契约

### 2.1 共享传输协议（`packages/transport-protocol/src/artifact-space.ts`）
- `ArtifactSpaceCategory`、`ArtifactSpaceSourceKind`、`ArtifactSpaceOwnerKind`、`ArtifactSpaceSort`
- `ArtifactSpaceDownloadTarget`（支持 `attachment` URL 与 `task_artifact_resource` locator 两种权威下载目标）
- `ArtifactSpaceItem`：完整卡片元数据、权威定位符、封面缩略图 URL、原件下载目标、归属项目/会话/任务/消息信息、置顶状态、归档标记
- `ArtifactSpaceFacets`：总计、按品类计数、按项目计数、置顶计数、截图计数
- `ArtifactSpacePage`：`items`、`nextCursor`、`facets`
- `WorkLedgerEvent` 联合类型新增 `ArtifactSpaceChangedEvent`（`type: "space.artifact-changed"`）

### 2.2 HTTP 路由与权限边界
- 路由策略（同步更新 `packages/transport-protocol/src/route-policy.ts` 并通过 SDK 构建同步至 `packages/sdk/js/src/route-policy.ts`）：
  - `GET /space/artifacts`：列入 `PROJECT_DIRECTORY_BYPASS_PATHS`（全局聚合读，支持可选 `?directory=` 过滤）
  - `GET /space/artifacts/:entryID`：列入 `GLOBAL_MIXED_ROUTER_ROUTES`（精确单条读，校验未删除与项目存在）
  - `PATCH /space/artifacts/:entryID/pin`：列入 `PROJECT_IDENTITY_CONVERSATION_ROUTE_PATTERNS`（[project-route-context.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/server/project-route-context.ts)），要求项目目录身份且验证 `entry.project_id === Instance.project.id`，无需模型引导即可执行。
- 所有 SQL 访问严格封装在 `packages/opencorvus/src/artifact-space/` 服务内，`routes/space.ts` 严格满足 `api:routes-check` 静态规则。

---

## 三、多阶段交付计划与出口门禁

| 阶段 | 目标与交付物 | 必须通过的验证门禁 |
| :--- | :--- | :--- |
| **Phase 0** | 落盘本规格文档，更新 `specs/README.md` 与 `specs/records/2026-12/README.md` | `bun run check:architecture-index` |
| **Phase 1** | `OCV2` v28 迁移、`artifact-space.sql.ts`、`derived-index.ts` 注册、`packages/opencorvus/src/artifact-space/` 统一归一化/写入/回填/查询服务，挂接全量权威单写者 | `bun run check:database-migrations` + `bun test packages/opencorvus/test/artifact-space-index.test.ts` |
| **Phase 2** | `transport-protocol` Space 协议与事件、`route-policy.ts`、`routes/space.ts`、`/work-ledger/events` SSE 接入、OpenAPI & SDK 重新生成 | `bun test packages/opencorvus/test/server/artifact-space.test.ts` + `packages/transport-protocol/test/contract.test.ts` + `bun run api:routes-check` + `bun run docs:check` |
| **Phase 3** | Overlay `services/artifact-space.ts`、`workspace-location.ts` `?surface=space`、一级导航 `Space` 入口、`ArtifactSpace.tsx` 虚拟画廊 + 筛选搜索 + 复用详情检视器 + 完整中英文 i18n | `bun test packages/overlay/test/artifact-space-*.test.ts` + `bun run typecheck` + `bun run build:overlay` |
| **Phase 4** | Space → 来源会话/消息锚点精准跳转、引用到对话续聊、Right Dock `ProjectDeliveriesPanel` 接入「在 Space 查看全部」入口、更新 `02-data.md` 与 `07-panel.md` | `bun run typecheck` + `bun run check:architecture-index` + `bun run check:dead-code` |
| **Phase 5** | 启动真实开发服务（`http://localhost:<port>/ui`），以可见 GUI 浏览器（Windows Node.js Playwright `headless: false`）覆盖多类型真实产物生成、跨项目筛选、搜索、预览、跳转、双语与明暗主题截图并逐张人工视觉审查修复；按隔离原则分批提交并自动推送 | 全量非 UI checker 绿灯 + 全部人工视觉复核截图确认无缺陷 + 远端主线快进推送成功 |

---

## 四、风险与防护边界
1. **迁移兼容性**：`artifact_space_entry` 与 `artifact_space_pin` 加入 `ddl.ts` 的 `incrementalTables` 隔离 v1 基线；`populateArtifactSpaceFts` 显式判表存在以兼容历史升级中间态。
2. **大数据量性能**：前端列表态严格只渲染轻量封面缩略图与结构化元信息卡片，不挂载重型编辑器/图表实例；详情检视器按选中单条懒加载既有渲染器；后端全部走索引与复合游标分页。
3. **共享工作区保护**：`CommandPalette.tsx`、`ProjectDeliveries.tsx`、`work-ledger/views.tsx` 存在并行任务改动，修改前核对差异，仅追加最小增量代码并在提交时隔离本任务差异。

---

## 五、实测验证与视觉复核记录

### 5.1 自动化非 UI 门禁与单测结果
- `bun test --timeout=30000 packages/opencorvus/test/artifact-space-index.test.ts packages/opencorvus/test/server/artifact-space.test.ts packages/overlay/test/artifact-space-model.test.ts packages/transport-protocol/test/contract.test.ts`：全部通过（聚焦正向契约测试，覆盖多项目索引、`work_artifact_deliver` 合并去噪、截图分流、Task 交付物、分支副本与归档过滤、FTS5 确定性重建保留置顶、HTTP 分页/权限校验、`/work-ledger/events` SSE `space.artifact-changed` 推送及 URL 深链解析）。
- `bun run typecheck`：全仓 10 个 workspace 包 + `check:sdk-imports` + `check:ai-runtime` + `check:database-migrations`（v28 / 28 steps / 116 Drizzle mappings）+ `check:expert-squad-types` 全部通过。
- `bun run check:module-topology`：1950 模块，静态与动态环均为 0。
- `bun run api:routes-check` & `bun run docs:check`：路由静态规则、OpenAPI 477 ops 与中英文 API 参考同步校验通过。
- `bun run --cwd packages/overlay check:css-tokens`、`check:i18n`（2 locales, 5699 keys）、`build`（Vite + `check:renderer-surface`）全部通过。
- `bun run check:architecture-index` & `bun run check:dead-code`（knip 全仓 9 workspace）均通过。

### 5.2 真实可见 GUI 人工视觉复核与发现修复
在隔离真实服务（`http://127.0.0.1:<port>/ui`）中通过 Windows Node.js Playwright（`headless: false`）覆盖 **中文浅色（`zh-CN` / `light`）** 与 **英文深色（`en-US` / `dark`）** 两种环境共 8 组状态实测与逐张截图人工审查，发现并闭环修复了 5 处真实缺陷：
1. **封面缩略图 404**：`artifactSpaceThumbnailUrl` 原拼接 `?variant=thumbnail`，与服务端权威变体 `SCREENSHOT_BROWSER_THUMBNAIL_VARIANT`（`screenshot-browser-thumbnail`，360×240 WebP）不一致；修复为复用 `@opencorvus-ai/transport-protocol` 常量并改为响应式 `createEffect` 观察器后，PPTX 首页封面与图片缩略图均清晰呈现。
2. **项目下拉筛选显示 `[object Object]`**：替换 `ComboboxControl` 为与排序对齐的 `SelectControl<ProjectFilterOption>`，中文显示「全部项目」、英文显示「All projects」。
3. **详情检视器顶栏标题被挤压竖排**：重构 `.artifact-space-inspector__header` 为三行层次（首行完整宽度标题 + 展开/关闭窗口控件；次行分类/格式/项目/会话/时间元信息；末行打开来源对话/引用续聊/下载原件/置顶操作条）。
4. **画廊/列表切换无响应**：`ArtifactSpaceCard` 原使用 SolidJS 非响应式顶层 `if (props.layout === "list")`，改为 `<Show>` 后列表行视图即时切换且紧凑缩略图、置顶置顶排序与快捷操作正常对齐。
5. **来源会话跳转 404 根因**：`ownerKindFromSession` 原读取 `metadata.rightSidebarConversation`，与真实会话契约 `rightSidebarConversationExperience`（`metadata.conversation.experience`）不一致；统一改为调用 `@/chat/identity` 权威函数后，点击「Open source conversation」准确跳转回源会话并高亮定位至对应消息气泡。

### 5.3 第二轮广度与深度专项测试及加固
对全链路数据面、写路径、搜索分面、分页、SSE 刷新与前端交互开展二次深测并修复 8 处边界问题：
1. **软删除任务（`task.deleted`）全链路一致性**：在 `query.ts`（`list` / `get` / `setPin`）、`indexer.ts` 与 `backfill.ts` 补齐 `protocol_event` `task.deleted` 过滤，且在 `populateArtifactSpaceFtsSqlite` 重建索引时清理已失效/孤儿条目并保留有效置顶。
2. **Engine Artifact 更新资源对账**：`patchEngineArtifact` / `updateEngineArtifactsWhere` 变更或移除资源时实时清理过期 `task_resource` Space 条目并下发 `removed` 事件。
3. **单写者统一与会话分支 `work_office` 对齐**：将工具附件同步统一下沉至 `message-row-writers.ts` 的 `ToolPartOutcomeTable` 唯一写者（移除 `session/index.ts` 重复调用）；`syncInteractiveArtifactInTransaction` 在会话 Fork 拷贝期间自动从持久化工具记录回查 `work_artifact_deliver` 附件，实现实时分支拷贝与 `backfill.ts` 100% 一致。
4. **附件路径合法性收敛**：`indexer.ts` 与 `backfill.ts` 统一改用权威 `attachmentNameFromUrl` 校验 `/attachment/:projectID/:name`，拒绝越界或非规范路径。
5. **实时改名检索、分面作用域与分页校验**：在 FTS 分支补齐对最新联表 `live_owner_title` 的匹配；`projectID` 与 `directory` 冲突时返回空页；`facets.pinned` 与 `facets.projects` 严格对齐交付物/截图当前作用域；`sort=name` 游标分页缺少 `cursorName` 时返回 `400`。
6. **SSE 生命周期同步与请求合并**：`work-ledger-stream.ts` 在重连及会话/任务改名、归档、删除事件上触发刷新，并在 `ArtifactSpace.tsx` 中以 250ms 合并高频通知防止请求风暴。
7. **引用续聊竞态与检视器状态隔离**：`quoteArtifactSpaceItemInChat` 在切换回源会话后有界等待 Composer 桥接就绪并稳定写入引用文本；归档只读产物自动隐藏引用按钮；检视器内容按 `item.id` keyed 切换防状态残留并扩展常见文本类 MIME 预览；损坏的 `?entryID=` 深链自动自愈清理 URL；Right Dock「产物空间」跳转重置陈旧筛选与检视器选中态。
8. **扩展深测结果**：[artifact-space-index.test.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/test/artifact-space-index.test.ts)、[artifact-space.test.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/test/server/artifact-space.test.ts)、[artifact-space-model.test.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/test/artifact-space-model.test.ts) 与 [contract.test.ts](file:///d:/myhexin-local/opencorvus/packages/transport-protocol/test/contract.test.ts) 扩展至 **51 pass / 0 fail（1,374 assertions）**，并在可见 GUI 下完成项目筛选、中文检索、含已归档/分支副本开关、Markdown `FilePart` 检视、引用续聊自动填充输入框、Right Dock 交付物跳转预筛、外部 PATCH 实时 SSE 置顶刷新、损坏深链自愈与空筛选恢复共 8 组场景人工视觉复核通过。

### 5.4 第三轮对抗式广度与深度测试及加固
针对子代理（Subagent）、侧边会话（Side Chat）、全部 20 种交互产物 Schema、真实 Task 快照字节流读取与窄屏键盘交互开展第三轮专项深测并修复 5 处隐患：
1. **子代理与侧边会话权威根归属及精准回跳**：[indexer.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/artifact-space/indexer.ts)、[backfill.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/artifact-space/backfill.ts) 与 [query.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/artifact-space/query.ts) 沿 `parent_id` 与 `metadata.sideChat.sourceSessionID` 统一溯源至可导航根会话/任务（保留 `session_id` 作为精确产物定位符，`owner_id`/`owner_kind` 指向根会话或任务，联表 `os` 同步根会话改名、归档与软删除）；[artifact-space-actions.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/src/app/artifact-space-actions.ts) 点击子代理产物「查看来源对话」自动打开根对话并在右侧 Dock 联动展开对应 `成员会话` 抽屉（零 404）。
2. **全量交互渲染器严格 Schema 对齐与分类补全**：对照 [interactive-artifact/schema.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/interactive-artifact/schema.ts) 补齐 `file-preview@1` 按源文件 MIME/扩展名精准归类、`notebook@1` 首张媒体图片封面提取与单元格全文检索，以及 `diagram@1`/`chart@1`/`candlestick@1`/`timeline@1`/`network@1`/`tree@1`/`map@1`/`terminal@1` 的副标题与搜索文本提取。
3. **孤儿置顶回收**：`populateArtifactSpaceFtsSqlite` 在完成全量确定性对账后清理已不存在于 `artifact_space_entry` 的孤儿置顶行，防止长期运行后置顶表残留死数据，同时完整保留全部活跃置顶。
4. **`Escape` 键盘交互防误触**：[ArtifactSpace.tsx](file:///d:/myhexin-local/opencorvus/packages/overlay/src/components/ArtifactSpace.tsx) 使用 `isPlainEscapeKey` / `isImeKeyboardEvent` 并在焦点位于输入框、下拉菜单或嵌套弹窗内时放行，避免误关右侧检视器。
5. **第三轮测试与可见 GUI 复核**：4 套测试进一步扩展至 **54 pass / 0 fail（1,409 assertions）**，覆盖子代理/侧边会话全生命周期、真实落盘 `TaskArtifactSnapshot` 经 `POST /task/:taskID/artifact-read` 逐字节回读校验；在 `1100×760` 窄屏可见 GUI 下人工看图确认真实 Task CSV 表格预览、Notebook 封面图、`Escape` 输入框保护与关闭、子代理 Mermaid 流程图预览及回跳父对话联动右侧成员会话抽屉全部通过，且 **0 console/page errors**。

### 5.5 第四轮对抗式升级迁移、实时删除与规模分页深测及加固
针对存量 `OCV2 v27→v28` 真实升级路径、非 ASCII Unicode 排序游标、物理/软删除会话与局部 Part 删除的实时同步、大规模多页交互与浏览器真实下载开展第四轮深测并修复 5 处根因问题：
1. **非 ASCII Unicode `sort="name"` 游标与子串检索对齐**：SQLite 内置 `lower()` 仅转换 ASCII `A-Z`，原实现用 JS `.toLowerCase()` 生成游标与 `LIKE` 模板会导致含重音大写字母（如 `Évaluation Q4` / `Übersicht`）在分页时跳过或漏检；[query.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/artifact-space/query.ts) 改为直接透传 SQLite `lower(e.title) AS sort_name` 并统一 `asciiLower()`，实现 SQLite `ORDER BY` 与游标/子串条件的 100% 逐字符对齐。
2. **全路径删除实时 SSE 推送**：发现物理删除会话（[retention.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/task-api/retention.ts) `deleteSession` 默认路径）与任务软删除此前未向 Artifact Space 发送 `removed` 事件；在 `publishSessionDeletionInTransaction` 与 `appendTaskDeletedBoundaryInTransaction` 统一通过 `emitArtifactSpaceChangedAfterCommit` 派发事务提交后通知，覆盖物理删除、保留墓碑删除、侧边会话与任务删除全路径。
3. **`Session.removePart` 孤儿清理与 `Session.removeMessage` 实时通知**：在 [indexer.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/artifact-space/indexer.ts) 新增 `removeSessionFilePartInTransaction`（使用权威 `sessionFileSpaceEntryID(messageID, "${partID}:${url}")` 精准删除）与 `notifyRemovedForMessageInTransaction`，挂接至 [session/index.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/index.ts)，消除删除助手 `FilePart` 后的陈旧孤儿行并补齐消息删除实时推送。
4. **多页刷新窗口保护与失效检视器自动清理**：[ArtifactSpace.tsx](file:///d:/myhexin-local/opencorvus/packages/overlay/src/components/ArtifactSpace.tsx) 在 `reload(true)` 期间以 `Math.min(100, items().length)` 保持已加载页宽，防止用户点击「Load more」后置顶或收到后台 SSE 时被静默截断回 40 项；若当前选中产物不在最新页内则复核 `getArtifactSpaceEntry`，在 `ApiError(404)` 时自动关闭右侧幽灵检视器并清理 `?entryID=` URL。
5. **第四轮测试与可见 GUI 复核**：4 套非 UI 契约测试扩展至 **59 pass / 0 fail（1,454 assertions）**，覆盖真实内存 `OCV2 v27→v28` 存量库无损迁移与外键/FTS5 校验、非 ASCII Unicode `sort="name"` 分页与检索、`createMissionDraft` 真实 Mission 根及子会话归属、`Session.removePart`/`removeMessage` 清理与事务回滚 SSE 隔离、跨 2 项目 55 项大规模分页以及真实 `DELETE /session/:id` SSE 通知；在 `1360×860` 深色英文可见 GUI 下实测并人工复核 6 张截图，确认 45 项首屏 40 项与「Load more」展开至 45 项、置顶第 2 页条目后完整保留 45 项、`Meridian-Q4-IC-Deck.pptx` 与 `regional-revenue-q4.csv` 真实浏览器下载字节完整、外部物理 `DELETE /session/:id` 触发实时 SSE 自动关闭幽灵检视器与清理 URL、以及 Mission 产物精准回跳至 `Q4 Strategic Portfolio Mission` 并高亮目标产物卡片。
