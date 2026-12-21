# 可视化端到端审计与调度 / UI 缺陷根因修复方案

## Recall

- **用户原始要求**：「现在开始进行可视化的端到端测试，确保框架没有调度和ui以及任何可见的bug」（后续确认「继续」允许非沙箱本地验收）。
- **验收目标**：
  1. 在真实 OpenCorvus 开发模式服务（隔离 `OPENCORVUS_HOME`，不污染生产库）与 Windows Node.js 可见图形界面（Graphical User Interface，GUI；Playwright Chromium `headless: false`，1440×900 2x 高分屏）上，使用真实流式大语言模型（Large Language Model，LLM；`openai/gpt-6.1-sol`）完整覆盖核心工作流与次级界面。
  2. 核实调度、运行时队列（`SessionInbox`）、停止/恢复、子代理委派（`SubagentRuntime`）、多 Agent（智能体）专家团任务（Expert Squad Task）、Mission（任务编排会话）草稿/编辑/派发/子任务双向唤醒、右侧工作台停靠栏（Explorer 文件浏览、文件编辑、超文本标记语言〔HyperText Markup Language，HTML〕实时预览、代码差异审查 Review、子代理会话 Agents、侧边对话 Side Chat）、命令面板、收件箱、全部设置页、浅色/深色主题、英文/简体中文国际化（Internationalization，i18n）及服务重启恢复。
  3. 对审计发现的全部真实缺陷完成根因分析、共性横向排查、单源根因修复、聚焦正向非用户界面（User Interface，UI）单元测试、前端重新构建，并在可见浏览器中重新实测并逐张审阅截图确认关闭；全流程无未预期控制台报错、页面未捕获异常或超文本传输协议（HyperText Transfer Protocol，HTTP）4xx/5xx 请求。
