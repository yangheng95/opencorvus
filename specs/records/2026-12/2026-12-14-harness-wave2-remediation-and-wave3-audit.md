# Harness 二轮反直觉问题根因修复与三轮深度扫描方案

## 1. Recall（任务回溯、硬约束与全仓检索证据）

### 1.1 用户原始要求

1. 历史上下文：完成首轮对标 DeepSeek Harness（`@deepseek-ai/dsh`）与 OpenAI Codex（`codex-rs`）的 7 大项反直觉逻辑修复与减法重构（`6d419ffec`），并基于重构后代码扫描出 Wave 2 的 7 项新反直觉/架构闭环问题。
2. 当前轮用户指令：「先修复这些问题，然后基于重构后的代码扫描新的类似的问题」

### 1.2 核心交付目标与正向验收指标

| 编号 | 领域 | 正向验收指标（全部通过真实数据库、进程与流式工具链验证） |
| --- | --- | --- |
| **Wave2-P0-1** | 后台子代理与后台进程完成后的响应式唤醒（Reactive Wakeup） | 后台派发的 `delegate_agent(background: true)`（`status: "completed" \| "error"`）及移交后台的 `bash(background: true \| yield_time_ms)`（含 `BackgroundProcessRegistry` 与持久 `PersistentShellRegistry` 后台帧自然结束 `status: "exited"`）在无活跃同步等待者时，自动向父会话持久 `SessionInbox` 幂等投递真实参与者消息（`sourceKind: "subagent" \| "tool_context"`、`author: "subagent" \| "process"`）并唤醒处于 `idle` 的父会话；若父会话在消息被认领前已通过 `delegate_agent(wait/apply/discard/cancel)` 或 `process(output/stop)` 同步消费了该终态，自动撤销待处理收件箱唤醒项，杜绝重复空转轮次；非 `user` 作者的收件箱条目严格标记 `editable: false`。 |
| **Wave2-P0-2** | `Truncate.output` 会话自有 `tool-output` 恢复读取免误拦 | 统一单一事实源 `isSessionOwnedToolOutputPath`：精确识别当前 `(projectRoot, sessionID, taskID)` 自有的 `tool-output` 恢复目录（严格校验规范化 `realpath` 包含关系，绝不跨会话、跨任务或放行其他内部运行目录），在 `PermissionInvocation.permissionDescriptor`（只读工具保持观察级免弹窗）、`ReadTool` 批量 `files` 读取边界以及 `Task` 执行胶囊 `assertExternalDirectory` 边界一致放行只读恢复，同时写操作（`write`/`edit`/`apply_patch`）仍严格禁止越界写入。 |
| **Wave2-P1-1** | `code_intel`（LSP）1-based 坐标与相对路径归一化 + 安全恢复截断 | `code_intel` 将语言服务器返回的 0-based `range`/`selectionRange`/`targetRange`/`targetSelectionRange` 统一转换为与 `read`/`edit`/`code_intel` 入参一致的 **1-based** 行列号，将百分号编码 `file://` URI（Uniform Resource Identifier，统一资源标识符）归一化为工作区相对路径，为诊断码补充可读严重度标签（`error`/`warning`/`information`/`hint`），并改用 `Truncate.output` 替代破坏 JSON 结构的 64 KB 原始字节硬截断。 |
| **Wave2-P1-2** | `search_code`、`list`、`glob` 检索原语升级、合法源码目录可见性与分页 | `search_code` 新增 `fixed_strings`（字面量 `-F`）、`case_insensitive`（`-i`）、`context_lines`（`-C`）、`output_mode`（`"content" \| "files_with_matches" \| "count"`）及 `limit`/`offset` 分页，并将裸 `\r` 行偏移校准收敛为仅针对当前返回页涉及的 `"content"` 模式文件按需执行；`list` 从默认黑名单移除误杀源码的 `"bin/"` 与 `"env/"`、修正目录排除 glob，并新增 `depth` 与 `limit` 参数；`glob` 新增 `limit` 与 `offset` 确定性分页。 |
| **Wave2-P1-3** | 工具批次执行期间的用户插话即时抢占（Mid-Batch `next_step` Steer） | `executeCollectedToolCalls` 在相邻执行波次（wave）之间检查 `shouldPreemptRemainingWaves`（由 `SessionProcessor` 绑定 `SessionInbox.hasPendingNextStep(sessionID)`）：一旦检测到用户中途发来 `next_step` 纠偏消息，立即取消未启动波次的投机预取、不为未启动波次污染 `RepeatCallGuard` 或拍摄写前快照，并为剩余未执行 `tool-call` 写入真实跳过回执（满足模型协议 `tool_use` -> `tool_result` 配对完整性），随即提前进入下一轮优先消费用户新指令。 |
| **Wave2-P2-1** | `RepeatCallGuard` 动态时间戳错误去噪与同轮长等待保持 | 对工具输出/错误计算重复比较键时剥离易变挂钟时间戳与毫秒耗时噪声并纳入进程退出码/错误态锚点，使连续失败且仅耗时/时间戳变化的死循环命令稳定触发第 4..6 次软提醒与第 7 次硬熔断；当 `inputMessageID` 明确存在时，同一用户请求轮次内的 >120 秒人工审批或长推理间隔不再清空 `toolLoop.calls` 历史。 |
| **Wave2-P2-2** | 压缩后与进程冷重启后的内存态句柄（`bg_*` / `shell:*` / 子代理）确定性对账 | 丰富 `SessionCompaction` 的 `<deterministic-execution-ledger>` 活跃句柄元数据，并在 `SessionRuntimeContext` + `SessionLoop` 新增零冗余、按快照幂等去重的 `ephemeralHandlesUpdate`：当宿主冷重启导致活跃窗口内曾处于运行态的内存句柄丢失，或压缩摘要遗漏了仍在运行的内存句柄精确 ID 时，在当前轮用户消息尾部追加一次性可见 `<ephemeral_handles_update>` 对账上下文；常规无断层轮次零额外 token。 |
| **Wave 3** | 基于二轮重构后代码的三轮横向深度扫描 | 完成上述 7 项修复与全量验证后，对重构后的全链路代码执行第三轮深度审计，输出具备精确代码行号证据的新一轮改进清单。 |

