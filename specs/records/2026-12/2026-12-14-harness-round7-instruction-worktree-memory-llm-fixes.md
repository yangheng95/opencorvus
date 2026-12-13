# Harness 第七轮根因治理（`Sandbox` 单源重定向守卫与 `InstructionPrompt` 安全/单飞/LRU/扫描去重、`MemoryInjection` 真 LRU 单飞、`SubagentWorktree` 流式哈希与有界预览/并行 Git/脱敏/结算栅栏、`MemoryTool` 参数收口与脱敏及 `LLM`/`ProviderTransform` 边界修复）与第八轮深度审计方案

## Recall

### 1. 用户原始要求

在第六轮 8 项根因治理交付（`4c7037545`）并输出第七轮 7 项深度审计结论后，用户指令立即落盘实施第七轮治理方案、完成端到端测试，并继续深入排查剩余 Harness 子系统中反科学、不合逻辑与过度抽象的设计问题。

### 2. 验收指标

1. **Pillar R7-1（`Sandbox.fetchWithRedirectGuard` 单源抽离与 `InstructionPrompt` 安全/单飞/LRU/扫描去重/路径归一）**：
   - 在 [sandbox/index.ts](../../../packages/opencorvus/src/sandbox/index.ts) 中抽离并导出单一权威的 `Sandbox.fetchWithRedirectGuard`（逐跳 `isHttpWebpageUrl`、`assertNetworkUrlAllowed`、`assertNetworkHostResolvedAllowed`、`redirect: "manual"`、跳数上限与 `disposeHttpResponseBody` 释放）。
   - 在 [tool/webfetch.ts](../../../packages/opencorvus/src/tool/webfetch.ts) 中直接复用 `Sandbox.fetchWithRedirectGuard`，删除内联重复重定向循环。
   - 在 [session/instruction.ts](../../../packages/opencorvus/src/session/instruction.ts) 中：
     - 将远程指令统一资源定位符（Uniform Resource Locator，URL）抓取从裸 `fetch(url)` + 无上限 `res.text()` 升级为 `Sandbox.fetchWithRedirectGuard` + `readHttpResponseBody`（上限 `MAX_REMOTE_INSTRUCTION_BYTES = 256 * 1024`），完整执行 `config.sandbox` / `config.security_preset` / `resolveNetworkProxy` 策略与非 2xx 响应体释放；
     - 将 `sessionSnapshots` 升级为真最近最少使用（Least Recently Used，LRU）刷新 + `pendingSessionSnapshots` 单飞冷加载去重（且并发期间遭遇 `clearSession` 时禁止回写过期快照）；
     - 在 `InstructionPrompt.resolve` 中先计算 `candidateDirs`，当目录为空（根目录或工作区外文件）直接短路返回 `[]` 跳过 `systemPaths()`；对嵌套目录读取按 `messageID` 缓存单飞 `systemPathKeys`（在 `clear(messageID)` 时清除并设置上界），使同一步批量并行 `ReadTool` 只执行 1 次 `systemPaths()` 磁盘扫描；
     - 删除自定义 `visitedKey`，全文件统一复用 `Filesystem.normalizeForCompare`。
2. **Pillar R7-2（`MemoryInjection.sessionPromptSection` 真 LRU 与单飞对齐）**：
   - 在 [memory/injection.ts](../../../packages/opencorvus/src/memory/injection.ts) 中将 `sessionPromptSection` 从先进先出（First-In, First-Out，FIFO）升级为真 LRU + 并发单飞去重（含 `clearSession` 中途失效保护），与 `SystemPrompt` 和 `InstructionPrompt` 保持统一冻结缓存语义。
