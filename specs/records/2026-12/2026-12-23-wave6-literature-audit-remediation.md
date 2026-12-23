# OpenCorvus 第三轮文献对标深度审计与根因修复方案（Wave 6：流截断终态收敛 / 重放与缓存 / MCP 校验 / 无状态隐私 / 计费一致性 + 桌面与浏览器安全加固）

- **日期**：2026-12-23
- **状态**：已完成（Wave 6）
- **基线提交**：`0539eec9f`（Wave 5，本地 `main` 领先 `origin/main` 3 个本任务提交）
- **关联记录**：
  - [OpenCorvus 文献对标深度审计与全链路缺陷根因修复方案（Wave 4）](./2026-12-23-literature-audit-provider-and-cua-remediation.md)
  - [OpenCorvus 第二轮文献对标深度审计与根因修复方案（Wave 5）](./2026-12-23-wave5-literature-audit-remediation.md)

## Recall

- **用户原始要求**：
  - 「继续让astra调查文献，挖掘和修复问题」
- **验收指标**：
  1. 对两路只读 Astra Wave 6 深度审计报告（Track A：22 项已实证缺陷；Track B：5 项已实证缺陷）与主 Agent 独立安全审计（4 项浏览器/桌面边界缺陷）完成源码与运行时复核，本轮一次性根治 18 项高杠杆、无破坏性、无数据库破坏性变更的核心根因（Wave 6A 10 项 + Wave 6B 8 项）。
  2. 对共享终态判定缺陷（W6A-01）完成横跨 Session / Task / Mission / Subagent / Scheduler 全部 10 个生产入口的横向审计与单一事实源收敛。
  3. 为每项修复补充聚焦正向契约测试（零负向测试、零 UI 自动化测试），同步更新过期的架构文档（`security-permission.md`、`04-extensions.md`）。
  4. 全部受影响隔离测试套件、全部静态/拓扑/文档/路由门禁、`packages/opencorvus` 类型检查（本任务改动文件 0 报错）及真实隔离沙箱 Chromium（含 WebSocket SSRF 拦截）与 Windows 桌面 CUA 回归全部通过。
  5. 仅提交本任务精确文件，完整保留共享工作区无关并行任务改动，执行拉取与推送（若 `pre-push` 仍被外部未提交文件 `src/worktree/owners.ts` 阻塞，严禁 `--no-verify` 或触碰并行文件，如实记录阻塞）。
- **硬约束**：
  - 先落盘本规格并索引至 `specs/README.md`，再修改代码；实施严格以落盘方案为准。
  - 修复真实根因；单一事实源；禁止后备路径（fallback）、旧协议兼容层、影子状态、负向测试、UI 自动化测试及数据库重建；不触碰并行任务脏文件。
  - 所有大语言模型（Large Language Model, LLM）交互保持流式；凭据与密钥不得写入日志、规格或提交；不得关闭或重启用户进程/窗口。
- **已读资料与权威文献**：
  - Anthropic Prompt Caching（4 断点上限与 TTL 规则）、Amazon Bedrock Converse 显式缓存矩阵与签名推理前缀不变性、OpenAI Responses/Structured Outputs 严格模式与 `response.completed` 流终结契约、xAI Responses 与 Google Gemini Interactions `store: false` 无状态契约及 `total_tool_use_tokens` 计费定义。
  - AgentDojo、CaMeL（arXiv:2503.18813）、OWASP Model Context Protocol（MCP）Top 10 与 MCP 2025-11-25 规范。
  - OWASP Server-Side Request Forgery（SSRF，服务端请求伪造）与 WebSocket Security（CSWSH）、Playwright `BrowserContext.routeWebSocket`、OSWorld-Verified、UI-TARS-2、Visual Atomicity（arXiv:2604.18860）与 Stop Means Stop（arXiv:2607.14166）。
  - 独立复核 20 余个核心源码文件及已安装 `@ai-sdk/{openai,anthropic,amazon-bedrock,google,xai}` 与 `playwright-core` 实证运行行为。
