# 弱化 Mission / 专家团子 Agent 存在感与消除跨模式 Agent 角色头部方案

## Recall

- **用户原始要求**：
  - `把mission和专家团中的子agent弱化存在感，不再显示一个大的子会话框，只显示一个子agent的名字+icon。不管chat模式还是mission模式都不再划分不同的agent角色，例如这个`（附截图展示对话轮次上方出现的 `✨ mission  31s` 角色标识行）。
- **硬约束**：
  - 遵守 `AGENTS.md` 全部规范：先完成全仓定义与调用点检索并落盘方案再修改；单一事实源，不留兼容分支或双源；同步更新 `specs/current/architecture/07-panel.md` 公开契约及 `specs/README.md` 索引。
  - 严禁新增、修改或运行任何 UI（User Interface，用户界面）自动化测试；必须通过真实服务与可见 GUI（Graphical User Interface，图形用户界面）浏览器（`headless: false`，Node.js Playwright）交互、截图并人工审阅原图完成视觉验收。
  - 保持子 Agent 真实会话可检查性（点击紧凑 `icon + 子 agent 名字` 仍可在右侧停靠栏打开对应子会话原文；`ConversationAgentRail` 滚动定位锚点 `data-card-id` 保持不变），并保留 `goal-controller`（持续目标控制器）系统注入消息的默认折叠披露契约。
- **已读核心代码与资料**：
  - `packages/overlay/src/components/ChatBubble.tsx`、`SubagentProgressGrid.tsx`、`SubagentSessionIdentity.tsx`、`Avatar.tsx`、`Conversation.tsx`、`ConversationAgentRail.tsx`、`SubagentConversationPanel.tsx`、`TaskDirBar.tsx`、`CardParts.tsx`、`settings/ExpertSquadMarketPanel.tsx`、`settings/ExpertSquadPanel.tsx`。
  - `packages/overlay/src/utils/subagent-presentation.ts`、`message.ts`、`squad-visual.ts`、`card-color.ts`、`turn-process-fold.ts`。
  - `packages/overlay/src/styles/surfaces/conversation.css`、`chat-bubble.css`。
  - `specs/current/architecture/07-panel.md`、`packages/overlay/test/subagent-presentation.test.ts`。

## 根因与影响面分析

1. **对话轮次顶部 `✨ mission  31s` 角色分化根因（`ChatBubble.tsx` + `Avatar.tsx`）**：
   - `ChatBubble.tsx` 中的 `isPrimaryAssistantRole()` 仅匹配 `role === "orchestrator" || role === "assistant"`，排除了 Mission 模式主会话（`role === "mission"`）以及专家团各角色（`architect`、`spec`、`build`、`explore` 等）；同时 `showIdentityRow()` 还额外要求 `hasTurnProcessFold() === true` 才隐藏头部。
   - 因此：在 Mission 模式（以及专家团会话，或 Chat 模式下流式输出中、纯文本回复、带有 `Ask user` 提问工具或中止的轮次）中，`showIdentityRow()` 均返回 `true`，在消息正文上方渲染 `<ChatBubbleIdentity />`（含 18 种按角色区分的 `<Avatar />` 图标 + `mission` / `orchestrator` 等角色名 + `31s` 时长）。
   - 此外，`Avatar.tsx`（`AVATAR_ICON_BY_ROLE`）与 `squad-visual.ts`（`AGENT_ID_ROLE_MATCHERS` 正则角色猜测）将不同 Agent 划分为 18 种角色装扮图标与 `--card-stage-*` 彩色标记，强化了不必要的角色割裂感。
2. **Mission 与专家团子 Agent 大型子会话框根因（`SubagentProgressGrid.tsx` + `conversation.css`）**：
   - 主对话流中的 `<SubagentProgressGrid />` 为每批子会话渲染一个全宽描边大卡片容器（`.subagent-progress-grid`：带 `1px` 边框、表面底色、顶部 `"委派任务（N）"` 标题栏与状态计数汇总），内部每条 `<SubagentProgressCard />` 又渲染多行子会话框（状态文案、耗时、箭头、委派目标摘要 `.subagent-progress-card__headline`、最新工具事件行 `.subagent-progress-card__events` 以及底部 `<TodoProgress />` 进度条），在主对话流中喧宾夺主。

## 实施方案

