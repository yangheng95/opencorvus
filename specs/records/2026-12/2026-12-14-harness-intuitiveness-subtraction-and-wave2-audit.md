# Harness 反直觉逻辑根因治理、做减法重构与二轮深度扫描方案

## 1. Recall（任务回溯、硬约束与全仓检索证据）

### 1.1 用户原始要求

1. 首轮对标审计：「相比于流行的 deepseek harness，codex 等等，当前 harness 的那些逻辑是奇怪的，不符合直觉的，需要改进的？」
2. 执行与二轮挖掘指令：「先修复这些问题，然后基于重构后的代码扫描新的类似的问题」

### 1.2 核心交付目标与正向验收指标

| 编号 | 领域 | 正向验收指标（全部通过真实数据库、进程与流式工具链验证） |
| --- | --- | --- |
| **P0-1** | 持久 Shell 与 `process` 统一控制闭环 | `bash(shell_id)` 支持与 `yield_time_ms`、`background: true` 组合（慢命令或交互等待在超时后平滑转入后台帧并保持持久会话存活）；`process` 工具的 `list`、`output`（含 `cursor` + `wait_ms` 事件唤醒）、`input`（空闲帧命令投递与运行态明确忙碌提示）及 `stop` 全动作统一支持 `shell:<shell_id>`（及裸 `<shell_id>`），同时完整保留既有 `{ stdout, stderr }` JSON + `<bash_metadata>` 界面与架构契约。 |
| **P0-2** | 上下文锚定编辑免冗余 `read` 门禁 + Fork 修订继承 | 自带精确上下文校验的 `edit` 与 `apply_patch`（`update`/`delete`）改用 `FileTime.assertUnmodifiedIfObserved`：内存无记录时（如重启恢复、LRU（Least Recently Used，最近最少使用）淘汰、`search_code`/`git diff` 精准定位后直改）不再报错阻断，直接由文件锁内精确上下文匹配保证安全并记录新修订；一旦会话已观测某版本且磁盘发生外部篡改，仍严格抛出 `FileWriteConflictError`；整文件覆盖 `write` 保留 `FileTime.assert`，且 `Session.fork`（含 `delegate_agent(fork_context: true)`）通过 `FileTime.copySession` 自动继承父会话已观测修订。 |
| **P0-3** | 移除 68% 回溯改写微压缩，守住纯追加 KV Cache 纪律 | `SessionLoop` 移除运行期 68% 水位回溯篡改早期历史输出的 `SessionObservationMicroCompactor.applyToMessages` 调用与批次写入逻辑，消除中途大面积 KV Cache（Key-Value Cache，键值缓存）前缀失效，长会话统一收敛至 90% 同前缀热缓存压缩（`same-prefix`）；保留只读 `projectLatchedReceipts` 兼容既有数据库已落盘历史回执。 |
| **P0-4** | 工具暴露直觉化、跨压缩单调保持与提示词去诱导 | 将基础目录树原语 `list` 纳入 `CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS`（含 `chat`/`work`）与 `CLI_MINIMAL_CORE_ROUTINE_TOOL_IDS`；`priorSessionRevealedCapabilities` 升级为跨压缩纪元读取完整持久会话的已激活 `CapabilityRevealReceiptV3`（无持久行时自动回退内存消息列表），确保压缩后已激活的浏览器/MCP（Model Context Protocol，模型上下文协议）/扩展工具永不静默丢失、Byte-0 前缀不二次抖动；`routineToolPrompt` 移除易诱发模型直调报错且随外部目录波动破坏缓存的裸工具名枚举，改为静态稳定的按需搜索指引。 |
| **P1-1** | Windows `workspace-write` 显式与默认配置行为对齐 | `Config.Info.sandbox` 与 `SandboxPolicySchema` 新增显式布尔开关 `require_kernel_isolation`（环境变量 `OPENCORVUS_SANDBOX_REQUIRE_KERNEL`，默认 `false`）；原生 Windows（`windows-restricted-token`）下无论默认或显式配置 `sandbox.mode: "workspace-write"` 均一致运行于受限令牌 + Job UI 限制 + 文件/AST（Abstract Syntax Tree，抽象语法树）重定向写守卫 + 本地零出站代理，仅当 `require_kernel_isolation: true` 或宿主完全无沙箱后端（`backend: "none"`）时 fail-closed 抛出 `SANDBOX_UNAVAILABLE`。 |
| **P1-2** | `delegate_agent(isolation: "worktree")` 全链路闭环 + Rollout 完整会话恢复 | `createSubagentWorktree` 自动将父工作区未提交的已跟踪差异与未忽略新文件同步至隔离工作树基线，并通过目录联接（Windows `junction` / POSIX `dir` symlink）零拷贝共享父工作区 `node_modules` 与 `.venv`；`delegate_agent` 新增 `action: "apply"`（`write_local` 权限分级），在校验父工作区无并发冲突后原子合入子代理新增/修改/删除文件并支持自动回收工作树；`SessionEventLog.exportJsonl` / `importJsonl` 自包含导出并原子水合 `MessageTable`、`PartTable`、`ToolPartRequestTable`、`ToolPartOutcomeTable`，使导入的 JSONL（JSON Lines，换行分隔 JSON 格式）Rollout 具备完整可续聊的 `Session.messages`。 |
| **P2-1** | PTC（Programmatic Tool Calling，程序化工具调用）`run_script` 完整能力解锁 | QuickJS WASM（WebAssembly，网页汇编二进制指令格式）沙箱新增 `tools.schema(name)` / `tools.describe(name)` JSON Schema 运行时自省，并注入零 I/O 纯内存标准工具类（`TextEncoder`、`TextDecoder`、`atob`、`btoa`、`URL`、`URLSearchParams`）；`ToolManifest` 与 `ToolExecutionSurface` 在 `allow_mutations: true` 下解锁已授权的浏览器交互（`browser_session`/`browser_act`/`browser_eval`）、桌面（`computer_session`/`computer_act`）、工作产物（`work_artifact_author`/`work_artifact_validate`）及非只读 MCP/扩展工具桥接（逐次穿过 `PermissionAuthority` 与前后置 Hook）。 |
| **Wave 2** | 基于重构后代码的二轮横向深度扫描 | 在完成上述修复与验证后，全量复审重构后的核心循环、工具管道、压缩/预算、多代理与权限边界，输出有精确代码行号证据的新一轮反直觉/架构隐患清单。 |

