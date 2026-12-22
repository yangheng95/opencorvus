# 对话流工具执行情况两级展开方案

> 日期：2026-12-22
> 范围：`packages/overlay` 中 `ExecutionEventRun`（主对话流、任务卡片与右侧子代理对话共享）及其工具项展开标识、样式与状态管理

## Recall

### 1. 用户原始要求
- 2026-12-22：用户上传暗色主题真实对话流截图并提出：
  > 展开工具执行情况要分成两级，第一次点击只显示工具的摘要，每个工具一行，点击具体工具才展开执行情况
- 截图实证现象：
  - `3 actions · View tasks · Mission Tasks ›` 处于折叠态；
  - `4 actions · Create task · Implement and test median utility ⌄` 展开后，内部的 `Find specialist capabilities` 与 `Inspect expert squad` 等每个工具被同时渲染为高大的卡片，直接展开了 `INPUT · ...`、`OUTPUT` 工具栏以及 `OUTPUT` 中的结构化字段树（如 `squad`、`17 fields` 等），一次点击即将全部工具执行明细铺满整屏。

### 2. 验收指标与硬约束（`AGENTS.md`、`overlay-typography.md`、`07-panel.md`）
- **两级展开契约**：
  - 多工具执行组（`tools().length > 1`，如 `4 actions · ...`）：
    - **第 0 级（默认折叠）**：单行组摘要（图标 + 动作计数 + 状态 + 最新工具 + `›`）。
    - **第 1 级（第一次点击组摘要）**：仅展开该组内各工具的单行摘要列表，每个工具一行（图标 + 工具名 + 详情 + 状态/完成勾选 + `›`），所有具体工具的执行情况默认收起，不渲染 `InlineToolPart` 正文，也不触发 deferred tool part 的提前加载。
    - **第 2 级（点击具体工具行）**：仅展开被点击工具的执行明细（`InlineToolPart mode="body"`，包含输入/输出/Diff/终端/错误等），箭头 `›` 顺时针旋转为 `⌄`；再次点击该工具行可独立收起回单行摘要。各工具展开态相互独立，遵循 `07-panel.md` 的独立披露原则。
  - 单工具执行组（`tools().length === 1`）：第 0 级行本身就是该具体工具的单行摘要（无 `N actions` 组头），点击即直接展开该工具的执行明细；若在流式执行期间该单工具处于展开态且同组新增第 2 个工具转为多工具组，已展开的第 1 个工具保持展开不跳变，新增工具以单行折叠摘要呈现；若收起后再新增第 2 个工具，则展开组时两者均呈单行折叠摘要。
- **架构与设计语言约束**：
  - 严格保留 `overlay-typography.md` 声明的 `--transcript-disclosure-leading-size` 垂直轨道对齐、`--ui-font-secondary` / `--ui-font-caption` 字体角色、间距/圆角/不透明度/动效令牌；通过 `check:css-tokens` 与 `check:i18n`。
  - 保留 `07-panel.md` 对 `request_orchestrator_decision` 协调请求最多两行正文预览、无损 `ToolPayload`、原始 `data-message-id` / Part 顺序及 `SourceParts` / `conversationNavigationTarget` 导航契约。
  - 所有产品界面文案、状态与无障碍标签接入当前界面语言（中英文一致）。
  - 禁止新增、修改或运行任何 UI（User Interface，用户界面）自动化测试；仅为纯非 UI 标识/状态逻辑补齐聚焦正向单元测试。
  - 必须通过隔离服务启动真实 `/ui` Web UI，以 Windows Node.js Playwright 有界面（`headless: false`）拍摄并人工复核双主题（Obsidian Dark / Porcelain Light）、双语言、折叠态 / 一级摘要态 / 悬停态 / 键盘焦点态 / 二级展开态 / 单工具态与长文本截断态截图。
  - 保留共享工作区内其他并行任务的全部未提交改动（含 `specs/records/2026-12/README.md` 中并行任务的条目），仅提交本任务精确差异并同步推送。

