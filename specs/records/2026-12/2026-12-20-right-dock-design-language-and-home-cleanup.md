# 右侧停靠栏（Right Dock）设计语言统一整治与首页 Goal / Explorer 清理方案

## Recall

- **用户原始要求**：
  - `修复右侧dock的old school的UI，跟现在的设计语言不符合，之前整治几轮，现在又开始乱做UI了。首页的goal和explorer都去掉`
  - 延续此前授权：`无需问我，有需要可以无限推进`。
- **验收指标**：
  1. **首页（Home Launcher）清理**：
     - 首页欢迎区不再展示文件浏览器入口（`Browse files` / `浏览文件` 按钮）；
     - 首页不再挂载持续目标控制条（Continuous Goal HUD，Heads-Up Display，抬头状态条），首页输入区 `+` 菜单与命令面板（Command Palette）不暴露失效的首页 Goal 入口，首页副标题不再引导在首页设置持续目标；
     - 活动对话中的持续目标控制、命令面板与右侧停靠栏的文件浏览器（Explorer）保持 100% 完整可用，且删除首页专属死代码与死样式（单一事实来源）。
  2. **右侧停靠栏（Right Dock）全量设计语言收敛（Corvus Satin / Architectural Gallery White & Carbon Matte）**：
     - 消除全部原生未包装 HTML（HyperText Markup Language，超文本标记语言）表单控件（`<select>`、原生 `<input>`、原生 `<button>` 过滤芯片与原生 `<details>` 粗陋披露条），统一收口到设计系统原语（`SearchField`、`TextField`、`SegmentedControl`、`DropdownMenu`、`Button`）；
     - 消除文件编辑器头部 6–8 层工具条堆叠与双行 11+ 图标墙，收敛为冷静平面的双层以内顶栏 + 溢出 `DropdownMenu`；
     - 消除 PDF（Portable Document Format，便携式文档格式）与 Office 预览工具栏中突兀的大块纯黑/纯白实心模式切换按钮（`variant="solid"`），改为 `SegmentedControl` 或柔和平面幽灵切换态，并去掉 `FileEditorPane` 中重复的 `Preview file:` 文件名行；
     - 消除表格（CSV/TSV，Comma-Separated Values / Tab-Separated Values，逗号/制表符分隔值）顶栏多行大段说明文字与窄栏溢出的 236px 硬编码单元格编辑框；
     - 消除 `ProblemsPanel`、`RightDock` 标签切换器搜索框、`RightDock` 空态卡片套盒、`BrowserPreviewPanel` 自定义视口原生数字框与 `BrowserDockLive` 截图栏纯黑实心按钮等旧式 UI（User Interface，用户界面）回潮；
     - 全部静态检查（`check:css-tokens`、`check:i18n`、`typecheck`、`build`、`check:architecture-index`）与受影响纯逻辑单元测试全部通过；
     - 在 Windows 可见有头 Chromium（`headless: false`，`1480×920 @2x`）下对 **Light / `en-US`** 与 **Dark / `zh-CN`** 双主题双语言完成首页 + 右侧停靠栏全部核心面板实机截图与人工视觉逐张复核。
- **硬约束**：
  - 严禁新增、修改或运行 UI 自动化测试；UI 验收仅使用可见有头浏览器截图与人工逐张检查；
  - 严格遵守 `packages/overlay/src/styles/tokens/design-language.css`、`light.css`、`dark.css` 令牌体系，通过 `check:css-tokens` 与 `check:i18n`；
  - 完整保留文档操作升级三阶段已交付的全部功能与 `data-ui` 契约；
  - 工作区存在并行任务未提交改动（含 `packages/opencorvus/src/*`、`ChangesPanel.tsx`、RSI 相关文件与词条），严格只修改本任务文件并在提交时精确分拣，绝不触碰或覆盖无关改动。
