# 全仓横向排查与隐患治理方案：SQLite 热路径索引失效、错误摘要泄漏、会话原标题回退与开源文件图标全覆盖

## Recall

- **用户原始要求**：“请举一反三，杜绝隐患”（承接提交 `bd88e7007` 对 WebUI 任务加载卡死、`Failed to set directory` 报错、任务错误卡原始混淆堆栈泄漏、窄窗口菜单栏折叠为 `F E V H` 以及交付物文本方块替换开源图标的修复，对同类问题做全仓横向审计并彻底根治）。
- **验收指标**：
  1. 后端 `PermissionAuthority` 冷启动恢复（`resumeApprovedContinuations`、`reconcileInterruptedAttempts`）与权限授予查询（`activeGrant`）全部通过索引按项目作用域预过滤，不再全表扫描或对历史已退休请求执行 N+1 图校验；真实 `meridian-quant-v2`（940 条权限记录）冷启动耗时从 `1,293 ms + 257 ms` 降至 `< 30 ms`。
  2. 后端 `ProtocolStore.latestTaskEvent` 及全部 `protocolEventBelongsToTask(taskID) + type = ?` 查询消除因 `OR` 谓词导致 SQLite 退化为全库 `protocol_event_type_idx` 扫描和 `TEMP B-TREE` 排序，经 `EXPLAIN QUERY PLAN` 验证全部命中 `protocol_event_aggregate_seq_idx` / `protocol_event_task_idx` / `protocol_event_task_type_session_status_idx` / `protocol_event_mailbox_invocation_idx`。
  3. 前端所有错误摘要入口（`workspace.ts`、`main.tsx`、`ArtifactActions.tsx`）统一使用 `formatErrorSummary`（保留根因链、不泄漏混淆堆栈），详细堆栈仅保留在可折叠或诊断明细槽位；全仓核查确认无其他 inline 堆栈泄漏。
  4. 前端会话/任务标题回退（`Conversation.tsx` `selectedTaskTitle`）在 `isSessionSource()` 分支优先读取 Work Ledger 真实标题，避免加载或失败态直接暴露原始 `ses_...` 标识。
  5. 前端所有具体文件展示表面统一接入基于 `lucide-solid` 开源图标库的 `fileIconName(...)` 语义文件图标，消除全部剩余硬编码 `"file-document"` 和无图标文件下载芯片。
  6. 前端 `@media` 响应式断点全仓审计确认无其他类似 `F E V H` 的单字母折叠隐患。
  7. 所有改动附带聚焦正向非 UI 单元测试、`EXPLAIN QUERY PLAN` 与真实数据库基准复测、全量相关类型检查与构建，以及在隔离端口 `14990` 下通过可见 Google Chrome GUI 人工截图复核。
- **硬约束**（遵循 `AGENTS.md`）：
  - 先落盘 spec 再改代码；不添加 fallback、双源或遮蔽症状的补丁。
  - 禁止新增、修改或运行任何 UI 自动化测试；UI 验收必须使用可见浏览器与人工查看截图。
  - 工作区存在并行 agent 的未提交改动（含 `packages/opencorvus/src/permission/authority.ts` L345–364 与 `specs/records/2026-12/README.md`），不得覆盖或混入无关改动；不重启用户当前正在浏览的 `14989` 服务。
  - 完成后提交本任务精确范围的 Git 提交，拉取合并远端并自动 push。
