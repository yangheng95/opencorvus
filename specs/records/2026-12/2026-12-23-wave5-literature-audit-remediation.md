# OpenCorvus 第二轮文献对标深度审计与根因修复方案（Wave 5：Schema / 缓存 / 错误语义 + 浏览器网络与沙箱 / 帧隔离 / 桌面执行安全）

- **日期**：2026-12-23
- **状态**：已完成实现与验证（Wave 5）
- **基线提交**：`704b10036`（Wave 4，本地 `main` 领先 `origin/main` 2 个本任务提交）
- **关联记录**：
  - [OpenCorvus 文献对标深度审计与全链路缺陷根因修复方案（Wave 4）](./2026-12-23-literature-audit-provider-and-cua-remediation.md)

## Recall

- **用户原始要求**：
  - 「继续让astra调查文献，挖掘和修复问题」
- **验收指标**：
  1. 对两路只读 Astra Wave 5 深度审计报告（Track A：19 项已实证缺陷；Track B：16 项已实证缺陷）完成主 Agent 独立源码核验，优先根治全部 21 项高杠杆、无破坏性 P0/P1/P2 根因（Wave 5A 11 项 + Wave 5B 10 项）。
  2. 为每项修复补充聚焦正向契约测试（零负向测试、零 UI 自动化测试），同步更新因权限收敛而过期的旧测试契约（如 `browser-extension-relay.test.ts` 中 `attach_tab` 通配授权）。
  3. 全部受影响隔离测试、全部静态/拓扑/文档/路由门禁、`packages/opencorvus` 类型检查（本任务改动文件 0 报错）及真实隔离 Chromium + Windows 桌面 CUA 回归全部通过。
  4. 仅提交本任务精确文件，完整保留共享工作区无关并行任务改动；同步执行拉取与推送（若仍被并行任务未提交文件 `worktree/owners.ts` 阻塞 `pre-push`，严禁 `--no-verify` 或触碰并行文件，须如实报告阻塞）。
- **硬约束**：
  - 先落盘本规格并索引至 `specs/README.md`，再修改代码；实施严格以落盘方案为准。
  - 修复真实根因；单一事实源；禁止后备路径（fallback）、旧协议兼容层、影子状态、负向测试和 UI 自动化测试；不触碰并行任务脏文件。
  - 所有 LLM 交互保持流式；凭据与密钥不得写入日志、规格或提交；不得关闭或重启用户进程/窗口。
- **已读资料与权威文献**：
  - OpenAI Responses API 无状态回放（`store: false`、`web_search_call`）与严格 JSON Schema（`strict: true`、递归 `$ref`、`anyOf`）。
  - Anthropic Messages API 服务端工具回放、流式 `overloaded_error` 与 `anthropic.message_start` 控制帧、强制 `tool_choice` 与手动思考互斥规则、413 `request_too_large` 字节限制语义。
  - Amazon Bedrock Converse API `cachePoint`（含 Nova Pro/Lite 显式缓存支持）、`toolChoice: "none"` 清除 `toolConfig` 导致历史工具分片丢失、强制工具与手动推理互斥。
  - Google Gemini `429 RESOURCE_EXHAUSTED` 瞬时速率窗口（`RetryInfo` / per-minute）与账单硬限额区分。
  - Playwright `context.route` 与 Chromium 进程沙箱（`chromiumSandbox: true`）、OWASP Server-Side Request Forgery（SSRF，服务端请求伪造）防御、BrowserGym / WebArena 帧级 ARIA 引用作用域、OSWorld 1.0/2.0 执行效果验证与 CaMeL 不可信数据围栏。
  - 独立复核 21 个核心源码文件、已安装 `@ai-sdk/anthropic@4.0.127` / `@ai-sdk/amazon-bedrock@5.0.171` 实证行为及全仓检索 `browserOriginDecision`、`OriginPolicy`、`--no-sandbox`、`request_too_large`、`quota exceeded`、`attach_tab`。
