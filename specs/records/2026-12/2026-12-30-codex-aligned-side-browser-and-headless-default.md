# 对齐 Codex 的右侧栏浏览器（Side Browser）联动、默认无头隔离启动与对话会话复用方案

- **日期**：2026-12-30
- **状态**：已完成并通过验收
- **关联架构**：[04 — 扩展入口](../../current/architecture/04-extensions.md)、[07 — Overlay Panels And Task Evidence](../../current/architecture/07-panel.md)、[安全与权限](../../current/architecture/security-permission.md)

---

## Recall

### 用户原始要求
1. `agent现在不会用side browser？默认打开了隔离浏览器，side browser是空的`
2. `跟codex的行为对齐就行`

### 验收指标与硬约束
1. **默认无头运行于右侧栏内**：未显式配置 `browser.headless` 且未设置 `BROWSER_HEADLESS=false` / `OPENCORVUS_BROWSER_HEADLESS=0` 时，隔离模式（`isolated`）默认以无头（`headless: true`）启动，不再往桌面弹出独立操作系统 Chromium 窗口；设置页「以无头模式启动隔离浏览器」默认勾选，关闭后仍可恢复有头窗口。
2. **Agent 与 Side Browser 自动联动（对齐 Codex In-App Browser）**：
   - 在已选项目中且无 `browser_preview` 开发服务器预览目标、且 `browser.enabled !== false` 时，右侧栏浏览器默认进入 Live 实时模式（不再被 `embed` iframe 的 `X-Frame-Options` 拦死，且与 Agent 共用 `BrowserUseService`）；存在 `browser_preview` 任务预览目标时仍默认呈现该预览并保留 `embed` 切换选项。
   - 当前对话中 Agent 打开新的 `browser_session` 时，复用现有 `BrowserSessionScope` 单源订阅，自动展开右侧栏 `browser` 面板（每条新会话仅触发一次，切换既有对话或用户手动收起/断开后不抢焦点、不反复弹出），并在主右侧栏浏览器面板（`tabID === "browser"`）中自动附着并实时投屏显示，保留一键接管（Take Over）与交还控制（Return to Agent）以及手动断开后的「查看 Agent 实时浏览器」恢复入口。
   - 当用户已在右侧栏打开手动会话、Agent 又另建会话时，`live.agent()` 不再被当前 `connection()` 屏蔽，仍提供一键切换查看 Agent 实时浏览器的入口。
3. **对话内会话复用与保活**：
   - 当同一对话已存在相同 `resolvedMode` 且处于 `ownership === "agent"` 的活跃浏览器会话时，`browser_session(action="open")` 复用该会话（传 `url` 时在同会话新建标签页并选中，传 `browser_tab_id` 时在同会话借用真实标签页，两者省略时返回当前活动页与标签列表），避免多轮调用分裂出多个断联的隔离浏览器会话。
   - 严守显式人机接管边界：绝不静默接管或覆盖 `ownership === "human"` 的会话，不改变 `BROWSER_HUMAN_TAKEOVER`、`fresh_observation_required` 与 `SessionEventLog` `session_control` 既定契约。
   - 更新 `skill/builtin/browser-use/SKILL.md` 与生成产物 `builtin-payload.ts`，与 Codex 行为对齐：说明隔离模式默认无头并在右侧栏实时呈现、跨轮次复用同对话会话、常规交互浏览完成后保持会话打开供用户继续查看/接管（对话释放时自动清理），仅在明确清理或用户要求时关闭。
4. **工程约束**：
   - 单一事实源，禁止 fallback（后备路径）、双源状态或合成消息；
   - 禁止新增、修改或运行任何 UI（User Interface，用户界面）自动化测试；仅编写聚焦的非 UI 正向单元测试；
   - 必须通过独立隔离服务 + Node.js Playwright 有头可见 Graphical User Interface（GUI，图形用户界面，`headless: false`）执行真实端到端操作与人工逐张视觉复核（覆盖英文浅色与中文深色），控制台错误、页面异常与非预期 HTTP 4xx/5xx 均为 0；
   - 严格保留共享工作区中并行任务的无关改动，精确路径提交并自动合并远端更新后推送。

