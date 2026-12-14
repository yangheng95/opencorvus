# Harness P0/P1/P2 深度收敛与直觉化治理方案（单轮微压缩修复、同前缀压缩与重启连续性、会话级单调能力暴露、队列/工具清单/编辑格式化对齐、`AgentLoop` 扁平化、`task_plan`/记忆瘦身、`HarnessPort` 路由统一与 Windows 原生内核受限令牌沙箱）

## 1. Recall（任务回溯、硬约束与全仓检索证据）

### 1.1 用户原始要求

1. 首轮审计请求：「相比于流行的 deepseek harness，codex 等等，当前 harness 的那些逻辑是奇怪的，不符合直觉的，需要改进的？」
2. 执行授权：「都做了吧」（明确授权按首轮审计的 P0 + P1 + P2 路线图全部落地实施、验证并提交推送）。

### 1.2 核心交付目标与验收指标

| 编号 | 领域 | 验收指标（全部使用真实运行路径与正向契约验证） |
| --- | --- | --- |
| **P0-1** | 观察微压缩单轮/双轮失效根因修复 | 1–2 轮用户消息的自主长链编码会话（含单条长生命周期 assistant 消息内多步工具调用）跨过 68% 水位线时触发批量微压缩，保留最近步/尾部预算观察且不破坏已锁存幂等重放。 |
| **P0-2** | 微压缩 ↔ 同前缀压缩 KV 缓存对齐 + 跨重启前缀恢复 | `SessionCompaction.process` 对输入历史投影已锁存微压缩回执，确保 `sourceTokens`、`projectedHead`、`prunedToolText` 与 `samePrefix` 候选预算与实时对话 KV Cache（Key-Value Cache，键值缓存）逐字节一致；`SystemPrompt.activePrefix` 在前缀哈希变化时去重落盘至 `SessionEventLog`，冷重启后可恢复热前缀快照。 |
| **P0-3** | `capability_search` 会话级单调暴露 | 在当前压缩纪元内，前序轮次激活的 Registry/MCP（Model Context Protocol，模型上下文协议）/扩展工具按原激活顺序自动延续到后续轮次工具面末尾（尊重实时授权、权限与开关，压缩后自然重置），彻底替代仅限 `browser`/`computer` 的窄特例，并保持同轮重复搜索幂等与跨进程 CAS（Compare-And-Swap，比较并交换）完整。 |
| **P1-1** | 异步输入队列收敛至 `SessionInbox` | 会话繁忙期间通过 `SessionHarnessDriver.submit({ type: "user_turn", wait: false })` 提交的常规用户输入直接入队 `SessionInbox`（`next_turn`），不再旁路启动并发竞争 `SessionPrompt.loop`；`snapshot()` 统一汇报队列与直写待交付计数；明确 `Message.User.pendingDelivery` 仅保留为因果直写消息（任务/定时唤醒、同步 `POST /prompt`）的底层写入屏障。 |
| **P1-2** | 声明式单一事实源 `ToolManifest` | 新增零环依赖纯数据模块 `src/tool/tool-manifest.ts`，为每个 `GLOBAL_TOOL_IDS` 声明只读观察、作用类、工作区串行化、微压缩保护与 PTC（Programmatic Tool Calling，程序化工具调用）准入；`permission/invocation.ts`、`session/observation-micro-compaction.ts` 与 `tool/run-script-protocol.ts` 全部派生自该清单并删除平行手工集合。 |
| **P1-3** | `edit`/`apply_patch` 契约对齐与写后格式化可配置 | `apply_patch` 对 `update`/`delete` 无条件强制 `FileTime.assert`（与 `edit`/`write` 100% 一致）；`Config.Info` 新增 `auto_format_on_write?: boolean`，写工具调用 `Format.file(..., { trigger: "tool_write" })`：未显式配置 `formatter` 时默认关闭隐式后台格式化，显式配置 `formatter` 或 `auto_format_on_write: true` 时自动执行，`auto_format_on_write: false` 时明确抑制写后格式化。 |
| **P2-1** | `AgentLoop` 回调反转扁平化与 `SessionLoop` 状态收口 | 将 `PreparedTurnStep` 的 4 个离散终态回调合并为单入口 `onTermination(TurnStepTermination)`；将 `TurnCycleHooks` 的 3 段后置乒乓钩子（`afterStep`/`shouldContinueAfterStep`/`onTurnComplete`）合并为线性 `afterStep -> AfterTurnStepDecision`；`SessionLoop` 收口零散可变闭包状态为结构化 `StepExecutionState`。 |
| **P2-2** | 压缩热路径移除死路径 `task_plan` 与记忆提示策略瘦身 | `SessionCompaction.runtimeContext` 移除 `TaskPlan` 查询与注入（数据库表与历史读路由按无破坏迁移契约保留）；`MemoryInjection` 合并重叠的 `PROJECT_MEMORY_AUTHORITY` 与 `MEMORY_RECALL_INSTRUCTION` 为单一精炼 `## Memory Policy` 块。 |
| **P2-3** | 服务端路由统一收敛至 `ExtensionHost` `HarnessPort` + 实时 SSE 端点 + Windows 原生内核受限令牌沙箱 | `server/routes/session.ts` 与 `server/routes/permission.ts` 全部改为经由 `Plugin.openHarnessPort(...)` 调度，新增 `GET /session/:sessionID/harness/stream` SSE（Server-Sent Events，服务端推送事件）端点并同步重建 SDK（Software Development Kit，软件开发工具包）/OpenAPI；在既有 Rust `opencorvus-process-supervisor` 内实现真实 Win32 `CreateRestrictedToken(DISABLE_MAX_PRIVILEGE)` + 低完整性级别 `S-1-16-4096`（`read-only` 模式真实内核 `NO_WRITE_UP` 写拦截）+ `JOBOBJECT_BASIC_UI_RESTRICTIONS` + `CreateProcessAsUserW`，并通过真机 Windows 实测验证。 |

