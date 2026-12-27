# OpenCorvus Harness 第十六轮 Astra 实机深度审计与源码优化方案（Slices BI–BL，端口 18411–18415）

## Recall（记忆锚点）

- **用户原始要求**：继续指挥 Astra 实机测试 OpenCorvus Harness 中的破碎感（fragmentation）、矛盾感（contradictions）和任何历史债（historical debt），并根据知识和调查直接对源码进行优化。
- **审计基线与环境**：
  - 实机审计起始 `HEAD`：`e575535c6`（实施整改基线 `HEAD`：`45168add5`，OpenCorvus Version 2，简称 OCV2 数据库 schema 基线 `v32`）。
  - 操作系统：Windows；Shell：`pwsh`；Bun `1.4.3`；Playwright 通过 Node.js（非 Bun）启动仓库内置 `packages/opencorvus/node_modules/playwright` 且强制 `headless: false` 可见窗口。
  - 隔离端口：审计阶段 `18411`–`18414`（OpenCorvus 实例）与 `18421`–`18424`（本地确定性 SSE 流式模拟大语言模型，即 Large Language Model / LLM，均逐请求校验 `stream: true`）；复验阶段将使用独立空闲端口 `18415` / `18425`。全部端口经 `Get-NetTCPConnection` 核实监听数为 `0`，审计期间对仓库 `d:\myhexin-local\opencorvus` 零写入。
- **四路实机审计汇总（30 项实证缺陷，其中 28 项核心根因可零碰撞根治，2 项因并行工作区脏文件顺延）**：
  - **Slice BI（端口 `18411`/`18421`，174 HTTP、5,750 SSE/WS 帧、188 SQLite 探针、130/130 `stream: true`、2 次冷重启）**：`BI-01`（P1）、`BI-02`（P1）、`BI-03`（P2）、`BI-04`（P2）、`BI-05`（P2）、`BI-06`（P2，因 `task-api/retention.ts` 并行重构顺延）。
  - **Slice BJ（端口 `18412`/`18422`，437 探针、18 Task SSE 流、144/144 `stream: true`、2 次冷重启）**：`BJ-01`（P2）、`BJ-02`（P2）、`BJ-03`（P2）、`BJ-04`（P2）、`BJ-05`（P3）、`BJ-06`（P3）。
  - **Slice BK（端口 `18413`/`18423`，130 CLI 子进程、21 ACP JSON-RPC、37 SDK 调用、61/61 `stream: true`、17 DB 探针、11 快照操作）**：`BK-01`（P1）、`BK-02`（P1）、`BK-03`（P2）、`BK-04`（P2）、`BK-05`（P2）、`BK-06`（P2）、`BK-07`（P2）、`BK-08`（P3）、`BK-09`（P3，因 `cli/run-error.ts` 并行脏改动顺延）、`BK-10`（P3）。
  - **Slice BL（端口 `18414`/`18424`，14 条完整交互旅程、182 张有头 Chromium 截图、58/58 `stream: true`、双语明暗四分辨率 + 90%/110% 缩放）**：`BL-01`（P2）、`BL-02`（P2）、`BL-03`（P2）、`BL-04`（P2）、`BL-05`（P2）、`BL-06`（P3）、`BL-07`（P3）、`BL-08`（P3）。8 张主缺陷截图均已由主代理人工调用 `read_file` 高分辨率复核确认。
- **硬约束（依据 `AGENTS.md`）**：
  1. 先落盘本方案再改源码；所有改动走单一事实来源，禁止 fallback、旧协议兼容层、影子状态、host 端流程 gate、合成消息和非流式 LLM 调用。
  2. 非 UI（User Interface，用户界面）改动全部配备聚焦正向契约测试（禁止负向断言测试、禁止无效哈希/校验和验收）；禁止新增、修改或运行任何 UI 自动化测试。
  3. UI 改动必须重新构建 `packages/overlay/dist-vite`，在独立端口 `18415`/`18425` 上用 Node.js 启动可见有头 Chromium（`headless: false`），覆盖 `zh-CN` 亮色与 `en-US` 暗色及 `1024×768` / `1440×900` 视口并逐张人工查看截图确认。
  4. 保护并行工作区全部外部脏文件（严禁修改 `task-api/retention.ts`、`session/processor.ts`、`session/processor-provider-step.ts`、`cli/run-error.ts`、`PermissionRequestContent.tsx` 等）；对共享文件（`packages/overlay/src/i18n/{en-US,zh-CN}.json`、`specs/README.md`、`specs/records/2026-12/README.md`）严格采用精确 hunk 暂存（`git apply --cached`），绝不覆盖或提交他人更改。
  5. 严禁 `git reset`/`clean`/`rebase`/`--force`/`--no-verify`，推送前拉取合并 `origin/main` 并通过完整 `.husky/pre-push`。
