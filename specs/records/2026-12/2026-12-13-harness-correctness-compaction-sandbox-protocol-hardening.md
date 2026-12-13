# Harness 深度正确性与前沿对齐加固方案（同前缀热缓存预算、`apply_patch` 工作区授权、持久 Shell 沙箱防漂移、子代理跨重启持久化、`permission_decision` 事件流闭环与微内核二级解耦）

- **日期**：2026-12-13
- **状态**：已完成（已通过单元测试、全量静态/架构门禁与真实隔离端到端验收）
- **关联记录**：
  - [Harness 架构收敛与做减法深度重构方案](2026-12-13-harness-convergence-and-subtraction-refactor.md)
  - [SOTA Harness P0+P1 深度重构与端到端对齐方案](2026-12-13-sota-harness-p0-p1-overhaul.md)
  - [数据面架构](../../current/architecture/02-data.md)
  - [安全与权限边界](../../current/architecture/security-permission.md)

---

## 0. Recall（原始要求、硬约束与全仓搜索证据）

### 0.1 用户原始要求

1. 首轮提问：对比流行的 DeepSeek Harness（`dsh` / Cordis）、OpenAI Codex（`codex-core`）等 Agent（智能体）Harness（执行底座），当前 OpenCorvus Harness 中有哪些逻辑是奇怪的、不符合直觉的、需要改进的？
2. 第二轮指令：**“调查并做好详细方案再实施，实施完进行端到端验证”**。

### 0.2 验收指标与交付标准

1. **同前缀热缓存压缩（Same-Prefix Continuation Compaction）在真实高压区可命中**：
   - 在预测性压缩阈值区间（超过 `0.90 * usableBudget`）内，同前缀压缩输入预算上界高于触发阈值（`0.96 * usableBudget`），不再因 `0.85 * usableBudget` 的预算悖论恒等退化为 XML（Extensible Markup Language，可扩展标记语言）冷重填；
   - `overflow === true` 溢出场景显式跳过同前缀候选，直接进入 XML 单轮/分块折叠；
   - 当 `dispatchAnchorMessage` 已原样包含在 `prefixSourceMessages[0]` 中时，同前缀压缩提示不再重复拼装 `<dispatch-anchor-reference>`（节省最高 4,000 字符重复上下文）。
2. **`apply_patch` 与 `edit`/`write` 的工作区权限授权契约完全对齐**：
   - 当 `apply_patch` 的全部目标路径（Add / Update / Delete / Move）均位于项目工作区内时，`buildGrantPattern` 生成 `{ kind: "filesystem_workspace", operation: "apply_patch", workspace_root }`，使 `projectGrantEligible === true`，支持在 `ask` 模式下按项目/任务一次授权后跨文件复用；
   - 指向工作区外部路径时仍退回精确 `filesystem_path` 且 `projectGrantEligible === false`，不放宽跨工作区安全边界。
3. **持久 Shell（`PersistentShell`）消除沙箱策略漂移并清理死协议分支**：
   - 引入确定性 `Sandbox.policyFingerprint(policy, { executionCapsuleActive })`（覆盖 `mode`、规范 `workspaceRoot`、`allowNetwork`、归一化 `allowedDomains`、`extraWritablePaths`、`protectedWorkspaceSubpaths`、`deniedSensitiveSubpaths` 与 `executionCapsuleActive`，刻意不含可变子目录 `cwd`）；
   - `BashTool` 与 `PersistentShellRegistry` 在 `shell_id` 复用前比对指纹：指纹一致时零重复 `Sandbox.wrapShellCommand` 调用并保留壳进程与状态；策略收紧或变更导致指纹变化时自动销毁旧壳、关闭旧网络代理并在新沙箱策略下冷启新壳；日志记录真实 `sandboxBackend`；
   - 移除 POSIX（Portable Operating System Interface，可移植操作系统接口）持久工作循环中未使用的 `__oc_wd` / `tr '|' ' '` 死分支，收口帧头为 `__OC_BEGIN__ <token> <lines>`。
4. **`SubagentRuntime` 修复 `fork_context` 权限回退漏洞并实现跨重启持久化投影**：
   - `Session.fork` 支持非 `side-chat` 分支透传可选 `title` 与 `metadata`；`SubagentRuntime.fork` 与 `delegate_agent`（`fork_context: true`）持久化 `metadata.delegation`（含 `kind: "session-local"`、`readOnly`、`forked`、`model`），根治 `delegate_agent(action: "resume")` 对只读分叉子会话丢失 `readOnly: true` 的越权漏洞；
   - `SubagentRuntime.listManagedRuns` / `getManagedRun` / `waitManagedRuns` / `cancelManagedRun` 同步融合内存活跃句柄与 SQLite（Structured Query Language Lite，轻量级嵌入式关系数据库）`session` / `message` / `part` 持久记录，实现零数据库迁移的跨重启与跨 `Instance` 生命周期恢复（保持多项目隔离与已删除会话过滤）。
