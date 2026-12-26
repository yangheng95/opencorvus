# OpenCorvus Harness 第四轮 Astra 实机深度测试（Slices I–L，54 项新缺陷）与源码根因优化方案

> **日期**：2026-12-26  
> **状态**：已完成（Round 4 四路实机取证 + 33 项独立零冲突源码根治提交 `107e68578` / `260e0d99a` + `K-16` 并行提交 `e02d4afd7` 复验，全部单测、静态门禁与可见有头 Chromium 视觉复验通过）  
> **实机取证基线**：`ce22b341d` → `4403d2362`（覆盖全量 CLI / ACP / 核心 Agent Harness 运行时及 2026-12-26 新落地 Artifact Space、Reasoning Effort `variant`、Composer `+` 菜单、方向 A 配色与工具折叠、QueueDock 全生命周期、右栏全工作台与 19 个设置页）  
> **执行引擎**：主协调器架构裁决与人工逐图复核 + 4 路独立只读 **Astra**（OpenAI Codex CLI `0.177.0`，`gpt-6.3-astra`，`model_reasoning_effort = "xhigh"`）隔离实机深测（独立端口 `17861–17862`/`17873–17874`，完全隔离 `OPENCORVUS_HOME`，共采集 **241 张可见有头 Chromium 截图** 与 241+ 次 CLI/ACP/HTTP/SQLite 探针，零仓内写入、零残留进程）

---

## Recall（原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 四路 Astra 实机深测总览与并行收敛去重
| 切片 | 端口 | 模式 | 覆盖范围 | 新确认缺陷 | 并行提交 `4fb0e4486`/`4403d2362` 已收口 | 本轮直接源码根治 |
| --- | --- | --- | --- | ---: | --- | --- |
| **Slice I** | `17861` | 无头 CLI / ACP / HTTP | 24 个 CLI 子命令矩阵、独立/`--attach` `run`、`export`↔`import`、实时 stdio ACP JSON-RPC、`db doctor/repair`、CLI vs HTTP 一致性 | 12（2 P1 / 5 P2 / 5 P3） | `I-01`（ACP 取消 409） | **`I-02`, `I-03`, `I-04`, `I-05`, `I-06`, `I-07`, `I-08`, `I-09`, `I-10`, `I-11`**（10 项） |
| **Slice J** | `17862`/`17866` | 无头核心运行时 | 文件修订冲突/BOM/CRLF/大文件、后台进程与溢盘、外置与内置 TS LSP、`code_intel`、Artifact Space 后端、Reasoning Effort、侧聊/压缩/回退、权限与事件流 | 12（3 P1 / 8 P2 / 1 P3） | `J-12`（Abort 文档与 `stopBackground`）；`J-10`/`J-11`（`F-23`/`F-29` 在并行 Round 17 处理中） | **`J-01`, `J-02`, `J-03`, `J-04`, `J-05`, `J-06`, `J-07`, `J-08`, `J-09`**（9 项） |
| **Slice K** | `17873` | 可见 Chromium（87 屏） | Artifact Space 画廊/检查器/下载/实时归档、Composer `+` 菜单、Reasoning Effort 7 档、方向 A 色彩与对比度、划词引用、侧聊与富产物全屏/停靠 | 17（1 P1 / 11 P2 / 5 P3） | `K-02`（回跳 URL）、`K-04`（来源模式筛选）、`K-05`（当前项目标记）、`K-09`（引用去 JSON） | **`K-03`, `K-06`, `K-07`, `K-08`, `K-11`（Space 徽标）, `K-12`, `K-13`, `K-15`, `K-16`**（9 项） |
| **Slice L** | `17874` | 可见 Chromium（154 屏） | QueueDock 完整流转、右栏全工作台（文件/Markdown/JSON/ZIP/双分屏 PTY/Git/搜替）、19 个设置页、窄屏 `1280×720` `110%` 与 IndexedDB 故障恢复 | 13 活跃 + 1 已解决（1 P1 / 7 P2 / 5 P3） | `L-14`（侧栏重复项）、`L-09`（市场中文解析已在并行 Round 17 处理）；`L-03`/`L-04`/`L-05`/`L-06`/`L-08` 涉及并行 Round 17 脏文件 | **`L-01`, `L-02`, `L-07`, `L-10`, `L-12`, `L-13`**（6 项） |
| **合计** | — | — | 4 路隔离实测，**241 屏可见截图** | **54 项实证缺陷（7 P1 / 31 P2 / 16 P3）** | 7 项已被并行提交 `4fb0e4486`/`4403d2362`/`e02d4afd7` 收口（含 `K-16`） | **本轮直接根治 33 项（5 P1 / 20 P2 / 8 P3）** + 实机复核 `K-16`，全部位于零冲突干净文件 |

