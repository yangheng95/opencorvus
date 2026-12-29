# OpenCorvus Harness 深度实机审计（Expert Squad Update Skill-Mount Guard / Channel SSRF & Ingress Identity / Empty-Body Middleware Parity / OpenAPI Error & Strict-Query Parity / RFC 5545 Recurrence & Dead-Schedule Guard / CLI Diagnostics & Duplicate-Key Safety / Cold-Restart Approved Permission Recovery / Chained Rewind Reset / Abort Background Subagent Cascade / Reply-Boundary Whitespace & Artifact Typo / Project-Memory Usage & Continuous-Goal Isolation / Bare-Secret & Hook-Feedback Redaction / Imported Rewind Completeness / Shell Logical-Line & Structured Tail Truncation / Duplicate Tool-Call Phase-1 APIError / Copied-Snapshot Fork Boundary / Home Composer Attachments, Pristine Mission Dialog, Permission Menu Viewport, Dock Empty Shortcuts & Split Markdown Preview，Slices DU–DV + DU-2）源码优化与实机复验方案

> 日期：2026-12-29
> 轮次：Round 27（主工作目录 `D:\myhexin-local\opencorvus`）
> 范围：三路只读实机 Astra（Automated System Testing & Remediation Agent，自动化系统测试与修复代理）深度审计（Slice `DU` 端口 `18901–18902`、Slice `DU-2` 端口 `18903–18904`、Slice `DV` 端口 `18905–18906`），共确证 **27 项**实时有效缺陷（`DU-01`..`DU-12`、`DU2-01`..`DU2-10`、`DV-01`..`DV-05`），并在隔离端口 `18907`（配对 Mock SSE/HTTP 服务 `18908`）完成端到端与可见 GUI（Graphical User Interface，图形用户界面）Chromium 高分辨率截图复核。

---

## 一、Recall（原始要求、硬约束、已读资料与全仓搜索基线）

### 1.1 用户原始要求

- 原文：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- 交付范围：三路只读 Astra 实机探测 → 全量证据核验与横向机制审计 → 落盘方案 → 27 项单源根因源码修复 → 正向契约测试与类型/拓扑/迁移/i18n（Internationalization，国际化）/CSS（Cascading Style Sheets，层叠样式表）Token 校验 → OpenAPI、JS SDK（JavaScript Software Development Kit，JavaScript 软件开发工具包）与双语 API（Application Programming Interface，应用程序接口）文档同步 → 隔离端口 `18907` 全链路实机复核与 Node.js Playwright 可见 GUI Chromium 双语明暗高分辨率人工审图 → 精确路径提交、合并 `origin/main` 与推送。

### 1.2 验收指标与硬约束

1. **主工作目录零污染**：未获得新 worktree（工作树）授权，在主工作目录 `D:\myhexin-local\opencorvus` 实施，完整保留并列代理或用户已有的未提交修改（如 `matrix.ts`、`experimental.ts`、`vcs.ts`、`en-US.json`、`zh-CN.json`、`.json` 等），绝不使用 `git reset` / `git clean` / 整仓 checkout / `rebase` / `--force` / `--no-verify`。
2. **零 i18n JSON 修改**：Slice `DV` 全部 5 项界面修复严格通过 CSS 布局与 TSX（TypeScript XML）状态逻辑解决，不修改 `en-US.json` / `zh-CN.json`。
3. **单源架构与公开契约**：遵守 `specs/current/architecture/**` 事实来源（包括 `03-control.md:762` 关于完整分叉保留历史副本快照、`04-extensions.md:1382` 关于包含式边界 `IncompleteSessionForkError`、以及 `07-panel.md` 关于 `bash` `{ stdout, stderr }` JSON 回执契约），禁止 fallback（后备路径）、兼容层或双读写。
4. **测试规范**：非 UI 改动提供聚焦的正向契约测试，禁止以“不发生/不存在/不包含”为核心断言的负向测试，禁止新增/修改/运行任何 UI 自动化测试。
5. **实机与视觉验收**：后端/流式/恢复/CLI 改动在隔离端口 `18907`（配 `18908` Mock Provider/Update 服务）真机复核；UI 改动由 Node.js 启动 Playwright 可见 GUI Chromium（`headless: false`, `deviceScaleFactor: 1`, `waitUntil: "domcontentloaded"`），覆盖 `en-US dark` 与 `zh-CN light`（`1280×720 @ 125% / 110%`），每张复验 PNG 均由主代理使用 `read_file`（`MediaResolution: "high"`）逐张人工视觉核验，且 `pageerror = 0`、`PORT_18907..18908_LISTENERS=0`、`AUTH_FILES=0`。

### 1.3 已读资料与全仓搜索结果

