# Harness 直觉化收敛与深度减法重构方案（消除处理器内联幽灵双循环、微压缩预准入落盘收口、`HarnessPort` 实时增量流、压缩单通道系统提示装配、`ExtensionHost` 真消费与 `capability_search` 解耦/前向编辑工具选择/Windows 降级沙箱写重定向守卫）

## Recall

- **用户原始要求**：
  1. Turn 1：「相比于流行的 deepseek harness，codex 等等，当前 harness 的那些逻辑是奇怪的，不符合直觉的，需要改进的？」
  2. Turn 2：「授权你做」
- **验收指标**：
  1. **Pillar 1（消除 `SessionProcessor` 内联幽灵多步循环）**：删除 `SessionProcessor.process` 中永不触发的 `while (true)` 内联多步循环与 `runtime/tool-pipeline.ts` 中的影子消息构造器（`buildFollowUpToolStepMessages`、`isStopConditionMet`、`CollectedReasoningPart`、`CollectedTextPart`），同时加固 `tool-pipeline.ts` 中投机执行取消监听器清理与 250ms 清理定时器的 `.unref?.()`；全仓仅保留 `AgentLoop` 作为唯一 ReAct（Reasoning and Acting，推理与行动）循环与 `Message.toModelMessages` 作为唯一续轮消息序列化源。更新所有依赖旧内联多步循环的测试至真实生产 step-per-message 路径。
  2. **Pillar 2（微压缩预准入落盘收口）**：`SessionObservationMicroCompactor.applyToMessages` 支持 `deferCommit?: boolean` 并返回 `commit?: () => void`；`SessionLoop.buildPrompt` 传入 `deferCommit: true`，仅在 `ensureTurnAdmitted()` 真正准入该轮次时提交 `observation_micro_compaction` 事件到 `SessionEventLog`；若预准入阶段被拦截、转入全量压缩或中止，零幽灵事件写入 SQLite。
  3. **Pillar 3（`HarnessPort` 实时增量流一等通道）**：在零业务依赖的 `runtime/harness-protocol.ts` 新增 `HarnessLiveEventSchema` / `HarnessLiveEvent` / `HarnessLiveStreamOptions` / `HarnessLiveEventSource` / `createHarnessLiveEventStream` 及 `HarnessPort.stream(options?)`，覆盖已提交事件（`event`）、流式文本增量（`text_delta`）、流式思考增量（`reasoning_delta`）、工具状态/进度更新（`tool_progress`）、权限审批请求（`permission_asked`）、会话生命周期状态（`status`）与错误（`error`）；在 `session/harness-driver.ts` 实现 `stream()` 并在 `opencorvus session events <sessionID>` 增加 `--live` 选项。
  4. **Pillar 4（`SessionCompaction` 系统提示单通道装配）**：`session/compaction.ts` 的非同前缀压缩路径改为单次调用 `assembleRequestSystemPrompt(...)`，并将该唯一结果同时用于 Token 预算/渲染、分块折叠与 `processor.process({ system: systemPrompt, systemPrecomposed: true })`，消除 `LLM.composeSystem` 漏掉 `requestLanguage()` 导致的双次装配与预算漂移。
  5. **Pillar 5（`ExtensionHost` 活跃档案与服务真消费）**：`Plugin` 暴露 `activeRuntimeProfile()`（优先读取当前活跃 `ProjectInstance` 已挂载 `ExtensionHost.profile`，无活跃宿主时回退 `resolveRuntimeProfile()`）与 `openHarnessPort(sessionID)`（通过 `ExtensionHost.getService("builtin:harness-protocol")` 打开端口，档案禁用 `agentLoop` 时明确报错）；`session/loop.ts`、`tool/surface-resolver.ts` 与 `tool/global-tools.ts` 消费 `Plugin.activeRuntimeProfile()`。
  6. **Pillar 6（处理器去硬编码、前向模型编辑原语选择与降级沙箱静态写重定向守卫）**：
     - 6A：在 `tool/tool.ts` 与 `tool/execution-mode.ts` 新增通用声明式 `selfCommittedCompletion` 能力与 `TOOL_SELF_COMMITTED_METADATA_KEY` 元数据契约，`CapabilitySearchTool` 声明 `selfCommittedCompletion: true`、`CapabilityRevealOwner` 写入通用自提交标记，`SessionProcessor` 彻底移除 `part.tool === "capability_search"` 硬编码。
     - 6B：`capability/routine-tools.ts` 的 `preferredPrimaryEditToolForModel` 支持显式 `model.options?.preferred_edit_tool` 覆盖、`model.family` 读取与前向兼容的 OpenAI 版本规则（`gpt-4.1` / `gpt-5+` / `o1` / `o3+` / `codex`），不再冻结于 `gpt-6` / `o4`。
     - 6C：`permission/shell-scope.ts` 的 `shellCommandAnalysis` 返回基于 AST（Abstract Syntax Tree，抽象语法树）静态提取的 `fileWriteRedirectTargets`（覆盖 POSIX `file_redirect` 与 PowerShell 重定向及写文件 cmdlet 的 `-Path`/`-LiteralPath`/`-FilePath`/位置参数）；`tool/bash.ts` 在 `sandboxPolicy.mode !== "full-access"`、`!executionCapsuleActive` 且 `Sandbox.describeEnforcement(...).degradedShellOnHost === true`（例如 Windows 原生默认 `workspace-write` / `read-only`）时，在启动网络代理前对每个静态字面写目标调用 `Sandbox.assertFileWriteAllowed`，拦截通过 `> .env` / `> .git/config` / `> ../outside.txt` 绕过文件沙箱的常见写重定向。
  7. **测试与门禁**：新增聚焦正向行为测试 + 真实 HTTP/SQLite/SSE 与 `HarnessPort.stream()` 端到端闭环测试；全量受影响测试通过；`bun run typecheck`、`bun run check:architecture-index`、`bun run check:package-topology`、`bun run api:routes-check`、`bun run docs:check`、`bun run check:dead-code` 及暂存后 `bun run check:module-topology -- --index` 全绿；仅提交本任务文件并完成 `fetch` + `merge` + `push`。
