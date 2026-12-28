# OpenCorvus Harness 深度实机审计（Worktree Unmerged Guard & 400 OpenAPI Parity / Default-Only Terminal Config / QuickNote Optimistic Revision OCV2 v41 / First-Import Space Byte Size / Strict Project PATCH OpenAPI / Uniform RSI Read Scope / Lossless DB TSV / Independent Background Subagent Lease & Crash-Recovered Durable Wake / Fail-Closed Malformed Hook JSON / Rejected Compaction Context Accounting / Interrupted Tool-Input Copy / Squad Configuration Reload Focus / Provider Discovery Activation Focus / Provider Model Removal Focus，Slices DC–DD + DC-2）源码优化与实机复验方案

## Recall（实施前基线与约束核对）

- **用户原始要求**：
  `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **本轮切片与端口隔离**：
  - 审计基线提交：`096643f34`（外部并行 Wave 177 推进当前主线 `HEAD` 至 `8dc08e9cd`；所有修复均在最新主线上零冲突合入）
  - 审计范围：三路只读 Astra（`gpt-6.3-astra`，`xhigh`）并行实机审计：
    - **Slice `DC`**（端口 `18781`–`18782`）：API（Application Programming Interface，应用程序编程接口）/ CLI（Command-Line Interface，命令行界面）/ Worktree（工作树）/ Terminal（终端）/ QuickNote（便签）/ Artifact Space（产物空间）/ Project PATCH / RSI（Recursive Self-Improvement，递归自进化）/ DB TSV（Tab-Separated Values，制表符分隔值）契约与生命周期审计（462 次 HTTP 交互覆盖 112 个操作、68 次 CLI 运行、5 次 ACP 请求、3 条 PTY 流、SQLite 检查、冷重启）。
    - **Slice `DC-2`**（端口 `18783`–`18784`）：真实流式 SSE（Server-Sent Events，服务端推送事件）提供方下的后台子代理租约、崩溃恢复唤醒、Fail-Closed 钩子、压缩上下文计量与中断工具输入恢复审计（239 次本地流式 SSE 请求、530 次 HTTP 交互、46 份 SQLite 快照、`taskkill /F` 强杀冷恢复）。
    - **Slice `DD`**（端口 `18785`–`18786`）：桌面端构建后 Web UI（User Interface，用户界面）可见有头 Chromium 实机交互与视觉审计（6 组语言×主题×缩放矩阵，139 张完整视口截图，`pageerror = 0`）。
  - 实机复验独占端口：**`18787`**（服务最新干净 `HEAD` 构建的 `dist-vite-18787`，验证后彻底清场并核实 `PORT_18787_LISTENERS=0`）。
- **已读资料与证据**：
  - 三份只读 Astra 实机审计报告：`report-dc.md`（8 项确证，含 1 High / 4 Medium / 3 Low）、`report-dc2.md`（5 项确证，含 1 High / 3 Medium / 1 Low）、`report-dd.md`（7 项确证，含 2 P1 / 5 P2）。
  - 全部 10 张 Slice `DD` 主缺陷截图高分辨率（`MediaResolution: "high"`）人工视觉复核（`25-terminal-default.png`、`109-en125-closed.png`、`109-en125-open.png`、`63-en110-exit.png`、`26-csv-tab.png`、`94-reload-tab.png`、`115-use-focus.png`、`116-use-blur.png`、`119-remove.png`、`120-removed.png`）。
  - 全仓源码与迁移机制核查：`worktree/{contracts,removal-preflight,removal,reclaim,project-api}.ts`、`server/routes/{project,rsi}.ts`、`server/error-handler.ts`、`system-terminal/profile.ts`、`config/{project,candidate-validation}.ts`、`quicknote/{quicknote.sql,service,routes}.ts`、`storage/{ddl,migrations/index,migrations/usage-attribution-dimensions-v35,migrations/peer-change-retirement-v40}.ts`、`script/check/database-migrations.ts`、`storage/attachment-store.ts`、`session/{index,message-bundle,message-row-writers,message,context-composition,processor-provider-step,subagent-worktree-inspection,background-wakeup,permission-continuation}.ts`、`artifact-space/session-projection.ts`、`project/{project,project-contracts,independent-project-execution}.ts`、`rsi/gateway-daemon.ts`、`cli/cmd/db.ts`、`tool/delegate-agent.ts`、`runtime/managed-subagents.ts`、`hooks/index.ts`、`overlay/src/components/settings/{expert-squad/ConfigurationEditor.tsx,expert-squad/actions.ts,providers/views.tsx,providers/ProviderEditor.tsx}`。
- **硬约束（`AGENTS.md`）**：
  - 单一事实来源，零 fallback（后备路径）/ 兼容层 / 双读写 / 影子状态。
  - SQLite 结构演进必须通过版本化自动迁移（OCV2 v41）并保留既有用户数据，必须通过 `bun run check:database-migrations`。
  - 仅编写聚焦正向契约测试（禁止负向断言核心测试、禁止任何 UI 自动化测试）。
  - UI 复验必须在 Windows 上以 Node.js Playwright 启动可见 GUI（Graphical User Interface，图形用户界面）Chromium（`headless: false`, `deviceScaleFactor: 1`, `--force-device-scale-factor=1`）访问构建后 `/ui/`，并对每张验收截图进行 `MediaResolution: "high"` 人工视觉复核。
  - 严格保护工作区中并行任务（Wave 178 等）的未提交改动；精确路径提交，严禁 `git reset`/`git clean`/`git rebase`/`--force`/`--no-verify`；提交后合并远端并自动 `git push origin main` 通过完整 `.husky/pre-push`。
  - 零凭据落盘（`AUTH_FILES=0`），零残留进程与端口（`PORT_18787_LISTENERS=0`）。
- **核心验收指标**：
  - 全部 16 项 `[CLEAN]` 零冲突确证缺陷（`DC-01`..`DC-08`, `DC2-01`..`DC2-05`, `DD-05`..`DD-07`）实现单源根治；Step 6 前复核 `git status --short`，若 sibling Wave 178 已清理 `inspector.06-terminal.css` / `FileEditorPane.draft-actions.ts`，同步纳管验证/修复剩余项，否则明确保持零冲突延期。
  - `packages/opencorvus/test/harness-slices-dc-dc2-remediation.test.ts` 与 `packages/overlay/test/harness-slice-dd-contracts.test.ts` 及受触及子系统回归测试全绿；`check:database-migrations`、`typecheck`、`check:module-topology`、`check:i18n`、`api:routes-check`、`docs:check`、`packages/sdk/js typecheck`、`build:vite` 全绿。
  - 端口 `18787` 干净 `HEAD` 实机 HTTP/CLI 复验 + 可见 Chromium 双语明暗高分辨率视觉复核全绿。

---

## 一、20 项确证缺陷全仓碰撞分级与总表

| 编号 | 严重度 | 维度 | 现象摘要 | 碰撞分级 | 目标改动面 |
| --- | --- | --- | --- | --- | --- |
| `DC-01` | High | 破碎感 | `POST /project/worktree/remove` 校验脏文件后直接删除未合入分支提交，未复用 `reclaim.ts` 的 `git merge-base --is-ancestor` 保护 | `[CLEAN]` | `worktree/{contracts,removal-preflight,removal,reclaim,project-api}.ts`, `server/{routes/project,error-handler}.ts` |
| `DC-02` | Medium | 矛盾感 | 仅配置 `terminal.default_profile_id` 省略 `profiles` 时跳过默认配置注入并触发 `Terminal profiles are not configured`，且 `config validate` 未拦截无效默认值 | `[CLEAN]` | `system-terminal/profile.ts`, `config/{project,candidate-validation}.ts` |
| `DC-03` | Medium | 历史债 | QuickNote 缺少乐观并发版本列与校验，`PATCH /api/v1/notes/:id` 拒绝 `expectedRevision` 且后写静默覆盖 | `[CLEAN]` | `quicknote/{quicknote.sql,service,routes}.ts`, `storage/{ddl,migrations/quick-note-revision-v41,migrations/index}.ts`, `server/error-handler.ts` |
| `DC-04` | Medium | 矛盾感 | 首次导入会话时 `writeMessageContent` 早于附件 sidecar `publish()` 执行，导致 Artifact Space 条目 `byte_size` 恒为 `null` | `[CLEAN]` | `storage/attachment-store.ts`, `session/{index,message-bundle,message-row-writers}.ts`, `artifact-space/session-projection.ts` |
| `DC-05` | Medium | 矛盾感 | `POST /project/worktree/remove` 的 OpenAPI 400 响应缺少 `WorktreeRemoveFailedError`（与 `GET /project/current/worktrees` 脱节） | `[CLEAN]` | `server/routes/project.ts` |
| `DC-06` | Low | 矛盾感 | `PATCH /project/:projectID` OpenAPI 接受空白 `name` 与嵌套空对象（如 `{"name":"Birch","icon":{}}`）而运行时 400 拒收 | `[CLEAN]` | `project/{project,project-contracts}.ts` |
| `DC-07` | Low | 历史债 | RSI 读端点对省略 `scope` 但提供 `projectID` 的处理分裂：`/logs`/`/conversations` 推断项目、`/generations`/`/generation/diff` 400、`/overview` 静默返回全局 | `[CLEAN]` | `server/routes/rsi.ts`, `rsi/gateway-daemon.ts` |
| `DC-08` | Low | 历史债 | `oc db --format tsv` 在 0 行时丢失列头，且将 `NULL` 压成空串、将 `BLOB` 变成逗号数字串，与文本不可区分 | `[CLEAN]` | `cli/cmd/db.ts` |
| `DC2-01` | High | 矛盾感 | `background=true` 共享工作区子代理继承父 HTTP 正在关闭的 `ProjectInstanceContext` 租约，导致 `subagent-history` 永久停留在 `error` 且无法自动唤醒父会话 | `[CLEAN]` | `tool/delegate-agent.ts`, `runtime/managed-subagents.ts` |
| `DC2-02` | Medium | 破碎感 | 后台子代理在权限等待期经历进程强杀与冷重启恢复后，因缺少持久化委托唤醒元数据与统一终态对账入口，子代理完成后父会话不再被唤醒 | `[CLEAN]` | `session/{subagent-worktree-inspection,background-wakeup,permission-continuation}.ts`, `tool/delegate-agent.ts`, `runtime/managed-subagents.ts` |
| `DC2-03` | Medium | 矛盾感 | 结构化 JSON 钩子输出格式损坏（非截断、以 `{` 开头但解析失败）时静默降级为普通文本并绕过 `fail_closed: true` 阻断 | `[CLEAN]` | `hooks/index.ts` |
| `DC2-04` | Medium | 矛盾感 | 被拒压缩尝试正文已在模型提示构筑中剔除，但 `/context` 计量仍将其全部字符计入 `assistantText` 与 `activeAssistantSteps` | `[CLEAN]` | `session/{compaction-handoff,message,context-composition}.ts` |
| `DC2-05` | Low | 历史债 | 中断的工具输入重置提示把纯错误态工具部件也文案写成 `preserving completed tool results` | `[CLEAN]` | `session/processor-provider-step.ts` |
| `DD-01` | P1 | 破碎感 | 终端查找栏在常规窄面板宽度下输入框塌缩至 0px、`Clear` 压盖 `Match case` | `[CLEAN]`（Wave 178 提交释放后纳管根治） | `packages/overlay/src/styles/surfaces/inspector.06-terminal.css` |
| `DD-02` | P1 | 破碎感 | CSV 冲突横幅在 125% 缩放下完全遮挡数据行，展开 Details 后表格塌缩至 0px | `[CONCURRENT_RESOLVED_VERIFIED]` | 已由 `2fbfe5975` 修复并在端口 `18787` 实机高分辨率复验确认 |
| `DD-03` | P2 | 破碎感 | 终端 `Exited (0)` 徽章在 110% 下直接叠压 `+` 与 Split 图标 | `[CLEAN]`（Wave 178 提交释放后纳管根治） | `packages/overlay/src/styles/surfaces/inspector.06-terminal.css` |
| `DD-04` | P2 | 历史债 | CSV 冲突点 Revert 后焦点跌落 `BODY`，后续 Tab 跳至左上角侧边栏开关 | `[CLEAN]`（Wave 178 提交释放后纳管根治） | `packages/overlay/src/components/FileEditorPane.{preview-navigation,draft-actions}.ts` |
| `DD-05` | P2 | 历史债 | 已安装专家团 Configuration 点 Reload -> Discard 后因按钮同步禁用导致对话框无法还焦，焦点跌落 `BODY` | `[CLEAN]` | `packages/overlay/src/components/settings/expert-squad/{ConfigurationEditor.tsx,actions.ts}` |
| `DD-06` | P2 | 矛盾感 | Providers 本地环境发现行激活 `Use <model>` 后原按钮仍可见但焦点丢失至 `BODY` | `[CLEAN]` | `packages/overlay/src/components/settings/providers/views.tsx` |
| `DD-07` | P2 | 历史债 | Providers 新增表单移除未保存模型行后，焦点随移除按钮销毁跌落 `BODY` | `[CLEAN]` | `packages/overlay/src/components/settings/providers/ProviderEditor.tsx` |

---

## 二、横向根因审计（调度 / 租约 / 唤醒 / 恢复共享机制）

按 `AGENTS.md` 第一节硬约束，对 `DC2-01` 与 `DC2-02` 涉及的子代理生命周期、项目执行租约、进程重启恢复与父会话唤醒链路执行全仓横向审计，确认两条共享机制缺陷：

1. **后台委托未拥有独立 `ProjectInstanceContext` 租约（`DC2-01` 根因）**：
   - 生产入口覆盖：`tool/delegate-agent.ts`（shared workspace + worktree、foreground + background）、`runtime/managed-subagents.ts`（`publishUnclaimedSettlement` / `snapshotsOf`）、`project/independent-project-execution.ts`（`runWithInitializedIndependentProject`）。
   - 触发路径：共享工作区 `background=true` 子代理传入 `withExecutionContext: undefined`，直接继承父 HTTP 请求的 `ProjectInstanceContext` 租约。当父请求先于子代理结束时，该租约进入 `closing` 状态，导致子代理完成阶段任何读取项目状态或发布事件的操作抛出租约关闭异常，并将内存 `ManagedSubagentEntry` 句柄覆写为 `status: "error"`。同时 `runtime/managed-subagents.ts:snapshotsOf` 直接调用 `ProjectInstanceContext.use().project.id`，在游离微任务内二次抛错导致自动唤醒静默失败。
   - 单源根治：所有 `background=true` 子代理（无论共享工作区还是独立工作树）统一通过 `runWithInitializedIndependentProject({ directory: childDirectory, fn })` 持有独立初始化的项目执行租约；`snapshotsOf` 直接读取句柄已持久化的 `entry.handle.session.projectID`，不再依赖调用栈的同步 `ProjectInstanceContext.use()`。
2. **后台子代理唤醒仅依赖内存注册表，崩溃冷恢复后失联（`DC2-02` 根因）**：
   - 生产入口覆盖：`tool/delegate-agent.ts` 委托元数据落盘、`session/permission-continuation.ts` 权限回复后恢复循环、`session/background-wakeup.ts` 确定性 `SessionInbox` 入队、`runtime/managed-subagents.ts` 内存终态观察器。
   - 触发路径：进程被 `taskkill /F` 强杀重启后，`runtime/managed-subagents.ts` 内存表为空。权限回复通过 `permission-continuation.ts` 恢复子会话执行直至落盘终态，但因无内存观察器监听且子会话 `metadata.delegation` 未记录 `background: true` / `parentDirectory`，父会话永不被唤醒。
   - 单源根治：在 `SessionLocalDelegationMetadata` 中持久化 `background?: boolean` 与 `parentDirectory?: string`；在 `session/background-wakeup.ts` 提供唯一持久化终态唤醒对账函数 `reconcileSubagentSettlement({ childSessionID, directory })`，读取 SQLite 中子会话持久化委托元数据与 `readPersistedManagedRuns` 终态，并用同一确定性幂等键 `subagent-settled:${childSessionID}:${finalMessageID}` 调用 `notifySubagentSettled`。由 `permission-continuation.ts` 在子会话（`session.parentID` 非空）完成恢复循环后直接调用该函数，确保内存正常路径与崩溃冷恢复路径共享同一幂等唤醒契约（至多一次唤醒，且被显式 `wait` 消费后不重复触发）。

---

## 三、分项单源源码优化设计

### 1. Slice `DC`（8 项 `[CLEAN]`）
- **`DC-01` + `DC-05`（Worktree 未合入提交保护 + OpenAPI 400 契约统一）**：
  - 抽取单一分支合入检查函数 `inspectWorktreeBranchAncestry`（封装 `git merge-base --is-ancestor <head> <primaryHead>`），供 `worktree/reclaim.ts` 与 `worktree/removal-preflight.ts` / `worktree/removal.ts` 共同调用。
  - 新增 `WorktreeUnmergedError`（`409` in `server/error-handler.ts`，显式声明在 `POST /project/worktree/remove` 409 OpenAPI 响应中），载荷含 `{ directory, branch, commit, primaryBranch, forceUnmergedDigest, message }`；`Worktree.RemoveInput` 增加可选 `forceUnmergedDigest`（64 位十六进制 SHA-256，绑定 `occurrenceID + branch + commit`）。
  - 在任何目录与分支删除之前执行合入校验：若目标分支含未合入主分支的提交且未提供匹配 `forceUnmergedDigest`，拒绝并返回 `409 WorktreeUnmergedError`，完整保留目录与 `refs/heads/<branch>`；已合入主分支的干净工作树保持原有 `200` 删除路径。
  - 抽取 `server/routes/project.ts` 共享 400 响应声明，使 `POST /project/worktree/remove` 与 `GET /project/current/worktrees` 共用含 `DirectoryRequiredError`、`WorktreeRemoveFailedError` 的 OpenAPI 400 联合体。
- **`DC-02`（Terminal 默认配置单一解析与候选校验）**：
  - 在 `system-terminal/profile.ts` 导出单一解析函数 `resolveEffectiveTerminalConfig(configured?: Config.Terminal)`：当 `configured` 仅指定 `default_profile_id` 而省略 `profiles`（或 `profiles` 为空映射）时，将其合并在 `setupDefaultTerminalProfiles()?.profiles` 之上，并校验 `default_profile_id` 存在于最终 `profiles` 集合中。
  - `config/project.ts`、`system-terminal/profile.ts`（`declaredRegistry`）与 `config/candidate-validation.ts` 全部经由该单一解析器验证与求值，从而既保留默认终端注册表又在保存前拦截无效 `default_profile_id`。
- **`DC-03`（QuickNote 乐观并发版本与 OCV2 v41 迁移）**：
  - `QuickNoteTable` 新增 `revision: integer().notNull().default(1)`，加入 `storage/ddl.ts` 的 `incrementalColumns` 并新增 `storage/migrations/quick-note-revision-v41.ts` 与 `DATABASE_MIGRATIONS` v41 迁移条目（原地保留全部存量便签，`revision = 1`）。
  - `QuickNoteItem` 与创建结果返回 `revision`；`PATCH /api/v1/notes/:noteID`（请求体）及 `DELETE /api/v1/notes/:noteID`（可选查询参数 `expectedRevision`）支持乐观并发版本校验；在 `immediateTransaction` 中执行原子 `revision = revision + 1` 更新，版本不匹配抛出 `QuickNoteRevisionConflictError`（映射 HTTP `409` 并声明于 `quicknote/routes.ts` OpenAPI）。
- **`DC-04`（首次导入 Artifact Space 已知附件字节数）**：
  - 在 `session/index.ts` 导入流程中收集已校验快照附件的 `{ size, sha }` 映射（键为规范附件 URL），沿 `bundle.writeMessageContent` -> `message-row-writers.ts` -> `artifact-space/session-projection.ts`（`fileIdentity`）单源透传，在不打破 sidecar 原子发布顺序的前提下于首次导入即精确写入 `byte_size`。
- **`DC-06`（Project PATCH OpenAPI 严格非空嵌套与非空白名称对齐）**：
  - `project/project-contracts.ts` / `project/project.ts` 中 `NameSchema` 使用 `z.string().min(1).regex(/\S/, ...).trim()`，使 JSON Schema 与运行时同时拒收纯空白名称；`UpdateBody` 对嵌套 `icon` 与 `commands` 分别附带独立非空约束，使 `{"name":"Birch","icon":{}}` 与 `{}` 在 OpenAPI 与运行时行为完全一致。
- **`DC-07`（RSI 读端点统一作用域解析）**：
  - 在 `server/routes/rsi.ts` 新增唯一 `resolveRsiReadScope(query)`：显式提供 `scope` 时严格执行（`scope=global` 同时带 `projectID` 返回 `400 invalid_request`）；省略 `scope` 时，若提供 `projectID` 或 `directory` 则推断为 `"project"`，否则为 `"global"`。统一应用于 `/overview`、`/generations`、`/generation/diff`、`/asset`、`/logs`、`/conversations`，移除 `/generations` 与 `/generation/diff` 查询模型中抢占推断的 `.default("global")`，并将推断后的 `scope` 传入 `GatewayRsiDaemon.overview(...)`。
- **`DC-08`（`oc db --format tsv` 无损编码与空结果列头）**：
  - 在 `cli/cmd/db.ts` 中：当存在查询列（`columns.length > 0`）时即便 0 行也输出首行列头；`escapeDbTsvCell` 将 `null`/`undefined` 编码为 `\N`，将 `Uint8Array`/`Buffer` 编码为 `\x<hex>`，并对文本执行反斜杠/制表符/回车/换行转义，保证 `NULL`、`""`、`"\N"` 与 `BLOB` 严格无歧义区分。

### 2. Slice `DC-2`（5 项 `[CLEAN]`）
- **`DC2-01` & `DC2-02`**：按第二节横向根因方案统一落地独立项目租约与持久化崩溃恢复唤醒对账。
- **`DC2-03`（Fail-Closed 结构化钩子损坏 JSON 统一处理）**：
  - `hooks/index.ts` 中 `parseJsonHookDecision` 对所有以 `{` 开头但 `JSON.parse` 失败的 stdout（无论是否截断）返回结构化失败标记 `{ malformedJsonFailure: "truncated" | "invalid_json" }`；`dispatchPluginLifecycle` 统一记录受限告警（不泄露原始 stdout），在 `entry.fail_closed` 为真时调用 `handleHookBlock` 阻断写入；非 `{` 开头的纯文本钩子行为保持不变。
- **`DC2-04`（被拒压缩消息从 `/context` 计量剔除）**：
  - 抽取单一判定函数 `CompactionHandoff.isRejectedAttemptMessage(info)`，由 `session/message.ts` 与 `session/context-composition.ts` 共享；`context-composition.ts` 遇到被拒压缩消息时仅保留其紧凑诊断标签，跳过正文部件并不递增 `activeAssistantSteps`。
- **`DC2-05`（中断工具输入重置文案准确化）**：
  - `session/processor-provider-step.ts` 区分是否存在 `status === "completed"` 的持久化工具部件：仅在存在已完成工具结果时输出 `preserving completed tool results and continuing after ...`，全为错误态时输出 `retaining interrupted tool error and continuing after ...`。

### 3. Slice `DD`（3 项 `[CLEAN]` + 4 项条件门控）
- **`DD-05`（专家团配置 Reload -> Discard 焦点恢复）**：
  - `settings/expert-squad/actions.ts` 中 `openConfiguration` 返回 `Promise<boolean>`；`ConfigurationEditor.tsx` 抽取共享焦后恢复辅助函数供 `handleSave` 与 `handleReload` 共用，当 Reload 触发前焦点位于按钮且加载完成后焦点跌落至 `BODY`/失连时，自动恢复焦点到已重新启用的 Reload 按钮（用户主动移焦时不抢焦）。
- **`DD-06`（Providers 本地环境发现行操作保焦）**：
  - `settings/providers/views.tsx` 抽取统一 `runDiscoveryRowAction`，在触发前记录焦点是否在当前按钮，待异步操作和列表刷新完成后若焦点跌落 `BODY`/失连，精准还焦至该 `providerID` 刷新后的可用操作按钮（或回退到相邻发现行按钮/搜索框）。
- **`DD-07`（Providers 新增表单移除自定义模型行邻近保焦）**：
  - `settings/providers/ProviderEditor.tsx` 导出纯函数 `selectNextProviderModelRemoveFocus(modelIDs, removedID)`（优先下一剩余模型移除按钮，其次上一剩余模型移除按钮，否则回退至 `[data-ui="provider-form-models"]` 文本框），移除按钮加 `data-ui="provider-model-remove"` 与 `data-model-id={id}` 并在微任务中恢复焦点与可视滚动。
- **条件门控（`DD-01`、`DD-03`、`DD-04`、`DD-02`）**：Step 6 开始前复查 `git status --short`；仅当 Wave 178 已提交并释放对应文件时顺带纳管核验与补修，否则严格零冲突延期并如实记录。

---

## 四、验证计划

1. **后端与迁移验证**：
   - `bun test packages/opencorvus/test/harness-slices-dc-dc2-remediation.test.ts`（正向覆盖全部 13 项后端/CLI/运行时修复）
   - 触及子系统回归测试（worktree、terminal profile、quicknote、project、rsi、db cli、subagent/wakeup、hooks、context-composition、processor）
   - `bun run check:database-migrations`（确认 OCV2 v1..v41 全链路回放与 Drizzle 映射严格一致）
   - `bun run --cwd packages/opencorvus typecheck` 与 `bun run check:module-topology`
2. **前端契约与 SDK / OpenAPI / 文档同步**：
   - `bun test packages/overlay/test/harness-slice-dd-contracts.test.ts`（纯 `.ts` 逻辑契约，零 DOM 自动化）
   - `bun run --cwd packages/overlay typecheck` 与 `bun run --cwd packages/overlay check:i18n`
   - 干净 `HEAD` 同步 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/**`、`packages/web/src/content/docs/{,zh-cn/}reference/api.mdx`，通过 `api:routes-check`、`docs:check`、`packages/sdk/js typecheck`、`build:vite` -> `dist-vite-18787`
3. **实机端口 `18787` 端到端与可见 GUI 高分辨率复验**：
   - 独立进程运行干净 `HEAD` 服务（`127.0.0.1:18787`，绑定发布版 `opencorvus-process-supervisor.exe` 与 `opencorvus-project-index.exe`）
   - 实机 HTTP/CLI 复验 `DC-01`..`DC-08` 与 OpenAPI `/doc` 一致性
   - Node.js Playwright 启动可见 GUI Chromium（`headless: false`, `deviceScaleFactor: 1`, `--force-device-scale-factor=1`）覆盖 `en-US dark @ 125%` 与 `zh-CN light @ 110%` 双矩阵实机复验 `DD-05`、`DD-06`、`DD-07`（以及若 Step 6 纳管的项），每张验收截图均以 `MediaResolution: "high"` 人工视觉复核确认零瑕疵与 `pageerror = 0`

---

## 五、实施与实机复验结果

### 1. 提交清单（20/20 项确证缺陷全部在 `main` 闭环）
- `ae6ceadd2`：`docs(specs): add Round 24 harness audit and remediation plan (Slices DC-DD + DC-2)`
- `d90b4bf5c`：`fix(opencorvus): Round 24 backend, CLI, and runtime remediation (DC-01..DC-08, DC2-01..DC2-05)`（40 文件，含 OCV2 v41 `quick-note-revision-v41.ts` 迁移与 `worktree/branch-merge-state.ts` 共享合入检查）
- `5ae708ffa`：`fix(overlay): Round 24 Slice DD terminal layout and settings focus remediation (DD-01, DD-03, DD-05..DD-07)`（8 文件，含纯逻辑契约测试 `packages/overlay/test/harness-slice-dd-contracts.test.ts`）
- `b42d87408`：干净 `HEAD` OpenAPI（`packages/sdk/openapi.json`）、JS SDK（`packages/sdk/js/src/gen/**`）与中英 API 文档（`packages/web/src/content/docs/{,zh-cn/}reference/api.mdx`）同步（经 `sync-sdk-and-build-overlay.ts` 复核字节一致，完整包含 `WorktreeUnmergedError` 与 `QuickNoteRevisionConflictError`）
- `f00043ca4`：`fix(overlay): preserve visible preview/table focus after FileEditorPane Revert (DD-04)`（Wave 178 提交释放后零冲突纳管修复）
- `2fbfe5975`（并行 Wave 178 合入）：解决 `DD-02`（CSV 冲突表格容器查询与最小高度），已于本轮端口 `18787` 实机高分辨率复验确认

### 2. 自动化与静态契约验证结果
- `bun test packages/opencorvus/test/harness-slices-dc-dc2-remediation.test.ts`：**11 pass / 0 fail**（100 `expect()`，覆盖全部 13 项后端/CLI/运行时修复与 OCV2 v40 -> v41 数据无损升级）
- 受触及子系统回归（`terminal-profile-preservation.test.ts`、`wave34-workspace.test.ts`、`harness-round8-yz-astra-remediation.test.ts`、`harness-round12-astra-remediation.test.ts`）：**21 pass / 0 fail**（199 `expect()`）
- `bun run check:database-migrations`：**通过**（OCV2 target version 41，41 步外键回放，119 Drizzle 映射，292 索引，131 外键）
- `bun run --cwd packages/opencorvus typecheck`：**通过**（0 errors）
- `bun run check:module-topology`：**通过**（2155 modules，12804 static edges，0 static cycles，0 dynamic cycles，11 clean imports passed）
- `bun test packages/overlay/test/harness-slice-dd-contracts.test.ts`：**3 pass / 0 fail**（14 `expect()`，纯 `.ts` 焦点转移契约，零 UI 自动化）
- `bun run --cwd packages/overlay typecheck` & `check:i18n`：**通过**（2 locales，6107 top-level keys）
- 干净 `HEAD` 同步与构建检查：`packages/sdk/js build`、`docs:api`（487 ops, 29 groups）、`api:routes-check`（73 files, 14 streams）、`docs:check`、`packages/sdk/js typecheck`、`packages/overlay typecheck`、`packages/overlay build:vite` 全部通过

### 3. 端口 `18787` 干净 `HEAD` 实机与可见 GUI Chromium 高分辨率复验
- **实机后端与 CLI（`LIVE_BACKEND_18787_OK`）**：
  - `/doc` OpenAPI 确认 `/project/worktree/remove` 400 含 `WorktreeRemoveFailedError` + 409 含 `WorktreeUnmergedError` + `forceUnmergedDigest`，`/project/{projectID}` PATCH `name` 含 `\S` 且 `icon` 独立约束 `url`/`color`。
  - `DC-01`：未合入工作树分支删除返回 `409 WorktreeUnmergedError` 且分支提交完整保留，带精确 `forceUnmergedDigest` 返回 `200`。
  - `DC-02`：仅含 `terminal.default_profile_id: "cmd"` 的项目 `GET /terminal/profiles` 返回 `200`（`defaultProfileID: "cmd"`, 4 个默认终端）；`PATCH /config` 传入未知默认值在落盘前即 `400` 拒收。
  - `DC-03`：QuickNote 创建 `revision=1`，更新 `expectedRevision=1` 得 `revision=2`，旧版本 `PATCH`/`DELETE` 均返回 `409 QuickNoteRevisionConflictError`，正确版本 `DELETE ?expectedRevision=2` 返回 `200`。
  - `DC-06`：空白名称与嵌套空对象 `{"name":"Birch","icon":{}}` 均返回 `400`。
  - `DC-07`：省略 `scope` 仅传 `projectID` 时 `/overview`、`/generations`、`/logs` 均返回 `200` 项目作用域，传 `scope=global&projectID` 返回 `400`。
  - `DC-08`：实机 CLI `db --format tsv` 0 行输出 `id\tsummary`，`NULL` / `""` / `"\N"` / `X'00FF'` 编码为 `\N` / 空串 / `\\N` / `\x00ff`。
- **可见 GUI Chromium（Node.js Playwright `1.65.2`，`headless: false`, `deviceScaleFactor: 1`, `pageErrors = 0`，10/10 完整视口 PNG 经 `MediaResolution: "high"` 人工视觉复核）**：
  - `01-dd01-en125-terminal-find.png`（`en-US dark @ 125%`）：终端 Find 输入框宽 `183px`，`Clear` 与 `Match case` 零重叠，状态与关闭控件优雅折至第二行。
  - `02-dd02-en125-csv-conflict.png`（`en-US dark @ 125%`）：磁盘冲突横幅上方仍清晰可见多行可编辑 CSV 数据，表格未塌缩。
  - `03-dd04-en125-csv-revert-focus.png`（`en-US dark @ 125%`）：确认 Revert 后冲突消除、表格刷新至 31 行，焦点直接回到 `orders.csv, table reading area`（`role="region"`），未跌落 `BODY`。
  - `04-dd05-en125-squad-reload-focus.png`（`en-US dark @ 125%`）& `09-dd05-zh110-squad-reload-focus.png`（`zh-CN light @ 110%`）：已安装专家团 `Frontend Innovate` 配置页放弃草稿并重新加载后，焦点精确保持在 `Reload` / `重新加载` 按钮（带清晰聚焦环）。
  - `05-dd06-en125-discovery-action-focus.png`（`en-US dark @ 125%`）：Providers 本地环境发现激活 `Use Orchid` 后，刷新后的同名按钮仍保有完整聚焦环。
  - `06-dd07-en125-model-remove-focus.png`（`en-US dark @ 125%`）& `10-dd07-zh110-model-remove-focus.png`（`zh-CN light @ 110%`）：移除中间模型 `lily` 后焦点精准移至 `rose` 的 `×` 移除按钮；继续移除 `rose` -> `orchid` -> `Models` 文本框全程无丢焦。
  - `07-dd03-en110-terminal-exit.png`（`en-US dark @ 110%`）& `08-dd01-dd03-zh110-terminal.png`（`zh-CN light @ 110%`）：终端退出/失效状态（`Exited (0)` / `会话已失效`）与右侧工具栏图标零重叠，中文查找栏输入框宽 `295px`。

### 4. 清场与工作区安全核验
- 已删除临时目录 `verify-home-18787`、`verify-work-18787`、`dist-vite-18787`、`dist-vite-18785`。
- 核实 `PORT_18787_LISTENERS=0`、`AUTH_FILES=0`，工作区中所有无关并行未提交文件保持原样未受干扰。