### 1.3 硬约束（来自 `AGENTS.md`）

- 单一事实源：禁止后备路径（fallback）、双源逻辑与隐藏伪消息；所有投递给模型与界面的唤醒/上下文均须为持久层真实可见的参与者消息或标准 `kind="context"` 文本部件。
- 模块拓扑与无环硬门禁：`runtime/subagent-runtime.ts` 与 `runtime/tool-pipeline.ts` 严禁直接或间接引入 `engine/`、`mission/`、`orchestrator/`、`agent/`；必须通过领域无关回调接口与 `session/` 层解耦，并通过 `module-topology.ts --index` 校验。
- 所有 LLM（Large Language Model，大语言模型）交互保持流式；测试仅编写聚焦正向契约测试，禁止负向测试与任何 UI（User Interface，用户界面）自动化测试。
- 严格保护工作区并行任务（如 `fork-lineage.ts`、`subagent-runtime.ts`、`specs/README.md` 中的并行未提交改动），提交时对共享文件使用 `git apply --cached` 精确暂存本任务区块，验证通过后合并 `upstream` 并自动 `git push`。

### 1.4 已读资料与全仓检索证据

- 控制流、队列与唤醒横向审计：`session/inbox.ts`、`session/inbox-runner.ts`、`session/inbox-admission.ts`、`session/conversation-turn-adapter.ts`、`session/prompt/parts.ts`、`session/first-message-title.ts`、`runtime/subagent-runtime.ts`、`shell/background-registry.ts`、`shell/persistent-shell.ts`、`tool/delegate-agent.ts`、`tool/bash.ts`、`tool/bash-pty.ts`、`tool/process.ts`、`script/check/module-topology.ts`。
- 截断与权限边界：`tool/truncation.ts`、`project/runtime-paths.ts`、`project/instance.ts`、`permission/invocation.ts`、`permission/authority.ts`、`tool/external-directory.ts`、`tool/read.ts`。
- 代码智能与检索三剑客：`tool/code-intel.ts`、`lsp/manager.ts`、`tool/grep.ts`、`tool/search-code-lines.ts`、`file/ripgrep.ts`、`tool/ls.ts`、`tool/glob.ts`。
- 工具批次抢占、重复调用守卫与运行态上下文：`runtime/tool-pipeline.ts`、`session/processor.ts`、`session/tool-failure-cause.ts`、`session/compaction.ts`、`session/runtime-context.ts`、`session/loop.ts`、`test/runtime/tool-pipeline.test.ts`、`test/p2-harness-telemetry.test.ts`。

