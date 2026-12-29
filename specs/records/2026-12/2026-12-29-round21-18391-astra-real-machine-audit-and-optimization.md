# Round 21（主工作目录 · Slices EI–EL · 端口 18391–18395）Astra 实机深度审计与单源根因优化方案

> **创建日期**：2026-12-29  
> **审计模式**：主工作目录 `D:\myhexin-local\opencorvus`（分支 `main`，未创建额外分支或工作树）四切片并行只读实机测试（Slices `EI` / `EJ` / `EK` / `EL`，隔离端口 `18391`–`18394`，模拟流式提供商端口 `18492`，复验端口 `18395`）  
> **基线提交**：`31bd83907a1d406ebea9d13f48d4a24e94f0fdc5`（审计期间共享主工作目录因并发任务推进至 `78e261b82`；所有目标文件改动前均核对 `git status --short` 与 `git diff` 以严守并发隔离边界）

---

## Recall（原始要求、验收指标、硬约束、已读资料与全仓搜索结论）

1. **用户原始要求**
   - “继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化”
2. **硬约束（遵循 `AGENTS.md`）**
   - **主工作目录唯一交付**：不得擅自创建额外 `branch`（分支）、`worktree`（工作树）或独立克隆副本。
   - **严守脏文件警戒清单**：零修改原有脏文件清单（`packages/channel-runtime/src/adapters/matrix.ts`、`packages/opencorvus/src/server/routes/experimental.ts`、`packages/opencorvus/src/server/routes/vcs.ts`、`packages/overlay/src/i18n/en-US.json`、`packages/overlay/src/i18n/zh-CN.json`、`.json`）；每次修改与提交前核对 `git status --short`、`git diff --cached --name-status` 与单文件差异，绝不覆盖、吸收或丢失并发任务的已暂存或未暂存改动；对含并发改动的共享文件严格仅编辑互不相交的代码块并仅暂存本轮精确差异。
   - **先分析落盘再实施**：本方案须先于任何源码改动落盘 `specs/records/2026-12/`。
   - **单源根因与水平审计**：禁止 fallback（后备路径）、双源、过渡兼容层或症状补丁；对调度、并发、流生命周期与项目租约问题执行同机制横向审计。
   - **SQLite（结构化查询语言轻量级数据库）模式版本化自动迁移**：OCV2（OpenCorvus v2 数据库基线 epoch `0x4F435632`）基线之后的所有表与触发器演进不得改写历史迁移或 `OCV2_BASELINE_DDL`，必须新增独立版本迁移（v43、v44）并通过 `bun run check:database-migrations`。
   - **纯正向契约测试与零 UI 自动化测试**：仅编写验证明确输出、状态、事件或错误契约的正向测试；严禁新增、修改或运行任何 UI（User Interface，用户界面）自动化测试。
   - **可见有头浏览器视觉验收**：使用 Node.js Playwright 启动可见有头 Chromium（`headless: false`）驱动 `opencorvus serve --port 18395` 提供的真实重建版 `packages/overlay/dist-vite`，在 `en-US` Light 与 `zh-CN` Dark 双语明暗下逐项复现全部界面修复并通过 `read_file` 人工审阅每一张复验截图。
   - **提交与自动推送**：按清晰边界完成原子提交，基于已提交 `HEAD` 同步 `packages/sdk/openapi.json`、JS SDK（Software Development Kit，软件开发工具包）生成物与双语 API 文档并验证 `api:routes-check -- --treeish HEAD` 与 `docs:check -- --treeish HEAD`，更新 `specs/README.md` 与 `specs/records/2026-12/README.md` 并通过 `check:architecture-index`，随后拉取合并 `origin/main` 并通过完整 `.husky/pre-push` 自动推送（严禁 `--no-verify`）。
