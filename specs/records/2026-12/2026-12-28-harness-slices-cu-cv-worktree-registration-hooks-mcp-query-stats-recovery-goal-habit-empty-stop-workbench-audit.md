# OpenCorvus Harness 深度实机审计（Worktree Project Registration / Session Fork Start Hook / CLI Discovery JSON Alias / MCP OpenAPI Schema Parity / Strict Memory, Squad & Sub-Resource Query Validation / Stats Decimal Parser / Phase-Bearing Interruption Recovery / Project-Memory Habit Guard Isolation / Continuous-Goal Chain Recovery & Explicit Resume / Empty-Stop Delivery Classification / Side Chat Short-Split Layout / Scheduled Provider Readiness / Evolution Gateway Return Focus / Space Inspector Persistence / 12-Color Theme-Aware Chart Palette，Slices CU–CV + CU-2）源码优化与实机复验方案

> 日期：2026-12-28（实机审计覆盖至 2026-12-29 00:03 UTC+8）
> 基线：`main`（审计启动基线 `332343948`，实施前当前 `HEAD = 31ab8bfcb`，OpenCorvus `0.3.15`，Windows 11 + PowerShell 7 + Bun `1.4.3` + Node.js `25.7.0` + Playwright `1.65.2` + 可见 Chromium）
> 审计方式：三路并行只读 Astra（`gpt-6.3-astra`，`xhigh`）实机深度审计（Slice CU 端口 `18731`–`18732`、Slice CU-2 端口 `18733`–`18734` 真实 Gemini LLM 140 次计费调用 + 6 次强杀 + 7 次冷重启、Slice CV 端口 `18735`–`18736` 可见 Chromium 275 张截图，`pageerror = 0`）

---

## 一、Recall（原始需求、硬约束、已读资料与全仓搜索）

### 1.1 用户原始要求

> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 1.2 核心硬约束与验收门槛

- **单源事实与零后备**：每项能力只保留唯一当前实现与单一事实来源；禁止 fallback（后备路径）、双源配置、旧协议兼容层、host 端流程门与合成消息。
- **共性横向审计**：针对调度、恢复、唤醒、并发与终态收敛问题（CU-01、CU-02、CU2-01、CU2-03、CU2-04），已完成全仓调用点横向排查并统一根治共享底层契约。
- **测试契约**：
  - 非 UI（User Interface，用户界面）改动配备聚焦的正向契约测试，禁止新增或保留以“不发生/不存在/不包含”为核心断言的负向测试。
  - UI 改动禁止新增、修改或运行任何 UI 自动化测试；仅允许纯 `.ts` 逻辑单测 + 真实开发/构建服务（端口 `18737`）+ 可见 GUI（Graphical User Interface，图形用户界面）Chromium（`headless: false`、`deviceScaleFactor: 1`）+ 逐张高分辨率人工视觉复核。
- **隔离与工作区安全**：
  - 严格保留并发兄弟任务的全部未提交修改（实测确认本轮 17 项缺陷涉及的源码文件与当前 70 个兄弟脏文件 **0 碰撞**；OpenAPI/SDK/文档同步通过洁净 `HEAD` 快照构建并仅精确合入本轮改动）。
  - `AUTH_FILES=0`、无密钥落盘、禁止 `git reset`/`git clean`/`git rebase`/`--force`/`--no-verify`，全部改动通过完整 `.husky/pre-push` 校验并推送 `origin/main`。

### 1.3 已读实机报告、高分辨率截图与源码清单

- **Astra 只读实机报告**（`scratch/slices-cu-cv/`）：
  - `report-cu.md`：8 项确认缺陷（1 High / 4 Medium / 3 Low；498 次 HTTP、107 次 CLI、53 次 ACP JSON-RPC、6 次冷重启，`REPO_WRITES=0`、`AUTH_FILES=0`、`PORT_18731..18732_LISTENERS=0`）。
  - `report-cu2.md`：4 项确认缺陷（2 High / 2 Medium；140 次真实 Gemini 计费调用、3,407,376 tokens、\$0.5279493、6 次强杀、7 次冷重启，`REPO_WRITES=0`、`AUTH_FILES=0`、`PORT_18733..18734_LISTENERS=0`）。
  - `report-cv.md`：5 项确认缺陷（3 P2 / 2 P3；275 张全视口 PNG 截图、`pageerror = 0`、`REPO_WRITES=0`、`AUTH_FILES=0`）。
- **人工高分辨率复核的 Slice CV 关键缺陷截图**（`MediaResolution: "high"`，10 张）：
  - `077-side-split.png`、`080-side-tab.png`（CV-01 短分栏 Side Chat 按钮溢出与外层滚移）
  - `031-provider.png`、`123-zh-warning.png`（CV-02 目录读取失败零可用模型却报“可用模型正常”）
  - `119-gateway-esc.png`、`130-zh-focus.png`（CV-03 关闭自进化对话后焦点错误落至刷新/立即检查按钮）
  - `127-space-before.png`、`129-space-after.png`（CV-04 进出设置丢弃 Space 选中产物检查器与 `entryID`）
  - `091-palette.png`、`125-zh-chart.png`（CV-05 八分类柱状图与图例仅循环 5 种颜色产生三组撞色）
