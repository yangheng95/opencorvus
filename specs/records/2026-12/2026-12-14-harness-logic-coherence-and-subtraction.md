# Harness 逻辑一致性治理、减法收敛与第二轮深度审计方案

## Recall

### 1. 用户原始要求

1. 对比 DeepSeek Harness（`dsh`）、OpenAI Codex（`codex-rs`）与 Claude Code 等主流 Harness，定位当前 OpenCorvus Harness 中奇怪、不符合直觉、需要改进的设计。
2. 基于已分析的问题，落盘实施方案并完成代码实现与端到端测试验证。
3. 在实施与端到端验证通过后，继续排查 Harness 其余子系统中存在的反科学、不合逻辑、过度抽象等问题，给出有代码行号证据的第二轮审计结论。

### 2. 验收指标

1. **Pillar 1（微压缩解耦）**：`SessionObservationMicroCompactor` 脱离 Git 快照谓词 `isWorkspaceReadOnlyBuiltin`，使用专用资格谓词覆盖 `bash`、`process`、Model Context Protocol（MCP，模型上下文协议）工具、`run_script({ allow_mutations: true })`、文件变更工具、浏览器/桌面工具等大体积冷工具输出，同时严格保护控制指令/技能/上下文元数据/MCP App 工具结果。
2. **Pillar 2（宿主网络工具补齐沙箱出口约束）**：`Sandbox` 新增 `networkSource: "explicit" | "default"`、`SandboxNetworkDeniedError` 与 `Sandbox.assertNetworkUrlAllowed`，并在 `webfetch`（含重定向后最终 URL）与 `exaMcpCall`（`websearch` + `external_code_search`）强制校验显式沙箱网络策略（`security_preset: "read-only" | "auto"`、`sandbox.mode: "read-only" | "workspace-write"`、`sandbox.allow_network: false`、`sandbox.allowed_domains`、`OPENCORVUS_SANDBOX_*`），消除宿主机联网工具绕过沙箱出口策略的漏洞；保持默认未配置场景下宿主机 Web 工具开箱可用且不破坏三轴正交契约。
3. **Pillar 3（`HarnessProtocol` 契约诚实化与异步提交）**：移除 `HarnessOpSchema` 中 `user_turn` 被静默丢弃的死字段 `system`；新增 `wait?: boolean`（默认 `true`），`wait: false` 同步校验并持久化用户消息后异步启动 Turn，并在 `isBusy()` 与唤醒流中无竞态衔接，供流式消费方直接配合 `port.events({ afterSeq, follow: true, stopWhenIdle: true })` 使用。
4. **Pillar 4（`InstructionPrompt` 路径与重试正确性）**：修复 `resolve()` 的 `startsWith` 兄弟目录前缀越界与 Windows 盘符大小写问题；统一 `systemPaths()` 为从项目根到当前目录（root -> cwd）的规范目录级联顺序；在 `SessionProcessor` 流式重试回滚（`cleanupAttemptBeforeRetry`）时调用 `InstructionPrompt.clear(assistantMessage.id)` 防止子目录 `AGENTS.md` 丢失。
5. **Pillar 5（工具并发波次显式化与 Phase-1 投机执行防副作用泄漏）**：在 `executeCollectedToolCalls` 中按 `toolExecutionModeOf` 显式切分并行读波次与串行写/独占控制波次，消除仅靠 `WeakMap` 闭包兜底的脆弱性；在 `SessionProcessor` Phase-1 投机只读执行前检查外部 `tool.execute.before` / 声明式 `PreToolUse` Hook 以及重复调用 `soft_warn` 跳过条件，防止 Hook 提前触发与重试双触发。
6. **Pillar 6（消除 `tool/bash.ts` 重复 WASM 解析器并支持 PowerShell）**：移除 `tool/bash.ts` 中重复的 `web-tree-sitter` / `tree-sitter-bash` WebAssembly（WASM）加载逻辑，复用 `permission/shell-scope.ts` 的 `shellCommandAnalysis` 单一事实源，同时覆盖 POSIX `cd` 与 PowerShell `Set-Location`/`sl`/`chdir` 目录校验及开发服务器检测，且对已授权动态语法安全降级不误抛解析异常。
7. **Pillar 7（`RuntimeProfile` 独立特性门禁与同步多运行时上下文并存）**：修复 `project/bootstrap.ts` 因 `if (!profile.features.taskControlPlane) return` 提前返回导致 `fileWatcher` / `vcs` / `backgroundGC` / `memoryOrganizer` / `terminalProfile` / `channelSupervisor` 无法在非 Task 控制面 Profile 中按各自开关独立挂载的问题；修复 `SessionProcessor` 跨午夜日历更新与技能目录更新在同一步工具完成时互斥丢弃后者的缺陷。
8. **验证门槛**：
   - 新增聚焦正向行为测试（禁止任何负向断言测试）。
   - 相关既有测试套件全部通过。
   - 端到端测试覆盖真实 HTTP Server / 真实 `SessionHarnessDriver`（含 `wait: false` + 实时事件流）/ 真实 `BashTool` / 真实 `WebFetchTool` 沙箱拦截与放行 / 真实子目录 `AGENTS.md` 加载 / 真实冷 `bash` 输出微压缩 / 真实 SQLite 持久化。
   - 仓库检查器全部通过：`bun run typecheck`、`bun run check:module-topology`、`bun run check:package-topology`、`bun run check:architecture-index`、`bun run api:routes-check`。
