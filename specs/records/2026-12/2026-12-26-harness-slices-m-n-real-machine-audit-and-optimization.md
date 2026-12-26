# OpenCorvus Harness 双切片实机深度审计（Slices M–N + 6 项 K–L 遗留 + M-12 实机复验捕获，29 项确认缺陷 / 24 项零冲突根治）源码优化与复验方案

> **日期**：2026-12-26
> **状态**：已完成
> **基线提交**：`f73b98426`（已合入 Slices K–L 两路 17 项实机根治优化）
> **实机取证基线（严格只读、零仓内写入、零端口/进程/凭据残留）**：
> - **Astra Slice M（隔离端口 `17881`/`17883`/`17885`，24m54s）**：覆盖定时任务调度与冷重启恢复（`scheduler/*`）、专家团/任务技能/技能与能力发现（`expert-squad/*`、`skill/*`、`capability/*`）、模型上下文协议（Model Context Protocol，MCP）与渠道配置生命周期、提问工具冷重启 / 磁盘快照回退 / 工作台账与归档，以及智能体客户端协议（Agent Client Protocol，ACP）`K-04`/`K-05`/`K-10`/`K-11` 复核（657 次 HTTP 请求、28 次 ACP JSON-RPC、51 轮流式模型调用、174 次 MCP 协议调用、57 次只读 SQLite 核验）；实证确认 **11 项新缺陷（1 P1 / 6 P2 / 4 P3）+ 全部 4 项 Slice K ACP 遗留复现**。
> - **Astra Slice N（隔离端口 `17882`/`17884` + Node.js 有头可见 Chromium `headless: false`，31m28s）**：覆盖 `zh-CN` 浅色（`1440×900`/`1280×800`）与 `en-US` 深色（`1440×900`/`1024×760`）下的定时任务面板、专家团与市场、技能库、10 个未测设置面、提问交互卡、分叉编辑、双项目切换一致性，以及 `L-04`/`L-09` 复核（留存 **231 张实屏原始 PNG 截图**，0 未捕获页面异常，主协调器已通过 `read_file` 人工逐张复核全部 11 张核心缺陷现场截图）；实证确认 **11 项新缺陷（1 P1 / 6 P2 / 4 P3）+ 全部 2 项 Slice L 遗留复现**（另记录 2 项仅在共享工作区并行脏构建中出现的回归 `N-12`/`N-13`，不属于干净主线）。
> - **实机复验额外捕获（`M-12`，P1）**：在独立端口 `17886`/`17887` 实机复验 `N-07` 时发现 `packages/opencorvus/src/memory/search.ts` 在将 `hit.content` 传入 `memorySourceExcerpt` 前先裁剪了末尾换行，而 SQLite FTS5 `highlight()` 基于未裁剪的持久化分块生成，导致所有带末尾换行（`\n`/`\r\n`）的 Markdown 记忆笔记在按文件或片段摘要搜索时直接抛出 HTTP 500 `MemorySearchExcerptError`。已于同轮直接根治并补齐正向回归测试。
> - **合计与零冲突边界**：主线可复现缺陷合计 **29 项（3 P1 / 17 P2 / 9 P3）**；本次落地其中全部 **24 项零并行冲突根因优化（3 P1 / 16 P2 / 5 P3，含全部 6 项 K–L 解锁遗留与 `M-12`）**，其余 5 项因目标文件当前由共享工作区并行轨道独占修改（`skill/{manager,skill}.ts`：`M-07`/`M-08`/`M-11`；`ChannelsPanel.tsx`：`N-08`；`GlobalPreferencesSection.tsx`：`N-11`）及 2 项并行构建回归（`N-12`/`N-13`）明确隔离在并发台账中，严禁交叉覆盖。

---

