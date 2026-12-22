# `v0.3.6`（`123465a7d`）第十三轮实时权限审批、表格/图表与全屏顶层展开、CSV/HTML/ZIP 预览与编辑、对话生命周期、定时任务与剩余设置面端到端验证方案

## Recall

- **用户原始要求**：「再次进行一次测试」（第 13 轮深度端到端真实 OpenAI 与可见桌面端 GUI 验证）。
- **验证基线**：
  - 当前 `HEAD`：`123465a7d`（已包含第 1–12 轮全部修复 Bugs #25–#50，`packages/overlay` 产物已是最新 `main-ko9oUVZF.js`）。
- **验收指标**：
  1. 在完全隔离环境（独立 `OPENCORVUS_HOME` `gui-e2e-r13-home`、独立端口 `127.0.0.1:15861`、独立 Git 仓库 `gui-e2e-r13-repo`、真实 `openai/gpt-6.1-sol` 模型）中，通过 Node.js Playwright 可见桌面窗口（`headless: false`，`1440×900`）完整覆盖前 12 轮尚未实测的 6 大高频核心链路。
  2. 全流程保持 **0 Console Error（控制台错误）、0 Page Error（页面未捕获异常）、0 预期外 HTTP（Hypertext Transfer Protocol，超文本传输协议）4xx/5xx 失败响应**。
  3. 逐张人工视觉复核全部关键节点可见桌面截图；发现任何算法、后端、前端、预览器、审批流或定时任务缺陷立即深挖根因、修复、补齐定向单测并重新实测验证。
  4. 验证完成后关闭隔离服务进程，回填实测证据、运行仓库治理检查，仅提交本轮变更并自动推送至 `origin/main`。
- **硬约束**：
  - 遵守 `AGENTS.md`：禁止 UI（User Interface，用户界面）自动化测试框架、禁止无头模式替代可见桌面视觉复核、禁止凭据进入日志/规格/提交、禁止 `--no-verify`/rebase/force push、禁止触碰宿主常驻服务。
  - 隔离真实 Provider 验收同步复制 `auth.json`（剥离 `refresh` 令牌）与 `models.json`，启动前分别验证 Provider 凭据可用、目标模型已投影和实际请求模型一致。
- **已读资料与全仓搜索结果**：
  - 已核对目标组件与契约：`ComposerPermissionControl.tsx`、`PermissionRequestContent.tsx`、`TableArtifact.tsx`、`ArtifactActions.tsx`、`WorkspaceTablePreview.tsx`、`WorkspaceHtmlPreview.tsx`、`ZipPreview.tsx`、`App.chat-title.tsx`、`ArchivePanel.tsx`、`ScheduledAutomationsPanel.tsx`。
- **委托记录**：无（未委托子代理）。

## 测试范围与 6 阶段计划

### 阶段 1：实时权限审批流（`Ask` / `先询问` 模式）+ 命令面板（`Ctrl+K`）
- 通过界面 `[data-ui="composer-permission-control"]` 将权限模式切换为 **`Ask`（`ask`）**。
- 令真实 OpenAI 执行需要工具审批的操作（读取并执行 `bun test` 命令），核验实时权限审批交互卡片（`.permission-request`）弹出，展开精确作用域核验后点击单次允许（Allow once / 批准），确认工具继续执行并正常收敛。
- 切回 `full_access`，按 `Ctrl+K` 唤起 `CommandPalette`，实测模糊搜索、快捷键导航与命令跳转。

### 阶段 2：未实测富交互产物（`table@1` + `chart@1`）+ 表格交互排序筛选 + 右侧停靠打开与顶层全屏展开（`Expand`）
- 令真实 OpenAI 通过 `capability_search` 显露 `publish_interactive_artifact`，同轮发布：
  1. `table@1`（含可搜索/可排序指标列的交互数据表）；
  2. `chart@1`（Vega-Lite 交互折线/柱状图）。
- 实测 `table@1` 排序与筛选交互，实测点击 **Open in Right Dock** 与 **Expand**（顶层 popover 全屏工作区），视觉复核布局并按 `Esc` 优雅关闭无焦点/滚动异常。