### 1.3 硬约束（来自 `AGENTS.md`）

- 单一事实源：禁止 fallback（后备路径）、平行兼容层、影子状态；替换落地时同步删除旧路径。
- 所有 LLM 交互保持流式；不得新增 host 端工作流状态机替代模型决策。
- 不得改写既有数据库迁移，不得破坏存量用户 SQLite 数据兼容性。
- 测试仅编写/更新聚焦正向契约测试，禁止新增或保留负向测试，严禁新增或运行任何 UI（User Interface，用户界面）自动化测试。
- 严格保留工作区中并行任务与用户的无关改动（如 `packages/overlay/**`、`script/video/**`、`specs/artifacts/**` 及并行会话事件游标改动），仅暂存并提交本任务精确文件，完成后拉取合并 `upstream`、复跑检查器并自动 `git push`。

### 1.4 已读资料与全仓检索证据

- 架构事实源：`specs/current/architecture/02-data.md`、`03-control.md`、`04-extensions.md`、`05-config.md`、`06-provider.md`、`07-panel.md`、`capability-search-runtime.md`、`security-permission.md`。
- 核心实现与测试检索：
  - 终端与输出：`tool/bash.ts`、`tool/bash.txt`、`tool/process.ts`、`shell/persistent-shell.ts`、`shell/background-registry.ts`、`shell/output.ts`、`packages/util/src/shell-result.ts`、`test/shell-output.test.ts`、`test/shell-command-result.test.ts`、`test/background-command-receipt.test.ts`。
  - 文件修订与编辑：`file/time.ts`、`tool/edit.ts`、`tool/apply_patch.ts`、`tool/write.ts`、`tool/read.ts`、`session/index.ts`、`test/tool/observed-file-revision.test.ts`、`test/harness-p0-p1-p2-deep-convergence.test.ts`。
  - 微压缩与上下文：`session/observation-micro-compaction.ts`、`session/loop.ts`、`session/compaction.ts`、`session/event-log.ts`。
  - 工具暴露与提示词：`agent/role-contract.ts`、`capability/reveal-receipt.ts`、`capability/routine-tools.ts`、`tool/surface-resolver.ts`、`test/capability/task-routine-tools.test.ts`、`test/prompt/system-and-routine-prompt-contract.test.ts`。
  - 沙箱与配置：`sandbox/index.ts`、`config/config.ts`、`permission/authority.ts`、`test/os-sandbox.test.ts`。
  - 子代理 Worktree 与 Rollout：`session/subagent-worktree.ts`、`tool/delegate-agent.ts`、`permission/invocation.ts`、`session/event-log.ts`。
  - PTC `run_script`：`tool/run-script.ts`、`tool/run-script-worker.ts`、`tool/run-script-protocol.ts`、`tool/tool-manifest.ts`、`tool/execution-surface.ts`。

