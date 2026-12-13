# Harness 第二轮根因治理（微压缩全量系统预算、正交推理归一化、易变尾缓存断点、插件后前缀真值、空记忆零上下文税、异步回环停机栅栏）与第三轮深度审计方案

## Recall

### 1. 用户原始要求

在首轮 7 项 Harness 改造交付并输出第二轮深度审计结论后，用户指令继续落盘实施本轮改造方案、完成端到端测试，并继续深入排查剩余 Harness 子系统中反科学、不合逻辑与过度抽象的设计问题。

### 2. 验收指标

1. **Pillar R2-1（微压缩全量系统 Token 预算对齐）**：在 [session/loop.ts](../../../packages/opencorvus/src/session/loop.ts) 的 `buildPrompt` 中先完成 `assembleRequestSystemPrompt`，再以完整装配后的 `cachedAssembledSystem` 与工具 Schema 估算总 Token 传入 `SessionObservationMicroCompactor.applyToMessages`，消除漏算 4k–10k+ 核心系统提示词导致的 68% 水位线滞后。
2. **Pillar R2-2（工具 ID 清洗与交错思维链提取正交解耦）**：在 [provider/vendor-messages.ts](../../../packages/opencorvus/src/provider/vendor-messages.ts) 中将互斥的 `TOOL_ID_NORMALIZERS`（Claude / Mistral）与正交的 `REASONING_NORMALIZERS`（`interleaved-reasoning`）拆分为独立阶段，使通过 OpenAI-compatible 网关调用带 `capabilities.interleaved` 的 Claude/Mistral 模型同时完成工具 ID 清洗、prefill 尾清理与 `reasoning_content` 提取。
3. **Pillar R2-3（动态尾折入场景下的精准 KV Cache 断点）**：在 [provider/transform.ts](../../../packages/opencorvus/src/provider/transform.ts) 中让 `relocateVolatileSystemToTail` 返回被易变 `<system-reminder>` 改写的尾消息引用 `foldedTailMessage`，`applyCaching` 排除该易变尾消息，仅对最后两条不可变历史消息打 `cache_control` 断点，避免 OpenRouter / Bedrock / 代理场景每步白付 Cache Write 成本。
4. **Pillar R2-4（插件变换后的 `SystemPrompt.recordActivePrefix` 单一事实源）**：将 `SystemPrompt.recordActivePrefix` 从 [session/loop.ts](../../../packages/opencorvus/src/session/loop.ts) 的插件前阶段收口至 [session/llm.ts](../../../packages/opencorvus/src/session/llm.ts) 的 `experimental.chat.system.transform` 钩子执行之后（跳过 `compaction` 代理本身），同时同步校正 `AgentTrace` 的 `system` 指纹，确保插件改写 `system[0]` 后同前缀压缩（Same-Prefix Compaction）与实际对话流保持字节恒等。
5. **Pillar R2-5（空项目记忆零上下文税）**：在 [memory/injection.ts](../../../packages/opencorvus/src/memory/injection.ts) 中，当项目不存在 `Project MEMORY.MD` 内容、不存在 `.opencorvus/MEMORY.md`、不存在状态通知（如 `capacity_reached`）且 SQLite `memory_file` 表无任何语义记忆条目时，返回 `null`，消除空白工作区每轮 500+ Token 的无意义 `Memory Policy` 固定税；一旦任一记忆表面存在真实内容或通知，完整保留既有权威声明与召回策略。
6. **Pillar R2-6（`SessionHarnessDriver(wait: false)` 接入 `RuntimeExecutionSettlement` 停机栅栏）**：在 [session/harness-driver.ts](../../../packages/opencorvus/src/session/harness-driver.ts) 中为异步 `user_turn` 预留 `RuntimeExecutionSettlement.reserve("session_wake_loop", ...)` 并在停机取消时调用 `SessionPrompt.cancelOwned` 与 `reservation.settleWith(...)`，使 `Server.stop()` / `settleCurrentProcessExecution` 可确定性取消并排空在途异步 Turn，消除停机清理竞态。
7. **验证门槛**：
   - 新增聚焦正向行为测试 `packages/opencorvus/test/harness-round2-kv-cache-budget-and-lifecycle.test.ts`（禁止负向断言测试）。
   - 受影响既有测试套件全部通过（`kv-cache-prefix-architecture`、`harness-round4-parity`、`sota-wave2`、`sota-harness-p0-p1-overhaul`、`project-memory-context-authority`、`project-memory-progress-authority`、`harness-logic-coherence-and-subtraction` 等）。
   - 真实 HTTP Server 端到端验证（含 `await httpServer.stop(true)` 干净停机零错误日志、插件改写 `system[0]` 后 `SystemPrompt.activePrefix` 字节一致、空白项目零记忆上下文税、`wait: false` 实时事件流）。
   - 全仓检查器通过：`typecheck`、`check:architecture-index`、`check:package-topology`、`api:routes-check`、`check:module-topology -- --index`。
