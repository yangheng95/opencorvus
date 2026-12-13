# Harness 第六轮根因治理（`run_script` 有界脱敏日志与宿主机 RPC 取消传播、`edit`/`apply_patch`/`code_intel` 守卫顺序与回滚、`LspManager` 冷启动单飞去重与路径归一、`Truncate` 线性尾截断、`RequestBudget`/`PromptComposition` 零克隆单遍预算与共享缓存、`SessionContextDiagnostics` 压缩基线与微压缩收据、`SessionHarnessDriver`/`SessionInboxRunner` 结算桥接收口及 `SystemPrompt` 真 LRU 缓存）与第七轮深度审计方案

## Recall

### 1. 用户原始要求

在第五轮 8 项根因治理交付并输出第六轮 8 项深度审计结论后，用户指令立即落盘实施第六轮治理方案、完成端到端测试，并继续深入排查剩余 Harness 子系统中反科学、不合逻辑与过度抽象的设计问题。

### 2. 验收指标

1. **Pillar R6-1（`RunScriptTool` 有界脱敏日志、宿主机 RPC 取消传播与参数 Schema 瘦身）**：
   - 在 [tool/run-script.ts](../../../packages/opencorvus/src/tool/run-script.ts) 中：
     - 引入 `MAX_PTC_LOG_CHARS = 256 * 1024`，对 `stdout` 与 `stderr` 日志流实施有界保留与截断横幅（杜绝 QuickJS 脚本死循环 `console.log` 撑爆宿主机堆），并在返回/诊断前对输出执行 `redactInlinePayloads` 脱敏；
     - 为每次脚本执行创建独立 `scriptAbortController = new AbortController()`，向下游宿主机 RPC 传入 `AbortSignal.any([ctx.abort, scriptAbortController.signal])`；当超时、父取消或 Worker 异常退出触发 `terminate(...)` 时立即 abort 所有在途宿主机 RPC，防止 `Promise.allSettled(pendingHostRpcs)` 在超时后死等慢网络/子代理工具数分钟；
     - 精简 `RunScriptParams` 冗余 `.describe(...)` 文案（保持字段名、类型与校验边界 100% 不变）。
2. **Pillar R6-2（`EditTool` / `ApplyPatchTool` 守卫顺序对齐、`EditTool` 格式化失败回滚与 `EditTool`/`CodeIntelTool` Windows 路径归一化及 Schema 瘦身）**：
   - 在 [tool/edit.ts](../../../packages/opencorvus/src/tool/edit.ts) 中：Windows 下 `path.isAbsolute` 前调用 `Filesystem.windowsPath`；将 `assertExternalDirectory`（Task 边界 `TaskProcessBoundaryError`）前置于 `assertBuildWriteDirectory`；在 `FileTime.withLock` 内为新建与修改两条路径的 `Format.file` / 读回失败增加原子回滚（已有文件恢复 `beforeBytes` 与 `FileTime.read`，新建文件删除残留）。
   - 在 [tool/apply_patch.ts](../../../packages/opencorvus/src/tool/apply_patch.ts) 中：将主路径与 `movePath` 的 `assertExternalDirectory` 前置于 `assertBuildWriteDirectory`。
   - 在 [tool/code-intel.ts](../../../packages/opencorvus/src/tool/code-intel.ts) 中：接入 Windows `Filesystem.windowsPath` 归一化并精简 `CodeIntelParams` 冗余描述。
3. **Pillar R6-3（`LspManager` 冷启动单飞去重、消除重复同步 `which` 扫描与规范路径大小写归一化）**：
   - 在 [lsp/manager.ts](../../../packages/opencorvus/src/lsp/manager.ts) 中：
     - 使用 `Filesystem.normalizeForCompare(path.resolve(workspaceRoot))` 作为 `clientKey` 与 `disposeWorkspace` / `workspace_symbols` 匹配键，消除 Windows 盘符大小写差异导致的双实例与进程泄漏；
     - 新增 `pendingStarts` 单飞映射使同一 `(workspaceRoot, serverID)` 的并发冷启动复用同一个初始化 Promise；
     - `postEditDiagnostics` 直接传入已解析的 `spec`（或交由 `getOrStartClient` 单次解析），消除 `apply_patch` 多文件编辑时的 `2N` 次重复同步 `which` PATH 扫描。
