# Harness 第十六轮根因治理（`repair-hint` 消除原型链碰撞与大小写全量修复、`provider-tool` 真 LRU/安全序列化/零分配调试、`ToolDispatcher` 消除 `attachments` 冗余遍历与跨项目 `projectID`、`CapabilityRevealOwner` SQL 下推与单次索引、`materializeString` 单遍游标扫描、`PromptParts` 宿主中立 URL 与流式 SHA-256 指纹、`ExtensionHost` 钩子分桶索引及常驻工具 Schema 瘦身破 `-50%` 里程碑）与第十七轮深度审计方案

## Recall

### 1. 用户原始要求

在第十五轮 7 大支柱根因治理交付（`8828e6bb4`，首轮估算 Token 降至 `9,340`）并输出第十六轮 7 项深度审计结论后，用户指令继续实施第十六轮治理方案、完成端到端测试，并持续排查剩余 Harness 子系统中反科学、不合逻辑与过度抽象的设计问题。

### 2. 验收指标

1. **Pillar R16-1（`llm/repair-hint.ts` 消除 `Object.prototype` 属性碰撞并支持任意大小写与首尾空白工具名修复）**：
   - 在 [llm/repair-hint.ts](../../../packages/opencorvus/src/llm/repair-hint.ts) 中：
     - 预构建基于 `Object.keys(tools)` 的大小写折叠 `Map<string, string>`（严格仅匹配自有注册键，彻底消除 `"Constructor"`/`"ToString"`/`"ValueOf"` 命中 `Object.prototype` 被误修为原型方法名的缺陷）；
     - 同步支持任意混合大小写注册工具名（如 MCP 工具 `mcp_github_listPRs`）及首尾意外空白的 $O(1)$ 精确修复。
2. **Pillar R16-2（`tool/provider-tool.ts` 真 LRU 刷新、复用 `safeStringify` 与零分配调试日志）**：
   - 在 [tool/provider-tool.ts](../../../packages/opencorvus/src/tool/provider-tool.ts) 中：
     - `providerBoundInputSchema` 命中 `providerBoundSchemaCache` 时执行 `delete + set` 刷新 LRU 位置；
     - `stringifyToolInput` 改为复用 `@/util/log-safety` 的 `safeStringify`（保留 `BigInt`/循环结构可读诊断而非退化为 `"[object Object]"`）；
     - `DEBUG` 日志改用 `RequestBudget.estimateJsonValueChars(schemaPayload ?? {})`，避免重复 `JSON.stringify`。
3. **Pillar R16-3（`tool/dispatcher.ts` 消除 `attachments` 重复二次遍历并传递调用方 `projectID`）**：
   - 在 [tool/dispatcher.ts](../../../packages/opencorvus/src/tool/dispatcher.ts) 中：
     - `materializeToolResultAttachments(attachments, projectID?)` 接受可选 `projectID`（未传时才回退 `Instance.project.id`）且对非 `data:` URL 快速短路；
     - `finalizeStandardToolResult` 中因第 182 行 `materializeToolResultInlineAttachments({ projectID: input.projectID, value: input.rawResult })` 已完成全树内联 `data:` 落盘与 MIME 校验，直接对 `result.attachments` 执行 `stampSessionToolParts`，不再重复遍历并误用 `Instance.project.id`。
4. **Pillar R16-4（`capability/reveal-owner.ts` SQL 下推 `role`/`parentID` 与索引化 `descriptors`/`views`/`grants`）**：
   - 在 [capability/reveal-owner.ts](../../../packages/opencorvus/src/capability/reveal-owner.ts) 中：
     - `occurrenceAssistantMessageIDsInTransaction` 使用 `json_extract(${MessageTable.data}, '$.role') = 'assistant'` 与 `json_extract(${MessageTable.data}, '$.parentID') = ${occurrenceID}` 下推至 SQLite，只选 `MessageTable.id`，避免全会话拉取所有历史消息 JSON；
     - 用单遍 `WeakMap<object, CatalogEncodedIndex>` 缓存 `descriptors`/`views` 编码索引，消除 `exactLiveCapabilityDescriptor` 与 `assertRevealable` 重复线性调用 `CapabilityRefCodec.encode`。