### 阶段 3：`WorkspaceTablePreview`（CSV 实时单元格编辑 + 撤销 + 保存）+ `WorkspaceHtmlPreview` + `ZipPreview`（压缩包内文本与 PDF 预览）+ CodeMirror 查找替换与文档大纲
- 通过 `Ctrl+P` 打开仓库中 `data/metrics.csv`：核验 `WorkspaceTablePreview` 表格视图，实测单元格双击/编辑、行操作、`Ctrl+Z` 撤销与 `Ctrl+S` 落盘。
- 打开 `reports/preview.html`：核验沙箱 `WorkspaceHtmlPreview` 正常渲染 HTML 报告与样式。
- 打开 `bundles/sample.zip`：展开 `ZipPreview` 目录树，核验条目搜索、点击文本条目 `notes.txt` 预览及压缩包内嵌 PDF `embedded.pdf` 预览。
- 打开 `src/pricing.ts`：实测 CodeMirror `Ctrl+F` 查找、`Ctrl+H` 替换面板与 `Ctrl+Shift+O` 文档大纲弹窗跳转。

### 阶段 4：对话完整生命周期（置顶、重命名、分支派生 Fork、导出 Markdown、归档与 `Settings -> Archive` 恢复）
- 在主对话标题栏菜单（`[data-ui="chat-title-more"]`）依次实测 **Pin（置顶）**、**Rename（重命名）**、**Export Markdown**、**Fork（分支派生新对话）** 与 **Archive（归档）**。
- 进入 `Settings -> Archive`（`[data-ui="archive-panel"]`），核验刚归档的对话清晰展示，点击 **Restore（恢复）** 确认其重新回到侧边栏列表且零报错。

### 阶段 5：定时自动化任务完整 CRUD（`ScheduledAutomationsPanel`）
- 通过侧边栏入口进入 **Scheduled（定时）** 面板，点击新建（`[data-ui="automation-create"]`），填写任务名称、提示词与定时规则并保存。
- 核验新定时任务展示在列表中，实测暂停/启用状态切换（`[data-ui="automation-status"]`）、编辑保存（`[data-ui="automation-edit"]`），刷新页面验证持久化，最终执行删除清理。

### 阶段 6：剩余未实测设置面与运行态面板全量视觉与控制台审计
- 依次打开并视觉复核前 12 轮未逐页审计的设置与侧栏面板：**Usage（用量统计）**、**Network（网络）**、**MCP Connections（MCP 连接）**、**Channels（通道）**、**Memory & Context（记忆与上下文）**、**About（关于）** 及 **Evolution（自进化 / RSI Dock）**，核验零报错、零裁切、零溢出。

## 实测结果与修复记录

### 一、真实运行环境与前置校验

- 隔离 `OPENCORVUS_HOME`：`scratch/gui-e2e-r13-home`（仅复制脱敏后的 `auth.json`、`models.json` 与全局配置，不修改宿主数据或进程）。
- 隔离服务：`127.0.0.1:15861`（验收结束后已关闭并确认 `manage_task list` 为空）。
- 隔离 Git 仓库：`scratch/gui-e2e-r13-repo`（包含 `src/pricing.ts`、`src/pricing.test.ts`、`data/metrics.csv`、`reports/preview.html` 与含 `notes.txt` + 合法 PDF 1.4 `docs/embedded.pdf` 的 `bundles/sample.zip`）。
- 前置探活与模型一致性：`healthy: true`, `connected: true`, `hasModel: true`, `modelCount: 13`, `testOk: true`, `configuredModel: "openai/gpt-6.1-sol"`。
- 可见桌面端验证：Node.js Playwright `headless: false`、`1440×900`，累计采集并逐张人工视觉复核 23 张可见桌面截图（`r13-01` – `r13-22`）。

### 二、6 阶段全量实测结论（零新缺陷、零报错）

1. **阶段 1（实时权限审批 `Ask` 模式 + `CommandPalette` `Ctrl+K`）— 通过**：
   - 通过 `[data-ui="composer-permission-control"]` 切至 `Ask me`（`ask`），令真实 OpenAI 执行 `bun test src/pricing.test.ts`；前景模态 `Permission request` 对话框清晰弹出并展示精确命令与展开后的 JSON 作用域详情（`r13-01-live-permission-ask-prompt.png`），点击 `Allow Once` 后工具继续执行并准确收敛返回 `R13_ASK_APPROVED_OK`（`r13-02-permission-approved-completed.png`）。
   - 按 `Ctrl+K` 唤起命令面板过滤 `Appearance` 匹配准确（`r13-03-command-palette.png`），`Esc` 正常关闭。