- **已读资料与全仓搜索证据**：
  - `packages/opencorvus/src/permission/authority.ts`、`packages/opencorvus/src/permission/ledger-facts.ts`、`packages/opencorvus/src/permission/project-authority.ts`
  - `packages/opencorvus/src/protocol/store.ts`、`packages/opencorvus/src/protocol/protocol.sql.ts`、`packages/opencorvus/src/protocol/schema.ts`、`packages/opencorvus/src/storage/migrations/0001-baseline.sql`
  - `packages/opencorvus/src/workbench/board.ts`、`packages/opencorvus/src/engine/describe.ts`、`packages/opencorvus/src/engine/mailbox.ts`、`packages/opencorvus/src/engine/rewind.ts`、`packages/opencorvus/src/engine/cancellation-origin.ts`、`packages/opencorvus/src/engine/cancellation-projection.ts`
  - `packages/opencorvus/src/continuous-goal/controller.ts`、`packages/opencorvus/src/project/vcs.ts`、`packages/opencorvus/src/file/watcher.ts`
  - `packages/overlay/src/services/workspace.ts`、`packages/overlay/src/main.tsx`、`packages/overlay/src/components/App.tsx`、`packages/overlay/src/components/Conversation.tsx`、`packages/overlay/src/components/ConversationAgentRail.tsx`、`packages/overlay/src/components/ConversationSearchDialog.tsx`、`packages/overlay/src/components/FileChangesView.tsx`、`packages/overlay/src/components/DiffPreviewPanel.tsx`、`packages/overlay/src/components/ImagePreview.tsx`、`packages/overlay/src/components/SourceParts.tsx`、`packages/overlay/src/components/FileEditorPane.tsx`、`packages/overlay/src/components/FilePart.tsx`、`packages/overlay/src/components/interactive-artifact/ArtifactActions.tsx`、`packages/overlay/src/utils/subagent-presentation.ts`、`packages/overlay/src/utils/file-icon.ts`、`packages/overlay/src/utils/conversation-source.ts`、`packages/overlay/src/styles/**`

---

## 一、五类隐患横向审计结论与根因分析

### 类别 1：后端 SQLite（Structured Query Language Lite，嵌入式关系型数据库）索引失效与冷启动事件循环阻塞

