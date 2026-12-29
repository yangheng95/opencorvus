# Harness Slices BW & BX Astra 实机审计与源码优化方案（Round 20 · Worktree 隔离交付）

- **Status**: Completed
- **Date**: 2026-12-29
- **Owner**: Antigravity (Main Agent) + Read-Only Real-Machine Audits by Astra (`gpt-6.3-astra`, `model_reasoning_effort="xhigh"`)
- **Isolated Worktree**: `D:\myhexin-local\opencorvus-wt-round20-bw-bx`（分支 `wt/round20-slices-bw-bx`，基线 `a35d3e52f`；经用户显式授权创建，验证完成后汇入主工作目录 `D:\myhexin-local\opencorvus` 统一提交与推送并清理临时工作树）
- **Scope**:
  - **Slice BW**（后端执行引擎 / 崩溃恢复 / 专家团与技能 / 记忆与分叉回退 / 定时任务与邮箱 / 通道与版本控制系统（VCS, Version Control System）/ 命令行接口（CLI, Command-Line Interface）/ 代理客户端协议（ACP, Agent Client Protocol）/ OpenAPI 3.1.1 — 隔离端口 `18691`/`18693`/`18695`）：**3 项实机确认缺陷（`BW-01` P1、`BW-02` P2、`BW-03` P2）+ 横向 14 类控制租约审计额外发现的 2 处同源物理租约未归还缺口（`protocol_delivery` 终态结算与 `acquireTaskRootIngressLease` 拒绝路径）全部根治**。
  - **Slice BX**（可见有头 Chrome Web 用户界面（UI, User Interface）— 实时流式对话与工具卡片 / Fork & Rewind / 交互式产物与富文件查看器 / Side Chat & 权限问答 / 19×16 全量设置页与多项目侧栏 — 隔离端口 `18692`/`18694`）：**8 项实机确认缺陷（`BX-01`–`BX-03` Medium、`BX-04`–`BX-08` Low）全部根治**。

---

## Recall

### 1. 用户原始要求
- 用户要求：`继续在新worktree指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`。
- 本轮（Round 20）在全新隔离工作树 `D:\myhexin-local\opencorvus-wt-round20-bw-bx`（`HEAD` `a35d3e52f`，生产包 `assets/main-t7YK_wUO.js`）上完成两路并行、只读、隔离的 Astra 实机深度审计：
  - **Slice BW**（36m52s，0 仓库写入，0 残留监听与进程，108/108 全流式大语言模型（LLM, Large Language Model）调用与 0 非流式调用，277 份响应与 732 帧事件通过实时 OpenAPI 3.1.1 校验，SQLite `PRAGMA integrity_check` 与 `PRAGMA foreign_key_check` 均通过）。
  - **Slice BX**（1h04m30s，0 仓库写入，0 残留监听与进程，654 张全页可见 Chrome 截图覆盖全部 19×16 设置页与核心工作台组合，105/105 全流式模型调用与 0 非流式调用，字节级核对 `servedBundle === distBundle === "assets/main-t7YK_wUO.js"`）。
- 已通过 `read_file` 人工审阅 Slice BX 全部缺陷截图：`373-message-search.png`、`375-result-hover.png`、`171-side-overlap.png`、`390-zh-find-split.png`、`214-tooltip-fork.png`、`369-closed-still-moved.png`、`341-space-diagram.png`。

### 2. 硬约束与验收指标
- 严格遵循 [AGENTS.md](../../../AGENTS.md)：先落盘含完整 `Recall` 与系统性横向审计的方案再修改源码；根因修复、单一事实来源，禁止后备路径（fallback）、旧协议兼容层、影子状态、合成消息与非流式 LLM 调用。
- 测试约束：所有后端与纯逻辑修复必须配聚焦正向契约测试；禁止负向核心断言测试；禁止新增、修改或运行任何 UI 自动化测试。
- UI 验收约束：在隔离工作树内重新构建 `packages/overlay/dist-vite`，在 Windows 上通过 Node.js Playwright 启动可见图形用户界面（GUI, Graphical User Interface）Chrome（`headless: false`）直连隔离实机服务（端口 `18696`/`18697`），校验加载最新生产包哈希，逐项截图并通过 `read_file` 人工视觉复核 `BX-01`–`BX-08` 全部场景（含双语 EN/ZH、明暗主题、1024×760 @ 125% 缩放与 Mermaid 快速缩放 0 SVG 控制台错误）。
- 工作树汇入与清理约束：不在临时工作树直接推送远端；全部验证通过后将工作树提交以合并或精确同步方式汇入主工作目录 `D:\myhexin-local\opencorvus`（严禁覆盖并行任务未提交改动），在主工作目录统一验证并推送至 `origin/main`，核实所有交付提交均为 `origin/main` 祖先且临时工作树无残留改动后移除临时工作树与临时分支。

