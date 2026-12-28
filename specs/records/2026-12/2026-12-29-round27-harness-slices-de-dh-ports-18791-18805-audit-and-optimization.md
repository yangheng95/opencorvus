# OpenCorvus Harness 第二十七轮 Astra 实机深度审计与源码优化方案（Slices DE–DH，端口 18791–18805）

> 日期：2026-12-29（Asia/Shanghai）
> 审计对象：OpenCorvus Harness（核心控制面与多工作树调度、HTTP/WebSocket/SSE 服务、CLI、SQLite OCV2、Overlay Web UI）
> 隔离基线：`HEAD 2af1f3f8227ce3348698aac0007c8c0baf88484e`（构建前已重编 `packages/overlay/dist-vite`：`main-C8-Pv4vr.js`）
> 复验隔离端口：后端与复验端口 `18791`–`18795` / 严格流式 LLM Mock 端口 `18801`–`18805`

---

## Recall（原始要求、验收指标、硬约束、已读资料与全仓搜索结果）

### 1. 用户原始要求
- 持续指挥 Astra（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`）四路并行在隔离端口上进行 OpenCorvus Harness 实机只读深度审计，挖掘系统中的破碎感、矛盾感与任何历史债；
- 主 Agent 基于源码、持久化事实、流式事件与全量 PNG 截图独立核实全部发现的根因与工作区洁净度，先将方案落盘到 `specs/`，再直接实施单事实来源根因优化、完成后端正向契约测试与可见有头 Chromium 实机视觉复验，并精确提交与经完整门禁推送远端。

### 2. 四路隔离实机只读审计总览（`nonStreamingCount = 0`）

| 切片 | 审计范围与端口 | 实机规模与证据 | Round 26 回归核验 | 确认缺陷（全 `[CLEAN]`） |
|---|---|---|---|---|
| **Slice DE** | 核心控制面、多工作树并发、压缩/回退/归档删除与冷重启恢复（`18791/18801`） | 516 次 HTTP、6,974 条 SSE 帧、293/293 流式 LLM（`nonStreamingCount=0`）、4 次冷重启、61/61 SQLite 完整性洁净、`18791:OK 18801:OK` | `DA-01`/`DA-02`/`DA-04`/`DA-06` PASS；`DA-07` 250ms 限流高负载复现（`DE-07`）；`DA-03`/`DA-05` 扩展路由暴露 `DE-04`/`DE-06` | **7 项**（`DE-01`–`DE-07`：2 P1、4 P2、1 P3） |
| **Slice DF** | 全量 HTTP/SSE/WS 路由契约、CLI 契约、配置禁用态与 OpenAPI/SDK 校验（`18792/18802`） | 238 次 HTTP、168 次 CLI、9/9 SSE/WS、45/45 流式 LLM（`nonStreamingCount=0`）、8 次冷重启、11/11 SQLite 洁净、206/214 OpenAPI 响应通过、`18792:OK 18802:OK` | **11/11 PASS**（`DB-01`–`DB-11` 功能全通过，其中 4 处禁用配置响应体缺 OpenAPI 400 声明为 `DF-04`） | **5 项**（`DF-01`–`DF-05`：4 P2、1 P3） |
| **Slice DG** | Overlay Web UI 主流程、19/19 设置页矩阵、弹窗、双语 EN/ZH、键盘焦点与 125% 紧凑布局（`18793/18803`） | 502 组 PNG+JSON 凭据、679 次交互、16/16 桌面矩阵 × 19 设置页（304/304 访问）、126/126 流式 LLM（`nonStreamingCount=0`）、0 `pageerror`/0 `console.error`、`18793:OK 18803:OK` | **7/7 PASS**（`DC-01`–`DC-07` 全通过） | **8 项**（`DG-01`–`DG-08`：5 Medium、3 Low） |
| **Slice DH** | Overlay Web UI 右侧 Dock、分屏编辑器、多格式预览、Git Review、Explorer、全局搜索与终端（`18794/18804`） | 231 组 PNG+JSON 凭据、613 次交互、16/16 桌面矩阵、22/22 流式 LLM（`nonStreamingCount=0`）、0 `pageerror`、`18794:OK 18804:OK` | **5/5 PASS**（`DD-01`–`DD-05` 全通过） | **6 项**（`DH-01`–`DH-06`：1 High、5 Medium） |

- **去重后总计**：**26 项唯一 `[CLEAN]` 实证缺陷**（**Wave 177 后端与 CLI 12 项** + **Wave 178 Overlay Web UI 14 项**），0 项与既有 6 个脏基线文件或并发同行工作区文件重叠。

### 3. 硬约束与不可违背边界
- 严格遵循 `AGENTS.md`：单事实来源根因修复，禁止 fallback、旧协议兼容层、影子状态、平行配置、无分析补丁；
- **共享机制横向审计**：对 `DE-01/02/03/05`（Panel 控制面入队/归档/删除留痕/本地中断映射）、`DE-04/06`（全会话写路由幂等头与严格空查询）、`DE-07`（任务停止事件因果排空与子会话终态顺序）、`DF-01/02/03/05`（CLI 单一声明式选项扫描器）、`DH-01`（跨分屏编辑器的单标签磁盘重载与显式 reveal 所有权）完成全仓横向审计；
- 所有非 UI 改动配备聚焦正向契约测试（禁止负向测试）；严禁新增、修改或运行任何 UI 自动化测试；
- UI 复验必须在 Windows 上以 **Node.js Playwright 启动可见有头 Chromium**（`headless: false`、`--force-device-scale-factor=1`），直连真实后端构建产物 `http://127.0.0.1:18795/ui/` 与严格流式 Mock `http://127.0.0.1:18805`（`nonStreamingCount = 0`），绝不单独启动 Vite、绝不用 Bun 启动 Playwright，并逐张 `read_file` 人工视觉复核所有验收截图；
- 严禁修改、暂存或回退既有 6 个脏基线文件（`matrix.ts`、`experimental.ts`、`vcs.ts`、`en-US.json`、`zh-CN.json`、`.json`）以及任何同行并发修改；Wave 178 零改动 `en-US.json` / `zh-CN.json`；
- 所有提交走精确路径；推送前执行 `git fetch origin main && git merge origin/main --no-edit`（禁 rebase / force push / `--no-verify`），完整通过 `.husky/pre-push` 门禁。

