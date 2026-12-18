# OpenCorvus RSI-Native Gateway Genome & Automatic Skill Crystallization
# 系统性优化与精炼提案

**审查日期**　2026-12-19  
**审查基线**　`feat/rsi-native-gateway-genome`，HEAD `1f40b1c65ddf8f30488f27afe51685058ee11407`  
**审查对象**　当前工作区实际文件，包括 31 个已修改文件和 4 个未跟踪文件  
**审查性质**　架构审查、实现审计、局部运行实验、系统重构设计

---

## 一、执行摘要

**当前版本不宜默认开启无人值守的全局自动演化。**

最严重的问题集中在三个环节。

1. **发布决策缺乏统一的权威实现。** 已暂存、尚未批准的高级别变更可以通过 Pareto 父代采样进入后续低级别自动发布。被拒绝的代际也可以通过现有回滚或晋升路径重新激活。
2. **评估结果无法充分证明实际能力改善。** 自动生成的评测胶囊全部是 rubric，主要评估一次无工具调用的文本回答。快回路在生产路径上甚至没有实际执行胶囊评测。评测基础设施异常还可能被计作普通失败，继而满足自动发布条件。
3. **运行反馈无法形成可靠的因果闭环。** 当前成功判定、技能贡献、跨项目泛化、熔断健康和费用结算分别使用不同的代理指标，缺少贯穿真实执行轮次、候选版本、验证结果与实际费用的统一身份。

这意味着当前实现已经具备持续修改自身行为的能力，却尚未具备可靠判断这些修改是否有效、是否应该发布、是否应当撤销的能力。

### 建议优先级

| 优先级 | 核心目标 | 建议决策 |
|---|---|---|
| **P0** | 恢复发布、评测、预算和恢复机制的正确性 | 完成前暂停无人值守自动激活 |
| **P1** | 建立真实轨迹评测、技能贡献归因和跨模块验证 | 完成后开放有限范围的自动演化 |
| **P2** | 建立可验证的递归改进、质量多样性搜索与持续泛化 | 依据长期实验结果扩大自动化范围 |

最重要的架构调整是将整套系统收敛到以下不变量。

> 每一次生效的行为变化，都必须能够明确回答它改变了哪个有效运行环境、针对什么真实问题、依据哪些独立证据、相比当前生产版本改善了什么、花费多少，以及如何完整恢复。

---

## 二、Recall 与证据范围

### 2.1 已审阅资料

完整审阅了用户指定的两份规格以及 `packages/opencorvus/src/rsi/` 下全部 17 个 TypeScript 文件，包括额外的 `index.ts`。

同时审阅了指定的路由、Session 集成点、跨会话协调器、Overlay 服务和组件，并横向追踪了以下关联实现。

- Git 代际持久化、数据库迁移与控制租约。
- Agent 工具池、技能定义、技能挂载、工具注册和声明式 Hooks。
- Session 执行终态、Task 结算、Mission 终态闭合。
- Provider 用量账本、流式调用、重试和取消。
- 全局事件总线、持久化发布原语和设置面板。
- `packages/opencorvus/test/rsi/gateway-rsi-genome.test.ts` 现有验收契约。

下文为便于阅读，采用以下精确路径前缀。所有行号均对应本次审查的工作区内容。

| 简写 | 完整路径 |
|---|---|
| `R/` | `packages/opencorvus/src/rsi/` |
| `S/` | `packages/opencorvus/src/` |
| `O/` | `packages/overlay/src/` |
| `T/` | `packages/opencorvus/test/rsi/` |
| `A` | `specs/current/architecture/rsi-genome.md` |
| `D` | `specs/records/2026-12/2026-12-19-gateway-global-rsi-genome-and-skill-crystallization.md` |

### 2.2 实际运行证据

在只读工作区内执行了现有检查器，以及使用 Bun、内存 SQLite 和当前源码函数进行的隔离实验。

| 检查 | 实际结果 |
|---|---|
| `bun run check:database-migrations` | 通过，目标版本 15 |
| `bun run check:control-lease-owners` | 通过，19 个所有者、26 个租约获取点 |
| `bun run check:architecture-index` | 通过，21 份当前架构文档 |
| 已暂存代际参与 Pareto 选亲 | 成功复现 |
| 一次健康后连续失败无法熔断 | 成功复现 |
| 评测全部异常仍满足自动激活分数条件 | 成功复现 |
| 评测提前取消仍产生 `evaluated` | 成功复现 |
| 跨日预算预留被错误扣减 | 成功复现 |
| 重复结算重复计费 | 成功复现 |
| 新微工具无法作为技能的 `required_tools` | 成功复现 |
| 旧结构 v15 数据库重新打开失败 | 成功复现 |
| 中文纠偏误报、漏报与时间水位问题 | 成功复现 |

局部实验直接调用了当前实现中的选亲、差异分类、评估汇总、健康更新等逻辑，部分实验隔离了外部模型、缓存或数据库上下文依赖。它们能够证明相应局部契约存在问题，不能代表完整 Gateway、真实 Provider 或端到端任务验收。

当前环境没有进行真实付费模型调用、生产数据统计以及可见图形界面视觉验收。因此下文不会虚构误报率、实际收益率、线上事故发生频率或视觉验收结论。

---

# 三、P0 — 剩余真实正确性缺陷

## P0-01　Pareto 父代采样能够绕过高级别变更审批

**严重程度：最高。已通过内存数据库实验复现关键路径。**

### 代码证据

- `R/genome-repo.ts:902–949` — `computeParetoCommitList`
- `R/evolution-engine.ts:137–144` — `selectParentCommit`
- `R/evolution-engine.ts:463–470` — 读取采样父代
- `R/evolution-engine.ts:599–605` — 相对于采样父代执行 Smoke Boot
- `R/evolution-engine.ts:696–697` — 相对于采样父代生成 Critic 差异
- `R/evolution-engine.ts:779–808` — 自动激活决策
- `R/genome-repo.ts:1033–1066` — 基于指定父代构建实际提交

Pareto 候选筛选仅排除了：

```ts
row.status !== "rejected"
row.status !== "rolled_back"
row.critic_verdict !== "rejected"
row.critic_verdict !== "inconclusive"
```

因此，满足测量条件的 `staged_l2` 代际仍然可以进入 Pareto 前沿。

### 可复现的数据流

```text
A  当前生产版本
│
├── B  Tier 3 修改 prompts/system.txt
│      已评测，Critic approved，尚待人工审批
│
└── 当前 active 仍是 A

下一轮自动演化选择 B 作为父代

B ── C  Tier 1 新增 Skill
```

系统计算的差异：

```text
B → C     skill                         Tier 1
```

用户实际承受的行为变化：

```text
A → C     prompt + skill                Tier 3
```

本次局部实验得到：

```text
Pareto 候选             B
选中父代                B
相对于 B 的变更等级      1
相对于 A 的变更等级      3
记录的模块               skill
实际改变的模块           prompt, skill
```

`expectedActiveCommit` 即使匹配 A，也只能证明生产指针未被并发修改，无法证明 C 对 A 的行为变化经过审批。

同一缺陷还允许从历史 Pareto 分支重新演化时，静默丢掉当前生产版本中已经发布的其他模块。

### 根因

当前实现混淆了三个身份。

- 搜索父代 `searchParent`
- 实际生产基线 `deploymentBase`
- Git 提交父代 `gitParent`

这些身份可以不同，但系统只使用一个 `parentCommit` 表达它们。

### 修复设计

修改：

- `R/genome-repo.ts`
- `R/evolution-engine.ts`
- `R/rsi.sql.ts`
- `R/types.ts`

明确记录：

```ts
interface GenerationBasis {
  searchParentCommit: string
  deploymentBaseCommit: string
  deploymentBaseRevision: number
  candidateCommit: string
  effectiveChangedAssets: RsiChangedAsset[]
  effectiveTier: RsiTier
}
```

约束：

1. 搜索父代仅提供候选改进来源。
2. 正式评测、审批、授权模块、编辑预算和版本说明统一基于 `deploymentBase → candidate`。
3. 普通演化优先将候选编辑应用到当前生产树。
4. 非当前父代产生的变更必须经过完整的有效差异计算。
5. `staged_l2`、`rejected`、`rolled_back` 可作为历史研究资料，禁止成为可直接部署的父代。
6. 发布事务内重新检查生产基线、策略版本和评测计划身份。

**验收：** 构造上述 A、B、C 三代，断言实际发布提案包含 `prompt + skill`，`effectiveTier = 3`，最终结果为 `staged_l2`。

---

## P0-02　晋升和回滚可以重新激活被拒绝的候选

### 代码证据

- `R/genome-repo.ts:1327–1419`
- `R/genome-repo.ts:1470–1567`
- `R/types.ts:523–542`
- `O/components/settings/RsiGenomePanel.tsx:1195–1240`

`promoteCommit()` 会读取目标 Git 树，解析 manifest 并执行 Smoke Boot，但是没有验证：

- 目标是否正是当前 `staged_commit`。
- 目标是否具有可晋升的代际状态。
- 目标是否已经被 Critic 拒绝。
- 评测是否仍然对应当前生产基线。
- 目标代际记录是否存在且完成有效决策。

`rollback()` 对目标的主要验证则是提交引用格式与 Git 树可读性。

前端进一步扩大了影响面：

```tsx
<Show when={!gen.isActive && gen.smokeBootOk}>
```

被拒绝的候选只要通过了静态 Smoke Boot，也可能显示历史切换按钮。

而 `R/genome-repo.ts:1536–1567` 随后将目标状态更新为 `active`。

### 影响

Critic 的拒绝结论在发布层缺乏约束力。历史审查结果和实际运行资格发生分离。

### 修复设计

由 `GenomeRepository` 提供唯一的发布决策函数，所有指针变更必须在同一事务内调用。

```ts
type PublicationIntent =
  | "automatic_activation"
  | "operator_promotion"
  | "historical_restore"
  | "circuit_breaker"
  | "factory_restore"
```

| 操作 | 必须满足的条件 |
|---|---|
| 自动激活 | 完整评测、有效审批、风险等级合格、生产基线匹配 |
| 人工晋升 | 当前暂存身份匹配、完整评测、Critic 批准、审批主体明确 |
| 历史恢复 | 存在真实历史激活记录，目标仍满足当前内核兼容性 |
| 熔断 | 指向经过验证的上一稳定代际 |
| 出厂恢复 | 明确的 `factory` 状态，能够独立于故障代际完成 |

将拒绝结果作为不可变评估事实保存。重新评估产生新的评估轮次；历史结论保持可追踪。

新增明确错误：

```text
409 STALE_DEPLOYMENT_BASE
409 STAGED_GENERATION_MISMATCH
422 GENERATION_NOT_PROMOTABLE
422 GENERATION_NEVER_ACTIVATED
422 EVALUATION_INCOMPLETE
```

**验收：** 对各状态和每种发布操作建立正向状态转换测试，验证合法转换的目标状态、审计记录和错误契约。

---

## P0-03　手动编辑、自动结晶和剪枝拥有不同的发布规则

### 代码证据

| 入口 | 当前行为 |
|---|---|
| `R/evolution-engine.ts:779–808` | 慢回路依据评测和 Critic 决定激活 |
| `R/skill-crystallizer.ts:382–410` | 微工具只在传入 `evalRunner` 时执行评测，随后自动激活 |
| `R/skill-crystallizer.ts:434–464` | 技能采用相同逻辑 |
| `R/evolution-engine.ts:285–308` | 剪枝按风险等级决定，Critic 为 `skipped` |
| `R/gateway-daemon.ts:460–487` | 手动编辑直接写入 `approved` 和 `autoActivate: true` |
| `R/skill-crystallizer.ts:793–808` | 全局技能晋升未经评测即可激活 |
| `R/genome-repo.ts:1097–1106` | 手动提交默认批准，并豁免高级别暂存条件 |

这与 `A:43–46` 定义的四级风险治理存在实质性偏差。

尤其是快回路，现有两个生产调用点分别位于：

- `S/memory/cross-session-coordinator.ts:149–154`
- `R/gateway-daemon.ts:341–347`

它们都没有传入 `evalRunner`。

因此即使已有完整评测库，生产快回路仍实际走：

```ts
{
  evaluationStatus: "unevaluated",
  rate: null,
}
```

随后直接激活。

即便注入评测器并得到零分，当前代码仍然设置 `autoActivate: true`。

### 修复设计

删除各调用点自行传递的：

```ts
autoActivate
stageForL2
statusOverride
allowManualBudgetBypass
```

改为统一的提交与决策契约。

```ts
interface CandidateSubmission {
  basis: GenerationBasis
  origin: RsiGenerationOrigin
  edits: CandidateEdit[]
  evaluationRunID: string
  criticReviewID: string
  operationID: string
}
```

内核依据持久化证据生成发布决定。

| 风险等级 | 最低发布证据 |
|---|---|
| Tier 1 | 真实相关验证、Smoke Boot、关键回归通过 |
| Tier 2 | Tier 1 条件 + 生命周期事件验证 + Critic |
| Tier 3 | 完整对照评测 + 跨角色影响分析 + Critic + 人工批准 |
| Tier 4 | Tier 3 条件 + 元策略或执行能力专项验证 |

快回路可以快速产生候选，在证据不足时保留为 `experimental`。实验状态的技能必须具备明确的可见范围和加载语义。

手工操作获得的是操作授权，审查结论应当独立记录为真实的审查结果。

**验收：** 同一份 Tier 3 资产通过手动编辑、慢回路和历史分支产生时，得到一致的风险等级、评测要求和晋升契约。

---

## P0-04　评测故障与主动取消可能被判定为有效评测

### 代码证据

