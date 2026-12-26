# Round 8 Astra 实机深度审计与源码优化方案

- **日期**：2026-12-27
- **审计轮次**：Round 8（4 路独立只读 Astra 切片 `Y` / `Z` / `AA` / `AB` + Round 7 已解锁遗留项核验）
- **基线提交**：`5961707fd`（审计期间共享工作区存在并行任务提交至 `361233ec1` 及未提交改动，已严格做文件级碰撞隔离）
- **隔离审计端口**：`17901`（Slice Y）、`17902`（Slice Z）、`17903`（Slice AA）、`17904`（Slice AB），全部已完成零监听清理（`LISTENING = 0`）；本轮修复后可见 Chromium 验收端口：`17905`

---

## Recall（实施前完整上下文与约束核对）

### 1. 用户原始要求
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 2. 硬约束（`AGENTS.md`）
1. **先调查与落盘方案，再改代码**：全部修复必须先完成源码、调用点与共性横向审计并将方案落盘至 `specs/records/2026-12/`。
2. **单一事实来源**：禁止 fallback、双读写、兼容层、过渡实现、显式 `any` 或 TypeScript 抑制；共享契约只维护一份事实来源。
3. **调度/队列/恢复/并发/终态共性横向审计**：对 `Y-01`（冷重启恢复）、`Y-02` / `AB-01`（幂等重放与终态删除围栏）、`Y-05`（执行前预检与持久化顺序）按全仓共享机制做横向核查，不得降级为单点偶发处理。
4. **正向契约测试与真实 GUI 视觉验收**：
   - 非 UI 改动仅编写聚焦正向契约测试，禁止负向断言测试；
   - 严禁编写、修改或运行任何 UI 自动化测试（DOM/组件测试、Playwright 断言、快照基线）；
   - UI 修复必须通过独立端口 `17905` 启动真实服务与可见 Chromium（`headless: false`，Node.js 加载 Playwright），人工通过 `read_file` 逐张审查验收截图，结束后停止隔离进程并确认 `17905` 端口 `LISTENING = 0`。
5. **共享工作区并发隔离**：只编辑本轮零碰撞文件，严格保留其他并行任务的暂存、未暂存与未跟踪文件；严禁 `git reset`、`git clean`、`--no-verify`、rebase 或新建分支/工作树；结束前分阶段提交、合并远端并自动 `git push origin main`。

### 3. 四路 Astra 实机只读审计取证摘要

| 切片 | 审计范围 | 实机规模与重启 | 隔离清理 | 确认缺陷 |
|---|---|---|---|---|
| **Slice Y** | 会话深度生命周期（Fork/Rewind/Compaction/Side-Chat/Inbox/EventLog）、文件/快照/Git、Memory/Quicknote/Usage/Logs、Project/Task/Mission | 823 次 HTTP、52 次 Bun 模块检查、41 次 SQLite 查询、3 次冷重启 | `17901` 0 LISTENING | **13 项**（P1 × 1、P2 × 4、P3 × 8） |
| **Slice Z** | 定时自动化、RSI 自演化、专家团/技能/权限/Hooks、MCP/浏览器预览/沙箱/渠道/CLI | 328 次 HTTP、50 次 CLI、108 次 Bun 检查、88 次 SQLite 查询、3 次冷重启 | `17902` 0 LISTENING | **15 项**（P2 × 7、P3 × 8） |
| **Slice AA** | 可见 Chromium GUI：欢迎页、Tasks/Missions/Automations/Squads/RSI、全部干净设置页签、标题栏菜单与日志 | 350 张截图 + 同名 DOM 测量（`1440×960` / `1280×720` / `410×720`，`zh-CN` 浅色 & `en-US` 深色） | `17903` 0 LISTENING | **11 项**（P2 × 4、P3 × 7） |
| **Slice AB** | 可见 Chromium GUI：文件资源管理器、Code/Markdown/CSV/HTML/JSON/Media 编辑器、Git 工作台、Side-Chat/Fork/Goal/HUD/Minimap | 110 张截图 + 同名 DOM 测量（含 `280px` 窄栏压力测试） | `17904` 0 LISTENING | **9 项**（P2 × 4、P3 × 5） |
| **Round 7 解锁复核** | 复核 Round 7 因并行冲突暂缓的 4 项（`U-08`、`U-18`、`V-05`、`W-06`） | 当前 2 项干净可并入（`U-08`、`W-06`），2 项目标文件仍由并行任务持有（`U-18`、`V-05`） | — | **2 项并入本轮** |

