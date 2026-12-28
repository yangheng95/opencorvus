# OpenCorvus Harness 深度实机审计（Project Registration Boundary / Strict Mission List & Skill Mounts / CLI Search Parity / Mission Bound-Task Retention / Cold-Recovered Permission Cancellation Settlement / Operator Steer Mailbox Attribution / Deleted Task Stream Termination / Expanded Document Quote Focus / Keyboard Vega Chart Inspection / Diagram Expand-Collapse Anchor / Code Caret Collapse Reveal / Narrow CSV Cancel Horizontal Restore / Live HTML Draft Indicator & Space Size Parity，Slices CG–CH + CG-2）源码优化与实机复验方案

> **日期**：2026-12-28  
> **审计基线**：`20662f15fb14a83549e355f15b9f9f623b4776db`（OpenCorvus `v0.3.13`，Windows 11 + PowerShell 7 + Bun `1.4.3` + Node.js `25.7.0`）  
> **审计模式**：三路并行只读 Astra（`gpt-6.3-astra`，`xhigh`）实机隔离审计（Slice CG / Slice CG-2 / Slice CH，端口 `18631`–`18636`，复验保留端口 `18637`）  
> **审计证据目录**：`C:\Users\hengu\.gemini\antigravity\brain\5cae261b-62bc-4f19-9e3c-90b1487ff6f7\scratch\slices-cg-ch\`（`report-cg.md`、`report-cg2.md`、`report-ch.md`、100 张原始便携式网络图形〔Portable Network Graphics, PNG〕截图 `shots-ch/` 与全部事件/SQLite 证据日志）

---

## 一、Recall（原始需求、硬约束与已核实事实）

### 1.1 用户原始要求

> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 1.2 硬约束清单（来自 `AGENTS.md`）

1. **单事实来源与根因修复**：禁止后备路径（fallback）、旧协议兼容层、双读写、影子状态、绕行补丁或显式 `any` / TypeScript（TS）抑制注释；修复必须落在共享单一权威路径上。
2. **正向契约测试与零 UI 自动化测试**：非用户界面（User Interface, UI）修复必须配备聚焦正向契约测试；禁止新增或保留以“不发生/不存在/不包含”为核心断言的负向测试；严禁新增、修改或运行任何 UI 自动化测试（DOM/组件测试、Playwright test、快照或像素差异断言）。
3. **可见图形用户界面（Graphical User Interface, GUI）实机视觉验收**：所有 UI 改动必须通过 Windows Node.js Playwright 启动可见 Chromium（`headless: false`）访问服务端实际构建产物 `http://127.0.0.1:18637/ui/`（禁止独立 Vite），捕获完整视口截图并由主 agent 逐张人工高清审图确认。
4. **共享工作区保护与精确提交**：全仓存在并发兄弟任务的未提交改动（48 个跟踪文件与 2 个未跟踪文件），严禁触碰、暂存或回退任何无关文件；32 个核心目标文件经碰撞检查确认 `TOTAL_CHECKED=32 DIRTY_MATCHES=0`（100% `[CLEAN]`）；所有改动必须按职责拆分为清晰可审查的精确路径提交，并在合入远端最新 `origin/main` 后通过完整 `.husky/pre-push` 钩子自动推送（严禁 `git reset`、`git clean`、`git rebase`、`--force`、`--no-verify`）。
5. **凭据隔离与真实模型校验**：审计与复验严格隔离 `OPENCORVUS_HOME`，不写入 `auth.json`（`AUTH_FILES=0`），不将密钥写入任何日志、规格或提交；使用 `DEEPSEEK_API_KEY` 与显式投影的 `models.json` 验证 `deepseek/deepseek-v4-flash` 实机模型一致性。

### 1.3 三路只读实机审计汇总

