# Chrome / Edge 144+ 原生免插件直连、主线 CI 失败根因修复与 OpenCorvus 0.3.9 正式版发布

- **日期**：2026-12-24
- **状态**：已完成并通过公开交付验收
- **关联架构**：[04 — 扩展入口](../../current/architecture/04-extensions.md)、[05 — 配置与治理](../../current/architecture/05-config.md)、[07 — Overlay Panels And Task Evidence](../../current/architecture/07-panel.md)、[真实浏览器插件傻瓜式安装方案](2026-12-24-foolproof-browser-extension-install-and-usage.md)、[OpenCorvus 0.3.8 正式版发布](2026-12-24-release-0.3.8.md)

---

## Recall

- **用户原始要求与确认范围**：
  1. 在完成 `1b57ed82a`（傻瓜式 3 步插件安装与安装路径可靠性修复）并解释 Codex 自动安装原理后，用户明确指示：「修复剩余问题发发布新版」。
  2. 经多选确认最终执行范围：
     - **方案 B（Chrome / Edge 144+ 原生免插件直连）** + **修清主线 Continuous Integration（CI，持续集成）全部失败项**，随后发布 **`0.3.9`** 正式版；
     - **共享工作区 44 个其他并行任务的未提交文件保持原样隔离不动**，仅提交与发布 `main` 主线及本次任务交付内容。
- **硬约束**：
  - 严守显式浏览器身份边界：新增一等模式 `remote_debugging`，禁止跨模式静默降级，`storage` 导入/导出仅限 `isolated`，关闭会话时严禁关闭用户真实浏览器或非 OpenCorvus 创建的原有标签页。
  - 只用官方规范能力：读取本机默认 Chrome / Edge / Brave / Chromium 配置目录下的 `DevToolsActivePort` 并通过回环 Transmission Control Protocol（TCP，传输控制协议）探测确认存活（绝不触发浏览器确认弹窗），实际连接时直连 `ws://127.0.0.1:<port>/devtools/browser/...`（绕过 Chrome 144+ 不提供的 HTTP `/json/version`），由浏览器弹出官方「允许」确认框。
  - 单一事实源：设置页、右侧停靠栏与左下角提醒继续共用唯一组件 `BrowserExtensionCard` 与 `/global/browser-extension/status` 契约，完整双语（`zh-CN` / `en-US`）与 CSS（Cascading Style Sheets，层叠样式表）令牌合规。
  - 严禁新增、修改或运行任何 UI（User Interface，用户界面）自动化测试；界面改动通过 Node.js 启动可见 Playwright（`headless: false`）真实页面并人工逐张查阅截图验收。
  - 严格遵循 `RELEASE.md`：唯一更新日志来源 `CHANGELOG.md`（含完整 `zh-CN` / `en-US`）、`bun run version:bump 0.3.9` 对齐全部 14 份发布元数据、不可变源提交推送至 `origin/main`、派发 `.github/workflows/build.yml` 并验证 GitHub Release、双更新通道与官网双语更新日志公开回读。
- **已读资料与全仓调查结果**：
  - 已核查 `packages/opencorvus/src/browser/runtime/index.ts`、`packages/opencorvus/src/browser-use/{protocol,service,worker-entry.session,worker-entry.tabs,extension-bundle,tools}.ts`、`packages/opencorvus/src/server/routes/{browser,browser-extension}.ts`、`packages/opencorvus/src/skill/builtin/browser-use/SKILL.md`、`packages/opencorvus/node_modules/playwright-core/lib/coreBundle.js`（官方 `resolveChannelEndpoint` 与 `channelSessions.ts` 默认配置目录及 TCP 探活实现）。
  - 已核查前端 `BrowserExtensionCard.tsx`、`BrowserExtensionInstallPrompt.tsx`、`BrowserComputerPanel.tsx`、`BrowserPreviewPanel*.ts(x)`、`BrowserDockLive.tsx`、`BrowserLiveViewSurface.tsx`、`utils/browser-extension.ts`、`styles/surfaces/inspector.05.01-browser.css`。
  - 已核查 `main` 上最近 CI 运行（`51490351416` 与 `51505429790`）全部失败日志，并已在 Windows 本机实测复现全部 4 处根因。