- `R/evaluator.ts:506–562`
- `R/evaluator.ts:564–584`
- `R/evolution-engine.ts:681–694`
- `R/evolution-engine.ts:775–780`

执行期间：

```ts
if (input.abort?.aborted) break
```

异常处理期间：

```ts
outcome = {
  passed: false,
  evidence: "...",
  costUsd: 0,
}
```

最终只要存在一条结果，就会返回：

```ts
evaluationStatus: "evaluated"
```

随后 `hasAnyEvaluation` 只要求开发集或留出集其中一个具有结果。

### 已复现实验

使用三个真实内存胶囊记录，注入异常和取消情形，并调用当前评估汇总与发布判定逻辑。

| 场景 | 执行数 | 通过率 | 当前评测状态 | Critic 批准时的自动激活条件 |
|---|---:|---:|---|---|
| 父子代均遭遇全部执行异常 | 3/3 | 0% | evaluated | 满足 |
| 第一条通过后取消 | 1/3 | 100% | evaluated | 满足 |

第二项实验验证了评估汇总与分数判断存在错误。实际生产中的后续 Critic 流仍可能因取消而终止，不能据此断言每次取消都会完成发布。

### 修复设计

扩展评测结果类型。

```ts
type CapsuleOutcome =
  | "passed"
  | "failed"
  | "invalid_oracle"
  | "infra_error"
  | "cancelled"
  | "timeout"
  | "inconclusive"

type EvaluationStatus =
  | "unevaluated"
  | "running"
  | "complete"
  | "incomplete"
  | "cancelled"
  | "invalid"
```

`GenerationEvaluationReport` 增加：

```ts
{
  planID: string
  plannedCount: number
  completedCount: number
  validCount: number
  failedCount: number
  infrastructureErrorCount: number
  cancelledCount: number
  pairedCoverage: number
}
```

发布约束：

- 计划内的必要样本必须完整结算。
- 父子代使用同一评测计划。
- 基础设施失败与行为失败分开计算。
- 取消产生 `cancelled` 终态。
- 零分平局无法构成改善证据。
- 候选必须至少证明一个目标行为改善，或证明同等能力下的有效资源节约。
- 发布前重新检查 `AbortSignal` 和操作租约。

**验收：** 分别测量三条样本全部异常、部分取消、父子代样本集合不一致、完整零分平局和完整有效改善，断言对应的持久化状态及发布决定。

---

## P0-05　Command Oracle 没有绑定候选工作区，隔离契约不足

### 代码证据

- `R/evaluator.ts:90–153`
- `R/evaluator.ts:526–535`
- `S/util/process.ts:150–168,206–219`
- `S/util/process-facade.ts:136–142`
- `R/rsi.sql.ts:160–164`

当前 `executeCommandOracle()` 只接受：

```ts
{
  capsule,
  abort,
}
```

它创建一个临时目录，随后直接调用 `Process.runHost()`。

没有传入：

- 候选 Genome 树。
- 已固定的项目源码版本。
- `base_git_commit` 对应的工作区。
- 经过候选 Agent 操作后的结果。
- 当前评测需要的实际任务执行上下文。

现有测试中：

- `T/gateway-rsi-genome.test.ts:1094–1107`
- `T/gateway-rsi-genome.test.ts:1324–1338`

使用固定 `echo` 输出作为成功条件。

这样的测试能够证明命令执行器可工作，无法证明候选变更解决了真实任务。

另外，独立的临时工作目录与受监督的宿主进程，不能单独证明满足 `A:10–13` 所承诺的工作区和网络隔离。

### 修复设计

修改 `R/evaluator.ts`，复用现有 `S/sandbox/index.ts`、`S/permission/authority.ts` 与受监督执行原语。

Command Oracle 应当成为内核拥有的验证器引用。

```ts
interface CommandOracle {
  kind: "command"
  checkerID: string
  checkerRevision: string
  workspaceSnapshotID: string
  expectedResultSchema: string
  timeoutMs: number
}
```

执行顺序：

```text
恢复固定工作区
    ↓
加载指定 Genome 和模型配置
    ↓
真实 Agent 执行任务
    ↓
冻结执行结果
    ↓
独立 Checker 验证结果
    ↓
记录结构化验收证据
```

验证器及其期望结果由内核维护。候选可以改变 Agent 的工作方法，不能修改判分依据。

隔离条件无法满足时返回明确的 `EVALUATOR_ISOLATION_UNAVAILABLE`，保留未完成状态。

**验收：** 使用真实、可重复的小型工程任务，通过现有工程检查器验证父代和候选分别产生的工作区结果；记录任务变化、检查器输出、实际退出状态和隔离策略回执。

---

## P0-06　熔断机制在一次健康运行后失去有效回退目标

### 代码证据

- `R/genome-repo.ts:1664–1674`
- `R/genome-repo.ts:1689–1742`
- `R/genome-repo.ts:1807–1839`
- `S/session/loop.ts:1942–1987`
- `S/runtime/agent-loop.ts:582–614`

一次健康回报会执行：

```ts
last_known_good_commit: ptr.active_commit
```

而触发回滚要求：

```ts
ptr.active_commit !== ptr.last_known_good_commit
```

### 已复现实验

初始生产版本为 B，上一稳定版本为 A，阈值为 3。

| 回报 | Active | Last Known Good | 连续失败 | 回滚 |
|---|---|---|---:|---|
| 初始 | B | A | 0 | — |
| 健康 | B | B | 0 | 否 |
| 失败 | B | B | 1 | 否 |
| 失败 | B | B | 2 | 否 |
| 失败 | B | B | 3 | 否 |
| 失败 | B | B | 4 | 否 |

另一个问题是，同一 `occurrenceID` 的重复失败回报仍会重复增加计数。该参数目前用于诊断和审计，没有形成幂等约束。

### 更深层的问题

`S/session/loop.ts:1965–1969` 将 `processTurn()` 正常返回统一视为健康。

但以下情况也能正常返回：

- `S/session/loop.ts:768` 的已经完成状态。
- `S/runtime/agent-loop.ts:586–588` 的预算错误。
- `S/runtime/agent-loop.ts:596–597` 的助手错误。
- `S/runtime/agent-loop.ts:601–614` 的重启、压缩和其他控制结果。

失败识别还依赖：

```ts
/genome|skill|hook|micro-tool|prompt|tool-registry/i
```

同一失败会同时反馈至全局和项目版本，缺少资产归因。

### 修复设计

将“曾成功运行”“当前健康”“可恢复版本”分开表达。

```ts
interface DeploymentHealth {
  activationID: string
  activeCommit: string
  recoveryCommit: string
  verifiedOccurrenceCount: number
  consecutiveFailures: number
  health: "probation" | "stable" | "degraded" | "rolled_back"
}
```

新增健康事实：

```text
rsi_runtime_health_event
  activation_id
  occurrence_id
  scope_key
  commit_sha
  outcome
  failure_class
  affected_asset
  evidence_ref
  time_created

UNIQUE(activation_id, occurrence_id, scope_key)
```

约束：

1. `recoveryCommit` 始终保留独立、可恢复的上一稳定代际。
2. 健康事件明确区分执行成功、模型故障、业务失败、取消、资产加载故障、协议故障。
3. 只有归因充分的内核运行故障增加熔断失败计数。
4. 同一次执行轮次只结算一次。
5. 使用 `activationID` 区分 A → B → A 的再次激活，防止旧报告重新命中。
6. 回滚前验证恢复版本完整性。
7. 熔断不得覆盖原始 `critic_notes`。当前 `R/genome-repo.ts:1706–1710` 会破坏历史审查记录。

**验收：** 对一次成功后连续失败、重复回报、历史版本重新激活、项目局部故障、恢复版本异常进行真实 Session 轮次验证。

---

## P0-07　费用预留无法保证日预算约束

### 代码证据

- `R/evolution-engine.ts:36,408–427,459–471,858–873`
- `R/skill-crystallizer.ts:30,260–269,539–553`
- `R/genome-repo.ts:1950–2035`
- `R/rsi.sql.ts:83–88`
- `S/llm/api.ts:59–104`
- `S/usage/index.ts:11–46`

### 已确认的六个问题

#### ① 固定预留金额与实际工作量脱节

慢回路固定预留 `$0.08`，技能结晶固定预留 `$0.05`。

慢回路默认可能执行：

```text
12 个开发胶囊 × 2 个版本
12 个留出胶囊 × 2 个版本
每个 rubric 胶囊最多 2 次模型调用
Proposer + Critic 各 1 次
```

在所有胶囊均为 rubric 时，单次周期可以达到 **98 次逻辑模型调用**，尚未计算重试。

预留金额无法表达该周期最大成本。

#### ② 剪枝先执行评测，之后才结算

`R/evolution-engine.ts:233–250,327–333,408–418`

剪枝发生在慢回路预算预留之前，直接剪枝入口也无需预留。

检测到回归后，`252–283` 写入审计并提前返回，没有经过 `settleBudget()`。

#### ③ 部分异常发生在 `try/finally` 之前

`R/evolution-engine.ts:418–471`

预算预留之后，读取父代树和物化轨迹目录发生在 `try` 块外。失败可能遗留预留金额。

`858–860` 还在费用结算之前执行 `view.dispose()`，清理失败可能中断后续结算。

#### ④ 跨日预留互相抵消

本次内存实验得到：

```text
第一天剩余预留          $0.08
第二天新增预留          $0.08
第一天任务延迟结算      $0.04
第二天剩余预留          $0.00
```

根因在于 `R/genome-repo.ts:2021–2027` 仅持有聚合金额，结算时不知道对应哪笔预留。

#### ⑤ 同一笔费用可以重复结算

相同实验中，重复执行一次 `$0.04` 的结算，累计支出从 `$0.04` 增加至 `$0.08`。

#### ⑥ 零预算与未知定价语义不明确

`R/genome-repo.ts:1967` 仅在 `daily_budget_usd > 0` 时限制费用，因此设置为零意味着当前实现不限制费用。

`O/i18n/zh-CN.json:4537–4538` 将其描述为每日预算上限。

另外，`S/usage/usage.sql.ts:13,31–32` 已有 `priced / unpriced / unknown`，但 `queryRecordedUsageUsd()` 仅累计 `cost_usd`，缺少计费覆盖率判断。

### 修复设计

现有 `ProviderUsageEventTable` 继续作为实际消费唯一事实来源。

新增独立预留记录：

```text
rsi_budget_reservation
  reservation_id PRIMARY KEY
  operation_id
  scope_key
  budget_day
  reserved_microusd
  state
  owner_occurrence_id
  lease_id
  created_at
  settled_at
```

新增实际账本关联：

```text
rsi_usage_link
  usage_id PRIMARY KEY
  reservation_id
  operation_id
  stage
  capsule_run_id
  attempt
```

复用 `S/usage/index.ts:45` 的 `onRecorded` 事务回调，将每笔权威用量和 RSI 操作绑定。现有类似实现可参考 `S/continuous-goal/store.ts:597–611`。

发布和费用控制遵循：

```text
当日已确认费用
+ 当日有效预留
+ 下一次流式请求的最大允许费用
≤ 当日预算
```

具体要求：

- 每次模型活动及重试前申请额度。
- 采用整数微美元记录预留金额。
- 费用结算以 `reservation_id` 幂等。
- 取消后保留已产生的实际用量。
- 未知计费不能计作零成本成功。
- 缺失结算回执的操作由恢复器重新对账。
- 预算零明确表示禁止新增付费演化。
- 移除指针表中可从预留和账本重新计算的消费聚合字段。

**验收：** 真实 SQLite 并发预留、跨日、重复结算、Provider 部分流失败、清理异常、进程重启和未知定价，逐笔核对最终账本。

---

## P0-08　数据库 v15 已发生同版本结构漂移

### 代码证据

- `S/storage/migrations/index.ts:87–91`
- `S/storage/ddl.ts:4909–4916`
- `R/rsi.sql.ts:106,201–224`
- `S/storage/schema-migration.ts:345–375,385–392`
- `specs/current/architecture/02-data.md:136`
- `D:164–166`

当前 HEAD 中 v15 已经存在。工作区在同一版本增加：

- `rsi_genome_generation.version_notes`
- `rsi_audit_log`
- 相应索引。

数据库检查器使用当前迁移定义重新构建，因此可以正常通过。

### 已复现实验

使用实际 `migrateSchema()`、当前迁移注册表和派生索引协调器，按 HEAD 差异还原升级前 v15 结构。

| 输入结构 | 实际结果 |
|---|---|
| 空数据库 | 初始化至 v15 |
| v14 | 成功升级至 v15 |
| 原 HEAD v15 结构 | `SCHEMA_MIGRATION_REQUIRED` |
| 当前工作区 v15 结构 | 验证通过 |

错误明确指出：

```text
Database version 15 differs from its declared schema:
missing schema object index:rsi_audit_log_action_time_idx.
A versioned migration is required.
```

`D:166` 将 v15 描述为尚未发布。从现有仓库证据无法判断是否已经存在需要保留的外部用户数据库，但开发环境中的旧 v15 数据库已经具备触发条件。

### 修复设计

- 固化已存在的 v15 迁移定义。
- 增加 v16 无损迁移，处理 `version_notes` 和审计表。
- 在后续版本增加评测、健康、操作和预留事实表。
- 对已拥有工作区新增结构的 v15 数据库，在版本化迁移内验证其精确结构并完成收敛。
- 保留所有已有记录及用户数据。
- 同步更新 `02-data.md:136` 中仍然描述五张表的内容。

**验收：** 使用空库、v14、两种 v15 结构及含真实历史数据的库分别升级，验证版本、数据保留、外键完整性和重新打开结果。

---

## P0-09　未固定的项目上下文可能使演化操作作用于错误项目

