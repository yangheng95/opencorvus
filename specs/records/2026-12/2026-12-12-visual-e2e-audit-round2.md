# 可视化端到端深度审计（第二轮）与调度 / 投影 / UI 缺陷根因修复方案

## Recall

- **用户原始要求**：继续进行可视化的端到端（End-to-End，E2E）测试，确保框架没有调度（scheduling）和用户界面（User Interface，UI）以及任何可见的缺陷（bug）。
- **测试环境与验收指标**：
  - 真实模型提供方（Provider）：`openai/gpt-6.1-sol`，隔离 `OPENCORVUS_HOME`（复制凭据 `auth.json` 与模型目录 `models.json`，验收结束后彻底删除），隔离服务端 `http://127.0.0.1:17892/ui/`，两个独立 Git 项目工作区 `gamma-billing` 与 `delta-docs`。
  - 真实可见桌面浏览器：Windows 平台 Node.js 启动 Playwright Chromium（`headless: false`、`1440×900`、`deviceScaleFactor: 2`），人工通过截图逐张视觉复核。
  - 验收门槛：零浏览器控制台错误（console error）、零页面未捕获异常（pageerror）、零 HTTP 4xx/5xx（正常用户取消/重连 `ERR_ABORTED` 除外）、所有调度取消/终态收敛/投影一致性与可见 UI 缺陷根因修复并二次实机视觉复验。
- **硬约束**：
  - 禁止编写、修改或运行任何 UI 自动化测试（包括 DOM、组件渲染、快照、文案断言、Playwright test）。
  - 调度、队列、唤醒、取消、并发和终态收敛问题必须做全仓横向审计，单一事实源根因修复，禁止后备路径（fallback）、影子状态或症状补丁。
  - 先落盘规格文档并更新 `specs/README.md` 与 `specs/records/2026-12/README.md`，再改动业务代码；非 UI 改动补齐聚焦正向契约单元测试。
  - 严格保留工作区中所有并行/无关未提交变更，不混入本任务提交。
- **已读资料与全仓搜索结果**：
  - 后端调度与生命周期：`packages/opencorvus/src/session/status.ts`、`packages/opencorvus/src/session/loop.ts`、`packages/opencorvus/src/session/processor.ts`、`packages/opencorvus/src/session/shell-exec.ts`、`packages/opencorvus/src/session/status-publication.ts`、`packages/opencorvus/src/runtime/subagent-runtime.ts`、`packages/opencorvus/src/runtime/agent-loop.ts`、`packages/opencorvus/src/session/conversation-turn-adapter.ts`、`packages/opencorvus/src/session/prompt/state.ts`。
  - 前端投影与界面：`packages/overlay/src/services/tree-writer.ts`、`packages/overlay/src/utils/message-part.ts`、`packages/overlay/src/components/ChatBubble.tsx`、`packages/overlay/src/components/CardHeaderChrome.tsx`、`packages/overlay/src/components/CardParts.tsx`、`packages/overlay/src/components/AssistantMessageFailure.tsx`、`packages/overlay/src/components/App.tsx`、`packages/overlay/src/components/FloatingStatusHud.tsx`、`packages/overlay/src/styles/surfaces/floating-status-hud.css`、`packages/overlay/src/styles/surfaces/workspace.css`、`packages/overlay/src/components/settings/ScheduledAutomationsPanel.tsx`、`packages/overlay/src/styles/surfaces/automations.css`、`packages/overlay/src/components/settings/ExpertSquadMarketPanel.tsx`。
  - 审计期间并行合入 `main` 的提交：`b93ba4030` 已修复我们在第一阶段观测到的中途引导（`next_step` steer）未结算旧执行轮次导致 HUD 永久残留 `1 running` 问题；`ae1f1fb9c` 完成了扁平圆角黑白双色主题重构。本轮随后基于最新 `HEAD`（`ae1f1fb9c`）重建前端并重启隔离服务端完成了全表面实测。

---

## 一、第二轮实测覆盖矩阵

