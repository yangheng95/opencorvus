# OpenCorvus 右侧栏核心组件深度能力升级与 Astra 分阶段实施验收方案

## Recall

### 用户原始要求
1. `侧边组件，例如浏览器，我觉得功能太弱了`
2. `先给出问题和分析，让astra解决问题`
3. `你来调用astra逐个解决并验收`

### 执行模式与工具链事实
- **实施引擎（Astra）**：本机 OpenAI Codex Command-Line Interface（CLI，命令行界面，`codex-cli 0.177.0`），默认配置 `~/.codex/config.toml` 使用 `model = "gpt-6.3-astra"` 与 `model_reasoning_effort = "xhigh"`。通过 `codex exec -m gpt-6.3-astra -s workspace-write -C D:\myhexin-local\opencorvus -o <report> -` 逐里程碑驱动实施。
- **验收与交付职责**：主代理按里程碑顺序逐一调度 Astra 实施，完成后由主代理独立复核全部 diff（差异）、运行静态/契约/文档/构建/非 UI（User Interface，用户界面）正向单测、执行 Node.js Playwright 有头可见 Graphical User Interface（GUI，图形用户界面，`headless: false`）端到端实测与人工逐张视觉复核，确认无缺陷后选择性提交并推送至 `origin/main`，再进入下一里程碑。
- **OpenAPI / Software Development Kit（SDK，软件开发工具包）/ 文档同步契约**：任何对 `packages/opencorvus/src/server/routes/**` 的改动必须同步执行 `bun run --cwd packages/sdk/js build` 与 `bun run docs:api`，并通过 `bun run api:routes-check`、`bun run docs:check` 与 `bun run check:architecture-index`。

### 全仓搜索与基线代码证据
- **浏览器侧边组件**：
  - 后端真 Chromium 引擎已完备：`packages/opencorvus/src/browser-use/{service.ts,runtime-host.ts,worker-entry.ts,protocol.ts,security.ts}` 已具备 Playwright + Chrome DevTools Protocol（CDP，Chrome 开发者工具协议）会话、Server-Sent Events（SSE，服务端推送事件）screencast、多标签页、动作执行、AttachmentStore 截图、`eval`、`perf`、`diagnostics`（console/pageErrors/failedRequests/httpErrors）与 `takeover`/`return` 人机接力。
  - 但 `packages/opencorvus/src/server/routes/browser.ts` 仅暴露 4 个端点（`sessions`/`takeover`/`return`/`stream`）；`packages/overlay/src/components/BrowserPreviewPanel.tsx` 与 `packages/overlay/src/services/browser.ts` 未打通真实 Chromium 引擎，导致 Web 模式被 `iframe` 的 `X-Frame-Options` / Content Security Policy（CSP，内容安全策略）拦死，且缺乏浏览器内建标签页、截屏发对话、书签、自定义 `W × H` 视口及内置 DevTools（Console/Network/Elements/Performance）。
  - 关键隐患核实：`worker-entry.ts:116-122` 在未传 `headless` 时默认 `false` 会弹出独立操作系统 Chromium 窗口，且 `isolatedBrowser` 为单实例缓存；`startScreencast` 未在连接时立即发送首帧，静态页面可能卡在“连接中”；`services/browser.ts:77` 读取 `format` 而 worker 发送 `mimeType`。
- **代码编辑器与诊断**：`packages/opencorvus/src/lsp/{manager.ts,client.ts,javascript-bindings.ts}` 已有 Language Server Protocol（LSP，语言服务器协议）实现，但未暴露 HTTP 路由供 `CodeEditor.tsx` 消费，Right Dock 缺少独立 `Problems` 面板。
- **版本控制（Git）与变更审阅**：`packages/opencorvus/src/project/vcs.ts` 仅提供 `branch`/`branches`/`switchBranch`/`commit`/`push`/`diff`，缺少按文件/代码块（Hunk）的 `stage`/`unstage`/`discard`、新建分支、`git log` 提交历史与 `stash` 管理。
- **终端与本地开发端口**：`TerminalPanel.tsx` 缺乏面板内分屏、Shell Integration（命令块与退出码捕获）、可定制常用命令片段，以及自动识别 `localhost:<port>` 本地服务并一键同步至浏览器/端口栏的联动能力。

