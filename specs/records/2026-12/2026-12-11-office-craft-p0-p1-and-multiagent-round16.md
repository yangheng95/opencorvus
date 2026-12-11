# Office 产物引擎 P0+P1 深度视觉修复与多 Agent 面板第十六轮角落改进方案（Corvus Satin Round 16）

> 日期：2026-12-11
> 状态：已验收完成（Office 产物引擎 P0+P1 契约单测与真实 OfficeCLI + Chromium 5 张逐页视觉复核全部通过；Overlay Round 16 全部静态门禁、生产构建及 6 表面 × 亮/暗双主题 12 张可见 GUI 截图复核全部通过）

## Recall

### 用户原始要求
- 针对前序 OfficeCLI（DOCX / XLSX / PPTX）验证结果中仍存在的大量视觉与结构短板进行深度修复，同时继续排查多 Agent（智能体）面板及全站 UI（User Interface，用户界面）边角并持续对比改进。
- 本轮指令：`修复问题并继续排查多agent面板，各种角落，并进行持续的改进。`

### 验收指标与硬约束
- **单源实现与 100% 向后兼容**：继续沿用统一 `work_artifact_*` 引擎与锁定版 OfficeCLI 运行时，所有新增 Schema 字段保持 `.optional()`，不破坏任何既有极简计划与正向契约测试。
- **非 UI 正向契约测试 + 真实 OfficeCLI 渲染复核**：新增聚焦正向契约测试（覆盖 DOCX Callout 标题加粗/CJK 去伪斜体/KPI 涨跌色/首页不同/单格语义色/原生图表、XLSX 对比度安全数据条/AutoFilter 避让/主题色图表/标题横幅/行高呼吸/打印设置、PPTX 自适应圆角/柔和阴影/多段落富文本卡片/Deck 页脚/表格单格语义色），运行 `check:work-artifact-profile`，并真实运行 `officecli.exe` + Chromium 生成新 DOCX/XLSX/PPTX 逐页 PNG 人工目视验收。
- **UI 视觉验收规范**：严禁新增、修改或运行任何 UI 自动化测试；必须使用可见 GUI（Graphical User Interface，图形用户界面）Windows Node.js Playwright（`headless: false`）在 **Porcelain Light** 与 **Obsidian Dark** 双主题下截取并逐张复核全部改后表面；所有样式严守 Corvus Satin 令牌（零裸色、零 `backdrop-filter: blur(...)`）。
- **工作区安全与自动交付**：只提交本任务涉及文件与精确单行 README 索引，不改动并行任务文件；验证通过后干净提交并按规范尝试合并远端与推送。

### 已读资料与全仓搜索证据
- 5 张前序 OfficeCLI 实测渲染 PNG（`docx-page-1/2.png`、`xlsx-page-1/2.png`、`pptx-slide-1.png`）目视缺陷定位：
  - DOCX：Callout 标题无加粗着色；中文 `quote`/`caption` 强制 `italic: "true"` 导致锯齿伪斜体；首页仍显示页眉与 `· 1` 页脚；KPI 备注无语义涨跌色；缺少 Word 原生图表与表格单格高亮。
  - XLSX：C 列蓝字输入 `#0000FF` 与深蓝 `databar` `#2563EB` 严重撞色；`auto_filter` 下拉箭头 `▼` 压住右对齐表头文字；省略 `chart.colors` 时未继承 `theme.chartColors` 退回旧版橙蓝配色；文字紧贴单元格边框且强制单表从 `A1` 起步。
  - PPTX：`roundRect` 未传 `adj` 畸变为巨型胶囊；`shape` 单一 `text` + `list_style: "bullet"` 吞掉卡片标题成圆点且折行行距失衡；`shadow: "000000"` 脏黑过重；表格无默认内边距与单格语义高亮；缺 Deck 页脚与主题字体配置。
