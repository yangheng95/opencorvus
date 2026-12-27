# Harness Slices BQ & BR Astra 实机审计与源码优化方案（Round 17）

- **Status**: Completed
- **Date**: 2026-12-28
- **Owner**: Antigravity (Main Agent) + Read-Only Real-Machine Audits by Astra (`gpt-6.3-astra`, `model_reasoning_effort="xhigh"`)
- **Scope**:
  - **Slice BQ**（后端 / 运行时 / 控制面 / CLI / ACP / 孤儿恢复 / OpenAPI）：9 项实机确认发现（`BQ-01`–`BQ-09`，其中 8 项 `[CLEAN]` 本轮根治，1 项 `BQ-05` `[OVERLAPS_DIRTY]` 因并行任务正在拆分 `panel/capability.ts` 显式延期）。
  - **Slice BR**（桌面端可见 Chrome Web UI / 7 类交互式 Artifact 渲染器 / Space / Missions / Git Review / 历史导航）：6 项实机确认发现（`BR-01`–`BR-06`，全部 6/6 `[CLEAN]` 本轮根治）。

---

## Recall

### 1. 用户原始要求
- 用户要求：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`。
- 本轮（Round 17）完成两路并行、只读、隔离的 Astra 实机审计（Slice BQ 覆盖端口 `18661`/`18663`/`18665`，Slice BR 覆盖可见 Chrome 端口 `18662`/`18664` 共 16 组视口/语言/主题与 166 张截图），已人工通过 `read_file` 复核全部 6 张关键 UI 缺陷截图并通读全部涉事源码。

### 2. 硬约束与工作边界
- 遵循 [AGENTS.md](../../../AGENTS.md)：先落盘含完整 `Recall` 与横向共性审计的方案再修改源码；根因修复、单一事实来源，禁止后备路径（fallback）、旧协议兼容层、影子状态、合成消息与非流式大语言模型（LLM, Large Language Model）调用。
- 测试约束：非用户界面（UI, User Interface）修复必须配聚焦正向契约测试；禁止以“不发生/不存在/不调用”为核心断言的负向测试；禁止新增、修改或运行任何 UI 自动化测试（含 DOM/组件渲染测试、Playwright test 套件、快照/像素基线）。
- UI 验收约束：必须重新构建生产包 `packages/overlay/dist-vite`，在 Windows 上通过 Node.js Playwright 启动用户可见的图形用户界面（GUI, Graphical User Interface）Chrome（`headless: false`）直连隔离实机服务（端口 `18666`/`18667`），逐项截图并人工通过 `read_file` 视觉确认。
- 工作区安全约束：严格保留并行任务的全部改动（特别是 `packages/opencorvus/src/panel/capability.ts`、`packages/opencorvus/src/panel/capability-schema.ts`、`packages/overlay/src/i18n/{en-US,zh-CN}.json` 等）；严禁触碰端口 `7878`；严禁使用 `git reset`、`git clean`、`git rebase`、`--force`、`--no-verify`；交付前完成精确路径提交、软件开发工具包（SDK, Software Development Kit）/ OpenAPI 同步、规格回填、门禁校验并拉取合并后推送 `origin/main`。

### 3. 已读资料与全仓搜索结论
- **Astra 实机审计产物**（均位于会话 `scratch/` 目录，0 仓库脏改、0 残留监听进程）：
  - Slice BQ：`scratch/slice-bq/final-report.md`、`evidence-index.md`（680 份证据，覆盖 490 次直连 HTTP 响应、162 帧 Server-Sent Events（SSE，服务器推送事件）、91 次命令行界面（CLI, Command Line Interface）调用、完整 Agent Client Protocol（ACP，代理客户端协议）stdio 联调、425 次流式 LLM 调用与 0 次非流式调用、2 次强制冷重启、SQLite 完整性与外键检查全绿）。注：初始未附着 `status`/`doctor` 探查曾探测默认端口 `7878` 后立即锁定至 `18661`，已如实记录于审计报告与拆卸记录。
  - Slice BR：`scratch/slice-br/final-report.md`、`screenshots-index.md`（166 张生产构建截图，覆盖 `spreadsheet@1`、`map@1`、`dashboard@1`、`network@1`、`document@1`、`diff@1`、`presentation@1`、Mission Board、Artifact Space、Git Review、Scheduled Automations、Command Palette、Quick Open、浏览器后退/前进历史）。已人工通过 `read_file` 复核 6 张关键缺陷截图：`BR-formula-focus.png`、`BR-north-failed.png`、`BR-network-query.png`、`BR-discard-focus.png`、`BR-fit-cropped.png`、`BR-overview-after.png`。
- **已读核心源码与测试**：
  - 后端/CLI：`packages/opencorvus/src/server/routes/gateway.ts`、`server/routes/panel.ts`、`server/error.ts`、`server/error-handler.ts`、`panel/action-ids.ts`、`tool/panel/tasks.ts`、`control/message.ts`、`session/completed-reply.ts`、`session/reply-boundary.ts`、`session/prompt/owner.ts`、`session/message-mutations.ts`、`engine/abandoned-dispatch.ts`、`engine/dispatch-delivery-disposition.ts`、`cli/output/progress.ts`、`cli/cmd/import.ts`、`cli/error.ts`。
  - 前端 Overlay：`packages/overlay/src/components/interactive-artifact/univer-spreadsheet-adapter.js`、`utils/top-layer.ts`、`store/conversation-ui.ts`、`components/InteractiveArtifactPart.tsx`、`components/interactive-artifact/DashboardArtifact.tsx`、`components/FileChangesView.tsx`、`components/FileChangesView.rows.tsx`、`components/file-changes-model.tsx`、`components/changes-controller.ts`、`components/ui/Listbox.tsx`、`app/artifact-space-actions.ts`、`app/ledger-missions.ts`、`components/ArtifactSpace.gallery.ts`、`services/workspace-location.ts`、`components/interactive-artifact/MapArtifact.tsx`、`styles/surfaces/messages.09-maps-notebooks.css`、`components/interactive-artifact/PresentationArtifact.tsx`、`test/conversation-ui-retention.test.ts`、`test/artifact-reading-state.test.ts`。
  - 第三方底层验证：核查 `packages/overlay/node_modules/@kobalte/core/dist/chunk/QZDH5R5B.jsx` 第 387–436 行，确认 `createSelectableCollection.onFocusIn` 会在聚焦从外部进入 `<ListboxRoot>` 内任意后代时强制将焦点拉回已选 `option`。
- **工作区脏文件核查**：
  - `packages/opencorvus/src/panel/capability.ts`（`M`）及 `packages/opencorvus/src/panel/capability-schema.ts`（`??`）正被并行任务拆分修改 -> `BQ-05` 标记 `[OVERLAPS_DIRTY]` 并延期，不触碰该文件。
  - `packages/overlay/src/i18n/en-US.json` 与 `zh-CN.json` 为并行任务已改文件 -> 本轮不修改翻译字典文件。
  - 其余 14 项缺陷涉及的所有源码文件均 100% 干净（`[CLEAN]`）。

---

## 横向共性审计（Systemic Horizontal Audits）

### 审计 A：控制面与网关请求身份、模型预校验与错误契约（`BQ-01`, `BQ-03`, `BQ-04`, `BQ-06`, `BQ-08`）
1. **可观察现象**：
   - `POST /gateway/control/action` 调用 `create_task` 时若携带网关能力自身声明的 `request_id` 幂等键，返回 HTTP 500 `UnknownError`。
   - `POST /panel/message`、`/panel/message/stream`、`/gateway/control/message` 传入不存在的模型（如 `openai/does-not-exist-bq`）时，错误被写入助手消息后再抛出普通 `Error` 返回 HTTP 500；且重放同一失败 `request_id` 时触发 `ImmutableContentError`（HTTP 500）。
   - `POST /gateway/control/action` 对已知面板专属动作（如 `complete_mission`、`multica_catalog`）因 `validator("json", GatewayActionSchema)` 先于授权校验运行而返回 HTTP 400 而非其 OpenAPI 声明的 HTTP 403 `GatewayActionForbiddenError`；同时其 OpenAPI `400`/`404`/`409` 响应未覆盖实际会抛出的领域错误类型。
2. **数据与控制流根因**：
   - 链路跟踪标识（`x-opencorvus-request-id`，每次请求新生成 UUID）与业务幂等键（`action.request_id`）在 `server/routes/gateway.ts:224-232` 混用，导致 `tool/panel/tasks.ts:91-93` 判定冲突并抛出未类型化错误。
   - `control/message.ts` 既未在准入阶段调用 `Provider.getModel` 预检模型（区别于 `server/routes/session/execution.ts:90-96`），又在 `request_id` 重放时调用排除了错误终态回复的 `isCompletedReplyToUserMessage`，导致失败轮次被错误落入二次 `SessionPrompt.prompt` 重写不可变用户消息。
   - 网关路由将面板能力白名单校验放在联合校验器之后，导致已知但被禁止的动作被 discriminatedUnion 提前拒绝为 400。
3. **跨入口覆盖**：同步覆盖 `/gateway/control/action`、`/gateway/control/message`、`/panel/message`、`/panel/message/stream` 及对应 OpenAPI 契约与 SDK 同步。

### 审计 B：跨进程 `SessionPromptOwner` 生命周期、孤儿派发结算与空闲待机边界（`BQ-02`, `BQ-07`）
1. **可观察现象**：
   - 工作子进程在执行派发轮次时异常终止后，重启的新进程通过 `abandoned-dispatch.ts` 正确终结了未完成助手消息并记录了 `dispatch_settlement`，但未释放 `SessionPromptOwner` 表中仍携带原 `active_input_message_id` 的死进程所有权记录；导致跨多次冷重启后，外部维护操作（如 `opencorvus import`）仍被持续阻断为 `BusyError`。
   - 当另一个活跃进程持有某会话的空闲待机句柄（`active_input_message_id === null`、无未退休唤醒、无待交接、无未完成助手）时，`opencorvus import` 抛出笼统的 `BusyError("Session X is busy")`，既未区分活跃执行与跨进程待机，也未在 CLI `FormatError` 中给出可操作恢复指引。
2. **数据与控制流根因**：
   - `task-api/cancellation.ts` 在终结后会清理已死 `SessionPromptOwner`，但 `engine/abandoned-dispatch.ts`（`recordAbandonedDispatchSettlement`、`reconcileSettledDispatchLifecycle` 与已结算派发重放路径）遗漏了死所有权释放。
   - `session/message-mutations.ts` 的 `assertPromptIdle` 仅允许回收 `active_input_message_id === null` 的死待机行，未回收“拥有者进程已由操作系统证明死亡、且 `active_input_message_id` 已有终态回复且无任何未完成助手/待处理唤醒”的遗留已结算行；且对活体对端空闲待机与活跃执行未做结构化区分。
3. **跨入口覆盖**：
   - 在 `SessionPromptOwner` 暴露单一事实来源方法：`isIdleStandbyInTransaction`、`releaseDeadStandbyOrSettledInTransaction` 与 `releaseDeadSettledExecution`（始终严格遵守“进程存活观测在事务外、事务内二次校验不可变 authority 与未完成助手/唤醒栅栏”）。
   - 在 `engine/abandoned-dispatch.ts` 的全部恢复出口主动释放已结算死工作会话的 `SessionPromptOwner`；同时 `assertPromptIdle` 也能安全回收遗留已结算死所有权，并在命中活体对端空闲待机时抛出携带 `reason: "live_peer_standby"` 与 `ownerPid` 的 `BusyError`，由 `cli/error.ts` 输出中英双语精准诊断与恢复步骤（保留跨进程并发写安全围栏不变）。

### 审计 C：独立表面（Space）阅读状态、焦点域隔离与视口布局契约（`BR-01`–`BR-06`）
1. **可观察现象与共性根因**：
   - `BR-01`（Spreadsheet 公式栏失焦误关面板）：`univer-spreadsheet-adapter.js` 在 `focusout` 时遇到 `relatedTarget === null` 或 `document.body`（单元格切往公式栏的瞬态）即同步清空 `userActivated` 与 `activeSpreadsheetHosts`，随后 `guardPassiveFocus` 将公式栏获焦误判为被动抢焦并强行移焦至关闭按钮；同时 `utils/top-layer.ts` 的 `isolateWorkspaceBackground` 未豁免 Univer 挂在 `document.body` 下的内部编辑器门户节点。
   - `BR-02`（直达 `/ui/?surface=space` 时 `dashboard@1` 筛选与 `network@1` 搜索静默失效）：`table` 与 `tree` 已迁移为带 API authority 的顶层持久化表，而 `conversationArtifactDisplayState` 仍绑定在 `store.conversations[store.activeKey]`；当无活跃会话加载时 `activeKey === ""` 导致写入静默丢弃。
   - `BR-03`（Git Review 行内 Discard 取消后焦点跳回已选 `README.md` 行）：行操作区 `.git-row-actions` 与 `.change-row__viewed` 位于 `<ListboxItem>` 内，对话框关闭回焦按钮时 `focusin` 冒泡到 Kobalte `<ListboxRoot>` 触发 `createSelectableCollection.onFocusIn` 抢焦到选中行。
   - `BR-04`（进入 Space 覆盖前一条历史记录导致 Back 跳过 Missions）：`openArtifactSpace` 未调用 `pushWorkspaceLocation`，紧随其后的 `ArtifactSpace.gallery.ts` 副作用立即调用 `replaceWorkspaceLocation` 原地覆写了 Missions 的历史条目。
   - `BR-05`（`map@1` 底图警告横幅出现时底部标点与图例被裁切）：展开态样式对 `.msg-artifact-map-shell` 强制 `height: 100% !important`，未与上方警告横幅共享 flex 列高，导致地图外壳向下溢出视口并按溢出高度计算 `fitBounds`。
   - `BR-06`（`presentation@1` 概览与展开态工作区争夺 `Escape`）：Reveal 的概览退出未在捕获期阻断事件到达 `top-layer.ts` 的 `onEscapeBubble`，且帮助表在展开态仍标注 `ESC, O` 打开概览，与展开态 `Escape` 关闭语义矛盾。

---

## 15 项发现归属与修复矩阵

| ID | 级别 | 状态 | 目标文件 | 根因修复方案 |
| --- | --- | --- | --- | --- |
| `BQ-01` | P1 | `[CLEAN]` 本轮修复 | `packages/opencorvus/src/server/routes/gateway.ts` | 分离 `traceRequestID`（响应头）与业务 `actionRequestID`（优先取 `action.request_id.trim()`，缺省回退 `traceRequestID`），使网关 `create_task` 幂等键生效并支持 409 冲突检测 |
| `BQ-02` | P1 | `[CLEAN]` 本轮修复 | `packages/opencorvus/src/session/prompt/owner.ts`, `engine/abandoned-dispatch.ts`, `session/message-mutations.ts` | 新增 `SessionPromptOwner.releaseDeadSettledExecution` 与 `releaseDeadStandbyOrSettledInTransaction`；在孤儿派发终结、生命周期对账、已结算派发重放及 `assertPromptIdle` 中严格校验死亡与终态后释放死所有权 |
| `BQ-03` | P2 | `[CLEAN]` 本轮修复 | `packages/opencorvus/src/control/message.ts` | `request_id` 重放查找改用 `isSettledReplyToUserMessage`（覆盖终态失败回复），绝不再带已有 `existing.messageID` 重入 `SessionPrompt.prompt`；并按类型重抛已记录的 `ProviderModelNotFoundError` / 错误 |
| `BQ-04` | P2 | `[CLEAN]` 本轮修复 | `packages/opencorvus/src/control/message.ts`, `server/routes/panel.ts`, `server/routes/gateway.ts` | 在 `ControlMessage.assertPublicSessionAuthority` 与 `runOwned` 准入前通过 `Provider.getModel` 预校验 `input.model`，返回 HTTP 400 `ProviderModelNotFoundError`；同步更新 `/panel/message`、`/panel/message/stream` 与 `/gateway/control/message` OpenAPI 400 联合 schema |
| `BQ-05` | P2 | `[OVERLAPS_DIRTY]` 显式延期 | `packages/opencorvus/src/panel/capability.ts`（脏） | 并行任务正在拆分 `panel/capability.ts` -> `capability-schema.ts`，本轮不触碰，待并行改动合入后再补充 `panel_ui` `create_task` 必填 `productPillar` schema |
| `BQ-06` | P2 | `[CLEAN]` 本轮修复 | `packages/opencorvus/src/server/routes/gateway.ts` | 完善 `POST /gateway/control/action` OpenAPI `400`/`404`/`409` 错误联合契约，覆盖所有已触发和可达的领域错误类型 |
| `BQ-07` | P2 | `[CLEAN]` 本轮修复 | `packages/opencorvus/src/session/prompt/owner.ts`, `session/message-mutations.ts`, `cli/error.ts` | `BusyError` 新增结构化 `reason`（`"active" \| "live_peer_standby"`）与 `ownerPid`，在 `assertPromptIdle` 精准识别活体对端空闲待机并由 CLI `FormatError` 输出中英双语可操作提示 |
| `BQ-08` | P3 | `[CLEAN]` 本轮修复 | `packages/opencorvus/src/server/routes/gateway.ts` | 在 `validator("json", GatewayActionSchema)` 前引入基于 `PANEL_ACTIONS` 的轻量前置校验中间件，对已知但不属于网关能力的动作直接抛出 HTTP 403 `GatewayActionForbiddenError`，保留未知动作返回 400 |
| `BQ-09` | P3 | `[CLEAN]` 本轮修复 | `packages/opencorvus/src/cli/output/progress.ts` | 在 `emit()` 中将 `opts.quiet \|\| opts.stream === false` 静默判断提前至 `if (json)` 之前（保留交互请求事件与终态 `result`/`error`），使 `--no-stream` 与 `--quiet` 在 JSON 模式下同样抑制中间进度行 |
| `BR-01` | High | `[CLEAN]` 本轮修复 | `packages/overlay/src/components/interactive-artifact/univer-spreadsheet-adapter.js`, `utils/top-layer.ts` | `releaseFocusScope` 对瞬态 `null`/`body` 焦点转移采用微任务/动画帧延迟结算并支持重激活取消；`isolateWorkspaceBackground` 豁免 Univer `body` 内部编辑器门户节点 |
| `BR-02` | High | `[CLEAN]` 本轮修复 | `packages/overlay/src/store/conversation-ui.ts` | 在 `conversationUiStore` 增加按 `captureApiAuthority().revision` 隔离的 `standaloneArtifactDisplays`，当无活跃会话（如直达 Space）时无缝承接 `conversationArtifactDisplayState` 读写，同时 100% 保持会话内隔离契约 |
| `BR-03` | Medium | `[CLEAN]` 本轮修复 | `packages/overlay/src/components/FileChangesView.rows.tsx` | 在 `.git-row-actions` 与 `.change-row__viewed` 上阻断 `onFocusIn` 冒泡至 Kobalte `<ListboxItem>`/`<ListboxRoot>`，确保行操作按钮（含取消 Discard 弹窗回焦）保持焦点稳定不被选中行抢走 |
| `BR-04` | Medium | `[CLEAN]` 本轮修复 | `packages/overlay/src/app/artifact-space-actions.ts` | 首次由其他表面进入 Space 时调用 `pushWorkspaceLocation({ kind: "space", ... })` 推入独立历史条目，`ArtifactSpace.gallery.ts` 仅做同表面筛选替换，确保浏览器 Back 准确返回 Missions |
| `BR-05` | Medium | `[CLEAN]` 本轮修复 | `packages/overlay/src/styles/surfaces/messages.09-maps-notebooks.css` | 将展开态 `Map` 的 `.msg-artifact__body` 改为 flex 列布局，警告横幅 `flex: none`，`.msg-artifact-map-shell` 改为 `flex: 1 1 0; height: auto !important; min-height: 0;`，使地图与图例始终完整位于视口内且 `ResizeObserver` 自动精确重算 `fitMap()` |
| `BR-06` | Low | `[CLEAN]` 本轮修复 | `packages/overlay/src/components/interactive-artifact/PresentationArtifact.tsx` | 添加捕获期 `Escape` 处理器：概览开启时首按 `Escape` 仅退出概览并回焦 `host`（工作区保持开启），次按 `Escape` 关闭展开工作区；展开态帮助表将概览快捷键同步为 `O` |

---

## 验证计划

1. **后端正向契约测试**（`packages/opencorvus/test/harness-slices-bq-br-astra-remediation.test.ts`）：
   - 验证 `BQ-01`（网关 `create_task` 同 `request_id` 幂等重放与改负载 409 冲突）、`BQ-02`（孤儿派发结算后立即释放死 `SessionPromptOwner` + `assertPromptIdle` 回收遗留已结算死所有权且不碰未完成/活跃会话）、`BQ-03`/`BQ-04`（`/panel/message`、`/panel/message/stream`、`/gateway/control/message` 缺失模型预校验返回 400 `ProviderModelNotFoundError`，失败 `request_id` 重放不触发 `ImmutableContentError`）、`BQ-06`/`BQ-08`（已知面板专属动作返回 403 `GatewayActionForbiddenError`，未知动作返回 400，OpenAPI 声明覆盖实际错误码）、`BQ-07`（活体对端空闲待机触发带 `reason: "live_peer_standby"` 与 `ownerPid` 的 `BusyError` 且 CLI `FormatError` 输出明确指引）、`BQ-09`（`--no-stream --format json` 与 `--quiet --format json` 抑制中间事件并输出终态事件）。
2. **Overlay 纯逻辑测试**（`packages/overlay/test/slices-bq-br-coherence.test.ts`，零 UI 自动化测试）：
   - 验证 `BR-02`（无活跃会话时 `conversationArtifactDisplayState` 读写与 authority 隔离，且加载会话后保持原会话隔离）与 `BR-04`（`pushWorkspaceLocation` 与 Space 历史条目契约）。
3. **静态与构建门禁**：
   - `bun test --cwd packages/opencorvus test/harness-slices-bq-br-astra-remediation.test.ts test/cli/interactive-contracts.test.ts test/round16-slices-bi-bl-remediation.test.ts --timeout 120000`
   - `bun test --cwd packages/overlay test/slices-bq-br-coherence.test.ts test/conversation-ui-retention.test.ts test/artifact-reading-state.test.ts`
   - `bun run --cwd packages/opencorvus typecheck`、`bun run --cwd packages/overlay typecheck`、`check:i18n`、`check:css-tokens`、`check:module-topology`、`check:architecture-index`、`bun run --cwd packages/overlay build:vite`。
4. **可见 Chrome 实机视觉复核**（Node.js Playwright，`headless: false`，隔离端口 `18666`/`18667`，确认服务加载最新构建的 `packages/overlay/dist-vite` bundle）：
   - 逐项复现 `BR-01`–`BR-06` 的真实操作流并截图，人工使用 `read_file` 审阅全部 8 张验收截图，确认 0 页面异常与 0 残留端口进程。
5. **交付闭环**：
   - 按 `fix(opencorvus)` -> `fix(overlay)` -> `chore(sdk,web)`（`sync-from-head.ts` + `packages/sdk/js typecheck`）-> `docs(specs)`（回填本 spec 为 `Completed` 并更新两处 `specs/` README）四段精确路径提交；运行 `HEAD` 级门禁（`api:routes-check`、`docs:check`、`check:architecture-index`、`check:module-topology`），拉取合并 `origin/main` 后正常推送。

---

## Backfill Record（实施与验证实证回填）

### 1. 交付提交
- `e0f951004` — `fix(opencorvus)`: 根治 Slice BQ 8/9 项 `[CLEAN]` 缺陷（`BQ-01`, `BQ-02`, `BQ-03`, `BQ-04`, `BQ-06`, `BQ-07`, `BQ-08`, `BQ-09`；额外补齐 `tool/panel/schemas.ts` 非 UUID `requestID` 放行与 `cli/output/progress.ts` 终态 `result` 保留）并新增正向契约测试 `packages/opencorvus/test/harness-slices-bq-br-astra-remediation.test.ts`（`BQ-05` 因并行任务正拆分 `panel/capability.ts` 显式标记 `[OVERLAPS_DIRTY]` 延期）。
- `b09dec560` — `fix(overlay)`: 根治 Slice BR 6/6 项 `[CLEAN]` 缺陷（`BR-01`–`BR-06`，并在首轮实机截图发现 `batch()` 同步刷新 `replaceWorkspaceLocation` 早于 `pushWorkspaceLocation` 后将 `pushWorkspaceLocation` 提前至 `batch()` 之前彻底根治 `BR-04`；同时顺带修复阻断 `check:css-tokens` 的基线未定义令牌 `messages.07-tables-charts-diff.css:374` `--surface-alt` -> `--surface-inset`）并新增纯逻辑测试 `packages/overlay/test/slices-bq-br-coherence.test.ts`。
- `chore(sdk,web)`: 通过 `sync-from-head.ts` 从干净 `HEAD` 快照同步 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/*` 与中英 `packages/web/src/content/docs/{,zh-cn/}reference/api.mdx`，并完成 `packages/sdk/js typecheck` 0 错误验证。

