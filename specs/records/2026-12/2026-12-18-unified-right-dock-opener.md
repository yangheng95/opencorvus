# 对话文档、网页、附件与 Artifact 统一右侧栏（Right Dock）完整打开方案

> 日期：2026-12-18
> 范围：`packages/opencorvus`（`src/server/web-embed-probe.ts`、`src/server/routes/global.ts`、`test/server/web-embed-probe.test.ts`、`docs/api.md` 若自动同步）、`packages/overlay/src`（`services/right-dock-artifact.ts`、`services/snapshot-html.ts`、`services/workspace.ts`、`services/browser-preview.ts`、`components/RightDock.tsx`、`components/BrowserPreviewPanel.tsx`、`components/FileEditorPane.tsx`、`components/AttachmentPreview.tsx`、`components/FilePart.tsx`、`components/ConversationArtifactInspector.tsx`、`components/ConversationTurnArtifactSummary.tsx`、`components/ProjectDeliveries.tsx`、`components/InteractiveArtifactPart.tsx`、`components/interactive-artifact/ArtifactFrame.tsx`、`main.tsx`、`i18n/{en-US,zh-CN}.json`、`styles/surfaces/*.css`）

## Recall

- **用户原始要求**：
  1. `现在对话框的文档，网页等artifact点击能自动支持右边打开吗？怎么完整支持？先调查，不要做半成品`
  2. `前面所有的问题都需要解决`（针对调查报告中列出的全部 6 个结构性断层与完整方案）
- **验收指标（解决调查报告全部 6 项问题，零半成品）**：
  1. **消除桌面端/Web 端割裂（断层 1）**：桌面端（Tauri）与 Web `/ui/` 点击对话中的项目文档链接、Markdown 相对链接、行内代码路径与工具 Diff 文件名，统一默认在右侧栏打开；在右侧 `FileEditorPane` 工具栏保留显式「在外部编辑器打开」与「使用系统默认程序打开」按钮。
  2. **补齐两套预览器缺口并统一存储附件入口（断层 2）**：
     - `FileEditorPane` 补齐存储文本/Markdown/HTML/CSV/TSV/JSON/SVG 附件直接解码预览、JSON 树视图（`TreeArtifact`）、SVG 预览/源码切换、音频/视频原生播放器（含播放进度记忆）与存储 HTML 沙箱预览；
     - `AttachmentPreviewHost` 与 `FilePart` 将可预览存储附件（PDF / Office / Markdown / HTML / CSV / JSON / SVG / 代码文本 / ZIP / 音视频）统一导向右侧栏，而非居中模态弹窗；
     - `ConversationArtifactInspector` 补齐 Office（`.docx` / `.xlsx` / `.pptx`）原生内建 `OfficePreview`。
  3. **多文件 HTML 快照依赖解析（断层 6）**：任务交付快照（`task_artifact_resource`）中的 HTML 复用 `packages/overlay/src/services/project-html.ts`（`projectHtml` + `previewDocument`）引擎解析同快照内相对 CSS、JS、图片与文档链接，支持完整多文件网页产物预览。
  4. **交互式 Artifact 右侧锚定且防双挂载（断层 3）**：为 `ArtifactFrame` / `InteractiveArtifactPart`（全部 20 种渲染器）提供「在右侧栏打开」能力与单一所有权挂载（打开到右侧栏时消息气泡内切换为紧凑“已在右侧栏打开”状态条，含聚焦与移回对话按钮，确保 `mcp-app@1` 的 `AppBridge` 及有状态组件不重复挂载、不丢状态）。
  5. **升级 `RightDock` 多标签与动态标题/图标（断层 4）**：
     - 新增支持多标签的 `artifact` 面板（承载任务交付产物与交互式 Artifact，按规范资源身份去重，动态展示真实标题与格式图标）；
     - `file` 标签动态显示当前文件名与格式图标，不再固定写死 `File / 文件`；
     - `ConversationTurnArtifactSummary` 与 `ProjectDeliveries` 点击条目直接打开右侧 `artifact` 标签（移除 `ProjectDeliveries` 重复的居中预览 `<Dialog>`）；
     - 对话点击网页链接走独立多标签 `browser:<uuid>`（按 URL 去重），不再覆盖主任务预览 `browser` 标签。
  6. **Web `/ui/` 右侧浏览器标签完整可用（断层 5）**：
     - 新增轻量全局探测接口 `GET /global/web-embed-probe?url=...`（检查真实 `X-Frame-Options`、`Content-Security-Policy` `frame-ancestors` 与 `<title>` / `<meta description>`）；
     - Tauri 桌面端继续使用原生子 WebView（不受 iframe 限制）；Web `/ui/` 模式对可嵌入网页（localhost Dev Server、同源页及允许嵌入的站点）在右侧直接渲染交互式 `<iframe>`，对禁止 iframe 嵌入的外部站点展示诚实的右侧网页预览卡（含标题、域名、摘要、拦截原因、主按钮「在新标签页打开」与「复制链接」），绝不白屏。
  7. **全套验证**：新增正向单元测试（后端 `web-embed-probe`、前端 `right-dock-artifact`、`snapshot-html`、`workspace-file-identity`）、`typecheck`、`check:i18n`、`check:css-tokens`、`build`、`docs:check`、`api:routes-check`、`check:architecture-index`，以及隔离服务真实可见 GUI（Graphical User Interface，图形用户界面）全链路交互验证与人工看图复核。
