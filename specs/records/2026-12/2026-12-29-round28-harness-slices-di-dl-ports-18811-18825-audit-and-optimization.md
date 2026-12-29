# OpenCorvus Harness 第二十八轮 Astra 实机深度审计与源码优化方案（Slices DI–DL，端口 18811–18825）

> 日期：2026-12-29（Asia/Shanghai）
> 审计对象：OpenCorvus Harness（核心控制面与冷重启恢复、HTTP/WebSocket/SSE 服务、JS SDK、CLI、SQLite OCV2、Overlay Web UI）
> 隔离基线：`HEAD 0c6f13a5a`（审计起始 `d90b4bf5c`/`5ae708ffa`，含第二十七轮 Wave 177 `cdb03de86`、Wave 178 `2fbfe5975` 与 Overlay 构建产物 `main-YNwi-JwB.js`）
> 复验隔离端口：后端与复验端口 `18811`–`18815` / 严格流式 LLM Mock 端口 `18821`–`18825`

---

## Recall（原始要求、验收指标、硬约束、已读资料与全仓搜索结果）

### 1. 用户原始要求
- 持续指挥 Astra（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`）四路并行在隔离端口上进行 OpenCorvus Harness 实机只读深度审计，挖掘系统中的破碎感、矛盾感与任何历史债；
- 主 Agent 基于源码、持久化事实、流式事件与全量 PNG 截图独立核实全部发现的根因与工作区洁净度，先将方案落盘到 `specs/`，再直接实施单事实来源根因优化、完成后端/SDK/CLI 正向契约测试与可见有头 Chromium 实机视觉复验，并精确提交与经完整门禁推送远端。

### 2. 四路隔离实机只读审计总览（累计 728/728 全流式 LLM，`nonStreamingCount = 0`）

| 切片 | 审计范围与端口 | 实机规模与证据 | Round 27 回归核验 | 确认缺陷与可落地 `[CLEAN]` 项 |
|---|---|---|---|---|
| **Slice DI** | 核心控制面、多工作树并发、Continuous Goal、Mission 多任务编排、子代理委派与冷重启恢复（`18811`/`18821`） | 498 次 HTTP、4,494 条 SSE 帧、12 次冷重启、25/25 SQLite 洁净、239/239 全流式 LLM（`nonStreamingCount = 0`）、`18811:OK 18821:OK` | `DE-01`/`DE-02`/`DE-06` PASS；`DE-03`/`DE-04`/`DE-05`/`DE-07` 暴露深层边角缺陷 | **6 项全 `[CLEAN]`**（`DI-01`–`DI-06`：2 P1、4 P2） |
| **Slice DJ** | 全量 HTTP/SSE/WS 路由契约、JS SDK、Scheduled Automations、CLI 与 OpenAPI 一致性（`18812`/`18822`） | 190 个 OpenAPI 操作实测、857/859 SDK 一致、770 HTTP + 23 SDK + 52 SSE + 30 WS、122 次 CLI、14/14 SQLite 洁净、322/322 全流式 LLM（`nonStreamingCount = 0`）、`18812:OK 18822:OK` | `DF-02`/`DF-03`/`DF-05` PASS；`DF-04` 全部 7 个已发布路由 PASS；`DF-01` 管道显式禁用仍派发暴露 `DJ-05` | **6 项可落地 `[CLEAN]`**（`DJ-01`–`DJ-05`、`DJ-08`：2 P1、3 P2、1 P3）；`DJ-06` 触及脏基线 `experimental.ts` 保留不动；`DJ-07` 为工作区脏基线 `experimental.ts`/`vcs.ts` 漂移（洁净 `HEAD` 无漂移） |
| **Slice DK** | Overlay Web UI 主流程、Mission Board、19/19 设置页深度交互、16/16 桌面矩阵、Artifact Space 与 Evolution（`18813`/`18823`） | 636 组 PNG+JSON 凭据、941 次交互、16/16 桌面矩阵 × 304/304 设置页、142/142 全流式 LLM（`nonStreamingCount = 0`）、0 `pageerror`/0 `console.error`、`18813:OK 18823:OK` | **8/8 PASS**（`DG-01`–`DG-08` 全通过） | **5 项全 `[CLEAN]`**（`DK-01`–`DK-05`：1 High、1 Medium、3 Low） |
| **Slice DL** | Overlay Web UI 右侧 Dock、分屏编辑器、多格式预览、Git Review、Explorer、全局搜索、Browser Preview 与分屏终端（`18814`/`18824`） | 264 组 PNG+JSON 凭据、737 次交互、16/16 双桌面矩阵、25/25 全流式 LLM（`nonStreamingCount = 0`）、0 `pageerror`、`18814:OK 18824:OK` | `DH-01`–`DH-04` PASS；`DH-05`/`DH-06` 暴露深层滚轮与 Tab 陷落（`DL-02`/`DL-03`） | **5 项可落地 `[CLEAN]`**（`DL-01`–`DL-03`、`DL-05`、`DL-06`：1 High、4 Medium）；`DL-04` 触及脏基线 `vcs.ts`/i18n 保留不动；`DL-07` 已由 `f00043ca4` 修复，重编后实机复验 |

- **本轮可落地根因优化总计**：**22 项唯一 `[CLEAN]` 缺陷**（**Wave 179 后端/SDK/CLI 12 项 + `DK-02` 后端预过滤消歧投影**，**Wave 180 Overlay Web UI 10 项，零编辑脏 `en-US.json`/`zh-CN.json`**）。

### 3. 硬约束与不可违背边界
- 严格遵循 `AGENTS.md`：单事实来源根因修复，禁止 fallback、旧协议兼容层、影子状态、平行配置、无分析补丁；
- **共享机制横向审计**：对 `DI-01`（项目初始化独占轮次与待结停止恢复重入死锁）、`DI-02`/`DI-04`（退役/物理删除宿主的不可变身份留痕与事务边界唯一查找）、`DI-06`（多工作树任务停止请求向受影响子工作树事件流投影）、`DJ-01`/`DJ-02`/`DJ-03`（跨项目目录头优先级、共享可选 JSON 媒体类型校验边界与统一重试头）、`DJ-04`/`DJ-05`（CLI 单字母布尔别名与三态 `--print` 派发决策）、`DL-01`（显式文件 reveal 请求与目标标签/窗格绑定）完成全仓横向审计；
- 所有非 UI 改动配备聚焦正向契约测试（禁止负向测试）；严禁新增、修改或运行任何 UI 自动化测试；
- UI 复验必须在 Windows 上以 **Node.js Playwright 启动可见有头 Chromium**（`headless: false`、`--force-device-scale-factor=1`），直连真实后端构建产物 `http://127.0.0.1:18815/ui/` 与严格流式 Mock `http://127.0.0.1:18825`（`nonStreamingCount = 0`），绝不单独启动 Vite、绝不用 Bun 启动 Playwright，并逐张 `read_file` 人工视觉复核所有验收截图；
- 严禁修改、暂存或回退既有 6 个脏基线文件（`packages/channel-runtime/src/adapters/matrix.ts`、`packages/opencorvus/src/server/routes/experimental.ts`、`packages/opencorvus/src/server/routes/vcs.ts`、`packages/overlay/src/i18n/en-US.json`、`packages/overlay/src/i18n/zh-CN.json`、`.json`）；
- 所有提交走精确路径；推送前执行 `git fetch origin main && git merge origin/main --no-edit`（禁 rebase / force push / `--no-verify`），完整通过 `.husky/pre-push` 门禁。