---

## 2. 横向根因分析与详细架构设计

### 2.1 Wave2-P0-1：调度/队列/唤醒横向审计与响应式唤醒闭环

- **全入口与多会话类型横向审计结论**：
  1. `SessionInbox` 已在 SQLite `SessionInboxItemTable`（`session.sql.ts:450,499`）与 Zod Schema（`inbox.ts:27`）声明了 `source_kind IN ('user', 'mission', 'goal_controller', 'subagent', 'tool_context')`，但生产代码中从未有投递 `"subagent"` 或 `"tool_context"` 的生产者。
  2. 会话准入边界：`conversation-turn-adapter.ts:19-21` 与 `inbox-admission.ts:48-55,113` 规定仅 `session.kind === "assistant"` 以及处于 `ExecutionClosure.state === "opened"` 的 `session.kind === "mission"` 会话消费 `SessionInbox`；`task` 与 `subagent` 会话由单次有界 Occurrence 驱动，已关闭（`closed`）的 `mission` 会话要求人工算子显式恢复才可重开。因此后台唤醒投递必须校验目标会话未删除/未归档且满足上述准入条件。
  3. 同步等待与异步唤醒并发竞态：若父会话正阻塞在 `delegate_agent(action: "wait")` 或 `process(action: "output", wait_ms)`，或在同一轮结束前主动调用 `wait`/`apply`/`discard`/`cancel`/`output`/`stop` 消费了已结束的后台任务，不得再在轮末触发第二次冗余唤醒轮。
  4. 多项目隔离：异步子进程退出或 Promise 结算回调触发时，外层 `AsyncLocalStorage` 项目上下文可能已退出，必须显式捕获派发时的 `directory` 并通过 `Instance.provide({ directory, fn })` 进入对应项目实例投递与唤醒。
- **实现设计**：
  1. `runtime/subagent-runtime.ts`：在 `ManagedSubagentEntry` 增加 `activeWaiters` 与 `consumedByParent` 计数/标志，`RegisterManagedSubagentRunInput` 增加领域无关回调 `onSettled?: (snapshot, meta: { consumedByParent: boolean; activeWaiters: number }) => void`，新增 `SubagentRuntime.markManagedRunConsumed(parentSessionID, sessionID)`；仅在自然终态 `"completed" | "error"` 时触发 `onSettled`（显式取消 `"aborted"` 不反向唤醒已发起取消的父会话）。
  2. `shell/background-registry.ts` 与 `shell/persistent-shell.ts`：
     - `BackgroundProcessRegistry` 在条目上维护 `consumedByReader`、`waiters.size` 与可选 `onExited` 回调；当 `settleEntry` 自然退出（`status === "exited"`，非 `stop` 主动终止）时触发 `onExited`，`readOutput` 读到非运行态或 `stop` 调用时标记 `consumedByReader = true`。
     - `PersistentShellRegistry.execute` 在 `yielded: true`（后台移交）帧上支持 `onBackgroundCommandSettled` 回调，在后台帧自然完成且未被 `readOutput`/`disposeShell` 消费时触发。
  3. 新增 `session/background-wakeup.ts`：
     - 提供 `notifyBackgroundSubagentSettled`、`notifyBackgroundProcessSettled`、`retirePendingSubagentWake`、`retirePendingProcessWake`。
     - 使用确定性幂等 `requestID`（`subagent-settled:<childSessionID>:<finalMessageID|endedAt>`、`process-settled:<processID>`、`shell-settled:<shellID>:<commandSeq>`）调用 `SessionInboxRunner.enqueueAndWake({ lane: "next_turn", sourceKind: "subagent" | "tool_context", author: "subagent" | "process", ... })`。
     - 在 `session/inbox.ts` 新增 `SessionInbox.removePendingByRequestPrefix(sessionID, prefix)`，并将 `itemRowToEntry` 的 `editable` 收紧为 `row.author === "user" && editable`。
     - 在 `tool/delegate-agent.ts`（`wait`/`apply`/`discard`/`cancel`）与 `tool/process.ts`（`output`/`stop` 观测到已退出）调用对应 `retirePending*Wake` 消除重复轮次。