8. **第三轮深度审计**：排查此前尚未深查的 Harness 核心文件（`session/message.ts`、`session/compaction.ts` 中段逻辑、`session/inbox.ts`、`llm/activity.ts`、`runtime/subagent-runtime.ts`、`hooks/index.ts`、`shell/persistent-shell.ts`、`shell/background-registry.ts`、`tool/run-script.ts`、`session/event-log.ts`），输出带精确文件与行号证据的问题清单。

### 3. 硬约束

- 遵循根目录 [AGENTS.md](../../../AGENTS.md)：单一事实源、无 fallback/兼容层/影子状态、非 UI 仅写正向行为测试、不触碰工作区既有无关未提交变更、完成后独立提交并拉取合并远端自动推送。
- 排除项：`SessionProcessor` 内部 `stopWhen` / `buildFollowUpToolStepMessages` 经全仓检索被 6 个既有契约测试显式覆盖，`TaskPlan.toMarkdown` 被 2 个历史连续性测试覆盖；本轮不破坏这些既有契约。

### 4. 已读资料与全仓搜索结果

- 全仓检索 `recordActivePrefix` / `activePrefix`（仅 `session/loop.ts:1256, 2143`、`session/system.ts:84, 95`）。
- 全仓检索 `cacheControl` / `cachePoint` / `cache_control` 测试预期（`harness-round4-parity.test.ts`、`kv-cache-prefix-architecture.test.ts`），确认直接 Anthropic 路径行为保持 100% 一致，新增非尾系统代理折入场景精准优化。
- 全仓检索 `systemPromptSection` / `sessionPromptSection` 与 `project-memory*.test.ts`，确认所有既有测试均预置了 `Project MEMORY.MD` 内容或 `capacity_reached` 通知，空状态返回 `null` 零回归且立省 ~500+ Token。
- 查阅 `project/instance.ts`、`server/server.ts:1143-1165` 与 `runtime/execution-settlement.ts:1-140`，确认 `SessionHarnessDriver(wait: false)` 缺少 `RuntimeExecutionSettlement.reserve` 预留且 `Server.stop(true)` 必须被 `await` 排空。

---

## 问题深度与影响面分析

### Pillar R2-1：微压缩漏算核心系统提示词

- **可观察现象**：上下文真实使用率已达到 75%～85% 时微压缩仍未在 68% 水位线触发。
- **直接触发点**：`session/loop.ts:1226-1254` 先计算 `Token.estimate(initialSystem.join("\n"))` 传入 `SessionObservationMicroCompactor.applyToMessages`，之后才调用 `assembleRequestSystemPrompt` 拼入核心提示词与工具指导。
- **根因与影响面**：`assembleRequestSystemPrompt` 与 `microCompacted.messages` 无数据依赖，调换顺序即可让微压缩精准感知完整系统提示词体积；无外部 API 变更，零拓扑风险。

### Pillar R2-2：`vendor-messages.ts` 互斥短路跳过 `interleavedReasoning`

