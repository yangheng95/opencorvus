# 输入区三选一模式（Work / Code / Mission）、Mission 重点闪烁引导与消息原生提示禁用方案

> 日期：2026-12-18
> 范围：`packages/overlay`（`ChatComposer`、`ComposerReferenceSelector`、`composer.css`、`conversation-experience`、`WorkLedger`、`main.tsx`、`i18n/{en-US,zh-CN}.json`、全部消息展示与嵌入预览组件、`utils/markdown.ts`、`ui/Icon.tsx`、`ui/StatusIndicator.tsx`）

## Recall

- **用户原始要求**：
  - `不要给work/code加上chat，不需要，要么是work，要么是code，要么是mission，mission要有重点闪烁诱导使用的提示。所有的消息上的os tooltip要禁用`
- **验收指标**：
  1. 彻底移除 `Work · Chat` / `Code · Chat` / `Work · Mission` / `Code · Mission`（中文：`通用 · 对话` / `编程 · 对话` / `通用 · 多步任务` / `编程 · 多步任务`）的双轴拼接文案与双下拉控件；新对话输入区直接呈现清晰的三选一模式切换：**Work / Code / Mission**（中文：**通用 / 编程 / 多步任务**），既不给 Work/Code 附加 Chat，也不再将模式隐藏在已关闭的弹层内。
  2. 已激活会话的输入区工具栏只读标签仅显示单一模式或类型（`Work` / `Code` / `Mission` / `Task`，中文：`通用` / `编程` / `多步任务` / `任务`），侧边栏工作账本、命令面板、归档列表与启动标题同步将 `code` 会话统一为 `Code` / `编程`、将 `work` 会话统一为 `Work` / `通用`，不再用 `Chat` / `对话` 混标或叠加。
  3. **Mission**（多步任务）选项具备高辨识度的重点闪烁与诱导使用提示：包含脉冲呼吸信标圆点（核心闪烁 + 扩散波纹环）、未选中态的节奏呼吸边框光晕与周期性流光扫掠效果、内联推荐胶囊标识（EN：`Recommended`；ZH：`推荐`），以及悬停/聚焦时的自定义设计系统 Tooltip（提示浮层，非系统原生 `title`），在浅色/深色双主题下均清晰和谐且尊重 `prefers-reduced-motion: reduce`。
  4. 禁用全部消息表面（主对话、侧边追问 Side Chat、子 Agent 独立对话、消息气泡、卡片头/底/溢出菜单、轮次操作栏与时间戳、工具调用与载荷、文件/图片/音视频/PDF/代码/差异/来源与交互式 Artifact 预览、Rendered Markdown 链接/图片/代码块复制按钮、内联交互卡片与子 Agent 进度卡片）上的操作系统原生 Tooltip（HTML `title` 属性与 SVG `<title>` 元素），同时完整保留无障碍 `aria-label` 与现有自定义 `<Tooltip.Root>`。
  5. 静态检查（`check:css-tokens`、`check:i18n`、`typecheck`、`build`、`check:architecture-index`）与受影响纯逻辑单元测试全部通过；并在隔离运行目录启动真实服务、以 Node.js Playwright 有界面 GUI（Graphical User Interface，图形用户界面）模式实拍浅色/深色 × 中文/英文页面截图与真实消息列表 DOM 核查（确认消息区零原生 `title` 与 SVG `<title>`）。
- **硬约束**：
  - 遵守 `AGENTS.md` 全部要求：根因修复、单一事实源、不保留双源/过渡壳、严禁新增或运行 UI（User Interface，用户界面）自动化测试、全界面中英双语本地化、不触碰工作区中无关脏文件。
  - 严守 `packages/overlay/src/styles/tokens/design-language.css` 与 `light.css` / `dark.css` 令牌规范（间距、圆角、字号、字重、颜色、动画时长均使用规范变量，通过 `check:css-tokens`）。
  - 底层传输与持久化契约 `ComposerIntent`（`{ productPillar: "code" | "work", conversationTarget: "chat" | "mission" }`）保持向后兼容，不破坏现有数据库或 `projectComposerIntents` 已保存偏好。
