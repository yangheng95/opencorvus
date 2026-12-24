# 自定义模型上下文/输出上限配置、发现提取与输出截断修复方案

## Recall

### 用户原始要求
1. 发现自定义模型（例如 `myhexin/tradingview-gpt-6.3-astra`）存在两类根因缺陷：
   - 客户端在 `ProviderTransform.maxOutputTokens` 中硬截断至 `64,000`：即使显式配置 `limit.output: 128000` 仍被截到 `64,000`；而未配置 `limit.output`（`0`）时又会硬传 `max_tokens: 64000` 给上游网关（既误导日志，又可能导致不支持 64K 输出的小窗口私有网关拒收）。
   - 自定义模型设置面板无法直接配置模型的 `limit.context` / `limit.output`，且“发现模型”（`/models`）会丢弃网关响应中已经携带的上下文长度和输出上限字段。
2. 用户确认执行两项源码级改进（“改进问题”）。

### 硬约束
- 保持 `models-bootstrap.json` 中内置目录模型对异常 `output === context`（全仓 397 个条目，如 `262,144`）的 `OUTPUT_TOKEN_MAX = 64_000` 保护不变，避免触发网关 `prompt_tokens + max_tokens <= context_length` 400 错误。
- 遵守协议差异事实：核实 `@ai-sdk/anthropic` 在 `maxOutputTokens === undefined` 且模型 ID 未知时会静默降级到 `4,096` tokens；而 `@ai-sdk/openai`、`@ai-sdk/openai-compatible`、`@ai-sdk/google`、`@ai-sdk/amazon-bedrock` 在 `undefined` 时会省略该字段交给上游默认。因此未声明 `limit.output` 时，仅 `anthropic-messages` 保留 `OUTPUT_TOKEN_MAX` 保底，其余协议省略 `maxOutputTokens`（返回 `undefined`）。
- 单一事实来源：`discoverProviderModels` 的返回 schema 由 `packages/opencorvus/src/provider/operations.ts` 唯一声明，项目路由与全局路由共用；仅在响应实际包含合法正整数上限时附加 `modelMetadata`，无元数据时保持原 JSON 形态兼容。
- 表单写入沿用 `applyProviderForm` 的“仅提交显式改动（patch semantics）”与并发写保护原则，不覆盖未触及字段（如 `limit.input`、`variants`、`cost`）。
- 同步更新 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/*`、`packages/web/src/content/docs/**/reference/api.mdx`，并保持中英文 i18n、CSS 令牌、typecheck、Overlay 构建与真实可见桌面 GUI（Node.js Playwright, `headless: false`）验收通过。
- 保留工作区中其他无关未提交改动，仅精确提交本任务改动。

### 已读资料与全仓搜索结果
- `packages/opencorvus/src/provider/transform-options.ts`（`OUTPUT_TOKEN_MAX`、`maxOutputTokens`、`sdkOutputBudget`）
- `packages/opencorvus/src/session/llm.ts`（`PreparedRequest`、`LLM.prepare`、`streamText`）
- `packages/opencorvus/src/session/context-budget.ts`（`ContextBudget.capacity`）
- `packages/opencorvus/src/runtime/turn-budget.ts`、`packages/opencorvus/src/runtime/run-error.ts`、`packages/opencorvus/src/agent/worker-settlement.ts`、`packages/opencorvus/src/agent/runner.ts`、`packages/opencorvus/src/orchestrator/agent.ts`
- `packages/opencorvus/src/provider/operations.ts`、`packages/opencorvus/src/server/routes/provider.ts`、`packages/opencorvus/src/server/routes/global-provider-routes.ts`
- `packages/opencorvus/src/provider/models-bootstrap.json`（确认 999 个条目 `output > 64000`，其中 397 个 `output === context`）
- `packages/opencorvus/node_modules/@ai-sdk/{anthropic,openai,openai-compatible,google,amazon-bedrock}/dist/index.js`
- `packages/overlay/src/services/provider-form.ts`、`packages/overlay/src/services/llm.ts`、`packages/overlay/src/components/settings/providers/{fields.ts,model.ts,provider-connections.ts,provider-view-model.tsx,views.tsx}`、`packages/overlay/src/styles/surfaces/settings.09-providers.css`、`packages/overlay/src/i18n/{zh-CN,en-US}.json`
- 现有测试：`packages/opencorvus/test/custom-api-endpoint.test.ts`、`packages/opencorvus/test/prepared-request-budget.test.ts`、`packages/opencorvus/test/provider-helper-chat-hooks.test.ts`、`packages/opencorvus/test/provider/protocol-wire.test.ts`、`packages/overlay/test/provider-form.test.ts`

---

## 实施方案

### 1. 输出上限解析修复（`ProviderTransform.maxOutputTokens`）
- 文件：
  - `packages/opencorvus/src/provider/transform-options.ts`
  - `packages/opencorvus/src/session/context-budget.ts`
  - `packages/opencorvus/src/session/llm.ts`
  - `packages/opencorvus/src/runtime/turn-budget.ts`
  - `packages/opencorvus/src/agent/worker-settlement.ts`
  - `packages/opencorvus/src/agent/runner.ts`
  - `packages/opencorvus/src/orchestrator/agent.ts`
  - `packages/opencorvus/test/fixture/prepared-request-adapter.ts`、`packages/opencorvus/test/fixture/prepared-stream.ts`
- `maxOutputTokens(model: ProviderModel, config?: Pick<Config.Info, "provider">): number | undefined`：
  1. 若用户/配置在 `config.provider[model.providerID].models[model.id].limit.output` 显式声明了正数 `configuredOutput`：直接采用 `configuredOutput`（若同时设置了环境变量 `OPENCORVUS_EXPERIMENTAL_OUTPUT_TOKEN_MAX`，则取二者较小值），不再被 `64,000` 静默截断。
  2. 否则若 `model.limit.output > 0`（来自模型目录/插件）：维持 `Math.min(model.limit.output, OUTPUT_TOKEN_MAX)` 保护目录条目。
  3. 否则（`model.limit.output <= 0`，未声明输出上限）：
     - 若设置了 `Flag.OPENCORVUS_EXPERIMENTAL_OUTPUT_TOKEN_MAX`，返回该环境变量值；
     - 若 `model.api.protocol === "anthropic-messages"`，返回 `OUTPUT_TOKEN_MAX`（避免 `@ai-sdk/anthropic` 将未知模型降级到 `4,096`）；
     - 其余协议返回 `undefined`，省略线协议 `max_tokens` / `max_output_tokens` 交由上游网关默认处理。
- `LLM.prepare` 将 `PreparedRequest.maxOutputTokens` 更新为 `number | undefined`，并直接传递 hook 后的 `params.maxOutputTokens`（不再在 hook 清空为 `undefined` 后被 `?? maxOutputTokens` 掩盖）。
- `ContextBudget.capacity` 在 `effectiveOutputTokens` 与 `ProviderTransform.maxOutputTokens` 均为 `undefined` 时，沿用 `OUTPUT_TOKEN_MAX` 参与有界输出预留（`min(rawOutput, 32_000, floor(context * 0.25))`），不向线协议发送该预留值。

### 2. `/models` 发现提取上下文与输出上限
- 文件：
  - `packages/opencorvus/src/provider/operations.ts`
  - `packages/opencorvus/src/server/routes/provider.ts`
  - `packages/opencorvus/src/server/routes/global-provider-routes.ts`
- 在 `operations.ts` 声明单一共享 schema `DiscoverProviderModelsResult`（新增可选 `modelMetadata?: Record<string, { limit?: { context?: number; input?: number; output?: number } }>`），两条路由共享引用。
- 在 `discoverProviderModels` 中解析响应条目中已声明的正整数上限字段（缺失时不编造）：
  - `context`：`loaded_context_length` > `context_length` > `max_context_length` > `max_model_len` > `context_window` > `limit.context` > `limits.max_context_window_tokens` > `capabilities.limits.max_context_window_tokens` > `top_provider.context_length` >（Google 协议）`inputTokenLimit`；
  - `input`：`max_input_tokens` > `limit.input` > `limits.max_prompt_tokens` > `capabilities.limits.max_prompt_tokens`；
  - `output`：`max_output_tokens` > `max_completion_tokens` > `limit.output` > `limits.max_output_tokens` > `capabilities.limits.max_output_tokens` > `top_provider.max_completion_tokens` >（Google 协议）`outputTokenLimit`。
- 仅当至少一个模型提取到有效上限字段时附带 `modelMetadata`；全无元数据时省略该字段，保持向后兼容。
- 同步生成 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/*` 与 API 参考文档。