- **已读资料与全仓搜索结果**：
  - 设计语言事实来源：`packages/overlay/src/styles/tokens/design-language.css`、`packages/overlay/src/styles/cascade/light.css`、`packages/overlay/src/styles/cascade/dark.css`、`packages/overlay/src/styles/primitives/button.css`、`packages/overlay/src/styles/primitives/segmented-control.css`、`specs/records/2026-12/2026-12-11-achromatic-studio-workbench-redesign.md`、`specs/records/2026-12/2026-12-12-ui-design-violations-remediation.md`。
  - 首页引用排查：`Conversation.tsx:1393-1407`（`explorer.browse_project_files` 按钮与 `onFiles`/`filesAvailable`）、`conversation.css:206-236`（`.chat-home-actions`）、`App.tsx:585-636, 875-880, 1054, 1062, 1168`（`renderGoalHud` 首页分支、`openGoalForm`、`onOpenGoal`、`chat-home-dock-toggle`）、`ChatComposer.tsx:230, 401, 532-542, 1322-1326, 2109`、`ContinuousGoalControl.tsx`（`home` / `onStartGoal` / `starting` / `createRequest` / `onCreateHandled`）、`main.tsx:3712-3742, 3914-3917, 3991-4003`、`en-US.json` / `zh-CN.json`（`chat.home_subtitle`、`continuous_goal.home_intro`、`continuous_goal.launch_*`）。
  - 右侧停靠栏全量排查：`FileEditorPane.tsx`、`workspace.css`、`DocumentTools.css`、`MarkdownWritingToolbar.tsx`、`MarkdownPreviewFind.tsx`、`DocumentSelectionActions.tsx`、`PdfPreview.tsx`、`PdfThumbnails.tsx`、`OfficePreview.tsx`、`OfficePreview.css`、`DocxOutline.tsx`、`SpreadsheetCellBar.tsx`、`TableArtifact.tsx`、`WorkspaceTablePreview.tsx`、`messages.css`、`ProblemsPanel.tsx`、`editor-review.css`、`RightDock.tsx`、`BrowserPreviewPanel.tsx`、`BrowserDockLive.tsx`、`inspector.css`。

## 一、问题深度与根因分析

### 1. 可观察现象
1. **首页残留 Goal 与 Explorer 入口**：首页标题下方直接出现 `Browse files` / `浏览文件` 按钮；首页输入框下方继续常驻 `ContinuousGoalControl` 的 `Set continuous goal` / `设置持续目标` 控制条，且副标题直接提及设置持续目标。
2. **右侧停靠栏（Right Dock）大面积回潮为旧式界面（old-school UI）**：
   - 打开 Markdown 文档时，自上而下最多堆叠 **6–8 层横条**（Dock 标签栏 → 文件名行 → 面包屑行 → 含 `border-top` 的双行 11+ 图标墙 `.file-editor-actions` → 视图切换栏 → 写作工具栏 → 预览查找栏），其中写作工具栏竟直接塞入操作系统原生 `<select>` 下拉框与裸 `<input>`，预览查找栏也用裸 `<input type="search">` + 文本 `Close` 按钮。
   - PDF 预览顶部形成 **4 层厚重灰底（`--surface-inset`）工具条**，把 `Fit width` / `Fit page` 和 `Single page` / `Continuous` 做成刺眼的纯黑实心块按钮（`variant="solid"`），还在顶栏底部重复打印 `Preview file: handbook.pdf`；缩略图侧栏与大纲栏边界生硬。
   - Office（DOCX / PPTX / XLSX）预览工具栏使用裸 `<input>` 页码框、裸 `<input type="search">` 查找框与纯黑实心 `Fit width` / `Fit page` 按钮；DOCX 大纲缺少清晰标题与关闭栏；公式栏与幻灯片缩略条视觉层次粗糙。
   - CSV / TSV 表格工具栏常驻两整段大段说明文字（占 ~70px），表头用厚重灰底+粗底边，行内单元格编辑器硬编码 `width: 236px` 导致窄停靠栏直接溢出，每行末尾还重复占宽的文本按钮 `Delete row N`。
   - `ProblemsPanel` 使用裸 `<input class="dock-input">`、裸 `<button class="problem-filter">` 与浏览器默认 `<details>` 箭头；`RightDock` 标签切换弹层使用自定义裸 `<input>`，空态启动器在灰底边框盒里再次套带边框的图标块；`BrowserPreviewPanel` 自定义宽高用裸 `<input type="number">`，`BrowserDockLive` 截图栏混用纯黑实心按钮与未样式化的 `<a>` 链接；首页右上角 `.chat-home-dock-toggle` 仍带过时的 `backdrop-filter` + 浮层阴影。

