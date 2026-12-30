# Round 4 / 10 · Astra 实机深度审计（内置终端/分屏、右侧栏浏览器预览与富交互产物/Mermaid/Vega 图表）与根因修复方案

## Recall

### 用户原始要求
- `让astra持续做10轮修复`
- `用6.3ASTRA，不要用luna`（本轮审计、修复后复测及后续 Round 5–10 全流程锁定 `openai/gpt-6.3-astra`）

### Round 4 并行 Astra 实机基线（均 100% `openai/gpt-6.3-astra`）
- **Astra 4A（端口 `19957` · `status-dashboard` · 4/4 条持久化助手消息均为 `openai/gpt-6.3-astra`，`bun test` 5/5 通过，0 未捕获异常）**：
  - 覆盖内置 PowerShell 终端、ANSI 彩色输出、查找 (`Ctrl+F` 大小写/正则/Esc)、复制/发送至对话、分屏终端（双窗格输入、焦点切换、拖拽与键盘调整分隔条、双击复位）、终端退出与重启、运行中服务端口检测 (`127.0.0.1:19987`) 与关闭确认守卫；右侧栏浏览器 `Embed` 与 `Isolated browser` 双模式、实时交互/后退前进刷新/视口尺寸旋转缩放/DevTools 控制台 REPL/网络/元素拾取/性能/截图回传/不可达与非法地址恢复，以及深色 `1280×800 @ 125%/150%`。
- **Astra 4B（端口 `19958` · `analytics-kit` · 11/11 条持久化助手消息均为 `openai/gpt-6.3-astra`，0 HTTP 4xx/5xx，0 控制台/页面错误）**：
  - 覆盖真实 `openai/gpt-6.3-astra` 生成并发布交互式图表（`Regional revenue | Q1 2024–Q1 2025`，`Deliverables` 复验 `R2-09` 徽章精确显示 `1` 且导出 PNG `28,639` 字节）与交互式 HTML 报告（`reports/q-summary.html`）；工作区 HTML 沙箱交互与 `#summary` 锚点、纯 `viewBox` SVG 预览与灯箱缩放、CSV 表格排序筛选固定表头及行内编辑保存 RFC 4180 无损写盘、Markdown+KaTeX+Outline、JSON 树形预览与全屏模态框，以及深色 `1280×800 @ 125%/150%`。

### 全仓检索与契约边界确认
- **工作区并发脏文件避让**：保留并避开当前工作区既有并发改动（`matrix.ts`、`experimental.ts`、`vcs.ts`、`en-US.json`、`zh-CN.json`、`specs/README.md`、`specs/records/2026-12/README.md`）。本轮全部 8 项修复零冲突、不修改 i18n 字典（复用已有本地化键）。
- **已确认设计契约（不改动）**：
  - `File changes` 中 `Saved comparison` 与 `Tool edits` 保持独立观测来源（`packages/overlay/src/services/diff.ts:62-84`）。
  - 非自适应浅色 HTML 页面在深色主题下保持原浅色画布防黑字黑底、深色 SVG 浅色棋盘格底衬、CSV 50 行分页与 `< 440px` 隐藏 Live 视口按钮均为既有契约。

### 本轮零冲突单源根因修复清单（8 项）
1. **R4-01（P1 · 终端工具栏复制后同时渲染两个重复的 `Copied` 徽章）**：
   - 根因：`packages/overlay/src/components/terminal/PaneToolbar.tsx` 第 `154–158` 行与第 `325–329` 行存在两份完全相同的 `<Show when={copiedSelection()}><span ... data-ui="terminal-copy-status">{t("common.copied")}</span></Show>`。
   - 修复：删除第一处重复块，保留紧邻 More/Copy 菜单的单源状态徽章。
2. **R4-02（P1 · 浏览器预览从 `Isolated browser` 切回 `Embed` 时丢失当前 URL 并清空为 `New tab`）**：
   - 根因：`packages/overlay/src/components/BrowserPreviewPanel.controls.ts` 中 `selectDockMode`（L158–178）与 `switchEngine`（L149–157）仅在切向 `isolated` 时把 `currentUrl` 交给 `requestAddressNavigation`，切向 `embed` 时直接丢弃。
   - 修复：抽离并导出纯策略函数 `carryableEmbedUrl(url)`（仅保留合法 `http:`/`https:` URL），在 `selectDockMode` 与 `switchEngine` 切往 `embed` 后继续调用 `requestAddressNavigation(carry)`，实现双模式无损保活 URL。
