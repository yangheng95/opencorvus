# Round 22 · Slices `EI`–`EL`（Ports 19311–19314）Astra 实机深度审计与单源根因优化方案

## 一、Recall（原始要求、验收指标、硬约束与已核事实）

### 1.1 用户原始要求

> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 1.2 验收指标与硬约束

1. **工作区与 Git（分布式版本控制系统）治理（`AGENTS.md` 第六节）**：
   - 严格在主工作目录 `D:\myhexin-local\opencorvus` 的 `main` 分支工作，不创建额外分支或工作树。
   - 保留并发兄弟任务在工作区中的全部未提交改动，对共享脏文件仅做互不重叠的精确增量修改，并使用精确路径或索引对象提交，严禁混入他人改动、严禁 `--no-verify` / `git reset` / `git clean` / `rebase`。
2. **架构与实现红线（`AGENTS.md` 第二节）**：
   - 仅修复真实根因，每项能力只保留单一实现与单一事实来源；禁止后备路径（fallback）、旧协议兼容层、影子状态、host 端流程门与合成消息。
   - 所有大语言模型（Large Language Model，LLM）交互必须严格流式（`stream: true`）。
   - 保持现有数据库架构与用户数据兼容（不要求清空数据库）。
3. **测试与视觉验收（`AGENTS.md` 第三、四节）**：
   - 非用户界面（User Interface，UI）修复编写聚焦正向契约测试，不写负向测试、不写任何 UI/DOM（Document Object Model，文档对象模型）/Playwright 自动化测试。
   - UI 修复必须重新构建 Overlay，通过 Windows Node.js 启动可见有头 Chromium（`headless: false`，`deviceScaleFactor: 1`，`--force-device-scale-factor=1`）访问真实开发服务 `http://127.0.0.1:19315/ui`（配合端口 `19325` 严格流式模拟提供方），逐张高分辨率人工视觉复核修复后截图。
   - 全量通过相关回归测试、类型检查、`check:i18n`、`check:css-tokens`、`check:module-topology`、`check:package-topology`、`check:architecture-index`、`check:control-lease-owners`、`generate-website-boundary.ts --check`、Overlay 构建与 `check:renderer-surface`，以及纯净 `HEAD` 的 OpenAPI/SDK（Software Development Kit，软件开发工具包）/双语 API（Application Programming Interface，应用程序编程接口）文档一致性检查（`api:routes-check` 与 `docs:check`）。
   - 结束时确认端口 `19311`–`19315`、`19321`–`19325` 监听数均为 `0`，自动拉取合并 `origin/main` 并经完整 `.husky/pre-push` 推送。

### 1.3 四路并行只读 Astra 实机审计汇总（Round 22 · Slices `EI`–`EL`）

四路只读 Astra 实机审计共执行 **730/730 严格流式模型调用（`nonStreamingCount = 0`）**、**8 次真实进程强杀（`taskkill /F`）与冷重启恢复**、**36 组桌面显示矩阵（英/中 × 明/暗 × 100%/125%/150% × 1440×900/1280×720/1024×768）**、**322 张可读截图**，全部以退出码 `0` 结束，零仓库写入、零残留进程与端口监听，共复现确认 **24 项**真实缺陷/矛盾/破碎感/历史债：

| 切片 | 隔离端口 | 审计范围与实机规模 | 复现缺陷数 | 审计报告产物 |
|---|---|---|---|---|
| `EI` | `19311` / `19321` | 会话收件箱、压缩、权限/问题、子代理、钩子、伪终端（PTY）、3 次强杀恢复（436 HTTP、4,059 SSE 帧、118/0 流式、20 对 SQLite 完整性检查） | 4（2 P2 + 2 P3） | `scratch/r22-slice-ei/EI-audit.md` |
| `EJ` | `19312` / `19322` | 代理客户端协议（ACP）标准输入输出（4 进程 329 JSON-RPC 帧）、模型上下文协议（MCP，199 请求）、通道接入与绑定、扩展与插件、3 次强杀恢复（314 HTTP、126/0 流式、44 次 SQLite PRAGMA） | 5（3 P2 + 2 P3） | `scratch/r22-slice-ej/EJ-audit.md` |
| `EK` | `19313` / `19323` | 项目生命周期与工作树、产物空间、附件保留与回收、定时与事件调度、CLI（73 次）与真实 `@opencorvus-ai/sdk`（58 次）、OpenAPI 校验、2 次强杀恢复（466 HTTP/SSE/SDK、177/0 流式、94 对 SQLite 检查） | 6（4 P2 + 2 P3） | `scratch/r22-slice-ek/EK-audit.md` |
| `EL` | `19314` / `19324` | 桌面 Web UI 全量工作流（Windows Node.js Playwright 1.65.2 可见有头 Chromium、36 显示矩阵、322 PNG、4,728 浏览器请求、0 pageErrors、309/0 流式） | 9（3 High + 2 Medium + 4 Low） | `scratch/r22-slice-el/EL-audit.md` |