---

## 2. 深度根因分析与影响面设计

### 2.1 P0-1：持久 Shell 与 `process` 统一控制闭环

- **现象与根因**：`process(action: "list")` 会列出 `shell:<shell_id>`，但模型对它调用 `process(action: "output" | "input")` 却抛出 `Background process 'shell:...' was not found`；同时 `bash(shell_id)` 硬编码拒绝 `yield_time_ms` 与 `background: true`。注意：`specs/current/architecture/05-config.md` 与 `07-panel.md` 明确规定 `bash` 非空输出体保持 `{ stdout, stderr }` JSON 字段供 `ToolPayload` 多行分流渲染，该公开界面契约必须完整保留。
- **方案**：
  1. 在 `shell/persistent-shell.ts` 为每个 `ManagedPersistentShell` 维护有界环形输出缓冲（记录绝对游标 `bufferStartCursor`、`retainedChars`、最近退出码 `lastExitCode` 与事件监听器集合），新增 `PersistentShellRegistry.readOutput`（支持 `cursor`、`maxChars`、`waitMs` 零轮询阻塞等待新输出或帧结束）与 `PersistentShellRegistry.writeInput`（当持久 Shell 空闲时直接投递新命令帧并等待至多 `waitMs` 输出；当上一帧仍在运行时返回明确状态错误提示使用 `action: "output"` 等待或 `action: "stop"` 重置）；`PersistentShellRegistry.execute` 新增可选 `yieldTimeMs?: number` 与 `background?: boolean`，超时未结束时返回 `{ yielded: true, ... }`，后台继续消费直至双流完成哨兵抵达。
  2. 在 `tool/bash.ts` 允许 `shell_id` 与 `yield_time_ms` / `background: true` 组合（移交时返回 `process_id: "shell:<shell_id>"`、`background: true`、`yielded: boolean`）；仅保留 `shell_id` 与 `tty`、`require_escalated` 的物理边界校验。
  3. 在 `tool/process.ts` 让 `output`、`input`、`stop` 及 `livePollProgress` 统一解析 `shell:<id>`（以及未命中 `BackgroundProcessRegistry` 时精确匹配的活跃 `<shell_id>`）。

### 2.2 P0-2：上下文锚定编辑免冗余 `read` 门禁 + Fork 修订继承

- **现象与根因**：`FileTime` 仅存于进程内存 `Map`，进程重启、LRU 淘汰、`Session.fork` 或 `search_code` 定位后直接调用 `edit`/`apply_patch` 均因缺少内存记录被 `FileTime.assert` 拦截；而 `edit` 与 `apply_patch` 本身已具备精确上下文匹配能力。
- **方案**：
  1. `file/time.ts` 新增 `FileTime.assertUnmodifiedIfObserved(sessionID, filepath, bytes)`（仅当该会话曾记录过该文件修订且当前磁盘字节哈希不一致时抛出 `FileWriteConflictError`）与 `FileTime.copySession(sourceSessionID, targetSessionID)`。
  2. `tool/edit.ts` 与 `tool/apply_patch.ts`（`update`、`delete`）切换至 `FileTime.assertUnmodifiedIfObserved`（在 `FileTime.withLock`/`withLocks` 互斥锁内完成上下文校验、写入与新修订登记）；整文件覆盖 `tool/write.ts` 保持 `FileTime.assert`。
  3. `session/index.ts` 的 `Session.fork` 调用 `FileTime.copySession(input.sessionID, forked.id)`，使 Fork 会话与 `delegate_agent(fork_context: true)` 天然继承父会话已读版本。