### 4. 已读资料与源码核验摘要
- 完整阅读四路审计报告（`Slice-DE-Audit.md`、`Slice-DF-Audit.md`、`Slice-DG-Audit.md`、`Slice-DH-Audit.md`），并逐张人工视觉核验了全部 14 张 UI 缺陷截图（`DG-01`–`DG-08` 8 张 + `DH-01`–`DH-06` 6 张）；
- 已核验核心后端源码：`control/message.ts`、`server/routes/panel.ts`、`server/error-handler.ts`、`session/archive-target.ts`、`session/deletion-cleanup.ts`、`session/status.ts`、`server/routes/session/lifecycle.ts`、`server/routes/session/inbox.ts`、`task-api/cancellation.ts`、`bus/bus-durable-runtime.ts`、`bus/index.ts`、`cli/run-error.ts`、`cli/index.ts`、`cli/run-options.ts`、`server/routes/mcp.ts`、`server/routes/conversation-capability.ts`、`server/routes/skill.ts`；
- 已核验核心前端源码：`FileEditorPane.draft-actions.ts`、`ui/editor-reveal.ts`、`services/restore-archived-work.ts` 等，并将在 Wave 178 实施前读取全部 14 项前端目标文件后再修改。

---

## 共享机制横向审计结论

### 1. `DE-01` / `DE-02` / `DE-03` / `DE-05` Panel 控制面入队、归档、删除重放与终态错误分类
- **`DE-01`（缺失工作树拒绝后消息残留）**：`control/message.ts:161-210` 在调用方目录（如主仓）执行 `admit()` 并把用户 `Message` 落盘后，才在 `runOwned()` 的 `provideInitializedProjectExecution({ directory: controlSession.info.directory })` 验证目标执行目录，导致缺失 worktree 抛出 `400 ProjectDirectoryIntegrityError` 时已落盘的用户消息留在库中，待 worktree 恢复后被 `agent-loop` 吸入后续无关轮次。**根治**：在 `admit()` 确认未命中已有重放、准备落盘新用户消息之前，先通过 `provideInitializedProjectExecution({ directory: targetDirectory })` 校验并进入目标执行目录作用域，在事务边界重新核实目录完整性与会话状态；目录不可用时零消息落盘。
- **`DE-02`（已归档会话被 Panel 双传输执行新轮次）**：`control/message.ts:204-209` 写新消息事务未检查归档时间戳。**根治**：复用规范权威 `assertSessionExecutionNotArchivedInTransaction(db, session.id, inputID)`（来自 `session/archive-target.ts:31-48`），对新建执行立即拒绝（不阻断已有已完成回复的幂等重放），同步覆盖 `POST /panel/message` 与 `POST /panel/message/stream`。
- **`DE-03`（删除宿主后 Panel 幂等键重开）**：`control/message.ts:302-334` 用 `sessionNotDeletedSql` 过滤已删除宿主，既遮蔽了墓碑会话，也在物理删除后丢失键绑定。**根治**：
  1. 对墓碑保留宿主：移除 `lookupDurableControlRequest` 中的 `sessionNotDeletedSql` 过滤，命中已删除宿主时先校验指纹（冲突抛 `409 ControlMessageRequestConflictError`），一致则抛 `410 ControlMessageOwnerDeletedError`（与 `ProjectConversationCreationUnavailableError` 410 契约一致）；
  2. 对物理删除宿主：利用现有不可变 `ProtocolEventTable` / 持久化删除留痕机制（或 `SessionTable` 物理删除时对绑定 `controlRequest` 键写入最小化不可变身份墓碑记录而不保留正文），确保墓碑与物理删除两条路径均不可重开同一 `Idempotency-Key` 创建第二会话。