- **硬约束**：
  - 遵守 `AGENTS.md`：根因修复、单一事实源、无平行 fallback、所有界面文案支持中英双语（`en-US` + `zh-CN`）、禁止 UI（User Interface，用户界面）自动化测试、保留工作区无关脏文件、完成后创建独立清晰提交。
- **已读资料与全仓搜索结果**：
  - 已读 `RightDock.tsx`、`main.tsx`（Right Dock 生命周期与点击代理）、`file-workbench.ts`、`workspace.ts`、`FileEditorPane.tsx`、`AttachmentPreview.tsx`、`FilePart.tsx`、`SourceParts.tsx`、`InlineToolPart.tsx`、`ConversationArtifactInspector.tsx`、`ConversationTurnArtifactSummary.tsx`、`ProjectDeliveries.tsx`、`InteractiveArtifactPart.tsx`、`ArtifactFrame.tsx`、`BrowserPreviewPanel.tsx`、`WorkspaceHtmlPreview.tsx`、`project-html.ts`、`artifact-document-reference.ts`、`conversation-artifact.ts`、`packages/opencorvus/src/server/routes/{global,browser-preview,browser}.ts`、`packages/transport-protocol/src/index.ts`（路由目录策略）。

---

## 一、实施方案

### 1. 后端轻量网页嵌入探测（`packages/opencorvus`）
- 新增 `packages/opencorvus/src/server/web-embed-probe.ts`：
  - 校验仅允许 `http:` / `https:` URL（Uniform Resource Locator，统一资源定位符）；
  - 发起带超时的 `GET` 请求（跟随最多 5 次重定向，最多读取前 64 KiB HTML 头部文本），解析最终 URL、HTTP 状态码、`Content-Type`、`X-Frame-Options`、`Content-Security-Policy` `frame-ancestors`、`<title>` 与 `<meta name="description">`；
  - 依据传入 `viewerOrigin` 准确计算 `embeddable: boolean` 与结构化原因 `blockReason?: "x-frame-options" | "csp-frame-ancestors" | "non-html" | "unreachable"`。
- 在 `packages/opencorvus/src/server/routes/global.ts` 注册 `GET /global/web-embed-probe`（位于 `/global/` 前缀下，天然满足全局路由目录策略）。
- 在 `packages/opencorvus/test/server/web-embed-probe.test.ts` 编写正向单元测试，覆盖 `X-Frame-Options: DENY` / `SAMEORIGIN`、`CSP frame-ancestors`、允许嵌入本地页、标题/摘要解析及非法协议错误契约。