- **委托反馈（两路并行只读 `codex exec -m gpt-6.3-astra -s read-only` 审计）**：
  - Track A（`astra-wave5-track-a-report.md`）：19 项实证缺陷（12 P1 + 7 P2）并排除 14 项误报。
  - Track B（`astra-wave5-track-b-report.md`）：16 项实证缺陷（1 P0 + 12 P1 + 3 P2）并排除 14 项误报。

---

## 一、问题深度与影响面分析

### 1.1 Wave 5A — LLM Provider、Schema 编译、Prompt Caching 与错误/流式分类（11 项）

| 编号 | 级别 | 现象与根因 | 影响面与目标文件 | 根因修复方案 |
| :--- | :--- | :--- | :--- | :--- |
| **W5A-01** | P1 | `LiteLLMAuthPlugin` 在 `loader` 捕获 `baseRoot`，但 `fetch` 重新读取最新凭据时未校验 `baseURL`/`resource` 一致性及请求目标前缀，切换授权后可能向旧端点发送新令牌。 | `packages/opencorvus/src/plugin/litellm.ts` | 在 `loader` 绑定规范 `boundRoot` 与 `boundResource`，`fetch` 每次校验当前凭据元数据的 `baseURL`/`resource` 未变更，并核验请求 URL 属于当前授权根路径。 |
| **W5A-02** | P1 | `withLLMActivity` 的 `emitTerminal` 与 `retryEvent.reason` 直接持久化原始 `err.message`，绕过 `ProviderError.redactSensitiveProviderText`，导致含凭据的流式报错落入持久活动账本。 | `packages/opencorvus/src/llm/activity.ts` | 在 `emitTerminal` 与 `retryEvent.reason` 统一通过 `ProviderError.redactSensitiveProviderText()` 净化诊断文本，同时保留私有异常对象用于内部错误分类。 |
| **W5A-05** | P1 | `ProviderSchema.strictRootUnionEnvelope` 将根联合移入 `properties.operation` 时未重写递归 `$ref: "#"`，导致递归分支意外引用外层 `operation` 信封，反序列化校验失败。 | `packages/opencorvus/src/provider/schema.ts` | 将根联合迁入独立 `$defs` 定义（避开冲突键名），把 `variants` 及原有 `$defs`/`definitions` 中的 `$ref: "#"` 统一重写为 `#/$defs/<rootDef>`，并让 `properties.operation` 引用该定义。 |
| **W5A-06** | P1 | `flattenRootObjectUnionSchema` 仅保留内联 `{ type: "object", properties }` 分支并直接丢弃 `$ref` 分支，导致 Gemini / Anthropic 静默删除合法分支。 | `packages/opencorvus/src/provider/transform-schema.ts` | 先按根 schema 解析所有本地 `$ref` 分支；仅当联合中**全部**分支均可无损解析为带 `properties` 的对象时才执行拍平，否则完整保留原联合。 |
| **W5A-07** | P1 | `materializeFromJsonSchema` 仅对非数组对象处理 `anyOf`/`oneOf`，导致 `array<object{v?: T}> \| null` 中的可选 `null` 字段未被还原，触发 `StructuredOutputPayloadError`。 | `packages/opencorvus/src/provider/tool-execution-input.ts` | 新增 `materializeArrayUnion`，在 `union && Array.isArray(value)` 时收集可解析数组分支并对数组元素递归物化，沿用 `schemaAcceptsValue` + `preservesValues` 唯一选择不变量。 |
| **W5A-09** | P1 | Amazon Bedrock 在 `toolChoice: "none"`（最终总结与同前缀压缩）时，`@ai-sdk/amazon-bedrock` 会清空 `toolConfig` 并静默剥离历史 `tool-call` / `tool-result` 内容，丢失推理依据。 | `packages/opencorvus/src/provider/llm.ts` | 在 `ProviderLLM.wrapModel` 的 `transformParams` 中，当 `bedrock-converse` 且 `toolChoice.type === "none"` 时，将历史 `tool-call` 与 `tool-result` 投影为有界真实文本记录（并将 `role: "tool"` 折叠进相邻 `user` 消息，保留非工具文本与图片分片），避免 Bedrock 静默丢弃历史证据。 |
| **W5A-10** | P1 | 强制工具调用（`toolChoice` 为 `"required"` 或指定工具）时，原生 Moonshot、直连 Anthropic 与 Bedrock 仍发送手动思考配置（`thinking: { type: "enabled" }` / `reasoningConfig: { type: "enabled" }`），导致 400 或 SDK 静默降级为 `auto`。 | `packages/opencorvus/src/provider/transform-options.ts` | 扩展 `optionsForToolRequest`：在强制工具调用下，关闭原生 Moonshot（`thinking: { type: "disabled" }`）、Anthropic 手动思考（`thinking: { type: "disabled" }`，保留自适应思考）与 Bedrock 手动推理（`reasoningConfig: { type: "disabled" }`）。 |
| **W5A-11** | P1 | `ProviderError` 将 Anthropic `413 request_too_large`（字节大小超限）与 OpenAI 429 每分钟 Token 限流（`request too large` + TPM）误判为 `ContextOverflowError`，徒劳触发压缩循环。 | `packages/opencorvus/src/provider/error.ts` | 移除 `OVERFLOW_CODES` 中的 `"request_too_large"` 与裸 `/request too large/i`；在 `parseAPICallError` 显式区分 413 字节超限与 429 速率/TPM 限制，使其保留为精确 `api_error`（非 `context_overflow`）。 |
| **W5A-12** | P1 | `quotaExhaustedSignal` 的宽泛 `/quota exceeded/i` 将 Google `429 RESOURCE_EXHAUSTED` 瞬时每分钟/每秒速率限制（带 `RetryInfo` 或 `per minute`/`retry in`）误判为永久不可重试的账单耗尽。 | `packages/opencorvus/src/provider/error.ts` | 在 `quotaExhaustedSignal` 中优先识别结构化 `RetryInfo`、`QuotaFailure` 速率维度及 `per minute`/`per second`/`retry in`/`tokens per min` 等瞬时窗口特征，将其放行至可重试 `rate_limit`，同时保持账单硬限额与无速率特征的 `quota exceeded` 为终端 `quota_exhausted`。 |
| **W5A-13** | P2 | Anthropic 流式 `message_start` 后出现 `overloaded_error` 时，因 `parseStreamError` 未识别 `overloaded_error` 且 `chunkRequiresReplayProtection` 将纯控制帧 `anthropic.message_start` 标为不可重放，导致本可重试的过载直接失败。 | `packages/opencorvus/src/provider/error.ts`、`packages/opencorvus/src/llm/activity.ts` | 在 `parseStreamError` 将 `type/code === "overloaded_error"` 标为 `isRetryable: true`；在 `chunkRequiresReplayProtection` 豁免纯控制元数据帧 `{ type: "custom", kind: "anthropic.message_start" }`。 |
| **W5A-18 / W5A-19** | P2 | (1) `applyCaching` 遗漏走 `@ai-sdk/openai-compatible` 的内置 OpenRouter Claude 路由与 Amazon Bedrock Nova 模型；(2) `llm/activity.ts` 自有另一套不完整的 4xx 溢出正则，与 `ProviderError` 判别分裂。 | `packages/opencorvus/src/provider/transform-messages.ts`、`packages/opencorvus/src/provider/error.ts`、`packages/opencorvus/src/llm/activity.ts` | (1) 在 `transform-messages.ts` 纳入 `providerID === "openrouter"` Claude 与 Bedrock `nova` 显式缓存；(2) 从 `ProviderError` 导出单一溢出判别器供 `llm/activity.ts` 直接复用，消除双源正则漂移。 |

