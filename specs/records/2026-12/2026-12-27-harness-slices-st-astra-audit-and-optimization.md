# OpenCorvus Harness 双切片实机深度审计（Slices S–T + P-05/P-08 解锁复核，17 项确认缺陷 / 16 项零冲突根治）源码优化与复验方案

> **日期**：2026-12-27
> **状态**：已完成（16/16 项零冲突根因修复已通过正向契约测试、全仓静态门禁与有头可见 Chromium 实机视觉复验；`T-01`/`P-05` 保留在并行隔离台账）
> **基线提交**：`5961707fd`（已合入 Slices O–P 19 项根治、Round 19/20 与 Round 7）
> **实机取证基线（严格只读、零仓内写入、零端口/进程/凭据残留）**：
> - **Astra Slice S（后端未测支柱 + `P-08` 解锁复核，隔离端口 `17931`/`17933`/`17935`，25m03s）**：覆盖模型上下文协议（Model Context Protocol，MCP）生命周期/脱敏/故障隔离、项目与个人记忆/习惯质检/自进化（Recursive Self-Improvement，RSI）、专家团导入导出与激活、渠道运行时与配置 Schema（含 `P-08`），以及伪终端（Pseudo-Terminal，PTY）/文件读写/全局搜索与项目隔离（549 次超文本传输协议（Hypertext Transfer Protocol，HTTP）请求、95 轮流式大语言模型（Large Language Model，LLM）调用、50 次 MCP 请求、15 次只读 SQLite 核验）；实证确认 **7 项干净文件缺陷（`S-01`–`S-07`：3 P1 / 3 P2 / 1 P3）**（`P-08` 复现为 `S-05`）。
> - **Astra Slice T（有头可见 Chromium 双语明暗用户界面（User Interface，UI）实机审计 + `P-05` 解锁复核，隔离端口 `17932`/`17934`，43m09s）**：覆盖 `zh-CN` 浅色（`1440×900`/`1280×800`）与 `en-US` 深色（`1440×900`/`1024×760`）及实时语言/主题切换下的聊天框自定义 `/` 命令、MCP 连接管理、专家团/技能库/自进化、右栏文件浏览器/编辑器/全局搜替/终端及全部未测设置面（留存 **311 张实屏原始 PNG 截图**，0 未捕获页面异常，主协调器已使用 `read_file` 人工逐张复核全部 10 张核心缺陷现场截图）；实证确认 **10 项缺陷（`T-01`–`T-10`：2 P1 / 5 P2 / 3 P3）**（`P-05` 复现为 `T-01`）。
> - **合计与零冲突边界**：本轮双切片实证确认 **17 项缺陷（5 P1 / 8 P2 / 4 P3）**；本次在完全干净文件上落地全部 **16 项零并行冲突根因优化（4 P1 / 8 P2 / 4 P3，涵盖全部 7 项 Slice S 后端缺陷 + 9 项 Slice T 前端/跨端缺陷）**；仅 `T-01`（`P-05` 自定义斜杠命令）因 `packages/overlay/src/components/ChatComposer.submission.ts` 当前被共享工作区并行轨道（`R7-02` 附件清理改动）持有，严格隔离在并行台账中不交叉覆盖。

---

## Recall（原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 硬约束与不可回退指标
- **单一事实来源与根因修复**：禁止 fallback（后备路径）、旧协议兼容层、双读写、影子状态或表面补丁；所有 LLM 交互保持流式；严禁显式 `any` 或 TypeScript（TS）抑制注释；保持 `0/0/0` 模块循环依赖、Workspace 包循环 `0`、生产死代码 `0`。
- **数据库兼容边界**：零数据库 schema 变更，完全保留既有 OCV2（OpenCorvus SQLite v2）v1–v30 迁移与用户数据。
- **共享工作区并发零冲突围栏**：严格避让并行轨道当前持有的脏文件（含 `ChatComposer.submission.ts`、`ChatComposer.attachments.ts`、`WorkspaceSearchPanel*`、`ChannelsPanel.controller.tsx`、`interactive-artifact/persist.ts`、`vega-publication.ts`、`owner-settlement.ts` 等）；在共享 `i18n/{en-US,zh-CN}.json` 上仅用精确 hunk 暂存本任务新增/修改键。
- **测试与 UI 验收红线**：
  - 后端非 UI 改动配聚焦**正向契约测试**（新建 `packages/opencorvus/test/harness-slices-st-astra-remediation.test.ts`），严禁新增或保留负向测试。
  - 前端非 UI 纯逻辑配正向契约测试（新建 `packages/overlay/test/slices-st-astra-coherence.test.ts`），**严禁新增、修改或运行任何 UI 自动化测试**。
  - UI 视觉验收在全新空闲隔离端口 **`17936`/`17937`** 启动源码服务（加载重建后的 `packages/overlay/dist-vite`）+ **Node.js 可见有头 Chromium（`headless: false`）**，覆盖 `zh-CN` 浅色与 `en-US` 深色双视口，由主协调器使用 `read_file` 人工逐张视觉复核全部复验截图。
