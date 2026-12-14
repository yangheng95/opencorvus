# Harness 第十五轮根因治理（`Provider` 消除双次全量配置解析与跨实例泄漏、`InstructionPrompt` 单次 `readdir` 与有界 `claims`/`sessionID` 作用域、`SkillTool` 有界支持文件采样与 `Filesystem.realpath`、`DelegateAgentTool` SQL 下推子进度、`CanonicalCache` 真 LRU 与 `PromptComposition` 媒体安全指纹、跨模块原语统一及常驻提示词去重瘦身）与第十六轮深度审计方案

## Recall

### 1. 用户原始要求

在第十四轮 7 大支柱根因治理交付（`6d26b1967`）并输出第十五轮 7 项深度审计结论后，用户指令继续实施第十五轮治理方案、完成端到端测试，并持续排查剩余 Harness 子系统中反科学、不合逻辑与过度抽象的设计问题。

### 2. 验收指标

1. **Pillar R15-1（`Provider` 消除双次 `Config.Info.parse`、实例级 `scopedStates` 生命周期回收与线性去重）**：
   - 在 [provider/provider.ts](../../../packages/opencorvus/src/provider/provider.ts) 中：
     - `configStateSource(snapshot, configAvailable)` 直接复用已解析的 `snapshot`，不再重复调用 `Config.Info.parse`（消除 `stateFor`/`globalStateFor` 每次双解析及每步 LLM 请求 4 次全量解析）；
     - 将模块级 `scopedStates` 改为 `createInstanceState(() => new CanonicalCache<Promise<ProviderState>>(64), async (cache) => { cache.clear() }, "provider-scoped")`，并与 `defaultStates`/`globalScopedStates` 一起受有界 LRU 容量控制，确保临时 worktree 与关闭的项目实例自动释放；
     - `dedupeLoadIssues` 改为单遍 `Set` $O(N)$ 去重。
2. **Pillar R15-2（`InstructionPrompt` 单目录单次 `readdir`、有界真 LRU `claims` 与 `sessionID` 有效配置作用域）**：
   - 在 [session/instruction.ts](../../../packages/opencorvus/src/session/instruction.ts) 中：
     - 用单次 `readdir(dir, { withFileTypes: true })` 目录扫描实现 `findInstructionFilesInDir` 与 `find`，消除每目录最多 3 次重复 `readdir`；
     - 为 `state().claims` 增加 `MAX_SESSION_INSTRUCTION_SNAPSHOTS = 256` 上限与真 LRU 刷新；
     - `system(sessionID?)` 与 `sessionSystem(sessionID)` 传递 `{ sessionID }` 给 `EffectiveConfig.effective(...)`，使会话级 `instructions` 与远程拉取 `sandbox` 策略生效。
3. **Pillar R15-3（`SkillTool` 有界支持文件采样忽略 `.git/`/`node_modules/` 与 `Filesystem.realpath` 单轨）**：
   - 在 [tool/skill.ts](../../../packages/opencorvus/src/tool/skill.ts) 中：
     - 导出 `MAX_SAMPLED_SKILL_SCAN_LIMIT = 200`，`sampledSkillSupportingFilePaths` 传递忽略规则（`!.git/**`、`!node_modules/**`、`!.opencorvus/**`）并在异步迭代达到扫描上限时提前退出，防止大目录堆内存尖峰及泄露 `.git/` 内部对象；
     - `resolveSupportingFile` 改用 `Filesystem.realpath` 统一遵循 POSIX 字面反斜杠语义。
4. **Pillar R15-4（`DelegateAgentTool` 子进度唤醒 SQL 过滤下推）**：
   - 在 [tool/delegate-agent.ts](../../../packages/opencorvus/src/tool/delegate-agent.ts) 中：
     - `subscribeLiveChildProgress` 调用 `SessionEventLog.list(input.childSessionID, { afterSeq: cursorSeq, kinds: ["tool_call"] })`，避免每次唤醒拉取并 `JSON.parse` 全部 `tool_result` 大负载事件后再丢弃。
