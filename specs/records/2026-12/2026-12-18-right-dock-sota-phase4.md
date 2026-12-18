# OpenCorvus 右侧栏（Right Dock）第四阶段 SOTA 深度分析与成熟重构方案

## Recall

### 用户原始要求
> 继续分析现在的opencorvus的右侧栏相比于sota缺乏了那些feature，有哪些不成熟的地方，给出完整成熟的重构方案并实施。实施完之后检查其他的不成熟的地方。

### 基线事实与已读代码证据
- **已落地前序基线**：
  - `3b2b523de`（Phase 1）：单一状态源 `store/right-dock.ts`、13 类面板统一管理、Pin/拖拽/撤销栈/全宽展开、集成终端、工作区搜索、Git/Branch 差异。
  - `0a0f77fa6`（Phase 2）& `da78ccf90`（合并 `origin/main` 统一 `wholeWord` 与目录打开终端）。
  - `967e0a1b4`（Phase 3）：双栏分屏工作台与跨刷新持久化、Diff 持久化布局/行号跳转/行内评论/内联 Git Commit & Push、文档符号大纲与 Markdown 三态实时分栏、Quick Open 字符高亮/`:line`/`@symbol`/MRU、Explorer 仅看变更/定位活跃文件/全部折叠、Search 保留大小写/历史/发对话/脏草稿告警、终端跨折行链接根治/字号缩放/脚本菜单、浏览器快捷本地入口与发对话。
- **本轮全量代码审计覆盖文件**：
  - `packages/opencorvus/src/server/routes/app.ts`（核实 `/vcs/branches`、`/vcs/branch`、`/vcs/commit`、`/vcs/push`、`/vcs/diff` 已完备可用）
  - `packages/overlay/src/services/{meta,file-workbench,right-dock-chat-bridge,right-dock-persistence,workspace-search}.ts`
  - `packages/overlay/src/components/{RightDock,ChangesPanel,FileChangesView,DiffPreviewPanel,DiffView,FileEditorPane,BrowserPreviewPanel,TerminalPanel,ProjectDeliveries,ScreenshotBrowserPanel}.tsx`
  - `packages/overlay/src/components/ui/CodeEditor.tsx`、`packages/overlay/src/main.tsx`

### 硬约束与验收指标
1. 单一事实源，零 fallback（后备路径）、零影子状态、零旧协议兼容层。
2. 完整双语本地化（`en-US` 与 `zh-CN`，统一使用框架标准双花括号 `{{...}}` 插值），严格遵守设计系统 CSS token（`check:css-tokens` 0 错）。
3. 仅编写聚焦的正向非 UI 单元测试（禁止新增或运行任何 UI 自动化测试）。
4. 端到端可视化验收通过独立隔离服务 + Node.js Playwright 有头可见 Chromium（`headless: false`）执行，覆盖 Light/`en-US` 与 Dark/`zh-CN`，逐张人工 `read_file` 目检截图，控制台错误、页面异常、非预期 HTTP 5xx/404 均为 `0`。
5. 首轮可视化验收后必须执行专门的**第二轮“不成熟点深挖审计”**，修尽粗糙与缺陷后重新构建并二次截图复验。
6. 保护工作区中并行任务的所有无关修改，仅选择性提交本任务精确范围并自动推送至 `origin/main`。

---

## 问题深度分析：Phase 3 之后对标 SOTA 仍缺失的能力与不成熟点