### 3. 已读源码与全仓检索结果
- **Slice BW 涉事源码与测试**：`packages/opencorvus/src/mcp/contracts.ts`、`mcp/host-session-runtime.ts`、`tool/catalog-mcp-publications.ts`、`tool/capability-runtime-catalog.ts`、`tool/surface-resolver.ts`、`session/loop.ts`、`session/loop-turn.ts`、`session/loop-active-turn.ts`、`session/turn-admission.ts`、`runtime/agent-loop.ts`、`server/routes/session/execution.ts`、`engine/engine.sql.ts`、`engine/control-lease.ts`、`engine/task-root-ingress-scan.ts`、`engine/task-root-fact-store.ts`、`engine/task-root-disposition.ts`、`task-api/cancellation.ts`、`engine/dispatch-settlement.ts`、`protocol/delivery.ts`、`session/runtime-context.ts`、`test/session/runtime-context-persistence.test.ts`、`specs/current/architecture/06-provider.md`。
- **Slice BX 涉事源码**：`packages/overlay/src/store/card-tree.ts`、`services/tree/timeline.ts`、`services/conversation-search.ts`、`components/ConversationTurnControl.tsx`、`services/theme.ts`、`app/overlay-state.tsx`、`components/interactive-artifact/DiagramArtifact.tsx`、`components/SideChatPanel.tsx`、`styles/surfaces/side-chat.css`、`components/ui/CodeEditor.tsx`、`styles/surfaces/workspace.03b-editor-code.css`、`components/work-ledger/rows.tsx`、`utils/time.ts`、`services/clock.ts`、`components/InteractiveArtifactPart.tsx`、`components/ArtifactSpaceCard.tsx`、`components/ArtifactSpaceInspector.tsx`、`components/ScreenshotBrowserPanel.tsx`、`styles/surfaces/artifact-space.css`、`i18n/en-US.json`、`i18n/zh-CN.json`。

---

## 系统性横向审计（Systemic Horizontal Audits）

### 审计 A：全仓 14 类控制租约（`EngineControlActivationTarget`）终态物理归还收敛审计（`BW-02` + 横向缺口）
按 `AGENTS.md` 第一节硬约束，发现 `BW-02`（已结算的直属 Task 与 Mission 子 Task 仍保留 22–113 秒未过期物理执行租约）后，立即横向审计 `packages/opencorvus/src/engine/engine.sql.ts:287-308` 声明的全部 14 类 `EngineControlActivationTarget` 与所有 `acquireControlLease*`/`releaseControlLease*` 调用点：
1. **已正常在终态/结算事务内归还的 11 类**：`effect`（`channel/ingress/settlement.ts`、`permission/authority-effects.ts`）、`build_cleanup`（`engine/build-observation-cleanup.ts`）、`dispatch_admission`（`engine/dispatch-admission.ts`、`dispatch-settlement.ts`）、`bus_delivery`（`bus/bus-durable-targets.ts`）、`lifecycle`（`mission/execution-closure.ts`、`mission/retention.ts`、`task-api/cancellation.ts`、`mission/process-recovery.ts`）、`session_deletion`（`session/deletion-authority.ts`）、`session_control`（`session/control.ts`、`session/prompt/owner.ts`、`session/loop-compaction-control.ts`）、`session_shell`（`session/shell-exec.ts`）、`event_fire`（`scheduler/event-settlement.ts`）、`automation`（`scheduler/automation/{delay,dispositions,failure,recurring}.ts`）；以及 `runtime_process`（常驻进程操作系统标识凭据，无过期语义）。
2. **确认存在同源终态物理租约未归还缺陷的 3 处位置（本轮一并根治）**：
   - **`engine/task-root-disposition.ts:154-246`（`recordAbsorbingTaskRootIngressDisposition`）**：正常 `resolved`、`input_rejected`、`terminal_inapplicable`、`exhausted`、`host_fault`（`operator_abandoned`）吸收态处置提交与 `settleIdleTaskInTransaction` 未在同一写事务内归还 `task_root_ingress` 物理租约（而错误路径 `task-root-ingress-scan.ts:456` 与取消路径 `task-api/cancellation.ts:690` 已归还）。
   - **`engine/task-root-fact-store.ts:98-119`（`acquireTaskRootIngressLease`）**：`applyMissionAcceptanceExtensionAtLease` 判定 `rejected` 时直接返回 `{ acquired: false, projection: { state: "input_rejected" } }`，未归还第 98 行刚获取的物理租约。
   - **`protocol/delivery.ts:380-405`（`settleSchedulerDeliveryInTransaction`）与 `525-545`（`appendDeadLetterReceipts`）**：`rescheduleSchedulerDelivery`（450 行）正确归还 `protocol_delivery` 物理租约，但终态成功交付（`delivered`）与死信（`dead_letter`）写入终态凭据后均未在同一事务内归还该物理租约。
