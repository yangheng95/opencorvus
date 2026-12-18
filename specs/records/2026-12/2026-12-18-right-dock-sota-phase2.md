# OpenCorvus 右侧栏（Right Dock）第二阶段 SOTA 深度分析与成熟重构方案

## Recall

### 用户原始要求
> 继续分析现在的opencorvus的右侧栏相比于sota缺乏了那些feature，有哪些不成熟的地方，给出完整成熟的重构方案并实施。实施完之后检查其他的不成熟的地方。

### 基线事实与已读代码证据
- **已落地前序提交基线**：
  - `3b2b523de`（Phase 1）：单一状态源 `store/right-dock.ts`、13 类面板统一标签管理、标签固定（Pin）、拖拽排序、关闭历史撤销栈（`Ctrl+Alt+T`）、全宽专注模式（`Ctrl+Alt+M`）、集成终端（`TerminalPanel.tsx` + `services/pty.ts`）、工作区全文搜索（`WorkspaceSearchPanel.tsx` + `services/workspace-search.ts`）、Git/Branch 实时差异审阅（`ChangesPanel.tsx` + `services/diff.ts`）。
  - `9f660c966`：文件浏览器（`FileExplorerPanel.tsx`）Git 状态角标（`file-git-status.ts`）与 `TitlebarMenubar.tsx` 布局重置 `rightDockWidth`。
  - `e1732700f`：真多文件编辑器标签页（`file:<tabID>`、`file-workbench.ts`）、终端按键路由、花括号 Glob 拆分、空文本文件 Git 差异归类、浏览器安全快捷键（`Ctrl+Alt+B/W/M/T`）。
- **本轮全量代码审计覆盖文件**：
  - 架构规格：`specs/current/architecture/07-panel.md`、`specs/records/2026-12/2026-12-18-right-dock-gap-closure-and-explorer-git-status.md`。
  - 后端：`packages/opencorvus/src/file/ripgrep.ts`、`packages/opencorvus/src/server/routes/{file,pty,app}.ts`、`packages/opencorvus/src/pty/index.ts`。
  - 前端：`packages/overlay/src/store/{right-dock,settings}.ts`、`packages/overlay/src/services/{pty,workspace-search,file-workbench,diff,composer-draft,quotation,browser-record-storage,pane}.ts`、`packages/overlay/src/components/{RightDock,TerminalPanel,WorkspaceSearchPanel,ChangesPanel,FileChangesView,DiffPreviewPanel,DiffView,FileEditorPane,FileExplorerPanel,BrowserPreviewPanel,ChatHeaderRightDockToggle,CommandPalette,App,TaskDirBar,SideChatPanel,ProjectDeliveries,ScreenshotBrowserPanel}.tsx`、`packages/overlay/src/components/ui/{CodeEditor,Icon,Icon.lucide}.tsx`、`packages/overlay/src/main.tsx`、`packages/overlay/src/styles/surfaces/{workspace,inspector,changes,diff,header,conversation}.css`、`packages/overlay/src/styles/tokens/design-language.css`。

### 硬约束与验收指标
1. 单一事实源，零 fallback（后备路径）、零影子状态、零旧协议兼容层。
2. 完整双语本地化（`en-US` 与 `zh-CN`），覆盖正文、标题、工具栏、占位符、提示、空状态与无障碍标签。
3. 严格遵守设计系统 CSS token（`check:css-tokens` 通过）与既有 UI 原语。
4. 仅编写聚焦的正向非 UI 单元测试（后端契约测试 + 前端逻辑/服务/状态单元测试），禁止新增或运行任何 UI 自动化测试。
5. 端到端可视化验收通过独立隔离服务 + Node.js Playwright 有头可见 Chromium（`headless: false`）执行，逐张人工查看截图（Light/`en-US` 与 Dark/`zh-CN`），控制台报错、页面未捕获异常与非预期 HTTP 5xx 均为 `0`。
6. 实施并完成首轮可视化验收后，必须执行专门的**第二轮“不成熟点深挖审计”**，针对实机画面与交互逐项修复并二次截图复验。
7. 保护工作区中其他并行任务的未提交修改，只提交本任务精确范围（不加 `--no-verify`），合并远端上游后自动推送。

---

## 问题深度分析：现状对标 SOTA 仍缺失的能力与不成熟之处

对标 State-of-the-Art（SOTA，业界最先进水平）人工智能（AI）开发工作台（Cursor、Windsurf、VS Code Secondary Sidebar、Codex Desktop、Zed、Replit），在现有基线之上逐模块审计，识别出 **6 大高价值功能缺口与 5 项具体实现缺陷/不成熟点**：

### 一、SOTA 核心能力缺口