- **委托反馈（两路并行只读 `codex exec -m gpt-6.3-astra -s read-only` 审计）**：
  - Track A（`astra-wave6-track-a-report.md`）：22 项实证缺陷（含 5 项 Wave 5 登记项实证）并排除 30 项误报。
  - Track B（`astra-wave6-track-b-report.md`）：5 项实证正确性/文档缺陷并排除 32 项误报；另由主 Agent 直接完成浏览器 WebSocket SSRF、扩展附着超时清理、上传自保护与桌面 `app_allowlist` 路径绕过四项安全面核验。

---

## 一、问题深度与影响面分析

### 1.1 Wave 6A — 流终态收敛、重放与缓存、MCP 校验、Schema、无状态隐私与计费一致性（10 项）

| 编号 | 级别 | 现象与根因 | 影响面与目标文件 | 根因修复方案 |
| :--- | :--- | :--- | :--- | :--- |
| **W6A-01** | **P1** | OpenAI Chat/Responses、Anthropic Messages 与 Gemini GenerateContent 在未发送完成帧即正常关闭连接时，AI SDK v7 发射 `finishReason: "interrupted"` 而无错误块。`processor.ts` 直接将其落盘并推进 Phase 2 本地工具批次；`reply-boundary.ts` 仅排除 `finish = "error"`，导致被截断流横跨 Session/Task/Mission/Subagent/Scheduler 全部 10 个生产入口被误判为成功回复。 | `packages/opencorvus/src/session/processor.ts`、`packages/opencorvus/src/session/reply-boundary.ts`、`packages/opencorvus/src/provider/error.ts` | (1) 在 `processor.ts` 流的 `withLLMActivity` 边界检测 `stepFinishReason === "interrupted"` 或缺失完成事件（在非正常主动退出路径下），抛出类型化 `StreamProviderError(code: "stream_interrupted")`（由 `ProviderError.parseStreamError` 识别为未输出时可重试、已输出时终态失败），并严禁 Phase 2 对 `interrupted`/报错轮次派发 `pendingBatchToolCalls`；(2) 在 `reply-boundary.ts` 的 SQL 谓词 `completedReplyPredicateSql` 与内存谓词 `isCompletedReplyToUserMessage` 同步排除 `finish = "interrupted"`。 |
| **W6A-02** | P2 | `collectLLMText()` 在 `withLLMActivity()` 返回并已发射 `{ type: "terminal", outcome: "done" }` 后才检查 `finish !== "stop"`，导致未完成文本生成在活动账本中记录为 `done` 却向上抛错。 | `packages/opencorvus/src/llm/activity.ts` | 将 `finish !== "stop"` 校验移入 `withLLMActivity` 尝试回调内部，使未完成文本生成在单一活动生命周期内发出 `outcome: "failed"` 终态事件并保留原 `incompleteError` 契约。 |
| **W6A-03** | P1 | 压缩检查点（Compaction Checkpoint）替换前置历史后，`Message.toModelMessages()` 仍将压缩前保留的 Bedrock 签名推理块（`reasoningContent.reasoningText.signature`）原样重放，违反 Bedrock Converse 签名推理要求前置历史逐字节一致的契约。 | `packages/opencorvus/src/session/message.ts` | 在 `Message.toModelMessages` 按时间序跟踪已出现的有效压缩检查点 `compactionCheckpointID`；当目标为 `bedrock-converse` 且助手消息创建于检查点之前（`msg.info.id < compactionCheckpointID`）时，停止重放其压缩前签名推理块，同时完整保留未压缩对话与压缩后新建轮次的签名推理块。 |
| **W6A-05** | P2 | `loop-turn.ts` 使用标签 `turn-instructions` 注入每轮附加指令，但 `prompt-assembler.ts` 的 `VOLATILE_SYSTEM_LABELS` 未收录该标签，导致每轮变化指令混入 `system[0]` 击穿整个提示词缓存前缀。 | `packages/opencorvus/src/session/prompt-assembler.ts` | 将 `"turn-instructions"` 加入 `VOLATILE_SYSTEM_LABELS`，使每轮变化指令稳定路由至易变系统尾块，保持 `system[0]` 字节不变。 |
| **W6A-06 / W6A-07** | P1/P2 | (1) `applyCaching()` 未统计消息或内容分片上已存在的缓存标记，叠加后可超出 Anthropic/Bedrock 的 4 断点上限；(2) `/anthropic\|claude\|nova/` 宽泛正则对 AWS 显式缓存表外的 `claude-v2` 与 `nova-premier` 发射 `cachePoint`。 | `packages/opencorvus/src/provider/protocol-resolver.ts`、`packages/opencorvus/src/provider/transform-messages.ts` | (1) 在 `protocol-resolver.ts` 精确定义 `supportsExplicitPromptCaching`（Bedrock 仅纳入 Claude 3.5/3.7/4+ 与 Nova Pro/Lite/Micro/2-Lite）；(2) 在 `applyCaching` 预先统计已有消息/分片缓存标记并严格以 `4 - existingCount` 封顶，避免重复标记或超限。 |
| **W6A-10** | P1 | MCP 工具绑定中，`inputSchemaForMcpTool()` 无条件覆写 `additionalProperties: false` 破坏开放字典契约；且 `convertMcpTool` 与 `scopedToolFromDefinition` 构造 `jsonSchema(schema)` 时未挂载本地校验器，导致非法类型与缺失必填字段绕过本地校验。 | `packages/opencorvus/src/mcp/tool-binding.ts`、`packages/opencorvus/src/mcp/scoped-tools.ts` | 保留 MCP 原始显式 `additionalProperties`（仅未声明时默认 `false`），并抽取共享 `validatedMcpInputSchema()`（按 `$schema` 方言编译并缓存 Ajv 校验器）供项目与作用域 MCP 工具共用。 |
| **W6A-13 / W6A-15** | P1 | (1) OpenAI 严格模式规范化未折叠可表示的多约束 `allOf`（如 `{ type: "integer", allOf: [{ minimum: 1 }, { maximum: 4 }] }`）；(2) 根联合搬移或拍平时仅重写精确 `#`，导致指向分支的后代指针 `#/anyOf/0` 成为悬空引用。 | `packages/opencorvus/src/provider/schema.ts`、`packages/opencorvus/src/provider/transform-schema.ts` | (1) 在 `normalizeOpenAIStrictToolSchema` 合并可表示的 `allOf` 标量/对象约束；(2) 在 `strictRootUnionEnvelope` 与 `flattenRootObjectUnionSchema` 识别并重基 `#/anyOf/...` 与 `#/oneOf/...` 后代指针至 `$defs` 对应目标，确保 Ajv 与目标 Provider 均可解析。 |
| **W6A-18** | P1 | `sdkKey()` 缺少 `@ai-sdk/xai -> "xai"` 映射，且 `options()`/`smallOptions()` 显式排除 xAI、同时未对 Gemini Interactions 设置 `store: false`，导致两者保留远端默认存储。 | `packages/opencorvus/src/provider/transform-options.ts` | 在 `sdkKey()` 补齐 `@ai-sdk/xai` -> `"xai"`；在 `options()` 与 `smallOptions()` 统一为所有 Responses（含 xAI）与 `google-interactions` 启用 `store: false`（同时保留 xAI 原生项 ID 与 SDK 自管加密推理项）。 |
| **W6A-19 / W6A-20** | P1/P2 | (1) Gemini Interactions 适配器在 `usage.raw.total_tool_use_tokens` 报告工具提示令牌，但未计入归一化输入与总数，低估令牌与费用；(2) Anthropic 迭代级 1 小时缓存写位于 `providerMetadata.anthropic.iterations[]`（含 `advisor` 排除）及 Bedrock `cacheDetails[]`，原逻辑仅查 `anthropic.usage.iterations`。 | `packages/opencorvus/src/session/usage-cost.ts` | 在 `getUsage()` 中：(1) 对 `google-interactions` 核对并计入 `raw.total_tool_use_tokens`；(2) 统一读取 `anthropic.iterations`（跳过 `advisor`）、原始 snake_case `cache_creation` 与 Bedrock `cacheDetails` 的 `1h` 写入分项。 |
| **W6A-21 / W6A-22** | P1/P2 | (1) `mergeModelCost()` 将缺失的 `cache_read`/`cache_write` 价格静默填 0 且标 `available: true`，导致 Bedrock Nova 缓存写被错标为 `$0 priced`；(2) 负数/非有限值或子项超过父项的异常用量仍输出自相矛盾的 `priced` 回执。 | `packages/opencorvus/src/provider/model-schema.ts`、`packages/opencorvus/src/provider/provider-declarations.ts`、`packages/opencorvus/src/session/usage-cost.ts` | (1) 在 `cost` 中区分“显式配置为 0”与“缺失未定价”（`cacheReadAvailable` / `cacheWriteAvailable`），消耗未定价缓存分项时标为 `unpriced`；(2) 在 `getUsage()` 校验各分项非负有限及父子守恒，非法用量标记 `billing: undefined` 且不破坏合法回复。 |