---

## 一、问题深度与影响面分析

### 1.1 方案 B：Chrome / Edge 144+ 免插件原生直连（`remote_debugging`）
- **现状短板**：当前连接用户真实已登录浏览器只有 `extension` 一条路；在未上架官方商店前，所有用户都必须手动开“开发者模式”并“加载已解压的扩展程序”。而现代 Chrome 144+ / Edge 144+ 已原生内置 `chrome://inspect/#remote-debugging` / `edge://inspect/#remote-debugging` 开关，开启后在浏览器默认配置目录生成 `DevToolsActivePort`，外部桌面应用只需直连其 WebSocket 地址并在浏览器确认框点击「允许」即可直接复用已登录状态，完全无需装插件。
- **为什么不复用 `attached_chrome`**：`attached_chrome` 的公开契约是使用 OpenCorvus 托管的独立空配置目录 `chrome-cdp-profile`（且刻意拒绝默认目录）；将默认配置目录混入 `attached_chrome` 会破坏显式浏览器身份边界和现有契约测试。
- **方案设计（单源、正交、零静默降级）**：
  1. **协议与运行时**：
     - `BrowserModeSchema` 增加 `"remote_debugging"`。
     - `BrowserRuntime` 抽取公共 `parseDevToolsActivePort(contents)`（同时服务 `resolveChromeCdpEndpoint` 与默认目录发现，允许 `/devtools/browser` 及 `/devtools/browser/<id>`），新增 `resolveDefaultBrowserUserDataDirs`（对齐上游 Playwright `channelSessions.ts` 跨 Windows / macOS / Linux 规范目录，支持 `OPENCORVUS_BROWSER_REMOTE_DEBUGGING_USER_DATA_DIR` 测试隔离覆盖）、`probeLoopbackTcpPort`（250ms 纯 TCP 探活，避免过期 `DevToolsActivePort` 误报且不触发浏览器授权弹窗）、`discoverNativeRemoteDebugging` 与 `connectPlaywrightBrowserToNativeRemoteDebuggingInNodeProcess`（直连 `ws://` 跳过 HTTP `/json/version`，45s 连接等待用户点「允许」）。
     - `worker-entry.session.ts` 支持 `runtimeMode === "remote_debugging"`，复用浏览器默认上下文（`ownsContext = false`、`ownsBrowser = false`），执行网络策略、保持原生视口、禁用存储导出/导入、关闭会话时仅关闭 OpenCorvus 新建的标签页并断开传输层，绝不关闭用户浏览器或原有标签页。
     - `service.ts` 在 `browser_session(action="status")` 返回 `native_remote_debugging: { available, browser_name }`；`extension-bundle.ts` 为 `DetectedBrowser` 补充 `inspectUrl`；`routes/browser-extension.ts` 在 `BrowserExtensionStatus` 中返回 `nativeRemoteDebugging: { available, activeBrowser, browsers }`。
  2. **前端叠加层（唯一组件，全双语）**：
     - `BrowserComputerPanel` 模式选择器加入 `remote_debugging`（`原生直连` / `Native Connect`）；`BrowserLiveViewSurface` 增加对应模式显示标签。
     - `BrowserExtensionCard` 在未连接态提供清晰的「免插件直连（Chrome/Edge 144+ 推荐）」与「浏览器插件（3 步）」切换：
       - 免插件直连视图提供一键「复制调试页并打开 {{browser}}」（复制 `chrome://inspect/#remote-debugging` / `edge://inspect/#remote-debugging` 并拉起浏览器）+ 一句话指引（粘贴回车勾选允许远程调试，首次连接点允许）+ 实时检测状态；
       - 一旦检测到 `nativeRemoteDebugging.available === true`，立即呈现绿色就绪提示与一键「启用免插件直连」按钮；若当前模式已为 `remote_debugging`，呈现极简绿色「原生直连已就绪」卡片（右侧停靠栏直接提供「打开真实浏览器」按钮）。
     - `BrowserExtensionInstallPrompt`（左下角提醒）在 `currentMode === "remote_debugging"` 且 `nativeRemoteDebugging.available` 时自动退场，不再反复提醒安装插件。
     - 右侧停靠栏（`BrowserPreviewPanel` / `BrowserDockLive`）在用户选「真实浏览器」时，若当前配置为 `remote_debugging`（或免插件直连已就绪而插件未连），直接以 `mode: "remote_debugging"` 打开实时画面。

