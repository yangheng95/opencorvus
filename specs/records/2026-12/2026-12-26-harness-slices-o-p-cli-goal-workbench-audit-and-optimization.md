# OpenCorvus Harness 深度实机审计（CLI / Continuous Goal / Hooks / Workbench，Slices O–P 27 项确认缺陷）源码根因优化与实机复验方案

> **日期**：2026-12-26
> **状态**：已完成实机复验（已完成双路只读 Astra 实机取证、18 项零冲突根因优化、71/71 后端与 CLI 正向契约测试及隔离端口 `17965` 有头可见 Chromium 双语双主题 9 张截图人工逐图复核）
> **基线提交**：`b69912fd3` → `7b82830bd`
> **实机取证基线（严格只读、零仓内修改、零端口/进程/凭据残留）**：
> - **Slice O（后端 CLI、持续目标、回退、任务与钩子，隔离端口 `17961`）**：511 次真实超文本传输协议（HTTP，Hypertext Transfer Protocol）请求（含 11 路服务端推送事件 SSE）、134 次命令行接口（CLI，Command-Line Interface）实机调用、120 次只读 SQLite 核验、64 次真实 `deepseek/deepseek-flash` 流式模型调用与 2 次冷重启，坐实 **12 项缺陷（1 P1 / 9 P2 / 2 P3）**（`O-01`–`O-12`）；其中 `O-01`/`O-07` 已在实测期间由并行提交修复并复测通过，其余 10 项仍可复现，零残留监听。
> - **Slice P（可见有头 Chromium 深度工作台，隔离端口 `17962`）**：Node.js Playwright 有头可见图形用户界面（GUI，Graphical User Interface，`headless: false`）在 `zh-CN` 浅色与 `en-US` 深色双主题（`1440×900` / `1280×720`）下采集 **449 张高分辨率 PNG 截图**（0 页面异常），覆盖资源管理器、多标签/分屏编辑器、Markdown/PDF/ZIP/图片/CSV/TSV/HTML 预览器、快速打开与工作区检索、Git 审阅/提交/分支/贮藏、终端伪终端（PTY，Pseudo-Terminal）、实时队列与 Mission 看板，经主协调器人工逐图复核 10 张关键缺陷现场，坐实 **15 项缺陷（1 P1 / 5 P2 / 9 P3）**（`P-01`–`P-15`），零残留监听。
> - **两路合计**：**27 项确认缺陷（2 P1 / 14 P2 / 11 P3）**；本次聚焦直接根治其中 **18 项高影响、零并行冲突的核心项（含 P1 `P-01`、10 项 P2 与 7 项 P3）**；`O-01`/`O-07` 已由并行提交关闭；其余 7 项（`O-03`/`O-04`/`O-05` 涉及并行脏文件 `session/rewind.ts`/`snapshot/checkpoint.ts`/`cli/execution/export.ts`/`session/index.ts`，`P-03`/`P-11` 涉及并行脏文件 `MissionBoard.tsx`，`P-12`/`P-14` 为次级文案优化）显式登记隔离，绝不越界覆盖并行轨道。

---