9. **第二轮深度审计**：审计 `session/compaction.ts`、`session/message.ts`、`session/inbox.ts`、`hooks/index.ts`、`memory/*`、`llm/*`、`agent/runner.ts`、`orchestrator/agent.ts` 等尚未深查的 Harness 子系统，输出带精确文件与行号证据的问题清单。

### 3. 硬约束

- 遵守根目录 [AGENTS.md](../../../AGENTS.md) 全部规范：单一事实源、无 fallback/兼容层/影子状态、流式 LLM 交互、非 UI 仅写正向行为测试、不得改动工作区中已有的无关未提交变更、完成后独立提交并拉取合并远端自动推送。
- 不得破坏 `check:module-topology` 规定的 `runtime/*` 无业务域依赖约束（`runtime/harness-protocol.ts` 不得导入 `session/*`、`runtime/tool-pipeline.ts` 与 `runtime/extension-host.ts` 不得导入 `agent/*` / `orchestrator/*` / `engine/*` 等）。
- 不得破坏 [05-config.md](../../current/architecture/05-config.md) 与 [security-permission.md](../../current/architecture/security-permission.md) 的三轴正交不变量（`Sandbox.resolvePolicy` 不读取 `permission_mode`；`require_escalated` 在默认 `workspace-write` 下依然触发审批暂停，符合 Wave 3 P0-3 契约）。

### 4. 已读资料与全仓搜索结果

- **架构文档**：`specs/current/architecture/03-control.md`、`04-extensions.md`、`05-config.md`、`security-permission.md`、`task-control-plane.md`。
- **核心源码**：
  - `packages/opencorvus/src/session/observation-micro-compaction.ts`
  - `packages/opencorvus/src/session/tool-context-pruning.ts`
  - `packages/opencorvus/src/session/instruction.ts`
  - `packages/opencorvus/src/session/processor.ts`
  - `packages/opencorvus/src/session/runtime-context.ts`
  - `packages/opencorvus/src/session/harness-driver.ts`
  - `packages/opencorvus/src/session/message.ts`
  - `packages/opencorvus/src/session/wake-hub.ts`
  - `packages/opencorvus/src/runtime/harness-protocol.ts`
  - `packages/opencorvus/src/runtime/tool-pipeline.ts`
  - `packages/opencorvus/src/runtime/extension-host.ts`
  - `packages/opencorvus/src/sandbox/index.ts`、`sandbox/network-proxy.ts`
  - `packages/opencorvus/src/tool/webfetch.ts`、`tool/exa-mcp.ts`、`tool/websearch-service.ts`、`tool/bash.ts`、`tool/execution-mode.ts`
  - `packages/opencorvus/src/permission/shell-scope.ts`、`permission/authority.ts`、`permission/invocation.ts`
  - `packages/opencorvus/src/plugin/index.ts`、`hooks/index.ts`、`hooks/runtime.ts`
  - `packages/opencorvus/src/project/bootstrap.ts`
  - `packages/opencorvus/src/util/filesystem.ts`
  - `packages/transport-protocol/src/index.ts`
