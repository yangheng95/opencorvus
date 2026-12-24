# 真实浏览器免插件直连卡死根因修复（过滤式 `NativeCdpBridge`）与右侧「浏览器」面板按需显示重构方案

- **日期**：2026-12-24
- **状态**：已验收
- **关联架构**：[04 — 扩展入口](../../current/architecture/04-extensions.md)、[07 — Overlay Panels And Task Evidence](../../current/architecture/07-panel.md)、[Chrome / Edge 144+ 原生免插件直连方案](2026-12-24-native-remote-debugging-ci-fixes-and-release-0.3.9.md)

---

## Recall

- **用户原始反馈与确认现象**：
  1. 「没用，根本连不上」→ 经确认具体现象：**OpenCorvus 检测到了本机浏览器远程调试，但点击「启用 / 打开真实浏览器」后连不上、一直转圈或无反应**。
  2. 「而且这个browser页面太乱了」→ 经确认具体范围与设计要求：**右侧停靠栏的「浏览器」面板（顶部多排切换条、工具栏与引导卡片堆叠太乱），要求按需显示，明确排好显示优先级与回退策略**。
- **实测复现与代码取证根因**：
  1. **Playwright `CRBrowser.connect` 在真实日常浏览器上的冻结/休眠标签页死锁（核心根因，已在真实 Chrome 159.0.8154.113 实测复现）**：
     - 查阅 `packages/opencorvus/node_modules/playwright-core/lib/coreBundle.js`（`CRBrowser.connect`）证实：直接调用 `chromium.connectOverCDP(wsUrl)` 会立即发送 `Target.setAutoAttach({ autoAttach: true, waitForDebuggerOnStart: true, flatten: true })` 并执行 `await browser._waitForAllPagesToBeInitialized()`，强制附加并等待浏览器内**全部已有标签页**完成初始化。
     - 真实日常 Chrome 144+/159 默认启用内存节省程序（Memory Saver），后台存在大量休眠/丢弃（discarded）或阻塞标签页；只要任意一个后台标签页未响应初始 Chrome DevTools Protocol（CDP，浏览器调试协议）指令，`connectOverCDP` 便会死锁直至 45 秒超时。
     - 在本机真实 Chrome `159.0.8154.113` 实测对照：存在 1 个阻塞后台标签页时，直连 `chromium.connectOverCDP` 在 4035ms 超时必败；而经过仅附加新建/派生目标的过滤式 `NativeCdpBridge` 连接仅耗时 **43ms**，截图、导航与历史读取均一次成功。
  2. **缺乏 `noDefaults: true`、代理旁路、IPv6 回环探活与真实错误穿透**：
     - `BrowserRuntime.connectPlaywrightBrowserOverCdpInNodeProcess` 仅对 `extension` 传入 `noDefaults: true`，未对 `remote_debugging` 开启，导致 Playwright 向用户默认上下文下发默认覆写；
     - `catch (error) { void error; ... }` 吞掉了真实底层异常，排障与界面均无法得知究竟是等待浏览器「允许」超时、代理拦截、还是拒绝连接；
     - `parseDevToolsActivePort` 拒绝单行 `DevToolsActivePort`（上游 Playwright 默认路径 `/devtools/browser`），`probeLoopbackTcpPort` 仅探测 `127.0.0.1` 而忽略 `[::1]`，且未覆盖 Beta/Dev/Canary 通道；
     - `BrowserExtensionCard` 在 `live.opening()` 期间仍每 2–3 秒向 `DevToolsActivePort` 发起原始 TCP 探活，且等待用户在后台 Chrome 窗口点击「允许远程调试」时界面无任何提示。
  3. **前端状态脱节与「点启用无反应」**：
     - `enableNativeRemoteDebugging` 仅写入全局配置（`patchGlobalConfig`），当当前项目配置覆盖了 `browser.mode` 时有效模式不会切换；且在右侧栏点击「启用」后不会立即建立连接，仍需二次点击；
     - 用户在开启远程调试前若曾点击「真实浏览器」，`chosenTarget` 会被永久锁死在 `"extension"`，导致 `liveEnabled()` 持续为 `false`、地址栏回车毫无反应；
     - `live.opening()` 失败后 `stageView` 立即弹回 `BrowserExtensionCard`，缺乏带真实诊断与一键回退的舞台错误态；`requestAddressNavigation` 在 `remote_debugging` 下未保持原生视口。
  4. **右侧停靠栏「浏览器」面板信息过载**：
     - 顶部长期堆叠 3–5 排控件（引擎切换条 + 6 个图标 + 目标切换条 + 地址栏 + 重复的本地端口条 + 书签条 + 实时状态条 + 视口预设条），舞台内部卡片又叠加 2 层分段控件（连接方式 + 浏览器选择），导致 480px 窄栏极度拥挤。