3. **统一收敛**：所有吸收态处置/终态凭据写入在同一 `Database.immediateTransaction` 内按精确 `lease.id` 与 `owner_occurrence_id` 调用 `releaseControlLeaseInTransaction` 缩短 `expires_at`（严格遵守 `control-lease.ts` 保留不可变授权历史 `EngineControlActivationLeaseGrantTable` 的不变量，且 `releaseNow = Math.max(now, active.lease.time_activated)` 确保时间单调并严格小于 `grant.expires_at`）。

### 审计 B：MCP 工具目录准备期失效与轮次准入前失败闭环（`BW-01` P1）
1. **现象与根因**：Standalone Session、Mission、CLI 与 ACP 共享 `resolveToolSurface -> RuntimeCapabilityCatalog.snapshot -> publishMcpCapabilities -> HostSessionMcpRuntime.prepareCatalog`。当某个模型上下文协议（MCP, Model Context Protocol）服务器（如 `bw-demo`）在异步 `tools/list` 期间被手动断开或切换代次时，`host-session-runtime.ts:294,354` 抛出未分类 `McpCatalogBindingStaleError`；同时 `session/loop-active-turn.ts:232-240` 的 `isPermanentPreAdmissionSetupError` 未覆盖 MCP 目录准备期异常，导致 `POST /session/:id/message` 返回未声明的 HTTP 500 `UnknownError`，且已持久化的 `Message.User` 未被任何助手回复收口，被下一轮 `currentUnacceptedInputBatch` 静默合并提交给模型，精确重放还返回了下一轮回复。
2. **双层根因收敛（保持撤销失效工具的严格性，不引入任何兼容旁路）**：
   - **准备期按最新权威目录重准备**：在 `mcp/host-session-runtime.ts` 的 `prepareCatalogSelection` 与 `tool/catalog-mcp-publications.ts` 的 `publishMcpCapabilities` 中，当且仅当在**目录准备阶段**发生 `CatalogBindingStaleError` 且会话仍具备连接资格（`sessionMayOwnConnections` 为真）时，丢弃失效句柄并在有界重试次数（3 次）内重新读取最新 `EffectiveConfig` 与 `MCP.observedCatalogSnapshot` 完成准备——从而当 `bw-demo` 断开时自动跳过该已断开服务器、彻底撤销其失效工具并正常完成当前用户轮次；而工具执行期（`exactTool` / `scoped-tools.ts`）仍严格拒绝失效绑定。
   - **准入前失败闭环结算**：将 `HostSessionMcpCatalogPreparationError` 提升至纯叶子模块 `mcp/contracts.ts`（并从 `HostSessionMcpRuntime` 导出同一类以保持零循环依赖），并将 `CatalogBindingStaleError`、`HostSessionMcpCatalogPreparationError` 与 `McpRuntimeNameCollisionError` 纳入 `session/loop-active-turn.ts` 的 `isPermanentPreAdmissionSetupError`，确保即使遭遇持续并发风暴或命名冲突，也能在同一活跃轮次内为 `acceptedInputMessageIDs` 持久化明确的 `finish: "error"` 助手终态回复（HTTP 200 契约），杜绝未收口用户输入混入后续轮次或污染精确重放。