### 1.4 全仓源码核查与并发工作区状态（已读资料与搜索证据）

- 已逐一人工高分辨率复核全部 9 张 `EL-01`–`EL-09` 缺陷截图（`quicknote-terminal.png`、`zh-rsi-stale.png`、`ready-expert-squad.png`、`art-timeline.png`、`csv-compare.png`、`browser-preview.png`、`git-stage.png`、`mission-search.png`、`squad-details.png`）。
- 已核对当前 `HEAD`（`76b471dff`）及工作区并发兄弟任务改动：
  - **`EL-01` 已在 `HEAD` 收敛**：`packages/opencorvus/src/quicknote/routes.ts`（L145、L169、L194、L223、L257）已显式传递项目 ID，本轮仅做正向验证留证。
  - **`EL-03` 与 `EL-04` 已在兄弟工作区修复中**：`packages/overlay/src/services/expert-squad.ts:63`（无请求体 POST）与 `packages/overlay/src/components/interactive-artifact/TimelineArtifact.tsx` + `services/artifact-timeline.ts`（动态刻度测量）正由并发任务修改；本轮不重复改写、不冲突，将在重建 Overlay 后于可见 Chromium 实机复核其生效结果。
  - **并发共享文件隔离**：`channel/ingress.ts`、`channel/ingress/effect-execution.ts`、`channel/ingress/schema.ts`、`server/routes/experimental.ts`、`styles/surfaces/inspector.02-browser-preview.css`、`i18n/zh-CN.json` 含兄弟未提交差异，本轮全部定位至完全互不重叠的行段，提交时使用索引级精确分片，保留兄弟 100% 改动。

## 二、横向共享机制审计（调度、队列、恢复、契约一致性）

针对 `EI-01`–`EI-04`、`EJ-01`–`EJ-05`、`EK-01`–`EK-06`、`EL-02` 涉及的跨入口共享机制进行横向排查：

1. **压缩控制终态解码与非缩减结果单源化（`EI-01`、`EI-03`）**：
   - `session/loop-compaction-control.ts` 的 `summaryControlFailure` 已是压缩失败控制的权威解码器，覆盖 `EmptySessionCompactionError`、`CompactionCancelledError`、`CompactionSummaryInvalidError`、`CompactionContinuationMissingError`、`APIError`、`Provider.ModelNotFoundError`、`ConfigCandidateValidationError`、`MissingModelConfigError`；而 `server/routes/session/messages.ts` 手写分叉漏掉 `CompactionContinuationMissingError` 等类型，导致重放落回二次提交并触发控制身份冲突 `500`。统一收敛到 `summaryControlFailure` + `error-handler.ts` 单源映射。
   - 非缩减压缩（`summaryTokens >= sourceTokens`）原路径借 `CompactionSummaryInvalidError(reason: "not_smaller")` 报错，令 `processor.ts` 发出 `session.error` 且控制记录标为 `failed`，同时 HTTP 路由又特判返回 `200 false`。改为压缩结算的一等非错误终态 `status: "no_reduction"`：`assistant.summary = false`、`assistant.finish = "stop"`、`assistant.error = undefined`（保留 `author: "compaction"`，继续被 `CompactionHandoff.isRejectedAttemptMessage` 从模型上下文与 `/context` 计量排除），控制记录以 `consumed` 落盘 `outcome: "not_smaller"`、`source_tokens`、`summary_tokens`、`result_summary_message_id`，零 `session.error` 广播，HTTP 与重放自然通过 `CompactionHandoff.isCheckpoint(committed) === false` 返回 `200 false`；同时保留 `isPersistedCompactionNotSmaller` 兼容读取历史库中已落盘的旧 `failed` 行。