> 关键视觉证据已由主 Agent 通过 `read_file` 人工复核：`aa/shots/{z14-unsavedProvider,z12-fires,z12-compactHome,z12-create0,z12-skillP,e12-scheduled1}.png` 与 `ab/shots/{en-font,zh-stack,en-error,en-narrow-replace,en-side-ready}.png`。

### 4. 共性横向审计结论

1. **`orderKey` 跨实体复制与重启恢复（`Y-01` P1）**：
   - 全仓搜索 `orderKey` 发现：`session/fork-session.ts:370,404` 显式剥离了 `orderKey`；`session/session.sql.ts:87` 定义 `StripPartIdentity` 剥离 `orderKey`；唯独 `session/rollout-hydration.ts`（`rebindUser`、`insertRolloutMessages` 与 part 复制）和 `session/assistant-diagnostics.ts:rebind` 保留了源消息的 `orderKey`，导致 `MessageTable.data` 写入源 ID 的旧 `orderKey`。
   - 冷重启恢复阶段 `MessageStore.messageWithPersistedCreated` 按新消息 ID 重新计算规范 `orderKey` 并与 payload 中旧 `orderKey` 对比，抛出 `orderKey drift`，使导入会话的未完成回复在每次冷重启均永久失败。
   - **单一事实来源修复**：在 `AssistantDiagnostics.rebind`、`rollout-hydration.ts`（`rebindUser`、part 重绑、`insertRolloutMessages`）统一剥离派生字段 `orderKey`，同时在 `MessageStore` 读取持久化 `MessageTable` 行时始终按 `(row.time_created, row.id)` 派生唯一规范 `orderKey`（不让历史 JSON 中残留的旧 `$.orderKey` 污染 `Message.Info`），确保新导入永不漂移且既有历史库无需清库即可自愈恢复。
2. **终态删除后的幂等创建/预分配/分支重放（`Y-02` P2 + `AB-01` P2）**：
   - `session/index.ts:provisionWorktree` 在进程锁内只查活记录 `readLiveInTransaction`，未先检查 `sessionDeletionEventIDInTransaction`（终态删除墓碑），导致已删会话重放时白建一次 Git 工作树，最后才在 `persistPreparedNextInTransaction` 抛出未映射为 HTTP 状态码的 `SessionDeletionFenceError`（500）。
   - `session/fork-session.ts` 尚不支持显式 `requestID` 幂等重放，前端 `services/session-fork.ts` 又沿用默认 `15,000 ms` 超时，在 Windows 隔离工作树分支耗时 `>15s` 时报错超时而后端已提交新分支。
   - **单一事实来源修复**：
     - `provisionWorktree` 在进程锁内先查活记录，再查终态删除墓碑并抛出已注册映射 410 的 `ProjectConversationCreationUnavailableError`（零修改脏文件 `server/error-handler.ts`），仅在未创建且未删除时才分配工作树；
     - `session.fork` 支持可选 `requestID`（后端在 `fork-session.ts` 走确定性 session ID + 进程锁幂等重放，已删除重放同样返回 410）；前端 `services/session-fork.ts` 生成单次操作 `requestID`，工作树分支使用 `timeoutMilliseconds: null`（遵循 `host-transport.ts` 长耗时操作契约）并在中断时按 `requestID` 核对结果。
3. **消息提交前模型预检与重放一致性（`Y-05` P2）**：
   - `session/prompt/parts.ts:prepareUserMessage` 调用 `preflightUserMessageModel` 时未传 `requireAvailableModel: true`，导致 `runSessionPrompt` 先将用户消息与 `user_input` 事件落库，随后进入循环才因 `Provider.getModel` 失败返回 400。
   - **单一事实来源修复**：`prepareUserMessage` 在首次受理非 `noReply` 执行前启用 `requireAvailableModel: true`（在 `Provider.getModel` 可用性校验通过前拒绝落库），保持既有已受理消息的幂等重放先查原回执，不重判历史请求。