3. **Pillar R7-3（`SubagentWorktree` 流式哈希、8 KiB 头部预览、并行 Git、Diff 脱敏与结算栅栏）**：
   - 在 [session/subagent-worktree.ts](../../../packages/opencorvus/src/session/subagent-worktree.ts) 中：
     - `captureWorktreeStatusEntries` 改为受限并发（8）流式安全散列算法（Secure Hash Algorithm，SHA）-256 哈希（64 KiB 分块流式计算，<= 16 MiB 与原 SHA-256 精确一致；超过 16 MiB 的大产物采用头尾各 64 KiB + 文件大小 + 修改时间的确定性采样指纹，避免大文件整块读入内存引发内存溢出 [Out of Memory，OOM]），并安全处理符号链接与目录；
     - `readUntrackedFilePreviews` 改为 `fs.open` 仅读取前 `8 KiB`（`MAX_UNTRACKED_PREVIEW_READ_BYTES = 8 * 1024`），用 `stat.size` 报告二进制文件真实大小、通过 `decodeUtf8Prefix` 安全解码，并在累计预览字符超出 `MAX_WORKTREE_DIFF_PREVIEW_CHARS` 时提前终止；
     - `inspectSubagentWorktree` 并行化三组互不依赖的只读 Git / 文件操作：`[headRes, branchRes, statusEntries]`、`[revListRes, committedNamesRes]`、`[trackedDiff, untrackedDiff]`；
     - 对 `diff_preview` 在有界窗口（`128 KiB`）执行 `redactInlinePayloads` 脱敏后再裁剪至 `16,000` 字符；
     - 在 `Session.Event.Deleted` 监听中仅对实际存在活跃落盘 worktree 的已删除会话申请 `RuntimeExecutionSettlement.reserve("detached_dispatch_pipeline", ...)` 并在 `worktreeDeletionCleanupState` 释放器中等待 `pendingCleanups` 完成，纳入优雅停机栅栏。
4. **Pillar R7-4（`MemoryTool` `z.coerce.number()` 收口、Schema 瘦身与 `memory(write)` 脱敏）**：
   - 在 [tool/memory.ts](../../../packages/opencorvus/src/tool/memory.ts) 中将 7 处手写 `z.preprocess` 统一替换为原生 `z.coerce.number()`，精简 10 分支判别联合中冗余 `.describe(...)` 文案以继续压缩首轮 `toolSchemaChars`，并在 `case "write"` 中对 `title` 与 `content` 执行 `redactInlinePayloads` 脱敏。
5. **Pillar R7-5（`LLM.prepare` 单次 `systemText` 拼接、`prepared.activeTools` 过滤与 `ProviderTransform` 不可达 MIME 清理）**：
   - 在 [session/llm.ts](../../../packages/opencorvus/src/session/llm.ts) 中仅拼接一次 `systemText = system.join("\n")` 并在 `ProviderTransform.instructionOptions` 与 `AgentTrace.recordLLMRequest` 间复用；在 `prepareStep` 构造 `activeTools` 时用 `Object.prototype.hasOwnProperty.call(tools, name)` 过滤未知工具名，防止向 `RequestBudget.estimate` 传入 `undefined` 工具条目。
   - 在 [provider/transform.ts](../../../packages/opencorvus/src/provider/transform.ts) 中移除 `OPENAI_RESPONSES_FILE_MIMES` 内不可达的大写条目 `"text/x-R"`（因 `baseMediaType` 已统一转小写且 `"text/x-r"` 已存在；经代码核实 `application/x-sql` 与 `text/x-sql` 等属不同前缀，均予以保留）。
6. **验证门槛**：
   - 新增聚焦正向行为测试 `packages/opencorvus/test/harness-round7-instruction-worktree-memory-llm.test.ts`（仅正向行为契约断言）；
   - 受影响既有回归套件全部通过（`harness-parity-defects-remediation.test.ts`、`harness-logic-coherence-and-subtraction.test.ts`、`harness-round5-search-glob-write-sandbox-pruning-delegate-wake.test.ts`、`permission-memory-actions.test.ts`、`delegate-agent-isolation-and-lifecycle.test.ts`、`tool-definition-budget.test.ts`、`runtime-execution-settlement.test.ts`、`memory/stable-key-contract.test.ts`、`memory/conversation-history-search.test.ts` 等）；
   - 真实超文本传输协议（Hypertext Transfer Protocol，HTTP）服务器端到端验证（覆盖首轮 `toolSchemaChars` 与 `totalTokensEst` 进一步下降、`memory(write)` 内联 base64 脱敏落库、`InstructionPrompt` 沙箱拦截/有界拉取及 `httpServer.stop(true)` 干净停机）；
   - 全仓检查器通过：`typecheck`、`check:architecture-index`、`check:package-topology`、`api:routes-check`、`check:module-topology -- --index`。
7. **第八轮深度审计**：排查剩余未深查的 Harness 子系统（`session/compaction.ts`、`session/processor.ts`、`session/prompt/parts.ts`、`session/loop.ts`、`runtime/tool-pipeline.ts`、`tool/capability-search.ts`、`tool/task-output.ts`、`tool/todo.ts`），输出带精确文件与行号证据的问题清单。

### 3. 硬约束

