# Harness 第十二轮根因治理（`MessageStore`/`tool-part-facts` 批量分块消除三重 N+1、`File` 项目索引真缓存与体积护栏、`ObservationMicroCompaction` SQL 下推与无整串估算、`SessionEventLog.importJsonl` 批量递增写入、`CodeIntelTool`/`LspClient` 取消信号与脱敏及核心工具 `z.coerce.number()`/Schema 瘦身）与第十三轮深度审计方案

## Recall

### 1. 用户原始要求

在第十一轮 7 大支柱根因治理交付（`3d541a9ac`）并输出第十二轮 7 项深度审计结论后，用户指令继续落盘实施第十二轮方案、完成端到端验证，并持续排查剩余 Harness 子系统中反科学、不合逻辑与过度抽象的设计问题。

### 2. 验收指标

1. **Pillar R12-1（`MessageStore` + `tool-part-facts` 消除三重/四重 SQLite N+1 与未分块 `inArray`）**：
   - 在 [session/tool-part-facts.ts](../../../packages/opencorvus/src/session/tool-part-facts.ts) 中抽取出单一事实来源的纯组装函数 `assembleToolPart(...)` 与批量投影函数 `projectToolPartsInTransaction(db, rows, sessionIDByMessageID?)`：
     - 批量按分块（`CHUNK_SIZE = 200`）预取缺失的 `MessageTable.session_id`、`ToolPartOutcomeTable`、`PermissionExecutionResultTable`（针对携带 `resultAttemptID` 的 outcome），以及仅针对非 `completed` 工具请求通过 SQLite 窗口函数 `ROW_NUMBER() OVER (PARTITION BY request_part_id ORDER BY time_created DESC, id DESC)` 一次批量取回最新一条 `ToolPartProgressTable` 行；
     - 既有单行 `projectToolPartInTransaction(db, row)` 直接委托或复用同一 `assembleToolPart` 路径，零重复逻辑。
   - 在 [session/message-store.ts](../../../packages/opencorvus/src/session/message-store.ts) 中：
     - `loadPartRows` 按 `200` 分块执行 `inArray(PartTable.message_id, ...)` 与 `inArray(ToolPartRequestTable.message_id, ...)`，规避 SQLite 绑定参数上限；
     - `partsByMessageIDs(messageIDs, sessionIDByMessageID?)` 与 `byIDs`、`stream`、`latestAcrossSessions`、`latestAcrossSessionsBefore`、`read`、`part` 全部透传已知 `sessionID` 映射，并通过 `projectToolPartsInTransaction` 批量组装工具分片，将长会话消息读取从 800–1,000 次 N+1 查询收敛至常数级（每批最多 4–5 次 SQL）。
2. **Pillar R12-2（`File` 项目索引真缓存失效机制、状态释放器与 `readResolvedContent` 体积护栏）**：
   - 在 [file/index.ts](../../../packages/opencorvus/src/file/index.ts) 中：
     - 修复 `cache` 只写不读缺陷：记录 `cache`、`dirty`、`cachedAt`、`generation` 与单飞 `fetching`；订阅 `FileWatcher.Event.Updated`（`add`/`unlink`）与 `File.Event.Edited` 并在 `File.create`/`remove`/`move`/`copy`/`upload` 成功后即时置脏；在 `cache` 有效且未超安全 TTL（`FILE_INDEX_CACHE_TTL_MS = 5_000`）时零重扫复用内存索引；若扫描进行中出现新脏位则不覆写为干净状态；补齐 `createInstanceState` disposer 释放总线订阅；
     - 导出 `MAX_INLINE_READ_BYTES = 16 * 1024 * 1024`，`readResolvedContent` 在读取 PDF/图片/文本前检查 `stat.size`，超过上限直接返回 `{ type: "binary", content: "", sizeBytes: stat.size, mimeType }`，避免整文件读入内存与 Base64 膨胀（下载仍走流式 `/file/download`）。
