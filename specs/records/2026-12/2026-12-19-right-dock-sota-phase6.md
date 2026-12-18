# OpenCorvus 右侧栏（Right Dock）第六阶段 SOTA 深度分析与成熟重构方案

## Recall

### 用户原始要求
> 继续分析现在的opencorvus的右侧栏相比于sota缺乏了那些feature，有哪些不成熟的地方，给出完整成熟的重构方案并实施。实施完之后检查其他的不成熟的地方。

### 基线事实与已读代码证据
- **已落地前序基线**：
  - `3b2b523de`（Phase 1）、`0a0f77fa6` & `da78ccf90`（Phase 2）、`967e0a1b4`（Phase 3）、`475a8ded6`（Phase 4）、`45d7f9d3d`（Phase 5：全链路 Open-to-Side、Diff 忽略空白/展开全部上下文/文件级 Prev-Next 导航、CodeEditor 行尾符切换/字号缩放/空白字符可视化、可搜索标签切换器与 Close Saved、工作区搜索单条匹配剔除与 Open Editors Only、需求与目标面板状态筛选与引用到对话）。
- **本轮全量代码审计覆盖文件**：
  - `packages/overlay/src/components/BrowserPreviewPanel.tsx`（核实 `:1698-1721` Web Embed 后退/前进按钮永久禁用、`:1399-1445` Web 模式下 `...` 菜单全项禁用、`:1804-1853` 缺顶栏一键复制 URL、视口条缺横竖屏旋转与缩放）
  - `packages/overlay/src/components/ui/CodeEditor.tsx` & `packages/overlay/src/components/FileEditorPane.tsx`（核实缺自动缩进检测/切换、`Ctrl+=`/`Ctrl+-`/`Ctrl+0` 键盘缩放未接入、面包屑 `:1768-1789` 停在文件名未展示当前光标作用域符号）
  - `packages/overlay/src/components/DiffView.tsx`、`packages/overlay/src/styles/surfaces/diff.css`、`packages/overlay/src/components/DiffPreviewPanel.tsx`、`packages/overlay/src/components/FileChangesView.tsx`（核实 Diff 代码区强制折行不可切不折行、Diff 头缺复制路径与 `Alt+Click` 副分屏打开源码、Review 缺全部标为已读/重置已读与按变更量/路径排序）
  - `packages/overlay/src/components/WorkspaceSearchPanel.tsx` & `packages/overlay/src/utils/workspace-search-filter.ts`（核实缺一键复制检索结果、正则模式缺前端即时语法校验）
  - `packages/overlay/src/components/RightDock.tsx`（核实标签仅支持在标签栏重排，拖拽至工作区主体时无分屏落点）

### 硬约束与验收指标
1. 单一事实源，零 fallback（后备路径）、零影子状态、零旧协议兼容层。
2. 完整双语本地化（`en-US` 与 `zh-CN`，统一使用双花括号 `{{...}}` 插值），严格遵守设计系统 Cascading Style Sheets（CSS，层叠样式表）令牌（`check:css-tokens` 0 错）。
3. 仅编写聚焦的正向非 User Interface（UI，用户界面）单元测试（严禁新增或运行任何 UI 自动化测试）。
4. 端到端可视化验收通过独立隔离服务 + Node.js Playwright 有头可见 Chromium（`headless: false`，`1480×920 @2x`）执行，覆盖 Light/`en-US` 与 Dark/`zh-CN`，逐张人工 `read_file` 目检截图，控制台错误、页面异常与非预期 HyperText Transfer Protocol（HTTP，超文本传输协议）4xx/5xx 均为 `0`。
5. 首轮可视化验收后必须执行专门的**第二轮“不成熟点深挖审计”**，修尽粗糙与缺陷后重新构建并二次截图复验。
6. 保护工作区并行任务的无关修改，仅选择性提交本任务精确范围并自动推送至 `origin/main`。

---

## 问题深度分析：Phase 5 之后对标 SOTA 仍缺失的能力与不成熟点

