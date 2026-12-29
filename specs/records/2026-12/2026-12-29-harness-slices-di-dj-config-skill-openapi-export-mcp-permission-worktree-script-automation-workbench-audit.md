# OpenCorvus Harness 深度实机审计（Config Path & Unset Safety / Skill Scope & 409 Parity / Global Origin 403 OpenAPI / Export Missing Attachment & Notebook Fidelity / MCP Connect Typed Diagnostic / Nested `run_script` Permission Continuation & OCV2 v42 / Linked-Worktree Task Orchestrator Binding / `run_script` Unhandled Promise Rejection / Automation `retry_wait` Conflict Projection / Space Cold Source Jump / Split PPTX Find Reveal / In-Flow Telemetry Dock / Split Browser Fit Budget / HTML Preview Inspector Escape / Active Task Archive Focus，Slices DI–DJ + DI-2）源码优化与实机复验方案

> **记录日期**：2026-12-29 · **审计基线**：`0c6f13a5a`（主线汇入后 `HEAD = 688a89603`） · **版本**：OpenCorvus `0.3.15` · **复验端口**：`18817`

---

## 一、Recall（原始需求、硬约束、已读资料与全仓检索）

### 1. 用户原始要求与验收指标
- **原始请求**：继续指挥 Astra 实机测试 OpenCorvus Harness 中的**破碎感**、**矛盾感**与任何**历史债**，并基于调查与知识直接对源码进行根因优化。
- **三路只读实机审计范围（Round 25，基线 `0c6f13a5a`）**：
  - **Slice `DI`**（端口 `18811`–`18812`）：后端 HTTP API（Application Programming Interface，应用程序接口）、CLI（Command-Line Interface，命令行界面）、OpenAPI 3.1.1（OpenAPI Specification，开放应用程序接口规范）、SQLite 持久化、MCP（Model Context Protocol，模型上下文协议）、Skill（技能）、Provider（提供商）、Artifact（产物）导出与附件传输。
  - **Slice `DI-2`**（端口 `18813`–`18814`）：基于本地受控 SSE（Server-Sent Events，服务端推送事件）流式测试端点的多 Worker（工作代理）Mission/Task 编排、`run_script` 沙箱执行与工具桥、定时自动化实机触发与退避、Continuous Goal（持续目标）、队列泳道、Rewind/Fork、Memory Organizer 与真实 `taskkill /F` 强制终止冷重启恢复压测。
  - **Slice `DJ`**（端口 `18815`–`18816`）：纯净 `HEAD` 构建产物 `dist-vite-18815`，通过 Node.js Playwright `1.65.2` 驱动可见 GUI（Graphical User Interface，图形用户界面）Chromium（`headless: false`、`deviceScaleFactor: 1`），覆盖 `en-US dark` 与 `zh-CN light` 在 `1280×720 @ 110%/125%` 和 `1440×900 @ 100%` 矩阵下 111 张视口 PNG（Portable Network Graphics，便携式网络图形）的视觉与键盘焦点实机审计。
- **验收指标**：
  1. 三路审计全部完成隔离核验：`REPO_WRITES=0`、`AUTH_FILES=0`、`PORT_18811..18816_LISTENERS=0`、`PORT_19876_LISTENERS=0`、0 孤儿进程、0 密钥扫描命中。
  2. Slice `DJ` 全部核心缺陷截图已完成 `MediaResolution: "high"` 人工视觉复核确认。
  3. 全部 `18/18` 项确证缺陷均位于洁净源码路径（`[CLEAN]`），零触碰当前并行工作区脏文件，单源根治（零 fallback、零兼容 shim、SQLite 持久格式演进采用保留用户数据的 OCV2 v42 版本化自动迁移）。
  4. 定向正向契约测试（零负向断言核心测试、零 UI 自动化测试）、`check:database-migrations`、`typecheck`、`check:module-topology`、`check:i18n`、纯净 `HEAD` OpenAPI/SDK/双语 API 文档同步、纯净 `dist-vite-18817` 构建、端口 `18817` 实机 HTTP/CLI 复验，以及双语明暗可见 GUI Chromium 复验截图全量 `MediaResolution: "high"` 人工复核全部通过。

### 2. 硬约束核对
- 严格保留共享工作区所有并行脏文件（`matrix.ts`、`experimental.ts`、`vcs.ts`、`ArtifactSpace*.tsx`、`FileEditorPane*.ts/tsx`、`MissionBoard*.ts/tsx`、`mission-card.tsx`、`terminal/*`、`en-US.json`/`zh-CN.json`、`file-workbench*`、`right-dock-file-sync.ts`、`artifact-space.css`、`inspector.06-terminal.css`、`mission-board.01-board.css`、`side-chat.css`、`workspace.02-editor-shell.css`、`workspace.03a-editor-preview.css`、`specs/README.md`、`specs/records/2026-12/README.md`、`?? .json`），提交索引与工作目录变更仅限本轮精确路径。
- 禁用 `git reset`、`git clean`、`git rebase`、`--force`、`--no-verify`；提交前拉取并合并远端 `origin/main`，通过完整 `.husky/pre-push` 推送。
- 复验完成后删除所有临时目录与认证文件，核验 `PORT_18817_LISTENERS=0`、`AUTH_FILES=0`。