3. **Pillar R12-3（`ObservationMicroCompaction` 最新检查点 SQL 下推与无整串分配估算）**：
   - 在 [session/request-budget.ts](../../../packages/opencorvus/src/session/request-budget.ts) 中导出单源的 `estimateJsonValueTokens(value, maxChars?)`（基于无整串分配的循环安全递归扫描）与 `estimateMediaPartTokens(part)`（复用 `MEDIA_TOKENS_PER_PART`）。
   - 在 [session/observation-micro-compaction.ts](../../../packages/opencorvus/src/session/observation-micro-compaction.ts) 中：
     - `loadLatchedReceipts(sessionID)` 改为调用 `SessionEventLog.listAfterLatestKind`，通过 `session_event_kind_idx` 在 SQL 侧定位最新 `compaction_checkpoint` 的 `seq` 并仅取其后的 `session_control` 事件；
     - `estimatePartTokens` 移除裸 `JSON.stringify(part.state.input ?? {})` 与 `JSON.stringify(part.state.failure ?? {})`，改用 `RequestBudget.estimateJsonValueTokens`，并为 `part.type === "file"` 计入 `RequestBudget.estimateMediaPartTokens`。
4. **Pillar R12-4（`SessionEventLog.importJsonl` 单次基准 `seq` 分块写入 + 最新检查点过滤查询）**：
   - 在 [session/event-log.ts](../../../packages/opencorvus/src/session/event-log.ts) 中：
     - `importJsonl` 在同一写事务开头仅查询一次当前最大 `seq`，内存递增并分块批量插入，仅在事务末尾注册单次 `Database.effect(() => notifyWake(targetSessionID))`；
     - 新增 `listAfterLatestKind(sessionID, { checkpointKind, kinds })`，利用 `(session_id, kind, seq)` 索引一次查出最新检查点 `seq` 并只拉取 `seq > checkpointSeq` 的目标事件。
5. **Pillar R12-5（`CodeIntelTool` + `LspClient`/`LspManager` 取消传播、共享 UTF-8 截断、脱敏与数字强转）**：
   - 在 [lsp/client.ts](../../../packages/opencorvus/src/lsp/client.ts) 与 [lsp/manager.ts](../../../packages/opencorvus/src/lsp/manager.ts) 中：为 `sendRequest`、`waitForDiagnostics`、`definition`、`references`、`hover`、`documentSymbols`、`workspaceSymbols` 与 `queryCodeIntelligence` 支持可选 `signal?: AbortSignal`，中止时发送标准 LSP `$/cancelRequest` 通知并清理定时器与挂起表。
   - 在 [tool/code-intel.ts](../../../packages/opencorvus/src/tool/code-intel.ts) 中：将 `line`/`character` 改为 `z.coerce.number()`；删除局部重复 `truncateUtf8ByBytes`，复用 `@/util/utf8` 的 `decodeUtf8Prefix`；将序列化后的 LSP 输出通过 `redactInlinePayloads` 脱敏，并透传 `signal: ctx.abort`。
6. **Pillar R12-6（核心工具数字参数统一 `z.coerce.number()`）**：
   - 在 [tool/delegate-agent.ts](../../../packages/opencorvus/src/tool/delegate-agent.ts)（`wait_ms`）、[tool/process.ts](../../../packages/opencorvus/src/tool/process.ts)（`cursor`、`max_chars`、`wait_ms`）、[tool/bash.ts](../../../packages/opencorvus/src/tool/bash.ts)（`timeout`、`leaseTimeout`、`yield_time_ms`、`cols`、`rows`）与 [capability/descriptor.ts](../../../packages/opencorvus/src/capability/descriptor.ts)（`limit`）统一切换为 `z.coerce.number()`，与 `read`/`skill`/`memory`/`search_code`/`glob` 保持一致。
7. **Pillar R12-7（剩余高权重内置工具 Schema 精简）**：
   - 保持全部字段名称、类型、校验与运行时语义不变的前提下，精简 [tool/read.ts](../../../packages/opencorvus/src/tool/read.ts)、[tool/delegate-agent.ts](../../../packages/opencorvus/src/tool/delegate-agent.ts)、[question/types.ts](../../../packages/opencorvus/src/question/types.ts) 与 [capability/descriptor.ts](../../../packages/opencorvus/src/capability/descriptor.ts) 的冗余参数描述，目标将真实 HTTP E2E 首轮 `firstTurnTotalTokensEst` 从 `11,668` 进一步压降至 `~11,200` 区间。
