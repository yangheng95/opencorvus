# OpenCorvus Harness 双切片实机深度审计（Slices AE–AF，15 项确证项 / 14 项根因整改）源码优化与复验方案

- 日期：2026-12-27
- 状态：已完成
- 基线提交：`54ed02ca67a976cae93f287c29244d2218e0f37e`（双切片启动时为 `b9a33bc1aea615fa24b64d6df801b9bb5e06f705`）
- 关联前序记录：[Slices AC–AD 审计与优化方案](2026-12-27-harness-slices-ac-ad-astra-audit-and-optimization.md)

## Recall

### 用户原始要求

- `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 硬约束与工作边界

1. 遵循仓库根目录 [AGENTS.md](../../../AGENTS.md)：先查明问题深度与影响面再修改；非简单任务先将方案写入 `specs/`；每项能力单一事实来源，禁止后备兼容层（fallback）或假补丁。
2. 发现任何调度、队列、唤醒、恢复、并发或终态收敛异常时，必须按共享机制进行横向审计，覆盖全部生产入口、任务（Task）/多步任务（Mission）/会话（Session）执行轮次（occurrence）、正常与终态路径、重试与重启恢复、串并行及多项目隔离。
3. 禁止新增、修改或运行任何用户界面（User Interface，UI）自动化测试；后端与纯逻辑修复必须具备聚焦的正向契约测试（禁止纯负向断言测试）。
4. 界面改动验收必须通过 Node.js Playwright 启动可见桌面端 Chrome（`headless: false`）在隔离端口运行真实页面，并对每张验收截图进行人工视觉复核（`read_file`）。
5. 共享工作区严格隔离无关并发修改：不得覆盖他人未暂存/已暂存改动；对含并行不相交改动的共享文件采用基于 `HEAD` 的精确区块（hunk）暂存；禁止 `git reset`、`git clean`、`git rebase`、`--force` 与 `--no-verify`。
6. 严禁触碰生产 OpenCorvus（端口 `7878`）或任何真实 Provider（模型提供方）凭据，不得向日志、规格文档或提交写入密钥或令牌（token）。

### Astra 实机双切片委托与证据摘要

| 切片 | 审计范围 | 隔离端口 | 核心统计 | 清理与只读校验 | 原始报告 |
|---|---|---|---|---|---|
| **Slice AE（后端深测）** | 定时自动化与收件箱、会话分支与上下文压缩、技能与专家团装载/市场、模型上下文协议（Model Context Protocol，MCP）与命令目录、附件边界/文件/版本控制（Version Control System，VCS） | `17971` / `17973` / `17975` | 532 次超文本传输协议（HTTP）请求、194 次流式模拟大语言模型（Large Language Model，LLM）调用、50 条服务端推送事件（Server-Sent Events，SSE）、2 次冷重启、SQLite 只读校验 | 0 残留进程、0 监听端口、0 仓库写入 | `scratch/slice-ae/report.md`（8 项确证缺陷：1 P1、3 P2、4 P3） |
| **Slice AF（可见 Chrome 实机界面深测）** | 分叉与回退、流式队列与实时插队（Steer）、右侧停靠栏资源管理器/全局搜替/多标签分屏与 Markdown 预览、交互产物矩阵、专家团与 `@` 引用、收件箱/持续目标/划词引用 | `17972` / `17974` | 130 次流式模拟调用、256 张可见 Chrome 全视口截图（`zh-CN` 浅色与 `en-US` 深色，`1440×900` / `1280×800` / `1024×760`，缩放 `90%`/`100%`/`110%`） | 0 残留进程、0 监听端口、0 仓库写入 | `scratch/slice-af/report.md`（5 项确证缺陷 + 2 项能力缺口：5 P2、2 P3） |

### 已人工视觉复核的关键 Slice AF 问题截图

主控已通过 `read_file` 逐一人工查看以下 13 张原始问题截图并对照源码确认根因：

- `AF-01`：`228-rail-running.png`（会话已完全空闲但左轨 `work · Execution 885d` 仍显示蓝色 `● Running`）、`230-rail-hydrated.png`（刷新后同一标记立刻变为 `● Idle`）、`241-hud-idle-wide.png`（会话状态栏 HUD 显示 `1 idle`）。
- `AF-02`：`094-case-replace.png` 与 `210-mixed-readonly-en.png`（结果区已列出 5 个文件多处匹配，上方却弹出红色“项目全文搜索失败 / Workspace search failed”并禁用所有文件的替换按钮）、`212-mixed-recovered.png`（手动剔除 `icon.svg` 后其余 4 个可编辑文件立即恢复行内预览与替换）。
- `AF-03`：`170-mcp-query.png`（动态接入 MCP 服务 `astra` 后输入 `/astra` 显示 `No matching commands`）、`206-mcp-after-refresh.png`（整页刷新后 `/astra:af_report [city]` 才在 `MCP 提示模板` 分组出现）。
- `AF-04`：`217-markdown-clip-confirm.png` 与 `218-clip-primary.png`（`1024×760` `110%` 缩放下右侧双栏堆叠时 `notes.md` 选中 `Split`，但预览区 `0 px` 可见）、`222-single-editor-recovery.png`（关闭外部分屏后恢复上下双栏预览）。
- `AF-05`：`245-builtin-zh.png`（简体中文界面下 `/init` 与 `/review` 描述仍为英文原文）。
- `AF-06`：`251-rewind-turn-options.png`（助手轮次操作条仅提供复制与分叉，缺少绑定到既有 `POST /session/:id/rewind` 的检查点回退入口）。

### 已核实的源码与全仓检索范围

- 后端：`packages/opencorvus/src/server/directory.ts`、`server/http-app.ts`、`server/routes/attachment.ts`、`skill/mounts.ts`、`skill/manager.ts`、`project/vcs-diff.ts`、`project/vcs.ts`、`server/routes/session/messages.ts`、`session/loop-compaction-control.ts`、`session/assistant-contract.ts`、`expert-squad/catalog.ts`、`server/routes/squad-reads.ts`、`server/routes/project.ts`、`server/openapi.ts`、`server/project-route-context.ts`、`command/index.ts`、`session/rewind.ts`。
- 前端 Overlay：`packages/overlay/src/services/tree/lifecycle.ts`、`services/tree/indexes.ts`、`services/tree-writer.ts`、`services/events.ts`、`store/conversation-agents/controller.ts`、`services/task-runtime-activity.ts`、`services/continuous-goal.ts`、`components/WorkspaceSearchPanel.preview.ts`、`components/workspace-search-model.tsx`、`components/WorkspaceSearchPanel.tsx`、`components/ChatComposer.catalog.ts`、`services/composer-command.ts`、`components/ComposerCommandMenu.tsx`、`styles/surfaces/workspace.02-editor-shell.css`、`components/FileEditorPane.tsx`、`services/rewind.ts`、`services/session-fork.ts`、`components/ConversationTurnControl.tsx`、`components/ChatBubble.tsx`、`test/wave20-stream-authority.test.ts`。

## 一、AF-01 共享执行生命周期终态收敛横向审计

依据 [AGENTS.md](../../../AGENTS.md) 第一节，针对 `AF-01`（实时插队 Steer 后前序执行轮次在左轨与卡片树永久停留在 `Running`）已完成跨入口横向审计：

1. **直接触发点与控制流根因**：
   - 当会话中执行轮次 `A`（`inputMessageID = A`，`orderKey = K_A`）处于 `streaming` 时，用户通过 `Ctrl+Enter`（`lane=next_step`）提交实时插队输入 `B`（`orderKey = K_B > K_A`）。
   - `B` 的消息更新先于 `A` 的 `idle` 生命周期事件到达客户端，导致 `session.activeOccurrenceInputMessageID` 推进到 `B`，`conversationAgentStore.records` 中也出现 `orderKey = K_B` 的记录。
   - 随后服务端合法推送 `A` 的 `agent.execution.lifecycle`（`status: { type: "idle" }` 或 `{ type: "terminal", reason }`，`orderKey = K_A`，`emittedAt >= previous.lifecycleAt`）。
   - **双处共性缺陷**：
     - `packages/overlay/src/services/tree/lifecycle.ts` 的 `prepareSessionStatus`（第 174–182 行）只要发现 `active !== inputMessageID` 且 `previous` 存在，即无条件返回 `undefined`，使 `tree-writer.ts:74` 返回 `false`，进而在 `events.ts:307` 短路并完全跳过后续 `applyLiveConversationAgentSessionStatus`。
     - `packages/overlay/src/store/conversation-agents/controller.ts` 的 `applyLiveConversationAgentSessionStatus`（第 526–533 行）也以“同会话存在更高 `orderKey` 的其他轮次”为由直接丢弃 `A` 的结算事件。
     - 另外 `tree/lifecycle.ts:199` 在收到 `idle`/`terminal`/`retry` 时未判断 `inputMessageID === activeOccurrenceInputMessageID` 即调用 `stopSessionLiveThroughput(sessionID)`；若放行前序轮次结算而不加作用域隔离，反而会误停后继活跃轮次 `B` 的实时吞吐计数。
2. **全入口横向核对**：
   - **会话/任务/多步任务（Session / Task / Mission）**：三者共用同一 `agent.execution.lifecycle` 协议事件与 `prepareSessionStatus` / `handleSessionStatus` / `applyLiveConversationAgentSessionStatus` 投影链路；所有携带真实 `inputMessageID` 的轮次都遵循同一按轮次单调递增原则。
   - **正常与终态路径**：
     - 对已存在的前序轮次 `A`（`active !== A`）：允许单调更新的结算状态（`idle` 或 `terminal`：`completed`/`error`/`aborted`/`coordinated`）收敛 `A` 自身的 `identity.lifecycle`、对应卡片状态与活动轨行；**禁止**修改 `activeOccurrenceInputMessageID`、`activeCardID`、`boardStore.board.status`、活跃吞吐量 `stopSessionLiveThroughput` 及已由新轮次接管的 `runningReviews`；**禁止**用 `streaming`/`retry` 重新激活已退居非活跃的旧轮次；**禁止**未知旧轮次（`!previous` 且 `orderKey <= activeOccurrenceOrderKey`）凭空注入。
     - 对单轮次乱序回退（`emittedAt < previous.lifecycleAt` 或已终态后的重复事件）：继续严格丢弃。
   - **其他监听方核对**：
     - `services/task-runtime-activity.ts`：仅在 `streaming`/`retry` 置运行，在 `task.settled`/`task.stop.settled` 停表，不受前序轮次 `idle` 误停影响。
     - `services/continuous-goal.ts`：仅在 `terminal` 触发幂等只读刷新，不直接篡改本地状态。
     - `services/side-chat.ts`：单会话单轮次模型，按 `session_id` 隔离。
   - **并发、重放与多项目隔离**：`sessions` 与 `conversationAgentStore` 按当前选定会话与权限代次（`ApiAuthority`）隔离；历史测试 `packages/overlay/test/wave20-stream-authority.test.ts:290-318` 曾错误断言 `msg_a` 永久保持 `"running"`，须按当前正确契约更新为“`msg_a` 收敛为 `completed`（`3010`），同时最新活跃轮次 `msg_b` 保持 `running` 与原时间戳 `2010` 不变”。

## 二、确证问题清单与根因整改设计

### A. Slice AE 后端整改（8 / 8 项）

| 编号 | 级别 | 现象与根因 | 根因修改目标与方案 |
|---|---|---|---|
| **AE-01** | P1 | `packages/opencorvus/src/server/routes/attachment.ts:104-112` 对已由框架解码的 `?directory=` 或字面 `x-opencorvus-directory` 再次调用 `decodeURIComponent`，将合法目录 `proj%2Da` 篡改为 `proj-a`，导致自身附件返回 `403` 而跨项目附件返回 `200`。 | 删除 `assertExplicitAttachmentProjectBoundary` 中的二次 `decodeURIComponent`，与 `server/http-app.ts:205` 统一使用 `Filesystem.resolve(rawDirectory)`（零双源解码；与并行改动不相交，精确区块暂存）。 |
| **AE-02** | P2 | `packages/opencorvus/src/skill/mounts.ts:609-658` 中 `PATCH /skill/mount` 在目标默认技能缺失、Agent 未投影/不可挂载或会话专家团不匹配时抛出普通 `Error`（HTTP `500 UnknownError`），与 `POST /skill/mount/batch`（400 `SkillSelectionError`）矛盾。 | 统一 `assertOverrideTarget` 与 `setOverride` 的校验失败抛出类型化 `SkillManager.SelectionError`（缺失技能 `reason: "not_installed"`，不可写/不可挂载/专家团不匹配 `reason: "not_writable"`），保留既有错误文案并稳定映射 HTTP `400`。 |
| **AE-03** | P2 | `packages/opencorvus/src/project/vcs-diff.ts:156,183-229,370-386` 遇到 Windows 保留设备名未跟踪文件（如 `nul.bin`）时，`git diff --no-index` 退出 128 并抛未分类 `Error`，使整个 `GET /vcs/diff` 崩溃为 HTTP `500`。 | 在 `vcs-diff.ts` 增加 Windows 保留设备名判定与未消失条目的 Git 读取失败归类：抛出既有且 OpenAPI 已声明的 `VcsPrerequisiteError`（`reason: "invalid_path"` 或 `"git_operation_failed"`，携带 `blockingPaths: [item.file]`），统一返回 HTTP `412`，绝不静默丢弃条目。 |
| **AE-04** | P2 | `packages/opencorvus/src/server/routes/session/messages.ts:95-182` 对截断的压缩摘要（`CompactionSummaryInvalidError` 且 `reason: "incomplete"`）直接重抛为未声明的 HTTP `500`。 | 在 `POST /session/:sessionID/summarize` 保持 `not_smaller` 返回 `200 false`，对 `incomplete` 返回类型化 HTTP `502` + `CompactionSummaryInvalidError.toObject()`，并在同路由 OpenAPI 响应中补齐 `502` 契约声明。 |
| **AE-05** | P3 | `packages/opencorvus/src/expert-squad/catalog.ts:227-254` 将 `directory` 设为严格查询参数必填项，导致仅传 `x-opencorvus-directory` 请求头的 `GET /expert-squad/inspect` 与 `GET /expert-squad/settings/detail` 报 400（处理函数实际读取 `Instance.project.worktree`）。 | 将两个严格查询 Schema 中的 `directory` 调整为 `.optional()`，与 `GET /expert-squad/search` 及共享项目路由中间件保持一致。 |
| **AE-06** | P3 | `packages/opencorvus/src/server/routes/project.ts:361-381` 的 `POST /project/worktree/remove` 实际返回 `412 WorktreeNotGitError`，但 OpenAPI 未声明 `412`。 | 在该路由响应中补齐 `412: WorktreeNotGitResponse`（精确区块暂存，不触碰并行编辑区域）。 |
| **AE-07** | P3 | `packages/opencorvus/src/server/openapi.ts:342-357` 为项目级路由生成 `400` 联合契约时遗漏 `ProjectGitDiscoveryError`。 | 在 `openapi.ts` 定义 `ProjectGitDiscoveryError` 组件 Schema 并在 `ensureDirectoryRequiredBadRequest` 中统一并入项目级路由 `400` 响应联合。 |
| **AE-08** | P3 | `packages/opencorvus/src/server/routes/attachment.ts:245-327` 的两个附件读取路由均未在 OpenAPI 声明 `403 AttachmentProjectBoundaryError`。 | 为 `GET /:projectID/:name/reference` 与 `GET /:projectID/:name` 补齐 `403` `AttachmentProjectBoundaryError` 契约声明（精确区块暂存）。 |

### B. Slice AF 界面与全栈整改（6 / 7 项直接整改，1 项并行隔离）

| 编号 | 级别 | 现象与根因 | 根因修改目标与方案 |
|---|---|---|---|
| **AF-01** | P2 | 实时插队 Steer 后前序轮次的 `idle`/`terminal` 生命周期事件被 `tree/lifecycle.ts` 与 `conversation-agents/controller.ts` 错误丢弃，导致左轨与卡片树永久停在 `Running`。 | 按第一节横向审计结论重构 `prepareSessionStatus`、`handleSessionStatus` 与 `applyLiveConversationAgentSessionStatus`：放行已存在旧轮次的单调结算更新，严格隔离 `activeOccurrence`/`board.status`/`throughput`/`runningReviews`，并同步修正 `wave20-stream-authority.test.ts`。 |
| **AF-02** | P2 | `WorkspaceSearchPanel.preview.ts:18-19` 与 `workspace-search-model.tsx:120` 将替换预览/执行失败统映射为 `workspace_search.failed`（“项目全文搜索失败”），且单个不可编辑文件导致全部可编辑文件的替换预览与按钮一并失效。 | 分离搜索错误与替换错误文案；在 `WorkspaceSearchPanel.preview.ts` 识别 `FileInvalidPathError` 返回的不可编辑路径，自动将其排除出替换计划并重算其余可编辑文件的服务端替换计划，同时通过显式提示列出被跳过的不可编辑路径（绝不静默替换）；在 `workspace-search-model.tsx` 守卫空计划执行并使用专属替换失败提示。 |
| **AF-03** | P2 | `ChatComposer.catalog.ts:207-253` 仅按 `authority.revision + projectDirectory` 缓存斜杠命令目录，接入本地 MCP 服务或新增命令文件后必须刷新整页才可见。 | 在 `ChatComposer.catalog.ts` 实现“菜单重新打开时静默重验 + 同键在途请求去重 + 保留当前列表与高亮键防闪烁”，并在 `services/events.ts` 收到 `mcp.tools.changed` / `mcp.prompts.changed` / `config.changed` 时触发目录失效刷新。 |
| **AF-04** | P2 | `workspace.02-editor-shell.css:309-338` 在宽度 `< 600px` 时强制纵向堆叠且设 `128px + 96px` 缩放最小高度，导致双栏堆叠右栏（`436px × 114px`）中 Markdown 分屏的预览区完全落出视口底部。 | 调整 `workspace.02-editor-shell.css`（仅改第 309–338 行并精确区块暂存）：在 `file-editor-pane` 宽度 `>= 400px` 时即启用左右双栏并排（`minmax(0, 1fr) minmax(0, 1fr)`），并在 `< 400px` 堆叠态下将行最小高度钳制在 `min(calc(...), 50%)` 且确保双子项 `min-height: 0`，使源码与渲染预览在 `90%`/`100%`/`110%` 缩放与双栏堆叠下始终同时可见。 |
| **AF-05** | P3 | `packages/opencorvus/src/command/index.ts:200-214` 硬编码 `/init` 与 `/review` 英文描述，中文界面下出现中英混杂。 | 在 `Command.Metadata`/`CatalogEntry` 增加可选 `builtin: true` 标记（仅赋予内置 `init`/`review`，用户覆盖自动失去该标记）；在 `composer-command.ts` 透传 `builtin`（精确区块暂存），并在 `ComposerCommandMenu.tsx` 对内置命令按当前界面语言解析 `chat.command.builtin_init` 与 `chat.command.builtin_review`，用户与扩展描述保持原文不动。 |
| **AF-06** | P2 | 服务端 `POST /session/:id/rewind` 已完整支持检查点预览、文件恢复与可选会话分叉，但对话轮次操作条仅提供复制与分叉。 | 在 `services/rewind.ts` 新增会话检查点预览与确认应用服务（含取消弃用预览、文件列表展示、仅恢复文件/恢复并分叉选择、409 过期预览提示与磁盘刷新），在 `ConversationTurnControl.tsx` 与 `ChatBubble.tsx` 为已结算助手轮次提供本地化回退检查点按钮（复用既有 `rewind` 图标，并与任务历史隐藏、Git 丢弃语义明确区分）。 |
| **AF-07** | P3 | 已发布对话表格产物（`table@1`）仅提供只读筛选/排序/分页/导出，编辑能力位于工作区 CSV/TSV 编辑器。 | **并行隔离说明**：该设计区分了不可变对话产物快照与可编辑工作区文件；因 `packages/overlay/src/components/interactive-artifact/TableArtifact.tsx` 当前处于并行轨道未提交修改中，本轮不改写该文件，待并行轨道合入后再按需补充显式只读徽章或“另存为工作区文件编辑”入口。 |

## 三、验证与验收计划

1. **后端正向契约测试**（`packages/opencorvus/test/harness-slices-ae-af-astra-remediation.test.ts`）：
   - `AE-01` & `AE-08`：带字面 `%2D` 的项目目录可读取自身附件与引用（200），读取跨项目附件稳定返回 `403 AttachmentProjectBoundaryError`，OpenAPI 两个附件路由均声明 `403`。
   - `AE-02`：project 与 session 作用域下 `PATCH /skill/mount` 清理不存在或已卸载默认技能返回 `400 SkillSelectionError`（`reason: "not_installed"`），无 HTTP 500。
   - `AE-03`：`GET /vcs/diff` 在存在 Windows 保留名未跟踪条目或不可读取条目时返回 `412 VcsPrerequisiteError`（含 `blockingPaths`），无 HTTP 500。
   - `AE-04`：`POST /session/:id/summarize` 遇到 `CompactionSummaryInvalidError(incomplete)` 时返回 `502` 且 OpenAPI 声明 `502`，同时 `not_smaller` 仍返回 `200 false`。
   - `AE-05`：`GET /expert-squad/inspect` 与 `GET /expert-squad/settings/detail` 仅传 `x-opencorvus-directory` 请求头（不带 `?directory=`）稳定返回 `200`。
   - `AE-06` & `AE-07`：OpenAPI 中 `POST /project/worktree/remove` 声明 `412 WorktreeNotGitError`，项目级路由 `400` 联合包含 `ProjectGitDiscoveryError`。
   - `AF-05`：`GET /command?catalog=true` 对内置 `init`/`review` 返回 `builtin: true`，对自定义命令不设置 `builtin`。
2. **Overlay 纯逻辑正向契约测试**（`packages/overlay/test/slices-ae-af-coherence.test.ts` + 既有 `wave20-stream-authority.test.ts`）：
   - `AF-01`：Steer 后前序轮次 `idle` 与 `terminal` 正确将前序卡片和 `ConversationAgentRail` 收敛为 `idle`/`completed`，同时保持最新活跃轮次 `running`、看板状态 `active` 与实时吞吐量不中断，并继续拦截乱序旧时间戳与已终态回退。
   - `AF-02`：替换预览遇到单个 `FileInvalidPathError`（不可编辑文件）时，仅跳过该路径并输出含路径名的提示，同时为其余可编辑文件生成完整替换计划，且普通替换预览错误返回专属替换文案而非搜索失败文案。
   - `AF-05`：内置 `/init`/`/review` 在 `zh-CN` 与 `en-US` 下按当前语言解析描述，自定义/覆盖命令与 MCP 提示模板描述保持原文。
3. **静态与构建门禁**：
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run --cwd packages/overlay check:i18n`、`check:css-tokens`、`typecheck`、`build`
   - `bun run check:module-topology`、`check:package-topology`、`check:architecture-index`