- **全仓搜索**：
  - 检索 `SessionHarnessDriver` / `HarnessOpSchema` / `user_turn` 全部调用点（`cli/cmd/session.ts`、`server/routes/session.ts`、`server/routes/permission.ts`、`plugin/index.ts` 及 6 个测试文件），确认没有任何生产或测试代码依赖 `user_turn.system`。
  - 检索 `Sandbox.resolvePolicy` 全部测试断言（`harness-p0-p1-modernization.test.ts`、`three-axis-policy-decoupling.test.ts`、`sota-harness-batch-sandbox-profile.test.ts`、`sota-wave3-harness-ergonomics-p0.test.ts`），确认均为字段属性或 `toMatchObject` 断言，新增 `networkSource` 零破坏。
  - 检索 `RUNTIME_CONTEXT_METADATA_KEY` 与 `kind: "context"` 全仓引用，确认 SQL 查询仅抽取 `$.metadata.runtime_context.kind = 'calendar'`，历史消息技能读取走 `SessionRuntimeContext.latestVisibleSkillCatalogFromMessages`。
  - 查阅 `packages/opencorvus/test/sota-wave3-harness-ergonomics-p0.test.ts` 第 339-399 行，确认默认 `workspace-write` 下 `require_escalated` 暂停审批是 Wave 3 P0-3 明确合同，因此排除修改 `requiresExplicitSandboxEscalationApproval`。

---

## 问题深度与影响面分析

### Pillar 1：观察微压缩误复用 Git 快照只读谓词

- **可观察现象**：`bash`、`process`、MCP 工具、`run_script({ allow_mutations: true })`、`edit`/`write`/`apply_patch`、浏览器/桌面观察工具产生的大体积冷输出永远不会被 `SessionObservationMicroCompactor` 折叠，长会话仍被陈旧终端输出快速撑爆上下文触发昂贵的整段 LLM Compaction。
- **直接触发点**：`packages/opencorvus/src/session/observation-micro-compaction.ts:41-44, 250` 直接以 `isWorkspaceReadOnlyBuiltin(part.tool, part.state.input)` 判定工具结果是否可微压缩。
- **控制/数据流根因**：`isWorkspaceReadOnlyBuiltin` 的语义是“执行前是否跳过 Git 快照”，与“完成后旧输出是否属于可折叠的瞬态观察”是两个完全不同的维度。将两个概念合二为一导致所有非只读内置工具与全部 MCP/扩展工具被无条件排除在微压缩之外。
- **旧路径未根治原因**：Wave 2 引入微压缩时为了保守避免折叠带控制语义的工具，直接复用了已有的 `isWorkspaceReadOnlyBuiltin` 辅助函数，未建立独立的观察可折叠资格分类。
- **影响面**：
  - 定义与调用点：`session/observation-micro-compaction.ts`（独立出口，调用方在 `session/loop.ts`）。
  - 公共契约：保持 KV Cache 前缀安全与水位线/冷却尾保护契约不变；保护非瞬态控制/指令/发现类工具（`skill`、`mission_skill`、`todo`、`capability_search`、`question`、`create_continuous_goal`、`get_continuous_goal`、`update_continuous_goal`、`mission_state`、`memory`、`request_orchestrator_decision`、`wait`、`panel_complete_mission`、`panel_block_mission`），以及 `metadata.origin === "mcp-app"`、携带 `RUNTIME_CONTEXT_METADATA_KEY`、`CAPABILITY_REVEAL_RECEIPT_METADATA_KEY` 或 `toolResultControl(metadata)` 的工具结果。
  - 测试与风险：现有 `sota-wave2-thinking-microcompaction-ast-worktree-lsp-eval.test.ts` 测试 `read` / `glob` 折叠；需确保 `read` / `glob` 行为完全保持且新增 `bash` / MCP / `process` 冷输出折叠正向测试。

### Pillar 2：宿主机内置联网工具绕过沙箱网络策略

