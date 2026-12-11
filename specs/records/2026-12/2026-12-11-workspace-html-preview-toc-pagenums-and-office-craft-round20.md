# 工作区文件编辑器 HTML 实时预览、DOCX 目录真实页码与 Office 图表刻度/合并单元格/冻结列升级方案（Round 20）

> 日期：2026-12-11
> 状态：已完成（代码实施、契约单测、类型与文档检查、真实 OfficeCLI + Chromium v6 逐页目视复核、可见 GUI 三主题工作区 `FileEditorPane` HTML 实时预览与表单提交验收全部通过）

## Recall

### 用户原始要求
- 承接 Round 19，用户继续要求：`好的，继续深入优化，并挖掘其他的P0/1`。
- 本轮覆盖经代码、实景截图与 OfficeCLI 探针确认的 3 个高价值 P0/P1 闭环：
  1. **P0：工作区文件编辑器（`FileEditorPane.tsx`）HTML 实时预览与全站 4 处沙箱表单交互统一**：
     - 此前三轮补齐了会话内 3 个交互产物入口（`ConversationArtifactInspector`、`FilePreviewArtifact`、`CodeArtifact`），但当 Agent 通过 `write` 写入工作区 `.html`/`.htm` 文件并由用户在右侧停靠栏资源管理器或聊天文件链接打开时，`FileEditorPane.tsx` 仍仅支持 Markdown 预览，HTML 文件只能看原始源码。
     - 扩展 `FileEditorPane.tsx` 现有 `Source | Preview` 分段工具栏（复用 `file_editor.view_source` / `file_editor.view_preview`，零新增 i18n key）以支持 `.html`/`.htm`（及 `text/html`）：非行号跳转打开默认进入实时预览，编辑草稿切回预览即时生效，使用 `color-scheme: light; background: canvas;` 保证暗色主题白底黑字可读性。
     - 统一全站 4 处 HTML 预览 `iframe` 的沙箱属性为 `sandbox="allow-scripts allow-forms"`（仍严格禁止 `allow-same-origin`、`allow-top-navigation`、`allow-popups`），使交互式计算器、筛选表单和情景参数面板可正常交互。
  2. **P0/P1：DOCX 目录大纲动态真实页码（`office-html-render.ts` `layout@7`）**：
     - Round 18 在静态审阅 PNG/PDF 中将 `"Update field to see table of contents"` 替换为真实 `H1`–`H3` 层次目录大纲，但右端虚线引导线尚无实际页码。
     - 利用 Paged.js `0.4.3` 原生 CSS Paged Media `target-counter(attr(href), page)`，为文档 `H1`–`H3` 标题分配稳定锚点 ID 并渲染 `<a href="#office-toc-h-N">` + 右对齐页码槽，使静态审阅 PNG 与导出 PDF 自动显示准确动态页码（同时保留 `.docx` 内原生 Word 自动更新 TOC 域）。
  3. **P1：Office 实景缺陷根治与专业排版增强（`work-artifact-office@27`）**：
     - **修复窄区间坐标轴空刻度缺陷**（Round 19 `docx-page-2.png` 中 `axis_min: 68, axis_max: 82` 仅显示 `68` 单个刻度）：三格式统一实现 Heckbert/Wilkinson `niceMajorUnit(min, max)` 自动步长计算（如 `68..82` 自动计算 `majorunit: "2"` 输出 `68/70/72/74/76/78/80/82`），并新增可选 `major_unit` 字段。
     - **修复 XLSX 长合并副标题行高紧贴/裁剪隐患**（Round 19 `xlsx-page-1.png` 第 2 行两行折行副标题紧贴 `height: 20` 底部）：为合并标题/副标题横幅启用 `alignment.wrapText: "true"` 并按折行估算动态放宽行高。
     - **三格式专业能力补齐**：DOCX 表格新增水平合并单元格 `merges`（`[{ row, col, col_span }]`，按行右到左应用并同步回读预期单元格列表）与全格 `valign: "center"`；XLSX 新增 `freeze_columns`（`1..6`，支持宽表同时冻结左侧科目列与表头行）；PPTX `ShapeElement` 与 `TextElement` 新增 `rotation`（`-360..360` 度）。