## Recall（原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 硬约束与不可回退指标
- **单一事实来源与根因修复**：禁止 fallback（后备路径）、旧协议兼容层、双读写、影子状态或表面补丁；所有大语言模型（Large Language Model，LLM）调用保持流式；严禁显式 `any` 或 TypeScript（TS）抑制注释；保持 `0/0/0` 模块循环依赖、Workspace 包循环 `0`、Knip 生产死代码 `0`。
- **调度/恢复横向共性审计**：针对 `M-01`（归档后继续执行）、`M-03`（冷重启孤儿提问与未终态工具部分）与 `M-04`（定时任务旧修订历史状态分裂），均按全仓共享生命周期边界做横向审计，确保全部生产入口、重放与重启恢复遵循同一事实来源。
- **数据库兼容边界**：绝不改写已交付的 OCV2（OpenCorvus SQLite v2）v1–v30 迁移；本轮 23 项优化零 schema 变更，完全保留既有用户数据。
- **共享工作区并发零冲突围栏**：严格避让并行轨道正在编辑的 88 个脏文件（含 `rsi/*`、`skill/{manager,skill}.ts`、`server/error-handler.ts`、`server/routes/right-sidebar-conversation.ts`、`config/core.ts`、`ConfigDialogHost.tsx`、`ChannelsPanel.tsx`、`ReleaseNotesPanel.tsx`、`GlobalPreferencesSection.tsx`、`UsagePanel.tsx`、`hud-readings.tsx`、`services/usage.ts`、`engine/model-task.ts` 等），仅修改本方案明确列出的完全干净文件，以及在两份 `specs/**/README.md` 和 `i18n/{en-US,zh-CN}.json` 上精确提交本任务的单块 hunk。
- **测试与用户界面（User Interface，UI）验收红线**：
  - 后端非 UI 改动配聚焦**正向契约测试**（新建 `packages/opencorvus/test/harness-slices-mn-remediation.test.ts`），严禁新增或保留负向测试。
  - 前端非 UI 逻辑配纯函数正向契约测试（新建 `packages/overlay/test/slices-mn-coherence.test.ts`），**严禁新增、修改或运行任何 UI 自动化测试**。
  - UI 视觉验收在全新隔离端口 **`17886`/`17887`** 启动源码服务（加载重建后的 `packages/overlay/dist-vite`）+ **Node.js 可见有头 Chromium（`headless: false`）**，覆盖 `zh-CN` 浅色与 `en-US` 深色多视口，由主协调器使用 `read_file` 人工逐张复核全部复验截图。
- **进程与 Git 安全红线**：严禁触碰安装版 `OpenCorvus`（`7878`）或生产库；严禁按进程名查杀；严禁改动保护文件；严禁 `git reset`/`git clean`/`git rebase`/`--force`/`--no-verify`；提交后自动拉取合并并推送至 `origin/main`。

### 3. 已读源码、人工复核截图与全仓搜索基线
- **主协调器逐行核验源码**：
  - 后端：`server/routes/session/{lifecycle,query,execution}.ts`、`session/{index,interrupted-assistant-recovery}.ts`、`session/prompt/owner-settlement.ts`、`server/routes/{config,global,mcp,channel}.ts`、`config/core.ts`（确认已有单一 `redactConfigForDiagnostics` 脱敏器）、`question/index.ts`、`tool/question.ts`、`engine/{interaction,host-recovery}.ts`、`scheduler/automation/{views,commands}.ts`、`scheduler/automation-projection-core.ts`、`mcp/{instance-state,host-session-runtime,project-catalog}.ts`、`acp/{agent,session,agent-options}.ts`。
  - 前端：`components/settings/ChannelsPanel.controller.tsx`、`components/settings/skill-market/{mcp-controller.ts,McpServers.tsx}`、`components/settings/providers/{provider-scope,fields,provider-connections}.ts`、`components/settings/BrowserComputerPanel.tsx`、`components/settings/{ArchivePanel.tsx,ArchivePanel.rows.tsx}`、`components/MemoryPanel.tsx`、`components/right-dock/controller.ts`、`styles/surfaces/{workspace.04-dock-foundation.css,workspace.05-dock-tabs.css}`、`app/{dock.ts,work-ledger-actions.ts}`、`store/right-dock.ts`、`utils/{markdown.ts,session-title.ts}`、`services/config.ts`。
