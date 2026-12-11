# 调度器与子 Agent 卡片去彩虹化与专业委派清单重构方案

> 日期：2026-12-11
> 状态：已完成（严格控域仅改造调度器与子 Agent 卡片、右侧列表及左侧导轨，保留现有 Corvus Satin 全局视觉；单元测试、全套静态门禁、生产构建与双主题可见窗口实测全部通过）

## Recall

### 用户原始要求
1. 诊断反馈：`现在的调度器和子agent卡片看起来非常的childish，不像是一个专业化的工作台，为什么？结合调查回答，看看codex怎么设计的？`（附 Codex 实机截图）。
2. 设计确认：`给我一个专业工作台的设计稿`。
3. 色彩纪律：`我不想看到大片的五颜六色，颜色只允许用在克制的按钮，状态，文字等小区域`。
4. 精准控域（附子 Agent 卡片现状截图）：**`当前版本只有这里看起来不满，不要矫枉过正`**。

### 验收指标与硬约束
- **严格不矫枉过正**：完整保留现有 Corvus Satin 的全局主题色板（`dark.css` / `light.css`）、全局圆角梯队（`design-language.css`）、侧边栏、输入框、用户气泡、工具聚合条、任务看板与设置表面，不做无关的整站风格翻新。
- **精准消除调度器与子 Agent 区域的大片五颜六色与低龄感**：
  - 主时间流 `SubagentProgressGrid`：移除 22 色彩虹边框、整卡彩底洗色（蓝/黄/红背景）、`2px` 彩色发光外环、彩色圆圈卡通头像、彩色状态药丸、`Open ↗` 药丸按钮与隐藏任务的 `↳ Input message >`；收拢为与 Corvus Satin 融合的单一中性「委派任务清单」，首行展示「状态微点/小图标 + 单色等宽角色标签 + 实际委派任务意图标题 + 克制纯文字状态 + `↗` 入口」，次行仅按需展示 1 行实时命令/报错/结论摘要。
  - 右侧 `SubagentConversationPanel`：列表与选择器移除彩色圆圈头像、彩框圆角大卡与彩色状态药丸，改为 `1px` 分隔的高密度中性索引行（含角色标签、委派任务意图与纯文字状态）。
  - 嵌套子代理与调度器头像（`chat-bubble.css` / `card.css`）：22 个 `--card-stage-*` 彩虹角色色轨收敛为中性灰；移除 `.chat-avatar` 圆形底圈与运行态发光外环；移除嵌套子代理卡片的 `3px` 粗彩条与四色 `.card__stat` 彩底，进度条去渐变色。
  - 左侧进度导轨（`ConversationAgentRail`）：取消彩虹多色刻度，改为中性细刻度，仅运行中（`--accent`）与错误（`--bad`）保留克制语义点色；tooltip 同步去彩色圆头像与彩色药丸背景。
- **契约与测试要求**：
  - `subagentTaskHeadline` 与 `subagentLatestStatusLine` 纯逻辑补齐聚焦正向单元测试；禁止新增或运行 UI（User Interface，用户界面）自动化测试。
  - 全套静态检查（`check:architecture-index`、`check:css-tokens`、`check:i18n`、`typecheck`）与生产构建通过。
  - 通过 Windows Node.js Playwright 可见窗口（`headless: false`）在 Light & Dark 双主题下人工复核截图（覆盖主时间流委派清单、右侧子代理列表、子代理轨迹检视器与左侧导轨提示框）。

---

## 改造清单

1. **纯数据投影与测试**（`packages/overlay/src/utils/subagent-presentation.ts`、`packages/overlay/test/subagent-session-rows.test.ts`）：
   - 新增 `subagentTaskHeadline(record)`：从 `inputPreview` 提取去除 Markdown 噪音后的首行实际任务意图，彻底替代被隐藏在 `Input message >` 后的体验。
   - 新增 `subagentLatestStatusLine(events, status, formatEditedFiles)`：错误态优先展示原始报错，运行态优先展示当前工具命令，完成态展示凝练结论摘要。
2. **主时间流紧凑委派清单**（`packages/overlay/src/components/SubagentProgressGrid.tsx`、`packages/overlay/src/styles/surfaces/conversation.css`、`zh-CN.json` / `en-US.json`）：
   - 复用 Corvus Satin 中性容器材质（`--surface-satin` + `1px` `--border`），去掉一切卡片级彩色洗底、彩虹边框、发光外环与彩色药丸；色彩严格限定于 `6px` 状态点、12px 完成/失败微图标与状态/报错文字。
3. **右侧子代理索引与检视器**（`packages/overlay/src/components/SubagentConversationPanel.tsx`、`packages/overlay/src/styles/surfaces/inspector.css`）：
   - 列表降噪为高密度中性单行索引，呈现角色标签、任务意图与纯文字状态；清除彩色头像圈与彩色药丸。
4. **调度器头像、嵌套子代理与通用卡片色轨收敛**（`packages/overlay/src/styles/surfaces/card.css`、`packages/overlay/src/styles/surfaces/chat-bubble.css`）：
   - 22 个 `--card-stage-*` 统一收敛为中性灰，保留用户气泡与全局 Corvus Satin 外观不变。