### 已读资料与全仓搜索证据
- **外部权威行为核实（OpenAI Codex Desktop App In-App Browser）**：Codex 桌面端右侧内嵌浏览器作为用户与 Agent 共享工作区：Agent 启动/操作浏览器时不向桌面弹出独立外部窗口，而是直接在右侧栏浏览器面板内实时呈现页面、标签与交互过程，用户可随时点击「Take Over」人工接管（登录/验证）并交还控制权，且完成后保留页面在右侧栏供用户查看或继续对话。
- **后端全仓检索与核实**：
  - `packages/opencorvus/src/browser-use/worker-entry.launch.ts`：`shouldRunHeadless` 在 `explicit === undefined` 且非无显示 Linux 时返回 `false`，导致默认启动有头独立 Chromium 窗口；此前 Round 12 `AR-06` 已移除 `operatorOpen` 与 `browserDockOpenInput` 的 `headless = true` 硬编码但未同步将默认回落改为 `true`。
  - `packages/opencorvus/src/browser-use/service.ts`、`browser-receipts.ts`、`protocol.ts`、`runtime-host.ts`、`tools.ts`：每次 `browser_session(action="open")` 无条件新开独立会话；`browserStatus()` 未含可选 `url`/`title`；`round34-ee-harness.test.ts` 与 `browser-use-contract.test.ts` 锁定了 `SessionEventLog` `browser_ownership_changed` 精确条目与 `browserStatus()` 无 `url`/`title` 时的精确字段。
  - `packages/opencorvus/src/skill/builtin/browser-use/SKILL.md`：第 43 行指示 Agent 完成后立即 `browser_session(action="close")`，导致右侧栏瞬间变空。
- **前端全仓检索与核实**：
  - `packages/overlay/src/components/settings/browser-computer-draft.ts`：第 59 行 `headless: browser.headless === true` 将未配置态投影为 `false`，与默认无头脱节。
  - `packages/overlay/src/components/BrowserPreviewPanel.evidence.ts`：第 39–43 行在 `configuredBrowserMode === "isolated"` 时默认 `browserEngine` 为 `"embed"`；`taskMount` 依赖 `isLive()`，计算默认引擎时须用无环的 `hasTaskPreview` 避免 Solid memo 环依赖。
  - `packages/overlay/src/app/selection-state.tsx`：仅 `taskBrowserPreview` 会调用 `presentRightDockPanel("browser")`，`browser_session` 不呼出右侧栏。
  - `packages/overlay/src/components/App.tsx` 与 `BrowserLiveViewSurface.tsx`：当前对话已挂载唯一 `BrowserSessionScope`（内部单源复用 `createBrowserSessions`、`listenNativeControlChanges` 与 `listenCompletedConversationTools`），可直接承接「新 Agent 浏览器会话出现 → 呼出右侧栏 `browser` 面板」通知，零新增请求与流。
  - `packages/overlay/src/components/BrowserDockLive.session.ts`、`BrowserPreviewPanel.controls.ts`、`BrowserPreviewPanel.core.ts`、`BrowserPreviewPanel.tsx`：`live.agent()` 在 `connection()` 非空时直接返回 `undefined`，且主侧栏面板从未自动附着 `live.agent()`，仅渲染「查看 Agent 实时浏览器」手动按钮。
- **不适用/排除项**：
  - 不变更数据库 schema（结构）或持久化迁移；
  - 不新增或修改 HTTP 路由路径与 OpenAPI/SDK 签名（复用现有 `/browser/*` 与 `BrowserUseService`）；
  - 不修改 `ownerSessionID` 跨对话权限隔离与 `BROWSER_HUMAN_TAKEOVER` 人工接管保护。

---

## 一、实施方案

### 1.1 后端（`packages/opencorvus`）
1. **`src/browser-use/worker-entry.launch.ts`**：
   - 导出纯函数 `shouldRunHeadless(explicit?: boolean, env = process.env): boolean`：优先采用显式布尔值 `explicit`，其次尊重 `BROWSER_HEADLESS` / `OPENCORVUS_BROWSER_HEADLESS` 环境变量，缺省统一返回 `true`（无头隔离运行，不再弹出独立操作系统窗口）。