### 2.3 P0-3：移除 68% 回溯改写微压缩

- **现象与根因**：`SessionObservationMicroCompactor.applyToMessages` 在 68% 水位原地替换 `messages[0..k]` 的工具输出，触发步直接破坏整段历史 KV Cache 前缀。
- **方案**：
  1. 从 `session/loop.ts` 移除 `SessionObservationMicroCompactor.applyToMessages` 与 `pendingMicroCompactionCommit`，常规步改用 `SessionObservationMicroCompactor.projectLatchedReceipts(stepInput.sessionID, turnMessages)`（纯只读兼容存量数据库已落盘回执，新会话零回执、零历史前缀改写）。
  2. 精简 `session/observation-micro-compaction.ts`，删除运行期水位线裁剪生成代码（`applyToMessages`、`TRIGGER_RATIO`、`MIN_BATCH_SAVINGS_CHARS`、`buildTailUnits` 等），仅保留历史回执读取与幂等投影函数；同步更新相关测试与 `06-provider.md`。

### 2.4 P0-4：工具暴露直觉化、跨压缩单调保持与提示词去诱导

- **方案**：
  1. `agent/role-contract.ts`：将 `list` 加入 `CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS` 与 `CLI_MINIMAL_CORE_ROUTINE_TOOL_IDS`。
  2. `capability/reveal-receipt.ts`：`priorSessionRevealedCapabilities` 优先从 SQLite 持久表按时间序查询该 `(sessionID, agentID)` 在 `occurrenceID` 之前（跨越 `compaction` 检查点）全部已完成的 `capability_search` 回执，若当前为纯内存未落库测试消息则回退扫描传入 `messages`，确保压缩后已揭示工具不丢失、顺序不漂移。
  3. `capability/routine-tools.ts`：`routineToolPrompt` 移除裸工具名拼接枚举（避免模型误以为已挂载直接调用报错，并消除外部 MCP 工具增减引发的 `system[0]` 前缀失效），改为固定字节的按需激活说明；同步更新 `capability-search-runtime.md` 与对应正向契约测试。

### 2.5 P1-1：Windows `workspace-write` 显式与默认配置行为对齐

- **方案**：
  1. `config/config.ts` 与 `sandbox/index.ts` 为沙箱配置增加可选 `require_kernel_isolation?: boolean`（及 `OPENCORVUS_SANDBOX_REQUIRE_KERNEL`）。
  2. `sandbox/index.ts` 在 `windows-restricted-token` 后端下，当 `policy.mode === "workspace-write"` 且 `!policy.requireKernelIsolation` 时，无论 `modeSource` 是 `"default"` 还是 `"explicit"`，统一使用 `windowsSandboxProfile: "restricted_token"` 并诚实报告 `degradedShellOnHost: true`；当 `policy.requireKernelIsolation === true`（或宿主 `backend === "none"` 请求隔离模式）时严格抛出 `SandboxUnavailableError`（`SANDBOX_UNAVAILABLE`）；同步更新 `05-config.md`、`security-permission.md` 与 `test/os-sandbox.test.ts`。

### 2.6 P1-2：子代理 Worktree 脏改动同步、依赖共享与 `apply` 合入 + Rollout 完整会话恢复

