# Office 渲染 P0 越界修复、P1 专业能力补齐、HTML 产物实时预览与 Corvus Satin 全主题第十七轮改进方案（Round 17）

> 日期：2026-12-11
> 状态：已验收完成（全部 4 大模块 + 实测新挖掘的 3 项 Office P0 渲染/列宽/分页缺陷均已根治，Office 154 项契约测试与 7 张真实渲染 PNG 目视验收通过，Overlay 全静态门禁/生产构建及 Light/Dark/Graphite 三主题 16 张可见 GUI 截图复核全部通过）

## Recall

### 用户原始要求
- 在 Round 16 落地 Office P0+P1 视觉修复与多 Agent 角落改进后，用户要求：`继续深入调查仍未解决的问题` -> `好的，继续深入优化，并挖掘其他的P0/1`。
- 目标覆盖四个协同闭环：
  1. **网页与技能体验 P0 闭环**：补齐 `chat` 主助手对 `design-taste-frontend` / `web-artifacts-builder` 的按需引导、`work-artifacts` 的 `auto_detect` 元数据对齐，以及 Overlay 产物检视器对独立 `text/html` 网页产物的安全实时预览/源码切换视图。
  2. **Office 渲染器 P0 崩溃修复 + P1 专业能力补齐**：消除 `office-html-render.ts` 对宽/长 XLSX 表（合法 26 列 / 200 行范围内）的 `1600×2400` 强制报错；补齐 PPTX（10 种图表 + 主题默认色板 + 网格/圆角/单位格式 + 幻灯片渐变背景 + 原生连接线 `connector`）、XLSX（工作表 `tab_color`、单元格迷你图 `sparklines`、条件格式 `iconset`、CJK 列宽下限护栏）与 DOCX（`page_break`、`toc`、图表 `legend`/`data_labels`/`gridlines`/`roundedCorners`）。
  3. **Overlay 7 套主题 P0 缺陷修复与 Corvus Satin 统一**：修复 `graphite.css` 与 `vscode-dark.css` 暗色弹窗遮罩 `--ui-focused-popup-scrim` 使用 `--text-strong` 导致**反白雾霾**的 P0 Bug；修复 `graphite.css` `--surface-inset` 亮度倒挂与 `--shadow` 大于 `--shadow-lg` 倒挂；移除 `ivory`/`mist`/`sage`/`graphite` 残留的双层 `radial-gradient` 重绘背景与旧单层阴影；统一 `light`/`dark`/`vscode-dark` 的 `--task-bar-border-color`。
  4. **多 Agent 看板与未审计工作区边角第十七轮收口（Corvus Satin Round 17）**：在不触碰并行会话文件的严格前提下，清理 `mission-board.css`、`diff.css`、`changes.css`、`markdown.css`、`usage.css`、`automations.css`、`mailbox.css`、`side-chat.css`、`dialog.css`、`workspace.css`、`empty-state.css` 中的弱 `--divider-soft` 边界，提升暗/浅/石墨多主题清晰度。

### 验收指标与硬约束
- **严格零并行冲突**：绝不修改当前工作区中其他并行会话的未提交文件（含 `InlineToolPart.tsx`、`SubagentConversationPanel.tsx`、`SubagentProgressGrid.tsx`、`en-US.json`、`zh-CN.json`、`card.css`、`chat-bubble.css`、`conversation.css`、`inspector.css` 等）。HTML 实时预览复用既有国际化键 `artifact.actions.preview` 与 `artifact.kind.code@1`，不改写 i18n JSON。
- **单源实现与向后兼容**：所有 Office 新增 Schema 字段 `.optional()`，升级修订号至 `work-artifact-office@24`，同步更新技能参考文档与生成文件，通过 `check:work-artifact-profile` 与正向契约单测，并真实运行 `officecli.exe` + Chromium 生成宽表/长表 XLSX、带连接线+渐变+瀑布图 PPTX、带目录+分页+带标签图表 DOCX 进行逐页目视验收。
- **UI 验收规范**：严禁新增、修改或运行任何 UI 自动化测试；通过独立隔离服务 + Windows Node.js Playwright 可见窗口（`headless: false`）在 **Porcelain Light**、**Obsidian Dark** 与 **Graphite Dark** 主题下逐张目视复核所有改后表面（含 Graphite 弹窗遮罩、Mission Board、Usage、Scheduled Automations、Markdown/Diff 等）。
- **工作区安全与自动提交推送**：全量静态门禁、单测、生产构建与视觉复核完成后，仅暂存本任务文件与精确单行 README 索引，干净提交并推送到 `origin/main`。