已在真实可见 Chromium GUI（Graphical User Interface，图形用户界面）中逐项实测并人工审图：
1. **双通道消息队列（Queue Dock）与中途引导（`next_step` Steer）**：排队展开/收起、多行内联编辑与保存、拖拽/按钮调序、移除、点击停止后队列暂停（parked）与全部恢复（`Resume all`）、`Ctrl+Enter` 中途引导注入与合并结果。
2. **交互式提问（`question` 工具）**：弹窗与时间线内联卡片单选提交、弹窗关闭与恢复执行。
3. **并行子代理（Subagent）与右侧工作台（Right Workbench Dock）**：2 个并发流式子代理、`Agents` 面板、`Explorer` 文件树、`HTML` 实时预览沙箱（`Preview`/`Source`）、`Review` Git 差异对比、并发 `Side chat` 流式对话。
4. **顶部栏与全局交互**：`Ctrl+K` 命令面板检索、收件箱（Mailbox）切换、侧边栏置顶/重命名、会话内查找（Find in conversation）、环境信息下拉（Environment information）、会话归档与设置页归档恢复（Archive -> Restore）。
5. **定时任务（Scheduled Automations）**：表单创建、立即运行（`Run now`）、运行态与成功记录、跳转关联对话、暂停/恢复切换、删除清理。
6. **遥测悬浮栏（Floating Status HUD）与手动上下文压缩（Compaction）**：用量/缓存命中浮层、上下文构成浮层、手动流式压缩（`~58.7K` -> `~10.7K`）及压缩后记忆连续性续聊。
7. **全设置页与深浅双色 + 中英文双语（`en-US` / `zh-CN`）逐页核查**：18 个设置页零报错、零横向溢出，逐页核查视觉与本地化遗漏。
8. **跨项目隔离、流式中途刷新恢复（Mid-Stream Reload）、服务端重启恢复与多步任务（Mission）停止/续跑**：10 秒命令流式中途整页刷新恢复运行态并收敛；服务端重启后零幽灵加载态；Mission 中途停止与续跑、任务看板列表与看板（List/Board）视图切换。

---

## 二、已确认缺陷深度分析与横向影响审计

### 缺陷 R2-#1（高优先级 / 调度与取消生命周期）：`beforeTurn` 期间取消仍发布迟到 `streaming` 且产生重复 `idle` 事件

- **可观察现象**：
  - 在 Chat 会话（`ses_h67igeMf9CijVvM8D0YC` 第 1 轮，截图 `04-r2-stop-parked-queue.png`）与 Mission 会话（`ses_-zUMQ6ki4zzZPh4oeLB6` 第 1 轮，`protocol_event` rowid `126`–`131`）中均稳定复现：
  - Chat 实测：用户在 `1797064494507` 点击停止后，前端立刻降回空闲态，但 2.8 秒后（`1797064497310`）后端仍向 `protocol_event` 写入 `{ type: "streaming" }`，随后在 `1797064497452` 和 `1797064497475` 连续写入两条完全相同的 `{ type: "idle" }`；期间界面出现约 3 秒状态分裂（头部/侧栏空闲、正文仍 `Thinking`、队列未暂停）。
  - Mission 实测：`mission.execution.closing` 在 `1797066826479` 落盘，125ms 后（`1797066826604`）仍写入 `{ type: "streaming" }`，随后 `1797066826694` 与 `1797066826715` 连续写入两条重复 `{ type: "idle" }`。
