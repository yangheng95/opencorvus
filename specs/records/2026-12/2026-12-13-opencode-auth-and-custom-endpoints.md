# 接入最新 OpenCode Auth 模块、扩展多方式认证体系与自定义 API 端点可用性审计修复方案

## Recall

- **用户原始要求**：把 opencode 最新的 auth 模块加进来，确保支持足够多的 auth 方式，也要检查添加自定义 api 端点是否可用。
- **验收指标**：
  1. 完整引入上游 `anomalyco/opencode`（`c542d43`）最新 `auth`（Authentication，认证）核心能力与多方式认证体系，保留并兼容 OpenCorvus 既有的跨进程锁、generation CAS（Compare-And-Swap，比较并交换）和 `ProviderOAuthFlowStore` / `ProviderCredentialExchange` 持久轮次安全契约。
  2. 支持全面认证方式：OAuth（Open Authorization，开放授权）2.0 PKCE（Proof Key for Code Exchange，代码交换证明密钥）本地回环回调（动态端口与固定端口+回退端口重试）、OAuth 2.0 Device Code（设备码）、OAuth DPoP（Demonstrating Proof-of-Possession，RFC 9449 演示持有证明）、远程/无头环境粘贴重定向 URL（Uniform Resource Locator，统一资源定位符）提交、API Key（Application Programming Interface Key，应用程序接口密钥）动态表单、外部云 CLI/配置凭据（`external`：Amazon Web Services Profile/Single Sign-On、Google Cloud Application Default Credentials/`gcloud`、Microsoft Entra ID / Azure CLI）、Well-Known 远程组织认证（`.well-known/opencorvus`）以及服务端 OAuth Token（令牌）吊销与 CLI 凭据导出/导入。
  3. 覆盖最新 OpenCode 主流内置 Provider Auth 插件：OpenAI / ChatGPT（Sign in with ChatGPT 动态注册 + RS256 JWKS（JSON Web Key Set，JSON 网页密钥集）校验 + Codex 浏览器/设备码 + API Key）、Google（Sign in with Google AI Ultra DPoP OAuth + Gemini API Key）、Amazon Bedrock（AWS Profile/SSO + Bedrock API Key）、Google Vertex AI & Vertex Anthropic（Google Cloud ADC/gcloud + Express API Key）、Azure（Microsoft Entra ID Azure CLI + API Key）、GitHub Copilot（设备码 + 2026-08-01 API 版本 + `/copilot_internal/user` 权限检查与动态 API 端点）、GitLab Duo（新默认客户端 ID + 旧令牌刷新兼容 + 相对路径 + 个人访问令牌）、Poe（内置 PKCE OAuth 替换外部 `opencode-poe-auth` 依赖）、LiteLLM（`/.well-known/litellm-cli-auth` 动态客户端注册 PKCE OAuth + API Key）、Kong AI Gateway（路由 URL + `apikey` 请求头）、Portkey（网关 URL + `x-portkey-api-key` 请求头）、xAI（浏览器 + 设备码 + API Key + 吊销）、Cloudflare Workers AI / AI Gateway、DigitalOcean、Snowflake Cortex。
  4. 审计并修复添加/编辑/发现模型/测试连接/对话使用自定义 API 端点的全部缺陷，支持多协议（`@ai-sdk/openai-compatible`、`@ai-sdk/anthropic`、`@ai-sdk/openai`、`@ai-sdk/google`）、无密钥本地端点与带密钥端点、全局与项目双作用域，并通过真实 Web UI（User Interface，用户界面）可见窗口交互与截图复核。
  5. 全部聚焦正向测试通过，无新增负向测试或 UI 自动化测试；`typecheck`、`api:routes-check`、`docs:check`、`check:module-topology`、`check:package-topology`、`check:architecture-index` 与 SDK（Software Development Kit，软件开发工具包）生成一致；仅提交本任务改动并合并远端后自动 push。
- **硬约束**：
  - 单一事实来源：不保留旧兼容双源（移除 `opencode-poe-auth` 外部包依赖改用仓内内置 Poe 插件；统一 OpenCorvus 品牌 OAuth 回调页替换分散硬编码的 OpenCode HTML）。
  - 既有 `auth.json` 凭据必须无损可读（不要求用户清空凭据文件）。
  - 所有 LLM（Large Language Model，大语言模型）请求保持流式。
  - 新增/修改 UI 文案全部接入 `en-US.json` 与 `zh-CN.json`。
  - 严禁新增/运行 UI 自动化测试，UI 验收必须在可见 GUI（Graphical User Interface，图形用户界面）窗口（Windows 下使用 Node.js Playwright）实操并人工查看截图。
  - 保留工作区既有无关未提交改动，不混入本次提交。