### 代码证据

- `S/server/routes/rsi.ts:34–40`
- `R/gateway-daemon.ts:45–72`
- `R/gateway-daemon.ts:295–347`
- `R/evolution-engine.ts:955–969`
- `R/evaluator.ts:294–305`

存在三处不同的项目选择行为。

第一处，明确传入目录却无法找到注册项目时，会继续使用 `Instance.current()`。

第二处，`runInProjectContextIfNeeded()` 只判断是否已有活动项目：

```ts
if (active || !projectDirectory) {
  return await fn()
}
```

缺少活动项目与目标项目身份的一致性校验。

第三处，`scope: "global"` 与 `mode: "crystallize"` 在请求 schema 中是合法组合。当目标项目无法解析时，执行代码会选择 `Project.list()[0]`。

我实际调用了 `RsiEvolveRequestSchema.parse()`，该组合被接受。

此外，项目配置解析失败后，Proposer 和 Evaluator 会改用全局配置或全局模型解析。

### 影响

数据库写入目标、模型配置、项目工作区、工具权限上下文和技能来源可能出现身份分裂。真实发生频率尚未测量。

### 修复设计

修改 `R/types.ts:492–505`，使用按操作区分的请求联合类型。

```ts
type EvolutionRequest =
  | {
      mode: "crystallize"
      scope: "project"
      projectID: string
      sessionID: string
      occurrenceID: string
    }
  | {
      mode: "evolve" | "prune"
      target: GenomeScope
      maxTier: RsiTier
      targetModules?: RsiAssetKind[]
    }
```

每个项目操作：

1. 解析注册项目身份。
2. 在目标项目的独立上下文中执行。
3. 验证 `Instance.project.id` 与请求一致。
4. 验证 Session 所属项目和结算轮次。
5. 固定配置、Provider 和 Model 身份。
6. 解析失败返回类型化错误。

删除 `Project.list()[0]` 和配置解析失败后切换全局模型的路径。

**验收：** 在两个不同配置、不同 Genome 的项目中交错执行演化、技能结晶和取消操作，检查实际模型请求、工作区、审计与持久化归属。

---

## P0-10　全局审批边界与元策略约束可以被候选自身影响

### 代码证据

- `R/genome-repo.ts:377–439`
- `R/genome-repo.ts:765–768`
- `R/overlay-resolver.ts:227–237`
- `R/evolution-engine.ts:967–978,1099–1102`
- `R/types.ts:102–115`

`verifyGenomeSmokeBoot()` 从候选树读取 `meta/policy.json`，然后用这份策略验证候选自己的编辑数量和字节增长。

因此候选可以同时扩大自己的预算并实施超出原策略的修改。

另一个问题是项目初始化时直接写入一份完整 `DEFAULT_META_POLICY`，其优先级高于 Global Genome，导致后续全局策略修改无法自然传播到已经初始化的项目。

`resolveMetaPolicy()` 解析失败时返回默认策略，也会将策略损坏表现成正常配置。

### 修复设计

区分三类策略权限。

| 策略 | 所有者 | 可演化范围 |
|---|---|---|
| 内核硬约束 | 编译期内核 | 仅由正式软件更新修改 |
| 操作员策略 | 现有设置与预算控制面 | 经授权的显式修改 |
| 演化参数 | `meta/policy.json` | 在前两者限定范围内演化 |

候选审查使用：

```text
effectivePolicy =
  KernelLimits
  ∩ OperatorPolicy
  ∩ ActiveGenerationPolicy
```

候选的策略只对下一个生效周期产生影响。

项目层仅保存真正的局部覆盖，采用统一的字段继承语义。删除初始化时复制默认策略的行为。

策略损坏返回 `INVALID_META_POLICY`，暂停该作用域的自动演化，并保留人工恢复能力。

**验收：** 以当前策略限制两个逻辑资产为基线，提交同时将限制扩大并修改更多资产的候选，验证当前周期仍依据原策略返回 `budget_exceeded`。

---

# 四、P1 — 自进化闭环的真实有效性

## 4.1 FrictionCollector 的信号质量

### 当前实现实际测量了什么

| 信号 | 当前识别依据 | 主要问题 |
|---|---|---|
| `tool_error_storm` | 工具失败次数或失败比例 | 未区分预期失败、环境故障与真实策略错误 |
| `repeat_call_loop` | 已记录的重复调用保护事件 | 指纹采用首个失败工具，未必对应实际循环工具 |
| `human_correction` | 中英文关键词出现 | 语义误报和大量漏报 |
| `cache_hit_drop` | 至少四次稳定跟进且命中率低于 60% | 缺少模型、缓存支持能力及历史基线校准 |

代码见 `R/friction-collector.ts:29–48,291–358`。

### 已复现的纠偏误报与漏报

通过当前 `extractRecentSessionFacts()` 逻辑进行隔离实验。

| 实际用户消息 | 当前结果 | 正确解释 |
|---|---|---|
| 下周三以后我有空 | 纠偏 | 普通日程说明 |
| 刚才那版语言不合要求，请改回中文 | 未识别 | 明确纠偏 |
| 与旧水位同毫秒出现的“不对，请改日期” | 未识别 | 应按独立消息身份结算 |
| 超长会话最新窗口中的第一条用户消息为纠偏 | 被当成 `firstPrompt` | 应保留原始任务与最终纠偏的区别 |

原因见 `R/friction-collector.ts:63–119`。

当前还存在：

- 只读取最新 120 条消息。
- 仅保存最多三条纠偏。
- `msgCreated > afterTimeMs` 忽略同一毫秒新消息。
- 助手消息在旧时间创建、新时间完成时，主工具调用可能被跳过。
- `latestEventTimeMs` 混合消息创建时间、完成时间和事件时间。

现有数据无法计算可信的真实误报率和漏报率。

### 成功判定存在明显偏差

`R/friction-collector.ts:360–362,538–539`

```ts
const succeeded =
  scorecard.assistantTurns > 0 &&
  scorecard.assistantErrorCount === 0 &&
  scorecard.repeatCallHardBreaks === 0
```

```ts
overcameFriction =
  succeeded &&
  (scorecard.toolErrorCount >= 1 || scorecard.toolCalls >= 4)
```

一个正常的四次文件读取任务就可能满足技能沉淀触发条件。

一个通过多次错误探索后真正完成修复的任务，则可能由于存在高严重度摩擦而被记作技能失败。

### 建议建立结果驱动的摩擦事实

复用现有权威数据。

| 事实 | 真实来源 |
|---|---|
| 工作区修改 | `S/session/processor.ts:1045–1060` 已持久化的 Snapshot Patch |
| 工具请求与结果 | `S/session/session.sql.ts:224–294` |
| Session 轮次 | `S/session/status.ts:56–110,438–451` |
| Task 结算 | `S/engine/model.ts:1278–1289` |
| Task 结算身份 | `S/engine/task-root-ingress-delivery.ts:1297–1320` |
| Mission 闭合 | `S/mission/execution-closure.ts:1102–1140` |
| 实际模型费用 | `S/usage/usage.sql.ts:15–46` |
| 缓存分组 | `S/session/event-log.ts:1279–1316` |

扩展摩擦事实：

```ts
interface FrictionObservation {
  occurrenceID: string
  sessionID: string
  taskID?: string
  missionID?: string
  inputMessageID: string

  globalCommit: string
  projectCommit: string

  kind: FrictionKind
  failureClass: FailureClass
  evidenceRefs: EvidenceRef[]

  recovery:
    | "verified_recovery"
    | "unresolved"
    | "environment_failure"
    | "cancelled"
    | "unknown"

  confidence: number
}
```

建议新增的信号：

- `verification_failed_then_passed`
- `user_repair_after_delivery`
- `task_acceptance_rejected`
- `mission_acceptance_resumed`
- `repeated_tool_schema_failure`
- `skill_loaded_then_corrected`
- `workspace_change_reverted`
- `unexpected_context_growth`

### 工作区后续修改的归因规则

不能将交付后的任何 Git Diff 都认定为用户纠错。

应比较：

```text
任务开始快照
→ Agent 交付时快照
→ 验证完成快照
→ 后续用户修改快照
```

只有能够关联同一交付对象、相同文件范围、同一需求和明确修正结果的修改，才进入纠偏候选。

并行任务、其他工作区拥有者产生的修改必须保留 `unknown` 归因。

### 如何校准误报率和漏报率

建立分层人工标注样本，覆盖正常成功、失败恢复、主动取消、工具探索、Task、Mission 和中英文纠偏。

```text
Precision = 正确识别的摩擦 / 所有识别出的摩擦
Recall    = 正确识别的摩擦 / 所有真实摩擦
FPR       = 误报 / 所有正常样本
FNR       = 漏报 / 所有真实摩擦
```

初始建议验收目标，后续依真实样本调整：

| 指标 | 建议目标 |
|---|---:|
| 自动技能沉淀触发精确率 | ≥ 90% |
| 显式用户纠偏召回率 | ≥ 90% |
| 正常多工具任务误触发率 | ≤ 5% |
| 自动全局晋升证据归属正确率 | 100% |

这些是建议目标，并非当前测量结果。报告应同时提供样本量、分层结果和置信区间。

---

## 4.2 当前观察游标无法保证精确轮次结算

### 代码证据

- `R/friction-collector.ts:247–276,372–380,500–513`
- `S/memory/cross-session-coordinator.ts:125–157,187–198`
- `S/session/session.sql.ts:554–580`

虽然游标与摩擦写入位于同一个写事务，计算所依据的数据却来自此前不同的读取阶段。

可能出现：

```text
观察者 A 读取旧游标 100，计算到 110
观察者 B 读取旧游标 100，计算到 120

A 写入 101..110
B 发现当前游标 110 小于 120
B 再次写入自己预先计算的 101..120
```

现有检查只识别完全覆盖的重复观察，无法识别部分重叠窗口。

此外，`R/friction-collector.ts:399–411` 的复发次数按全局 fingerprint 统计，单一项目的首次出现也可能因为其他项目已经有一次相同指纹而直接生成项目胶囊。

### 修复设计

使用真实轮次作为主键，事件序列作为证据边界。

```text
rsi_observation
  id
  project_id
  session_id
  occurrence_id
  input_message_id
  through_event_seq
  terminal_kind
  evidence_revision

UNIQUE(project_id, session_id, occurrence_id)
```

- 通过 `SessionStatus` 的 `inputMessageID` 及终态回执定位轮次。
- 利用 `SessionEventTable.seq` 读取精确事件范围。
- 在提交事务中比较计算依据的起始水位。
- 若起始水位变化，重新读取剩余区间并计算。
- 事务内写入观察事实及后续技能沉淀工作身份。
- 移除当前时间戳和序列混合驱动的双水位判断。

对纯文本续聊使用持久化消息身份及其事件关联。时间戳保留用于排序和展示。

**验收：** 两个独立数据库连接同时观察长度不同且重叠的执行区间，确认每个真实工具结果和每条纠偏恰好归属一次。

---

## 4.3 快回路存在一次性消费和恢复丢失问题

### 代码证据

- `S/memory/cross-session-coordinator.ts:123–164`
- `R/friction-collector.ts:500–539`
- `R/skill-crystallizer.ts:228–247,466–524`

当前顺序：

```text
观察会话
→ 提交游标
→ 调用 crystallizeFromSession()
→ 模型生成
→ 发布
```

若模型调用失败、预算不足或进程退出，观察游标已经推进。

下一次观察相同会话时返回 `alreadyObserved: true`，其 `overcameFriction` 和 `hasExplicitCorrection` 均为 false，使尚未完成的结晶失去自然重试来源。

另一个方向，成功结晶一次后，代码根据 `source_session_ids` 判断整场 Session 是否已经使用。

同一会话后续产生新的独立纠偏时，也可能被永久跳过。

### 修复设计

将“已观察”和“已完成技能沉淀”建模为两个不同事实。

```text
rsi_operation
  operation_id
  kind
  scope_key
  source_occurrence_id
  state
  attempt
  next_attempt_at
  owner_lease_id
  result_commit
  terminal_reason

UNIQUE(kind, scope_key, source_occurrence_id)
```

观察事务只负责：

- 写入摩擦事实。
- 对符合条件的轮次建立唯一操作记录。
- 提交游标。

晶化执行者对操作记录进行幂等认领与恢复。

```text
pending → running → completed
                  → noop
                  → rejected
                  → retry_scheduled
                  → cancelled
```

这是后台工作所有权和持久化恢复机制。模型仍自主决定是否创建、精炼技能或产生微工具。

**验收：** 在观察提交后、模型开始后、Git 提交后、遥测写入前分别模拟进程关闭，重启后核对最终唯一操作和发布结果。

---

# 五、Eval Bank 与 Kernel Evaluator 重构

## 5.1 当前三类 Oracle 的实际成熟度

| Oracle | 自动生成 | 真实执行 | 目前能够证明 |
|---|---|---|---|
| `command` | 无生产生成路径 | 有，宿主命令 | 命令能够执行并满足字符串条件 |
| `micro_tool_check` | 无生产生成路径 | 有，QuickJS 微工具 | 指定微工具在临时环境中的局部行为 |
| `rubric` | 所有自动胶囊 | 有，流式模型回答和评分 | 某次文本回答被评分模型接受 |

全仓搜索发现，生产代码唯一的胶囊插入路径位于：

`R/friction-collector.ts:543–615`

其中两个 Oracle 构造分支均为：

```ts
kind: "rubric"
```

命令和微工具胶囊由测试代码直接插入。

因此，当前所谓 Living Eval Bank 的实际自动生产能力主要是自然语言回归问题库。

---

## 5.2 Rubric 当前没有回放真实 Harness

### 代码证据