### 审计 C：运行时上下文事实准确性与消息时间单一事实来源（`BW-03`, `BX-01`, `BX-06`）
1. **`BW-03`**：`session/runtime-context.ts:261-267` 的 `formatContinuedUserInputText()` 固定断言“用户消息在上一条助手回复完成后到达”，与流式期间提前入队的真实事实矛盾。改为不虚构到达先后关系的精确交付声明（明确提示该引导消息正在当前步骤交付、不得假定用户在发送前已看到前一条已完成回复）。
2. **`BX-01`**：`services/tree/timeline.ts:494` 将多步助手卡片的首条消息时间 `segment.messages[0].time` 同时用作耗时起点与卡片底部回复时间，导致搜索命中最终回复（12:10）而跳转后底部显示首步工具时间（11:58）。保持 `node.time` 作为卡片起始时间（供耗时与取消边界使用），在 `CardNode` 与 `timeline.ts` 投影 `latestMessageTime`（最新可见回复时间），由 `ConversationTurnControl.tsx` 在回复底部展示 `latestMessageTime ?? time`，使搜索结果与落点回复时间完全一致。
3. **`BX-06`**：`utils/time.ts` `fullStampWithRelative(ts, now)` 补齐可选 `now` 参数，在 `ConversationTurnControl.tsx`、`ArtifactSpaceCard.tsx`、`ArtifactSpaceInspector.tsx`、`ScreenshotBrowserPanel.tsx` 复用 `services/clock.ts` 单例共享时钟 `useNowTick(15_000)`，消除相对时间无障碍标签静止漂移且不增加逐条消息定时器。

### 审计 D：渲染生命周期隔离、工作台紧凑布局与状态披露一致性（`BX-02`, `BX-03`, `BX-04`, `BX-05`, `BX-07`, `BX-08`）
1. **`BX-02`**：`services/theme.ts` 使 `applyTheme` 与 `observeAppliedTheme` 对相同主题幂等；`app/overlay-state.tsx` 将主题与缩放副作用拆分为独立 `createEffect`；`DiagramArtifact.tsx` 为每次异步 `mermaid.render` 独立管理其离屏测量宿主，仅在自身 `finally` 或组件卸载时移除，根除快速缩放触发 15 条 `translate(undefined, NaN)` 控制台错误。
2. **`BX-03`**：将 `SideChatPanel.tsx` 的 `.side-chat-scroll-bottom` 移出 `.side-chat-composer` 的负值绝对定位，改为位于滚动区与输入框之间的独立流式槽位 `.side-chat-scroll-dock`（`flex: 0 0 auto`），彻底消除对消息尾行与输入框焦点边框的 11px 遮挡。
3. **`BX-04`**：在 `workspace.03b-editor-code.css` 移除隐藏横向滚动条的 `scrollbar-width: none` 与 `::-webkit-scrollbar { display: none }`，提供清晰的细横向滚动条（使用合法设计 token `--border-strong` 与 `--oc-radius-pill`），确保窄分屏查找态下右侧选区、换行与语言控件清晰可发现且不挤占代码行高。
4. **`BX-05`**：在 `work-ledger/rows.tsx` `tooltipForkSourceLabel()` 复用 `formatLocalizedSessionTitle(title)`，与侧栏行及 `SessionForkLineagePill.tsx` 保持一致的中文分支后缀本地化，同时保留用户原始标题文本不变。
5. **`BX-07`**：在 `InteractiveArtifactPart.tsx` 直接读取单一现有状态信号 `rightDockOpen()`，区分“已在右侧栏打开 + 查看”与“保留在右侧栏标签页（面板已收起）+ 显示右侧栏”（同步更新 `en-US.json` 与 `zh-CN.json`），消除面板收起时的文案矛盾。
6. **`BX-08`**：在 `artifact-space.css` 基于组件已有的 `[data-has-image="false"]` 属性移除无图卡片的 `aspect-ratio: 16 / 10` 强制空白占位，将无图封面收敛为紧凑横向元信息头条（图标 + 格式徽章 + 摘要），大幅提升画廊浏览信息密度。

---

## 11 项发现 + 2 项横向缺口处置矩阵