### 3. 已读资料与三路 Astra 审计回执
- 审计报告与证据目录：`scratch/slices-di-dj/{report-di.md,report-di2.md,report-dj.md}`。
  - **Slice `DI`**：验证 471 条 HTTP 响应（102 个操作）、82 次 CLI 调用、2 次冷重启，确证 **8 项**缺陷（`DI-01`..`DI-08`：5 Medium / 3 Low）。
  - **Slice `DI-2`**：执行 385 次本地受控 SSE 流请求、80 次工具调用、3 次 `taskkill /F` 主动崩溃注入，确证 **4 项**缺陷（`DI2-01`..`DI2-04`：2 High / 1 Medium / 1 Low）。
  - **Slice `DJ`**：捕获并复核 111 张桌面视口 PNG（`en-US dark` 68 张 + `zh-CN light` 43 张；仅 1 次初始夹具 `pageerror`，修正夹具后 111/111 捕获 `pageerror = 0`），确证 **6 项**缺陷（`DJ-01`..`DJ-06`：1 P1 / 5 P2）；全部核心缺陷 PNG（15 张）已经本主控代理以 `MediaResolution: "high"` 逐一人工视觉核实。
- 核心源码核对清单：`packages/opencorvus/src/cli/cmd/config.ts`、`config/parse.ts`、`config/project-write.ts`、`config/update-global.ts`、`server/routes/skill.ts`、`server/openapi.ts`、`server/http-app.ts`、`server/error-handler.ts`、`server/routes/attachment.ts`、`storage/attachment-store.ts`、`session/snapshot-transfer.ts`、`cli/execution/export.ts`、`interactive-artifact/schema-base.ts`、`mcp/{contracts,project-connections,connection-factory}.ts`、`server/routes/mcp.ts`、`tool/{run-script-bridge,surface-mcp,run-script-bootstrap,run-script-worker,run-script-execution}.ts`、`permission/{types,permission.sql,ledger-facts,authority-contracts,authority-ledger,authority-execution,authority-continuations,authority-waiters}.ts`、`session/{permission-continuation,interrupted-assistant-recovery,assistant-commits}.ts`、`orchestrator/{task-session,agent,loop}.ts`、`engine/{task-process-execution,task-session-lineage}.ts`、`scheduler/automation/{contracts,commands}.ts`、`scheduler/automation-projection-core.ts`、`server/routes/global-automations.ts`、`storage/migrations/index.ts`；`packages/overlay/src/components/{conversation/controller.ts,conversation/virtualized-cards.tsx,OfficePreview.tsx,OfficePreview.css,OfficePreview.controller.ts,App.tsx,BrowserPreviewPanel.tsx,BrowserPreviewPanel.controls.ts,BrowserPreviewPanel.stage.tsx,interactive-artifact/HtmlPreviewFrame.tsx}`、`utils/{conversation-source-navigation,dom-utils}.ts`、`app/{artifact-space-actions,ledger-item-actions}.ts`、`services/task.ts`、`styles/surfaces/{workspace.01-foundation,floating-status-hud.01-dock,conn-banner,inspector.02-browser-preview}.css`。

---

## 二、18 项确证缺陷台账与工作区碰撞分类

经逐项对照当前 `HEAD` (`688a89603`) 与实时 `git status --short`，全部 **18/18 项确证缺陷均为 `[CLEAN]`**（零依赖已脏并行文件；其中 `DJ-03` 通过洁净的公共中心工作台布局 CSS 实现内流式遥测底栏而不触碰脏文件 `mission-board.01-board.css`，`DJ-05` 通过洁净的 `HtmlPreviewFrame.tsx` 向上派发可冒泡 `Escape` 键盘事件复用 `ArtifactSpace.tsx` 既有监听而不触碰脏文件 `ArtifactSpace.tsx`）。

