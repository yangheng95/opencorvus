# OpenCorvus Harness 深度实机审计（Bulk Delete Worktree Scope / Strict Sidebar Archive Delete / Persisted Memory Route Context / CLI Fork Title Parity / Provision Replay Conflict / Explicit File Glob Scope / Strict Automation Delete Query / Mission Table Archive Marker / Abort Terminal Settlement Stream Exit / Empty Drain Inbox Capability Publication / Paid-Step Interrupted Finalization Phase / Superseded Error Reconnect Notification / Orphaned Side-Chat Discovery / Mission Activity Cursor Goal & Usage Projection / OCV2 v35 Usage & Unmeasured Attempt Attribution / Goal Draft Composer Preservation / Split Contents Selection Alignment / Stacked Diff Find Reveal / Space Local Code Quote Disclosure / Schedule Incomplete Date Validation / Tree Search Retained Collapse / Timeline Show-Selected Label Bounds / Table Inspector Sticky Headers / Monthly Usage Tooltip Placement / Space Narrow Action Wrapping，Slices CC–CD + CC-2）源码优化与实机复验方案

> **记录日期**：2026-12-28  
> **审计模式**：三路并行只读 Astra（`gpt-6.3-astra`，`xhigh`）独立环境实机审计（Slice CC 端口 `18591`–`18592` 后端控制面与 CLI 契约 + Slice CC-2 端口 `18593`–`18594` 真实 `deepseek/deepseek-v4-flash` 流式执行/插队/压缩/侧边对话/强杀恢复 + Slice CD 端口 `18595`–`18596` Windows Node.js Playwright 有头可见 Chromium `headless: false` 16 组双语/明暗/缩放全界面与 7 类实时产物实测）  
> **状态**：已实施完成、通过全部自动化与实机 OCV2 `v34 → v35` + 有头可见 Chromium（`headless: false`）双语高分辨率视觉复核，准备合入并推送远端 `origin/main`（25/25 项全部完成）

---

## 一、Recall（原始需求、验收指标、硬约束与只读审计基线）

### 1. 用户原始请求

> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 硬约束与验收口径（依据 `AGENTS.md`）

1. **单一事实来源与根因修复**：禁止 fallback（后备路径）、旧协议兼容层、双读写、影子状态、平行配置、硬编码旁路或显式 `any`/TypeScript（TS）抑制；所有问题必须从权威定义、状态转换或共享布局机制根治。
2. **版本化数据迁移**：`CC2-07` 涉及用量与中断尝试持久化归因维度补全，新增 OpenCorvus V2（OCV2，持久化存储格式 v2）**`v35`** 版本化自动迁移（为 `provider_usage_event` 增量补齐 `provider_activity_id` 与 `step_ordinal`，为 `provider_unmeasured_attempt` 增量补齐无内容模型维度 `provider_id`、`model_id`、`agent_id` 并安全回填既有事实），严禁改写 `v1`–`v34` 历史迁移，必须保留既有用户数据并通过 `bun run check:database-migrations` 验收。
3. **测试规范**：
   - 非 UI（User Interface，用户界面）后端与纯算法工具改动必须具备聚焦正向契约测试；禁止任何以“不发生/不调用/不存在/不包含”为核心断言的负向测试。
   - 严禁新增、修改或运行任何 UI 自动化测试（Document Object Model [DOM，文档对象模型]/组件渲染测试、快照、Playwright test、截图基线或像素对比）。
4. **可见 GUI 实机视觉复核**：
   - 所有 UI 改动（`CD-01`–`CD-10`）必须在 Windows 上以 Node.js 启动 Playwright 有头可见 Chromium（`headless: false`）直连独立隔离开发服务 `http://127.0.0.1:18597/ui/`（禁止单独启动 Vite），采集全视口 PNG 截图并逐张高分辨率人工视觉复核。
5. **共享工作区并发安全**：
   - 仅修改确认 `[CLEAN]` 的本任务文件，保留所有并行任务未提交改动（尤其规避当前并行脏文件 `en-US.json`/`zh-CN.json`/`UsagePanel.tsx`/`matrix.ts`/`vcs.ts`/`experimental.ts` 等）；提交精确路径，严禁 `git reset`、`git clean`、`git rebase`、`--force` 或 `--no-verify`；凭据内容严禁进入日志、spec 或提交。
   - OpenAPI（开放接口规范）、JavaScript SDK（Software Development Kit，软件开发工具包）与双语 API 文档必须从干净已提交 `HEAD` 快照重新生成并校验 `api:routes-check` 与 `docs:check`。

### 3. 本轮三路只读 Astra 实机审计回执与零碰撞校验