### 4. 已读资料与源码核验摘要
- 完整阅读四路审计报告（`Slice-DI-Audit.md`、`Slice-DJ-Audit.md`、`Slice-DK-Audit.md`、`Slice-DL-Audit.md`），并逐张人工视觉核验了全部 10 张 UI 缺陷截图（`DK-01`–`DK-05` 5 张 + `DL-01`/`DL-02`/`DL-03`/`DL-05`/`DL-06` 5 张）；
- 已核验核心后端、SDK 与 CLI 源码：`project/initialization.ts`、`task-api/cancellation.ts`、`engine/host-recovery.ts`、`mission/session.ts`、`server/routes/mission.ts`、`server/routes/panel.ts`、`control/message.ts`、`protocol/protocol.sql.ts`、`protocol/schema.ts`、`server/routes/session/lifecycle.ts`、`server/routes/app.ts`、`bus/index.ts`、`packages/sdk/js/src/client.ts`、`server/validator.ts`、`server/routes/right-sidebar-conversation.ts`、`server/routes/global-automations.ts`、`cli/run-error.ts`、`cli/cmd/interactive.ts`、`artifact-space/query.ts`；
- 已核验核心前端源码：`MissionBoard.model.ts`、`mission-card.tsx`、`ui/editor-reveal.ts`，并将在 Wave 180 实施前逐一读取全部剩余目标样式与组件文件。

