# OpenCorvus 自进化（RSI）可靠性、规模可扩展性与架构扩展性深度根因修复方案

- **日期**：2026-12-23
- **状态**：已完成
- **基线提交**：`9e8c8f002`（RSI 源码与 `e456a2701` 零差异）
- **关联现状架构**：[rsi-genome.md](../../current/architecture/rsi-genome.md)

## Recall

- **用户原始要求**：
  1. 「让astra分析当前的自进化的reliability，scalability和extensibility」
  2. 「仔细思考和修复问题，并再次深度review」
- **验收指标**：
  1. 解决 Astra 源码审计与主 Agent 独立复核确认的全部高杠杆 P1/P2 根因缺陷（共 12 组修复 `F1–F12`，覆盖 `R2–R8、R10、R13–R15、R23、S1–S3、S6–S8、S11–S12、S14、S17、E1–E2、E5`），不破坏既有 8 项核心不变量（唯一发布权威、Session 固定版本、双租约与部署版本栅栏、先预占后执行计费、独立留出证据、完整双臂比较、真实重放隔离、回滚创建新激活）。
  2. 新增可保留用户数据的版本化自动迁移 **OCV2（OpenCorvus Database Epoch 2，OpenCorvus 第二代数据库基线）v26**（`rsi_budget_resolution` 追记表 + 4 个热点索引），通过 `check:database-migrations` 与纯内存 SQLite 查询计划实证（验证 `totals()` 命中索引、`rsi_capsule_run` 领取命中覆盖部分索引、`rsi_plan_member` 命中修订索引）。
  3. 同步更新 OpenAPI（Open Application Programming Interface，开放接口规范）/SDK（Software Development Kit，软件开发工具包）、API 文档、`specs/current/architecture/rsi-genome.md` 及中英文 i18n（Internationalization，国际化）。
  4. 为全部非 UI（User Interface，用户界面）修复编写聚焦正向契约测试（零负向测试、零 UI 自动化测试），跑通全部受影响 RSI 与存储测试、`typecheck`、全部静态/拓扑/路由/文档门禁，并对修改的 `RsiQualification.tsx` 设置界面执行真实可见浏览器截图人工视觉复核。
  5. 全部改动完成后执行二次深度代码审查（Deep Review），确认无回归、无遗漏边界、无双源后备路径，再按共享工作区规则仅提交本任务文件并自动拉取合并推送。
- **硬约束**：
  - 先落盘本规格并索引至 `specs/README.md` 与 `specs/records/2026-12/README.md`，再修改代码；实施严格以落盘方案为准。
  - 修复真实根因；单一事实源；禁止 fallback（后备路径）、旧协议兼容层、影子状态、负向测试、UI 自动化测试及清空数据库；完整保留并行任务的工作区脏文件。
  - 所有大语言模型（Large Language Model，LLM）交互保持流式；凭据与密钥不得写入日志、规格或提交；不得关闭或重启用户进程/窗口。
- **已读资料与全仓搜索结果**：
  - 现状架构：[rsi-genome.md](../../current/architecture/rsi-genome.md)。
  - 全部 `packages/opencorvus/src/rsi/**` 核心模块（重点复核 `budget-ledger.ts`、`evaluation-plan.ts`、`eval-bank.ts`、`evaluator.ts`、`generation-basis.ts`、`publication-authority.ts`、`operation-store.ts`、`recovery.ts`、`genome-repo.ts`、`tree-cache.ts`、`effective-genome.ts`、`invariant-verifier.ts`、`runtime-health.ts`、`retention.ts`、`context-packing.ts`、`meta-evaluation.ts`、`meta-regression-suite.ts`、`replay-harness.ts`、`replay-memory.ts`、`quality-diversity.ts`、`project-skill-benefit.ts`、`gateway-daemon.ts`、`conversation.ts`、`occurrence.ts`、`learning-queue.ts`、`rsi.sql.ts`、`contracts/{genome,mutations,overview}.ts`）。
  - 宿主与迁移集成：`storage/migrations/{index,rsi-authority-v17,rsi-evaluation-v18,rsi-conversation-v22,incident-index-v25}.ts`、`storage/{ddl,schema}.ts`、`session/{processor,loop,loop-turn,completed-reply,index}.ts`、`snapshot/{index,materialize}.ts`、`usage/index.ts`、`skill/skill.ts`、`hooks/index.ts`、`project/{delete,identity-convergence}.ts`、`server/routes/rsi.ts`。
  - Overlay 控制面：`overlay/src/components/settings/RsiQualification.tsx`、`overlay/src/services/{rsi-genome,rsi-event-inbox}.ts`。
  - 全仓调用点检索：核实 `EvalBank.{eligible,summary,checkTransition,validate,draft}`、`measureCritic`、`packContext`、`RsiRuntimeHealth.*`、`groupedEvents`、`replaySources` 全部定义、生产调用点与测试调用点（发现 `meta-evaluation.ts:106-116` 的 `hot` 与 `meta_holdout` 同样遗漏 `runtimeProfileID()` 过滤，`budget-ledger.ts:206-237` 单次 `reserve()` 写锁内最多连续触发 6 次 `totals()` 全表扫）。
