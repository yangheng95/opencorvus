# DeepSeek Flash（`deepseek/deepseek-flash`）工具结果多模态图片传输根因修复与 Browser / Desktop Use 端到端实测方案

- **日期**：2026-12-23
- **状态**：已落盘方案，待实施与实测验收
- **关联架构**：[06 — LLM Provider 适配层](../../current/architecture/06-provider.md)、[04 — 扩展入口](../../current/architecture/04-extensions.md)

---

## 0. Recall

### 0.1 用户原始要求
- 第 1 轮：`我的deekseek api可以用吗，测试一下浏览器和桌面use功能`
- 第 2 轮：`我换了有钱的key，用flash测试`

### 0.2 验收指标与硬约束
1. **真实 Provider 与模型投影一致**：使用用户更新后的 Windows 用户级 `DEEPSEEK_API_KEY`，隔离环境同步挂载 `auth.json` 与 `models.json`，启动前核验凭据可用、`deepseek/deepseek-flash` 已投影且实际请求模型完全一致；凭据严禁写入日志、spec 或提交。
2. **单一事实源，禁止盲目放开未验证代理**：只对已实测验证支持 `role: "tool"` 多段内容（`image_url`）的官方 `deepseek` 端点（`api.deepseek.com`）在 `@ai-sdk/openai-compatible` 上同时启用工具结果图片投影与 SDK `supportsMultiPartToolContent: true`；不破坏泛用 `@ai-sdk/openai-compatible`、文本专用模型（如 `deepseek-v4-pro`）及自定义代理端点的显式不支持契约。
3. **聚焦正向测试与静态校验**：在 `packages/opencorvus/test/tool-result-attachment-provider-projection.test.ts` 新增正向契约测试覆盖 `deepseek/deepseek-flash` 实时/回放图片投影、SDK 序列化 `role: "tool"` `image_url` 载荷，以及 `deepseek-v4-pro` / 自定义代理端点的明确不支持契约；通过 `bun test`、`typecheck`、`check:ai-runtime`、`check:module-topology`、`check:architecture-index`。
4. **真实有头 GUI（Graphical User Interface，图形用户界面）端到端验收**：
   - Browser Use：由 `deepseek/deepseek-flash` 驱动完整 OpenCorvus 智能体会话，打开隔离有头 Chromium 本地测试页，通过 `browser_observe(screenshot=true)` **仅凭像素读出 `<canvas>` 验证码**，批量填写表单并提交，截后图并关闭会话；人工 `read_file` 目检截图。
   - Desktop / Computer Use：启动隔离自建 Windows 原生 WinForms 测试窗口（`app_allowlist: ["powershell.exe"]` 物理隔离，绝不触碰用户现有窗口），由 `deepseek/deepseek-flash` 自主发现并观测窗口，**仅凭像素读出 GDI+ 绘制验证码**，经后台非抢占 `computer_act` 完成输入、勾选与点击，截后图并销毁会话；人工 `read_file` 目检截图。
5. **工作区与 Git 纪律**：提交本任务精准改动，遵循拉取合并检查后自动推送；保留任何无关工作区状态；无委托。

### 0.3 已读资料与全仓搜索结果
- 已读：`AGENTS.md`、`specs/current/architecture/{04-extensions,06-provider}.md`、`packages/opencorvus/src/provider/{transform-media,transform-public,provider-language,provider-state,provider-fetch,provider-declarations,bundled,vendor,model-schema}.ts`、`packages/opencorvus/src/session/tool-result-projection.ts`、`packages/opencorvus/test/tool-result-attachment-provider-projection.test.ts`，以及 `node_modules/@ai-sdk/openai-compatible@3.0.68/dist/index.js` 中 `convertToOpenAICompatibleChatMessages` 与 `convertToOpenAICompatibleContentPart`。
- 全仓检索：`toolResultAttachmentTransport`、`NATIVE_TOOL_RESULT_MEDIA_ADAPTERS`、`supportsMultiPartToolContent`、`loadBaseURL`、`model.api.url`。确认 `toolResultAttachmentTransport` 唯一消费点为 `src/session/tool-result-projection.ts:243`，SDK 构造唯一入口为 `src/provider/provider-language.ts:getSDK`。

---

## 1. 深度根因与影响面分析

