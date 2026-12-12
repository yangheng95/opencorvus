# 极简扁平圆角与黑白双色主题体系重构方案

> 日期：2026-12-12
> 范围：`packages/transport-protocol`、`packages/overlay`（CSS Token/Primitive/Surface、HTML 入口、主题注册表、原生菜单、设置外观页、双语词表、Token 检查器、测试）、`packages/overlay/src-tauri`（Tauri 原生菜单、启动背景色与设置校验）、`specs/current/architecture/overlay-typography.md`

## Recall

### 1. 用户原始要求
- 2026-12-12：`UI 不够扁平，不够圆角，配色不够讲究，只留黑白两个主题色`
- 关联上下文约束：
  - 延续克制用色原则：颜色仅克制地用于语义状态（成功/警告/错误/Diff 增删）等极小区域，主界面与主操作回归精致黑白单色工作台美学。
  - 完整支持中英双语（`en-US` / `zh-CN`）。

### 2. 硬约束（`AGENTS.md` & `specs/current/architecture/`）
- 每项能力只能有一个当前实现与一个事实来源：彻底删除多余的 5 套主题（`vscode-dark`、`ivory`、`sage`、`mist`、`graphite`），仅保留 `light` 与 `dark` 两套主题色以及跟随系统切换的 `system` 策略；不留兼容层、死样式、死菜单项或死 i18n 键。
- 严格遵守 `check:css-tokens`（双主题调色板完全对称、无孤立引用、字号/行高/间距/动效全部消费规范 Token）、`check:i18n`、`check:architecture-index`、`typecheck` 与 `build`。
- 禁止新增或运行任何 UI 自动化测试；必须使用隔离服务 + Windows Node.js Playwright 有界面（`headless: false`）2x 实拍 Light 与 Dark 多页面（对话、主页、设置外观、View 菜单、命令面板）并人工逐张复核。
- 保留共享工作区内其他并行任务的全部未提交改动；只修改和提交本任务文件。

### 3. 已读资料与全仓检索结果
- 全仓搜索 `OVERLAY_THEME_IDS`、`vscode-dark`、`ivory`、`sage`、`mist`、`graphite` 命中并核查全部定义与调用点：
  - 协议与测试：`packages/transport-protocol/src/index.ts`、`packages/transport-protocol/test/contract.test.ts`
  - Overlay 主题注册与菜单：`packages/overlay/src/services/theme-registry.ts`、`theme.ts`、`native-menu.ts`、`components/titlebar/TitlebarMenubar.tsx`、`components/settings/AppearancePanel.tsx`、`components/CommandPalette.tsx`
  - 入口与双语：`packages/overlay/src/index.html`、`native-menu.html`、`i18n/en-US.json`、`i18n/zh-CN.json`
  - 样式与检查器：`packages/overlay/src/styles/cascade/{light,dark,vscode-dark,ivory,sage,mist,graphite}.css`、`styles/tokens/design-language.css`、`styles/surfaces/{titlebar,settings,sidebar,messages,mailbox,automations,mission-board}.css`、`styles/primitives/{button,selection-control,slider,text-field,segmented-control}.css`、`script/check-css-token-usage.ts`
  - Tauri 宿主：`packages/overlay/src-tauri/src/main.rs`（启动背景色常量、`validate_overlay_settings`、macOS 原生菜单及 Rust 单测）
  - Overlay 测试：`packages/overlay/test/server-base-url.test.ts`、`settings-save-transaction.test.ts`
  - 架构文档：`specs/current/architecture/overlay-typography.md`
- 全仓搜索 `surface-highlight-bevel`、`surface-satin`、`shadow-pill`、`shadow-canvas`、`linear-gradient`、`radial-gradient`、`inset 0 1px` 确认全部残留拟物渐变、顶缘高光斜边和内嵌阴影位置。

---

## 问题根因分析与影响面

1. **不够扁平的根因**：
   - `light.css` 与 `dark.css` 仍在全局定义 `--surface-satin` 纵向渐变、`--surface-highlight-bevel` 顶缘白光斜边、`--shadow-pill` 凸起按钮阴影与 `--shadow`/`--shadow-canvas` 卡片/画布投影，被 80+ 处卡片、设置组、侧栏、按钮与分段控件继承。
   - `button.css`、`selection-control.css`、`slider.css`、`text-field.css` 与 `index.html` 启动屏存在局部 `linear-gradient`、`radial-gradient`、蓝色发光投影与 `inset 0 1px` 内阴影。