---

## 实施与验收记录

### 第一轮（v1：去彩虹化与基础单色清单）
- **聚焦正向单元测试**：`bun test packages/overlay/test/subagent-session-rows.test.ts packages/overlay/test/tool-payload-format.test.ts` — 13/13 用例、60 个断言全部通过。
- **静态检查与生产构建**：`check:architecture-index`、`check:css-tokens`、`check:i18n`、`typecheck`、`build` 全部通过。

---

## 第二轮（v2：引入线上开源设计 Skill 的真机截图审美复盘与 F1–F7 全面精修）

### 采用的线上开源设计 Skill（按需复用，不污染仓库源码）
1. **`pbakaus/impeccable` (v4.13.8)**：`critique`（Nielsen 10 启发式 + 认知负荷 + 角色红旗）、`mode-operate` / `operate`（Operate 工作台模式）、`craft-floor`（工艺底线与禁用项，如禁用圆角卡片单侧色条、禁用把等宽字体当作技术装饰戏服）、`clarify`、`layout`、`distill`、`quieter`、`polish`，并运行了 `impeccable detect` 源码扫描器。
2. **`vercel-labs/agent-skills` (`web-design-guidelines` v1.1.0)**：语义化交互元素（禁止 `<article onClick>` 嵌套按钮）、键盘可达性、排版省略号 `…`、等宽数字 `tabular-nums`、`prefers-reduced-motion`。
3. **`emilkowalski/skills` (`emil-design-eng` + `apple-design`)**：克制快速动效（120–200ms `cubic-bezier(0.23, 1, 0.32, 1)`）、`:active` 按压反馈、`transform`/`opacity` 合成层属性、明确过渡属性清单。

### 真机截图审计发现（基于 `http://127.0.0.1:14988/ui/` 3 个真实任务双主题 2x 截图与实时 DOM 测量）
- **F1（P1 · Clarify / H2 贴近真实世界）**：`subagentTaskHeadline()` 盲取 `inputPreview.text` 首行，将后端 4 类委派模板头（`Incremental continuation`、`Delegation`、`Complete the following delegated instruction...`）当作主标题；`tool.ts` 未映射 `process` 工具导致暴露原始句柄 `process · Output bg_mxihxblr_80329b`。
- **F2（P1 · Layout / Craft Floor）**：单行塞入 5 个异构元素，将 18–26 字符的真实代理名装在 `140px` 灰底边框等宽药丸中（违反 `craft-floor`「禁止将等宽字体作为技术戏服」），导致 `research-studio-an...`、`universal-b... · gUgU`、`requirement-engine...`、`implementation-eng...`、`system-integrity-r...` 100% 截断且标题列锯齿错位。
- **F3（P1 · Clarify / Distill / H1 状态可见性）**：清单表头计数遗漏 `skipped`（`Stopped`）与 `pending/idle`，出现 `Delegated agents (3)` 与 `2 Completed` 账目不平；单代理缺少表头呈孤立浮框；容器沿用厚重 `--shadow` + 白色顶斜边 + `14px` 大圆角；全列表缺少实时/最终耗时（`AgentActivityRecord` 已有 `startedAt` / `completedAt`）。
- **F4（P1 · Distill / Clarify / H6 识别优于回忆）**：右侧子代理列表 8/9 行因缺少 `inputPreview` 回退而无摘要，且角色名被灰框药丸包裹；单代理仍展示冗余 `← All agents (1)` + 单项下拉；检视器缺少委派目标与待办摘要条。
- **F5（P1 · Distill / Quieter / H8 极简美学）**：主时间流与子代理轨迹同屏混用两套折叠语法——`Delegated message >` / `Control context >` 为无框静默行，而下方紧邻的 `.msg-work-details` 工具行与 `.msg-source-entry__row` 引用条是 `30px` 高灰底带框粗胶囊（含等宽动作名），连续堆叠 8–12 条形成视觉噪声墙；`Control context >` 视觉权重偏高打断正文阅读。
- **F6（P2 · Vercel Web Interface Guidelines / Emil Craft）**：`SubagentProgressCard` 使用 `<article onClick>` 并在内部嵌套 `<Button>`，缺少语义化整行 `<button>`、键盘触发与 `:active` 微按压反馈；截断省略号使用 ASCII `...` 而非排版省略号 `…`。
- **F7（P2 · Polish）**：严格遵循 `impeccable/craft-floor`（不在圆角容器加单侧色条）、统一窄栏右侧轨迹内工具行与主时间流静默行内展开语法，全链路覆盖 Light / Dark 与中英双语。