- **已读资料与全仓搜索结果**：
  - 上游 `anomalyco/opencode @ c542d43` 稀疏检出至 scratch 目录并完整阅读：`packages/core/src/{credential,integration,wellknown,provider}.ts`、`oauth/{loopback,dpop,redirect,page}.ts`、`plugin/provider/{chatgpt,openai,google-ai-plan,amazon-bedrock,google-vertex,azure,github-copilot,gitlab,poe,litellm,kong,portkey,xai,cloudflare-*,digitalocean,snowflake-cortex,openrouter}.ts`、`packages/cli/src/commands/handlers/auth/*.ts`。
  - 仓内阅读：`specs/current/architecture/06-provider.md`、`packages/plugin/src/index.ts`、`packages/opencorvus/src/auth/index.ts`、`packages/opencorvus/src/provider/{auth,provider,vendor,operations,credential-exchange,oauth-flow-store,models,model-schema,transform}.ts`、`packages/opencorvus/src/plugin/{index,oauth-lifecycle,openai/codex,github-copilot/copilot,gitlab,xai,azure,cloudflare,digitalocean,snowflake-cortex}.ts`、`packages/opencorvus/src/server/routes/{auth,provider,global}.ts`、`packages/opencorvus/src/cli/cmd/auth.ts`、`packages/opencorvus/src/session/{context-budget,llm}.ts`、`packages/overlay/src/components/settings/ProvidersPanel.tsx`、`packages/overlay/src/components/ComposerModelSelector.tsx`、`packages/overlay/src/services/{llm,provider-form,provider-save,provider-mutation,composer-model}.ts`、`packages/overlay/src/i18n/{en-US,zh-CN}.json`、`packages/sdk/js/script/build.ts`、`packages/opencorvus/script/check/routes.ts`。
  - 全仓搜索确认：`packages/web/test/platform-facts.test.ts` 校验 `models-bootstrap.json` 键数量，因此新内置插件服务商（如 `litellm`/`kong`/`portkey`/`digitalocean`）应由插件 `provider` 声明注入而非随意改写 `models-bootstrap.json` 键数；`packages/web/src/content/docs/{,zh-cn/}plugins.mdx` 提及 `opencode-poe-auth`，需同步更新。

## 一、深度分析与影响面

### 1.1 上游 OpenCode Auth 模块与 OpenCorvus 差异分析

1. **可观察现象**：
   - OpenCorvus 当前内置 Auth 插件停留在旧版 `opencode @ 8e2d422f`，仅有 `oauth` / `api` / `wellknown` 三种凭据类型，且 `ProviderAuth.Method` 仅支持 `"oauth" | "api"`，无法承载外部云凭据（AWS Profile/SSO、Google Cloud ADC、Azure CLI Entra ID）。
   - 缺少最新 OpenCode 的核心认证能力：OAuth DPoP（RFC 9449）、远程/无头粘贴重定向 URL、统一回调 HTML 页（当前 5 个插件各自内联且硬编码 `OpenCode` 品牌文案）、ChatGPT Token-Sharing 登录、Google AI Ultra 登录、Amazon Bedrock / Google Vertex / LiteLLM / Kong / Portkey 认证插件、退出登录时的远端 Token 吊销，以及 Web UI 断开连接入口和 CLI `well-known` / `export` / `import`。
   - `PoeAuthPlugin` 仍通过外部包 `opencode-poe-auth@0.0.1` 引入，未统一到仓内 OAuth 生命周期与 OpenCorvus 品牌页。
