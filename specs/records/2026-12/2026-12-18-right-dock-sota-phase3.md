# OpenCorvus 右侧栏（Right Dock）第三阶段 SOTA 深度分析与成熟重构方案

## Recall

### 用户原始要求
> 继续分析现在的opencorvus的右侧栏相比于sota缺乏了那些feature，有哪些不成熟的地方，给出完整成熟的重构方案并实施。实施完之后检查其他的不成熟的地方。

### 基线事实与已读代码证据
- **已落地前序基线**：
  - `3b2b523de`（Phase 1）：单一状态源 `store/right-dock.ts`、13 类面板统一管理、Pin/拖拽/撤销栈/全宽展开、集成终端、工作区搜索、Git/Branch 差异。
  - `9f660c966` & `e1732700f`：文件树 Git 角标、真多文件编辑器标签页、安全快捷键。
  - `0a0f77fa6`（Phase 2）：后端全词搜索 `wordRegexp` + 多 Hunk `INT_MAX` 溢出根治、AI 双向桥接（`right-dock-chat-bridge.ts`）、Quick Open（`Ctrl+P`）、查找替换、终端链接/重命名/退出恢复/PTY 重连、编辑器状态栏与面包屑、Split Diff + 词级行内高亮 + Hunk 导航、IndexedDB 跨刷新持久化，以及 9 项第二轮实机审计修复。
- **本轮全量代码审计覆盖文件**：
  - `packages/overlay/src/store/right-dock.ts`、`packages/overlay/src/services/{right-dock-persistence,right-dock-chat-bridge,file-workbench,workspace-search,pty,diff,meta}.ts`
  - `packages/overlay/src/components/{RightDock,DiffView,DiffPreviewPanel,ChangesPanel,FileChangesView,FileEditorPane,FileExplorerPanel,WorkspaceSearchPanel,QuickOpenDialog,TerminalPanel,BrowserPreviewPanel,ProjectDeliveries,ScreenshotBrowserPanel}.tsx`
  - `packages/overlay/src/components/ui/CodeEditor.tsx`、`packages/overlay/src/utils/{quick-open-query,terminal-links,inline-diff}.ts`、`packages/overlay/src/main.tsx`
  - 后端现成可用能力核实：`packages/opencorvus/src/server/routes/app.ts`（`/vcs/branches`、`/vcs/branch`、`/vcs/commit`、`/vcs/push`、`/vcs/commit-message/stream`、`/vcs/diff`）与 `packages/overlay/src/services/meta.ts`。

### 硬约束与验收指标
1. 单一事实源，零 fallback（后备路径）、零影子状态、零旧协议兼容层。
2. 完整双语本地化（`en-US` 与 `zh-CN`），严格遵守设计系统 CSS token（`check:css-tokens` 0 错）。
3. 仅编写聚焦的正向非 UI 单元测试（禁止新增或运行任何 UI 自动化测试）。
4. 端到端可视化验收通过独立隔离服务 + Node.js Playwright 有头可见 Chromium（`headless: false`）执行，逐张人工通过 `read_file` 目检截图（Light/`en-US` 与 Dark/`zh-CN`），控制台错误、页面异常、非预期 HTTP 5xx/404 均为 `0`。
5. 实施并完成首轮可视化验收后，必须执行专门的**第二轮“不成熟点深挖审计”**，修尽粗糙之处并重新构建与二次截图复验。
6. 保护工作区中其他并行任务的未提交修改，只提交本任务精确范围。

---

## 问题深度分析：Phase 2 之后对标 SOTA 仍缺失的能力与不成熟点

### 一、6 大核心 SOTA 能力缺口