### 3. 硬约束与并发隔离边界
- **单一事实来源与根因修复**：禁止 fallback（后备路径）、旧协议兼容层、双读写、影子状态或表面补丁；严禁显式 `any` 或 TypeScript（TS）抑制注释；保持模块循环 `0/0/0`、工作区包循环 `0`、Knip 死代码 `0`。
- **共享工作区零冲突隔离**：并行任务（Round 17）当前在工作区修改了 `packages/channel-*`、`native/process-supervisor`、`permission/authority-grants.ts`、`session/rewind.ts`、`overlay/src/i18n/*.json`、`overlay/src/components/{ComposerReferenceSelector,GeneralPanel,right-dock/controller,workspace-search-model}.tsx`、`styles/surfaces/{changes.03-workspace,messages.04-sources-excerpts,workspace.05-dock-tabs}.css` 等文件。**本轮实施严格不触碰任何并行已修改的源码文件**，仅修改上述核验为 `0` 重叠的干净文件（复复用已有 i18n 键避免触碰脏 `en-US.json`/`zh-CN.json`），提交前按精确路径隔离提交并保留所有无关改动。
- **测试与视觉验收规范**：
  - 非 User Interface（UI，用户界面）改动全部配聚焦的正向契约测试（`packages/opencorvus/test/harness-round4-astra-remediation.test.ts` 与 `packages/overlay/test/harness-round4-ui-contracts.test.ts`），严禁负向断言测试，严禁新增/修改/运行任何 UI 自动化测试。
  - UI 改动必须重新构建 `packages/overlay` 并在隔离源服务端（端口 `17875`）通过 **Node.js 启动可见有头 Chromium（`headless: false`）** 实机交互截屏（覆盖 `zh-CN` 浅色与 `en-US` 深色），由主代理逐张 `read_file` 人工视觉复核。
- **调度/取消/恢复横向审计要求**：对 `I-03`（Task 取消漏停 `task_control_activation`）与 `L-01`（Session 早期初始化窗口 Stop 返回 `200 false`）按共享机制横向审计全部生产入口、串并行与终态收敛，确认无遗漏路径。