- **直接触发点与控制流根因**：
  1. `packages/opencorvus/src/session/loop.ts` 的 `beforeTurn`（第 849–892 行）在调用 `Session.beginAssistantReplyWithCommit`、`resolveTools`、`finalizeResolvedToolSkillSurface`、`SessionStatus.set(..., { type: "streaming" })` 与 `SessionSummary.summarize` 前后均未检查 `stepInput.abort.aborted`，导致在工具面冷解析（耗时长达数秒）期间用户点停止后仍继续推进至发布 `streaming`。
  2. `packages/opencorvus/src/session/status.ts` 的 `SessionStatus.set`（第 351–405 行）未拦截“已取消的 `promptGenerationOwner` 尝试进入执行态（`streaming` / `retry`）”，导致即使 `promptGenerationOwner.aborted === true`，调用 `SessionStatus.set` 仍会将 `executionStates[sessionID]` 覆写为 `streaming`（使 `SessionStatus.isActive` 再次变回 `true`）并持久化一条无效的 `streaming` 协议事件。
  3. `SessionStatus.set`（第 393–398 行）仅在 `publications[key]` 仍在途时去重相同状态；当第一条 `{ type: "idle" }` 已发布完毕并删除 `publications[key]` 后，第二条相同的 `{ type: "idle" }`（例如 `processor.ts:2243` 发布后 `loop.ts:1358` 再次调用 `settleAcceptedExecutionOccurrence`）仍会重复推送到 `Bus` 与 `protocol_event`。
- **横向影响审计（全部 5 处 `SessionStatus.set` 生产入口）**：
  - `session/loop.ts`（Chat / Mission / Task 主循环）、`session/processor.ts`（流式 chunk `start` 与重试 `retry` / 错误 `idle`）、`session/shell-exec.ts`（直连 Shell 执行）、`runtime/subagent-runtime.ts`（子代理终态）、`session/status-publication.ts`（独立项目身份与重启安全终态发布）。
  - 在 `SessionStatus.set` 中心单一入口拒绝“已中止 `promptGenerationOwner` 写入 `streaming`/`retry`”（保留 `idle` 与 `terminal`，且不影响 `settledOccurrence: true` 的持久化结算）并对已处于 `idle` 的同轮次重复 `idle` 去重，可一次性保护全部 5 个入口及所有会话类型（`assistant`/`mission`/`task`/`subagent`/`shell`），不存在局部补丁或双源。
  - 同时在 `loop.ts` `beforeTurn` 的 `Session.beginAssistantReplyWithCommit` 前、`resolveTools` 后及 `finalizeResolvedToolSkillSurface` 后检查 `stepInput.abort.throwIfAborted()`，若在持久化空助手消息之后中止，异常由 `runAcceptedTurn` 的 `catch` 接管并调用 `terminalizeIncompleteAssistant` 落盘 `MessageAbortedError`，`finally` 立刻释放资源并暂停排队输入，避免浪费后续 prompt 构建与摘要开销。

---

### 缺陷 R2-#2（原 R2-#7，高优先级 / 前端时间线投影一致性）：零部件中止/失败轮次在实时态合并相邻两轮用户输入且刷新后彻底消失

- **可观察现象**：
  - 在 Mission 中途停止并发送第 2 轮消息的实测中（`ses_-zUMQ6ki4zzZPh4oeLB6`，截图 `23d-r2-mission-stopped.png`、`23e-r2-mission-resumed.png`、`23i-r2-mission-after-reload-settled.png`）：
    1. 停止后实时态仅渲染一个空壳 `✨ mission`（`status: "idle"`），无任何“已停止/取消”提示或原因。
    2. 发送第 2 轮提示后，**实时态将第 1 轮用户输入与第 2 轮用户输入错误合并进同一个用户气泡**（`23e`），把原本的 `用户1 -> 中止的助手1 -> 用户2 -> 助手2` 扭曲成 `用户1+用户2 -> 空壳mission -> 助手2`。
    3. 整页刷新后（`23i`），两个用户气泡恢复分离，但**已中止的助手轮次从页面彻底消失**，用户看不到第 1 轮曾被停止的事实。
