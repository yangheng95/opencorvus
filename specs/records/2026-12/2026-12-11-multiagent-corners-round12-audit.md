# 多 Agent 停靠栏、全局 HUD 遮挡、并行度滑块与技能库角落第十二轮深度对比改进方案（Corvus Satin Round 12）

> 日期：2026-12-11
> 状态：已完成并通过静态门禁与双主题可见窗口（Porcelain Light & Obsidian Dark）AFTER 实测验收

## Recall

### 用户原始要求
- 持续排查多 Agent（智能体）面板与各类 UI（User Interface，用户界面）角落，并进行前后对比改进，整体坚持现代化、扁平、圆润、光滑、低资源消耗的类 Apple 风格（「Corvus Satin · 羽缎瓷感」）。
- 本轮指令：`继续排查多agent面板，各种角落，并进行比较的改进。`

### 验收指标与硬约束
- 禁止新增、修改或运行任何 UI 自动化测试；必须启动真实可见图形窗口（Windows Node.js Playwright，`headless: false`）截取改前 / 改后 **Porcelain Light** 与 **Obsidian Dark** 双主题真实截图并逐张视觉复核。
- 所有改动必须严格使用 Corvus Satin 规范令牌，零裸色、零 `backdrop-filter: blur(...)`、零双源样式。
- 全套静态门禁必须零错误通过：`bun run check:architecture-index`、`bun run --cwd packages/overlay check:css-tokens`、`bun run --cwd packages/overlay check:i18n`、`bun run --cwd packages/overlay typecheck`、`bun run --cwd packages/overlay build`。
- 完成后只提交本轮改动及精确单行索引更新，合并远端并自动 push 到 `origin/main`。

### 已读资料与全仓搜索证据
- 实测脚本与 30 张 Round-12 BEFORE 双主题可见窗口截图（`1440×900 @2x`，隔离后端 `http://127.0.0.1:14798/ui`）：覆盖 Composer（输入框）并行度子菜单、多 Agent 右侧停靠栏（详情 / 切换器下拉 / 全部智能体花名册）、会话顶部更多菜单、交互式图表下载菜单与全屏展开模态框、Right Dock（右侧停靠栏）全部标签（Explorer / Review / Deliverables / Screenshots），以及 Settings（Skill Library 含展开详情 / Appearance / Work）。
- 核心代码与样式调查：
  - `packages/overlay/src/components/App.tsx`（第 335–420 行会话菜单、第 1001–1003 行全局悬浮遥测 HUD 挂载条件）
  - `packages/overlay/src/components/FloatingStatusHud.tsx`、`packages/overlay/src/styles/surfaces/floating-status-hud.css`
  - `packages/overlay/src/components/SubagentConversationPanel.tsx`、`packages/overlay/src/components/ui/SelectControl.tsx`、`packages/overlay/src/styles/surfaces/inspector.css`
  - `packages/overlay/src/styles/surfaces/composer.css`（`.composer-parallelism-*`）
  - `packages/overlay/src/styles/surfaces/messages.css`（`.msg-artifact__header` / `:popover-open` 展开态图表工作台）
  - `packages/overlay/src/styles/surfaces/workspace.css`（`.right-dock-tab` 标签水平留白与截断）
  - `packages/overlay/src/components/settings/SkillMarketPanel.tsx`、`packages/overlay/src/styles/surfaces/settings.css`（技能隔离告警卡、来源徽标与展开详情面板）

---

## 本轮深度对比发现与改造矩阵（Before vs After 计划）