- **方案 A（`subagent-worktree.ts` + `delegate-agent.ts` + `permission/invocation.ts`）**：
  1. `createSubagentWorktree`：在 `git worktree add --detach` 后，同步父工作区相对 `HEAD` 的已跟踪未提交变更（包括二进制补丁或逐文件字节同步与已删除跟踪文件移除）及未忽略的未跟踪文件（`git ls-files --others --exclude-standard -z`），并对父工作区存在的顶层 `node_modules`、`.venv` 创建目录联接（Windows `"junction"` / POSIX `"dir"`），随后采集 `baselineDigests` 与 `parentSpawnDigests`；删除工作树前安全移除目录联接，绝不误删父工作区真实依赖。
  2. 新增 `applyManagedSubagent` 与 `delegate_agent(action: "apply", session_id, cleanup?)`：校验父子归属、子代理已结束且工作树处于 `active`；计算子代理相对自身 `baselineDigests` 与 `baseHead` 的全部新增/修改/删除文件；逐文件核对父工作区当前摘要是否仍等于派发时的父工作区摘要（或已与子代理目标字节一致），若发现父工作区并发修改冲突则零写入失败并返回精确 `conflicts` 列表；无冲突时在 `FileTime.withLocks` 内原子写回/删除父工作区文件、刷新 `FileTime.read`、记录 `FileCheckpoints`，当 `cleanup !== false` 时自动清理临时工作树并标记 `worktreeState: "applied"`。
  3. `permission/invocation.ts` 将 `delegate_agent(action: "apply")` 精确归类为 `write_local`（工作区写级别授权）。
- **方案 B（`session/event-log.ts` Rollout 完整会话水合）**：
  1. `SessionEventLog.exportJsonl(sessionID)` 在导出事件流时，对关联合法持久行的 `user_input`、`assistant_turn`、`tool_call`、`tool_result`、`compaction_checkpoint` 自动附带结构化 `_rollout_hydration` 快照（消息元数据、非工具部件、工具请求输入与完成/失败输出），保持 `SessionEventRolloutLineSchema` 100% 兼容。
  2. `SessionEventLog.importJsonl(targetSessionID, jsonl)` 在同一 SQLite 事务内除写入 `SessionEventTable` 外，若检测到 `_rollout_hydration` 快照则自动重映射 `sessionID` -> `targetSessionID`（及内部消息/部件引用 ID，避免与原会话主键冲突）并写入 `MessageTable`、`PartTable`、`ToolPartRequestTable`、`ToolPartOutcomeTable`，使导入目标会话的 `Session.messages({ sessionID: targetSessionID })` 立即可读、可投影、可继续对话。

### 2.7 P2-1：PTC `run_script` Schema 自省、标准工具类与受控变更桥接

- **方案**：
  1. `tool/tool-manifest.ts`：将 `browser_session`、`computer_session` 设为 `ptcAccess: "dual"`（默认只读模式仅允许其 `observationOnlyActions`，`allow_mutations: true` 允许全部动作）；将 `browser_act`、`browser_eval`、`computer_act`、`work_artifact_author`、`work_artifact_validate` 设为 `ptcAccess: "mutation_only"`。
  2. `tool/execution-surface.ts`、`tool/surface-resolver.ts`、`tool/run-script.ts`：将动态表面桥接泛化为支持 `readonly: boolean` 与 `inputSchema?: Record<string, unknown>` 的 `SurfaceBridgedTool`；`surface-resolver.ts` 为当前活跃的非 MCP-App MCP 工具及动态扩展工具全部注册桥接（按 `readOnlyHint === true` 标记 `readonly`），`run-script.ts` 在 `allow_mutations: false` 时仅暴露 `readonly === true` 项，在 `allow_mutations: true` 时暴露全部活跃桥接项（每次调用均穿过 `PermissionAuthority.authorizeAndExecute` 与前后置插件 Hook）。
  3. `tool/run-script-protocol.ts` 与 `tool/run-script-worker.ts`：向沙箱传递每个可用工具的 `{ name, source, description, inputSchema }`，在 `tools` 对象上新增非枚举方法 `tools.schema(name)` 与 `tools.describe(name)`；在 QuickJS 引导脚本中注入纯内存标准实现 `TextEncoder`、`TextDecoder`、`atob`、`btoa`、`URL`、`URLSearchParams`。

---

## 3. 二轮深度扫描记录（基于 Wave 1 重构后代码的横向审计）

在完成上述 Wave 1（`P0-1`..`P2-1`）根因修复与做减法重构后，对重构后的核心循环（`runtime/agent-loop.ts`、`session/loop.ts`、`session/processor.ts`）、收件箱与抢占（`session/inbox.ts`、`session/inbox-runner.ts`、`session/conversation-turn-adapter.ts`）、上下文压缩（`session/compaction.ts`）、多代理与后台运行态（`runtime/subagent-runtime.ts`、`shell/background-registry.ts`、`shell/persistent-shell.ts`）、权限边界（`permission/invocation.ts`、`permission/authority.ts`、`tool/truncation.ts`）以及基础代码检索/LSP（Language Server Protocol，语言服务器协议）工具集（`tool/grep.ts`、`tool/ls.ts`、`tool/glob.ts`、`tool/code-intel.ts`、`lsp/manager.ts`）执行了全量二轮扫描，新发现以下 7 类反直觉与架构割裂问题：

