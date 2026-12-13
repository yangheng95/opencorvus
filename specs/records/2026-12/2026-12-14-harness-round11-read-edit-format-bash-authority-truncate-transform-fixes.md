# Harness 第十一轮根因治理（`ReadTool` 流式分页与流式 `FileTime` 修订哈希、`EditTool` 大文件有界 Diff 单遍计算、`Format` 扩展名倒排索引与单飞探测、`BashTool` 零重复预览扫描与零数组计行、`tool-output-authority` 有界读与并发 `stat` / `normalizeToolResult` 安全序列化、`Truncate` 快速零切分与异步预筛、`ProviderTransform.schema` `WeakMap` 缓存及 `system.txt`/高频工具参数瘦身）与第十二轮深度审计方案

## Recall

### 1. 用户原始要求

在第十轮 7 大支柱根因治理交付（`15fdbe62d`）并输出第十一轮 7 项深度审计结论后，用户指令立即落盘实施第十一轮治理方案、完成端到端测试，并继续排查剩余 Harness 子系统中反科学、不合逻辑与过度抽象的设计问题。

### 2. 验收指标

1. **Pillar R11-1（`ReadTool` 原生流式分页 + 流式 `FileTime` 修订哈希 + `readTextFilePageContent` 零 `split()` 扫描）**：
   - 在 [file/content-revision.ts](../../../packages/opencorvus/src/file/content-revision.ts) 中新增流式 `createContentRevisionHasher(identity)`，与 `contentRevision(identity, bytes)` 比特完全一致。
   - 在 [file/time.ts](../../../packages/opencorvus/src/file/time.ts) 中新增 `FileTime.recordRevision(sessionID, file, revision)` 与 `FileTime.revisionKey(file)`，`FileTime.read` 直接委托复用同一有界真 LRU 写入路径。
   - 在 [tool/text-file.ts](../../../packages/opencorvus/src/tool/text-file.ts) 中：
     - 为 `TextFilePageInput` 增加 `mime?: string` 与 `onBytes?: (bytes: Uint8Array) => void`，使 `readTextFilePage` 可在单遍流式读取期间同步喂入流式哈希器并保留完整编码/NUL/列/总行校验；
     - 抽取公共单遍行扫描器供 `readTextFilePage` 与 `readTextFilePageContent` 共享，消除 `readTextFilePageContent` 对整串调用 `text.split(/\r\n|[\r\n]/)` 分配百万行数组。
   - 在 [tool/read.ts](../../../packages/opencorvus/src/tool/read.ts) 中：原生宿主文件（单文件与批量读取）改用 `readTextFilePage` + 流式 `createContentRevisionHasher` + `FileTime.recordRevision`，无需将数百 MB 文本文件整体载入 `Buffer` 与行数组；任务胶囊路径保留 `files.readFile` 并通过零 `split()` 扫描器处理。
2. **Pillar R11-2（`EditTool` 大文件有界 Diff 与单遍计算）**：
   - 在 [tool/edit.ts](../../../packages/opencorvus/src/tool/edit.ts) 中导出 `MAX_EDIT_INLINE_DIFF_CHARS = 256 * 1024`（与 `WriteTool`/`ApplyPatchTool` 统一）；超过上限时跳过重型 Myers `createTwoFilesPatch` 与 `diffLines`，不将整份 `before`/`after` 持久化到 SQLite `PartTable`，输出 `[Inline diff omitted for large file (...)]`；常规文件单次构建 `diff` 与 `filediff`。
3. **Pillar R11-3（`Format` 扩展名倒排索引、安静日志与 `isEnabled` 单飞去重）**：
   - 在 [format/index.ts](../../../packages/opencorvus/src/format/index.ts) 中：
     - 初始化时构建 `byExtension: Map<string, Formatter.Info[]>`，使 `getFormatter(ext, authority)` 从 $O(N)$ 全量扫描与每次编辑刷 30+ 条无关 `checking` 日志降为 $O(1)$ 查表且仅记录命中扩展名的格式化器；
     - 为 `isEnabled` 增加按 `(formatterName, authorityKey)` 的单飞 `inFlight` 去重表，消除并发编辑冷启动时重复探测同一外部格式化器子进程；补齐状态释放器。
