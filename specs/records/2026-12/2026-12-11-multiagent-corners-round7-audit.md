# 多 Agent 详情视图、任务面板与次级弹层第七轮深度对比改进方案（Corvus Satin Round 7）

## Recall

- **用户原始要求**：`"继续排查多agent面板，各种角落，并进行比较的改进。"`（继 Round 4 `f9cc5232f`、Round 5 `321acc210`、Round 6 `5e2771470` 之后的第七轮深度对比排查）
- **核心目标与验收指标**：
  1. 在隔离服务（`http://127.0.0.1:14798`）上以可见图形界面（Graphical User Interface，GUI）Chromium（Node.js Playwright `headless: false`）在 **Porcelain Light** 与 **Obsidian Dark** 双主题下采集尚未审计的 12+ 处多 Agent 详情页与深层角落界面（Mission Workspace、Tasks/Missions 看板、Composer Reference 弹层、Right Dock 空状态与工具菜单、真实 `#logDialog` LogViewer、Squad Market Preview 模态框、Installed Expert Squad 详情页、Mission Skill 详情页、Usage、MCP Connections、Release Notes、Appearance）。
  2. 定位真实代码与样式根因，复用现有单一事实源组件与令牌，不留双源或硬编码色值。
  3. 通过 `check:architecture-index`、`check:css-tokens`、`check:i18n`、`typecheck`、`build`（含 `check:renderer-surface`），重启隔离服务重新捕获 Light/Dark AFTER 截图逐张人工复核，仅提交本轮改动并自动合并推送到 `origin/main`。
- **硬约束**：
  - 严禁触碰无关脏文件（如 `packages/overlay/src/styles/surfaces/markdown.css`）。
  - 严禁新增、修改或运行 UI（User Interface，用户界面）自动化测试；视觉验收仅以真实可见 GUI 截图与人工复核为准。
  - 禁止 `--no-verify` 或破坏性 git 回退。
- **已读资料与全仓搜索结果**：
  - 已审阅 `scratch/audit-r10-before/` 下 Light & Dark BEFORE 截图（`01`–`14`）。
  - 已核查源码与根因：`ExpertSquadMarketPanel.tsx`（第 780–946 行模态框头仍硬编码单字母切片、所有专家行均复用单一 `config-agent-models` 图标且角色徽章为无底色 `muted`）、`settings.css`（`.expert-squad-detail-tablist` 裸露标签页、`.expert-squad-overview-list` 非对称留白、第 4592 行 `.general-panel > .s-group > .s-group-body` 与 `.mission-skill-detail` 形成双层套壳卡片）、`MissionSkillPanel.tsx`（详情视图嵌套在 `<SettingsGroup>` 内）、`LogViewer.tsx` 与 `settings.css`（顶栏无图标裸文本与 `resize: both` 角落三角）、`RightDock.tsx` 与 `workspace.css`（空状态形似孤立下拉菜单）、`mission-board.css`（搜索框与项目选择框材质割裂）、`usage.css`（首列左对齐其余四列居中的指标卡不对称）、`composer.css`（`.composer-reference-empty` 空态留白松散）。

---

## 本轮七项核心 Before vs After 对比改进