- **硬约束**：
  - 单一事实源、零外部依赖新增（`NativeCdpBridge` 仅使用 Node.js 内置 `node:net`、`node:http`、`node:crypto`），绝不通过系统代理转发回环流量；
  - 严守显式浏览器边界与非破坏性断开（仅关闭 OpenCorvus 创建的标签页，绝不关闭用户浏览器或原有标签页）；
  - 全双语（`zh-CN` / `en-US`）与 CSS 令牌合规；禁止 UI 自动化测试，必须通过真实 Chrome 159 与可见桌面 GUI（Node.js Playwright `headless: false`）逐张审阅截图验收；
  - 保留共享工作区中其他并行任务的未提交文件原样不动。

---

## 一、实施方案

### 1.1 后端：零依赖过滤式 `NativeCdpBridge` 与直连全面加固
1. **新增 `packages/opencorvus/src/browser/runtime/native-cdp-bridge.ts`**：
   - 使用 Node.js 原生 `node:net` + `node:http` + `node:crypto` 实现回环专用 RFC 6455 WebSocket 客户端（彻底免疫 `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` 系统代理劫持，透出精确 HTTP 升级状态码与底层套接字错误）及一次性令牌保护的回环本地桥接服务（`ws://127.0.0.1:0/<token>`）；
   - `openNativeRemoteDebuggingBridge({ endpointURL, timeoutMs })`：
     - 先直连 Chrome `DevToolsActivePort` 并发送 `Browser.getVersion` 触发并等待 Chrome 原生「允许远程调试」授权确认；
     - 开启 `Target.setDiscoverTargets({ discover: true })`；
     - 拦截 Playwright 发出的浏览器级 `Target.setAutoAttach`，立即返回 `{}`，彻底避免附加用户浏览器内几十上百个休眠/阻塞既有标签页；
     - 拦截 `Target.createTarget` 登记受管 `targetId` 并通过 `Target.attachToTarget({ targetId, flatten: true })` 仅附加新建标签页；监听 `Target.targetCreated` 自动附加由受管标签页派生的弹窗（`openerId ∈ ownedTargetIds`）与子会话（OOPIF/Worker），过滤无关用户标签页事件；
     - 关闭时原子销毁上游 WebSocket 与本地桥接监听，不关闭用户浏览器与既有标签页。
2. **加固 `packages/opencorvus/src/browser/runtime/index.ts`**：
   - `parseDevToolsActivePort` 兼容单行端口（缺省路径 `/devtools/browser`）与双行端口+路径，忽略尾随空行；
   - `probeLoopbackHost(port)` 并行探测 `127.0.0.1` 与 `::1`，按实际可达回环主机组装 `endpointURL`；
   - `resolveDefaultBrowserUserDataDirs` 补充 Chrome / Edge 的 Beta、Dev、Canary（SxS）默认目录；
   - `connectPlaywrightBrowserOverCdpInNodeProcess` 为 `remote_debugging` 启用 `noDefaults: true`，并在抛出 `RuntimeError` 时保留真实底层原因（不再 `void error` 吞错）；
   - `connectPlaywrightBrowserToNativeRemoteDebuggingInNodeProcess` 接入 `openNativeRemoteDebuggingBridge`，释放传输层时同步关闭 Playwright 句柄与桥接器。