### 硬约束与验收指标
1. 单一事实源，禁止 fallback（后备路径）、旧协议兼容层、影子状态或双源配置。
2. 后端新增路由必须符合 `api:routes-check` 6 条静态规则及 OpenAPI/SDK/文档全链路一致；保护本地工作区并行任务修改（尤其是 `orchestrator.ts`/`session.ts`/`openapi.json`/`en-US.json`/`zh-CN.json`/`specs/README.md` 的无关差异），仅选择性提交当前里程碑精确范围。
3. 完整双语本地化（`en-US` 与 `zh-CN`，统一 `{{...}}` 插值），严格遵守设计系统 Cascading Style Sheets（CSS，层叠样式表）令牌（`check:css-tokens` 0 错、`check:i18n` 0 错）。
4. 仅编写聚焦的正向非 UI 单元测试；严禁新增、修改或运行任何 UI 自动化测试。
5. 每个里程碑必须通过独立隔离服务 + Node.js Playwright 有头可见 Chromium（`headless: false`，`1480×920 @2x`）实测 Light/`en-US` 与 Dark/`zh-CN`，逐张人工 `read_file` 目检截图，控制台错误、页面异常与非预期 HTTP 4xx/5xx 均为 `0`。
6. 严禁泄露或写入任何凭据、token 或敏感信息。

---

## 四里程碑总体实施蓝图

### Milestone 1（P0-A）：Live Chromium 真浏览器引擎接入右侧栏
- **后端（`packages/opencorvus/src/browser-use/` & `packages/opencorvus/src/server/routes/browser.ts`）**：
  - 在 `worker-entry.ts` 中区分 `headless` 与 `headed` 隔离 Chromium 实例（避免侧栏嵌入式真浏览器弹出多余桌面窗口），为 `startScreencast` 增加连接后立即推首帧机制与交互流畅节流（~75ms），支持 `resize_viewport`、`input` 低延迟键鼠/滚动/导航快速路径（不触发重型 ARIA 快照）及独立 PNG 截屏。
  - 在 `BrowserUseService` 中增加面向人类操作者的受控会话与交互 API（`operatorOpen`/`operatorClose`/`operatorTabs`/`operatorNewTab`/`operatorSelectTab`/`operatorCloseTab`/`operatorInput`/`operatorViewport`/`operatorScreenshot`），支持明确人类动作下的 loopback（本机回环）预览地址受信任放行（仍严守 `http:`/`https:`/`about:blank` 与 `blocked_origins` 策略）及与 Agent 会话的无冲突人机接力（`takeover`/`return`）。
  - 在 `routes/browser.ts` 中新增并规范校验以下路由，并同步 OpenAPI/SDK/API 文档：
    - `POST /browser/sessions/open`（`browser.open`）
    - `POST /browser/:browserSessionID/close`（`browser.close`）
    - `GET /browser/:browserSessionID/tabs`（`browser.tabs`）
    - `POST /browser/:browserSessionID/tabs`（`browser.newTab`）
    - `POST /browser/:browserSessionID/tabs/:tabId/select`（`browser.selectTab`）
    - `DELETE /browser/:browserSessionID/tabs/:tabId`（`browser.closeTab`）
    - `POST /browser/:browserSessionID/input`（`browser.input`）
    - `POST /browser/:browserSessionID/viewport`（`browser.viewport`）
    - `POST /browser/:browserSessionID/screenshot`（`browser.screenshot`）