- 源码与 OfficeCLI 二进制能力实测：
  - `packages/opencorvus/src/work-artifact/{office-document.ts,presentation.ts,office-themes.ts,office-html-render.ts,profile-registry.ts}`
  - `packages/opencorvus/src/tool/work-artifact.ts`、`packages/opencorvus/src/skill/builtin/work-artifacts/**`
  - 锁定版 `officecli.exe` `help docx chart / section / table-cell`、`help xlsx row / cell / sheet / chart`、`help pptx shape / paragraph / run / table-cell / theme` 原生参数确认。
- Round 16 全新未审计多 Agent 与边角双主题 BEFORE 截图（独立隔离端口 `14799`）：
  - `01-right-dock-all-agents-roster-{light,dark}`（右侧停靠栏 `ALL AGENTS (4)` 名册）
  - `05-turn-cost-popover-{light,dark}`（对话轮次 `Model usage for this turn` 费用与 Token 弹层）
  - `06-settings-squad-dynamic-detail-{light,dark}` & `07-settings-squad-generator-{light,dark}`（已安装专家团详情与生成器详情）
  - `08-settings-provider-configure-{light,dark}`（Providers 展开配置托盘）
  - 关联样式：`packages/overlay/src/styles/surfaces/{chat-bubble.css,settings.css,inspector.css,floating-status-hud.css}`

---

## 一、Office 产物引擎 P0 + 高价值 P1 修复矩阵

| 格式 | 核心修复与新增能力 | 实现路径与兼容保障 |
|---|---|---|
| **DOCX (`office.document@1`)** | 1) **Callout 标题独立加粗着色 Run** + 正文换行 Run；<br>2) **CJK（`zh`/`ja`/`ko`）自动去伪斜体**（`quote`/`caption` 用正体，西文保留斜体）；<br>3) **KPI Strip 语义涨跌色**（`tone?: "positive" \| "negative" \| "neutral" \| "accent"`）与 `17pt` 视觉层次升级；<br>4) **首页不同**（`first_page_different?: boolean` -> 原生 `titlePage=true` + Paged.js `@page :first` 隐藏首页眉脚）；<br>5) **表格单格语义样式**（`cell_styles`）；<br>6) **Word 原生可编辑图表块**（`kind: "chart"`，`column\|bar\|line\|area\|pie\|doughnut`，默认继承主题色板，ZIP 安全检同步放行 `word/charts/` 与受检嵌入式 `word/embeddings/*.xlsx`）。 | `office-document.ts`、`office-themes.ts`、`office-html-render.ts`、`presentation.ts`（ZIP 检安全白名单）；全部新字段 `.optional()`，100% 兼容既有单测。 |
| **XLSX (`office.spreadsheet@1`)** | 1) **对比度安全数据条**（主题新增柔浅 `databarColor` + 自动提亮高饱和深色 `safeDataBarColor`，`financial.inputColor` 精调为 `#1D4ED8`）；<br>2) **AutoFilter 表头避让**（开启 `auto_filter` 时右对齐列的表头自动左对齐，彻底避免 `▼` 遮字）；<br>3) **图表自动继承 `theme.chartColors`** + 柔和 `gridlines` + `roundedCorners`，新增 `waterfall` / `combo` / `radar` 图表类型与 `disp_units` / `axis_num_fmt`；<br>4) **打破 `A1` 单表限制**：可选 `title` / `subtitle` 合并标题横幅（自动偏移 `headerRow` 并对齐冻结/筛选/汇总行/图表/回读）、默认舒适行高（标题 28pt / 表头 26pt / 数据 22pt / 汇总 24pt）+ 垂直居中、可选 `show_gridlines` / `print_landscape` / `fit_to_page`。 | `office-document.ts`、`office-themes.ts`；未传 `title`/`subtitle` 时 `headerRow === 1`，既有计划与单测零回归。 |
| **PPTX (`office.presentation@1`)** | 1) **自适应精致圆角**（`roundRect` 自动按 `min(w,h)` 计算 ~`0.32cm` 物理圆角 `adj:val N`，并支持可选 `corner_radius`）；<br>2) **羽缎柔和阴影 + 细线描边 + 渐变**（`shadow` 改柔和灰 `CBD5E1`，支持可选 `line_width_pt`、`gradient`）；<br>3) **形状/文本框多段落与行内富文本**（`paragraphs: [{ text?, runs?, list_style?, font_size?, color?, bold?, line_spacing?, space_before_pt?, space_after_pt? }]` 编译为原生 `/slide[N]/shape[M]/p[K]` + `r[L]`，彻底告别标题被吞成圆点）；<br>4) **Deck 主题字体 `/theme` + 自动页脚页码 `footer` + 表格单格语义色 `cell_styles` & 默认 `0.22cm` 单元格留白**。 | `presentation.ts`；更新 `WORK_ARTIFACT_TOOL_SCHEMA_REVISION` 至 `work-artifact-office@23`，同步更新 `tool/work-artifact.ts`、`work-artifacts/references/**`，重生 `qualification-matrix.generated.ts` 与 `builtin-payload.ts`。 |