4. **OpenAPI 路径参数校验与项目目录错误契约（`Y-09` P3 + `Y-11` P3）**：
   - `server/openapi.ts` 已在 `addDirectoryQueryParameter` 统一向所有项目限域路由注入 `DirectoryRequiredError`；同步并入 `ProjectDirectoryIntegrityError`（`Y-11`）即可一次覆盖全部目录完整性 400 响应。
   - 对带有路径校验（`in: "path"`）且由路由/中间件返回 `BadRequestError` 的 GET 读接口，在 `server/openapi.ts` / 对应干净路由统一补全 `BadRequestError` 400 并集，免触碰脏文件 `server/routes/mission.ts` 同时覆盖全部 12 条只读路径。

### 5. 并发脏文件碰撞隔离清单

以下文件当前由共享工作区并行任务修改，本轮严格 **不触碰**，对应缺陷暂缓并登记待并行任务合入后复验：
- `Y-13`（P3）：`packages/opencorvus/src/server/routes/mission.ts`（脏）
- `AA-05`（P3）：`packages/overlay/src/components/mission-create-model.tsx`、`MissionCreateDialog.tsx`（脏）
- `AA-09`（P3）：`packages/overlay/src/components/settings/skill-market/InstalledSkills.tsx`、`i18n/{en-US,zh-CN}.json`（脏）
- `AB-04`（P2）：`packages/overlay/src/components/FileEditorPane.{body.tsx,document-preview.ts}`（脏）
- `AB-06`（P3）：`packages/overlay/src/components/SideChatPanel.session.tsx`（脏）
- `AB-07`（P3）：`packages/overlay/src/styles/surfaces/side-chat.css`（脏）
- `AB-09`（P3）：`packages/overlay/src/i18n/en-US.json`（脏）
- Round 7 遗留 `U-18`（P3）：`packages/opencorvus/src/server/routes/attachment.ts`（脏）
- Round 7 遗留 `V-05`（P3）：`packages/channel-config/src/resolve.ts`、`packages/channel-runtime/src/adapter-lifecycle.ts`（脏）

---

## 本轮实施清单

### Phase A：后端、协议、CLI、OpenAPI 与 SDK 修复（28 项 + `AB-01` 后端幂等）

