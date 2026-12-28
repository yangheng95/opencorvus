# OpenCorvus Harness 第二十六轮 Astra 实机深度审计与源码优化方案（Slices DA–DD，端口 18771–18785）

> 日期：2026-12-28（实机审计完成于 2026-12-29 Asia/Shanghai）
> 审计对象：OpenCorvus Harness（后端引擎、HTTP/WebSocket/SSE 服务、CLI、SQLite OCV2、Overlay Web UI）
> 隔离基线：`HEAD e7284ecb459c963e8ed1fa53d2086bc2de897131`（构建后已重编 `packages/overlay/dist-vite` 使前端产物与源码完全同步）
> 复验隔离端口：后端与复验端口 `18771`–`18775` / 严格流式 LLM Mock 端口 `18781`–`18785`

---

## Recall（原始要求、验收指标、硬约束、已读资料与全仓搜索结果）

### 1. 用户原始要求
- 指挥 Astra（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`）四路并行在隔离端口上进行 OpenCorvus Harness 实机只读深度审计，挖掘系统中的破碎感、矛盾感与任何历史债；
- 主 Agent 基于源码、持久化事实、流式事件与视觉截图独立核实全部发现的根因与工作区洁净度，落盘优化方案后直接对源码实施单事实来源根因优化并完成实机复验、精确提交与门禁推送。

### 2. 四路隔离实机只读审计总览（`nonStreamingCount = 0`）

| 切片 | 审计范围与端口 | 实机规模与证据 | Round 25 回归核验 | 确认缺陷（全 `[CLEAN]`） |
|---|---|---|---|---|
| **Slice DA** | Task/Mission/Session 控制面、重连、回退、压缩、连续目标、并发调度（`18771/18781`） | 1,141 次 HTTP、9,208 SSE 帧、630 次流式 LLM（`nonStreamingCount=0`）、87/87 洁净 SQLite 完整性巡检、9 次冷重启、`18771:OK 18781:OK` | `CW-02` PASS、`CW-05` PASS；`CW-01`/`CW-03`/`CW-06` 暴露空白体与标准重试头缺口 | **7 项**（`DA-01`–`DA-07`：2 P1、3 P2、2 P3） |
| **Slice DB** | CLI、Panel/Global Automations、Project/Auth/Channel/MCP/Skill/Provider/RSI 路由与持久化（`18772/18782`） | 775 次 HTTP、125 次 CLI、20 SSE、8 WS、383 次流式 LLM（`nonStreamingCount=0`）、8/8 洁净 SQLite 巡检、3 次冷重启、`18772:OK 18782:OK` | `CX-02`/`CX-03`/`CX-04`/`CX-07` PASS；扩展核查暴露 `DB-01`/`DB-02`/`DB-08`/`DB-09` | **11 项**（`DB-01`–`DB-11`：4 P1、6 P2、1 P3；其中 `DB-01` = `DA-03`） |
| **Slice DC** | Overlay Web UI 主会话、权限模式、侧聊、归档、Work Ledger、紧凑 125% 布局（`18773/18783`） | 331 组 PNG+JSON 实机凭据、770 次交互、24/24 桌面矩阵、133 次流式 LLM（`nonStreamingCount=0`）、0 `pageerror`/0 `console.error`、`18773:OK 18783:OK` | **10/11 PASS**（仅 `CY-04` 紧凑标题后缀截断为 `DC-05`） | **7 项**（`DC-01`–`DC-07`：1 High、4 Medium、2 Low） |
| **Slice DD** | Overlay Web UI 右侧 Dock 编辑器、外部修改冲突、Git Review、HTML 预览、终端搜索（`18774/18784`） | 230 组 PNG+JSON 实机凭据、644 次交互、24/24 桌面矩阵、23 次流式 LLM（`nonStreamingCount=0`）、0 `pageerror`、`18774:OK 18784:OK` | **6/6 PASS**（`CZ-01`–`CZ-06` 全通过） | **5 项**（`DD-01`–`DD-05`：3 Medium、2 Low） |

- **去重后总计**：**29 项唯一 `[CLEAN]` 实证缺陷**（**Wave 175 后端 17 项** + **Wave 176 Overlay Web UI 12 项**），0 项与脏基线文件或并发同行任务文件重叠。

### 3. 硬约束与不可违背边界
- 严格遵循 `AGENTS.md`：单事实来源根因修复，禁止 fallback、旧协议兼容层、影子状态、平行配置、无分析补丁；
- **共享机制横向审计硬约束**：对 `DA-01`（Task-root ingress 调度并发与物理租约释放）、`DA-07`（持久 Bus 出箱与实时状态事件顺序）、`DB-06/07`（项目配置禁用态写入拦截）执行全生产入口横向审计，确认所有 Task/Mission/Session/Worktree 入口统一收敛；
- 所有非 UI 改动配备聚焦正向契约测试（禁止负向测试）；严禁新增、修改或运行任何 UI 自动化测试；
- UI 复验必须在 Windows 上以 **Node.js Playwright 启动可见有头 Chromium**（`headless: false`、`--force-device-scale-factor=1`），直连真实后端构建产物 `http://127.0.0.1:18775/ui/` 与严格流式 Mock `http://127.0.0.1:18785`（`nonStreamingCount = 0`），绝不单独启动 Vite、绝不用 Bun 启动 Playwright，并逐张 `read_file` 人工视觉复核全部验收截图；
- 严禁修改、暂存或回退既有基线脏文件（`matrix.ts`、`experimental.ts`、`vcs.ts`、`en-US.json`、`zh-CN.json`、`.json`）以及任何并行同行任务的未提交修改；Wave 176 零改动 `en-US.json` / `zh-CN.json`；
- 所有提交走精确路径；推送前执行 `git fetch origin main && git merge origin/main --no-edit`（禁 rebase / force push / `--no-verify`），完整通过 `.husky/pre-push` 门禁。