| # | 维度 | 现状代码证据 | 与 SOTA 的核心差距 |
|---|---|---|---|
| 1 | **右侧栏 → 对话的 AI 双向桥接缺失** | `BrowserPreviewPanel.tsx`（`main.tsx:4010`）和 `SideChatPanel.tsx`（`main.tsx:4082`）可向主对话输入区发送引用，但 `FileEditorPane.tsx`、`TerminalPanel.tsx`、`DiffPreviewPanel.tsx`、`FileExplorerPanel.tsx` 均无“发送到对话 / 引用到对话”通道。 | Cursor（`Ctrl+L`）、Windsurf、Codex Desktop 的核心工作流是在编辑器选中代码、在终端选中报错日志、或在 Diff 中点击单文件差异，一键将其附带文件路径/行号注入主对话输入框。当前右侧栏与主对话之间仍是单向割裂的。 |
| 2 | **缺失工作区快速打开文件（`Ctrl+P` Quick Open）** | `CommandPalette.tsx`（`Ctrl+K`）仅检索 Work Ledger 会话/任务与全局命令，不检索项目文件；后端 `GET /find/file`（`routes/file.ts:104`，已归入 `identity` 权限）与前端 `fuzzysort` 均已就绪但未接入快速文件跳转器。 | SOTA 工作台均将 `Ctrl+P` 模糊文件跳转（含 `path:line[:col]` 直达行号与已打开标签优先排序）作为多文件编辑器的核心入口；目前用户必须先切到文件树再点搜索框。 |
| 3 | **工作区全文搜索仍停留在“只读查找”阶段** | `WorkspaceSearchPanel.tsx`、`workspace-search.ts`、`ripgrep.ts:405` 仅有 `Aa`、`.*` 与单一 `glob` 框，缺少**全词匹配（Whole Word / `--word-regexp`）**、独立的**包含/排除路径框**、**查找并替换（Search & Replace，行内预览 + 单文件/全部安全替换）**、**刷新按钮**、**逐项隐藏（Dismiss）**、**键盘上下导航结果**，以及从文件浏览器右键**“在此文件夹中查找”**联动。 | VS Code/Cursor/Zed 的工作区搜索支持 `Aa` / `ab|` / `.*` 三件套、分离 Include/Exclude、实时预览替换并通过乐观锁安全落盘（本仓库已有 `GET/PATCH /file/content` 的 `expectedRevision` 机制可直接复用）。 |
| 4 | **集成终端交互成熟度不足** | `TerminalPanel.tsx` 仅有基础 xterm + Fit + Search，缺少：① **可点击超链接与工作区文件路径（`url` → 右侧栏浏览器标签，`path:line:col` → 右侧栏编辑器精准行号）**；② **终端重命名**（后端 `PUT /pty/:id` 已支持 `{ title }`，前端未暴露）；③ **退出后恢复横幅**（退出码 + 一键重启 + 发送报错输出到对话）；④ **滚动离底时的“回到底部”悬浮按钮**；⑤ **复用已存活的后端 PTY 会话**（`services/pty.ts:112` `listPtySessions` 是未被调用的死导出）。 | 终端输出测试报错路径或本地开发服务器 URL 无法点击跳转，退出后只有角落小字提示，刷新页面或切换后终端缺乏命名与会话恢复能力。 |
| 5 | **编辑器状态栏、路径面包屑与 Diff 审阅视图深度不足** | ① `CodeEditor.tsx:330-350` 底部栏仅显示换行开关与语言名，缺少实时**光标行列（`Ln X, Col Y`，点击跳行）**、**选区字符/行数统计**与**行尾符（LF/CRLF）**；② `FileEditorPane.tsx:1544` 路径为静态文本而非**可点击目录面包屑**；③ `DiffView.tsx:151-160` 仅提供纯行级 Unified Diff，缺少**行内词/字符级高亮（Intra-line Diff）**、**并排分栏视图（Side-by-Side Split Diff）**以及**上/下变更块（Prev/Next Hunk）跳转**；④ `ChangesPanel.tsx` 在 Git/Branch 模式下不展示当前分支名与工作树变更概览。 | 宽屏或全宽展开模式下只能看单列红绿行 Diff，大改动难以定位行内细微修改或快速跳转 Hunk；编辑器缺乏专业状态栏与面包屑导航。 |
| 6 | **右侧栏工作区状态无跨刷新持久化** | `store/right-dock.ts:55-61` 全部信号仅存内存。刷新页面后右侧栏强制收起、所有已打开文件标签、固定标签、浏览器标签、排序与展开状态瞬间清空（尽管仓库已有 `browser-record-storage.ts` IndexedDB 持久层原语）。 | SOTA 工作台按项目维度记住工作区打开的面板/文件/固定标签与展开状态，刷新后无缝恢复。 |

### 二、已发现的具体不成熟点与代码缺陷

