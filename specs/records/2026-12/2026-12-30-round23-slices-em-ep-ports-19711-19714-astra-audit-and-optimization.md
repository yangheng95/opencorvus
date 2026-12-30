# Round 23 · Slices `EM`–`EP`（Ports 19711–19714）Astra 实机深度审计与单源根因优化方案

## 一、Recall（原始要求、验收指标、硬约束与已核事实）

### 1.1 用户原始要求

> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 1.2 验收指标与硬约束

1. **工作区与 Git（分布式版本控制系统）治理（`AGENTS.md` 第六节）**：
   - 严格在主工作目录 `D:\myhexin-local\opencorvus` 的 `main` 分支工作，不创建额外分支或工作树。
   - 保留并发兄弟任务在工作区中的全部未提交改动（当前脏文件仅 `matrix.ts`、`experimental.ts`、`vcs.ts`、`en-US.json`、`zh-CN.json`、`specs/README.md`、`specs/records/2026-12/README.md`），不混入他人改动、严禁 `--no-verify` / `git reset` / `git clean` / `rebase`。
2. **架构与实现红线（`AGENTS.md` 第二节）**：
   - 仅修复真实根因，每项能力只保留单一实现与单一事实来源；禁止后备路径（fallback）、旧协议兼容层、影子状态、host 端流程门与合成消息。
   - 所有大语言模型（Large Language Model，LLM）交互必须严格流式（`stream: true`）。
   - 数据库结构及持久数据保持向后兼容，不要求清空数据库。
3. **测试与视觉验收（`AGENTS.md` 第三、四节）**：
   - 非用户界面（User Interface，UI）修复编写聚焦正向契约测试，不写负向测试、不写任何 UI/DOM（Document Object Model，文档对象模型）/Playwright 自动化测试。
   - UI 修复重新构建 Overlay 后，通过 Windows Node.js 启动可见有头 Chromium（`headless: false`，`deviceScaleFactor: 1`，`--force-device-scale-factor=1`）访问真实开发服务 `http://127.0.0.1:19715/ui`（配合端口 `19725` 严格流式模拟提供方），逐张高分辨率人工视觉复核 `EP-01`–`EP-05` 修复后截图。
   - 全量通过相关回归测试、类型检查、`check:i18n`、`check:css-tokens`、`check:module-topology`、`check:package-topology`、`check:architecture-index`、`check:control-lease-owners`、`generate-website-boundary.ts --check`、Overlay 构建与 `check:renderer-surface`，以及纯净 `HEAD` 的 OpenAPI/软件开发工具包（Software Development Kit，SDK）/双语应用程序编程接口（Application Programming Interface，API）文档同步检查（`api:routes-check` 与 `docs:check`）。
   - 结束时确认端口 `19711`–`19715`、`19721`–`19725` 监听数均为 `0`，自动拉取合并 `origin/main` 并经完整 `.husky/pre-push` 推送。

### 1.3 四路并行只读 Astra 实机审计汇总（Round 23 · Slices `EM`–`EP`）

四路只读 Astra 实机审计共执行 **1,079/1,079 严格流式模型调用（`nonStreamingCount = 0`）**、**6 次真实进程强杀（`taskkill /F`）与冷重启恢复**、**3,256 次实时 HTTP 请求**、**66 次真实 `@opencorvus-ai/sdk` 调用**、**62 次真实命令行界面（Command Line Interface，CLI）调用**、**6 组桌面显示矩阵与 86 张真实 Chromium 截图（人工高分辨率复核 24+ 张）**，零仓库写入、零残留进程与端口监听，共复现确认 **30 项**实机发现：

