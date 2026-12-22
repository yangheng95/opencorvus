# `v0.3.6`（`1ab71101b`）第十四轮权限拒绝/永久放行与撤销、交互提问与四大重型产物渲染器、Office 三件套预览、全局搜替、Git 块级暂存与真实 Mission 多代理编排端到端验证方案

## Recall

- **用户原始要求**：「再次进行一次测试」（第 14 轮深度端到端真实 OpenAI 与可见桌面端 GUI 验证）。
- **验证基线**：
  - 当前 `HEAD`：`1ab71101b`（已包含第 1–13 轮全部修复 Bugs #25–#50，`packages/overlay` 最新产物 `main-ko9oUVZF.js`）。
- **验收指标**：
  1. 在完全隔离环境（独立 `OPENCORVUS_HOME` `gui-e2e-r14-home`、独立端口 `127.0.0.1:15862`、独立 Git 仓库 `gui-e2e-r14-repo`、真实 `openai/gpt-6.1-sol` 模型）中，通过 Node.js Playwright 可见桌面窗口（`headless: false`，`1440×900`）覆盖前 13 轮尚未实测的 6 大高风险重型链路。
  2. 全流程保持 **0 Console Error（控制台错误）、0 Page Error（页面未捕获异常）、0 预期外 HTTP（Hypertext Transfer Protocol，超文本传输协议）4xx/5xx 失败响应**。
  3. 逐张人工视觉复核全部关键节点可见桌面截图；若在 Univer 表格、Cytoscape 拓扑图、Timeline 时间轴、Candlestick K 线、Office 三件套（`.docx`/`.xlsx`/`.pptx`）、权限拒绝/持久规则、全局搜替、Git 块级暂存或真实 Mission 多代理编排中发现任何缺陷，立即深挖根因、修复、补齐定向单测并重新实测。
  4. 验证完成后关闭隔离服务进程，回填实测证据、运行仓库治理检查，仅提交本轮变更并自动推送至 `origin/main`。
- **硬约束**：
  - 遵守 `AGENTS.md`：禁止 UI（User Interface，用户界面）自动化测试框架、禁止无头模式替代可见桌面视觉复核、禁止凭据进入日志/规格/提交、禁止 `--no-verify`/rebase/force push、禁止触碰宿主常驻服务。
  - 隔离真实 Provider 验收同步复制 `auth.json`（剥离 `refresh` 令牌）与 `models.json`，启动前分别验证 Provider 凭据可用、目标模型已投影和实际请求模型一致。
- **已读资料与全仓搜索结果**：
  - 已核对目标组件与契约：`SpreadsheetArtifact.tsx`、`NetworkArtifact.tsx`、`TimelineArtifact.tsx`、`CandlestickArtifact.tsx`、`OfficePreview.tsx`、`WorkspaceSearchPanel.tsx`、`FileChangesView.tsx`、`MissionBoard.tsx`、`MissionCreateDialog.tsx`、`PermissionsPanel.tsx`。
- **委托记录**：无（未委托子代理）。

## 测试范围与 6 阶段计划

### 阶段 1：`Ask` 权限拒绝恢复（`Reject`）+ 精确范围永久放行（`Always Allow Exact Scope`）自动复用 + `PermissionsPanel` 撤销规则
- 切至 **`Ask me`** 模式，触发真实 OpenAI 请求执行 shell 命令并点击 **`Reject`**，核验模型优雅收敛无卡死/无未捕获异常。
- 发起第二次 `bun test src/pricing.test.ts` 请求并点击 **`Always Allow Exact Scope`**，确认放行并完成。
- 立即发起第三次完全相同的 `bun test src/pricing.test.ts` 请求，核验 **0 弹窗直接自动执行**。
- 进入 `Settings -> General -> Approvals & history -> Saved approvals`，视觉复核已持久化规则并点击删除/撤销清理。

### 阶段 2：实时交互提问（`question` 工具）+ 4 类未实测重型懒加载产物渲染器（`spreadsheet@1` Univer + `network@1` Cytoscape + `timeline@1` + `candlestick@1`）
- 令真实 OpenAI 调用 `question` 工具向用户发起交互式选择题，视觉复核 `QuestionRequestContent` 弹窗/卡片、选中选项提交并核验模型读取答案继续完成。
- 令真实 OpenAI 通过 `capability_search` 显露 `publish_interactive_artifact` 依次发布：
  1. `spreadsheet@1`（Univer Sheets 6.1MB 懒加载包）；
  2. `network@1`（Cytoscape 443KB 拓扑图）；
  3. `timeline@1`（554KB 时间轴）；
  4. `candlestick@1`（205KB OHLCV K 线图）。
- 逐一滚入视口截图视觉复核，严查 Rollup 打包顺序/ESM 求值/Worker/样式缺陷（零 `.msg-artifact-render-error`、零页面异常）。