- **直接触发点与数据流根因**（后端 `/conversation` 返回的 `transcript` 与 `overview.messages` 顺序与错误字段均完全正确，根因全部位于前端投影层 `packages/overlay/src/services/tree-writer.ts` 与 `ChatBubble.tsx`）：
  1. **实时态未清除 `metadataOnly`（`tree-writer.ts:1218`）**：空助手消息初建时无部件也无错误，被标记 `metadataOnly: true`。随后停止/失败的 `message.updated` 带来 `info.error`（`assistantMessageSettlement(info).errorReason` 非空），但第 1218 行仅对 `qualification.structuredResponse !== undefined` 清除 `metadataOnly`，遗漏了 `settlement?.errorReason`（与 `utils/message-part.ts:91-97` 的 `conversationMessageHasDisplayContent` 契约分裂）。导致 `regroupTimelineSegments`（第 3153 行）直接跳过该中止助手消息，把第 1 轮与第 2 轮用户消息误判为相邻同段并合并。
  2. **`terminal/aborted` 生命周期丢失原因且被后续 `idle` 覆写状态（`tree-writer.ts:1925, 1935–1942`）**：`terminalCardProjection` 将 `aborted` 映射为 `{ cardStatus: "completed", terminalReason: "aborted" }`，但 `projectSessionStatus`（第 1925 行）仅在 `cardStatus === "error"` 时保留 `status.error`，丢弃了 `aborted` 原因；且 `applyProjectedSessionStatus`（第 1937 行）仅保护 `status === "error"` 不被迟到 `idle` 覆写，未保护 `terminalReason === "aborted" && errorReason`，导致中止卡片状态被覆写回 `idle`。
  3. **空部件中止/失败卡片被隐藏（`tree-writer.ts:1717–1719, 4057–4062`）**：`shouldHideSessionCard` 仅豁免 `cardHasDisplayPart || status === "running" || status === "error"`，遗漏了 `terminalReason === "aborted" && errorReason` 以及 `messageFailures?.length || structuredResponses?.length`；`sessionLifecycleHasVisiblePreOutput` 同样遗漏 `terminalReason === "aborted" && errorReason`。尽管 `ChatBubble.tsx:86` 与 `AssistantMessageFailure.tsx` 已具备完整的 `cancelled={true}` 渲染能力，卡片仍在刷新后被强行隐藏。
  4. **标题栏取消态指示器错用危险错误样式（`ChatBubble.tsx:177, 404`）**：`ChatBubble.tsx:404` 调用 `CardErrorReasonIndicator` 时未传 `cancelled={props.node.terminalReason === "aborted"}`，导致已取消卡片在标题栏显示红色错误图标而非中性已取消复制按钮。
- **影响面与风险**：覆盖所有会话类型（Chat / Mission / Task / Subagent）在首段文本输出之前发生取消（Stop）或模型/请求失败的实时态与刷新重放态，使两者严格收敛到同一事实源。

---

### 缺陷 R2-#3（原 R2-#5，中优先级 / 布局几何）：任务看板等非对话视图的悬浮遥测栏（`FloatingStatusHud`）偏左且压线截断

- **可观察现象**（截图 `23a-r2-mission-board-dark.png`、`23f-r2-mission-board-populated.png`、`23g-r2-mission-board-kanban.png`、`24c-r2-new-light-mission-board.png`）：
  - 在任务看板（Missions Board，含 List 与 Board 视图、浅色与深色主题）中，底部悬浮遥测胶囊水平中心位于 `x = 720px`（相对右侧主工作面 `x = 248..1432px` 中心 `840px` 向左偏移 `120px`），且底边 `y = 892px` 直接骑跨在主工作面卡片底部圆角边框上，视觉观感割裂。
- **直接触发点与根因**：
  - `packages/overlay/src/components/App.tsx:994–996` 将 `<FloatingStatusHud variant="floating" />` 挂载在包含左侧 240px 侧边栏的 `.workspace-page-stack` 下，而非右侧主画布 `.center-workbench-body` 内部。
  - `packages/overlay/src/styles/surfaces/floating-status-hud.css:25–34` 依赖 `.workspace-page-stack` 的网格 `align-self: end; justify-self: center; margin-bottom: var(--ui-gap-md)` 定位，导致水平按整窗（含侧栏）居中、垂直贴着底边圆角压线。