5. **`SessionEventLog` 补齐 `permission_decision` 真实写入并收口 `HarnessPort` 控制缝**：
   - `PermissionAuthority` 在唯一决策提交事务（慢路径 `settleDecisionInTransaction` 与快路径 `denied` / `allowed_once`）内原子写入 `session_event(kind = 'permission_decision')`（写入前核验会话存在且未记录 `session.deleted`，遵守 `deleted_session_event_no_insert` 触发器约束）；
   - `HarnessOpSchema` 增加 `permission_reply` 操作；`SessionHarnessDriver` 实现跨会话归属校验的 `permission_reply`，并将 `compact` 升级为与 `POST /:sessionID/summarize` 一致的 `clearRewindCursorForSession` + `SessionCompaction.create` + `SessionPrompt.loop({ result_mode: "summary", summary_source_message_id, summary_control_id })` 唯一收口路径；
   - `POST /:sessionID/summarize` 收口经由 `SessionHarnessDriver.open(sessionID).submit({ type: "compact", ... })` 执行，保持 HTTP（Hypertext Transfer Protocol，超文本传输协议）与 OpenAPI 契约不变。
6. **切断 `runtime/*` 经由 `tool/surface-resolver.ts` 的二级业务域泄漏并去宿主化 `system.txt`**：
   - 抽取零业务域依赖叶子模块 `src/mcp/app-binding.ts`（统一承载 `appToolBindings` / `toolAuthorityBindings` / `exactToolAssertions` 三个 `WeakMap` 单一事实源）与 `src/tool/provider-tool.ts`（承载 `ProviderToolSource`、`ToolInputSchemaError`、`providerBoundInputSchema`、`prepareProviderTool`）；
   - `src/runtime/turn-budget.ts` 改为直接导入 `@/tool/provider-tool`，并在 `script/check/module-topology.ts` 中禁止 `runtime/agent-loop.ts` 与 `runtime/turn-budget.ts` 依赖 `tool/surface-resolver.ts`，消除 45 个向 `expert-squad/`、`engine/`、`agent/`、`build/` 的传递泄漏边；
   - 将 `src/session/prompt/system.txt` 首段中硬编码的 `Tauri WebView` 改为客户端中立描述（桌面 UI、Web UI 或 CLI）。
7. **验证与交付**：
   - 新增聚焦正向契约测试 `packages/opencorvus/test/harness-deep-hardening.test.ts` 并通过全部相关单元测试与全套仓库静态/架构检查；
   - 在完全隔离的临时 `OPENCORVUS_HOME`、临时 Git 仓库与本地流式 OpenAI-Compatible SSE（Server-Sent Events，服务端推送事件）模型服务下启动真实 `dev serve`，端到端实测 HTTP 路由、`/ui`、`ask` 模式 `apply_patch` 审批与 `permission_decision` 事件流、`bash(shell_id)` 复用与沙箱策略变更自动重建、`POST /session/:id/summarize` 摘要压缩，以及 `delegate_agent(fork_context: true, read_only: true)` 的 `list`/`resume` 闭环；
   - 严守工作区边界，绝不修改、暂存或回退任何用户/并行任务的既有脏文件（`bun.lock`、`packages/overlay/**`、`script/video/**`、`specs/artifacts/**`、`2026-12-12-sol-loop-reliability.md`），独立提交并拉取合并上游后自动推送。

### 0.3 硬约束与显式排除项

- **单事实源与零后备层**：禁止新增兼容层、影子状态或双写；所有权限决定仍以 `permission_ledger` 为权威、`session_event` 为同事务不可变投影；`SubagentRuntime` 持久投影直接读取已有 `session`/`message`/`part` 表，不引入冗余子代理状态表或数据库迁移。
- **严禁负向断言测试与 UI 自动化测试**：所有新增测试均为正向行为/错误契约断言，不触碰任何 UI 自动化测试。
- **显式排除（经代码与架构核验证实不应改动）**：
  1. **不重新启用 `ToolContextPruning` 落盘裁剪**：`specs/current/architecture/02-data.md` 明确 `tool_context_pruning` 表已在 `OCV2` 基线物理退场以保护 KV Cache（键值缓存）只追加前缀，且 `ToolContextPruningReceipt` 仍被 OpenAPI 与存在并行脏改动的 `packages/overlay/` 引用，本轮严格不修改。
  2. **不删除 `SessionProcessor` 内部 `stopWhen` 循环**：全仓搜索显示 `compaction-integrity.test.ts`、`provider-request-association.test.ts`、`session-repeated-tool-call-loop.test.ts`、`session/on-demand-snapshot.test.ts` 4 套集成测试直接通过 `stopWhen: stepCountIs(N)` 独立驱动多步 `SessionProcessor`，保留该内部循环契约。
  3. **不在 `apply_patch` 强加无前置 `read` 拒绝**：`tool/apply_patch.ts:99` 仅对已读过的文件做 `FileTime.assert` 并发修改保护，多文件批量 `apply_patch` 契约测试依赖直接打补丁，保持不变。