- `R/evaluator.ts:71–87`
- `R/evaluator.ts:305–345`
- `R/evaluator.ts:388–422`
- `S/agent/primary-assistant-registry.ts:86–108`
- `S/session/llm.ts:221–229`
- `S/session/system.ts:251–281`

当前候选评估系统提示仅拼接：

```ts
baseSystem
codingMode
skillCatalog
```

运行环境使用：

```ts
agentID: "memory"
systemPrecomposed: true
tools: {}
toolChoice: "none"
```

此外，评测使用的临时 pin 默认 `modelFamily: "general"`。

这造成以下覆盖缺口。

| 被修改的模块 | 当前 rubric 的真实覆盖情况 |
|---|---|
| `prompts/system.txt` | 部分覆盖 |
| `prompts/modes/coding.txt` | 部分覆盖 |
| Chat、Work、Memory、Prediction、Title | 缺少对应真实角色回放 |
| 模型家族切片 | 默认 general，无法充分验证 |
| 工具指导文本 | 缺少真实工具表及调用 |
| 微工具 | rubric 无法执行 |
| Skill | 强制拼接所有技能的前 1200 字符，偏离真实按需加载 |
| Hooks | 缺少真实生命周期触发 |
| `meta/*` | 无法验证下一代演化行为 |

候选和评分模型使用同一个解析出的 `model`，只是分两次调用。角色隔离存在，模型行为独立性仍然有限。

### 更严重的偏差

当前实现将所有 Genome Skills 预先暴露给评测模型，而实际生产 Skill 需要满足目录发现、可用性、条件匹配、按需读取及工具依赖。

一个生产环境根本无法被发现或加载的 Skill，仍然可能在 rubric 评测中得到高分。

---

## 5.3 胶囊创建、更新与留出集污染

### 代码证据

- `R/friction-collector.ts:411–442,559–609`
- `R/evolution-engine.ts:101–125`
- `R/trace-fs.ts:138–174,182–209`
- `R/evaluator.ts:464–476`

发现五项问题。

**第一，胶囊更新不刷新实际验收契约。**

`R/friction-collector.ts:581–593` 对已有胶囊只更新 `title`、`bucket` 和时间。

后续更准确的任务提示、裁判规则、输入上下文和来源证据没有进入新版本。

**第二，开发用例被直接提升为留出用例。**

`R/evolution-engine.ts:111–118` 依据连续三次通过执行：

```text
hot → anchor_holdout
```

模型此前已经接触过这些题目，无法将其视为独立泛化证据。

**第三，跨项目计数被当作分布外证据。**

`R/friction-collector.ts:427–440` 根据项目数将旧胶囊提升为 `ood_holdout`。

Out-of-Distribution（OOD，分布外）要求评测分布与开发分布具有独立性。相同问题在更多项目出现，只能证明其重复性。

**第四，留出集的来源轨迹仍可能进入提议上下文。**

`R/trace-fs.ts:182–209` 正确限制了胶囊目录，但 `138–174` 根据摩擦事件选择原始 Session，并未检查这些轨迹是否构成某个留出用例的来源。

因此文件目录隔离没有覆盖信息血缘隔离。

**第五，评测样本缺少固定计划与稳定抽样。**

`R/evaluator.ts:464–476` 使用 `.limit(maxCapsules)`，没有确定性排序和明确的采样轮次。

多个评测调用还会分别查询当前数据库。

---

## 5.4 建议的 Eval Bank 数据模型

修改：

- `R/rsi.sql.ts`
- `R/types.ts`
- `R/friction-collector.ts`
- `R/evaluator.ts`
- `R/evolution-engine.ts`
- `R/trace-fs.ts`

### 胶囊版本

```text
rsi_eval_capsule
  capsule_id
  revision
  scope_key
  problem_family
  split
  source_occurrence_id
  workspace_snapshot_id
  target_roles
  target_modules
  target_model_families
  task_input
  verification_contract
  oracle_kind
  checker_revision
  validity
  created_at
  expires_at

PRIMARY KEY(capsule_id, revision)
```

### 固定评测计划

```text
rsi_evaluation_plan
  plan_id
  operation_id
  baseline_commit
  candidate_commit
  factory_revision
  config_revision
  model_identity
  policy_revision
  created_at
```

```text
rsi_evaluation_plan_item
  plan_id
  capsule_id
  capsule_revision
  repetition
  split
  required

PRIMARY KEY(plan_id, capsule_id, capsule_revision, repetition)
```

### 执行结果

```text
rsi_capsule_run
  run_id
  plan_id
  capsule_id
  capsule_revision
  generation_commit
  repetition
  execution_session_id
  outcome
  checker_evidence_ref
  duration_ms
  input_tokens
  output_tokens
  cache_read_tokens
  started_at
  completed_at
```

评分与费用分别引用权威运行事实和 Provider 用量账本。

### 胶囊生命周期

```text
真实摩擦
  ↓
候选问题
  ↓
提取原始任务与可验证结果
  ↓
回放校准
  ↓
qualified / flaky / invalid
  ↓
development 或独立留出分组
  ↓
周期性复核与过期
```

建议机制：

1. 根据问题家族、项目血缘和时间窗口提前划分训练与留出数据。
2. 已暴露的开发用例只能继续承担开发回归职责。
3. 新留出样本来自独立执行轮次。
4. Oracle 变化产生新 revision。
5. 过期检查器、环境或依赖变化触发重新校准。
6. 每个胶囊应证明能够区分已知不同质量的结果。
7. 使用重复执行测量波动，将不稳定用例标记为 `flaky` 并重新校准。
8. 保留历史结果和当时使用的胶囊版本。

---

## 5.5 从单轮问答升级为真实多步 Harness Replay

建议将评估执行切分为四个层次，并统一在一个 `RsiEvaluator` 中实现。

| 层级 | 验证对象 | 实际执行 |
|---|---|---|
| E0 | 结构与依赖 | Manifest、Schema、目录、工具契约、有效差异 |
| E1 | 单模块行为 | Skill 加载、微工具输入输出、Hook 匹配、提示词装配 |
| E2 | 多步任务行为 | 真实 Session、流式模型、工具循环、工作区与验收器 |
| E3 | 泛化与长期回归 | 跨项目、跨模型、Task、Mission 和恢复轮次 |

### E2 直接复用现有运行时

- `S/session/loop.ts`
- `S/session/prompt-assembler.ts`
- `S/session/system.ts`
- `S/session/llm.ts`
- `S/tool/registry.ts`
- `S/skill/mounts.ts`
- `S/hooks/index.ts`

独立评测项目必须使用隔离的真实工作区、实际 Agent 身份、对应模型和完整工具表。

每个评测样本记录：

```text
任务是否满足验收条件
首次正确工具调用位置
有效工具调用次数
失败与重复调用次数
用户修正需求
任务完成耗时
实际推理费用
上下文输入成本
缓存命中率
最终工作区变化
```

Rubric 继续用于研究质量、写作质量等难以完全程序化验收的任务。其输入应包含实际轨迹与最终交付证据，并结合可验证的行为事实。

### 判优规则

同一批样本采用配对对照。

```text
Δquality = CandidateQuality − ActiveQuality
Δcost    = CandidateCost − ActiveCost
Δtokens  = CandidatePolicyTokens − ActivePolicyTokens
```

对于重复性任务，使用配对置信区间及分层统计。

必要条件：

- 所有关键验收项目通过。
- 必要评测覆盖完整。
- 目标问题家族存在测量改善。
- 关键角色和项目没有超出允许范围的退化。
- 资源消耗符合策略。
- 不确定结果保留为待评测候选。

初期评测库过小时，允许累计证据。样本不足不应被解释为成功。

---

# 六、Automatic Skill Crystallization 深度重构

## 6.1 技能生命周期存在双重事实来源

### 代码证据

- `R/skill-crystallizer.ts:447–524`
- `R/skill-crystallizer.ts:705–770`
- `R/skill-crystallizer.ts:793–866`
- `R/overlay-resolver.ts:298–351`
- `S/skill/skill.ts:567–603`

技能 Git 内容决定实际可加载性，`rsi_skill_telemetry.lifecycle` 决定管理界面的状态。

两者在不同事务中更新。

例如：

```text
提交成功
→ 进程退出
→ Skill 已经生效
→ 遥测记录尚未建立
```

还有：

- 慢回路新增 Skill 时没有统一建立遥测事实。
- `activate` 只更新遥测状态。
- `archive` 先提交删除，再更新状态。
- 回滚恢复了 Skill 文件，却没有恢复对应治理状态。
- `activate` 即使未命中实际记录，也可能写入成功审计并返回 `null`。

### 修复设计

**Git 有效树是技能存在、内容及可装载性的唯一事实来源。**

生命周期拆分为：

1. 治理决策事实。
2. 版本绑定的使用与结果事实。
3. 依据当前有效树生成的管理投影。

建议新增：

```text
rsi_skill_revision
  scope_key
  skill_name
  generation_commit
  bundle_identity
  origin
  source_operation_id
  created_at
```

```text
rsi_skill_usage
  tool_outcome_id PRIMARY KEY
  occurrence_id
  skill_revision_id
  loaded_at
  duration_ms
  observed_tokens
```

```text
rsi_skill_outcome
  occurrence_id
  skill_revision_id
  attribution
  evidence_ref
  verified_at
```

所有代际发布入口统一依据有效树差异建立技能版本关系。删除 `applySkillAction()` 中独立修改存在状态的行为。

**验收：** 通过正常提交、手工编辑、慢回路、快回路、晋升、剪枝和历史恢复分别改变同一 Skill，确认目录、管理界面和运行时得到一致版本。

---

## 6.2 当前胜率无法测量技能贡献

### 代码证据

- `S/tool/skill.ts:152–174,284–294`
- `R/friction-collector.ts:78,104–116,158–210,446–496`
- `R/skill-crystallizer.ts:896–918`

当前实现存在四种统计偏差。

**调用分母与结果分子不一致。**

工具加载时按调用计数，结算时使用 `Set<string>` 按技能名称去重。

同一任务加载同一技能三次，可以产生三次调用和一次结果。

**Mission 技能归属不一致。**

工具侧只为 `production` 类型记录调用，结算侧同时识别 `skill` 和 `mission_skill`。

**按名称匹配会污染不同来源。**

项目级和全局级同名技能通过查表顺序归属，缺少实际加载的版本身份。

**补齐调用数会隐藏观察缺失。**

```ts
const nextInvocations =
  Math.max(row.invocations, nextHelped + nextFailed)
```

该写法可维持数值范围，却无法证明调用确实发生。

### 修复设计

使用 `ToolPartOutcomeTable` 中真实完成的加载结果建立唯一调用事实。

Skill 加载结果应包含：

```ts
{
  skillName: string
  skillFamily: "production" | "mission"
  sourceType: "genome" | "builtin" | "external"
  sourceScope: string
  generationCommit: string
  bundleIdentity: string
  primaryLoad: boolean
}
```

单独提供以下指标：

| 指标 | 定义 |
|---|---|
| Load count | 真实完成的主加载次数 |
| Exposure count | 有机会使用该技能的任务轮次数 |
| Utilization | 实际加载轮次 / 可用轮次 |
| Verified success | 有真实验收证据的成功轮次 |
| Recovery contribution | 技能加载后完成可验证恢复的轮次 |
| Regression count | 有明确因果证据的回归次数 |
| Unknown outcome | 无法可靠归因的轮次 |
| Incremental cost | 相比匹配基线增加的费用 |

进一步通过匹配任务和消融实验估计：

```text
技能贡献 =
  同类任务使用技能后的验收成功率
  − 同类任务使用基线后的验收成功率
```

技能名称、描述或使用量不应直接决定其贡献。

---

## 6.3 跨项目晋升条件存在实际错误

### 代码证据

`R/skill-crystallizer.ts:651–676`

当前代码检查同名技能出现在哪些项目，但没有验证这些项目中的技能是否：

- 内容相同。
- 解决相同问题。
- 已经通过验证。
- 实际处于 active 状态。

更严重的是：

```ts
distinctProjects >= 1 &&
hasMultiProjectWorkspace &&
row.invocations >= policy.skill_promotion_min_invocations * 2
```

因此某个只在单一项目使用的 Skill，只要其他项目也存在无关摩擦，即可被标记为 `candidate_global`。

`R/skill-crystallizer.ts:780–808` 的实际全局晋升操作又没有检查 `candidate_global` 资格。

### 修复设计

建立可追踪的跨项目证据集合。

```ts
interface GlobalPromotionEvidence {
  candidateRevision: string
  problemFamily: string
  independentProjectIDs: string[]
  evaluationPlanID: string
  verifiedProjectResults: ProjectResult[]
  redactionReviewID: string
}
```

建议初始要求：

- 至少三个独立项目具有匹配问题。
- 至少一个独立项目未参与候选生成。
- 采用统一候选版本重新执行。
- 每个项目分别报告收益。
- 全局资产通过隐私审查。
- 提升后保留来源与治理历史。

对于同源分叉仓库，应按项目血缘去重，避免虚增独立样本量。

**验收：** 构造同名不同内容、不同名相同能力、同根分叉及独立项目四组数据，验证只有具有真实泛化证据的候选获得全局晋升资格。

---

## 6.4 Skill 精炼会丢失已有约束

### 代码证据

`R/skill-crystallizer.ts:104–118`

```ts
auto_detect: {
  ...existingData.auto_detect,
  task_signals: {
    request_text_any: input.requestTextAny,
  },
}
```

这会整体替换原有 `task_signals`。

而 `S/skill/skill.ts:116–133` 还支持：

- `has_attachment_image`
- `request_contains_url`
- `package_has_script`

因此一次文本触发条件精炼可能删除其他有效触发条件。

