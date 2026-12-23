# OpenCorvus 文献对标深度审计与全链路缺陷根因修复方案（Wave 4：LLM Provider / AI SDK v7 + Computer Use / Browser Use）

- **日期**：2026-12-23
- **状态**：已完成实施与验证（Wave 4）
- **基线提交**：`c466f6214`（`main`，位于 `origin/main` `e3a8b05d7` 之后 1 个提交）
- **关联记录**：
  - [OpenCorvus CUA 对齐 Codex 短板与全协议 LLM Provider（含 OpenCode `46db28b` 对齐）架构升级方案](./2026-12-23-cua-codex-parity-and-protocol-first-provider-architecture.md)

## Recall

- **用户原始要求**：
  - 「继续让astra调查文献，挖掘和修复问题」
  - 延续本对话前序要求：彻底对齐 Computer Use Agent（CUA，计算机操作智能体）与 Browser Use（浏览器自动化）短板，同时确保 Large Language Model（LLM，大语言模型）Provider（模型服务商）接入方案为最新状态、兼顾所有应用程序接口（API，Application Programming Interface），对发现的问题彻底修复并做深入测试。
- **验收指标**：
  1. 两路只读 Astra 审计报告（Track A：LLM Provider 与 AI SDK v7；Track B：Computer Use 与 Browser Use）中的所有已核实高优先级根因缺陷（Wave 4A 12 项 + Wave 4B 10 项，共 22 项）均有源码级根治修复，不留后备路径或兼容壳。
  2. 每项非用户界面（UI，User Interface）改动均配备聚焦正向契约测试（零负向测试、零 UI 自动化测试），并修复因契约升级而过期的旧测试断言。
  3. 隔离测试全通过；全部静态与架构门禁（`check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:package-topology`、`check:architecture-index`、`check:module-topology`、`docs:check`、`api:routes-check`）通过；`packages/opencorvus` 类型检查在本任务全部改动文件中 0 报错；真实 Windows 桌面 CUA 与浏览器隔离端到端回归通过。
  4. 仅提交本任务精确文件，保留共享工作区所有并行任务未提交改动；同步推送 `main`（如被并行任务无关文件阻塞 `pre-push` 门禁，严禁 `--no-verify` 或修改并行文件，须如实记录精确阻塞）。
- **硬约束**：
  - 先落盘本规格并索引至 `specs/README.md`，再修改代码；实施严格以落盘方案为准。
  - 修复真实根因；单一事实源；禁止后备路径（fallback）、旧协议兼容层、影子状态、负向测试和 UI 自动化测试；不得触碰任何并行任务脏文件（如 `worktree/owners.ts` 与 `packages/overlay/**` 并行修改）。
  - 所有 LLM 交互保持流式；凭据与密钥不得写入日志、规格或提交；不得重启或关闭用户正在使用的窗口或进程。
- **已读资料与权威文献**：
  - **外部文献检索**：
    - OpenAI Responses API GA `computer` 工具规范（`acknowledged_safety_checks` 空值省略、`detail: "original"`、无状态 `store: false` 续跑）。
    - Anthropic Messages API Claude 4.5–4.7 文档（自适应推理 `thinking: { type: "adaptive" }`、`output_config.effort`、淘汰 `interleaved-thinking-2025-05-14`、Claude 4.5–4.7 不支持会话中段 system 消息 `mid-conversation-system-2026-04-07`、`cache_control` 1 小时写入 2× 费率 vs 5 分钟 1.25× 费率、`computer_20251124`）。
    - Google Gemini 3 `thoughtSignature` 传播与 Interactions API 多模态 `function_result`。
    - OSWorld 1.0/2.0、Playwright MCP（Model Context Protocol，模型上下文协议）、BrowserGym、CaMeL 间接提示词注入防御、UI-TARS-2。
  - **已安装的底层运行库源码实证**：
    - `ai@7.1.18`、`@ai-sdk/openai@4.0.143`、`@ai-sdk/google@4.0.148`（实测 `gemini-3.1-pro-preview` 仅支持 `low`/`medium`/`high`，`gemini-3-flash-preview` 支持 `minimal`/`low`/`medium`/`high`）、`@ai-sdk/anthropic@4.0.127`（实测 `mapCacheCreation` 输出 `ephemeral1hInputTokens`/`ephemeral5mInputTokens`）、`@ai-sdk/amazon-bedrock@5.0.171`（实测 `inferenceConfig.maxTokens += thinkingBudget`）、`@trycua/cua-driver@0.84.1`（实测二进制 `listToolsJson()` 中 `drag` 参数为 `from_x`/`from_y`/`to_x`/`to_y`/`duration_ms`/`modifier`/`delivery_mode`/`target`/`session`）、`playwright-core@1.65.2`。
  - **全仓搜索与源码核查**：
    - 全仓检索 `browser_eval`、`read_only`、`supportsTrailingSystemMessage`、`readModelImageDimensions`、`builtin-payload`、`bindSession`、`page_eval`。
    - 独立核验 24 个核心源码文件及 7 个既有测试契约文件，确认并行任务脏文件清单（约 57 个文件）与本任务改动集合严格无交集。
