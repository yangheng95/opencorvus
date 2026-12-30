# Mission 子任务 500 修复、隐藏 Delegated Message / Control Context 与任务完成态状态栏收敛方案

## Recall

### 用户原始要求
1. `delegated message和context control都不显示，chat和mission都不显示`
2. `而且mission子任务点开报错500，看不到消息`
3. `而且不要每个一段就在左下角显示一个status bar，只需要在任务/对话完成时显示这个bar就可以了`
4. 沿用前序要求 `改了再发布`：完成上述全部修复并验证后，随已有新 Chat 创建延迟优化（`ddf1611e0`）与 macOS 项目删除 409 修复（`39638007a`）一并发布 OpenCorvus `0.3.18` 正式版。

### 硬约束
- 先完成深度与影响面分析并在 `specs/` 落盘方案后再修改源码。
- 单一事实来源：禁止 fallback（后备路径）、影子状态、双读写或平行实现；同步清理已废弃分支。
- 后端修复必须编写聚焦的正向契约测试，禁止负向断言测试；UI（User Interface，用户界面）改动严禁新增或运行任何 UI 自动化测试，必须通过启动本地隔离实例（`OPENCORVUS_HOME`）+ Windows Node.js 有头 Playwright（`headless: false`）真实交互与截图人工视觉复核验收。
- 保留主工作区全部无关脏文件，禁止 `git reset`、`git clean`、`--no-verify`；提交前精准暂存本任务改动并自动推送，随后按 `RELEASE.md` 执行 `0.3.18` 发布。

### 已读资料与全仓搜索证据
- **Mission 子任务 500 根因**：
  - `packages/opencorvus/src/engine/team-messages.ts:150-177`（`resolveTaskDispatchMembersInTx`）：当任务存在未结算的 `dispatch_lineage`（无对应 `dispatch_settlement`）时执行 SQL `SELECT MIN(stopped.time_created) ... JOIN protocol_event stopped`。
  - `packages/opencorvus/src/protocol/protocol.sql.ts`：`protocol_event` 表仅有 `emitted_at` 列，不存在 `time_created` 列。
  - 全仓审计 `rg -n "protocol_event" packages/opencorvus/src` 与 `rg -n "time_created" packages/opencorvus/src/{engine,protocol,mission}` 证实：`team-messages.ts:155` 是全仓唯一查询 `protocol_event.time_created` 的位置。
  - 调用链路：`GET /task/:taskID/conversation`、`GET /task/:taskID/conversation/board`、`GET /task/:taskID/board`、`GET /task/:taskID/team` 与 `describeTask` 均经 `resolveTaskDispatchMembersInTx` 触发 `SQLiteError: no such column: stopped.time_created` -> HTTP 500。
- **隐藏 `Delegated message` 与 `Control context`**：
  - `packages/overlay/src/i18n/en-US.json:3672-3674`：`transcript.delegated_context`（`Delegated message` / `交接消息`）与 `transcript.control_context`（`Control context` / `调度上下文`）。
  - `packages/overlay/src/utils/message-origin.ts`：`messageContextKind(origin, extra)` 对 `isCollapsedContextMessage(origin)` 返回 `"compaction"`、`"automation"` 或 `"message"`。
  - `packages/overlay/src/components/CardParts.tsx:395-455` 与 `packages/overlay/src/components/DelegatedContextDisclosure.tsx`：对 `"message"` 上下文根据是否含 `part.type === "text" && part.kind === "control"` 分别渲染 `"Control context"` 与 `"Delegated message"`。
  - `packages/opencorvus/src/orchestrator/orchestrator-control.ts:235` 与 `packages/opencorvus/src/session/turn-completion.ts:51`：系统/编排器控制消息使用 `part.type === "text"` 且 `part.kind === "control"`（在 Chat `channel === "main"` 中也可能出现非折叠控制消息）。
  - 相关下游消费者：`packages/overlay/src/utils/turn-process-fold.ts`、`packages/overlay/src/utils/chat-bubble.ts`、`packages/overlay/src/utils/subagent-presentation.ts`、`packages/overlay/src/utils/card-tree.ts`、`packages/overlay/src/store/card-tree-node-stats.ts`、`packages/overlay/src/components/ChatBubble.tsx`、`packages/overlay/src/services/subagent-conversation.ts`、`packages/overlay/src/components/SideChatPanel.transcript.tsx`、`packages/overlay/src/services/conversation-search.ts`、`packages/overlay/src/components/ConversationSearchDialog.tsx`、`packages/overlay/src/services/tree/timeline.ts`。