### 1.2 主线 CI 5 处失败根因与修复
1. **`packages/overlay/test/wave56-css-token-policy.test.ts`（`service tests` 必败）**：
   - `packages/overlay/script/css-token-policy.ts` 在 `9fe9443e8` 为 `contrastPairs` 新增了 `["--text-muted", "--dialog-inset"]`，但该单元测试的 `palette()` 夹具未同步声明 `--dialog-inset`，导致 `sample: missing color --dialog-inset`。
   - **修复**：同步补齐 `palette()` 中的 `--dialog-inset: var(--paper)`、期望对列表及失败场景循环。
2. **`packages/overlay/test/wave50-ownership.test.ts`（`service tests` 必败，由并行提交 `a7ab9ef09` 引入）**：
   - `a7ab9ef09` 将 `formatCompactTokens` 统一委托给 `formatTokenCount`（启用 `useGrouping: true`）并在 `wave34-overlay.test.ts` 确立契约：`zh-CN` 在低于「万」阈值时保留千位分组（如 `9,303`、`1,000`），但遗漏更新 `wave50-ownership.test.ts:124` 的旧断言 `"1000"`。
   - **修复**：将 `wave50-ownership.test.ts:124` 更新为 `"1,000"`，并在本机全量运行全部 275 个 `overlay` 单元测试文件（及 `transport-protocol`、`sdk/js`、`channel-runtime`、发布契约）确认零失败。
3. **`packages/opencorvus/test/wave19-database-v23-mcp-app.test.ts`（三平台 `unit 2/4` 必败）**：
   - 测试第 84/96/105/116 行硬编码校验数据库目标版本 `25`，但主线结构已演进至 `v26`。
   - **修复**：改为动态读取 `DATABASE_MIGRATIONS.at(-1)!.version`，消除每次迁移升级后的硬编码过期。
4. **`packages/opencorvus/src/rsi/genome-repo.ts`（Windows `unit 4/4` `W2` 必败）**：
   - `createGitCommitPlumbing` 调用 `git fast-import --quiet` 写入纯对象库提交（从不检出工作区），但 GitHub Actions `windows-latest` 上的新版 Git for Windows 默认开启 `core.protectNTFS=true`，在 `fast-import` 校验树路径时拒绝含引号的虚拟路径 `'skills/demo-skill/notes "v1"/sub dir/spec.txt'`（`fatal: invalid path`）。
   - **修复**：在 `createGitCommitPlumbing` 中显式传入 `["-c", "core.protectNTFS=false", "fast-import", "--quiet"]`（仅影响该纯对象库管道调用，不修改宿主任何全局配置）。