| 编号 | 级别 | 涉及干净文件 | 修复设计（单一事实来源） |
|---|---|---|---|
| **Y-01** | P1 | `session/rollout-hydration.ts`、`session/assistant-diagnostics.ts`、`session/message-store.ts` | 在 `AssistantDiagnostics.rebind` 与 `rollout-hydration.ts`（user/assistant/part）彻底剥离 `orderKey`；`MessageStore` 水合持久化行时忽略 JSON 中残留的旧 `$.orderKey` 并统一按 `(time_created, id)` 计算规范键，保障导入与历史库重启恢复 100% 稳定。 |
| **Y-02** | P2 | `session/index.ts`、`server/routes/session/lifecycle.ts` | `provisionWorktree` 在进程锁内先判活记录，再判终态删除墓碑并抛出已映射 410 的 `ProjectConversationCreationUnavailableError`，避免无效创建工作树与 500；路由 OpenAPI 补充 410 响应。 |
| **Y-03** | P2 | `server/routes/session/messages.ts` | `/:sessionID/message/:messageID`、`/:sessionID/message/:messageID/part/:partID` 的 GET/DELETE/PATCH 统一使用 `Identifier.schema("message")` 与 `Identifier.schema("part")` 路径校验，非法 ID 在 `server/validator.ts` 返回 400，合法缺失保持 404。 |
| **Y-04** | P2 | `session/compaction.ts`、`session/harness-driver.ts`、`server/routes/session/messages.ts` | 抽取共享 `EmptySessionCompactionError`（已映射 400）供 `harness-driver.ts` 与 `compaction.ts` 共用，无材料压缩不再抛出未映射普通 Error 导致 500；`summarize` 路由声明对应 400/409 契约。 |
| **Y-05** | P2 | `session/prompt/parts.ts`、`server/routes/session/execution.ts` | `prepareUserMessage` 对非 `noReply` 请求启用 `requireAvailableModel: true`，使不存在的显式模型在消息持久化与 `user_input` 事件写入之前即失败返回 400；保持重放先查原回执。 |
| **Y-06** | P3 | `project/project.ts`、`server/routes/project.ts` | 抽取共享 `ProjectNameSchema = z.string().trim().min(1)`，供 `PATCH /project/current`、`PATCH /project/:projectID` 与 `Project.update` 共用，彻底消除空白名入库分裂。 |
| **Y-07** | P3 | `session/index.ts`、`server/routes/session/lifecycle.ts` | 抽取共享 `SessionTitleSchema = z.string().trim().min(1).max(200)`，覆盖创建、预分配、更新与 Fork；省略时生成默认标题。 |
| **Y-08** | P3 | `server/routes/session/lifecycle.ts` | `POST /session/provision` 将 `WorktreeNotGitResponse` 从 409 修正为 412，与 `server/error-handler.ts:115` 及 `POST /session/:sessionID/fork` 对齐。 |
| **Y-09** | P3 | `server/openapi.ts`、`server/routes/{orchestrator-reads,orchestrator-artifacts,session/lifecycle,session/conversation}.ts` | 在 `server/openapi.ts` 统一为含路径参数校验的路由合并 `BadRequestError` 400 分支，覆盖全部 12 个只读入口（含 `mission.ts` 无需触碰脏文件）。 |
| **Y-10** | P3 | `server/routes/session/lifecycle.ts` | `POST /session` 补全 404（跨项目/缺失/已删父会话）与 `PublicSessionKindAuthorityError` 400 声明。 |
| **Y-11** | P3 | `server/openapi.ts` | 在 `server/openapi.ts` 项目目录 400 注入处将 `ProjectDirectoryIntegrityError` 与 `DirectoryRequiredError` 统一并入项目限域 400 联合契约。 |
| **Y-12** | P3 | `server/routes/session/messages.ts` | `POST /session/:sessionID/summarize` 补全 400（`BadRequestError`、`EmptySessionCompactionError`、`ProviderModelNotFoundError`、`MissingModelConfigError`）与 409（`MissionSessionAuthorityError`、`RootSessionExecutionAuthorityError`）联合契约。 |
| **Z-01** | P2 | `browser-preview/persist.targets.ts` | `findRecentBrowserPreviewTargets` 对 index 0（当前选中目标）严格抛出 `BrowserPreviewTargetCorruptionError`，对 index ≥ 1 的历史非选中损坏条目记录告警并跳过，确保合法 `PUT` 与 `GET` 不被旧脏行拖死为 500。 |
| **Z-02** | P2 | `mission-skill/catalog.ts`、`skill/skill.ts` | `mission-skill/catalog.ts` 读取外部技能前使用与 `skill/skill.ts` 一致的 `Filesystem.realpath` 根边界校验，越界符号链接记为 `invalid_mission_skill` 诊断并拒绝收录。 |
| **Z-03** | P2 | `skill/discovery.ts`、`server/routes/skill.ts`、`server/routes/global.ts` | 在 `skill/discovery.ts` 导出共享 `validateRemoteSourceUrl` 与 `Skill.InvalidError`（已映射 400），两条安装路由在校验层对 `kind === "url"` 执行同一 HTTP(S) URL 校验并返回 400。 |
| **Z-04** | P2 | `rsi/operator-policy.ts`、`rsi/contracts/mutations.ts` | 先合并全部显式字段到目标策略再统一校验 `projectAutoActivation && !autoEvolveEnabled`，同时传 `autoEvolveEnabled=false` 与 `projectAutoActivation=true` 时拒绝（`operator_policy_denied`），仅当未显式设 `projectAutoActivation` 而关闭总开关时自动关闭。 |
| **Z-05** | P2 | `cli/cmd/db.ts` | 以 `safeIntegers: true` 打开只读 `bun:sqlite`，统一编码器将超出安全整数范围的 `bigint` 序列化为十进制字符串（安全范围内保留数字），彻底消除大整数精度丢失。 |
| **Z-06** | P2 | `cli/cmd/db.ts` | 使用 `statement.columnNames` + `statement.values()` 按列序读取结果；TSV 完整保留重复列，JSON 对象模式遇到重复列名返回明确错误提示，禁止静默覆盖。 |
| **Z-07** | P2 | `cli/cmd/db.ts` | 保持单条只读 SQL 契约，在预处理后检测非注释/非空白尾部语句（尊重字符串、标识符引号与注释词法边界）并明确报错退出 1，禁止静默忽略后续语句。 |
| **Z-08** | P3 | `server/routes/skill.ts` | `skill.importFile` 与 `skill.update` 400 响应补全 `SkillImportError`、`SkillSelectionError`、`PackageUpdateNotConfiguredError`、`PackageUpdateFetchError` 联合声明。 |
| **Z-09** | P3 | `expert-squad/registry/tree.ts` | 基于 `jsonc-parser` 的 `parseTree` 在同一语法树遍历中检测同一对象内重复属性键并报告两处偏移位置，校验与导入共用 `parseJsoncText`。 |
| **Z-10** | P3 | `skill/definition.ts`、`skill/skill.ts` | 共享严格 ISO-8601/日历日期校验，验证 `YYYY-MM-DD` 往返年月日完全一致，拒绝 `2030-02-30T00:00:00Z` 等不存在的日历日期。 |
| **Z-11** | P3 | `rsi/operator-policy.ts`、`rsi/contracts/mutations.ts` | 策略补丁校验至少提供一个策略变更字段；实际合并后若有效策略与 `daily_micro` 无任何实质变化，不递增 `policy.revision` 与 `rev`，返回原版本。 |
| **Z-12** | P3 | `cli/cmd/db.ts` | 统一 TSV 单元格编码器转义 `\`、`\t`、`\r`、`\n`，避免含制表符/换行符单元格破坏行列结构。 |
| **Z-13** | P3 | `overlay-server.ts` | 先调用一次 `firstTopLevelCommand(rawArgs)` 识别首个顶层命令，再据此按需加载并注册 `debug` 子命令，解决全局参数前置导致 `Unknown command: debug` 的分裂。 |
| **Z-14** | P3 | `overlay-server.ts` | 统一 CLI 参数解析失败出口，向 `stderr` 输出具体错误原因及帮助，保持 `stdout` 仅用于成功输出。 |
| **Z-15** | P3 | `packages/channel-runtime/src/message-formatter.ts`、`packages/channel-config/src/delivery.ts` | 抽取共享 Unicode 代理对安全截断函数，避免 `slice(0, 80)` 切断高代理项产生 `U+FFFD`。 |
| **U-08** | P2 | `packages/opencorvus/src/work-ledger/projection.ts` | Round 7 已解锁项：工作账本列表与归档 `directory` 过滤复用 `Project.samePath` 规范化/已登记目录解析，解决 Windows 大小写、正反斜杠与尾分隔符导致空列表的矛盾。 |
| **AB-01（后端）** | P2 | `session/fork-session.ts`、`session/harness-driver.ts`、`server/routes/session/lifecycle.ts` | `session.fork` 支持可选 `requestID`：基于 `(projectID, sourceSessionID, requestID)` 生成确定性会话 ID 并在进程锁内幂等返回已有分支（已删除返回 410）。 |

### Phase B：Overlay UI 修复（15 项零碰撞，零修改 `i18n/*.json`）

| 编号 | 级别 | 涉及干净文件 | 修复设计 |
|---|---|---|---|
| **AA-01** | P2 | `components/settings/providers/ProviderEditor.tsx`、`provider-connections.ts` | 为新增/编辑服务商表单增加统一脏状态判定与基于既有 `mission_board.unsaved.*` 词条的放弃确认对话框，Esc/取消在存在未保存输入时先确认，避免静默清空表单。 |
| **AA-02** | P2 | `components/ConfigDialogHost.tsx` | 从 `CONFIG_TABS` 为所有可见设置标签渲染带稳定 `id={configPanelID(tab.id)}` 的隐藏 `TabPanel` 外壳，仅在激活时（或保留定时草稿时）挂载内容，彻底消除 16–17 个悬空 `aria-controls`。 |
| **AA-03 + AA-11** | P2/P3 | `components/settings/scheduled-automations/views.tsx`、`styles/surfaces/automations.02-runs-temporal.css` | 详情 `lastError` 与运行历史 `run.error` 共用统一错误展示：识别 `MissingModelConfigError` 展示本地化摘要（复用 `chat.model_config_failed_title` / `chat.model_config_failed_inline`）并通过 `Feedback` 的 `Disclosure`（`common.details`）展开可换行的完整原始异常，同时为每条历史失败记录提供就地可展开详情（无截断丢失）。 |
| **AA-04** | P2 | `styles/surfaces/composer.02-mentions-toolbar.css`、`styles/surfaces/conversation.01-shell.css` | 窄容器下允许 `.chat-compose-meta` 安全换行并保障操作按钮最小可点击宽度，防止 410px 紧凑宽度下设置按钮与发送按钮重叠；同时允许欢迎建议胶囊在窄屏换行且不超出容器宽度。 |
| **AA-06** | P3 | `app/work-ledger-stream.ts`、`services/project-memory.ts` | 收到 `project.memory.notice.changed` 通知前先检查 `activeProjectDirectory()` 非空；无活动项目时跳过刷新，消除空工作区反复打印 `directoryScopedPath: directory is required` 警告。 |
| **AA-07** | P3 | `components/ui/RailNoticeCard.tsx` | 点击/键盘触发关闭按钮即将卸载通知卡时，按顺序将焦点移至相邻通知项触发器或固定侧栏导航入口，禁止落回 `document.body`。 |
| **AA-08** | P3 | `components/titlebar/TitlebarMenubar.tsx` | 触发“重置缩放”前若当前焦点在重置按钮上，在按钮变为禁用前将焦点平稳转移至缩放滑块输入元素，禁止落回 `document.body`。 |
| **AA-10** | P3 | `styles/surfaces/automations.01-list-form.css` | 定时任务列表标题列设 `flex: 1 1 auto; min-width: 0`，目标徽标设 `flex: 0 1 auto; max-width: 40%; min-width: fit-content`（超长仍省略），防止长标题把短项目名挤压成 `pr...`。 |
| **AB-01（前端）** | P2 | `services/session-fork.ts`、`app/work-ledger-actions.ts` | 每次用户触发分支生成 `requestID` 传入服务端；`isolation === "worktree"` 使用 `timeoutMilliseconds: null` 避免 15 秒误超时，并在异常中断时按 `requestID` 从 `listConversationForks` 核对已提交分支后自动接续打开。 |
| **AB-02** | P2 | `components/ui/editor-core.tsx`、`styles/surfaces/workspace.03b-editor-code.css` | 共享字号通过根元素 CSS 变量 `--code-editor-font-size` 驱动，`.file-editor-code .cm-editor` 读取 `var(--code-editor-font-size, var(--ui-font-code))`，消除双类选择器覆盖导致的字号锁死 `13px`。 |
| **AB-03** | P2 | `styles/surfaces/workspace.02-editor-shell.css` | 窄宽双分屏下 `.file-editor-body[data-md-split="true"]` 使用最小可用行高 `minmax(calc(128px * var(--ui-scale)), 1fr) minmax(calc(96px * var(--ui-scale)), 1fr)` 并允许纵向滚动，确保 Markdown 源码编辑区在 `1280×720` 双分屏下不再塌陷至 `9px`。 |
| **AB-05** | P3 | `components/ui/CodeEditor.tsx`、`styles/surfaces/workspace.03b-editor-code.css` | 窄栏状态行优先保留光标、换行开关、即时替换反馈与语言状态可见（支持紧凑换行或优先布局），不再将语言压缩为 `0px` 或把替换反馈裁切出可视区。 |
| **AB-08** | P3 | `components/work-ledger/rows.tsx` | 侧栏行悬浮提示标题统一消费 `presentationTitle()`，消除中文界面行标题“分支 #1”而悬浮提示显示英文 `(fork #1)` 的语言割裂。 |
| **W-06** | P3 | `components/interactive-artifact/inline-vega-view.ts`、`utils/top-layer.ts` | Round 7 已解锁项：Vega-Lite 展开状态下打开原生 `<details>` 导出菜单时，首次 `Esc` 先捕获并关闭菜单且回焦 `<summary>`，第二次 `Esc` 再退出顶层工作区。 |

---

## 验证计划

1. **Phase A 正向契约测试**：新建 `packages/opencorvus/test/harness-round8-yz-astra-remediation.test.ts` 与 `packages/channel-runtime/test/message-formatter-unicode.test.ts`，覆盖全部 28 项后端/CLI/协议/账本缺陷与 `AB-01` 分支幂等重放。
2. **静态与契约门禁**：`bun run --cwd packages/sdk/js build`、`bun run docs:api`、`bun run api:routes-check`、`bun run docs:check`、相关包 `typecheck`、`check:module-topology`、`check:package-topology`、`check:control-lease-owners`、`check:i18n`、`check:css-tokens`、`bun run --cwd packages/overlay build`。
3. **Phase B 真实可见 Chromium GUI 验收（隔离端口 `17905`）**：
   - 使用独立 `OPENCORVUS_HOME` 启动 `127.0.0.1:17905`，Node.js Playwright `headless: false` 逐项验证全部 15 项 UI 修复（覆盖 `zh-CN` 浅色、`en-US` 深色、`1440×960`、`1280×720`、`410×720`、`280px` 窄栏），人工通过 `read_file` 审查每一张验收截图；
   - 关闭 Chromium 与 `17905` 隔离 Bun 进程，核验 `netstat` `17905` `LISTENING = 0`。

---

## 验证结果与交付记录（实施完成后回填）

### 1. 正向契约测试与类型 / 拓扑 / 协议门禁（全部通过）

- `bun test packages/opencorvus/test/harness-round8-yz-astra-remediation.test.ts`：**8 pass / 0 fail（81 assertions）**，覆盖 `Y-01`–`Y-12`、`Z-01`–`Z-14`、`U-08`、`AB-01`（含冷重启不漂移 `orderKey`、终态删除 410、空压缩 typed error、无模型预检不落幽灵消息、SQLite `db` CLI 64 位整数/重复列/单语句/TSV 转义、RSI 互斥校验与无变化不涨版本号、JSONC 重复键拒收、日历溢出日期拒收、`overlay-server` `--help`/stderr 错误出口）。
- `bun test packages/channel-runtime/test/message-formatter-unicode.test.ts`：**2 pass / 0 fail（6 assertions）**，覆盖 `Z-15` UTF-16 代理对安全截断。
- `bun test packages/opencorvus/test/browser-preview/target-persistence.test.ts`：**2 pass / 0 fail（4 assertions）**，覆盖 `Z-01` 最新目标损坏严格报错与历史损坏跳过。
- `bun run check:module-topology`：**0 / 0 / 0 cycles**。
- `bun run check:package-topology`：**10 packages，0 cycles**。
- `bun run check:control-lease-owners`：**21 owners，23 acquire sites**。
- `bun run --cwd packages/sdk/js build && bun run docs:api && bun run api:routes-check && bun run docs:check`：**通过（70 files / 14 streams / 478 ops / 29 groups）**。
- `bun run --cwd packages/channel-config typecheck`、`bun run --cwd packages/channel-runtime typecheck`、`bun run --cwd packages/opencorvus typecheck`：**0 errors**。
- `bun run --cwd packages/overlay check:i18n`：**通过（2 locales，5879 keys）**。
- `bun run --cwd packages/overlay check:css-tokens`：**通过（14950 refs，138 stylesheets，889 TS/TSX files）**。
- `bun run --cwd packages/overlay build`：**Vite 打包 + `check-renderer-public-surface.ts` 通过**。

### 2. 隔离端口 `17905` 可见 Chromium（`headless: false`）实机视觉验收（15/15 通过，全部经 `read_file` 人工复核）

- 端口清理确认：`CLEANUP_17905_LISTENING=0`（隔离服务器进程均在 `finally` 中安全终止）。
- `AA-01`（`01-aa01-discard-dialog.png`、`02-aa01-kept-intact.png`）：新建服务商表单录入 API 地址与模型后按 `Escape` 弹出本地化确认弹窗，点击「继续编辑」完整保留输入，点击取消并确认后关闭表单。
- `AA-02`（`03-aa02-settings-aria.png`）：设置页 `19 / 19` 个 `[role="tab"][aria-controls]` 全部解析到真实 `TabPanel` 壳节点（`danglingCount = 0`），非激活页体保持惰性挂载。
- `AA-03` / `AA-10` / `AA-11`（`04-aa10-scheduled-list.png`、`05-aa03-aa11-detail-collapsed.png`、`06-aa11-run-details-expanded.png`）：
  - 列表项中 `project` 徽章在 110 字符无断行标题旁保持完整宽度（`badgeWidth = 41.55px` vs `badgeScrollWidth = 42px`）；
  - 定时任务详情页 `lastError` 与历史运行行统一展示本地化中文摘要（“模型配置暂不可用”）及可展开 `详细信息`；
  - 首轮人工复核 `06-aa11-run-details-expanded.png` 发现定时任务详情网格未设 `grid-template-columns: minmax(0, 1fr)` 导致长标题撑宽运行行并横向裁切诊断文本；已立即修复 `automations.01-list-form.css` 与 `automations.02-runs-temporal.css`、重建 overlay 并重验，二次复核确认长标题与 2 行原始诊断完整折行（`height = 45px`、`width = 702.67px`，零裁切）。
- `AA-04`（`07-aa04-compact-410.png`）：`410×720` 窄视口下输入框底部控件自动折行（`overlaps = 0`），推荐提示胶囊完全位于视口内（`maxPillRight = 347px < 410px`）。
- `AA-06`：空工作区加载后 `/log/tail?n=200` 中 `directoryScopedPath: directory is required` 报错计数为 `0`。
- `AA-07`（`08-aa07-notice-focus.png`）：键盘 `Enter` 关闭左下角提醒卡片后焦点准确转移至相邻 `.rail-notice-item__trigger`（`data-ui="provider-discovery-trigger"`），不再掉回 `BODY`。
- `AA-08`（`09-aa08-zoom-reset.png`）：键盘 `Enter` 触发「重置缩放」使按钮置灰为 `100%` 时焦点保留在 `[data-testid="titlebar-zoom-range"]` 滑块，不再掉回 `BODY`。
- `AB-01` / `AB-08`（`10-ab08-zh-fork-tooltip.png`）：GUI 发起分支请求携带 UUID `requestID`（后端持久化至 `metadata.fork.requestID` 并确定性派生会话 ID）；简体中文侧栏悬停提示标题本地化显示为 `R8 Chart & Fork Session（分支 #1）`。
- `AB-02`（`11-ab02-font-17px.png`）：宽右侧栏点击 4 次 `A+` 后状态栏显示 `17px`，且 `.cm-editor` / `.cm-content` 实际计算字号同步从 `13px` 增大至 `17px`。
- `AB-03`（`12-ab03-dual-split.png`）：`1280×720` + `280px` 窄双分屏下 Markdown Split 模式源码编辑区获得 `128px` 最小可用高度、预览区获得 `96px` 且可滚动，不再压扁为不可用细条。
- `AB-05`（`13-ab05-narrow-status.png`）：`280px` 窄栏执行 `Replace all` 后状态栏自然换行，`Replaced 1 matches.` 独占整行（`268px`），`TypeScript` 完整保留 `66px` 不再被压成 `T...`。
- `W-06`（`14-w06-esc1-menu-closed.png`、`15-w06-esc2-workspace-closed.png`）：Vega-Lite 全屏展开后打开 `<details>` 操作菜单，第一次 `Escape` 仅关闭菜单并将焦点回收至 `<summary>`（`workspaceOpen = true, detailsOpen = false, activeTag = "SUMMARY"`），第二次 `Escape` 关闭全屏并将焦点回收至展开按钮（`workspaceOpen = false, activeTag = "BUTTON"`）。

### 3. 暂缓项（严格避让共享工作区并行任务）

- **Round 8 并行暂缓（9 项）**：`Y-13`（`routes/mission.ts`）、`AA-05`（`mission-create-model.tsx` / `MissionCreateDialog.tsx`）、`AA-09`（`InstalledSkills.tsx` / `i18n/*.json`）、`AB-04`（`FileEditorPane.{body.tsx,document-preview.ts}`）、`AB-06`（`SideChatPanel.session.tsx`）、`AB-07`（`side-chat.css`）、`AB-09`（`i18n/en-US.json`）。
- **Round 7 仍由并行任务持有（2 项）**：`U-18`（`routes/attachment.ts`）、`V-05`（`channel-config/src/resolve.ts` / `channel-runtime/src/adapter-lifecycle.ts`）。

### 4. 交付提交记录

- **Phase A（后端 / CLI / 渠道 / OpenAPI / SDK / 文档与正向测试）**：`b2f2b6d11`
- **Phase B（Overlay UI / 焦点 / 窄屏布局 / 分支幂等与 `W-06`）**：`3a65257f2`
- **Phase C（Round 8 规格归档与 `specs/` 索引）**：本提交