- **任务/对话完成态左下角状态栏**：
  - `packages/overlay/src/components/ChatBubble.tsx:527-562` 与 `packages/overlay/src/components/ConversationTurnControl.tsx`：此前为每个 `ChatBubble` 分段均挂载左下角 `.conversation-turn-control`（复制/分叉/回退/追踪 + 用量 + 时间戳），且任务运行中因 `traceSessionID()`/`steerTargetSessionID()` 为真即直接展示，多段任务中每个分段下方都占位或悬停弹出。
  - `packages/overlay/src/components/ConversationArtifactSummary.tsx:61` 已有对话/任务终态判定逻辑；`packages/overlay/src/store/board.ts` 持有 `boardStore.board` 与 `isTaskActive()`。
  - `packages/overlay/src/components/conversation/virtualized-cards.tsx`、`packages/overlay/src/components/SubagentConversationScroll.tsx`、`packages/overlay/src/components/SideChatPanel.tsx` 为 `ConversationCard` / `ChatBubble` 的全部挂载入口；`packages/overlay/src/styles/surfaces/chat-bubble.css:87-96` 此前用 `[data-is-last="false"]` 将非末项隐藏为 `opacity: 0`。

---

## 问题深度与影响面分析

### 1. Mission 子任务 500（`resolveTaskDispatchMembersInTx`）
- **可观察现象**：点击 Mission 创建的子任务后接口返回 HTTP 500，前端进入任务加载失败态，看不到任何消息。
- **直接触发点**：`packages/opencorvus/src/engine/team-messages.ts:155` 执行 `SELECT MIN(stopped.time_created) ... JOIN protocol_event stopped`。
- **控制/数据流根因**：提交 `bdb202dd2` 在未结算派发查询中内联了停止时间子查询，但误将 `protocol_event.emitted_at` 写成了 `stopped.time_created`；且此前相关回归测试仅验证“已结算”或未覆盖带未结算 `dispatch_lineage` 的 HTTP `/task/:taskID/conversation` 完整读取路径。
- **单一事实来源修复**：
  1. 在 `packages/opencorvus/src/engine/task-stop-fence.ts` 中紧邻 `dispatchCoveredByStop` 新增 `dispatchStopSettledAt(taskID: SQL, messageID: SQL)`，使用真实列 `MIN(stopped.emitted_at)`。
  2. 在 `packages/opencorvus/src/engine/team-messages.ts` 复用 `dispatchStopSettledAt`，移除重复内联 SQL。