- **进程与 Git 安全红线**：严禁触碰安装版 `OpenCorvus`（`7878`）或并发端口（`17892`–`17920`）；严禁按进程名查杀；严禁改动保护文件；严禁 `git reset`/`git clean`/`git rebase`/`--force`/`--no-verify`；提交后自动拉取合并并推送至 `origin/main`。

### 3. 已读源码、人工复核截图与全仓搜索基线
- **主协调器逐行核验源码**：
  - 后端：`server/routes/{squad-route-operations,squad-updates,squad-reads,global-memory,channel,skill}.ts`、`server/error-handler.ts`、`memory/global-user-memory-facts.ts`、`expert-squad/registry/{inventory-cache,inventory,load}.ts`、`expert-squad/prompt-profile-resolver/{catalog,package,prompt}.ts`、`skill/{manager,installed-inventory,mounts}.ts`、`config/{schema,mcp-schema,model-reference-validation,candidate-validation,project-write}.ts`、`project/initialization.ts`、`mcp/config-mutation.ts`、`channel/{attachment,supervisor}.ts`、`packages/channel-config/src/{native-catalog,resolve}.ts`、`test/channel-supervisor-start-receipt.test.ts`。
  - 前端：`components/settings/ConversationCapabilityPanel.tsx`、`components/settings/skill-market/{mcp-controller.ts,McpServers.tsx,presentation.ts,skill-controller.ts,InstalledSkills.tsx}`、`components/settings/expert-squad/InstalledDetail.tsx`、`components/settings/NetworkPanel.tsx`、`utils/expert-squad-description.ts`。
- **人工逐张视觉复核的 11 张 Slice T 实屏截图**：
  `254-code-slash.png`（`T-01`/`P-05`）、`191-chat-stale.png`（`T-02`）、`196-duplicate-error.png`（`T-03`）、`215-delete-details.png`（`T-04`）、`268-skill-actions.png`（`T-05`）、`106-skill-details.png`（`T-06`）、`098-squad-members.png`（`T-07`）、`265-review.png`（`T-08`）、`074-sse-failed.png` & `031-proxy-test.png`（`T-09`）、`187-one-tool.png`（`T-10`）。

---

## 源码根因优化架构设计（两批次、16 项零冲突落地）

### 批次 1：后端 9 项根因修复（`S-01`–`S-07` + `T-05` 后端 + `T-06` 后端）

