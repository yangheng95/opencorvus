# WebUI 任务加载卡死、`Failed to set directory` 报错、原始堆栈泄漏与顶部菜单栏折叠根因修复

## Recall

- **用户原始要求**：
  1. 用户要求发布 `v0.1.64` 后，在实时 Web UI（User Interface，用户界面）中点击 `meridian-quant-v2` 下的子任务 `Audit Assembled Meridian Research Release`（`tsk_g00VdUOVKN00jLeckbuQ`），截图反馈“还是有很多bug”。
  2. 截图中直接暴露的问题：
     - 点击任务出现红色报错卡片：`Conversation could not be loaded` / 仅显示原始 ID `tsk_g00VdUOVKN00jLeckbuQ`（未显示任务标题）/ 正文直接打印压缩后的 JavaScript 堆栈 `Error: Failed to set directory at qf (http://127.0.0.1:14989/ui/assets/main-CAUR0n2b.js:150:16540) at async Pc (...)`；
     - 底部输入框退化为 `Reconnect or open a chat to continue.`（连接被误判为离线）；
     - 顶部对话栏只显示泛型 `Task` 而非任务标题；
     - 顶部左上角菜单栏在窄浏览器窗口（`<= 760px`）明明右侧有大量空白，却把 `File Edit View Help` 折叠成难懂的单字母 `F E V H`。
  3. 用户随后补充截图反馈 Agent 交付物卡片中的纯文本扩展名方框（`PNG`、`HTML`、`JS`、`CSS`）：“这些要用开源icon”。

### 交付物与文件行开源图标收敛

- 复用项目既有开源图标库 `lucide-solid` 单一原语（`packages/overlay/src/components/ui/Icon.lucide.ts`），新增语义化文件类型图标注册（`file-image`、`file-markup`、`file-style`、`file-code`、`file-braces`、`file-spreadsheet`、`file-archive`、`file-terminal`、`file-audio`、`file-video`、`file-model`），并抽象单一解析函数 `packages/overlay/src/utils/file-icon.ts`（`fileIconName`）。
- 同步替换 `ConversationTurnArtifactSummary.tsx`（交付物卡片，删除纯文本 `outputMeta` 方框）、`ComposerAttachmentPreview.tsx`、`FilePart.tsx`、`ProjectDeliveries.tsx`、`ConversationArtifactInspector.tsx`、`ConversationArtifactSummary.tsx` 与 `FileExplorerPanel.tsx`。
- **验收指标**：
  1. 后端热点查询修复后，在真实 6.5 小时 `Meridian Systematic v2` SQLite 数据库（9,008 条 `protocol_event`、7,424 条 `permission_ledger`、3,851 条 `message`）上：
     - `GET /task/:taskID/conversation` 从 `5,645ms–9,659ms` 降至 `< 1,000ms`；
     - `GET /task/:taskID/board` 从 `4,192ms–6,113ms` 降至 `< 300ms`；
     - `GET /session/:sessionID/conversation`（Mission 根会话）从 `1,914ms–5,006ms` 降至 `< 200ms`；
     - 并发点击项目/任务/Mission 期间 `GET /global/health` 不再因单线程事件循环阻塞超过 `5,000ms` 而触发超时断连。
  2. 聚焦正向单元测试覆盖所有后端与前端非 UI 逻辑修复（严禁任何 UI 自动化测试），`packages/opencorvus` 与 `packages/overlay` 类型检查、overlay 构建和文档检查全部通过。
  3. 使用 Windows Node.js Playwright 启动可见 Google Chrome（`headless: false`）在真实重建后的隔离服务上完成桌面端（`1440×900`）和窄窗（`740×900`）视觉与交互验收：
     - 点击 `Audit Assembled Meridian Research Release`、`Land Canonical Python Research Engine`、Mission 根对话和跨项目任务均能快速完整加载，无 `Failed to set directory`；
     - 窄窗（`740px`）菜单栏保持清晰可读的 `File Edit View Help`（仅在真正可能碰撞的极窄宽度 `<= 420px` 才折叠）；
     - 任务加载失败表面显示真实任务标题与可读单行摘要，将完整堆栈诊断折叠进 `<Disclosure>`（详情展开区），不再直接向正文泄漏压缩 JS 堆栈。