- **`DE-05`（本地中止与进程中断误报为 500/502 上游 Provider 错误）**：`control/message.ts:533-565` 将 `Message.AbortedError`（`MessageAbortedError`）与 `ProcessExecutionInterruptedError` 统一包装为 `ControlProviderError`（HTTP 502 `"Provider error (...)"`），且实时 `ExecutionCancellationError` 以未映射 `500 UnknownError` 逃逸。**根治**：定义单一 `ControlExecutionInterruptedError`（区分 `aborted` / `process_interrupted`，HTTP `409`，保留安全脱敏原因而非伪称上游 Provider 故障），在实时中止捕获与历史重放 `rethrowAssistantError` 两处走同一分类映射；`/panel/message/stream` 同步透出脱敏后的本地中断错误事件，严格保留 HTTP `502 ControlProviderError` 仅用于真实上游 Provider 故障。

### 2. `DE-07` 任务停止事件因果排空横向审计
- Round 26 为 `task-api/cancellation.ts:454-464` 增加了 250ms 竞态上限，但实机并发多工作树负载下 SQLite 持久出箱三阶段派发（`exact`/`wildcard`/`global`）耗时 697ms–978ms，导致子会话同步 `Bus.publish(Event.Status)` 再次在 `/event` 与 `/global/event` 超车 `task.stop.requested`；同时恢复加入既有停止波（`existingPending`）时也未等待原停止请求排空。
- **单事实来源根治**：在 `task-api/cancellation.ts` 维护按 `taskID` 索引的进程内活跃停止请求排空句柄（记录 `stopRequestedPub` 的 `Bus.waitForPendingPublication` 承诺，恢复加入同一 `taskID` 波次时复用同一句柄），并在发起 `requestTaskAgentLifecycleCancellation` 与 `SessionStatus.set`（涉及带 `taskID` 的终态 `terminal/aborted` 广播前）统一等待该纯进程内持久排空完成（仅涉及进程内 SQLite 阶段收据与本地内存订阅者派发、不阻塞外部网络，设置高安全上限 5,000ms 防死锁），彻底消除 `terminal/aborted` 超车 `task.stop.requested`。

