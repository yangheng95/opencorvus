# Harness 收敛重构 Step 06b：将 Doom-Loop 改造为“软警告可恢复 + 硬阈值熔断”两级机制

## Recall

- **用户原始要求**：按已批准的 Harness 收敛重构总计划逐一解决单个问题。此前 `Step 06a`（`018106d79`）已先交付无冲突的 `Truncate.output` 确定性头尾预览，`Step 06b` 因并行工作区正在修改 `session/processor.ts` 而暂缓；并行提交 `30fbfee4f` 落地后 `session/processor.ts` 已完全干净，现补齐并收口 `Step 06b`。
- **验收指标**：
  1. **单一权威拦截点（无并发竞态、无重复副作用）**：将重复工具调用检测从 `for await (stream.stream)` 的 `case "tool-call":` 滞后检查迁至 `SessionProcessor` 包装 `tools[name].execute` 的执行入口，确保在 `ensureStepSnapshotBeforeMutation` 与真实 `execute(...args)` 运行**之前**完成判定；既避免 AI SDK 抢先执行导致重复副作用与多余 Git 快照，又避免双处计数。
  2. **软硬两级熔断契约**：
     - **Tier 1（Soft Warning，软警告，可恢复不炸轮）**：跨轮连续或周期重复超过软阈值（普通工具 `REPEATED_CALL_SOFT_THRESHOLD = 3`，即第 4/5/6 次重复调用；运行中后台进程轮询 `REPEATED_LIVE_PROCESS_POLL_SOFT_THRESHOLD = 25`，即第 26–30 次轮询），或单一步内同参数并行重复达到 `DOOM_LOOP_THRESHOLD = 3`（第 3 次并行重复）时，跳过底层工具执行并抛出类型化 `RepeatedToolCallSoftWarningError`；AI SDK 将其转为标准 `tool-error` 持久化（`classification: "tool-execution"`, `kind: "repeated-tool-call-warning"`）并原样回传给模型，**不终止当前 Assistant Turn**，让模型读取引导后复用已有结果、调大 `wait_ms` 或调整策略。
     - **Tier 2（Hard Circuit Breaker，硬熔断）**：模型无视软警告继续重复超过硬阈值（普通工具 `REPEATED_CALL_ACROSS_TURNS_THRESHOLD = 6`，即第 7 次；运行中后台进程轮询 `REPEATED_LIVE_PROCESS_POLL_THRESHOLD = 30`，即第 31 次）时，跳过底层工具执行并抛出 `RepeatedToolCallHardBreakerError`；`case "tool-error":` 先将工具 Part 干净收敛为 `status: "error"`（`kind: "repeated-tool-call-hard-break"`，不留悬空 `running` Part），随后抛出该错误终止失控 Turn（`finish = "error"`）。
  3. **保留既有合法复读与实时轮询契约**：跨步合法复读最多 3 次（如压缩后重读同一证据文件）保持 `allow`；后台进程处于 `running` 状态时的 `process(output|list)` 保留更高的软硬阈值（25 / 30）并给出 `wait_ms` 建议，进程结束后立即恢复常规阈值（3 / 6）。
  4. **正向契约测试与门禁全绿**：在 `test/session-repeated-tool-call-loop.test.ts` 新增覆盖 `evaluateRepeatedToolCall` 纯函数判定以及真实 `SessionProcessor` 流式执行下“跨步软警告自愈”“同一步并行重复软拦截”“忽略软警告后硬熔断且无悬空 Part”的正向测试，并通过 `compaction-task-runtime.test.ts`、`typecheck`、`check:module-topology`、`check:dead-code`。
- **硬约束（`AGENTS.md`）**：
  - 单一事实来源：移除 `case "tool-call":` 中通过 `MessageStore.parts(id).slice(-3)` 的旧硬崩分支，不在 `tool-call` 与 `execute` 间重复计数；
  - `ToolFailureCause.classification` 必须遵守 SQLite DDL（`storage/ddl.ts:102`）允许集合，保持 `"tool-execution"`，仅通过 `kind` 区分软警告与硬熔断；
  - 所有 LLM 交互保持流式，工具反馈为真实可见 `tool-error` Part，禁止伪消息或隐藏消息；
  - 仅提交 Step 06b 自身文件，不混入工作区无关并行改动。
- **已读资料与全仓搜索结论**：
  - 已读：`packages/opencorvus/src/session/processor.ts`（L65–250、L1030–1310、L1440–1625、L1990–2095）、`packages/opencorvus/src/session/tool-failure-cause.ts`、`packages/opencorvus/test/session-repeated-tool-call-loop.test.ts`。
  - 全仓搜索确认：`DOOM_LOOP_THRESHOLD`、`REPEATED_CALL_ACROSS_TURNS_THRESHOLD`、`RepeatedCallTestHooks` 仅存在于 `session/processor.ts` 与 `test/session-repeated-tool-call-loop.test.ts`；`storage/ddl.ts:102` 约束 `failure.classification` 必须为 `'tool-input-invalid'|'tool-execution'|'llm-activity'|'processor-contract'`；`test/compaction-task-runtime.test.ts` 在 3 个连续步中合法重复调用 3 次 `read(evidence.txt)`，因此跨步软阈值设定为 `3`（允许前 3 次，第 4 次起软警告）兼顾防死循环与合法复读。

---

## 问题深度与影响面分析

1. **可观察现象**：
   - 任何单步 3 次同参调用或跨轮超过阈值的重复调用，均在 `session/processor.ts` 的 `for await (stream.stream)` 循环内直接 `throw new Error`，整轮 Assistant Turn 立刻进入 `finish = "error"`，模型完全没有机会读取纠偏提示并自我修正。