| # | 维度 | 代码证据（现状问题与不成熟点） | 对标 SOTA 的核心缺口 |
|---|---|---|---|
| 1 | **Browser Preview Web Embed 导航退化与“死菜单”瑕疵** | ① `BrowserPreviewPanel.tsx:1698-1721` 的后退/前进按钮绑定 `disabled={!nativePreviewNavigationReady()}`，在 Web Embed 模式下永远灰置不可用；② `:1399-1445` 的 `...` 更多菜单在 Web 模式下 4 项操作全部禁用形成死菜单；③ 顶栏无一键复制 URL，视口工具栏缺横竖屏旋转（Portrait ↔ Landscape）与页面缩放。 | Cursor / DevTools / Arc 内置预览支持完整的后退/前进历史栈、一键复制 URL、设备横竖屏旋转与缩放控制，且不存在整页禁用的死菜单。 |
| 2 | **代码编辑器缺缩进检测/切换、键盘字号缩放与面包屑作用域符号** | ① `CodeEditor.tsx:311-340` 无缩进风格检测与切换（`Spaces: 2` / `Spaces: 4` / `Tabs: 4`）；② 仅有鼠标 `A-`/`A+`，缺少与终端一致的 `Ctrl+=`/`Ctrl+-`/`Ctrl+0` 键盘字号缩放；③ `FileEditorPane.tsx:1768-1789` 面包屑未联动 `documentSymbols()` 展示光标当前所在函数/类/章节。 | VS Code / Cursor / Zed 标配状态栏自动缩进识别与切换、统一键盘缩放快捷键、以及可点击跳转到文档大纲的面包屑作用域符号。 |
| 3 | **Diff 预览强制折行不可切、头部缺复制路径与 `Alt+Click` 副分屏打开源码** | ① `diff.css:274-279, 365-370` 硬编码 `white-space: pre-wrap`，对齐代码与宽表被强制折断无法横向阅读；② `DiffPreviewPanel.tsx:196-340` 缺复制路径按钮，“打开当前文件”与行号点击均不支持 `Alt+Click` 在副分屏并排打开。 | GitHub PR / VS Code / Cursor Diff 均支持一键切换折行/不折行、复制文件路径与并排对照编辑源码。 |
| 4 | **Review 变更文件列表缺批量“已读”操作与多维度排序** | `FileChangesView.tsx:356-368, 673-717` 仅能逐行勾选“已读”，大变更集无法一键“全部标为已读”或“重置已读”；且仅支持固定顺序，无法按“变更行数降序”快速定位大改文件或按“路径”浏览。 | GitHub PR / Graphite / Cursor Review 标配批量标记/重置已读进度与按变更量/路径排序。 |
| 5 | **工作区搜索缺一键复制命中结果与正则前端即时校验** | ① `WorkspaceSearchPanel.tsx:744-782` 无法将过滤后的可见匹配一键复制为 `path:line: text` 文本；② 开启正则模式后输入非法正则（如 `foo(`）会发往后端并报泛化失败，缺少前端即时语法提示。 | VS Code / Cursor Search 支持即时内联正则校验提示与结果文本一键导出复制。 |
| 6 | **右侧栏标签拖拽未打通分屏落点（Drag Tab to Split）** | `RightDock.tsx:645-679` 仅支持标签栏内拖拽排序；拖拽标签到右侧栏主体区域无分屏落点反馈，无法通过直觉拖放直接开启或切换副分屏。 | VS Code / Cursor / Zed 支持拖拽任意标签到面板区域即时开启副分屏。 |

---

## 完整成熟重构架构方案（Phase 6）

### 模块一：Browser Preview Web Embed 完整浏览器交互（导航历史 + 复制 URL + 旋转 + 缩放）
- **新增 `packages/overlay/src/utils/browser-history.ts`**：纯不可变导航历史栈（`createBrowserHistory`、`pushBrowserHistory`、`stepBrowserHistory`、`canGoBack`、`canGoForward`）。
- **扩展 `packages/overlay/src/utils/browser-viewport.ts`**：为设备视口预设补充高度与横竖屏计算 `resolveWebEmbedViewportSize(presetID, rotated)`，新增 Web Embed 缩放档位钳位 `clampWebEmbedZoom`。
- **更新 `packages/overlay/src/components/BrowserPreviewPanel.tsx`**：
  - Web Embed 模式打通 `Back`（`data-ui="browser-preview-back"`）与 `Forward`（`data-ui="browser-preview-forward"`）；
  - 顶栏新增一键复制当前 URL（`data-ui="browser-preview-copy-url"`）；
  - 视口栏新增横竖屏旋转（`data-ui="browser-preview-rotate"`）与缩放控制（`data-ui="browser-preview-web-zoom"`），并同步打通 `...` 菜单内的缩放项，消除 Web 模式下全禁用死菜单。