| # | 维度 | 现状代码证据 | 与 SOTA 的核心差距 |
|---|---|---|---|
| 1 | **右侧栏缺失双栏分屏工作台（Split Pane Right Dock）** | `RightDock.tsx:1125` 与 `main.tsx:4200-4535` 的 `.right-dock-body` 仅允许单个 `TabPanel` 可见；即使全宽展开（`Ctrl+Alt+M`）也无法同时查看两个面板。 | Cursor / VS Code / Zed / Replit / Codex Desktop 均可一边看代码（或 Diff）一边盯终端输出、文件树或浏览器预览。单面板互斥使“编辑→跑测试→看终端→改代码”频繁切标签打断心流。 |
| 2 | **Diff / Review 缺少行级交互与内联 Git 提交闭环** | ① `DiffView.tsx:402` 的 `viewMode` 是局部信号，切文件即重置回 `unified`；② `DiffView.tsx:143-156` 行号静态不可点击，无法直达编辑器对应行，也无法对单行发起内联 AI 审阅评论；③ `ChangesPanel.tsx:165-202` 虽已支持实时 Git 差异但未接入已有的 `streamVcsCommitMessage` / `commitVcsChanges` / `pushVcsBranch`（`services/meta.ts:275-380`），审阅完变更无法直接提交。 | GitHub PR / Cursor / Codex Desktop 支持持久化并排偏好、点击行号直跳源码、行内 `+` 发起附带精确 `file:line` + 代码上下文的 AI 审阅评论，以及审阅页内一键 AI 生成提交说明并 Commit/Push。 |
| 3 | **文件编辑器缺少文档符号大纲（Outline）、Markdown 实时分栏预览与全部保存** | `FileEditorPane.tsx:1815-1884` 对 Markdown 仅有互斥编辑/预览；代码文件缺少按函数/类/接口/标题快速跳转的大纲（`Ctrl+Shift+O`）；多文件标签下缺少 `Save All` 聚合保存。 | VS Code / Cursor / Zed 在编辑器头部提供一键 Outline 大纲跳转、Markdown 编辑+预览实时分栏，以及多脏文件一键 Save All。 |
| 4 | **Quick Open（`Ctrl+P`）缺少模糊字符高亮、当前文件 `:line` 跳转、`@symbol` 跳转与 MRU 排序** | `QuickOpenDialog.tsx:315` 纯文本渲染文件名未利用 `fuzzysort` 匹配索引；输入 `:42` 未提供“跳转当前活跃文件第 42 行”；不支持 `@` 跳转当前文件符号；打开文件未按最近访问（MRU）排序。 | SOTA Quick Open 均高亮命中字符、支持 `:line` 直跳当前文件、`@symbol` 直跳符号、并优先按 MRU 呈现最近访问文件。 |
| 5 | **文件树与工作区搜索缺少高频效率控制** | ① `FileExplorerPanel.tsx:2844-2914` 缺“仅看 Git 变更文件”“定位当前打开文件”“全部折叠”；② `WorkspaceSearchPanel.tsx:287-350` 缺搜索历史回溯、`Preserve Case` 保留大小写替换、“将结果发到对话”，且批量替换前未提示已打开脏草稿冲突风险。 | VS Code / Cursor 资源管理器与搜索面板的日常高频操作（Locate Active、Collapse All、Changed Only、Search History、Preserve Case）。 |
| 6 | **终端折行链接失效 + 缺字号缩放与项目脚本一键运行；浏览器缺快捷本地入口与发对话** | ① **实测已复现 BUG C1**：`TerminalPanel.tsx:628-634` 的 `provideLinks` 仅读单个物理行，未合并 `line.isWrapped` 折行逻辑行，导致 `396px` 宽度下折行 URL 和长路径完全无法点击；② 缺字体缩放与 `package.json` 脚本快速运行；③ `BrowserPreviewPanel.tsx:1840` Web 空标签缺本地开发端口快捷芯片与“发送当前链接到对话”。 | SOTA 集成终端支持跨折行完整链接识别、字号缩放、一键执行项目脚本；内嵌浏览器支持快捷本地开发地址与一键引用页面到 AI 对话。 |

---

## 完整成熟重构架构方案（Phase 3）

### 模块一：右侧栏双栏分屏工作台（Split Pane Right Dock）
- **`store/right-dock.ts`**：
  - 新增唯一分屏状态：`rightDockSplitTabID: Accessor<string | null>`、`rightDockSplitRatio: Accessor<number>`（范围 `0.25..0.75`，默认 `0.5`）。
  - 新增纯操作：`openRightDockSplitTab(tabID)`、`closeRightDockSplit()`、`swapRightDockSplitPanes()`、`setRightDockSplitRatio(ratio)`；当关闭的标签恰好是 `splitTabID` 或 `splitTabID === activeTabID`（用户切主标签到副标签时自动互换或关闭分屏）时保持不变量始终成立。
- **`services/right-dock-persistence.ts` & `main.tsx`**：
  - 持久化 `splitTabIndex?: number` 与 `splitRatio?: number`；刷新后无缝恢复双栏布局。
  - 在 `.right-dock-body` 启用 `data-split="true"` 与 CSS 容器查询（宽屏 `>= 720px` 自动**左右分屏**，窄屏 `< 720px` 自动**上下分屏**），直接复用已挂载的两个 `TabPanel`（通过 `data-split-role="primary" | "secondary"` 布局，零卸载重建 xterm / CodeMirror / Browser）。
  - 在主副面板间提供可拖拽调整比例的 `.right-dock-split-resizer`（双击重置 50/50），副面板顶部渲染轻量 `.right-dock-split-header`（副面板图标与标题、主副互换、聚焦到主栏、关闭分屏）。