5. **`packages/opencorvus/src/rsi/runtime-health.ts` + `genome-repo.ts` + `test/rsi/gateway-rsi-genome.test.ts`（Windows `unit 1/4` 偶发/高频必败）**：
   - `gateway-rsi-genome.test.ts` 第 3 个测试触发了异步 `SessionStart` 钩子（`genome-start-hook-v2`）但未等待 `RuntimeExecutionSettlement` 收敛便删除临时目录并进入下一个测试的 `resetMemoryDatabase()`；该迟到异步钩子退出非零后触发 `GenomeTreeCache.reportHookFault` → `genome-repo.ts:1088` 将 `deploymentHealth.get().record(...)` 放入 `Database.effect(async () => ...)`，而外层同步 `try/catch` 无法捕获异步异常；同时 `runtime-health.ts:55` 未校验目标 `activationID` 是否仍存在于 `rsi_activation`，直接插入触发 `SQLITE_CONSTRAINT_FOREIGNKEY` 未捕获拒绝，击穿下一个测试 `mounts QuickJS WASM micro-tools`（0.60ms 瞬败）。
   - **修复**：
     - `runtime-health.ts`：在事务内插入健康事件前核验 `rsi_activation` 行仍存在，不存在时安全返回 `undefined`（真实生产中同样保护延迟异步钩子与历史清理并发）；
     - `genome-repo.ts`：`hookFault` 与 `integrityFault` 将 `try/catch` 移入 `Database.effect(async () => { ... })` 内部，杜绝未捕获异步拒绝；
     - `gateway-rsi-genome.test.ts`：在 `beforeEach` 与 `afterAll` 重置数据库前通过 `RuntimeExecutionSettlement.acquireSettlementGate()` 取消并等待 `declarative_hook_async` 彻底收敛。

---

## 二、验证与 0.3.9 发布计划

1. **后端、SDK、文档与契约验证**：
   - `bun run --cwd packages/sdk/js build`、`bun run docs:api && bun run docs:check`、`bun run api:routes-check`、`bun run check:architecture-index`、`bun run check:package-topology`、`bun run check:sdk-imports`、`bun run check:module-topology`
   - `bun run --cwd packages/opencorvus typecheck`、`bun run --cwd packages/overlay typecheck`、`bun run --cwd packages/overlay check:css-tokens`、`bun run --cwd packages/overlay check:i18n`、`bun run --cwd packages/overlay build`
   - 聚焦测试：`browser-extension-relay.test.ts`、`browser-use-contract.test.ts`、新增 `native-remote-debugging.test.ts`、`packages/overlay/test/browser-extension.test.ts`、`packages/overlay/test/wave56-css-token-policy.test.ts`、`test/wave19-database-v23-mcp-app.test.ts`、`test/rsi/wave2-hardening.test.ts`、`test/rsi/gateway-rsi-genome.test.ts`。
2. **真实可见 GUI 与免插件直连端到端视觉验收（Node.js Playwright `headless: false`）**：
   - 启动隔离 `OPENCORVUS_HOME` 服务，结合真实独立 Chromium 实例生成的 `DevToolsActivePort`（通过 `OPENCORVUS_BROWSER_REMOTE_DEBUGGING_USER_DATA_DIR` 隔离注入，不触碰用户日常浏览器），实测：
     1. 未开启远程调试时的「免插件直连（推荐）」与「安装插件」双视图（Light / `zh-CN` 与 Dark / `en-US`）；
     2. 真实 Chromium 启动并写出 `DevToolsActivePort` 后，前端自动检测绿色就绪、点击「启用免插件直连」切入 `remote_debugging`、左下角提示自动退场、右侧停靠栏直接打开真实浏览器实时画面并导航交互；
     3. 全程 0 控制台错误、0 页面异常、0 非预期 HTTP 错误，逐张 `read_file` 人工审阅截图。
3. **0.3.9 版本发布与公开回读验收**：
   - 更新 `CHANGELOG.md` 新增 `0.3.9 - 2026-12-24` 完整双语更新日志；执行 `bun run version:bump 0.3.9`；校验 `version:check`、`check-release-notes.ts 0.3.9`、11 组发布契约测试、`bun audit`、`cargo check`（默认与 `--no-default-features`）与 `cargo test`；
   - 精确暂存并提交本任务文件，同步 `origin/main` 并推送；
   - 派发 `.github/workflows/build.yml`（`version=0.3.9`、`expected_source_sha=<HEAD>`），跟踪至全绿并实测回读 GitHub Release `v0.3.9`、双更新通道 `latest.json` 及官网 `/changelog/` 与 `/zh-cn/changelog/`。

