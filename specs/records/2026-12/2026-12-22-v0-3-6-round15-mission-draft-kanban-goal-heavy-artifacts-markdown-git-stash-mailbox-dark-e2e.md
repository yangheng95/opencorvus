# `v0.3.6`（`2d8fe43e6`）第十五轮多步任务草稿与看板、持续目标、六大未测重型产物渲染器、Markdown 双栏编辑、Git 历史/储藏与收件箱深色回归端到端验证方案

## Recall

- **用户原始要求**：「再次进行一次测试」（第 15 轮深度端到端真实 OpenAI 与可见桌面端 GUI 验证）。
- **验证基线**：
  - 当前 `HEAD`：`2d8fe43e6`（已包含第 1–14 轮全部修复与验证记录，以及近期 `4d6246f59` Windows 锁目录重试与 `c06ccc45d` 跨平台安全/数据库作用域附件单测）。
- **验收指标**：
  1. 在完全隔离环境（独立 `OPENCORVUS_HOME` `gui-e2e-r15-home`、独立端口 `127.0.0.1:15863`、独立多提交 Git 仓库 `gui-e2e-r15-repo`、真实 `openai/gpt-6.1-sol` 模型）中，通过 Node.js Playwright 可见桌面窗口（`headless: false`，`1440×900` 与 `1024×768` 窄桌面复检）覆盖前 14 轮尚未实测的 6 大高风险交互链路。
  2. 全流程保持 **0 Console Error（控制台错误）、0 Page Error（页面未捕获异常）、0 预期外 HTTP（Hypertext Transfer Protocol，超文本传输协议）4xx/5xx 失败响应**。
  3. 逐张人工视觉复核全部关键节点可见桌面截图；若在多步任务草稿/看板、`ContinuousGoalControl`、六大未测交互产物渲染器（`diagram@1` / `dashboard@1` / `presentation@1` / `notebook@1` / `tree@1` / `map@1`）、`Markdown` 双栏写作/大纲/搜索、`DiffView` 分屏行内评论、`GitDrawers`（History / Stash）、`MailboxPanel`、`RsiRightDock` 或深色主题中发现任何缺陷，立即深挖根因、修复、补齐正向单测并重测。
  4. 验证完成后关闭隔离服务进程，回填实测证据、运行仓库治理检查，仅提交本轮变更并自动推送至 `origin/main`。
- **硬约束**：
  - 遵守 `AGENTS.md`：禁止 UI（User Interface，用户界面）自动化测试框架、禁止无头模式替代可见桌面视觉复核、禁止凭据进入日志/规格/提交、禁止 `--no-verify`/rebase/force push、禁止触碰宿主常驻服务。
  - 隔离真实 Provider 验收同步投影 `auth.json`（剥离 `refresh` 令牌）与 `models.json`，启动前分别验证 Provider 凭据可用、目标模型已投影和实际请求模型完全一致。
- **已读资料与全仓搜索结果**：
  - 已核对目标组件与契约：`InteractiveArtifactPart.tsx`、`DiagramArtifact.tsx`、`DashboardArtifact.tsx`、`PresentationArtifact.tsx`、`NotebookArtifact.tsx`、`TreeArtifact.tsx`、`MapArtifact.tsx`、`ContinuousGoalControl.tsx`、`MissionBoard.tsx`、`mission-card.tsx`、`MissionDraftEditDialog.tsx`、`MarkdownWritingToolbar.tsx`、`MarkdownOutline.tsx`、`GitDrawers.tsx`、`DiffView.rows.tsx`、`MailboxPanel.tsx`、`ConversationSearchDialog.tsx`。
- **委托记录**：无（未委托子代理）。

## 测试范围与 6 阶段计划