---

## 二、多 Agent 面板与全站边角第十六轮改进矩阵（Corvus Satin Round 16）

| # | 排查表面 / 角落 | BEFORE 实测现象与根因 | AFTER 改进目标（Corvus Satin） | 涉及文件 |
|---|---|---|---|---|
| 1 | **右侧停靠栏 `ALL AGENTS (4)` 多 Agent 名册** | `.subagent-conversation-panel__agent-row` 静止态使用极淡 `--divider-soft` 边框，暗色下非选中卡片几乎融入画布，且状态胶囊边框极弱。 | 将名册卡片静止边框与状态胶囊边框升级为清晰 `--border`，微调卡片内间距与悬停反馈，暗/浅双主题均层次利落。 | `packages/overlay/src/styles/surfaces/inspector.css` |
| 2 | **轮次费用与 Token 弹层（`Model usage for this turn`）** | 暗色下指标分隔线几乎消失（`--divider-soft`）；右上角 `4.4K Token · $0.009` 为普通灰字；模型 ID 非等宽字；末行 `Total tokens` / `Cost` 与中间行无权重区分。 | 右上汇总升级为等宽微凹发丝胶囊；指标分隔线强化为 `--border`；模型 ID 采用 `--mono`；末行汇总采用 `--border-strong` 顶线与加粗强调。 | `packages/overlay/src/styles/surfaces/chat-bubble.css` |
| 3 | **已安装专家团详情与生成器页（`Installed Expert Squads -> Dynamic / Generate Expert Squads`）** | 标题栏底线、Overview 键值行内分隔线、折叠说明内容顶线与选中分段 Tab 边框均使用极淡 `--divider-soft`；ID 元数据缺少轻量胶囊边界。 | 全量升级结构分隔线与选中边框至 `--border`；为 `expert-squad-identity-meta code` 赋予紧凑微凹发丝芯片，信息层级一目了然。 | `packages/overlay/src/styles/surfaces/settings.css` |
| 4 | **`Providers` 展开配置托盘（`DeepSeek` API Key 行）** | 展开托盘顶部仅用极淡 `--divider-soft` 分隔，内部 `API Key` 输入框与 `Save Key` 按钮静止边框在暗色托盘中偏弱。 | 升级托盘顶线为 `--border`，并强化托盘内输入框与操作按钮静止边框及底面层次，暗/浅双主题轮廓清晰。 | `packages/overlay/src/styles/surfaces/settings.css` |
| 5 | **全局悬浮 HUD 诊断弹层（`.oc-stat-dialog`）** | 路由徽标 `.oc-stat-dialog__route` 与作用域分段器 `.oc-stat-dialog__scopes` 使用 `--divider-soft` 边框，暗色下轮廓偏淡。 | 升级为清晰 `--border`，与外框和分隔线保持统一瓷感材质。 | `packages/overlay/src/styles/surfaces/floating-status-hud.css` |

---

## 三、实施与验收记录