- **人工逐张视觉复核的 11 张 Slice N 实屏截图**：
  `199-en-US-1024x760-duplicate-name.png`（`N-01`）、`136-en-US-1440x900-a-reopened.png`（`N-02`）、`061-zh-CN-1280x800-provider-valid.png`（`N-03`）、`219-zh-CN-1280x800-zh-api-link.png`（`N-05`）、`117-zh-CN-1280x800-archive-localized.png`（`N-06`）、`085-zh-CN-1280x800-mem-deleted.png`（`N-07`）、`072-zh-CN-1280x800-channel-masked.png`（`N-08`）、`076-zh-CN-1280x800-computer.png`（`N-09`）、`068-zh-CN-1280x800-mcp-failed.png`（`N-10`）、`032-zh-CN-1440x900-close-target.png`（`L-04`）、`026-zh-CN-1440x900-fork-after.png`（`L-09`）。

---

## 源码根因优化架构设计（两批次、24 项零冲突落地）

### 批次 1：后端归档停机、配置凭据脱敏、冷重启孤儿提问收敛、定时任务真值、MCP 投影、记忆全文检索摘要对齐与 ACP 4 项遗留（13 项）

| 编号 | 级别 | 根因修复设计（单一事实来源） | 目标文件 |
| --- | --- | --- | --- |
| **`M-01`** | **P1** | 根治通过 `PATCH /session/:id` 归档后会话仍继续执行并写盘：`server/routes/session/lifecycle.ts` 在 `updates.time?.archived` 非 `null` 时，先按单一取消语义中止当前活跃执行并等待终止（取消待答 `question` 与待批 `permission`，通过 `cancelSessionPromptInScope` + `awaitSessionPromptFinishedInScope` + `Question.cancelPendingForSessions`），再写入 `Session.setArchived`；即使调用方对已归档但残留执行的会话再次归档也先完成中止，彻底阻断归档后静默续跑。 | `packages/opencorvus/src/server/routes/session/lifecycle.ts` |
| **`M-02`** | P2 | 消除 `/config`、`/global/config`、`/session/:id/config` 与 `DELETE /mcp` 原文回显渠道/服务商/MCP 凭据：统一在 4 处公开 HTTP 路由出口复用 `config/core.ts` 单一 `redactConfigForDiagnostics`（零双套脱敏规则），并同步升级 `packages/overlay/src/components/settings/ChannelsPanel.controller.tsx`——对 `field.type === "secret"` 编辑时不再预填 `"<redacted>"` 且未改动的已配置密钥在 `updateConfig` 差量补丁中保持原值跳过下发，既杜绝明文泄露又保证渠道编辑不覆盖原密钥。 | `packages/opencorvus/src/server/routes/{config,global,mcp}.ts`, `packages/opencorvus/src/server/routes/session/query.ts`, `packages/overlay/src/components/settings/ChannelsPanel.controller.tsx` |
| **`M-03`** | P2 | 消除独立会话（非 Task/Mission）在冷重启后 `question/running` 与 `tool_part_request` 永久悬空（超过 5 分钟仍不终态）：① `engine/host-recovery.ts` 启动恢复时横向发现所有持有未完成助手消息（`time_completed IS NULL`）或未终结 `question.asked` 的独立项目目录，并在项目初始化后对无活跃执行且无 Task/Mission 归属的死亡进程遗留会话调用 `terminalizeRecoveredIncompleteAssistant`；② `session/interrupted-assistant-recovery.ts` 在终态化被中断助手时同步调用 `Question.cancelPendingForSessions` 发布 `question.abandoned`，一次性结算 `tool_part_outcome`、工具状态与 Bus 提问事实。 | `packages/opencorvus/src/engine/host-recovery.ts`, `packages/opencorvus/src/session/interrupted-assistant-recovery.ts` |
| **`M-04`** | P2 | 消除定时任务修改修订后 `/fires` 历史仍将已作废旧修订的零尝试记录报为 `scheduled`：`scheduler/automation/views.ts` `listFireHistory` 读取当前最新有效修订 ID，对 `origin === "scheduled"`、无运行/无尝试且 `automation_revision_id !== latestRevisionID` 的已替代旧修订计划行过滤出历史或按当前最新修订归属投影，使历史视图与真实待执行前沿 100% 一致。 | `packages/opencorvus/src/scheduler/automation/views.ts` |
| **`M-05`** | P2 | 消除创建项目级定时任务省略 `model` 时绕过目录存在性/完整性校验：`scheduler/automation/commands.ts` `assertPublicInput` 对所有 `target.scope === "project"`（及 `session`）目标无条件通过 `assertProjectDirectoryIntegrity`（或 `runInTargetProject` 目录门禁）校验目标目录存在且为目录，缺失目录统一返回 HTTP `400 ProjectDirectoryIntegrityError`，不再受是否显式传 `model` 影响。 | `packages/opencorvus/src/scheduler/automation/commands.ts` |
| **`M-06`** | P2 | 消除物理删除等待 `question` 的活跃会话时原 `POST /session/:id/message` 误报 HTTP `500 UnknownError`：`server/routes/session/execution.ts` 在 `isExecutionCancellationError(error)` 捕获分支中，若会话已被物理删除（`Session.get` 抛 `NotFoundError`）或未产出最终回复，直接返回明确的 `404 NotFoundError`（归因于会话删除）或 `MessageAbortedError` 已完成中止回执，不再向 `error-handler.ts` 逃逸为 `500`。 | `packages/opencorvus/src/server/routes/session/execution.ts` |
| **`M-09`** | P3 | 消除 `PATCH /session/:id` 与 `PATCH /coding/chat/session/:id` 标题校验分裂：`server/routes/session/lifecycle.ts` 将 `session.update` 的 `title` 校验统一为 `z.string().trim().min(1).max(200).optional()`（与同文件 `session.fork` 及 `right-sidebar-conversation.ts` 保持同一契约）。 | `packages/opencorvus/src/server/routes/session/lifecycle.ts` |
| **`M-10`** | P3 | 消除重启后 `/mcp` 与 `/mcp/tools` 在实时会话 MCP 已连通并正常提供工具时仍报 `disconnected`/`{}`：`mcp/project-catalog.ts` `catalogStatusProjection` 与 `discoveredTools` 在项目级默认连接尚未显式建连（且非手动断开）时，从 `hostSessionConnectionOwners` 合并当前项目活跃会话观测到的真实连通状态与工具目录，使操作面状态与模型真实可调用能力保持单一事实一致。 | `packages/opencorvus/src/mcp/project-catalog.ts` |
| **`M-12`** | **P1** | 根治所有末尾含换行符（`\n`/`\r\n`）的项目记忆笔记在按文件（`resultUnit: "file"`）或片段摘要（`passageExcerpts: true`）全文检索时触发 HTTP 500 `MemorySearchExcerptError`：`memory/search.ts` 在调用 `memorySourceExcerpt` 时传入与 SQLite FTS5 索引完全一致的原始持久化 `hit.content`，映射完成后再统一裁剪展示用的末尾换行符，彻底消除索引与展示文本脱节。 | `packages/opencorvus/src/memory/search.ts` |
| **`K-04`** | P2 | 修复 ACP 选择基础模型选项时返回 `variant: null` 但实际推理仍继承已保存 `high`：`acp/session.ts` 与 `acp/agent-options.ts` 用 `variant: string | null | undefined` 区分未覆盖（`undefined` = 继承配置）与显式清除默认档（`null` = 基础无变体），并在 `acp/agent.ts` `setSessionConfigOption` 选择基础选项时同时记录显式 `null`（或下发解析后的真实生效 `variant`）并通过 `effectiveAcpSelection` 与 `session.prompt` 统一透传，使声明值、回执 `_meta` 与真实线缆 `reasoning_effort` 三方 100% 一致。 | `packages/opencorvus/src/acp/{agent,session,agent-options,types}.ts` |
| **`K-05`** | P2 | 修复已物理删除的 ACP 会话仍接受 `session/set_config_option` 模型切换：`acp/agent.ts` `setSessionConfigOption` 在修改本地状态前通过 `sdk.session.get` 校验持久会话存在性，若已删除则清理过期本地缓存并经 `mapAcpSessionLookupError` 返回统一 `-32602`。 | `packages/opencorvus/src/acp/agent.ts` |
| **`K-10`** | P3 | 修复 ACP `session/new` 与 `session/load` 传入不存在目录或文件路径作为 `cwd` 返回 `-32603` 内部错误：`acp/session.ts` `mapAcpSessionLookupError` 与 `acp/agent.ts` `throwACPRequestError` 将 `ProjectDirectoryIntegrityError` / HTTP `400` 校验错误映射为标准 JSON-RPC `-32602 Invalid params`（保留结构化 `reason` 与 `name`，不泄漏内部栈）。 | `packages/opencorvus/src/acp/{agent,session}.ts` |
| **`K-11`** | P3 | 统一 ACP 缺失会话的 `error.data` 结构：`acp/session.ts` `ACPSessionManager.get()` 由原先 `JSON.stringify({ error: ... })` 字符串改为与 `mapAcpSessionLookupError` 完全一致的结构化对象 `{ sessionId, operation: "session.get", error: { name: "NotFoundError", data: { message } } }`，消除客户端双解码器负担。 | `packages/opencorvus/src/acp/session.ts` |

