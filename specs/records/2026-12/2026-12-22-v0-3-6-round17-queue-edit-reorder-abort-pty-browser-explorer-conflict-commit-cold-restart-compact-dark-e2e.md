# `v0.3.6`（`fa234c6ce`）第十七轮流式排队行内编辑/重排/中止恢复、实时 PTY 终端与内置浏览器预览、文件树 `+ New` 增删改与磁盘冲突对比、产物右栏停靠与 GUI 提交及冷重启持久化与 90% 紧凑深色端到端验证方案

## Recall

- **用户原始要求**：「再次进行一次测试」（第 17 轮深度端到端真实 OpenAI 与可见桌面端 GUI 验证）。
- **验证基线**：
  - 当前 `HEAD`：`fa234c6ce`（已包含第 1–16 轮全部修复 Bugs #25–#53 及 19 类内置交互产物全覆盖记录）。
- **验收指标**：
  1. 在完全隔离环境（独立 `OPENCORVUS_HOME` `gui-e2e-r17-home`、独立端口 `127.0.0.1:15865`、独立 Git 仓库 `gui-e2e-r17-repo`、真实 `openai/gpt-6.1-sol` 模型）中，通过 Node.js Playwright 可见桌面窗口（`headless: false`，`1440×900`）覆盖前 16 轮尚未深度压测的 6 大高风险实时交互与持久化链路。
  2. 全流程保持 **0 Console Error（控制台错误）、0 Page Error（页面未捕获异常）、0 预期外 HTTP（Hypertext Transfer Protocol，超文本传输协议）4xx/5xx 失败响应**。
  3. 逐张人工视觉复核全部关键节点可见桌面截图；发现任何算法、调度、持久化、终端/浏览器预览、编辑器冲突对比或 90% 紧凑缩放样式缺陷，立即根因分析、修复、补齐验证并重测。
  4. 验证完成后关闭隔离服务进程与本地测试页进程，回填实测证据、运行仓库治理检查，仅提交本轮变更并自动推送至 `origin/main`。
- **硬约束**：
  - 遵守 `AGENTS.md`：禁止 UI（User Interface，用户界面）自动化测试框架、禁止无头模式替代可见桌面视觉复核、禁止凭据进入日志/规格/提交、禁止 `--no-verify`/rebase/force push、禁止触碰宿主常驻服务。
  - 隔离真实 Provider 验收同步投影 `auth.json`（剥离 `refresh` 令牌）与 `models.json`，启动前分别验证 Provider 凭据可用、目标模型已投影和实际请求模型完全一致。
- **已读资料与全仓搜索结果**：
  - 已核对目标组件与契约：`QueueDock.tsx`、`TerminalPanel.tsx`、`BrowserPreviewPanel.tsx`、`FileExplorerPanel.tsx`、`FileEditorPane.comparison.tsx`、`FileEditorPane.header.tsx`、`VcsCommitForm.tsx`、`ChangesPanel.tsx`、`InteractiveArtifactPart.tsx`、`AppearancePanel.tsx`。
- **委托记录**：无（未委托子代理）。

## 测试范围与 6 阶段计划

### 阶段 1：`QueueDock` 行内编辑与重排 + 流式中途 `Stop` 中止与洁净恢复
- 在 `gui-e2e-r17-repo` 发起流式任务期间连续排队 2 条消息，展开 `QueueDock`（`[data-ui="queue-dock-toggle"]`），实测将第 2 项上移至首位（Move Up 重排）并行内编辑队列文本保存，验证首轮结束后按重排后的新顺序与编辑后文本顺延执行。
- 发起一次长耗时命令流式请求后中途点击 **`Stop`** 中止，核验流式中止后输入区立即解锁、状态无残留 `Running`，紧随发送新请求可正常收敛。

