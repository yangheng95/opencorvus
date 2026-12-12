# Harness P0+P1 深度现代化重构方案（Stream-then-Execute、模式化权限授权与默认沙箱、Prompt 装配归口、Hook 单一总线与工具面收敛）

## Recall

- **用户原始要求**：
  1. 对比流行的 DeepSeek Harness（`dsh`）、OpenAI Codex CLI（Command Line Interface，命令行界面）与 Claude Code，系统审计 OpenCorvus 当前 Harness 中奇怪、不符合直觉且需要改进的逻辑；
  2. 明确批准按 **P0 + P1** 落盘详细方案并实施：
     - **A1（实施范围）**：推进 P0 + P1（Stream-then-Execute 执行内核解耦、权限授权粒度与沙箱默认安全收敛、Prompt 装配归口、Hook 单一总线、默认工具面瘦身与影子抽象收敛）；明确排除 Compaction 独立表迁移（`0022`）与全局 `Instance` `AsyncLocalStorage` 全面重构（留作后续 P2 专项）。
     - **A2（权限与沙箱契约）**：保持 `full_access | ask` 两档权限模式；将可复用授权（`allow_task` / `allow_project`）升级为能力模式匹配（`scopeVersion: "3"`，零数据库 Schema 迁移，保留全部 v2 历史账本校验），修复 `activeGrant` 的线性全表扫描、消除 `full_access` 快路径预写虚假 `"completed"` 文案与 `tree-sitter-bash` 语法硬阻断、修复 `run_script` 权限矛盾及内部桥接绕过；macOS/Linux 默认启用 `workspace-write` OS（Operating System，操作系统）沙箱，Windows 默认启用应用层文件写保护且在 `bash` 上优雅降级为 `windows-process-tree-only` 而不阻断命令执行（显式要求内核隔离仍 fail-closed 抛 `SandboxUnavailableError`）。
     - **A3（默认工具面与规划收敛）**：将 `coding` 对话默认常驻工具面收口至与系统提示一致的核心 14 个通用工具（其余专有/扩展工具保持授权并经 `capability_search` 延迟激活），下线重复的 `planner` 工具（统一使用 `todo`），为 `EditTool` 输出补回精简统一 diff 片段（严格保留工作区既有 `tool/edit.ts` 未提交的精确匹配重构），消除 `waitForPeerPromptOwner` 25ms 轮询，并收敛 `ExtensionHost` / `SessionEventLog` / `RuntimeProfile` 的影子壳层。
