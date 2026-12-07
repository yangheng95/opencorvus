# 静默失败防护修复：循环工具调用检测、定时任务超时与跳过日志、`webfetch` 超时校验

## Recall

- **用户原始要求**：核实并修复外部代码审阅指出的三项静默失败问题，并起草回复：
  1. `session/processor.ts`：`observeRepeatedToolCall()` 在签名变化时即重置计数，导致 `A-B-A-B` 交替工具循环永远无法达到阈值 `6`。
  2. `scheduler/index.ts`：定时任务没有单次运行超时（per-run timeout），卡住的任务会长期占据活跃状态，后续 tick 被静默跳过且无任何日志。
  3. `tool/webfetch.ts`：`timeout` 参数接受 `0` 或负数，导致请求立刻被中止。
- **硬约束**：
  - 严格保留单一事实来源，不引入兼容层、后备路径或 host 端工具选择 gate。
  - 非用户界面（User Interface，UI）改动必须配套聚焦的正向测试，禁止负向测试。
  - 仅修改和提交本任务文件，完整保留工作区中无关修改与未跟踪目录；提交后执行拉取、普通合并、待推送审查与自动推送。
  - 同步更新 `specs/README.md` 与 `specs/records/2026-12/README.md`，通过文档与类型检查。
- **已读资料与全仓搜索结果**：
  - `packages/opencorvus/src/session/processor.ts`（`observeRepeatedToolCall`、`REPEATED_CALL_ACROSS_TURNS_THRESHOLD`、`DOOM_LOOP_THRESHOLD`、`RepeatedCallTestHooks`）及 `packages/opencorvus/test/session-repeated-tool-call-loop.test.ts`。
  - `packages/opencorvus/src/scheduler/index.ts`、`packages/opencorvus/src/scheduler/execution-inactivity.ts` 及全仓全部 6 个生产 `Scheduler.register` 入口：`automation-service.poll`、`scheduler-message-delivery.poll`、`continuous-goal.reconcile`、`worktree.gc`、`project.gc`、`tool.truncation.cleanup`，以及 `packages/opencorvus/test/instance-background-work.test.ts`。
  - `packages/opencorvus/src/tool/webfetch.ts`、`packages/opencorvus/src/util/abort.ts`、`packages/opencorvus/src/tool/bash.ts`、`packages/opencorvus/src/tool/browser-preview.ts` 及 `packages/opencorvus/test/tool/webfetch-body.test.ts`。
  - `specs/current/architecture/**`、`package.json`、`.github/workflows/test.yml`。

## 根因与影响面分析

### 1. `session/processor.ts`：交替/短周期工具循环漏检
- **可观察现象**：同一会话跨轮次交替调用两个或多个完全相同的工具参数（如 `A -> B -> A -> B -> ...`）时，循环检测计数每次都重置为 `1`，永远不会触发 `REPEATED_CALL_ACROSS_TURNS_THRESHOLD`（6，第 7 次超限）。
- **直接触发与根因**：`repeatedCallRuns` 仅保存单条 `{ signature, count, at }`，`observeRepeatedToolCall()` 仅比对 `current?.signature === signature`。该实现与上方注释中记录的原始事故（2026-08-17 两个 locator 交替调用 40+ 次）直接矛盾。
- **影响面**：会话流式处理器 `SessionProcessor.create().process()` 中的 `tool-call` 阶段及 `RepeatedCallTestHooks`。不会影响合法的进度型交错调用（例如 `edit(不同参数) -> test -> edit(不同参数) -> test`，因其不构成字节完全一致的周期循环）或短次数交错读取（如 `A, B, A, B` 仅 2 轮，远低于阈值 6）。