### 模块二：CodeEditor 缩进检测与切换 + 键盘字号缩放 + 面包屑当前符号导航
- **新增 `packages/overlay/src/utils/code-editor-indent.ts`**：纯函数 `detectCodeEditorIndent(content)`、`cycleCodeEditorIndent(current)` 与配置格式化。
- **扩展 `packages/overlay/src/utils/document-symbols.ts`**：新增纯函数 `activeDocumentSymbolAtLine(symbols, line)`。
- **更新 `packages/overlay/src/components/ui/CodeEditor.tsx`**：
  - 接入 `indentCompartment`（`@codemirror/language` 的 `indentUnit.of(...)` + `EditorState.tabSize.of(...)`），自动检测文件缩进并在状态栏提供可点击切换按钮 `data-ui="code-editor-indent"`（`Spaces: 2` / `Spaces: 4` / `Tabs: 4`）；
  - 在编辑器根容器处理 `Ctrl/Cmd + = / + / - / 0` 键盘字号缩放（与终端保持一致）。
- **更新 `packages/overlay/src/components/FileEditorPane.tsx`**：
  - 面包屑末尾展示当前光标作用域符号按钮 `data-ui="file-editor-breadcrumb-symbol"`，点击打开并聚焦文档大纲（Document Outline）。

### 模块三：Diff 折行开关 + Diff 预览头一键复制路径与 `Alt+Click` 副分屏打开
- **更新 `packages/overlay/src/components/DiffView.tsx` & `packages/overlay/src/styles/surfaces/diff.css`**：
  - 新增持久化 `opencorvus.diff.wordWrap`（默认 `true`，可切换为不折行横向滚动 `data-diff-wrap="off"`），工具栏提供 `data-ui="diff-word-wrap"` 按钮，完整适配 Unified 与 Split 双视图。
- **更新 `packages/overlay/src/components/DiffPreviewPanel.tsx`**：
  - 头部路径旁新增复制路径按钮 `data-ui="diff-preview-copy-path"`；
  - “打开当前文件”与行号跳转支持 `Alt+Click` 在副分屏并排打开源码。

### 模块四：Review 变更文件批量已读/重置 + 多维度排序
- **扩展 `packages/overlay/src/utils/review-viewed.ts`**：新增 `markAllReviewItemsViewed`、`clearReviewItemsViewed` 与纯排序器 `sortReviewEntries(items, mode)`（`"default" | "changes" | "path"`）。
- **更新 `packages/overlay/src/components/FileChangesView.tsx`**：
  - 审阅工具栏新增 **全部标为已读**（`data-ui="changes-mark-all-reviewed"`）与 **重置已读**（`data-ui="changes-reset-reviewed"`）；
  - 文件列表筛选区新增排序切换（`默认 / 变更量 / 路径`，`data-ui="changes-sort-control"`）。

### 模块五：工作区搜索一键复制命中结果 + 前端实时正则校验
- **扩展 `packages/overlay/src/utils/workspace-search-filter.ts`**：新增 `validateWorkspaceSearchRegex(pattern, enabled)` 与 `formatWorkspaceSearchResultsForCopy(groups)`。
- **更新 `packages/overlay/src/components/WorkspaceSearchPanel.tsx`**：
  - 正则模式非法语法即时展示内联提示（`data-ui="workspace-search-regex-error"`）并阻断无效请求；
  - 元信息栏新增一键复制所有可见匹配结果按钮（`data-ui="workspace-search-copy-results"`）。

### 模块六：右侧栏拖拽标签到工作区主体开启副分屏（Drag Tab to Split）
- **更新 `packages/overlay/src/components/RightDock.tsx` & `packages/overlay/src/styles/surfaces/workspace.css`**：
  - 当拖拽已有标签且当前有 `>= 2` 个已打开标签时，`right-dock-body` 激活分屏拖放提示层（`data-ui="right-dock-split-dropzone"`），释放后即时将所拖标签挂入副分屏（若所拖为当前主标签则自动互换/切换另一标签为主分屏）。

---

## 实施与验收记录