- **前端（`packages/overlay/src/`）**：
  - 升级 `services/browser.ts`（修复 `mimeType` 解析并封装全部 Live Chromium 控制接口）。
  - 新增纯工具模块 `utils/browser-bookmarks.ts`（书签持久化/增删规范化）及扩展 `utils/browser-viewport.ts`（自定义 `W × H` 钳位 `320..3840` × `240..2160` + 画布坐标映射纯函数）。
  - 升级 `BrowserPreviewPanel.tsx` & `main.tsx`（透传当前会话 `sessionID`）：
    - 支持 **Live Chromium** 与 **Embed** 模式切换，并在 `web-card`（遭遇 `X-Frame-Options` / CSP 拦截时）提供一键 **“在 Live Chromium 中打开”** 主按钮；
    - Live Chromium 画布完整支持真实鼠标点击/双击/右键/滚轮/键盘输入与快捷键、精准坐标缩放映射、内置 Chromium 多标签页条（切换/新建/关闭）以及 Agent↔Human 协同控制条（接管/交回、自动发现当前会话的 Agent 浏览器）；
    - 顶栏与工具条新增 **书签收藏（☆/★ + 书签条）**、**一键截屏（发送到对话 / 下载 PNG）** 以及 **自定义 `W × H` 视口输入框**（联动真实 Chromium 视口缩放）。

### Milestone 2（P0-B）：内置 AI DevTools 抽屉（Console / Network / Elements / Performance）
- **后端**：扩展 `worker-entry.ts` / `service.ts` / `routes/browser.ts` 暴露实时 Console 全级别日志、Network 请求/状态/耗时记录、清理接口、JS REPL `eval`、坐标 DOM 元素检查（`inspect` 返回 selector/tag/id/classes/text/rect/computedStyles）与 Performance 指标。
- **前端**：在 `BrowserPreviewPanel.tsx` 底部新增可折叠/可调高的 AI DevTools 抽屉（Console + REPL + 一键发送报错到对话；Network 列表 + 一键发送失败请求到对话；跨引擎统一 Elements 元素拾取器与点评直达对话；Performance 面板）。

### Milestone 3（P1）：细粒度 Git 控制 + 编辑器 LSP 诊断/跳转与 Problems 面板
- **后端**：扩展 `vcs.ts` 与路由支持按文件/Hunk 的 `stage`/`unstage`/`discard`、新建分支、`git log` 与 `stash`；新增 LSP HTTP 路由包装 `packages/opencorvus/src/lsp/manager.ts`（diagnostics/hover/definition）。
- **前端**：升级 `ChangesPanel`/`FileChangesView`/`DiffPreviewPanel` 实现暂存/取消暂存/丢弃/建分支/历史/Stash；升级 `CodeEditor.tsx` 展示波浪线诊断、Hover 提示与 `Ctrl+Click`/`F12` 定义跳转；在 Right Dock 新增 `Problems` 面板（按级别筛选、点击直达代码行、一键发送到对话修复）。

### Milestone 4（P2）：终端深度增强与本地 Ports 自动联动
- **前端/后端**：终端面板内分屏、Shell Integration / 最近命令块与退出码捕获发送对话、可自定义保存常用命令片段；自动监听终端输出与活跃开发端口（`localhost:<port>`）并在终端状态栏 / `Ports` 视图中一键打开至侧边浏览器。

---

## 分里程碑验收记录

### Milestone 1 验收记录

#### Recall 补充与实施方案