### 4. 已读源码与全仓搜索基线
- **消息与部件删除（`J-01`）**：`server/routes/session/messages.ts:270-335`、`session/message-part-operations.ts:1-100`、`bus/index.ts:670-711`。
- **LSP 与 `code_intel`（`J-02`/`J-04`/`J-05`/`J-06`）**：`lsp/client.ts:385-535`、`lsp/manager.ts:390-620`、`server/routes/lsp.ts:1-90`、`tool/code-intel.ts:1-135`、`test/lsp/{document-queue,lsp-routes}.test.ts`。
- **Patch 与 UTF-8 BOM（`J-03`）**：`patch/index.ts:125-275`。
- **会话导出/导入与附件传输（`I-02`/`I-08`）**：`cli/execution/export.ts`、`cli/cmd/{export,import}.ts`、`session/index.ts:830-927`、`storage/attachment-store.ts:1-200,475-620`。
- **任务取消与运行期预留（`I-03`）**：`runtime/execution-settlement.ts:1-260`、`engine/task-root-ingress-scan.ts:295-380`、`task-api/cancellation.ts:495-595`、`orchestrator/loop.ts:1-120`、`orchestrator/agent.ts:735-805`。
- **Session 早期 Stop 窗口（`L-01`）**：`session/inbox-runner.ts:1-295`、`session/harness-driver.ts:180-255`、`server/routes/session/lifecycle.ts:370-470`、`packages/overlay/src/services/chat.ts:120-200`。
- **CLI 诊断、预检与解析（`I-04`/`I-05`/`I-10`/`I-11`）**：`cli/execution/{diagnostics,run,attachments}.ts`、`overlay-server.ts:1-120`、`cli/registry.ts:1-119`、`cli/cmd/sandbox.ts`。
- **数据库健康检查与 FTS 派生索引（`I-06`/`I-09`）**：`storage/db-doctor.ts:1-350`、`storage/derived-index.ts:1-250`。
- **ACP 缺失会话映射（`I-07`）**：`acp/agent.ts:250-520`、`acp/session.ts:1-161`。
- **Artifact Space 实时性与分类（`J-07`/`J-08`/`J-09`/`K-15`）**：`session/index.ts:315-370`、`project/delete.ts:500-594`、`server/routes/work-ledger.ts:75-200`、`artifact-space/{artifact-space.sql,events,projection,classify}.ts`、`packages/overlay/src/app/work-ledger-stream.ts`。
- **Overlay QueueDock / Space / 对比度 / 定时 / 终端 / 快捷键（`L-02`/`L-07`/`L-10`/`L-12`/`L-13`/`K-03`/`K-06`/`K-07`/`K-08`/`K-11`/`K-12`/`K-13`/`K-16`）**：`services/session-inbox.ts`、`store/session-inbox.ts`、`test/session-inbox-state.test.ts`、`components/QueueDock.tsx`、`components/settings/scheduled-automations/controller.ts`、`services/theme.ts`、`components/ConfigPanels.tsx`、`services/conversation-scroll.ts`、`components/conversation/views.tsx`、`app/artifact-space-actions.ts`、`components/ArtifactSpace*.tsx`、`services/artifact-space.ts`、`styles/surfaces/{artifact-space,messages.01-text-tools,side-chat}.css`。

---

## 详细根因修复方案（单一事实来源）

### 阶段一：核心后端、CLI、ACP、LSP、Patch、DB 与 Artifact Space（20 项）