### 1. 代码落地摘要（6 大模块 + 二轮精修）
- **模块一（Browser Preview Web Embed 完整浏览器交互）**：
  - 新增 `packages/overlay/src/utils/browser-history.ts`（`createBrowserHistory`、`pushBrowserHistory`、`stepBrowserHistory`、`canGoBack`、`canGoForward`），扩展 `packages/overlay/src/utils/browser-viewport.ts`（`resolveWebEmbedViewportSize`、`clampWebEmbedZoom`）。
  - 更新 `packages/overlay/src/components/BrowserPreviewPanel.tsx`：Web Embed 模式打通后退/前进按钮（`data-ui="browser-preview-back"` / `data-ui="browser-preview-forward"`）、顶栏一键复制 URL（`data-ui="browser-preview-copy-url"`）、视口横竖屏旋转（`data-ui="browser-preview-rotate"`）与 Web 缩放控件（`data-ui="browser-preview-web-zoom"`），并同步激活 `...` 更多菜单中的缩放与复制 URL，消除 Web 模式死菜单。
- **模块二（CodeEditor 缩进检测与切换 + 键盘字号缩放 + 面包屑作用域符号）**：
  - 新增 `packages/overlay/src/utils/code-editor-indent.ts`（`detectCodeEditorIndent`、`cycleCodeEditorIndent`、`codeEditorIndentString`），扩展 `packages/overlay/src/utils/document-symbols.ts`（`activeDocumentSymbolAtLine`）。
  - 更新 `packages/overlay/src/components/ui/CodeEditor.tsx`：通过 `indentCompartment` 自动识别并支持点击循环切换缩进（`Spaces: 2` / `Spaces: 4` / `Tabs: 4`，`data-ui="code-editor-indent"`），接入 `Ctrl/Cmd + = / + / - / 0` 键盘字号缩放。
  - 更新 `packages/overlay/src/components/FileEditorPane.tsx`：面包屑栏实时展示当前光标作用域符号徽章（`data-ui="file-editor-breadcrumb-symbol"`），点击直达文档大纲。
- **模块三（Diff 折行开关 + 头部复制路径与 `Alt+Click` 副分屏打开）**：
  - 更新 `packages/overlay/src/components/DiffView.tsx` 与 `packages/overlay/src/styles/surfaces/diff.css`：新增持久化 `opencorvus.diff.wordWrap` 按钮（`data-ui="diff-word-wrap"`，`data-diff-wrap="on"|"off"`），适配 Unified 与 Split 双视图。
  - 更新 `packages/overlay/src/services/file-workbench.ts`（`openFileReference` 支持 `{ split?: boolean }`）与 `packages/overlay/src/components/DiffPreviewPanel.tsx`：路径旁新增复制路径按钮（`data-ui="diff-preview-copy-path"`），打开文件与行号跳转支持 `Alt+Click` 在副分屏并排打开源码。
- **模块四（Review 批量已读/重置 + 多维度排序）**：
  - 扩展 `packages/overlay/src/utils/review-viewed.ts`（`markAllReviewItemsViewed`、`clearReviewItemsViewed`、`sortReviewEntries`）。
  - 更新 `packages/overlay/src/components/FileChangesView.tsx`：新增 **全部已审**（`data-ui="changes-mark-all-reviewed"`）、**重置**（`data-ui="changes-reset-reviewed"`）及排序分段控件（`默认 / 变更量 / 路径`，`data-ui="changes-sort-option"`）。
- **模块五（工作区搜索复制命中结果 + 前端正则即时校验）**：
  - 扩展 `packages/overlay/src/utils/workspace-search-filter.ts`（`validateWorkspaceSearchRegex`、`formatWorkspaceSearchResultsForCopy`）。
  - 更新 `packages/overlay/src/components/WorkspaceSearchPanel.tsx`：正则模式即时内联错误提示（`data-ui="workspace-search-regex-error"`）并阻断无效请求；元信息栏新增一键复制可见结果按钮（`data-ui="workspace-search-copy-results"`）。
- **模块六（右侧栏拖拽标签开启副分屏）**：
  - 更新 `packages/overlay/src/components/RightDock.tsx` 与 `packages/overlay/src/styles/surfaces/workspace.css`：拖拽已打开标签且标签数 `>= 2` 时，右侧栏主体呈现毛玻璃虚线分屏落点（`data-ui="right-dock-split-dropzone"`），释放即刻挂入副分屏。