### 阶段 2：右侧停靠栏实时 PTY 终端（`TerminalPanel`）+ 内置浏览器预览（`BrowserPreviewPanel`）+ 项目交付物（`ProjectDeliveries`）
- 打开右侧 **`Terminal`** 启动真实 PTY 会话，执行 `echo R17_PTY_LIVE_OK` 与 `bun test`，视觉复核实时终端输出与工具栏。
- 在隔离脚本内启动本地测试页（`http://127.0.0.1:15899`），打开右侧 **`Browser`**（`BrowserPreviewPanel`）导航至该本地地址，视觉复核嵌入预览与地址栏交互。

### 阶段 3：`FileExplorerPanel` `+ New` 文件夹/文件 CRUD + `FileEditorPane` 脏草稿磁盘冲突对比（`Compare with disk`）与恢复（`Revert`）
- 打开 **`Files`**（`Ctrl+Shift+E`），通过 `button.file-explorer-new`（`+ New`）依次新建目录 `notes` 与文件 `r17-draft.md`，右键重命名为 `r17-renamed.md` 并经确认弹窗删除清理。
- 打开 `src/allocator.ts` 做未保存修改（触发脏状态与 `[data-ui="file-editor-revert"]`），随后在磁盘外部修改同一文件，触发 `More -> Compare with disk`（`[data-ui="file-editor-compare"]`）视觉复核并排冲突对比视图，再点击 `Revert` 干净还原至磁盘版本。

### 阶段 4：真实 OpenAI 代码改造与测试 + 交互产物右栏停靠（`Open on right`）+ `Review -> Session` 审阅进度 + GUI Git 提交（`VcsCommitForm`）
- 令真实 OpenAI 为 `src/allocator.ts` 与 `src/allocator.test.ts` 新增 `rebalanceWeights` 函数与单元测试、运行 `bun test` 并发布 `chart@1` 交互产物。
- 点击产物 **`Open on right`** 核验对话内 `[data-ui="interactive-artifact-docked"]` 占位卡与右侧停靠渲染，并实测 `Return to chat` 退回对话。
- 打开 `Review -> Session` 核验模型文件改动列表与 `Mark all viewed` 审阅完成进度；切至 `Review -> Git` 点击 `Commit`（`[data-ui="changes-commit-toggle"]`）经 `VcsCommitForm` 完成真实 Git 提交，核验 `git log -n 1` 落盘与工作树洁净。

### 阶段 5：服务冷重启（Cold Restart）持久化与重启后实机续聊
- 终止隔离服务进程 `15865` 并以同一 `OPENCORVUS_HOME` 与仓库目录重新启动服务。
- 刷新页面核验历史会话、产物、Git 提交记录均完整恢复，并向已恢复会话发送一轮真实 OpenAI 追问确认流式回复正常（`R17_POST_RESTART_OK`）。

### 阶段 6：`90%` 紧凑缩放（`Compact` / `紧凑`，`--ui-scale: 0.900`）+ `Dark` 深色主题 + `zh-CN` 视觉回归
- 切换至 **深色（`Dark`）+ 简体中文（`zh-CN`）+ 紧凑（`90%`）**，复核设置页、主对话、停靠产物与审阅面板，核验 `uiScale === "0.900"`、`overflowX === 0`、0 控制台/页面/HTTP 报错。

## 实测结果与修复记录

### 1. 环境与真实 Provider 预检
- **隔离运行环境**：独立 `OPENCORVUS_HOME`（`gui-e2e-r17-home`）、独立端口 `127.0.0.1:15865`、独立 Git 仓库 `gui-e2e-r17-repo`（包含 `src/allocator.ts` 与 `src/allocator.test.ts`）。
- **模型目录与凭据投影**：同步投影剥离 `refresh` 令牌的 `auth.json` 与 `models.json`，启动前核验 `/global/health`、`openai` 凭据连接状态、目标模型 `openai/gpt-6.1-sol` 已投影（13 个模型目录条目），实测全程请求均使用真实 `openai/gpt-6.1-sol`（`GPT-6.1 Sol`）流式返回。
- **全流程错误统计**：**0 Console Error（控制台错误）、0 Page Error（页面未捕获异常）、0 预期外 HTTP（Hypertext Transfer Protocol，超文本传输协议）4xx/5xx 失败响应**。

