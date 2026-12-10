# 多 Agent 面板与各角落深度排查及第四轮对比改进方案（Corvus Satin Round 4）

## Recall

### 用户原始要求
- 继续排查多 Agent 面板与 Overlay UI（User Interface，用户界面）的各类角落，并进行有据可依的对比改进（Before vs After）。

### 核心硬约束（遵循 `AGENTS.md`）
- 严禁新增、修改、更新或运行任何 UI 自动化测试；UI 验收必须基于真实隔离服务 + 可见 GUI（Graphical User Interface，图形用户界面）Chromium（Node.js 启动 Playwright，`headless: false`）逐页截图与人工视觉对比审查。
- 严格遵守 `packages/overlay` 语义设计 Token 门禁（`check:css-tokens`）、多语言门禁（`check:i18n`）、`typecheck` 与生产构建（`build`），保持全仓零实时 `backdrop-filter: blur(...)` 与零布局重排动画。
- 所有展示文案接入既有国际化键（`t(...)`），不硬编码单一语言；不改动无关并行任务修改的文件；同步更新 `specs/records/2026-12/README.md` 与 `specs/README.md`。

### 改造前（Before）实测取证与对比问题清单

基于隔离服务 `http://127.0.0.1:14795/ui` 可见窗口采集的 11 组多 Agent 与角落基线截图（`01-multiagent-cards-rail-disclosure` 至 `11-mission-board`）及源码审计，定位以下 **7 类具体视觉与交互体验短板**：

| # | 位置与组件 | 改造前（Before）实拍现象 | 根因定位 | 改造后（After）目标 |
| --- | --- | --- | --- | --- |
| 1 | **多 Agent 角色识别与阶段色**<br>`SubagentProgressGrid.tsx` / `SubagentConversationPanel.tsx` / `ConversationAgentRail.tsx` | `architect`、`build`、`visual-qa`、`integrity` 四个专家子代理全部回退为通用 `assistant` 星星图标和单一蓝色，缺乏角色辨识度 | `SubagentProgressGrid.tsx:104` 仅对 `record().stage` 调用 `normalizeAgentRole`，而子会话 `stage="assistant"` 时未回退解析 `record().agentID` | 统一通过 `subagentDisplayRole(record)` 优先取非 `assistant` 的 `stage`，否则解析 `agentID`，在卡片、右侧列表、左侧跳轨三处同步呈现专属角色头像与阶段色 |
| 2 | **对话流多 Agent 进度卡片**<br>`SubagentProgressGrid.tsx` + `conversation.css` | 卡片头部仅有 `[头像+名称]` 和 `[Open ↗]`，缺失实时状态徽章；右侧已打开的子代理在左侧对话流中无选中高亮；运行中工具行（`data-status="running"`）与已完成灰行无法一眼区分 | 头部未渲染状态胶囊；未透传当前右侧激活 `activeSessionID`；CSS 仅对 `data-kind="error"` 着色 | 头部新增语义色状态胶囊（`running` 钴蓝 / `completed` 翠绿 / `error` 绯红 / `pending` & `idle` 琥珀 / `skipped` 中性）；当前在右侧停靠栏打开的卡片高亮选中态；运行中工具行图标与标签高亮 |
| 3 | **委派上下文展开块（`Input message`）**<br>`DelegatedContextDisclosure.tsx` + `messages.css` | 展开后的委派任务提示词仅靠左侧 1px 灰线裸浮在卡片内，上下留白松散、缺少表面层级；触发按钮无悬停底色 | `messages.css:1734-1789` 对 `.msg-delegated-context__body` 仅设 `border-left`，无内嵌圆角底色与边框 | 升级为 `var(--surface-inset)` 羽缎内嵌圆角卡片（`--oc-radius-soft` + `--divider-soft` 边框），触发器增加轻柔圆角悬停洗色 |
| 4 | **右侧停靠栏多 Agent 面板**<br>`SubagentConversationPanel.tsx` + `inspector.css` | `All agents (N)` 列表行无角色头像，且所有状态徽章（Running/Completed/Error/Unobserved）均为统一死灰；选中代理顶栏下拉框无角色头像与实时状态点 | `inspector.css:2225-2234` 未按 `data-status` 分化语义色；列表行与下拉项未挂载 `<Avatar />` | 列表行呈现 `[角色头像] [代理名] [语义状态胶囊]`；顶栏下拉选择器内置角色头像与状态点，返回按钮柔和化 |
| 5 | **左侧多 Agent 跳轨与悬浮卡片**<br>`ConversationAgentRail.tsx` + `conversation.css` | 悬浮提示卡缺少 1px 描边且状态胶囊全灰无色；已完成（`completed`）横线与未观测灰线同色 | `conversation.css:648-695, 753-763` 缺少 tooltip `border`、`data-status` 胶囊语义色与 `completed`/`pending` 刻度色 | 提示卡补齐 `1px solid var(--border)` + 语义色状态胶囊；左侧跳轨刻度按 `running` / `completed` / `error` / `pending` 分色，成为真正的微型进度缩略轨 |
| 6 | **右侧停靠栏多标签关闭钮几何**<br>`workspace.css` | 选中标签（如 `Side chat`）的 `×` 关闭钮以 `28×28` 紧贴 `top: 0; right: 2px`，视觉上挤压选中边框；未选中标签 `×` 偏远 | `workspace.css:1043-1066` 将关闭钮设为与整条标签等高，未留同心内缩边距 | 将 `.right-dock-tab__close` 收缩为垂直居中的 `20×20` 圆形微按钮（`right: 5px`），与标签外框保持严格 `4px` 同心留白 |
| 7 | **全仓角落视觉统一**<br>`mailbox.css` / `card.css` / `side-chat.css` / `segmented-control.css` | 1）邮箱空态图标盒因 `36px + 18px` 半径退化为纯圆，与 Review/Side chat/Missions 的 `44×44` 圆角方砖不一致；2）嵌套卡片（`.card:not([data-depth="0"])`）与侧聊引用块（`.quotation-chip blockquote`）残留 `border-left: 2px; border-radius: 0` 尖角竖条；3）分段控件（Mission Board `[List\|Board]` 等）使用较重内阴影而非羽缎细边 | 各文件沿用历史样式规则 | 1）统一邮箱空态为 `44×44` + `--oc-radius-medium` 瓷感方砖；2）嵌套卡片与侧聊引用竖标改为圆头 `::before` 胶囊竖条；3）分段控件升级为 `--surface-inset` + 1px `--border` + 悬浮 `--shadow-pill` 滑块 |

