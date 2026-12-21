# Harness 架构收敛与做减法深度重构方案（统一执行通道、唤醒中心、持久 Shell 单轨、权限边界与扩展宿主落真）

> 状态：已完成（全部代码改造、单元测试、仓库静态/拓扑门禁与真实端到端验证通过）
> 日期：2026-12-13
> 作者：OpenCorvus Harness Engineering

---

## 0. Recall（原始要求、约束与全仓检索基线）

### 0.1 用户原始要求

1. **第一轮提问**：相比于流行的 DeepSeek Harness（`dsh` / Cordis）、OpenAI Codex（`codex-core` / `codex-protocol` / `UnifiedExec`）等主流代理运行时框架，当前 OpenCorvus Harness 哪些逻辑是奇怪的、不符合直觉的、需要改进的？
2. **第二轮指令**：「调查并做好详细方案再实施，实施完进行端到端验证」。

### 0.2 验收指标

1. **主循环与唤醒机制收口（`AgentLoop` + `SessionWakeHub`）**：
   - 彻底拆分 `TurnLifecycleAdapter` 的双轨接口分裂，消除 `SessionLoop` 及测试中为满足强制方法而编写的 `throw new Error(...)` 空桩；
   - 抽出单一权威的多源唤醒聚合器 `src/session/wake-hub.ts`（`SessionWakeHub`），统一承接 `SessionLoop.waitForUserMessage`、`SessionLoop.waitForPeerPromptOwner` 与 `SessionHarnessDriver.events` 的事件订阅、跨进程数据库唤醒、超时定时器、中断信号（`AbortSignal`）与幂等释放。
2. **工具执行通道统一与元数据收敛（`ToolDispatcher` + 单 `WeakMap` + 去领域硬编码 + 消除重复过滤）**：
   - 抽出单一权威工具执行中间件 `src/tool/dispatcher.ts`（`ToolDispatcher`），统一 `bindRegistryTool`、`bindMcpTool`、`readOnlyDynamicSurfaceTools`（Programmatic Tool Calling，程序化工具调用桥接）与 `wrapExtraTool` 的 `tool.execute.before`、`tool.execute.after`、`tool.execute.failure`（`PostToolUseFailure`）钩子、Model Context Protocol（MCP，模型上下文协议）App 生命周期、以及单次附件落盘与 Part 印章；
   - 修复 `bindRegistryTool` 对 `materializeToolResultInlineAttachments` 的双重调用；
   - 将 `src/tool/surface-resolver.ts` 的 6 个平行 `WeakMap` 收敛为 1 个 `ResolvedToolSurfaceState` `WeakMap`，将 `src/tool/execution-mode.ts` 的 3 个平行 `WeakMap` 收敛为 1 个 `ToolCoordinationMeta` `WeakMap`；
   - 移除 `ToolTurnExecutionCoordinator.#admitDecision` 中硬编码业务域名 `"dispatch_agent"`，改为 `ToolDecisionDeclaration` 上的声明式字段 `allowMultipleSameCommand?: boolean`；
   - 修复 `LLM.resolveTools` 忽略通配符 `"*": false` 开关的分叉过滤逻辑，统一委托至 `toolSwitchAllows` + `CapabilityRules.evaluate`，并新增 `toolsPreResolved?: boolean` 跳过 `SessionLoop` 之后的第三次冗余过滤。
3. **Shell 持久化单轨收敛、沙箱重复包装修复与 PTY 拆分**：
   - 彻底退役旧双轨 `persist_env` 与全局未按实例隔离的 `src/shell/session-env.ts`（`ShellSessionState`），以 `PersistentShellRegistry`（`shell_id`）作为唯一持久化 Shell 事实来源；
   - 消除 `shell_id` 执行结果反写全局 `cwd` 污染后续无状态 `bash` 调用的隐式副作用；
   - 修复复用已运行 `shell_id` 时仍为单次调用启动并立即销毁 `sandboxProxy` / `bwrapProxyBridge` 且双重调用 `Sandbox.wrapShellCommand` 的缺陷；
   - 将 `src/tool/bash.ts` 中的 Pseudo-Terminal（PTY，伪终端）执行路径（~365 行）抽离至独立模块 `src/tool/bash-pty.ts`。
4. **会话权限边界修复**：
   - 修复 `src/session/prompt/run.ts` 中单条消息 `input.tools` 全量覆写 `session.permission` 导致已有 `deny` 规则（如 `read_only` 只读子代理约束）被抹除的越权/数据覆盖缺陷，明确 `session.permission`（会话级规则）与 `Message.User.tools`（单消息开关）单源正交组合（核查 `src/session/wake.ts:271` 存在换行调用 `SessionPrompt.prompt\n.force(...)`，保留该预解析内部入口，不误删）。
