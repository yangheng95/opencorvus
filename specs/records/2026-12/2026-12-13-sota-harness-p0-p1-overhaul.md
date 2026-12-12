# SOTA Harness P0+P1 深度重构与端到端对齐方案（全 Provider KV Cache 前缀闭环、同前缀热缓存压缩、`Stop`/`PostToolUseFailure` 真实控制流、`AgentLoop.runTurnCycle` 主循环收口与热路径缓存消重）

## Recall

- **用户原始要求**：
  1. 对比流行的 DeepSeek Harness（`dsh`）、OpenAI Codex CLI（Command Line Interface，命令行界面）与 Claude Code 等 SOTA（State of the Art，当前最优技术水平）Harness，指出当前 OpenCorvus Harness 中奇怪、不符合直觉且需要改进的逻辑；
  2. 执行指令：**“调查sota产品，重构p0 p1，对齐sota并进行端到端测试验收”**——完成 SOTA 调研、落盘重构方案、实施 P0 与 P1 全项重构、补充聚焦正向契约测试、通过全仓门禁检查器，并完成真实端到端测试验收后提交推送。

- **SOTA 调研对标结论（外部权威资料 + 本仓架构核验）**：
  1. **DeepSeek Harness（`@deepseek-ai/dsh`）**：采用 `idle | maintenance | running` 状态机、单一 `Turn -> Step` 循环、严格前缀缓存纪律（顶部不可变系统前缀 + 尾部 `<system-reminder>` 动态事实注入，避免在 `deepseek-reasoner` 触发非首条 `role: "system"` 报错或中途新 `user` 轮次清空 `reasoning_content`）、`agent/turn-stopping` 钩子控制流。
  2. **OpenAI Codex CLI（`codex-rs`）**：无状态 Responses API 客户端循环、App Server 双向 `Op -> Event` 协议（准确的 `busy/idle` 状态报告）、严格 KV Cache（Key-Value Cache，键值缓存）前缀不变性、同前缀续写式上下文压缩。
  3. **Claude Code**：全 Provider 通用 `<system-reminder>` 尾部投影（保护静态 `system[0]` 与全部历史消息 KV Cache）、同前缀热缓存压缩（复用当前会话 `system[0] + tools + messages` 前缀以获得 95%–99% 缓存命中）、`Stop` Hook 带 `stop_hook_active` 布尔标志与连续阻断上限（8 次）并将阻断转为继续执行而非进程崩溃、`PostToolUseFailure` Hook 同步采集诊断反馈并回传模型。