8. **验证门槛**：
   - 新增聚焦正向行为测试 `packages/opencorvus/test/harness-round12-message-store-file-index-micro-compaction-event-log-code-intel-schema.test.ts`；
   - 运行所有直接受影响的既有回归套件（`file-search-order.test.ts`、`server/file-read-identity.test.ts`、`server/work-ledger-event-fanout.test.ts`、`file-text-admission.test.ts`、`file-attachment-editability.test.ts`、`capability/reveal-owner.test.ts`、`harness-round4-parity.test.ts`、`harness-p0-p1-modernization.test.ts`、`harness-deep-hardening.test.ts` 等）；
   - 真实 HTTP 服务器端到端验证（覆盖更低的首轮 Token 与批量消息读取/文件索引/工具流式回环）；
   - 全仓检查器通过：`typecheck`、`check:module-topology -- --index`、`check:architecture-index`、`check:package-topology`、`api:routes-check`、`docs:check`。
9. **第十三轮深度审计**：继续排查剩余关键热路径（`session/processor.ts`、`session/llm.ts`、`session/compaction.ts`、`session/instruction.ts`、`mcp/index.ts`、`tool/run-script.ts`、`tool/webfetch.ts`、`tool/todo.ts`、`runtime/agent-loop.ts`、`permission/next.ts` 等），输出带精确文件与行号证据的下一轮治理清单。

### 3. 硬约束

- 遵循根目录 [AGENTS.md](../../../AGENTS.md)：单一事实源、无 fallback/兼容层/影子状态、宿主中立、非 UI 仅写正向行为测试、不触碰工作区既有无关改动、完成后独立提交并拉取合并远端自动推送。
- 实证契约核对：
  - `file-search-order.test.ts` 与 `server/work-ledger-event-fanout.test.ts:605-624` 要求 `Bus.publish(FileWatcher.Event.Updated, ...)` 后 `/find/file` 立即看到增删文件，且多轮连续 `File.search` 返回确定顺序；
  - `file/watcher.ts` 不依赖 `file/index.ts`，在 `file/index.ts` 中订阅 `FileWatcher.Event.Updated` 不产生模块环；
  - `SessionEventTable` 已有 `session_event_kind_idx (session_id, kind, seq)` 索引，`listAfterLatestKind` 可直接命中索引；
  - `File.Content` 已声明 `{ type: "binary", content: "", sizeBytes, mimeType }`，`MAX_INLINE_READ_BYTES` 护栏无需变更公开 HTTP 响应结构。

### 4. 已读资料与全仓搜索结果

- 已完整阅读 `session/message-store.ts`、`session/tool-part-facts.ts`、`session/tool-outcome-facts.ts`、`session/session.sql.ts`、`file/index.ts`、`file/watcher.ts`、`session/observation-micro-compaction.ts`、`session/request-budget.ts`、`session/event-log.ts`、`lsp/client.ts`、`lsp/manager.ts`、`tool/code-intel.ts`、`tool/process.ts`、`tool/delegate-agent.ts`、`tool/bash.ts`、`tool/read.ts`、`question/types.ts`、`capability/descriptor.ts`、`util/utf8.ts` 及全仓调用点与测试。

---

## 问题深度与影响面分析

- **R12-1 (`session/message-store.ts`, `session/tool-part-facts.ts`)**：批量加载与窗口函数预取将长会话读取的 $O(3N)$ SQLite 查询压至常数级 $O(1)$（每分块 4–5 条查询），并消除超长 `inArray` 绑定上限风险。
- **R12-2 (`file/index.ts`)**：使 `File` 项目索引缓存真实生效、带事件即时失效与状态释放器，同时阻止超大文件经 `File.read`/`readSource` 触发整文件内存与 Base64 膨胀。
- **R12-3 & R12-4 (`session/event-log.ts`, `session/request-budget.ts`, `session/observation-micro-compaction.ts`)**：将最新检查点过滤下推到索引 SQL，复用单源无整串分配估算并消除 `importJsonl` 逐行重查 `seq`。
- **R12-5 (`lsp/client.ts`, `lsp/manager.ts`, `tool/code-intel.ts`)**：打通 `AbortSignal` 与标准 LSP `$/cancelRequest`，消除重复 UTF-8 截断实现并补齐敏感负载脱敏与数字强转。
- **R12-6 & R12-7 (`tool/delegate-agent.ts`, `tool/process.ts`, `tool/bash.ts`, `tool/read.ts`, `question/types.ts`, `capability/descriptor.ts`)**：收齐剩余核心工具数字参数强转并继续压降常驻首轮 Token 开销。

