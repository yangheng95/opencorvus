# 多 Agent 专家团详情模态框、收件箱、会话内查找与内联创建表单第十四轮深度对比改进方案（Corvus Satin Round 14）

> 日期：2026-12-11
> 状态：已完成（全套静态门禁、生产构建及 16 张改后浅/暗双主题可见窗口视觉验收全部通过）

## Recall

### 用户原始要求
- 持续排查多 Agent（智能体）面板与各类 UI（User Interface，用户界面）角落，并进行前后对比改进，整体坚持现代化、扁平、圆润、光滑、低资源消耗的类 Apple 风格（「Corvus Satin · 羽缎瓷感」）。
- 本轮指令：`继续排查多agent面板，各种角落，并进行比较的改进。`

### 验收指标与硬约束
- 禁止新增、修改或运行任何 UI 自动化测试；必须使用真实可见图形窗口（Windows Node.js Playwright，`headless: false`）截取改前 / 改后 **Porcelain Light** 与 **Obsidian Dark** 双主题真实截图并逐张视觉复核。
- 所有改动必须严格使用 Corvus Satin 规范令牌，零裸色、零 `backdrop-filter: blur(...)`、零双源样式。
- 全套静态门禁必须零错误通过：`bun run check:architecture-index`、`bun run --cwd packages/overlay check:css-tokens`、`bun run --cwd packages/overlay check:i18n`、`bun run --cwd packages/overlay typecheck`、`bun run --cwd packages/overlay build`。
- 完成后只提交本轮改动及精确单行索引更新，合并远端并自动 push 到 `origin/main`。

### 已读资料与全仓搜索证据
- 22 张 Round-14 BEFORE 双主题可见窗口截图（`1440×900 @2x`，隔离后端 `http://127.0.0.1:14798/ui`）：覆盖侧边栏 Mailbox 收件箱、Projects `+` 创建菜单、会话内查找弹窗（`Find in conversation`）、运行态本地目录菜单、Multica Import 提示框、定时任务创建表单（`Create scheduled automation`）、Mission Skill 详情页（`general`）、Squad Market 多 Agent 专家团详情模态框（8-Agent `Academic Paper Review`）、`+ Add MCP` 与 `+ Install Skill` 内联创建表单，以及 Release Notes 全部版本列表。
- 核心代码与样式调查：
  - `packages/overlay/src/components/settings/ExpertSquadMarketPanel.tsx`、`packages/overlay/src/styles/surfaces/settings.css`（`.expert-squad-market-preview__*`、`.mission-skill-detail*`、`.config-inline-form*`、`.release-notes-search-status`）
  - `packages/overlay/src/styles/surfaces/mailbox.css`（`.oc-feedback.mailbox-panel__load-feedback`）
  - `packages/overlay/src/styles/surfaces/cmdk.css`（`.conversation-search-*`）
  - `packages/overlay/src/styles/surfaces/automations.css`（`.automation-form-grid` 下拉与时区输入框边框）

---

## 本轮深度对比发现与改造矩阵（Before vs After 计划）