| # | 维度 | 代码证据（现状问题与不成熟点） | 对标 SOTA 的核心缺口 |
|---|---|---|---|
| 1 | **Split Pane 副栏无法原地切换且缺 `Alt+Click` 快捷分屏与外框双击复位** | `RightDock.tsx:1350-1390` 的 `.right-dock-split-header` 仅渲染静态标题、互换与关闭按钮；标签点击不支持 `Alt+Click` 直接在副分屏打开；`main.tsx` 外框 `.right-dock-resizer` 不支持双击复位默认宽度，且无 `Ctrl+Alt+S` 互换主副分屏快捷键。 | VS Code / Cursor / Zed 支持副栏标题就地切签、`Alt+Click` 直达分屏、一键互换主副以及双击分隔条恢复默认宽度。 |
| 2 | **Review（Git 审阅）缺分支切换、文件审阅勾选进度（Viewed）、复制 Patch 与键盘 Hunk 流** | ① `ChangesPanel.tsx:287` 的 `.changes-panel-branch-pill` 是纯静态标签，而 `services/meta.ts:219-256` 已内置 `loadVcsBranches`/`switchVcsBranch` 未接入；② `FileChangesView.tsx` 缺少类似 GitHub PR / Cursor / Codex Desktop 的逐文件 **Viewed（已审阅）勾选、进度汇总与“隐藏已审阅”过滤**；③ `DiffPreviewPanel.tsx` 缺少 **一键复制 Unified Diff 补丁（Copy Patch）** 与“标记已审阅并跳下一文件”；④ `DiffView.tsx` 缺少 `]`/`[` 键盘切换 Hunk。 | GitHub PR / Cursor / Codex Desktop 均提供原地切换分支、文件级 Viewed 勾选与进度跟踪、Copy Patch 及键盘审阅流。 |
| 3 | **文件编辑器缺 `Ctrl+H` 查找替换、精确 `path:Lstart-Lend` 引用复制与一键还原（Revert）** | `FileEditorPane.tsx:1482-1505` 与 `CodeEditor.tsx:279-290` 仅暴露 `Ctrl+F` 查找，未打通 CodeMirror 原生替换面板的 `Ctrl/Cmd+H`；选中行无法一键复制 `path:Lstart-Lend` 精确引用文本；文件有未保存脏草稿时缺少直观的一键“还原（Revert）”按钮。 | VS Code / Cursor / Zed 均支持 `Ctrl+H` 原地查找替换、Copy Reference（`path:L14-L18`）与脏文件一键安全还原。 |
| 4 | **内嵌 Web 浏览器预览缺响应式设备视口切换与自定义 URL 历史回访** | `BrowserPreviewPanel.tsx:1960-1974` 的 Web Embed `iframe` 始终占满宽度，调试响应式页面时无法切换 **适应宽度 / 桌面（1280）/ 平板（768）/ 手机（390）** 设备视口；空标签页仅显示固定默认端口，未记住用户最近访问过的本地开发地址。 | Chrome DevTools / Cursor Preview / Replit Webview 均支持响应式视口预设与最近预览 URL 快捷回访。 |
| 5 | **交付物（Deliverables）与截图浏览（Screenshots）面板停留在原始只读列表** | `ProjectDeliveries.tsx` 无搜索框、无类型筛选（文件 vs 交互产物）、无引用到对话；`ScreenshotBrowserPanel.tsx` 无按代理/标题筛选、无卡片密度切换、无单张截图快速引用到对话。 | 一等右侧栏面板应当具备统一的高效筛选与 AI 对话回流闭环，而非只读列表。 |
| 6 | **集成终端搜索缺 `Aa` / `.*` 开关、缺复制完整输出与通用 Git/工作区快捷指令** | `TerminalPanel.tsx:581-615` 未向 xterm `SearchAddon` 暴露 `caseSensitive` 与 `regex` 选项；无选中文本时缺少一键“复制最近输出”；无 `package.json` 的非 JS 仓库（Python/Rust/Go）时脚本菜单消失，缺少通用 Git 快捷诊断指令。 | SOTA 集成终端搜索支持区分大小写与正则、一键复制输出，且在任意语言仓库均提供开箱即用的快捷命令入口。 |

---

## 完整成熟重构架构方案（Phase 4）

### 模块一：Split Pane 交互成熟化 + 外框宽度双击复位
- **`RightDock.tsx`**：
  - `.right-dock-split-header` 副栏标题升级为交互式下拉切换器（`data-ui="right-dock-split-picker"`）：展示其他已打开标签与常用工作区工具，点击即可原地切换副分屏内容而无需关闭重建。
  - 标签栏 `.right-dock-tab` 支持 **`Alt+Click` 直接在副分屏打开目标标签**（遵循 VS Code / Cursor / Zed 肌肉记忆）。
- **`main.tsx`**：
  - 绑定 `Ctrl+Alt+Shift+\` 快捷键一键互换主副分屏（避免与 Side Chat 既有 `Ctrl+Alt+S` 冲突；注：审计确认外框 `#rightDockResizer` 已具备双击在默认宽度与 50% 宽度间切换的实现，本轮予以保留不重复叠加）；
  - 新增 `openRightDockPanelInSplit(panel)` 支持在副分屏原地打开未打开的核心工作区工具或新建终端/浏览器。

### 模块二：Review / Git 审阅闭环升级（分支切换 + Viewed 审阅进度 + Copy Patch + 键盘流）
- **交互式 Git 分支切换（`ChangesPanel.tsx`）**：
  - 将 `.changes-panel-branch-pill` 升级为下拉分支切换器（`data-ui="changes-branch-switcher"`），展开时按需调用 `loadVcsBranches(directory)` 展示全部本地分支并标记当前分支；选择目标分支后调用 `switchVcsBranch(branch, directory)`，自动刷新 Git Diff、分支状态与文件树并展示成功/失败反馈。