- **硬约束与已核对的不可破坏历史契约**：
  1. **保留 `ShellOutputAccumulator.result` 的 `{ stdout, stderr }` JSON 回执格式**：提交 `2bfefa795` 明确引入并受 `specs/current/architecture/07-panel.md`、`05-config.md`、`packages/overlay/src/components/ToolPayload.tsx` 及多个测试约束，不在本轮变更。
  2. **保留 `PermissionAuthority` fast-path 的 `permission_ledger` 与 `permission_decision` 审计写入**：受 `specs/current/architecture/security-permission.md` 与 `test/permission-fast-path.test.ts`、`test/security/three-axis-policy-decoupling.test.ts` 强约束，不得绕过审计账本。
  3. **保留手动 `/compact` 的 `not_smaller` 校验**：受 `test/acp-prompt-terminal.test.ts` 显式契约测试保护，不得破坏。
  4. **保留 Wave 4 投机流式只读工具提前派发**：仅加固取消监听器和定时器的生命周期清理，不删除该能力。
  5. **保留 `LLM.StreamInput.stopWhen`**：供 `LLM.stream` 直接调用方与 `SessionCompaction` 使用，受 `test/memory/session-memory.test.ts`、`test/compaction-integrity.test.ts`、`test/provider-request-association.test.ts` 约束。
  6. **严格遵守模块拓扑边界**：`runtime/harness-protocol.ts` 严禁引入任何 `session/*`、`agent/*`、`orchestrator/*` 等业务模块；不得在工作区触碰或暂存已有的 188 条无关脏文件；仅新增正向契约测试，禁止新增或运行任何 UI 自动化测试。
