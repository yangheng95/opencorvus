# 多 Agent 角落与工作台次级表面第六轮深度对比改进方案（Corvus Satin Round 6）

## Recall

- **用户原始要求**：`"继续排查多agent面板，各种角落，并进行比较的改进。"`（继 Round 4 `f9cc5232f` 与 Round 5 `321acc210` 之后的第六轮深度对比排查）
- **核心目标与验收指标**：
  1. 以隔离服务（`http://127.0.0.1:14798`）与可见图形界面（Graphical User Interface，GUI）Chromium（Node.js Playwright `headless: false`）在 **Porcelain Light** 与 **Obsidian Dark** 双主题下全量覆盖尚未审计的 19+ 多 Agent 与工作台角落界面（Project Runtime Popover、Composer Model Selector、FileEditorPane、Squad Market、Installed Expert Squads、Mission Skills、Chat/Work Skills、Memory & Context、Channel、Network、Archive、About、Create Scheduled Automation、Providers Expanded Config）。
  2. 定位真实视觉与代码根因，不保留旧路径或双源实现，严格遵守令牌约束（零硬编码颜色、零 `backdrop-filter: blur`、零字面像素间距违规）。
  3. 全部改动通过 `check:architecture-index`、`check:css-tokens`、`check:i18n`、`typecheck`、`build`（含 `check:renderer-surface`），并重新重启隔离服务捕获 Light/Dark AFTER 截图逐张人工复核，最终仅提交本轮文件并自动合并推送到 `origin/main`。
- **硬约束**：
  - 绝不触碰并行修改的 `packages/overlay/src/styles/surfaces/markdown.css` 及其他无关脏文件。
  - 严禁新增、修改或运行 UI（User Interface，用户界面）自动化测试；视觉验收仅以可见 GUI 真实页面截图与人工复核为准。
  - 禁止 `--no-verify` 或粗暴 git 回退。
- **已读资料与全仓搜索结果**：
  - 已完整审阅 `scratch/audit-r9-before/` 下 Light & Dark BEFORE 截图（`01`–`20`）。
  - 全仓检索 `stageAccent` 证实：`ChatBubble`、`ConversationAgentRail`、`SubagentConversationPanel`、`SubagentProgressGrid` 均已切至 `subagentDisplayRole(record)` + `stageAccent(...)`，仅剩 `TaskDirBar.tsx:1794` 仍直接传 `record.stage` 且缺少 `--card-stage` 令牌。
  - 已核查源码：`TaskDirBar.tsx`、`conversation.css`、`ComposerModelSelector.tsx`、`composer.css`、`FileEditorPane.tsx`、`workspace.css`、`ExpertSquadMarketPanel.tsx`、`settings.css`、`automations.css`、`feedback.css`、`card-color.ts`、`card.css`。

---

## 本轮七项核心 Before vs After 对比改进