3. **R4-03（P1 · `1280×800 @ 150%` 深色下 Live Browser + DevTools + Viewport 栏将 Console REPL 挤出视口，且 `.bd-tabs` 裁切 `Performance` 页签并压盖滚动条）**：
   - 根因：`BrowserDevToolsDrawer.tsx:549-560` 的 `revealFrame` 仅在初次挂载时滚显一次，之后开启 Viewport/错误/截图栏导致 `panelBars` 增高时不再滚显；`inspector.05.02-devtools.css` 的 `.bd-tabs button` 在 `150%` 窄右栏下内边距过大溢出。
   - 修复：`BrowserDevToolsDrawer.tsx` 监测 `panelBars` 高度增长并重新调度 `scheduleReveal()` 保持 Console REPL 始终可见；`inspector.05.02-devtools.css` 在 `@container browser-preview (max-width: 36em)` 收紧 `.bd-header`/`.bd-tabs button` 间距与紧凑字号，4 个页签 + 3 个操作按钮单行完整呈现零滚动条。
4. **R4-04（P1 · `ChartArtifact` 数值型 X 轴刻度碰撞 `0M0.5M`/`3.5M4M`，且 Vega 图表字体在 `125%/150%` 下不随 `--ui-scale` 缩放）**：
   - 根因：`packages/overlay/src/components/interactive-artifact/inline-vega-view.ts` 基础 `axis` 配置未开启 `labelOverlap: "greedy"`、`labelSeparation` 与 `labelFlush: false`（Vega-Lite 默认 `labelFlush: true` 把端点刻度推入邻近刻度），且字号硬编码 `11`/`14` 未接入 `currentUIScale()` 也未监听缩放变更。
   - 修复：在 `packages/overlay/src/services/artifact-vega-layout.ts` 导出单源 `resolveScaledVegaTypography(scale)` 与 `resolveBaseVegaAxisPolicy(scale)`，在 `inline-vega-view.ts` 接入缩放字号、防重叠与 `labelFlush: false`，监听 `--ui-scale` 属性变化并在缩放时平滑重绘。
5. **R4-05（P1 · 主对话与工作区 Markdown 预览中的 `\`\`\`mermaid` 围栏仅渲染为纯文本代码块）**：
   - 根因：`packages/overlay/src/utils/markdown.ts` 仅走 `hljs` 高亮，未将 `data-lang="mermaid"` 接入前端已有的 `mermaid` 渲染能力（`DiagramArtifact.tsx`）。
   - 修复：新增按需懒加载组件 `packages/overlay/src/components/MarkdownMermaidBlock.tsx`（仅当页面存在 `data-lang="mermaid"` 时动态 `import("mermaid")`，复用单源 `mermaidPieThemeVariables`/`mermaidThemeCSS`/`artifactVisualTheme`，`securityLevel: "strict"`，支持主题切换与 `Preview`/`Source` 视图切换，语法非法或流式未闭合时自动无损回退原代码），并在 `MarkdownBlock`（`MarkdownDocumentImages.tsx`）统一挂载，使主对话和工作区 Markdown 预览原生渲染 Mermaid SVG 图表。
6. **R4-06（P2 · Live Browser 不可达地址横幅仅显示笼统 `Error` 而非导航失败摘要）**：
   - 根因：`packages/overlay/src/components/BrowserDockLive.session.ts:143-150` 忽略 `kind === "navigate"`，一律使用 `"browser_preview.live.error"`。
   - 修复：导出纯映射函数 `browserLiveFailureSummaryKey(kind)`，在 `kind === "navigate"` 时使用仓库已有双语键 `"browser_preview.address.navigation_failed"`（无需修改脏 i18n 文件）。
7. **R4-07（P2 · 默认 `1440×900 @ 100%` 下 Live Browser 状态条即强制折行浪费垂直空间）**：
   - 根因：`inspector.05.01-browser.live.css` 中 `.browser-live-status` 内部按钮与徽章水平留白偏宽，在 396px 默认右栏下将 `DevTools` 与 `×` 挤至第二行。
   - 修复：在 `inspector.05.01-browser.live.css` 收紧 `.browser-live-status` 内间距与子按钮水平内边距，使默认桌面宽度下单行紧凑呈现。
8. **R4-08（P2 · 工作区 HTML 预览缺少单窗格全屏展开按钮，与 Office/PDF/JSON/Chart 存在交互缺口）**：
   - 根因：`packages/overlay/src/components/FileEditorPane.header.tsx:213` 仅在 `officeSource() || pdfSource()` 时渲染 `[data-ui="file-editor-expand"]`，而 `refs.readerFrame` 已完整包裹整个 `<section class="file-editor-pane">`（含 `WorkspaceHtmlPreview` 与 `storedHtmlPreview`）。
   - 修复：将展示条件扩展为 `officeSource() || pdfSource() || (previewVisible() && previewableFile() === "html") || storedHtmlPreview()`，原生支持全屏展开与 `Escape` 焦点归还。