- **委托反馈**：
  - 本地 **Astra**（`codex exec -m gpt-6.3-astra -s read-only`，`xhigh` 推理强度，单层只读审计 + 纯内存 SQLite 3.50.4 查询计划实验）完成全部 64 个 RSI 文件与宿主/前端审计，输出 Reliability `3.1/5`、Scalability `2.1/5`、Extensibility `2.8/5` 评估及 R1–R24、S1–S18、E1–E7 实证清单，并排除 18 项伪问题；主 Agent 已逐行复核全部 P1 及核心 P2 源码证据，确认 100% 属实。

---

## 一、问题深度、影响面分析与根因修复设计

### 1.1 Scalability 与预算收敛（`F1–F3`，含 OCV2 v26）

| 编号 | 对应问题 | 根因与影响面 | 根因修复设计 |
| --- | --- | --- | --- |
| **F1** | **S1** | `RsiBudgetLedger.totals()` 使用 `WHERE (? IS NULL OR ...)` 可空参数反模式，击穿 `rsi_day`、`rsi_run_cost` 与 `UNIQUE(op_id, step_key, attempt)` 索引，每次调用全表扫描 `rsi_budget_reservation`；单次 `reserve()` 在 SQLite 写锁内最多连续触发 6 次 `totals()`（含重复查询 `operationID`）。 | 按传入过滤字段动态拼接精准 `WHERE` 子句；未按 `scopeKey` 过滤时省去 `JOIN rsi_operation`；在 `reserve()` 内对同一 `operationID` 仅聚合一次并复用结果。 |
| **F2** | **S2、S3、S7** | ① `rsi_capsule_run` 领取语句 `WHERE plan_id=? AND state='queued' ORDER BY rowid LIMIT 1` 触发临时 B-Tree 排序，1,000 槽领取达 762 万指令；② `rsi_plan_member` 缺少以 `revision_id` 为首列的索引，导致基线稳定性校准与 `EvalBank.calibrate` 扫描历史运行；③ `rsi_operation` 缺少 `(scope_key, kind, updated_ms)` 索引，`getPointerSync()` 扫描全作用域含 `observe` 行。 | 在 **OCV2 v26**（`src/storage/migrations/rsi-convergence-scalability-v26.ts`）新增 4 个索引：① `rsi_run_queued ON rsi_capsule_run(plan_id) WHERE state='queued'`；② `rsi_plan_member_revision ON rsi_plan_member(revision_id, plan_id, pair_id)`；③ `rsi_operation_scope_kind_updated ON rsi_operation(scope_key, kind, updated_ms DESC, id)`；④ `rsi_operation_scope_non_observe ON rsi_operation(scope_key, updated_ms DESC, id) WHERE kind NOT IN ('import','observe')`。同步收紧 `getPointerSync()` 的 `cycleCounter` 查询范围为 `kind='evolve'`，避免扫描海量 `observe` 记录。 |
| **F3** | **R2、R13** | ① 首次收到非 `priced` 用量回执时，`rsi_usage_link` 写入 `micro=NULL`、`reservation.state='uncertain'`，此后 `bindUsageInTransaction()` 因 `prior` 短路永久无法结算，导致 `reconciling` 操作无限重试并锁死对应作用域自动进化；② `overrun()` 全历史检索 `u.micro > r.cap_micro`，单次历史超报价永久冻结作用域付费准入，无审计解除路径。 | 在 **OCV2 v26** 新增不可变追记表 `rsi_budget_resolution(id, call_id, scope_key, kind, resolved_micro, reason, actor, created_ms, UNIQUE(call_id, kind))`（`kind IN ('settle_uncertain','acknowledge_overrun')`），保留原始 `provider_usage_event` 与 `rsi_usage_link` 不变。① `totals()` 使用 `coalesce(u.micro, res.resolved_micro)` 计算已结算费用；② `UsageLedger.record()` 在已有 `prior.micro === null` 且收到后续 `billing_status='priced'` 回执时记录 `settle_uncertain` 追记并置 `state='settled'`；③ `overrun()` 排除已有 `acknowledge_overrun` 追记的旧调用；④ 新增经双租约/审计保护的 `RsiBudgetLedger.resolveUncertain()`、`acknowledgeOverrun()` 及控制面端点 `POST /budget/resolve`（同时支持 `RsiOperationStore` 审计事件与 `RsiRecovery` 即时收敛 `reconciling` 操作）。 |

