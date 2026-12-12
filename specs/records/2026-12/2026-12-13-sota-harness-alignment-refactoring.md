# SOTA Harness 深度对齐重构方案（全步长 KV Cache 静态前缀闭环、预准入压缩门禁、多轮/异步子代理生命周期、统一 `yield_time_ms` 终端移交、多块原子编辑与自包含 Rollout 投影）

## Recall

- **用户原始要求**：
  1. 对比流行的 DeepSeek Harness（`dsh`）、OpenAI Codex CLI（Command Line Interface，命令行界面）、Claude Code 与 Pi Coding Agent 等 SOTA（State of the Art，当前最优技术水平）Harness，系统识别当前 OpenCorvus Harness 中奇怪、反直觉、需要改进的逻辑；
  2. 执行指令：**“调查sota harness对齐，进行重构”**——在已完成 Step 01–14、对标缺陷修复与 P0+P1 现代化重构的当前 `HEAD` 基线上，针对残余的高价值 SOTA 差距完成深度根因分析、落盘方案、代码重构、正向契约测试、全仓检查器验证并提交推送。
- **验收指标**：
  1. **Wave 1 — 全步长与全 Provider 的 KV Cache（Key-Value Cache，键值缓存）`system[0]` 前缀绝对稳定 + 预准入预测性压缩门禁**：
     - 在 [session/system.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/system.ts) 新增会话级冻结日历快照 `SystemPrompt.sessionCalendar(sessionID, now?)`（与 `SystemPrompt.environment`、`MemoryInjection.sessionPromptSection`、`InstructionPrompt.sessionSystem` 共享 `SystemPrompt.clearSession(sessionID)` 与 `Session.publishCompactionCheckpoint` 刷新生命周期）；[session/loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/loop.ts) 将常驻日历改为稳定标签 `"environment:calendar"`，使常规多步 `coding` / `work` / `chat` 对话在 OpenAI、Anthropic、DeepSeek、Google Gemini、Bedrock 与全部 `@ai-sdk/openai-compatible` 端点上均产出**单块、跨步与跨午夜字节完全一致的 `system[0]`（`composed.length === 1`，零前置易变 `system[1]`）**；保留 `"runtime:calendar"` 于 `VOLATILE_SYSTEM_LABELS` 兼容显式易变调用。
     - 消除 [session/loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/loop.ts) 在 `isLastStep === true`（`step >= maxSteps`）时对 `skillsSection`、`routineSystem`、`memoryToolAvailable` 的原地删改，并在 [session/llm.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/llm.ts) / [session/prompt-assembler.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/prompt-assembler.ts) 支持 `declaredToolCount` 稳定判定 `applyToolCallInstructions`（同时保持 `optionsForToolRequest` 的 `parallelToolCalls: false` 严格受实际非空 `activeToolCount > 0` 控制，符合 OpenAI HTTP 协议约束），确保第 1 步至 `maxSteps` 汇总步的 `system[0]` 100% 字节恒等。
     - 在 [runtime/agent-loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/runtime/agent-loop.ts) 为 `PreparedTurnStep` 引入可选 `admitTurn?: () => Promise<void>` 并在 `buildPrompt` 之后、`admitTurn` 之前执行预准入预测性预算评估；当历史消息或上轮 `usagePressure` 已触发预测性压缩（或预算硬溢出）时，**不向 `MessageTable` 插入空白 `assistantMessage`、不触发 `Session.removeMessage` 回删、不向 UI（User Interface，用户界面）闪烁幽灵助手气泡、不在 `SessionEventLog` 留下悬空 `"assistant_turn"` 事件**；通过预准入后再执行 `admitTurn()`（`beginAssistantReplyWithCommit` + `SessionStatus.set("streaming")`），随后进入 `executeProviderStep`（保留 `LLM.prepare` 插件变换后的二次 `beforeRequest` 兜底预算校验）。
  2. **Wave 2 — SOTA 子代理完整生命周期控制（`spawn` / `fork` / `resume` / `wait` / `cancel` / `list`）**：
     - 在 [runtime/subagent-runtime.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/runtime/subagent-runtime.ts) 新增按 `Instance` 隔离、绑定父会话所有权的子代理运行句柄注册表（`registerManagedRun`、`getManagedRun`、`listManagedRuns`、`waitManagedRuns`、`cancelManagedRun`、`cancelManagedRunsForParent`），监听 `Session.Event.Deleted` 与 `Instance` 释放自动终止并清理归属后台子代理，杜绝跨项目/跨会话泄漏。
     - 升级 [tool/delegate-agent.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/delegate-agent.ts)（对标 Codex `spawn`/`send_input`/`wait`/`close_agent`、`dsh` 子代理控制树与 Claude Code `resume`/`run_in_background`/context fork），在 100% 兼容既有 `{ instruction, read_only?, model? }` 默认同步 `spawn` 契约的前提下，支持：
       - `action?: "spawn" | "resume" | "wait" | "cancel" | "list"`（默认 `"spawn"`）；
       - `fork_context?: boolean`（`"spawn"` 时调用 `SubagentRuntime.fork` 分支继承父会话上下文与热 KV Cache 前缀）；
       - `background?: boolean`（`"spawn"` / `"resume"` 时非阻塞启动子会话，立即返回 `{ kind: "running", session_id, status: "running" }`，支持并发异构子代理编排）；
       - `session_id` / `session_ids` + `wait_ms`（`"wait"` 支持有界等待一个或多个后台子代理完成并返回 `handoff` 或实时运行态；`"resume"` 调用 `SubagentRuntime.resume` 向既有子会话追加多轮追问；`"cancel"` 精确中断指定子会话；全部操作强制校验 `child.parentID === ctx.sessionID` 父子血缘所有权）。
     - 在 [permission/invocation.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/permission/invocation.ts) 将 `delegate_agent` 的只读观察动作（`action === "list" | "wait"`）纳入 `OBSERVATION_ONLY_BUILTIN_ACTIONS`，保持 `"spawn"` / `"resume"` / `"cancel"` 为 `external_effect`；同步更新 [agent/prompt/coding.txt](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/agent/prompt/coding.txt)。
  3. **Wave 3 — Codex 风格 `bash` 统一 `yield_time_ms` 自动后台移交 + 多块原子 `edit` + 扩展只读 PTC（Programmatic Tool Calling，程序化工具调用）**：
     - 在 [tool/bash.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/bash.ts) 新增可选参数 `yield_time_ms?: number`（对标 Codex `exec_command`）：设置后命令以 `stdin: "pipe"`、`terminateChildrenOnRootExit: false` 启动并等待至多 `yield_time_ms`；若在窗口内自然结束则立即清理进程树与沙箱代理、按需应用 `persist_env` 并单步返回完整输出与退出码（零残留后台条目）；若超出 `yield_time_ms` 仍在运行，**不杀死进程树**，而是无缝移交至 `BackgroundProcessRegistry`（保留可写 `stdin`、有界租约与已捕获输出），返回 `{ process_id, background: true, yielded: true, exit: null }` 供 `process` 工具继续读写或停止；同步更新 [tool/bash.txt](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/bash.txt)。
     - 在 [tool/edit.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/edit.ts) 新增可选 `edits?: Array<{ oldString: string; newString: string; replaceAll?: boolean }>` 多块原子编辑（保留单块 `{ filePath, oldString, newString, replaceAll }` 完全兼容）：在单次 `FileTime.withLock(filePath)` 内按序在内存完成全部替换校验（任一块失配则零磁盘写入原子失败），一次落盘、一次 `Format.file`、一次 LSP（Language Server Protocol，语言服务器协议）诊断、一条 `FileCheckpoints` 快照与一份完整有界统一 diff；同步更新 [tool/edit.txt](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/edit.txt)。
     - 在 [tool/run-script-protocol.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/run-script-protocol.ts) 与 [tool/run-script.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/run-script.ts) 将只读 `todo`（仅限 `action: "read"`）与只读 `memory`（仅限 `isWorkspaceReadOnlyBuiltin("memory", args) === true` 的观察动作）纳入 QuickJS WASM（WebAssembly，网页汇编）PTC 桥接白名单，在 `invokeBridgedTool` 严格拦截任何写入/删除动作。
  4. **Wave 4 — `capability_search` 可选解耦（支持极简固定工具面）与自包含 `SessionEventLog` Rollout 时间线投影**：
     - 解耦 [session/loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/loop.ts) 与 [tool/surface-resolver.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/surface-resolver.ts) 对 `capability_search` 必须常驻的硬异常门禁：默认角色仍常驻 `capability_search` 并保持完整单调 Reveal 预算契约；当调用方通过工具开关或权限规则显式关闭 `capability_search`（如 Pi / `dsh` Minimalist 风格的极简固定工具面或受限子代理）时，解析器平滑物化固定常驻基座工具集且 [capability/routine-tools.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/capability/routine-tools.ts) 仅在 `capability_search` 实际可见时输出发现指引。
     - 丰富 [session/index.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/index.ts) 写入 `SessionEventLog` 的自包含结构化事实（零 SQLite Schema 变更：`assistant_turn` 补充 `provider_id`、`model_id`、`tokens`、`cost`、`error_name`；`tool_result` 补充 `title`、`duration_ms`；`compaction_checkpoint` 补充 `anchor_id`、`tail_start_id`、`overflow`），并在 [session/event-log.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/event-log.ts) 与 [cli/cmd/session.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/cli/cmd/session.ts) 新增 `SessionEventLog.projectTimeline(events)` 与 `opencorvus session rollout <sessionID> --timeline`。
  5. **正向契约测试与全仓门禁**：新增聚焦正向契约测试套件 `packages/opencorvus/test/sota-harness-alignment.test.ts`，回归全部相关测试，并通过 `typecheck`、`check:module-topology -- --index`、`check:database-migrations`、`check:control-state-redundancy`、`check:control-lease-owners`、`check:architecture-index`、`check:expert-squad-topology`、`check:expert-squad-capabilities`、`api:routes-check`、`docs:check`、`check:dead-code`。
