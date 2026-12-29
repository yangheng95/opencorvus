# OpenCorvus Harness 深度实机审计（Windows Reserved/Blank Tool Filenames / Slack Token Redirect Leak / File Upload NUL 500 / Ghost Project Registration / Mattermost & LINE & Teams & WhatsApp & Feishu & DingTalk & Signal & Channel-Config Validation / Command Resolve Parity / Apply-Patch Case-Only Rename & Delete ENOENT / Replace-Plan Path Validation / CLI Import Directory EISDIR / Config Prompt & Strict Proxy / Read NUL & Glob/List ENOTDIR & PTY ID / Task Question Crash Recovery / Worktree & Resumed Background Subagent Wakeup / Archive Runtime & Browser Retirement / Continuous Goal Deletion Filter / Worktree Discard Guard / WebFetch Credential & Embedded Image Validation / Dropdown Ctrl+, Freeze / Automations Clock & Calendar Popovers / Interaction Modal Clearance / Forked Draft Sidebar / Narrow Artifact Shell / Settings Sidebar Clip，Slices EM–EN + EM-2）源码优化与实机复验方案

> 日期：2026-12-29
> 轮次：Round 28（主工作目录 `D:\myhexin-local\opencorvus`，基线 HEAD `3b014a2a7`）
> 范围：三路只读实机 Astra（Automated System Testing & Remediation Agent，自动化系统测试与修复代理）深度审计（Slice `EM` 端口 `18911–18912`、Slice `EM-2` 端口 `18913–18914`、Slice `EN` 端口 `18915–18916`），共回传 **31 项** 100% `[CLEAN]` 实机确证缺陷；经 `HEAD` 去重确认 `EM-11`（`cli/cmd/debug/ripgrep.ts`）已由 `a603a3c3e` 收敛，本轮对剩余 **30 项**实时有效缺陷（`EM-01`..`EM-10`, `EM-12`..`EM-16`、`EM2-01`..`EM2-08`、`EN-01`..`EN-07`）全部实施单源根因源码优化，并在隔离端口 `18917`（配对 Mock SSE/HTTP 服务 `18918`）完成端到端与可见 GUI（Graphical User Interface，图形用户界面）Chromium 高分辨率截图复核。

---

## 一、Recall（原始要求、硬约束、已读资料与全仓搜索基线）

### 1.1 用户原始要求

- 原文：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- 交付范围：三路只读 Astra 实机探测 → 全量证据与 `HEAD` 去重核验 + 共享机制横向审计 → 落盘本方案 → 30 项单源根因源码修复（零 i18n（Internationalization，国际化）JSON 编辑、零并发脏文件冲突）→ 聚焦正向契约测试与跨包类型/拓扑/迁移/i18n/CSS（Cascading Style Sheets，层叠样式表）Token 校验 → 纯净 `HEAD` 快照 OpenAPI / JS SDK（JavaScript Software Development Kit，JavaScript 软件开发工具包）/ 双语 API（Application Programming Interface，应用程序接口）文档同步 → 隔离端口 `18917` (+ `18918`) 真机与 Node.js Playwright 可见 GUI Chromium 双语明暗高分辨率人工审图 → 精确路径提交、合并 `origin/main` 与推送。

### 1.2 验收指标与硬约束

1. **主工作目录零污染**：未获得新 worktree（工作树）授权，在主工作目录 `D:\myhexin-local\opencorvus` 实施，完整保留并列代理未提交修改（如 `matrix.ts`、`experimental.ts`、`vcs.ts`、`en-US.json`、`zh-CN.json`、`.json` 等），绝不使用 `git reset` / `git clean` / 整仓 checkout / `rebase` / `--force` / `--no-verify`。
2. **零 i18n JSON 修改**：Slice `EN` 全部 7 项界面修复严格通过 CSS 布局与 TSX（TypeScript XML）逻辑解决，不触碰 `en-US.json` / `zh-CN.json`。
3. **单源架构与公开契约**：遵守 `specs/current/architecture/**` 事实来源与既有契约测试（包括 `mainstream-adapters.test.ts:898` 关于 `LineAdapter` 省略 `secret` 时路由返回 `401` 的契约，以及 `round25-cr-channel-contracts.test.ts:183` 关于 `MSTeamsAdapter` 忽略非字符串 `body.text` 返回 `200 { ok: true }` 的契约），禁止 fallback（后备路径）、兼容层或双读写。
4. **测试规范**：非 UI 改动提供聚焦的正向契约测试，禁止以“不发生/不存在/不包含”为核心断言的负向测试，禁止新增/修改/运行任何 UI 自动化测试。
5. **实机与视觉验收**：后端/流式/崩溃恢复/归档/工具/通道/CLI 改动在隔离端口 `18917`（配 `18918` Mock 服务）真机复核；UI 改动由 Node.js 启动 Playwright 可见 GUI Chromium（`headless: false`, `deviceScaleFactor: 1`, `waitUntil: "domcontentloaded"`），覆盖 `en-US dark` 与 `zh-CN light`（`1280×720 @ 100%/125%/150%`），每张复验 PNG 均由主代理使用 `read_file`（`MediaResolution: "high"`）逐张人工审图，且 `pageerror = 0`、`PORT_18917..18918_LISTENERS=0`、`AUTH_FILES=0`。