- **文件级审阅进度（`utils/review-viewed.ts` + `FileChangesView.tsx` + `DiffPreviewPanel.tsx`）**：
  - 新增纯工具 `utils/review-viewed.ts` 管理按 `scopeKey` 隔离且持久化的 `viewed` 集合（含稳定文件指纹，当文件变更统计变化时自动取消已审阅标记，防止漏审新改动！）。
  - `FileChangesView.tsx` 每行显示紧凑的已审阅勾选按钮，审阅头部展示 **`Reviewed X / Y` 进度胶囊** 与 **“隐藏已审阅（Hide reviewed）”** 过滤开关；`DiffPreviewPanel.tsx` 头部新增 **“已审阅（Viewed）”** 切换按钮（标记已审阅时自动平滑切到下一个未审阅文件！）。
- **复制 Unified Diff 补丁与键盘 Hunk 导航（`DiffPreviewPanel.tsx` + `DiffView.tsx`）**：
  - `DiffPreviewPanel.tsx` 新增 **“复制补丁（Copy Patch）”** 按钮（`data-ui="diff-preview-copy-patch"`），通过 `createTwoFilesPatch` 生成标准补丁复制到剪贴板并展示勾选反馈。
  - `DiffView.tsx` 在差异区域聚焦时支持 `]` / `[` 快捷键跳往下一个 / 上一个 Hunk。

### 模块三：文件编辑器专业闭环（`Ctrl+H` 查找替换 + 复制行引用 + 一键安全还原）
- **`CodeEditor.tsx` & `FileEditorPane.tsx`**：
  - `CodeEditorNavigation` 新增 `replace()` 方法（打开 CodeMirror 搜索面板并自动聚焦替换输入框），在 `FileEditorPane.tsx` 绑定 `Ctrl/Cmd+H` 快捷键。
  - 编辑器头部在文本文件下新增 **“复制精确引用（Copy Reference）”** 按钮（`data-ui="file-editor-copy-ref"`）：复制 ``path:L14`` 或 ``path:L14-L18``（当存在选区时），并展示勾选反馈。
  - 当文件处于 `dirty()` 状态且可写时，在 `Save` 按钮旁显示 **“还原（Revert）”** 按钮（`data-ui="file-editor-revert"`），经 `showAppDialog` 二次确认后将草稿安全还原至 `savedBaseline()` 并清除脏标记。

### 模块四：Web 浏览器响应式视口预设 + 最近预览 URL 历史
- **`utils/browser-viewport.ts` & `BrowserPreviewPanel.tsx`**：
  - 新增纯配置模块 `utils/browser-viewport.ts`：定义 `responsive`（适应宽度）、`desktop`（1280px）、`tablet`（768px）、`mobile`（390px）四档视口预设及最近访问 URL 历史持久化（`localStorage` 键 `opencorvus.browser.recentUrls`，最多 6 条）。
  - 在 Web Embed 模式下渲染紧凑视口切换条（`data-ui="browser-preview-viewport-bar"`），按预设约束并居中渲染 `iframe` 设备画布与宽度徽章；空标签页快捷入口优先合并用户最近访问 URL 与常见本地开发端口。

### 模块五：交付物（Deliverables）与截图浏览（Screenshots）面板 SOTA 升级
- **`utils/deliveries-filter.ts` + `ProjectDeliveries.tsx`**：
  - 新增顶部实时搜索框（`data-ui="deliveries-search-input"`）与 `全部 / 文件 / 交互` 类型筛选分段器；每条交付物增加快捷 **“引用到对话”** 按钮（`data-ui="delivery-quote-chat"`）。
- **`ScreenshotBrowserPanel.tsx`**：
  - 新增顶部筛选与密度工具栏（按标题/代理搜索 `data-ui="screenshots-search-input"` + `紧凑 / 标准` 网格密度切换 `data-ui="screenshots-density-toggle"`）；每张截图卡片增加快捷 **“引用到对话”** 按钮（`data-ui="screenshot-quote-chat"`）。

### 模块六：集成终端搜索增强（`Aa` / `.*`）+ 一键复制输出 + 通用快捷命令
- **`TerminalPanel.tsx`**：
  - 终端内搜索栏（`Ctrl+F`）新增 **`Aa`（区分大小写）** 与 **`.*`（正则）** 切换按钮，直传 xterm `SearchAddon` 的 `caseSensitive` 与 `regex` 选项。
  - 工具栏新增 **“复制最近输出”** 快捷入口（`data-ui="terminal-copy-output"`，复用缓冲区最近 80 行清理 ANSI 后复制）。
  - 快捷命令菜单（`data-ui="terminal-scripts-menu"`）在项目无 `package.json` 时依然可见，统一呈现 **项目脚本（如有） + 常用 Git 诊断命令（`git status -sb`、`git diff --stat`、`git log -n 10 --oneline`）**。