### 2. Right Dock 多标签模型与统一 Artifact 服务
- 新增 `packages/overlay/src/services/right-dock-artifact.ts`：
  - 维护 `rightDockArtifacts` 响应式列表与唯一键去重索引；
  - 提供 `openTaskArtifactInRightDock`、`openInteractiveArtifactInRightDock`、`focusRightDockArtifactTab`、`closeRightDockArtifactTab`、`clearRightDockArtifacts`、`rightDockArtifactByTabID`、`pinnedInteractiveArtifactTabID`；
  - 统一规范 key 生成（`task:<taskID>:<locatorKey>`、`interactive:<sessionID>:<artifactID>`）。
- 升级 `packages/overlay/src/components/RightDock.tsx`：
  - `RightDockPanel` 增加 `"artifact"`，新增 `ARTIFACT_PANEL_META`（程序化打开）；
  - 新增 `iconForTab?: (tab: RightDockTab) => IconName | undefined`，标签栏与溢出菜单均优先显示动态图标与动态标题。
- 升级 `packages/overlay/src/main.tsx`：
  - `CenterWorkbenchPanel` 增加 `"artifact"`，`CenterWorkbenchTab` 增加可选 `initialUrl?: string`；
  - `RightDock` 的 `titleForTab` / `iconForTab` 动态反映 `file` 文件名/格式图标、`artifact` 标题/图标与 `browser` 页面标题；
  - 渲染 `<For each={centerWorkbenchPanels().filter((tab) => tab.panel === "artifact")}>` 对应的 `TabPanel`，按 `kind` 分别挂载 `ConversationArtifactInspector`（`task-resource`）与 `InteractiveArtifactPart`（`interactive`，`inRightDock={true}`）；
  - 改造 `openBrowserPreviewFromMessage(url)`：按规范化 URL 查找或新建独立 `browser:<uuid>` 标签（携带 `initialUrl`），不再覆盖 `id === "browser"` 的任务预览主标签；
  - 改造文档点击代理：普通点击对话内 `http(s)://` 链接（未按 Ctrl/Cmd/Shift/Alt 修饰键）在桌面端与 Web 端统一通过 `openBrowserPreviewFromMessage` 在右侧栏打开。

### 3. 桌面/Web 统一文件打开与 `FileEditorPane` / 附件全格式补齐
- `packages/overlay/src/services/workspace.ts`：
  - `openPathInSelectedEditor` 与 `openProjectFile` 在存在活动项目目录且非 `~/` 路径时，桌面端与 Web 端统一默认调用 `openProjectPathInWorkbench` 在右侧栏打开；无项目目录或 `~/` 路径时继续按宿主原生能力回退。
- `packages/overlay/src/components/FileEditorPane.tsx`：
  - 头部工具栏为非附件文件增加显式「在外部编辑器打开」（当 `workspace.openProjectEditor` 可用）与「用系统默认程序打开」（当 `open-path` 可用）操作按钮；
  - `readFileContent` 对 `target.attachment` 且 `isDecodableText(mime, filename)` 的附件通过 `artifactExportBlob` + `decodeText` 直接解码为只读文本 `FileContent`，使其自动享受 Markdown 预览/大纲、HTML 预览、CSV/TSV 表格、JSON 树、SVG 预览与代码高亮；
  - `textPreviewKind` 新增 `"json"`（`TreeArtifact` + `jsonArtifactTree`）与 `"svg"`（安全内嵌预览 + 源码切换）；
  - 新增 `audio/*` 与 `video/*` 媒体对象 URL 解析与原生 `<audio controls>` / `<video controls>` 播放器（含播放进度记忆）；
  - 为存储 HTML 附件提供沙箱 `<iframe sandbox="allow-scripts allow-forms" srcdoc={draft()} />` 预览。
- `packages/overlay/src/components/AttachmentPreview.tsx` & `packages/overlay/src/components/FilePart.tsx`：
  - 将可预览存储附件（`document` / `text` / `content` 含 PDF、Office、Markdown、HTML、CSV、JSON、SVG、文本代码、ZIP、音视频）统一路由至 `openStoredDocument` 右侧栏打开；
  - 在 `FilePart` 的文本/ZIP/音视频/PDF 附件上提供统一的右侧栏打开入口。