### 1.2 Reliability 闭环与运行隔离（`F4–F10`）

| 编号 | 对应问题 | 根因与影响面 | 根因修复设计 |
| --- | --- | --- | --- |
| **F4** | **R3、R8** | ① Global 候选编译使用空 `project` 层，若删除或破坏被既有已部署 Project Skill/Hook 依赖的 Global 微工具或能力，Global 可单独通过并激活，随后破坏已部署项目；② `EffectiveGenome.compile()` 抛出的 `skill_tool_unresolved` / `hook_target_unresolved` 等 `RsiDomainError` 在 `RsiRuntimeHealth.turn()` 中落入 `unattributed`，无法驱动熔断器。 | ① 新增 `assertGlobalProjectCompatibility(db, candidateGlobal, activeGlobal, modelFamily)`：当 Global 候选变更/移除 `micro-tools/*`、`hooks/hooks.json` 或 `skills/*` 时，对每个非 `factory` 活跃已部署项目（命中 `GenomeTreeCache` 缓存树且含 `skills/`、`hooks/hooks.json` 或 `micro-tools/`）执行组合编译校验，并在 `PublicationAuthority` 候选准备与最终 `publish()` 写事务内双点守卫；② 在 `EffectiveGenome.compile()` 为契约依赖错误附带归属 `scopeKey` 上下文，并在 `RsiRuntimeHealth.turn()` 将这组基因组编译/契约 `RsiDomainError` 映射为 `"contract"` 故障类别。 |
| **F5** | **R4、S11** | ① `EvalBank.checkTransition()` 调用 `Snapshot.captureRequired(last)` 抓取资格提交时刻的**当前工作区**而非原轮次完成时刻，导致成功树时间归属错配；② `checkTransition()` 以 `crypto.randomUUID()` 物化临时目录，崩溃后 `reclaimReplayWorkspaces()` 查无 `rsi_capsule_run` 记录而永久泄漏。 | ① 在 `session/processor.ts` 终端助手消息落盘（`updateMessage` 触发 `settleOccurrence`）之前，当 `!replayRunID && config.snapshot === true` 且本会话已冻结初始 `rsi_workspace` 时，抓取并冻结终态工作区写入 `session_control` 事件 `control_kind: "rsi_workspace_final"`（`refID = assistantMessage.id`），确保其 `seq` 落入 `[from_seq, through_seq]`；② `EvalBank.checkTransition()` 严格读取绑定于 `spec.successRef` 的 `rsi_workspace_final` 冻结快照（不回退读取实时工作区），并以归属 `operationID` 的 `check-<operationID>-<before\|after>` 标识物化目录；③ `retention.ts` 的 `reclaimReplayWorkspaces()` 同步识别已终态 `rsi_operation` 的 `oc-replay-check-<opID>-*` 目录予以回收；④ `gateway-daemon.ts` 的 `replaySources` 同步投影 `finalTree`。 |
| **F6** | **R6、R7** | ① `EvalBank.eligible()`、`EvalBank.summary()` 及 `meta-evaluation.ts`（`hot` 与 `meta_holdout`）均未过滤 `runtimeProfileID`，单个旧运行环境未过期样本即可导致整个 `EvaluationPlan.seal()` 失败并误导 UI 样本统计；② `EvalBank.draft()` 对 `workspace` 验证器的目标去重忽略项目身份，导致不同项目输出常见文件名（如 `result.json`）彼此误报 `holdout_family_exposed`。 | ① 为 `EvalBank.eligible()`、`EvalBank.summary()` 增加 `runtimeProfile` 过滤参数，并在 `evaluator.ts`、`meta-evaluation.ts`（含 `meta_holdout`）与 `gateway-daemon.ts` 统一传入 `runtimeProfileID()`；② 在 `EvalBank.draft()`（经统一 `VerifierRegistry.goalKey`）将 `workspace` 验证目标绑定到 `[spec.kind, projectID, spec.checkerID, ...paths.sort()]`，保留同项目内重复路径拦截及跨项目标准化提示词去重。 |
| **F7** | **S6、S12、S14** | ① `RsiRecovery.collectRecoverable()` 在 `Database.immediateTransaction` 写锁内同步调用 `pruneOrphanReferences()` 执行 `git for-each-ref` 与逐条 `git update-ref -d`；② `GenomeTreeCache` 仅限 64 棵树未限字节总量，且 `ERR_CHILD_PROCESS_STDIO_MAXBUFFER` 被误分类为 `GenomeRepositoryCorruptError` 触发紧急熔断；③ `packContext()` 超预算回退逐条弹出并全量重估，极端情况下 `O(N²)`。 | ① 将 `pruneOrphanReferences` 拆离 SQLite 写事务：在 `"recover"` 租约保护下先于锁外 `for-each-ref`，仅在有候选引用时短事务查询未保留集合，随后在锁外单次 `git update-ref --stdin` 批量删除；② 为 `GenomeTreeCache` 增加 64 MiB 字节上限淘汰，将 `ERR_CHILD_PROCESS_STDIO_MAXBUFFER` 抛出为非损坏错误 `RsiDomainError("genome_size_limit_exceeded")`；③ 将 `packContext()` 超预算裁剪改为二分查找（`O(log N)` 次 `measure()`，输出逐元素等价）。 |
| **F8** | **S8** | `evaluateMeta()` 修改 `meta/critic.md` 时固定先跑满 `"base"` 的 600 次回归调用再跑 `"candidate"` 的 600 次，候选即使第 1 题即失败也已耗尽全部 1,200 次流式调用。 | 为 `measureCritic()` 增加 `failFast?: boolean` 选项（当 `accuracy === 1`、`acceptance >= 0.9` 或 `stability >= 0.98` 在数学上已不可能达成时立刻提前终止并返回 `state: "regressed"`），并在 `evaluateMeta()` 先以 `failFast: true` 运行 `"candidate"`，未通过立即返回，跳过无意义的 600 次 `"base"` 调用。 |
| **F9** | **R15、R10** | ① `routes/rsi.ts` 的 `runConversationStream()` 依赖进程内监听器，15s 心跳仅写空帧不查库，跨 Gateway 进程写入的对话增量无法送达在线流；② `Skill.installBundle()` 复用目录仅检查 `SKILL.md` 存在，且 `bundleMaterializations` 永久缓存已解决 Promise，支持文件丢失后不会自愈重建。 | ① 在 `runConversationStream()` 跟踪已发送的最大 `seq` / `timeUpdated`，心跳时增量读取已提交变更并推送 `message.upsert`；② 在 `Skill.installBundle()` 校验所有声明支持文件存在，在 `Skill.materialize()` 发现缓存目录缺文件时丢弃旧 Promise 并重新原子安装。 |
| **F10** | **R14** | ① `deleteProject()` 未清理 `Global.Path.data/genome/projects/<projectID>` 仓库；② `identity-convergence.ts` 未将无外键的 `rsi_operation` / `rsi_activation` / `rsi_capsule_revision`（按 `scope_key = 'project:' || id`）纳入不可变嵌入式引用拦截。 | ① 在 `deleteProject()` 提交后清理对应项目基因组 Git 目录（并清除 `GenomeTreeCache` 缓存，清理失败计入 `residue`）；② 在 `identity-convergence.ts` 的 `assertNoEmbeddedProjectIDReferences()` 拦截仍持有 `scope_key = 'project:' || duplicateProjectID` 记录的重复项目收敛。 |