---

## 三、本地执行与验收记录

### 3.1 静态契约、类型检查与非界面单测
- `bun run --cwd packages/sdk/js build` & `bun run docs:api && bun run docs:check`：通过（474 个操作、28 个分组，SDK 与中英文 API 参考一致）。
- `bun run api:routes-check`、`check:architecture-index`、`check:package-topology`、`check:sdk-imports`、`check:module-topology`（0 静态/动态环）、`check:database-migrations`（v26 + v20 自愈）、`check:release-mutation-topology`、`check:process-package-publication`：全部通过。
- `bun run --cwd packages/overlay check:css-tokens`（14,213 引用、明暗对比度 ≥ `4.69:1`）、`check:i18n`（2 语言、5,537 顶层键对称）、`packages/opencorvus typecheck`、`packages/overlay typecheck`、`packages/channel-runtime typecheck`：全部通过。
- `bun audit`：0 漏洞（1,764 packages）；`bun install --frozen-lockfile --no-progress --ignore-scripts`：无漂移。
- `bun run version:check` & `bun ./script/check-release-notes.ts 0.3.9`：全部 14 份发布元数据对齐 `0.3.9`，双语更新日志通过。
- `bun run --cwd packages/overlay build`（`build:vite` + `check:renderer-surface`）：通过，且验证打包产物 `ReleaseNotesPanel-DaSbgzt-.js` 已内嵌 `0.3.9` 中英双语更新日志。
- 聚焦正向与 CI 修复测试全部通过：
  - `packages/overlay/test/{browser-extension,browser-dock,wave56-css-token-policy}.test.ts`：**21 pass / 0 fail / 88 expect()**；
  - `packages/opencorvus/test/browser-use/{browser-extension-relay,native-remote-debugging}.test.ts`：**10 pass / 0 fail / 103 expect()**；
  - `packages/opencorvus/test/browser-use/{browser-use-contract,attached-context,operator-routes,worker-lifecycle,devtools-routes,screenshot-resources}.test.ts` & `browser-authorization-lifetime.test.ts` & `computer-use-contract.test.ts`：全部通过；
  - `packages/opencorvus/test/wave19-database-v23-mcp-app.test.ts`（v1 & v22 升至 v26）、`test/rsi/gateway-rsi-genome.test.ts`（全部 6 项含 QuickJS WASM）、`test/rsi/wave2-hardening.test.ts`（全部 10 项含 Windows `fast-import` W2 与异步钩子 W7）：全部通过。

### 3.2 真实可见 GUI 与真实 Chromium 免插件直连视觉验收
- 使用 Node.js Playwright 有头可见窗口（`headless: false`，`1480×920 @2x`）连接隔离 `OPENCORVUS_HOME` 与独立 `--project-dir` 启动的本地服务，配合独立真实 Chromium 进程（`--remote-debugging-port=0` 写出真实 `DevToolsActivePort`）完成全链路验证：
  - 全流程记录 `consoleErrors = 0`、`pageErrors = 0`、`httpErrors = 0`；
  - **Light / `zh-CN`**：左下角「真实浏览器 | 连接」弹层默认呈现「免插件直连（推荐）」，点击第 1 步准确复制 `chrome://inspect/#remote-debugging`；切换「浏览器插件」页签正常；设置页「浏览器与桌面」展示 5 项模式（含「原生直连」）；真实 Chromium 启动写出 `DevToolsActivePort` 后，界面自动翻绿显示「已检测到 Google Chrome 开启免插件直连」与一键「立即启用免插件直连」；点击启用后模式切换为 `remote_debugging`、卡片进入「免插件直连已就绪」，左下角提示自动退场（`promptCountAfterEnable = 0`）；
  - **Dark / `en-US` 与右侧栏真实 CDP 投屏**：切换深色与英文后全部文案与对比度清晰无截断；打开右侧停靠栏「浏览器 → Live Chromium → Real browser」，点击「Open Real Browser」通过真实 Node.js Playwright 工作进程直连 `DevToolsActivePort` WebSocket，成功导航至测试页并实时流式渲染画面（`liveConnected = true`）；断开连接后用户真实 Chromium 窗口与原有标签页完整保留（`existingTabSurvived = true`）；关闭该 Chromium 后界面平滑回退至未连接引导态；
  - 人工逐张审阅全部 9 张截图，并在首轮复核后即时优化了文案一致性（「真实浏览器 / 连接 / 未连接」）及方式切换栏与已检测卡片的排布层级，复检确认无误。