- **三份只读 Astra 实机审计报告**（基线 `REPO_WRITES=0`, `AUTH_FILES=0`, `PORT_18901..18906_LISTENERS=0`）：
  - `report-du.md`（487 次 HTTP/Channel/CLI 探测，12 项确证：`4 High, 6 Medium, 2 Low`）
  - `report-du2.md`（65 个实机对话会话、362 次 Mock SSE 调用、4 次 `taskkill /F /T` 硬崩溃注入、178 条权限账本事件，10 项确证：`6 High, 3 Medium, 1 Low`）
  - `report-dv.md`（218 张可见 Chromium 截图、`pageerror = 0`，5 项确证：`3 P1, 2 P2`；主代理已以 `MediaResolution: "high"` 逐一人工复核 8 张核心缺陷截图）
- **已直接核对的源码与架构事实来源**：
  - 专家团与路由：`squad-updates.ts`, `squad-archives.ts`, `squad-route-operations.ts`, `squad-route-contracts.ts`, `expert-squad/manager/market-install.ts`, `expert-squad/manager/import.ts`, `expert-squad/manager/mutation-preservation.ts`
  - 通道适配器：`packages/channel-runtime/src/adapters/{dingtalk,msteams,googlechat,mattermost}.ts`
  - OpenAPI 与路由契约：`provider.ts`, `global-provider-routes.ts`, `mcp.ts`, `panel.ts`, `global.ts`, `global-events.ts`, `work-ledger.ts`, `app.ts`, `orchestrator-artifacts.ts`, `orchestrator-reads.ts`, `orchestrator-mutations.ts`, `mission-drafts.ts`, `global-automations.ts`, `error.ts`, `error-handler.ts`, `provider/operations.ts`
  - 调度与 CLI：`scheduler/recurrence.ts`, `scheduler/automation/commands.ts`, `cli/cmd/{db,mcp,auth}.ts`, `test/scheduler-recurrence-contract.test.ts`
  - 运行时恢复/回退/中止/计费/钩子/Shell/分叉：`session/interrupted-assistant-recovery.ts`, `permission/authority-continuations.ts`, `permission/authority-execution.ts`, `engine/host-recovery.ts`, `snapshot/checkpoint.ts`, `session/rewind.ts`, `session/processor-tool-state.ts`, `session/inbox-runner.ts`, `runtime/managed-subagents.ts`, `runtime/subagent-runtime.ts`, `session/reply-boundary.ts`, `memory/project-memory-organizer.ts`, `usage/index.ts`, `engine/continuous-goal/store.ts`, `provider/error.ts`, `hooks/index.ts`, `shell/output.ts`, `tool/bash.ts`, `tool/bash-pty.ts`, `tool/bash-persistent.ts`, `tool/truncation.ts`, `tool/tool.ts`, `session/processor-stream-attempt.ts`, `session/fork-session.ts`, `session/fork-history.ts`, `test/shell-output.test.ts`, `test/shell-command-result.test.ts`, `test/session/sota-session-fork.test.ts`, `specs/current/architecture/{03-control,04-extensions,07-panel}.md`
  - 桌面界面：`conversation.01-shell.css`, `composer.01-input.css`, `composer.02-mentions-toolbar.css`, `mission-create-model.tsx`, `ComposerPermissionControl.tsx`, `DropdownMenu.tsx`, `dropdown-menu.css`, `workspace.06-overflow-launcher.css`, `workspace.02-editor-shell.css`

---

## 二、共享机制横向审计（按 `AGENTS.md` §一强制执行）

本轮发现的 `DU2-01`（冷重启恢复）、`DU2-02`（链式回退）、`DU2-03`（中止级联后台子代理）、`DU2-04`（回复边界）、`DU2-05`（计费隔离）、`DU2-06`（脱敏防泄漏）、`DU-01`（专家团替换前置校验）、`DU-02/DU-03`（通道入站防线）均属共享核心机制问题，已执行全生产入口横向排查：