### 2. 自动化测试与静态门禁实证
- `bun test --cwd packages/opencorvus test/harness-slices-bq-br-astra-remediation.test.ts --timeout 120000`：**6/6 PASS**（43 个断言，0 失败）。
- `bun test --cwd packages/opencorvus test/cli/interactive-contracts.test.ts -t "root prompt, piped input and JSON" --timeout 120000`：**1/1 PASS**（6 个断言，0 失败）。
- `bun test --cwd packages/opencorvus test/round16-slices-bi-bl-remediation.test.ts --timeout 120000`：**15/15 PASS**。
- `bun test --cwd packages/overlay test/slices-bq-br-coherence.test.ts test/conversation-ui-retention.test.ts test/artifact-reading-state.test.ts`：**31/31 PASS**（105 个断言，0 失败）。
- `bun run --cwd packages/opencorvus typecheck`：退出码 0（0 错误）。
- `bun run --cwd packages/overlay typecheck`：退出码 0（本任务改动文件 0 错误；随后出现的一处 `BrowserDockLive.session.ts` 报错经 `git status` 确认为并行任务未提交改动）。
- `bun run --cwd packages/sdk/js typecheck`：退出码 0（0 错误）。
- `bun run --cwd packages/overlay check:i18n`：PASS（2 locales, 6031 top-level keys）。
- `bun run --cwd packages/overlay check:css-tokens`：PASS（15215 references across 2 documents, 288 global tokens valid）。
- `bun run check:module-topology`：PASS（2121 modules, 0 static cycles, 0 server cycles）。
- `bun run check:architecture-index`：PASS。
- `bun run --cwd packages/overlay build:vite`：PASS（生成最新生产包 `assets/main-BTtDPnY6.js` / `assets/main-BJ9pT-s3.js`）。