4. **Pillar R11-4（`BashTool` `BashLiveOutputAccumulator` 满预览短路与零数组计行）**：
   - 在 [tool/bash.ts](../../../packages/opencorvus/src/tool/bash.ts) 中：
     - `BashLiveOutputAccumulator` 维护 `previewBytes`/`previewFull`，满 `BASH_LIVE_PREVIEW_LENGTH` 后 $O(1)$ 短路跳过重复 UTF-8 字节长扫描与 `Buffer.from`；
     - `canAppendForegroundLifecycleHint` 改用早停 `\n` 循环计数替代 `output.split(/\r?\n/)`。
5. **Pillar R11-5（`tool-output-authority` 有界读/并发去重 `stat` 与 `normalizeToolResult` 循环/`BigInt` 安全序列化）**：
   - 在 [session/tool-output-authority.ts](../../../packages/opencorvus/src/session/tool-output-authority.ts) 中导出 `MAX_AUTHORITATIVE_TOOL_OUTPUT_BYTES = 16 * 1024 * 1024`，`authoritativeToolOutput` 读盘前检查文件大小护栏；`assertToolOutputFiles` 对重复 `outputPath` 去重并以有界并发（`16`）批量 `stat`。
   - 在 [session/tool-result-normalization.ts](../../../packages/opencorvus/src/session/tool-result-normalization.ts) 中实现循环引用与 `BigInt` 安全的 `safeJsonStringify`，避免第三方 MCP/插件非标准对象击穿持久层。
6. **Pillar R11-6（`Truncate.output` 未超限零 `split("\n")` 与 `Truncate.cleanup` 异步预筛）**：
   - 在 [tool/truncation.ts](../../../packages/opencorvus/src/tool/truncation.ts) 中：
     - `Truncate.output` 先计算 `totalBytes` 与早停 `\n` 计数，在常规未超限分支直接返回 `{ content: text, truncated: false }`，完全跳过 `text.split("\n")` 分配；
     - `cleanupRoot` 在 `Database.immediateTransaction` 外的预筛阶段改用异步 `fs.stat` 批量执行，避免阻塞事件循环，同时保留写事务内的原子引用核对与删除契约。
7. **Pillar R11-7（`ProviderTransform.schema` `WeakMap` 缓存与 `system.txt` / 高频工具参数瘦身）**：
   - 在 [provider/transform.ts](../../../packages/opencorvus/src/provider/transform.ts) 中为 `ProviderTransform.schema` 引入按 `(schemaObj, modeKey)` 的 `WeakMap` 缓存，将每轮重复深克隆与严格化遍历降为 $O(1)$ 查找。
   - 精简 [session/prompt/system.txt](../../../packages/opencorvus/src/session/prompt/system.txt)（严格保留 5 个 `# ` 一级标题顺序与 `"desktop UI, web UI, or CLI"` 契约）、[tool/memory.ts](../../../packages/opencorvus/src/tool/memory.ts) 与 [tool/bash.ts](../../../packages/opencorvus/src/tool/bash.ts) 参数描述，目标将真实 HTTP E2E 首轮 `firstTurnTotalTokensEst` 从 `12,487` 压破 `12,000` 大关。
8. **验证门槛**：
   - 新增聚焦正向行为测试 `packages/opencorvus/test/harness-round11-read-edit-format-bash-authority-truncate-transform.test.ts`；
   - 受影响既有回归套件全部通过（`text-file-page.test.ts`、`tool/observed-file-revision.test.ts`、`read-attachment-source.test.ts`、`file-formatting.test.ts`、`tool-output-retention.test.ts`、`compaction-fork-lifecycle.test.ts`、`prompt/system-and-routine-prompt-contract.test.ts`、`harness-deep-hardening.test.ts`）；
   - 真实 HTTP 服务器端到端验证（覆盖 `firstTurnTotalTokensEst < 12,000`、流式 `read` -> `edit` -> `FileTime` 一致性与干净停机）；
   - 全仓检查器通过：`typecheck`、`check:architecture-index`、`check:package-topology`、`api:routes-check`、`docs:check`、`check:module-topology -- --index`。