---

## 实施与验收记录

### 1. 静态门禁与正向非 UI 单元测试
- `bun run --cwd packages/overlay check:css-tokens`：通过（13,507 条引用，284 个全局 token，58 份样式表，511 个 TS/TSX 文件，0 错误）。
- `bun run --cwd packages/overlay check:i18n`：通过（`en-US` 与 `zh-CN` 4,494 个键完全对齐）。
- `bun run check:architecture-index`：通过（20 份架构文档索引全部有效）。
- `bun test`（聚焦 8 个 Right Dock 与 Phase 4 正向非 UI 单测文件：`review-viewed.test.ts`、`browser-viewport.test.ts`、`deliveries-filter.test.ts`、`right-dock-chat-bridge.test.ts`、`right-dock-store.test.ts`、`right-dock-persistence.test.ts`、`document-symbols.test.ts`、`terminal-links.test.ts`）：**34 / 34 通过（153 个断言）**。
- `bun run --cwd packages/overlay typecheck && bun run --cwd packages/overlay build`：`tsc --noEmit`、Vite 生产构建与 `check:renderer-surface` 全部通过（退出码 0）。

### 2. 两轮有头 Chromium 端到端可视化验收与第二轮不成熟点深挖修复
- **环境**：独立隔离 OpenCorvus 后端（`127.0.0.1:17991`，`x-opencorvus-overlay-ui-source: directory`）+ 本地响应式预览服务（`127.0.0.1:17992/preview`）+ 含双分支（`main`、`feature/phase4-demo`）与多文件变动的临时 Git 仓库 + Node.js Playwright 有头可见 Chromium（`headless: false`，`1480×920 @2x`，覆盖 Light/`en-US` 与 Dark/`zh-CN`）。
- **Round-1 发现并根治的 6 项不成熟问题（Second-Pass Immaturity Audit）**：
  1. **终端搜索开关缺失本地化键（Runtime `MissingI18nKeyError`）**：`TerminalPanel.tsx` 引用了不存在的 `search.case_sensitive`/`search.regex`，已修正为仓库既有键 `workspace_search.case_sensitive` 与 `workspace_search.use_regex`。
  2. **Review 行级 Viewed 勾选圈对比度低且位于文件图标之后**：将 `.change-row__viewed` 移至文件图标左侧、隐藏非展开行的空白 `.oc-file-row__chevron`、强化未审描边对比度，并修正 `.change-row[data-viewed="true"] .oc-file-row__name` 划除与降透明度样式。
  3. **窄栏文件编辑器出现 `Revert` 后 `×` 孤行折行**：通过 `.file-editor-pane` 父级容器查询（`@container file-editor-pane (width < 480px)`）在窄栏将 `Revert` 折叠为紧凑图标按钮，全部操作保持单行齐整。
  4. **窄栏英文 Review 头部操作折行**：将英文按钮文案 `Mark viewed` 精简为与 GitHub PR 一致的切换式 `Viewed`，并收紧 `.diff-preview-panel > .oc-panel__header` 间距。
  5. **Browser 约束视口 2px 边框扣减**：对 `.browser-preview-web-frame-shell[data-constrained="true"]` 应用 `box-sizing: content-box`，实测平板预设内层 `window.innerWidth` 精确等于 `768px`。
  6. **窄栏终端工具栏留白优化**：在 `@container terminal-panel (width < 480px)` 收紧操作间距与内边距，保留 Shell Profile 名称可读性。
- **Round-2 实机复验客观结果（逐张人工目检全部截图）**：
  - 退出码 `0`；`consoleErrors: 0`、`pageErrors: 0`、`httpErrors: 0`。
  - 关键交互验证：`copyRefClipboard = "src/core/calculator.ts:L1"`、`ctrlHReplaceFocused = true`、`revertVisibleWhenDirty = true`、`revertGoneAfterConfirm = true`、`altClickSplitTitle = "calculator.ts"`、`splitPickerOpenToolsCount = 5`、`splitSwitchedToSearch = "Search"`、`splitSwapShortcutWorked = true`、`branchOptions = ["main", "feature/phase4-demo"]`、`copyPatchValid = true`、`hunkCounterAfterBracket = "1 / 1"`、`reviewProgressAfterViewed = "Reviewed 1 / 6"`（Dark/`zh-CN` 为 `"已审 1 / 6"`）、`viewedAutoAdvanced = true`、`browserViewportBadge = "390px"`（平板页内精确 `768px`）、`browserRecentChipCount = 1`、`terminalCasePressed = "true"`、`terminalRegexPressed = "true"`、`terminalCopyMode = "output"`、`terminalQuickCommandsCount = 3`。