| 切片 | 端口 | 覆盖范围与运行量 | 隔离校验 | 确证缺陷数 |
| --- | --- | --- | --- | ---: |
| **Slice CG**（后端契约与命令行界面〔CLI〕） | `18631`–`18632` | 311 次超文本传输协议（Hypertext Transfer Protocol, HTTP）请求、28 条命令行界面（Command-Line Interface, CLI）命令、66 次 SQLite 只读查询、100 帧服务器推送事件（Server-Sent Events, SSE）、2 次冷重启 | `REPO_WRITES=0`, `AUTH_FILES=0`, `LISTENERS=0` | **4 项**（`CG-01`–`CG-04`：3 Medium, 1 Low） |
| **Slice CG-2**（真实模型编排、权限与恢复） | `18633`–`18634` | 34 轮真实 `deepseek/deepseek-v4-flash` 交互、98 次计费调用（1,825,657 tokens，OpenCorvus V2〔OCV2〕`v35` 用量 100% 对账一致）、4 次未计量中断、6 次冷重启（4 次强杀） | `REPO_WRITES=0`, `AUTH_FILES=0`, `LISTENERS=0` | **5 项**（`CG2-01`–`CG2-05`：2 High, 3 Medium；其中 `CG2-02` 已被并发工作树改动部分覆盖并暴露出 `CG2-05`） |
| **Slice CH**（可见 GUI 桌面工作台矩阵） | `18635`–`18636` | 16/16 桌面矩阵（`1280×720`/`1440×900` × `zh-CN`/`en-US` × 浅/深色 × `100%`/`110%`）、46 次 DeepSeek 流式调用、5 个真实交互式产物（`diagram@1`、`chart@1`、`code@1(html)`、2× `document@1`）、100 张原始 PNG 截图（主 agent 已全量高清复核全部 11 张代表性缺陷截图）、`pageerror=0` | `REPO_WRITES=0`, `AUTH_FILES=0`, `LISTENERS=0` | **6 项**（`CH-01`–`CH-06`：2 P2, 4 P3） |

### 1.4 已读取核心源码与全仓检索结论

- **后端已读并核实**：`packages/opencorvus/src/server/project-route-context.ts`、`http-app.ts`、`persisted-project-context.ts`、`project/instance-admission.ts`、`project/instance-api.ts`、`project/project.ts`、`project/project-registry.ts`、`server/query-schema.ts`、`server/routes/skill.ts`、`skill/mounts.ts`、`cli/cmd/mission.ts`、`server/routes/mission-drafts.ts`、`server/routes/export.ts`、`server/routes/space.ts`、`task-api/retention.ts`、`task-api/retention-operations.ts`、`mission/retention.ts`、`permission/authority.ts`、`permission/authority-waiters.ts`、`permission/authority-continuations.ts`、`session/tool-outcome-facts.ts`、`session/tool-result-recovery.ts`、`session/assistant-commits.ts`、`session/permission-continuation.ts`、`session/interrupted-assistant-recovery.ts`、`engine/mailbox.ts`、`server/routes/task-event-stream.ts`。
- **前端已读并核实**：`packages/overlay/src/components/DocumentSelectionActions.tsx`、`app/selection-state.tsx`、`utils/top-layer.ts`、`components/interactive-artifact/ArtifactFrame.tsx`、`ChartArtifact.tsx`、`inline-vega-view.ts`、`DiagramArtifact.tsx`、`diagram-layout.ts`、`CodeArtifact.tsx`、`components/ui/editor-reveal.ts`、`editor-core.tsx`、`components/WorkspaceTablePreview.tsx`、`utils/table-navigation.ts`、`components/ArtifactSpaceInspector.tsx`、`store/conversation-ui.artifacts.ts`、`services/artifact-quote.ts`、`services/workspace.ts`。
- **全仓冲突检查**：所有 32 个计划修改与新增文件均与当前并发工作树零交集；不修改脏文件 `harness-driver.ts`、`right-sidebar-conversation.ts`、`en-US.json`、`zh-CN.json`。

---

## 二、共享机制横向审计（按 `AGENTS.md` 第一节硬要求）

针对本轮发现的 **项目准入/注册生命周期（`CG-01`）**、**Mission 关联删除与终态收敛（`CG2-01`）**、**冷重启权限取消后工具与消息终态收敛（`CG2-02`/`CG2-05`）** 及 **Task 不可逆删除后的流终态关闭（`CG2-04`）**，执行跨入口横向审计：

