# Harness 收敛重构 Step 07a：按需执行 `Snapshot` 与 `SessionSummary`，消除纯文本与只读步的 Git 热路径开销

## Recall

- **用户原始要求**：按已批准的 Harness 收敛重构总计划逐个推进修复，每次只专注一个问题；遵循用户强调的“对齐 `dsh` 多 OS（Operating System，操作系统）原生低资源高体验方案”，推进 Step 07 中与工作区并行改动零冲突的高收益性能根治项 **Step 07a（按需快照与按需摘要）**。
- **验收指标**：
  1. **单一只读分类来源**：在 [permission/invocation.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/permission/invocation.ts) 导出 `isWorkspaceReadOnlyBuiltin(toolName, args)`，直接复用既有的 `OBSERVATION_ONLY_BUILTINS` 与 `OBSERVATION_ONLY_BUILTIN_ACTIONS`，外加纯只读网络/内存内置工具（`webfetch`、`websearch`、`external_code_search`、`run_script`、`browser_preview_capture`、`browser_preview_capture_interaction_state` 与非 `install` 的 `skill_market`）；所有写文件、进程、MCP（Model Context Protocol，模型上下文协议）、Plugin、代理派发与未知工具一律保守判为可能变更工作区（返回 `false`）。
  2. **纯文本与只读步 0 次 Git 快照/摘要开销**：[session/processor.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/processor.ts) 的 `prepareStep` 不再无条件调用 `Snapshot.track()`；仅当该 step 首次准备执行可能变更工作区的工具前，通过单飞（single-flight）`ensureStepSnapshotBeforeMutation` 捕获一次 `Snapshot.track()` 记入内存步骤态（遵守 `step-start` 非流式 Part 不可变约束，不原地改写已落盘的 `step-start`）；在 `finish-step` 时仅当该步触发了变更前快照才调用结束 `Snapshot.track()` 与 `Snapshot.patch()`，并仅在产出真实 `patch`（`patch.files.length > 0`）时调用 `SessionSummary.summarize()`。纯文本回复与纯只读步（`read`/`glob`/`search_code`/`list`/`websearch`/`run_script`/`memory(session_read)` 等）实现 **0 次 `Snapshot.track()`、0 次 `Snapshot.patch()`、0 次 `SessionSummary.summarize()`**。
  3. **变更步的 Patch、Summary 与 Rewind 语义 100% 保持**：凡执行 `edit`/`write`/`apply_patch`/`bash` 等变更工具的步骤，仍严格在工具修改磁盘前完成单次 `Snapshot.track()`，在 `finish-step` 产出不可变 `step-finish`（含结束快照）与不可变 `patch`（`patch.hash` 即变更前基线树哈希）并运行 `SessionSummary.summarize()`；[session/summary.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/summary.ts) 的 `computeDiff` 同步支持以最早的 `step-start.snapshot`（兼容历史会话）或 `patch.hash`（按需快照会话）作为 `from` 基线，与最晚的 `step-finish.snapshot` 共同计算累计 diff，不破坏 `SessionRewind` 与跨步累计 diff（差异）计算。
  4. **聚焦正向契约测试**：新增正向契约测试验证纯文本步、纯只读工具步与真实变更步（含并行变更工具单飞去重）的 `Snapshot.track`/`Snapshot.patch`/`SessionSummary.summarize` 调用契约及最终 `patch`/diff 结果。
- **硬约束（`AGENTS.md`）**：
  - 单一分类来源（导出自 `permission/invocation.ts`，不另造第二份工具白名单）；
  - 严格保留 `session/processor.ts` 中并行任务的无关改动（L58–235 与 L1434–1462 的后台进程轮询阈值改动），仅精准暂存并提交本步改动；
  - 保持模块拓扑无环（通过 `check:module-topology`）；只写正向契约测试。
- **已读资料与全仓搜索结论**：
  - 已读：`packages/opencorvus/src/session/processor.ts`（L1045–1290、L1525–1660、L1935–1980）、`packages/opencorvus/src/session/summary.ts`（全文件）、`packages/opencorvus/src/session/rewind.ts`（L1–120）、`packages/opencorvus/src/permission/invocation.ts`（全文件）。
  - 全仓搜索确认：没有任何现存测试断言纯文本或只读步的 `step-start`/`step-finish` 必须携带 `snapshot`；`SessionSummary.computeDiff` 扫描最早带 `snapshot` 的 `step-start` 与最晚带 `snapshot` 的 `step-finish`，天然兼容纯只读步省略 `snapshot`；`SessionProcessor` 中没有任何工具直接返回 `AsyncIterable`（且 `processor.ts` 尚无对 `permission/invocation.ts` 的导入，新增单向导入无环）。

---

## 问题深度与影响面分析

1. **可观察现象**：
   - 在每一次 LLM（Large Language Model，大语言模型）推理 step 中，即使模型只是输出一句纯文本回复，或仅执行只读的 `read`/`glob`/`search_code`/`websearch`/`todo`，`SessionProcessor` 都会在 `prepareStep` 调一次 `Snapshot.track()`，在 `finish-step` 再调一次 `Snapshot.track()`、一次 `Snapshot.patch()` 和一次全量 `SessionSummary.summarize()`（拉取全会话消息并执行 `Snapshot.diffFull` + 写盘 `session-diff.json`）。
   - 在 Windows 等进程创建成本较高的操作系统上，单次纯只读步要平白派生 3–5 个 `git.exe` 子进程，造成明显的步间卡顿与磁盘/锁抖动。