1. **消除 Chat / Mission 跨模式 Agent 角色头部与角色装扮划分**：
   - **`ChatBubble.tsx` 与 `chat-bubble.css`**：移除 `isPrimaryAssistantRole()` 的角色区分；对所有非用户轮次（`!isUser()`，无论 Chat 模式、Work 模式、Mission 模式、专家团还是右侧子会话面板），顶层不可折叠轮次不再显示角色头像、角色/Agent 名称与头部耗时（仅在存在 `steered`、`pendingInputCount > 0` 或 `errorReason` 时展示对应状态徽章与错误复制指示器；正常完成且包含执行过程的轮次继续由 `TurnProcess` 折叠条承载耗时）。保留 `goal-controller` 系统注入消息的默认折叠披露头。移除 `ChatBubble` 与 `ChatBubbleChild` 上的 `--card-stage` 角色着色。
   - **`Avatar.tsx`、`squad-visual.ts`、`ExpertSquadMarketPanel.tsx`、`ConversationAgentRail.tsx`、`TaskDirBar.tsx`**：将所有非 `user` / 非 `system` 的 Agent 图标统一收敛为单一中性智能体图标（`config-agent-models`），删除 `squad-visual.ts` 中基于关键字正则的角色猜测器 `AGENT_ID_ROLE_MATCHERS`，移除专家团市场预览成员行多余的 `base_role` 角色徽章与彩色边框装饰。
2. **弱化 Mission 与专家团子 Agent 存在感（仅显示 `icon + 子 agent 名字`）**：
   - **`SubagentProgressGrid.tsx` 与 `conversation.css`**：彻底移除外层大卡片边框、背景底色、`"委派任务"` 标题栏、状态统计汇总、目标摘要行、最新工具活动行、耗时/状态文字、右箭头与底部 Todo 进度条。
   - 将 `.subagent-progress-grid` 改为无边框、透明底色的紧凑行内流式布局（`flex-wrap`），每个子 Agent 仅渲染一枚低调轻量的行内胶囊按钮（统一智能体图标 `<Icon name="config-agent-models" size="compact" />` + `<SubagentSessionIdentity />` 子 Agent 名称，辅以极克制的状态明度区分：运行中略提亮、错误态警示色、常规态柔和次级灰），保留 `data-card-id`、`aria-label` 与点击在右侧停靠栏按需查看该子会话详情的能力。
3. **同步架构文档与验证**：
   - 更新 `specs/current/architecture/07-panel.md` 对应段落。
   - 运行 `check:css-tokens`、`check:i18n`、`subagent-presentation.test.ts`、全仓 `typecheck`、`docs:check`、`check:architecture-index` 与 `overlay build`。
   - 启动隔离服务与可见 Chromium（`headless: false`），构造包含 Chat 模式、Mission 模式（含 `Ask user` / 工具调用）及多专家团子 Agent 委派的真实会话数据并在可见页面实拍核验，确认 `✨ mission  31s` 角色头与大型子会话框均已彻底消除，子 Agent 仅呈现精致的 `icon + 名字`。

## 验证与视觉验收证据

1. **静态契约、令牌、国际化、单元测试与构建**：
   - `bun run --cwd packages/overlay check:css-tokens`：通过（`11,909 references` / `57 stylesheets` / `462 TS/TSX files`）。
   - `bun run --cwd packages/overlay check:i18n`：通过（`2 locales, 3774 top-level keys`）。
   - `bun test ./packages/overlay/test/subagent-presentation.test.ts ./packages/overlay/test/conversation-agent-live-activity.test.ts`：通过（`10 pass, 0 fail`）。
   - `bun ./script/check-release-notes.ts 0.2.0-beta`、`bun run typecheck`、`bun run docs:check`、`bun run check:architecture-index`、`bun run check:package-topology`、`bun run check:module-topology`、`bun run script/secret-scan.ts`、`bun run --cwd packages/overlay build`：全部通过。
2. **真实可见 GUI（`headless: false`，Node.js Playwright，`1440×900`，控制台错误 `0`）人工视觉复核**：
   - 浅色与深色 Mission 会话（含 `询问用户 · 1 个问题` 工具轮次、3 个委派子 Agent 会话 `research-studio-writer` / `code-reviewer` / `fact-check-auditor` 及多步汇总轮次）：确认原 `✨ mission  31s` 角色头部已彻底消除；原描边大型子会话框、`委派任务（3）` 标题栏、工具预览与 Todo 底栏已移除，3 个子 Agent 仅呈现无外框的紧凑行内 `icon + 子 agent 名字`。
   - 点击子 Agent 行内胶囊（`research-studio-writer`）：确认聚焦态克制清晰，右侧停靠栏正常打开对应成员会话原文，且子会话内部同样无角色头部。
   - Chat 模式会话（`快速检查本地配置`）与已安装专家团 `成员与能力` 列表（`Dynamic Builder` / `Dynamic Generalist`）：确认跨模式消息轮次统一无角色分化，专家团子 Agent 成员行同样收敛为无框中性智能体图标加名称。
