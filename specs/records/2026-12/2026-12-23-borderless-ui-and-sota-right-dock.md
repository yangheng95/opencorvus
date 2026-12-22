# 全界面冗余边线治理与右侧停靠栏（Right Dock）SOTA 功能区布局重构方案

- **日期**：2026-12-23
- **范围**：`packages/overlay/src/styles/**`、`packages/overlay/src/components/**`、`specs/**`
- **目标**：显著减少用户界面（User Interface，UI）中不必要的边线、外框和重复分隔线（覆盖主窗口/浮翼外壳、按钮、分段控件、输入框、选择器、键帽、气泡、弹窗、卡片与设置面），并重点参考当前桌面端人工智能工作台前沿设计（State of the Art，SOTA，如 Cursor、Linear、Zed、Raycast、Codex Desktop）重构右侧停靠栏（Right Dock）的顶栏、空态启动台、分屏结构及各子面板（Terminal、Explorer、Search、Browser、Problems、Review、File Editor、RSI Right Dock）的功能区按钮与工具栏布局。

---

## Recall

- **用户原始要求**：
  > 减少UI中不必要的边线，包括窗口和按钮等等，特别是右侧dock。右侧dock的功能区按钮等布局要参考sota设计
- **核心验收指标**：
  1. **窗口与主壳层去冗余边线**：主对话画布（`.conversation-workspace`）、右侧停靠栏（`.right-dock`）、自进化右侧停靠栏（`.rsi-dock`）与设置主画布（`.config-content`）依托 `--chrome` 与 `--chat-canvas` 的明度层级自然界定，消除多余 `1px` 外框线；首页右上角停靠栏开关（`.chat-home-dock-toggle`）与左下角发现气泡（`.discovery-bubble-pill`）消除多余外环框线。
  2. **控件原语去冗余边线**：
     - 次级按钮（`Button[data-variant="outline"]`）从硬框线改为无框线色调填充（tonal fill）；幽灵/图标按钮激活态统一使用色调高亮，禁止绘制孤立圆框或方框。
     - 分段控件（`SegmentedControl`）消除“外框 + 选中项内框”双层边线，改为无框色调轨道 + 无框浮起滑块。
     - 输入框与下拉选择器（`TextField` / `SearchField` / `SelectControl`）静态改为无框色调内凹底（`--surface-inset` + 透明边框），仅在悬停与聚焦时显露清晰边界/焦点环。
     - 快捷键标签（`<kbd>`）去除硬边框，统一为克制的单色等宽提示或无框色调胶囊。
  3. **右侧停靠栏（Right Dock）SOTA 功能区布局**：
     - **顶栏标签带与功能区**：激活标签改为无框色调胶囊；右侧功能按钮按“标签管理（溢出切换、`+` 添加、批量保存）”与“视口布局（分屏、展开、关闭）”分组排列，激活状态统一无框色调高亮（消除分屏按钮激活时的孤立外框圆环）。
     - **空态启动台**：去除 3 个分组的大方框、图标方框、键帽边框与右侧箭头；顶部提供无框色调快速打开命令栏（`Quick open file · Ctrl+P`），主工作区工具（Explorer / Search / Terminal）以 3 列无框色调瓷砖呈现，检视与任务上下文工具以轻量无框行呈现。
     - **终端（Terminal）工具栏**：去除 `--chrome` 灰色条带与 11 按钮双行图标墙；改为与画布一体的单行精简功能栏（左侧状态点 + 无框 Shell 配置选择器 + 路径；右侧 6 个高频操作 `New / Split / Run / Recent commands / Search / Quote` + 统一 `··· More` 菜单收纳 `Copy / Rename / Font size / Clear / Restart`）。
     - **文件树（Explorer）**：将 3 行项目头压缩为单行紧凑标题行并将高频树操作（仅变更、定位当前文件、全部折叠、刷新、`+ New`）置入该行采用无框幽灵/色调按钮，搜索框独占整行且无底边线；移除底部常驻双行带边线快捷键说明条。
     - **全局搜索（Search）**：去除 `--chrome` 灰底头部与结果分组外框卡片，搜索选项切换（`Aa` / `ab` / `.*` / `AB` / 筛选 / 仅打开文件）改用无框色调按压态。
     - **浏览器（Browser）、问题（Problems）、变更审阅（Review）、分屏与文件编辑器**：统一无框色调分段控件、无框地址/搜索输入、无框快捷芯片与极细 `1px` 隐形热区分屏拖条（替换 6px 实心灰条）。
  4. **静态与视觉验收**：`check:css-tokens`、`check:i18n`、`typecheck`、`build`、`check:architecture-index` 与关联纯逻辑单元测试全部通过；使用 Node.js Playwright 有头可见浏览器（`headless: false`）在浅色英文（`light / en-US`）与深色中文（`dark / zh-CN`）双主题双语言下真实交互截图并逐张人工目视复核。