4. **Pillar R6-4（`Truncate` 消除 `O(K^2)` `unshift` 尾截断搬移）**：
   - 在 [tool/truncation.ts](../../../packages/opencorvus/src/tool/truncation.ts) 中：将 `buildHeadTailPreview` 与 `Truncate.output`（`direction === "tail"`）中的 `unshift` 改为 `push` + `.reverse()`，将尾截断复杂度从 $O(K^2)$ 降至 $O(K)$（保留 `cleanupRoot` 为跨进程引用-删除原子性设计的 `Database.immediateTransaction` 契约不动）。
5. **Pillar R6-5（`RequestBudget` 零克隆单遍估算与 `PromptComposition` 共享 `WeakMap` Schema 缓存）**：
   - 在 [session/request-budget.ts](../../../packages/opencorvus/src/session/request-budget.ts) 中：
     - 导出共享的 `cachedToolSchemaPayload`（由现有 `WeakMap` 缓存支撑，同时缓存序列化文本、字符数与 Token 估算），供 `RequestBudget.estimateToolPayload` 与 [session/prompt-composition.ts](../../../packages/opencorvus/src/session/prompt-composition.ts) 的 `toolPayloadTexts` 共用，消除每步重复 `asSchema` + `JSON.stringify`；
     - 重写 `RequestBudget.estimateModelMessagePayload` 为基于 `Token.countScripts` / `Token.estimateCounts` 的零克隆单遍累加器，消除每步整段历史镜像树克隆与整串 `JSON.stringify` 大内存分配，并保持与原估算结果 100% 数值一致。
6. **Pillar R6-6（`SessionContextDiagnostics` 压缩后基线重置与微压缩有效字符统计）**：
   - 在 [session/context-diagnostics.ts](../../../packages/opencorvus/src/session/context-diagnostics.ts) 中：
     - 遇到压缩摘要消息（`msg.info.summary === true`）后重置 `previousStepTotalPrompt` 与 `previousStepCacheRead`，防止压缩后的首个正常冷启动重建步被误计为 `stalledCacheSteps`；
     - 统计已完成工具输出时优先使用已锁存微压缩收据 `part.contextPruning?.charsAfter ?? part.state.output.length`，真实反映微压缩后的有效上下文体积。
7. **Pillar R6-7（`SessionHarnessDriver` 与 `SessionInboxRunner` 结算取消桥接收口）**：
   - 在 [session/inbox-runner.ts](../../../packages/opencorvus/src/session/inbox-runner.ts) 中提取并导出共享 `bindSettledPromptCancellation`（统一 `reservation.onCancel` + `SessionPrompt.cancelOwned` + `createExecutionCancellationOrigin` 取消桥接），供 `SessionInboxRunner.scheduleDrain` 与 [session/harness-driver.ts](../../../packages/opencorvus/src/session/harness-driver.ts) 的 `user_turn(wait: false)` 共用单一实现。
8. **Pillar R6-8（`SystemPrompt` 缓存升级为真 LRU 淘汰）**：
   - 在 [session/system.ts](../../../packages/opencorvus/src/session/system.ts) 中：将 `sessionEnvironmentState` 与 `sessionCalendarState` 的缓存命中升级为 delete-then-set 的真 LRU（Least Recently Used，最近最少使用）刷新，防止长期活跃的主会话在 256 个短命子会话后被 FIFO 误淘汰而重建 `system[0]` 破坏 KV 缓存。
9. **验证门槛**：
   - 新增聚焦正向行为测试 `packages/opencorvus/test/harness-round6-runscript-edit-lsp-truncate-budget-diag-lru.test.ts`（禁止负向断言测试）；
   - 受影响既有回归套件全部通过（`run-script-thread.test.ts`、`run-script-result-integrity.test.ts`、`sota-wave2-thinking-microcompaction-ast-worktree-lsp-eval.test.ts`、`tool-output-retention.test.ts`、`tool-output-long-line.test.ts`、`context-budget-decision.test.ts`、`prompt-composition-fingerprint.test.ts`、`harness-round2-capabilities.test.ts`、`round6-disjoint-hardening.test.ts`、`harness-logic-coherence-and-subtraction.test.ts`、`sota-harness-deep-overhaul.test.ts`、`sota-wave4-streaming-reads-profiles-calendar.test.ts`）；
   - 真实 HTTP 服务器端到端验证（覆盖首轮 `toolSchemaChars` 与 `totalTokensEst` 进一步下降、实时 `run_script` 超时立即取消慢 RPC 与内联数据脱敏、`edit` 正常落盘与 `httpServer.stop(true)` 干净停机）；
   - 全仓检查器通过：`typecheck`、`check:architecture-index`、`check:package-topology`、`api:routes-check`、`check:module-topology -- --index`。