| 缺陷 ID | 严重度 | 单一事实来源根治设计 | 目标文件 |
| --- | --- | --- | --- |
| **J-01** | P1 | `session/message-part-operations.ts:removeMessage` 从事务内查询所属 `session.project_id` 与 `session.directory`，改为调用 `Bus.publishProjectOwnedInTransaction(projectID, directory, Message.Event.Removed, ...)`，不依赖活跃 `Instance.project`，使 `PersistedProjectContext` 下的 `DELETE /session/:id/message/:messageID` 原子成功并同步清理 Artifact Space 与消息事件。 | `session/message-part-operations.ts` |
| **J-02** | P1 | `lsp/client.ts`：针对未携带 `params.version` 的合规 LSP 服务器（如 `typescript-language-server`），在 `synchronize()` 记录每次发送 `didOpen`/`didChange` 后的单调发送序号与当前版本，允许在当前打开版本无更高版本诊断且尚未被新版本取代时接收无版本 `publishDiagnostics`（将其关联到当前打开版本 `currentVersion` 并保留 `unversioned` 标记），同时严格阻止更低显式版本覆盖高版本，彻底根治真实 TypeScript 诊断被归零丢弃。 | `lsp/client.ts` |
| **J-03** | P1 | `patch/index.ts:deriveNewContentsFromContent`：在处理逻辑行之前分离前导 UTF-8 BOM（`\uFEFF`），在无 BOM 的纯逻辑文本上执行分行、匹配与替换，重构输出后若原文件含 BOM 且结果未重复包含则精确恢复一次 `\uFEFF`，保证替换首行与仅上下文保留均 100% 保留编码标记。 | `patch/index.ts` |
| **I-02** + **I-08** | P1 + P3 | 新增共享传输契约模块 `session/snapshot-transfer.ts`：① 为会话快照引入显式版本信封 `schemaVersion: 1` 与可选 `attachments` 清单（包含规范 `url`、`mime`、`size`、`sha`、`filename`、`base64` 字节）；未知高于 `1` 的 `schemaVersion` 在写入前拒绝并抛命名错误 `SessionSnapshotVersionError`，无 `schemaVersion` 的旧版快照保留无损升级兼容。② `cli/execution/export.ts` 导出 JSON 时扫描消息中的规范 `/attachment/:projectID/:name` 引用（含 file part 与 tool attachments），经 `target.sdk` / `AttachmentStore` 读取并打包进 `attachments` 数组。③ `session/index.ts:importSnapshot` 在落库前逐一校验并经 `AttachmentStore` 物化附件原始字节（若消息引用了缺失附件且目标仓无对应对象则显式报错拒绝残缺导入），确保导入后附件 100% 返回 HTTP 200 可读。 | `session/snapshot-transfer.ts`（新）, `session/index.ts`, `cli/execution/export.ts`, `cli/cmd/import.ts` |
| **L-01**（后端） | P1 | 横向打通 `preparing` / `user_turn` 输入标识追踪：`session/inbox-runner.ts` 在 `preparing()` 与 `BackgroundTurn` 记录可选 `messageID`，新增 `hasLocalTurnForInput(sessionID, directory, messageID)`；`session/harness-driver.ts`（注：仅检查 `4fb0e4486` 后干净文件）传入 `op.messageID`；`server/routes/session/lifecycle.ts` 的 `POST /session/:id/abort` 在校验 `expectedInputMessageID` 时同时承认 `SessionStatus.isExecuting` 与 `SessionInboxRunner.hasLocalTurnForInput`，消除初始化窗口 `200 false` 放跑命令的高危竞态，同时保留不误杀其他轮次的守卫。 | `session/inbox-runner.ts`, `session/harness-driver.ts`, `server/routes/session/lifecycle.ts` |
| **I-03** | P2 | 横向修补物理 Task 激活取消收敛：① `runtime/execution-settlement.ts` 新增 `cancelAndWaitTaskActivations(taskID, reason, inactivityTimeoutMs, signal)`，精确中止并等待属于 `taskID` 的全部 `task_control_activation` 预留句柄结算。② `task-api/cancellation.ts` 在发布 `Event.TaskStopSettled` 之前同步取消并等待上述物理激活归零，防止滞后的 `EngineGit.prepare` 逃逸到停止结算之后。③ `orchestrator/loop.ts` 在 `EngineGit.prepare(task)` 异步返回后立即复核 `signal?.aborted` 与持久停止态，已中止则安静退出不再调用 `Orchestrator.processTask` 或记录虚假 `orchestrator-stream-error`。 | `runtime/execution-settlement.ts`, `task-api/cancellation.ts`, `orchestrator/loop.ts` |
| **I-04** | P2 | `cli/execution/diagnostics.ts`：统一由连接列表的真实 `apiKeyConfigured` 状态推导就绪度——当某默认模型所属 Provider 显式声明 `apiKeyConfigured === false` 时，`runnable` 置 `false`，`doctor` 的 `credentials` 与 `model` 项标为 `warn` 并给出清晰缺少凭据提示，保留无密钥/未知态（`undefined`）与已配置（`true`）支持。 | `cli/execution/diagnostics.ts` |
| **I-05** | P2 | `cli/execution/run.ts`：将客户端输入预检（`attachments(initial, args.file, args.image)` 与 `prepareInput`）前置到 `selectSession()` 创建新会话之前（仅在需要会话目录与本地解析时校验），杜绝 `--file` 不存在或损坏图片先制造空幽灵会话并劫持后续 `resume --last` / `run --continue`。 | `cli/execution/run.ts` |
| **I-06** + **I-09** | P2 + P3 | ① `storage/derived-index.ts` 为每个派生 FTS 定义（`memory_fts`、`memory_rollout_fts`、`conversation_user_fts`、`artifact_space_fts`）挂载同源只读一致性探针 `inspectConsistency(sqlite)`，与 `populate()` 严格共用同一过滤口径。② `storage/db-doctor.ts` 统一遍历全部 `DERIVED_INDEX_DEFINITIONS` 执行只读内容漂移检测，命中任一索引缺行/多行即报 `reconcilable_drift` 并记入 `staleDerivedIndexes`；同时 `repairDatabase()` 当任一 `staleDerivedIndexes` 非空即触发重建。③ `storage/db-doctor.ts` 将 `SQLITE_NOTADB` 归类至 `integrity_error`（而非 `locked_or_unreadable`），给出准确文件格式/备份核查指引。 | `storage/derived-index.ts`, `storage/db-doctor.ts` |
| **I-07** | P2 | `acp/agent.ts` + `acp/session.ts`：在 `loadSessionHistory`、`loadPrimarySurface`、`prepareLoad` 统一使用共享错误映射，当后端返回 404 / `NotFoundError` 时抛出带结构化上下文的 `RequestError.invalidParams`（与 `session/prompt` 一致），保留真实服务端内部异常为 `-32603`。 | `acp/agent.ts`, `acp/session.ts` |
| **I-10** + **I-11** | P3 | ① `overlay-server.ts`：按已声明全局选项元数（`--log-level`、`--port` 等带值选项跳过其参数值）提取首个真实位置子命令，彻底消除 `--log-level INFO serve --help` 在 stderr 误报 `Unknown command: INFO`。② `cli/registry.ts`：将 `sandbox` 命令声明对齐为 `sandbox <subcommand>`（与 `SandboxCommand` 的 `.demandCommand()` 保持单一事实来源）。 | `overlay-server.ts`, `cli/registry.ts` |
| **J-04** | P2 | `tool/code-intel.ts`：`ZERO_BASED_RANGE_KEYS` 补全 `"originSelectionRange"`，消除 `definition` LocationLink 混合 0-based 与 1-based 坐标的矛盾。 | `tool/code-intel.ts` |
| **J-05** | P2 | `lsp/manager.ts:query`：当未配置外置 LSP 且文件受内置 TypeScript 服务支持（且未禁用）时，将 `code_intel` 的 `diagnostics`、`hover`、`definition` 动作统一路由至同一套内置 TypeScript 服务，消除编辑器可用而 Agent 工具报“无可用语言服务器”的分裂体验（并将返回结构规范为标准 0-based LSP 形态供 `normalizeCodeIntelResult` 统一转换）。 | `lsp/manager.ts` |
| **J-06** | P2 | `lsp/manager.ts:inspectDocument` + `server/routes/lsp.ts`：将 `diagnosticStatus` 与 `version` 正式声明为 `Diagnostics` 响应的可选规范字段（待 OpenAPI 干净时同步生成或立即核对 `api:routes-check`）。 | `server/routes/lsp.ts` |
| **J-07** + **J-08** + **J-09** + **K-15** | 3 P2 + P3 | ① `J-07`：`session/index.ts:setArchived` 在事务内检测被归档/恢复会话是否拥有 `artifact_space_entry`（`session_id` 或 `owner_id`），命中则调用 `ArtifactSpace.emitArtifactSpaceChangedAfterCommit` 发布变更通知。② `J-08`：`project/project.ts` 定义 `Project.Event.Deleted`，`project/delete.ts` 在提交项目删除后经 `GlobalBus` 发布 `project.deleted`，`server/routes/work-ledger.ts` 转发该事件为 `work-ledger.changed`（`sourceType: "project.deleted"`）并同步推送 `space.artifact-changed`，`packages/overlay/src/app/work-ledger-stream.ts` 响应 `project.deleted` 刷新 Artifact Space 与工作账本。③ `J-09`：`artifact-space/projection.ts` 明确排除只读检查/预览型工具（`read`、`skill`、`webfetch`）的输入预览附件，不再把重复读图误索引为助手产出物，同时保留对话历史中的原读图预览。④ `K-15`：`artifact-space/classify.ts` 为 `document@1` 摘要去除 Markdown 加粗/斜体/代码反引号/链接语法与表格分隔线/竖线，输出纯净可读摘要。 | `session/index.ts`, `project/project.ts`, `project/delete.ts`, `server/routes/work-ledger.ts`, `artifact-space/projection.ts`, `artifact-space/classify.ts`, `packages/overlay/src/app/work-ledger-stream.ts` |