- **可观察现象**：模型 ID 含 `claude` / `mistral` / `devstral` 且配置 `capabilities.interleaved`（如 OpenAI-compatible 中转网关）时，历史 assistant 消息中的 `reasoning` 分片未被提取到 `providerOptions.openaiCompatible.reasoning_content`。
- **直接触发点**：`provider/vendor-messages.ts:249-287` 将正交的 `interleaved-reasoning` 与互斥的厂商工具 ID 清洗塞入同一短路循环。
- **根因与影响面**：拆分为 `TOOL_ID_NORMALIZERS`（互斥）与 `REASONING_NORMALIZERS`（独立阶段），兼容所有既有 Claude / Mistral / DeepSeek / Qwen / Kimi 测试。

### Pillar R2-3：`applyCaching` 在动态尾折入场景错缓存易变消息

- **可观察现象**：OpenRouter / Bedrock / 自定义代理下，`relocateVolatileSystemToTail` 将动态 `system[1]` 折入 `conversation[-1]` 后，`applyCaching` 依然给 `conversation[-1]` 写入 `cache_control`。
- **直接触发点**：`provider/transform.ts:360-451, 633-644`。
- **根因与影响面**：`relocateVolatileSystemToTail` 未向外暴露“已改写尾消息”信号，导致 `applyCaching` 无法区分不可变历史与已拼接易变提醒的尾消息。返回 `{ messages, foldedTailMessage }` 并让 `applyCaching` 排除 `foldedTailMessage` 即可精准锚定在不可变历史边界。

### Pillar R2-4：`SystemPrompt.recordActivePrefix` 在插件 Hook 之前记录导致同前缀压缩漂移

- **可观察现象**：当插件通过 `experimental.chat.system.transform` 修改 `system[0]` 时，`SystemPrompt.activePrefix(sessionID)` 仍保留变换前的旧文本，导致后续 Same-Prefix Compaction 使用错误 `system[0]` 击穿 KV Cache。
- **直接触发点**：`session/loop.ts:1255-1262` 与 `session/llm.ts:217-228, 373-376`。
- **根因与影响面**：记录点应唯一归口到 `LLM.prepare` 中 `experimental.chat.system.transform` 完成且 `system` 规整之后（排除 `agentID === "compaction"` 以免覆盖主对话前缀），同时在插件改写了 `system[0]` 时让 `AgentTrace` 记录真实 `system` 而非过期的 `diagnosticSystem`。

### Pillar R2-5：空项目记忆每轮白付 ~500+ Token 上下文税

- **可观察现象**：空白项目（无 `Project MEMORY.MD`、无 `.opencorvus/MEMORY.md`、无状态通知、无语义记忆条目）在 `memoryToolAvailable === true` 时每轮仍在 `system[0]` 塞入 1,800+ 字符的记忆政策文档。
- **直接触发点**：`memory/injection.ts:237-247`。
- **根因与影响面**：在 `MemoryInjection.systemPromptSection` 增加轻量的项目语义记忆存在性检查（`memory_file` 表单行 `LIMIT 1`），四类记忆表面均为空时返回 `null`，有任一内容或通知时完整保留既有策略文本与权威边界。

### Pillar R2-6：`SessionHarnessDriver(wait: false)` 异步 Turn 接入 `RuntimeExecutionSettlement`

- **可观察现象**：异步提交的 `user_turn(wait: false)` 未纳入全局 `RuntimeExecutionSettlement` 追踪，进程停机时无法被 `Server.stop()` 主动取消与排空。
- **直接触发点**：`session/harness-driver.ts:75-115`。
- **根因与影响面**：对齐 `SessionInboxRunner.scheduleDrain`，使用 `RuntimeExecutionSettlement.reserve("session_wake_loop", ...)`、`SessionPrompt.withPromptOwnerCapture`、`SessionPrompt.cancelOwned` 与 `reservation.settleWith(...)`；同步将测试与端到端脚本的 `await server.stop(true)` 规范化，确保停机后零后台重建与零句柄泄漏。