- **验收指标**：
  1. **Wave 1 — Stream-then-Execute 执行内核解耦**：
     - 新增业务域无关的 [runtime/tool-pipeline.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/runtime/tool-pipeline.ts)（纳入 `module-topology.ts` 的 `cleanImportEntrypoints` 与 `forbiddenDependencyRules`），提供 `projectWireToolsForStream`（向 AI SDK `streamText` 仅投影 `{ description, inputSchema, toModelOutput, providerOptions }`，剥离 `.execute` 回调）与 `executeCollectedToolCalls`（流结束后按 Harness 统一执行管道调度）。
     - [session/processor.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/processor.ts) 拆分为明确的 **Phase 1（LLM 流式解析，受 `withLLMActivity` 与 `session_llm_idle_ms` 守卫，零本地工具副作用）** 与 **Phase 2（Harness `ToolPipeline` 批量执行，受独立的 `session_tool_idle_ms` + `holdToolExecutionDeadline` 工具空闲看门狗守卫，统一执行 Doom-Loop 检测、按需 `Snapshot.track()`、`ToolTurnExecutionCoordinator` 读并行/写串行调度、持久化与 `Snapshot.patch()`/`SessionSummary`）**；保留对 Provider 原生/测试流直接吐出 `tool-result`/`tool-error` 的兼容结算。
  2. **Wave 2 — 权限授权模式化、快路径修正与沙箱默认安全收敛**：
     - [permission/invocation.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/permission/invocation.ts) 升级新请求至 `scopeVersion: "3"`，在保留完整精确 `resource` 与 `fingerprint = sha256(scope)`（供 `allow_once`/`deny`/`attempt_id` 与精确恢复使用）的同时，附加规范化 `grant_pattern` 与 `grant_key`（工作区 `edit`/`write` 按工作区根、外部 `read`/`glob`/`search_code`/`list` 按目标路径、已解析 `bash` 按 `working_directory + BashArity.prefix`、原生 `webfetch` 按 `origin`、非破坏性外部工具按 `provider_tool`；`destructive`/`credential_release`/未解析 `raw` shell 置 `grant_pattern: null` 仅允许 `allow_once`/`deny`）。
     - [permission/ledger-facts.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/permission/ledger-facts.ts) 与 [permission/authority.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/permission/authority.ts) 无损支持 v2 历史账本与 v3 模式授权验证，`activeGrant` 下推 SQL 索引条件消除全项目线性扫描，快路径退休原因改为事实准确的 `"admitted without blocking continuation"`。
     - [permission/shell-scope.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/permission/shell-scope.ts) 对 `tree-sitter-bash` 语法错误优雅降级为 `{ scope_type: "shell", parse_mode: "raw", ... }` 而非硬抛错阻塞 `full_access` 或 `cmd.exe`。
     - `run_script` 移入 `OBSERVATION_ONLY_BUILTINS` 消除与 QuickJS WASM（WebAssembly，网页汇编）只读沙箱的分类矛盾，并在 [tool/run-script.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/run-script.ts) `invokeBridgedTool` 中补齐当前执行面可见性检查与 `tool.execute.before`/`tool.execute.after` 钩子。
     - [sandbox/index.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/sandbox/index.ts) 为 `SandboxPolicy` 增加 `modeSource: "explicit" | "default"`：未显式配置时，macOS/Linux（具备 `seatbelt`/`bubblewrap`）默认启用 `workspace-write`；Windows 默认启用 `workspace-write` 保护文件写入并在 `wrapShellCommand` 优雅降级 `bash` 为 `windows-process-tree-only` 而不抛 `SandboxUnavailableError`（显式配置 `mode` 时保持原 fail-closed 契约）。
  3. **Wave 3 — Prompt 装配归口、Hook 单一总线与 `RuntimeProfile` 真按需加载**：
     - 新增 [session/prompt-assembler.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/prompt-assembler.ts) 统一承载 `composeSystemPrompt`（整合 `providerPrompt`、`sideChatSystem`、`continuousGoalSystem`、`VERIFICATION_DISCIPLINE`、`withObservableWorkNarrative`、`SystemPrompt.requestLanguage()` 与稳定/易变分层）；[session/llm.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/llm.ts) 剥离对 `side-chat`、`continuous-goal`、`PrimaryAssistantRegistry`、`HelperAgentRegistry` 的隐藏动态耦合，退化为纯传输准备层（由调用方显式传入已装配的 `system` 与 `onUsageRecorded`）。
     - [plugin/index.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/plugin/index.ts) 提供统一生命周期钩子入口 `Plugin.dispatchLifecycleHook`（经由 `ExtensionHost.triggerHook` 统一分发给 JS Plugin 与 DeclarativeHooks），并将 `surface-resolver.ts`、`permission/authority.ts`、`session/loop.ts`、`runtime/subagent-runtime.ts`、`orchestrator/dispatch-agent-tool.ts`、`session/index.ts` 全部 6 处直调 `dispatchRuntimeDeclarativeHook` 收敛至此单一总线；将 `Plugin.services()` 接入 `ExtensionHost.registerService()`。
     - [project/bootstrap.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/project/bootstrap.ts) 将 Studio 专属子系统改为 `!profile.features.taskControlPlane` 门禁之后的动态 `import()`，并真实检查 `profile.features.terminalProfile` 与 `profile.features.channelSupervisor`。
  4. **Wave 4 — 默认工具面瘦身、下线 `planner`、`EditTool` 精简 diff 回显与唤醒/影子层收敛**：
     - 下线 `tool/planner.ts` 并从 `GLOBAL_TOOL_IDS`、`tool/global-tools.ts`、`agent/tool-pool-data.ts`、`permission/invocation.ts` 与 `session/loop.ts`（`<task-plan-baseline>` 注入）移除；保留 `TaskPlanTable` 与只读 `TaskPlan.list/toMarkdown` 服务既有数据库迁移与 `/experimental/task-plan` 历史读取兼容。
     - 在 [capability/routine-tools.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/capability/routine-tools.ts) 中，将 `conversation:coding` 默认常驻工具收口为核心 14 个通用工具（`bash`、`capability_search`、`delegate_agent`、`edit`、`glob`、`process`、`question`、`read`、`search_code`、`skill`、`todo`、`webfetch`、`websearch`、`write`），其余授权扩展工具保持 `discover_execute` 并经 `capability_search` 按需单调追加激活。
     - [tool/edit.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/edit.ts) 严格保留工作区既有未提交的精确匹配改动，并在返回给模型的 `output` 中附加有界统一 diff 片段（上限 40 行 / 4,000 字符）。
     - [session/loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/loop.ts) 将 `waitForPeerPromptOwner` 的 25ms `Bun.sleep` 忙轮询替换为事件驱动唤醒（订阅 `SessionEventLog.subscribeWake`、`SessionControl.subscribeWake` 与 `Bus(Message.Event.Updated)`，配低频 250ms 兜底检查跨进程失活）。
     - 在 [cli/cmd/session.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/cli/cmd/session.ts) 新增 `opencorvus session rollout <sessionID>` 真实接入 `SessionEventLog.exportJsonl` 与 `SessionEventLog.projectSummary`，让事件日志具备真实生产消费入口。
  5. **正向契约测试与全仓门禁**：新增聚焦正向契约测试覆盖 Wave 1–4 全部核心行为，更新受影响旧契约测试，并通过 `typecheck`、`check:module-topology -- --index`、`check:database-migrations`、`check:control-state-redundancy`、`check:control-lease-owners`、`check:architecture-index`、`check:expert-squad-topology`、`check:expert-squad-capabilities`、`api:routes-check`、`docs:check`、`check:dead-code`。