- **已读核心资料与全仓搜索结果**：
  - 源码：`runtime/agent-loop.ts`、`runtime/tool-pipeline.ts`、`runtime/harness-protocol.ts`、`runtime/extension-host.ts`、`session/processor.ts`、`session/loop.ts`、`session/observation-micro-compaction.ts`、`session/compaction.ts`、`session/prompt-assembler.ts`、`session/harness-driver.ts`、`session/llm.ts`、`session/message.ts`、`session/status.ts`、`session/events.ts`、`plugin/index.ts`、`tool/tool.ts`、`tool/execution-mode.ts`、`tool/capability-search.ts`、`tool/surface-resolver.ts`、`tool/global-tools.ts`、`tool/bash.ts`、`capability/reveal-owner.ts`、`capability/routine-tools.ts`、`permission/shell-scope.ts`、`permission/powershell-ast.ts`、`permission/authority.ts`、`permission/types.ts`、`sandbox/index.ts`、`cli/cmd/session.ts`。
  - 全仓搜索核实：
    - `buildFollowUpToolStepMessages` / `isStopConditionMet` 生产调用点仅 1 处（`session/processor.ts:2500-2502`），生产调用方 `session/loop.ts` 不传 `stopWhen`、`session/compaction.ts` 传 `isStepCount(1)`，故生产环境中永远在第 1 步 `break`。
    - `ExtensionHost.getService` 生产调用点为 0，`resolveRuntimeProfile()` 在 `session/loop.ts`、`tool/surface-resolver.ts`、`tool/global-tools.ts` 均绕过活跃 `ExtensionHost` 直接读取全局环境变量。
    - `part.tool === "capability_search"` 在 `session/processor.ts` 硬编码 4 处（`preserveCompletedCapabilitySearch`、`confirmCapabilitySearchCompletion`、`completeToolPart`、`ensureToolPart`/`tool-input-start`/`tool-call`）。
    - 测试中仅 3 个文件对 `processor.process` 传入多步 `stopWhen`（`session-repeated-tool-call-loop.test.ts`、`sota-wave3-harness-ergonomics-p0.test.ts`、`session/on-demand-snapshot.test.ts`），2 个文件直接单测 `buildFollowUpToolStepMessages`（`sota-wave2-thinking-microcompaction-ast-worktree-lsp-eval.test.ts`、`harness-round8-llmapi-exa-attachment-skill-pipeline-budget.test.ts`）。

## 问题深度与影响面分析

### 1. 处理器内联幽灵双循环（`SessionProcessor` vs `AgentLoop`）

- **可观察现象**：阅读或维护 Turn 执行逻辑时，除了外层 `AgentLoop.runTurnCycle` -> `AgentLoop.executeStep` 的持久化 ReAct 循环外，`SessionProcessor.process` 内部还存在一层完整的 `while (true)` + `currentMessages` + `buildFollowUpToolStepMessages` + `isStopConditionMet` 内联多步循环。
- **直接触发点**：历史迁移自 AI SDK 内置多步 `streamText` 后，`SessionProcessor` 保留了内联步进循环，但生产 `SessionLoop` 已全面改为「每步一个 Provider 请求 + 持久化 SQLite + 下一步由 `Message.toModelMessages` 重新投影」。
- **根因**：双层控制流 + 双套 Wire 消息构造器（`Message.toModelMessages` 与 `buildFollowUpToolStepMessages`）形成双源，导致每次修思维链签名/工具结果序列化都必须双处同步维护，且测试通过内联 `stopWhen: stepCountIs(N)` 走通了生产中根本不会执行的旁路，掩盖了真实持久化跨步路径的问题。
- **影响面**：`session/processor.ts`、`runtime/tool-pipeline.ts`、5 个受影响测试文件；公开契约 `LLM.StreamInput.stopWhen` 保持不变，对直接调用 `LLM.stream` 的调用方零破坏。

### 2. 微压缩预准入持久化泄漏（`ObservationMicroCompactor`）