### 1.3 硬约束（来自 `AGENTS.md`）

- 单一事实源：禁止 fallback（后备路径）、旧协议兼容层、双读写、影子状态与过渡实现；替换时同步删除旧路径。
- 全部 LLM（Large Language Model，大语言模型）交互必须保持流式；不得引入 host 端工作流状态机替代模型决策。
- 数据库 schema 演进不得改写既有迁移，不得要求清空数据库。
- 测试必须使用聚焦正向契约测试，禁止新增/保留负向测试，禁止新增/运行任何 UI（User Interface，用户界面）自动化测试。
- 必须严格通过 `check:module-topology`（全仓零运行时循环依赖 + `runtime/*` 禁止导入业务域模块）、`typecheck`、`api:routes-check`、`docs:check`、`check:architecture-index`、`check:package-topology`、`check:dead-code`、`check:control-state-redundancy`、`check:control-lease-owners`。
- 工作区存在与本任务无关的脏改动（`packages/opencorvus/src/storage/db.ts`、`test/storage/database-checkpoint.test.ts`、`specs/current/architecture/02-data.md`、`specs/records/2026-12/2026-12-12-sol-loop-reliability.md`、`script/video/**` 删除等），全过程严禁触碰或暂存无关文件；完成验证后仅提交本任务改动，执行 `git fetch` + merge upstream + 二次验证 + 自动 `git push`。

### 1.4 已读资料与全仓搜索证据

- 架构事实源：`specs/current/architecture/03-control.md`、`04-extensions.md`、`05-config.md`、`capability-search-runtime.md`、`security-permission.md`、`project-memory.md`。
- 工具链检查器：`packages/opencorvus/script/check/module-topology.ts`、`database-migrations.ts`、`routes.ts`、`packages/sdk/js/script/build.ts`、`package.json`。
- 核心代码：`session/observation-micro-compaction.ts`、`session/compaction.ts`、`session/compaction-coverage.ts`、`session/system.ts`、`session/loop.ts`、`session/harness-driver.ts`、`session/inbox-runner.ts`、`session/prompt/parts.ts`、`session/prompt/run.ts`、`capability/reveal-owner.ts`、`capability/reveal-receipt.ts`、`tool/surface-resolver.ts`、`tool/tool-id-catalog.ts`、`tool/execution-mode.ts`、`tool/run-script-protocol.ts`、`tool/run-script-worker.ts`、`tool/edit.ts`、`tool/apply_patch.ts`、`tool/write.ts`、`tool/bash.ts`、`permission/invocation.ts`、`format/index.ts`、`config/config.ts`、`runtime/agent-loop.ts`、`memory/injection.ts`、`memory/task-plan.ts`、`server/routes/session.ts`、`server/routes/permission.ts`、`plugin/index.ts`、`sandbox/index.ts`、`shell/process-supervisor.ts`、`native/process-supervisor/src/main.rs`、`native/process-supervisor/Cargo.toml`。

