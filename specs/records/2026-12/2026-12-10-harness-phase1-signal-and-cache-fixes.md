# Harness Phase 1（P0）：异步 Worker 取消作用域隔离与 Compaction/Orchestrator 前缀 KV 缓存修复

## Recall

- **用户原始要求与确认决策**：
  1. 在完成全局 Harness（智能体运行框架）缺陷深度审计后，用户明确决策：**“先修框架再做 case”**，优先落地 Phase 1 两项最高收益 P0 根因修复（D-01 + D-02）。
- **验收指标**：
  1. **D-01（异步 Worker 信号解绑与编排器取消作用域隔离）**：
     - 显式 `cancelTask` / `mission.abort` / `process.shutdown` 仍完整取消编排器及全部后台分离 Worker；
     - 编排器单轮物理 wake 的非任务级中止（例如压缩中断、单轮 wake 抢占或瞬时中止）仅取消编排器自身 `agentSession`，**不再**通过 `dispatch_agent` 绑定的 `input.signal` 或 `orchestrator.abort_cascade` 误杀已经 `commitSession` 并分离执行的后台 Worker。
  2. **D-02A（Compaction 多步前缀 KV 缓存保活，`0.00%` → 稳定前缀命中）**：
     - 修复 `CompactionWorkingContext.project` 在 `tailTokens <= workspace.readTokens` 时重复扣减 `tailTokens` 导致每步重算/缩减 `transcript[0..inline]` 的缺陷：在 `tailTokens <= workspace.readTokens` 范围内零字节变动复用冻结的 Step-0 `base` 渲染结果；
     - 将每步递增的 `<compaction-provider-progress>` 从 `promptMessage` 中解耦，改放于 `[...frozenBase, ...tail, progressMessage(completedSteps)]` 的最尾部，使 Step 0..N 共享 100% 字节一致的 `[...frozenBase, ...priorTail]` 前缀。
  3. **D-02B（Orchestrator 跨 Wake 系统前缀稳定）**：
     - 将每轮变化的 `## Current Wake Root Message` 与 `## Current Mission Acceptance Repair` 从 `runtime:orchestrator-wake-and-capabilities`（`system[1]`）迁入 `runtime:orchestrator-current-ingress`（`system[4]`），保持 `system[0..1]` 跨 wake 完全不变；
     - 在同一 `agentSession` 内按最新已完成压缩边界缓存 `baselineTaskProjection`，使 `runtime:orchestrator-live-task-baseline`（`system[2]`）在跨 wake 期间保持字节级稳定（仅当压缩推进边界时刷新），同时完全保留既有 `runtimeLabels` 与 `renderTaskProjectionContext` 契约。
  4. **聚焦正向测试与全量校验**：
     - 新增正向契约测试覆盖：D-01 编排器单轮 wake 中止后已分离 Worker 存活而 Task 级取消仍中止；D-02A 多步 Compaction 在 Step 0..N 保持 `base + priorTail` 前缀字节级完全一致且 `<compaction-provider-progress>` 递增准确；D-02B 跨 wake 保持 `system[0..2]` 稳定。
     - 回归通过 `compaction-provider-progress.test.ts`、`compaction-working-context.test.ts`、`compaction-transcript-budget.test.ts`、`compaction-read-pressure.test.ts`、`execution-cancellation-protocol.test.ts`、`orchestrator-initial-task-render.test.ts`、`mission-acceptance-delta.test.ts`、`memory/session-memory.test.ts`、`task-cancellation-permissions.test.ts` 与 `bunx turbo run typecheck`。
- **硬约束**：
  - 不改数据库 Schema，保留全部工作区无关改动，不触碰用户正在浏览的 `14964` 进程，精准提交并全钩子 push。

---

## 一、横向审计与影响面分析

### 1.1 D-01 横向审计（调度、唤醒、并发与取消终态路径）

- **全仓搜索**：已审计 `orchestrator/agent.ts`、`orchestrator/dispatch-agent-tool.ts`、`orchestrator/tools.ts`、`orchestrator/loop.ts`、`task-api/index.ts`、`session/prompt/cancellation.ts` 与 `agent/runner.ts`。
- **共享机制根因**：
  1. `dispatch-agent-tool.ts:701` 将 `const executionSignal = input.signal ? AbortSignal.any([input.signal, dispatch.signal]) : dispatch.signal` 传入已分离执行的 `trackedDispatch.signal`，使瞬态编排器 wake 信号（`input.signal`）在 `commitSession` 之后继续挂在后台 Worker 生命周期上。
  2. `orchestrator/agent.ts:648-674` 在 `executionSignal` 触发时无条件遍历 `Session.treeInProject(agentSession.id)` 取消所有后代会话，没有区分“任务级销毁（`task.cancel` / `mission.abort` / `process.shutdown`）”与“单轮编排 wake 中止”。
- **正常与终态路径核验**：
  - `task-api/index.ts:3164` 的 `cancelTaskOnce` 独立调用 `requestTaskAgentLifecycleCancellation` 遍历取消全部 Task 会话并等待所有 Prompt 句柄收敛，因此解绑单轮 wake 信号不会产生任何孤儿进程或取消泄漏。
  - 若在 `commitSession` **之前**（准备阶段）编排器 wake 中止，仍立即中止准备并释放 admission 租约，避免创建无主子会话。
  - 若 `input.signal` 因 `task.cancel` / `mission.abort` / `process.shutdown` 中止，则无论准备阶段还是已分离阶段均立即级联取消，保持双保险。

### 1.2 D-02 横向审计（全部 Compaction 与 Orchestrator 提示组装路径）

- **Compaction（D-02A）**：
  - `compaction-working-context.ts:180-185` 在 `prepare()` 已预留 `workspace.readTokens` 之后，`project()` 再次按 `capacityTokens - tailTokens - workspace.responseTokens - workspace.readTokens` 缩减 `base`，导致每增加一条 `ReadCompactionEvidence` 工具返回都触发 `transcript.render` 重新压缩早先消息，引发实测 `0.00%` 缓存命中率（19.29M 非缓存输入 Token）。
  - `compaction.ts:718-722, 1184` 将变化的 `<compaction-provider-progress>` 嵌入在 `...tail` 之前的 `promptMessage` 顶部，导致 `promptMessage` 与全部历史 `tail` 步步失效。
  - 修复后：在 `tailTokens <= workspace.readTokens` 时零重绘复用 `frozenBase`，并将 `<compaction-provider-progress>` 放在 `[...base, ...tail, progressMessage]` 尾部；仅当 `tailTokens > workspace.readTokens` 时才按剩余空间重算 `base`（同时更新 `remainingReadTokens` 预算精确不变）。
- **Orchestrator（D-02B）**：
  - `orchestrator/agent.ts:540` 每次 wake 都重新声明 `let baselineTaskProjection: TaskDesc | undefined`，导致每次唤醒都重写 `system[2]`（`runtime:orchestrator-live-task-baseline`）；且 `agent.ts:1782-1840` 把每轮变化的 `## Current Wake Root Message` 与 `## Current Mission Acceptance Repair` 拼进了 `system[1]`（`runtime:orchestrator-wake-and-capabilities`）。
  - 修复后：两段 per-wake 文本迁入 `runtime:orchestrator-current-ingress`（`system[4]`），`baselineTaskProjection` 在 `agentSession.id` + 最新压缩边界维度跨 wake 复用，使 `system[0..2]` 在整个未压缩周期内字节级稳定。