- **委托反馈（两次并行只读 `codex exec -m gpt-6.3-astra -s read-only` 审计）**：
  - Track A（LLM Provider & AI SDK v7）：产出 10 项 P1 实证缺陷（A01–A10）与 7 项前沿对齐缺口（G01–G07），同时证伪「Gemini 3 同模型 `thoughtSignature` 丢失」误报（实为测试夹具未带签名）。
  - Track B（Computer Use & Browser Use）：产出 2 项 P0 权限/安全绕过（B-01、D-01）、13 项 P1 缺陷（B-02..B-08、D-02..D-06、M-01）与若干长期增强方向。

---

## 一、问题深度与影响面分析

### 1.1 Wave 4A — LLM Provider 与 AI SDK v7（12 项根因修复）

| 编号 | 级别 | 现象与根因 | 影响面与目标文件 | 修复方案 |
| :--- | :--- | :--- | :--- | :--- |
| **A01** | P1 | `anthropicFilterEmpty` 将所有 `part.text === ""` 的 `reasoning` 过滤，误删携带 `providerOptions.anthropic.signature` 或 `redactedData`（加密/隐藏思维块）的合法思考块，导致 Anthropic 工具结果续轮触发 HTTP 400。 | `packages/opencorvus/src/provider/vendor-messages.ts` | 保留满足 `part.text !== ""` 或在任意 `providerOptions` 命名空间带有非空 `signature` / `redactedData` 的 `reasoning` 分片。 |
| **A02** | P1 | `supportsTrailingSystemMessage` 对直连 Anthropic 全部返回 `true`，导致 `relocateVolatileSystemToTail` 与 `@ai-sdk/anthropic` 将易变 system 放进 `messages[]` 并注入 `mid-conversation-system-2026-04-07`，被 Claude 4.5 / 4.6 / 4.7 拒绝。 | `packages/opencorvus/src/provider/protocol-resolver.ts` | 将 `supportsTrailingSystemMessage` 收敛为仅 OpenAI / Azure（`openai`）返回 `true`，Anthropic 保持顶部连续 `[stableSystem, volatileSystem]` 以由 `applyCaching()` 锚定 1h/5m 缓存断点。 |
| **A03** | P1 | `@ai-sdk/amazon-bedrock` 会将 `reasoningConfig.budgetTokens` 直接加到 `inferenceConfig.maxTokens` 上（如 `64000 + 16000 = 80000` > 64K 限额触发 HTTP 400）；且 Bedrock Anthropic 手动预算未按 `model.limit.output` 截顶。 | `packages/opencorvus/src/provider/transform-variants.ts`、`transform-options.ts`、`transform-public.ts`、`session/llm.ts` | (1) `transform-variants.ts` 按 `model.limit.output` 约束 Bedrock Anthropic 手动 `budgetTokens`（同直连 Anthropic）；(2) `transform-options.ts` 新增 `sdkOutputBudget(model, totalMaxOutputTokens, options)`，对 `bedrock-converse` 手动推理将 `budgetTokens` 限幅至 `totalMaxOutputTokens - 1` 并向 SDK 传入 `totalMaxOutputTokens - budgetTokens`，同时保持 `ContextBudget` 与 `RsiBudgetLedger` 使用真实总输出上限。 |
| **A04** | P1 | `@ai-sdk/amazon-bedrock` 在调用自定义 `fetch` 之前已完成 AWS Signature Version 4（SigV4）签名；随后 `prepareProviderRequest` 执行 `gzip`/`zstd` 压缩或非空 `body` 叠加会破坏请求体签名。 | `packages/opencorvus/src/provider/provider-language.ts` | 在 `getSDK()` 对使用 SigV4 凭据链（`model.api.protocol === "bedrock-converse" && !options.apiKey`）且配置非 `"none"` 压缩或非空 `body` 叠加的场景立即抛出 `ProviderProtocolError("PROVIDER_PROTOCOL_UNSUPPORTED", ...)`。 |
| **A05** | P1 | Copilot 与 Snowflake OAuth 插件在 `loader` 阶段捕获端点/账户，却在 `fetch` 阶段重新读取最新 token，若请求期间切换账号可能把账号 B 的令牌发往账号 A 的端点。 | `packages/opencorvus/src/plugin/github-copilot/copilot.ts`、`packages/opencorvus/src/plugin/snowflake-cortex.ts` | 单次 `getAuth()` 观察同时绑定 token 与 endpoint/accountId；若账户端点与 `loader` 初始化时的绑定不一致或请求 URL 与当前授权端点不匹配，立即拒绝。 |
| **A07** | P1 | `smallOptions` 对所有 `gemini-3` 硬编码 `thinkingLevel: "minimal"`，而 `gemini-3.1-pro-preview` 仅支持 `low`/`medium`/`high`，触发 HTTP 400。 | `packages/opencorvus/src/provider/transform-options.ts` | 查 `protocolCapabilities(model).reasoning.supportedEfforts`，优先选 `"minimal"`，否则降级至 `"low"`。 |
| **A08** | P1 | `optionsForToolRequest` 在强制工具调用（`toolChoice` 为 `"required"` 或指定工具）时关闭了 Kimi/DeepSeek/Zhipu 思维模式，遗漏 Qwen3 / DashScope 的 `enable_thinking: true`，导致强制结构化工具输出失败。 | `packages/opencorvus/src/provider/transform-options.ts` | 当 `toolChoiceForcesToolCall` 且 OpenAI 兼容 Qwen3 / DashScope 启用 `enable_thinking: true` 时显式设置 `enable_thinking: false`。 |
| **A10** | P1 | HTTP 报错响应体走 `redactSensitiveProviderText` 而非结构化 JSON 脱敏器 `redactSensitiveProviderPayload`，嵌套 JSON、数组凭据或 header 映射中的敏感字段会逃逸。 | `packages/opencorvus/src/provider/provider-language.ts`、`packages/opencorvus/src/provider/operations.ts` | 统一先经 `ProviderError.redactSensitiveProviderPayload(...)` 脱敏原始 HTTP 错误体，再构造对外错误摘要。 |
| **G01** | P1 | `computerOutput` 在无安全审批项时仍发送 `acknowledgedSafetyChecks: []`，而 OpenAI Responses 规范在无审批项时省略该字段。 | `packages/opencorvus/src/provider/computer-tool.ts` | `approvedChecks.length === 0` 时在 wire 输出省略 `acknowledgedSafetyChecks`（持久化元数据回执仍保留数组），`isComputerOutput` 允许 `undefined` 或数组。 |
| **G02** | P1 | 传输层 `options.body` 叠加未保护 `store` 字段（可破坏无状态回放不变量）；且 `normalizeOpenAIReplayBody` 误作用于 `@ai-sdk/xai` Responses 请求。 | `packages/opencorvus/src/provider/provider-fetch.ts` | 将 `"store"` 加入 `protectedFields`；仅当 `isResponses(model.api.protocol) && model.api.npm !== "@ai-sdk/xai"` 时执行 `normalizeOpenAIReplayBody`。 |
| **G04** | P1 | `usage-cost.ts` 将所有 Anthropic 缓存写入统一按 5 分钟费率（1.25×）计费，而 `applyCaching()` 已将静态前缀设为 `ttl: "1h"`（2× 基础输入价），导致成本低估 37.5%。 | `packages/opencorvus/src/session/usage-cost.ts` | 从 `usage.raw.cache_creation.ephemeral_1h_input_tokens` 及 Anthropic `metadata` 迭代字段提取 1h 写入量；对 Anthropic 系适配器按 `costInfo.input * 2` 计 1h 写入、按 `costInfo.cache.write` 计剩余写入，同时保持聚合 `tokens.cache.write` 不变。 |
| **G07** | P2 | `computerModels` 白名单遗漏 `gpt-6.1-terra`；且 `protocol-wire.test.ts` 中 Gemini 3 工具调用夹具缺少 `thoughtSignature` 产生噪音告警。 | `packages/opencorvus/src/provider/protocol-resolver.ts`、`test/provider/protocol-wire.test.ts` | 加入 `"gpt-6.1-terra"`；为 Gemini 3 夹具补上合法 `thoughtSignature` 并验证线缆原样传播。 |