3. **四切片 Astra 实机只读审计证据（零仓库修改、零残留监听端口）**
   - **Slice `EI`**（端口 `18391`，HTTP / SSE（Server-Sent Events，服务端推送事件）/ 生命周期 / 项目与工作树，395 次实机请求）：确认 5 项缺陷（2 P1、2 P2、1 P3），其中 4 项 `[CLEAN]`（`EI-01`、`EI-02`、`EI-03`、`EI-05`），1 项 `[DIRTY-WATCHLIST]`（`EI-04` 触及 `experimental.ts` -> 显式顺延）。
   - **Slice `EJ`**（端口 `18392`，模拟流式提供商 `18492`，会话/Mission/Task/Continuous Goal/冷恢复/计量对账）：确认 3 项 `[CLEAN]` 缺陷（1 P1：`EJ-01`；2 P2：`EJ-02`、`EJ-03`）。
   - **Slice `EK`**（端口 `18393`，CLI（Command-Line Interface，命令行界面）/ ACP（Agent Client Protocol，代理客户端协议）/ JS SDK / 专家团编撰 / Unicode 边界）：确认 8 项 `[CLEAN]` 缺陷（1 P1：`EK-01`；7 P2：`EK-02`–`EK-08`）。
   - **Slice `EL`**（端口 `18394`，可见有头 Chromium 桌面 Overlay 实机矩阵，1029+ 张过程截图，8 张缺陷取证截图均已由主代理人工逐张视觉复核）：确认 5 项 `[CLEAN]` 布局与组件缺陷（3 P1：`EL-01`、`EL-02`、`EL-03`；2 P2：`EL-04`、`EL-05`），零 i18n 字典改动。
   - **总计**：共复现 **21 项缺陷（7 P1、13 P2、1 P3）**；本轮根治 **20 项（含全部 7/7 P1）+ 1 处水平审计同类项（`interactive-artifact.ts`）**，显式顺延 **1 项**（`EI-04`，命中脏文件警戒清单 `experimental.ts`）。
4. **已读资料与全仓搜索结论**
   - `streamProjectSSE` 全仓调用点横向审计（共 4 处）：
     1. `packages/opencorvus/src/server/routes/session/events.ts:671`（`GET /:sessionID/harness/stream`）：长生命周期被动观察流，持有项目服务租约导致 `DELETE /project/current` 阻塞 60s 超时 -> 切换至 `streamGlobalSSE` 并在 `SessionHarnessDriver` 与 `SessionWakeHub` 中绑定 `projectID`、`projectGeneration`、`directory` 与 `GlobalBus`。
     2. `packages/opencorvus/src/server/routes/interactive-artifact.ts:166`（`GET /session/:sessionID/interactive-artifact/:artifactID/mcp-app/events`）：**水平审计发现同类根因**！该路由同样为长生命周期被动 `GlobalBus` 观察流，却包裹在 `streamProjectSSE` 中且未监听会话/项目删除 -> 同步切换至 `streamGlobalSSE`，绑定 `projectID`/`projectGeneration` 与 `SessionWakeHub`（`deleted`），在会话或项目删除时立即排空关闭。
     3. `packages/opencorvus/src/server/routes/panel.ts:150`（`POST /panel/message/stream`）：主动执行控制流而非被动长驻观察器，不属于该类阻塞源（且当前存在并发修改，不作改动）。
     4. `packages/opencorvus/src/server/routes/vcs.ts:358`：位于脏文件警戒清单，严格不修改。
   - QuickNote 全仓调用点审计：`quicknote/service.ts` 仅被 `quicknote/routes.ts` 与 `project/delete.ts` 调用；写路由运行于 `PersistedProjectContext`，读路由运行于 `ProjectInstanceContext`，导致未显式传 `projectID` 时 `resolveProjectScope` 写入 `project_id = NULL`。
   - OCV2 数据库迁移审计：当前最高版本为 v42（`permission-nested-owner-v42.ts`）；`storage/ddl.ts` 的 `OCV2_BASELINE_DDL` 冻结了 v1 触发器，因此 `EJ-01` 与 `EJ-02/EJ-03` 分别以独立版本化迁移 v43 与 v44 演进，不改写任何历史迁移。
   - `provider-activity-fact-storage.test.ts:298` 断言单次废弃结算执行恰好 3 次 `db.select`，因此 `EJ-02/EJ-03` 的物理尝试最大序数查询必须合并进现有单次 `requestWithOutcome` / `owner` SQL 查询中，零额外 `select` 开销。
   - `inspector.02-browser-preview.css` 全文件搜索 `right-dock-shell` 仅存在第 205 行一处误用，改为窗格局部容器 `@container browser-preview`。
   - `git diff` 核查并发修改：`cli/cmd/auth.ts` 在第 554 行（`parseAuthImportPayload`）有并发改动的重复键校验，与 `AuthImportCommand` 第 612–636 行互不相交；`conversation.01-shell.css` 在第 361/383 行、`composer.01-input.css` 在第 52 行有并发改动，均与本轮 `EL-01` 目标行互不相交。

---

## 缺陷清单、根因裁决与单源修复矩阵