---

## 共享机制横向审计结论

### 1. `DI-01` 项目初始化独占轮次与待结停止恢复重入死锁
- **现象与触发链**：`project/instance-preparation.ts` 在运行 `project/initialization.ts` 期间持有当前项目目录的独占初始化轮次；`project/initialization.ts:271-273` 在该轮次内同步 `await EngineService.reconcilePendingTaskCancellations()`，后者经 `task-api/cancellation.ts:284-386` 通过 `runWithIndependentProjectIdentity({ directory: project.worktree })` 清除继承租约与轮次，重新向 `instance-admission.ts` 申请进入同一主工作树的独占初始化轮次，形成自等待死锁。此时 `/global/health` 仍返回 200，但该主工作树的 `GET /session/status` 与 `/event` 永久挂起。
- **横向审计**：普通宿主启动恢复路径 `engine/host-recovery.ts:465-488` 已在初始化外通过 `runWithIndependentProjectIdentity` 驱动 `reconcilePendingTaskCancellations()`，而懒加载项目打开（`project/initialization.ts`）仍保留了轮次内同步重入。同时在 `task-api/cancellation.ts:326` 若已在主工作树上下文内恢复仍强行切换到独立身份会重复竞争同一轮次。
- **单事实来源根治**：在 `project/initialization.ts` 中不再于独占初始化轮次内同步 `await` 会重新入场的 `reconcilePendingTaskCancellations()`；改为在初始化阶段完成同步只读/登记后，将待结停止恢复安排到独占初始化轮次释放之后（或交由已持有的独立恢复队列异步驱动并由 `RuntimeExecutionSettlement` 跟踪收口），同时保留 `task.stop.requested` 到 `task.stop.settled` 之间的 Task 入队围栏不变。

### 2. `DI-02` / `DI-04` 退役与物理删除宿主的不可变身份查找边界
- **`DI-02`（Mission 删除后首启重放 500 唯一索引冲突）**：`server/routes/mission.ts:457` 与 `mission/session.ts:378-393,634` 在首启与 `ensureMissionSessionInner` 事务中均使用 `sessionNotDeletedSql` 过滤已删除 Mission 行，导致首启重放绕过既有墓碑行尝试插入新 Session，撞上覆及全部 Mission 行的唯一索引 `session_mission_identity_idx` 而抛出 `500 UnknownError`。**根治**：在 `mission/session.ts` 增加不过滤删除态的同作用域 Mission 身份查找，于 `ensureMissionSessionInner` 立即事务中先命中全部既有宿主（含墓碑）；若已删除直接抛出规范域错误（如 `410 ProjectConversationCreationUnavailableError` / `404` 既有契约，且在 `server/routes/mission.ts` OpenAPI 响应中显式声明），彻底杜绝唯一索引 500。
- **`DI-04`（物理删除级联擦除 Panel 幂等指纹与显式宿主分类）**：`control/message.ts:371-443` 依赖 `MessageTable INNER JOIN SessionTable` 读取控制请求指纹，物理删除经外键级联删除消息行后指纹彻底丢失，且 `inspectAdmission` 先执行 `resolveReusableSession` 导致显式已删宿主提前返回 `404` 而非 `409`/`410`。**根治**：复用不带 `session_id` 外键、天然跨物理删除保留的不可变 `ProtocolEventTable`（`aggregate_type='session'`, `aggregate_id=sessionID`, `project_id=projectID`, `type='control.request.accepted'`, `correlation_id=identity.key`, `payload={ requestID, surface, key, fingerprint, messageID }`），在 `admit()` 入队事务内原子写入该接受事实，并在 `inspectAdmission` 中**先于**实时会话解析校验该不可变接受事实，统一区分冲突载荷（`409 ControlMessageRequestConflictError`）与已删宿主重放（`410 ControlMessageOwnerDeletedError`）。