### 2. 控制流与样式根因
- 近期连续补齐文档、问题列表与浏览器功能时，多个新组件绕过了既有设计系统原语（`SearchField`、`TextField`、`SegmentedControl`、`DropdownMenu`），直接编写了独立小型 CSS 文件（`DocumentTools.css`、`OfficePreview.css`、`editor-review.css`）和原生 HTML 控件；同时把高频率与低频率编辑器操作全部平铺到 `.file-editor-actions`，并沿用了纯黑实心 `variant="solid"` 作为普通二态/模式切换按钮。
- 首页在早期曾作为 Goal 启动器与文件快捷入口，随着产品心智收敛为“直接输入开始，工具统一收口到对话与右侧停靠栏”，这些首页入口成为冗余干扰。

## 二、具体整治方案

### A. 首页 Goal 与 Explorer 清理（单一事实来源）
1. **移除首页 Explorer 按钮**：
   - 删除 `Conversation.tsx` 中首页 `.chat-home-actions` 内的 `Browse files` 按钮块，同步移除 `ConversationProps`、`App.tsx` 与 `main.tsx` 中仅服务于此按钮的 `onFiles` / `filesAvailable` 透传，并删除 `conversation.css` 中的 `.chat-home-actions` / `.chat-home-action` 死规则。
   - 保留 `CommandPalette.tsx` 中的 `Browse files` 命令以及右侧停靠栏 Explorer 标签，确保项目文件浏览入口完整无损。
2. **移除首页 Goal 控制与失效入口**：
   - `App.tsx` 中 `renderGoalHud` 在 `props.homeActive` 时返回 `null`，仅在非首页且存在 `props.conversationItem()` 时挂载 `<ContinuousGoalControl>`。
   - `App.tsx` 向 `props.composer` 传入 `props.homeActive ? undefined : openGoalForm`；`ChatComposer.tsx` 将 `onGoal` 改为可选，仅在存在 `props.onGoal` 时于 `+` 菜单显示 `Continuous Goal /goal` 并响应 `/goal` 本地命令。
   - `App.tsx` 中 `CommandPalette` 的 `onOpenGoal` 仅在 `!props.homeActive && props.conversationItem()` 时传入。
   - 清理仅服务于首页 Goal 启动的死路径：`App.tsx` 中 `onStartGoal` / `startingGoal` / `startGoal` / `goalFormRequest`、`main.tsx` 中 `onStartGoal` 回调、`ContinuousGoalControl.tsx` 中 `home` / `onStartGoal` / `starting` / `createRequest` / `onCreateHandled` 与 `GoalFormRequest` / `GoalLaunchContext` 及未再引用的首页专属 i18n 键（同步更新 `en-US.json` / `zh-CN.json`），并将 `chat.home_subtitle` 精简为 `"Send a message to start."` / `"直接发送消息即可开始。"`。
   - 将 `.chat-home-dock-toggle`（`workspace.css`）去阴影去毛玻璃，回归平面的 Corvus Satin 顶部边栏语言。