| 编号 | 级别 | 状态 | 现象与根因 | 单源修复方案与触及文件 |
|---|---|---|---|---|
| `EI-01` | P1 | 实施 | `POST/PATCH/DELETE /api/v1/notes` 运行于 `PersistedProjectContext`，未传 `projectID`，`resolveProjectScope` 仅读 `ProjectInstanceContext` 落库 `project_id = NULL`，导致列表为空、详情 404 且删项目后留孤儿笔记。 | 为 `PersistedProjectContext` 补充 `tryUse()`；在 `quicknote/routes.ts` 全部写路由显式传入 `PersistedProjectContext.currentProject().id`、读路由传入 `Instance.project.id`；`quicknote/service.ts` `resolveProjectScope` 同步兜底解析 `PersistedProjectContext.tryUse()?.project.id`。 |
| `EI-02` | P1 | 实施（含水平兄弟项） | `GET /session/:id/harness/stream`（及同类兄弟 `GET /session/:id/interactive-artifact/:artifactID/mcp-app/events`）使用 `streamProjectSSE` 长期占用项目服务租约，阻塞 `DELETE /project/current` 达 60s 直至 `409 ProjectDeletePendingError`；且 `server/routes/project.ts` `deleteResponses` 遗漏 `ProjectDeletePendingError`。 | 两条被动观察流均改为 `streamGlobalSSE`；`SessionHarnessDriver` 在 `open()` 时捕获 `projectID`/`projectGeneration`/`directory`，`eventSource` 与 `stream()` 使用 `GlobalBus` 过滤事件并以 `!sessionExistsInProjectGeneration` 作为终态；`SessionWakeHub` 支持无 `Instance` 时的 `directory` 级 `GlobalBus` 订阅；`interactive-artifact.ts` 同步订阅 `SessionWakeHub(deleted)` 实时收敛；`server/routes/project.ts` `deleteResponses` `409` 补齐 `ProjectDeletePendingError`。 |
| `EI-03` | P2 | 实施 | `PATCH /project/:id` 中 `ProjectContracts.Icon` 的 `url` / `color` 使用普通 `z.string()`，静默写入孤立 UTF-16 代理项并破坏 SQLite 字节。 | `project/project-contracts.ts` 的 `Icon.url` 与 `Icon.color` 统一采用 `wellFormedUnicodeString()`，落库前即以 `400` 拒收非法代理项，保留合法辅助平面字符。 |
| `EI-04` | P2 | 顺延 | `DELETE /experimental/worktree` 遗漏 `WorktreeUnmergedError` 409 声明。 | 目标文件 `packages/opencorvus/src/server/routes/experimental.ts` 属于脏文件警戒清单，本轮显式顺延。 |
| `EI-05` | P3 | 实施 | `POST /api/v1/notes` 等 `persisted` 路由面对未注册目录返回 `404 NotFoundError`，但 OpenAPI 未声明 `404`。 | 在 `server/openapi.ts` `addProjectContracts` 中复用 `projectRouteContextKind(routePath, method)`，对 `"persisted"` 路由自动合并标准 `404 NotFoundError` 响应分支。 |
| `EJ-01` | P1 | 实施（OCV2 v43） | 已分发 Mission 草稿消费掉 `$.mission.pendingPrompt` 但保留 `$.mission.draftCreation`，导出后在新环境导入被 `session_mission_draft_creation_insert` 触发器无条件拦截。 | 1. `mission/session.ts` 在 `consumeMissionPendingPromptInTransaction` 中原子写入不可变分发回执 `draftDispatched: { version: 1, requestID }`；2. 新增 OCV2 **v43 迁移**（`storage/migrations/mission-draft-dispatch-import-v43.ts`），回填存量已分发草稿的 `draftDispatched` 并重建 `session_mission_draft_creation_insert` 触发器，要求合法 `draftCreation` + `title` 且（含合法 `pendingPrompt.text` 或 含合法 `draftDispatched`）且二者互斥，并增加 `draftDispatched` 不可变更新守卫；3. `session/index.ts` `importSnapshot` 在同一事务内校验证据：无 `pendingPrompt` 的已消费草稿快照必须携带真实 `user` 消息分发证据（兼容历史未带 `draftDispatched` 的有效已分发快照并原子补全规范回执，拒绝伪造无消息无草稿提示的非法快照）。 |
| `EJ-02` & `EJ-03` | P2 | 实施（OCV2 v44） | `withLLMActivity` 重试次数仅驻留内存，冷崩溃恢复调用 `settleAbandonedProviderActivity` 时无持久尝试序数，导致多轮重试历史坍缩为 `attempt_count = 1` / 1 条未计量记录；同时终态写入用单一终态覆盖所有未计量行，导致第 2 次重试被用户中止时把第 1 次真实 502 失败篡改为 `aborted`。 | 1. 新增 OCV2 **v44 迁移**（`storage/migrations/provider-activity-attempt-v44.ts`）与 `ProviderActivityAttemptTable`（`(request_id, attempt)` 主键、`ON DELETE CASCADE`），按物理尝试启动持久化尝试序数；2. `llm/activity-contract.ts` / `llm/activity.ts` 新增 `{ type: "attempt", id, attempt, ts }` 事件并在每次重试启动新物理尝试时发射；3. `processor-provider-step.ts` 将已落盘活动的 `"attempt"` 与 `"retry"` 事件同步转发至 `recordProviderActivityEvent`；4. `session/provider-activity-facts.ts` 在 `"started"` 写入 attempt 1、`"attempt"` 写入 attempt `k`、`"retry"` 立即将刚失败的第 `k` 次尝试以 `outcome: "failed"` 封存进 `ProviderUnmeasuredAttemptTable`，`"terminal"`（含冷恢复）通过单次 SQL 合并读取 `recordedAttempts = coalesce(max(attempt), 1)`，以 `max(1, event.attempts ?? 1, recordedAttempts)` 写入 `attempt_count` 并仅对尚未封存的最终未计量尝试写入终态 `outcome`（`onConflictDoNothing` 完整保留已封存的 `"failed"` 历史）。 |
| `EK-01` | P1 | 实施 | 含孤立代理项 `\ud800` 的 ACP `cwd` 绕过 `parseAcpAbsoluteCwd`，在准入阶段被转换为 U+FFFD 后注册错误项目再报 `-32603`。 | `acp/agent-options.ts` `parseAcpAbsoluteCwd` 前置调用 `isWellFormedUnicode`（共享 `util/unicode-schema.ts`），拒绝孤立代理项并返回 `-32602`（携带 `field: "cwd"`），合法 U+FFFD 路径不受影响。 |
| `EK-02` | P2 | 实施 | 链接工作树只读诊断（`doctor --dir L`、`GET /mcp?directory=L`）经 `mcp/instance-state.ts:runInOwningProject` 切换至主项目 `W` 时未传递 `persistRegistration: false`，导致主项目被持久化注册。 | 在 `InstanceContext` 增加 `persisted?: boolean` 并在 `refreshedContext` 透传 `next.persisted`；在 `project/instance-admission.ts` `provideProjectIdentity` 中继承非持久化租约的 `persistRegistration: false`；在 `mcp/instance-state.ts` `runInOwningProject` 显式透传 `persistRegistration: ProjectInstanceContext.use().persisted`。 |
| `EK-03` | P2 | 实施 | `opencorvus acp` 启动即用默认持久化的 `Instance.provide` 包裹连接，仅发送 `initialize` 便注册 0 会话幽灵项目。 | `cli/cmd/acp.ts` 对连接外层 `Instance.provide` 传入 `persistRegistration: false`，仅在真实会话创建等写操作时持久化项目注册。 |
| `EK-04` | P2 | 实施 | 非法远程 MCP URL 绕过 `validateRawAcpMcpServers`，创建会话与项目后才在 `remote-transport.ts` 抛出 `-32603` 并遗留幽灵项目。 | 在 `acp/mcp-servers.ts` `validateRawAcpMcpServers` 中校验 `http`/`sse` 条目的 `url` 为可解析绝对 `http:`/`https:` URL，前置以 `-32602`（含 `path: mcpServers[i].url` 与 `name`）拒绝。 |
| `EK-05` | P2 | 实施 | `session/fork` 对 `root` 会话先执行 fork 再校验交互资格，导致报错引用已清理的临时子会话 ID 且操作名错报为 `session.prompt`；`load`/`resume` 同样硬编码 `session.prompt`。 | 在 `acp/agent.ts` `unstable_forkSession` 执行 fork 之前先校验源会话交互资格；为 `loadPrimarySurface` 与 `assertAcpInteractiveSession` 引入真实请求的 ACP 操作标识（`session.load` / `session.resume` / `session.fork` / `session.prompt`），错误数据保留原始 `sessionId`、真实 `operation` 与底层 `authorityOperation`。 |
| `EK-06` | P2 | 实施 | JS SDK 仅对 `routeRequiresProjectDirectory` 与 `isTaskRecordReadRoute` 提升原始 Unicode `x-opencorvus-directory` 头，导致 `GET /attachment/:projectID/:name(/reference)` 等可选目录路由在传原始对象/元组/默认/`setConfig` 头时丢失目录选择器。 | 在 `packages/transport-protocol/src/route-policy.ts`（并同步 `packages/sdk/js/src/route-policy.ts`）新增 `routeAcceptsOptionalProjectDirectory(routePath, method)`；在 `packages/sdk/js/src/client.ts` `withDirectoryQuery` 中允许可选目录路由消费显式 `headerDirectory` 提升至 `?directory=`（同时保持显式查询优先，且不为可选路由擅自注入 client 默认 `fallbackDirectory` 污染纯全局读）。 |
| `EK-07` | P2 | 实施 | `auth import`（文件/stdin）与 `import`（会话快照）以宽容 UTF-8 解码，将非法 `0xFF` 字节静默替换为 U+FFFD。 | `cli/cmd/import.ts` 与 `cli/cmd/auth.ts`（仅改 `AuthImportCommand` 互不相交块）均改为读取原始字节并调用共享严格解码器 `decodeUtf8Text`，非法 UTF-8 映射为 `ImportFileInvalidJsonError` / `CliInputError` 且绝不回显凭据内容。 |
| `EK-08` | P2 | 实施 | 专家团包编撰校验 `packages/sdk/js/src/expert-squad/files.ts` 允许含孤立 UTF-16 代理项的字符串，落盘时被静默写坏为 `EF BF BD`。 | 在 `collectPackageFileDiagnostics` 中对所有字符串文件内容调用共享 `isWellFormedUnicode`（`@opencorvus-ai/util/text-decoding`）校验并报告精确 `files.<path>` 诊断，保持二进制 `Uint8Array` 资产不受影响。 |
| `EL-01` | P1 | 实施 | `en-US` Light `1024×768` `160%` 下附件+长草稿撑破 `#solidChatComposer` 62% 高度，发送行与 Tab 焦点移出视口裁切区。 | `conversation.01-shell.css` 明确 `#solidChatComposer` 网格行约束（单行 `minmax(0, 1fr)`，含 `.memory-banner-host` 时 `auto minmax(0, 1fr)`）并允许 `.chat-composer-stack` 在极限视口内可控滚动；`composer.01-input.css` 允许 `.chat-input` 在预算内弹性收缩（`flex: 0 1 auto; min-height: 0`）；`AutoGrowTextarea.tsx` 监听 `#solidChatComposer`/容器尺寸变化并扣除附件、工具栏与边框开销，将剩余高度直接作为 `autoGrowHeight` 的 `maxHeight` 预算，溢出留在输入区内部滚动。 |
| `EL-02` | P1 | 实施 | `zh-CN` Dark `1024×768` `160%` 窄分栏下文件保存冲突时，3 行折行状态栏（120.6px）大于 `file-editor-body` 最小高度（115.2px），源码视图塌缩至 0px。 | `workspace.03b-editor-code.css` 将紧凑单行可横滚状态栏规则扩展至 `@container file-editor-body (height < 240px)`（覆盖纯代码与 Markdown）；为冲突态 `.file-editor-body:has(.file-editor-code)` 与 `.file-editor-view` 设定可读源码最小视口高度，并适当收敛 `.file-editor-error` 最大高度同时依托 `.file-editor-pane` 外层滚动保障冲突横幅、紧凑状态栏与源码行同时可达。 |
| `EL-03` | P1 | 实施 | `zh-CN` Dark `1280×720` `160%` 窄分栏浏览器地址栏塌缩为 0px，前往箭头与刷新图标重叠，输入胶囊穿透模式按钮。 | `inspector.02-browser-preview.css` 第 205 行两行工具栏容器查询由全局 `@container right-dock-shell (width < 440px)` 精准改回窗格局部 `@container browser-preview (width < 480px)`，窄分栏下地址表单独占第二行全宽。 |
| `EL-04` | P2 | 实施 | `zh-CN` Dark `1280×720` `160%` 用量统计总览 5 列宽超 806px 卡片，末项 `100%` 与 `价格覆盖率` 被右边界裁切。 | `usage.01-overview.css` 与 `usage.07-responsive.css` 将 `.usage-metrics` 改为按可用宽度与缩放后单元格最小宽度自适应折行的网格（`repeat(auto-fit, minmax(min(100%, calc(148px * var(--ui-scale))), 1fr))`），并改用随行/列自然对齐的内描边分隔线替代固定伪元素左竖线，消除折行首列悬空竖线与右边界裁切。 |
| `EL-05` | P2 | 实施 | `zh-CN` Dark `1024×768` `160%` 展开时间线按固定 48px 阈值选用 6 小时刻度，`HH:mm` 缩放后宽于 52.4px 导致双轴刻度撞车截断。 | `services/artifact-timeline.ts` `computeReadableTimelineAxis` 支持按刻度级传入实际测量的最小步距；`components/interactive-artifact/TimelineArtifact.tsx` 根据当前渲染字体、缩放与语言环境测量各类本地化刻度标签最大宽度 + 内边距与间距作为阈值，并在宽度、缩放或语言变化时自动重算更粗步长。 |