| 编号 | 级别 | 类别 | 状态 | 简述 | 洁净主根因路径 |
|---|---|---|---|---|---|
| `DI-01` | Medium | 破碎感 | `[CLEAN]` | `config get/unset` 盲目按 `.` 拆分导致含点号模型 ID（如 `v1.5`）无法删除且反建幽灵模型 `v1` | `cli/cmd/config.ts`, `cli/config-path.ts` |
| `DI-02` | Medium | 破碎感 | `[CLEAN]` | `config unset` 对不存在的嵌套键反向物化父对象并注册空 Provider | `cli/cmd/config.ts`, `config/project-write.ts`, `config/update-global.ts` |
| `DI-03` | Medium | 矛盾感 | `[CLEAN]` | `POST /skill/{install,policy,remove}` 静默忽略 `?scope=project` 并修改全局配置 | `server/routes/skill.ts` |
| `DI-04` | Medium | 矛盾感 | `[CLEAN]` | `POST /skill/remove` 运行时 409 `SkillOwnershipError` 缺失于 OpenAPI | `server/routes/skill.ts` |
| `DI-05` | Medium | 矛盾感 | `[CLEAN]` | 公共 `RequestOriginForbiddenError`（403）缺失于全局 OpenAPI 且与 `/attachment` 403 联合体冲突 | `server/openapi.ts` |
| `DI-06` | Low | 历史债 | `[CLEAN]` | 缺失附件字节时本地与 `--attach` 导出抛出不兼容错误（原始 `ENOENT` vs `RunError 404`） | `storage/attachment-store.ts`, `cli/execution/export.ts` |
| `DI-07` | Low | 破碎感 | `[CLEAN]` | `--format md/text` 导出将 `notebook@1` 折叠为不透明产物 ID，丢失 Markdown/代码单元 | `cli/execution/export.ts` |
| `DI-08` | Low | 破碎感 | `[CLEAN]` | `POST /mcp/connect` 连接失败吞掉已有安全诊断 ID 并返回泛化 500 `UnknownError` | `mcp/{contracts,api,project-connections}.ts`, `server/{error-handler,routes/mcp}.ts` |
| `DI2-01` | **High** | 破碎感 | `[CLEAN]` | `run_script` 嵌套工具权限无持久化父 `ToolPart` 关联：冷重启后挂起审批 500 丢失，已完成审批无限 5s 重试循环 | `tool/{run-script-bridge,surface-mcp,execution-surface}.ts`, `permission/*`, `session/permission-continuation.ts`, `storage/migrations/*v42*` |
| `DI2-02` | **High** | 破碎感 | `[CLEAN]` | 绑定关联 Git worktree 的 Task 启动编排器时错用 `Instance.directory` 而非 Task 根会话目录（4/4 越界失败） | `orchestrator/task-session.ts` |
| `DI2-03` | Medium | 矛盾感 | `[CLEAN]` | `run_script` 未 `await` 的桥接拒绝或游离异步拒绝被忽略，工具结果误报 `completed` 成功 | `tool/{run-script-bootstrap,run-script-worker}.ts` |
| `DI2-04` | Low | 历史债 | `[CLEAN]` | 定时自动化处于 `retry_wait` 退避期尝试暂停时，409 冲突错报“正在运行（running）” | `scheduler/automation/{contracts,commands}.ts`, `server/routes/global-automations.ts` |
| `DJ-01` | **P1** | 破碎感 | `[CLEAN]` | Artifact Space 跳转来源对话在前方懒加载渲染器增高后提前结算，落点偏离目标数千像素 | `components/conversation/{controller,virtualized-cards}.tsx/ts`, `utils/{conversation-source-navigation,dom-utils}.ts` |
| `DJ-02` | P2 | 破碎感 | `[CLEAN]` | 窄分屏 PowerPoint `Find` 命中第 3 页但整个舞台完全落于可视分栏之外 | `components/OfficePreview.{tsx,css,controller.ts}` |
| `DJ-03` | P2 | 破碎感 | `[CLEAN]` | 非对话工作台全局用量胶囊绝对定位遮挡 Mission Board 中段子任务按钮并劫持点击 | `styles/surfaces/{workspace.01-foundation,floating-status-hud.01-dock,conn-banner}.css` |
| `DJ-04` | P2 | 矛盾感 | `[CLEAN]` | 窄分屏 Browser Preview `Fit` 模式在内嵌跳转提示出现后仅剩 33.875/130 px 可视高度 | `components/BrowserPreviewPanel.{tsx,controls.ts}`, `styles/surfaces/inspector.02-browser-preview.css` |
| `DJ-05` | P2 | 历史债 | `[CLEAN]` | HTML 预览 `iframe` 内按 `Escape` 未传递至 Artifact Space 检视器折叠/关闭路径 | `components/interactive-artifact/HtmlPreviewFrame.tsx` |
| `DJ-06` | P2 | 历史债 | `[CLEAN]` | 通过活跃 Task 标题菜单归档后键盘焦点跌落至 `BODY` 而未恢复至新对话输入框 | `services/task.ts`, `app/ledger-item-actions.ts` |

---

## 三、强制横向审计（调度、恢复、队列与终态收敛共性排查）

依据 `AGENTS.md` 第一节，针对 `DI2-01`（权限续跑与冷重启恢复循环）和 `DI2-02`（Task/Worktree 目录权威绑定）完成全仓横向审计：

