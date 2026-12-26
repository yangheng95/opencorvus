# OpenCorvus Harness 实机深度审计（Slices I–J，41 项确认缺陷）源码根因优化与实机复验方案

> **日期**：2026-12-26
> **状态**：已完成（Batch A 后端 9 项 + Batch B Overlay 15 项共 24 项源码根因优化、49 个后端正向契约回归测试、全仓架构/死代码门禁与端口 `17945` 有头可见 Chromium 双语双主题实机复验均已通过并收口）
> **基线提交**：`74e1af5fa`（已合入 Round 16 Waves 87–91 及前序 Real-Machine QA Phase 1–2E）
> **实机取证基线（零仓内修改、零端口/进程/凭据残留）**：
> - **Slice I（端口 `17941`/`17943`，核心执行链、权限、PTC、持久 Shell、Hooks、Sandbox、Snapshot/Rewind 与 API 契约）**：实测 442 次 HTTP 响应、55 轮真实 `deepseek/deepseek-flash` 流式对话、71 个顶层工具调用、37 条钩子回执，坐实 **18 项缺陷（1 P1 / 11 P2 / 6 P3）**。
> - **Slice J（端口 `17942`，可见有头 Chromium `headless: false` 双语双主题工作台实测）**：采集 **188 张原始高分辨率 PNG 截图**（`zh-CN` 浅色与 `en-US` 深色，覆盖 `1440×900`、`1280×800` 110% 舒适档与 `1280×720`），39 条持久化 `deepseek/deepseek-chat` 助手记录，经主协调器人工逐图复核关键现场，坐实 **23 项缺陷（1 P1 / 13 P2 / 9 P3）**。
> - **两路合计**：**41 项实证实机缺陷（2 P1 / 24 P2 / 15 P3）**；本次聚焦根治其中 **23 项高影响、零并行冲突的核心项（含全部 2 项 P1、13 项 P2、8 项 P3）**，其余与并行对话存在文件重叠的项（如 `I-06` 与会话中止/后台进程边界）已显式隔离留待对应轨道收敛，避免交叉冲突。

---