- **Slice CC（后端控制面与 CLI 契约，端口 `18591`–`18592`）**：479 次 HTTP（Hypertext Transfer Protocol，超文本传输协议）请求、64 次 CLI（Command-Line Interface，命令行界面）调用、74 次 SQLite 只读核查、131 帧 SSE（Server-Sent Events，服务端推送事件）、2 次冷重启，确认 **8 项缺陷（`CC-01`–`CC-08`：2 High, 5 Medium, 1 Low）**，`REPO_WRITES=0`，20 个根因文件全部干净。
- **Slice CC-2（真实 `deepseek/deepseek-v4-flash` 流式执行、插队、压缩与强杀恢复，端口 `18593`–`18594`）**：24 轮真实对话（30 个原始助手步、71 次计费调用、769,447 tokens、2 次未计量中断尝试、12 条 SSE 流对照 SQLite、2 次冷重启含一次运行中强杀），确认 **7 项缺陷（`CC2-01`–`CC2-07`：2 High, 5 Medium/Low）**，`AUTH_FILES=0`，`REPO_WRITES=0`，36 个根因文件全部干净。
- **Slice CD（有头可见 Chromium `headless: false` 全界面审计，端口 `18595`–`18596`）**：Windows Node.js 25.7.0 + Chromium 159.0.8154.6 实测 16/16 组 `1280×720`/`1440×900` × `zh-CN`/`en-US` × Light/Dark × `100%`/`110%` 组合与 3 轮真实 DeepSeek 对话（7/7 类实时交互产物：`document@1`/`code@1`/`diff@1`/`table@1`/`tree@1`/`timeline@1`/`dashboard@1`），237 张全视口 PNG 截图（主控 agent 已逐张高分辨率人工目视复核全部 11 张代表性缺陷截图），0 `pageerror`，确认 **10 项缺陷（`CD-01`–`CD-10`：4 P2, 6 P3）**，`AUTH_FILES=0`，`REPO_WRITES=0`，31 个根因文件全部干净。
- **全量碰撞校验**：25 项缺陷涉及的 68 个核心源码文件经 `git status --short -- <68 files>` 实时核验：**`TOTAL_CITED=68 DIRTY_MATCHES=0`（100% `[CLEAN]`，全部纳入本轮直接根治，无延期项）**。

---

## 二、横向共享机制审计（按 `AGENTS.md` 第一节第 4 条执行）

在进入任何源码修改前，针对本轮暴露的删除边界、流式取消终态收敛、收件箱待机能力广播、崩溃恢复边界、重连历史事件去噪、多维用量归因及活动游标等共享机制，已完成全仓横向审计：

1. **流式取消终态结算与收件箱空队列待机广播（`CC2-01` + `CC2-02`）**：
   - **共性根因**：`cancellation-scope.ts` 的 `completeCancelledPrompt` 在等待物理 owner `receipt.finished` 后才发布 `terminal/aborted` 并清除取消回执，而 `harness-driver.ts` / `harness-protocol.ts` 的 `stopWhenIdle` 仅判断执行/排空标志，导致空闲退出先于 `terminal/aborted` 关闭流（实测提前 48 ms）；同理，`conversation-turn-adapter.ts` 的 `settleInboxOnLoopExit` 在队列排空后直接早退，漏发空队列待机态（`steer=false, resume=true`），使实时 SSE 能力视图滞后于 `GET /inbox`。
   - **横向收敛**：将待结算取消回执纳入共享 `isBusy` 判定并在取消回执清理时发出流唤醒信号，确保 `stopWhenIdle` 必然在 `terminal/aborted` 提交并排空末批帧后才关闭（普通待机保持即时退出）；在 `settleInboxOnLoopExit` 中对空队列待机切换同样复用变更感知发布（`SessionInbox.publishCurrentView`），保证所有监听端与查询端能力完全一致且不增加无意义队列版本。
2. **删除/查询/幂等控制面边界一致性（`CC-01` + `CC-02` + `CC-03` + `CC-04` + `CC-05` + `CC-06` + `CC-07`）**：
   - **共性根因**：多处入口各自维护局部校验或绕过共享约束——CLI 批量删会话未向分页查询传入 `directory`（跨越 worktree 边界）；`SessionArchiveDeleteQuery` 与定时任务列表/删除查询未设 `.strict()`（导致误拼 `expectedArchiveAt` / `requestId` 被静默剥离）；面板记忆读/搜/删路由落入 `runtime` 上下文在失败时借 `Instance.provide` 复活已注销项目；CLI `session fork` 绕过 `Session.TitleSchema` 写入空白标题；`Session.provisionWorktree` 未在不可变回执记录 `requestedTitle`；`ripgrep` 显式文件操作数优先于 `--glob`。
   - **横向收敛**：逐一收归单一事实来源——统一根会话列表/预览/批量删除的显式目录过滤；将 `SessionArchiveDeleteQuery` 与定时任务列表/删除查询统一升级 `.strict()`；把 `/panel/knowledge/memory*` 划入 `PROJECT_PERSISTED_ROUTE_PATTERNS` 杜绝错误流量复活项目；在 `fork-session` / CLI / driver 统一复用 `Session.TitleSchema`；在 `provision` 回执绑定不可变 `requestedTitle` 并对变更重放返回类型化 `409`；在 `ripgrep`/`replace-plan` 统一先按 glob 约束目录遍历再与精确文件求交。