1. **权限续接与冷重启恢复（`DU2-01`）**：
   - 全量调用点排查：`terminalizeRecoveredIncompleteAssistant` 被 `engine/host-recovery.ts`（standalone 会话启动恢复 `reconcileInterruptedStandaloneSessions`）、`mission/process-recovery.ts`（Mission 恢复）、`application/composition.ts` 调用。
   - 根因：`interrupted-assistant-recovery.ts:199-210` 对 standalone 会话只调用了 `undecidedToolRequests`（`authority-continuations.ts:103-112`），该函数仅过滤 `(!facts.authority && !facts.retirement && !facts.start && !facts.outcome)`，**遗漏了已授权（`allowed_once` / `grant_created` / `grant_used`）但尚未进入终端结果的非嵌套续接（`continuationReady(facts) === true`）**！结果进程冷重启时，`reconcileInterruptedStandaloneSessions` 抢在 `resumeApprovedContinuations` 之前把工具分片标记为失败、把助手消息结算为 `finish: "error"`，导致 500ms 后 `resumeApprovedContinuations` 将有效审批永久判为 `stale`。
   - 同时检查 `hasUndecidedStandalonePermissionWait` 与 `reconcileInterruptedStandaloneSessions`：普通 `taskID` 与 `session.kind === "mission"` 路径有各自专属前沿恢复机制（如 `recoverInterruptedDispatchAgentsPart` 与 Mission 恢复），但 standalone 会话依赖 `resumeApprovedContinuations`。因此应在 `permission/authority-continuations.ts` 提供单源 `recoverableStandalonePermissionToolRequests`（合并“待决策”与“已授权待续接”的非嵌套工具请求），由 `interrupted-assistant-recovery.ts` 在 standalone 路径统一豁免（且仅当非显式用户取消 `options?.cancelled === undefined` 时豁免，避免阻断用户显式 Cancel/Archive 结算！），并对 `reconcileInterruptedStandaloneSessions` 中的未结算权限消息保持正确收敛。
2. **链式回退状态机（`DU2-02`）**：
   - 全量路径排查：`snapshot/checkpoint.ts` 中 `computeRewindPlan` 同时服务 `SessionRewind.preview`、`SessionRewind.rewindAndFork` 与所有多轮写入/回退/再写入场景。
   - 根因：正向合并步骤时，`if (file.resumeBefore) prior.resumed = file` 在第 1 次 rewind 记录后将 `prior.resumed` 置位，但后续步骤更新 `prior.after = file` 时未清除 `prior.resumed`，导致第 2 次 rewind 仍拿旧 `prior.resumed.beforeHash`（`c1`）对比最新磁盘（`c3`），误判为外部修改而跳过。
   - 单源修复：在 `checkpoint.ts` 正向合并循环中，只要后续非 `resumeBefore` 步骤覆盖了 `prior.after`（新编辑推进了文件状态），立即清除 `prior.resumed = undefined`；同时确保当同路径再次回退时仍以当前最新基线对比磁盘。
3. **会话中止与后台子代理级联（`DU2-03`）**：
   - 全量入口排查：`POST /session/:id/abort` → `SessionHarnessDriver` → `SessionInboxRunner.abort({ stopBackground })`（`inbox-runner.ts:407-412`）。当前仅清理 `BackgroundProcessRegistry.disposeSession` 与 `PersistentShellRegistry.disposeSession`，未取消 `managed-subagents.ts` 中归属该父会话的运行中子代理（`store.byParentID` / 持久化运行中子代理），而 `PATCH /session/:id` 归档与 `Session.Event.Deleted` 的行为需保持一致语义。
   - 单源修复：在 `runtime/managed-subagents.ts`（并经 `SubagentRuntime` 导出）提供单源 `cancelRunningManagedRunsForParent({ parentSessionID, reason, cancellation })`，遍历当前父会话（及递归子代树）下所有运行中的托管子代理并等待取消结算；在 `inbox-runner.ts` 中当 `input.stopBackground === true` 时与后台进程、持久 Shell 并行执行取消，并同步更新 `POST /session/:id/abort` OpenAPI 描述说明 `stopBackground` 同时终止后台子代理。
4. **回复边界 SQL/JS 一致性与交互产物类型（`DU2-04`）**：
   - 全仓排查：`session/reply-boundary.ts:12` 使用了错误下划线 `"interactive_artifact"`（全仓规范均为 `"interactive-artifact"`）；`:62` 的 SQLite `trim(json_extract(..., '$.text'))` 仅剔除 ASCII `0x20` 空格，忽略 `\t`/`\n`/`\r`/`\v`/`\f`，导致纯换行/制表符回复在 SQL 中被误判为有可见正文而在 JS 端落入空回复重跑循环。
   - 单源修复：修正 `"interactive-artifact"`，并将 SQLite `trim(..., char(9, 10, 11, 12, 13, 32))` 对齐 JS `.trim()`。
5. **项目级记忆整理计费与连续目标预算隔离（`DU2-05`）**：
   - 全量排查：`memory/project-memory-organizer.ts:660-694` 把全项目共享的 `project_memory` LLM 调用记到队列中首个待提取会话的 `sessionID` 上；`usage/index.ts:587-594` 按 `session_id` 汇总时未排除 `purpose = 'project_memory'`；`continuous-goal/store.ts:396-400` 的 `captureContinuousGoalUsage` 仅在无 `inheritedContinuousGoal(sessionID)` 时才跳过 `agentID === "memory"`。
   - 单源修复：三处同时加固——`project-memory-organizer.ts` 调用 LLM 时不再把项目级整理归属到单个会话的 `sessionID`（保留 `projectID` 项目归属与 `purpose: "project_memory"`）；`continuous-goal/store.ts` 在入口即无条件跳过 `agentID === "memory"` 或 `purpose === "project_memory"`；`UsageStats.forSession` 过滤 `purpose != 'project_memory'`（兼容历史遗留数据）。