### 4. 已读资料与全仓搜索核验摘要
- 完整阅读四路审计报告（`Slice-DA-Audit.md`、`Slice-DB-Audit.md`、`Slice-DC-Audit.md`、`Slice-DD-Audit.md`）并人工视觉审查了 `DC-01`–`DC-07` 与 `DD-01`–`DD-05` 全部 12 张原始缺陷 PNG 截图；
- 后端源码与横向搜索已核验：`engine/task-root-ingress-delivery.ts`、`engine/task-root-ingress-scan.ts`、`engine/task-root-ingress-reducer.ts`、`engine/task-root-fact-store.ts`、`engine/task-root-disposition.ts`、`engine/task-idle-settlement.ts`、`engine/task-observation.ts`、`engine/host-recovery.ts`、`orchestrator/agent.ts`、`orchestrator/loop.ts`、`session/runtime-contract.ts`、`server/routes/task-conversation.ts`、`server/error-handler.ts`、`server/validator.ts`、`server/routes/session/lifecycle.ts`、`server/routes/session/messages.ts`、`session/harness-driver.ts`、`session/inbox-runner.ts`、`continuous-goal/projection.ts`、`continuous-goal/store.ts`、`task-api/cancellation.ts`、`bus/index.ts`、`bus/bus-durable-runtime.ts`、`server/routes/project.ts`、`server/routes/auth.ts`、`auth/index.ts`、`cli/run-error.ts`、`cli/index.ts`、`cli/registry.ts`、`server/routes/channel.ts`、`channel/ingress/inspection.ts`、`config/project-write.ts`、`config/read.ts`、`config/project.ts`、`config/paths.ts`、`server/routes/config.ts`、`mcp/config-mutation.ts`、`conversation/capability.ts`、`skill/manager.ts`、`skill/mounts.ts`、`server/routes/conversation-capability.ts`、`server/routes/global.ts`、`server/routes/squad-updates.ts`、`server/routes/skill.ts`、`server/routes/provider.ts`、`server/routes/global-provider-routes.ts`、`server/routes/rsi.ts`；
- 全仓检索 `new TaskControlDriver`、`SessionRuntimeContractBusyError`、`claimOrchestratorPreparation`、`resolveIdempotentRequestID`、`OPENCORVUS_DISABLE_PROJECT_CONFIG`、`strict-command`、`ChannelIngress.inspect` 确认了全部定义与调用面。

---

## 共享机制横向审计结论