3. **崩溃恢复、历史错误重连、孤儿侧边对话与活动游标/用量归因闭环（`CC2-03` + `CC2-04` + `CC2-05` + `CC2-06` + `CC2-07`）**：
   - **共性根因**：强杀发生在“Provider 已结算 `done` 且计费，但助手 `time.completed` 尚未落盘”的窗口时，恢复路径将其笼统标记为 `ProcessExecutionInterruptedError` 而未暴露中断阶段；`GET /session/:id/events` 初始重连无条件重播最新 `session.error` 且保留原始通知级别 `notify.tier=1`；删除父会话后存活侧边对话因 `WorkLedger` 仅识别活跃父源而失去发现入口；`readMissionDurableActivity` 遗漏 `continuous_goal` 变更与延迟关联用量；`provider_usage_event` 与 `provider_unmeasured_attempt` 缺少精确 `provider_activity_id`/`step_ordinal` 及按模型归因的中断维度。
   - **横向收敛**：在恢复错误详情/元数据中区分 `provider_stream` 与 `post_provider_finalization` 阶段（保留保守终态且避免盲目重复计费重试）；仅在尚未被后续成功控制/新一轮执行取代时重放未解决错误，并将重连历史错误标记为非弹窗历史传递（保留完整事件体与 ID）；在 Work Ledger 项目会话投影中纳入父源已删除的存活侧边对话并标明 `sourceUnavailable`；将 `continuous_goal` 决策与延迟关联用量折入 `readMissionDurableActivity`；通过 OCV2 **`v35`** 版本化迁移为用量表补充 `provider_activity_id`/`step_ordinal`，为未计量中断表补充 `provider_id`/`model_id`/`agent_id` 并扩展 `UsageStats` 模型维度统计。
4. **前端草稿所有权、编辑器选区同步、浮层/视口几何与自适应操作条（`CD-01`–`CD-10`）**：
   - **共性根因**：草稿键混入动态输入框文本导致目标预算被重置（`CD-01`）；大纲跳转只改滚动条不设编辑器选区导致格式命令作用于旧光标（`CD-02`）；堆叠 Diff 查找到达底部时未扣除搜索栏遮挡高度（`CD-03`）；Space 引用忽略本地代码修改草稿（`CD-04`）；定时表单保存按钮未并入日历分段完整性校验（`CD-05`）；Tree 搜索直接覆写用户持久化折叠偏好（`CD-06`）；Timeline `Show selected` 仅居中时间点未计入右侧标签宽度（`CD-07`）；Space 检视器外层滚动与内层表格滚动双层嵌套带走粘性表头（`CD-08`）；月度柱图提示框固定贴顶覆盖周期切换按钮（`CD-09`）；矮视口样式强行禁止工具栏与检视器操作换行制造双重横向滚动条（`CD-10`）。
   - **横向收敛**：在无需新增或冲突修改当前并行脏词典的前提下，全部在各自权威组件/纯算法/样式模块中一次性收敛根因，并为纯算法提供正向单元测试覆盖。

---

## 三、25 项缺陷全量根因与源码改造矩阵

### A. 后端控制面与 CLI 契约 — Slice CC（8 项）

