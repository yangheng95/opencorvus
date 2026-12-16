# 本地 Auth、API Key 与可用模型全生态自动扫描及无感引导方案

> 日期：2026-12-16
> 范围：`packages/opencorvus`（`provider/discovery.ts`、`server/routes/{provider,global}.ts`、`cli/cmd/auth.ts`）、`packages/sdk`、`packages/overlay`（`services/provider-discovery.ts`、`components/ProviderDiscoveryBanner.tsx`、`components/settings/ProvidersPanel.tsx`、`components/App.tsx`、`main.tsx`、`i18n/{en-US,zh-CN}.json`、`styles/surfaces/{conn-banner,settings}.css`）与架构文档

## Recall

- **用户原始要求**：
  1. 「帮我做一个功能，自动扫描用户安装的支持auth和api key，自动提示进行auth或者自动提示模型可以用。把这个需求的想清楚再做，不要出现遗漏和bug」
  2. 「调查资料，参考成熟方案做」
  3. 经结构化确认的三项核心产品与安全决策：
     - **扫描范围**：全量本地生态，覆盖 ① 进程环境变量及系统/Shell 配置文件（Windows `HKCU\Environment`、POSIX/Fish/PowerShell 配置文件与 `.env`）中的 API Key（Application Programming Interface Key，应用程序接口密钥）；② 本地已安装的 AI/云 CLI（Command-Line Interface，命令行界面）与凭据配置（OpenAI Codex CLI、Anthropic Claude Code、Google Gemini CLI、GitHub `gh` / GitHub Copilot、GitLab `glab`、Amazon Web Services CLI `~/.aws`、Google Cloud SDK `gcloud` Application Default Credentials、Microsoft Azure CLI `az`、OpenCode CLI、xAI Grok CLI、DigitalOcean `doctl`、Cloudflare `wrangler`、Snowflake `snow`/`snowsql`、LiteLLM）；③ 本地模型推理服务（Ollama、LM Studio）。
     - **安全与生效策略**：分级安全策略——进程环境已生效的凭据直接提示“模型已可用（一键选用）”；外部 CLI 配置文件凭据、未注入当前进程的环境变量、本地模型服务与待登录 CLI 绝不静默后台复制第三方密钥落盘，而是提示“一键认证 / 一键确认接入”，经用户显式点击后再接入并提示模型可用。
     - **交互呈现形态**：会话区非打断式聚合引导卡（位于输入框正上方会话列内，与输入框同宽对齐，支持逐项/全部忽略且忽略指纹跨重启持久化，出现新安装或新密钥时自动再提示）+「设置 → 模型服务商」本地环境扫描面板与手动“重新扫描”入口 + CLI `opencorvus auth scan`。