- 遵循根目录 [AGENTS.md](../../../AGENTS.md)：单一事实源、无 fallback/兼容层/影子状态、非 UI 仅写正向行为测试、不触碰工作区既有无关改动、完成后独立提交并拉取合并远端自动推送。
- 核实修正：第七轮审计初稿曾怀疑 `OPENAI_RESPONSES_FILE_MIMES` 中 `text/x-sql`/`text/x-rust`/`text/x-scala` 重复，经脚本核验 126 项精确字符串均唯一（`application/x-*` 与 `text/x-*` 前缀不同），实际不可达冗余项为 `"text/x-R"`（紧随 `"text/x-r"` 且被 `baseMediaType` 小写化），本轮按实证精确清理。

### 4. 已读资料与全仓搜索结果

- 已完整阅读 `src/session/instruction.ts`、`src/session/subagent-worktree.ts`、`src/tool/memory.ts`、`src/memory/injection.ts`、`src/session/llm.ts`、`src/provider/transform.ts`、`src/tool/webfetch.ts`、`src/sandbox/index.ts`、`src/util/http-response-body.ts`、`src/util/network-proxy.ts`、`src/util/inline-base64.ts`、`src/util/web-url.ts`、`src/util/filesystem.ts`、`src/runtime/execution-settlement.ts`、`src/server/server.ts` 及对应回归测试。

---

## 问题深度与影响面分析

- **R7-1 (`sandbox/index.ts`, `tool/webfetch.ts`, `session/instruction.ts`)**：将逐跳重定向 SSRF/DNS 守卫抽离为 `Sandbox.fetchWithRedirectGuard` 单一实现后，既消除 `webfetch` 与 `instruction` 的双源，又堵住远程指令 URL 绕过沙箱策略与无上限 `res.text()` 注入风险；`InstructionPrompt.resolve` 短路 + 单步单飞缓存可将 16 路并行 `ReadTool` 的磁盘扫描降至 1 次。
- **R7-2 (`memory/injection.ts`)**：补齐最后一块 `system[0]` 冻结缓存的真 LRU 与并发单飞去重。
- **R7-3 (`session/subagent-worktree.ts`)**：流式哈希 + 8 KiB 头部预览彻底消除大构建产物导致宿主机 OOM；并行 Git 命令降低巡检延迟；`diff_preview` 脱敏阻断内联二进制流入主会话上下文；`RuntimeExecutionSettlement` 预留 + disposer 汇合防止停机截断后台 `git worktree remove`。
- **R7-4 (`tool/memory.ts`)**：`MemoryTool` JSON Schema 当前高达 `4,380` 字符，`z.coerce.number()` 结合文案瘦身可在 100% 保持参数契约前提下显著降低每步首轮 Token 开销，同时防止 base64 二进制写入记忆库。
- **R7-5 (`session/llm.ts`, `provider/transform.ts`)**：避免重复拼接系统提示、防止 `prepared.activeTools` 未知工具名触发 `RequestBudget.estimate` 对 `undefined` 工具解引用崩溃，并清理不可达 MIME 条目。

---

## 实施步骤

1. 实施 R7-1 与 R7-2：[sandbox/index.ts](../../../packages/opencorvus/src/sandbox/index.ts)、[tool/webfetch.ts](../../../packages/opencorvus/src/tool/webfetch.ts)、[session/instruction.ts](../../../packages/opencorvus/src/session/instruction.ts)、[memory/injection.ts](../../../packages/opencorvus/src/memory/injection.ts)。
2. 实施 R7-3：[session/subagent-worktree.ts](../../../packages/opencorvus/src/session/subagent-worktree.ts)。
3. 实施 R7-4 与 R7-5：[tool/memory.ts](../../../packages/opencorvus/src/tool/memory.ts)、[session/llm.ts](../../../packages/opencorvus/src/session/llm.ts)、[provider/transform.ts](../../../packages/opencorvus/src/provider/transform.ts)。
4. 编写聚焦正向测试 `packages/opencorvus/test/harness-round7-instruction-worktree-memory-llm.test.ts`，运行回归套件、真实 HTTP 端到端验证及全仓门禁检查。
5. 执行第八轮深度审计并将实测证据与审计发现回写本文。

---

## 验证结果与第八轮深度审计记录

### 第七轮实测验证结果