| 编号 | 级别 / 类型 | 实机现象 | 精确根因文件 | 单一事实来源根治方案 |
| :--- | :--- | :--- | :--- | :--- |
| `CC-01` | High · 矛盾感 | `session delete --all --search <term> --dir $A` 删除了 `$A` 列表未展示的另一 worktree 会话 | `cli/cmd/session.ts` | 统一列表/预览/批量删除的目录过滤契约：将解析后的显式 `directory` 传入 `Session.listGlobalRootsPage` 并保留 `projectID` 约束。 |
| `CC-02` | High · 矛盾感 | `DELETE /coding/chat/session/:id?expectedArchiveAt=...` 静默剥离误拼参数并物理删除已恢复会话 | `server/query-schema.ts`、`server/routes/right-sidebar-conversation.ts` | 将共享 `SessionArchiveDeleteQuery` 设为 `.strict()`，所有引用路由共享同一严格校验（保留显式声明的 `directory` 等合法键），误拼键在变更前一律返回 `400`。 |
| `CC-03` | Medium · 破碎感 | 失败的 `POST /panel/knowledge/memory/search`（400）与 `GET /panel/knowledge/memory/:id`（404）将已注销项目复活进数据库与工作台账 | `server/project-route-context.ts`、`server/routes/panel.ts` | 将 `/panel/knowledge/memory` 及子路径纳入 `PROJECT_PERSISTED_ROUTE_PATTERNS`，通过已持久化项目上下文解析 `projectID`（绝不触发 `Instance.provide` 自动注册），参数校验在状态访问前生效。 |
| `CC-04` | Medium · 破碎感 | `session fork --title '  '` 写入 2 空格空白标题，而 HTTP `POST /fork` 与 `PATCH /session` 均拒绝 `400` | `session/fork-session.ts`、`cli/cmd/session.ts`、`session/harness-driver.ts` | 在 `fork-session.ts` 复用 `Session.TitleSchema` 校验显式标题；CLI 与 driver 区分“未传 `--title`”与“显式空/空白值”，非法输入直接报错退出非零且不落库。 |
| `CC-05` | Medium · 矛盾感 | `POST /session/provision` 复用 `requestID` 但修改 `title` 时仍静默返回 `200` 旧会话 | `session/index.ts`、`server/routes/session/lifecycle.ts` | 在不可变 `metadata.provision` 回执中持久化 `requestedTitle: normalizedTitle ?? null`；新增 `SessionProvisionReplayConflictError`（409），重放时对显式记录的 `requestedTitle` 不一致返回 `409`（无该字段的遗留行不猜测，保持兼容）。 |
| `CC-06` | Medium · 矛盾感 | `GET /find?path=note.txt&glob=*.ts` 与 `POST /file/replace-plan`（同传 `path` 与 `glob`）使显式文件击穿 glob 过滤 | `file/ripgrep.ts`、`file/replace-plan.ts` | 在显式文件同时指定 `glob` 时统一通过同一 glob 约束目录遍历再与规范化文件求交，使搜索与替换计划对不匹配 glob 的显式文件均返回空集 / `409` 不可用冲突。 |
| `CC-07` | Medium · 历史债 | `DELETE /global/automations/:id?requestId=...` 静默丢弃误拼键导致重放 `404`；`GET /global/automations?limit=1&extra=x` 未做参数校验 | `server/routes/global-automations.ts` | 为 `GET /global/automations` 与 `DELETE /global/automations/:id` 定义 `.strict()` 查询校验（仅接受规范 `requestID`、`expectedRevisionId`），非法键一律 `400` 且不执行删除。 |
| `CC-08` | Low · 破碎感 | `mission list --archived` 表格输出未标明行是否已归档 | `cli/cmd/mission.ts` | 当开启 `--archived` 或行含 `archived` 时间戳时，在表格输出显式呈现状态标记（如 `Archived` / `Active`），保持 `--format json` 契约不变。 |

### B. 真实 DeepSeek 流式执行、收件箱、恢复与归因 — Slice CC-2（7 项）

| 编号 | 级别 / 类型 | 实机现象 | 精确根因文件 | 单一事实来源根治方案 |
| :--- | :--- | :--- | :--- | :--- |
| `CC2-01` | High · 矛盾感 | `GET /session/:id/harness/stream?stopWhenIdle=true` 在 `terminal/aborted` 发布前 48 ms 提前关闭 | `session/prompt/state.ts`、`engine/cancellation-scope.ts`、`session/harness-driver.ts`、`runtime/harness-protocol.ts` | 暴露待结算取消回执状态检查与结算完成通知事件；将“存在未结算取消回执”纳入 `isBusy` 并在回执清理后唤醒流做最终拉取，保证 `stopWhenIdle` 必然收到 `terminal/aborted` 后才退出。 |
| `CC2-02` | High · 矛盾感 | 空队列正常收尾后，实时 SSE 仍显示 `steer=true, resume=false`，与 `GET /inbox` 的 `steer=false, resume=true` 矛盾 | `session/conversation-turn-adapter.ts`、`session/inbox.ts` | 在 `settleInboxOnLoopExit` 中去掉早退跳过空队列的限制，待机切换时统一复用变更感知的 `SessionInbox.publishCurrentView` 广播最新能力（不递增无实质队列变更的 revision）。 |
| `CC2-03` | Medium · 矛盾感 | Provider 已计费且 `finish=stop`，仅因未及写 `time.completed` 被强杀，恢复后无差别覆写为 `ProcessExecutionInterruptedError` | `engine/host-recovery.ts`、`session/assistant-commits.ts`、`session/message-v2.ts` | 在恢复中断元数据/错误信息中依据既有 `provider_activity_outcome` 与已持久化 `step-finish` 区分 `post_provider_finalization` 与 `provider_stream` 阶段，使调用方可识别已计费答案避免重复盲试，同时保持保守恢复语义。 |
| `CC2-04` | Medium · 破碎感 | 压缩先失败（`not_smaller`）后成功，后续重连 `GET /session/:id/events` 仍以 `notify.tier=1` 重复广播旧 `session.error` | `server/routes/session/events.ts` | 重连时检查该 `session.error` 之后是否已有更新的 `session.idle` / 成功完成控制事件覆盖；对已过时错误不再以主动告警级别重复注入，并将重连历史错误显式降级为非通知历史回放。 |
| `CC2-05` | Medium · 破碎感 | 删除（tombstone）父对话后，`GET /session/:parent/side-chat` 404 且存活侧边对话从工作台账与侧栏消失 | `work-ledger/projection.ts`、`work-ledger/candidate-query.ts`、`chat/side-chat.ts` | 在项目工作台账中识别带有 `metadata.sideChat.sourceSessionID` 但父源已删除/不可用的存活侧边对话并投影为可发现的独立条目（保留原 ID、独立归属与删除权限，不新增双源注册表）。 |
| `CC2-06` | Medium · 矛盾感 | ContinuousGoal 显式完成与延迟入账的关联记忆用量未推进 `GET /mission/:missionID/activity-cursor` | `engine/durable-activity.ts` | 在 `readMissionDurableActivity` 中折入 Mission 所属 `continuous_goal` 协议事件（`continuous_goal.created`/`updated`）以及该目标最新关联用量事件时间与标识，确保游标准确反映目标终态与用量更新。 |
| `CC2-07` | Medium · 历史债 | `provider_usage_event` 缺 `provider_activity_id`/`step_ordinal`，`provider_unmeasured_attempt` 缺 `provider_id`/`model_id`/`agent_id` 导致按模型明细遗漏中断尝试 | `storage/migrations/usage-attribution-dimensions-v35.ts`、`storage/migrations/index.ts`、`storage/ddl.ts`、`storage/schema.ts`、`usage/usage.sql.ts`、`session/provider-activity-facts.ts`、`session/llm.ts`、`llm/api.ts`、`usage/index.ts` | 新增 OCV2 **`v35`** 版本化迁移增量扩展上述列并安全回填；贯穿 Provider 调用与中断结算写入精确关联 ID 与模型维度；在 `UsageStats` 模型明细项输出 `unmeasuredInterruptedAttempts`（无历史依据行保持 `null`/不猜测计费）。 |

