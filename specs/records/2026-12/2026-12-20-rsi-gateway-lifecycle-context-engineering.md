# RSI Gateway 生命周期加固与上下文工程优化方案（Astra 审计与实施）

> 日期：2026-12-20
> 关联架构：[rsi-genome.md](../../current/architecture/rsi-genome.md)
> 影响范围：`packages/opencorvus/src/rsi/{gateway-daemon,operation-store,recovery,learning-queue,retention,runtime-health,kernel-limits,trace-projection,runtime-curator,evolution-engine,skill-crystallizer,publication-authority,budget-ledger,factory-assets}.ts`、新增 `packages/opencorvus/src/rsi/{context-packing,reflective-lessons,inspection-tools,decision-stream}.ts`、`packages/opencorvus/src/server/server.ts`、`packages/opencorvus/test/rsi/**`、`specs/current/architecture/rsi-genome.md`

---

## 一、Recall（原始要求、硬约束、全仓核查与 Astra 审计反馈）

### 1.1 用户原始要求
1. `gateway的生命周期是什么？有上下文管理方案吗？具体如何工作的？`
2. `这是合理的方案吗，主流方案怎么实施？`
3. `让astra分析与优化`

### 1.2 硬约束（遵循 `AGENTS.md`）
- **单一事实来源与零兼容壳**：保持 `GatewayRsiDaemon` 作为自动进化唯一调度中枢；禁止 fallback（后备路径）、双格式测试兼容壳、伪消息或宿主端状态机强迫模型选择工具。
- **零新增数据库迁移（保持 `OCV2` v19）**：全部窗口边界固定、历史教训投影与非回放调用步数计数复用现有 `rsi_operation`、`rsi_event`、`rsi_audit_log`、`rsi_genome_generation`、`rsi_activation`、`rsi_evidence_edge` 与 `rsi_budget_reservation` 表。
- **零新增模块拓扑强连通分量（Strongly Connected Component，SCC）**：新模块仅向下依赖基础原语，严禁反向导入 `gateway-daemon.ts` / `publication-authority.ts`；通过 `check:module-topology --index` 与提交后 `check:module-topology`。
- **零无关 OpenAPI / Software Development Kit（SDK，软件开发工具包）漂移**：不修改 `RUNTIME_EXECUTION_KINDS`（已暴露于 `openapi.json` 的 `RuntimeExecutionAdmissionClosedError`）与公开 `RsiCurationBriefSchema`；使用进程结算门控与内部父操作查询保持 HTTP 公共契约稳定。
- **全部大语言模型（Large Language Model，LLM）交互流式化与预算闭合**：多步只读检索必须走 `LLM.stream` + `RsiBudgetLedger` 逐步骤预留与结算，并增加非回放跨重试调用次数硬上限（覆盖零价格调用）。
- **安全边界不可松动**：保留不可变内核边界、自动巡检最高 Tier 2、内置系统工具默认保护、留出验证集绝对隔离、独立 Critic 完整审 Diff（`64,000` 字符超限 fail-closed 返回 `inconclusive`）、会话级 Genome Pinning。
- **保留并行工作区改动**：工作树中已有并行任务对 `eval-bank.ts`、`publication-authority.ts`（L587–590 资格修订序处理）、`evaluation-plan.test.ts` 与 `specs/current/architecture/rsi-genome.md` 的改动，必须原样保留，绝不覆写或混入无关文件；不触碰 `packages/overlay/**`。
- **仅编写非 UI 正向契约测试**：所有验证采用聚焦正向单元测试与根仓静态/架构门禁。

### 1.3 已读资料与 Astra 只读深度审计结论
已通读 `gateway-daemon.ts`、`operation-store.ts`、`recovery.ts`、`learning-queue.ts`、`retention.ts`、`trace-projection.ts`、`runtime-curator.ts`、`evolution-engine.ts`、`skill-crystallizer.ts`、`publication-authority.ts`、`budget-ledger.ts`、`session-pin.ts`、`replay-harness.ts`、`server.ts`、`execution-settlement.ts`、`kernel-limits.ts` 与 `rsi-genome.md`，并委托 **Astra（`codex exec -m gpt-6.3-astra -s read-only`）** 完成只读源码级审计与 4 项纯内存实验（UTF-16 截断 JSON 解析、仓库 Token 密度估算、SQLite 同毫秒水位演算、AI SDK 7.0.138 多步流式工具行为），确认以下核心根因：