### 1. Office 产物引擎 P0+P1 契约测试与真实 OfficeCLI 视觉复核
- **正向契约测试**：`bun test packages/opencorvus/test/work-artifact/office-document-plan.test.ts packages/opencorvus/test/work-artifact/office-spreadsheet-plan.test.ts packages/opencorvus/test/work-artifact/office-presentation-plan.test.ts` -> **151 pass / 0 fail**（181 assertions）。
- **Profile & Skill 注册表校验**：`bun run --cwd packages/opencorvus check:work-artifact-profile` -> `work-artifact-office@23` 通过（含 `qualification-matrix.generated.ts` 与 `skill/builtin-payload.ts` 同步重生）。
- **真实 OfficeCLI + Chromium 渲染目视复核**（零 `errors` / 零 `issues`，5 张 PNG 逐张人工检查通过）：
  - `docx-page-1.png` & `docx-page-2.png`：首页 `first_page_different` 干净隐藏页眉/页脚，第 2 页恢复；Callout 标题独立加粗主题蓝 + 正文分行；KPI 涨跌色（emerald/cobalt）与 `17pt` 数值对比鲜明；CJK 引语与图注自动正体无锯齿伪斜体；表格单格语义高亮；第 2 页原生可编辑 Word 柱状图直接继承主题色板且通过 ZIP 安全白名单检验。
  - `xlsx-page-1.png` & `xlsx-page-2.png`：合并标题/副标题横幅自然置顶并偏移冻结/筛选/汇总/图表坐标；`auto_filter` 开启时右对齐表头左移彻底消除 `▼` 遮字；浅冰蓝对比度安全数据条清晰衬托蓝色输入字；图表自动继承 `theme.chartColors` + 柔和网格线 + 圆角框；隐藏网格线与舒适行高/居中对齐效果通透。
  - `pptx-slide-1.png`：`roundRect` 自适应 `~0.32cm` 精致圆角无胶囊畸变；`CBD5E1` 柔和阴影；卡片多段落富文本（粗体无圆点标题 + 行内彩色粗体指标列表）；带 `0.22cm` 留白与单格语义着色的对比表格；底部总结卡片无溢出；顶部主题字体与底部发丝页脚 `1 / 1` 完整呈现。

### 2. Overlay Round 16 静态门禁、生产构建与双主题可见 GUI 视觉复核
- **静态检查与构建全部通过（exit 0）**：
  - `bun run check:architecture-index`（20 篇当前架构文档索引一致）
  - `bun run --cwd packages/overlay check:css-tokens`（12,289 引用、284 无环令牌、61 样式表通过，零裸色、零 `backdrop-filter: blur`）
  - `bun run --cwd packages/overlay check:i18n`（2 语言、3,708 键值完整）
  - `bun run --cwd packages/overlay typecheck`（0 错误）
  - `bun run --cwd packages/overlay build`（`vite build` + `check:renderer-surface` 通过）
- **独立隔离服务（`http://127.0.0.1:14799/ui`）+ Windows Node.js Playwright 可见窗口（`headless: false`）逐张目视复核（Porcelain Light & Obsidian Dark 全部 12 张）**：
  - `01-right-dock-all-agents-roster-{light,dark}`：`ALL AGENTS (4)` 卡片静止边界与状态胶囊轮廓在亮/暗双主题均清晰利落。
  - `04-floating-hud-dialog-{light,dark}`：全局悬浮 HUD 诊断弹层路由徽标与作用域分段器瓷感边框与外框统一。
  - `05-turn-cost-popover-{light,dark}`：`Model usage for this turn` 右上角微凹等宽胶囊、等宽模型 ID、清晰 `--border` 指标分隔线与 `--border-strong` 汇总强调行在亮/暗双主题完整验证。
  - `06-settings-squad-dynamic-detail-{light,dark}` & `07-settings-squad-generator-{light,dark}`：`dynamic`/`squad-sdk` 微凹发丝芯片、标题底线、激活 Tab 边框及 Overview 卡片内分隔线层次分明。
  - `08-settings-provider-configure-{light,dark}`：`DeepSeek` 展开配置托盘顶部分隔线清晰，内部 `API Key` 输入框与 `Save Key` 按钮在暗色与亮色下轮廓均扎实统一。
