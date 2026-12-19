# OpenCorvus 右侧栏（Right Dock）第五阶段 SOTA 深度分析与成熟重构方案

## Recall

### 用户原始要求
> 继续分析现在的opencorvus的右侧栏相比于sota缺乏了那些feature，有哪些不成熟的地方，给出完整成熟的重构方案并实施。实施完之后检查其他的不成熟的地方。

### 基线事实与已读代码证据
- **已落地前序基线**：
  - `3b2b523de`（Phase 1）、`0a0f77fa6` & `da78ccf90`（Phase 2）、`967e0a1b4`（Phase 3）、`475a8ded6`（Phase 4：Split Pane 原地切签/`Alt+Click`/快捷键互换、Review 分支切换/Viewed 进度/Copy Patch/`]`/`[` 跳转、编辑器 `Ctrl+H`/行引用复制/安全还原、Browser 响应式视口预设与历史、Deliverables & Screenshots 筛选与引用对话、Terminal `Aa`/`.*` 搜索/复制输出/通用快捷命令）。
- **本轮全量代码审计覆盖文件**：
  - `packages/overlay/src/services/file-workbench.ts`（核实 `openFileEditor` / `openOrFocusFileTarget` 仅支持主分屏聚焦，缺少分屏打开入口）
  - `packages/overlay/src/components/{QuickOpenDialog,WorkspaceSearchPanel,FileExplorerPanel,RightDock,DiffPreviewPanel,DiffView,FileChangesView,Board,RequirementsPanel,GoalGroup}.tsx`
  - `packages/overlay/src/components/ui/{CodeEditor,code-editor-line-endings}.ts(x)`
  - `packages/overlay/src/utils/{inline-diff,text-comparison}.ts`、`packages/overlay/src/main.tsx`

### 硬约束与验收指标
1. 单一事实源，零 fallback（后备路径）、零影子状态、零旧协议兼容层。
2. 完整双语本地化（`en-US` 与 `zh-CN`，统一使用双花括号 `{{...}}` 插值），严格遵守设计系统 Cascading Style Sheets（CSS，层叠样式表）token（`check:css-tokens` 0 错）。
3. 仅编写聚焦的正向非 User Interface（UI，用户界面）单元测试（严禁新增或运行任何 UI 自动化测试）。
4. 端到端可视化验收通过独立隔离服务 + Node.js Playwright 有头可见 Chromium（`headless: false`，`1480×920 @2x`）执行，覆盖 Light/`en-US` 与 Dark/`zh-CN`，逐张人工 `read_file` 目检截图，控制台错误、页面异常、非预期 HyperText Transfer Protocol（HTTP）4xx/5xx 均为 `0`。
5. 首轮可视化验收后必须执行专门的**第二轮“不成熟点深挖审计”**，修尽粗糙与缺陷后重新构建并二次截图复验。
6. 保护工作区并行任务的无关修改，仅选择性提交本任务精确范围并自动推送至 `origin/main`。

---

## 问题深度分析：Phase 4 之后对标 SOTA 仍缺失的能力与不成熟点