#### A. 生命周期与共享调度缺陷（L1–L15）
1. **L6（P0）停机缺少物理租约校验**：`operation-store.ts:350-360` 的 `jobs` 表未记录认领后的 `ControlLeaseFence`，停机仅凭 `op.state === "running"` 即写库取消，若租约已被其他 Gateway 接管会误杀新所有者的合法运行。
2. **L7（P1）进程停机与用户显式取消混用语义**：`stop()` 调用 `cancel()` 落为 `cancelled`，而 `learning-queue.ts:28-43` 将自动 `cancelled` 计为已消费窗口；若新增启动首检，桌面短会话退出会立即消费整轮 24 小时观察窗口。
3. **L1–L5、L8–L15（P1/P2）守护中枢调度与恢复边界问题**：
   - `gateway-daemon.ts:41,87-100` 缺失启动延迟首次巡检，桌面应用每次开启不足 30 分钟时成熟窗口会被无限期饿死；
   - `startup` 与 `tick` 缺少统一运行实例所有权，且 `stop()` 清除 `shutdown` 标志早于 `server.ts` 关闭监听器，存在停机期重启竞态；
   - `recovery.ts:127-135` 同步等待全部恢复任务跑完才放行新巡检，且巡检循环在全局 daemon 租约内执行全部模型/回放任务，缺少逐作用域异常隔离、公平排序与自动并发上限；
   - 恢复跳过活跃所有者后不会按租约到期时间主动唤醒；`reclaimReplayWorkspaces()` 仅在启动执行未在周期维护执行；指针变更异步缓存失效未被停机追踪排空；
   - 同毫秒观察与 Curator 受理边界存在被提前归入或遗漏的歧义；`runtime-health.ts` 同一激活固定幂等键在遇到 `conflict` / `failed` 终态后失去受控重试能力。

#### B. 上下文工程与多步检索缺陷（C1–C15）
1. **C1–C5（P1）硬字符截断腰斩 JSON 与忽略语言 Token 密度**：
   - `runtime-curator.ts:531-548`、`evolution-engine.ts:335-343` 对序列化 JSON 做固定字符 `sliceUtf16`，实验证明 4000/5000/9000/10000 截断全部导致 `JSON.parse` `SyntaxError`；
   - `evolution-engine.ts:277-281` 仅展示前 12 个资产文件、每文件截前 1200 字符，存在固定视野盲区；`skill-crystallizer.ts:166-205` 轨迹无总体预算；
   - 仓库已有 `Token.estimate()` / `RequestBudget.estimate()` / `ContextBudget.forRequest()`（中英文 1200 字符估算分别为 800 vs 300 Token，差 2.67 倍），三角色均未复用。
2. **C6–C8、C12–C15（P1/P2）证据选择顺序、父子窗口漂移与视图混用**：
   - `trace-projection.ts:55-67` 先 `ORDER BY r.id LIMIT 20` 再在内存按 `focusFingerprints` 重排；
   - 父 Curator 绑定了 `{ sinceMs, throughMs }` 窗口，子 Proposer / Crystallizer 重查证据时丢失父窗口导致样本漂移；
   - `evolution-engine.ts` 将 `search_parent` 资产与实时部署的技能/专家团信息混合注入，且未核验提案 `evidenceRefs` 归属授权集合；`reviewedClusters` 未反映实际进入上下文的聚类条数。