### 1. `DA-01` 调度并发与物理租约释放横向审计（Task / Mission / Session / Worktree）
- **生产入口审计**：全仓仅两处实例化 `TaskControlDriver`：
  1. `engine/host-recovery.ts:193`（Mission 恢复驱动）：其 `listGlobalMissionProcessRecoveryCandidates` 显式按 `{ scopeProjectID, directory }` 过滤，不同工作树目录不重叠扫描同一 Mission；
  2. `engine/task-root-ingress-delivery.ts:215`（Task 根控制面驱动）：按 `Instance.directory` 经 `createInstanceState` 创建独立驱动，但 `currentProjectFrontierSlice` 与 `currentProjectOwnsTask` 均按 `Instance.project.id` 选择整项目 Task。当同一项目同时打开主仓库与工作树目录时，两个 `TaskControlDriver` 并发扫描同一 `taskID`！
- **根因链（三层叠加）**：
  1. 同项目多目录（主仓 + 工作树）各持独立 `TaskControlDriver`，破坏了每 `taskID` 单扫描者串行不变式；
  2. `reduceTaskRootIngressFacts` 在 `validFinalReplyTurn` 写入 SQLite 后立即归约为 `resolved`（该纯事实归约是崩溃恢复正确性的必需，不可依赖未释放租约阻塞崩溃恢复），但进程内并发扫描者未检查 Orchestrator 根会话 `SessionRuntimeContractStore` 是否已物理释放，便直接：
     - 抢先落盘 `resolved` 处置并调用 `settleIdleTaskInTransaction` 发出 `task.settled`（比前一次执行 `agent.execution.lifecycle (terminal)` 早 1,056ms–3,383ms）；
     - 抢先为下一条排队消息获取可计费持久化 `task_root_ingress` 租约并调用 `runTaskIngress`；
  3. 此时前一次 Orchestrator 仍在执行 `waitForExecutionSettlement` 与 `SessionRuntimeContractStore.dispose(...)`，导致 `claimOrchestratorPreparation` 抛出 `SessionRuntimeContractBusyError`，`activate()` 错误释放租约却留下历史租约记录计入 `activationLimit = 4`，129ms 内连续耗尽 6 条已接收操作员消息。
- **单事实来源根治方案**：
  1. **`session/runtime-contract.ts`**：暴露 `isOccupied(sessionID)`（`contracts.has(sessionID) || runtimeContractOwners.has(sessionID)`）与 `whenReleased(sessionID)`（在 `contracts.delete` + `runtimeContractOwners.delete` / 最后一个 preparation claim 释放时触发一次等待者唤醒）；
  2. **`engine/task-root-ingress-delivery.ts`**：以 `Instance.project.id` 为键共享唯一 `TaskControlDriver`（带活跃目录集合与引用计数；主仓 worktree 优先用于 `reenter`，仅最后一个目录销毁时才 `dispose()` 驱动），彻底消除主仓/工作树多目录重复扫描同一项目与同一 Task；
  3. **`engine/task-root-ingress-scan.ts`**：在 `scanTaskRuntimeControlPlane` 进入 `resolved` 处置落盘（触发 `task.settled`）以及 `ready` 调用 `activate()` 申请计费租约前，统一检查任务根会话 `SessionRuntimeContractStore.isOccupied(rootSessionID)`；若本进程 Orchestrator 仍在占用或释放中，既不抢发 `task.settled` 也不申请消耗 `activationLimit` 的持久化租约，而是订阅 `SessionRuntimeContractStore.whenReleased(rootSessionID)` 触发一次单次后台重扫并返回有限等待 `wakeAt`（不标记 `noProgress`）。同时保留纯事实归约的崩溃恢复能力与真实启动失败的 4 次激活上限。

### 2. `DA-07` 持久事件与实时状态事件因果顺序横向审计
- `task-api/cancellation.ts:445-455` 写入 `task.stop.requested` 后显式写了 `await stopRequestedPub`，意图在中止子会话前先将 `task.stop.requested` 投递给实时总线；但 `bus/index.ts:96-100,215-218` 返回的是已解决的 `Promise.resolve()` 而把 `durable.drainAfterCommit` 放到异步后台，导致 `session.status (terminal/aborted)` 同步抢跑 `task.stop.requested` 6ms。
- **单事实来源根治**：在 `bus/index.ts` 暴露 `waitForPendingDurableDrain(occurrenceID)`（复用 `bus/bus-durable-runtime.ts:634` 现有函数，纯进程内事件派发、不阻塞外部网络），并在 `task-api/cancellation.ts` 事务提交后通过 `await Bus.waitForPendingPublication(stopRequestedPub)` 等待 `task.stop.requested` 落向本进程总线（并保留超时保护与非阻断容错），确保实时 SSE 先收到 `task.stop.requested` 再收到子会话 `terminal/aborted`，且取消流程永不因网络挂起。