---

## 实施步骤

1. 实施 Pillar R2-1：[packages/opencorvus/src/session/loop.ts](../../../packages/opencorvus/src/session/loop.ts)。
2. 实施 Pillar R2-2：[packages/opencorvus/src/provider/vendor-messages.ts](../../../packages/opencorvus/src/provider/vendor-messages.ts)。
3. 实施 Pillar R2-3：[packages/opencorvus/src/provider/transform.ts](../../../packages/opencorvus/src/provider/transform.ts)。
4. 实施 Pillar R2-4：[packages/opencorvus/src/session/llm.ts](../../../packages/opencorvus/src/session/llm.ts) 与 [packages/opencorvus/src/session/loop.ts](../../../packages/opencorvus/src/session/loop.ts)。
5. 实施 Pillar R2-5：[packages/opencorvus/src/memory/injection.ts](../../../packages/opencorvus/src/memory/injection.ts)。
6. 实施 Pillar R2-6：[packages/opencorvus/src/session/harness-driver.ts](../../../packages/opencorvus/src/session/harness-driver.ts)。
7. 编写正向测试 [packages/opencorvus/test/harness-round2-kv-cache-budget-and-lifecycle.test.ts](../../../packages/opencorvus/test/harness-round2-kv-cache-budget-and-lifecycle.test.ts)，运行受影响回归套件、真实 HTTP Server 端到端验证及全仓检查器。
8. 执行第三轮深度审计并将实测结果与审计证据写入下文。

---

## 验证结果与第三轮深度审计记录

### 一、第二轮改造实施补充与测试验收结果

除计划的 6 项核心支柱（Pillar R2-1 至 R2-6）外，回归验证过程中发现独立无项目实例（Instance）上下文调用 `LLM.composeSystem` 时 [session/system.ts](../../../packages/opencorvus/src/session/system.ts) 无条件调用 `EffectiveConfig.effective(...)` 抛出 `No context found for instance`；已同步在 `session/system.ts` 中通过 `ProjectInstanceContext.tryUse()` 收口为 `resolveCoreHeaderOverride`，在无活跃实例时读取全局配置，使独立调用路径与实例内路径均稳定通过。

1. **新增正向行为测试**（[test/harness-round2-kv-cache-budget-and-lifecycle.test.ts](../../../packages/opencorvus/test/harness-round2-kv-cache-budget-and-lifecycle.test.ts)）：`6/6` 通过（28 项断言），覆盖微压缩全量系统提示词 Token 预算、Claude/Mistral 交错思维链（Interleaved Reasoning）与工具 ID 清洗正交组合、动态尾折入场景下精准键值缓存（KV Cache，Key-Value Cache）断点、插件变换后 `SystemPrompt.activePrefix` 单一真值、空项目零记忆上下文税以及 `SessionHarnessDriver(wait: false)` 接入 `RuntimeExecutionSettlement` 停机栅栏。
2. **受影响既有测试回归**：
   - `test/harness-logic-coherence-and-subtraction.test.ts`：`7/7` 通过
   - `test/harness-round4-parity.test.ts`：`10/10` 通过
   - `test/kv-cache-prefix-architecture.test.ts`：`7/7` 通过
   - `test/sota-harness-p0-p1-overhaul.test.ts`：`7/7` 通过
   - `test/memory/project-memory-context-authority.test.ts`：`1/1` 通过
   - `test/memory/project-memory-progress-authority.test.ts`：`4/4` 通过
   - 合计：**`42/42` 项测试全部通过，0 失败**。
