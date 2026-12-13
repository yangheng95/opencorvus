# SOTA Harness 第二阶段按优先级递进重构方案（P0 推理思维链同轮/跨轮连续性与默认沙箱零出站网络锁死、P1 前缀缓存安全的水位线观察微压缩 + 双语法 Shell AST `execpolicy` + 子代理 Worktree 物理隔离、P2 跨文件增量 LSP 诊断与 Rollout 量化基准评分卡）

- **日期**：2026-12-13
- **状态**：已完成
- **前置关联规格与当前架构**：
  - [SOTA Harness 第一阶段深度对齐与架构收敛重构方案](2026-12-13-sota-harness-unified-shell-ptc-escalation-protocol-overhaul.md)
  - [扩展入口架构](../../current/architecture/04-extensions.md)
  - [安全与权限边界](../../current/architecture/security-permission.md)
  - [Provider 与模型消息转换架构](../../current/architecture/06-provider.md)

---

## 0. Recall（原始要求、权威榜样依据、硬约束与全仓搜索证据）

### 0.1 用户原始要求

1. 上一轮追问：「如何继续对齐 sota 呢」
2. 本轮指令：**「根据优先级逐步推进，做方案要有依据和榜样」**。

### 0.2 外部权威榜样（Role Models）与文献/协议依据