### 1.2 前端：右侧停靠栏「浏览器」面板按需显示、优先级与回退策略重构
1. **统一单排主工具栏（`BrowserPreviewPanel.tsx`）**：
   - 取消常驻堆叠的引擎分段条与目标分段条，合并为**单排 36px 浏览器顶栏**：`[← → ↻]` + `[地址栏]` + **单个模式选择胶囊菜单**（展示当前模式与绿点状态，下拉可在 `内嵌预览` / `隔离浏览器` / `真实浏览器` 间切换，并标注就绪状态）+ **`⋮` 更多菜单**（收敛书签、复制地址、发送到对话、系统浏览器打开、截图、切换视口预设、开发者工具与断开连接）。
2. **严格按需显示辅助条（`BrowserPreviewPanel.tsx` + `BrowserDockLive.tsx`）**：
   - **视口预设条（桌面/平板/手机/自定义尺寸/缩放）**：默认折叠隐藏，仅在用户点击实时状态栏中的视口胶囊或菜单项时按需展开；
   - **实时控制栏与标签栏**：仅在 `live.state()` 存活时显示；
   - **本地开发端口**：彻底移出顶部栏，仅在空状态着陆页展示一次，消除重复堆叠；
   - **书签栏**：仅在有书签且处于预览/空态时按需展示。
3. **明确的舞台显示优先级与回退策略（`BrowserPreviewPanel.navigation.ts` + `BrowserExtensionCard.tsx`）**：
   - 优先级从高到低：
     1. `live`：已连接实时交互画面；
     2. `live-connecting`：连接进行中（展示加载指示、针对 `remote_debugging` 明确提示「如浏览器弹出允许远程调试确认框，请切到浏览器点击允许」、以及 `取消` 按钮，同时暂停 2 秒 `/status` TCP 探活）；
     3. `live-error`：连接失败（展示真实错误原因 + `重试连接` + 一键回退 `改用隔离浏览器` / `改用浏览器插件`）；
     4. `real-setup`：真实浏览器未连接引导（Dock 模式下隐藏多余头部与双层分段控件：检测到 Chrome/Edge 远程调试时仅呈**单按钮「连接 Chrome」**一键启用并直连，同时同步项目配置覆盖避免被遮蔽；未检测到时默认展示极简 2 步直连指引，将「浏览器插件」收纳为底部按需切换的回退链接）；
     5. `target-*` / `native-preview` / `web-iframe` / `web-card` / `evidence`：任务目标预览与网页嵌入（被 `X-Frame-Options` 拦截时一键回退至实时浏览器）；
     6. `empty`：清爽新标签页着陆区（含快捷地址与运行中的本地端口，及会话内智能体浏览器一键接管入口）。
   - 统一目标模型：`chosenTarget` 改为 `"isolated" | "real"`，选择 `"real"` 时自动路由至当前可用的真实浏览器传输（免插件直连优先于未连扩展，不再锁死在 `"extension"`）；`remote_debugging` 地址栏导航保持原生视口；
   - 同步修复 `BrowserUseService.operatorRequest` → worker 的 `_trustedLoopbackOrigins` 透传与 `worker-entry.operator.ts` 的 `remote_debugging` 视口重置，确保人类操作者在右侧栏地址栏直接导航本机 `localhost`/`127.0.0.1` 开发服务时不会被误拦截；
   - 修复 `CommandMenuSurface` / `command-menu.css` 无图标菜单项被挤入 20px 图标列截断与 `compact-list` 描述换行问题。

---

## 二、验证结果（全部实测通过）

1. **后端正向测试与静态校验**：
   - `bun test packages/opencorvus/test/browser-use/native-remote-debugging.test.ts packages/opencorvus/test/browser-use/browser-extension-relay.test.ts packages/opencorvus/test/browser-use/browser-use-contract.test.ts`：**61 pass / 0 fail（352 expect）**；
   - `bun test packages/overlay/test/browser-dock.test.ts packages/overlay/test/browser-extension.test.ts`：**17 pass / 0 fail（82 expect）**；
   - `packages/overlay`：`check:i18n`（5583 键）、`check:css-tokens`（14262 引用）、`typecheck`、`build` + `check:renderer-surface` 全部通过；
   - `packages/opencorvus`：`typecheck`、`docs:check`、`check:module-topology`（0 环）、`check:architecture-index` 全部通过。