- **硬约束（`AGENTS.md`）**：
  - 修复真实根因，不做症状补丁或超时放宽掩盖阻塞；不增加双源或兼容层；
  - 严禁新增、修改或运行 UI 自动化测试，视觉验收必须启动可见 GUI（Graphical User Interface，图形用户界面）并人工查看截图；
  - 不覆盖或混入工作区中并行 agent 的未提交改动（`packages/opencorvus/src/permission/authority.ts` 存在并行改动，必须精确 hunk 暂存）。
- **已读资料与全仓搜索结果**：
  - `packages/opencorvus/src/orchestrator/task-event.ts`、`packages/opencorvus/src/workbench/board.ts`、`packages/opencorvus/src/server/routes/orchestrator.ts`、`packages/opencorvus/src/server/routes/session.ts`、`packages/opencorvus/src/protocol/store.ts`、`packages/opencorvus/src/permission/authority.ts`、`packages/opencorvus/src/permission/ledger-facts.ts`；
  - `packages/overlay/src/services/workspace.ts`、`packages/overlay/src/services/connection.ts`、`packages/overlay/src/services/task.ts`、`packages/overlay/src/components/Conversation.tsx`、`packages/overlay/src/components/ui/Feedback.tsx`、`packages/overlay/src/main.tsx`、`packages/overlay/src/utils/error-details.ts`、`packages/overlay/src/styles/surfaces/titlebar.css`。

## 一、问题深度与影响面分析

### 1. 可观察现象与真实复现证据

1. 针对运行中的 `http://127.0.0.1:14989`（载有 6.5 小时 `Meridian Systematic v2` 数据的真实库）与同进程 `Server.App()` 实测耗时：
   - `GET /task/tsk_g00VdTQXVN005pqeiy6c/conversation?tail_limit=8`：**`9,659.0 ms`**；
   - `GET /task/tsk_g00VdUOVKN00jLeckbuQ/conversation?tail_limit=8`：**`5,645.1 ms`**；
   - `GET /task/tsk_g00VdTQXVN005pqeiy6c/board`：**`5,001–6,113 ms`**；
   - `GET /session/ses_-zUMWlQ0WzzEthqNTHxn/conversation?tail_limit=8`：**`1,914–5,006 ms`**；
   - 空闲状态下同进程 `GET /global/health` 为 `0.7 ms`，但在高负载或上述同步 SQLite 阻塞期间被饿死。
2. 定位压缩栈 `main-CAUR0n2b.js:150:16540` 与 `146:33678`：
   - `qf` 即 `applyDirectory`（`packages/overlay/src/services/workspace.ts:1112-1116`），在跨项目切换前调用 `checkConnection({ background: true, authority })`，后者对 `GET /global/health` 设置了 `AbortSignal.timeout(5000)`（`packages/overlay/src/services/connection.ts:278-281`）。
   - `Pc` 即 `selectTask`（`packages/overlay/src/services/task.ts:318`）。

### 2. 控制流与数据流根因

#### 根因 A（核心阻塞）：四处 SQLite 查询退化导致单线程事件循环被同步卡死 2–9.7 秒