- **`RightDock.tsx`**：
  - 顶栏增加一键分屏按钮（无分屏且有多个标签时拆出最近邻标签，或一键在分屏打开终端；已分屏时点击关闭分屏），并在标签右键菜单增加 **“在分屏中打开” / “关闭分屏”**；同时支持标签栏鼠标滚轮切换及在有脏文件时提供“全部保存”快捷入口。

### 模块二：审阅面板（Review / Diff）行级交互 + 持久化布局 + 内联 Git Commit & Push
- **持久化 `diffViewMode`（`DiffView.tsx`）**：使用模块级持久信号（同步 `localStorage` 键 `opencorvus.diff.viewMode`），跨文件/跨面板保持 `unified` 或 `split` 偏好（修复 C2）。
- **行号点击直达编辑器 + 行内 AI 审阅评论**：
  - `DiffView.tsx` / `DiffPreviewPanel.tsx` 支持 `onOpenLine?: (line: number) => void` 与 `onCommentLine?: (input: { line: number; side: "before" | "after"; lineText: string; comment: string }) => void`。
  - Unified 与 Split 的有效行号可点击直跳右侧栏编辑器精准行；悬停/聚焦任意 Diff 行显示 `+` 评论按钮，展开行内评论框，提交后通过 `right-dock-chat-bridge.ts` 新增的 `formatDiffLineCommentForChat(...)` 将精确 `` `path:Lline` `` + 周边上下文与评论注入主对话输入区并自动退出全宽展开态。
- **Review 工具栏内联 Git 提交抽屉（`ChangesPanel.tsx`）**：
  - 在 `Git` 作用域且有工作树变更时工具栏显示紧凑 **“提交（Commit）”** 按钮，展开轻量化内联提交卡片：支持 **AI 生成提交说明**（流式调用现有 `streamVcsCommitMessage`）、手写提交信息、**提交（Commit）** 与 **提交并推送（Commit & Push）**，完成后自动刷新 Git Diff、分支信息与文件树状态。

### 模块三：文档符号大纲（Outline）、Markdown 实时分栏预览与 Save All
- **多语言文档符号提取器（`utils/document-symbols.ts`）**：纯函数提取 TS/JS/TSX/JSX、Python、Rust、Go、CSS、Markdown 的函数、类、接口、类型、导出常量与标题（名称、类型、层级、行号）。
- **编辑器升级（`FileEditorPane.tsx`）**：
  - 文本文件工具栏新增 **大纲（Outline）** 弹窗按钮（快捷键 `Ctrl/Cmd+Shift+O`）：支持实时关键词过滤、符号类型徽章与行号展示、点击直达目标行。
  - Markdown 文件将预览切换升级为 **编辑 / 分栏 / 预览（Edit / Split / Preview）** 三态：分栏态左右（或窄屏上下）实时并排编辑与渲染。
- **多文件全部保存（`services/file-workbench.ts`）**：新增 `dirtyFileTabCount()`、`saveAllDirtyFileTabs()`（经各已注册 `FileEditorNavigationOwner` 统一保存并汇总结果），在编辑器与标签菜单提供一键“全部保存”。

### 模块四：Quick Open（`Ctrl+P`）SOTA 升级（字符高亮 + `:line` + `@symbol` + MRU）
- 升级 `utils/quick-open-query.ts` 与 `QuickOpenDialog.tsx`：
  - 返回并渲染精确模糊命中字符高亮片段（`<mark class="quick-open-match">`）；
  - 当输入以 `:` 开头（如 `:42` 或 `:42:8`）且存在活跃文本文件标签时，直接呈现“跳转到 `<当前文件>` 第 42 行”并按 Enter 立即定位；
  - 当输入以 `@` 开头（如 `@calc`）且存在活跃文本文件标签时，实时列出并过滤当前文件符号列表，按 Enter 直达符号行号；
  - 维护文件 MRU 激活序列，空输入时按最近访问倒序优先展示已打开标签。

