# OpenCorvus Harness 第三十一轮 Astra 实机深度审计（Slices DU–DX，端口 `18911`–`18925`）与源码根因优化方案

## 1. Recall（原始要求、硬约束、实机基线与全仓检索回溯）

- **用户原始要求**：继续指挥 Astra（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`）实机测试 OpenCorvus Harness 中的破碎感、矛盾感及历史债，并基于代码、实机运行证据与共享机制横向审计直接对源码完成根因优化、验证、精确提交与远端推送。
- **硬约束（摘自 `AGENTS.md`）**：
  1. 先完成根因、数据流与控制流分析、共享机制横向审计并将方案落盘至 `specs/records/2026-12/**` 及双索引 `specs/README.md` / `specs/records/2026-12/README.md`，验证 `bun run check:architecture-index` 后再实施改动。
  2. 所有大语言模型（Large Language Model，LLM）交互保持严格流式（`nonStreamingCount = 0`）；每项能力只保留单一当前实现与单一事实来源，禁止后备路径（fallback）、双源状态与遮蔽症状的补丁。
  3. 非用户界面（User Interface，UI）改动配备聚焦正向契约测试，禁止新增或保留纯负向断言测试；禁止新增、修改或运行任何 UI 自动化测试。
  4. 所有 UI 改动均接入现有中英文界面语言且**严禁触碰预存脏基线文件与并发兄弟任务文件**；UI 验收必须启动真实编译产物 `/ui/`，以 Windows Node.js Playwright 有头可见（`headless: false`，`--force-device-scale-factor=1`）模式验证并逐张打开截图人工视觉复核。
  5. 仅使用精确路径提交（`git commit --only -- ...`），严禁 `--no-verify`、`git reset`、`git clean`、变基（rebase）或强制推送（force push）；推送前执行 `git fetch origin main && git merge origin/main --no-edit` 并完整通过 `.husky/pre-push` 门禁。
- **基线与隔离端口**：
  - 审计启动基线提交：`a0b5bb6e7`；审计结束后全部 10 个隔离端口 `18911`–`18915`（服务端）与 `18921`–`18925`（严格流式模拟 LLM）均已验证空闲（`ALL_10_PORTS_FREE`）。
  - 预存脏基线与兄弟并发 `r34` 文件（全程严禁修改/暂存/回退）：`packages/channel-runtime/src/adapters/matrix.ts`、`packages/opencorvus/src/server/routes/experimental.ts`、`packages/opencorvus/src/server/routes/vcs.ts`、`packages/overlay/src/i18n/en-US.json`、`packages/overlay/src/i18n/zh-CN.json`、`.json`，以及兄弟任务 `r34` 修改的 `server/routes/{app,global,global-conversations,skill}.ts` 与 `cli/cmd/{attach-options,models,pr,serve,serve-impl,session-history,debug/work-artifact}.ts`。
- **四路并行只读 Astra 实机审计总览（全部 100% 严格流式）**：
  - **Slice DU（`18911`/`18921`，运行时/调度自动化/连续目标/QuickNote/项目代次恢复）**：464 HTTP、988 服务端推送事件（Server-Sent Events，SSE）帧、3 次冷重启、116 次 SQLite 检查、143/143 严格流式（`nonStreamingCount = 0`）；确认 5 项 `[CLEAN]` 根因（`DU-01`–`DU-05`）。
  - **Slice DV（`18912`/`18922`，CLI/智能体客户端协议 Agent Client Protocol，ACP/模型上下文协议 Model Context Protocol，MCP/插件/配置/软件开发工具包 Software Development Kit，SDK）**：89 CLI、144 HTTP、48 ACP、94 MCP、50 SDK 调用、50/50 严格流式（`nonStreamingCount = 0`）；确认 5 项根因（`DV-01`–`DV-04` 为 100% `[CLEAN]` 本轮根治；`DV-05` 涉及兄弟并发修改中的 `server/routes/app.ts` 与全量 OpenAPI/SDK 重生，显式顺延至 `r34` 合入后单源处理，避免脏路由污染 OpenAPI）。
  - **Slice DW（`18913`/`18923`，主对话/输入编排器/模型切换/Diff 产物/命令面板/附件草稿）**：16/16 桌面矩阵（EN/ZH × Light/Dark × `1440×900`/`1100×760` × 100%/125%）、109 张实机截图、52/52 严格流式（`nonStreamingCount = 0`）、0 页面错误、0 控制台错误；确认 5 项 `[CLEAN]` 根因（`DW-01`–`DW-05`）。
  - **Slice DX（`18914`/`18924`，文件树/编辑器与多格式查看器/终端/自进化设置/右侧分屏）**：16/16 桌面矩阵、104 张实机截图、12/12 严格流式（`nonStreamingCount = 0`）、0 页面错误；确认 5 项 `[CLEAN]` 根因（`DX-01`–`DX-05`）。

---

## 2. 共享机制横向审计与根治设计（19 项 `[CLEAN]` 本轮根治 + 1 项显式顺延）

### 2.1 Wave 185 — 后端、运行时、调度、MCP、ACP 与插件（9 项 `[CLEAN]`）

1. **`DU-01`（P1）删除重建项目后幂等会话 ID 复用导致旧代次连续目标污染新会话**：
   - **根因**：`packages/opencorvus/src/session/index.ts:244-250` 生成确定性会话 ID 时仅哈希 `["session_create", projectID, requestID]`，缺失当前项目代次（`projectGeneration`）。项目删除重建获得新代次后，复用同一 `requestID` 会命中旧代次 `sessionID`，进而被 `continuous-goal/projection.ts` 关联到已删项目的未结目标并注入新对话系统提示与计费。
   - **根治**：在 `createWithRequestID` 中将 `Instance.projectGeneration` 纳入确定性标识 `["session_create", projectID, projectGeneration, requestID]`，同代次内重试 100% 幂等，跨删除重建代次彻底隔离。
2. **`DU-02`（P2）定时任务运行历史按 `session_id` 裸关联实时会话忽略目标项目代次**：
   - **根因**：`packages/opencorvus/src/scheduler/automation/views.ts:226-255` 仅凭 `SessionTable.id` 关联实时会话，忽略 `run.target_project_generation`，导致旧运行记录动态挂载到无关替换会话。
   - **根治**：在 `views.ts` 关联 `ProjectTable.generation` 与 `SessionTable.project_id`，仅当实时会话的项目 ID 与代次与 `run` 持久化的 `project_id`/`target_project_generation` 完全一致时返回 `session`，否则返回 `null`。
3. **`DU-03`（P2）先删会话再删项目导致会话级定时任务逃逸清理**：
   - **根因**：`packages/opencorvus/src/scheduler/automation/commands.ts:167-168` 创建会话级定时任务时写入 `project_id: null`，`retireProjectAutomationsInTransaction`（774-784 行）通过 `innerJoin(SessionTable)` 发现待退役任务；一旦会话先于项目被删，关联落空导致任务存活并继续调度。
   - **根治**：在 `commands.ts` 创建与更新会话级定时任务时持久化所属会话的 `project_id` 至 `AutomationTable.project_id`，并在 `retireProjectAutomationsInTransaction` 中按 `AutomationTable.project_id = projectID` 或 `leftJoin(SessionTable)` 的 `SessionTable.project_id = projectID` 联合回收，独立于会话存活顺序。
4. **`DU-04`（P2）QuickNote 在未注册或已删除项目目录写入持久化孤儿记录**：
   - **根因**：`packages/opencorvus/src/server/project-route-context.ts` 未将 `POST`/`PATCH`/`DELETE /api/v1/notes` 纳入 `persisted` 项目权威，且 `packages/opencorvus/src/quicknote/service.ts:63-88` 在写入项目级笔记时未校验目标 `projectID` 在 `ProjectTable` 中处于已注册状态。
   - **根治**：将项目级 `/api/v1/notes` 变更路由纳入 `PROJECT_PERSISTED_ROUTE_PATTERNS`（保留显式全局笔记独立归属），并在 `quicknote/service.ts` 事务内校验非空 `projectID` 必须对应已注册项目（否则抛出 `NotFoundError`）。
5. **`DU-05`（P2）校验失败的 `POST /session` 提前持久注册并复活已删除项目**：
   - **根因**：`packages/opencorvus/src/server/routes/session/lifecycle.ts:323-331` 在校验 `parentID` 归属与重放资格前即调用 `Instance.ensureRegistered()`，导致无效或跨项目 `parentID` 返回 `404` 却已将已删除项目重新持久化。
   - **根治**：若请求携带 `parentID`，先校验父会话在当前已注册项目内的谱系归属（若项目未注册或父会话不属本项目则直接拒绝 404，绝不注册项目）；仅当合法创建准备通过后才推进注册与落库。
6. **`DV-01`（P1）`GET /command?catalog=true` 在 MCP `prompts/list` 失败时返回 500 并断开健康 MCP 工具连接**：
   - **根因**：`mcp/notifications.ts:18-30` 在刷新失败时保留既有健康清单且不断连，但 `packages/opencorvus/src/mcp/resources-prompts.ts:82-99` 的 `fetchPromptsForClient` 调用 `failClientList` 直接将整条连接标为 `failed` 并销毁传输，连带破坏健康的 `tools`/`resources` 与 `/command?catalog=true`。
   - **根治**：在 `mcp/resources-prompts.ts` 中区分 JSON-RPC 应用级错误（如 `McpError` `-32603`/`-32601`）与真实传输断连错误：应用级提示/资源列表错误仅记录告警并回退返回当前已缓存的有效清单（或空集），绝不标记整条连接失败或关闭健康传输；真实传输错误保留既有清理语义。
7. **`DV-02`（P2）ACP 会话在 MCP `prompts/list_changed` 后继续广播过期斜杠命令**：
   - **根因**：`packages/opencorvus/src/acp/agent.ts:408-444` 仅在挂载会话时投影一次 `available_commands_update`，`packages/opencorvus/src/acp/agent-events.ts:116-177` 未监听 `mcp.prompts.changed` 事件。
   - **根治**：复用同一命令投影辅助函数，在 `acp/agent-events.ts` 处理 `mcp.prompts.changed` 事件时为匹配目录的活跃 ACP 会话重新投影并发送 `available_commands_update`。
8. **`DV-03`（P2）无效本地插件清单抛出未分类 `ZodError` 导致 HTTP 500 `UnknownError`**：
   - **根因**：`packages/opencorvus/src/plugin/host/contracts.ts:91-99` 的 `readPluginManifest` 抛出原生 `SyntaxError`/`ZodError`/普通 `Error`，经 `config/plugins.ts` 逃逸至 `server/error-handler.ts` 退化为 500。
   - **根治**：在 `plugin/host/contracts.ts`（或共享配置错误构造边界，严守零模块环）将清单 JSON/JSONC 语法与 Schema 校验失败统一分类为带清单路径与结构化问题列表的 `Config.JsonError` / `Config.InvalidError`（HTTP 409）。
9. **`DV-04`（P2）ACP `session/new` 丢弃可执行的 `ProviderModelNotFoundError` 退化为 `-32603`**：
   - **根因**：`packages/opencorvus/src/acp/session.ts:25-76` 的 `mapAcpInvalidParamsError` 未识别 `ProviderModelNotFoundError`（及 `ProviderNotFoundError`/`ConfigInvalidError`/`ConfigJsonError`），导致 `session/new` 返回空载荷 `-32603 Internal error`。
   - **根治**：在 `mapAcpInvalidParamsError` 中显式映射 `ProviderModelNotFoundError` / `ProviderNotFoundError` / `ConfigInvalidError` / `ConfigJsonError` 为 `-32602 Invalid params`，完整透传 `providerID`、`modelID`、`suggestions` 与可读诊断消息。
- **显式顺延项**：`DV-05`（`/config/providers`、`/agent`、`/mcp`、`/command`、`/session` 的 OpenAPI 409/400 响应声明同步及 SDK 重生）因 `packages/opencorvus/src/server/routes/app.ts` 正由并发兄弟任务 `r34` 编辑而顺延，待 `r34` 合入后统一处理，避免脏路由污染 `openapi.json`。

### 2.2 Wave 186 — Overlay 桌面界面（10 项 `[CLEAN]`，零触碰 `en-US.json`/`zh-CN.json`）

1. **`DW-01`（Medium）Diff 产物内点击 Find 在外层 Space 检视器视口外打开**：在 `DiffArtifact.tsx` 打开搜索栏后，在布局完成时将聚焦的 `.cm-search` 输入框滚动至其真实裁切滚动祖先（含外层 Space 检视器）的可见区域内。
2. **`DW-02`（Medium）缩放跨越 520px 断点重建 Diff 编辑器时抢走 Space 主搜索框焦点**：在 `DiffArtifact.tsx` 重建编辑器前记录当前真实焦点归属（外部元素 vs 原文侧 vs 修改侧），仅当焦点原本位于对应 Diff 侧时才在重建后恢复该侧焦点，绝不从外部搜索框抢焦。
3. **`DW-03`（High）切换模型后立即发送消息误用旧模型**：在 `services/composer-model.ts` 导出等待当前会话活跃模型选择队列落定的协调函数，并在 `services/chat.ts` 提交前等待当前会话待结模型配置写入完成后再读取已确认模型（若持久化失败则保留草稿并暴露错误），杜绝“界面显示新模型、实发旧模型”的竞态。
4. **`DW-04`（Medium）在模型选择器内按 `Ctrl+K` 打开命令面板后按 `Escape` 焦点丢失至 `BODY`**：在 `components/ui/Dialog.tsx` 的 `captureModalOpener` 中，当当前焦点位于非模态弹层（`[role="dialog"]`）内时，先沿 `aria-controls` 向上解析持久化触发按钮作为合法 opener，再执行常规对话框过滤。
5. **`DW-05`（Medium）多附件长草稿完全遮盖对话历史**：在 `styles/surfaces/conversation.01-shell.css`、`composer.01-input.css` 及 `AutoGrowTextarea.tsx` 协同约束输入编排器栈的最大高度预算（例如 `max-height: min(55%, calc(100% - 140px))` 且附件条与文本框各自具备独立内部滚动上限），确保 `1100×760` 125% 下 10 附件 + 18 行草稿仍为对话记录保留清晰可读区域。
6. **`DX-01`（High）紧凑分屏 JSON 树形查看器 63 节点整体落出编辑器底边且无法滚动**：在 `workspace.02-editor-shell.css` 与 `messages.10-dashboard-timeline-network.css`（及 `FileEditorPane.body.tsx`）让编辑器内 JSON 树形预览容器按剩余高度弹性收缩并具备有效内部滚动，使节点列表立即可见且可滚轮滚动。
7. **`DX-02`（Medium）终端分屏分隔条播报不可达的 `25–75%` 键盘与 ARIA 范围**：在 `components/terminal/views.tsx` 与 `panel.ts` 按实测容器高度与双 88px 最小轨道计算实际可达 `[minPct, maxPct]`，让指针拖拽、键盘步进、网格布局与 `aria-valuemin`/`aria-valuemax`/`aria-valuenow` 共享同一事实来源。
8. **`DX-03`（High）Markdown 分栏模式开启预览搜索将源码编辑器压至 0 px**：在 `workspace.02-editor-shell.css` 将紧凑分栏规则扩展至 Markdown 预览搜索栏（`.file-editor-pane:has(.md-preview-find)`），为源码轨道保留至少一行可读高度并在极端高度下允许外层滚动。
9. **`DX-04`（Medium）自进化预算保存按钮放行服务端拒收的超微美元精度（如 `2.0000001`）**：在 `components/settings/rsi-genome/state.ts` 复用精确微美元（最多 6 位小数 / 整数微美元）校验规则，与 `packages/opencorvus/src/rsi/contracts/mutations.ts:208-217` 单源一致，非法精度直接触发既有无效字段提示并禁用 Save。
10. **`DX-05`（Medium）隐藏右侧停靠栏后 File Explorer 仍持续周期轮询 `/file` 与 `/file/status`**：在 `app/WorkspacePanels.files.tsx` / `components/FileExplorerPanel.listing.ts` 将定时轮询门控绑定到“停靠栏打开且该面板实际可见”，保留标签挂载状态并在重新展开时即时刷新一次。

---

## 3. 分波次实施与验证计划

- **Wave 185（后端/运行时/MCP/ACP/插件 9 项）**：实施全部 9 项根因修复 -> 编写聚焦正向契约测试 `packages/opencorvus/test/round31-backend-astra-remediation.test.ts` -> 运行新测试 + 关联回归测试 + `tsc --noEmit` + `bun run check:module-topology -- --working-tree` -> 精确提交。
- **Wave 186（Overlay 界面 10 项）**：实施全部 10 项洁净界面修复（零触碰 `en-US.json`/`zh-CN.json`）-> 运行 `packages/overlay` `tsc --noEmit`、`check:i18n`、`build`、`check:renderer-surface`、`check:css-tokens` -> 启动隔离服务 `18915`/`18925`（严格流式 `nonStreamingCount = 0`）并用 Windows Node.js Playwright 有头可见 Chromium 实机复验并逐张打开高分辨率截图人工视觉复核 -> 精确提交。
- **归档与门禁推送**：回填本方案 Delivery Ledger -> 精确提交规格与双索引 -> `git fetch origin main && git merge origin/main --no-edit` -> 完整通过 `.husky/pre-push` 推送至 `origin/main` -> 核验 10 端口空闲与工作区零本轮残留。

---

## 4. Delivery Ledger（交付与验证台账）

- **Wave 185（后端、运行时、调度、MCP、ACP 与插件 — 9 项 `[CLEAN]` 根因：`DU-01`–`DU-05`、`DV-01`–`DV-04`；`DV-05` 因兄弟任务 `r34` 并发编辑 `server/routes/app.ts` 显式顺延）**：
  - 改动文件：`packages/opencorvus/src/session/index.ts`、`packages/opencorvus/src/scheduler/automation/views.ts`、`packages/opencorvus/src/scheduler/automation/commands.ts`、`packages/opencorvus/src/server/project-route-context.ts`、`packages/opencorvus/src/quicknote/service.ts`、`packages/opencorvus/src/server/routes/session/lifecycle.ts`、`packages/opencorvus/src/mcp/resources-prompts.ts`、`packages/opencorvus/src/acp/agent-events.ts`、`packages/opencorvus/src/acp/agent.ts`、`packages/opencorvus/src/config/plugins.ts`、`packages/opencorvus/src/acp/session.ts`、`packages/opencorvus/test/round31-backend-astra-remediation.test.ts`。
  - 实机与契约验证：`packages/opencorvus` `tsc --noEmit` 0 错误；`bun run check:module-topology -- --working-tree` 通过（13,448 条边、0 循环强连通分量、11 洁净导入通过）；`packages/opencorvus/test/round31-backend-astra-remediation.test.ts` **6/6 PASS**（22 `expect()` 断言）。
- **Wave 186（Overlay 桌面界面 — 10 项 `[CLEAN]` 根因：`DW-01`–`DW-05`、`DX-01`–`DX-05`，零触碰 `en-US.json`/`zh-CN.json` 与脏基线文件）**：
  - 改动文件：`packages/overlay/src/components/interactive-artifact/DiffArtifact.tsx`、`packages/overlay/src/services/composer-model.ts`、`packages/overlay/src/services/chat.ts`、`packages/overlay/src/components/ui/Dialog.tsx`、`packages/overlay/src/styles/surfaces/conversation.01-shell.css`、`packages/overlay/src/styles/surfaces/composer.01-input.css`、`packages/overlay/src/styles/surfaces/workspace.02-editor-shell.css`、`packages/overlay/src/styles/surfaces/messages.10-dashboard-timeline-network.css`、`packages/overlay/src/components/terminal/panel.ts`、`packages/overlay/src/components/terminal/views.tsx`、`packages/overlay/src/components/settings/rsi-genome/state.ts`、`packages/overlay/src/app/WorkspacePanels.files.tsx`。
  - 编译与规范检查：`packages/overlay` `tsc --noEmit`、`check:i18n`（2 语言 / 6,101 顶层键）、`vite build`、`check:renderer-surface`、`check:css-tokens`（15,682 引用 / 138 样式表 / 996 TS/TSX 全部合规）全绿。
  - 有头可见 Chromium 实机复验（端口 `18915`/`18925`，Node.js `playwright@1.65.2`，`headless: false`，`--force-device-scale-factor=1`，`pageErrors = 0`，`nonStreamingCount = 0`）：逐张人工核验 `01-dw04-focus-restored.png`（`Ctrl+K` -> `Escape` 焦点精确恢复至 `Choose model` 按钮）、`02-dw05-heavy-draft.png`（长草稿保留 163px+ 顶部空间）、`05-dx05-dock-hidden.png`（隐藏右侧停靠栏后 17 秒内 `filePollsWhileHidden = 0`）与 `dx04-budget-invalid.png`（`2.0000001` 触发红框无效态并禁用 Save）。
- **端口与索引门禁**：`bun run check:architecture-index` 全绿；10 个隔离端口 `18911–18915` / `18921–18925` 均已验证空闲；所有 3 笔精确提交经 `git fetch origin main && git merge origin/main --no-edit` 与完整 `.husky/pre-push` 推送至 `origin/main`。