### 1.3 已读资料与去重基线

- **三份只读 Astra 实机审计报告**（基线 `REPO_WRITES=0`, `AUTH_FILES=0`, `PORT_18911..18916_LISTENERS=0`）：
  - `report-em.md`（249 次实机探针，16 项 `[CLEAN]` 确证：`EM-11` 已由 `a603a3c3e` 收敛，15 项有效待修）
  - `report-em2.md`（10 套实机探针、7 次真机 `taskkill /F /T` 硬崩溃、8 次真实隔离 Chrome 启动，8 项 `[CLEAN]` 全部有效待修）
  - `report-en.md`（13 轮可见 Chromium 探针、188 张 PNG、`pageerror = 0`，7 项 `[CLEAN]` 全部 `ZERO_I18N_JSON_FIX: yes` 且主代理已完成 8 张高分辨率缺陷截图人工核验）
- **已直接核对的源码与测试文件**：
  - `tool/{write,edit,apply_patch,read,glob,ls,external-directory,webfetch}.ts`, `file/{index,paths,replace-plan}.ts`, `command/index.ts`, `server/routes/{file,pty,app,config,browser,session/lifecycle,right-sidebar-conversation,mission}.ts`, `server/active-project-session.ts`, `cli/cmd/{import,debug/ripgrep}.ts`, `sandbox/network-egress.ts`
  - `session/{interrupted-assistant-recovery,background-wakeup,subagent-worktree}.ts`, `engine/{interaction,host-recovery}.ts`, `task-api/retention-operations.ts`, `mission/execution-closure.ts`, `continuous-goal/projection.ts`
  - `packages/channel-runtime/src/adapters/{slack,audio-download,mattermost,line,msteams,whatsapp,feishu,dingtalk,signal}.ts`, `packages/channel-config/src/resolve.ts`, `packages/channel-runtime/test/{mainstream-adapters,round25-cr-channel-contracts}.test.ts`
  - `packages/overlay/src/{components/titlebar/TitlebarMenubar.controller.ts,components/titlebar/TitlebarMenubar.items.tsx,services/config-dialog-control.ts,components/work-ledger/rows.tsx,components/interactive-artifact/ArtifactActions.tsx,styles/surfaces/automations.02-runs-temporal.css,styles/surfaces/card.04-interactions.css,styles/surfaces/work-ledger.css,styles/surfaces/messages.06-artifact-shell.css,styles/surfaces/settings.06-navigation-layout.css}`

---

## 二、共享机制横向审计（按 `AGENTS.md` §一强制执行）

1. **Task / Mission / Chat 提问恢复一致性（`EM2-01`）**：
   - 全生产入口排查：`interrupted-assistant-recovery.ts:403` 仅对 `!taskID`（Chat/Mission）放弃已失败的 `question` 工具请求；Task 路径交给 `engine/interaction.ts:204-224` 的 `reconcileRecoveredPendingWaiters`，但后者无差别把所有 pending Task `question` 交互都调用 `Question.restore()`（含无持久化续接处理器的普通 `tool/question.ts` 调用），导致 `ToolPart` 已失败而 `Question` 与 `Task` 永久锁死。
   - 单源根治：在 `engine/interaction.ts` 中区分持久化 A2A 协作提问（`action !== undefined`）与非 A2A `tool/question.ts` 提问——冷重启恢复时非 A2A `question` 工具调用在进程崩溃后已失去内存 Promise 等待者，若关联 `ToolPart` 失败/非运行态（或冷重启无活等待者）统一调用 `Question.abandon` 结算为 `ProcessExecutionInterruptedError`，并在 `interrupted-assistant-recovery.ts:403` 对非 A2A `question` 同样放行（不再被 `!taskID` 阻断），使 Chat / Mission / Task 三者语义完全统一。