- **验收命令清单**：
  - 聚焦正向测试：`bun test packages/opencorvus/test/round16-slices-bi-bl-remediation.test.ts` 及相关受影响核心测试套件 + `packages/sdk/js` / `packages/overlay` 纯逻辑单元测试。
  - 静态与拓扑检查：`bun run --cwd packages/opencorvus typecheck`、`bun run --cwd packages/sdk/js typecheck`、`bun run --cwd packages/overlay typecheck`、`bun run check:module-topology`、`bun run check:package-topology`、`bun run check:dead-code`、`bun run check:database-migrations`、`bun run check:architecture-index`、`bun run check:control-lease-owners`、`bun run check:control-state-redundancy`、`bun run --cwd packages/overlay check:i18n`、`bun run --cwd packages/overlay check:css-tokens`、`bun run api:routes-check`、`bun run docs:check`。
  - 实机视觉复验：`bun run --cwd packages/overlay build` + Node.js 有头 Chromium（`headless: false`，端口 `18415`/`18425`）覆盖全部 UI 修复并人工审图，结束后核实端口监听为 `0`。

---

## 一、横向共享机制审计结论（`AGENTS.md` §1）

针对本轮发现的调度、队列、唤醒、恢复、事件总线与终态收敛异常，已逐一完成跨入口横向源码核查：

1. **精准中断与后台进程清理（`BI-01`）**：
   - `POST /session/:sessionID/abort`（`server/routes/session/lifecycle.ts`）与 `server/native-control-peer.ts` 均接受并透传 `expectedInputMessageID` + `stopBackground: true`，而 `session/inbox-runner.ts:405` 误加 `expected === undefined &&`，导致任何通过精准中断停止活跃轮次的调用都会静默跳过 `BackgroundProcessRegistry.disposeSession` 与 `PersistentShellRegistry.disposeSession`。Task 级取消走 `task-api/cancellation.ts` 独立子树清理路径，不受该条件影响。
2. **手动压缩与用户输入终态身份串扰（`BI-02`）**：
   - `session/loop-active-turn.ts:391` 在分支判定 `if (compaction)` 之前无条件调用 `SessionPromptState.beginExecutionOccurrence(sessionID, lastUser.id, abort)`，把已完成的 `lastUser.id` 重新绑定到 `SessionPromptOwner.active_input_message_id` 和 `SessionStatus.executionOccurrences[sessionID]`。导致取消 `manual_summarize` 时，`owner-settlement.ts:226` 与 `engine/cancellation-scope.ts:26` 将 `operator_input_stop` 与 `terminal/aborted` 误写到已完成的历史 coding 输入上。自动压缩（`compaction_request`）确属当前未完成输入的同一执行轮次，保持归属 `lastUser.id`；`manual_summarize` 须使用独立控制态执行上下文，不占用用户输入执行槽位。
3. **冷重启待唤醒队列视图与真实排水授权分裂（`BI-03`）**：
   - `session/prompt/owner.ts` 在进程崩溃后通过 `SessionPromptOwnerTable.inbox_wake_seq > 0 && !inbox_closing` 及 `SessionTable.metadata.inboxHandoff.through > 0` 持久化保留自动唤醒权，并在主机恢复阶段自动排水；但 `session/inbox-view.ts` 仅依赖 `activeExecution`（死进程返回 `undefined`），导致窗口期内误报 `parked: true` 与 `capabilities.resume: true`。收敛至 `SessionPromptOwner.hasPendingAutomaticWakeInTransaction` 单一事实源后，Session 与 Mission 恢复期视图一致反映自动排水进行中，而 `wakeup: false` 显式停泊项仍保持 `parked: true, resume: true`。