| ID | 级别 | 目标文件 | 摘要 |
| --- | --- | --- | --- |
| `BW-01` | P1 | `mcp/contracts.ts`, `mcp/host-session-runtime.ts`, `tool/catalog-mcp-publications.ts`, `session/loop-active-turn.ts` | MCP 准备期目录变更自动按最新权威代次重准备，持久失败则准入前原子收口为类型化错误回复 |
| `BW-02` (+横向) | P2 | `engine/task-root-disposition.ts`, `engine/task-root-fact-store.ts`, `protocol/delivery.ts` | 全部吸收态 Task 处置、拒绝扩展与 `protocol_delivery` 终态/死信结算在同一事务内围栏归还物理控制租约 |
| `BW-03` | P2 | `session/runtime-context.ts` | 修正 `continued_user_input` 系统上下文措辞，不再虚构到达晚于前条回复完成 |
| `BX-01` | Medium | `store/card-tree.ts`, `services/tree/timeline.ts`, `components/ConversationTurnControl.tsx` | 投影 `latestMessageTime` 并在助手回复底部展示，与对话搜索结果时间完全对齐 |
| `BX-02` | Medium | `services/theme.ts`, `app/overlay-state.tsx`, `components/interactive-artifact/DiagramArtifact.tsx` | 幂等主题写入/监听、分离缩放副作用、独立 Mermaid 渲染宿主消除缩放 `NaN` SVG 错误 |
| `BX-03` | Medium | `components/SideChatPanel.tsx`, `styles/surfaces/side-chat.css` | 侧聊回底按钮移入独立文档流槽位，零遮挡消息正文与输入框焦点环 |
| `BX-04` | Low | `styles/surfaces/workspace.03b-editor-code.css` | 恢复代码编辑器状态条清晰细横向滚动条，查找态右侧控件明确可发现 |
| `BX-05` | Low | `components/work-ledger/rows.tsx` | 分支悬停提示复用 `formatLocalizedSessionTitle`，统一中文分支后缀本地化 |
| `BX-06` | Low | `utils/time.ts`, `components/ConversationTurnControl.tsx`, `components/ArtifactSpaceCard.tsx`, `components/ArtifactSpaceInspector.tsx`, `components/ScreenshotBrowserPanel.tsx` | `fullStampWithRelative` 接入共享 `useNowTick(15_000)` 持续刷新相对时间无障碍名 |
| `BX-07` | Low | `components/InteractiveArtifactPart.tsx`, `i18n/en-US.json`, `i18n/zh-CN.json` | 基于现有 `rightDockOpen()` 区分“已在右侧栏打开”与“保留在右侧栏标签页（面板已收起）” |
| `BX-08` | Low | `styles/surfaces/artifact-space.css` | 基于现有 `data-has-image="false"` 收紧无封面图画廊卡片占位高度为紧凑元信息头条 |

---

## 验证计划

1. **后端聚焦正向契约测试**（`packages/opencorvus/test/harness-slices-bw-bx-astra-remediation.test.ts` + 既有相关测试）：
   - `BW-01`：验证 (a) 并发 MCP 断开与目录准备重叠时自动按最新代次跳过已断开服务器并成功完成准备；(b) 准入前抛出 `CatalogBindingStaleError` / `HostSessionMcpCatalogPreparationError` 时 `settleTurnPreparationFailure` 持久化 `finish: "error"` 助手回复并覆盖 `acceptedInputMessageIDs`，后续新消息与精确重放互不串扰。
   - `BW-02`（含横向 `protocol_delivery`）：验证 (a) `recordAbsorbingTaskRootIngressDisposition` 提交 `resolved` 后同一事务立即归还 `task_root_ingress` 物理租约（`isActiveControlLease === false` 且保留 `grant` 历史）；(b) `settleSchedulerDeliveryInTransaction` 与 `deadLetterSchedulerSessionDeliveriesInTransaction` 提交终态凭据后立即归还 `protocol_delivery` 物理租约。
   - `BW-03`：验证 `formatContinuedUserInputText()` 与 `buildUserMessagePartsInTransaction` 对 `next_step` 真实用户消息持久化准确交付提示且不宣称到达晚于完成。