1. **项目注册准入边界横向审计（`CG-01`）**：
   - **全部生产入口**：所有需项目目录的 HTTP 路由均经 `server/http-app.ts:232–247` 分派至 `PersistedProjectContext.provide`、`Instance.provideProjectIdentity` 或 `Instance.provide`。此前只要路由被归类为 `"identity"` 或 `"runtime"`，哪怕是只读查询（`GET /pty`、`GET /terminal/profiles`、`GET /mission-skill/settings`、`GET /skill/issues`、`GET /expert-squad/search`、`GET /mission/:id/status`、`GET /export/session/:id`）、校验失败（`POST /lsp/diagnostics` 400、`GET /browser/sessions?limit=1` 400）或缺失资源操作（`GET /plugin/:id/status` 404、`PATCH /space/artifacts/:id/pin` 404），在缓存未命中时都会触发 `Project.fromDirectory()`，无条件向 `project` 表写入新世代记录并广播 `project.updated`。
   - **前端与多项目隔离核实**：`packages/overlay/src/services/workspace.ts:515–560` 在打开或切换项目前始终先显式调用 `GET /project/current?directory=...` 完成项目注册；已删除项目在热态、冷重启态以及并发删除竞争窗口中均不应被被动读、诊断或失败请求复活。
   - **共性根治结论**：将 `PATCH /space/artifacts/:entryID/pin`、`GET /mission/:missionID/(status|activity-cursor|project-archive)`、`GET /export/session/:sessionID` 提升为纯 `"persisted"` 路由；在 `server/project-route-context.ts` 建立单一事实来源 `projectRouteAllowsRegistration(routePath, method)`，仅显式打开/初始化/创建入口允许注册新项目；其余已存在项目的读/诊断/变更路由必须在进入 `Instance` 前校验 `PersistedProjectContext.requireRegistered(directory)`，并将 `requireRegistered: true` 透传至 `Instance.provideProjectIdentity` / `Instance.provide` -> `Project.fromDirectory()` 事务边界，彻底消灭热态、冷态及并发删除竞态下的项目复活。
2. **Mission 删除级联边界横向审计（`CG2-01`）**：
   - **全部生产入口**：`DELETE /mission/:missionID` -> `mission/retention.ts:resumeMissionDeleteRetention` -> `task-api/retention.ts:deleteSession(..., { deleteTasks: true })`；以及重复删除重放 `replaySessionDeletion` 与直接 `DELETE /task/:taskID`。
   - **数据流根因**：`boundTaskRowsForSessionsInTransaction` 按 `metadata.mission.id` / `session_id` 发现全部绑定 Task，而 `Session.treeInProject` 仅沿 `session.parent_id` 物理边遍历。Mission 启动的 Task 根会话 `engine_task.session_id` 的 `parent_id` 为 `NULL`（独立根树），导致 `ids` 缺失绑定 Task 的根会话、编排器会话及所有子代理会话；事务仅写入 `task.deleted` 和 Mission 会话的 `session.deleted`，遗漏所有绑定 Task 的 Session 树墓碑、调度器死信及 `session.deleted` 广播。
   - **共性根治结论**：在 `task-api/retention.ts`（及 `retention-operations.ts` 的 `replaySessionDeletion`）中引入统一项目内联集收敛：当 `deleteTasks: true` 或存在已绑定 Task 时，把 Mission 根树与每个绑定 Task 的 `Session.treeInProjectInTransaction(db, { sessionID: task.session_id, projectID })` 合并为唯一删除会话集合，贯通取消、权限/提问结算、Prompt 所有者结算、事务树一致性校验、调度器死信、`session.deleted` 墓碑及删除事件发布；且重放路径以同一规则补齐任何遗漏成员。
3. **冷重启权限取消后工具与助手终态收敛横向审计（`CG2-02` / `CG2-05`）**：
   - **全部生产入口**：普通会话中止 `POST /session/:id/abort`（`harness-driver.ts`）、右侧栏对话中止 `POST /coding/{chat,work}/session/:id/abort`（`right-sidebar-conversation.ts`）、会话删除清理（`task-api/retention.ts`）以及冷重启恢复扫描 `resumeApprovedContinuations()`（`permission/authority-continuations.ts`）。
   - **控制流根因**：并发工作树已在两个中止入口调用 `PermissionAuthority.cancelPendingForSessions([session.id], origin.reason, "user")`，成功在 `permission_ledger` 写入 `"cancelled"` 阻止迟来审批执行；但 `permission/authority.ts:144–153` 在 `won === true && waiterCount === 0`（冷重启后原进程已死、无内存等待者）时直接 `continue`，且 `deniedToolPermissionDecision` / `unsettledDenied` / `continuationReady` / `resumeOwnedPermissionInvocation` 仅处理 `"denied"` 未涵盖 `"cancelled"`，导致 `tool_part_outcome` 永远为空（投影为 `status: "running"`）且助手消息 `time.completed` 永远为 `NULL`。
   - **共性根治结论**：在共享的 `permission/authority.ts` + `permission/authority-continuations.ts` + `session/tool-outcome-facts.ts` + `session/tool-result-recovery.ts` + `session/assistant-commits.ts` + `session/permission-continuation.ts` 路径上统一处理无活体等待者的 `"cancelled"` 裁决（零触碰脏文件 `harness-driver.ts` 与 `right-sidebar-conversation.ts`）：当 `won && waiterCount === 0 && !options.projectDeletionAdmission && !options.skipOrphanSettlement` 时立即调用 `resumeRequest(request)`，写入规范 `PermissionRejectedError("cancelled")` 工具错误结果并以 `MessageAbortedError` 完结助手消息、关闭未闭合的 `text`/`reasoning` 部件、广播 `message.part.updated`/`message.updated` 与终态 `aborted` 状态且严禁续跑 LLM 循环；若中途崩溃，下次冷启动 `resumeApprovedContinuations()` 幂等补齐并收敛至 `replayed = 0`。