| # | 位置 | 现象与根因 |
|---|---|---|
| B1 | `conversation.css:339` & `App.tsx:866` | 空对话首页（`#solidChatHomePromptMount:not(:empty)`）将整个 `.chat-header` 设为 `display: none`，导致首页场景下**完全没有右侧栏开关按钮与状态圆点**，用户一旦关闭右侧栏就无法通过鼠标重新打开。 |
| B2 | `FileEditorPane.tsx:1279` | 编辑器头部内部的关闭按钮 `closeCurrentFile()` 直接调用 `closeFileTab(props.tabID)`，绕过了 `main.tsx` 的 `closeRightDockTab()`，导致**由此按钮关闭的文件不会进入 `rightDockClosedHistory`**，`Ctrl+Alt+T` 无法恢复。 |
| B3 | `workspace.css:1076-1080` & `services/pane.ts:305` | 拖拽 `#rightDockResizer` 时 `bindPaneResize` 会设置 `data-active="true"`，但 `.right-dock-resizer` CSS 只写了 `:hover::before, :focus-visible::before` 漏写了 `[data-active="true"]::before`，拖动期间把手高亮会突然消失；且缺少直观的双击提示。 |
| B4 | `design-language.css:252-253` & `store/right-dock.ts:153` & `main.tsx:2241` | ① 默认 `396px` 宽度下 `--ui-right-dock-tab-min-width: 120px` 过于保守，开 3 个标签就溢出折叠进 `···`；② `selectRightDockTabByIndex`（`Alt+1..9` 直达标签）已在 store 实现却从未在 `main.tsx` 注册快捷键（死代码）；③ `main.tsx:2241` 残留已淘汰的单槽位 `file: "centerWorkbenchFile"` 映射；④ `main.tsx:3983` `FileChangesPanel` 在只打开 `file` 标签时也被迫保持 `active=true` 持续计算 diff。 |
| B5 | `RightDock.tsx:730-820` | 标签右键菜单缺少按面板类型定制的实用操作：文件标签缺“在文件树中定位”“复制相对路径”“引用到对话”；终端标签缺“重命名终端”“新建终端”；浏览器标签缺“复制链接”。双击单个标签也未支持快捷全宽展开/还原。 |

---

## 完整成熟重构架构方案