---

## 2. 问题深度分析与影响面评估

### 2.1 P0-1：微压缩在 1–2 轮自主编码中永久失效

- **可观察现象**：自主编码会话通常只有 1 条初始用户需求消息，随后模型连续执行 10–40 步工具调用；即便上下文突破 68% 水位线，微压缩始终返回 `newlyMaskedCount: 0`。
- **直接触发点**：`session/observation-micro-compaction.ts:37` 硬编码 `MIN_PROTECTED_TAIL_USER_TURNS = 2`，`computeProtectedTailStartIndex` 反向累加用户轮次直到达到 2 轮，在 ≤ 2 轮用户消息场景必然返回 `protectedTailStart = 0`，随后第 281 行直接短路跳过。
- **数据/控制流根因**：(1) 以「用户消息数」而非「执行步/观察单元 + 尾部 token 预算」界定冷热尾窗；(2) 任务根等长生命周期 assistant 消息会在单条消息内累积多步 `ToolPart`，仅按消息索引切分永远无法裁剪同条消息的前序冷工具输出。
- **改造方案**：
  - 删除 `MIN_PROTECTED_TAIL_USER_TURNS`，改为 `MIN_PROTECTED_TAIL_STEPS = 1`。
  - 按时间顺序将消息拆分为「尾部保护单元」：每条 `user` 消息为一个单元；每条 `assistant` 消息按 `step-start` 分段（若无 `step-start` 分隔且含多个已完成工具部件，则各已完成工具部件形成独立观察单元）。
  - 自末尾反向保护至少 `MIN_PROTECTED_TAIL_STEPS = 1` 个最新单元及所有累计不超过 `preserveTailTokenBudget` 的相邻尾部单元，生成精确 `protectedPartIDs` 集合；仅对严格早于保护边界且未受保护的已完成工具部件生成 `ToolContextPruning.Receipt`（按 `part.id` 精确落盘，天然支持同一长生命周期 assistant 消息内前冷后热精准裁剪）。
- **影响面与排除项**：不改动 `ToolContextPruning.Receipt` 结构与 `SessionEventLog` 事件格式；覆盖现有 `sota-wave2`、`harness-round2`、`harness-convergence-intuitiveness-overhaul`、`harness-logic-coherence-and-subtraction` 全部测试契约。

### 2.2 P0-2：微压缩与同前缀压缩 KV 缓存失配及跨重启前缀丢失

- **可观察现象**：微压缩在实时对话已将冷观察替换为省略占位符后，触发同前缀压缩时 Provider（模型服务商）收到的却是未裁剪原始工具输出，导致 KV 缓存失效且候选预算虚高退化为冷 XML 压缩；后端重启后 `SystemPrompt.activePrefix` 丢失，同前缀压缩失效。
- **直接触发点**：
  1. `session/loop.ts:2124` 传入 `await Message.filterCompacted(MessageStore.stream(sessionID))`，未投影已锁存微压缩回执（`Session.messages` 会投影，`MessageStore.stream` 不投影），而 `SessionCompaction.process` 内部第 1456 行又通过 `Session.messages` 读取 `sourceHistory`，形成同一函数内双视图分裂。
  2. `session/system.ts:65` 仅将 `ActivePrefixSnapshot` 保存在内存 LRU `Map` 中，进程重启即清空。