| 切片 | 隔离端口 | 审计范围与实机规模 | 复现项 | 审计报告产物 |
|---|---|---|---|---|
| `EM` | `19711` / `19721` | 执行引擎、Mission/Task/Delivery Slice、连续目标、子代理生命周期与强杀恢复（1,828 HTTP、299 SSE、662/0 流式、2 次强杀、5 轮 SQLite 完整性检查） | 9（3 P1 + 4 P2 + 2 P3） | `scratch/r23-slice-em/EM-audit.md` |
| `EN` | `19712` / `19722` | 隔离浏览器/Browser Preview、伪终端（PTY）与持久 Shell、文件/搜索/编辑/VCS/LSP 工具、Rollout 导出导入、记忆/快记与强杀恢复（369 HTTP、11 SSE、123/0 流式、2 次强杀、4 轮 SQLite 检查） | 8（3 P1 + 5 P2） | `scratch/r23-slice-en/EN-audit.md` |
| `EO` | `19713` / `19723` | 配置/服务商/认证、自进化（RSI）、技能/专家团/插件/MCP/通道、CLI（62 次）与真实 `@opencorvus-ai/sdk`（66 次）及强杀恢复（416 HTTP、260/0 流式、2 次强杀、3 轮 SQLite 检查） | 8（2 P1 + 4 P2 + 2 P3） | `scratch/r23-slice-eo/EO-audit.md` |
| `EP` | `19714` / `19724` | 桌面 Web UI（Windows Node.js Playwright 1.65.2 可见有头 Chromium，6 组英/中 × 明/暗 × 100%/125%/150% × 1440/1280/1024 矩阵，94 场景 86 PNG，643 HTTP 0 失败，34/0 流式，0 pageErrors/consoleErrors） | 5（5 Medium） | `scratch/r23-slice-ep/EP-audit.md` |

### 1.4 针对当前 `HEAD`（`dc912e7af`）的逐项甄别与主 Agent 复核结论

- 已由主 Agent 逐张高分辨率人工复核全部 5 张 `EP-01`–`EP-05` 缺陷截图（`48-dock-csv-md-split-light-en-1440.png`、`32-narrow-space-dark-en-1024-z150.png`、`91-narrow-space-inspector-dark-zh-1024-z150.png`、`33-narrow-settings-usage-dark-en-1024-z150.png`、`47-dock-code-editor-find-light-en-1440.png`），全部确认属实。
- 逐项核对 `dc912e7af` 主线源码与存量测试契约后甄别：
  - **已由上游主线收敛（1 项）**：`EM-04`（`continuous-goal/projection.ts:363-376` `activeGoalSessions()` 已补齐 `sessionNotDeletedSql` 与 `task.deleted` 过滤）。
  - **已有测试与 DDL 触发器锁定的设计契约（2 项）**：
    - `EM-05`（`continuous-goal-model-block.test.ts:410` 与 `continuous-goal.test.ts:1719` 明确锁定 Mission 关闭再重开后目标体保留历史暂停原因 `reason: "mission_closed"`，而 `x-opencorvus-goal-owner-boundary` 响应头表达当前拥有者是否仍受阻；本轮在 OpenAPI 响应头描述中澄清该契约语义，不破坏存量测试）。
    - `EM-08`（`packages/opencorvus/src/storage/ddl-messages.ts:501-503` 的 SQLite 触发器 `protocol_event_no_delete` 明确将 `protocol_event` 强制锁定为只追加、不可删除的领域事实日志，同时为 `session.deleted`/`task.deleted` 永久删除围栏提供底层权威依据；本轮验证后保留不可变事实约束，补充正向契约测试留证）。
  - **部分收敛、余量根因继续根治（3 项）**：`EN-04`（归档时已释放浏览器且 `open` 已拦截，但 `rewind` 改盘及已打开浏览器的归档后操作仍开放）、`EO-01`（`PATCH /*/config` 已接入 `assertAutomationsSupportedByConfigTransition`，但 `DELETE /auth/:providerID` 仍绕过活跃定时任务检查，且配置删服务商未清理会话 `configOverlay`）、`EO-05`（`scope=global&directory=` 已拦截，但 `/events` & `/logs` 仍缺 `?directory=`，且 `PATCH /global/rsi/policy` 负数阈值仍穿过 Zod 产生持久操作并返回 `403`）。
  - **其余 24 项全部处于开放状态**，本轮一并按单源根因直接优化。

## 二、横向共享机制审计（安全边界、生命周期、调度恢复、传输契约）