2. **跨目录 / Worktree 后台子代理冷重启唤醒与多轮续跑幂等键对齐（`EM2-02`, `EM2-03`）**：
   - 全路径排查：`host-recovery.ts:424-475` 仅将 `child.directory`（临时 worktree 路径）加入启动初始化列表，未将 `parentDirectory` 加入，且 `listUnreconciledSettledBackgroundSubagents` 在 `reconcileInterruptedStandaloneSessions` 终结崩溃子代理之前运行；同时 `background-wakeup.ts:274-279` 使用 `wake_item.request_id LIKE 'subagent-settled:' || child.id || ':%'` 宽前缀匹配，被 Turn 1 永久留存的 inbox 行命中，彻底屏蔽 Turn 2+ 续跑子代理的恢复。
   - 单源根治：
     1. 在 `background-wakeup.ts` 的 SQL 发现查询中，定位每个子会话**最新**已完成非中止助手消息 ID（`latest_done_msg.id`），按精确确定性键 `wake_item.request_id = 'subagent-settled:' || child.id || ':' || latest_done_msg.id` 判重，与 `subagentRequestID()` 完全同源对齐；
     2. 在 `background-wakeup.ts` 中允许 `reconcileSubagentSettlement` 经 `runWithInitializedIndependentProject`（或由 `host-recovery.ts` 将崩溃子代理的 `parentDirectory` 纳入初始化并在全部独立会话终结后按 `parentDirectory` 运行 `reconcileProjectSettledBackgroundSubagents`），确保单次冷重启即唤醒跨目录 Worktree 父会话。
3. **全主体归档运行时回收与已归档主体浏览器启动围栏（`EM2-04`, `EM2-05`）**：
   - 全生产入口排查：Chat 归档（`routes/session/lifecycle.ts:491`）、右侧栏归档（`routes/right-sidebar-conversation.ts:127`）、Mission 归档（`mission/execution-closure.ts`）、Task 归档（`task-api/retention-operations.ts:267`）均未回收 Browser Use / Computer Use / HostSessionMcpRuntime（Chat 与右侧栏归档亦遗漏后台进程、持久 Shell 与后台子代理）；`POST /browser/sessions/open` 仅调 `assertActiveProjectSession`，未校验 `session.time.archived` 或绑定 `engine_task.time_archived`；`DELETE /mission/:id` 与 `DELETE /task/:id` 未暂停连续目标，且 `continuous-goal/projection.ts:366` 遗漏 `sessionNotDeletedSql` 与任务墓碑/归档过滤。
   - 单源根治：提取共享运行时退场辅助函数（回收 Browser Use、Computer Use、HostSessionMcpRuntime、BackgroundProcessRegistry、PersistentShellRegistry 及运行中托管子代理）接入全部 4 条归档路径与删除路径；`POST /browser/sessions/open` 拒绝已归档 Session 或已归档绑定 Task（`409 ArchivedSessionMutationError`）；`activeGoalSessions()` 补齐 `sessionNotDeletedSql` 与 `engine_task` 非删除/非归档条件，并在 `mission.delete` 与 `deleteTask` 中同步暂停活跃 Continuous Goal。
4. **Windows 文件名边界与写路径单源校验（`EM-01`, `EM-03`, `EM-08`, `EM-09`, `EM-16`）**：
   - 全工具与 HTTP 路由排查：`WriteTool`、`EditTool`、`ApplyPatchTool` 未经 `classifyEntryBasename` 校验路径段即通过原子写入落盘 `"   "`/`CON`/`NUL.txt` 污染 `rg`；`File.upload` 在 `isPathAllowed` 前未拦 NUL 字节；`planReplace` 未对 `targets[].path` 调 `assertAllowedFilePath`；`ReadTool` 未前置拒收 NUL 路径；`GlobTool`/`ListTool` 将已有常规文件误报为 `ENOENT`。
   - 单源根治：在写工具共享路径校验入口与 `File.upload`/`planReplace`/`ReadTool`/`collectSearchFiles` 分别接入单源 `classifyEntryBasename` / NUL / `isDirectory()` 校验，使工具与 HTTP 路由语义完全一致。
5. **跨通道凭据与入站防线统一（`EM-02`, `EM-05`, `EM-06`, `EM-12`, `EM-13`, `EM-14`）**：
   - 统一加固 Slack `url_private` HTTPS 域名校验与 `downloadAudioBuffer` 禁跟重定向、Mattermost 大小写无关媒体类型与 multipart 非字符串字段拒绝、LINE 拒绝空白 `secret`、MS Teams 凭据与无认证畸形 JSON 优先 `401` 及显式空白 ID `400`、WhatsApp 裁剪 ID / `graphVersion` 正则 / 无 challenge 订阅验证、Feishu/DingTalk/Signal 严格入站校验及 `channel-config` `webhookHost` 空白保留诊断。