### 模块五：文件树与工作区搜索效率升级
- **`FileExplorerPanel.tsx`**：工具栏新增 **仅显示 Git 变更（Changed only）** 切换按钮、**定位当前打开文件（Locate active file）** 按钮与 **全部折叠（Collapse all）** 按钮。
- **`WorkspaceSearchPanel.tsx` & `services/workspace-search.ts`**：
  - 新增 **保留大小写（`AB` Preserve Case）** 替换算法 `applyPreserveCase(matched, replacement)` 及开关；
  - 新增最近搜索历史（最多 15 条，支持输入框 `Alt+Up/Down` 回溯与空状态快捷历史芯片）；
  - 新增 **将匹配摘要发送到对话（Send matches to Chat）**；
  - 批量替换前检测已打开编辑器的未保存脏文件并在确认弹窗显式提示风险。

### 模块六：终端跨折行链接根治 + 字号缩放 + 项目脚本运行器 & 浏览器快捷升级
- **彻底修复折行链接 BUG C1（`utils/terminal-links.ts` + `TerminalPanel.tsx`）**：
  - 新增纯函数 `collectWrappedTerminalLine(getLine, lineCount, targetRow)` 与 `mapLogicalSpanToBufferRange(wrapped, startOffset, endOffset)`，沿 `isWrapped` 合并完整逻辑行进行 URL 与工作区文件路径匹配，并回映射到精确的跨多行 xterm `IBufferRange`！
- **终端字号缩放与项目脚本快速运行**：
  - 支持 `Ctrl+=` / `Ctrl+-` / `Ctrl+0` 与菜单调整终端字号（`10px`–`20px`，持久化至 `localStorage`）并自动 `fit()`；
  - 读取当前项目 `package.json` 的 `scripts` 提供一键脚本下拉菜单（点击直接向当前运行终端发送 `bun run <script>` / `npm run <script>` 并回车）。
- **浏览器预览快捷升级（`BrowserPreviewPanel.tsx`）**：
  - 工具栏新增 **“将当前页面链接发送到对话”** 按钮；
  - Web 空标签页新增一键打开常见本地开发服务器地址芯片（`localhost:3000`、`localhost:5173`、`localhost:8080`、当前服务 `/ui`）。

---

## 实施与验收记录

### 1. 远端合并与统一参数基线
- 合并 `origin/main`（`e902dc6d5`）并修复 `/find` 路由合并时丢失的花括号感知通配符切分函数 `splitGlobQuery`，全仓统一使用 `wholeWord` 参数并集成 `quoteDirectoryForShell`（Explorer 打开至终端）与搜索结果单行引用到对话；合并提交 `da78ccf90` 通过全部预推送门禁并已推送至 `origin/main`。