### 1.3 Extensibility 基础与 Overlay 控制面（`F11–F12`）

| 编号 | 对应问题 | 根因与影响面 | 根因修复设计 |
| --- | --- | --- | --- |
| **F11** | **E2、E1、E5** | ① `workspace`、`micro_tool`、`multi_turn_rubric` 校验/目标键/领域映射/分派硬编码散落于 `eval-bank.ts`、`replay-harness.ts`、`quality-diversity.ts`；② `ReplayHarness.run()` 与本地 `bubblewrap` 强耦合，缺少执行后端注册边界；③ `RsiEvolveRequestSchema.targetModules` 硬编码 `.max(6)`。 | ① 抽取单一事实源 `src/rsi/verifiers/registry.ts`（`VerifierRegistry`），集中注册每种验证器的 `kind`、`revision`、`validate`、`goalKey`、`defaultDomain` 与 `verify`，重构 `eval-bank.ts`、`replay-harness.ts`、`quality-diversity.ts` 统一委派；② 在 `replay-harness.ts` 抽取 `ReplayExecutor` 接口与 `describeIsolation()` / `registerExecutor()` 边界，默认实现保持现有 `bubblewrap` 隔离强度不变；③ `targetModules` 上限派生自 `RsiAssetKindSchema.options.length`。 |
| **F12** | **R5、R23、S17** | ① 设置页 `RsiQualification.tsx` 无法勾选 `includeInitialSessionMemory: true`，导致界面创建的样本无法用于项目技能收益验证，且未展示 `finalTree` 可证明状态；② `overlay/src/services/rsi-genome.ts` `mutate()` 每次写死生成新 `crypto.randomUUID()`，网络失败重试可能创建重复任务；③ `overlay/src/services/rsi-event-inbox.ts` `groupedEvents()` 采用 `groups.find()` 呈 `O(N²)`。 | ① 在 `contracts/overview.ts` 与 `gateway-daemon.ts` 为 `replaySources` 补齐 `finalTree` 与 `hasInitialSessionMemory` 字段并同步 SDK/文档；在 `RsiQualification.tsx` 为符合条件的首轮独立项目 Session 提供显式、默认未勾选的初始记忆授权复选框（接入 `zh-CN` / `en-US` i18n）；② 允许 `mutate()` 接受调用方传入 `idempotencyKey`，在 `RsiQualification.tsx` 为同一表单提交动作保留幂等键直至终态；③ 将 `groupedEvents()` 改写为按 `projectID` 索引的 `O(N)` 分组实现。 |