6. **凭据脱敏与 Hook 反馈投影防泄漏（`DU2-06`）**：
   - 全量排查：`provider/error.ts:57-76` 的 `redactSensitiveProviderText` 缺少裸凭据前缀正则；`hooks/index.ts:482-484` 的 `appendFeedback` 直接将未脱敏 `text` 写入 `out.output` / `out.context` / `out.feedback`，而日志路径已脱敏。
   - 单源修复：在 `provider/error.ts` 单源补齐规范裸密钥模式（`sk-ant-...`, `sk-proj-...`, `sk-...`, `gh[pousr]_...`, `github_pat_...`, `AKIA...`）；在 `hooks/index.ts` 的 `appendFeedback` 投影前统一经 `ProviderError.redactSensitiveProviderText` 脱敏。
7. **专家团替换前 Skill 挂载兼容性校验（`DU-01`）**：
   - 全量入口排查：`importArchive` 已支持 `beforeReplace`，但 `updatePackage`（builtin 与 remote 两条路径）、`installPayloadPackageSource`、`repairObsoleteBundledPackages` 以及 `POST /expert-squad/update` 均未透传 `assertReplacementSkillMountsCompatible`；且 `POST /expert-squad/update` 的 409 响应未声明 `ExpertSquadReplacementSkillMountConflictError`。
   - 单源修复：把 `beforeReplace` 完整贯通 `updatePackage`、`installPayloadPackageSource`、`repairObsoleteBundledPackages` 及 `POST /expert-squad/update`（复用与 `/import-file` 完全一致的 `assertReplacementSkillMountsCompatible`），并补齐 OpenAPI 409 契约。

---

## 三、27 项确证缺陷根因与单源修复清单

### 3.1 Slice `DU`（12 项后端/协议/通道/CLI 修复）

| ID | 级别 | 目标文件 | 根因与单源修复设计 |
|---|---|---|---|
| `DU-01` | High | `squad-updates.ts`, `market-install.ts`, `import.ts` | `updatePackage` / `installPayloadPackageSource` / `repairObsoleteBundledPackages` 透传 `beforeReplace`（`assertReplacementSkillMountsCompatible`）；`POST /expert-squad/update` 409 声明 `ExpertSquadReplacementSkillMountConflictError`。 |
| `DU-02` | High | `packages/channel-runtime/src/adapters/dingtalk.ts` | 复用 `@opencorvus-ai/channel-config` `channelServiceBase` 严格校验 `http:`/`https:` URL：构造函数拒绝非法 `defaultWebhook`，入站处理器对非法 `sessionWebhook` 返回 HTTP `400` 拒绝接入。 |
| `DU-03` | High | `packages/channel-runtime/src/adapters/{msteams,googlechat}.ts` | `MSTeamsAdapter` / `GoogleChatAdapter` 复用 `isRecord` + `typeof === "string"` + `nonBlankExternalID` 拒绝数字与纯空白外部 ID；`MSTeamsAdapter.preparePost` 校验 `isRecord(data)` 避免 `null` 抛 `TypeError`；`GoogleChatAdapter` 使用 `(argumentText?.trim() || messageText?.trim() || "")` 避免空 `argumentText` 遮蔽有效 `text`。 |
| `DU-04` | High | `squad-archives.ts`, `squad-updates.ts`, `squad-route-operations.ts` | 删除手写 `assertEmptyJsonBody`，`POST /expert-squad/release-payload` 与 `POST /expert-squad/repair-bundled` 统一挂载共享 `validateEmptyOptionalJsonBody` 中间件。 |
| `DU-05` | Medium | `provider.ts`, `global-provider-routes.ts`, `mcp.ts`, `panel.ts` | 4 处 Provider OAuth `cancel`/`callback` 路由 400 补齐 `ProviderAuthOauthMissing`；2 处 MCP Discovery `import` 路由对 `McpDiscoveryTargetChangedError` 返回与 Provider Discovery 对齐的 `409`（并在 OpenAPI 声明 `409 McpDiscoveryTargetChangedError`，`400` 保留 `McpDiscoveryTargetNotFoundError`）；2 处 Panel `/knowledge/memory` 与 `/knowledge/memory/search` 补齐 `404 NotFoundError`。 |
| `DU-06` | Medium | `scheduler/recurrence.ts`, `scheduler/automation/commands.ts` | 拒绝缺少 `VALUE=DATE` 的裸 8 位 `RDATE`/`EXDATE`；拒绝既无 `Z` 又无 `TZID` 的浮动 `RDATE`/`EXDATE`；拒绝不存在的 DST 春季跳变本地时间 `DTSTART`；创建/编辑启用态定时任务时拒绝未来无任何可触发时刻（`nextRun === null`）的死规则。 |
| `DU-07` | Medium | `squad-route-contracts.ts`, `mutation-preservation.ts`, `orchestrator-artifacts.ts`, `global.ts`, `app.ts`, `global-events.ts`, `work-ledger.ts` | `MutationRecoveryQuery` 与 `GET /task/:id/build-observation/:aid/content` 查询 Schema 加 `.strict()`；`inspectExpertSquadMutationPreservation` 拒绝无 `occurrenceID` 时传 `byteOffset` 及 `byteOffset > bytes.length` 越界读（400）；`GET /global/health`、`/event`、`/global/event`、`/work-ledger/events` 挂载 `validator("query", HttpEmptyQuery)`。 |
| `DU-08` | Medium | `cli/cmd/db.ts` | 打开数据库前校验目标 DB 文件存在或精准捕获 `SQLITE_CANTOPEN`，抛出结构化 `CliInputError` 而非未捕获异常。 |
| `DU-09` | Medium | `cli/cmd/mcp.ts` | `opencorvus mcp scan --scope` 改用 `coerceOptionalSingleChoice(["global", "project"] as const, "--scope")`，拒绝重复/非法 `--scope`。 |
| `DU-10` | Medium | `cli/cmd/auth.ts` | `opencorvus auth import` 解析前执行 `findDuplicateJsonObjectKey(raw)`，重复键以结构化 `CliInputError` 拒绝而非静默覆盖。 |
| `DU-11` | Low | `provider/operations.ts`, `provider.ts`, `global-provider-routes.ts` | `discoverProviderModels` 以 `asRecord(json)` 校验响应对象防 HTTP 200 `null` 泄漏原生 `TypeError`；12 处 Provider / Global Provider 路由 `providerID` 路径参数统一使用非空白 `ProviderIDParam`。 |
| `DU-12` | Low | `engine/task-project-archive.ts`, `mission-drafts.ts`, `orchestrator-reads.ts`, `error-handler.ts`, `global-automations.ts`, `orchestrator-mutations.ts` | `ProjectArchiveUnsupportedProjectError` 升级为标准 `NamedError` 并在任务/使命归档路由统一声明与返回 `422`；`resolveIdempotentRequestID` 支持 `sourceLabel` 并在 `DELETE /global/automations/:id` 传入 `"requestID query"`；`PATCH/DELETE /goal/:goalID` 409 将不存在的 `TaskProjectMismatchError` 修正为真实抛出的 `TaskGlobalProjectBindingError`（`TaskProjectConflict` 同源）与 `GoalRevisionConflictError`。 |