- **硬约束**：
  - 遵循仓库设计令牌政策（`packages/overlay/script/check-css-token-usage.ts` 与 `css-token-policy.ts`：严禁裸颜色/裸字号/裸间距/明暗令牌不对称，WCAG 对比度 ≥ `4.69:1`）。
  - 单一事实源：直接改造现有原语与组件，不保留旧样式旁路、兼容层或双实现。
  - 全量支持中英文国际化（i18n）；禁止新增、修改或运行任何 UI 自动化测试。
  - 保留共享工作区既有的无关改动（`packages/overlay/src/components/right-dock/controller.ts`、`packages/overlay/src/styles/surfaces/inspector.06-terminal.css` 中的 `@container terminal-pane (width < 480px)` 既有变更、`specs/records/2026-12/README.md` 顶部既有 Round 19 条目），提交时仅包含本任务差异。
- **已读核心资料与全仓搜索结论**：
  - 令牌与政策：`packages/overlay/src/styles/tokens/design-language.css`、`cascade/{base,light,dark}.css`、`packages/overlay/script/check-css-token-usage.ts`、`css-token-policy.ts`。
  - 原语样式：`packages/overlay/src/styles/primitives/{button,panel,tabs,segmented-control,text-field,select-control,dropdown-menu,popover,badge,action-tile,disclosure,feedback,section}.css`。
  - 壳层与右侧停靠栏：`workspace.01-foundation.css`–`workspace.08-split-controls.css`、`inspector.{01,02,03,05.01,05.02,06,07}.css`、`changes.css`、`editor-review.css`、`conn-banner.css`、`composer.01-input.css`、`dialog.css`、`cmdk.css`、`card.01-tokens-root.css`、`messages.06-artifact-shell.css`、`floating-status-hud.01-dock.css`、`settings.{01,06,09,11,12}.css`、`usage.css`。
  - 组件源码：`right-dock/{model,views,views.strip,views.add,views.overflow,views.body,views.context}.ts(x)`、`terminal/views.tsx`、`FileExplorerPanel.tsx`、`WorkspaceSearchPanel.tsx`、`BrowserPreviewPanel.tsx`、`ProblemsPanel.tsx`、`ChangesPanel.tsx`、`FileEditorPane.header.tsx`、`RsiRightDock.tsx`、`ProviderDiscoveryBanner.tsx`。
  - 基准实景截图：已通过独立环境 `OPENCORVUS_HOME` 启动服务并以 Node.js Playwright 采集 11 张基线截图（Home、Dock Empty、Explorer、Add Menu、Search、Terminal、Review、Browser、Problems、Split View、Settings）完成逐项诊断。
  - 单测检索：`packages/overlay/test/` 下无断言 DOM/CSS 边线的 UI 自动化测试；存在 `wave56-css-token-policy.test.ts`、`right-dock-*.test.ts`、`terminal-*.test.ts` 等纯逻辑单测。

---

## 一、问题深度与影响面分析