- **验收指标（P0 + P1）**：
  1. **Wave 1（P0-1a — 全 Provider KV Cache 易变前缀尾部投影与 `system[0]` 零漂移闭环）**：
     - [provider/transform.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/provider/transform.ts)：保留 OpenAI / Azure / 官方直连 Anthropic 的尾部 `role: "system"` 迁移；对不支持非首条 `role: "system"` 的全部 Provider（DeepSeek、`@ai-sdk/openai-compatible`、Google Gemini、Amazon Bedrock、OpenRouter、自定义 Anthropic 代理），当存在易变 `system[1..]` 且尾消息为 `user` 或含文本输出的 `tool` 时，将其作为纯传输层（零数据库写入、零合成消息行）`<system-reminder>` 折叠进尾部 `user` 消息或末条文本 `tool-result` 中，保持单条首部 `system[0]` 与完整历史前缀 100% 字节恒等，同时不向 `deepseek-reasoner` 插入打断 `reasoning_content` 的多余 `user` 轮次；尾消息为 `assistant`（prefill）或无文本承载能力的 `tool` 结果时安全保持首部不变。
     - [session/loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/loop.ts)：`routineSystem` 直接消费 `capabilityProjectionForResolvedTools(tools)?.permanentRefs`（替代 `Object.keys(tools)`），`projectMemoryContext` 使用轮次不变量 `policyVisibleGrantIDs.includes("memory")`（替代 `Object.prototype.hasOwnProperty.call(tools, "memory")`），彻底根除动态 `capability_search` Reveal 在 `coding` 及非对话角色（`orchestrator`/`worker`/`mission`/`explore`）中篡改 `system[0]` 击穿 KV Cache 的缺陷。
  2. **Wave 2（P0-1b — 同前缀热缓存 Compaction、`apply_patch` 确定性台账补齐与 $O(N)$ 分块）**：
     - [session/compaction.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/compaction.ts) 与 [session/loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/loop.ts)：在 `SessionLoop` 记录当前会话最近活跃步的不可变前缀快照（`providerID`、`modelID`、`system0`、wire `tools`），压缩控制执行时传入 `prefixContext`。当压缩模型与续聊模型一致且 `prefixContext.system0 + prefixContext.tools + projectedHead.messages + trailingCompactionPrompt` 落入 `inputBudget` 时，启用**同前缀热缓存压缩**（`system: [prefixContext.system0]`、`systemPrecomposed: true`、`tools: prefixContext.tools`、`toolChoice: "none"`），使字节 0 至历史末尾与上一轮 100% 一致（命中活跃 KV Cache），仍产出完全相同的可见 `summary: true` 助手检查点；当模型不同、无活跃前缀或单轮超预算时，继续走精简转录本 / 有界并行 Map-Reduce 压缩路径。
     - 修复 `extractDeterministicExecutionLedger` 与 `extractToolPrimaryTarget` 遗漏 `apply_patch` 文件路径（解析 `*** (Add|Update|Delete) File:`、`*** Move to:` 与 `metadata.files`）。
     - 将 `partitionCompactionChunks` 从 $O(N^2)$ 反复整块重渲染优化为 $O(N)$ 增量 Token 累加分块。
  3. **Wave 3（P0-2 — `Stop` Hook 可见续跑控制流与 `PostToolUseFailure` 同步诊断回传）**：
     - [hooks/index.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/hooks/index.ts)：`parseJsonHookDecision` 兼容 Claude Code 标准嵌套 `hookSpecificOutput.{decision,reason,additionalContext,updatedInput}` 及顶层 `additionalContext`/`systemMessage`；`Stop` 钩子载荷新增 `stop_hook_active` 与 `stop_hook_block_count`；当调用方传入结构化 `stopControl` 时，退出码 `2`、JSON `block|deny` 或 `fail_closed` 失败记录结构化阻断结果而不破坏 Hook 总线（无 `stopControl` 的直接调用方保持抛出 `DeclarativeHookBlockedError` 契约）。
     - [session/loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/loop.ts) 与 [session/prompt/state.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/prompt/state.ts)：`Stop` 钩子阻断不再将 `SessionLoop` 崩溃进 `terminal/error`，而是在连续阻断上限（`MAX_CONSECUTIVE_STOP_HOOK_BLOCKS = 8`）内持久化一条**真实、对用户与界面完全可见的 `author: "hook"` 参与者消息**（严格遵守 `AGENTS.md` 零隐藏/合成伪消息约束），将等待该轮回复的回调平滑重指至该可见钩子续跑消息并继续执行下一轮修复；达到 8 次上限后记录告警并安全收口。
     - [tool/surface-resolver.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/surface-resolver.ts)：将 `tool.execute.failure`（`PostToolUseFailure`）从 `void` 丢弃改为有错误隔离的 `await` 调度并传入 `{ output: errorMessage, feedback: [] }`，将钩子返回的 `<hook-feedback>` 诊断附加到可恢复工具错误消息中回传模型（对取消、权限拒绝与 `McpCatalogBindingStaleError` 等强类型控制错误保持原错误对象不变）。
  4. **Wave 4（P1-1 — `SessionLoop` 收口至 `AgentLoop.runTurnCycle` 微内核与 `SessionHarnessDriver.isBusy()` 修复）**：
     - [runtime/agent-loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/runtime/agent-loop.ts)：在保持零业务域依赖的前提下为 `TurnLifecycleAdapter` 与 `runTurnCycle` 增补领域无关的 `beforeStep` 控制原语（返回 `execute | continue | break`）与泛型结果回传，使 `SessionLoop.runActiveTurn` 真实运行于 `AgentLoop.runTurnCycle` 之上，消除影子微内核分叉。
     - [session/harness-driver.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/harness-driver.ts)：将 `isBusy()` 与 `snapshot().busy` 从 `SessionPrompt.hasOwnedPromptInAnyDirectory(sessionID)`（会把 Standby 空闲会话误判为 `busy: true` 导致 `--idle-exit` 永久挂起）修正为权威单源 `SessionInbox.isSessionActive(sessionID)`，并在 `events()` 唤醒源中订阅 `SessionStatus.Event.Status` 以便进入 `idle`/`terminal` 时立即唤醒流终止。
  5. **Wave 5（P1-2 — 消除每步全量 Schema/Tool 重建、三重预算评估与重复运行时契约校验）**：
     - [tool/surface-resolver.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/surface-resolver.ts)：以 `WeakMap<object, Map<string, ...>>` 缓存 `providerBoundInputSchema` 的规范化 Schema 与 Ajv 校验器（按原 Schema 引用与模型键隔离，热重载自动失配零过期风险）；引入单轮次（`occurrenceID`）作用域的修订号键控工具面缓存（键含 `catalog_revision`、`projection_hash`、`modelKey`、`switchesKey`、`permissionKey`、`explicitSkillKey`），同轮连续步跳过重复 `ToolRegistry.exactRuntimeTools` 与 `resolveSkillTool` 初始化，同时每步仍绑定全新 `processor` 与 `ToolTurnExecutionCoordinator`。
     - [session/request-budget.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/request-budget.ts)、[runtime/agent-loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/runtime/agent-loop.ts) 与 [session/llm.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/llm.ts)：按 `AITool` 对象引用 `WeakMap` 记忆化 `estimateToolPayload`（消除每步 3 次重复 Schema `JSON.stringify`）；`AgentLoop` 在 `"final"` 阶段若请求 `(system, messages, tools, maxOutputTokens)` 未被变换器/插件改写则直接复用 `"pre-admission"` 预算结果；`LLM.prepare` 在 `prepareStep(stepNumber === 0)` 无改动时跳过第 3 次重复 `checkCapacity` 扫描。
     - [session/loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/loop.ts)：将已校验的 `runtimeContract` 直接透传至 `processTurn`，消除单步重复调用 `validateSessionRuntimeContractForContinuation`。
  6. **正向测试、全仓门禁与端到端实测验收**：
     - 新增聚焦正向契约测试套件，回归全部受影响测试集；
     - 通过全部仓库门禁检查器；
     - 执行真实端到端验收（`check:compaction-stress`、`check:compaction-crash`、`check:permission-modes` 及隔离 `OPENCORVUS_HOME` 启动真实开发模式服务器，同时复制 `auth.json` 与 `models.json`，核验凭据、模型投影与真实端到端对话/工具调用/压缩/`HarnessPort`/Web UI 链路）。