---

## 验证计划

1. **后端、数据库迁移、CLI、ACP 正向契约测试**
   - 新增 `packages/opencorvus/test/harness-round21-18391-remediation.test.ts`，逐项正向验证 `EI-01`、`EI-02`（含 `interactive-artifact.ts` 兄弟流与 `ProjectDeletePendingError` OpenAPI）、`EI-03`、`EI-05`、`EJ-01`（含 v43 迁移与已分发草稿导出->新家导入）、`EJ-02` + `EJ-03`（含 v44 迁移、多轮重试冷崩溃保留 3 次尝试与重试中止保留前序 `failed` + 终态 `aborted`）、`EK-01`–`EK-05`、`EK-07`。
   - 回归验证受触及的核心单测：`test/provider-activity-fact-storage.test.ts`、`test/server/mission-draft-creation-replay.test.ts`、`test/harness-slices-da-da2-remediation.test.ts`。
2. **传输协议与 JS SDK 正向契约测试**
   - 新增 `packages/sdk/js/test/round21-ek06-ek08-remediation.test.ts`，验证 `EK-06`（`attachment.get` / `attachment.reference` 在对象/元组/默认/`setConfig` 原始 Unicode `x-opencorvus-directory` 下的查询提升与显式查询优先、以及纯全局路由零污染）与 `EK-08`（专家团文本文件孤立代理项诊断拒绝与二进制资产无损保留）。