### 2. 六大阶段实测与 17 张可见桌面截图人工复核结果

| 阶段 | 验证场景 | 核心实测事实 | 人工视觉复核结论 |
| --- | --- | --- | --- |
| 阶段 1A | `QueueDock` 行内编辑、上移重排、移除与自动顺延执行 | 12s 命令流式运行中连续排队 2 条消息（`R17_QUEUED_ALPHA`、`R17_QUEUED_BETA`）；展开 `[data-ui="queue-dock-toggle"]` 后将第 2 项上移至首位（`reordered: true`）、行内编辑保存为 `R17_REORDERED_EDITED_OK`（`edited: true`）、删除第 2 项（`removed: true`），首轮结束后自动按新顺序执行并收敛 `R17_REORDERED_EDITED_OK`（被删除项未执行） | `r17-01`、`r17-02`：展开态队列、行内文本编辑区、操作按钮与排空后对话排版清晰 |
| 阶段 1B | 流式中途 `Stop`（`#btnTaskInterrupt`）中止与洁净恢复 | 25s 长耗时命令运行中点击 `#btnTaskInterrupt` 立即中止并呈现中性 `Stopped` 卡片，输入区同步解锁；紧随发送确认请求立即正常收敛 `R17_AFTER_ABORT_OK` | `r17-03`：`Stopped` 卡片、详情折叠区与恢复后流式消息无残态 |
| 阶段 2 | 实时 PTY（Pseudo-Terminal，伪终端）终端 + 内置浏览器预览 | 打开右侧 `Terminal` 启动真实 Windows PowerShell PTY（`status: "running"`），输入并运行 `echo R17_PTY_LIVE_OK; bun test` 实时输出 `R17_PTY_LIVE_OK` 与 `2 pass / 0 fail`；打开右侧 `Browser` 导航至隔离本地页 `http://127.0.0.1:15899`（`browserIframeVisible: true`）并收藏书签（`browserBookmarked: true`） | `r17-04`、`r17-05`：实时终端配色与工具栏、内置浏览器地址栏/书签栏/视口预设与 iframe 渲染干净无裁切 |
| 阶段 3 | 文件树 `+ New` CRUD 与 `FileEditorPane` 三路磁盘冲突对比及 `Revert` | 在 `Files` 中经 `+ New` 新建目录 `notes` 与文件 `notes/r17-draft.md`，右键重命名为 `notes/r17-renamed.md` 并经确认弹窗删除清理；打开 `src/allocator.ts` 制造未保存草稿并在磁盘外部写入变更，打开 `More -> Compare with disk` 展示三路对比弹窗（`Disk -> Draft` / `Saved Base -> Disk` / `Saved Base -> Draft` 及 `Adopt Disk` / `Keep Mine`），关闭后点击 `Revert` 干净还原脏状态 | `r17-06`、`r17-07`：文件树反馈横幅与三路冲突对比弹窗视觉层级与逐词高亮清晰 |
| 阶段 4 | 真实 OpenAI 代码修改 + `chart@1` 右栏停靠 + `Review` 审阅 + GUI Git 提交 | 真实模型实现并导出 `rebalanceWeights`、补充单测且 `bun test` 4/4 通过，发布 `Weight Allocation Chart`（`chart@1`）；点击 `Open on right` 验证对话内占位卡（`Opened in the right panel`）与右侧停靠渲染及 `Return inline` 退回；`Review -> Session` 点击 `Mark all viewed` 达成 `Reviewed 2 / 2`（`data-complete="true"`）；`Review -> Git` 经 `VcsCommitForm` 提交 `feat: add rebalanceWeights helper and unit tests`（提交 `a92f1b7`，工作树洁净） | `r17-08`、`r17-09`、`r17-10`：在 `r17-09` 中人工肉眼捕获 **Bug #54**（多行换行状态筛选分段控件外圆角畸变），其余全部洁净 |
| 阶段 5 | 服务冷重启（Cold Restart）持久化与重启后实时续聊 | 强制终止 `127.0.0.1:15865` 进程并以同一 `OPENCORVUS_HOME` 与仓库目录重启服务；刷新后历史会话、交互图表产物、`File changes · 2 records`、`Reviewed 2 / 2` 与 Git `History` 中的 `a92f1b7` 提交全部完整恢复；向恢复会话发送追问立即流式返回 `R17_POST_RESTART_OK` | `r17-11`、`r17-12`：冷重启后会话、产物、审阅状态与 Git 历史 100% 连续，续聊正常 |
| 阶段 6 | `90%` 紧凑缩放（`--ui-scale: 0.900`）+ `Dark` 深色主题 + `zh-CN` 视觉审计与修复复核 | 切换至 `Dark` + `zh-CN` + `紧凑（90%）`，全界面中文本地化完整（含设置页、导航、对话、统计栏与右侧审阅面板），`overflowX === 0`；在 `r17-14` 中确认 Bug #54 在深色紧凑模式下同样复现，修复重建并重启服务后在 `r17-15`、`r17-16`、`r17-17` 复核确认修复生效 | `r17-13`–`r17-17`：修复前后对比清晰，深色 `zh-CN` `90%` 紧凑与浅色 `en-US` `100%` 均无溢出与畸变 |