- **硬约束（`AGENTS.md`）**：
  - 零数据库 Schema 变更（不改写 0001–0021 迁移，不新增破坏性迁移）；
  - 严格保留工作区中无关并行任务的未提交修改（含 `packages/overlay/**`、`script/video/**`、`specs/artifacts/**`、以及 `tool/edit.ts`、`session/loop.ts`、`session/processor.ts`、`session/inbox*.ts` 等既有未提交变更），提交前通过局部暂存仅纳入本任务变更；
  - 仅编写正向契约测试，禁止负向断言测试与任何 UI 自动化测试；
  - 不委托子 Agent；所有 LLM 交互保持流式不变；提交后自动拉取合并并推送至上游分支。
- **已读资料与全仓搜索结论**：
  - 已读架构契约：`specs/current/architecture/{02-data,03-control,04-extensions,05-config,security-permission,project-memory}.md`、`specs/records/2026-12/2026-12-12-harness-{parity-defects-remediation,step11,step12,step13,step14}*.md`；
  - 已读源码：`runtime/{agent-loop,extension-host,subagent-runtime}.ts`、`session/{loop,processor,llm,compaction,system,event-log,inbox,message}.ts`、`tool/{surface-resolver,bash,edit,read,run-script,delegate-agent,planner,todo,external-directory,capability-search}.ts`、`permission/{authority,invocation,shell-scope,ledger-facts,policy-rules,types,decision,permission.sql}.ts`、`sandbox/index.ts`、`plugin/index.ts`、`hooks/{index,runtime}.ts`、`project/{bootstrap,instance}.ts`、`agent/{profile,tool-pool-data}.ts`、`capability/{routine-tools,harness-projection,catalog,reveal-owner}.ts`、`llm/api.ts`、`provider/transform.ts`、`shell/shell.ts`、`memory/{injection,task-plan}.ts`、`config/config.ts`；
  - 已读测试与检查器：`script/check/module-topology.ts`、`test/os-sandbox.test.ts`、`test/session/{processor-producer-boundary,processor-midstream-resume,session-event-log}.test.ts`、`test/runtime/extension-host.test.ts`、`test/capability/{native-mcp-search-execution,live-surface-and-monotonic-reveal}.test.ts`、`test/prompt/system-and-routine-prompt-contract.test.ts`；
  - 全仓搜索确认：
    - `SessionProcessor.create` 仅 3 处生产调用点（`session/loop.ts`、`session/compaction.ts`、`session/permission-continuation.ts`）；
    - `LLM.prepare`/`LLM.stream`/`LLM.composeSystem` 仅 4 处生产调用点（`session/processor.ts`、`session/compaction.ts`、`session/prompt/title.ts`、`memory/project-memory-organizer.ts`）；
    - `dispatchRuntimeDeclarativeHook` 除 `plugin/index.ts` 外有 6 处绕过 `ExtensionHost` 的直调点；
    - `PlannerTool` 仅在 `tool/planner.ts`、`tool/global-tools.ts`、`tool/tool-id-catalog.ts`、`agent/tool-pool-data.ts`、`permission/invocation.ts` 引用，零专家团包引用；`TaskPlan` 仍在 `server/routes/experimental.ts` 与 `session/compaction.ts` 只读使用；
    - `permission_ledger.scope_version` 为自由 `text` 列，无 SQLite CHECK 枚举限制；`ledger-facts.ts:131` 为唯一版本门禁。