### 3.2 Slice `DU-2`（10 项流式运行时/并发/恢复/回退/钩子修复）

| ID | 级别 | 目标文件 | 根因与单源修复设计 |
|---|---|---|---|
| `DU2-01` | High | `permission/authority-continuations.ts`, `session/interrupted-assistant-recovery.ts` | 单源提供 `recoverableStandalonePermissionToolRequests`（豁免待决策及已授权待续接的非嵌套独立工具调用），非显式取消恢复时不提前终结该工具与助手消息，交由 `resumeApprovedContinuations` 真实续接执行。 |
| `DU2-02` | High | `snapshot/checkpoint.ts` | 正向合并步骤推进 `prior.after` 时清除已过时的 `prior.resumed = undefined`，确保链式 `rewind → edit → rewind` 按最新磁盘与检查点状态正确还原。 |
| `DU2-03` | High | `runtime/managed-subagents.ts`, `runtime/subagent-runtime.ts`, `session/inbox-runner.ts`, `server/routes/session/lifecycle.ts` | `stopBackground: true` 中止父会话时级联取消并等待所有运行中托管子代理结算，并同步更新 OpenAPI 路由描述。 |
| `DU2-04` | High | `session/reply-boundary.ts` | 修复 `"interactive_artifact"` → `"interactive-artifact"`，SQLite `trim(..., char(9, 10, 11, 12, 13, 32))` 与 JS `.trim()` 对齐，杜绝纯空白/换行回复重试产生重复 `finish: "stop"` 消息。 |
| `DU2-05` | High | `memory/project-memory-organizer.ts`, `engine/continuous-goal/store.ts`, `usage/index.ts` | 项目级记忆整理不归属单会话 `sessionID`；`captureContinuousGoalUsage` 无条件跳过 `memory` / `project_memory`；`UsageStats.forSession` 过滤 `project_memory`。 |
| `DU2-06` | High | `provider/error.ts`, `hooks/index.ts` | 扩充 `redactSensitiveProviderText` 覆盖裸密钥前缀，并在 `hooks/index.ts` `appendFeedback` 投影进入会话结果前统一脱敏。 |
| `DU2-07` | Medium | `session/rewind.ts` | 在 `planRewind` 中核验目标之后每条含本地已完成 `write`/`edit`/`apply_patch` 工具分片的消息是否确实拥有对应检查点（或 Git `patch` 覆盖）；缺失时标记 `completeness: "partial"` 并将缺失路径暴露到 `uncheckpointedFiles`，不再谎报 `complete`。 |
| `DU2-08` | Medium | `shell/output.ts`, `tool/bash.ts`, `tool/bash-pty.ts`, `tool/bash-persistent.ts`, `tool/truncation.ts`, `tool/tool.ts` | 在严格遵守 `07-panel.md` 完整落盘 `{ stdout, stderr }` JSON 回执契约的前提下：按 `stdout`/`stderr` 真实逻辑行数强制执行 `Truncate.MAX_LINES = 2000`（终结 3,000 短行绕过），并在触发截断时通过单源 `summarize` 生成格式合法、按完整行对齐的 `{ stdout, stderr }` JSON 尾部预览 + `<bash_metadata>` + 清晰恢复提示（杜绝截断出半截破损 JSON）。 |
| `DU2-09` | Medium | `session/processor-stream-attempt.ts` | Phase-1 实时流重复冲突 `toolCallId` 映射为结构化 `Message.APIError`（`code: "duplicate_tool_call_id"`）而非泄露内部 Part ID 的 `HostProcessingFaultError` → `UnknownError`，并丢弃未进入 Phase-2 执行的暂存调用避免落盘虚假失败工具分片。 |
| `DU2-10` | Low | `session/fork-session.ts` | 遵守 `03-control.md:762` 与 `04-extensions.md:1382`：仅对本地未完成助手消息（`copySources === undefined && time.completed === undefined`）在 `throughMessageID` 边界返回 `409 IncompleteSessionForkError`，允许对已继承历史快照副本（`copySources !== undefined`）执行 `throughMessageID` 分叉，消除“请等待永不运行的副本完成”的矛盾。 |