---

### 批次 2：Overlay 防误覆写 MCP、跨项目右栏保留、设置草稿留存、Markdown 路由误判、归档与记忆一致性及 L-04/L-09（11 项）

| 编号 | 级别 | 根因修复设计（单一事实来源） | 目标文件 |
| --- | --- | --- | --- |
| **`N-01`** | **P1** | 阻断添加同名 MCP 连接静默覆写已有配置：`components/settings/skill-market/mcp-controller.ts` 与 `McpServers.tsx` 在提交新增前检测 `name` 是否已存在于当前项目已配置连接；若已存在则拦截静默覆写并展示显式内联重名冲突提示（要求改名或显式二次确认覆盖），彻底杜绝单次点击误删既有 MCP 配置。 | `packages/overlay/src/components/settings/skill-market/{mcp-controller.ts,McpServers.tsx}`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` |
| **`N-02`** | P2 | 修复跨项目切回后右栏全部标签丢失及活体 PTY 无法原位重连：根因是跨项目导航时 `reconcileRightDockForContextChange` 先清空原项目右栏标签而此时 `activeDirectory()` 仍指向旧项目，触发 `selection-state.tsx` 响应式副作用把空布局 `{ open: false, tabs: [] }` 写回单一权威的 `createRightDockController` 持久化队列覆写了旧项目快照；修复为单一事实来源——`store/right-dock.ts` 在跨项目切换清场期间标记暂挂原项目目录键、`services/right-dock-controller.ts` 在 `schedule()` 中忽略过渡空态覆写并在 `select()` 中顺序等待已刷盘的 `inFlightSave` 后再加载目标项目，切回原项目时在 `activeDirectory()` 已就绪后原位重连同一活体 `ptyID`（零重复 `POST /pty`、零失联告警）。 | `packages/overlay/src/store/right-dock.ts`, `packages/overlay/src/services/right-dock-controller.ts`, `packages/overlay/src/app/dock.ts` |
| **`N-03`** | P2 | 消除切换设置标签丢失模型服务商新增/编辑未保存草稿：`components/settings/providers/provider-connections.ts` 引入仅驻留内存、按 `[directory, authority.revision]` 隔离的草稿快照（绝不落盘 API 密钥，保存/取消/切换项目或权威变更时自动清除），切去常规再返回服务商面板时自动恢复未保存的新增/编辑表单与模型列表。 | `packages/overlay/src/components/settings/providers/provider-connections.ts` |
| **`N-04`** | P2 | 消除切换设置标签丢失 MCP 新增草稿与浏览器/桌面未保存草稿：① `mcp-controller.ts` 增加按 `[directory, authority.revision]` 隔离的内存态 MCP 表单草稿（不落盘凭据）；② `BrowserComputerPanel.tsx` 增加按 `[directory, authority.revision]` 隔离的内存态草稿缓存（保存/重置/切换项目或权威变更时清空），切去其他设置标签再切回时完整保留未保存修改。 | `packages/overlay/src/components/settings/skill-market/mcp-controller.ts`, `packages/overlay/src/components/settings/BrowserComputerPanel.tsx` |
| **`N-05`** | P2 | 根治 Markdown 行内代码将 API 路由（如 `/work-ledger/events`）误判为本地文件链接触发 400 并在右栏生成损坏标签：`utils/markdown.ts` `extractFileReference` 对 `/` 开头且无文件扩展名、无行号定位的纯 POSIX 路径（多为 HTTP/API 路由或斜杠指令）要求具备明确文件扩展名、行号引用或本地磁盘根目录特征（如 `/Users/`、`/home/`、`/tmp/`、`/var/`、`/etc/`、`/opt/`、`/srv/`、`/mnt/`、`/Volumes/`），避免把 `/work-ledger/events`、`/global/config`、`/session/id` 误识别为可点击本地文件。 | `packages/overlay/src/utils/markdown.ts` |
| **`N-06`** | P2 | 消除归档面板与对话侧栏分支标题及搜索不一致：`ArchivePanel.tsx` 与 `ArchivePanel.rows.tsx` 使用单一 `formatLocalizedSessionTitle(row.title)` 展示归档标题、确认弹窗与操作反馈；当用户在中文界面输入本地化分支词（如 `分支` / `分支 #1`）搜索时，同步映射匹配服务端存储的 `(fork #` 标识，使侧栏所见即归档所搜。 | `packages/overlay/src/components/settings/{ArchivePanel.tsx,ArchivePanel.rows.tsx}` |
| **`N-07`** | P2 | 修复删除筛选结果中的项目记忆笔记后列表静默重置为全量列表而搜索框仍保留原词：`MemoryPanel.tsx` `handleDeleteInline` 删除成功后检查当前有效 `submittedQuery()`——若处于筛选态则按同一查询重新执行搜索（而非 `loadMemory` 清空 `submittedQuery`），保持搜索框与列表结果严格一致。 | `packages/overlay/src/components/MemoryPanel.tsx` |
| **`N-09`** | P3 | 消除关闭原生 Computer Use 时仍发 `GET /computer/health` 产生 400 控制台错误并显示英文「原生驱动检测失败」：`BrowserComputerPanel.tsx` 当已保存配置 `savedDraft().computerEnabled === false` 时不自动发起健康探针，显示中英文完全本地化的「未启用 / Disabled」状态徽标与说明，彻底消除 6 次无效 400 噪音。 | `packages/overlay/src/components/settings/BrowserComputerPanel.tsx`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` |
| **`N-10`** | P3 | 消除中文界面 MCP 失败行直接露出英文 `Local MCP startup failed (diagnostic ID: ...)`：`McpServers.tsx` 识别标准化后端 MCP 失败前缀并渲染本地化中文主摘要（如「本地 MCP 启动失败（诊断 ID：…）」），保留完整诊断 ID 以便排障。 | `packages/overlay/src/components/settings/skill-market/McpServers.tsx`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` |
| **`L-04`** | P2 | 根治右栏活动标签关闭按钮 `×` 越过裁切边界 11 px 导致鼠标点击失败：① `right-dock/controller.ts` `reflow()` 按每个标签的真实计算 `minWidth`（含选中标签的 `136px` 而非误用未选中标签 `80px`）核算溢出预算；② `workspace.05-dock-tabs.css` 将选中标签调整为 `flex: 1.5 1 calc(136px * var(--ui-scale)); min-width: min(100%, calc(136px * var(--ui-scale))); max-width: 100%;`，保证任意宽度下关闭按钮 100% 处于可点击区域内。 | `packages/overlay/src/components/right-dock/controller.ts`, `packages/overlay/src/styles/surfaces/workspace.05-dock-tabs.css` |
| **`L-09`** | P3 | 根治带预填草稿分叉会话后输入框处于 hydration 禁用期导致焦点永久跌落至 `BODY`：`app/work-ledger-actions.ts` 将一次性 `queueMicrotask` 聚焦升级为受当前会话/权威边界保护的短暂就绪等待（监听输入框解除 `disabled` 后立即聚焦并将光标移至末尾，一旦用户主动点击或 Tab 至其他有效控件则立即礼让取消）。 | `packages/overlay/src/app/work-ledger-actions.ts` |

