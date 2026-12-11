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

- **聚焦正向单元测试**：`bun test packages/overlay/test/subagent-session-rows.test.ts packages/overlay/test/tool-payload-format.test.ts` — 13/13 用例、60 个断言全部通过（含新增 `subagentTaskHeadline` 与 `subagentLatestStatusLine` 正向契约测试）。
- **静态检查与生产构建**：
  - `bun run check:architecture-index`：通过（20 份当前架构文档索引有效）。
  - `bun run --cwd packages/overlay check:css-tokens`：通过（12066 处令牌引用、284 个全局令牌无环、61 份样式表与 455 份 TS/TSX 文件合规，零裸色、零 `backdrop-filter: blur(...)`）。
  - `bun run --cwd packages/overlay check:i18n`：通过（2 种语言、3709 个顶层键一致）。
  - `bun run --cwd packages/overlay typecheck`：通过（0 错误）。
  - `bun run --cwd packages/overlay build`：通过（`vite build` 与 `check:renderer-surface` 均通过）。
- **可见窗口双主题视觉复核**（Windows Node.js Playwright `headless: false`，隔离实例 `http://127.0.0.1:14815/ui`，中文 Porcelain Light & Obsidian Dark）：
  - 主时间流委派清单（`01-ledger-main-{light,dark}.png`）：4 个子代理（`architect` 已完成、`build` 运行中含实时命令与 3px 进度条、`explore` 已完成、`integrity` 错误含原始报错行）收拢进单一中性 Corvus Satin「委派任务（4）」清单，彻底消除蓝/黄/红整卡洗底、彩虹边框、2px 发光外环、彩色圆圈头像与彩色药丸；实际委派任务意图置顶呈现。
  - 右侧子代理列表与实时轨迹（`02-right-dock-inspector-light.png`、`03-right-dock-roster-light.png`、`01-ledger-main-dark.png`）：右侧列表改为 `1px` 分隔的高密度中性行，检视器切换下拉与轨迹头移除彩色头像圈与彩框药丸。
  - 左侧进度导轨与悬浮提示（`04-agent-rail-tooltip-{light,dark}.png`）：导轨取消彩虹多色横杠，仅运行中与错误项带克制语义点色，提示框去彩色圆头像与彩色药丸。
