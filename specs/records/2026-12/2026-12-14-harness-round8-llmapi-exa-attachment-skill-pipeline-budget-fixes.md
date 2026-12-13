# Harness 第八轮根因治理（`llm/api` Proxy 转发与 `fullStream` 中止、`exa-mcp` 沙箱重定向/DNS 守卫与中止区分、本地二进制附件有界读入与 `PromptInput` 去重序列化、`SkillTool` XML 转义/脱敏/有界与瘦身、`ToolPipeline` 未挂载工具错误配对与投机清理等待、`RequestBudget` 单源系统估算及搜索工具静态化瘦身）与第九轮深度审计方案

## Recall

### 1. 用户原始要求

在第七轮 5 大支柱根因治理交付（`d55ef79ca`）并输出第八轮 7 项深度审计结论后，用户指令立即落盘实施第八轮治理方案、完成端到端测试，并继续深入排查剩余 Harness 子系统中反科学、不合逻辑与过度抽象的设计问题。

### 2. 验收指标

1. **Pillar R8-1（`llm/api.ts` `streamText` Proxy 接收者修复与 `fullStream` 可中止包装）**：
   - 在 [llm/api.ts](../../../packages/opencorvus/src/llm/api.ts) 中：
     - 将 `Proxy` `get` 陷阱中的 `Reflect.get(target, prop, receiver)` 修正为 `Reflect.get(target, prop, target)` 并对函数值执行 `.bind(target)`，彻底消除访问 `result.text` / `result.steps` / `result.usage` / `result.finishReason` / `result.output` / `result.consumeStream()` 时 AI SDK 内部访问 `this.stream.getReader()` 触发的 `TypeError: stream.getReader is not a function` 崩溃；
     - 同步为 `prop === "fullStream"` 包装 `abortableIterable(target.fullStream, composed)`，与 `stream` / `textStream` 保持一致的实时中止语义。
2. **Pillar R8-2（`exaMcpCall` 接入单一 `Sandbox.fetchWithRedirectGuard` 并区分调用方中止与内部超时）**：
   - 在 [tool/exa-mcp.ts](../../../packages/opencorvus/src/tool/exa-mcp.ts) 中：
     - 用 `Sandbox.fetchWithRedirectGuard` 替换裸 `Sandbox.assertNetworkUrlAllowed` + 裸 `fetch`，自动补齐域名系统（Domain Name System，DNS）重绑定校验与 `redirect: "manual"` 逐跳服务端请求伪造（Server-Side Request Forgery，SSRF）防护；
     - 在 `catch` 中优先检查 `opts.signal?.aborted`：当调用方（`ctx.abort` / 任务取消）主动中止时原样抛出原始取消错误，不再误报为 `"<label> request timed out"`。
3. **Pillar R8-3（`AttachmentStore` 单源有界本地文件读取、`materializeUserMessage` 去重序列化与中止信号）**：
   - 在 [storage/attachment-store.ts](../../../packages/opencorvus/src/storage/attachment-store.ts) 中导出 `MAX_LOCAL_FILE_ATTACHMENT_BYTES = 50 * 1024 * 1024` 与 `readBoundedLocalFile(absPath, maxBytes)`（先 `fs.stat` 门禁校验再读入内存并复核字节数），并在 `AttachmentStore.writeFromPath` 中复用。
   - 在 [session/prompt/parts.ts](../../../packages/opencorvus/src/session/prompt/parts.ts) 中：
     - `file:` 二进制分支使用 `AttachmentStore.readBoundedLocalFile(filepath)` 替换无上限 `fs.readFile`（杜绝宿主机内存溢出 [Out of Memory，OOM]）；
     - 消除 `materializeUserMessage` 在自准备路径与回写 `materialized.inputFingerprint` 时的重复整包 `JSON.stringify(input)`（保持外部篡改检测 100% 不弱化）。