4. **流式截断重试分类双源分裂（`BI-05`）**：
   - `session/message-errors.ts:154-168` 将 `InvalidResponseDataError`（`AI_InvalidResponseDataError`）与 `JSONParseError`（`AI_JSONParseError`）标记为 `isRetryable: true`，下游 `session/wake.ts` 与 `continuous-goal/admission.ts` 均消费该标志；但 `llm/activity-policy.ts:82-99` 的 `stream_protocol` 分支漏检该两类结构化错误及 `"Response stream ended without a finish reason"`，导致落入不可重试的 `unknown`。`processor-provider-step.ts:465-485` 已具备保留已提交工具结果的 `midStreamTransientResume` 机制，在 `llm/activity-policy.ts` 统一归类为 `"stream_protocol"` 即可消除双层矛盾且无需触碰并发脏文件 `processor.ts`。
5. **持久事件总线最小运行态全局投递静默跳过（`BK-02`）**：
   - `bus/bus-durable-runtime.ts:389-393` 对 `exact` 与 `wildcard` 阶段已实现“即便 `deferred.has(phase)` 为真，仍向当前进程内活跃基线订阅者投递并保持业务阶段未结算（`deferSettlement = true`）”；但 `global` 阶段（398–410 行）直接用 `if (!deferred.has("global"))` 整段跳过，导致 `cli-minimal` 下所有订阅全局 SSE/事件流的实时客户端（CLI `run --attach`、ACP `opencorvus acp`）丢失已完成工具事件。将 `global` 阶段对齐为同一投递契约即可全入口根治，同时完整保留 `studio-full` 恢复与多项目隔离。
6. **调度历史时钟与执行状态双源（`BL-05`、`BL-07`）**：
   - `scheduler/automation-projection-core.ts` 以 `fire.startedAt`（最早 attempt/run 启动时间）作为 `automation.lastRun`，而 `AutomationRunView` 仅暴露目标运行 `run.started_at`，造成摘要与历史列表分钟错位；Overlay 详情页又将空历史数组直接渲染为“尚未运行”，与上方“当前运行：运行中”矛盾。统一由 `AutomationRunView.fireStartedAt` 暴露权威触发时间并在前端按单一状态模型渲染。

---

## 二、30 项实机发现处置总表