- **已读资料、全仓搜索与行业成熟方案调研**：
  - **仓内架构与实现核查**：
    - `specs/current/architecture/06-provider.md`、`specs/current/architecture/07-panel.md`、`specs/records/2026-12/2026-12-13-opencode-auth-and-custom-endpoints.md`、`specs/records/2026-12/2026-12-13-project-memory-banner-conversation-placement.md`。
    - `packages/opencorvus/src/auth/index.ts`、`packages/opencorvus/src/provider/{provider,auth,vendor,operations,models}.ts`、`packages/opencorvus/src/plugin/{index,openai/codex,google-ai-plan,amazon-bedrock,google-vertex,azure,github-copilot/copilot,gitlab,poe,litellm,xai,cloudflare,digitalocean,snowflake-cortex}.ts`、`packages/opencorvus/src/server/routes/{provider,global}.ts`、`packages/opencorvus/src/cli/cmd/auth.ts`。
    - `packages/overlay/src/{main.tsx,store/app.ts,store/settings.ts,services/init.ts,services/config-load.ts,services/llm.ts,services/composer-model.ts,services/clipboard-api-key-prompt.ts,components/App.tsx,components/ProjectMemoryBanner.tsx,components/ComposerModelSelector.tsx,components/settings/ProvidersPanel.tsx}`。
    - 门禁脚本：`packages/opencorvus/script/check/{routes,module-topology,package-topology,architecture-index}.ts`、`packages/overlay/script/{check-i18n,check-css-token-usage,check-renderer-public-surface}.ts`。
  - **行业成熟方案调研结论（Zed AI、Block Goose、Continue.dev、OpenCode、Codex CLI、Claude Code、Gemini CLI、Ollama、LM Studio）**：
    1. **禁止从桌面 GUI（Graphical User Interface，图形用户界面）启动交互式登录 Shell（如 `zsh -lic` / `bash -ic` / 加载 `$PROFILE` 的 `pwsh`）提取环境变量**：交互式 Shell 极易因 `ssh-add` 密码输入、GPG 弹窗、Conda/NVM 初始化或云盘配置文件阻塞而永久挂起后台进程。成熟桌面工具均采用**静态声明式解析**（只读解析 `~/.zshenv`、`~/.zprofile`、`~/.zshrc`、`~/.bash_profile`、`~/.bashrc`、`~/.profile`、`~/.config/environment.d/*.conf`、`~/.config/fish/config.fish`、PowerShell `profile.ps1` 与 `.env` 中的静态赋值，跳过命令替换 `$(...)` 与占位符）并在 Windows 下配合无交互 `reg.exe query HKCU\Environment`（有界超时）。
    2. **本地模型服务（Ollama / LM Studio）必须剔除纯向量嵌入（Embedding）模型并限定回环地址**：Ollama 通过 `GET http://127.0.0.1:11434/api/tags` + `POST /api/show` 读取官方 `capabilities`（如 `["completion", "tools", "vision", "thinking"]`），精确剔除仅含 `"embedding"` 的模型（如 `nomic-embed-text`、`bge-m3`）并提取真实工具调用/视觉/思考能力与上下文窗口；LM Studio 优先读取 `GET http://127.0.0.1:1234/api/v0/models`（按 `type === "llm" | "vlm"` 过滤 `embeddings` 并获取 `max_context_length`），兼容回退 `/v1/models`。后台自动探测严格锁定本机回环地址（`127.0.0.1` / `localhost` / `::1`），杜绝 SSRF（Server-Side Request Forgery，服务端请求伪造）出站探测，且优先直连 `127.0.0.1` 规避 Windows `localhost` IPv6 2 秒回退延迟。
    3. **第三方 CLI 凭据兼容与代理端点联动**：
       - OpenAI Codex CLI（`~/.codex/auth.json`）存在 `OPENAI_API_KEY` 字符串与 `tokens.{access_token,refresh_token,account_id}` 两种格式，且其官方公共 OAuth（Open Authorization，开放授权）`CLIENT_ID`（`app_EMoamEEZ73f0CkXaXp7hrann`）与 OpenCorvus `CodexAuthPlugin` 完全一致；使用系统钥匙串模式时则降级为引导一键浏览器 OAuth。
       - Anthropic Claude Code（`~/.claude/settings.json` 与 `~/.claude.json`）常同时配置 `env.ANTHROPIC_API_KEY` / `env.ANTHROPIC_AUTH_TOKEN` 与自定义代理 `env.ANTHROPIC_BASE_URL`；确认导入时必须同步保留非默认 `baseURL` 至用户级全局配置，防止代理令牌误发往官方端点导致 `401`。
       - OpenCode CLI（`$XDG_DATA_HOME/opencode/auth.json`、`~/.local/share/opencode/auth.json`、`~/Library/Application Support/opencode/auth.json`、`%LOCALAPPDATA%\opencode\auth.json`）的 `api` 凭据及不依赖设备私钥绑定的 `oauth` 凭据可经确认后一键导入；依赖 DPoP（Demonstrating Proof-of-Possession，演示持有证明）或动态注册客户端元数据的条目严格校验必需 `metadata`，缺失时降级为引导一键重新 OAuth。
       - Google AI Ultra OAuth 依赖 `OPENCORVUS_GOOGLE_OAUTH_CLIENT_ID` 与 `OPENCORVUS_GOOGLE_OAUTH_CLIENT_SECRET`；未配置这两项环境变量时，扫描发现 `gemini` CLI 必须直接引导“配置 Gemini API Key”，避免点击 OAuth 立即报错。