4. **Pillar R8-4（`SkillTool` / `MissionSkillTool` 有界二进制读入、XML 完整转义、`skill.content` 脱敏与 Schema 瘦身）**：
   - 在 [tool/skill.ts](../../../packages/opencorvus/src/tool/skill.ts) 中：
     - 支持图片/PDF 读取改用 `AttachmentStore.readBoundedLocalFile(supporting.candidate)`；
     - 在 `renderSkillSearch` 的 `<query>`/`<name>`/`<title>`/`<description>`/`<aliases>`/`<required_tools>`/`<platforms>`/`<location>` 及 `<skill_content name="...">` 上完整接入 `escapeXml`；
     - 对 `skill.content.trim()` 执行 `redactInlinePayloads`，与支持文本文件的脱敏边界对齐；
     - 精简 `SkillTool` 描述与参数 `.describe(...)` 冗余文案（保持字段、校验逻辑与 `Current agent:` 语义 100% 不变）。
5. **Pillar R8-5（`ToolPipeline` 未挂载工具显式错误配对与投机只读取消有界等待）**：
   - 在 [runtime/tool-pipeline.ts](../../../packages/opencorvus/src/runtime/tool-pipeline.ts) 中：
     - 将 `if (!definition || !execute) continue` 改为 `discardSpeculative(call.toolCallId)` + `await recordFailure(...)`，确保每个已发出的 `toolCallId` 均产生配对的 `tool-result` 错误回执（防止严格供应商 400 协议错误）；
     - 在 `finally` 取消残留 `speculativeExecutions` 后以 `250 ms` 有界窗口等待 `Promise.allSettled`，防止已取消的投机只读操作与后续写步骤或实例释放竞态。
6. **Pillar R8-6（`RequestBudget.estimateSystemPayload` 单源系统估算）**：
   - 在 [session/request-budget.ts](../../../packages/opencorvus/src/session/request-budget.ts) 中导出 `estimateSystemPayload(system)`，并在 `RequestBudget.estimate` 与 [session/loop.ts](../../../packages/opencorvus/src/session/loop.ts)（line 1248）共用，消除每步 `cachedAssembledSystem.join("\n")` 整串分配。
7. **Pillar R8-7（`WebSearchTool` 静态化消除跨年 KV 漂移及搜索工具 Schema 瘦身）**：
   - 在 [tool/websearch.ts](../../../packages/opencorvus/src/tool/websearch.ts) 与 [tool/websearch.txt](../../../packages/opencorvus/src/tool/websearch.txt) 中移除实时 `new Date().getFullYear()` getter，改为引用会话冻结日历上下文的静态说明以保护键值（Key-Value，KV）缓存前缀；
   - 精简 [tool/codesearch.txt](../../../packages/opencorvus/src/tool/codesearch.txt)、[tool/codesearch.ts](../../../packages/opencorvus/src/tool/codesearch.ts) 与 [tool/capability-search.ts](../../../packages/opencorvus/src/tool/capability-search.ts) 冗长描述。
8. **验证门槛**：
   - 新增聚焦正向行为测试 `packages/opencorvus/test/harness-round8-llmapi-exa-attachment-skill-pipeline-budget.test.ts`（仅正向契约断言）；
   - 受影响既有回归套件全部通过（`runtime/tool-pipeline.test.ts`、`tool/websearch-service.test.ts`、`text-file-page.test.ts`、`work-artifact/review-skill-access.test.ts`、`capability/tool-definition-budget.test.ts`、`harness-logic-coherence-and-subtraction.test.ts`、`round11-stream-activity-abort-socket.test.ts`、`stream-activity-abort.test.ts`、`session-deletion-cleanup.test.ts`、`harness-round7-instruction-worktree-memory-llm.test.ts`）；
   - 真实超文本传输协议（Hypertext Transfer Protocol，HTTP）服务器端到端验证（覆盖首轮 `toolSchemaChars` 与 `totalTokensEst` 再创新低、`SkillTool` 搜索 XML 转义与加载脱敏、`WebSearchTool` 静态描述稳定及 `httpServer.stop(true)` 干净停机）；
   - 全仓检查器通过：`typecheck`、`check:architecture-index`、`check:package-topology`、`api:routes-check`、`check:module-topology -- --index`。
9. **第九轮深度审计**：排查剩余未深查的 Harness 子系统（`session/compaction.ts`、`session/processor.ts`、`session/todo-store.ts`、`question/index.ts`、`snapshot/index.ts`、`file/time.ts`、`runtime/subagent-runtime.ts`、`agent/context-tools.ts`），输出带精确文件与行号证据的问题清单。

