# OpenCorvus Harness 第六轮 Astra 实机深度测试（Slices Q–T，46 项实证缺陷 / 44 项独立根因）与源码根因优化方案

> **日期**：2026-12-26  
> **状态**：已完成（Round 6 全四路隔离实机取证 + 38 项零冲突独立根因优化 + 全量自动化契约/静态门禁 + 隔离端口 `17895` 可见有头 Chromium 逐图视觉复验全部通过，6 项并行脏文件/低风险项清晰归档延后）  
> **实机取证基线**：`3eff1f919` → `7d7f81612`（覆盖前五轮未深测的干净高复杂度子系统：文件与工作区搜索替换 / 会话导出与附件 / 持续目标与收件箱 / 边缘与速记路由 / Orchestrator 任务与产物控制 / 权限规则与 Hook / 专家团归档与 Mission Skill / 项目身份与渠道契约 / 右侧专业工作台全链路 / 用量、能力引用、演示、持续目标与高频二级表面）  
> **执行引擎**：主协调器架构裁决与人工逐图复核 + 4 路独立只读 **Astra**（OpenAI Codex CLI `0.177.0`，`gpt-6.3-astra`，`model_reasoning_effort = "xhigh"`）隔离实机深测（独立端口 `17891`–`17894`，完全隔离 `OPENCORVUS_HOME`，共执行 **1,522+ 次 HTTP / WS / SSE / ZIP / SQLite / Bun 实机探针 + 5 次真实冷重启 + 348 张可见有头 Chromium 截图**，零仓内写入、零残留进程与端口、零凭据泄露）

---

## Recall（原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 四路 Astra 实机深测总览与并发隔离裁决
| 切片 | 端口 | 模式 | 覆盖范围 | 新确证缺陷 | 跨切片合并 / 并行脏文件延后 | 本轮直接零冲突根治 |
| --- | --- | --- | --- | ---: | --- | --- |
| **Slice Q** | `17891` | 无头实机（749 次 HTTP / 454 帧 SSE / 3 次冷重启） | 文件与搜索、导出与附件、持续目标与收件箱、速记与边缘路由 | 12（0 P1 / 7 P2 / 5 P3） | `Q-11`（全局 OpenAPI 注入项目目录错误需协调全仓 OpenAPI 文档基线，先核查影响再决定或延后） | **`Q-01`..`Q-10`, `Q-12`**（11 项：7 P2 / 4 P3，其中 `Q-01` 同源根治 `S-02`，`Q-02` 同源根治 `R-10`） |
| **Slice R** | `17892` | 无头实机（773 次探针 / 2 次冷重启） | Orchestrator 任务与产物、权限与 Hook、专家团 ZIP 归档与 Mission Skill、项目身份与渠道契约 | 16（2 P1 / 9 P2 / 5 P3） | 0 项冲突（`R-04`/`R-08` 路由层精确返回命名错误 409/404/400，零触碰并行脏 `error-handler.ts`；`R-11` 仅修 `hooks/matcher.ts` 与 `config/schema.ts`，零触碰并行脏 `hooks/index.ts`） | **`R-01`..`R-16`**（全部 16 项：**2 P1** / 9 P2 / 5 P3） |
| **Slice S** | `17893` | Node.js 可见 Chromium（175 屏，双语明暗双视口） | 右侧工作台：文件树、代码与 Markdown 编辑器、全局搜替、Git 审阅/块暂存/储藏、富文件预览与分屏 | 10（1 P1 / 7 P2 / 2 P3） | `S-08`, `S-09`（`TableArtifact.tsx` 与 `workspace.03a-editor-preview.css` 当前为并行任务脏文件，严格避让延后）；`S-10`（依赖 `i18n` 文案表达，先聚焦核心功能缺陷） | **`S-01`, `S-02`（同 `Q-01`）, `S-03`, `S-04`, `S-05`, `S-06`, `S-07`**（7 项：**1 P1** / 6 P2） |
| **Slice T** | `17894` | Node.js 可见 Chromium（173 屏，双语明暗双视口） | 持续目标、多步任务、专家团/技能/对话能力引用、权限/用量图表/更新日志、演示帮助与快捷键 | 8（1 P1 / 4 P2 / 3 P3） | `T-06`, `T-08`（文案/导航命名调整，避免引入与并行任务 `en-US.json`/`zh-CN.json` 不必要摩擦，留作后续文案收口或仅对干净源 `T-07` 修复） | **`T-01`, `T-02`, `T-03`, `T-04`, `T-05`, `T-07`**（6 项：**1 P1** / 4 P2 / 1 P3） |
| **合计** | — | 4 路隔离实测，**1,522+ 探针 + 348 屏可见截图** | 覆盖全部剩余核心与高频工作台子系统 | **46 项（44 项独立根因：4 P1 / 25 P2 / 15 P3）** | 6 项（并行脏文件 `S-08`/`S-09` 及低风险文案/全局 OpenAPI 项 `Q-11`/`S-10`/`T-06`/`T-08`） | **本轮直接零冲突根治 38 项独立根因（4 P1 / 24 P2 / 10 P3）** |