- **验收指标**：
  1. 服务端单一事实源 `ProviderDiscovery` 覆盖上述全部本地来源，并发探测总耗时有界（单探针 1.2s～1.5s 超时，无阻塞子进程），HTTP 响应零明文/半明文密钥泄漏。
  2. 同一个 `providerID` 严格按 `ready` > `activatable` > `auth_required` > `installed_inactive` 单源去重归一，遵守 `enabled_providers` / `disabled_providers`，且仅当当前作用域 `Provider.catalog` 实际存在可运行模型时才标记 `ready`（零幻影可用模型）。
  3. 确认接入本地运行时（Ollama / LM Studio）或代理 `baseURL` 统一写入用户级全局配置（`updateGlobalConfigPatch`）与 `auth.json`，不污染用户 Git 仓库工作区的项目 `opencorvus.jsonc`，并在全局与所有项目作用域即时生效。
  4. 忽略指纹与已采用状态持久化在 `Global.Path.data/provider-discovery-state.json`（跨进程文件锁 `withSharedJsonFactLock`），Web UI、桌面端与 CLI 共享同一状态；密钥轮换、新增环境变量或新装模型后指纹变化，自动重新提示。
  5. 会话区 `ProviderDiscoveryBanner` 与输入框严格同宽对齐、不遮挡对话与输入框，支持一键认证、一键确认接入、接入后即时提示“模型现已可用”并一键设为当前会话模型、逐项/全部忽略；「设置 → 模型服务商」展示完整扫描面板与“扫描本地环境”按钮；CLI 支持 `opencorvus auth scan [--json]`。
  6. 聚焦正向单测与集成测试、`typecheck`、`api:routes-check`、`docs:check`、`check:module-topology`、`check:package-topology`、`check:architecture-index`、`overlay check:i18n`、`overlay check:css-tokens`、`overlay build` 全部通过，且通过可见浏览器 GUI 窗口交互与中英文、明暗主题截图人工视觉复核。

---

## 一、深度分析与影响面

### 1.1 现状痛点与根因分析