- **数据/控制流根因**：`CompactionCoverage.digest`（`compaction-coverage.ts:40`）已显式剔除 `contextPruning` 字段，证明覆盖完整性与模型视图裁剪正交；`SessionCompaction.process` 漏掉了统一入口投影。
- **改造方案**：
  1. 在 `SessionCompaction.process` 入口处（及 `session/loop.ts` 传参处）对输入消息统一执行 `SessionObservationMicroCompactor.projectLatchedReceipts(input.sessionID, ...)`，消除同函数内历史视图分裂，确保 `sourceTokens`、`projectedHead`、`prunedToolText` 与 `samePrefix` 候选消息与实时 KV 前缀逐字节一致。
  2. 在 `SystemPrompt.recordActivePrefix` 内部计算 `(providerID, modelID, system0, canonicalToolSchemas)` 的 SHA-256 摘要，仅当摘要相对上次持久化发生变化时向 `SessionEventLog` 追加一条 `session_control`（`control_kind: "active_prefix_snapshot"`）记录（仅存纯 JSON `description`/`inputSchema`/`strict`，零 `.execute` 闭包）；`SystemPrompt.activePrefix(sessionID)` 内存未命中时从 `SessionEventLog` 惰性恢复并重建 wire-only `AITool`（使用 `ai` 的 `jsonSchema`），零热路径重复写放大。

### 2.3 P0-3：`capability_search` 升级为会话级单调暴露

- **可观察现象**：第 1 轮通过 `capability_search` 暴露的 MCP 工具或扩展工具，在第 2 轮用户发送追问后因 `occurrenceID` 变更而全部从工具列表中消失，导致 Byte-0 工具前缀抖动（100% KV 缓存失效）、模型被迫重复搜索及再次缓存失效。
- **直接触发点**：`capability/reveal-owner.ts:269` 仅查 `parentID = input.occurrenceID` 的当前轮次工具部件；`tool/surface-resolver.ts:583` 仅对持有活跃会话的 `browser`/`computer` 动态提供者做窄延续（`conversationContinuationNames` / `priorRegistryToolNames`）。
- **改造方案**：
  1. 在 `capability/reveal-receipt.ts` 用通用的 `priorSessionRevealedCapabilities({ messages, sessionID, agentID, occurrenceID })` 替代窄特例 `priorRegistryToolNames`：按时间顺序扫描 `input.messages`（已经过 `Message.filterCompacted`，天然以压缩检查点为清晰纪元边界）中早于 `occurrenceID` 且同属 `(sessionID, agentID)` 的所有有效 `CapabilityRevealReceiptV3`，按原激活顺序提取去重后的已激活能力列表（覆盖 Registry 工具、MCP 工具、Runtime/Projected 扩展工具与 Skill）。
  2. 在 `tool/surface-resolver.ts` 删除 `conversationContinuationNames` 窄路径，改为统一物化 `priorSessionRevealedCapabilities`：逐项通过当前实时 Harness 授权、权限规则与每消息开关校验后，按原单调激活顺序追加到常驻基座工具之后并纳入 `searchBaseDefinition`（已撤权/被禁用/已卸载的扩展平滑跳过）。
  3. 泛化 `reveal-receipt.ts` 中的 `matchesPermanentBaseDefinition`：当某能力已在当前轮次 `searchBaseDefinition` 中（含前序轮次延续的 MCP/扩展工具）且完整归一化定义摘要一致时，同轮再次检索该工具视为幂等复用，不误报 `CapabilityRevealBaseDefinitionConflictError`。
  4. 同步更新 `specs/current/architecture/capability-search-runtime.md`。

### 2.4 P1-1：收敛异步用户输入队列至 `SessionInbox`

- **深度分析与明确边界**：
  - 全仓扫描证明 `Message.User.pendingDelivery` 是公开 SDK/OpenAPI/Overlay 协议字段，且被 `scheduler/session-delay-admission.ts`（单次延时定时唤醒事务裁决）、`conversation/view.ts` 与多份持久化幂等测试作为直接写入 `MessageTable` 消息的原子交付屏障消费，不能破坏性删除该字段。
  - 真正的双轨根因在于：`SessionHarnessDriver.submit({ type: "user_turn", wait: false })` 在会话已经繁忙运行期间仍绕开 `SessionInbox` 直接落库 `MessageTable` 并派生第二个竞争 `SessionPrompt.loop` 任务，导致不可编辑/撤回/插队、Stop 时不随收件箱停泊、状态观测分裂。
