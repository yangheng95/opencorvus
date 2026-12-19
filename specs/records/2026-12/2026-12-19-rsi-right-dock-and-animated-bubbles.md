# 自进化（RSI）专属右侧停靠栏（Right Dock）与工作场景感知动画气泡方案

## 1. Recall（原始要求、硬约束与全仓检索）

### 1.1 用户原始要求
> 把自进化的所有内容都放在右侧的一个专门的dock中，然后把自进化弹出的窗口进行动画的优化，我后续要想要针对用户关切的有感知的场景，做几个动画，就是类似那种用户在工作过程中弹出一个气泡，提醒用户可以优化/沉淀skill，制作专家团，优化工作流等等。

### 1.2 硬约束（遵循 `AGENTS.md`）
- **单一事实来源（Single Source of Truth）**：自进化（Recursive Self-Improvement，RSI）全部内容迁移至右侧专属停靠栏（`RsiRightDock`）后，同步移除设置弹窗（`ConfigDialogHost` / `CONFIG_SECTIONS`）中的 `"rsi"` 页面与侧边栏重复迷你弹出层，不保留双入口或影子副本。
- **全语言本地化**：全部新增标题、状态徽章、场景提醒气泡、动作按钮、无障碍标签同步录入 `packages/overlay/src/i18n/zh-CN.json` 与 `en-US.json`，通过 `check:i18n`。
- **设计令牌与动效纪律**：所有动效时长、缓动函数、间距、字号与颜色严格消费 `packages/overlay/src/styles/tokens/design-language.css` 语义令牌，禁止裸字面量时长/像素/色值，全部动画提供 `@media (prefers-reduced-motion: reduce)` 降级，通过 `check:css-tokens`。
- **真实视觉验收**：禁止编写或运行任何 UI（User Interface，用户界面）自动化测试；完成后构建前端并启动真实隔离服务与可见浏览器（Windows 下 Node.js Playwright `headless: false`）执行全链路交互、逐张人工审查截图，发现视觉或布局问题即时修复并复拍。
- **工作区安全**：保留工作区中其他并行任务未提交改动，不混入本次提交。

### 1.3 全仓检索与影响面分析
全仓搜索 `packages/overlay/src/` 确认当前全部自进化前端挂载点与耦合点：
1. **设置弹窗入口（需迁移删除）**：
   - `packages/overlay/src/store/dialog.ts`：`ConfigDialogTab` 中的 `"rsi"`、`CONFIG_SECTIONS` 中的 `"rsi"` 项、`rsiProjectDirectory`。
   - `packages/overlay/src/components/ConfigDialogHost.tsx`：`RsiGenomePanel` 懒加载、`SECTION_ICONS.rsi`、`EVOLUTION_NAV_TABS`、`activePanelBodyID("rsi")`、`renderActivePanel("rsi")`、`.config-nav-standalone-region`。
   - `packages/overlay/src/services/config-dialog-control.ts`：`openConfigDialog` 中的 `{ tab: "rsi"; projectDirectory }` 参数分支。
   - `packages/overlay/src/components/WorkLedger.tsx`：设置按钮高亮排除列表中的 `"rsi"`。
2. **侧边栏与全局入口（需统一转向右侧专属停靠栏）**：
   - `packages/overlay/src/components/SidebarEvolution.tsx`：原 `[data-ui="work-ledger-rsi"]` 弹出重复控制面板；改为直接切换/打开右侧专属自进化停靠栏，保留实时状态徽章。
   - `packages/overlay/src/components/App.tsx`：`.workspace-main` 右翼结构与顶栏 `.chat-home-dock-toggle` / `#solidChatHeaderRightDockToggle`；增加专属自进化停靠栏顶栏切换按钮与 `<aside id="rsiDock">` 右翼容器。
   - `packages/overlay/src/components/CommandPalette.tsx`：移除原自动生成的设置页 `"rsi"` 命令后，新增直达右侧专属自进化停靠栏的快捷命令（`Ctrl+Alt+E`）。
   - `packages/overlay/src/components/RsiEvolutionBubbleHost.tsx`：全部“查看基因组”与场景建议操作按钮均打开右侧专属自进化停靠栏并定位到对应作用域与子标签页。
3. **内部跨页跳转（`RsiGenomePanel.tsx`）**：
   - `RsiGenomePanel.tsx:1638` 的“前往专家团目录”由 `switchConfigTab("expert-squad")` 升级为 `openConfigDialog("expert-squad")`，确保在停靠栏中点击仍可直达已安装专家团目录。
4. **并行任务边界**：
   - 后台 Codex 第二轮审计（`task-3665`）仅修改 `packages/opencorvus/` 后端与测试文件及清单记录第 7 节；本方案严格只修改 `packages/overlay/` 与本规格文档，零文件冲突。

---

## 2. 架构设计