- 本轮用户要求仅实施 P0-A，保留所有并行差异，禁止提交、回滚和用户界面自动化。按上文九个接口、双语、令牌、聚焦正向测试、客户端生成、文档、架构索引、类型及构建逐项验证。使用隔离真实服务检查运行路径，单列可见桌面目检结果。未委托。
- 已读全仓规范、当前架构 security-permission 与 07-panel-reactivity、右侧栏第六阶段、浏览器协议与运行时、控制进程、路由、面板、样式、测试和生成脚本。全仓检索确认两个面板入口、现有 BrowserLiveViewSurface 会话发现、BrowserTabs 选择逻辑和 nativeControlPeer 转发边界。现有 iframe 历史只记录外层输入，无法渲染禁止嵌套的页面。流只读且首帧依赖页面变化，单一启动缓存混淆有头和无头模式。
- 复用现有工具会话、每页操作队列、所有权取消、截图存储和视口契约。分开两种启动模式，输入不执行可访问性快照。按控制期校验会话，显式回环地址只在本次校验受信，跨进程沿既有已验证通道转发。面板按项目、对话和实例区分自建与附加，消费实际活动页和画面，复用会话发现与导航控件。书签使用独立本地存储键，无数据库、模型工具权限、发布或任务调度变更。
- 风险为异步切页、旧帧、迟到开会话、错误清理他人会话和并行生成覆盖。生成前已保存并审阅当前会话历史接口与语言文件差异，生成后核对差异。真实浏览器及可见桌面能力待实测。

#### P0-A 实施与验证

- 入口为 `POST /browser/sessions/open`，请求正文中的 `sessionID` 标明对话。其余八个操作支持查询参数 `sessionID`。对话尚未建立时面板使用独立临时所有者。自建会话默认隔离、无头、人工控制，附加只订阅现有会话。手动写入会先接管，交回会保留重新观察的要求。关闭最后一个标签时返回 `closed: true`、空标签列表与最后视口。
- 在 `packages/opencorvus` 运行 `bun test test/browser-use/operator-routes.test.ts test/browser-use/browser-use-contract.test.ts`，49 项通过，278 个断言。另运行 `bun test test/server/native-control-peer.test.ts`，2 项通过，10 个断言。使用两个真实进程核对中文地址输入转发，在接收端模拟工作进程。后端类型检查通过。
- 在 `packages/overlay` 运行 `bun test test/browser-bookmarks.test.ts test/browser-viewport.test.ts test/right-dock-chat-bridge.test.ts`，14 项通过，53 个断言。两套语言各新增 24 个浏览器键。开工时的每套 4,850 项原值逐项相同。
- 已执行客户端构建和 `docs:api`。文档新增 9 个操作。`api:routes-check` 通过 38 个文件的 6 项规则和清单核对，`docs:check` 通过 434 个操作、27 组，`check:architecture-index` 通过 21 份文档。生成器同时反映并行代码中的两个会话历史操作和任务轮次产物详情契约。未修改其路由源文件，未提交或推送。
- 独立开发服务通过原生 Node.js 工作进程和真实 Chromium 验证。静态空白页在同一条连接上收到 3840 × 2160 与 320 × 240 首帧，空历史前进和后退均成功。键鼠输入后保存的视口截图为 840 × 610，整页截图为 395 × 6404。
- 桌面人工复核使用独立有头 Chromium，1480 × 920，设备缩放 2。实际操作英文浅色和中文深色页面，查看禁止嵌入的本地项目文档、滚动、书签、标签切换与关闭、键入和全选、截图下载和草稿引用，未提交聊天消息。使用以 Agent 所有权打开的真实隔离会话检查发现、附加、接管、交回和脱离，脱离后服务端仍保留原 Agent 会话。嵌入模式输入 150 像素高度后，预览框实际钳位到 240。根据首轮目检收紧工具栏并让自适应尺寸跟随可用画布，修正启动时地址草稿与空活动页同步的顺序。