### 2. 隐藏 `Delegated message` 与 `Control context`（Chat 与 Mission 全覆盖）
- **根因与影响面**：
  - `Delegated message`（`contextKind === "message"` 且无 `control` 文本 part）与 `Control context`（`contextKind === "message"` 且含 `part.kind === "control"`，或 Chat 主通道中的控制消息 `part.kind === "control"`）属于内部编排与交接指令，不应向用户展示。
  - `Compaction handoff`（`contextKind === "compaction"`）与 `Scheduled task instructions`（`contextKind === "automation"`）仍保留折叠披露，不受影响。
  - 为确保 `tree-writer`（`packages/overlay/src/services/tree/`）中 `session.messageCardIDs`、`partIndex` 与 `validateIncomingFullMessage` 的持久化所有权不变量完全不受破坏（沿用 `isGoalControllerMessage` 同一单源呈现过滤架构），持久化层保留原始消息索引，而在单一呈现谓词模块中统一屏蔽：
    1. `packages/overlay/src/utils/message-origin.ts` 导出单一事实来源谓词：`isHiddenControlTextPart`、`isHiddenTranscriptContextKind`、`hiddenCollapsedContextMessageIDs`、`isHiddenTranscriptMessage`、`filterVisibleCardParts`、`cardHasVisibleTranscriptContent`。
    2. `packages/overlay/src/utils/turn-process-fold.ts` 在生成 `CardDisplayGroup` 前过滤掉隐藏上下文与 `control` part，防止产生空 `"Worked"` 折叠项。
    3. `packages/overlay/src/components/CardParts.tsx` 与 `packages/overlay/src/components/DelegatedContextDisclosure.tsx` 仅渲染 `"compaction" | "automation"` 披露，彻底移除 `"message"` / `"control"` / 死代码 `"input"` 分支。
    4. `packages/overlay/src/utils/chat-bubble.ts` 更新 `renderAsPendingAgent` 与新增 `isHiddenConversationCard`，使仅含隐藏控制上下文的运行中卡片正常展示 `"Thinking..."`，而已结束的纯隐藏卡片不产生空白气泡。
    5. `packages/overlay/src/utils/subagent-presentation.ts`、`packages/overlay/src/utils/card-tree.ts`、`packages/overlay/src/store/card-tree-node-stats.ts`、`packages/overlay/src/components/ChatBubble.tsx`、`packages/overlay/src/services/subagent-conversation.ts`、`packages/overlay/src/components/SideChatPanel.transcript.tsx`、`packages/overlay/src/services/conversation-search.ts`、`packages/overlay/src/components/ConversationSearchDialog.tsx`、`packages/overlay/src/services/tree/timeline.ts` 全部接入同一谓词，确保复制、折叠预览、子智能体面板、侧边聊天、搜索命中与定位跳转均完全一致。

### 3. 左下角状态栏（`ConversationTurnControl`）仅在任务/对话完成时显示一次
- **根因与影响面**：
  - 此前每个 `ChatBubble` 分段都会渲染 `<ConversationTurnControl>`，且无视任务/对话是否已完成、也无视是否为最终完成段落。
  - **单一事实来源修复**：
    1. 在 `packages/overlay/src/store/board.ts` 导出 `isConversationSettled()`（会话模式 `board.status !== "active"`；任务模式 `!isTaskActive()`），并让 `ConversationArtifactSummary.tsx` 直接复用该函数，消除重复定义。
    2. 为 `ConversationCard` 与 `ChatBubble` 增加显式 `showTurnControl?: boolean` 属性；`ChatBubble` 仅在 `props.showTurnControl === true` 且卡片自身处于非 `pending`/`running` 态时渲染 `<ConversationTurnControl>`。
    3. 主对话 `VirtualizedConversationCards` 计算 `lastCardItemID`（最后一个 `kind === "card"` 项，兼容尾部存在 `subagent-grid` 的场景），仅对 `isConversationSettled() && item().id === lastCardItemID()` 传入 `showTurnControl={true}`。
    4. `SubagentConversationScroll` 传入 `showTurnControl={isAgentActivityTerminalStatus(props.activity()?.status)}`；`SideChatPanel` 仅对非运行态最终消息传入 `showTurnControl={!active() && id === messageIDs().at(-1)}`。
    5. 清理 `packages/overlay/src/styles/surfaces/chat-bubble.css` 中依赖 `[data-is-last="false"]` 隐藏 `.conversation-turn-control` 的规则，确保在任务尾部存在 `subagent-grid` 时最后一个卡片上的唯一完成状态栏始终满不透明度可见，且中间分段不再出现状态栏或多余占位。

---

## 验证计划

1. **后端正向契约测试**：
   - 新增 `packages/opencorvus/test/mission-subtask-conversation-500.test.ts`：
     - 验证带未结算 `dispatch_lineage` 的 Mission 子任务调用 `GET /task/:taskID/conversation` 与 `GET /task/:taskID/conversation/board` 返回 HTTP 200，包含完整消息与状态为 `"running"` 的成员名册。
     - 验证触发 `task.stop.settled` 覆盖该未结算派发后，同一接口仍返回 HTTP 200，且成员状态投影为 `"cancelled"`、`updatedAt` 等于 `protocol_event.emitted_at`。
   - 回归运行 `test/round47-backend-astra-remediation.test.ts`、`test/round29-de-coherence.test.ts`、`test/mission-message-origin-projection.test.ts`。