- **可观察现象**：用户配置 `security_preset: "read-only"` / `"auto"`、`sandbox.mode: "read-only"` / `"workspace-write"`、`sandbox.allow_network: false` 或 `sandbox.allowed_domains: ["docs.example.com"]` 后，`bash` 的 `curl`/`fetch` 被 OS 沙箱或零白名单网络代理返回 `403 Forbidden` 拦死，但模型调用 `webfetch`、`websearch` 或 `external_code_search` 却能直接从宿主机访问公网任意域名。
- **直接触发点**：`tool/webfetch.ts:80-147` 与 `tool/exa-mcp.ts:143-190` 仅校验了 Task 胶囊网络能力（`assertTaskNetworkCapability`），从未读取或校验 `Sandbox.resolvePolicy`。
- **根因**：网络出口隔离只绑定在 `bash` 子进程包装与本地代理注入路径上，没有提升为所有宿主机出站工具共享的 `Sandbox.assertNetworkUrlAllowed` 单一边界。
- **旧路径未根治原因**：`Sandbox` 模块只提供了文件写边界 `assertFileWriteAllowed` 与子进程代理 `startSandboxNetworkProxy`，缺少供宿主机 HTTP 客户端直接复用的 URL 出口断言原语与 `networkSource` 显式来源标记。
- **影响面**：
  - 定义与调用点：`sandbox/index.ts` 新增 `networkSource`、`SandboxNetworkDeniedError`、`assertNetworkUrlAllowed`；`tool/webfetch.ts`（请求前 + 重定向后最终 `response.url`）与 `tool/exa-mcp.ts`（`websearch` 与 `external_code_search` 共同入口）调用该断言。
  - 边界取舍：未显式配置任何沙箱/预设/环境变量时（`modeSource === "default" && networkSource === "default" && allowedDomains.length === 0`），宿主机 Web 工具维持默认放行以保证开箱可用和现有 `webfetch` 单元测试契约；一旦存在显式沙箱模式、安全预设、网络开关或域名白名单，所有宿主机联网工具与子进程沙箱保持同一事实源；允许白名单精确匹配主机（如显式写入 `"127.0.0.1"` 时可用于本地测试），通配符模式仍禁止私网/回环地址以防 SSRF（Server-Side Request Forgery，服务端请求伪造）。
  - 排除项：`permission/authority.ts` 的 `requiresExplicitSandboxEscalationApproval` 经核对为 Wave 3 P0-3 明确合同，不在本柱修改范围内。

### Pillar 3：`HarnessProtocol` 死字段与同步阻塞式 `user_turn`

- **可观察现象**：
  1. `HarnessOpSchema` 在 `user_turn` 分支声明了 `system: z.array(z.string()).optional()`，调用方传入后被 `SessionHarnessDriver` 静默丢弃（`SessionPrompt.PromptInput` 根本不存在 `system` 字段）。
  2. `SessionHarnessDriver.submit({ type: "user_turn" })` 永远阻塞等待整轮 `SessionPrompt.prompt(...)` 完成才返回回执，与 Codex 双向 `Op`/`Event` 协议“立即提交 + 实时订阅事件流”的定位冲突。
- **直接触发点**：`runtime/harness-protocol.ts:42`、`session/harness-driver.ts:51-88`。
- **根因**：早期协议草案残留未接线的 `system` 字段，且 `user_turn` 未提供 `wait?: boolean`（类似 `compact.wait`）控制同步/异步返回。
- **影响面**：
  - 删除 `user_turn.system` 死字段；新增 `wait: z.boolean().optional()`（默认 `true`，保持所有现有 HTTP 同步路由与测试语义不变）。
  - 当 `wait === false`（且 `noReply !== true`）时：先通过 `SessionPrompt.prompt({ ...input, noReply: true })` 原子完成输入校验、附件落盘、用户消息持久化与 `user_message` 事件写入，在返回回执前递增进程内活跃异步 Turn 计数（确保 `isBusy()` 立即可见且 `events({ follow: true, stopWhenIdle: true })` 无竞态提前退出），再异步启动 `SessionPrompt.loop({ sessionID, reply_to_message_id })`，结束时递减计数并通知唤醒监听器。

### Pillar 4：`InstructionPrompt` 路径 containment Bug、顺序不一致与重试丢失