- **可观察现象**：在 `session/loop.ts:1242` 的 `buildPrompt()` 中调用 `SessionObservationMicroCompactor.applyToMessages(...)`，该方法会立即调用 `SessionEventLog.append(..., kind: "observation_micro_compaction")`。
- **直接触发点**：`buildPrompt()` 运行在 `AgentLoop.executeStep` 的 `pre-admission` 预算门禁与 `ensureTurnAdmitted()` 之前。
- **根因**：`buildPrompt()` 应当是无持久化副作用的纯计算阶段（技能基线 `pendingSkillBaselineCommit` 与运行时上下文 `pendingRuntimeContextParts` 均已延后至 `ensureTurnAdmitted()` 提交），唯独微压缩事件仍提前直接落库。一旦预准入阶段触发全量压缩退让（`onPredictiveCompaction`）或请求中止，SQLite 会永久残留一个从未发往模型的幽灵微压缩事件。
- **影响面**：`session/observation-micro-compaction.ts`、`session/loop.ts`；新增可选参数 `deferCommit?: boolean` 与 `commit?: () => void`，默认行为向后兼容直接调用单测。

### 3. `HarnessPort` 缺失实时流式增量通道

- **可观察现象**：`HarnessPort` 仅提供 `events()`，底层绑定 `SessionEventLog` 的 7 类落盘事件，缺少流式文本/思考 token delta、工具流式进度、权限待审批弹窗及会话运行态事件。
- **直接触发点**：CLI/UI/SDK 无法只通过 `HarnessPort` 构建打字机流式体验，被迫绕过协议缝直接订阅内部 `Bus`。
- **根因**：持久化审计事件流（`events()`，面向回放与重连）与瞬态实时增量流（`stream()`，面向交互式订阅）被混淆，协议层缺少显式的实时事件联合体定义。
- **影响面**：`runtime/harness-protocol.ts`（保持零领域依赖）、`session/harness-driver.ts`、`cli/cmd/session.ts`、`specs/current/architecture/03-control.md`。

### 4. `SessionCompaction` 系统提示双次装配与预算漂移

- **可观察现象**：`session/compaction.ts:1653` 在非同前缀路径下先调用 `LLM.composeSystem(...)` 估算 XML 转录预算，随后在第 1739 行向 `processor.process` 传入 `system: []` 且不传 `systemPrecomposed: true`。
- **直接触发点**：`LLM.prepare` 在 `systemPrecomposed !== true` 时会再次调用 `assembleRequestSystemPrompt`（此时额外拼入 `SystemPrompt.requestLanguage()`），导致系统提示装配两次且实际发线提示比预算测算提示多出语言指令块。
- **根因**：历史重构引入 `PromptAssembler.assembleRequestSystemPrompt` 时遗漏了 `session/compaction.ts` 非同前缀分支的收口。
- **影响面**：`session/compaction.ts`；同前缀热缓存压缩分支（已传 `system: [prefixContext.system0], systemPrecomposed: true`）保持原样。

### 5. `ExtensionHost` 服务与档案未在主路径真正消费

- **可观察现象**：`Plugin` 在每个 `ProjectInstance` 初始化 `ExtensionHost` 并注册 `builtin:harness-protocol` 等核心服务，但全仓 0 处生产代码调用 `host.getService(...)`；`session/loop.ts`、`tool/surface-resolver.ts`、`tool/global-tools.ts` 均直接调用 `resolveRuntimeProfile()` 读环境变量，无视活跃 `ExtensionHost.profile`。
- **根因**：`Plugin` 缺少同步读取当前实例活跃档案的入口 `activeRuntimeProfile()` 与经由微内核服务表打开 `HarnessPort` 的入口 `openHarnessPort(sessionID)`。
- **影响面**：`plugin/index.ts`、`session/loop.ts`、`tool/surface-resolver.ts`、`tool/global-tools.ts`。

### 6. 处理器工具名硬编码、冻结的模型版本正则与 Windows 降级沙箱写重定向缺口