### 3.1 Wave2-P0-1：后台子代理（`delegate_agent(background: true)`）与后台进程完成后“零响应式唤醒”，主会话进入 `idle` 后永久失联

- **代码证据**：
  - `packages/opencorvus/src/runtime/subagent-runtime.ts:718-736`：`SubagentRuntime.registerManagedRun` 在 `handle.completion.then(...)` 中仅静默修改内存字段 `entry.status = "completed" | "error" | "aborted"` 与 `entry.handoff`，没有任何向父会话投递完成通知或触发唤醒的逻辑；尽管 `packages/opencorvus/src/session/inbox.ts:27` 已在 `SessionInbox.SourceKind` 中预留了 `"subagent"` 枚举值，但全仓没有任何生产路径投递该来源事件。
  - `packages/opencorvus/src/shell/background-registry.ts:136-143` 与 `packages/opencorvus/src/shell/persistent-shell.ts`：后台进程或移交后台的持久 Shell 帧结束时仅通知当前正阻塞在 `process(action: "output", wait_ms)` 的挂起调用（`notifyWaiters`）。
- **反直觉现象（对标 OpenAI Codex / DeepSeek `dsh` / Claude Code）**：当主助手发起 `delegate_agent(background: true)` 并先向用户汇报“已在后台派发子代理分析，完成后继续整合”（本轮 `finish: "stop"` 回到 `idle`），几秒后子代理完成甚至报错退出时，主会话**完全不会被响应式唤醒（Reactive Wakeup）**，直到人类用户手动发消息追问才会继续。
- **改进方向**：后台 `delegate_agent(background: true)` 结算时若父会话未处于同步 `waitManagedRuns` 消费中，自动向父会话 `SessionInboxRunner.enqueueAndWake` 投递结构化 `sourceKind: "subagent"` 完成通知（幂等绑定 `requestID: "subagent-settled:<childSessionID>:<finalMessageID>"`）。

### 3.2 Wave2-P0-2：`Truncate.output` 超长输出恢复文件落盘在工作区之外，导致模型按系统提示调用 `read(outputPath)` 时反直觉触发“外部隐私目录读取”审批拦截

- **代码证据**：
  - `packages/opencorvus/src/tool/truncation.ts:417-427`：当 `bash`、`search_code`、`webfetch`、`run_script` 或 MCP 工具输出超过 50 KB / 2,000 行时，`Truncate.output` 将完整原件写入 `ProjectRuntimePaths.rootSessionToolOutputDir(projectRoot, sessionID)`（位于应用数据目录 `Global.Path.data` 下，不在 `Instance.worktree` 内），并在输出末尾明确指示模型：`Full output saved to: ${filepath}\nUse Read with offset/limit to view the required sections.`。
  - `packages/opencorvus/src/permission/invocation.ts:237-242,405-414` 与 `packages/opencorvus/src/permission/authority.ts:994-1002`：`externalReadEffect("read", args)` 仅检查 `projectContainsCanonicalPath(resolved)`，将该自有恢复文件判定为项目外路径并升级为 `effectClass: "read_local"`；`isWorkspaceAutoAdmitted` 也未放行当前会话归属的 `tool-output` 目录，导致在 `workspace_auto`（`security_preset: "auto"`）与 `ask` 模式下立即暂停并弹窗要求人工审批；此外 `packages/opencorvus/src/tool/read.ts:193-204` 的批量读取 `read({ files: [...] })` 更直接抛错拒绝读取该路径。
- **改进方向**：在权限与批量读边界统一识别“当前 `(projectRoot, sessionID)` 归属的 `tool-output` 恢复目录”（严格校验规范化路径包含关系，绝不放行跨会话/跨项目目录），将其视作本会话自有观察数据免除外部读取弹窗。