### 2.1 专属右侧自进化停靠栏（`RsiRightDock`）
1. **独立状态与控制源（`packages/overlay/src/store/rsi-dock.ts`）**：
   - 维护 `rsiDockOpen`、`rsiDockExpanded`、`rsiDockWidth`（默认 `500px * var(--ui-scale)`，支持拖拽与键盘调整，范围 `[380px, 960px]`）及导航请求 `rsiDockNavigation`（支持携带 `scope`、`projectDirectory`、`subTab`、`assetPath`、`nonce` 精确跳转）。
   - **右翼单停靠栏协调（防挤压工作区）**：
     - 打开 `rsiDock` 时自动收起工作区工具栏 `rightDock`（`setRightDockVisible(false)`，保留其终端/文件等挂起标签不销毁）并关闭全屏设置页 `closeConfigDialog()`；
     - 打开工作区工具栏 `rightDock` 时自动关闭 `rsiDock`；
     - `.workspace-main[data-right-dock-expanded="true"]` 统一响应 `rightDockExpanded() || rsiDockExpanded()`，支持一键全屏展开深度检视代码差异、谱系与资产编辑器。
2. **专属停靠栏视觉壳与自适应布局（`packages/overlay/src/components/RsiRightDock.tsx`）**：
   - 采用与 Corvus Satin 右翼一致的悬浮圆角容器（`border-radius: var(--oc-radius-xl)`、`background: var(--chat-canvas)`、`box-shadow: var(--shadow-canvas), var(--surface-highlight-bevel)`），挂载独立拖拽分隔条 `#rsiDockResizer`。
   - 专属顶栏（`.rsi-dock-header`）：动态演进图标 + 标题（`自进化与基因组`）+ Gateway 就绪状态胶囊 + 全屏展开/还原按钮 + 关闭按钮。
   - 容器查询自适应（`container-type: inline-size; container-name: rsi-dock-shell;`）：
     - 在常规窄停靠栏宽度（`< 680px`）下，KPI 卡片、治理行、操作工具栏与模块芯片自动紧凑纵向/双列排布，确保零横向溢出、零文字裁切、零按钮挤压；
     - 在宽停靠或全屏展开模式（`>= 680px`）下，展开多列 KPI 与宽屏行内排版，完整呈现所有 7 大标签页与编辑/差异抽屉。
   - 顶栏专属触发器（`packages/overlay/src/components/ChatHeaderRsiDockToggle.tsx`）：在首页右上角与对话顶栏均提供一键开关按钮（`data-ui="chat-header-rsi-dock-toggle"`），当存在运行中操作、待审批候选或工作场景建议时展示语义状态光点。

### 2.2 动画优化与可扩展工作场景感知气泡体系
1. **语义动效令牌（`packages/overlay/src/styles/tokens/design-language.css`）**：
   - `--ui-duration-bubble-enter: 320ms;`（气泡弹性升入）
   - `--ui-duration-bubble-exit: 180ms;`（气泡轻盈淡出收起）
   - `--ui-duration-loop-evolution-aura: 2.6s;`（温和场景光晕与微动效周期）
   - 全部动效均配合 `--ui-timing-spring` / `--ui-timing-standard`，并在 `@media (prefers-reduced-motion: reduce)` 下归零为 `--ui-duration-instant`。
2. **可扩展场景注册表（`packages/overlay/src/services/rsi-proactive-bubbles.ts`）**：
   - 以声明式配置注册用户有感知的工作场景（后续新增任何场景动画只需注册一条定义与对应动效样式）：
     - `crystallize_skill`（**沉淀 / 优化技能**）：动效主题 `orbit-crystal`（光环脉动 + 晶核轻呼吸）；当工作区存在重复修复/工具失败/用户纠正摩擦或时间窗满足沉淀条件时触发，一键直达技能沉淀或停靠栏“自动沉淀技能”页。
     - `distill_expert_squad`（**提炼 / 制作专家团**）：动效主题 `squad-constellation`（三节点交错脉冲协作星图）；当多轮日常工作流证据就绪、可提炼复用专家团时触发，一键发起专家团中枢梳理或跳转“进化专家团”页。
     - `optimize_workflow`（**优化工作流 / 提示词**）：动效主题 `workflow-stream`（流式三段脉冲轨道）；当检测到前缀缓存退化或高严重度重复摩擦聚类时触发，一键跳转“摩擦信号聚类”或启动工作流演化。
     - `prune_degraded_skill`（**清理退化技能**）：动效主题 `prune-sweep`（暖琥珀审阅呼吸环）；当存在 `prune_candidate` 退化技能时触发，一键执行消融剪枝或查看技能表现。
   - **克制防打扰策略**：
     - 同一时刻最多显示 1 张实时场景建议气泡，位于持久化演化通知之下；
     - 用户关闭某条建议后按 `(scopeKey, scenarioId, signature)` 在当前会话静默，直到后端产生新的演化证据才重新唤醒；
     - 支持在右侧自进化停靠栏内开关“工作场景主动提醒”，并提供**即时动效预览面板**（带明确 `预览` 标识、纯内存瞬时态、绝不伪造后端事件或审计日志），方便用户直接体验与继续迭代未来场景动画。
3. **既有自进化弹窗动画升级（`RsiEvolutionBubbleHost.tsx` + `settings.css`）**：
   - 持久化演化气泡（激活、L2 待审批、回滚、断路器、覆盖、超额）与场景建议气泡共用弹性入场动画（上移 + 微缩放 + 淡入）、顶部微光扫过带、退场平滑淡出动画（`data-exiting="true"`）、以及 Diff 预览/谱系抽屉柔和展开过渡。