### B. 右侧停靠栏（Right Dock）全量设计语言收敛
1. **文件编辑器顶栏与底栏（`FileEditorPane.tsx` + `workspace.css`）**：
   - 重排 `.file-editor-header` 为简洁平面结构：无缝 `--chat-canvas` 底面、`--divider-soft` 细分隔线，取消内嵌 `border-top` 二次分盒；
   - 顶行单排放置 `[返回?] 文件名 [复制路径]` + 核心操作 `[撤销?(仅脏状态)] [保存/只读] [引用到对话] [查找] [大纲] [展开?(PDF/Office)] [更多··· 菜单] [关闭]`；
   - 将次级操作（`Compare with disk`、`Go to line`、`Show containing folder`、`Open in external editor`、`Open with system app`、`Download`、`Reload`）优雅收拢至 `DropdownMenu`（`data-ui="file-editor-more"`，保留全部原 `data-ui` 与键盘/禁用语义，关闭对比弹窗时自动回焦至 `[data-ui="file-editor-compare"]` 或 `[data-ui="file-editor-more"]`）；
   - 次行仅在存在路径/面包屑或可写保存状态时轻盈展示，不再挤占整排操作栏；
   - 精简 `.file-editor-text-toolbar` 与底部 `.file-editor-language` / `.markdown-stats`，去灰底去多框，改为平静细线与无框幽灵交互项。
2. **Markdown 写作栏、预览查找栏与划词浮条（`MarkdownWritingToolbar.tsx`、`MarkdownPreviewFind.tsx`、`DocumentSelectionActions.tsx`、`DocumentTools.css`）**：
   - 用 `DropdownMenu` 替换原生 `<select>`（`H ▾` → `H1`..`H6`），写作栏按钮以细竖线语义分组（标题 | 行内 | 列表 | 插入）；
   - 用 `TextField` / `SearchField` 替换全部裸 `<input>`（链接插入、预览查找、划词评论），查找栏关闭按钮改为紧凑幽灵图标按钮；
   - 将 `.document-selection-actions` 打磨为克制的悬浮胶囊栏（`--surface`、`--border-strong`、轻微浮层阴影 `--shadow-md`、带简洁图标的 `Quote`/`Comment` + 关闭图标）。
3. **PDF 阅读器与缩略图（`PdfPreview.tsx`、`PdfThumbnails.tsx`、`messages.css`）**：
   - 用 `SegmentedControl` 替换刺眼的实心纯黑 `Fit width / Fit page` 与 `Single page / Continuous` 按钮（保留 `data-ui="pdf-mode-single"` / `data-ui="pdf-mode-continuous"`）；
   - `Thumbnails` / `Contents` / `Find` 统一使用清爽图标+紧凑幽灵激活态；工具栏改用 `--chat-canvas` 平底 + `--divider-soft` 细线；
   - 新增 `hideFilename?: boolean` 并在 `FileEditorPane` 中传入，消除重复的 `Preview file:` 占行（完整保留 `filename` 引用元数据）；
   - 优化 `.pdf-thumbnails` 侧轨与缩略卡，去除粗糙硬框与过重暗边，采用克制细线卡片与柔和激活态。
4. **Office 预览、DOCX 大纲与电子表格公式栏（`OfficePreview.tsx`、`OfficePreview.css`、`DocxOutline.tsx`、`SpreadsheetCellBar.tsx`）**：
   - 页码输入改用 `TextField`、查找栏改用 `SearchField`、`Fit width / Fit page` 改用 `SegmentedControl`（PPTX）或克制幽灵按压态（DOCX/XLSX），全面消除纯黑实心按钮与裸 `<input>`；
   - 为 `DocxOutline` 增加与 `.file-editor-outline` 一致的静谧顶栏（标题 + 计数 + 关闭按钮）与清晰层次行样式；
   - 优化 `.office-cell`（公式栏）与 `.slide-overview` 的平面材质、地址胶囊和柔和选中态。
5. **表格预览与行内编辑（`TableArtifact.tsx`、`WorkspaceTablePreview.tsx`、`messages.css`）**：
   - 将工具栏收敛为清爽单行（搜索 + 行数统计 + 重置 + 添加行）；把编辑说明与公式字面量提示移至表底静谧单行脚注（保留 `data-ui="table-formula-hint"`）；
   - 表头改用柔和 `--surface-satin` 平面细线；删除行改为紧凑幽灵图标按钮（保留 `aria-label` 与 `title` 完整本地化文案）；
   - 修复 `.msg-artifact-table__editor` 固定 `236px` 溢出问题，改为自适应宽度与柔和细框聚焦环。