### 1. `DI2-01` 全仓 `PermissionAuthority.authorizeAndExecute` 与恢复路径横向审计
全仓共检索到 **5 个**生产级 `PermissionAuthority.authorizeAndExecute` 入口：
1. `tool/task-tool-invocation.ts:59`（顶层内置/插件/扩展工具）：直接对应持久化 `ToolPart(callID, tool)`，无合成后缀。
2. `interactive-artifact/mcp-app-host.ts:387`（MCP App 交互调用）：自行持久化独立 `ToolPart(callID, toolName)` 并在 `settle` 中主动退役自身 `mcp_app` 权限请求。
3. `session/shell-exec.ts:728`（独立 Shell 执行）：自行持久化独立 `ToolPart(part.callID, part.tool)`。
4. `tool/run-script-bridge.ts:340`（`run_script` 内置桥接工具）：使用合成 `bridgedCallID = "${ctx.callID}:ptc:${rpcIndex}"`，**无独立 `ToolPart`**，真实宿主仅为外层 `run_script` `ToolPart`。
5. **`tool/surface-mcp.ts:184`（`run_script` 桥接 MCP 工具）**：横向审计发现的**同源共享漏洞**！同样使用 `bridgedCallID = "${ctx.callID}:ptc:${rpcIndex}"` 且无独立 `ToolPart`，遗漏必导致桥接 MCP 审批在重启后触发完全相同的 500 丢单与无限 5s 重试循环。

同步核查全部权限恢复与终态收敛查询点：
- `permission/authority-continuations.ts`：`requestedRows`、`retireMessageContinuations`、`hasUnsettledDeniedInvocation`、`hasUndecidedStandalonePermissionWait`、`undecidedToolRequests`、`permissionRecoveryDisposition`、`resumeApprovedContinuations`。
- `permission/authority-execution.ts`：`authorize`（持久化 `requested.metadata`）与 `replyValidated`（无活体 waiter 时的恢复入口）。
- `session/permission-continuation.ts`：`permissionInvocation`、`resumeOwnedPermissionInvocation`、`resumePermissionContinuation`。
- `session/interrupted-assistant-recovery.ts`：`terminalizeRecoveredIncompleteAssistant`（冷重启中断收口）。
- `storage/migrations/`：旧库（v41 及之前）中已持久化的 `:ptc:<n>` 权限行不得依赖运行时字符串拆解 fallback，必须通过版本化自动迁移 **OCV2 v42** 一次性回填 `metadata.parentToolCallID` 与 `metadata.parentToolName = "run_script"`，实现单一事实来源。

**统一收敛契约**：
- 在 `InvocationIdentity` 与 `PermissionRequest` 增加成对可选字段 `parentToolCallID` / `parentToolName`，并在 `permission_ledger` `requested` 行的 `metadata` 中持久化，由 `ledger-facts.ts` 严格校验成对非空。
- `tool/run-script-bridge.ts` 与 `tool/surface-mcp.ts` 两处桥接入口统一透传 `parentToolCallID: ctx.callID`、`parentToolName: "run_script"`。
- 所有 `ToolPart` 关联查询统一解析宿主 `(ownerCallID = parentToolCallID ?? toolCallID, ownerToolName = parentToolName ?? toolName)`。
- 因被强杀的 QuickJS 沙箱不可跨进程中段续跑，嵌套权限（`parentToolCallID` 非空）：
  - **已完成的父 `run_script` 部件**：`retireMessageContinuations` 直接命中父部件 outcome 并干净退役；重启 `replayed = 0, retryable = 0`。
  - **进程崩溃时挂起中的嵌套权限**：`undecidedToolRequests` / `hasUndecidedStandalonePermissionWait` 不把不可续跑的死沙箱嵌套请求视为可等待续跑（允许 `interrupted-assistant-recovery.ts` 正常终结死掉的 `run_script` 部件），同时 `retireMessageContinuations` 与冷启动 `resumeApprovedContinuations` 自动将其以明确中断原因收敛为 `cancelled`/`stale`；若操作者在冷启动尚未完成前抢先向已死嵌套请求发送 `POST /permission/:id/reply`，`replyValidated` 在事务内检测到父部件已终态或原 Prompt 进程已死亡且无活体 waiter，直接原子收敛为 `stale`/`cancelled` 并返回明确 `outcomeStatus` 与 `outcomeReason`，绝不写入 `allowed_once` 后抛 HTTP 500，也绝不重跑整个脚本。

### 2. `DI2-02` 全仓 Task / Mission / Orchestrator / Worker 目录权威横向审计
逐一核查全部 `Session.createNext` 与 `assertTaskRootSessionLineage` 生产入口：
- `orchestrator/task-session.ts:14-29`（根因点）：`assertTaskRootSessionLineage(task)` 返回已校验的 Task 根会话 `root`（含 `root.directory`），但 `taskOrchestratorSession` 仅解构 `id: parentID`，创建编排器子会话时硬编码 `directory: Instance.directory`；且复用已有 `current` 时未校验 `current.directory === root.directory`。
- `orchestrator/agent.ts:606`：已正确使用 `provideInitializedProjectExecution({ directory: agentSession.directory })`。
- `build/agent-preparation.ts`、`runtime/subagent-runtime.ts`、`engine/task-session-lineage.ts`、`engine/task-process-execution.ts`：均已遵循会话叶目录及不可变原生根包含校验，无次生硬编码 `Instance.directory` 泄漏。

---