### 1.4 明确不纳入本波次的长期平台化演进项

以下架构演进项涉及独立基础设施或多周架构重塑，保留在后续演进规划，不在本轮混入破坏性变更：
- 独立远程 Linux 容器/VM 重放集群协议（本轮先在 `F11` 落盘 `ReplayExecutor` 边界与 `describeIsolation()` 能力查询）；
- 全新可进化资产注册插件系统与多候选束搜索/锦标赛搜索（需先建立独立确认留出集与多重检验预算治理）；
- 异步网络 Hook 的隔离模拟桩重放（需先定义 Hook 合约模拟协议）。

---

## 二、验证与二次深度 Review 计划

1. **聚焦正向契约测试**（`packages/opencorvus/script/run-tests.ts` 隔离运行）：
   - 现有全部 RSI 测试套件（`test/rsi/*.test.ts`）与存储迁移测试（`test/storage/rsi-*.test.ts`）。
   - 新增/扩展聚焦正向契约测试验证：`S1` 账本索引命中与精确过滤、`S2/S3` OCV2 v26 索引命中与部分索引覆盖、`F3` 不确定计费追记收敛与超报价审计解除、`F4` Global→Project 组合兼容性拦截与合约错误熔断归因、`F5` `rsi_workspace_final` 终态快照绑定与 `check-<opID>` 崩溃回收、`F6` `runtimeProfileID` 过滤与跨项目同路径隔离、`F7` 锁外 `pruneOrphanReferences`、`GenomeTreeCache` 字节上限与 `genome_size_limit_exceeded`、二分 `packContext`、`F8` `measureCritic` 早停与候选先测、`F9` 对话跨进程心跳增量与技能物化损坏自愈、`F10` 项目删除清理基因组目录与身份收敛拦截、`F11` `VerifierRegistry` 与 `ReplayExecutor` 契约、`F12` `groupedEvents` 与幂等键透传。