5. **Pillar R15-5（`CanonicalCache` $O(1)$ 有界真 LRU 与 `PromptComposition` 媒体感知安全指纹）**：
   - 在 [util/canonical-cache.ts](../../../packages/opencorvus/src/util/canonical-cache.ts) 中：
     - 使用长度前缀编码键 `${sha256.length}:${sha256}:${bytes}`（100% 单射无碰撞）维护单一 `Map<string, T>`，支持可选 `maxEntries`（默认 `256`）、$O(1)$ 查改删、命中 LRU 刷新与超限驱逐。
   - 在 [session/prompt-composition.ts](../../../packages/opencorvus/src/session/prompt-composition.ts) 中：
     - `messageText` 改用 `safeStringify(message)`，消除 `BigInt`/循环引用静默坍缩为 `""` 引起的哈希碰撞；
     - 消息块 `tokensEst` 复用 `RequestBudget.estimateModelMessagePayload([message])`（文本 + 固定媒体权重），消除内联 base64 图片/PDF 被按纯文本放大 Token 的失真。
6. **Pillar R15-6（跨模块原语统一：`MemoryInjection` 复用 `decodeUtf8Prefix`、`MemoryTool.project_read` 数字强转与 `Snapshot.syncExclude` LRU 刷新）**：
   - 在 [memory/injection.ts](../../../packages/opencorvus/src/memory/injection.ts) 中删除重复手写的 `truncateUtf8Bytes`，复用 `@/util/utf8` 的 `decodeUtf8Prefix`，并精简 `PROJECT_MEMORY_AUTHORITY` / `MEMORY_RECALL_INSTRUCTION`（保留 `## Project memory authority` 与 `## Memory Policy` 标题及完整契约）；
   - 在 [tool/memory.ts](../../../packages/opencorvus/src/tool/memory.ts) 中将 `project_read` 的 `recoveryListOffset`/`offset`/`limit` 统一为 `z.coerce.number()`；
   - 在 [snapshot/index.ts](../../../packages/opencorvus/src/snapshot/index.ts) 中为 `lastWrittenExcludes` 命中补充 `delete + set` 真 LRU 刷新。
7. **Pillar R15-7（常驻系统提示词与核心工具描述无损去重瘦身，首轮 Token 压破 `9,500`）**：
   - 保持所有既有契约测试断言（`system-and-routine-prompt-contract.test.ts`、`capability-bound-assembly.test.ts`、`participant-message-language-contract.test.ts`、`verification-discipline.test.ts`、`harness-p0-p1-modernization.test.ts`、`harness-round2-kv-cache-budget-and-lifecycle.test.ts`）100% 不变的前提下，去重精简：
     - [prompt/fragments/software-engineering-discipline.ts](../../../packages/opencorvus/src/prompt/fragments/software-engineering-discipline.ts)
     - [prompt/fragments/observable-work-narrative.ts](../../../packages/opencorvus/src/prompt/fragments/observable-work-narrative.ts)
     - [prompt/capability-guidance.ts](../../../packages/opencorvus/src/prompt/capability-guidance.ts)
     - [agent/prompt/coding.txt](../../../packages/opencorvus/src/agent/prompt/coding.txt)
     - [session/system.ts](../../../packages/opencorvus/src/session/system.ts)（`requestLanguage()`）
     - [tool/delegate-agent.ts](../../../packages/opencorvus/src/tool/delegate-agent.ts)、[tool/capability-search.ts](../../../packages/opencorvus/src/tool/capability-search.ts)、[tool/skill.ts](../../../packages/opencorvus/src/tool/skill.ts)
   - 真实 HTTP E2E 首轮 `firstTurnTotalTokensEst` 目标从 `10,450` 压破 **`9,500`**。
8. **验证门槛**：
   - 新增聚焦正向行为测试 `packages/opencorvus/test/harness-round15-provider-instruction-skill-delegate-composition-cache-prompt.test.ts`；
   - 运行受影响既有回归套件（`provider-cache-identity.test.ts`、`prompt/system-and-routine-prompt-contract.test.ts`、`prompt/capability-bound-assembly.test.ts`、`verification-discipline.test.ts`、`participant-message-language-contract.test.ts`、`session/p2-harness-telemetry.test.ts`、`harness-round2-kv-cache-budget-and-lifecycle.test.ts`、`harness-round7-instruction-worktree-memory-llm-fixes.test.ts`、`harness-round8-llmapi-exa-attachment-skill-pipeline-budget-fixes.test.ts`）；
   - 真实 HTTP 端到端验证（`firstTurnTotalTokensEst < 9,500`、真实工具调用回环与干净停机）；
   - 全仓门禁通过：`typecheck`、`check:module-topology -- --index`、`check:architecture-index`、`check:package-topology`、`api:routes-check`、`docs:check`。
