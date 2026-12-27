# OpenCorvus Harness 第十一轮 Astra 实机深度审计（Slices AK–AN，端口 17991–18004，46 项确证缺陷 / 33 项零冲突根治）与源码优化方案

> 日期：2026-12-27  
> 执行模型：主控 Agent + 本地 Astra（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`，4 路隔离实机只读审计）  
> 目标：系统暴露并根治 OpenCorvus Harness 中的破碎感、跨层矛盾、并发与恢复死锁、静默失败、双源状态与历史债。

## Recall（用户原始要求、约束、已读资料与基线）

- **用户原始要求**：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **硬约束（依据 `AGENTS.md`）**：
  1. 先读取相关源码、核验真实日志/SQLite/截图证据、落盘本方案至 `specs/records/2026-12/`，再修改源码。
  2. 只修真实根因，维持单一事实来源，禁止 fallback、旧协议兼容层、影子状态或仅遮蔽症状的补丁。
  3. 严格保护共享工作区并行会话未提交改动：不修改当前脏文件（如 `packages/sdk/js/src/gen/*`、`packages/overlay/src/i18n/*.json`、`packages/channel-runtime/src/adapters/matrix.ts`、`packages/opencorvus/src/mcp/resources-prompts.ts`、`packages/overlay/src/components/SessionForkLineagePill.tsx`、`FileEditorPane.*`、`mailbox-*`、`scheduled-automations/*` 等），所有后端改动严格保持现有 OpenAPI 契约零漂移。
  4. 调度、队列、唤醒、恢复、并发与终态收敛异常须按共享机制做横向审计与根因治理。
  5. 非 UI 改动补齐聚焦正向契约测试（禁止负向断言）；禁止新增、修改或运行任何 UI 自动化测试；UI 改动必须通过 Node.js Playwright 启动可见 Chromium（`headless: false`）访问 `http://127.0.0.1:<port>/ui`（不单独启动 Vite）并逐张人工目视复核截图。
  6. 精确路径提交并同步 `specs/README.md` 与 `specs/records/2026-12/README.md`，提交后自动拉取合并、检查 `origin/main..HEAD` 并经完整 `.husky/pre-push` 推送至 `origin/main`（禁用 `--no-verify`）。
- **4 路隔离 Astra 实机审计汇总（零仓库写入，端口 `17991`–`17994` / `18001`–`18004`，全部所属进程与监听端口退出清零）**：
  - **Slice AK**（`17991`/`18001`，1,472 次 HTTP、2,801 条 SSE、698 次 SQLite、266 次流式模型请求、6 次硬冷重启、0 次 5xx）：**8 项确证缺陷（4 P1 · 3 P2 · 1 P3）**。报告：`scratch/r11/slice-ak/Slice-AK-Audit.md`。
  - **Slice AL**（`17992`/`18002`，453 次 HTTP、497 次本地辅助请求、9 次 CLI、1,349 条 SSE、76 次 SQLite、2 次冷重启）：**15 项确证缺陷（4 P1 · 7 P2 · 4 P3）**。报告：`scratch/r11/slice-al/Slice-AL-Audit.md`。
  - **Slice AM**（`17993`/`18003`，可见 Chromium，197 组全屏 PNG+DOM JSON，双语/明暗/`1280×800` 与 `1024×768`，8 类交互产物，0 `pageerror`）：**10 项确证缺陷（1 P1 · 4 P2 · 5 P3）**；主控已目视核验 7 张代表性缺陷截图。报告：`scratch/r11/slice-am/Slice-AM-Audit.md`。
  - **Slice AN**（`17994`/`18004`，可见 Chromium，254 组全屏 PNG+DOM JSON，20 个管理表面，8/8 语言×主题×视口组合，0 `pageerror`）：**13 项确证缺陷（8 P2 · 5 P3）**；主控已目视核验 9 张代表性缺陷截图。报告：`scratch/r11/slice-an/Slice-AN-Audit.md`。
- **合计**：**46 项实机确证缺陷（9 P1 · 22 P2 · 15 P3）**；本轮实施 **33 项零冲突源码根因修复（覆盖全部 9/9 P1、15/22 P2、9/15 P3）**，其余 13 项因并行脏文件或 OpenAPI/迁移边界诚实记录延后。

---

## 分波次根因分析与实施计划

### Wave 128 — 后端、执行引擎与通道运行时零冲突根因修复（21 项：全部 9 P1 · 9 P2 · 3 P3）

1. **`AK-01`（P1，并发与终态收敛）— `packages/opencorvus/src/engine/task-root-ingress-delivery.ts`**
   - 根因：`reconcileTerminalAgentLifecycleDelivery` 在调用 `settleTerminalAgentLifecycleFailure` 前先调用 `dispatchRecoveryCandidateExistsInTransaction`，而后者要求整个 `dispatch_agents` 集合全部成员均已结算才返回真；当一名成员被显式取消（尚无适配器结算）且兄弟成员崩溃时形成循环前置条件，导致取消成员永久返回 `already_delivered`、整条 Task 跨多次重启卡死在 `running`。
   - 修复：在写入单成员终态结算前仅使用成员级谓词 `dispatchRecoveryCandidatesInTransaction(db, { descriptors: [input] }).length === 1` 准入结算事务；结算落盘后再由 `collectionDeliveryPlan(input)` 判定集合级代表并投递唯一完成唤醒。
2. **`AK-02`（P1，归档边界与并发）— `packages/opencorvus/src/session/harness-driver.ts`、`packages/opencorvus/src/session/inbox-runner.ts`、`packages/opencorvus/src/server/routes/session/inbox.ts`**
   - 根因：新入队、滞留队列恢复（`/inbox/resume`）与队列声明均未检查 `session.time.archived`，导致隐藏的已归档助手仍能执行新用户输入和恢复的滞留消息。
   - 修复：在入队事务与恢复/声明边界统一检查归档状态，对已归档会话拒绝新入队与恢复执行（保留既有精确 `requestID` 幂等重放与历史只读查询），返回路由契约已声明的 400/409 错误直至显式取消归档。
3. **`AK-03`（P1，Worktree 异步锁泄漏）— `packages/opencorvus/src/task-api/creation.ts`**
   - 根因：关联 Worktree 创建 Task 时，`createTaskInExecutionDirectory` 在 `Worktree.withSandboxAdmission`（持有 `withGitLock` 异步上下文）回调内部调用 `createTaskInner` 并触发后台扫描 `requestTaskControlScanInBackground`；脱离上下文继承外层 Git 锁租约，在 `POST /task` 返回释放锁后后台 4 次激活全部抛出 `Project Git lock ... was released` 耗尽预算。
   - 修复：`createTaskInner` 仅提交持久化 Task 绑定并返回 `taskID`，由 `createTaskInExecutionDirectory` 在 `Worktree.withSandboxAdmission` 完整退栈释放 Git 锁后统一调度 `requestAcceptedTaskReconciliation(taskID)`（含幂等重放命中分支）。
4. **`AK-04`（P1，空历史重试错序）— `packages/opencorvus/src/orchestrator/agent.ts`**
   - 根因：`hasTypedControlOccurrence` 排除了 `event.rootMessage`，导致空 Orchestrator 历史首次收到运维人员跟进消息时，先持久化控制消息 `currentControlMessage` 又进入 `appendCreatorMessage` 分支，将原始创建消息追加在控制消息之后，使助手 `parentID` 落到未绑定的创建消息而触发 `invalid Task-root continuation parent`。
   - 修复：先计算 `currentControlMessage`，再以 `Boolean(currentControlMessage)` 决定 `materializeCreatorBeforeTypedControl` 与 `appendCreatorMessage`，确保任何带控制消息的空历史首轮均按溯源顺序先落盘创建消息、再落盘当前控制消息并以该最终输入运行循环。
5. **`AK-05`（P2，诊断投影矛盾）— `packages/opencorvus/src/engine/task-root-fact-store.ts`、`packages/opencorvus/src/engine/task-root-ingress-reducer.ts`**
   - 根因：诊断事实读取器仅投影 `abandoned` 处置而忽略已提交的 `exhausted`（运行期失败耗尽）处置，导致物理租约过期后归约器把已永久耗尽的入队误投影为 `leased` → `ready`。
   - 修复：在公共事实读取与归约器中统一投影已提交的 `exhausted` 处置与原因，使诊断视图在租约过期前后及重启后均一致返回终态 `exhausted`。
6. **`AK-06`（P2，重放回执目录漂移）— `packages/opencorvus/src/server/routes/orchestrator-reads.ts`**
   - 根因：`POST /task` 创建与重放回执直接返回外层调用方 `Instance.directory`，而非已提交 Task 的规范执行目录（如关联 Worktree），导致按回执目录查询 `/work-ledger` 找不到刚接受的 Task。
   - 修复：从已提交 Task 的根绑定读取并返回规范执行目录。
7. **`AK-07`（P2，中断恢复生命周期未闭合）— `packages/opencorvus/src/session/interrupted-assistant-recovery.ts`**
   - 根因：崩溃恢复关闭未完成助手消息为 `ProcessExecutionInterruptedError` 时未向 `protocol_event` 追加对应 `(sessionID, inputMessageID)` 的终态 `error` 生命周期事件，导致按原输入重放事件流永久停留在 `streaming`。
   - 修复：在精确闭合中断助手消息时，若对应 `(sessionID, inputMessageID)` 生命周期仍处于非终态，则同步追加对应的终态 `error` 事件。
8. **`AK-08`（P3，Task 日志缺标识且时钟归零）— `packages/opencorvus/src/engine/event-log.ts`**
   - 根因：序列化里程碑仅从 `event.payload` 读取 `taskID`/`sessionID`（常为空）且每次内存上下文重建均重置 `t0 = Date.now()`。
   - 修复：优先采用外层权威协议信封的 `aggregateID`/`taskID` 与 `sessionID`，并以持久化 Task 创建时间作为单一时钟原点计算 `elapsed_ms`。
9. **`AL-01`（P1，钩子截断导致安全放行）— `packages/opencorvus/src/hooks/execution.ts`、`packages/opencorvus/src/hooks/index.ts`**
   - 根因：HTTP/命令钩子响应静默截断至 16,384 字节/字符且不传递溢出标记，导致合法 `{"decision":"block","reason":"..."}` 超出 1 字节即 `JSON.parse` 失败，降级为普通反馈并将被拒绝输入直接放行给模型。
   - 修复：`captureHookText` 探测真实溢出并返回 `truncated: boolean`；当结构化 JSON 响应因截断无法完整解析时，若截断前缀已含 `"decision":"block"` 则直接按 `policy` 拦截，否则视作结构化钩子解析故障受 `fail_closed` 约束，杜绝静默放行。
10. **`AL-02`（P1，MCP 目录失败后 500 提示词串联进下一轮）— `packages/opencorvus/src/mcp/scoped-connections.ts`、`packages/opencorvus/src/session/loop-active-turn.ts`**
    - 根因：会话级 MCP 在 `inspectScopedCapabilitySnapshot` 触发非传输类目录校验失败（如重名工具碰撞）时未将连接状态标为 `failed`，抛出未捕获 `CatalogPreparationError` 返回 HTTP 500，且已落盘的用户输入未退役，被下一条无关消息一并送入模型。
    - 修复：在 `scoped-connections.ts` 中捕获非传输的目录校验失败时将其状态发布为 `failed` 并退役该损坏连接（使 `host-session-runtime.ts` 按既有 `failed` 路径优雅跳过而非 500 崩盘）；同时在 `loop-active-turn.ts` 对预模型致命准备异常清理对应未送达输入标记，防止错误输入跨轮串联。
11. **`AL-03`（P1，LINE 假确认回执）— `packages/channel-runtime/src/adapters/line.ts`**
    - 根因：HTTP 200 时丢弃响应体并直接以状态码 `"200"` 合成回执，导致错误 JSON、空体和 HTML 离线页均落盘为 `confirmed`。
    - 修复：严格解析 HTTP 200 响应体，拒绝空体、非 JSON、非对象及携带 `message`/`details` 错误字段的响应（抛出 `DeliveryRejectedError`）；仅对有效 JSON 成功对象（`sentMessages` 或带 `x-line-request-id` 的无错空对象 `{}`）返回真实回执，禁止从 HTTP 状态码合成回执。
12. **`AL-04`（P1，Mattermost 错把错误 ID 当帖子 ID）— `packages/channel-runtime/src/adapters/mattermost.ts`**
    - 根因：HTTP 200 返回应用错误信封 `{"id":"api.post.create_post.permissions.app_error","status_code":403}` 时直接读取 `id` 写入 `confirmed` 与 `provider_id`。
    - 修复：在共享响应解析器中校验 `status_code >= 400`、`id.endsWith(".app_error")`、`detailed_error` 或缺失有效 `channel_id`，一律抛出 `DeliveryRejectedError` 拒收。
13. **`AL-05`（P2）& `AL-12` 客户端诊断保留（P3）— `packages/channel-runtime/src/adapters/slack.ts`、`telegram.ts`、`packages/channel-runtime/src/delivery.ts`**
    - 根因：Slack（`ok: false` 平台拒绝）与 Telegram（`GrammyError` 4xx 拒绝）异常未转换为 `DeliveryRejectedError`，导致投递永久卡死在 `ambiguous` 阻塞后续全部消息；且 `delivery.ts` 向宿主仅上报 `error.name` 丢失具体诊断。
    - 修复：在 Slack/Telegram 适配器边界将确定性平台拒收（`channel_not_found`、`not_in_channel`、`is_archived`、Telegram 400/403 永久错误等）转换为携带完整诊断的 `DeliveryRejectedError`；`delivery.ts` 上报 `error.message || error.name` 作为非空 `evidence`。
14. **`AL-06`（P2，策略拒收事件无限重试）— `packages/opencorvus/src/scheduler/event-settlement.ts`、`packages/opencorvus/src/scheduler/event-service.ts`**
    - 根因：事件触发被 `DeclarativeHookBlockedError` 显式策略拒绝后仍按 60 秒间隔无限重试，删除定义并冷重启后在移除钩子时竟静默执行。
    - 修复：在事件结算路径将确定性策略拒收（`DeclarativeHookBlockedError`）直接落定为终态 `failed`，不排入 `retry_wait`。
15. **`AL-07`（P2，非法点路径静默改写）— `packages/opencorvus/src/scheduler/event-definitions.ts`**
    - 根因：存储未校验的 `match` 键（如 `""`、`"properties..info.title."`），执行时以 `key.split(".").filter(Boolean)` 静默删除空段改变匹配语义。
    - 修复：在定义校验入口统一校验点分路径文法（禁止空键、首尾点、连续空段 `..`），非法键持久化前即抛出类型化 400 校验错误，执行期按已校验分段精确求值。
16. **`AL-08`（P2，RSI 终态取消未占坑幂等键）— `packages/opencorvus/src/rsi/operation-store.ts`**
    - 根因：对已终态操作发起取消时直接返回原目标而未写入取消幂等记录，导致同一幂等键后续可误取消另一活跃操作并使原请求重放报 `409 idempotency_conflict`。
    - 修复：即使目标操作已处终态，仍在同一事务内持久化已完成的 `cancel` 操作记录（绑定 `scope`、`idempotencyKey` 与 `targetOperationID`），保障重放稳定与跨目标冲突拦截。
17. **`AL-09`（P2，代理 URL 控制字符绕过配置校验）— `packages/opencorvus/src/config/environment-schema.ts`、`packages/opencorvus/src/util/network-proxy.ts`**
    - 根因：`environment-schema.ts` 仅依赖 `new URL()` 忽略原始字符串中的 `\t`/`\r`/`\n` 等控制字符，通过 API 与 CLI 校验并持久化后在模型初始化期崩溃。
    - 修复：在 `environment-schema.ts` 复用 `util/network-proxy.ts` 的原始控制字符检查，在配置写入与 CLI 校验边界统一拦截并返回字段级 400。
18. **`AL-10`（P2，Windows 系统代理导出非法端口/地址）— `packages/opencorvus/src/runtime/system-proxy.ts`**
    - 根因：Windows 注册表代理分支直接拼接 `http://` 而不校验端口范围（`1..65535`）与合法主机，导出 `:99999`、`:0`、`:not-port` 与含空格地址。
    - 修复：Windows 分支统一经由严格端点与端口范围解析器校验，丢弃非法条目而不污染环境变量。
19. **`AL-14`（P3，排队后继掩盖队列头重试错误）— `packages/opencorvus/src/scheduler/event-projection.ts`**
    - 根因：从最后入队的 fire（仍 `pending`）读取 `lastError` 与 `lastEvent`，掩盖正在 `retry_wait` 的队列头错误。
    - 修复：优先从活跃非终态队列头（或最近一条含错误的重试/失败记录）投影 `lastError` 与活跃事件诊断。
20. **`AL-15`（P3，WhatsApp / Signal 矛盾响应体确认回执）— `packages/channel-runtime/src/adapters/whatsapp.ts`、`signal.ts`**
    - 根因：HTTP 200 同时返回错误字段与消息 ID/时间戳时直接确认回执。
    - 修复：先检查显式 `error` 字段并抛出 `DeliveryRejectedError`，再提取消息 ID/时间戳（注：`matrix.ts` 当前为并行脏文件，延后处理）。
21. **`AM-01`（P1，稳定未暂存删除阻断 Mission 子 Task 创建）— `packages/opencorvus/src/util/git-source-paths.ts`、`packages/opencorvus/src/engine/git-process.ts`、`packages/opencorvus/src/engine/task-project-archive.ts`**
    - 根因：`gitSourceSnapshot` 已对全部非 gitlink 已跟踪路径做 `lstat` 并感知 `ENOENT`，但 `paths` 仍包含工作区已稳定删除的跟踪文件，导致 `Execution Capsule` 在 `tree-digest.ts` / `filesystem-tree.ts` 误报 `ExecutionCapsuleTreeInspectionConflictError`。
    - 修复：`gitSourceSnapshot` 额外返回 `existingPaths`（过滤枚举瞬间已稳定缺失的跟踪路径，保留 `paths` 供暂存索引与 VCS 状态照常使用）；`gitSourcePaths` / `engine/git-process.ts` 的快照路径读取使用 `existingPaths`，稳定删除不再误报并发冲突，真正读取中途消失的文件仍严格报错。
22. **`AM-05`（P2，预构建前端缺失时仍宣告 UI 可用）— `packages/opencorvus/src/server/overlay-ui.ts`、`packages/opencorvus/src/cli/cmd/serve-impl.ts`**
    - 根因：`serve-impl.ts` 无条件打印 `overlay UI available`，即使冻结的资源目录缺失且 `/ui/` 全程返回 404。
    - 修复：从 `overlay-ui.ts` 导出冻结目录可用性检查，仅当真实存在可用前端包时宣告 `overlay UI available`，否则明确输出 API-only 与需重建后重启提示。

---

### Wave 129 — Overlay Web UI 零冲突前端优化（12 项缺陷：6 P2 · 6 P3，零 `i18n/*.json` 冲突）

1. **`AM-02`（P2）— `packages/overlay/src/services/file-workbench.ts`、`packages/overlay/src/components/workspace-search-model.tsx`**
   - 项目级文件变更事件（含未打开文件）递增工作区文件变更版本 `workspaceFileChangeRevision`，自动使过期查找结果与替换计划失效并刷新预览，防止基于过期结果直接执行批量 `Replace all`。
2. **`AM-03`（P2）— `packages/overlay/src/styles/surfaces/messages.09-maps-notebooks.css`**
   - 在窄容器（`<= 520px` 与 `<= 380px`）中压缩次要缩放控件并赋予活动工作表标签明确最小可读宽度，确保 280px 右侧栏下 `City` / `Totals` 清晰可见。
3. **`AM-06`（P3）— `packages/overlay/src/utils/continuous-goal-presentation.ts`**
   - 识别 `provider_request_rejected:` 系统前缀，复用本地化供应商请求失败摘要渲染中文/英文提示，同时保留原始供应商诊断详情。
4. **`AM-08`（P3）— `packages/overlay/src/components/MissionBoard.tsx`**
   - 删除 Mission 且列表收敛后，若焦点落空至 `BODY`，主动移交至下一张卡片、空态创建按钮或看板标题，防止 `Tab` 跳回应用左上角。
5. **`AM-09`（P3）— `packages/overlay/src/components/interactive-artifact/ChartArtifact.tsx`、`packages/overlay/src/styles/surfaces/messages.07-tables-charts-diff.css`**
   - 修复窄容器下强制 240px 图表宽度溢出预留右侧导出版面导致的导出圆钮遮挡最右柱顶问题：按真实可用内宽测量绘图宽度并在 `.msg-artifact-vega.vega-embed.has-actions` 顶部预留独立操作带高度。
6. **`AN-02`（P2）— `packages/overlay/src/components/settings/ExpertSquadMarketPanel.tsx`**
   - 在专家团市场预览弹窗内部同步渲染安装结果/未确认提示（与页面顶部共享同一状态），避免慢安装未确认告警被弹窗遮罩隐藏并误导用户重复点击安装。
7. **`AN-08`（P2）— `packages/overlay/src/styles/surfaces/settings.04-extensions-channels.css`**
   - 为 `.skill-location-stack`、`.skill-installed-item .s-row-meta` 与路径 `small` 设置 `min-width: 0; max-width: 100%; overflow-wrap: anywhere; white-space: normal;`，消除长路径在 1024px 舒适密度下被右侧硬截断的问题。
8. **`AN-09`（P3）& `AN-10`（P3）— `packages/overlay/src/components/settings/skill-market/mcp-add-draft.ts`、`packages/overlay/src/components/settings/skill-market/McpServers.tsx`**
   - 返回行级自定义请求头校验结果 `validateMcpPropertyKeys`：同时覆盖大小写无关重复名称（`AN-09`）与非法 HTTP Header Token 语法（`AN-10`，复用后端同一正则 `^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$`），为错误行绑定 `invalid` 与可见内联 `role="alert"` 提示，并在用户编辑表单草稿时清理过期 `mcp-add` 提示。
9. **`AN-11`（P3）— `packages/overlay/src/components/settings/skill-market/presentation.ts`**
   - 为 `SkillInvalidError`（含远程索引缺少 `skills` 数组 / `index.json` 场景）提取后端可读错误摘要展示在主提示中，不再退化为泛化的“技能操作失败”。
10. **`AN-12`（P2）— `packages/overlay/src/services/usage-export.ts`**
    - 当用量模型行存在正词元但 `billing.pricedTokens === 0`（完全未定价）时，CSV 导出将 `calculated_cost_usd` 写为空值而非误导性的数字 `0`，同时保留真实零费率已定价行的 `0` 及完整覆盖率列。
11. **`AN-13`（P3）— `packages/overlay/src/components/settings/memory-context/GlobalPreferencesSection.tsx`、`packages/overlay/src/styles/surfaces/settings.03-memory-knowledge.css`**
    - 将超长示例说明从单行输入框 `placeholder` 移至输入框下方可自动换行的 `TextField.Description`（`aria-describedby` 自动关联），消除 1024px 舒适密度下的半词截断。

---

## 并行脏文件与契约边界延后项（13 项）

- **因并行脏文件严格延后（11 项）**：
  - `AL-11`（P2）：`packages/opencorvus/src/mcp/resources-prompts.ts` 脏。
  - `AL-15` Matrix 分支（P3）：`packages/channel-runtime/src/adapters/matrix.ts` 脏（`whatsapp.ts`、`signal.ts` 本轮修复）。
  - `AM-04`（P2）：`packages/overlay/src/components/SessionForkLineagePill.tsx` 脏。
  - `AM-07`（P3）：`packages/overlay/src/components/terminal/views.tsx` 脏。
  - `AM-10`（P3）：`FileEditorPane.controller.tsx`、`FileEditorPane.persistence.ts`、`i18n/*.json` 均脏。
  - `AN-01`（P2）：`packages/overlay/src/components/settings/providers/views.tsx`、`controller.ts` 脏。
  - `AN-03`（P2）、`AN-04`（P2）：`packages/overlay/src/components/settings/expert-squad/actions.ts` 脏。
  - `AN-05`（P2）：`mailbox-model.tsx`、`mailbox-presentation.ts` 脏（并行会话已在实装 `matchesMailboxSearch`）。
  - `AN-06`（P3）、`AN-07`（P2）：`scheduled-automations/views.tsx`、`controller.ts`、`reads.ts`、`i18n/*.json` 均脏。
- **因 OpenAPI / 数据库迁移窗口延后（2 项）**：
  - `AL-12` 宿主侧持久化尝试历史表迁移（P3）：需版本化 SQLite 迁移；客户端 `C/delivery.ts` 完整诊断透传本轮同步落地。
  - `AL-13`（P3）：`rsi/contracts/audit.ts` 新增 `"cancelled"` 枚举涉及 `openapi.json` / `sdk/js/src/gen/*`（当前 SDK 生成目录脏）。

---

## 验证与交付计划

1. **后端与通道正向契约测试**：新建 `packages/opencorvus/test/round11-wave128-astra-remediation.test.ts` 与 `packages/channel-runtime/test/round11-channel-ack-contracts.test.ts` 覆盖 Wave 128 全部 21 项修复的正向契约。
2. **Overlay 纯逻辑正向契约测试**：新建 `packages/overlay/test/round11-wave129-ui-contracts.test.ts` 覆盖纯解析/导出/验证/提示契约（严禁 DOM 渲染或 UI 自动化测试）。
3. **构建与静态门禁**：`packages/channel-runtime`、`packages/opencorvus`、`packages/overlay` 类型检查、`check:i18n`、`check:css-tokens`、`packages/overlay build`、`check:renderer-surface`、`check:architecture-index`。
4. **可见 Chromium 实机交互与人工目视复核**：在隔离端口 `17995` / `18005` 通过 Node.js Playwright 启动可见 Chromium（`headless: false`）访问 `http://127.0.0.1:17995/ui`，覆盖 Wave 129 全部视觉与交互修复并逐张 `read_file` 目视核验截图，确认 0 `pageerror` 与 0 端口监听残留。
5. **精确路径提交与推送**：按 Wave 128、Wave 129、Spec & README 分 3 笔精确路径提交，拉取合并 `origin/main` 后经完整 `.husky/pre-push` 推送。

---

## 实际交付与验证账本

### 精确提交记录

- **Wave 128（后端、执行引擎、SQLite `v31` 迁移与通道运行时）**：`9a62fed26`（`42 files changed, 1239 insertions(+), 145 deletions(-)`）
  - 覆盖 20 项独立根因修复与 `AL-12` 客户端诊断透传（`AK-01`..`AK-08`、`AL-01`..`AL-04`、`AL-06`..`AL-10`、`AL-12` 客户端、`AL-14`、`AL-15` WhatsApp/Signal、`AM-01`、`AM-05`），其中 `AL-06` 通过新增版本化 SQLite 迁移 `packages/opencorvus/src/storage/migrations/event-policy-blocked-v31.ts` 将事件触发终态 `policy_blocked` 纳入表结构约束，保留全部历史行、索引与触发器。
  - 注：`AL-05`（`packages/channel-runtime/src/adapters/slack.ts`、`telegram.ts`）由并行会话于同分支独立落地（`8e88bba07`），本波次未覆盖其工作区改动；4 个共享通道适配器（`line.ts`、`mattermost.ts`、`whatsapp.ts`、`signal.ts`）仅以精确 hunk 隔离提交本任务发送确认修复，保留并行会话的 webhook/envelope 改动。
- **Wave 129（Overlay Web UI 零冲突优化）**：`cbb10bf38`（`16 files changed, 409 insertions(+), 34 deletions(-)`）
  - 覆盖 12 项实机前端缺陷（`AM-02`、`AM-03`、`AM-06`、`AM-08`、`AM-09`、`AN-02`、`AN-08`、`AN-09`、`AN-10`、`AN-11`、`AN-12`、`AN-13`），零 `i18n/*.json` 冲突。
- **规格文档与双索引**：本提交（同步登记 `specs/README.md` 与 `specs/records/2026-12/README.md`）。

### 正向契约测试与静态门禁

- `bun test packages/channel-runtime/test/round11-channel-ack-contracts.test.ts packages/opencorvus/test/round11-wave128-astra-remediation.test.ts`：**12/12 PASS**（53 assertions，零负向断言）。
- `bun test packages/overlay/test/round11-wave129-ui-contracts.test.ts`：**4/4 PASS**（17 assertions，纯逻辑契约，无 DOM/UI 自动化）。
- `bun test packages/opencorvus/test/storage/schema-migration.test.ts`：**55/55 PASS**（含 `v31` 全链路升级验证）。
- `bun test packages/opencorvus/test/scheduler/event-current-frontier.test.ts`：**6/6 PASS**。
- `bun test packages/opencorvus/test/git-source-paths.test.ts`：**8/8 PASS**。
- `bun test packages/opencorvus/test/network-proxy-credentials.test.ts`：**20/20 PASS**。
- `bun test packages/opencorvus/test/declarative-hooks.test.ts`：**32/32 PASS**（单跑验证并发截断多字节用例 `3788ms` 通过）。
- `bun run check:database-migrations`：**PASS**（`OCV2 target version 31, 31 steps replayed with foreign keys checked, 117 Drizzle mappings, 278 indexes, 132 foreign keys and v10..v29 upgrades verified`）。
- `bun run check:control-lease-owners`：**PASS**（`21 owners, 23 acquire sites, all declared`）。
- `bun run check:architecture-index`：**PASS**（`21 current documents indexed, 100 local Markdown targets verified`）。
- `bun run check:sdk-imports` & `bun run check:ai-runtime`：**PASS**。
- `bun run --cwd packages/channel-runtime typecheck`（`tsgo --noEmit`）：**PASS（0 errors）**。
- `bun run --cwd packages/overlay typecheck`、`check:i18n`（2 locales, 5948 keys）、`check:css-tokens`（15105 refs）、`build`（`vite build` + `check:renderer-surface`）：**ALL PASS（0 errors）**。

### 可见 Chromium（`headless: false`）实机交互与人工目视复核

- 启动独立隔离后端 `http://127.0.0.1:17995/ui/`（本地流式模拟辅助端口 `18005`，`0 pageerror`，退出确认 `portsFree=17995:true 18005:true`），逐张人工目视复核 10 张截图并基于首轮目视发现迭代优化了 3 处交互细节（MCP 属性行错误布局防错位、`AN-11` 剔除主提示内嵌原始 Zod JSON 数组、`AM-08` 改为响应 `visibleMissions()` 真实移除后再收敛焦点）：
  1. `01-landing.png` — 首页与实机服务在线状态正常。
  2. `02-an13-memory-1024-en.png` — `AN-13` 英文 1024×768：短占位符 `Add preference`，完整说明自动换行且与 `0 / 4,000` 计数同行无截断（`descClipped: false`）。
  3. `03-an09-mcp-duplicate-header.png` — `AN-09`：大小写无关重复请求头行标红 `aria-invalid="true"`，行内 Name/Value/删除按钮水平对齐（`inputsAlignedY: true`），底部通栏 `role="alert"` 明确提示且提交禁用。
  4. `04-an10-mcp-invalid-header.png` — `AN-10`：非法 HTTP Header Token（`Bad Header:1`）行级拦截、水平对齐且可见告警。
  5. `05-an08-skill-path-wrap-1024.png` — `AN-08` 1024×768：深层嵌套 Windows 路径在芯片内自然折行无横向溢出（`overflowsStack: false`、`scrollOverClient: false`）。
  6. `06-an11-skill-invalid-index.png` — `AN-11`：远程非法索引返回精炼可读主提示（`Remote Skill index ... is unavailable or invalid.`），原始 Zod 详情折叠保留于 `Details >`。
  7. `07-an13-memory-1024-zh.png` — `AN-13` 中文 1024×768：`添加偏好` 短占位符与完整中文示例说明清晰换行显示（`descClipped: false`）。
  8. `08-am08-mission-delete-focus.png` — `AM-08`：删除 `Focus Beta` 且列表收敛后，焦点精确回落至剩余卡片 `Focus Alpha` 的 `button[data-ui="mission-board-card-open"]`（可见焦点高亮，不再落回 `BODY`）。
  9. `09-am09-chart-artifact.png` — `AM-09` 宽内联 Vega 柱状图：导出按钮位于独立顶部操作带（`summaryRect.bottom=256` vs `svgRect.top=269`，`overlap: false`），零遮挡。
  10. `10-am09-chart-narrow-280.png` — `AM-09` 窄内联柱状图（`overlap: false`）与 `AM-03` **280px 窄右侧栏电子表格**：底部 `City` / `Totals` 工作表标签清晰可读、次要 `-`/`+` 缩放按钮在 `<= 380px` 自动隐藏并保留 `100%` 指示。