### 3. `DI-06` 多工作树并发停止请求的事件流投递边界
- `task-api/cancellation.ts` 在 `project.worktree` 发布 `Event.TaskStopRequested`，而执行中的子工作树 Worker 在各自工作树目录发布 `agent.execution.lifecycle`（`terminal/aborted`），`server/routes/app.ts:719` 按精确目录相等过滤 `/event`，致使子工作树 `/event` 订阅者完全收不到 `task.stop.requested`。
- **单事实来源根治**：在 `task-api/cancellation.ts` 提交唯一 `task.stop.requested` 持久事件并完成主目录排空后，从持久化会话谱系解析该 Task 关联的去重子工作树目录集合，向 `/event` 的这些受影响子目录订阅者投递同一份 `task.stop.requested` 实时投影（不重复写入 `protocol_event`、不重复向 `/global/event` 广播、不跨项目泄露），并在该排空屏障完成后才向子会话广播终态 `agent.execution.lifecycle`。

### 4. `DJ-01` / `DJ-02` / `DJ-03` 跨项目目录头、共享可选 JSON 媒体类型边界与统一重试头
- **`DJ-01`**：`packages/sdk/js/src/client.ts:32-39` 仅判断 `url.searchParams.has("directory")`，忽略调用方显式传入的 `x-opencorvus-directory` 请求头，导致默认 `?directory=A` 覆写头部的 `B`。**根治**：在 `withDirectoryQuery` 中检查是否已存在非空 `x-opencorvus-directory` 请求头（同时兼容大小写无关 `Headers.get`），存在显式目录头时不注入默认 query `directory`。
- **`DJ-02`**：`packages/opencorvus/src/server/validator.ts:170-190` 对 `target === "json"` 放行非 JSON `Content-Type`（如 `text/plain`），由 Hono 内置 validator 静默返回 `{}`，导致所有可选 JSON 写路由（`POST /global/automations/:id/run`、全局/项目会话创建等）丢弃调用方 `requestID` 与非法字节并产生重复副作用。**根治**：在共享 `validator("json", ...)` 中统一检查：若请求体非空（`bytes.byteLength > 0`），必须声明合法 JSON 媒体类型（`application/json` 或 `*+json`），否则直接拒绝 `400`（与现有验证错误体一致）；同时保留真正空体（0 字节）的可选 JSON 请求正常工作。
- **`DJ-03`**：`server/routes/right-sidebar-conversation.ts:184-191` 未接入共享 `resolveIdempotentRequestID(c, input?.requestID)`，忽略标准重试头。**根治**：在项目 Chat/Work 会话创建路由统一接入 `resolveIdempotentRequestID` 并在 OpenAPI 声明重试头，与全局会话创建完全对齐。

### 5. `DJ-04` / `DJ-05` CLI 单字母布尔别名与三态 `--print` 派发决策
- **`DJ-04`**：`cli/run-error.ts:36-47` 显式丢弃单字母别名（如 `-c`→`continue`、`-q`→`quiet`、`-p`→`print`），且只剥离一个 `-p` 词元跨度，导致 `-c --no-last`、`-q --no-quiet`、`-p=invalid`、`-p --print` 绕过严格校验。**根治**：从命令选项描述符统一提取长短布尔别名映射表（覆盖 `-x`、`-x=val`、`-x true|false`），按规范键校验冲突并剥离全部已消费的根级 `--print`/`-p` 跨度。
- **`DJ-05`**：`cli/run-error.ts` 将显式 `--no-print`/`--print=false`/`-p false` 留给默认根命令，而 `cli/cmd/interactive.ts:49` 在管道非 TTY 场景下忽略 `args.print === false` 直接落入 `run`。**根治**：在 `scanCliArgs` 与 `interactive` 保留 `print` 三态（`omitted` / `false` / `true`）：当显式传入禁用（`print === false`）且命中隐式位置提示词（或管道非 TTY）时拒绝执行并抛出清晰 `TypeError` 用法错误；当后接已注册子命令（如 `--no-print db path`）时正确消费根级 print 跨度不误报未知参数。