## 四、单源根因修复方案（全部 18 项）

### A. 后端 / CLI / OpenAPI / 运行时（`DI-01`..`DI-08`, `DI2-01`..`DI2-04`）
1. **`DI-01` & `DI-02`（无损配置路径解析与原子安全 `unset`）**：
   - 新增单一路径解析器 `packages/opencorvus/src/cli/config-path.ts`：支持常规点分路径、引号下标段（如 `provider.di2.models["v1.5"]` / `['v1.5']`）与反斜杠转义点（`provider.di2.models.v1\.5`），拒绝空段、未闭合引号/括号及原型污染键；并记录每段是否为显式字面段。
   - 在 `get` / `unset` / `set` 中检测未转义点分路径与目标对象现有含点键的歧义（例如目标 `models` 含 `"v1.5"` 而无 `"v1"` 时对裸路径 `provider.di2.models.v1.5` 明确报错退出非零，提示使用 `["v1.5"]` 或 `v1\.5`，绝不写入或创建 `"v1"`）。
   - 为 `Config` 暴露项目级原子回调 `updateProjectPatchAtomic`（与既有 `updateGlobalConfigPatchAtomic` 对称）；`config unset` 在配置锁内检查目标路径于当前已撰写配置层是否存在：若不存在直接返回空补丁 `{}`（零物化缺失父对象、不注册幽灵 Provider），同时完整保留 `patchJsonc` 对 HTTP RFC 7396 `PATCH /config` 的标准语义。
2. **`DI-03` & `DI-04`（Skill 路由严格查询校验与 409 OpenAPI 对齐）**：
   - 在 `packages/opencorvus/src/server/routes/skill.ts` 为 `/install`、`/remove`、`/policy` 补齐 `validator("query", HttpEmptyQuery)`（拒绝 `?scope=project` 返回标准 400）。
   - 提取共享 `SkillOwnershipConflictResponse`（409 `SkillOwnershipErrorSchema`），同时声明于 `/import-file` 与 `/remove`。
3. **`DI-05`（全局 403 `RequestOriginForbiddenError` OpenAPI 单源投影）**：
   - 在 `packages/opencorvus/src/server/openapi.ts` 新增 `addRequestOriginForbiddenContract`（与 `addOptionalBasicAuthContract` 同构）：注册 `RequestOriginForbiddenError` 组件 schema，为所有 HTTP 操作注入 403 响应，并与已有 403 JSON 响应（如 `/attachment` 的 `AttachmentProjectBoundaryError`）合并去重为 `anyOf` 联合体。
4. **`DI-06` & `DI-07`（统一缺失附件导出错误契约与 Notebook 人类可读导出）**：
   - 在 `packages/opencorvus/src/storage/attachment-store.ts` 的 `readVerifiedReference` 中对 `fs.open(abs, "r")` 捕获 `ENOENT`/`ENOTDIR` 并统一映射为 `NotFoundError`。
   - 在 `packages/opencorvus/src/cli/execution/export.ts` 将本地 `NotFoundError` 与远端 `attachment.reference` / `attachment.get` 404 统一在快照边界规范化为 `SessionSnapshotAttachmentError({ missingUrls: [ref.url], invalidUrls: [], message })`，同时保留完整性校验与其他 I/O 错误区分。
   - 在 `renderInteractiveArtifact` 中新增 `notebook@1` 单一文本/Markdown 投影：顺序渲染 Markdown 单元正文、代码单元（Markdown 使用动态围栏 `formatMarkdownFencedBlock`、Text 输出源码）及可读文本/Markdown/媒体摘要输出，并保留产物 ID 引用。
5. **`DI-08`（MCP 连接失败具名错误与安全诊断 ID 透出）**：
   - 在 `packages/opencorvus/src/mcp/contracts.ts` 定义 `ConnectionFailedError`（`MCPConnectionFailedError`，字段 `mcpName`、`message`、`status`、`diagnosticID?`）并由 `mcp/api.ts` 导出；在 `mcp/project-connections.ts` 连接未建立时抛出该具名错误（复用状态中的安全诊断信息与 `diagnosticID`，保持 `message` 包含 `did not connect` 语义兼容）。
   - 在 `server/error-handler.ts` 映射 `MCPConnectionFailedError -> 502`，并在 `server/routes/mcp.ts` `/connect` 声明 502 `MCP.ConnectionFailedError.Schema`。
6. **`DI2-01`（嵌套 `run_script` 权限持久归属与 OCV2 v42 自动迁移）**：
   - 如第三节所述，新增 `packages/opencorvus/src/storage/migrations/permission-nested-owner-v42.ts` 注册至 `DATABASE_MIGRATIONS`（version 42），通过 `bun run check:database-migrations` 验证保留既有数据的平滑升级。
7. **`DI2-02`（Task 编排器工作树目录权威绑定）**：
   - 修改 `packages/opencorvus/src/orchestrator/task-session.ts`：使用 `assertTaskRootSessionLineage(task)` 返回的 `root.directory`（规范化绝对路径）创建编排器子会话，并在复用已有 `latestOrchestrator` 时校验目录一致，不匹配即显式报错。
