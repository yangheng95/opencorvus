# 对标 DeepSeek Harness（`dsh`）对话界面重构方案

> 日期：2026-12-11
> 范围：`packages/overlay` 主对话流、过程折叠、工具/来源/上下文行、文件变更与产物摘要卡、子代理委派台账与右侧成员面板、底部输入栏与遥测停靠条、左侧导航刻度

## Recall

### 1. 用户原始要求
- 2026-12-11：`实在不行你抄抄dsh怎么做的对话界面呢？`
- 关联上下文约束（本会话已确立）：
  - 不要大面积五颜六色；颜色仅克制地用于按钮、状态指示与状态/错误文本。
  - 追求成熟桌面专业工作台质感（扁平、干净、极细分割线、严谨的垂直节奏、无开发态占位噪声）。
  - 所有产品界面文案必须完整支持中英双语（`zh-CN` / `en-US`）；保留真实用户/模型原文、文件路径与标识，不翻译事实内容。

### 2. 硬约束（`AGENTS.md` & `specs/current/architecture/`）
- 消息必须由用户、编排器、agent、tool/result 等真实参与者自然产生并完整可见；禁止合成消息、隐藏消息或篡改持久化消息归属（过程折叠必须保持一键完整展开、原始顺序与 `data-message-ids` 归属）。
- 遵守 [overlay-typography.md](../../current/architecture/overlay-typography.md) 单一字号/行高/间距/Token 规范（通过 `check:css-tokens` 与 `check:i18n`）。
- 禁止新增/运行任何 UI 自动化测试；UI 验收必须基于真实隔离服务 + Windows Node.js Playwright 有界面（`headless: false`）2x 实拍截图与人工视觉复核。
- 不得未经授权重启/杀死用户正在使用的 `http://127.0.0.1:14988`（`PID 25024`）；验收使用隔离端口与隔离数据目录。
- 保留共享工作区内其他并行会话对 `packages/opencorvus/` 等目录的未提交改动；本任务只修改与提交本任务文件。

### 3. 已读参考资料与全仓检索结果
- **DeepSeek Harness（`deepseek-ai/deepseek-harness`，`@deepseek-ai/dsh-client-ui-conversation`）源码参考**（位于会话 scratch 目录，不污染仓库）：
  - `ui-theme/src/styles/design-platform.css`、`base.css`：纯平无高光斜边表面、`0.5px` 极细边框、微蓝中性灰阶。
  - `ui-primitives/src/client/DisclosureRow.tsx` + `.module.css`：全站统一 `24px` 过程披露行（`16px` 图标位 + `6px` 间距 = `22px` 内容轴；折叠态悬停时图标平滑交叉淡入为向下箭头，无尾部箭头堆砌；静息 tertiary 灰、悬停仅切文字色至 secondary，无灰块闪烁）。
  - `ui-chat/src/client/chat/TurnProcessNodeView.tsx` + `.module.css`、`contract/turn-process.ts`：已完成轮次将最终回答之前的中间过程折叠在单行 `33px` 底细线切换条（`Worked for Xm Ys ⌄`）下；运行中/中止/失败轮次永远保持展开（`turnProcessAlwaysOpen`）。
  - `ui-chat/src/client/chat/ChatView.module.css`、`MessageItem.module.css`、`AssistantMarkdown.module.css`、`MessageIconActions.module.css`、`TurnNavigator.module.css`：严格三档垂直节奏（过程行间 `4px` / 助手正文边界 `12px` / 轮次与折叠头边界 `16px`）、右对齐用户气泡（最大约 `70%` 宽、纯平圆角）、非末轮操作栏静息隐藏悬停显现（`margin-left: -6px` 光学对齐）、单色极简左侧刻度线。
  - `ui-tool/src/client/tool/components/ToolRow.module.css`、`ToolCallTree.module.css`：`2px × 2px` 点状分隔符（替代粗竖线）、`22px` 缩进展开体与极细左引导线、文件引用虚线下划线。
  - `ui-deliverables/src/client/ChangedFiles.module.css`、`Deliverables.module.css`：清晰顶部栏 + 无彩色填充药丸的文件行（仅保留 `+N -M` 等宽数字语义色）+ 通栏静音底部展开条。
  - `ui-conversation/src/client/skeleton/InputBar.module.css`、`ConversationRoot.module.css`：纯平卡片输入壳、等径 `32px` 圆形 `+` 与扁平纯色发送按钮、`.dock` 遥测条贴附在输入卡**下方**、`36px` 顶部渐变遮罩避免滚动回底按钮冲突。
  - `ui-subagent/src/client/SubagentCatalog.module.css`、`ui-session-panel/src/client/SessionPanel.module.css`：高密度子代理目录行与清爽无重边右侧面板。