4. **Task 删除后流终态收敛横向审计（`CG2-04`）**：
   - **全部生产入口**：直接 `DELETE /task/:id` 与 Mission 级联删除触发的 `task.deleted`，覆盖 `GET /task/:id/events` 的历史重放、缓冲排空与实时订阅三条交付分支。
   - **共性根治结论**：对齐 `server/routes/session/events.ts:509–531`，在 `server/routes/task-event-stream.ts` 将 `task.deleted` 设为 `taskEventReplay` 的唯一终态边界：在交付该帧并等待写入排空后立即调用 `cleanup({ closeStream: true })`，清除 10 秒心跳定时器并退订 `ProtocolStore` 与 `SessionWakeHub`；同时对普通 `task.settled` / `task.stop.settled` 保持可继续恢复订阅，并在重放进入 `task.connected` 前检查是否已在终态边界关闭。

---

## 三、全量根因修复方案（14 项实现覆盖全部 15 项确证发现）

### 3.1 后端与 CLI 修复（8 项，覆盖 `CG-01`–`CG-04`、`CG2-01`–`CG2-05`）

| 编号 | 缺陷摘要 | 目标源码文件（100% `[CLEAN]`） | 单事实来源修复方案 |
| --- | --- | --- | --- |
| **CG-01** | 失败请求/被动读复活已删除项目 | `server/project-route-context.ts`, `server/http-app.ts`, `server/persisted-project-context.ts`, `project/instance-api.ts`, `project/instance-admission.ts`, `project/project.ts`, `server/routes/space.ts`, `server/routes/export.ts`, `server/routes/mission-drafts.ts` | 1) 将 `PATCH /space/artifacts/:entryID/pin`、`GET /mission/:missionID/(status\|activity-cursor\|project-archive)`、`GET /export/session/:sessionID` 归入 `PROJECT_PERSISTED_ROUTE_PATTERNS` 并使用 `PersistedProjectContext`；2) 新增 `projectRouteAllowsRegistration(routePath, method)`，仅显式打开/初始化/创建路由允许新建项目注册；3) 非注册路由先执行 `PersistedProjectContext.requireRegistered(directory)` 并透传 `requireRegistered: true` 至 `Instance` 与 `Project.fromDirectory()` 事务边界；4) 按新契约同步更新受影响的旧测试（`project-route-context.test.ts`、`pty-project-identity.test.ts`、`harness-slices-ae-af-astra-remediation.test.ts`）。 |
| **CG-02** | `GET /mission` 拼错查询参数被静默丢弃 | `server/query-schema.ts` | 将 `HttpSessionPageQuery` 改为 `z.strictObject(...).superRefine(...)`，使 `HttpSessionListQuery`（`GET /mission`、全局会话列表）及 `ConversationSessionQuery` 统一严格拒绝未知查询键并返回标准 400 `unrecognized_keys`。 |
| **CG-03** | `GET /skill/mounts?expertSquadId=...` 静默回退默认专家团 | `skill/mounts.ts`, `server/routes/skill.ts` | 在 `SkillMount` 中定义单一严格的 `MatrixQuery = z.strictObject({ sessionID, expertSquadID, refresh })` 并在 `GET /skill/mounts` 复用，大小写拼错（如 `expertSquadId`）统一返回 400 `unrecognized_keys`。 |
| **CG-04** | `mission list --search` 帮助文案宣称仅按标题过滤 | `cli/cmd/mission.ts`, `server/query-schema.ts` | 将 `--search` 双语帮助文案更新为准确匹配后端实现（按使命标题、使命标识或项目目录搜索），并与 OpenAPI 描述保持一致。 |
| **CG2-01** | 删除 Mission 遗漏独立根的绑定 Task 会话树 | `task-api/retention.ts`, `task-api/retention-operations.ts` | 在 `deleteSession`（`deleteTasks: true`）与 `replaySessionDeletion` 中统一构造 Mission 树 ∪ 所有绑定 Task 根树的联集删除会话列表，全链路用于取消、权限/提问结算、Prompt 所有者结算、事务树校验、调度器死信、`session.deleted` 墓碑及删除事件发布。 |
| **CG2-02 / CG2-05** | 冷重启权限取消后工具仍 `running`、助手未完成 | `permission/authority.ts`, `permission/authority-continuations.ts`, `session/tool-outcome-facts.ts`, `session/tool-result-recovery.ts`, `session/assistant-commits.ts`, `session/permission-continuation.ts`, `task-api/retention.ts` | 在 `cancelPendingForSessions` 中，对无活体等待者（`won && waiterCount === 0 && !projectDeletionAdmission && !skipOrphanSettlement`）的已取消权限调用 `resumeRequest(request)`；扩展 `deniedToolPermissionDecision`、`recoverDeniedToolPermission`、`unsettledDenied`、`continuationReady` 与 `completeRecoveredToolMessage` 统一结算 `"cancelled"` 裁决：写入 `PermissionRejectedError("cancelled")` 工具错误、以 `MessageAbortedError` 完成助手、关闭开放 `text`/`reasoning` 部件、发布 SSE 更新与终态 `aborted` 且不重启模型循环，重启恢复幂等收敛。 |
| **CG2-03** | 邮箱将人工 `operator-steer` 记为目标 worker 发出 | `engine/mailbox.ts` | 新增类型化来源归属辅助函数 `systemMailboxSourceAgentID(event, payload)`：对于 `event.type === "agent.coordination.requested"` 且 `event.source === "operator"`（人工引导），`sourceAgentID` 归属为 `event.source`（`"operator"`），保留目标 worker 于 `body` 与 `sessionID`，列表与搜索统一读取该投影。 |
| **CG2-04** | 已删除 Task 的既有 SSE 连接继续发送心跳 | `server/routes/task-event-stream.ts` | 在 `taskEventReplay` 中标记 `event.type === "task.deleted"` 为终态帧；重放、缓冲排空与实时推送交付该帧并排空写入后立即调用 `cleanup({ closeStream: true })` 停止心跳与退订全部事件源；若重放即已到达 `task.deleted`，直接结束连接不发送 `task.connected` 和心跳。 |

