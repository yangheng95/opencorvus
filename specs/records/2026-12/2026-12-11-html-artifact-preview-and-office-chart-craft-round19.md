# HTML 代码产物实时预览与暗色画布/全屏修复、Office 图表高对比度标签/机构分析线/横向页面升级方案（Round 19）

> 日期：2026-12-11
> 状态：已完成（全项静态门禁、170 项 Office 契约单测、DOCX/XLSX/PPTX v5 实渲染逐页目视与 Light / Dark / Graphite 三主题真实 HTML 沙箱实时预览/交互/全屏可见 GUI 复核全部通过）

## Recall

### 用户原始要求
- 承接 Round 18，用户要求：`好的，继续深入优化，并挖掘其他的P0/1`。
- 本轮覆盖经代码与实景证据确认的 3 个高价值 P0/P1 闭环：
  1. **P0：HTML 交互产物三入口完整闭环与暗色画布 / 全屏布局修复**：
     - 补齐 `CodeArtifact.tsx`（`renderer: "code@1"`，`language === "html"` 且未指定跳转行段 `!props.lineRange`）的沙箱 `Preview` / `Code` 切换预览（`iframe sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc={source()}`），当 `editable: true` 时用户本地编辑的 HTML 切回 `Preview` 即刻生效；预览态隐藏无意义的 `Find` / `Go to line` 按钮。
     - 修复 `workspace.css` 中 `.conversation-artifact-inspector__html-frame` 仅设 `background: var(--surface)` 而缺失 `color-scheme: light` 的 P0 隐患：在 Obsidian Dark / Graphite Violet / VS Code Dark 下，未显式声明背景色的独立 HTML 页面会继承深色画布导致默认黑色文字不可读；添加 `color-scheme: light` 既保证标准 HTML 具备真实浅色浏览器画布，又允许深色页面自绘深色背景覆盖。
     - 修复 `messages.css`（`grid-template-rows: auto minmax(0, 1fr)`）与 `workspace.css` 在沉浸式全屏（`[data-artifact-workspace]:popover-open`）下承载 `.conversation-artifact-inspector__html-frame` 的容器布局冲突：当 `.msg-artifact__body:has(> .conversation-artifact-inspector__html-frame)` 打开全屏时统一切换为 `display: flex; flex-direction: column; overflow: hidden; padding: 0;`，使 `iframe` 无缝占满视口高度且无双滚动条。
  2. **P1：Office 图表对比度修复、机构级分析线与 DOCX 横向排版升级（`work-artifact-office@26`）**：
     - **修复堆叠柱状图 / 饼图 / 圆环图深底黑字对比度缺陷**（Round 18 `docx-page-3.png` 与 `pptx-slide-1.png` 实景目视检出）：在 DOCX / XLSX / PPTX 启用 `data_labels` 时，对 `stackedColumn` / `percentStackedColumn` / `stackedBar` / `pie` / `doughnut` 自动应用高对比度白色标签字体（`labelfont: "9:FFFFFF"`），对常规 `column` / `bar` 自动应用 `labelfont: "9:334155"` 与 `labelPos: "outsideEnd"`。
     - **统一三格式 `data_labels` 精细模式**：DOCX / XLSX 扩展为 `boolean | "value" | "percent" | "value_percent"`，PPTX 补齐 `"value_percent"`（映射为 OfficeCLI `"value,percent"`）；`pie`/`doughnut` 开启 `data_labels: true` 时默认输出百分比 `"percent"`。
     - **三格式机构级分析能力**：DOCX / XLSX / PPTX 图表统一新增 `axis_title`（`axistitle`）、`category_title`（`catTitle`）、`axis_min`（`axismin`）、`axis_max`（`axismax`，校验 `axis_min < axis_max`）、`reference_line`（水平虚线目标/基准线 `{ value, label?, color?, dash? }` -> `referenceline`，XLSX 回读过滤 `refLine === "true"` 辅助系列并核验基准线存在）、`trendline`（`linear | exponential | logarithmic | polynomial | power | movingAvg`）、`smooth` 与 `markers`（折线图平滑曲线与数据点圆标）。
     - **DOCX 横向页面支持**：`OfficeDocumentPlan` 新增 `orientation?: "portrait" | "landscape"`，面向宽 8–12 列财务与对比研报，匹配 OfficeCLI `orientation=landscape` 与 Paged.js `@page` 动态物理尺寸。
  3. **P1：同步 `work-artifacts` 技能描述与端到端真实 HTML / Office 视觉验收**：
     - 更新 `packages/opencorvus/src/skill/builtin/work-artifacts/SKILL.md` 过时摘要（在 Round 19 设置页巡检截图 `07-settings-work-light.png` 中实测发现其仍写 `"15 currency/percent..."` 且未反映目录/脚注/堆叠图/火花线/基准线等最新能力），同步三份 profile 参考文档、`tool/work-artifact.ts`、`profile-registry.ts`（`work-artifact-office@26`）、`qualification-matrix.generated.ts` 与 `builtin-payload.ts`。