| # | 维度 | 代码证据（现状问题与不成熟点） | 对标 SOTA 的核心缺口 |
|---|---|---|---|
| 1 | **跨面板“在副分屏打开（Open to the Side）”能力断裂** | `QuickOpenDialog.tsx:331`、`WorkspaceSearchPanel.tsx:298/910`、`FileExplorerPanel.tsx:1712/2460` 调用 `openFileEditor` 时全部覆盖主分屏，无法用 Quick Open `Alt+Enter`、Search `Alt+Click` 或 Explorer `Alt+Click` / 右键菜单直达副分屏。 | VS Code / Cursor / Zed 全链路统一支持 `Alt+Enter` / `Alt+Click` / `Open to the Side`，在搜索、目录树与快速打开间零摩擦并排对照阅读。 |
| 2 | **Diff 审阅缺“忽略空白（Ignore Whitespace）”、一键“展开全部上下文”与文件级“上/下文件切换”** | ① `inline-diff.ts:80` 与 `text-comparison.ts:41` 仅支持严格逐字符对比，缩进格式化后 diff 噪声极高；② `DiffView.tsx:801` 只能逐块点击展开折叠上下文，无法一键展开全部；③ `FileChangesView.tsx:596` 折叠文件列表（`Hide record list`）后，`DiffPreviewPanel.tsx` 没有任何 **Prev / Next File** 导航按钮与位置指示（`2 / 6`），无法连续审阅。 | GitHub PR / Cursor / VS Code Diff 标配 Ignore Whitespace、Expand All Context 与文件级 Prev/Next 连续审阅流（`Alt+↑` / `Alt+↓`）。 |
| 3 | **代码编辑器状态栏能力不完整：行尾符只读、缺字号缩放与可见空白字符** | `CodeEditor.tsx:431` 的 `LF/CRLF` 仅是静态 `<span>`，而 `code-editor-line-endings.ts:16` 已内建事务化行尾转换未暴露；终端在 Phase 3 已具备字号缩放，代码编辑器反而无法缩放字号；缺少显示空白字符（空格点/制表符箭头）排查缩进与尾随空白。 | VS Code / Cursor / Zed 编辑器底部状态栏标配可点击 `LF / CRLF` 转换、持久化字号缩放（`A-` / `A+` / 复位）与空白字符可视化开关。 |
| 4 | **多标签管理与溢出菜单缺搜索过滤与“关闭已保存标签（Close Saved）”** | `RightDock.tsx:982-1066` 的溢出菜单只线性罗列隐藏标签，打开 10+ 文件时无搜索过滤、也无法检索全部已开标签；右键与标签管理缺少 **“关闭已保存的标签（Close Saved）”**（批量清理未修改文件同时保护脏草稿与固定标签）。 | VS Code / Cursor / Zed 支持可搜索标签切换器与一键 `Close Saved` 安全收敛工作台。 |
| 5 | **工作区搜索缺单条匹配独立剔除（Dismiss Match）与“仅搜已打开文件（Open Editors）”** | `WorkspaceSearchPanel.tsx:105` 仅支持整文件剔除（`dismissedFiles`），批量替换前无法剔除某一行误匹配；且缺少“仅在已打开文件中搜索”开关，大仓库难以瞬时聚焦当前活跃标签集合。 | VS Code / Cursor Search 支持逐条 Match 级 Dismiss 与 `Open Editors Only` 过滤。 |
| 6 | **任务需求与目标面板（`RequirementsBoardPanel` / `GoalsBoardPanel`）缺状态筛选与引用到对话** | `Board.tsx:187-274`、`RequirementsPanel.tsx`、`GoalGroup.tsx` 仅静态展示 `passed/total`，无法按 **全部 / 未通过 / 已通过** 筛选，也无法点击未达标需求或目标一键 **引用到对话** 驱动 Agent 推进。 | Agentic Workbench 的任务需求与目标面板应具备“聚焦未达标项 → 一键带上下文回流主对话”的执行闭环。 |

---

## 完整成熟重构架构方案（Phase 5）

### 模块一：全链路“在副分屏打开（Open to the Side）”
- **`services/file-workbench.ts` & `main.tsx`**：
  - `openFileEditor(path, scope, location, options?: { split?: boolean })` 新增 `split` 选项与单一信号 `fileEditorSplitOpenRequest`；
  - `main.tsx` 监听 `fileEditorSplitOpenRequest`，若主分屏已有其他标签则保持主分屏不动，将目标文件直接挂入副分屏（无主分屏或相同标签时自动回落为主分屏）。
- **三处高频入口统一接入**：
  - **`QuickOpenDialog.tsx`**：支持 **`Alt+Enter`** 与行内小图标按钮（`data-ui="quick-open-open-split"`）直接在副分屏打开选中文件，底部提示补充 `Alt+Enter`。
  - **`WorkspaceSearchPanel.tsx`**：点击匹配行支持 **`Alt+Click`**，并在匹配行悬停操作区新增 **“在副分屏打开”** 按钮（`data-ui="workspace-search-match-split"`）。
  - **`FileExplorerPanel.tsx`**：点击文件行支持 **`Alt+Click`** 在副分屏打开，并在文件右键菜单新增 **“在副分屏打开（Open to Side）”**（`data-ui="file-explorer-context-open-split"`）。

### 模块二：Diff 审阅增强（Ignore Whitespace + Expand All Context + 文件级 Prev/Next 导航）
- **`utils/text-comparison.ts` & `utils/inline-diff.ts`**：
  - `comparisonParts` 与 `buildRichDiffLines` 支持可选 `{ ignoreWhitespace?: boolean }` 参数（透传 `diffLines(..., { ignoreWhitespace: true })`）。
- **`DiffView.tsx`**：
  - 持久化 `ignoreWhitespace` 信号（`localStorage` 键 `opencorvus.diff.ignoreWhitespace`）与单文件 `expandAllContext` 信号；
  - Diff 工具栏新增 **“忽略空白”**（`data-ui="diff-ignore-whitespace"`）与 **“展开/折叠全部上下文”**（`data-ui="diff-expand-all-context"`）按钮（仅在存在折叠上下文块时显示后者）。