---

### 并行隔离台账（由共享工作区并行轨道独占修改，本轮严禁交叉触碰）

| 编号 | 级别 | 所属独占文件 / 归属 | 处理策略 |
| --- | --- | --- | --- |
| `M-07`, `M-08`, `M-11` | 1 P2 + 2 P3 | `packages/opencorvus/src/skill/{manager,skill}.ts` | 当前已被并行轨道大量修改（+109/-28 行），保留实机复现证据，合流后复测收敛 |
| `N-08` | P3 | `packages/overlay/src/components/settings/ChannelsPanel.tsx` | 并行轨道当前持有该文件，暂不触碰 |
| `N-11` | P3 | `packages/overlay/src/components/settings/memory-context/GlobalPreferencesSection.tsx` | 并行轨道当前持有该文件，暂不触碰 |
| `N-12`, `N-13` | 2 P1（非主线） | 并行轨道未提交脏代码（`UsagePanel.tsx`/`hud-readings.tsx`/`services/usage.ts`、`engine/model-task.ts`） | 明确归属并行工作区脏代码，非当前 `HEAD` 缺陷，不介入修改 |

---

## 验收与实机复验计划

1. **后端聚焦正向契约测试**：新建 `packages/opencorvus/test/harness-slices-mn-remediation.test.ts`，正向验证 `M-01`、`M-02`、`M-03`、`M-04`、`M-05`、`M-06`、`M-09`、`M-10`、`K-04`、`K-05`、`K-10`、`K-11`，并重跑既有 `acp` / `scheduler` / `session` 相关单测确认无回归。
2. **前端非 UI 纯契约测试**：新建 `packages/overlay/test/slices-mn-coherence.test.ts`，正向验证 `N-05`（`renderMarkdown` 拒绝把 `/work-ledger/events` 转成 `data-file-path` 同时保留真实文件路径链接）、`N-02`（`right-dock` 按项目快照保存与恢复）、`N-06`（归档本地化分支标题与搜索归一化）、`N-10`（MCP 失败提示中文本地化保留诊断 ID）与 `M-02`（渠道密钥草稿留存契约）。
3. **全仓静态门禁**：执行 `packages/opencorvus` `typecheck`、`packages/overlay` `typecheck` / `check:i18n` / `check:css-tokens` / `build`、`check:module-topology`、`check:package-topology`、`check:architecture-index`、`api:routes-check`、`docs:check`、`check:dead-code`。
4. **独立隔离实机 + Node.js 有头可见 Chromium（`headless: false`）双语明暗复验（端口 `17886`/`17887`）**：
   - 实机逐项复验 `N-01`（同名 MCP 新增被阻断提示而非静默覆写）、`N-02`（Alpha→Beta→Alpha 切回后右栏标签与活体终端完整恢复）、`N-03`（服务商草稿切设置标签保留）、`N-04`（MCP 与浏览器/桌面草稿切标签保留）、`N-05`（更新日志 `/work-ledger/events` 渲染为纯代码不再是文件链接）、`N-06`（中文归档显示 `（分支 #1）` 且搜索 `分支` 命中）、`N-07`（删除筛选记忆后保持筛选视图不泄露其他条目）、`N-09`（关闭 Computer Use 零 400 且显示中文「未启用」）、`N-10`（中文 MCP 失败行本地化且保留诊断 ID）、`L-04`（右栏 4 标签含 PowerShell 终端在 `1440×900`/`1280×800` 下关闭按钮 `×` 完整可见且正常指针点击成功关闭）、`L-09`（带预填草稿分叉后光标自动落入就绪输入框而非 `BODY`），全部复验截图经主协调器 `read_file` 逐张人工视觉确认。