| 优先级与支柱 | 对标 SOTA 榜样与权威文献 / 官方规范 | 核心工程定律与可验证事实 |
|---|---|---|
| **P0-1**：Thinking / Extended Thinking 思维链（CoT，Chain-of-Thought）与工具签名连续性 | **DeepSeek 官方 Thinking Mode + Tool Calls 规范**（`api-docs.deepseek.com/guides/thinking_mode`）、**Anthropic Claude Extended Thinking + Tool Use 规范**（`thinking` + `signature` 块完整性）、**Google Gemini 2.5/3 Thinking**（`tool-call` `thoughtSignature`） | 1. 在启用 `tools` 的多步循环中，每条携带 `tool_calls` 的 `assistant` 消息**必须**原样回传当步生成的 `reasoning_content` / `thinking`（含加密 `signature`）及 `tool_call` 元数据，遗漏会直接触发 DeepSeek / Anthropic / Gemini `HTTP 400` 校验拒绝并打断推理链；<br>2. 同轮内内存续跑消息必须与下一轮从 SQLite（关系型嵌入式数据库）水合的 `Message.toModelMessages` 保持 100% 字节一致，否则第 2 步与第 2 轮之间会发生 KV Cache（Key-Value Cache，键值缓存）前缀断裂。 |
| **P0-2**：非内核网络隔离宿主的默认沙箱零出站代理锁死 | **OpenAI Codex `codex-rs/sandboxing`**（跨平台 `allow_network: false` 默认零外网出站语义）、**Anthropic Claude Code Sandbox Network Proxy** | 当沙箱策略为 `read-only` 或 `workspace-write` 且 `allowNetwork: false` 时，即使 `allowedDomains` 为空数组 `[]`（表示拒绝一切外部域名），在缺少内核网络命名空间的宿主（如 Windows 默认 `windows-process-tree-only`）也必须启动本地 SSRF（Server-Side Request Forgery，服务端请求伪造）防护代理并注入 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY`（返回 `403`），配合上一阶段落地的 `sandbox_permissions: "require_escalated"` 形成「默认断外网 → 审批后单次放行」闭环。 |
| **P1-1**：KV Cache 安全的水位线锁存观察微压缩（Observation Micro-Compaction） | **JetBrains Research / NeurIPS 论文** *The Complexity Trap: Simple Observation Masking Is as Efficient as LLM Summarization for Agent Context Management*、后续系统研究 *Context Has a Price: Adding and Removing Context for LLM Coding Agents under Prefix Caching*、**Anthropic Messages API `clear_tool_uses_20250919`** | 1. 环境工具观察约占编码 Agent 上下文 Token 的 ~84%，确定性观察遮蔽（Observation Masking）在 SWE-bench Verified 上的解决率与昂贵的 LLM 摘要持平且零额外模型调用、零摘要幻觉；<br>2. **前缀缓存铁律**：绝不能在每一步动态修改不同历史位置的工具输出（Retrospective Per-Step Masking 会每步击穿 KV Cache，导致重预填充成本反超节省量）；必须在跨越软水位线（如 68% 可用预算）时**一次性批量锁存不可变水位游标 `cutoffMessageID`**，对冷区大输出打标并在后续几十步保持新前缀恒定。 |
| **P1-2**：双语法（PowerShell + POSIX）Shell AST（Abstract Syntax Tree，抽象语法树）与 `execpolicy` 风险分级 | **OpenAI Codex `codex-rs/execpolicy`**（PowerShell / Bash 命令解包、重定向识别、只读安全命令与破坏性命令分级） | 1. Windows PowerShell（`pwsh`/`powershell`）的管道、调用运算符 `&`、`$env:VAR=...` 与文件写 cmdlet（`Out-File`/`Set-Content`）不能仅靠 `tree-sitter-bash` 解析；<br>2. 破坏性命令（如 `rm -rf`、`Remove-Item -Recurse -Force`、`git reset --hard`、`git clean -f`、`git push --force`）必须升级为 `destructive` 效果类，严禁赋予项目级永久免审授权（`allow_project`）。 |
| **P1-3**：通用子代理 `delegate_agent(isolation: "worktree")` 物理隔离与实时子轨迹流 | **Anthropic Claude Code Subagents (`isolation: "worktree"`)**、**OpenAI Codex 并行 Worktree Worker** | 并行派生的可写子代理若共享主工作树会发生文件覆写与 Git 索引争用；提供可选 `isolation: "worktree"` 让子代理在独立临时 Git Worktree 中运行，无改动自动销毁回收、有改动返回精确变更清单与补丁，并将子会话 `SessionEventLog` 实时进度透传至父工具 `metadata`。 |
| **P2-1 & P2-2**：自动激活跨文件增量 LSP（Language Server Protocol，语言服务器协议）诊断与 Rollout 量化基准评分卡 | **Cursor / Windsurf Semantic Edit Loop**（编辑后即时跨文件类型错误回馈）、**OpenAI Codex Rollout Recorder & SWE-bench 轨迹评估** | 1. 修改导出类型/函数签名后，驻留 LSP 服务推送的其他已打开/关联文件诊断应一并有界回馈给模型，无需每次耗时 40 秒跑全量 `tsc`；<br>2. Harness 演进需要基于持久化 `SessionEventLog` 的确定性评分卡（度量首轮开销、缓存命中率、每轮平均步数、工具错误率、PTC 压缩比与微压缩节省量）。 |

### 0.3 仓库内部代码级取证与根因定位

1. **P0-1 根因**（`packages/opencorvus/src/runtime/tool-pipeline.ts:273-294`、`src/session/processor.ts:1473-1488,2139-2145`、`src/provider/vendor-messages.ts:200-229`）：
   - `SessionProcessor` 在第 1 阶段流式接收 `reasoning-start/delta/end` 并落库后，进入第 2 阶段执行本地工具，随后在第 2139 行调用 `buildFollowUpToolStepMessages({ text: stepTextBuffer, calls: batchCalls, outcomes, tools })` 构造同轮第 2 步的 `currentMessages`；
   - `buildFollowUpToolStepMessages` **完全丢弃了当步流式产出的 `reasoning` 块（及其 `providerMetadata` 中的 Anthropic `signature` / OpenAI 推理元数据）以及 `call.providerMetadata`（Gemini `thoughtSignature`）**！导致同轮第 2 步不仅违反 Thinking 模型协议，而且与下一轮从数据库 `Message.toModelMessages` 重建的消息字节不一致，造成第 2 步与第 2 轮之间的 KV Cache 必然失效；
   - 此外 `vendor-messages.ts:222` 对完全没有 `reasoning` 且无 `existingReasoningText` 的历史普通文本 `assistant` 消息也无条件注入了空字符串 `[field]: ""`。
2. **P0-2 根因**（`packages/opencorvus/src/tool/bash.ts:506-528`）：
   - 第 509 行存在判断 `sandboxPolicy.allowedDomains.length > 0`。在 macOS/Linux 上 `allowedDomains: []` 由内核 `seatbelt`/`bwrap` 直接断网；但在 Windows 默认 `workspace-write`（`windows-process-tree-only`，`networkIsolation: false`）下，`allowedDomains: []` 导致 `startSandboxNetworkProxy` 被跳过，`childEnv` 未注入任何代理限制，`curl`/`git`/`npm`/`bun`/`pip` 实际拥有完全开放的外网访问。
3. **P1-1 根因**（`packages/opencorvus/src/session/message.ts:595,1532`、`src/session/tool-part-facts.ts:25`、`src/session/index.ts:2538-2544`）：
   - 全仓搜索 `rg -n "contextPruning" packages/` 证实：`Message.ToolPart.contextPruning`（`ToolContextPruning.Receipt`）、OpenAPI Schema、前端 `InlineToolPart.tsx:523` 披露徽章及 `Message.toModelProjection` 投影读取器均已完备，但**全仓没有任何写入端**；
   - 同时 `ToolPartOutcomeTable` 为不可变事实表（二次覆写会抛 `HostProcessingFaultError`），因此观察微压缩不能篡改 `ToolPartOutcomeTable`，而应以追加式 `SessionEventLog`（`kind: "session_control"`，`control_kind: "observation_micro_compaction"`）持久化水位游标事实，并在模型输入投影前确定性挂载 `part.contextPruning`。
4. **P1-2 根因**（`packages/opencorvus/src/permission/shell-scope.ts:137-266`、`src/permission/invocation.ts:406-430,480-505`）：
   - `shell-scope.ts` 无视 `input.shell` 类型，一律用 `tree-sitter-bash` 解析，导致合法的 PowerShell 语法常因 `rootNode.hasError` 降级为 `parse_mode: "raw"`（无法生成 `shell_prefix` 授权）；
   - `invocation.ts` 将所有 `bash` 调用固定归为 `effectClass: "process"`，使 `rm -rf`、`Remove-Item -Recurse -Force`、`git reset --hard`、`git clean -fd`、`git push --force` 也能获得 `projectGrantEligible: true`（允许误点 `allow_project` 永久放行破坏性命令）。
5. **P1-3 根因**（`packages/opencorvus/src/tool/delegate-agent.ts:21-108,350-480`）：
   - `DelegateAgentParameters` 没有 `isolation` 选项，所有子会话固定绑定 `Instance.directory`，且运行期未订阅子会话 `SessionEventLog` 向父工具 `ctx.metadata` 推送实时工具进度。
6. **P2-1 & P2-2 根因**（`packages/opencorvus/src/lsp/manager.ts:280-301`、`src/lsp/client.ts:105`、`src/session/event-log.ts`、`src/cli/cmd/session.ts`）：
   - `lsp/manager.ts:282` 写了 `if (!activeClients.has(key) && !hasExplicitServer) return ""`，导致在默认配置下只要未先调过 `code_intel`，`edit`/`write`/`apply_patch` 永远不会自动拉起已安装的内置语言服务器，且未读取 `LspClient.diagnosticsByUri` 中语言服务器已推送的跨文件错误诊断；
   - `SessionEventLog` 已有 `projectSummary` 与 `projectTimeline`，但尚缺面向 SOTA Harness 度量的量化评分卡（`evaluateHarnessScorecard` 与 `session rollout --benchmark`）。

### 0.4 硬约束与边界核对

- **严守工作区安全**：绝不触碰或暂存并行工作区改动（`packages/overlay/**`、`specs/current/architecture/07-panel.md`、`specs/records/2026-12/2026-12-12-sol-loop-reliability.md`、`script/video/**`、`specs/artifacts/**`）。
- **零数据库迁移、零 OpenAPI 破坏、零负向测试、零 UI（User Interface，用户界面）自动化测试、零合成消息**。
- **保留既有安全不变量**：保留 `test/os-sandbox.test.ts:187-202` 中显式请求内核文件系统隔离而宿主无内核隔离时的 `SANDBOX_UNAVAILABLE` Fail-Closed（失败即拒绝）行为；保留 `ToolPartOutcomeTable` 不可变写入契约。

---

## 1. 按优先级分波次详细设计方案（P0 → P1 → P2）

### 第一波（P0）：推理思维链连续性与默认沙箱零出站网络锁死

1. **P0-1：同轮多步 `reasoning` + `tool-call` 签名无损透传（`src/runtime/tool-pipeline.ts`、`src/session/processor.ts`、`src/provider/vendor-messages.ts`）**
   - 在 `runtime/tool-pipeline.ts`：
     - 扩展 `buildFollowUpToolStepMessages` 输入支持 `reasoning?: readonly { text: string; providerMetadata?: Record<string, unknown> }[]`；
     - 在构造 `assistantContent` 时，按标准顺序依次写入：
       1) `{ type: "reasoning", text: r.text, ...(r.providerMetadata ? { providerOptions: r.providerMetadata } : {}) }`（对齐 AI SDK `convertToModelMessages` 从 `UIMessage` `providerMetadata` 到 `ModelMessage` `providerOptions` 的标准映射，完整保留 Anthropic `signature`、OpenAI 推理元数据与 DeepSeek `reasoning_content`）；
       2) `{ type: "text", text: input.text }`（若非空）；
       3) `{ type: "tool-call", toolCallId, toolName, input, ...(call.providerMetadata ? { providerOptions: call.providerMetadata } : {}) }`（完整保留 Gemini 2.5/3 `thoughtSignature` 等调用级元数据）。
   - 在 `session/processor.ts`：
     - 与 `stepTextBuffer` 同生命周期维护 `stepReasoningParts: Array<{ text: string; providerMetadata?: Record<string, unknown> }>`（每步开始时重置，Attempt 重试回滚时同步清空）；
     - 在 `reasoning-end`（及流结束前未闭合的 `reasoningMap` 兜底结算）按序记录非空或携带签名元数据的 `reasoning` 块，并在第 2139 行传入 `buildFollowUpToolStepMessages`；
   - 在 `provider/vendor-messages.ts`：
     - 在 `interleavedReasoning` 中：当 `assistant` 消息包含 `reasoning` Part、已有 `existingReasoningText` 或包含 `tool-call` Part（满足 DeepSeek Thinking Mode 工具调用必填约束）时写入 `[field]: reasoningText`，避免向完全无关的纯文本历史消息无意义注入额外空字段。

2. **P0-2：非内核网络隔离宿主默认沙箱零出站代理锁死（`src/tool/bash.ts`）**
   - 在 `tool/bash.ts` 计算沙箱网络代理启动条件时：
     - 将原本仅在 `sandboxPolicy.allowedDomains.length > 0` 时启动代理，升级为：当 `!reusingPersistentShell && sandboxPolicy.mode !== "full-access" && !sandboxPolicy.allowNetwork && !executionCapsuleActive` 且（`sandboxPolicy.allowedDomains.length > 0` **或** `!detectedSandboxBackend?.networkIsolation`）时，一律启动 `Sandbox.startSandboxNetworkProxy({ allowedDomains: sandboxPolicy.allowedDomains })` 并注入 `proxyEnv()`（`HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY` 及清空 `NO_PROXY`）；
     - 由此在 Windows 默认 `workspace-write` 模式下，`allowedDomains: []` 会将所有代理感知命令导向本地零放行代理（返回 `403 Forbidden`），而当命令经 `sandbox_permissions: "require_escalated"` 获批（`mode: "full-access", allowNetwork: true`）时自动解除代理锁死。

---

### 第二波（P1）：水位线观察微压缩、双语法 Shell AST `execpolicy` 与子代理 Worktree 物理隔离

3. **P1-1：KV Cache 安全的水位线锁存观察微压缩（`src/session/observation-micro-compaction.ts`、`src/session/loop.ts`）**
   - 新增纯确定性模块 `src/session/observation-micro-compaction.ts`（`SessionObservationMicroCompactor`）：
     - **触发水位**：默认软水位 `MICRO_COMPACTION_TRIGGER_RATIO = 0.68`（远低于 `0.90` 全量 LLM 摘要水位），保护尾部最近 `MIN_PROTECTED_TAIL_USER_TURNS = 2` 个用户轮次（及 `ContextBudget.preserveRecent` 预算内的最新消息）绝不裁剪；
     - **候选范围**：仅限已完成（`state.status === "completed"`）、工作区只读观察型工具（`isWorkspaceReadOnlyBuiltin(part.tool, part.state.input)` 为 `true`，如 `read`、`search_code`、`glob`、`list`、`code_intel`、`webfetch` 等）且字符数 `> DEFAULT_MICRO_COMPACTION_POLICY.threshold_chars`（`4,000` 字符，保留头 `1,200` + 尾 `800` 字符，其中天然包含 `Truncate.output` 落盘的 `outputPath` 尾部提示，模型随时可按行重读原件！）；
     - **持久化单源与缓存恒等**：
       1) 先从 `SessionEventLog.list(sessionID, { kinds: ["session_control"] })` 读取当前最新压缩点之后已记录的 `control_kind === "observation_micro_compaction"` 事件，将历史已锁存的 `(partID -> ToolContextPruning.Receipt)` 原样投影到内存 `msgs`（跨轮、跨重启 100% 幂等，绝不移动旧前缀字节）；
       2) 估算当前消息列表字符/Token 总量；仅当尚未覆盖的活跃上下文跨过 `68%` 软水位且冷区可释放字符数 `>= MIN_BATCH_SAVINGS_CHARS`（`8,000` 字符）时，在单个数据库事务内向 `SessionEventLog` 追加一条 `observation_micro_compaction` 事件（记录 `cutoff_message_id`、`policy`、`receipts`、`chars_saved`），并同步投影至当前 `msgs`。

4. **P1-2：双语法（PowerShell + POSIX）Shell AST 解析与 `execpolicy` 破坏性命令分级（`src/permission/powershell-ast.ts`、`src/permission/shell-scope.ts`、`src/permission/invocation.ts`）**
   - 新增零外部进程依赖的 `src/permission/powershell-ast.ts`：
     - 完整词法/语法扫描 PowerShell 单引号字面串（`''` 转义）、双引号串（`` ` `` 反引号转义与 `$(...)` 子表达式检测）、Here-String（`@'...'@` / `@"..."@`）、行注释 `#` 与块注释 `<#...#>`、管道 `|`、语句分隔 `;` / `\n`、环境变量赋值 `$env:NAME = ...`、调用运算符 `&` / `.` 以及文件写重定向（`>`、`>>`、`2>`、`*>` 与写文件 cmdlet `Out-File`、`Set-Content`、`Add-Content`、`Tee-Object`）；
     - 遇到动态代码执行（`Invoke-Expression` / `iex`、动态变量调用 `& $cmd` 或未闭合引号/括号）保守返回 `ok: false`（自动降级为 `parse_mode: "raw"`，禁止生成通配授权）；
   - 在 `permission/shell-scope.ts`：
     - 当 `detectPersistentShellFlavor(input.shell) === "powershell"` 时走 `parsePowerShellCommandAst`，否则走 `tree-sitter-bash`，产出同构的 `parse_mode: "ast"` `commands`、`environment_names`、`pipeline_count`、`redirects`、`endpoints`；
     - 新增 `classifyShellSafety(input: { commands, hasWriteRedirects, parseMode }): "read_only_safe" | "standard" | "destructive"`：
       - 识别高危破坏性命令（`rm` 含 `-rf`/`-fr`/`--recursive`、`Remove-Item`/`ri`/`del`/`rmdir`/`rd` 含 `-Recurse`/`-Force`、`git reset --hard`、`git clean` 含 `-f`、`git push` 含 `--force`/`-f`/`--force-with-lease`、`git checkout -- .`、`git branch -D`、`Format-Volume`、`Stop-Computer`、`Restart-Computer`）标记为 `"destructive"`；
       - 识别无写重定向的纯只读探测命令（`git status/diff/log/show`, `pwd`, `Get-Location`, `Get-ChildItem`, `ls`, `which`, `where.exe`）标记为 `"read_only_safe"`；
   - 在 `permission/invocation.ts`：
     - 当 `bash` 的 `shellScope` 返回 `safety_tier === "destructive"` 时，将 `permissionDescriptor` 的 `effectClass` 提升为 `"destructive"`（自动令 `grant_pattern = null`、`projectGrantEligible = false`，在 `ask` 模式下仅允许单次 `allow_once` 或 `deny`，杜绝永久免审授权高危破坏命令）。

5. **P1-3：`delegate_agent(isolation: "worktree")` 物理隔离与实时子代理进度流（`src/tool/delegate-agent.ts`）**
   - 在 `DelegateAgentParameters` 新增可选参数 `isolation?: "shared" | "worktree"`（默认 `"shared"`，与 `read_only: true` 互斥校验）；
   - 当 `isolation === "worktree"` 时：
     - 校验当前项目为 Git 仓库（`Project.isGitRepo(Instance.worktree)`），在 `Global.createTemporaryDirectory("subagent-worktree-")` 下通过 `git worktree add --detach <worktreeDir> HEAD` 创建物理隔离工作树，并在子会话 `metadata` 中持久化 `{ worktreeIsolation: true, worktreeDirectory: worktreeDir, baseWorktree: Instance.worktree }`（使后续 `resume` / `cancel` 自动路由到同一隔离工作树！）；
     - 子代理执行期间订阅 `SessionEventLog.onWake(childSessionID)`，实时统计子会话最新 `tool_call` / `tool_result` 计数与当前活跃工具名并推送至父工具 `ctx.metadata`；
     - 子代理完成时检查隔离工作树内的 `git status --porcelain` 与 `git diff HEAD`：
       - 若工作树完全干净且非后台续跑，自动执行 `git worktree remove --force` 零残留回收；
       - 若产生文件修改（新增/修改/删除），保留该隔离工作树（或在 `cancel` 时自动强制移除回收），并在返回结果与 `metadata` 中输出结构化 `<worktree_changes>`（含 `worktree_path`、`changed_files` 及有界 `git diff` 补丁预览），供父代理审查或直接应用，彻底消除多子代理并发写冲突。

---

### 第三波（P2）：自动激活跨文件增量 LSP 诊断与 Rollout 量化基准评分卡

6. **P2-1：编辑工具自动激活内置 LSP 与跨文件错误诊断采样（`src/lsp/client.ts`、`src/lsp/manager.ts`）**
   - 在 `src/lsp/client.ts` 新增 `getOtherFileErrorDiagnostics(excludeUri: string, limitFiles = 5, limitPerFile = 3)`，从驻留语言服务器已通过 `textDocument/publishDiagnostics` 推送的 `diagnosticsByUri` 缓存中提取工作区内其他文件的 Error（`severity === 1`）诊断；
   - 在 `src/lsp/manager.ts` 的 `postEditDiagnostics`：移除 `if (!activeClients.has(key) && !hasExplicitServer) return ""` 的死锁门禁——只要 `config !== false && config?.enabled !== false` 且 `findServerForFile` 在当前机器 `PATH` 上探测到已安装的对应语言服务器二进制，即按需启动/复用驻留 `LspClient`，返回当前编辑文件诊断 + 有界跨文件关联错误诊断（`<cross_file_diagnostics>`）。

7. **P2-2：基于 `SessionEventLog` 的量化 Harness 基准评分卡（`src/session/event-log.ts`、`src/cli/cmd/session.ts`）**
   - 在 `SessionEventLog` 新增 `evaluateHarnessScorecard(sessionID: string, events?: readonly SessionEventRecord[]): HarnessBenchmarkScorecard`：
     - 从真实持久化事件流计算：`userTurns`、`assistantSteps`、`avgStepsPerTurn`、`firstTurnInputTokens`、`totalPromptTokens`、`cacheHitRatePct`、`toolCalls`、`toolErrorCount`、`toolErrorRatePct`、`ptcScriptCalls`、`microCompactionCount`、`microCompactionCharsSaved`、综合评级 `verdict: "sota_healthy" | "needs_attention" | "insufficient_data"` 及诊断建议 `findings`；
   - 在 `src/cli/cmd/session.ts` 的 `opencorvus session rollout <sessionID>` 新增 `--benchmark`（支持与 `--json` 组合），一键输出结构化或可读的 Harness 性能与缓存健康度评分卡。

---

## 2. 验证与端到端验收计划

1. **新增聚焦正向契约测试**（`packages/opencorvus/test/sota-wave2-thinking-microcompaction-ast-worktree-lsp-eval.test.ts`）：
   - **P0-1**：验证 `buildFollowUpToolStepMessages` 在多步工具循环中无损保留 `reasoning`（含 `providerOptions` / `signature`）与 `tool-call` `providerOptions`（`thoughtSignature`），且经过 `ProviderTransform.message` 后 DeepSeek `reasoning_content` 在同轮多步工具调用中 100% 保真且与数据库重建消息字节一致；
   - **P0-2**：验证在非内核网络隔离后端（模拟/真实 Windows `windows-process-tree-only`）且 `mode: "workspace-write", allowNetwork: false, allowedDomains: []` 下，子进程环境自动绑定本地零放行 `SandboxNetworkProxy` 并拦截外网请求（返回 `403`），而提权批准后放行；
   - **P1-1**：验证 `SessionObservationMicroCompactor` 在低于 68% 水位时零改动（100% 保持前缀恒等），跨过 68% 水位时一次性向 `SessionEventLog` 写入 `observation_micro_compaction` 事件、保护最近尾部轮次、裁剪冷区大体积只读工具输出，并在新轮次重放时保持相同前缀字节；
   - **P1-2**：验证 `parsePowerShellCommandAst` + `canonicalShellScope` 对 PowerShell 管道、`$env:VAR`、写文件 cmdlet 与重定向的精确 AST 提取（生成 `parse_mode: "ast"` 与 `shell_prefix`），对 `Invoke-Expression` 安全降级 `raw`，以及将 `rm -rf` / `Remove-Item -Recurse -Force` / `git reset --hard` / `git push --force` 升级为 `effectClass: "destructive"`（`projectGrantEligible: false`）；
   - **P1-3**：验证 `delegate_agent(isolation: "worktree")` 在真实 Git 仓库中派生独立临时 Worktree：子代理写入文件不影响父工作树且返回 `worktree_path`、`changed_files` 与补丁，无改动或 `cancel` 时自动清理回收 Worktree，并实时更新父工具 `metadata` 子事件进度；
   - **P2-1 & P2-2**：验证配置本地模拟 LSP 服务时 `LspManager.postEditDiagnostics` 无需预热 `code_intel` 即可在 `apply_patch` / `edit` 时自动拉起并同时返回当前文件与跨文件 `<cross_file_diagnostics>` 错误，以及 `SessionEventLog.evaluateHarnessScorecard` 准确输出缓存命中率、微压缩节省量与评分结论。
2. **全套回归测试与架构门禁**：运行上一轮及全部关联 Harness 回归套件、`typecheck`、`check:module-topology -- --index`、`api:routes-check`、`docs:check`、`check:dead-code` 等全量门禁。
3. **隔离真实端到端（E2E，End-to-End）验收**：启动真实 `serve` + `/ui/` + 本地流式 Thinking-Mode SSE 模型服务 + 独立 CLI `session rollout --benchmark --json`，端到端实测：
   - Thinking 模型多步工具调用（Step 1 `reasoning_content` + `tool_calls` → Step 2 验证收到的 `assistant` 消息完整携带 Step 1 `reasoning_content`）；
   - Windows 默认沙箱 `HTTP_PROXY` 零出站拦截验证；
   - 长观察输出触发 `observation_micro_compaction` 水位线归档；
   - CLI `opencorvus session rollout <id> --benchmark --json` 输出真实会话评分卡。

---

## 3. 实施结果与验收回执（2026-12-13）

1. **聚焦正向契约测试与回归测试**：
   - `packages/opencorvus/test/sota-wave2-thinking-microcompaction-ast-worktree-lsp-eval.test.ts`：**7/7 通过**（75 项断言），完整覆盖 P0-1、P0-2、P1-1、P1-2、P1-3、P2-1、P2-2；
   - 8 套关联回归测试套件（`sota-harness-unified-shell-ptc-escalation.test.ts`、`os-sandbox.test.ts`、`kv-cache-prefix-architecture.test.ts`、`harness-p0-p1-modernization.test.ts`、`harness-round4-parity.test.ts`、`round34-market-format-command-mcp-shellscope.test.ts`、`round6-disjoint-hardening.test.ts`、`session/tool-context-pruning.test.ts`）：**64/64 通过**（合计 **71/71 全绿**）。
2. **全量类型与静态架构门禁**：
   - `packages/opencorvus` `tsc --noEmit`：0 错误；
   - `check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:package-topology`、`check:module-topology`（1,211 模块，9 个 `cleanImportEntrypoints` 全通过）、`check:architecture-index`（20 篇当前架构文档链接全活）、`check:control-state-redundancy`、`check:control-lease-owners`、`check:expert-squad-topology`、`check:expert-squad-capabilities`（122/122 校验通过）、`api:routes-check`、`docs:check`（362 ops）、`check:dead-code`（`knip`）：**13/13 全部零错误通过**。
3. **隔离真实端到端（E2E）验收回执**：
   - 独立 `OPENCORVUS_HOME` 启动真实 `opencorvus serve` + `GET /ui/`（`HTTP 200`）+ 真实 HTTP `POST /permission/:id/reply`（`decision: "allow_once"`，批准 2 次）+ 流式 Thinking-Mode SSE 模型服务 + 独立 CLI `opencorvus session rollout <sessionID> --benchmark --json`：
     - `step2ReceivedStep1ReasoningContent: true`（同轮第 2 步完整收到第 1 步工具调用携带的 `reasoning_content`）；
     - `step2ReceivedCrossFileLspDiagnostics: true`（无需预热 `code_intel`，`edit` 自动拉起驻留 LSP 服务并返回 `src/consumer.ts` 的 `<cross_file_diagnostics>`）；
     - `step3ReceivedSandboxProxy403: true`（Windows 默认 `workspace-write` + `ask` 模式自动绑定本地零放行 `SandboxNetworkProxy` 并拦截外联请求返回 `403`）；
     - `turn4ReceivedMicroCompactedMarker: true` 且 `GET /session/:id/message` 返回 `prunedToolPartsInHttpApi: 1`；
     - CLI `session rollout --benchmark --json` 输出：`userTurns: 4`、`assistantTurns: 6`、`toolCalls: 4`、`toolErrorCount: 0`、`microCompactionEvents: 1`、`microCompactionCharsSaved: 23975`、`compactionCheckpoints: 0`、`followUpCacheHitRatePct: 70.37`、`verdict: "sota_healthy"`。