### 3. 硬约束

- 遵循根目录 [AGENTS.md](../../../AGENTS.md)：单一事实源、无 fallback/兼容层/影子状态、非 UI 仅写正向行为测试、不触碰工作区既有无关改动、完成后独立提交并拉取合并远端自动推送。

### 4. 已读资料与全仓搜索结果

- 已完整阅读 `src/llm/api.ts`、`src/util/stream-activity.ts`、`src/tool/exa-mcp.ts`、`src/storage/attachment-store.ts`、`src/session/prompt/parts.ts`、`src/tool/skill.ts`、`src/runtime/tool-pipeline.ts`、`src/session/request-budget.ts`、`src/session/loop.ts`、`src/tool/websearch.ts`、`src/tool/websearch.txt`、`src/tool/codesearch.ts`、`src/tool/codesearch.txt`、`src/tool/capability-search.ts` 及对应回归测试。

---

## 问题深度与影响面分析

- **R8-1 (`llm/api.ts`)**：`Proxy` 转发 `target` 接收者修复所有 AI SDK 聚合 getter，同时为 `fullStream` 补齐 `abortableIterable` 实时中止保障。
- **R8-2 (`tool/exa-mcp.ts`)**：接入第七轮抽离的单一 `Sandbox.fetchWithRedirectGuard` 补齐 Exa MCP 搜索的 DNS 重绑定与重定向防护，并准确区分调用方取消与超时。
- **R8-3 (`storage/attachment-store.ts`, `session/prompt/parts.ts`)**：统一 50 MiB 有界本地文件读取护栏并减少用户消息入库路径的重复 `JSON.stringify` 开销。
- **R8-4 (`tool/skill.ts`)**：补齐二进制大小上限、XML 转义、正文脱敏一致性，同时大幅削减常驻工具表字符开销。
- **R8-5 (`runtime/tool-pipeline.ts`)**：消除未挂载工具被静默吞掉导致的协议配对破坏与投机取消清理竞态。
- **R8-6 & R8-7 (`session/request-budget.ts`, `session/loop.ts`, `tool/websearch*`, `tool/codesearch*`, `tool/capability-search.ts`)**：消除每步多余大字符串拼接与工具描述时钟漂移，继续压缩首轮 Token 成本。

---

## 实施步骤

1. 实施 R8-1 与 R8-2：[llm/api.ts](../../../packages/opencorvus/src/llm/api.ts)、[tool/exa-mcp.ts](../../../packages/opencorvus/src/tool/exa-mcp.ts)。
2. 实施 R8-3 与 R8-4：[storage/attachment-store.ts](../../../packages/opencorvus/src/storage/attachment-store.ts)、[session/prompt/parts.ts](../../../packages/opencorvus/src/session/prompt/parts.ts)、[tool/skill.ts](../../../packages/opencorvus/src/tool/skill.ts)。
3. 实施 R8-5、R8-6 与 R8-7：[runtime/tool-pipeline.ts](../../../packages/opencorvus/src/runtime/tool-pipeline.ts)、[session/request-budget.ts](../../../packages/opencorvus/src/session/request-budget.ts)、[session/loop.ts](../../../packages/opencorvus/src/session/loop.ts)、[tool/websearch.ts](../../../packages/opencorvus/src/tool/websearch.ts)、[tool/websearch.txt](../../../packages/opencorvus/src/tool/websearch.txt)、[tool/codesearch.ts](../../../packages/opencorvus/src/tool/codesearch.ts)、[tool/codesearch.txt](../../../packages/opencorvus/src/tool/codesearch.txt)、[tool/capability-search.ts](../../../packages/opencorvus/src/tool/capability-search.ts)。
4. 编写聚焦正向测试 `packages/opencorvus/test/harness-round8-llmapi-exa-attachment-skill-pipeline-budget.test.ts`，运行回归套件、真实 HTTP 端到端验证及全仓门禁检查。
5. 执行第九轮深度审计并将实测证据与审计发现回写本文。

---

## 验证结果与第九轮深度审计记录

### 第八轮实测验证结果

