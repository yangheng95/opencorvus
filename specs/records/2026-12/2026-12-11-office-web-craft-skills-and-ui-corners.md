# Office 产物引擎重构、网页生成质量与按需开源 Skill 体系升级及多 Agent UI 角落收尾方案

## Recall

### 用户原始要求
1. 继续排查多 Agent 面板及 Overlay UI 的各类细节角落（延续前两轮「Corvus Satin · 羽缎瓷感」视觉收口）。
2. 深入调查为什么 OpenCorvus 生成的 Office 文档（Word `.docx`、Excel `.xlsx`、PowerPoint `.pptx`）显得过于简陋（naive），以及为什么生成的网页过于简单粗糙（simple & naive）。
3. 结合顶尖开源产品与开源 Skill（技能）生态进行重构与改进，支持集成优秀开源 Skill 并按需启用（progressive disclosure / 按需加载，避免污染基础上下文）。

### 核心硬约束（遵循 `AGENTS.md`）
- **单源实现**：不引入第二套平行 Office 引擎、不绕过统一 `work_artifact_*` 生命周期与校验回执、不添加 fallback（后备路径）或影子配置。
- **不以 Host 流程门教 LLM 选工具**：Skill 按需发现与加载继续沿用 OpenCorvus 现有 `SystemPrompt.skills()`（一级摘要）+ `skill` 工具（二级正文 / 三级 `references/` 惰性读取）的渐进式披露机制，零基础提示词膨胀。
- **正向契约测试**：所有非 UI（User Interface，用户界面）改动（Office Schema、公式安全校验、Skill 挂载与默认能力面、Qualification Matrix）必须具备聚焦正向契约测试并通过真实 OfficeCLI（v1.0.158）验证；严禁新增、修改或运行任何 UI 自动化测试。
- **真实可视界面视觉复核**：所有 Overlay UI 改动必须在可见 GUI（Graphical User Interface，图形用户界面）浏览器中逐页截图并人工视觉审查。
- **工作区安全**：严禁改动无关并行任务修改的文件；文档同步更新 `specs/records/2026-12/README.md` 与 `specs/README.md`。

### 已读资料与全仓审计证据
- Office 产物与运行时：
  - `packages/opencorvus/src/work-artifact/office-document.ts`（1403 行）
  - `packages/opencorvus/src/work-artifact/presentation.ts`（1570 行）
  - `packages/opencorvus/src/work-artifact/office-html-render.ts`（312 行）
  - `packages/opencorvus/src/work-artifact/profile-registry.ts`（145 行）
  - `packages/opencorvus/src/work-artifact/qualification-matrix.generated.ts`、`qualification-registry.ts`、`packaged-acceptance.ts`
  - `packages/opencorvus/src/tool/work-artifact.ts`（389 行）
  - 本地内置 `officecli.exe`（v1.0.158）完整 `help docx/xlsx/pptx` 与元素属性清单实测
- Skill 与能力挂载体系：
  - `packages/opencorvus/src/skill/skill.ts`、`mounts.ts`、`market.ts`、`surface.ts`、`builtin-payload.ts`
  - `packages/opencorvus/src/tool/skill.ts`（渐进式披露加载器）
  - `packages/opencorvus/src/conversation/capability.ts`（Chat/Work 默认 Skill 分配）
  - `packages/opencorvus/src/work/harness.ts`（Work 提示词与默认 Skill）
  - `packages/opencorvus/src/session/system.ts`（`SystemPrompt.skills()` 一级摘要注入）
  - `packages/opencorvus/src/expert-squad/builtin/advanced/expert-squad.jsonc`
  - `packages/opencorvus/src/skill/builtin/{work-artifacts,design-taste-frontend}/**`
- 网页生成与交互产物：
  - `packages/opencorvus/src/interactive-artifact/schema.ts`、`prompt/fragments/interactive-artifact-guidance.ts`
  - `packages/opencorvus/src/frontend-design/agent.ts`、`prompt/core/frontend-design-core.txt`