1. **`listConversationAgentSessionsForSessionTree` 的 `OR` 谓词 + 相关 `NOT EXISTS` 二次方全扫**（`packages/opencorvus/src/orchestrator/task-event.ts:233-333`）：
   - SQL 写作 `LEFT JOIN protocol_event pe ON ((pe.aggregate_type = 'session' AND pe.aggregate_id = s.id) OR pe.session_id = s.id) AND pe.type = 'agent.execution.lifecycle' AND NOT EXISTS (...)`。
   - `EXPLAIN QUERY PLAN` 证明 SQLite 无法同时使用已存在的 `protocol_event_aggregate_seq_idx` 和 `protocol_event_session_type_status_order_idx`，被迫退化为 `SEARCH pe USING INDEX protocol_event_type_idx (type=?)`——全库 9,008 行中 8,319 行（92.3%）都是 `agent.execution.lifecycle`，叠加相关 `NOT EXISTS` 对每个命中行再次全扫 8,319 行，复杂度为 $O(S \cdot E^2)$。
   - 实测单个 Mission 会话耗时 **`751–843 ms`**，9 会话 Task 耗时 **`1,467–1,699 ms`**。
   - 更糟的是：一次 `GET /task/:taskID/conversation` 在同一请求内重复调用该函数 **3 次**（`orchestrator.ts:909`、`board.ts:93 -> taskExecutionProjectionForTask`、`board.ts:134 -> sessionInvocationTopologyForTask`），仅此一项就烧掉 **`~4.5–5.1 秒`**！
2. **`taskExecutionProjectionForTask` 中的 N+1 数据库查询**（`packages/opencorvus/src/orchestrator/task-event.ts:494-537`）：
   - 单个任务产生 `1,506` 条 `agent.execution.lifecycle` 事件，但只属于约 13 个不同的 `(sessionID, inputMessageID)` 执行轮次；
   - 循环体对每一条事件都无条件调用 `persistedExecutionIdentity({ sessionID, inputMessageID })`（每次执行 3 条 SQLite 查询），总计 ~4,500 次查询，实测耗时 **`1,206.9 ms`**。
3. **`PermissionAuthority.list()` 与 `pendingForTask()` 的历史全量 N+1 查询**（`packages/opencorvus/src/permission/authority.ts:1204-1211`）：
   - `requestedRows()` 拉回历史上全部 `1,488+` 条 `requested` 记录，再逐条调用 `decisionFor(row.request_id)`（每条开启事务并执行多表查询），实测耗时 **`1,188.8 ms`** 只为返回 `[]`（0 条待审批）。
   - `packages/opencorvus/src/permission/ledger-facts.ts:200,273` 明确不变量：当前格式下仅当 `permission_ledger` 不存在 `decision_slot = request_id` 的行时请求才可能处于 pending。通过 `NOT EXISTS (SELECT 1 FROM permission_ledger d WHERE d.decision_slot = permission_ledger.request_id)` 命中已有唯一索引 `permission_ledger_decision_slot_idx`，再对候选集保留 `decisionFor` 完整性校验，实测 **`1,188.8 ms -> < 6 ms`**（且有 `project_id`/`task_id` 时 `< 1 ms`）。
4. **`ProtocolStore.latestSessionEvent` 与 `latestSessionOccurrenceEvent` 同类 `OR` 谓词扫描**（`packages/opencorvus/src/protocol/store.ts:520-559`）：
   - 同样因 `or(and(aggregate_type='session', aggregate_id=sessionID), session_id=sessionID)` 退化为 `SEARCH protocol_event USING INDEX protocol_event_type_idx (type=?)` + `USE TEMP B-TREE FOR ORDER BY`，随库增长线性劣化。

**因果链**：用户在 WebUI 点击任务/Mission 时，上一个 `/conversation` 或 `/board` 请求同步阻塞 Bun 事件循环 `5–9.7 秒` -> 下一次跨项目切换触发 `applyDirectory` -> `checkConnection` 对 `/global/health` 的 `5,000ms` 超时立即触发 -> `setConnectionStatus("offline")` 将界面置离线、底部变为 `Reconnect or open a chat to continue.` -> `applyDirectory` 丢弃原因抛出 `new Error("Failed to set directory")`。

#### 根因 B（前端错误呈现与标题缺失）