### 3. `DF-01` / `DF-02` / `DF-03` / `DF-05` CLI 预解析单一真相源重构
- `cli/run-error.ts` 存在两套手工维护的分离扫描器（`resolveLeadingSubcommand`/`assertValidCliBooleanFlags` 与 `executionInvocation`），既漏掉了全局布尔 `--print-logs`（`DF-05`），又把别名 `--last` 与 `--continue` 扁平为独立键（`DF-02`），又无法消费分离式布尔值如 `--print-logs false` 与 `--print true`（`DF-01`/`DF-03`）。
- **单事实来源根治**：在 `cli/run-error.ts` 抽取单一声明式命令行扫描器（复用 `cli/run-options.ts` 描述符构建每命令别名→规范键映射，统一纳入全局选项 `print-logs`/`log-level`/`profile`/`help`/`version` 与命令级非布尔豁免 `stats.project`），一次扫描同时产出：规范命令/子命令、所有布尔选项规范取值及冲突校验、`--print` 完整词元跨度（仅当启用时切出并派发 `run`）、以及 JSON 错误输出协议判定。

### 4. `DH-01` 分屏编辑器单标签磁盘重载与显式 Reveal 所有权
- Revert 冲突时 `FileEditorPane.draft-actions.ts:501-506` 调用目录级 `observeFileEditorDiskChange(file.directory)` 导致所有干净兄弟分屏编辑器重建并重放已消费的 `revealRevision`，把焦点抢至上方无关文件。
- **单事实来源根治**：1) 在 `editor-reveal.ts` / `file-workbench.ts` 保证显式 `revealRevision` 仅被其目标标签消费一次，被动重载/重挂载绝不重放已消费的 reveal 抢焦；2) Revert 冲突时触发**当前文件/标签作用域**的磁盘重新读取（仅刷新冲突目标路径，不震荡无关兄弟文件），并在该次接受的重载完成后确定性将焦点交还给被 Revert 的编辑器（若用户主动移走焦点则尊重用户选择）。

---

## Wave 177 实施计划 · 后端与 CLI（12 项唯一 `[CLEAN]` 根因修复）

| 编号 | 级别 | 涉及源码路径 | 根因与单事实来源修复方案 |
|---|---|---|---|
| **DE-01** | P1 | `control/message.ts` | 在 `admit()` 落盘新用户消息前先经 `provideInitializedProjectExecution` 进入并验证目标执行目录，目录缺失直接 400 且零消息落盘。 |
| **DE-02** | P1 | `control/message.ts`、`server/routes/panel.ts` | 在 `admit()` 新消息落盘事务及非重放准入中复用 `assertSessionExecutionNotArchivedInTransaction`，拒绝已归档会话通过 `/panel/message` 与 `/panel/message/stream` 执行新轮次。 |
| **DE-03** | P2 | `control/message.ts`、`session/deletion-cleanup.ts`、`server/error-handler.ts`、`server/routes/panel.ts` | 保留 Panel 幂等键与已删宿主（墓碑与物理删除）的不可变绑定；冲突载荷返回 `409 ControlMessageRequestConflictError`，匹配重放返回 `410 ControlMessageOwnerDeletedError`，杜绝重开重复会话。 |
| **DE-04** | P2 | `server/routes/session/lifecycle.ts` | 在 `POST /session/provision`、`POST /session/:id/fork`、`POST /session/:id/side-chat` 统一接入 `resolveIdempotentRequestID`，校验头/体一致并将解析结果传入 fork/provision 权威。 |
| **DE-05** | P2 | `control/message.ts`、`server/error-handler.ts`、`server/routes/panel.ts` | 统一将本地中止（`ExecutionCancellationError`/`MessageAbortedError`）与进程中断（`ProcessExecutionInterruptedError`）映射为 `409 ControlExecutionInterruptedError`（实时与重放一致，流式透出脱敏本地错误），仅真实上游故障返回 `502 ControlProviderError`。 |
| **DE-06** | P2 | `server/routes/session/lifecycle.ts`、`server/routes/session/inbox.ts` | 为 `POST /session/:id/side-chat`、`POST /session/:id/inbox`、`POST /session/:id/inbox/resume`、`PATCH /session/:id`（并排查邻近 `inbox/:itemID` 与 `provision`）统一挂载 `validator("query", HttpEmptyQuery)`。 |
| **DE-07** | P3 | `task-api/cancellation.ts`、`bus/index.ts`、`session/status.ts` | 维护按 `taskID` 共享的停止请求持久排空屏障（覆盖新停止与恢复加入），在子会话中止与 `terminal/aborted` 状态实时派发前完成进程内持久出箱排空，消除高负载超车。 |
| **DF-01** | P2 | `cli/run-error.ts` | 统一解析 `-p`/`--print` 布尔词元跨度（支持 `--print true` / `--print=true` / `--print=false` / `--no-print`），切出完整跨度且仅启用时派发 `run`，禁止 `true` 混入用户提示词。 |
| **DF-02** | P2 | `cli/run-error.ts`、`cli/run-options.ts` | 从选项描述符构建命令作用域别名→规范键表（如 `last`→`continue`），按规范键检测矛盾布尔值并拒绝 `--continue --no-last` 与 `--continue=true --last=false`。 |
| **DF-03** | P2 | `cli/run-error.ts` | 合并命令/子命令识别、类型校验与 JSON 错误协议判定为单次扫描，正确消费全局布尔选项分离值（如 `--print-logs false`），使分离式与等号式在 `stats --project`、`doctor --json`、`agent list --json` 行为完全一致。 |
| **DF-04** | P2 | `server/error.ts`、`server/routes/mcp.ts`、`server/routes/conversation-capability.ts`、`server/routes/skill.ts` | 抽取共享项目配置写 400 响应声明（纳入 `Config.ProjectConfigDisabledError.Schema`），覆盖 `POST /mcp`、`DELETE /mcp/:name`、`PATCH /chat|work/capability`、`PATCH /skill/mount`、`POST /skill/mount/batch`、`POST /skill/import-file` 并按 `HEAD` 同步 OpenAPI / SDK / 双语文档。 |
| **DF-05** | P3 | `cli/run-error.ts`、`cli/index.ts` | 将全局声明的 `--print-logs` 纳入统一严格布尔表，拒绝 `--print-logs=invalid` 与 `--print-logs --no-print-logs`。 |

