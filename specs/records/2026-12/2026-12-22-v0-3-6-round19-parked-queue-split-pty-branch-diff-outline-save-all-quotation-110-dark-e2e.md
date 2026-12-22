# `v0.3.6`（`fc2b39145`）第十九轮 `QueueDock` 驻留队列暂停/编辑锁/一键恢复、分屏双 PTY 终端与搜索、GUI 创建分支与 `Branch` 差异 `Ask AI`、编辑器大纲/多文件 `Save all`/脏标签离开确认、`QuotationChip` 划词引用与置顶及 `110%` 舒适深色 `1280×800` 端到端验证方案

## Recall

- **用户原始要求**：「再次进行一次测试」（第 19 轮深度端到端真实 OpenAI 与可见桌面端 GUI 验证）。
- **验证基线**：
  - 当前 `HEAD`：`fc2b39145`（已包含第 1–18 轮全部修复 Bugs #25–#54 与验证记录，工作区洁净）。
- **验收指标**：
  1. 在完全隔离环境（独立 `OPENCORVUS_HOME` `gui-e2e-r19-home`、独立端口 `127.0.0.1:15867`、独立 Git 仓库 `gui-e2e-r19-repo`、真实 `openai/gpt-6.1-sol` 模型）中，使用 Node.js Playwright 可见桌面窗口（`headless: false`，`1440×900` 主测 + `1280×800` `110%` 舒适深色极限布局回归）完整覆盖前 18 轮未深度压测的 6 大高风险交互链路。
  2. 全流程保持 **0 Console Error（控制台错误）、0 Page Error（页面未捕获异常）、0 预期外 HTTP（Hypertext Transfer Protocol，超文本传输协议）4xx/5xx 失败响应**。
  3. 逐张人工视觉复核全部关键节点可见桌面截图；发现任何调度、队列状态机、终端分屏、Git 分支对比、编辑器脏态保护或 `110%` 舒适缩放深色布局缺陷，立即根因分析、修复、构建并重启复测。
  4. 验证完成后关闭隔离服务进程，回填实测证据、运行仓库治理检查，仅提交本轮文件并自动推送至 `origin/main`。
- **硬约束**：
  - 严格遵守 `AGENTS.md`：禁止 UI（User Interface，用户界面）自动化测试框架、禁止无头模式替代可见桌面视觉复核、禁止凭据进入日志/规格/提交、禁止 `--no-verify`/rebase/force push、禁止触碰宿主常驻服务。
  - 隔离真实 Provider 验收同步投影 `auth.json`（剥离 `refresh` 令牌）与 `models.json`，启动前分别验证 Provider 凭据可用、目标模型已投影和实际请求模型完全一致。
- **已读资料与全仓搜索结果**：
  - 已核对目标组件与契约：`QueueDock.tsx`、`terminal/views.tsx`、`ChangesPanel.tsx`、`FileEditorPane.header.tsx`、`FileEditorPane.leave.tsx`、`QuotationSelection.tsx`、`QuotationChip.tsx`、`RightDock.tsx`。
- **委托记录**：无（未委托子代理）。

## 测试范围与 6 阶段计划

### 阶段 1：`QueueDock` 驻留队列（Parked Queue）自动展开、编辑锁与 `Resume all` 顺序排空
- 发起 20s 命令流式执行并在运行中排队 2 条消息（`R19_PARK_ONE`、`R19_PARK_TWO`），中途点击 `#btnTaskInterrupt`（`Stop`）中止。
- 验证 `QueueDock` 自动切入驻留态（`[data-ui="queue-dock"][data-parked="true"]`）并自动展开呈现 `Resume all` / `Clear all` / `Send now`。
- 点击首项编辑并验证 `parkedEditPending` 期间 `[data-ui="queue-dock-resume-all"]` 正确置灰锁定；保存编辑为 `R19_PARKED_EDITED_ONE` 后点击 `Resume all`，验证两条驻留消息由真实 OpenAI 依次排空收敛。

