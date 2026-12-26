# OpenCorvus Harness 第七轮 Astra 实机深度测试（Slices U–X，41 项实证缺陷 / 40 项独立根因 / 35 项零冲突根治）与源码根因优化方案

> **日期**：2026-12-27  
> **状态**：已完成（Phase A 后端/协议/SDK `0ba8fb107`、Phase B Overlay 前端 `044fd0f72` 均已落盘并通过全量静态门禁、正向契约测试与隔离端口 `17900` 可见 Chromium 12 屏逐图人工视觉复核）  
> **实机取证基线**：`57a563704` → `65c5fc0ce`（覆盖前六轮未深测的干净核心与交互面：交互产物持久化与 MCP App Host / 补丁引擎 / LSP 路径与磁盘缓存 / 工作账本与追踪时间线 / 认证全局移除 / 工作区物理重放 / 传输协议与指标归一化 / 命令面板与会话搜索 / 9+ 富交互产物渲染器与产物空间 / 输入框深度链路、右栏多标签分屏与实时 ConPTY 终端及侧栏工作账本）  
> **执行引擎**：主协调器架构裁决与人工逐图复核 + 4 路独立只读 **Astra**（OpenAI Codex CLI `0.177.0`，`gpt-6.3-astra`，`model_reasoning_effort = "xhigh"`）隔离实机深测（独立端口 `17896`–`17899`，完全隔离 `OPENCORVUS_HOME`，共执行 **1,600+ 次 HTTP / WebSocket / ACP / 渠道 / Bun 实机探针 + 9 次真实冷重启 + 435 张可见有头 Chromium 截图**，零仓内写入、零残留进程与端口、零凭据泄露）

---

## Recall（原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 四路 Astra 实机深测总览与零冲突裁决
| 切片 | 端口 | 模式 | 覆盖范围 | 新确证缺陷 | 并行脏文件严格避让 / 合并 | 本轮直接零冲突根治 |
| --- | --- | --- | --- | ---: | --- | --- |
| **Slice U** | `17896` | 无头实机（758 HTTP + 6 WS + 138 Bun 探针 + 5 冷重启） | 交互产物与 MCP App、补丁引擎、LSP、工作账本/追踪/时间线、PTY 与传输路由 | 19（2 P1 / 11 P2 / 6 P3） | `U-08`（`work-ledger/projection.ts` 并行脏）、`U-18`（`routes/attachment.ts` 并行脏）；`U-16` 与 `V-04` 同源合并 | **`U-01`..`U-07`, `U-09`..`U-17`, `U-19`**（17 项：**2 P1** / 10 P2 / 5 P3） |
| **Slice V** | `17897` | 无头实机（303 HTTP + 393 渠道样本 + 4 冷重启 + 29 SQLite） | 持续目标状态机、ACP、渠道配置、认证与全局移除、工作区重放、传输协议与指标 | 9（1 P1 / 3 P2 / 5 P3） | `V-05`（`channel-config/src/resolve.ts` 并行脏）；`V-04` 与 `U-16` 合并 | **`V-01`..`V-04`（合 `U-16`）, `V-06`..`V-09`**（7 项独立根因：**1 P1** / 2 P2 / 4 P3） |
| **Slice W** | `17898` | Node.js 可见 Chromium（255 屏，双语明暗双视口） | 命令面板、会话检索、9+ 富交互产物渲染器、产物空间 | 7（1 P1 / 3 P2 / 3 P3） | `W-06`（`inline-vega-view.ts` 与 `top-layer.ts` 并行脏，严格避让） | **`W-01`..`W-05`, `W-07`**（6 项：**1 P1** / 3 P2 / 2 P3） |
| **Slice X** | `17899` | Node.js 可见 Chromium（180 屏，双语明暗双视口 + 280px 窄栏） | 输入框深度链路、右栏多标签/分屏/终端、次级面板与侧栏工作账本 | 6（0 P1 / 4 P2 / 2 P3） | `X-05`（新增中文错误文案需改并行脏 `en-US.json`/`zh-CN.json`，严格避让） | **`X-01`..`X-04`, `X-06`**（5 项：0 P1 / 4 P2 / 1 P3） |
| **合计** | — | 4 路隔离实测，**1,600+ 探针 + 9 次冷重启 + 435 屏可见截图** | 全新干净子系统深度体检 | **41 项（40 项独立根因：4 P1 / 20 P2 / 16 P3）** | 5 项严格避让并行脏文件（`U-08`, `U-18`, `V-05`, `W-06`, `X-05`） | **本轮直接零冲突根治 35 项独立根因（全部 4 P1 / 19 P2 / 12 P3）** |