| # | 目标区域 | BEFORE 真实实证缺陷（Light & Dark 截图 + 源码根因） | AFTER 改进方案（单一事实源） |
| --- | --- | --- | --- |
| 1 | **顶部 Project Runtime Popover · Subagents 区块**（`TaskDirBar.tsx` + `conversation.css`） | 4 个并发专家 Agent（`architect` / `build` / `visual-qa` / `integrity`）渲染为 **4 个完全相同的默认星标（✨）**，16×16 尺寸叠加 `--chat-avatar-ring-outset: 0px` 导致运行环压在图标笔画上；下方摘要按钮（`2 working 2 done`）无背景、无边框、无悬停态、无右向箭头，信息层级平淡。根因：`TaskDirBar.tsx:1794` 未复用 `subagentDisplayRole(record)` 与 `stageAccent(...)`。 | 复用 `subagentDisplayRole(record)` + `stageAccent(role)`，每个头像以 `22×22` 角色色调微底圆徽呈现并留出运行环呼吸间隙；将 `.project-runtime-subagent-summary` 升级为 Corvus Satin 交互摘要卡片（`--surface-inset` 表面 + 细描边 + 悬停抬升 + 钴蓝运行计数 `--accent-fg` + 右对齐 `chevron` 指示箭头）。 |
| 2 | **Composer 模型选择弹层**（`ComposerModelSelector.tsx` + `composer.css`） | 顶部 `.model-selector-search` 中键盘提示文字（`↑↓ Enter results · Enter Select model`）紧贴搜索框聚焦蓝晕（0px 间距）；底部 `Configure Provider…` 按钮使用 `margin-top` + 透明背景，导致滚动列表项（`Kimi-K2-Instruct`）在按钮正上方被水平截断且缺乏清晰底栏分割线与操作导向。 | 为 `.model-selector-search` 增加 `display: grid; gap: var(--ui-gap-sm)` 消除蓝晕碰撞；`.model-selector-popover-body` 启用 `flex: 1 1 auto; min-height: 0`；移除 `margin-top` 并将 `.composer-model-configure-provider` 升级为固定底部动作栏（`--surface-inset` 表面 + `border-top: var(--oc-border-width) solid var(--border)` + 悬停 `--surface-strong` + 右侧 `chevron` 图标）。 |
| 3 | **右侧停靠栏 FileEditorPane 顶栏**（`workspace.css`） | 打开文件（如 `package.json`）后顶栏被硬折为 **3 行锯齿堆叠**：第 1 行文件名与复制按钮、第 2 行右对齐的 `Save` + 6 个图标（左半完全留空）、第 3 行孤零零的 `No unsaved changes`，浪费约 36px 纵向代码阅读空间。 | 在 `workspace.css` 中以 CSS Grid 收敛为 **2 行 Xcode 级紧凑顶栏**：第 1 行左侧文件标题与复制按钮、右侧内联状态（仅存在长路径时自动独占整行）；第 2 行为通栏操作条，`Save` 按钮左置对齐，辅助图标组右置并统一悬停圆角，释放代码编辑区视口。 |
| 4 | **三大 Multi-Agent 资源筛选栏统一**（`settings.css`） | `Squad Market`（`All / Code / Work`）、`Installed Expert Squads`（`All / Active / Packages / Built-in`）与 `Mission Skills`（`All / Built-in / Project / User global`）三处筛选按钮均仅在选中项绘制小圆圈，其余未选项裸露飘在空白画布上，缺乏容器边界与控件一体感；且 `.expert-squad-filter-chip.oc-button` 存在重复声明。 | 将 `.mission-skill-filters`、`.expert-squad-market-filters` 与 `.expert-squad-filter-list` 统一为共享 Corvus Satin 凹槽分段轨道（`--surface-inset` 底轨 + 细描边 + 胶囊圆角），选中项使用 `--surface-strong` 浮起胶囊 + 微阴影，未选项在轨道内提供柔和悬停态；删除重复 CSS 规则。 |
| 5 | **Squad Market 卡片徽章可扫视性**（`ExpertSquadMarketPanel.tsx` + `settings.css`） | 市场列表按字母排序，首屏 6 张专家团卡片全部显示 **6 个完全一样的灰蓝色 `A` 方块**（`Academic Paper Review`、`Actuarial Reserving` 等），扫视辨识度低。 | 新增纯函数 `squadMonogram(entry)`（提取有意义双字母首拼，如 `AP` / `AR` / `AM` / `AF` / `AI` / `AT`）并基于 `entry.id` 稳定映射到现有主题自适应舞台色令牌（`--card-stage-architect`、`--card-stage-build`、`--card-stage-visual-qa`、`--card-stage-deep-research`、`--card-stage-frontend-design`、`--card-stage-planner`），零硬编码色值且已安装态继续突出绿色完成态。 |
| 6 | **定时任务创建表单材质统一**（`automations.css`） | `Create scheduled automation` 表单卡片内 8 个字段出现 **3 种割裂底色棋盘格**：`Time zone` 硬编码 `--surface-strong` 纯白、下拉框为白底加阴影、而 `Start date / Time / Prompt` 为冷灰 `--surface-inset`。 | 统一 `.automation-time-zone-input` 与 `.automation-form-grid` 内 `.oc-select-trigger` / `.oc-combobox-control` 的静息表面为 `--surface-inset` + `--divider-soft` 细描边，悬停与聚焦时平滑过渡至 `--surface-strong` + 主题焦点环，使表单内所有控件材质完全一致。 |
| 7 | **About 桌面更新横幅与 Providers 展开抽屉微调**（`feedback.css` + `settings.css`） | `About` 页面中默认中性 `<Feedback>` 使用 `color-mix(--text-muted 24%, --divider-soft)` 边框，在浅色主题下明显比周围卡片深重生硬；`Providers` 点击 `Configure` 展开 `API Key` 区域时上下内边距局促且缺少头部与输入框之间的细分割线。 | 中性 `.oc-feedback` 边框统一为 `--border`（保留 `info/success/warning/error` 语义着色边框）；为展开态 `.provider-catalog-row:has(.provider-row-key)` 增强舒适内边距、`--surface-inset` 背景与顶部分割线，提升展开配置的可读性与呼吸感。 |