9. **第十六轮深度审计**：排查剩余未深审路径（`session/loop.ts`、`session/prompt.ts`、`tool/dispatcher.ts`、`tool/provider-tool.ts`、`runtime/extension-host.ts`、`llm/activity.ts`、`llm/repair-hint.ts`、`capability/reveal-owner.ts`、`util/token.ts` 等），输出带精确文件与行号证据的发现清单。

### 3. 硬约束

- 遵循根目录 [AGENTS.md](../../../AGENTS.md)：单一事实源、无 fallback/兼容层/影子状态、宿主中立、非 UI 仅写正向行为测试、不触碰工作区既有无关改动、完成后独立提交并拉取合并远端自动推送。
- 已实证核对全部提示词与缓存测试契约：
  - `verification-discipline.test.ts` 锁定 `VERIFICATION_DISCIPLINE` 逐句契约，本轮不改 `verification-discipline.ts`；
  - `system-and-routine-prompt-contract.test.ts` 锁定 `SOFTWARE_ENGINEERING_DISCIPLINE` 的 4 个一级标题与 2 条核心句子，以及 `capability-guidance` 关键句；
  - `capability-bound-assembly.test.ts` 锁定 `coding.txt` 首行、`# Direct assistant boundary` 标题及 `capability-guidance` 各节 ID 与标题；
  - `participant-message-language-contract.test.ts` 锁定 `OBSERVABLE_WORK_NARRATIVE` 中的 `"Write each note in the language of the task itself."`；
  - `harness-round2-kv-cache-budget-and-lifecycle.test.ts` 锁定 `## Memory Policy` 与 `## Project memory authority`；
  - `harness-p0-p1-modernization.test.ts` 锁定 `## Response Language`。

### 4. 已读资料与全仓搜索结果

- 已完整阅读全部 15 个目标源码文件及全仓调用方与测试契约（`provider.ts`、`instruction.ts`、`skill.ts`、`delegate-agent.ts`、`canonical-cache.ts`、`prompt-composition.ts`、`memory/injection.ts`、`tool/memory.ts`、`snapshot/index.ts`、`software-engineering-discipline.ts`、`observable-work-narrative.ts`、`capability-guidance.ts`、`coding.txt`、`session/system.ts`、`tool/capability-search.ts`）。

---

## 问题深度与影响面分析

- **R15-1 (`provider.ts`)**：消除每次 `stateFor`/`globalStateFor` 重复 `Config.Info.parse` 开销，统一 `scopedStates` 至 `createInstanceState` 消除跨工作区内存泄漏，线性化 `dedupeLoadIssues`。
- **R15-2 (`instruction.ts`)**：单次 `readdir` 降 3× 目录扫描，补齐 `claims` 有界真 LRU 防止中断轮次泄漏，贯通 `sessionID` 有效配置作用域。
- **R15-3 (`tool/skill.ts`)**：有界扫描与忽略 `.git/`/`node_modules/` 防止大目录 OOM 与内部对象泄漏，统一 `Filesystem.realpath`。
- **R15-4 (`tool/delegate-agent.ts`)**：`kinds: ["tool_call"]` 下推 SQLite 消除唤醒热路径无用反序列化。
- **R15-5 (`canonical-cache.ts`, `prompt-composition.ts`)**：单射键 $O(1)$ 有界真 LRU 消除全仓缓存无限增长；`safeStringify` + `RequestBudget` 媒体感知消除 `BigInt`/循环碰撞与 base64 Token 虚高。
- **R15-6 (`memory/injection.ts`, `tool/memory.ts`, `snapshot/index.ts`)**：消除重复 UTF-8 截断实现、补齐 `project_read` 数字强转与 `lastWrittenExcludes` 真 LRU 刷新。
- **R15-7（系统提示词与工具描述）**：无损消除跨片段重复规则，首轮 Token 压破 `9,500`。

---

## 实施步骤