---

## 实施步骤

1. 实施 R12-1：[session/tool-outcome-facts.ts](../../../packages/opencorvus/src/session/tool-outcome-facts.ts)、[session/tool-part-facts.ts](../../../packages/opencorvus/src/session/tool-part-facts.ts)、[session/message-store.ts](../../../packages/opencorvus/src/session/message-store.ts)。
2. 实施 R12-2：[file/index.ts](../../../packages/opencorvus/src/file/index.ts)。
3. 实施 R12-3 与 R12-4：[session/event-log.ts](../../../packages/opencorvus/src/session/event-log.ts)、[session/request-budget.ts](../../../packages/opencorvus/src/session/request-budget.ts)、[session/observation-micro-compaction.ts](../../../packages/opencorvus/src/session/observation-micro-compaction.ts)。
4. 实施 R12-5：[lsp/client.ts](../../../packages/opencorvus/src/lsp/client.ts)、[lsp/manager.ts](../../../packages/opencorvus/src/lsp/manager.ts)、[tool/code-intel.ts](../../../packages/opencorvus/src/tool/code-intel.ts)。
5. 实施 R12-6 与 R12-7：[tool/delegate-agent.ts](../../../packages/opencorvus/src/tool/delegate-agent.ts)、[tool/process.ts](../../../packages/opencorvus/src/tool/process.ts)、[tool/bash.ts](../../../packages/opencorvus/src/tool/bash.ts)、[tool/read.ts](../../../packages/opencorvus/src/tool/read.ts)、[capability/descriptor.ts](../../../packages/opencorvus/src/capability/descriptor.ts)（保留公开 OpenAPI 绑定的 [question/types.ts](../../../packages/opencorvus/src/question/types.ts) 原样不变以维持 SDK 契约零漂移）。
6. 编写聚焦正向测试 [harness-round12-message-store-file-index-micro-compaction-event-log-code-intel-schema.test.ts](../../../packages/opencorvus/test/harness-round12-message-store-file-index-micro-compaction-event-log-code-intel-schema.test.ts)，运行回归测试、真实 HTTP E2E 与全仓门禁。
7. 完成第十三轮深度审计并将实测指标与审计清单回写本文。

---

## 第十二轮验证结果

1. **新增聚焦正向测试**：
   - `packages/opencorvus/test/harness-round12-message-store-file-index-micro-compaction-event-log-code-intel-schema.test.ts`：**5/5 通过（117 expect() calls，0 失败）**，覆盖 `MessageStore` 与 `projectToolPartsInTransaction` 批量混合投影与最新进度行窗口选取、`File` 项目索引真缓存命中与 `FileWatcher.Event.Updated` 即时失效及 `MAX_INLINE_READ_BYTES` 超限二元元数据护栏、`SessionEventLog.importJsonl` 单次基准 `seq` 分块递增与 `listAfterLatestKind` 检查点 SQL 过滤、`RequestBudget.estimateJsonValueTokens` 循环/`BigInt` 安全零分配估算与媒体权重、`CodeIntelTool` 数字坐标强转 + 真实 mock stdio LSP `redactInlinePayloads` 脱敏 + `AbortSignal` 发送标准 `$/cancelRequest` 取消通知，以及核心工具 `z.coerce.number()` 统一强转。