- **`FileChangesView.tsx` & `DiffPreviewPanel.tsx`**：
  - `FileChangesView` 将当前文件索引、总数及 `onPrevFile` / `onNextFile` 传给 `DiffPreviewPanel`，并在面板支持 `Alt+ArrowUp` / `Alt+ArrowDown` 切文件；
  - `DiffPreviewPanel` 头部在多文件变更时渲染紧凑的 **上一文件 / `i / N` / 下一文件** 导航组（`data-ui="diff-preview-prev-file"` / `data-ui="diff-preview-next-file"`），折叠文件列表后依然可流畅通览所有变更文件。

### 模块三：代码编辑器状态栏专业化（EOL 切换 + 字号缩放 + 可见空白字符）
- **`components/ui/code-editor-line-endings.ts` & `components/ui/CodeEditor.tsx`**：
  - 导出 `convertCodeEditorLineEndings(state, targetSeparator)` 事务构建器，将文档全部行尾符与 `preferredEnding` 原子切换为 `\n`（LF）或 `\r\n`（CRLF），完美兼容 Undo/Redo 与脏状态检测。
  - 状态栏 `LF / CRLF` 升级为交互按钮（`data-ui="code-editor-eol"`，只读文件保持禁用态），点击在 LF ↔ CRLF 间转换；
  - 新增持久化编辑器字号缩放（`opencorvus.codeEditor.fontSize`，10–22px，默认 13px，支持 `A-` / `A+` / 复位按钮与 `Ctrl+=` / `Ctrl+-` / `Ctrl+0`）；
  - 新增 **显示空白字符（Whitespace）** 切换按钮（`data-ui="code-editor-whitespace"`），基于 CodeMirror 原生 `highlightWhitespace()` / `highlightTrailingWhitespace()` 扩展动态切换。

### 模块四：右侧栏可搜索标签切换器 + 一键“关闭已保存标签（Close Saved）”
- **`RightDock.tsx` & `main.tsx`**：
  - 标签栏新增始终可用的 **全部标签快速切换器**（当有溢出时复用并增强 `...` 溢出按钮，无溢出且打开 `>= 2` 标签时也可展开；菜单顶部内置实时搜索过滤框 `data-ui="right-dock-tab-filter"`，按标题/路径过滤全部已开标签，标记当前主/副分屏与未保存状态）；
  - 右键菜单与标签切换菜单新增 **“关闭已保存的标签（Close Saved）”**（`data-ui="right-dock-close-saved"`）：一键关闭所有非固定、非脏草稿的文件标签，完整保留正在编辑的未保存文件与固定标签。

### 模块五：工作区搜索单条匹配剔除（Dismiss Match）+ 仅搜已打开文件（Open Editors Only）
- **`utils/workspace-search-filter.ts`（新增纯工具模块）& `WorkspaceSearchPanel.tsx`**：
  - 新增纯过滤与单条替换协调逻辑 `filterSearchGroups(groups, { dismissedFiles, dismissedMatchKeys, openEditorPaths, openEditorsOnly })`；
  - 每条匹配行新增 **“剔除该匹配”**（`data-ui="workspace-search-dismiss-match"`）按钮，剔除后即时同步更新命中计数且在按文件/全部替换时跳过已剔除行（通过行号集合传入 `replaceWorkspaceFileMatches` 或在文件替换时按活跃行集合精确替换！）；
  - 搜索筛选区新增 **“仅搜已打开文件（Open Editors）”** 开关按钮（`data-ui="workspace-search-open-editors"`），开启后仅展示并统计当前工作区已打开文件标签中的命中结果。

### 模块六：任务需求与目标面板（`Requirements` & `Goals`）状态筛选 + 引用到对话
- **`utils/task-scope-filter.ts`（新增纯工具模块）**：
  - 纯筛选逻辑 `filterByAcceptance(items, status: "all" | "pending" | "accepted")` 及统计计数。
- **`services/right-dock-chat-bridge.ts`**：
  - 新增纯格式化函数 `formatRequirementContextForChat` 与 `formatGoalContextForChat`。