### 3.2 前端工作台修复（6 项，覆盖 `CH-01`–`CH-06`，零新增 i18n 键）

| 编号 | 缺陷摘要 | 目标源码文件（100% `[CLEAN]`） | 单事实来源修复方案 |
| --- | --- | --- | --- |
| **CH-01** | 展开 `document@1` 点击「引用到 AI」后输入框被模态遮挡且背景保持 `inert` | `app/selection-state.tsx`, `components/interactive-artifact/ArtifactFrame.tsx` | 在 `selection-state.tsx` 的 `registerRightDockChatComposerBridge` 成功追加草稿后，立即通过 `closeArtifactWorkspace` 关闭当前打开的 `[data-artifact-workspace]:popover-open`（同步解除背景 `inert`）并向输入框交接焦点（避免 `ArtifactFrame` 的 `syncWorkspace` 将焦点抢回展开按钮）。 |
| **CH-02** | Vega `chart@1` 数据点与精确值仅能靠指针悬停查看 | `components/interactive-artifact/inline-vega-view.ts`, `components/interactive-artifact/chart-keyboard.ts`（新增纯辅助模块）, `styles/surfaces/messages.07-tables-charts-diff.css` | 在共享 `createInlineVegaView` 中接入键盘数据点检查器：使图表画布可聚焦（`tabIndex=0`、`role="region"`、`aria-label`），从活动 Vega 场景图提取可遍历数据点及 tooltip 字段，支持 `ArrowLeft`/`ArrowRight`/`Home`/`End` 切换数据点、在对应坐标复用同一 Vega tooltip 展示并更新礼貌实时播报区（`role="status"`），`Escape`/`Blur` 关闭提示，`Tab` 正常离开图表。 |
| **CH-03** | 原尺寸 Mermaid 图表右移后展开再 `Escape` 丢失右侧分支 | `components/interactive-artifact/DiagramArtifact.tsx`, `components/interactive-artifact/diagram-layout.ts` | 在 `diagram-layout.ts` 新增纯逻辑锚点计算函数（右边缘贴边保右，否则保持可见中心），在 `DiagramArtifact` 监听用户滚动更新逻辑锚点并在 `ResizeObserver` 检测到视口尺寸变化（展开/收起）且处于原尺寸模式时按锚点恢复滚动位置。 |
| **CH-04** | 展开 `code@1` 跳转第 38 行后 `Escape` 折叠导致光标落出停靠视口 | `components/ui/editor-layout-preserve.ts`（新增纯辅助模块）, `components/ui/editor-core.tsx` | 追踪编辑器的选区光标在视口尺寸变化前是否可见（由真实滚动/选区变更更新，而非布局缩放）；当 `ResizeObserver` 检测到 `scrollDOM` 高度或宽度收缩且光标此前可见但现已落出可见区时，派发一次 `EditorView.scrollIntoView(head, { y: "nearest" })`，同时完整保留刻意滚离光标的阅读位置。 |
| **CH-05** | 窄停靠栏 CSV 最右列取消编辑后左侧路由标识保持裁切 | `components/WorkspaceTablePreview.tsx`, `utils/table-navigation.ts` | 在 `begin(cell)` 展开 140px 编辑器前记录 `preEditScrollLeft`；在 `Escape` / 取消按钮路径中，于编辑器收起后先恢复 `preEditScrollLeft`，再按需执行 `revealCell` 确保目标单元格可见，从而同时保持 `AX101` 与 `Lin` 完整可见。 |
| **CH-06** | HTML `code@1` 预览态隐藏「本地已修改」标识且 Space 显示已发布字节数 | `components/interactive-artifact/CodeArtifact.tsx`, `components/ArtifactSpaceInspector.tsx`, `styles/surfaces/messages.07-tables-charts-diff.css` | 1) 在 `CodeArtifact` 中将 `t("artifact.code.modified")` 徽章提升至 `ArtifactFrame` 常驻 `headerActions`，在预览与代码双模式下持续可见直到恢复原文；2) 在 `ArtifactSpaceInspector` 中通过共享 `interactiveArtifactReaderStateKey` + `artifactCodeLocalDraft` 读取当前本地草稿，存在草稿时在标题徽章区显示 `t("artifact.code.modified")` 并在元信息中展示实时草稿 UTF-8 字节数（与下载文件精确一致），复用现有词典零改动脏 i18n 文件。 |