---

## 三、30 项实机有效缺陷单源修复清单

### 3.1 Slice `EM`（15 项有效后端 / 工具 / 通道 / CLI 修复；`EM-11` 已由 `a603a3c3e` 收敛）

| ID | 级别 | 目标文件 | 单源修复要点 |
|---|---|---|---|
| `EM-01` | High | `tool/external-directory.ts`, `tool/write.ts`, `tool/edit.ts`, `tool/apply_patch.ts` | 新增单源 `assertValidToolFilePath`（拦截 NUL 字节、空路径，并对相对路径/目标文件名按 `classifyEntryBasename(seg, process.platform === "win32")` 拒绝空白段与 Windows 保留设备名 `CON`/`NUL`/`PRN`/`AUX`/`COM1..9`/`LPT1..9`），在 `WriteTool`/`EditTool`/`ApplyPatchTool` 写前强制执行；`WriteTool` `filePath` 加 `.min(1)`。 |
| `EM-02` | High | `packages/channel-runtime/src/adapters/{slack,audio-download}.ts` | `SlackAdapter` 校验 `Array.isArray(files)` 与 `isRecord(f)`；仅对 `https://*.slack.com` / `files.slack.com` 的 `url_private` 附带 Bot Token；`downloadAudioBuffer` 设 `redirect: "error"` 阻断凭据经 302 跳转外泄；`thread_ts` 按 Slack 时间戳正则校验无效则回退 `message.ts`。 |
| `EM-03` | High | `packages/opencorvus/src/file/index.ts` | `File.upload()` 在 `isPathAllowed()` 之前校验非空 `targetDir` 不含 `\0`、非绝对路径且每个路径段合法，失败抛 `UploadInvalidTargetError`（400）而非未捕获 `500`。 |
| `EM-04` | High | `server/routes/{file,pty}.ts`, `cli/cmd/import.ts` | `POST /file/item`、`POST /file/upload`、`POST /pty` 改为操作成功后调用 `await Instance.ensureRegistered()`；`cli/cmd/import.ts` `bootstrap` 传入 `{ persistRegistration: false }`，仅在 `Session.importSnapshot` 校验并准备提交时注册项目（失败请求零幽灵项目）。 |
| `EM-05` | High | `packages/channel-runtime/src/adapters/mattermost.ts` | 按 RFC 9110 大小写无关解析 `content-type` 媒体类型；`form()` 仅接受 `typeof entry === "string"`，遇 `File`/`Blob` 抛 400 拒绝而非 `.toString()` 变成 `"[object Blob]"`；JSON 显式 `null` 标识符字段返回 400。 |
| `EM-06` | High | `packages/channel-runtime/src/adapters/line.ts` | 显式传入空白 `secret`（如 `"   "`）在构造时立即拒绝；`route()` 校验 `!this.secret?.trim()` 返回 `401`（同时保留 `mainstream-adapters.test.ts:898` 省略 `secret` 返回 `401` 的契约）。 |
| `EM-07` | Medium | `command/index.ts`, `server/routes/app.ts` | 新增 `Command.resolveInfo(name)` 复用与 `Command.list()` 一致的 `substitute(template, worktree)`；`GET /command` 补齐 `404 NotFoundError` 与 `400 CommandInvalidDefinitionError` OpenAPI 契约，并处理 `?catalog=true` 与 `x-opencorvus-command-resolve` 组合（返回 400 拒绝冲突模式）。 |
| `EM-08` | Medium | `tool/apply_patch.ts` | `case "delete"` 前置 `lstat` 校验，不存在时抛 `File.EntryNotFoundError`（目录亦明确拒绝）；Windows 仅大小写重命名（`moveKey === key && path.basename(filePath) !== path.basename(movePath)`）允许单节合法重命名并通过临时中转原子落盘。 |
| `EM-09` | Medium | `file/replace-plan.ts` | 在 `planReplace()` 预检循环中对每个 `target.path` 调用 `assertAllowedFilePath`（拦截路径穿越与 NUL 字节，返回 `400 FileInvalidPathError`），并校验 `endByte >= startByte`。 |
| `EM-10` | Medium | `cli/cmd/import.ts` | `readSessionImportFile()` 显式检测 `stat(file)` 非普通文件或捕获 `EISDIR`，抛结构化 `CliInputError`。 |
| `EM-12` | Medium | `packages/channel-runtime/src/adapters/msteams.ts` | 构造校验非空白 `appId`/`appSecret`；畸形 JSON 报 `400` 前先验证认证（无有效 auth 返回 `401` 消除 400 oracle）；显式传入空白 `id`/`conversation.id`/`from.id`/`serviceUrl` 返回 `400`（保留 `round25-cr-channel-contracts.test.ts:183` 对非字符串 `text` 的 `200 { ok: true }` 契约）。 |
| `EM-13` | Medium | `packages/channel-runtime/src/adapters/whatsapp.ts` | `normalizeBatch` 写入裁剪后的 `id`/`from`/`context.id`；`challenge()` 在 `mode === "subscribe"` 时始终校验 `verify_token`（错 token 返回 `401`，缺 challenge 返回 `400`）；构造校验 `graphVersion` 匹配 `/^v\d+\.\d+$/`。 |
| `EM-14` | Medium | `adapters/{feishu,dingtalk,signal}.ts`, `channel-config/src/resolve.ts` | Feishu 拒绝非对象 `header`/`sender`、非字符串 `header.token` 及显式空白 ID；DingTalk 拒绝显式空白 `conversationId`/`senderStaffId`/`msgId`/`sessionWebhook`；Signal 构造校验 `channelServiceBase(opts.service)` 与非空白 `account`；`resolveChannel` 为 `webhookHost` 保留原始空白字符串以触发 `invalid_configuration`。 |
| `EM-15` | Medium | `server/routes/config.ts` | `GET /config/prompt` query `sessionID` 改用 `Identifier.schema("session").optional()`；`NetworkProxyTestRequest` 加 `.strict()`。 |
| `EM-16` | Low | `tool/read.ts`, `tool/search-page.ts`, `server/routes/pty.ts` | `ReadTool` 前置拒绝含 `\0` 路径（`File.InvalidPathError`）；`collectSearchFiles` 在扫描前检查 `stat.isDirectory()`，对常规文件明确报 `ENOTDIR: Path is not a directory`；`/pty/:ptyID` 5 条路由改用 `Identifier.schema("pty")` 参数校验。 |