1. **新增聚焦正向行为测试**（[harness-round8-llmapi-exa-attachment-skill-pipeline-budget.test.ts](../../../packages/opencorvus/test/harness-round8-llmapi-exa-attachment-skill-pipeline-budget.test.ts)）：
   - `R8-1` 至 `R8-7` 共 **6/6 通过**（33 项正向断言，0 失败）：
     - `LLM.stream` 返回的 Proxy 正常解析 `stream.text`、`stream.finishReason` 与 `stream.usage`（修复 `TypeError: stream.getReader is not a function`），并在上游 socket 静默卡死时通过 `abortableIterable` 立即中止 `stream.fullStream`；
     - `exaMcpCall` 接入 `Sandbox.fetchWithRedirectGuard` 拦截 `allow_network: false` 外发请求，并在调用方信号取消时保留原始 `AbortError` 而不再误报超时；
     - `AttachmentStore.readBoundedLocalFile` 在超限前基于 `stat.size` 拦截超大本地二进制文件，`prepareUserMessage` -> `materializeUserMessage` -> `persistMaterializedUserMessage` -> `consumePersistedUserMessageReceipt` 保持篡改检测完整；
     - `SkillTool` 在搜索 XML 输出中转义 `<query>`/`<name>`/`<description>`/`<aliases>` 等全部字段，在加载 `SKILL.md` 时脱敏内联 base64 data URL 且保持 Schema `< 1,150` 字符；
     - `executeCollectedToolCalls` 对未挂载工具记录配对的 `status: "error"` 结果（`buildFollowUpToolStepMessages` 保持 1:1 `tool_call`/`tool_result` 配对），并在 `finally` 中以有界窗口等待被取消的投机只读执行释放资源；
     - `RequestBudget.estimateSystemPayload` 与 `RequestBudget.estimate` 精确一致，`WebSearchTool` 为静态字符串描述无 `{{year}}` 时钟 getter 漂移。
2. **受影响既有回归套件**：
   - `harness-logic-coherence-and-subtraction.test.ts`（7/7）、`harness-round7-instruction-worktree-memory-llm.test.ts`（7/7）、`round11-stream-activity-abort-socket.test.ts`（6/6）、`stream-activity-abort.test.ts`、`session-deletion-cleanup.test.ts`、`text-file-page.test.ts`（含 `SkillTool` 与 `MissionSkillTool`）、`runtime/tool-pipeline.test.ts`（7/7）、`tool/websearch-service.test.ts`（5/5）全部通过，合计 **108/108 通过（0 失败）**；连同本轮新增套件共 **114/114 通过**。
   - 注：`work-artifact/review-skill-access.test.ts` 中涉及 `SkillTool` 的 2 项测试全部通过，其第 3 项（line 134）因既有提交 `ecd007b2c` 调整 `ConversationCapability.resolveSkillSurface` 过滤 `missing_required_tool` 技能而存在先验陈旧断言，与本轮改动无关且未越权修改。
3. **真实 HTTP 服务器端到端验证（`R8_E2E_OK`）**：
   - `llmTurn=2`、`firstTurnSystemChars=20807`、`firstTurnToolChars=37485`（较第七轮 `39,508` 单轮骤降 `-2,023` 字符）、`firstTurnTotalTokensEst=14578`（较第七轮 `15,084` 单轮再降 `-506` tokens，较第二轮 `18,166` 累计压降 `-3,588` tokens）；
   - 实测线上传输的 `websearch` 工具描述为静态文本（`observedStaticWebsearchWire=true`）、`skill` 搜索完整转义 XML 特殊字符（`observedSkillXmlEscaped=true`）、`httpServer.stop(true)` 耗时 `85 ms` 干净停机。
4. **全仓门禁检查**：
   - `check:architecture-index`（20 篇）、`check:package-topology`（10 包）、`api:routes-check`（37 文件）、`typecheck`（8/8 包全绿）、`check:module-topology -- --index` 全部通过。

### 第九轮深度审计发现（7 项具体问题与代码证据）