### C. 有头可见 Chromium 全界面工作台 — Slice CD（10 项）

| 编号 | 级别 / 类型 | 实机现象 | 精确根因文件 | 单一事实来源根治方案 |
| :--- | :--- | :--- | :--- | :--- |
| `CD-01` | P2 · 矛盾感 | 修改普通输入框草稿再重开 Goal 弹窗，已填的显式目标文本与 Token/Turn 预算被静默清空重置为 `No limit` | `packages/overlay/src/components/goal-editor.tsx`、`goal-editor-draft.ts`（新抽纯逻辑） | 草稿身份仅绑定 `(authority, conversationID, goalRevision)` 而非实时 composer 文本；仅在草稿尚未人工编辑时由 composer 预填目标，人工修改目标或预算后永久保留直至显式提交或主动清空/替换。 |
| `CD-02` | P2 · 矛盾感 | Split 视图下从目录（Contents）跳到 Zone 4 后，顶部面包屑与徽章显示 L30 而页脚与 Bold 按钮仍操作旧光标 L15 | `packages/overlay/src/components/FileEditorPane.tsx`、`FileEditorPane.draft-actions.ts`、`components/ui/editor-core.tsx` | 为显式大纲/目录跳转提供同步更新编辑器选区（光标移至目标标题行首）并滚动显露的统一入口，使页脚行列、面包屑、引用徽章与格式化按钮完全对齐同一目标行，同时保持普通滚轮浏览不移动光标。 |
| `CD-03` | P2 · 破碎感 | 窄停靠堆叠 Diff 视图在 Modified 侧搜索 `overdueShipments >` 后，命中行 L10 被底部搜索栏遮挡 | `packages/overlay/src/components/interactive-artifact/DiffArtifact.tsx`、`diff-reveal.ts`（新抽纯几何计算） | 在搜索命中/上下跳转后计算活动编辑器选区相对“共享外层滚动视口扣除底部搜索栏高度后的可见区域”的最小滚动增量，自动滚动共享视口显露命中行。 |
| `CD-04` | P2 · 矛盾感 | Space 检视器展示 `Locally modified` 本地代码草稿，点击 `Quote in chat` 却静默只引用未修改的服务端 `art_...` 版本 | `packages/overlay/src/components/ArtifactSpaceInspector.tsx`、`app/artifact-space-actions.ts`、`services/artifact-quote.ts`（纯格式化） | 在引用边界读取同一 `conversation-ui.artifacts` 本地代码覆盖：若存在本地修改，将本地修订内容片段与原产物引用一并显式插入待审阅的输入框（用户可审阅或改选，不篡改不可变发布记录）。 |
| `CD-05` | P3 · 矛盾感 | 定时任务开始日期清空`日`段（显示 `2026 / 12 / 日`）时，顶部`保存`按钮仍亮起可用，点击后报错并将日期栏挤出首屏 | `packages/overlay/src/components/settings/ScheduledCalendarField.tsx`、`scheduled-automations/AutomationEditor.tsx`、`scheduled-automations/draft.ts`、`scheduled-automations/form-actions.ts` | 将日历日期/时间分段完整性信号实时纳入表单校验派生，未填完整时禁用`保存`并就近关联字段级提示与聚焦定位，阻止无效提交将字段顶出视口。 |
| `CD-06` | P3 · 历史债 | Tree 产物中搜索 `H07` 后清空搜索，原先用户手动折叠的分支与属性面板被永久展开覆盖 | `packages/overlay/src/components/interactive-artifact/TreeArtifact.tsx`、`services/artifact-tree.ts` | 严格分离“用户持久折叠偏好”与“搜索期派生临时展开集”：搜索时不写入持久化折叠表，仅在过滤态派生祖先路径与命中元数据展开，清空搜索即自然恢复用户原折叠状态。 |
| `CD-07` | P3 · 破碎感 | Timeline 点击 `Show selected` 后，末尾事件右侧文字标签被时间轴画布右边缘截断得更严重 | `packages/overlay/src/components/interactive-artifact/TimelineArtifact.tsx`、`services/artifact-timeline.ts` | 统一将实测节点标签宽度纳入 `Show selected` 与键盘导航视窗计算：计算目标区间右缘预留标签所需像素（带合理安全上限），确保选中里程碑文字在可用宽度内完整显露。 |
| `CD-08` | P3 · 破碎感 | Space 检视器中滚动查看 52 行 Table 底部分页栏时，粘性表头随外层检视器一同滚出视口 | `packages/overlay/src/styles/surfaces/artifact-space.css`、`styles/surfaces/messages.06-artifact-shell.css`、`components/interactive-artifact/TableArtifact.tsx` | 让检视器将真实剩余高度传递给 Table 弹性容器，使工具栏与分页栏固定在上下轨道，行区域作为单一纵向滚动视口并内嵌 `position: sticky` 表头。 |
| `CD-09` | P3 · 破碎感 | 用量统计`本月`视图悬停柱条时，数值浮层直接覆盖上方的`今天/本周/本月/今年`周期切换按钮 | `packages/overlay/src/components/settings/usage-charts.tsx` | 在柱图浮层定位纯函数中检测顶置浮层与周期控件/绘图区顶部的相交边界，若会遮挡上方控件则自动转为贴近柱顶侧边或下方定位（悬停与键盘焦点复用同一规则）。 |
| `CD-10` | P3 · 破碎感 | `1280×720 110%` 打开 Space 检视器时，顶栏筛选与检视器操作条因 `nowrap` 同时出现两条横向滚动条并裁切按钮 | `packages/overlay/src/styles/surfaces/artifact-space.css` | 移除矮屏媒体查询对工具栏与检视器操作栏的强制 `flex-wrap: nowrap; overflow-x: auto`，改为基于容器宽度自然换行，确保搜索框、筛选按钮、来源跳转与置顶按钮完整可见无双横向滚动条。 |