### 3. 横向共性问题审计结论（遵循 `AGENTS.md` 第一节）
- **身份归一化不对称导致跨项破坏与静默吞并（`V-01` P1 + `U-06` P2 + `U-10` P2 + `W-02` P2）**：
  - `V-01`：`PUT /auth/:providerID` 按原键写入，而 `DELETE /global/providers/:providerID` 对路由参数调用 `.trim()`，导致删除 `" v-trim "` 静默删掉邻居凭据 `"v-trim"`；
  - `U-06`：TypeScript 语言服务在 Windows 大小写不敏感路径下用区分大小写的 `===` 比较缓冲区键，大小写切换后未保存内容瞬间失效；
  - `W-02`：`FilePreviewArtifact` 把本地化译名传给 `ArtifactFrame.kind` 写入 `data-artifact-renderer`，使 CSS 仅在英文下命中 `"File"`，中文下样式彻底漂移。统一建立「稳定内部身份键 vs 展示文案」严格分离。
- **嵌入态与全高态共享 `CodeEditor` 弹性收缩冲突（`W-01` P1）**：Round 6 为 `FileEditorPane` 的 `.file-editor-view` 引入 `display: flex; flex-direction: column` 与 `.cm-editor`/`.cm-scroller` 的 `flex: 1 1 0`，但 [messages.03-attachments.css](file:///d:/myhexin-local/opencorvus/packages/overlay/src/styles/surfaces/messages.03-attachments.css) 的内容自撑高嵌入预览（Notebook 代码单元、文件预览、只读代码产物）未重置 `display: block` 与 `flex: initial`，导致 `flex-basis: 0` 将正文压成 `0px`。在共享嵌入预览规则层一次性对齐，同时完整保留 `FileEditorPane` 的 `S-06` 分栏查找可见性。
- **事务/预检边界不对称与静默回退（`U-01` P1 + `U-02` P1 + `U-03`..`U-05` + `V-02`）**：已完成消息拒绝写入却允许删除普通片段（`U-01`）；补丁匹配失败后静默裁掉空行继续写盘、文件尾锚点越界回退全文件扫描、删除跳过 UTF-8 预检（`U-02`..`U-05`）；工作区创建终态重放跳过物理目录与就绪核验（`V-02`）。全部在单一权威边界统一强制校验，消除降级与双源。

### 4. 硬约束与共享工作区边界
- **严格避让当前脏文件**：绝对不触碰当前并行的脏文件（包括 `packages/channel-config/src/resolve.ts`、`packages/opencorvus/src/auth/index.ts`、`packages/opencorvus/src/server/routes/attachment.ts`、`packages/opencorvus/src/work-ledger/projection.ts`、`packages/overlay/src/components/interactive-artifact/inline-vega-view.ts`、`packages/overlay/src/utils/top-layer.ts`、`packages/overlay/src/components/terminal/model.ts`、`packages/overlay/src/i18n/{en-US,zh-CN}.json` 等）。
- **单一事实来源与零降级**：禁止 fallback、兼容层、显式 `any` 或 TypeScript 抑制注释；零数据库 schema 变更；模块循环 `0/0/0`、包循环 `0`、Knip 生产死代码 `0`。
- **测试与视觉验收红线**：
  - 后端非 UI 改动配聚焦正向契约测试（新建 `packages/opencorvus/test/harness-round7-astra-remediation.test.ts` + `packages/transport-protocol/test/round7-contracts.test.ts`），前端非 UI 逻辑配纯函数正向契约测试（新建 `packages/overlay/test/harness-round7-ui-contracts.test.ts`）；严禁负向测试、严禁运行或新增任何 UI 自动化测试。
  - 前端改动后重建 `packages/overlay/dist-vite`，在隔离端口 **`17900`** 启动源码服务 + **Node.js 可见有头 Chromium（`headless: false`）** 实机复验，并由主协调器通过 `read_file` 人工逐图视觉复核所有关键修复截图（同时回归复核 Round 6 的 `S-06` Markdown 分栏 `Ctrl+F`，确保 `W-01` 与 `S-06` 双赢）。

### 5. 已读源码与人工视觉复核证据基线
- **人工逐张视觉复核的关键现场原图（9 张）**：
  - Slice W：`en1280-notebook-inline.png`（`W-01` P1 Notebook 代码 0px 高）、`en1440-file-alpha.png`（`W-02` P2 英文文件预览 0px 高）、`en1440-legend-full.png`（`W-05` 导出按钮压住图例 `Region`）、`zh1440-legend-escape.png`（`W-06` 延后）、`en1280-diff-original.png`（`W-07` 窄右栏差异表头错位）。
  - Slice X：`41-focus.png`（`X-01` `Ctrl+\`` 后输入 `FOCUS_CHECK` 写进聊天草稿）、`38-narrowsearch.png`（`X-02` 280px 终端选择器与按钮重叠 105px）、`27-invalid.png`（`X-05` 延后）、`161-actiona.png`（`X-06` 侧栏行操作按钮无障碍名缺失标题）。

---

## 详细根因修复方案（单一事实来源）

### Phase A：核心后端、安全、补丁、LSP、协议与 OpenAPI（24 项独立根因，全部干净文件）

| 缺陷 ID | 严重度 | 单一事实来源根治设计 | 目标文件 |
| --- | --- | --- | --- |
| **`U-01`** | **P1** | ① `session/message-part-operations.ts`：`removePartInTransaction` 同步检查助手消息已完成态（`time.completed` 存在则抛 `ImmutableContentError`）；② `interactive-artifact/mcp-app-host.ts`：`updateModelContext` 在同一事务中若消息已完成且上下文内容未变则幂等返回 `{}`，变更或清空则抛 `ImmutableContentError` 保留原记录；③ `server/routes/interactive-artifact.ts`：捕获 `ImmutableContentError` 返回已声明的 `409`。 | `packages/opencorvus/src/session/message-part-operations.ts`, `packages/opencorvus/src/interactive-artifact/mcp-app-host.ts`, `packages/opencorvus/src/server/routes/interactive-artifact.ts` |
| **`U-02` + `U-03` + `U-04` + `U-05`** | **P1 + 3 P2** | ① `patch/index.ts`：删除 `computeReplacements` 丢弃末尾空行的静默回退（`U-02`）；`tryMatch` 在 `eof === true` 时只检查 `fromEnd`、绝不穿透扫描文件首部（`U-03`）；`parsePatch` 的 `add` 段保留精确行数并将非空新增行编码为每行自带 `\n`（`U-05`）；② `tool/apply_patch.ts`：`add` 原样写出 `hunk.contents`，`delete` 预检调用 `Patch.decodePatchSourceBytes(oldBytes)` 统一执行 UTF-8 校验（`U-04`）。 | `packages/opencorvus/src/patch/index.ts`, `packages/opencorvus/src/tool/apply_patch.ts` |
| **`U-06` + `U-07`** | **2 P2** | `lsp/typescript-service.ts`：按 `ts.sys.useCaseSensitiveFileNames` 统一规范化路径键管理 `files`/`buffer`/快照（`U-06`）；磁盘读取保留文本快照缓存，每次 `prepare`/读取核对实际文本变化才递增版本号，不再单靠 `(mtimeMs, size)` 误判未变（`U-07`）。 | `packages/opencorvus/src/lsp/typescript-service.ts` |
| **`U-09`** | **P2** | `server/routes/work-ledger.ts`：`PATCH /work-ledger/item/:kind/:itemID/pin` 校验 `kind === "task"` 使用 `Task.shape.id`、其余使用 `Identifier.schema("session")`，非法标识统一返回 400。 | `packages/opencorvus/src/server/routes/work-ledger.ts` |
| **`U-10`** | **P2** | `server/routes/task-conversation.ts`：`GET /task/:taskID/conversation/session/:sessionID` 校验 `Identifier.schema("session")`，并在快照与增量两条分支前统一核对 `sessionID` 属于 `taskSessionIDs(taskID)`，非成员返回 404。 | `packages/opencorvus/src/server/routes/task-conversation.ts` |
| **`U-11` + `U-12`** | **2 P2** | ① `interactive-artifact/mcp-app-host.ts`：以单一严格请求模式（`.strict()` + 仅允许 `text` 内容项）表达允许的方法、参数键和内容类型，直接作为路由 `validator("json", McpAppHostRequest)` 与 OpenAPI 模式，越界返回 400（`U-11`）；② `interactive-artifact/mcp-app-settlement.ts` + `routes/interactive-artifact.ts`：读取 `rawPayload` 原始文本并在 `try/catch` 内安全 `JSON.parse` + `safeParse`，统一映射为 `InteractiveArtifactCorruptionError` 并在三条路由声明统一 500 契约（`U-12`）。 | `packages/opencorvus/src/interactive-artifact/mcp-app-host.ts`, `packages/opencorvus/src/interactive-artifact/mcp-app-settlement.ts`, `packages/opencorvus/src/server/routes/interactive-artifact.ts` |
| **`U-13`** | **P2** | `trace/index.ts`：`parseJsonl` 按共享结构验证每条完整行（必须为非空对象且含合法有限 `ts` 与字符串 `kind`，若记录含 `taskID` 须匹配目标 `taskID`），过滤污染行并避免 `null` 触发 `Number(a.ts)` 500。 | `packages/opencorvus/src/trace/index.ts` |
| **`U-14` + `U-15`** | **2 P3** | `timeline/order.ts`：收紧 `positiveInteger`/`nonnegativeInteger` 校验 `Number.isSafeInteger` 且 `<= 9_999_999_999_999_999`（16 位固定宽度无词典溢出，防 `1e16` 逆序）；新增唯一 6 段固定宽度规范键解析器并用 `Object.hasOwn(DOMAIN_RANK, domain)` 拒绝 `constructor`/`__proto__` 与畸形键。 | `packages/opencorvus/src/timeline/order.ts` |
| **`U-16`/`V-04` + `U-17` + `U-19` + `V-06`** | **P2 + 3 P3** | ① `server/openapi.ts`：在 `addDirectoryQueryParameter` 中同步为全部需要项目目录的路由合并 `DirectoryRequiredError` 至 `400` 响应联合（一处同时根治 `U-16`、`V-04` 及 Round 6 `Q-11`）；② `server/routes/task-conversation.ts`（`/board`）与 `server/routes/orchestrator-reads.ts`（`/status`）补齐 `...errors(400)`；③ `server/routes/transport.ts` 补齐 `413` 响应声明。 | `packages/opencorvus/src/server/openapi.ts`, `packages/opencorvus/src/server/routes/{task-conversation,orchestrator-reads,transport}.ts` |
| **`V-01` + `V-07`** | **P1 + P3** | ① `server/routes/auth.ts`：`PUT /:providerID` 禁止首尾空白（`/^\S(?:.*\S)?$/`），`DELETE /:providerID` 按精确非空白键寻址不 trim；② `server/routes/global-provider-routes.ts`：`DELETE /providers/:providerID` 移除 `.trim()` 改为 `.min(1).regex(/\S/)`，彻底根治删除 `" v-trim "` 误删 `"v-trim"` 凭据；③ `continuous-goal/schema.ts` 与 `packages/transport-protocol/src/task-requests.ts` 为非空白字段补充 `.regex(/\S/)` 投影至 OpenAPI。 | `packages/opencorvus/src/server/routes/{auth,global-provider-routes}.ts`, `packages/opencorvus/src/continuous-goal/schema.ts`, `packages/transport-protocol/src/task-requests.ts` |
| **`V-02`** | **P2** | `workspace/workspace.ts`：`reduceCreate` 终态重放分支在返回 `existing` 前复用同一物理工作树登记、就绪与沙箱所有权校验；物理路径/分支漂移或消失抛 `WorkspaceLifecycleIdentityConflictError`（409），未就绪抛 `WorkspaceLifecyclePendingError`（503）。 | `packages/opencorvus/src/workspace/workspace.ts` |
| **`V-03`** | **P2** | `packages/transport-protocol/src/artifact-space.ts`：收紧 `ArtifactSpaceTaskResourceRef` 的 `tree`（非保留树名且匹配规范标识符）、`path`（无 `..`/绝对路径/空字符的规范相对路径）和 `media_type`（RFC `type/subtype` 格式），与 `packages/plugin/src/task-artifact.ts` 严格对齐。 | `packages/transport-protocol/src/artifact-space.ts` |
| **`V-08`** | **P3** | `metrics/executor.ts`：`normalize` 先判断端点达标/越界（直接返回 `1`/`0`），区间内采用 `0.5` 等比例缩放计算 `(raw * 0.5 - floor * 0.5) / (target * 0.5 - floor * 0.5)`，杜绝极大有限数值相减溢出归零。 | `packages/opencorvus/src/metrics/executor.ts` |
| **`V-09`** | **P3** | `packages/transport-protocol/src/native/server.ts`：`OverlayServerInfoSchema.url` 直接复用 `parseServerBaseUrl` 校验（拒绝 `file://`、query 与 fragment），与连接解析器保持单一事实来源。 | `packages/transport-protocol/src/native/server.ts` |

---

### Phase B：Overlay 前端、交互产物、终端与无障碍根因优化（11 项独立根因，全部干净文件）

| 缺陷 ID | 严重度 | 单一事实来源根治设计 | 目标文件 |
| --- | --- | --- | --- |
| **`W-01` + `W-02`** | **P1 + P2** | ① `styles/surfaces/messages.03-attachments.css`：为嵌入自撑高预览（Notebook 代码单元、`File`/`Code` 产物、文本附件）显式设置 `.file-editor-view { display: block; flex: initial; }`、`.cm-editor { flex: initial; height: auto; }`、`.cm-scroller { flex: initial; min-height: 0; max-height: min(50vh, calc(560px * var(--ui-scale))); }`，彻底恢复代码单元与文件预览可见高度且零影响 `FileEditorPane` `S-06`；② `ArtifactFrame.tsx` + `FilePreviewArtifact.tsx`：新增独立展示标签 `kindLabel`，固定 `data-artifact-renderer="File"`，消除英文/中文布局分裂。 | `packages/overlay/src/styles/surfaces/messages.03-attachments.css`, `packages/overlay/src/components/interactive-artifact/{ArtifactFrame,FilePreviewArtifact}.tsx` |
| **`W-03`** | **P2** | `components/card-bodies.tsx` + `utils/conversation-source-navigation.ts`：在 `<ViewportContent>` 外的持久占位包裹节点登记 `data-artifact-anchor={part().artifactID}`；`conversationNavigationTarget` 优先匹配已挂载的 `[data-artifact-id]`、未挂载时回退至持久 `[data-artifact-anchor]`，让 `scrollIntoView` 先触发视口挂载再由 `navigation.settle` 精确高亮实际产物，彻底打破死锁。 | `packages/overlay/src/components/card-bodies.tsx`, `packages/overlay/src/utils/conversation-source-navigation.ts` |
| **`W-04`** | **P2** | `components/interactive-artifact/ArtifactFrame.tsx`：记录展开按钮 `triggerButton` 与展开态；关闭展开层后若当前焦点仍停留在折叠后的 `frame` 内（含屏外输入框）或跌落至 `document.body`，在下一帧将 `triggerButton` 滚入可见区并恢复焦点；若用户主动点选外部控件则保留外部焦点。 | `packages/overlay/src/components/interactive-artifact/ArtifactFrame.tsx` |
| **`W-05`** | **P3** | `styles/surfaces/messages.06-artifact-shell.css`：展开态图表仅设置 `padding-block: var(--ui-gap-xl); padding-inline-start: var(--ui-gap-2xl);` 并保留 `.has-actions` 右侧导出按钮留白，不再以 `padding` 简写覆盖 `50px` 右距。 | `packages/overlay/src/styles/surfaces/messages.06-artifact-shell.css` |
| **`W-07`** | **P3** | `components/interactive-artifact/DiffArtifact.tsx` + `styles/surfaces/messages.07-tables-charts-diff.css`：将差异左右表头与 `.msg-artifact-diff` 放入同一横向滚动容器（最小宽 `560px`），表头仅纵向吸顶，使查找、手滚和窄右栏下表头与代码列严格对齐。 | `packages/overlay/src/components/interactive-artifact/DiffArtifact.tsx`, `packages/overlay/src/styles/surfaces/messages.07-tables-charts-diff.css` |
| **`X-01`** | **P2** | `app/dock.ts`：`openOrFocusTerminalTab` 与 `openNewTerminalTab` 统一通过 `scheduleRightDockReveal(tabID, onReveal)` 在显式用户打开/聚焦后（保留权威与切会话保护）将焦点移交至当前终端 `.xterm-helper-textarea`，彻底杜绝 `Ctrl+\`` 后命令误入聊天草稿。 | `packages/overlay/src/app/dock.ts` |
| **`X-02`** | **P2** | `styles/surfaces/inspector.06-terminal.css`：在 `@container terminal-panel (width < 400px)` 允许 `.terminal-panel__toolbar` 换行，配置选择器独占首行并限宽省略、操作按钮组右对齐占次行，彻底消除 280px 窄栏 105px 重叠。 | `packages/overlay/src/styles/surfaces/inspector.06-terminal.css` |
| **`X-03`** | **P2** | `components/titlebar/TitlebarMenubar.tsx`：仅当 `menuIDForAccessKey(event.key)` 实际命中标题栏菜单访问键时才调用 `event.preventDefault()`，未命中时仅在菜单已打开时关闭菜单而不吞事件，恢复 `Alt+1..9` 与 `Alt+[`/`Alt+]` 右栏标签切换。 | `packages/overlay/src/components/titlebar/TitlebarMenubar.tsx` |
| **`X-04`** | **P2** | `components/ChatBubble.tsx` + `components/ConversationTurnControl.tsx`：当顶层 agent 气泡属于活动任务会话（`activeTaskID() && props.node.kind === "agent" && props.node.sessionID`）时，在 `ConversationTurnControl` 提供与 `Card` 同源的追踪切换按钮（复用已有 `card.trace` 词条），并在 `ChatBubble` 内按需挂载共享 `TracePanel`。 | `packages/overlay/src/components/ChatBubble.tsx`, `packages/overlay/src/components/ConversationTurnControl.tsx` |
| **`X-06`** | **P3** | `components/work-ledger/rows.tsx`：所有工作账本会话行操作按钮统一调用已有 `work_ledger.action.more_for` 传入 `presentationTitle()`，使每个不同会话行都拥有可区分的无障碍名称。 | `packages/overlay/src/components/work-ledger/rows.tsx` |

---

## 验收与交付台账

| 阶段 | 提交 SHA | 核心内容 | 验证状态 |
| --- | --- | --- | --- |
| **Round 7 四路 Astra 实机深测** | — | Slices U–X 共 41 项实证缺陷 / 40 项独立根因（1,600+ 探针 + 9 次冷重启 + 435 屏可见截图），0 残留进程/端口、0 仓内写入 | 已完成 |
| **Phase A（后端/安全/补丁/LSP/协议/OpenAPI 24 项独立根因）** | `0ba8fb107`（另 `U-09` 随 `1c1e5f89b`、双语 `api.mdx` 随 `4f039ab2d` 同步） | `U-01..U-07`, `U-09..U-17`, `U-19`, `V-01..V-04`, `V-06..V-09` + OpenAPI / SDK / 双语 API 文档 + 12 项正向契约测试（83 条断言） | **已验证通过** |
| **Phase B（Overlay UI 11 项独立根因）** | `044fd0f72` | `W-01..W-05`, `W-07`, `X-01..X-04`, `X-06` + 重建 `dist-vite` + 隔离端口 `17900` 有头 Chromium 12 屏逐图视觉复验（含 Round 6 `S-06` 回归复核） | **已验证通过** |

### 实机与静态验收证据汇总

- **正向契约与回归测试**：
  - `bun test --timeout 30000 packages/transport-protocol/test/round7-contracts.test.ts packages/opencorvus/test/harness-round7-astra-remediation.test.ts`：**12 pass / 0 fail（83 expect() calls）**，覆盖 `U-01..U-07`、`U-09..U-17`、`U-19`、`V-01`、`V-03`、`V-04`、`V-06..V-09`。
  - `packages/opencorvus/test/wave19-database-v23-mcp-app.test.ts` + `packages/opencorvus/test/session/fork-interactive-artifact.test.ts`：**19 pass / 0 fail（163 expect() calls）**。
- **静态门禁与构建**：
  - `packages/transport-protocol` / `packages/opencorvus` / `packages/sdk/js` / `packages/overlay` `tsc --noEmit`、`check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`（OCV2 v30，30 步重放）、`check:expert-squad-types` 全部退出码 0。
  - `packages/sdk/js build` + `docs:api` + `api:routes-check`（70 文件 14 流）+ `docs:check`（478 ops，29 组）全部退出码 0。
  - `check:i18n`（2 语言，5,852 顶层键）、`check:css-tokens`（14,913 引用，288 全局令牌无环）、`check:module-topology`（`0/0/0` 循环，2,047 模块）、`check:package-topology`（`0` 包循环）、`check:control-lease-owners`（21 owner / 23 acquire）、`check:dead-code`（Knip 9 包生产死代码 0 项）、`packages/overlay build`（含 `check:renderer-surface`）全部退出码 0。
- **隔离端口 `17900` 可见有头 Chromium（`headless: false`）逐图人工复核（12 屏）**：
  - **`W-01` P1**（`01-en-notebook-and-file.png`）：Notebook Python 代码单元实际渲染高度 `102px`，4 行代码与 stdout 完整清晰可见。
  - **`W-02` P2**（`01b-en-file-preview.png`、`02-zh-file-preview.png`）：英文与中文下 `FilePreviewArtifact` 均保持 `data-artifact-renderer="File"`，中文徽标正确显示「文件」，`alpha.ts` 12 行代码渲染高度 `258px`，双语布局完全一致。
  - **`W-03` P2**（`05-artifact-space-jump-timeline.png`）：顶部未挂载态（`mountedBefore: false`）经产物空间「Open source conversation」跨屏跳转后精准滚动并触发挂载（`mountedAfter: true`、`inViewportAfter: true`、`rect: [457, 567, 760, 450]`）。
  - **`W-04` P2**（`03-expand-esc-focus.png`）：展开态按 `Escape` 后焦点准确返回可见视口内的 `Expand` 按钮并呈现清晰焦环（`focusReturnedToExpandBtn: true`、`btnInViewport: true`）。
  - **`W-05` P3**（`04-expanded-chart-legend.png`）：展开态 Vega-Lite 图表右侧 `Region` 图例与导出按钮留白充足（`paddingRightPx: 58`、`overlapAreaPx: 0`）。
  - **`W-07` P3**（`06-narrow-diff-aligned.png`）：304px 窄右栏点击 `Modified` 侧 `Find` 横滚 `257px` 后，表头与代码列严格对齐（`leftDriftPx: 0`、`widthDriftPx: 0`）。
  - **`X-01` P2**（`07-terminal-focus-ctrl-backquote.png`）：聊天框按 `Ctrl+\`` 后焦点立即转入 `textarea.xterm-helper-textarea`，键入 `echo R7_TERM_FOCUS` 完整落入 PowerShell 提示符，草稿框保持为空（`composerDraftValue: ""`）。
  - **`X-02` P2**（`08-terminal-280px-toolbar.png`）：280px 窄终端工具栏自动换行，下拉选择器占首行、图标按钮右对齐占次行（`overlapAreaPx: 0`）。
  - **`X-03` P2**（`09-alt-tab-switch.png`）：`Alt+1` / `Alt+2` / `Alt+[` / `Alt+]` 全部在右栏标签间正常切换。
  - **`S-06` 回归复核**（`10-s06-regression-md-split-find.png`）：280px 窄栏 Markdown `Split` 模式开启 `Ctrl+F` 后源码滚动视口保持 `185px` 完整可见，确认 `W-01` 修复零回归。
  - **`X-04` P2 + `X-06` P3**（`11-task-bubble-trace-and-sidebar-a11y.png`）：真实 `POST /task` 任务的顶层 `ChatBubble` 渲染 `conversation-turn-trace` 切换按钮并成功展开 `TracePanel`（`btnExpanded: "true"`、`panelHeight: 210`）；侧栏 4 个行操作按钮具备 4/4 唯一标题限定无障碍名（`More actions for <title>`）。
  - **隔离收尾**：`CLEANUP_17900_LISTENING=0`，实机端口与临时进程零残留。
- **并行脏文件严格避让项（共 5 项，未改动并行所有权文件）**：`U-08`（`work-ledger/projection.ts`）、`U-18`（`routes/attachment.ts`）、`V-05`（`channel-config/src/resolve.ts`）、`W-06`（`inline-vega-view.ts`/`top-layer.ts`）、`X-05`（`i18n/{en-US,zh-CN}.json`）。