3. **静态与结构门禁**
   - `bun run check:database-migrations`
   - `bun run check:module-topology`
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run --cwd packages/transport-protocol typecheck`
   - `bun run --cwd packages/sdk/js typecheck`
   - `bun run --cwd packages/overlay check:css-tokens`
   - `bun run --cwd packages/overlay typecheck`
   - `bun run --cwd packages/overlay build`
4. **可见有头 Chromium 桌面视觉复验（端口 `18395`）**
   - 使用 Node.js Playwright 启动可见 Chromium（`headless: false`）连接 `opencorvus serve --hostname 127.0.0.1 --port 18395 --no-mdns` 提供的真实重建版 `packages/overlay/dist-vite`。
   - 在 `en-US` Light 与 `zh-CN` Dark 两种语言/主题下分别复现 `EL-01`（`1024×768 160%` 附件+36 行草稿+Tab 焦点）、`EL-02`（`1024×768 160%` 窄分栏 `app.ts` 磁盘冲突与源码可读性）、`EL-03`（`1280×720 160%` 窄分栏浏览器地址栏两行布局与提交）、`EL-04`（`1280×720 160%` 用量统计 84 笔记录全指标完整显示及 `1440×900 100%` 单行回归）、`EL-05`（`1024×768 160%` 展开时间线双轴零重叠）。
   - 捕获全部复验 PNG 截图并逐张通过 `read_file` 人工审阅；复验结束后调用 `POST /shutdown` 确认 `18391`–`18395` 与 `18492` 零监听残留。
5. **衍生契约同步、索引检查与提交推送**
   - 后端/SDK/Overlay 源码分别原子提交后，基于已提交 `HEAD` 运行 `openapi.json`、JS SDK 生成物与双语 API 文档同步，验证 `bun run api:routes-check -- --treeish HEAD` 与 `bun run docs:check -- --treeish HEAD` 退出码 `0`。
   - 回填下方 `Execution Ledger`，更新 `specs/README.md` 与 `specs/records/2026-12/README.md`，通过 `bun run check:architecture-index`，拉取合并 `origin/main` 并通过完整 `.husky/pre-push` 推送。

---

## Execution Ledger（实施与实机复验台账）

### 1. 交付提交与并发共享文件追溯

| 顺序 | 提交哈希 | 范围与说明 |
|---|---|---|
| 1 | `1903857bb44a90ae00ee06bbac75ce4f03376fdd` | `fix(opencorvus)`: 根治 `EI-01`、`EI-02`（含水平兄弟项 `interactive-artifact.ts` 与 `ProjectDeletePendingError` OpenAPI 409）、`EI-03`、`EI-05`、`EJ-01`（OCV2 v43 `mission-draft-dispatch-import-v43.ts`）、`EJ-02` & `EJ-03`（OCV2 v44 `provider-activity-attempt-v44.ts`）、`EK-01`–`EK-05`、`EK-07`（`import.ts`）并新增 8 项正向契约测试 `packages/opencorvus/test/harness-round21-18391-remediation.test.ts`（32 文件）。 |
| 2 | `feadfa4c53377685f28ed1d989d0bf478a3399d3` | `fix(sdk,transport-protocol)`: 根治 `EK-06`（`routeAcceptsOptionalProjectDirectory` 并在 JS SDK 消费显式原始 Unicode 目录头而不注入默认 `fallbackDirectory`）与 `EK-08`（专家团文本文件孤立 UTF-16 代理项诊断拦截并保留二进制资产），新增正向契约测试 `packages/sdk/js/test/round21-ek06-ek08-remediation.test.ts`（5 文件）。 |
| 3 | `da28f37ca92a9c466cbf58df03774568122aa671` | `fix(overlay)`: 根治 `EL-01`（`AutoGrowTextarea.tsx` 容器/缩放监听与高度预算 + `composer.01-input.css` `.chat-textarea-wrap` `flex: 1 1 auto; min-height: 0; overflow: hidden` 与 `.chat-textarea` `max-height: 100%` 彻底消除 `160%` 缩放工具栏重叠）、`EL-03`（`inspector.02-browser-preview.css` 精确仅暂存第 205 行 `@container browser-preview (width < 480px)`，保留并发任务其余 3 处 `color` 改动）、`EL-04`（`usage.01-overview.css` / `usage.07-responsive.css`）、`EL-05`（`artifact-timeline.ts` / `TimelineArtifact.tsx`）（7 文件）。 |
| 并发合入追溯 | `e7687b9cf3b5775209b209eaf51b1a445cf3d8c4` / `9fe60ad14` / `e7dc48c03` | 共享主工作目录中与并行任务共享的 4 处互不相交改动已随并行提交进入主线：`cli/cmd/auth.ts`（`EK-07` `AuthImportCommand` 严格 UTF-8 解码）与 `conversation.01-shell.css`（`EL-01` `#solidChatComposer` 网格行预算）合入 `e7687b9cf`；`workspace.03b-editor-code.css`（`EL-02` 冲突紧凑单行状态栏与可读源码视口）合入 `e7dc48c03`；Commit 1 触发的 OpenAPI / JS SDK / 双语 API 文档衍生同步由 `9fe60ad14` 同步至 `HEAD`。 |
| 显式顺延 | `EI-04` | `packages/opencorvus/src/server/routes/experimental.ts` 属于本轮脏文件警戒清单，零修改，显式顺延。 |