3. **真实 HTTP 服务器端到端验证（Live End-to-End Verification）**：
   - 通过真实 `Server.listen` + 本地模拟大型语言模型（LLM，Large Language Model）流式服务端完成完整端到端流程（结果 `R2_E2E_OK`，退出码 0）：
     - 真实 `POST /session` 创建会话并通过 `ExtensionHost` 注册 `experimental.chat.system.transform` 插件修改 `system[0]`，验证 `SystemPrompt.activePrefix` 与实际发往模型的插件变换后 `system[0]` 字节完全一致；
     - 空白项目未注入 `Memory Policy`（空记忆零上下文税）；
     - `SessionHarnessDriver.submit({ wait: false })` 实时流式产出完整 4 类事件并通过 `GET /session/:id/message` 读回持久化消息；
     - `await httpServer.stop(true)` 经由 `RuntimeExecutionSettlement` 排空并销毁所有实例，停机后零后台实例重建与错误日志。
4. **全仓静态与结构检查**：
   - `bun run check:architecture-index`：通过（20 份当前架构文档全部索引且链接有效）
   - `bun run check:package-topology`：通过（10 个工作区包无循环依赖且锁文件对齐）
   - `bun run api:routes-check`：通过（37 个路由文件 6 项规则干净）
   - `bun run typecheck`（含 `check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:expert-squad-types` 与 `turbo run typecheck` 8/8 任务）：全部通过
   - `bun run check:module-topology -- --index`：暂存后提交前复核通过。

---

### 二、第三轮深度审计发现（带代码与实测证据）

本轮对前两轮未深查的核心子系统（分块压缩、LLM 活跃度重试、持久化 Shell、后台进程、子代理运行时、声明式 Hook、脚本沙箱与首轮 Token 组成）执行深度代码审计与实时定量剖析，共识别 **8 项** 明确的缺陷、反直觉设计或过度抽象问题：

#### R3-1（高严重度缺陷）：多块压缩折叠存在单消息截断失效（Dead No-Op）与绕过 `withLLMActivity` 永久挂死风险
- **证据位置**：[session/compaction.ts:617-682](../../../packages/opencorvus/src/session/compaction.ts)、[session/compaction.ts:776-808](../../../packages/opencorvus/src/session/compaction.ts)、对照 [session/llm.ts:471-480](../../../packages/opencorvus/src/session/llm.ts)。
- **根因分析**：
  1. `clampMessagesToTokenBudget`（`compaction.ts:625-627`）将最后一条消息固定视作 `promptMsg`，只对 `body = messages.slice(0, -1)` 做字符截断，当 `body.length === 0` 时原样返回。而 `foldCompactionChunksBounded`（`compaction.ts:776-791`）的树形归并消息 `treeMergeMessages` **仅有 1 条消息**，导致第 791 行截断完全为空操作，超大历史归并时仍会击穿上下文上限；同时 `perMessageChars = Math.max(256, ...)`（第 631 行）的下限在消息数超过 `bodyTokenBudget / 128` 时也会系统性超出预算。
  2. `LLM.stream()` 明确关闭底层软超时与重试（`llm.ts:475 timeoutMs: false`、`llm.ts:480 maxRetries: input.retries ?? 0`），要求所有生产调用方通过 `SessionProcessor` 或 `collectLLMText` 接入 `withLLMActivity`。`project-memory-organizer.ts:334` 与 `session/prompt/title.ts:34` 均已接入，唯独 `streamChunkFoldSummary`（`compaction.ts:655`）直接裸调 `LLM.stream()`，导致多块压缩既无首字节/静默超时保护（上游假死即永久卡死），也无瞬态 `429`/`5xx` 重试。

#### R3-2（高严重度缺陷）：`LLMActivity` 忽视 HTTP `Retry-After` 头、HTTP 408 不可重试却对确定性 TLS/证书错误重试 5 次
- **证据位置**：[llm/activity.ts:335-389](../../../packages/opencorvus/src/llm/activity.ts)、[llm/activity.ts:410-443](../../../packages/opencorvus/src/llm/activity.ts)、[llm/activity.ts:798-835](../../../packages/opencorvus/src/llm/activity.ts)。
- **根因分析**：
  1. 全仓未解析 `APICallError.responseHeaders` 中的 `Retry-After` / `retry-after-ms` 响应头，`backoffMs(cls, attempt, remainingTotalMs)` 在收到上游 `429` 限流时只能按固定 5s→10s→20s 盲重试。
  2. HTTP `408 Request Timeout` 被分类为 `"request_timeout"`（第 336 行），却遗漏在 `RETRYABLE_CLASSES`（第 410–419 行）之外导致标准瞬态超时直接终态失败；相反，确定性的自签名/证书校验失败（第 373 行 `certificate|TLS|SSL|self.signed`）却被列入 `RETRYABLE_CLASSES`（第 415 行），默认盲目重试 5 次白耗约 31 秒。