### 0.4 已读资料与全仓搜索证据

- 已读架构与历史方案：`specs/current/architecture/{02-data,03-control,04-extensions,security-permission}.md`、`specs/records/2026-12/2026-12-13-{harness-convergence-and-subtraction-refactor,sota-harness-p0-p1-overhaul,sota-harness-deep-architecture-overhaul}.md`。
- 已读核心源码：
  - `packages/opencorvus/src/session/{compaction,context-budget,event-log,harness-driver,index,session.sql,status}.ts`、`src/session/prompt/{index.ts,system.txt}`
  - `packages/opencorvus/src/permission/{authority,invocation,ledger-facts}.ts`
  - `packages/opencorvus/src/sandbox/index.ts`、`src/shell/persistent-shell.ts`、`src/tool/{bash,delegate-agent,surface-resolver}.ts`
  - `packages/opencorvus/src/runtime/{agent-loop,turn-budget,harness-protocol,subagent-runtime}.ts`
  - `packages/opencorvus/src/mcp/index.ts`、`src/server/routes/session.ts`、`src/storage/ddl.ts`
  - `packages/opencorvus/script/check/module-topology.ts`
- 全仓搜索核实关键点：
  - `rg "settleDecisionInTransaction"` 与快路径行号确认所有权限决定仅经 `authority.ts:584` 与 `authority.ts:1137-1198` 两处提交；
  - `rg "appToolBinding|copyAppToolBinding"` 确认 `MCP.copyAppToolBinding` 同时复制 `appToolBindings`、`toolAuthorityBindings`、`exactToolAssertions` 三个 `WeakMap`；
  - `rg "getManagedRun|listManagedRuns|waitManagedRuns|cancelManagedRun|SubagentRuntime\.fork"` 确认全仓调用点包括 `delegate-agent.ts`、`harness-driver.ts`、`compaction.ts:1001` 与测试，且同步读取签名可直接沿用；
  - `rg "policy\.cwd"` 确认 `sandbox/index.ts` 仅将 `policy.cwd` 用于初始 `--chdir` 与相对写路径解析，安全边界由其余策略字段完全决定；
  - `rg "SessionHarnessDriver"` 确认无 `permission/*` 或 `session/*` 反向依赖 `harness-driver.ts`，零循环依赖。

---

## 1. 深度问题分析与横向审计

### 1.1 现象、直接触发点与控制流/数据流根因