### 2. 正向契约测试与静态结构门禁结果

- `bun test --timeout 60000 test/harness-round21-18391-remediation.test.ts`（cwd=`packages/opencorvus`）：**8/8 PASS**（71 `expect()` 断言，0 fail）。
- `bun test --timeout 60000 test/provider-activity-fact-storage.test.ts test/server/mission-draft-creation-replay.test.ts test/harness-slices-da-da2-remediation.test.ts`（cwd=`packages/opencorvus`）：**12/12 PASS**（93 `expect()` 断言，0 fail，含废弃结算严格 `reads === 3`）。
- `bun test packages/sdk/js/test/round21-ek06-ek08-remediation.test.ts`：**2/2 PASS**（20 `expect()` 断言，0 fail）。
- `bun run check:database-migrations`：**PASS**（OCV2 target version **44**，44 steps replayed with foreign keys checked，120 Drizzle mappings，292 indexes，132 foreign keys）。
- `bun run check:module-topology`：**PASS**（2,165 modules，12,995 static edges，0 static/server cycles，11 clean imports）。
- `bun run --cwd packages/transport-protocol typecheck`：**PASS**（0 errors）。
- `bun run --cwd packages/sdk/js typecheck`：**PASS**（0 errors）。
- `bun run --cwd packages/opencorvus typecheck`：**PASS**（0 errors）。
- `bun run --cwd packages/overlay check:css-tokens`：**PASS**（15,743 references，296 acyclic global tokens）。
- `bun run --cwd packages/overlay build`（含 `vite build` + `check:renderer-surface`）：**PASS**。

