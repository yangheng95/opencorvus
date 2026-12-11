# Harness 收敛重构 Step 11：拆分 `session/loop.ts` 为业务无关的 `AgentLoop` 微内核与领域适配器

## Recall

- **用户原始要求**：按已批准的 Harness 收敛重构总计划推进 Wave 3 收官步骤 **Step 11**：将经过 Step 08–10 瘦身至 3,481 行的 [session/loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/loop.ts) 拆分为业务无关的 `packages/opencorvus/src/runtime/agent-loop.ts`（目标 <1,000 行）微内核与极简单一的 `TurnLifecycleAdapter` 接口，将 Task-root / Orchestrator、专家团 Projected Worker、普通会话 Inbox / Mission 能力授权以及跨进程中断恢复逻辑外置至各自领域模块，并在 [module-topology.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/script/check/module-topology.ts) 中固化单向拓扑红线（`runtime/agent-loop.ts` 禁止导入 `orchestrator/*`、`engine/*`、`mission/*`、`expert-squad/*`、`agent/*`、`scheduler/*`、`protocol/*`）。
- **验收指标**：
  1. **业务无关 `AgentLoop` 微内核（`packages/opencorvus/src/runtime/agent-loop.ts`，<1,000 行）**：
     - 承接纯核心 ReAct（Reasoning and Acting，推理与行动）单步/多步状态机与纯算法：`TurnLifecycleAdapter` 接口、`executeStep`（上下文投影构建 -> 请求预算与预测压缩门禁 -> 流式 LLM/工具执行 -> 响应式压缩/防抖动熔断 -> `continue`/`stop` 决策）、结构化输出 Schema 校验与工具构造（`validateStructuredOutputPayload`、`createStructuredOutputTool`、`structuredOutputReservation`）、预测预算与压缩抖动检测（`predictiveCompactionDecision`、`compactionThrashingOverflow`、`completedCompactionForSource`、`hasPostCompactionMaterialForSource`、`summarizeModelMessagePayloads`、`lastRequestTokenUsage`）、消息状态收集与待投递分区（`collectLoopState`、`partitionPendingDelivery`、`currentUnacceptedInputBatch`、`failedAcceptedInputBatch`、`shouldEnterStandby`、`selectPromptFinalMessageFromNewest`、`continuedUserInputSystem`）；
     - 零 `import`（含 `import type`）自 `orchestrator/*`、`engine/*`、`mission/*`、`expert-squad/*`、`agent/*`、`scheduler/*`、`protocol/*`。
  2. **领域适配器彻底剥离出 `session/loop.ts`**：
     - [task-root-turn-adapter.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/orchestrator/task-root-turn-adapter.ts)：承接 `projected-scheduler` / Task-root 激活助手复读与身份校验、`taskRootTurnSelection` 模型绑定、决策回执/补救提示与终态回复完整性校验（`TaskRootIngressIntegrityError`）；
     - [worker-turn-adapter.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/agent/worker-turn-adapter.ts)：承接 `projected-worker` 的 `WorkerTurnDescriptor` 读取、工具开关提取与模型解析分发；
     - [conversation-turn-adapter.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/conversation-turn-adapter.ts)：承接 `assistant`/`mission` 的 `SessionInbox` 轮次/步边界准入与退场恢复、`resolveOccurrenceHarnessGrants` 及 Mission 能力搜索权威解析；
     - [interrupted-assistant-recovery.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/interrupted-assistant-recovery.ts)：承接 `recoverInterruptedAgentCoordinationPart` 与 `terminalizeRecoveredIncompleteAssistant`（将 11 条仅服务于崩溃恢复的领域导入移出 `session/loop.ts`）；
     - `session/loop.ts` 瘦身为薄宿主装配壳（~1,300 行，较 Wave 3 起点 6,235 行净削减 >75%），保持对外 `SessionLoop` API 与 `TestHooks` 100% 兼容且零行为漂移。
  3. **机械化拓扑红线（`check:module-topology`）**：
     - 在 [module-topology.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/script/check/module-topology.ts) 新增 `forbiddenDependencyRules` 检查（校验所有 runtime 与 type 导入边）并将 `packages/opencorvus/src/runtime/agent-loop.ts` 加入 `cleanImportEntrypoints`，确保单向依赖护栏在每次提交和 `pre-push` 自动执行。
  4. **聚焦正向测试与全套门禁**：
     - 新增正向契约测试 `packages/opencorvus/test/runtime/agent-loop.test.ts`（独立验证无 SQLite/无领域依赖的 `AgentLoop.executeStep` + `TurnLifecycleAdapter` 全流程、预测预算熔断、压缩抖动熔断、结构化输出收敛、待投递分区）；
     - 运行全套受影响集成回归测试（`agent-runner-fresh-session-authority`、`orchestrator-control-message`、`orchestrator-streamed-dispatch-settlement`、`session-loop-tool-authority-integration`、`context-budget-decision`、`compaction-thrashing-and-projection`、`session-pending-delivery`、`session-inbox`、`session-loop-execution-occurrence`、`compaction-single-step`）；
     - 通过 `typecheck`、`check:module-topology --index`、`check:control-lease-owners`、`check:control-state-redundancy`、`check:architecture-index`、`check:dead-code`。
