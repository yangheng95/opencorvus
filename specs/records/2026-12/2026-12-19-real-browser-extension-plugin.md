# OpenCorvus 真实浏览器扩展插件（一键安装 + Chrome DevTools Protocol 中继）架构设计与 Astra 分阶段验收方案

## Recall

### 本轮执行计划（2026-12-19，限 Phase 1）

- 按用户指定在同一工作区实现下述 Phase 1，保留所有并行修改，不改 Overlay、RSI、锁文件，不提交或推送。已复读仓库规则、下列代码和架构契约、相关测试及生成脚本。全仓检索模式、连接、缓存和路由调用，配置与操作员路由已经复用模式定义，操作员默认隔离可保留。权限记录仅使用显式模式，需将省略模式的打开请求绑定至生效配置。数据库、任务调度和版本发布均无变更。
- 先用编译期文本资源、内置压缩及原子文件写入构造预配对目录和下载包，再接入本机监听器及全局配置写入。管理请求验证本机来源，轮换及卸载撤销连接，配对信息不进入工具、路由日志和测试输出。
- 已核查 Playwright 1.65.2 的 CRConnection、CRBrowserContext 和 BrowserModel。额外处理 Target.attachToBrowserTarget、虚拟页面会话与扁平子目标，使用目标身份确认活动页。同一工作进程共享连接，最后一个引用释放后断开。当前 closeSession 和显式关页直接关闭登记页，须分别处理自建页、借用页、监听注销、附着失败与中断清理。
- 按 [Chrome 调试接口](https://developer.chrome.com/docs/extensions/reference/api/debugger)、[后台连接生命周期](https://developer.chrome.com/docs/extensions/how-to/web-platform/websockets) 和 [Playwright 扩展加载指南](https://playwright.dev/docs/chrome-extensions) 核对运行边界。真实验收限新建临时配置与本机合成数据，在 Node.js 启动有头 Chromium，验证服务、工具回执、投屏和原页存活，独立人工查看弹窗。成功加载、环境可见性与解压结果在实测前未知。
- 验收执行用户列出的 SDK 构建、接口文档生成、路由、文档、架构索引、包拓扑、类型检查和四文件聚焦测试。分阶段验收记录逐项记载实测和限制。

### 用户原始要求
- `我需要开发一个插件，点击可以安装，安装完之后可以操作用户的真实浏览器，而不是隔离浏览器。astra实现，你来验收`

### 问题深度与影响面分析
1. **可观察现象**：
   - OpenCorvus 当前原生 Browser Use 仅支持 3 种模式：`isolated`（默认，干净无登录态的隔离 Chromium）、`attached_chrome` 与 `cdp_endpoint`。
   - 经代码核查 [packages/opencorvus/src/browser/runtime/index.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/browser/runtime/index.ts) 第 90–96、362–436 行，由于 Google Chrome 136+ 明确禁止对默认用户数据目录（`%LOCALAPPDATA%\Google\Chrome\User Data` 等）启用 `--remote-debugging-port`，现有 `attached_chrome` 实际上会在 OpenCorvus 运行数据目录下另起一套独立托管配置目录 `chrome-cdp-profile`——它仍然不是用户日常正在使用的真实 Chrome/Edge 浏览器（无用户的既有标签页、已登录 Cookie/LocalStorage、扩展与浏览状态）。
   - 同时，OpenCorvus 在设置页（[BrowserComputerPanel.tsx](file:///d:/myhexin-local/opencorvus/packages/overlay/src/components/settings/BrowserComputerPanel.tsx)）与右侧栏浏览器（[BrowserPreviewPanel.tsx](file:///d:/myhexin-local/opencorvus/packages/overlay/src/components/BrowserPreviewPanel.tsx)）均缺乏点击即可安装、实时配对并直连用户真实浏览器的插件能力。
2. **根因与平台边界核实**：
   - Chrome 136+ 阻断了命令行 `--remote-debugging-port` 作用于默认 profile；Chrome 137+ 在正式品牌构建中移除了 `--load-extension`；Windows/macOS 桌面正式版 Chrome 阻止未经商店或开发者模式授权的静默本地 `.crx` 侧载。
   - 业界面向真实日常浏览器的规范路径（与 Playwright 1.65.2 内置 `cdpRelayV2` / `BrowserModel` 协议对齐，已核查 `packages/opencorvus/node_modules/playwright-core/lib/coreBundle.js` 第 75601–76120 行）为：**Manifest V3（MV3）Chrome/Edge 浏览器扩展（基于 `chrome.debugger` 与 `chrome.tabs` 权威 API）+ OpenCorvus 服务端内置本机 Chrome DevTools Protocol（CDP，Chrome 开发者工具协议）WebSocket 中继 + Playwright `chromium.connectOverCDP()` 复用现有单一 Browser Use 引擎**。
   - 通过将扩展包直接内嵌于 `packages/opencorvus`（同时兼容源码开发模式与单文件二进制发行包），并在用户点击「一键安装浏览器插件」时自动落盘预配对的扩展目录（含自动写入当前本机中继地址与 256-bit 持久化配对令牌的 `relay-config.json`）、同步提供 `.zip` 下载、一键打开扩展目录、自动复制路径与 `chrome://extensions` / `edge://extensions` 快捷复制（以及配置 Chrome Web Store / Edge Add-ons 商店地址时的直达商店安装），并在页面实时感知扩展连接状态与真实标签页列表，既严守浏览器安全边界、绝不绕过安全策略，又让用户零手工配令牌即可完成安装与真实浏览器控制。
3. **影响面与公共契约**：
   - **后端协议与运行时**：`BrowserModeSchema` 新增一等显式身份 `"extension"`（`isolated | extension | attached_chrome | cdp_endpoint`），严守身份边界（绝不静默降级至 `isolated`、`storage` 导出在非 `isolated` 模式仍返回 `BROWSER_STORAGE_EXPORT_FORBIDDEN`、权限 `grant_pattern` 已按 `mode` 隔离互不串权）。
   - **WebSocket 传输与安全**：复用 `packages/opencorvus/src/server/server.ts` 现有 `Bun.serve` 实例挂载两条专用本机 WebSocket 升级端点（无需另开随机端口）：
     - `GET /global/browser-extension/ws`：仅接受 `chrome-extension://`（或本机测试无 Origin）来源，强制 5 秒内首帧 JSON 令牌鉴权（`crypto.timingSafeEqual`），令牌绝不出现在 URL 查询串或日志中。
     - `GET /global/browser-extension/cdp`：仅接受本机回环（`127.0.0.1` / `::1`）且携带内存态临时 `x-opencorvus-cdp-token` 请求头的 `worker-entry.ts` Playwright `connectOverCDP` 连接。
   - **自控保护（Self-Control Prevention）**：扩展与中继自动跳过 `chrome://`、`edge://`、`chrome-extension://`、`devtools://` 及 OpenCorvus 自身 `/ui` 页面标签，避免在用户用同一真实浏览器打开 OpenCorvus Web UI 时误附着调试器导致界面卡死。
   - **用户标签页保护**：`worker-entry.ts` 区分 `ownsPage: boolean`。在 `extension` 模式下打开会话时：
     - 可接纳用户真实浏览器中已打开的可附着标签页（`ownsPage: false`），并优先选中当前活动标签页；
     - 显式传入 `url` 时在真实浏览器新开标签页（`ownsPage: true`）并导航至该 URL，不覆盖用户原标签；
     - 会话关闭时 **仅关闭 `ownsPage === true` 的标签页**，绝不关闭用户原本的真实标签页；最后一个 `extension` 会话关闭后断开 `connectOverCDP` WebSocket，使扩展立即 `chrome.debugger.detach` 移除浏览器顶部调试提示条。
   - **虚拟多会话 `newCDPSession` 复用**：中继显式支持 `Target.attachToTarget` / `Target.detachFromTarget` 虚拟会话映射与 `Page.startScreencast` 帧路由，保证 OpenCorvus 右侧栏 Live 投屏（`Page.startScreencast`）、导航历史（`Page.getNavigationHistory`）与内置 AI DevTools（Console/Network/Elements/Performance）在真实浏览器上完整可用。
   - **公共 HTTP 路由、OpenAPI 与 SDK**：新增 `/global/browser-extension/*` 路由（`/global/*` 无需项目目录），必须同步生成 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/*`、`docs/reference/api.mdx` 与 `docs/zh-cn/reference/api.mdx`，且不产生 `bun.lock` 漂移（不新增 workspace 包）。
   - **数据与迁移**：无数据库 schema 变更；持久化状态仅存放在 `<Global.Path.data>/browser-extension/`（`relay-auth.json` 权限 `0600` + 物化扩展目录 `opencorvus-browser-extension/`）。
   - **并发与并行工作区保护**：当前工作区存在其他并行任务（RSI 基因组与删去的 `script/video/**`、`specs/artifacts/**`）未提交差异，严格只修改与提交本任务文件，保留全部无关更改。

### 已读资料与全仓搜索证据
- 已读：`AGENTS.md`、`specs/current/architecture/04-extensions.md`（Browser Use 与 Extension 边界）、`specs/current/architecture/security-permission.md`、`packages/opencorvus/src/browser-use/{extension.ts,protocol.ts,service.ts,runtime-host.ts,worker-entry.ts,tools.ts}`、`packages/opencorvus/src/browser/runtime/{index.ts,node-sidecar.ts}`、`packages/opencorvus/src/server/{server.ts,cors.ts,stream-socket.ts,native-control-peer.ts,routes/browser.ts,routes/global.ts,routes/app.ts}`、`packages/opencorvus/src/permission/invocation.ts`、`packages/transport-protocol/src/index.ts`、`packages/overlay/src/components/settings/BrowserComputerPanel.tsx`、`packages/overlay/src/components/{BrowserPreviewPanel.tsx,BrowserDockLive.tsx,ConfigDialogHost.tsx}`、`packages/overlay/src/services/browser.ts`、`packages/opencorvus/node_modules/playwright-core/lib/coreBundle.js`（Playwright 1.65.2 `BrowserModel`/`CDPRelayServer`/`connectOverCDP` 实现）及 `packages/opencorvus/script/check/{routes.ts,package-topology.ts}`。
- 外部权威资料核实：Chrome 136+ 默认目录远程调试限制、Chrome 137+ 移除正式版 `--load-extension`（Playwright 捆绑 Chromium / Chrome for Testing 仍支持 `--load-extension` 用于真实扩展端到端验收）、Playwright `connectOverCDP` + `chrome.debugger` CDP Relay 架构与边缘约束。

### 硬约束与验收指标
1. 单一事实源，严禁静默降级、旧协议兼容层或假状态模拟。
2. 令牌/凭据严禁写入日志、URL 查询串、spec 或 Git 提交；`GET /global/browser-extension/status` 不暴露原始令牌。
3. 完整双语本地化（`en-US` 与 `zh-CN`，统一 `{{...}}` 插值，扩展 Popup 同样支持中英双语），`check:css-tokens` 0 错、`check:i18n` 0 错。
4. 仅编写聚焦的非 UI 正向单元与真实集成测试；严禁新增、修改或运行任何 UI 自动化测试。
5. **真实端到端验证**：
   - Phase 1 必须使用本机 Playwright 捆绑 Chromium（`launchPersistentContext` + `--load-extension=<installDir>`）加载**真实物化的 MV3 扩展**，在不修改代码、不手工复制令牌的前提下自动通过 `relay-config.json` 连通 OpenCorvus 服务端中继，验证 `browser_session`、`browser_observe`、`browser_act`、`browser_eval`、已有登录态 Cookie/LocalStorage 读取、会话关闭不关用户原标签、以及 `Page.startScreencast` 实时投屏帧送达。
   - Phase 2 必须在独立隔离服务下使用 Node.js Playwright 有头可见 Chromium（`headless: false`，`1480 × 920 @2x`）实测完整「点击一键安装插件 → 真实 Chromium 加载该物化插件自动上线 → 设置页与右侧栏实时翻绿显示真实标签页 → 右侧栏切换真实浏览器模式实时渲染投屏、点击交互与 DevTools 检查 → Light/`en-US` 与 Dark/`zh-CN`」全链路，逐张 `read_file` 人工视觉复核，控制台错误、页面异常与非预期 HTTP 4xx/5xx 均为 `0`。

---

## 分阶段实施蓝图

### Phase 1：Chrome/Edge MV3 扩展包 + 本机 CDP Relay + `extension` 模式 + HTTP/WS 路由 + SDK/文档同步（Astra 实施 → 主代理验收）
1. **MV3 真实浏览器扩展生成与打包（`packages/opencorvus/src/browser-use/extension-bundle.ts` 等）**：
   - 内嵌完整、自包含、零运行时外部构建依赖的 MV3 扩展文件集：
     - `manifest.json`（Manifest V3，名称 `OpenCorvus Real Browser`，权限 `["debugger", "tabs", "storage", "alarms"]`，Toolbar Action Popup、Service Worker、16/48/128 PNG 图标）。
     - `background.js`：读取随包生成的 `relay-config.json`（及 `chrome.storage.local` 手动覆盖）；连接 `ws://127.0.0.1:<port>/global/browser-extension/ws` 并发送首帧 `{ type: "hello", token, ... }` 鉴权；`chrome.alarms` + 20s 心跳防休眠与指数退避重连；监听标签页创建/更新/关闭/激活推送 `tabs_changed`；支持用户开关 `paused` 一键暂停/恢复；处理中继下发的 `tabs.{list,create,remove,activate}` 与 `debugger.{attach,detach,sendCommand}`，转发 `chrome.debugger.onEvent` 与 `onDetach`；实时更新扩展图标徽章（绿 `ON` / 蓝 `<N>` / 灰 `OFF` / 橙 `||` 暂停）。
     - `popup.html` / `popup.css` / `popup.js`：中英双语自适应弹窗，显示连接状态、当前 OpenCorvus 服务地址、**暂停/恢复 AI 控制开关**、已识别的真实标签页列表与附着状态、重连按钮，以及可展开的高级服务器地址/配对令牌手动配置与恢复自动配置。
     - `icons/icon{16,48,128}.png`：真实合法 PNG 图标字节。
   - 纯 Node.js 零外部依赖 ZIP 打包器（产出合法 `opencorvus-browser-extension.zip` 供下载）。
   - 持久化配对令牌管理（`<Global.Path.data>/browser-extension/relay-auth.json`，权限 `0600`）与原子目录物化（`<Global.Path.data>/browser-extension/opencorvus-browser-extension/`，含预填充 `relay-config.json`）。
2. **本机 CDP WebSocket 中继（`packages/opencorvus/src/browser-use/extension-relay.ts`）**：
   - 单例全局中继服务，生命周期绑定 OpenCorvus `Server`：
     - `upgradeExtension(request, server)`（`/global/browser-extension/ws`）：校验 `chrome-extension://` 或无 Origin 回环来源，首帧 5 秒内 timing-safe 校验持久化令牌；维护实时连接状态、浏览器名称、版本、暂停状态与标签页快照。
     - `upgradeCdpClient(request, server)`（`/global/browser-extension/cdp`）：校验本机回环 + 内存态临时 `x-opencorvus-cdp-token` 请求头；实现完整 Playwright 1.65.2 兼容 CDP 多路复用（`Browser.getVersion`、`Browser.getBrowserContexts`、`Browser.setDownloadBehavior`、`Target.setAutoAttach`、`Target.setDiscoverTargets`、`Target.getTargets`、`Target.createTarget`、`Target.closeTarget`、`Target.activateTarget`、`Target.attachToTarget` 虚拟多会话、`Target.detachFromTarget`、`Target.getTargetInfo`、`Page.bringToFront`、以及 `Page.startScreencast`/`Page.stopScreencast` 按虚拟会话路由 `Page.screencastFrame`）。
     - 自控保护过滤：自动排除 `chrome://`、`edge://`、`chrome-extension://`、`devtools://` 与 OpenCorvus 自身 `/ui` 页面标签。
     - 优雅清理：CDP 客户端断开时自动 `debugger.detach` 已附着标签；服务停止时关闭连接。
3. **WebSocket 升级分发与全局管理路由**：
   - 升级 `packages/opencorvus/src/server/server.ts`：统一 `Bun.serve` 的 `websocket` 处理器兼容 `StreamSocketOwner` 与 `BrowserExtensionRelay` 双向 WebSocket，并挂载 `/global/browser-extension/ws` 与 `/global/browser-extension/cdp`。
   - 新增 `packages/opencorvus/src/server/routes/browser-extension.ts` 并挂载于 `GlobalRoutes()` 的 `/browser-extension`（即 `/global/browser-extension/*`），严格遵守 `api:routes-check` 全部 6 条规则：
     - `GET /global/browser-extension/status`（`global.browserExtension.status`）：返回安装状态、目录路径、扩展版本、连接状态、暂停状态、浏览器信息、标签页列表、中继地址、可选商店地址（不返回原始令牌）。
     - `POST /global/browser-extension/install`（`global.browserExtension.install`）：物化预配对扩展目录、同步最新本机端口与令牌、可选切换全局 `browser.mode = "extension"`，返回最新状态与安装路径。
     - `POST /global/browser-extension/uninstall`（`global.browserExtension.uninstall`）：断开扩展、删除物化目录（若全局模式为 `extension` 可选恢复为 `isolated`），返回最新状态。
     - `POST /global/browser-extension/reveal`（`global.browserExtension.reveal`）：以当前操作系统原生文件管理器打开已物化的扩展目录（`explorer.exe` / `open` / `xdg-open` detached）。
     - `POST /global/browser-extension/pairing-token`（`global.browserExtension.pairingToken`）：面向显式人工查看/复制配对令牌或强制轮换令牌（`rotate?: boolean`）的安全接口（写入响应 `Cache-Control: no-store`）。
     - `GET /global/browser-extension/download`（`global.browserExtension.download`）：返回 `application/zip` 格式的 `opencorvus-browser-extension.zip`（含最新 `relay-config.json`）。
4. **`BrowserMode` 与 `worker-entry.ts` / `BrowserUseService` 接入 `"extension"` 模式**：
   - `protocol.ts`：`BrowserModeSchema = z.enum(["isolated", "extension", "attached_chrome", "cdp_endpoint"])`。
   - `BrowserRuntime.connectPlaywrightBrowserOverCdpInNodeProcess` 支持传入 `headers?: Record<string, string>` 与 `target: "endpoint" | "chrome" | "extension"`。
   - `service.ts`：当 `resolvedMode === "extension"` 时从 `BrowserExtensionRelay` 校验连接可用性并签发临时本机 CDP 地址与请求头；未连接或已暂停时立即抛出 `BrowserUseError("BROWSER_ATTACH_FAILED", ...)`，绝不静默降级至 `isolated`；`operatorOpen` 在未显式传 `mode` 时允许前端指定 `mode: "isolated" | "extension"`（默认仍保持向后兼容）。
   - `worker-entry.ts`：
     - 支持 `runtimeMode === "extension"` 复用共享的 `extensionBrowser` CDP 连接（引用计数归零时 `browser.close()` 断开 WebSocket 以立即释放真实浏览器调试条）；
     - `ManagedTab` 增加 `ownsPage: boolean`：`extension` 模式打开时接纳真实浏览器中已有的可附着标签页（`ownsPage: false`），有 `url` 时在真实浏览器新建标签页（`ownsPage: true`）并导航，关闭会话时仅关闭 `ownsPage: true` 的标签页，绝不关闭用户原标签；
     - `storage` 导出/导入继续拒绝 `extension` 模式（`BROWSER_STORAGE_EXPORT_FORBIDDEN`）。
   - 同步更新 `tools.ts`、`skill/builtin/browser-use/SKILL.md` 及 `builtin-payload.ts` 说明，运行 `bun run --cwd packages/sdk/js build` 与 `bun run docs:api`。
5. **Phase 1 正向单测与真实扩展端到端测试**：
   - 新增 `packages/opencorvus/test/browser-use/browser-extension-relay.test.ts`：
     - 验证扩展包物化完整性、ZIP 合法性、`background.js`/`popup.js` 语法合法性、令牌鉴权拒绝非法连接、自控保护排除 OpenCorvus `/ui` 标签、`GET /global/browser-extension/status` 不泄露令牌；
     - **真实 Chromium + `--load-extension` 端到端测试**：启动真实 OpenCorvus 服务，调用 `POST /global/browser-extension/install` 物化扩展，使用 Playwright 捆绑 Chromium（`launchPersistentContext` + `--load-extension=<installDir>`）打开带预置 Cookie/LocalStorage 的真实本地测试页，验证扩展零人工介入自动连上中继 → `BrowserUseService` 以 `mode: "extension"` 打开会话接纳真实标签 → `browser_observe` 读出预置登录态文本 → `browser_act` 点击真实按钮改变页面状态 → `browser_eval` 读出真实 `document.cookie` → 订阅实时 `screencast` 收到真实 JPEG 帧 → `browser_session(close)` 后用户原标签仍存活且调试器已分离！

### Phase 2：Overlay 一键安装插件卡片 + 右侧栏「真实浏览器」切换 + 双语/样式 + 完整有头可见桌面实测（Astra 实施 → 主代理验收）
1. **前端服务层（`packages/overlay/src/services/browser-extension.ts`）**：
   - 基于 `@opencorvus-ai/sdk` 封装 `getBrowserExtensionStatus`、`installBrowserExtension`、`uninstallBrowserExtension`、`revealBrowserExtensionFolder`、`getBrowserExtensionPairingToken` 与下载链接解析。
2. **共享一键安装与实时状态组件（`packages/overlay/src/components/BrowserExtensionCard.tsx`）**：
   - 同时复用于 **设置 → 浏览器与桌面（`BrowserComputerPanel.tsx`）** 与 **右侧栏 → 浏览器（`BrowserPreviewPanel.tsx` 真实浏览器安装/状态面板）**，单一事实源：
     - 顶部展示实时状态徽章：`未安装` / `已安装 · 等待浏览器加载` / `已暂停` / `已连接真实浏览器（Chrome · N 个标签页）`；
     - 主按钮：**一键安装真实浏览器插件**（点击即调用 `install` 并可选同步开启 `extension` 模式，自动复制安装路径）；已安装后提供「更新/重新配对」、「打开扩展目录」、「下载 .zip」、「卸载」与商店直达按钮（若配置了 `storeUrl`）；
     - 清晰紧凑的 3 步浏览器加载指引 + 一键复制 `chrome://extensions` / `edge://extensions` / 扩展目录路径；
     - 在展开/安装期间自动轮询实时状态，加载成功后**立即翻绿并展示真实浏览器中的已连接标签页列表**，提供一键「在右侧栏查看真实浏览器」入口；
     - 显式安全边界提示：说明将复用真实浏览器登录态且可在浏览器扩展弹窗中随时一键暂停。
3. **设置页与右侧栏浏览器深度整合**：
   - `BrowserComputerPanel.tsx`：`BrowserMode` 扩展为 4 项分段控件（`隔离浏览器` / `真实浏览器插件` / `附着 Chrome` / `CDP 端点`），下方挂载 `BrowserExtensionCard`；点击「安装并启用真实浏览器插件」自动同步配置并刷新状态。
   - `BrowserPreviewPanel.tsx` & `BrowserDockLive.tsx` & `BrowserLiveViewSurface.tsx`：
     - 在右侧栏 Live 浏览器顶栏/空状态新增 **`隔离` / `真实浏览器`** 目标模式切换器；
     - 当选中 **真实浏览器** 且扩展已连接时，直接以 `mode: "extension"` 打开会话（不传 `url` 时直接接管并实时投屏显示用户真实浏览器的当前标签页，完整支持标签切换、点击、输入、截图发对话与内置 AI DevTools）；
     - 当选中 **真实浏览器** 且扩展尚未安装或未连接时，直接在面板内展示 `BrowserExtensionCard` 引导用户一键安装并在连接成功后一键进入实时视图。
4. **完整双语与设计令牌**：
   - `en-US.json` 与 `zh-CN.json` 严格对称新增 `browser_extension.*` 与 `automation.browser.mode.extension` 键（`check:i18n` 0 错）。
   - 所有样式使用既有全局设计系统令牌（`check:css-tokens` 0 错），兼容窄侧栏、浅色与深色主题。

---

## 分阶段验收记录

### Phase 1 · 2026-12-19

**交付范围**

- 在 `packages/opencorvus/src/browser-use/` 内嵌扩展资源。源码与单文件程序均从编译期文本生成原生后台脚本和弹窗。使用 `node:zlib` 写入三种尺寸的 PNG 和标准 ZIP。目录按运行根加跨进程锁，先写完整临时目录再交换，写入失败时恢复原目录。配对文件和预配配置按 `0600` 创建，卸载时撤销配对。
- 本机监听器分派现有流式传输、扩展和 CDP。管理接口校验回环地址和来源，沿用服务认证。扩展 5 秒内首帧鉴权，工作进程使用有效期 30 秒的一次性请求头，暂停、替换或断开时撤销未用授权。连接地址不携带凭据。状态按公开字段投影，配对响应和预配对下载禁止缓存。
- 六个操作以 `global.browserExtension.*` 导出。安装默认开启扩展模式，卸载默认仅将扩展模式还原为隔离模式。可用 `enableMode: false` 或 `resetMode: false` 保持配置。安装仅物化目录，操作者仍需在浏览器中加载扩展。商店链接通过 `OPENCORVUS_BROWSER_EXTENSION_STORE_URL` 配置。
- 工作进程按引用共享连接，按浏览器目标编号选择真实活动页。已有页面为借用页，按标签或会话关闭均保留原页。显式地址创建自有页。释放最后一份引用时关闭 CDP 连接并分离调试器。未连接、暂停时返回 `BROWSER_ATTACH_FAILED`，非隔离存储操作返回 `BROWSER_STORAGE_EXPORT_FORBIDDEN`。操作员未指定模式仍默认隔离。
- 实测发现原 `browser_session` 声明为网络读取，权限描述进入网络资源分支后丢失动作和模式。现将有副作用的会话操作按架构归类，打开时按生效模式授权，后续变更绑定会话编号。另一次真实导航产生只有错误字段的调试回执，原校验要求成功结果，导致以 1008 断开整条连接。已分别校验成功与错误帧，同一连接上的新页导航、历史查询和关闭均复验通过。

**验收环境与结果**

Windows、Bun 1.4.3、Node.js 25.7.0、Playwright 1.65.2，使用其捆绑的 Chrome for Testing 159.0.8154.6（构建 1255）。测试子进程使用临时根和独立浏览器配置，`PLAYWRIGHT_BROWSERS_PATH` 指向本机已有浏览器缓存。测试只使用回环站点的合成数据。

| 检查 | 结果 |
| --- | --- |
| `bun run packages/opencorvus/script/generate-builtin-skill-payload.ts` | 更新浏览器指南及内置投影 |
| `bun run --cwd packages/sdk/js build` | 通过。OpenAPI 和 JavaScript 客户端含六个操作及四种模式 |
| `bun run docs:api` 与 `bun run docs:check` | 通过。中英文参考文档共用 458 个操作、28 个分组 |
| `bun run api:routes-check` | 通过。40 个路由文件、6 条规则，运行时、OpenAPI 和客户端清单一致 |
| `bun run check:architecture-index` | 通过。21 份当前文档，所有链接有效 |
| `bun run check:package-topology` | 通过。10 个工作区包，无依赖或生成环，锁文件输入一致 |
| `bun run --cwd packages/opencorvus typecheck` | 通过。先完成客户端生成，再检查后端 |
| `bun test --cwd packages/opencorvus test/browser-use/browser-extension-relay.test.ts test/browser-use/operator-routes.test.ts test/browser-use/browser-use-contract.test.ts test/server/stream-socket.test.ts` | 四文件 63 项通过、0 失败、393 个断言，31.11 秒 |
| 单文件校验 | 以 `bun build --compile --minify` 编译仅导入扩展物化器的临时入口，运行生成的可执行文件，生成目录和 15,574 字节 ZIP，解析后台脚本并执行页面筛选函数成功。未打包完整发行版 |

首次直接联跑时，现有传输票据过期用例实际等待 10,030 毫秒，超过 Bun 默认 5,000 毫秒。保持传输实现、协议常量和该测试文件原样，先以 30 秒时限复核，再在运行进程设置 `BUN_OPTIONS=--timeout=60000`（与仓库 `script/run-tests.ts` 一致）执行表中原命令。最终该用例用时 10,033 毫秒。

**证据与边界**

1. 对下载包用独立 ZIP 读取器解压并校验条目完整性，9 个文件与物化目录逐字节一致。验证图标头部和尺寸，两个脚本均通过语法解析。真实监听器拒绝非法来源、无工作进程凭据、轮换前令牌与超时首帧。后两项收到关闭码 4001。状态完整字段和配对响应缓存策略通过检查。
2. 通过 `Server.listen` 和安装接口生成预配对目录，Node.js 以 `channel: undefined`、`headless: false`、`--disable-extensions-except` 和 `--load-extension` 启动真实持久上下文。后台服务自动连接，状态列出两个原有标签。无地址打开选中真实活动页，读取可访问性树、按引用点击并读回变化，读取临时 Cookie 与本地存储标记。导入和导出均得到明确拒绝。
3. 订阅后触发页面变化，收到至少两次投屏回执，第二帧为非空 JPEG。另一会话带地址打开第三页，导航历史可回退，关闭后仅余两个原页。显式释放借用页和关闭最后的会话后，扩展仍在线且附着数归零，独立启动进程确认两个原页和活动页对象均保留。另以协议测试核对 `/ui` 过滤、虚拟会话独立性、子目标与投屏投递、前台激活和真实分离次数。
4. 在独立有头浏览器打开随包 `popup.html`，人工查看英文浅色、中文深色、展开配置、暂停与恢复截图，收紧高级设置展开时列表高度后复核。开发者模式扩展管理页显示 1.0.0 已启用、图标正常、后台服务可用，未见加载警告或错误。关闭弹窗空闲 68 秒后 `connected` 仍为真，`connectedAt` 与此前一致。截图和临时浏览器配置按要求在复核后清理。
5. 单个真实浏览器同时接受一个工作进程，多会话在该进程内共享。其他工作进程同时附着会明确失败。当前实测覆盖 Windows 的捆绑 Chromium，未在品牌版 Chrome、Edge、其他操作系统上实测，未启动系统文件管理器，已验证未安装时打开目录返回 400。Windows 采用系统文件访问控制，未验证类 Unix 系统的实际权限位。
6. **主代理独立复核与边界修复**：
   - 独立复跑 `api:routes-check`（40 文件 / 6 规则）、`docs:check`（458 操作 / 28 分组）、`check:architecture-index`（21 文档）、`check:package-topology`（10 包）、`packages/opencorvus` 类型检查以及 4 文件 63 项测试（393 断言，含真实 Chromium `--load-extension` 全链路实测）全部通过。
   - 代码复核捕获一处重要真实用户场景缺陷：当用户在同一个浏览器窗口中将 OpenCorvus Web UI（`/ui`）或 `chrome://extensions` 作为当前活动标签页、而真实目标网页位于同窗其他标签页时，`nativeSelection()` 因活动标签被自控过滤返回空，原 `worker-entry.ts` 会直接报 `BROWSER_ATTACH_FAILED`。已修复为优先采用 `nativeSelection()`，若当前活动标签不在可控列表则回退选中首个可控真实标签页，若尚无任何可控网页则自动在真实浏览器新开空白页待导航，并通过 63/63 全量复跑确认。

### Phase 2

本轮未实施或验收 Overlay 安装入口及侧栏切换。按本轮授权保留工作区修改，不提交、不推送。