2. **全套静态与架构门禁**：
   - `bun run check:database-migrations`
   - `bun run --cwd packages/sdk/js build` + `bun run docs:api` + `bun run docs:check`
   - `bun run api:routes-check`、`bun run check:sdk-imports`、`bun run check:ai-runtime`、`bun run check:package-topology`、`bun run check:module-topology`、`bun run check:architecture-index`、`bun run check:control-lease-owners`
   - `bun run --cwd packages/opencorvus typecheck`、`bun run --cwd packages/overlay typecheck`、`bun run --cwd packages/overlay check:i18n`、`bun run --cwd packages/overlay build`
3. **UI 真实可见浏览器视觉复核**：
   - 启动隔离开发模式服务并通过可见桌面浏览器（Node.js + Playwright）打开 `/ui` 中项目设置 → RSI 资格认证面板，实测中英文切换、`includeInitialSessionMemory` 显式授权控件与布局对齐，保存并人工审阅真实截图。
4. **二次深度 Review**：
   - 全部验证通过后，逐文件审查完整 `git diff`，核对每一条并发、事务、租约、迁移、错误处理与契约边界，确保无新缺陷引入后再选择性提交并推送。

---

## 三、二次深度 Review 发现与现场修正

在首轮实现完成后，对本任务全部改动文件进行了逐行二次深度代码审查与可见桌面浏览器视觉复核，额外定位并根治了 8 项边界缺陷：

1. **重复延迟 priced 回执幂等性漏洞**（`packages/opencorvus/src/rsi/budget-ledger.ts`）：原 `RsiBudgetLedger.receipt()` 仅查询 `rsi_usage_link` 而不联接 `rsi_budget_resolution(kind='settle_uncertain')`，导致同一 `callID` 在首次未定价、第二次延迟定价结算后若收到第三次重复定价回执，会在 `UsageLedger.record()` 中重复写入 `provider_usage_event`。已改为联接 `rsi_budget_resolution` 返回 `coalesce(l.micro, res.resolved_micro)`，并同步覆盖孤立手工结算调用，新增正向测试验证重复回执零重复落表。
2. **单项目事件流 `groupedEvents()` 退化回 `O(N²)`**（`packages/overlay/src/services/rsi-event-inbox.ts`）：按项目名分组后若单一项目存在大量超过 60 秒间隔的历史分组，反向线性扫描仍呈 `O(N²)`。已改为按 `Math.floor(createdAt / 60_000)` 桶索引的 `Map<string, Map<number, { group, order }>>`，每条事件仅查询 `[bucket - 1, bucket, bucket + 1]` 至多 3 个桶并按最小 `order` 精确保持与原 `groups.find()` 100% 等价语义，实现严格 `O(1)` 查找与 `O(N)` 分组（1,500 窗口 3,000 事件实测耗时 4.81ms）。
3. **验证器校验双源重复**（`packages/opencorvus/src/rsi/verifiers/micro-tool.ts`、`registry.ts`）：将 `validateMicroToolSpec` 单一定义收敛至 `micro-tool.ts` 并由 `registry.ts` 复用，消除双源校验逻辑且维持零循环依赖。
4. **Global `approve` 写锁内冷缓存 Git 读盘风险**（`packages/opencorvus/src/rsi/publication-authority.ts`）：在 Global `approve` 进入 `publish()` 的 SQLite 写事务前，先于锁外通过 `warmDeployedProjectTrees()` 预热活跃非 `factory` 项目基因组树缓存，确保写锁内 `assertGlobalProjectCompatibility()` 仅执行内存编译校验。
5. **继承前缀误标 `hasInitialSessionMemory`**（`packages/opencorvus/src/rsi/gateway-daemon.ts`）：补齐 `json_extract(mem.payload,'$.inherited_from_session_id') IS NULL` 过滤，与 `replayMemorySource()` 契约完全对齐。
6. **待审批候选引用保留完整性**（`packages/opencorvus/src/rsi/genome-repo.ts`）：在 `findUnretainedCandidateReferences()` 中补入 `state = 'staged'` 保留条件。
7. **`measureCritic` 早停浮点舍入一致性**（`packages/opencorvus/src/rsi/meta-regression-suite.ts`）：将 `Math.floor(totalValid * 0.1)` 改为与终态门禁完全一致的精确比值判定 `(totalValid - validRejected) / totalValid < 0.9` 与 `(trials.length - inconsistent) / trials.length < 0.98`。
8. **可见浏览器视觉复核捕获的 Checkbox 水平挤压缺陷**（`packages/overlay/src/components/settings/RsiQualification.tsx`、`settings.12-self-evolution.css`）：首轮真实桌面截图发现 `Checkbox` 默认 `inline-flex` 导致主标题与说明文字并排挤压；新增 `.rsi-qualify-memory` 垂直 CSS Grid 布局并通过 `check:css-tokens` 与二次中英文可见浏览器截图复核确认修复。
9. **pre-push 树对象拓扑门禁捕获的验证器分层环**（`packages/opencorvus/src/rsi/verifiers/{registry,execute}.ts`、`replay-harness.ts`）：原 `verifiers/registry.ts` 同时持有纯校验/元数据与依赖 `session/llm.ts` 的 `verifyRubric`，通过 `eval-bank.ts` 闭合跨子系统循环。已拆分为纯底层 `VerifierRegistry`（`verifiers/registry.ts`）与重放层 `executeVerifier`（`verifiers/execute.ts`），`module-topology --working-tree` 通过（1907 模块，0 静态环，0 动态 SCC）。