2. **既有受影响回归测试**：
   - `harness-round4-parity.test.ts`：**10/10 通过（99 expect() calls）**；
   - `file-attachment-editability.test.ts`、`file-search-order.test.ts`、`file-text-admission.test.ts`、`harness-deep-hardening.test.ts`、`harness-p0-p1-modernization.test.ts`、`capability/reveal-owner.test.ts`、`server/file-read-identity.test.ts`、`server/work-ledger-event-fanout.test.ts`：**88/88 通过（756 expect() calls，0 失败）**。
3. **真实 HTTP 服务器端到端验证（Live HTTP E2E）**：
   - 结果：`R12_E2E_OK`
   - 关键指标：`llmTurn = 4`，`firstTurnSystemChars = 18,203`，`firstTurnToolChars = 27,393`，**`firstTurnTotalTokensEst = 11,404`**（较第十一轮 `11,668` 再降 **-264 tokens**，较第二轮基线 `18,166` 累计压缩 **-6,762 tokens / -37.2%**）；`/find/file` 精确返回 `["target.ts"]`，字符串超时 `bash(timeout: "5000")` 与流式 `read` -> `edit` 全部成功，`GET /session/:id/message` 批量投影返回全部 3 个已完成工具分片且耗时仅 `4ms`，`stopElapsedMs = 95`。
4. **全仓门禁**：
   - `bun run typecheck`：**8/8 packages 全部通过**；
   - `check:architecture-index`（20 docs）、`check:package-topology`（10 packages）、`api:routes-check`（37 files，OpenAPI 零漂移）、`docs:check`（368 ops, 27 groups）及 `check:module-topology -- --index` 全部通过。

---

## 第十三轮深度审计（已定位 7 项根因缺陷）

1. **R13-1（P0，`SessionSummary.summarize` 为提取 2 个快照哈希全量水合整会话消息与工具输出）**
   - 位置：[session/summary.ts](../../../packages/opencorvus/src/session/summary.ts) 第 91–167 行。
   - 现象与根因：`SessionSummary.summarize` 每次调用 `Session.messages({ sessionID })` 拉取整会话全部消息与完整工具输出，随后 `computeDiff` 仅扫描最早的 `step-start`/`patch` 快照哈希 `from` 与最新的 `step-finish` 快照哈希 `to`。在 200 轮长会话中会反复将数十 MB 工具输出从 SQLite 水合进内存。
   - 治理方向：新增 2 条带 `LIMIT 1` 的索引查询直接检索 `PartTable JOIN MessageTable` 中该会话的最早 `step-start`/`patch` 与最新 `step-finish` 哈希，零工具输出水合即可算出相同 diff。

2. **R13-2（P0，`SessionStatus` 进程级单例表永不回收导致长驻服务端内存泄漏 + 每次状态切换重复查库）**
   - 位置：[session/status.ts](../../../packages/opencorvus/src/session/status.ts) 第 116–123、258–263、313–331、374–415 行。
   - 现象与根因：`executionStates`、`executionOccurrences`、`finishedPromptGenerationOwners` 仅在会话物理删除时经 `release(sessionID)` 清理，常规会话结束后终态条目与 `AbortSignal` 引用永久驻留进程内存；且 `SessionStatus.set` 每次状态跃迁（`streaming` / `retry` / `idle` / `terminal`）均执行同步 `requireDurableInputMessage` SQLite 查询，未对同一已验证的 `(sessionID, inputMessageID)` 做短生命周期复用。
   - 治理方向：对已完成/非活跃终态条目实施有界真 LRU 回收（永不驱逐活跃 `streaming`/`retry`/`continuing` 或存在未完成 `publications`/`settlementWaiters` 的会话），并在同一活跃 `executionOccurrences` 复用已校验的 `inputMessageID` 合法性。

3. **R13-3（P1，`PermissionPolicyRules` 每条规则重复编译正则且重复执行同步 `realpathSync`）**
   - 位置：[permission/policy-rules.ts](../../../packages/opencorvus/src/permission/policy-rules.ts) 第 76–171 行。
   - 现象与根因：`globToRegExp` 在每次工具调用的每条 `deny`/`ask`/`allow` 规则匹配时重新构造并编译 `RegExp`；`matchesPathRule` 在每条路径规则内重复对 `workspaceRoot` 与 `targetPath` 执行同步 `resolveCanonicalPathSync`（`fs.realpathSync`），多规则配置下每次文件读写都会触发多次冗余同步文件系统调用。
   - 治理方向：为 `globToRegExp` 增加有界真 LRU 编译缓存，并在单次规则集评估前一次性解析并复用规范化的 `workspaceRoot` 与 `targetPath` 候选路径集。