### 阶段 2：分屏双 PTY（Pseudo-Terminal，伪终端）终端与终端搜索 + 右栏全宽展开与关闭标签重开
- 打开右侧 `Terminal`，点击 `[data-ui="terminal-split-toggle"]` 切出双分屏 PTY（`data-split="true"`），在左右窗格分别运行真实命令并打开 `[data-ui="terminal-search-toggle"]` 检索输出。
- 验证 `[data-ui="right-dock-expand"]` 全宽展开/还原及关闭标签后经 `[data-ui="right-dock-add-reopen"]` 重新打开。

### 阶段 3：GUI 创建/切换 Git 分支 + `Review -> Branch` 分支差异 + `Ask AI` 差异引用续聊
- 在 `Review -> Git` 打开 `[data-ui="changes-branch-switcher"]`，通过 `[data-ui="git-create-branch-input"]` 创建并切换至 `feat/r19-canary` 分支。
- 在 `feat/r19-canary` 上完成一次代码改动与提交使其领先 `main`，切至 `Review -> Branch` 验证分支对比视图，并点击差异区 `Ask AI` 将代码差异引用至对话输入区发送给真实 OpenAI。

### 阶段 4：`FileEditorPane` 代码大纲跳转 + 多文件未保存 `Save all` + 脏标签离开确认弹窗
- 打开 `src/engine.ts`，展开 `[data-ui="file-editor-outline-toggle"]` 筛选并跳转至符号 `computeScore`。
- 同时修改 `src/engine.ts` 与 `src/router.ts`（不保存），验证右栏标签条出现 `[data-ui="right-dock-save-all"]`（`Save all (2)`）并一键全部落盘。
- 修改 `src/config.ts` 后点击 `[data-ui="file-editor-close"]`，验证未保存离开确认弹窗（`Cancel` / `Discard` / `Save & close`）并点击 `[data-ui="file-editor-discard"]` 洁净关闭。

### 阶段 5：`QuotationSelection` 划词引用（`QuotationChip`）+ 侧栏会话置顶/取消置顶
- 在助手回复正文中选中文本触发浮动划词引用，验证输入区呈现 `[data-ui="quotation-chip"]` 并成功发送引用追问（`R19_QUOTED_OK`）。
- 经侧栏溢出菜单 `[data-ui="chat-row-pin"]` 置顶并取消置顶对话。

### 阶段 6：高压力 `110%` 舒适缩放 + `Dark` 深色主题 + `en-US` @ `1280×800` 剩余设置面全扫
- 切换至 `Dark` + `en-US` + `Comfortable`（`--ui-scale: 1.100`），视口设为 `1280×800`，逐一人工视觉审计 `General`、`Network`、`MCP Connections`、`Channel`、`About` 以及主对话 + 右侧 `Review` 面板，核验 `overflowX === 0`、无文本裁切与 0 报错。

## 实测结果与修复记录

### 1. 环境与真实 Provider 预检
- **隔离运行环境**：独立 `OPENCORVUS_HOME`（`gui-e2e-r19-home`）、独立端口 `127.0.0.1:15867`、独立 Git 仓库 `gui-e2e-r19-repo`（包含 `src/engine.ts`、`src/router.ts`、`src/config.ts`）。
- **模型目录与凭据投影**：同步投影剥离 `refresh` 令牌的 `auth.json` 与 `models.json`；启动前通过预检验证：`/global/health` 正常、`/config` 与 `/provider` 返回 HTTP 200、`openai` 已连接（`connected: true`）、配置模型 `openai/gpt-6.1-sol` 且权限模式 `full_access`、目标模型已投影（`hasTargetModel: true`，13 个目录条目）。
- **全流程错误统计**：**0 Console Error（控制台错误）、0 Page Error（页面未捕获异常）、0 预期外 HTTP（Hypertext Transfer Protocol，超文本传输协议）4xx/5xx 失败响应**。