- **双语与设计令牌**：同步更新 `en-US.json` / `zh-CN.json`（18 组双语键）及 `diff.css` / `inspector.css` / `workspace.css`。

### 2. 静态检查、构建与正向非 UI 单元测试
- `bun run check:architecture-index`：通过（20 份当前架构文档索引完整）。
- `bun run --cwd packages/overlay check:css-tokens`：通过（`0 errors`，13,679 处引用、58 个样式表、515 个 TS/TSX 文件）。
- `bun run --cwd packages/overlay check:i18n`：通过（2 套 locale、4,541 顶层键，零缺失）。
- `bun run --cwd packages/overlay typecheck && bun run --cwd packages/overlay build`：通过（`tsc --noEmit` + Vite 生产构建 + `check:renderer-surface` 退出码 `0`）。
- 聚焦正向非 UI 单元测试（新增 `browser-history.test.ts`、`code-editor-indent.test.ts`，并扩展 `review-viewed.test.ts` 与 `workspace-search-filter.test.ts`，共 13 个测试文件）：**48 pass / 0 fail（220 assertions）**。

### 3. 两轮有头可见实机可视化验收与第二轮“不成熟点审计”精修
- **验证环境**：独立隔离 OpenCorvus 后端服务 + 本地独立预览演示页 + Node.js Playwright 有头可见 Chromium（`headless: false`，`1480×920 @2x`），覆盖 Light/`en-US` 与 Dark/`zh-CN` 共 11 组核心交互截图，全部经人工 `read_file` 逐张目检。
- **第一轮验收与第二轮“不成熟点深挖审计”发现并修复的 4 处细节瑕疵**：
  1. **窄右侧栏下代码编辑器底部状态栏截断光标与语言名**：`p6-03` / `p6-10` 在 ~380px 窄栏下出现 `Ln 12, C` / `第 7 行，第 1 万` 与 `TypeScri...` 截断；将 `.file-editor-language` 改为清晰 `flex-wrap: wrap` 并锁定 `.file-editor-status-cursor` / `.file-editor-language-name` 不收缩后，两行对齐且零截断。
  2. **工作区搜索正则错误文案前缀重复**：V8 抛错自带 `Invalid regular expression:`，与本地化模板叠加形成双重前缀；在 `validateWorkspaceSearchRegex` 剥离重复前缀并补充单测断言。
  3. **拖拽分屏提示卡在窄栏内贴边且孤词换行**：调整 `.right-dock-split-dropzone` 内边距并将 `.right-dock-split-dropzone__card` 改为居中纵向排布（图标在上、单行居中提示在下），视觉呼吸感显著提升。
  4. **面包屑作用域符号换行缩进偏散**：为 `.file-editor-breadcrumb-symbol` 增加轻量边框与底色徽章，使折行及内联两种形态均层次分明。
- **第二轮重建后复验客观事实（`screenshots-phase6-r2`）**：
  - 退出码 `0`，控制台错误 `0`、页面异常 `0`、非预期 HTTP 错误 `0`；
  - Browser Preview：连续访问 `/home` → `/pricing` 后后退/前进往返精确命中，顶栏复制 URL `data-copied="true"`，移动端预设 `390 × 844` 旋转后切至 `844 × 390`，缩放 `80%` 与 `...` 菜单全部可用；
  - CodeEditor：`calculator.ts` 自动识别 `Spaces: 2`（中文 `空格: 2`）并支持 `Spaces: 4` / `Tabs: 4` 循环切换，`worker.py` 自动识别 `Spaces: 4`，`Ctrl+=` / `Ctrl+0` 键盘字号缩放生效，面包屑显示 `function calculateTotal` 且点击直开文档大纲；
  - Diff & Review：按变更量排序生效，一键全部已审（`Reviewed 6 / 6`）与重置（`Reviewed 0 / 6`）准确，Diff 头部复制路径生效，`Wrap` 切换 `data-diff-wrap="off"` 生效，`Alt+Click` 在副分屏打开 `wide-module.ts`；
  - Search & Drag-to-Split：非法正则 `calculate(` 即时渲染单前缀错误提示 `Invalid regular expression: /calculate(/: Unterminated group`，复制可见结果 `data-copied="true"`；拖拽标签呈现分屏落点并释放后在副分屏打开目标标签。