- **硬约束（`AGENTS.md`）**：
  - 零破坏性数据库 Schema 修改（0001–0021 已交付迁移只读不动）；
  - 单一事实来源，零兼容旁路、零合成伪消息、零负向断言测试、零 UI 自动化测试；
  - 不委托子 Agent；所有 LLM（Large Language Model，大语言模型）调用保持流式；
  - 严格保留工作区既有无关改动（`packages/overlay/**`、`script/video/**`、`specs/artifacts/**`、`specs/current/architecture/07-panel.md`、`specs/records/2026-12/2026-12-12-sol-loop-reliability.md`），仅暂存与提交本任务文件，并在合并远端后自动推送到 `upstream`。
- **已读资料与全仓搜索结论**：
  - SOTA 外部权威参考：OpenAI Codex CLI（`codex-rs` Unrolling the Agent Loop、`exec_command`/`write_stdin`、`apply_patch`、`spawn`/`send_input`/`wait`/`close_agent`）、DeepSeek Harness（`@deepseek-ai/dsh` Append-Only Event Log、Prefix Cache Discipline、Subagent Control、PTC）、Claude Code 与 `pi-coding-agent`（上下文隔离/Fork/Resume、极简固定工具集与稳定缓存前缀）；
  - 已读架构契约：`specs/current/architecture/{02-data,03-control,04-extensions,06-provider,security-permission,capability-search-runtime}.md`、`specs/records/2026-12/2026-12-12-harness-{p0-p1-modernization,parity-defects-remediation,step12-subagent-runtime-and-agent-profile}*.md`；
  - 已读核心源码与测试：`runtime/{agent-loop,tool-pipeline,subagent-runtime,extension-host}.ts`、`session/{loop,processor,llm,prompt-assembler,system,event-log,index,compaction,message}.ts`、`provider/{transform,tool-call-policy}.ts`、`tool/{delegate-agent,bash,process,edit,run-script,run-script-protocol,run-script-worker,surface-resolver,registry,todo,memory}.ts`、`capability/{routine-tools,recovery-guidance}.ts`、`permission/{authority,invocation}.ts`、`shell/{background-registry,timeout}.ts`、`cli/cmd/session.ts`、`test/{kv-cache-prefix-architecture,harness-p0-p1-modernization,session/session-inbox,session/session-event-log,runtime/agent-loop,runtime/subagent-runtime,tool/delegate-agent,prompt/system-and-routine-prompt-contract}.test.ts`；
  - 全仓搜索核验：
    - `SubagentRuntime.resume` 与 `SubagentRuntime.fork` 在 `packages/opencorvus/src/` 中当前为 0 生产调用点；
    - `does not expose the required capability_search` 与 `missing required capability_search` 在 `packages/opencorvus/test/` 中为 0 断言依赖；
    - `stopWhen` 在 `test/` 中有 5 处针对 `SessionProcessor.process` 的独立多步契约测试，故保留 `SessionProcessor` 的可选 `stopWhen` 契约不动；
    - `[requested, allowed_once, stale]` 快路径账本结构受 `security-permission.md:78`、`validateCurrentPermissionLedger` 与 `test/permission-fast-path.test.ts` 严格约束，本轮保持账本不变量完整，仅在 `permission/invocation.ts` 精细化 `delegate_agent` 只读动作分类；
    - `requiresSerializedOpenAIToolCalls` 受 `06-provider.md:288` 约束，在 `activeToolCount > 0` 时必须同步设置 `parallelToolCalls: false` 与提示说明，而在 `isLastStep`（`activeToolCount === 0`）时保持 `system[0]` 文本不抖动且不向空 `tools` 请求发送非法 `parallel_tool_calls`。