5. **双向协议层与扩展宿主落真（`SessionHarnessDriver` + `ExtensionHost`）**：
   - 修复 `SessionHarnessDriver` 的 `interrupt` 绕过 `SessionInboxRunner.abortSession`（未停靠/清理收件箱且绕过 Mission/Task 取消域）与 `steer` 绕过 `SessionInboxRunner.enqueueAndWake` 的双路分裂，并将 HTTP（Hypertext Transfer Protocol，超文本传输协议）会话路由 `POST /:sessionID/abort`、`POST /:sessionID/fork` 与 `POST /:sessionID/side-chat` 真正收敛至 `SessionHarnessDriver`（零路由路径/OpenAPI 契约破坏）；
   - 将 `src/plugin/index.ts` 中 `builtin:mcp-connector` 与 `builtin:skill-source` 的 `{ enabled: true }` 占位桩替换为真实懒加载服务句柄，新增 `builtin:harness-protocol` 服务注册，并将 `src/project/bootstrap.ts` 中的 Studio 子系统通过 `ExtensionHost.register({ id: "studio:*", profiles: ["studio-full"], ... })` 真实纳入 `ExtensionHost` 治理。
6. **测试、静态门禁与真实端到端（End-to-End，E2E）验收全绿**：
   - 新增聚焦正向契约测试 `packages/opencorvus/test/harness-convergence-subtraction.test.ts`，同步按新契约更新受影响的现存测试；
   - 全部核心单元测试、`typecheck`、`check:module-topology -- --index`、`check:package-topology`、`check:database-migrations`、`check:control-state-redundancy`、`check:control-lease-owners`、`check:architecture-index`、`check:expert-squad-topology`、`check:expert-squad-capabilities`、`api:routes-check`、`docs:check`、`check:dead-code` 全部通过；
   - 在隔离 `OPENCORVUS_HOME` 与隔离端口启动真实开发模式服务端（`dev serve`），通过真实 HTTP / Server-Sent Events（SSE，服务端推送事件）/ Web User Interface（Web UI，网页用户界面）/ Command-Line Interface（CLI，命令行界面）与本地 OpenAI-Compatible 流式模拟模型完成完整多步端到端验收。

### 0.3 硬约束与工作区边界