| 编号 | 级别 | 根因修复设计（单一事实来源） | 目标文件 |
| --- | --- | --- | --- |
| **`S-01`** | **P1** | 修复卸载项目级专家团时显式 `replacementID: "base"` 被同名全局包静默跳过：`server/routes/squad-route-operations.ts` `replacePackageReferences` 在 `installationScope === "project"` 时移除 `if (globalReplacement) return replaced` 短路，按显式请求将当前项目配置与未钉选根会话的 `prompt_profile.active` 真实替换为 `replacementID`（`base`）并返回准确计数。 | `packages/opencorvus/src/server/routes/squad-route-operations.ts` |
| **`S-02`** | **P1** | 消除个人偏好笔记新增/删除已在 SQLite 提交后因后台整理失败返回 HTTP 500 导致重试重复写入：`server/routes/global-memory.ts` 在 `addNote`/`removeNote` 持久提交后捕获 `GlobalUserMemory.organize()` 抛出的整理错误（底层已将状态落盘为 `retry_wait` 并累加 `pendingChanges`），以原契约 HTTP 200 返回已提交的 `note`/`deleted`、真实 `organize: { status, revision }` 及 `document`。 | `packages/opencorvus/src/server/routes/global-memory.ts` |
| **`S-03`** | **P1** | 消除活跃专家团清单外部损坏后的 500、陈旧缓存诊断与冷启动阻断原生对话：① `expert-squad/prompt-profile-resolver/package.ts` 定义并抛出类型化 `PromptProfilePackageCorruptError`（在 `server/error-handler.ts` 映射为 HTTP 400），且在 `loadPackage` 失败时立即调用 `ExpertSquadRegistry.clearInventoryProjections()` 刷新库存缓存；② `expert-squad/prompt-profile-resolver/catalog.ts` `catalogInspection` 对损坏缓存条目同样清理缓存并回退 404/400 而非 500；③ `skill/mounts.ts` 在 `refresh: true` 时同步清理专家团缓存；④ `config/candidate-validation.ts` 与 `project/initialization.ts` 在项目冷启动初始化（`allowBrokenActiveProfile: true`）以及未变更 `prompt_profile.active` 的无关 `PATCH /config` 中允许已持久化的损坏活跃专家团不阻断原生对话或无关设置，同时仍严格拒绝显式切换到损坏/未知专家团（400）。 | `packages/opencorvus/src/expert-squad/prompt-profile-resolver/{package,catalog}.ts`, `packages/opencorvus/src/skill/mounts.ts`, `packages/opencorvus/src/config/candidate-validation.ts`, `packages/opencorvus/src/project/initialization.ts`, `packages/opencorvus/src/server/error-handler.ts` |
| **`S-04`** | P2 | 阻断非法 `webhookPort`/`webhookPath`/`wecom.agentId`/`googlechat.serviceAccount` 等确定性渠道错误在落盘前通过校验：`config/model-reference-validation.ts` `validateProviderAndChannelDeclarations` 复用 `@opencorvus-ai/channel-config` 的 `channelState(id, raw, {})`，在写入配置文件与停止健康监听器前以 HTTP 400 `ConfigCandidateValidationError` 拒绝确定性格式/范围错误（保留未填全凭据的部分草稿可编辑性）。 | `packages/opencorvus/src/config/model-reference-validation.ts` |
| **`S-05` (`P-08`)** | P2 | 补齐渠道端点 URL 与 `server.publicUrl` 后端校验并阻断无效附件链接：`config/model-reference-validation.ts` 校验 `server.publicUrl` 及 `ChannelCatalog` 全部 HTTP(S) 端点 URL 字段（`matrix.homeserver`、`mattermost.url`、`nextcloud-talk.baseUrl`、`synology-chat.incomingUrl`、`clickclack.baseUrl` 等）；`channel/attachment.ts` `publicUrl()` 校验解析得到的公网基地址为合法 `http://`/`https://` URL，否则抛 `ChannelAttachmentConfigError`（HTTP 400）。 | `packages/opencorvus/src/config/model-reference-validation.ts`, `packages/opencorvus/src/channel/attachment.ts` |
| **`S-06`** | P2 | 统一 `POST /mcp` 与 `PATCH /config` 的 MCP 定义校验单一事实来源：`config/mcp-schema.ts` 导出单一 `validateMcpDefinition`（校验非空无首尾空白名称、本地 `command[0]` 非空、远程绝对 `http://`/`https://` URL、RFC 7230 合法 HTTP 请求头名与无换行请求头值），同时被 `mcp/config-mutation.ts` 与 `config/model-reference-validation.ts` 复用（保留 `PATCH /config` 传 `null` 删除历史坏键）。 | `packages/opencorvus/src/config/mcp-schema.ts`, `packages/opencorvus/src/mcp/config-mutation.ts`, `packages/opencorvus/src/config/model-reference-validation.ts` |
| **`S-07`** | P3 | 阻断同项目多启用渠道绑定同一 webhook 监听端口并在运行态暴露部分失败：`config/model-reference-validation.ts` 在落盘前检测同项目已启用非计划渠道之间的有效 `(webhookHost, webhookPort)` 冲突并抛 HTTP 400；`channel/supervisor.ts` 在 `State` 保留脱敏后的 `failedChannels` 摘要并于 `snapshot().detail` 显式呈现（同步更新 `test/channel-supervisor-start-receipt.test.ts` 正向契约）。 | `packages/opencorvus/src/config/model-reference-validation.ts`, `packages/opencorvus/src/channel/supervisor.ts`, `packages/opencorvus/test/channel-supervisor-start-receipt.test.ts` |
| **`T-05`（后端）** | P2 | 保留技能库拖拽导入的项目技能所有权使其支持确认删除：`skill/manager.ts` `importFile` 在写入 `<project>/.opencorvus/skill/<slug>/` 时同步写入宿主清单 `.opencorvus-skill-source.json`（`kind: "path"`, `source: <targetDir>/SKILL.md`）；`skill/installed-inventory.ts` 在命中 `isExternalSkillLocation` 之前优先识别 `manifest?.kind === "path"` 为 `source_type: "config_path"` 并保留 `source`，未带清单的手工外部文件仍保持受保护的 `external`。 | `packages/opencorvus/src/skill/{manager,installed-inventory}.ts` |
| **`T-06`（后端）** | P2 | 将技能库损坏 ZIP/空包/缺失 `SKILL.md` 等用户输入错误从 HTTP 500 转为类型化 HTTP 400：`skill/manager.ts` 定义 `SkillManager.ImportError`（`NamedError`，`reason`: `invalid_zip` / `invalid_archive` / `missing_skill_md` / `duplicate_identity` / `invalid_name`），`server/error-handler.ts` 与 `server/routes/skill.ts` 映射为 HTTP 400。 | `packages/opencorvus/src/skill/manager.ts`, `packages/opencorvus/src/server/{error-handler,routes/skill}.ts` |