- **已读核心源码与横向搜索**：
  - 后端/CLI：`server/project-route-context.ts`、`server/routes/{app,experimental,panel,squad-reads,squad-route-contracts,permission,question,space,mcp,orchestrator-reads,orchestrator-artifacts,mission-drafts}.ts`、`server/validator.ts`、`session/{index,fork-session,reply-boundary,process-execution-interrupted-error,assistant-commits,completed-reply,turn-admission,loop,loop-turn,processor,processor-provider-step,processor-stream-attempt,turn-completion,message,message-errors,assistant-contract,message-schema,habit-guard}.ts`、`continuous-goal/{controller,admission,projection,store}.ts`、`hooks/{index,runtime,dispatch}.ts`、`rsi/replay-harness.ts`、`cli/{run-error,cmd/mcp,cmd/auth,cmd/stats}.ts`、`mcp/config-mutation.ts`、`config/mcp-schema.ts`、`memory/injection.ts`、`agent/prompt/memory.txt`。
  - 前端：`components/{SideChatPanel.tsx,ui/AutoGrowTextarea.tsx,ui/AutoGrowTextareaMetrics.ts,RsiGatewayConversationModal.tsx,ArtifactSpace.gallery.ts,settings/scheduled-automations/controller.ts,settings/scheduled-automations/model.ts,settings/rsi-genome/GenomeView.tsx,settings/rsi-genome/controller.ts,interactive-artifact/theme-color.ts,interactive-artifact/inline-vega-view.ts}`、`services/{config-load.ts,rsi-gateway-conversation.ts}`、`app/OverlayRoot.tsx`、`styles/surfaces/side-chat.css`。
  - 全仓搜索：`persistPreparedNext|createNext`（10 处调用点）、`settledRecoveryReply|ProcessExecutionInterruptedError`（7 处恢复调用点）、`aliases:|alias:`（发现 `auth scan` 的 `discover` 别名存在与 `mcp discover` 完全相同的 JSON 错误流缺失）、`\.palette`（确认 `Chart`/`Network`/`Map` 共享 `theme.palette`）。

---

## 二、确认缺陷总表与碰撞排查（17/17 全部洁净可修）

