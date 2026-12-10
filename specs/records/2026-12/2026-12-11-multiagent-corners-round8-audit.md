# 多 Agent 专家能力页、任务创建弹层与全仓表单材质第八轮深度对比改进方案（Corvus Satin Round 8）

## Recall

- **用户原始要求**：`"继续排查多agent面板，各种角落，并进行比较的改进。"`（继 Round 4–7 之后的第八轮深度对比排查）
- **核心目标与验收指标**：
  1. 在隔离服务（`http://127.0.0.1:14798`）上以可见图形界面（Graphical User Interface，GUI）Chromium（Node.js Playwright `headless: false`）在 **Porcelain Light** 与 **Obsidian Dark** 双主题下采集尚未审计的多 Agent 深层标签与表单弹窗（`Side Chat`、`Right Dock -> Review / Requirements / Task acceptance / Screenshots`、`Create Mission` 弹窗、`Research Studio -> Agents & Capabilities / Configuration / Package Details`、`Generate Expert Squads`、`MCP -> + Add MCP` 表单等）。
  2. 抽取多 Agent 视觉身份单一事实源，消除重复样式与全仓表单控件材质割裂及分段控件圆角不一致。
  3. 通过 `check:architecture-index`、`check:css-tokens`、`check:i18n`、`typecheck`、`build`（含 `check:renderer-surface`），重启隔离服务重新捕获 Light/Dark AFTER 截图逐张人工复核，仅提交本轮改动并自动合并推送至 `origin/main`。
- **硬约束**：
  - 绝不触碰无关脏文件（如 `packages/overlay/src/styles/surfaces/markdown.css`）。
  - 严禁新增、修改或运行 UI（User Interface，用户界面）自动化测试；视觉验收仅以真实可见 GUI 截图与人工复核为准。
  - 禁止 `--no-verify` 或破坏性 git 回退。
- **已读资料与全仓搜索结果**：
  - 已审阅 `scratch/audit-r11-before/` 下 Light & Dark BEFORE 截图（`02`–`12`）。
  - 已核查源码：`ExpertSquadPanel.tsx`（第 2085–2315 行 `Agents & Capabilities` 仍使用统一灰色 `config-agent-models` 图标与 `muted` 文本、`Package Details` 键值表未对齐且 `Projected agents` 为逗号拼接字符串）、`ExpertSquadMarketPanel.tsx`（私有视觉辅助函数可抽为共享模块）、`segmented-control.css` 与 `base.css`（`.oc-segmented` 叠加 `corner-shape: squircle` 导致全仓分段控件呈方硬矩形）、`mission-board.css`（`.mission-create-form__context` 内下拉框与输入框材质割裂且弹窗底部缺少分割线）、`settings.css`（`.config-inline-form` 下拉框与文本输入呈黑白斑马条纹、`.expert-squad-configuration-page > .s-empty` 实线边框）、`side-chat.css`（`.side-chat-panel__header` 下拉框投影与停靠栏材质冲突）。

---

## 本轮六项核心 Before vs After 对比改进