### 3.3 Slice `DV`（5 项零 i18n JSON 变更的桌面界面修复）

| ID | 优先级 | 目标文件 | 根因与单源修复设计 |
|---|---|---|---|
| `DV-01` | P1 | `packages/overlay/src/styles/surfaces/conversation.01-shell.css`, `packages/overlay/src/styles/surfaces/composer.01-input.css` | Home 页 `#solidChatComposer` 与 `#solidChatComposer > .chat-composer-stack` 处于非定高网格行，继承 `max-block-size: min(62%, ...)` / `100%` 将 `.chat-attachments` 压成 `0px`；在 Home 容器上重置 `max-block-size: none` 并保障 `.chat-attachments` 最小可见高度。 |
| `DV-02` | P1 | `packages/overlay/src/components/mission-create-model.tsx` | 异步默认项目水合写入 `projectDirectory` 时，若弹窗仍处于未编辑态（pristine），同步更新 `initialProjectDirectory`，消除未输入状态下 `Escape`/`Cancel` 误弹未保存提示。 |
| `DV-03` | P1 | `packages/overlay/src/components/ComposerPermissionControl.tsx`, `packages/overlay/src/ui/DropdownMenu.tsx`, `packages/overlay/src/styles/primitives/dropdown-menu.css`, `packages/overlay/src/styles/surfaces/composer.02-mentions-toolbar.css` | 为 `DropdownMenu` 与 `ComposerPermissionControl` 接入顶栏安全边距 `overflowPadding`（尊重 `--titlebar-height` + 留白）及安全 `max-height` 计算，移除 `.composer-attachment-menu` 冗余 `position: fixed`，并在 `.oc-menu` 发生滚动时展示克制细滚动条，使 `1280×720 @ 110%/125%` 下顶部不撞标题栏、底部 `Approvals & history...` / `审批与历史...` 完整可见或平滑可达。 |
| `DV-04` | P2 | `packages/overlay/src/styles/surfaces/workspace.06-overflow-launcher.css` | 将 `.right-dock-empty__grid` 固定 3 列替换为 `--ui-scale` 感知的 `repeat(auto-fit, minmax(min(100%, calc(116px * var(--ui-scale))), 1fr))`，并为 `.right-dock-empty__shortcut` 增加防溢出保护，消除 `125%` 缩放窄停靠栏裁切 `Ctrl+Shift+E`/`Ctrl+Shift+F`。 |
| `DV-05` | P2 | `packages/overlay/src/styles/surfaces/workspace.02-editor-shell.css` | 解除 `@container file-editor-pane (max-height: 460px)` 仅限 `[data-md-split="true"]` 的门控，推广到所有矮分屏文件编辑器，并在 `max-height: 360px` 收起辅助 `.file-editor-meta`，使默认 Markdown Preview/Source 在垂直分屏下保持充裕正文阅读高度。 |