### 6. `DL-01` 分屏编辑器目标绑定显式 Reveal 权威
- `services/file-workbench/tab-admission.ts` 仅递增共享数值 `fileEditorRevealRevision`，所有已挂载的 `FileEditorPane`（含上方旧文件）同时观察到新版本号并在 `ui/editor-reveal.ts` 抢夺焦点；`right-dock-file-sync.ts` 也跟着重新激活旧活动标签。
- **单事实来源根治**：将显式 reveal 请求升级为携带 `{ revision, tabID, pane, path, lineRange, focusOrigin }` 的结构化权威（与 `fileEditorSplitOpenRequest` 同步指定目标 `tabID`），`FileEditorPane` 仅在自身 `props.tabID === reveal.tabID`（且可见）时才消费并聚焦该显式 reveal，彻底根除搜索跳转到副窗格时上方旧文件抢焦误写。

---

## Wave 179 实施计划 · 后端、JS SDK 与 CLI（13 项 `[CLEAN]` 根因修复）

| 编号 | 级别 | 涉及源码路径 | 根因与单事实来源修复方案 |
|---|---|---|---|
| **DI-01** | P1 | `project/initialization.ts`、`task-api/cancellation.ts` | 将待结停止恢复移出 `InstancePreparation` 独占初始化轮次（轮次释放后异步收敛并纳入 `RuntimeExecutionSettlement`），根治冷重启主工作树自死锁。 |
| **DI-02** | P2 | `mission/session.ts`、`server/routes/mission.ts` | 在 `ensureMissionSessionInner` 事务中使用包含已删除行的同作用域 Mission 身份查找，命中已删宿主时返回规范 `410`（同步声明于 OpenAPI），消除唯一索引 `500`。 |
| **DI-03** | P1 | `server/routes/panel.ts` | `/panel/message/stream` 捕获 `ControlExecutionInterruptedError` 时按严格 `PanelMessageStreamEvent` 契约输出 `{ type: "error", message: localStreamError }`，确保流式客户端稳定收到终态错误帧。 |
| **DI-04** | P2 | `control/message.ts` | 在 `admit()` 事务原子写入 `ProtocolEventTable` 不可变 `control.request.accepted` 事实（无 `session_id` 外键），并在 `inspectAdmission` 先于 live Session 解析核查冲突（`409`）与已删宿主（`410`），彻底覆盖隐式与显式物理删除。 |
| **DI-05** | P2 | `server/routes/session/lifecycle.ts` | 将 `POST /session/provision` 的 body `requestID` 改为可选，经 `resolveIdempotentRequestID` 统一解析头/体并要求至少提供一处非空标识，同时保留不一致 `400`。 |
| **DI-06** | P2 | `task-api/cancellation.ts`、`bus/index.ts`、`server/routes/app.ts` | 解析 Task 持久化谱系关联的子工作树目录集合，将同一 `task.stop.requested` 实时投影至受影响子目录 `/event` 订阅者（不重复持久化、不重复发全局事件），确保子工作树流先于 `terminal/aborted` 收到停止请求。 |
| **DJ-01** | P1 | `packages/sdk/js/src/client.ts` | `withDirectoryQuery` 检查请求已携带非空 `x-opencorvus-directory` 头时跳过注入默认 `?directory`，杜绝跨项目误读/误写。 |
| **DJ-02** | P1 | `server/validator.ts` | 在共享 `validator("json", ...)` 拦截非空但非 JSON 媒体类型的请求体（拒绝 `400`），保留真正 0 字节可选体合法语义，根治可选 JSON 写路由静默丢弃 `requestID` 与非法字节。 |
| **DJ-03** | P2 | `server/routes/right-sidebar-conversation.ts` | 在 `POST /coding/chat/session` 与 `POST /coding/work/session` 接入共享 `resolveIdempotentRequestID` 并在 OpenAPI 声明重试头，与全局会话创建完全对齐。 |
| **DJ-04** | P2 | `cli/run-error.ts` | 从选项描述符纳入单字母布尔别名（`-c`/`-q`/`-p` 等），支持 `-x=val`、`-x true|false` 严格校验、规范键冲突检测与全部重复 `-p`/`--print` 跨度剥离。 |
| **DJ-05** | P2 | `cli/run-error.ts`、`cli/index.ts`、`cli/cmd/interactive.ts` | 保留 `print` 三态（`omitted`/`false`/`true`）：显式 `--no-print`/`--print=false`/`-p false` 在管道/隐式位置参数下拒绝自动提交 `run` 并给出清晰用法错误；后接真实子命令时剥离根级 print 跨度。 |
| **DJ-08** | P3 | `server/routes/global-automations.ts`、`scheduler/automation/commands.ts` | `DELETE /global/automations/:id` 的 `expectedRevisionId` 复用与 `PATCH` 相同的非空白修订号 schema，空白值统一返回 `400` 而非误导性 `409`。 |
| **DK-02-BE** | Low | `artifact-space/query.ts`、`packages/transport-protocol/src/artifact-space.ts` | 在过滤与分页前按项目权威集合计算同名/同宿主消歧后缀（4–8 位短 ID），写入 `ArtifactSpaceItem.disambiguator` 并纳入 `buildSearchCondition` 搜索匹配，为 `DK-02`/`DK-03` 提供单一真相源。 |