| 位置 | 可观察现象与实测证据 | 根因 | 处理结论 |
| --- | --- | --- | --- |
| `packages/opencorvus/src/permission/authority.ts:1414` `resumeApprovedContinuations()` | 真实 `meridian-quant-v2` 冷启动单次同步阻塞 **`1,293.3 ms`**（`requested=940, replayed=0, resumed=0, live=0`），随项目时长线性恶化至数十秒。 | 调用 `requestedRows({ projectID })` 读取项目全部历史 `requested` 行（含 930 条已退休 `stale` 和 10 条 `execution_failed`），对每行执行 N+1 `decisionFor` 事务图校验与 `continuationReady` 查询。 | **修复**：新增 `openContinuationRequestedRows({ projectID })`，在 SQL 层按 `permission_ledger_project_time_idx`、`permission_ledger_decision_slot_idx`、`permission_ledger_request_idx` 预过滤出无 `decision_slot` 或未出现终态退休/失败事件（`stale` / `denied` / `cancelled` / `execution_failed` / `outcome_unknown`）的候选行，再保留 100% 完整 `decisionFor` + `continuationReady` 校验。 |
| `packages/opencorvus/src/permission/authority.ts:1721` `reconcileInterruptedAttempts()` | 真实 `meridian-quant-v2` 冷启动耗时 **`257.27 ms`**；`EXPLAIN QUERY PLAN` 显示 `SCAN permission_ledger USING INDEX permission_ledger_attempt_start_idx`（跨全部项目全扫）后执行 N+1 `outcome_slot` 查询。 | 从无 `project_id` 的 `execution_started` 行起步，再通过 `EXISTS` 反查所属项目，并在 JavaScript 循环里逐条查询 `outcome_slot`。 | **修复**：改为从 `owner`（`event_type='requested' AND project_id=?`，命中 `permission_ledger_project_time_idx`）`INNER JOIN` `execution_started`（命中 `permission_ledger_request_idx`），并在 SQL 中通过覆盖索引 `permission_ledger_outcome_slot_idx` 预过滤 `s.attempt_id IS NULL OR NOT EXISTS (SELECT 1 FROM permission_ledger o WHERE o.outcome_slot = s.attempt_id)`，按 `s.id` 去重，保留 `attempt_id IS NULL` 异常记录路径。实测 `257.27 ms -> 11.42 ms`（`0` 候选行）。 |
| `packages/opencorvus/src/permission/authority.ts:691` `activeGrant()` | `EXPLAIN QUERY PLAN` 证明每次 Ask-me 工具授权校验都执行两次全表 `SCAN permission_ledger`（分别扫 `grant_created` 和 `revoked`/`expired`）。 | 未使用 `project_id` 索引驱动 `grant_created` 连接，且无条件全表扫描全局 `revoked`/`expired`。 | **修复**：从 `owner`（`project_id=?`）索引连接 `grant_created`（命中 `permission_ledger_project_time_idx` + `permission_ledger_request_idx`），按 `rowid DESC` 排序并去重；仅当项目存在 `grant_created` 时再按 `request_id IN (...)` 查 `revoked`/`expired`（命中 `permission_ledger_request_idx`），完整保留跨同项目全部 grant 的 `grant_source_invalid` 完整性校验。 |
| `packages/opencorvus/src/protocol/store.ts:644` `latestTaskEvent()` | `EXPLAIN QUERY PLAN` 证明 `WHERE type = ? AND (aggregate_id = ? OR task_id = ?)` 退化为 `SEARCH protocol_event USING INDEX protocol_event_type_idx (type=?)` + `USE TEMP B-TREE FOR ORDER BY`，全库扫描该事件类型。 | `OR` 跨 `aggregate_id` 与 `task_id` 叠加 `AND type = ?` 导致 SQLite 无法使用 `protocol_event_aggregate_seq_idx` 和 `protocol_event_task_type_session_status_idx`。 | **修复**：对 `ProtocolAggregate.options`（`task`/`interaction`/`session`/`stream`）各执行一次索引点查 `(aggregate_type=? AND aggregate_id=? AND type=?)`（命中 `protocol_event_aggregate_seq_idx`）叠加一次 `(task_id=? AND type=?)`（命中 `protocol_event_task_type_session_status_idx`），取 `(seq DESC, emitted_at DESC, id DESC)` 最新者。完整保留“不掩盖损坏 aggregate_type 终态事件”的校验契约。 |
| `workbench/board.ts:205`、`engine/mailbox.ts:364,401`、`engine/rewind.ts:87,153` | `EXPLAIN QUERY PLAN` 证明全部 5 处 `and(protocolEventBelongsToTask(taskID), eq(ProtocolEventTable.type, ...))` 均退化为 `SEARCH protocol_event USING INDEX protocol_event_type_idx (type=?)` + `USE TEMP B-TREE FOR ORDER BY`。其中 `board.ts:205` 在每次 `compileBoard` 时运行。 | `protocolEventBelongsToTask(taskID)` 内部的 `OR` 叠加 `AND type = ?` 破坏 SQLite `MULTI-INDEX OR` 优化。 | **修复**：在 `ProtocolStore` 提供单源索引查询原语 `listTaskScopedEventsByType`、`countTaskScopedEventsByType`、`latestTaskScopedEventByType` 及事务内双分支查询辅助（利用 `protocol_event_task_identity_shape` 约束下两分支互斥的特性，分别命中 `protocol_event_aggregate_seq_idx` / `protocol_event_mailbox_invocation_idx` 与 `protocol_event_task_type_session_status_idx`）。 |
| **经实测排除（不修改）** | 1) `engine/describe.ts:135`：`EXPLAIN QUERY PLAN` 证实已走主键 `sqlite_autoindex_protocol_event_1 (id=?)`。<br>2) `workbench/board.ts:190`（无 `type` 的 `max(seq)`）：已走 `MULTI-INDEX OR`。<br>3) `continuous-goal/controller.ts:360`：已走 `type='continuous_goal.created'` + 主键 `session(id)`。<br>4) `Vcs.info()` / `FileWatcher.init()`：实测 `FileWatcher.init()` 仅 `19.1 ms`，`3.6 s` 耗时来自 Windows 下异步 `git status --porcelain=v2` 子进程本身，不阻塞事件循环。 | 均无 SQLite 扫描或事件循环阻塞根因。 | **明确排除**，避免无意义改动。 |

### 类别 2：前端错误摘要与混淆堆栈泄漏（`packages/overlay`）

- 全仓审查全部 14 处 `formatErrorDetails` 调用：`<Feedback details={...}>`、`showAppDialog(..., { details })`、`reportError`、`AppLog` 均已将明细收口至折叠区或诊断日志，不再平铺于用户正文。
- **两处摘要截断与一处明细缺失**：
  1. `packages/overlay/src/services/workspace.ts:763` `errorText(key, error)` 仅取 `error.message`，丢弃了 `new Error(t("cwd.set_failed"), { cause })` 携带的真实根因；改为使用 `formatErrorSummary(error)`，既展示根因链又不泄漏堆栈。
  2. `packages/overlay/src/main.tsx:400` `runtimeErrorMessage(error)` 改为使用 `formatErrorSummary(error)`（对单层 `ResizeObserver` 字符串返回完全一致的消息，同时为带 `cause` 的运行时错误提供清晰摘要）。
  3. `packages/overlay/src/components/interactive-artifact/ArtifactActions.tsx:53` `reportActionError` 改为同时传入 `message: formatErrorSummary(error)` 与 `details: formatErrorDetails(error)`。