- **硬约束（`AGENTS.md`）**：
  - 零破坏性数据库 Schema 改动（`OCV2` 基线与历史迁移只读不动）；
  - 严禁合成消息、隐藏消息、伪消息与模型/界面双路消息；所有 LLM（Large Language Model，大语言模型）调用保持流式；
  - 仅编写正向契约测试，禁止负向断言测试与 UI（User Interface，用户界面）自动化测试；
  - 严格保留工作区既有无关未提交改动（含 `packages/opencorvus/src/work-artifact/**`、`packages/overlay/**`、`script/video/**`、`specs/artifacts/**`、`specs/current/architecture/{04-extensions,07-panel}.md`、`specs/records/2026-12/2026-12-12-sol-loop-reliability.md`），提交前仅暂存本任务改动；
  - 不委托子 Agent；提交后拉取合并 `origin/main` 并复核推送。

- **已读资料与全仓搜索结论**：
  - 已读架构与近期规格：`specs/current/architecture/{03-control,06-provider,17-code-work-agent-platform,capability-search-runtime}.md`、`specs/records/2026-12/{2026-12-12-harness-p0-p1-modernization,2026-12-13-sota-harness-alignment-refactoring,2026-12-13-sota-harness-deep-architecture-overhaul,2026-12-13-sota-harness-context-parallel-patch-overhaul,2026-12-13-database-baseline-rebuild-and-deferred-tool-index}.md`；
  - 已核验 `node_modules/@ai-sdk/{openai-compatible,google,anthropic,amazon-bedrock,openai}` 与 `@openrouter/ai-sdk-provider` 源码：`@ai-sdk/google` 与 `@ai-sdk/amazon-bedrock` 在非首部 `role: "system"` 直接抛 `UnsupportedFunctionalityError`，DeepSeek `deepseek-reasoner` 要求单条首部 `system` 且连续传递 `reasoning_content`；
  - 全仓搜索核验保留边界（横向审计结果）：
    - `pendingDelivery` 是直接落盘消息（`SessionWake`、任务根入口、Mission 唤醒）在事务内与 `AutomationDelaySettlementTable` 原子结算的持久化邮戳，与可编辑预入队 `SessionInbox` 职责正交，不可草率删除；
    - `beginStandby`/`waitForUserMessage` 被编排器分阶段唤醒（`compaction-standby-wake.test.ts`）、跨进程租约等待与事件日志唤醒测试依赖，本轮保留其持久契约，转而将 `SessionHarnessDriver.isBusy()` 对齐至真实执行态 `SessionInbox.isSessionActive(sessionID)`；
    - `SessionProcessor` 的可选 `stopWhen` 契约被 `session-repeated-tool-call-loop.test.ts`、`on-demand-snapshot.test.ts` 与 `session-memory.test.ts` 独立契约测试使用，本轮保持该接口兼容并把生产主循环 `SessionLoop` 完整收口至 `AgentLoop.runTurnCycle`；
    - `capability_search` 默认 `auto_reveal = true` 对应 Claude Code `ToolSearch` 单步激活契约且已写明于 `capability-search-runtime.md`，本次保留该行为，通过修复 `session/loop.ts` 的 `permanentRefs` 与 `memoryToolAvailable` 根除 Reveal 导致的 `system[0]` 缓存击穿。