- **`RequirementsPanel.tsx` & `GoalGroup.tsx`**：
  - 顶部新增紧凑状态筛选分段器（`全部 / 未通过 / 已通过`，`data-ui="requirements-status-filter"` / `data-ui="goals-status-filter"`），仅在有条目时显示；
  - 每条需求与目标卡片展开体新增 **“引用到对话（Reference in Chat）”** 按钮（`data-ui="requirement-quote-chat"` / `data-ui="goal-quote-chat"`），一键带编号、验收标准与当前状态注入主对话输入框。

---

## 实施与验收记录

### 1. 代码落地摘要（6 大模块 + 二轮精修）
- **模块一（全链路“在副分屏打开”）**：
  - `packages/overlay/src/services/file-workbench.ts` 新增 `openFileEditor(..., { split?: boolean })`、`fileEditorSplitOpenRequest` 单一信号与 `openFilePathsForDirectory(directory)`；`packages/overlay/src/main.tsx` 统一处理新开与已开文件分屏挂载（不抢占主分屏焦点）。
  - `QuickOpenDialog.tsx` 接入 `Alt+Enter` 与 `data-ui="quick-open-open-split"`；`WorkspaceSearchPanel.tsx` 接入 `Alt+Click` 与 `data-ui="workspace-search-match-split"`；`FileExplorerPanel.tsx` 接入 `Alt+Click` 与右键菜单 `data-ui="file-explorer-context-open-split"`。
- **模块二（Diff 忽略空白 + 展开全部上下文 + 文件级 Prev/Next 导航）**：
  - `packages/overlay/src/utils/text-comparison.ts`、`packages/overlay/src/utils/inline-diff.ts` 支持 `ignoreWhitespace?: boolean` 与 `expandAll?: boolean`。
  - `DiffView.tsx` 新增持久化 `opencorvus.diff.ignoreWhitespace` 按钮（`data-ui="diff-ignore-whitespace"`）、`data-ui="diff-expand-all-context"` 一键展开/折叠上下文，以及纯空白变更隐藏提示。
  - `FileChangesView.tsx` 与 `DiffPreviewPanel.tsx` 新增 `data-ui="diff-preview-file-nav"`（`Prev / i / N / Next` 与 `Alt+ArrowUp` / `Alt+ArrowDown`），折叠文件列表后可连续通览全部变更文件。
- **模块三（代码编辑器状态栏专业化）**：
  - `packages/overlay/src/components/ui/code-editor-line-endings.ts` 新增 `convertCodeEditorLineEndingEffects(state, target)`；`CodeEditor.tsx` 将 `LF / CRLF` 升级为交互按钮（`data-ui="code-editor-eol"`），新增持久化字号缩放（`opencorvus.codeEditor.fontSize`，10–22px，借助 CodeMirror `fontSizeCompartment` 保持 CSS `font-size: var(--ui-font-code)` 规范合规）与可见空白字符切换（`opencorvus.codeEditor.showWhitespace`，`highlightWhitespace()` + `highlightTrailingWhitespace()`）。
- **模块四（可搜索标签切换器 + 一键关闭已保存标签）**：
  - `RightDock.tsx` 与 `main.tsx` 将标签栏 `...` 触发器升级为可搜索全标签切换器（`data-ui="right-dock-tab-switcher-trigger"` / `data-ui="right-dock-tab-filter"`），支持按标题/路径过滤、显示未保存状态圆点与分屏徽标，并在菜单与右键菜单提供 `Close saved tabs (N)`（`data-ui="right-dock-overflow-close-saved"` / `data-ui="right-dock-ctx-close-saved"`），保护未保存脏草稿与固定标签。
- **模块五（工作区搜索单条匹配剔除 + 仅搜已打开文件）**：
  - 新增 `packages/overlay/src/utils/workspace-search-filter.ts`（`searchMatchKey`、`filterWorkspaceSearchGroups`、`excludedLinesForFile`）；`packages/overlay/src/services/workspace-search.ts` 支持 `excludedLines?: ReadonlySet<number>` 在精确保留原行尾符的前提下跳过已剔除行。
  - `WorkspaceSearchPanel.tsx` 新增单条匹配剔除按钮（`data-ui="workspace-search-dismiss-match"`）与 `Open Editors Only` 开关（`data-ui="workspace-search-open-editors"`）。
- **模块六（任务需求与目标面板状态筛选 + 引用到对话）**：
  - 新增 `packages/overlay/src/utils/task-scope-filter.ts`（`filterByAcceptance`、`countAcceptanceStates`）；`packages/overlay/src/services/right-dock-chat-bridge.ts` 新增 `formatRequirementContextForChat` 与 `formatGoalContextForChat`。
  - `RequirementsPanel.tsx` 与 `GoalGroup.tsx` 接入 `All / Pending / Accepted` 分段筛选器（`data-ui="requirements-status-filter"` / `data-ui="goals-status-filter"`）及 `Reference in chat`（`data-ui="requirement-quote-chat"` / `data-ui="goal-quote-chat"`）。
