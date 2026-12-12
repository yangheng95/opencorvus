# 侧边栏每轮对话完成未读圆点提醒方案

> 日期：2026-12-13
> 范围：`packages/transport-protocol`、`packages/opencorvus`（Work Ledger 投影）、`packages/overlay`（未读水位线存储、WorkLedger、ProjectLedgerGroup、样式与双语文案）

## Recall

### 1. 用户原始要求
- 2026-12-13：`现在的任务完成为什么没看到标识？`
- 2026-12-13：`就是每一轮对话后都有一个圆点提醒查看`
- 2026-12-13：`执行中的圆圈也丢了`

### 2. 问题根因与已读资料
- 提交 `9c4f592ca` 移除了普通 Task 的终态生命周期状态机（`completed/failed/cancelled`），统一为实时运行态 `activityStatus: "running" | "inactive"`；`workLedgerOutcomeStatus` 仅对显式调用 `panel_complete_mission` 验收的 Mission 返回 `"completed"`，`TaskStatusHeader` 与侧栏 `work-row-loading-icon` 均仅在运行态显示，导致每轮对话/任务结算后缺乏“新回复待查看”的视觉提醒。
- 已审计核心代码与契约：
  - `packages/transport-protocol/src/index.ts`（`WorkLedgerChatRow` / `WorkLedgerTaskRow` / `WorkLedgerMissionRow`）
  - `packages/opencorvus/src/work-ledger/projection.ts`、`packages/opencorvus/src/server/routes/work-ledger.ts`
  - `packages/opencorvus/src/session/processor.ts`、`loop.ts`、`shell-exec.ts`、`status.ts`（确认所有会话结算路径均先持久化 `assistant.time.completed` 再发布 `agent.execution.lifecycle`）
  - `packages/opencorvus/src/engine/task-root-ingress-delivery.ts`、`protocol/store.ts`（确认所有 Task 结算均持久化 `task.settled` / `task.stop.settled` 且索引 `protocol_event_task_idx(task_id, seq)`）
  - `packages/overlay/src/components/WorkLedger.tsx`、`ProjectLedgerGroup.tsx`、`packages/overlay/src/styles/surfaces/work-ledger.css`、`specs/current/architecture/task-control-plane.md`、`specs/current/architecture/07-panel.md`

### 3. 硬约束与横向审计覆盖
- **不恢复已废弃的 Task 终态状态机**：严格遵守 `task-control-plane.md` 的无状态运行态契约。
- **单一真实来源、零防抖漏报、零时钟偏移**：不依赖易受 120ms 防抖与页面刷新丢失影响的瞬时 `active -> inactive` 内存差分，而是直接从现有持久化表投影每条工作项的权威结算时间戳 `lastSettledAt`（无需数据库迁移）：
  - `chat`（含 `chat` 与 `work`、直连 shell、错误/中止回合）：`MessageTable` 中该会话最新已完成的非摘要 assistant 消息 `time.completed`。
  - `task`（含独立 Task 与 Mission 子 Task）：`ProtocolEventTable` 中该任务最新 `task.settled` / `task.stop.settled` 的 `emitted_at`。
  - `mission`：自身 session 的最新完成 assistant 时间戳与全部子 Task `lastSettledAt` 的最大值。
- **跨入口与重启/多项目隔离**：
  - 覆盖全部生产入口（普通对话、Work、直连 shell、Mission、Task、定时自动化、渠道入口、持续目标）。
  - 客户端阅读水位线按标准化 `serverUrl` 隔离并持久化到 `localStorage`，支持跨标签页同步；首次初始化使用初始快照中服务端最大 `lastSettledAt` 作为基线（纯服务端时钟，避免客户端时钟偏移，同时绝不把升级前历史对话全部点亮为未读）。
  - 重命名、置顶、修改草稿仅更新 `updated` 而不改变 `lastSettledAt`，杜绝误报。
  - 有界淘汰（最多保留 500 条单行记录）时将 `baselineAt` 同步抬升至被淘汰记录的最大时间戳，防止旧项复活为未读。
- **视觉与扁平单色规范**：
  - 未读圆点位于左侧列表行右侧原有 `work-row-loading-icon` 同一槽位（`18px × 18px` 内居中 `7px` 纯平实心圆点，使用语义色 `--info`，零光晕、零阴影、零整行铺底色），运行中显示转圈、结算且未读显示圆点，悬停或键盘打开操作菜单时平滑淡出以免与 `...` 按钮重叠。
  - 当项目分组处于折叠态且内部存在未读项时，在折叠项目标题计数旁显示克制的 `6px` 提示圆点。
  - 中英文双语无障碍标签与提示文案完整接入。