---

## 问题深度、根因与横向并发/调度/恢复审计

### 1. 跨 Provider KV Cache 击穿与动态 Reveal 前缀漂移（Wave 1）
- **可观察现象**：在 DeepSeek、Gemini、Bedrock、OpenRouter 与自定义 Anthropic 代理上，只要出现易变 `system[1]`（如 `max-steps`、`continued-user-input`、编排器 live task delta），整个会话历史缓存全部失效；在 `coding` 角色动态 Reveal `memory` 工具或非对话角色动态 Reveal 任意工具后，`system[0]` 原地变化导致全前缀失配。
- **直接触发点与根因**：
  - `provider/transform.ts:293-304` 在 `supportsTrailingSystemMessage(model) === false` 时直接 `return msgs`，把 `system[1]` 留在 `msgs[1]`；
  - `session/loop.ts:942-968` 将动态增长的 `Object.keys(tools)` 传给 `routineToolRefs`，并用 `Object.prototype.hasOwnProperty.call(tools, "memory")` 判断 `memoryToolAvailable`。
- **横向影响面**：`ProviderTransform.message` 仅对即将发送给 Provider 的 `ModelMessage[]` 副本做纯函数投影，绝不改写数据库 `MessageTable` 与前端消息视图；对 `user` 尾消息或文本 `tool-result` 尾消息执行浅拷贝追加 `<system-reminder>`，不修改调用方原对象；对 `assistant` 尾消息或非文本 `tool-result` 保持原样，避免破坏 prefill 或 JSON 工具协议。

