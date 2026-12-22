# 安装 OpenCorvus 后主动提示用户安装真实浏览器插件方案

- 日期：2026-12-23
- 状态：已完成并通过验收
- 关联架构：[07 — Overlay Panels And Task Evidence](../../current/architecture/07-panel.md)、[OpenCorvus 真实浏览器扩展插件架构设计](2026-12-19-real-browser-extension-plugin.md)、[本地认证与模型发现通知迁移至左下角悬浮气泡方案](2026-12-20-bottom-left-discovery-bubble-notification.md)

## Recall

- **用户原始要求**：「安装opencorvus后要主动提示用户安装浏览器插件」。
- **验收指标**：
  1. 新装 OpenCorvus 首次启动（本地真实浏览器插件尚未安装，或已落盘但尚未在浏览器加载连接）时，应用界面左下角通知区主动展示清晰、非遮挡的安装引导提示，无需用户自行摸索进入设置页。
  2. 用户可在提示卡片上直接点击「一键安装」，立即调用单一事实源安装链路落盘插件文件、自动复制目录路径并切入真实浏览器模式，同时向上弹出非模态 `Popover` 展示完整的加载步骤（目录路径复制、打开目录、下载 `.zip`、`chrome://extensions` / `edge://extensions` 一键复制与实时等待连接状态）及跳转「设置 → 浏览器与桌面」快捷入口。
  3. 提示与已有的 `ProviderDiscoveryBanner`（本地认证与模型发现气泡）在同一左下角通知栈内有序堆叠，展开侧栏时垂直排列在左侧栏宽度内、折叠侧栏时自动收窄为单行水平胶囊，不遮挡首页、对话流、输入框、任务看板或右侧停靠栏。
  4. 用户点击关闭（`×`）后通过 `localStorage` 持久化忽略，且立即停止后台状态监控（零空闲轮询）；一旦插件成功连接浏览器，弹窗关闭后提示自动退场并停止监控。
  5. 若连接的是不允许管理本地插件的远端服务端（`GET /global/browser-extension/status` 初始读取失败），不弹出误导性提示且自动停止重试轮询。
  6. 命令行安装脚本 `install` 安装完成后同步输出真实浏览器插件安装引导提示。
  7. 完整覆盖中英文国际化（`zh-CN` / `en-US`）与 CSS 设计令牌检查、纯函数单元测试、叠加层类型检查与构建，以及真实可见窗口（`headless: false`）端到端截图人工视觉验收。
- **硬约束**：
  - 单一事实源：严禁复制插件安装、路径复制、配置刷新或轮询状态机逻辑；复用 `BrowserExtensionCard` 与共享引用计数监控 `createBrowserExtensionMonitor`。
  - 禁止新增、修改或运行任何 UI（User Interface，用户界面）自动化测试；仅新增 `utils/browser-extension.ts` 纯函数正向契约单元测试，界面验收必须通过 Node.js 启动可见 Playwright 窗口交互并人工查阅全部截图。
  - 所有用户可见文本、按钮、提示和无障碍名称必须同步接入 `zh-CN.json` 与 `en-US.json`。
  - 保留共享工作区内其他并行任务的 4 个无关未提交改动（`ChangesPanel.tsx`、`GitDrawers.tsx`、`workspace-search-model.tsx`、`editor-review.css`），禁止修改、暂存或回退。
  - 严禁操作或重启用户正在使用的 OpenCorvus 进程、窗口或生产数据库；验证使用隔离 `OPENCORVUS_HOME` 与独立本地端口。