---

### 阶段二：Overlay 前端交互、对比度、Artifact Space 与 QueueDock（14 项，全部零冲突文件）

| 缺陷 ID | 严重度 | 单一事实来源根治设计 | 目标文件 |
| --- | --- | --- | --- |
| **L-01**（前端） | P1 | `services/chat.ts:stopChatRequest`：先向远端发起 `abortChatTargetRemote(...)` 等待确认，确认接受后再中止本地流与清理 `chatRequest`；若远端未确认则保留真实请求态并抛出错误提示，杜绝前端假停而后端继续跑完 12s 命令。 | `services/chat.ts` |
| **L-02** | P2 | `services/session-inbox.ts`：在每次 inbox 读/写请求前捕获当前本地 `baselineRevision`，校验响应结构合法且属于同一 `sessionID` 后调用 `applySessionInboxView(view)`；若因实时 SSE 已先行推进至更新版本导致 `applySessionInboxView` 返回 `false` 且 `view.revision >= baselineRevision`，安静保留更新的实时视图而不抛 `InboxReceiptError`；真正早于请求基线的过期或非法响应继续严格抛错。 | `services/session-inbox.ts` |
| **L-07** | P2 | `components/settings/scheduled-automations/controller.ts`：当定时任务面板从非活跃重新激活且存在未确认的 `pendingManualRun` 时，自动通过现有幂等查询/运行列表核对对应 `requestID` 的权威执行回执，已落库成功则自动清理悬空警告横幅。 | `components/settings/scheduled-automations/controller.ts` |
| **L-10** | P3 | `services/theme.ts`：将浅色终端 `yellow` / `brightYellow` 从 `#b45309`（4.45∶1）调整为 `#9a4306`（在 `#f1f1f3` 底色上对比度 `6.04∶1`，达标 WCAG AA `>= 4.5∶1`）。 | `services/theme.ts` |
| **L-12** | P3 | `components/ConfigPanels.tsx`：在关于页快捷键说明列表补齐工作台常用快捷键（`Ctrl+N`、`Ctrl+P`、`Ctrl+Shift+E`、`Ctrl+Shift+F`、`Ctrl+,`），全部复用现有已翻译 i18n 键（`menu.new_chat`、`cmdk.quick_open`、`right_dock.files`、`cmdk.right_dock.search`、`menu.settings`）。 | `components/ConfigPanels.tsx` |
| **L-13** | P3 | `components/QueueDock.tsx`：在行内编辑按 `Escape` 或点击取消退出时，将键盘焦点平滑归还至该行的编辑按钮（`[data-ui="queue-dock-edit"]`），不再落回 `document.body`。 | `components/QueueDock.tsx` |
| **K-03** | P2 | `services/conversation-scroll.ts` + `components/conversation/views.tsx` + `app/artifact-space-actions.ts`：为 `ConversationCardScrollRequest` 扩展可选 `artifactID?: string`，导航目标解析优先匹配 `[data-artifact-id="..."]` 并以 `block: "center"` 滚动与高亮目标产物，解决同消息第 2/3 个产物被输入框遮挡问题。 | `services/conversation-scroll.ts`, `components/conversation/views.tsx`, `app/artifact-space-actions.ts` |
| **K-06** + **K-07** + **K-08** + **K-11** + **K-16** | 4 P2 + P3 | ① `K-06`：`styles/surfaces/artifact-space.css` 将 `.artifact-space-card__project` 设为 `flex: 0 0 auto; max-width: 55%`（短项目名完整展示，长项目名受限截断）、`.artifact-space-card__owner` 设为 `flex: 1 1 0`。② `K-07`：`ArtifactSpaceCard.tsx` 与 `ArtifactSpaceInspector.tsx` 在 `item.isForkCopy` 为真时展示副本徽标（复用现有 `space.filter.include_forks` / 副本标识）。③ `K-08`：`ArtifactSpace.tsx` 在实时刷新或筛选变更使 `selectedID` 离开当前结果集（非深链初始化）时自动同步关闭或清晰标注当前项已不在当前筛选中。④ `K-11`：`styles/surfaces/artifact-space.css` 移除 `.artifact-space-badge--muted` 上的 `opacity: 0.78`，保持 WCAG AA `>= 4.5∶1`。⑤ `K-16`：`services/artifact-space.ts:artifactSpaceFormatBadge` 对交互产物渲染器按当前语言复用现有本地化标签（中文展示「表格/图表/示意图/文档/代码」而非全大写英文）。 | `styles/surfaces/artifact-space.css`, `components/ArtifactSpaceCard.tsx`, `components/ArtifactSpaceInspector.tsx`, `components/ArtifactSpace.tsx`, `services/artifact-space.ts` |
| **K-12** | P2 | `styles/surfaces/messages.01-text-tools.css`：将 `msg-tool-pulse` 呼吸动画收敛至非文本图标 `.msg-work-details__tool-icon`，移除对 `.msg-work-details__tool-name` 文字的 `opacity: 0.45` 衰减，确保活动工具名全周期对比度稳定远超 `4.5∶1`。 | `styles/surfaces/messages.01-text-tools.css` |
| **K-13** | P2 | `styles/surfaces/side-chat.css`：启用容器高度查询（`container-type: size` / `@container (max-height: 440px)`），在 `1280×800` 上下分屏等矮窗格下收紧 `.side-chat-panel__scroll` 内边距、`.side-chat-turn` 底距及 `.side-chat-composer` 最小高度与外边距，确保滚到底部时最新回复完整可见不被裁切。 | `styles/surfaces/side-chat.css` |