### 3. 设置面板自定义模型行支持编辑与发现回填 `context` / `output`
- 文件：
  - `packages/overlay/src/services/provider-form.ts`
  - `packages/overlay/src/components/settings/providers/fields.ts`
  - `packages/overlay/src/components/settings/providers/provider-connections.ts`
  - `packages/overlay/src/components/settings/providers/views.tsx`
  - `packages/overlay/src/styles/surfaces/settings.09-providers.css`
  - `packages/overlay/src/i18n/zh-CN.json`、`packages/overlay/src/i18n/en-US.json`
- 表单数据结构 `ProviderFormValues.modelLimits: ReadonlyMap<string, { context: string; output: string }>`：
  - 从 `config.models[id].limit` 水合初始正整数值（未配置为空字符串）；
  - 正整数校验（`ProviderModelLimitError`），非空非法输入标红并给出本地化错误提示、阻止保存；
  - 点击“发现模型”时，通过 `mergeDiscoveredProviderModelLimits` 仅向当前为空的字段自动回填发现到的 `context`（无 `context` 时回退 `input`）与 `output`，绝不覆盖用户已保存或已手填的值；
  - `applyProviderForm` 仅写入/清除发生变化的 `limit.context` / `limit.output`，保留 `limit.input` 等其他未触及字段；清空且无其他 `limit` 键时删除 `model.limit`。