- 最终构建与渲染器公开接口检查通过，前端类型检查通过。语言检查通过两套语言各 4,875 个顶层键，样式检查通过 14,038 个引用和 284 个全局令牌。构建器提示第三方注解及分块体积，退出码为 0。
- 最终可见桌面复验在 `http://localhost:51896/ui/` 完成。英文浅色的禁止嵌入文档在启动和连接成功后均显示正确网址，双击选中单词。中文深色的 Agent 会话保留原视口，截图维持 Agent 控制，点击画布自动接管，交回后关闭面板仍可查到 Agent 所有权。结束前已清理本轮隔离会话及服务。所观察页面的控制台错误、页面异常和非预期 4xx/5xx 响应均为 0。未调用模型服务或操作用户日常浏览器。
- **主代理独立复核与缺陷修复**：
  - 独立复跑 `api:routes-check`（38 文件 / 6 规则）、`docs:check`（434 操作 / 27 组）、`check:architecture-index`（21 文档）、`check:css-tokens`（14,038 引用）、`check:i18n`（2 语言各 4,876 顶层键）、65/65 聚焦正向单元测试（后端 51 项 288 断言 + 前端 14 项 53 断言）及 `overlay` 类型检查全部通过。
  - 独立有头可见 Chromium（`1480 × 920 @2x`，`headless: false`）针对真实 `X-Frame-Options: DENY` + `CSP frame-ancestors 'none'` 交互页开展端到端目检时，捕获并根治了一处真实竞态缺陷：快速连续编辑自定义视口宽、高时，第二次 `commitDimension` 读到仍在途缩放前的旧 `live.state().viewport.width`，覆盖了刚提交的宽度。已在 `BrowserPreviewPanel.tsx` 中将 `customViewport` 收口为未决自定义尺寸单一事实源（切换预设或附加 Agent 会话时清零），重新执行 `typecheck` + `build` 后二次复验通过：截图回写草稿精确为 `900 × 620`，点击计数器实时递增至 `Clicks: 1`，多标签、书签、英文浅色与中文深色均视觉无瑕疵，控制台错误、页面异常与 HTTP 4xx/5xx 均为 0。

### Milestone 2 验收记录

#### Recall 与实施方案

- 本轮仅实施 P0-B：Live Chromium 内置控制台与 JavaScript 交互式求值、网络、元素拾取与点评、性能及一键插入对话草稿。保留并行差异，不提交、推送或回滚，语言文件仅增键。不委托，不做界面自动化。
- 已读仓库规范、当前 security-permission 和 07-panel-reactivity、右侧栏第六阶段与本方案、浏览器协议、工作进程、服务、跨进程控制、路由、生成脚本、面板、画布、草稿桥、样式及相关测试。全仓检索上述调用及历史决策：旧诊断仅保留错误/警告和失败请求，无法还原一般日志、成功请求或耗时；旧求值是模型工具，人工输入通道仅处理键鼠和导航，画布点击会接管。原生控制消息 16 KiB 上限也不足以容纳转义后的 16,000 字符表达式。
- 先在每个标签统一有界记录，按 Playwright 官方 Request 事件周期归并；从同一来源投影旧诊断、摘要和性能。四个操作走现有所有者校验、标签操作队列与本地转发，只有求值接管；为控制请求保留有界编码空间。按严格输入输出生成客户端与文档。不更改模型工具、数据库、任务调度或发布。
- 右栏按连接、标签、页面和可见期隔离读取与取消，拾取拦截画布输入，复用 contain 坐标投影与现有草稿桥；防止迟到结果、重复请求、敏感表单值和未转义网页内容泄露。双语和现有设计令牌覆盖可调抽屉。验收包括真实工作进程及路由、纯函数正向测试、客户端生成、文档及路由检查、架构索引、样式/语言、类型、构建与独立开发页可见桌面目检。实际浏览器和桌面可用性待验证。

#### P0-B 实施与验证（2026-12-19）