---

## 四、验证证据记录

- **后端测试套件（全部通过，0 失败）**：
  - 全部 34/34 个 `packages/opencorvus/test/rsi/*.test.ts`（含新增 7 组正向契约测试 `reliability-scalability-extensibility.test.ts`，覆盖 `F1–F11` 及 SQLite `EXPLAIN QUERY PLAN` 索引命中实证）；
  - 2/2 个存储迁移测试（`test/storage/rsi-authority-migration.test.ts`、`test/storage/rsi-evaluation-migration.test.ts`）；
  - 项目身份与删除及用量回归测试（`test/project-identity-convergence.test.ts`、`test/project-delete-conflict-contract.test.ts`、`test/usage/usage-stats.test.ts`）。
- **Overlay 非 UI 单元测试（全部通过，0 失败）**：
  - `test/rsi-presentation.test.ts`（11/11）、`test/rsi-gateway-conversation.test.ts`（9/9）、新增 `test/rsi-event-inbox.test.ts`（2/2）。
- **静态、迁移、拓扑、SDK 与文档门禁（全部通过）**：
  - `check:database-migrations`（OCV2 target version 26，内存 SQLite 重放与 `SCHEMA_DDL` 一致）；
  - `packages/sdk/js build` + `docs:api` + `docs:check`（473 ops, 28 groups）；
  - `check:sdk-imports`、`check:ai-runtime`、`check:package-topology`、`check:module-topology`（1904 模块，0 静态环，0 动态 SCC）、`check:architecture-index`（21 篇现状文档）、`api:routes-check`（68 文件，14 流）、`check:control-lease-owners`（21 owners，23 acquire sites）；
  - `packages/overlay check:i18n`（2 locales，5457 keys）、`check:css-tokens`（13917 引用，288 令牌，116 样式表）、`build` + `check:renderer-surface`；
  - `packages/opencorvus`、`packages/overlay`、`packages/sdk/js` 全量 `typecheck`。
- **可见桌面浏览器视觉复核（Node.js + Playwright，`headless: false`，1440×900）**：
  - 启动隔离 `OPENCORVUS_HOME` 开发服务（初始化至 OCV2 v26 并播种真实完整首轮会话及 `rsi_workspace`/`rsi_workspace_final`/`active_prefix_snapshot`/`rsi_prefix`），在 `zh-CN` 与 `en-US` 下均人工审阅真实页面与局部卡片截图，确认新增 `includeInitialSessionMemory` 复选框默认未勾选、可正常切换、主标题与辅助说明垂直对齐清晰、同意声明已同步更新为对比“初始快照与完成时刻快照”，且控制台与页面均 0 错误。