- **已读资料与全仓搜索结果**：
  - 已读 `packages/transport-protocol/src/index.ts`（`ComposerIntent`、`DEFAULT_COMPOSER_INTENT`、`resolveComposerIntentRoute`）、`packages/overlay/src/main.tsx`、`packages/overlay/src/components/ChatComposer.tsx`、`ComposerReferenceSelector.tsx`、`Conversation.tsx`、`App.tsx`、`WorkLedger.tsx`、`MissionCreateDialog.tsx`、`services/conversation-experience.ts`、`services/project-composer-preferences.ts`、`styles/surfaces/composer.css`、`styles/surfaces/conversation.css`、`styles/tokens/design-language.css`、`styles/cascade/{base,light,dark}.css`、`script/check-css-token-usage.ts`、`script/check-i18n.ts`。
  - 已全仓审计消息树全部 `title=`、`.title =`、`setAttribute("title", ...)` 与 SVG `<title>` 来源：`ChatBubble.tsx`、`ConversationTurnControl.tsx`、`Card.tsx`、`CardHeader.tsx`、`CardHeaderChrome.tsx`、`CardOverflowMenu.tsx`、`CardParts.tsx`、`InlineToolPart.tsx`、`ToolPayload.tsx`、`FilePart.tsx`、`SourceParts.tsx`、`ConversationTurnArtifactSummary.tsx`、`ConversationArtifactSummary.tsx`、`ConversationArtifactInspector.tsx`、`SubagentProgressGrid.tsx`、`InteractionCard.tsx`、`OperatorSteerBox.tsx`、`ImagePreview.tsx`、`OriginalFileDownload.tsx`、`ArtifactResourceDownload.tsx`、`AttachmentPreview.tsx`、`BrowserLiveViewSurface.tsx`、`TracePanel.tsx`、`DiffView.tsx`、`DiffPreviewPanel.tsx`、`ResourceTextPreview.tsx`、`PdfPreview.tsx`、`OfficePreview.tsx`、`interactive-artifact/*`、`utils/markdown.ts`、`main.tsx`（Markdown 代码复制按钮点击处理器）、`ui/Icon.tsx` 与 `ui/StatusIndicator.tsx`。
  - 确认 `packages/overlay/test/` 中无触及本次 UI 组件的 UI 自动化测试，仅保留纯逻辑单元测试（如 `i18n-catalog-contract.test.ts`、`project-composer-preferences.test.ts`、`packages/transport-protocol/test/composer-intent.test.ts`）。

---

## 一、问题深度与影响面分析

### 1.1 模式心智冗余与 `Chat` 拼接根因

- **可观察现象**：
  - 输入区底部工具栏按钮显示 `Work · Chat` / `Code · Chat`（中文 `通用 · 对话` / `编程 · 对话`），点击后弹层内拆成「工作用途（Code / Work）」与「处理方式（Chat / Mission）」两个下拉框；
  - `Mission` 深埋在未展开的弹层内，主页首屏完全看不到 `Mission` 入口，更无引导用户尝试的视觉提示；
  - `conversation-experience.ts` 与 `main.tsx` 将 `code` 体验标注为 `Chat` / `对话`、`New Chat` / `新对话`，与 `Work` / `Mission` 体系割裂。
- **控制流根因**：
  - `ChatComposer.tsx` 的 `toolbarContextLabel()` 无条件把 `productPillar` 与 `conversationTarget` 以 `·` 拼接，且 `renderIntentControls()` 把两个内部字段直接暴露为两组 UI 下拉。