4. **可见 Chrome 实机界面复验（隔离端口 `17976`/`17977`，Node.js Playwright `headless: false`）**：
   - 验证 `AF-01`（流式期间 Steer，结束后左轨前序轮次立即变为 `Idle` 无需刷新）、`AF-02`（含不可编辑文件时搜替不报搜索失败且其余可编辑文件可替换）、`AF-03`（动态接入本地 MCP 服务后免刷新直接 `/astra` 可见）、`AF-04`（`1024×760` `110%` 缩放右侧双栏堆叠时 `notes.md` `Split` 同时可见源码与渲染预览）、`AF-05`（`zh-CN` 下 `/init` 与 `/review` 中文说明，自定义命令原文保留）、`AF-06`（助手轮次点击回退检查点 → 预览受影响文件 → 取消保留文件 → 确认恢复并刷新磁盘文件）。
   - 对全部复验截图逐张使用 `read_file` 人工审阅；确认零未捕获页面异常、零端口与进程残留。

## 四、交付与验证回填

### 提交记录

- 后端整改提交：`516ba52c1`（`fix(opencorvus): unify skill mount SelectionError, Windows VCS diff 412, compaction summary 502, optional squad query directory, ProjectGitDiscoveryError OpenAPI, and builtin command markers (Slices AE-AF)`，7 个文件，`+428/-10`；共享文件 `packages/opencorvus/src/server/routes/attachment.ts` 的 `AE-01`/`AE-08` 与 `packages/opencorvus/src/server/routes/project.ts` 的 `AE-06` 已在并发主线提交中合入 `HEAD` 并经本轮后端契约测试实证通过）。
- Overlay 整改提交：`799191191`（`fix(overlay): converge steered execution lifecycles, isolate replace preview errors, refresh slash catalog on open/MCP, localize builtin commands, and add session checkpoint rewind (Slices AE-AF)`，16 个文件，`+736/-43`，含精确区块暂存的 `en-US.json`/`zh-CN.json`；共享文件 `packages/overlay/src/services/composer-command.ts` 的 `AF-05` 与 `packages/overlay/src/styles/surfaces/workspace.02-editor-shell.css` 的 `AF-04` 已在并发主线提交 `bb04532e1`/`5fede5040` 中合入 `HEAD` 并经本轮契约测试与实机复验确认）。
- 规格与索引提交：本提交（更新 `specs/README.md`、`specs/records/2026-12/README.md` 与本文档）。