- **6A（`capability_search` 硬编码）**：`session/processor.ts` 4 处写死 `part.tool === "capability_search"` 以支持自提交（CAS）工具的重放幂等，违背处理器作为通用执行引擎的中立性。根治方式是在 `tool/tool.ts` + `tool/execution-mode.ts` 抽象通用 `selfCommittedCompletion` 声明与 `TOOL_SELF_COMMITTED_METADATA_KEY` 标记，由工具自身声明而非处理器特判名称。
- **6B（编辑原语模型正则冻结）**：`capability/routine-tools.ts` 仅匹配 `gpt-(4.1|5|6)` 与 `o[134]`，缺少模型元数据显式覆写（`options.preferred_edit_tool`）与前向版本号覆盖（`gpt-7+`、`o5+`）。
- **6C（Windows 降级沙箱静态写重定向守卫）**：在 Windows 原生默认 `workspace-write` 模式下，OS 内核沙箱不可用（`degradedShellOnHost === true`），文件工具（`edit`/`write`/`apply_patch`）严格执行 `Sandbox.assertFileWriteAllowed` 阻止写 `.env`/`.git`/工作区外路径，但 `bash` 此前未校验 AST 已解析出的写重定向目标（如 `echo x > .env`、`echo x > ../outside.txt`、`Set-Content -Path .env`）。在 `permission/shell-scope.ts` 暴露 AST 精确提取的 `fileWriteRedirectTargets` 并在 `tool/bash.ts` 的降级宿主机执行前逐一校验，可在不引入启发式误判的前提下堵住最常见的写重定向绕过，同时继续诚实披露 OS 级子进程沙箱边界。

## 实施方案

1. **Pillar 1**：
   - `packages/opencorvus/src/runtime/tool-pipeline.ts`：移除 `CollectedReasoningPart`、`CollectedTextPart`、`isStopConditionMet`、`buildFollowUpToolStepMessages`；在 `startSpeculativeToolExecution` 中及时移除 `abort` 监听器并在 250ms 延迟清理定时器上调用 `.unref?.()`。
   - `packages/opencorvus/src/session/processor.ts`：移除 `while (true)` 内联步进循环及 `inlineStepIndex`、`currentMessages`、`stepTextBuffer`、`stepReasoningParts`、`stepTextParts` 等死状态，收敛为单步 Phase-1（纯流式）+ Phase-2（批量工具执行 + 可选 patch 快照）模型。
   - 迁移 5 个旧测试文件到真实生产契约（多步流程使用跨步 `processor.process` + SQLite `Message.toModelMessages`，并验证 `Message.toModelMessages` 的推理签名保真与 `executeToolCallBatch` 对未挂载工具的显式错误回传）。
2. **Pillar 2**：
   - `packages/opencorvus/src/session/observation-micro-compaction.ts`：在 `applyToMessages` 入参增加 `deferCommit?: boolean`，返回值 `MicroCompactionResult` 增加 `commit?: () => void`。
   - `packages/opencorvus/src/session/loop.ts`：在 `buildPrompt` 中传入 `deferCommit: true` 并保存 `pendingMicroCompactionCommit`；在 `ensureTurnAdmitted()` 提交并在 `cleanup()` / `onPredictiveCompaction` / `catch` 中清空未提交闭包。
3. **Pillar 3**：
   - `packages/opencorvus/src/runtime/harness-protocol.ts`：新增 `HarnessLiveEventKindSchema`、`HarnessLiveEventSchema`、`HarnessLiveEvent`、`HarnessLiveStreamOptions`、`HarnessLiveEventSource`、`createHarnessLiveEventStream` 及 `HarnessPort.stream(options?)`。
   - `packages/opencorvus/src/session/harness-driver.ts`：实现 `stream()`，桥接 `SessionEventLog` 持久化事件与 `Bus` 实时事件（`Message.Event.PartDelta`、`Message.Event.PartUpdated`、`PermissionAuthority.Event.Asked`、`SessionStatus.Event.Status`、`Session.Event.Error`），支持 `afterSeq`、`includeLive`、`follow`、`stopWhenIdle`、`maxEvents`、`signal`。
   - `packages/opencorvus/src/cli/cmd/session.ts`：`session events` 增加 `--live` 选项并经 `port.stream(...)` 输出统一实时流。