## Recall（原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
- `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 硬约束与验收指标
- **单一事实来源与根因修复**：禁止 fallback（后备路径）、旧协议兼容层、双读写、影子状态、平行配置和表面补丁；所有 LLM（Large Language Model，大语言模型）交互必须流式；严禁引入显式 `any` 或 TypeScript（TS）抑制注释；保持模块循环依赖 `0/0/0`、Workspace 包循环 `0`、Knip 死代码 `0`。
- **数据库兼容边界**：绝不改写已交付的 OCV2（OpenCorvus SQLite v2）v1–v30 迁移；本次整改无需新增或破坏性变更 schema。
- **测试规范**：
  - 后端非 UI（User Interface，用户界面）修复必须配聚焦**正向契约测试**（新建 `packages/opencorvus/test/harness-slices-ij-remediation.test.ts`），严禁新增、修改或保留负向测试（以“不发生、不存在、不包含”为核心断言）。
  - 严禁新增、修改或运行任何 UI 自动化测试；Overlay UI 整改必须通过重建 `packages/overlay/dist-vite` 并在隔离端口（`17945`）启动真实源码服务端 + **Node.js Playwright 有头可见 Chromium（`headless: false`）** 双语双主题实机截图并由主协调器人工逐图复核完成验收。
- **并行工作区与进程安全红线**：
  - 严禁触碰用户常驻安装版 `OpenCorvus`（`127.0.0.1:7878`）或生产库 `C:\Users\hengu\AppData\Local\OpenCorvus\data\opencorvus.db`。
  - 严禁按进程名查杀应用；严禁改动保护文件（`package.json`、`bun.lock`、`Cargo.toml`、`Cargo.lock`、`script/video/**`、`packages/inspect-benchmark/**`、`packages/opencorvus/script/benchmark/harbor/**`）；严禁使用 `git reset` / `git clean` / `git rebase` / `--force` / `--no-verify`；凭据与密钥内容严禁进入日志、spec 或提交。
  - 与并行轨道严格隔离：不触碰 `session/prompt/owner.ts`、`session/harness-driver.ts`、`sandbox/network-egress.ts`、`acp/**`、`cli/**`。

### 3. 已读源码、委托反馈与全仓搜索基线
- **Astra 委托反馈（只读实机取证）**：
  - Slice I 实机报告（50.5 KB，18 项确认项）：确认 `I-01` 公开创建 `build` 会话成功但发消息稳崩 500、`I-02` `/permission/grants` 缺主体元数据全 `null`、`I-04` `run_script` 吞掉 `PermissionRejectedError`/`SandboxWriteDeniedError` 类型、`I-08` `rewind` 在快照关/开间切换绝对/相对路径、`I-12` `/ui/*` 缺失静态资源返 200 HTML 且无安全头、`I-13` Basic Auth 401 返 `application/octet-stream`、`I-16` 覆盖模型能力篡改 `provider.source`。同时实证通过项：授权撤销、Windows 中文 UTF-8、多文件 `apply_patch` 预检、外部编辑保护、分叉回退隔离与 `Stop` 钩子上限收敛。
  - Slice J 实机报告（77.1 KB，188 张可见截图，23 项确认项，主协调器逐图复核 12 张核心现场）：确认 `J-01` 偏好损坏死循环无自愈按钮、`J-03` 卸载专家团后草稿保留旧引用且发送可用、`J-04` 本地专家团反复报市场详情 404 红框、`J-05` 浏览器拒绝通知刷新后警告消失、`J-08` 窄栏 Git 审阅首屏仅剩 ~99px/0px diff、`J-09` 窄栏活动标签坍缩至 `Wi...` 与终端配置裁为 `Windc`、`J-10`/`J-11` 收件箱直出英文 `Task tsk_... settled ingress` 与 `task-control` 及“全局收件箱”命名矛盾、`J-12` 定时运行历史缺耗时与触发来源、`J-13` 已连接 MCP 无法展开已发现工具、`J-14` 展开过程裸露 `<source-file path="README.md" />`、`J-16` 中文大纲显示英文大写 `INTERFACE`/`FUNCTION`、`J-17` 嵌套 ZIP 显示 `0 个文件夹`、`J-18` XLSX 工作表翻页按钮英文无障碍名、`J-19` 文件菜单新建对话与快速对话重复、`J-20` 分支与自进化共用 `git-fork` 图标、`J-21` 侧栏项目与最近同时高亮同一会话、`J-22` 发现卡片同源地区项说明单行截断且无 tooltip。
- **全仓搜索与源码逐行复核**：已完整读取并核对 `mission/public-session-authority.ts`、`session/message-identity.ts`、`server/routes/session/lifecycle.ts`、`permission/authority-{grants,ledger}.ts`、`server/routes/permission.ts`、`tool/run-script-{execution,bootstrap}.ts`、`session/rewind.ts`、`server/overlay-ui.ts`、`server/http-app.ts`、`provider/provider-state.ts`、`scheduler/automation/views.ts`、`engine/task-idle-settlement.ts`、`overlay/src/{index.html,services/overlay-settings-storage.ts,services/persisted-overlay-settings.ts,services/expert-squad-selection.ts,services/zip-archive.ts,components/TextPart.tsx,components/ChatHeaderRsiDockToggle.tsx,components/ComposerReferenceSelector.tsx,components/FileEditorPane.tsx,components/MailboxPanel.tsx,components/OfficePreview.tsx,components/ProviderDiscoveryBanner.tsx,components/settings/GeneralPanel.tsx,components/settings/expert-squad/catalog.ts,components/settings/skill-market/McpServers.tsx,components/settings/scheduled-automations/views.tsx,components/titlebar/TitlebarMenubar.tsx,components/work-ledger/controller.ts,styles/surfaces/changes.03-workspace.css,styles/surfaces/workspace.05-dock-tabs.css,styles/surfaces/inspector.06-terminal.css}` 及相关全仓调用点与契约单测。

---

## 分批次源码根因整改设计

### Batch A：后端核心契约与执行运行时根治（8 项）

| 编号 | 来源 ID | 级别 | 单一事实来源根治方案 | 目标文件 |
| --- | --- | --- | --- | --- |
| **A-01** | `I-01` | **P1** | 在 `mission/public-session-authority.ts` 复用 `RuntimeTemplateRegistry.isWorkerSessionKind` 与 `AgentRoleContract` 校验：对需要受管运行契约的 Worker 角色（如 `build`、`explore`、`architect` 等），公开 `POST /session` 前置拒绝并抛出命名错误 `PublicSessionKindAuthorityError`（HTTP `400`），避免创建不可用僵尸会话；同时将 `session/message-identity.ts` 中运行契约缺失升级为命名错误 `SessionRuntimeContractMissingError`（HTTP `409`）并在 `server/error-handler.ts` 显式映射，彻底消除 HTTP 500。 | `mission/public-session-authority.ts`, `session/message-identity.ts`, `server/error-handler.ts`, `server/routes/session/lifecycle.ts` |
| **A-02** | `I-02` (`F-23`) | P2 | `permission/authority-grants.ts` 的 `grants()` 利用同次 `history(projectID)` 查询已取回的 `requested` 行按 `request_id` 联结投影，将活动 `grant_created` 行补齐真实 `project_id`、`session_id`、`task_id`、`message_id`、`tool_call_id`、`mode`、`policy_revision`、`provider_kind`、`provider_id`、`provider_digest`、`tool_name`、`effect_class`、`scope_version`、`scope`、`fingerprint`、`summary`（保留 `grant_created` 自身 `id`、`event_type`、`decision_scope`、`actor_id`、`time_created`），零 schema 变更且与执行态读取同源。 | `permission/authority-grants.ts` |
| **A-03** | `I-04` | P2 | `tool/run-script-execution.ts` 与 `tool/run-script-bootstrap.ts`：在宿主机工具 RPC 失败时保留原始错误实例（按 `rpcID` 索引）并向 Worker 传回结构化错误标识（`__ptcHostErrorId` + `name`）；当脚本因未捕获的嵌套工具拒绝/沙箱错误终止时，以对应结构化错误类（如 `PermissionRejectedError`、`SandboxWriteDeniedError`、`DeclarativeHookBlockedError`）或带原 `name` 的错误传播给上层，消除与直接工具调用的错误类别割裂。 | `tool/run-script-execution.ts`, `tool/run-script-bootstrap.ts` |
| **A-04** | `I-08` (`F-29`) | P2 | `session/rewind.ts`：新增单一路径规范化函数 `normalizeRewindDisplayPath(filePath, worktree)`，对位于 `worktree` 内的路径无论是否开启 `snapshot` 均统一投影为相对 `worktree` 的 POSIX 路径（仅工作区外路径保留绝对路径），消除 `affectedFiles` 与 `skippedFiles` 在 `snapshot: false/true` 间绝对/相对路径分裂；同步按当前契约更新既有受影响单测。 | `session/rewind.ts` |
| **A-05** | `I-12` (`F-45`) | P2 | `server/overlay-ui.ts`：修正 `isOverlayStaticRequest(reqPath)` 识别带文件扩展名的根级/子级资源（如 `/manifest.json`、`/favicon.ico`、`/.vite/*`、`/*.js`、`/*.css` 等）使其缺失时准确返回 HTTP `404`，同时保留无扩展名 SPA 导航路由（如 `/ui/`、`/ui/deep/link`）回退 `index.html`；并为响应统一附加 `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`X-Frame-Options: SAMEORIGIN`。 | `server/overlay-ui.ts` |
| **A-06** | `I-13` (`R2-32`) | P3 | `server/http-app.ts`：为 Hono `basicAuth` 显式配置结构化对象 `invalidUserMessage: { name: "UnauthorizedError", data: { message: "Unauthorized" } }`，使 401 响应统一返回 `Content-Type: application/json` 并完整保留 `WWW-Authenticate` 质询头。 | `server/http-app.ts` |
| **A-07** | `I-16` | P3 | `provider/provider-state.ts`：应用 `configProviders` 合并时，仅当供应商尚无既有连接来源或配置显式提供 `options.apiKey` 时才设置 `source: "config"`；仅覆写模型参数/能力时保留真实凭据来源（如 `"env"` / `"api"`）。 | `provider/provider-state.ts` |
| **A-08** | `J-12` (`R2-39`) | P2 | `scheduler/automation/contracts.ts`、`scheduler/automation/views.ts` 与定时任务路由 OpenAPI schema：在 `listRunsForAutomation` 批量联查 `AutomationFireTable` 并在每条 `AutomationRunView` 上直接投影真实 `origin`（`"scheduled" | "manual_api" | "manual_tool"`），供前端直接渲染触发来源。 | `scheduler/automation/{contracts,views}.ts`, `server/routes/automation.ts`（或实际路由文件） |

---

### Batch B：Overlay 前端交互、自愈与视觉一致性根治（15 项）

| 编号 | 来源 ID | 级别 | 单一事实来源根治方案 | 目标文件 |
| --- | --- | --- | --- | --- |
| **B-01** | `J-01` (`F-50`) | **P1** | ① `services/browser-record-storage.ts` / `services/overlay-settings-storage.ts`：读取时将已删键产生的 `undefined` 规范化为初始值 `null`，并在常规打开路径支持安全重置接口；② `packages/overlay/src/index.html` 与启动文案注入：在启动失败页检测到偏好载荷损坏（`persisted overlay settings payload is invalid`）时显示带确认语义的「重置界面偏好 / Reset UI preferences」按钮，仅将 IndexedDB `opencorvus-settings` 的 `settings/overlay` 置回 `null`（尽可能保留有效 `serverUrl`/`autoServer`/`username`/`password` 连接项）并重载，绝不触碰 SQLite 数据库与会话。 | `packages/overlay/src/{index.html,services/overlay-settings-storage.ts,services/browser-record-storage.ts}`, 启动文案模块 |
| **B-02** | `J-03` (`R2-27`) | P2 | `components/ComposerReferenceSelector.tsx`、`components/ChatComposer.tsx`、`components/ChatComposer.submission.ts` 与双语 i18n：根据实时 `expertSquads` 目录识别草稿中已卸载的 `@squad(...)` 引用，在选择器保留区与输入框上方清晰标红「已卸载 / Uninstalled」并提供一键移除按钮；提交前拦截失效引用并给出明确提示。 | `ComposerReferenceSelector.tsx`, `ChatComposer.tsx`, `ChatComposer.submission.ts`, `i18n/{zh-CN,en-US}.json` |
| **B-03** | `J-04` | P2 | `services/expert-squad-selection.ts`、`components/settings/expert-squad/{catalog,catalog-reads}.ts`：对项目/本地导入且不在市场索引中的包跳过 `/expert-squad/market/detail` 预取；当市场详情返回 404 时按“无市场条目”静默收口而不污染本地已安装包的详情错误横幅；切换选中或卸载时清理过期详情错误。 | `services/expert-squad-selection.ts`, `settings/expert-squad/{catalog,catalog-reads}.ts` |
| **B-04** | `J-05` (`F-51`) | P2 | `services/desktop-notifications.ts` 与 `components/settings/GeneralPanel.tsx`：新增只读权限查询 `readDesktopNotificationPermission()`（优先 `Notification.permission`，辅以 `navigator.permissions.query({ name: "notifications" })` 变更监听），在面板挂载与 `desktopNotifications` 为开启态时同步派生 `denied` 告警，刷新后稳定保留且不自动弹出系统授权弹窗。 | `services/desktop-notifications.ts`, `components/settings/GeneralPanel.tsx` |
| **B-05** | `J-08` (`F-51`) | P2 | `styles/surfaces/changes.03-workspace.css` 与 `changes.01-toolbar-commit.css`：压缩窄栏（`< 800px` 容器）Git 工作区的工具栏垂直间距、收紧文件列表上限高度（`max-height: calc(120px * var(--ui-scale))`）并优化差异区首屏高度分配，使首屏差异正文可读面积从 99px/0px 显著提升。 | `styles/surfaces/changes.{01-toolbar-commit,03-workspace}.css` |
| **B-06** | `J-09` (`F-47`) | P2 | `styles/surfaces/workspace.05-dock-tabs.css` 与 `inspector.06-terminal.css`：为选中态右栏标签 `.right-dock-tab-shell:has(.right-dock-tab[data-selected])` 提供受保护的最小宽度与优先伸缩权，避免多标签下退化为 `Wi...`；同步保护窄栏 `.terminal-panel__profile-select` 最小宽度，避免终端配置名被压成 `Windc`。 | `styles/surfaces/{workspace.05-dock-tabs,inspector.06-terminal}.css` |
| **B-07** | `J-10`, `J-11` (`F-49`, `R2-38`) | P2 | `components/MailboxPanel.tsx` 与双语 i18n：① 对任务结算类系统通知（`Task <id> settled ingress <id>`）与内部来源（`task-control`、`task-scheduler`）按当前界面语言格式化摘要与来源名，同时在展开态保留可复制的技术标识详情；② 将定时任务全局运行范围文案从易混淆的「全局收件箱 / Global inbox」统一为「新建全局对话 / New global chat」，消除与左侧信封收件箱的语义冲突。 | `components/MailboxPanel.tsx`, `i18n/{zh-CN,en-US}.json` |
| **B-08** | `J-12` (`R2-39`) | P2 | `components/settings/scheduled-automations/views.tsx` 与双语 i18n：基于后端投影的 `origin` 与 `completedAt - startedAt`，在运行历史每行展示本地化耗时与触发来源徽标（计划触发 / 手动运行 / 工具触发）。 | `settings/scheduled-automations/views.tsx`, `services/scheduled-automations*`, `i18n/{zh-CN,en-US}.json` |
| **B-09** | `J-13` (`R2-40`) | P2 | `components/settings/skill-market/McpServers.tsx` 与双语 i18n：复用现有 MCP 工具目录读取接口，为已连接 MCP 服务行增加可展开的已发现工具摘要（工具数、名称与描述），点击即可核对真实暴露能力。 | `settings/skill-market/McpServers.tsx`, `i18n/{zh-CN,en-US}.json` |
| **B-10** | `J-14` | P2 | `components/TextPart.tsx`：识别独立 `<source-file path="..." />` 块并解析 `path` 渲染为清爽的可点击文件引用行（复用 `onFileLink`），不再在展开执行过程中裸露原始 XML 标签文本。 | `components/TextPart.tsx` |
| **B-11** | `J-16` (`F-48`) | P3 | `components/FileEditorPane.tsx`、`FileEditorPane.header.tsx` 与双语 i18n：新增统一符号类型本地化格式化函数（覆盖 `interface`/`function`/`const`/`class`/`method`/`property`/`type`/`enum`/`variable`/`module`/`namespace`/`field`/`constructor` 等），中文下输出本地化类别并保留原始代码标识符。 | `FileEditorPane.tsx`, `FileEditorPane.header.tsx`, `i18n/{zh-CN,en-US}.json` |
| **B-12** | `J-17` (`R2-36`) | P3 | `services/zip-archive.ts`：在 `readDirectory()` 中汇总显式目录项与所有成员路径推导出的隐式父目录前缀集合，`directories` 输出真实唯一逻辑文件夹数（不改变原始 `entries` 成员索引与提取校验）。 | `services/zip-archive.ts` |
| **B-13** | `J-18` (`R2-37`) | P3 | `components/OfficePreview.tsx` 与双语 i18n：在 XLSX 查看器加载完成后及语言切换时，将工作表左右翻页按钮的 `aria-label` 与 `title` 本地化为当前界面语言。 | `components/OfficePreview.tsx`, `i18n/{zh-CN,en-US}.json` |
| **B-14** | `J-19` (`R2-41`), `J-20` (`F-51`) | P3 | ① `components/titlebar/TitlebarMenubar.tsx`：移除网页端文件菜单中与「新建对话」执行同一操作的重复「快速对话」菜单项（保留快捷键别名）；② `components/ChatHeaderRsiDockToggle.tsx`：将自进化停靠栏按钮图标从重复的 `git-fork` 更换为与自进化语义一致的独立图标，彻底区分顶栏「分支」与「自进化」。 | `TitlebarMenubar.tsx`, `ChatHeaderRsiDockToggle.tsx` |
| **B-15** | `J-21` (`F-51`), `J-22` (`F-46`) | P3 | ① `components/work-ledger/controller.ts` 与 `views.tsx`：在按项目组织视图中，从「最近」分组过滤掉已在当前展开项目组中可见的会话，避免同一会话紧邻重复展示并出现双 `aria-current="page"`；② `components/ProviderDiscoveryBanner.tsx` 与 `styles/surfaces/conn-banner.css`：为发现项 `.rail-notice-row__detail` 补充完整 `title` 提示并允许两行自然折行，消除同键多地区条目的来源说明截断。 | `work-ledger/controller.ts`, `ProviderDiscoveryBanner.tsx`, `styles/surfaces/conn-banner.css` |

---

## 验收与实机复验计划

1. **后端聚焦正向契约测试**：新建 `packages/opencorvus/test/harness-slices-ij-remediation.test.ts` 覆盖 `A-01`–`A-08` 全部正向契约，并重跑受影响的既有单测（权限、回退、静态资源、Provider、自动化、PTC 等）。
2. **静态与架构门禁**：运行 `packages/opencorvus` `typecheck`、`packages/overlay` `typecheck` / `check:i18n` / `check:css-tokens` / `build:vite`、全仓 `check:module-topology`、`check:package-topology`、`check:dead-code`、`docs:check`；若 OpenAPI 路由签名变化则同步 `bun ./script/generate.ts` 与 SDK。
3. **隔离实机复验（端口 `17945` + Node.js Playwright 有头可见 Chromium `headless: false`）**：
   - 在全新隔离 `OPENCORVUS_HOME` 与端口 `17945` 启动优化后的源码服务端 + 重建后的 `packages/overlay/dist-vite`；
   - 后端实测验证 `I-01`、`I-02`、`I-04`、`I-08`、`I-12`、`I-13`、`I-16`、`J-12`；
   - 可见有头 Chromium 双语双主题（`zh-CN` 浅色 + `en-US` 深色）逐项复验 `J-01`、`J-03`、`J-04`、`J-05`、`J-08`、`J-09`、`J-10`、`J-11`、`J-12`、`J-13`、`J-14`、`J-16`、`J-17`、`J-18`、`J-19`、`J-20`、`J-21`、`J-22`，并由主协调器人工逐图复核所有复验截图；
   - 验证端口 `17945` 监听清零，回填下方台账，精确路径提交并自动合并推送至 `origin/main`。

---

## 交付与验收台账

| 阶段 | 提交 SHA | 覆盖项 | 门禁与实机复验状态 |
| --- | --- | --- | --- |
| **Spec 落盘** | `f7276c63d` | Slices I–J 41 项实机证据汇总与 24 项零冲突根因整改蓝图 | 已通过（`specs/README.md` 与 `specs/records/2026-12/README.md` 同步索引，`check:architecture-index` 通过） |
| **Batch A（后端核心与 API/SDK 优化）** | `f64131179` | `I-01`, `I-02`, `I-04`, `I-08`, `I-12`, `I-13`, `I-16`, `J-12`, `J-13` | 已通过（`packages/opencorvus` `typecheck` 0 错；`harness-slices-ij-remediation.test.ts` 8/8 与 3 组回退契约测试 41/41 合计 49/49 全绿；OpenAPI/JS SDK/双语 API 文档同步） |
| **Batch B（Overlay 前端自愈与体验优化）** | `e02d4afd7` | `J-01`, `J-03`, `J-04`, `J-05`, `J-08`, `J-09`, `J-10`, `J-11`, `J-12`, `J-13`, `J-14`, `J-16`, `J-17`, `J-18`, `J-19`, `J-20`, `J-21`, `J-22` | 已通过（`packages/overlay` `typecheck` / `check:i18n` / `check:css-tokens` / `build:vite` 全绿；`check:package-topology` / `check:module-topology` `0/0/0` / `check:dead-code` 0 死代码） |
| **隔离实机复验（端口 `17945` + 可见有头 Chromium）** | 本次台账提交 | 隔离后端 API + `zh-CN` 浅色与 `en-US` 深色可见界面人工逐图复核 | 已通过：后端实证 `I-01`（`400 PublicSessionKindAuthorityError`）、`I-12`（缺失静态资源 `404` + 3 安全响应头）、`J-13`（`GET /mcp/tools` 返回 `verify-mcp` 的 `day_total`/`region_count`）；有头可见界面人工逐图确认 `J-01`（损坏偏好页显示「重置界面偏好」并一键自愈启动）、`J-05`（刷新后保留「已拒绝」系统通知警告）、`J-08`/`J-09`（多标签下活动标签保护宽 `136px`、终端配置选择框 `155px` 完整显示 `Windows PowerShell`）、`J-11`（「新建全局对话」）、`J-13`（双语双主题展开已发现工具，且视觉复核阶段顺带捕获并根治了重进 MCP 页瞬时闪现 `0 tools` 的并发拉取竞态）、`J-16`（大纲中文符号类别 `接口`/`常量`/`函数`）、`J-17`（嵌套 `三层报表.zip` `readZipDirectory` 准确投影 `files: 4, directories: 4`）、`J-18`（XLSX 翻页按钮中文化无障碍名与提示）、`J-19`/`J-20`（移除重复「快速对话」菜单并区分自进化 Sparkles 图标）；0 控制台错误、0 页面异常、0 残留端口监听。 |