- Overlay UI 剩余角落审计：
  - `packages/overlay/src/styles/surfaces/floating-status-hud.css`
  - `packages/overlay/src/components/interactive-artifact/{vega-embed.css,PresentationArtifact.css}`
  - `packages/overlay/src/styles/surfaces/{conversation.css,settings.css,dialog.css,messages.css}`
  - `packages/overlay/src/components/{SubagentProgressGrid.tsx,LogViewer.tsx,SessionDialogHost.tsx}`

---

## 一、深度根因取证

### 1.1 为什么 OpenCorvus 生成的 Office 文档（DOCX / XLSX / PPTX）非常 Naive？

通过核对 OpenCorvus 已内置的 `iOfficeAI/OfficeCLI v1.0.158` 真实能力清单与 `office-document.ts` / `presentation.ts` 包装层，定位到 **5 个结构性根因**：

| 维度 | 已内置 `OfficeCLI v1.0.158` 原生支持的能力 | OpenCorvus 当前暴露给 LLM 的能力（`< 5%`） | 直接导致的可观察现象 |
| --- | --- | --- | --- |
| **DOCX 排版与层级** | `style`（H1–H6）、`header`/`footer`、`field`（页码）、`run`（行内粗斜/色/底纹）、`pbdr.*`（段落边框/左侧强调条）、`shd`（底纹）、`picture`、`chart`、`equation`、`toc`、`table-cell` 对齐/边框/合并/底纹 | 仅 3 种平面块：`title`（24pt）、单级 `heading`（16pt，无 H2/H3）、`paragraph`（11pt 强制硬编码 `firstLineIndent: 22pt`）、单级 `list`、单色 `table`（仅首行硬编码 `shd: E8EEF8`） | 无封面副标题、无二级/三级标题、无摘要 Callout 框、无指标卡带、无页眉页脚页码、无插图、无行内重点加粗、英文和现代报告也被强加 22pt 首行缩进、黑白单调如 1990 年代记事本打印稿 |
| **DOCX 容量上限** | 完整 OpenXML 文档无小上限 | 硬限制 `blocks: 60`（每个列表项都占 1 个块）、8 列 × 40 行、全文表格上限 480 单元格 | 稍微完整的商业报告、需求文档或调研报告直接触顶截断 |
| **XLSX 公式与计算** | 任意原生 Excel 公式求值、多表依赖、数组公式 | 仅支持 6 个受限聚合（`SUM/COUNT/COUNTA/AVERAGE/MIN/MAX`），且**明确禁止公式引用公式**，无法写 `=C2-B2`、`=(C2-B2)/B2`、`=B2*C2`、`=IF(...)`、`=SUMIFS(...)`、`=NPV(...)` | 无法构建真实财务模型、同比/环比增长率、毛利率、预算偏差分析、单价×数量小计或 KPI 评分卡 |
| **XLSX 格式与视觉** | 完整 `numberformat`、单元格字体色/底色/边框/对齐/自动换行、`freeze` 冻结窗格、`autoFilter` 自动筛选、`conditionalformatting`（数据条/色阶/条件高亮）、多系列及柱/条/折/面/饼/环形图表 | 仅 3 种数字格式（`0` / `0.00` / `0.00;[Red]-0.00;0.00`，无千分位、无货币 `$`/`¥`、无百分比 `%`、无日期）；**零样式**（仅 `11pt` + 首行 `E8EEF8`）；无冻结、无筛选、无总计行双下划线、无对齐、无条件格式；图表仅单系列 `column/line/scatter`；上限 12 列 × 40 行 | 生成的工作簿无财务配色规范、无标题区、无百分比/货币符号、无合计行视觉边界、文字数字乱对齐、只能画单序列基础图 |
| **PPTX 表达与设计引导** | 原生 `pptx table`、多段落/多 Run 富文本、原生列表 `list`、阴影/圆角/渐变/主题 | 无原生 `table` 元素（被迫拿十几个矩形手算厘米拼伪表格）、无原生项目符号列表、无斜体/行距/阴影控制；`work-artifacts` 参考文档 95% 是约束报错提示，几乎没有视觉设计与排布范式 | 幻灯片排布呆板、表格易错位溢出、文字堆砌缺乏版式节奏 |