### 1.1 可观察现象
- 在隔离 OpenCorvus 会话中使用 `deepseek/deepseek-flash`（`DeepSeek-V4.1-Flash`，声明 `capabilities.input.image: true`、`api.npm: "@ai-sdk/openai-compatible"`、`api.url: "https://api.deepseek.com"`）执行 Browser Use 测试时：
  - `browser_observe(screenshot=true)`、`read(/attachment/...)`、`read(imageRegion=...)` 均成功生成 PNG（Portable Network Graphics，便携式网络图形）附件，但 `context-diagnostics` 始终记录 `mediaCount: 0, mediaCounts: { image: 0 }`。
  - 模型在思考中明确观察到 `"Attachments remain tool-owned evidence because this provider transport cannot send them as typed tool results"`，完全看不到浏览器截图像素，转而调用 `bash` 全盘搜索附件文件试图本地解析。

### 1.2 直接触发点与数据/控制流根因
存在两处强耦合缺口，缺一不可：
1. **消息投影层拦截（`src/provider/transform-media.ts:18-27,179-189`）**：`toolResultAttachmentTransport` 仅放行 `NATIVE_TOOL_RESULT_MEDIA_ADAPTERS` 集合中的包名，对 `@ai-sdk/openai-compatible` 一律返回 `unsupported`（`provider adapter @ai-sdk/openai-compatible has no verified typed image tool-result transport`），导致 `tool-result-projection.ts:244-253` 将所有工具截图降级为纯文本引用，丢弃像素数据。
2. **SDK 传输层默认关闭多段工具内容（`src/provider/provider-language.ts:58-64` & `@ai-sdk/openai-compatible@3.0.68`）**：实查 `@ai-sdk/openai-compatible@3.0.68` 源码确认，`createOpenAICompatible` 默认 `supportsMultiPartToolContent = false`，在 `case "content"` 时会直接 `JSON.stringify(output.value)` 而非调用 `convertToolContentPart` 生成 `{ type: "image_url", image_url: { url: "data:image/png;base64,..." } }`。即使放行投影层，若 SDK 未开启 `supportsMultiPartToolContent: true`，发往 DeepSeek 的 `role: "tool"` 仍会退化为转义 JSON 字符串而非真实图片。

### 1.3 真实上游协议实测证据
- 使用用户真实 `DEEPSEEK_API_KEY` 实测 `https://api.deepseek.com/chat/completions`（`model: "deepseek-flash"`）与 `@ai-sdk/openai-compatible`（`supportsMultiPartToolContent: true`）：
  - 发送 `role: "tool"` 的多段内容 `["text", "image_url"]`（携带真实 `browser-after.png` Base64 数据）返回 **HTTP 200**，模型准确读出截图中的表单文本 `"OpenCorvus QA"` 与状态栏 `"Submitted: OpenCorvus QA | role=engineer | agreed=true | clicks=1"`。
  - 文本工具结果（`output.type === "text"`）在 `supportsMultiPartToolContent: true` 下仍编码为纯字符串 `content`，不影响纯文本工具或 `deepseek-v4-pro`。

### 1.4 影响面、排除项与风险
- **修改范围**：
  - `packages/opencorvus/src/provider/transform-media.ts`：新增单一事实源谓词 `supportsOpenAICompatibleMultiPartToolImages(model, resolvedBaseURL?)`，仅对 `providerID === "deepseek"`、`api.npm === "@ai-sdk/openai-compatible"` 且解析后主机为 `api.deepseek.com`（`http:`/`https:`）的路由返回 `true`，并在 `toolResultAttachmentTransport` 接入。
  - `packages/opencorvus/src/provider/transform-public.ts`：导出 `supportsOpenAICompatibleMultiPartToolImages`。
  - `packages/opencorvus/src/provider/provider-state.ts`：在构造可运行 `providers[providerID]` 副本时，若 `provider.options.baseURL` 为非空字符串且模型未单独声明 `model.provider.api`，将 `loadBaseURL(model, provider.options)` 同步至该运行副本的 `model.api.url`（仅对 `deepseek` 且不改写 `database` 目录快照），保证配置自定义代理 `options.baseURL` 时投影层与 SDK 传输层对同一端点作出完全一致的判定。
  - `packages/opencorvus/src/provider/provider-language.ts`：在 `getSDK` 中，若 `options["supportsMultiPartToolContent"] === undefined` 且 `supportsOpenAICompatibleMultiPartToolImages(model, baseURL)` 为真，显式设置 `options["supportsMultiPartToolContent"] = true`（计入 `declarativeOptions` 缓存键）。
  - `packages/opencorvus/test/tool-result-attachment-provider-projection.test.ts`：补充正向与明确不支持契约测试。
  - `specs/current/architecture/06-provider.md`、`specs/README.md`、`specs/records/2026-12/README.md`：同步契约与索引。