### 已读资料与全仓搜索证据
- `packages/opencorvus/src/agent/primary-assistant-registry.ts`：`CHAT_RUNTIME_PROMPT` 挂载了 `design-taste-frontend` 与 `web-artifacts-builder`（见 `conversation/capability.ts:23`）却未提及，导致 Chat 对话制作网页易跳过前端技能。
- `packages/overlay/src/components/ConversationArtifactInspector.tsx:98, 410-427`：`text/html` 直接走 `<CodeArtifact>` 显示纯源码；同包 `McpAppArtifact.tsx:516, 752` 已验证 `iframe` + `srcdoc` + `sandbox="allow-scripts"` 安全模式。
- `packages/opencorvus/src/work-artifact/office-html-render.ts:244`：`box.width > 1600 || box.height > 2400` 硬抛错，与 `profile-registry.ts:34-35` 允许的 `26 cols × 200 rows` 冲突。
- `packages/opencorvus/src/work-artifact/{presentation.ts,office-document.ts}` 及锁定版 `officecli.exe help` 实测确认原生支持 PPTX `background` 渐变、`connector`、10 类 `chart`，XLSX `tabColor`/`sparkline`/`iconset`，DOCX `pagebreak`/`toc`/图表 `legend`+`dataLabels`。
- `packages/overlay/src/styles/cascade/{graphite,vscode-dark,ivory,mist,sage,light,dark}.css`：`graphite.css:28` 与 `vscode-dark.css:50` 弹窗遮罩误混白色 `--text-strong`；`graphite.css:12` `--surface-inset` 亮于 `--surface` 且 `L48` `--shadow` 大于 `--shadow-lg`；4 套次级主题仍残留 `radial-gradient` 背景与旧阴影；`light.css:100` / `dark.css:107` 任务栏边框使用 `--divider-soft`。
- 未被并行会话触及的表面样式共检出 70+ 处 `--divider-soft` 结构边界：`mission-board.css`（10）、`diff.css`（7）、`changes.css`（5）、`markdown.css`（12）、`usage.css`（9）、`automations.css`（4）、`mailbox.css`（4）、`side-chat.css`（3）、`dialog.css`（4）、`workspace.css`（13）、`empty-state.css`（1）。

---

## 一、四大优化模块实施清单