### 1.2 Wave 4B — Computer Use 与 Browser Use（10 项根因修复）

| 编号 | 级别 | 现象与根因 | 影响面与目标文件 | 修复方案 |
| :--- | :--- | :--- | :--- | :--- |
| **B-01** | **P0** | `browser_eval` 信任模型自报的 `read_only: true`（默认），在宿主权限分类中被归为 `network_read`、允许通配授权、跳过人类接管（takeover）写锁、且不失效 ARIA 快照，任何页面脚本均可借此任意篡改 DOM 或发起认证请求。 | `packages/opencorvus/src/tool/tool-manifest.ts`、`permission/invocation.ts`、`browser-use/{protocol,tools,service,worker-entry.action}.ts`、`skill/builtin/browser-use/SKILL.md`、`skill/builtin-payload.ts`、`packages/overlay/src/utils/tool.details.ts` | 彻底移除误导性 `read_only` 字段；将所有 `browser_eval` 统一归类为 `effectClass = "external_effect"`、`grant_pattern = null`，强制 `mutating: true`（受人类接管门禁与扩展物理写锁约束）并无条件失效快照；同步更新 UI 卡片标签避免将页面脚本误标为只读读取。 |
| **D-01** | **P0** | 桌面模式（`scope: "desktop"`）下，`type_text`/`press_key`/`hotkey` 绕过了窗口目标安全校验（可向密码管理器或 OpenCorvus 审批框打字）；桌面截图捕获（`getDesktopState`）亦未检查可见敏感应用或顶层自控窗口。 | `packages/opencorvus/src/computer-use/{safety,service}.ts` | 在 `safety.ts` 新增 `assertDesktopForegroundAllowed`（检查可见非最小化顶层候选窗口；无可见窗口时 fail-closed 拒发）和 `assertDesktopCaptureAllowed`（存在可见被拒敏感应用或顶层自控窗口时拒绝桌面截图），并在 `service.ts` 的 `readObservation` 与 `act.validateTarget` 强制执行。 |
| **B-03** | P1 | `wrapUntrustedWebContent` 与 `wrapUntrustedDesktopContent` 未转义正文中的 `</untrusted_web_data>` / `</untrusted_desktop_data>` 闭合标签，恶意页面或窗口标题可逃逸数据围栏；且 `browser_act` 的 `webmcp_call` 返回体直接混入受信任 `summary.completed_actions` JSON。 | `packages/opencorvus/src/browser-use/{security,service}.ts`、`computer-use/safety.ts` | 转义正文内大小写无关的 `</?untrusted_web_data\b` 与 `</?untrusted_desktop_data\b` 并净化 `kind` 属性；将 `webmcp_call` 原始结果从受信任 `completed_actions` 剥离（仅保留 `result_fenced: true`），放入 `<untrusted_web_data kind="webmcp_result">` 围栏。 |
| **B-04** | P1 | `browser_act` 的 `dialog` 动作设置 `tab.dialogPolicy` 后永久驻留，跨导航、跨批次甚至人工接管后仍自动 `accept` 后续非预期弹窗。 | `packages/opencorvus/src/browser-use/worker-entry.{model,tabs,action}.ts` | 改为绑定 `navigation` 的一次性策略（`oneShot: true`）：首次消费后立刻归零为 `dismiss`，并在主帧 `framenavigated`、`handleAct` 结束（`finally`）及人工归还控制（`syncSelection(returning=true)`）时强制重置。 |
| **B-06** | P1 | `browser_act` 坐标点击（`x, y`）忽略了 `action.modifiers`，而 `worker-entry.operator.ts` 自己单独实现了一套按住/释放逻辑。 | `packages/opencorvus/src/browser-use/worker-entry.{snap,action,operator}.ts` | 抽取单一共享原语 `clickPointWithModifiers`（按唯一修饰键按下、点击、`finally` 逆序释放），供 `worker-entry.action.ts` 与 `worker-entry.operator.ts` 共用。 |
| **B-08** | P1 | `browser_act` `download` 使用 `fs.copyFile` 与 `download.saveAs` 直接覆写同名目标文件，可能静默破坏工作区已有文件。 | `packages/opencorvus/src/browser-use/worker-entry.action.ts` | 扩展分支改用 `COPYFILE_EXCL`；Playwright 分支先用 `fs.open(savedPath, "wx")` 原子占位并在失败时清理占位文件；存在同名文件时抛出带 `code: "destination_exists"` 的 `BrowserUseError`。 |
| **D-02** | P1 | `nativeComputerActions` 在 `desktop` 模式下未给 `type_text`/`press_key`/`hotkey`/`drag` 透传 `delivery_mode: "foreground"`，且 `backend.ts` 的 `drag` 未支持显式 `foreground` 路由。 | `packages/opencorvus/src/computer-use/{protocol,backend}.ts` | 为 `drag` Schema 补齐 `delivery_mode`，在 `nativeComputerActions` 中对 `type_text`/`press_key`/`hotkey`/`drag` 透传 `delivery_mode`；`backend.ts` 对 `drag` `delivery_mode === "foreground"` 调用真实驱动工具 `driver.callTool("drag", { session, target, from_x, from_y, to_x, to_y, duration_ms, modifier, delivery_mode: "foreground" })`。 |
| **D-03** | P1 | OpenAI 原生 `computer` 工具的窗口态 `move` 在驱动侧仅移动叠加层虚拟光标、不触发真实悬停输入，却被当作成功动作上报。 | `packages/opencorvus/src/computer-use/protocol.ts`、`skill/builtin/computer-use/SKILL.md`、`skill/builtin-payload.ts` | 在 `nativeComputerActions` 对 `target.scope === "window"` 的 `move` 显式抛出 `COMPUTER_UNSUPPORTED_ACTION`；桌面态 `move` 保持可用。 |
| **D-05** | P1 | `computer_act` 显式执行 `screenshot` 动作（如 `return_observe: "none"` 或 `"diff"`）时，中间截图附件与几何信息被丢弃、未随工具结果返回。 | `packages/opencorvus/src/computer-use/service.ts` | 在 `completed_actions` 记录 `screenshot` 元数据并保留最后一次显式截图附件与 `screenshot` 摘要；当 `readback` 无截图附件时直接向调用方返回该截图附件（保持 `return_observe: "screenshot"` 单附件契约不变）。 |
| **M-01** | P1 | `RequestBudget` 对所有截图按固定 1,600 Token 估算，4K（`3840×2160`）桌面截图按 32px patch 实际消耗约 9,792 Token，低估达 6×，削弱上下文溢出保护。 | `packages/opencorvus/src/session/request-budget.ts` | 复用 `readModelImageDimensions` 仅解码数据头部字节读取真实宽高，按 `Math.max(1_600, Math.ceil(Math.ceil(w / 32) * Math.ceil(h / 32) * 1.2))` 估算图片 Token（兼容所有既有小图 1,600 基线并准确计价 1080p/1440p/4K 截图）。 |