### 4. 任务产物预览补齐与交互式 Artifact 右侧锚定
- 新增 `packages/overlay/src/services/snapshot-html.ts`：
  - 读取不可变 `TaskArtifactSnapshotManifest`，将同快照内相对路径解析（`resolveArtifactDocumentReference`）适配给 `projectHtml` + `previewDocument`，输出完整自包含多文件 HTML 预览文档（内联解析同快照 CSS、JS 模块与图片）。
- 升级 `packages/overlay/src/components/ConversationArtifactInspector.tsx`：
  - 新增 `OfficePreview` 分支（`.docx` / `.xlsx` / `.pptx` 直接渲染原生文档预览，不再退化为下载按钮）；
  - HTML 预览分支对 `task_artifact_resource` 使用 `snapshot-html.ts` 引擎解析同快照资源依赖，独立 HTML 仍走沙箱 `srcdoc`。
- 升级 `packages/overlay/src/components/ConversationTurnArtifactSummary.tsx` 与 `ProjectDeliveries.tsx`：
  - 点击任务交付条目或右侧“交付物”列表条目时统一调用 `openTaskArtifactInRightDock` / `openInteractiveArtifactInRightDock` 打开右侧 `artifact` 标签，删除 `ProjectDeliveries` 重复的居中预览 `<Dialog>`。
- 升级 `packages/overlay/src/components/interactive-artifact/ArtifactFrame.tsx` & `InteractiveArtifactPart.tsx`：
  - 通过上下文向所有 20 种渲染器的 `ArtifactFrame` 提供「在右侧栏打开」按钮；
  - `InteractiveArtifactPart` 在被右侧栏锚定时，原对话气泡位置渲染紧凑“已在右侧栏打开”控制卡（可一键聚焦右侧标签或移回对话），确保全局单一挂载实例（保护 `mcp-app@1` `AppBridge` 与有状态视图）。

### 5. Web `/ui/` 右侧浏览器预览完整实现
- 新增 `packages/overlay/src/services/browser-preview.ts` 中的 `probeWebEmbedTarget(url, options)`（调用 `GET /global/web-embed-probe`）。
- 升级 `packages/overlay/src/components/BrowserPreviewPanel.tsx`：
  - 新增 `initialUrl?: string` 属性，在挂载时自动触发导航；
  - 在 Web `/ui/` 模式（`!browserPreviewNativeSurfaceAvailable()`）下完整启用地址栏、刷新与新标签页打开；
  - 当有目标 URL 时执行 `probeWebEmbedTarget`：可嵌入则渲染 `web-iframe`（实时交互式 `<iframe>`），被目标站 `X-Frame-Options`/`CSP` 拒绝或不可达则渲染 `web-card`（展示页面标题、主机、描述、拦截原因，并提供主按钮「在新标签页打开」和「复制链接」），同时同步标签标题 `onPageTitleChange`。

---

## 二、验证计划

1. 后端测试：`bun test packages/opencorvus/test/server/web-embed-probe.test.ts`、`bun run api:routes-check`、`bun run docs:check`
2. 前端单元测试：`bun run --cwd packages/overlay test:unit test/right-dock-artifact.test.ts test/snapshot-html.test.ts test/workspace-file-identity.test.ts test/browser-preview-native.test.ts test/browser-preview-service.test.ts`
3. 类型与静态检查：`bun run --cwd packages/overlay typecheck`、`check:i18n`、`check:css-tokens`、`build`；`bun run --cwd packages/opencorvus typecheck`；`bun run check:architecture-index`
4. 隔离服务 + Node.js Playwright 真实可见 GUI 验收（中英双语）：实测点击对话内 Markdown 文档/多文件 HTML/代码路径、存储附件、任务交付产物（含 Office/多文件 HTML）、交互式 Artifact（锚定右侧与移回对话）、可嵌入本地网页与受限外部网页链接，检查 0 控制台错误并人工查看全部截图。

---