| 序号 | 问题域 | 可观察现象 | 直接触发点 | 数据/控制流根因 | 旧路径未根治原因 |
|---|---|---|---|---|---|
| 1 | 同前缀热缓存压缩 | 90% 阈值触发预测性压缩时反复退化到 XML 重写，丧失 KV Cache 命中；且同前缀提示内重复携带 4,000 字锚点 | `session/compaction.ts:103,1474,1490-1541` | `ContextBudget.COMPACTION_THRESHOLD_DEFAULT = 0.90`（已扣除 `maxOutputTokens`），但同前缀候选受 `COMPACTION_BUDGET_SAFETY_FACTOR = 0.85` 封顶；`0.90 > 0.85` 且未拦截 `overflow: true`，导致高压区数学上极难命中；同时 `staticPromptText` 始终拼接 `<dispatch-anchor-reference>` 即使 `prefixSourceMessages[0]` 已原样包含该消息 | 此前沿用 XML 分块保守系数 0.85 与共享 `staticPromptText`，未区分“同前缀单轮输入预算”与“XML 分块折叠预算” |
| 2 | `apply_patch` 权限授权 | `ask` 模式下按 `system.txt` 优先使用 `apply_patch` 修改同工作区不同文件时反复弹窗，无法勾选项目级复用 | `permission/invocation.ts:388-395` | `buildGrantPattern` 仅对 `edit` / `write` 生成 `filesystem_workspace`，漏写 `apply_patch`，退化为 `filesystem_path`；而 `ledger-facts.ts:54-55` 仅允许 `read_local` 对 `filesystem_path` 授予项目级权限 | 新增 `apply_patch` 原语时补齐了文件系统路径提取，未同步加入 `buildGrantPattern` 工作区白名单 |
| 3 | 持久 Shell 沙箱漂移 | 会话中途收紧沙箱（如 `workspace-write` -> `read-only` 或修改 `allowedDomains`）后，已存在 `shell_id` 继续在旧放宽进程里执行 | `tool/bash.ts:485-546`、`shell/persistent-shell.ts:239-249,567-586` | `reusingPersistentShell` 仅检查 `shell_id` 存在且 `reset_shell !== true`，未比对沙箱策略指纹；`PersistentShellRegistry` 也不记录创建时的策略指纹与真实 `sandboxBackend` | 单轨化 `BashTool` 时为避免每次复用重包沙箱做了短路判断，但缺少策略不变式校验 |
| 4 | 子代理跨重启失忆与分叉越权 | （安全缺陷）`delegate_agent(fork_context: true, read_only: true)` 在 `resume` 后静默升级为可写/可执行；且进程重启后 `list`/`wait`/`cancel` 全部丢失历史子代理 | `tool/delegate-agent.ts:326,459-474`、`runtime/subagent-runtime.ts:571-584,640-752`、`session/index.ts:405-455` | `Session.fork` 未接受/写入 `metadata` 和 `title`，导致 `delegation.readOnly` 与 `delegation.kind` 丢失；`managedSubagentStore` 为纯内存 `Map`，无 SQLite 投影回源 | 早期仅将 `spawn` 路径接入 `metadata: delegationMetadata`，未将 `fork` 纳入同构元数据契约，且未利用已有 `session` 表的 `parent_id` 索引 |
| 5 | `permission_decision` 空洞与 `HarnessPort` 控制缝缺口 | `session_event`、Rollout 投影与 `HarnessEventKind` 均声明了 `permission_decision`，但真实运行计数恒为 0；`HarnessPort` 无法审批 `ask` 挂起请求，且 `compact` 与 HTTP `/summarize` 分叉 | `permission/authority.ts:584,1137-1198`、`runtime/harness-protocol.ts:21-82`、`session/harness-driver.ts:128-160`、`server/routes/session.ts:1842-1875` | 权限账本提交事务未调用 `SessionEventLog.appendInTransaction`；`HarnessOpSchema` 缺少 `permission_reply`；`harness-driver` 的 `compact` 未清理 rewind 游标也未按 `result_mode: "summary"` 精确结算 | `SessionEventLog` 落地时仅接入了消息/工具/控制行，尚未把权限权威和全部控制路由收口到同一驱动 |
| 6 | 微内核二级依赖泄漏与 Prompt 硬编码 | `runtime/agent-loop.ts` 与 `runtime/turn-budget.ts` 传递依赖 45 个业务域文件；`system.txt` 在 CLI/WebUI 下仍自称 `Tauri WebView` | `runtime/turn-budget.ts:14`、`tool/surface-resolver.ts:22,333-430`、`session/prompt/system.txt:3` | `turn-budget.ts` 仅为复用 `prepareProviderTool` 引入了聚合全部业务域的 `surface-resolver.ts`，且 `surface-resolver.ts` 依赖整个 `mcp/index.ts` | `check:module-topology` 仅限制了顶层直接前缀，未拦截经由 `surface-resolver.ts` 的 2-hop 传递引入 |

### 1.2 横向共性审计（并发、重启恢复、多项目隔离与终态收敛）

- **并发与事务原子性**：
  - `PermissionAuthority` 的慢路径 `settleDecisionInTransaction` 与快路径 `Database.immediateTransaction` 已持有 SQLite 立即写锁；仅在 `won === true`（决策槽位 CAS 胜出）或快路径首写成功时同事务追加 `session_event`，确保并发重复回复/竞争不会写入重复 `permission_decision` 事件，且回滚时账本与事件日志一致回滚。
  - `PersistentShellRegistry.execute` 在入口与 `runTask` 队列出队处双重比对 `sandboxFingerprint`，防止并发队列等待期间因前序策略切换导致后续命令误落入旧壳。
- **重启恢复与终态收敛**：
  - `SubagentRuntime` 在 `Instance` 释放或进程重启后从 SQLite 读取 `parent_id = parentSessionID` 且 `metadata.delegation.kind = 'session-local'` 的未删除子会话，结合最新消息与文本 Part 推导真实终态（已完成带 handoff -> `completed`；含 `AbortedError` -> `aborted`；含其他错误 -> `error`；无完成态但已无内存活跃句柄 -> `aborted`，原因显式标注中断，绝不伪造成功或滞留 `running`）。
  - `SessionHarnessDriver.submit({ type: "compact" })` 与 `POST /:sessionID/summarize` 共享唯一摘要结算路径：若当前无运行中 Prompt 拥有者，走 `SessionPrompt.loop({ sessionID, result_mode: "summary", summary_source_message_id, summary_control_id })` 精确返回 `summaryMessageID` 与 `validSummary`。