### 2. `scheduler/index.ts`：无单次运行超时与静默跳过 tick
- **可观察现象**：定时任务单次执行如果卡死，会一直保留在 `entry.activeByTask` 中；后续 `setInterval` 触发时 `requestStart()` 只写入 `entry.coalesced` 后直接返回，不输出任何日志，也不会取消卡死的当次运行。
- **直接触发与根因**：`Scheduler.Task` 仅接收 `entry.lifecycle.signal`（仅在销毁时中止），没有单次运行的超时取消机制；`requestStart()` 对跳过/合并的 tick 没有任何诊断输出。
- **横向审计（全部 6 个生产 `Scheduler.register` 入口）**：
  - 长生命周期协调轮询（内部显式等待子执行完成，且子执行已有独立无进展围栏 `createSchedulerExecutionInactivityFence` 或大语言模型（Large Language Model，LLM）流式活跃度监控 `withLLMActivity`）：
    - `automation-service.poll`（`packages/opencorvus/src/scheduler/automation-service.ts`）：在活跃任务期间循环 `waitForWake()`，不能被短墙钟超时误杀，应显式声明 `runTimeoutMs: null`。
    - `scheduler-message-delivery.poll`（`packages/opencorvus/src/protocol/scheduler-message.ts`）：等待 `reconciliation.completion`（可跨越完整会话唤醒执行），应显式声明 `runTimeoutMs: null`。
  - 有限时长周期维护/协调任务（可直接受 `Scheduler` 默认单次运行超时保护，默认 `DEFAULT_RUN_TIMEOUT_MILLISECONDS = 5 * 60_000`）：
    - `continuous-goal.reconcile`、`worktree.gc`、`project.gc`、`tool.truncation.cleanup`。
  - 所有任务（含 `runTimeoutMs: null`）在 tick 因上一次运行仍活跃或正在获取所有者而被跳过/合并时，都需要结构化告警日志（首次跳过立即可见，持续跳过按节流间隔周期告警，避免 1 秒轮询刷屏）。
  - 销毁路径（`disposeEntry` / `waitForPhysicalIdle`）和多项目隔离（`runOutsideInstanceContext` / `SchedulerTaskOwner`）保持单一所有权不变；即便有任务忽略 `AbortSignal`，仍保留在 `entry.active` 中以防重入并发腐化，同时后续跳过日志标记 `timedOut: true`。

### 3. `tool/webfetch.ts`：`timeout <= 0` 与非有限数未校验
- **可观察现象**：向 `webfetch` 传入 `timeout: 0` 或负数时，Zod schema 与 `executeWebFetch()` 均放行，随后 `Math.min((params.timeout ?? 30) * 1000, 120_000)` 保留非正毫秒数并交给 `abortAfterAny()` -> `setTimeout(..., ms)`，请求在下一个定时器 tick 立即中止。
- **直接触发与根因**：`WebFetchParameters.timeout` 仅声明为 `z.number().optional()`，缺少 `.positive()` 约束；`executeWebFetch()` 也没有对直调入口执行正有限数校验。
- **影响面**：`WebFetchParameters`（暴露给工具 JSON Schema 与 Zod 校验）和 `executeWebFetch()`。不影响合法正数秒值（含小数秒如 `0.05`）和省略 `timeout` 的默认 30 秒行为。

## 实施方案与验收指标

1. **`packages/opencorvus/src/session/processor.ts`**：
   - 将 `repeatedCallRuns` 改为每会话有界调用历史（保留最大长度 `REPEATED_CALL_MAX_CYCLE_LENGTH * (REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1)`，其中 `REPEATED_CALL_MAX_CYCLE_LENGTH = 4`）。
   - 保持 `REPEATED_CALL_RUN_IDLE_MS = 120_000` 间隔过期语义（相邻两次调用超过该间隔则清空旧历史）。
   - 在周期长度 `1..4` 中计算末尾连续完整重复周期次数与周期长度 `{ count, cycleLength }`（升序枚举保证单调用重复优先于偶倍周期）。
   - 保留 `observeRepeatedToolCall()` 返回 `count`，补充 `observeRepeatedToolCallDetail()` 与 `REPEATED_CALL_MAX_CYCLE_LENGTH` 测试钩子；在 `process()` 触发阈值时区分单调用重复与多调用周期循环输出准确反馈错误。
2. **`packages/opencorvus/src/scheduler/index.ts` 及 2 个长轮询注册点**：
   - 导出 `SchedulerTaskTimeoutError` 与 `DEFAULT_RUN_TIMEOUT_MILLISECONDS = 5 * 60_000`。
   - `Scheduler.Task` 增加 `runTimeoutMs?: number | null`（默认 `DEFAULT_RUN_TIMEOUT_MILLISECONDS`，`null` 表示由任务自身进展围栏负责）；在 `register()` 中校验 `interval` 与非空 `runTimeoutMs` 必须为正整数。
   - 在 `run()` 中为配置了超时的任务派生单次运行 `AbortController` 并用 `AbortSignal.any([lifecycleSignal, runController.signal])` 传递给 `task.run(signal)`；超时触发时以 `SchedulerTaskTimeoutError` 中止并输出 `log.error("scheduled task run timed out", ...)`，结束后及时清理定时器。
   - 在 `requestStart()` 跳过/合并 tick 时记录活跃元数据并输出节流的 `log.warn("scheduled task tick skipped while previous run is still active", ...)`（首次跳过立即记录，后续同一轮持续跳过按节流周期记录，包含 `id`、`state`、`elapsedMs`、`skippedTicks`、`intervalMs`、`timedOut`）。
   - 在 `automation-service.ts` 与 `scheduler-message.ts` 的 `Scheduler.register` 中显式声明 `runTimeoutMs: null` 并注明其各自现有的进展/活跃度围栏。