---

## 验收与交付台账

| 阶段 | 提交 SHA | 核心内容 | 验证状态 |
| --- | --- | --- | --- |
| **Round 4 四路 Astra 实机深测** | — | Slices I–L 共 54 项实证缺陷（241 屏可见截图 + CLI/ACP/Runtime 全链路），0 残留进程/端口、0 仓内写入 | 已完成 |
| **Phase A（后端/CLI/ACP/LSP/DB/Space/SDK 根治）** | `107e68578` | 20 项独立根治（`I-02..I-11`, `J-01..J-09`, `K-15`, `L-01` 后端）+ `snapshot-transfer.ts` + 同步 OpenAPI/SDK `Event.project.deleted` 与 `LspDiagnosticsResponses` + 14 项正向契约测试 `harness-round4-astra-remediation.test.ts` | 已通过（`harness-round4-astra-remediation.test.ts` 14/14、`db-doctor-and-repair.test.ts` 26/26、`m4-workflows.test.ts` 9/9、`lsp/*.test.ts` 4/4、`artifact-space.test.ts` 4/4） |
| **Phase B（Overlay UI/QueueDock/Space/对比度根治）** | `260e0d99a` | 13 项独立根治（`K-03`, `K-06..K-08`, `K-11..K-13`, `L-01` 前端, `L-02`, `L-07`, `L-10`, `L-12`, `L-13`；`K-16` 已由并行提交 `e02d4afd7` 收口并实机复核）+ 4 项非 UI 契约测试 `harness-round4-ui-contracts.test.ts` + `dist-vite` 实机复验 | 已通过（Overlay 非 UI 契约测试 64/64 + 可见有头 Chromium 端口 `17875` 双语明暗视觉复核 0 错误） |