### 验收指标与硬约束
- **单源实现与向后兼容**：所有 Office 新字段 `.optional()`，升级 `work-artifact-office@27` 与 `layout@7`，同步 `office-native-lifecycle.test.ts`、三份参考文档、`qualification-matrix.generated.ts`、`builtin-payload.ts` 与正向契约单测。
- **真实渲染与可见 GUI 复核**：
  - 真实 `officecli.exe` + Chromium v6 逐页目视复核：DOCX v6（目录虚线右侧带真实动态页码 + 合并分组表格 + 窄区间 `68..82` 清晰多刻度折线图）、XLSX v6（长副标题自动行高不拥挤 + `freeze_columns: 1` + 窄区间刻度折线图）、PPTX v6（旋转角标 `rotation` + 窄区间刻度折线图）。
  - 独立隔离服务 + Windows Node.js Playwright 可见窗口（`headless: false`）在 **Porcelain Light**、**Obsidian Dark**、**Graphite Violet** 下，通过右侧停靠栏资源管理器打开真实工作区 `.html` 文件，目视复核 `FileEditorPane` 的 `Preview | Source` 切换、表单交互（`allow-forms`）与暗色画布白底黑字可读性。
- **工作区安全**：仅改动与提交本轮范围文件，严禁 `--no-verify` 或新增/运行 UI 自动化测试。

### 已读资料与全仓搜索证据
- `packages/overlay/src/components/FileEditorPane.tsx:321-322,748-754,1253-1274,1392-1421`：已有完整 `file-editor-text-toolbar`（`Source | Preview`）与草稿状态管理，仅限 `markdownFile()` 开启，可直接无痛扩展至 `htmlFile()`。
- `packages/overlay/src/styles/surfaces/workspace.css:415-445`：`.file-editor-body` 已为 `display: flex; flex-direction: column; flex: 1 1 0; min-height: 0;`，适合直接承载全高 `.file-editor-html-preview` `iframe`。
- 锁定版 `officecli.exe` 实测探针确认：
  - `docx` 图表传 `axismin="68" axismax="82" majorunit="2"` 在 HTML SVG 中完整渲染 `70, 72, 74, 76, 78, 80, 82` 刻度并通过 `validate`。
  - `docx` 表格单元格支持 `colspan` + `valign=center`，输出 `<td colspan="3" style="...vertical-align:middle...">` 并通过 `validate`。
  - `pptx` 形状/文本框原生支持 `rotation`（单位：度）。

---

## 一、Round 20 实施矩阵

| 模块 | 优先级 | 核心改动 | 涉及文件 |
|---|---|---|---|
| **1. `FileEditorPane` 工作区 HTML 实时预览 + 4 处沙箱 `allow-forms`** | P0 | `FileEditorPane.tsx` 扩展 `Source \| Preview` 工具栏支持 `.html`/`.htm`（及 `text/html`）沙箱实时预览与草稿联动；`workspace.css` 新增 `.file-editor-html-preview`；4 处 HTML 预览 `iframe` 统一升级为 `sandbox="allow-scripts allow-forms"`。 | `packages/overlay/src/components/FileEditorPane.tsx`<br>`packages/overlay/src/components/interactive-artifact/{CodeArtifact,FilePreviewArtifact}.tsx`<br>`packages/overlay/src/components/ConversationArtifactInspector.tsx`<br>`packages/overlay/src/styles/surfaces/workspace.css` |
| **2. DOCX 目录动态真实页码（`layout@7`）** | P0/P1 | `office-html-render.ts` 为 TOC 后 `H1`–`H3` 注入锚点 ID 并使用 Paged.js `target-counter(attr(href), page)` 自动渲染右对齐页码。 | `packages/opencorvus/src/work-artifact/office-html-render.ts`<br>`packages/opencorvus/test/work-artifact/office-native-lifecycle.test.ts` |
| **3. Office 图表智能刻度、XLSX 副标题行高/冻结列、DOCX 表格合并、PPTX 形状旋转（`work-artifact-office@27`）** | P1 | 三格式自动 `niceMajorUnit(min, max)` + 可选 `major_unit`；XLSX 长副标题 `wrapText` + 动态行高 + `freeze_columns`；DOCX 表格 `merges`（`col_span`）+ `valign: "center"`；PPTX `ShapeElement`/`TextElement` `rotation`。 | `packages/opencorvus/src/work-artifact/{office-document,presentation,profile-registry}.ts`<br>`packages/opencorvus/src/tool/work-artifact.ts`<br>`packages/opencorvus/src/skill/builtin/work-artifacts/references/*.md`<br>`packages/opencorvus/src/work-artifact/qualification-matrix.generated.ts`<br>`packages/opencorvus/src/skill/builtin-payload.ts`<br>`packages/opencorvus/test/work-artifact/office-*-plan.test.ts` |