---

## Wave 178 实施计划 · Overlay Web UI（14 项唯一 `[CLEAN]` 根因修复，零编辑脏 i18n 文件）

| 编号 | 级别 | 涉及源码路径 | 根因与单事实来源修复方案 |
|---|---|---|---|
| **DG-01** | Medium | `services/restore-archived-work.ts`、`components/settings/ArchivePanel.tsx`、`services/work-ledger.ts`、`components/SessionForkLineagePill.tsx` | Archive 恢复/归档结算后向 `refreshWorkLedgerViews` 传入会话 ID、体验与 `forkSourceSessionID`（复用 rail 既有机制），同步刷新已选父会话选择投影与派生数，并失效旧派生列表缓存。 |
| **DG-02** | Medium | `components/settings/ArchivePanel.rows.tsx`、`ArchivePanel.results.tsx`、`styles/surfaces/settings.10-archive.css` | Archive 行投影使用 `formatLocalizedSessionTitleParts` 与碰撞消歧组合生成结构化 `{ base, suffix, full }`，渲染可省略 `base` + 非收缩 `suffix`，完整标题用于确认框、无障碍名与 tooltip。 |
| **DG-03** | Medium | `components/SessionForkLineagePill.tsx`、`styles/surfaces/header.css` | 派生切换菜单项使用 `formatLocalizedSessionTitleParts`，将编号后缀放入非收缩 span，仅省略基础标题。 |
| **DG-04** | Medium | `components/settings/scheduled-automations/list-projection.ts`、`views.tsx`、`styles/surfaces/automations.01-list-form.css` | 定时任务列表统一经 `buildDisambiguatedTitleParts` 投影结构化 `{ base, suffix, full }`，列表行保留非收缩 `(#short4)` 后缀。 |
| **DG-05** | Medium | `components/ArtifactSpace.tsx`、`ArtifactSpaceCard.tsx`、`styles/surfaces/artifact-space.css` | 将既有同标题/同宿主消歧后缀接入 Artifact Space 列表可见标题行（可省略 `base` + 非收缩 `suffix`），与置顶按钮无障碍名称保持同一真相源。 |
| **DG-06** | Low | `components/settings/scheduled-automations/list-projection.ts` | 基于未过滤全集计算的完整展示名（含 `(#short4)`）同步进入搜索匹配字段，使搜索短标识可直接命中且在单条结果时后缀稳定。 |
| **DG-07** | Low | `app/overlay-state.tsx`、`components/SidebarEvolution.tsx` | 当键盘从即将折叠并 `inert` 的侧边栏启动 Evolution（自进化）Dock 时，由 Dock 焦点权威在面板可见交互后把焦点平滑交接至 Dock 作用域控件或标题，保留关闭回焦逻辑。 |
| **DG-08** | Low | `components/App.chat-title.tsx` | `#chatViewTitle` 始终将标题主体包裹在 `.chat-title__base` 中（无后缀时渲染完整标题、仅条件渲染 `.chat-title__suffix`），消除无后缀长标题被硬裁且无省略号。 |
| **DH-01** | High | `components/FileEditorPane.draft-actions.ts`、`FileEditorPane.preview-state.ts`、`FileEditorPane.persistence.ts`、`services/file-workbench.ts`、`components/ui/editor-reveal.ts` | Revert 冲突仅刷新目标文件/标签的磁盘观测（不触发无关兄弟文件重建），同时记录已消费的 `revealRevision` 防止被动重挂载抢焦，确保重载后焦点留在被 Revert 的当前编辑器。 |
| **DH-02** | Medium | `services/project-html.ts`、`services/project-html.preview.ts`、`components/WorkspaceHtmlPreview.tsx` | 将 `projectHtml` 已解析的有效文档基准路径（含 `<base href>`）暴露给预览宿主，相对 GET 表单与 submitter 覆写复用与 `<a href>` 相同的有效基准路径解析。 |
| **DH-03** | Medium | `components/WorkspaceHtmlPreview.tsx` | 将失败横幅的 `Retry` 按钮可用性与文案绑定至依赖读取加载态（独立于 iframe `ready()`），缺失 CSS/JS 首屏失败后立即解除 `Retrying...` 并允许用户点击重试。 |
| **DH-04** | Medium | `styles/surfaces/workspace.02-editor-shell.css`、`styles/surfaces/workspace.03b-editor-code.css` | 将 Markdown Split 源码半区作为独立容器高度基准，在紧凑高度下确保 CodeMirror 查找/替换栏保留可见最小输入行且不压垮文档滚动区。 |
| **DH-05** | Medium | `styles/surfaces/workspace.03a-editor-preview.css` | 将 CSV 紧凑表格布局的 `@container` 高度断点改为锚定 `file-editor-body` 容器，确保冲突横幅存在时表头 + 至少一行可编辑数据 + 滚动条始终可见可滚。 |
| **DH-06** | Medium | `styles/surfaces/inspector.06-terminal.css` | 为短分屏已退出终端（含打开查找栏时）按终端 pane 可用高度启用可到达滚动/紧凑退出横幅布局，保证 `Restart terminal` 在 25% 分屏下仍完全可见且可点可键盘到达。 |