### 2.2 Wave2-P0-2：会话自有 `tool-output` 恢复目录统一准入

- **根因**：`Instance.worktree` 表示当前执行沙箱工作树（如隔离子代理工作树、Fork 工作树或任务胶囊工作区），而 `Instance.project.worktree` 表示注册主仓根目录；`Truncate.output` 始终将超长工具输出写往 `ProjectRuntimePaths.rootSessionToolOutputDir(Instance.project.worktree, sessionID)` 或 `ProjectRuntimePaths.toolOutputDir(taskPrimaryProjectRoot(taskID), taskID, sessionID)`。当 `Instance.worktree !== Instance.project.worktree` 时，三处读取边界均误判该自有恢复文件越界。
- **实现设计**：
  1. 在 `permission/invocation.ts` 新增并导出 `sessionOwnedToolOutputCanonicalDir({ sessionID, taskID })` 与 `isSessionOwnedToolOutputCanonicalPath(candidate, { sessionID, taskID })`（基于 `realpathSync.native` 祖先解析与 `Filesystem.contains`）。
  2. `permissionDescriptor` 接收可选 `sessionID?: string`、`taskID?: string | null`（`PermissionAuthority.authorizeAndExecute` 传入的 `InvocationIdentity` 已天然携带这两个字段），`externalReadEffect` 对命中当前 `(sessionID, taskID)` 自有 `tool-output` 目录的只读工具返回 `undefined`。
  3. `tool/read.ts` 的 `assertBatchWorkspaceContained(ctx, filepath)` 与 `tool/external-directory.ts` 的 `assertExternalDirectory(ctx, target)` 复用同一归属判定放行当前会话自有的 `tool-output` 只读访问。

### 2.3 Wave2-P1-1：`code_intel` 1-Based 归一化与可恢复截断

- **实现设计**（`tool/code-intel.ts`）：
  1. 新增纯函数 `normalizeCodeIntelResult(raw, workspaceRoot)`：递归将所有 LSP 协议对象中的 `uri` / `targetUri` 转为工作区相对 POSIX 路径 `file` / `targetFile`，将 `range`、`selectionRange`、`targetRange`、`targetSelectionRange` 中的 0-based `{ line, character }` 转为 **1-based** `{ line: line + 1, character: character + 1 }`，并为诊断对象补齐 `severityLabel`（`1: "error"`, `2: "warning"`, `3: "information"`, `4: "hint"`）。
  2. 移除破坏 JSON 语法的 `decodeUtf8Prefix(..., 64 * 1024)`，改用 `Truncate.output` 在超限时保存完整合法 JSON 至会话 `tool-output` 并返回标准分页读取指引。

### 2.4 Wave2-P1-2：`search_code`、`list`、`glob` 升级与去冗余

- **`tool/grep.ts` + `file/ripgrep.ts` + `tool/grep.txt`**：
  - `search_code` 参数新增可选 `fixed_strings?: boolean`（`--fixed-strings`）、`case_insensitive?: boolean`（`--ignore-case`）、`context_lines?: number`（`0..20`，结合 `Ripgrep.parseSearchOutput(output, { includeContext: true })` 渲染上下文行）、`output_mode?: "content" | "files_with_matches" | "count"`、`limit?: number`（默认 `100`，上限 `500`）与 `offset?: number`（默认 `0`）。
  - 消除全量匹配文件的无差别二次 `rg --regexp "\\r[^\\n]"` 扫描：`files_with_matches` 与 `count` 模式完全跳过裸 `\r` 扫描；`content` 模式先按文件 `mtime` 排序并确定当前分页窗口 `offset..offset+limit` 实际命中的少量文件，仅对这些页面内 `line_number > 1` 的文件执行精确裸 `\r` 行号补偿。
