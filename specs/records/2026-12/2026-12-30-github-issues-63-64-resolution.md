# GitHub Issues #64 与 #63 解决记录与方案

## Recall

### 用户原始要求
- `解决issue`：核查并解决 `yangheng95/opencorvus` 仓库当前待处理的外部 GitHub Issue（`#64` 与 `#63`；`#30` 与 `#31` 为维护者发起的长期试用/Linux 与 macOS 社区验证征集贴，不属于待关闭缺陷或特性请求）。

### 问题盘点与深度分析

#### 1. Issue #64：`Request: enable private vulnerability reporting (high-severity report to share privately)`
- **可观察现象**：安全研究者 `@shaikn6` 按根目录 `SECURITY.md` 指引尝试访问 `/security/advisories/new` 提交高危漏洞报告（称涉及浏览器可达本地服务的命令执行路径），但接口 `GET /repos/yangheng95/opencorvus/private-vulnerability-reporting` 返回 `{"enabled":false}`，导致私密漏洞通道不可用。
- **影响面与上下文**：
  - `SECURITY.md` 明确将 GitHub Private Vulnerability Reporting 作为首选报告入口，当前仓库开关关闭与安全政策声明不一致。
  - 注：提交 `3b7cfb6be`（2026-12-29）已收紧 `packages/opencorvus/src/server/cors.ts`、`http-app.ts` 与 `stream-socket.ts` 的默认 Origin/Stream 策略；但必须立即开启私密漏洞通道，以便报告人安全提交完整复现细节供进一步核查。
- **实施方案**：
  1. 通过 `PUT /repos/yangheng95/opencorvus/private-vulnerability-reporting` 开启仓库 Private Vulnerability Reporting，并经 `GET` 回读确认 `{"enabled":true}`。
  2. 在 Issue `#64` 回复确认通道已开启并附 `/security/advisories/new` 链接，邀请报告人私密提交完整细节，并按请求完成关闭 `#64`。

#### 2. Issue #63：`[Feature]: Optional You.com search provider (hosted MCP, works without a key)`
- **可观察现象与需求**：`@brainsparker` 提出两种方案并明确询问是否符合 `AGENTS.md` 单一实现约束：
  - 方案 A：在内置 `websearch-service.ts` 新增由 `OPENCORVUS_WEBSEARCH_PROVIDER=youcom` 切换的第二搜索提供方。
  - 方案 B（沿用 Issue `#40` Parallel Search 先例）：不在内置 `websearch` 中引入平行提供方或环境变量切换，而是在中英双语 MCP 指南（`packages/web/src/content/docs/mcp-servers.mdx` 与 `packages/web/src/content/docs/zh-cn/mcp-servers.mdx`）补充可选的 You.com 托管远程 MCP（`https://api.you.com/mcp/free`，`streamable-http`，`oauth: false`）配置示例与核验步骤。
- **架构判定**：
  - 依据 `AGENTS.md` 第二节（“每项能力只能有一个当前实现和一个事实来源。禁止 fallback、平行配置和过渡实现”）与 Issue `#40`（提交 `99f7c8b9`）既定先例，采用**方案 B**，不向内置 `websearch` 增加平行提供方与额外环境变量开关。
  - 实测 `https://api.you.com/mcp/free` 返回协议 `2025-03-26`、`You.com v5.0.0`，无密钥暴露 `you-search`、`you-extract`、`you-discover` 三个工具；官方仓库 `https://github.com/youdotcom-oss/mcp` 确认 `https://api.you.com/mcp/free` 为免费无密钥端点，`https://api.you.com/mcp` 支持 OAuth 或 `Authorization: Bearer <YDC_API_KEY>`。