---

## 四、验证与验收计划

1. **后端正向契约测试**：新增 `packages/opencorvus/test/harness-slices-cg-ch-backend-remediation.test.ts`，覆盖全部 8 项后端与 CLI 修复（零负向测试）；同步运行受影响回归测试、`packages/opencorvus` `typecheck` 及 `check:module-topology`。
2. **前端纯逻辑正向单元测试**：新增 `packages/overlay/test/harness-slices-cg-ch-ui-contracts.test.ts`（纯 `.ts` 逻辑断言，零 JSX/DOM/Playwright），覆盖 `CH-02`–`CH-06` 纯辅助契约；运行 `test:unit`、`check:i18n` 与 `typecheck`。
3. **干净 `HEAD` 快照构建与接口同步**：在隔离目录构建完整 `HEAD` 快照，执行 `packages/sdk/js build`、`docs:api`、`api:routes-check`、`docs:check` 与 `packages/overlay build`，核对并同步任何受控生成的 SDK/OpenAPI/文档变更。
4. **端口 `18637` 实机服务与可见 GUI Chromium 视觉复验**：
   - 复制 `scratch/slices-cg-ch/home-ch` 为隔离复验目录 `verify-home-ch`（`AUTH_FILES=0`），启动快照服务端于 `127.0.0.1:18637`；
   - 执行 `CG-01`–`CG-04` 与 `CG2-01`/`CG2-03`/`CG2-04` 实机 HTTP 验证；
   - 使用 Windows Node.js Playwright 启动可见 Chromium（`headless: false`，`pageerror=0`）访问 `http://127.0.0.1:18637/ui/`，对 `CH-01`–`CH-06` 逐项交互复验并拍摄完整视口 PNG 截图，由主 agent 高清逐张人工审图确认。