| # | 排查表面 / 角落 | BEFORE 实测现象与根因 | AFTER 改进目标（Corvus Satin） | 涉及文件 |
|---|-----------------|----------------------|-------------------------------|----------|
| 1 | **多 Agent `Squad Market -> Details` 专家团详情模态框** | 4 枚 KPI 统计瓦片（Agents / Tools / Skills / MCP）与 `When to use` 框使用极淡 `--divider-soft` 边框；`Agents` 标题与统计标签层级弱；子代理角色徽标（`delegated-worker` / `deep-research` / `fact-check`）缺少等宽字与描边。 | 为 KPI 瓦片与 `When to use` 框强化 `--border` 描边，将统计标签、`When to use` 与 `Agents` 升级为大写追踪眉标，为角色徽标赋予等宽字体与发丝描边。 | `packages/overlay/src/styles/surfaces/settings.css` |
| 2 | **侧边栏 `Mailbox` 异常提示卡** | 加载失败反馈卡在暗色下沿用偏浑浊的 `--bad-dim` 暗红底，且 `Retry` 按钮紧贴 `Details >` 缺少操作分隔线。 | 对齐 Side Chat 采用羽缎绯红微透底（`7%` `--bad` + `--surface-satin`）与顶部发丝分隔操作行，浅/暗双主题均通透克制。 | `packages/overlay/src/styles/surfaces/mailbox.css` |
| 3 | **会话内查找弹窗（`Find in conversation`）** | 弹窗顶栏分隔线极淡，底栏缺少顶部分隔线；命中卡片中参与者角色（`User`）与时间混排无徽标；高亮词缺少圆角内边距。 | 为顶栏补微透缎面底与 `--border` 底线，为底栏补 `--border` 顶线；为参与者角色赋予轻量发丝芯片，为命中高亮词增加小圆角与左右微留白。 | `packages/overlay/src/styles/surfaces/cmdk.css` |
| 4 | **`Mission Skills -> general` 详情页** | 顶部 `ORCHESTRATION SKILL` 为大写眉标，但下方 `Direct invocation` 为小写正文字重；`@mission("general")` 暗色边框偏弱；`> 14 required tools` 折叠触发器漂浮无框。 | 将节标题统一为大写追踪眉标，强化分区线与调用代码框至 `--border`，为 `> 14 required tools` 折叠按钮赋予缎面实体胶囊边框与内边距。 | `packages/overlay/src/styles/surfaces/settings.css` |
| 5 | **Settings 内联表单（`+ Add MCP` & `+ Install Skill`）** | `.config-inline-form` 中下拉控件边框与底栏 `[Cancel] [Add MCP / Install Skill]` 顶线使用极淡 `--divider-soft`，暗色下轮廓与按钮分区均偏模糊。 | 将 `.config-inline-form` 下拉控件静止边框与 `.dialog-actions` 顶部分隔线统一升级为清晰 `--border`。 | `packages/overlay/src/styles/surfaces/settings.css` |
| 6 | **定时任务创建表单（`Create scheduled automation`）** | `.automation-form-grid` 内下拉选择框与时区输入框静止边框使用 `--divider-soft`，暗色下与卡片底面对比度偏弱。 | 将下拉控件与时区输入框静止边框升级为清晰 `--border`，与聚焦态 `Name` 输入框形成一致材质层次。 | `packages/overlay/src/styles/surfaces/automations.css` |
| 7 | **`Release notes -> All versions` 版本列表** | `100 versions` 计数以普通灰字紧贴快捷键提示，视觉区分度弱。 | 将版本号计数升级为微凹发丝胶囊（`tabular-nums`）并垂直居中对齐整行状态栏。 | `packages/overlay/src/styles/surfaces/settings.css` |

---

## 实施与验收记录

- **静态检查与生产构建（全部零错误通过）**：
  - `bun run check:architecture-index` -> `architecture-index ok — 20 current documents indexed, every link live`
  - `bun run --cwd packages/overlay check:css-tokens` -> `CSS token entry graphs valid: 12168 references across 2 documents; 284 global tokens acyclic; 61 application stylesheets and 454 application TS/TSX files conform`
  - `bun run --cwd packages/overlay check:i18n` -> `check:i18n ok (2 locales, 3708 top-level keys)`
  - `bun run --cwd packages/overlay typecheck` -> `exit 0`
  - `bun run --cwd packages/overlay build` -> `vite build` + `check:renderer-surface` 全部通过（零裸色、零 `backdrop-filter: blur(...)`）
- **可见窗口双主题人工视觉复核（Windows Node.js Playwright `headless: false`，`1440×900 @2x`，Porcelain Light & Obsidian Dark，共逐张复核 16 张改后核心页面截图）**：
  - `01-mailbox-panel-{light,dark}`：侧边栏 Mailbox 加载失败提示卡在暗色与浅色下均转为通透羽缎绯红微透底与精致描边，`Details >` 与 `Retry` 之间发丝分隔清晰。
  - `03-conversation-find-{light,dark}`：`Find in conversation` 弹窗顶栏微透缎面底与 `--border` 底线、底栏 `--border` 顶线清晰利落，参与者角色（`User`）呈轻盈发丝胶囊，命中高亮词圆角留白协调。
  - `06-scheduled-create-form-{light,dark}`：`Create scheduled automation` 表单内 `Runs in` / `Repeats` / `Time zone` / `Model` / `Reasoning effort` 静止边框与聚焦态 `Name` 及日期时间控件在暗色下轮廓统一清晰。
  - `08-mission-skill-detail-{light,dark}`：`Mission Skills -> general` 详情页 `ORCHESTRATION SKILL` / `DIRECT INVOCATION` 大写眉标层级一致，`@mission("general")` 代码框与 `> 14 required tools` 全宽羽缎折叠胶囊边界明确。
  - `09-squad-market-details-{light,dark}`：`Academic Paper Review` 8-Agent 详情模态框 4 枚 KPI 瓦片（`AGENTS` / `TOOLS` / `SKILLS` / `MCP`）与 `WHEN TO USE` 卡片描边及眉标层次鲜明，`delegated-worker` / `deep-research` / `fact-check` 等宽发丝角色徽标精致统一。
  - `10-mcp-add-form-{light,dark}` & `11-skill-install-form-{light,dark}`：`+ Add MCP` 与 `+ Install Skill` 内联表单下拉控件静止边框与底栏 `.dialog-actions` 分隔线在浅/暗双主题下清晰克制。
  - `13-release-notes-all-versions-{light,dark}`：`100 versions` 微凹发丝胶囊与右侧键盘导航提示垂直居中对齐，阅读节奏清爽。