### 3.3 Wave2-P1-1：`code_intel`（LSP）输入采用 1-based 行列号、输出却原样倾倒 0-based 原始协议 JSON 与编码 URI，且超 64 KB 直接腰斩破坏 JSON 结构

- **代码证据**：
  - `packages/opencorvus/src/tool/code-intel.ts:22-23,54-60` 与 `packages/opencorvus/src/lsp/manager.ts:397-410`：输入参数明确声明 `line` 与 `character` 为 `1-based`，`queryCodeIntelligence` 内部执行 `(input.line ?? 1) - 1` 转为 LSP 0-based 坐标；但返回结果却未做反向转换，直接 `JSON.stringify(response.result, null, 2)` 暴露原始 `0-based` 的 `range.start.line` / `character` 以及 Windows 下转义的 `file:///d%3A/...` URI！
  - 同时 `code-intel.ts:56-60` 绕过统一的 `Truncate.output` 恢复机制，在 `64 * 1024` 字节处直接 `decodeUtf8Prefix` 截断字符串，导致大型符号引用结果变成半截非法 JSON 且无 `outputPath` 可恢复。
- **反直觉现象**：模型用 `code_intel(definition)` 拿到 `"line": 49` 后传给 `1-based` 的 `read(offset: 49)` 或下一次 `code_intel(references, line: 49)`，会产生系统性的 **Off-by-One（差一行/差一列）偏移**。
- **改进方向**：在 `code_intel` 输出层将 LSP `Location` / `LocationLink` / `DocumentSymbol` / `WorkspaceSymbol` / `Diagnostic` 统一归一化为项目相对路径 + **1-based** 行列号（紧凑可读格式或带 `line_1based` 的干净结构），并接入 `Truncate.output` 统一落盘恢复。

### 3.4 Wave2-P1-2：基础代码检索三件套（`search_code`、`list`、`glob`）硬编码 100 条截断、缺失标准检索参数，且 `list` 忽略规则拼装吞掉合法源码目录、`search_code` 存在双倍 ripgrep 扫描开销

- **代码证据**：
  - `packages/opencorvus/src/tool/grep.ts:148-156,344-374`：
    1. `search_code` 仅暴露 `{ pattern, path, include }`，缺失 Codex / DeepSeek `dsh` 标配的 `fixed_strings`（`-F` 字面量搜索，搜含括号/泛型的代码片段时极易触发正则语法报错）、`case_insensitive`（`-i`）、`context_lines`（`-C` 上下文行）、`output_mode`（`"content" | "files_with_matches" | "count"`）以及 `limit`/`offset` 分页；
    2. 第 344–356 行在主搜索完成后，对所有命中行号 `> 1` 的文件**二次启动 ripgrep 子进程**全量扫描 `\\r[^\\n]`（仅为兼容罕见的孤立 `\r` 换行），大范围命中时造成双倍进程创建与 I/O 开销。
  - `packages/opencorvus/src/tool/ls.ts:10-39,115-129`：
    1. 第 115 行 `IGNORE_PATTERNS.map((p) => \`!\${p}*\`)` 将 `"bin/"` 拼成 `"!bin/*"`、`"env/"` 拼成 `"!env/*"`、`"target/"` 拼成 `"!target/*"`——既写错了目录通配语法，又静默隐藏了项目中合法的 `bin/`（CLI 入口目录）与 `src/env/` 等源码目录，且无参数可关闭；
    2. 硬编码 `LIMIT = 100` 且无 `depth`（目录深度）与 `limit` 参数，在超过 100 个文件的目录中按任意流式顺序截断，导致渲染出的目录树随机丢失后半部分顶层子目录。
  - `packages/opencorvus/src/tool/glob.ts:11-12,73-95`：硬编码 `GLOB_RESULT_LIMIT = 100` 无分页，却先对最多 `5,000` 个匹配文件逐一 `fs.stat` 排序，在 Windows NTFS 大型仓库中产生数千次多余系统调用。

### 3.5 Wave2-P1-3：用户实时纠偏（`next_step` Steer）在流式输出与多工具批执行期间完全阻塞，无法像 Codex / `dsh` 一样在工具间即时抢占