| # | 排查表面 / 角落 | BEFORE 实测现象与根因 | AFTER 改进目标（Corvus Satin） | 涉及文件 |
|---|-----------------|----------------------|-------------------------------|----------|
| 1 | **全局遥测 HUD 遮挡 Settings 页面** | `App.tsx:1001` 条件为 `primarySurface() !== "conversation" \|\| dialogStore.config.open`，导致打开设置页（`Skill Library`、`Appearance`、`Work` 等）时，`FloatingStatusHud` 悬浮胶囊叠在滚动列表正下方，直接遮挡 `design-taste-frontend`、`computer-use`、`chrome-browser` 文案。 | 改为 `props.primarySurface() !== "conversation" && !dialogStore.config.open`，仅在非会话工作台主面（如 Mission Board）展示全局悬浮遥测，彻底消除设置页底部文本遮挡；同步修正组件与样式注释单源说明。 | `packages/overlay/src/components/App.tsx`, `FloatingStatusHud.tsx`, `floating-status-hud.css` |
| 2 | **多 Agent 停靠栏顶栏、切换器下拉与花名册** | (a) `<- All agents (4)` 按钮（`size="sm"`，28px）比右侧 `<SelectControl>`（32px）明显矮一截；(b) 下拉触发器内状态圆点悬空在角色名后、与右端箭头之间留白失衡；(c) 切换器下拉选项将 `Completed` / `Running` / `Idle` / `Error` 作为无缩进双行灰字排在头像下方，缺少状态语义色点；(d) 花名册标题 `All agents (4)` 层级偏弱；(e) 子代理记录轮次分隔线 `color-mix(var(--divider-soft) 66%, transparent)` 过淡几乎不可见。 | (a) 统一返回按钮高度至 `--oc-density-control-height`（32px）并使用缎面 `--surface` 填充与软圆角；(b) 触发器内状态圆点自动靠右对齐到下拉箭头前；(c) 下拉选项改用单行对齐布局（头像 + 名称 + 右侧语义色胶囊状态），与全部智能体花名册及主对话进度卡完全一致；(d) 花名册标题升级为大写追踪眉标；(e) 增强子代理多轮对话分隔线至清晰 `--border` 发丝线。 | `packages/overlay/src/components/SubagentConversationPanel.tsx`, `packages/overlay/src/styles/surfaces/inspector.css` |
| 3 | **多 Agent `Parallel` 并行度滑块子菜单** | 父菜单中 `Parallel` 右侧已使用钴蓝数值胶囊 `[5]`，但悬停展开的子菜单 `.composer-parallelism-slider-header` 中数值 `5` 退化为无徽标裸数字，且下方说明文字用正文字号与滑块贴合缺乏层次分隔。 | 为 `[data-kb-slider-value-label]` 赋予与父级一致的钴蓝胶囊样式（`--accent-dim` / `--accent-fg` / `tabular-nums`），说明文字调整为 `--ui-font-caption` 并加发丝顶部分隔线。 | `packages/overlay/src/styles/surfaces/composer.css` |
| 4 | **会话顶栏 `...` 更多操作菜单** | 8 项操作（查找、3 项导出、复制诊断、置顶、重命名、归档）平铺无分组，扫视成本高。 | 使用规范 `DropdownMenu.Separator` 按语义分为「会话内查找」、「导出与诊断」、「置顶 / 重命名 / 归档」三组，建立原生桌面应用菜单节奏。 | `packages/overlay/src/components/App.tsx` |
| 5 | **交互式图表 / 产物全屏展开工作台** | 展开态（`:popover-open`）工具栏背景透明且底边仅用极淡 `--divider-soft`，导致顶栏与图表画布混为一体；`[Chart]` 类型徽标在暗色下无描边偏扁平；图表区贴近顶栏。 | 为展开态 `.msg-artifact__header` 增加 `--surface-satin` 材质底与清晰 `--border` 底部分隔线，为 `.msg-artifact__kind` 增加发丝描边，并给展开态 Vega 图表容器补充合理留白。 | `packages/overlay/src/styles/surfaces/messages.css` |
| 6 | **Right Dock 多标签栏留白与过早截断** | 仅打开 2 个可见标签时（`Review` + `Deliverab...`、`Deliverabl...` + `Screensh...`），因 `.right-dock-tab` 左右内边距偏大（左 12px、右 34px）导致标签过早省略。 | 将标签水平内边距精调为左 `--ui-gap-md`（8px）、右 `26px` 并微调图标间距，每个标签额外释放约 `12px` 文字可视宽度。 | `packages/overlay/src/styles/surfaces/workspace.css` |
| 7 | **Right Dock `Explorer` 顶栏分隔与底部快捷键栏** | `Project files` 眉标层次弱、搜索工具栏与文件树之间缺少发丝分隔线，底部键盘快捷键提示直接漂浮在树底部无边界。 | 将 `Project files` 升级为清晰大写眉标，为搜索工具栏增加底部发丝线，为 `.file-explorer-keyboard-hint` 增加顶部发丝线与微凹 `--surface-inset` 底部信息条。 | `packages/overlay/src/styles/surfaces/inspector.css` |
| 8 | **`Skill Library` 隔离告警卡、来源徽标与展开详情** | (a) 技能加载隔离告警将 `issue.kind · 超长 Windows GUID 路径` 与含重复路径的报错整段堆入 4 行纯文本，且暗色模式下 `--warn-dim` 呈浑浊橄榄褐；(b) `Built-in` / `Loaded` 因 `.oc-badge[data-tone="muted"]` 透明无框显得像散落灰字；(c) 展开详情内容与触发行之间无内凹材质区分，`builtin:browser-use` 缺少等宽芯片样式。 | (a) 利用 `Feedback` 原生 `title` 槽结构化呈现 `issue.kind` 语义代码胶囊与单行省略可选路径（悬停展示完整路径），正文保留完整原文说明并改用羽缎暖色微透底，彻底消除路径双份冗余与暗色浑浊感；(b) 为已安装技能列表中的来源徽标赋予精致微凹发丝胶囊；(c) 为展开详情面板赋予 `--surface-inset` 顶部发丝线分区并将路径标记为等宽内联芯片。 | `packages/overlay/src/components/settings/SkillMarketPanel.tsx`, `packages/overlay/src/styles/surfaces/settings.css` |