### 阶段 3：真实 Office 三件套二进制预览（`OfficePreview`：`.docx` + `.xlsx` + `.pptx`）
- 令仓库内存在真实合法 OOXML 文件：`reports/spec.docx`、`reports/budget.xlsx`、`reports/deck.pptx`（通过原生 `work-artifact` / OOXML 生成器生成）。
- 依次通过 `Ctrl+P` 在 `FileEditorPane` 中打开 `.docx`（含 `docx-outline-toggle` 大纲开关）、`.xlsx` 与 `.pptx`，逐张视觉复核 `OfficePreview` 渲染与零 Worker/控制台报错。

### 阶段 4：全局工作区搜索与替换（`WorkspaceSearchPanel` `Ctrl+Shift+F`）+ Git 块级暂存与放弃（`Stage hunk` / `Unstage` / `Discard`）
- 打开右侧停靠栏 **Search**，搜索 `calculateOrderTotal`，点击匹配项跳转至 `src/pricing.ts` 精确行号，并实测带替换预览的替换功能。
- 在 `src/pricing.ts` 构造 2 个独立变更块（顶部注释与底部新增函数），打开 `Review -> Git`，实测点击单块 **`Stage hunk`** 将 1 块迁入 `Staged changes` 同时保留另 1 块在 `Changes`，再执行 `Unstage` 与带确认弹窗的 `Discard` 完整恢复工作树。

### 阶段 5：真实多代理 Mission 编排（`MissionBoard` / `MissionCreateDialog` + 真实 OpenAI）
- 进入 **`Tasks`** 视图点击新建 Mission（`[data-ui="mission-board-create"]`），绑定隔离仓库提交一项明确边界的研发任务（新增 `src/currency.ts` 货币格式化工具与单元测试并通过 `bun test`）。
- 实时观测任务看板/卡片树推进与终态收敛，视觉复核交付物与真实磁盘产出。

### 阶段 6：`zh-CN` 浅色主题回归视觉复核
- 切换至 **简体中文（`zh-CN`）+ 浅色主题（`Light`）**，复核重型交互产物、任务看板与设置面板，确认 0 漏翻、0 溢出（`overflowX: 0`）、0 控制台/页面/HTTP 报错。

## 实测结果与修复记录

### 1. 环境与预检证据

- 隔离主目录：`scratch/gui-e2e-r14-home`（已同步投影隔离 `auth.json`（剥离 `refresh` 令牌）与 `models.json`，未写入凭据内容），独立服务端口 `http://127.0.0.1:15862`，独立 Git 仓库 `scratch/gui-e2e-r14-repo`（包含真实 TypeScript 代码、单元测试与合法 OOXML 三件套夹具）。
- 启动前预检结果：`healthy: true`、`connected: true`、`hasModel: true`（`modelCount: 13`）、`configuredModel: "openai/gpt-6.1-sol"`，真实 OpenAI 模型与本地测试运行器均就绪。
- 全流程浏览器监控结果：**0 Console Error（控制台错误）、0 Page Error（页面未捕获异常）、0 预期外 HTTP（Hypertext Transfer Protocol，超文本传输协议）4xx/5xx 响应**，全 6 阶段 0 产品缺陷（无需修改源码，验证结束后已关闭隔离服务进程）。

### 2. 六阶段逐项实测与视觉复核结论