4. **R13-4（P1，`WebFetchTool` 绕过会话级 `EffectiveConfig`、每请求重建 `TurndownService` 且与 `WebSearchTool` 缺少数字强转）**
   - 位置：[tool/webfetch.ts](../../../packages/opencorvus/src/tool/webfetch.ts) 第 73、120、358–366 行；[tool/websearch.ts](../../../packages/opencorvus/src/tool/websearch.ts) 第 16 行。
   - 现象与根因：`executeWebFetch` 第 120 行调用全局 `Config.get()` 而非 `EffectiveConfig.effective({ sessionID: ctx.sessionID })`，忽略了会话级沙箱/代理覆盖；第 358 行每次抓取 HTML 都新建并配置一份 `TurndownService` 实例；`webfetch.timeout` 与 `websearch.numResults` 仍使用严格 `z.number()` 而非 `z.coerce.number()`。
   - 治理方向：改用 `EffectiveConfig.effective({ sessionID: ctx.sessionID })`（失败回退至 `EffectiveConfig.effective()`）、复用模块级只读配置好的 `TurndownService` 单例，并将两处数值参数统一改为 `z.coerce.number()`。

5. **R13-5（P1，`TodoStore.getBySessionIDs` 未分块 `inArray` 存在 SQLite 参数上限风险）**
   - 位置：[session/todo-store.ts](../../../packages/opencorvus/src/session/todo-store.ts) 第 70–78 行。
   - 现象与根因：`getBySessionIDs` 直接将全量 `sessionIDs` 传入 `inArray(TodoTable.session_id, sessionIDs)` 与 `inArray(TodoSnapshotTable.session_id, sessionIDs)`，当工作台会话数超过 SQLite 绑定参数上限时会直接抛出 SQL 错。
   - 治理方向：按固定块大小（`200`）分块查询 `TodoTable` 与 `TodoSnapshotTable` 并保持结果排序与完整性契约不变。

6. **R13-6（P1，`SessionCompaction` 工具输入投影缺少 `BigInt` 处理导致压缩崩溃）**
   - 位置：[session/compaction.ts](../../../packages/opencorvus/src/session/compaction.ts) 第 180–184、212 行。
   - 现象与根因：`projectToolInputValue` 第 212 行对非对象原始值直接原样返回，遇到 `typeof value === "bigint"` 时不会转换为字符串，随后第 181 行 `jsonForTranscript` 调用裸 `JSON.stringify(value)` 抛出 `TypeError: Do not know how to serialize a BigInt`，直接阻断整条会话压缩流程。
   - 治理方向：在 `projectToolInputValue` 中将 `bigint` 安全映射为字符串（同时防护不可序列化 `symbol`/`function` 及循环结构）并在 `jsonForTranscript` 保持确定性输出。

7. **R13-7（P2，`SessionStatus.set` 重复 `JSON.stringify` 状态比较与剩余常驻工具描述精简）**
   - 位置：[session/status.ts](../../../packages/opencorvus/src/session/status.ts) 第 379、385、395、400、402 行；[tool/webfetch.ts](../../../packages/opencorvus/src/tool/webfetch.ts) 第 67–74 行、[tool/todo.ts](../../../packages/opencorvus/src/tool/todo.ts) 第 14 行、[tool/write.ts](../../../packages/opencorvus/src/tool/write.ts) 第 19–45 行、[tool/edit.ts](../../../packages/opencorvus/src/tool/edit.ts) 第 41–70 行。
   - 现象与根因：`SessionStatus.set` 单次调用对同一状态对象最多执行 5 次 `JSON.stringify` 仅做等价判定；剩余常驻工具参数描述仍有可无损压缩空间。
   - 治理方向：改用零分配字段比较函数 `sameSessionStatus`，并无损精简剩余 LLM 侧工具描述，将首轮 Token 推近 `~11,000` 区间。