### 3. `DB-06` / `DB-07` 项目配置禁用态写入一致性横向审计
- 当 `OPENCORVUS_DISABLE_PROJECT_CONFIG=1` 时，`config/paths.ts` 与 `config/project.ts` 将项目层排除在有效配置与技能发现之外，但此前仅 `server/routes/config.ts:157-164` 对 `permission_mode` 做了局部特判，导致 `PATCH /config` 其他字段、`PUT/DELETE /mcp`、`PATCH /chat|work/capability`、`PATCH /skill/mount (scope=project)`、`POST /skill/mount/batch`、`POST /skill/import-file` 全部静默写入无效磁盘状态并产生悬空引用。
- **单事实来源根治**：在 `config/project-write.ts` 定义统一 `ProjectConfigDisabledError`（`server/error-handler.ts` 映射为 HTTP `400`）与 `assertProjectConfigWritable()`，统一把关 `writeProjectPatch`、`mcp/config-mutation.ts`（在暂存凭证前）、`skill/manager.ts:importFile`（在创建目录前），并删除 `server/routes/config.ts` 中局部特判 `permission_mode` 的双源分支；全局配置与 `scope=session` 覆盖完全不受影响。

---

## Wave 175 实施计划 · 后端与 CLI（17 项唯一 `[CLEAN]` 根因修复）

