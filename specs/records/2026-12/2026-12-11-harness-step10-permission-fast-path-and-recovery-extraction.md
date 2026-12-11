# Harness 收敛重构 Step 10：权限热路径快慢双轨化并从 `session/loop.ts` 抽离 630 行恢复重建分支

## Recall

- **用户原始要求**：按已批准的 Harness 收敛重构总计划推进 Wave 3 **Step 10**：实现权限热路径快慢双轨分离（`full_access`、静态 `allow`/`deny` 规则走单事务轻量审计，跳过 `control_leases`/30s 心跳/`PermissionExecutionResultTable` 结果序列化），并将 `session/loop.ts` 底部 634 行权限续跑与 Worker/Scheduler 投影重建分支彻底剥离出核心循环，为 Step 11 抽取业务无关 `AgentLoop` 微内核清障。
- **验收指标**：
  1. **非阻塞快路径单事务轻量审计（`permission/authority.ts`）**：
     - 当非恢复续跑（`!exactContinuation`）、非异步协议任务 MCP（`providerKind !== "mcp" && providerKind !== "mcp_app"`）、且策略在内联即可确定放行或拒止（`full_access` 且规则非 `deny`/`ask`，或静态 `permission_rules.allow` / `permission_rules.deny`）且该 `request.id` 尚无既有账本记录时：
       - **静态 `deny`**：在 **1 次 `Database.immediateTransaction`** 内原子写入 `requested` + `denied`（并发布 `Event.Replied` `autoReply: true`），随即抛出 `RejectedError`（由 2 次写事务降至 1 次）；
       - **`full_access` / 静态 `allow`**：在 **1 次 `Database.immediateTransaction`** 内原子写入 `requested` + `allowed_once` + 无槽 `stale` 退场事实（`source_event_id = allowedRow.id`；静态 `allow` 同时发布 `Event.Replied` `autoReply: true`），随后直接调用 `await execute()` 返回结果——**零 `control_leases` 申请/续期/释放、零 30s `setInterval` 心跳、零 `execution_started`、零 `PermissionExecutionResultTable` 结果序列化落库、零 `execution_succeeded`**；
       - 通过 `validateCurrentPermissionLedger`（`permission/ledger-facts.ts`），对 `PermissionAuthority.history()` 完整保留不可变审计事实，对 `pending()`、`approvedMessageContinuations()`、`openContinuationRequestedRows()` 与 `reconcileInterruptedAttempts()` 零扫描负担。
  2. **阻塞慢路径与 MCP 协议任务 100% 保持原契约**：
     - `ask` 模式需人工审批 / 复用已保存授权（`allow_task`/`allow_project`）、`exactContinuation` 跨进程恢复、以及可能产生异步协议任务的 `mcp`/`mcp_app` 工具，完整保留 `Event.Asked`、`control_leases` 物理存活租约、`execution_started`、`mcp_task_created`/`mcp_task_status`、`PermissionExecutionResultTable` 至多一次重放与 `execution_succeeded`/`execution_failed`/`outcome_unknown` 崩溃恢复。
  3. **从 `session/loop.ts` 剥离 634 行恢复与投影重建分支**：
     - 抽取业务无关的 [permission-continuation.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/permission-continuation.ts)（承接 `resumePermissionContinuation`、`permissionInvocation`、`resumeOwnedPermissionInvocation`，零 import `orchestrator/*`/`engine/*`/`expert-squad/*`）；
     - 抽取领域自有的 [projected-permission-runtime.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/agent/projected-permission-runtime.ts)（承接 `reconstructProjectedPermissionRuntime` 与 `reconstructProjectedSchedulerPermissionRuntime`，零反向依赖 `session/loop.ts`）；
     - `session/loop.ts` 删除 634 行实现及 ~16 条仅服务于该分支的领域 import，仅保留薄转发 `SessionLoop.resumePermissionContinuation`。
  4. **零数据库迁移、全量门禁通过**：
     - 不改 SQLite 表结构（历史 `execution_succeeded` + `PermissionExecutionResultTable` 记录保持 100% 只读兼容）；
     - 新增正向契约测试 `test/permission-fast-path.test.ts`，更新受影响旧测试；通过 `typecheck`、`check:control-lease-owners`、`check:module-topology`（零 SCC）、`check:database-migrations`、`check:architecture-index`、`check:dead-code`、`api:routes-check`。
- **硬约束（`AGENTS.md`）**：
  - 单一事实来源，不引入特性开关或双轨 fallback；
  - 严格保留工作区 `permission/authority.ts`（L349 心跳清理）与 `session/loop.ts`（L207 import）的无关并行改动，提交时仅暂存 Step 10 改动；
  - `check:control-lease-owners` 保持 `permission/authority.ts` 的 2 处慢路径租约声明精确匹配。
- **已读资料与全仓搜索结论**：
  - 已读：`specs/current/architecture/security-permission.md`、`permission/authority.ts`（L340–580、L740–1510）、`permission/ledger-facts.ts`（L140–316）、`session/tool-outcome-facts.ts`、`session/loop.ts`（L3450–4164）、`agent/artifact-provenance-facts.ts`（L335–395）、`script/check/control-lease-owners.ts`、`script/check/module-topology.ts`、`test/permission-two-mode.test.ts`、`test/permission-execution-owner-process.test.ts`、`test/fixture/permission-execution-owner-process-worker.ts`、`test/session/permission-message-retirement.test.ts`、`test/session-deletion-cleanup.test.ts`。
  - 全仓搜索确认：
    - `requireMcpExecutionContext` / `recordMcpTask` 仅在 `mcp/index.ts`（MCP 协议调用）中被调用；
    - `permission/ledger-facts.ts:259-275` 原生允许 `[requested, allowed_once, stale]`（无 `execution_started`/`execution_succeeded`/result 行）通过 `validateCurrentPermissionLedger`；
    - `1aa29e04e` 新增的 `openContinuationRequestedRows` 已在 SQL 层跳过含 `decision_slot` + `stale` 的记录；
    - `session/loop.ts` 中 16+ 条 `agent/`、`expert-squad/`、`engine/`、`mcp/computer/` 导入仅服务于 `L3721–4084` 的两条投影重建函数。