- **多项目与删除会话隔离**：
  - `appendPermissionDecisionEventInTransaction` 严格检查 `SessionTable` 存活且 `protocol_event` 无 `session.deleted`，兼容历史项目删除后保留权限账本的架构不变量；
  - `HarnessOp("permission_reply")` 校验待决 `request.sessionID === sessionID`，拒绝跨会话审批；
  - `SubagentRuntime` SQLite 投影按活跃 `project_id`（及 `session.deleted` 排除）过滤，杜绝跨项目串读。

---

## 2. 六大支柱详细实施方案

### 支柱一：同前缀热缓存压缩预算校准与重复锚点消重

- **文件**：`packages/opencorvus/src/session/compaction.ts`
- **改动**：
  1. 新增常量 `SAME_PREFIX_BUDGET_SAFETY_FACTOR = 0.96` 与纯函数 `samePrefixCompactionBudget(usableBudget)`（`Math.max(MIN_COMPACTION_INPUT_TOKENS, Math.floor(usableBudget * SAME_PREFIX_BUDGET_SAFETY_FACTOR))`），暴露于 `SessionCompaction.TestHooks`。
  2. 明确 `isOverflow = input.overflow === true || compactionPart?.overflow === true`；仅在 `!isOverflow` 时评估同前缀候选，并采用 `candidateBudget.totalTokensEst <= samePrefixBudget` 判断是否命中。
  3. 仅当 `dispatchAnchorMessage` 未被包含时才在同前缀提示中附带 `<dispatch-anchor-reference>`；当 `dispatchAnchorMessage` 已位于 `prefixSourceMessages[0]` 时，用无 `dispatchAnchor` 参数的 `buildPrompt(...)` 构造 `samePrefixStaticPrompt`，消除重复文本。
  4. 记录结构化日志 `compaction-mode-selected`，携带 `mode`（`"same-prefix" | "xml-single-pass" | "xml-chunked-map-reduce"`）、`overflow`、`candidateTokensEst`、`samePrefixBudget`、`inputBudget`、`usableBudget`。

### 支柱二：`apply_patch` 工作区权限授权模式对齐

- **文件**：`packages/opencorvus/src/permission/invocation.ts`、`specs/current/architecture/security-permission.md`
- **改动**：
  1. `buildGrantPattern` 中将工作区写操作集合由 `edit | write` 扩展为 `edit | write | apply_patch`：当全部解析出的目标路径均位于项目工作区内时，返回 `{ kind: "filesystem_workspace", operation: input.toolName, workspace_root: root }`；否则保持 `{ kind: "filesystem_path", operation: input.toolName, paths }`。
  2. 同步更新 `specs/current/architecture/security-permission.md` 中 `filesystem_workspace` 条目说明。

### 支柱三：持久 Shell 沙箱策略指纹防漂移与协议净化

- **文件**：`packages/opencorvus/src/sandbox/index.ts`、`packages/opencorvus/src/shell/persistent-shell.ts`、`packages/opencorvus/src/tool/bash.ts`
- **改动**：
  1. `sandbox/index.ts` 新增 `Sandbox.policyFingerprint(rawPolicy, options?: { executionCapsuleActive?: boolean }): string`，基于 `sha256` 对规范化后的安全边界字段（不含瞬时 `cwd`）生成确定性指纹。
  2. `shell/persistent-shell.ts`：
     - 为 `PersistentShellSpawnInput`、`ManagedPersistentShell` 与 `PersistentShellSnapshot` 增加 `sandboxFingerprint?: string` 和 `sandboxBackend?: string`；
     - `execute()` 与 `runTask()` 在已有壳的 `sandboxFingerprint` 与本次输入不匹配时自动销毁旧壳并冷启新壳；
     - 删除 `buildPersistentPosixWorkerScript` 中未使用的 `__oc_wd` / `tr '|' ' '` 死分支，将控制帧头简化为 `__OC_BEGIN__ <token> <lines>`。
  3. `tool/bash.ts`：
     - 计算 `sandboxFingerprint` 并检查 `sandboxPolicyDrifted`；仅当 `!sandboxPolicyDrifted && params.reset_shell !== true` 时 `reusingPersistentShell = true`；
     - 策略漂移时置 `reset: true`，传递新 `sandboxFingerprint` 与真实 `sandboxBackend`（并在输出 metadata 注明因沙箱策略变更已重建壳进程）；复用时日志输出真实 `existingPersistentShell.sandboxBackend` 并附 `persistentShellReused: true`。

