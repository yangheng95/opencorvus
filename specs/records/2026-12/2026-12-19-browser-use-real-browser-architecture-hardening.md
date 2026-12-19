# Browser Use 真实浏览器体系收敛与全能力兼容性治理方案

## Recall

### 用户原始要求
- `browser use兼容的好吗，现在的场景你需要清晰思考一下到底是什么体系，让astra解决问题`
- 本轮仅交付 Phase A。按用户指定运行两个真实 Chromium 后端集成测试及三组契约测试、生成内置技能与软件开发工具包（SDK）、接口文档并执行各项检查。不修改 Overlay，不提交、推送或重置。没有委托。

### Phase A 实施前复核
- 已读仓库规范、本文、当前扩展、配置与安全权限架构、12 月 19 日扩展原方案、扩展打包与后台、中继、工具、服务、运行宿主、工作进程、控制路由与现有测试。全仓搜索覆盖 ExtensionCdp、BrowserExtensionRelay、扩展选页、权限描述、会话参数、视口、路由、生成文档及调用方。现有工作区含无关变更，保留原状。
- 生产入口从工具或操作员路由（包含跨进程转发）进入项目服务。任务、任务组和对话的执行轮次都没有独立的物理调试器持久化记录。当前排他连接和上下文全量登记分别造成跨项目争用和同进程页面串用。每个浏览器会话使用独立的一次性授权连接，关联项目来源规则，由同一个已配对扩展的物理池串行处理同页引用变化。会话关闭、取消、工作进程退出、暂停、重新配对和重连均按原连接释放，重试重新申请，不复活旧引用。保留原有控制周期和任务取消机制，无数据格式迁移。
- 按原生标签编号、真实目标编号、会话内标签编号分别匹配；新子页只继承已附着父页。空地址选择必须排除休眠页并按窗口焦点、活动状态、最近访问排序。策略复用同一来源判断，扩展附着前和中继接收目标信息后复查。真实视口读窗口测量值，避免重置后继续使用 Playwright 缓存。
- 先用临时独立配置的有头 Chromium 159.0.8154.6 探测。扩展调用 `Browser.setDownloadBehavior(allowAndName, eventsEnabled=true)` 与 `Browser.getWindowForTarget` 均返回 -32601，`Page.setDownloadBehavior` 返回 -32000。仅启动器自身的浏览器连接收到了原生下载，扩展收到的是 `Page.downloadWillBegin` 和 `Page.downloadProgress`。Playwright 1.65.2 的 `noDefaults` 也会跳过初始下载配置。方案采用标签下载事件结合扩展下载记录确认实际文件，窗口操作使用扩展窗口接口，保持用户浏览器默认下载设置。关注同地址并发误配、重入、失联及清理。

### 第一性原理体系定位：OpenCorvus 浏览器体系到底是什么？
在真实工作场景中，OpenCorvus 面向三类协同主体（AI Agent、右侧栏人工操作者、用户日常真实浏览器），必须收敛为清晰、无歧义的**两层统一架构**，而非多套互相打架的平行开关：

1. **第一层：浏览器运行身份（单一事实源，按安全与登录态边界正交划分）**
   - **`extension`（真实浏览器插件，日常登录态首选）**：通过一键物化/安装的 Manifest V3 Chrome/Edge 扩展 + OpenCorvus 本机 Chrome DevTools Protocol（CDP，Chrome 开发者工具协议）中继，复用用户日常真实浏览器中的既有登录态、Cookie 与标签页；采用**按需懒附着（Lazy Per-Tab Attachment）**、**多项目多工作进程复用**、**原生窗口视口保护**与**零关闭用户原标签**契约。
   - **`isolated`（隔离浏览器，无痕/可复现/自动化开发首选）**：Playwright 托管干净临时 Chromium，零个人凭据暴露，支持任意视口仿真、Cookie/Storage 导入导出与严格默认 Server-Side Request Forgery（SSRF，服务端请求伪造）隔离。
   - **高级外接 CDP（`attached_chrome` 托管 Chrome 配置 / `cdp_endpoint` 显式外部端点）**：明确标注 `attached_chrome` 因 Chrome 136+ 限制实际为 OpenCorvus 独立托管的持久 Chrome 配置目录（`chrome-cdp-profile`），而非用户默认浏览器，彻底消除与「真实浏览器插件」的语义混淆。