2. **不够圆角的根因**：
   - `design-language.css` 当前圆角阶梯偏保守（`6/8/10/14/18/20/22px`），按钮、输入框、侧栏行与分段控件仅 `10px`，卡片/弹层 `14px`，主画布 `20px`，整体偏硬朗方正。
3. **配色不够讲究且主题臃肿的根因**：
   - 现有 `dark.css` 表面偏高饱和藏青蓝（`#1d2230` / `#262c3e`）配亮宝蓝渐变主按钮（`#567bff`），`light.css` 偏冷灰蓝（`#f3f5f8` / `#eef1f6`）配高饱和钴蓝（`#2946d3`），缺乏高级建筑感黑白克制美学。
   - 同时维护 7 套静态调色板（含 `vscode-dark`、`ivory`、`sage`、`mist`、`graphite`），分散设计打磨并让主题选择器显得杂乱。
4. **影响面**：跨 `transport-protocol`、`overlay` 前端与 `src-tauri` 原生壳的主题 ID 集合（从 8 项收敛为 `dark` / `light` / `system` 3 项，对应 2 套黑白调色板）；无数据库 schema 或 HTTP API 路由改动。

---

## 实施方案

### 1. 主题收敛：仅保留黑白双色主题（`light`、`dark` + OS 同步 `system`）
- 删除 5 个多余主题样式表：`vscode-dark.css`、`ivory.css`、`sage.css`、`mist.css`、`graphite.css`。
- 同步收敛唯一事实源：
  - `packages/transport-protocol/src/index.ts`：`OVERLAY_THEME_IDS = ["dark", "light", "system"] as const`。
  - `packages/overlay/src/services/theme-registry.ts`：选项收敛为 `light`、`dark`、`system`。
  - `packages/overlay/src/services/native-menu.ts`、`TitlebarMenubar.tsx`、`src-tauri/src/main.rs`：删除 5 个多余主题菜单项、启动背景色分支与校验项，更新 `OVERLAY_STARTUP_SURFACE_DARK` 对齐新暗色画布 `#131315`。
  - `index.html`、`native-menu.html`、`design-language.css`、`titlebar.css`、`settings.css`、`en-US.json`、`zh-CN.json`、`check-css-token-usage.ts` 及 `overlay-typography.md` 同步清理多余主题引用。
  - 更新 `contract.test.ts`、`server-base-url.test.ts`、`settings-save-transaction.test.ts` 与 `main.rs` 单元测试至当前双色主题契约。

### 2. 讲究的黑白单色配色体系（Gallery Paper 白 + Carbon Matte 黑）
- **浅色主题 `light.css`（纯建筑白 / 纸面质感）**：
  - 零蓝灰偏移中性层级：`--bg/--rail-surface/--chrome: #f6f6f7`、`--chat-canvas/--surface/--dialog-bg: #ffffff`、`--surface-inset: #f1f1f3`、`--surface-hover: #e9e9ec`、`--surface-pill-active: #ffffff`。
  - 纯黑中性半透明发丝线：`--border: rgb(0 0 0 / 0.08)`、`--border-strong: rgb(0 0 0 / 0.14)`、`--border-hover: rgb(0 0 0 / 0.2)`、`--divider-soft: rgb(0 0 0 / 0.055)`。
  - 碳墨字阶：`--text-strong: #111113`、`--text: #27272a`、`--text-soft: #52525b`、`--text-muted: #71717a`（均达 WCAG AA/AAA）。
  - 单色墨黑主强调：`--accent: #18181b`、`--accent-hover: #2e2e33`、`--text-on-accent: #ffffff`、`--accent-dim: rgb(24 24 27 / 0.07)`、`--accent-ring: rgb(24 24 27 / 0.18)`。
  - 克制语义状态色仅用于点状/文字/Diff：`--good: #15803d`、`--warn: #b45309`、`--bad: #dc2626`、`--info: #2563eb`。