### 验收指标与硬约束
- **单源实现与向后兼容**：所有 Office 新字段保持 `.optional()`，升级 `work-artifact-office@26`，通过 `check:work-artifact-profile`、正向契约单测与真实 `officecli.exe` + Chromium 渲染逐页目视复核。
- **HTML 真实渲染视觉验收**：在独立隔离服务的真实多智能体对话中注入真实 `code@1`（`language: "html"` 交互式看板）与 `file-preview@1`（`mime: "text/html"` 默认背景报告），以可见窗口 Chromium（`headless: false`，Windows Node.js Playwright）在 **Porcelain Light**、**Obsidian Dark**、**Graphite Violet** 三主题实测验证：默认浅色画布可读性、`Preview | Code` 切换与全屏展开（Immersive Workspace）均无视觉或布局缺陷。
- **工作区安全**：仅改动与提交本轮范围文件，严禁触碰并行会话改动，严禁 `--no-verify` 或新增/运行任何 UI 自动化测试。

### 已读资料与全仓搜索证据
- `packages/overlay/src/components/interactive-artifact/CodeArtifact.tsx`：当前 `renderer: "code@1"` 无 HTML 实时预览分支。
- `packages/overlay/src/styles/surfaces/workspace.css:1253-1265` & `messages.css:2164-2182`：`.conversation-artifact-inspector__html-frame` 缺 `color-scheme: light`，且 `[data-artifact-renderer="Code"]` 全屏体强制 `grid-template-rows: auto minmax(0, 1fr)`。
- 锁定版 `officecli.exe` 实测探针确认：
  - `pptx` / `docx` / `xlsx` 图表均支持 `labelfont="9:FFFFFF"`、`axistitle`、`catTitle`、`axismin`、`axismax`、`referenceline="value:color:label:dash"`、`trendline`、`smooth`、`marker="circle:5"` 与 `dataLabels="value,percent"` 并 100% 通过 `validate`。
  - `xlsx` 中 `referenceline` 会在 `chart.children` 追加一条带 `format.refLine === "true"` 的辅助序列，回读核验需过滤该辅助序列并独立核验 `referenceLine`。
  - `docx` 根节点设置 `orientation="landscape"` 通过 `validate`，HTML `.page` 自动输出横向 A4 物理高度 `595.3pt`。
- Round 19 深层界面角落巡检（13 张截图：Right Dock、Floating HUD 弹层、Providers、Installed Expert Squads、Chat、Work、Network、Channel、About、Ivory / Sage / Mist 主题）确认所有已巡检表面与 3 套次级浅色主题观感整齐无明显缺陷，同时在 `Settings -> Work` 截图直接捕获 `work-artifacts/SKILL.md` 描述过时问题。

---

## 一、Round 19 实施矩阵

| 模块 | 优先级 | 核心改动 | 涉及文件 |
|---|---|---|---|
| **1. `CodeArtifact` HTML 实时预览 + 暗色画布/全屏修复** | P0 | `CodeArtifact.tsx` 为 `language === "html"`（且 `!lineRange`）增加 `Preview \| Code` 沙箱切换；`workspace.css` 为 `.conversation-artifact-inspector__html-frame` 添加 `color-scheme: light` 并修复 `[data-artifact-workspace]:popover-open` 全屏 flex 铺满与无双滚动条布局。 | `packages/overlay/src/components/interactive-artifact/CodeArtifact.tsx`<br>`packages/overlay/src/styles/surfaces/workspace.css` |
| **2. Office 图表对比度、机构分析线与 DOCX 横向页面（`work-artifact-office@26`）** | P1 | 三格式自动高对比度 `labelfont` + `labelPos`；统一 `data_labels`（`boolean \| "value" \| "percent" \| "value_percent"`）；三格式新增 `axis_title`、`category_title`、`axis_min`、`axis_max`、`reference_line`、`trendline`、`smooth`、`markers`；DOCX 新增 `orientation: "portrait" \| "landscape"`；XLSX 回读支持过滤 `refLine === "true"`。 | `packages/opencorvus/src/work-artifact/{office-document,presentation,profile-registry}.ts`<br>`packages/opencorvus/src/tool/work-artifact.ts`<br>`packages/opencorvus/src/skill/builtin/work-artifacts/{SKILL.md,references/*.md}`<br>`packages/opencorvus/src/work-artifact/qualification-matrix.generated.ts`<br>`packages/opencorvus/src/skill/builtin-payload.ts`<br>`packages/opencorvus/test/work-artifact/office-*-plan.test.ts` |