### 模块一：后端搜索契约增强（Single Source of Truth）
- **`packages/opencorvus/src/file/ripgrep.ts`**：`Ripgrep.searchHost` 增加可选参数 `wordRegexp?: boolean`，为 `true` 时向 ripgrep 传入 `--word-regexp`。
- **`packages/opencorvus/src/server/routes/file.ts`**：`GET /find` 查询校验增加 `wordRegexp: z.enum(["true", "false"]).optional()` 并透传至 `Ripgrep.searchHost`。
- **同步 OpenAPI / SDK / API 文档**：执行生成器同步 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/*`、`docs/` 并确保 `docs:check` 与 `api:routes-check` 零差异通过。
- **后端单测**：扩展 `packages/opencorvus/test/server/file-find-options.test.ts` 验证 `wordRegexp=true`（精确全词匹配不误命中子串）以及与 `fixedStrings`/`caseSensitive`/`glob` 组合。

### 模块二：右侧栏 → 主对话 AI 双向桥接（`services/right-dock-chat-bridge.ts`）
- 新增纯函数与统一写入入口：
  - `formatFileContextForChat({ path, language?, startLine?, endLine?, selectedText? })`：有选区时输出带 `` `path:Lstart-Lend` `` 与代码围栏的引用块（超长选区安全截断并标注）；无选区时输出规范路径引用。
  - `formatTerminalContextForChat({ title?, directory?, exitCode?, text, fromSelection })`：输出带终端标题/退出码（如有）与 fenced `text` 块的干净报错/输出上下文（自动剥离多余尾空白与 ANSI 控制序列，限制最大字符预算防止污染上下文）。
  - `formatDiffContextForChat({ path, status?, additions?, deletions?, before, after })`：提取变更上下文 Hunk 生成紧凑 unified diff 块，供 AI 审查或定位问题。
  - `appendTextToComposerDraft(getDraftKey, text)`：调用唯一主输入草稿写入源 `composerDraftText` + `setComposerDraft`，保留既有草稿并以空行衔接，随后聚焦 `#solidChatComposer textarea`；若当前处于右侧栏全宽展开模式（`rightDockExpanded()`），自动退出展开模式以便用户立即可见并发送主对话输入区。
- 在以下面板统一接入：
  - `FileEditorPane.tsx` + `CodeEditor.tsx`（含 `Ctrl/Cmd+Shift+L` 快捷键、工具栏动态按钮）
  - `TerminalPanel.tsx`（工具栏“发送到对话”按钮 + 退出横幅“发送输出到对话”按钮）
  - `DiffPreviewPanel.tsx`（头部“让 AI 审阅此变更”按钮）
  - `FileExplorerPanel.tsx`（右键菜单“引用到对话”）
  - `RightDock.tsx`（文件标签右键菜单“引用到对话”）

### 模块三：工作区快速打开文件弹窗（`QuickOpenDialog.tsx` + `Ctrl+P`）
- 新建 `packages/overlay/src/components/QuickOpenDialog.tsx` 与纯解析模块 `packages/overlay/src/utils/quick-open-query.ts`：
  - 支持 `query:line` 与 `query:line:col` 语法解析（如 `RightDock.tsx:250`、`src/main.tsx:100:5`）。
  - 空输入时优先列出**当前右侧栏已打开的文件标签** + 最近工作区文件列表（通过 `GET /find/file?query=&type=file&limit=60`）；输入关键词时实时查询 `GET /find/file` 并使用既有 `fuzzysort` 排序高亮。
  - 支持已打开文件标记（带未保存脏圆点）、键盘上下选择、Enter 直达对应 Right Dock 文件标签与精确行号、Escape 关闭并恢复原先焦点。
- 注册全局快捷键 `Ctrl+P` / `Cmd+P`（活跃项目目录存在且无其他模态弹窗时触发，且 `TerminalPanel` 放行该组合键不向 PTY 泄漏 `\x10`），同步接入 `CommandPalette.tsx`、Right Dock `+` 菜单及空状态启动器。

### 模块四：工作区全文搜索与替换升级（`WorkspaceSearchPanel.tsx` + `services/workspace-search.ts`）
- **搜索控制升级**：
  - 增加 **`ab|` 全词匹配**（`wordRegexp`）开关；
  - 将路径过滤升级为独立的 **包含文件（Files to include）** 与 **排除文件（Files to exclude）** 两个输入框，经由纯函数 `buildWorkspaceSearchGlobParam(includeGlob, excludeGlob)` 合并为 ripgrep 规范 glob 参数（排除项自动补 `!`，支持花括号 glob）；
  - 增加 **刷新搜索** 按钮与 **每文件/每命中隐藏（Dismiss）**；
  - 增加外部搜索请求通道 `workspaceSearchRequest`（`requestWorkspaceSearch({ directory, includeGlob?, query? })`），使文件浏览器右键目录的 **“在此文件夹中查找”** 一键打开搜索面板并填入 `<folder>/**` 与展开过滤栏。
- **查找并替换（Search & Replace）**：
  - 折叠式替换展开开关 + 替换输入框；
  - 纯函数引擎 `computeWorkspaceTextReplacement({ content, pattern, replacement, caseSensitive, regex, wholeWord })` 与 `buildReplacementPreviewSegments(lineText, submatches, replacement, regex)`：
    - 展开替换栏后，每条命中行实时以删除线（原文）+ 高亮新增（替换后）展示行内替换预览；
    - 支持**替换单个文件**与**全部替换**（全部替换前通过 `showAppDialog` 确认精确文件数与替换次数）；
    - 写入走现有 `GET /file/content` → 计算替换 → `PATCH /file/content`（携带 `expectedRevision` 乐观并发校验），零盲目覆写；完成后自动触发 `requestOpenFileDiskCheck()` 通知已打开的编辑器标签并重新执行搜索，汇总呈现成功/冲突/失败回执。
- **键盘导航**：在搜索框按 `ArrowDown` 进入命中列表，列表内支持 `ArrowUp`/`ArrowDown`/`Home`/`End` 切换与 `Enter` 打开。

### 模块五：集成终端 SOTA 升级（`TerminalPanel.tsx` + `utils/terminal-links.ts` + `services/pty.ts`）
- **自定义链接与工作区文件路径识别器（`utils/terminal-links.ts`）**：
  - 纯解析函数 `findTerminalLinksInLine(lineText)` 识别：
    - `http(s)://...` URL（自动剔除尾部标点符号）→ 点击在右侧栏新开/激活 Browser Preview 标签；
    - 工作区相对/绝对路径含可选 `:line` 或 `:line:col`（兼容 POSIX 与 Windows 路径、TypeScript/Vite/ESLint/Rust/Python 常见堆栈格式如 `src/main.tsx:420:12` 或 `src/main.tsx(420,12)`）→ 点击调用 `openFileEditor` 直接在右侧栏打开对应文件并定位到精确行列。
  - 注册到 xterm `terminal.registerLinkProvider(...)`，带规范鼠标悬停提示与 `onCleanup` 释放。
- **重命名终端标签**：在 `services/pty.ts` 补齐 `renamePtySession({ directory, ptyID, title })`（调用已存在的 `PUT /pty/:id`），支持从终端工具栏与右侧栏标签右键菜单重命名终端标签并实时反映在标签页标题上。
- **退出恢复横幅 & 回到底部浮钮 & 选区复制/发对话**：
  - 进程退出后在终端视口底部渲染清晰状态恢复条（展示退出码语义色、一键“重启终端”、一键“发送输出到对话”）；
  - 监听 xterm 滚动位置，上翻历史时出现悬浮“回到底部”按钮；
  - 监听 `terminal.onSelectionChange`，有选区时提供一键复制按钮与“发送选区到对话”语义，无选区时工具栏“发送到对话”自动抓取最近 40 行有效输出（经 `strip-ansi` 净化）。
- **后端已存活 PTY 会话重连（`existingPtyID`）**：
  - `RightDockTab` 与 `TerminalPanel` 支持可选 `ptyID`；挂载时若 `ptyID` 仍存在于 `listPtySessions(directory)` 且未退出，则直接重连 `openPtyOutputStream(..., cursor: 0)` 回放缓冲并续传，而不重复拉起新进程；若已不存在则平滑回落为启动新终端会话（单路径，无异常弹窗干扰）。
  - 注意：`onCleanup` 在组件卸载时仅在显式关闭标签（`closeRightDockTab` 调用 `removePtySession`）或切换项目/重启时销毁远端 PTY；窗口刷新卸载不再误杀远端 PTY，使刷新后能无缝重连！

### 模块六：编辑器状态栏/面包屑、Diff 并排与词级高亮、右侧栏持久化与外壳打磨
1. **代码编辑器状态栏 & 选区信息（`CodeEditor.tsx` + `FileEditorPane.tsx`）**：
   - `CodeEditor` 监听 selection 变化，在底部状态栏展示可点击的 `Ln X, Col Y`（点击触发 Go To Line）、选区统计（`N chars` / `M lines`）、行尾符标识（`LF` / `CRLF`），并通过 `onSelectionChange` 回传当前选区行号与文本给 `FileEditorPane` 驱动“添加到对话（`Ctrl+Shift+L`）”。
   - `FileEditorPane` 将路径渲染为可点击目录面包屑（点击任意父目录调用 `requestFileExplorerFolder` 定位到文件浏览器）。
   - 修复 **B2**：为 `FileEditorPane` 增加 `onClose?: () => Promise<boolean>` 回调，由 `main.tsx` 传入 `() => closeRightDockTab(tab.id)`，使所有关闭入口共享同一份关闭历史与焦点恢复契约。
2. **Diff 视图 SOTA 升级（`DiffView.tsx` + `utils/inline-diff.ts` + `diff.css` + `ChangesPanel.tsx` + `DiffPreviewPanel.tsx`）**：
   - 新增纯模块 `utils/inline-diff.ts`：构建统一 Diff 行（含行内词级高亮片段 `diffWordsWithSpace` / `diffChars`）、对齐后的并排（Split）行对，以及变更 Hunk 索引列表。
   - `TextDiffView` 工具栏新增 **统一 / 并排（Unified / Split）** 切换控件与 **上一处 / 下一处变更（`↑` / `↓` + `i / N`）** 导航按钮。
   - `ChangesPanel` 在 `Git` / `Branch` 模式下展示当前 Git 分支徽章与工作树变更计数；修复 `main.tsx:3983` `FileChangesPanel` 的 `active` 条件仅为 `isRightDockPanelOpen("diff")`；`DiffPreviewPanel` 头部新增“向 AI 询问此变更”按钮。
3. **跨刷新工作区持久化（`services/right-dock-persistence.ts`）**：
   - 基于项目已有单一 IndexedDB 原语 `openBrowserRecord`（DB `opencorvus-right-dock-state`，v1），按 `(serverUrl, projectDirectoryKey)` 存储：
     - `open`、`expanded`、`activeTabID`、`tabs`（包含 `panel`、`pinned`、文件 `path`/`sourceAbsolutePath`、浏览器 `url`/`taskPreview`、终端 `profileID`/`ptyID`/`title`）。
   - 在项目首次载入/刷新完成目录就绪后恢复对应项目的右侧栏状态（重新打开项目文件标签、校验存活 PTY 并重连、恢复浏览器 URL 与固定/常规标签顺序）；用户操作变更防抖落盘；关闭项目或切换项目时按各自项目键独立保存与切换，互不污染。
4. **空首页入口 + 标签栏体验 + 拖拽把手修复（`App.tsx`、`RightDock.tsx`、`main.tsx`、`workspace.css`、`design-language.css`）**：
   - 修复 **B1**：在空对话首页（`props.homeActive`）于 `.chat` 右上角渲染轻量级浮动停靠栏入口（复用同一个 `<ChatHeaderRightDockToggle />`），在首页也可随时开合右侧栏并看到状态圆点。
   - 修复 **B3**：`.right-dock-resizer` 补充 `[data-active="true"]::before` 拖拽激活高亮及双击切换宽度的本地化 `title` 提示。
   - 修复 **B4**：调优 `--ui-right-dock-tab-min-width: calc(96px * var(--ui-scale))`、`--ui-right-dock-tab-preferred-width: calc(160px * var(--ui-scale))`；在 `main.tsx` 注册 `Alt+1`..`Alt+9` 调用 `selectRightDockTabByIndex`；清理死代码 `file: "centerWorkbenchFile"`。
   - 修复 **B5**：双击单个标签切换全宽专注模式；丰富标签右键菜单（文件：定位文件树/复制相对路径/复制完整路径/引用到对话；终端：重命名/新建终端；浏览器：复制链接）；并在文件浏览器右键菜单新增“复制相对路径”“在此文件夹中查找”“引用到对话”。

---

## 影响面与风险分析

- **公共契约变更**：`GET /find` 新增向后兼容的可选参数 `wordRegexp`（缺省 `undefined` 时行为与原契约完全一致），需同步 OpenAPI/SDK。
- **跨模块状态一致性**：
  - `FileEditorPane` 关闭统一走 `closeRightDockTab`，确保未保存确认弹窗、关闭撤销栈与持久化状态三者同源同步。
  - `TerminalPanel` 卸载与关闭标签分离：`closeRightDockTab` 显式调用 `removePtySession` 终止远端进程；页面刷新时不杀远端 PTY，使持久化重连生效；切换项目时 `reconcileRightDockForContextChange` 移除旧项目终端标签时不误杀（或保留供切回项目重连），而用户手动关闭标签始终立即释放远端 PTY 防止进程泄漏。
  - 搜索替换严格使用 `expectedRevision` 乐观并发写，任何外部并发修改会准确返回 409 冲突并呈现在替换结果回执中，绝不静默覆盖用户或 AI 的最新改动。
- **脏工作区隔离**：`en-US.json`、`zh-CN.json`、`inspector.css`、`specs/README.md`、`specs/records/2026-12/README.md` 均存在并行任务未提交改动；编辑时仅追加独立区块，提交时通过 UTF-8 补丁精确暂存本任务 hunks，零混入。

---

## 验证计划

1. **后端契约测试**：`bun run --cwd packages/opencorvus test test/server/file-find-options.test.ts test/server/file-read-identity.test.ts test/server/pty-project-identity.test.ts` + `api:routes-check` + `docs:check` + `check:architecture-index`。
2. **前端非 UI 单元测试**：新增并运行正向单测：
   - `test/right-dock-chat-bridge.test.ts`（代码选区/终端输出/Diff 格式化与草稿追加）
   - `test/quick-open-query.test.ts`（`path:line:col` 解析与模糊排序）
   - `test/terminal-links.test.ts`（URL、POSIX/Windows `path:line:col`、括号行号识别）
   - `test/inline-diff.test.ts`（行内词级高亮、Split 对齐行与 Hunk 索引）
   - `test/right-dock-persistence.test.ts`（序列化/反序列化、项目键隔离与损坏记录容错）
   - 扩展 `test/workspace-search-service.test.ts`（`wordRegexp`、Include/Exclude glob 组装、纯文本/正则/全词替换计算与预览片段）
   - 复跑既有 `test/right-dock-store.test.ts`、`test/pty-service.test.ts`、`test/file-workbench-multi-tab.test.ts`、`test/diff-vcs-working-tree.test.ts`、`test/file-git-status.test.ts`。
3. **静态检查与构建**：`typecheck`、`check:i18n`、`check:css-tokens`、`build`（`build:vite` + `check:renderer-surface`）。
4. **首轮可见 GUI 实机验收（Node.js Playwright, `headless: false`, `1440x900`）**：
   - 空首页右上角右侧栏开关可见性与状态圆点；
   - `Ctrl+P` Quick Open 模糊搜索 + `:line` 直达；
   - 文件编辑器状态栏（`Ln, Col` / 选区统计 / `LF`）、可点击面包屑、“添加到对话”注入主输入区、编辑器内关闭记录撤销栈；
   - 工作区搜索 `ab|` 全词匹配、Include/Exclude 过滤、Explorer 右键“在此文件夹中查找”、查找替换行内预览与单文件/全量替换；
   - 集成终端：可点击文件路径跳编辑器、可点击 URL 跳浏览器、重命名终端标签、滚动离底浮钮、进程退出恢复横幅、发送终端输出到对话、刷新页面重连；
   - Diff/Review：Unified vs Split 并排切换、行内词级高亮、上/下 Hunk 跳转、Git 分支状态芯片、“向 AI 询问此变更”；
   - 跨刷新持久化恢复（打开标签/固定标签/激活标签）；
   - Light (`en-US`) 与 Dark (`zh-CN`) 全量截图并逐张 `read_file` 目检。
5. **第二轮不成熟点深挖审计与修复复验**：在首轮通过后专门对所有面板、窄宽/宽屏/展开态、边界状态与视觉细节再做一次严苛审计，修尽发现的粗糙点并重新构建截图复验。

---

## 实施与验收记录

### 一、第一阶段核心功能落地清单
- **后端全词搜索契约与多 Hunk 差异修复**：
  - `packages/opencorvus/src/file/ripgrep.ts` & `packages/opencorvus/src/server/routes/file.ts`：`GET /find` 新增可选参数 `wordRegexp`（透传 ripgrep `--word-regexp`），并最小化同步 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/sdk.gen.ts`、`packages/sdk/js/src/gen/types.gen.ts`。
  - `packages/opencorvus/src/project/vcs.ts`（第二轮审计根因修复）：修复 `PATCH_CONTEXT_LINES = 2_147_483_647`（`INT_MAX`）在 Windows LLP64 32 位 `long` 下的 Git `xdiff`（`ctxlen * 2`）整数溢出导致多 Hunk 文件重复输出 `N` 份的缺陷，统一收敛至 `100_000_000` 并安全钳位 `options.context`。
- **右侧栏 → 主对话 AI 双向桥接**：新增 `packages/overlay/src/services/right-dock-chat-bridge.ts`，统一接入 `FileEditorPane.tsx`（含 `Ctrl/Cmd+Shift+L`）、`TerminalPanel.tsx`（含 `Ctrl/Cmd+Shift+L` 与退出恢复横幅）、`DiffPreviewPanel.tsx`（“问 AI”）、`FileExplorerPanel.tsx` 与 `RightDock.tsx` 文件标签右键菜单；发送时若处于全宽展开模式自动退出展开并聚焦主对话输入区。
- **工作区快速打开文件（`Ctrl+P` Quick Open）**：新增 `packages/overlay/src/components/QuickOpenDialog.tsx` 与 `packages/overlay/src/utils/quick-open-query.ts`，支持 `fuzzysort` 模糊检索、已打开标签优先与未保存标记、`:line[:col]` / `#LlineCcol` 直达行号，接入 `App.tsx`、`CommandPalette.tsx` 与 `RightDock.tsx`。
- **工作区全文搜索与替换**：升级 `packages/overlay/src/services/workspace-search.ts` 与 `WorkspaceSearchPanel.tsx`，补齐 `ab` 全词匹配、分离包含/排除路径框、刷新、逐文件隐藏、键盘结果导航、文件树右键“在此文件夹中查找”，以及折叠式查找替换（行内红绿删除线/新增实时预览、单文件替换、二次确认全量替换、`expectedRevision` 乐观并发写与已打开编辑器磁盘同步）。
- **集成终端 SOTA**：新增 `packages/overlay/src/utils/terminal-links.ts`（HTTP(S) URL 跳右侧栏浏览器，POSIX/Windows/括号行号工作区路径直达右侧栏编辑器精准行列），升级 `TerminalPanel.tsx` 与 `services/pty.ts`（内联重命名 `PUT /pty/:id`、进程退出恢复横幅、滚动离底回到底部浮钮、选区复制/发对话、刷新后存活 PTY 重连、`Ctrl+P`/`Alt+1..9` 放行）。
- **编辑器状态栏/面包屑、Diff 并排与词级高亮、跨刷新持久化与外壳修复**：
  - `CodeEditor.tsx` & `FileEditorPane.tsx`：单行实时状态栏（可点击 `Ln X, Col Y`、选区统计、`LF/CRLF`、换行、语言）、可点击父目录面包屑、修复 B2（编辑器内部关闭按钮统一经由 `closeRightDockTab` 写入关闭历史栈）。
  - `utils/inline-diff.ts`、`DiffView.tsx`、`DiffPreviewPanel.tsx`、`ChangesPanel.tsx`：统一 / 并排（Unified / Split）视图切换、词级行内差异高亮（`diffWordsWithSpace`）、上/下变更块导航、Git 分支状态徽章、空会话在脏 Git 仓库自动切换至实时工作树差异、Review 标签实时显示 Git 变更计数。
  - `services/right-dock-persistence.ts` & `main.tsx`：按 `(serverUrl, projectDirectoryKey)` 在 IndexedDB 持久化并恢复右侧栏打开/展开状态、标签序列、固定状态、文件/浏览器/终端元数据。
  - `App.tsx`、`RightDock.tsx`、`workspace.css`、`design-language.css`：修复 B1（空对话首页右上角浮动停靠栏切换入口）、B3（拖拽把手 `[data-active="true"]` 激活态高亮与双击提示）、B4（`--ui-right-dock-tab-min-width: 80px`、注册 `Alt+1..9` 快捷键、清理死映射、限定 `FileChangesPanel` 激活范围）、B5（双击标签切换全宽、按面板类型定制标签右键菜单）。

### 二、第二轮“不成熟点深挖审计”发现与根治记录
在首轮实机运行与逐张截图人工复核中额外发现并彻底根治了 **9 项高价值缺陷与体验粗糙点**：
1. **SolidJS `<For>` 对象引用键导致多实例面板无限卸载重建**：`main.tsx` 中 `terminal`/`browser`/`file`/`artifact` 四处 `<For>` 改为按原始 `tabID: string` 键追踪并使 `updateRightDockTab` 幂等，根治终端绑定 `ptyID` 或标签固定/重命名时的反复卸载重建。
2. **后端多 Hunk Git Diff `INT_MAX` 溢出**：`vcs.ts` 将 `PATCH_CONTEXT_LINES` 由 `2_147_483_647` 修复为 `100_000_000`，解决多处修改文件被 Git `xdiff` 重复输出整份文件的问题，并补齐后端回归契约测试。
3. **Split Diff 宽屏右栏挤压出界**：`changes.css` 为 `.diff-preview-body--text:has(.diff-lines--split)` 锁定 `width: 100%` 并收紧 `diff.css` 分栏单元格内边距与折行，使左右两栏在窄宽与展开态均精确保持 `50% / 50%`（实测展开态 `341px / 341px`）。
4. **终端退出码误显 WebSocket 关闭码 `4405` 与重启/关闭触发 404**：新增 `resolvePtyProcessExitCode()` 从后端原因解析真实进程退出码（`exit 0` 正确显示中性 `Exited (0)`）；为已退出 PTY 标记 `exited` 并在 `teardownActiveSession` 与 `closeRightDockTab` 跳过无效 `DELETE /pty/:id`，控制台 404 归零。
5. **窄屏（396px）终端工具栏挤压自定义名称**：为 `.terminal-panel` 启用容器查询，运行态隐藏冗余 `Running` 文本并在 `< 480px` 隐藏 `cwd`，使 `Build Shell` / `Windows PowerShell` 始终完整可读。
6. **窄屏（396px）编辑器底部状态栏换行**：改为紧凑单行 `nowrap` 布局（实测高度 `31px`），选区统计不再将 `TypeScript` 挤至第二行。
7. **默认宽度 3 标签提前折叠进 `···`**：将 `--ui-right-dock-tab-min-width` 精确调优至 `80px`，3 标签在 `396px` 默认宽度下并排完整展示无溢出。
8. **审阅面板空会话体验与角标同步**：会话尚无文件变更且 Git 工作树有未提交改动时，自动展示实时 Git 差异并在 `Review` 标签上显示实时脏文件数角标（实测显示 `5`）。
9. **行内差异颗粒度优化**：`computeInlineHighlightPair` 统一采用 `diffWordsWithSpace`，避免 `diffChars` 在替换完整标识符时产生破碎单字母高亮。

### 三、自动化单测、静态检查与实机可视化验收证据
- **前端非 UI 单元测试（11 套，44/44 PASS，202 assertions）**：
  - `right-dock-chat-bridge.test.ts`（5 pass）、`quick-open-query.test.ts`（3 pass）、`terminal-links.test.ts`（3 pass）、`inline-diff.test.ts`（3 pass）、`right-dock-persistence.test.ts`（3 pass）、`workspace-search-service.test.ts`（5 pass）、`right-dock-store.test.ts`（7 pass）、`pty-service.test.ts`（4 pass）、`file-workbench-multi-tab.test.ts`（5 pass）、`diff-vcs-working-tree.test.ts`（2 pass）、`file-git-status.test.ts`（4 pass）。
- **后端契约测试（4 套，27/27 PASS，236 assertions）**：
  - `file-find-options.test.ts`（2 pass / 15 assertions）、`vcs-read-identity.test.ts`（10 pass / 65 assertions，含多 Hunk 单头合并测试）、`file-read-identity.test.ts`（12 pass / 112 assertions）、`pty-project-identity.test.ts`（3 pass / 44 assertions）。
- **静态检查与构建**：
  - `packages/overlay typecheck`：0 errors；`packages/opencorvus typecheck`：0 errors；
  - `packages/overlay check:i18n`：`ok (2 locales, 4405 top-level keys)`；
  - `packages/overlay check:css-tokens`：0 errors（13,181 references valid across 2 documents）；
  - `packages/overlay build`：Vite 生产构建 + `check:renderer-surface` 通过；
  - `check:architecture-index`：`ok — 20 current documents indexed, every link live`。
- **可见有头 Chromium 实机可视化验收（Node.js Playwright, `headless: false`, `1480×920`, 独立隔离服务 `127.0.0.1:17987` + 真实 Git 仓库）**：
  - Light/`en-US` 与 Dark/`zh-CN` 共 15 张实机截图全部经 `read_file` 逐张人工目检通过；
  - 控制台错误 `0`、未捕获页面异常 `0`、HTTP 5xx/404 错误 `0`；
  - 关键实测断言全部为真：空首页右上角浮动开关可见、`Ctrl+P` `:12` 直达行号、编辑器单行状态栏（`31px`）+ 面包屑定位 + 选区发送到对话 + 内部关闭后 `Ctrl+Alt+T` 恢复、Explorer 右键“在此文件夹中查找”自动填充 `src/**`、全词匹配排除子串 + 行内替换预览 + 单文件/确认全量替换、Review 自动切入 Git + 分支 `main` + 角标 `5` + 双击标签全宽展开 + Split 左右严格等宽 `341px / 341px` + 词级高亮 + Hunk 跳转 + 问 AI 自动退出展开、Terminal 内联重命名 `Build Shell` + 退出横幅 `Exited (0)`（中性色调）+ 重启零 404、3 标签 `396px` 零溢出、整页刷新后完整恢复打开状态/固定标签/激活终端标签。