- `GET /browser/{browserSessionID}/devtools`（`browser.devtools`）按可选 `tabId` 读取每页最近 150 条日志、100 条页面异常、150 条请求和六项性能指标。工作进程按请求对象归并响应、下载完成和失败事件。`browser_observe` 诊断与摘要从这些记录投影，保留原字段和每类最多 50 条的限制；超出标签缓冲容量的早期记录会被淘汰。
- `POST /browser/{browserSessionID}/devtools/clear`（`browser.devtoolsClear`）按 `console`、`network` 或默认 `all` 清理。`POST /browser/{browserSessionID}/inspect`（`browser.inspect`）按 `x` 与 `y` 或独立 `selector` 读取元素。这三个操作保持 Agent 所有权。`POST /browser/{browserSessionID}/eval`（`browser.eval`）接管后在页面执行最长 16,000 字符的表达式，返回 `ownership: human`、耗时以及预览或异常。各操作沿用 `sessionID` 查询参数和本地转发，写请求正文可指定 `tabId`。
- 前端只在活动 Live 页订阅两秒刷新，按会话、标签、网址与可见期取消旧读取。抽屉高度 160–440 像素，支持命令历史、筛选、选取与点评、四类上下文插入草稿。浏览器输入与拾取复用同一画面缩放计算。英语、简体中文各仅新增 41 个 `browser_devtools.*` 键。
- 执行 `bun run --cwd packages/sdk/js build`、`bun run docs:api`，生成四项操作及双语参考页。`bun run api:routes-check`（38 文件、6 规则和清单）、`bun run docs:check`（438 操作、27 组）、`bun run check:architecture-index`（21 文档）通过。后端和前端 `typecheck` 通过。前端 `check:css-tokens`（14,134 引用、284 全局令牌）、`check:i18n`（两种语言各 4,918 顶层键）及 `build` 含渲染器公开接口检查通过。构建器有三方注解、模块分块及体积提示。
- 后端目录执行 `bun test test/browser-use test/server/native-control-peer.test.ts`：53 项通过、349 断言。真实工作进程访问本地页面，覆盖各日志级别、页面异常、200、500、中止请求、诊断、所有权、求值、坐标与选择器检查、缓冲淘汰和清理。另以两个进程和模拟接收端工作进程验证四条转发路径及长中文表达式。前端目录运行 `test/browser*.test.ts` 和 `test/right-dock-chat-bridge.test.ts`：53 项通过、205 断言。没有界面自动化测试。
- 可见桌面目检使用 Node.js 启动独立有头 Chromium，1460 × 900，访问隔离开发服务 `http://localhost:52497/ui/`。初次系统 Chrome 启动被拒后，在隔离服务显式配置已安装的 Chromium 运行时，完成实测。用禁止嵌入的本地项目论文页检查英文浅色控制台、历史、请求失败和清除、性能、选取链接、选择器查询、拖动、留白缩放与点评草稿。首轮发现窄栏尺寸徽标独占一行，调整为窄栏只保留既有尺寸输入，并突出批量发送数量。重新构建后在中文深色页面复核单行状态栏、批量错误草稿、网络、性能及抽屉关闭时启动拾取，选中链接并显示高亮和计算样式。仅插入草稿，未发消息。已关闭本轮独立浏览器和服务，未提交、推送或操作用户窗口。
- **主代理独立复核与视觉目检**：
  - 独立复跑 `api:routes-check`（38 文件 / 6 规则）、`docs:check`（438 操作 / 27 组）、`check:architecture-index`（21 文档）、`check:css-tokens`（14,134 引用）、`check:i18n`（2 语言各 4,918 顶层键）及 74/74 正向单元测试（后端 53 项 348 断言 + 前端 21 项 75 断言）全部通过。
  - 独立构建包含 `console.log`/`warn`/`error`、未捕获异常、`HTTP 200 /api/ok` 与 `HTTP 500 /api/fail` 且带 `X-Frame-Options: DENY` 的真实交互演示页，以 Node.js Playwright 有头可见 Chromium（`1480 × 920 @2x`，`headless: false`）全链路验收并人工逐张目检 4 张截图（英文浅色 Console+REPL `21 * 2 -> 42`、Network `500 /api/fail`、自定义 `720 × 480` 画布点击 `#cta-button` 像素级精准高亮+审阅点评发送对话、以及中文深色模式全量本地化界面），宿主控制台错误、页面异常与非预期 HTTP 4xx/5xx 均为 0。

### Milestone 3 验收记录
- 状态：待实施与验收

### Milestone 4 验收记录
- 状态：待实施与验收