---

## 二、实施与验收记录（全部通过）

### 1. 静态门禁、契约测试与构建验证
- `bun run check:architecture-index`：通过（0 errors）。
- `bun run --cwd packages/opencorvus check:work-artifact-profile`：通过（`work-artifact-office@27`）。
- `bun run --cwd packages/opencorvus typecheck`：通过（exit 0，修复 `presentation.ts` 展开 `majorUnitProp` 的 TS 联合类型推断问题）。
- Office 四套正向契约测试（`office-document-plan.test.ts`、`office-spreadsheet-plan.test.ts`、`office-presentation-plan.test.ts`、`chart-label-position.test.ts`）：**173 pass / 0 fail**（211 `expect()` calls）。
- `packages/overlay` 静态门禁与构建：
  - `check:i18n`：通过（`2 locales, 3786 top-level keys`，复用现有 `file_editor.view_source` / `file_editor.view_preview`，零新增 key）。
  - `tsc --noEmit`：通过（0 errors）。
  - `vite build` + `check:renderer-surface`：通过（`renderer public surface check passed`）。
  - 注：`check:css-tokens` 在本轮触及的 `workspace.css` 中为 0 违规（仅在并行会话未提交的无关文件 `styles/surfaces/messages.css:2100,4072,4073` 报错，本轮未触碰该文件）。

### 2. 真实渲染与可见 GUI 目视复核发现及修复闭环
- **真实 OfficeCLI + Chromium v6 逐页目视复核**（`scratch/verify-office-v6.ts`，6 页/张全检）：
  - **首轮发现并根治的真实缺陷**：`readOfficeDocumentTable` 原先断言 `row.cells.length === Number(table.format.cols)`，当表格含水平合并单元格时 `officecli get` 返回 `childCount: 1` 且 `format.colspan: 4` 导致回读抛错；已根治为累计逻辑列宽 `sum(cell.format?.colspan ?? 1)`，同时兼顾新建与读取用户已有合并单元格文档。
  - **DOCX v6**（4 页，`layout@7`，`pagedjs@0.4.3`）：第 1 页封面无页眉页脚泄露；第 2 页目录虚线右侧由 Paged.js `target-counter(attr(href), page)` 自动渲染准确动态页码（`3`、`3`、`4`、`4`）；第 3 页含 4 列合并分组行（`核心高毛利业务分组`）且全格垂直居中对齐清晰；第 4 页窄区间 `68%–82%` 折线图自动计算 `majorunit=2`，完整呈现 `68/70/72/74/76/78/80/82` 刻度。
  - **XLSX v6**（1 页，`xlsx-layout@8`）：第 2 行三行折行长副标题自适应行高、上下留白充裕无裁剪；`freeze_columns: 1` 冻结生效；窄区间 `68–82` 折线图完整呈现 `68..82` 步长 2 刻度。
  - **PPTX v6**（1 张）：右上角 `rotation: -5` 绿色圆角徽章（`+6.1 pp 全年跃升`）清晰无裁剪；主图 `68–82` 自动步长 2 刻度与 76% 红色目标虚线层次分明。
- **可见 GUI `FileEditorPane` 工作区 HTML 实时预览三主题复核**（Windows Node.js Playwright `headless: false`、`{ viewport: null }` 原生缩放，`http://127.0.0.1:14799/ui` 独立隔离服务）：
  - **首轮发现并根治的真实缺陷**：`extToLang("roi-calculator.html")` 为 highlight.js 语法高亮返回 `"xml"` 而非 `"html"`，且 `/file/content` 不附带 `mimeType: "text/html"`，导致初次联调未进入 HTML 预览分支；已改为在 `FileEditorPane.tsx` 引入 `isHtmlFile(path, mimeType)`（匹配 `/\.html?$/i` 或 `text/html`）并重建前端与重启隔离服务复测。
  - **全量复核通过**（5 张截图人工逐张确认）：点击右侧停靠栏资源管理器 `roi-calculator.html` 默认以 `Preview` 打开，`iframe.file-editor-html-preview` 具备 `sandbox="allow-scripts allow-forms"`；在预览页真实修改席位数为 `250` 并提交 `<form>`，页面实时算出 `ARR = ¥600,000`、`预估毛利 = ¥510,000`；`Source | Preview` 切换顺畅；**Porcelain Light**、**Obsidian Dark**、**Graphite Violet** 三主题下浅色画布（`color-scheme: light; background: canvas;`）清晰可读且圆角贴合右侧停靠栏边界。