- **`tool/ls.ts` + `tool/ls.txt`**：
  - 从 `IGNORE_PATTERNS` 移除合法源码目录 `"bin/"` 与 `"env/"`，修正目录排除 glob（避免 `!dist/*` 误伤 `dist-config.ts` 等前缀同名文件，统一使用目录精确排除 `!**/<dir>/**` 与文件精确排除 `!**/<file>`）。
  - 新增可选 `depth?: number`（限制目录树展开深度，超深子目录折叠提示）与 `limit?: number`（默认 `200`，上限 `1000`），收集后排序再截断以保证跨平台确定性输出。
- **`tool/glob.ts` + `tool/glob.txt`**：
  - 新增可选 `limit?: number`（默认 `100`，上限 `1000`）与 `offset?: number`（默认 `0`），截断提示明确给出下一批 `offset`。

### 2.5 Wave2-P1-3：工具批次波次间 `next_step` 即时抢占

- **实现设计**：
  1. `runtime/tool-pipeline.ts`：重构 `executeCollectedToolCalls` 为按波次（wave）准入执行——先按工具定义划分 `waves` 与 `afterSiblings`，每个波次启动前若已至少执行过一个前置波次，则调用可选回调 `shouldPreemptRemainingWaves?: () => Promise<boolean> | boolean`；一旦返回 `true`，立即中止所有剩余波次的投机预取（`discardSpeculative`），不为剩余波次执行 `beforeExecute`（不污染 `RepeatCallGuard`、不触发写前快照），并以非致命 `ToolWavePreemptedError` 为每个未执行调用生成标准 `onError` 回执后提前结束本批次。
  2. `packages/transport-protocol` 保持零改动；`session/processor.ts` 传入 `shouldPreemptRemainingWaves: () => SessionInbox.hasPendingNextStep(input.sessionID)`，使 `SessionLoop` 在当前正在执行的工具波次落盘后立即通过 `tryAdmitNextStepInbox` 接纳用户纠偏指令。

### 2.6 Wave2-P2-1：`RepeatCallGuard` 易变噪声归一化与同轮长间隔保持

- **实现设计**（`session/processor.ts`）：
  1. `CallRecord` 记录 `inputMessageID?: string`：当传入明确的 `inputMessageID` 时，仅在不同 `inputMessageID` 轮次且超过 `REPEATED_CALL_RUN_IDLE_MS` 时才清理旧历史，**绝不在同一 `inputMessageID` 轮次内因 >120 秒审批或长推理间隔清空 `toolLoop.calls`**。
  2. 新增 `normalizeOutputForRepeatComparison(text, metadata)`：剥离 ISO-8601 时间戳、纯耗时片段（如 `142ms`、`0.18s`、`1.24s`）等易变挂钟噪声，并将非零 `exit` 码 / `is_error` 状态编码进 `resultKey`；确保真正产生新进展或退出码变化的调用不被误判，而仅时间戳/耗时跳动的连续报错死循环稳定在第 4..6 次输出提醒、第 7 次触发硬熔断。

### 2.7 Wave2-P2-2：压缩与冷重启内存句柄确定性对账

- **实现设计**：
  1. `session/compaction.ts`：增强 `extractDeterministicExecutionLedger`，为活跃持久 Shell 补充 `busy` / `lastExitCode`，为受管子代理补充 `title` / `readOnly`。
  2. `session/runtime-context.ts` 与 `session/loop.ts`：新增 `SessionRuntimeContext.ephemeralHandlesUpdate({ sessionID, messages })`（使用独立元数据键 `ephemeral_handles_context` 构造可见 `TextPart(kind="context", source="system")`）：
     - 检测活跃窗口内最后状态仍为运行态但当前内存注册表中已不存在的 `bg_*`、`shell:*` 或后台子代理 `ses_*`（宿主冷重启失效），一次性注入已失效句柄清单；
     - 检测紧随 `compaction` 摘要之后仍在内存运行但摘要正文未包含其精确 ID 的活跃句柄，一次性补齐精确句柄清单；
     - 基于快照哈希幂等去重，常规轮次零输出、零缓存扰动。