| 编号 | 级别 | 涉及源码路径 | 根因与单事实来源修复方案 |
|---|---|---|---|
| **DA-01** | P1 | `session/runtime-contract.ts`、`engine/task-root-ingress-delivery.ts`、`engine/task-root-ingress-scan.ts` | 按 `project.id` 共享 `TaskControlDriver`；在 `SessionRuntimeContractStore` 增加 `isOccupied`/`whenReleased`；扫描器在 `resolved` 落盘与 `ready` 获取计费租约前统一等待物理释放并回调重扫。 |
| **DA-02** | P2 | `server/routes/task-conversation.ts` | 抽取共享 `conversationRewindWatermark(taskID, rewindCursor)`，同时用于 `/task/:taskID/conversation` 与 `/task/:taskID/conversation/session/:sessionID`，在回退态统一返回 `{ liveEpoch: 1, lastLiveSequence: 0 }`，清除回退后历史快照必过期并全量回补。 |
| **DA-03 / DB-01** | P1 | `server/error-handler.ts` | 在 `resolveIdempotentRequestID` 统一解析 `x-opencorvus-request-id`、`Idempotency-Key`、`X-Request-Id` 与请求体 ID；空值/逗号列表/超长/任意两处不一致一律 HTTP `400`，一致则归一化返回单一请求 ID，统一覆盖 `/panel/message*`、`/task*`、`/mission/*`、`/global/automations/*`、`/gateway/*`、`/session/*/inbox` 等全部入口。 |
| **DA-04** | P2 | `server/validator.ts` | 将 `validateOptionalJsonRequestBody` 中 `text.trim().length > 0` 改为 `text.length > 0`：仅严格 0 字节体回退为 `{}`，任何正长度空白体（空格/Tab/换行）均进入严格 JSON 解析并返回 HTTP `400`。 |
| **DA-05** | P2 | `server/routes/session/lifecycle.ts`、`server/routes/session/messages.ts` | 为 `POST /session/:id/abort`、`POST /session/:id/fork`、`POST /session/:id/summarize`、`POST /session/:id/rewind` 统一挂载 `validator("query", HttpEmptyQuery)`。 |
| **DA-06** | P3 | `continuous-goal/store.ts`、`session/harness-driver.ts` | 抽取 `pauseChatContinuousGoalOnAbort(sessionID)`（复用 `"owner-control"` 暂停事件与 `reason: "owner_cancelled"`）；当 `harness-driver` 执行无条件 `interrupt`（无 `expectedInputMessageID`/`expectedControlID`）且 `abortSession` 返回 `aborted: true` 时，将独立聊天会话的活跃连续目标原子暂停，消除轮间中止后仍自动续跑的断层。 |
| **DA-07** | P3 | `bus/index.ts`、`task-api/cancellation.ts` | 在 `Bus` 暴露 `waitForPendingPublication(pub)` 衔接 `waitForPendingDurableDrain(pub.occurrenceID)`；`task-api/cancellation.ts` 在取消子会话前等待 `task.stop.requested` 进程内持久派发完成（受短超时兜底、不阻断网络），使实时 SSE 遵循因果顺序。 |
| **DB-02** | P1 | `server/routes/project.ts` | 为 `DELETE /project/current` 与 `DELETE /project/:projectID` 挂载 `validator("query", HttpEmptyQuery)`，拒绝未知查询参数并防止误删项目。 |
| **DB-03** | P1 | `server/routes/auth.ts`、`auth/index.ts` | 为 `DELETE /auth/:providerID` 挂载 `validateEmptyOptionalJsonBody` 与 `validator("query", HttpEmptyQuery)`；为 `PUT /auth/:providerID` 挂载 `validator("query", HttpEmptyQuery)` 并将 `Auth.Oauth`/`Api`/`External`/`WellKnown` 全部 `.strict()` 化拒绝未知字段。 |
| **DB-04 / DB-11** | P1/P3 | `cli/run-error.ts`、`cli/index.ts` | 将 `strict-command` 纳入 `STRICT_BOOLEAN_FLAGS` 严格布尔预解析并在 `rootHelp()` 展示 `--strict-command`；从 `FORMAT_JSON_SUBCOMMANDS.session` 移除未注册的 `ls` 幽灵别名，使命令描述符、帮助文本与 JSON 错误格式化保持单一真相源。 |
| **DB-05** | P2 | `channel/ingress/inspection.ts`、`server/routes/channel.ts` | 在 `ChannelIngress.inspect` 中将路径定位 `{ platform, requestID }` 与查询选项解构分离，仅对查询部分执行 `ChannelIngressInspectionQuery.parse(query)`，彻底消除 `GET /channel/message/:platform/:requestID` 的 HTTP 500。 |
| **DB-06 / DB-07** | P2/P2 | `config/project-write.ts`、`server/error-handler.ts`、`server/routes/config.ts`、`mcp/config-mutation.ts`、`skill/manager.ts` | 统一通过 `assertProjectConfigWritable()` + `ProjectConfigDisabledError`（HTTP 400）拦截 `OPENCORVUS_DISABLE_PROJECT_CONFIG=1` 下的所有项目配置、MCP、原生能力分配、项目 Skill 导入与项目级挂载覆写写入，并移除 `config.ts` 局部 `permission_mode` 特判。 |
| **DB-08** | P2 | `server/routes/conversation-capability.ts`、`config.ts`、`global.ts`、`squad-updates.ts`、`skill.ts`、`provider.ts`、`global-provider-routes.ts`、`channel.ts` | 为全部 15 个遗漏路由统一挂载 `validator("query", HttpEmptyQuery)`（含 `GET/PATCH /chat|work/capability`、`PATCH /config`、`PATCH /global/config`、`POST /expert-squad/install-payload`、`POST /skill/import-file`、`PATCH /skill/mount`、`POST /skill/mount/batch`、`GET /provider/auth`、`/global/providers/auth`、`POST /provider/:id/test`、`/global/providers/:id/test`、`POST /channel/message`、`POST /channel/delivery`）。 |
| **DB-09** | P2 | `server/routes/rsi.ts` | 为 `/gateway/rsi/conversations/:correlationID/stream` 与 `/global/rsi/conversations/:correlationID/stream` 在 `requireConversation` 之前统一挂载 `validator("query", HttpEmptyQuery)`，拒绝未知查询返回 `400 invalid_request`。 |
| **DB-10** | P2 | `server/routes/channel.ts` | 为 `POST /channel/runtime/restart` 在 Profile/配置检查前挂载 `validateEmptyOptionalJsonBody`。 |

---

## Wave 176 实施计划 · Overlay Web UI（12 项唯一 `[CLEAN]` 根因修复，零编辑脏 i18n 文件）