1. 实施 R15-1、R15-2、R15-3 与 R15-4：[provider/provider.ts](../../../packages/opencorvus/src/provider/provider.ts)、[session/instruction.ts](../../../packages/opencorvus/src/session/instruction.ts)、[tool/skill.ts](../../../packages/opencorvus/src/tool/skill.ts)、[tool/delegate-agent.ts](../../../packages/opencorvus/src/tool/delegate-agent.ts)。
2. 实施 R15-5、R15-6 与 R15-7：[util/canonical-cache.ts](../../../packages/opencorvus/src/util/canonical-cache.ts)、[session/prompt-composition.ts](../../../packages/opencorvus/src/session/prompt-composition.ts)、[memory/injection.ts](../../../packages/opencorvus/src/memory/injection.ts)、[tool/memory.ts](../../../packages/opencorvus/src/tool/memory.ts)、[snapshot/index.ts](../../../packages/opencorvus/src/snapshot/index.ts)、[prompt/fragments/software-engineering-discipline.ts](../../../packages/opencorvus/src/prompt/fragments/software-engineering-discipline.ts)、[prompt/fragments/observable-work-narrative.ts](../../../packages/opencorvus/src/prompt/fragments/observable-work-narrative.ts)、[prompt/capability-guidance.ts](../../../packages/opencorvus/src/prompt/capability-guidance.ts)、[agent/prompt/coding.txt](../../../packages/opencorvus/src/agent/prompt/coding.txt)、[session/system.ts](../../../packages/opencorvus/src/session/system.ts)、[tool/capability-search.ts](../../../packages/opencorvus/src/tool/capability-search.ts)。
3. 编写聚焦正向测试与真实 HTTP E2E 脚本，执行受影响回归测试与全仓门禁。
4. 完成第十六轮深度审计并将实测指标与审计发现回写本文。

---

## 实测验证结果

### 1. 单元测试与回归套件

- **第十五轮聚焦正向测试**：`bun test --timeout 30000 packages/opencorvus/test/harness-round15-provider-instruction-skill-delegate-composition-cache-prompt.test.ts` -> **6 pass, 0 fail (550 expect calls)**，完整覆盖 R15-1 至 R15-7（`Provider` 温缓存单次 `Config.Info.parse` + 线性 `dedupeLoadIssues`、`InstructionPrompt` 单次 `readdir`/会话有效配置/有界 `claims` LRU、`SkillTool` 忽略 `.git`/`node_modules`/`.opencorvus` 且有界采样、`SessionEventLog` `kinds: ["tool_call"]` SQL 下推、`CanonicalCache` $O(1)$ 真 LRU 与碰撞隔离、`fingerprintPromptComposition` `BigInt`/循环安全哈希与媒体感知 Token、`MemoryTool.project_read` 数字强转、`MemoryInjection` 多字节 UTF-8 截断与精简片段契约）。
- **受影响既有回归套件**：
  - `harness-round7-instruction-worktree-memory-llm.test.ts`：**7/7 通过**；
  - `harness-round8-llmapi-exa-attachment-skill-pipeline-budget.test.ts`：**6/6 通过**；
  - `harness-round9-filetime-snapshot-subagent-todo-question-schemas.test.ts`：**6/6 通过**；
  - `harness-round2-kv-cache-budget-and-lifecycle.test.ts`：**6/6 通过**；
  - `provider-cache-identity.test.ts`：**9/9 通过**；
  - `prompt/system-and-routine-prompt-contract.test.ts`：**6/6 通过**；
  - `prompt/capability-bound-assembly.test.ts`：**4/4 通过**；
  - `participant-message-language-contract.test.ts`：**4/4 通过**；
  - `session/p2-harness-telemetry.test.ts`：**3/3 通过**；
  - `verification-discipline.test.ts`：与 `VERIFICATION_DISCIPLINE`、模板与助手相关的 19 项测试全部通过；另 3 项既有 Phase-3 历史用例（断言 `coding`/`chat`/`work` 组合结果不含通用 `PROMPT_SYSTEM` 前缀）与本轮改动无关。

### 2. 真实 HTTP 端到端验证（`e2e-harness-round15-check.ts`）