---

## 验证计划

1. **Wave 177 后端与 CLI 验证**：
   - 新增聚焦正向契约测试 `packages/opencorvus/test/round27-backend-astra-remediation.test.ts` 覆盖全部 12 项（`DE-01`–`DE-07`、`DF-01`–`DF-05`，零负向断言）；
   - 运行新测试与直接受影响回归测试（`round26-backend-astra-remediation.test.ts`、Panel/Session/CLI 相关单测）；
   - 运行 `bun run --cwd packages/opencorvus typecheck` 与 `bun run check:module-topology`；
   - 按洁净 `HEAD` 同步 OpenAPI / JS SDK / 双语 API 文档 / Website Boundary 并通过 `api:routes-check` 与 `docs:check`。
2. **Wave 178 Overlay Web UI 验证**：
   - 运行 `bun run --cwd packages/overlay typecheck && bun run --cwd packages/overlay check:i18n && bun run --cwd packages/overlay build`；
   - 在 scratch 目录编写 `verify-r27-ui.mjs`，以 **Windows Node.js Playwright 启动可见有头 Chromium**（`headless: false`、`--force-device-scale-factor=1`）访问真实构建后端 `http://127.0.0.1:18795/ui/` 与严格流式 Mock `127.0.0.1:18805`（断言 `nonStreamingCount === 0`、`pageErrors === []`、0 意外 `console.error`），全量验证 14 项（`DG-01`–`DG-08`、`DH-01`–`DH-06`），并逐张 `read_file` 人工视觉复核全部验收 PNG；
   - 核实全部 10 个隔离端口 `18791–18795` / `18801–18805` 空闲（`OK`）。