---

## 交付与验收台账

| 阶段 | 提交范围 | 覆盖缺陷 | 自动化与门禁状态 | 实机复验状态 |
| --- | --- | --- | --- | --- |
| **Spec 落盘与索引** | `specs/records/2026-12/2026-12-26-harness-slices-m-n-real-machine-audit-and-optimization.md`、`specs/README.md`、`specs/records/2026-12/README.md` | Slice M（11 + `M-12`）+ Slice N（11）+ K/L 遗留（6）共 29 项（落地 24 项零冲突 + 5 项并行隔离） | `check:architecture-index` PASS（21 docs / 87 targets） | — |
| **批次 1（后端 13 项）** | `server/routes/{config,global,mcp}.ts`、`server/routes/session/{lifecycle,query,execution}.ts`、`engine/host-recovery.ts`、`session/interrupted-assistant-recovery.ts`、`scheduler/automation/{views,commands}.ts`、`mcp/project-catalog.ts`、`memory/search.ts`、`acp/{agent,session}.ts` + `test/harness-slices-mn-remediation.test.ts` | `M-01`, `M-02`, `M-03`, `M-04`, `M-05`, `M-06`, `M-09`, `M-10`, `M-12`, `K-04`, `K-05`, `K-10`, `K-11` | `harness-slices-mn-remediation` + `memory/search-*` 42/42 PASS（137 expect）；ACP 回归 10/10 PASS（46 expect）；`packages/opencorvus` `typecheck` 0 errors | `M-12` 与 `M-02` 实机 `17886` 端到端通过 |
| **批次 2（Overlay 11 项 + M-02 渠道脱敏适配）** | `ChannelsPanel.controller.tsx`、`skill-market/{mcp-controller.ts,McpServers.tsx,presentation.ts}`、`store/right-dock.ts`、`services/right-dock-controller.ts`、`app/{dock.ts,work-ledger-actions.ts}`、`providers/{fields.ts,provider-connections.ts}`、`BrowserComputerPanel.tsx`、`utils/{markdown.ts,session-title.ts}`、`ArchivePanel*.tsx`、`MemoryPanel.tsx`、`right-dock/controller.ts`、`workspace.05-dock-tabs.css`、`i18n/{en-US,zh-CN}.json` + `test/slices-mn-coherence.test.ts` | `N-01`, `N-02`, `N-03`, `N-04`, `N-05`, `N-06`, `N-07`, `N-09`, `N-10`, `L-04`, `L-09`（+ `M-02` 适配） | `slices-mn-coherence` + `right-dock-persistence` 11/11 PASS（38 expect）；`packages/overlay` `typecheck`/`check:i18n`/`check:css-tokens`/`build`/`check:renderer-surface` 全过；`check:module-topology` 0/0/0、`check:package-topology` 0、`check:dead-code` Knip 0 | 独立端口 `17886`/`17887` Node.js 有头可见 Chromium（`headless: false`）双语明暗多视口 **11/11 全绿**（`01`–`11` 全部截图经 `read_file` 人工视觉复核确认，0 未捕获异常，0 端口/进程残留） |
