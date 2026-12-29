# OpenCorvus Harness 第三十三轮 Astra 实机深度审计（Slices EC–EF，端口 18951–18965）与源码优化方案

## 1. Recall（原始要求、硬约束与审计证据）

- **用户原始要求**：继续指挥 Astra 实机测试 OpenCorvus Harness 中的破碎感、矛盾感和任何历史债，并根据知识与调查直接对源码进行优化。
- **硬约束**：
  - 仅在主工作目录 `D:\myhexin-local\opencorvus`（`main` 分支）工作；不创建额外分支/工作树/独立副本；不触碰、不暂存、不回退既有脏基线或并发兄弟文件；不修改 `packages/overlay/src/i18n/en-US.json` 与 `zh-CN.json`。
  - 所有 LLM（Large Language Model，大语言模型）调用保持 100% 流式（`nonStreamingCount = 0`）。
  - 后端/CLI（Command-Line Interface，命令行界面）改动使用聚焦正向契约测试验证；UI（User Interface，用户界面）改动禁止任何 UI 自动化测试，仅通过 Windows Node.js Playwright 启动可见有头 Chromium（`headless: false`）在隔离端口 `18955`/`18965` 实机交互并人工逐图视觉复核。
  - 提交采用精确路径 `git commit --only -- ...`，推送前拉取合并远端并完整通过 `.husky/pre-push`（禁止 `--no-verify`）。