### 2. Compaction 0% 缓存命中、遗漏 `apply_patch` 与二次方分块（Wave 2）
- **可观察现象**：上下文达到阈值触发压缩时，虽上一轮刚热好 100K+ Token KV Cache，压缩请求却切换为独立 `compaction` 系统提示与 XML 重写格式，造成 0% 缓存命中与高额全量重算；使用 `apply_patch` 修改的文件未进入确定性台账 `filesMutated`；长会话触发分块时 `partitionCompactionChunks` 耗时随消息数平方增长。
- **横向并发/隔离/恢复审计**：
  - 前缀快照 `sessionCompactionPrefixState` 采用 `createInstanceState` 按 `Instance` 隔离（容量上限 256，LRU 淘汰），在 `Session.remove`、`publishCompactionCheckpoint` 与 `Instance.dispose` 清理，杜绝跨项目与跨会话污染；
  - 同前缀压缩仅在 `prefixContext` 存在、模型严格匹配且 `RequestBudget.estimate` 证明总预算 `<= inputBudget` 时触发；所有 `beforeAssistantCompletion` 完整性校验（非空、完成态、严格小于 `sourceTokens`）与 `CompactionPart` 落盘契约 100% 复用既有单一通道，崩毁或重启后由既有控制租约与 `CompactionCoverage` 无损恢复；
  - 独立调用 `SessionCompaction.process`（无 `prefixContext`）及上下文已溢出场景自动走精简转录本 / Map-Reduce 路径，与既有全部压缩测试完全兼容。

### 3. `Stop` 与 `PostToolUseFailure` 钩子控制流缺陷（Wave 3）
- **可观察现象**：`Stop` 钩子返回退出码 2 或 `decision: "block"` 时直接抛 `DeclarativeHookBlockedError` 炸毁 `SessionLoop` 并写入 `terminal/error`；`PostToolUseFailure` 异步 fire-and-forget 且传空 `output: {}`，诊断反馈完全丢失。
- **横向并发/终态/回调收敛审计**：
  - **全部入口**：普通对话（`coding`/`work`/`chat`）、Task/Orchestrator 会话、Mission 会话、子代理会话；
  - **正常与阻断终态路径**：
    - `Stop` 允许 -> 行为与既有完全一致（发送 `stop_hook_active: false`）；
    - `Stop` 阻断（未达上限 8 次）-> 在调用 `settleAcceptedExecutionOccurrence` / `publishTerminalResult` / `flushCallbacks` **之前**，持久化一条真实可见的 `role: "user", author: "hook"` 消息，并调用 `SessionPromptState.retargetReplyCallbacks` 将仍在等待上一条用户消息回复的回调平滑重指至新消息，随后 `continue` 进入下一轮模型修复；不修改 `AutomationDelaySettlementTable` 语义，不产生幽灵或隐藏消息；
    - `Stop` 连续阻断达到上限 8 次 -> 记录告警并允许正常收口，杜绝死循环；
    - 若用户在续跑期间显式取消（`abort.aborted`），立即遵循既有取消收口路径，不阻塞退出；
  - **工具错误隔离**：`PostToolUseFailure` 以 `try/catch` 隔离自身异常，绝不掩盖原始工具失败；对取消错误、权限拒绝、`McpCatalogBindingStaleError` 保留原始错误实例；仅对可恢复工具错误附带 `<hook-feedback>` 诊断文本。

### 4. `AgentLoop.runTurnCycle` 收口、`SessionHarnessDriver.isBusy()` 与每步热路径消重（Wave 4–5）
- **横向并发与多项目隔离审计**：
  - `AgentLoop.runTurnCycle` 保持纯函数微内核零业务导入，通过 `module-topology.ts` 校验；`SessionLoop` 内部原有的嵌套 `while(true)` 轮次循环收敛为 `AgentLoop.runTurnCycle` 调用，所有 Standby、Inbox 抢占、Compaction 控制与 Task-root 激活语义 100% 保持单一事实源；
  - `SessionHarnessDriver.isBusy()` 改用 `SessionInbox.isSessionActive(sessionID)`，与 `SessionPromptState` / `SessionStatus` / 跨进程 `SessionPromptOwner.activeExecution` 保持严格一致；
  - `providerBoundInputSchema` 缓存使用 `WeakMap<object, ...>` 仅按不可变 Schema 对象引用索引，零内存泄漏、零热重载失真；`TurnToolSurfaceCache` 严格限定于单次 `runActiveTurn` + `occurrenceID` 生命周期内，并以 live `catalog_revision` + `projection_hash` + 权限/开关/技能摘要为键，任何配置/MCP/技能/Reveal 变动即时未命中并完整重建；
  - `RequestBudget` 仅在 `(system, messages, tools, maxOutputTokens)` 元素引用与文本完全一致时复用预准入预算，任何插件/变换改动立即触发完整最终重估。