9. **第十二轮深度审计**：继续排查剩余 Harness 关键路径（`session/compaction.ts`、`session/context-budget.ts`、`session/observation-micro-compaction.ts`、`session/prompt/parts.ts`、`session/message-store.ts`、`tool/search-code.ts`、`tool/glob.ts`、`tool/code-intel.ts`、`file/index.ts` 等），输出带精确文件与行号证据的问题清单。

### 3. 硬约束

- 遵循根目录 [AGENTS.md](../../../AGENTS.md)：单一事实源、无 fallback/兼容层/影子状态、宿主中立、非 UI 仅写正向行为测试、不触碰工作区既有无关改动、完成后独立提交并拉取合并远端自动推送。
- 实证约束核对：
  - `system-and-routine-prompt-contract.test.ts:22-29` 强校验 `system.txt` 的 5 个 `# ` 标题完全等于 `["# Evidence and honesty", "# Autonomy and scope", "# Tone and style", "# Professional objectivity", "# Doing tasks"]`；`harness-deep-hardening.test.ts:998` 校验包含 `"desktop UI, web UI, or CLI"`。
  - `tool-output-retention.test.ts` 要求 `Truncate.cleanup` 在 `Database.immediateTransaction` 内保持引用核对与物理删除的原子性，因此仅将事务外预筛改为异步 `fs.stat`。
  - `normalizeToolResult` 仍需保留规范字段结构与既有调用方扩展字段兼容，重点消除裸 `JSON.stringify` 循环/`BigInt` 崩溃。

### 4. 已读资料与全仓搜索结果

- 已完整阅读 `file/content-revision.ts`、`file/time.ts`、`tool/execution-files.ts`、`tool/read.ts`、`tool/text-file.ts`、`tool/edit.ts`、`format/index.ts`、`tool/bash.ts`、`session/tool-output-authority.ts`、`session/tool-result-normalization.ts`、`tool/truncation.ts`、`provider/transform.ts`、`provider/schema.ts`、`session/prompt/system.txt`、`tool/memory.ts` 及全部受影响测试契约。

---

## 问题深度与影响面分析

- **R11-1 (`file/content-revision.ts`, `file/time.ts`, `tool/text-file.ts`, `tool/read.ts`)**：流式分页 + 流式 SHA-256 修订计算彻底消除原生文件 `read` 的整文件 `Buffer` 与全量 `split()` 行数组峰值，并复用单一修订算法。
- **R11-2 (`tool/edit.ts`)**：`256 KiB` 大文件 Diff 护栏与 `WriteTool`/`ApplyPatchTool` 保持三工具一致，消除大文件编辑的数据库元数据膨胀与双重 Myers diff。
- **R11-3 (`format/index.ts`)**：按扩展名倒排索引 + 单飞探测去重消除每次文件编辑 30+ 次全表扫描/日志噪音与并发冷启动竞争。
- **R11-4 (`tool/bash.ts`)**：满预览 $O(1)$ 短路与零数组换行计数消除高频输出热路径重复扫描与垃圾回收压力。
- **R11-5 (`session/tool-output-authority.ts`, `session/tool-result-normalization.ts`)**：补齐权威截断文件读盘上限、并发去重 `stat` 与非标准工具结果的循环/`BigInt` 防护。
- **R11-6 (`tool/truncation.ts`)**：常规未超限路径零 `split("\n")` 分配，清理预筛异步化不阻塞主事件循环。
- **R11-7 (`provider/transform.ts`, `session/prompt/system.txt`, `tool/memory.ts`, `tool/bash.ts`)**：静态 Schema 转换 `WeakMap` 缓存降低每轮 CPU 开销，同时压降常驻提示与参数描述将首轮 Token 推至 `12,000` 以下。

---

## 实施步骤