---

## 问题深度、根因与横向并发/调度审计

### 1. Stream-then-Execute 与并发/超时/恢复横向审计（Wave 1）
- **可观察现象**：本地工具在 AI SDK `streamText` 流式传输期间抢跑执行（甚至早于消费端读取 `tool-call` 分块），导致单文件 `session/processor.ts` 膨胀至 2,327 行。
- **直接触发点与根因**：`session/processor.ts:1289-1402` 将带 `.execute()` 回调的工具原样注入 `LLM.prepare()` → `streamText()`。AI SDK v7 收到每个 `tool-call` 即刻在流生产者侧触发 `execute()`，迫使消费端与执行端靠 `withToolPartLock` 互锁、靠 `run.pause(toolPauseOwner)` 暂停 LLM 空闲看门狗、并在工具启动后流断线时陷入 `ProcessorUnsafeRetryError`。
- **横向审计覆盖（生产入口、轮次、终态、重试/恢复、并发隔离）**：
  - **全部生产入口**：Standalone Chat/Coding/Work（`session/loop.ts`）、Task Orchestrator/Worker（`session/loop.ts`）、Compaction（`session/compaction.ts`，`tools: {}`）、Permission Continuation（`session/permission-continuation.ts`，不走 `processor.process`）。
  - **正常与终态路径**：
    - 若模型流正常结束且产出 0 个 `tool-call`，Phase 2 跳过，直接结算 `finish` 与文本/推理 Part；
    - 若模型流正常结束且产出 N 个 `tool-call`，Phase 2 统一进入 `ToolPipeline.executeBatch`：无效输入（`invalid: true`）直接持久化规范 `tool-input-invalid` 错误；有效调用经 Doom-Loop 评估、`Snapshot.track()` 按需快照、`ToolTurnExecutionCoordinator`（读者并行、写者 FIFO 串行、`turn_control_exclusive` 排空并封口）执行并原子持久化 `ToolPart`；
    - 若 Phase 1 遭遇流错误、空闲超时或外部取消，零本地工具已执行，可 100% 安全回滚草稿并由 `withLLMActivity` 无损重试；
    - 若 Provider 原生工具或本地测试流在 Phase 1 直接 yield `tool-result`/`tool-error`，该 `callID` 记入 `streamSettledToolCallIDs`，Phase 2 自动跳过，保留完整兼容与幂等。
  - **工具空闲看门狗与显式期限**：Phase 2 拥有独立的 Tool Activity Monitor（默认超时 `activity.session_tool_idle_ms`，由 `ToolLiveMetadataSink` 真实进度及 `processor.holdToolExecutionDeadline(toolCallID, deadline)` 延展），不再借用 LLM 流监控器。
  - **多项目与多会话隔离**：Phase 2 全部状态（`pendingBatchToolCalls`、`activeToolHolds`、coordinator 实例）均为单次 `processor.process()` 局部闭合变量，零跨会话共享可变状态。