3. **C9（P2）跨窗口缺乏结构化历史失败教训**：Curator / Proposer / Crystallizer 均看不到近期被拒、熔断、回滚或 `noop` 的稳定原因模式。
4. **C10–C11（P1）多步流式工具收集与非回放调用步数缺口**：
   - `llm/activity.ts:872-886` 的 `collectLLMText()` 跨步拼接全部文本，不能安全用于多步工具调用后解析最终步骤 JSON；
   - `budget-ledger.ts:126` 对无 `runID` 的非回放调用跳过步数上限校验，缺乏跨重试调用次数硬上限。

---

## 二、分项优化实施方案

### 2.1 方案 A：统一 Gateway 生命周期与共享调度加固
1. **集中参数面（`rsi/kernel-limits.ts`）**：
   - 新增 `daemonLimits`（`initialPatrolDelayMs: 15_000`、`maximumPatrolIntervalMs: 30 * 60_000`、`maintenanceRetryMs: 60_000`、`automaticParallelism: 2`）与 `decisionLimits`（Proposer `maxModelCalls: 3`、`maxToolCalls: 4`、单工具结果 `1500` Token、累计工具结果 `4000` Token、分页 `24`、单次证据 `3`、安全余量 `max(128, ceil(0.05 * C))`）。
2. **物理租约停机保护与中断语义分离（`rsi/operation-store.ts`）**：
   - `LocalJob` 记录认领后的 `fence?: ControlLeaseFence`；
   - 新增内部 `stop()` 停机收敛逻辑：逐项加 `try/catch`，仅在 `op.state === "running" && job.fence && op.lease_id === job.fence.leaseID` 且立即写事务内 `assertControlLeaseInTransaction(db, job.fence)` 通过时持久化中断；失去租约者仅本地 `abort()`；
   - 停机中断走 `interrupt(db, op, new RsiDomainError("operation_interrupted"))`（`failed` 或 `reconciling`，绝不写入 `cancelled`），确保自动窗口不被正常退出消费；显式 `cancel()` 语义与 `staged` 审批保护保持不变。
3. **非阻塞恢复发现与到期唤醒（`rsi/recovery.ts`）**：
   - 拆分 `collectRecoverable()`（逐作用域捕获非 `lease_busy` 异常并返回 `{ ready, failures, nextWakeAt? }`，其中 `nextWakeAt` 追踪被跳过活跃租约的最早到期时间），并在 `scan(resume)` 中保持既有外部行为同时避免单个慢恢复操作无限阻塞无关作用域。
4. **单一 `DaemonRuntime` 与进程停机门控（`rsi/gateway-daemon.ts`、`server/server.ts`）**：
   - 统一维护 `generation`、`AbortController`、单一自适应 `setTimeout`（`.unref?.()`）、`invalidations` 集合追踪与排空；
   - 启动流程：初始化全局基因组 → 非阻塞恢复发现并派发恢复所有者 → 安排 `initialPatrolDelayMs`（15s）后首次主动巡检；后续唤醒按 `min(periodic, nextEligibleAt, leaseExpiry, retryBackoff, pendingDueMs)` 计算（仅取未来时间，无忙轮询）；
   - `daemon` 租约仅在短调度事务内持有，不在租约内等待模型或回放；逐作用域隔离异常；Project 与 Global 统一按「最久/从未自动受理 → 最早成熟 → `scopeKey`」公平排序，受 `automaticParallelism` 约束；周期维护同时执行可中断的 `applyRsiRetention()` 与 `reclaimReplayWorkspaces()`；
   - 提供 `GatewayRsiDaemon.acquireProcessSettlementGate()`（与 `Bus`/`Scheduler`/`EventService` 一致的进程停机门控模式，不改动 `RUNTIME_EXECUTION_KINDS` 和 OpenAPI），在 `server.ts` 的 `quiesce()` 中贯穿 `originalStop()` 防止停机窗口内重启，若监听器停止失败则安全 `rollback()` 恢复。