---

## 3. 验收标准与步骤

1. **静态与构建门禁**：
   - `bun run --cwd packages/overlay check:i18n`
   - `bun run --cwd packages/overlay check:css-tokens`
   - `bun run --cwd packages/overlay typecheck`
   - `bun run --cwd packages/overlay build`
   - `bun run --cwd packages/overlay check:renderer-surface`
2. **真实可见浏览器 GUI 全链路验收（Node.js Playwright `headless: false` + 人工逐张审查截图）**：
   - 验证设置弹窗中已彻底移除自进化重复入口，全部内容统一收敛至右侧专属停靠栏；
   - 验证左侧栏“自进化”、顶栏专属按钮、快捷键 `Ctrl+Alt+E` 与 `Cmd/Ctrl+K` 命令面板均可顺畅打开/关闭右侧专属自进化停靠栏，且与工作区 `RightDock` 互斥不挤压；
   - 验证窄停靠栏宽度与全屏展开模式下的全部 7 大标签页、策略控件、编辑/Diff 抽屉及 Round 2 深度场景 **M1–M5**（三方冲突抽屉、`RsiLineageView` `/revert` 与冲突横幅、受保护内置工具只读编辑抽屉、L2 待审批气泡 Diff 预览与项目跳转、样本资格路径/JSON 双校验）；
   - 验证全部 4 种工作场景动画气泡（沉淀技能、制作专家团、优化工作流、清理退化技能）及实时演化气泡在中文亮色与英文暗色主题下的视觉呈现、入场/退场动画、按钮交互与一键跳转停靠栏；
   - 逐张使用 `read_file` 人工审图，发现任何截断、错位、重叠或对比度问题立即修复并复拍。

---

## 4. 实施与真实可见 GUI 验收结果（2026-12-19）

1. **静态与构建检查全量通过**：
   - `bun run --cwd packages/overlay check:i18n`：通过（5075 键完整双语对齐）；
   - `bun run --cwd packages/overlay check:css-tokens`：通过（14543 处引用、287 枚语义令牌零违例）；
   - `bun run --cwd packages/overlay typecheck`：通过（0 错误）；
   - `bun run --cwd packages/overlay build`：通过；
   - `bun run --cwd packages/overlay check:renderer-surface`：通过。
2. **真实可见 Chromium 全链路 GUI 验收（Node.js Playwright `headless: false`，12 组场景、13 张截图人工逐张 `read_file` 复核，0 `pageerror`）**：
   - **设置页去双源**（`01-settings-no-rsi-zh.png`）：设置弹窗中已无自进化重复入口，单一事实源收敛至右侧专属停靠栏；
   - **工作态自动弹出场景建议气泡**（`02a-workspace-live-proactive-bubble-zh.png`）：在停靠栏关闭的真实工作态下，检测到运行信号后自动弹出带微动效的 `技能沉淀` 建议气泡；
   - **窄停靠栏自适应与零溢出**（`02-rsi-right-dock-narrow-zh.png`）：`scrollWidth === clientWidth === 488`，无横向溢出，打开停靠栏时自动静默非预览态主动气泡不遮挡操作；
   - **四大场景动画与动态避让停靠栏**（`03`–`06`）：`crystallize_skill`、`distill_expert_squad`、`optimize_workflow`、`prune_degraded_skill` 四类动效勋章平滑避让至开启的窄停靠栏左侧，单列卡片齐整；
   - **全屏展开模式与实时专家团进化 Diff 气泡**（`07-rsi-dock-expanded-live-bubble-zh.png`）：真实流式提炼全属性专家团并提交基因组版本，顶部 L2 待审批气泡正确展示统一 Git Diff；
   - **Round 2 深度交互 M1–M5 全通过**：
     - **M1**（`08-m1-conflict-merge-drawer-zh.png`）：409 并发编辑三方冲突抽屉与“已核对最新内容”恢复提交验证通过；
     - **M2**（`09-m2-lineage-revert-and-conflict-zh.png`）：修复 `RsiGenomePanel.tsx` SolidJS `<Show when={Boolean(...)}>` 刷新误重挂问题后，激活谱系 `/revert` 与 `revert_dependency_conflict` 冲突红框稳定展示；
     - **M3**（`10-m3-protected-builtin-editor-zh.png`）：受保护内置工具 `prompts/tools/bash.txt` 编辑抽屉显示保护提示、只读文本框、禁用修改提交并可正常移除本层覆盖；
     - **M5**（`11-m5-qualification-dual-validation-zh.png`）：非法路径（`../escape.txt`）与非法 JSON（`{invalid-json`）前端双校验实时高亮并禁用提交，修正后正常激活；
   - **英文暗色主题复核**（`12-rsi-right-dock-and-bubble-en-dark.png`）：`en-US` + Dark 主题下右侧专属停靠栏与动态避让的 `Expert Squad · Motion Preview` 气泡对比度、对齐与双语本地化均无缺陷。