### 2. 六大阶段实测与 18 张可见桌面截图人工复核结果

| 阶段 | 验证场景 | 核心实测事实 | 人工视觉复核结论 |
| --- | --- | --- | --- |
| 阶段 1 | `QueueDock` 驻留队列（Parked Queue）自动展开、编辑锁与 `Resume all` 顺序排空 | 20s 命令流式运行中连续排队 2 条消息（`R19_PARK_ONE`、`R19_PARK_TWO`），中途点击 `#btnTaskInterrupt` 中止后自动切入驻留态（`data-parked="true"`）并自动展开；编辑首项为 `R19_PARKED_EDITED_ONE` 期间呈现 `Paused` 徽章与 `Save or cancel your edits before sending or resuming.` 提示且 `Resume all` 正确禁用；保存后点击 `Resume all`，两条驻留消息由真实 OpenAI 按序排空收敛（`bothParkedRan: true`） | `r19-01`、`r19-02`：驻留队列暂停徽章、编辑锁态、逐行 `Send now` 与顺序排空均清晰无残态 |
| 阶段 2 | 分屏双 PTY（Pseudo-Terminal，伪终端）终端与搜索 + 右栏全宽展开 | 终端点击 `[data-ui="terminal-split-toggle"]` 切出 2 个实时 PowerShell PTY 窗格（`splitPaneCount: 2`），左右分别执行 `echo R19_SPLIT_LEFT_OK` 与 `echo R19_SPLIT_RIGHT_OK` 并高亮命中 `1 of 2 highlighted`；右栏 `[data-ui="right-dock-expand"]` 全宽展开时双窗格自动切换为左右并排布局（`r19-04`） | `r19-03`、`r19-04`：在 `r19-03` 窄栏下捕获 **Bug #55**（终端搜索框被挤压至不足 25px）；修复后在 `r19-17` 复核为双行清晰排布 |
| 阶段 3 | GUI 创建分支 + `Review -> Branch` 分支差异 + `Ask AI` 差异引用续聊 | 通过 `[data-ui="changes-branch-switcher"]` 创建并切换至 `feat/r19-canary`（`branchCreated: true`）；提交 `canaryEnabled: true` 后在 `Review -> Branch` 完整展示与 `main` 的分支差异（`src/config.ts +1 -1`）；点击 `Ask AI` 自动将带语法高亮的 `DIFF` 块引用至对话输入区，真实 OpenAI 返回准确摘要并收敛 `R19_BRANCH_ASK_OK` | `r19-05`、`r19-18`：分支差异高亮、`DIFF` 引用气泡与模型回复完全一致 |
| 阶段 4 | 编辑器代码大纲 + 多文件 `Save all` + 脏标签离开确认弹窗 | `src/engine.ts` 展开大纲搜索 `computeScore` 精准过滤并跳转（`FUNCTION computeScore L12`）；同时修改 `src/engine.ts` 与 `src/router.ts` 后右栏顶部出现 `Save all (2)`，一键全部落盘成功（`bothSavedToDisk: true`）；修改 `src/config.ts` 点击关闭触发 `Unsaved changes` 弹窗，点击 `Discard changes` 洁净关闭且磁盘未污染 | `r19-06`–`r19-08`：大纲、批量保存与离开确认弹窗清晰；在 `r19-08`/`r19-16` 捕获 **Bug #56**（`Saved 2 · Failed 0` 状态文案长期滞留不消退），修复后在 `r19-18` 复核 4s 自动清除 |
| 阶段 5 | `QuotationSelection` 划词引用（`QuotationChip`）+ 侧栏会话置顶/取消置顶 | 在助手回复正文中划词触发浮动工具条并点击 `Quote`，输入区呈现 `Selected text \| R19_PARK_TWO ×` 芯片；发送追问后用户气泡内渲染内嵌引用块并由真实 OpenAI 收敛 `R19_QUOTED_OK`；侧栏菜单 `[data-ui="chat-row-pin"]` 置顶与取消置顶正常 | `r19-09`、`r19-10`：划词引用芯片、气泡内嵌引用块与回复排版平衡 |
| 阶段 6 | `110%` 舒适缩放 + `Dark` 深色主题 + `en-US` @ `1280×800` 剩余设置面全扫 | 在 `1280×800`、`Dark`、`en-US`、`Comfortable`（`--ui-scale: 1.100`）下逐一审计 `General`、`Network`、`MCP Connections`、`Channel`、`About` 以及主对话 + 右侧 `Review -> Branch`，全部 6 处均 `overflowX === 0` 且无文本裁切或对比度异常 | `r19-11`–`r19-16`：全设置面与主工作台在 `110%` 深色下均稳健无溢出 |