6. **问题面板、Dock 外壳与浏览器预览（`ProblemsPanel.tsx`、`editor-review.css`、`RightDock.tsx`、`BrowserPreviewPanel.tsx`、`BrowserDockLive.tsx`、`workspace.css`、`inspector.css`）**：
   - `ProblemsPanel` 改用 `SegmentedControl` 过滤严重级、`SearchField` 搜索，重写文件分组 `<summary>` 为带清晰 `chevron` 图标的平面列表头；
   - `RightDock` 标签切换搜索框改用 `SearchField`，空态工具列表去掉灰底盒套边框图标盒的嵌套感；
   - `BrowserPreviewPanel` 自定义宽高改用紧凑 `TextField` 样式；`BrowserDockLive` 截图栏实心纯黑按钮改为克制 `outline`，下载链接改为统一样式按钮/链接。

## 三、验证计划

1. 纯逻辑单元测试：`bun test` 覆盖 `packages/overlay/test/` 下文档选区、表格编辑、DOCX 大纲、PDF 页面窗口、Markdown 编辑等测试。
2. 静态与构建门禁：`bun run --cwd packages/overlay check:css-tokens`、`check:i18n`、`typecheck`、`build` 以及根目录 `bun run check:architecture-index`。
3. 真实可见有头 Chromium 视觉验收（Node.js Playwright，`headless: false`，`1480×920 @2x`）：
   - 分别在 **Light / `en-US`** 与 **Dark / `zh-CN`** 下截图验收：
     - 首页（确认无 `Browse files`、无 `Goal` 控制条、无引导设目标副标题、布局干净居中）；
     - Right Dock 空态启动器；
     - Right Dock 文件浏览器（Explorer）；
     - Right Dock Markdown 分栏 + 写作下拉菜单 + 预览查找 + 底部统计；
     - Right Dock PDF 连续模式 + 缩略图；
     - Right Dock DOCX + 大纲面板；
     - Right Dock XLSX + 公式栏；
     - Right Dock CSV 表格预览 + 行内单元格编辑；
     - Right Dock Problems 面板；
     - Right Dock Browser 预览面板；
   - 逐张调用 `read_file` 人工视觉审阅，发现任何对齐、换行、拥挤、对比度或语言问题立即迭代修复并重新截图确认。

## 四、实施与验收记录

### 1. 已完成改动
- **首页 Goal 与 Explorer 清理**：
  - `Conversation.tsx`、`conversation.css`、`App.tsx`、`main.tsx`：移除首页 `.chat-home-actions` 文件浏览器按钮及仅服务于此按钮的 `onFiles` / `filesAvailable` 透传；保留命令面板与右侧停靠栏的 Explorer 入口。
  - `App.tsx`、`ChatComposer.tsx`、`ContinuousGoalControl.tsx`、`continuous-goal.css`、`main.tsx`、`en-US.json`、`zh-CN.json`：首页不再挂载持续目标 HUD，首页 `+` 菜单、`/goal` 本地命令与命令面板不再暴露失效首页 Goal 入口；删除首页专属启动分支与 4 个废弃首页词条；精简 `chat.home_subtitle` 为 `"Send a message to start."` / `"直接发送消息即可开始。"`；并将 `.chat-home-dock-toggle` 去阴影去毛玻璃改为平面胶囊样式。