---

## 四、远端 CI、发布流水线与公开回读验收记录

- **主线提交与全平台 CI 验证**：
  - 核心功能、CI 修复与 0.3.9 升版提交：`1e604340dae254db8f75dbe79af8ffc5b200c724`；
  - CI 实跑捕获并补齐 `a7ab9ef09` 遗留过期测试 `wave50-ownership.test.ts` 的提交：`10e3a01ed3bd85bf52bb3e8f6b985bb04d931440`；
  - 全平台 CI [`51521149917`](https://github.com/yangheng95/opencorvus/actions/runs/51521149917)（`10e3a01ed`，耗时 `1h11m37s`）：`changes`、`dependency audit`、`verify`、`service tests`、Linux 4/4、macOS 4/4、Windows 4/4 及最终聚合检查 `CI passed` **全部通过**；CodeQL [`51521149872`](https://github.com/yangheng95/opencorvus/actions/runs/51521149872) 同步通过。
- **正式版发布流水线（`.github/workflows/build.yml`）**：
  - 流水线运行 [`51532714874`](https://github.com/yangheng95/opencorvus/actions/runs/51532714874)（绑定不可变源提交 `10e3a01ed3bd85bf52bb3e8f6b985bb04d931440`）：`2026-12-24T07:06:40Z` 启动、`2026-12-24T07:46:06Z` 完成，总耗时 **`39m26s`**（60 分钟预算内一次零失败通过）；
  - 委托官网部署 [`51537808137`](https://github.com/yangheng95/opencorvus/actions/runs/51537808137)（`deploy opencorvus.com`）：耗时 `6m40s` 通过。
- **独立公开回读核验**：
  - **GitHub Release `v0.3.9`**（<https://github.com/yangheng95/opencorvus/releases/tag/v0.3.9>）：`isDraft = false`、`isPrerelease = false`、已标记 **`Latest`**、`publishedAt = 2026-12-24T07:38:50Z`；归属回执 `run-id=51532714874 source-sha=10e3a01ed3bd85bf52bb3e8f6b985bb04d931440`；完整挂载 **29 份独立资产**（五平台 GUI 安装包与 `.sig` 签名、五平台 CLI 归档与 3 份 x64 baseline 归档、`latest.json`、`SHA256SUMS`、`LICENSE`、`THIRD_PARTY_NOTICES.md`），中英双语正文与 `CHANGELOG.md` 一致。
  - **双桌面更新通道**：回读 `desktop-update-stable` 与 `desktop-update-beta` 的 `latest.json`，均已推进至 `version = 0.3.9`，且五平台（`linux-x86_64`、`linux-aarch64`、`darwin-x86_64`、`darwin-aarch64`、`windows-x86_64`）更新地址全部指向 `v0.3.9`。
  - **官网双语更新日志**：抓取线上 `https://opencorvus.com/changelog/` 与 `https://opencorvus.com/zh-cn/changelog/` 执行 `bun ./script/check-release-notes.ts 0.3.9 --verify-pages` 通过；详情页 `https://opencorvus.com/changelog/0.3.9/`（HTTP 200，25,971 字节）与 `https://opencorvus.com/zh-cn/changelog/0.3.9/`（HTTP 200，23,075 字节）均已公开可访问。