---

## 验证计划与实证结果

- **静态检查与构建（全部通过，exit 0）**：
  - `bun run check:architecture-index` → `architecture-index ok — 20 current documents indexed, every link live`
  - `bun run --cwd packages/overlay check:css-tokens` → `CSS token entry graphs valid: 11694 references across 2 documents; 284 global tokens have an acyclic dependency graph; 61 application stylesheets and 453 application TS/TSX files conform to the bounded design-language roles`
  - `bun run --cwd packages/overlay check:i18n` → `check:i18n ok (2 locales, 3706 top-level keys)`
  - `bun run --cwd packages/overlay typecheck` → `tsc --noEmit` 0 errors
  - `bun run --cwd packages/overlay build` → Vite 生产构建完成 + `renderer public surface check passed (1 assignment, 1 declared global)`
- **真实视觉对比验证（可见 GUI Chromium `headless: false`，Porcelain Light & Obsidian Dark 双主题全量人工读图确认）**：
  - 重启隔离服务 `http://127.0.0.1:14798` 加载新构建 `dist-vite`，完整复拍并逐张核验 9 组关键界面在浅色与深色下的 AFTER 实景截图（`01-project-runtime-popover`、`03-composer-model-popover`、`07-file-editor-pane`、`08-installed-squads-populated`、`09-squad-market-populated`、`12-settings-mission-skills`、`18-settings-about`、`19-new-automation-form`、`20-provider-configure-detail`）：
    1. Project Runtime Popover 中 4 个并发专家 Agent 正确呈现各自角色图标与舞台微底色（`architect` / `build` / `visual-qa` / `integrity`），运行环与笔画零重叠，外层升级为可交互摘要卡并具备钴蓝运行计数与右向箭头。
    2. Composer 模型选择器搜索提示与聚焦蓝晕间距自然，底部 `Configure Provider…` 具备清晰顶部分割线、凹槽底色与右向箭头。
    3. FileEditorPane 顶栏收敛为两行紧凑布局，释放代码阅读高度，`Save` 左置与右侧辅助图标组层次分明。
    4. `Squad Market`、`Installed Expert Squads`、`Mission Skills` 三处筛选栏完全统一为 Corvus Satin 凹槽胶囊分段轨。
    5. `Squad Market` 卡片升级为可扫视的双字母缩写与稳定舞台色徽章，彻底消除满屏同色 `A` 方块单调感。
    6. `Create scheduled automation` 表单内所有输入框、日期/时间选择器、下拉框与提示词文本域统一为一致材质表面。
    7. `About` 中性更新提示横幅边框柔和协调，`Providers` 展开态配置抽屉具备充足呼吸感与内部分割线。
  - 验收完成后已关闭隔离服务进程。
