# 本地发现入口收敛为顶栏图标弹层与消息面板隐藏 Goal Controller 卡片方案

> 日期：2026-12-18
> 范围：`packages/overlay`（`components/ProviderDiscoveryBanner.tsx`、`components/App.tsx`、`styles/surfaces/{titlebar,conn-banner,conversation}.css`、`i18n/{en-US,zh-CN}.json`、`utils/{message,subagent-presentation,card-tree}.ts`、`components/{ChatBubble,SideChatPanel,ConversationSearchDialog}.tsx`、`services/{subagent-conversation,tree-writer,conversation-search}.ts`、`test/{subagent-presentation,conversation-search}.test.ts`）与架构文档 `specs/current/architecture/07-panel.md`

## Recall

- **用户原始要求**：
  1. 「弹窗位置太影响使用了，要缩成一行或者一个icon」
  2. 「而且goal controller section不要在消息面板显示出来」
- **硬约束与已读资料**：
  - `AGENTS.md`：零 UI（User Interface，用户界面）自动化测试；可见窗口 GUI（Graphical User Interface，图形用户界面）人工截图验收；非 UI 纯逻辑改动需配聚焦正向单测；所有产品文本必须双语接入（`en-US` / `zh-CN`）；CSS（Cascading Style Sheets，层叠样式表）仅使用设计语言令牌并通过 `check:css-tokens`；提交不得混入无关脏工作区文件且提交后自动拉取合并推送上游。
  - 已读代码与架构：
    - `packages/overlay/src/components/{ProviderDiscoveryBanner,App,ChatBubble,Conversation,ConversationCard,SideChatPanel,SubagentConversationPanel,ConversationSearchDialog,ContinuousGoalControl,FloatingStatusHud,WindowControls}.tsx`
    - `packages/overlay/src/services/{provider-discovery,external-mcp-discovery,tree-writer,subagent-conversation,conversation-search}.ts`
    - `packages/overlay/src/utils/{message,chat-bubble,card-tree,subagent-presentation}.ts`
    - `packages/overlay/src/styles/surfaces/{conn-banner,conversation,titlebar,floating-status-hud}.css`、`styles/primitives/popover.css`
    - `specs/current/architecture/07-panel.md`、`specs/current/architecture/continuous-goal.md`
- **全仓搜索结果**：
  - `ProviderDiscoveryBanner` 与 `.discovery-banner*` 仅挂载于 `App.tsx` 的 `#solidChatComposer` 与 `.memory-banner-board-slot`，内部承载本地 Provider 自动发现条目与外部 MCP（Model Context Protocol，模型上下文协议）发现汇总条目。
  - `goal-controller` 在消息面板的渲染路径包括：`buildSubagentConversationItems`（主对话虚拟列表）、`visibleChildIDsForCard`（嵌套子卡片）、`ChatBubble`（原默认折叠的 `Goal controller` / `持续目标控制器` 卡片）、`SideChatPanel`（侧边对话历史与当前消息）、`projectSubagentConversationCard`（右侧栏子 Agent 对话转录）、`renderedConversationCardTargetForMessage`（卡片定位目标）与 `createConversationSearch` / `ConversationSearchDialog`（会话内 `Ctrl+F` 搜索）。后端 `Session.messages` 与 `conversation-export.ts` 审计导出不受影响。
- **验收指标**：
  1. 本地发现入口收敛为顶部标题栏（`#titlebar`）右侧单个紧凑图标 + 计数触发按钮（与标题栏按钮同高 `24px`，首页、对话、任务看板垂直占位 `0px`，打开设置时自动隐藏）；点击后以 Kobalte `Popover` 按需展开全部本地服务商与外部 MCP 可操作项，支持原地一键接入、接入后原地切换“模型现已可用 · 选用模型”、去认证、查看全部（跳转设置）与逐项/全部忽略。
  2. 主对话、侧边对话与右侧栏子 Agent 消息面板均不渲染 `author === "goal-controller"` 的持续目标控制器卡片，虚拟列表零空项/零空隙，`Ctrl+F` 会话内搜索不返回不可定位的 `goal-controller` 命中；同时后端持久消息与对话导出仍保留完整原始 `goal-controller` 记录，且输入框下方持续目标控制胶囊（`ContinuousGoalControl`）保持完整可用。
  3. 正向单测、`typecheck`、`check:i18n`、`check:css-tokens`、`check:architecture-index`、`overlay build` 全部通过，并经 Node.js Playwright 可见窗口（`headless: false`）交互与中英文、明暗双主题截图人工复核确认。