### 1.2 Wave 5B — Browser Use 与 Computer Use 安全边界、帧隔离、共享截止时间与执行验证（10 项）

| 编号 | 级别 | 现象与根因 | 影响面与目标文件 | 根因修复方案 |
| :--- | :--- | :--- | :--- | :--- |
| **W5B-01** | **P0** | 浏览器源与私网 SSRF 策略仅在显式 `open`/`new_tab`/`navigate` 时检查一次，HTTP 301/302 重定向、子资源 `fetch`/iframe、`window.open` 弹窗绕过策略；且扩展模式 `OriginPolicy` 丢失 `allow_private_network`，导致 `controllable()` 与 `background.js` 在默认禁用私网时仍放行 `localhost`。 | `packages/opencorvus/src/browser-use/{security,extension-cdp,extension-relay,service,worker-entry.model,worker-entry.session,worker-entry.tabs}.ts`、`browser-use/extension/background.js` | (1) 将 `allow_private_network` 纳入 `OriginPolicy`、`browserOriginDecision`（保持完全自包含可嵌入扩展）、`ExtensionRelay.connect`、`controllable` 与 `background.js`；(2) 在 `service.ts` 传递 `_networkPolicy` 给 worker，对 `isolated` 上下文安装 `context.route("**/*", ...)`（对附着模式自有页安装 `page.route`）实时拦截违规导航/重定向/子资源，并在 `registerPopup` 拒绝违规弹窗。 |
| **W5B-02** | P1 | `BrowserRuntime.defaultLaunchArgs()` 硬编码 `--no-sandbox`，且 Playwright 默认关闭 `chromiumSandbox`，导致 `isolated` 浏览器丧失 Chromium 操作系统级渲染进程沙箱。 | `packages/opencorvus/src/browser/runtime/index.ts` | 从 `defaultLaunchArgs()` 移除 `--no-sandbox`，并在 `launchOptions()` 显式启用 `chromiumSandbox: true`。 |
| **W5B-03** | P1 | 任务级可复用授权过于宽泛：`computer_window_session` 把普通后台点击的授权复用给 `launch_app` / `set_window_frame` / 剪贴板读写；`browser_session` 的 `attach_tab` 授权未区分 `browser_tab_id`，批准借用标签页 A 可直接借用标签页 B。 | `packages/opencorvus/src/permission/invocation.ts` | 在 `computer_act` 中将 `launch_app`、`set_window_frame`、`clipboard_read`、`clipboard_write` 纳入不可通配的逐次审批（`grantPattern = null`）；在 `browser_session` 中将 `attach_tab` 收敛为逐次审批（`grantPattern = null`）。 |
| **W5B-07** | P1 | 子 iframe 导航不触发主帧 `framenavigated`，旧快照与引用持续有效；且 worker 不记录快照实际签发的 `ref` 集合，旧帧/其他帧引用可混入新 `snapshot_id` 执行；按 `frame` 观察时返回主页面 URL/origin 而非目标帧 URL/origin。 | `packages/opencorvus/src/browser-use/worker-entry.{model,snap,tabs,observe,action}.ts` | 在 `ManagedTab` 维护权威 `snapshotRefs: Set<string>`；快照捕获时提取全部 `[ref=...]` 并在 `params.frame` 存在时读取真实子帧 URL/origin；任意子帧 `framenavigated` 立即失效快照；`handleAct` 校验每个 `ref` / `from_ref` / `to_ref` 属于当前快照的签发集合。 |
| **W5B-08** | P1 | 宿主 RPC 60s 超时与 worker 之间没有共享截止时间（`deadlineMs`），取消消息延迟到达时 worker 仍会继续派发后续动作。 | `packages/opencorvus/src/browser-use/{protocol,runtime-host,execution}.ts` | 在 `BrowserWorkerRequest` 增加 `deadlineMs`，由 `runtime-host.ts` 下发 `Date.now() + timeoutMs`，`BrowserWorkerCalls.run` 在 worker 侧挂载本地截止定时器，到期即以 `BROWSER_OPERATION_TIMEOUT` 终止 `AbortController`。 |
| **W5B-09** | P1 | 关闭最后一个指定标签页（`action: "close", tab_id`）时，先判 `size > 1` 再 `await tabViewport(target)`，期间新到达的弹窗会被随后的 `closeSession()` 一并销毁。 | `packages/opencorvus/src/browser-use/worker-entry.session.ts` | 指定 `tab_id` 关闭时始终先测量该页视口、仅释放并移除该精确标签页，仅当原子 `session.tabs.remove(target)` 返回 `"empty"`（确认无新标签页）时才关闭整个会话。 |
| **W5B-10** | P1 | `close_app` 仅对单个观察窗口做了策略检查，但实际按 `pid` 终止整个进程，可能误杀同一进程下处于黑名单或受保护标题的其他窗口。 | `packages/opencorvus/src/computer-use/service.ts` | 在 `validateTarget` 遇到 `action.kind === "close_app"` 时，遍历该 `pid` 下**全部**当前窗口逐一执行 `assertWindowAllowed`，任一窗口受保护即拒绝终止。 |
| **W5B-11** | P1 | `clipboard_read` 返回的剪贴板原文直接混入受信任 `completed_actions` JSON，未经过 `<untrusted_desktop_data>` 围栏隔离，形成间接提示词注入入口。 | `packages/opencorvus/src/computer-use/service.ts` | 从受信任 `completed_actions` 剥离 `clipboard_read` 的原文 `text` 字段（仅保留 `clipboard_fenced: true`），并将原文封装进 `wrapUntrustedDesktopContent({ appName: "clipboard", kind: "clipboard_text", body })` 追加输出。 |
| **W5B-13** | P1 | 桌面多动作批次中，当驱动返回 `Partial` / `Unverifiable` / `SuspectedNoop` 或 `NotCommitted` 时，批次仍继续执行后续依赖动作（如点击未生效却继续向旧焦点输入文本）。 | `packages/opencorvus/src/computer-use/service.ts` | 在批次循环检查 `detail.effect` / `detail.committed`（含嵌套 `detail.action`）；若存在后续动作且当前动作结果不确定或未提交，立即记录证据并以 `COMPUTER_OUTCOME_UNKNOWN` 中止后续步骤。 |
| **W5B-15** | P2 | Screencast 75ms 合并缓冲跨主帧导航残留上一文档像素，却在 `flush()` 贴上新文档的 URL 和标题。 | `packages/opencorvus/src/browser-use/worker-entry.{model,cast,tabs}.ts` | 在合并帧缓存绑定接收时的 `navigation` 代次，主帧导航时清空待发缓冲，并在 `flush()` 校验代次一致后才发送帧。 |