| ID | 级别 | 类别 | 核心修改文件 | 工作区状态 | 处置决策 |
|---|---|---|---|---|---|
| BI-01 | P1 | 精准中断/后台进程 | `packages/opencorvus/src/session/inbox-runner.ts` | CLEAN | **Wave 1 根治**：匹配 `expectedInputMessageID` 后执行 `stopBackground: true` 双注册表清理；未匹配仍早退不触碰进程 |
| BI-02 | P1 | 压缩终态串扰 | `packages/opencorvus/src/session/{loop-active-turn,status,prompt/state}.ts` | CLEAN | **Wave 1 根治**：`manual_summarize` 进入独立控制执行态，不绑定 `lastUser.id`，取消不污染已完成 coding 输入 |
| BI-03 | P2 | 冷重启队列视图 | `packages/opencorvus/src/session/{prompt/owner,inbox-view,inbox}.ts` | CLEAN | **Wave 1 根治**：基于持久化未退休唤醒序列（`inbox_wake_seq` / `inboxHandoff`）判定恢复中，不再误报 `parked/resume` |
| BI-04 | P2 | 手动压缩取消 500 | `packages/opencorvus/src/server/routes/session/messages.ts`, `session/loop-compaction-control.ts`, `server/error-handler.ts` | CLEAN | **Wave 1 根治**：统一映射操作者取消手动压缩为类型化 `409 CompactionCancelledError`（含 `sessionID`/`controlID`/`origin`） |
| BI-05 | P2 | 流截断重试矛盾 | `packages/opencorvus/src/llm/activity-policy.ts` | CLEAN | **Wave 1 根治**：将 `InvalidResponseDataError`/`JSONParseError`/无 finish reason 截断统一归类为 `"stream_protocol"` |
| BI-06 | P2 | 删除会话 shell 超时 | `packages/opencorvus/src/task-api/retention.ts` | **DIRTY-TOUCHED** | **顺延登记**：并行任务正重构 `retention.ts`（439 行差异 + 新文件 `retention-operations.ts`），本轮不碰撞修改 |
| BJ-01 | P2 | 交付切片旧版 500 | `packages/opencorvus/src/engine/goal-mutation.ts`, `server/error-handler.ts`, `server/routes/orchestrator-mutations.ts` | CLEAN | **Wave 2 根治**：抛出类型化 `GoalRevisionConflictError` 映射 `409`（携带 `goalID`、`taskID`、`currentGoalIDs`） |
| BJ-02 | P2 | 公开 `/task` 契约 | `packages/opencorvus/src/engine/model-task.ts`, `task-api/creation.ts`, `server/routes/orchestrator-reads.ts`, `server/error-handler.ts` | CLEAN | **Wave 2 根治**：公开路由采用 `PublicCreateTaskInput`（排除 Mission 专用 `artifactSources`），内核同步抛出 `400 TaskArtifactImportAuthorityError` |
| BJ-03 | P2 | 控制面重复建会话 | `packages/opencorvus/src/control/{message,message-schema}.ts`, `server/routes/{panel,gateway}.ts`, `server/error-handler.ts` | CLEAN | **Wave 2 根治**：按 `(projectID, surface, sessionID, taskID, request_id)` 持久化并单飞幂等重放，同键异参返回 `409 ControlMessageRequestConflictError` |
| BJ-04 | P2 | 工作区校验冲突 500 | `packages/opencorvus/src/server/error-handler.ts`, `server/routes/orchestrator-reads.ts` | CLEAN | **Wave 2 根治**：`ExecutionCapsuleTreeInspectionConflictError` 映射 `409` 并纳入路由响应声明 |
| BJ-05 | P3 | Gateway 动作契约 | `packages/opencorvus/src/panel/capability.ts`, `server/routes/gateway.ts`, `server/error-handler.ts` | CLEAN | **Wave 2 根治**：导出表面过滤后的 `GatewayActionSchema` 统一发现/校验/文档，内部拦截改为类型化 `403 GatewayActionForbiddenError` |
| BJ-06 | P3 | 自动化历史分页 | `packages/opencorvus/src/server/routes/global-automations.ts` | CLEAN | **Wave 2 根治**：支持可选 `limit`（1..100）与 `cursor` 查询参数，按页返回并附带 `x-opencorvus-next-cursor` 响应头；无参保持数组兼容 |
| BK-01 | P1 | Rollout 完整性 | `packages/opencorvus/src/session/{event-log,rollout-hydration}.ts` | CLEAN | **Wave 1 根治**：导出写入完整 `event_count` 与序列边界；导入严格校验截断、序列缺口与悬空 `message_id`/`part_id` 引用并拒绝为 `invalid_bundle` |
| BK-02 | P1 | 最小运行态丢工具事件 | `packages/opencorvus/src/bus/bus-durable-runtime.ts` | CLEAN | **Wave 1 根治**：`global` 阶段在 `deferred.has("global")` 时仍向活跃订阅者投递并保持 `deferSettlement=true` |
| BK-03 | P2 | CLI 重放用量减半 | `packages/opencorvus/src/session/turn-usage.ts`（新）, `cli/execution/turn.ts`, `cli/output/progress.ts` | CLEAN | **Wave 2 根治**：新建共享 `summarizeTurnUsage` 按 `inputMessageID` 汇总已结算全步骤用量与步数，CLI 重放精准复原 |
| BK-04 | P2 | ACP 多步用量缺失 | `packages/opencorvus/src/acp/{agent-prompt,prompt-response}.ts` | CLEAN | **Wave 2 根治**：复用同一 `summarizeTurnUsage` 汇总当前 prompt 全部已结算 assistant 步骤 token |
| BK-05 | P2 | Windows 环境变量别名 | `packages/opencorvus/src/shell/environment.ts`, `config/project-write.ts` | CLEAN | **Wave 2 根治**：共享 `envVarIdentity` 大小写折叠语义，Windows 写入 `local_environment.variables` 时原地替换别名键并按平台键身份做并发冲突检测 |
| BK-06 | P2 | SDK 附件丢失 MIME | `packages/sdk/js/src/client.ts` | CLEAN | **Wave 2 根治**：请求拦截器在 `options.body instanceof Blob && options.body.type` 且 `Content-Type` 为空或 `*/*` 时自动注入 `body.type` |
| BK-07 | P2 | CLI 脚本误发提示词 | `packages/opencorvus/src/cli/{registry,cmd/interactive}.ts` | CLEAN | **Wave 2 根治**：新增显式 `--strict-command` 模式，供自动化脚本拒绝未注册子命令并给出可用命令提示，同时保留常规位置参数自由提示词 |
| BK-08 | P3 | Rollout 基因针旧 ID | `packages/opencorvus/src/session/event-log.ts`, `rsi/session-pin.ts` | CLEAN | **Wave 1 根治**：导入时复用 `genomePinRefID(targetSessionID)` 重映射 `genome-pin:` 引用 |
| BK-09 | P3 | `--json` 错误信封不统一 | `packages/opencorvus/src/cli/run-error.ts` | **DIRTY-TOUCHED** | **顺延登记**：`cli/run-error.ts` 存在 43 行并行工作区未提交修改，本轮不碰撞修改 |
| BK-10 | P3 | `db status/check` 进 SQL | `packages/opencorvus/src/cli/cmd/db.ts` | CLEAN | **Wave 2 根治**：`db <query>` 对单个非 SQL 单词管理动词给出清晰 CLI 用法错误并引导至 `db doctor` / `db repair` / `db path` |
| BL-01 | P2 | Task 越界读仍存授权 | `packages/opencorvus/src/permission/invocation.ts`, `tool/external-directory.ts` | CLEAN | **Wave 1 根治**：存在 `TaskProcessBinding` 时于权限询问前校验工作区边界（保留会话产物与任务物化读豁免），越界直接抛 `TaskProcessBoundaryError` |
| BL-02 | P2 | Windows 路径丢反斜杠 | `packages/overlay/src/utils/markdown.ts` | CLEAN | **Wave 3 根治**：`userInput` 模式下新增 inline Windows 路径分词扩展，在 Marked 转义前保留 `C:\demo\.hidden\note.txt` 与 UNC 路径原文 |
| BL-03 | P2 | 离线横幅遮挡标题 | `packages/overlay/src/styles/surfaces/conn-banner.css` | CLEAN | **Wave 3 根治**：对齐 Settings 已有 `body:has(.conn-banner)` 机制，在离线/重连横幅可见时为 `.chat-header` 与 `.chat-home-dock-toggle` 预留 `--ui-conn-banner-clearance` 顶部空间 |
| BL-04 | P2 | 恢复超时误报坏链接 | `packages/overlay/src/store/app.ts`, `services/init.ts`, `components/App.tsx`, `i18n/{en-US,zh-CN}.json` | 源码 CLEAN；i18n 精确 hunk | **Wave 3 根治**：区分 `kind: "link"` 与 `kind: "restore"`（含可点击重试动作），普通恢复超时展示可重试的双语恢复失败提示 |
| BL-05 | P2 | 定时任务状态与历史矛盾 | `packages/overlay/src/components/settings/scheduled-automations/{automation-view-model.tsx,views.tsx,controller.ts}`, `i18n/{en-US,zh-CN}.json` | 源码 CLEAN；i18n 精确 hunk | **Wave 3 根治**：首次运行进行中且尚无历史行时展示“等待首次运行记录”而非“尚未运行”，运行中自动同步历史 |
| BL-06 | P3 | 切回草稿被他项目模型覆盖 | `packages/overlay/src/services/{composer-draft-records,composer-draft,composer-model,workspace/scope}.ts`, `app/OverlayComposer.tsx` | CLEAN | **Wave 3 根治**：在 `ComposerDraftEntry` 上保存显式 `model`/`variant`，切回带草稿工作区时恢复该草稿自身选择，仅全新草稿回退全局默认 |
| BL-07 | P3 | 定时任务双时钟分钟差 | `packages/opencorvus/src/scheduler/automation/views.ts`, `packages/overlay/src/services/automations.ts`, `components/settings/scheduled-automations/views.tsx`, `i18n/{en-US,zh-CN}.json` | 源码 CLEAN；i18n 精确 hunk | **Wave 2+3 根治**：后端暴露 `fireStartedAt`（与 `lastRun` 同源），历史行展示统一触发时间，目标启动分钟不同时附加“目标开始于 …”标签 |
| BL-08 | P3 | Shell 审批泄漏协议键名 | `packages/overlay/src/utils/permission-grant-scope.ts`, `i18n/{en-US,zh-CN}.json` | 源码 CLEAN；i18n 精确 hunk | **Wave 3 根治**：共享格式化器采用双语人类可读标签（工作目录、重定向、沙箱提权），技术详情区保留原始协议键，不触碰脏文件 `PermissionRequestContent.tsx` |