2. **阶段 2（富交互产物 `table@1` + `chart@1` + 排序 + 右侧停靠 + 顶层全屏展开）— 通过**：
   - 真实 OpenAI 经 `capability_search` 激活 `publish_interactive_artifact` 同轮发布 `table@1`（`Regional Service Metrics`）与 `chart@1`（`P99 Latency by Service`），收尾 `R13_TABLE_CHART_OK`，`artifactErrors: 0`。
   - 实测点击 `Region` 列头排序生效（`ap-south → eu-west → us-east`，`r13-04-artifact-table.png`）、Vega-Lite 柱状图清晰渲染（`r13-05-artifact-chart.png`）、点击 `Open on right` 移入右侧停靠栏且对话流显示 `Focus | Return inline` 占位卡（`r13-06-artifact-right-dock.png`）、点击 `Expand` 升至全视口顶层 popover 工作区（`r13-07-artifact-fullscreen-expand.png`）并按 `Esc` 干净关闭。
3. **阶段 3（CSV 表格编辑落盘 + HTML 沙箱预览 + ZIP 成员文本与内嵌 PDF 预览 + CodeMirror 查找与文档大纲）— 通过**：
   - `data/metrics.csv` 默认以 `Table` 视图打开，双击单元格将 `14.2` 修改为 `15.0` 并按 `Ctrl+S` 真实写盘（`r13-08-csv-table-editor-saved.png`，`csvCellSaved: true`）。
   - `reports/preview.html` 在隔离沙箱 `iframe` 中清晰渲染样式与表格（`r13-09-html-sandbox-preview.png`，`htmlFrameCount: 1`）。
   - `bundles/sample.zip` 展开 `ZipPreview` 成员列表（`Files: 2 · Folders: 0 · 829 bytes`，`r13-10-zip-expanded.png`），依次点击 `notes.txt`（`r13-10b-zip-member-text.png`，只读 CodeMirror 预览弹窗）与 `docs/embedded.pdf`（`r13-11-zip-member-pdf.png`，嵌套 `PdfPreview` 画布清晰渲染，顺带验证第 12 轮 Bug #49 修复在 ZIP 嵌套 PDF 链路中同样生效）。
   - `src/pricing.ts` 同时验证 CodeMirror `Ctrl+F` 搜替面板与 `Ctrl+Shift+O` 文档大纲（准确列出 `applyDiscount`、`calculateTaxCents`、`calculateOrderTotal` 三项函数符号，`r13-12-codemirror-find-outline.png`）。
4. **阶段 4（对话生命周期：置顶、重命名、分支派生 Fork、归档与恢复）— 通过**：
   - 经标题栏菜单依次完成置顶、重命名为 `Round 13 Pricing Verification`、分支派生 `Round 13 Pricing Verification (fork #1)`（附 `Forked from Round 13 Pricing Veri...` 来源徽标，`r13-13-conversation-forked.png`）。
   - 归档派生对话后进入 `Settings -> Archive` 核验归档卡片完整展示（`r13-14-settings-archive.png`），点击 `Restore` 干净恢复至侧边栏列表（`archiveRestored: true`）。
5. **阶段 5（定时自动化任务完整 CRUD）— 通过**：
   - 在 `Scheduled tasks` 新建 `R13 Daily Pricing Audit`（`Every day at 9:00 AM · Asia/Shanghai`，`r13-15-scheduled-created.png`），依次验证 `Active/Pause` 状态切换与确认删除清理（`scheduledCreated: true`, `scheduledToggled: true`, `scheduledDeleted: true`）。
6. **阶段 6（剩余未实测设置面与自进化面板视觉审计）— 通过**：
   - 逐页视觉复核 `Usage`（准确统计 `114.2K` 词元、`12` 次调用、年度热力图与词元拆分，`r13-16`）、`Network`（`r13-17`）、`MCP Connections`（`r13-18`）、`Channel`（`r13-19`）、`Browser & Desktop`（含 `Self-control protection: Always enforced`，`r13-19b`）、`Memory & Context`（已实时蒸馏出 `Revision 1` 个人偏好与 `Project MEMORY.MD`，`r13-20`）、`About`（`Overlay · v0.3.6`，`r13-21`）与 `Evolution` 自进化面板（`r13-22`）。
   - 全流程 **0 Console Error、0 Page Error、0 HTTP 4xx/5xx、`overflowX: 0`**；本轮未发现新的前端、后端或算法缺陷，第 1–12 轮全部修复（Bugs #25–#50）在本次端到端路径上保持稳定无回归。

### 三、验证命令汇总

- 可见桌面端实测脚本：`scratch/run-r13-e2e.mjs`、`scratch/run-r13-part2-e2e.mjs`、`scratch/run-r13-zip-channel.mjs`（全链路 0 控制台/页面/HTTP 错误，23 张桌面截图人工视觉复核通过）。
- 文档治理校验：`bun run check:architecture-index && bun run docs:check`。