- **方案与兼容边界**：
  - 保持底层 `ComposerIntent` 协议不变，将 UI 层收敛为单一三选一枚举 `ComposerLaunchMode = "work" | "code" | "mission"`：
    - `"work"` ⇄ `{ productPillar: "work", conversationTarget: "chat" }`
    - `"code"` ⇄ `{ productPillar: "code", conversationTarget: "chat" }`
    - `"mission"` ⇄ `{ productPillar: current.productPillar, conversationTarget: "mission" }`（保留当前 `productPillar` 以兼容已有项目设置与专家团过滤）
  - 当 `!props.conversationActive` 时，在 `.chat-composer-stack` 内 `<form class="chat-input">` 上方直接渲染居中的三选一模式切换栏 `.composer-launch-modes`（`role="radiogroup"`，支持方向键/Home/End 导航），底部 `ComposerReferenceSelector` 回归单纯的「技能与专家团」选择器，点击直接展示搜索与列表（无需二次展开折叠面板），并移除其冗余的 `controls` 插槽与双下拉旧样式。
  - 当 `props.conversationActive` 时，隐藏顶部三选一启动栏；底部只读上下文按钮仅显示单一模式名称（`Work` / `Code` / `Mission` / `Task`）与对应图标（`work` / `terminal` / `mission` / `tasks`，有已分配专家团包时仍保留 `expert-squad`）。

### 1.2 Mission 重点闪烁诱导提示设计

- 在 `.composer-launch-modes` 中，**Mission** 按钮（`data-mode="mission"`）承担旗舰多步编排引导：
  - **闪烁信标**：前置 `.composer-launch-mode__beacon` 实心圆点配扩散波纹伪元素（使用规范时长 `var(--ui-duration-loop-pulse)` = `1.6s` 与语义色 `--info`），形成清晰、克制、高频可见的闪烁呼吸提示；
  - **脉冲外框与流光扫掠（未选中态）**：在当前位于 Work/Code 模式时，Mission 选项带浅 `--info` 浸润底色、周期呼吸边框光晕（`@keyframes composer-mission-nudge-pulse`）与轻盈流光扫掠（`@keyframes composer-mission-sheen`，使用 `var(--ui-duration-loop-tool-wave)`），并内联紧凑推荐徽标 `.composer-launch-mode__badge`（EN：`Recommended`；ZH：`推荐`）；
  - **选中态**：切换为高对比实色高亮（`background: var(--info)`，`color: var(--text-on-accent)`，浅色下白字配 `#2563eb`、深色下深炭字配 `#60a5fa`，双主题均达到高可读对比度），保持温和存活信标，并与下方 Mission 草稿提示协同；
  - **自定义提示浮层**：三项模式均挂接 Kobalte `<Tooltip.Root>`（零原生 `title`），Mission 浮层突出多步拆解、并行协作与持续推进优势；
  - **无障碍动效降级**：`@media (prefers-reduced-motion: reduce)` 下停用所有循环动画，同时保留 `--info` 边框高亮、信标与推荐徽标。

### 1.3 消息原生 OS Tooltip 全面禁用根因与影响面

- **双重来源**：
  1. **本仓消息组件与 Markdown 渲染器直接输出 `title` 属性 / SVG `<title>`**：
     - 消息壳与轮次控制：`ChatBubble.tsx`、`ConversationTurnControl.tsx`、`Card.tsx`、`CardHeader.tsx`、`CardHeaderChrome.tsx`、`CardOverflowMenu.tsx`、`CardParts.tsx`、`SubagentProgressGrid.tsx`、`InteractionCard.tsx`、`OperatorSteerBox.tsx`；
     - 工具、文件、来源与产物：`InlineToolPart.tsx`、`ToolPayload.tsx`、`FilePart.tsx`、`SourceParts.tsx`、`ConversationTurnArtifactSummary.tsx`、`ConversationArtifactSummary.tsx`、`AttachmentPreview.tsx`、`ArtifactResourceDownload.tsx`、`OriginalFileDownload.tsx`、`ImagePreview.tsx`、`BrowserLiveViewSurface.tsx`、`TracePanel.tsx`、`DiffView.tsx`、`DiffPreviewPanel.tsx`、`ResourceTextPreview.tsx`、`PdfPreview.tsx`、`OfficePreview.tsx`、`interactive-artifact/{ArtifactActions,ArtifactFrame,CodeArtifact,DiffArtifact,MapArtifact,McpAppArtifact,NetworkArtifact,TableArtifact,TerminalArtifact}.tsx`；
     - Markdown 与动态脚本：`utils/markdown.ts`（代码复制按钮、流式链接/图片占位、Markdown 链接与图片 `title`）、`main.tsx`（代码复制按钮点击后误写 `btn.title`）；
     - 基础图元：`ui/Icon.tsx`（`CardParts.tsx` 传入 `title` 生成 SVG `<title>`，改为 `ariaLabel` 设置 `aria-label` 且不再输出 `<title>`）、`ui/StatusIndicator.tsx`（`aria-hidden="true"` 时不再注入原生 `title`）。
  2. **第三方库运行时注入 DOM**（如 Mermaid 生成的 SVG `<title>`、CodeMirror / Xterm / Vega / MapLibre 在消息内生成的 `title`）：
     - 新增单一公共辅助工具 `packages/overlay/src/utils/message-native-tooltip.ts`（`suppressMessageNativeTooltips(container)`），挂载到全部三个消息滚动容器（`Conversation.tsx` 的 `#chatScroll`、`SideChatPanel.tsx` 的 `.side-chat-panel__scroll`、`SubagentConversationPanel.tsx` 的 `.subagent-conversation-panel__scroll`），在挂载与子树变更时剥离消息区域内非 `<iframe>` 元素的 `title` 属性及 `<svg>` 内的 `<title>` 子节点。
     - 保留全部 `aria-label`、保留现有 Kobalte 自定义 `<Tooltip.Root>`、不触及消息区以外的顶栏/侧栏/设置页控件。