---

## 三、分波次实施与验证计划

1. **Wave 1（后端执行、总线、Rollout 与权限边界）**：实施 `BI-01`、`BI-02`、`BI-03`、`BI-04`、`BI-05`、`BK-01`、`BK-02`、`BK-08`、`BL-01`。
2. **Wave 2（后端编排、控制面、调度、CLI、ACP 与 SDK）**：实施 `BJ-01`、`BJ-02`、`BJ-03`、`BJ-04`、`BJ-05`、`BJ-06`、`BK-03`、`BK-04`、`BK-05`、`BK-06`、`BK-07`、`BK-10`、`BL-07`（后端），并按需同步 OpenAPI / SDK / 双语 API 文档确保 `api:routes-check` 与 `docs:check` 全绿。
3. **Wave 3（Overlay 双语界面优化与可见有头 Chromium 实机复验）**：实施 `BL-02`、`BL-03`、`BL-04`、`BL-05`、`BL-06`、`BL-07`（前端）、`BL-08`，重新构建 `packages/overlay/dist-vite`，在独立端口 `18415`/`18425` 运行 Node.js 可见有头 Chromium（`headless: false`）逐一复验全部 UI 修复（`zh-CN` 亮色与 `en-US` 暗色，含 `1024×768` 与 `1440×900`）并人工审图确认。
4. **交付与同步**：编写聚焦正向契约测试 `packages/opencorvus/test/round16-slices-bi-bl-remediation.test.ts` 与 `packages/sdk/js/test/attachment-blob-mime.test.ts`、`packages/overlay/test/round16-bl-contracts.test.ts`（纯逻辑，零 UI 自动化测试），跑通全套质量门槛，按精确路径与精确 hunk 提交，拉取合并 `origin/main` 并推送。