### 2. 权限授权粒度、线性扫描与沙箱默认值审计（Wave 2）
- **可观察现象**：`ask` 模式下点击 `allow_task`/`allow_project` 后换任意参数即重复弹窗；`activeGrant` 全表扫描项目所有历史授权；`full_access` 仍因 `tree-sitter-bash` 语法错误直接崩溃；OS 沙箱默认关闭且 Windows 开启即报 `SANDBOX_UNAVAILABLE`。
- **根因**：
  - `permission/invocation.ts:235,260,312` 把 `payload_sha256`/`request_sha256`/`ast_sha256` 塞入 `scope`，再把整个 `scope` 哈希为唯一 `fingerprint`，导致精确执行标识与可复用授权模式混为一谈；
  - `permission/authority.ts:692-741` 的 `activeGrant` 仅按 `project_id` 查出全项目历史 `grant_created` 行并在 JS 中逐条开事务验证；
  - `permission/shell-scope.ts:202` 对任何解析出错命令直接抛异常而非降级为 `raw` 范围；
  - `sandbox/index.ts:479` 无条件默认 `"full-access"`，且未区分“自动默认策略”与“用户显式要求内核隔离”。
- **横向影响面**：不改动 SQLite 表结构，不破坏历史 v2 账本验证，不改变 `PermissionMode`（`full_access | ask`）或前端/SDK 公开枚举；更新 `specs/current/architecture/security-permission.md` 与受影响权限/沙箱测试。

### 3. Prompt 装配、Hook 总线与 RuntimeProfile 审计（Wave 3）
- **可观察现象**：`LLM.prepare()` 在调用方背后动态注入 `side-chat`、`continuous-goal`、`VERIFICATION_DISCIPLINE`、`withObservableWorkNarrative` 与 `requestLanguage()`；6 处业务代码直接绕过 `ExtensionHost` 调 `dispatchRuntimeDeclarativeHook`；`project/bootstrap.ts` 顶部静态加载 40 个模块且忽略 `terminalProfile`/`channelSupervisor` 开关。
- **根因**：Prompt 装配缺少单一入口模块；Step 14 引入 `ExtensionHost` 后未完成其余生命周期调用点与 `Plugin.services()` 的迁入。
- **横向影响面**：保留 `LLM.composeSystem` 导出委托给 `prompt-assembler.ts` 以兼容测试与调用方；统一所有生命周期事件进入 `Plugin.dispatchLifecycleHook`（通过 `ExtensionHost`）；`bootstrap.ts` 保持 `studio-full` 100% 行为等价，而 `cli-minimal` 真正跳过 Studio 静态加载与后台服务。

### 4. 工具面瘦身、去重 `planner`、`EditTool` diff 与唤醒/影子层审计（Wave 4）
- **可观察现象**：默认 `coding` 角色每轮携带 26 个常驻工具定义；`planner` 与 `todo` 功能重叠；`EditTool` 仅返回 `"Edit applied successfully."` 不展示实际修改片段；`waitForPeerPromptOwner` 仍保留 25ms `Bun.sleep` 轮询；`SessionEventLog` 无生产 CLI 导出入口。
- **根因**：`routineToolRefs` 未对 `conversation:coding` 区分“核心通用常驻工具”与“按需扩展工具”；历史重构未下线 `planner`；`waitForPeerPromptOwner` 在 Step 13 遗漏改造。
- **影响面与排除项**：
  - 保留 `TaskPlanTable` 与只读 `TaskPlan.list/toMarkdown` 避免破坏 v1–v21 迁移一致性与 `/experimental/task-plan` 只读端点；
  - 保留工作区 `tool/edit.ts`、`session/loop.ts`、`session/processor.ts` 的全部既有未提交修改；
  - **明确排除项**：Compaction 独立表迁移（`0022`）与 `project/instance.ts` 全局 `AsyncLocalStorage` 全面重构归入后续 P2 专项，本方案不触碰。