## 三、实施与验收记录

### 1. 已落地改造清单（覆盖全部 6 项结构性断层）

1. **后端网页嵌入探测与接口同步**：
   - 新增 `packages/opencorvus/src/server/web-embed-probe.ts` 与 `GET /global/web-embed-probe`（`packages/opencorvus/src/server/routes/global.ts`），校验 `http:`/`https:` 协议，真实探测 `X-Frame-Options`、`Content-Security-Policy` `frame-ancestors`、`<title>` 与 `<meta name="description">`。
   - 同步重新生成 OpenAPI / SDK / 双语 API 文档（`packages/sdk/openapi.json`、`packages/sdk/js/src/gen/{sdk,types}.gen.ts`、`packages/web/src/content/docs/{,zh-cn/}reference/api.mdx`）。
2. **Right Dock 多标签 Artifact 与浏览器基础设施**：
   - 新增 `packages/overlay/src/services/right-dock-artifact.ts`，按规范资源身份去重管理任务交付产物与交互式 Artifact 标签，并跟踪交互式 Artifact 单一所有权锚定状态。
   - 升级 `RightDock.tsx`（新增 `"artifact"` 面板与 `iconForTab` 动态图标支持）与 `main.tsx`（`file` 标签动态显示路径/文件名与格式图标、多标签 `artifact` 渲染、按 URL 去重的独立多标签 `browser:<uuid>` 避免覆盖主任务 `browser` 预览、桌面/Web 端统一拦截对话内 `http(s)://` 链接到右侧栏）。
3. **桌面/Web 文件打开对齐、存储附件统一入口与 `FileEditorPane` 全格式补齐**：
   - `workspace.ts` 统一桌面端与 Web `/ui/` 在存在活动项目目录（且非 `~/` 路径）时默认通过右侧栏打开项目文档与代码路径。
   - `FileEditorPane.tsx` 工具栏新增显式「在外部编辑器打开」与「使用系统默认程序打开」按钮；补齐存储文本/Markdown/HTML/CSV/TSV/JSON/SVG 附件直接解码预览、JSON `TreeArtifact` 树视图（含切文件状态一致性保护与非法 JSON 容错）、SVG 预览/源码切换、原生 `<audio>`/`<video>` 播放器及存储 HTML 沙箱预览。
   - `AttachmentPreview.tsx` 与 `FilePart.tsx` 将可预览存储附件统一路由至右侧栏打开（并避免路由到右侧栏时触发重复的文本读取请求）。
4. **多文件快照 HTML、Office 任务交付物与交互式 Artifact 单一挂载锚定**：
   - `project-html.ts` 新增 `materializeProjectMarkup`；新增 `packages/overlay/src/services/snapshot-html.ts` 为不可变 `TaskArtifactSnapshotManifest` 内联解析同快照相对 CSS、JS 与图片资源。
   - `ConversationArtifactInspector.tsx` 补齐 Office（`.docx`/`.xlsx`/`.pptx`）内建 `OfficePreview` 与快照多文件 HTML 解析。
   - `ConversationTurnArtifactSummary.tsx` 与 `ProjectDeliveries.tsx` 改为直接打开右侧 `artifact` 标签（删除 `ProjectDeliveries.tsx` 重复居中 `<Dialog>`）。
   - `ArtifactFrame.tsx` 与 `InteractiveArtifactPart.tsx` 通过 `InteractiveArtifactDockContext` 为全部 20 种渲染器提供「在右侧栏打开」按钮；锚定后对话气泡切换为紧凑“已在右侧栏打开”控制卡（支持「查看」与「移回对话」），确保单一实例挂载。
5. **Web `/ui/` 右侧浏览器预览与双语样式**：
   - `browser-preview.ts` 新增 `probeWebEmbedTarget`；`BrowserPreviewPanel.tsx` 在 Web `/ui/` 模式启用地址栏、刷新与新标签页打开，按探测结果渲染实时交互 `<iframe>` 或诚实网页预览卡（含标题、域名、摘要、安全响应头原因、主操作「在新标签页打开」「复制链接」「重试」）。
   - `en-US.json` / `zh-CN.json` 新增 15 项双语键；`styles/surfaces/{inspector,workspace,messages}.css` 全部采用设计 Token。