### 3. 横向共性问题审计结论（遵循 `AGENTS.md` 第一节）
- **文件检索与范围契约分裂（`Q-01` + `S-01` + `S-02` + `S-03`，P1+P2）**：Slice Q 与 Slice S 两条独立链路同时暴露了搜索层两大结构性缺陷：① Ripgrep 在空工作区或合法 glob 命中零候选时以退出码 `2` 返回 `No files were searched`，后端 [ripgrep.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/file/ripgrep.ts) 将其抛成 HTTP 500；② 资源管理器「在此文件夹中查找」把字面目录 `lab[1]` / `docs,lab1` 拼成 `--glob` 字符串且不清理旧 `excludeGlob`，导致 `[1]` 被解释成字符类静默改写兄弟目录 `lab1`。统一由 `/find` 与 `/file/replace-plan` 接收独立字面 `path` 参数（后端严格校验项目内目录并复用 `hostCandidates` 校验空候选集），一次根治四项缺陷。
- **跨路由标识符校验缺失与领域错误退化为 500（`Q-02` + `R-03` + `R-04` + `R-08` + `R-10`，5×P2）**：多组路由仅校验非空字符串，将规范 ID 解析推迟到存储层 `ZodError` 或在归档消息重放/归档新输入/产物越界读取时抛出裸 `Error`，落入通用 500。在边界统一使用 `Identifier.schema("session"|"task")`、区分幂等回执与执行唤醒、并把领域异常显式映射为结构化 409 / 404 / 400。
- **响应式副作用订阅自触发回路（`T-01`，P1）**：[hud-readings.tsx](file:///d:/myhexin-local/opencorvus/packages/overlay/src/components/hud-readings.tsx) 的失效刷新 `createEffect` 同步读取了 `globalToday()` 信号，每次日用量响应调用 `publishDailyUsageReading` 立即再次触发同一副作用，造成每秒 ~78 次无限请求风暴。由 [usage.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/src/services/usage.ts) 单点维护去重与版本消费并用 `untrack` 隔离读取。

### 4. 硬约束与共享工作区边界
- **并发脏文件严格避让**：当前工作区存在并行任务正在修改 `packages/opencorvus/src/server/error-handler.ts`、`hooks/index.ts`、`continuous-goal/store.ts`、`cli/**`、`session/prompt/parts.ts`、`usage/session-stats.ts`，以及 `packages/overlay/src/components/interactive-artifact/TableArtifact.tsx`、`styles/surfaces/workspace.03a-editor-preview.css`、`FileEditorPane.tsx`、`FileExplorerPanel.{tsx,mutations.ts}`、`WorkspaceTablePreview.tsx`、`i18n/{en-US,zh-CN}.json` 等 36 个文件。**本轮严禁修改上述任何脏文件**（除 `specs/README.md` 与 `specs/records/2026-12/README.md` 采用精确单行 hunk 暂存）。
- **单一事实来源与零降级**：禁止 fallback（后备路径）、兼容层、双读写、显式 `any` 或 TypeScript 抑制注释；零数据库 schema 变更；模块循环 `0/0/0`、包循环 `0`、Knip 生产死代码 `0`。
- **测试与视觉验收红线**：
  - 后端非 UI 改动配聚焦**正向契约测试**（新建 `packages/opencorvus/test/harness-round6-astra-remediation.test.ts`），前端非 UI 逻辑配纯函数正向契约测试（新建 `packages/overlay/test/harness-round6-ui-contracts.test.ts`），严禁负向测试、严禁运行或新增任何 UI 自动化测试。
  - 前端改动后重建 `packages/overlay/dist-vite`，在隔离端口 **`17895`** 启动源码服务 + **Node.js 可见有头 Chromium（`headless: false`）** 实机复验，并由主协调器通过 `read_file` 人工逐图视觉复核所有关键修复截图。

### 5. 已读源码与人工视觉复核证据基线
- **人工逐张视觉复核的关键现场截图（9 张）**：
  - Slice S：`168-scope-proof.png`（`S-01` P1 兄弟目录 `lab1` 被误改写）、`30-query.png`（`S-04` 280px 窄栏搜索输入框缩成 0px）、`90-dirty-select.png`（`S-05` 复制与还原按钮重叠）、`26-invisible.png`（`S-06` Markdown 分栏 Ctrl+F 压扁源码至 0px）、`140-no-session-nav.png`（`S-07` 无会话下 JSON 树展开却跳过子项）、`114-filtered-split.png`（`S-08` 分屏表格 0px 高，归档延后）。
  - Slice T：`106-invalid-turn.png`（`T-02` 负号 `-` 显示 No limit 且可创建）、`64-selected.png`（`T-04` 显式禁用 `astra-review` 仍可选中）、`132-pagechanged.png`（`T-05` 帮助层打开时下层幻灯片翻到 `2/2`）。
- **已读核心源码**：`mission-skill/runtime.ts`、`util/bounded-zip.ts`、`file/{ripgrep,replace-plan}.ts`、`server/routes/{file,task-event-stream}.ts`、`quicknote/{text-processor,service}.ts`、`task-api/messages.ts`、`artifact-catalog/read.ts`、`overlay/src/components/{hud-readings,ContinuousGoalControl,ContinuousGoalControl.budgets,FileEditorPane.header}.tsx`、`overlay/src/services/{usage,composer-expert-squad-catalog}.ts`、`overlay/src/components/interactive-artifact/{TreeArtifact,PresentationArtifact}.tsx`。

---

## 详细根因修复方案（单一事实来源）

### 阶段一：核心后端、安全授权、归档完整性、搜索/替换与协议一致性（27 项独立根因，全部干净文件）

| 缺陷 ID | 严重度 | 单一事实来源根治设计 | 目标文件 |
| --- | --- | --- | --- |
| **`R-01`** | **P1** | `mission-skill/runtime.ts`：`resolve` 接受并传递 `skillPolicy`（来自 `config.skill_policy`，若调用方未传则读取 `Config.get()` 或透传 `input.config.skill_policy`）至 `skillDisabledReason`，使被全局 `deny` 的 Mission Skill 始终被拒且 `harnessGrants` 仅授予 `discover` 而非 `discover_execute`。 | `packages/opencorvus/src/mission-skill/runtime.ts`（及全部 `MissionSkillRuntime.resolve` 调用点核查） |
| **`R-02`** | **P1** | `util/bounded-zip.ts`：`readZipEntryBounded` 调用 `entry.getData` 时显式开启 `checkSignature: true` 启用 ZIP 条目 CRC-32 完整性校验，确保损坏归档在提取阶段即失败并由 `package-archive-input.ts` 返回结构化 400。 | `packages/opencorvus/src/util/bounded-zip.ts`, `packages/opencorvus/src/expert-squad/package-archive-input.ts` |
| **`S-01`（后端）+ `Q-01`/`S-02`** | **P1 + P2** | ① `file/ripgrep.ts` + `file/replace-plan.ts` + `server/routes/file.ts`：为 `HostQuery`、`GET /find` 与 `POST /file/replace-plan` 新增独立字面目录范围参数 `path?: string`（通过 `File` 项目路径边界严格校验为项目内相对目录，按字面路径段限定搜索与替换候选，彻底与 `--glob` 解耦）。② `ripgrep.ts:searchHost` 遇到非语法类 `code === 2` 时，复用 `hostCandidates` 校验候选集；若候选集为空则合法返回 `[]`，非空或真实读取错误继续上抛。 | `packages/opencorvus/src/file/ripgrep.ts`, `packages/opencorvus/src/file/replace-plan.ts`, `packages/opencorvus/src/server/routes/file.ts` |
| **`Q-02` + `R-10`** | **P2** | `server/routes/right-sidebar-conversation.ts` + `server/routes/orchestrator-control.ts`：所有会话与任务路径参数统一使用 `Identifier.schema("session")` 与 `Identifier.schema("task")` 并在路由响应中声明 400，不再把非法 ID 透传到存储层退化为 500 或不一致 404。 | `packages/opencorvus/src/server/routes/right-sidebar-conversation.ts`, `packages/opencorvus/src/server/routes/orchestrator-control.ts` |
| **`Q-03`** | **P2** | `quicknote/text-processor.ts` + `quicknote/service.ts` + `quicknote/routes.ts`：统一按 Unicode 码点（`Array.from(content).length`）计算长度与截取 15 码点摘要，消除与 Zod `max(2000)` 之间的 UTF-16 分裂与 500。 | `packages/opencorvus/src/quicknote/{text-processor,service,routes}.ts` |
| **`Q-04`** | **P2** | `server/routes/task-event-stream.ts`：定义单一可判别联合 `TaskStreamFrame`（区分持久 `TaskEvent` 与控制帧 `TaskStreamControlFrame`），同步用于 OpenAPI 响应模式与连接/心跳帧生成，补全规范结构。 | `packages/opencorvus/src/server/routes/task-event-stream.ts` |
| **`Q-05` + `Q-06`** | **2 P2** | `storage/attachment-names.ts` + `storage/attachment-store.ts` + `server/routes/attachment.ts`：引入单一媒体类型解析与规范化函数（严格校验 RFC `type/subtype` 语法，非法语法发布前返回 400；规范化类型与子类型小写以比较媒体身份），使 `TEXT/PLAIN` 与 `text/plain` 幂等重传返回 200 而非 409。 | `packages/opencorvus/src/storage/{attachment-names,attachment-store}.ts`, `packages/opencorvus/src/server/routes/attachment.ts` |
| **`Q-07` + `Q-09`** | **P2 + P3** | `file/index.ts`：复制操作仅以新目标的规范项目相对路径发布 `file.edited`（不再误报未改动的源文件）；复制与重命名顶层 `path`、事件路径与 `node.path` 统一取自同一规范相对路径生成器。 | `packages/opencorvus/src/file/index.ts` |
| **`Q-08` + `Q-10` + `Q-12`** | **3 P3** | 补齐 OpenAPI 声明：`attachment.ts` 声明 `422`（`AttachmentInvalidImageError` / `AttachmentImageRenditionError`）并移出 500；`file.ts` 在 `/find` 与 `/file/replace-plan` 400 联合加入 `Ripgrep.InvalidQueryError.Schema`；为 9 条已校验 GET 路由补齐 `400` 响应声明。 | `packages/opencorvus/src/server/routes/{attachment,file,panel,continuous-goal,experimental,browser-preview,export}.ts` |
| **`R-03` + `R-04`** | **2 P2** | `task-api/messages.ts` + `server/routes/orchestrator-control.ts`：① 事务内区分 `replayed` 与新写入：对已持久化消息的幂等重放，若任务已归档导致唤醒返回 `ignored`，直接返回原持久回执与 `wakeStatus: "ignored"` 而不再抛 500；② `orchestrator-control.ts` 显式捕获 `TaskExecutionIneligibleError` 并返回已声明的 409 冲突响应（零触碰脏 `error-handler.ts`）。 | `packages/opencorvus/src/task-api/messages.ts`, `packages/opencorvus/src/server/routes/orchestrator-control.ts` |
| **`R-05` + `R-11`** | **2 P2** | `permission/policy-rules.ts` + `hooks/matcher.ts` + `config/schema.ts` + `packages/channel-runtime/src/runtime-config.ts`：① 配置与通道运行时共享 `parsePermissionRule` 校验每条规则，拒绝空白或未闭合限定符的非法规则写入；② Hook `matcher` 显式传入时校验 `trim().length > 0`，拒绝 `"   "` 退化为全匹配通配符（零触碰脏 `hooks/index.ts`）。 | `packages/opencorvus/src/permission/policy-rules.ts`, `packages/opencorvus/src/hooks/matcher.ts`, `packages/opencorvus/src/config/schema.ts`, `packages/channel-runtime/src/runtime-config.ts` |
| **`R-06`** | **P2** | `session/directory-filter.ts` + `project/project-identity.ts`：项目读取别名不再覆写已注册的物理主路径；目录筛选在保留区分独立工作树的前提下，通过真实物理路径解析把指向同一目录的符号链接/目录联接与主路径视为等价。 | `packages/opencorvus/src/session/directory-filter.ts`, `packages/opencorvus/src/project/project-identity.ts` |
| **`R-07` + `R-12`** | **P2 + P3** | `auth/index.ts` + `server/routes/auth.ts` + `provider/provider-state.ts`：`Auth.Api.key` 要求 `trim().length > 0`、`auth.ts` 拒绝纯空白 `providerID`，同时 `provider-state.ts` 仅在 API 密钥非空时将凭据计入 `connected`，消除空凭据“已连接且未配置”矛盾。 | `packages/opencorvus/src/auth/index.ts`, `packages/opencorvus/src/server/routes/auth.ts`, `packages/opencorvus/src/provider/provider-state.ts` |
| **`R-08`** | **P2** | `artifact-catalog/{read,engine-read}.ts` + `server/routes/orchestrator-artifacts.ts`：为越界偏移、版本/产物不存在与任务归属错误定义类型化领域错误并在 `orchestrator-artifacts.ts` 显式映射为 400 / 404（零触碰脏 `error-handler.ts`）。 | `packages/opencorvus/src/artifact-catalog/{read,engine-read}.ts`, `packages/opencorvus/src/server/routes/orchestrator-artifacts.ts` |
| **`R-09`** | **P2** | `project/project.ts` + `server/routes/global-events.ts`：项目更新事件附带 `directory: project.worktree`，且 `/global/event` SSE 出口统一为缺省事件填充 `directory: "global"`，严格满足公开信封契约。 | `packages/opencorvus/src/project/project.ts`, `packages/opencorvus/src/server/routes/global-events.ts` |
| **`R-13` + `R-14`** | **2 P3** | `server/routes/task-history.ts`：`conversationEventPage` 始终读取实际持久 `latestSequence` 并将 `until` 钳位至真实最新序号；`limit` 改用共享 `httpQueryLimit(2000)` 拒绝 `0x2`/`1e1` 非十进制字面量。 | `packages/opencorvus/src/server/routes/task-history.ts` |
| **`R-15` + `R-16`** | **2 P3** | ① `channel/supervisor.ts`：按通道归属仅对外部报错脱敏、保留结构化目录诊断（不再跨通道全局替换把 LINE 的 `0` 误脱敏成 `[redacted]`）。② `packages/channel-config/src/native-catalog.ts` / `resolve.ts` + `packages/channel-runtime/src/adapters/googlechat.ts`：共享 Google Chat `serviceAccount` JSON 结构校验（要求对象含非空 `client_email` 与 `private_key`），使目录预检与适配器发送判定一致。 | `packages/opencorvus/src/channel/supervisor.ts`, `packages/channel-config/src/{native-catalog,resolve}.ts`, `packages/channel-runtime/src/adapters/googlechat.ts` |

---

### 阶段二：Overlay 前端根因修复（11 项独立根因，全部干净文件）

| 缺陷 ID | 严重度 | 单一事实来源根治设计 | 目标文件 |
| --- | --- | --- | --- |
| **`T-01`** | **P1** | `services/usage.ts` + `components/hud-readings.tsx`：在 `usage.ts` 建立单一共享日用量刷新器（按 `authorityRevision` + `timeZone` 合并并发请求、记录最后消费的失效版本、`untrack` 读取缓存），`hud-readings.tsx` 用 `on([() => appStore.connected, dailyUsageInvalidationVersion], ...)` 触发，彻底根治读完年度用量后每秒 78 次的日用量死循环。 | `packages/overlay/src/services/usage.ts`, `packages/overlay/src/components/hud-readings.tsx` |
| **`S-01`（前端）+ `S-03`** | **P1 + P2** | `app/WorkspacePanels.tsx` + `services/workspace-search.ts` + `components/workspace-search-model.tsx` + `components/WorkspaceSearchPanel.tsx`：资源管理器「在此文件夹中查找」传递独立字面目录 `folderPath`（不再拼成 `${clean}/**` glob），发起文件夹查找时重置旧 `includeGlob`/`excludeGlob`/`openEditorsOnly`，透传字面 `path` 至 `/find` 与 `/file/replace-plan` 并在界面清晰展示与可一键清除该目录范围。 | `packages/overlay/src/app/WorkspacePanels.tsx`, `packages/overlay/src/services/workspace-search.ts`, `packages/overlay/src/components/workspace-search-model.tsx`, `packages/overlay/src/components/WorkspaceSearchPanel.tsx` |
| **`S-04`** | **P2** | `styles/surfaces/inspector.07-search-terminal.css`：允许 `.workspace-search-row` 在窄栏自动换行且给搜索输入容器设置合理最小宽度（`min-width: 140px; flex: 1 1 140px`），确保 280px 右栏中输入字符并出现清除按钮后关键词与光标始终清晰可见。 | `packages/overlay/src/styles/surfaces/inspector.07-search-terminal.css` |
| **`S-05`** | **P2** | `components/FileEditorPane.header.tsx` + `styles/surfaces/workspace.02-editor-shell.css`：编辑器头部在窄栏下采用可控换行与溢出保护，给 `.file-editor-identity` 与复制/还原/保存/关闭按钮保留真实非重叠点击区，窄栏选中文本时收起引用按钮文字，彻底消除复制按钮被还原/保存遮挡及关闭按钮越界。 | `packages/overlay/src/components/FileEditorPane.header.tsx`, `packages/overlay/src/styles/surfaces/workspace.02-editor-shell.css` |
| **`S-06`** | **P2** | `styles/surfaces/workspace.02-editor-shell.css` + `styles/surfaces/workspace.03b-editor-code.css`：在 Markdown 上下分栏与窄栏查找模式下限制 `.cm-search` 紧凑最大高度并允许内部滚动、保证 `.cm-scroller` 保留最小可视高度（`>= 72px`），打开 `Ctrl+F` 时命中源码行保持可见。 | `packages/overlay/src/styles/surfaces/workspace.02-editor-shell.css`, `packages/overlay/src/styles/surfaces/workspace.03b-editor-code.css` |
| **`S-07`** | **P2** | `store/conversation-ui.ts` + `components/interactive-artifact/TreeArtifact.tsx`：让树形查看器的筛选、分支展开与活动焦点支持无当前会话时的文档级作用域（复用与表格/文档同源的 fallback 作用域键），保持原生 `<details>`、`aria-expanded` 与键盘导航读自同一状态源。 | `packages/overlay/src/store/conversation-ui.ts`, `packages/overlay/src/components/interactive-artifact/TreeArtifact.tsx` |
| **`T-02`** | **P2** | `components/ContinuousGoalControl.budgets.tsx` + `utils/continuous-goal-submit.ts`：将词元与自动轮次预算输入框改为 `type="text" inputMode="numeric"`，保留用户原始输入串（如 `-`、`1200e3`、`1.5`）并由单一正整数解析器驱动摘要、错误提示、按钮禁用态与提交，杜绝非法负号被当成空预算创建无限目标。 | `packages/overlay/src/components/ContinuousGoalControl.budgets.tsx`, `packages/overlay/src/utils/continuous-goal-submit.ts` |
| **`T-03`** | **P2** | `components/ContinuousGoalControl.tsx` + `components/goal-editor.tsx`：在内部模式切换（`details -> complete -> details -> about`）时抑制 `Popover.Content` 过渡/卸载自动归还焦点，仅在浮层真正关闭（`mode() === null`）时把焦点还给底部状态栏触发器。 | `packages/overlay/src/components/ContinuousGoalControl.tsx`, `packages/overlay/src/components/goal-editor.tsx` |
| **`T-04`** | **P2** | `services/composer-expert-squad-catalog.ts`：映射 `chatSkills` 时结合 `chatCapability.skills.items`（或显式禁用集合）过滤 `override === "disabled"` / `source === "explicit_disabled"` 技能，使设置页能力禁用状态与输入框 `+` 引用列表保持单一事实来源一致。 | `packages/overlay/src/services/composer-expert-squad-catalog.ts` |
| **`T-05`** | **P2** | `components/interactive-artifact/PresentationArtifact.tsx`：监听 Reveal.js 帮助浮层出现/消失（`showhelp` / `hidehelp` 或直接观察 `.r-overlay-help` 挂载），打开时为底层同级元素（`.slides`、`.controls`、`.slide-number`、`.progress`）设置 `inert` 并将焦点移入关闭按钮，关闭后移除 `inert` 并归还焦点至演示容器。 | `packages/overlay/src/components/interactive-artifact/PresentationArtifact.tsx` |
| **`T-07`** | **P3** | `packages/web/src/content/market-zh/a.ts` + 重新生成 `packages/overlay/src/generated/expert-squad-descriptions.ts`：将学术审稿专家团两处中文说明中的 `"revision 指南"` / `"revision 顺序"` 统一为 `"修订指南"` / `"修订顺序"`。 | `packages/web/src/content/market-zh/a.ts`, `packages/overlay/src/generated/expert-squad-descriptions.ts` |

---

## 验收与交付台账

| 阶段 | 提交 SHA | 核心内容 | 验证状态 |
| --- | --- | --- | --- |
| **Round 6 四路 Astra 实机深测** | — | Slices Q–T 共 46 项实证缺陷 / 44 项独立根因（1,522+ 探针 + 5 次冷重启 + 348 屏可见截图），0 残留进程/端口、0 仓内写入 | 已完成 |
| **Phase A（后端/安全/归档/搜索/权限/渠道 27 项独立根因）** | `32a8f1a5d` | `R-01..R-16`, `Q-01..Q-10`, `Q-12`, `S-01`（后端）+ OpenAPI / SDK / 双语 API 文档 + `harness-round6-astra-remediation.test.ts`（50 文件，+1476/-336） | **已通过**：`harness-round6-astra-remediation.test.ts`（8/8）、`runtime-config.test.ts`（4/4）、`registry.test.ts`（14/14）、`attachment-response-media.test.ts`、`artifact-catalog-cursor.test.ts`（5/5）、`round9-mcp-pty-status-quicknote.test.ts`（6/6）；`opencorvus`/`channel-config`/`channel-runtime` `typecheck`；`api:routes-check`（70 文件/14 流）；`docs:check`（478 ops/29 组）；`check:module-topology`（0/0/0）；`check:package-topology`（0 环）；`check:control-lease-owners`（21/23）；Knip 生产 `check:dead-code`（0 死代码） |
| **Phase B（Overlay UI 用量循环/文件夹搜索/编辑器/JSON 树/持续目标/技能引用/演示帮助 11 项独立根因）** | `4572e56b6` | `T-01..T-05`, `T-07`, `S-01`（前端）, `S-03..S-07` + `harness-round6-ui-contracts.test.ts`（17 文件，+478/-87） | **已通过**：`harness-round6-ui-contracts.test.ts`（3/3）；`packages/overlay` `tsc --noEmit`、`check:i18n`（5836 键）、`check:css-tokens`（14891 引用/288 令牌无环）、`build`（`dist-vite` + `check:renderer-surface`）；隔离端口 `17895`（Node.js 可见有头 Chromium，收尾确认 `0 LISTENING`）**全部 11 项逐图人工视觉复核通过** |
| **Phase C（规格与索引收口）** | 本提交 | 更新本方案台账与 `specs/README.md`、`specs/records/2026-12/README.md` 索引 | `check:architecture-index` 校验通过 |

### 隔离端口 `17895` 可见有头 Chromium 逐项实机视觉复验记录
1. **`T-01`（P1，日用量自触发死循环）**：打开“设置 → 用量统计”查看默认年度图后返回对话并静置 3.2 秒，`GET /global/usage?period=day` 响应为 **0 次**（累计仅 1 次，消除原每秒 ~78 次请求风暴）；复核图 `r6-v01-t01-usage-idle-zero-loop.png`。
2. **`T-02`（P2，持续目标负号 `-` 绕过）**：自动轮次框切换 `type="text" inputMode="numeric"`，输入 `-` 保留原串、弹出红字校验 `"请输入 1 到 9,007,199,254,740,991 之间的整数。"` 且 `开始执行目标` 禁用；复核图 `r6-v08-t02-goal-minus-blocked.png`。
3. **`T-03`（P2，持续目标标记完成失焦）**：点击“标记完成”后焦点稳定停留在完成依据 `TEXTAREA`，按 `Tab` 顺畅移至浮层内“返回”按钮且浮层保持打开；复核图 `r6-v09-t03-goal-complete-focus.png`。
4. **`T-04`（P2，显式禁用技能仍可引用）**：在 `repo-r6` 编程启动页打开 `+ → 技能与专家团` 搜索已显式禁用的 `r6-review`，显示 `"没有匹配的技能或专家团"`；复核图 `r6-v10-t04-disabled-skill-hidden.png`。
5. **`T-05`（P2，演示帮助打开时穿透翻页）**：打开 Reveal.js 帮助层后 `.controls` 与 `.slides` 均为 `inert`，两次 `Tab` 将焦点严格锁在帮助层内，期间页码保持 `1 / 2`；按 `Escape` 立即关闭并移除 `inert`、焦点归还 `.reveal`，随后按 `ArrowRight` 正常翻至 `2 / 2`；复核图 `r6-v11-t05-presentation-help-inert.png`。
6. **`T-07`（P3，中文专家团文案残留）**：专家团市场打开 `Academic Paper Review` 详情抽屉，首段显示 `"并汇总为修订指南"`、末尾成员显示 `"给出可执行的修订顺序"`，零 `"revision"` 残留；复核图 `r6-v12-t07-squad-zh-revision.png`。
7. **`S-01`（P1）+ `S-03`（P2，字面目录范围与旧排除清理）**：预先填入旧排除 `lab[1]/**` 后，在文件树右键 `lab[1]` 选择“在此文件夹中查找”，显示独立范围标签 `lab[1]` 且自动清空旧包含/排除；`GET /find?...&path=lab%5B1%5D` 与 `POST /file/replace-plan` 均仅返回 `lab[1]/scope.txt`；确认全部替换后磁盘 `lab[1]/scope.txt` 变为 `"ReviewedToken belongs to lab[1]"`，兄弟目录 `lab1/scope.txt` 保持 `"BoundaryToken belongs to lab1"` 原样未动；复核图 `r6-v03-s01-literal-folder-replace.png`。
8. **`S-02`（P2，零候选 glob 报错 500）**：输入 `**/*.nomatch_r6` 执行搜索返回 HTTP `200`，展示干净空态 `"在 0 个文件中找到 0 处匹配"`；复核图 `r6-v02-s02-zero-glob-200.png`。
9. **`S-04`（P2，280px 窄栏搜索输入 0px）**：`1280×720` 将右栏缩至精确 `280px` 输入 `"Nova"` 后查询行优雅换行、关键词与清除按钮完整可见（`inputWidth: 63px`）；复核图 `r6-v04-s04-narrow-search-visible.png`。
10. **`S-05`（P2，280px 窄栏编辑器头部重叠/越界）**：在 `280px` 宽右栏编辑 `guide.md` 并选中文本，标题行与操作行分两行排布，引用按钮收起为纯图标，`copyOverlapsRevert: false`、`copyOverlapsSave: false`、`closeInsidePane: true`；复核图 `r6-v05-s05-narrow-editor-header.png`。
11. **`S-06`（P2，280px Markdown 分栏 `Ctrl+F` 源码 0px）**：初版复核通过人工看图发现 `.file-editor-view` 缺少 flex 容器导致百分比 `max-height` 未生效，二次根治后重建复验：查找面板收敛至 `107px`（可滚动），`.cm-scroller` 可视高度 **`116px`**，命中行 `35 Nova trail 8 - visit` 清晰可见；复核图 `r6-v06-s06-md-split-find-visible.png`。
12. **`S-07`（P2，无会话项目首页 JSON 树失效）**：在无当前会话的 `在 repo-r6 中开始工作` 启动页打开 `data.json` 树状视图，搜索 `"East"` 筛出 `4 个节点`、搜索 `"missing_Astra"` 筛出 `0 个节点`，展开 `[0]` 后 `aria-expanded="true"` 与键盘 `ArrowDown` 聚焦子节点同步生效；复核图 `r6-v07-s07-json-tree-no-session.png`。

### 6 项延后事项（清晰归档，不混入本轮脏区）
- **`S-08`, `S-09`（P2/P3，表格分屏零高与翻页/筛选滚动归位）**：`TableArtifact.tsx` 与 `workspace.03a-editor-preview.css` 为并行任务脏文件，严格避让留待并行合入后单独收口。
- **`Q-11`（P3，全局 OpenAPI 注入项目目录错误声明）**：涉及全仓数百条项目路由 OpenAPI 统一声明策略，留待下一轮专门统一。
- **`S-10`, `T-06`, `T-08`（P3，Git 分支范围说明 / Esc 快捷键文案 / 英文 Tasks vs Mission 命名）**：涉及与并行任务共享的 `en-US.json`/`zh-CN.json` 多处文案键，避免在并发期产生翻译合并摩擦，留待后续文案收口轮次统一处理。