2. **第二层：统一控制面（AI Agent 工具 + 右侧栏实时协同 + `browser_preview` 开发服务）**
   - AI 工具（`browser_session` / `browser_observe` / `browser_act` / `browser_eval`）与右侧栏实时浏览器（`BrowserPreviewPanel` / `BrowserDockLive` + 内置 AI DevTools）共用同一套 `BrowserUseService` + `BrowserExtensionRelay` 引擎，共享控制权与接管/交还（`takeover` / `return`）。
   - `browser_preview` 专注本地开发服务器生命周期与任务级预览地址发布，向 `browser_use` 注入 `trustedLoopbackOrigins`，不与 `browser_use` 争夺浏览器自动化职责。

### 深度代码审计发现的 8 项真实兼容性与架构硬伤（全部有代码证据）
1. **全量标签页轰炸附着（真实浏览器多标签致命伤）**：[extension-cdp.ts:255-260](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/browser-use/extension-cdp.ts#L255-L260) 在 `Target.setAutoAttach` 时无差别对浏览器全部打开的标签页并发执行 `chrome.debugger.attach`。真实用户 Chrome 通常开启 30–80 个标签（含 Memory Saver 休眠标签和敏感网银/邮件标签），会导致瞬间唤醒休眠标签、内存暴涨、连接超时及过度暴露隐私标签。
2. **跨项目 / 跨工作树 / 右侧栏并发 `HTTP 409` 冲突**：[service.ts:760](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/browser-use/service.ts#L760) 按项目实例创建独立 Node.js worker，而 [extension-relay.ts:281,330](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/browser-use/extension-relay.ts#L281) 仅允许单条 `peer.cdp` 连接。用户在项目 A 打开右侧栏真实浏览器后，项目 B 或同项目受管 worktree（工作树）中的 AI Task 会直接因 `409` 失败（`BROWSER_ATTACH_FAILED`）。
3. **右侧栏 `ResizeObserver` 强行篡改用户真实浏览器视口**：[BrowserDockLive.tsx:144](file:///d:/myhexin-local/opencorvus/packages/overlay/src/components/BrowserDockLive.tsx#L144) 与 [BrowserPreviewPanel.tsx:376-395](file:///d:/myhexin-local/opencorvus/packages/overlay/src/components/BrowserPreviewPanel.tsx#L376-L395) 在 `extension` 模式下把窄右侧栏尺寸（如 `394 × 350`）传给 `setViewportSize`（`Emulation.setDeviceMetricsOverride`），导致用户真实桌面 Chrome 标签页被强行压成左上角手机小块（已在 `ext-04` 截图中目检实证）。
4. **浏览器级 CDP 命令被硬拒绝 + `download` 动作 20 秒静默超时**：[extension-cdp.ts:251-253,301-303](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/browser-use/extension-cdp.ts#L251-L253) 将 `Browser.setDownloadBehavior` 空实现且对未列出的浏览器级 CDP 命令直接抛出 `Unsupported browser command`，导致 `browser_act({ kind: "download" })` 静默等待 20 秒超时失败，并阻断 `Browser.grantPermissions` / `Browser.getWindowForTarget` 等合法命令。
5. **新弹窗 / `target="_blank"` 与外部新标签追踪断裂**：`worker-entry.ts` 未在 `extension` 模式下按 `openerTabId` 精准跟踪真实浏览器新开子标签与按需懒附着；同时用户或 AI 无法在打开会话后按需附着真实浏览器中另一张既有标签页。
6. **`blocked_origins` / `allowed_origins` 未覆盖已打开的真实标签页**：`service.ts` 仅在显式传 `url` 时调用 `assertBrowserUrlAllowed`，无地址接入 `extension` 模式时未按配置的 `blocked_origins` / `allowed_origins` 过滤既有真实标签页。
7. **AI Agent 缺乏环境态势感知**：`browser_session(action="status")` 未返回 `configured_mode`、插件实时连接状态及策略过滤后的可选真实标签页摘要，导致模型不知当前应直接操作真实浏览器还是引导用户连接插件，也无法精准指定 `browser_tab_id`。
8. **设置页与右侧栏模式文案及会话连贯性割裂**：设置页 `attached_chrome`（“附着 Chrome”）与「真实浏览器插件」名称冲突；右侧栏未允许直接点击真实标签页卡片一键接入特定标签，也未在欢迎页首次发消息转入真实对话时保全实时浏览器会话。

### 硬约束与验收指标
1. 单一事实源，禁止静默跨模式降级、双源状态或硬编码补丁。
2. 凭据/令牌绝不进入 URL、日志、spec 或提交；`blocked_origins` 与 OpenCorvus `/ui` 自控保护在扩展、中继与工具层全部生效。
3. 不新增 `packages/*` workspace 包（保持 `bun.lock` 与 `check:package-topology` 一致）；新增/变更后端路由必须同步 OpenAPI、SDK、中英文 API 文档并通过 `api:routes-check`、`docs:check`、`check:module-topology`。
4. 严禁新增、修改或运行任何 UI 自动化测试；必须使用真实 Chromium（`--load-extension`）覆盖完整 Browser Use 动作兼容性矩阵，并在 Phase B 用有头可见 Chromium（`headless: false`，`1480 × 920 @2x`）双语明暗逐张目检验证 0 错误。

---

## 分阶段治理蓝图

### Phase A：核心体系与全能力兼容性加固（后端 + MV3 扩展 + CDP 中继 + Worker + SDK/文档）
1. **按需懒附着（Lazy Per-Tab Attachment）与 `browser_tab_id` 协议**：
   - `background.js` 在 `ExtensionTab` 上报 `openerTabId`（若存在）与 `discarded` 状态；不再在建立 CDP 连接时全量附着所有标签页。
   - `PhysicalTabPool`（按 `Peer` 单例维护物理 `chrome.debugger` 附着与客户端引用计数）+ `ExtensionCdpClient`（每条 `/global/browser-extension/cdp` 连接独立实例）：
     - 多项目/多工作树/右侧栏可**并发连接**同一真实浏览器中继，彻底消除 `HTTP 409`；
     - `Target.setAutoAttach` 不再批量附着所有标签页，仅附着该客户端明确请求的目标（或打开会话后按需调用私有中继命令 `OpenCorvus.attachTab` / `Target.createTarget` 附着单页，以及由本客户端已附着页通过 `openerTabId` 触发的新弹窗/子标签）；
     - 物理 `chrome.debugger.detach(tabId)` 在最后一个持有该 `tabId` 的 CDP 客户端释放或断开时才触发，且 `Target.closeTarget` 仅允许关闭本客户端 `created` 的标签页，绝不关闭用户原标签或其他客户端持有的标签；
     - 多个客户端共享同一标签的 `Page.startScreencast` 时按活跃投屏订阅者引用计数管理启停与帧分发。
2. **全量 `browser_use` CDP 兼容性补齐**：
   - 浏览器级 CDP 命令：`Browser.grantPermissions` / `Browser.resetPermissions` 安全处理，其余只读/安全浏览器级命令（如 `Browser.getWindowForTarget`、`Browser.setWindowBounds`）经任一已附着标签安全转发；仍禁止非隔离态 `storage` 导入导出。
   - **真实下载支持（`browser_act({ kind: "download" })`）**：实测验证并打通 `extension` 模式下载（优先在真实 Chromium 校验 `Browser.setDownloadBehavior` 经 `chrome.debugger` 转发或 `chrome.downloads` 桥接，使 `download` 动作在 `extension` 模式下真实落盘到 `destination_dir` 并返回合法 `DownloadRecord`，绝不 20 秒静默挂死）。
   - **视口重置支持**：`set_viewport` / `POST /browser/:browserSessionID/viewport` 支持显式重置回原生浏览器视口（`reset: true` 时调用 `Emulation.clearDeviceMetricsOverride` 并回读真实 `window.innerWidth × window.innerHeight`）；`extension` 模式打开/新建标签页时未显式传 `viewport` 绝不调用 `setViewportSize`。
   - **安全策略一致性**：`extension` 模式打开会话、列出可选真实标签页与按 `browser_tab_id` 懒附着时，统一应用 `config.blocked_origins` 与 `config.allowed_origins` 策略过滤（阻止附着用户显式封禁的站点），同时保留 OpenCorvus `/ui` 自控保护。
3. **AI Agent 态势感知与懒附着接口**：
   - `BrowserSessionParamsSchema`：为 `open`、`select`（或新增 `attach_tab` 动作）支持可选 `browser_tab_id?: number`，允许 AI 按需懒附着指定真实标签页；`status`（无 `session_id` 时）额外返回 `configured_mode`、`extension` 连接摘要及策略过滤后的 `available_browser_tabs`（不含敏感内容，仅 `browser_tab_id`、`title`、`url`、`active`、`discarded`、`attached`）。
   - 操作员接口：`BrowserOperatorOpen` 支持可选 `browserTabId?: number`；新增 `POST /browser/:browserSessionID/tabs/attach`（`browser.attachTab`）支持右侧栏向已有 `extension` 会话懒附着另一张真实标签页；`BrowserOperatorViewport` 支持 `{ reset: true }` 还原原生窗口尺寸。
   - 同步更新 `tools.ts`、`skill/builtin/browser-use/SKILL.md`、`builtin-payload.ts`、OpenAPI/SDK、中英文 API 文档与 `specs/current/architecture/04-extensions.md`。
4. **真实 Chromium 全能力兼容性矩阵集成测试（`test/browser-use/browser-extension-compatibility.test.ts`）**：
   - 在真实 Chromium（`--load-extension`）中端到端实测：
     1. 5 标签页懒附着（默认仅附着 1 个活动页、`attachedTabCount === 1`，不唤醒其他 4 页；再按 `browser_tab_id` 懒附着第 2 页变为 `2`）；
     2. 双独立 `BrowserUseService` 并发操作同一真实浏览器无 `409`、独立释放不互相破坏；
     3. 全量动作兼容：`fill`、`type`、`press`、`select`、`check`、`scroll`、`drag`、`dialog`（`alert`/`confirm`）、`upload`（真实文件输入）、`download`（真实文件落盘验证内容）、`target="_blank"` 弹窗追踪（`opener_tab_id`）、跨源 `iframe`（`frame` 参数观察）、`screenshot: true`、`diagnostics` & `perf`、`blocked_origins` 屏蔽已打开真实标签页、以及原生视口保持与仿真重置（`clearDeviceMetricsOverride`）。

### Phase B：Overlay 视口保护、1-Click 真实标签懒附着与清晰架构呈现
1. **彻底根治右侧栏挤压真实浏览器视口**：
   - `BrowserDockLive.tsx` 与 `BrowserPreviewPanel.tsx`：在 `extension` 模式下打开会话不传窄栏 `viewport`，禁用 `fitTab` 的 `ResizeObserver` 自动压缩；点击 `Fit / 原生` 时调用视口重置还原真实浏览器窗口尺寸；仅当用户主动点击设备预设（`1280`/`768`/`390`）或输入自定义 `W × H` 时才下发视口仿真。
2. **点击真实标签页直达 + 会话内懒附着切换 + 欢迎页连贯性**：
   - `BrowserExtensionCard.tsx`（`dock` 变体）中每张真实浏览器标签页可直接点击一键附着并投屏该页（传入 `browserTabId`）。
   - 右侧栏 `extension` 实时标签条新增按需附着其他真实标签页入口（调用 `browser.attachTab`），避免全量附着。
   - 欢迎页独立右侧栏会话在用户发出首条对话消息、获得真实 `sessionID` 时避免无故销毁已有真实浏览器视图（或平滑重绑）。
3. **设置页体系清晰化（`BrowserComputerPanel.tsx` + 双语）**：
   - 明确将 `attached_chrome` 标注为「托管 Chrome 配置 / Managed Chrome Profile」并说明其使用 OpenCorvus 独立持久配置目录，与「真实浏览器插件 / Real Browser Plugin」及「隔离浏览器 / Isolated Browser」界限一目了然。

---

## 分阶段验收记录

### Phase A 实施与实测（2026-12-19）

Windows，Node.js 25.7.0，Bun 1.4.3，Playwright 1.65.2，Chromium 159.0.8154.6。由独立 Node.js 进程使用临时用户目录、`headless: false`、`--load-extension` 和 `--site-per-process` 加载真实扩展。只使用本机临时站点与测试文件。以下是后端工具与协议的集成验收，未操作日常浏览器或验收 Overlay。

1. **懒附着和策略**。五个原始标签中包含一个真实休眠页和一个被项目禁止的来源。无编号状态列出四个可控页，活动页排首，休眠页单独标明。无地址打开只附着活动页，追加借用第二页后物理计数从 1 变为 2，释放后恢复 1。显式打开和追加被禁止页均返回 `BROWSER_ORIGIN_BLOCKED`。限定允许来源至现有页之外时，候选数为 0，打开自有空白页，关闭后恢复原标签集合。另用 50 条标签描述的池级契约测试检查并发请求、一次物理附着、投屏启停、逐帧确认和创建者权限。
2. **多客户端**。两个 `BrowserUseService` 的 `ping` 返回不同的进程编号。两条独立连接同时使用同一页、同时订阅画面，物理附着数仍为 1。第二个进程释放会话并退出后，第一个进程继续观察、写入及收到新帧。末次释放后计数为 0，五个原始标签的原生编号及借用弹窗均保留，休眠页仍处于休眠状态。另一组真实中继测试覆盖同一工作进程中分别借页和创建页，以及已登录配置读回、两种存储操作拒绝、撤销和暂停。
3. **运行中发现的问题**。第二个客户端在加载前收到已有执行上下文，Playwright 当时还未按框架树安装监听器，打开共享页超时。修正为框架树响应后再启用并投递已有上下文，子目标按物理父会话分发。新弹窗首次通知可能还没有已提交地址，按父标签与有效地址关联。浏览器真实休眠会使 Playwright 旧页面对象失效，保留性通过原生标签编号及休眠标志核实。
4. **动作与观察**。真实执行填充、逐字输入、按键、选择、勾选、滚动、拖放、两种对话框、文件上传和下载。启动器交出对话框处理权后，确认框接受结果为真，警告框按策略关闭，诊断回执同时列出两条记录。上传读回 `upload.txt=upload-data`。验证截图附件、性能回执、不同回环主机和端口的跨源框架内控件引用与点击反馈。新窗口链接的 `opener_tab_id` 指向发起页，新页可独立观察。
5. **真实下载**。[Chrome 调试接口可用域](https://developer.chrome.com/docs/extensions/reference/api/debugger#restricted-domains) 不提供 Browser 域。[Playwright 的 noDefaults](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp) 保留默认下载设置。实测结果与上方探测一致。扩展新增 [downloads 权限](https://developer.chrome.com/docs/extensions/reference/api/downloads)，使用页面事件确定来源标签和下载编号，再以动作期间唯一匹配的新增下载记录核对已完成路径与大小。验收启动器还原 Chromium 默认下载行为，原始下载目录和指定目标目录的 `matrix.bin` 均逐字节等于 8 字节输入（含零字节及非文本字节）。浏览器原文件保留，同地址多条候选拒绝猜测。已有用户需重新物化并重新加载扩展，确认新增权限。
6. **窗口与控制面**。在隔离浏览器中用扩展窗口接口读、写、再读同一窗口，尺寸保持 945 × 1012。视口验收由独立启动器读窗口内尺寸。设置 620 × 410 后实测相符，清除仿真后与操作前实测值一致。修复了回执早于渲染器完成调整的情况。验证新标签原生尺寸、操作员追加借页、跨进程转发路径和重置请求。控制权仍绑定原对话及执行代次。

### Phase A 验收命令与结果

- `bun run ./packages/opencorvus/script/generate-builtin-skill-payload.ts`、`bun run --cwd packages/sdk/js build`、`bun run docs:api` 成功。生成的 `browser.attachTab` 接受 `browserTabId`，`browser.viewport` 的尺寸和重置联合参数位于 SDK 的 `body` 字段。
- `bun run api:routes-check` 通过（40 个文件、6 项规则），`bun run docs:check` 通过（459 项操作、28 个分组），`bun run check:architecture-index` 通过（21 份架构文档），`bun run check:package-topology` 通过（10 个工作区包），`bun run --cwd packages/opencorvus typecheck` 退出码为 0。
- 在 PowerShell 设定 `$env:BUN_OPTIONS="--timeout=60000"` 后运行 `bun test --cwd packages/opencorvus test/browser-use/browser-extension-compatibility.test.ts test/browser-use/browser-extension-relay.test.ts test/browser-use/operator-routes.test.ts test/browser-use/browser-use-contract.test.ts test/server/native-control-peer.test.ts`。最终五个文件共 57 项通过，0 项失败，436 次断言，耗时 64.42 秒。
- 额外执行 `bun run check:module-topology`，默认检查对象是已提交的 `462146eb3388`，1320 个模块和 11 个独立导入均通过。该结果仅描述此提交，未将未提交的 Phase A 工作区计入模块图。工作区改动由上述构建、类型检查和真实运行测试覆盖。
- 临时浏览器目录、探测程序目录及本轮测试运行根已按所属进程和目录标记核对并清理。原有无关变更保留。未提交、推送或重置。
- **主 Agent 独立复核（2026-12-19）**：独立重跑 `bun run api:routes-check`（40 文件 6 规则通过）、`bun run docs:check`（459 操作 28 分组通过）、`bun run check:architecture-index`（21 篇架构文档通过）、`bun run check:package-topology`（10 包对齐通过）、`bun run --cwd packages/opencorvus typecheck`（退出码 0），以及 `BUN_OPTIONS="--timeout=60000" bun test --cwd packages/opencorvus test/browser-use/browser-extension-compatibility.test.ts test/browser-use/browser-extension-relay.test.ts test/browser-use/operator-routes.test.ts test/browser-use/browser-use-contract.test.ts test/server/native-control-peer.test.ts`（57/57 通过，436 次断言，51.11 秒，0 失败），结论完全复现。

### Phase B

本轮按任务边界保留。右侧栏自动适配、标签卡片、欢迎页会话衔接、设置文案和界面视觉复核尚未执行。