#### R3-3（高严重度并发与内存缺陷）：`PersistentShellRegistry` 存在无界输出内存增长、首次并发创建进程泄漏与 `reset` 越队强杀
- **证据位置**：[shell/persistent-shell.ts:322-411](../../../packages/opencorvus/src/shell/persistent-shell.ts)、[shell/persistent-shell.ts:452-585](../../../packages/opencorvus/src/shell/persistent-shell.ts)、[shell/persistent-shell.ts:650-683](../../../packages/opencorvus/src/shell/persistent-shell.ts)。
- **根因分析**：
  1. `runFrameOnEntry`（第 452–453、576–585 行）无限累积 `rawStdout += chunk` / `rawStderr += chunk` 并对完整字符串反复执行 `indexOf` 扫描，缺乏 [shell/background-registry.ts:75,212-218](../../../packages/opencorvus/src/shell/background-registry.ts) 的 512KB 有界环形缓冲，高输出命令可造成内存溢出（OOM，Out Of Memory）与二次时间退化。
  2. `execute()`（第 650–660 行）在挂载 `tailQueue` 之前并发调用 `ensurePersistentShell`，同一 `(sessionID, shellID)` 首次并发请求会各启动一个操作系统子 Shell 进程，后者覆盖 `s.byKey` 导致前者永久泄漏。
  3. `reset` / `policyDrifted` 分支（第 657–659 行）绕过 `tailQueue` 直接 `destroyShellEntry`，并发调用下会直接击杀正在执行的命令。

#### R3-4（高代价 Token 膨胀）：空白仓库首轮固定上下文税实测高达 `18,166` Tokens，工具 Schema 膨胀至系统提示词的 2 倍以上
- **实测与代码证据**：实时剖析空白仓库 `coding` 代理首轮请求（16–17 个常驻工具）：
  - 工具描述 + JSON Schema 共计 **`49,988` 字符（约 `12,533` Tokens）**：单 `bash` 独占 `11,277` 字符（[tool/bash.txt](../../../packages/opencorvus/src/tool/bash.txt) `7,491` 字符塞入整套 Git 提交与 PR 教程并重复工具选择规则）；单 `memory` 独占 `6,123` 字符（[tool/memory.ts:19-150](../../../packages/opencorvus/src/tool/memory.ts) 10 分支 `z.discriminatedUnion` Schema 占 `5,477` 字符）；`delegate_agent` 的 Schema（`3,694` 字符）与 `capability-guidance.ts` 的 `# Session-local delegation`（`2,440` 字符）双重重复合计 `6,134` 字符。
  - 延迟工具指南泄漏：[prompt/capability-guidance.ts:174-189](../../../packages/opencorvus/src/prompt/capability-guidance.ts) 判断 `reachable.has("publish_interactive_artifact")` 而非 `permanent.has(...)`，导致已被延迟加载的工具仍每轮向 `coding`/`chat` 注入 `1,027` 字符指南，且内含 `coding` 无权的 `work_artifact_deliver` 文本（[prompt/fragments/interactive-artifact-guidance.ts:25-26,81](../../../packages/opencorvus/src/prompt/fragments/interactive-artifact-guidance.ts)）。
  - [session/event-log.ts:697](../../../packages/opencorvus/src/session/event-log.ts) 将首轮告警阈值设为 `25,000` Tokens，掩盖了当前 `18k+` 基线相对 Codex / DeepSeek Harness（通常 `3k–6k`）的显著膨胀。