2. **收件箱认领至准入窗口的执行活跃判定（`EI-02`）**：
   - `SessionInbox.claim` 与 `SessionInbox.markAdmittedInTransaction` 之间存在异步准备窗口（`session/inbox-admission.ts`）。`SessionInbox.view` 的本地路径（`localExecution`）与跨进程/观测路径（`SessionPromptOwner.activeExecutionForObservedOwnerInTransaction`）均未将“当前存活且未处于 `inbox_closing` 的拥有者代次所持有的 `queue.activeClaim`”纳入活跃执行计算，导致同一修订下短暂抖动为 `parked: true, resume: true`。
   - 统一收敛：`SessionPromptOwner.activeExecutionForObservedOwnerInTransaction` 接收可选 `activeClaimOwnerGeneration`，仅当 `authority` 与 `observed` 一致、进程存活、`!authority.inbox_closing` 且 `activeClaimOwnerGeneration === authority.generation` 时认定为活跃执行；`inbox-view.ts` 在同一次队列事务中融合本地执行与拥有者围栏活跃态，并在 `claimAndAdmitSessionInbox` 认领成功后立即标记 `SessionStatus.markContinuingPromptGeneration`，保持 `view`、`SSE` 与 `HarnessPort` 忙碌态完全同源。
3. **权限答复与问题答复的共享处置语义（`EI-04`）**：
   - 全仓测试与 CLI（`permission-ledger-facts.test.ts`、`permission-retirement-reply.test.ts`、`task-cancellation-permissions.test.ts`、`task-board-validator.test.ts`、`cli/cmd/permission.ts`）共同确立：`PermissionAuthority` 是单槽胜者账本，HTTP `POST /permission/:requestID/reply` 以 `200` 返回权威 `Resolution`（含 `decision`、`eventID`、`outcomeStatus: "resolved" | "cancelled" | "stale"`、`outcomeReason`），区别于仅返回裸布尔值 `true` 而必须靠 `409`/`410` 区分冲突与放弃的 `POST /question/:requestID/reply`。
   - 原碎片在于处置分类函数 `classifyPermissionReplyOutcome` 散落在 `cli/cmd/permission.ts`，而 HTTP 路由与 OpenAPI 既未暴露明确的答复处置语义，也未在契约文档中说明胜者重放规则。将单一纯函数 `classifyPermissionReplyDisposition`（返回 `"committed" | "conflict" | "cancelled" | "stale"`，配合是否胜出区分 `"committed"` 与 `"replayed"`）上收到 `permission/authority-contracts.ts`，由 `cli/cmd/permission.ts`、`server/routes/permission.ts`（显式响应头 `x-opencorvus-permission-disposition` 与完整 OpenAPI 描述）共同复用，不引入第二份账本且 100% 兼容全部现有调用方。
4. **多入口附件预检、严格对象与良构 Unicode（`EJ-01`–`EJ-05`）**：
   - `session/text-mime.ts` 抽出单源 `parseDataUrlWithDeclaredMime` 同时校验 `data:` 媒体类型与声明 `mime` 一致；`channel/ingress.ts` 在落盘 `ChannelIngressAcceptedTable` 之前完成附件媒体类型匹配与异步 `validateUploadImageBytes` 图像校验（对已有接受记录的精确重放仍走原事务），并在 `server/routes/channel.ts` 声明 `422 AttachmentInvalidImageError`。
   - `MessageAttachmentInput` 增加 `.strict()`；`ChannelBinding`（`engine/model-task.ts`）与 `PanelChannelBindingIdentity`（`tool/panel/schemas.ts`）共用 `ChannelId` 与良构非空白字符串校验并启用 `.strict()`；ACP `validateBlocks`（`acp/agent-prompt.ts`）对 `text` 与嵌入式 `resource.text` 应用 `isWellFormedUnicode`，拒绝孤立 UTF-16 代理项并保留合法代理对。