1. 实施 R11-1：[file/content-revision.ts](../../../packages/opencorvus/src/file/content-revision.ts)、[file/time.ts](../../../packages/opencorvus/src/file/time.ts)、[tool/text-file.ts](../../../packages/opencorvus/src/tool/text-file.ts)、[tool/read.ts](../../../packages/opencorvus/src/tool/read.ts)。
2. 实施 R11-2、R11-3 与 R11-4：[tool/edit.ts](../../../packages/opencorvus/src/tool/edit.ts)、[format/index.ts](../../../packages/opencorvus/src/format/index.ts)、[tool/bash.ts](../../../packages/opencorvus/src/tool/bash.ts)。
   - 回归核对补充：[tool/edit.ts](../../../packages/opencorvus/src/tool/edit.ts) 第 260 行同步去重格式化器回写时的双 unified diff 拼接（`formatting || diffSnippet`），确保配置格式化器改写文件后仅输出权威的 `submitted -> committed` 单一补丁，未触发格式化器改写时保持原有 `diffSnippet` 内联上下文。
3. 实施 R11-5 与 R11-6：[session/tool-output-authority.ts](../../../packages/opencorvus/src/session/tool-output-authority.ts)、[session/tool-result-normalization.ts](../../../packages/opencorvus/src/session/tool-result-normalization.ts)、[tool/truncation.ts](../../../packages/opencorvus/src/tool/truncation.ts)。
4. 实施 R11-7：[provider/transform.ts](../../../packages/opencorvus/src/provider/transform.ts)、[session/prompt/system.txt](../../../packages/opencorvus/src/session/prompt/system.txt)、[tool/memory.ts](../../../packages/opencorvus/src/tool/memory.ts)、[tool/bash.ts](../../../packages/opencorvus/src/tool/bash.ts)。
5. 编写聚焦正向测试 [harness-round11-read-edit-format-bash-authority-truncate-transform.test.ts](../../../packages/opencorvus/test/harness-round11-read-edit-format-bash-authority-truncate-transform.test.ts)，运行回归套件、真实 HTTP 端到端验证及全仓门禁。
6. 执行第十二轮深度审计并将实测证据与审计发现回写本文。

---

## 第十一轮验证结果

1. **新增聚焦正向测试**：
   - `packages/opencorvus/test/harness-round11-read-edit-format-bash-authority-truncate-transform.test.ts`：**6/6 通过**（覆盖流式 `createContentRevisionHasher` 比特一致性与原生流式 `ReadTool`+`FileTime`、`EditTool` 超 `256 KiB` 省略重型 diff 并置空持久 `before`/`after`、`Format.file` 扩展名索引与冷启动并发单飞去重、`BashLiveOutputAccumulator` 4 KiB 预览短路与单调字节计数、`tool-output-authority` 16 MiB 读盘护栏与去重并发 `stat`、`normalizeToolResult` 循环引用/`BigInt` 安全序列化、`Truncate.output` 零切分快路径与截断契约、`ProviderTransform.schema` 按模式 `WeakMap` 缓存及 `system.txt` 标题与客户端中立契约）。
2. **既有受影响回归测试**：
   - `file-formatting.test.ts`（11/11）、`harness-p0-p1-modernization.test.ts`（6/6）、`harness-round11-read-edit-format-bash-authority-truncate-transform.test.ts`（6/6）：合计 **23/23 通过（129 expect() calls，0 失败）**；
   - `compaction-fork-lifecycle.test.ts`（11/11）、`harness-deep-hardening.test.ts`（6/6）、`read-attachment-source.test.ts`（25/25）、`text-file-page.test.ts`（50/50）、`tool-output-retention.test.ts`（5/5，`193` 个孤儿文件扫描仅 `145ms`）、`prompt/system-and-routine-prompt-contract.test.ts`（6/6）、`tool/observed-file-revision.test.ts`（15/15）：合计 **118/118 全部通过**。
3. **真实 HTTP 服务器端到端验证（Live HTTP E2E）**：
   - 结果：`R11_E2E_OK`
   - 关键指标：`llmTurn = 3`，`firstTurnSystemChars = 18,203`，`firstTurnToolChars = 28,449`，**`firstTurnTotalTokensEst = 11,668`**（首次突破 `< 12,000` 门槛；较第十轮 `12,487` 再降 **-819 tokens**，较第二轮基线 `18,166` 累计压降 **-6,498 tokens / -35.8%**），`observedStreamingReadAndEdit = true`，`finalFileMatches = true`，`stopElapsedMs = 36`；且编辑 `.ts` 文件期间 `Format` 日志不再刷出 30+ 条无关扩展名探测。