---

## 分波次文件改动清单

1. **Wave 1（跨 Provider KV Cache 与 `system[0]` 稳定）**：
   - `packages/opencorvus/src/provider/transform.ts`：扩展 `relocateVolatileSystemToTail` 对不支持尾部 `system` 的 Provider 实施尾消息 `<system-reminder>` 纯线层投影；
   - `packages/opencorvus/src/session/loop.ts`：`routineSystem` 与 `memoryToolAvailable` 切换为轮次不变量；
   - `packages/opencorvus/test/kv-cache-prefix-architecture.test.ts`：更新并增强跨 Provider 尾折叠断言。
2. **Wave 2（同前缀热缓存 Compaction + `apply_patch` 台账 + $O(N)$ 分块）**：
   - `packages/opencorvus/src/session/compaction.ts`：支持可选 `prefixContext` 同前缀热缓存压缩、补齐 `apply_patch` 文件台账与目标提取、重写 `partitionCompactionChunks` 为 $O(N)$；
   - `packages/opencorvus/src/session/loop.ts` & `packages/opencorvus/src/session/index.ts`：维护 `Instance` 隔离的 `sessionCompactionPrefixState`（随 `Session.remove` 与 `publishCompactionCheckpoint` 清理）并在压缩控制中传递。
3. **Wave 3（`Stop` 续跑控制流与 `PostToolUseFailure` 同步诊断）**：
   - `packages/opencorvus/src/hooks/index.ts`：扩展 JSON 决策解析、`stop_hook_active`/`stop_hook_block_count` 载荷与可选 `stopControl` 捕获；
   - `packages/opencorvus/src/session/prompt/state.ts`：新增 `retargetReplyCallbacks` 供 `Stop` 钩子续跑无损衔接调用方回调；
   - `packages/opencorvus/src/session/loop.ts`：实现 `evaluateTurnStopHook`、可见 `author: "hook"` 续跑消息落盘与 8 次上限守卫；
   - `packages/opencorvus/src/tool/surface-resolver.ts`：同步 `await` `tool.execute.failure` 并将 `<hook-feedback>` 诊断回传至可恢复工具错误（覆盖内置、MCP 与扩展工具）。
4. **Wave 4（`AgentLoop.runTurnCycle` 主循环统一与 `SessionHarnessDriver.isBusy()` 修复）**：
   - `packages/opencorvus/src/runtime/agent-loop.ts`：为 `TurnLifecycleAdapter` / `runTurnCycle` 增加可选 `beforeStep` 与类型化结果返回；
   - `packages/opencorvus/src/session/loop.ts`：`runActiveTurn` 改由 `AgentLoop.runTurnCycle` 驱动；
   - `packages/opencorvus/src/session/harness-driver.ts`：`isBusy()` 与 `snapshot().busy` 接入 `SessionInbox.isSessionActive(sessionID)`，并在 `events()` 订阅 `SessionStatus.Event.Status`。
5. **Wave 5（每步热路径消重）**：
   - `packages/opencorvus/src/tool/surface-resolver.ts`：`WeakMap` 缓存 `providerBoundInputSchema` 与单轮次修订号键控 `TurnToolSurfaceCache`；
   - `packages/opencorvus/src/session/request-budget.ts`：`WeakMap` 记忆化 `estimateToolPayload`；
   - `packages/opencorvus/src/runtime/agent-loop.ts`：无变更时复用 `"pre-admission"` 预算结果；
   - `packages/opencorvus/src/session/llm.ts`：`prepareStep(stepNumber === 0)` 无变更时跳过重复 `checkCapacity`；
   - `packages/opencorvus/src/session/loop.ts`：透传已校验 `runtimeContract` 与 `TurnToolSurfaceCache` 进 `processTurn`。