1. **新增聚焦正向行为测试**（[harness-round7-instruction-worktree-memory-llm.test.ts](../../../packages/opencorvus/test/harness-round7-instruction-worktree-memory-llm.test.ts)）：
   - `R7-1a` 至 `R7-5` 共 **7/7 通过**（315 项正向断言，0 失败）：
     - `InstructionPrompt.system()` 在 `allow_network: false`、302 跳转至未放行域名及响应超 `256 KiB` 时全部 fail-closed 拦截，对白名单有界 URL 正常放行；
     - `InstructionPrompt.sessionSystem` 对 4 路并发冷加载单飞合并为 1 次 HTTP 请求，在并发期间执行 `clearSession` 时丢弃过期结果不污染缓存，并在 300 个短命兄弟会话后仍通过真 LRU 保留活跃会话快照；
     - `InstructionPrompt.resolve` 对根目录文件直接短路返回 `[]`，对并行嵌套文件读取共享每步单飞 `systemPaths()` 扫描并在 `clear(messageID)` 后重置；
     - `MemoryInjection.sessionPromptSection` 通过真 LRU 在 270 个短命兄弟会话后保留活跃会话初始快照；
     - `SubagentWorktree` 以流式哈希与 8 KiB 有界头部预览正确上报二进制文件真实字节数（`16384 bytes`）、截断超大未跟踪文本、脱敏 `diff_preview` 内联 base64 data URL，并在 `Session.Event.Deleted` 上纳入 `RuntimeExecutionSettlement`（`detached_dispatch_pipeline`）且优雅清理工作树；
     - `MemoryTool` 经 `z.coerce.number()` 正确解析字符串数字参数（`maxResults: "7"`、`minScore: "0.25"`、`targetOffset: "-120"` 等）、JSON Schema 压降至 `3,790` 字符（`-590` 字符），并在 `memory(write)` 中对 SQLite 语义记忆与 `.opencorvus/MEMORY.md` 同步脱敏内联 base64；
     - `LLM.prepare` 在 `prepareStep` 返回包含未挂载工具名与原型键（`"toString"`）的 `activeTools` 时安全过滤且正常流式输出，`ProviderTransform.toolResultAttachmentTransport` 经 `"text/x-r"` 归一化识别 `"text/x-R"`。
2. **受影响既有回归套件**：
   - 覆盖 `harness-parity-defects-remediation.test.ts`（9/9）、`harness-logic-coherence-and-subtraction.test.ts`（7/7）、`harness-round5-search-glob-write-sandbox-pruning-delegate-wake.test.ts`、`permission-memory-actions.test.ts`（3/3）、`tool/delegate-agent-isolation-and-lifecycle.test.ts`（2/2）、`memory/stable-key-contract.test.ts`（6/6）、`memory/conversation-history-search.test.ts`（13/13）、`runtime-execution-settlement.test.ts`、`tool-result-attachment-provider-projection.test.ts`，合计 **9 个既有套件 102/102 通过（851 项断言，0 失败）**；连同本轮新增套件共 **10 套 109/109 全部通过（1,166 项断言，0 失败）**。
3. **真实 HTTP 服务器端到端验证（`R7_E2E_OK`）**：
   - `llmTurn=3`、`firstTurnSystemChars=20807`、`firstTurnToolChars=39508`（较第六轮 `40,080` 再降 `-572` 字符）、`firstTurnTotalTokensEst=15084`（较第六轮 `15,227` 再降 `-143` tokens，较第二轮 `18,166` 累计压降 `-3,082` tokens）；
   - 实测完整链路 `memory(write)` 落盘 SQLite + `.opencorvus/MEMORY.md`、`memory(search)` 接受字符串数字参数 `maxResults: "5"` 与 `minScore: "0.01"`、远程 302 跳转指令 URL 经 `Sandbox.fetchWithRedirectGuard` 与 `InstructionPrompt.sessionSystem` 单飞去重（`remoteRuleFetches=1`），`httpServer.stop(true)` 耗时 `130 ms` 干净停机。
4. **全仓门禁检查**：
   - `check:architecture-index`（20 篇）、`check:package-topology`（10 包）、`api:routes-check`（37 文件）、`typecheck`、`check:module-topology -- --index` 全部通过。

### 第八轮深度审计发现（7 项具体问题与代码证据）

1. **[P0] `llm/api.ts` `streamText` 返回的 Proxy 转发 `receiver` 导致所有 AI SDK 属性读取器（`.text` / `.steps` / `.usage` / `.output` / `.consumeStream()`）直接崩溃，且漏包 `fullStream`**：
   - 证据：[llm/api.ts:159-165](../../../packages/opencorvus/src/llm/api.ts)。
   - `Reflect.get(target, prop, receiver)` 在读取 `result.text` 等 getter 时将 `this` 绑定为 Proxy；AI SDK 内部读取 `this.stream` 命中拦截器拿到无 `.getReader()` 的 `abortableIterable`，立即抛出 `TypeError: stream.getReader is not a function`（本轮实测复现）；同时 `fullStream` 未被 `abortableIterable` 包裹。