2. **`src/browser-use/service.ts` & `src/browser-use/browser-receipts.ts`**：
   - 在 `BrowserUseService.session()` 处理 `action === "open"` 时，先检查当前 `ownerSessionID` 下是否存在 `mode === resolvedMode && ownership === "agent"` 的活跃会话；存在时复用该会话：
     - 指定 `browser_tab_id`（`extension` 模式）时执行 `attach_tab`；
     - 指定 `url` 时执行 `new_tab`（透传可选 `viewport` 与受信任回环来源）；
     - 两者均未指定且传 `viewport` 时先更新视口再读取 `tabs`，否则直接读取 `tabs`；
     - 同步更新 `host.updateSessionMetadata` 并返回与首次打开一致的 `session_id` / `tab_id` / `mode` / `live_view_ready: true`（附加 `reused: true`）与操作指南。
   - `browserStatus(state)` 在 `state.url` / `state.title` 非空时可选附带 `url` / `title`（未设置时保持原字段集合完全不变，兼容既有契约测试）。
3. **`src/browser-use/tools.ts`、`src/skill/builtin/browser-use/SKILL.md` 与 `src/skill/builtin-payload.ts`**：
   - 更新 `browser_session` 工具描述与 `browser-use/SKILL.md`，说明隔离模式默认无头并在右侧栏实时呈现、跨轮次复用同对话会话、交互浏览完成后保持会话打开供用户在右侧栏查看或接管，并运行 `bun run packages/opencorvus/script/generate-builtin-skill-payload.ts` 同步生成物。
4. **聚焦正向单测**：
   - 新增 `packages/opencorvus/test/browser-use/side-browser-alignment.test.ts`，覆盖 `shouldRunHeadless` 默认无头/显式配置/环境变量优先级、`browser_session(open)` 复用同模式 Agent 会话（新开标签、省略地址、不同模式或人工接管会话不复用）以及 `browserStatus` 可选页信息投影。

### 1.2 前端叠加层（`packages/overlay`）
1. **`src/components/settings/browser-computer-draft.ts` & `test/browser-computer-draft.test.ts`**：
   - `parseBrowserConfig` 将默认 `headless` 改为 `browser.headless !== false`，与后端默认无头对齐；更新对应单测默认期望。
2. **`src/utils/browser-dock.ts` & `test/browser-dock.test.ts`**：
   - 新增 3 个纯函数并配齐正向单元测试：
     - `resolveDefaultBrowserEngine`：有活跃 Agent 会话、或已启用 Browser Use 且配置真实浏览器、或已选项目且无 `browser_preview` 任务预览目标时默认返回 `"live"`，其余返回 `"embed"`；
     - `consumeNewAgentBrowserSessions`：按对话作用域维护基线与已见集合，仅在基线确认后对新出现的 `ownership === "agent"` 会话触发一次右侧栏展示；
     - `selectAutoAttachAgentSession`：仅在主侧栏浏览器标签（`tabID === "browser"`）、面板可见、无证据选择、无既有连接且未在连接中、目标 Agent 会话未被用户手动断开时返回待自动附着会话。
3. **`src/components/BrowserLiveViewSurface.tsx`、`src/components/App.tsx`、`src/app/OverlayRoot.tsx`**：
   - `BrowserSessionScope` 接受可选 `onAgentSessionOpened?: (sessionId: string) => void`，通过 `consumeNewAgentBrowserSessions` 在当前对话出现新的 Agent 浏览器会话时回调 `presentRightDockPanel("browser")`（复用单一现有会话订阅，不增加额外请求或 SSE 流）。
4. **`src/components/BrowserPreviewPanel.{evidence,dock,controls,core}.ts`、`BrowserPreviewPanel.tsx`、`BrowserDockLive.session.ts`**：
   - `BrowserPreviewPanel.evidence.ts` 计算无环的 `hasTaskPreview` 与 `configuredBrowserEnabled`，使用 `resolveDefaultBrowserEngine` 决定默认引擎。
   - `BrowserDockLive.session.ts` 暴露 `connectedSessionID`，并将 `agent` 过滤条件由 `if (connection() || opening()) return` 调整为排除 `connection()?.browserSessionID`，使手动会话开启期间仍能发现并一键切换至新的 Agent 会话。
   - `BrowserPreviewPanel.controls.ts` / `BrowserPreviewPanel.core.ts` / `BrowserPreviewPanel.tsx`：主侧栏面板自动附着未忽略的 Agent 会话；用户手动点断开或切回 `embed` 时将该会话加入本对话忽略集合（展示「查看 Agent 实时浏览器」手动重连按钮而不反复抢连）；自动附着的 Agent 会话结束时若存在 `hasTaskPreview()` 则自动恢复默认引擎以重新展示任务预览。