- **已读资料与全仓搜索结果**：
  - `packages/opencorvus/src/server/routes/browser-extension.ts`：已提供本地 `GET /global/browser-extension/status`、`POST /global/browser-extension/install`、`POST /global/browser-extension/reveal`、`GET /global/browser-extension/download`。
  - `packages/overlay/src/components/BrowserExtensionCard.tsx`：已实现单例引用计数 `createBrowserExtensionMonitor(enabled)`、`BrowserExtensionCard`（当前支持 `variant?: "settings" | "dock"`）。
  - `packages/overlay/src/utils/browser-extension.ts` 与 `packages/overlay/test/browser-extension.test.ts`：已有纯函数状态投影 `deriveBrowserExtensionState`、路径/页面格式化与单元测试。
  - `packages/overlay/src/components/App.tsx`、`ProviderDiscoveryBanner.tsx`、`packages/overlay/src/styles/surfaces/conn-banner.css`：已有左下角浮动通知区 `#providerDiscoveryBubbleHost`（设置弹窗打开时隐藏、折叠侧栏时避让输入框与全局停靠栏）。
  - `packages/overlay/src/store/dialog.ts` 与 `config-dialog-control.ts`：`openConfigDialog("browser-computer")` 可直达「浏览器与桌面」设置页。
  - `install` 与 `script/wave40-install.test.ts`：根安装脚本结尾输出快速上手说明，测试不锁定精确标准输出文本。

## 问题深度与影响面分析

1. **可观察现象**：安装并启动 OpenCorvus 后，真实浏览器扩展插件（Real Browser Plugin）入口仅隐藏在「设置 → 浏览器与桌面」以及右侧栏浏览器预览的实时模式子菜单中；首次安装的用户看不到任何主动引导，容易误以为只能使用无登录态的隔离浏览器。
2. **直接触发点与控制流根因**：
   - `App.tsx` 中的左下角通知宿主 `#providerDiscoveryBubbleHost` 当前仅挂载 `<ProviderDiscoveryBanner />`（负责本地大模型凭据、API Key 与外部 MCP 发现），未订阅本机浏览器插件安装状态。
   - `install` 命令行安装脚本在安装完成后的引导文案仅提示运行 `opencorvus` 与访问文档，未告知用户可安装真实浏览器插件以复用已登录 Chrome / Edge 会话。
3. **公共契约与影响面**：
   - **叠加层组件层**：
     - 将 `#providerDiscoveryBubbleHost` 升级为统一左下角通知栈 `.discovery-bubble-stack`，由其统一拥有固定定位与堆叠间距，`ProviderDiscoveryBanner` 去除独立的 `position: fixed`，避免两类通知重叠。
     - 新增 `BrowserExtensionInstallPrompt.tsx`，挂载于 `#providerDiscoveryBubbleHost` 内（与 `ProviderDiscoveryBanner` 一同在 `!dialogStore.config.open` 时显示）。
     - `BrowserExtensionCard.tsx` 扩展 `variant?: "settings" | "dock" | "prompt"` 与可选 `onOpenSettings?: () => void`，并将一键安装流程（`installBrowserExtension` + `publish` + `syncMode` + 剪贴板复制路径 + 反馈通知）收敛到共享 `extensionFeed.install(enableMode)`，确保卡片与左下角提示共享单一安装实现，避免双源。
     - 优化 `extensionFeed` 轮询节拍：`waiting_connection` 保持 `2000ms` 快速感知浏览器加载，`connected`/`paused` 保持 `5000ms`，`not_installed` 降频至 `10000ms`（结合窗口 `focus` 即时刷新与同页 `publish` 零延迟同步）。
   - **纯函数与持久化层**：
     - 在 `packages/overlay/src/utils/browser-extension.ts` 新增纯函数：
       - `BROWSER_EXTENSION_PROMPT_DISMISSED_KEY = "opencorvus.browser_extension_prompt.dismissed.v1"`
       - `readBrowserExtensionPromptDismissed(storage?)`
       - `dismissBrowserExtensionPrompt(storage?)`
       - `shouldMonitorBrowserExtensionPrompt(input)`
       - `shouldShowBrowserExtensionPrompt(input)`
     - 不涉及数据库 schema 变更或迁移，仅使用可安全降级的客户端 `localStorage` 忽略标记。
   - **样式与国际化层**：
     - `packages/overlay/src/styles/surfaces/conn-banner.css`：定义 `.discovery-bubble-stack`、`.browser-ext-prompt-host`、`.browser-ext-prompt-card`、折叠侧栏单行胶囊态与 `.browser-extension-popover`，严格遵守设计令牌梯队（无硬编码颜色、字号、字重、间距或非规范时长）。
     - `packages/overlay/src/styles/surfaces/inspector.05.01-browser.css`：补充 `.browser-extension[data-variant="prompt"]` 紧凑排版微调。
     - `packages/overlay/src/i18n/zh-CN.json` 与 `packages/overlay/src/i18n/en-US.json`：对称新增 `browser_extension.prompt.*` 双语键。
   - **安装脚本层**：
     - 根目录 `install` 结尾增加 1 行清晰提示，引导用户在应用内首次启动提示或「Settings → Browser & Computer」安装真实浏览器插件。
   - **无副作用排除项**：不修改后端路由或 SDK 契约（现有 `/global/browser-extension/*` 路由已完备）；不触碰 `BrowserComputerPanel` 与 `BrowserPreviewPanel` 的既有契约。