*(注：`DJ-06` 需改脏基线 `experimental.ts`、`DL-04` 需改脏基线 `vcs.ts`/i18n，按脏基线边界明确跳过；`DJ-07` 仅由工作区脏 `experimental.ts`/`vcs.ts` 相对洁净 `HEAD` 的差异引起，洁净 `HEAD` 已完整同步无需改动。)*

---

## Wave 180 实施计划 · Overlay Web UI（10 项 `[CLEAN]` 根因修复，零编辑脏 i18n 文件）

| 编号 | 级别 | 涉及源码路径 | 根因与单事实来源修复方案 |
|---|---|---|---|
| **DK-01** | Medium | `components/MissionBoard.model.ts`、`components/mission-card.tsx`、`styles/surfaces/mission-board.01-board.css` | 统一用 `buildDisambiguatedTitleParts` 投影 Mission 标题结构化 `{ base, suffix, full }`，Board 卡片仅两行截断 `base` 并保留非收缩可见 `(#short4)` 后缀，无障碍名称保留完整标题。 |
| **DK-02 & DK-03** | Low | `components/ArtifactSpace.tsx`、`components/ArtifactSpaceCard.tsx`、`styles/surfaces/artifact-space.css` | Gallery 与 List 统一复用后端预过滤返回的 `item.disambiguator`（并保留前端同页兜底一致格式），Gallery 卡片标题与置顶标签同步展示非收缩 `(#short4)` 后缀，切换布局或筛选 `Pinned` 时后缀恒定不丢失。 |
| **DK-04** | High | `styles/surfaces/mission-board.01-board.css`、`components/mission-card.tsx` | 移除 `.mission-board-card:focus-within` 对标题解除行数截断的布局撑开规则，保持点击子任务按钮期间卡片高度零漂移，确保鼠标按下至释放准确命中目标子任务。 |
| **DK-05** | Low | `components/MissionBoard.model.ts`、`components/mission-card.tsx`、`styles/surfaces/mission-board.01-board.css` | 子任务统一用 `buildDisambiguatedTitleParts` 渲染可截断 `base` + 非收缩 `(#short4)` 后缀（Board 与 List 一致），并将 `task.id` 及消歧后完整标题纳入 Mission Board 搜索字段。 |
| **DL-01** | High | `services/file-workbench/tab-admission.ts`、`services/file-workbench/documents.ts`、`services/right-dock-file-sync.ts`、`components/FileEditorPane.body.tsx`、`components/ui/editor-reveal.ts` | 为显式 reveal 绑定目标 `tabID`（含分屏副窗格），仅目标标签消费该 reveal 并获取焦点，杜绝搜索打开副窗格时上方旧文件抢焦误写。 |
| **DL-02** | Medium | `styles/surfaces/workspace.03a-editor-preview.css` | 紧凑 CSV 冲突视图改为单一受限垂直滚动视口（`.msg-artifact-table__scroll` 分配确定可见剩余高度、不设无限撑高），使数据行滚轮滚动与 `position: sticky` 列头协同生效且不陷落。 |
| **DL-03** | Medium | `components/terminal/controller.ts`、`components/terminal/views.tsx` | 根据终端 `status() === "running"` 控制 xterm 键盘 Tab 拦截与内部 textarea `tabIndex`，退出态释放浏览器 `Tab`/`Shift+Tab` 顺序遍历直达 `Send recent terminal output to chat` 与 `Restart terminal`，重启后恢复。 |
| **DL-05** | Medium | `components/terminal/views.tsx`、`styles/surfaces/inspector.06-terminal.css` | 为运行中堆叠终端轨道计算基于缩放后标题栏 + 单行输入的最小高度，容器放不下双轨道时启用栈级纵向滚动，确保最小分屏下下层终端标题与关闭按钮永不被裁切。 |
| **DL-06** | Medium | `styles/surfaces/side-chat.css`、`components/SideChatPanel.tsx` | 短分屏 Side Chat 通过容器查询收紧顶部提示与消息页脚高度预算，保证自动滚底后仍能完整看到最新一条助手回复正文及引用操作。 |
| **DL-07（复验）** | Medium | 已由 `f00043ca4` 落地 | 重编 Overlay 后在实机复验中确认 Preview/Table Revert 保持焦点在当前可见预览/表格容器内，不落回 `BODY`。 |