1. **可观察现象**：
   - 用户本机已配置 `OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`DASHSCOPE_API_KEY` 等环境变量，或已安装 Codex CLI、Claude Code、Gemini CLI、GitHub `gh`/Copilot、AWS/gcloud/Azure CLI、OpenCode、Ollama、LM Studio，但首次或日常打开 OpenCorvus 时没有任何感知与引导：
     - 进程环境变量虽已被 `Provider.buildState` 加载，但界面没有任何提示告知“哪些服务商和模型已经就绪可用”，新会话模型选择器常停留在未选状态；
     - 桌面 GUI 启动未继承 `.zshrc` / `.bashrc` / PowerShell `$PROFILE` 或新写入的 Windows 用户注册表环境变量时，用户明明配过 API Key 却在 OpenCorvus 中看不到可用模型；
     - 已安装各类支持 OAuth / 外部云认证的 CLI 或本地已运行 Ollama / LM Studio 时，用户必须自己去翻找设置面板手动逐项配置。
2. **控制流与架构根因**：
   - 后端缺少统一的跨平台本地凭据、CLI 与本地推理服务只读发现与受控激活层；
   - 前端 `init.ts` 启动连接后未主动拉取 `loadProviderInfo` 与本地发现快照，也缺少非打断式的会话区发现横幅与设置页扫描汇总视图（此前仅有聚焦窗口时检测剪贴板单个文本片段的 `clipboard-api-key-prompt.ts`）。

### 1.2 全链路边界与防 Bug 设计矩阵

| 潜在风险 / 边界场景 | 根因与防护设计 |
| --- | --- |
| **1. 桌面端启动扫描卡死** | 严禁调用交互式 Shell；文件只读采样限制 `<= 256 KiB`；Windows 注册表仅用无交互 `reg.exe query HKCU\Environment`（`1500ms` 超时，`windowsHide: true`）；本地端口直连 `127.0.0.1`（`1200ms` 超时）避免 Windows `localhost` IPv6 回退阻塞。 |
| **2. 密钥通过扫描接口泄漏** | 扫描结果仅返回 `providerID`、来源类型、变量名（不含值）、模型数量/示例模型 ID 与不可逆领域隔离 SHA-256 `fingerprint`；实际密钥仅在用户点击 `POST .../discovery/activate` 时由服务端内部重读校验并直接写入 `Auth.set`。 |
| **3. 同一服务商多来源重复提示** | 按 `providerID` 严格优先级合并：`ready`（当前已连接且有可运行模型）> `activatable`（本机已有可导入凭据或在线本地模型）> `auth_required`（检测到已安装 CLI 可发起认证）> `installed_inactive`（仅安装未运行，仅设置页/CLI 展示，不在会话横幅打扰）。 |
| **4. 幻影“模型已可用”提示** | `ready` 状态必须以当前作用域 `Provider.catalog` / `Provider.catalogGlobal` 的 `providers[providerID].models` 非空为唯一判据；遵守 `enabled_providers` 与 `disabled_providers`。 |
| **5. Ollama / LM Studio 混入 Embedding 模型** | Ollama 调用 `/api/show` 检查 `capabilities`（排除仅 `embedding` 或名称匹配嵌入家族的模型，提取真实 `tools`/`vision`/`thinking` 与上下文长度）；LM Studio 优先调用 `/api/v0/models` 仅保留 `type` 为 `llm`/`vlm` 的模型。 |
| **6. Claude Code 第三方代理 Key 401** | 解析 `~/.claude/settings.json` 时若同时存在非官方 `env.ANTHROPIC_BASE_URL`，一键接入时原子写入 `Auth.set("anthropic", ...)` 与全局配置 `provider.anthropic.options.baseURL`。 |
| **7. 污染项目 Git 工作区** | 接入本机运行时（`ollama`、`lmstudio`）及本机代理端点一律写入用户全局配置（`updateGlobalConfigPatch`）和全局 `auth.json`，不改动项目仓库内的 `opencorvus.jsonc`。 |
| **8. 无内置 Auth 插件的服务商点击认证失效** | 如 `anthropic`、`deepseek` 等仅支持 API Key 且不在 `INTERNAL_PLUGINS` 中的目录服务商，前端 `connectDiscoveredProvider` 自动回退到密码输入框并提交 `PUT /auth/:providerID`，与有插件服务商无缝统一。 |
| **9. Google OAuth 缺少客户端环境变量报错** | 服务端扫描时检查 `OPENCORVUS_GOOGLE_OAUTH_CLIENT_ID` / `SECRET`；未设置时对 `google` 的 `auth_required` 动作直接指向 `Gemini API key` 方法，不暴露必定失败的 OAuth 按钮。 |
| **10. 提示横幅重复打扰或遮挡输入框** | 已忽略或已一键选用模型的 `fingerprint` 落盘至 `provider-discovery-state.json`；若当前会话已选模型即属于该 `process_env` 服务商则自动静默；横幅内联于 `#solidChatComposer` 顶部，由既有 `ResizeObserver` 自动撑开消息区底部留白。 |

### 1.3 影响面清单

- **服务端（`packages/opencorvus`）**：
  - 新增 `src/provider/discovery.ts`：跨平台扫描引擎、静态环境文件解析器、外部 CLI 探测器、Ollama/LM Studio 本地模型探测器、跨进程锁持久化忽略状态与一键受控接入执行器。
  - 更新 `src/server/routes/provider.ts` 与 `src/server/routes/global.ts`：新增项目级与全局级 `GET .../discovery`、`POST .../discovery/activate`、`POST .../discovery/dismiss` 路由（遵循无 `process.env`、无 `z.any()`、完整 OpenAPI 描述与错误响应契约）。
  - 更新 `src/cli/cmd/auth.ts`：新增 `opencorvus auth scan`（别名 `discover`，支持 `--json` 及交互式一键接入/登录）。