### 1.2 Wave 6B — Computer Use 观测与回执一致性、能力统一、浏览器 WebSocket SSRF、扩展防孤儿、上传自保护与架构文档同步（8 项）

| 编号 | 级别 | 现象与根因 | 影响面与目标文件 | 根因修复方案 |
| :--- | :--- | :--- | :--- | :--- |
| **W6B-01** | **P1** | `ComputerUseService.act()` 在 `return_observe === "screenshot"` 且最终截屏失败时，经 `readback?.attachment ?? lastActionCapture?.attachment` 复用同批次早先的中间截图，导致原生 CUA 结果校验误接受过期画面。 | `packages/opencorvus/src/computer-use/service.ts` | 当 `params.return_observe === "screenshot"` 时，顶层 `effectiveAttachment` 与 `effectiveScreenshot` 仅来自最终成功的 `readback`；中间截图仍保留于对应 `completed_actions` 记录；非 `"screenshot"` 观测模式维持既有显式截图附件契约。 |
| **W6B-02** | **P1** | 批次末尾显式 `screenshot` 动作延迟复用到 `return_observe === "screenshot"` 读回；当该读回失败时仅写入 `postObserveError` 而未设置 `failed`，返回 `ok: true`、`completedCount: 0` 的自相矛盾成功回执。 | `packages/opencorvus/src/computer-use/service.ts` | 显式记录 `deferredTerminalScreenshotIndex`；共享读回失败或被中止时，将其记为该动作索引的 `failed_action`（`ok: false`），同时保留普通输入动作后可选读回失败的独立 `observe_error` 语义。 |
| **W6B-03** | P2 | 通用 `computer_act` 的桌面级（`scope: "desktop"`）指针动作在省略 `delivery_mode` 时由 `backend.ts` 落入 `Background`，显式传 `background` 也未报错，与原生映射和已发布前台契约不一致。 | `packages/opencorvus/src/computer-use/protocol.ts`、`packages/opencorvus/src/computer-use/backend.ts` | 在 `validateDelivery()` 拒绝显式 `scope === "desktop" && delivery_mode === "background"`（返回 `COMPUTER_BACKGROUND_UNAVAILABLE` + `required_delivery_mode: "foreground"`）；在 `backend.ts` 将 `scope === "desktop"` 省略 `delivery_mode` 统一解析为 `Foreground`。 |
| **W6B-04** | P2 | 窗口级 `move` 在原生路径返回 `COMPUTER_UNSUPPORTED_ACTION`，但通用 `computer_act` 直接放行派发，双路径能力契约分裂。 | `packages/opencorvus/src/computer-use/protocol.ts`、`packages/opencorvus/src/computer-use/service.ts` | 将 `action.kind === "move" && action.scope === "window"` 的不支持校验统一上移至共享 `validateDelivery()`，并在 `service.ts` 派发前统一调用，双入口共享单一事实源。 |
| **W6B-05** | P2 | 现状架构文档 `security-permission.md` 与 `04-extensions.md` 仍将 `browser_eval` 描述为可只读（`network_read`），滞后于 Wave 4 B-01 已落地的始终 `external_effect` + 逐次审批 + 快照失效契约。 | `specs/current/architecture/security-permission.md`、`specs/current/architecture/04-extensions.md` | 同步更新两份现状架构文档，以 `security-permission.md` 为权威分类说明并与实际实现保持一致。 |
| **W6B-06** | **P1** | 浏览器网络策略仅覆盖 HTTP/HTTPS 请求与 3xx 重定向，未覆盖页面发起的 `ws://` / `wss://` WebSocket 连接，恶意页面可通过 `new WebSocket("ws://127.0.0.1:...")` 绕过 `allow_private_network: false`。 | `packages/opencorvus/src/browser-use/security.ts`、`packages/opencorvus/src/browser-use/worker-entry.tabs.ts` | 新增 `assertBrowserWebSocketAllowed()`（将 `ws:`/`wss:` 规范化为 `http:`/`https:` 复用单源策略），并在 `installContextNetworkPolicy()` 安装 `routeWebSocket("**/*", ...)`：违规目标直接 `ws.close({ code: 1008 })`（零发包），合法目标透传 `ws.connectToServer()`。 |
| **W6B-07** | **P1** | (1) 扩展 `PhysicalTabPool.acquire` 中 `debugger.attach` 位于 `try/catch` 之外，超时或中途失败可能遗留孤儿 `chrome.debugger` 附着（W5B-14）；(2) `browser_act` `upload` 仅校验绝对路径，未禁止通过绝对路径或符号链接外泄 OpenCorvus 自身凭据库（`auth.json`、`relay-auth.json`、`opencorvus.db`）。 | `packages/opencorvus/src/browser-use/extension-cdp.ts`、`packages/opencorvus/src/browser-use/service.ts` | (1) 将 `debugger.attach` 纳入补偿 `try/catch`，异常或超时统一发送 `debugger.detach`；(2) 在 `service.ts` 对 `upload` 路径解析真实规范路径（`realpath`），硬性拒绝位于 `Global.Path.data` 下的 OpenCorvus 自有凭据/状态文件。 |
| **W6B-08** | **P1** | `computer-use/safety.ts` 的 `app_allowlist` 使用全路径子串 `.includes(token)` 匹配，使 `C:\evil\notepad\powershell.exe` 绕过 `app_allowlist: ["notepad"]`。 | `packages/opencorvus/src/computer-use/safety.ts` | `app_allowlist` 提取路径末尾可执行文件名（basename）进行精确/词干比对，不再被父目录名绕过；`app_denylist` 继续同时检查全路径与 basename 保持最严格拦截。 |