| 编号 | 级别 | 类别 | 问题摘要 | 主修复路径（均 0 碰撞） |
|---|---|---|---|---|
| **CU-01** | High | 破碎感 | 未注册 Git 仓库首次 `POST /experimental/worktree` 因过时路由键 `POST /worktree` 未注册项目而返回 HTTP 500 | `packages/opencorvus/src/server/project-route-context.ts` |
| **CU-02** | Medium | 破碎感 | 会话分叉（及其他直调 `persistPreparedNextInTransaction` 的实时创建路径）遗漏 `SessionStart` 生命周期钩子 | `packages/opencorvus/src/session/index.ts`、`rsi/replay-harness.ts` |
| **CU-03** | Medium | 矛盾感 | `mcp discover --json`（及横向查出的 `auth discover --json`）遇到无效参数时丢失 JSON 错误流退回 stderr 纯文本 | `packages/opencorvus/src/cli/run-error.ts`、`cli/command-info.ts`、`cli/cmd/{mcp,auth}.ts` |
| **CU-04** | Medium | 矛盾感 | 已发布 OpenAPI 3.1.1 MCP 模式允许首尾空白 `name` 与空白首元素 `command[0]`，与服务端实时校验矛盾 | `packages/opencorvus/src/mcp/config-mutation.ts`、`config/mcp-schema.ts` |
| **CU-05** | Medium | 矛盾感 | `GET /panel/knowledge/memory` 执行严格空查询校验返回 400，但 OpenAPI 未声明 400 错误响应 | `packages/opencorvus/src/server/routes/panel.ts` |
| **CU-06** | Low | 历史债 | Expert Squad `/market`、`/diagnostics`、`/inventory-status`、`/market/detail` 静默丢弃拼写错误的查询参数 | `packages/opencorvus/src/server/routes/squad-reads.ts`、`squad-route-contracts.ts` |
| **CU-07** | Low | 破碎感 | `permission`、`question`、`space`、`mcp`、`task`、`mission` 子端点未统一拒绝未知查询参数并同步 400 文档 | `packages/opencorvus/src/server/routes/{permission,question,space,mcp,orchestrator-reads,orchestrator-artifacts,mission-drafts,panel}.ts` |
| **CU-08** | Low | 历史债 | `oc stats` 的 `--models` 未设 `type: "string"`，导致 `0x10`/`1.0`/`1e3` 被接受而 `--days`/`--tools` 拒绝，且 `--models=false` 与 `--no-models` 行为分裂 | `packages/opencorvus/src/cli/cmd/stats.ts` |
| **CU2-01** | High | 破碎感 | 崩溃写入的 `ProcessExecutionInterruptedError` 携带 `phase`（2 键），而 `settledRecoveryReplyPredicateSql` 硬编码 `json_each=1`，导致全部 7 处共享恢复路径将其误判为已收敛终态并丢失连续目标末轮 | `packages/opencorvus/src/session/reply-boundary.ts` |
| **CU2-02** | High | 矛盾感 | Habit Delivery Guard 原样注入整份 `Project MEMORY.MD`（含他会话 `## Active Goals & Handoffs` 与 `## What's in Memory`），导致评审器跨会话劫持当前目标并派生无关子任务 | `packages/opencorvus/src/session/habit-guard.ts` |
| **CU2-03** | Medium | 破碎感 | 连续目标轮次内的合成 Hook / `next_step` 引导消息遭遇崩溃中断后，`planGoalReconciliation` 仅匹配原始 `identity.messageID` 且显式 `PATCH active` 恢复无可用前沿，导致目标长期停滞 | `packages/opencorvus/src/continuous-goal/{controller,admission,store}.ts` |
| **CU2-04** | Medium | 破碎感 | 真实模型零输出 `finish=stop`（仅 `step-start`/`step-finish` 无可见文本/工具/产物）被接受为正常 200 成功回复并在幂等重试时永久重放 | `packages/opencorvus/src/session/{reply-boundary,processor}.ts` |
| **CV-01** | P2 | 破碎感 | 短分栏（`1280×720`）下 Side Chat 多行草稿撑高输入框，将发送按钮挤出面板底部，且 Tab 聚焦迫使外层滚动 118px | `packages/overlay/src/styles/surfaces/side-chat.css`、`components/ui/AutoGrowTextarea{,Metrics}.ts(x)`、`components/SideChatPanel.tsx` |
| **CV-02** | P2 | 矛盾感 | 模型目录读取失败（`catalog.read`）且可用模型数为 0 时，定时任务面板仍将问题归类为 `provider_partial_warning` 宣称“可用模型正常” | `packages/overlay/src/services/config-load.ts`、`components/settings/scheduled-automations/{controller,model}.ts` |
| **CV-03** | P2 | 矛盾感 | 关闭自进化网关对话弹窗后，焦点未返回触发按钮 `rsi-open-gateway-chat`，反而落至 `立即检查` 或 `刷新` 等无关动作按钮 | `packages/overlay/src/services/rsi-gateway-conversation.ts`、`components/RsiGatewayConversationModal.tsx`、`components/settings/rsi-genome/{GenomeView.tsx,controller.ts}` |
| **CV-04** | P3 | 历史债 | 从 Artifact Space 打开设置（`Ctrl+,`）再返回时，临时非活跃触发的重置效应清空选中检查器并剥离 URL 中的 `entryID` | `packages/overlay/src/components/ArtifactSpace.gallery.ts` |
| **CV-05** | P3 | 矛盾感 | Vega-Lite 默认分类色板仅有 5 色（且含高反差近白/近黑与灰），8 分类图表在柱体、图例与导出 PNG 中重复撞色 | `packages/overlay/src/components/interactive-artifact/theme-color.ts` |

---

## 三、根因分析与分项架构优化方案

### 3.1 Slice CU 后端、协议与 CLI（8 项）

1. **CU-01（项目注册路由键单源修复）**：
   - 在 `server/project-route-context.ts` 中将过时键 `"POST /worktree"` 替换为实际挂载路径 `"POST /experimental/worktree"`，并补齐 `/^POST \/experimental\/workspace\/[^/]+$/` 至 `PROJECT_REGISTRATION_ROUTE_PATTERNS`（横向防止未注册 Git 仓库首次创建 workspace 同病）。
   - 保持 `Worktree.readiness` 严格的 generation 校验不变。
2. **CU-02（`SessionStart` 单源提交后触发）**：
   - 将 `persistPreparedNextInTransaction` 增加可选 `options?: { origin?: "live" | "import" | "replay" }`（默认 `"live"`），在其内部 `Database.effect(...)` 提交后钩子中统一派发 `dispatchLifecycleHook({ name: "session.start", projectDir: result.directory, input: { sessionID: result.id }, output: {} })`（仅当 `origin === "live"`）。
   - 删除 `createNext` 中的重复派发；在 `session/index.ts` 的 `importSession` 显式传入 `{ origin: "import" }`，在 `rsi/replay-harness.ts` 显式传入 `{ origin: "replay" }`。
   - 由此 `Session.create`、`Session.fork`、side-chat、chat、mission、task root、worker 均在事务真实提交后触发且仅触发一次，幂等重放与回滚事务不重复触发。