### 1.1 可观察现象（基于 11 张基线截图与样式统计）
1. **壳层“双信号冗余”**：外框背景 `--chrome` 与浮翼画布 `--chat-canvas` 已具备清晰明度差与圆角，但 `.conversation-workspace`、`.right-dock`、`.rsi-dock`、`.config-content` 仍全部额外描 `1px solid var(--border)`，在主画布与右侧停靠栏之间制造多层平行垂直线。
2. **控件“框中套框”**：
   - `SegmentedControl` 同时绘制外容器 `1px` 边框与激活态 `inset 0 0 0 1px` 边框，在 Review、Browser、Problems 顶部形成明显双线方盒。
   - `Button[data-variant="outline"]` 在 Explorer 工具栏（5 个按钮全部带外框）、Problems（`Send errors to chat`）、Right Dock 分屏激活按钮与空态 `Quick open file` 上制造大量零散方框和圆环。
   - `TextField` / `SearchField` / `SelectControl` 静态均带 `1px` 边框，与外侧带底线的工具栏叠加产生网格噪点。
3. **右侧停靠栏功能区信息架构老化与条带堆叠**：
   - **Terminal**：顶栏标签条 + 灰底 `--chrome` 头部 + 11 个图标按钮在窄宽下折成 2 行，与分屏头叠加时甚至出现 5 层条带。
   - **Explorer**：3 行项目标题块 + 全边框工具栏 + 底部常驻双行带边框快捷键提示条，有效文件树视口被上下压缩逾 100px。
   - **Empty Launcher**：3 个带外框的大卡片包裹带方框图标、带边框 `<kbd>` 和右侧箭头的列表，像设置表单而非现代工作台工具启动器。
   - **Split View**：6px 实心灰色分屏分隔条与灰底分屏头打断画布连续性。

### 1.2 控制流与样式层根因
- 历史多轮迭代（2026-12-12 单色重构、2026-12-18/19/20 右侧栏功能扩展）遵循“每新增一个区域或按钮就套 `border: var(--oc-border-width) solid var(--border)` 或 `variant="outline"`”的局部累加模式，缺少全局“色调分层优先于描边”的原语收敛。
- 右侧停靠栏各子面板在持续新增能力（脚本运行、命令历史、字号缩放、分屏、引用、搜索、重启等）时直接向工具栏平铺按钮，未执行“高频主动作 + 溢出菜单（`More`）”的功能分层。

### 1.3 影响面、公共契约与风险评估
- **影响面**：
  - 原语层变更（`button.css`、`segmented-control.css`、`text-field.css`、`select-control.css`、`feedback.css`）会全局惠及首页、对话、右侧停靠栏、弹窗、命令面板与设置页。
  - 组件布局调整（`right-dock/views.tsx`、`views.body.tsx`、`terminal/views.tsx`、`FileExplorerPanel.tsx`、`WorkspaceSearchPanel.tsx`、`ProblemsPanel.tsx`、`ChangesPanel.tsx`、`BrowserPreviewPanel.tsx`、`FileEditorPane.header.tsx`）仅重组既有动作与变体，不破坏状态存储（`store/right-dock.ts`）、服务层或服务端 API 契约。
- **不适用项排除**：不涉及后端协议、数据库 schema、权限引擎或 AI 运行时逻辑。
- **主要风险与缓解**：
  1. *去边线后浅色/深色对比度或可点击辨识度下降*：通过明度阶梯（`--chrome` -> `--chat-canvas` -> `--surface-inset` / `--subtle-2` -> `--subtle-3`）与清晰的 `:hover` / `:focus-visible` 状态保证辨识度，并以 `check:css-tokens` 与双主题真实截图核验。
  2. *隐藏于 `More` 菜单的终端能力可达性*：保留高频 6 项在主条（`New / Split / Run / Recent commands / Search / Quote`），并将次高频项（`Copy / Rename / Font +/-/Reset / Clear / Restart`）以分组清晰的图标 + 快捷键菜单收纳于 `··· More` 中，保留全部原有快捷键与 `data-ui` 标识。
  3. *共享工作区脏文件冲突*：严格隔离本任务改动，不修改 `controller.ts`，对共同触及的 `inspector.06-terminal.css` 与 `specs/records/2026-12/README.md` 保留既有未暂存内容并在提交阶段做精确分块暂存。

---

## 二、详细设计方案