---

## 问题深度、根因与横向并发/调度审计

### 1. KV Cache 残余前缀抖动与预准入预测性压缩根因审计（Wave 1）

- **可观察现象**：
  1. 真实生产会话每一步经过 `SessionLoop` 组装出的 `system` 数组恒为 2 段（`[primaryHeader, "Today's date: ..."]`），从未达到单段 `system[0]`：在 OpenAI/Anthropic 上每步在消息末尾搬运一次日期块；在 DeepSeek、Gemini、Bedrock、OpenRouter 等不支持尾部 system 消息的 Provider 上，`system[1]` 卡在 `messages[0..N]` 之前，跨午夜即击穿整段历史缓存。
  2. 当多步循环到达 `step === maxSteps`（`isLastStep === true`）时，`system[0]` 突然被剥离 `skillsSection`、清空 `routineSystem`、改写 `projectMemoryText` 并移除 `applyToolCallInstructions` 说明，导致全轮最昂贵的最后一步发生 100% KV Cache 失配。
  3. 触发预测性压缩（Predictive Compaction）时，数据库先插入一条空白 `assistantMessage` 并广播 `Message.Event.Created` + 写入 `SessionEventLog("assistant_turn")`，数毫秒后又执行 `Session.removeMessage` 删除该消息，造成 UI 闪现幽灵回复且 `SessionEventLog` 永久残留指向已删除 `message_id` 的悬空事件。