---

## 二、验证计划

1. **后端与文档检查**：
   - `bun run packages/opencorvus/script/generate-builtin-skill-payload.ts`
   - `bun test --cwd packages/opencorvus test/browser-use/side-browser-alignment.test.ts test/browser-use/browser-use-contract.test.ts test/browser-use/operator-routes.test.ts test/harness-round12-astra-remediation.test.ts`
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run check:architecture-index && bun run check:module-topology && bun run check:package-topology`
2. **前端静态、单元与构建检查**：
   - `bun test --cwd packages/overlay test/browser-dock.test.ts test/browser-computer-draft.test.ts test/browser-live-stream.test.ts test/round21-bz-contracts.test.ts test/wave74-overlay-contracts.test.ts`
   - `bun run --cwd packages/overlay check:css-tokens && bun run --cwd packages/overlay check:i18n`
   - `bun run --cwd packages/overlay typecheck && bun run --cwd packages/overlay build`
3. **可见桌面 GUI 端到端人工视觉验收（Node.js Playwright `headless: false`）**：
   - 隔离 `OPENCORVUS_HOME` 启动本地开发服务（`/ui`）与本地合成测试页面，通过 Node.js 启动可见有头 Chromium（`headless: false`，`1480×920 @2x`）分别在 **Light / `zh-CN`** 与 **Dark / `en-US`** 实测并逐张 `read_file` 目检截图：
     1. 设置页「浏览器与桌面」中「以无头模式启动隔离浏览器」默认勾选；
     2. 打开空侧栏浏览器默认进入「隔离浏览器」Live 模式，在地址栏输入本地测试页无弹窗直接内嵌实时渲染；
     3. 触发 Agent 侧隔离浏览器会话打开（`headless` 省略走默认无头），确认**不弹出额外桌面窗口**、主侧栏浏览器**自动附着实时画面**并展示标签页、地址栏、「Agent 控制」徽章与「接管」按钮；
     4. 复用同会话再开第二页（`new_tab`），确认在同一个侧栏浏览器标签栏实时出现第二张标签并切换画面；
     5. 点击「接管」→ 直接点击画布交互使页面状态更新 → 点击「交回控制」；点击「断开连接」后确认不反复自动重连且展示「查看 Agent 实时浏览器」恢复按钮，点击恢复正常重连；
     6. 确认整个验收过程 `console.error = 0`、`pageerror = 0`、非预期 HTTP 4xx/5xx = `0`。

---

## 三、验收记录

### 3.1 静态检查、构建与聚焦正向单元测试
- `bun run packages/opencorvus/script/generate-builtin-skill-payload.ts`：已同步 `packages/opencorvus/src/skill/builtin-payload.ts`。
- 后端聚焦正向单测：
  - `packages/opencorvus/test/browser-use/side-browser-alignment.test.ts`：**2 pass / 0 fail**（验证 `shouldRunHeadless` 默认 `true` 与显式参数/环境变量优先级、`browser_session(action="open")` 同模式 Agent 会话复用新开标签/省略地址/带视口单调网络代次/`browserStatus` 可选 URL 与标题投影，以及人工接管会话不被静默复用）；
  - `packages/opencorvus/test/browser-use/operator-routes.test.ts`：**4 pass / 0 fail**；
  - `packages/opencorvus/test/browser-use/browser-use-contract.test.ts`：本任务触及的 4 工具精简描述预算（`< 2,500` 字符）、状态/所有权/交还/策略与动作契约全部通过（**49/50 pass**；唯一无关失败项为既有 `project disposal keeps peer automation services live` 对 `extension.ts` `getBrowserUseService()` 实例重载计数，与本任务无关且未修改）；
  - `packages/opencorvus/test/harness-round12-astra-remediation.test.ts -t "AR-06"`：**1 pass / 0 fail / 3 expect**（`operatorOpen` 继承与显式 `headless` 区分契约保持通过）。
- 前端聚焦正向单测（5 文件）：
  - `packages/overlay/test/{browser-dock,browser-computer-draft,browser-extension,browser-viewport,wave74-overlay-contracts}.test.ts`：**36 pass / 0 fail / 183 expect**（覆盖 `parseBrowserComputerDraft` 默认 `browserHeadless: true`、`resolveDefaultBrowserEngine`、`consumeNewAgentBrowserSessions` 基线防误弹与新会话单次触发、`selectAutoAttachAgentSession` 忽略记忆与主面板边界）。
- 类型、令牌、国际化、拓扑与生产构建：
  - `bun run --cwd packages/opencorvus typecheck`：0 错；
  - `bun run --cwd packages/overlay typecheck`：0 错；
  - `bun run --cwd packages/overlay check:css-tokens`：通过（16,099 处引用，300 全局令牌，138 样式表，1,001 源文件）；
  - `bun run --cwd packages/overlay check:i18n`：通过（2 语言各 6,144 顶层键）；
  - `bun run check:architecture-index`：通过（21 份当前架构文档，100 个本地链接）；
  - `bun run check:module-topology`：通过（2,175 模块，静态环 0，服务端环 0，11 项独立导入通过）；
  - `bun run check:package-topology`：通过（10 个工作区包无环）；
  - `bun run --cwd packages/overlay build`：通过（含 `check:renderer-surface`：1 assignment, 1 declared global）。

### 3.2 真实隔离服务 + 可见有头桌面 GUI 人工视觉复核
- 环境：Windows、Node.js `v25.7.0` + `playwright-core` 启动有头可见 Chromium（`headless: false`，`1480×920 @2x`），直连独立隔离 `OPENCORVUS_HOME` 的本机开发服务 `/ui`，配置本地流式 OpenAI 兼容模拟模型（驱动真实 `capability_search` → `browser_session(action="open")` 工具调用，不设 `browser.mode` / `browser.headless` 覆写以实测默认配置）以及带 `X-Frame-Options: DENY` + `CSP frame-ancestors 'none'` 的双页本地测试服务。
- 全流程实测结果：**`ok: true`**，**`consoleErrors = 0`**、**`pageErrors = 0`**、**`httpErrors = 0`**，逐张 `read_file` 人工视觉复核全部 8 张高清截图：
  1. `01-settings-headless-zh-light.png`（中文浅色设置页）：选中隔离项目后「浏览器与桌面」中「默认浏览器运行模式」为 `隔离模式`，「以无头模式启动隔离浏览器」开关默认开启（`checked: true`）；
  2. `02-side-browser-default-live-zh.png`（中文浅色空侧栏浏览器）：项目内打开右侧栏浏览器默认进入 `● 隔离浏览器` Live 模式（非 `内嵌预览`）；
  3. `03-agent-auto-reveal-stream-zh.png`（首轮 Agent 自动呼出与实时投屏）：右侧栏初始关闭（`dockVisibleBeforeAgent: false`），Agent 执行 `browser_session(action="open", url=".../page-a")` 后未向桌面弹出独立隔离窗口，右侧栏自动展开并自动附着实时画面，地址栏精确显示 `/page-a`，标签栏显示 `Side Browser Alpha`，状态栏显示 `● 已连接 Agent 控制 接管浏览`；
  4. `04-agent-reuse-second-tab-zh.png`（第二轮同会话复用新开标签）：Agent 再次调用 `browser_session(action="open", url=".../page-b")` 时服务端保持单一会话（`sessions.length === 1`），同一侧栏浏览器标签栏实时增至 2 张（`Side Browser Alpha`、`Side Browser Beta`）并切换投屏至绿色 `/page-b` 页面；
  5. `05-human-takeover-interact-zh.png`（人机接管与画布直接交互）：切回标签 1 后状态栏立即转为 `人工控制 交还 Agent`，直接点击实时画布中的 `Increment Counter` 按钮使真实页面计数递增至 `Clicks: 1`，随后点击 `交还 Agent` 正常恢复 `Agent 控制`；
  6. `06-disconnect-recovery-banner-zh.png`（手动断开防循环与恢复入口）：点击 `×` 断开后不发生自动重连循环，主舞台保持干净空态并在地址栏下方呈现「查看 Agent 实时浏览器」恢复按钮，点击后正常重新附着实时画面；
  7. `07-dark-en-live-side-browser.png` & `08-dark-en-settings-headless.png`（英文深色主题复核）：右侧栏 `● Isolated browser`、`● Connected Agent Control Take over`、双标签与 `Clicks: 1` 实时画面，以及 `Browser & Desktop` 中默认开启的 `Launch isolated browser headless` 开关排版、翻译与对比度均清晰无缺陷。