---

## 分波次实施方案

1. **Wave 1 — Stream-then-Execute 执行内核解耦**：
   - 新增 `packages/opencorvus/src/runtime/tool-pipeline.ts`：`projectWireToolsForStream`、`createToolActivityMonitor`、`executeToolCallBatch`；在 `packages/opencorvus/script/check/module-topology.ts` 注册 `cleanImportEntrypoints` 与 `forbiddenDependencyRules`。
   - 重构 `packages/opencorvus/src/session/processor.ts`：Phase 1 将剥离 `execute` 后的 wire tools 传入 `LLM.prepare()`，流式消费阶段收集 `pendingBatchToolCalls`（同时兼容直出 `tool-result`/`tool-error` 的 Provider 原生流/测试流）；Phase 2 在流正常结束后由 `ToolPipeline` 统一执行 Doom-Loop、按需 `Snapshot.track()`、并发协调调度、工具独立空闲看门狗（支持 `holdToolExecutionDeadline`）、持久化与 `Snapshot.patch()`/`SessionSummary`。
2. **Wave 2 — 权限授权模式化、快路径修正与默认沙箱收敛**：
   - 升级 `packages/opencorvus/src/permission/shell-scope.ts` 支持 `parse_mode: "ast" | "raw"`（`tree-sitter-bash` 语法失败时安全降级为 `raw`）。
   - 升级 `packages/opencorvus/src/permission/invocation.ts` 输出 `scopeVersion: "3"`（含 `grant_pattern` 与 `grant_key`），并将 `run_script` 移入 `OBSERVATION_ONLY_BUILTINS`。
   - 升级 `packages/opencorvus/src/tool/run-script.ts` `invokeBridgedTool` 补齐 `executionSurface` 可见性校验与 `tool.execute.before`/`after` 钩子。
   - 升级 `packages/opencorvus/src/permission/ledger-facts.ts` 与 `packages/opencorvus/src/permission/authority.ts` 兼容 v2/v3 账本验证、下推 `activeGrant` SQL 过滤、修正快路径 `stale` 理由文案。
   - 升级 `packages/opencorvus/src/sandbox/index.ts` 与 `packages/opencorvus/src/tool/bash.ts`：引入 `modeSource: "explicit" | "default"`，未显式配置时 macOS/Linux 默认启用 `workspace-write`，Windows 默认启用文件写保护并优雅降级 `bash` 为 `windows-process-tree-only`。
3. **Wave 3 — Prompt 装配归口、Hook 单一总线与 `RuntimeProfile` 按需加载**：
   - 新增 `packages/opencorvus/src/session/prompt-assembler.ts`，从 `session/llm.ts` 剥离业务 Prompt 与 `continuous-goal` 用量捕获耦合；更新 `session/loop.ts`、`session/compaction.ts`、`session/llm.ts`。
   - 在 `packages/opencorvus/src/plugin/index.ts` 增加 `Plugin.dispatchLifecycleHook` 并将 `Plugin.services()` 迁入 `ExtensionHost.registerService()`；将全仓 6 处直调 `dispatchRuntimeDeclarativeHook` 收敛至 `Plugin.dispatchLifecycleHook`。
   - 重构 `packages/opencorvus/src/project/bootstrap.ts`：将 Studio 子系统移至 `!profile.features.taskControlPlane` 之后的动态导入，并严格遵守 `terminalProfile` 与 `channelSupervisor` 开关。