### 1.3 明确登记至 Wave 6+ 的深度架构项（不混入本波次）

- **Track A**：`W5A-03 / W5A-04`（统一单源严格 Schema 编译器 + 开放字典可逆键值数组编码）、`W5A-08 / W5A-17`（需版本化数据库迁移的托管工具执行归属与 Google Grounding 回放结构）、`W5A-14`（Gemini Interactions 命名强制工具底层 SDK 适配）、`W5A-15`（Google 100 层内联深度图扁平化）、`W5A-16`（xAI / Gemini Interactions 默认 `store: false` 策略对齐）。
- **Track B**：`W5B-04 / W5B-05 / W5B-06`（跨审批边界的文档/窗口不可变目标冻结与多会话物理标签页共享接管租约）、`W5B-12`（WebMCP 迁移至 Chromium 原生 CDP `WebMCP` 域）、`W5B-14`（扩展挂载超时孤儿调试器补偿协调）、`W5B-16`（多屏混合 DPI 权威坐标变换与点级遮挡检测）。

---

## 二、验证计划

1. **聚焦正向契约测试（通过 `packages/opencorvus/script/run-tests.ts` 隔离运行）**：
   - `test/provider/protocol-wire.test.ts`（W5A-01 LiteLLM 端点绑定、W5A-09 Bedrock `toolChoice:"none"` 历史工具证据保留、W5A-13 Anthropic 流式过载重试）
   - `test/provider/protocol-resolution.test.ts`（W5A-10 Moonshot/Anthropic/Bedrock 强制工具关闭手动思考、W5A-18 OpenRouter 兼容路由与 Bedrock Nova 缓存断点）
   - `test/provider/provider-schema-contract.test.ts` 或现有 schema 测试（W5A-05 递归根联合 `$ref:"#"`, W5A-06 含 `$ref` 分支的根联合不丢分支, W5A-07 数组联合内可选 `null` 还原）
   - `test/provider-error-redaction.test.ts` & `test/util/provider-response-limits.test.ts` & `test/llm-activity-policy.test.ts`（W5A-02 活动终端/重试日志脱敏、W5A-11 413 字节限制与 429 TPM 不误判溢出、W5A-12 Google 瞬时限流可重试、W5A-13/W5A-19 单源溢出分类）
   - `test/browser-use/browser-use-contract.test.ts`、`test/browser-use/worker-lifecycle.test.ts`、`test/browser-use/browser-extension-relay.test.ts`（W5B-01 扩展私网拦截与路由拦截、W5B-02 `chromiumSandbox: true` 无 `--no-sandbox`、W5B-03 `attach_tab` 逐次审批、W5B-07 子帧失效与 ref 成员校验、W5B-08 共享 `deadlineMs`、W5B-09 关尾页不误关新弹窗、W5B-15 导航丢弃旧帧缓冲）
   - `test/computer-use/computer-use-contract.test.ts`（W5B-03 `launch_app`/`set_window_frame`/`clipboard_*` 逐次审批、W5B-10 `close_app` 全进程窗口检查、W5B-11 `clipboard_read` 围栏隔离、W5B-13 不确定驱动效果中止后续批次）