---

## 二、实施方案

1. **三选一启动模式与 Mission 闪烁提示**：
   - 更新 `packages/overlay/src/i18n/en-US.json` 与 `zh-CN.json`：移除废弃的双轴与 `chat` 拼接键（`chat.composer_product_pillar_*`、`chat.composer_target_label`、`chat.composer_target_chat*`、`work_ledger.kind.chat/work`、`work_ledger.kind_description.chat/work`、`chat.panel_title`），新增三选一模式与 Mission 诱导提示键（`chat.composer_mode_aria_label`、`chat.composer_mode_mission_badge`、`chat.composer_mode_mission_hint`），统一 `coding_assistant.launcher.*` / `work.launcher.*` / `mission.launcher.*` 双语文案。
   - 重构 `packages/overlay/src/components/ChatComposer.tsx` 与 `ComposerReferenceSelector.tsx`：移除双下拉与 `controls` 插槽，在 `!props.conversationActive` 时于输入卡片上方渲染 `.composer-launch-modes` 三选一模式栏（`Work` / `Code` / `Mission`）与 Mission 闪烁诱导提示；活跃会话底部上下文标签仅输出单一模式与匹配图标。
   - 更新 `packages/overlay/src/services/conversation-experience.ts`、`WorkLedger.tsx`、`main.tsx` 统一 `Work` / `Code` / `Mission` 显示名称与图标。
   - 更新 `packages/overlay/src/styles/surfaces/composer.css`：清理旧 `.composer-intent-*` 与 `.composer-optional-references` 死样式，新增 `.composer-launch-modes` 与 Mission 闪烁/波纹/流光样式与 reduced-motion 降级。
2. **全面禁用消息区 OS 原生 Tooltip**：
   - 新增 `packages/overlay/src/utils/message-native-tooltip.ts`（`suppressMessageNativeTooltips`），统一在三个消息滚动容器（`Conversation.tsx`、`SideChatPanel.tsx`、`SubagentConversationPanel.tsx`）挂载并剥离非 `<iframe>` 的 `title` 与 SVG `<title>`。
   - 清理全部消息组件、`utils/markdown.ts`、`main.tsx`、`ui/Icon.tsx` 与 `ui/StatusIndicator.tsx` 中的原生 `title` 与 SVG `<title>` 输出（保留 `aria-label`）。

---

## 三、验证计划

1. **静态门禁、单元测试与构建**：
   - `bun run --cwd packages/overlay check:css-tokens`
   - `bun run --cwd packages/overlay check:i18n`
   - `bun run --cwd packages/overlay test:unit test/i18n-catalog-contract.test.ts test/project-composer-preferences.test.ts`
   - `bun test packages/transport-protocol/test/composer-intent.test.ts`
   - `bun run --cwd packages/overlay typecheck`
   - `bun run --cwd packages/overlay build`
   - `bun run check:architecture-index`