### 契约测试与静态构建门禁

- 后端正向契约测试：`bun test packages/opencorvus/test/harness-slices-ae-af-astra-remediation.test.ts` — **6/6 PASS**（覆盖 `AE-01`–`AE-08` 与 `AF-05` 内置命令标记）。
- 后端类型检查：`bun run --cwd packages/opencorvus typecheck` — **PASS**（0 错误）。
- Overlay 纯逻辑正向契约测试：`bun test packages/overlay/test/slices-ae-af-coherence.test.ts packages/overlay/test/wave20-stream-authority.test.ts packages/overlay/test/slices-ac-ad-coherence.test.ts` — **25/25 PASS**（含 `AF-01`、`AF-02`、`AF-05`、`AF-06` 及更新后的 `wave20-stream-authority` 17 项）。
- 静态与构建门禁：`check:i18n`（`2 locales, 5932 top-level keys`）、`check:css-tokens`（`15009 references across 2 documents`）、`packages/overlay` 生产构建（`vite build` + `check:renderer-surface`）、`check:module-topology`（`2055 modules, 11922 static edges, static cycles 0`）、`check:package-topology`、`check:architecture-index` — **全部 PASS**。

### 可见桌面端 Chrome 实机视觉复验台账（端口 `17976`/`17977`，Node.js Playwright `headless: false`）