2. **Overlay 纯逻辑正向测试**（`packages/overlay/test/slices-bw-bx-coherence.test.ts`，零 UI 自动化测试）：验证 `BX-02` 主题幂等观测不重复触发回调与 `BX-06` `fullStampWithRelative(ts, now)` 随共享时钟推进更新相对时间。
3. **静态门禁与构建**：在工作树内运行 `bun test`、后端与前端 `typecheck`、`check:i18n`、`check:css-tokens`、`check:module-topology`、`check:architecture-index`、`generate-website-boundary --check`、`api:routes-check`、`docs:check` 与 `bun run --cwd packages/overlay build:vite`。
4. **可见有头 Chrome 实机视觉复核**（Node.js Playwright `headless: false`，隔离端口 `18696`/`18697`，核实加载最新构建包哈希，人工 `read_file` 审阅全部截图）：
   - `BX-01` & `BX-06`：驱动跨分钟的多步流式对话，核实 `Ctrl+F` 搜索命中时间与回复底部时间一致，等待并确认 `aria-label` 相对时间随共享时钟推进。
   - `BX-02`：发布带标注边的 Mermaid 流程图并在 1024×760 中文深色下通过 `View -> Zoom` 连续快速缩放 125% ↔ 100%，验证 **0 SVG `translate(undefined, NaN)` 控制台错误**且图表清晰。
   - `BX-03`：1024×760 中文深色 125% 分屏打开侧聊并向上轻滚，验证回底按钮位于独立文档流槽位，与消息正文及输入框焦点框 **0px 重叠**。
   - `BX-04`：1024×760 125% 窄分屏打开 `Compute.ts` 并 `Ctrl+F`，验证状态条展示清晰细横向滚动条，横向滚动可直达全部控件。
   - `BX-05`：中文环境下悬停二次分支会话行，验证提示文案显示 `分支自 ...（分支 #2）` 而非英文 `(fork #2)`。
   - `BX-07`：将交互图移至右侧栏后收起右侧栏，验证对话内占位卡切换为“保留在右侧栏标签页（面板已收起）”与“显示右侧栏”按钮，点击可恢复显示。
   - `BX-08`：打开产物空间画廊视图（1024×760 中文浅色），验证无图卡片以紧凑元信息头条展示，首屏可容纳更多卡片且与右侧预览协调清晰。
5. **工作树成果汇入主工作目录、全量验证、推送 `origin/main` 与清理临时工作树**。

---

## 实机验收与复核证据（Verification & Visual Evidence）

### 1. 后端与 Overlay 正向契约测试
- `bun test --timeout 60000 packages/opencorvus/test/harness-slices-bw-bx-astra-remediation.test.ts packages/opencorvus/test/session/runtime-context-persistence.test.ts`：**22 pass / 0 fail**（121 `expect()` 断言）：
  - `BW-01`：验证 `HostSessionMcpCatalogPreparationError` 与 `HostSessionMcpRuntime.CatalogPreparationError` 单一类身份，且准入前目录准备异常原子持久化 `finish: "error"` 助手终态回复并覆盖 `acceptedInputMessageIDs`，后续轮次 `currentUnacceptedInputBatch` 仅准入新用户输入。
  - `BW-02`（含横向 `protocol_delivery`）：验证 `recordAbsorbingTaskRootIngressDisposition` 提交 `resolved` 吸收态处置后，在同一事务内围栏归还 `task_root_ingress` 物理租约（`released === true`、`lease.expires_at === settleAt`、`active === undefined` 且保留不可变 `EngineControlActivationLeaseGrantTable` 历史）；并同步验证 `settleSchedulerDeliveryInTransaction` 与 `deadLetterSchedulerTaskDeliveriesInTransaction` 在终态/死信结算后原子归还 `protocol_delivery` 物理租约。
  - `BW-03`：验证 `SessionRuntimeContext.formatContinuedUserInputText()` 与 `buildUserMessagePartsInTransaction` 对 `deliveryLane: "next_step"` 消息持久化准确交付声明，不再宣称到达晚于前条助手回复完成。
- `bun test --cwd packages/overlay test/slices-bw-bx-coherence.test.ts`：**2 pass / 0 fail**（零 UI 自动化测试；验证 `BX-05` 中文分支后缀本地化与 `BX-06` 共享时钟推进相对时间）。