10. **第七轮深度审计**：排查剩余未深查的 Harness 子系统（`session/loop.ts`、`session/llm.ts`、`session/instruction.ts`、`session/runtime-context.ts`、`session/subagent-worktree.ts`、`tool/memory.ts`、`tool/capability-search.ts`、`provider/transform.ts`），输出带精确文件与行号证据的问题清单。

### 3. 硬约束

- 遵循根目录 [AGENTS.md](../../../AGENTS.md)：单一事实源、无 fallback/兼容层/影子状态、非 UI 仅写正向行为测试、不触碰工作区既有无关未提交变更、完成后独立提交并拉取合并远端自动推送。
- 实测契约保留：
  - `test/tool-output-retention.test.ts:260-305` 明确依赖 `Truncate.cleanupRoot` 在 SQLite `immediateTransaction` 写锁内执行引用复查与删除的跨进程原子性，本轮保留该事务边界不变，仅消除 `Truncate` 的 $O(K^2)$ `unshift` 性能退化。

### 4. 已读资料与全仓搜索结果

- 查阅 `test/tool-output-retention.test.ts`、`test/run-script-thread.test.ts`、`test/context-budget-decision.test.ts`、`test/tool-result-attachment-provider-projection.test.ts`、`test/harness-round2-capabilities.test.ts`、`src/util/token.ts`、`src/tool/edit.ts`、`src/lsp/manager.ts`、`src/tool/run-script.ts`、`src/tool/truncation.ts`、`src/session/request-budget.ts`、`src/session/prompt-composition.ts`、`src/session/context-diagnostics.ts`、`src/session/inbox-runner.ts`、`src/session/harness-driver.ts`、`src/session/system.ts`。

---

## 问题深度与影响面分析

- **R6-1 (`tool/run-script.ts`)**：有界日志 + `redactInlinePayloads` 消除内存膨胀与二进制泄漏；子 `AbortController` 传播保证超时立即终止在途宿主机 RPC，不再死等慢工具。
- **R6-2 (`tool/edit.ts`, `tool/apply_patch.ts`, `tool/code-intel.ts`)**：与 `write.ts` 保持一致的守卫顺序与格式化失败原子回滚，补齐 Windows 挂载路径归一化。
- **R6-3 (`lsp/manager.ts`)**：规范路径键 + `pendingStarts` 单飞去重 + 消除双 `which` 扫描，防止并发编辑拉起重复 LSP 子进程及 Windows 大小写漏清理。
- **R6-4 (`tool/truncation.ts`)**：`push` + `reverse()` 消除 `tail` / `both` 截断 $O(K^2)$ 数组搬移。
- **R6-5 (`session/request-budget.ts`, `session/prompt-composition.ts`)**：单遍零克隆流式 Token 累加 + 共享工具 Schema 缓存，显著降低长会话每步内存与 CPU 开销。
- **R6-6 (`session/context-diagnostics.ts`)**：压缩摘要后重置缓存连续性基线，并按微压缩有效字符数统计工具输出占比。
- **R6-7 (`session/inbox-runner.ts`, `session/harness-driver.ts`)**：收口重复的结算取消桥接至单一导出函数。
- **R6-8 (`session/system.ts`)**：环境与日历快照缓存升级为真 LRU，保护长会话 `system[0]` 前缀不被短命子代理淘汰。

---

## 实施步骤

1. 实施 R6-1 与 R6-2：[tool/run-script.ts](../../../packages/opencorvus/src/tool/run-script.ts)、[tool/edit.ts](../../../packages/opencorvus/src/tool/edit.ts)、[tool/apply_patch.ts](../../../packages/opencorvus/src/tool/apply_patch.ts)、[tool/code-intel.ts](../../../packages/opencorvus/src/tool/code-intel.ts)。
2. 实施 R6-3 与 R6-4：[lsp/manager.ts](../../../packages/opencorvus/src/lsp/manager.ts)、[tool/truncation.ts](../../../packages/opencorvus/src/tool/truncation.ts)。
3. 实施 R6-5、R6-6、R6-7 与 R6-8：[session/request-budget.ts](../../../packages/opencorvus/src/session/request-budget.ts)、[session/prompt-composition.ts](../../../packages/opencorvus/src/session/prompt-composition.ts)、[session/context-diagnostics.ts](../../../packages/opencorvus/src/session/context-diagnostics.ts)、[session/inbox-runner.ts](../../../packages/opencorvus/src/session/inbox-runner.ts)、[session/harness-driver.ts](../../../packages/opencorvus/src/session/harness-driver.ts)、[session/system.ts](../../../packages/opencorvus/src/session/system.ts)。
4. 编写聚焦正向测试 `packages/opencorvus/test/harness-round6-runscript-edit-lsp-truncate-budget-diag-lru.test.ts`，运行回归套件、真实 HTTP 端到端验证及全仓门禁检查。
5. 执行第七轮深度审计并将实测证据与审计发现回写本文。