5. **台账回填、隔离清理与自动推送**：回填本方案第五节交付台账，删除临时快照与复验家目录，确认 `AUTH_FILES=0` 与端口 `18631`–`18637` 全零监听，`git fetch` 合并远端最新 `origin/main` 并经完整 `.husky/pre-push` 推送。

---

## 五、交付台账（实施与实机复验完成）

### 5.1 本轮交付提交清单（`main` 分支）

| 序号 | 提交哈希 | 范围与说明 |
| --- | --- | --- |
| 1 | `b9d9306dd` | 落盘本方案（含 Recall 与 4 项共享机制横向审计）及双 README 索引登记 |
| 2 | `fa10eec72` | 后端与 CLI 全量 8 项修复（`CG-01`–`CG-04`、`CG2-01`–`CG2-05`）及正向契约测试与受影响旧测试同步（28 文件） |
| 3 | `01190612b` | 前端工作台全量 6 项修复（`CH-01`–`CH-06`）与纯 `.ts` 逻辑正向单元测试（15 文件，零改动脏 i18n 文件） |
| 4 | `b0cd89eb3` | 将任务删除态查询 `isTaskDeleted` 收口至 `engine/task-project-read.ts` 以满足 `api:routes-check` 服务层边界，并同步生成 SDK 搜索参数 JSDoc（3 文件） |
| 5 | `b43387436` | 高清审图首轮复盘修复：支持 Vega 运行时 `SceneGroup` 根节点遍历与外层代码滚动容器探测（3 文件） |
| 6 | `28134f66b` | 高清审图二轮复盘修复：放行 Vega-Lite `group` 类型 `role="frame"` 顶层容器遍历，并在 `editor-core.tsx` 修复 `Go to line` `scrollIntoView` 与多帧 `ResizeObserver` 收起竞态（3 文件） |
| 7 | `f981cea03` | 高清审图终轮打磨：Vega 键盘高亮叠加 `view.origin() + padding` 像素级对齐、`msg-artifact-vega__kbd-status` 视觉隐藏收口、替换 6 处未注册 CSS 令牌为合法设计令牌（2 文件） |

### 5.2 自动化正向契约验证与构建门禁

- **后端新契约测试**：`bun test test/harness-slices-cg-ch-backend-remediation.test.ts` — **6 pass / 0 fail（104 expect()）**
- **后端关联回归测试**：`project-route-context.test.ts`、`pty-project-identity.test.ts`、`harness-slices-ae-af-astra-remediation.test.ts`、`harness-round15-18331-astra-remediation.test.ts`、`harness-round16-18341-astra-remediation.test.ts`、`harness-slices-cc-cd-backend-remediation.test.ts` — **50 pass / 0 fail**
- **后端静态检查与拓扑**：`packages/opencorvus` `typecheck` — **PASS**；`check:module-topology` — **PASS（0 cycles）**
- **前端纯逻辑单元测试与静态检查**：`packages/overlay` `test:unit test/harness-slices-cg-ch-ui-contracts.test.ts` — **5 pass / 0 fail（28 expect()）**；`check:i18n` — **PASS**；`typecheck` — **PASS**；`messages.07-tables-charts-diff.css` 在 `check:css-tokens` 中 **0 unresolved tokens**
- **干净快照接口与文档门禁**：`packages/sdk/js build` — **PASS**；`docs:api` — **PASS**；`api:routes-check` — **PASS（73 files, 14 streams）**；`docs:check` — **PASS（483 ops, 29 groups）**；`packages/overlay build` — **PASS（最终产物 `assets/main-CpJuz047.js`、`inline-vega-view-INHBzdAj.js`，`check:renderer-surface` PASS）**
- **规格索引校验**：`bun run check:architecture-index` — **PASS**

### 5.3 端口 `18637` 实机后端与可见 GUI Chromium（`headless: false`）逐项复验结果