### 1.3 登记至 Wave 7+ 的深层跨模块架构项（不混入本波次）

- **Track A**：`W6A-04`（含物理模型与重放域持久化的数据库迁移）、`W6A-08 / W6A-09`（跨 6 协议压缩工具表感知与 OpenRouter 内容块级重序列化）、`W6A-11 / W6A-12`（跨会话输入管线的 MCP 统一信任模型与多角色提示词原语）、`W6A-14`（严格模式开放字典双向键值数组编译器）、`W6A-16 / W6A-17`（上游 `@ai-sdk/google` Interactions 命名强制工具模式与 Claude 5.x 强制工具能力目录）。
- **Track B**：`W5B-04 / W5B-05 / W5B-06`（跨审批边界的文档/窗口不可变目标冻结与多会话物理标签租约）、`W5B-12`（Chromium 原生 CDP `WebMCP` 域）、`W5B-16`（多屏混合 DPI 权威坐标变换与真实多屏验收）。

---

## 二、验证计划

1. **聚焦正向契约测试（`packages/opencorvus/script/run-tests.ts` 隔离运行）**：
   - `test/session/streaming-text-prefix.test.ts`、`test/session/provider-usage-normalization.test.ts`、`test/llm/activity.test.ts`（W6A-01 流截断 `interrupted` 不满足完成谓词、W6A-02 `collectLLMText` 失败发射 `failed` 终态、W6A-19/20/21/22 用量与计费完整性）
   - `test/provider/protocol-resolution.test.ts`、`test/provider/protocol-wire.test.ts`、`test/provider-tool-structural-union.test.ts`、`test/provider-error-redaction.test.ts`（W6A-03 Bedrock 压缩后签名推理清理、W6A-05 `turn-instructions` 前缀稳定、W6A-06/07 缓存断点上限与精确 Bedrock 模型门控、W6A-13/15 严格 `allOf` 折叠与 `#/anyOf/0` 重基、W6A-18 xAI/Gemini Interactions `store: false`）
   - `test/mcp/` 相关工具绑定与作用域工具测试（W6A-10 MCP 开放字典保留与 Ajv 规范校验）
   - `test/browser-use/browser-use-contract.test.ts`、`test/browser-use/browser-extension-relay.test.ts`、`test/browser-use/worker-lifecycle.test.ts`（W6B-06 WebSocket SSRF 策略、W6B-07 扩展 `debugger.attach` 超时补偿 `detach` 与上传自身凭据自保护）
   - `test/computer-use/computer-use-contract.test.ts`、`test/computer-use/driver-payload.test.ts`、`test/computer-use/native-action-mapping.test.ts`（W6B-01/02 截屏失败不复用旧图且报告 `ok: false`、W6B-03/04 桌面指针前台契约与窗口级 `move` 统一拒绝、W6B-08 `app_allowlist` 路径 basename 匹配）