- **硬约束（摘自 `AGENTS.md`）**：
  - 方案先落盘至 `specs/records/2026-12/` 并同步更新 `specs/README.md` 与 `specs/records/2026-12/README.md`，再修改仓库代码。
  - 禁止新增、修改或运行任何 UI 自动化测试（含文档对象模型〔Document Object Model，DOM〕渲染测试、快照、Playwright test、源码文案断言等）；UI 验收仅通过真实可见页面交互与截图人工视觉复核完成。
  - 每项能力保持单一事实来源，禁止后备兼容层、双源或仅遮蔽症状的补丁。
  - 凭据隔离验收同时复制 `auth.json` 与 `models.json`，不向日志、规格或提交泄露任何凭据内容；验收结束后清理临时目录中的凭据副本。
  - 保留工作区中本任务之前已存在的无关变更（[`script/video/minimax-h3-mission-promo/...`](https://github.com/yangheng95/opencorvus/tree/351d45486a44b2e2a10736026a73efe45cfface0/script/video/minimax-h3-mission-promo) 与 [`specs/artifacts/2026-08-*`](https://github.com/yangheng95/opencorvus/tree/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts) 删除），绝不混入提交。
- **已读核心资料与代码**：
  - `packages/opencorvus/src/session/status.ts`、`packages/opencorvus/src/session/loop.ts`、`packages/opencorvus/src/session/lifecycle.ts`、`packages/opencorvus/src/session/conversation-turn-adapter.ts`、`packages/opencorvus/src/session/inbox.ts`、`packages/opencorvus/src/session/inbox-admission.ts`、`packages/opencorvus/src/session/processor.ts`
  - `packages/opencorvus/src/work-ledger/projection.ts`、`packages/opencorvus/src/server/routes/work-ledger.ts`、`packages/opencorvus/src/mission/projection.ts`、`packages/opencorvus/src/workbench/board.ts`、`packages/opencorvus/src/server/routes/orchestrator.ts`
  - `packages/opencorvus/src/expert-squad/manager.ts`、`packages/opencorvus/src/server/routes/expert-squad.ts`、`packages/opencorvus/src/intent/request-prompt.ts`
  - `packages/overlay/src/main.tsx`、`packages/overlay/src/components/WorkLedger.tsx`、`packages/overlay/src/components/TaskStatusHeader.tsx`、`packages/overlay/src/components/ChatComposer.tsx`、`packages/overlay/src/components/ui/Tooltip.tsx`、`packages/overlay/src/components/FloatingStatusHud.tsx`、`packages/overlay/src/utils/floating-status-telemetry.ts`、`packages/overlay/src/utils/subagent-presentation.ts`、`packages/overlay/src/utils/tool.ts`、`packages/overlay/src/components/MissionBoard.tsx`、`packages/overlay/src/styles/surfaces/mission-board.css`、`packages/overlay/src/components/settings/ExpertSquadPanel.tsx`
  - `node_modules/.bun/@kobalte+core@0.13.11.../src/tooltip/*`、`node_modules/.bun/solid-presence@0.1.8.../dist/index.js`
- **基线检查与环境预检**：
  - 全部仓库静态/契约检查基线通过：`check:css-tokens`、`check:i18n`（2 语言 3784 键）、`check:renderer-surface`、`check:database-migrations`（目标 v21）、`check:control-state-redundancy`、`check:control-lease-owners`、`check:architecture-index`、`api:routes-check`（36 路由文件）、`docs:check`（362 操作 / 26 分组）、`check:sdk-imports`、`check:ai-runtime`。
  - 修复本地损坏缓存 `.cache/work-artifact-runtime/.../officecli.exe` 后 `prepare:work-artifacts` 退出码 0。
  - 首轮可视化端到端审计共在隔离运行环境（`alpha-ledger` 与 `beta-inventory` 两个独立 Git 测试项目）完成 65 张 2x 真实截图人工视觉审阅，覆盖全部核心交互路径。

---

## 一、确认缺陷清单与根因 / 影响面分析

### 缺陷 #1（调度 / 生命周期 / 状态同步）：`SessionInbox` 排队切轮时输入栏与侧边栏误跌回空闲态

- **可观察现象**：
  - 在 Work 会话运行 Turn 1 时通过 `QueueDock` 排队 Turn 2；Turn 1 结束交接至 Turn 2 期间（截图 `12-work-two-turns-complete.png` 及时间线采样 `task-206` 第 17 秒）：
    - 顶部状态头（`TaskStatusHeader`）显示 `Running`，消息流显示 `Thinking`，底部平视显示器（Head-Up Display，HUD）显示 `2 turns 15 steps · 1 running`；
    - 但同时底部输入栏（`ChatComposer`）跌回空闲态（占位提示 `Add a thought, or keep working…`、灰色禁用发送按钮、无停止按钮、无 `Queue` 切换按钮），左侧边栏（`WorkLedger`）也丢失运行转圈指示。
- **直接触发点与控制流根因（前后端耦合双因）**：
  1. **后端生命周期交接窗口失真（`packages/opencorvus/src/session/loop.ts`、`status.ts`、`lifecycle.ts`、`mission/projection.ts`）**：
     - 在真实生产路径下，普通对话/Work/Mission 回合完成（`finish: "stop"`）时 `SessionProcessor.process()`（`processor.ts:2314`）返回 `"continue"` 而非 `"stop"`，因此交接实际发生在 `loop.ts:1451-1485`（而非 `loop.ts:1687` 的 `finalizePrompt`）。
     - 下一轮循环顶部，`attachedTargets` 仍包含 Turn N（因 `flushCallbacks` 尚未调用），导致 `!attachedTargets.has(lastUser.id)` 为 `false` 并跳过 `tryAdmitNextTurnInbox`，直接落入 `shouldEnterStandby` → `beginStandby`：先清空活跃态并发布 `{ type: "idle" }`（使 `GET /work-ledger/selection` 返回 `status: "idle"`，在截图 `78a` 与 `task-1062` 中复现约 150-200ms 标题栏与输入栏闪回空闲），随后 `waitForUserMessage` 立即发现 `SessionInbox` / `pendingDelivery` 有待处理输入才唤醒续跑。
     - 此外，在 `finalizePrompt`（`turn === "stop"`）与 `beginExecutionOccurrence` → `resolveTools` 准备阶段，`executionStates[sessionID]` 在 `SessionStatus.set(..., { type: "streaming" })` 前亦为空，需要由进程内延续态衔接。
  2. **前端双源状态读取与侧边栏刷新防抖饥饿（`packages/overlay/src/main.tsx`、`components/WorkLedger.tsx`）**：
     - `TaskStatusHeader` 读取当前会话的权威单条查询 `selectedItem()`（`GET /work-ledger/selection/...`，立即合并刷新、无防抖、不中止在途请求），而 `composerStopAction`（`main.tsx:2631-2671`）忽略 `selectedItem()`，仅读取侧边栏列表写入的 `runtimeRows`（`workLedgerSessionInterruptible` / `workLedgerSessionExecution`）。
     - `WorkLedger.tsx:1219-1288` 对列表刷新采用每次事件重置 120ms 定时器且 `controller?.abort()` 强杀在途请求的策略，事件密集时不仅先抓到交接空窗的 `idle`，后续 `streaming` 刷新还会被新事件反复重置或中止，造成侧边栏与输入栏长时间滞后于顶部状态头与消息流。
- **共享机制横向审计（按 `AGENTS.md` 硬约束覆盖全部入口）**：
  - **全部生产入口**：交互式 Chat / Work（`SessionInbox` `next_turn` 与 `next_step`）、Mission（排队消息 + 子任务完成唤醒）、Task Orchestrator / Worker（`SessionRuntimeContract` 唤醒）、压缩/手动摘要控制（`SessionControl`）。
  - **单轮 occurrence 语义保护**：Turn N 的单轮事实 `(sessionID, TurnNUserMsgID)` 仍须通过 `settleAcceptedExecutionOccurrence` 释放 `waitForExecutionSettlement` 等按轮等待者，不可破坏单轮终态契约。
  - **终态收敛与重启安全**：
    - 仅当 `finalizePrompt` 确认 `!abort.aborted` 且存在待续工作（`continueWork === true`）时，才在当前 `promptGenerationOwner` 上标记交接延续态（`continuing`）；无后续工作的终态轮次不标记，立即收敛为 `idle`。
    - `beginStandby`、任意 `terminal` 写入、`finishPromptGeneration`、`release` 均同步清除延续态；状态纯进程内保存，服务重启后必然为空，绝不伪造重启后运行态。
  - **多项目与串并行隔离**：延续态按 `sessionID` + `promptGenerationOwner`（`AbortSignal`）严格绑定，与其它会话及项目完全隔离。
- **修复方案**：
  1. `packages/opencorvus/src/session/status.ts`：新增进程内 `continuingPromptOwners` 跟踪（仅对当前 `promptGenerationOwner` 生效），提供 `markContinuingPromptGeneration(sessionID, owner)` 与 `isActive(sessionID)`（`isExecuting(get(sessionID)) || isContinuing(sessionID)`）；在 `set(..., streaming/retry/terminal)`、`beginStandby`（通过显式 `clearContinuing` 或进入 `idle` 且非交接时）、`finishPromptGeneration`、`release` 时清除，防止任何路径滞留活跃态。
  2. `packages/opencorvus/src/session/loop.ts`：
     - 提取 `hasContinuationWork` 供 `finalizePrompt` / `publishTerminalResult` 共用；若存在续跑工作，先标记 `SessionStatus.markContinuingPromptGeneration(sessionID, abort)` 再执行 `settleAcceptedExecutionOccurrence`，保证交接窗口内 `SessionStatus.isActive(sessionID)` 恒为 `true`；无续跑工作时立即清除延续态并正常结算为 `idle`。
     - 在 `loop.ts:1487` 调用 `SessionStatus.beginExecutionOccurrence(sessionID, lastUser.id, abort)` 后调用进程内 `SessionStatus.markContinuingPromptGeneration(sessionID, abort)`（**严禁**在此处提前调用 `SessionStatus.set(..., { type: "streaming" })` 写入 `protocol_event`，详见下方缺陷 #12 根因约束），既消除准备阶段（标题、权限与工具面解析）的虚假 `idle` 空窗，又严格遵守 `beginAssistantReplyWithCommit` 先于执行生命周期事件落库的不变量；`loop.ts:878` 保持在 `Session.beginAssistantReplyWithCommit` 之后无条件发布 `{ type: "streaming" }`。
     - `beginStandby` 中先清除延续态再写入 `idle`。
  3. `packages/opencorvus/src/session/lifecycle.ts`、`packages/opencorvus/src/mission/projection.ts`、`packages/opencorvus/src/engine/task-observation.ts` 与 `packages/opencorvus/src/status/task-status-snapshot.ts`：
     - 统一以 `SessionStatus.isActive(sessionID)` 判定执行活跃态，保留单轮 `terminal` 与 `sessionConversationExecutionEvents` 精确单 occurrence 语义不变。
  4. `packages/overlay/src/main.tsx`：`composerStopAction` 优先读取当前会话的权威单源 `selectedItem()`（与 `TaskStatusHeader` 完全一致），仅在 `selectedItem()` 尚未加载时参考 `workLedgerSessionExecution(sessionID)`。
  5. `packages/overlay/src/components/WorkLedger.tsx`：移除每次刷新事件强杀在途 `GET /work-ledger` 请求及无限重置防抖定时器的行为；改为同权威版本下合并排队（`reloadPending` + `reloadQueued`）与有界延迟触发，确保状态变更总能迅速收敛。

---

### 缺陷 #12（高危调度 / 持久化顺序回归）：带 `pendingDelivery: true` 的入站消息触发 SQLite 不可变触发器报错 HTTP 500

- **可观察现象**：
  - 复验缺陷 #1/#3 期间，Turn B（通过 `SessionInbox` `next_turn` 交接完成）于 `1797061826442` 发布 `idle`；1.06 秒后提交 Turn C（`POST /session/ses_hjqwwWGwdRah0IKgNcSN/message`，`msg_1db630b6-d3c5-4cd5-8465-ae3396e987c3`）直接返回 **HTTP 500 Internal Server Error**，对话流展示错误卡片 `message: accepted Task-root causal facts are immutable`，且用户消息永久停留在 `1 条待处理`（`pendingDelivery: true`）。
  - 同期回跑既有后端契约测试 `packages/opencorvus/test/server/session-prompt-idempotency.test.ts` 中 `settles every overlapping caller from one durable delivered-batch reply` 同样失败卡死，证实为共性调度回归。
- **直接触发点与根因（100% SQLite 持久化事实与代码证据证实）**：
  1. 当用户消息在上一轮 prompt owner 尚未完全释放前落库（例如并发重叠发送、等待 `releaseManagedWorktreeSessionOwner` 释放 Git 锁、或会话处于 standby），`markPendingDeliveryIfTurnInFlight`（`packages/opencorvus/src/session/prompt/parts.ts:789-795`）按设计为该用户消息写入 `pendingDelivery: true`。
  2. `packages/opencorvus/src/storage/ddl.ts:3883-3897` 的数据库触发器 `task_root_source_message_no_update` 规定：一旦 `protocol_event` 中存在任意 `json_extract(payload,'$.inputMessageID') = OLD.id` 的记录，该 `message` 行的任意原地更新（`UPDATE`）均会被 SQLite 拒绝并抛出 `message: accepted Task-root causal facts are immutable`。
  3. 因此 `packages/opencorvus/src/session/index.ts:1758-1761` 明确约束：循环必须先通过 `Session.beginAssistantReplyWithCommit`（`loop.ts:849`）在同一事务中插入助手消息并清除 `acceptedInputMessageIDs` 上所有 `pendingDelivery: true` 标记，**之后**才能在 `loop.ts:878` 发布 `agent.execution.lifecycle`（`SessionStatus.set(..., { type: "streaming" })`）。
  4. 缺陷 #1 首次尝试修复时在 `loop.ts:1488-1490`（`beginExecutionOccurrence` 之后、`beforeTurn` / `beginAssistantReplyWithCommit` 之前）提前调用了 `await SessionStatus.set(sessionID, { type: "streaming" })`，导致先向 `protocol_event` 写入了含 `inputMessageID: lastUser.id` 的事件（`pev_g0VdZYHyc00saYvwapKK`），冻结了 `lastUser` 行，紧接着 79ms 后 `beginAssistantReplyWithCommit` 试图清除 `pendingDelivery: true` 即被数据库触发器直接中止。
- **共享机制横向审计**：
  - **全部生产入口**：直接 `POST /session/:id/message` 并发提交、上一轮 `finish()` 释放 worktree 期间提交、Standby 唤醒、`SessionInbox` `next_turn` / `next_step` 交接、Compaction 续跑、Mission 与 Task Orchestrator/Worker 续跑。
  - **严格顺序不变量**：所有 `SessionLoop` 执行轮次在 `Session.beginAssistantReplyWithCommit` 完成前不得向 `protocol_event` 写入绑定 `lastUser.id` 的 `streaming` 生命周期事件；准备与交接期的进程内活跃态仅由 `SessionStatus.markContinuingPromptGeneration` 表达（纯进程内、不写 `protocol_event`、重启自然清空、`abort`/`standby`/`terminal`/`finish` 均确定性清除）。
- **修复方案**：
  1. 移除 `packages/opencorvus/src/session/loop.ts:1488-1490` 的提前 `SessionStatus.set(..., { type: "streaming" })`，改为在 `SessionStatus.beginExecutionOccurrence(sessionID, lastUser.id, abort)` 后调用 `SessionStatus.markContinuingPromptGeneration(sessionID, abort)`。
  2. 恢复 `packages/opencorvus/src/session/loop.ts:878` 在 `Session.beginAssistantReplyWithCommit` 之后无条件调用 `SessionStatus.set(stepInput.sessionID, { type: "streaming" }, { promptGenerationOwner: stepInput.abort })`（同时原子清除 `continuingPromptOwners` 并写入 `executionStates`）。
  3. 同步将 `packages/opencorvus/src/engine/task-observation.ts` 与 `packages/opencorvus/src/status/task-status-snapshot.ts` 的活跃判断统一为 `SessionStatus.isActive(sessionID)`。
  4. 补齐正向单元测试：验证 `SessionInbox` `next_turn` 交接后紧接发送带 `pendingDelivery: true` 的后续用户消息可 200 正常完成、无任何不可变触发器错误，并重跑 `session-pending-delivery.test.ts`、`session-loop-execution-occurrence.test.ts`、`session-prompt-idempotency.test.ts` 与 `session-inbox.test.ts`。

---

### 缺陷 #2（子代理呈现）：子代理进度卡片泄漏流式工具原始半截 JSON，且任务标题误显示裸 `"Task request:"`

- **可观察现象**：
  - 截图 `20c`、`21`、`22` 中，运行中子代理卡片底行出现 `Write file · {"operation":{"filePath":"C:\\Users\\hengu\\...`、`browser_evaluate · {"sessionId":"sess_6e4d55c504b5","expression":"(() => {const expected=['3` 等原始流式半截 JavaScript 对象表示法（JavaScript Object Notation，JSON）参数。
  - 截图 `37`、`38` 中，专家团子任务 worker（`dynamic-builder`）进度卡片标题仅显示一行孤立的 `Task request:`，看不到真实任务目标。
- **直接触发点与根因**：
  1. `packages/overlay/src/components/CardParts.tsx:284-289` 已显式对 `tool.status === "pending"` 隐藏不完整的流式参数（`if (tool.status === "pending") return ""`），但 `packages/overlay/src/utils/subagent-presentation.ts:240-251` 直接将 `describeCurrentToolPart([part], input.directory)` 的 `display.detail` 输出到进度行，而 `packages/overlay/src/utils/tool.ts:804-805` 在工具 `pending` 阶段返回 `shortValue(safeState.raw)`（半截 JSON）。同时 `card-tree.ts:270` 与 `card-tree-stats.ts:119` 也直接调用 `displayToolDetail` 展示折叠预览。
  2. `packages/overlay/src/utils/subagent-presentation.ts:308-343` 的 `CANONICAL_DISPATCH_SECTIONS` 仅匹配 `## Current guidance`，未匹配真实 worker 提示词中的 `## Current Implementation Guidance` 等子标题；回退到 `# Request` 后，`renderUserRequestSection`（`packages/opencorvus/src/intent/request-prompt.ts:21-25`）首行为 `Task request:`、次行为权限溯源说明 `Semantic authority follows real participant provenance...`，两者均未被 `DISPATCH_BOILERPLATE_LINES` / `cleanHeadlineLine` 过滤，导致首行直接命中 `"Task request:"`。
- **修复方案**：
  1. `packages/overlay/src/utils/subagent-presentation.ts`：
     - `subagentProgressEvents` 中对 `display.status === "pending"` 不输出未完成的原始参数详情（`detail: display.status === "pending" ? "" : compactProgressText(display.detail, 120)`），与 `CardParts.tsx` 保持一致（完整流式载荷仍归属展开态 `ToolPayload`）。
     - `CANONICAL_DISPATCH_SECTIONS` 扩展首条正则为 `/^#{1,3}\s+Current(?:\s+\w+)*\s+guidance\s*$/i`（覆盖 `## Current Implementation Guidance` 等规范委派引导段落）。
     - `DISPATCH_BOILERPLATE_LINES` 增加 `/^Task request:\s*$/i` 与 `/^Semantic authority follows real participant provenance\b/i`，避免回退 `# Request` 时捕获标签或样板句。
  2. 检查 `card-tree.ts:270` 与 `card-tree-stats.ts:119`：对 `state.status === "pending"` 同样避免把未完成 `state.raw` 半截 JSON 暴露到折叠单行预览。

---

### 缺陷 #3（高可见 UI 缺陷）：输入栏停止按钮提示气泡（Tooltip）永久卡死并遮挡界面

- **可观察现象**：
  - 9 张截图（`20b`、`20c`、`21`、`22`、`23`、`24`、`34`、`37`、`38`、`42`）反复出现：即使鼠标远在侧边栏、焦点位于其他控件，只要进入任何运行中会话/Mission/Task，停止按钮的 `.oc-tooltip` 气泡立即弹出并卡死在界面右下角（甚至遮挡右侧停靠栏内容），直至执行结束才因条件卸载隐藏，下次运行又立即复活。
- **100% 实测证实的根因链路**：
  1. `packages/overlay/src/components/ChatComposer.tsx:2043-2072` 在 `<Tooltip.Root disabled={!stopMode()}>` 内部用 `<Show when={stopMode()}>{stopTooltip()}</Show>` 条件挂载/卸载 `<Tooltip.Portal><Tooltip.Content>`。
  2. 当用户悬停停止按钮打开提示气泡后，如果会话在鼠标移开前结束（`stopMode()` 由 `true` 变为 `false`）：
     - Kobalte `TooltipRoot` 未监听 `disabled` 变化关闭 `disclosureState`，因此 `disclosureState.isOpen()` 仍为 `true`；
     - 同时 `<Show when={stopMode()}>` 销毁并从 DOM 分离 `.oc-tooltip` 节点，而 Kobalte `contentRef()` 仍指向该已分离节点。
  3. 随后用户移开鼠标，`disclosureState.isOpen()` 由 `true` 变为 `false`：
     - `solid-presence@0.1.8` 读取 `getComputedStyle(detachedEl).animationName ?? "none"`；Chromium 对已分离节点返回空字符串 `""`（并非 `undefined`，`??` 不触发），导致 `"" === "none"` 为 `false` 且 `"none" !== ""` 为 `true`；
     - `solid-presence` 误判节点正在播放退出动画，将 `presentState` 置为 `"hiding"`；由于已分离节点永不触发 `animationend`，`contentPresent()` 永久锁死为 `true`！
  4. 此后整个应用生命周期内，每当任意 Chat/Mission/Task 的 `stopMode()` 变为 `true`，`<Show when={stopMode()}>` 重新挂载 `<Tooltip.Portal><Tooltip.Content>`，直接读到 `contentPresent() === true`，在 `isOpen() === false`（`data-closed=""`）的状态下强制渲染并永久卡死。
- **横向影响**：仓内其余使用 `<Tooltip.Root disabled={...}>` 的组件（`ComposerModelSelector.tsx`、`QueueDock.tsx`）若在打开态变为 `disabled`，同样会滞留未关闭状态。
- **修复方案（统一原语 + 清理调用点）**：
  1. `packages/overlay/src/components/ui/Tooltip.tsx`：封装 `TooltipRoot`，当 `disabled` 为 `true` 时确定性受控关闭（`open={false}`，并在非受控模式下同步将内部打开信号复位为 `false`），根治全站所有 `<Tooltip.Root disabled={...}>` 的禁态滞留问题。
  2. `packages/overlay/src/components/ChatComposer.tsx:2043-2072`：移除包裹 `<Tooltip.Portal>` 的 `<Show when={stopMode()}>`，保持 `<Tooltip.Portal><Tooltip.Content>{stopDescription()}</Tooltip.Content></Tooltip.Portal>` 为稳定子节点，并由 `disabled={!stopMode() || !stopDescription()}` 控制显示生命周期，杜绝打开态下提前卸载 DOM 污染 `solid-presence`。

---

### 缺陷 #5（布局缺陷）：Mission Board 列表视图草稿按钮被纵向拉伸为 104px 巨型方块

- **可观察现象**：
  - 截图 `29b-mission-board-draft-list.png` 与 `31b-mission-draft-saved.png` 中，列表模式下的 `Edit request` 与 `Start` 按钮各高约 104px，把整张草稿卡片撑高至 ~240px（看板模式 `30-mission-board-draft-kanban.png` 则正常紧凑）。
- **直接根因**：
  - `packages/overlay/src/styles/surfaces/mission-board.css:616-619` 定义 `.mission-board-card__draft-controls > .oc-button { flex: 1 1 calc(104px * var(--ui-scale)); }`（在看板横向排列时表示最小宽度 104px）；
  - 第 763-766 行在列表视图将 `.mission-board[data-layout="list"] .mission-board-card__draft-controls` 改为 `flex-direction: column; align-items: stretch;` 时未重置子按钮 `flex`，导致主轴切换为纵向后 `flex-basis: 104px` 直接变成 104px 垂直高度。
- **修复方案**：
  - 在 `packages/overlay/src/styles/surfaces/mission-board.css` 中新增 `.mission-board[data-layout="list"] .mission-board-card__draft-controls > .oc-button { flex: 0 0 auto; }`。

---

### 缺陷 #6（遥测数据失真）：专家团 Task 页面底部 HUD 始终显示 `0 turns 0 steps`（`0 轮 0 步`）

- **可观察现象**：
  - 截图 `37`、`38`、`39`、`42`、`43`、`44`、`60` 中，专家团任务 `tsk_g00VdZLHKg00kow1mPnH` 实际已完成多轮编排与子代理执行（实测 Orchestrator Session `ses_-zUMQeg2TzzJgId0GLXp` 有 7 条 user 消息、4 条 assistant 消息、522K prompt tokens），但底部 HUD 始终显示 `0 turns 0 steps` / `0 轮 0 步`。
- **直接根因**：
  - `packages/overlay/src/components/FloatingStatusHud.tsx:52-67` 中 `activeConversationSessionTarget()` 对 `source.kind === "task"` 直接读取 `board.task.sessionID`（Task 根 Session `ses_-zUMQeiFMzz3CMO9h9F9`，该根会话本身不承载对话消息，实际编排轮次全部在 `board.sessionInvocationTopology.nodes` 中 `kind === "orchestrator"` 的子 Session 中）。
- **修复方案**：
  - 在 `packages/overlay/src/utils/floating-status-telemetry.ts` 提取纯函数 `resolveConversationContextSessionTarget`，在 `FloatingStatusHud.tsx` 中调用：当 `source.kind === "task"` 时，优先选取 `board.sessionInvocationTopology.nodes` 中 `kind === "orchestrator"` 节点的 `sessionID`（仅在编排会话尚未创建时回退 `board.task.sessionID`）；`contextRefreshTarget` 同步监听该 Orchestrator Session 的消息标识，确保每轮执行自动刷新 HUD 统计与上下文诊断。

---

### 缺陷 #10（冗余错误网络请求）：打开「已安装专家团」设置页触发 3 次 HTTP 404 请求

- **可观察现象**：
  - 浏览器事件日志记录打开 Settings → Installed Expert Squads 时向后端发送 3 次失败请求：`GET /expert-squad/market/detail?id=advanced`（404）与 `id=dynamic`（404 × 2），在控制台产生 3 条 `Failed to load resource: 404 (Not Found)` 报错。
- **直接根因**：
  - `packages/overlay/src/components/settings/ExpertSquadPanel.tsx:793-800`（`refreshMarket`）与 `981-999`（`createEffect`）无条件对 `currentSquadIndex()?.id` 和 `effectiveActiveID()` 调用 `loadExpertSquadMarketDetail`，未排除内置专家团（`built_in === true` / `source.kind === "built_in"`，如 `base`、`advanced`、`dynamic`），也未排除不在已完整加载的内置市场目录中的本地包。后端 `/expert-squad/market/detail` 仅查询 `payloadPackageSources` 市场包，对内置专家团必然返回 404。
- **修复方案**：
  - 在 `packages/overlay/src/services/expert-squad-selection.ts`（或相邻纯函数模块）提取可单测纯函数 `expertSquadMarketDetailCandidateIDs`，由 `ExpertSquadPanel.tsx` 的 `refreshMarket` 与 `createEffect` 共用：
    1. 排除任何内置专家团（`built_in` / `source.kind === "built_in"` / `active.package_revision?.scope === "built_in"`）；
    2. 当 `loadExpertSquadMarket` 返回的内置市场列表已完整（`next_cursor === null`）时，仅对存在于市场索引且尚未加载完整详情的已安装包拉取详情；同时记录已加载完整详情的标识，避免 `createEffect` 重复请求。

---

### 缺陷 #11（过期状态提示）：Mission Board 在草稿已启动或删除后仍滞留「已保存草稿」成功横幅

- **可观察现象**：
  - 截图 `62-dark-zh-mission-board.png` 中，`Beta Inventory Stock Audit` 早已派发运行并产生子任务，返回 Mission Board 后顶部仍残留绿色成功横幅 `已保存草稿「Beta Inventory Stock Audit」`。
- **直接根因**：
  - `packages/overlay/src/components/MissionBoard.tsx:352, 369-372, 531-569` 中，`currentSavedDraftReceipt` 仅校验 `isApiAuthorityCurrent(receipt.authority)`，既未在 `dispatchMission` / `deleteMission` 成功后清除对应会话的回执，也未核对 `missionBoardStore.records` 中该 Mission 是否仍为草稿（`Boolean(record.pendingPrompt)`）。
- **修复方案**：
  - 在 `MissionBoard.tsx` 中：
    1. `dispatchMission` 与 `deleteMission` 成功后，若 `savedDraftReceipt()?.sessionID === mission.sessionID` 立即清空回执；
    2. 当 `missionBoardStore.accepted` 且 `missionBoardStore.records` 中存在同一 `sessionID` 的记录但 `!record.pendingPrompt`（说明已在看板外或通过其他入口启动）时，自动隐藏并清理该过期草稿回执（仅在该 `sessionID` 尚未出现在刚保存后的首帧列表时保留新建回执，避免竞态闪灭）。

---

## 二、已核查确认属正常设计的观察项（非缺陷，不误改）

1. **单工具与来源行同排展示（截图 `11`、`12c`）**：`messages.css:3863-3868` 明确设计的紧凑布局（单工具同行展示，多工具下移来源组）。
2. **子任务二次续聊/停止后父 Mission 由 `accepted` 回到 `Review`（截图 `41` → `62`）**：经 SQLite `protocol_event` 与 `packages/opencorvus/src/mission/board.ts:177-183` 核实，`panel_complete_mission` 绑定精确 `TaskObservationAnchor`，子任务变更会合法失效旧锚点并唤醒 Mission 复核新证据。
3. **跨项目切换后模型目录懒加载（截图 `37` → `60`）**：`workspace.ts:1165` 刻意按需加载 `providerCatalog`，避免冷切换时提前拉取全部 Provider。
4. **Work 对话在模型首字输出前点击停止不显示 `Stopped` 卡片（截图 `14b` vs `43`）**：`tree-writer.ts:4215-4224` 刻意通过 `shouldHideSessionCard` 隐藏无内容的中止卡片，而已有历史内容的编排器卡片则正常渲染 `AssistantMessageFailure`。
5. **展开 `Delegate work` 后 `INPUT · DELEGATE_AGENT` 默认折叠（截图 `21`、`22`）**：`InlineToolPart.tsx:602` 明确传入 `collapsed` 属性，点击 `Expand` 即可展开参数详情。

---

## 三、实施与验证计划

1. **后端修复与正向单元测试**：
   - 修改 `packages/opencorvus/src/session/status.ts`、`loop.ts`、`lifecycle.ts`、`mission/projection.ts`。
   - 在 `packages/opencorvus/test/session/session-inbox.test.ts` 新增聚焦正向测试：验证 `SessionInbox` `next_turn` 交接全过程（Turn 1 结算 → 认领 Turn 2 → Turn 2 准备与执行）中 `resolveSessionActivityStatus(session.id)` 始终保持 `"active"`，且最终轮次结束或停止后立即收敛为 `"idle"`；同时重跑 `execution-occurrence-lifecycle.test.ts` 与 `session-inbox-routes.test.ts`。
2. **前端修复与纯逻辑正向单元测试（严禁任何 UI 自动化测试）**：
   - 修改 `packages/overlay/src/main.tsx`、`components/WorkLedger.tsx`、`components/ui/Tooltip.tsx`、`components/ChatComposer.tsx`、`utils/subagent-presentation.ts`、`utils/card-tree.ts`、`store/card-tree-stats.ts`、`utils/floating-status-telemetry.ts`、`components/FloatingStatusHud.tsx`、`styles/surfaces/mission-board.css`、`services/expert-squad-selection.ts`、`components/settings/ExpertSquadPanel.tsx`、`components/MissionBoard.tsx`。
   - 新增/补充纯逻辑正向单元测试（无 DOM/组件渲染）：
     - `resolveConversationContextSessionTarget`（Task 解析 Orchestrator Session vs 普通会话）
     - `subagentProgressEvents`（`pending` 工具不泄漏半截 JSON）与 `subagentTaskHeadline`（`## Current Implementation Guidance` 及 `# Request` + `Task request:` + 溯源样板过滤）
     - `expertSquadMarketDetailCandidateIDs`（跳过内置专家团及非市场包，保留已安装市场包）
3. **静态检查与重新构建**：
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run --cwd packages/overlay typecheck`
   - `bun run --cwd packages/overlay check:css-tokens`
   - `bun run --cwd packages/overlay check:i18n`
   - `bun run --cwd packages/overlay check:renderer-surface`
   - `bun run --cwd packages/overlay build`
   - `bun run docs:check` & `bun run check:architecture-index`
4. **重启隔离服务并在可见 GUI 浏览器逐项视觉复验（全部截图 `read_file` 人工审阅）**：
   - 缺陷 #1：实时排队 Turn N → Turn N+1，验证交接全程输入栏（Stop/Queue）与侧边栏转圈不跌回空闲态，且最终收敛为空闲。
   - 缺陷 #2：实时运行子代理流式写文件与专家团任务，确认无半截 JSON 泄漏且 `dynamic-builder` 卡片显示真实任务目标而非裸 `Task request:`。
   - 缺陷 #3：悬停停止按钮并等待回合结束、移开鼠标后再次发起对话并切换至运行态，确认提示气泡绝不再自动弹出卡死。
   - 缺陷 #5：在 Mission Board 列表视图（浅色/深色、英文/中文）创建草稿，确认 `Edit request` / `Start` 按钮紧凑正常高度。
   - 缺陷 #6：打开专家团 Task 页面，确认底部 HUD 显示真实非零轮次与步数（及活动诊断弹层正常）。
   - 缺陷 #10：打开 Settings → Installed Expert Squads，确认浏览器网络与控制台零 404 报错。
   - 缺陷 #11：在 Mission Board 创建并启动草稿，确认启动后「已保存草稿」横幅立即消失。
5. **清理与收尾交付**：
   - 关闭测试服务与可见浏览器，删除临时目录中复制的 `auth.json` 与 `models.json`。
   - 将复验截图证据回填本规格，检查 `git status --short` 并仅提交本任务改动，执行 `git fetch` + 常规 `git merge` 上游、校验待推送提交后自动推送。

---

## 四、验收结果与证据回填

### 1. 静态检查、类型检查、契约检查与构建（全部通过）

- `bun run --cwd packages/opencorvus typecheck`：退出码 0
- `bun run --cwd packages/overlay typecheck`：退出码 0
- `bun run --cwd packages/overlay check:css-tokens`、`check:i18n`、`check:renderer-surface`、`build`：退出码 0
- `bun run docs:check`、`bun run check:architecture-index`、`check:control-state-redundancy`、`check:control-lease-owners`、`api:routes-check`：退出码 0

### 2. 聚焦正向非 UI 单元测试（全部通过）

- **后端调度与生命周期（69/69 通过，0 失败）**：
  - `packages/opencorvus/test/session/session-inbox.test.ts`（5/5）：覆盖 `next_turn` / `next_step` 交接、停止挂起与显式恢复、交接期间 `resolveSessionActivityStatus` 持续 `"active"`、紧接 `pendingDelivery: true` 并发入站消息正常清除且无不可变触发器报错、以及真实生产 `"continue"` 返回路径在 standby 边界前无闪烁直接衔接排队回合。
  - `packages/opencorvus/test/server/session-prompt-idempotency.test.ts`（13/13）：含 `settles every overlapping caller from one durable delivered-batch reply` 与全部幂等/并发重叠回合契约。
  - `packages/opencorvus/test/session/compaction-standby-wake.test.ts`（10/10）、`packages/opencorvus/test/session/session-loop-execution-occurrence.test.ts`（4/4）、`packages/opencorvus/test/session/execution-occurrence-lifecycle.test.ts`（7/7）、`packages/opencorvus/test/session-pending-delivery.test.ts`（13/13）、`packages/opencorvus/test/session/prompt-cancellation-occurrence.test.ts`（9/9）、`packages/opencorvus/test/mission-task-duplex-snapshot.test.ts`（8/8）、`packages/opencorvus/test/server/session-inbox-routes.test.ts`（1/1）。
- **前端纯逻辑单元（16/16 通过，0 失败，零 UI 自动化测试）**：
  - `packages/overlay/test/subagent-presentation.test.ts`、`packages/overlay/test/floating-status-telemetry.test.ts`、`packages/overlay/test/expert-squad-selection.test.ts`、`packages/overlay/test/work-ledger-refresh-scope.test.ts`、`packages/overlay/test/work-ledger-selection-read.test.ts`。

### 3. 真实可见 GUI 浏览器（`headless: false`，1440×900 2x）复验结果

所有 8 项缺陷均在重启后的隔离服务与可见 Chromium 界面中使用真实流式模型 `openai/gpt-6.1-sol` 重新走通并逐张人工审阅 2x 截图确认关闭：

- **缺陷 #1（队列交接零闪烁）**：截图 `80a-fix1-zero-flicker-handoff.png` 与 `80b-fix1-settled-idle.png` 证实，Turn A 结束且队列清空交接至 Turn B 的精确瞬间，顶部 `执行中`、侧边栏旋转状态、消息流 `正在思考`、输入栏 `排队` 与蓝色停止按钮、底部 HUD `1 运行中` 全程保持同步活跃（彻底消除 `78a` 单帧闪回空闲），Turn B 完成后平稳收敛为空闲态。
- **缺陷 #2（子代理卡片呈现）**：截图 `77-fix2-task-worker-headline.png` 证实 `dynamic-builder` 卡片标题提取到真实 `## Current Implementation Guidance` 任务目标而非裸 `Task request:`；`pending` 工具流式半截 JSON 隐藏经纯逻辑单元测试验证与 `CardParts.tsx` 一致。
- **缺陷 #3（停止按钮提示气泡永不卡死）**：复验完整路径（Turn B 运行中悬停 `#btnTaskInterrupt` 弹出气泡 → 鼠标停留直至回合结束立即自动关闭 `expanded: null, tips: []` → 移开鼠标至 `(20, 20)` 并启动 Turn C）后，截图 `78b-fix3-fix12-turnC-running-no-tooltip.png` 证实 `#btnTaskInterrupt` 处于活跃运行态且界面零卡死 `.oc-tooltip`。
- **缺陷 #5（Mission Board 列表视图草稿按钮布局）**：截图 `72-fix5-mission-list-draft-dark-zh.png`（深色）与 `73-fix5-mission-list-draft-light-en.png`（浅色）证实 `编辑请求` / `开始执行` 按钮恢复紧凑正常高度（~28px），不再拉伸为 104px 方块。
- **缺陷 #6（专家团 Task 底部 HUD 遥测）**：截图 `70-fix6-task-hud-and-subagent-zh-dark.png` 与 `70b-fix6-task-hud-popover.png` 证实 Task 页面底部 HUD 正确显示 Orchestrator Session 真实轮次步数（`7 轮 4 步`）及完整会话统计诊断弹层（缓存命中率 `96.1%`、Top 工具分布）。
- **缺陷 #10（已安装专家团设置页零 404）**：截图 `71-fix10-expert-squads-zero-404.png` 与 `71b-fix10-expert-squad-detail-zero-404.png` 及浏览器事件日志证实打开「已安装专家团」及切换内置 `Advanced`/`Base` 全程零 HTTP 404 与零控制台报错。
- **缺陷 #11（Mission Board 过期草稿横幅清理）**：截图 `74-fix11-mission-banner-cleared.png` 与 `81-fix5-mission-list-draft-light-en.png` 证实启动或删除草稿后「已保存草稿」成功横幅立即清除。
- **缺陷 #12（并发 / `pendingDelivery` 消息不可变触发器回归）**：截图 `78b-fix3-fix12-turnC-running-no-tooltip.png` 与 `78c-fix12-turnC-completed-clean.png` 证实 Turn B 结束后 250ms 立即提交 Turn C 返回 HTTP 200 并正常完成回复 `TOOLTIP_CLEAN_C`，无任何 HTTP 500 或 `accepted Task-root causal facts are immutable` 错误，全流程 `newEvents: []`（零控制台错误、零未捕获异常、零 HTTP 4xx/5xx）。

### 4. 运行环境清理

- 已正常退出可见 Playwright 浏览器驱动（退出码 0）并停止隔离 OpenCorvus 服务。
- 已删除临时隔离目录 `opencorvus-home/data/` 下复制的 `auth.json` 与 `models.json` 并确认目录不再包含凭据副本。