| 模块 | 优先级 | 核心改动 | 涉及文件 |
|---|---|---|---|
| **1. Chat 网页技能引导 + `work-artifacts` 元数据 + HTML 实时预览** | P0 | `CHAT_RUNTIME_PROMPT` 补充 `design-taste-frontend` / `web-artifacts-builder` 按需加载引导；`work-artifacts/SKILL.md` 补齐 `auto_detect`；`ConversationArtifactInspector.tsx` 为 `text/html` 增加安全的 `Preview` / `Code` 切换视图（`iframe` `srcdoc` + `sandbox="allow-scripts"` + `referrerPolicy="no-referrer"`，默认优先实时预览并可一键切源码/全屏展开）。 | `packages/opencorvus/src/agent/primary-assistant-registry.ts`<br>`packages/opencorvus/src/skill/builtin/work-artifacts/SKILL.md`<br>`packages/overlay/src/components/ConversationArtifactInspector.tsx`<br>`packages/overlay/src/styles/surfaces/workspace.css` |
| **2. Office 渲染器 P0 越界修复 + P1 专业能力补齐** | P0 / P1 | **P0**：`office-html-render.ts` 对超宽 XLSX 自动等比 CSS `zoom` 收纳进 `<= 1600px` 视口，并将长工作表安全高度上限提升至 `6400px`（`xlsx-layout@8`），彻底消除合法宽/长表验证崩坏。<br>**P1 PPTX**：`ChartElement` 扩展至 10 种图表 + 可选 `colors` 自动默认专业色板 + `gridlines`/`roundedCorners`/`disp_units`/`axis_num_fmt`；新增幻灯片 `background_gradient` 与原生 `kind: "connector"`（直线/折线/曲线箭头）。<br>**P1 XLSX**：新增 `tab_color`、`sparklines`（折线/柱状/盈亏迷你图）、条件格式 `iconset`、CJK 列宽智能保底。<br>**P1 DOCX**：新增 `kind: "page_break"`、`kind: "toc"`，扩展图表 `legend`/`data_labels`/`gridlines`/`roundedCorners`。 | `packages/opencorvus/src/work-artifact/office-html-render.ts`<br>`packages/opencorvus/src/work-artifact/office-document.ts`<br>`packages/opencorvus/src/work-artifact/presentation.ts`<br>`packages/opencorvus/src/work-artifact/profile-registry.ts`<br>`packages/opencorvus/src/tool/work-artifact.ts`<br>`packages/opencorvus/src/skill/builtin/work-artifacts/references/*.md`<br>`packages/opencorvus/src/work-artifact/qualification-matrix.generated.ts`<br>`packages/opencorvus/src/skill/builtin-payload.ts`<br>`packages/opencorvus/test/work-artifact/*.test.ts` |
| **3. Overlay 全 7 套主题 P0 Bug 修复与 Corvus Satin 对齐** | P0 | 修复 `graphite.css` 与 `vscode-dark.css` 弹窗遮罩反白 Bug；修复 `graphite.css` `--surface-inset` 亮度倒挂与阴影层级倒挂；清理 `ivory`/`mist`/`sage`/`graphite` 遗留双层 `radial-gradient` 背景与旧玻璃底色，升级双层瓷感环境阴影；统一 `light`/`dark`/`vscode-dark` 的 `--task-bar-border-color` 至 `--border`/`--border-strong`。 | `packages/overlay/src/styles/cascade/{light,dark,graphite,ivory,mist,sage,vscode-dark}.css` |
| **4. 多 Agent 看板与未审计工作区表面 Round 17 收口** | P1 | 全面升级 11 个无并行冲突表面样式表中的结构性 `--divider-soft` 边框/分隔线至清晰 `--border`（含 `mission-board` 看板泳道徽标/卡片/按钮、`diff`/`changes` 差异面板与槽线、`markdown` 表格/引用/大纲、`usage` 指标卡与图表底线、`automations`/`mailbox`/`side-chat`/`dialog`/`workspace`/`empty-state` 结构边界）。 | `packages/overlay/src/styles/surfaces/{mission-board,diff,changes,markdown,usage,automations,mailbox,side-chat,dialog,workspace,empty-state}.css` |

---

## 二、实施与验收记录

### 1. 实测过程中额外挖掘并根治的 3 项 P0 缺陷
1. **XLSX `.sheet-slider { overflow: hidden }` 屏捕 35 行截断 Bug**：`office-html-render.ts` 仅在 `@media print` 解除 `.sheet-slider` 高度与裁剪限制，导致所有超过 ~35 行（1200px）的工作表 PNG 下半部全白截断。已将该规则同步提升至屏幕渲染样式并动态放宽宽表视口（`xlsx-layout@8`，宽上限 `3200px`、高上限 `6400px`），实测 12 列 × 72 行 + 侧边折线图全部 72 行完整锐利呈现至底部 `全集团合计`。
2. **XLSX 公式/货币/CJK/AutoFilter 列宽下限溢出 Bug**：未手填 `column_widths` 时，OfficeCLI `autofit` 对加粗 11pt 公式汇总列（如 `13,838`）给出 `width=8.00` 引发 `numeric_overflow`，对 `auto_filter` 中文表头导致 `▼` 换行。已在 `office-document.ts` 增加面向公式、货币、CJK 宽字与 AutoFilter 按钮的智能最小列宽护栏，实测 0 溢出且中文表头单行利落。
3. **DOCX `page_break` 空白页 Bug**：OfficeCLI 为独立分页段落输出空 `.page` 载体，导致 Paged.js 在封面与目录之间多渲染 1 张空白页。已在 `office-html-render.ts` 过滤空分页载体 `.page`，实测 3 页结构（封面 → 目录 → 正文图表）零空白页。

