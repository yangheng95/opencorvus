# OpenCorvus Harness 双切片实机深度审计（Slices AG–AH，14 项确证缺陷 / 13 项零冲突根治）源码优化与复验方案

> 日期：2026-12-27
> 状态：已完成（源码修复、正向测试、静态门禁、13 张可见有头浏览器人工复核与路由前置门禁修复已全部完成并提交）
> 关联前序记录：[Slices AE–AF 实机深度审计与优化方案](2026-12-27-harness-slices-ae-af-astra-audit-and-optimization.md)

## Recall（原始要求、约束、已读资料与全仓搜索）

- **用户原始要求**：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`。
- **硬约束（依据 `AGENTS.md`）**：
  - 仅修改真实根因，禁止 fallback（后备路径）、旧协议兼容层、双读写、影子状态或平行配置；禁止以关键字匹配、路由旁路或状态机规避真实数据流问题。
  - 所有 LLM（Large Language Model，大语言模型）交互必须流式，不得引入非流式调用；所有凭据不得进入日志、spec（规格）或提交。
  - 发现调度、队列、唤醒、恢复、并发或终态收敛异常（本轮 `AH-03`）时，必须按共享机制的共性问题开展横向审计，覆盖全部生产入口、Task/Mission/Session occurrence（执行轮次）、正常与终态路径、重试与重启恢复、串并行前沿及多项目隔离。
  - 非 UI（User Interface，用户界面）改动必须配聚焦正向契约测试；禁止负向测试；禁止新增、修改或运行任何 UI 自动化测试（含 Playwright test、DOM 渲染测试、源码文案断言、快照或像素差异断言）。
  - UI 验收必须启动真实隔离服务与 Node.js Playwright 可见有头浏览器（`headless: false`，绝不用 Bun 启动 Playwright），逐张人工查看截图并确认无视觉回归、0 `pageerror`、0 残留监听端口。
  - 并行共享工作区严禁覆盖他人已暂存或未暂存改动；同文件含多方修改时仅精确暂存本任务 diff hunk（差异块），严禁 `git reset`/`git clean`/`git rebase`/`--force`/`--no-verify`。
  - 凡修改 OpenAPI 路由或 Schema（模式），须在后端提交后严格基于已提交 `HEAD` 重生成 `packages/sdk/openapi.json` 并同步渲染中英文 `packages/web/src/content/docs/{reference,zh-cn/reference}/api.mdx`，确保 `.husky/pre-push`（`api:routes-check --treeish` 与 `docs:check --treeish`）通过。
- **独立 Astra 实机审计输入**：
  - **Slice AG（后端深度协议、配置/服务商刷新、提问重启生命周期与 OpenAPI 契约审计）**：完全只读隔离运行于端口 `17981` / `17983` / `17985`，执行 612 次 HTTP（Hypertext Transfer Protocol，超文本传输协议）请求、148 次流式 SSE（Server-Sent Events，服务端发送事件）模拟调用与 2 次冷重启，确认 0 残留进程、0 监听端口、0 仓库写入，确证 **4 项问题（1 P2 + 3 P3：`AG-01`–`AG-04`）**。
  - **Slice AH（可见有头 Chromium 全核心用户界面双语双主题多缩放审计）**：通过 Node.js Playwright + 可见 Google Chrome (`headless: false`) 完全只读隔离运行于端口 `17982` / `17984`，覆盖 `zh-CN` Light（`1440×900` / `1280×800`）、`en-US` Dark（`1440×900` / `1024×760`）以及 `90%` / `110%` 实时缩放，共采集 **316 张全视口截图**（164 次流式 SSE 请求，0 `pageerror`，0 残留进程，0 监听端口，0 仓库写入），确证 **10 项问题（5 P2 + 5 P3：`AH-01`–`AH-10`）**。
- **协调者独立核验与逐张审图证据**：
  - 已人工逐张查看 Slice AH 全部 10 项缺陷的原始高分辨率截图（`275-en-dock-space-crush.png`、`284-zh-space-dock.png`、`153-en-task-stop.png`、`308-en-reloaded-task.png`、`316-en-stop-reason.png`、`144-en-worker-actions.png`、`148-en-nested.png`、`246-en-usage-numbers.png`、`179-en-pin-key-before.png`、`180-en-pin-key-after.png`、`262-en-command-space.png`、`076-zh-command-mcp.png`、`156-en-tasks-after-stop.png`、`157-en-task-search.png`、`232-en-memory-duplicates.png`、`146-en-dispatch-worker.png`）。
  - 已通读并核验全部相关源码、测试与 OpenAPI 检查脚本：`packages/opencorvus/src/server/routes/{config,global,provider,global-provider-routes,question,permission}.ts`、`packages/opencorvus/src/server/{openapi,error,error-handler}.ts`、`packages/opencorvus/src/question/{index,publication}.ts`、`packages/opencorvus/src/session/interrupted-assistant-recovery.ts`、`packages/opencorvus/src/orchestrator/{dispatch-execution,dispatch-agent-tool}.ts`、`packages/opencorvus/src/engine/{persist-failures,task-root-ingress-delivery,task-root-terminal-settlement,task-worker-terminal-facts,dispatch-recovery-candidates,abandoned-dispatch}.ts`、`packages/opencorvus/src/task-api/cancellation.ts`、`packages/opencorvus/src/session/prompt/cancellation.ts`、`packages/opencorvus/script/check/routes.ts`、`packages/opencorvus/script/docs/{render-api-md,api-zh}.ts`、`packages/opencorvus/test/{question-process-projection,question-publication-projection,round18-backend-remediation,task-control-cross-process-dispatch}.test.ts`、`packages/overlay/src/styles/surfaces/artifact-space.css`、`packages/overlay/src/components/{ArtifactSpace.tsx,ArtifactSpace.gallery.ts,ConversationCard.tsx,ChatBubble.tsx,ConversationTurnControl.tsx,Card.tsx,TaskStatusHeader.tsx,CommandPalette.tsx,CommandPalette.commands.ts,command-palette-grouping.ts,MissionBoard.tsx}`、`packages/overlay/src/components/work-ledger/views.tsx`、`packages/overlay/src/hooks/use-card-head-actions.ts`、`packages/overlay/src/services/{conversation,conversation-projection,task-runtime-activity,text-search,rewind}.ts`、`packages/overlay/src/utils/{sse-active-elapsed,permission-grant-scope}.ts` 及 `packages/overlay/src/i18n/{en-US,zh-CN}.json`。

---

## 一、14 项确证缺陷总览与并行隔离台账

| ID | 优先级 | 类别 | 现象与实证摘要 | 目标文件与脏区核查 | 本轮处置 |
|---|---|---|---|---|---|
| `AG-01` | P2 | 契约矛盾 | `PATCH /config` 与 `PATCH /global/config` 在未知 provider/model 时返回 `400 ProviderModelNotFoundError`，但 OpenAPI `400` 响应未声明该错误 | `routes/config.ts`（干净）；`routes/global.ts`（并行任务已在工作树完成同构修复） | 本轮修复 `routes/config.ts`；`routes/global.ts` 记入并行隔离台账不覆盖 |
| `AG-02` | P3 | 契约矛盾 | `POST /provider/models/refresh` 与 `POST /global/providers/models/refresh` 宣称刷新“已配置服务商模型列表”，实仅刷新内置 `opencorvus` 服务商 | `routes/provider.ts`（仅 L304 脏，L240 干净）、`routes/global-provider-routes.ts`（仅 L478 脏，L600 干净）、`script/docs/api-zh.ts`（干净） | 精确分块修复两路由 OpenAPI 摘要/描述并同步中文参考摘要，明确指向 `POST /provider/discover-models` |
| `AG-03` | P3 | 破碎感 | 冷重启被 `interrupted-assistant-recovery` 放弃的独立提问（已持久化 `question.abandoned`）在后续 `reply`/`reject` 时仍返回通用 `404 NotFoundError`，与不存在 ID 无法区分，且路由未说明生命周期 | `question/publication.ts`（干净）、`error-handler.ts`（干净）、`question/index.ts`（仅 L232 脏）、`routes/question.ts`（仅 L90 脏） | 用 `publication.terminalAt()` 替代 `expiredAt()` 单源读取终态；对 `question.abandoned` 抛出 `410 QuestionRequestAbandonedError`；更新 `routes/question.ts` 生命周期说明与 `410` 契约 |
| `AG-04` | P3 | 历史债 | `server/openapi.ts` 对项目作用域路由仅注入可选 `?directory=` 查询参数，未声明等价请求头 `x-opencorvus-directory`，也未说明二者至少必传其一否则返回 `400 DirectoryRequiredError` | `server/openapi.ts`（干净） | 同步注入 `x-opencorvus-directory` header 参数并在两者描述中明确必选其一契约 |
| `AH-01` | P2 | 布局崩溃 | `1024×760` + `110%` 舒适缩放下，展开右侧 Evolution 停靠栏后 Artifact Space 中栏收窄至 `305px`，副标题逐词折行占 `411px`、工具栏占 `235px`，结果工作区被压至 `0px`（中文仅 `58px`）并与底部用量条碰撞 | `styles/surfaces/artifact-space.css`（并行任务仅改 L580–690 检视器内部，L1–200 容器布局干净） | 为 `.artifact-space` 增加 CSS Container Query（容器查询，`max-width: 560px`），窄中栏自动收起长副标题、紧凑化头部与工具栏并保障结果区最小可用滚动高度与底栏安全间距 |
| `AH-02` | P2 | 状态水合失真 | 已停止任务实时页头显示 `41s`，刷新重载后跌落为 `1s`（与右侧已停子代理 `30s` 直接矛盾） | `services/task-runtime-activity.ts`、`services/conversation-projection.ts`、`services/conversation.ts`（全干净） | 消除历史事件重放把 `task.status === "inactive"` 误当每步暂停及用最后一条用户引导消息重算起点的双源失真；以同一套事件活跃段累加器从持久化协议事件精确恢复活跃耗时 |
| `AH-03` | P2 | 终态收敛错报（共性共享机制） | 操作员在流式派发子代理期间点击「停止任务」，系统先结算 `task.stop.settled`，紧接着仍发射 `task.infrastructure.failed`（`dispatch-agent / execute-detached-worker`，原因 `ExecutionCancellationError`），污染错误产物并触发收件箱 attention 提醒 | `orchestrator/dispatch-agent-tool.ts`、`engine/task-root-ingress-delivery.ts`（全干净） | **横向审计 + 共性根治**：在分离派发交付/恢复回调与终态生命周期回收入口统一校验任务级取消原因与 `dispatchRecoveryCandidatesInTransaction` 停机边界，已由操作员停止收敛的派发不再误报基础设施故障 |
| `AH-04` | P2 | 功能不可达 | 真实 Task 对话中所有 agent 轮次经 `ConversationCard` 路由到 `ChatBubble`，而 Task Rewind 仅挂在 `CardOverflowMenu`（`Card` 分支），导致任务级时间线回退在渲染路径完全不可达 | `components/ChatBubble.tsx`、`components/ConversationTurnControl.tsx`（全干净） | 在 `ChatBubble` 底部统一轮次控制栏按现有权威契约挂载 Task Rewind（`submitTaskRewind` + 既有确认弹窗与取消分支），与普通会话检查点回退共享同一交互位且保留明确独立文案 |
| `AH-05` | P2 | 计费矛盾 | 全部未定价模型（`0%` 覆盖率）在 Settings -> Usage 中显示 `$0` | `components/settings/UsagePanel.tsx`、`utils/format-usage.ts`（**并行任务脏文件**） | **并行隔离**：经 `git diff` 核实并行任务已在工作树新增 `formatUsageSummaryCost` 展示未定价标签，本轮绝不覆盖或重复修改 |
| `AH-06` | P3 | 键盘焦点丢失 | 在 Artifact Space 检视器中对「置顶/取消置顶」按 Enter，列表重排但焦点跳回右上角「关闭」按钮 | `components/ArtifactSpace.gallery.ts`（干净） | 将检视器打开聚焦副作用依赖收敛为原始值 `selectedItemID = createMemo(() => selectedItem()?.id ?? null)` 并比对 `id !== previousID`，同 ID 置顶切换保持原焦点不动 |
| `AH-07` | P3 | 检索排序错位 | `Ctrl+K` 搜索 `space` 时因隐藏关键字 `workspace` 命中 `Suggested` 组 `Directory path` 排第一，`Open Artifact Space` 退居第四；中文搜 `MCP` 时 `编程` / `通用工作` 压过 `MCP 连接` | `components/command-palette-grouping.ts`（干净）、`components/CommandPalette.commands.ts`（仅 L24–360 脏，L455 干净） | 非空查询时在 `presentCommandPaletteEntries` 按匹配层级（可见标题精确/词边界前缀 > 标题子串 > 提示词 > 隐藏关键字）同时排序组内条目与分组顺序，空查询保持原建议顺序 |
| `AH-08` | P3 | 导航范围矛盾 | 左侧导航标为 `Tasks` / `任务`，点入后主标题为 `Missions` / `多步任务` 且仅包含多步任务与子任务，搜不到侧栏里存在的独立任务 | `i18n/en-US.json`、`i18n/zh-CN.json`（精确分块提交） | 统一左侧导航标签、提示说明、视图标签与搜索范围说明为 `Missions` / `多步任务`，并明确指出独立任务位于侧栏项目列表 |
| `AH-09` | P3 | 记忆文案矛盾 | 零对话状态下手动添加 2 条快捷偏好规则，上方待整理提示却声称“有 2 条对话偏好信号待自动整理”，空文档提示也未明确仅指提炼文档 | `i18n/en-US.json`、`i18n/zh-CN.json`（精确分块提交） | 将 `memory.global_pending` 改为中性的双语汇总表述（涵盖对话信号与快捷规则），并明确 `memory.global_document_empty` 指向个人偏好文档本身 |
| `AH-10` | P3 | 审批文案冗余 | 内置工具 `dispatch_agents` 的 `Allow for Task` 范围说明出现重复标识：“future dispatch_agents calls via dispatch_agents” | `utils/permission-grant-scope.ts`（干净）、`i18n/{en-US,zh-CN}.json`（精确分块提交） | 当 `provider_tool` 的 `provider` 展示名与 `tool` 同名或为空时切换专用内置工具文案模板，仅在存在独立外部提供方（如 MCP 服务）时附加 `via {{provider}}` |

---

## 二、`AH-03` 共享调度与终态收敛横向审计结论

按 `AGENTS.md` 第一节对共享分离派发与终态回收链路完成全维审计：

1. **全生产入口**：
   - `packages/opencorvus/src/orchestrator/dispatch-agent-tool.ts`（`dispatch_agent` 与 `dispatch_agents` 共用 `detachDispatchExecution` -> `deliver` / `onDeliveryFailure`）。
   - `packages/opencorvus/src/engine/task-root-ingress-delivery.ts`（`reconcileTerminalAgentLifecycleDelivery`，供实时分离交付和冷重启恢复共用）。
   - `packages/opencorvus/src/engine/abandoned-dispatch.ts`（冷重启/孤立派发清扫，通过 `unresolvedDispatchRecoveryPageInTransaction` -> `dispatchRecoveryCandidatesInTransaction` 筛选候选后调用 `reconcileTerminalAgentLifecycleDelivery`）。
   - `packages/opencorvus/src/task-api/cancellation.ts`（`requestTaskCancellation` / `cancelTask` 发出 `task.stop.requested`、以 `ExecutionCancellationError(actor="user", source="task.cancel", taskID)` 中止子树并提交 `task.stop.settled`）。
2. **Task / Mission / Session Execution Occurrence（执行轮次）**：
   - 唯一权威判定器为 `dispatchRecoveryCandidatesInTransaction(db, { descriptors })`（`packages/opencorvus/src/engine/dispatch-recovery-candidates.ts:310-441`），它同时校验 `deleted === 1`、`currentEpoch !== lineage.payload.execution_epoch`、`boundaryRequested === 1`（`task.stop.requested`）以及 `dispatchCoveredByStop`（停机边界覆盖该编排器消息）。
3. **根因与旧路径未根治原因**：
   - **缺口 1（实时分离回调）**：`dispatch-agent-tool.ts:553` 的 `deliver` 在 `executionError` 为 `ExecutionCancellationError` 时无条件 `throw executionError`，直接掉入 `onDeliveryFailure`（L588–621），后者无条件调用 `recordTaskInfrastructureError` 并发射 `task.infrastructure.failed`（触发 `mailbox.ts:116` 的 `attention: true` 告警）。
   - **缺口 2（终态生命周期回收竞态）**：`task-root-ingress-delivery.ts:569–584` 的 `reconcileTerminalAgentLifecycleDelivery` 在 `lifecycleStatus.reason === "error" || "aborted"` 分支先调用 `settleTerminalAgentLifecycleFailure`（立刻写入 `task-infrastructure-error` 并广播 `task.infrastructure.failed`），直到 L618 调用 `dispatchTaskLoop({ admitInTransaction })` 才检查 `dispatchRecoveryCandidatesInTransaction`。一旦任务停机与子代理终止竞态，即使唤醒被忽略，故障产物与告警事件也已被持久化。
4. **正常路径、重试与重启恢复、串并行前沿与多项目隔离**：
   - **真故障保留**：当任务仍处于当前活跃执行轮次且未被停机边界覆盖时（如子代理真实崩溃、工具协议异常、或活跃任务内单子会话异常终止），`dispatchRecoveryCandidatesInTransaction` 返回非空且非任务级取消，原基础设施故障落盘与编排器唤醒契约（如 `task-control-cross-process-dispatch.test.ts`）100% 保持不变。
   - **停机后恢复新轮次**：同一任务在 `task.stop.settled` 后由用户发送新消息进入 `epoch + 1`，新派发携带新 `execution_epoch` 且不受旧停机边界覆盖，后续若发生真实故障仍正常上报。
   - **并行 `dispatch_agents` 前沿**：全任务停止覆盖同一 `orchestrator_message_id` 下全部并行子成员，所有并行子代理退出均收敛为静默跳过，0 条伪造基础设施故障。
   - **多项目隔离**：取消原因匹配精确 `origin.taskID === input.taskID`，`dispatchRecoveryCandidatesInTransaction` 按 `(taskID, dispatchID, sessionID)` 精确过滤，Project A 停机绝不影响 Project B 真实故障上报。

---

## 三、验证与交付计划

1. **后端正向契约测试**：新增 `packages/opencorvus/test/harness-slices-ag-ah-astra-remediation.test.ts`，覆盖 `AG-01`（`PATCH /config` 400 OpenAPI Schema）、`AG-02`（refresh 路由 OpenAPI 描述与摘要）、`AG-03`（冷重启/基础设施放弃后的 `question.abandoned` 返回 `410 QuestionRequestAbandonedError`，未知 ID 仍返回 `404 NotFoundError`）、`AG-04`（OpenAPI `x-opencorvus-directory` header 与 `?directory=` 必选其一契约）、`AH-03`（任务停止期间分离派发 `ExecutionCancellationError` 退出与 `reconcileTerminalAgentLifecycleDelivery` 竞态不产生 `task.infrastructure.failed`，而活跃任务真实子代理故障仍正常记录并唤醒，并验证多项目隔离与停机后新轮次真故障）。同步回归 `question-process-projection.test.ts`、`round18-backend-remediation.test.ts` 与 `task-control-cross-process-dispatch.test.ts`。
2. **前端纯逻辑正向测试（零 UI 自动化测试）**：新增 `packages/overlay/test/slices-ag-ah-coherence.test.ts`，覆盖 `AH-02`（事件流活跃时长恢复排除空闲间隔且不受中间 `agent.coordination.requested` / 引导消息截断，精确复原 40s+ 停止任务时长）、`AH-07`（非空查询 `space` / `MCP` 排序使可见标题词边界命中优先于隐藏 `workspace` / 关键字命中，空查询保持原序）、`AH-10`（同名内置工具 `dispatch_agents` 与异名 MCP 工具审批范围文案分化）。
3. **静态与构建门禁**：`packages/opencorvus` `typecheck`；`packages/overlay` `check:i18n`、`check:css-tokens`、`typecheck`、`build`；全仓 `check:module-topology`、`check:package-topology`、`check:architecture-index`；提交后基于 `HEAD` 同步 `packages/sdk/openapi.json` 与中英文 `api.mdx` 并通过 `api:routes-check --treeish HEAD` 与 `docs:check --treeish HEAD`。
4. **可见有头 Chrome 实机视觉复验（端口 `17986` / `17987`）**：使用 Node.js Playwright 启动可见 Google Chrome（`headless: false`）与新构建 `packages/overlay/dist-vite`，在双语双主题与 `1024×760` + `110%` 缩放下逐项复验 `AH-01`、`AH-02`、`AH-03`、`AH-04`（点击任务轮次 Rewind -> 取消 -> 确认回退）、`AH-06`（Enter 切换置顶焦点留在按钮上）、`AH-07`（`space` / `MCP` 默认第一项）、`AH-08`（导航标签与标题一致为 Missions/多步任务）、`AH-09`（快捷规则中性待整理提示）与 `AH-10`（`dispatch_agents` 审批说明无重复标识），逐张人工查阅全部复验截图并确认 0 `pageerror`、0 监听端口残留。

---

## 四、交付提交台账、验证结果与 13 张可见有头浏览器复核记录

### 4.1 交付提交清单

| 提交 SHA | 范围与内容 |
|---|---|
| `f2252f46e` | `fix(opencorvus)`：根治 `AG-02`（refresh 路由范围与中文文档）、`AG-03`（`publication.terminalAt` 单源终态 + `410 QuestionRequestAbandonedError` + 路由生命周期契约）、`AG-04`（OpenAPI `x-opencorvus-directory` 与 `?directory=` 必选其一契约）、`AH-03`（分离派发取消边界与 `reconcileTerminalAgentLifecycleDelivery` 竞态防误报 `task.infrastructure.failed`），新增正向契约测试 `packages/opencorvus/test/harness-slices-ag-ah-astra-remediation.test.ts`；并验证 `HEAD` 已落地的 `AG-01`（`PATCH /config` 400 `ProviderModelNotFoundError`）。 |
| `3caedafc5` | `chore(sdk,docs)`：严格基于已提交 `HEAD`（`f2252f46e`）同步 `packages/sdk/openapi.json` 及中英文 `packages/web/src/content/docs/{reference,zh-cn/reference}/api.mdx`。 |
| `6e0730569` | `fix(overlay)`：根治 `AH-01`（Artifact Space 容器查询 `max-width: 560px` 窄中栏响应式布局）、`AH-02`（事件流统一活跃时长累加与根会话合并区间回退，刷新保持一致）、`AH-04`（`ChatBubble` 暴露任务轮次 Rewind 与既有确认弹窗）、`AH-06`（按 `selectedItemID` 原始值防抖保留置顶按钮键盘焦点）、`AH-07`（`CommandPalette` 非空查询可见标题词前缀分级排序）、`AH-08`/`AH-09`/`AH-10`（双语导航对齐 `Missions`/`多步任务`、快捷规则中性待整理提示、内置工具审批去重文案），新增纯逻辑正向测试 `packages/overlay/test/slices-ag-ah-coherence.test.ts`。 |
| `d24b6f71c` | `fix(opencorvus)`：将 `packages/opencorvus/src/server/routes/squad-route-operations.ts` 中由前序并行提交引入的直接数据库查询下沉至 `packages/opencorvus/src/mission/squad-dependencies.ts`（`dependentMissionIDsForExpertSquad`），消除 `.husky/pre-push` 中 `api:routes-check` 的 3 项静态违规（`no-sql-import`、`no-storage-db-import`、`no-database-use`）。 |

> 并行隔离备注：`AG-01` 的 `routes/global.ts` 同构修复与 `AH-05` 的 `UsagePanel.tsx` / `format-usage.ts` 未定价汇总修复均已在并行工作树中由其他任务落地，本轮保持原样不覆盖。

### 4.2 自动化测试、静态门禁与构建结果

- `bun test packages/opencorvus/test/harness-slices-ag-ah-astra-remediation.test.ts`：**3/3 PASS**（28 assertions）
- `bun test packages/opencorvus/test/round18-backend-remediation.test.ts`：**25/25 PASS**
- `bun test packages/opencorvus/test/task-control-cross-process-dispatch.test.ts`：**8/8 PASS**
- `bun test packages/opencorvus/test/round10-wave121-astra-remediation.test.ts`：**14/14 PASS**（32 assertions，含 `AG-07` 专家团卸载依赖校验）
- `bun test packages/overlay/test/slices-ag-ah-coherence.test.ts`：**3/3 PASS**（17 assertions）
- `packages/opencorvus` `typecheck`：**PASS**
- `packages/overlay` `check:i18n`（2 locales, 5939 keys）、`check:css-tokens`、`typecheck`、`build`（`vite build` + `check:renderer-surface`）：**全部 PASS**
- 全仓拓扑与文档门禁：`check:module-topology`（2072 modules，0 静态环，0 server 环）、`check:package-topology`（10 packages）、`check:architecture-index`（21 docs, 99 targets）、`docs:check --treeish HEAD`（479 ops, 29 groups）：**全部 PASS**

### 4.3 可见有头 Chrome 实机复验台账（13/13 张人工审图通过）

隔离运行于端口 `17986`（后端）与 `17987`（新构建 UI 静态与代理），Node.js Playwright 启动可见 Google Chrome（`headless: false`），全程 **0 `pageerror`**、结束后 **0 监听端口残留**（`17981`–`17984`、`17986`–`17987` 均无 `LISTENING`）：

| 序号 | 复验截图 | 对应缺陷 | 人工审图确认结论 |
|---|---|---|---|
| 1 | `01-ah08-nav-missions-en.png` | `AH-08` | 左侧导航与主视图标题均统一为 `Missions`，搜索提示明确说明仅检索 Missions/sub-tasks，独立任务见侧栏项目列表 |
| 2 | `02-ah07-cmdk-space-en.png` | `AH-07` | 英文 `Ctrl+K` 输入 `space`，`Open Artifact Space` 排第 1（压过 `Directory path`），按 Enter 直达 Artifact Space |
| 3 | `03-ah06-pin-focus-before.png` | `AH-06` | Artifact Space 检视器聚焦于 `Pin artifact` 按钮 |
| 4 | `04-ah06-pin-focus-after.png` | `AH-06` | 按 Enter 切换为 `Unpin artifact` 后，可见焦点环仍停留在 `[data-ui="space-inspector-pin"]` 上，未跳回关闭按钮 |
| 5 | `05-ah01-space-dock-1024-110-en.png` | `AH-01` | `1024×760` + `110%` 缩放并展开右侧 Evolution 停靠栏，英文 Artifact Space 头部紧凑化（约 `92px`），两张产物卡片完整可浏览且与底栏无重叠 |
| 6 | `06-ah01-space-dock-1024-110-zh.png` | `AH-01` / `AH-08` | 同视口与缩放下中文 Artifact Space 头部紧凑且产物卡片清晰可滚，左侧导航同步显示 `多步任务` |
| 7 | `07-ah07-cmdk-mcp-zh.png` | `AH-07` | 中文 `Ctrl+K` 输入 `MCP`，`MCP 连接` 排第 1（压过 `编程` 与 `通用工作`） |
| 8 | `08-ah09-memory-quick-rules-en.png` | `AH-09` | 0 对话手动添加 2 条快捷规则，上方中性提示 `"2 preference updates are waiting to be organized into Personal Preferences."`，空文档提示明确指向个人偏好文档 |
| 9 | `09-ah10-permission-dispatch-agents-en.png` | `AH-10` | 内置 `dispatch_agents` 审批说明显示 `"Choosing \"Allow for Task\" approves future dispatch_agents calls (including different arguments)."`，消除冗余 `"via dispatch_agents"` |
| 10 | `10-ah02-ah03-task-stopped-live.png` | `AH-02` / `AH-03` | 操作员停止派发中任务后，实时页头显示 `24s`，`/task/:id/conversation` 含 `task.stop.settled` 且 `task.infrastructure.failed` 计数为 `0` |
| 11 | `11-ah02-ah03-task-stopped-reloaded.png` | `AH-02` | 整页重载同一已停止任务后，页头活跃耗时仍稳定保持 `24s`（无跌落失真） |
| 12 | `12-ah04-task-rewind-dialog.png` | `AH-04` | 渲染态 Task 代理轮次底部可直接点击 Rewind 按钮并弹出 `"Rewind to this step"` 确认弹窗，取消后时间线完整保留 |
| 13 | `13-ah04-task-rewind-confirmed.png` | `AH-04` | 确认 Rewind 后目标轮次之后的内容干净收敛，时间线状态一致 |