- **数据与控制流根因**：
  - `session/loop.ts:969` 直接调用无会话冻结的 `SystemPrompt.calendar()` 并打上 `VOLATILE_SYSTEM_LABELS` 中的 `"runtime:calendar"`；
  - `session/loop.ts:934,959,965` 用 `!isLastStep` 条件裁剪了属于 `system[0]` 的静态段落，混淆了“协议层禁用 `tools` + 尾部追加 `MAX_STEPS` 提醒”与“篡改会话前缀”；
  - `session/loop.ts:881` 在 `beforeTurn` 阶段即调用 `Session.beginAssistantReplyWithCommit`，早于 `AgentLoop.executeStep` 的预算检查。
- **横向并发/调度审计（覆盖全部入口、轮次、终态、恢复与隔离）**：
  - **全部生产入口**：普通对话（`coding`/`work`/`chat`）、子代理（`SubagentRuntime`）、Task Orchestrator（`openTaskRootAssistant` / `taskRootActivation`）、Expert-Squad Worker、Compaction（`SessionCompaction.process`）。
  - **正常与终态路径**：
    - 预准入预算通过 → 调用 `prepared.admitTurn()` 原子提交 `beginAssistantReplyWithCommit`（清除 `pendingDelivery`、结算关联延迟、绑定 `messageOwner`、发布 `SessionStatus("streaming")`），随后进入 `processor.process`（与既有 `SessionProcessor` 模拟测试 100% 兼容）；
    - 预准入命中 `compact` → 未调用 `admitTurn()`，直接创建 `SessionControl("compaction_request")` 并返回 `"continue"`，下一轮循环立即进入 `executeCompactionControl`，`pendingDelivery` 保持原状直至压缩完成后的真实助手轮次准入消费；
    - 预准入命中 `fail-tool-schema` / `fail-prompt-budget` → `stopWithBudgetError` 走真实落盘错误助手消息（`beginAssistantReplyWithCommit` 若尚未执行则先准入再以 `finish: "error"` 落盘并发布 `Session.Event.Error`），保证调用方与 `finalizePrompt` 总能读到明确的持久化错误回复，绝不挂起；
    - 若 `openTaskRootAssistant` 已存在（Task-root 因果消息恢复/续跑），`admitTurn` 沿用既有因果消息更新契约且 `onPredictiveCompaction` 绝不删除因果消息。
  - **多项目与多会话隔离**：`sessionCalendarState` 使用 `createInstanceState` 按 `Instance` 隔离并以 `sessionID` 为键（容量上限 256，LRU 淘汰），`clearSession` 与 `publishCompactionCheckpoint` 同步清理。