- **修复方案**：将 `<FloatingStatusHud variant="floating" />` 移入 `.center-workbench-body`（为其补充 `position: relative`），`.oc-global-dock-layer` 改为在主工作面内部绝对底部居中（`position: absolute; inset-inline: 0; bottom: var(--ui-gap-lg); display: flex; justify-content: center;`）。弹出层均通过 `Popover.Portal` 挂载到 `document.body`，不受 `overflow: hidden` 裁切。

---

### 缺陷 R2-#4（中优先级 / 排版截断）：定时任务详情页 `Last run` 时间戳被省略号截断

- **可观察现象**（截图 `16e-r2-automation-running.png`、`16f-r2-automation-done.png`）：
  - 定时任务详情 3 列元数据网格中，`Next run` 正常双行折行（`Dec 13, 2026, 9:00 AM` / `(Asia/Shanghai)`），而紧邻其右侧、采用完全相同格式函数 `formatTimestamp` 的 `Last run` 被截断为 `Dec 12, 2026, 4:50 PM (Asia/Shang...`。
- **根因**：`packages/overlay/src/styles/surfaces/automations.css:414–418` 仅为 `.automation-detail-next-run` 和 `.automation-detail-model` 启用了 `white-space: normal; overflow-wrap: anywhere;`，遗漏了 `ScheduledAutomationsPanel.tsx:1712` 的 `Last run` 单元格。
- **修复方案**：为 `Last run` 的 `<strong>` 补充 `class="automation-detail-last-run"` 并在 `automations.css:414` 并入同一折行规则。

---

### 缺陷 R2-#5（原 R2-#6，中优先级 / 国际化泄漏）：专家团市场卡片模式徽章在中文界面硬编码英文 `"Code"` / `"Work"`

- **可观察现象**（截图 `18-zh-dark-expert-squad-install.png`）：
  - 中文（`zh-CN`）模式下，专家团市场顶部筛选器正确显示 `全部 | 开发 | 通用工作`，但下方每张卡片的模式徽章均硬编码显示英文 `Code` / `Work`。
- **根因**：`packages/overlay/src/components/settings/ExpertSquadMarketPanel.tsx:557` 硬编码了 `{pillar === "code" ? "Code" : "Work"}`，而同文件第 509 行与第 818 行（预览弹窗）均已正确使用 `t("expert_squad.market_filter_code")` / `t("expert_squad.market_filter_work")`。全仓检索确认仅此一处遗漏。
- **修复方案**：改为调用 `t("expert_squad.market_filter_code")` 与 `t("expert_squad.market_filter_work")`。

---

## 三、修复与验证计划

1. **后端调度修复（R2-#1）**：
   - `packages/opencorvus/src/session/status.ts`：`SessionStatus.set` 拒绝已中止 `promptGenerationOwner` 写入 `streaming`/`retry`，并对已处于 `idle` 的重复 `idle` 写入去重。
   - `packages/opencorvus/src/session/loop.ts`：`beforeTurn` 在持久化助手回复前、工具解析后与技能面收敛后检查 `stepInput.abort.throwIfAborted()`。
   - 正向单元测试：在 `packages/opencorvus/test/session/session-loop-execution-occurrence.test.ts` 新增聚焦正向测试，验证（a）已中止 `promptGenerationOwner` 无法写入 `streaming`/`retry` 且不会产生重复 `idle` 事件；（b）在 `beforeTurn` / `resolveTools` 期间中止时直接落盘 `MessageAbortedError` 且不向 `protocol_event` 写入迟到 `streaming`。