3. **CU-03（CLI 子命令别名与 JSON 错误流单源）**：
   - 在 `cli/command-info.ts` 导出结构化子命令元数据（含 `mcp.scan` 与 `auth.scan` 的 `aliases: ["discover"]`，以及 `session`/`agent`/`sandbox`/`db` 的 JSON 子命令及别名），供 `cli/run-error.ts` 与 `cli/cmd/{mcp,auth}.ts` 共同消费，消除 `JSON_FLAG_SUBCOMMANDS` 手工硬编码分叉。
4. **CU-04（MCP 名称与本地命令可执行项 OpenAPI 3.1.1 单源契约）**：
   - `mcp/config-mutation.ts`：`McpServerNameSchema` 改用单源正则 `/^\S(?:.*\S)?$/`（带 `minLength: 1`）精确表达“至少含非空字符且无首尾空白”，同时保留空白/首尾空白清晰错误信息，令 OpenAPI `pattern` 与运行时完全一致。
   - `config/mcp-schema.ts`：`McpLocal.command` 改用 Zod 4 元组 `z.tuple([McpLocalExecutable], z.string())`（`McpLocalExecutable = z.string().regex(/\S/, "Local MCP server requires a non-empty command executable.")`），在 OpenAPI 3.1.1 准确输出 `prefixItems` 首元素约束 + `items: { type: "string" }`，允许后续空字符串参数 `["node", "script.js", ""]` 同时拒绝 `[]`、`[""]`、`[" "]`。
   - 同步更新历史过期测试 `packages/opencorvus/test/server/mcp-add-exact-name.test.ts` 中断言 `" review-tools "` 返回 200 的过时断言，使之验证当前拒绝首尾空白契约。
5. **CU-05、CU-06、CU-07（全量洁净子路由严格查询校验与 400 OpenAPI 对齐）**：
   - 定义共享 `StrictEmptyQuery = z.object({}).strict()`（配合 `server/validator.ts` 对项目 `directory` 与 SSE `streamInstance` 的既有透明剥离逻辑，不会影响正常项目路由）。
   - `panel.ts`：`GET /knowledge/memory` 补齐 `...errors(400)`；`GET/DELETE /knowledge/memory/:id` 增加 `StrictEmptyQuery` 与 `...errors(400, 404)`。
   - `squad-reads.ts` / `squad-route-contracts.ts`：为 `/inventory-status` 补充 `StrictEmptyQuery`，将 `/diagnostics`、`/market`、`/market/detail` 查询 schema 收敛为 `.strict()`。
   - `permission.ts`、`question.ts`、`space.ts`、`mcp.ts`、`orchestrator-reads.ts`、`orchestrator-artifacts.ts`、`mission-drafts.ts`：补齐全部读写与变更端点的严格查询校验（`ArtifactSpaceScopeQuerySchema` 严格化、`GET /mcp/discovery` 严格化、`GET /task/:taskID/turn-artifacts/detail` 严格化，其余无 query 端点统一挂载 `StrictEmptyQuery` 并补齐 `...errors(400)`）。
6. **CU-08（`oc stats` 统一十进制非负整数语法）**：
   - `cli/cmd/stats.ts` 为 `--models` 声明 `type: "string"`（防止 yargs 将 `0x10`/`1.0`/`1e3` 预转为数字），在统一解析器中先归一化显式布尔字面量（`false`/`"false"` -> 隐藏、`true`/`"true"`/`""` -> `Infinity`），再调用与 `--days`/`--tools` 共享的严格 `/^\d+$/` + `Number.isSafeInteger` 解析器。

### 3.2 Slice CU-2 真实 LLM 恢复、连续目标、Habit Guard 与空停交付（4 项）

7. **CU2-01（`ProcessExecutionInterruptedError` 含 `phase` 的 SQL/JS 单源恢复判定）**：
   - 在 `session/reply-boundary.ts` 中引入 `ProcessExecutionInterruptedPhase`（来自 `process-execution-interrupted-error.ts`）与 `ProcessExecutionInterruptedError`，导出统一判定：
     - SQLite 谓词 `settledRecoveryReplyPredicateSql` 同时承认无 `phase`（1 键：`message`）与带合法 `phase`（2 键：`message` + `phase IN ('provider_stream', 'post_provider_finalization')`），保持严格字段数量与类型校验。
     - 同步导出 `isProcessExecutionInterruptedReply(info)` 供内存侧与 SQL 侧共享同一契约。
   - 一次修复自动覆盖全仓全部 7 个共享调用点（continuous-goal、mission process recovery、protocol delivery、session wake state、turn admission、RSI occurrence settlement）。