### 3. 本轮发现并根治的缺陷（Bugs #55–#56）

- **Bug #55：默认右侧停靠栏宽度下 `TerminalPanel` 搜索输入框被挤压至 ~20px 无法阅读输入词**
  - **可观察现象**：在标准右栏宽度（`~396px`）打开终端搜索栏（`[data-ui="terminal-search-bar"]`）时（`r19-03`），`SearchField` 与右侧 `Aa`、`.*`、`^`、`v`、`1 of 2 highlighted`、`×` 挤在同一行，输入区被压扁至约 `20px`（`R19_SPLIT` 仅露出 `R1!`）。
  - **根因分析**：[inspector.06-terminal.css](file:///d:/myhexin-local/opencorvus/packages/overlay/src/styles/surfaces/inspector.06-terminal.css#L378-L390) 中 `@container terminal-pane (width < 340px)` 的折行阈值远低于右侧控制按钮与状态文本的实际占位总宽（约 `290px` + `SearchField` 内部图标约 `80px`）。
  - **修复方案与实机复核**：将 `@container terminal-pane` 折行阈值提升至 `width < 480px`，并在折行态对 `.terminal-panel__search-bar > :last-child` 设置 `margin-inline-start: auto` 使关闭按钮自然贴右；宽屏展开态（`>= 480px`）仍维持单行布局。重建并重启隔离服务实测（`r19-17`）：默认窄栏下搜索条整洁折为 2 行（`barHeight: 67px`），搜索字段展宽至 `fieldWidth: 379px`（`inputWidth: 273px`），完整显示 `R19_BUG55_SEARCH`。
- **Bug #56：`RightDock` 批量 `Save all` 成功后完成状态（`Saved N · Failed 0`）永久滞留标签栏**
  - **可观察现象**：点击 `Save all (2)` 成功后（`r19-08`、`r19-16`），`Saved 2 · Failed 0` 状态文本在切换标签、关闭文件、进出设置页后仍永久残留于右栏标签条中，长期挤占约 `120px` 空间导致 `Review` 标签被压缩成 `F 4 ×`。
  - **根因分析**：[controller.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/src/components/right-dock/controller.ts#L46-L82) 中 `saveAll()` 将最终批次进度写入 `progress` 信号后从未在零失败完成时清除，仅在 `captureApiAuthority()` 变化（重连/切换服务）时重置。
  - **修复方案与实机复核**：在 [controller.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/src/components/right-dock/controller.ts#L46-L82) 中为 `saveAll()` 零失败完成（`latest.failed === 0`）增加 4 秒自动消退定时器（有失败项仍保留以便排查），并在组件卸载、权限域变化或重新触发 `saveAll()` 时清理定时器。重建并重启隔离服务实测（`r19-18`）：`statusShownImmediately: true`、`statusDismissedAfterTimeout: true`，4 秒后状态文案洁净消退且标签栏恢复全宽。
- **静态构建校验**：`bun run --cwd packages/overlay check:css-tokens`（14,156 条 token 引用合规）、`typecheck`、`build` 与 `check:renderer-surface` 全部通过。