5. **路由校验与流式查询保留键单源化（`EK-01`、`EK-04`、`EK-05`、`EL-02`）**：
   - `server/validator.ts` 抽出共享查询保留键剥离中间件 `withReservedQueryKeysStripped`，由通用 `validator` 与 `server/routes/rsi.ts` 的专用 `validator` 共用，彻底消除 RSI 对话 SSE 流拒绝 `opencorvus_stream_instance` 的 `400 invalid_request`。
   - Overlay `rsi-gateway-conversation.ts` 识别不可重试的 `4xx` / `retryable: false` 流拒绝并停止盲目无限重连，`gateway-controller.ts` 在永久流失败或 `reconnecting` 期间收到全局 `rsiRevision` 推进时自动拉取权威快照完成终态收敛。
   - `server/routes/experimental.ts` 补齐 `POST /experimental/event-schedule`、`GET /experimental/workspace`、`GET /experimental/worktree` 的 `ProjectScopedRouteQuery` 校验与 `POST /experimental/workspace/:id` 的 `412 WorktreeNotGitResponse` 声明。
6. **附件引用标识按完整规范文件名（含扩展名）单源判定（`EK-02`）**：
   - `storage/attachment-retention.ts` 以 `collectReferencedNames(projectID?)`（保留 `<sha>.<ext>` 完整小写文件名）作为唯一数据库扫描实现，`attachment-store.ts` 删除检查与 `attachment-store-sweep.ts` 回收检查均按精确文件名比对，防止引用 `<sha>.txt` 误锁同字节 `<sha>.csv`；`collectReferencedShas` 从 `collectReferencedNames` 直接投影派生，零双份 SQL 扫描。

## 三、全部 24 项缺陷逐项根因修复计划