8. **CU2-02（Habit Guard 项目记忆常驻规则隔离）**：
   - 在 `session/habit-guard.ts` 新增并导出单源纯函数 `projectStandingHabitText(markdown: string): string`：
     - 解析 Markdown 顶级 `## ` 章节（正确跳过代码块围栏），剥离会话态章节（`Active Goals & Handoffs`、`Active Goals`、`Handoffs`、`What's in Memory`、`Session Handoffs`、`Recent Work`、`Rollouts`）以及任意 `rollout:ses_...` 索引条目，仅保留常驻项目规范与避坑指南（如 `## Project Conventions & Failure Shields` 或无排除标题的纯规范文本）。
     - 若过滤后为空，不向 `habits` 注入空的 `project_memory` 来源。
   - 在 `foreignTurnEntityReferences` 中同步检测并拦截未授权的 `rollout:<sessionID>` 引用；在 `HABIT_GUARD_SYSTEM_PROMPT` 中明确单条项目记忆标签不得凭空追加当前 `userRequest` 之外的新交付物或否决当前已批准操作。
9. **CU2-03（连续目标承接链崩溃恢复与显式恢复前沿）**：
   - 在 `continuous-goal/store.ts` / `admission.ts` / `controller.ts` 建立单源目标轮次输入链归属判定 `resolveGoalTurnRecoveryMessageID(db, owner, previous, latestInput)`：
     - 若 `latestInput.id === identity.messageID`，返回 `identity.messageID`（原控制输入）。
     - 若 `latestInput` 属于 `previous` 当次已接纳轮次的延续链（通过 `continuationInputs(latestInput)` 追溯含 `identity.messageID`，或 `deliveryLane === "next_step"` 且其紧邻前置 assistant 接纳了 `identity.messageID`），则当该 `latestInput` 尚无已收敛恢复回复时，返回 `latestInput.id` 作为当次轮次的恢复目标！
   - `deliverConversation` 与 `assertGoalRecoveryReady` 共享该 `targetMessageID`，在原 `previous` 轮次配额内直接恢复该中断的 hook/steer 输入，不额外扣除 turnBudget、不重复创建控制输入。
   - 同时在 `continuous-goal/admission.ts` 中完善显式 `PATCH active` 后的非重试型已收敛错误前沿：若 `latestInput` 的最终 assistant 发生已收敛错误（如 `ProcessExecutionInterruptedError` 经暂停再恢复、或任意非重试型 `error`）且其 `settledSeq <= goalReplyBoundary(sessionID, goal.revision)`（发生于用户最新显式 `active` 决策之前），产生新前沿 `${info.id}:${goal.revision}`，杜绝目标处于 `active` 却无合法迁移的永久卡死状态。
10. **CU2-04（零输出 `finish=stop` 统一交付证据契约）**：
    - 在 `session/reply-boundary.ts` 导出单源交付证据契约 `hasAssistantDeliveryEvidence(info, parts)` 与对应 SQL 谓词 `isEmptyProviderStopSql(data, messageID)`：
      - 有效用户交付证据定义为：`structured !== undefined` 或存在任意非空 `text`、`tool`、`file`、`interactive_artifact`、`patch`、`source-url`、`source-document`、`source-file` 分片。
      - `step-start`、`step-finish`、`reasoning`、`retry`、`snapshot` 不构成用户可见交付。
    - 在 `session/processor.ts` 完成单步 `runProviderStep` 之后、落盘 `time.completed` 之前：若为普通非工具、非摘要、非中断、无错误的正常 `stop`，但持久化分片不含任何交付证据，调用 `recordFailure` 记为类型化可重试 `APIError`（`isRetryable: true`，`metadata: { code: "empty_response" }`，`finish: "error"`），**完整保留**本次调用的 `step-finish`、`tokens`、`cost` 与 `provider_usage_event` 计费凭据。
    - 同时在 `completedReplyPredicateSql` 与 `isCompletedReplyToUserMessage` 中，对历史已落盘且带有 `step-finish` 却无任何交付证据的 `finish='stop'` 记录按非成功回复处理，防止旧空回复被幂等重放为成功结果（且不影响未写入 `step-finish` 的纯夹具测试）。

### 3.3 Slice CV 桌面端工作台视觉与交互优化（5 项，100% 洁净无碰撞）

11. **CV-01（Side Chat 短分栏高度预算单源约束）**：
    - `styles/surfaces/side-chat.css`：在 `.side-chat-panel` 上设 `overflow: hidden`，确保 Tab 聚焦绝不移动面板外层 `scrollTop`；为 `.side-chat-panel__scroll` 保留可读最小高度；将 `.side-chat-composer` 改为 `display: flex; flex-direction: column; flex: 0 1 auto; min-height: 0;` 并基于 `@container side-chat` 高度单位（`cqh`）约束 composer 与 textarea 的最大高度，同时在短分栏下（`max-height: 360px`）收紧 header/hint/composer 间距，保证 `.side-chat-composer__actions`（含发送按钮）在 `1280×720`、`90%–110%`、`en-US/zh-CN` 与窄 `308px` 停靠宽度下始终完整位于视口内且超长文本在 textarea 内平滑滚动。
    - `components/ui/AutoGrowTextareaMetrics.ts` 与 `AutoGrowTextarea.tsx`：在 `autoGrowHeight()` 中支持可选 `maxHeight` 上限（读取原生计算样式 `maxHeight`），并在容器高度变化时重新测量，确保内联 `style.height` 与 CSS 容器高度预算完全一致且光标自动滚动不失效。