1. **`applyDirectory` 丢弃真实连接失败原因**（`packages/overlay/src/services/workspace.ts:1112-1117`）：未接收 `checkConnection` 的 `onUnavailable` 回调，直接抛出裸 `new Error("Failed to set directory")`（未本地化且无 `cause`）。
2. **`Conversation.tsx` 直接把原始堆栈渲染为正文**（`packages/overlay/src/components/Conversation.tsx:1112`）：`taskSelectionError.details` 由 `formatErrorDetails(error)` 生成（设计用途是折叠诊断块，包含完整 `err.stack`），但任务错误空态直接用 `<p class="chat-empty-error-details">{clipText(failure.details, 240)}</p>` 裸打在卡片正文里，导致压缩 JS 栈直接暴露给用户。同仓库的 `Feedback.tsx` / `Board.tsx` 已统一使用摘要正文 + `<Disclosure>` 折叠技术详情。
3. **跨项目点击 Mission 子任务时丢失任务标题**（`packages/overlay/src/services/task.ts:267`、`Conversation.tsx:738`、`main.tsx:3055`）：
   - `selectTask` 与 `Conversation.tsx` 只查当前项目的 `boardStore.tasks`，未查全局工作账本 `workLedgerTaskExecution(taskID)`，因此在跨项目切换加载中或失败时退化为显示原始 ID `tsk_g00VdUOVKN00jLeckbuQ`；
   - `main.tsx:3055` 的 `conversationTitle()` 在 `boardStore.taskSwitching === true` 或离线时因 `readableSelectedItem()` 返回 `null` 而退化为泛型 `"Task"` / `"Mission"`，未读取已驻留内存的 `workLedgerActiveItem`。

#### 根因 C（顶部菜单栏过早折叠为 `F E V H`）

- `packages/overlay/src/styles/surfaces/titlebar.css:527-535` 在 `@media (max-width: 760px)` 就隐藏 `.titlebar-menu-trigger-label` 并展示单字母 `.titlebar-menu-trigger-compact`（`F E V H`）。
- 实测顶栏左侧 `[侧栏按钮 + File Edit View Help]` 仅需约 `210px`，即使加上右侧桌面原生窗口按钮（`~140px`）总宽也不足 `390px`。在 `421px–760px`（常见半屏浏览器窗口）右侧仍有 `350px–500px` 空白却强行折叠为难懂的 `F E V H`。将折叠阈值收敛至 `@media (max-width: 420px)` 既可在半屏保持完整可读菜单文案，又在极窄窗口避免溢出。

### 3. 影响面与风险排除

- **数据与迁移**：零数据库 schema（结构）变更，全部复用意图明确的既有索引（`protocol_event_aggregate_seq_idx`、`protocol_event_session_type_status_order_idx`、`permission_ledger_decision_slot_idx`）。
- **公共契约**：所有 HTTP（Hypertext Transfer Protocol，超文本传输协议）响应结构、错误抛出条件和完整性校验保持 100% 兼容；`TaskSelectionError` 新增可选 `summary?: string` 字段，不破坏既有消费者（`Board.tsx`、`ProjectDeliveries.tsx`、`main.tsx`）。
- **并行改动隔离**：`packages/opencorvus/src/permission/authority.ts` 在 L345–364 存在并行 agent 修改，仅编辑 L1204–1235 并在提交时精确暂存本任务 hunk。
- **不适用项排除**：用户库中 3 个 `meridian-quant-v2` 子任务状态为 `active` + `inactive` 源于历史运行时的持久化事实（分别存在后续 `scheduler.message` 回复或 `engine-git` 检查点错误），并非 UI 渲染篡改，本任务不伪造其终态。

## 二、实施方案