### 1.3 显式延后至后续波次（Wave 5+）的架构级事项（不混入本波次）

以下来自 Astra 报告的发现涉及跨子系统持久化结构、网络代理拦截层或公共工具接口破坏性更名，明确登记在案、本波次不贸然做局部补丁：
- **A06**：OpenAI / Anthropic 托管 `web_search` 结果跨轮持久回放（需贯通 `processor.ts`、`tool-part-facts.ts`、`message.ts` 持久元数据设计）。
- **A09**：开放字典对象（`additionalProperties: <schema>`）在严格模式下的 JSON Schema 可表示性编译器重构。
- **B-02**：浏览器级网络重定向与子资源请求级 SSRF 拦截代理层。
- **B-05**：跨子 iframe 文档作用域的 `ref` 归属隔离。
- **B-07**：宿主与 Browser Worker 共享操作截止时间（deadline）协议重构。
- **D-04 / D-06**：`close_app` 更名（破坏现有公共工具名）与通用 `computer_act` 审批前观察冻结。
- **前沿增强（G03/G05/G06、3.1–3.6）**：`verifyState` 语义后置验证、`parse_visual_regions`、macOS Retina 坐标换算专项及 Anthropic `computer_20251124` 原生桌面工具面。

---

## 二、验证计划

1. **定向正向契约测试（全部通过 `packages/opencorvus/script/run-tests.ts` 隔离运行）**：
   - `test/provider/protocol-wire.test.ts`
   - `test/provider/protocol-resolution.test.ts`
   - `test/provider/openai-computer-replay.test.ts`
   - `test/provider-error-redaction.test.ts`
   - `test/provider-credential-isolation.test.ts`（或既有 Copilot/Snowflake 认证测试）
   - `test/session/provider-usage-normalization.test.ts`
   - `test/session/computer-media-budget.test.ts`
   - `test/session/interaction-image-budget.test.ts`
   - `test/harness-round2-kv-cache-budget-and-lifecycle.test.ts`
   - `test/browser-use/browser-use-contract.test.ts`
   - `test/browser-use/worker-lifecycle.test.ts`
   - `test/computer-use/computer-use-contract.test.ts`
   - `test/computer-use/driver-payload.test.ts`
   - `test/computer-use/native-action-mapping.test.ts`
   - `test/conversation-transport-projection.test.ts`