- **OpenCorvus 现有实现与架构契约审计**：
  - 核心组件：`packages/overlay/src/components/ChatBubble.tsx`、`CardParts.tsx`、`DelegatedContextDisclosure.tsx`、`SourceParts.tsx`、`ConversationTurnControl.tsx`、`ConversationArtifactSummary.tsx`、`ConversationTurnArtifactSummary.tsx`、`SubagentProgressGrid.tsx`、`SubagentConversationPanel.tsx`、`ChatComposer.tsx`、`FloatingStatusHud.tsx`、`ConversationAgentRail.tsx`。
  - 核心样式：`packages/overlay/src/styles/surfaces/chat-bubble.css`、`messages.css`、`conversation.css`、`composer.css`、`floating-status-hud.css`、`inspector.css`、`markdown.css`、`changes.css`。
  - 导航耦合确认：`packages/overlay/src/utils/conversation-source-navigation.ts` 依赖 `[data-message-ids]`、`[data-source-group-key][data-source-identities]` 与 `[data-tool-payload-identity]`；折叠轮次过程时必须暴露 `data-turn-process-key` 与包含的 ID 列表，使站内搜索和定位跳转自动展开目标轮次。
  - 现有测试检查：`packages/overlay/test/card-message-run.test.ts` 与 `subagent-session-rows.test.ts` 为纯数据投影测试，无 UI DOM 测试耦合。

### 4. 验收指标
1. 静态检查零失败：`check:architecture-index`、`check:css-tokens`、`check:i18n`、`typecheck`、`build` 与聚焦 `bun test`（含新增 `turn-process-fold.test.ts` 正向契约测试）。
2. 真实隔离服务（非 `14988`）+ Windows Node.js Playwright 有界面 2x 实拍视觉复核覆盖 Light / Dark、`en-US` / `zh-CN`、多轮编排任务、子代理台账与右侧成员面板、文件变更卡、底部输入与回底按钮：
   - 已完成多步轮次折叠为 DSH 风格 `Worked for Xm Ys ⌄` / `用时 X 分 Y 秒 ⌄` 细线头，一键可展开完整历史；
   - 工具行、来源行、上下文行统一 DSH `24px` 视觉语法（悬停图标切换箭头、`2px` 点分隔、无多余圆勾/边框药丸/尾部箭头）；
   - 文件变更卡零冗余免责段落（收进标题区无障碍 Tooltip）、零亮绿/亮蓝填充药丸、通栏底部分页展开；
   - 回底按钮与遥测条零碰撞（遥测条按 DSH `InputBar.dock` 归位至输入卡下方）；
   - 输入卡、用户气泡、代码块、摘要卡去除塑料高光斜边与渐变按钮，整体与 DSH 的冷静扁平桌面质感对齐。

---

## 问题根因分析与逐模块重构设计