---

## 3. 三轮深度扫描记录（基于 Wave 2 重构后代码的横向审计）

在完成 Wave 1 与 Wave 2 全部 14 项根因治理与做减法重构后，基于最新代码基线对网络与外部知识抓取（`tool/webfetch.ts`、`tool/websearch.ts`、`tool/websearch-service.ts`）、文件编辑与覆盖诊断（`tool/edit.ts`、`util/replace-exact.ts`、`tool/write.ts`、`session/index.ts`）、LSP（Language Server Protocol，语言服务器协议）冷启动链路（`lsp/manager.ts`、`lsp/client.ts`）、声明式生命周期钩子（`hooks/index.ts`、`tool/dispatcher.ts`）、PTC（Programmatic Tool Calling，程序化工具调用）配额（`tool/run-script.ts`、`tool/run-script-protocol.ts`）以及任务清单交互（`tool/todo.ts`）执行了第三轮全量扫描，新发现以下 7 类反直觉与工程瓶颈问题：

### 3.1 Wave3-P0-1：`webfetch` 硬裁剪超 49.5 KB 网页导致 `Truncate.output` 恢复机制彻底失效，且默认 Markdown 转换未剔除 `<nav>`/`<header>`/`<footer>`/`<svg>` 导航噪声

- **代码证据**：
  - `packages/opencorvus/src/tool/webfetch.ts:26-27,293-343`：`formatFetchedText` 先将超过 `TEXT_OUTPUT_MAX_BYTES`（`Truncate.MAX_BYTES - 512` ≈ 49.5 KB）的网页正文原地裁剪并拼接 `[webfetch output clipped: ... bytes omitted from model context]`，导致外层 `Tool.define`（`packages/opencorvus/src/tool/tool.ts:151-161`）收到已被裁剪至 `< 50 KB` 的字符串后判定无需落盘恢复，**超过 49.5 KB 的长文档后半部分被永久丢弃**（既无 `tool-output` 恢复文件路径，也无 `offset` / `max_chars` 分页参数）。
  - `packages/opencorvus/src/tool/webfetch.ts:50-76,363`：生成摘要片段的 `extractSourceTextFromHTML` 显式剔除了 `nav`、`body > header`、`body > footer`、`aside`、`[role="navigation"]`，但默认 `format: "markdown"` 使用的 `htmlToMarkdownService`（Turndown）仅移除了 `["script", "style", "meta", "link"]` 并直接转换整棵 `document.documentElement`，导致大型文档站顶部的全站导航菜单、内联 `<svg>` 图标与页脚直接占满前 30–45 KB 预算，真正正文尚未开始即被截断。
- **改进方向**：默认 Markdown 模式优先提取语义主内容（或剔除 `nav`/`header`/`footer`/`aside`/`svg`/`noscript` 样板节点，支持 `raw: true` 保留全页），移除 `formatFetchedText` 的私有硬丢弃裁剪，直接交给统一的 `Truncate.output` 落盘恢复或提供字符级 `offset`/`limit` 分页读取。

### 3.2 Wave3-P0-2：`edit` 匹配失败与多重命中缺少行号/空白差异定位诊断，且跨工作树 Fork（`isolation: "worktree"`）未继承父会话 `FileTime` 导致 `write` 被误拦