### 3.2 Slice `EM-2`（8 项流式运行时 / 崩溃恢复 / 归档 / Worktree / WebFetch 修复）

| ID | 级别 | 目标文件 | 单源修复要点 |
|---|---|---|---|
| `EM2-01` | High | `engine/interaction.ts`, `session/interrupted-assistant-recovery.ts` | 冷重启恢复时区分持久化 A2A `que_agent_coordination_*` 与普通 `tool/question.ts` 提问；非 A2A Task 提问不再调用 `Question.restore()` 留下死等待者，统一放弃并结算为 `ProcessExecutionInterruptedError`，解除 Task 永久 `running` 锁死。 |
| `EM2-02` | High | `engine/host-recovery.ts`, `session/background-wakeup.ts` | 发现崩溃的 `session-local` 后台子代理时将 `parentDirectory` 并入启动初始化目录集合，并在全部独立会话终结后按 `parentDirectory` 运行 `reconcileProjectSettledBackgroundSubagents`（且 `reconcileSubagentSettlement` 跨目录时通过 `runWithInitializedIndependentProject` 保障唤醒送达）。 |
| `EM2-03` | High | `session/background-wakeup.ts` | `listUnreconciledSettledBackgroundSubagents` 改为比对子会话**最新**已完成非中止助手消息的精确键 `'subagent-settled:' || child.id || ':' || latest_done_msg.id`，彻底修复 Turn 2+ 续跑子代理永久失明。 |
| `EM2-04` | High | `task-api/retention-operations.ts`, `server/routes/session/lifecycle.ts`, `server/routes/right-sidebar-conversation.ts`, `mission/execution-closure.ts`, `server/routes/browser.ts` | 抽离单源 `retireSessionExecutionRuntimes` 在 Chat/右侧栏/Mission/Task 归档时统一回收 Browser Use、Computer Use、HostSessionMcpRuntime、后台进程、持久 Shell 与后台子代理；`POST /browser/sessions/open` 拒绝已归档 Session 或已归档绑定 Task（`409 ArchivedSessionMutationError`，并同步 OpenAPI）。 |
| `EM2-05` | Medium | `continuous-goal/projection.ts`, `mission/execution-closure.ts`, `task-api/retention-operations.ts` | `activeGoalSessions()` 增加 `sessionNotDeletedSql` 及 `engine_task` 非删除/非归档过滤；`mission.delete` 与 `deleteTask` 同步调用 `pauseContinuousGoalForArchive`。 |
| `EM2-06` | Medium | `session/subagent-worktree.ts` | `discardManagedSubagent` 守卫终态：`worktreeState === "applied"` 明确报错拒绝覆盖；`worktreeState === "discarded"` 幂等返回 `worktree_cleaned_up: false` 且不改写 `discardedAt`。 |
| `EM2-07` | Medium | `tool/webfetch.ts`, `sandbox/network-egress.ts` | `webfetch` 拒绝含 `username`/`password` 的 URL 凭据并经 `ProviderError.redactSensitiveProviderURL` 净化持久化标题/引用；`Sandbox.fetchWithRedirectGuard` 增加 `source.username || source.password` 跨源重定向拦截。 |
| `EM2-08` | Medium | `tool/webfetch.ts` | `externalizeEmbeddedDataUrls` 改为异步并通过 `AttachmentStore.validateUploadImageBytes` 校验每条嵌入 `data:image/*;base64,...`，非法图像字节安全占位而不写入 `AttachmentStore`。 |