### 1. 轮次级过程折叠（对标 DSH `TurnProcessNodeView`）
- **现状问题**：OpenCorvus 已将单次连续工具调用聚合为 `ExecutionOverview`，但一个已完成的多步编排/助手轮次仍会把 `orchestrator 1m 53s`、`Control context >`、`Read file`、`Source excerpt`、`Delegate team work` 全部平铺在最终回答之前，形成长串过程噪音墙。
- **方案设计**：
  - 新增纯投影模块 `packages/overlay/src/utils/turn-process-fold.ts`：
    - 输入：`displayRuns`、`status`、`terminalReason`、`hasMessageFailures`、`hasPendingInteraction`、`isUser`。
    - 规则（严格对齐 DSH `turnProcessAlwaysOpen`）：仅当非用户轮次处于正常终态（`status === "completed"`、非 `aborted`、无 `messageFailures`、无 pending 交互）、且最终可见块为叙述正文/产物/结构化回答、且其之前存在至少一个过程块（工具、来源、上下文或前置中间步骤）时，划分 `processGroups`（可折叠前缀）与 `answerGroups`（常显最终回答）。
    - 输出：`foldable`、`processGroups`、`answerGroups`、`toolCallCount`、`contextCount`、`stepCount`、`processMessageIDs`、`processSourceIdentities`、`foldKey`。
  - 在 `CardParts.tsx` 与 `ChatBubble.tsx` 接入：
    - 当 `foldable === true` 时，默认折叠 `processGroups`，在 `answerGroups` 上方渲染 DSH 风格 `.turn-process-toggle`（`height: 33px`、底细线 `border-bottom`、`--ui-font-reading` 或 `--ui-font-body`、静息 `--text-muted`、悬停 `--text-soft`、等宽数字时长、旋转 `180deg` 的 `14px` 箭头）。
    - 当该轮次展示 `TurnProcessHeader` 且为标准主角色（`orchestrator` / `assistant`，无错误/待输入徽章）时，避免上方重复渲染第二行 `orchestrator 1m 53s` 身份条；未触发折叠的普通主角色头部也精简为极轻的 `12px` 角色 + `2px` 点 + 时长行，去掉沉重图标。
    - 在 `conversation-source-navigation.ts` 中支持自动展开 `[data-turn-process-key]`，确保搜索与轨道定位可直达折叠内的任意真实消息/来源。

### 2. 统一 `24px` 过程披露行语法（对标 DSH `DisclosureRow` + `ToolRow` + `ContextInjectionRow`）
- **现状问题**：工具行带竖线分隔、完成后带圆勾、尾部带右箭头；来源行被包在灰底圆角边框盒里；三类过程行高度、间距、字号各不相同。
- **方案设计**：
  - `CardParts.tsx`（`ExecutionEventRun`）与 `DelegatedContextDisclosure.tsx` 统一采用 DSH `DisclosureRow` 交互结构：
    - `24px` 单行、`16px` 前置图标容器 + `6px` 间距（`22px` 内容左轴）、`--ui-font-body`（`13px`）常规字重、静息 `--text-muted`、悬停仅平滑切换为 `--text-soft`。
    - 折叠态悬停时，前置 `16px` 槽位内类别图标（`opacity: 1 -> 0`）与 `chevron-down`（`opacity: 0 -> 1`）交叉淡入；展开态显示 `chevron-up`；移除尾部多余箭头与已完成态灰色圆勾。
    - 计数/动作名/详情之间用 `2px × 2px` 圆点（`.msg-disclosure-dot`）分隔，取代竖线 `|`。
    - 展开内容统一沿 `22px` 左轴缩进，并附带 `1px` 极细左引导线与圆角平底容器。
  - `SourceParts.tsx` 轻量内联化：
    - 移除 `.msg-source-entry__row` 的灰底与边框，改为与 `DisclosureRow` 同轴对齐的 `24px` 静音行；文件名使用 DSH `.fileLink` 风格虚线下划线；`Source excerpt` 与复制按钮在桌面悬停/键盘聚焦时清晰显现，触控端常显。

### 3. 严谨三档垂直节奏与纯平材质（对标 DSH `ChatView` + `MessageItem` + `AssistantMarkdown`）
- 过程行之间：`4px`（`--ui-gap-xs`）；
- 助手正文与相邻过程行之间：`12px`（`--ui-gap-lg`）；
- 轮次边界与用户消息之间：`16px`（`--ui-gap-xl`）；
- 用户气泡收窄至最大 `70%`（上限 `560px`）、纯平 `--surface-inset` 填充、无高光斜边与强调色底染；
- 对话区气泡、代码块 `.md-code`、产物摘要卡、输入卡去除 `--surface-highlight-bevel` 与 `--surface-satin` 渐变，回归纯平层次。

### 4. 文件变更与产物交付卡（对标 DSH `ChangedFiles` + `Deliverables`）
- `ConversationArtifactSummary.tsx`：
  - 将原先平铺在正文中的 3 段说明文案（`loaded_changes_hint`、`recorded_changes_hint`、`total_counts_unavailable`）并入标题栏既有的无障碍 `info-circle` Tooltip（符合 `overlay-typography.md` 契约），消除 60px 噪音墙；
  - 卡片改为 DSH `ChangedFiles` 风格：扁平顶栏（`36px` 图标瓦片 + 标题 + 等宽 `+N -M` 统计 + 静音 `Review changes` 按钮）、无彩色背景药丸的文件行（状态仅作低调文本，仅 `+N/-M` 保留语义色）、通栏静音底部展开按钮（`Show N more items ⌄`）。