### 2. 验证结果

- **后端单元测试**：`bun test packages/opencorvus/test/server/web-embed-probe.test.ts` — **5/5 通过**。
- **前端单元测试**：`bun run --cwd packages/overlay test:unit test/right-dock-artifact.test.ts test/snapshot-html.test.ts test/workspace-file-identity.test.ts test/browser-preview-native.test.ts test/browser-preview-service.test.ts test/file-download-authority.test.ts test/blob-cache.test.ts` — **55/55 通过**。
- **静态与契约检查**：
  - `bun run --cwd packages/overlay check:i18n` — 通过（2 locales，4232 keys）。
  - `bun run --cwd packages/overlay check:css-tokens` — 通过（12617 references）。
  - `bun run api:routes-check` — 通过（37 files）。
  - `bun run docs:check` — 通过（392 ops，27 groups）。
  - `bun run check:architecture-index` — 通过（20 current documents）。
  - `bun run --cwd packages/opencorvus typecheck` — 通过（0 errors）。
  - `bun run --cwd packages/overlay typecheck && bun run --cwd packages/overlay build` — 通过（Vite 构建及 `check:renderer-surface` 全部通过）。
- **隔离真实可见 GUI（Graphical User Interface，图形用户界面）验收与人工看图复核**：
  - 隔离 `OPENCORVUS_HOME` 启动独立服务 `http://127.0.0.1:17981/ui/` 与本地网页夹具服务 `http://127.0.0.1:17982`（`/live` 可嵌入、`/locked` 返回 `X-Frame-Options: DENY`），通过 Node.js Playwright 有头可见 Chromium（1480×920 @2x）完整执行 9 步交互并人工逐张查看 8 张截图（`en-US` 与 `zh-CN` 双语）：
    1. 工作区多文件 HTML（`web/demo.html`）：右侧标签动态显示 `</> web/demo.html`，同目录 `./demo.css` 样式正常渲染。
    2. 结构化 JSON（`data/config.json`）：发现并修复首次切换时 `jsonPreviewPayload` 在旧文件内容未清空前同步抛出 `SyntaxError` 导致 Solid 响应式批处理中断的根因；修复后右侧标签显示 `{ } data/config.json`，交互式 `Tree` 树视图与 `Source | Tree` 切换正常。
    3. 矢量图 SVG（`assets/badge.svg`）：右侧标签显示图片图标与 `assets/badge.svg`，矢量图居中清晰渲染。
    4. 存储 Markdown 附件（`release-notes.md`）：直接打开右侧栏并支持 `Source | Preview | Contents` 大纲与正文渲染，无居中弹窗，并消除 `AttachmentPreviewHost` 的重复请求。
    5. 交互式 Artifact（`Q4 Regional Growth` 表格）：点击「在右侧栏打开」后打开独立 `artifact` 标签，原气泡切换为紧凑“已在右侧栏打开 / Opened in the right panel”控制卡（支持聚焦与一键移回对话），不重复挂载。
    6. 可嵌入本地网页与受限外部网页：分别打开 2 个独立 `browser` 标签（`browserTabCount: 2`），`/live` 实时渲染交互 `<iframe>`，`/locked` 展示诚实的网页预览卡（含标题、主机、描述、`X-Frame-Options: DENY` 提示及「在新标签页打开 / 复制链接 / 重试」按钮）。
    7. 中英双语复核（`en-US` 与 `zh-CN`）：全部新增文案、按钮与提示均准确本地化，无截断、无溢出、无布局错位，控制台错误数为 `0`（`consoleErrors: []`）。
  - 说明：桌面端（Tauri）原生子 WebView 行为与桌面端默认右侧栏打开路由通过 `workspace-file-identity.test.ts` 与 `browser-preview-native.test.ts` 正向单元测试验证，未在本次 Windows 环境下启动打包后的 Tauri 原生窗口。