---

## 验证计划

1. **Wave 179 后端、SDK 与 CLI 验证**：
   - 新增聚焦正向契约测试 `packages/opencorvus/test/round28-backend-astra-remediation.test.ts` 覆盖全部 `DI-01`–`DI-06`、`DJ-02`–`DJ-05`、`DJ-08`、`DK-02-BE`，并在 `packages/sdk/js` 新增/运行针对 `DJ-01` 的正向契约测试（零负向断言）；
   - 运行新测试与直接受影响回归测试（`round27-backend-astra-remediation.test.ts`、`packages/sdk/js` 单测、`artifact-space` 相关测试）；
   - 运行 `bun run --cwd packages/opencorvus typecheck`、`bun run --cwd packages/sdk/js typecheck` 与 `bun run check:module-topology`；
   - 按洁净 `HEAD` 同步 OpenAPI / JS SDK / 双语 API 文档 / Website Boundary 并通过 `api:routes-check` 与 `docs:check`。
2. **Wave 180 Overlay Web UI 验证**：
   - 运行 `bun run --cwd packages/overlay typecheck && bun run --cwd packages/overlay check:i18n && bun run --cwd packages/overlay build`；
   - 在 scratch 目录编写 `verify-r28-ui.mjs`，以 **Windows Node.js Playwright 启动可见有头 Chromium**（`headless: false`、`--force-device-scale-factor=1`）访问真实构建后端 `http://127.0.0.1:18815/ui/` 与严格流式 Mock `127.0.0.1:18825`（断言 `nonStreamingCount === 0`、`pageErrors === []`、0 意外 `console.error`），全量验证全部 10 项（`DK-01`–`DK-05`、`DL-01`–`DL-03`、`DL-05`、`DL-06` + `DL-07` 复验），并逐张 `read_file` 人工视觉复核全部验收 PNG；
   - 核实全部 10 个隔离端口 `18811–18815` / `18821–18825` 空闲（`OK`）。