- **代码证据**：
  - `packages/opencorvus/src/util/replace-exact.ts:6-16` 与 `packages/opencorvus/src/tool/edit.ts:171-184`：`replaceExact` 仅做严格字节级 `indexOf`：当 `oldString` 存在行尾空格或缩进层级轻微偏差时，仅抛出泛化错误 `"Could not find oldString in the file..."`，不提示最接近的候选行区间或“仅空白/缩进不同”；当命中多处（`content.lastIndexOf(oldString) !== index`）时，仅提示 `"Found multiple matches..."`，**不告知共命中几处以及各自的 1-based 行号**（如 `Found 3 matches at lines 42, 118, 205`），迫使模型额外花费一轮 `search_code` 或 `read`。
  - `packages/opencorvus/src/session/index.ts:641-643` 与 `packages/opencorvus/src/tool/write.ts:96`：`Session.fork` 仅在 `Project.samePath(forkedSession.directory, original.directory)` 时调用 `FileTime.copySession`；当通过 `delegate_agent(fork_context: true, isolation: "worktree")` 派生隔离工作树子代理时，父工作区文件虽已同步到子工作树，但父会话已读的 `FileTime` 修订键（基于父目录绝对路径）未重映射至子工作树路径，导致子代理调用 `write` 覆盖父上下文刚读过的文件时仍触发 `"You must read file ... before overwriting it"`。
- **改进方向**：在 `replaceExact` 失败时补充多重命中的精确 1-based 行号列表与近似行/空白差异提示（或像 OpenAI Codex `apply_patch` 一样支持行尾空白归一化匹配）；在跨目录工作树 Fork 时按相对路径将父会话 `FileTime` 修订重映射拷贝至子工作树会话。

### 3.3 Wave3-P1-1：LSP 冷启动在首次 `edit` / `write` / `apply_patch` 中同步阻塞长达 10 秒且不响应工具 `AbortSignal`

- **代码证据**：
  - `packages/opencorvus/src/tool/edit.ts:223-228`、`packages/opencorvus/src/tool/write.ts:149-154`、`packages/opencorvus/src/tool/apply_patch.ts:288-296`：三处文件写工具均在返回前同步 `await LspManager.postEditDiagnostics(...)`，且**均未传入 `signal: ctx.abort`**。
  - `packages/opencorvus/src/lsp/manager.ts:234,319-332` 与 `packages/opencorvus/src/lsp/client.ts:52,216-256`：`postEditDiagnostics` 调用 `getOrStartClient` 时同步等待 `client.ready()`（`initialize` 请求超时硬编码为 `DEFAULT_REQUEST_TIMEOUT_MS = 10_000` 毫秒，不受 `diagnostics_timeout_ms = 800` 毫秒约束）。在大型仓库首次编辑触发 `typescript-language-server`、`rust-analyzer` 或 `basedpyright` 冷启动时，一次几毫秒的文本修改会被硬生生卡住最高 10 秒，且用户中途点击停止（`ctx.abort`）也无法立即解除等待。
- **改进方向**：`postEditDiagnostics` 透传 `signal: ctx.abort`，并为写后诊断设定有界冷启动等待窗口（例如首次冷启动后台异步预热 `getOrStartClient`，在 `diagnostics_timeout_ms` 内未就绪即先返回编辑成功并在后续步消费热 LSP 诊断）。

### 3.4 Wave3-P1-2：声明式 `PreToolUse` / `PostToolUse` 钩子未接入工具 `AbortSignal`，且 `PostToolUse` 载荷缺失结构化工具 `metadata`（无法识别 `bash` 非零退出码）

- **代码证据**：
  - `packages/opencorvus/src/tool/dispatcher.ts:47-65,179-183` 与 `packages/opencorvus/src/hooks/index.ts:901-907`：同步声明式钩子 `executeHookCommand` 调用未接收或透传当前工具执行的 `AbortSignal`（仅 `async: true` 分支绑定了 `reservation.signal`），导致用户在慢速钩子（最高 `120_000` 毫秒）运行期间中止会话时无法立即终止钩子子进程或 HTTP 请求。
  - `packages/opencorvus/src/hooks/index.ts:800-805`：`PostToolUse` 传给钩子脚本的 JSON 载荷仅包含 `{ event, project_dir, session_id, tool, call_id, args, output_preview }`，**完全丢失了 `out.metadata`**（例如 `bash` 的数字退出码 `metadata.exit`、`edit` 的变更文件摘要等）；由于 `bash` 命令返回非零退出码属于正常完成态（走 `PostToolUse` 而非 `PostToolUseFailure`），钩子脚本只能靠正则硬猜 `output_preview` 文本，无法可靠判断命令成败。