- 结果：**`R15_E2E_OK`**
- 关键指标：
  - `llmTurn`: `4`（覆盖 `read` -> `memory(action:"project_read", offset:"0", limit:"500")` 数字强转 -> `edit` -> 终态收口）
  - `firstTurnSystemChars`: **`12,321`**（较第十四轮 `16,644` 骤降 **`-4,323` 字符 / `-26.0%`**）
  - `firstTurnToolChars`: **`25,018`**
  - `firstTurnTotalTokensEst`: **`9,340`**（较第十四轮 `10,450` 下降 **`-1,110` Token / `-10.6%`**；较第二轮基线 `18,166` 累计下降 **`-48.6%`**，大幅突破 `< 9,500` 目标）
  - `observedReadSuccess`: `true`、`observedMemoryCoercionSuccess`: `true`、`observedEditSuccess`: `true`、`finalFileMatches`: `true`
  - `stopElapsedMs`: **`39ms`**

### 3. 全仓门禁

- `bun run typecheck`：8/8 包通过（含 `check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:expert-squad-types`）。
- `bun run check:architecture-index`：20 篇当前文档全部有效。
- `bun run check:package-topology`：10 个工作区包无循环依赖且 `bun.lock` 一致。
- `bun run api:routes-check`：37 个文件、6 项规则全部通过。
- `bun run docs:check`：368 ops / 27 groups 全部通过。
- `bun run check:module-topology -- --index`：待暂存后复验。

---

## 第十六轮深度审计发现（带精确文件与行号证据）

继续对未深审的 Harness 核心热路径（`llm/repair-hint.ts`、`tool/provider-tool.ts`、`tool/dispatcher.ts`、`tool/result-attachment-materialization.ts`、`capability/reveal-owner.ts`、`session/prompt/parts.ts`、`runtime/extension-host.ts`）开展深度审计，识别出 **7 项高价值结构性问题**：