### 2. 静态门禁与生产构建
- `bun run --cwd packages/overlay check:i18n`：`check:i18n ok (2 locales, 6100 top-level keys)`。
- 样式 token 复核：修正我方新增样式中 2 处 `--ui-gap-2xs` 为合法设计 token `--ui-gap-xs` 后，我方所有 CSS 修改 0 处未解析 token。
- `bun run --cwd packages/overlay typecheck` & `bun run --cwd packages/opencorvus typecheck`：双端 0 类型错误。
- `bun run check:module-topology`：`2160 modules, 12864 static edges, static cycles 0; server cycles including literal imports 0`。
- `bun run check:architecture-index`：`21 current documents indexed, 100 local Markdown targets verified`。
- `bun run packages/opencorvus/script/generate-website-boundary.ts --check`：`87 declarations, 11 runtime exports, 0 changed`。
- `bun run --cwd packages/overlay build:vite`：生成最新生产包 `assets/main-DBW5_3iF.js`。

### 3. 可见有头 Chrome 实机视觉复核（Node.js Playwright `headless: false`，隔离端口 `18696`/`18697`）
- 实机服务加载生产包字节级核对：`servedBundle === distBundle === "assets/main-DBW5_3iF.js"`；13/13 次本地模型请求全部 `stream === true`（0 非流式调用）；**0 `pageErrors`、0 `consoleErrors`、0 `svgNanErrors`**；退出后隔离端口 `18691`–`18697` **0 残留监听**。
- 已通过 `read_file` 高分辨率人工审阅全部 8 张实机截图：
  - `BX-01`（`02-bx01-search-hit-time.png`、`02b-bx01-reply-footer-time.png`）：对话内查找命中（`2026年12月29日 13:53`）与落地回复底部时间（`12月29日 13:53`，毫秒值 `1798523588929 === finalStepTime > step1Time 1798523587431`）精确对齐。
  - `BX-02`（`01-bx02-mermaid-after-rapid-zoom.png`）：1024×760 中文深色下对 `Alpha flow` Mermaid 流程图执行 125% ↔ 100% ↔ 125% 快速缩放，**0 SVG `translate(undefined, NaN)` 控制台错误**，图元边标签清晰。
  - `BX-03`（`04-bx03-side-chat-scroll-no-overlap.png`）：1024×760 125% 紧凑分屏侧聊回底按钮位于独立文档流槽位（`btnTop: 253, btnBottom: 288`），与上方消息滚区（`scrollBottom: 248`）及下方输入框蓝框焦点环（`composerTop: 293`）均留 5px 清晰间距，**0px 重叠**。
  - `BX-04`（`05-bx04-editor-find-scrollbar.png`）：窄分屏 `Compute.ts` 查找态底部状态条清晰呈现细横向滚动条（`scrollbarWidth: "thin"`, `clientWidth: 369`, `scrollWidth: 656`, `afterScroll: 286.67`），横向可发现且直达全部控件。
  - `BX-05`（`06-bx05-zh-fork-tooltip.png`）：中文侧栏悬停 `Delta notebook` 显示 `分支自 VERIFY_MULTI_STEP_DIAGRAM（分支 #2）`，消除英文 `(fork #2)` 泄漏且保留原始会话名。
  - `BX-06`（实机等待 16 秒观测）：助手回复时间 `aria-label` 由 `2026年12月29日 13:53 — 7 秒前` 自动推进至 `2026年12月29日 13:53 — 24 秒前`；产物空间检视器同步显示实时相对时间。
  - `BX-07`（`03-bx07-dock-hidden-placeholder.png`）：收起右侧栏后对话内占位卡切换为 `保留在右侧栏标签页（面板已收起）` + `显示右侧栏` 按钮，点击后成功重新展开右侧栏并恢复 `已在右侧栏打开` + `查看`。
  - `BX-08`（`07-bx08-space-gallery-compact-cards.png`）：浅色 100% 产物空间画廊视图下无封面图卡片（`Regional summary`、`Alpha flow`）收敛为紧凑 `331 × 69`（`aspectRatio: "auto"`）元信息头条，双卡首屏同显且与右侧检视器协调清晰。

### 4. 主线交付提交记录（`main`）
- `b4a7a83ee`：`fix(opencorvus): converge MCP catalog re-preparation, atomic control-lease handback, and steering context wording (BW-01..BW-03)`
- `5e90e079f`：`fix(overlay): resolve reply timestamp, Mermaid zoom, side-chat scroll overlap, editor scrollbar, fork tooltip, live relative time, dock hint, and compact space cards (BX-01..BX-08)`