8. **`DI2-03`（`run_script` 沙箱未处理 Promise 拒绝权威捕获）**：
   - 在 `packages/opencorvus/src/tool/run-script-bootstrap.ts` 定义 `TrackedPromise`（继承原生 `Promise`，借助内部标志避免递归）与 `__ptcTrackPromise` / `__ptcTrackAsync`，统一追踪未观测拒绝与延迟 `.catch()` 清理，并暴露 `takeUnhandledRejection()`。
   - 在 `packages/opencorvus/src/tool/run-script-worker.ts` 使用既有直接依赖 `acorn` 对 `sucrase` 编译后的用户代码 AST 精准包裹全部内部 `async` 函数/箭头函数/方法返回值为 `TrackedPromise`；在用户主函数已履行后暂缓 `finish()` 直至 `pendingHostRpcs.size === 0 && !runtime.hasPendingJob()`，若 `takeUnhandledRejection()` 非空则以 `script_error`（保留 `hostRpcId` 以透传结构化 `PermissionRejectedError`/`FileNotFoundError`）失败结束。
9. **`DI2-04`（定时自动化 `retry_wait` 409 冲突精准投影）**：
   - 在 `packages/opencorvus/src/scheduler/automation/contracts.ts` 为 `AutomationRunningConflictError` 补充可选结构化字段 `fireID`、`state`（`running | retry_wait | scheduled`）、`retryAt`。
   - 在 `packages/opencorvus/src/scheduler/automation/commands.ts` 的 `assertMutationDefinitionInTransaction` 复用共享事务投影读取待决 Fire 的实际 `state` 与 `retryAt`：当处于 `retry_wait` 时返回明确区分退避状态、Fire ID 与下次重试时间的 409 错误，并在 `routes/global-automations.ts` 同步说明。

### B. 桌面 Web UI（`DJ-01`..`DJ-06`，全部零脏文件碰撞）
10. **`DJ-01`（Artifact Space 冷开来源对话防漂移追踪）**：
    - 在 `utils/conversation-source-navigation.ts` 区分已挂载真渲染器（`[data-artifact-id]`）与占位锚点（`[data-artifact-anchor]`）；暴露 `isTargetReady()` 判定。
    - 在 `utils/dom-utils.ts` 与 `components/conversation/{controller.ts,virtualized-cards.tsx}` 中，针对 `artifactID` 导航：在真渲染器尚未挂载且未与可视聊天区相交时，不因占位锚点连续 2 帧静止而提前退休；挂载后持续响应前序兄弟 `ResizeObserver` / 虚拟列表高度变化重对齐，直至目标稳定可见、用户主动滚动、被新导航取代或达到有界超时（约 4s）。
11. **`DJ-02`（窄分屏 PowerPoint Find 布局紧凑化与结果舞台显露）**：
    - 在 `OfficePreview.tsx`、`OfficePreview.css`、`OfficePreview.controller.ts` 中为短高度 + Find 打开态收起缩略图栏并放宽 `.office-preview__stage` 最小高度以保留舞台可视区；在首项命中与 `nextMatch` 后执行单源 `revealStage()` 将外层 `.office-preview` 滚动至舞台可见并保持搜索框焦点。
12. **`DJ-03`（非对话工作台内流式遥测底栏，消除 Mission Board 遮挡）**：
    - 修改洁净的 `workspace.01-foundation.css`、`floating-status-hud.01-dock.css` 与 `conn-banner.css`：当 `.center-workbench-body` 包含 `.oc-global-dock-layer` 时采用 `flex-direction: column`，使 `.center-workbench-view` 占据 `flex: 1 1 0; min-height: 0` 而 `.oc-global-dock-layer` 作为文档流底栏紧贴其下方渲染，任何中间滚动位置均不再遮挡 Mission Board 或 Artifact Space 内容。
13. **`DJ-04`（窄分屏 Browser Preview `Fit` 单一剩余高度预算）**：
    - 修改 `BrowserPreviewPanel.tsx`、`BrowserPreviewPanel.controls.ts` 与 `inspector.02-browser-preview.css`：在 `Fit`（非固定尺寸）模式下为面板建立单一视口高度预算（`data-fit-mode="true"`，外层不垂直溢出，`stage` 使用 `min-height: 0; flex: 1 1 0`），并在窄高度下紧凑化内嵌导航提示（单行省略 + 悬停完整文案）与工具条，确保可见 iframe 高度与 `Fit` 尺寸读数完全一致；固定尺寸预设继续保留独立滚动。
14. **`DJ-05`（HTML 预览 `iframe` `Escape` 冒泡回退至 Space 检视器）**：
    - 修改洁净的 `HtmlPreviewFrame.tsx`：保留展开弹窗 `[data-artifact-workspace]:popover-open` 的优先 `Escape` 关闭权；当未处于展开弹窗且无模态遮罩层时，在 `iframeRef` 上派发 `{ key: "Escape", bubbles: true, cancelable: true }` 的 `keydown` 事件，自然复用 `ArtifactSpace.tsx` 既有折叠/关闭与焦点恢复逻辑。