- **改造方案**：
  1. 在 `SessionHarnessDriver.submit({ type: "user_turn", wait: false })` 中：当会话当前处于活跃执行状态（`SessionStatus.isBusy(sessionID)` 或 `SessionInbox.isSessionActive(sessionID)`）且请求为标准交互输入（无 `noReply: true`、无调用方预生成 `messageID`、无 `format`/`tools`/`includeMcpTools`/`byteMaterializationProjectID` 直写覆盖）时，统一路由至 `SessionInboxRunner.enqueueAndWake({ lane: "next_turn", ... })`，返回携带 `queuedInInbox: true`、`inboxItemID`、`position` 与 `revision` 的清晰回执，杜绝并发竞争循环。
  2. 在 `SessionHarnessDriver.snapshot()` 统一汇总 `pendingInboxCount`（`nextTurn.length + nextStep.length`）与 `pendingDirectMessageCount`，消除状态盲区。

### 2.5 P1-2：建立声明式单一事实源 `ToolManifest`

- **改造方案**：
  - 新增纯数据叶模块 `packages/opencorvus/src/tool/tool-manifest.ts`（仅依赖纯常量 ID 模块，完全无循环依赖，零 DB/Config/Session/Permission 导入），定义 `BUILTIN_TOOL_MANIFEST satisfies Record<GlobalToolID, BuiltinToolManifestEntry>`。
  - 每个内置工具在一处集中声明：`observationOnly`、`observationOnlyActions`、`effectClass`、`workspaceReadOnly`、`workspaceSerialized`、`microCompactionProtected`、`ptcAccess`（`"none" | "readonly" | "mutation_only" | "dual"`）。
  - 删除并派生以下 3 处平行表：
    1. `permission/invocation.ts` 的 `OBSERVATION_ONLY_BUILTINS`、`OBSERVATION_ONLY_BUILTIN_ACTIONS`、`WORKSPACE_READ_ONLY_EXTRA_BUILTINS`、`BUILTIN_EFFECTS` 全部直接由 `BUILTIN_TOOL_MANIFEST` 派生，并保留启动期完整性断言。
    2. `session/observation-micro-compaction.ts` 的内置保护集合直接派生自 `MICRO_COMPACTION_PROTECTED_BUILTIN_IDS`（保留少量非全局历史工具名如 `save_memory` 作为私有补充）。
    3. `tool/run-script-protocol.ts` 的 `PTC_TOOL_NAMES` 与 `PTC_MUTATION_ONLY_TOOL_NAMES` 直接派生自 `BUILTIN_TOOL_MANIFEST`。

### 2.6 P1-3：`edit`/`apply_patch` 契约对齐与写后自动格式化显式可控

- **改造方案**：
  1. `tool/apply_patch.ts`：对 `update` 与 `delete` 分支移除 `if (FileTime.get(...) !== undefined)` 条件门控，改为无条件调用 `FileTime.assert(ctx.sessionID, filePath, oldBytes)`，与 `edit.ts`、`write.ts` 的 `read-before-edit` 契约完全统一（新增文件 `add` 保持不存在校验）。
  2. `config/config.ts`：新增顶层字段 `auto_format_on_write: z.boolean().optional()`，清晰声明写工具后自动格式化行为。
  3. `format/index.ts`：扩展 `Format.file(file, authority, options?: { trigger?: "explicit" | "tool_write" })`：
     - `trigger === "tool_write"`（供 `edit.ts`、`write.ts`、`apply_patch.ts` 使用）时：
       - `cfg.auto_format_on_write === false` 或 `cfg.formatter === false` -> 直接返回 `false`；
       - `cfg.auto_format_on_write === true` -> 执行所有匹配格式化器（含内置探测与自定义配置）；
       - `cfg.auto_format_on_write === undefined` -> 仅当用户在配置中显式声明了至少一个非禁用 `cfg.formatter` 条目时执行，未配置 `formatter` 的项目默认不隐式拉起外部格式化进程！
     - `trigger === "explicit"`（默认，供显式保存/直接调用使用）保持既有能力。
  4. 同步更新 `specs/current/architecture/05-config.md`。

### 2.7 P2-1：`AgentLoop` 回调反转扁平化与 `SessionLoop` 闭包收口