### 阶段 1：多步任务草稿全生命周期（`Save a draft` -> `MissionDraftEditDialog` 编辑 -> `Board` 看板视图 -> 删除确认）
- 进入 **`Tasks`** 视图点击 `+ Create Mission`，切换至 **`Save a draft`**（`manual` 模式，核验 `[data-ui="mission-create-title"]` 渲染），填写标题与描述并选定 `Code` 保存为草稿。
- 核验 `Backlog` 泳道出现新建草稿卡片；将布局从 `List` 切换为 **`Board`**（多列看板），视觉复核 5 列看板布局。
- 打开草稿编辑弹窗（`MissionDraftEditDialog`），修改标题并保存，核验看板卡片实时刷新；随后右键/操作菜单删除该草稿并经确认弹窗彻底清除。

### 阶段 2：`ContinuousGoalControl`（持续目标）+ `todowrite` 任务清单 + 6 类未实测重型产物渲染器 + `ConversationSearchDialog`（`Ctrl+F`）
- 在新会话底部 HUD 点击 **`Goal`**（`[data-ui="floating-status-hud-goal"]`）创建持续目标，核验底部 HUD 目标状态激活。
- 令真实 OpenAI 调用 `todowrite` 建立任务清单，并通过 `capability_search` 显露 `publish_interactive_artifact` 依次发布 6 类前 14 轮从未实测的交互产物：
  1. `diagram@1`（Mermaid 流程图）
  2. `dashboard@1`（多指标看板 + Vega 图表）
  3. `presentation@1`（3 页交互式演示文稿，实测翻页）
  4. `notebook@1`（Markdown + 代码 + 输出单元格笔记本）
  5. `tree@1`（交互式可折叠层级树）
  6. `map@1`（Leaflet/GeoJSON 地图与标记点）
- 逐一滚屏视觉复核全部 6 类产物与 `TodoListPart` 渲染（0 `.msg-artifact-render-error`、0 页面异常）。
- 触发对话内搜索（`ConversationSearchDialog` `Ctrl+F`）检索关键词并跳转定位，随后通过 `ContinuousGoalControl` 填写完成依据将持续目标标记完成。

### 阶段 3：Markdown 富文本双栏编辑与写作工具链（`docs/guide.md`）
- 在 `FileEditorPane` 打开含多级标题、GFM 表格、代码块、Mermaid 与公式的 `docs/guide.md`。
- 实测预览/分栏/源码视图切换、`MarkdownOutline` 大纲跳转、`MarkdownPreviewFind` 预览内查找及 `MarkdownWritingToolbar` 快捷排版 + `Ctrl+S` 落盘保存。

### 阶段 4：`DiffView` 分屏与行内评论回填对话 + `GitDrawers`（`History` 提交历史与 `Stash` 储藏/弹出）
- 修改 `src/metrics.ts`，在 `Review -> Git` 切换为 **`Split`** 分屏 diff，点击变更行 **`diff-line-comment-trigger`** 提交行内评论，核验结构化代码引用自动写入对话输入框。
- 展开 **`History`**（`[data-ui="git-log-section"]`）视觉复核多条提交记录；展开 **`Stash`**（`[data-ui="git-stash-section"]`）输入说明点击 **`Save`** 储藏工作树并核验 `git stash list` 与洁净工作树，再点击 **`Pop`** 经确认弹窗恢复修改。

### 阶段 5：`MailboxPanel` 收件箱 + `RsiRightDock` 自进化侧栏 + `ConversationArtifactInspector` / 项目交付物
- 打开顶部 **`Mailbox`** 收件箱面板并展开搜索栏，视觉复核空/列表态与零报错。
- 切换并视觉复核 **`RsiRightDock`** 自进化右侧面板与对话产物检查器/交付物列表。

### 阶段 6：`en-US` 深色主题（Dark）与窄桌面（`1024×768`）回归视觉复核
- 切换至 **`Dark`** 深色主题，复核六大重型交互产物、看板视图、Markdown 预览、Git 历史/储藏及 `1024×768` 窄桌面布局（`overflowX === 0`、0 控制台/页面/HTTP 报错）。