- **双语与设计令牌**：同步更新 `en-US.json` / `zh-CN.json`（双花括号 `{{...}}`）与 `diff.css` / `inspector.css` / `workspace.css`。

### 2. 静态检查、构建与正向非 UI 单元测试
- `bun run check:architecture-index`：通过（20 份当前架构文档完整索引）。
- `bun run --cwd packages/overlay check:css-tokens`：通过（`0 errors`，检查 13,598 处引用、58 个样式表、513 个 TS/TSX 文件）。
- `bun run --cwd packages/overlay check:i18n`：通过（2 套 locale、4,523 顶层键，零缺失、零插值不匹配）。
- `bun run --cwd packages/overlay typecheck && bun run --cwd packages/overlay build`：通过（`tsc --noEmit` + Vite 生产构建 + `check:renderer-surface` 全部退出码 `0`）。
- 聚焦正向非 UI 单元测试（新增 `workspace-search-filter.test.ts`、`task-scope-filter.test.ts`、`diff-whitespace-eol.test.ts`，连同既有 8 个 Right Dock 测试共 11 个测试文件）：**41 pass / 0 fail（175 assertions）**。

### 3. 两轮有头可见实机可视化验收与第二轮“不成熟点审计”精修
- **验证环境**：独立隔离 OpenCorvus 后端服务 + Node.js Playwright 有头可见 Chromium（`headless: false`，`1480×920 @2x`），覆盖 Light/`en-US` 与 Dark/`zh-CN` 共 9 个核心场景截图，全部经人工 `read_file` 逐张目检；控制台错误 `0`、页面异常 `0`、非预期 HTTP 错误 `0`。
- **第一轮验收与第二轮“不成熟点深挖审计”发现并修复的 3 处细节瑕疵**：
  1. **标签切换器行缺失未保存状态圆点**：`RightDock.tsx` 下拉列表项仅渲染 `badge()?.text`，未渲染 `badge()?.dot`，导致脏文件 `calculator.ts` 在列表中缺少琥珀色未保存圆点提示；已补齐状态圆点渲染并复验。
  2. **窄右侧栏下 Diff 工具栏“忽略空白”右漂**：`diff.css` 中 `.diff-hunk-nav { margin-inline-end: auto; }` 将后续 `忽略空白` 按钮推向工具栏最右边缘导致视觉割裂；已移除 `margin-inline-end: auto` 并收紧 `.diff-text-comparison__toolbar` 间距与内边距。
  3. **Diff 文件级导航控件高度与同行小按钮轻微不齐**：`workspace.css` 中 `.diff-preview-file-nav` 高度与相邻 `size="sm"` 按钮略有偏差；已锁定精确 `height: calc(28px * var(--ui-scale))` 并微调内部方向图标尺寸。
- **第二轮重建后复验客观事实（`screenshots-phase5-r2`）**：
  - 全部 0 控制台/页面/HTTP 错误；
  - `QuickOpen` `Alt+Enter` 副分屏打开：`primary = "calculator.ts"`，`secondary = "README.md"`；
  - 编辑器状态栏交互：`LF → CRLF` 实时切换生效，字号缩放复位按钮显示 `15px`，可见空白字符开关 `aria-pressed="true"`；
  - 标签切换器与 `Close saved tabs (2)`：全部 3 个标签可实时搜索过滤至 1 项，执行“关闭已保存标签”后剩余 1 项且完整保护脏草稿 `calculator.ts`，下拉列表清晰展示琥珀色未保存圆点与分屏角标；
  - Diff 审阅：折叠文件列表后通过文件级导航从 `4 / 5` 切至 `5 / 5`（`src/core/spacing.ts`），一键展开上下文 `aria-pressed="true"`，开启“忽略空白”后仅空白差异文件清晰展示隐藏提示，Dark/`zh-CN` 工具栏排布紧凑对齐；
  - 工作区搜索：单条匹配剔除使命中数从 `24` 降至 `23`，悬停操作区“副分屏打开 / 引用到对话 / 剔除”三枚图标清晰对齐；开启 `Open Editors Only` 后仅保留当前已打开文件的 1 组匹配，且匹配行分屏打开可将 `calculator.ts` 挂入副分屏。