- **可观察现象**：
  1. `resolve()` 第 303 行使用 `while (current.startsWith(root) && current !== root)`：若项目根是 `/workspace/app`，读取 `/workspace/app-other/file.ts` 会被误判为项目内目录并向上扫描到 `/workspace/app-other`；在 Windows 上若 `current` 与 `root` 盘符大小写不同（`d:\` vs `D:\`），`startsWith` 误判为 `false` 导致子目录 `AGENTS.md` 完全不加载。
  2. `systemPaths()` 第 133-139 行外层遍历文件名（先扫全祖先 `AGENTS.md`，再扫 `AGENT.md`，再扫 `CLAUDE.md`），且 `findUp` 返回的是由近到远（cwd -> root），导致指令优先级和去重顺序不符合“从项目根到当前目录逐级覆盖”的直觉。
  3. Phase-1 投机 `read` 期间 `InstructionPrompt.resolve` 将子目录 `AGENTS.md` 写入 `claim` 集合；若该流式尝试发生可重试错误触发 `cleanupAttemptBeforeRetry`，`InstructionPrompt.clear(assistantMessage.id)` 未被调用，导致重试后的 `read` 认为该子目录指令已加载而将其静默跳过。
- **直接触发点**：`session/instruction.ts:133-140, 303`、`session/processor.ts:1254`。
- **影响面**：
  - `resolve()` 改用 `Filesystem.contains(root, current)` + `Filesystem.normalizeForCompare(current) !== Filesystem.normalizeForCompare(root)`。
  - `systemPaths()` 改为按目录自根至当前目录（root -> cwd）逐层收集，每层按 `FILES` 优先级选择首个命中的指令文件，保持单源且确定顺序。
  - `cleanupAttemptBeforeRetry` 在中止投机执行后调用 `InstructionPrompt.clear(input.assistantMessage.id)`（仅在允许回滚/未进入持久化工具执行阶段时清除，不影响已落盘历史）。

### Pillar 5：工具并发调度依赖脆弱 `WeakMap` 与 Phase-1 投机 Hook/重复保护缺口

- **可观察现象**：
  1. `executeCollectedToolCalls` 将所有非 `after_siblings` 工具全部投入同一个 `Promise.allSettled`，写工具串行与读-写互斥完全依赖上游 `surface-resolver.ts` 通过 `WeakMap` 挂载的锁闭包；任何直接构造 `ToolSet` 调用 `executeCollectedToolCalls` 的路径（或未包锁的工具定义）都会并发执行标记为 `serialized` / `turn_control_exclusive` 的工具。
  2. `SessionProcessor` Phase-1 投机只读执行仅检查了 `wouldReachRepeatHardBreaker`（忽略 `skipOnSoftWarn` / `liveProcessPoll` 软跳过），且未检查是否存在外部 `tool.execute.before` JS 插件或声明式 `PreToolUse` Hook，导致存在外部 Hook 时 Hook 在流未结束前提前执行，且流重试时被重复触发。
- **直接触发点**：`runtime/tool-pipeline.ts:274-285`、`session/processor.ts:233-269, 1779-1816`。
- **影响面**：
  - `executeCollectedToolCalls` 根据 `toolExecutionModeOf(definition, call.input)` 将 `admitted` 显式划分为有序执行波次：连续 `"ordinary"` 工具合并为并行波次；遇到 `"serialized"` 或 `"turn_control_exclusive"` 时切分为单元素串行波次，按 provider 输出顺序逐波次 `await`（保持与 `afterSiblings` 顺序一致，读波次仍完全并行）。
  - `ExtensionHostInstance` 新增 `hasExternalHooks(eventName, ignoredExtensionIDs?)`；`hooks/runtime.ts` 新增 `hasRuntimeDeclarativeHooksForEvent(eventName, toolName?)`；`Plugin` 新增 `hasToolExecuteBeforeHooks(toolName)`；`SessionProcessor` Phase-1 在启动投机执行前检查无外部 `tool.execute.before` / `PreToolUse` Hook 且 `wouldSkipOrBreakRepeatCall(...) === false`。

### Pillar 6：`tool/bash.ts` 重复 `tree-sitter-bash` WASM 加载与 Windows PowerShell 误解析

- **可观察现象**：`tool/bash.ts` 与 `permission/shell-scope.ts` 各自初始化一套 `web-tree-sitter` + `tree-sitter-bash` WASM 实例，且 `tool/bash.ts:414` 在 Windows 上无条件把 PowerShell 命令送进 `tree-sitter-bash` 解析，无法识别 `Set-Location`/`sl`/`chdir` 跨目录跳转，也可能被 PowerShell 语法触发误报。
- **直接触发点**：`packages/opencorvus/src/tool/bash.ts:151-177, 414-453`。
- **影响面**：删除 `tool/bash.ts` 重复的 WASM 加载器与未使用导入，改为调用 `shellCommandAnalysis(params.command, { shell })`（单一事实源）；同时检查 POSIX `cd` 与 PowerShell `set-location` / `sl` / `chdir` 静态目标目录及 `isFrontendDevServerCommandTokens`；当已通过权限授权的动态命令无法做静态 AST 解析时安全降级为空调用列表，不阻断合法执行。

### Pillar 7：`RuntimeProfile` 独立特性门禁与同步多运行时上下文并存

- **可观察现象**：
  1. `project/bootstrap.ts:79` 在 `if (!profile.features.taskControlPlane) return` 处直接返回，导致基于 `cli-minimal` 组合出来的自定义 Profile 即使显式开启 `vcs: true`、`fileWatcher: true`、`backgroundGC: true`、`memoryOrganizer: true`、`terminalProfile: true`、`channelSupervisor: true`，这些独立子系统也全部被跳过。
  2. `session/processor.ts:2324` 写有 `if (!skillCatalogRecordedThisStep && !recordedCalendar && input.resolvePendingSkillCatalogUpdate)`，当单工具步骤恰好同时跨午夜且技能目录发生变化时，技能目录更新会被静默跳过。
- **直接触发点**：`project/bootstrap.ts:79-262`、`session/processor.ts:2308-2337`、`session/runtime-context.ts:184-188, 470-550`。
- **影响面**：
  - `project/bootstrap.ts` 将不依赖 Task Control Plane 的独立子系统（`studio:file-watcher`、`studio:vcs`、`studio:project-gc`、`studio:worktree-gc`、`studio:memory-organizer`、`studio:terminal-profile`、`studio:channel-supervisor`）提取为按各自 `profile.features.<flag>` 独立挂载的逻辑，在 `if (!profile.features.taskControlPlane)` 分支中同样执行；当 `cli-minimal`（这些开关全为 `false`）运行时，保持零动态导入与零额外后台守护进程。
  - `session/runtime-context.ts` 新增 `attachToolRuntimeContextMetadata` 与 `readAllMetadata`（在已有 `runtime_context` 槽位被占用时将附加记录写入 `runtime_context_updates` 数组，同时保留 `calendar` 始终占据 `runtime_context` 主槽位以 100% 兼容 SQL `json_extract` 查询），`latestVisibleSkillCatalogFromMessages` 与 `announcedSkillNamesFromMessages` 读取 `readAllMetadata`，`SessionProcessor` 去除 `&& !recordedCalendar` 互斥条件，使两者在同一步完整落盘并对 UI、模型和压缩同时可见。

---

## 实施步骤

1. 更新 `specs/README.md`、`specs/records/2026-12/README.md` 与受影响架构文档（`specs/current/architecture/security-permission.md`、`05-config.md`）。
2. 实施 Pillar 1：`packages/opencorvus/src/session/observation-micro-compaction.ts`。
3. 实施 Pillar 2：`packages/opencorvus/src/sandbox/index.ts`、`tool/webfetch.ts`、`tool/exa-mcp.ts`。
4. 实施 Pillar 3：`packages/opencorvus/src/runtime/harness-protocol.ts`、`session/harness-driver.ts`。
5. 实施 Pillar 4：`packages/opencorvus/src/session/instruction.ts`、`session/processor.ts`。
6. 实施 Pillar 5：`packages/opencorvus/src/runtime/tool-pipeline.ts`、`runtime/extension-host.ts`、`hooks/runtime.ts`、`plugin/index.ts`、`session/processor.ts`。
7. 实施 Pillar 6：`packages/opencorvus/src/tool/bash.ts`。
8. 实施 Pillar 7：`packages/opencorvus/src/project/bootstrap.ts`、`session/runtime-context.ts`、`session/processor.ts`。
9. 编写聚焦正向测试 `packages/opencorvus/test/harness-logic-coherence-and-subtraction.test.ts`（含单测与真实 HTTP/SQLite/Tool/SessionHarnessDriver 端到端链路），运行受影响测试套件与仓库静态/拓扑/架构检查器。
10. 执行第二轮 Harness 深度审计并将证据补录到本文档附录。

---

## 验证结果与第二轮深度审计记录

### 一、测试、端到端与仓库检查实测证据

1. **新增七支柱聚焦正向测试**（`packages/opencorvus/test/harness-logic-coherence-and-subtraction.test.ts`）：
   - `bun test --cwd packages/opencorvus test/harness-logic-coherence-and-subtraction.test.ts`：**7 pass / 0 fail / 88 expect() calls**（覆盖冷 `bash`/MCP 微压缩、宿主机 `webfetch`/`exaMcpCall` 沙箱拦截与重定向校验、`HarnessOpSchema` 严格校验与 `SessionHarnessDriver(wait: false)` 真实 SSE 多步流式工具端到端、`InstructionPrompt` 精确目录包含与嵌套 `Instance.project.worktree` 根到当前目录级联排序、无 `WeakMap` 锁的显式读写波次并发调度与 `ExtensionHost.hasHook`、共享 `shellCommandAnalysis` 下 `BashTool` 静态与动态语法执行、以及非 `taskControlPlane` 组合 Profile 独立挂载 `studio:vcs` 与同 ToolPart 同步记录日历+技能目录更新）。
2. **受影响既有回归测试套件**（10 个测试文件，共 57 个测试用例）：
   - `sota-wave2-thinking-microcompaction-ast-worktree-lsp-eval.test.ts`、`sota-wave3-harness-ergonomics-p0.test.ts`、`sota-wave4-streaming-reads-profiles-calendar.test.ts`、`sota-harness-unified-shell-ptc-escalation.test.ts`、`sota-harness-batch-sandbox-profile.test.ts`、`harness-convergence-subtraction.test.ts`、`harness-parity-defects-remediation.test.ts`（`--timeout 30000`）、`security/three-axis-policy-decoupling.test.ts`、`session/runtime-context-persistence.test.ts`、`tool/webfetch-body.test.ts`：**全部通过（57/57 pass，合计与新增测试共 64/64 pass）**。
3. **真实 HTTP Server + SQLite + SSE 多步端到端验证**：
   - 独立隔离环境启动真实 `Server.listen({ port: 0, hostname: "127.0.0.1" })`，经真实 HTTP `POST /session` 创建会话，经 `SessionHarnessDriver.open(id).submit({ type: "user_turn", wait: false })` 提交异步 Turn 并订阅 `port.events({ afterSeq, follow: true, stopWhenIdle: true })`，完整流式接收 16 条单调 `HarnessEvent`（覆盖 `user_input`、`assistant_turn`、`session_control`、`tool_call`、`tool_result`、`permission_decision` 全部 6 类），驱动真实 3 步工具回环（Step 1 `read` 命中子目录 `modules/billing/AGENTS.md` + `bash` 共享 AST 执行；Step 2 `webfetch` 命中 `sandbox.allow_network: false` 返回 `SANDBOX_NETWORK_DENIED`；Step 3 模型总结收敛），并经真实 HTTP `GET /session/:id/message` 读回持久化 4 条消息。
4. **全仓静态、拓扑与路由检查**：
   - `bun run check:architecture-index`：通过（20 篇当前架构文档全部索引有效）。
   - `bun run check:package-topology`：通过（10 个工作区包无环且与 `bun.lock` 对齐）。
   - `bun run api:routes-check`：通过（37 个路由文件 6 项规则干净）。
   - `bun run typecheck`：通过（含 `check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:expert-squad-types` 与 8/8 Turbo 包类型检查）。
   - `bun run check:module-topology -- --index`：提交前对暂存区执行并验证通过。

---

### 二、第二轮 Harness 深度审计结论（反科学 / 不合逻辑 / 过度抽象）

1. **微压缩 `systemTokens` 估算漏算核心系统提示词导致水位线系统性偏晚（反科学）**
   - 位置：`packages/opencorvus/src/session/loop.ts:1226-1254`
   - 事实：`SessionObservationMicroCompactor.applyToMessages` 在 `assembleRequestSystemPrompt` 之前调用，`systemTokens` 仅估算了调用方附加块 `initialSystem`，漏掉了 `SystemPrompt.provider()` + `agent.prompt` + `capabilityGuidance` + `VERIFICATION_DISCIPLINE` + `observableWorkNarrative`（通常 4k–10k+ tokens），使 68% 微压缩水位线显著滞后。
2. **`vendor-messages.ts` 的 `TERMINAL_NORMALIZERS` 互斥短路跳过 `interleavedReasoning`（反科学）**
   - 位置：`packages/opencorvus/src/provider/vendor-messages.ts:249-287`
   - 事实：工具调用 ID 清洗（`claude-tool-ids` / `mistral-tool-ids-and-seq`）与交错思维链提取（`interleaved-reasoning`）是正交变换，却放在同一首次命中即返回的 `TERMINAL_NORMALIZERS` 数组中，导致通过 OpenAI-compatible 网关使用带 `reasoning_content` 的 Claude/Mistral 模型时永远跳过 `interleavedReasoning`。
3. **`ProviderTransform.applyCaching` 在动态尾折入场景下将 `cache_control` 错打在易变尾消息上（反科学）**
   - 位置：`packages/opencorvus/src/provider/transform.ts:360-390, 392-451, 633-644`
   - 事实：当 `relocateVolatileSystemToTail` 将动态系统块折入 `conversation[-1]` 后，`applyCaching` 仍给 `conversation[-1]` 写入 `cache_control: { type: "ephemeral" }`；下一步历史还原不含该临时 `<system-reminder>`，导致该断点必然失配并白付 Cache Write 成本。
4. **5 套重叠记忆/计划系统与无写入方的只读死表 `task_plan`（不合逻辑 / 债务）**
   - 位置：`packages/opencorvus/src/memory/task-plan.ts:6-11, 57-96`、`session/compaction.ts:1088`、`memory/injection.ts:80-128, 189-248`、`memory/index.ts`、`memory/project-memory.ts`、`memory/project-memory-organizer.ts`、`memory/session-memory.ts`、`session/todo-store.ts`
   - 事实：`TaskPlan` 全仓已无任何写入方，却仍保留 `task_plan` 表、3 个索引、`/experimental/task-plan` 路由，且每次 Compaction 仍查询它；同时 `MemoryInjection.systemPromptSection` 在 `Project MEMORY.MD` 为空时仍向 `system[0]` 注入约 500+ Token 的 `PROJECT_MEMORY_AUTHORITY` + `MEMORY_RECALL_INSTRUCTION` 固定上下文税。
5. **嵌套双 ReAct 循环：`SessionProcessor` 保留生产路径永不执行的内层多步 `while (true)`（过度抽象）**
   - 位置：`packages/opencorvus/src/session/processor.ts:1415, 2492-2505`、`packages/opencorvus/src/runtime/tool-pipeline.ts:376-481`、`packages/opencorvus/src/session/loop.ts:1286-1308`
   - 事实：所有生产调用方均只执行 1 步（`SessionLoop` 传 `stopWhen: undefined` 立即 `break`，`SessionCompaction` 传 `isStepCount(1)` 立即 `break`），真实多步循环由外层 `AgentLoop.runTurnCycle` 承担，导致 `processor.ts`（2,672+ 行）与 `buildFollowUpToolStepMessages` 承担了无生产意义的嵌套循环复杂度。
6. **单体巨石文件 + 17 回调 `AgentLoop` Adapter 乒乓（过度抽象）**
   - 位置：`packages/opencorvus/src/runtime/agent-loop.ts:272-300, 856-948`、`packages/opencorvus/src/runtime/turn-budget.ts`（537 行）、`packages/opencorvus/src/session/loop.ts`（2,479+ 行）、`session/index.ts`（2,990+ 行）
   - 事实：`PreparedTurnStep`（12 个回调）+ `TurnCycleAdapter`（5 个钩子）把线性 Turn 状态机切碎在 5 层之间并通过可变闭包（`cachedAssembledSystem`、`admitTurn`）共享状态，代码总量反而高于直接线性实现。
7. **`experimental.chat.system.transform` 钩子修改 `system[0]` 时与 `SystemPrompt.recordActivePrefix` / `AgentTrace` 漂移（不合逻辑）**
   - 位置：`packages/opencorvus/src/session/loop.ts:1255-1262, 1296`、`packages/opencorvus/src/session/llm.ts:217-228, 373-376`
   - 事实：`recordActivePrefix` 在 `LLM.prepare` 触发 `experimental.chat.system.transform` 之前记录 `system[0]`，若插件修改了 `system[0]`，后续 Same-Prefix Compaction 复用的前缀将与真实对话流失配。
8. **进程/实例关闭态缺乏统一排空栅栏导致销毁后重建 `Instance` 与 SQLite 连接（隐患）**
   - 位置：本次真实 HTTP Server E2E 关闭日志实测暴露；相关组件 `packages/opencorvus/src/project/instance.ts`、`packages/opencorvus/src/memory/project-memory-organizer.ts:490-540`、`packages/opencorvus/src/server/server.ts`
   - 事实：调用 `Instance.disposeAll()` 与 `Database.close()` 后，尚未排空的异步后台回调仍可触发 `Instance.provide` 重新打开 SQLite 并派发 `git` 子进程，导致退出清理阶段竞态报错。
9. **工具声明分散在 10+ 平行清单文件与过度膨胀的 `CapabilityCatalog` 体系（过度抽象）**
   - 位置：`packages/opencorvus/src/capability/catalog.ts`（616 行）、`reveal-owner.ts`（565 行）、`reveal-receipt.ts`（483 行）、`descriptor.ts`（318 行）以及 `tool/tool-id-catalog.ts`、`tool/global-tools.ts`、`tool/registry.ts`、`capability/routine-tools.ts`、`permission/invocation.ts`、`tool/execution-mode.ts`、`tool/surface-resolver.ts`
   - 事实：缺乏“单文件声明式 Tool Manifest”，工具的只读/并发/延迟加载/分类/权限元数据散落在 7+ 个独立模块中，任何工具增删都要同步维护多张手工清单。

