# Office 目录实景预览、堆叠图表/财务建模/脚注升级、HTML 文件预览闭环与 Corvus Satin 第十八轮全站收口方案（Round 18）

> 日期：2026-12-11
> 状态：已完成（全项静态门禁、157 项 Office 契约单测、真实 OfficeCLI + Chromium 渲染逐页目视与 Light / Dark / Graphite 三主题 16 张可见 GUI 截图复核全部通过）

## Recall

### 用户原始要求
- 承接 Round 17 深度优化，用户继续要求：`好的，继续深入优化，并挖掘其他的P0/1`。
- 本轮覆盖 3 个核心闭环：
  1. **P0 视觉与体验闭环**：
     - 修复 DOCX 原生自动目录（`kind: "toc"`）在静态预览 PNG/PDF 中显示英文占位 `"Update field to see table of contents"` 的视觉断层：保留 `.docx` 内原生 Word 自动更新 TOC 域，同时在 `office-html-render.ts`（`layout@6`）中根据文档真实 `H1/H2/H3` 标题自动合成出版级目录大纲条目（层级缩进 + 虚线引导线）。
     - 补齐 `FilePreviewArtifact.tsx` 对 `text/html` 独立网页产物的安全 `Preview` / `Code` 切换视图（复用 `artifact.actions.preview` / `artifact.kind.code@1` 与 `iframe sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc`，与 Round 17 的 `ConversationArtifactInspector.tsx` 形成完整双入口闭环）。
  2. **P1 Office 引擎专业能力补齐（`work-artifact-office@25`）**：
     - **三格式统一堆叠图表**：DOCX / XLSX / PPTX 全部新增 `stackedColumn`、`percentStackedColumn`、`stackedBar`、`stackedArea`（XLSX 回读兼容 OfficeCLI 规范化名 `column_stacked` / `column_percentStacked` / `bar_stacked` / `area_stacked`）。
     - **XLSX 机构级财务建模增强**：新增 `section_rows`（多区块粗体浅底分段标题行，彻底打破平面单表感）、`cell_styles`（单格语义着色与 DOCX/PPTX 对齐）与 `validations`（原生 Excel 下拉列表，纯 `sheetN.xml` 写入零 VML 风险）。
     - **PPTX 演示文稿精雕**：表格单元格默认垂直居中（`valign: "middle"`）并新增 `merges`（`col_span`/`row_span` 合并单元格）；图形/文本框新增 `line_dash`（虚线/点线架构框）；图片新增 `rotation`。
     - **DOCX 长文档学术/研报能力**：段落支持原生 `footnote` 脚注（ZIP 白名单放行 `word/footnotes.xml`）。
  3. **P1 Overlay 全站 61 份样式表收口与主题预览色块对齐（Corvus Satin Round 18）**：
     - 同步 `settings.css`（`appearance-theme-card`）与 `tokens/design-language.css`（`--oc-theme-swatch-*`）中 `graphite`/`ivory`/`mist`/`sage` 的预览色块，与 Round 17 扁平羽缎令牌一致。
     - 现所有并行 Overlay 会话均已提交、`packages/overlay` 工作区完全干净，集中收口最后残留的 140+ 处 `--divider-soft` 弱边界（`settings.css` 51 处、`messages.css` 27 处、`conversation.css` 26 处、`inspector.css` 25 处、`card.css` 8 处、`composer.css` 6 处、`continuous-goal.css` 3 处、`cmdk.css` 2 处、`floating-status-hud.css` / `work-ledger.css` / `command-menu.css` / `feedback.css` 各 1 处），并在亮/暗/石墨三主题实景验收未审计的深度设置页（`Skill Library`、`MCP Connections`、`Memory & Context`、`Squad Market`、`General`、`Release Notes`）与多 Agent 右侧停靠栏。

### 验收指标与硬约束
- **单源实现与向后兼容**：所有 Office 新字段保持 `.optional()`；升级 `work-artifact-office@25` 并通过 `check:work-artifact-profile`、新增正向契约单测及真实 `officecli.exe` + Chromium 渲染逐页目视复核。
- **安全边界严格遵守**：按 `work-artifacts/references/security.md` 拒绝外部链接关系与 VML 遗留部件（XLSX 下拉验证纯 `sheetN.xml`，不引入 `vmldrawing.vml`；DOCX 仅引入纯内部 `word/footnotes.xml`）。
- **UI 视觉验收规范**：严禁 UI 自动化测试；通过独立隔离服务 + Windows Node.js Playwright 可见窗口（`headless: false`）在 **Porcelain Light**、**Obsidian Dark**、**Graphite Violet** 三主题逐张目视复核改后表面。
- **工作区安全**：严禁触碰并行任务遗留的未跟踪文件 `packages/opencorvus/src/memory/conversation-history.ts`，严禁 `--no-verify`。