| 编号 | 级别 | 涉及源码路径 | 根因与单事实来源修复方案 |
|---|---|---|---|
| **DC-01** | High | `services/permission-mode.ts`、`components/settings/PermissionsPanel.tsx`、`components/ComposerPermissionControl.tsx` | 将设置页作用域浏览（项目/全局）局部化在设置面板内，避免污染全局共享编辑目标；Composer 权限按钮标签与默认作用域始终由当前活跃会话已确认权限状态推导。 |
| **DC-02** | Medium | `components/ChatComposer.tsx`、`services/permission-mode.ts` | 权限反馈区执行 Retry 或 Dismiss 时，若焦点位于即将卸载的反馈按钮内则确定性交接回 Composer 权限触发器；对“已确认覆盖但提示”场景不提供冗余无操作 Retry PATCH，仅保留明确恢复或 Dismiss。 |
| **DC-03** | Medium | `components/SideChatPanel.tsx`、`app/composer-runtime.ts`、`app/selection-state.tsx` | 复用 `selection-state.tsx` 的主会话显露与聚焦路径，使紧凑单栏停靠态下点击 `Quote in main conversation` 自动退出覆盖、显现主对话并聚焦 `#chatTextarea`。 |
| **DC-04** | Medium | `components/settings/ArchivePanel.tsx` | 对保留历史墓碑状态 `receipt.status === "tombstoned"` 使用已有准确本地化状态文案（原始状态保留在详情展开中），零改动脏 `en-US.json`/`zh-CN.json`。 |
| **DC-05** | Medium | `App.chat-title.tsx`、`OverlayRoot.tsx`、`App.tsx`、`styles/surfaces/conversation.04-chat-header.css` | 向 `#chatViewTitle` 传递结构化 `DisambiguatedTitleParts`（`base` 省略 + 非收缩 `suffix`），使长标题 Task/Mission 在 `1100×760 125%` 紧凑页眉中仍完整保留 `(#short4)` 后缀。 |
| **DC-06** | Low | `utils/session-title.ts`、`components/work-ledger/views.tsx`、`components/work-ledger/rows.tsx` | 在 `utils/session-title.ts` 暴露带编号派生标题的结构化 `{ base, suffix, full }` 并接入 Work Ledger 的非收缩 `.work-row-title-suffix`。 |
| **DC-07** | Low | `styles/surfaces/work-ledger.css`、`styles/surfaces/conn-banner.css` | 修复 `1100×760 125%` 紧凑启动器双层滚轮嵌套与首行底部截断，保持单一滚动归属并让首条对话完整呈现。 |
| **DD-01** | Medium | `styles/surfaces/workspace.03c-comparison.css` | 将 `.file-editor-comparison-feedback` 调整为纵向或非横向溢出布局（说明文不收缩 + 动作按钮自然折行），在 `350px` 右侧 Dock 中恢复按钮零向右裁切。 |
| **DD-02** | Low | `components/file-editor/FileEditorPane.draft-actions.ts`、`FileEditorPane.disk-review.ts`、`FileEditorPane.controller.tsx`、`FileEditorPane.tsx` | Revert 清空本地草稿（`!dirty()`）后若仍存在磁盘偏离，清除陈旧 `save_conflict` 草稿冲突横幅，切换为已有 `file_editor.disk_update` + Compare & Reload 引导。 |
| **DD-03** | Low | `components/file-changes-model.tsx` | Git `Modified` 筛选提示按真实来源是否支持重命名检测推导：物理 `--no-renames` 模式下使用纯 Modified 标签，不再误称包含重命名文件。 |
| **DD-04** | Medium | `services/project-html.ts`、`services/project-html.preview.ts`、`components/WorkspaceHtmlPreview.tsx` | 拦截预览文档内未消费的相对路径 GET `<form>` 提交并路由至本地工作区文档解析器，同时拦截非 GET 或外部/宿主 404 表单提交，杜绝整帧导航至宿主 404。 |
| **DD-05** | Medium | `components/terminal/views.tsx`、`styles/surfaces/inspector.06-terminal.css` | 当终端搜索栏 `searchOpen()` 打开时，将 `Scroll to bottom` 按钮内联停靠至 `.terminal-panel__search-bar`（位于 xterm 文本区域外），关闭搜索栏后恢复浮动定位，彻底消除对首行文本的遮挡。 |

---

## 验证计划