1. **[P0] `FileTime.state.read` 存在无上限会话内存泄漏且缺少会话删除清理与状态释放器**：
   - 证据：[file/time.ts:16-39, 78-81](../../../packages/opencorvus/src/file/time.ts)。
   - `state().read`（`Map<sessionID, Map<fileKey, revision>>`）未监听 `Session.Event.Deleted`、未设置会话/文件容量上限且 `createInstanceState` 释放器为 `undefined`，长驻服务持续运行会单调增长；`assert` 重复计算 `fileKey`。
2. **[P0] `Snapshot` 存在 `catFileBatch` 无上限缓冲与二进制盲解码、`syncExclude` 每次重复且非原子写入并耦合 Bun 宿主 API**：
   - 证据：[snapshot/index.ts:626-688, 761-775](../../../packages/opencorvus/src/snapshot/index.ts)。
   - line 677 对二进制 blob（`isText === false`）依然执行 `decoder.decode(body)` 分配大字符串，且 `Process.readBytes(proc.stdout)` 无总字节护栏；`syncExclude` 在每次 `track()`/`patch()` 重复跑 `git rev-parse` + 非原子 `Bun.write`（存在并发截断竞争且绑定 Bun-only API，违背宿主中立约束）。
3. **[P1] `SubagentRuntime` 托管运行表存在父会话泄漏，且 `readPersistedManagedRuns` 全量拉取子会话全部历史消息仅取最新 2 条**：
   - 证据：[runtime/subagent-runtime.ts:694-748, 815-837](../../../packages/opencorvus/src/runtime/subagent-runtime.ts)。
   - `byParentID` 仅按单个父会话裁剪 32 条，缺少 `Session.Event.Deleted` 清理与父会话上界；`readPersistedManagedRuns` 通过 `inArray(MessageTable.session_id, sessionIDs)` 拉回匹配子会话的所有历史消息行（长子会话可达数百行 MB 级 JSON），仅为了取最新 1 条 user 与 1 条 assistant。
4. **[P1] `agent/context-tools.ts` 存在平行 `memory` 工具 Schema 缺数值强转，且 `extractKeywords` 每次调用重建 85 词停用词 `Set`**：
   - 证据：[agent/context-tools.ts:37-53, 119-209](../../../packages/opencorvus/src/agent/context-tools.ts)。
   - `materializeMemory` 的 `maxResults`/`minScore` 未与主 `MemoryTool` 对齐使用 `z.coerce.number()`；`extractKeywords` 将固定停用词集合写在函数体内导致每次触发重新构造。
5. **[P1] `TodoTool` 写入后冗余二次查库并重复 Zod 解析，且 `TodoStore.update` 未脱敏内联 base64**：
   - 证据：[tool/todo.ts:18-29](../../../packages/opencorvus/src/tool/todo.ts)、[session/todo-store.ts:12-44](../../../packages/opencorvus/src/session/todo-store.ts)。
   - `TodoTool` 调用 `TodoStore.update` 落库后紧接 `TodoStore.get` 重新查询并逐行 `Todo.Info.parse`；`todo.content` 未经 `redactInlinePayloads` 脱敏。
6. **[P1] `Question.publishedQuestions` 在循环内用 `JSON.stringify([sessionID, requestID])` 构造映射键且 `question.txt` 描述冗余**：
   - 证据：[question/index.ts:156, 170](../../../packages/opencorvus/src/question/index.ts)、[tool/question.txt:1-11](../../../packages/opencorvus/src/tool/question.txt)。
   - 简单拼接键 `${sessionID}\0${requestID}` 可避免高频小数组与 JSON 分配；`question` 工具 Schema 合计 `2,122` 字符可大幅精简。
7. **[P2] 剩余 Top-6 常驻内置工具（`bash`/`read`/`edit`/`search_code`/`run_script`/`capability_search`）仍占 `18,675` 字符（约 4,670 tokens）**：
   - 实测剖析：`bash`（`5,216` 字符，其中 `desc=3,389`）、`read`（`3,406`）、`edit`（`2,804`）、`search_code`（`2,572`）、`run_script`（`2,443`）、`capability_search`（`params=1,986`）。精简其中与 `system[0]` 重复的长篇范例与措辞，可在保持 100% 参数与语义契约前提下将首轮 `totalTokensEst` 进一步压降至 `13,500` 以下。