1. **浏览器自控制面与私网 SSRF（Server-Side Request Forgery，服务端请求伪造）单源策略（`EN-01`、`EN-02`）**：
   - 将 `effectivePort` 与 `isSelfServerTarget(target, selfOrigin)`（覆盖精确源、环回互映 `*.localhost`/`127.0.0.0/8`/`[::1]`/`[::ffff:127.0.0.1]` 与通配绑定 `0.0.0.0`/`[::]` 同端口）收口进 `packages/opencorvus/src/browser/network-policy.ts`（`createBrowserNetworkPolicy` 闭包内），并新增 `OriginPolicy.self_origin`，在 `browserOriginDecision` 最前拦截自控制面来源。
   - `server/web-embed-probe.ts` 删除本地重复实现直接复用；`browser-use/service.ts` 删除 4 宿主硬编码列表改传 `self_origin: tryServerUrl()?.origin`；`browser-preview`（`url-identity.ts`、`routes/browser-preview.ts`、`evidence-runner.batch.ts`、`evidence-runner.batchScript.ts`）统一前置拦截自控制面与非环回私网/云元数据地址（如 `169.254.169.254`），并在无头 Playwright 侧通过 `page.route("**/*", ...)` 嵌入式阻断重定向与子请求。
2. **工作区 `.git` 内部边界全路径防护（`EN-03`）**：
   - 在 `packages/opencorvus/src/file/paths.ts` 引入与 `project/vcs.ts` 同源的 `.git` 路径段识别（`/^\.git[ .]*$/i`，含 Windows 尾随点/空格规整），统一在 `assertValidRelativePathComponents`、`assertAllowedFilePath`、`assertFileMutationPaths` 与 `source-content` 路径解析中拒绝，彻底消除 HTTP `/file/*` 与 LLM 沙箱/VCS/LSP 之间的特权落差。
3. **会话归档、回退与子树生命周期单源围栏（`EM-01`、`EM-02`、`EM-06`、`EM-09`、`EN-04`）**：
   - `POST /session/:id/rewind`（`messages.ts` + `session/rewind.ts`）统一校验公共会话操作权威（拦截 Mission/Task 归属会话），并在 `applyFiles: true` 时强制校验非归档（`ArchivedSessionMutationError` 409）与非活跃执行（`Session.BusyError` 409）。
   - `PATCH /session/:id` 归档分支（`lifecycle.ts`）枚举完整子树会话（`Session.promptTreeInProject`），同步取消子树提示、待审问题、待审权限与全部子树运行时；单独修改 `title` 分支补齐 `assertSessionAndTaskNotArchived`（409）。
   - `routes/browser.ts` 操作入口对归档会话统一执行 `assertSessionAndTaskNotArchived` 防守。
   - `engine/rewind.ts` 在 `rewindTask` 事务中检查 `taskHasActiveSessionInTransaction(db, input.taskID)`，运行中任务拒绝修改可见性游标（409 `TaskExecutionIneligibleError`），空闲/重开任务正常放行。
4. **连续目标计费与不可变领域事实核定（`EM-03`、`EM-08`）**：
   - `continuous-goal/store.ts` 的 `captureContinuousGoalUsage` 仅对 `status === "active"`、已准入目标控制器轮次、或暂停/阻断/限额前已发起的在途轮次归因用量；显式暂停或阻断后发起的新手动用户输入不再消耗目标预算。
   - `protocol_event` 由 SQLite 触发器 `protocol_event_no_delete` 强制设为只追加不可变事实日志（用于 `session.deleted` / `task.deleted` 永久删除围栏），`deleteProject` 按设计不删除 `protocol_event` 行。