## 实测结果与修复记录

### 1. 环境与预检证据

- 隔离主目录：`scratch/gui-e2e-r15-home`（已同步投影隔离 `auth.json`（剥离 `refresh` 令牌）与 `models.json`，未写入凭据内容），独立服务端口 `http://127.0.0.1:15863`，独立多提交 Git 仓库 `scratch/gui-e2e-r15-repo`（包含 2 笔提交、`src/metrics.ts`、`src/metrics.test.ts`、富内容 `docs/guide.md` 与 `.opencorvus/opencorvus.jsonc`）。
- 启动前预检结果：`healthy: true`、`connected: true`、`hasModel: true`（`modelCount: 13`）、`configuredModel: "openai/gpt-6.1-sol"`、`permissionMode: "full_access"`。
- 全流程浏览器监控结果：**0 Console Error（控制台错误）、0 Page Error（页面未捕获异常）、0 预期外 HTTP（Hypertext Transfer Protocol，超文本传输协议）4xx/5xx 响应**，像素级视觉复核发现并根治 **2 处真实样式布局缺陷（Bug #51、Bug #52）**，重编前端并重启隔离服务实机截图复验全部通过，结束后已关闭隔离服务进程。

### 2. 六阶段逐项实测与视觉复核结论

| 阶段 | 验证链路 | 关键运行证据与视觉复核结论 | 结果 |
| --- | --- | --- | --- |
| 阶段 1 | 多步任务草稿全生命周期（`Save a draft` -> 5 列看板 `Board` -> `MissionDraftEditDialog` 编辑 -> 右键删除确认） | 1) 在 `MissionCreateDialog` 切换 `Save a draft`（`manual` 模式）成功显示 `[data-ui="mission-create-title"]`，选定 `Code` 保存草稿 `R15 Telemetry Draft Mission`（`r15-01-mission-draft-create-dialog.png`）；2) 切换 `Board` 布局（`data-layout="board"`）清晰渲染 5 列看板（`Backlog 1` / `Running 0` / `Attention 0` / `Review 0` / `Completed 0`）及草稿回执横幅（`r15-02-mission-board-kanban.png`）；3) 点击 `Edit request` 打开 `#missionDraftEditDialog` 修改请求文本保存生效（`draftEdited: true`，`r15-03-mission-draft-edit-dialog.png`）；4) 右键卡片触发 `[data-ui="mission-board-card-delete"]` 并经 `#btnAppDialogOk` 确认彻底删除（`draftDeleted: true`，`r15-04-mission-draft-deleted.png`）。 | 通过 |
| 阶段 2 | `ContinuousGoalControl`（持续目标）+ `todowrite` + 6 类此前未测重型交互产物渲染器 + `ConversationSearchDialog`（`Ctrl+F`） | 1) 通过项目行 `[data-ui="project-group-new-chat"]` 在 `gui-e2e-r15-repo` 建聊并自动加载 `GPT-6.1 Sol`，经底部 HUD `[data-ui="floating-status-hud-goal"]` 启动持续目标（`Active`，`r15-05-continuous-goal-active.png`），目标引擎自主执行并最终在交付后自动标记 `Complete` 附带完整产物 ID 证据（`r15-13-continuous-goal-completed.png`）；2) 实测并逐张视觉复核全部 6 类未测渲染器，均 **0 `.msg-artifact-render-error`**：`diagram@1`（Mermaid 流程图，`r15-06` 与修复后 `r15-fix52-diagram-fit-verified.png`）、`dashboard@1`（3 KPI 卡片 + Vega 柱图，`r15-07-artifact-dashboard.png`）、`presentation@1`（Reveal.js 3 页演示文稿且实测翻至 `2 / 3`，`r15-08-artifact-presentation-dark.png`、`r15-08b-artifact-presentation-slide2.png`）、`notebook@1`（Markdown + TypeScript 单元格与 stdout 输出，`r15-09-artifact-notebook.png`）、`tree@1`（5 节点可折叠层级树与属性，`r15-10-artifact-tree.png`）及 `map@1`（OpenFreeMap 在线太平洋地图双标记点，`r15-11-artifact-map.png`）；3) `Ctrl+F` 打开 `Find in conversation` 检索 `R15_ARTIFACTS_ALL_OK` 命中 `2 matching messages` 并点击跳转定位（`r15-12-conversation-search.png`）。 | 通过（修复 Bug #52 后复验通过） |
| 阶段 3 | Markdown 富文本双栏编辑、大纲与写作工具链（`docs/guide.md`） | `Ctrl+P` 打开 `docs/guide.md`：Preview 模式清晰渲染 GFM 表格与 `Contents` 大纲（`Words 108 · Characters 680 · ~1 min`，`r15-14-markdown-preview-outline.png`）；切换 `Split` 双栏同步显示 `Sync scrolling`、`MarkdownWritingToolbar` 快捷排版栏与实时预览，CodeMirror 追加文本并 `Ctrl+S` 落盘保存成功（`mdSaved: true`，字数实时更新为 `Words 116 · Characters 725`，`r15-15-markdown-split-toolbar.png`）。 | 通过 |
| 阶段 4 | `DiffView` 分屏与行内评论回填对话 + `GitDrawers`（`History` 与 `Stash`） | 修改 `src/metrics.ts` 并在 `Review -> Git` 切换为 **`Split`** 分屏 diff，点击 `[data-ui="diff-line-comment-trigger"]` 提交评论，结构化引用 `Review comment on src/metrics.ts:L11 (before): ...` 自动写入对话输入框（`r15-16-diff-split-inline-comment.png`）；展开 `History` 清晰展示 2 笔提交记录（`r15-17-git-history-drawer.png`）；展开 `Stash` 输入 `R15 WIP metrics` 点击 `Save stash` 生成 `stash@{0}`（`r15-18-git-stash-saved.png`），再点击 `Pop` 经确认弹窗恢复工作树并清空储藏列表（`stashPopped: true`）。 | 通过 |
| 阶段 5 | `MailboxPanel` 收件箱 + `RsiRightDock` 自进化侧栏 | 点击顶部 `[data-ui="mailbox-toggle"]` 打开收件箱并展开搜索栏（`Mailbox 0`，`r15-19-mailbox-panel.png`）；点击 `[data-ui="chat-header-rsi-dock-toggle"]` 打开项目级 `Evolution` 自进化右侧面板（`Global / This Project`、`Automatic evolution`，`r15-20-rsi-right-dock.png`），均零报错。 | 通过 |
| 阶段 6 | `en-US` 深色主题（Dark）与 `1024×768` 窄桌面视觉复核 | 切换至 `Dark` 深色主题，复核深色六大产物、多步任务看板、自进化侧栏及 `1024×768` 窄桌面布局（`theme: "dark"`, `lang: "en-US"`, `overflowX: 0`）；修复 Bug #51 后窄屏 `Tasks` 底部全局遥测栏完整居中无裁切（`r15-21`、`r15-22`、`r15-fix51-global-dock-narrow-1024.png`、`r15-fix52-diagram-fit-verified.png`）。 | 通过（修复 Bug #51 后复验通过） |