4. **Pillar 4**：
   - `packages/opencorvus/src/session/compaction.ts`：引入 `assembleRequestSystemPrompt`，在非同前缀路径单次装配 `systemPrompt`，供单轮转录、分块折叠及 `processor.process({ system: systemPrompt, systemPrecomposed: true })` 共享。
5. **Pillar 5**：
   - `packages/opencorvus/src/plugin/index.ts`：维护按实例目录索引的活跃 `RuntimeProfile` 映射（在 `loadState` 注册并在 `state` 释放时清理），暴露 `Plugin.activeRuntimeProfile()` 与经 `ExtensionHost.getService("builtin:harness-protocol")` 解析的 `Plugin.openHarnessPort(sessionID)`。
   - `packages/opencorvus/src/session/loop.ts`、`packages/opencorvus/src/tool/surface-resolver.ts`、`packages/opencorvus/src/tool/global-tools.ts`：统一使用 `Plugin.activeRuntimeProfile()`。
6. **Pillar 6**：
   - 6A：`packages/opencorvus/src/tool/tool.ts`、`packages/opencorvus/src/tool/execution-mode.ts`、`packages/opencorvus/src/tool/capability-search.ts`、`packages/opencorvus/src/tool/surface-resolver.ts`、`packages/opencorvus/src/capability/reveal-owner.ts`、`packages/opencorvus/src/session/processor.ts`。
   - 6B：`packages/opencorvus/src/capability/routine-tools.ts`。
   - 6C：`packages/opencorvus/src/permission/powershell-ast.ts`、`packages/opencorvus/src/permission/shell-scope.ts`、`packages/opencorvus/src/tool/bash.ts`。

## 验证计划

1. 新增聚焦正向契约与端到端测试 `packages/opencorvus/test/harness-convergence-intuitiveness-overhaul.test.ts`：
   - Pillar 1：验证单步 `SessionProcessor.process` + 跨步 `Message.toModelMessages` 真实生产路径；
   - Pillar 2：验证 `deferCommit: true` 在未准入前不产生事件行，调用 `commit()` 后精确写入 1 条 `observation_micro_compaction`；并验证 `SessionLoop` 预准入转全量压缩时零幽灵事件落库；
   - Pillar 3：验证 `createHarnessLiveEventStream` 与真实 `SessionHarnessDriver.open(id).stream(...)` 在实时 LLM 流式会话（本地 HTTP/SSE Mock Provider + 真实 SQLite + `SessionPrompt.prompt`）中依次捕获 `text_delta`、`tool_progress`、`status` 与已提交 `event`，并在 `stopWhenIdle` 时干净退出；
   - Pillar 4：验证 `SessionCompaction` 非同前缀路径向 `processor.process` 传入 `systemPrecomposed: true` 且 `system[0]` 已包含与预算阶段一致的请求语言指令；
   - Pillar 5：验证 `Plugin.activeRuntimeProfile()` 返回当前实例 `ExtensionHost.profile` 与 `Plugin.openHarnessPort(sessionID)` 真实经由 `ExtensionHost.getService("builtin:harness-protocol")` 打开端口；
   - Pillar 6A/6B/6C：验证任意自定义 `selfCommittedCompletion: true` 工具的 CAS 重放幂等（不依赖 `capability_search` 名字）；验证 `preferredPrimaryEditToolForModel` 支持显式 `options.preferred_edit_tool`、`family` 及 `gpt-7` / `o5`；验证 `shellCommandAnalysis` 提取 POSIX & PowerShell 写重定向目标且 `BashTool` 在降级沙箱下阻断 `> .env` / `> ../outside.txt` / `Set-Content -Path .env` 并放行工作区内普通文件写入。
2. 回归运行所有受影响测试集。
3. 运行全套静态与架构门禁：`bun run typecheck`、`bun run check:architecture-index`、`bun run check:package-topology`、`bun run api:routes-check`、`bun run docs:check`、`bun run check:dead-code`、`bun run check:module-topology -- --index`。

## 验证结果与交付记录