| # | 目标区域 | BEFORE 真实实证缺陷（Light & Dark 截图 + 源码根因） | AFTER 改进方案（单一事实源） |
| --- | --- | --- | --- |
| 1 | **Installed Expert Squad · Agents & Capabilities**（新建 `utils/squad-visual.ts` + `ExpertSquadPanel.tsx` + `ExpertSquadMarketPanel.tsx` + `settings.css`） | `Research Studio` 全部 5 位专家（`Evidence Analyst` / `Fact Checker` / `Planner` / `Deep Researcher` / `Report Writer`）仍渲染 5 个完全相同的灰白机器人图标，且 `Declared access` 为裸灰文本（`tone="muted"`）；与 `Squad Market` 预览弹窗形成双源与视觉断层。 | 抽取单一共享模块 `utils/squad-visual.ts`（`squadMarkAccent` / `squadMonogram` / `squadAgentVisual`，支持从 `base_role` 与专家 ID 角色词识别真实角色图标与舞台色令牌），`ExpertSquadMarketPanel` 与 `ExpertSquadPanel` 共用；`Declared access` 升级为 `tone="neutral"` 胶囊标签。 |
| 2 | **Installed Expert Squad · Package Details & Configuration**（`ExpertSquadPanel.tsx` + `settings.css`） | `.expert-squad-source-grid` 键值卡内容漂浮在左中部约 38% 处且 `Projected agents` 呈大段逗号折行文本；`Configuration` 空状态 `No configurable fields` 仍为实线边框。 | `.expert-squad-source-grid` 对齐为左右对称键值行（右侧值配内联代码胶囊），`Projected agents` 拆分为独立等宽胶囊芯片组（`.expert-squad-agent-chips`）；`.expert-squad-configuration-page > .s-empty` 统一为虚线描边凹槽空态。 |
| 3 | **全仓 `SegmentedControl` 胶囊圆角统一**（`segmented-control.css` + `base.css` + `mission-board.css`） | `base.css` 对 `.oc-segmented` / `.oc-segmented__item` 施加 `corner-shape: squircle` 且 `segmented-control.css` 使用小圆角，导致 `Create Mission`（`Start now / Save a draft`、`Code / Work`）、`Appearance`（`Compact / Standard / Comfortable`）、`Usage`（`Today / This week / This month / This year`）全呈现方硬矩形。 | 从 `base.css` 的 `squircle` 列表移除 `.oc-segmented` / `.oc-segmented__item`，在 `segmented-control.css` 统一升级为 `border-radius: var(--oc-radius-pill)`，并删除 `mission-board.css` 中冗余的局部圆角覆写，一处收口全仓一致。 |
| 4 | **`Create Mission` 多 Agent 创建弹窗**（`mission-board.css`） | `Execution settings` 凹槽块内 `Project` 组合框为高亮白底投影，与其右侧 `Work type` 和下方 `Expert squad` 搜索框形成割裂；弹窗底部操作区（`Cancel` / `Create and start`）无顶部分割线。 | 统一 `.mission-create-form__context` 内组合框与搜索框为一致洁净表面（`--surface` + 细描边，悬停与聚焦平滑高亮），并为 `#missionCreateDialog .dialog-actions` 增加顶部分割线与呼吸间距。 |
| 5 | **设置页内联表单（`+ Add MCP` 等 `.config-inline-form`）**（`settings.css`） | `MCP Connections -> + Add MCP` 表单内 `Type` / `Transport` / `Authentication` 下拉框为投影白条，夹在其中的 `Remote URL *` 为冷灰凹槽条，呈明显黑白斑马条纹。 | 在 `.config-inline-form` 内统一 `.oc-select-trigger` / `.oc-combobox-control` 与文本输入框同源凹槽材质（`--surface-inset` + `--divider-soft`），悬停与展开/聚焦平滑切至高亮与焦点环。 |
| 6 | **`Side Chat` 右侧停靠面板顶栏**（`side-chat.css`） | 顶栏会话切换下拉框（`Side chat v`）带白底投影漂浮在停靠栏画布上，与顶部标签页和下方说明区层次略散。 | 收敛 `.side-chat-panel__header` 内距并将下拉触发器统一为停靠栏凹槽控件（`--surface-inset` + `--divider-soft`，无多余阴影），使顶栏与副标题形成紧凑一体头区。 |

---

## 验证计划与实证结果

- **静态检查与构建（全部通过，exit 0）**：
  - `bun run check:architecture-index` → `architecture-index ok — 20 current documents indexed, every link live`
  - `bun run --cwd packages/overlay check:css-tokens` → `CSS token entry graphs valid: 11830 references across 2 documents; 284 global tokens have an acyclic dependency graph; 61 application stylesheets and 454 application TS/TSX files conform to the bounded design-language roles`
  - `bun run --cwd packages/overlay check:i18n` → `check:i18n ok (2 locales, 3706 top-level keys)`
  - `bun run --cwd packages/overlay typecheck` → `tsc --noEmit` 0 errors
  - `bun run --cwd packages/overlay build` → Vite 生产构建完成 + `renderer public surface check passed (1 assignment, 1 declared global)`
- **真实视觉对比验证（可见 GUI Chromium `headless: false`，Porcelain Light & Obsidian Dark 双主题逐张人工复核）**：
  - 重启隔离服务 `http://127.0.0.1:14798` 加载新构建 `dist-vite`，复拍并逐张核验全部 8 组核心与周边界面在浅色与深色下的 AFTER 截图（`02-side-chat-panel`、`07-create-mission-dialog`、`08-squad-agents-capabilities`、`09-squad-configuration`、`10-squad-package-details`、`12-add-mcp-dialog`、`13-appearance-segmented`、`14-usage-segmented`）：
    1. `Research Studio -> Agents & Capabilities` 5 位专家全部呈现分角色舞台色图标徽章（`Evidence Analyst` / `Fact Checker` / `Planner` / `Deep Researcher` / `Report Writer`）与圆角 `Declared access` 胶囊。
    2. `Research Studio -> Package Details` 键值表左右对称，`Projected agents` 以独立等宽芯片组右对齐展示；`Configuration` 空状态统一为虚线凹槽卡。
    3. 全仓 `SegmentedControl`（`Create Mission` 模式与工作类型、`Appearance` 显示缩放、`Usage` 周期切换、`Missions` 列表/看板）全面呈现纯正胶囊圆角，彻底消除方硬 squircle 割裂。
    4. `Create Mission` 弹窗 `Execution settings` 内部控件材质统一且底部操作栏具备清晰顶部分割线。
    5. `MCP Connections -> + Add MCP` 内联表单所有文本与下拉控件表面材质完全一致，斑马条纹彻底消失。
    6. `Side Chat` 顶栏紧凑收敛并与停靠栏材质自然融合。
  - 验收完成后已关闭隔离服务进程。