---

## 一、深度分析与设计方案

### 1.1 发现入口位置与形态重构（零占位顶栏图标 + 按需 Popover）

1. **现象与根因**：原 `ProviderDiscoveryBanner` 直接挂载在 `#solidChatComposer` 输入框上方与 `.memory-banner-board-slot` 看板顶部，默认平铺 3～4 张完整条目卡片（高约 `210px～280px`），在首页直接挤压主标题与输入框居中视觉重心，在对话中侵占约 25%～30% 消息区高度。
2. **新设计**：
   - 将 `ProviderDiscoveryBanner` 从 `#solidChatComposer` 与 `.memory-banner-board-slot` 移出，同步清理 `conversation.css` 中已无消费者的 `#solidChatComposer > .discovery-banner-host` 规则。
   - 在 `App.tsx` `#titlebar > .titlebar-top-row` 右侧新增 `.titlebar-right`（`grid-column: 3; justify-self: end; -webkit-app-region: no-drag`，并在 `html[data-native-titlebar="macos"] .titlebar-top-row` 补齐第三列 `auto`），仅保留唯一实例：设置关闭时渲染 `<ProviderDiscoveryBanner />`，紧邻 `<WindowControls />`。
   - 折叠态为单个紧凑图标触发按钮（`class="discovery-trigger"`，高 `var(--oc-density-chip-height)`）：`[inspect 图标]` + 细微状态点 + 计数数字（如 `5`），悬浮提示与无障碍名称清晰描述当前发现数量或刚接入就绪态。
   - 展开态使用 Kobalte `Popover`（`placement="bottom-end"`、`gutter={8}`、`fitViewport`），不挤压任何页面布局；弹层内展示全部未忽略的本地服务商发现项（`maxVisible: Number.POSITIVE_INFINITY`，可滚动）与外部 MCP 汇总项，支持：
     - 一键接入（保持弹层打开，原地切换为“模型现已可用 · 选用 `<Model>`”）；
     - 一键选用模型（切换 Composer 模型并自动收敛）；
     - 去认证（先关闭弹层避免与原生认证弹窗叠层，再发起认证）；
     - 查看全部 / 查看详情（关闭弹层并直达「设置 → 模型服务商 / MCP」）；
     - 逐条忽略与全部忽略（跨进程持久化指纹）。

### 1.2 消息面板隐藏 `goal-controller` 卡片（单源过滤与搜索对齐）

1. **现象与根因**：持续目标（Continuous Goal）每触发一次自动续跑轮次，后端会写入真实 `role: "user", author: "goal-controller"` 消息；此前 `ChatBubble.tsx` 将其作为默认折叠卡片（`Goal controller` / `持续目标控制器`）渲染在消息面板中，长程持续目标运行时会在助手消息之间插入大量重复的折叠块，干扰阅读。
2. **单源实现（保留后端真实性与完整导出，仅隐藏消息面板展示）**：
   - 在 `packages/overlay/src/utils/message.ts` 新增唯一判据 `isGoalControllerMessage(input)`（`author === "goal-controller"` 且 `normalizeAgentRole(role || stage) === "user"`）。
   - `packages/overlay/src/utils/subagent-presentation.ts`（`buildSubagentConversationItems`）：在构造虚拟列表前直接过滤 `isGoalControllerMessage(card)`（防御性保留任何非目标控制器子卡片），彻底避免空虚拟行与 `gap` 空隙。
   - `packages/overlay/src/utils/card-tree.ts`（`visibleChildIDsForCard`）：跳过 `isGoalControllerMessage(child)`。
   - `packages/overlay/src/components/ChatBubble.tsx`：移除过时的 `isGoalController` 折叠特判，并在顶层以 `<Show when={!isGoalControllerMessage(props.node)}>` 兜底，防止任意调用点渲染目标控制器卡片。
   - `packages/overlay/src/components/SideChatPanel.tsx` 与 `packages/overlay/src/services/subagent-conversation.ts`（`projectSubagentConversationCard`）：过滤 `isGoalControllerMessage(message.info)`，避免侧边对话与子 Agent 转录面板出现空包裹块或多余边界。
   - `packages/overlay/src/services/tree-writer.ts`（`renderedConversationCardTargetForMessage`）与 `packages/overlay/src/services/conversation-search.ts` / `ConversationSearchDialog.tsx`：对 `goal-controller` 卡片返回不可定位 `null` 并在会话内搜索中过滤掉该参与者，防止 `Ctrl+F` 命中不可滚动卡片报错。