| # | 目标区域 | BEFORE 真实实证缺陷（Light & Dark 截图 + 源码根因） | AFTER 改进方案（单一事实源） |
| --- | --- | --- | --- |
| 1 | **Squad Market Preview 模态框**（`ExpertSquadMarketPanel.tsx` + `settings.css`） | 弹窗标题徽章仍显示旧版单字母灰底 `A`（与背后卡片的双字母彩色 `AP` 割裂）；`Agents` 列表 8 位专家全部渲染同一灰白机器人图标，角色标识（`deep-research` / `fact-check` / `delegated-worker`）为无底色裸文本（`tone="muted"`）。 | 弹窗头部直接复用 `squadMonogram` + `squadMarkAccent`；专家列表按真实 `base_role` 映射到 `avatarIconName` 与 `stageAccent`（自定义专家按 `agent.id` 稳定映射到舞台色令牌），角色徽章升级为 `tone="neutral"` 胶囊标签。 |
| 2 | **Installed Expert Squad 详情页**（`settings.css`） | `Overview / Agents & Capabilities / Configuration / Package Details` 详情标签页仅选中项套单蓝圈、其余裸露漂浮；下方键值卡（`Project selection` / `Effective selection`）数值漂浮在约 38% 处，右侧大片留空。 | 将 `.expert-squad-detail-tablist` 升级为统一 Corvus Satin 凹槽胶囊分段轨；将 `.expert-squad-overview-list` 改为左右对称两列键值排布（`dd` 右对齐并配微底色等宽胶囊）。 |
| 3 | **Mission Skill 详情页双层套壳修复**（`MissionSkillPanel.tsx` + `settings.css`） | `.mission-skill-detail` 嵌套在 `<SettingsGroup>` 内，触发 `.general-panel > .s-group > .s-group-body` 与自身边框叠加形成双层套壳盒子，且 `<- Back to list` 被困在卡片内部。 | 将详情渲染移出 `<SettingsGroup>` 并在卡片上方使用 `.settings-detail-toolbar` 放置 `<- Back to list`（与 `Installed Expert Squads`、`Release notes` 完全一致），彻底消除双层边框。 |
| 4 | **LogViewer 日志弹窗精修**（`LogViewer.tsx` + `settings.css`） | 顶栏 `Refresh / Copy path / Copy / Clear` 全部为无图标裸文本；日志级别 `[DEBUG]` 为裸方括号文本，`.log-chip` 边框偏重；弹窗右下角 `resize: both` 露出原生丑陋三角手柄。 | 移除 `resize: both` 恢复纯净圆角；顶栏操作按钮补齐语义图标与层级；`.log-level` 升级为与 `Server` 来源一致的微胶囊徽章，柔化 `.log-chip` 表面与描边，提升日志扫描清晰度。 |
| 5 | **Right Dock 空状态工具启动器**（`RightDock.tsx` + `workspace.css`） | 空 Right Dock 中央悬浮一个无标题的白色垂直列表，视觉上与点击 `+` 弹出的菜单一模一样，导致打开 `+` 时画面出现两个完全相同的菜单叠在一起。 | 为 `.right-dock-empty__list` 增加清晰的 `t("right_dock.open_tools")` 眉题、细底部分割线、26×26 柔和底色图标槽与右侧指示箭头，明确呈现为内置工具启动卡片而非孤立菜单。 |
| 6 | **Missions 顶部筛选条与 Usage 指标卡对齐**（`mission-board.css` + `usage.css`） | `Missions` 顶栏中 `All projects` 组合框为白底投影，与相邻冷灰凹槽搜索框材质割裂；`List / Board` 偏方硬。`Usage` 五列指标卡中首列 `Total Token` 左对齐，其余四列居中对齐导致视觉失衡。 | 统一 `.mission-board__project-filter .oc-combobox-control` 与搜索框为一致凹槽表面，并将 `List / Board` 分段轨升级为胶囊圆角；统一 `.usage-metrics` 全部五列指标为左对齐排布（主指标保留 `--ui-font-hero` 字号层级）。 |
| 7 | **Composer 上下文空态与 Settings 空列表卡统一**（`composer.css` + `settings.css`） | `Work · Chat` 上下文弹层空态留白松散；`MCP Connections`、`Memory & Context` 等空状态仍渲染高对比实线投影白卡，与内容卡缺乏层次区分。 | 收敛 `.composer-reference-empty` 为带虚线框的柔和凹槽空态块；在 `settings.css` 中统一仅含 `.s-empty` 的 `.s-group-body` 为虚线描边凹槽空态（与 `Scheduled tasks` 空态一致）。 |

---

## 验证计划与实证结果

- **静态检查与构建（全部通过，exit 0）**：
  - `bun run check:architecture-index` → `architecture-index ok — 20 current documents indexed, every link live`
  - `bun run --cwd packages/overlay check:css-tokens` → `CSS token entry graphs valid: 11785 references across 2 documents; 284 global tokens have an acyclic dependency graph; 61 application stylesheets and 453 application TS/TSX files conform to the bounded design-language roles`
  - `bun run --cwd packages/overlay check:i18n` → `check:i18n ok (2 locales, 3706 top-level keys)`
  - `bun run --cwd packages/overlay typecheck` → `tsc --noEmit` 0 errors
  - `bun run --cwd packages/overlay build` → Vite 生产构建完成 + `renderer public surface check passed (1 assignment, 1 declared global)`
- **真实视觉对比验证（可见 GUI Chromium `headless: false`，Porcelain Light & Obsidian Dark 双主题逐张人工复核）**：
  - 重启隔离服务 `http://127.0.0.1:14798` 加载新构建 `dist-vite`，复拍并逐张核验全部 9 组核心界面在浅色与深色下的 AFTER 截图（`02-tasks-view`、`03-composer-reference-popover`、`04-right-dock-empty`、`06-log-viewer-dialog`、`07-squad-market-preview-modal`、`08-installed-squad-detail`、`09-mission-skill-detail`、`10-settings-usage`、`11-settings-mcp`）：
    1. `Squad Market` 预览弹窗头部呈现与背后卡片一致的双字母彩色徽章（`AP`），8 位专家角色按 `base_role` 呈现各自语义舞台图标与圆角胶囊角色标签。
    2. `Installed Expert Squad` 详情页 4 个标签页收敛为凹槽胶囊分段轨，下方键值卡实现左右对称排布与等宽代码胶囊。
    3. `Mission Skill` 详情页彻底消除双层套壳边框，`<- Back to list` 统一移至卡片上方 `.settings-detail-toolbar`。
    4. `LogViewer` 日志弹窗移除右下角原生丑陋缩放三角，顶栏按钮补齐语义图标，日志级别升级为微胶囊并柔化属性芯片描边。
    5. `Right Dock` 空状态升级为带眉题、图标槽与右向箭头的内置工具启动卡片，与 `+` 弹出菜单形成清晰视觉区分。
    6. `Missions` 顶栏项目选择框与搜索框材质完全一致，`List / Board` 补充 `corner-shape: round` 后呈纯正胶囊圆角；`Usage` 顶部五列指标统一左对齐并保持主指标字号层级。
    7. `Conversation context` 上下文空态与 `MCP Connections`（`#mcpList`）及通用空状态卡片均统一为虚线描边凹槽空态。
  - 验收完成后已关闭隔离服务进程。