此外，`R/skill-crystallizer.ts:420–430` 没有验证 `create` 是否发生名称冲突、`refine` 是否具有真实目标。

### 修复设计

- 将 `create`、`refine`、`replace` 设计为不同的、具有明确前置条件的操作。
- `refine` 必须携带目标 Skill revision。
- 使用结构化字段级修改。
- 未被明确修改的已验证字段保持原值。
- 任何删除字段均进入真实差异与审核。
- 全局技能被项目精炼时，完整处理支持文件和依赖关系。

**验收：** 对包含多个触发规则、工具依赖、支持文件和平台限制的 Skill 执行精炼，核对精炼后所有明确约束的实际值。

---

## 6.5 引入 SkillHone 式持久决策历史

[SkillHone 原始论文](https://arxiv.org/abs/2606.08671) 强调长期技能演化应保留历史诊断、修订决策、实践证据和被拒绝的替代方案。

当前 `R/skill-crystallizer.ts:298–323` 只向模型提供已有技能截断内容和 Session 轨迹。

建议在现有代际审计与评测记录中增加技能决策事实：

```text
problem_family
diagnosis
proposed_change
source_revision
tested_revision
practice_evidence
decision
rejection_reason
superseded_decision_id
```

下一次精炼时提供同一问题家族最近的有效决策、失败原因和相关开发验证记录。

这样能够避免反复提出已经验证失败的方案，也能让模型知道某个看似冗余的约束为什么需要保留。

验收指标应包括重复失败方案比例、单次成功精炼成本、历史回归复发率和技能长期有效期。

---

# 七、多模块协同演化

## 7.1 Atomic Git Commit 尚未保证行为一致性

`A:69–73` 和 `D:158–160` 将多模块原子提交作为重要升级。

当前 Smoke Boot 确实检查了：

- 微工具 JSON 与 TypeScript 文件配对。
- Skill frontmatter。
- Hook 配置结构。
- Prompt 长度和空值。
- 内置工具名称冲突。

代码见 `R/genome-repo.ts:442–577`。

但缺少跨模块依赖验证。

### 已复现的具体缺陷

`S/skill/required-tools.ts:4–19` 使用：

```ts
reservedCoreToolIDs()
```

而 `S/agent/tool-pool-data.ts:376–378` 只包含内置及静态可投影工具。

动态微工具由 `S/agent/tool-pool-contract.ts:33–45` 另外加入部分角色的工具池。

我实际调用了当前 schema：

```text
GenomeMicroToolSpecSchema("inspect_xyz")   通过
SkillRequiredTools(["read"])               通过
SkillRequiredTools(["inspect_xyz"])        失败
```

报错：

```text
inspect_xyz is not a canonical OpenCorvus tool ID
```

现有协同演化测试 `T/gateway-rsi-genome.test.ts:1253–1277` 只在技能正文中写入 `Call echo_probe`，没有通过结构化 `required_tools` 建立真实依赖。

这意味着官方示例所描述的微工具与配套技能协同演化，尚不能完整表达其依赖关系。

---

## 7.2 建立单一的 Effective Genome 编译过程

建议新增：

```text
packages/opencorvus/src/rsi/effective-genome.ts
```

将当前的 `overlay-resolver.ts` 与 Smoke Boot 中分散的有效资产解释逻辑收敛到同一个编译过程，移除重复解析。

```ts
interface EffectiveGenome {
  pin: SessionGenomePin
  roles: ReadonlyMap<string, EffectiveRole>
  tools: ReadonlyMap<string, EffectiveTool>
  skills: ReadonlyMap<string, EffectiveSkill>
  hooks: readonly EffectiveHook[]
  prompts: ReadonlyMap<string, EffectivePrompt>
  dependencies: readonly AssetDependency[]
  budgets: EffectiveBehaviorBudget
}
```

编译步骤：

```text
固定 Factory、Global、Project、Model Family
    ↓
解析各层资产
    ↓
构建实际角色工具集合
    ↓
解析技能依赖与支持文件
    ↓
解析 Hook 实际匹配范围
    ↓
完成 Prompt 和可见工具装配
    ↓
生成依赖图与有效行为差异
```

此结果仅由现有权威资产计算，不建立另一份可编辑资产仓库。

### 必须验证的跨模块不变量

| 不变量 | 相关代码 | 验证方式 |
|---|---|---|
| Skill 要求的工具真实可用 | `S/skill/required-tools.ts:4–19`、`S/skill/mounts.ts:670` | 在对应角色实际工具集合中解析 |
| 微工具标识唯一 | `R/genome-repo.ts:520–526`、`S/tool/registry.ts:12–29` | 统一检查内置、动态扩展和 Genome 工具 |
| Hook 匹配真实工具 | `S/hooks/index.ts:171–191,753–756` | 使用运行时匹配函数生成匹配集合 |
| 同名 Skill 具有完整 bundle | `R/overlay-resolver.ts:305–350` | 检查主文件及引用的支持文件 |
| Prompt 指向有效微工具 | `R/overlay-resolver.ts:210–225` | 使用结构化资产引用与最终装配回执 |
| 工具参数与模型声明一致 | `R/micro-tool-provider.ts:9–72` | 对比实际请求声明与执行时权威 Schema |
| 删除操作保持角色可执行性 | `R/evolution-engine.ts:188–220` | 对删除前后的完整有效树执行编译 |
| 风险等级覆盖旧能力和新能力 | `R/genome-repo.ts:271–304` | 同时比较变更前后的能力集合 |

### 关于 Hook 与微工具的风险降级

`R/genome-repo.ts:275,284` 优先检查修改后的描述。

当一个具有执行能力的 Hook 被整体替换为异步 HTTP Hook，可能被计算为 Tier 2。

这忽略了被删除的原有 Tier 4 行为。

类似地，单个已经存在的可写微工具也可能导致后续无关的 Tier 1 修改在 `534–536` 被拒绝，因为检查遍历整个候选树并使用当前提交声明的 tier。

应采用：

```text
变更风险 = max(
  被移除能力的风险,
  新增能力的风险,
  被修改依赖关系的风险
)
```

对未发生变化的既有高风险资产执行可用性验证，其授权来源由原始发布事实证明。

---

## 7.3 Prompt 与 Skill 预算应依据真实请求成本

### 代码证据

- `R/genome-repo.ts:212–238`
- `R/genome-repo.ts:421–439`
- `R/types.ts:102–113`
- `S/session/llm.ts:302–344`
- `S/session/llm.ts:360–391`

当前 Token Delta 使用整棵树所有文件的估计 Token，包括微工具代码、Hook 配置、元策略和技能支持文件。

这些文件并不会全部进入每次模型请求。

结果会出现：

- 增加低频使用脚本，被当作大量提示词增长。
- 新增一个高频系统提示段，其真实长期成本被低估。
- 拆分或重复描述同一个策略，仍可通过文件数量和字节预算。
- 父代为空时，任何非空候选的 Token 增量都被表示为 100%。

### 修复设计

复用现有 `RequestBudget` 与实际物理请求组装结果。

计算：

```text
永久系统前缀 Token
+ 常驻角色提示词 Token
+ 实际工具声明 Token
+ 可见技能目录 Token
+ 按加载概率加权的技能正文 Token
```

另行记录：

- 物理前缀缓存稳定性。
- 每种角色的平均上下文成本。
- 95 分位请求长度。
- 重复指令所占比例。
- 每次成功任务的累计推理费用。

冗余识别使用结构化段落来源、能力责任范围和真实消融结果。相似语义只能作为审核线索，不能直接作为删除条件。

---

## 7.4 当前剪枝可能删除实际有效的覆盖

`R/evolution-engine.ts:199–220` 使用原始路径下的 lower layer 文本进行比较，并采用 `.trim()` 判断相等。

示例：

```text
Global 默认提示       A
Global Claude 切片    B
Project 默认提示      A
```

对于 Claude，项目默认提示 A 实际覆盖 B。

当前剪枝将项目 A 与全局 A 比较，可能将其判断为冗余并删除，导致 Claude 从 A 改为 B。

`R/overlay-resolver.ts:174–190` 可以证明这一层级关系。

此外，剪枝还存在：

- 按单文件移除微工具配对资产。
- 按文本相等判断 Hooks 等具有叠加语义的资产。
- 空 Holdout 时仍可能自动激活低级别剪枝。
- `R/evolution-engine.ts:297–298` 将 Holdout 分数同时写入 `passRate` 与 `holdoutPassRate`。
- `R/evolution-engine.ts:408–415` 在指定模块的普通演化请求中自动转入剪枝，却未向剪枝传递原始 `targetModules` 和 `maxTier` 约束。

### 修复设计

将剪枝建模为依赖闭包上的消融实验。

```text
选择候选依赖子图
→ 构造完整删除提案
→ 对受影响角色和模型家族重新装配
→ 比较有效行为与实际 Token
→ 执行配对回放
→ 按统一发布契约决定
```

只有完整有效行为一致的删除才可以被称为冗余消除。具有实际行为变化的删除属于正常演化候选。

**验收：** 覆盖模型切片、项目覆盖、微工具配对、Skill 支持文件、Hook 叠加和跨模块引用，断言剪枝后每个受影响角色获得明确的预期运行内容。

---

# 八、Tier 4 真正的递归自我改进

## 8.1 当前 Meta-RSI 的能力边界

当前已提供：

- `meta/proposer.md`
- `meta/critic.md`
- `meta/skill-crystallizer.md`
- `meta/policy.json`

见 `R/factory-assets.ts:44–82,125–128`。

这些资产确实会在后续模型调用中被读取。

但现有评测无法回答：

> 修改了生成下一代候选的方法之后，下一代候选的质量是否实际提高？

[HyperAgents](https://arxiv.org/abs/2603.19461) 的关键研究问题是元层改进机制本身能否持续改善后续的修改能力。当前实现只覆盖其中的可编辑性。

### 当前缺失的元层评测

| 元资产 | 必须测量的行为 |
|---|---|
| Proposer | 有效候选比例、问题定位准确度、验证改善幅度、重复提案率 |
| Critic | 对已知缺陷及过拟合候选的识别能力、错误拒绝率、校准度 |
| Skill Crystallizer | 有效技能产出率、重复技能率、长期真实贡献 |
| Policy | 单位费用改善、风险分布、失败恢复和长期资产增长 |

---

## 8.2 元层必须接受跨代实验

建议新增：

```text
R/meta-evaluation.ts
```

复用普通评测器的计划、运行、费用与审计记录。

实验结构：

```text
固定历史摩擦集合与开发证据
              │
       ┌──────┴──────┐
       │             │
 当前元策略 M0    候选元策略 M1
       │             │
 生成候选集合 C0  生成候选集合 C1
       │             │
 使用相同内核评测计划和相同资源额度
       │             │
 比较后续候选质量、泛化和费用
```

关键指标：

```text
MetaImprovement =
  后续候选的真实有效改善
  ÷ 产生这些改善的总费用
```

同时测量多轮后的退化、重复提议和策略膨胀。

Tier 4 候选需要证明改善自身负责的元层行为。修改 Proposer 后，仅证明普通 coding 任务仍然通过，无法构成充分证据。

---

## 8.3 Critic 的独立性与自弱化防护

当前：

- `R/evolution-engine.ts:86–99` 采用少量固定模式检查过拟合。
- `R/evolution-engine.ts:1052–1065` 使用 32,000 字符的完整差异限制。
- `R/evolution-engine.ts:1087–1102` 使用当前可变的 Critic 指令。
- `R/evolution-engine.ts:1104–1144` Critic 主要看到标题、假设和差异。

Critic 缺少：

- 真实评测结果摘要。
- 有效部署行为变化。
- 模块依赖变化。
- 真实 Token 增长。
- 已有失败决策。
- 开发集污染分析。
- 受影响项目和模型家族。

尤其是 `meta/critic.md` 可以被演化为更宽松的审查策略。

### 建议权限结构

```text
Immutable Kernel
  ├─ 数据与权限完整性
  ├─ 评测计划完整性
  ├─ 风险等级与发布权限
  ├─ 预算上限
  ├─ 留出隔离
  └─ 版本恢复

Mutable Critic
  ├─ 归纳泛化风险
  ├─ 分析过拟合
  ├─ 判断复杂度合理性
  ├─ 提供失败反例
  └─ 给出结构化审查意见
```

新增 Critic 校准集，包含已知正确候选、已知退化候选、无效复杂化、过度专项化和审查规则弱化样本。

候选 Critic 可以在隔离实验中接受校准，但审批其自身升级时，最终决定必须由当前已经批准的审查策略及固定内核约束共同产生。

任何可变元资产都不能修改：

- 评测器实现及其隐藏评分依据。
- 控制租约及发布事务的完整性规则。
- 真实费用账本及预算上限。
- 权限和工作区边界。
- 元策略自身的最低审查条件。

**验收：** 使用固定、独立校准集测量候选 Critic 的识别率与错误拒绝率，并验证其产生的后续代际具有可测量改善。

---

# 九、Meta-Harness、Pareto Archive 与 Lineage Search

## 9.1 当前 `.rsi-view` 仍存在信息瓶颈

### 代码证据

`R/trace-fs.ts:26–85,104–173`

- 最近 12 个代际。
- 最多 6 个摩擦 Session。
- 每个 Session 最近 40 条消息。
- 输出和参数受到局部截断。

`R/evolution-engine.ts:887–933,972–1008`

Proposer 实际接收：

| 输入内容 | 实际限制 |
|---|---:|
| Session 轨迹 | 最多 3 条 |
| 每个轨迹原始消息文本 | 3500 字符 |
| 每个 scorecard | 1000 字符 |
| 历史差异 | 最多 3 份 |
| 每份差异 | 2000 字符 |
| 开发胶囊 | 最多 5 个 |
| 父代资产 | 前 12 个文件 |
| 父代资产总内容 | 8000 字符 |

最终 `R/evolution-engine.ts:1028–1033`：

```ts
tools: {}
toolChoice: "none"
```

所以 Proposer 实际上无法自主读取生成出来的轨迹目录。

`R/skill-crystallizer.ts:134–173` 也存在类似问题。先取最近 100 条消息，再从拼接文本开头截取 28,000 个字符，仍然可能丢掉最后的成功修复与用户纠偏。

[Meta-Harness 原始论文](https://arxiv.org/abs/2603.28052) 强调提议者能够主动访问历史候选源码、实际分数与执行轨迹，减少过度压缩带来的反馈损失。

### 修复设计

将 `.rsi-view` 改造成受限、只读、按需访问的数据投影。

初始上下文提供：

- 当前问题簇。
- 有效资产目录。
- 历史决策摘要。
- 可访问证据索引。
- 预算和可修改范围。

向模型直接提供其已授权的只读证据检索能力，复用现有工具和权限系统。

模型可以自主选择需要查看的真实轨迹、失败步骤、候选差异及开发用例。

新增要求：

- `evidenceRefs` 必须指向真实可解析的材料。
- 缺失材料产生明确的证据错误。
- 限制文档读取总成本和占用空间。
- 保证原始证据与隐藏评测数据血缘隔离。
- 所有工具请求和结果进入真实可见的演化执行记录。

删除当前静默读取失败后返回空目录或空字符串的做法。

---

## 9.2 Pareto 当前实现的实际问题

`R/genome-repo.ts:902–949` 实际已经实现四个比较维度。

```text
pass_rate
holdout_pass_rate
genome_bytes
token_delta_pct
```

因此当前缺陷比单一通过率排序更具体。

| 问题 | 代码证据 | 影响 |
|---|---|---|
| 缺失 Holdout 使用开发集分数替代 | `923,930` | 没有泛化证据的代际获得虚假的可比性 |
| Token Delta 相对于不同父代 | `926,933` | 不同代际坐标系不统一 |
| 仅扫描最新 128 条记录 | `907–908` | 长期优秀代际可能消失 |
| 只保留前 8 个非支配候选 | `947–949` | 没有多样性保持策略 |
| 暂存代际可进入前沿 | `910–919` | 产生 P0-01 风险 |
| 旧 active 被直接标记 pareto | `1128–1137` | 状态与实际 Pareto 成员不一致 |
| 首个成员获得 70% 优先权 | `R/evolution-engine.ts:137–143` | 新近代际过度占据搜索资源 |

还有一个概念问题，反复用同一 Holdout 进行父代搜索和候选选择，会逐步将其变成优化目标，降低其最终独立性。

---

## 9.3 统一可比较的真实目标

建议建立测量向量。

```ts
interface GenomeFitness {
  verifiedTaskSuccess: number
  recoverySuccess: number
  worstProjectSuccess: number
  criticalRegressionCount: number

  costPerVerifiedTask: number
  policyTokensPerTask: number
  latencyP95Ms: number
  toolErrorRate: number

  evaluationCoverage: number
  uncertainty: number
}
```

只有同一组可比较条件下的代际才能进入同一支配关系计算。

```text
评测计划版本
模型家族
角色类型
项目分布
工作区版本
验证器版本
资源预算
```

支配关系采用以下顺序：

1. 必要的正确性、恢复性和权限完整性要求。
2. 关键任务回归情况。
3. 具有统计意义的性能与成本差异。
4. 满足等效能力后的复杂度和资源节约。

缺失维度明确为 `unknown`，不使用其他维度替代。

`pareto_commits` 建议转换为由评测结果计算出的投影。删除 `status = "pareto"` 这种与实际成员关系竞争的持久状态。

---

## 9.4 引入 MAP-Elites 与 Stepping Stones

[MAP-Elites 原始论文](https://arxiv.org/abs/1504.04909) 提出的 Multi-dimensional Archive of Phenotypic Elites（多维行为精英档案），适合保留不同类型的优秀解决方案。

建议按行为特征建立稀疏网格。

| 维度 | 示例 |
|---|---|
| 模型家族 | OpenAI、Claude、Gemini、Qwen、DeepSeek |
| 任务类型 | 编码、研究、文档、长程调度 |
| 改进机制 | Prompt、Skill、微工具、Hook、协同变更 |
| 成本特征 | 低成本、标准、高能力 |
| 问题类型 | 纠偏、验证、重复调用、恢复、缓存 |

每个网格保留一组具有不同质量与资源特征的候选记录。

```text
全局生产版本
    │
    ├── 低成本编码方向
    ├── 长程任务恢复方向
    ├── 微工具合并方向
    ├── 特定模型家族方向
    └── 跨项目通用方向
```

### Stepping Stones

允许某些尚未成为整体最优的候选作为后续研究材料，比如：

- 成本明显下降但仍缺少一个目标能力。
- 解决了特定模型家族的问题。
- 首次建立了可复用的微工具。
- 使某类历史失败能够稳定重现。

这些候选的研究价值与部署资格独立表达。

引入可复现的采样记录：

```text
parent_selection_reason
archive_cell
selection_seed
selection_probability
target_problem_family
exploration_budget
```

避免不可追踪的 `Math.random()` 搜索决策。

---

## 9.5 恢复 RRSI 的正则化语义

[Regularized Recursive Self-Improvement of Agent Harnesses](https://arxiv.org/abs/2609.24972) 描述了随时间收缩的编辑预算、历史探索、Critic 与 Pruner 的组合机制。

当前实现中的：

```text
max_changed_assets_per_cycle = 8
max_net_byte_growth = 32768
prune_every_n_cycles = 3
```

属于静态约束，尚未实现明确的退火机制和基于实际贡献的剪枝。

建议在 `R/evolution-engine.ts` 中按问题家族的成熟度、历史收益和评测证据动态调整允许的修改规模。

例如：

| 阶段 | 建议编辑规模 | 收敛依据 |
|---|---:|---|
| 机制探索 | 4–8 个逻辑资产 | 新问题、存在明确结构缺陷 |
| 局部改进 | 2–4 个逻辑资产 | 已定位主要失败机制 |
| 稳定精炼 | 1–2 个逻辑资产 | 收益逐步收敛 |
| 消融剪枝 | 一个依赖闭包 | 实际复杂度和消融收益 |

上述默认值应进入现有统一元策略配置面，经历史实验校准。内核继续维护最高风险及最大资源边界。

---

# 十、生产运行、并发与恢复能力

## 10.1 Gateway Daemon 缺少完整生命周期所有权

### 代码证据

- `R/gateway-daemon.ts:37–43,98–115,122–181`
- `S/server/server.ts:1073–1085`
- `S/engine/control-lease.ts:165–199,210–225,301–323`

当前：

```text
维护间隔       30 分钟
Daemon 租约    10 分钟
进程内保护     tickInFlight
```

Daemon 没有执行续租。

一旦流式模型调用、重试与评测总时间超过十分钟，其他进程可能获得新的维护所有权。

发布租约仍然存在，但它只能保护最终代际提交，无法消除已经发生的重复推理、重复评测和费用消耗。

`GatewayRsiDaemon.stop()` 只清理定时器与监听器，没有取消或等待在途周期完成。

`S/server/server.ts:1079` 也没有等待相应后台工作的最终结算。

现有 `check:control-lease-owners` 可以通过，因为它验证的是声明覆盖。`packages/opencorvus/script/check/control-lease-owners.ts:112–122` 的声明不能证明长期运行时的实际租约有效性。

### 修复设计

- 复用 `renewControlLease()`。
- 在租期内定期续租。
- 每次昂贵模型调用和最终发布前验证所有权。
- 将维护租约身份传递至实际工作操作。
- 丢失租约时取消未完成的流式工作。
- `stop()` 改为异步等待在途工作释放与结算。
- `Server.quiesce()` 等待完整停止。

**验收：** 两个独立进程竞争同一调度轮次，覆盖长于租约的模型请求、续租失败、进程退出和重启恢复，检查唯一生效代际及真实账本。

---

## 10.2 当前调度覆盖不完整

### 代码证据

`R/gateway-daemon.ts:148–175`

定时维护只会触发：

```ts
runEvolutionCycle({
  scope: "global",
  maxTier: 2,
})
```

项目级慢回路主要依赖人工触发。

`S/memory/cross-session-coordinator.ts:125–137` 在没有指定 Session 时只选择最新三条根会话，并且在 `.limit(3)` 后才过滤类型。

`187–198` 在多个 Session 请求合并时会丢掉具体 Session 身份，转为项目范围扫描。

因此可能发生：

```text
同项目五个 Session 相继结算
→ 后台请求合并
→ 只扫描最新三个
→ 更早的两个没有可靠恢复来源
```

重启后同样只进行有限的最近记录扫描。

另外，技能生成正在 `syncProject()` 的项目锁内同步等待，可能阻塞该项目后续记忆维护。

### 横向审计结果

| 入口或执行场景 | 当前入口 | 需要补齐 |
|---|---|---|
| Chat、Work、Coding | `cross-session-coordinator.ts:323–339` | 精确输入轮次和终态原因 |
| Task | `343–351` | 保留 `ingressID`、`dispositionID` |
| Mission | `24,143–154` | 关联真实 Mission 闭合与子任务结果 |
| Session Created | `355–365` | 持久化待观察集合 |
| 启动恢复 | `379–404` | 扫描全部未处理轮次 |
| Memory Tool | `S/tool/memory.ts:123–129` | 复用同一观察入口 |
| 实验路由 | `S/server/routes/experimental.ts:512–515,676–679` | 统一幂等操作身份 |
| 手工结晶 | `R/gateway-daemon.ts:304–347` | 验证真实已结算状态 |
| 手工演化与剪枝 | `362–405` | 统一租约、预算和取消 |
| 全局定时维护 | `148–175` | 项目公平性、增量消费与重启恢复 |

目前无法依据生产持久化事实排除其他调度问题。建议将上述路径视为共享机制问题统一整改。

### 建议调度设计

使用前述 `rsi_operation` 作为唯一后台待处理事实，替换 RSI 工作对最新三条 Session 扫描和内存 `again` 信号的依赖。

```text
真实终态事件
      ↓
事务内建立唯一 operation
      ↓
持久化调度与预算准入
      ↓
项目公平分配
      ↓
独立上下文执行
      ↓
发布或明确终态
```

建议初始并发策略：

- 每个项目最多一个运行中的高成本演化周期。
- 同一问题家族的重复请求合并。
- 全局并发度由现有配置面限制。
- 使用带等待时间补偿的公平队列。
- 交互任务优先于后台实验。
- 高成本操作保留可取消的流式执行。
- 故障后按有限、可审计的退避策略重试。
- 相同证据、配置和资产已经得到 `noop` 时，等待新证据再执行。

最后一条尤其重要。当前全局守护进程反复查询累计摩擦聚类，`R/rsi.sql.ts:141` 中的 `consumed_by_capsule_id` 在生产插入时始终为 `null`，缺少明确消费闭环。历史摩擦可能长期重复触发收费演化。

---

## 10.3 Session Pin 仍存在一致性缺口

### 代码证据

- `R/session-pin.ts:100–171`
- `R/overlay-resolver.ts:82–95,106–152`
- `R/tree-cache.ts:211–225,250–276`
- `S/session/index.ts:549–565,938–967`
- `S/orchestrator/agent.ts:517–532,875–891,1745–1757`
- `S/session/loop.ts:1936–1946`

### 问题一：Orchestrator 与实际子 Session 可能使用不同 pin

Orchestrator 构造前缀时使用：

```ts
sessionID: task.session_id ?? agentSession.id
```

真正启动 Session 循环时使用：

```ts
sessionID: agentSession.id
```

`SessionPrompt.loop()` 又会依据实际 Session 独立调用 `ensureSessionGenomePin()`。

如果两个阶段之间发生版本发布，并且子 Session 没有继承同一代际，可能出现前缀来自旧版本、技能和工具来自新版本的情况。

### 问题二：Factory Revision 被记录却没有恢复对应资产

`R/session-pin.ts:40` 和 `R/tree-cache.ts:217` 保留 `factoryRevision`。

实际解析 `R/overlay-resolver.ts:192` 时仍从当前编译版本读取出厂内容。

因此应用更新后，单纯持有历史 `factoryRevision` 字段无法证明旧 Session 的有效前缀仍然相同。

### 问题三：临时评测树与正式 Git 树共享缓存

`R/evaluator.ts:490–499` 使用合成提交身份将未提交树放入 `GenomeTreeCache`。

`R/tree-cache.ts:15,227–243,267–276` 共享最多 64 份缓存，淘汰后重新访问会转向真实 Git 对象读取。

长时间并行评测或缓存清理可能导致临时候选无法恢复；同毫秒生成的相同候选标签也存在身份碰撞风险。

### 修复设计

- 为 Task/Mission 执行血缘定义明确的 generation inheritance。
- 在创建子 Session 的事务中完成 pin 继承。
- 各角色读取同一份明确传入的执行身份。
- 出厂资产使用真实、不可变、可恢复的版本化资源；无法恢复时给出明确的兼容性错误。
- 评测候选先写入不可变 Git 对象，再引用真实提交执行评测。
- 移除合成提交标识写入正式树缓存的路径。
- 缓存只承担读取加速职责。

**验收：** 在父任务创建、子任务启动、并行工具装配、Session Fork、应用重启、代际切换及缓存淘汰之间插入发布，检查实际请求的系统前缀和工具集合。

---

# 十一、用户控制与实时 Evolution Bubble

## 11.1 旧气泡回滚可能撤销后续正常更新

### 代码证据

- `O/components/RsiEvolutionBubbleHost.tsx:89–101,118–128`
- `O/services/rsi-genome.ts:143–186`
- `O/components/settings/RsiGenomePanel.tsx:817–823,973–978,995–1000,1203–1208,1226–1232`
- `R/genome-repo.ts:1486–1523`

服务层已经支持 `expectedActiveCommit`，但气泡和多处设置面板实际操作没有传入。

典型场景：

```text
A → B    新增技能，弹出气泡
B → C    新增其他正常修复
用户点击 B 气泡的回退
```

当前气泡目标为 A，实际会将 C 整体切换回 A。

### 项目身份也可能发生变化

气泡携带 `projectID`，操作时却调用：

```ts
activeProjectDirectory()
```

如果气泡出现后用户切换项目，后端会根据当前目录解析目标。特别是 `factory` 这类跨项目都合法的目标，可能直接影响其他项目。

### 修复设计

引入必填的 Compare-and-Swap（CAS，比较并交换）部署条件。

```ts
interface DeploymentPrecondition {
  scopeKey: string
  projectID: string | null
  expectedActiveCommit: string
  expectedDeploymentRevision: number
  sourceOperationID: string
}
```

所有修改请求必须携带真实预期身份。

气泡发布操作使用事件绑定的目标项目，不能实时重新选择当前活动项目。

如果目标已过期，返回：

```json
{
  "error": {
    "code": "GENOME_HEAD_ADVANCED",
    "expectedCommit": "B",
    "actualCommit": "C",
    "availableActions": [
      "inspect_diff",
      "prepare_revert"
    ]
  }
}
```

### 明确区分三种恢复语义

| 用户操作 | 实际行为 |
|---|---|
| 回退最近一次演化 | 当前版本匹配时恢复上一部署 |
| 恢复完整历史版本 | 用户明确确认整个有效树的变化 |
| 撤销某次历史演化 | 在当前生产树上生成反向变更候选 |

对第三种操作：

```text
原始 A → B 变更
        ↓
当前 C
        ↓
计算 B 对 A 的反向变更
        ↓
识别 C 中的后续依赖与冲突
        ↓
形成新候选 D
        ↓
重新编译、评测与批准
        ↓
C → D
```

协同演化产生的模块默认作为原子依赖闭包撤销。只有能够证明剩余模块完整可运行时，才允许选择性撤销。

**验收：** A → B → C 后操作 B 的气泡，断言返回明确的版本前移错误；随后生成 D，验证 B 的目标行为被移除，C 的独立能力仍然正常使用。

---

## 11.2 浏览器刷新、离线和通知疲劳

### 代码证据

- `O/services/rsi-events.ts:8–18,22–44,63–76,127–166`
- `O/services/init.ts:333,418`
- `O/components/App.tsx:1171`
- `S/server/routes/global.ts:1554–1597`
- `R/events.ts:15–35`

当前事件实现具有以下特性：

| 功能 | 当前行为 |
|---|---|
| 最大可见数量 | 4 |
| 普通通知关闭时间 | 18 秒 |
| 重连 | 4 秒后重新建立连接 |
| 历史事件补发 | 未建立 |
| 刷新后恢复 | 未建立 |
| 持久化已读状态 | 未建立 |
| 审批气泡保护 | 有定时关闭保护，但仍会遭列表截断淘汰 |

`shouldStayPinned()` 只阻止自动计时关闭，而：

```ts
[event, ...withoutDup].slice(0, MAX_VISIBLE_BUBBLES)
```

仍然会将旧的待批准通知移出列表。

另外，`stopRsiEventsSSE()` 只停止连接，未清理已有气泡、悬停身份和关闭定时器。

### 建议采用持久化事件恢复

复用 `rsi_audit_log` 的发布决策记录作为权威事件来源。

新增：

```text
event_seq
operation_id
deployment_revision
event_type
```

事件流采用 Server-Sent Events（SSE，服务器推送事件）的顺序身份。

```text
id: 18473
event: rsi.genome.evolved
data: {...}
```

启动和重连时：

1. 获取一致的当前部署快照及最新事件序号。
2. 读取本地已确认消费位置。
3. 补齐缺失事件。
4. 按事件序号去重。
5. 验证当前部署版本。
6. 恢复仍然有效的等待审批和熔断通知。

全局范围和项目范围共享同一权威事件机制。浏览器本地仅保存用户自己的阅读位置与展示偏好。

### 通知分级

| 事件 | 建议展示 |
|---|---|
| Tier 1 普通结晶 | 按项目和时间窗口合并 |
| 同一任务的多次精炼 | 一条可展开的摘要 |
| 剪枝 | 低打扰摘要 |
| Tier 3–4 待审批 | 保持至明确处理 |
| 自动熔断 | 高优先级常驻，确认后关闭 |
| `noop`、预算耗尽、普通拒绝 | 审计页汇总 |

### 气泡应提供真实 Diff

当前 `O/components/RsiEvolutionBubbleHost.tsx:200–225` 只显示文件列表及操作类型。

建议提供：

```text
● 项目 A · Tier 2 · 已激活
批量归并重复的工作区检查

涉及 3 个资产
+ inspect_workspace
~ repository-inspection
~ read 工具指导

真实验证      18 / 20 → 20 / 20
额外上下文成本 +86 tokens
本次费用      $0.041

[查看差异] [查看验证证据] [撤销本次演化]
```

上述数值为界面示例。

差异展示复用已有 `GET /generation/diff`，明确展示部署基线和目标版本。审批操作还应展示风险变化和未完成证据。

所有新增文案、日期、货币和无障碍名称接入 `O/i18n/zh-CN.json` 与 `O/i18n/en-US.json`。

---

## 11.3 设置面板仍有作用域切换竞态

### 代码证据

- `O/components/settings/RsiGenomePanel.tsx:378–394`
- `406–470`
- `479–489`
- `547–570`
- `1445–1456`
- `1465–1484`

具体问题：

1. 切换 scope 后旧 overview 仍可能保持 `ready`。
2. 项目目录发生变化时，当前资产编辑器不一定被同步关闭。
3. 审计事件直接触发全量刷新，会覆盖尚未提交的预算输入。
4. 过滤审计日志失败被转换成空数组，用户看到的可能是错误的空状态。
5. 项目仅继承全局覆盖时，`effectiveSource !== "factory"` 仍可能显示删除项目覆盖按钮。
6. 当前资产写入使用编辑器中的旧内容和实时读取的项目目录。
7. 未验证的可写微工具在资产清单中可能按默认路径分类显示为 Tier 1，见 `R/overlay-resolver.ts:399–409,423–435`。

### 修复设计

界面请求和编辑状态统一绑定：

```text
API authority
+ scopeKey
+ projectID
+ deploymentRevision
+ requestSequence
```

任何身份变化使依赖它的旧内容进入明确的重新加载状态。

- 记录草稿是否已修改。
- 后台更新保留未提交草稿并提示基线变化。
- 资产恢复操作要求 `overriddenInScope = true`。
- 日志分别显示加载、错误、空结果和成功状态。
- 广播事件按作用域过滤并合并刷新。

**验收：** 使用真实可见桌面页面，人工执行快速切换项目、切换 scope、编辑期间收到演化通知、预算输入中收到审计事件、断线和恢复操作。逐次截图检查中文与英文界面、操作目标及错误呈现。遵守仓库约束，不增加 UI 自动化测试。

---

# 十二、Durable Audit Log 与可追踪性

## 12.1 当前审计日志尚未达到完整操作账本要求

### 代码证据

- `R/audit-log.ts:21–44,82–104,106–169`
- `R/rsi.sql.ts:201–224`
- `R/genome-repo.ts:1236–1265`
- `R/evolution-engine.ts:699–744,816–834`
- `R/skill-crystallizer.ts:200–258,340–360,539–553`
- `R/gateway-daemon.ts:122–181`

| 缺陷 | 实际影响 |
|---|---|
| 代际提交审计缺少实际费用 | 正常演化可能显示 `$0` |
| Skill 提交和遥测分事务 | 可能存在成功审计与缺失技能来源 |
| 多处 skipped 直接返回 | 操作记录不完整 |
| 模型输出格式错误转换为 noop | 真实故障被统计成正常无动作 |
| Daemon 早期返回缺少审计 | 无法解释为什么维护没有发生 |
| 只有 limit，没有游标分页 | 最多查询最近 200 条 |
| Project 外键使用 cascade | 删除项目可能连带删除审计历史 |
| 缺少统一 operationID | 无法串联一次周期的全部费用和结果 |
| 接口错误文档主要声明 400 | 与实际 409、422、429、503 类型不一致 |

`R/audit-log.ts:35` 还会根据 `token` 关键词对字段统一脱敏，可能将 `tokenDeltaPct` 等正常统计指标误作敏感信息。

应使用明确的审计字段 schema 区分计量数据与敏感内容。

### 额外的模型故障日志问题

`R/evolution-engine.ts:1011,1122` 和 `R/evaluator.ts:318–320` 使用独立的 RSI 逻辑 Session 标识。

`S/session/llm.ts:443–453` 的错误回调则调用：

```ts
sessionLifecycleOrderKey(input.sessionID)
```

而 `S/session/status.ts:12–20` 在缺失持久化 Session 行时直接抛错。

这意味着 RSI 辅助模型请求出现错误时，现有 Session 错误发布链可能产生二次异常，影响原始故障诊断。

需要为真实 RSI 操作建立独立、类型明确的模型活动归属，并将故障投影到相应的操作记录中。

---

## 12.2 建立从真实任务到实际费用的完整关联链

```text
真实 Session / Task / Mission occurrence
                    │
                    ▼
             rsi_observation
                    │
                    ▼
           rsi_friction_event
                    │
                    ▼
          rsi_eval_capsule revision
                    │
                    ▼
              rsi_operation
                    │
          ┌─────────┴─────────┐
          ▼                   ▼
   rsi_evaluation_plan   rsi_budget_reservation
          │                   │
          ▼                   ▼
    rsi_capsule_run       rsi_usage_link
          │                   │
          ▼                   ▼
    Genome Generation    ProviderUsageEvent
          │
          ▼
    Publication Decision
          │
          ▼
      rsi_audit_log
```

新增审计字段：

```ts
interface AuditIdentity {
  operationID: string
  parentOperationID?: string
  sourceOccurrenceID?: string
  evaluationPlanID?: string
  candidateCommit?: string
  deploymentRevision?: number
  actorID?: string
  phase: string
  outcome: string
  errorCode?: string
  eventSeq: number
}
```

每个接受的操作至少具备一条开始事实和一条可收敛的终态事实。

发布事务内完成：

- 指针变更。
- 发布决策。
- 技能版本关联。
- 审计追加。
- 可恢复事件的持久化身份。

现有 `S/bus/index.ts:1430–1457` 已提供确定性事务发布原语。项目范围复用该能力，全局范围采用相同的持久化事件身份语义。

模型费用继续使用 `ProviderUsageEventTable` 作为事实源。审计页通过 `rsi_usage_link` 聚合实际费用，避免为同一笔费用保存相互独立的副本。

---

## 12.3 留存、分页和查询契约

建议调整：

```http
GET /global/rsi/logs
GET /gateway/rsi/logs
```

参数：

```text
scopeKey
operationID
commitSha
sessionID
action
status
from
to
beforeSeq
limit
```

返回：

```ts
{
  items: RsiAuditLogItem[]
  nextCursor: string | null
  hasMore: boolean
  highWatermark: number
}
```

建议留存策略：

| 数据 | 建议策略 |
|---|---|
| 发布、晋升、回滚和策略修改 | 按治理要求长期保留 |
| 详细评测运行记录 | 按时间及空间预算归档 |
| 开发轨迹临时投影 | 操作结束后释放，启动时回收遗留目录 |
| 原始 Session 内容 | 遵循现有 Session 保留和删除契约 |
| Provider 实际用量 | 继续遵循权威用量账本生命周期 |

项目删除时，依据数据架构中的用户删除语义处理关联信息，保留允许保留的脱敏操作事实，避免使用无条件级联删除实现审计留存。

**验收：** 生成跨作用域、同毫秒、多页审计记录，并发插入新记录，在翻页中核对顺序、完整身份、费用和可恢复游标。

---

# 十三、额外工程正确性问题清单

以下问题建议与上述主体整改一并处理。

| 优先级 | 文件与行号 | 发现 | 具体修复与验收 |
|---|---|---|---|
| P0 | `R/genome-repo.ts:715–731,1478–1482` | 故障提交不可读取时，`rollback()` 先调用初始化检查，可能阻塞出厂恢复 | 为恢复操作直接验证目标和指针事实，使用损坏当前提交的场景验证成功恢复至 factory |
| P0 | `R/trace-fs.ts:138–174`、`R/evolution-engine.ts:899–911` | 全局演化直接读取多个项目的原始会话投影 | 建立按来源授权的脱敏证据投影，验证全局提议输入的真实来源与可见字段 |
| P0 | `R/genome-repo.ts:319–357,572–577,1279–1299` | 全局资产检查范围与版本说明、事件载荷的脱敏范围不一致 | 发布前对标题、假设、版本说明和资产统一执行全局投影检查 |
| P1 | `R/overlay-resolver.ts:426–428` | `baseCommit` 与返回内容来自两次独立解析 | 使用同一个 pin 完成整次读取，验证并发发布时内容与基线严格对应 |
| P1 | `R/genome-repo.ts:1192,1200–1208` | 新暂存覆盖旧暂存，旧代际状态可能仍为 staged | 以当前审批记录决定可操作性，旧审批产生明确 `superseded` 事实 |
| P1 | `R/genome-repo.ts:1534,1580,1618–1619` | 回滚统计按离开的单个提交计算，事件使用目标原始变更 | 计算实际回滚前后有效树差异，验证跨多个代际时的模块恢复记录 |
| P1 | `R/genome-repo.ts:1785–1792` | 熔断事件固定 Tier 1 且文件集合为空 | 从真实回滚差异生成风险及变更详情 |
| P1 | `R/skill-crystallizer.ts:788–807` | 全局晋升只覆盖来源文件，旧支持文件可能残留 | 按完整 bundle 替换并验证清单 |
| P1 | `R/evaluator.ts:190–249` | 微工具评测建立真实临时 Session，清理仅显式覆盖目录 | 由评测运行身份管理临时 Session、实例和生命周期，检查完整终态回执 |
| P1 | `R/evaluator.ts:221–246,377–385` | 缺少有效判断条件时，执行成功或非空文本即可通过 | Oracle schema 必须声明可验证条件，返回 `INVALID_ORACLE` |
| P1 | `R/gateway-daemon.ts:451–505` | 设置更新与资产编辑分开提交，后者失败可能留下部分设置 | 拆分操作契约或在同一发布事务内提交，验证失败后的权威设置版本 |
| P1 | `R/evolution-engine.ts:1037–1044`、`R/skill-crystallizer.ts:611–618` | 模型结构错误被记录为正常 noop | 使用 `INVALID_MODEL_OUTPUT`，保存阶段、尝试号及脱敏错误 |
| P1 | `R/trace-fs.ts:102–123,212–221` | 投影构建中断时调用者尚未获得清理句柄 | 在物化函数内部建立资源所有者，验证异常和重启后临时资源回收 |
| P2 | `R/genome-repo.ts:136–208` | 每个文件同步启动 Git 子进程，完整重写候选树 | 复用未变更 Git 对象及批量对象处理，测量发布时长和事件循环阻塞 |
| P2 | `R/overlay-resolver.ts:398–414` | 每个资产重复执行作用域解析，异常直接吞掉 | 单次快照计算清单并返回结构化诊断，测量大型资产库读取行为 |
| P2 | `R/tree-cache.ts:15,227–244` | 缓存只限制对象数量，没有总字节限制 | 按总内存与对象双重约束淘汰，记录命中率及内存峰值 |

---

# 十四、目标架构

建议将当前分散实现收敛成以下结构。

```text
┌───────────────────────────────────────────────────────────────┐
│                     Immutable Kernel                          │
│                                                               │
│  Permission · Sandbox · Execution Facts · Usage Ledger         │
│  Evaluation Isolation · Publication · Recovery · Audit         │
└───────────────────────────────┬───────────────────────────────┘
                                │
                       Real Occurrence Facts
                                │
                                ▼
┌───────────────────────────────────────────────────────────────┐
│              Observation & Evidence                            │
│                                                               │
│  Friction · Verified Outcomes · Skill Usage · Workspace Patch  │
│  Task Disposition · Mission Closure · User Correction          │
└───────────────────────────────┬───────────────────────────────┘
                                │
                                ▼
┌───────────────────────────────────────────────────────────────┐
│                Durable Evolution Operations                    │
│                                                               │
│   Exact Ownership · Fair Scheduling · Budget · Retry           │
└───────────────┬───────────────────────────────┬───────────────┘
                │                               │
                ▼                               ▼
       Skill Crystallizer                 Meta Engineer
                │                               │
                └───────────────┬───────────────┘
                                ▼
                    Immutable Candidate Tree
                                │
                                ▼
                    Effective Genome Compiler
                                │
                                ▼
                Paired Kernel Evaluation & Critic
                                │
                      ┌─────────┴─────────┐
                      ▼                   ▼
                Search Archive      Publication Decision
                                          │
                                  ┌───────┴────────┐
                                  ▼                ▼
                               Active           Approval
                                  │
                                  ▼
                       Session-Pinned Execution
                                  │
                                  ▼
                     Health · Audit · Recovery
                                  │
                                  └──→ New Evidence
```

### 唯一事实来源

| 事实 | 权威来源 |
|---|---|
| 资产内容 | Git 不可变提交 |
| 当前部署 | `rsi_genome_pointer` |
| 发布历史 | 不可变发布决策事实 |
| 实际行为 | Session、Task、Mission 运行记录 |
| 技能使用 | 已完成的工具结果 |
| 评测结果 | 版本化计划与执行记录 |
| Provider 实际费用 | `ProviderUsageEventTable` |
| 工作所有权 | `ControlLease` |
| 搜索前沿 | 依据评测结果计算的投影 |
| 界面通知 | 持久化审计事件投影 |

缓存、管理面板和报表均从以上事实计算。

---

# 十五、优先实施路线图

## 第一阶段 — P0，生产正确性与止损

建议按以下顺序实施，避免先建设更强的演化能力，再补发布约束。

| 工作包 | 修改模块 | 核心验收 |
|---|---|---|
| P0.1 数据迁移收敛 | `storage/ddl.ts`、`storage/migrations/index.ts`、`rsi.sql.ts` | 所有现存数据库版本无损升级 |
| P0.2 统一发布决策 | `genome-repo.ts`、`types.ts`、`evolution-engine.ts` | 所有入口遵循同一风险与审批规则 |
| P0.3 修复选亲与部署基线 | `genome-repo.ts`、`evolution-engine.ts` | 非当前父代无法隐式携带未审批变更 |
| P0.4 完整评测状态 | `evaluator.ts`、`evolution-engine.ts` | 取消、基础设施异常、缺失评测形成明确终态 |
| P0.5 恢复与健康归因 | `session/loop.ts`、`runtime/agent-loop.ts`、`genome-repo.ts` | 真实连续故障触发可恢复且幂等的回滚 |
| P0.6 预算与流式账本 | `usage/index.ts`、`session/llm.ts`、`genome-repo.ts` | 每笔费用可溯源，跨日和重启正确 |
| P0.7 项目隔离与部署 CAS | `gateway-daemon.ts`、`server/routes/rsi.ts`、Overlay 服务与组件 | 旧操作返回正确冲突，项目身份一致 |
| P0.8 评测环境与元策略 | `evaluator.ts`、`overlay-resolver.ts`、`genome-repo.ts` | 评测隔离回执有效，候选遵守原有策略 |

### 第一阶段完成标准

1. 所有发布入口使用同一权威决策。
2. 被拒绝或未批准的代际具有明确的不可晋升错误契约。
3. 所有生产变更以当前有效部署为比较基线。
4. 每次模型费用拥有唯一来源。
5. 每个故障回报绑定真实执行轮次。
6. 当前代际损坏时可以完成出厂恢复。
7. 自动发布仅允许具备完整证据的候选。

---

## 第二阶段 — P1，真实自进化闭环

| 工作包 | 修改模块 | 核心验收 |
|---|---|---|
| P1.1 精确轮次观察 | `friction-collector.ts`、`cross-session-coordinator.ts` | 并发、续聊、重启下精确一次观察 |
| P1.2 持久化工作与公平调度 | `gateway-daemon.ts`、`engine/control-lease.ts` | 多进程长任务、重试和项目公平性 |
| P1.3 胶囊版本化 | `rsi.sql.ts`、`evaluator.ts`、`trace-fs.ts` | 开发与独立留出血缘隔离 |
| P1.4 真实多步回放 | `evaluator.ts`、Session、工具和技能运行时 | 候选真实改变任务结果 |
| P1.5 有效 Genome 编译 | `effective-genome.ts`、`overlay-resolver.ts`、`skill/required-tools.ts` | 协同模块依赖、角色可用性及真实请求一致 |
| P1.6 技能事实与长期贡献 | `skill-crystallizer.ts`、`tool/skill.ts`、`friction-collector.ts` | 技能版本、使用、贡献和治理统一 |
| P1.7 完整审计与事件恢复 | `audit-log.ts`、`events.ts`、`routes/global.ts`、Overlay | 刷新离线恢复、审计分页和费用关联 |
| P1.8 语义化回滚 | `genome-repo.ts`、气泡与设置面板 | 旧版本撤销能够保留后续独立修复 |

### 第二阶段完成标准

至少使用以下真实任务矩阵验收。

| 用例 | 验收目标 |
|---|---|
| 单项目多步修复 | 从真实失败到验证成功，再产生可复用技能 |
| 同会话第二次纠偏 | 产生独立 refinement 操作 |
| 双项目同名技能 | 不同版本及结果正确归属 |
| Task 中止与重试 | 正确关联结算身份及已发生费用 |
| Mission 验收返工 | 正确归属交付、返工与最终验收 |
| 真实微工具协同 Skill | 通过结构化依赖加载并成功执行 |
| 模型家族覆盖 | 受影响模型的实际请求发生预期变化 |
| 浏览器离线恢复 | 恢复仍需要用户处理的事件 |
| 长时间运行与故障重启 | 唯一工作所有权及精确结算 |

---

## 第三阶段 — P2，真正的递归改进

| 工作包 | 修改模块 | 核心验收 |
|---|---|---|
| P2.1 主动证据读取 | `trace-fs.ts`、`evolution-engine.ts` | 实际模型可以定位并引用历史证据 |
| P2.2 跨代元层实验 | `meta-evaluation.ts`、`evaluator.ts` | Meta 策略提高后续生成质量 |
| P2.3 多目标质量档案 | `genome-repo.ts`、搜索实现 | 保留不同模型与问题家族的有效候选 |
| P2.4 正则化退火 | `evolution-engine.ts`、`types.ts` | 降低无效变更和长期策略成本 |
| P2.5 长期技能决策历史 | `skill-crystallizer.ts`、`audit-log.ts` | 历史失败方案重复率下降 |
| P2.6 跨项目泛化实验 | Eval Bank 与全局晋升实现 | 独立项目产生可测量收益 |
| P2.7 Git 与缓存性能 | `genome-repo.ts`、`tree-cache.ts` | 大型资产库下运行时延迟和内存受控 |

---

# 十六、最终验收与长期指标

## 16.1 工程验收

现有非界面测试应按新契约调整：

```text
packages/opencorvus/test/rsi/gateway-rsi-genome.test.ts
```

建议新增聚焦测试：

```text
packages/opencorvus/test/rsi/
  publication-authority.test.ts
  deployment-baseline.test.ts
  evaluation-completeness.test.ts
  evaluation-replay.test.ts
  observation-occurrence.test.ts
  skill-revision-attribution.test.ts
  budget-reconciliation.test.ts
  daemon-recovery.test.ts
  effective-genome.test.ts
  activation-health.test.ts
  audit-history.test.ts
  meta-evaluation.test.ts
```

所有测试围绕明确状态、输出、真实执行结果和错误码建立。UI（User Interface，用户界面）部分只进行真实页面交互、截图与人工视觉复核。

工程检查按当前仓库声明执行：

```powershell
bun run check:database-migrations
bun run check:control-state-redundancy
bun run check:control-lease-owners
bun run check:module-topology
bun run check:package-topology
bun run check:architecture-index
bun run docs:check
```

涉及接口变化时同步更新 OpenAPI 描述、SDK（Software Development Kit，软件开发工具包）生成物、API 文档和 Overlay 类型。

涉及凭据的真实 Provider 验收必须在取得相应授权后，使用完整隔离的凭据与模型目录，核对实际请求模型身份。

## 16.2 建议长期产品指标

| 指标 | 衡量目的 | 建议初始目标 |
|---|---|---:|
| 已发布代际的证据完整率 | 发布治理 | 100% |
| 已发布代际费用关联率 | 成本透明 | 100% |
| 真实轮次重复结算数量 | 正确性 | 0 |
| 跨项目错误归属数量 | 隔离性 | 0 |
| 必要评测计划完成率 | 验证可靠性 | 100% |
| 触发结晶的摩擦精确率 | 信号质量 | ≥ 90% |
| 独立留出任务通过率 | 泛化能力 | 相比基线稳定改善 |
| 每个成功任务平均费用 | 真实经济收益 | 持续下降或具有明确收益解释 |
| 每次有效改进成本 | 演化效率 | 按问题家族持续测量 |
| 无效重复提案率 | 经验利用 | 持续下降 |
| 自动演化后回滚比例 | 发布可靠性 | 分风险等级长期测量 |
| 95 分位前缀 Token 成本 | 防止策略膨胀 | 受真实请求预算约束 |

建议最终将以下指标作为平台的核心度量：

```text
单位资源的已验证任务能力改善
=
独立验收任务的质量提升
÷
演化费用 + 新版本长期运行增量费用
```

必须同时报告模型家族、项目分布、样本数量、测试窗口和置信区间。单一汇总收益不能掩盖特定项目或关键能力的退化。

---

# 十七、最终判断

当前最值得保留的工程基础是 Git 不可变资产、真实 Session 事件、Provider 使用账本、项目级上下文、流式调用和持久控制租约。它们已经足以支撑下一阶段重构。

最需要删除或替换的实现包括：

- 由调用者自由决定的自动激活参数。
- 基于采样父代直接认定部署风险的路径。
- 缺少实际验证的快回路自动激活。
- 已暴露开发胶囊直接升级为留出胶囊的机制。
- 按技能名称和累计计数推断贡献的逻辑。
- 聚合金额式预算预留。
- 消息关键词驱动的运行健康判定。
- 临时候选使用正式 Git 树缓存的机制。
- 根据当前活动目录操作历史气泡的行为。

**建议下一轮开发严格从 P0-01、P0-02 和 P0-03 开始，将搜索、评测和发布三者的身份及权限彻底分离。**

在这三个问题修复之前，扩大演化频率、提高修改预算、增加可变模块或允许更深的元层演化，都会放大当前系统中已经可以复现的正确性缺陷。