- **硬约束（`AGENTS.md`）**：
  - 零数据库 Schema 变更；单一事实来源，不引入兼容双轨实现；
  - 保持所有 LLM 调用流式不变；
  - 严格保留工作区 `session/loop.ts` 中 3 处无关并行改动（`@/engine/decision-tool-names`、`InstructionPrompt.sessionSystem`、`pollDurableWake` 指数退避），暂存提交时通过局部暂存仅纳入 Step 11 改动；
  - `executeCompactionControl` 的 `acquireControlLease` 保留在 `session/loop.ts` 内，保持 `check:control-lease-owners` 声明精准匹配。
- **已读资料与全仓搜索结论**：
  - 已读：`packages/opencorvus/src/session/loop.ts` 全文（3,481 行）、`packages/opencorvus/script/check/module-topology.ts` 全文、`packages/opencorvus/script/check/control-lease-owners.ts`、`packages/opencorvus/script/control-state-redundancy-check.ts`、`specs/current/architecture/03-control.md`、`specs/current/architecture/README.md`、`specs/current/architecture/task-control-plane.md`。
  - 全仓搜索确认：
    - `session/loop.ts` 当前仍有 22 条来自 `orchestrator/*`、`engine/*`、`mission/*`、`agent/*`、`scheduler/*`、`protocol/*` 的领域导入，其中 11 条仅服务于 `terminalizeRecoveredIncompleteAssistant`（L2168–2476）；
    - `SessionLoop` 对外所有调用方（`session/prompt/index.ts`、`permission/authority.ts`、`engine/task-root-ingress-delivery.ts`、`mission/process-recovery.ts`、`server/routes/session.ts`、`session/shell-exec.ts`）均经由 `SessionLoop.*` 命名空间调用，薄装配壳可零破坏保持全部公开契约；
    - 现有 `check:module-topology` 仅检查 SCC 与 clean import，不含单向边界规则；本步为其补齐 `forbiddenDependencyRules` 机械门禁。

---

## 问题深度与影响面分析

1. **可观察现象**：
   - 尽管 Step 08–10 已将 `session/loop.ts` 从 6,235 行削减至 3,481 行，但通用 ReAct 循环状态机仍与 `projected-scheduler`（Task-root 激活/决策补救/完整性校验）、`projected-worker`（`WorkerTurnDescriptor`/模型解析）、`SessionInbox`（普通/Mission 会话队列准入）、以及 309 行跨进程中断工具恢复（`dispatch_agents`/`respond_agent_coordination`/panel/scheduled effect）混写在同一命名空间内。
2. **直接触发点与根因**：
   - 缺少独立的业务无关 `AgentLoop` 微内核与显式 `TurnLifecycleAdapter` 接口边界，导致每个新领域特性都直接往 `session/loop.ts` 追加 `if (runtimeIdentity?.identityKind === ...)` 分支和跨层 import；
   - 拓扑检查脚本缺少对核心运行时的“禁止反向导入业务域”规则，无法阻止回潮。