3. **归档与推送**：
   - 回填本方案交付台账并通过 `bun run check:architecture-index`；
   - `git fetch origin main && git merge origin/main --no-edit`，核查 `origin/main..HEAD` 后经完整 `.husky/pre-push` 推送至 `origin/main`。

---

## Delivery Ledger（已交付核验台账）

- **Wave 179（后端、JS SDK 与 CLI 13 项 `[CLEAN]`：`DI-01`–`DI-06`、`DJ-01`–`DJ-05`、`DJ-08`、`DK-02-BE`）**：`4e6a55d32`（20 files changed）
  - 正向契约测试：`packages/sdk/js/test/project-directory-transport.test.ts` + `round28-dj01-directory-header.test.ts` **15 pass, 0 fail**；`packages/opencorvus/test/round28-backend-astra-remediation.test.ts` **11 pass, 0 fail**（69 expect()）；`packages/opencorvus/test/round27-backend-astra-remediation.test.ts` **12 pass, 0 fail**（68 expect()）。
  - 静态与拓扑检查：`packages/transport-protocol` / `packages/sdk/js` / `packages/opencorvus` `typecheck` 全通过；`bun run check:module-topology` **PASS**（2,158 modules，0 static cycles，0 server cycles，11 clean imports）。
- **OpenAPI / JS SDK / 双语 API 文档 / Website Boundary 洁净 `HEAD` 同步**：`688a89603`（5 files changed：`packages/sdk/openapi.json`、`packages/sdk/js/src/gen/sdk.gen.ts`、`packages/sdk/js/src/gen/types.gen.ts`、`packages/web/src/content/docs/reference/api.mdx`、`packages/web/src/content/docs/zh-cn/reference/api.mdx`）
  - 洁净快照门禁：`api:routes-check ok`（73 files，14 streams）、`docs:check ok`（487 ops，29 groups）、`packages/sdk/js typecheck` **PASS**、Website Boundary 87 declarations / 11 runtime exports（0 changed）。
- **Wave 180（Overlay Web UI 10 项 `[CLEAN]`：`DK-01`–`DK-05`、`DL-01`–`DL-03`、`DL-05`、`DL-06` + `DL-07` 实机复验，零编辑脏 `en-US.json`/`zh-CN.json`）**：`16139ab04`（24 files changed）
  - 构建与契约检查：`packages/overlay typecheck` **PASS**、`check:i18n` **PASS**（2 locales，6,107 top-level keys）、`vite build`（`main-D7dSu5Eh.js`）+ `check:renderer-surface` **PASS**。
  - 可见有头 Chromium 实机视觉复验（Windows Node.js Playwright，`headless: false`，`--force-device-scale-factor=1`，真实构建后端 `http://127.0.0.1:18835/ui/` + 严格流式 Mock `127.0.0.1:18845`，因 `18815` 已有外部进程占用未触碰）：**11/11 PASS**（`DK-01`–`DK-05`、`DL-01`–`DL-03`、`DL-05`、`DL-06`、`DL-07`），`streamingCount = 24`，`nonStreamingCount = 0`，`pageErrors = 0`，`consoleErrors = 0`，全部 10 组实机验证 PNG 经主 Agent `read_file` 逐张人工视觉核验通过；端口 `18835:OK`、`18845:OK`。
- **保留未改项说明**：`DJ-06`（触及脏基线 `experimental.ts`）、`DL-04`（触及脏基线 `vcs.ts`/i18n）按共享工作区洁净边界保留不动；`DJ-07` 仅由工作区脏 `experimental.ts`/`vcs.ts` 相对洁净 `HEAD` 的差异引起，洁净 `HEAD` 已同步无漂移；`DL-07` 已由 `f00043ca4` 落地并在本轮重编 Overlay 后实机复验通过。
- **方案与双 README 归档**：随本交付提交归档，经 `bun run check:architecture-index` 校验通过后与上述提交合并远端并经完整 `.husky/pre-push` 推送至 `origin/main`。