- **代码证据**：
  - `packages/opencorvus/src/session/inbox-runner.ts:206-219`、`packages/opencorvus/src/session/conversation-turn-adapter.ts:60-82` 与 `packages/opencorvus/src/session/processor.ts:1742-2146`：`sendNow` 将用户纠偏消息提升至 `next_step` 并调用 `SessionInbox.notifyWake`，但 `SessionProcessor.process` 的流式接收循环与 Phase 2 `executeCollectedToolCalls` 工具批调度器均未监听 `SessionInbox.hasPendingNextStep(sessionID)`。
- **反直觉现象**：当模型在同一响应步排了 5 个串行工具调用或一个长耗时命令，用户发现方向不对立即发送 Steer 纠偏消息，Harness 仍会顽固执行完当前步剩余的全部工具调用，直到回到外层 `SessionLoop.beforeStep` 才消费 `next_step`。
- **改进方向**：在 Phase 2 `executeCollectedToolCalls` 的波次/工具边界检查 `SessionInbox.hasPendingNextStep(sessionID)`：一旦检测到用户 Steer 消息到达，立即跳过当前步尚未启动的后续排队的工具调用（以明确的“因用户新指令插入而延后”回执结算剩余 `ToolPart`），提前交回控制循环吸收用户新指令。

### 3.6 Wave2-P2-1：重复调用守卫（`RepeatCallGuard`）对动态时间戳输出与慢步骤间隔存在双盲区

- **代码证据**：
  - `packages/opencorvus/src/session/processor.ts:120,188-206,220,434-442`：
    1. `maxRepeatCycle`（第 197 行）要求 `current.resultKey === earlier.resultKey`，而默认 `recordCompletion` 对整段 `result.output` 计算 SHA-256（第 440 行）。只要工具输出中包含当前时间戳、随机临时文件名或执行耗时毫秒数（例如 `bash` 反复跑同一个报错的测试命令，每次输出 `Finished in 142ms` / `145ms`），`resultKey` 每次都变化，`maxRepeatCycle` 永远返回 `count = 1`，导致 3 次软警告与 6 次硬熔断对 `bash` 死循环完全失效；
    2. `REPEATED_CALL_RUN_IDLE_MS = 120_000`（第 220 行）按两次调用之间的墙钟间隔一刀切清空 `entries.length = 0`，若模型深度推理（如 `deepseek-reasoner` / `o3` 长思维链）或等待用户在 `ask` 模式下点击审批超过 120 秒，历史重复计数被意外归零。
- **改进方向**：使用逻辑步序号（而非易受审批等待/长推理污染的 120 秒墙钟阈值）界定同一轮活跃调用链；对相同签名（相同工具 + 相同归一化参数）连续失败或相同退出码的调用，即使输出文本中夹杂时间戳波动也正常累进重复计数。

### 3.7 Wave2-P2-2：进程重启或压缩后，内存态运行资源（持久 Shell / 后台进程）失效缺少确定性增量告知，且后台存活句柄依赖 LLM 自由文本摘要易被漏抄

- **代码证据**：
  - `packages/opencorvus/src/session/compaction.ts:1028-1062,1580-1614`：`extractDeterministicExecutionLedger` 仅在生成压缩摘要的瞬间把 `activePersistentShells`、`activeBackgroundProcesses` 与 `managedSubagents` 喂给摘要模型：
    1. 若摘要模型在自由文本总结时漏写某个 `shell:<id>`、`bg_<id>` 或 `childSessionID`，压缩完成后主助手在后续轮次将彻底遗忘该后台任务；
    2. 反之，当 CLI / 桌面进程重启后重新恢复会话时，历史消息或摘要中仍记录着旧进程内存里的 `shell:dev` 或 `bg_1`，但宿主内存注册表已清空，模型首步继续调用 `process(output)` 必然报错浪费一轮步数。
- **改进方向**：在压缩检查点旁以确定性系统上下文块（而非仅靠摘要 LLM 转述）保留当前仍存活的后台子代理/进程句柄，并在进程冷启动后的首个续聊步由 `SessionRuntimeContext` 自动比对历史曾引用的内存态 `shell_id`/`process_id`，若已因进程重启清零则注入一次性的简短环境重置提示。