## Recall（原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
- `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 硬约束与验收指标
- **单一事实来源与根因修复**：禁止 fallback（后备路径）、旧协议兼容层、双读写、影子状态或表面补丁；所有大语言模型（LLM，Large Language Model）交互保持流式；全仓保持 `0` 显式 `any`、`0` TypeScript（TS）抑制注释、模块循环依赖 `0/0/0`、工作区包循环 `0`、Knip 死代码 `0`。
- **数据库兼容边界**：绝不改写已交付 OCV2（OpenCorvus SQLite v2）v1–v30 迁移；本轮零 schema 变更，完全保留既有用户数据。
- **测试规范**：
  - 后端非用户界面（UI，User Interface）改动配聚焦**正向契约测试**（新建 `packages/opencorvus/test/harness-slices-op-remediation.test.ts`），严禁新增、修改或保留负向测试；受统一契约影响的既有测试（`test/cli/execution-contract.test.ts`）按新契约同步更新。
  - **严禁新增、修改或运行任何 UI 自动化测试**；Overlay UI 改动必须重建 `packages/overlay/dist-vite`，在隔离端口（`17965`）启动真实源码服务端 + **Node.js Playwright 有头可见 Chromium（`headless: false`）** 双语双主题实机截图并由主协调器使用 `read_file` 人工逐图复核。
- **并行工作区安全围栏**：
  - 严禁触碰用户常驻安装版 `OpenCorvus`（`127.0.0.1:7878`）或生产库 `C:\Users\hengu\AppData\Local\OpenCorvus\data\opencorvus.db`。
  - 严格避让并行轨道当前脏文件（`session/rewind.ts`、`snapshot/checkpoint.ts`、`cli/execution/export.ts`、`session/index.ts`、`session/llm.ts`、`FileEditorPane.draft-actions.ts`、`FileEditorPane.persistence.ts`、`MissionBoard.tsx`、`terminal/pane-session.ts`、`services/file-workbench/mutations.ts` 等）；仅修改 100% 干净文件，精确路径隔离提交并自动合并推送。

### 3. 已读源码、Astra 取证与人工逐图复核记录
- **Slice O 实机报告**：[slice-o-report.md](file:///C:/Users/hengu/.gemini/antigravity/brain/5cae261b-62bc-4f19-9e3c-90b1487ff6f7/scratch/reports/slice-o-report.md)（511 HTTP / 134 CLI / 120 SQLite / 64 DeepSeek Flash / 2 冷重启），逐行核验 `cli/cmd/{session,stats,status}.ts`、`cli/{run-error,index}.ts`、`cli/execution/diagnostics.ts`、`session/{context-diagnostics,prompt-assembler}.ts`、`session/prompt/parts.ts`、`continuous-goal/store.ts`、`hooks/index.ts`、`server/error-handler.ts`、`usage/session-stats.ts`、`test/cli/{dispatch,run-error,execution-contract}.test.ts`、`test/continuous-goal.test.ts`。
- **Slice P 实机报告与人工逐图复核**：[slice-p-report.md](file:///C:/Users/hengu/.gemini/antigravity/brain/5cae261b-62bc-4f19-9e3c-90b1487ff6f7/scratch/reports/slice-p-report.md)（449 PNG），主协调器人工逐图复核 `e-1440-dirty-delete.png`、`e-1440-dirty-delete-save.png`、`e-1440-secondary-ctrls.png`、`z-1440-mission-start-detail.png`、`e-1440-git-filter.png`、`z-1440-rename-enter.png`、`z-1280-cell-untouched.png`、`z-1280-table.png`、`z-1280-delivery-mismatch.png`、`z-1280-draft-requirements.png` 共 10 张关键缺陷现场，并逐行核验 `FileExplorerPanel.{tsx,mutations.ts}`、`FileEditorPane.{tsx,leave.tsx,controller.tsx}`、`services/file-workbench.{ts,tab-admission.ts,documents.ts}`、`services/{right-dock-file-sync,task,composer-model}.ts`、`app/{WorkspacePanels.tsx,ledger-missions.ts}`、`FileChangesView.tsx`、`file-changes-model.tsx`、`terminal/PaneToolbar.tsx`、`WorkspaceTablePreview.tsx`、`TableArtifact.tsx`、`workspace.03a-editor-preview.css`、`Board.tsx`、`store/dialog.ts`、`settings/GeneralPanel.tsx`。

---

## 分批次源码根因整改设计

### Batch A：后端与 CLI 根因修复（7 项，零冲突）

| 编号 | 来源 ID | 级别 | 单一事实来源根治方案 | 目标文件 |
| --- | --- | --- | --- | --- |
| **A-01** | `O-02` | P2 | `cli/cmd/session.ts` 的 `SessionContextCommand` 在调用 `SessionContextDiagnostics.inspect(args.sessionID)` 前统一调用 `assertActiveProjectSession(args.sessionID)`（与 HTTP `GET /session/:id/context` 共享同一权威），不存在或跨项目会话立即抛 `NotFoundError` 并以非零退出。 | `packages/opencorvus/src/cli/cmd/session.ts` |
| **A-02** | `O-06` | P2 | `continuous-goal/store.ts` 的 `captureContinuousGoalUsage(sessionID)` 在 `inheritedContinuousGoal` 返回 `undefined` 时，通过共享血缘查询检查当前未终结轮次是否刚由工具完成目标（满足：最新本地用户消息为该目标的 `goal-controller` 唤醒或 `time_created <= completedEvent.emitted_at`，且该轮尚无在 `completedEvent.emitted_at` 之后完成终态的非 `tool-calls` 助手回复），将本轮收尾回复的词元准确归入 `continuous_goal.usage`，且绝不误归后续新用户轮次。 | `packages/opencorvus/src/continuous-goal/store.ts` |
| **A-03** | `O-08` | P2 | `hooks/index.ts` 为 `DeclarativeHookBlockedError` 增加结构化 `causeClass`（`configuration` / `policy` / `command` / `timeout`）与脱敏 `toObject()`（仅暴露 `event`、`causeClass` 与安全提示文案，绝不泄露命令串、环境变量、宿主机路径或原始 stderr），在 `server/error-handler.ts` 将其映射为 HTTP 403，彻底消除预期钩子拒绝返回 HTTP 500 `UnknownError`。 | `packages/opencorvus/src/hooks/index.ts`, `packages/opencorvus/src/server/error-handler.ts` |
| **A-04** | `O-09` | P2 | `session/prompt/parts.ts` 的 `resolvePromptParts` 区分 `ENOENT` 错误并抛出已映射 HTTP 404 的 `FileNotFoundError`（仅暴露声明的工作区相对引用名 `name`，不泄露完整宿主路径），保留权限/IO 失败的独立诊断。 | `packages/opencorvus/src/session/prompt/parts.ts` |
| **A-05** | `O-10` | P2 | `cli/cmd/stats.ts` 与 `usage/session-stats.ts` 共享有限非负整数参数校验（`--days` 允许 `0` 代表本地当日、`--tools` 与 `--models` 拒绝 `NaN`/负数/小数/非数字字符串），在打开数据库前即明确报错并非零退出，消除静默输出伪造全零统计表。 | `packages/opencorvus/src/cli/cmd/stats.ts`, `packages/opencorvus/src/usage/session-stats.ts` |
| **A-06** | `O-11` | P3 | `cli/run-error.ts` 将所有声明 `--format json`（`run`/`exec`/`review`/`task`/`mission`/`ledger`/`permission`/`question`）与 `--json`（`fork`/`resume`/`session`/`sandbox`/`config`/`status`/`doctor`/`db`）的子命令统一接入 `writeRunError` 单一 JSON 错误协议（兼容 `dispatch.test.ts` 对非法格式组合的既有判定），并将 `cli/cmd/session.ts` 的 `session rewind --json` 收归同一错误对象并同步更新 `test/cli/execution-contract.test.ts`。 | `packages/opencorvus/src/cli/run-error.ts`, `packages/opencorvus/src/cli/cmd/session.ts`, `packages/opencorvus/test/cli/execution-contract.test.ts` |
| **A-07** | `O-12` | P3 | `cli/execution/diagnostics.ts` 在 `probeTarget` 报告新增顶层 `workspaceReady: failures.length === 0`；`cli/cmd/status.ts` 新增 `--strict` 选项，且当工作区全部探针失败（或 `--strict` 且存在失败项）时设置非零退出码 `ExitCode.FAILURE`。 | `packages/opencorvus/src/cli/execution/diagnostics.ts`, `packages/opencorvus/src/cli/cmd/status.ts` |

---

### Batch B：Overlay 深度工作台 UI 根因修复（11 项，零冲突）

| 编号 | 来源 ID | 级别 | 单一事实来源根治方案 | 目标文件 |
| --- | --- | --- | --- | --- |
| **B-01** | `P-01` | **P1** | `services/file-workbench/tab-admission.ts` 与 `services/file-workbench.ts` 新增带权限代次的破坏性删除确认授权（`approveDestructiveDeleteTabs` + `dirtyOpenFileTabsMatching`）；`FileExplorerPanel.mutations.ts` 在删除前一次性检测受影响（含目录子文件与多选）的未保存草稿页签，在单个删除弹窗中明确提示「将永久丢弃未保存修改并删除文件」，确认后授权跳过二次「保存并继续」弹窗且仅在 `DELETE /file/item` 成功后由 `handle.commit()` 关闭页签（失败则完整保留草稿），彻底杜绝「先保存再删文件」数据丢失。 | `FileExplorerPanel.mutations.ts`, `services/file-workbench/tab-admission.ts`, `services/file-workbench.ts`, `i18n/{en-US,zh-CN}.json` |
| **B-02** | `P-02` | P2 | `FileEditorPane.tsx` 在编辑器根容器注册 `onPointerDown` 与 `onFocusIn` 同步调用 `selectFileTab(props.tabID)`，在不扰动左右分屏布局的前提下令获得焦点的副屏 Markdown 编辑器同步成为 `activeFileTabID()`，完整恢复写作工具栏与命令可用性。 | `FileEditorPane.tsx` |
| **B-03** | `P-04` | P2 | `app/ledger-missions.ts` 的 `missionComposerSelection(directory)` 统一解析目标项目的有效模型（先读当前目录选择器，再读目标项目持久化偏好，最后在服务端已配置单连通模型时透传，避免无项目默认配置却已选/连通模型时直接 400 `MissingModelConfigError`）。 | `app/ledger-missions.ts` |
| **B-04** | `P-05`, `P-10` | P2 / P3 | `FileChangesView.tsx` 与 `file-changes-model.tsx`：① 过滤态下「全部暂存 / 取消暂存 / 全部标记已审阅」仅作用于当前可见筛选条目并在按钮文案标明可见数量，绝不静默暂存被筛选隐藏的文件；② 当存在部分暂存（`MM`）导致唯一文件数与变更记录数不等时，摘要行同步标明双口径（如 `5 个文件 · 6 条变更记录` / `5 files · 6 records`）。 | `FileChangesView.tsx`, `file-changes-model.tsx`, `i18n/{en-US,zh-CN}.json` |
| **B-05** | `P-06` | P2 | `terminal/PaneToolbar.tsx` 在选择 `terminal-rename` 时记录 `pendingRenameFocus`，通过 `DropdownMenu.Content` 的 `onCloseAutoFocus` 阻止焦点回落至「更多」按钮，待菜单关闭后直接聚焦并全选行内重命名输入框。 | `terminal/PaneToolbar.tsx` |
| **B-06** | `P-07` | P3 | `FileExplorerPanel.tsx` 直接订阅既有 `dirtyOpenFilePathsForDirectory(directory())`，在资源管理器文件行与搜索结果行独立展示未保存草稿状态点（`data-dirty="true"`）与双语无障碍说明，与 Git 状态并存互不覆盖。 | `FileExplorerPanel.tsx`, `styles/surfaces/workspace.02-explorer.css`（按需） |
| **B-07** | `P-08` | P3 | `WorkspaceTablePreview.tsx` 将「进入编辑态」与「存在未保存改动」分离：打开单元格时 `props.onPending(undefined)`，仅当 `buffer !== cell.originalValue` 时注册待提交回调，改回原值立即清除脏标。 | `WorkspaceTablePreview.tsx` |
| **B-08** | `P-09` | P3 | `TableArtifact.tsx` 与 `workspace.03a-editor-preview.css` 为嵌入式工作台表格预览的非编辑态单元格启用 2 行紧凑截断（悬停 `title` 保留完整原文，双击/回车进入完整多行编辑），消除屏外长描述列把可见行撑高至 90px 的布局浪费。 | `TableArtifact.tsx`, `workspace.03a-editor-preview.css` |
| **B-09** | `P-13` | P3 | `store/dialog.ts` 为 `general` 与 `providers` 节补齐 `default model` / `reasoning effort` / `默认模型` / `推理强度` 检索词；`settings/GeneralPanel.tsx` 在无默认模型时于禁用的「默认推理强度」行旁直接提供跳转「模型服务商」配置按钮。 | `store/dialog.ts`, `settings/GeneralPanel.tsx`, `i18n/{en-US,zh-CN}.json` |
| **B-10** | `P-15` | P3 | `Board.tsx` 在 `TaskScopePanelShell` 区分「未选择」与「当前处于多步任务（Mission）上下文」：处于 Mission 且未选子任务时展示当前 Mission 身份、说明子任务规划后将自动展示需求与验收，并直接列出该 Mission 已有子任务的一键跳转入口。 | `Board.tsx`, `i18n/{en-US,zh-CN}.json` |

---

## 验收与实机复验计划

1. **后端与 CLI 正向契约测试**：新建 `packages/opencorvus/test/harness-slices-op-remediation.test.ts` 覆盖 `O-02`、`O-06`、`O-08`、`O-09`、`O-10`、`O-11`、`O-12`，并重跑 `test/continuous-goal.test.ts`、`test/declarative-hooks.test.ts`、`test/usage/session-stats.test.ts`、`test/cli/{dispatch,run-error,execution-contract}.test.ts`。
2. **静态与架构门禁**：运行 `opencorvus` / `overlay` `typecheck`、`check:i18n`、`check:css-tokens`、`build:vite`、全仓 `check:package-topology`、`check:module-topology`、`check:architecture-index`、`docs:check`。
3. **隔离实机复验（端口 `17965` + Node.js Playwright 有头可见 Chromium `headless: false`）**：
   - 在全新隔离环境与端口 `17965` 启动源码服务端 + 重建后的 `packages/overlay/dist-vite`；
   - 逐项有头实屏验证并人工用 `read_file` 复核双语双主题截图：`P-01`（脏文件删除仅弹单次破坏性确认且不先保存）、`P-02`（分屏副屏 Markdown 写作工具栏立即可用）、`P-05`/`P-10`（筛选 Git 仅暂存可见项 + 双口径计数）、`P-06`（终端重命名焦点直达输入框且回车确认）、`P-07`（资源管理器行未保存状态点）、`P-08`（双击表格单元格未改字不亮脏标）、`P-09`（CSV 紧凑 2 行预览密度）、`P-13`（设置搜索「默认模型」命中 + 推理强度旁跳转按钮）、`P-15`（Mission 视图需求/验收面板不再死胡同提示）；
   - 确认 0 页面异常、0 残留监听，回填交付台账并按精确路径隔离提交推送至 `origin/main`。

---

## 交付与验收台账

| 阶段 | 提交 SHA | 覆盖项 | 门禁与实机复验状态 |
| --- | --- | --- | --- |
| **Spec 落盘** | `b2f731f09` | Slices O–P 27 项实机取证与 18 项零冲突根因整改蓝图 | 已完成（同步登记至 `specs/README.md` 与 `specs/records/2026-12/README.md`） |
| **Batch A（后端与 CLI 根治）** | `5ccc51da4` | `O-02`, `O-06`, `O-08`, `O-09`, `O-10`, `O-11`, `O-12` | 71/71 正向契约测试全通过（376 assertions：`harness-slices-op-remediation.test.ts` 7/7、`cli/dispatch.test.ts` 7/7、`cli/run-error.test.ts` 5/5、`cli/execution-contract.test.ts` 18/18、`usage/session-stats.test.ts` 2/2、`declarative-hooks.test.ts` 32/32）；`opencorvus` typecheck 0 错 |
| **Batch B（Overlay 工作台根治）** | `abcb85b9c` | `P-01` (P1), `P-02`, `P-04`, `P-05`, `P-06`, `P-07`, `P-08`, `P-09`, `P-10`, `P-13`, `P-15` | `overlay` `typecheck` / `check:i18n` (5823 keys) / `check:css-tokens` (14873 refs) / `build:vite` 全通过 |
| **终局实机复验与台账收口** | 本次提交 | 隔离端口 `17965` + Node.js Playwright 有头可见 Chromium（`headless: false`）双语双主题 9 张高分辨率截图人工逐图复核 | `op01`–`op09` 全数人工复核通过（`zh-CN` 浅色 + `en-US` 深色，`1440×900` & `1280×720`，0 `PATCH` 前置于 `DELETE`，0 页面异常，0 残留监听）；注：`O-01`/`O-07` 已由并行提交关闭，`O-03`/`O-04`/`O-05`/`P-03`/`P-11` 涉及并行轨道脏文件已显式隔离 |