---

## 验证结果与第七轮深度审计记录

### 第六轮实测验证结果

1. **新增聚焦正向行为测试**（[harness-round6-runscript-edit-lsp-truncate-budget-diag-lru.test.ts](../../../packages/opencorvus/test/harness-round6-runscript-edit-lsp-truncate-budget-diag-lru.test.ts)）：
   - `R6-1` 至 `R6-8` 共 **7/7 通过**（35 项正向断言，0 失败）：
     - `RunScriptTool` 将 360 KiB 日志洪峰有界截断于 `MAX_PTC_LOG_CHARS` 并脱敏内联 `data:image/png;base64,...`，在 `timeout_ms: 800` 面对 20s 慢服务器时立即通过子 `AbortController` 取消在途 `webfetch` RPC 并在 `< 5s` 内结算；`run_script`（`655` 字符）与 `code_intel`（`786` 字符）Schema 保持紧凑；
     - `EditTool` 在 `Format.file` 失败时对修改路径恢复原文件字节、对新建路径删除残留文件；
     - `LspManager.getOrStartClient` 对 3 路并发冷启动（含 Windows 盘符大小写混合路径）单飞去重为 1 次语言服务器进程启动与同一客户端实例，并用大小写别名 `disposeWorkspace` 干净释放；
     - `Truncate.output` 线性 `push + reverse()` 在 3,000 行 `tail` 与 `both` 模式下准确保持严格递增行序；
     - `RequestBudget.estimateModelMessagePayload` 零克隆单遍累加器在 ASCII、中文、Emoji 代理对、孤立代理、转义控制符、数组/对象与内联媒体负载上与参考 JSON 字符数和 `Token.estimate` 精确整数一致，并与 `PromptComposition.toolPayloadTexts` 共享 `WeakMap` 缓存；
     - `SessionContextDiagnostics.analyzeMessages` 在压缩摘要消息（`summary: true`）后重置缓存连续性基线（`stalledCacheSteps === 0`）并按已锁存 `part.contextPruning.charsAfter` 统计有效工具输出；
     - `SystemPrompt.sessionCalendar` 真 LRU 缓存在 400 个短命子会话之后仍保留活跃长会话的初始日历快照。
2. **受影响既有回归套件**：
   - 覆盖 `harness-round6-...test.ts`（7/7）、`run-script-thread.test.ts`、`run-script-result-integrity.test.ts`、`tool-output-retention.test.ts`（5/5）、`tool-output-long-line.test.ts`（10/10）、`context-budget-decision.test.ts`（14/14）、`prompt-composition-fingerprint.test.ts`、`harness-round2-capabilities.test.ts`（6/6）、`round6-disjoint-hardening.test.ts`、`sota-wave2-thinking-microcompaction-ast-worktree-lsp-eval.test.ts`（7/7）、`sota-harness-deep-overhaul.test.ts`、`sota-wave4-streaming-reads-profiles-calendar.test.ts`（6/6），合计 **12 个测试文件、104/104 全部通过（0 失败）**。
3. **真实 HTTP 服务器端到端验证（`R6_E2E_OK`）**：
   - `llmTurn=3`、`firstTurnSystemChars=20807`、`firstTurnToolChars=40080`（较第五轮 `40,501` 再降 `-421` 字符）、`firstTurnTotalTokensEst=15227`（较第五轮 `15,332` 再降 `-105` tokens，较第二轮 `18,166` 累计压降 `-2,939` tokens）；
   - 实测 `run_script` 日志脱敏（`observedPtcRedacted=true`）与 800ms 超时在 `1,168 ms` 内取消 20s 慢 `webfetch` RPC（`observedPtcTimeoutFast=true`），`httpServer.stop(true)` 耗时 `36 ms` 干净停机。
4. **全仓门禁检查**：
   - `check:architecture-index`、`check:package-topology`、`api:routes-check`、`typecheck`（8/8 包全绿）均通过。

### 第七轮深度审计发现（7 项具体问题与代码证据）