- **新增正向契约与真实 HTTP/SQLite/SSE 端到端测试**：
  - `bun test --cwd packages/opencorvus --timeout 60000 test/harness-convergence-intuitiveness-overhaul.test.ts`：**8 pass / 0 fail**（72 个断言，36.90s），覆盖：
    - Pillar 1：单步 `SessionProcessor.process` + 跨步 SQLite `Message.toModelMessages` 续轮、保留助手消息跨步 `stepKey` 唯一性（修复 `stepKey` 碰撞导致 Task-root 助手误触发同一步重复截断的生产根因）、投机读取取消监听器即时清理；
    - Pillar 2：`SessionObservationMicroCompactor.applyToMessages({ deferCommit: true })` 预准入零写入与幂等 `commit()` 单次落库；
    - Pillar 3 & Pillar 5：`createHarnessLiveEventStream` 协议单测 + 真实本地 HTTP/SSE Provider + SQLite + `Plugin.openHarnessPort(session.id).stream()` 端到端验证（实时捕获 `text_delta`、`tool_progress`、`status` 与已提交 `event`）；
    - Pillar 4：`SessionCompaction` 非同前缀路径经 `assembleRequestSystemPrompt` 单次装配并传 `systemPrecomposed: true`；
    - Pillar 5：`Plugin.activeRuntimeProfile()` 锁定活跃 `ExtensionHost.profile` 与 `Plugin.openHarnessPort` 对 `agentLoop: false` 档案的显式拒绝；
    - Pillar 6A/6B/6C：自定义非 `capability_search` 工具的通用 `selfCommittedCompletion` CAS 重放幂等；`preferredPrimaryEditToolForModel` 显式选项覆写、`family` 读取与 `gpt-7`/`gpt-10`/`o5` 前向版本支持；POSIX 与 PowerShell AST `fileWriteRedirectTargets` 提取及 Windows 降级沙箱下 `BashTool` 对 `> .env`、`> ../outside-escape.txt` 抛出 `SandboxWriteDeniedError` 同时放行工作区内普通重定向写入。
- **全量受影响回归测试集**：
  - `test/session-repeated-tool-call-loop.test.ts`：**27 pass / 0 fail**
  - `test/sota-wave3-harness-ergonomics-p0.test.ts`：**4 pass / 0 fail**
  - `test/capability/capability-search-processor-idempotency.test.ts`（含跨进程重放）：**1 pass / 0 fail**
  - `test/sota-wave2-thinking-microcompaction-ast-worktree-lsp-eval.test.ts`：**7 pass / 0 fail**
  - `test/session/on-demand-snapshot.test.ts`：**4 pass / 0 fail**
  - `test/harness-round8-llmapi-exa-attachment-skill-pipeline-budget.test.ts`：**6 pass / 0 fail**
  - `test/sota-wave4-streaming-reads-profiles-calendar.test.ts`：**6 pass / 0 fail**（81 个断言）
  - `test/compaction-integrity.test.ts`、`test/harness-deep-hardening.test.ts`、`test/harness-logic-coherence-and-subtraction.test.ts`、`test/sota-harness-p0-p1-overhaul.test.ts`、`test/sota-harness-unified-shell-ptc-escalation.test.ts`、`test/capability/reveal-owner.test.ts`、`test/runtime/extension-host.test.ts`：**64 pass / 0 fail**（合并同批共 69 + 6 全部通过）。
- **静态检查与架构门禁**：
  - `bun run typecheck`：**通过**（`check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:expert-squad-types`、Turbo 8/8 包全绿）。
  - `bun run check:module-topology`：**通过**（1208 modules, 6558 runtime edges, 10 clean imports passed）。
  - `bun run check:package-topology`：**通过**（10 workspace packages, zero cycle）。
  - `bun run check:architecture-index`：**通过**（20 current documents indexed, every link live）。
  - `bun run api:routes-check`：**通过**（6 rules clean across 37 files）。
  - `bun run docs:check`：**通过**（368 ops, 27 groups）。
  - `bun run check:dead-code`：**通过**（knip exit 0）。