---

## 验证计划

1. 运行 `bun run --cwd packages/overlay check:css-tokens`、`check:i18n`、`typecheck`、`build` 确保零错误、零原始色值、零 `backdrop-filter: blur(...)`。
2. 在隔离服务 `http://127.0.0.1:14795/ui` 中注入真实 `agent.execution.lifecycle` 多状态记录（`completed` / `running` / `skipped` / `error`），通过 Node.js Playwright 启动可见 Chromium 窗口（`headless: false`）在 **Porcelain Light** 与 **Obsidian Dark** 双主题下采集全套「改造后（After）」截图。
3. 逐张对照 Before vs After 截图进行人工视觉审查，如发现任何对齐、对比度或间距瑕疵立即修补并重截复验。
4. 仅暂存本轮任务改动文件并提交、合并上游后推送至 `origin/main`。

---

## 实测验收结果（After）

- **静态与逻辑检查**：
  - `bun run --cwd packages/overlay check:css-tokens` 通过（11,480 处令牌引用、61 份样式表与 453 份 TS/TSX 全部符合设计语言约束，零原始色值与零 `backdrop-filter: blur(...)`）。
  - `bun run --cwd packages/overlay check:i18n` 通过（2 个语言包，3,705 个顶层键）。
  - `bun run --cwd packages/overlay typecheck` 与 `bun run --cwd packages/overlay build`（含 `check:renderer-surface`）通过。
  - `bun test packages/overlay/test/subagent-session-rows.test.ts` 通过（3 pass / 0 fail，覆盖 `subagentDisplayRole` 专家角色解析契约）。
- **可见 GUI 双主题实拍复核（Porcelain Light + Obsidian Dark）**：
  - 隔离服务 `http://127.0.0.1:14795/ui` 与 `http://127.0.0.1:14796/ui` 经 Node.js Playwright 可见 Chromium 窗口（`headless: false`）采集改造前后 24+ 组高分截图并人工逐张复核。
  - 已视觉确认：`architect`（Completed 翠绿）/ `build`（Running 钴蓝 + 活跃高亮 + 运行中工具行底色强调）/ `visual-qa`（Idle 琥珀）/ `integrity`（Error 绯红）四类专家头像与状态胶囊在卡片、右侧列表、下拉选择器、转录标题及左侧跳轨全链路一致；`Input message` 展开体呈现羽缎圆角内嵌面；右侧停靠栏多标签 `×` 同心留白精准；邮箱空态方砖（`44×44` / `--oc-radius-medium`）与任务看板分段控件双主题一致。
  - 视觉复核中额外发现并即时修补 1 处细节：`SelectControl` 顶栏触发器内的 `20×20` 紧凑头像与实时状态点同时存在脉冲外环略显拥挤，已移除紧凑下拉触发头像的冗余外环并重新构建复验通过。