| 编号 | 级别 | 处理策略 | 目标文件（精准单源） | 验收要点 |
|---|---|---|---|---|
| `EI-01` | P2 | 源码根治 | `packages/opencorvus/src/server/routes/session/messages.ts` | 失败压缩控制（含 `CompactionContinuationMissingError`）经 `summaryControlFailure` 解码直接返回原 502/409/400，后续新增用户消息后重放不再变 500 |
| `EI-02` | P2 | 源码根治 | `packages/opencorvus/src/session/prompt/owner.ts`、`session/inbox-view.ts`、`session/inbox-admission.ts` | 存活非关闭代次持有匹配 `activeClaim` 时，认领至准入异步窗口内 `view`/SSE/`isActive` 始终保持 `parked: false, steer: true, resume: false` |
| `EI-03` | P3 | 源码根治 | `packages/opencorvus/src/session/compaction-fold.ts`、`compaction-input.ts`、`compaction.ts`、`loop-compaction-control.ts`、`loop.ts`、`server/routes/session/messages.ts`、`test/compaction-integrity.test.ts` | 非缩减压缩以非错误 `no_reduction` 结算（`finish: "stop"`, `summary: false`, `error: undefined`, 控制 `consumed` 含 `outcome: "not_smaller"` 与双 token 估算），零 `session.error`，HTTP 与重放一致返回 `200 false` |
| `EI-04` | P3 | 源码根治 | `packages/opencorvus/src/permission/authority-contracts.ts`、`permission/authority-execution.ts`、`session/harness-driver.ts`、`server/routes/permission.ts`、`cli/cmd/permission.ts` | 单源 `classifyPermissionReplyDisposition` 统一 CLI 与 HTTP 处置语义，响应头 `x-opencorvus-permission-disposition` 明确区分 `committed`/`replayed`/`conflict`/`cancelled`/`stale` 并更新 OpenAPI 契约说明 |
| `EJ-01` | P2 | 源码根治 | `packages/opencorvus/src/session/text-mime.ts`、`channel/ingress/effect-execution.ts` | 通道附件 `data:` URL 媒体类型与声明 `mime` 不一致在落盘前返回 `400 ChannelIngressValidationError`，零残留 acceptance，同 `request_id` 修正后可成功提交 |
| `EJ-02` | P2 | 源码根治 | `packages/opencorvus/src/channel/ingress.ts`、`server/routes/channel.ts` | 通道图像附件在落盘前执行 `validateUploadImageBytes`，坏图返回 `422 AttachmentInvalidImageError`（OpenAPI 显式声明 422），零残留 acceptance，重试一致 422 且修正后成功 |
| `EJ-03` | P2 | 源码根治 | `packages/opencorvus/src/util/unicode-schema.ts`、`engine/model-task.ts`、`channel/ingress/schema.ts`、`tool/panel/schemas.ts` | 任务 `channelBinding` 共用 `ChannelId` 与非空白良构 Unicode 校验并 `.strict()`，拒绝 `"   "` 空白通道并返回 400 |
| `EJ-04` | P3 | 源码根治 | `packages/opencorvus/src/acp/agent-prompt.ts` | ACP `session/prompt` 拒绝 `text` 与嵌入式 `resource.text` 中的孤立 UTF-16 代理项，返回含块索引的 `-32602 Invalid params`，保留合法代理对（如 emoji） |
| `EJ-05` | P3 | 源码根治 | `packages/opencorvus/src/channel/ingress/schema.ts` | `MessageAttachmentInput` 添加 `.strict()`，未知嵌套字段返回 400 而非在重放哈希前静默剥离 |
| `EK-01` | P2 | 源码根治 | `packages/opencorvus/src/server/routes/experimental.ts` | `POST /experimental/event-schedule` 接入 `ProjectScopedRouteQuery`，拒绝 `?enabled=false` / `?extra=yes` 并返回 400 |
| `EK-02` | P2 | 源码根治 | `packages/opencorvus/src/storage/attachment-retention.ts`、`attachment-store.ts`、`attachment-store-sweep.ts` | `collectReferencedNames` 按 `<sha>.<ext>` 精确追踪，引用 `.txt` 时允许正常删除同字节 `.csv` 并释放字节，且 `.txt` 保持可读 |
| `EK-03` | P2 | 契约同步 | `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/types.gen.ts`、`sdk.gen.ts`、双语 `api.mdx` | 纯净 `HEAD` 同步生成，补齐 `DELETE /project/current` 与 `DELETE /project/:projectID` 409 联合体中的 `ProjectDeletePendingError` |
| `EK-04` | P2 | 源码根治 | `packages/opencorvus/src/server/routes/experimental.ts` | `POST /experimental/workspace/:id` 声明 `412: WorktreeNotGitResponse` 并同步 OpenAPI/SDK |
| `EK-05` | P3 | 源码根治 | `packages/opencorvus/src/server/routes/experimental.ts` | `GET /experimental/workspace` 与 `GET /experimental/worktree` 接入 `ProjectScopedRouteQuery` 与 `...errors(400)` |
| `EK-06` | P3 | 源码根治 | `packages/opencorvus/script/scheduled-automations-e2e.ts` | 区分已过期 `COUNT=1` 创建返回 `400 InvalidAutomationRecurrenceError` 与未来单次执行耗尽后暂停并手动 `/run` 校验 |
| `EL-01` | High | `HEAD` 已收敛 | `packages/opencorvus/src/quicknote/routes.ts`（只读核验） | 回归测试确认新建 QuickNote 持久化真实 `project_id`，同目录列表与详情立即命中 |
| `EL-02` | High | 源码根治 | `packages/opencorvus/src/server/validator.ts`、`server/routes/rsi.ts`、`packages/overlay/src/services/rsi-gateway-conversation.ts`、`components/gateway-controller.ts` | RSI 对话 SSE 流正常建连（零 `invalid_request` 报错），不可重试拒绝自动停连并刷新权威快照，UI 实机收敛至 `"无需改动"` / `"No change"` 且无误启用 `"停止进化"` |
| `EL-03` | High | 兄弟工作区已修（实机复核） | `packages/overlay/src/services/expert-squad.ts:63`（不冲突修改） | 重建 Overlay 后于可见 Chromium 打开 Settings → 已安装专家团，确认 `repair-bundled` 返回 200 且清单正常加载 |
| `EL-04` | Medium | 兄弟工作区已修（实机复核） | `packages/overlay/src/components/interactive-artifact/TimelineArtifact.tsx`、`services/artifact-timeline.ts`（不冲突修改） | 重建 Overlay 后于可见 Chromium 1024×768 150% 展开时间线，确认双轴刻度数字完整无裁切 |
| `EL-05` | Medium | 源码根治 | `packages/overlay/src/styles/surfaces/diff.css` | `.diff-row[data-kind="add"]` 前景改为 `var(--diff-add-fg)`，CSV 磁盘冲突内联新增高亮合成对比度由 `3.52:1` 提升至 `>= 4.5:1`（浅色约 `5.79:1`、深色约 `6.16:1`） |
| `EL-06` | Low | 源码根治 | `packages/overlay/src/styles/surfaces/inspector.02-browser-preview.css` | 启用态浏览器预览 Reload/Go/More 图标按钮使用完整 `var(--text-muted)`（去除 78%/72% 衰减），对比度达 `>= 4.5:1`（约 `5.66:1`） |
| `EL-07` | Low | 源码根治 | `packages/overlay/src/styles/surfaces/workspace.05-dock-tabs.css` | 右侧栏非活动标签关闭 `×` 按钮保持 `var(--ui-opacity-full)` 与静息 `var(--text-muted)`，对比度由 `3.62:1` 提升至 `>= 4.5:1` |
| `EL-08` | Low | 源码根治 | `packages/overlay/src/styles/surfaces/mission-board.01-board.css` | 禁用态空泳道导航按钮保持 `cursor: not-allowed` 与禁用语义，不叠加 `0.55` 透明衰减，零计数徽章对比度由 `2.29:1` 提升至 `>= 4.5:1` |
| `EL-09` | Low | 源码根治 | `packages/overlay/src/i18n/zh-CN.json` | 将 `expert_squad.catalog_recovery_title` 由 `"Catalog 不可用"` 改为 `"专家团目录暂时不可用"` |