此外，`work/harness.ts:31` 明确禁止 Agent 通过 Bash 绕过 `work_artifact_*` 工具，因此上述极窄的 Typed Schema 成为**唯一出口与绝对天花板**。

---

### 1.2 为什么 OpenCorvus 生成的网页非常 Simple 和 Naive？

全仓审计 `conversation/capability.ts`、`work/harness.ts`、`session/system.ts`、`expert-squad/builtin/advanced/expert-squad.jsonc` 与 `skill/builtin/`，定位到 **4 个连锁根因**：

1. **全入口默认 Skill 挂载饥饿**：
   - `chat`（`conversation/capability.ts:22`）：`skill_refs: []` —— 默认 **0 个 Skill**，`SystemPrompt.skills()` 直接告知模型 `"No enabled skills are currently mounted"`。
   - `work`（`work/harness.ts:16`）：`skill_refs: ["work-artifacts"]` —— 虽然内置目录里已经有 `design-taste-frontend` 和 `research-report`，但默认全部未挂载！
   - `advanced` 旗舰专家团（`advanced/expert-squad.jsonc:145-164`）：`interface-designer` 与 `implementation-engineer` 竟然都未挂载 `design-taste-frontend`（只有 `research-studio-writer` 挂了）。
2. **缺少「网页工程 craft」级开源 Skill 与渐进式设计情报库**：
   - 现有 `design-taste-frontend/SKILL.md` 仅有 138 行抽象美学原则，没有像 `nextlevelbuilder/ui-ux-pro-max-skill` 那样的领域配色/字体/版式参考索引，也没有像 `anthropics/skills` (`web-artifacts-builder`) + `vercel-labs/agent-skills` (`web-design-guidelines`) 那样的单文件高质感交互网页 / Vite+React+Tailwind 生产级架构蓝图、内联 SVG（Scalable Vector Graphics，可缩放矢量图形）图标与图表规范、交互状态完备性与真实浏览器视觉自检闭环。
3. **未充分利用 OpenCorvus 既有的渐进式披露机制（Progressive Disclosure）**：
   - `SystemPrompt.skills()` 只在系统提示词中注入 `- name: description` 一行摘要，完整 `SKILL.md` 与 `references/*.md` 仅在模型调用 `skill` 工具时按需加载。因此把高质量内置领域 Skill 默认挂载到 `chat` / `work` / `advanced` 的一级可发现目录中，**几乎零基础 Token 开销**，却能在做网页/报告/Office 时精准按需激活。
4. **缺少网页渲染自检提示衔接**：
   - Work 对 Office 产物要求「validate → 看 PNG 图 → 修复」，但对网页产物在 `WORK_RUNTIME_PROMPT` 中缺少对应的按需加载前端设计/网页构建 Skill 与真页面检查引导。

---

### 1.3 顶尖开源产品与 Skill 生态横向对标