5. **配置/认证/服务商依赖、标识符与传输作用域单源化（`EO-01`–`EO-06`、`EM-07`）**：
   - `provider/auth.ts` + `server/routes/auth.ts` 在 `DELETE /auth/:providerID` 断开凭据前复用 `blockingActiveAutomationsForProvider`（409 `ProviderInUseByAutomationError`）；配置删除服务商后同步清理会话 `configOverlay` 悬空引用。
   - `routes/space.ts` 与 `routes/rsi.ts`（含 `/events`、`/logs`）全部统一复用 `selectProjectDirectory(c)` 解析 `?directory=` 与 `x-opencorvus-directory`，消除跨项目产物泄漏与静默降级全局作用域。
   - `mcp/config-mutation.ts` + `routes/mcp.ts` 的 `DELETE /mcp` 返回完整合并后的 `configResponse()`；`auth/index.ts`（非 `wellknown`）与 `config/schema.ts` 拒绝含 `/`、`\`、`..` 的不可寻址服务商 ID；`rsi/contracts/mutations.ts` 直接绑定 `triggerLimits` 上下界（400 零副作用）；补齐 5 处 `Config.get()` 路由的 `409 StoredConfigConflictResponse` 及服务商删除路由的 `400` 契约。
   - `routes/orchestrator-mutations.ts`（`DELETE /task/:id`、`PATCH /task/:id/archive`）与 `routes/continuous-goal.ts`（允许仅请求头 `Idempotency-Key` 并在冲突时 400）统一接入 `resolveIdempotentRequestID`。
6. **冷重启死进程租约即时接管、Windows 联结、LSP 与 CLI 契约（`EO-07`、`EO-08`、`EN-05`、`EN-06`、`EN-07`、`EN-08`）**：
   - `scheduler/automation/claim.ts` 与执行者 ID 接入 `createProcessBoundLeaseOwnerOccurrenceID` / `isProcessBoundLeaseOwnerDead`（经 `acquireControlLease` 规范通道），强杀重启后无需等待 120s `LEASE_MS` 即刻回收死进程定时任务租约。
   - `project/vcs-status.ts` 将 `source.untracked` 中 Windows 目录联结补齐至 `statusRows()`，令 `/vcs`、`/vcs/diff`、`/vcs/status`、`/file/status` 四视图完全一致。
   - `cli/cmd/import.ts` 新增 `--new-id` 原子重映射模式解决导出→删除→重导死胡同；`cli/cmd/session-history.ts` 使 `session rollout <id> --json` 无视图标志时输出合法 JSON 对象；`lsp/manager.ts` 区分工作区内缺失文件（404）与越界逃逸（400）并支持嵌入式 TypeScript 的 `workspace_symbols`；`quicknote/routes.ts` 补齐 `POST /api/v1/notes` 的 OpenAPI `404`；`routes/file.ts` 补齐 `GET /find/file` 的 `ProjectIgnorePolicyError` 400 声明。

## 三、全部 30 项发现逐项落盘修复计划

| 编号 | 级别 | 处理策略 | 目标文件（单源） | 验收要点 |
|---|---|---|---|---|
| `EM-01` | P1 | 源码根治 | `packages/opencorvus/src/server/routes/session/messages.ts`、`packages/opencorvus/src/session/rewind.ts` | `/session/:id/rewind` 拒绝 Mission/Task 会话（409），且 `applyFiles: true` 拒绝归档（409 `ArchivedSessionMutationError`）与运行中会话（409 `SessionBusyError`） |
| `EM-02` | P1 | 源码根治 | `packages/opencorvus/src/server/routes/session/lifecycle.ts` | 归档父会话取消整棵子树提示、问题、权限与运行时，杜绝子代理遗留待审权限归档后执行 |
| `EM-03` | P1 | 源码根治 | `packages/opencorvus/src/continuous-goal/store.ts` | 显式暂停/阻断后的手动用户轮次不再计入 `continuous_goal.usage`，不消耗 `tokenBudget` |
| `EM-04` | P2 | `HEAD` 已收敛 | `packages/opencorvus/src/continuous-goal/projection.ts`（正向回归留证） | 删除 Mission/Task 后不再被 `activeGoalSessions()` 扫描 |
| `EM-05` | P2 | 契约澄清 | `packages/opencorvus/src/server/routes/continuous-goal.ts`（OpenAPI 描述澄清） | 保持存量测试锁定契约，明确头为当前边界、体为历史暂停原因 |
| `EM-06` | P2 | 源码根治 | `packages/opencorvus/src/server/routes/session/lifecycle.ts` | 归档独立会话 `PATCH /session/:id { title }` 统一返回 `409 ArchivedSessionMutationError` |
| `EM-07` | P2 | 源码根治 | `packages/opencorvus/src/server/routes/orchestrator-mutations.ts`、`packages/opencorvus/src/server/routes/continuous-goal.ts` | Task archive/delete 校验冲突幂等头（400）；Continuous-Goal 支持仅请求头 `Idempotency-Key` 并校验头体冲突 |
| `EM-08` | P3 | 架构不变量核定 | `packages/opencorvus/src/storage/ddl-messages.ts`（正向回归留证） | `protocol_event_no_delete` 触发器强制 `protocol_event` 只追加不可删除以支撑永久删除围栏 |
| `EM-09` | P3 | 源码根治 | `packages/opencorvus/src/engine/rewind.ts`、`packages/opencorvus/src/engine/task-observation.ts` | 活跃运行中 Task 拒绝 `POST /task/:id/rewind`（409 `TaskExecutionIneligibleError`），空闲/重开任务正常放行 |
| `EN-01` | P1 | 源码根治 | `packages/opencorvus/src/browser/network-policy.ts`、`browser-use/service.ts`、`server/web-embed-probe.ts` | 单源 `isSelfServerTarget` 经 `OriginPolicy.self_origin` 封堵 `*.localhost`/`127.0.0.2`/`[::ffff:127.0.0.1]` 对自控制面访问 |
| `EN-02` | P1 | 源码根治 | `packages/opencorvus/src/browser-preview/url-identity.ts`、`server/routes/browser-preview.ts`、`browser-preview/evidence-runner.batch.ts`、`evidence-runner.batchScript.ts` | Task Browser Preview 在注册与 Playwright 侧双层拦截自控制面与私网/元数据地址（`169.254.169.254`），允许其他本地开发端口与公网地址 |
| `EN-03` | P1 | 源码根治 | `packages/opencorvus/src/file/paths.ts` | HTTP `/file/*` 与 `source-content` 统一拒绝任何 `.git` 路径段（400），保留 `.gitignore`/`.github` 正常访问 |
| `EN-04` | P2 | 余量根治 | `packages/opencorvus/src/server/routes/browser.ts`（配合 `EM-01`） | 归档会话不仅阻断 `open` 与 `rewind`，同时阻断对既有浏览器会话的操作（409） |
| `EN-05` | P2 | 源码根治 | `packages/opencorvus/src/project/vcs-status.ts` | `statusRows()` 补齐 `source.untracked` 中的 Windows 目录联结，使 4 个 VCS/文件状态接口一致 |
| `EN-06` | P2 | 源码根治 | `packages/opencorvus/src/cli/cmd/import.ts`、`packages/opencorvus/src/session/snapshot-remap.ts` | `opencorvus import --new-id` 原子重映射会话/消息/部件 ID 与 `orderKey`，打通导出→删除→重导闭环 |
| `EN-07` | P2 | 源码根治 | `packages/opencorvus/src/quicknote/routes.ts` | `POST /api/v1/notes` 补齐 OpenAPI `404` 响应声明 |
| `EN-08` | P2 | 源码根治 | `packages/opencorvus/src/lsp/manager.ts`、`server/routes/lsp.ts`、`server/routes/file.ts` | LSP 区分缺失文件（404）与越界逃逸（400）；嵌入式 TS 支持 `workspace_symbols`；`GET /find/file` 声明 `ProjectIgnorePolicyError` 400 |
| `EO-01` | P1 | 余量根治 | `packages/opencorvus/src/provider/auth.ts`、`server/routes/auth.ts`、`config/config.ts`、`cli/cmd/config.ts` | `DELETE /auth/:providerID` 阻断破坏活跃定时任务的凭据移除（409）；配置删除服务商清理悬空会话 `configOverlay` |
| `EO-02` | P1 | 源码根治 | `packages/opencorvus/src/server/routes/space.ts`、`packages/opencorvus/src/server/routes/rsi.ts` | `/space/artifacts*` 与 `/gateway/rsi/*`（及 `/global/rsi/*`）统一通过 `selectProjectDirectory(c)` 识别 `x-opencorvus-directory`，消除跨项目产物泄漏 |
| `EO-03` | P2 | 源码根治 | `packages/opencorvus/src/mcp/config-mutation.ts`、`packages/opencorvus/src/server/routes/mcp.ts` | `DELETE /mcp` 返回合并后的标准 `configResponse()`，与 `GET /config` / `PATCH /config` 同形 |
| `EO-04` | P2 | 源码根治 | `packages/opencorvus/src/auth/index.ts`、`packages/opencorvus/src/config/schema.ts` | 非 `wellknown` 认证键与 `config.provider` 键拒绝 `/`、`\`、`..`，消除不可选服务商 ID |
| `EO-05` | P2 | 余量根治 | `packages/opencorvus/src/server/routes/rsi.ts`、`packages/opencorvus/src/rsi/contracts/mutations.ts` | `/events` 与 `/logs` 支持 `?directory=` 与 `x-opencorvus-directory`；`RsiPolicyUpdateSchema` 强制 `triggerLimits` 边界返回 400 且零审计脏写 |
| `EO-06` | P2 | 源码根治 | `packages/opencorvus/src/server/routes/skill.ts`、`mcp.ts`、`app.ts`、`squad-reads.ts`、`config.ts`、`provider.ts`、`global-provider-routes.ts` | 5 处配置依赖 GET 补齐 `409 StoredConfigConflictResponse`，双服务商 DELETE 补齐 `AuthInvalidProviderKeyError` / `ProviderModelNotFoundError` 400 声明 |
| `EO-07` | P3 | 源码根治 | `packages/opencorvus/src/cli/cmd/session-history.ts` | `session rollout <id> --json` 无视图标志时输出合法单对象 JSON `{ sessionID, events }` |
| `EO-08` | P3 | 源码根治 | `packages/opencorvus/src/scheduler/automation/claim.ts`、`scheduler/automation/manual.ts`、`scheduler/automation/runner.ts` | 定时任务执行租约绑定进程存活标识并经 `acquireControlLease` 即时回收死进程租约 |
| `EP-01` | Medium | 源码根治 | `packages/overlay/src/styles/surfaces/workspace.03a-editor-preview.css`、`workspace.03b-editor-code.css` | 移除重复覆盖，右侧分屏 CSV 表格工具栏允许洁净换行且搜索框弹性伸缩，消除横向挤压与滚动条 |
| `EP-02` | Medium | 源码根治 | `packages/overlay/src/styles/surfaces/artifact-space.css` | `max-height: 820px` 在检视器关闭时保持 `flex-wrap: wrap`，消除 `Include archived` 词中裁切与横向滚动条 |
| `EP-03` | Medium | 源码根治 | `packages/overlay/src/styles/surfaces/artifact-space.css` | 窄屏全宽检视器模式（`<= 760px`）隐藏无效的 `Gallery \| List` 切换器与冗余展开钮 |
| `EP-04` | Medium | 源码根治 | `packages/overlay/src/styles/surfaces/usage.01-overview.css`、`usage.04-activity.css` | 5 卡 KPI 采用均衡自适应排版消除 4+1 孤儿行；年度热力图改为等比方格日历单元并完整呈现 `Jan`–`Dec` |
| `EP-05` | Medium | 源码根治 | `packages/overlay/src/styles/surfaces/card.04-interactions.css` | 紧凑优化问题弹窗垂直节奏并提升视口适配高度，同时补齐可见滚动条样式与底部溢出阴影提示 |

## 四、实施与验证账本

1. **正向契约与回归测试**：
   - `bun test --cwd packages/opencorvus test/round23-slices-em-eo-remediation.test.ts test/round16-lsp-problems-missing-file.test.ts`：**11/11 通过**（74 `expect()` 断言，0 失败），覆盖 `EN-01`、`EN-02`、`EN-03`、`EN-04`、`EN-06`、`EN-08`、`EM-03`、`EM-06`、`EM-07`、`EM-08`、`EM-09`、`EO-02`、`EO-03`、`EO-04`、`EO-05`、`EO-08`。
   - `bun test --cwd packages/opencorvus test/continuous-goal-model-block.test.ts`：**17/17 通过**。
   - `test/lsp/lsp-routes.test.ts`（3/3）、`test/browser-preview/target-persistence.test.ts`（2/2）、`test/server/continuous-goal-control-identity.test.ts`（1/1）、`test/server/continuous-goal-error-contract.test.ts`（3/3）均全部通过；`test/task-rewind-fact.test.ts` 中涉及 `rewind` 的全部 3 项（orchestrator/assistant 重开回退与 `projects rewind and clear`）均通过。
2. **静态工程门禁与构建**：
   - `packages/opencorvus`: `tsc --noEmit` 对本轮全部改动 0 错误（已于独立纯净快照通过）；`packages/transport-protocol`: `tsc --noEmit` 通过；`packages/overlay`: `tsc --noEmit` 通过。
   - `packages/overlay`: `check:css-tokens` 通过（16,059 引用，300 令牌，无环）；`check:i18n` 通过（6,125 键）；`build`（`build:vite && check:renderer-surface`）通过（1 assignment, 1 declared global）。
   - 仓库级门禁：`check:package-topology` 通过（10 workspace packages）；`check:architecture-index` 通过（21 docs, 100 targets）；`generate-website-boundary.ts --check` 通过（87 declarations, 11 runtime exports, 0 changed）；`module-topology.ts --working-tree` 通过（2,175 modules, 0 static cycles, 0 server cycles）；`check:control-lease-owners` 通过（21 owners, 23 acquire sites）。
3. **可见有头 Chromium 桌面 Web UI 人工高分辨率视觉复核（Ports `19715` / `19725`）**：
   - 严格流式模拟提供方：`streamingCount = 9`，`nonStreamingCount = 0`，`pageErrors = 0`，`consoleErrors = 0`，收尾后端口 `19711`–`19715`、`19721`–`19725` 监听数 `LISTEN_COUNT = 0`。
   - 逐张高分辨率人工视觉确认（`scratch/verify-ui-r23/shots/`）：
     - `r23-ep01-dock-csv.png`（`1440×900` Light `en-US` `100%`）：右侧分屏 `metrics.csv` Table 工具栏洁净两行换行，`overflowX = 0`，无横向滚动条与挤压。
     - `r23-ep02-space-toolbar.png`（`1024×768` Dark `en-US` `150%`）：检视器关闭态 Artifact Space 工具栏自然两行换行，`Pinned`、`Include archived`、`Include fork copies` 完整无裁切，`overflowX = 0`。
     - `r23-ep03-space-narrow-inspector.png`（`1024×768` Dark `zh-CN` `150%`）：窄屏检视器展开态隐藏无效 `画廊 | 列表` 顶栏切换器与冗余展开钮（`display: none`），中文表格工具栏间距舒展。
     - `r23-ep04-usage-narrow-dark.png`（`1024×768` Dark `en-US` `150%`）与 `r23-ep04-usage-wide-light.png`（`1440×900` Light `en-US` `100%`）：窄屏第 5 张 KPI 卡占满次行消除 75% 空白洞；宽窄双视角年度热力图均呈 1:1 等比方格（`10.8×10`）且完整展示 `Jan`–`Dec` 零裁切。
     - `r23-ep05-question-modal.png`（`1440×900` Light `en-US` `100%`）：2 题交互弹窗 `#interactionDialog` 同屏完整清晰展示 Question 1（3 选项 + 自定义输入）与 Question 2（`Contrast Audit`、`Bilingual QA`）全部选项，底栏操作清晰。
4. **OpenAPI / JS SDK / 双语 API 文档与推送**：
   - 将在纯净 `HEAD` 源码快照同步 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/{sdk,types}.gen.ts`、`packages/sdk/js/src/route-policy.ts` 及 `packages/web/src/content/docs/{reference,zh-cn/reference}/api.mdx`，并经 `api:routes-check`、`docs:check` 与完整 `.husky/pre-push` 推送至 `origin/main`。