### 2.1 全站原语与壳层去边线策略
1. **壳层与浮翼**：
   - `.conversation-workspace`、`.right-dock`、`.rsi-dock`、`.config-content`：`border: 0`，依托 `--chrome` 与 `--chat-canvas` 对比 + 轻柔 `--shadow-canvas` 定义空间边界。
   - `.chat-home-dock-toggle`：去边框去底框，呈现为无框浮停图标组。
   - `.discovery-bubble-pill`：去 `border-strong` 硬外框，改为 `--surface-satin` + `--shadow-md` 轻浮胶囊；弹层内 `.discovery-banner__row` 改用无框色调行悬停。
   - `.chat-input` 与 `.side-chat-composer`：弱化静态边框为 `--divider-soft`（聚焦态平滑过渡到 `--border-hover`），保持输入主焦点的克制与高级感。
   - `.dialog-header` / `.dialog-actions`：去除冗余内部分隔线；`.cmdk-item-shortcut` / `.cmdk-hint-key` / `.titlebar-menubar-item-meta` 去除键帽边框。
2. **控件原语**：
   - `primitives/button.css`：`[data-variant="outline"]` 转为无框色调填充（中性 `--subtle-2` / 悬停 `--subtle-3`；强调 `--accent-dim`；危险 `--bad-dim`；`border: 0`），保留 `:focus-visible` 焦点环。
   - `primitives/segmented-control.css`：外轨 `background: var(--subtle-2); border: 0`，激活态 `background: var(--surface)`（深色用 `--surface-pill-active`）且无内描边。
   - `primitives/text-field.css` & `primitives/select-control.css`：静态 `background: var(--surface-inset); border-color: transparent`，悬停显现 `--border`，聚焦显现 `--border-hover` 与 `--accent-ring`。
   - `primitives/feedback.css`、`primitives/badge.css`、`primitives/action-tile.css`、`primitives/panel.css`：消除非必要的强外框，以语义柔和色调背景（`--info-dim` / `--good-dim` / `--warn-dim` / `--bad-dim` / `--subtle-1`）表达边界。
3. **卡片、消息产物、HUD 与设置面**：
   - 设置页（`settings.01`、`settings.06`、`settings.09`、`settings.11`、`settings.12`、`usage.css`）：去除 `.s-section-head` 下边线；将分组体与 Provider 列表、主题卡、用量卡、RSI 状态卡改为无框色调表面（选中态才显示清晰聚焦边线）。
   - 对话消息卡片与产物壳（`card.01-tokens-root.css`、`messages.06-artifact-shell.css`、`floating-status-hud.01-dock.css`）：收敛重边框为色调表面或极细 `--divider-soft`。

### 2.2 右侧停靠栏（Right Dock）SOTA 功能区架构
1. **顶栏（Header & Tab Strip）**：
   - 顶栏底边线收敛为极柔 `--divider-soft`；激活标签 `.right-dock-tab[data-selected]` 去边框改用色调胶囊（`--surface-pill-active`）。
   - 右侧控制区按功能分组：`[溢出切换] [+] [批量保存]` | 极细竖向间距分隔 | `[分屏] [展开] [关闭]`。
   - 分屏按钮 `right-dock-split-toggle` 统一改为 `variant="ghost"`，激活态通过 `[aria-pressed="true"]` 呈现无框色调底色，与展开按钮一致。
   - 批量保存按钮改为紧凑色调强调胶囊。
2. **空态启动台（Empty Launcher）**：
   - 顶部 `Quick open file` 改为全宽无框色调搜索条形态（`--surface-inset`，无边框，`Ctrl+P` 静默等宽文本）。
   - 移除 3 个分组盒边框、图标框边框、`<kbd>` 边框与行尾箭头。
   - `workspace` 分组（Explorer / Search / Terminal）以 3 列无框色调瓷砖网格呈现（窄宽自动折叠），`inspect` 与 `task` 分组以轻量紧凑无框行呈现。
3. **分屏控件（Split View）**：
   - `.right-dock-split-resizer` 改用 1px `--divider-soft` 细线 + 宽隐形拖拽热区，消除 6px 实心灰条。
   - `.right-dock-split-header` 采用与画布一致的 `--chat-canvas`，消除灰带割裂感。