2. **数据与控制流根因**：
   - `Auth.Info` 未提供 `external` 凭据变体，也未给 `Oauth` 留出 `methodID` 与 `metadata` 扩展字段，导致多 OAuth 方法（如 OpenAI 同时拥有 ChatGPT Token-Sharing 与 Codex Browser/Device）及无密钥外部认证方法（AWS Profile、GCP ADC、Azure CLI）无法无歧义存储与分派。
   - `ProviderAuth.execute` 强约束 `method.type === "api"` 且前端 `runProviderAuthMethod` 与 CLI `handlePluginAuth` 强行弹出 API Key 密码框，导致无需密钥的外部凭据流无法工作。
   - `ProviderAuth.callback` 仅在 `method === "code"` 时接收用户输入，不支持在 `"auto"` 回环流中同时通过粘贴重定向 URL 提交授权码，远程 SSH/容器/受限浏览器场景下容易卡死等待回环超时。
   - `AuthRoutes` `DELETE /auth/:providerID` 与 CLI `auth logout` 直接删除本地条目，未触发插件 `revoke` 钩子；Web UI `ProvidersPanel.tsx` 未暴露非自定义服务商的“断开连接”按钮。
   - `provider.ts` 中 `globalBuildOptions` 设定 `includeCustomLoaders: false`，导致全局作用域（未打开项目）下依赖 `CUSTOM_LOADERS` 的云服务商（Bedrock、Vertex、Azure、GitLab、Snowflake、Cloudflare）无法完整加载与测试；同时 `mergeProvider` 在 `database[providerID]` 缺失时静默忽略（如 `litellm`/`kong`/`portkey`/`digitalocean` 未在 `models-bootstrap.json` 出现）。

### 1.2 自定义 API 端点端到端审计发现

经逐层追踪 `ProvidersPanel.tsx` → `provider-form.ts` → `PATCH /config` & `PATCH /global/config` → `PUT /auth/:id` → `operations.ts`（`discoverProviderModels` / `testProviderConnection`）→ `provider.ts`（`buildState` / `getSDK` / `getLanguage`）→ `ComposerModelSelector.tsx` → `session/llm.ts` 与实测运行，发现以下真实问题与缺口：

1. **缺失 API 协议 / SDK 选择（`npm`）**：
   - `ProviderFormValues`（`packages/overlay/src/services/provider-form.ts`）与 `ProvidersPanel.tsx` 未暴露 `npm` 字段，所有界面新增自定义端点都隐式落回 `@ai-sdk/openai-compatible`，用户无法通过 UI 接入 Anthropic 兼容代理（`@ai-sdk/anthropic`）、OpenAI Responses 代理（`@ai-sdk/openai`）或 Google Gemini 代理（`@ai-sdk/google`）。
2. **模型发现接口仅按 OpenAI 格式请求**：
   - `discoverProviderModels`（`packages/opencorvus/src/provider/operations.ts`）固定使用 `Authorization: Bearer <key>` 并只解析 `{ data: [{ id }] }`。若自定义端点采用 `@ai-sdk/anthropic`，`/models` 需要 `x-api-key` 与 `anthropic-version: 2023-06-01`；若采用 `@ai-sdk/google`，`/models` 使用 `x-goog-api-key` 且返回 `{ models: [{ name: "models/..." }] }`。
3. **自定义服务商在 UI 中不显示状态徽章，且无法直观判断“已连接 / 需填写模型 / 测试失败”**：
   - `ProvidersPanel.tsx:1089` 写成 `const status = canAuthenticate ? providerState(id) : null`，因为自定义服务商没有内置认证插件（`canAuthenticate === false`），导致状态徽章被永久隐藏，即便连接已就绪或测试失败也不显示状态。
4. **`testProviderConnection` 对 OpenAI OAuth 的分支过宽**：
   - `operations.ts:218` 仅判断 `providerID === "openai" && auth?.type === "oauth"` 就当作 Codex 后端（去掉 `maxOutputTokens` 并走 `instructions`），引入 `chatgpt-token-sharing` 后须按 `auth.methodID` 精确区分 Codex 端点与直接 `api.openai.com/v1` 端点。
5. **已验证正常的路径（显式排除）**：
   - 自定义模型未填写 `limit.context` / `limit.output`（默认 `0`）时，`ContextBudget.capacity`（`session/context-budget.ts:20`）与 `ProviderTransform.maxOutputTokens`（`provider/transform.ts:1307`）均正确回退至 `256_000` 和 `OUTPUT_TOKEN_MAX`，不会触发虚假上下文溢出。
   - `@ai-sdk/openai-compatible` 在无 API Key 情况下经实测可直接发起本地流式请求（Ollama / vLLM / LM Studio 可用）；`@ai-sdk/openai` / `@ai-sdk/anthropic` / `@ai-sdk/google` 在无密钥且无对应环境变量时会明确抛出 `AI_LoadAPIKeyError`，配置了 API Key 或自定义 `env` 后由 `provider.ts:935` 注入 `options.apiKey` 正常工作。

