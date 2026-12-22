# `v0.3.6`（`01a0af2c7`）第十八轮多模态图片上传与实机识图、`QueueDock` Steer 实时插队、PDF/ZIP/HTML/CSV 预览与表格行内编辑、指令面板与会话归档恢复、定时任务 CRUD、用量/记忆/自进化设置面及 `1280×720` 笔记本视口端到端验证方案

## Recall

- **用户原始要求**：「再次进行一次测试」（第 18 轮深度端到端真实 OpenAI 与可见桌面端 GUI 验证）。
- **验证基线**：
  - 当前 `HEAD`：`01a0af2c7`（已包含第 1–17 轮全部修复 Bugs #25–#54，其中 Bug #54 根治了折行 `.oc-segmented` 同心外圆角畸变）。
  - 注意工作区中并行任务文件 `specs/records/2026-12/2026-12-15-ultra-long-horizon-24h-pinn-ab-study.md` 存在未提交改动，本轮必须完整保留，不得触碰或混入提交。
- **验收指标**：
  1. 在完全隔离环境（独立 `OPENCORVUS_HOME` `gui-e2e-r18-home`、独立端口 `127.0.0.1:15866`、独立 Git 仓库 `gui-e2e-r18-repo`、真实 `openai/gpt-6.1-sol` 模型）中，使用 Node.js Playwright 可见桌面窗口（`headless: false`，`1440×900` 主测 + `1280×720` 笔记本视口回归）完整覆盖 6 大高风险交互链路。
  2. 全流程保持 **0 Console Error（控制台错误）、0 Page Error（页面未捕获异常）、0 预期外 HTTP（Hypertext Transfer Protocol，超文本传输协议）4xx/5xx 失败响应**。
  3. 逐张人工视觉复核全部关键节点可见桌面截图；若发现任何前端布局、交互、本地化、多模态附件、预览器或后端状态缺陷，立即做根因分析、修复、构建并重启复测。
  4. 验证完成后关闭隔离服务进程，回填实测证据、通过仓库治理检查，仅提交本轮文件并自动推送至 `origin/main`。
- **硬约束**：
  - 严格遵守 `AGENTS.md`：禁止 UI（User Interface，用户界面）自动化测试框架、禁止无头模式替代可见桌面视觉复核、禁止凭据进入日志/规格/提交、禁止 `--no-verify`/rebase/force push、禁止触碰宿主常驻服务与并行任务未提交改动。
  - 隔离真实 Provider 验收同步投影 `auth.json`（剥离 `refresh` 令牌）与 `models.json`，启动前分别验证 Provider 凭据可用、目标模型已投影和实际请求模型完全一致。
- **已读资料与全仓搜索结果**：
  - 已核对目标组件与契约：`ChatComposer.tsx`、`QueueDock.tsx`、`PdfPreview.view.tsx`、`ZipPreview.tsx`、`WorkspaceHtmlPreview.tsx`、`WorkspaceTablePreview.tsx`、`CommandPalette.tsx`、`ArchivePanel.tsx`、`scheduled-automations/views.tsx`、`MemoryContextPanel.tsx`、`UsagePanel.tsx`、`RsiGenomePanel.tsx`。
- **委托记录**：无（未委托子代理）。

## 测试范围与 6 阶段计划

### 阶段 1：多模态图片上传与真实 OpenAI 识图 + `ImagePreview` 灯箱 + `QueueDock` `Steer`（`next_step`）插队
- 在隔离仓库生成带清晰文字标记的真实 PNG 图像 `assets/r18-telemetry-badge.png`，通过输入区真实文件上传控件附带上传，验证缩略图预览芯片渲染，发送给真实 `openai/gpt-6.1-sol` 读图并核验回复。
- 点击对话内已发送图片触发 `ImagePreview` 全屏灯箱复核缩放与关闭。
- 发起 12s 命令流式运行期间排队消息，展开 `QueueDock` 点击 **`[data-ui="queue-dock-steer"]`** 提升至 `Steer`（`next_step`）通道，视觉复核 `Steer` 徽章与顺畅收敛。

### 阶段 2：全套富工作区文件预览（`PdfPreview` + `ZipPreview` + `WorkspaceHtmlPreview` + `WorkspaceTablePreview` 行内编辑保存）
- 经 `Ctrl+P`（`QuickOpenDialog`）依次打开真实 `docs/r18-report.pdf`（核验 PDF 渲染与缩略图切换）、`artifacts/r18-pack.zip`（核验压缩包树并点击内部 `data/summary.json` 预览）、`preview/r18-card.html`（核验实时 HTML 预览）、`data/r18-metrics.csv`（核验表格预览并编辑单元格保存写回磁盘）。