- `ConversationTurnArtifactSummary.tsx`：同步采用扁平双列交付卡片样式与静音底部展开条。

### 5. 轮次尾栏按近因渐显（对标 DSH `MessageIconActions`）
- `ConversationTurnControl.tsx` + `chat-bubble.css`：
  - 去除复制按钮与统计数据之间的硬竖线 `|`；图标左缘 `-6px` 光学对齐正文列；统计与时间降至 `--ui-font-secondary`（`12px`）并以 `2px` 静音圆点分隔。
  - 非末尾对话项的尾栏在支持悬停的设备上默认 `opacity: 0`，悬停或键盘聚焦时 `80ms` 淡入；最新一条（末尾项）保持柔和可见，彻底清除对话流中间漂浮的元数据碎片。

### 6. 子代理委派台账与右侧成员面板（对标 DSH `SubagentCatalog` + `SessionPanel`）
- `SubagentProgressGrid.tsx` + `conversation.css`：
  - 改为无重灰顶栏的极细边框台账；时长与状态间用 `2px` 圆点分隔。
  - 当批量委派包含 ≥4 个子代理且无运行中/出错项时，自动采用 DSH `SubagentCatalog` 风格的紧凑单行高密模式（状态图标 + 代理名 + `2px` 点 + 单行摘要 + 右侧等宽时长 + 箭头），将 6 个子代理的纵向占用压缩近一半，同时保持每个代理信息零折叠直达。
- `SubagentConversationPanel.tsx` + `inspector.css`：
  - 成员列表采用 DSH `SessionPanel` 内缩圆角悬停行样式（无满宽硬分隔线）；详情滚动区增加顶部呼吸间距，避免正文紧贴任务目标栏。

### 7. 输入栏与遥测停靠条归位（对标 DSH `InputBar` + `.dock`）
- `ChatComposer.tsx` + `composer.css` + `floating-status-hud.css` + `conversation.css`：
  - 将 `<FloatingStatusHud variant="composer" />` 从 `<form class="chat-input">` 上方移动至**正下方**（与 `FloatingStatusHud.tsx` 注释及 DSH `InputBar.tsx` `.dock` 完全一致），彻底根治回底按钮（`conversation-scroll-bottom`）与遥测栏重叠的缺陷。
  - 输入卡改用纯平表面、扁平纯色圆形主发送按钮（移除 3D 渐变与内白边）、等径 `32px` 圆形 `+` 附件按钮、`36px` 柔和顶部滚动渐变遮罩。
  - `.chat-composer-stack > .oc-feedback`（如模型未配置提示）采用 DSH `.notice` 紧凑横幅布局，大幅降低纵向侵占，同时保留完整标题、说明、详情披露与重试按钮。

### 8. 左侧导航刻度收敛（对标 DSH `TurnNavigator`）
- `.conversation-agent-rail__tick-line` 收敛为 `2px` 高、默认低调单色刻度，错误/运行态使用克制的混合色，避免左侧出现刺眼彩条。

---

## 影响面与验证清单

- **修改文件范围**：仅限 `packages/overlay/src/**`、`packages/overlay/test/turn-process-fold.test.ts` 与 `specs/**`；不触碰服务端、协议层或任何并行会话文件。
- **自动化验证**：
  - `bun test packages/overlay/test/turn-process-fold.test.ts packages/overlay/test/card-message-run.test.ts packages/overlay/test/subagent-session-rows.test.ts packages/overlay/test/i18n-catalog-contract.test.ts`
  - `bun run check:architecture-index`
  - `bun run --cwd packages/overlay check:css-tokens`
  - `bun run --cwd packages/overlay check:i18n`
  - `bun run --cwd packages/overlay typecheck`
  - `bun run --cwd packages/overlay build`
- **视觉实拍验收**：启动隔离 QA 服务（独立端口 + `scratch/v2-qa-home` 副本），使用 Node.js Playwright 有界面（`headless: false`）2x 实拍 Light / Dark、`en-US` / `zh-CN`、折叠/展开过程、子代理单行/双行台账、文件变更卡、右侧成员面板与底部输入栏，逐张人工查验后关闭隔离服务。