| 参考开源项目 | 核心亮点 | OpenCorvus 吸收与落地方式 |
| --- | --- | --- |
| **`anthropics/skills`** (`docx` / `xlsx` / `pptx` / `frontend-design` / `web-artifacts-builder`) | 强美学立场 + 明确反 AI Slop（罐头感）规则 + 财务建模配色（蓝输入/黑公式/绿跨表）+ 单文件富交互网页打包与验证闭环 | 1) 将 DOCX/XLSX/PPTX 视觉设计规范沉淀为 `work-artifacts/references/design-craft.md`；2) 新增 `web-artifacts-builder` 内置 Skill，覆盖独立高质感 HTML 与工程化前端应用双路径 |
| **`nextlevelbuilder/ui-ux-pro-max-skill`** | 数据驱动的设计情报（行业配色体系、中英文字体配对、版式原型、间距与层次规则），按需查阅不堆砌主提示词 | 在 `design-taste-frontend/references/` 中引入 3 份惰性加载设计情报手册（`design-systems.md`、`layout-archetypes.md`、`visual-qa-checklist.md`），主 `SKILL.md` 保持精简 |
| **`vercel-labs/agent-skills`** (`web-design-guidelines`) | 生产级无障碍（a11y）、语义结构、键盘焦点、复合组件边界、零布局抖动与合成层动画规范 | 融入 `web-artifacts-builder/references/webapp-engineering-standards.md` |
| **`iOfficeAI/OfficeCLI` v1.0.158**（已内置） | 单二进制原生 DOM（Document Object Model，文档对象模型）路径批量操作、完整 OpenXML 样式/页眉页脚/图片/原生表格/任意公式求值/冻结筛选/条件格式/多系列图表 | 零新增运行时依赖，直接在既有单源 `office-document.ts` 与 `presentation.ts` 中解锁原厂能力，同时保留完整安全校验与摘要绑定回执 |
| **`agentskills.io` / `skills.sh`**（已接入 `skill/market.ts`） | 三层渐进式披露（Metadata 摘要 → `SKILL.md` 激活 → `references/` 按需读取） | 压缩 `work-artifacts` 冗长摘要，为 `design-taste-frontend` / `web-artifacts-builder` / `research-report` 补齐中英双语 `aliases` 与 `auto_detect`，默认挂载至 `chat` / `work` / `advanced` |

---

### 1.4 多 Agent 面板与 Overlay UI 第三轮角落审计发现

1. **`packages/overlay/src/styles/surfaces/floating-status-hud.css`**：
   - `.oc-global-dock`（L52）、`.oc-stat-dialog`（L152）、`.oc-ctx-dialog`（L305）重新引入了 `backdrop-filter: blur(14px..18px) saturate(135%..140%)`，是全仓仅存的高开销毛玻璃模糊，违背「Corvus Satin · 羽缎瓷感」低资源零模糊原则。
   - 改造为纯实色瓷感悬浮面（`var(--surface-elevated)` / `var(--dialog-bg)` + `backdrop-filter: none` + `var(--oc-radius-pill)` 胶囊底座 + 同心圆角交互项）。
2. **`packages/overlay/src/components/interactive-artifact/vega-embed.css`**：
   - `.vega-embed summary` 与 `.vega-embed .vega-actions`（L22–L120）完全硬编码了浅色 `white`、`#1b1e23`、`#aaa`、`#d9d9d9`、`#f7f7f9` 与 `4px` 尖角，在暗色主题下弹出刺眼白框。
   - 全面映射至语义设计 Token（`--surface-elevated`、`--dialog-bg`、`--border`、`--text-soft`、`--text-strong`、`--hover-wash`、`--oc-radius-medium`、`--oc-radius-soft`、`--shadow-lg`）。
3. **`packages/overlay/src/styles/surfaces/conversation.css`（多 Agent 子卡片状态分化）**：
   - `.subagent-progress-card` 仅区分了 `[data-status="running"]`，对 `failed`、`blocked`/`waiting`、`completed` 缺乏语义视觉层次；优化各终态/阻断态边框与微弱瓷感底色提示，并打磨事件行间距与悬停质感。
4. **`packages/overlay/src/styles/surfaces/settings.css`（`LogViewer`）与 `PresentationArtifact.css`**：
   - 优化日志来源徽章（`.log-source`）、日志行圆角与内嵌留白，以及演示文稿讲者备注（`.speaker-notes`）的瓷感圆角与边框一致度。

---

## 二、目标架构与详细实施设计