## Verification Log

### 1. 聚焦正向单元测试与 CSS 令牌策略检查
- `bun run --cwd packages/overlay test:unit test/round04-terminal-browser-vega-contracts.test.ts test/wave56-css-token-policy.test.ts`：**9 pass, 0 fail**（32 expect calls）：
  - `R4-02`：`carryableEmbedUrl` 保留合法 `http:`/`https:` URL，忽略 `about:blank`、非 Web 协议与空串。
  - `R4-04`：`resolveScaledVegaTypography` 与 `resolveBaseVegaAxisPolicy` 随 `--ui-scale` 准确缩放字号（`1.0 -> 11/14px`、`1.5 -> 17/21px`）并启用 `labelOverlap: "greedy"`、`labelSeparation` 与 `labelFlush: false`。
  - `R4-06`：`browserLiveFailureSummaryKey` 对 `"navigate"` 映射到 `"browser_preview.address.navigation_failed"`。
- `bun run --cwd packages/overlay check:css-tokens`：**通过**（16,156 引用、300 全局令牌、138 样式表与 1,008 TS/TSX 全部合规）。

### 2. 类型检查、模块拓扑、文档索引与前端构建
- `bun run --cwd packages/overlay typecheck`：退出码 `0`。
- `bun run check:module-topology`：退出码 `0`（0 循环依赖，`mermaid.core` 保持按需独立异步分块）。
- `bun run --cwd packages/overlay build:vite`：退出码 `0`。
- `bun run check:architecture-index`：退出码 `0`。

### 3. 真实 `openai/gpt-6.3-astra` 可见 Chromium GUI 端到端复测与人工高清审图
- **模型锁定核验**：预检投影 `openai/gpt-6.3-astra` 并实测连通；持久化助手消息 **100% 为 `openai/gpt-6.3-astra`**，0 未捕获页面异常。
- **逐项实机指标与高清审图确认（`01`–`08` 共 8 张可见 Chromium 截图人工核验）**：
  - `R4-01`（`02-r4-terminal-single-copied.png`）：点击终端 More -> Copy 后仅渲染 **1 个** `[data-ui="terminal-copy-status"]`（`"Copied"`），彻底消除双份重复徽章。
  - `R4-02`（`06-r4-browser-embed-preserved-url.png`）：`Isolated browser` 切往 `Embed` 后完整保留地址 `http://127.0.0.1:19988/`、`Status Dashboard` 标题与活动 iframe 内容。
  - `R4-03`（`08-r4-browser-devtools-150-dark.png`）：`1280×800 @ 150%` 深色先开 DevTools 再开 Viewport 栏后，`.bd-tabs` 零溢出（`356 === 356`，`Console/Network/Elements/Performance` 与 3 图标单行完整展示无滚动条），容器自动滚动 `panelScrollTop: 49px` 使 Console REPL 栏完整可见（`replBottomDelta: 0`）。
  - `R4-04`（`01`、`07`）：`100%` 下 21 个 X 轴刻度最小间距 `4.8px`（零 `0M0.2M` 碰撞）；`150%` 深色下刻度自动缩放至 `fontSize: 17px` 且最小间距 `20.9px`（零 `0M0.5M`/`3.5M4M` 碰撞）。
  - `R4-05`（`01-r4-chat-mermaid-and-chart.png`、`04-r4-md-preview-mermaid.png`）：主对话与工作区 `design.md` 预览中的 `\`\`\`mermaid` 围栏均原生渲染清晰 SVG 流程图（`256×303px`）并附带 `Source`/`Preview` 切换钮。
  - `R4-06`：Live Browser 导航至不可达地址时显示明确本地化摘要 `"The preview could not open this address."`（含可展开错误详情与 `Retry`）。
  - `R4-07`（`05-r4-browser-live-status-100.png`）：`1440×900 @ 100%` 默认 `396px` 右栏下 `.browser-live-status` 全部 6 项控件收敛至单行 `26px` 高度（`spreadPx: 5`）。
  - `R4-08`（`03-r4-html-fullscreen.png`）：工作区 `reports/dashboard.html` 预览顶部呈现全屏展开钮，点击展开为 `1120px` 全屏模态（`aria-expanded="true"`, `role="dialog"`），按 `Escape` 平滑关闭并归还焦点。