4. **各子面板功能区重构**：
   - **Terminal**：工具栏底色改 `--chat-canvas`，单行布局永不折行；左侧状态点 + 无框 Shell 选择器 + 路径；右侧 6 个主动作（`New`、`Split`、`Run`、`Recent commands`、`Search`、`Quote`）+ 1 个 `··· More` 菜单（`Copy`、`Rename`、`Font + / - / Reset`、`Clear`、`Restart`）。终端内搜索条 `Aa` / `.*` 改无框色调按压态。
   - **Explorer**：顶部单行项目头（左侧项目名，悬停显示完整路径；右侧无框幽灵/色调操作组：`Changed only`、`Locate active`、`Collapse all`、`Refresh`、`+ New`）；下方全宽无框色调 `SearchField`；移除底部常驻双行带边线快捷键提示栏。
   - **Workspace Search**：头部改为 `--chat-canvas`；`Aa` / `ab` / `.*` / `AB` / 筛选 / 仅打开编辑器改无框色调切换；搜索结果文件组去外框改清爽色调头 + 留白分组。
   - **Browser**：精简无框色调模式切换与弧形风格无框地址栏胶囊；快捷网址芯片、缩放条与空态图标去边框。
   - **Problems & Review**：统一无框色调分段控件、搜索框、分支切换胶囊与操作按钮（`Send errors`、`Commit`）。
   - **File Editor & RSI Dock**：去面包屑符号框、状态切换框、文档/PDF/Office 工具条激活框与 RSI 图标框。

---

## 三、验证计划

1. **静态与构建检查**：
   - `bun run --cwd packages/overlay check:css-tokens`
   - `bun run --cwd packages/overlay check:i18n`
   - `bun run --cwd packages/overlay typecheck`
   - `bun run --cwd packages/overlay build`
   - `bun run check:architecture-index`
2. **聚焦纯逻辑单元测试**：
   - `bun run --cwd packages/overlay test:unit test/wave56-css-token-policy.test.ts test/right-dock-store.test.ts test/right-dock-artifact.test.ts test/right-dock-chat-bridge.test.ts test/right-dock-persistence.test.ts test/terminal-panel-scripts.test.ts`
3. **真实可见 GUI 视觉验收（Node.js Playwright，`headless: false`，`1480×920 @2x`）**：
   - 启动隔离 `OPENCORVUS_HOME` 服务，挂载包含示例源码、Markdown 与 Git 未提交变更的临时测试仓库。
   - 分别在 **Light / `en-US`** 与 **Dark / `zh-CN`** 下真实交互并截图复核：Home、Chat、Right Dock Empty、Explorer、File Editor、Search（含命中结果）、Terminal（含 `··· More` 展开）、Review（Git Diff）、Browser、Problems、Split View、RSI Dock、Settings。
   - 逐张人工检视截图，如发现任何残余硬边线、对比度不足、截断或对齐缺陷，立即修复并重新构建复拍直至达标。

---

## 四、实施与验收记录

### 4.1 实际改动摘要
1. **控件原语与全界面冗余边线治理**：
   - 控件原语：`packages/overlay/src/styles/primitives/{button,segmented-control,text-field,select-control,feedback}.css`（次级按钮 `outline` 转无框色调填充；分段控件去外框与内激活描边；输入与选择器静态无框色调内凹底、悬停显露 `--border`、聚焦显露 `--border-hover` + `--oc-control-focus-shadow`；反馈横幅与诊断块去边框）。
   - 主壳层、命令面板、弹窗、气泡与对话表面：`workspace.01-foundation.css`、`composer.01-input.css`、`composer.02-mentions-toolbar.css`、`conn-banner.css`、`titlebar.css`、`dialog.css`、`cmdk.css`、`floating-status-hud.01-dock.css`、`conversation.04-chat-header.css`、`card.01-tokens-root.css`、`messages.06-artifact-shell.css`、`side-chat.css`。
   - 设置与用量面：`settings.01-primitives.css`、`settings.06-navigation-layout.css`、`settings.09-providers.css`、`settings.11-appearance-market.css`、`settings.12-self-evolution.css`、`usage.css`。