- **SDK 与 API 文档（`packages/sdk`、`docs/`）**：
  - 重新生成 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/**` 与 API 文档。
- **前端工作台（`packages/overlay`）**：
  - 新增 `src/services/provider-discovery.ts`：作用域与 `ApiAuthority` 绑定的扫描状态管理、激活/认证/选用模型/忽略动作与 `onProviderMutation` 联动刷新。
  - 新增 `src/components/ProviderDiscoveryBanner.tsx`：会话区与任务看板顶部的非打断式聚合引导卡（含接入成功后“模型现已可用 · 一键选用”即时反馈态）。
  - 更新 `src/components/App.tsx`、`src/main.tsx`：挂载 `ProviderDiscoveryBanner` 并在连接就绪后自动触发非阻塞扫描与 `loadProviderInfo` 同步。
  - 更新 `src/components/settings/ProvidersPanel.tsx`：新增顶部“扫描本地环境”按钮与“本地环境自动发现”详情分组。
  - 更新 `src/styles/surfaces/conn-banner.css`、`src/styles/surfaces/settings.css`（严格遵守 `design-language.css` 令牌阶梯）及 `src/i18n/{en-US,zh-CN}.json`。
- **架构与索引文档（`specs/`）**：
  - 更新 `specs/current/architecture/06-provider.md`、`specs/current/architecture/07-panel.md`、`specs/README.md`、`specs/records/2026-12/README.md`。

---

## 二、实施方案

### 2.1 服务端 `ProviderDiscovery` 数据契约与模块设计（`packages/opencorvus/src/provider/discovery.ts`）

1. **核心 Zod Schema（导出 OpenAPI `ref`）**：
   - `ProviderDiscoveryStatus`：`"ready" | "activatable" | "auth_required" | "installed_inactive"`
   - `ProviderDiscoverySourceKind`：`"process_env" | "saved_auth" | "shell_env" | "windows_registry_env" | "external_cli" | "local_runtime"`
   - `ProviderDiscoveryAction`（`discriminatedUnion("kind", ...)`）：
     - `use_model`：`{ kind: "use_model", defaultModelID: string, defaultModelName: string, modelCount: number, sampleModels: string[] }`
     - `activate`：`{ kind: "activate", targetID: string, credentialKind: "api_key" | "oauth" | "external" | "local", modelCount?: number, sampleModels?: string[], hasCustomBaseURL?: boolean }`
     - `provider_auth`：`{ kind: "provider_auth", methodIndex?: number, methodType: "oauth" | "api" | "external", methodLabel: string }`
     - `none`：`{ kind: "none" }`
   - `ProviderDiscoveryItem`：
     - `id: string`、`fingerprint: string`、`providerID: string`、`providerName: string`
     - `status: ProviderDiscoveryStatus`、`sourceKind: ProviderDiscoverySourceKind`、`sourceName: string`
     - `envVarName?: string`、`detail?: string`、`dismissed: boolean`、`action: ProviderDiscoveryAction`
   - `ProviderDiscoveryReport`：`{ scannedAt: number, scope: "project" | "global", items: ProviderDiscoveryItem[] }`
   - `ProviderDiscoveryActivationResult`：`{ ok: boolean, providerID: string, providerName: string, connected: boolean, modelCount: number, defaultModelID?: string, defaultModelName?: string, sampleModels: string[], issues: Provider.LoadIssue[] }`

2. **全量扫描探测器清单（支持依赖注入 `DiscoveryProbeEnv` 以便确定性正向单测）**：
   - **已就绪模型（`ready`）**：从当前作用域 `Provider.catalog` / `Provider.catalogGlobal` 读取全部 `connected` 服务商，区分 `process_env`（匹配 `Env.all()` 声明键或自动加载云环境变量）与 `saved_auth`（来自 `auth.json` 或 `config.provider`），提取排序首选模型 `Provider.sort(Object.values(provider.models))[0]` 与模型总数。
   - **未注入进程的环境变量（`activatable`）**：
     - Windows 用户注册表 `HKCU\Environment`（`reg.exe query HKCU\Environment`，过滤含未展开 `%...%` 的项）；
     - Shell 与环境文件：`~/.zshenv`、`~/.zprofile`、`~/.zshrc`、`~/.bash_profile`、`~/.bashrc`、`~/.profile`、`~/.config/environment.d/*.conf`、`~/.config/fish/config.fish`、PowerShell 个人配置文件、`~/.env` 及（项目作用域下）项目根目录 `.env` / `.env.local`。
   - **外部 CLI 已有凭据与已安装工具（`activatable` / `auth_required`）**：
     - `codex`（`$CODEX_HOME/auth.json` / `~/.codex/auth.json` / `Bun.which("codex")`）→ `openai`
     - `claude`（`~/.claude/settings.json` / `~/.claude.json` / `Bun.which("claude")`）→ `anthropic`
     - `gemini`（`~/.gemini/.env` / `~/.gemini/oauth_creds.json` / `Bun.which("gemini")`）→ `google`
     - `opencode`（`$XDG_DATA_HOME/opencode/auth.json` 等跨平台数据目录 / `Bun.which("opencode")`）→ 映射全部当前目录允许且未连接的 `providerID`
     - `gh` & `copilot`（`~/.config/gh/hosts.yml`、`~/.copilot`、`github-copilot/hosts.json|apps.json`、`Bun.which("gh"|"copilot")`）→ `github-copilot`
     - `glab`（`$GLAB_CONFIG_DIR/config.yml`、`%LOCALAPPDATA%\glab-cli\config.yml`、`~/.config/glab-cli/config.yml`、`Bun.which("glab")`）→ `gitlab`
     - `aws`（`discoverAwsProfiles()`、`Bun.which("aws")`）→ `amazon-bedrock`（单 profile 可直接一键激活 `aws-profile`，多 profile 拉起 `aws-profile` 选择器）
     - `gcloud`（`discoverGoogleCloudConfig()` + `application_default_credentials.json` 校验、`Bun.which("gcloud")`）→ `google-vertex`
     - `az`（`~/.azure/azureProfile.json`、`Bun.which("az")`）→ `azure`
     - `grok` → `xai`、`doctl` → `digitalocean`、`wrangler` → `cloudflare-workers-ai`、`snow`/`snowsql` → `snowflake-cortex`、`litellm` → `litellm`。
   - **本地模型服务（`activatable` / `installed_inactive`）**：
     - `ollama`：`127.0.0.1:11434/api/tags` + `/api/show` 能力筛选（或检测 `Bun.which("ollama")` / `~/.ollama`）；
     - `lmstudio`：`127.0.0.1:1234/api/v0/models`（回退 `/v1/models`）类型筛选（或检测 `Bun.which("lms")` / `~/.lmstudio`）。

3. **受控激活与持久化忽略状态**：
   - `ProviderDiscovery.activate({ targetID, scope })`：在服务端重新校验对应 `targetID`，按目标类型原子提交 `Auth.set` 和/或 `updateGlobalConfigPatch`，执行 `settleCanonicalProviderCatalogInvalidation()`，重读当前作用域 `Provider.catalog` 验证 `connected` 与 `defaultModelID`，并自动将该项忽略指纹记入已处理集合。
   - `ProviderDiscovery.dismiss({ fingerprints, restore? })`：通过 `withSharedJsonFactLock` 更新 `Global.Path.data/provider-discovery-state.json`（上限 512 条 LRU 时间戳修剪，支持 `restore: true` 在重新扫描时按需恢复或保留）。

### 2.2 路由、CLI 与 SDK 生成

1. **项目与全局对称路由**：
   - `GET /provider/discovery` & `GET /global/providers/discovery`（可选查询参数 `?refresh=true` 绕过短时单飞缓存）
   - `POST /provider/discovery/activate` & `POST /global/providers/discovery/activate`（body：`{ targetID: string }`）
   - `POST /provider/discovery/dismiss` & `POST /global/providers/discovery/dismiss`（body：`{ fingerprints: string[] }`）
2. **CLI 命令**：
   - `opencorvus auth scan [--json]`（别名 `discover`）：输出结构化分类摘要，并在交互式终端支持直接选择发现项完成一键接入或认证。
3. **契约同步**：
   - 运行 `bun run --cwd packages/sdk/js build` 与 `bun run docs:api`。

### 2.3 前端工作台引导横幅与设置页扫描面板

1. **`packages/overlay/src/services/provider-discovery.ts`**：
   - 维护响应式 `discoveryReport`、`scanning`、`activatingTargets`、`justActivatedReceipts`（记录本次会话刚通过引导完成认证/接入的服务商及默认模型，用于立即呈现“模型现已可用 · 一键设为当前模型”）。
   - 连接成功（`initApp` `onConnected`）及 `onProviderMutation` / 目录切换时异步刷新扫描，并在存在可操作项或 `providerCatalog` 未就绪时确保 `loadProviderInfo` 同步完成。
   - 提供 `activateDiscoveredProvider`、`authenticateDiscoveredProvider`、`useDiscoveredModel`（调用 `selectComposerModel` + `dismissDiscoveryFingerprints`）、`dismissDiscoveryFingerprints`。
2. **`packages/overlay/src/components/ProviderDiscoveryBanner.tsx`**：
   - 挂载于 `#solidChatComposer` 内 `ProjectMemoryBanner` 上方（会话视图）及 `.mission-board-activity` 顶部槽位（看板视图），严格互斥保持全局单实例。
   - 过滤规则：展示未忽略的 `activatable`、`auth_required`、`process_env` `ready`（当前会话未选用该服务商时）、无可用当前模型时的 `saved_auth` `ready`，以及刚接入成功的 `justActivatedReceipts`。
   - 卡片遵循 Corvus Satin 极简扁平圆角单色体系（`--surface-inset`、`1px solid var(--border)`、`--oc-radius-medium`，零重阴影），最多内联展示 3 条高优先级项，超出时提供“查看全部 (`N`)”直达「设置 → 模型服务商」，右侧提供单行“一键认证 / 一键接入 / 选用 `<Model>`”主按钮、单行忽略图标按钮及头部“全部忽略”。
3. **`packages/overlay/src/components/settings/ProvidersPanel.tsx`**：
   - 顶部操作栏增加“扫描本地环境 / Scan Local”按钮（带加载态与完成时间戳）。
   - 搜索框下方展示“本地环境自动发现 / Local Environment Discovery”分组，完整列出所有已检测到的 `ready`、`activatable`、`auth_required`、`installed_inactive` 条目（不受横幅忽略隐藏影响，方便用户随时启用此前忽略过的工具或本地模型），每行支持一键接入、去认证或设为当前模型。

---

## 三、验证计划

1. **聚焦正向单元测试与集成测试**（`packages/opencorvus/test/provider/provider-discovery.test.ts` 与 `packages/overlay` 服务层单测）：
   - 静态 Shell / `.env` / Fish / PowerShell / Windows `HKCU\Environment` 解析正向契约（正常引号、行尾注释、后值覆盖前值、跳过动态命令替换与占位符）。
   - Codex CLI（API Key 与 OAuth Tokens 双格式）、Claude Code（含自定义 `ANTHROPIC_BASE_URL` 联动落盘）、OpenCode `auth.json`、AWS Profiles、Google Cloud ADC、Azure CLI、GitHub `gh`/Copilot、GitLab `glab`、Gemini CLI（区分是否配置 Google OAuth Client 环境变量）扫描与一键激活端到端校验。
   - Ollama（`/api/tags` + `/api/show` 过滤 `embedding` 模型并提取 `tools`/`vision`/`thinking`）与 LM Studio（`/api/v0/models` 过滤 `embeddings`）本地回环模拟服务扫描、一键接入、真实流式对话推理连通性校验。
   - 扫描结果脱敏断言（序列化响应中不包含任何测试密钥片段）、同 `providerID` 优先级去重、`disabled_providers` 过滤、跨进程持久化 `dismiss` 指纹与密钥变更后指纹刷新重现。
2. **全套静态与架构门禁**：
   - `bun run typecheck`
   - `bun run api:routes-check`
   - `bun run docs:check`
   - `bun run check:module-topology`
   - `bun run check:package-topology`
   - `bun run check:architecture-index`
   - `bun run --cwd packages/overlay check:i18n`
   - `bun run --cwd packages/overlay check:css-tokens`
   - `bun run --cwd packages/overlay build`
3. **可见窗口真实 Web UI 交互与人工视觉验收**：
   - 在隔离 `OPENCORVUS_HOME` 与模拟本地环境（含进程环境变量、外部 CLI 配置、本地模拟 Ollama 服务）下启动开发服务器，使用 Node.js Playwright 有界面模式（`headless: false`）打开 `http://localhost:<port>/ui`：
     - 验证会话区顶部自动出现对齐美观的发现引导卡（同时涵盖“模型已可用 → 一键选用”、“检测到已有凭据/本地 Ollama → 一键接入”、“检测到已安装 CLI → 一键认证”）；
     - 实操点击“一键接入 Ollama”→ 即时切换为“模型现已可用”并点击“选用模型”→ Composer 模型选择器同步切换为该模型并成功完成流式对话；
     - 实操点击“忽略”与打开「设置 → 模型服务商」查看完整本地发现列表及点击“扫描本地环境”；
     - 实拍中英文（`zh-CN` / `en-US`）与明暗（Light / Dark）主题截图并通过 `read_file` 人工逐张核查排版、对齐、间距与无障碍语义。

---

## 四、实施与验收记录

1. **后端单一事实源与契约同步**：
   - 完成 `packages/opencorvus/src/provider/discovery.ts`（静态环境/Shell/注册表解析、外部 CLI 探测、Ollama `/api/tags`+`/api/show` 与 LM Studio `/api/v0/models` 嵌入模型剔除、Codex OAuth 模型投影共享函数 `isCodexOAuthModelAllowed`、Claude Code `ANTHROPIC_BASE_URL` `/v1` 归一化、领域隔离 SHA-256 指纹忽略持久化及受控用户级全局激活）。
   - 完成项目级 `/provider/discovery*`、全局 `/global/providers/discovery*` 路由与 CLI `opencorvus auth scan [--json]`（别名 `discover`），并同步更新 OpenAPI、JS SDK 与双语 API 参考文档。
2. **正向测试与全套静态门禁**：
   - `bun run --cwd packages/opencorvus test test/provider/provider-discovery.test.ts test/openai-codex-model-projection.test.ts`：全部通过（7 + 2 项正向测试，0 失败，含本地 Ollama 免密流式连通与 Claude Code 自定义代理流式连通）。
   - `bun run typecheck`（全仓 10 个 package）、`bun run api:routes-check`、`bun run docs:check`、`bun run check:module-topology`、`bun run check:package-topology`、`bun run check:architecture-index`、`bun run --cwd packages/overlay check:i18n`（4135 键双语完全对齐）、`bun run --cwd packages/overlay check:css-tokens`、`bun run --cwd packages/overlay build`（含 `check:renderer-surface`）全部 0 错误通过。
3. **可见浏览器 GUI 交互与人工视觉复核**：
   - 使用 Node.js Playwright 有界面模式（`headless: false`）连接隔离 `OPENCORVUS_HOME` 开发服务及本机回环模拟 Ollama 服务，实操验证并截图复核了 `zh-CN` / `en-US` 与 Light / Dark 四种组合：
     - 会话区顶部 `ProviderDiscoveryBanner` 与输入框等宽对齐，并在实操中捕获修复了 `#solidChatComposer` 网格容器 `pointer-events` 透传、环境变量来源标签去重与设置页打开时的重复自动扫描闪烁问题；
     - 点击「接入本地模型」后即时切换为「模型现已可用 · 选用 `qwen3-coder:8b`」，再点击选用后 Composer 模型选择器同步切换为 `qwen3-coder:8b`；
     - 点击「查看全部」直达「设置 → 模型服务商」展示完整「本地环境自动发现」分组（含 `HKCU\Environment` 注册表、外部 CLI 与已生效服务商）及「扫描本地环境」按钮状态闭环；点击「全部忽略」后会话横幅平滑收起且持久化。