5. **同毫秒水位边界与熔断受控重试（`rsi/learning-queue.ts`、`rsi/trace-projection.ts`、`rsi/retention.ts`、`rsi/runtime-health.ts`）**：
   - 在自动梳理受理事务内将 `created_ms === throughMs` 的已纳入观察 ID 写入 `rsi_evidence_edge`（`rel = "window_boundary"`），下一窗口通过同表精确排除已消费同毫秒记录（0 迁移，兼容历史窗口）；
   - `retention.ts` 支持 `AbortSignal` 提前让出；
   - `runtime-health.ts` 对同一激活仅在无在途/已激活 `circuit_break` 且前次尝试落入 `conflict`/`failed` 终态时允许生成带序号的新幂等键受控重试（上限有界，避免死循环）。

### 2.2 方案 B：按完整条目 Token 预算装箱与一致证据投影
1. **新增 `rsi/context-packing.ts`**（零 DB/Gateway/Publication 依赖，纯函数）：
   - 复用 `Token.estimate()` / `RequestBudget.estimateJsonValueTokens()` / `RequestBudget.estimate()` 与 `ContextBudget.forRequest()` 的 `usableBudget`；
   - 提供确定性分组按条目完整装箱（先算必选上下文 + 安全余量 + 可选多步预留，按组权重与优先级逐条装入完整对象、超大单条跳过或输出结构化索引、闲置预算再分配，最终用 `RequestBudget.estimate()` 复核，必选超限抛出 `RsiDomainError("prefix_budget_exceeded")`）；
   - 彻底移除 `runtime-curator.ts`、`evolution-engine.ts`、`skill-crystallizer.ts` 中对序列化集合的 `sliceUtf16(JSON.stringify(...))` 硬截断。
2. **统一授权证据投影与父窗口继承（`rsi/trace-projection.ts`、`rsi/publication-authority.ts`、`rsi/runtime-curator.ts`、`rsi/evolution-engine.ts`、`rsi/skill-crystallizer.ts`）**：
   - `trace-projection.ts` 优先按 `focusFingerprints` 排序后再截断返回结构化 `PublicDevelopmentEvidence`（解析 `turns` 数组仅保留脱敏后的 `text` 字段、剔除 `requiredReplyRef`，解析 `parts` 为结构化工具结果数组）；
   - 父 Curator 受理时在内部持久化窗口 `{ sinceMs, throughMs }`（通过父操作 `result`/`basis` 查询，不修改公开 `RsiCurationBriefSchema`），子 `evolve` / `crystallize` 继承同一窗口边界；
   - `runtime-curator.ts` 的 `reviewedClusters` 记录实际装入模型上下文的完整聚类条数（`summary.clusterCount` 保持全窗口 SQL 真实总数）；
   - `evolution-engine.ts` 严格区分 `search_parent` 与 `deployed_effective` 视图，校验提案 `evidenceRefs` 仅允许来自本次授权证据集合；`publication-authority.ts` 对所有 `automatic === true` 请求统一兜底 `maxTier <= 2`（完整保留 L587–590 并行改动）。

### 2.3 方案 C：跨窗口有界结构化历史教训（`rsi/reflective-lessons.ts`）
- 新增 `rsi/reflective-lessons.ts`（0 数据库迁移），通过 `rsi_event` 关联 `rsi_operation`、`rsi_audit_log`、`rsi_genome_generation` 与 `rsi_activation`（回滚与熔断沿 `prior_id` 精确归因被撤回版本）：
  - 扫描当前作用域最近 30 天内最多 128 条相关终态事件，排除当前 `correlation_id`，按 `(kind, reasonCode, modules, tier)` 聚合压缩为最多 8 条；
  - 严格**字段白名单投影**（仅允许枚举化 `kind`/`reasonCode`/`modules`/`tier`/`origin`/`criticVerdict`/`count`/`ageDays`），绝不读取或暴露 `request.qualification`、`result.proposal`、`evaluation.reports`、`review.notes`、`holdout_pass_rate`、`verifier_ref`、`evidence_ref`、`audit.details`/`summary` 原文；
  - 通过 `context-packing.ts` 注入 Curator、Proposer、Crystallizer 上下文。