2. **静态与架构门禁**：`check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:package-topology`、`check:architecture-index`、`check:module-topology`、`docs:check`、`api:routes-check` 与 `packages/opencorvus` 类型检查（本任务文件 0 报错）。
3. **真实隔离运行验证**：使用真实隔离沙箱 Chromium 验证 `ws://127.0.0.1:<secretPort>` 私网 WebSocket 被 `routeWebSocket` 零发包阻断、白名单 WebSocket 正常双向通信，以及 HTTP 302 重定向拦截与 Windows 11 原生 CUA 健康回归。

---

## 三、实施与验证记录

### 3.1 实施范围（18 项计划根因 + 回归发现的 1 项 Wave 1 活动时钟根因 + SDK OpenAPI 同步）

- **Wave 6A（16 个核心源码文件 + 2 个 SDK 产物同步）**：
  - `W6A-01`：`packages/opencorvus/src/session/processor.ts`、`packages/opencorvus/src/session/reply-boundary.ts`、`packages/opencorvus/src/provider/error.ts` — 拒绝将 `interrupted` 或缺失完成帧的流视作成功完成，抛出可识别 `stream_interrupted` 并阻止 Phase 2 工具批次推进；SQL 与内存回复边界同步排除 `interrupted`。
  - `W6A-02` + **回归发现的 Wave 1 活动时钟修复**：`packages/opencorvus/src/llm/activity.ts` — `collectLLMText()` 将 `finish !== "stop"` 校验移入 `withLLMActivity` 回调内确保发射 `outcome: "failed"`；同时修复 `withLLMActivity()` 在传入 `ctx.protocol` 时无条件将显式自定义 `policy.idleMs`（如 `EngineConfig.activity.session_llm_idle_ms`）抬高至默认 900s 传输分片超时的根因，现保留调用方显式 `idleMs`（仅在未自定义或显式配置 `chunkTimeout`/`timeout` 时采用传输超时）。
  - `W6A-03`：`packages/opencorvus/src/session/message.ts` — `Message.toModelMessages()` 跟踪有效压缩检查点，针对 `bedrock-converse` 停止重放压缩前历史轮次的过期签名推理块，同时保留未压缩对话与压缩后新建轮次的签名推理块。
  - `W6A-05`：`packages/opencorvus/src/session/prompt-assembler.ts` — 将 `"turn-instructions"` 纳入 `VOLATILE_SYSTEM_LABELS`，避免击穿稳定 `system[0]` 提示词缓存前缀。
  - `W6A-06 / W6A-07`：`packages/opencorvus/src/provider/protocol-resolver.ts`、`packages/opencorvus/src/provider/transform-messages.ts` — 精确化 `supportsExplicitPromptCaching`（Bedrock 涵盖 Claude 3.5/3.7/4+ 含 `claude-(sonnet|opus|haiku)-4+` 及 Nova Pro/Lite/Micro/2-Lite，排除 `claude-v2` 与 `nova-premier`），`applyCaching` 统计已有消息/分片缓存标记并严格以 4 断点封顶。
  - `W6A-10`：`packages/opencorvus/src/mcp/tool-binding.ts`、`packages/opencorvus/src/mcp/scoped-tools.ts` — 保留 MCP 原始显式 `additionalProperties`，统一由 `validatedMcpInputSchema()` 挂载 Ajv 校验器。
  - `W6A-13 / W6A-15`：`packages/opencorvus/src/provider/schema.ts`、`packages/opencorvus/src/provider/transform-schema.ts` — OpenAI 严格模式折叠可表示 `allOf` 约束，严格根联合包裹与拍平均正确重写 `#/anyOf/...` 与 `#/oneOf/...` 后代引用至 `$defs`。
  - `W6A-18`：`packages/opencorvus/src/provider/transform-options.ts` — `sdkKey()` 补齐 `@ai-sdk/xai -> "xai"`，`options()`/`smallOptions()` 为全部 Responses（含 xAI）与 `google-interactions` 统一设置 `store: false`。
  - `W6A-19 / W6A-20 / W6A-21 / W6A-22`：`packages/opencorvus/src/provider/model-schema.ts`、`packages/opencorvus/src/provider/provider-declarations.ts`、`packages/opencorvus/src/session/usage-cost.ts` 及同步生成的 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/types.gen.ts` — 计入 Gemini Interactions `total_tool_use_tokens`、读取 Anthropic `iterations[]`（跳过 `advisor`）与 Bedrock `cacheDetails[]`、区分显式 0 价与未定价缓存分项（`cacheReadAvailable`/`cacheWriteAvailable`）、对负数/非有限或父子不守恒用量标 `billing: undefined`。
- **Wave 6B（8 个核心源码文件 + 2 份现状架构文档）**：
  - `W6B-01 / W6B-02`：`packages/opencorvus/src/computer-use/service.ts` — `return_observe === "screenshot"` 读回失败绝不复用早先中间截图；末尾延迟 `screenshot` 动作失败时标记 `ok: false` 与 `failed_action`。
  - `W6B-03 / W6B-04`：`packages/opencorvus/src/computer-use/protocol.ts`、`packages/opencorvus/src/computer-use/backend.ts`、`packages/opencorvus/src/computer-use/service.ts` — 移除 `DeliveryModeSchema` 强制 `.default("background")` 以保留省略语义，共享 `validateDelivery()` 统一拒绝显式 `scope: "desktop" + delivery_mode: "background"` 与窗口级 `move`，`backend.ts` 统一将 `scope: "desktop"` 省略 `delivery_mode` 映射为 `Foreground`。
  - `W6B-05`：`specs/current/architecture/security-permission.md`、`specs/current/architecture/04-extensions.md` — 同步 `browser_eval` 始终为 `external_effect`、逐次审批（`grant_pattern: null`）与快照失效契约。
  - `W6B-06`：`packages/opencorvus/src/browser-use/security.ts`、`packages/opencorvus/src/browser-use/worker-entry.tabs.ts` — 新增 `assertBrowserWebSocketAllowed()` 并在上下文网络策略安装 `routeWebSocket("**/*", ...)`，违规 WebSocket 连接直接以 `code: 1008` 零发包关闭，合规目标经 `connectToServer()` 透传。
  - `W6B-07`：`packages/opencorvus/src/browser-use/extension-cdp.ts`、`packages/opencorvus/src/browser-use/service.ts` — 将 `debugger.attach` 纳入补偿 `try/catch` 防止超时遗留孤儿附着；`upload` 经 `fs.realpath` 拒绝上传 `Global.Path.data` 下 OpenCorvus 自有凭据与状态文件。
  - `W6B-08`：`packages/opencorvus/src/computer-use/safety.ts` — `app_allowlist` 改为可执行文件 basename 精确/词干比对，杜绝父目录名绕过。

### 3.2 验证结果

1. **23 个受影响隔离测试套件（`packages/opencorvus/script/run-tests.ts`）全部通过（23/23 PASS）**：
   - `test/llm/activity.test.ts`（36/36 pass，含 `collectLLMText` 失败终态、回复边界拒收 `interrupted` 及 `withLLMActivity` 显式 `idleMs` 保留）
   - `test/session/streaming-text-prefix.test.ts`、`test/session/provider-usage-normalization.test.ts`、`test/session/processor-llm-activity-retry.test.ts`（6/6）、`test/session/processor-midstream-resume.test.ts`（6/6）、`test/session/processor-producer-boundary.test.ts`（30/30）、`test/session/processor-retry-diagnostics.test.ts`（2/2）、`test/session/compaction-single-step.test.ts`（46/46）、`test/session/side-chat-compaction-boundary.test.ts`（14/14）、`test/session/completed-failure-write.test.ts`（4/4）
   - `test/provider/protocol-resolution.test.ts`（36/36）、`test/provider/protocol-wire.test.ts`（30/30）、`test/provider-tool-structural-union.test.ts`（18/18）、`test/provider-error-redaction.test.ts`（7/7）
   - `test/mcp/tool-input-validation.test.ts`（1/1，新增）、`test/mcp/scoped-connection-owner-recovery.test.ts`
   - `test/browser-use/browser-use-contract.test.ts`、`test/browser-use/browser-extension-relay.test.ts`（5/5）、`test/browser-use/worker-lifecycle.test.ts`
   - `test/computer-use/computer-use-contract.test.ts`（43/43）、`test/computer-use/driver-payload.test.ts`（8/8）、`test/computer-use/native-action-mapping.test.ts`（4/4）、`test/computer-use/observation-contract.test.ts`
2. **全部 8 项静态/拓扑/架构/文档/路由门禁 + SDK 构建与类型检查全部通过**：
   - `check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`（OCV2 v25）、`check:package-topology`（10 packages, 0 cycles）、`check:architecture-index`（21 docs live）、`check:module-topology`（0 static cycles, 0 dynamic cycles）、`docs:check`（471 ops, 28 groups）、`api:routes-check`（7 rules, 68 files, 14 streams）、`packages/sdk/js build` + `typecheck` 均以 exit 0 通过。
   - `packages/opencorvus` 类型检查：本任务改动文件 **0 报错**（全包唯一报错仍为无关并行任务未提交文件 `src/worktree/owners.ts(59,41)` `TS2694`）。
3. **真实隔离沙箱 Chromium 与 Windows 11 原生 CUA 端到端验证通过（`ALL_WAVE6_LIVE_CHECKS_PASSED`）**：
   - 在完全隔离的 `OPENCORVUS_TEST_PROCESS_ROOT` / `OPENCORVUS_TEST_HOME` / `LOCALAPPDATA` / `APPDATA` 环境下，真实 Chromium 经 `BrowserRuntimeHost` + `BrowserUseService` 实证：
     - 私网 `new WebSocket("ws://127.0.0.1:<secretPort>/ws")` 被 `routeWebSocket` 以 `CLOSED:1008` 拦截且 `wsSecretHits === 0`；
     - 白名单 `new WebSocket("ws://127.0.0.1:<allowedPort>/ws")` 双向通信成功返回 `echo:ping`；
     - 页面内 `fetch("/redir")`（`BLOCKED:TypeError`）与顶层 302 导航（`navOk: false`）均保持 `httpSecretHits === 0`；
     - 上传隔离数据目录内 `auth.json` 被硬性拦截并返回 `BROWSER_ACTION_FAILED` / `protected_opencorvus_file`；
     - Windows 11 真实 `@trycua/cua-driver` `healthReport()` 与 `listWindows({ onScreenOnly: true })`（12 个可见窗口）正常返回。