### 3. 已读资料与全仓搜索结果
- 核心源码：
  - `packages/overlay/src/components/CardParts.tsx`
  - `packages/overlay/src/components/InlineToolPart.tsx`
  - `packages/overlay/src/components/card-bodies.tsx`
  - `packages/overlay/src/components/Card.tsx`、`ChatBubble.tsx`、`ConversationCard.tsx`、`SubagentConversationPanel.tsx`、`DelegatedContextDisclosure.tsx`、`ConversationSearchDialog.tsx`、`TracePanel.tsx`、`gateway-messages.tsx`
  - `packages/overlay/src/utils/message-part.ts`、`tool.ts`、`tool.details.ts`、`turn-process-fold.ts`、`conversation-source-navigation.ts`、`conversation-reading-anchor.ts`
  - `packages/overlay/src/services/conversation-search.ts`
  - `packages/overlay/src/store/conversation-ui.ts`
  - `packages/overlay/src/styles/surfaces/messages.11-work-details.css`、`messages.05-turn-process.css`、`messages.10-dashboard-timeline-network.css`、`messages.01-text-tools.css`、`inspector.04-collaboration.css`、`chat-bubble.css`、`primitives/button.css`、`tokens/design-language.css`
  - `packages/overlay/src/i18n/en-US.json`、`zh-CN.json`
- 架构与历史记录：
  - `specs/current/architecture/overlay-typography.md`
  - `specs/current/architecture/07-panel.md`
  - `specs/records/2026-12/2026-12-12-transcript-disclosure-clarity.md`
  - `specs/records/2026-12/2026-12-11-tool-payload-readability-and-skill-collapse.md`
- 全仓检索确认：
  - 主对话流（`ChatBubble`）、任务/嵌套卡片（`Card`）及右侧停靠栏子代理对话（`SubagentConversationPanel`）统一经由 `CardParts.tsx` 中的 `ExecutionEventRun` 渲染折叠工具组，不存在第二套工具组渲染器；
  - `gateway-messages.tsx` 的 RSI Gateway 工具调用与 `TracePanel.tsx` 均已逐条折叠；
  - `conversation-search.ts` 仅检索正文、来源、失败信息与结构化响应，不依赖工具明细提前展开；`SourceParts` 在 `ExecutionEventRun` 第 1 级展开时作为同级节点直接挂载，来源定位导航不受影响；
  - `check:css-tokens`（exit 0，14131 引用）与 `check:i18n`（exit 0，2 语言 5375 键）基线正常。

---

## 问题深度分析与影响面

1. **可观察现象**：在包含多个工具调用的执行组（如 `4 actions · Create task · ...`）上点击一次，整个执行组内所有工具同时渲染成带边框的卡片并直接挂载 `<InlineToolPart mode="body" />`，展开输入/输出工具栏及大段结构化载荷，用户无法先按“每个工具一行”快速浏览执行步骤，再按需点开某个具体工具。
2. **直接触发点**：`packages/overlay/src/components/CardParts.tsx` 的 `ExecutionEventRun` 仅在组级维护一层 `expanded()` 状态（`cardExpanded(key(), false)`）；组展开后，对每个工具直接渲染静态不可点击的 `<div class="msg-work-details__event-header">` 与常驻的 `<div class="msg-work-details__event-content"><InlineToolPart ... mode="body" /></div>`。
3. **数据与控制流根因**：
   - 缺少单工具级别的稳定披露键（`executionToolDisclosureKey`）与独立展开态（基于 `conversationDisclosureExpanded` / `setConversationDisclosureExpanded`）；
   - CSS 卡片容器样式（边框、背景、内边距、运行/错误态强调）绑定在外层 `.msg-work-details__event` 而非具体展开内容容器 `.msg-work-details__event-content`，导致无论内容是否展开都占用大卡片体积，且同组内的 `SourceParts` / `msg-patch` 也被套上多余外框；
   - `.msg-work-details__event-header` 叠加了 `gap: var(--ui-gap-sm)` 与 `.msg-disclosure-dot` 的 `margin: 0 var(--ui-gap-md)`，导致工具名与详情间的圆点两侧间距过宽。
4. **影响面**：
   - 改动范围集中在 `packages/overlay`：`src/utils/message-part.ts`、`src/components/CardParts.tsx`、`src/styles/surfaces/messages.05-turn-process.css`、`src/styles/surfaces/messages.11-work-details.css`、`src/styles/surfaces/inspector.04-collaboration.css` 及新增纯逻辑单元测试 `test/execution-tool-disclosure.test.ts`；
   - 不改动后端、协议、存储 Schema、路由或持久化消息归属；
   - 额外正向收益：多工具组在第 1 级仅展示单行摘要、不提前挂载 `InlineToolPart`，避免展开列表时批量触发延迟工具结果（deferred tool part）的后端拉取。