- **暗色主题 `dark.css`（纯哑光曜石黑 / 碳灰质感）**：
  - 零藏青蓝偏移中性层级：`--bg/--rail-surface/--chrome: #0c0c0d`、`--chat-canvas: #131315`、`--surface: #19191c`、`--surface-inset: #1e1e22`、`--surface-strong/--dialog-bg/--menu-panel-bg: #1f1f23`、`--surface-hover: #27272c`、`--surface-pill-active: #27272c`。
  - 纯白中性半透明发丝线：`--border: rgb(255 255 255 / 0.08)`、`--border-strong: rgb(255 255 255 / 0.14)`、`--border-hover: rgb(255 255 255 / 0.2)`、`--divider-soft: rgb(255 255 255 / 0.06)`。
  - 柔白字阶：`--text-strong: #f4f4f5`、`--text: #dedee2`、`--text-soft: #a1a1aa`、`--text-muted: #7b7b85`。
  - 单色粉白主强调：`--accent: #f4f4f5`、`--accent-hover: #ffffff`、`--text-on-accent: #0c0c0d`、`--accent-dim: rgb(244 244 245 / 0.1)`、`--accent-ring: rgb(244 244 245 / 0.24)`。
  - 克制语义状态色：`--good: #4ade80`、`--warn: #fbbf24`、`--bad: #f87171`、`--info: #60a5fa`。

### 3. 彻底扁平化材质（零渐变、零高光斜边、零常规投影）
- `light.css` & `dark.css`：
  - `--surface-satin: var(--surface);`
  - `--surface-highlight-bevel: 0 0 0 0 transparent;`
  - `--shadow: 0 0 0 0 transparent;`、`--shadow-pill: 0 0 0 0 transparent;`、`--shadow-canvas: 0 0 0 0 transparent;`（使用透明 0 阴影保持所有多阴影逗号列表语法有效，同时不绘制任何像素）。
  - 仅保留悬浮层克制弥散影：`--shadow-md`（弹出菜单）、`--shadow-lg`（模态框/命令面板）。
- 控件原语与表面清零残留立体效果：
  - `button.css`：主强调与危险按钮改为纯平色块，去渐变、去蓝光晕与 `inset 0 1px` 顶高光。
  - `selection-control.css`：复选框与开关去渐变、去内阴影，选中态开关滑块采用 `var(--text-on-accent)`（确保暗色白轨配黑滑块 16.5:1 对比），复选框保持 `calc(5px * var(--ui-scale))` 清晰方圆角区别于单选圆点。
  - `slider.css` & `mailbox.css`：进度条/滑块填充改为纯平 `var(--accent)`，滑块圆钮采用纯平双色环（`var(--surface)` + `var(--accent)` 描边）。
  - `text-field.css`、`automations.css`、`mission-board.css`、`settings.css`、`sidebar.css`、`messages.css`、`index.html`：清除输入框内阴影、卡片装饰渐变、侧栏按钮悬停重影、主题卡悬停位移动画与启动屏倾斜渐变阴影；设置外观页改为规整 3 列扁平大圆角主题卡（`浅色 / 深色 / 跟随系统`）。

### 4. 同心大圆角阶梯升级（`design-language.css`）
- 升级全局单一圆角阶梯并严守 `R_inner = R_outer - pad` 同心光学关系：
  - `--oc-radius-xs: 8px`（微型标签/芯片/焦点环）
  - `--oc-radius-sm: 10px`（菜单项、文件行、预览窗、分段滑块）
  - `--oc-radius-soft: 12px`（按钮、输入框、侧栏导航行、下拉触发器、分段轨道）
  - `--oc-radius-medium: 16px`（卡片、设置分组、弹出菜单、代码块、变更卡）
  - `--oc-radius-large: 20px`（用户气泡、大内容面板、文件比较区）
  - `--oc-radius-xl: 24px`（主悬浮画布、模态对话框）
  - `--oc-radius-2xl: 26px`（底部主输入壳、命令面板）
  - `--oc-radius-pill: 999px`（胶囊与圆形按钮）
- `titlebar.css`：主题菜单色块改为圆形（`--oc-radius-pill`）单色双拼徽章。

---

## 验收清单

1. `bun test packages/transport-protocol/test/contract.test.ts packages/overlay/test/server-base-url.test.ts packages/overlay/test/settings-save-transaction.test.ts packages/overlay/test/i18n-catalog-contract.test.ts`
2. `bun run check:architecture-index`、`bun run --cwd packages/overlay check:i18n`、`bun run --cwd packages/overlay check:css-tokens`
3. `bun run --cwd packages/transport-protocol typecheck`、`bun run --cwd packages/overlay typecheck`、`bun run --cwd packages/overlay build`
4. 如本机可用 Cargo，运行 `cargo test` 校验 `src-tauri` 主题设置单测。
5. 隔离端口 2x 有界面实拍 Light 与 Dark（主页、对话流、设置外观页、View 菜单、命令面板）并人工逐张复核。