### 2. 子代理生命周期与并发取消隔离横向审计（Wave 2）

- **可观察现象**：`delegate_agent` 仅支持一次性阻塞 `spawn`，无法后台并行派发后按需 `wait`、无法 `resume` 追问已有子代理、无法 `fork` 父上下文热启动，导致 `SubagentRuntime.resume` 与 `SubagentRuntime.fork` 在生产中完全闲置。
- **横向并发/调度审计**：
  - **所有权与隔离边界**：`SubagentRuntime` 的托管运行表通过 `createInstanceState` 严格绑定当前 `Instance`（多项目完全物理隔离）；每条记录显式绑定 `parentSessionID` 与 `childSessionID`。`delegate_agent` 的 `resume` / `wait` / `cancel` 均双重校验托管表记录与持久化 `Session.get(targetID).parentID === ctx.sessionID`，严禁跨父会话越权访问或取消 Task/Mission 会话。
  - **正常、并发与终态路径**：
    - `background: false`（默认）：与历史行为 100% 一致，父工具调用持锁等待 `SubagentRuntime.awaitResult(handle)` 并受父 `ctx.abort` 实时取消桥接保护；
    - `background: true`：子会话使用独立的托管 `AbortController`（不绑死单步工具调用结束信号，使子会话能跨父会话多个工具步持续运行），但通过 `Session.Event.Deleted`（父或子会话删除）及 `Instance` dispose 钩子自动触发 `handle.cancel()`，防止孤儿后台任务泄漏；
    - 同一 `childSessionID` 并发 `resume` 防护：若目标子会话当前仍有在途运行句柄（`status === "running"`），`action: "resume"` 立即返回明确错误提示先 `wait` 或 `cancel`，防止同一子会话并发重叠入队；
    - `action: "wait"` 支持单 `session_id` 或批量 `session_ids` 及有界 `wait_ms`（默认 `30_000` ms，上限 `120_000` ms），同时监听父 `ctx.abort` 及时中断等待且在等待期间调用 `observeToolExecutionDeadline` 续期工具活动看门狗，避免长等待误触发 `session_tool_idle_ms` 超时。

### 3. `bash` `yield_time_ms` 进程移交、原子多块 `edit` 与只读 PTC 审计（Wave 3）