---

### 批次 2：Overlay 9 项干净文件 UI 根因优化（`T-02`–`T-10`）

| 编号 | 级别 | 根因修复设计（单一事实来源） | 目标文件 |
| --- | --- | --- | --- |
| **`T-02`** | **P1** | 修复 MCP 新增过程中切换至对话/工作能力页后新生效连接长期缺失：`services/mcp.ts` 导出响应式 `mcpCatalogRevision` 并在每次 MCP 变更成功落盘后递增；`mcp-controller.ts` 即使面板已切走仍在服务端落盘后调用 `notifyResourceChange()`；`ConversationCapabilityPanel.tsx` 监听 `mcpCatalogRevision()` 与 `sessionConfigRefreshToken()`，在同项目能力页打开状态下自动重拉 `GET /chat/capability` 或 `GET /work/capability`。 | `packages/overlay/src/services/mcp.ts`, `packages/overlay/src/components/settings/skill-market/mcp-controller.ts`, `packages/overlay/src/components/settings/ConversationCapabilityPanel.tsx` |
| **`T-03`** | P2 | 消除慢速添加 MCP 超过 15 秒并在切页后服务端实际成功，重开却残留表单并报重名冲突：① `services/mcp.ts` 将 `addMcpServer` 超时提升至 `45_000`ms 覆盖正常 MCP 握手；② `mcp-controller.ts` 在 `write()` 成功后即使离开面板仍调用 `onReceipt?.()` 退场草稿，且在重新加载 MCP 状态列表时若存在已提交待定草稿名已出现在权威列表则自动清理草稿并展示明确已保存提示。 | `packages/overlay/src/services/mcp.ts`, `packages/overlay/src/components/settings/skill-market/mcp-controller.ts` |
| **`T-04`** | P2 | 为每个 MCP 服务提供单行删除入口并把引用冲突提升为主错误指引：`McpServers.tsx` 与 `mcp-controller.ts` 新增单服务删除按钮（`data-ui="mcp-connection-remove"`）与具名单项确认弹窗（复用 `DELETE /mcp` 单元素 `names: [name]`）；`presentation.ts` 与 `mcp-controller.ts` 解析 `ConversationCapabilityInvalidAssignmentError`（识别 `chat`/`work` 与服务名），在主横幅直接以当前界面语言告知冲突产品与前往重置路径。 | `packages/overlay/src/components/settings/skill-market/{McpServers.tsx,mcp-controller.ts,presentation.ts}`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` |
| **`T-05`（UI 联调）** | P2 | 依赖后端 `T-05` 暴露 `source_type: "config_path"` 与 `source`，自动启用 `InstalledSkills.tsx` 既有确认删除按钮并验证移除后列表与磁盘一致清理。 | （由后端 `T-05` 贯通现有 `InstalledSkills.tsx`） |
| **`T-06`（UI 层）** | P2 | 对齐技能库与专家团市场的损坏 ZIP 本地化错误体验：`skill-controller.ts` 识别后端 `SkillImportError`（`invalid_zip`/`invalid_archive`/`missing_skill_md`）并展示清晰本地化主摘要（与 `expert_squad.error.invalid_zip` 对齐），同时保留可折叠技术详情。 | `packages/overlay/src/components/settings/skill-market/skill-controller.ts`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` |
| **`T-07`** | P2 | 修复已安装专家团「成员与能力」页 8 个已审校中文角色名退回英文：`InstalledDetail.tsx` 复用 `expertSquadAgentCopy(squad, { id: agentID, label: declaredProjection.label }).label` 渲染角色标题，与专家团市场保持同一译文来源。 | `packages/overlay/src/components/settings/expert-squad/InstalledDetail.tsx` |
| **`T-08`** | P3 | 消除技能库刷新期间同时显示“安装成功/重新加载中”与“没有匹配的已安装技能”：`InstalledSkills.tsx` 将无匹配空态门控在 `!loading() && skillInventoryCurrent()`，加载中搜索展示中性“正在刷新已安装技能列表…”。 | `packages/overlay/src/components/settings/skill-market/InstalledSkills.tsx`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` |
| **`T-09`** | P3 | 中文化 MCP 传输错误与网络代理测试失败主摘要：`presentation.ts` 对 `SSE error: Non-200 status code (N)`、`ECONNREFUSED`、`ETIMEDOUT` 等常见传输错误输出本地化主摘要并将原始诊断保留在 tooltip/详情；`NetworkPanel.tsx` 对代理隧道拒绝（`502`/`407`）、连接拒绝、超时输出本地化主摘要并将原始英文传输报文移入 `details`。 | `packages/overlay/src/components/settings/skill-market/{presentation.ts,McpServers.tsx}`, `packages/overlay/src/components/settings/NetworkPanel.tsx`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` |
| **`T-10`** | P3 | 修复英文 MCP 工具数单数误用复数 `"1 tools"`：`McpServers.tsx` 改用 `tc("mcp.discovered_tools_count", count, { count: marketNumber(count) })`，`i18n/{en-US,zh-CN}.json` 改为标准单复数对象 `{ "one": "{{count}} tool", "other": "{{count}} tools" }`。 | `packages/overlay/src/components/settings/skill-market/McpServers.tsx`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` |

---

### 并行隔离台账（由共享工作区并行轨道持有，本轮严禁交叉触碰）

| 编号 | 级别 | 所属脏文件 / 现状 | 处理策略 |
| --- | --- | --- | --- |
| `T-01` (`P-05`) | **P1** | `packages/overlay/src/components/ChatComposer.submission.ts`（当前被并行轨道 `R7-02` 持有修改） | 完整保留 Alpha/Beta 实机取证与 `254-code-slash.png` 截图；严禁交叉覆盖，待 `ChatComposer.submission.ts` 归清后独立接入 `/command` 目录与 `/session/:id/command` 派发 |

---

## 验收与实机复验计划

1. **后端正向契约测试**：新建 `packages/opencorvus/test/harness-slices-st-astra-remediation.test.ts`，逐项正向验证 `S-01`–`S-07`、`T-05`（后端）、`T-06`（后端），并复跑 `test/channel-supervisor-start-receipt.test.ts`。
2. **前端非 UI 纯契约测试**：新建 `packages/overlay/test/slices-st-astra-coherence.test.ts`，正向验证 `T-04` MCP 引用冲突解析、`T-06` 技能压缩包错误映射、`T-07` 已安装专家团中文角色名、`T-09` MCP/代理错误中文化与 `T-10` 复数规则。
3. **全仓静态门禁**：执行 `packages/opencorvus` `typecheck`、`packages/overlay` `typecheck` / `check:i18n` / `check:css-tokens` / `build`、`check:module-topology`、`check:package-topology`、`check:architecture-index`。
4. **独立隔离实机 + Node.js 有头可见 Chromium（`headless: false`）双语明暗复验（端口 `17936`/`17937`）**：
   - 逐项复验 `T-02`（MCP 新增时切到对话页，服务端完成后自动出现新生效服务）、`T-03`（新增后切走重开草稿已退场无重名陷阱）、`T-04`（失败 MCP 行提供单行删除按钮，删除受引用服务时主错误清晰标明对话/工作与重置引导）、`T-05`（拖拽导入本地技能后可直接确认删除）、`T-06`（拖拽损坏 ZIP 返回 400 + 中文化无效压缩包提示）、`T-07`（中文已安装 Academic Paper Review 成员页显示 8 个审校中文角色名）、`T-08`（技能刷新搜索期间不出现矛盾无结果提示）、`T-09`（中文 SSE 404 与代理 502 显示中文化主摘要 + 可展开技术详情）、`T-10`（英文单工具 MCP 显示 `1 tool`），全部截图由主协调器通过 `read_file` 人工逐张视觉复核。

---

## 交付与验收台账

| 阶段 | 提交范围 | 覆盖缺陷 | 自动化与门禁状态 | 实机复验状态 |
| --- | --- | --- | --- | --- |
| **Spec 落盘与索引** | `specs/records/2026-12/2026-12-27-harness-slices-st-astra-audit-and-optimization.md`、`specs/README.md`、`specs/records/2026-12/README.md` | Slice S（7）+ Slice T（10）共 17 项（落地 16 项零冲突 + 1 项并行隔离） | `check:architecture-index` 通过（21 篇文档、99 链接） | — |
| **批次 1（后端 9 项）** | `server/routes/{squad-route-operations,global-memory}.ts`、`server/error-handler.ts`、`expert-squad/prompt-profile-resolver/{package,catalog}.ts`、`expert-squad/registry/{inventory,public}.ts`、`skill/{manager,installed-inventory,mounts}.ts`、`config/{mcp-schema,model-reference-validation,candidate-validation}.ts`、`project/initialization.ts`、`mcp/config-mutation.ts`、`channel/{attachment,supervisor}.ts` + 正向测试（`harness-slices-st-astra-remediation.test.ts`、`channel-supervisor-start-receipt.test.ts`） | `S-01`..`S-07`, `T-05`（后端）, `T-06`（后端） | `harness-slices-st-astra-remediation.test.ts` 5/5 通过（54 断言）；`channel-supervisor-start-receipt.test.ts` 2/2 通过（9 断言）；`packages/opencorvus` `typecheck` 本批 18 文件 0 错误；`check:module-topology` 0/0/0、`check:package-topology` 0 循环 | 通过（含 `T-05` 拖入删除与 `T-06` 损坏 ZIP 400 跨端联调） |
| **批次 2（Overlay 9 项）** | `services/mcp.ts`、`components/settings/ConversationCapabilityPanel.tsx`、`components/settings/skill-market/{mcp-controller.ts,McpServers.tsx,presentation.ts,skill-controller.ts,InstalledSkills.tsx}`、`components/settings/expert-squad/InstalledDetail.tsx`、`components/settings/{NetworkPanel.tsx,network-proxy-feedback.ts}`、`i18n/{en-US,zh-CN}.json` + 纯函数测试（`slices-st-astra-coherence.test.ts`） | `T-02`..`T-10` | `slices-st-astra-coherence.test.ts` 6/6 通过（23 断言）；`packages/overlay` `typecheck` 0 错误、`check:i18n` 通过、`vite build` + `check:renderer-surface` 通过 | 有头可见 Chromium（`headless: false`，隔离端口 `17936`/`17937`，`zh-CN` 浅色 `1280×800` + `en-US` 深色 `1024×760`）9 张实屏截图逐张人工复核通过（`01`–`09`），0 未捕获页面异常，0 端口残留 |