---

## 四、交付台账（实机复验与质量门槛闭环）

- **交付范围**：共处理四路实机审计确认的 30 项缺陷中的 **28 项核心根因**（含全部 4 项 P1：`BI-01`、`BI-02`、`BK-01`、`BK-02`）；其余 2 项因并行工作区脏文件主动顺延不碰撞：
  - `BI-06`（`packages/opencorvus/src/task-api/retention.ts`）：并行任务存在 439 行重构及新增 `retention-operations.ts`，本轮登记顺延。
  - `BK-09`（`packages/opencorvus/src/cli/run-error.ts`）：并行工作区存在未提交改动，本轮登记顺延。
  - 另记录两项随并发主线合并落盘的配合修改：`session/loop-active-turn.ts`（`BI-02` 手动压缩控制上下文接入）与 `scheduled-automations/views.tsx`（`BL-05`/`BL-07` 首跑状态与权威 `fireStartedAt` 渲染）已随并发提交 `1449bb1c8` / `abbaa0f6d` 留在 `HEAD`，其余全部源码、测试与文档由本轮精确提交交付。
- **聚焦正向契约测试（全绿，零负向断言、零 UI 自动化测试）**：
  - `packages/opencorvus/test/round16-slices-bi-bl-remediation.test.ts`：**15/15 PASS**（79 expect 调用，覆盖 `BI-01`–`BI-05`、`BJ-01`–`BJ-06`、`BK-01`–`BK-08`、`BK-10`、`BL-01`、`BL-07`）。
  - `packages/opencorvus/test/session/inbox-activity.test.ts`：**27/27 PASS**（验证 `BI-03` 仅对已证明死亡的 prompt owner 恢复窗口返回非停泊恢复态，存活待机 owner 与显式停泊项契约 100% 保持）。
  - `packages/opencorvus/test/automation-fire-times.test.ts`：**3/3 PASS**；`packages/opencorvus/test/session/fork-interactive-artifact.test.ts`：**7/7 PASS**。
  - `packages/sdk/js/test/attachment-blob-mime.test.ts`：**1/1 PASS**（`BK-06` 保留 `Blob.type` 媒体类型）。
  - `packages/overlay/test/round16-bl-contracts.test.ts` + `workspace-startup-restore.test.ts`：**17/17 PASS**（65 expect 调用）+ `scheduled-automations.test.ts`：**24/24 PASS**。