2. **静态与架构门禁**：`check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:package-topology`、`check:architecture-index`、`check:module-topology`、`docs:check`、`api:routes-check` 与 `packages/opencorvus` 类型检查（确认本任务改动文件 0 报错）。
3. **真实隔离验证**：使用启用 `chromiumSandbox: true` 的真实隔离 Chromium 验证本地 HTTP 302 重定向至私网目标被拦截、正常公网/白名单页正常渲染交互，以及真实 Windows 桌面 CUA 端到端回归。

---

## 三、实施与验证记录

### 3.1 隔离单测（`packages/opencorvus/script/run-tests.ts`）— 13/13 全部通过

| 套件 | 结果 | 覆盖重点 |
| :--- | :--- | :--- |
| `test/provider/protocol-wire.test.ts` | 30 pass / 0 fail | W5A-01 LiteLLM OAuth 端点与资源绑定；W5A-09 Bedrock Converse `toolChoice:"none"` 历史工具分片转录并合并相邻用户消息 |
| `test/provider/protocol-resolution.test.ts` | 全部 pass / 0 fail | W5A-10 Moonshot/Anthropic/Bedrock 强制工具关闭手动思考（保留 adaptive）；W5A-18 OpenRouter 兼容路由 Claude 与 Bedrock Nova 缓存断点 |
| `test/provider-tool-structural-union.test.ts` | 全部 pass / 0 fail | W5A-05 递归根联合 `$ref:"#"` 提升至 `$defs` 并重写自引用；W5A-06 含 `$ref` 根联合无损拍平、混合非对象联合完整保留；W5A-07 可空数组联合内可选 `null` 还原 |
| `test/provider-error-redaction.test.ts` | 全部 pass / 0 fail | W5A-11 Anthropic 413 `request_too_large` 与 OpenAI 429 TPM 非溢出精确区分；W5A-12 Google 429 `RetryInfo`/每分钟限流可重试；W5A-13 流式 `overloaded_error` 可重试 |
| `test/util/provider-response-limits.test.ts` | 12 pass / 0 fail | 共享响应大小与 429 错误契约保持一致 |
| `test/llm/activity.test.ts` | 34 pass / 0 fail | W5A-02 `retry.reason` 与 `terminal.error.message` 脱敏（含流式错误对象消息解析）；W5A-13 `anthropic.message_start` 控制帧重放安全；W5A-19 复用 `ProviderError.isContextOverflowError` 单一事实源 |
| `test/provider-tool-call-policy.test.ts` | 5 pass / 0 fail | 统一工具调用策略回归 |
| `test/session/structured-output-enforcement.test.ts` | 9 pass / 0 fail | 结构化输出强制工具调用与思考约束回归 |
| `test/browser-use/browser-extension-relay.test.ts` | 4 pass / 0 fail | W5B-01 `browserOriginDecision`/`controllable` 私网与 IPv4 映射 IPv6 拒绝策略；W5B-03 `attach_tab` 逐次审批（`grant_pattern: null`） |
| `test/browser-use/browser-use-contract.test.ts` | 50 pass / 0 fail | W5B-01 `_networkPolicy` 下发；W5B-02 `chromiumSandbox: true` 且无 `--no-sandbox`；W5B-08 worker 共享 `deadlineMs` 超时中止 |
| `test/browser-use/worker-lifecycle.test.ts` | 10 pass / 0 fail | W5B-07 子帧导航失效、真实帧 URL/origin 报告与 `snapshotRefs` 成员校验；W5B-09 关尾页保留并发到达弹窗；W5B-15 导航清空 75ms 合并帧缓冲 |
| `test/computer-use/computer-use-contract.test.ts` | 42 pass / 0 fail | W5B-03 `launch_app`/`set_window_frame`/`clipboard_*` 逐次审批；W5B-10 `close_app` 全进程兄弟窗口黑名单检查；W5B-11 `clipboard_read` 不可信围栏隔离；W5B-13 `SuspectedNoop`/`NotCommitted` 中止后续依赖批次 |
| `test/computer-use/driver-payload.test.ts` | 8 pass / 0 fail | 原生驱动动作负载与结果契约回归 |

