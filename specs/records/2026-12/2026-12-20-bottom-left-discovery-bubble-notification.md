# 本地认证与模型发现通知迁移至左下角悬浮气泡方案

> 日期：2026-12-20
> 范围：`packages/overlay`（`components/ProviderDiscoveryBanner.tsx`、`components/App.tsx`、`styles/surfaces/{conn-banner,titlebar}.css`、`i18n/{en-US,zh-CN}.json`）与架构文档 `specs/current/architecture/07-panel.md`

## Recall

- **用户原始要求**：
  - 「这种auth信息要放在左下侧当作气泡类型的通知，现在的位置和大小影响正常使用了」（附本地认证/模型与外部 MCP 发现卡片截图）
- **硬约束与已读资料**：
  - `AGENTS.md`：单源实现，零死代码与平行挂载；双语文案（`en-US` / `zh-CN`）完整对齐；CSS 严格使用 `design-language.css` 令牌并通过 `check:css-tokens`；零 UI 自动化测试，必须通过可见浏览器 GUI（Graphical User Interface，图形用户界面）真实交互与截图人工视觉复核；提交仅包含本任务文件，不破坏工作区其他改动。
  - 已读文件：`packages/overlay/src/components/{ProviderDiscoveryBanner,App,RsiEvolutionBubbleHost}.tsx`、`packages/overlay/src/styles/surfaces/{conn-banner,titlebar,sidebar,activity,settings}.css`、`packages/overlay/src/styles/tokens/design-language.css`、`specs/current/architecture/07-panel.md`。
- **全仓搜索结果**：
  - `ProviderDiscoveryBanner` 当前仅挂载在 `App.tsx` 的 `#titlebar` `.titlebar-right` 中，保留了 `captureApiAuthority()` 与 `activeProjectDirectory()` 切换自动收起弹层逻辑；`RsiEvolutionBubbleHost` 作为右下角悬浮气泡（`--ui-z-toast`、`--surface-satin`、`--shadow-md`），左侧栏宽度为 `--ui-sidebar-width`（`256px`），底栏 `.sidebar-footer` 展示版本与在线状态。
- **验收指标**：
  1. `ProviderDiscoveryBanner` 改为页面左下角固定悬浮的紧凑气泡通知（`position: fixed`，位于左侧栏底栏上方且约束在左侧栏宽度内，侧栏收起时自动贴近左下角，打开设置时隐藏），完全不遮挡首页、消息列表、输入框或右侧停靠栏，并从 `#titlebar` 移除旧触发器与多余 `.titlebar-right` 包装。
  2. 静息态为单行圆角气泡胶囊（图标 + 状态色点 + 精简提示文案 + 单键 `×` 忽略按钮），点击气泡主体通过 Kobalte `Popover`（`placement="top-start"`）从左下角向上展开紧凑通知卡片，保留全部本地服务商与外部 MCP（Model Context Protocol，模型上下文协议）发现项的一键接入、接入后原地切换“模型现已可用 · 选用模型”、去认证、查看全部与忽略交互。
  3. `check:i18n`、`check:css-tokens`、`check:architecture-index`、`typecheck`、`overlay build` 全部通过，并经 Node.js Playwright 可见窗口（`headless: false`）在 `zh-CN` / `en-US`、Light / Dark、侧栏展开与收起、气泡点击展开/一键接入/关闭全流程截图复核通过。

---

## 一、深度分析与设计方案

1. **交互定位与布局几何**：
   - 将 `<ProviderDiscoveryBanner />` 从 `#titlebar` 移至 `App.tsx` 根层（紧邻 `<ConnectionBanner />` 与 `<RsiEvolutionBubbleHost />`，在 `!dialogStore.config.open` 时挂载），恢复 `#titlebar` 中 `<WindowControls />` 直接占第三列的简洁结构并移除 `titlebar.css` 中不再使用的 `.titlebar-right`。
   - `.discovery-bubble-host`：`position: fixed; left: var(--ui-gap-md); bottom: calc(48px * var(--ui-scale)); z-index: var(--ui-z-toast); pointer-events: none;`，使气泡紧贴左下角且位于左侧栏底栏（版本 + 在线状态）正上方；当 `#leftActivityShell[data-collapsed="true"]` 时通过 `body:has(#leftActivityShell[data-collapsed="true"]) .discovery-bubble-host` 自动下沉至 `bottom: var(--ui-gap-lg)`。
   - 气泡胶囊（`.discovery-bubble-pill`）：`pointer-events: auto`，最大宽度限制在 `min(calc(232px * var(--ui-scale)), calc(100vw - calc(24px * var(--ui-scale))))` 内，严格停留在左侧栏投影宽（`256px`）以内，绝不侵入中央对话与输入区；采用 `var(--surface-satin)`、`var(--oc-radius-pill)`、`var(--shadow-md)` 与语义态微弱边框高亮（`ready` / `activatable` / `auth` / `error`），内含同级无嵌套的两个按钮：气泡主触发器（`[inspect 图标]` + 色点 + 单行精简标签，如「发现 8 项本地认证」/「Ollama 已就绪 · 选用」）与右侧快捷关闭按钮（`×`）。
   - 展开弹层（`.oc-popover.discovery-popover`）：`placement="top-start"`、`gutter={8}`、`fitViewport`，宽 `min(calc(410px * var(--ui-scale)), calc(100vw - calc(24px * var(--ui-scale))))`、高上限 `min(calc(380px * var(--ui-scale)), 62vh)`，从左下气泡平稳向上展开；内部复用完整发现列表、原地接入就绪回执、外部 MCP 一键导入及错误提示，并保留作用域切换自动收起。

---

## 二、验证计划

1. **静态与构建门禁**：`bun run --cwd packages/overlay check:i18n`、`check:css-tokens`、`typecheck`、`build` 及 `bun run check:architecture-index`。
2. **可见窗口 GUI 交互与人工截图验收**：使用 Node.js Playwright 有界面模式（`headless: false`）在隔离 `OPENCORVUS_HOME` 开发服务上验证并逐张审阅 `zh-CN` Light、`en-US` Dark、气泡展开、接入 Ollama 原地翻转为“模型现已可用”并选用、侧栏收起状态以及气泡一键关闭后的截图。

---

## 三、验收记录

1. **静态与构建门禁**：
   - `bun run --cwd packages/overlay check:i18n`（2 locales、5267 top-level keys）、`check:css-tokens`（14067 references valid）、`check:architecture-index`（21 current documents indexed）、`typecheck` 与 `build`（含 `check:renderer-surface`）全部 0 错误通过。
2. **可见窗口真实交互与人工视觉复核**：
   - `zh-CN` Light、`en-US` Dark 首页：左下角悬浮气泡（`[🔍 ● 本地认证与模型 9 ×]` / `[🔍 ● Local auth & models 8 ×]`）与左侧栏 `v0.2.4` 左边缘对齐，紧邻底栏正上方，对中央主标题、输入框与对话区 0 遮挡；
   - 点击气泡后 `Popover` 从左下角向上平稳展开（宽 `448px`、高上限 `380px`），中英文顶栏与全部服务商行（含 `Ollama`「接入本地模型」与接入后原地切换的「选用 `qwen3-coder:8b`」）均单行对齐无折行，且左下角气泡实时同步为「`Ollama (Local) 已就绪`」；
   - 收起左侧栏后气泡自动平稳下沉贴合左下角，点击气泡右侧 `×` 可一键全部忽略并收起。