- **全套静态、类型、拓扑、迁移、国际化与设计系统门槛（全绿）**：
  - `bun run --cwd packages/opencorvus typecheck`：0 错误。
  - `bun run --cwd packages/overlay typecheck`：0 错误；`bun run --cwd packages/overlay build`（含 `check:renderer-surface`）：通过。
  - `bun run --cwd packages/sdk/js typecheck`：0 错误。
  - `bun run check:module-topology`：**2106 模块、12286 静态边、静态环 0、服务端含字面量动态导入环 0、11 项干净导入通过**。
  - `bun run check:package-topology`：**10 工作区包零环、`bun.lock` 对齐**。
  - `bun run check:dead-code`（knip）：全 9 工作区包 0 错误。
  - `bun run check:database-migrations`：**OCV2 v32，32 步重放含外键校验、117 Drizzle 映射、278 索引、132 外键通过**。
  - `bun run check:architecture-index`：**21 篇架构文档、100 条本地链接通过**；`check:control-lease-owners`（21 owner / 23 acquire 点）、`check:control-state-redundancy`（57 表）全通过。
  - `bun run --cwd packages/overlay check:i18n`（2 语言、6011 顶级键）、`check:css-tokens`（15181 引用、288 全局令牌、138 样式表、950 TS/TSX 文件）全通过。
  - `bun run api:routes-check`（基于干净 `HEAD` 快照同步 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/*` 后验证）：**73 路由文件、14 条流全部通过**；`bun run docs:check`（同步 `packages/web/src/content/docs/{,zh-cn/}reference/api.mdx`）：**483 操作、29 分组全部通过**（零外部脏路由污染）。
- **可见有头 Chromium（`headless: false`，Node.js Playwright，独立端口 `18415`/`18425`，全链路 `stream: true`）实机视觉复验与人工逐张审图**：
  - `BL-02`（Windows / UNC 路径保留反斜杠）：中文亮色 `01-bl02-bl08-zh-light-1440.png` 与英文暗色 `13-bl08-approval-en-dark-1440.png` 实机人工审图确认普通文本与行内代码均完整保留 `C:\demo\.hidden\note.txt` 与 `\\server\share\.env`。
  - `BL-03`（`1024×768` 离线横幅不遮挡标题）：中文亮色 `03-bl03-offline-en-dark-1024.png`、恢复态 `04-bl03-recovered-en-dark-1024.png` 与英文暗色 `14-bl03-offline-en-dark-1024.png` 实测横幅底边 `y=82` 与 `.chat-header` 顶边 `y=82` 零重叠，恢复后标题自动回位。
  - `BL-04`（启动恢复失败文案与可点击重试）：实机复验额外发现并顺手根治两处真问题——(1) 失败后 `workspaceEpoch` 递增导致点击重试提前退出（已在 `services/init.ts` 补齐 `{ force: true }`）；(2) 首页右上角 `.chat-home-dock-toggle` 覆盖反馈横幅右上角“重试”按钮并拦截点击（已在 `workspace.04-dock-foundation.css` 与 `conn-banner.css` 为首页 `.oc-feedback` 预留顶部安全区）。修复并重建 `dist-vite` 后，中文亮色 `30-bl04-zh-light-1440-restore-failed.png` / `30-bl04-zh-light-1440-retry-recovered.png` 与英文暗色 `31-bl04-en-dark-1440-restore-failed.png` / `31-bl04-en-dark-1440-retry-recovered.png` 逐张审图确认标题准确、按钮无遮挡且点击一次即恢复原任务。
  - `BL-05` & `BL-07`（定时任务首跑状态与权威时钟一致）：`06-bl05-schedule-running-en-dark-1440.png` 展示“首次运行正在进行中，等待运行记录生成。”（消除与“运行中”矛盾），`07-bl07-schedule-complete-en-dark-1440.png` 汇总卡片与历史行同显 `2026年12月28日 00:13 (Asia/Shanghai)`。
  - `BL-06`（跨项目切换保留草稿文本与显式模型）：`21a-bl06-beta-selected-alt.png` 与 `21-bl06-beta-restored-zh-light-1440.png` 人工审图确认切往 `verify-alpha` 改选 `Astra Main` 后切回 `verify-beta` 仍完整恢复 `BETA DRAFT ONLY` 与 `Astra Alt`。
  - `BL-08`（Shell 审批范围双语本地化）：中文亮色 `20-bl08-approval-zh-light-1440.png`（`工作目录：` / `重定向：否` / `沙箱提权：否`）与英文暗色 `23-bl08-approval-en-dark-1440.png`（`Working directory:` / `Redirection: No` / `Sandbox escalation: No`）均无原始协议键泄漏。
  - 复验结束后 `Get-NetTCPConnection -LocalPort 18415,18425 -State Listen` 核实监听数为 `0`。