| 阶段 | 验证链路 | 关键运行证据与视觉复核结论 | 结果 |
| --- | --- | --- | --- |
| 阶段 1 | `Ask` 权限拒绝恢复（`Reject`）+ 精确范围永久放行（`Always Allow Exact Scope`）自动复用 + `PermissionsPanel` 规则撤销 | 1) `Ask me` 模式下拒绝 `echo R14_REJECT_TEST` 后模型优雅收敛输出 `R14_REJECTED_CLEAN`（`r14-01-permission-reject-recovery.png`）；2) 对 `bun test src/pricing.test.ts` 点击 `Always Allow Exact Scope` 后立即重复同一命令以 **0 弹窗** 自动执行并收敛 `R14_ALWAYS_REUSED_OK`；3) 在 `设置 -> 通用 -> 批准与操作记录 -> 已保存的批准` 视觉确认规则（`已保存的批准 1`，`bash · 运行命令 · 当前项目`）并点击 **`撤销`**，计数归零（`已保存的批准 0`），操作记录同步标记 `批准已撤销`（`r14-16-zh-light-saved-approval.png`、`r14-16b-zh-light-approval-revoked.png`）。 | 通过 |
| 阶段 2 | 实时交互提问（`question`）+ 4 类重型懒加载产物渲染器（Univer / Cytoscape / Timeline / Candlestick） | 1) 真实 OpenAI 触发 `question` 弹窗（`Deployment Tier`），选中 `Enterprise` 点击 `Answer` 后模型收到回答并收敛输出 `Enterprise — R14_QUESTION_CONFIRMED_OK`（`r14-03b-question-selected.png`、`r14-03c-question-answered.png`）；2) 依次滚屏并人工视觉复核全部 4 个重型懒加载块：`spreadsheet@1`（Univer 6.1MB，`canvas: 2, svg: 15, univer: 67`，公式 `=SUM(B2:B3)` 正确求值 `400`，`r14-04-univer-spreadsheet.png`）、`network@1`（Cytoscape 443KB，`canvas: 3, svg: 6`，4 节点有向依赖图清晰渲染，`r14-05-cytoscape-network.png`）、`timeline@1`（554KB，`svg: 5`，2026 Q4 三里程碑清晰渲染，`r14-06-timeline.png`）与 `candlestick@1`（TradingView 205KB，5 根 OHLC K 线，`r14-07-artifact-candlestick.png`），均 **0 `.msg-artifact-render-error`**。 | 通过 |
| 阶段 3 | 真实 Office 三件套二进制预览（`OfficePreview`：`.docx` + `.xlsx` + `.pptx`） | 依次在 `FileEditorPane` 中预览合法 OOXML 文档：`reports/spec.docx`（分页正文 + `Contents 3` 大纲侧栏，`r14-08-office-docx-preview.png`）、`reports/budget.xlsx`（完整 `xl/styles.xml` 表格网格、公式栏与 `Q4 Pricing` 工作表标签，`r14-09-office-xlsx-fixed.png`）及 `reports/deck.pptx`（2 页幻灯片与底部缩略图，`r14-10-office-pptx-preview.png`），均零 Worker/解析错误。 | 通过 |
| 阶段 4 | 全局工作区搜索与替换（`WorkspaceSearchPanel`）+ Git 块级暂存/取消暂存/放弃（`Stage hunk` / `Unstage` / `Discard`） | 1) 全局搜索 `calculateOrderTotal` 返回 `3 matches in 2 files` 并精准跳转（`r14-11-workspace-search.png`），替换 `DEFAULT_CURRENCY -> BASE_CURRENCY` 提示 `Replaced 1 matches across 1 files.` 且落盘生效（`r14-11b-workspace-replace.png`）；2) 构造 `src/pricing.ts` 两块独立 diff，在 `Review -> Git` 点击首块 **`Stage hunk`** 后 `git status -s` 呈 **`MM src/pricing.ts`**，`Staged changes (1)` 显示首块与 `Unstage hunk` 按钮、`Changes (4)` 保留第二块（`r14-12-git-hunk-staged-clean.png`）；点击取消暂存后再点 **`Discard`** 触发确认弹窗 `#appDialog`（`r14-12a-git-discard-confirm-dialog.png`），确认后 `git status -s src/pricing.ts` 清空且右侧 Review 角标由 `4` 降至 `3`（`r14-12b-git-discarded-clean.png`）。 | 通过 |
| 阶段 5 | 真实多代理 Mission 编排（`MissionBoard` / `MissionCreateDialog` + `Dynamic` 专家团 + 真实 OpenAI） | 在 `Tasks` 视图打开 `MissionCreateDialog`，选择工作类型 `Code` 自动加载内置专家团（默认选中 `Dynamic`）并提交任务（`r14-13-mission-create-dialog.png`、`r14-14-mission-live.png`）。编排器依次调度 `dynamic-builder`（`currency-implementation`）创建 `src/currency.ts` 与 `src/currency.test.ts`、调度 `dynamic-verifier`（`currency-verification`）独立复跑 `bun test`（5 tests / 12 assertions 全通过），子任务收敛后自动唤醒 Mission 协调器完成验收，看板收敛至 **`已完成 1`**（`boardLane: "completed"`, `outcome.kind: "accepted"`，`r14-15a-mission-conversation-final.png`、`r14-15-mission-completed.png`）。 | 通过 |
| 阶段 6 | `zh-CN` 浅色主题回归视觉复核 | 切换至 **简体中文（`zh-CN`）+ 浅色主题（`Light`）**，复核已完成多步任务看板、Mission 终态交付对话及设置通用/权限面板：`theme: "light"`、`lang: "zh-CN"`、`overflowX: 0`，主导航、状态徽章、多步任务看板与设置项全量中文化且布局无截断、无溢出。 | 通过 |

### 3. 发现与收口说明

- 本轮实测中曾排查并确认的测试脚本细节（非产品缺陷）：1) `@silurus/ooxml` 解析 `.xlsx` 需包含标准 `xl/styles.xml`；2) 对话页初始处于自动跟随底部状态，滚屏检查历史产物需在 `#chatScroll` 安全滚动区域发出真实滚轮输入以解除自动跟随；3) `MissionCreateDialog` 处于默认 AI 启动模式时无手动标题输入框，需选择 `Work type`（`Code`/`Work`）加载兼容专家团后启用提交按钮；4) `Disclosure.Trigger` 为原生 `<summary>` 元素，Git 放弃确认对话框确认按钮为 `#btnAppDialogOk`。
- 6 大高风险链路均在真实 OpenAI 与可见桌面端实测通过，未发现新的前后端或算法缺陷，故本轮未修改业务源码。