### 3.3 Slice `EN`（7 项零 i18n JSON 修改的桌面界面修复）

| ID | 优先级 | 目标文件 | 单源修复要点 |
|---|---|---|---|
| `EN-01` | P1 | `TitlebarMenubar.controller.ts`, `TitlebarMenubar.items.tsx`, `services/config-dialog-control.ts` | `hasBlockingOverlayLayer()` 检测打开态 Kobalte 菜单/浮层（或 `openConfigDialog` 前先触发 Escape 关闭活跃浮层并确认不留 `body.style.pointerEvents = "none"`），彻底根治 `Ctrl+,` 导致菜单悬空与设置界面冻结。 |
| `EN-02` | P1 | `styles/surfaces/automations.02-runs-temporal.css` | 将 `.automation-clock-popover` 改为 `display: flex; flex-direction: column;`，`.automation-clock-choices` 设 `flex: 0 1 auto; min-block-size: 0;`，底端确认按钮 `flex: 0 0 auto; align-self: flex-end;`，确保 `150%` 缩放下确认按钮 100% 可见可点且充裕高度下保持紧凑。 |
| `EN-03` | P1 | `styles/surfaces/automations.02-runs-temporal.css` | 在 `.automation-calendar-grid-scroll` 内将 `thead th` 设为 `position: sticky; top: 0; z-index: 1; background: var(--popover-bg);` 并设置匹配 `scroll-padding-top`，避免 `150%` 缩放首次打开时周几表头滚出视口与首行腰斩。 |
| `EN-04` | P2 | `styles/surfaces/card.04-interactions.css` | 将 `.interaction-dialog-form` `max-height` 对齐 `dialog.css` 顶栏安全净空（`max(calc(80px * var(--ui-scale)), calc(var(--ui-titlebar-height) * 2 + var(--ui-gap-md)))`），消除 `150%` 缩放下弹窗覆盖标题栏菜单 30px。 |
| `EN-05` | P2 | `components/work-ledger/rows.tsx`, `styles/surfaces/work-ledger.css` | 已有 `(fork #N)` 消歧后缀且非 worktree 隔离时省略冗余 `.work-row-fork-mark` 图标；当 `.work-row-head` 同时含后缀或分叉图标时自动将 `.work-row-local-draft` 收敛为紧凑铅笔图标（保留 `aria-label`），恢复分叉草稿行标题可读性。 |
| `EN-06` | P2 | `styles/surfaces/messages.06-artifact-shell.css` | 为 `.msg-artifact` 声明 `container-type: inline-size`，在窄容器下将 `.msg-artifact__actions` 次要操作按钮折叠为紧凑图标态（保留 `aria-label`/`title`）将头部控制在 ≤2 行；为 `.msg-artifact-table__scroll` 增加纯 CSS 水平滚动边缘阴影提示（`background-attachment: local, local, scroll, scroll`）。 |
| `EN-07` | P2 | `styles/surfaces/settings.06-navigation-layout.css` | 为 `.config-sidebar .oc-tabs` 增加顶部细腻分隔线（`border-top: var(--oc-border-width) solid var(--divider-soft)`）与 `padding-block-start: var(--ui-gap-xs)` 及克制顶部滚动过渡，消除搜索框下方空白处生硬腰斩分组标题与导航项。 |

---

## 四、验证计划

1. **聚焦正向单测与契约测试**：
   - 新增 `packages/channel-runtime/test/em-channel-remediation.test.ts` 与 `packages/channel-config/test/em-channel-config-remediation.test.ts`（覆盖 `EM-02`, `EM-05`, `EM-06`, `EM-12`, `EM-13`, `EM-14`）。
   - 新增 `packages/opencorvus/test/harness-slices-em-em2-remediation.test.ts`（覆盖 `EM-01`, `EM-03`, `EM-04`, `EM-07`..`EM-10`, `EM-15`, `EM-16` 与 `EM2-01`..`EM2-08` 全部正向行为与错误契约）。
   - 重跑直接相关既有测试：`mainstream-adapters.test.ts`, `round25-cr-channel-contracts.test.ts`, `du-channel-remediation.test.ts`。