### 1.3 影响面清单

- **公共契约与 Schema**：
  - `packages/plugin/src/index.ts`（`AuthHook`、`AuthOAuthResult`、`ProviderHook`）
  - `packages/opencorvus/src/auth/index.ts`（`Auth.Oauth`、`Auth.External`、`Auth.Info`）
  - `packages/opencorvus/src/provider/auth.ts`（`ProviderAuth.Method`、`ProviderAuth.Authorization`、`ProviderAuth.execute`、`ProviderAuth.callback`、`ProviderAuth.revoke`）
  - `packages/opencorvus/src/server/routes/{auth,provider,global}.ts`（新增可选字段 `npm` 于 `discover-models`；`DELETE /auth/:providerID` 支持吊销；需重新生成 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/**` 与 `docs/api` 文档）
- **核心模块与内置插件**：
  - 新增 `packages/opencorvus/src/auth/{oauth-page,oauth-loopback,oauth-dpop,oauth-redirect,jwks,wellknown}.ts`
  - 新增/升级 `packages/opencorvus/src/plugin/{openai/codex,google-ai-plan,amazon-bedrock,google-vertex,azure,github-copilot/copilot,gitlab,poe,litellm,kong,portkey,xai,cloudflare,digitalocean,snowflake-cortex}.ts`
  - 更新 `packages/opencorvus/src/plugin/index.ts`、`packages/opencorvus/src/provider/{provider,vendor,operations}.ts`、`packages/opencorvus/src/cli/cmd/auth.ts`
  - 移除 `packages/opencorvus/package.json` 中的 `opencode-poe-auth` 依赖
- **前端 Overlay UI 与国际化**：
  - `packages/overlay/src/services/{llm,provider-form}.ts`
  - `packages/overlay/src/components/settings/ProvidersPanel.tsx`
  - `packages/overlay/src/i18n/{en-US,zh-CN}.json`
- **文档与测试**：
  - 更新 `packages/web/src/content/docs/{,zh-cn/}plugins.mdx` 与 `specs/current/architecture/06-provider.md`（若公共契约变化，保留原工作区未提交行）
  - 新增聚焦正向单测与集成测试（零负向测试、零 UI 自动化测试）

## 二、实施方案

### 阶段 1：核心 Auth 原语与数据契约升级

1. **`packages/opencorvus/src/auth/index.ts`**：
   - `Auth.Oauth` 增加可选 `methodID: z.string().optional()` 与 `metadata: z.record(z.string(), z.unknown()).optional()`，完全兼容旧 `auth.json` 中的 `accountId` / `enterpriseUrl`。
   - 新增 `Auth.External`：`{ type: "external", methodID: z.string(), metadata: z.record(z.string(), z.string()).optional() }`。
   - `Auth.Info` 更新为 `z.discriminatedUnion("type", [Oauth, Api, External, WellKnown])`。
2. **新增共享 OAuth / Auth 原语（`packages/opencorvus/src/auth/`）**：
   - `oauth-page.ts`：统一 OpenCorvus 品牌回调 HTML 页（`success` / `error` / `cancelled` / `bootstrap`），自动转义防 XSS（Cross-Site Scripting，跨站脚本）。
   - `oauth-loopback.ts`：PKCE S256 生成、随机态生成、回环服务绑定（支持动态端口 `0` 或固定端口+重试+备选端口+可读 `EADDRINUSE` 提示）、保持响应挂起直到令牌交换完成再返回真实成功/失败页。
   - `oauth-dpop.ts`：基于 WebCrypto ES256（P-256）的 RFC 9449 DPoP 密钥对与签名证明生成。
   - `oauth-redirect.ts`：解析用户粘贴的重定向 URL（兼容查询串与 fragment）并校验 `state` / `error` / `code`，直接结算等待中的回环回调。
   - `jwks.ts`：基于 `node:crypto` 的远程 JWKS 拉取与 RS256 ID Token 签名及声明校验（无需新增第三方依赖）。
   - `wellknown.ts`：组织级 `/.well-known/opencorvus`（及向后读取 manifest 结构）获取、校验与执行辅助。

### 阶段 2：Plugin / ProviderAuth / Provider 状态契约扩展

1. **`packages/plugin/src/index.ts`**：
   - `AuthHook` 增加可选 `revoke?(auth: Auth): Promise<void>`；`methods` 增加 `type: "external"` 变体与可选 `id?: string`；`prompts` 的 `select` 增加可选 `allowCustom?: boolean`、`text` 增加可选 `defaultValue?: string` / `description?: string`。
   - `AuthOAuthResult` 增加可选 `notice?: string`；`"auto"` 变体增加可选 `submit?: (redirectInput: string) => void`。
   - `ProviderHook` 增加可选 `register?: () => Omit<Provider, "models"> & { models?: Record<string, Model> }`，使未收录在 `models-bootstrap.json` 的内置认证插件（如 `litellm`、`kong`、`portkey`、`digitalocean`）在离线/初始目录中也可见且可认证，同时不破坏 `models-bootstrap.json` 平台事实计数。
2. **`packages/opencorvus/src/provider/auth.ts`**：
   - `ProviderAuth.Method` 扩展 `type: z.union([z.literal("oauth"), z.literal("api"), z.literal("external")])` 及可选 `id`。
   - `ProviderAuth.Authorization` 扩展可选 `notice: z.string().optional()` 与 `supportsPaste: z.boolean().optional()`。
   - `ProviderAuth.callback` 在 `method === "auto"` 且 `input.code?.trim()` 非空、执行器支持 `submit` 时，先投喂 `submit(input.code)` 再等待原有单次结算流程，确保远程粘贴 URL 与本地回环共享同一持久轮次与凭据交换锁。
   - `ProviderAuth.execute` 同时支持 `"api"` 与 `"external"`（后者存储 `{ type: "external", methodID, metadata }` 而非强制 API Key）。
   - `ProviderAuth.revoke(providerID, scope?)`：读取当前凭据并调用对应插件 `auth.revoke`（5 秒超时，失败仅记录警告，绝不阻塞本地凭据删除）。
3. **`packages/opencorvus/src/provider/provider.ts` & `vendor.ts`**：
   - 在 `buildState` 中：
     - 先消费插件 `hook.provider?.register?.()`，仅当 `database[id]` 缺失时补充基础声明，确保 `litellm`/`kong`/`portkey`/`digitalocean` 在目录和全局/项目视图均可发现与连接。
     - 让 `plugin.auth.loader` 同时能访问当前 `environment` 与 `config`，在全局和项目双作用域下均可无损装配 `amazon-bedrock`、`google-vertex`、`azure`、`google`、`openai`、`litellm`、`kong`、`portkey` 等。
     - 在 `vendor.ts` 中让 `amazon-bedrock`、`google-vertex`、`google-vertex-anthropic`、`azure` 同时读取 `Auth.External` 元数据（`profile`、`region`、`project`、`location`、`resourceName`），并让 `google-vertex` 支持 Express API Key 模式。

### 阶段 3：完整移植与升级最新 OpenCode Provider Auth 插件

1. **OpenAI (`plugin/openai/codex.ts`)**：
   - 方法 1：`Sign in with ChatGPT`（`chatgpt-token-sharing`，动态客户端注册 `dynamic_agent_client`，随机回环端口 `/auth/callback`，RS256 JWKS ID Token 验签，直连 `https://api.openai.com/v1`，会话亲和头 `session-id`/`thread-id`/`x-client-request-id`，自动刷新与 `/oauth/revoke` 吊销，支持粘贴重定向 URL）。
   - 方法 2：`ChatGPT Pro/Plus (browser)`（`chatgpt-browser`，Codex PKCE，端口 `1455` 冲突时取消重试并回退 `1457`，支持粘贴重定向 URL）。
   - 方法 3：`ChatGPT Pro/Plus (headless)`（`chatgpt-headless`，Codex Device Code）。
   - 方法 4：`OpenAI API key`（`api`）。
2. **Google (`plugin/google-ai-plan.ts`)**：
   - 方法 1：`Sign in with Google (AI Ultra)`（OAuth PKCE + RFC 9449 DPoP ES256 证明 + `use_dpop_nonce` 与 `invalid_dpop_proof` 时钟偏移双重试 + 登录后即刻验证刷新 + 条款 `notice` + 粘贴重定向 URL + `/revoke` + 自定义 `fetch` 替换 `x-goog-api-key` 为 `Authorization: Bearer` 并在 401 时单次刷新重试；OAuth 桌面客户端凭据通过 `OPENCORVUS_GOOGLE_OAUTH_CLIENT_ID` / `OPENCORVUS_GOOGLE_OAUTH_CLIENT_SECRET` 注入，不在仓库硬编码第三方客户端密钥）。
   - 方法 2：`Gemini API key`（`api`）。
3. **Amazon Bedrock (`plugin/amazon-bedrock.ts`)**：
   - 方法 1：`AWS profile (SSO or named profile)`（`external`，自动扫描 `AWS_CONFIG_FILE` / `~/.aws/config` 与 `AWS_SHARED_CREDENTIALS_FILE` / `~/.aws/credentials` 的 profile 列表 + 区域选择/输入；`loader` 使用 `@aws-sdk/credential-providers` `fromNodeProviderChain({ profile })`）。
   - 方法 2：`Bedrock API key`（`api`，Bearer Token + 可选区域）。
4. **Google Vertex AI (`plugin/google-vertex.ts`)**：
   - 覆盖 `google-vertex` 与 `google-vertex-anthropic`。
   - 方法 1：`Google Cloud credentials (gcloud auth or environment)`（`external`，按 `CLOUDSDK_CONFIG` / `%APPDATA%\gcloud` / `~/.config/gcloud` 扫描项目与默认区域及 `application_default_credentials.json`）。
   - 方法 2：`Vertex Express API key`（`api`，`GOOGLE_VERTEX_API_KEY`）。
5. **Azure (`plugin/azure.ts`)**：
   - 方法 1：`Microsoft Entra ID (Azure CLI)`（`external`，检测 `az` CLI 可用性，收集 `resourceName`，在自定义 `fetch` 中通过 `az account get-access-token` 按目标主机选择 `cognitiveservices` 或 `ai.azure.com` scope 并缓存令牌）。
   - 方法 2：`API key`（`api`，收集 `resourceName`；同时兼容 `AZURE_COGNITIVE_SERVICES_API_KEY`）。
6. **GitHub Copilot (`plugin/github-copilot/copilot.ts`)**：
   - 升级 `X-GitHub-Api-Version: 2026-08-01`，设备码登录后查询 `/copilot_internal/user` 校验 `chat_enabled` 权限并保存 `metadata.apiEndpoint`，兼容 `COPILOT_GITHUB_TOKEN`。
7. **GitLab Duo (`plugin/gitlab.ts`)**：
   - 升级上游新默认 OAuth `client_id`（刷新旧令牌无 `metadata.clientID` 时兼容旧 ID），保留实例相对路径，接入统一 OpenCorvus 回调页、粘贴重定向 URL 与 `/oauth/revoke` 吊销。
8. **Poe (`plugin/poe.ts`)**：
   - 全新仓内内置 PKCE OAuth（`https://poe.com/oauth/authorize` → `https://api.poe.com/token`，`scope=apikey:create`，支持粘贴重定向 URL）+ `Poe API key`，彻底移除 `opencode-poe-auth` 依赖。
9. **LiteLLM (`plugin/litellm.ts`)**：
   - `Sign in with LiteLLM`（发现 `/.well-known/litellm-cli-auth`、同源安全校验、动态客户端注册、PKCE S256、令牌轮换刷新、吊销与粘贴重定向 URL）+ `LiteLLM API key`（代理 URL 提示）。
10. **Kong AI Gateway (`plugin/kong.ts`) & Portkey (`plugin/portkey.ts`)**：
    - `Kong API key`（路由 URL + `apikey` 认证头转换 + 8KB body/ACL 错误提示）。
    - `Portkey API key`（可选自托管网关 URL + `x-portkey-api-key` 请求头注入）。
11. **xAI、Cloudflare、DigitalOcean、Snowflake Cortex**：
    - 统一接入 `oauth-page.ts`（OpenCorvus 品牌）与 `oauth-redirect.ts`（粘贴重定向 URL）；xAI 补齐 `referrer=opencode`、JWT `exp` 解析与 `/oauth/revoke`；Cloudflare 补齐 `CLOUDFLARE_WORKERS_AI_TOKEN` / `CLOUDFLARE_API_TOKEN` 并隐藏已有配置提示；DigitalOcean/Snowflake 补齐账户规范化与自定义 `provider` 注册。

### 阶段 4：路由、CLI、SDK 与自定义 API 端点增强

1. **服务端路由（`auth.ts`、`provider.ts`、`global.ts`）**：
   - `DELETE /auth/:providerID` 先调用 `ProviderAuth.revoke(providerID)` 再执行 `Auth.remove(providerID)`。
   - `/provider/discover-models` 与 `/global/providers/discover-models` 新增可选 `npm?: string` 参数，在 `operations.ts` 中按协议适配发现请求：
     - `@ai-sdk/anthropic`：`x-api-key` + `anthropic-version: 2023-06-01`，解析 `data[].id`
     - `@ai-sdk/google`：`x-goog-api-key`，解析 `models[].name`（去除 `models/` 前缀）或 `data[].id`
     - 默认（`@ai-sdk/openai-compatible` / `@ai-sdk/openai`）：`Authorization: Bearer <key>`，解析 `data[].id`
   - `operations.ts` `testProviderConnection` 精确识别 Codex OAuth（仅在 `auth.type === "oauth"` 且 `auth.methodID !== "chatgpt-token-sharing"` 时省略 `maxOutputTokens` 并走 Codex 选项），使 ChatGPT Token-Sharing 与其他全部新插件都能正确通过连接测试。
2. **CLI (`packages/opencorvus/src/cli/cmd/auth.ts`)**：
   - `handlePluginAuth` 支持 `type: "external"`（不提示 API Key）、展示 `authorization.notice`、支持远程粘贴重定向 URL。
   - `opencorvus auth login [target]` 支持直接指定服务商 ID 或 `https://...` well-known URL。
   - `opencorvus auth logout` 调用 `ProviderAuth.revoke` + `Auth.remove`。
   - 新增 `opencorvus auth export [provider]` 与 `opencorvus auth import`（从标准输入/文件导入校验后写入 `Auth`）。
3. **重新生成 OpenAPI 与 SDK**：
   - 运行 `bun run --cwd packages/sdk/js build` 与 `bun run docs:api`，确保 `api:routes-check` 与 `docs:check` 全绿。

### 阶段 5：Overlay Web UI 升级与本地化

1. **`packages/overlay/src/services/llm.ts`**：
   - `AuthMethodItem.type` 扩展为 `"oauth" | "api" | "external"`。
   - `runProviderAuthMethod` 支持 `"external"` 直接执行 `executeProviderAuth` 而不弹出 API Key 密码框；支持显示 OAuth `notice` 并在 `supportsPaste` 场景提供粘贴重定向 URL 的提交能力。
   - 新增 `disconnectProviderAuth(providerID, options)` 调用 `DELETE auth/:providerID`。
2. **`packages/overlay/src/services/provider-form.ts` & `ProvidersPanel.tsx`**：
   - `ProviderFormValues` 新增 `npm` 字段，支持在自定义 API 端点表单中直接选择 API 协议：
     - OpenAI Compatible (`@ai-sdk/openai-compatible`)
     - Anthropic Compatible (`@ai-sdk/anthropic`)
     - OpenAI Responses (`@ai-sdk/openai`)
     - Google Gemini (`@ai-sdk/google`)
   - `handleDiscoverModels` 传递当前所选 `npm`；编辑自定义端点时回填已保存的 `npm`；新建时默认 `@ai-sdk/openai-compatible`。
   - 自定义服务商列表行展示协议标签与真实状态徽章（Connected / Configured / Error），不再因 `!canAuthenticate` 隐藏。
   - 目录服务商行在已连接或已保存凭据时提供显式“断开连接 / Disconnect”按钮，支持一键退出并吊销 OAuth 令牌。
3. **国际化（`packages/overlay/src/i18n/en-US.json` & `zh-CN.json`）**：
   - 补齐全部新增文案（外部凭据方式说明、协议选择器名称与选项、断开连接按钮及确认提示、OAuth 粘贴链接提示与错误提示等），保证中英文完整覆盖。

## 三、验证与交付计划

1. **聚焦正向单测与集成测试**（无负向测试、无 UI 自动化测试）：
   - OAuth 核心原语测试（PKCE、DPoP ES256 证明签名与验签、粘贴重定向 URL 解析、RS256 JWKS 验签、OpenCorvus 回调页转义）。
   - `Auth` 存储测试（`external`、`oauth` 含 `methodID`/`metadata`、旧版 `auth.json` 无损兼容读取）。
   - 插件与 `ProviderAuth` 测试（ChatGPT OAuth + 吊销、Google AI Ultra DPoP OAuth + nonce/时钟重试、Bedrock AWS Profile 解析与加载、Google Vertex gcloud/ADC 解析与加载、Azure CLI Entra ID 令牌铸造与缓存、LiteLLM well-known PKCE、Poe PKCE、Kong `apikey` 请求头、Portkey `x-portkey-api-key` 请求头、GitHub Copilot 权限校验与动态端点、GitLab 客户端 ID 与路径保留、粘贴重定向 URL 结算）。
   - 自定义 API 端点端到端测试：通过 HTTP API 创建 OpenAI 兼容（无密钥与带密钥）和 Anthropic 兼容自定义端点，模型发现、连接测试、真实流式对话补全、编辑、删除（覆盖全局与项目作用域）。
2. **仓内静态与契约检查**：
   - `bun run typecheck`
   - `bun run api:routes-check`
   - `bun run docs:check`
   - `bun run check:module-topology`
   - `bun run check:package-topology`
   - `bun run check:architecture-index`
3. **真实 Web UI 视觉与交互验收**（可见 GUI 窗口 + Node.js Playwright + 截图人工复核）：
   - 启动本地开发模式服务器并打开可见浏览器访问 `http://localhost:<port>/ui`。
   - 在设置 → 模型服务商页面验证：
     - 展示所有新增/升级的认证方式（OpenAI/ChatGPT、Google AI Ultra、Amazon Bedrock、Google Vertex、Azure、LiteLLM、Poe、GitHub Copilot、GitLab、xAI、Kong、Portkey 等）与中英文界面本地化；
     - 完整演练添加自定义 API 端点（连接本地真实回环 OpenAI 兼容服务器与 Anthropic 兼容服务器）→ 点击“发现模型” → 保存 → 点击“测试连接”通过 → 在对话模型选择器中可见并完成真实流式对话 → 编辑与删除清理；
     - 截图并通过 `read_file` 人工视觉检查布局、对比度、对齐与文案无缺陷。
4. **Git 交付**：
   - 检查 `git status --short` 与 `git diff`，仅暂存本次任务文件，保留既有无关脏文件。
   - 提交（不绕过 hook），拉取远端并 `merge origin/main`（不使用 rebase/force），复核待推送提交集后自动 `git push`。

## 四、实际验证结果

- **类型与架构/契约检查**：
  - `bun run typecheck`（含 `check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:expert-squad-types` 及全部工作区包）通过。
  - `bun run api:routes-check`（36 文件 6 条规则）、`bun run docs:check`（362 ops / 26 groups）、`bun run check:module-topology`、`bun run check:package-topology`（`bun.lock` 已同步）、`bun run check:architecture-index` 全部通过。
  - `bun run --cwd packages/overlay check:i18n`、`check:css-tokens`、`build`（含 `check:renderer-surface`）全部通过。
- **聚焦正向测试**：
  - `packages/opencorvus`（`bun run --cwd packages/opencorvus test`）：12 个测试文件全部通过（含新增 `test/opencode-auth-methods.test.ts` 17/17、`test/custom-api-endpoint.test.ts` 3/3，以及全部既有认证/OAuth/发现/连接测试回归）。
  - `packages/overlay` 服务层单测（`provider-form.test.ts`、`provider-auth-authority.test.ts`、`llm-auth-cancel.test.ts`）：68/68 通过。
  - `packages/web/test/platform-facts.test.ts`：2/2 通过。
- **可见浏览器 Web UI 视觉与交互验收**：
  - 在隔离 `OPENCORVUS_HOME` 启动真实 OpenCorvus 服务（`/ui`）与本地多协议回环模拟端，通过 Node.js Playwright 可见窗口（`headless: false`）完成操作并人工复核 6 张中英文截图：
    - OpenAI 4 种认证方式弹窗（含 `Sign in with ChatGPT` 默认优选）、Amazon Bedrock 外部云凭据方式弹窗及全部内置目录项可见；
    - 无密钥 OpenAI 兼容端点与带密钥 Anthropic 协议（`@ai-sdk/anthropic`）自定义端点的协议选择、模型发现、保存、真实流式连接测试（`Connection OK`）与状态徽章展示正常；
    - 简体中文（`zh-CN`）本地化完整，Poe 目录服务商“连接 / 断开连接”双确认流程正常，控制台零报错。