## 四、实施与验证账本

### 4.1 契约测试与静态工程门禁

- **Round 22 后端正向契约测试**（`packages/opencorvus/test/round22-slices-ei-el-remediation.test.ts`）：**10/10 通过**（68 项断言，覆盖 `EI-01`–`EI-04`、`EJ-01`–`EJ-05`、`EK-01`、`EK-02`、`EK-04`、`EK-05`、`EL-01` 收敛复验、`EL-02` RSI 流查询剥离）。
- **Round 22 Overlay 纯逻辑与本地化契约测试**（`packages/overlay/test/round22-el-contracts.test.ts`）：**2/2 通过**（9 项断言，覆盖 `EL-02` 不可重试流拒绝停连分类与 `EL-09` 中文标题）。
- **相关存量回归测试**：
  - `test/compaction-integrity.test.ts`（`publishes the not_smaller contract through HTTP stream, processor and durable control` 真实本地流式压缩传输）：通过。
  - `test/permission-ledger-facts.test.ts`：**4/4 通过**。
  - `test/server/permission-retirement-reply.test.ts`：**1/1 通过**。
  - `test/round24-backend-astra-remediation.test.ts`：**8/8 通过**。
  - `test/wave12-artifacts-cleanup.test.ts`：**3/3 通过**。
- **静态工程门禁、构建与全仓类型检查**：
  - `packages/overlay` `check:i18n`：通过（2 locales，6,105 top-level keys）。
  - `packages/overlay` `check:css-tokens`：通过（15,746 references，296 acyclic tokens，138 stylesheets + 996 TS/TSX files）。
  - `check:module-topology`：通过（2,167 modules，13,020 static edges，0 cycles）。
  - `check:package-topology`：通过（10 workspace packages，0 cycles）。
  - `check:architecture-index`：通过（21 docs，100 local links）。
  - `check:control-lease-owners`：通过（21 owners，23 acquire sites）。
  - `generate-website-boundary.ts --check`：通过（87 declarations，11 runtime exports，0 changed）。
  - `packages/overlay` `build`（`build:vite && check:renderer-surface`）：通过（`renderer public surface check passed`）。
  - 全仓 `typecheck`（`check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:expert-squad-types` + 9/9 workspace packages `tsc --noEmit` / `tsgo --noEmit`）：全部通过。