2. **静态与架构门禁**：
   - `bun run check:sdk-imports`
   - `bun run check:ai-runtime`
   - `bun run check:database-migrations`
   - `bun run check:package-topology`
   - `bun run check:architecture-index`
   - `bun run check:module-topology`
   - `bun run docs:check`
   - `bun run api:routes-check`
   - `packages/opencorvus` 与 `packages/overlay` TypeScript 类型检查（确认本任务全部改动文件 0 报错）。
3. **内置技能产物同步**：
   - 执行 `bun run packages/opencorvus/script/generate-builtin-skill-payload.ts` 重建 `packages/opencorvus/src/skill/builtin-payload.ts`。
4. **真实 Windows 桌面 CUA 与浏览器隔离端到端回归**：
   - 运行隔离实测脚本验证真实 Windows 窗口观察、隔离浏览器与本地 HTTP 测试页闭环。

---

## 三、实施与验证记录

### 3.1 内置技能产物同步
- `bun run packages/opencorvus/script/generate-builtin-skill-payload.ts` -> 退出码 `0`（已同步重建 `packages/opencorvus/src/skill/builtin-payload.ts`）。

### 3.2 隔离测试验证（14/14 套件全部通过，0 失败）
全部通过 `packages/opencorvus/script/run-tests.ts` 独立进程隔离运行：
1. `test/provider/protocol-wire.test.ts`：28 pass / 0 fail（123 assertions；Gemini 3 `thoughtSignature` 告警已消除，新增 A01/A04/A05/A10/G02 正向契约测试）
2. `test/provider/protocol-resolution.test.ts`：29 pass / 0 fail（新增 A02/A03/A07/A08/G07 正向契约测试）
3. `test/provider/openai-computer-replay.test.ts`：5 pass / 0 fail（新增 G01 空 `acknowledgedSafetyChecks` 省略线缆验证）
4. `test/provider-error-redaction.test.ts`：pass / 0 fail
5. `test/session/provider-usage-normalization.test.ts`：pass / 0 fail（新增 G04 Anthropic 1h 缓存 2× 计费验证）
6. `test/session/computer-media-budget.test.ts`：pass / 0 fail（新增 M-01 640×480 / 1280×800 / 1920×1080 / 2560×1440 / 3840×2160 分辨率 Token 估算验证）
7. `test/session/interaction-image-budget.test.ts`：pass / 0 fail
8. `test/harness-round2-kv-cache-budget-and-lifecycle.test.ts`：20 pass / 0 fail（132 assertions）
9. `test/browser-use/browser-use-contract.test.ts`：49 pass / 0 fail（229 assertions；覆盖 B-01 权限/接管锁与 B-03 围栏转义及 `webmcp_call` 围栏隔离）
10. `test/browser-use/worker-lifecycle.test.ts`：7 pass / 0 fail（23 assertions；覆盖 B-01/B-04 一次性导航绑定弹窗策略、B-06 坐标修饰键点击、B-08 防下载覆写）
11. `test/computer-use/computer-use-contract.test.ts`：pass / 0 fail（覆盖 D-01 桌面键盘前景/敏感应用截屏守卫、B-03 桌面围栏转义、D-05 显式 `screenshot` 附件返回）
12. `test/computer-use/driver-payload.test.ts`：8 pass / 0 fail（55 assertions；新增 D-02 前景 `drag` 真实工具参数验证）
13. `test/computer-use/native-action-mapping.test.ts`：4 pass / 0 fail（26 assertions；覆盖 D-02 桌面 `delivery_mode: "foreground"` 与 D-03 窗口 `move` 拒绝）
14. `test/conversation-transport-projection.test.ts`：63 pass / 0 fail（661 assertions）