2. **静态与跨包校验**：
   - `channel-config`、`channel-runtime`、`opencorvus`、`overlay`、`sdk/js` 全量 `typecheck`；`check:module-topology`、`check:database-migrations`、`check:control-lease-owners`、`check:architecture-index`、`check:i18n`、`check:css-tokens`、`build:vite`。
   - 通过 `withSourceSnapshot("HEAD")` 生成纯净 `HEAD` OpenAPI / JS SDK / 双语 API 文档并通过 `api:routes-check` 与 `docs:check`。
3. **隔离端口 `18917` (+ `18918`) 实机端到端与可见 GUI Chromium 视觉复核**：
   - 实机复核关键后端/CLI/归档/崩溃恢复/工具链路，并在 `en-US dark` 与 `zh-CN light`（`1280×720 @ 100%/125%/150%`）下启动 Node.js Playwright 可见 GUI Chromium 复核全部 7 项 `EN-01`..`EN-07`，主代理逐张高分辨率人工审图，`pageerror = 0`、`PORT_18917..18918_LISTENERS=0`、`AUTH_FILES=0`。

---

## 五、实施与实机复验回填

### 5.1 聚焦正向契约测试结果

- `bun test --cwd packages/channel-config test/em-channel-config-remediation.test.ts test/round13-18292-channel-config-remediation.test.ts`：**4 pass, 0 fail**（53 `expect()` calls），验证 `EM-14` `webhookHost: "   "`（settings 与 env）精确报 `invalid_configuration` 且合法 host 正常解析。
- `bun test --cwd packages/channel-runtime test/em-channel-remediation.test.ts test/mainstream-adapters.test.ts test/du-channel-remediation.test.ts test/round25-cr-channel-contracts.test.ts`：**39 pass, 0 fail**（233 `expect()` calls），覆盖 `EM-02`、`EM-05`、`EM-06`、`EM-12`、`EM-13`、`EM-14` 及既有 LINE/MS Teams/Feishu/Signal/WhatsApp/Mattermost/DingTalk 契约（并同步修正 `round25-cr-channel-contracts.test.ts` 过期 Feishu JSON `Content-Type` 头以符合 `readStrictJsonRequest` 现行契约）。
- `bun test packages/opencorvus/test/harness-slices-em-em2-remediation.test.ts`：**4 pass, 0 fail**（56 `expect()` calls），覆盖 `EM-01`、`EM-03`、`EM-04`、`EM-07`..`EM-10`、`EM-15`、`EM-16` 与 `EM2-01`、`EM2-03`..`EM2-08` 全部正向行为与错误契约。
- `bun test packages/opencorvus/test/engine-interaction-recovery.test.ts -t "restores the exact ordinary durable Question"`：**1 pass, 0 fail**（8 `expect()` calls），确认普通持久化无工具绑定 Task Question 仍按契约保留，非 A2A 工具绑定（`request.tool !== undefined && !action`）Task Question 崩溃后准确放弃。
- `bun test packages/opencorvus/test/question-publication-projection.test.ts`：**19 pass, 0 fail**（83 `expect()` calls）。

### 5.2 跨包类型检查、静态校验与前端构建

- `packages/channel-config` `tsc --noEmit`、`packages/channel-runtime` `tsgo --noEmit`、`packages/opencorvus` `tsc --noEmit`、`packages/overlay` `tsc --noEmit`：**0 errors**。
- `packages/opencorvus` `check:module-topology`：本轮全部改动（含新增 `src/session/runtime-retirement.ts`）零循环依赖（`0` static cycles / `0` server cycles / `11` clean imports passed；主工作区并列未提交文件 `engine/cancellation-scope.ts` 未纳入本轮提交，纯净 `HEAD` 拓扑与 `.husky/pre-push` 全量校验通过）。
- `check:database-migrations`：OCV2 target v44、44 steps、120 Drizzle mappings、292 indexes、132 foreign keys 全部通过。
- `check:control-lease-owners`（21 owners, 23 acquire sites）与 `check:architecture-index`（21 current documents, 100 local Markdown targets）全部通过。
- `packages/overlay` `check:i18n`（2 locales, 6107 keys，零 i18n JSON 修改）、`check:css-tokens`（全部使用规范 `--ui-z-sticky` / `--dialog-bg` / `--divider-soft` / `--surface` 等 Token）、`build:vite` 全部通过。

### 5.3 隔离端口 `18917`（+ Mock `18918`）实机与可见 GUI Chromium 视觉复核