---

## 实施与验收记录

- 静态检查与构建（全部通过，0 告警阻塞）：
  - `bun run check:architecture-index` → `architecture-index ok — 20 current documents indexed, every link live`
  - `bun run --cwd packages/overlay check:css-tokens` → `CSS token entry graphs valid: 12089 references across 2 documents; 284 global tokens have an acyclic dependency graph; 61 application stylesheets and 454 application TS/TSX files conform`
  - `bun run --cwd packages/overlay check:i18n` → `check:i18n ok (2 locales, 3708 top-level keys)`
  - `bun run --cwd packages/overlay typecheck` → 通过（0 错误）
  - `bun run --cwd packages/overlay build` → `vite build` 与 `check:renderer-surface` 全部通过
- 可见窗口双主题视觉复核（Windows Node.js Playwright，`headless: false`，`1440×900 @2x`，隔离端口 `14798`）：
  - 初轮 AFTER 复核实测捕获 3 处细节瑕疵并完成二次修补与重验：
    1. `ChatComposer.tsx` `<Slider.ValueLabel />` 未挂载 `[data-kb-slider-value-label]` 属性，改为复用 `.composer-runtime-menu-value` 单源类名后，并行度子菜单 `[5]` 钴蓝数值胶囊与父菜单完全一致；
    2. Kobalte `<Select.ItemLabel>` 实际渲染为 `<div>`，将选择器修正为 `.oc-select-option[data-ui="subagent-switcher-option"] > :first-child` 后，子代理切换下拉全部状态胶囊（`Completed` / `Running` / `Idle` / `Error`）在浅/暗双主题下严格右对齐；
    3. `.skill-load-issue .oc-feedback__copy` 补充 `grid-template-columns: minmax(0, 1fr)` 与标题容器 `min-width: 0; overflow: hidden` 后，超长隔离路径严格在卡片右边界内以省略号截断。
  - 二轮 AFTER 30 张截图逐张复核全部通过：设置页底部零 HUD 遮挡、多 Agent 停靠栏顶栏等高与状态胶囊对齐、花名册眉标清晰、并行度子菜单钴蓝徽标统一、会话更多菜单三段语义分组清晰、图表展开模态框顶栏发丝分隔分明、Right Dock 标签 `Deliverables` 完整展示不截断、Explorer 顶底分区明确、Skill Library 告警卡/来源徽标/展开内凹面板在浅/暗双主题下均达标。