### 2.4 方案 D：Proposer 受限只读渐进式检索与多步决策流
1. **新增 `rsi/inspection-tools.ts`**：
   - 基于当前操作冻结的 `InspectionSnapshot`（仅含当前作用域授权资产与授权开发证据，严守 `allowBuiltinToolEvolution` 与 `allowedModules`，绝不暴露任意文件/DB/Factory/留出集）构造 3 个原生只读 AI SDK 工具：
     - `list_genome_assets({ view, kind?, cursor?, limit? })`
     - `read_genome_asset({ ref, startLine?, lineCount? })`
     - `inspect_evidence({ refs })`
   - 同步扣减工具调用次数（`maxToolCalls: 4`）与累计返回估算 Token（单次 ≤ `1500`、累计 ≤ `4000`），防止单步并行调用竞态超限。
2. **新增 `rsi/decision-stream.ts`**：
   - 封装 `collectDecisionStream()`：复用 `withLLMActivity()`、`chunkHeartbeatKind()`、`chunkRequiresReplayProtection()` 与 `NonReplayableLLMActivityPolicy`；
   - 每次 `start-step` 重置当前步文本缓冲，确保最终仅解析最后一步 `finishReason === "stop"` 的文本；若耗尽 `maxSteps` 仍停在 `tool-calls` 则返回明确 `RsiDomainError("replay_step_limit")`，禁止伪造用户催促消息；通过 `activityFailureCause()` 还原原始 `RsiDomainError`。
3. **非回放调用次数硬上限（`rsi/budget-ledger.ts`）**：
   - `RsiAccountingContext` 新增可选 `decision?: { decisionID: string; maxModelCalls: number; deadlineMs: number }`；
   - 在 `reserve()` 同一立即写事务内按现有 `rsi_budget_reservation` 统计该 `decisionID` 跨重试累计调用数（包含零价格调用）及截止时间，超限抛出 `RsiDomainError("replay_step_limit")` / `RsiDomainError("timeout")`；
   - `evolution-engine.ts` 为普通 Proposer 直接暴露 3 个只读工具（`toolChoice: "auto"`, `stopWhen: isStepCount(maxModelCalls)`），模型可直接一步输出 JSON，也可自主按需检索；同步更新 `factory-assets.ts` 中 Proposer 提示词与 `specs/current/architecture/rsi-genome.md`。Critic 与 Meta Research 保持现有单次完整审查与对称约束不变。

---

## 三、验证与验收计划

1. **新增聚焦正向契约测试**：
   - `packages/opencorvus/test/rsi/gateway-lifecycle.test.ts`
   - `packages/opencorvus/test/rsi/context-packing.test.ts`
   - `packages/opencorvus/test/rsi/reflective-lessons.test.ts`
   - `packages/opencorvus/test/rsi/inspection-tools.test.ts`
   - `packages/opencorvus/test/rsi/decision-stream.test.ts`
   - 同步修正因 `turns` 结构化数组或强制记账上下文受影响的既有测试夹具（不保留旧格式双协议）。
2. **回归测试与全仓门禁**：
   - 全量 `packages/opencorvus/test/rsi/*.test.ts` + `test/llm/activity.test.ts` + `test/usage/stream-ledger.test.ts` + `test/prepared-request-budget.test.ts` + `test/server-runtime-quiesce.test.ts`；
   - `bun run --cwd packages/opencorvus typecheck`；
   - 根仓门禁：`check:database-migrations`、`check:control-state-redundancy`、`check:control-lease-owners`、`check:ai-runtime`、`check:sdk-imports`、`check:package-topology`、`check:architecture-index`、`api:routes-check`、`docs:check`、`check:module-topology --index` 及提交后 `check:module-topology`。
3. **主代理独立复核与交付**：
   - 逐文件审阅 Astra 全部 diff，核对安全边界、并行改动保全与零死代码，补充实施验收记录至本文档第四节，精确提交本任务文件并合并上游推送。

---

## 四、实施交付与独立验收记录