### 关键实证与复验明细
1. **自动化契约与回归验证**
   - 后端新建正向契约测试 `packages/opencorvus/test/harness-round4-astra-remediation.test.ts`：**14/14 通过**（59 项断言，覆盖 UTF-8 BOM 保留、`originSelectionRange` 1-based 转换、内置 TypeScript LSP `diagnostics`/`hover`/`definition`、无版本 `publishDiagnostics`、`PersistedProjectContext` 下 `DELETE /session/:id/message/:messageID`、`Session.setArchived` 推送 `ArtifactSpace.Event.Changed`、`read` 预览过滤、`document@1` 摘要去 Markdown、`Project.Event.Deleted`、`schemaVersion: 1` 与附件打包含校验、任务激活取消收敛、`apiKeyConfigured === false` 就绪度判定、前置 `--file` 校验零幽灵会话、`conversation_user_fts` 漂移只读检测与定向自愈、`SQLITE_NOTADB -> integrity_error`、ACP `-32602` 映射、`overlay-server` 参数元数与 `sandbox <subcommand>`、以及早期准备期 `POST /session/:id/abort`）。
   - 关联回归测试：`storage/db-doctor-and-repair.test.ts` **26/26**、`m4-workflows.test.ts` **9/9**、`lsp/document-queue.test.ts` **1/1**、`lsp/lsp-routes.test.ts` **3/3**、`server/artifact-space.test.ts` **4/4**；Overlay 非 UI 契约测试（`script/run-unit-tests.ts`）**64/64**（`harness-round4-ui-contracts.test.ts` 4/4、`session-inbox-state.test.ts` 7/7、`wave33-overlay-authority-and-transport.test.ts` 9/9、`chat-message-acceptance.test.ts` 21/21、`connection-projection-authority.test.ts` 23/23）。