### 3.2 静态门禁与类型检查

- `check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`（OCV2 v25）、`check:package-topology`（10 packages，0 循环）、`check:architecture-index`（21 篇现状架构文档）、`check:module-topology`（1904 模块，0 静态/动态循环）、`docs:check`（471 ops / 28 groups）、`api:routes-check`（68 files / 14 streams）：**8/8 全部通过（exit 0）**。
- `bun run --cwd packages/opencorvus typecheck`：本任务全部改动文件 **0 报错**；包内仅存共享工作区并行任务未提交文件 `src/worktree/owners.ts(59,41)` 的外部报错（遵循工作区安全规则，不触碰并行文件）。

### 3.3 真实隔离运行验证（Windows 11）

- **真实隔离沙箱 Chromium + SSRF 重定向与帧隔离端到端**：
  - 经 `BrowserUseService` + `BrowserRuntimeHost` 启动启用 `chromiumSandbox: true`（无 `--no-sandbox`）的真实 Chromium。
  - 实测发现 Playwright `context.route` 不会拦截服务端 HTTP 302 重定向目标，因此在 `worker-entry.tabs.ts` 同步增加页面级 Chrome DevTools Protocol（CDP）`Fetch.enable`（`requestStage: "Response"`）拦截 3xx `Location` 头，在 Chromium 发起跳转连接前即以 `BlockedByClient` 中止。
  - 实测验证：顶层 302 重定向、页面内 `fetch("/redir")`、`<iframe src="/redir">` 与 `window.open()` 指向私网目标全部被拦截（私网目标收到请求数 `secretHits = 0`，未注册违规弹窗标签页）；子帧 `browser_observe({ frame: "iframe#child" })` 返回真实子帧 URL/origin；伪造 `ref: "e99999"` 被 `snapshotRefs` 成员校验以 `STALE_SNAPSHOT` 拒绝。
- **真实 Windows 11 原生桌面 CUA 只读回归**：`NativeCuaComputerBackend` 成功通过 `health_report` 并枚举 12 个在屏窗口。