12. **CV-02（定时任务服务商就绪状态与可用模型数对齐）**：
    - `services/config-load.ts`：`providerProjectionIssues` 将 `phase === "catalog.read"`（或无 `providerID` 的 `catalog.*` 阶段错误）标记为 `resource: "catalog"` 而非 `"provider"`。
    - `components/settings/scheduled-automations/model.ts` 与 `controller.ts`：`classifyAutomationProviderLoad` 接收同代际目录计算出的 `availableModelCount`；当存在目录级故障或 `availableModelCount === 0` 时，归类为 `automations.error.provider_setup_failed`（非警告态），同时在 `provider_setup_failed` 与 `provider_partial_warning` 下均保留 `Open Providers` 与 `Retry` 按钮，保持草稿编辑与历史记录可读。
13. **CV-03（自进化网关弹窗关闭焦点单源归位）**：
    - `services/rsi-gateway-conversation.ts`：打开弹窗时捕获触发元素 `opener`（默认为当前 `document.activeElement`）与 `panelRoot`，关闭时保留待消费的归位上下文直至 `resolveRsiGatewayReturnFocus()` 消费完毕。单源解析器优先返回仍连接、可见、未禁用的原触发元素（如 `rsi-open-gateway-chat`），仅在原触发元素已卸载时回退到中性可聚焦标题 `[data-ui="rsi-panel-heading"]`，移除指向 `立即检查`（`rsi-confirm-evolve`）和 `刷新`（`rsi-refresh`）的危险回退。
    - `components/settings/rsi-genome/{GenomeView.tsx,controller.ts}` 与 `components/RsiGatewayConversationModal.tsx`：在 Evolution 面板标题添加 `data-ui="rsi-panel-heading"` + `tabIndex={-1}`，统一调用单源归位解析器并删除两处重复的动作按钮查询逻辑。
14. **CV-04（Artifact Space 设置往返保留选中检查器与 URL `entryID`）**：
    - `components/ArtifactSpace.gallery.ts`：抽离纯过渡判定函数 `classifySpaceGalleryTransition`（可纯 `.ts` 单测），明确区分“临时暂停/恢复（`active` 切换且 `queryParams`、权威与导航意图未变）”与“真实查询或深链变更”。
    - 临时暂停时仅中止在途请求与清理瞬时 busy 标志，完整保留 `selectedID`、`directSelectedItem`、`inspectorExpanded` 与 `opener`；恢复活跃时以 `reload(true)` 刷新并复核当前 `selectedID`（若条目已删除则 404 自动优雅关闭），使检查器与 URL 中的 `entryID` 无损往返。
15. **CV-05（主题感知 12 色图表分类调色板）**：
    - `components/interactive-artifact/theme-color.ts`：新增并导出单源主题感知函数 `categoricalChartPalette(surfaceColor: string)`，根据表面亮度在明/暗主题下各提供 12 种高区分度、避开纯白/纯黑撞色的分类颜色，供 `artifactVisualTheme` 驱动 Vega-Lite 展示与 PNG/SVG 导出（并同步惠及 `NetworkArtifact`、`MapArtifact`），同时完整保留作者显式指定的 `scale.scheme`/`scale.range`/`config.range.category`。

---

## 四、验证计划

1. **后端/CLI/运行时正向契约测试**：
   - 新增聚焦测试 `packages/opencorvus/test/harness-slices-cu-cu2-remediation.test.ts`（正向契约覆盖全部 CU-01..CU-08 与 CU2-01..CU2-04 场景）并更新 `packages/opencorvus/test/server/mcp-add-exact-name.test.ts` 过期断言。
   - 运行全部直接相关 `bun test`、`bun run check:module-topology`、`bun run --cwd packages/opencorvus typecheck`。
2. **Overlay 纯 `.ts` 逻辑契约与构建**：
   - 新增纯 `.ts` 逻辑单测 `packages/overlay/src/test/harness-slice-cv-contracts.test.ts`（零 DOM/组件渲染断言，覆盖 `autoGrowHeight` `maxHeight` 裁剪、`classifyAutomationProviderLoad` + `providerProjectionIssues`、Space 挂起/恢复过渡判定、`categoricalChartPalette` 明暗 12 色唯一性与对比度）。
   - 运行 `bun test --cwd packages/overlay`、`bun run check:i18n`、`bun run --cwd packages/overlay typecheck`。
3. **OpenAPI / SDK / Docs 同步**：
   - 从洁净 `HEAD` 快照执行 `packages/sdk/js build`、`docs:api`、`api:routes-check`、`docs:check`、`packages/sdk/js typecheck` 与 `packages/overlay build`，仅精确合入本轮 OpenAPI/SDK/文档差异。