### 3. 本轮发现并根治的缺陷（Bug #54）

- **Bug #54：多行换行 `.oc-segmented` 容器沿用 `--oc-radius-pill`（`999px`）导致外框畸变为大椭圆气泡**
  - **可观察现象**：在右侧停靠栏（`Review -> Session` / `会话变更`）状态筛选栏 `.changes-status-filter` 换行成 2 行时（`r17-09` 浅色 `100%` 与 `r17-14` 深色 `90%` 紧凑），外层容器两侧圆角随 2 行总高度放大至约 `30px`，形成明显的巨型椭圆胶囊畸变，破坏与内部选项胶囊（`14px`/`10px`）的同心圆角几何关系。
  - **根因分析**：共享原语 [segmented-control.css](file:///d:/myhexin-local/opencorvus/packages/overlay/src/styles/primitives/segmented-control.css) 对 `.oc-segmented` 设置了 `border-radius: var(--oc-radius-pill)`（`999px`）。单行时浏览器将其钳位至单行半高（`17px` / `13px`），但全仓多处可换行消费端（`.changes-status-filter`、`.conversation-turn-usage-popover__models.oc-segmented`、`.file-comparison-content > .oc-segmented`）在宽度受限折行后，高度翻倍导致 `999px` 被钳位为多行总高度的一半，产生视觉畸变。
  - **单一事实来源修复**：在 [segmented-control.css](file:///d:/myhexin-local/opencorvus/packages/overlay/src/styles/primitives/segmented-control.css) 中将 `.oc-segmented` 外圆角改为与单行高度同心的规范 token：`border-radius: var(--oc-radius-medium)`（默认高度 `34px * scale`，外圆角 `16px * scale` 与内圆角 `14px * scale` 严格同心），并在 `.oc-segmented[data-size="sm"]` 设置 `border-radius: var(--oc-radius-soft)`（紧凑高度 `26px * scale`，外圆角 `12px * scale` 与内圆角 `10px * scale` 严格同心）。单行视觉保持胶囊形态，多行折行时外框稳定收敛为整洁同心圆角矩形。
  - **静态与实机复核证据**：
    - `bun run --cwd packages/overlay check:css-tokens` 通过（14,156 条 CSS token 引用全部合规）。
    - `bun run --cwd packages/overlay typecheck && bun run --cwd packages/overlay build`（含 `check:renderer-surface`）全部通过。
    - 重建并重启隔离服务后实测：深色 `zh-CN` `90%` 紧凑下 `.changes-status-filter` 实测 `borderRadius: "14.4px"`（`filterHeight: 57px`，`overflowX: 0`），浅色 `en-US` `100%` 下 `borderRadius: "16px"`（`filterHeight: 63px`，`overflowX: 0`），人工对比 `r17-16` / `r17-17` 与修复前 `r17-14` / `r17-09` 确认多行圆角彻底收敛且单行分段控件零回归。