2. **[P0] `exaMcpCall` 跳过 DNS 重绑定解析守卫与手动重定向校验，且将调用方主动取消误报为请求超时**：
   - 证据：[tool/exa-mcp.ts:171-204, 229-233](../../../packages/opencorvus/src/tool/exa-mcp.ts)。
   - `exaMcpCall` 仅在入口做一次词法 `assertNetworkUrlAllowed`，随后裸调 `fetch(EXA_MCP_URL, ...)` 未传 `redirect: "manual"` 也未走 `Sandbox.fetchWithRedirectGuard` / `assertNetworkHostResolvedAllowed`；且 `catch` 将所有 `AbortError`（含父级 `ctx.abort`）一律改写为 `"<label> request timed out"`。
3. **[P0] `materializeUserMessage` 处理 `file:` 二进制附件无大小上限全量 `fs.readFile`，存在宿主机 OOM 风险且未透传取消信号**：
   - 证据：[session/prompt/parts.ts:544-676](../../../packages/opencorvus/src/session/prompt/parts.ts)。
   - `file:` 协议分支在 line 655 对任意本地二进制文件直接 `await fs.readFile(filepath)` 无字节上限，且文本/目录读取传入断开的 `new AbortController().signal` 而未串联请求中止信号。
4. **[P1] `SkillTool` / `MissionSkillTool` 存在无上限二进制读入、XML 未转义、`skill.content` 脱敏边界不一致及冗长首轮 Schema**：
   - 证据：[tool/skill.ts:88-133, 199-214, 259-269, 334-354](../../../packages/opencorvus/src/tool/skill.ts)。
   - 支持图片/PDF 直接 `Filesystem.readBytes` 全量读入并内联 base64 编码无大小上限；`renderSkillSearch` 在 `<query>`/`<name>`/`<description>`/`<location>` 中未调用同文件已定义的 `escapeXml`；`skill.content` 未经 `redactInlinePayloads`；描述与参数说明约 `1,670` 字符每轮常驻首轮提示词。
5. **[P1] `executeCollectedToolCalls` 中未挂载工具被静默跳过破坏 `tool_call`/`tool_result` 配对，且取消的投机只读执行未在 `finally` 等待落定**：
   - 证据：[runtime/tool-pipeline.ts:146-184, 251-253, 368-373](../../../packages/opencorvus/src/runtime/tool-pipeline.ts)。
   - `if (!definition || !execute) continue` 丢弃无对应 `tool_result` 的 `toolCallId` 易触发严格供应商 400 协议错误；`finally` 仅触发 `spec.abort()` 而不等待被取消的投机 Promise 结束，可能导致后续写步骤或实例释放与残留只读句柄竞态。
6. **[P1] `session/prompt/parts.ts` 每条用户消息重复 `JSON.stringify(input)` 4–5 次，且 `session/loop.ts` 与 `LLM.prepare` 重复拼接 `system.join("\n")`**：
   - 证据：[session/prompt/parts.ts:152, 263, 295, 321, 707](../../../packages/opencorvus/src/session/prompt/parts.ts)、[session/loop.ts:1248](../../../packages/opencorvus/src/session/loop.ts)。
   - 含大 `data:` 附件的 `PromptInput` 在 prepare/consume/materialize/receipt 链路中被重复完整序列化多次；`loop.ts:1248` 对完整系统提示再次 `join("\n")` 估算 Token。
7. **[P2] `WebSearchTool` 动态 `new Date().getFullYear()` getter 跨年漂移破坏会话 KV 前缀，且 `ExternalCodeSearchTool`/`CapabilitySearchTool` 描述偏冗长**：
   - 证据：[tool/websearch.ts:13-15](../../../packages/opencorvus/src/tool/websearch.ts)、[tool/codesearch.ts:43-54](../../../packages/opencorvus/src/tool/codesearch.ts)、[tool/capability-search.ts:6-7](../../../packages/opencorvus/src/tool/capability-search.ts)。
   - 工具描述按实时时钟变化破坏 `tools` 静态前缀稳定性（应改为静态描述，日期由会话冻结的 `SystemPrompt.sessionCalendar` 提供单一事实源），并可顺带精简搜索类工具重复文案进一步压降首轮 `toolSchemaChars`。