3. **`packages/opencorvus/src/tool/webfetch.ts`**：
   - 将 `WebFetchParameters.timeout` 更新为 `z.number().positive().describe("Optional timeout in seconds (max 120)").optional()`。
   - 在 `executeWebFetch()` 参数校验处增加 `!Number.isFinite(params.timeout) || params.timeout <= 0` 显式抛错，与 schema 约束保持单一契约。
4. **聚焦正向测试与验证**：
   - 更新 `packages/opencorvus/test/session-repeated-tool-call-loop.test.ts`：覆盖连续单调用重复、`A-B-A-B` 与 `A-B-C-A-B-C` 周期循环超阈值检测、短次数交错（如 2 轮）和有进展交错（如每次不同 `edit` + 相同 `test`）保持正常计数、空闲窗口重置与会话隔离。
   - 新增 `packages/opencorvus/test/scheduler-timeout-and-skip.test.ts`：覆盖单次运行超时触发 `SchedulerTaskTimeoutError` 中止与错误日志、取消后释放活跃占位并允许后续 tick/合并重跑、跳过 tick 输出结构化告警日志、以及非法 `interval`/`runTimeoutMs` 契约报错。
   - 在 `packages/opencorvus/test/tool/webfetch-body.test.ts`（或独立聚焦测试 `packages/opencorvus/test/tool/webfetch-timeout.test.ts`）中验证 `WebFetchParameters.safeParse` 与 `executeWebFetch` 对 `0`、负数、`NaN`、`Infinity` 返回明确校验错误，同时正小数秒（如 `0.05`）仍按契约执行。
   - 运行上述聚焦测试、现有 `instance-background-work.test.ts`、`bun run typecheck`、`bun run docs:check`、`bun run check:architecture-index`。

## 实施与验证结果

- **代码改动**：
  - `packages/opencorvus/src/session/processor.ts`：实现每会话有界调用历史（周期 `1..4`、空闲过期 `120_000ms`），检测连续重复与 `A-B-A-B` / `A-B-C-A-B-C` 周期循环，超阈值时输出区分单调用与周期循环的明确错误反馈。
  - `packages/opencorvus/src/scheduler/index.ts`：导出 `SchedulerTaskTimeoutError` 与 `DEFAULT_RUN_TIMEOUT_MILLISECONDS`（5 分钟）；`Scheduler.Task` 支持 `runTimeoutMs?: number | null`；校验正整数 `interval` 与 `runTimeoutMs`；超时触发单次运行 `AbortSignal` 并记录 `error` 日志；跳过/合并 tick 时按节流策略记录结构化 `warn` 日志（含 `state`、`elapsedMs`、`skippedTicks`、`intervalMs`、`timedOut`）。
  - `packages/opencorvus/src/scheduler/automation-service.ts` 与 `packages/opencorvus/src/protocol/scheduler-message.ts`：为两个已有内部进展/活跃度围栏的长生命周期协调轮询显式声明 `runTimeoutMs: null`。
  - `packages/opencorvus/src/tool/webfetch.ts`：`WebFetchParameters.timeout` 增加 `.positive()` 约束，`executeWebFetch()` 增加正有限数校验。
- **验证命令与实际结果**：
  - `bun run --cwd packages/opencorvus script/run-tests.ts test/session-repeated-tool-call-loop.test.ts test/scheduler-timeout-and-skip.test.ts test/tool/webfetch-timeout.test.ts`：全部通过（6 + 3 + 2 = 11 pass，67 断言）。
  - `bun run --cwd packages/opencorvus script/run-tests.ts test/instance-background-work.test.ts test/tool/webfetch-body.test.ts`：全部通过（含 `webfetch-body.test.ts` 6 pass / 34 断言）。
  - `bun run --cwd packages/opencorvus script/run-tests.ts test/protocol-scheduler-message-delivery.test.ts test/session/processor-producer-boundary.test.ts`：全部通过（1 + 17 = 18 pass，67 断言）。
  - `bun run --cwd packages/opencorvus typecheck`：通过（exit 0）。
  - `bun run docs:check`：通过（`354 ops, 26 groups`）。
  - `bun run check:architecture-index`：通过（`20 current documents indexed, every link live`）。
  - `bun run check:control-lease-owners` 与 `bun run check:sdk-imports`：全部通过。