- **实施方案**：
  1. 在 `packages/web/src/content/docs/mcp-servers.mdx` 与 `packages/web/src/content/docs/zh-cn/mcp-servers.mdx` 的 Parallel Search 示例后新增对称的 `You.com Search` 可选无密钥远程 MCP 配置章节（`mcp.youcom`，`type: "remote"`，`transport: "streamable-http"`，`url: "https://api.you.com/mcp/free"`，`oauth: false`，`enabled: true`），说明可用工具、免费档限制（如 PDF 提取与更高额度需认证访问 `https://api.you.com/mcp`）、限流重试策略及端到端验证步骤。
  2. 编写并运行隔离生产路径校验脚本：直接从双语文档解析 `jsonc` 块并断言结构一致，在全新隔离 `OPENCORVUS_HOME` 与临时项目（零 `auth.json`/`models.json`/`mcp-auth.json`）经生产 `Config.get` → `MCP.inspectScopedCapabilitySnapshot` → `MCP.exactScopedCatalogTool` → `PermissionAuthority.authorizeAndExecute` 实测 `you-search` 与 `you-extract` 全流程返回有效结果并留存权限历史。
  3. 启动真实 `packages/web` 文档预览服务，以 Windows Node.js 有头 Playwright（`headless: false`）打开中英双语 `/mcp-servers/` 页面，截取高分辨率截图并通过 `read_file` 人工审图复核排版、代码块与链接。
  4. 精准提交并推送至 `origin/main`（保留共享工作区全部无关改动），确认官网部署/同步状态，并在 Issue `#63` 回复说明架构选择、提交与验证证据。

## Verification Log

- **Issue #64（Private Vulnerability Reporting）**：
  - 执行 `gh api -X PUT repos/yangheng95/opencorvus/private-vulnerability-reporting`，随后 `GET` 回读确认为 `{"enabled":true}`。
  - 已在 Issue `#64` 发布回复（`https://github.com/yangheng95/opencorvus/issues/64#issuecomment-8218104832`）告知私密漏洞通道已开启并附 `/security/advisories/new` 链接，同时按请求以 `completed` 关闭 `#64`。
- **Issue #63（You.com 可选无密钥远程 MCP 指南）**：
  - **隔离生产路径端到端校验（无凭据复制）**：
    - 从 `packages/web/src/content/docs/mcp-servers.mdx` 与 `packages/web/src/content/docs/zh-cn/mcp-servers.mdx` 直接解析 `mcp.youcom` JSONC 块并断言结构一致；在全新隔离 `OPENCORVUS_HOME`（验证 `auth.json`、`models.json`、`mcp-auth.json` 均不存在）与临时项目写入 `.opencorvus/opencorvus.jsonc`，经生产 `Config.get()` 加载。
    - `MCP.inspectScopedCapabilitySnapshot` 通过 `StreamableHTTP` 连接 `https://api.you.com/mcp/free`，发现全部 3 个工具（`you-search`、`you-extract`、`you-discover`，`inventoryRevision: ba963455a13ae875c72601b25f94fece47c6ddcaf9eb38696a7787b351a0274e`）。
    - 经 `exactScopedCatalogTool` 与生产 `PermissionAuthority.authorizeAndExecute` 执行 `you-search`（`query: "MDN URL relative reference resolution", count: 5`）：`isError: false`，`0.48s` 返回 5 条带链接和摘要的结果（首条 `https://developer.mozilla.org/en-US/docs/Web/API/URL_API/Resolving_relative_references`，`search_uuid: 59a73f51-2840-4fc3-a043-535c3ad21d51`）。
    - 经 `exactScopedCatalogTool` 与生产 `PermissionAuthority.authorizeAndExecute` 执行 `you-extract` 读取上述 MDN 页面：`isError: false`，返回 `5,873` 字符规范 Markdown 正文，并留存可审计权限历史（`historyCount: 5`）。
    - 实测中亦真实触发免费无密钥档限流提示（`Error: Rate limited by You.com API. Please try again later.`），验证文档中的等待重试建议与实际行为一致。
  - **网站检查与可见 GUI 双语人工视觉复核**：
    - `bun packages/opencorvus/script/generate-website-boundary.ts --check`、`bun ./packages/web/script/generate-platform-facts.ts --check`、`bun ./packages/web/script/generate-public-market.ts --check` 全部通过。
    - 启动本地 Astro 文档服务，使用 Windows Node.js 有头 Playwright（`headless: false`）打开 `/mcp-servers/`（`#youcom-search-optional-no-api-key`）与 `/zh-cn/mcp-servers/`（`#youcom-search可选无需-api-密钥`），均返回 HTTP 200 且 `pageErrors: []`；初版人工审图发现中文段落因源码硬换行产生字间多余空格，随即消除硬换行并二次截图复核通过。