---

## 四、验证与交付计划

1. **后端正向契约测试与 OCV2 `v35` 迁移门禁**：
   - 新增 `packages/opencorvus/test/harness-slices-cc-cd-backend-remediation.test.ts`，覆盖 `CC-01`–`CC-08` 与 `CC2-01`–`CC2-07`。
   - 运行 `bun run --cwd packages/opencorvus typecheck`、定向测试、`test/usage/usage-stats.test.ts`、`bun run check:database-migrations`（验证 OCV2 `v35`）、`bun run --cwd packages/opencorvus check:module-topology`。
2. **Overlay 纯算法正向单元测试、i18n 与类型检查**：
   - 新增纯 `.ts` 单测 `packages/overlay/test/harness-slices-cc-cd-ui-contracts.test.ts`（0 JSX/DOM/Playwright 断言），覆盖 `CD-01`、`CD-02`、`CD-03`、`CD-04`、`CD-05`、`CD-06`、`CD-07`、`CD-09` 等纯算法契约。
   - 运行 `bun run --cwd packages/overlay test:unit test/harness-slices-cc-cd-ui-contracts.test.ts`、`bun run --cwd packages/overlay check:i18n`、`bun run --cwd packages/overlay typecheck`。
3. **干净 `HEAD` 快照 OpenAPI / JS SDK / 双语 API 文档同步与生产构建**：
   - 从已提交 `HEAD` 构建干净快照，运行 `bun install --frozen-lockfile --ignore-scripts`、`packages/sdk/js build`、`docs:api`、`api:routes-check`、`docs:check` 与 `packages/overlay build`，同步生成产物并提交。
4. **独立实机 OCV2 `v34 → v35` 保留数据升级 + HTTP 探针 + 有头可见 Chromium（`headless: false`）双语视觉验收（端口 `18597`）**：
   - 复制 Slice CD 真实数据目录（`user_version=34`，`AUTH_FILES=0`）至隔离复验目录，启动独立隔离快照服务（端口 `18597`），实测 OCV2 `v34 → v35` 保留数据升级成功（`user_version=35`），实测 `CC-01`–`CC-08` / `CC2-01`–`CC2-07` 关键路径，随后通过 Windows Node.js Playwright 有头可见 Chromium（`headless: false`，0 `pageerror`）逐项复验 `CD-01`–`CD-10` 并高分辨率人工目视检查每一张复验截图。