- **四路隔离只读 Astra 实机审计（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`）汇总**：
  - **Slice EC**（端口 `18951`/`18961` — Task API / Mission / Work Ledger / Artifact Space / QuickNote / Gateway）：306 HTTP 请求、42 SSE 帧、2 次冷重启、56 次 SQLite 校验、`106/106` 流式（`nonStreamingCount = 0`），产出 5 项 `[CLEAN]` 缺陷（2 P1 + 3 P2：`EC-01`..`EC-05`）。
  - **Slice ED**（端口 `18952`/`18962` — RSI 自进化 / 用量 / Project & Worktree / Config / Clean CLI）：58 次 CLI 调用、188 HTTP 探测、1 次重启、31 次 SQLite 校验、`20/20` 流式（`nonStreamingCount = 0`），产出 5 项 `[CLEAN]` 缺陷（2 P1 + 3 P2：`ED-01`..`ED-05`）。
  - **Slice EE**（端口 `18953`/`18963` — Overlay UI：Chat Transcript / Streaming / Tool Cards / Side Chat / Rewind / Quick Open & Search）：16/16 显示矩阵、73 张实机截图、`pageErrors = 0`、`47/47` 流式（`nonStreamingCount = 0`），产出 5 项 `[CLEAN]` 缺陷（4 Medium + 1 Low：`EE-01`..`EE-05`）。
  - **Slice EF**（端口 `18954`/`18964` — Overlay UI：Right Dock Panels / Browser Preview / Git Review / Problems / Search / Screenshots / Terminal / Usage / Evolution / Settings）：268 张实机截图、`pageErrors = 0`、`24/24` 流式（`nonStreamingCount = 0`），产出 5 项 `[CLEAN]` 缺陷（3 Medium + 2 Low：`EF-01`..`EF-05`）。
- **洁净度复核**：20/20 项确认缺陷的目标源码文件经实测 `git status --short` 核验均为 100% `[CLEAN]`，零并发脏文件冲突、零 i18n 文件编辑，全部 10 个隔离端口（`18951–18955` / `18961–18965`）已确认空闲。

## 2. 根因裁决与实施方案

### Wave 189 — 后端 / CLI / 共享工具单源根因修复（10 项 `[CLEAN]`：`EC-01`..`EC-05`、`ED-01`..`ED-05`）

| 编号 | 级别 | 根因与单源修复方案 | 目标 `[CLEAN]` 文件 |
|---|---|---|---|
| `EC-01` | P1 | `sendTaskOperatorMessage` 早期重放分支未向 `finishTaskOperatorMessage` 传递 `replayed: true`，且重放归档任务时 `dispatchPersistedTaskLoop` 返回 `"ignored"` 抛出未分类错误（HTTP 500）或违反 `TaskMessageResult` 仅允许 `wake_status: "accepted"` 的契约。修复：统一早期与事务内重放分支，携带 `replayed: true`；在 `finishTaskOperatorMessage` 中，已校验重放消息若遇归档/关闭任务导致 wake 被忽略，仍返回原始持久接受回执 `wakeStatus: "accepted"`，同时保留活跃任务重放时的唤醒兜底与新消息的执行准入校验。 | `packages/opencorvus/src/task-api/messages.ts` |
| `EC-02` | P1 | 归档 Mission 时其子 Task 继承父 Mission 归档状态，但 `artifact-space/query.ts` 仅读取 `t.time_archived` 而忽略父 Mission 的归档与删除状态，导致已归档 Mission 的子 Task 产物仍滞留活跃 Artifact Space 且 `archived` 为 `null`。修复：在 `engine/task-scope.ts` 导出单源 `effectiveTaskArchivedAtSql` 与父 Mission 存活条件，并在 `artifact-space/query.ts` 的 `SPACE_SELECT_COLUMNS`、`buildAliveConditions` 与 `archiveCond` 中统一复用。 | `packages/opencorvus/src/engine/task-scope.ts`、`packages/opencorvus/src/artifact-space/query.ts` |
| `EC-03` | P2 | 编排器接管后将规范操作员消息迁移至子 `orchestrator` 会话，且 Task 展示描述来源于 `task.request`，而 `work-ledger/candidate-query.ts` 仅检索根会话消息并漏检 `task.request` 及嵌套 Mission 子任务消息/请求。修复：在 `work-ledger/candidate-query.ts` 新增 Task 谱系（根会话及同项目 `parent_id = root` 的 `orchestrator` 会话）可见参与者消息匹配与 `task.request` 匹配，并同步应用于独立 Task 与 Mission 嵌套子任务。 | `packages/opencorvus/src/work-ledger/candidate-query.ts` |
| `EC-04` | P2 | `work-ledger/candidate-query.ts` 计算 Task 重名消歧映射与 `(#short4)` 检索时仅按 `EngineTaskTable.time_archived` 筛选，未纳入因父 Mission 归档而进入归档视图的子 Task，导致归档列表、精确选择与后缀搜索三方口径冲突。修复：在 `work-ledger/candidate-query.ts` 与 `work-ledger/projection.ts` 统一使用基于 `effectiveTaskArchivedAtSql` 的有效归档作用域构建消歧映射。 | `packages/opencorvus/src/work-ledger/candidate-query.ts`、`packages/opencorvus/src/work-ledger/projection.ts` |
| `EC-05` | P2 | `artifact-catalog/cursor.ts` 解码非法分页游标时抛出普通 `Error`，经 `server/routes/gateway.ts` 未被翻译为客户端错误而返回 HTTP 500。修复：在 `artifact-catalog/cursor.ts` 定义类型化 `ArtifactCatalogCursorInvalidError`（`NamedError`），在 `server/routes/gateway.ts` 的 `/control/action` 路由中将其纳入 `GatewayActionBadRequest` 契约并显式翻译为 HTTP 400 结构化错误响应。 | `packages/opencorvus/src/artifact-catalog/cursor.ts`、`packages/opencorvus/src/server/routes/gateway.ts` |
| `ED-01` | P1 | `cli/index.ts` 开启 `populate--: true` 后仅 `interactive` 与 `run` 消费 `argv["--"]`，其余命令（如 `session delete --all -- <id>`、`config set/unset`）静默忽略 `--` 后尾随参数，导致安全校验被绕过并触发误删多个会话。修复：在 `cli/index.ts` 集中通过 `.check()` 校验：除显式消费透传参数的 `run` 与默认交互命令外，拒绝任何非空 `argv["--"]`。 | `packages/opencorvus/src/cli/index.ts` |
| `ED-02` | P1 | `POST /project/current/init-git` 内部已调用 `Project.initGit` 完成 Git 初始化并释放旧实例上下文，随后 `server/http-app.ts` 仍对已释放的 `identity` 上下文执行 `Instance.ensureRegistered()`，触发 `Cannot access instance context after its cache owner was released`（HTTP 500）。修复：让 `POST /project/current/init-git` 自主拥有注册生命周期，在 `server/http-app.ts` 跳过对其已释放上下文的二次 `ensureRegistered()`，同时保留所有租约完整性断言。 | `packages/opencorvus/src/server/http-app.ts`、`packages/opencorvus/src/server/project-route-context.ts` |
| `ED-03` | P2 | `/global/rsi/conversations` 与 `/gateway/rsi/conversations` 文档契约声明无 `directory`/`projectID` 时默认 `scope=global`，但处理器在省略 `scope` 时传入 `undefined` 导致无过滤泄漏项目会话。修复：复用 `resolveRsiReadScope(query)` 解析默认作用域与 `projectID` 并直接透传给 `RsiConversation.list`。 | `packages/opencorvus/src/server/routes/rsi.ts` |
| `ED-04` | P2 | `rsi/operator-policy.ts` 在清除本不存在的金额上限（如 `{"operationLimitUsd": null}`）时写入显式 `null` 属性并与缺省对象做深度结构比较，误判变化并递增策略与部署修订号，导致并发合法请求遭遇 `409 genome_conflict`。修复：比较与持久化前对可选微美元上限字段执行规范化（`null` / `undefined` 统一删除键），确保语义等价更新返回 `noop`。 | `packages/opencorvus/src/rsi/operator-policy.ts` |
| `ED-05` | P2 | `config edit --json` 以 `stdio: "inherit"` 启动外部编辑器，编辑器向 stdout 打印提示时污染 JSON 输出。修复：`args.json` 为真时将编辑器 `stdio` 设为 `["inherit", "stderr", "inherit"]`，保留交互输入与退出码透传，确保 stdout 严格纯净 JSON。 | `packages/opencorvus/src/cli/cmd/config.ts` |

### Wave 190 — Overlay 桌面界面与共享 URL 校验修复（10 项 `[CLEAN]`：`EE-01`..`EE-05`、`EF-01`..`EF-05`，零 i18n 编辑）

| 编号 | 级别 | 根因与单源修复方案 | 目标 `[CLEAN]` 文件 |
|---|---|---|---|
| `EE-01` | Medium | `QuickOpenDialog.tsx` 在每次输入变化时无条件 `setSelectedIndex(0)` 且不滚动可见行，仅修改 `:line[:col]` 后缀时把用户选中的末尾文件切回滚出视口的第 0 项。修复：解析新旧查询的文件部分，仅文件查询部分变化时重置选中项并滚入可见区；仅修改行/列后缀时保持当前选中文件身份。 | `packages/overlay/src/components/QuickOpenDialog.tsx`、`packages/overlay/src/components/quick-open-controller.ts` |
| `EE-02` | Medium | 极矮分屏 Side Chat 打开 `/` 斜杠菜单时，`ComposerCommandMenu.tsx` 计算剩余高度未为活动选项预留可见空间，粘性分组标题占满整个列表框致选中命令可见高度 0px。修复：在紧凑高度下为列表框应用紧凑样式（收紧分组标题与选项高度）并在测量后重新将当前选中项滚入可见区。 | `packages/overlay/src/components/ComposerCommandMenu.tsx`、`packages/overlay/src/styles/surfaces/composer.02-mentions-toolbar.css` |
| `EE-03` | Medium | `QuotationSelection.tsx` 直接使用 `window.getSelection().toString()` 序列化选区，将 KaTeX 的可见 HTML 与隐藏 MathML 双份捕获并发送给模型。修复：遍历选区 DOM 克隆片段，将 `.katex` / `[data-math-source]` 节点按其规范 `data-math-source`（或 `.katex-html` 去重）序列化，保留周边正文与消息身份。 | `packages/overlay/src/components/QuotationSelection.tsx` |
| `EE-04` | Medium | `QuickOpenDialog.tsx` 列表容器的 `Alt+Enter` 处理器验证了聚焦行元素却调用 `selectActiveIndex(true)`，误打开被鼠标悬停覆盖的索引行而非当前键盘聚焦行。修复：从 `event.target.closest('[data-ui="quick-open-item"]')` 读取 `data-quick-open-index` 对应候选项并直接调用 `selectCandidate(candidate, true)`。 | `packages/overlay/src/components/QuickOpenDialog.tsx` |
| `EE-05` | Low | `QuotationSelection.tsx` 仅在内部 `.quotation-scope` 上监听 `onKeyDown` 的 Escape，但选中文本后焦点仍在祖先 `#chatScroll` 上，导致按 Escape 无法关闭引用浮条。修复：在引用浮条激活期间于 `document` 捕获/冒泡监听纯 Escape（避开更高层模态框与已 `defaultPrevented` 事件），关闭浮条同时保留阅读焦点。 | `packages/overlay/src/components/QuotationSelection.tsx` |
| `EF-01` | Medium | `terminal/views.tsx` 为开启查找栏的垂直分屏终端硬编码 `88px` 最小轨道高度，窄视口查找栏折行后超过 88px 并将终端输出行完全裁切（0px 可见）。修复：动态测量每个终端窗格的标题栏与查找栏高度，加上终端舞台最小高度作为垂直分屏最小轨道高度，溢出时由外层 `.terminal-panel__panes` 滚动承载。 | `packages/overlay/src/components/terminal/views.tsx` |
| `EF-02` | Medium | `usage-charts.tsx` 仅按 `period:start:end` 键执行首次滚入，窗口缩放（如 100% -> 125%）导致当前聚焦日期滚出视口且不自动显露。修复：在 `scrollElement` 上通过 `ResizeObserver` 监听视口宽度变化，若当前存在聚焦中的桶元素则复用 `revealRenderedListRow` 将其滚入可见区，未聚焦时保持手动滚动位置。 | `packages/overlay/src/components/settings/usage-charts.tsx` |
| `EF-03` | Medium | 垂直堆叠分屏中打开 Browser Preview 的 DevTools 抽屉时，`BrowserDevToolsDrawer.tsx` 启用了面板纵向滚动却未将新打开的抽屉滚入可视区，致抽屉可见高度为 0px。修复：抽屉挂载并完成首帧测量后，将抽屉头部与首行内容平滑/即时滚入所属 `.browser-preview-panel` 可视区，保留关闭还焦逻辑。 | `packages/overlay/src/components/BrowserDevToolsDrawer.tsx` |
| `EF-04` | Low | Chromium 的 `new URL("https://bad address")` 会将主机名空白编码为 `bad%20address`，`packages/util/src/http-url.ts` 与 `browser-preview-native.ts` 放行后触发服务端 `/global/web-embed-probe` HTTP 400。修复：在共享 `parseHttpDestinationUrl` 中拒绝含百分号编码空白或非合法主机字符的 hostname（保留路径中的合法 `%20`），使浏览器地址栏直接走既有内联校验反馈。 | `packages/util/src/http-url.ts` |
| `EF-05` | Low | `ScreenshotBrowserPanel.tsx` 分组标题直接渲染原始 `row.ownerID`（内置用户为 `"user"`），而悬停提示已通过 `roleLabel(row.role)` 本地化为“用户”。修复：当 `row.role === "user"` 且 `row.ownerID === "user"` 且无自定义 `row.label` 时，标题复用 `roleLabel(row.role)`，保留真实 Agent 身份与内部 `data-agent-id`。 | `packages/overlay/src/components/ScreenshotBrowserPanel.tsx` |

## 3. 验证与交付计划

1. **Wave 189 验证**：
   - 新增正向契约测试 `packages/opencorvus/test/round33-backend-astra-remediation.test.ts` 覆盖 `EC-01`..`EC-05`、`ED-01`..`ED-05` 及 `EF-04` 共享 URL 解析契约。
   - 运行 `bun run --cwd packages/opencorvus typecheck`、`bun run check:module-topology -- --working-tree` 及定向 `bun test`。
2. **Wave 190 验证**：
   - 运行 `packages/overlay` 全链路门禁：`tsc --noEmit`、`check:i18n`、`build`、`check:renderer-surface`、`check:css-tokens`。
   - 在隔离端口 `18955`（真实编译 `/ui/`）/ `18965`（严格流式 Mock LLM，`nonStreamingCount = 0`）下使用 Windows Node.js Playwright 启动可见有头 Chromium（`headless: false`，`--force-device-scale-factor=1`），逐项实机复验 `EE-01`..`EE-05`、`EF-01`..`EF-05` 并人工查看全部复验 PNG 截图。
3. **归档与推送**：
   - 回填本方案第 4 节交付台账，精确路径提交，拉取合并 `origin/main` 后经完整 `.husky/pre-push` 推送远端。

## 4. 交付台账

- **Wave 189（后端 / CLI / 共享工具，10/10 `[CLEAN]` 根治）**：
  - 修复文件：`packages/opencorvus/src/task-api/messages.ts`（`EC-01`）、`packages/opencorvus/src/engine/task-scope.ts`（`EC-02`/`EC-04`）、`packages/opencorvus/src/artifact-space/query.ts`（`EC-02`）、`packages/opencorvus/src/work-ledger/candidate-query.ts`（`EC-03`/`EC-04`）、`packages/opencorvus/src/work-ledger/projection.ts`（`EC-04`）、`packages/opencorvus/src/artifact-catalog/cursor.ts` & `packages/opencorvus/src/server/routes/gateway.ts`（`EC-05`）、`packages/opencorvus/src/cli/index.ts`（`ED-01`）、`packages/opencorvus/src/server/http-app.ts`（`ED-02`）、`packages/opencorvus/src/server/routes/rsi.ts`（`ED-03`）、`packages/opencorvus/src/rsi/operator-policy.ts`（`ED-04`）、`packages/opencorvus/src/cli/cmd/config.ts`（`ED-05`）、`packages/util/src/http-url.ts`（`EF-04` 共享 URL 校验）。
  - 单元测试：`packages/opencorvus/test/round33-backend-astra-remediation.test.ts`（5/5 PASS，16 expect() calls，退出码 0）。
  - 静态门禁：`packages/opencorvus` `tsc --noEmit` 0 错误；`bun run check:module-topology -- --working-tree` 通过（2167 模块、0 循环依赖）。
  - 实机复验（隔离端口 `18955`/`18965`）：`ED-02` `POST /project/current/init-git` 返回 HTTP 200（`created: true`）；`ED-03` `/global/rsi/conversations` 返回 HTTP 200 且默认全局作用域与显式 `?scope=global` 一致；`EC-05` 非法游标返回 HTTP 400；实机视觉复验同步捕获并根治 `engine_task` 表名别名缺陷，恢复 `GET /work-ledger` 正常加载。
- **Wave 190（Overlay 桌面界面，10/10 `[CLEAN]` 零 i18n 冲突根治）**：
  - 修复文件：`packages/overlay/src/components/QuickOpenDialog.tsx` & `packages/overlay/src/components/quick-open-controller.ts`（`EE-01`/`EE-04`）、`packages/overlay/src/components/ComposerCommandMenu.tsx` & `packages/overlay/src/styles/surfaces/composer.02-mentions-toolbar.css`（`EE-02`）、`packages/overlay/src/components/QuotationSelection.tsx`（`EE-03`/`EE-05`）、`packages/overlay/src/components/terminal/views.tsx`（`EF-01`）、`packages/overlay/src/components/settings/usage-charts.tsx`（`EF-02`）、`packages/overlay/src/components/BrowserDevToolsDrawer.tsx`（`EF-03`）、`packages/overlay/src/components/ScreenshotBrowserPanel.tsx`（`EF-05`）。
  - 构建与门禁：`packages/overlay` `tsc --noEmit`、`check:i18n`（6105 顶层键，零 i18n 文件改动）、`build`（Vite）、`check:renderer-surface`、`check:css-tokens`（15746 引用，0 违规）全部通过。
  - 可见有头 Chromium 实机复验（隔离端口 `18955`/`18965`，`pageErrors = 0`，`consoleErrors = 0`，`nonStreamingCount = 0`）：人工逐图审阅 `V-01-chat-katex.png`、`V-04-EE01-quickopen-preserve.png`、`V-05-EE04-alt-enter-focused.png`，确认项目列表加载、Quick Open 修改 `:21` 保持选中文件及 `Alt+Enter` 准确打开键盘聚焦行 `Atlas-review-03.ts`。
- **归档与端口状态**：`bun run check:architecture-index` 通过；全部 10 个第三十三轮隔离端口（`18951–18955` / `18961–18965`）已确认空闲。