---

## 二、实施与验收记录（已实测回填）

### 1. 静态门禁、类型检查与契约测试
- `bun run check:architecture-index`：`architecture-index ok — 20 current documents indexed, every link live`。
- `bun run --cwd packages/opencorvus check:work-artifact-profile`：`work-artifact-office@26` 矩阵与 `office.presentation@1` 校验通过；同步更新 `packages/opencorvus/src/skill/builtin-payload.ts` 与 `packages/opencorvus/src/skill/builtin/work-artifacts/SKILL.md` 描述。
- `bun test packages/opencorvus/test/work-artifact/office-document-plan.test.ts packages/opencorvus/test/work-artifact/office-spreadsheet-plan.test.ts packages/opencorvus/test/work-artifact/office-presentation-plan.test.ts packages/opencorvus/test/work-artifact/chart-label-position.test.ts`：**170 pass / 0 fail**（207 expect() calls）。
- `bun run --cwd packages/opencorvus typecheck`：退出码 0（零错误）。
- `bun run --cwd packages/overlay check:css-tokens`：12,242 处引用、284 个全局令牌、61 份应用样式表与 459 份 TS/TSX 文件全部通过（`color-scheme: light` 与 `background: canvas` 零裸色违规）。
- `bun run --cwd packages/overlay build`：`vite build` 与 `check:renderer-surface` 退出码 0（`CodeArtifact.tsx` 类型零错误）。

### 2. 真实 OfficeCLI + Chromium 渲染逐页目视复核（v5）
- **DOCX（`round19-landscape-analytics.docx`，2 页，`pagedjs@0.4.3; layout@6`）**：
  - Page 1：横向 A4 宽版排版（`orientation: "landscape"`）+ `stackedColumn` 堆叠图深蓝柱体上清晰纯白 `#FFFFFF` 数据标签 + 红色虚线 `季度目标线`（`3,000`）与图例项 + 显式纵横坐标轴标题（`收入（万元）`、`季度`）。
  - Page 2：平滑折线图（`smooth: true` + 圆点 `markers: true`）叠加虚线线性趋势线（`trendline: "linear"`）与显式纵轴上下界（`axis_min: 68, axis_max: 82`）。
- **XLSX（`round19-analytics-charts.xlsx`，1 页，`xlsx-layout@8`）**：
  - 堆叠柱状图纯白标签 + 红色虚线 `季度目标线`（通过 `refLine === "true"` 辅助系列过滤与基准线回读核验）+ 平滑趋势折线图 + 全宽连续汇总栏，零重叠、零回读偏差。
- **PPTX（`round19-chart-analytics.pptx`，1 页）**：
  - 左侧千分位纵轴堆叠柱状图（纯白数据标签 + 红色虚线 `3,000` 目标线 + 显式纵横轴标题），右侧圆环图（`data_labels: "value_percent"`，纯白 `2750 (74%)` 与 `960 (26%)`），版式均衡、对比度清晰。

### 3. Overlay 真实 HTML 交互产物实时预览可见 GUI 复核
- 在独立隔离服务（`http://127.0.0.1:14799/ui`）真实对话中注入 `code@1`（`language: "html"`）交互式经营看板与未声明背景色的默认画布 HTML 简报，以 Windows Node.js Playwright 可见窗口（`headless: false`）复核：
  - **Porcelain Light**：默认 `Preview` 态即刻渲染完整 HTML 看板，顶部仅保留 `Preview | Code` 与导出/展开控件；切至 `Code` 态完整展示 CodeMirror 源码与 `Find` / `Go to line`；切回 `Preview` 点击 **Expand** 进入全屏（原生 DPI 下实测 `iframeRect` `1118.67×680.67` 与内部视口 `1119×681` 1:1 铺满、零双滚动条），并在沙箱内真实点击 `Q3` 按钮验证实时数据联动（`¥3,710 万` -> `¥3,260 万`、`74.1%` -> `71.8%`、`78.2%` -> `76.5%`）。
  - **Obsidian Dark & Graphite Violet**：未声明 `body { background }` 的独立 HTML 简报在两套暗色主题下均通过 `color-scheme: light; background: canvas;` 稳定呈现清晰白底黑字画布，彻底消除暗色主题黑字隐身隐患。
- 验收完成后已停止隔离服务进程并确认无残留后台任务。