### 2. Phase 3 全部 6 大 SOTA 模块落地清单
- **模块一（双栏分屏工作台）**：`store/right-dock.ts`、`services/right-dock-persistence.ts`、`components/RightDock.tsx`、`main.tsx`、`styles/surfaces/workspace.css`（唯一分屏状态 `rightDockSplitTabID` / `rightDockSplitRatio`、零卸载 CSS Grid 布局、宽屏 `>= 720px` 左右分屏与窄屏 `< 720px` 上下分屏自适应、拖拽调整与双击重置、主副互换、标签滚轮切换、跨刷新 IndexedDB 持久化与 `Ctrl+Alt+\` 快捷键）。
- **模块二（Review / Diff 行级交互与内联 Git 提交）**：`components/DiffView.tsx`、`components/DiffPreviewPanel.tsx`、`components/ChangesPanel.tsx`、`services/right-dock-chat-bridge.ts`、`styles/surfaces/diff.css`、`styles/surfaces/changes.css`（`localStorage` 持久化 `opencorvus.diff.viewMode`、Unified/Split 行号点击直跳编辑器精确行、行内 `+` AI 审阅评论、Review 工具栏内联 Git Commit & Push 抽屉并接入流式 `streamVcsCommitMessage`）。
- **模块三（文档符号大纲、Markdown 三态分栏预览与 Save All）**：`utils/document-symbols.ts`、`components/ui/CodeEditor.tsx`（`revealLine`）、`components/FileEditorPane.tsx`、`services/file-workbench.ts`（多语言大纲与 `Ctrl+Shift+O`、Markdown `Source | Split | Preview` 实时分栏、多脏文件一键 `Save All` 与 MRU 追踪）。
- **模块四（Quick Open `Ctrl+P` 升级）**：`utils/quick-open-query.ts`、`components/QuickOpenDialog.tsx`（`fuzzysort` 命中字符 `<mark class="quick-open-match">` 高亮、当前文件 `:line` 跳转、`@symbol` 符号跳转、打开标签 MRU 排序）。
- **模块五（Explorer 与 Workspace Search 效率升级）**：`components/FileExplorerPanel.tsx`（仅显示 Git 变更并自动展开变更祖先目录、定位当前打开文件、全部折叠）、`services/workspace-search.ts` & `components/WorkspaceSearchPanel.tsx`（`applyPreserveCase` 保留大小写 `AB` 替换与预览、`Alt+Up/Down` 搜索历史与空态芯片、匹配摘要发往对话、批量替换脏草稿告警）。
- **模块六（终端跨折行链接修复、字号缩放、脚本运行器与浏览器快捷入口）**：`utils/terminal-links.ts`（`collectWrappedTerminalLine` + `mapLogicalSpanToBufferRange` 根治窄屏折行链接失效）、`components/TerminalPanel.tsx`（`10px`–`20px` 持久化字号缩放与 `Ctrl+=/Ctrl+-/Ctrl+0`、`package.json` 脚本菜单）、`components/BrowserPreviewPanel.tsx`（当前链接发往对话、Web 空标签本地开发地址快捷芯片）。

### 3. 自动化检查与正向非 UI 单元测试
- `bun run --cwd packages/overlay check:css-tokens`：通过（`13348 references across 2 documents`，`284 global tokens`，`58 stylesheets`，`508 TS/TSX files`）。
- `bun run --cwd packages/overlay check:i18n`：通过（`2 locales, 4453 top-level keys`）。
- 13 个聚焦正向非 UI 单元测试套件（含新增 `document-symbols.test.ts` 与扩充的 `right-dock-store.test.ts`、`right-dock-persistence.test.ts`、`right-dock-chat-bridge.test.ts`、`quick-open-query.test.ts`、`terminal-links.test.ts`、`workspace-search-service.test.ts`）：**80 pass, 0 fail（353 expect calls）**。
- `bun run --cwd packages/overlay typecheck && bun run --cwd packages/overlay build`：通过（含 `check:renderer-surface` 通过）。
- `bun run check:architecture-index`：通过（`20 current documents indexed, every link live`）。

### 4. 两轮有头可见 Chromium 可视化验收与第二轮“不成熟点深挖审计”
通过独立隔离后端服务 + 临时 Git 示例项目 + Node.js Playwright 有头可见 Chromium（`headless: false`，`1480×920 @2x`，覆盖 Light/`en-US` 与 Dark/`zh-CN` 共 10 个核心视图）完成两轮实机交互与逐张人工 `read_file` 目检：

- **首轮目检发现并根治的 5 项真实不成熟点**：
  1. **i18n 占位符单花括号缺陷（D1）**：首轮 `p3-06` 截图实测显示 `Review comment on line {line}` 字面量；根因为框架 `t()` 采用双花括号 `{{...}}`。已统一修正全部 12 条带参数双语文案，二轮实测渲染为 `Review comment on line 1`。
  2. **CSS 容器查询自查询失效缺陷（D2）**：首轮 `p3-04` 与 `p3-05` 在 1200px 宽屏展开态下仍上下堆叠；根因为 `container-name` 错误声明在被查询元素自身（`.right-dock-body` / `.file-editor-body`）。已将容器上移至父级 `.right-dock`（`right-dock-shell`）与 `.file-editor-pane`（`file-editor-pane`），二轮实测 `splitExpandedHorizontal: true`、`markdownSplitHorizontal: true`，均实现标准 50/50 左右分屏。
  3. **Quick Open 匹配高亮对比度不足（D3）**：将 `.quick-open-match` 调整为 `color-mix(in srgb, var(--warn) 32%, transparent)`，二轮 `p3-01` 中命中片段清晰醒目。
  4. **Diff 行内评论框按钮可视性（D4）**：紧凑化输入框最小高度并在打开时调用 `scrollIntoView({ block: "nearest" })`。
  5. **工具栏激活态按钮视觉过重（D5）**：将分屏、大纲、仅看变更与保留大小写激活态由实心高对比圆形统一收敛为柔和的 accent 描边微底色，整体视觉与主界面风格一致。
- **二轮最终实机指标**：`consoleErrors: []`、`pageErrors: []`、`httpErrors: []`、`splitExpandedHorizontal: true`、`markdownSplitHorizontal: true`、`persistedDiffViewMode: "split"`、`diffCommentLabelText: "Review comment on line 1"`、`explorerChangedOnlyPressed: "true"`、`searchPreserveCasePressed: "true"`、`searchHistoryChipCount: 1`、`terminalScriptCount: 4`、`browserQuickUrlCount: 4`。