### 阶段 3：`ConversationTurnUsagePopover` 遥测弹层 + `CommandPalette`（`Ctrl+K`）实时筛选与跳转
- 点击助手回复下方词元统计按钮展开 `ConversationTurnUsagePopover`，视觉复核词元分解与模型切换分段控件（同步复核 Bug #54 在该消费端的表现）。
- 按 `Ctrl+K` 打开 `CommandPalette`，实时检索 `"Usage"` 视觉复核分组菜单并通过键盘/点击跳转。

### 阶段 4：会话生命周期（重命名 -> 归档 -> `ArchivePanel` 检索与恢复）+ `ScheduledAutomationsPanel` 增改切删
- 新建测试会话 -> 重命名 -> 从侧栏归档 -> 在设置 `Archive`（`ArchivePanel`）中搜索该会话、截图复核并点击 `[data-ui="archive-restore"]` 还原回活态侧栏。
- 打开 `Scheduled`（`ScheduledAutomationsPanel`）经表单创建真实定时任务 `Round 18 Daily Check`，核验列表渲染、切换启停开关 `[data-ui="automation-status"]` 并干净删除。

### 阶段 5：真实数据驱动设置面（`UsagePanel` + `MemoryContextPanel` + `RsiGenomePanel`）+ 右侧 `ProblemsPanel` 与 `ProjectDeliveries`
- 逐一打开并人工复核真实 OpenAI 对话产生数据后的 `Usage`（图表与汇总表）、`Memory & Context`（全局偏好/项目记忆/习惯质检）与 `Evolution`（自进化面板），并在主工作台打开右侧 `Problems` 与 `Deliveries` 面板。

### 阶段 6：`1280×720` 标准笔记本视口 + `zh-CN` + `Light` 浅色主题全表面响应式回归
- 将可见桌面窗口视口调整至 `1280×720`，切换 `zh-CN` + `浅色` + `标准（100%）`，复核主对话+右侧审阅栏、设置 `模型服务商`（`Providers`）与 `浏览器与桌面`（`Browser & Desktop`），核验 `overflowX === 0`、中文全覆盖与 0 控制台/页面/HTTP 报错。

## 实测结果与修复记录

### 1. 环境与真实 Provider 预检
- **隔离运行环境**：独立 `OPENCORVUS_HOME`（`gui-e2e-r18-home`）、独立端口 `127.0.0.1:15866`、独立 Git 仓库 `gui-e2e-r18-repo`（内置真实 PNG、PDF 1.4、ZIP、HTML、CSV、TypeScript 资产）。
- **模型目录与凭据投影**：同步投影剥离 `refresh` 令牌的 `auth.json` 与 `models.json`；启动前通过预检验证：`/global/health` 正常、`/config` 与 `/provider` 返回 HTTP 200、`openai` 已连接（`connected: true`）、配置模型 `openai/gpt-6.1-sol` 且权限模式 `full_access`、目标模型已投影（`hasTargetModel: true`，13 个目录条目）。
- **全流程错误统计**：**0 Console Error（控制台错误）、0 Page Error（页面未捕获异常）、0 预期外 HTTP（Hypertext Transfer Protocol，超文本传输协议）4xx/5xx 失败响应**。

### 2. 六大阶段实测与 18 张可见桌面截图人工复核结果