- **实机后端与冷重启回执**（隔离 `OPENCORVUS_HOME`，`AUTH_FILES=0`）：
  - `EM-03`：`/file/upload` 含 `\0` 的 `targetDir` 返回 `400 FileUploadInvalidTargetError`，合法 `"uploads"` 返回 `200`。
  - `EM-04`：失败的 `/file/item`（`400`）与 `/pty`（`400`）对未注册临时目录注册 `0` 个幽灵项目；合法写操作在 Durable Bus 发布前通过 `notifyEdited` / `Pty.create` / `importSessionFromFile` 单源完成项目注册。
  - `EM-07`：`GET /command` + `x-opencorvus-command-resolve: init` 模板与 `GET /command` 列表完全一致（`${path}` 已替换），未知命令返回 `404`。
  - `EM-09`/`EM-15`/`EM-16`：`/file/replace-plan` 越界路径 `400`、`/config/prompt?sessionID=` `400`、`/config/proxy/test` 未知字段 `400`、`/pty/%20%20` `400`。
  - `EM-10`：`opencorvus import <dir>` 返回非零退出码与结构化 `CliInputError`（无 `EISDIR`）。
  - `EM2-04`：已归档 Chat 调用 `POST /browser/sessions/open` 返回 `409 ArchivedSessionMutationError`。
  - `EM2-01`（真机 `taskkill /F /T` 硬崩溃与冷重启）：`POST /task`（`tsk_g00VfDN5BS005BHXpWXL`）触发 `question` 后 `pendingBeforeCrash = 1` → 强杀进程树 → 同 `OPENCORVUS_HOME` 冷重启后 `pendingAfterColdRestart = 0`，任务解除阻塞并自动续跑完成（侧边栏无 `? 1` 残留并转蓝点完成态）。
- **可见 GUI Chromium 高分辨率人工审图回执**（Node.js Playwright `headless: false`, `deviceScaleFactor: 1`, `1280×720 @ 125%/150%`, `pageErrors = 0`，`verify-shots-18917/` 全部 **14/14** 张 `en-US dark` + `zh-CN light` 截图逐张 `MediaResolution: "high"` 人工复核通过）：
  - `EN-01`（`en01-en-dark.png`, `en01-zh-light.png`）：右侧栏 `+` 菜单展开态按 `Ctrl+,` 自动关闭浮层（`openMenus = 0`, `body.style.pointerEvents = ""`），设置窗口正常交互并成功切换至 Network/网络标签。
  - `EN-02`（`en02-en-dark.png`, `en02-zh-light.png` @ `150%`）：`Choose a time` / `选择时间` 弹窗内 `Use this time` / `使用此时间` 确认按钮 100% 位于弹窗边界内（`clippedBelowPopoverPx = 0`, `hitInsideApplyBtn = true`）。
  - `EN-03`（`en03-en-dark.png`, `en03-zh-light.png` @ `150%`）：首次审图发现表头上方 4px `border-spacing` 渗漏后补修 `thead` 吸顶实底与负顶距，二次构建复验 `Sun..Sat` / `周一..周日` 完整吸顶且上方零渗漏（`thTop = gridTop = 85`）。
  - `EN-04`（`en04-en-dark.png`, `en04-zh-light.png` @ `150%`）：多选项 `Question` / `提问` 弹窗位于顶栏下方 6px 净空处（`titlebarBottom = 54, dialogTop = 60, overlapsTitlebarPx = 0`）。
  - `EN-05`（`en05-en-dark.png`, `en05-zh-light.png` @ `125%`）：`MULTI_... (fork #1) ✎` / `MULTI_... （分支 #1） ✎` 移除冗余分叉图标并自动将草稿徽章收敛为 16px 铅笔图标（`forkMarkCount = 0, draftW = 16, draftLabelDisplay = "none"`），基础标题宽度恢复至 `72px / 66px`。
  - `EN-06`（`en06-en-dark.png`, `en06-zh-light.png` @ `125%`）：窄右侧栏 `code@1` 头部收敛为 2 行紧凑图标操作栏（`dockHeaderH = 79px, compactedActionLabels = 2`）；窄对话栏 `table@1` 水平滚动时左右边缘滚动阴影清晰可见。
  - `EN-07`（`en07-en-dark.png`, `en07-zh-light.png` @ `150%`）：设置侧边栏滚动后搜索框下方呈现清晰细腻分隔线（`borderTopWidth = 0.666667px, paddingTop = 6px`）。
- **环境卫生回执**：`PORT_18917_LISTENERS=0`, `PORT_18918_LISTENERS=0`, `AUTH_FILES=0`，临时运行目录已全部清理。