4. **全仓门禁**：
   - `bun run typecheck`：**8/8 packages 全部通过**（含 `check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:expert-squad-types`）；
   - `check:architecture-index`（20 docs）、`check:package-topology`（10 packages）、`api:routes-check`（37 files）、`docs:check`（368 ops, 27 groups）、`check:module-topology -- --index` 全部通过。

---

## 第十二轮深度审计（已定位 7 项根因缺陷）

1. **R12-1（P0，`MessageStore.partsByMessageIDs` + `projectToolPartInTransaction` 三重 SQLite N+1 查询风暴与未分块 `inArray`）**
   - 位置：[session/message-store.ts](../../../packages/opencorvus/src/session/message-store.ts) 第 43–50、106–141、344、376、410、446 行；[session/tool-part-facts.ts](../../../packages/opencorvus/src/session/tool-part-facts.ts) 第 25–46 行。
   - 现象与根因：`byIDs` / `stream` / `latestAcrossSessions` / `latestAcrossSessionsBefore` 均已查询出包含 `row.session_id` 的消息行，但在调用 `partsByMessageIDs(ids)` 时丢弃了 `session_id`；结果每个 `PartTable` 行都会再次执行 `SELECT session_id FROM MessageTable`，且每个 `ToolPartRequestTable` 行在 `projectToolPartInTransaction` 中逐条执行 3 次查询（`MessageTable` + `ToolPartOutcomeTable` + `ToolPartProgressTable`）。长会话单次读取即可触发 800–1,000 次 SQLite 查询，且 `inArray(messageIDs)` 未按 SQLite 参数上限分块。
   - 治理方向：向 `partsByMessageIDs` 透传 `sessionIDByMessageID` 映射，按固定分块大小批量查询 `PartTable`、`ToolPartRequestTable`、`ToolPartOutcomeTable` 及窗口函数取最新一条的 `ToolPartProgressTable`，将长会话整批加载收敛为常数级（4 次）SQL 查询。

2. **R12-2（P0，`File` 项目文件索引 `cache` 只写不读导致每次调用全仓重扫 + `readResolvedContent` 无文件大小护栏）**
   - 位置：[file/index.ts](../../../packages/opencorvus/src/file/index.ts) 第 754–834、866–891 行。
   - 现象与根因：
     - `File` 实例状态中 `cache` 在第 800/808 行赋值后从未被读取；`fetching` 在 `request.finally()` 中立即重置为 `undefined`，导致 `state().files()` 每次执行 `fetching ?? refresh()` 都会触发全仓 `readProjectIndex` 与排序，且缺少文件变更失效订阅与实例释放器；
     - `readResolvedContent`（第 866–891 行）对 PDF、图片与文本直接调用整文件 `readFileBytes` + `.toString("base64")`，缺少读盘体积护栏，易被超大文件拖垮内存。
   - 治理方向：真正复用已就绪的 `cache` 并通过 `FileWatcher` 事件标记脏位按需增量/单飞刷新、补齐实例状态 disposer；为 `readResolvedContent` 增加与权威上限一致的预览/文本体积护栏。

3. **R12-3（P1，`ObservationMicroCompaction` 全量回放历史事件与每步裸 `JSON.stringify` 估算）**
   - 位置：[session/observation-micro-compaction.ts](../../../packages/opencorvus/src/session/observation-micro-compaction.ts) 第 100–105、144–166 行。
   - 现象与根因：
     - `loadLatchedReceipts(sessionID)` 每步拉取该会话历史全部 `compaction_checkpoint` 与 `session_control` 事件并在 JavaScript 中丢弃检查点之前的旧事件，未把最新检查点 `seq` 下推到 SQL；
     - `estimatePartTokens`（第 152、161 行）每步对每个工具调用的 `input` / `failure` 执行裸 `JSON.stringify`，大文件写入或补丁工具调用会反复分配数百 KiB 临时字符串，遇到循环引用或 `BigInt` 还会抛错，且对 `file` 媒体分片直接返回 `0`。
   - 治理方向：在 `SessionEventLog` 增加单 SQL 定位最新 `compaction_checkpoint` 之后事件的查询接口；`estimatePartTokens` 改用无整串分配的递归估算（或安全截断序列化）并计入媒体分片基础估算。