| 阶段 | 验证场景 | 核心实测事实 | 人工视觉复核结论 |
| --- | --- | --- | --- |
| 阶段 1 | 多模态 PNG 上传与真实 OpenAI 识图 + `ImagePreview` 灯箱 + `QueueDock` `Steer`（`next_step`）插队 | 通过 `input[data-ui="composer-file-input"]` 上传 `assets/r18-telemetry-badge.png`（缩略图预览正常）；真实 `openai/gpt-6.1-sol` 准确读出图内文字（`R18 PASS 42`、`STATUS: GREEN · LATENCY 18ms`）并回复 `R18_VISION_OK`；点击气泡内图片展开 `ImagePreview` 全屏灯箱（`640 × 320 px`、缩放控件、Esc 关闭）；12s 命令执行中排队消息并点击 `[data-ui="queue-dock-steer"]` 提升至 `next_step`（`Steer` 徽章），成功在运行轮次中途注入 `Steered`（中文化后 `本轮补充`）并收敛 `R18_STEER_BASE_OK R18_STEERED_OK` | `r18-01`、`r18-02`：多模态识图、灯箱居中缩放与 `Steer` 实时插队交互零瑕疵 |
| 阶段 2 | 富工作区预览四件套（`PdfPreview`、`ZipPreview`、`WorkspaceHtmlPreview`、`WorkspaceTablePreview` 行内编辑） | `docs/r18-report.pdf` 完整渲染 PDF 画布与左侧缩略图栏（`pdfCanvasCount: 2`）；`artifacts/r18-pack.zip` 展开成员表并点击 `data/summary.json` 弹出只读代码预览弹窗（`Read member 1: data/summary.json`，完整语法高亮）；`preview/r18-card.html` 在宿主原生 DPI（`dpr: 1.5`，`viewport: null`）下于 `WorkspaceHtmlPreview` 沙盒 `iframe` 内按 `innerW === scrollW === 395px` 完整无裁切渲染；`data/r18-metrics.csv` 在 `WorkspaceTablePreview` 中行内将 `degraded` 改为 `recovered` 并 `Ctrl+S` 写回磁盘（`csvCellEditedAndSaved: true`） | `r18-03`–`r18-06`：四类预览器工具栏、模态阅读器、HTML 沙盒预览与表格编辑全部清晰稳定 |
| 阶段 3 | `ConversationTurnUsagePopover` 遥测弹层 + `CommandPalette`（`Ctrl+K`） | 点击轮次用量按钮展开 `Model usage for this turn`（`14.4K Token · $0`、`openai/gpt-6.1-sol`、Input/Output/Reasoning/Cache 明细完整）；`Ctrl+K` 打开 `CommandPalette` 检索 `"Usage"` 实时过滤出 `COMMANDS -> Usage · Settings` | `r18-07`、`r18-08`：弹层锚点、数据对齐与命令面板快捷键脚标清晰无遮挡 |
| 阶段 4 | 会话生命周期（重命名 -> 归档 -> `ArchivePanel` 恢复）+ `ScheduledAutomationsPanel` 增改切删 | 经侧栏溢出菜单 `[data-ui="chat-row-rename"]` 将测试会话重命名为 `R18 Archive Target Chat`，再经 `[data-ui="chat-row-archive"]` 归档；在设置 `Archive` 中查验归档卡片并点击 `[data-ui="archive-restore"]` 还原至活态侧栏（`restoredInSidebar: true`）；在 `Scheduled tasks` 新建 `Round 18 Daily Check`（`automationCreated: true`）、切换启停（`automationToggled: true`）并删除（`automationDeleted: true`） | `r18-09`、`r18-10`：归档列表与定时任务详情卡片（元信息网格、Prompt、运行历史）排版整洁 |
| 阶段 5 | 真实数据设置面（`UsagePanel` + `MemoryContextPanel` + `RsiGenomePanel`）+ 右侧 `ProblemsPanel` & `ProjectDeliveries` | `Usage` 展示本轮真实统计（`80.7K Total Token`、`13 API calls`、`100% Pricing coverage`、年度活动热力点阵图与 Input/Output/Reasoning/Cache 分解条）；`Memory & Context` 展示个人偏好、全局习惯交付质检（`Auto-repair` / `2 tries`）与项目 `MEMORY.MD`（`Revision 4`）；`Evolution` 面板及右侧 `Problems` / `Deliverables` 均正常渲染 | `r18-11`–`r18-14`、`r18-14b`：图表、热力图、记忆卡片与空态提示均清晰平衡 |
| 阶段 6 | `1280×720` 标准笔记本视口 + `zh-CN` + `Light` 浅色回归 | 视口切换至 `1280×720`、`zh-CN`、`Light`、`Standard（100%）`，复核设置 `模型服务商`、`浏览器与桌面` 及主对话 + 右侧 `审阅` 面板，三处均保持 `overflowX === 0`，第 17 轮修复的 Bug #54（多行 `.changes-status-filter` 同心圆角）与 Bug #51（窄栏 `FloatingStatusHud` 胶囊）在 `1280×720` 下持续稳健 | `r18-15`–`r18-17`：零水平溢出、零截断遮挡、全界面中文本地化完整 |

### 3. 排查说明与结论
- 本轮验证期间对两处测试现象做了源码与实机根因核实，均确证为测试脚本细节而非产品缺陷：
  1. 首次在 `preview/r18-card.html` 点击文本匹配 `Preview` 时误命中了同名为 `preview` 的目录面包屑按钮（`在文件树中定位 preview`），改用 `.oc-segmented__item` 精确点击 `预览` 后正常呈现。
  2. Playwright 顶层强设 `viewport`（`deviceScaleFactor: 1`）在 Windows `150%` 系统 DPI 下会使无 `allow-same-origin` 的隔离沙盒 `srcdoc` `<iframe>` 按 `1.5×` 物理宽度（`592px`）布局；改用宿主原生 DPI（`viewport: null`，`parentDpr === innerDpr === 1.5`）复测后实测 `frameRectW: 394.67px`、`innerW === scrollW === 395px`，渲染完全正常。
- **本轮结论**：**0 新增产品/算法/界面缺陷**，6 大验证链路与 18 张可见桌面截图全部通过。