2. **前端投影与界面修复（R2-#2 / R2-#3 / R2-#4 / R2-#5）**：
   - `packages/overlay/src/services/tree-writer.ts` 与 `packages/overlay/src/components/ChatBubble.tsx`：修复零部件中止/失败消息的 `metadataOnly` 清除、`terminal/aborted` 原因保留、防 `idle` 覆写、`shouldHideSessionCard` 与 `sessionLifecycleHasVisiblePreOutput` 豁免、标题栏取消态图标。
   - 非 UI 纯逻辑单元测试：在 `packages/overlay/test/` 新增聚焦正向测试，验证零部件中止助手消息在实时更新（`handleMessageUpdated` -> 后续用户消息）及 `hydrateConversationView` 重放两种路径下均保留独立轮次边界、保留取消原因且不合并两轮用户输入。
   - `packages/overlay/src/components/App.tsx` + `workspace.css` + `floating-status-hud.css`：将 `FloatingStatusHud`（`variant="floating"`）移入 `.center-workbench-body` 居中悬浮，消除偏移与压线。
   - `packages/overlay/src/components/settings/ScheduledAutomationsPanel.tsx` + `automations.css`：为 `Last run` 启用多行折行。
   - `packages/overlay/src/components/settings/ExpertSquadMarketPanel.tsx`：模式徽章接入 `i18n`。
3. **验证与实机复核**：
   - 执行后端聚焦 `bun test`、前后端 `typecheck`、overlay `check:css-tokens` / `check:i18n` / `build`（含 `check:renderer-surface`）以及仓库检查脚本（`docs:check`、`check:architecture-index`、`check:control-state-redundancy`、`check:control-lease-owners`、`api:routes-check`）。
   - 重启隔离服务端 `17892`，在真实可见 Chromium 窗口逐项复测全部 5 项修复并保存审图证据，最后清理隔离进程与临时凭据文件。

---

## 四、实施与实机复核结果

### 1. 代码改动清单

- **R2-#1（调度取消竞态与重复 `idle`）**：
  - `packages/opencorvus/src/session/status.ts`：`SessionStatus.set` 拦截已中止 `promptGenerationOwner` 的 `streaming` / `retry` 写入，并对已处于 `idle` 的同轮次重复 `idle` 写入去重。
  - `packages/opencorvus/src/session/loop.ts`：`beforeTurn` 在 `Session.beginAssistantReplyWithCommit` 前、`resolveTools` 后和 `finalizeResolvedToolSkillSurface` 后检查 `stepInput.abort.throwIfAborted()`。
  - `packages/opencorvus/test/session/session-loop-execution-occurrence.test.ts`：新增 2 条聚焦正向契约单元测试，验证已中止所有者的状态拦截、重复 `idle` 去重以及 `beforeTurn` 工具解析期间取消直接落盘 `MessageAbortedError` 且零迟到 `streaming`。
- **R2-#2（零部件中止/失败轮次投影与用户气泡分离）**：
  - `packages/overlay/src/services/tree-writer.ts`：`handleMessageUpdated` 在 `assistantMessageSettlement(info)?.errorReason` 出现时同步清除 `metadataOnly`；`projectSessionStatus` 保留 `terminal/aborted` 原因；`applyProjectedSessionStatus` 防止迟到 `idle` 覆写已中止带原因卡片；`sessionLifecycleHasVisiblePreOutput` 与 `shouldHideSessionCard` 豁免含取消原因、`messageFailures` 或 `structuredResponses` 的卡片。
  - `packages/overlay/src/components/ChatBubble.tsx`：向 `CardErrorReasonIndicator` 传递 `cancelled={terminalReason === "aborted"}`。
  - `packages/overlay/test/tree-writer-aborted-turn.test.ts`：新增 2 条纯状态投影正向单元测试，覆盖实时 SSE 序列与 `hydrateConversationView` 重放两条路径。
- **R2-#3（任务看板悬浮遥测栏居中与底边留白）**：
  - `packages/overlay/src/components/App.tsx`、`packages/overlay/src/styles/surfaces/workspace.css`、`packages/overlay/src/styles/surfaces/floating-status-hud.css`：将 `FloatingStatusHud`（`variant="floating"`）移入 `.center-workbench-body` 内底部居中。
- **R2-#4（定时任务详情 `Last run` 折行）**：
  - `packages/overlay/src/components/settings/ScheduledAutomationsPanel.tsx`、`packages/overlay/src/styles/surfaces/automations.css`：新增 `.automation-detail-last-run` 并接入多行折行规则。