2. **右侧停靠栏（Right Dock）SOTA 功能区布局重构**：
   - 组件重组：`packages/overlay/src/components/right-dock/{views.tsx,views.body.tsx}`（顶栏分组控制与极细分隔、分屏切换统一无框幽灵按压态；空态启动台无框命令栏 + 3 列工作区瓷砖 + 无框紧凑行）、`terminal/views.tsx`（单行 6 主动作 + `··· More` 分组溢出菜单，保留全部功能与快捷键）、`FileExplorerPanel.tsx`（单行紧凑项目头 + 无框树操作 + 全宽无框搜索，移除底部双行快捷键常驻条）、`WorkspaceSearchPanel.tsx` & `BrowserPreviewPanel.tsx`（选项切换统一无框色调按压态）。
   - 右侧栏与子面板样式：`workspace.{02-editor-shell,03-editor-layout,04-dock-foundation,05-dock-tabs,06-overflow-launcher,08-split-controls}.css`、`inspector.{02-browser-preview,03-explorer-requests,04-collaboration,05.01-browser,05.02-devtools,06-terminal,07-search-terminal}.css`、`changes.css`、`editor-review.css`、`DocumentTools.css`、`OfficePreview.css`。

### 4.2 静态检查、构建与纯逻辑单元测试证据
- `bun run --cwd packages/overlay check:css-tokens`：通过（`13782` 处令牌引用、`287` 个无环全局令牌、`116` 份样式表与 `790` 份 TS/TSX 文件全部合规，暗/亮色 WCAG 对比度均 ≥ `4.69:1`）。
- `bun run --cwd packages/overlay check:i18n`：通过（`2` 套语言包、`5380` 个顶层键一致）。
- `bun run --cwd packages/overlay typecheck`：通过（0 错误）。
- `bun run --cwd packages/overlay build`（`build:vite` + `check:renderer-surface`）：通过。
- `bun test packages/overlay/test/{wave56-css-token-policy,right-dock-store,right-dock-artifact,right-dock-chat-bridge,right-dock-persistence,terminal-panel-scripts}.test.ts`：**44 pass, 0 fail**（165 次断言）。
- `bun run check:architecture-index`：通过（架构索引与月度记录目录一致）。

### 4.3 真实可见 GUI 双主题双语言视觉验收与打磨回环
- 使用隔离 `OPENCORVUS_HOME` 启动本地 `opencorvus serve`（挂载含源码、Markdown 与 Git 未提交变更的示例仓库），通过 Node.js Playwright 有头可见浏览器（`headless: false`，`1480×920 @2x`）在 **Light / `en-US`** 与 **Dark / `zh-CN`** 下完成 36 张全场景交互截图并逐张人工目视复核（覆盖 Home、Right Dock Empty、Explorer、Markdown/Code File Editor、Add Menu、Workspace Search、Terminal 主条与 `··· More` 菜单、Review Git Diff、Browser、Problems、Split View、Command Palette、RSI Dock、Settings General / Appearance / Providers）。
- **首轮目视发现与二轮打磨闭环**：
  1. 首轮发现命令面板（`Ctrl+K`）打开自动聚焦时 `.cmdk-control:focus-within` 在顶栏底部绘制了过重的强调横线与光晕；移除该重描边并保留 `--divider-soft` 极细分隔与高对比度模式回退。
  2. 首轮发现自动聚焦搜索框（设置侧栏搜索与工作区搜索）聚焦边线偏粗；将 `text-field.css` 聚焦边线收敛为 `var(--border-hover)`（保留 `--oc-control-focus-shadow` 清晰键盘焦点环），并同步去除 `.composer-reference-context` 残余边框。
  3. 重新执行全部静态检查、构建与单测后重启服务复拍 Light / Dark 对比图（含等待 Git Diff 完整渲染后的审阅面板），逐张人工目视确认命令面板、搜索框与审阅 diff 列表在浅色英文与深色中文下均无残余硬边线、无对比度或对齐瑕疵。