---

## 问题深度与影响面分析

1. **可观察现象**：
   - 默认 `full_access` 模式下，每次普通的 `bash`、`write`、`edit`、`apply_patch`、`webfetch` 工具调用都要执行 4 次同步 `Database.immediateTransaction` 写锁、写入 5 行 `permission_ledger`、申请并释放 `control_leases`、启动 30s `setInterval` 心跳定时器，并把整份工具输出 JSON 序列化写入 `permission_execution_result` 表，随后在同一事务里又写入 `stale` 行自退场。
   - `session/loop.ts` 末尾堆积 634 行 `resumePermissionContinuation` 与两套 Worker/Scheduler 投影重建逻辑，强行把 `WorkerTurnDescriptor`、`RuntimeTemplateRegistry`、`PromptProfileResolver`、`DispatchAdapterContractRegistry`、`requireTask`、`createExactOrchestratorTool` 等 16+ 领域模块拉入通用会话循环。
2. **直接触发点与根因**：
   - `permission/authority.ts:995-1180` 对所有非只读工具无差别走重型跨进程阻塞审批状态机；
   - `session/loop.ts:3457-4084` 将跨进程权限续跑与领域运行时投影重建直接内联在 `SessionLoop` 命名空间中。
3. **旧路径未根治原因**：
   - 早先仅在 `completeExecution`（`authority.ts:480`）为 `full_access` 补打了一条事后 `stale` 退场行，但前面的 4 次写事务、`control_leases`、30s 心跳与 `PermissionExecutionResultTable` 序列化依然全量执行。
4. **影响面与不适用项**：
   - 新增：`packages/opencorvus/src/session/permission-continuation.ts`、`packages/opencorvus/src/agent/projected-permission-runtime.ts`、`packages/opencorvus/test/permission-fast-path.test.ts`。
   - 修改：`packages/opencorvus/src/permission/authority.ts`、`packages/opencorvus/src/session/loop.ts`、`packages/opencorvus/test/permission-two-mode.test.ts`、`specs/current/architecture/security-permission.md`、`specs/README.md`、`specs/records/2026-12/README.md`。
   - 不适用项：不修改 SQLite Schema；不修改 `PermissionPolicyRules` 的 Bash AST 求值规则与 `deny > ask > allow` 优先级；不改变 `ask` 模式人工审批与 MCP 协议任务的崩溃恢复语义。

---

## 实施方案

1. **`permission/authority.ts` 快慢双轨分流**：
   - 在 `authorizeAndExecute` 构造 `request` 并求值 `permission_rules` 后，增加清晰的 `tryInlineFastPath` 单事务入口：
     - 适用条件：`!expectedRequestID`、非 MCP 协议任务载体（`providerKind !== "mcp" && providerKind !== "mcp_app"`）、且规则决策为 `deny` 或 `allow` 或（`request.mode === "full_access" && ruleOutcome.decision !== "ask"`）；
     - 事务内先检查是否已有同 `request.id` 的存量账本记录：若有则安全退回慢路径以保留既有慢路径重放语义；若无则在单次 `Database.immediateTransaction` 内原子写入 `requested` + `denied`（快拒）或 `requested` + `allowed_once` + 无槽 `stale`（快放），零 `control_leases`、零 `setInterval`、零 `PermissionExecutionResultTable` 落库；
     - 放行后直接 `return execute()`，拒止则重试发布 `Event.Replied` 后抛出 `RejectedError`。
2. **抽离 `session/permission-continuation.ts` 与 `agent/projected-permission-runtime.ts`**：
   - `agent/projected-permission-runtime.ts` 独立承接 `reconstructProjectedPermissionRuntime` 与 `reconstructProjectedSchedulerPermissionRuntime`（零依赖 `session/loop.ts`）；
   - `session/permission-continuation.ts` 独立承接 `createPermissionContinuationRunner`（注入 `resolveTools`、`resolveOccurrenceHarnessGrants`、`resolveSessionMessageIdentity`、`structuredOutputReservation`、`loop` 回调，零反向依赖 `session/loop.ts`）；
   - `session/loop.ts` 删除 `L3451–4084`（634 行）与 16+ 条失效领域 import，仅保留薄转发导出。
3. **更新架构文档与测试并跑全套门禁**。

---

## 验证计划

1. 聚焦单测：
   - `bun test --cwd packages/opencorvus --timeout 90000 test/permission-fast-path.test.ts test/permission-two-mode.test.ts test/permission-ledger-facts.test.ts test/permission-ledger-migration.test.ts test/permission-continuation-recovery.test.ts test/permission-execution-owner-process.test.ts test/permission-memory-actions.test.ts test/permission-schedule-actions.test.ts test/permission-resource-description.test.ts test/permission-transport-hydration.test.ts test/session/permission-message-recovery.test.ts test/session/permission-message-retirement.test.ts test/session/permission-message-settlement.test.ts test/session-loop-tool-authority-integration.test.ts`
2. 静态与全仓不变量检查：
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run --cwd packages/opencorvus check:control-lease-owners && bun run check:module-topology && bun run check:database-migrations && bun run check:architecture-index && bun run api:routes-check && bun run check:dead-code`