3. **归档与推送**：
   - 回填本方案交付台账并通过 `bun run check:architecture-index`；
   - `git fetch origin main && git merge origin/main --no-edit`，核查 `origin/main..HEAD` 后经完整 `.husky/pre-push` 推送至 `origin/main`。

---

## Delivery Ledger（实证交付台账）

- **Wave 177（后端与 CLI 12 项 `[CLEAN]`：`DE-01`–`DE-07`、`DF-01`–`DF-05`）**：
  - 提交：`cdb03de86`（`fix(opencorvus): Wave 177 Round 27 Astra backend & CLI remediation (DE-01..DE-07, DF-01..DF-05)`，15 files, `+1106/-169`）
  - 正向契约测试：`packages/opencorvus/test/round27-backend-astra-remediation.test.ts` **12 pass, 0 fail（68 `expect()` assertions）**；回归 `packages/opencorvus/test/round26-backend-astra-remediation.test.ts` **13 pass, 0 fail（118 `expect()` assertions）**
  - 静态门禁：`bun run --cwd packages/opencorvus typecheck` PASS（0 errors）；`bun run check:module-topology` PASS（2,155 modules, 0 static cycles, 0 server cycles, 11 clean imports passed）
- **OpenAPI / JS SDK / 双语 API 文档 / Website Boundary 同步**：
  - OpenAPI / JS SDK / 双语 API 文档已随 `8dc08e9cd`（`chore(sdk,docs): sync OpenAPI, JS SDK, and bilingual API docs after cdb03de86`）完整同步，并经清洁 `HEAD` 快照核验 `routes.ts`、`render-api-md.ts --check`、`generate-website-boundary.ts --check` 与 `module-topology.ts`
- **Wave 178（Overlay Web UI 14 项 `[CLEAN]`：`DG-01`–`DG-08`、`DH-01`–`DH-06`，零修改脏 i18n 文件）**：
  - 提交：`2fbfe5975`（`fix(overlay): Wave 178 Round 27 Astra Web UI remediation (DG-01..DG-08, DH-01..DH-06)`，23 files, `+419/-113`；含 `overlay-state.tsx` 实时派生计数变更联动刷新以统一覆盖归档恢复与外部/SSE 分支变动）
  - 静态构建门禁：`bun run --cwd packages/overlay typecheck` PASS（0 errors）、`bun run --cwd packages/overlay check:i18n` PASS（2 locales, 6,107 top-level keys）、`bun run --cwd packages/overlay build` PASS（`main-YNwi-JwB.js`，`renderer public surface check passed (1 assignment, 1 declared global)`）
  - 可见有头 Chromium 实机视觉复验（Windows Node.js Playwright，`headless: false`，`--force-device-scale-factor=1`，真实构建后端 `http://127.0.0.1:18795/ui/` + 严格流式 Mock `127.0.0.1:18805`）：**14/14 PASS**（`DG-01`–`DG-08`、`DH-01`–`DH-06`），`streamingCount = 14`、`nonStreamingCount = 0`、`pageErrors = 0`、`consoleErrors = 0`，全部 15 张实机 PNG 截图均经 `read_file` 人工视觉逐张复核无缺陷，退场核验 `PORT 18795: OK`、`PORT 18805: OK`
- **方案与双 README 归档**：随本交付提交归档（`bun run check:architecture-index` PASS），全部 10 个第二十七轮隔离端口（`18791–18795`、`18801–18805`）核验空闲（`OK`）。