### 3. 本轮发现并根治的 2 处真实缺陷

1. **Bug #51（P2 视觉布局）：窄桌面非会话页底部 `.oc-global-dock` 遥测栏左右文字截断**
   - **可观察现象**：在 `1024×768` 窄桌面开启右侧 `Evolution` 面板并处于 `Tasks` 视图时，中间列宽收窄至约 `337px`，底部全局遥测胶囊 `.oc-global-dock` 向左右溢出被裁切（左侧 `3 turn` 与右侧 `3%` 被截断，`r15-23-dark-narrow-1024.png`）。
   - **根因**：`packages/overlay/src/styles/surfaces/floating-status-hud.01-dock.css` 仅为 `.oc-composer-dock` 配置了 `max-width: 100%`、`.oc-stat-pill { min-width: 0 }` 及 `@container` 窄容器断点；`.oc-global-dock-layer` 未声明 `container-type: inline-size`，`.oc-global-dock` 亦缺少 `max-width: 100%`、`overflow: hidden` 及窄屏折叠次要段（缓存命中率 / 吞吐速率）规则。
   - **修复**：在 [floating-status-hud.01-dock.css](../../../packages/overlay/src/styles/surfaces/floating-status-hud.01-dock.css) 为 `.oc-global-dock-layer` 增加 `container-type: inline-size`，为 `.oc-global-dock` 对齐 `max-width: 100%; overflow: hidden; flex-wrap: nowrap;` 与内部 `.oc-stat-pill` 收缩约束，并将 `@container (width < 760px)`、`@container (width < 520px)` 及新增 `@container (width < 420px)`（隐藏 `.oc-stat-pill__speed`）同步应用于 `.oc-composer-dock` 与 `.oc-global-dock`。
   - **复验结果**：重编前端并重启隔离服务实测 `1024×768` + 右侧栏展开态：`.oc-global-dock` 宽度收敛为 `291px`（容器宽 `337px`，`dockFitsLayer: true`, `dockScrollOverflow: 0`, `pageOverflowX: 0`），干净居中展示 `3 turns 21 steps · 480.1K tokens · 3%`（`r15-fix51-global-dock-narrow-1024.png`）。