- **改造方案**：
  1. `runtime/agent-loop.ts`：
     - 将 `PreparedTurnStep` 的 4 个离散终态回调（`stopWithBudgetError`、`onPredictiveCompaction`、`onReactiveCompaction`、`onReactiveBudgetOverflow`）合并为单一 `onTermination(event: TurnStepTermination): Promise<void>`。
     - 将 `TurnCycleHooks` 的 3 段后置钩子（`afterStep`、`shouldContinueAfterStep`、`onTurnComplete`）合并为单一线性 `afterStep(...) => Promise<AfterTurnStepDecision<TResult>>`（`{ kind: "continue", resetStep? } | { kind: "stop", result? }`），删除冗余 `TurnLifecycleAdapter` 别名。
     - 严格遵守 `check:module-topology` 边界（`runtime/agent-loop.ts` 零业务域导入）。
  2. `session/loop.ts`：
     - 将跨闭包分散修改的步级状态收口为类型化 `StepExecutionState` 容器，并线性化 `onTermination` 与 `afterStep` 处理逻辑。
  3. 同步按新契约更新全部直接调用 `AgentLoop` 的测试文件。

### 2.8 P2-2：压缩热路径移除 `task_plan` 与记忆提示策略瘦身

- **改造方案**：
  1. `session/compaction.ts`：彻底移除 `TaskPlan` 导入与 `runtimeContext` 中的 `TaskPlan.toMarkdown(input.sessionID)` 热路径查询与 `<task-plan>` 拼接。
  2. `TaskPlanTable`（`task-plan.sql.ts`）与 `GET /experimental/task-plan` 仅按数据库无破坏兼容与既有 SDK 契约保留，不改写既有迁移，不在运行热路径产生任何查询。
  3. `memory/injection.ts`：将重叠的 `PROJECT_MEMORY_AUTHORITY` 与 `MEMORY_RECALL_INSTRUCTION` 合并为单一精炼 `## Memory Policy` 段落，保留全部权威边界（以已交付对话与最新用户更正为准、只读 Session/Project `MEMORY.MD` 不可自行整理、用 `memory` 工具检索/读取完整原文、严禁保存凭据、验证易漂移事实），减少常驻静态前缀冗余 token。

### 2.9 P2-3：服务端路由统一收敛至 `HarnessPort` + 实时 SSE 端点 + Windows 原生受限令牌内核沙箱

- **改造方案 A（服务端路由统一与实时 SSE 端点）**：
  1. `server/routes/session.ts`（6 处）与 `server/routes/permission.ts`（1 处）彻底移除 `SessionHarnessDriver` 直接导入，统一改为 `const port = await Plugin.openHarnessPort(sessionID)`，与 CLI（Command-Line Interface，命令行界面）和插件共用同一 `ExtensionHost` 服务注册与 `RuntimeProfile` 能力闸口。
  2. 在 `server/routes/session.ts` 新增 `GET /:sessionID/harness/stream`（`operationId: "session.harnessStream"`）SSE 端点，支持 `afterSeq`、`follow`、`stopWhenIdle` 查询参数，直接流式透传 `port.stream(...)` 产生的 `HarnessLiveEvent`（`durable`、`text_delta`、`reasoning_delta`、`tool_progress`、`status`），并通过 `bun run --cwd packages/sdk/js build` + `bun run docs:api` 同步更新 `packages/sdk/openapi.json`、生成客户端与 API 文档。