4. **实机端口 `18737` + 可见 GUI Chromium（`headless: false`）复验**：
   - 从洁净构建快照启动真实 OpenCorvus 服务（`127.0.0.1:18737`），验证：
     - 实机 HTTP/CLI 复验 CU-01（未注册 Git 仓库首次 `POST /experimental/worktree` 返回 200 并持久化）、CU-03（`mcp discover --json --bad` 与 `auth discover --json --bad` 输出结构化 JSON 错误且 stderr 为空）、CU-04/05/06/07（严格校验与 OpenAPI 一致性）、CU-08（`stats --models=0x10` 拒绝、`--models=false` 隐藏、`--models=2` 成功）。
     - 实机可见 Chromium（`headless: false`，`deviceScaleFactor: 1`）完整验证 CV-01（`1280×720` 110% 窄 308px 分栏 en-US & zh-CN 多行草稿下发送按钮可见且 `scrollTop === 0`）、CV-02（0 可用模型 `catalog.read` 故障显示安装失败态而非部分可用警告）、CV-03（关闭自进化弹窗后焦点精确回到 `rsi-open-gateway-chat`）、CV-04（Space 选定产物经 `Ctrl+,` 往返设置后检查器与 URL `entryID` 完整保留）、CV-05（8 分类图表明/暗模式全部 8 条柱体与图例色块互不重复），并逐张人工高分辨率（`MediaResolution: "high"`）复核截图。

---

## 五、实施与实机复验结果

### 5.1 交付提交清单（`main`）

- `7d702ca87`：`docs(specs): add Round 21 Slices CU-CV and CU-2 audit and remediation plan`（落盘本方案并更新 `specs/README.md` 与 `specs/records/2026-12/README.md`）。
- `aea981f96`：`fix(opencorvus): resolve Slices CU and CU-2 ...`（29 文件，完整修复 CU-01..CU-08 与 CU2-01..CU2-04，并横向补齐 `POST /mcp`、`POST /mcp/discovery/import`、`POST /experimental/workspace/:id` 项目注册与 `auth discover --json` 错误流）。
- `719235d65`：`fix(overlay): resolve Slice CV short-split Side Chat layout, scheduled provider catalog readiness, Evolution gateway focus return, Space Settings round-trip persistence, and 12-color theme-aware chart palette`（13 文件，完整修复 CV-01..CV-05 与纯 `.ts` 逻辑契约单测）。
- `0ef2d8def`：`fix(sdk): emit variadic rest tuples for OpenAPI 3.1 prefixItems schemas and sync generated SDK types`（3 文件，修复 `@hey-api/openapi-ts` 将 OpenAPI 3.1 `prefixItems` + `items` 误生成为定长 `[string, string]` 导致的 `McpLocalConfig.command` 类型回退，统一生成 `[string, ...Array<string>]`，配合 `0b86446b2` 完成 OpenAPI 与中英文 API 参考同步）。
- `a8c933d11`：`fix(overlay): keep Evolution gateway return-focus resolver idempotent across Escape close handoff and autofocus`（2 文件，实机可见 Chromium 复验 CV-03 时捕获 `<Dialog>` 在 `Escape` 关闭路径先后经 `closeFromKobalte` 与 `handleCloseAutoFocus` 两次调用 `returnFocusTarget()` 导致单次消费归位目标退化到中性标题的真缺陷，改为纯幂等解析器并补齐双调用契约单测）。

### 5.2 静态检查与聚焦正向契约测试

- `packages/opencorvus`:
  - `bun run --cwd packages/opencorvus typecheck`：0 错误。
  - `bun run check:module-topology`：2,148 模块 / 13,179 静态边，0 环。
  - `test/harness-slices-cu-cu2-remediation.test.ts`：**12/12 通过**（119 断言）；`test/continuous-goal-runtime.test.ts` **1/1 通过**；`test/declarative-hooks.test.ts` **31/31 通过**；`test/project-route-context.test.ts` **14/14 通过**；`test/server/artifact-space.test.ts` **4/4 通过**；`test/server/mcp-add-exact-name.test.ts` **3/3 通过**；`test/session/habit-guard.test.ts` **9/9 通过**。
- `packages/sdk/js` & OpenAPI / Docs：
  - 洁净 `HEAD` 快照下 `bun run --cwd packages/sdk/js build`、`docs:api`、`api:routes-check`（7 规则、73 路由文件、14 流全绿）、`docs:check`（483 ops、29 groups）、`packages/sdk/js typecheck` 与 `test/mcp-local-command-tuple.test.ts`（1/1 通过）全绿。
- `packages/overlay`：
  - `bun test --cwd packages/overlay test/harness-slice-cv-contracts.test.ts`：**6/6 通过**（24 断言，纯 `.ts` 逻辑契约，零 UI 自动化测试）。
  - `bun run --cwd packages/overlay typecheck`：0 错误；`bun run --cwd packages/overlay check:i18n`：通过（2 locales, 6052 keys）；洁净 `HEAD` 快照 `packages/overlay build` 与 `check:renderer-surface` 通过。