1. **后端热点查询优化（`packages/opencorvus`）**：
   - `packages/opencorvus/src/orchestrator/task-event.ts`：
     - 将 `listConversationAgentSessionsForSessionTree` 改写为索引友好的 `UNION ALL` + `ROW_NUMBER()` CTE（Common Table Expression，公共表表达式）；
     - 在 `taskExecutionProjectionForTask` 中对 `persistedExecutionIdentity` 按 `(sessionID, inputMessageID)` 局部记忆化，并支持可选注入已读取的 `sessions`；
     - 在 `sessionInvocationTopologyForTask` 中支持可选注入 `sessions`。
   - `packages/opencorvus/src/workbench/board.ts` 与 `packages/opencorvus/src/server/routes/orchestrator.ts`：
     - `compileBoard` 复用单次 `listTaskConversationAgentSessions(task.id)` 结果同时供给 `taskExecutionProjectionForTask` 与 `sessionInvocationTopologyForTask`；`GET /task/:taskID/conversation` 将已读取的 `agentSessions` 透传给 `compileBoard`，把每请求的 3 次树查询降为 1 次。
   - `packages/opencorvus/src/protocol/store.ts`：
     - 将 `latestSessionEvent` 和 `latestSessionOccurrenceEvent` 拆分为两条命中索引的分支查询并取 `(emitted_at, id)` 最大者。
   - `packages/opencorvus/src/permission/authority.ts`：
     - 新增 `pendingRequestedRows`（带 `NOT EXISTS (SELECT 1 FROM permission_ledger d WHERE d.decision_slot = permission_ledger.request_id)`），供 `list()` 与 `pendingForTask()` 使用，同时保留 `decisionFor` 完整图校验。
2. **前端错误呈现、标题解析与顶栏响应式修复（`packages/overlay`）**：
   - `packages/overlay/src/utils/error-details.ts`：新增 `formatErrorSummary(err)` 提取可读单行摘要（不含压缩 JS 堆栈帧）。
   - `packages/overlay/src/services/workspace.ts`：`applyDirectory` 通过 `checkConnection({ background: true, authority, onUnavailable })` 捕获真实断连原因并作为 `cause` 传递，错误文案使用 `t("cwd.set_failed")` 接入当前界面语言。
   - `packages/overlay/src/store/board.ts`、`packages/overlay/src/services/task.ts`、`packages/overlay/src/components/Conversation.tsx`、`packages/overlay/src/main.tsx`：
     - 任务标题在 `boardStore.tasks` 尚未就绪时从 `workLedgerTaskExecution` / `workLedgerActiveItem` 解析真实标题；
     - `Conversation.tsx` 错误卡片主体展示干净单行摘要 `failure.summary`，通过 `<Disclosure.Root>` 折叠展示完整 `failure.details` 技术诊断。
   - `packages/overlay/src/styles/surfaces/titlebar.css`：将菜单栏单字母折叠媒体查询断点从 `760px` 调整为 `420px`。

## 三、验证计划

1. **后端基准与聚焦单测**：
   - 新增/运行聚焦正向测试验证 `listConversationAgentSessionsForSessionTree`、`taskExecutionProjectionForTask`、`ProtocolStore.latestSessionEvent/latestSessionOccurrenceEvent`、`PermissionAuthority.list/pendingForTask` 的等价语义与边界情况；
   - 在真实 6.5 小时 Meridian DB 上重测 `GET /task/:id/conversation`、`GET /task/:id/board`、`GET /session/:id/conversation` 与 `EXPLAIN QUERY PLAN`。
2. **前端非 UI 单测、类型检查与构建**：
   - 新增 `formatErrorSummary` 正向单测（非 UI 纯工具）；
   - 运行 `bun run --cwd packages/opencorvus typecheck`、`bun run --cwd packages/overlay typecheck`、`bun run --cwd packages/overlay build`（不运行任何 UI 自动化测试）和文档检查。
3. **可见 Chrome 真实 GUI 视觉与交互验收**：
   - 在隔离端口（`14990`）启动包含本次后端与重建 overlay 静态资源的 OpenCorvus 服务（挂载同一只读/隔离 Meridian DB 副本，不杀死用户正在查看的 `14989`），用 Node.js Playwright 打开可见 Chrome（`channel: "chrome"`, `headless: false`）测试 `740×900` 窄窗与 `1440×900` 桌面端，快速连续点击 Mission 与全部子任务并截图人工复核。