2. **直接触发点与控制流根因**：
   - 现有检测位于 `case "tool-call":`（L1476–1525），而 Vercel AI SDK 在 `tool-call` 事件到达消费端之前就可能已开始调用 `tools[name].execute`（见 L1166 注释）。这导致两个叠加缺陷：（a）重复调用的真实副作用和 Git 快照可能已经先发生；（b）在 `for await` 消费者里 `throw` 会跳入 `SessionProcessor` 外层 `catch`，直接摧毁整轮而非返回给模型一个可恢复的 `tool-error`（尽管 L80 的注释原本就期望模型读到工具报错后自主跳出循环）。
3. **旧路径未根治原因**：
   - `DOOM_LOOP_THRESHOLD` 与 `REPEATED_CALL_ACROSS_TURNS_THRESHOLD` 各自为政、都在消费端直接抛异常终结轮次，迫使后续只能给特定工具打更高阈值的补丁而缺少“先给模型可恢复工具报错，再硬熔断”的层级。
4. **影响面与不适用项**：
   - 修改：[session/processor.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/processor.ts)、[test/session-repeated-tool-call-loop.test.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/test/session-repeated-tool-call-loop.test.ts)。
   - 不适用项：无数据库 Schema 变更；不改动 `RepeatedCallRuns` 内存态到事件日志的持久化迁移（归 Step 13）；不改动 `config.ts` 中历史权限键 `doom_loop`。

---

## 实施方案

1. **统一两级判定函数（`session/processor.ts`）**：
   - 新增 `REPEATED_CALL_SOFT_THRESHOLD = 3`、`REPEATED_LIVE_PROCESS_POLL_SOFT_THRESHOLD = 25`，保留 `DOOM_LOOP_THRESHOLD = 3`、`REPEATED_CALL_ACROSS_TURNS_THRESHOLD = 6`、`REPEATED_LIVE_PROCESS_POLL_THRESHOLD = 30`；
   - 扩展 `repeatedCallRuns` 条目记录 `stepKey?: string`，`observeRepeatedToolCallDetail` 同步计算 `sameStepCount`；
   - 新增类型化错误 `RepeatedToolCallSoftWarningError` 与 `RepeatedToolCallHardBreakerError` 及统一评估函数 `evaluateRepeatedToolCall(sessionID, toolName, input, now?, stepKey?) -> { action: "allow" | "soft_warn" | "hard_break", count, cycleLength, sameStepCount, softThreshold, hardThreshold, liveProcessPoll, message? }`；
   - 保持 `RepeatedCallTestHooks` 向后兼容现有方法并导出 `evaluateRepeatedToolCall`、`REPEATED_CALL_SOFT_THRESHOLD`、`REPEATED_LIVE_PROCESS_POLL_SOFT_THRESHOLD`。
2. **在 `tools[name].execute` 权威入口前置拦截，并在 `case "tool-error":` 区分软硬收敛**：
   - 每个 `PreparedStepState` 分配唯一 `stepKey = "${assistantMessage.id}:${run.attempt}:${preparedSteps.length}"`；
   - 在 `tools[name].execute` 包装层（调用 `ensureStepSnapshotBeforeMutation` 与 `invokeExecute` 之前）登记 `observedRepeatedCallIDs.add(toolCallID)` 并执行 `evaluateRepeatedToolCall`：
     - `soft_warn`：调用 `settle()`，记录告警日志，抛出 `RepeatedToolCallSoftWarningError`（AI SDK 将其发为 `tool-error` 回传给模型，不执行底层工具、不崩 Turn）；
     - `hard_break`：调用 `settle()`，记录告警日志，登记 `hardRepeatedToolErrors.set(toolCallID, error)` 并抛出 `RepeatedToolCallHardBreakerError`；
   - 在 `case "tool-call":` 删除旧的 `MessageStore.parts().slice(-DOOM_LOOP_THRESHOLD)` 与无条件硬抛逻辑；仅在 `!observedRepeatedCallIDs.has(value.toolCallId)`（如无本地 `execute` 的 provider 工具或纯流桩测试）时补做一次观察且仅在 `hard_break` 时抛出；
   - 在 `case "tool-error":` 中保留 `classification: "tool-execution"`，按错误类型设置 `kind`（`"repeated-tool-call-warning"` / `"repeated-tool-call-hard-break"`），在工具 Part 持久化为 `status: "error"` 之后，若 `hardRepeatedToolErrors` 命中则立即 `throw` 终止失控 Turn。
3. **测试验证**：
   - 扩充 `test/session-repeated-tool-call-loop.test.ts` 覆盖纯判定与真实 `SessionProcessor` 流式软恢复 / 同一步并行软拦截 / 忽略软警告后硬熔断全链路；
   - 运行 `test/session-repeated-tool-call-loop.test.ts`、`test/session/processor-producer-boundary.test.ts`、`test/session/tool-failure-metadata.test.ts`、`test/compaction-task-runtime.test.ts` 及静态门禁。

---

## 验证计划

1. `bun test --cwd packages/opencorvus --timeout 60000 test/session-repeated-tool-call-loop.test.ts test/session/processor-producer-boundary.test.ts test/session/tool-failure-metadata.test.ts test/background-command-receipt.test.ts`
2. `bun run --cwd packages/opencorvus typecheck`
3. `bun run check:dead-code && bun run check:module-topology && bun run check:architecture-index`