6. **文档同步**：
   - 更新 `specs/current/architecture/03-control.md`、`specs/current/architecture/06-provider.md`、`specs/README.md`、`specs/records/2026-12/README.md`。

---

## 验证与端到端验收计划

1. **新增聚焦正向契约测试** `packages/opencorvus/test/sota-harness-p0-p1-overhaul.test.ts`，覆盖：
   - DeepSeek / Gemini / Bedrock / OpenRouter / Anthropic 代理尾消息（`user` 与 `tool`）`<system-reminder>` 纯线层投影，确保单条 `system[0]` 与历史前缀 100% 字节恒等；
   - 动态 `capability_search` Reveal（含 `memory` 与非对话角色扩展工具）保持 `system[0]` 100% 字节恒等；
   - 同前缀热缓存 Compaction（精确复用 `system[0] + tools + projectedHead.messages` + `toolChoice: "none"`）、`apply_patch` 确定性台账提取、以及 $O(N)$ `partitionCompactionChunks` 性能与正确性；
   - `Stop` Hook 阻断（exit code 2 与 Claude Code `hookSpecificOutput` JSON）生成可见 `author: "hook"` 参与者续跑消息、第二轮带 `stop_hook_active: true` 正常收口、以及连续阻断 8 次上限保护；
   - `PostToolUseFailure` 同步诊断回传至工具失败错误消息，且钩子异常不掩盖原始工具失败；
   - `SessionLoop` 经由 `AgentLoop.runTurnCycle` 驱动完整多步循环、`SessionHarnessDriver.isBusy()` / `snapshot().busy` 在 Standby 空闲态准确返回 `false` 且 `--idle-exit` 流立即退出；
   - `TurnToolSurfaceCache` 同轮复用与修订号变化即刻失效、`providerBoundInputSchema` 缓存、`RequestBudget` 单步去重复用。
2. **回归受影响测试套件**：
   - `test/sota-harness-p0-p1-overhaul.test.ts`、`test/kv-cache-prefix-architecture.test.ts`、`test/declarative-hooks.test.ts`、`test/harness-round4-parity.test.ts`、`test/harness-p0-p1-modernization.test.ts`、`test/sota-harness-alignment.test.ts`、`test/sota-harness-deep-overhaul.test.ts`、`test/runtime/agent-loop.test.ts`、`test/session/session-inbox.test.ts`、`test/session/compaction-standby-wake.test.ts`、`test/compaction-integrity.test.ts`、`test/compaction-task-runtime.test.ts`、`test/capability/reveal-owner.test.ts`。