3. **影响面与不适用项**：
   - 新增：`packages/opencorvus/src/runtime/agent-loop.ts`（698 行）、`packages/opencorvus/src/runtime/turn-budget.ts`（537 行，纯预算/压缩防抖动/结构化输出原语，同样受拓扑红线保护）、`packages/opencorvus/src/orchestrator/task-root-turn-adapter.ts`、`packages/opencorvus/src/agent/worker-turn-adapter.ts`、`packages/opencorvus/src/session/conversation-turn-adapter.ts`、`packages/opencorvus/src/session/interrupted-assistant-recovery.ts`、`packages/opencorvus/test/runtime/agent-loop.test.ts`。
   - 修改：`packages/opencorvus/src/session/loop.ts`、`packages/opencorvus/script/check/module-topology.ts`、`specs/current/architecture/03-control.md`、`specs/README.md`、`specs/records/2026-12/README.md`。
   - 不适用项：不改动 Orchestrator / Worker / Mission 对外行为；不改动 SQLite 表结构；不改动 `waitForUserMessage` 100ms 轮询（归 Step 13）；不合并多套子代理运行器（归 Step 12）。

---

## 实施方案

1. **抽取 `packages/opencorvus/src/runtime/agent-loop.ts`（<1,000 行）**：
   - 定义单一 `TurnLifecycleAdapter` 接口（`resolveTurnConfig`、`beforeTurn`、`afterStep`、`shouldContinueAfterStep`、`onTurnComplete`）与 `AgentLoop.executeStep` 核心 ReAct 单步状态机；
   - 迁入全部无领域依赖的纯算法与预算门禁（结构化输出校验与工具构造、`predictiveCompactionDecision`、`compactionThrashingOverflow`、`estimateTurnRequestBudget`、`evaluatePredictiveBudgetGate`、`evaluateReactiveCompactionGate`、`collectLoopState`、`partitionPendingDelivery`、`currentUnacceptedInputBatch`、`failedAcceptedInputBatch`、`shouldEnterStandby`、`selectPromptFinalMessageFromNewest`、`maintenanceSummaryFailureMessage`、`continuedUserInputSystem`、`summarizeModelMessagePayloads`、`lastRequestTokenUsage`、`completedCompactionForSource`、`hasPostCompactionMaterialForSource`）。
2. **抽取 4 个高内聚领域适配器**：
   - `orchestrator/task-root-turn-adapter.ts`（Task-root 激活协调器）；
   - `agent/worker-turn-adapter.ts`（Worker 描述符与模型解析）；
   - `session/conversation-turn-adapter.ts`（Conversation / Mission Inbox 与能力授权）；
   - `session/interrupted-assistant-recovery.ts`（跨进程中断助手与领域工具恢复）。
3. **瘦身 `session/loop.ts` 为薄宿主装配层**：
   - `processTurn` 委托 `AgentLoop.executeStep`，通过组装领域适配器注入 `TurnLifecycleAdapter`；
   - 保留 `SessionLoop` 全部导出签名与 `TestHooks`，不破坏任何既有调用方与单测。
4. **在 `module-topology.ts` 固化单向依赖红线**，新增 `test/runtime/agent-loop.test.ts` 并跑全套验证。

---

## 验证计划

1. 新增微内核单测：
   - `bun test --cwd packages/opencorvus test/runtime/agent-loop.test.ts`
2. 聚焦集成回归：
   - `bun test --cwd packages/opencorvus --timeout 90000 test/agent-runner-fresh-session-authority.test.ts test/orchestrator-control-message.test.ts test/orchestrator-streamed-dispatch-settlement.test.ts test/session-loop-tool-authority-integration.test.ts test/context-budget-decision.test.ts test/compaction-thrashing-and-projection.test.ts test/session-pending-delivery.test.ts test/session/session-inbox.test.ts test/session/session-loop-execution-occurrence.test.ts test/session/compaction-single-step.test.ts`
3. 静态与拓扑红线门禁：
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run check:module-topology --index && bun run --cwd packages/opencorvus check:control-lease-owners && bun run check:control-state-redundancy && bun run check:architecture-index && bun run check:dead-code`