---

## 实施方案

1. **单工具披露键（`packages/overlay/src/utils/message-part.ts`）**：
   - 新增纯函数 `executionToolDisclosureKey(part: CardPart): string`：沿用 `requireTimelineOrderKey` 契约，对 `part` 域返回 `execution-tool:v1:part:<canonicalID>`，对其他域返回 `execution-tool:<orderKey>`，确保流式草稿与持久化 Part 键一致且绝不与组级键 `execution:v2:part:<id>` 冲突。
2. **两级展开交互（`packages/overlay/src/components/CardParts.tsx`）**：
   - 抽取 `ExecutionToolEvent` 与 `executionToolSummary`：
     - 当所属执行组 `multiple()` 为 `true`（2 个及以上工具）时，每个工具默认折叠（`conversationDisclosureExpanded(toolKey(), false)` 为 `false`），渲染单行可点击按钮 `<Button data-chrome="text-disclosure" data-ui="work-details-tool-toggle" class="msg-work-details__event-header" aria-expanded={expanded()} aria-label={executionToolSummary(display)}>`：
       - 依次展示语义图标、工具名称、圆点 + 单行截断详情（`request_orchestrator_decision` 保留既定最多两行预览）、状态徽标/完成勾选（命令退出码或取消/跳过等纯文本状态前加统一圆点分隔）与尾部旋转箭头 `.msg-disclosure-chevron`（`›` / `⌄`）。
       - 仅当该具体工具 `expanded()` 为 `true` 时挂载 `<div class="msg-work-details__event-content"><InlineToolPart ... mode="body" /></div>`，并在展开前调用 `pauseAutoScrollForReading`。
     - 当 `multiple()` 为 `false`（单工具组）时，第 0 级本身即该工具的单行摘要，点击直接展开执行明细；同时将单工具的展开/收起同步写入该工具的 `executionToolDisclosureKey`，保证流式新增第 2 个工具时：正在查看的第 1 个工具不突然收起，而折叠态下新增第 2 个工具后首次展开组仍全部以单行摘要呈现。
   - 非工具项（`SourceParts`、`patch` 等）在组内按原顺序以 `data-event-kind="source" | "patch" | ...` 渲染，不再套多余卡片外框。
3. **样式统一（`messages.05-turn-process.css`、`messages.11-work-details.css`、`inspector.04-collaboration.css`）**：
   - `messages.05-turn-process.css`：将 `.msg-disclosure-chevron` 悬停提亮与展开 `90deg` 旋转规则复用到 `[data-ui="work-details-tool-toggle"]`。
   - `messages.11-work-details.css`：
     - `.msg-work-details__body` 项间距调整为 `var(--ui-gap-xs)`，与连续工具行保持紧凑节奏；
     - `.msg-work-details__event` 去边框/去背景/去内边距，卡片样式（`padding`、`border`、`border-radius`、`background` 及 `running` / `error` 状态强调）精准收敛到 `.msg-work-details__event-content`；
     - `.msg-work-details__event > .oc-button[data-ui="work-details-tool-toggle"]` 铺满行宽、固定单行高度 `--transcript-activity-row-height`（`request_orchestrator_decision` 例外允许两行）、`--ui-font-secondary`（12px）、`--ui-gap-sm` 水平呼吸内边距、悬停柔和 `--hover-wash` 洗底、键盘 `:focus-visible` 清晰圆角细轮廓，并消除圆点两侧双重间距；
     - 收紧 `.msg-work-details__event-content` 首尾 `.msg-tool-payload` 外边距避免双重留白。
   - `inspector.04-collaboration.css`：右侧子代理面板中 `[data-ui="work-details-tool-toggle"]` 同步采用 `--ui-font-caption`，与紧凑父级字号一致。
4. **纯逻辑单元测试（`packages/overlay/test/execution-tool-disclosure.test.ts`）**：
   - 验证 `executionToolDisclosureKey` 的稳定投影、与 `executionDisclosureKey` 零冲突、非 `part` 域回退、缺失 `orderKey` 显式报错，以及在 `conversation-ui` store 中多工具独立展开/收起与会话切换记忆。

---

## 验收清单与实施记录