#### R3-5（热路径开销与过度复杂）：`Message.filterCompacted` 每步执行动态导入、SQLite 查询、SHA-256 重校验与 7 处数组原地 splice
- **证据位置**：[session/message.ts:1558-1818](../../../packages/opencorvus/src/session/message.ts)。
- **根因分析**：会话存在压缩检查点后，后续每个推理 Step 均在热路径对 `filterCompacted` 执行 3 次动态 `await import(...)`、2 次 SQLite 查询（第 1750–1756 行）并对不可变锚点行重复做 SHA-256 哈希核验（第 1805–1812 行）；同时 260 行内嵌套 7 处 `result.splice(...)` 并把流经消息全量缓存在 `sources` Map 中，削弱流式读取的内存收益。

#### R3-6（生命周期与语义边界缺陷）：声明式 Hook 异步任务脱离停机栅栏、后置钩子可事后抛拦截异常、HTTP Hook 存在 DNS 重绑定窗口
- **证据位置**：[hooks/index.ts:407-455](../../../packages/opencorvus/src/hooks/index.ts)、[hooks/index.ts:803-819](../../../packages/opencorvus/src/hooks/index.ts)、[hooks/index.ts:844-874](../../../packages/opencorvus/src/hooks/index.ts)。
- **根因分析**：`entry.async === true` 采用 `void executeHookCommand(...)` 脱离 `RuntimeExecutionSettlement` 监管；`exitCode === 2` / JSON `deny` 对 `PostToolUse` / `PostToolUseFailure` 等已产生副作用的后置事件同样抛出 `DeclarativeHookBlockedError`；HTTP Hook 先 `dnsLookup` 校验公网 IP 再由 `fetch` 二次解析存在经典检查时与使用时分离（TOCTOU，Time-Of-Check to Time-Of-Use）窗口。

#### R3-7（双轨状态与 N+1 查询）：`SubagentRuntime` 内存 Map 与 SQLite 投影存在状态倒退竞态、1+2N 同步查询与静默吞错
- **证据位置**：[runtime/subagent-runtime.ts:715-734](../../../packages/opencorvus/src/runtime/subagent-runtime.ts)、[runtime/subagent-runtime.ts:771-912](../../../packages/opencorvus/src/runtime/subagent-runtime.ts)、[runtime/subagent-runtime.ts:1029-1041](../../../packages/opencorvus/src/runtime/subagent-runtime.ts)。
- **根因分析**：`cancelManagedRun` 超过 2 秒后强制写 `entry.status = "aborted"`，而 `settledPromise.then`（第 716–723 行）无终态守卫，子任务稍后完成时会把 `aborted` 倒退覆写回 `completed`；`readPersistedManagedRuns` 无索引 `json_extract` 后对最多 32 个子会话逐一查 `message` 与 `part` 表（最高 65 次同步查询，且会在每次压缩账本提取时触发），末尾 `catch { return [] }`（第 909–911 行）静默吞掉数据库异常。

#### R3-8（平行分发通道）：`RunScriptTool` (`run_script`) 硬编码 22 工具白名单并复制主工具分发管线，且每次调用冷启动 Worker 与 QuickJS WASM
- **证据位置**：[tool/run-script.ts:64-88](../../../packages/opencorvus/src/tool/run-script.ts)、[tool/run-script.ts:160-261](../../../packages/opencorvus/src/tool/run-script.ts)、[tool/run-script.ts:288-350](../../../packages/opencorvus/src/tool/run-script.ts)。
- **根因分析**：`invokeBridgedTool` 平行复制了 `tool.execute.before` / `PermissionAuthority` / `tool.execute.after` / `dispatchPostToolFailureHook` 链路，但绕开了 `RepeatCallGuard` 与 `SessionEventLog` 的子工具调用审计，导致脚本内批量子调用的失败率与重复循环无法进入主 Scorecard 与熔断保护，同时每次调用冷启动独立 Worker 线程与 WebAssembly（WASM）运行时。