1. **Wave 175 后端验证**：
   - 新增正向契约测试 `packages/opencorvus/test/round26-backend-astra-remediation.test.ts` 覆盖全部 17 项修复（零负向断言）；
   - 运行 `bun test packages/opencorvus/test/round26-backend-astra-remediation.test.ts packages/opencorvus/test/round25-backend-astra-remediation.test.ts` 及直接受影响旧测试（含 `harness-round11-astra-remediation.test.ts`、`task-control-liveness.test.ts`、`continuous-goal.test.ts`）；
   - 运行 `bun run --cwd packages/opencorvus typecheck` 与 `bun run check:module-topology`；
   - 按 `HEAD` 同步 OpenAPI / SDK / 双语文档 / Website Boundary（如有路由模式变更则同步提交）。
2. **Wave 176 Overlay Web UI 验证**：
   - 运行 `bun run --cwd packages/overlay typecheck && bun run --cwd packages/overlay check:i18n && bun run --cwd packages/overlay build`；
   - 在 scratch 目录编写 `verify-r26-ui.mjs`，以 **Windows Node.js Playwright 启动可见有头 Chromium**（`headless: false`、`--force-device-scale-factor=1`）访问真实构建后端 `http://127.0.0.1:18775/ui/`（搭配严格流式 Mock `127.0.0.1:18785`，断言 `nonStreamingCount === 0`、`pageErrors === []`、`consoleErrors === []`），覆盖全部 12 项（`DC-01`–`DC-07`、`DD-01`–`DD-05`）跨 EN/ZH、Light/Dark、`1440×900` 与 `1100×760`、`100%`/`125%` 缩放，并逐张通过 `read_file` 人工视觉复核所有验收截图；
   - 核实 `18771`–`18775` 与 `18781`–`18785` 全部空闲（`OK`）。
3. **归档与推送**：
   - 回填本方案交付台账，通过 `bun run check:architecture-index`；
   - `git fetch origin main && git merge origin/main --no-edit`，核查 `origin/main..HEAD` 后经完整 `.husky/pre-push` 推送至 `origin/main`。

---

## Delivery Ledger（已交付核验台账）

- **Wave 175（后端与 CLI 17 项 `[CLEAN]` 根因修复）**：已提交 `889d18311`（`32 files, +1049/-101`）
  - 正向契约测试 `packages/opencorvus/test/round26-backend-astra-remediation.test.ts`：**13 pass / 0 fail（118 次 `expect()` 断言）**；
  - 回归验证：`round25-backend-astra-remediation.test.ts`（3/3 pass）、`harness-round11-astra-remediation.test.ts`（9/9 pass）、`task-control-liveness.test.ts`（全通过）；
  - 静态与拓扑门禁：`bun run --cwd packages/opencorvus typecheck` 与 `bun run check:module-topology` 全部通过（2,151 模块、0 循环 SCC）。
- **Wave 176（Overlay Web UI 12 项 `[CLEAN]` 根因修复，零改动脏 i18n 文件）**：已提交 `8f013b27a`（`21 files, +566/-191`）
  - 静态与构建门禁：`bun run --cwd packages/overlay typecheck`、`bun run --cwd packages/overlay check:i18n`（2 locales, 6,077 keys）与 `bun run --cwd packages/overlay build`（`main-BS2lBAiU.js`，renderer public surface check passed）全部退出 0；
  - Windows Node.js Playwright **可见有头 Chromium** 端到端实机复验（直连构建后端 `http://127.0.0.1:18775/ui/` 与严格流式 Mock `127.0.0.1:18785`）：**13/13 全项 PASS**（`DC-01`–`DC-07` + `DC-07-ZH`、`DD-01`–`DD-05`），**34 次严格流式调用（`nonStreamingCount = 0`）**、**0 `pageerror` / 0 意外 `console.error`**、`PORT 18775: OK`、`PORT 18785: OK`，全部验收 PNG 截图均经人工视觉逐张核验确认。
- **OpenAPI / JS SDK / 双语 API 文档 / Website Boundary 同步**：已提交 `78174f800`（`6 files`；纯洁快照验证 `api:routes-check ok` 73 files / 14 streams、`docs:check ok` 484 ops / 29 groups、`website-boundary` 87 declarations、`module-topology ok`、`packages/sdk/js` 与 `packages/overlay` `tsc --noEmit` 全退出 0）。
- **方案与双 README 归档**：随本提交完成索引归档并通过 `bun run check:architecture-index`。