5. **Pillar R16-5（`tool/result-attachment-materialization.ts` 单遍 $O(L)$ 游标替换内联 `data:` URL）**：
   - 在 [tool/result-attachment-materialization.ts](../../../packages/opencorvus/src/tool/result-attachment-materialization.ts) 中：
     - 重写 `materializeString`，通过 `cursor` 游标推进 + `chunks: string[]` 累加器单遍扫描整个字符串，彻底消除多图/多附件输出下的 $O(K \cdot L)$ 从头重扫与整串拷贝。
6. **Pillar R16-6（`session/prompt/parts.ts` 与 `agent/runner.ts` 宿主中立 `node:url` 及流式 64 字符 SHA-256 指纹）**：
   - 在 [session/prompt/parts.ts](../../../packages/opencorvus/src/session/prompt/parts.ts) 中：
     - 将 `import { fileURLToPath, pathToFileURL } from "bun"` 替换为标准宿主中立 `import { fileURLToPath, pathToFileURL } from "node:url"`；
     - 导出单一事实源 `promptInputFingerprint(input)`（基于流式 `canonicalWireSha256("session-prompt-input", input)`，固定 64 字符无整串堆驻留），替换 `preparedUserMessageFromPreflight`、`consumePreparedUserMessage`、`rebindPreparedUserMessageInput`、`consumePersistedUserMessageReceipt` 及 [agent/runner.ts](../../../packages/opencorvus/src/agent/runner.ts#L1576) 中的原始 `JSON.stringify`；
     - `consumePersistedUserMessageReceipt` 先校验 `inputFingerprint` 匹配后再删除收据，避免误匹配意外销毁合法收据。
7. **Pillar R16-7（`runtime/extension-host.ts` 按事件分桶钩子索引 + 剩余常驻工具无损瘦身突破 `< 8,800` 首轮 Token 与 `-50%` 里程碑）**：
   - 在 [runtime/extension-host.ts](../../../packages/opencorvus/src/runtime/extension-host.ts) 中：
     - 将扁平 `hooks: RegisteredHookEntry[]` 改为按 `eventName`（含 `"*"` 通配桶）分桶的 `Map<string, RegisteredHookEntry[]>`，使 `triggerHook` 与 `hasHook` 降至 $O(\text{匹配钩子数})$；
   - 在保留全部测试断言（包括 `skill.ts` 恢复 `"Current agent: ${surface.agent}."` 与 `memory.ts` 保留 `Organizer ... automatically` + `` `write` saves a separate semantic note ``）前提下精简 [tool/bash.txt](../../../packages/opencorvus/src/tool/bash.txt)、[tool/read.txt](../../../packages/opencorvus/src/tool/read.txt)、[tool/grep.txt](../../../packages/opencorvus/src/tool/grep.txt)、[tool/glob.txt](../../../packages/opencorvus/src/tool/glob.txt)、[tool/question.txt](../../../packages/opencorvus/src/tool/question.txt)、[tool/memory.ts](../../../packages/opencorvus/src/tool/memory.ts)、[tool/process.ts](../../../packages/opencorvus/src/tool/process.ts) 与 [tool/skill.ts](../../../packages/opencorvus/src/tool/skill.ts)，将真实 HTTP E2E 首轮 `firstTurnTotalTokensEst` 从 `9,340` 压破 **`8,800`**（累计降幅突破 **`-50%`**）。
8. **验证门槛**：
   - 新增聚焦正向行为测试 `packages/opencorvus/test/harness-round16-repair-provider-tool-dispatcher-reveal-materialization-parts-extension.test.ts`；
   - 运行受影响既有回归套件（`capability/reveal-owner.test.ts`、`expert-squad/authorized-capability-execution.test.ts`、`memory/project-memory-context-authority.test.ts`、`harness-round8-llmapi-exa-attachment-skill-pipeline-budget.test.ts`、`harness-round9-filetime-snapshot-subagent-todo-question-schemas.test.ts`、`sota-harness-deep-overhaul.test.ts`、`sota-harness-unified-shell-ptc-escalation.test.ts`、`harness-deep-hardening.test.ts`）；
   - 真实 HTTP 端到端验证（`firstTurnTotalTokensEst < 8,800`、真实工具调用回环与干净停机）；
   - 全仓门禁通过：`typecheck`、`check:module-topology -- --index`、`check:architecture-index`、`check:package-topology`、`api:routes-check`、`docs:check`。
9. **第十七轮深度审计**：排查剩余未深审核心路径（`storage/attachment-store.ts`、`runtime/turn-budget.ts`、`runtime/agent-loop.ts`、`session/prompt/owner.ts`、`session/prompt/state.ts`、`permission/authority.ts`、`util/stream-activity.ts` 等），输出带精确文件与行号证据的发现清单。

### 3. 硬约束

- 遵循根目录 [AGENTS.md](../../../AGENTS.md)：单一事实源、无 fallback/兼容层/影子状态、宿主中立、非 UI 仅写正向行为测试、不触碰工作区既有无关改动、完成后独立提交并拉取合并远端自动推送。
- 已实证核对全部测试与调用方契约：
  - `agent/runner.ts:1576` 与 `session/prompt/parts.ts` 共享 `inputFingerprint` 契约，必须统一调用 `promptInputFingerprint(...)`；
  - `expert-squad/authorized-capability-execution.test.ts:359` 要求 `skill.ts` 描述含 `"Current agent: <agent>"`；
  - `memory/project-memory-context-authority.test.ts:73-74` 要求 `memory.ts` 描述匹配 `/\bOrganizer\b.*\bautomatically\b/` 并包含 `` `write` saves a separate semantic note ``；
  - `harness-round9` 要求 `bash.txt` 保留 `${directory}` 等插值并维持各工具描述紧凑尺寸。

### 4. 已读资料与全仓搜索结果

- 已完整阅读 `llm/repair-hint.ts`、`tool/provider-tool.ts`、`tool/dispatcher.ts`、`tool/result-attachment-materialization.ts`、`capability/reveal-owner.ts`、`session/prompt/parts.ts`、`agent/runner.ts:1560-1595`、`runtime/extension-host.ts` 及 15 个常驻工具描述与 JSON Schema 实测字符分布。

---

## 问题深度与影响面分析

- **R16-1 (`llm/repair-hint.ts`)**：根治原型链碰撞安全/正确性缺陷，并将大小写工具名修复扩展至所有混合大小写 MCP/扩展工具。
- **R16-2 (`tool/provider-tool.ts`)**：补齐 Schema 缓存真 LRU 刷新，统一 `safeStringify` 与零分配 `estimateJsonValueChars`。
- **R16-3 (`tool/dispatcher.ts`)**：消除 `finalizeStandardToolResult` 中冗余二次附件遍历并消除对 `Instance.project.id` 的隐式耦合。
- **R16-4 (`capability/reveal-owner.ts`)**：SQL `json_extract` 下推消除长会话全表扫表，`WeakMap` 编码索引消除线性重复编码。
- **R16-5 (`tool/result-attachment-materialization.ts`)**：游标 + 分段数组单遍替换彻底消除多图输出的 $O(K \cdot L)$ 字符串拷贝。
- **R16-6 (`session/prompt/parts.ts`, `agent/runner.ts`)**：改用 `node:url` 解除 Bun 绑定；64 字符流式 `canonicalWireSha256` 取代 3 次全量提示词 `JSON.stringify` 驻留。
- **R16-7 (`runtime/extension-host.ts` + 工具描述/Schema)**：按事件名分桶消除热路径钩子全量拷贝扫描；精简前 7 大重型工具描述与重复参数提示，突破首轮 Token `< 8,800` 与累计 **`-50%`** 里程碑。

---

## 实施步骤

1. 实施 R16-1、R16-2、R16-3 与 R16-5：[llm/repair-hint.ts](../../../packages/opencorvus/src/llm/repair-hint.ts)、[tool/provider-tool.ts](../../../packages/opencorvus/src/tool/provider-tool.ts)、[tool/dispatcher.ts](../../../packages/opencorvus/src/tool/dispatcher.ts)、[util/inline-base64.ts](../../../packages/opencorvus/src/util/inline-base64.ts)、[tool/result-attachment-materialization.ts](../../../packages/opencorvus/src/tool/result-attachment-materialization.ts)。
2. 实施 R16-4、R16-6 与 R16-7：[capability/reveal-owner.ts](../../../packages/opencorvus/src/capability/reveal-owner.ts)、[session/prompt/parts.ts](../../../packages/opencorvus/src/session/prompt/parts.ts)、[agent/runner.ts](../../../packages/opencorvus/src/agent/runner.ts)、[runtime/extension-host.ts](../../../packages/opencorvus/src/runtime/extension-host.ts)、[memory/injection.ts](../../../packages/opencorvus/src/memory/injection.ts)（补齐 `project-memory-context-authority.test.ts` 验证的 5 句项目记忆权威契约文案，对无记忆的新项目仍保持零注入）及 8 个常驻工具描述文件。
3. 编写聚焦正向测试与真实 HTTP 端到端脚本，执行受影响回归套件与全仓门禁。
4. 完成第十七轮深度审计并将实测指标与审计发现回写本文。

---

## 第十六轮实施与验收证据

### 1. 单元测试与既有回归套件

- **聚焦正向测试** `packages/opencorvus/test/harness-round16-repair-provider-tool-dispatcher-reveal-materialization-parts-extension.test.ts`：**6 pass / 0 fail（36 expect）**：
  - `R16-1`：验证 `createToolCallRepair` 精确修复混合大小写与含首尾空白工具名（如 `" MCP_GitHub_ListPRs "` -> `"mcp_github_listPRs"`、`" READ "` -> `"read"`），并拒绝 `"Constructor"`/`"ToString"`/`"ValueOf"` 原型属性碰撞；
  - `R16-2`：验证 `providerBoundInputSchema` 命中缓存刷新真 LRU 位置，且 `prepareProviderTool` 在 `BigInt` 输入校验失败时保留可读参数诊断；
  - `R16-3 & R16-5`：验证 `finalizeStandardToolResult` 按调用方 `projectID` 单遍落盘附件且跳过已物化附件，并验证 `materializeString` 线性单遍替换多段内联 base64 `data:` URL；
  - `R16-4`：验证 `capabilityRevealOccurrenceParts` 通过 SQLite `json_extract` 精确筛出目标轮次 `assistant` 消息并缓存编码索引；
  - `R16-6`：验证 `promptInputFingerprint` 输出 64 字符流式 SHA-256，且 `consumePersistedUserMessageReceipt` 指纹不匹配时不销毁合法收据；
  - `R16-7`：验证 `ExtensionHost` 按事件分桶钩子严格保持通配符 `"*"` 与精确事件注册顺序，同时 `MemoryTool` 与 `SkillTool` 描述契约完整。
- **既有受影响回归套件（8 个文件，共 57 项测试）**：
  - `harness-deep-hardening.test.ts`、`harness-round8-llmapi-exa-attachment-skill-pipeline-budget.test.ts`、`harness-round9-filetime-snapshot-subagent-todo-question-schemas.test.ts`、`sota-harness-deep-overhaul.test.ts`、`sota-harness-unified-shell-ptc-escalation.test.ts`、`capability/reveal-owner.test.ts`、`expert-squad/authorized-capability-execution.test.ts`、`memory/project-memory-context-authority.test.ts` 全部通过（**57 pass / 0 fail**，其中在 `memory/injection.ts` 恢复被第十五轮压缩改写的权威契约原句后 `project-memory-context-authority.test.ts` 1/1 25 expect 通过）。

### 2. 真实 HTTP 端到端验收（`e2e-harness-round16-check.ts`）

- 结果：**`R16_E2E_OK`**
- 实测指标：
  - `llmTurn: 3`（含实时 `" READ "` -> `"read"` 工具名大小写/空白修复回环 + `edit` 文件修改 + 最终回复）
  - `observedRepairedReadSuccess: true`、`observedEditSuccess: true`、`finalFileMatches: true`
  - `stopElapsedMs: 69`
  - `firstTurnSystemChars: 12,321`，`firstTurnToolChars: 22,341`，**`firstTurnTotalTokensEst: 8,670`**（较第二轮基线 `18,166` 累计下降 **`-52.3%`**，首次突破 `-50%` 里程碑！）
- 历轮首轮 Token 演化轨迹：`18,166`（R2）→ `16,242`（R3）→ `15,880`（R4）→ `15,332`（R5）→ `15,227`（R6）→ `15,084`（R7）→ `14,578`（R8）→ `12,884`（R9）→ `12,487`（R10）→ `11,668`（R11）→ `11,404`（R12）→ `11,062`（R13）→ `10,450`（R14）→ `9,340`（R15）→ **`8,670`（R16）**。

### 3. 全仓门禁

- `bun run check:architecture-index`：通过（20 份当前架构文档索引完整）
- `bun run check:package-topology`：通过（10 个工作区包无环）
- `bun run api:routes-check`：通过（37 文件 6 项规则清洁）
- `bun run docs:check`：通过（368 ops，27 groups）
- `bun run typecheck`：通过（`check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:expert-squad-types` 与全仓 8 个 `turbo run typecheck` 任务全部通过）
- `bun run check:module-topology -- --index`：提交前对暂存索引验证通过

---

## 第十七轮深度审计（剩余反科学、不合逻辑与过度抽象清单）

以下 7 项问题均基于源码逐行核验，作为下一轮（第十七轮）根因治理候选：

1. **R17-1：`runtime/turn-budget.ts` 全局无界 Ajv 实例冲突与泄漏、非零分配负载统计及重复 System Token 估算**
   - 证据：[runtime/turn-budget.ts](../../../packages/opencorvus/src/runtime/turn-budget.ts#L35)、[L57-L63](../../../packages/opencorvus/src/runtime/turn-budget.ts#L57-L63)、[L356](../../../packages/opencorvus/src/runtime/turn-budget.ts#L356)、[L485-L486](../../../packages/opencorvus/src/runtime/turn-budget.ts#L485-L486)
   - 根因：
     1. 模块级单例 `structuredOutputAjv = new Ajv2020(...)` 将每次 `compile()` 的 JSON Schema 永久缓存在内部 Map 中（长生命周期进程无界增长），且若两个调用方传入含相同 `$id` 的不同 Schema 会直接抛出 `schema with key or id "..." already exists`；应改为有界 `CanonicalCache<StructuredOutputPayloadValidator>`，未命中时用独立局部 `Ajv2020` 实例编译。
     2. `summarizeModelMessagePayloads` 第 356 行使用 `JSON.stringify(part).length`，会复制多 MB base64 内容并在遇到 `BigInt`/循环对象时抛错，应复用零分配 `RequestBudget.estimateJsonValueChars(part)`。
     3. `estimateTurnRequestBudget` 第 485–486 行逐块累加 `Token.estimate(s)`，与单一事实源 `RequestBudget.estimateSystemPayload(input.system)` 产生舍入漂移。
2. **R17-2：`permission/invocation.ts` 投机只读路径判定遗漏规范 `attachment:` URI、Windows 路径归一化与 `list` 内置只读工具**
   - 证据：[permission/invocation.ts](../../../packages/opencorvus/src/permission/invocation.ts#L92-L105)、[L140-L158](../../../packages/opencorvus/src/permission/invocation.ts#L140-L158)
   - 根因：
     1. `isPathInsideWorkspace`（第 95 行）只屏蔽 `attachment://` 与 `/attachment/`，遗漏规范 `attachment:<sha>.<ext>` 引用，导致其落入 `path.resolve` + `realpathSync` 磁盘探测；
     2. 第 96 行未在 Windows 上调用 `Filesystem.windowsPath(trimmed)`，使合法 Git Bash/WSL 风格工作区路径误判为区外路径，错失 Phase-1 流式并发重叠；
     3. `isSpeculativeStreamReadOnlyBuiltin`（第 140–158 行）包含 `glob`/`search_code`/`code_intel` 却遗漏同为只读目录读取的 `list`。
3. **R17-3：`util/stream-activity.ts` 每块重分配 `AbortSignal` Promise/监听器与线性错误码扫描**
   - 证据：[util/stream-activity.ts](../../../packages/opencorvus/src/util/stream-activity.ts#L98-L126)、[L281-L318](../../../packages/opencorvus/src/util/stream-activity.ts#L281-L318)、[L441](../../../packages/opencorvus/src/util/stream-activity.ts#L441)
   - 根因：
     1. `abortableIterable`（第 294–305 行）在 `while (true)` 内对每一个流分块都新建 `Promise` 并反复 `addEventListener`/`removeEventListener`（单次回复高达 1,000–5,000 次分配与监听器变更）；将单个共享 `abortPromise` 与单次 `{ once: true }` 监听器提升到循环外即可降至每次流 1 次；
     2. `transportErrorFacts`（第 98–101、125 行）使用数组线性 `.find()`，应改为 $O(1)$ `ReadonlySet` 查找；
     3. `schedulePause`（第 441 行）每次暂停观测展开 `...holds.values()` 构造临时数组，应改为零分配循环取最大值。
4. **R17-4：`storage/attachment-store.ts` 热路径重复计算数据库路径 SHA-256 命名空间**
   - 证据：[storage/attachment-store.ts](../../../packages/opencorvus/src/storage/attachment-store.ts#L106-L111)
   - 根因：`storageDir(projectDir)` 在每次附件读写/查询/删除时均重复执行 `path.resolve(Database.Path())` 与 `crypto.createHash("sha256")`，应按当前 `Database.Path()` 缓存最近一次 `(rawDbPath, namespace)` 计算结果。
5. **R17-5：`runtime/agent-loop.ts` 维护摘要错误格式化裸用 `JSON.stringify(error)`**
   - 证据：[runtime/agent-loop.ts](../../../packages/opencorvus/src/runtime/agent-loop.ts#L196-L211)
   - 根因：`maintenanceSummaryFailureMessage`（第 207 行）在错误诊断回退路径直接调用 `JSON.stringify(error)`，遇到含 `BigInt` 或循环引用的异常对象会二次抛出 `TypeError`，应统一复用 `@/util/log-safety` 的 `safeStringify(error)`。
6. **R17-6：`session/prompt/state.ts` 跨目录线性扫描会话状态及已结算取消收据泄漏**
   - 证据：[session/prompt/state.ts](../../../packages/opencorvus/src/session/prompt/state.ts#L112)、[L174-L187](../../../packages/opencorvus/src/session/prompt/state.ts#L174-L187)、[L215-L219](../../../packages/opencorvus/src/session/prompt/state.ts#L215-L219)
   - 根因：
     1. `existingStateEntryBySessionID` 与 `existingStateEntryByAbort` 每次全量线性遍历 `statesByDirectory`，维护 `sessionID -> directoryKey` 反向索引即可实现 $O(1)$ 定位；
     2. `cancellationReceipts` 仅在同 `sessionID` 再次进入 `admitStart` 时删除已结算且无需续清理的 `succeeded` 收据，导致“取消后不再重启”的会话在长跑进程中持续滞留收据对象。
7. **R17-7：`permission/authority.ts` 每次工具调用冗余查询不可变 `permission_policy` 表与非规范摘要序列化**
   - 证据：[permission/authority.ts](../../../packages/opencorvus/src/permission/authority.ts#L199-L249)、[storage/ddl.ts](../../../packages/opencorvus/src/storage/ddl.ts#L4287-L4293)
   - 根因：
     1. `permission_policy` 由 SQLite 不可变触发器（`permission_policy_no_update`/`permission_policy_no_delete`）保证单会话一次写入永不修改，但 `policyForSession` 仍在每次权限工具执行时发起 SQLite `SELECT` 并直接丢弃已存在的 `stored` 行；用按数据库路径隔离的有界 LRU `Set` 记忆已落盘 `sessionID` 可消除每工具调用的无效查表开销；
     2. `digest(value)`（第 199–201 行）使用非规范顺序的原始 `JSON.stringify(value)`，应统一收敛到共享流式 `canonicalWireSha256`。
