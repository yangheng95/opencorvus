# OpenCorvus Harness 第三十六轮 Astra 实机深度审计与源码根因优化方案（Slices EO–ER · 隔离端口 19011–19025）

## 1. Recall（原始要求、验收指标、硬约束与全仓核查）

- **用户原始要求**：
  > `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **隔离端口与严格流式约束**：
  - 审计端口：`19011`–`19014`（Server，服务端）与 `19021`–`19024`（Strict Streaming Mock LLM，严格流式模拟大语言模型，`nonStreamingCount = 0`）。
  - 实机复验端口：`19015`（Server）与 `19025`（Strict Streaming Mock LLM，`nonStreamingCount = 0`）。
  - 全部 10 个端口起跑前已验证 `ALL_10_PORTS_FREE_19011_19025`，收尾后再次核实全部释放。
- **硬约束（遵循 `AGENTS.md`）**：
  - 单一真源根因修复，禁止后备路径（fallback）、旧协议兼容层、影子状态、绕行补丁与无分析改动。
  - 所有大语言模型（LLM，Large Language Model）交互必须严格流式（`nonStreamingCount = 0`）。
  - 绝不新增、修改或运行用户界面（UI，User Interface）自动化测试；UI 验收仅使用可见有头（headed）Chromium 实机交互 + 截图人工视觉复核。
  - 非 UI 后端修复必须配聚焦正向契约测试，禁止纯负向断言测试。
  - 零跨文件并发污染：跳过所有兄弟任务预存脏文件（不碰 `packages/overlay/src/i18n/en-US.json` / `zh-CN.json` 及并发 OpenAPI 漂移面），按精确路径提交（`git commit --only -- ...`），并经完整 `.husky/pre-push` 门禁推送，绝不使用 `--no-verify`。
- **四路独立 Astra 实机只读审计实测汇总（全部 exit 0，零安全过滤中断）**：
  - **Slice `EO`（端口 `19011`/`19021` · Automations / Continuous Goals / Project Memory / Panel）**：275 HTTP、31 服务器发送事件（SSE，Server-Sent Events）、3 次冷重启、44 条 SQLite 核查、`108/108` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`EO-01`..`EO-05`，含 1 P1 + 4 P2）。
  - **Slice `EP`（端口 `19012`/`19022` · Channel Ingress/Delivery / Tools / Hooks / Permissions / Questions）**：190 HTTP、283 SSE、6 次冷重启、45 条 SQLite 核查、`132/132` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`EP-01`..`EP-05`，含 4 P1 + 1 P2）。
  - **Slice `EQ`（端口 `19013`/`19023` · Missions / Work Ledger / Archive / Mailbox 桌面界面）**：16/16 视口/主题/双语矩阵、156 张可见截图、`pageErrors = 0`、`111/111` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`EQ-01`..`EQ-05`，4 Medium + 1 Low）。
  - **Slice `ER`（端口 `19014`/`19024` · Settings 13 面板全量深审）**：16×13 面板矩阵、276 张可见截图、`pageErrors = 0`、`6/6` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`ER-01`..`ER-05`，1 High + 4 Medium）。
- **主 Agent 独立核查与审图结论**：
  - 逐一审阅四份报告与原始缺陷截图（`ER-deleted-test.png`、`ER-policy-result.png`、`ER-discovery-en.png`、`ER-usage-end.png`、`EQ-01-after.png`、`EQ-02-narrow.png`、`EQ-04-zh-list.png`），确认全部 20 项均为真实根因问题，目标文件在当前工作区均为干净状态。
  - 其中 `EO-05`（`control/message-schema.ts` OpenAPI JSON Schema 分支收紧，运行时 `superRefine` 已正确返回 HTTP 400）因需同步重生成 `openapi.json` / JS SDK / 双语 `api.mdx`，为避免与并发任务冲突，本轮明确记录并顺延至纯净 HEAD OpenAPI 同步波次；其余 **19/20 项 `[CLEAN]` 缺陷** 全部纳入本轮 Wave 195（后端 9 项）与 Wave 196（界面 10 项，零 `i18n/*.json` 修改）直接根治。

---

## 2. Wave 195 — 后端根因修复方案（9 项 `[CLEAN]`）

| 编号 | 级别 | 目标文件 | 现象与根因 | 单一真源根因修复 |
|---|---|---|---|---|
| `EO-01` | P1 | `packages/opencorvus/src/engine/cancellation-scope.ts` | 对空闲中的独立会话调用 `POST /coding/chat/session/{id}/abort`（`stopKind: "background"`）返回 `200 true`，但 `cancelSessionPromptInScope` 未在无活跃控制器时暂停该会话的活跃 Continuous Goal，导致后续后台续跑并继续消耗轮次预算。 | 在 `cancelSessionPromptInScope` 对非运行时关机停机（`!runtimeShutdown`）路径中，先暂停该独立所有者对应的活跃 Continuous Goal（`pauseChatContinuousGoalOnAbort`），保证空闲或忙态背景停止语义一致。 |
| `EO-02` | P2 | `packages/opencorvus/src/control/message.ts` | 并发共享同一条已断连流式控制请求的调用方在 `runResult.type !== "completed"` 时被抛出通用 `Error("Non-streaming control message aborted unexpectedly")` 并映射为 `500 UnknownError`，而持久恢复重放返回 `409 ControlExecutionInterruptedError`。 | 当 `runResult.type !== "completed"` 时统一以 `ControlExecutionInterruptedError` 结算，对齐并发调用方与持久恢复的确定性 409 契约。 |
| `EO-03` | P2 | `packages/opencorvus/src/scheduler/automation-projection-core.ts`<br>`packages/opencorvus/src/scheduler/automation-projection.ts` | Automation `lastRun` 按 `scheduled_due_at DESC` 选择“最近一次已执行 Fire”，导致补跑的早到期 Fire 或后发生的手动 Fire 覆盖/被覆盖为错误时间戳。 | 历史投影与调度前沿（含批量前沿 SQL）统一按实际执行首启时间（`MIN(attempt.time_created, run.started_at)`）降序选取 `latestFire`，配确定性平手序（`scheduled_due_at DESC, time_created DESC, id DESC`）。 |
| `EO-04` | P2 | `packages/opencorvus/src/memory/search.ts` | `search` 仅在 `chunk` 模式计算 `onlyChunk` 且在裁剪尾部换行后再与原文比较覆盖度，导致 `chunk` 丢弃 `\n\n` 后仍声称 `full_file`，而同文件的 `file` 模式却返回 `excerpt`。 | 在 `chunk` 与 `file` 双模式下统一计算 `onlyChunk`，并用最终返回文本与原始持久化 `hit.content` 精确比对覆盖度后再判定 `full_file`。 |
| `EO-05` | P2 (显式顺延) | `packages/opencorvus/src/control/message-schema.ts` | 运行时 `superRefine` 已正确返回 HTTP 400 拒绝 `taskID+sessionID` 与外链通道+`sessionID`，但 OpenAPI JSON Schema 仍保留宽松分支。 | 避免并发 OpenAPI 漂移，本轮保持运行时 400 权威校验不变，登记为纯净 HEAD OpenAPI 同步跟进项。 |
| `EP-01` | P1 | `packages/opencorvus/src/channel/ingress/interaction.ts` | `questionAnswers` 对单题文本执行 `text.trim()`，将 `" blue "` 静默变为 `"blue"` 并误选选项，破坏了精确选项匹配语义。 | 单题直接返回 `[[text]]`（不裁剪），仅保留结构化多题 JSON 与 `activity_reconciliation` 语义，交由规范问题校验器裁决空白与选项匹配。 |
| `EP-02` | P1 | `packages/opencorvus/src/channel/ingress/effect-selection.ts`<br>`packages/opencorvus/src/channel/ingress.ts` | 非法多选/重复答案（如 `[["blue"],["soft","soft"]]`）先写入 `ChannelIngressAcceptedTable` 后再于执行阶段抛 `QuestionAnswerValidationError`，导致同一 `request_id` 永久卡死为 `409 ChannelIngressOutcomeUnknownError`。 | 在持久接受写入之前调用共享语义校验器 `validateAnswers`（`question/pending-lifecycle.ts`），前置拒绝非法答案并直接抛出 400 `QuestionAnswerValidationError`，零脏占位记录。 |
| `EP-03` | P1 | `packages/opencorvus/src/channel/ingress/delivery.ts` | `begin` 仅通过 `delivery.occurrence` 检查交互终态，原始通知正确退场，但重复引导提示（`result_id` 存交互 ID、`occurrence` 存入站接收 ID）在问题/权限解决后仍可被 `claimed`。 | `begin` 同时检查 `result_id` 关联交互，当关联交互已离场且对应 `ChannelIngressOutcomeTable` 结果为 `panel_response` 时原子删除该待发提示并返回 `conflict`，同时完整保留 `interaction_answered` 成功回执与已认领（`ambiguous`）投递。 |
| `EP-04` | P1 | `packages/opencorvus/src/engine/model-task.ts` | `ChannelBinding` 仅校验非空字符串，放行如 `{"platform":"telegram","channel":"12345","thread":"bad-topic"}` 的非法地址进入 `POST /task` 并排入无法投递的通知。 | 在 `ChannelBinding` 上复用 `@opencorvus-ai/channel-config` 的 `validateChannelDestination`（通过 `.superRefine` 保持 OpenAPI Schema 零漂移），在任务受理前统一拦截非法通道目标。 |
| `EP-05` | P2 | `packages/opencorvus/src/hooks/matcher.ts` | `DeclarativeHookMapSchema` 允许在非工具生命周期事件（如 `UserPromptSubmit`）上配置工具 `matcher`，导致合法对话被误拦截。 | 在 `DeclarativeHookMapSchema` 上增加 `.superRefine`，当事件不在 `TOOL_MATCHED_EVENTS` 集合内且配置了 `matcher` 时明确拒绝。 |

---

## 3. Wave 196 — 桌面界面根因修复方案（10 项 `[CLEAN]`，零 `i18n/*.json` 修改）

| 编号 | 级别 | 目标文件 | 现象与根因 | 单一真源根因修复 |
|---|---|---|---|---|
| `EQ-01` | Medium | `packages/overlay/src/components/MissionBoard.model.ts` | 聚焦右侧泳道时收到新记录，看板跳回首泳道；自动显露副作用用 `!== "all"` 判断项目筛选，但“全部项目”状态值为 `""`。 | 复用 `filtersActive()` 并在纯数据刷新且未改变筛选条件时保持当前聚焦泳道不跳动。 |
| `EQ-02` | Medium | `packages/overlay/src/styles/surfaces/mailbox.css` | 展开 Mailbox 消息详情时超长文件名（503px）在 168px 容器内被裁切。 | 为展开详情文本节点补齐 `min-width: 0; max-width: 100%; overflow-wrap: anywhere;`。 |
| `EQ-03` | Medium | `packages/overlay/src/components/MissionBoard.model.ts` | 删除 Mission 时按未分组原数组索引计算下一焦点，跳到无关或屏外卡片。 | 删除前按实际渲染顺序捕获前后相邻卡片 ID，删除后优先聚焦并显露存活邻居。 |
| `EQ-04` | Medium | `packages/overlay/src/components/MissionBoard.model.ts` | 列表视图点击状态快捷跳转（`Completed`/`已完成`）只滚内层泳道而非外层滚动区，`scrollTop` 保持 `0`。 | 列表模式下在聚焦前对目标分组标题调用 `scrollIntoView({ block: "start", behavior: ... })`。 |
| `EQ-05` | Low | `packages/overlay/src/components/MissionBoard.tsx`<br>`packages/overlay/src/components/MissionDraftEditDialog.tsx` | 搜索筛选下保存最后一条匹配草稿后关闭弹窗，焦点落回 `BODY`。 | 为草稿编辑弹窗提供显式还焦解析器（存活编辑钮 → 已保存回执 → 搜索框）。 |
| `ER-01` | High | `packages/overlay/src/components/settings/providers/provider-connections.ts`<br>`packages/overlay/src/components/settings/skill-market/skill-install-form.ts` | 未保存的 Provider 配置草稿与 Skill 安装表单未向 `setUnsavedExitGuardState` 注册，浏览器刷新直接静默丢失。 | 在 Provider 草稿与 Skill 安装表单内按作用域接入/清理 `setUnsavedExitGuardState`。 |
| `ER-02` | Medium | `packages/overlay/src/components/settings/providers/controller.ts`<br>`packages/overlay/src/components/settings/providers/provider-connections.ts` | 打开编辑态后删除该 Provider，编辑区仍停留在已删 Provider 上且可触发连通性测试。 | 删除成功后原子关闭/清退匹配的编辑态与未保存草稿，并恢复合理焦点。 |
| `ER-03` | Medium | `packages/overlay/src/components/settings/skill-market/skill-install-form.ts`<br>`packages/overlay/src/components/settings/skill-market/market-install.ts` | 以 `Policy: Deny` 安装 Skill 后仍展示可挂载成功横幅，因为表单重置早于策略读取。 | 在表单重置前捕获提交时的 `policy`，当 `policy === "deny"` 时展示已有的本地化策略拒绝状态文案（零词典新增）。 |
| `ER-04` | Medium | `packages/overlay/src/components/settings/providers/controller.ts`<br>`packages/overlay/src/components/settings/providers/views.tsx`<br>`packages/overlay/src/components/settings/providers/provider-view-model.tsx` | 搜索仅命中 Local Environment Discovery 项时顶部仍显示 `0 / 93` 与“无匹配服务商”，且 `ArrowDown` 跳过发现结果操作。 | 将去重后的 Discovery 匹配项纳入匹配计数、空状态判断与键盘上下导航序列。 |
| `ER-05` | Medium | `packages/overlay/src/styles/surfaces/usage.04-activity.css`<br>`packages/overlay/src/components/settings/usage-charts.tsx` | 月度 Usage 热力图切换日期标签时网格宽度由 `1177px` 漂移至 `1258px`，导致键盘聚焦的 `Dec 31` 滚出视口。 | 独立固定列宽轨道避免受刻度标签文案撑宽，并在布局稳定后的 `requestAnimationFrame` 中将聚焦桶滚入可见区。 |

---

## 4. Delivery Ledger（实施与验收台账）

- **Wave 195（后端 9 项 `[CLEAN]` 根因修复 + 4 组正向契约单测）**：
  - 改动文件：`packages/opencorvus/src/engine/cancellation-scope.ts`、`packages/opencorvus/src/continuous-goal/store.ts`、`packages/opencorvus/src/control/message.ts`、`packages/opencorvus/src/scheduler/automation-projection-core.ts`、`packages/opencorvus/src/scheduler/automation-projection.ts`、`packages/opencorvus/src/memory/search.ts`、`packages/opencorvus/src/channel/ingress/interaction.ts`、`packages/opencorvus/src/channel/ingress/effect-selection.ts`、`packages/opencorvus/src/channel/ingress/delivery.ts`、`packages/opencorvus/src/engine/model-task.ts`、`packages/opencorvus/src/hooks/matcher.ts`、`packages/opencorvus/test/round36-backend-astra-remediation.test.ts`。
  - 静态与单测验证：`bun run check:module-topology -- --working-tree` 通过（`2169 modules, 13102 static edges, static cycles 0`）；`bun test packages/opencorvus/test/round36-backend-astra-remediation.test.ts` 通过（`4 pass, 0 fail, 14 expect() calls`）。
- **Wave 196（桌面界面 10 项 `[CLEAN]` 根因修复，零 `i18n/*.json` 修改）**：
  - 改动文件：`packages/overlay/src/components/MissionBoard.model.ts`、`packages/overlay/src/components/MissionBoard.tsx`、`packages/overlay/src/components/MissionDraftEditDialog.tsx`、`packages/overlay/src/styles/surfaces/mailbox.css`、`packages/overlay/src/components/settings/providers/provider-connections.ts`、`packages/overlay/src/components/settings/providers/controller.ts`、`packages/overlay/src/components/settings/providers/views.tsx`、`packages/overlay/src/components/settings/skill-market/skill-install-form.ts`、`packages/overlay/src/components/settings/skill-market/market-install.ts`、`packages/overlay/src/styles/surfaces/usage.04-activity.css`、`packages/overlay/src/components/settings/usage-charts.tsx`。
  - 静态门禁验证：`check:i18n ok (2 locales, 6107 top-level keys)`、`vite build + check:renderer-surface` 通过、`check:css-tokens` 通过（`15816 references across 2 documents`）。
- **端口 `19015`/`19025` 真实服务端 + 可见有头 Chromium 实机复验**：
  - HTTP 契约实测：`EP-04` 非法 Telegram `channelBinding` 返回 `400`；`EP-05` `UserPromptSubmit` 工具 `matcher` 返回 `400`；严格流式模拟 LLM `nonStreamingCount = 0`。
  - 可见有头 Chromium 视觉复核（4 图全审：`r36-verify-providers.png`、`r36-verify-usage.png`、`r36-verify-skills.png`、`r36-verify-missions.png`）：`pageErrors = 0`，Usage 时间轴按 `End` 移焦至 `Dec 31, 2026` 后网格宽度保持 `720px -> 720px` 零漂移且焦点框与浮窗完全可见。
- **架构索引与显式顺延**：
  - `bun run check:architecture-index` 通过（`21 current documents indexed, 100 local Markdown targets verified`）。
  - `EO-05`（`control/message-schema.ts` OpenAPI JSON Schema 分支收紧，运行时 `superRefine` 已返回 HTTP 400）显式顺延至纯净 HEAD OpenAPI 同步波次。