---

## 四、验证计划

1. **聚焦正向单测与契约测试**：
   - 新增 `packages/opencorvus/test/harness-slices-du-du2-remediation.test.ts` 与 `packages/channel-runtime/test/du-channel-remediation.test.ts`，验证 `DU-01`..`DU-12` 与 `DU2-01`..`DU2-10` 全部正向行为与错误契约。
   - 重跑直接相关既有测试：`shell-output.test.ts`, `shell-command-result.test.ts`, `harness-round15-bi-bj-bk-remediation.test.ts`, `sota-session-fork.test.ts`, `scheduler-recurrence-contract.test.ts`, `mcp-discovery.test.ts`, `project-archive-read.test.ts`, `permission-message-settlement.test.ts`。
2. **静态与跨包校验**：
   - `bun run --cwd packages/channel-runtime typecheck`
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run --cwd packages/opencorvus check:module-topology`
   - `bun run --cwd packages/opencorvus check:database-migrations`
   - `bun run --cwd packages/opencorvus check:control-lease-owners`
   - OpenAPI / JS SDK / 双语 API 文档同步：`packages/sdk/js` build & typecheck、`docs:api`、`api:routes-check`、`docs:check`、`check:architecture-index`
   - Overlay：`typecheck`、`check:i18n`、`check:css-tokens`、`build:vite`
3. **隔离端口 `18907` (+ `18908` Mock) 实机端到端与可见 GUI Chromium 视觉复核**：
   - 真机运行后端/流式/冷重启权限恢复/链式回退/中止后台子代理/Hook 脱敏/CLI 诊断场景。
   - Node.js Playwright 启动可见 GUI Chromium（`headless: false`, `deviceScaleFactor: 1`, `waitUntil: "domcontentloaded"`），在 `en-US dark` 与 `zh-CN light`（`1280×720 @ 125% / 110%`）逐一验证 `DV-01`..`DV-05`，全部截图由主代理高分辨率逐张人工审图，`pageerror = 0`。

---

## 五、实施与实机复验回填

### 5.1 聚焦正向测试与静态校验结果

1. **Channel Runtime（`DU-02`, `DU-03`）**：
   - 新增正向契约测试 `packages/channel-runtime/test/du-channel-remediation.test.ts`。
   - `bun run --cwd packages/channel-runtime typecheck`：**0 errors**。
   - `bun test --cwd packages/channel-runtime test/du-channel-remediation.test.ts test/mainstream-adapters.test.ts test/round24-adapters-resilience.test.ts`：**36 pass, 0 fail（170 expect() calls）**。
2. **OpenCorvus 后端 / 运行时 / 调度 / CLI（`DU-01`, `DU-04`..`DU-12`, `DU2-01`..`DU2-10`）**：
   - 新增正向契约测试 `packages/opencorvus/test/harness-slices-du-du2-remediation.test.ts`：**5 pass, 0 fail（44 expect() calls）**。
   - 既有直接相关回归测试：`scheduler-recurrence-contract.test.ts`（**14/14 pass**）、`shell-output.test.ts`（**5/5 pass**）、`mcp-discovery.test.ts`（**3/3 pass**）、`permission-message-settlement.test.ts`（**14/14 pass**）。
   - `bun run --cwd packages/opencorvus typecheck`：**0 errors**。
   - `bun run --cwd packages/opencorvus check:module-topology`：**PASS（2165 modules, 13002 edges, 0 cycles）**。
   - `bun run check:database-migrations`：**PASS（OCV2 v42, 42 steps replayed）**。
   - `bun run check:control-lease-owners`：**PASS（21 owners, 23 acquire sites）**。
3. **OpenAPI / JS SDK / 双语 API 文档 / 架构索引**：
   - `packages/sdk/js` build & typecheck：**PASS（0 errors）**。
   - `bun run docs:api` / `bun run api:routes-check` / `bun run docs:check`：**PASS（487 ops, 29 groups；7 rules, 73 files, 14 streams）**。
   - `bun run check:architecture-index`：**PASS**。
4. **Overlay 桌面界面（`DV-01`..`DV-05`，零 i18n JSON 修改）**：
   - `packages/overlay` `typecheck`（**0 errors**）、`check:i18n`（**PASS**）、`check:css-tokens`（**0 violations**）、`build:vite`（**BUILT CLEANLY**）。
   - 实机视觉复核过程中进一步发现并根治 `DV-05` CSS 层叠冲突：`workspace.03a-editor-preview.css` 与 `components/DocumentTools.css` 晚于 `workspace.02-editor-shell.css` 加载、以同权重（`0,1,0`）覆写了矮分屏 `.file-editor-text-toolbar` 与 `.markdown-stats` 规则；将 `@container file-editor-pane` 紧凑规则统一收敛至 `.file-editor-pane` 后代选择器（`0,2,0`）并重建 `dist-vite` 后，垂直分屏 Markdown Preview 可读区由 `~15px`（初修 `66px`）提升至 **`140px`（占比 55%）**。

### 5.2 隔离端口 `18907`（+ Mock `18908`）全链路实机复核回执

- **后端 / CLI / HTTP / 流式运行时（21/21 PASS）**：
  - `DU-08-CLI-DB`：缺库返回结构化 `CliInputError`（含 `SQLITE_CANTOPEN`，无 `Unexpected error`）。
  - `DU-09-CLI-MCP-SCOPE`：重复 `--scope` 明确拒绝（`--scope may only be specified once`，无 `ZodError`）。
  - `DU-10-CLI-AUTH-DUP`：重复 JSON 键拒绝（`duplicate object key "openai"`）。
  - `SERVER-18907-HEALTH` + `MOCK-PROVIDERS-PROJECTED`（`["mockchat","mockresp"]` 已投影确认）。
  - `DU-04`：`/expert-squad/release-payload` 与 `/expert-squad/repair-bundled` 非 JSON / 非空请求体均返回 `400`。
  - `DU-07`：`/global/health`、`/event`、`/global/event`、`/work-ledger/events` 未知 query 与 `/expert-squad/mutation-recovery` 未知 query / 无 `occurrenceID` 传 `byteOffset` 全部返回 `400`。
  - `DU-06-DEAD-AUTO`：未来无触发时刻的启用态规则返回 `400`。
  - `DU-11`：HTTP 200 `null` 模型发现返回结构化 `{ ok: false, error: "...must contain a data array." }`，空白 `providerID` 返回 `400`。
  - `DU-12-ARCHIVE-NAMED-ERROR`：非 Git 使命归档返回 `422 ProjectArchiveUnsupportedProjectError`。
  - `DU2-06-LIVE-HOOK-REDACT`：真实 `PostToolUse` 钩子输出 `sk-proj-...` 投影入 `<hook-feedback>` 时已脱敏为 `POST_FB_TOKEN <redacted>`。
  - `DU2-08-LIVE-BASH-3000-LINES`：真实 3,000 行 `bash` 输出触发截断（`truncated=true`）并保留可解析 `{ stdout, stderr }` JSON 尾部预览（以 `L3000\n` 结尾）与完整落盘路径。
  - `DU2-09-LIVE-DUP-TOOLCALLID`：Responses API 流冲突重复 `call_id` 返回 `502 APIError`（`code: "duplicate_tool_call_id"`）且数据库落盘工具分片为 `0`。
  - `DU2-03-LIVE-STOP-BG-SUBAGENT`：`POST /session/:id/abort { stopBackground: true }` 立即终止运行中后台子代理（`activeSubagentStreams: 1 -> 0`, `subagentAbortedCount: 0 -> 1`）。
- **可见 GUI Chromium（Node.js Playwright `headless: false`, `deviceScaleFactor: 1`, `1280×720 @ 125%`, `pageerror = 0`）14 张高分辨率复验截图人工审图全部通过**：
  - `DV-01`（`v-dv01-en-dark.png`, `v-dv01-zh-light.png`）：Home 附件区高度 `98px`（4/4 芯片完整可见，首击 `[data-ui="chat-attachment-remove"]` 稳定移除至 `3` 项，无指针拦截）。
  - `DV-02`（`v-dv02-en-dark-{open,closed}.png`, `v-dv02-zh-light-{open,closed}.png`）：延迟 `/work-ledger` & `/project` 异步水合默认项目后，未编辑态首次 `Escape` 立即关闭弹窗且无误报 `"Unsaved input"` / `"未保存"`。
  - `DV-03`（`v-dv03-en-dark-{top,bottom}.png`, `v-dv03-zh-light-{top,bottom}.png`）：权限菜单顶部 `68–69px >= titlebarBottom(45px)`（零标题栏重叠）、`scrollbarWidth="thin"`、`Approvals & history…` / `批准与记录…` 完整可见于视口内（`359/367px` 与 `383/391px`）。
  - `DV-04`（`v-dv04-en-dark.png`, `v-dv04-zh-light.png`）：`360px` 窄停靠栏在 `125%` 缩放下自动折为双列（`161.25px × 2`），`Ctrl+Shift+E` / `Ctrl+Shift+F` `clippedCount = 0`。
  - `DV-05`（`v-dv05-en-dark.png`, `v-dv05-zh-light.png`）：垂直分屏默认 Markdown Preview 工具栏单行紧凑展示、统计底栏自动收起，文档预览视口高度 `140px`（正文标题与段落清晰可读）。
- **环境卫生回执**：`PORT_18907_LISTENERS=0`、`PORT_18908_LISTENERS=0`、`TMP_EXISTS=False`、`AUTH_FILES=0`。