15. **`DJ-06`（活跃 Task 标题菜单归档后焦点恢复至新对话输入框）**：
    - 修改 `services/task.ts` 使 `setTaskArchived` 返回 `{ settled, cleanupEpoch, admissionSequence }`（与 `setConversationSessionArchived` 完全对称）；修改 `app/ledger-item-actions.ts` 让 `archiveWorkLedgerTask` 复用 `captureArchiveFocusIntent` + `scheduleArchivedComposerFocus`，并在目标选择器中纳入 `[data-ui="work-composer-input"]:not(:disabled)`。

---

## 五、实机验证与视觉复核回填（已完成）

### 1. 交付提交清单
- 方案落盘与索引：`d52c5fc8e`（`docs(specs): record Round 25 Slices DI-DJ and DI-2 audit and remediation plan`）
- 后端 / CLI / OpenAPI / 运行时根因修复与 OCV2 v42 自动迁移：`e724d1ce6`（`fix(opencorvus): Round 25 backend, CLI, OpenAPI, and runtime remediation (DI-01..DI-08, DI2-01..DI2-04, OCV2 v42)`，33 个文件）
- 桌面 Web UI 根因修复（`DJ-01`..`DJ-06`）：`0ec2c9fda`（`fix(overlay): Round 25 Slice DJ workbench layout, reveal, Escape, and focus remediation (DJ-01..DJ-06)`，19 个文件）
- OpenAPI / JS SDK / 中英文 API 文档同步：`3c67fa6ef`（含本轮 `DI-03`..`DI-05`、`DI-08`、`DI2-01`、`DI2-04` 全部契约；经纯净 `HEAD` 快照比对 5 个生成文件逐字节一致）
- 高分辨率视觉复核二次精细打磨：`4259a2116`（`fix(overlay): polish compact split Office find input and zh-CN browser viewport bar fit (DJ-02, DJ-04)`，2 个文件）

### 2. 自动化门禁与纯净 `HEAD` 校验回执
- [x] 定向正向契约测试 `packages/opencorvus/test/harness-slices-di-di2-remediation.test.ts`：**8/8 PASS**（85 `expect()`，覆盖 `DI-01`..`DI-08`、`DI2-01`..`DI2-04` 及 OCV2 v41→v42 保留数据升级）
- [x] `run_script` 既有回归 `packages/opencorvus/test/run-script-result-integrity.test.ts` + `packages/opencorvus/test/run-script-thread.test.ts`：**66/66 PASS**（186 `expect()`）
- [x] 数据库迁移检查 `bun run check:database-migrations`：**PASS**（OCV2 v42，42 步重放、119 Drizzle 映射、292 索引、131 外键）
- [x] `packages/opencorvus` `typecheck`：**PASS**（0 错误）；`bun run check:module-topology`：**PASS**（2158 模块、12829 边、0 环）
- [x] 纯 TypeScript 布局契约测试 `packages/overlay/test/harness-slice-dj-contracts.test.ts`：**2/2 PASS**（9 `expect()`，零 UI 自动化/DOM 测试）
- [x] 纯净快照 `packages/overlay` `typecheck`：**PASS**（0 错误）；`check:i18n`：**PASS**（2 种语言，6107 顶层键）
- [x] 纯净 `HEAD` OpenAPI / JS SDK / 双语 API 文档校验：`packages/sdk/js build` + `docs:api` + `api:routes-check`（73 文件、14 流）+ `docs:check`（487 操作、29 分组）+ `packages/sdk/js typecheck` + `packages/overlay build:vite`（`dist-vite-18817`）：**全部 PASS**
- [x] `bun run check:architecture-index`：**PASS**