### 支柱四：`SubagentRuntime` `fork_context` 权限持久化修复与跨重启 SQLite 投影

- **文件**：`packages/opencorvus/src/session/index.ts`、`packages/opencorvus/src/runtime/subagent-runtime.ts`、`packages/opencorvus/src/tool/delegate-agent.ts`
- **改动**：
  1. `session/index.ts`：`Session.fork` 输入 schema 新增可选 `title?: string` 与 `metadata?: Record<string, unknown>`；非 `side-chat` 分叉时透传给 `prepareNext`（默认仍沿用 `getForkedTitle(original.title)`）。
  2. `runtime/subagent-runtime.ts`：
     - `SubagentForkInput` 新增可选 `title?: string` 与 `metadata?: Record<string, unknown>` 并透传给 `Session.fork`；
     - 新增纯 SQLite 同步投影辅助函数（读取 `SessionTable` + `MessageTable` + `PartTable`，过滤 `parent_id = parentSessionID`、`project_id`、`session.deleted` 与 `metadata.delegation.kind === "session-local"`），在 `listManagedRuns`、`getManagedRun`、`waitManagedRuns` 与 `cancelManagedRun` 中以“内存活跃句柄优先 + SQLite 持久记录补齐”的方式对外提供一致快照，零 schema 迁移。
  3. `tool/delegate-agent.ts`：`forkContext` 分支调用 `SubagentRuntime.fork` 时传入 `title: \`Delegated (fork): ${input.instruction!.slice(0, 72)}\`` 与 `metadata: delegationMetadata`，确保 `readOnly`、`forked`、`model` 持久落库并在 `resume` 与重启后完整保留。

### 支柱五：`permission_decision` 原子事件流与 `HarnessPort` 控制面收口

- **文件**：`packages/opencorvus/src/permission/authority.ts`、`packages/opencorvus/src/runtime/harness-protocol.ts`、`packages/opencorvus/src/session/harness-driver.ts`、`packages/opencorvus/src/server/routes/session.ts`、`specs/current/architecture/02-data.md`、`specs/current/architecture/security-permission.md`
- **改动**：
  1. `permission/authority.ts`：引入 `SessionEventLog`，封装 `appendPermissionDecisionEventInTransaction`（校验会话存在且未记录 `session.deleted`），在 `settleDecisionInTransaction`（仅 `won === true` 时）与快路径 `denied` / `allowed_once` 提交事务内原子写入 `kind: "permission_decision"` 事件。
  2. `runtime/harness-protocol.ts`：`HarnessOpSchema` 新增 `permission_reply`（`requestID`、`decision: "allow_once" | "allow_task" | "allow_project" | "deny"`、`actorID?`、`message?`）。
  3. `session/harness-driver.ts`：
     - 实现 `case "permission_reply"`：查询待决请求并验证 `request.sessionID === sessionID` 后调用 `PermissionAuthority.reply`，返回 `requestID`、`decision`、`eventID`；
     - 升级 `case "compact"`：调用 `clearRewindCursorForSession(sessionID)`，定位最新 `user` 消息并创建 `SessionCompaction.create(...)`；当会话当前无运行中 Prompt 拥有者时，通过 `SessionPrompt.loop({ sessionID, result_mode: "summary", summary_source_message_id: lastUser.info.id, summary_control_id: control.id })` 精确结算，返回 `controlID`、`kind`、`summaryMessageID`、`validSummary`。
  4. `server/routes/session.ts`：`POST /:sessionID/summarize` 改经 `SessionHarnessDriver.open(sessionID).submit({ type: "compact", model: { providerID: body.providerID, modelID: body.modelID }, auto: body.auto, focus: body.focus, wait: true })` 执行并返回 `receipt.detail?.validSummary === true`；同步将 `POST /:sessionID/fork` 的公开请求体白名单收紧为 `Session.fork.schema.pick({ messageID: true, purpose: true })`，避免将内部 `metadata`/`title` 暴露给公开 HTTP OpenAPI 契约。
  5. 同步更新 `02-data.md` 与 `security-permission.md`。

### 支柱六：切断 `runtime/*` 经 `surface-resolver.ts` 的二级业务域泄漏与去宿主化 `system.txt`