- **改进方向**：从 `dispatcher.ts` / `surface-resolver.ts` 向 `PreToolUse` / `PostToolUse` 全链路透传 `abortSignal`，并在 `PostToolUse` 载荷中附带脱敏后的有界 `metadata`（含 `exit`、`truncated` 等关键结构化字段）。

### 3.5 Wave3-P1-3：`websearch` 强绑定单一 Exa 托管 MCP 文本格式，单条结果格式微调即触发整次搜索抛错崩溃且缺少域名/时间过滤能力

- **代码证据**：
  - `packages/opencorvus/src/tool/websearch-service.ts:35-64`：`parseExaWebSearchText` 对上游返回的全部结果块逐块执行刚性整块正则 `/^Title: ([^\n]+)\nURL: (https?:\/\/[^\n]+)\nPublished: ([^\n]*)\nAuthor: ([^\n]*)(?:\n(?:Highlights:\n|Text: )([\s\S]*))?$/`；只要 8 条搜索结果中有任意 1 条缺少 `Author:` 行、多出扩展元数据行或字段顺序微调，第 46 行立即 `throw new ExaSearchResultFormatError` **炸毁整次搜索**。
  - `packages/opencorvus/src/tool/websearch.ts:14-17`：仅暴露 `{ query, numResults }` 两个参数，缺少对标 Codex / Claude Code 的 `include_domains`、`exclude_domains` 与时间新鲜度（`recency` / `start_published_date`）过滤参数。
- **改进方向**：将 `parseExaWebSearchText` 改为按键值行容错解析（单条异常降级保留其余有效结果，绝不因单条格式差异炸毁整批结果），并向 `websearch` 暴露域名白/黑名单与发布时间范围参数。

### 3.6 Wave3-P2-1：PTC `run_script` 硬编码 `MAX_RPC_CALLS = 32` 上限且内置桥接未透传 `taskID`，限制中等规模批量代码库分析

- **代码证据**：
  - `packages/opencorvus/src/tool/run-script-protocol.ts`（`MAX_RPC_CALLS = 32`）与 `packages/opencorvus/src/tool/run-script.ts:276-288,311`：模型启用 `run_script` 的核心场景正是在沙箱内一次性遍历 40–100 个文件或符号以节省多轮往返，但 `MAX_RPC_CALLS = 32` 使超过 32 次工具调用的批量只读脚本直接中途失败；此外 `run-script.ts:276-286` 调用 `PermissionAuthority.authorizeAndExecute` 时未传入 `taskID: ctx.executionAuthority?.kind === "task" ? ctx.executionAuthority.taskID : undefined`。
- **改进方向**：将只读观察 RPC 配额提升至合理批量规模（如 `128`–`256`，可与变更调用配额分层计量），并在 `run-script.ts` 权限身份中完整透传 `taskID`。

### 3.7 Wave3-P2-2：`todo` 工具每次勾选状态都强制整表重写并全量回显 JSON，长计划下产生 $O(N^2)$ 冗余 Token 消耗

- **代码证据**：
  - `packages/opencorvus/src/tool/todo.ts:9-29`：`todo` 仅支持 `read` 与整表覆盖 `write(todos: Todo.Info[])`，且每次 `write` 都将完整 `JSON.stringify(todos, null, 2)` 原样写回上下文。在 12–20 步的复杂任务中，模型每推进 1 步都要在工具入参和工具输出中各完整重复一遍全部条目文本，累计浪费数千输出与上下文 Token。
- **改进方向**：为 `todo` 增加按 `id` 增量更新状态的 `action: "update"`（如 `{ action: "update", patches: [{ id, status, content? }] }`），并在写入成功时返回紧凑进度摘要（如 `3/12 completed · active: ...`）而非整表美化 JSON。