## 实施方案

1. **工具函数与测试（`utils/browser-extension.ts` + `test/browser-extension.test.ts`）**：
   - 实现 `localStorage` 读写与状态判定纯函数，覆盖未安装、等待加载、已连接自动退场、弹窗打开期间保留已连接反馈、手动关闭后持久忽略并停止监控、以及远端不可用停止监控等状态矩阵。
2. **共享安装执行与卡片扩展（`BrowserExtensionCard.tsx`）**：
   - 在 `extensionFeed` 上提供统一 `install(enableMode)`、`feedback` 与 `clearFeedback()`；卡片与提示气泡共用同一实现。
   - `BrowserExtensionCard` 支持 `variant="prompt"` 与可选 `onOpenSettings`，在弹窗头部展示「设置」跳转按钮。
3. **主动引导组件（`BrowserExtensionInstallPrompt.tsx` + `App.tsx`）**：
   - 展开侧栏时呈现精简无边框磨砂卡片（地球图标、状态圆点、标题、一行收益说明、主按钮「一键安装 / 查看步骤」、次按钮「详情 / 设置」与关闭 `×`）。
   - 点击「一键安装」直接落盘并复制路径，完成后自动展开向上 `Popover` 展示 `<BrowserExtensionCard variant="prompt" />`。
   - 折叠侧栏时通过纯 CSS 响应式切换为与 `ProviderDiscoveryBanner` 等高（`34px`）的单行胶囊并与之横向并排，保持零遮挡。
   - 监听 `captureApiAuthority()` 变化时重置 `popoverOpen` / `statusUnavailable` 状态，避免跨连接残留。
4. **样式、双语与 CLI 安装提示**：
   - 更新 `conn-banner.css`、`inspector.05.01-browser.css`、`zh-CN.json`、`en-US.json` 与根 `install`。

## 验证计划

1. **静态与单元检查**：
   - `bun run --cwd packages/overlay check:i18n`
   - `bun run --cwd packages/overlay check:css-tokens`
   - `$env:BUN_OPTIONS="--timeout=60000"; bun test packages/overlay/test/browser-extension.test.ts packages/overlay/test/browser-dock.test.ts script/wave40-install.test.ts`
   - `bun run --cwd packages/overlay typecheck`
   - `bun run --cwd packages/overlay build`
   - `bun run check:architecture-index`