3. **全仓门禁检查器**：
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run check:module-topology -- --index`
   - `bun run check:package-topology`
   - `bun run check:database-migrations`
   - `bun run check:control-state-redundancy`
   - `bun run check:control-lease-owners`
   - `bun run check:architecture-index`
   - `bun run check:expert-squad-topology`
   - `bun run check:expert-squad-capabilities`
   - `bun run api:routes-check`
   - `bun run docs:check`
   - `bun run check:dead-code`
4. **端到端实测验收**：
   - 运行 `bun run --cwd packages/opencorvus check:compaction-stress`、`check:compaction-crash`、`check:permission-modes`；
   - 启动隔离 `OPENCORVUS_HOME` 真实开发模式服务（同步复制 `auth.json` 与 `models.json`，启动前分别核验 Provider 凭据、模型目录投影与实际请求模型一致），通过真实 HTTP / SSE / CLI `session` 协议与真实 Web UI 链路完成端到端实测验证，并将结果回填至本记录。

---

## 实施与实测验收结果

- **代码改动与契约同步**：
  - Wave 1–5 全部按方案落地，并在 `packages/opencorvus/src/tool/surface-resolver.ts` 补齐 `permanentToolRefsForResolvedTools(tools)` 以严格对齐 `TurnCapabilityProjectionV3` 类型；按同前缀热缓存压缩新契约（`tools.length === 0 || body.tool_choice === "none"`）同步更新了 5 处测试/脚本的本地模拟服务端判定（`test/compaction-task-runtime.test.ts`、`test/session/failed-history-replay.test.ts`、`test/session/single-agent-and-squad-recovery-stress.test.ts`、`script/compaction-crash-check.ts`、`script/compaction-runtime-crash-check.ts`）。
  - 同步更新架构事实源 [03-control.md](../../current/architecture/03-control.md) 与 [06-provider.md](../../current/architecture/06-provider.md)。
- **类型检查与正向测试验证**：
  - `bun run --cwd packages/opencorvus typecheck`：退出码 `0`（零错误）；
  - 新增聚焦正向契约测试 `test/sota-harness-p0-p1-overhaul.test.ts`：**7 pass, 0 fail（80 expect）**；
  - 全部受影响回归测试集（`kv-cache-prefix-architecture`、`declarative-hooks`、`harness-round4-parity`、`harness-p0-p1-modernization`、`sota-harness-alignment`、`sota-harness-deep-overhaul`、`runtime/agent-loop`、`session/session-inbox`、`session/compaction-standby-wake`、`session/session-event-log`、`compaction-integrity`、`compaction-task-runtime`、`session/failed-history-replay`、`session/single-agent-and-squad-recovery-stress`、`capability/reveal-owner`、`session-pending-delivery`）：**全部通过（0 fail）**。
- **全仓静态门禁检查器**：
  - `check:package-topology`、`check:database-migrations`、`check:control-state-redundancy`、`check:control-lease-owners`、`check:architecture-index`、`check:expert-squad-topology`、`check:expert-squad-capabilities`（122/122）、`api:routes-check`、`docs:check`、`check:dead-code`、`check:module-topology -- --index`：**全部通过**。
- **真实服务端端到端实测验收（隔离 `OPENCORVUS_HOME` + 真实 `bun ./src/index.ts serve` 进程 + 真实 CLI）**：
  - 验证 `/global/health` 与 `/ui/` 真实 HTML 响应（HTTP 200）；
  - 在 DeepSeek 兼容线协议（`deepseek-reasoner` / `@ai-sdk/openai-compatible`）上经由真实 `POST /session` 与 `POST /session/:id/message` 完成 5 步端到端执行：`read` 失败触发真实 `PostToolUseFailure` 子进程并将 `<hook-feedback>` 注入第 2 步、`capability_search` 动态 Reveal `apply_patch` 全程 `system[0]` 100% 字节恒等且严格单条首部 `system`、`apply_patch` 真实落盘 `e2e-verified.txt`、第 4 步触发真实 `Stop` Hook 子进程（`stop_hook_active: false` + Claude Code `hookSpecificOutput.decision = "block"`）持久化可见 `author: "hook"` 参与者消息并无缝续跑第 5 步（`stop_hook_active: true, stop_hook_block_count: 1`）正常收口；
  - 经由真实 `POST /session/:id/summarize` 触发同前缀热缓存 Compaction，线抓包验证 `tool_choice: "none"`、字节完全一致的 `system[0]` 与 Byte-0 `tools` 前缀，且确定性执行台账准确记录 `apply_patch` 产出的 `e2e-verified.txt`；
  - 经由真实 CLI `opencorvus session events <id> --idle-exit` 验证 Standby 空闲态立即输出 23 条事件并以退出码 `0` 退出，`opencorvus session rollout <id> --timeline` 正常渲染完整时间线。
- **未执行/既有外部基线说明**：
  - `check:compaction-stress` 需要显式授权真实远程 Provider 凭据消耗（`COMPACTION_STRESS_ALLOW_REAL_PROVIDER=1`），依 `AGENTS.md` 第七节未擅自消费用户外部凭据；
  - `check:compaction-crash` 全部物理进程截断、租约过期接管与检查点续聊均成功执行，但在既有 `script/compaction-crash-worker.ts:275` 命中了早于本任务（`2026-12-12-compaction-user-chronology` 变更后遗留）的旧投影顺序断言；`check:permission-modes` 在无关调度器用例 `schedule_delete` 上命中 `AutomationRunningConflictError`（`automation-service.ts:1443`），与本任务触及路径无关，未越界改动。