### 2.1 Office 产物引擎升级（保持既有极简调用 100% 兼容）

> **兼容性关键原则**：所有新增字段均为 `.optional()`（不在 Zod 输出上强行注入默认键），确保现有全部极简计划与 `office-document-plan.test.ts` / `office-spreadsheet-plan.test.ts` 的既有输入结构完整兼容；视觉美化默认在 OfficeCLI 命令编译阶段自动生效。

#### A. Word (`office.document@1`)
- **容量上限升级**（`profile-registry.ts`）：`blocks: 160`、`tableColumns: 12`、`tableRows: 100`、`totalTableCells: 1_500`。
- **文档级可选配置**：
  - `theme?: "executive" | "editorial" | "slate" | "emerald" | "warm" | "minimal"`（缺省渲染采用 `"executive"` 现代深海靛蓝配色与干净行距 `lineSpacing: "1.32"`、段落无强行首行缩进；明确传入 `"minimal"` 时保留克制中性文档样式）。
  - `header?: { text: string; align?: "left" | "center" | "right" }`
  - `footer?: { text?: string; align?: "left" | "center" | "right"; page_numbers?: boolean }`
- **富区块类型扩展**（`paragraphs` 判别联合）：
  - `title` / `heading`（新增可选 `level?: 1 | 2 | 3`；H1 配细底部强调线，H2 配主题色，H3 配深色小节标题）/ `paragraph`（新增可选 `align`、`first_line_indent_pt`、`runs?: Array<{ text, bold?, italic?, color?, code? }>`）
  - `subtitle`：`{ kind: "subtitle", text, page_break_before? }`
  - `callout`：`{ kind: "callout", title?, text, tone?: "accent" | "info" | "warn" | "success", page_break_before? }`（左侧加粗主题色竖线 + 柔和浅底纹 + 舒适缩进）
  - `quote`：`{ kind: "quote", text, attribution?, page_break_before? }`
  - `divider`：`{ kind: "divider" }`（细分隔横线）
  - `kpi_strip`：`{ kind: "kpi_strip", items: Array<{ label, value, note? }> }`（2–4 项核心指标横排卡片表）
  - `picture`：`{ kind: "picture", source_url: CanonicalUrl, alt, caption?, width_cm?, height_cm? }`（复用安全图片解码校验并原生插入 Word）
  - `table` 扩展：可选 `column_alignments?: Array<"left" | "center" | "right">`、`summary_row?: boolean`（末行加粗 + 顶部细线 + 浅灰底色）、`zebra?: boolean`（交替浅底纹，默认启用）、`caption?: string`，采用现代无竖线/浅横线网格与更舒适内边距（`padding: 110`）及深/柔主题表头。
- **回读校验（Readback）**：扩展 `authorOfficeArtifact` 回读校验，严格覆盖全部新增块、表格、KPI 条带、插图与行内 Runs，不降低一丝保真度。

#### B. Excel (`office.spreadsheet@1`)
- **容量上限升级**（`profile-registry.ts`）：`sheets: 16`、`columns: 26`（`A..Z`）、`rows: 200`、`chartsPerSheet: 8`。
- **数字格式扩展（15 种商业/财务标准格式）**：
  - 保留原有 `"0"`、`"0.00"`、`"0.00;[Red]-0.00;0.00"`
  - 新增千分位 `"#,##0"`、`#,##0.00`、`#,##0.00;[Red]-#,##0.00;0.00`
  - 新增百分比 `"0.0%"`、`"0.00%"`、`"0.0%;[Red]-0.0%;0.0%"`
  - 新增美元/人民币货币 `"$#,##0"`、`"$#,##0.00"`、`"$#,##0.00;[Red]-$#,##0.00;\"-\""`、`"¥#,##0"`、`"¥#,##0.00"`、`"¥#,##0.00;[Red]-¥#,##0.00;\"-\""`
  - 新增日期 `"yyyy-mm-dd"`