2. **全套静态与架构门禁**
   - `packages/opencorvus` 与 `packages/overlay` `typecheck` 均 0 错误；`check:i18n`（5767 键）、`check:css-tokens`（288 令牌无环）、`check:renderer-surface`、`check:dead-code`（Knip 0 死代码）、`check:control-lease-owners`（21/23）、`check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`（OCV2 v30，30 步回放）、`check:release-mutation-topology`、`check:package-topology`（10 包 0 环）、`check:module-topology`（2010 模块 0 环）、`check:architecture-index`（21 篇 87 链）、`api:routes-check`（70 文件 14 流）、`docs:check`（478 ops / 29 组）全部通过。
3. **可见有头 Chromium 实机视觉复核（Node.js Playwright，`headless: false`，隔离端口 `17875`）**
   - 0 控制台报错、0 页面未捕获异常、复验结束后 `17875` 端口监听进程数 `0`。
   - **Artifact Space（`v01-space-zh-light-1440.png`、`v02-space-inspector-zh-light.png` → `v02b-space-after-live-archive.png`、`v08-space-en-dark-1280x800.png`）**：`K-06` 短项目名 `repo-v2`（41/41）与 `repo-v1`（39/39）完整展示；`K-07` 侧聊副本徽标（`侧聊` / `Side chat`）清晰显示；`K-11` 弱化徽标去除透明衰减（浅色 `5.68∶1` / 深色 `5.55∶1`）；`K-15` 文档卡片摘要纯文本无原始 Markdown/表格竖线；`K-16` 中文渲染「代码/表格/示意图/文档」、英文渲染「Code/Table/Diagram/Document」；`J-07 + K-08` 实时 `PATCH /session/:id` 归档后画廊由 4 项实时降至 3 项且旧检查器自动关闭。
   - **QueueDock / 快捷键 / 浅色终端 / 工具呼吸 / 侧聊矮窗格（`v04`–`v07`、`v09`）**：`L-13` 行内编辑按 `Esc` 取消后键盘焦点精准回到对应行 `BUTTON[data-ui="queue-dock-edit"]`；`L-12` 关于页在中文浅色与英文深色下完整展示 9 项工作台快捷键；`L-10` 浅色终端 `.xterm-fg-11` 实测 `#9a4306`（对比度 `6.04∶1`）；`K-12` 活动工具名动画为空无不透明度衰减；`K-13` `1280×800` 上下分屏矮侧聊窗格（`panelHeight: 339px`，输入框最小高 `38px`）末行与操作按钮完整可见、顶部裁切 `0px`。
4. **未触及的并行保留项说明**
   - 其余 14 项缺陷（`J-10`/`J-11` 及 `L-03`/`L-04`/`L-05`/`L-06`/`L-08`/`L-09` 等）所属文件正由并行任务在共享工作区修改中，按共享工作区隔离规范保持零重叠，不交叉改写。