- **可观察现象**：`bash` 前景超时直接杀进程树，而 `background: true` 仅等 1.5 秒即返回，模型无法表达“先等 10 秒看能不能跑完，跑不完再留着转后台交互”；`edit` 单次只能改一处；`run_script` 无法读取当前会话 `todo` 或项目 `memory`。
- **根因与并发安全设计**：
  - `yield_time_ms` 路径在启动时即开启 `stdin: "pipe"` 与 `terminateChildrenOnRootExit: false`，并在等待窗口内挂载 `observeToolExecutionDeadline`：
    - 若在 `yield_time_ms` 内退出：与前景命令一样执行 `ProcessSupervisor.disposeAndWaitForExit` + `closeSandboxNetwork()` + 可选 `persist_env` 提取，不向 `BackgroundProcessRegistry` 留存未决句柄；
    - 若外部 `ctx.abort` 触发：立即终止进程树并清理沙箱网络；
    - 若达到 `yield_time_ms` 进程仍存活：无缝注册进 `BackgroundProcessRegistry`（挂载已缓冲输出、可写 `stdin`、进程退出回调与 `leaseTimeout` 定时器）并调用 `supervisor.unref()`，沙箱代理随进程真实退出或 `stop` 时在 `requestBackgroundDispose` 的 `finally` 中关闭，零句柄与端口泄漏。
  - `EditTool` 多块 `edits` 在同一 `FileTime.withLock(filePath)` 中先校验 `FileTime.assert` 并在内存副本上顺序应用全部替换块；任一块抛出未找到或多处匹配错误时直接中止，磁盘原文件字节 100% 不变。
  - `RunScriptTool` 新增 `todo` 与 `memory` 桥接时，在宿主侧 `invokeBridgedTool` 强制检查 `isWorkspaceReadOnlyBuiltin(toolName, effectiveArgs)`（且对 `todo` 强制 `effectiveArgs.action === "read"`），从根源阻断脚本发起写操作。

### 4. `capability_search` 可选解耦与 `SessionEventLog` 自包含时间线审计（Wave 4）

- **根因**：`session/loop.ts:875` 与 `tool/surface-resolver.ts:1368` 将 `capability_search` 硬编码为不可关闭的启动前提；`SessionEventLog` 载荷缺少模型、Token、耗时与压缩锚点字段。
- **影响面**：当 `capability_search` 处于可见集（所有内置主角色默认配置）时，工具顺序、预算校验与 Reveal 行为 100% 不变；仅当显式禁用时平滑跳过 `capability_search` 绑定与动态 Reveal 折叠。`SessionEventLog` 新增载荷字段全部为可选键值扩展，完全兼容既有 `SessionEventRecordSchema`、`exportJsonl`/`importJsonl` 及 0021 迁移表结构。

---

## 分波次文件改动清单

1. **Wave 1（KV Cache 全步长静态前缀与预准入压缩门禁）**：
   - `packages/opencorvus/src/session/system.ts`：新增 `SystemPrompt.sessionCalendar(sessionID, now?)` 并在 `clearSession` 中同步清理；
   - `packages/opencorvus/src/session/index.ts`：在 `publishCompactionCheckpoint` 联动 `SystemPrompt.clearSession(input.info.sessionID)`；
   - `packages/opencorvus/src/session/prompt-assembler.ts` & `packages/opencorvus/src/session/llm.ts`：`StreamInput` 支持可选 `declaredToolCount?: number` 供 `applyToolCallInstructions` 保持 `isLastStep` 的 `system[0]` 稳定，而 `optionsForToolRequest` 继续使用实际 `activeToolCount`；
   - `packages/opencorvus/src/runtime/agent-loop.ts` & `packages/opencorvus/src/session/loop.ts`：保持 `isLastStep` 下 `skillsSection`/`routineSystem`/`projectMemoryContext` 的 `system[0]` 不变，切换至 `SystemPrompt.sessionCalendar`（标签 `"environment:calendar"`），并引入 `PreparedTurnStep.admitTurn` 实现预准入预测性压缩门禁。
2. **Wave 2（子代理完整生命周期控制）**：
   - `packages/opencorvus/src/runtime/subagent-runtime.ts`：新增 `Instance` 级托管运行注册表（`spawn`/`fork`/`resume` 托管状态跟踪、`listManagedRuns`、`waitManagedRuns`、`cancelManagedRun`、`cancelManagedRunsForParent` 及 `Session.Event.Deleted` 自动清理）；
   - `packages/opencorvus/src/tool/delegate-agent.ts`：扩展支持 `action`（`spawn | resume | wait | cancel | list`）、`fork_context`、`background`、`session_id`/`session_ids`、`wait_ms`；
   - `packages/opencorvus/src/permission/invocation.ts`：将 `delegate_agent` 的 `list` / `wait` 纳入 `OBSERVATION_ONLY_BUILTIN_ACTIONS`；
   - `packages/opencorvus/src/agent/prompt/coding.txt`：同步子代理多轮续聊、上下文 Fork 与异步并行等待指引。