### 3. 可见有头 Chrome 实机视觉复核实证（Node.js Playwright `headless: false`，隔离端口 `18666`，已逐张人工 `read_file` 审阅）
- `01-br01-formula-bar-edit-commits.png`（`BR-01`）：在 Space Inspector 中点击 `B3`、聚焦公式栏输入 `62` 并按 `Enter`，`B3` 实时提交为 `62`、`D3` 联动重算为 `186`、选区自然下移至 `B4`、`撤销` 启用且检查器保持打开无焦点窃取。
- `02a-br02-space-direct-dashboard-filter.png` 与 `02b-br02-space-direct-network-search.png`（`BR-02`）：直达 `/ui/?surface=space`（无活跃会话），看板筛选 `北区` 后显示 `2 / 5 行` 与仅 2 条柱图；关系网络搜索 `南京` 显示 `匹配 1 / 5 个节点` 并高亮聚焦 `南京`。
- `03-br03-git-discard-cancel-keeps-focus.png`（`BR-03`）：隔离 `project-beta` 中选中已暂存 `README.md` 后点击 `src/dispatch.ts` 丢弃按钮并按 `Escape` 取消，焦点环准确停留在 `src/dispatch.ts` 的 `git-discard-file` 按钮上（`aria-label="丢弃 src/dispatch.ts 的更改"`，未跳回 `README.md`），0 页面错误。
- `04-br04-space-back-returns-to-missions.png`（`BR-04`）：`Chat -> 多步任务 (Missions) -> 产物空间 (Space) -> 浏览器后退`，准确返回 `多步任务` 看板（`?surface=mission-board`），全部 5 条任务完整可见。
- `05-br05-map-fit-with-basemap-warning.png`（`BR-05`）：`1024×760` 视口阻断外网底图呈现顶部警告横幅，点击 `显示全部数据` 后全部 5 枚地标与左下角 `East line` 图例完整位于视口内，零底部裁切。
- `06a-br06-presentation-overview-open.png`、`06b-br06-presentation-escape-exits-overview.png`、`06c-br06-presentation-second-escape-closes-workspace.png`（`BR-06`）：展开态演示文稿按 `O` 打开概览，首按 `Escape` 仅退出概览回到第 1 页且展开工作区保持开启，次按 `Escape` 干净关闭工作区返回产物空间。
- 拆卸验证：`18666`/`18667` 端口 0 残留监听进程，0 页面未捕获异常。