2. **真实可见 GUI 端到端视觉验收（Node.js Playwright `headless: false`）**：
   - 使用隔离 `OPENCORVUS_HOME` 在独立端口启动本地 OpenCorvus 开发服务器并打开 `http://127.0.0.1:<port>/ui`。
   - 场景 1（`zh-CN` 浅色，首次安装展开侧栏）：核验主动提示卡片出现、与左侧栏及本地发现气泡有序堆叠、无任何重叠或裁切。
   - 场景 2（一键安装交互）：在提示卡片直接点击「一键安装」，核验真实请求 `POST /global/browser-extension/install` 成功、向上弹出 `Popover` 显示安装成功确认、本机目录路径、打开目录/下载 `.zip`、`chrome://extensions` / `edge://extensions` 复制按钮与实时等待连接状态；关闭弹窗后卡片切为「完成浏览器插件加载」状态。
   - 场景 3（折叠侧栏）：折叠左侧栏，核验提示自动收窄为单行胶囊，与输入框及发现气泡无遮挡。
   - 场景 4（`en-US` 深色主题）：切换至英文与深色主题，核验全量英文翻译无漏译、对比度与层次清晰。
   - 场景 5（关闭持久化与零控制台报错）：点击关闭按钮，刷新页面确认提示不再弹出，且全过程零 `console.error` / `pageerror`。
   - 使用 `read_file` 人工审阅全部截图，记录真实视觉复核结果。

## 验收记录

1. **静态与单元测试验证**：
   - `bun run --cwd packages/overlay check:i18n`：`check:i18n ok (2 locales, 5392 top-level keys)`。
   - `bun run --cwd packages/overlay check:css-tokens`：通过（`13850 references across 2 documents; 287 global tokens; 116 application stylesheets; 791 application TS/TSX files` 全部符合设计令牌与对比度约束）。
   - `bun test packages/overlay/test/browser-extension.test.ts packages/overlay/test/browser-dock.test.ts script/wave40-install.test.ts`：`15 pass / 0 fail / 61 expect()`。
   - `bun run --cwd packages/overlay typecheck`：退出码 `0`。
   - `bun run --cwd packages/overlay build`：`vite build` 与 `check:renderer-surface` 均通过。
   - `bun run check:architecture-index`：`architecture-index ok — 21 current documents indexed, every link live`。
2. **真实可见窗口 GUI 端到端人工视觉验收（隔离 `OPENCORVUS_HOME`，`http://127.0.0.1:15971/ui`，Node.js Playwright `headless: false`，`1480×920`）**：
   - 场景 1（`zh-CN` 浅色展开侧栏）：首次启动自动出现「安装浏览器插件」卡片，几何坐标 `x=18, w=220` 与左侧栏导航选中项完全左右对称对齐（`256px` 侧栏内左右各留 `18px`），垂直堆叠于「本地认证与模型 9」之上，与底栏及主画布零重叠。
   - 场景 2（卡片「一键安装」）：真实调用 `POST /global/browser-extension/install`（HTTP 200），自动向上弹出 `Popover` 显示绿色确认「插件文件已安装，目录路径已复制。」、隔离目录路径、打开目录、下载 `.zip`、`chrome://extensions` / `edge://extensions` 复制按钮、三步引导、等待连接状态及最右侧「卸载插件」管理行。
   - 场景 3（关闭弹层后等待加载态）：卡片自动切换为琥珀圆点「完成浏览器插件加载」与「加载步骤」「设置」按钮。
   - 场景 4（折叠侧栏）：卡片自动收窄为 `34px` 单行胶囊（`x=18, w=169, h=34`），与「本地认证与模型 9」（`x=191, w=169, h=34`）以 `4px` 间距水平并排于左下角，描述与按钮行自动隐藏，零遮挡。
   - 场景 5（点击「设置」）：直达「设置 → 浏览器与桌面」且默认浏览器运行模式已切至「真实浏览器插件」，设置页打开期间左下角提示自动隐藏。
   - 场景 6（`en-US` 深色主题）：卡片与弹层全量英文无漏译，深色磨砂卡片与高对比主按钮视觉层次清晰。
   - 场景 7（点击 `×` 关闭并刷新页面）：`localStorage["opencorvus.browser_extension_prompt.dismissed.v1"] = "1"` 持久化生效，刷新后提示不再弹出且 3 秒观察期内 `/global/browser-extension/*` 请求数为 `0`；全流程 `console.error = 0`、`pageerror = 0`。
   - 人工复核首轮截图时发现左缩进偏右 `8px` 与弹层底部「卸载插件」未右对齐两处细节，已在第二轮完成修复、重建并重新截全量 8 张图人工复核通过。