2. **Bug #52（P2 视觉布局）：`DiagramArtifact` 横向 Mermaid 流程图在默认适应视图中溢出右侧裁剪**
   - **可观察现象**：`Pipeline Mermaid Flow`（4 节点横向 `flowchart LR`）在默认适应视图（`naturalSize === false`，按钮文案 `Original size`）下右侧 `SLA Evaluator` 节点边框溢出容器被裁剪（实测 `vpClientW: 758, vpScrollW: 784`，横向溢出 `26px`，`r15-06-artifact-diagram.png`）。
   - **根因**：`packages/overlay/src/styles/surfaces/messages.07-tables-charts-diff.css` 对 `.msg-artifact-diagram svg` 施加了 `min-height: calc(180px * var(--ui-scale))`，迫使扁宽比接近 `8.5:1` 的横向流程图按固有纵横比垂直放大，同时 Mermaid 注入的行内 `style="max-width: ...px"` 覆盖了普通 CSS 的 `max-width: 100%`，导致适应视图无法约束宽度。
   - **修复**：在 [messages.07-tables-charts-diff.css](../../../packages/overlay/src/styles/surfaces/messages.07-tables-charts-diff.css) 将最小高度下移至外层容器 `.msg-artifact-diagram`（`min-height: calc(140px * var(--ui-scale))` 并居中对齐），对适应视图 `.msg-artifact-diagram svg` 采用 `display: block; width: min(100%, var(--diagram-natural-width, 100%)); max-width: 100% !important; height: auto;`，同时在 `[data-natural-size="true"]` 保留左上对齐（`align-items: start; justify-items: start;`）与自然尺寸滚动。
   - **复验结果**：重编前端并实机复测 `Pipeline Mermaid Flow` 适应视图：`vpClientW: 758, vpScrollW: 758, overflowX: 0, svgW: 726, svgH: 82, fitsInside: true`，四节点完整居中清晰呈现（`r15-fix52-diagram-fit-verified.png`）。

### 4. 工具链校验

- `bun run --cwd packages/overlay check:css-tokens`：通过（14,153 引用、287 全局 token、116 样式表全部合规）。
- `bun run --cwd packages/overlay typecheck && bun run --cwd packages/overlay build`：通过（`tsc --noEmit` + Vite 生产构建 + `check:renderer-surface` 全部通过）。
- `bun run check:architecture-index && bun run docs:check`：通过。