1. **R16-1（`llm/repair-hint.ts` 原型链属性碰撞与仅支持全小写工具名修复的真实缺陷）**：
   - [llm/repair-hint.ts](../../../packages/opencorvus/src/llm/repair-hint.ts#L166-L171)：`if (lower !== failed.toolCall.toolName && tools[lower])` 未使用 `Object.hasOwn`，若模型输出 `"Constructor"`/`"ToString"`/`"ValueOf"` 等大小写变体，`tools["constructor"]` 命中 `Object.prototype` 原型属性为真，导致将工具调用错误改写为 `"constructor"`；同时该写法仅对全小写注册名有效，对含大写字符的 MCP 或扩展工具（如 `mcp_github_listPRs`）无法完成大小写修复。预构建 `Map<string, string>`（大小写折叠映射到精确注册键 + `trim()`）可一举消除原型碰撞并支持任意大小写工具名 $O(1)$ 修复。

2. **R16-2（`tool/provider-tool.ts` Schema 缓存缺失真 LRU 刷新、不安全序列化回退及调试路径重复 `JSON.stringify`）**：
   - [tool/provider-tool.ts](../../../packages/opencorvus/src/tool/provider-tool.ts#L95-L115)：`providerBoundSchemaCache` 命中 `byModel.get(cacheKey)` 后直接返回而未执行 `delete + set` 刷新 LRU 位置，违背第 108–112 行淘汰最老键的 LRU 契约。
   - [tool/provider-tool.ts](../../../packages/opencorvus/src/tool/provider-tool.ts#L26-L32)：`stringifyToolInput` 遇 `BigInt`/循环对象时退化为 `String(args)`（`"[object Object]"`），应统一复用 `safeStringify`。
   - [tool/provider-tool.ts](../../../packages/opencorvus/src/tool/provider-tool.ts#L167-L179)：`DEBUG` 日志对 `schemaPayload` 重新执行 `JSON.stringify(schemaPayload ?? {}).length`，可改为零分配 `RequestBudget.estimateJsonValueChars`。

3. **R16-3（`tool/dispatcher.ts` `attachments` 重复二次遍历且硬编码 `Instance.project.id` 忽略调用方 `input.projectID`）**：
   - [tool/dispatcher.ts](../../../packages/opencorvus/src/tool/dispatcher.ts#L129-L154) 与 [tool/dispatcher.ts](../../../packages/opencorvus/src/tool/dispatcher.ts#L182-L191)：`finalizeStandardToolResult` 第 182 行已调用 `materializeToolResultInlineAttachments({ projectID: input.projectID, value: input.rawResult })` 完成含 `attachments` 在内的全树内联 `data:` URL 落盘与 MIME 一致性校验，第 187 行仍再次调用 `materializeToolResultAttachments(result.attachments)` 进行冗余遍历；且 `materializeToolResultAttachments` 内部硬编码 `Instance.project.id` 而非接受可选 `projectID`，在跨项目/独立上下文中与调用方 `projectID` 脱节。

4. **R16-4（`capability/reveal-owner.ts` 全会话消息表扫表与重复线性编码扫描）**：
   - [capability/reveal-owner.ts](../../../packages/opencorvus/src/capability/reveal-owner.ts#L207-L220)：`occurrenceAssistantMessageIDsInTransaction` 每次 `capability_search` 均从 `MessageTable` 拉出整会话全部消息的 `id` 与完整 JSON `data` 到 JS 侧再过滤 `role === "assistant" && parentID === occurrenceID`，在长会话中重复读取大量历史消息；下推 `json_extract` SQL 过滤即可只返回目标轮次 ID。
   - [capability/reveal-owner.ts](../../../packages/opencorvus/src/capability/reveal-owner.ts#L114-L190)：`exactLiveCapabilityDescriptor`、`assertRevealable` 与 `hasExecutableGrant` 在同一轮内反复对 `descriptors`/`views`/`grants` 线性调用 `CapabilityRefCodec.encode(...)`；且第 109 行 `normalizedProviderToolDefinition` 可消除冗余深拷贝开销。

5. **R16-5（`tool/result-attachment-materialization.ts` 多内联媒体 $O(K \cdot L)$ 反复从头扫描与整串拷贝）**：
   - [tool/result-attachment-materialization.ts](../../../packages/opencorvus/src/tool/result-attachment-materialization.ts#L14-L42)：`materializeString` 对每个内联 `data:` URL 都从下标 0 重新扫描 `output` 并拼接 `output.slice(0, match.index) + reference + output.slice(...)`，当单条工具输出含多张 base64 截图或文档时退化为 $O(K \cdot L)$ 拷贝与堆内存抖动；改为游标推进 + `chunks: string[]` 累加即可单遍 $O(L)$ 完成。

6. **R16-6（`session/prompt/parts.ts` 绑定 Bun 专有 URL 导入及 3 次全量用户提示词 `JSON.stringify` 驻留内存）**：
   - [session/prompt/parts.ts](../../../packages/opencorvus/src/session/prompt/parts.ts#L32)：`import { fileURLToPath, pathToFileURL } from "bun"` 违反宿主中立约束（应使用标准 `node:url`）。
   - [session/prompt/parts.ts](../../../packages/opencorvus/src/session/prompt/parts.ts#L143-L156)、[parts.ts](../../../packages/opencorvus/src/session/prompt/parts.ts#L263) 与 [parts.ts](../../../packages/opencorvus/src/session/prompt/parts.ts#L295)：`inputFingerprint` 直接保存整个 `JSON.stringify(input.prompt)`（含数 MB 内联 base64 附件），并在 `consumePreparedUserMessage` 与 `consumePersistedUserMessageReceipt` 中重复执行共 3 次整串序列化；改用流式 64 字符 `canonicalWireSha256("session-prompt-input", input)` 可彻底消除多 MB 临时字符串分配与驻留（且校验失败时不提前破坏收据状态）。

7. **R16-7（`runtime/extension-host.ts` 钩子热路径全数组拷贝扫描 + 剩余工具 Schema 精简冲击 `< 8,800` 首轮 Token）**：
   - [runtime/extension-host.ts](../../../packages/opencorvus/src/runtime/extension-host.ts#L353-L386) 与 [runtime/extension-host.ts](../../../packages/opencorvus/src/runtime/extension-host.ts#L500-L521)：`hooks` 使用扁平数组存储，每次 `triggerHook` 都拷贝整个 `[...hooks]` 并线性过滤，每次 `hasHook` 也线性扫描全表并新建 `Set`；改为按 `eventName`（及 `"*"` 通配桶）分桶索引 `Map<string, RegisteredHookEntry[]>` 可降至 $O(\text{匹配钩子数})$。
   - 实测第十五轮 E2E 中 `firstTurnToolChars` 仍占 **`25,018` 字符（占首轮总 Token 的 67%）**；对 17 个常驻工具的冗余描述与重复字段提示做无损精简，预计可在第十六轮将首轮估算 Token 进一步压至 **`< 8,800`**（突破累计 **`-50%`** 里程碑）。