- **文件**：新建 `packages/opencorvus/src/mcp/app-binding.ts`、`packages/opencorvus/src/tool/provider-tool.ts`；修改 `packages/opencorvus/src/mcp/index.ts`、`packages/opencorvus/src/tool/surface-resolver.ts`、`packages/opencorvus/src/runtime/turn-budget.ts`、`packages/opencorvus/script/check/module-topology.ts`、`packages/opencorvus/src/session/prompt/system.txt`
- **改动**：
  1. 新建零业务域叶子 `src/mcp/app-binding.ts` 持有 `appToolBindings`、`toolAuthorityBindings`、`exactToolAssertions` 及其读写/复制原语；`src/mcp/index.ts` 复用并原样重导出，保持单一事实源。
  2. 新建叶子 `src/tool/provider-tool.ts` 承载 `ProviderToolSource`、`ToolInputSchemaError`、`providerBoundInputSchema` 与 `prepareProviderTool`（仅依赖 `ai`、`@/provider/schema`、`@/session/message`、`@/tool/execution-mode`、`@/mcp/app-binding`、`@/util/log`）；`src/tool/surface-resolver.ts` 原样重导出以保持公开接口兼容。
  3. `src/runtime/turn-budget.ts` 改为从 `@/tool/provider-tool` 导入 `prepareProviderTool`。
  4. `script/check/module-topology.ts` 将 `"packages/opencorvus/src/tool/surface-resolver.ts"` 加入 `runtime/agent-loop.ts` 与 `runtime/turn-budget.ts` 的 `forbiddenTargetPrefixes` 门禁。
  5. `src/session/prompt/system.txt` 首段将 `"rendered in a rich overlay UI (Tauri WebView)"` 调整为客户端中立的 `"rendered in an OpenCorvus client surface (desktop UI, web UI, or CLI)"`。

---

## 3. 验证计划

1. **新增正向契约测试**（`packages/opencorvus/test/harness-deep-hardening.test.ts`）：覆盖上述六大支柱全部正向契约及明确错误拒绝契约（如跨会话 `permission_reply` 拒绝、越界 `apply_patch` 不获得 `allow_project`、只读分叉子代理 `resume` 保持只读拒绝写工具）。
2. **受影响测试回归**：运行 `harness-deep-hardening.test.ts`、`sota-harness-p0-p1-overhaul.test.ts`、`sota-harness-deep-overhaul.test.ts`、`harness-convergence-subtraction.test.ts`、`harness-p0-p1-modernization.test.ts`、`sota-harness-context-parallel-patch.test.ts`、`session/session-event-log.test.ts`、`runtime/subagent-runtime.test.ts`、`runtime/agent-loop.test.ts`、`compaction-integrity.test.ts`。
3. **仓库静态与架构门禁**：`typecheck`、`check:module-topology -- --index`、`check:package-topology`、`check:database-migrations`、`check:control-state-redundancy`、`check:control-lease-owners`、`check:architecture-index`、`check:expert-squad-topology`、`check:expert-squad-capabilities`、`api:routes-check`、`docs:check`、`check:dead-code`。
4. **隔离真实端到端（E2E）验收**：
   - 使用独立临时 `OPENCORVUS_HOME`、独立临时 Git 工作区与本地流式 OpenAI-Compatible SSE 测试服务启动真实 `bun run --cwd packages/opencorvus dev serve --hostname 127.0.0.1 --port <ephemeral>`；
   - 真实验证：`GET /global/health` 与 `GET /ui`、`ask` 模式 `apply_patch` 挂起 -> `allow_project` 审批 -> 同工作区第二文件 `apply_patch` 免审复用 -> `session_event` / CLI `session events` 实测 `permission_decision` 计数 > 0、`bash(shell_id)` 复用与沙箱配置变更自动重置、`POST /session/:id/summarize` 摘要收敛、`delegate_agent(fork_context: true, read_only: true)` 的 `list` 与 `resume` 端到端闭环。

---

## 4. 实施与验收证据

### 4.1 聚焦契约测试与回归测试结果

- `bun test --cwd packages/opencorvus test/harness-deep-hardening.test.ts`：**6 pass, 0 fail (86 expect() calls)**，覆盖六大支柱全部正向与显式错误拒绝契约。
- `bun test --cwd packages/opencorvus test/compaction-integrity.test.ts test/harness-convergence-subtraction.test.ts test/sota-harness-deep-overhaul.test.ts test/sota-harness-context-parallel-patch.test.ts test/sota-harness-alignment.test.ts test/session/session-event-log.test.ts test/runtime/agent-loop.test.ts`：全部通过。
- `bun test --cwd packages/opencorvus test/runtime/subagent-runtime.test.ts`：**3 pass, 0 fail (15 expect() calls)**。
- `bun test --timeout 30000 --cwd packages/opencorvus test/sota-harness-p0-p1-overhaul.test.ts`：**7 pass, 0 fail (80 expect() calls)**。
- `bun test --timeout 30000 --cwd packages/opencorvus test/permission-fast-path.test.ts test/permission-two-mode.test.ts`：**29 pass, 0 fail (133 expect() calls)**。
- `bun test --cwd packages/opencorvus test/permission-ledger-facts.test.ts test/permission-resource-description.test.ts`：**8 pass, 0 fail**。