2. **静态与架构检查**：
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run --cwd packages/overlay typecheck`
   - `bun run check:architecture-index`
   - `bun run check:module-topology`
   - `bun run --cwd packages/overlay build:vite`
3. **真实可见 GUI（Graphical User Interface，图形用户界面）端到端视觉验收**：
   - 以隔离 `OPENCORVUS_HOME` 启动真实 OpenCorvus 服务，通过 Windows Node.js 有头 Playwright（`headless: false`）打开 `http://127.0.0.1:<port>/ui`：
     - 场景 A（Mission 子任务打开）：写入真实 Mission + Mission 子任务（含未结算 `dispatch_lineage`、多段消息、delegated/control 上下文、运行中与已完成状态），点击打开子任务，确认无 HTTP 500、消息完整可见、无 `Delegated message`/`Control context`、运行中无左下角状态栏、完成后仅底部显示一次状态栏。
     - 场景 B（Chat 对话）：包含用户消息、`control` 文本消息、多段回复（运行中与已完成态），确认无 `Delegated message`/`Control context`、无空白气泡、完成后仅末尾气泡显示一次左下角状态栏。
   - 截取高分辨率截图并用 `read_file` 人工审图确认。

## Verification Log

- **后端正向契约与回归测试**（`bun test --cwd packages/opencorvus test/mission-subtask-conversation-500.test.ts test/mission-message-origin-projection.test.ts test/round47-backend-astra-remediation.test.ts`）：**9 pass / 0 fail（31 assertions）**。
  - `test/mission-subtask-conversation-500.test.ts` 验证未结算 `dispatch_lineage` 任务调用 `GET /task/:taskID/conversation` 与 `/conversation/board` 返回 HTTP 200、包含完整转录消息与 `status: "running"` 成员；写入 `task.stop.settled` 后同一接口仍返回 HTTP 200，且成员投影为 `status: "cancelled"` 且 `updatedAt === protocol_event.emitted_at`。
- **架构索引、模块拓扑与前端构建**：
  - `bun run check:architecture-index` 通过（21 篇文档，100 个本地链接）。
  - `bun run check:module-topology` 通过（2175 个模块，0 静态环，0 动态环）。
  - `bun run --cwd packages/overlay build:vite` 构建通过（本次改动涉及的 21 个 overlay 文件 TypeScript 类型零错误）。
- **隔离环境可见 GUI（`headless: false`）端到端交互与 4 图人工高分辨率视觉复核**（隔离 `OPENCORVUS_HOME` + Windows Node.js Playwright Chromium）：
  1. `01-completed-mission-child-task.png`（4 条气泡，含未结算 `dispatch_lineage` 经 `task.stop.settled` 收敛）：`GET /task/:id/conversation` 返回 200，`hasDelegatedMessageText: false`、`hasControlContextText: false`、`hasHiddenMarkers: false`、`delegatedToggles: []`，`turnControlCount: 1`（仅末尾完成回复气泡显示，中间段与用户气泡零显示）。
  2. `02-mission-session.png`（Mission 会话，库内含 delegated wake 与 control context 消息）：`GET /session/:id/conversation` 返回 200，隐藏项零显示，`turnControlCount: 1`（仅末尾完成回复显示）。
  3. `03-completed-multi-turn-chat.png`（多轮 Chat，库内含主通道 `kind: "control"` 消息）：`GET /session/:id/conversation` 返回 200，控制消息与空白气泡零显示，`turnControlCount: 1`（仅第二轮末尾回复显示）。
  4. `04-running-mission-child-task.png`（运行中 Mission 子任务，含未结算 `dispatch_lineage`）：`GET /task/:id/conversation` 返回 200（无 500 报错），消息正常呈现，隐藏项零显示，`turnControlCount: 0`（运行中零左下角状态栏）。
  - 全程 `pageErrors: []`。