2. **真实 Chrome 159（含活跃冻结 `while(true){}` 后台标签页）+ 可见桌面 GUI 视觉验收**：
   - 隔离服务 + 真实 Chrome `159.0.8154.113`（打开冻结阻塞标签页）+ Node.js Playwright 有头窗口（`headless: false`，Light/`zh-CN` 与 Dark/`en-US`）完整 8 张截图人工逐张审阅通过：
     - 默认单排顶栏（`[← → ↻] [地址栏] [● 模式 ▾] [⋮]`），无旧版多排分段切换条、无重复端口条、视口条默认折叠；
     - 检测到真实 Chrome 159 后，点击「连接 Google Chrome」单按钮在 **845–1375ms** 内一键完成配置持久化、过滤式 `NativeCdpBridge` 建连与实时画面投屏（完全绕开冻结后台标签页死锁），原生视口（`946 × 606`）保持不变，地址栏访问本机 `127.0.0.1` 服务、跳转与后退历史均正常，断开连接后原 Chrome 159 进程与既有标签页完整保留（`stillAlive=true`）；
     - 模拟浏览器拒绝调试升级（HTTP 403）时，舞台进入 `live-error` 卡片准确展示底层诊断，并验证「改用隔离浏览器」一键回退与未检测到远程调试时的极简 2 步直连卡片（无双层分段控件），0 未预期控制台错误与 0 页面异常。
3. **14 项严格端到端回归测试发现并根治的 6 处深层边界缺陷（全部已复验通过）**：
   - **握手取消全链路 `AbortSignal` 透传**（`BrowserDockLive` → `openBrowserSession` → `worker-entry.session.ts` → `NativeCdpBridge`）：解决等待 Chrome 弹窗授权期间点「取消」后排队卡死最长 45 秒的问题，实测取消耗时 **43–49ms** 且握手期间 `/global/browser-extension/status` 探活次数为 **0**；
   - **真实 Chrome BFCache（Back/Forward Cache，往返缓存）后退/前进卡死**（`worker-entry.action.ts` + `BrowserPreviewPanel.navigation.ts`）：`goBack`/`goForward` 改为等待 `commit` 后仅在文档 `readyState === "loading"` 时等待 `domcontentloaded`，同时清除地址栏脏态，彻底解决真实 Chrome 159 BFCache 秒级恢复时地址栏与标签标题卡死 15 秒不同步的问题；
   - **真实 Chrome CDP 视口模拟瞬时回弹**（`worker-entry.tabs.ts`）：`realViewport` 按页面持有持久化的模拟 CDP 会话（`emulationSessions`），仅在切回「原生」重置或标签页关闭时释放，解决 `Emulation.setDeviceMetricsOverride` 因临时会话立刻 `detach` 而自动弹回原生尺寸的问题；
   - **内嵌模式首次打开模式菜单漏显「已就绪」**（`BrowserPreviewPanel.navigation.ts`）：面板可见时即挂载共享单实例状态订阅，首次点开模式菜单即可准确显示 `真实浏览器 · 已就绪`；
   - **欢迎页未选中项目时的错误体验**（`BrowserDockLive.tsx` + 双语词条）：拦截 `ProjectDirectoryRequiredError` 与空项目目录，给出清晰中英文引导而非原始内部路由报错；
   - **插件安装成功提示跨模式残留与项目/全局生效模式对齐**（`BrowserExtensionCard.tsx`）：插件安装提示仅在插件视图显示，`nativeActive` 按生效配置 `appStore.config?.browser?.mode ?? status()?.currentMode` 判定，消除设置页分段条与下方卡片状态冲突。
   - **14 项全量 E2E 实测（含死代理 `HTTP_PROXY=http://127.0.0.1:1`、3 个既有标签页含活跃冻结页与已登录 Cookie/localStorage 页的真实 Chrome 159、项目 `.opencorvus/opencorvus.jsonc` 覆盖、实时画布鼠标点击/键盘输入/滚轮/`target="_blank"` 弹窗自动接管、多标签、DevTools 控制台/报错/求值/元素拾取/截图/视口 390↔844↔原生、非破坏性断开精确校验既有标签数、地址栏回车直连、后端 API 直调、插件落盘 `manifest.json` 校验、免刷新热检测、设置页双主题双语言）**：**14/14 全部通过，0 页面异常、0 意外控制台错误，12 张桌面可见 GUI 截图逐张审阅通过**。