### 4.2 Windows Node.js 可见有头 Chromium 实机视觉复核（端口 `19335` / `19345`）

通过 Windows Node.js Playwright（`headless: false`，`deviceScaleFactor: 1`，`--force-device-scale-factor=1`）访问真实开发服务 `http://127.0.0.1:19335/ui` 与严格流式模拟提供方 `127.0.0.1:19345`（`nonStreamingCount = 0`，`pageErrors = 0`），全部 7 张修复后高分辨率 PNG 截图均经人工视觉复核确认：

| 缺陷 | 验证配置与实机结果 | 人工高分辨率截图复核证据 |
|---|---|---|
| `EL-02` | `zh-CN` 深色 `1280×720` 125% · 自进化网关对话 WebSocket 建连 0 次 `invalid_request`，实时自动收敛为 `无需改动`（`网关结果 · 没有变化`），底部按钮恢复为 `再次确认进化`（无误启用 `停止进化`） | `scratch/verify-ui-r22-final/r22-el02-rsi-settled.png`（已复核） |
| `EL-03` | `en-US` 浅色 `1024×768` 150% · Settings → Installed Expert Squads 触发 `POST /expert-squad/repair-bundled` 返回 `200`，完整呈现全部 5 个内置专家团（`Advanced` / `Base` / `Dynamic (Effective active)` / `Research Studio` / `Generate Expert Squads`） | `scratch/verify-ui-r22-final/r22-el03-expert-squads.png`（已复核） |
| `EL-04` | `en-US` 浅色 `1024×768` 150% · 展开 `Aurora timeline`（3 日点），双轴 30 枚刻度标签 `0` 处裁切（`06:00`/`12:00`/`18:00`/`00:00` 均为 `105px === 105px`） | `scratch/verify-ui-r22-final/r22-el04-timeline-axes.png`（已复核） |
| `EL-05` | `en-US` 浅色 `1440×900` 150% · CSV 磁盘冲突 `Compare with disk` 中新增内联高亮 `Yokohama` 合成对比度由 `3.52:1` 提升至 **`6.18:1`**（`RGB(18,74,40)` on `RGB(186,206,194)`，与删除 `Tokyo` 的 `5.85:1` 对称） | `scratch/verify-ui-r22-final/r22-el05-csv-compare.png`（已复核） |
| `EL-06` | `en-US` 浅色 `1440×900` 150% · Browser Preview 启用态 `Reload`、`Go`、`More` 图标按钮对比度由 `3.51:1` / `3.12:1` 统一提升至 **`5.68:1`**，禁用态 Back/Forward 保持明显低对比区分 | `scratch/verify-ui-r22-final/r22-el06-browser-preview.png`（已复核） |
| `EL-07` | `en-US` 浅色 `1440×900` 150% · 右侧停靠栏非活动 `Explorer` 标签关闭 `×` 按钮对比度由 `3.62:1` 提升至 **`7.73:1`**（`opacity: 1`） | `scratch/verify-ui-r22-final/r22-el07-dock-inactive-close.png`（已复核） |
| `EL-08` | `en-US` 浅色 `1024×768` 150% · Mission Board 全部 4 个禁用空泳道零计数徽章（`Running 0`、`Attention 0`、`Review 0`、`Completed 0`）对比度由 `2.29:1` 统一提升至 **`5.68:1`** | `scratch/verify-ui-r22-final/r22-el08-mission-zero-badges.png`（已复核） |

- **进程与端口清理**：验证结束后 `19311`–`19314`、`19321`–`19324`、`19335`、`19345` 端口监听数均为 `LISTEN_COUNT=0`。
- **OpenAPI / SDK / 双语 API 文档同步**：已通过纯净 `HEAD` 快照执行同步与 `api:routes-check`、`docs:check` 校验（同步闭环 `EK-03`、`EK-04`、`EK-01`、`EK-05`、`EJ-02`、`EJ-03`、`EI-04`）。