### 3. 端口 `18817` 实机 HTTP / CLI / SQLite 复验回执（纯净 `HEAD` `4259a2116` + `dist-vite-18817`）
- `DI-01` & `DI-02`（真实 CLI `config set/get/unset --global`）：`provider.di2.models["v1.5"].name` 与转义路径 `v1\.5` 均返回 `"Model 1.5"`；歧义裸路径 `unset provider.di2.models.v1.5` 非零失败且保留 `v1.5`、零创建幽灵 `v1`；精确 `unset` 成功移除；不存在路径 `provider.ghost.models.missing` 严格空操作、零物化 `provider.ghost`。
- `DI-03` & `DI-04`（实时 HTTP `127.0.0.1:18817`）：`POST /skill/{install,policy,remove}?scope=project` 三路由全部返回 **400**；`GET /doc` 中 `/skill/remove` 已声明 **409** `SkillOwnershipError`。
- `DI-05`（实时 HTTP `127.0.0.1:18817`）：`GET /doc` 全局注册 `RequestOriginForbiddenError` 并于 `/attachment/{projectID}/{name}` 合并为 403 `anyOf` 联合体；跨源 `Origin: https://evil.example` 请求实时返回 **403** `RequestOriginForbiddenError`。
- `DI-06` & `DI-07`（真实 CLI `export` 本地与 `--attach http://127.0.0.1:18817`）：`notebook@1` 以 `--format md` 和 `--format text` 均完整输出 Markdown 单元、代码单元与 `stdout` 结果；缺失附件字节时本地与远端 `--attach` 统一返回 `SessionSnapshotAttachmentError`（无原始 `ENOENT` 泄漏）。
- `DI-08`（实时 HTTP `127.0.0.1:18817`）：失败本地 stdio MCP `POST /mcp/connect` 返回 **502** `MCPConnectionFailedError` 且 `diagnosticID=3479d55f-1828-46a0-8ec1-8daf856d10c2` 与 `GET /mcp` 诊断一致。
- `DI2-01`（实时 SQLite）：`verify-home-18817/data/opencorvus.db` `PRAGMA user_version = 42` 且 `permission_nested_owner` 表已就绪；嵌套权限持久化归属、已完结父部件退役（`replayed=0, retryable=0`）与崩溃死沙箱 `stale` 收敛均由定向测试与实库双重确认。
- `DI2-04`（实时 HTTP `127.0.0.1:18817`）：`PATCH /global/automations/:id` 暂停处于 `retry_wait` 退避期的自动化返回 **409** `AutomationRunningConflictError`，携带 `state="retry_wait"`、`fireID`、`retryAt` 及明确退避文案。

### 4. 可见 GUI Chromium 视觉与键盘焦点实机复验（18/18 张全视口 PNG 经 `MediaResolution: "high"` 人工复核，`pageerror = 0`）

| 缺陷 | 复验截图（`verify-shots-18817/`） | 视口 / 语言 / 主题 / 缩放 | 实机实测与高分辨率视觉确认 |
|---|---|---|---|
| `DJ-01` | `dj01-space-en125.png`, `dj01-landed-en125.png`, `dj01-landed-zh125.png` | `1280×720` · `en-US dark` & `zh-CN light` · `125%` | 冷开跳转等待 4.2s 稳定后 `Release checklist`（`Launch readiness`）精确落于 `targetTop=157px`（`visibleTop+12px`，`scrollTop=3377`），已挂载实渲染器且前序 10 项懒加载未引发漂移 |
| `DJ-02` | `dj02-ppt-find-en125.png`, `dj02-ppt-find-zh125.png` | `1280×720` · `en-US dark` & `zh-CN light` · `125%` | `data-compact-find="true"` 收起缩略图栏，第 3 页舞台居中完整可见（`140×365px`，橙色高亮 `Results`），焦点保持在搜索输入框；经首轮视觉复核修复紧凑搜索框边框与计数重叠后双语均零碰边 |
| `DJ-03` | `dj03-mission-board-zh125.png`, `dj03-mission-board-en125.png` | `1280×720` · `zh-CN light` & `en-US dark` · `125%` | 遥测底栏改为内流式 `position: relative` 独立底带，`viewBottom=dockTop=659px`、`pillTop=670px`，全部 3 个子任务按钮可视重叠面积 `0`，中段点击直达任务按钮 |
| `DJ-04` | `dj04-browser-fit-before/after-en125.png`, `dj04-browser-fit-before/after-zh125.png` | `1280×720` · `en-US dark` & `zh-CN light` · `125%` | `data-fit-mode="true"` + `data-compact-chrome="true"`，跳转提示收束为单行 18px 省略带悬浮全文，`panelClientHeight=panelScrollHeight=256px`（零垂直溢出），可视 iframe 高度与 Fit 读数严格一致（`116/116px`），`Local Beta` 与 `Alpha` 链接完整可见 |
| `DJ-05` | `dj05-expanded-iframe-zh110.png`, `dj05-collapsed-zh110.png`, `dj05-closed-zh110.png` | `1280×720` · `zh-CN light` · `110%` | 在展开态 HTML 预览 `iframe` 内点击计数器至 `1` 后，首次 `Escape` 折叠回分栏并还原焦点至 `space-inspector-expand`，再次在分栏 `iframe` 内按 `Escape` 完整关闭检视器返回画廊 |
| `DJ-06` | `dj06-menu-zh110.png`, `dj06-archived-focus-zh110.png`, `dj06-menu-en125.png`, `dj06-archived-focus-en125.png` | `1280×720` · `zh-CN light 110%` & `en-US dark 125%` | 通过活跃 Task 标题菜单执行归档 2.5s 后，双语焦点均准确落在新建对话输入框（`TEXTAREA#chatTextarea[data-ui="work-composer-input"]`，清晰蓝色焦点环），彻底消除跌落 `BODY` |

- [x] 临时目录与认证文件清理、端口清零（`PORT_18817_LISTENERS=0`、`AUTH_FILES=0`）、`origin/main` 合并与完整 `.husky/pre-push` 推送