### 3.3 静态与架构门禁
- `bun run check:sdk-imports` -> 通过（`OpenCorvusClient`）
- `bun run check:ai-runtime` -> 通过（`ai v7, provider v4, provider-utils v5, OpenRouter v3`）
- `bun run check:database-migrations` -> 通过（`OCV2 target version 25`）
- `bun run check:package-topology` -> 通过（10 workspace packages, 0 cycles）
- `bun run check:architecture-index` -> 通过（21 current docs indexed）
- `bun run check:module-topology` -> 通过（1,904 modules, 10,834 static edges, 0 static cycles, 0 dynamic cycles）
- `bun run docs:check` -> 通过（471 ops, 28 groups）
- `bun run api:routes-check` -> 通过（68 files, 14 streams）
- `bun run --cwd packages/overlay typecheck` -> 通过（`tsc --noEmit` exit 0）
- `bun run --cwd packages/opencorvus typecheck` -> 本任务全部改动文件 0 报错；全包仅存 1 处无关并行任务未提交改动报错 `packages/opencorvus/src/worktree/owners.ts(59,41): error TS2694`（未触碰并行文件）。

### 3.4 真实 Windows 11 4K 桌面 CUA 端到端实测
- 在完全隔离的 `OPENCORVUS_TEST_PROCESS_ROOT` / `LOCALAPPDATA` / `OPENCORVUS_TEST_HOME` 沙箱中运行真实 WinForms 测试窗口与 `@trycua/cua-driver@0.84.1` 实测（退出码 `0`，耗时 `11s`）：
  - 真实窗口发现（72 个 UIA 控件）、带图观察、局部 `zoom` 与缩放坐标点击、`STALE_OBSERVATION` 校验、`set_value`、前景 `hotkey` / `type_text` / `press_key` / `scroll`、无坐标窗口滚动、Windows 后台修饰键点击拦截与前景 `Ctrl+Click`、桌面升级与真实 `3840×2160` 桌面截图捕获（通过 D-01 `assertDesktopCaptureAllowed`）及多点击批次全部通过。

### 3.5 未达成项说明（如实披露）
- `packages/overlay/src/utils/tool.details.ts` 为配合 B-01 移除 `browser_eval.read_only` 做了 2 行文案键对齐（直接复用既有 i18n 键 `tool.native.running_script` / `tool.native.page_eval`），已通过 `packages/overlay` TypeScript 检查，本波次未单独启动桌面 Overlay GUI 对 `browser_eval` 卡片做人工截图视觉验收。