- **R2-#5（专家团市场卡片模式徽章中文本地化）**：
  - `packages/overlay/src/components/settings/ExpertSquadMarketPanel.tsx`：模式徽章接入 `t("expert_squad.market_filter_code")` / `t("expert_squad.market_filter_work")`。

### 2. 自动化检查与构建验证

- `bun run --cwd packages/opencorvus test test/session/session-loop-execution-occurrence.test.ts test/execution-cancellation-lifecycle.test.ts`：全部通过（含新增 2 项正向契约测试）。
- `bun run --cwd packages/overlay test test/tree-writer-aborted-turn.test.ts`：2 pass / 0 fail / 6 expect() calls。
- `bun run --cwd packages/opencorvus typecheck`：0 errors。
- `bun run --cwd packages/overlay typecheck`、`check:css-tokens`（12,037 引用、57 样式表、461 文件）、`check:i18n`（2 语言、3,774 键）：全部通过。
- `bun run --cwd packages/overlay build`（含 `check:renderer-surface`）：构建通过。
- `bun run docs:check`（362 ops）、`check:architecture-index`（20 篇当前文档）、`check:control-state-redundancy`（57 表）、`check:control-lease-owners`（17 owner / 24 acquire）、`api:routes-check`（36 文件）：全部通过。

### 3. 重启隔离服务端后的真实可见 GUI 二次视觉复验

重启隔离服务端（`e2e-run-2-srv-3`，`http://127.0.0.1:17892/ui/`）并在可见 Node.js Playwright Chromium（`1440×900` 2x）中逐项实测并人工审图：
- **R2-#1 & R2-#2 实时态与数据库复验（`25b-verify-r2-1-and-2-live-stop-resume.png`，会话 `ses_hqLqudguPGjD2k0olXI9`）**：
  - 第 1 轮在 `beforeTurn` 期间点击停止后，SQLite `protocol_event` 仅记录 `rowid 140` `terminal / aborted`（零迟到 `streaming`，零重复 `idle`）；第 2 轮完成记录 `streaming -> idle`（单条 `idle`）。
  - 实时页面不刷新即正确渲染 4 张独立卡片：`用户1 -> work 1s Stopped（中性复制图标 + Details 折叠）-> 用户2 -> work 3s VERIFY_R2_LIVE_OK`，两轮用户气泡未合并。
- **R2-#2 刷新重放态复验（`25a-verify-r2-2-hydrated-aborted-mission.png`，Mission `ses_-zUMQ6ki4zzZPh4oeLB6`）**：
  - 整页刷新后，原已消失的中止 Mission 轮次稳定呈现于两轮用户气泡之间（`mission 4s / Stopped / Open Details for the original stop reason. / > Details`）。
- **R2-#3 任务看板悬浮遥测栏复验（`25c-verify-r2-3-mission-board-hud-light.png`、`25d-verify-r2-3-mission-board-hud-dark.png`）**：
  - 浅色英文与深色中文模式下，实测 `bodyCenterX = 845`、`dockCenterX = 845`（`centerDeltaX = 0`），`bottomClearance = 12px`，完全居中于主面板内部且无底边压线。
- **R2-#4 定时任务 `Last run` 折行复验（`25e-verify-r2-4-automation-last-run.png`）**：
  - 实测 `Dec 12, 2026, 5:44 PM` / `(Asia/Shanghai)` 双行完整显示，`scrollWidth = clientWidth = 228`、`truncated = false`，与 `Next run` 完全对称。
- **R2-#5 专家团市场中文徽章复验（`25f-verify-r2-5-squad-market-zh.png`）**：
  - 中文深色模式下全部卡片模式徽章正确显示为 `开发` / `通用工作`，零硬编码英文残留。
- **清理确认**：已关闭可见 Chromium 与隔离服务端进程，并彻底删除 `scratch/e2e-run-2/opencorvus-home/data/` 下临时复制的 `auth.json` 与 `models.json`。