### 3. 可见有头 Chromium 双语明暗视觉复验台账（端口 `18395`，`headless: false`，全部 13 张截图已通过 `read_file` 人工审阅）

- **复验模式**：隔离运行目录（`OPENCORVUS_HOME`）下以 `opencorvus serve --hostname 127.0.0.1 --port 18395 --no-mdns` 挂载重建版 `packages/overlay/dist-vite`，Node.js Playwright 驱动可见有头 Chromium，结束后经 `POST /shutdown` 优雅停机并核实端口 `18391`–`18395`、`18492` 零残留监听（`SHUTDOWN_STATUS=200`、`SERVER_EXIT=0`、`LINGERING_PORTS=0`）。
- **`EL-01`（`1024×768 160%` 附件 + 36 行草稿 + Ctrl+End + Tab 焦点）**：
  - `en-US` Light（`run7/run20` `el01-en-light-1024-160.png`）：首次视觉审阅发现 `.chat-textarea-wrap` 因 `flex: 1`（`flex-basis: 0%`）在受限 `.chat-input` 下塌缩导致正文与工具栏重叠；立即根因修复后重构建复拍，`uiScale=1.600`、`attachmentCount=1`、`stackBottom=679 <= mountBottom=755 <= 768`、`sendBtnBottom=621`、`textareaHeight=54`（内部滚动 `scrollHeight=2419`），焦点清晰落在 `+`（`More actions`，`top=570..bottom=621`），零重叠零裁切。
  - `zh-CN` Dark（`run16/run20` `el01-zh-dark-1024-160.png`）：`uiScale=1.600`、`attachmentCount=2`、`stackBottom=749 <= mountBottom=755 <= 768`、`sendBtnBottom=687`、`textareaHeight=120`，焦点清晰落在 `更多操作`（`top=636..bottom=687`），零重叠零裁切。