### 已读资料与全仓搜索证据
- `packages/opencorvus/src/skill/builtin/work-artifacts/references/security.md`：明确禁止外部包关系与非白名单部件。
- 锁定版 `officecli.exe` 实测确认：`pptx/xlsx/docx` 支持 `stackedColumn`/`percentStackedColumn`/`stackedBar`/`stackedArea`（XLSX 回读返回 `column_stacked` 等规范 token）；`xlsx validation` 纯写 `sheet1.xml` 零额外 ZIP 部件；`docx footnote` 批量添加通过 `validate` 且保持段落正文回读不变；`pptx cell` 支持 `colspan`/`rowspan` 与垂直居中。
- `packages/overlay/src/components/interactive-artifact/FilePreviewArtifact.tsx`：当前 `kind === "text"` 直接走 `ResourceTextPreview`，未提供 `text/html` 沙箱实时预览。
- `packages/overlay/src/styles/surfaces/settings.css:5083-5117` & `tokens/design-language.css:263-270`：4 套次级主题预览卡片与标题栏色块仍停留在 Round 17 之前的旧色值。
- `rg -c -- "--divider-soft" packages/overlay/src/styles`: 精确定位全站最后 12 个含 `--divider-soft` 的样式文件，且 `git status --short -- packages/overlay` 确认完全无并行编辑冲突。

---

## 一、Round 18 实施矩阵

| 模块 | 优先级 | 核心改动 | 涉及文件 |
|---|---|---|---|
| **1. DOCX TOC 实景大纲预览 + `FilePreviewArtifact` HTML 实时预览** | P0 | `office-html-render.ts`（`layout@6`）自动将 `"Update field to see table of contents"` 占位替换为基于真实 `H1-H3` 标题的层次目录大纲（保留 `.docx` 内原生 Word TOC 域）；`FilePreviewArtifact.tsx` 为 `text/html`（或 `.html`/`.htm`）增加 `Preview` / `Code` 沙箱切换视图。 | `packages/opencorvus/src/work-artifact/office-html-render.ts`<br>`packages/overlay/src/components/interactive-artifact/FilePreviewArtifact.tsx`<br>`packages/opencorvus/test/work-artifact/office-native-lifecycle.test.ts` |
| **2. Office 引擎 P1 能力升级（`work-artifact-office@25`）** | P1 | 三格式新增 `stackedColumn`/`percentStackedColumn`/`stackedBar`/`stackedArea`；XLSX 新增 `section_rows`、`cell_styles`、`validations`；PPTX 表格默认 `valign: "middle"` + `merges`（`col_span`/`row_span`）、形状 `line_dash`、图片 `rotation`；DOCX 段落新增 `footnote`（ZIP 白名单放行 `word/footnotes.xml`）。 | `packages/opencorvus/src/work-artifact/{office-document,presentation,profile-registry}.ts`<br>`packages/opencorvus/src/tool/work-artifact.ts`<br>`packages/opencorvus/src/skill/builtin/work-artifacts/references/*.md`<br>`packages/opencorvus/src/work-artifact/qualification-matrix.generated.ts`<br>`packages/opencorvus/src/skill/builtin-payload.ts`<br>`packages/opencorvus/test/work-artifact/office-*-plan.test.ts` |
| **3. Overlay 主题色块对齐与全站最终 `--divider-soft` 收口** | P1 | 同步 `settings.css` 与 `design-language.css` 主题色块；全面收口 `settings.css`、`messages.css`、`conversation.css`、`inspector.css`、`card.css`、`composer.css`、`continuous-goal.css`、`cmdk.css`、`floating-status-hud.css`、`work-ledger.css`、`command-menu.css`、`feedback.css` 中残留结构性 `--divider-soft` 边框。 | `packages/overlay/src/styles/tokens/design-language.css`<br>`packages/overlay/src/styles/surfaces/{settings,messages,conversation,inspector,card,composer,continuous-goal,cmdk,floating-status-hud,work-ledger}.css`<br>`packages/overlay/src/styles/primitives/{command-menu,feedback}.css` |

---

## 二、实施与验收记录（已实测回填）