3. **Wave 3（`bash` `yield_time_ms`、多块原子 `edit` 与扩展只读 PTC）**：
   - `packages/opencorvus/src/tool/bash.ts` & `packages/opencorvus/src/tool/bash.txt`：实现并文档化 `yield_time_ms` 自动前后台无缝移交；
   - `packages/opencorvus/src/tool/edit.ts` & `packages/opencorvus/src/tool/edit.txt`：实现并文档化 `edits[]` 单文件多块原子替换；
   - `packages/opencorvus/src/tool/run-script-protocol.ts` & `packages/opencorvus/src/tool/run-script.ts`：扩展只读 `todo(read)` 与 `memory(read-only)` PTC 桥接。
4. **Wave 4（`capability_search` 可选解耦与 `SessionEventLog` 时间线投影）**：
   - `packages/opencorvus/src/session/loop.ts`、`packages/opencorvus/src/tool/surface-resolver.ts`、`packages/opencorvus/src/capability/routine-tools.ts`：支持无 `capability_search` 的固定工具面平滑运行；
   - `packages/opencorvus/src/session/index.ts`、`packages/opencorvus/src/session/event-log.ts`、`packages/opencorvus/src/cli/cmd/session.ts`：丰富事件载荷并新增 `SessionEventLog.projectTimeline` 与 `--timeline` CLI 导出；
   - 同步更新架构文档 `specs/current/architecture/04-extensions.md`、`specs/current/architecture/capability-search-runtime.md`、`specs/current/architecture/security-permission.md`。

---

## 验证计划

1. 新增聚焦正向契约测试 `packages/opencorvus/test/sota-harness-alignment.test.ts`，覆盖：
   - `SystemPrompt.sessionCalendar` 跨午夜冻结与 `clearSession` 刷新、`SessionLoop` 常规步单块 `system[0]`（零 `system[1]`）以及 `isLastStep`（`maxSteps`）下 `system[0]` 字节完全恒等（含 OpenAI `declaredToolCount` 序列化指令稳定与空 `tools` 请求兼容）；
   - `AgentLoop` + `SessionLoop` 预准入预测性压缩零幽灵 `assistantMessage` 写入/删除与零悬空 `SessionEventLog` `"assistant_turn"` 事件；
   - `delegate_agent` 全生命周期：同步 `spawn`、`fork_context: true` 上下文继承、`background: true` 并发启动、`action: "list"`、`action: "wait"` 有界等待收敛、`action: "resume"` 多轮续聊、`action: "cancel"` 精确中断及跨父会话血缘隔离校验；
   - `BashTool` `yield_time_ms`：快命令窗口内单步完成零残留、慢/交互命令超时不杀进程自动移交 `BackgroundProcessRegistry` 并通过 `ProcessTool(action: "input" | "output" | "stop")` 完成交互闭环；
   - `EditTool` `edits[]` 多块原子替换与中途失配零落盘回滚；
   - `RunScriptTool` 桥接只读 `todo(read)` / `memory(project_read|search)` 成功及写动作拦截；
   - 显式关闭 `capability_search` 的极简固定工具面正常解析执行；
   - `SessionEventLog` 丰富载荷记录与 `projectTimeline` 时间线统计投影。
2. 回归触及测试集：
   - `bun test --cwd packages/opencorvus --timeout 60000 test/sota-harness-alignment.test.ts test/kv-cache-prefix-architecture.test.ts test/harness-p0-p1-modernization.test.ts test/harness-parity-defects-remediation.test.ts test/runtime/agent-loop.test.ts test/runtime/subagent-runtime.test.ts test/tool/delegate-agent.test.ts test/session/session-event-log.test.ts test/session/session-inbox.test.ts test/prompt/system-and-routine-prompt-contract.test.ts`
3. 运行全仓门禁检查器：
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run check:module-topology -- --index`
   - `bun run check:database-migrations`
   - `bun run check:control-state-redundancy`
   - `bun run check:control-lease-owners`
   - `bun run check:architecture-index`
   - `bun run check:expert-squad-topology`
   - `bun run check:expert-squad-capabilities`
   - `bun run api:routes-check`
   - `bun run docs:check`
   - `bun run check:dead-code`