- **安全原生表达式公式单元格（`ExpressionCell`）**：
  - 新增 `{ expr: string, number_format?: OfficeNumberFormat }` 单元格类型（与既有 `AggregateCell` 并存）。
  - 经过严格的纯函数白名单与语法安全校验（允许算术/比较/跨表引用及 60+ 标准 Excel 计算与财务函数如 `SUM/SUMIFS/IF/IFERROR/ROUND/NPV/IRR/PMT/VLOOKUP/INDEX/MATCH/XLOOKUP/TEXT` 等；严格拒绝外部工作簿引用 `[...]`、`WEBSERVICE`/`HYPERLINK`/`INDIRECT`/`EVALUATE` 等不安全或外部函数）。
  - 由 OfficeCLI 原生写入 `formula` 并求值，回读强制检查 `evaluated === true` 且非 `#ERROR`/`#REF!`/`#NAME?`/`#VALUE!`/`#DIV/0!`。
- **工作簿主题与工作表专业样式**：
  - 工作簿可选 `theme?: "executive" | "financial" | "slate" | "emerald" | "warm"`。
  - 工作表可选 `freeze_header?: boolean`（原生 `freeze: "A2"`）、`auto_filter?: boolean`（原生 `autoFilter`）、`summary_rows?: number[]`（1-based 数据行号，粗体 + 浅色底纹 + 顶细底双线会计边框）、`zebra?: boolean`、`column_alignments?: Array<"left" | "center" | "right">`、`wrap_text?: boolean`、`tab_color?: HexColor`、`financial_color_coding?: boolean`（蓝字硬编码输入 `#1D4ED8`、深炭黑同表公式 `#0F172A`、绿字跨表公式 `#15803D`）。
  - 工作表可选 `conditional_formats?: Array<...>`：支持原生 `databar`（数据条）、`colorscale`（双色/三色热力色阶）、`cellis`（大于/小于阈值自动红绿高亮）。
- **原生图表升级**：
  - `chart_type` 扩展至 `["column", "bar", "line", "area", "pie", "doughnut", "scatter"]`。
  - 支持可选多系列 `value_columns?: number[]`（与既有单列 `value_column` 兼容）、`legend`、`data_labels`、`colors`。

#### C. PowerPoint (`office.presentation@1`)
- 新增原生 `kind: "table"` 元素（使用 OfficeCLI 原生 `add /slide[N] --type table`：`columns`、`rows`、`header_fill`、`header_color`、`body_fill`、`banded_rows`、`col_widths`、`border_color`、`font_size`、`color`）。
- 增强 `TextElement` 与 `ShapeElement`：可选 `italic`、`line_spacing`、`list_style?: "bullet" | "numbered"`、`margin`、`shadow`、以及 `ShapeElement` 支持 `font`。
- 同步升级 `WORK_ARTIFACT_TOOL_SCHEMA_REVISION` 至 `work-artifact-office@22`，并运行 `generate-work-artifact-qualification-matrix.ts`。

---

### 2.2 网页生成质量提升与按需开源 Skill 体系

1. **升级 `design-taste-frontend` 内置 Skill**：
   - 增补中英文 `aliases` 与 `auto_detect.task_signals`；
   - 新增 3 份渐进式披露参考文档：`references/design-systems.md`、`references/layout-archetypes.md`、`references/visual-qa-checklist.md`。
2. **新增 `web-artifacts-builder` 内置 Skill**：
   - `SKILL.md` + `PROVENANCE.md` + `LICENSE` + `references/standalone-html-architecture.md` + `references/webapp-engineering-standards.md`；
   - 完整覆盖独立单文件富交互 HTML 网页制作与现代前端项目工程构建，明确禁用简陋 3 卡片/无样式原生控件/Emoji UI 图标，提供 CSS Token 体系、SVG 图表与交互状态、真实浏览器预览自检闭环。