### 类别 3：前端原始 ID 回退标题（`packages/overlay`）

- `packages/overlay/src/components/Conversation.tsx:739-742`：`selectedTaskTitle()` 在 `isSessionSource()` 分支直接 `sessionBoard()?.title || boardStore.selectedSource?.id || ""`，当会话板尚未加载或加载失败时暴露原始 `ses_...` ID。
- **修复**：引入 `workLedgerSessionExecution(sessionID)?.title`（复用既有单源 Work Ledger 查找函数），与任务分支保持一致。

### 类别 4：前端具体文件表面剩余硬编码 `"file-document"` 与无图标文件芯片（`packages/overlay`）

逐项排查全仓所有 `"file-document"` 引用，保留通用导航/菜单/分类标题（如侧栏 Tab、“新建文件”、变更日志、“文件”分组标题），将全部 8 处**指向具体文件/媒体**的表面升级为基于开源 `lucide-solid` 的 `fileIconName(...)` 或精确类型图标：

1. `packages/overlay/src/components/FileChangesView.tsx:116`：`fileIconName(props.row.item.file || props.row.fileName)`
2. `packages/overlay/src/components/DiffPreviewPanel.tsx:182`：`opening() ? "loading" : fileIconName(props.currentFilePath)`
3. `packages/overlay/src/components/ImagePreview.tsx:149`：图片加载失败占位由 `"file-document"` 改为 `"file-image"`
4. `packages/overlay/src/components/SourceParts.tsx:138, 515`：`sourceIcon` 与摘录弹窗“打开文件”按钮均改为 `fileIconName(source.path || source.filename || source.title, source.mediaType)`
5. `packages/overlay/src/components/FileEditorPane.tsx:1359`：二进制文件空预览改为 `fileIconName(fileTitle())`
6. `packages/overlay/src/components/interactive-artifact/ArtifactActions.tsx:204`：下载菜单项改为 `fileIconName(file.filename, file.mime)`
7. `packages/overlay/src/utils/subagent-presentation.ts:421`：子 Agent 文件活动项改为 `fileIconName(event.filename)`
8. `packages/overlay/src/components/FilePart.tsx:579`：`FallbackDownload`（`.msg-file-chip`）补齐 `<Icon name={fileIconName(props.name, props.mime)} size="compact" />`

### 类别 5：前端 `@media` 响应式断点排查

- 全仓 62 份样式表审查完毕：`mission-board.css:1155`（760px）、`settings.css:3762`（720px）、`settings.css:5331`（560px）仅做多列网格堆叠，未发现其他单字母折叠缺陷。

---

## 二、验证计划

1. **后端正向单测与 `EXPLAIN QUERY PLAN` 复核**：
   - 新增/扩展正向测试覆盖：`resumeApprovedContinuations` 跳过已退休/失败行且仍恢复待决与未退休已批准续做、`reconcileInterruptedAttempts` 仅扫描本项目未结清 `execution_started` 并保留异常行隔离、`activeGrant` 项目隔离与撤销失效、`latestTaskEvent` 索引化同时仍捕获损坏 `aggregate_type` 终态、`listTaskScopedEventsByType` / `countTaskScopedEventsByType` / `latestTaskScopedEventByType` 覆盖任务聚合行与 `task_id` 子行。
   - 在真实 `meridian-quant-v2` 数据库复测 `EXPLAIN QUERY PLAN` 及冷启动耗时对比。
   - 运行 `bun run --cwd packages/opencorvus test` 覆盖全部受影响测试套件与 `typecheck`。
2. **前端正向单测与构建**：
   - 运行 `bun test --cwd packages/overlay --conditions=browser` 覆盖 `file-icon`、`error-details`、`subagent-presentation` 等纯逻辑单测（严格禁止新增或运行任何 UI 自动化测试）。
   - 运行 `packages/overlay` `typecheck`、`check:css-tokens`、`build` 以及根仓库 `check:architecture-index`。
3. **可见 GUI 人工视觉复核**：
   - 在隔离端口 `14990` 启动后端服务，以 Node.js 启动可见 Google Chrome（`headless: false`）加载 `meridian-quant-v2` 真实项目，检查文件变更列表、Diff 预览打开按钮、来源引用与任务/会话切换页面截图并人工查看确认，结束后关闭隔离服务。