- 在 `.provider-model-row` 内采用清晰的两段式布局：上行保留 `[模型 ID] [协议选择器] [测试] [删除]`，下行紧凑排列 `[上下文长度]` 与 `[最大输出]` 输入框，保持长模型名（如 `tradingview-gpt-6.3-astra`）与协议下拉框宽敞不挤压。

---

## 验收与测试计划

1. **聚焦正向单元测试**：
   - `packages/opencorvus/test/provider/protocol-resolution.test.ts`（或新增聚焦用例）：验证 `ProviderTransform.maxOutputTokens` 覆盖显式配置 `128_000` 不截断、内置目录 `128_000` 保持 `64_000` 截断、未声明 `limit.output` 时 OpenAI 兼容/Google 返回 `undefined`、Anthropic Messages 返回 `64_000`。
   - `packages/opencorvus/test/prepared-request-budget.test.ts`：端到端验证自定义模型配置 `limit.output: 128_000` 实际发送 `max_tokens: 128000`，以及自定义模型未配置 `limit.output` 时实际请求省略 `max_tokens`。
   - `packages/opencorvus/test/custom-api-endpoint.test.ts` / `protocol-wire.test.ts`：验证 `discoverProviderModels` 正确提取 OpenAI 兼容网关（`context_length` / `max_model_len` / `loaded_context_length` / `max_completion_tokens`）与 Google Gemini（`inputTokenLimit` / `outputTokenLimit`）的 `modelMetadata`，无元数据时省略 `modelMetadata`。
   - `packages/overlay/test/provider-form.test.ts`：验证 `modelLimits` 水合、编辑、清空、非法输入抛出 `ProviderModelLimitError`、保留 `limit.input` 与并发编辑、`mergeDiscoveredProviderModelLimits` 不覆盖已有值。
2. **静态、SDK 与构建校验**：
   - 重新生成 SDK 与 API 文档，运行 `api:routes-check`、`docs:check`、`check:architecture-index`、`check:i18n`、`check:css-tokens`、`typecheck`、`packages/overlay build`、`check:module-topology`。
3. **真实可见 GUI 验收（Node.js Playwright, `headless: false`）**：
   - 启动隔离开发实例（内嵌本地模拟 `/models` 端点返回含 `context_length` 与 `max_output_tokens` 的自定义模型），在真实 `http://127.0.0.1:<port>/ui` 设置 → 模型服务商页面中/英 × 深/浅主题下：
     - 打开自定义服务商编辑表单，点击“发现模型”观察自动回填上下文长度与最大输出，手动编辑并保存，刷新重开确认持久化回显；
     - 人工审视截图确认表单对齐、无挤压、无截断且控制台 0 错误。

---

## 验收结果

- **聚焦正向单元测试**：
  - `packages/opencorvus/test/provider/protocol-resolution.test.ts`：PASS（覆盖显式配置 `128,000` 保留、内置目录 `128,000` 截断为 `64,000`、未声明输出上限时 OpenAI 兼容/Google 返回 `undefined`、Anthropic Messages 保底 `64,000`）
  - `packages/opencorvus/test/prepared-request-budget.test.ts`：20/20 PASS（端到端验证自定义模型显式 `limit.output: 128000` 实际发送 `max_tokens: 128000`，未配置时省略 `max_tokens`）
  - `packages/opencorvus/test/provider/protocol-wire.test.ts` / `custom-api-endpoint.test.ts` / `provider-helper-chat-hooks.test.ts` / `compaction-integrity.test.ts`：全量 PASS（覆盖 OpenAI 兼容与 Google Gemini `/models` 上限提取及无元数据时省略 `modelMetadata`）
  - `packages/overlay/test/provider-form.test.ts`：81/81 PASS（覆盖水合、编辑、清空、非法输入拦截、保留 `limit.input` 与并发写保护、发现仅回填空字段）
- **静态、SDK 与构建校验**：
  - `packages/sdk/js/script/build.ts`、`render-api-md.ts`、`api:routes-check`、`docs:check`、`check:architecture-index`、`check:i18n`（5,545 键对称）、`check:css-tokens`、`check:module-topology`（0 cycles）、`typecheck`（9/9）、`packages/overlay build`（含 `check:renderer-public-surface`）：全部通过。
- **真实可见桌面 GUI 验收（Node.js Playwright, `headless: false`, 1440×900）**：
  - 在隔离服务 `http://127.0.0.1:7878/ui` 上完成 `zh-CN` / `en-US` × `dark` / `light` 4 组完整交互与人工截图核查：
    - 点击“发现模型”自动回填 `tradingview-gpt-6.3-astra`（`1050000` / `128000`），未上报上限的 `local-bare-model` 保持空白并显示 `自动（256K）` / `自动`（英文 `Auto (256K)` / `Auto`）；
    - 输入非法值 `0` 触发语义错误提示并禁用保存按钮；
    - 保存后重新打开与磁盘 `opencorvus.jsonc` 一致持久化 `limit: { context: 1050000, output: 128000 }` 且不为未声明模型伪造 `limit`；
    - 4 组截图对齐清晰、无截断重叠，浏览器控制台 0 报错。