全部 **9 张复验截图**（目录 `scratch/verify-ae-af/shots/`）均已通过 `read_file` 人工逐张视觉复核，零未捕获页面错误（`pageErrors: []`），验收结束后端口 `17971`–`17978` 零残留监听：

| 截图 | 验收项 | 视口 / 语言主题 / 缩放 | 人工视觉审阅结论 |
|---|---|---|---|
| `01-af05-slash-zh.png` | `AF-05` | `1280×800` · `zh-CN` 浅色 · `100%` | PASS：`/init` 显示“创建或更新 AGENTS.md”，`/review` 显示“审阅变更 [commit\|branch\|pr]，默认审阅未提交改动”，自定义命令 `/ae-custom` 保留英文原文 `Run custom audit checklist`。 |
| `02-af03-mcp-live-refresh-zh.png` | `AF-03` | `1280×800` · `zh-CN` 浅色 · `100%` | PASS：通过 `POST /mcp` 动态接入本地 `astra` 服务后**免刷新页面**输入 `/astra`，`MCP 提示模板` 下立即展示 `/astra:af_report [city]`。 |
| `03-af01-steer-live-settled-en.png` | `AF-01` | `1440×900` · `en-US` 深色 · `100%` | PASS：流式响应中 `Ctrl+Enter` 插入 `Steer now`，双回复结束后**免刷新页面**全部 4 个左轨标记均为灰色 `idle`，悬停前序轮次显示 `work · Execution 7b90 / ● Idle`。 |
| `04-af02-replace-mixed-readonly-zh.png` | `AF-02` | `1280×800` · `zh-CN` 浅色 · `100%` | PASS：混合不可编辑非 UTF-8 文件 `legacy-gbk.txt` 时不报“项目全文搜索失败”，改为提示“已跳过不可编辑文件：legacy-gbk.txt。其余可编辑文件仍可替换。”，“全部替换”可用，`notes.md`/`sample.ts` 展示红绿行内替换预览。 |
| `05-af02-replace-mixed-readonly-en.png` | `AF-02` | `1440×900` · `en-US` 深色 · `100%` | PASS：英文深色下同样清晰提示 `Skipped non-editable file(s): legacy-gbk.txt. Remaining editable files are ready to replace.`，`Replace all` 与行内差异预览均正常。 |
| `06-af04-md-split-stacked-110-dark.png` | `AF-04` | `1024×760` · `en-US` 深色 · `110%` | PASS：右侧栏双窗格纵向堆叠且缩放 `110%` 时，`notes.md` `Split` 模式自动左右并排呈现（编辑区 `218×48`、渲染预览 `218×132`，由 0 px 恢复至 100% 可见），`Aurora · 北极光` / `Alpha review · 2026` / 列表清晰可读；下方 Explorer 中 `rewind.md` 亦已同步移除。 |
| `07-af06-rewind-turn-button-zh.png` | `AF-06` | `1280×800` · `zh-CN` 浅色 · `100%` | PASS：助手轮次底部操作条完整展示复制、分叉与新增的回退检查点图标按钮。 |
| `08-af06-rewind-preview-dialog-zh.png` | `AF-06` | `1280×800` · `zh-CN` 浅色 · `100%` | PASS：点击回退按钮弹出预览对话框，准确列出 3 条后续消息、1 个检查点及受影响文件 `• rewind.md`，下拉标签显示“回退方式”（首轮目测发现曾回退为“输入”，已修正 `selectLabel` 并重拍确认），取消操作保留磁盘文件。 |
| `09-af06-rewind-applied-zh.png` | `AF-06` | `1280×800` · `zh-CN` 浅色 · `100%` | PASS：点击“确认回退”成功调用 `POST /session/:id/rewind` 携带 `expectedPreviewToken`，磁盘 `rewind.md` 已恢复移除且工作区状态刷新干净。 |