3. **升级 `work-artifacts` 内置 Skill**：
   - 精简 `SKILL.md` frontmatter 摘要，避免系统提示词冗长；
   - 新增 `references/design-craft.md`，同步更新 `references/office-document.md`、`references/office-spreadsheet.md`、`references/office-presentation.md` 以匹配升级后的全部专业能力与美学规范。
4. **修复全入口按需 Skill 挂载**：
   - `work/harness.ts`：`WORK_DEFAULT_CAPABILITY_ASSIGNMENT.skill_refs = ["work-artifacts", "design-taste-frontend", "web-artifacts-builder", "research-report"]`，并在 `WORK_RUNTIME_PROMPT` 中补充网页与前端产物的按需 Skill 加载与真页面视觉复核指引。
   - `conversation/capability.ts`：`DEFAULT_ASSIGNMENTS.chat.skill_refs = ["design-taste-frontend", "web-artifacts-builder", "research-report"]`。
   - `expert-squad/builtin/advanced/expert-squad.jsonc`：为 `interface-designer` 与 `implementation-engineer` 挂载 `default/skill/design-taste-frontend` 与 `default/skill/web-artifacts-builder`。
   - 运行 `bun run packages/opencorvus/script/generate-builtin-skill-payload.ts` 重建内置 Skill 载荷。

---

### 2.3 Overlay UI 第三轮角落收尾

- `packages/overlay/src/styles/surfaces/floating-status-hud.css`：清除 3 处 `backdrop-filter: blur(...)`，对齐 Corvus Satin 低资源实色瓷感悬浮面与胶囊圆角。
- `packages/overlay/src/components/interactive-artifact/vega-embed.css`：彻底主题化 Vega 图表菜单按钮与弹出层，消除暗色模式白框与 4px 尖角。
- `packages/overlay/src/styles/surfaces/conversation.css`：补齐 `.subagent-progress-card` 的 `failed`、`blocked`/`waiting`、`completed` 语义状态视觉层次与事件行节奏。
- `packages/overlay/src/styles/surfaces/settings.css` & `PresentationArtifact.css`：打磨日志来源徽章、日志详情与讲者备注细节。

---

## 三、验收指标与验证计划

1. **Office 契约与真实 OfficeCLI 渲染验收**：
   - `bun test packages/opencorvus/test/work-artifact/office-document-plan.test.ts packages/opencorvus/test/work-artifact/office-spreadsheet-plan.test.ts` 全部通过（含新增主题、Callout、KPI 条带、安全公式、15 种数字格式、条件格式、多系列图表、PPTX 原生表格正向契约测试）。
   - 真实调用内置 `officecli.exe` 验证富样式 DOCX、含活公式财务模型 XLSX、含原生表格 PPTX 的完整 `author → inspect → validate → PNG/PDF render` 链路，并人工查看生成的真实渲染 PNG！
   - `bun run --cwd packages/opencorvus check:work-artifact-profile` 通过。
2. **Skill 载荷与默认能力挂载验收**：
   - `bun test packages/opencorvus/test/server/conversation-capability-route.test.ts packages/opencorvus/test/capability/native-skill-base.test.ts packages/opencorvus/test/expert-squad/shipped-skill-completeness.test.ts packages/opencorvus/test/frontmatter-yaml-engine.test.ts` 通过。
3. **Overlay UI 第三轮视觉与静态验收**：
   - `bun run --cwd packages/overlay check:css-tokens`、`check:i18n`、`typecheck`、`build` 通过。
   - 启动隔离本地服务 + 可见 GUI Chromium（`headless: false`）截取亮/暗双主题下的悬浮状态栏及弹层、多 Agent 卡片多状态（running/completed/failed/blocked）、Vega 图表交互菜单、日志查看器与演示文稿备注截图并人工视觉审查。
4. **文档索引与提交推送**：
   - 运行仓库文档索引检查；仅暂存本任务相关文件并干净提交、自动 merge & push 到 `origin/main`。