### 4.2 静态检查、架构拓扑与死代码门禁

- `bun run --cwd packages/opencorvus typecheck`：退出码 `0`。
- `runtime/agent-loop.ts` 与 `runtime/turn-budget.ts` 传递依赖审计：向 `orchestrator/`、`engine/`、`mission/`、`expert-squad/`、`scheduler/`、`protocol/`、`agent/`、`build/`、`tool/surface-resolver.ts` 的禁用依赖由 46 条降至 **0 条**。
- `bun run check:sdk-imports`：`sdk import check passed (OpenCorvusClient)`。
- `bun run check:ai-runtime`：`ai runtime check passed (ai v7, provider v4, provider-utils v5, OpenRouter v3)`。
- `bun run check:database-migrations`：`OCV2 (0x4f435632) target version 1, in-memory SQLite replay matches SCHEMA_DDL`。
- `bun run check:package-topology`：`10 workspace packages, no dependency or generation cycle, bun.lock inputs aligned`。
- `bun run check:architecture-index`：`20 current documents indexed, every link live`。
- `bun run check:control-state-redundancy`：`57 tables; 7 allowed fact classes`。
- `bun run check:control-lease-owners`：`17 owners, 24 acquire sites, all declared`。
- `bun run check:expert-squad-topology`：`122 manifests, 135 workflows`。
- `bun run check:expert-squad-capabilities`：`122 validated, 0 invalid`。
- `bun run api:routes-check`：`6 rules and route inventory clean across 36 files`（`packages/sdk/openapi.json` 零漂移）。
- `bun run docs:check`：`362 ops, 26 groups`。
- `bun run check:dead-code`（knip）：退出码 `0`。
- `bun run check:module-topology -- --index`：暂存本任务提交索引后验证通过（见提交前门禁校验）。

### 4.3 隔离真实端到端（E2E）验收实测

在独立临时 `OPENCORVUS_HOME`、独立临时 Git 工作区与本地流式 OpenAI-Compatible SSE 模型服务下，启动真实 `bun run --cwd packages/opencorvus dev serve --hostname 127.0.0.1 --port 49209` 与独立 CLI 进程完成五项实测（全部通过，耗时 44s，退出码 `0`）：

1. **服务与 Web UI 存活**：`GET /global/health` 返回 `200 OK`；`GET /ui` 返回 `200 OK` HTML（10,205 字节）。
2. **Flow A（`ask` 模式 `apply_patch` 项目授权复用 + CLI `permission_decision` 事件流）**：首次修改 `alpha.txt` 在 `ask` 模式下挂起，`GET /permission` 呈现 `grant_pattern.kind = "filesystem_workspace"` 与 `allow_project` 选项；经 `POST /permission/:id/reply` 批准 `allow_project` 后，第二次 `apply_patch` 修改 `beta.txt` 自动免审放行且两文件均落盘；独立 CLI `session events <sessionID>` 实测读出 2 条原子写入的 `permission_decision` 事件（`grant_created` + `grant_used`）。
3. **Flow B（`POST /session/:id/summarize` 经 `SessionHarnessDriver` 收口）**：调用摘要接口返回 `200 OK (true)`，独立 CLI `session events` 读出真实 `compaction_checkpoint` 事件。
4. **Flow C（持久 Shell 复用与沙箱策略漂移自动重建）**：同一 `shell_id` 在策略不变时跨步保留环境变量 `E2E_KEEP=sticky42`；经 `PATCH /config` 收紧 `sandbox.allowed_domains` 后，下一次同 `shell_id` 调用自动销毁旧壳并在新沙箱下冷启（`E2E_KEEP` 清零为 `CLEAN_AFTER_DRIFT`，输出明确记录 `reset due to sandbox policy change`）。
5. **Flow D（`delegate_agent(fork_context: true, read_only: true)` 权限持久化）**：`spawn` 后经 `list` 查得 `readOnly: true, forked: true, status: "completed"`，随后未重传 `read_only` 的 `resume` 仍向子会话流式模型严格下发纯只读工具面（`capability_search,code_intel,glob,read,run_script,search_code,todo,webfetch,websearch,skill`，无 `bash`/`edit`/`write`/`apply_patch`）。
6. **Flow E（真实进程重启后子代理 SQLite 恢复）**：强制终止首个 `dev serve` 进程并在全新端口重启全新 `serve` 进程（内存完全清空），执行 `delegate_agent(action: "list")` 成功从 SQLite 重建已完成的只读分叉子会话及其 `RESUMED_AUDIT_HANDOFF` 交接文本。