- **实机报告**：`scratch/slices-cg-ch/verify-18637-report.json`（服务端健康 `healthy: true`，加载最新构建 `assets/main-CpJuz047.js`，浏览器全程 `pageErrors: []`，优雅关机 `POST /shutdown -> 200 ok`）
- **后端实机探针（`127.0.0.1:18637`）**：
  - `CG-01`：`GET /project/current` 打开临时项目 `B`（`afterOpen: true`）→ `DELETE /project/current` 删除（`afterDrop: false`）→ 11 项失败/被动读/诊断/缺失资源探针全部 `hasB: false`（`POST /lsp/diagnostics` 400、`GET /pty` 200、`GET /terminal/profiles` 200、`GET /plugin/cg-notes/status` 404、`GET /browser/sessions?limit=1` 400、`GET /mission-skill/settings` 200、`GET /skill/issues` 200、`GET /mission/missing/status` 404、`GET /export/session/missing` 404、`GET /expert-squad/search` 200、`PATCH /space/artifacts/missing/pin` 404）→ 显式重新打开 `GET /project/current`（`200`，`afterReopen: true`）→ 清理删除完成。
  - `CG-02`：`GET /mission?limit=1` 返回 `200`；拼错键 `?limt=1`、`?archive=true`、`?serach=north` 全部返回 `400`。
  - `CG-03`：`GET /skill/mounts?expertSquadID=dynamic` 返回 `200`（`active_profile: "dynamic"`）；错误大小写 `?expertSquadId=dynamic` 返回 `400`。
- **可见 GUI Chromium 高清人工审图清单（全部已通过 `read_file` `MediaResolution: "high"` 逐张复核确认）**：
  - `CH-01`（`verify-shots/verify-ch01-quote-focused.png`）：展开 `document@1` 选中正文点击 Quote to AI 后，顶层 popover 关闭（`openPopovers: 0`）、背景解除阻塞、输入框直接获焦（`activeIsComposer: true`）且紧接键入的后续文本完整进入输入框。
  - `CH-02`（`verify-shots/verify-ch02-chart-kbd.png`）：移走鼠标后 `Tab` 聚焦 `.msg-artifact-vega`（`role="region"`），`ArrowRight` 遍历至 `AX104`，柱体高亮框像素级贴合 `AX104` 柱体，原生 Vega tooltip 清晰显示 `Route AX104 / Trips 37`，`role="status"` 无障碍文本正确更新且完全无视觉外露。
  - `CH-03`（`verify-shots/verify-ch03-before.png` → `verify-shots/verify-ch03-diagram-return.png`）：原尺寸流程图右移至贴边（`scrollLeft: 766`）→ Expand 展开（`scrollLeft: 141`）→ `Escape` 返回后精确恢复 `scrollLeft: 766`，右侧 `Clear? → Escalate / Release → Reassign` 分支原位无偏移。
  - `CH-04`（`verify-shots/verify-ch04-code-return.png`）：展开 HTML 源码跳转第 38 行后按 `Escape` 收起回右侧栏，底部状态栏为 `Ln 38, Col 1`，窄视口同步显示第 `34–43` 行，第 38 行（`margin: 0 0 8px;`）居中可见。
  - `CH-05`（`verify-shots/verify-ch05-before.png` → `verify-shots/verify-ch05-csv-cancel.png`）：`1280×720` `110%` 窄右侧栏 `routes.csv` 表格双击最右列 `Lin` 引发临时右移（`scrollLeft: 0 → 73`），按 `Escape` 取消后精确恢复 `scrollLeft: 0`，`AX101` 与获焦单元格 `Lin` 完整同屏无裁切。
  - `CH-06`（`verify-shots/verify-ch06-html-draft-preview.png` → `verify-shots/verify-ch06-space-draft.png`）：编辑 HTML 草稿并切回 Preview 模式后，`Locally modified` 徽章在标题栏常驻可见；返回 Space 检视器后标题栏显示 `Locally modified` 徽章，元信息实时显示草稿 UTF-8 字节数 `1,866 bytes (Locally modified)`（原发布为 `1,861 bytes`）。

### 5.4 隔离清理与推送校验

- 已清理临时隔离目录 `head-snapshot`、`verify-home-ch`、`verify-tmp-ch`、`verify-proj-b`（保留审计报告、原始截图、`verify-shots/` 及 `verify-18637-report.json` 作为证据）；`AUTH_FILES=0`，端口 `18631`–`18637` 全零监听。
- 已执行 `git fetch origin main`、校验待推送提交集并经完整 `.husky/pre-push` 推送至 `origin/main`。