4. **R12-4（P1，`SessionEventLog.importJsonl` 每行重复查最大 `seq` 的 $O(N)$ 写入瓶颈）**
   - 位置：[session/event-log.ts](../../../packages/opencorvus/src/session/event-log.ts) 第 212–236、326–344 行。
   - 现象与根因：`importJsonl` 在同一写事务循环内逐行调用 `appendInTransaction`，每一行都重新执行 `SELECT seq FROM SessionEventTable WHERE session_id = ? ORDER BY seq DESC LIMIT 1` 并重复注册 `Database.effect(() => notifyWake(...))`。
   - 治理方向：在事务开头读取一次基准 `seq` 后内存递增，批量插入行并仅在事务结束时注册单次唤醒副作用；同时提供 R12-3 所需的按最新检查点过滤查询原语。

5. **R12-5（P1，`CodeIntelTool` 缺少数字参数兼容、重复实现 UTF-8 截断、未脱敏且未透传 `ctx.abort`）**
   - 位置：[tool/code-intel.ts](../../../packages/opencorvus/src/tool/code-intel.ts) 第 21–32、52–65 行。
   - 现象与根因：`line`/`character` 仍用严格 `z.number()`；局部 `truncateUtf8ByBytes` 重复实现了 `@/util/utf8` 的 `decodeUtf8Prefix` 且先跑 `Buffer.byteLength` 再 `Buffer.from` 双重扫描；序列化后的 LSP 返回未经过 `redactInlinePayloads` 脱敏，也未把 `ctx.abort` 透传给 `LspManager.queryCodeIntelligence`。
   - 治理方向：改用 `z.coerce.number()`、复用共享 UTF-8 截断原语、接入 `redactInlinePayloads` 并透传取消信号。

6. **R12-6（P1，高频核心工具数字参数仍未统一 `z.coerce.number()`）**
   - 位置：[tool/delegate-agent.ts](../../../packages/opencorvus/src/tool/delegate-agent.ts) 第 72–78 行、[tool/process.ts](../../../packages/opencorvus/src/tool/process.ts) 第 57–65、74–75 行、[tool/bash.ts](../../../packages/opencorvus/src/tool/bash.ts) 第 313、317–324、346–347 行、[capability/descriptor.ts](../../../packages/opencorvus/src/capability/descriptor.ts) 第 282 行。
   - 现象与根因：部分大模型仍会将 `wait_ms`、`cursor`、`max_chars`、`timeout`、`leaseTimeout`、`yield_time_ms`、`cols`、`rows`、`limit` 以数字字符串传入，严格 `z.number()` 会触发无谓参数校验重试，与已统一的 `read`/`skill`/`memory`/`search_code`/`glob` 不一致。
   - 治理方向：统一切换为 `z.coerce.number()` 并在 JSON Schema 投影中保持数值类型声明不变。

7. **R12-7（P2，剩余高权重内置工具 Schema 描述精简）**
   - 位置：[tool/delegate-agent.ts](../../../packages/opencorvus/src/tool/delegate-agent.ts)、[tool/read.ts](../../../packages/opencorvus/src/tool/read.ts) 第 118–167 行、[question/types.ts](../../../packages/opencorvus/src/question/types.ts) 第 20–43 行、[capability/descriptor.ts](../../../packages/opencorvus/src/capability/descriptor.ts) 第 266–290 行。
   - 现象与根因：第十一轮已将首轮 Token 压至 `11,668`，当前剩余最大常驻 Schema 权重集中在 `read` 参数（约 2,714 chars）、`delegate_agent`（约 2,272 chars）、`capability_search`（约 1,969 chars）与 `question`（约 1,717 chars），存在重复字段解释与冗余约束提示。
   - 治理方向：保持所有字段契约与运行时校验不变，精简冗余描述，目标将真实首轮 Token 进一步压至 `~11,200` 区间。