- **明确排除项**：不对其他未逐一实测验证的 `@ai-sdk/openai-compatible` 供应商或未知代理默认开启 `supportsMultiPartToolContent`，避免向不支持 `role: "tool"` 数组内容的第三方网关发送不兼容载荷；不改动数据库 schema、OpenAPI 路由、Overlay UI 或外部 MCP 协议。

---

## 2. 验收记录

### 2.1 单元测试与静态架构校验（2026-12-23，Windows x64 / Bun 1.4.3 / Node.js 25.7.0）
- `$env:BUN_OPTIONS="--timeout=60000"; bun test --cwd packages/opencorvus test/tool-result-attachment-provider-projection.test.ts`：**59 pass, 0 fail, 401 expect() calls**（含新增 DeepSeek Flash 图片投影、SDK `role: "tool"` `image_url` 序列化及 `deepseek-v4-pro` / 自定义代理 `options.baseURL` 不支持契约用例）。
- `bun run check:architecture-index`：通过（21 份当前架构文档全部索引且链接有效）。
- `bun run check:ai-runtime`：通过（`ai v7, provider v4, provider-utils v5, OpenRouter v3`）。
- `bun run --cwd packages/opencorvus check:module-topology`：通过（`working-tree`，1,927 模块、10,791 静态边、0 环、11 项洁净导入全部通过）。
- `bun run --cwd packages/opencorvus typecheck`：退出码 0（0 TypeScript 错误）。

### 2.2 真实 `deepseek/deepseek-flash` 端到端闭环实测（隔离 `OPENCORVUS_HOME`，挂载 `auth.json` + `models.json`）
1. **Provider 凭据与流式连通预检**：
   - 使用更新后的 Windows 用户级 `DEEPSEEK_API_KEY`（未在任何日志/文档中输出明文），`GET https://api.deepseek.com/user/balance` 返回 `is_available: true`（CNY `33.12`），`GET https://api.deepseek.com/models` 返回 `deepseek-flash`（`input_modalities: ["text", "image"]`）与 `deepseek-v4-pro`。
   - OpenCorvus `Provider.getModel("deepseek", "deepseek-flash")` + `streamText` 流式返回 `OK`。
2. **Browser Use 视觉闭环实测（真实有头 Chromium）**：
   - 修复前对照：`mediaCount: 0`，模型在 13+ 步中无法看到浏览器截图并降级调用 `bash` 搜索磁盘文件，超过 120 秒未完成。
   - 修复后实测：总耗时 **15.56 秒**，8 次工具调用（`skill` → `capability_search` × 2 → `browser_session(open)` → `browser_observe(screenshot=true)` → `browser_act` × 2 → `browser_session(close)`）**0 错误**；`context-diagnostics` 记录 `mediaCounts.image = 2`。
   - 模型仅凭截图从 `<canvas>` 像素准确读出 `DS-41F`，完成输入、选择 `Engineer`、勾选复选框并点击提交；本地服务端实收 `[{"name":"DS-41F","role":"engineer","agreed":true}]`，人工目检前后两张 `1280 × 900` 截图确认蓝色画布与绿色 `VERIFIED: DS-41F | role=engineer | agreed=true` 状态准确呈现。
3. **Desktop / Computer Use 视觉闭环实测（独立置顶 Windows 原生 WinForms 测试窗口，`app_allowlist: ["powershell.exe"]`）**：
   - 驱动 `@trycua/cua-driver 0.47.24`（Windows UIA + D3D11 Windows Graphics Capture）运行正常；总耗时 **21.98 秒**，12 次工具调用完成发现、窗口优先会话挂载、观测、3 步操作、复核截图与会话销毁；`context-diagnostics` 记录 `mediaCounts.image = 2`。
   - 模型仅凭窗口截图从 GDI+ 蓝色画布像素准确读出 `WIN-88F`（UIA 控件树中不可见），填入 `Visual Code Input`、勾选 `Confirm Desktop Live Test` 并点击 `Submit Desktop Verification`，测试窗口实收 `BENCH_SUBMITTED text=WIN-88F checked=True clicks=1`；人工目检前后两张截图确认绿色 `VERIFIED: WIN-88F | Checked=True | clicks=1` 状态准确呈现。