### 2. Office 契约测试与真实 OfficeCLI + Chromium 逐页目视复核
- **正向契约测试**：`office-document-plan.test.ts`、`office-spreadsheet-plan.test.ts`、`office-presentation-plan.test.ts` -> **154 pass / 0 fail**（186 assertions）；同步修复 `office-native-lifecycle.test.ts` 中 2 处过期布局版本断言（`xlsx-layout@8`、`layout@5`）。
- **Profile & Skill 注册表校验**：`check:work-artifact-profile` 通过（`work-artifact-office@24`），`qualification-matrix.generated.ts` 与 `skill/builtin-payload.ts` 已同步重生。
- **真实 OfficeCLI + Chromium 渲染 7 张 PNG 目视复核全部通过（0 errors，0 issues）**：
  - `xlsx-page-1.png`：12 列 × 72 行全高无裁剪（第 1 行至第 72 行 `全集团合计` 含双底线完整清晰）+ 右侧斜标折线图无重叠。
  - `xlsx-page-2.png`：`核心业务大区 ▼` 单行无换行、红绿灯图标集（`3trafficLights1`）、浅冰蓝数据条与原生折线/柱状迷你图（`sparklines`）同屏清晰呈现。
  - `docx-page-1.png` / `docx-page-2.png` / `docx-page-3.png`：首页无眉脚封面 + 显式分页零空白页 + 第 2 页原生 `目录` TOC + 第 3 页 `H1` 与原生柱状图。
  - `pptx-slide-1.png` / `pptx-slide-2.png`：深蓝渐变封面 + 3 张圆角架构卡 + 2 条原生矢量箭头连接线（`connector`）；第 2 页无显式配色自动采用专业主题色板的原生瀑布桥接图（`waterfall`）与页脚 `2 / 2`。

### 3. Overlay 静态门禁、生产构建与 Light / Dark / Graphite 三主题可见 GUI 视觉复核
- **静态检查与生产构建全部通过（exit 0）**：
  - `bun run check:architecture-index`（20 篇当前架构文档索引一致）
  - `bun run --cwd packages/overlay check:css-tokens`（12,053 引用、284 无环令牌、61 样式表、455 TS/TSX 全量通过）
  - `bun run --cwd packages/overlay check:i18n`（2 语言、3,709 键值完整；HTML 实时预览零改动 i18n JSON）
  - `bun run --cwd packages/overlay typecheck`（0 错误）
  - `bun run --cwd packages/overlay build`（`vite build` + `check:renderer-surface` 通过）
- **独立隔离服务（`http://127.0.0.1:14799/ui`）+ Windows Node.js Playwright 可见窗口（`headless: false`）逐张目视复核（16 张，覆盖 Porcelain Light / Obsidian Dark / Graphite Violet 三主题）**：
  - `01-appearance-themes-graphite` & `03-command-palette-scrim-graphite`：Graphite Violet 背景彻底去除旧版渐变光斑，暗色弹窗遮罩由泛白雾霾修复为深色 `rgb(10 8 14 / 0.56)` 压暗遮罩，`--surface-inset` 正确内凹且阴影层级清晰。
  - `02-mission-board-{light,dark,graphite}`：多 Agent Missions 看板搜索框、项目选择器、分段切换与空状态卡三主题边框轮廓统一利落。
  - `04-workspace-conversation-{light,dark,graphite}`：多 Agent 对话流、图表自动主题适配、任务栏边界与浮动输入区三主题均清晰自然。
  - `05-settings-usage-{light,dark,graphite}` & `06-settings-scheduled-{light,dark,graphite}`：Usage 五列 KPI 分隔线、热力图与 Scheduled tasks 建议卡片在亮/暗/石墨三主题下层次分明。