- **已落地变更**：
  - `packages/overlay/src/utils/message-part.ts`：新增纯函数 `executionToolDisclosureKey(part)`，为多工具执行组内每个具体工具生成稳定的 `execution-tool:v1:part:<id>` 披露键（与组级键 `execution:v2:part:<id>` 完全隔离）。
  - `packages/overlay/src/components/CardParts.tsx`：重构 `ExecutionEventRun` 并抽取 `ExecutionToolEvent` 与 `executionToolSummary`，使多工具执行组（`tools().length > 1`）首次点击仅展开单行工具摘要列表（每个工具一行、默认收起、不提前挂载 `InlineToolPart`），点击具体工具行才展开其执行明细；单工具组保持单行直展并在流式转为多工具组时维持用户当前展开意图；非工具项（`source` / `patch`）保留原顺序且去除多余外框。
  - `packages/overlay/src/styles/surfaces/messages.05-turn-process.css`、`messages.11-work-details.css`、`inspector.04-collaboration.css`：统一 `[data-ui="work-details-tool-toggle"]` 单行摘要交互态（铺满行宽、固定 24px 单行高度、悬停柔和洗底、圆角键盘焦点轮廓、`›`→`⌄` 旋转箭头、消除圆点双重间距、保留 `request_orchestrator_decision` 最多两行预览），将卡片边框/背景/运行态与错误态强调精准收敛到 `.msg-work-details__event-content`，并在右侧子代理面板同步匹配 `--ui-font-caption`。
  - `packages/overlay/test/execution-tool-disclosure.test.ts`：补齐 3 组纯非 UI 正向单元测试（稳定键生成、零冲突、非 `part` 域与缺失 `orderKey` 报错、多工具两级独立展开与会话切换状态保持）。
- **聚焦纯逻辑单元测试**：`bun test packages/overlay/test/execution-tool-disclosure.test.ts packages/overlay/test/conversation-ui-retention.test.ts packages/overlay/test/tool-payload-format.test.ts` — 34/34 通过（136 个断言，0 失败）。
- **静态与构建门禁**：
  - `bun run --cwd packages/overlay check:css-tokens`：通过（14149 处令牌引用、287 个全局令牌无环、116 份样式表与 788 份 TS/TSX 文件合规）。
  - `bun run --cwd packages/overlay check:i18n`：通过（2 种语言、5375 个顶层键一致）。
  - `bun run check:architecture-index`：通过（21 份当前架构文档索引有效）。
  - `bun run --cwd packages/overlay typecheck`：通过（0 错误）。
  - `bun run --cwd packages/overlay build`：通过（`vite build` 与 `check:renderer-surface` 均通过）。
- **隔离服务可见窗口双主题双语言视觉复核**（隔离 `OPENCORVUS_HOME`，`http://127.0.0.1:14829/ui`，Windows Node.js Playwright `headless: false`，2x DPI，零控制台错误）：
  - **Obsidian Dark（`en-US`）**：
    - 第 0 级折叠态：多工具组（`4 actions` / `3 actions`）与单工具组（`Read file · median.ts`）均保持干净折叠态；
    - 第 1 级首次点击态：仅展示每工具一行摘要（全部 7 条子工具行实测高度严格为 `24px`，展开体数 `0`），悬停呈现整行柔和洗底，键盘 `:focus-visible` 呈现清晰圆角轮廓；
    - 第 2 级点击具体工具态：点击 `Inspect expert squad` 仅展开该工具的 `INPUT` / `OUTPUT` 结构化字段卡片（`Find specialist capabilities` 等相邻兄弟工具保持单行摘要），点击 `Modify file [Error]` 展开带左侧红条的失败详情，点击单工具 `Read file · median.ts` 直接展开且无重复头部；再次点击 `Inspect expert squad` 独立收起回单行摘要；
    - 窄视口（960px）复核：长文件路径 `packages/opencorvus/src/session/very-long-module-directory/median-calculatio…` 严格单行省略并完整保留右侧 `✓` 与 `›`。
  - **Porcelain Light（`zh-CN`）**：
    - `4 次操作` / `3 次操作` / `查找专业能力` / `查看专家团` / `创建任务` / `运行命令` / `退出码 0` / `退出码 1` / `修改文件` / `出错` / `读取文件` 均完整本地化，第 1 级单行摘要与第 2 级展开明细对比度、对齐与留白清晰自然。