2. **直接触发点与根因**：
   - `packages/opencorvus/src/session/processor.ts:1177` 在 `prepareStep` 无条件 `await Snapshot.track()`；
   - `packages/opencorvus/src/session/processor.ts:1597,1608,1622` 在 `finish-step` 无条件二次 `Snapshot.track()`、`Snapshot.patch()` 与 `SessionSummary.summarize()`。
3. **旧路径未根治原因**：
   - 早期为了保证“不漏记任何工具写文件”，简单粗暴地把快照钩在 `prepareStep` / `finish-step` 边界，没有在工具执行入口区分只读工具与可能变更工作区的工具。
4. **影响面与不适用项**：
   - 源码：`packages/opencorvus/src/permission/invocation.ts`、`packages/opencorvus/src/session/processor.ts`、`packages/opencorvus/src/session/summary.ts`。
   - 测试：新增 `packages/opencorvus/test/session/on-demand-snapshot.test.ts`，并回归 `test/round32-sandbox-rewind-hardening.test.ts`、`test/saved-session-snapshot-comparison.test.ts`、`test/session/processor-llm-activity-retry.test.ts`、`test/session/task-root-multistep-assistant.test.ts`。
   - 不适用项：无数据库 Schema 变更；不改动 `Snapshot` / `FileCheckpoints` / `SessionRewind` 底层实现；本步不触及 `apply_patch`/`edit`/`write` 编辑面合并与 `process` `stdin` 交互（分别作为后续单点步骤推进）。

---

## 实施方案

1. **统一只读工具判定（`packages/opencorvus/src/permission/invocation.ts`）**：
   - 导出 `isWorkspaceReadOnlyBuiltin(toolName: string, args: unknown): boolean`：
     - `OBSERVATION_ONLY_BUILTINS.has(toolName)` → `true`；
     - `WORKSPACE_READ_ONLY_EXTRA_BUILTINS.has(toolName)`（`webfetch`、`websearch`、`external_code_search`、`run_script`、`browser_preview_capture`、`browser_preview_capture_interaction_state`）→ `true`；
     - 多动作内置工具：`OBSERVATION_ONLY_BUILTIN_ACTIONS.get(toolName)?.has(action)` → `true`；`toolName === "skill_market" && action !== "install"` → `true`；
     - 其余所有内置与外部工具一律返回 `false`（保守视为可能变更工作区）。
2. **按需延迟快照与摘要（`packages/opencorvus/src/session/processor.ts` + `packages/opencorvus/src/session/summary.ts`）**：
   - 将 `preparedSteps` 元素升级为 `PreparedStepState`（`{ snapshot, snapshotTracked, snapshotPromise }`）；
   - `prepareStep` 仅落盘不含 `snapshot` 的不可变 `step-start` part 并登记 `activeStepState`，不再调用 `Snapshot.track()`；
   - 在 `LLM.stream` 的 `tools` 执行包装器内，调用前判断 `mcpAppToolLifecycles.has(name) || !isWorkspaceReadOnlyBuiltin(name, args[0])`：若可能变更工作区，先单飞执行 `ensureStepSnapshotBeforeMutation(targetStep)`（调用 `Snapshot.track()` 并登记到 `stepState.snapshot` 与当前步外层 `snapshot`，严格不修改已落盘的不可变 `step-start` part），完成后再执行工具；
   - `finish-step` 时仅当该步已捕获到基线快照（`stepTrackedSnapshot`）才调用结束 `Snapshot.track()` 与 `Snapshot.patch()`，并仅当 `patch.files.length > 0` 落盘 `patch` 后才调用 `SessionSummary.summarize()`；
   - `SessionSummary.computeDiff` 在扫描最早基线 `from` 时，依次识别 `step-start.snapshot`（兼容历史已落盘会话）与 `patch.hash`（按需快照落盘的变更前基线树），与最晚的 `step-finish.snapshot` 共同产出全会话累计 diff。
3. **聚焦正向契约测试（`packages/opencorvus/test/session/on-demand-snapshot.test.ts`）**：
   - 覆盖 `isWorkspaceReadOnlyBuiltin` 分类契约（全部只读内置与常见变更/外部工具）；
   - 覆盖真实 `SessionProcessor.process` 流式执行：
     1. 纯文本回复步：验证 `step-start` / `step-finish` 均正常持久化，`Snapshot.track` / `Snapshot.patch` / `SessionSummary.summarize` 调用次数均为 0；
     2. 纯只读工具步（`read` + `memory(session_read)`）：验证工具正常返回，`Snapshot.track` / `Snapshot.patch` / `SessionSummary.summarize` 调用次数均为 0；
     3. 真实 Git 仓库中并行执行多个变更工具（两个 `write`）：验证单飞仅在写前捕获 1 次前置快照、结束后 1 次后置快照、产出包含全部修改文件的真实 `patch` part 并同步更新 `SessionSummary`。

---

## 验证计划

1. 聚焦单测：
   - `bun test --cwd packages/opencorvus --timeout 30000 test/session/on-demand-snapshot.test.ts test/round32-sandbox-rewind-hardening.test.ts test/saved-session-snapshot-comparison.test.ts test/session/processor-llm-activity-retry.test.ts test/session/task-root-multistep-assistant.test.ts`
2. 静态与全仓不变量检查：
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run check:module-topology`
   - `bun run check:architecture-index`