- **改造方案 B（Windows 原生受限令牌与低完整性内核沙箱）**：
  1. 复用仓库既有且已随包分发的 Rust Win32 进程监管器 `packages/opencorvus/native/process-supervisor/src/main.rs`（其 `Cargo.toml` 已锁定 `windows-sys 0.59` 的 `Win32_Security`、`Win32_System_JobObjects`、`Win32_System_Threading` 特性，零新依赖、零破坏 `--locked`）：
     - 为 `ShellRequest` 与 `Command` 增加可选 `sandbox_profile?: "restricted_token" | "low_integrity_read_only"`（默认省略保持完全兼容），并在 `ReadyMarker` 中显式回执 `sandbox_profile`，由 `shell/process-supervisor.ts` 的 `parseDurableWindowsRequest` 与 `ready.json` 校验双向强核对。
     - 当 `sandbox_profile` 存在时：
       - 对目标 Job Object 应用 `JobObjectBasicUIRestrictions`（`DESKTOP | DISPLAYSETTINGS | EXITWINDOWS | GLOBALATOMS | HANDLES | READCLIPBOARD | SYSTEMPARAMETERS | WRITECLIPBOARD`），封锁剪贴板窃取、桌面参数篡改与跨窗口句柄注入。
       - 通过 `OpenProcessToken` + `CreateRestrictedToken(..., DISABLE_MAX_PRIVILEGE, ...)` 剥离所有高危特权（如 `SeDebugPrivilege`、`SeBackupPrivilege`、`SeRestorePrivilege`、`SeTakeOwnershipPrivilege` 等）生成受限主令牌。
       - 当 `sandbox_profile == "low_integrity_read_only"` 时，额外通过 `AllocateAndInitializeSid(SECURITY_MANDATORY_LABEL_AUTHORITY, SECURITY_MANDATORY_LOW_RID)` + `SetTokenInformation(..., TokenIntegrityLevel, ...)` 将子进程主令牌降为 **Low Integrity Level（`S-1-16-4096`，内核强制 `NO_WRITE_UP`）**，在不修改任何用户 NTFS ACL（Access Control List，访问控制列表）且无需管理员权限的前提下，由 Windows 内核强制拒绝一切对 Medium/High 完整性文件、目录、注册表键的写入操作！
       - 使用 `CreateProcessAsUserW`（配 `PROC_THREAD_ATTRIBUTE_JOB_LIST` + `CREATE_SUSPENDED`）启动受限子进程。
  2. 更新 `packages/opencorvus/src/sandbox/index.ts`、`packages/opencorvus/src/shell/process-supervisor.ts`、`packages/opencorvus/src/shell/persistent-shell.ts` 与 `packages/opencorvus/src/tool/bash.ts`：
     - 新增后端标识 `"windows-restricted-token"`：
       - `read-only` 模式：启用 `low_integrity_read_only`（真实 Windows 内核级 `NO_WRITE_UP` 只读文件系统隔离 + `DISABLE_MAX_PRIVILEGE` + Job UI 限制），显式请求 `mode: "read-only"` 在 Windows 上不再报错而是真实生效！
       - 默认 `workspace-write` 模式（`modeSource === "default"`）：启用 `restricted_token`（`DISABLE_MAX_PRIVILEGE` + Job UI 限制）+ 进程内 `Sandbox.assertFileWriteAllowed` + Shell AST 写重定向守卫 + 本地 `SandboxNetworkProxy`；并在 `describeEnforcement` 保持 100% 诚实（明确标明 `workspace-write` 模式在未改写 NTFS ACL 条件下不宣称内核级工作区写隔离，显式 `mode: "workspace-write"` 仍 fail-closed 报错 `SANDBOX_UNAVAILABLE`）。
  3. 同步更新 `specs/current/architecture/security-permission.md` 与 `test/os-sandbox.test.ts` 等受影响测试。

---

## 3. 正向验证计划

1. 新增综合正向验收测试 `packages/opencorvus/test/harness-p0-p1-p2-deep-convergence.test.ts`（真实 SQLite + 真实 HTTP/SSE + 真实 Windows `opencorvus-process-supervisor.exe` 受限低完整性进程实测），逐项验证 P0-1..P2-3。
2. 回归运行所有受影响既有测试集（微压缩、压缩覆盖/同前缀、能力暴露、ToolManifest/权限/`run_script`、`edit`/`apply_patch`/格式化、`AgentLoop`、`MemoryInjection`、服务端路由/收件箱、OS 沙箱）。
3. 同步重建 SDK (`bun run --cwd packages/sdk/js build`) 与 API 文档 (`bun run docs:api`)。
4. 全量执行仓库检查器：`bun run typecheck`、`bun run check:architecture-index`、`bun run check:package-topology`、`bun run api:routes-check`、`bun run docs:check`、`bun run check:dead-code`、`bun run check:control-state-redundancy`、`bun run check:control-lease-owners`，以及暂存本任务文件后的 `bun run check:module-topology -- --index`。