### v2 执行顺序（严格遵循 Impeccable `clarify → layout → distill + quieter → polish`）
1. **Clarify（数据与文案清晰度）**：
   - `packages/overlay/src/utils/subagent-presentation.ts`：
     - `subagentTaskHeadline()` 按后端规范结构化解析 `## Current guidance` → `## Delegated instruction` → `# Why this was dispatched` → `# Request`，跳过模板头/围栏/元数据项；截断统一采用排版省略号 `…`。
     - 新增 `subagentRowPresentation()` 单一投影源（主清单与右侧列表共用）：完成/停止态优先呈现精炼最终结论并回退至解析后委派意图；运行/等待态展示委派意图与次行实时活动；错误态展示委派意图与原始报错行。
     - 新增 `subagentElapsedDurationMs()` 与 `summarizeSubagentStatuses()`（平账统计 `running`、`pending`、`completed`、`error`、`skipped`）。
   - `packages/overlay/src/utils/tool.ts`、`en-US.json`、`zh-CN.json`：登记 `process` 工具（`terminal` 图标、`Background process` / `后台进程`），优先展示 `snapshot.description || snapshot.command` 及清晰本地化动作，消除 `bg_...` 原始句柄。
2. **Layout + Distill（双行架构化委派清单与右侧检视器）**：
   - `SubagentProgressGrid.tsx`、`SubagentSessionIdentity.tsx`、`conversation.css`：扁平 `1px` 细边无阴影容器（`--oc-radius-soft`）、始终显示柔和底色表头（全状态平账 + 多代理可一键折叠）、整行语义化 `<button>` 双行网格（首行 `16px` 状态标 + 完整无框无截断代理名 + 仅重复时附淡等宽后缀 + 右侧 `tabular-nums` 耗时/状态/悬停微显 `›`；次行与名称左齐贯通全宽；选中态采用克制整行浅底色而非违规单侧色条）。
   - `SubagentConversationPanel.tsx`、`inspector.css`：右侧列表去灰框药丸、共享 `subagentRowPresentation()` 完整摘要、耗时与表头完整计数；单代理自动收敛为清爽身份栏；检视器顶部新增可展开的精简「委派目标 / 待办」摘要条。
3. **Distill + Quieter（主时间流与子代理轨迹工具行、引用条与上下文行降噪）**：
   - `messages.css`：将 `.msg-work-details > [data-ui="work-details-toggle"]` 统一为 Codex / Operate 风格的无框静默行内展开行（`24px`、动作名采用无衬线常规中粗字体、悬停微显 `--hover-wash`、仅运行中 `data-active="true"` 保留克制钴蓝浅底提示）；`.msg-source-entry__row` 同步降噪为轻量内联引用条；`.msg-delegated-context` 收紧行高与静默透明度（保留全部真实消息不隐藏）。
4. **Polish（动效、无障碍与实机双主题复审）**：
   - 补齐聚焦正向单元测试、全套静态检查（`check:architecture-index`、`check:css-tokens`、`check:i18n`、`typecheck`、`build`），并在隔离/实时实例上用 Node.js Playwright 可见窗口复核 Light / Dark 双主题 2x 截图与实时 DOM 测量。

### v2 验收证据
- **聚焦正向单元测试**：`bun test packages/overlay/test/subagent-session-rows.test.ts packages/overlay/test/tool-path.test.ts packages/overlay/test/tool-payload-format.test.ts packages/overlay/test/tool-update-composition.test.ts` — **74 pass / 0 fail / 207 expect() calls**（覆盖 4 类后端委派模板提取、`subagentRowPresentation`、`subagentElapsedDurationMs`、`summarizeSubagentStatuses`、`process` 工具快照描述）。
- **静态检查与构建**：
  - `bun run check:architecture-index`：通过（20 份当前文档）。
  - `bun run --cwd packages/overlay check:css-tokens`：通过（12244 处令牌引用、284 个全局令牌无环）。
  - `bun run --cwd packages/overlay check:i18n`：通过（2 种语言、3732 个顶层键一致）。
  - `bun run --cwd packages/overlay typecheck`：通过（0 错误）。
  - `bun run --cwd packages/overlay build`：通过（`main-MyHGA7If.js` 与 `check:renderer-surface` 均通过）。
  - `pbakaus/impeccable` `detect --json`（扫描 5 份改动组件与样式）：`[]`（exit 0）。
- **真实生产任务数据双主题双语可见窗口复核**（Windows Node.js Playwright `headless: false`，隔离实例 `127.0.0.1:14899` 挂载 `cases-renovation-v2` 真实只读数据库快照，覆盖 EN/ZH Light & Dark 共 9 张 2x 截图）：
  - 截断角色名数：`100%`（6/6）降至 **`0`**（0/14 全部完整显示）。
  - 摘要列左边界 X 坐标：完全垂直对齐（单轴 `506px` / `321px`）。
  - 右侧列表空白摘要行：`8/9` 降至 **`0/9`**（全部 9 行统一 `57px` 高度，含真实耗时与结论摘要）。
  - 表头计数：`Delegated agents (3)` 准确平衡显示 `2 Completed · 1 Stopped`，`全部成员（9）` 准确显示 `8 已完成 · 1 已停止`。
  - 主时间流工具折叠行、文件引用条与 `Control context` 已降噪为 `24px` 无框静默行内展开行，与正文融为一体。