5. **回填交付台账、清理临时产物、合并远端并通过完整 `.husky/pre-push` 推送**。

---

## 五、交付台账（Delivery Ledger）

### 1. 提交记录（精确路径提交，0 并行脏文件混入）

| 阶段 | 提交哈希 | 说明 |
| :--- | :--- | :--- |
| 方案与 Recall | `030190ac5` | 落盘 Slices CC / CC-2 / CD 25 项根因与改造方案并更新 `specs/` 索引 |
| 后端修复（共享 5 文件） | `41756a77f` | 并发主工作目录落地 `cli/cmd/session.ts`、`runtime/harness-protocol.ts`、`session/harness-driver.ts`、`session/index.ts`、`server/routes/session/lifecycle.ts`（经 14/14 契约测试核验完整） |
| 后端修复（主交付 29 文件） | `52d4f7f15` | 根治 `CC-01`–`CC-08` 与 `CC2-01`–`CC2-07`，新增 OCV2 `v35` 迁移 `usage-attribution-dimensions-v35.ts` 与 14 项正向契约测试 `harness-slices-cc-cd-backend-remediation.test.ts` |
| Overlay UI 修复（25 文件） | `478e250d3` | 根治 `CD-01`–`CD-10`，新增 4 个纯算法模块与 8 项纯 `.ts` 正向单测 `harness-slices-cc-cd-ui-contracts.test.ts`（0 DOM/JSX/Playwright 自动化测试） |
| OpenAPI / SDK / 双语 API 文档 | `3608065ec` | 从干净 `HEAD` 快照重新生成并同步 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/types.gen.ts`、`packages/web/src/content/docs/{,zh-cn/}reference/api.mdx` |
| 视觉复核二次精修（2 文件） | `57aa8112a` | 依据首轮实机截图反馈：延长 Space 引用跨大对话加载的重试窗口（`CD-04`），并收紧 Space Table 检视器头部冗余高度以保证 `1280×720 110%` 非最大化与最大化均保持完整可读行与粘性表头（`CD-08`） |

### 2. 自动化门禁回执

- `bun run --cwd packages/opencorvus test test/harness-slices-cc-cd-backend-remediation.test.ts`：**14 pass / 0 fail / 64 expect() calls**
- `bun run --cwd packages/opencorvus test test/usage/usage-stats.test.ts`：**30 pass / 0 fail / 238 expect() calls**
- `bun run --cwd packages/transport-protocol typecheck` & `bun run --cwd packages/opencorvus typecheck`：**exit 0**
- `bun run --cwd packages/opencorvus check:module-topology`：**ok (`2145 modules, 12583 static edges, static cycles 0`)**
- `bun run check:database-migrations`：**ok (`OCV2 target version 35, 35 steps replayed with foreign keys checked, 118 Drizzle mappings, 284 indexes, 132 foreign keys`)**
- `bun run --cwd packages/overlay test:unit test/harness-slices-cc-cd-ui-contracts.test.ts`：**8 pass / 0 fail / 42 expect() calls**
- `bun run --cwd packages/overlay check:i18n`：**ok (`2 locales, 6052 top-level keys`)**
- `bun run --cwd packages/overlay typecheck`：**exit 0**
- 干净 `HEAD` 快照全量校验：`packages/sdk/js build`、`docs:api`（`483 ops, 29 groups`）、`api:routes-check`（`7 rules and route inventory clean across 73 files, 14 streams`）、`docs:check`（`483 ops, 29 groups`）、`packages/overlay build`（`main-Du2HX7SG.js`）与 `check:renderer-surface`：**全部 exit 0**

### 3. 隔离实机 OCV2 `v34 → v35` 保留数据升级与 HTTP 探针回执（端口 `18597`）

- **真实数据升级**：复制 Slice CD 真实数据目录（`PRE_USER_VERSION=34`，`AUTH_FILES=0`）至隔离目录并启动干净快照服务（`127.0.0.1:18597`），自动平滑升级至 **`POST_USER_VERSION=35`**；SQLite 核验 5 个新增列（`provider_usage_event.provider_activity_id`/`step_ordinal`、`provider_unmeasured_attempt.provider_id`/`model_id`/`agent_id`）全部就绪，既有 DeepSeek 对话 `ses_hduAK4baejN0JqjD1Wax` 与 **15 条用量行 / 433,222 tokens** 100% 完整保留。
- **实时 HTTP 探针**：
  - `GET /ui/` → `200`（服务最新打包产物 `assets/main-Du2HX7SG.js`）
  - `CC-02`：`DELETE /coding/chat/session/ses_hduAK4baejN0JqjD1Wax?expectedArchiveAt=12345` → `400`（`unrecognized_keys: expectedArchiveAt`）
  - `CC-03`：`GET /panel/knowledge/memory/mem_missing?directory=<nonexistent>` → `404`（未复活项目）
  - `CC-06`：`GET /find?path=README.md&glob=*.ts&pattern=harbor` → `200`，结果条数 `0`
  - `CC-07`：`GET /global/automations?limit=1&extra=x` → `400`；`DELETE /global/automations/aut_missing?requestId=typo` → `400`
  - `CC2-07`：`GET /global/usage?period=month&timeZone=Asia/Shanghai` → `200`，`totalTokens=433222`，`deepseek/deepseek-v4-flash` 15 次调用完整呈现

### 4. 有头可见 Chromium（`headless: false`）逐项高分辨率视觉复核清单（`pageerror=0`）

| 编号 | 验证视口与主题 | 复验截图与人工目视结论 |
| :--- | :--- | :--- |
| `CD-01` | `1280×720 · en-US · Light · 100%` | `v01-cd01-goal-preserved.png`：背后主输入框已修改为 `Review harbor manifest`，重开的目标弹窗完整保留 `Check all berths before night dispatch`、`Tokens: 18,000` 与 `Automatic turns: 2` |
| `CD-02` | `1280×720 · en-US · Light · 110%` | `v02-cd02-split-contents-aligned.png` → `v03-cd02-split-bold-on-line30.png`：Split 模式点击目录 `Zone 4` 后，面包屑 `h3 Zone 4`、徽章 `L30` 与页脚 `Ln 30, Col 1` 完全一致；点击 Bold 直接作用于第 30 行（`**Text**### Zone 4`），不再回跳第 15 行 |
| `CD-03` | `1280×720 · en-US · Light · 110%` | `v04-cd03-stacked-diff-find-revealed.png`：窄右侧停靠堆叠 Diff 中 Modified 侧搜索 `overdueShipments >` 后，命中行第 10 行（`matchBottom=615 < searchTop=627`）清晰显露于底部搜索栏上方，零遮挡 |
| `CD-04` | `1440×900 · en-US · Light · 100%` | `v05-cd04-space-code-quote-local-draft.png`：Space 中编辑 `code@1`（`// harbor audit draft 77`）显示 `Locally modified`，点击 `Quote in chat` 后输入框清晰呈现 `` `Berth Capacity Forecast...` [art_hrty2l5fKcJsip8Tj84y] (Locally modified) `` 及完整本地代码围栏 |
| `CD-05` | `1440×900 · zh-CN · Dark · 110%` | `v06-cd05-schedule-incomplete-day-disabled.png`：清空定时任务开始日期`日`段显示 `2026 / 12 / 日` 后，顶部`保存`按钮立即禁用，顶部与字段正下方同步展示`请填写完整的开始日期和时间后再保存。`，日期栏稳居首屏内 |
| `CD-06` | `1440×900 · en-US · Light · 100%` | `v07-cd06-tree-search-active.png` → `v08-cd06-tree-cleared-collapse-restored.png`：折叠根部后搜索 `H07` 仅临时展开路径分支且不展开无关祖先属性（`openPropsDuringSearch=0`），清空搜索即完整恢复用户手动折叠态 |
| `CD-07` | `1280×720 · en-US · Light · 110%` | `v09-cd07-timeline-show-selected-full-label.png`：最大化检视器选中末尾事件并点击 `Show selected` 后，完整文案 `Final handover closeout: reconcile East and West berth logs and confirm next-shift actions.`（`573..1173`）完整居中落在画布 `496..1246` 内 |
| `CD-08` | `1280×720 · en-US · Dark · 110%` | `v10-cd08-table-inspector-sticky-header.png` & `v10b-cd08-table-inspector-maximized-sticky-header.png`：滚至第 50 行 `H50` 时，非最大化（`H47`–`H50`）与最大化（`H42`–`H50`）均保持列头 `Berth identifier / Zone / Load in tonnes` 顶部吸顶、底部分页栏 `Previous 1 / 2 Next` 固定可见 |
| `CD-09` | `1280×720 · zh-CN · Light · 110%` | `v11-cd09-usage-month-tooltip-clear.png`：`本月`视图悬停 12 月 28 日峰值柱条，`433,222 词元` 浮层稳定贴靠柱条左侧绘图区内（`overlapsPeriodControls=false`），上方`今天/本周/本月/今年`完全无遮挡 |
| `CD-10` | `1280×720 · en-US · Light · 110%` | `v12-cd10-space-inspector-wrapped-actions.png`：Space 画廊打开 Dashboard 检视器，顶栏筛选（`988/988`）与检视器操作栏（`334/334`）均自然两行换行，零横向滚动条、零按钮裁切 |

- **收尾核查**：服务优雅退出 `SERVER_EXIT=0`，`PORT_18591..18597_LISTEN=0`，`AUTH_FILES=0`，临时快照与复验目录均已清理。