1. **[P0] `InstructionPrompt.system()` 对远程指令 URL 直接调用裸 `fetch(url)`，完全绕过 `Sandbox` 网络策略、逐跳重定向 SSRF 防护与响应大小上限，且 `sessionSnapshots` 仍为纯 FIFO 且缺并发冷加载去重**：
   - 证据：[session/instruction.ts:244-290](../../../packages/opencorvus/src/session/instruction.ts)。
   - 项目配置 `instructions` 中的远程 URL 不经 `Sandbox.assertNetworkUrlAllowed` / `assertNetworkHostResolvedAllowed` 与 `redirect: "manual"`，且无上限 `res.text()` 易把内网元数据或超大文本注入 `system[0]`；`sessionSnapshots` 命中未刷新 LRU，且并发首次加载缺少单飞去重。
2. **[P0] `SubagentWorktree` 对脏文件与未跟踪文件全量 `fs.readFile` 读入内存（无大文件上限，遇大构建产物可 OOM），且 `inspectSubagentWorktree` 串行执行独立 `git` 命令、未对 `diff_preview` 脱敏**：
   - 证据：[session/subagent-worktree.ts:152-183, 292-318, 384-451](../../../packages/opencorvus/src/session/subagent-worktree.ts)。
   - `captureWorktreeStatusEntries` 逐文件 `fs.readFile` 全量读入算 SHA-256（大文件应流式哈希或先 `stat` 护栏 + 并发批处理）；`readUntrackedFilePreviews` 仅需前 `2,000` 字符却全量 `fs.readFile`（应仅 `open` + 读前 8 KiB）；`rev-list` / `diff --name-only` / `status` 可并行，且 `diff_preview` 缺 `redactInlinePayloads`。
3. **[P1] `SubagentWorktree.cleanupDeletedSessionWorktree` 在 `Session.Event.Deleted` 上以脱轨 `void` 执行，未纳入 `RuntimeExecutionSettlement` 停机栅栏**：
   - 证据：[session/subagent-worktree.ts:582-594](../../../packages/opencorvus/src/session/subagent-worktree.ts)。
   - 删除带隔离 worktree 的会话后若紧接进程/实例停机，后台 `git worktree remove` 被中断可能遗留 `.git/worktrees` 锁与孤儿目录。
4. **[P1] `MemoryTool` 10 分支 `z.discriminatedUnion` 含 7 处手写 `z.preprocess`（应统一为 `z.coerce.number()`）且冗余描述仍占较大首轮 `toolSchemaChars`，且 `memory(write)` 未脱敏内联 base64**：
   - 证据：[tool/memory.ts:19-116, 222-251](../../../packages/opencorvus/src/tool/memory.ts)。
   - 替换为 `z.coerce.number()` 并精简重复描述可显著压缩 Schema 体积，且 `write` 脱敏可防止内联二进制污染语义记忆库。
5. **[P1] `InstructionPrompt.resolve` 每次 `ReadTool` 读取文件都重复执行完整 `systemPaths()` 磁盘扫描**：
   - 证据：[session/instruction.ts:315-352](../../../packages/opencorvus/src/session/instruction.ts)。
   - 批量读取 16 个文件时会重复执行 16 轮 `EffectiveConfig.effective()` + 全局指令探测 + 全祖先链 `readdir` + `Glob.scan`，应按当前工作区/目录缓存或复用已解析的 `systemPaths`。
6. **[P1] `LLM.prepare` 中 `system.join("\n")` 重复计算两次、`prepareStep` 对 `prepared.activeTools` 未过滤不存在的键名，且 `ProviderTransform.OPENAI_RESPONSES_FILE_MIMES` 存在重复 MIME 声明**：
   - 证据：[session/llm.ts:259, 306, 430-432](../../../packages/opencorvus/src/session/llm.ts)、[provider/transform.ts:48-175](../../../packages/opencorvus/src/provider/transform.ts)。
   - `prepared.activeTools` 若含未挂载工具名会在 `activeTools` 映射中写入 `undefined`；`OPENAI_RESPONSES_FILE_MIMES` 中 `text/x-sql`、`text/x-rust`、`text/x-scala` 等条目重复列出。
7. **[P2] `InstructionPrompt.visitedKey` 与同文件内 `Filesystem.normalizeForCompare` 双源分叉**：
   - 证据：[session/instruction.ts:54, 196-199, 323](../../../packages/opencorvus/src/session/instruction.ts)。
   - 同一文件混用两套路径规范化函数，`visitedKey` 仅在 `win32` 转小写而漏掉 macOS 大小写不敏感卷与斜杠归一化，应统一复用 `Filesystem.normalizeForCompare`。