4. **Wave 4 — 工具面瘦身、下线 `planner`、`EditTool` 精简 diff 与唤醒/影子层收敛**：
   - 删除 `packages/opencorvus/src/tool/planner.ts`，从 `tool-id-catalog.ts`、`global-tools.ts`、`tool-pool-data.ts`、`permission/invocation.ts`、`session/loop.ts`、`session/system.ts`、`session/index.ts` 移除 `planner` 工具与 `<task-plan-baseline>` 注入；精简 `memory/task-plan.ts` 为只读历史投影。
   - 在 `packages/opencorvus/src/capability/routine-tools.ts` 为 `conversation:coding` 启用核心 14 个常驻工具集，其余授权扩展工具走 `capability_search` 延迟激活。
   - 在 `packages/opencorvus/src/tool/edit.ts` 返回的 `output` 中附加有界统一 diff 片段（保留工作区未提交的精确匹配逻辑）。
   - 在 `packages/opencorvus/src/session/loop.ts` 将 `waitForPeerPromptOwner` 升级为事件驱动唤醒。
   - 在 `packages/opencorvus/src/cli/cmd/session.ts` 新增 `rollout` 子命令暴露 `SessionEventLog.exportJsonl` / `projectSummary`。

---

## 验证计划

1. 新增聚焦正向契约测试 `packages/opencorvus/test/harness-p0-p1-modernization.test.ts`，覆盖：
   - Stream-then-Execute：流式阶段零工具抢跑、流中断无损重试、流结束后读并行/写串行批量执行与工具阶段独立 `holdToolExecutionDeadline`；
   - Permission v3 模式授权：工作区 `edit`/`write`、外部 `read` 翻页、`bash` 前缀与 `webfetch` origin 跨不同参数复用 `allow_project`/`allow_task`，`destructive` 与 `raw` shell 不生成宽授权，v2 历史账本校验通过；
   - `shell-scope` 语法错误 `raw` 降级与 `run_script` 只读分类 + 钩子/可见性守卫；
   - Sandbox 默认策略：macOS/Linux 默认 `workspace-write`，Windows 默认文件写保护且 `bash` 优雅降级，显式 `workspace-write`/`read-only` 仍 fail-closed；
   - Prompt 归口与 Hook 单一总线（`Plugin.dispatchLifecycleHook` 经由 `ExtensionHost` 同时驱动 JS Plugin 与 DeclarativeHooks）；
   - `coding` 核心 14 工具常驻 + 其余工具可经 `capability_search` 激活、`EditTool` 输出精简 diff、`waitForPeerPromptOwner` 事件唤醒与 `SessionEventLog` rollout 导出。
2. 运行全套受影响聚焦测试回归（`session/processor-*`、`permission*`、`os-sandbox`、`harness-*`、`capability/*`、`runtime/*`、`declarative-hooks`、`kv-cache-prefix-architecture`、`prompt/*`、`tool/*`、`run-script*`）。
3. 运行全仓门禁检查：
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

---

## 实施备注与架构同步

- **Stream-then-Execute 与 MCP App / 过期绑定细节**：
  - Phase 1 `tool-call` 分支对本地可执行工具（`hasLocalExecutor === true`）不再抢先调用 `mcpAppLifecycle.input(...)`，交由 Phase 2 的 `surface-resolver.ts` 在通过 `assertExactMcpCurrent()` 校验后再启动 MCP App participant；若已有流式 `tool-input-start`/`tool-input-delta` 发布的 participant，则 `assertExactMcpCurrent()` 失败时准确将其收敛为 `status: "error"`。
  - `runtime/tool-pipeline.ts` 的 `onError` 支持返回 `{ fatal?: boolean } | void`，`session/processor.ts` 对 `McpCatalogBindingStaleError` 持久化 `ToolPart` 错误后以 `fatal: true` 终止本轮（`assistantMessage.finish = "error"`），保持与历史过期目录绑定契约一致且不引入 `mcp` 依赖环。
- **架构文档同步**：已更新 [security-permission.md](../../current/architecture/security-permission.md)、[03-control.md](../../current/architecture/03-control.md)、[04-extensions.md](../../current/architecture/04-extensions.md) 与 [05-config.md](../../current/architecture/05-config.md)。