- `bun run check:architecture-index`：通过。

### 5.3 端口 `18737` 实机 HTTP / CLI 与可见 GUI Chromium（`headless: false`）复验

基于洁净 `HEAD` 快照（`treeish:f9a03fe7033d`）现编产物 `main-BAV-J4QH.css` + `main-BEIo9K6W.js` 在 `http://127.0.0.1:18737` 执行全链路实机复验（`pageerror = 0`、`AUTH_FILES = 0`）：

- **Slice CU 实机 HTTP / CLI**：
  - **CU-01**：全新未注册 Git 仓库首次 `POST /experimental/worktree` 返回 HTTP `200` 并在磁盘创建 worktree；随后携带返回 `occurrenceID` 执行 `DELETE /experimental/worktree` 返回 HTTP `200`。
  - **CU-03**：`mcp discover --json --not-a-real-flag` 与 `auth discover --json --not-a-real-flag` 均返回非零退出码、标准输出结构化 JSON 错误（`"type":"error"`）且 `stderr` 为空。
  - **CU-04**：实机 `GET /doc` 确认 `McpLocalConfig.command.prefixItems[0].pattern === "\\S"` 且 `POST /mcp` `name.pattern === "^\\S(?:.*\\S)?$"`；实机提交首尾空白名称与纯空白 `command[0]` 均返回 HTTP `400`。
  - **CU-05 / CU-06 / CU-07**：实机 `GET /doc` 声明 `/panel/knowledge/memory` 400 响应；`/panel/knowledge/memory`、`/expert-squad/market`、`/expert-squad/diagnostics`、`/expert-squad/inventory-status`、`/permission`、`/question`、`/mcp`、`/space/artifacts` 携带未知查询 `?bogus=1` 全部返回 HTTP `400`。
  - **CU-08**：`stats --models=0x10`、`--models=1.0` 拒绝（exit `1`）；`--models=false` 与 `--models=2` 通过（exit `0`）。
- **Slice CV 实机可见 GUI Chromium（`headless: false`、`deviceScaleFactor: 1`）与逐张高分辨率人工视觉复核（12 张全视口 PNG）**：
  - **CV-01**（`cv01-en-split.png`、`cv01-en-tab.png`、`cv01-zh-split.png`、`cv01-zh-tab.png`，1280×720、308px 窄停靠、299px 短分栏）：英文暗色与中文浅色下 9 行草稿均在 textarea 内平滑滚动，发送按钮 `↑` 完整位于面板与视口内（en `bottom=681<=712`；zh `bottom=344<=375`），两次 Tab 后 `panelScrollTop === 0` 且 `workbenchScrollTop === 0`。
  - **CV-02**（`cv02-en-schedule.png`、`cv02-zh-schedule.png`）：零可用模型目录读取失败下双语均展示红色错误态横幅（`"Model provider information could not be loaded."` / `"无法加载模型服务商信息。"`），保留 `Open Providers` / `打开服务商设置` 与 `Retry` / `重试` 按钮，已有定时任务与建议列表正常可读。
  - **CV-03**（`cv03-en-esc.png`、`cv03-en-close.png`、`cv03-zh-esc.png`）：英文全局设置视图下 Escape 与关闭按钮、中文当前项目卡片视图（含 `立即检查` 按钮）下 Escape 关闭弹窗后，键盘焦点环全部精确归位到 `[data-ui="rsi-open-gateway-chat"]`（`(1158, 92)`），绝不误落至 `刷新` 或 `立即检查`。
  - **CV-04**（`cv04-before.png`、`cv04-after.png`，1440×900）：Space 搜索 `Telemetry` 并选中 `Telemetry flow` 后按 `Ctrl+,` 进入设置再返回，右侧检查器、`msg-artifact` 图表帧与 URL 中的 `entryID=ia:ses_-zUKsxaegzz7nLbtezCN:art_g0Vf72Phj0064wHTQGmL` 完整无损保留。
  - **CV-05**（`cv05-dark-chart.png`、`cv05-light-chart.png`，1280×720）：8 站点 `Rainfall by station` 柱状图在暗色与浅色模式下分别呈现 8/8 互不重复的主题自适应柱体与图例色块，彻底消除 5 色循环撞色与纯白/近黑撞底问题。

### 5.4 隔离与清理

- 实机复验结束后已通过 `POST /shutdown` 正常关闭 `18737` 服务，核实 `PORT_18737_LISTENERS = 0`、`AUTH_FILES = 0`，并清理临时 `verify-home-18737`、`verify-tmp-18737`、`verify-git-unregistered-18737` 与 `dist-vite-cache-*` 目录；并发兄弟任务工作区改动全程零触碰。