### 4.1 交付文件清单
- **新增生产模块（4 个）**：
  - `packages/opencorvus/src/rsi/context-packing.ts`：复用 `ContextBudget.forRequest` / `RequestBudget.estimate` / `Token.estimate` 的按完整条目 Token 预算装箱器，彻底消除 JSON 字符串中途截断。
  - `packages/opencorvus/src/rsi/reflective-lessons.ts`：基于 `rsi_event` + `prior_id` 归因的 30 天/128 事件 → 最多 8 条白名单分类历史教训投影（零数据库迁移、零留出集或原文泄露）。
  - `packages/opencorvus/src/rsi/inspection-tools.ts`：基于冻结 `InspectionSnapshot` 的 3 个受限只读工具（`list_genome_assets`、`read_genome_asset`、`inspect_evidence`）与同步调用数/Token 预算扣减。
  - `packages/opencorvus/src/rsi/decision-stream.ts`：复用 `withLLMActivity` / `NonReplayableLLMActivityPolicy` 的多步流式决策收集器，在 `start-step` 重置当前步缓冲并通过 `activityFailureCause` 透传领域错误。
- **修改生产文件（16 个）**：
  - `packages/opencorvus/src/rsi/{budget-ledger,evolution-engine,factory-assets,gateway-daemon,kernel-limits,learning-queue,operation-store,publication-authority,recovery,retention,runtime-curator,runtime-health,skill-crystallizer,trace-projection,types}.ts`
  - `packages/opencorvus/src/server/server.ts`（`quiesce()` 接入 `GatewayRsiDaemon.acquireProcessSettlementGate()`，保留 `RUNTIME_EXECUTION_KINDS` 与 OpenAPI 公共契约不变）
- **新增正向契约测试（5 个）**：
  - `packages/opencorvus/test/rsi/{gateway-lifecycle,context-packing,reflective-lessons,inspection-tools,decision-stream}.test.ts`
- **适配既有测试（4 个）**：
  - `packages/opencorvus/test/rsi/{comprehensive-audit,deep-integration-audit,expert-squad-evolution,trigger-confidence}.test.ts`
- **架构文档同步（1 个）**：
  - `specs/current/architecture/rsi-genome.md`

### 4.2 主代理独立验证结果
1. **聚焦正向契约与核心回归测试（主代理独立运行）**：
   - 第一批 10 个文件（`gateway-lifecycle`、`context-packing`、`reflective-lessons`、`inspection-tools`、`decision-stream`、`trigger-confidence`、`operation-recovery`、`runtime-health`、`budget-ledger`、`server-runtime-quiesce`）：**45 pass, 0 fail（157 `expect()`）**；
   - 第二批 7 个文件（`comprehensive-audit`、`deep-integration-audit`、`expert-squad-evolution`、`publication-authority`、`llm/activity`、`usage/stream-ledger`、`prepared-request-budget`）：**111 pass, 0 fail（796 `expect()`）**；
   - 另由 Astra 全量运行 35 个 `test/rsi/*.test.ts` 文件共计 242 条测试全部通过。
2. **类型检查与仓库门禁（主代理独立运行）**：
   - `bun run --cwd packages/opencorvus typecheck`：通过（exit 0）；
   - `check:control-lease-owners`（18 owners, 25 sites）、`check:ai-runtime`、`check:sdk-imports`、`check:package-topology`（10 packages）、`check:architecture-index`（21 docs）、`api:routes-check`（40 files）、`docs:check`（459 ops, 28 groups）、`check:database-migrations`：全部通过（exit 0）；
   - `check:module-topology --index`：待暂存后在真实暂存索引与提交后 `HEAD` 上复验。
3. **已知无关工作区门禁说明**：
   - `check:control-state-redundancy` 在当前仓库报错 `bus_publication_owner.retain_history: unclassified persisted field`，系并行提交 `b6827338c` 引入的总线持久化字段尚未登记于冗余检查表，与本次 RSI 改动（零新增表/列）无关；按 `AGENTS.md` 边界不擅自修改无关子系统文件。