---

## 二、验证计划

1. **正向单元测试**（`packages/overlay/test/subagent-presentation.test.ts`、`packages/overlay/test/conversation-search.test.ts`、`packages/overlay/test/conversation-export.test.ts`）：
   - 验证 `buildSubagentConversationItems` 在输入包含 `goal-controller` 卡片时精确输出可见人类消息、助手消息与子 Agent 网格顺序；
   - 验证 `createConversationSearch` 在快照包含 `goal-controller` 消息时精确命中可见人类与助手消息；
   - 验证 `conversation-export.test.ts` 继续保留 `goal-controller` 审计导出。
2. **静态门禁**：
   - `bun run --cwd packages/overlay typecheck`、`check:i18n`、`check:css-tokens`、`build`
   - `bun run check:architecture-index`
3. **可见窗口 GUI 交互与截图验收**（Node.js Playwright `headless: false`）：
   - 首页（`zh-CN` Light / `en-US` Dark）：确认输入框上方 0 遮挡，标题栏右上角显示单个紧凑发现图标与计数；
   - 点击顶栏图标：弹出 Popover 展示完整本地发现项与操作按钮；实操点击「接入本地模型」→ 原地转为「模型现已可用 · 选用 `qwen3-coder:8b`」→ 点击选用并验证 Composer 模型更新；
   - 在含真实 `author: "goal-controller"` 消息的会话中打开消息面板：截图确认仅显示人类消息与助手回复，消息面板中完全不出现 `Goal controller` / `持续目标控制器` 卡片。

---

## 三、验收记录

1. **正向单测与静态门禁**：
   - `bun test packages/overlay/test/{subagent-presentation,conversation-search,conversation-export,subagent-history-file-projection}.test.ts`：49/49 通过（0 失败，115 项断言），验证主对话投影与会话内搜索均精确输出可见消息且对话导出保留完整 `goal-controller` 历史。
   - `bun run --cwd packages/overlay check:i18n`（2 locales、4235 top-level keys）、`check:css-tokens`（12643 references valid）、`check:architecture-index`（20 current documents indexed）、`typecheck` 与 `build`（含 `check:renderer-surface`）全部 0 错误通过。
2. **可见窗口真实交互与人工视觉复核**：
   - 首页（`zh-CN` Light、`en-US` Dark）：标题栏右上角仅展示单个 `24px` 紧凑图标 + 状态点 + 计数按钮，输入框上方 0 占位；点击后 `Popover` 按需展开全部本地服务商条目，点击 Ollama「接入本地模型」原地翻转为「模型现已可用 · 选用 `qwen3-coder:8b`」，选用后 Composer 同步切换，点击「全部忽略」后弹层与顶栏图标干净消失。
   - 真实 2 轮持续目标会话（`2/2 轮`，`2 轮 2 步`）：暗色与亮色主题下消息面板仅渲染两轮助手正文，`data-participant-author="goal-controller"` 渲染计数为 `0` 且无空行空隙，`Ctrl+F` 会话内搜索 `goal controller` 命中 `0` 条、搜索 `阶段` 精确命中 `2` 条可见消息。