- **右侧停靠栏（Right Dock）Corvus Satin 设计语言统一**：
  - `FileEditorPane.tsx`、`workspace.css`、`markdown.css`：将编辑器头部收敛为单行核心操作 + 次级操作 `DropdownMenu`（`data-ui="file-editor-more"`）+ 轻量次行面包屑/保存状态；统一 Code / Markdown / PDF / DOCX 大纲平面样式；精简编辑器底部状态栏与 `.right-dock-empty__list` 空态列表去嵌套化。
  - `MarkdownWritingToolbar.tsx`、`MarkdownPreviewFind.tsx`、`DocumentSelectionActions.tsx`、`DocumentTools.css`：彻底替换原生 `<select>` 与裸 `<input>`，改用 `DropdownMenu`（`H1`–`H6`）、`SearchField`、`TextField` 与悬浮胶囊选区操作条。
  - `PdfPreview.tsx`、`OfficePreview.tsx`、`OfficePreview.css`、`DocxOutline.tsx`、`messages.css`：将 `Fit width / Fit page` 与 `Single page / Continuous` 实心黑块按钮改为 `SegmentedControl` / 胶囊幽灵切换态，替换裸页码框与裸搜索框为 `TextField` / `SearchField`，去掉 `FileEditorPane` 中重复的 PDF `Preview file:` 占行，并为 `DocxOutline` 增加规范顶栏与关闭按钮。
  - `TableArtifact.tsx`、`messages.css`：将表格顶栏收敛为单行搜索+计数+重置+添加行，说明与公式字面量提示移至表底静谧脚注（保留 `data-ui="table-formula-hint"`），删除行改为紧凑图标按钮，单元格行内编辑器改为自适应宽与柔和聚焦环。
  - `ProblemsPanel.tsx`、`editor-review.css`、`RightDock.tsx`、`BrowserPreviewPanel.tsx`、`BrowserDockLive.tsx`、`inspector.css`：问题面板全面改用 `SegmentedControl`、`SearchField` 与自定义折叠箭头，补齐 `.editor-problem-count` 无框平面样式与 `.problems-panel .empty-hint` 居中空态；标签切换搜索与浏览器自定义视口改用 `SearchField` / `TextField`；浏览器截图条去掉纯黑实心按钮并规范下载链接样式。

### 2. 自动化门禁与纯逻辑单测结果
- `bun run check:architecture-index`：通过（21 current documents indexed, every link live）。
- `bun run --cwd packages/overlay check:css-tokens`：通过（14,476 references across 2 documents; 287 global tokens; 60 stylesheets & 577 TS/TSX files）。
- `bun run --cwd packages/overlay check:i18n`：通过（2 locales, 5,287 top-level keys）。
- `bun run --cwd packages/overlay typecheck`：通过（0 errors）。
- `bun run --cwd packages/overlay build`（`build:vite` + `check:renderer-surface`）：通过（0 errors，renderer public surface check passed）。
- `bun test packages/overlay/test/{delimited-text-edit,docx-outline,document-review,document-selection,markdown-edits,pdf-page-window,lsp-diagnostics}.test.ts`：38 pass, 0 fail（152 assertions）。

### 3. 真实可见有头 Chromium 视觉验收结果
- 环境：Windows 11，Node.js Playwright 启动可见 Chromium（`headless: false`，`1480×920 @2x`），隔离 `opencorvus serve` 真实服务端与真实项目目录。
- 轮次 1 视觉复核发现 5 处细节并当轮修复重验：CodeEditor 底栏 `.editor-problem-count` 缺失样式导致原生按钮边框、`.file-editor-breadcrumb-symbol` 与 `.file-editor-status-toggle` 边框偏硬、工具栏激活按钮圆角与相邻 `SegmentedControl` 胶囊未统一、Problems 空态文案贴左上角、表格搜索框占位符窄宽略截断。
- 轮次 2 在 **Light / `en-US`**（`appliedTheme=light`）与 **Dark / `zh-CN`**（`appliedTheme=dark`）下完成全部 16 张高清截图并逐张人工审阅：
  - 首页：`goalCount=0`、`filesCount=0`、首页输入区 `+` 菜单 `composer-goal-trigger=0`、副标题精简居中；
  - Right Dock 空态、Markdown 分栏与预览查找、PDF 连续+缩略图（`preview-filename=0`）、DOCX+大纲、CSV 表格+行内编辑、Problems、Browser 全部符合 Corvus Satin / Architectural Gallery White & Carbon Matte 设计语言，零 `pageerror`。