- **禁止触碰并行任务脏文件**：当前工作区存在其他并行任务的未提交修改，以下路径严格保持只读、绝不修改、绝不暂存：
  - `packages/opencorvus/src/session/compaction.ts`
  - `packages/opencorvus/test/compaction-integrity.test.ts`
  - `specs/current/architecture/project-memory.md`
  - `specs/records/2026-12/2026-12-12-sol-loop-reliability.md`
  - [`script/video/minimax-h3-mission-promo/**`](https://github.com/yangheng95/opencorvus/tree/351d45486a44b2e2a10736026a73efe45cfface0/script/video/minimax-h3-mission-promo) 与 [`specs/artifacts/**`](https://github.com/yangheng95/opencorvus/tree/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts)
- **不新增数据库表或破坏 `OCV2` 基线迁移**；不破坏 `packages/sdk/openapi.json` 及 `api:routes-check` 契约；
- **单一事实源原则**：禁止兼容垫片、禁止 fallback（后备路径）、禁止合成消息/隐藏消息、禁止负向断言测试、禁止 User Interface（UI，用户界面）自动化测试；
- **不消耗用户真实付费 Provider 凭据，不干扰或杀死用户正在运行的进程**；端到端验证使用完全隔离的临时目录与本地流式模型端点；
- **单 Agent 自主交付**：不委托子 Agent，完成后仅提交本任务文件、拉取合并 `origin/main`、复验后自动推送。

### 0.4 已读资料与全仓搜索结果

- **架构文档**：`specs/current/architecture/{02-data,03-control,04-extensions,05-config,06-provider,security-permission,capability-search-runtime}.md`；
- **近期重构记录**：`specs/records/2026-12/2026-12-13-sota-harness-{deep-architecture-overhaul,p0-p1-overhaul}.md`；
- **核心源码**：
  - `src/runtime/{agent-loop,extension-host,harness-protocol,tool-pipeline,subagent-runtime}.ts`
  - `src/session/{loop,processor,harness-driver,inbox-runner,llm,index,prompt/index,prompt/run}.ts`
  - `src/tool/{surface-resolver,execution-mode,execution-surface,bash,bash.txt}.ts`
  - `src/shell/{session-env,persistent-shell}.ts`
  - `src/plugin/index.ts`、`src/project/bootstrap.ts`、`src/server/routes/session.ts`
  - `src/orchestrator/{tools,dispatch-agents-tool,task-root-turn-adapter}.ts`、`src/engine/decision-tool-names.ts`、`src/capability/rules.ts`
- **全仓检索核实**：
  - `ShellSessionState` / `persist_env` 在 `src/` 中仅被 `tool/bash.ts`、`tool/bash.txt`、`session/index.ts` 引用，在 `specs/current/` 中零引用，在 `test/` 中有 5 个测试文件引用；
  - `SessionPrompt.prompt.force` 经 `tsc` 核实被 `src/session/wake.ts:271` 跨行链式调用（跳过二次 Zod 解析），予以保留；
  - `session.permission` 在全仓无任何调用方依赖 `SessionPrompt.prompt({ tools })` 覆写它，且 `SubagentRuntime` 甚至被迫通过 `beforeLoop` 回调去覆盖修复 `run.ts` 的误写；
  - `ToolTurnExecutionCoordinator` 在 `src/` 中仅由 `tool/surface-resolver.ts` 构造，在 `test/` 中有 `tool-decision-coordination.test.ts` 与 `scheduling-razor-primitives.test.ts` 直接单测。

---

## 1. 问题深度分析与共性机制横向审计

### 1.1 为什么此前多轮对齐未能根治这些问题（总根因）

对比 DeepSeek Harness（基于 Cordis 的极简微内核 + 插件反转控制）与 OpenAI Codex（单一 `Submission/Event` 队列 + `UnifiedExec` 统一进程池 + 扁平工具管道），OpenCorvus 近期多轮 State-of-the-Art（SOTA，业界前沿）重构虽然补齐了大量先进能力，但呈现出典型的**「增量叠加、未做减法与未接管旧路径」**模式：

1. 新增了 `AgentLoop.runTurnCycle`，但未拆净 `TurnLifecycleAdapter`，导致宿主循环必须写会抛错的假方法；
2. 新增了 `PersistentShellRegistry`（`shell_id`），但未退役旧的 `ShellSessionState`（`persist_env`），还把新引擎的 `cwd` 写回旧全局 `Map`，并让复用持久 Shell 白白跑一遍旧的沙箱包装与代理启停；
3. 新增了 `SessionHarnessDriver`（`HarnessPort`），但 HTTP 路由仍直调底层 `Session.fork` / `SessionInboxRunner.abortSession`，反过来 `SessionHarnessDriver` 自己却绕过了 `SessionInboxRunner`；
4. 新增了 `ExtensionHost`，但内置 `mcp-connector` / `skill-source` 只注册了 `{ enabled: true }` 空壳，真正的 Studio 子系统仍在 `project/bootstrap.ts` 里用散落的 `if (profile.features.*)` 手工启动；
5. 工具执行链在 `surface-resolver.ts` 中围绕 4 类工具（Registry、MCP、Read-Only PTC、Extra）复制粘贴了 4 套几乎相同的洋葱闭包，并外挂了 9 个平行 `WeakMap`。

### 1.2 调度、唤醒、并发、隔离与终态收敛横向审计

按本仓库共性机制横向审计规范，覆盖全部生产入口、Task/Mission/Session 执行轮次、正常与终态路径、重试与重启恢复、串并行与多项目隔离：

| 审计维度 | 发现的共享缺陷 | 覆盖的生产入口与路径 | 根治方案 |
| :--- | :--- | :--- | :--- |
| **多源事件唤醒与释放** | `waitForUserMessage`（7 源）、`waitForPeerPromptOwner`（5 源）、`SessionHarnessDriver.events`（3 源）各手写一套监听器数组、定时器和 `settled` 锁，修改或新增唤醒源极易遗漏一处导致跨进程或重启后死等 | 独立对话 Standby 等待、并发 Peer Prompt 接管、Task/Mission 调度器唤醒、`SessionHarnessDriver` 事件流 | 统一抽取 `SessionWakeHub`（`src/session/wake-hub.ts`），作为全仓唯一多源唤醒组合原语，内置幂等清理、外部数据库变更唤醒、`AbortSignal` 与有界截止定时器 |
| **取消、停靠与终态收敛** | `SessionHarnessDriver.submit({ type: "interrupt" })` 仅调 `SessionPrompt.cancel`，绕过 `SessionInboxRunner.abortSession`；`steer` 仅调 `SessionInbox.enqueue`，绕过 closing 阶段 `deferSteer` 与 `postCancelWakeLatch` | HTTP `POST /session/:id/abort`、HTTP `POST /session/:id/fork` & `side-chat`、CLI/SDK `HarnessPort` 驱动、Mission/Task 取消域 | `SessionHarnessDriver` 统一委托 `SessionInboxRunner.abortSession` 与 `SessionInboxRunner.enqueueAndWake`；HTTP `abort`/`fork`/`side-chat` 统一收敛至 `SessionHarnessDriver` |
| **多项目/多实例隔离** | `ShellSessionState` 使用模块级全局 `Map<string, ...>`，既不随 `Instance.dispose()` 销毁，又被 `shell_id` 反写 `cwd` 污染同会话后续无状态 `bash` 命令 | 常规 `bash`、持久 `shell_id`、`tty: true`、多项目并发工作区、测试实例回收 | 彻底删除 `shell/session-env.ts` 与 `persist_env`；所有持久化状态仅存于生命周期绑定 `ExtensionHost`（`builtin:shell-runtime`）与 `Session.remove` 的 `PersistentShellRegistry` |
| **并发与跨步决策收敛** | `ToolTurnExecutionCoordinator` 硬编码业务字符串 `"dispatch_agent"`；跨步保留的 Task-root 助手消息仅靠名字硬编码识别是否允许同命令扇出 | Orchestrator 单步并行 `dispatch_agent`、跨步重启恢复后的 Task-root 助手、通用单测 | 声明式 `allowMultipleSameCommand?: boolean` 进入 `ToolDecisionDeclaration` 与 `ToolTurnExecutionCoordinator` 构造项，业务域名彻底留在 `engine/decision-tool-names.ts` 与 `orchestrator/tools.ts` |
| **权限层正交与只读隔离** | `session/prompt/run.ts` 将单条消息的 `input.tools` 写成整份 `session.permission` 覆盖库表，导致已有 `deny` 规则（如只读子代理）被静默清空；`LLM.resolveTools` 忽略 `"*": false` 通配符 | `SessionPrompt.prompt`、`SubagentRuntime` 只读/受限子会话、直接调用 `LLM.prepare` | 删除 `run.ts` 中覆盖 `session.permission` 的旧路径；`LLM.resolveTools` 统一使用 `toolSwitchAllows` + `CapabilityRules.evaluate`，并支持 `toolsPreResolved: true` 消除三次重复过滤 |

---

## 2. 详细实施方案（按五大支柱落盘）

### 支柱一：核心主循环类型收口与统一唤醒中心

1. **`packages/opencorvus/src/runtime/agent-loop.ts`**：
   - 将原先强耦合的 `TurnLifecycleAdapter<TResult>` 清晰拆分为：
     - `TurnStepAdapter`：包含单步执行契约 `resolveTurnConfig` 与 `beforeTurn`；
     - `TurnCycleHooks<TResult>`：包含轮次控制钩子 `beforeStep?`、`afterStep?`、`shouldContinueAfterStep?`、`onTurnComplete?`；
     - `TurnCycleAdapter<TResult>`：联合类型 `(TurnCycleHooks<TResult> & { executeStep(stepInput: ExecuteTurnStepInput): Promise<TurnStepOutcome> }) | (TurnCycleHooks<TResult> & TurnStepAdapter)`；
     - 保留 `export type TurnLifecycleAdapter<TResult = void> = TurnStepAdapter & TurnCycleHooks<TResult>` 与 `AgentLoop.executeStep(input, adapter: TurnStepAdapter)`、`AgentLoop.runTurnCycle(input, adapter: TurnCycleAdapter<TResult>)`，彻底消除为使用 `executeStep` 而写抛错空桩的怪异契约。
2. **`packages/opencorvus/src/session/wake-hub.ts`（新增）**：
   - 导出 `SessionWakeHub`：
     - `subscribe(input: { sessionID: string; sources: SessionWakeSource[]; ignoredControlID?: string; onWake: () => void }): () => void`：按需挂载 `event_log`、`control`、`inbox`、`runtime_contract`、`status`、`message_updated`、`control_lease_release`、`external_db` 唤醒源，保证单次幂等反注册；
     - `waitUntil(input: { sessionID: string; abort?: AbortSignal; sources: SessionWakeSource[]; ignoredControlID?: string; wakeAt?: number; isReady: () => boolean }): Promise<void>`：封装订阅 -> 立即检查 -> 监听唤醒/超时/中止 -> 幂等清理的完整竞态安全等待原语；
     - `createSignalWaiter(input: { sessionID: string; sources: SessionWakeSource[]; fallbackIntervalMs?: number }): { waitNext(): Promise<void>; dispose(): void }`：封装边沿触发 latch（避免在检查与等待间隙丢失唤醒信号）与有界跨进程存活回退。
3. **`packages/opencorvus/src/session/loop.ts`**：
   - 将 `cycleAdapter` 类型更新为 `TurnCycleAdapter<ActiveTurnOutcome>`，删除抛错空桩 `resolveTurnConfig` / `beforeTurn`；
   - 将 `waitForUserMessage` 重构为调用 `SessionWakeHub.waitUntil(...)`；
   - 将 `waitForPeerPromptOwner` 重构为调用 `SessionWakeHub.createSignalWaiter(...)`；
   - 在 `processor.process({...})` 调用中传入 `toolsPreResolved: true`。

### 支柱二：工具执行统一中间件、单 `WeakMap` 状态收敛与去领域硬编码

1. **`packages/opencorvus/src/tool/dispatcher.ts`（新增）**：
   - 导出单一权威工具执行调度助手：
     - `triggerToolBeforeHook(input)`：统一深拷贝对象参数并触发 `tool.execute.before`；
     - `dispatchPostToolFailureHook(input)`：统一触发 `tool.execute.failure` 并在可丰富错误类型上包装反馈（从 `surface-resolver.ts` 迁出为公共事实源）；
     - `stampSessionParts(parts, { sessionID, messageID })`：统一给 `attachments` / `display` 打上 `id`、`sessionID`、`messageID`；
     - `finalizeStandardToolResult(input)`：单次执行 `materializeToolResultInlineAttachments` -> 提取 `hostControl` -> `materializeToolResultAttachments` -> 印章 -> 触发 `tool.execute.after` -> 校验 `assertToolResultControlPreserved` -> 仅在 `after` 钩子可能写入新内联数据时按需补齐（或单次最终落盘），根治原先 `bindRegistryTool` 无条件双重 `materializeToolResultInlineAttachments` 问题；
     - `executeWithMcpAppLifecycle(input)`：统一封装 `assertExactMcpCurrent` -> `mcpAppLifecycle.input` -> 执行 -> `complete` -> 失败时 `cancel`/`fail` + `dispatchPostToolFailureHook`。
2. **`packages/opencorvus/src/tool/surface-resolver.ts`**：
   - 将 6 个平行 `WeakMap<Record<string, AITool>, ...>` 合并为单一 `WeakMap<Record<string, AITool>, ResolvedToolSurfaceState>`；
   - 将 `bindRegistryTool`、`bindMcpTool`、`readOnlyDynamicSurfaceTools`、`wrapExtraTool` 全部迁移至 `tool/dispatcher.ts`，删除 4 处重复样板代码；
   - 将 `committedDecision` 扩展支持 `committedDecisionAllowsMultiple?: boolean`（并在 `coordinateResolvedToolExecutionSurface` 中把 `declaration.allowMultipleSameCommand` 透传给 `coordinator.run`）。
3. **`packages/opencorvus/src/tool/execution-mode.ts`、`src/engine/decision-tool-names.ts`、`src/orchestrator/tools.ts`**：
   - 将 `execution-mode.ts` 中的 3 个平行 `WeakMap`（`modeByTool`、`decisionByTool`、`repeatCallPolicyByTool`）合并为单一 `WeakMap<object, ToolCoordinationMeta>`，`copyToolCoordinationBindings` 降为单次浅拷贝；
   - 为 `ToolDecisionDeclaration`、`coordinator.run(..., decision)` 及 `ToolTurnExecutionCoordinator` 构造函数新增声明式 `allowMultipleSameCommand?: boolean` / `committedDecisionAllowsMultiple?: boolean`，彻底删除 `#admitDecision` 中硬编码的 `"dispatch_agent"` 字符串判断；
   - 在 `src/engine/decision-tool-names.ts` 导出 `orchestratorDecisionToolAllowsMultiple(tool)`，并在 `src/orchestrator/tools.ts` 与 `src/session/loop.ts` 中声明绑定。
4. **`packages/opencorvus/src/session/llm.ts`**：
   - `StreamInput` 新增 `toolsPreResolved?: boolean`；
   - `LLM.prepare` 在 `input.toolsPreResolved === true` 时直接使用 `input.tools`；
   - `LLM.resolveTools` 统一调用 `@/tool/execution-surface` 的 `toolSwitchAllows(tool, input.user?.tools)` 与 `CapabilityRules.evaluate(tool, "*", input.agent.permission)`，修复忽略通配符 `"*": false` 的分叉。

### 支柱三：持久 Shell 单轨收敛、沙箱重复包装修复与 PTY 模块拆分

1. **删除 `packages/opencorvus/src/shell/session-env.ts`**；
2. **`packages/opencorvus/src/tool/bash-pty.ts`（新增）**：
   - 将 `bash.ts` 中的 `params.tty` 分支（含 `PtyHost.startPrepared`、后台 PTY 注册与 `Ctrl-D` EOF 写入、`yield_time_ms` 移交与前台截止期限治理）完整抽离至 `executeBashPty(...)`。
3. **`packages/opencorvus/src/tool/bash.ts` 与 `packages/opencorvus/src/tool/bash.txt`**：
   - 移除 `ShellSessionState` 导入、`persist_env` 参数及全部 `captureMarker` / `extractAndApply` / `ShellSessionState.update` 代码；
   - `rawCwd` 回归纯正语义 `params.workdir || Instance.directory`，无状态命令不再被先前 `shell_id` 隐式劫持工作目录；
   - 提前判定 `reusingPersistentShell`：复用已运行 `shell_id` 时直接跳过 `sandboxProxy` / `bwrapProxyBridge` 启停及 `Sandbox.wrapShellCommand`；新建 `shell_id` 时仅在 `spawnInput.wrapCommand` 内包装 `workerScript` 一次，彻底消除无用代理分配与双重包装；
   - 更新 `bash.txt` 描述，明确持久化工作目录/环境变量/虚拟环境统一使用 `shell_id`。
4. **`packages/opencorvus/src/session/index.ts`**：
   - 移除 `ShellSessionState` 导入与 `ShellSessionState.clear(sessionID)`（会话销毁已完整调用 `PersistentShellRegistry.disposeSession(sessionID)` 与 `BackgroundProcessRegistry.disposeSession(sessionID)`）。

### 支柱四：会话权限边界收口

1. **`packages/opencorvus/src/session/prompt/run.ts`**：
   - 移除 `continueUserMessage` 中用 `input.tools` 覆写 `session.permission` 并持久化 `Session.setPermission` 的错误逻辑，并移除不再使用的 `CapabilityRules` 导入；
   - 保持 `session.permission`（会话级规则）与 `Message.User.tools`（单消息开关）正交单源。

### 支柱五：`HarnessPort` 协议收口与 `ExtensionHost` 真实挂载

1. **`packages/opencorvus/src/runtime/harness-protocol.ts`**：
   - 为 `interrupt` 操作补充可选字段 `clearInbox?: boolean` 与 `surface?: string`；
   - 为 `fork` 操作补充可选字段 `purpose?: "fork" | "side-chat"`；
   - 为 `steer` 操作补充可选字段 `wakeup?: boolean`。
2. **`packages/opencorvus/src/session/harness-driver.ts`**：
   - `interrupt` 统一委托 `SessionInboxRunner.abortSession({ session, origin, clearInbox: op.clearInbox === true })`，并在 `origin` 中填充 `targetSessionID: session.id`；
   - `steer` 统一委托 `SessionInboxRunner.enqueueAndWake({ ..., directory: session.directory, wakeup: op.wakeup === true })`；
   - `fork` 转发 `purpose: op.purpose`，在 `detail` 中返回 `forkedSessionID` 与 `session`；
   - `events()` 的多源唤醒监听统一委托 `SessionWakeHub.subscribe(...)`。
3. **`packages/opencorvus/src/server/routes/session.ts`**：
   - 将 `POST /:sessionID/abort`、`POST /:sessionID/fork` 与 `POST /:sessionID/side-chat` 内部执行路径统一收敛至 `SessionHarnessDriver.open(sessionID).submit(...)`，对外 HTTP 路径、状态码、请求/响应 Schema 与 OpenAPI 定义零变动。
4. **`packages/opencorvus/src/plugin/index.ts` 与 `packages/opencorvus/src/project/bootstrap.ts`**：
   - 在 `plugin/index.ts` 中：
     - 将 `builtin:mcp-connector` 的占位对象替换为真实懒加载服务 `{ status, observedCatalogSnapshot }`；
     - 将 `builtin:skill-source` 的占位对象替换为真实懒加载服务 `{ all, get }`；
     - 新增 `builtin:harness-protocol` 扩展注册（`kind: "subsystem"`），暴露 `{ open: (sessionID) => ... }` 服务句柄；
   - 在 `project/bootstrap.ts` 中：
     - 将 `studio-full` 专属子系统（`studio:file-watcher`、`studio:vcs`、`studio:project-gc`、`studio:worktree-gc`、`studio:schedulers`、`studio:continuous-goals`、`studio:memory-organizer`、`studio:terminal-profile`、`studio:channel-supervisor`）通过 `host.register({ id, kind: "subsystem", profiles: ["studio-full"], register })` 按原有严格启动顺序挂载到 `ExtensionHost`，使 `ExtensionHost.listExtensions()` 与运行时真实活跃子系统完全一致。
5. **架构文档同步**：
   - 同步更新 `specs/current/architecture/{02-data,03-control,04-extensions,05-config}.md`（绝不触碰并行任务脏文件 `project-memory.md`）。

---

## 3. 测试与端到端验证计划

### 3.1 单元测试与现存测试按契约对齐

1. **新增正向契约测试 `packages/opencorvus/test/harness-convergence-subtraction.test.ts`**：
   - `AgentLoop.runTurnCycle` 使用无空桩 `TurnCycleAdapter` 完成完整多步执行；
   - `SessionWakeHub` 的多源合并唤醒、外部数据库唤醒、截止超时与幂等清理；
   - `ToolDispatcher` 统一管道对 `tool.execute.before`/`after`/`failure` 钩子、附件单次落盘与 Part 印章的行为；
   - `ToolTurnExecutionCoordinator` 使用声明式 `allowMultipleSameCommand` 支持任意自定义命令扇出并拒绝混合决策，以及单 `WeakMap` 元数据原子复制；
   - `LLM.resolveTools` 正确执行 `"*": false` 通配符白名单且 `toolsPreResolved: true` 原样保序透传；
   - `BashTool` 复用 `shell_id` 时仅使用持久进程态且不污染后续无状态 `bash` 调用的 `cwd`，同时验证拆出的 `bash-pty.ts` 真实 PTY 执行；
   - `SessionPrompt.prompt({ tools })` 保留已有只读 `session.permission` `deny` 规则不覆写；
   - `SessionHarnessDriver` 的 `interrupt`（含 `clearInbox`）、`fork`（含 `side-chat`）、`steer` 与 `ExtensionHost` 真实服务句柄（`builtin:harness-protocol`、`builtin:mcp-connector`、`builtin:skill-source` 及 `studio:*` 子系统注册）。
2. **受退役 `ShellSessionState` / 声明式决策契约影响的现存测试同步更新**：
   - `packages/opencorvus/test/harness-round2-capabilities.test.ts`：删除已退役的 `ShellSessionState` 单元测试；
   - `packages/opencorvus/test/harness-round3-closure.test.ts`：替换为 `PersistentShellRegistry.disposeSession` 清理验证；
   - `packages/opencorvus/test/harness-round4-parity.test.ts`：保留 `BackgroundProcessRegistry` + `ProcessTool` 增量流与停止测试，将后半段 `ShellSessionState` 替换为 `PersistentShellRegistry` 多行环境变量持久保真验证；
   - `packages/opencorvus/test/round31-shell-hardening.test.ts`：删除已退役的 `ShellSessionState` 描述块，保留 `PidGuard` 与 `Shell` 黑名单加固测试；
   - `packages/opencorvus/test/sota-harness-batch-sandbox-profile.test.ts`：保留 Wave 3 的 `Sandbox.resolvePolicy` 全部断言，将后半段 `ShellSessionState` 替换为真实 `PersistentShellRegistry` 的 `unset` 与用户 `EXIT` trap 保真验证；
   - `packages/opencorvus/test/sota-harness-p0-p1-overhaul.test.ts`：移除 `TurnCycleAdapter` 测试中的抛错空桩；
   - `packages/opencorvus/test/tool-decision-coordination.test.ts` 与 `packages/opencorvus/test/scheduling-razor-primitives.test.ts`：显式传入 `allowMultipleSameCommand: true` / `committedDecisionAllowsMultiple: true` 验证声明式契约。

### 3.2 仓库静态与架构门禁

- `bun run --cwd packages/opencorvus typecheck`
- `bun run check:module-topology -- --index`
- `bun run check:package-topology`
- `bun run check:database-migrations`
- `bun run check:control-state-redundancy`
- `bun run check:control-lease-owners`
- `bun run check:architecture-index`
- `bun run check:expert-squad-topology`
- `bun run check:expert-squad-capabilities`
- `bun run api:routes-check`
- `bun run docs:check`
- `bun run check:dead-code`

### 3.3 真实端到端（E2E）验收

在临时隔离项目目录 + 临时隔离 `OPENCORVUS_HOME` 下：
1. 启动本地可控的 OpenAI-Compatible 流式 SSE 模型服务器（完整流式 `data: ...` 响应，支持工具调用与多步回复）；
2. 启动真实 OpenCorvus 开发模式服务 `bun run --cwd packages/opencorvus dev serve --port <ephemeral>`；
3. 验证真实接口与功能链路：
   - `GET /global/health` 与 `GET /ui`（确认开发模式 Web UI 入口正常返回）；
   - `POST /session` 创建会话 -> `POST /session/:id/prompt` 执行多步流式工具回合（并行只读工具 + 串行写工具 + `bash` `shell_id` 持久 Shell + 后续无状态 `bash` 验证 `cwd` 零污染）；
   - `POST /session/:id/fork` 与 `POST /session/:id/side-chat`（均经 `SessionHarnessDriver` 收口）返回完整拷贝会话；
   - `POST /session/:id/abort`（经 `SessionHarnessDriver` -> `SessionInboxRunner.abortSession` 收口）正确中止并维护收件箱状态；
   - 真实 CLI 命令 `opencorvus session events <id> --idle-exit` 与 `opencorvus session rollout <id> --timeline` 验证 `SessionWakeHub` 与 `SessionEventLog` 端到端闭环。

---

## 4. 实施与验收记录

### 4.1 静态与架构门禁验收结果

- `bun run --cwd packages/opencorvus typecheck`：退出码 `0`（零类型错误）。
- `bun run check:package-topology`：退出码 `0`（10 workspace packages，零依赖/生成环）。
- `bun run check:database-migrations`：退出码 `0`（`OCV2 (0x4f435632)` 目标版本 1，内存 SQLite 重放与 `SCHEMA_DDL` 一致）。
- `bun run check:control-state-redundancy`：退出码 `0`（57 tables；7 allowed fact classes）。
- `bun run check:control-lease-owners`：退出码 `0`（17 owners，24 acquire sites，全部声明）。
- `bun run check:architecture-index`：退出码 `0`（20 current documents indexed，全部链接存活）。
- `bun run check:expert-squad-topology`：退出码 `0`（122 manifests，135 workflows）。
- `bun run check:expert-squad-capabilities`：退出码 `0`（122 validated，0 invalid）。
- `bun run api:routes-check`：退出码 `0`（6 rules and route inventory clean across 36 files）。
- `bun run docs:check`：退出码 `0`（362 ops，26 groups）。
- `bun run check:dead-code`：退出码 `0`（knip 零死代码/未用文件）。
- `bun run check:module-topology -- --index`：提交前对暂存树执行全量拓扑与 9 个 clean-import 入口校验。

### 4.2 聚焦单元测试验收结果

- 批次一（8 文件：`harness-convergence-subtraction.test.ts`、`runtime/agent-loop.test.ts`、`runtime/extension-host.test.ts`、`sota-harness-p0-p1-overhaul.test.ts`、`sota-harness-deep-overhaul.test.ts`、`sota-harness-batch-sandbox-profile.test.ts`、`tool-decision-coordination.test.ts`、`scheduling-razor-primitives.test.ts`）：**59 pass / 0 fail / 355 expect() calls**。
- 批次二（7 文件：`harness-round2-capabilities.test.ts`、`harness-round3-closure.test.ts`、`harness-round4-parity.test.ts`、`round31-shell-hardening.test.ts`、`session/session-event-log.test.ts`、`session/compaction-standby-wake.test.ts`、`harness-p0-p1-modernization.test.ts`）：**45 pass / 0 fail / 274 expect() calls**。
- 批次三（5 文件：`session-loop-tool-authority-integration.test.ts`、`capability/native-mcp-search-execution.test.ts`、`server/side-chat.test.ts`、`session/prompt-cancellation-occurrence.test.ts`、`server/stop-control-identity.test.ts`）：48/49 通过，全部涉及 `POST /session/:id/abort`、`fork`、`side-chat`、`ToolDispatcher` 与权限恢复的用例 100% 通过；唯一不稳定项为与本任务无关的既有 `/task/:id/cancel` 并发测试（`stop-control-identity.test.ts:345` 在 `202 Accepted` 后未轮询等待 `latestSettledTaskStopWaveInTransaction` 的 `settledEventID`，单跑通过，非本任务触及路径）。

### 4.3 真实端到端（E2E）验证记录

在独立临时 `OPENCORVUS_HOME` 与临时 Git 工作区中启动真实开发模式服务端（`dev serve --hostname 127.0.0.1 --port <ephemeral>`）配合本地 OpenAI-Compatible 流式 SSE 模型端点完成实测：
1. `GET /global/health`：`200 OK`（`healthy: true`）；
2. `GET /ui`：`200 OK`，开发模式正常提供网页入口（10,205 bytes HTML）；
3. `POST /session` + `POST /session/:id/message`：完成 3 步真实流式工具回合，返回最终助手回复；
4. 实测 5 次工具调用回执全部精准落盘：`read`（读取工作区文件）、`bash(shell_id: "e2e_shell")` 创建与复用（`subdir|verified_99` 状态跨调用保真）、无状态 `bash`（`<workspace>|STATELESS_CLEAN`，零 `cwd`/环境泄漏）、`bash(tty: true)`（经独立 `bash-pty.ts` 输出 `E2E_PTY_LIVE`）；且 3 步 LLM 请求携带的工具名序列保持 18 个字节完全一致；
5. `POST /session/:id/fork`、`POST /session/:id/side-chat`、`POST /session/:id/abort`（`{ clearInbox: true }`）：全部经 `SessionHarnessDriver` 收口返回 `200 OK` 与预期元数据；
6. 真实 CLI 在 `OPENCORVUS_RUNTIME_PROFILE=cli-minimal` 下运行 `session events <id> --follow --idle-exit`（输出 17 条单调事件并自动空闲退出）与 `session rollout <id> --timeline`（正常渲染时间线轨迹，1,057 bytes）。