### 1. 静态门禁、类型检查与契约测试
- `bun run check:architecture-index`：`architecture-index ok — 20 current documents indexed, every link live`。
- `bun run --cwd packages/opencorvus check:work-artifact-profile`：`work-artifact-office@25` 矩阵与 `office.presentation@1` 校验通过；同步更新 `packages/opencorvus/src/skill/builtin-payload.ts`。
- `bun test packages/opencorvus/test/work-artifact/office-document-plan.test.ts packages/opencorvus/test/work-artifact/office-spreadsheet-plan.test.ts packages/opencorvus/test/work-artifact/office-presentation-plan.test.ts`：**157 pass / 0 fail**（191 expect() calls）。
- `bun run --cwd packages/opencorvus typecheck`：退出码 0（零错误）。
- `bun run --cwd packages/overlay check:css-tokens`：12,053 处引用、284 个全局令牌、61 份应用样式表与 455 份 TS/TSX 文件全部通过；全站 61 份应用样式表的结构性 `--divider-soft` 全部收口为 `--border`（仅保留 `markdown.css` 中 2 处正文 `<hr>` 分割线与 7 份主题令牌定义）。
- `bun run --cwd packages/overlay check:i18n`：`check:i18n ok (2 locales, 3709 top-level keys)`。
- `bun run --cwd packages/overlay typecheck && bun run --cwd packages/overlay build`：`tsc --noEmit`、`vite build` 与 `check:renderer-surface` 全部退出码 0。

### 2. 真实 OfficeCLI + Chromium 渲染逐页目视复核（v4）
- **DOCX（`round18-toc-footnote-stacked.docx`，3 页，`pagedjs@0.4.3; layout@6`）**：
  - Page 1：无页眉页脚封面（`first_page_different: true`）+ 3 列 KPI 卡片。
  - Page 2：静态目录占位 `"Update field to see table of contents"` 已替换为基于文档真实 `H1-H3` 标题合成的层级缩进与虚线引导线目录大纲（同时保留 `.docx` 内原生 Word 自动更新 TOC 域）。
  - Page 3：正文上标脚注 `¹` + `stackedColumn` 季度堆叠柱状图 + 页底分割线与脚注正文；目视发现 OfficeCLI HTML 附带浏览器回跳符号 `↩`，已在 `office-html-render.ts` 渲染期清除并复验消除。
- **XLSX（`round18-multisection-stacked.xlsx`，1 页，`xlsx-layout@8`）**：
  - 验证多区块分段标题行（`section_rows`）、单格语义高亮（`cell_styles`）、原生下拉列表验证（`validations`，纯 `sheetN.xml` 写入零 VML）与跨分段起点的 `stackedColumn` 图表（`start_row: 5`）。
  - 实测捕获并根治两项问题：（1）多区块图表使用 `start_row !== headerRow + 1` 时改用 OfficeCLI 原生 `series{N}.name` + `series{N}.values` 绑定，通过全部回读与 `validate` 检验；（2）目视发现 `summary_rows` 空单元格（`B7`/`B11`）存在底色与双底线断档，补齐空单元格底色与上下边框逻辑后复验为全宽连续汇总栏。
- **PPTX（`round18-dashed-merge-stacked.pptx`，1 页）**：
  - 虚线圆角分组框（`line_dash: "dash"`）+ 4 列跨列合并表头分组（`merges: [{ row: 2, col: 1, col_span: 4 }]`）+ 表格全格默认垂直居中 + 右侧千分位坐标轴 `stackedColumn` 堆叠图，零重叠、版式均衡。

### 3. Overlay 可见 GUI 三主题实景目视复核（16 张截图）
- 在独立隔离服务（`http://127.0.0.1:14799/ui`）以 Windows Node.js Playwright 可见窗口（`headless: false`，1440×900 @2x）分别采集并逐张目视复核：
  - **Porcelain Light**：`Appearance`（4 套次级主题预览色块与 Round 17 令牌完全一致）、`General`、`Skill Library`、`MCP Connections`、`Memory & Context`、`Squad Market`、`Release Notes` 及多智能体工作区。
  - **Obsidian Dark**：`Appearance`、`Skill Library`（含真实已安装技能列表与隔离告警卡片）、`Memory & Context` 与多智能体图表工作区。
  - **Graphite Violet**：`Appearance`（石墨紫预览卡片与实时画布 1:1 对齐）、`Skill Library`、`Memory & Context` 与多智能体图表工作区。
- 全 16 张截图均无弱边界断层、阴影双层叠加、对比度失衡或溢出瑕疵，验收完毕已停止隔离服务进程。