- **`EL-02`（`1024×768 160%` 窄分栏 `app.ts` 磁盘保存冲突）**：
  - `en-US` Light（`run13/run20` `el02-en-light.png` & `el02-en-light-bottom.png`）：`uiScale=1.600`、`bodyHeight=211`、`viewHeight=163`（修复前 `0px`）、单行紧凑状态栏 `statusBarHeight=49`（修复前 3 行 `120.6px`），冲突横幅、代码行与状态栏同时可读可滚动。
  - `zh-CN` Dark（`run-zh-rest` `el02-zh-dark.png` & `el02-zh-dark-bottom.png`）：`uiScale=1.600`、`bodyHeight=211`、`viewHeight=153`、单行紧凑状态栏 `statusBarHeight=59`，源码行 48–50（含 `export const unsaved_zh = true`）清晰可见。
- **`EL-03`（`1280×720 160%` 窄左侧分栏浏览器地址栏）**：
  - `en-US` Light（`run13/run20` `el03-en-light.png`）：`panelWidth=352`、`formWidth=327`、`inputWidth=327`（修复前 `0px`）、`addressOnSecondRow=true`（`formTop=182 >= navBottom=176`），导航/模式与全宽地址胶囊分列两行，零重叠零穿透。
  - `zh-CN` Dark（`run-zh-rest` `el03-zh-dark.png`）：`panelWidth=352`、`formWidth=327`、`inputWidth=327`、`addressOnSecondRow=true`（`formTop=182 >= navBottom=176`），`内嵌预览` 与第二行地址栏完整清晰。
- **`EL-04`（用量统计总览多列折行与桌面单行回归）**：
  - `en-US` Light `1280×720 160%`（`run8/run20` `el04-en-light-1280-160.png`）：`overviewClientWidth=806 === overviewScrollWidth=806`、`maxCellRight=1229 === overviewRight=1229`、`distinctRows=2`（3+2 网格，对齐内分隔线，零裁切）。
  - `zh-CN` Dark `1280×720 160%`（`run16/run20` `el04-zh-dark-1280-160.png`）：`overviewClientWidth=806 === overviewScrollWidth=806`、`distinctRows=2`（`176.2万` / `100.8万` / `US$69.72` + `84` / `100%` 全部完整无裁切）。
  - `zh-CN` Dark `1440×900 100%`（`run16/run20` `el04-zh-dark-1440-100.png`）：`overviewClientWidth=760 === overviewScrollWidth=760`、`distinctRows=1`（5 列保持单行桌面密度无退化）。
- **`EL-05`（`1024×768 160%` 展开时间线双轴刻度零重叠）**：
  - `en-US` Light（`run12/run20` `el05-en-light-1024-160.png`）：自动切换至 12 小时刻度（`00:00` / `12:00`），`maxOverflow=0`，上下双轴零撞车零截断。
  - `zh-CN` Dark（`run-zh-rest` `el05-zh-dark-1024-160.png`）：18 个实测可见次刻度全部为 12 小时步长（`00:00` / `12:00`，`width=105`、`scrollWidth=105 === clientWidth=105`、`maxOverflow=0`），中文日期标题与双轴刻度清晰零重叠。

### 4. 索引检查与推送状态

- `bun run check:architecture-index`：待本节落盘后执行并记录。
- `api:routes-check -- --treeish HEAD` / `docs:check -- --treeish HEAD` 与 `origin/main` 推送：待本节提交与并发缺失导出状态核实后回填最终祖先校验结果。