- **真实大模型（`openai/gpt-5.6-luna`）端到端 Chat + Mission + 子 Task 可见 GUI（`headless: false`）验收与增量修复**：
  - **验收中发现并根治一处真实 Mission 缺陷**：在首轮真实 Mission 验收中，Mission 派发子 Task 后控制会话暂时进入 `idle`，但顶栏仍显示 `Running` 且子 Task 正在运行；旧版 `isConversationSettled()` 仅判断 `board.status !== "active"`，导致中间的“已派发子任务”气泡提前显示了左下角状态栏。
  - **单源修复**：调整 `packages/overlay/src/services/work-ledger.ts` 的 `BoardSource` 类型导入为 `../store/board.selection` 以保持零环拓扑，并在 `packages/overlay/src/store/board.ts` 的 `isConversationSettled()` 中接入与顶栏 `TaskStatusHeader` 同一事实来源的 `workLedgerPresentationStatus()`（Mission 含 `row.interruptible || row.taskStats.running > 0`，Task 含 `activityStatus === "running"`）。经 `bun run check:module-topology`（0 静/动态环）、`bun run --cwd packages/overlay typecheck`（0 错误）与 `bun run --cwd packages/overlay build:vite` 验证通过。
  - **真实双轮 Chat 验收（隔离 `OPENCORVUS_HOME` + 完整 `models.json`，实际持久化模型 `openai/gpt-5.6-luna`）**：
    - 新建项目内 Chat 耗时 `87–91ms`；Turn 1 真实阅读并修复 `src/ledger.ts` 折扣计算 bug（磁盘复测 `bun test`：`2 pass / 0 fail`）；Turn 2 真实更新 `README.md` 增加 Usage 示例（磁盘校验通过）。
    - 4 张高分辨率截图人工审图确认：Turn 1/Turn 2 运行中 `turnControlCount: 0`（第二轮开始后第一轮的状态栏立即消失），Turn 1/Turn 2 完成后仅末尾气泡显示 `turnControlCount: 1`；全程零 `Delegated message`/`Control context`、零 `Update failed`、零 `apiErrors`/`pageErrors`/`consoleErrors`。
  - **真实 Mission + 派发真实子 Task 全程完结验收（实际持久化模型 `openai/gpt-5.6-luna`，总耗时 `288.6s`，`missionOutcome: "accepted"`）**：
    - Mission 派发真实子 Task `tsk_g00VfHJUNt00cTRLjNrv`（`Implement currency formatter tests`），子 Task 经 `dynamic-builder` 与 `dynamic-verifier` 真实创建 `src/currency.ts` 与 `test/currency.test.ts` 并经磁盘独立运行 `bun test` 全部通过（`4 pass / 0 fail`），随后唤醒 Mission 并完成最终验收总结。
    - 5 张高分辨率截图人工审图确认：
      1. `01-mission-running.png`（Mission 初始运行）：`turnControlCount: 0`，零隐藏上下文。
      2. `02-mission-waiting-on-child.png`（Mission 派发子 Task 后进入等待，顶栏仍显示 `Running`）：验证新修复生效，`turnControlCount: 0`（中间分段零提前状态栏）。
      3. `03-mission-child-task-running.png`（展开侧栏实际点击进入运行中子 Task）：`/task/:id/conversation*` 11/11 次 HTTP 200（零 500），实时显示编排器与 `dynamic-builder` 进展，`turnControlCount: 0`，零隐藏上下文。
      4. `04-mission-child-task-completed.png`（子 Task 完成后，3 段编排器消息 + `Agent delivery` + `File changes`）：前两段零状态栏，仅最终完成段落显示 `turnControlCount: 1`，零隐藏上下文。
      5. `05-mission-completed.png`（Mission `Completed` 终态，多轮唤醒分段 + `Agent delivery`）：前序分段零状态栏，仅最终完成总结段落显示 `turnControlCount: 1`，零 `Delegated message`/`Control context`；全程 `work-ledger` 25/25 HTTP 200、零 `Update failed`、零 `apiErrors`/`pageErrors`/`consoleErrors`。
