# Harness 收敛重构 Step 07b-1：为 `process` 工具补齐 `action: "input"`（后台进程 `stdin` 交互与 EOF 控制）

## Recall

- **用户原始要求**：按已批准的 Harness 收敛重构总计划推进 Wave 2 **Step 07b-1**：复用现有 `ProcessSupervisor` 原生 `stdin: "pipe"` 能力，为 `process` 工具补齐 `action: "input"`，使模型能够向 `bash(background: true)` 启动的交互式命令行、REPL（Read-Eval-Print Loop，交互式解释器）或等待确认的后台进程写入标准输入、按需关闭 EOF（End Of File，流结束）并等待新输出。
- **验收指标**：
  1. **`BashTool`（`packages/opencorvus/src/tool/bash.ts`）**：
     - 当 `params.background === true` 时以 `stdin: "pipe"` 启动 `ProcessSupervisor` 子进程；
     - 在注册 `BackgroundProcessRegistry.register(...)` 时传入 `writeInput(data, { eof })` 回调：检查 `supervisor.stdin` 存活且未关闭，按 Node.js WritableStream 背压语义写入 UTF-8 文本，若 `eof: true` 则调用 `stdin.end()` 并刷新完成；若管道已关闭或不可写则抛出明确错误。
  2. **`BackgroundProcessRegistry`（`packages/opencorvus/src/shell/background-registry.ts`）**：
     - `BackgroundProcessSnapshot` 暴露 `canAcceptInput: boolean`（`entry.status === "running" && Boolean(entry.writeInputFn) && !entry.stdinClosed`）；
     - 新增 `BackgroundProcessRegistry.writeInput({ sessionID, processID, data, eof, waitMs, maxChars, abort })`：校验归属 `sessionID`、运行态与可写性，写入前记录游标 `beforeCursor = entry.totalBytes`，调用 `writeInputFn(data, { eof })`（若 `eof` 则标记 `stdinClosed = true`），随后复用 `readOutput`（从 `beforeCursor` 读取，默认或按 `waitMs` 等待新输出或进程退出）返回增量输出与最新快照。
  3. **`ProcessTool`（`packages/opencorvus/src/tool/process.ts`）**：
     - 在 `ProcessParams` 新增 `action: "input"` 分支（`process_id`、`input: z.string()`、可选 `eof?: boolean`、可选 `wait_ms?: number`（0–30000，默认 1000）、可选 `max_chars?: number`）；
     - 保持 `permission/invocation.ts` 既有权威分类：`process(action: "list" | "output")` 为只读观察，`process(action: "input" | "stop")` 自动归属 `effectClass = "process"` 并经 `ToolTurnExecutionCoordinator` 串行化，不引入双源特判。
  4. **聚焦正向测试与全套门禁通过**：
     - 在 [background-command-receipt.test.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/test/background-command-receipt.test.ts)（或新建独立单测）增加真实跨平台子进程交互测试（向运行中的 Node/Bun REPL 连续写入多行 `stdin`、接收即时回显、`eof: true` 触发正常退出、已退出进程写入返回明确错误、跨会话隔离）；
     - 通过 `typecheck`、`check:module-topology --index`、`check:architecture-index`、`check:dead-code`。
- **硬约束（`AGENTS.md`）**：
  - 复用仓库现有 `ProcessSupervisor.Handle.stdin` 原语，不造平行子进程管理层；
  - 严格保留工作区 `shell/background-registry.ts` 与 `tool/bash.ts` 中的无关并行改动，局部暂存仅提交本步改动；
  - 零数据库 Schema 变更。
- **已读资料与全仓搜索结论**：
  - 已读：`tool/process.ts` 全文、`shell/background-registry.ts` 全文、`shell/process-supervisor.ts`（L150–250, L335–420，证实 `SpawnOptions.stdin?: "ignore" | "pipe"` 与 `Handle.stdin: NodeJS.WritableStream | null` 已全平台和 Task Capsule 原生支持）、`tool/bash.ts`（L478–595）、`permission/invocation.ts`（L55–138，证实 `OBSERVATION_ONLY_BUILTIN_ACTIONS` 仅放行 `list`/`output`，`input` 自动归类 `process` 且自动串行化）。

---

## 问题深度与影响面分析

1. **可观察现象**：
   - `bash(background: true)` 默认以 `stdin: "ignore"` 启动进程且 `process` 工具仅支持 `list`/`output`/`stop`，导致交互式 CLI、Python/Node REPL、需要 `y\n` 确认或流式输入的后台工具完全无法在 Agent 工具循环中交互完成。
2. **影响面**：
   - 修改：`packages/opencorvus/src/shell/background-registry.ts`、`packages/opencorvus/src/tool/bash.ts`、`packages/opencorvus/src/tool/process.ts`、测试文件、`specs/README.md`、`specs/records/2026-12/README.md`。
   - 不适用项：本步不改文件编辑工具面（归 Step 07b-2）；不改 `ProcessSupervisor` 底层协议。

---

## 验证计划

1. 聚焦单测：
   - `bun test --cwd packages/opencorvus --timeout 90000 test/background-command-receipt.test.ts test/harness-round4-parity.test.ts`
2. 静态检查：
   - `bun run --cwd packages/opencorvus typecheck && bun run check:module-topology --index && bun run check:architecture-index && bun run check:dead-code`