---

## 实施方案

1. **协议扩展**（`packages/transport-protocol/src/index.ts`）：为 `WorkLedgerTaskRowObject`、`WorkLedgerMissionRow`、`WorkLedgerChatRow` 增加可选字段 `lastSettledAt: z.number().optional()`。
2. **后端批量投影**（`packages/opencorvus/src/work-ledger/projection.ts`）：
   - 新增批量查询 `latestSessionSettledAtMap` 与 `latestTaskSettledAtMap`（复用已有 `message_session_idx` 与 `protocol_event_task_idx` 索引，无 N+1 查询）。
   - 在 `listWorkLedger`、`listArchivedWorkLedger` 与 `readWorkLedgerSelection` 共用同一投影逻辑输出 `lastSettledAt`。
3. **前端未读水位线服务**（`packages/overlay/src/services/work-ledger-unread.ts`）：
   - 管理按 `serverUrl` 隔离的 `{ baselineAt, seenSettledAt }` 响应式状态与 `localStorage` 持久化、跨标签页 `storage` 同步与有界裁剪。
   - 提供 `syncWorkLedgerUnreadBaseline`、`isWorkLedgerRowUnread`、`markWorkLedgerRowSeen` 与测试重置入口。
4. **工作账本侧栏与折叠项目集成**（`WorkLedger.tsx`、`ProjectLedgerGroup.tsx`、`work-ledger.css`、`sidebar.css`、`en-US.json`、`zh-CN.json`）：
   - 追踪页面可见性与窗口焦点（`visibilitychange` / `focus` / `blur`）；当某行被选中、处于 `conversation` 主视图、设置弹窗关闭且窗口可见聚焦时自动推进其已读水位线；点击选中行时立即消除圆点；后台或切走/切到看板/切到设置/失焦期间完成的每一轮均点亮圆点。
   - **修复执行中圆圈丢失与点击遮挡根因**：
     - `work-ledger.css` 与 `sidebar.css` 原使用宽泛的 `:focus-within` 触发 `...` 操作菜单，导致用户点击选中某条运行中对话（`.work-row-main` 保留焦点）或点击折叠项目按钮（`project-group-toggle` 保留焦点）后，`...` 永久覆盖/隐藏右侧槽位的旋转圆圈与未读圆点；收敛为仅在 `:hover`、操作按钮 `:focus-visible`、菜单 `[aria-expanded="true"]` 或 `[data-actions-keyboard-open="true"]` 时切换操作按钮，并提升 `.work-row-loading-icon` 单色对比度（`--text-soft` / 选中态 `--text-strong`）。
     - 折叠项目分组同步支持 `hasRunning` 旋转圆圈（运行态优先于 `hasUnread` 蓝点）。
     - 对话顶栏 `TaskStatusHeader.tsx` 与内联子 Agent `SubagentProgressGrid.tsx`（提交 `1008e5838` 简化为静态图标后丢失运行态旋转）补齐单色旋转 `loading` 圆圈。

---

## 验收指标

1. 后端正向测试（`packages/opencorvus/test/work-ledger-last-settled.test.ts`）：验证 `chat`（多轮推进、排除 summary 压缩消息、改名不误触发）、`task`（`task.settled` / `task.stop.settled`）与 `mission`（自身回复及子任务结算聚合）在 `/work-ledger` 投影出精确的 `lastSettledAt`。
2. 前端正向测试（`packages/overlay/test/work-ledger-unread.test.ts`）：验证首次基线不误亮历史记录、新回合完成点亮、点选后清除、下一轮再次点亮、运行中不显示圆点、按服务器 URL 隔离、持久化恢复及有界淘汰抬升基线不复活旧项。
3. 静态与构建门禁：`check:architecture-index`、`packages/overlay check:i18n`、`packages/overlay check:css-tokens`、`typecheck`、`packages/overlay build`、`packages/opencorvus` 路由与 API 文档检查。
4. 隔离端口真实页面（Node.js Playwright 有界面 GUI 模式）实拍 Light & Dark 双主题 2x 截图，人工复核未读圆点、悬停操作切换、点击清除与折叠项目提示圆点。