2. **真实页面有界面 GUI 交互与视觉复核**：
   - 在隔离 `OPENCORVUS_HOME` 启动真实 OpenCorvus 开发服务，使用 Node.js Playwright 有界面模式（`headless: false`，`1440×900`）访问 `/ui/`：
     - 实拍主页 `Work` / `Code` / `Mission` 切换状态（浅色 & 深色 × 中文 & 英文），确认不出现任何 `Work · Chat` / `Code · Chat` / `通用 · 对话` / `编程 · 对话` 拼接文案，且 Mission 重点闪烁诱导提示视觉层次、对齐、对比度与动画清晰高级；
     - 实拍已创建会话页面，确认底部工具栏仅显示单一模式（`Work` / `Code` / `Mission`），消息气泡、工具步骤、代码块、来源、时间与操作按钮上 DOM 实测零原生 `title` 属性与零 SVG `<title>`，且原有自定义 Tooltip 正常显示。

---

## 四、实施与验收记录

### 4.1 静态检查、纯逻辑单元测试与构建

- `bun run --cwd packages/overlay check:css-tokens`：通过（`12554` 处 token 引用、`284` 个全局 token、`58` 份样式表、`492` 份 TS/TSX 文件，零违规）。
- `bun run --cwd packages/overlay check:i18n`：通过（`2` 套语言包 `en-US` / `zh-CN`，`4217` 个顶层键完全对齐）。
- `bun run --cwd packages/overlay typecheck`：通过（零错误）。
- `bun run --cwd packages/overlay build`：通过（Vite 产物构建与 `check:renderer-surface` 均通过）。
- `bun run --cwd packages/overlay test:unit test/i18n-catalog-contract.test.ts test/project-composer-preferences.test.ts`：通过（`6/6`、`5/5`）。
- `bun test packages/transport-protocol/test/composer-intent.test.ts`：通过（`5/5`）。
- `bun run check:architecture-index`：通过（`20` 份当前架构文档索引一致）。

### 4.2 真实页面有界面 GUI 交互与视觉验收

- 在隔离 `OPENCORVUS_HOME` 启动真实 OpenCorvus 服务（`http://127.0.0.1:19847/ui/`），注入真实 Work（`Q4 Market Brief`）、Code（`Refactor Parser`）与 Mission（`Mission Control`）会话，以 Node.js Playwright 有界面模式（`headless: false`，`1440×900`，`deviceScaleFactor: 2`）完整交互并人工核查全部实拍截图：
  - **中文浅色 / 中文深色 / 英文浅色 / 英文深色主页**：
    - 输入卡片上方直接呈现三选一模式切换栏：`通用 | 编程 | ● 多步任务 [推荐]`（EN：`Work | Code | ● Mission [Recommended]`），完全不再出现 `Work · Chat` / `Code · Chat` / `通用 · 对话` / `编程 · 对话`；
    - 底部工具栏收敛为单一「技能与专家团 / Skills & squads」入口，点击直接展示搜索与列表；
    - 未选中 `Mission / 多步任务` 时，信标脉冲点、呼吸边框光晕、流光扫掠与 `推荐 / Recommended` 徽标在浅色与深色模式下均清晰醒目且不喧宾夺主；悬停时弹出设计系统 Kobalte 自定义提示浮层（非 OS 原生提示）；选中后切换高对比 `--info` / `--text-on-accent` 实色态并与下方 Mission 草稿提示自然联动。
  - **已激活会话（Work / Code / Mission × EN / ZH × Light / Dark）**：
    - 底部只读上下文标签分别为 `Work` / `Code` / `Mission`（中文：`通用` / `编程` / `多步任务`），彻底消除 `Chat` / `对话` 拼接；
    - 展开工具调用步骤并点击 Markdown 代码块复制按钮前后，对全部消息滚动容器执行真实 DOM 核查：`work-before-expand`、`work-after-expand-and-copy`、`code`、`mission-en`、`mission-zh-dark`、`work-zh-light` 六组核查均返回 `htmlTitleCount: 0`、`svgTitleCount: 0`，控制台错误为 `[]`。
