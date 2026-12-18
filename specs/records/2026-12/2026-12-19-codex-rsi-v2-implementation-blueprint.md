# OpenCorvus RSI-Native Gateway Genome 第二轮深度审计与系统优化实施规格

**审计基线**　`ef115e7d704875876243a9f3744ec6552ad9c8ef`  
**分支**　`feat/rsi-native-gateway-genome`  
**工作树**　`D:\myhexin-local\opencorvus-rsi-genome`  
**日期**　2026-12-19  
**决策**　**No-Go。当前版本不具备无人值守全局自动演化的上线条件，项目级自动激活也存在明确的发布绕过路径。**

本轮最重要的发现是，`ef115e7d7` 已经修复了多项第一轮发现的具体缺陷，但发布、评测、费用和健康判定仍使用不同的执行身份与比较基线。一个候选可以通过针对搜索父代的评测，通过针对当前部署的 Critic 审查，最终以另外一组变更清单进入审计和用户界面。这三者之间尚未建立可验证的等价关系。

---

## Recall 与证据边界

本规格依据用户要求完成第二轮只读审计，覆盖递归自我改进（Recursive Self-Improvement，RSI）、自动技能结晶、评测、发布、运行反馈、存储迁移和操作界面。

已经检查：

- 第一轮 Codex 提案，特别是其 P0 优先级缺陷、评测设计、跨模块约束、运行恢复、审计和验收指标。
- `git show --stat ef115e7d7`，共 41 个文件、8,228 行新增、217 行删除。该统计包括 3,242 行第一轮提案及生成文件。
- `packages/opencorvus/src/rsi/` 全部 17 个 TypeScript 文件。
- 用户指定的 Storage、Server、Session、Memory、Usage、Sandbox、Overlay 文件。
- 相关真实调用点，包括 `SessionHarnessDriver`、`Snapshot`、`PermissionAuthority`、`UsageLedger`、`ControlLease`、Task 输入结算、Mission 执行闭合、Skill 定义和工具目录。
- 当前架构文档、`AGENTS.md`、现有 RSI 后端测试和迁移检查器。

### 本轮实际验证

| 检查 | 结果 |
|---|---|
| 起始及结束 `git status --short` | 均为空 |
| `git rev-parse HEAD` | 与指定提交完全一致 |
| `bun run check:database-migrations` | 通过，OCV2 目标版本 16 |
| `bun run check:control-lease-owners` | 通过，19 个所有者、26 个获取点 |
| `bun run check:architecture-index` | 通过，21 份当前架构文档 |
| 当前迁移器七种内存数据库形态实验 | 发现两种开发版 v15 升级失败 |
| 拟议 v17、v18 建表及 v16 前置修复实验 | 七种形态全部完成升级或重新验证 |
| 拟议预算表跨日计算实验 | 前日结算 40,000 微美元，次日预留仍为 80,000 微美元 |
| 拟议健康表唯一约束实验 | 同一激活轮次重复插入两次，持久化一条 |

数据库实验使用 Bun 内存 SQLite、当前 `migrateSchema()`、当前迁移注册表及派生索引协调器。拟议结构实验验证了表结构、迁移顺序、示例数据保留和部分约束，尚未验证完整业务迁移、文件数据库独占备份及多进程故障恢复。

没有运行付费模型、生产 Gateway、完整 RSI 后端测试或图形界面。没有运行用户界面自动化测试。以下运行风险以代码证据和明确的数据流推导为主，未将其描述为已经发生的生产事故。

### 引用约定

| 前缀 | 仓库相对路径 |
|---|---|
| `S/` | `packages/opencorvus/src/` |
| `R/` | `packages/opencorvus/src/rsi/` |
| `O/` | `packages/overlay/src/` |
| `T/` | `packages/opencorvus/test/` |
| `A/` | `specs/current/architecture/` |
| `R1` | `specs/records/2026-12/2026-12-19-codex-rsi-systemic-optimization-proposal.md` |

所有现状引用均对应指定 HEAD。下文标记为“拟议”的接口、文件、数据表和阈值属于本轮设计。

# 第一部分　`ef115e7d7` 修复核验与剩余缺陷

## 1.1 P0 修复逐项判定

| 编号 | 已落地的修复 | 剩余问题 | 判定 |
|---|---|---|---|
| P0-01 | Pareto 父代过滤、部署差异风险升级 | 评测基线错误、部署变更清单不完整、模块授权及预算仍能错位 | 部分修复 |
| P0-02 | 晋升限制为当前暂存代际，回滚限制历史状态，支持损坏提交恢复至 factory | 未评测候选仍可晋升，暂存审批可能过期，factory 后续演化存在隐式恢复风险 | 部分修复 |
| P0-03 | 增加部分调用点的并发检查 | 快回路、剪枝、手工修改、技能晋升仍各自决定发布规则 | 未解决 |
| P0-04 | 中止、基础设施错误及不完整评测返回 `unevaluated` | 不完整评测仍可暂存并晋升，剪枝和结晶未统一遵守 | 部分修复 |
| P0-05 | 微工具评测进入部分真实工具执行路径 | 命令评测没有绑定候选工作区，Rubric 没有回放真实 Session | 未解决 |
| P0-06 | 健康一次后仍保留上一恢复目标 | 去重易失、错误归因粗糙、恢复目标缺少持续验证 | 部分修复 |
| P0-07 | 慢回路资源准备进入预算清理保护范围 | 聚合金额预留、跨日、重复结算、零预算、未知价格、异常恢复 | 部分修复 |
| P0-08 | 新增 OCV2 v16，分离 `version_notes` 和审计表 | 已提前创建新列的开发版 v15 仍无法升级 | 标准路径已修，开发库迁移仍有缺口 |
| P0-09 | 项目上下文初始化、气泡回滚携带项目身份和预期提交 | 晋升缺少并发条件，缺失项目身份时仍使用活动目录，面板操作仍可能漂移 | 部分修复 |
| P0-10 | 候选不能直接利用自己的新策略扩大本次编辑预算，新项目不再写入默认策略 | 先前策略取自错误的树，字段级继承缺失，手工和剪枝可绕过 | 部分修复 |
| 审计脱敏 | 修复 `tokenDeltaPct` 被误当成凭据字段的问题 | 事件、Git 元数据、模型输入、跨项目轨迹缺少统一公开投影 | 局部修复 |

## 1.2 P0-01：风险等级已升级，部署证据仍然不一致

### 已修复

`R/genome-repo.ts:920–968` 重新计算 Pareto 前沿时要求：

- Smoke Boot 成功。
- `evaluation_status === "evaluated"`。
- 存在 `pass_rate`。
- 状态为 `active` 或 `pareto`。
- Critic 未明确拒绝或返回不确定。

`R/genome-repo.ts:1090–1101` 在搜索父代与当前活动提交不同时，额外计算部署差异并提高 `effectiveTier`。

`R/evolution-engine.ts:470–477,617–630` 慢回路也开始区分搜索父代与部署基线。

`T/rsi/gateway-rsi-genome.test.ts:1623–1692` 已有针对暂存代际排除和高风险差异升级的正向契约。

### 剩余缺陷 A：评测仍然比较搜索父代

`R/evolution-engine.ts:656–693`：

```ts
parentDev      = evaluateGeneration({ tree: parentTree })
candidateDev   = evaluateGeneration({ tree: candidateTree })
parentHoldout  = evaluateGeneration({ tree: parentTree })
candidateHoldout = evaluateGeneration({ tree: candidateTree })
```

但同一函数 `729–730` 使用：

```ts
diffGenomeTrees(deploymentBaseTree, candidateTree)
estimateTreeTokenDeltaPct(deploymentBaseTree, candidateTree)
```

因此评测和审查比较的是两组不同对象。

可构造的确定性反例：

| 代际 | 开发集通过率 | 留出集通过率 |
|---|---:|---:|
| 当前生产 A | 95% | 92% |
| 搜索父代 B | 80% | 76% |
| 新候选 C | 86% | 81% |

当前判定得到 C 相对于 B 两项改善。实际部署 C 相对于 A 分别下降 9 和 11 个百分点。

只要其他自动激活条件满足，`813–840` 的判断仍可发布 C。

**结论：P0-01 的审批风险得到部分控制，能力回退风险仍然存在。**

### 剩余缺陷 B：用户看到的变更清单仍然错误

`R/genome-repo.ts:1078–1115,1184–1186,1280–1291,1312–1325`。

`deploymentDiff` 只参与风险等级计算。以下字段仍来自搜索父代差异 `verified.changedAssets`：

- `genome.json.changed_assets`
- 数据库 `changed_assets`
- 版本说明默认摘要
- `modules`
- 审计详情
- Evolution Bubble 的文件列表

例如生产 A 有新版系统提示词，搜索父代 B 有旧版系统提示词，候选仅在 B 上增加一个 Skill。最终用户可能只看到新增 Skill，实际部署还替换了系统提示词。

`R/genome-repo.ts:2080–2090` 默认差异展示也回到物理 Git 父代。

### 剩余缺陷 C：`targetModules` 授权只覆盖显式编辑

`R/evolution-engine.ts:557–586` 遍历 `proposal.edits` 检查模块授权。

搜索父代携带的其他模块差异不会进入这次检查。如果显式编辑只包括 `skill`，而搜索父代另有 `prompt` 差异，完整候选仍可能改变提示词。

### 剩余缺陷 D：风险降级没有检查旧行为

`R/genome-repo.ts:275–307` 优先读取候选微工具声明和候选 Hook 定义。

以下变化可能被低估：

- 可写微工具改为只读微工具。
- 阻塞命令 Hook 替换为异步 HTTP Hook。
- 高风险覆盖删除后暴露不同风险的下层资产。

应同时计算旧行为和新行为的最大风险。

另一个相反方向的问题位于 `R/genome-repo.ts:549–550`。Smoke Boot 遍历整个候选树时，已存在的可写微工具仍可能导致无关 Tier 1 编辑失败。

### 剩余缺陷 E：当前 Pareto 目标不可直接比较

`R/genome-repo.ts:924–968`：

- 只读取最近 128 个代际。
- 缺失留出分数时使用开发集分数。
- 比较不同演化周期生成的分数。
- `token_delta_pct` 使用相对变化率。
- 没有评测计划、模型版本、基线及样本集合身份。

此外，`critic_verdict === "skipped"` 仍满足现有过滤条件。

`R/evolution-engine.ts:136–143` 又将第一个 Pareto 成员赋予较高的采样概率。当前前沿顺序不具有经过校准的最优性含义。

---

## 1.3 P0-02：晋升与回滚已收紧，但审批对象没有被冻结

### 已修复

`R/genome-repo.ts:1384–1403,1457–1469` 要求晋升目标：

- 当前代际状态为 `staged_l2`。
- 与指针记录的暂存提交一致。
- Smoke Boot 成功。
- Critic 未拒绝或返回不确定。

`R/genome-repo.ts:1614–1630` 回滚目标必须属于历史可接受状态。

`1571–1577` 允许当前 Git 提交损坏时直接进入 factory 恢复路径。

`730–758` 保留持久化的 `"factory"` 状态。

这些修复有效，第一轮关于“任意 rejected 代际可以直接晋升”的结论已经过期。

### 剩余缺陷 A：缺少合格评测仍可晋升

晋升判断没有要求：

```ts
evaluation_status === "evaluated"
critic_verdict === "approved"
```

现有逻辑允许 `unevaluated + approved`，也允许满足其他条件的 `skipped`。

这与 `A/rsi-genome.md:43–46` 对高风险代际要求实测评估的描述不一致。

### 剩余缺陷 B：暂存审批不绑定部署基线

`R/evolution-engine.ts:825`：

```ts
expectedActiveCommit: shouldAutoActivate
  ? pointer.activeCommit
  : undefined
```

暂存路径没有强制比较并交换（Compare-and-Swap，CAS）。

`R/genome-repo.ts:1223–1237` 激活另一个代际时，只在暂存提交恰好等于被激活提交时清除暂存指针。

回滚路径 `1683–1690` 同样没有使相关审批失效。

可能产生：

```text
生产 A
 ├─ 暂存 B，依据 A 完成评测
 ├─ 激活 C
 └─ 操作员批准 B
```

此时批准 B 实际覆盖 C。原始评测只证明 B 相对于 A 的表现。

### 剩余缺陷 C：factory 恢复后可能重新引入历史覆盖

`R/genome-repo.ts:1682–1689` 回滚 factory 时仍然计算和保留 Pareto 前沿。

`R/evolution-engine.ts:136–143` 仍可从中采样。

`R/genome-repo.ts:1093` 的部署差异额外计算要求当前提交符合 Git 提交编号格式，`"factory"` 不满足。

因此 factory 后：

1. 搜索可能重新选中历史 Pareto。
2. 搜索父代的旧资产可能重新进入候选。
3. 仓库层无法保证完整部署差异重新分类。

正常直接从 factory 提交时，`1052–1073` 使用空覆盖树并创建无 Git 父代的提交，这一行为本身合理。风险来自非 factory 搜索父代及历史审批没有失效。

### 剩余缺陷 D：历史状态不能证明历史激活事实

`active / pareto / rolled_back` 是可变字段。

`R/genome-repo.ts:1161–1171,1471–1483,1649–1670` 会反复重写这些状态。`1198–1211` 还允许已有代际记录被更新。

后续必须使用不可变激活记录证明一个版本确实进入过生产。

---

## 1.4 P0-03：四条生产发布路径仍能绕过统一规则

这是当前最优先的架构缺陷。

| 调用入口 | 实际行为 | HEAD 证据 |
|---|---|---|
| 慢回路 | 执行 Smoke Boot、评测、Critic，自行决定激活或暂存 | `R/evolution-engine.ts:607–847` |
| 微工具结晶 | 只有传入 `evalRunner` 才执行评测，随后直接激活 | `R/skill-crystallizer.ts:381–409` |
| Skill 创建与精炼 | 同样依赖注入的 `evalRunner`，生产入口可直接激活 | `R/skill-crystallizer.ts:434–464` |
| 剪枝 | 仅在两组评测都有效且检测到回归时拒绝，否则可直接激活 | `R/evolution-engine.ts:232–302` |
| 手工编辑 | 未评测，直接写入 `approved` 并自动激活 | `R/gateway-daemon.ts:468–490` |
| 技能归档 | 未评测，直接移除并激活 | `R/skill-crystallizer.ts:731–748` |
| 技能全局晋升 | 未评测，直接复制到 Global 并激活 | `R/skill-crystallizer.ts:780–808` |
| L2 晋升 | 重新 Smoke Boot，但允许绕过预算并缺少强制实测要求 | `R/genome-repo.ts:1415–1422,1457–1464` |

### 根因

`R/genome-repo.ts:1010–1033` 将发布权限暴露给调用者：

```ts
allowManualBudgetBypass?: boolean
statusOverride?: RsiGenerationStatus
autoActivate?: boolean
stageForL2?: boolean
suppressEvolvedEvent?: boolean
```

`1130–1143` 还允许调用者提供的状态覆盖实际发布计算结果。

这导致仓库层无法独立证明某次激活拥有完整证据。

更严重的是，`R/genome-repo.ts:1138` 明确对 `origin === "manual"` 豁免高等级暂存规则。手工编辑 Tier 4 元策略可以由一次资产保存直接生效。

**修复目标：删除所有来源豁免以及外部传入的发布结果字段。**

---

## 1.5 P0-04/P0-05：评测错误分类修复，实际能力验证仍然不足

### 已修复

`R/evaluator.ts:487–499,518–599` 已区分：

- 空评测库。
- 主动中止。
- 部分执行。
- 基础设施错误。
- 正常完成的评测。

`R/evolution-engine.ts:704–716` 汇总四组评测报告中的中止与基础设施错误。

当前版本已经解决第一轮提出的“全部评测异常仍得到有效通过率”这一具体问题。

### 新暴露的缺陷

#### 1. 评测计划没有被冻结

`R/evaluator.ts:473–485` 每次独立查询胶囊，使用 `.limit(maxCapsules)`，没有稳定顺序和计划编号。

`R/evolution-engine.ts:656–693` 并发启动四次调用。

如果胶囊在四次查询之间发生新增、更新或分桶变更，父代与候选可能面对不同任务。

#### 2. Rubric 评测没有执行真实任务

`R/evaluator.ts:316–352`：

- 手工拼接系统提示词。
- 注入部分技能正文。
- 固定使用 `memory` helper。
- 工具集合为空。
- `toolChoice: "none"`。
- 单次文本请求。

`409–430` 的评审同样是独立单轮文本请求。

这套评测无法证明：

- Coding Agent 能正确选择工具。
- 新技能可被真实加载。
- Hook 能正确运行。
- 跨轮次上下文保持稳定。
- 修改后的工作区符合任务要求。
- Task 或 Mission 的恢复路径能够正确闭合。

`385–390` 在没有明确 Rubric 时还允许非空文本作为成功依据。

#### 3. 命令 Oracle 没有绑定工作区

`R/evaluator.ts:109–121` 创建临时目录并通过 `Process.runHost` 执行字符串命令。

没有恢复源任务工作区，没有加载候选产物，也没有接入现有操作系统 Sandbox 的完整隔离合同。

#### 4. 微工具评测只覆盖局部契约

`R/evaluator.ts:191–225` 已创建真实 Session、工具对象和执行权限上下文，这是可以复用的实现。

但工具执行面固定为一组手工定义的工具，`228–244` 的成功条件也可以为空。

`258–265` 将所有执行异常归类为基础设施错误，可能把候选代码自身的执行失败错误地统计为基础设施故障。

#### 5. 临时评测树与生产树共享缓存

`R/evaluator.ts:503–510` 将临时树注册进正式 `GenomeTreeCache`。

`R/tree-cache.ts:227–244,250–276` 使用有限数量缓存，缓存淘汰后需要从 Git 重新读取。

临时候选没有与缓存身份对应的真实 Git 对象，淘汰后可能无法恢复。同毫秒候选标签重复也有碰撞风险。

---

## 1.6 P0-06：熔断目标有效性改善，健康事实仍然不可靠

### 已修复

`R/genome-repo.ts:1800–1812` 健康运行只增加验证次数，保留此前恢复目标。

`1216–1229,1495–1506` 在下一次激活时，根据上一版本的验证情况推进最近已知良好版本（Last Known Good，LKG）。

`1833–1843` 当恢复对象不可读时允许恢复至 factory。

### 剩余缺陷

**第一，去重只存在于进程内。**

`R/genome-repo.ts:123–124,1789–1799`：

```ts
const MAX_RECORDED_HEALTH_OCCURRENCES = 512
const recordedHealthOccurrences = new Set<string>()
```

重启、其他 Gateway 进程以及缓存淘汰后均无法保证幂等。

该集合的更新还发生在数据库事务中，但集合本身不参与 SQLite 回滚。事务失败可能遗留错误的已处理标记。

**第二，提交身份不能区分同一版本的不同激活轮次。**

```text
A 第一次激活 → B → A 第二次激活
```

第一次 A 的迟到健康结果仍可能被第二次 A 接收。

**第三，普通模型步骤返回被计为健康。**

`S/session/loop.ts:1942–1969` 在 `processTurn()` 返回后记录成功。

`1989–1997` 表明步骤结束后仍可能继续、重新开始或进入其他流程。

一次步骤返回不能证明部署完成了真实健康运行。

**第四，失败归因依赖错误字符串。**

`S/session/loop.ts:1972–1983`：

```ts
/genome|skill|hook|micro-tool|prompt|tool-registry/i
```

`R/genome-repo.ts:1965–1984` 又将同一个结果同时写入 Global 和 Project。

项目 Skill 的错误可能推动 Global 熔断。包含 `prompt` 的上下文错误也可能被误归因于 Genome。

**第五，熔断仍可能失去第二层恢复目标。**

`R/genome-repo.ts:1833` 仅在活动提交与 LKG 不同时触发恢复。

`1885–1892` 恢复后将验证次数直接设为 1。没有重新证明恢复后的实际环境仍然健康。

**第六，熔断事件缺少真实风险证据。**

`R/genome-repo.ts:1931–1950` 固定使用 Tier 1 和空 `changedAssets`。

这会直接影响用户理解一次自动回滚究竟撤销了哪些行为。

---

## 1.7 P0-07：预算尚未形成可恢复的逐调用账本

### 已修复

慢回路的读取搜索树和轨迹物化现已进入 `try` 保护范围。

证据为 `R/evolution-engine.ts:458–479,899–918`。

### 剩余缺陷

| 问题 | 证据 |
|---|---|
| 慢回路固定预留 0.08 美元 | `R/evolution-engine.ts:36,418–425` |
| 快回路固定预留 0.05 美元 | `R/skill-crystallizer.ts:30,261–269` |
| 剪枝可在预算预留之前执行 | `R/evolution-engine.ts:406–425` |
| 剪枝回归提前返回，未结算实际开销 | `R/evolution-engine.ts:251–281` |
| 成功剪枝使用 `reservedUsd: 0` 结算 | `R/evolution-engine.ts:326–332` |
| 零预算被解释为不限制 | `R/genome-repo.ts:2119` |
| 跨日按结算日重置聚合值 | `R/genome-repo.ts:2110–2131,2166–2180` |
| 相同金额可重复结算 | `R/genome-repo.ts:2156–2187` |
| 费用按 Session 集合求和 | `R/genome-repo.ts:2144–2153` |
| 未检查 `billing_status` | `S/usage/usage.sql.ts:13–14,30–32` |
| 使用 `Math.max` 合并两组费用估计 | `R/evolution-engine.ts:856–862,907–912` |

当前预算结构无法精确回答某次模型调用属于哪个操作、哪次重试、哪一个评测样本，以及该笔费用是否已经结算。

需要重点复用的现有能力是 `S/usage/index.ts:11–46`：

```ts
Database.transaction((db) => {
  db.insert(ProviderUsageEventTable).values(...).run()
  input.onRecorded?.(id)
})
```

这里已经具备将 Provider 真实使用事件与演化预留在同一事务关联的基础。

---

## 1.8 P0-08：v16 标准迁移正确，提前升级的开发库仍然失败

### 实际代码

- `S/storage/ddl.ts:4832–4850` 排除增量列及增量表。
- `S/storage/ddl.ts:4914–4933` 分离 v15 和 v16 结构。
- `S/storage/migrations/index.ts:89–96` 注册两个版本。
- `S/storage/schema.ts:107–113,210–215,313–318` 注册六张 RSI 表。

v16 使用：

```sql
ALTER TABLE "rsi_genome_generation"
ADD COLUMN "version_notes" text NOT NULL DEFAULT '';
```

### 本轮内存 SQLite 实验

| 输入数据库 | 当前 HEAD 实际结果 |
|---|---|
| 空库 | 初始化至 v16，重新打开成功 |
| 标准 v14 | 升级成功 |
| 标准 v15 | 升级成功，已有代际记录保留 |
| v15，提前创建 `version_notes` | 升级失败，事务回滚至 v15 |
| v15，提前创建审计表 | 升级成功 |
| v15，提前创建列和审计表 | 升级失败，事务回滚至 v15 |
| 标准 v16 | 重新验证成功 |

失败信息：

```text
Database migration from 15 to 16 failed and was rolled back:
duplicate column name: version_notes
```

当前证据证明这两种数据库形态可以触发错误。尚未确认用户机器上存在这些数据库。

### 关键实现结论

不能在普通 v17 `migrate()` 中解决该问题，因为旧库会先在 v16 失败。

`S/storage/schema-migration.ts:24–27,358–370` 已提供正确的版本化修复机制：

```ts
prepare: {
  beforeVersion: 16,
  run(sqlite, context) { ... }
}
```

本轮已经在内存中实测该机制，具体方案见第二部分。

---

## 1.9 P0-09：气泡回滚已有 CAS，其他控制面尚未收敛

### 已修复

- `S/server/routes/rsi.ts:34–47` 优先解析显式 `projectID`。
- `R/gateway-daemon.ts:63–75,344–350,371–397` 在目标项目上下文执行。
- `O/components/RsiEvolutionBubbleHost.tsx:94–105` 回滚使用事件项目及当前提交作为预期值。
- `O/services/rsi-genome.ts:145–190` 已支持项目身份和预期提交参数。
- `O/components/settings/RsiGenomePanel.tsx:375–384` 手动切换作用域时使旧请求序号失效。

### 仍然存在的路径

| 入口 | 问题 |
|---|---|
| 气泡批准 | `RsiEvolutionBubbleHost.tsx:127–135` 未传部署基线 |
| 气泡项目缺失 | `94–97,127–129` 仍使用当前活动目录 |
| 面板暂存晋升 | `RsiGenomePanel.tsx:818–824,1203–1209` 未传 CAS |
| 面板 factory/LKG 回滚 | `973–1001` 未传 CAS |
| 面板历史回滚 | `1234–1240` 使用点击时活动目录 |
| 资产读取之后保存 | `547–570,1457–1462` 读取结果与保存时项目目录可能发生变化 |
| 服务端输入 | `R/types.ts:525–543` 的预期提交仍为可选字段 |
| 内部项目解析 | `R/gateway-daemon.ts:49–55,68–74` 未注册身份仍可构造目录为空的项目解析结果 |
| 设置与资产同时修改 | `R/gateway-daemon.ts:454–490` 分两次提交，可能留下部分成功 |

还存在提交编号检查无法解决的 A→B→A 问题，后续必须增加单调递增部署修订号。

---

## 1.10 P0-10：先前策略检查已经引入，实际联合策略仍然错误

### 已修复

`R/genome-repo.ts:381–405` 验证候选策略合法性，并从 `beforeTree` 取得本次编辑预算。

`780–786` 新创建的 Project seed 不再写入默认 `meta/policy.json`。

### 仍然存在三个根因

1. `beforeTree` 可能是搜索父代，不是当前生产部署。
2. Project 没有本地策略文件时，Smoke Boot 使用 `DEFAULT_META_POLICY`，没有编译 Global 生效策略。
3. `R/overlay-resolver.ts:227–237` 取得完整策略文件后直接解析，`R/types.ts:102–113` 的默认值会覆盖缺失字段。

例如：

```json
// Global
{
  "schema_version": 1,
  "max_changed_assets_per_cycle": 2,
  "max_net_byte_growth": 4096
}
```

```json
// Project
{
  "schema_version": 1,
  "skill_prune_unused_days": 14
}
```

当前完整文件解析会让 Project 的修改上限重新采用默认值 8 和 32,768。

`R/genome-repo.ts:428–433` 还明确豁免手工和剪枝来源，`R/evolution-engine.ts:620–626` 对部署差异检查使用预算绕过。

这是元策略递归演化必须优先消除的权限问题。

---

## 1.11 审计脱敏修复有效，但审计不是完整操作账本

`R/audit-log.ts:21–45` 对凭据相关字段做递归脱敏，`36` 已将普通 `token` 限制为精确键名匹配。

`T/rsi/gateway-rsi-genome.test.ts:1842–1845` 验证 `tokenDeltaPct === 3.5`，这项修复成立。

仍然存在：

- `R/audit-log.ts:102–106` 将缺失费用记为零，无法区分真实零费用与费用未知。
- `R/genome-repo.ts:1269–1293` 代际提交审计通常没有绑定实际操作费用。
- `R/genome-repo.ts:1312–1332` 演化事件直接使用版本标题和说明，没有复用审计公开投影。
- `R/genome-repo.ts:323–336,587–592` 全局资产检查没有覆盖 `genome.json` 元数据。
- `R/trace-fs.ts:138–173` Global 轨迹视图从多个项目读取 Session。
- `R/evolution-engine.ts:946–958` 提议输入继续使用这些原始消息投影。
- `R/audit-log.ts:139–171` 日志只有数量限制，没有稳定游标。

必须同时解决审计完整性、数据来源授权、成本关联和事件恢复。

---

## 1.12 第二轮新增的系统性发现

### A. 快回路的观察与执行依然可能永久脱节

`S/memory/cross-session-coordinator.ts:125–155`：

1. 获取最近三个根 Session。
2. 判断 idle 或 terminal。
3. 调用 `observeSettledSession`。
4. 判断是否存在已克服摩擦。
5. 调用结晶。

`R/friction-collector.ts:500–508` 在第 3 步已经提交观察游标。

如果随后结晶因预算、Provider、进程停止等原因失败，下一次观察可能已经没有新事件。

`R/skill-crystallizer.ts:228–243` 又使用整个 Session 是否已经参与结晶进行判断，同一个长期 Session 后续产生的新经验可能被忽略。

### B. 观察游标仍有部分重叠竞态

`R/friction-collector.ts:247–276,373–379` 先读取并计算，再进入写事务校验。

```text
观察者 A 从 100 计算至 110
观察者 B 从 100 计算至 120
A 提交 101..110
B 发现 110 小于 120，仍可提交原始 101..120
```

当前检查只能识别完全覆盖。

### C. Skill 生命周期与实际加载状态不一致

`R/skill-crystallizer.ts:447–491` 先将 Skill 提交为活动 Genome，再将遥测生命周期写为 `experimental`。

`705–728` 的 `activate` 只修改遥测状态。

`R/overlay-resolver.ts:298–351` 实际技能发现由 Git 内容决定。

因此“已启用”“实验中”和“归档”等状态无法独立证明真实运行行为。

### D. 跨项目泛化判定仍然可以被无关项目满足

`R/skill-crystallizer.ts:658–675` 允许：

- 一个项目拥有当前技能。
- 其他项目存在任意摩擦事件。
- 当前技能调用达到额外次数。

随后进入 `candidate_global`。

此外同名技能的跨项目统计没有验证内容相同、调用版本相同及验收成功。

### E. Session Pin 尚未覆盖完整执行身份

`S/orchestrator/agent.ts:517–524` 使用：

```ts
sessionID: task.session_id ?? agentSession.id
```

实际执行 `888–890` 使用：

```ts
sessionID: agentSession.id
```

`R/session-pin.ts:118–171` 已经具备事务化持久 Pin，但是上面两处调用可能分别取得不同 Session 的 Pin。

`S/session/system.ts:268–279` 使用 `model.api.id`，`S/session/loop.ts:1936–1941` 使用 `model.id`。模型别名与实际请求模型不一致时，模型家族判定缺少唯一规范。

`R/overlay-resolver.ts:192` 始终读取当前编译的 Factory 资产。历史 `factoryRevision` 只是记录，没有保证能够恢复旧内容。

### F. 当前代码中的 WorkspaceSnapshot 不是文件内容快照接口

全仓搜索发现 `S/workspace/lifecycle.ts:21–28` 的 `WorkspaceSnapshot` 是：

```ts
{
  id,
  projectID,
  branch,
  config
}
```

文件内容快照的真实能力在：

- `S/snapshot/index.ts:64–108` 的 `Snapshot.trackRequired()`。
- `136–158` 的 `Snapshot.patch()`。
- `169–188` 的恢复接口。
- `S/session/processor.ts:1028–1059` 的步骤前后快照。

第二轮设计必须基于这些真实能力建立可复现的工作区物化接口。

---

# 第二部分　可直接实施的系统架构

## 2.1 单一发布权威 `RsiPublicationAuthority`

### 2.1.1 唯一事实来源

| 事实 | 唯一权威来源 |
|---|---|
| 不可变资产内容 | Genome Git 对象 |
| 当前部署 | `rsi_genome_pointer.active_id` |
| 历史激活 | `rsi_activation` |
| 候选及其来源 | `rsi_genome_generation` |
| 操作、审批、取消 | `rsi_operation` |
| 评测证据 | `rsi_evaluation_plan`、`rsi_plan_member`、`rsi_capsule_run` |
| Provider 实际消费 | `provider_usage_event` |
| 演化费用归属 | `rsi_budget_reservation`、`rsi_usage_link` |
| 健康结果 | `rsi_runtime_health_event` |
| Skill 加载事实 | `rsi_skill_usage_event` |
| 面板和气泡 | `rsi_audit_log` 与其持久事件顺序 |
| 搜索前沿与精英档案 | 从可比较评测事实计算的派生投影 |

### 2.1.2 发布调用链

```text
用户、Daemon、结晶器、剪枝器、健康处理器
                   │
                   ▼
             RsiOperationStore
                   │
                   ▼
       RsiPublicationAuthority.prepare
                   │
         冻结 GenerationBasis
                   │
                   ▼
           EffectiveGenome.compile
                   │
                   ▼
      RsiEvaluator + 独立 Critic
                   │
                   ▼
       RsiPublicationAuthority.decide
                   │
                   ▼
       ControlLease + SQLite 事务
                   │
          ┌────────┼────────┐
          ▼        ▼        ▼
       代际事实   激活事实   审计事件
```

生产调用者只提交意图、来源和拟议编辑。发布服务负责计算风险、判定、审批和持久化。

### 2.1.3 TypeScript 核心接口

拟议新增 `R/publication-authority.ts`、`R/generation-basis.ts`。

```ts
type GenomeRef = "factory" | string

type ScopeRef =
  | { scope: "global"; projectID: null }
  | { scope: "project"; projectID: string }

interface DeploymentRef {
  scopeKey: string
  activationID: string
  commitSha: GenomeRef
  revision: number
}

interface GenerationBasis {
  scope: ScopeRef
  operationID: string
  correlationID: string

  searchParent: GenomeRef
  deploymentBase: DeploymentRef
  gitParent: GenomeRef | null

  globalBase: DeploymentRef
  projectBase: DeploymentRef | null

  factoryRevision: string
  modelFamily: string
  modelID: string
  apiModelID: string
  configRevision: string
  operatorPolicyRevision: number

  candidateTreeOID: string

  searchChangedAssets: readonly RsiChangedAssetRecord[]
  effectiveChangedAssets: readonly RsiChangedAssetRecord[]

  effectiveTier: RsiTier
  effectiveModules: readonly RsiAssetKind[]

  logicalAssetCount: number
  netBytesDelta: number
}

interface GenomeEdit {
  path: string
  content: string | null
}

type PublicationIntent =
  | {
      kind: "propose"
      origin: "slow_evolve" | "fast_compile" |
              "ablation_prune" | "manual"
      edits: readonly GenomeEdit[]
      searchParent: GenomeRef
      evidenceRefs: readonly string[]
      maxTier: RsiTier
      targetModules: readonly RsiAssetKind[]
    }
  | {
      kind: "promote_skill"
      source: DeploymentRef
      skillName: string
      bundleOID: string
    }
  | {
      kind: "approve"
      stagedOperationID: string
      candidateCommit: string
    }
  | {
      kind: "rollback"
      targetActivationID: string | "factory" | "last_known_good"
      reason: string
    }
  | {
      kind: "revert"
      revertedActivationID: string
      reason: string
    }
  | {
      kind: "circuit_break"
      failedActivationID: string
      healthOccurrenceIDs: readonly string[]
    }

interface PublicationRequest {
  intent: PublicationIntent
  scope: ScopeRef
  expected: DeploymentRef
  idempotencyKey: string
  correlationID: string
}

interface PublicationDecision {
  operationID: string
  state: "activated" | "staged" | "rejected" |
         "conflict" | "cancelled" | "failed"
  reasonCode: string
  candidateCommit: string | null
  activationID: string | null
  auditID: string
  eventSeq: number
}
```

发布模块不接受 `criticVerdict`、`passRate` 等调用方自报证据。`decide()` 按操作编号读取持久结果并验证所属身份。

### 2.1.4 搜索、部署、Git 父代的精确定义

令：

- `A` 为当前部署覆盖树。
- `B` 为搜索父代覆盖树。
- `C` 为在 B 上应用提案后的候选。
- `E(X)` 为基于完整冻结上下文编译后的有效行为。

```text
searchChangedAssets     = diff(B, C)
deploymentChangedAssets = diff(A, C)
effectiveChangedAssets  = diff(E(A), E(C))
```

实施规则：

1. 搜索父代可以提供创意和候选内容。
2. Git 物理父代固定为 A。A 为 factory 时创建无父提交。
3. B 单独写入发布来源证据。
4. 评测双方固定为 `E(A)` 和 `E(C)`。
5. 版本说明和用户展示以部署差异为准。
6. 编辑预算同时核验物理部署差异与有效行为差异。
7. `targetModules` 覆盖完整部署差异及受影响的有效模块。
8. 风险取新旧行为的最大风险。
9. 涉及工具组合文件时，按完整逻辑资产计算。
10. 正式 Git 对象必须与送评候选的资产树一致，`genome.json` 由权威层最终生成。

```ts
effectiveTier = max(
  ...changed.map(asset => max(
    classifyBefore(asset),
    classifyAfter(asset),
    dependencyImpact(asset),
  ))
)
```

### 2.1.5 状态转换

| 当前状态 | 条件 | 新状态 | 原子写入 |
|---|---|---|---|
| `queued` | 获得操作租约 | `running` | 租约、尝试号、操作阶段 |
| `running` | 结构错误、策略越界 | `rejected` | 原因和审计 |
| `running` | 评测故障、执行超时 | `failed` | 诊断、费用结算状态 |
| `running` | 操作员取消 | `cancelling` | 取消请求及时间 |
| `cancelling` | 有未确认消费 | `reconciling` | 保留未决预留 |
| `cancelling` | 消费全部结清 | `cancelled` | 终态审计 |
| `running` | 评测和 Critic 合格，需人工批准 | `staged` | 候选、审批依据、审计 |
| `running` | 证据合格且当前自动化级别授权 | `activated` | 代际、激活、部署指针、审计 |
| `staged` | 当前基线或策略变化 | `superseded` | 失效原因 |
| `staged` | 有效 L2 审批 | `promoted` | 审批记录及关联激活操作 |
| `running` | 部署身份改变 | `conflict` | 预期与实际身份 |
| `running` | 有效恢复操作 | `activated` | 新激活身份及恢复审计 |

`staged` 只允许用于具备完整合格评测的候选。

没有评测库、评测不完整、Critic 不确定等情况返回明确错误。用户可以查看草案和重新发起评测，审批不能填补缺失的机器证据。

### 2.1.6 权威发布事务

当前 `R/genome-repo.ts:651–705` 的租约机制可以保留，迁移至发布权威内部。

```ts
Database.immediateTransaction(db => {
  assertControlLeaseInTransaction(db, operationFence)
  assertControlLeaseInTransaction(db, publicationFence)

  const current = readCurrentDeployment(db, scope)

  assertSameActivation(current, basis.deploymentBase)
  assertSameRevision(current, basis.deploymentBase.revision)
  assertSameDependencies(db, basis)

  assertOperationRunning(db, operationID)
  assertEvaluationEvidence(db, operationID)
  assertBudgetSettled(db, operationID)

  supersedeAffectedApprovals(db, scope)
  appendGeneration(db, candidate)
  appendActivation(db, activation)
  advancePointer(db, activation)
  appendAuditAndEvent(db, decision)

  releaseControlLeaseInTransaction(db, publicationFence)
})
```

长时间评测期间只持有操作租约。发布租约只覆盖最终 Git 可读性确认及 SQLite 发布。

Git 提交创建和 SQLite 事务无法组成同一个物理事务。采用以下顺序：

1. 创建不可变候选 Git 对象。
2. 建立唯一候选引用并验证可读。
3. SQLite 提交有效部署。
4. 事务完成后发送通知。
5. 恢复作业依据数据库引用回收孤立候选。

没有数据库激活事实的 Git 对象不会进入生产解析。

### 2.1.7 控制面接口

保留当前双入口 `/global/rsi`、`/gateway/rsi`，继续使用同一个 `createRsiRoutes`。

现状入口为 `S/server/routes/global.ts:2047`、`S/server/routes/gateway.ts:269`。

拟议统一应用程序编程接口（Application Programming Interface，API）：

| 方法 | 路径 | 成功状态 | 语义 |
|---|---|---:|---|
| POST | `/evolve` | 202 | 创建演化、结晶或剪枝操作 |
| POST | `/assets/edit` | 202 | 手工资产候选 |
| POST | `/skills/action` | 202 | 修改、归档或跨项目晋升 |
| POST | `/promote` | 200 | 审批合格的暂存操作 |
| POST | `/rollback` | 200 | 将部署切换到有效历史激活 |
| POST | `/revert` | 202 | 创建撤销指定历史变化的新候选 |
| PATCH | `/policy` | 200 | 仅修改操作员策略 |
| GET | `/operations/:id` | 200 | 操作、证据、费用及终态 |
| POST | `/operations/:id/cancel` | 202 | 持久化取消请求 |
| GET | `/events` | 200 | 持久事件恢复 |
| GET | `/logs` | 200 | 游标审计查询 |

所有修改型请求要求：

```json
{
  "scope": "project",
  "projectID": "project-identity",
  "expected": {
    "activationID": "activation-identity",
    "commitSha": "deployment-commit",
    "revision": 42
  },
  "idempotencyKey": "request-identity"
}
```

Global 请求要求 `projectID: null`。目录仅用于首次查找项目身份，正式修改命令不能依赖活动目录。

### 2.1.8 HTTP 错误契约

超文本传输协议（Hypertext Transfer Protocol，HTTP）统一错误结构：

```ts
interface RsiDomainError {
  error: {
    code: string
    message: string
    operationID?: string
    correlationID: string
    scopeKey?: string
    expected?: DeploymentRef
    actual?: DeploymentRef
    retryable: boolean
  }
}
```

| HTTP | 错误码 |
|---:|---|
| 400 | `invalid_request`、`project_identity_required` |
| 403 | `operator_policy_denied`、`factory_mode_locked` |
| 404 | `project_not_found`、`generation_not_found`、`operation_not_found` |
| 409 | `genome_conflict`、`staged_superseded`、`generation_not_head`、`idempotency_conflict`、`lease_busy` |
| 410 | `event_cursor_expired` |
| 422 | `invalid_genome`、`cross_module_invariant_failed`、`tier_exceeded`、`module_scope_exceeded`、`generation_not_promotable`、`generation_never_activated`、`evaluation_incomplete`、`invalid_oracle` |
| 428 | `deployment_precondition_required` |
| 429 | `genome_budget_exhausted`、`operation_cost_cap_exceeded` |
| 503 | `genome_corrupt`、`sandbox_unavailable`、`pricing_unavailable`、`provider_unavailable` |

异步操作一旦返回 202，后续失败写入操作终态并携带相同领域错误码。禁止将执行失败转换为 `ok: true` 或降级为正常 noop。

### 2.1.9 必须删除的旧实现

- `R/genome-repo.ts:1010–1033` 发布控制参数。
- `R/genome-repo.ts:1130–1143` 调用者状态覆盖及手工豁免。
- `R/genome-repo.ts:1360–1750` 中独立晋升、回滚的决策实现。
- `R/genome-repo.ts:1833–1924` 中绕过发布权威的独立熔断写指针实现。
- `R/evolution-engine.ts:805–840` 调用者发布判定。
- `R/skill-crystallizer.ts:395–409,447–464,731–748,793–808` 直接激活。
- `R/gateway-daemon.ts:443–511` 设置与资产混合修改。
- `R/index.ts:17` 对内部可变仓库接口的无差别公开导出。

保留 Git 对象读写、解析、差异生成等基础能力。

---

## 2.2 真实多步 Harness Replay Evaluator 与持续演进的 Eval Bank

### 2.2.1 设计目标

评测必须回答：

> 在相同任务、相同初始工作区、相同模型、相同权限、相同预算和相同验收器下，候选版本能否比当前生产版本更可靠或更经济地完成任务？

当前 `R/evaluator.ts` 的单轮文本路径无法回答该问题。

### 2.2.2 可复用的现有运行时

| 能力 | 实际实现 |
|---|---|
| 创建真实 Session | `S/session/index.ts:472–542` |
| 提交真实用户轮次 | `S/session/harness-driver.ts:96–113,163–210` |
| 运行实际 Session 循环 | `S/session/loop.ts:1318–1342,1933–1987` |
| 流式模型调用 | `S/session/llm.ts:159–173` |
| 实际模型请求准备和启动 | `S/session/processor.ts:1696–1740` |
| 工具执行权限 | `S/permission/authority.ts:1208` |
| 实际工具调用权限路径 | `S/tool/surface-resolver.ts:1106` |
| 操作系统隔离 | `S/sandbox/index.ts:682–752,1010–1043` |
| 文件内容快照 | `S/snapshot/index.ts:73–108` |
| 工作区步骤变化 | `S/session/processor.ts:1028–1059` |
| 已完成工具结果 | `S/session/index.ts:3156–3199` |
| Provider 用量 | `S/usage/index.ts:11–46` |
| 正式微工具执行 | `R/micro-tool-provider.ts:75–106` |

现有 `LLM.stream()` 内部本身调用 `prepare().start()`。真实 Session 处理器也使用同一个流式实现，保留其请求准备和实际启动之间的容量及取消检查。

### 2.2.3 工作区冻结

拟议新增 `S/snapshot/materialize.ts`。

```ts
interface FrozenWorkspace {
  projectID: string
  snapshotTreeOID: string
  sourceOccurrenceID: string
  capturedAt: number
  runtimeProfileID: string
  dependencyLockRefs: readonly string[]
  artifactRefs: readonly string[]
}

interface ReplayWorkspace {
  runID: string
  root: string
  snapshot: FrozenWorkspace
  dispose(): Promise<void>
}

interface WorkspaceMaterializer {
  captureRequired(): Promise<FrozenWorkspace>

  materialize(
    frozen: FrozenWorkspace,
    runID: string,
    signal: AbortSignal,
  ): Promise<ReplayWorkspace>
}
```

实施方式：

1. 在真实任务第一次相关工作区修改之前记录不可变快照。
2. 复用 `Snapshot.trackRequired()` 和 Git 快照对象存储。
3. 对评测计划使用的快照建立持久引用，避免计划运行期间被回收。
4. 从同一冻结对象物化两个独立目录。
5. 为两个目录分别创建独立项目运行上下文及评测 Session。
6. 原始项目目录禁止作为评测写入目录。
7. 验收器文件和预期结果由 Kernel 单独持有。
8. 结束后记录最终差异、产物及验证回执，清理运行实例。

`Snapshot.restore()` 当前操作的是实际项目工作树，不能直接用于生产仓库回放。

源任务缺少可恢复的依赖、工具版本或必要文件时，返回 `workspace_unreproducible`，该胶囊进入待修复状态。

### 2.2.4 Sandbox 与权限边界

`S/sandbox/index.ts:529–534` 表明 Windows 原生 Restricted Token 不具备完整的工作区写入和网络隔离。

`948–963` 已支持在严格隔离不可用时失败。

因此回放要求：

```ts
interface ReplayIsolation {
  mode: "workspace-write"
  requireKernelIsolation: true
  allowNetwork: false
  workspaceRoot: string
  extraWritablePaths: readonly []
}
```

运行前检查：

```ts
const report = Sandbox.describeEnforcement(policy)
```

要求实际执行环境满足工作区写隔离、网络隔离及敏感路径约束。

还需注意 `S/sandbox/index.ts:623–648` 当前 Linux Bubblewrap 配置会只读绑定主机根目录。只读并不等于不可见。评测使用专用隔离运行环境，限制文件读取范围，使原项目、凭据目录、评测答案、其他项目和宿主数据目录不可见。

Provider 请求由受信任的模型调用层完成，候选工具执行环境不获得 Provider 凭据。

真实运行环境无法满足条件时，返回 `sandbox_unavailable`。此时不允许将评测结果用于发布。

### 2.2.5 胶囊的精确定义

```ts
interface CapsuleRevision {
  id: string
  familyID: string
  revision: number

  sourceOccurrenceIDs: readonly string[]
  sourceEvidenceRefs: readonly string[]

  scopeKey: string
  bucket: "hot" | "anchor_holdout" |
          "ood_holdout" | "meta_holdout"

  workspace: FrozenWorkspace
  modelFamily: string
  agentID: string

  turns: readonly RecordedTurn[]
  verifier: VerifierSpec

  state: "draft" | "eligible" |
         "quarantined" | "retired"
  expiresAt: number
}

type VerifierSpec =
  | {
      kind: "workspace"
      checkerID: string
      checkerRevision: string
      expectedArtifactRefs: readonly string[]
    }
  | {
      kind: "micro_tool"
      toolID: string
      cases: readonly {
        input: unknown
        expectedOutput: unknown
        expectedEffects: readonly string[]
      }[]
    }
  | {
      kind: "multi_turn_rubric"
      rubricID: string
      requiredEvidence: readonly string[]
      dimensions: readonly string[]
      minScore: number
    }
```

Oracle 必须存在可验证的明确成功条件。不能仅凭执行成功、产生非空文本或模型自述判定通过。

### 2.2.6 从真实摩擦生成非循环论证的胶囊

#### 类型一：可执行工作区验收

适用条件：

- 具备任务开始前的工作区快照。
- 具备明确验收命令或已经登记的正式检查器。
- 存在失败回执和最终成功回执。
- 成功与任务目标相关。

生成过程：

```text
真实任务输入
+ 修复前工作区快照
+ 独立的验收检查器
+ 原始失败回执
+ 最终成功回执
→ 冻结任务胶囊
```

例如用户要求修复一项数据迁移。胶囊提供原始数据库结构与任务输入，验收器验证升级后的真实数据、版本和外键完整性。

候选看不到历史解决方案或预期补丁。

#### 类型二：微工具契约

适用条件：

- 重复出现相同的结构化工具操作。
- 输入输出类型明确。
- 可直接验证具体输出或工作区效果。

生成时至少包含：

- 两个常规正向输入。
- 一个边界输入。
- 一个映射到明确领域错误的输入。
- 一个不同项目或参数组合的留出输入。

微工具的 JSON Schema、实际运行结果和权限语义都要校验。

单独的微工具契约只证明工具自身正确。候选投入生产仍需真实 Session 回放，验证模型是否能够在目标任务中自然使用工具。

#### 类型三：多轮 Rubric

适用于研究、写作、计划和难以完全程序化判断的任务。

评审输入必须包含：

- 真实用户要求及后续澄清。
- 候选实际工具结果和任务产物。
- 事实来源及可定位的证据。
- 已发生的任务纠正与最终状态。

评审模型使用冻结的独立 Judge 定义，盲化版本身份，逐项输出结构化结果：

```ts
interface RubricVerdict {
  dimensions: readonly {
    criterionID: string
    score: number
    evidenceRefs: readonly string[]
  }[]
  decision: "pass" | "fail" | "inconclusive"
}
```

无法检查的要点输出 `inconclusive`。这类结果不能形成完整发布证据。

### 2.2.7 真实多步回放执行过程

拟议 `R/replay-harness.ts`：

```ts
interface ReplayInput {
  runID: string
  planID: string
  capsule: CapsuleRevision
  genome: EffectiveGenome
  arm: "base" | "candidate"
  signal: AbortSignal
}

interface ReplayReceipt {
  runID: string
  executionSessionID: string
  finalWorkspaceTreeOID: string
  transcriptRef: string
  toolOutcomeRefs: readonly string[]
  verificationRef: string
  result: "pass" | "fail" | "infra" |
          "timeout" | "cancelled" | "budget"
}
```

执行顺序：

1. 从 `rsi_capsule_run` 获取已分配的运行编号。
2. 物化隔离工作区。
3. 创建真实且可审计的评测 Session。
4. 在创建事务中写入评测专用 Genome Pin。
5. 调用 `SessionHarnessDriver.open(sessionID)`。
6. 按真实任务轮次提交已获授权复用的用户输入。
7. 通过正常 `SessionPrompt`、工具目录、权限及流式模型链路运行。
8. 等待真实轮次结算。
9. 调用独立验收器。
10. 完成 Provider 费用关联。
11. 原子保存结果及证据引用。
12. 清理权限、工作区、实例和评测资源。

评测 Session 使用明确的执行用途标识，生产摩擦采集器和结晶器按该持久身份分类，避免评测任务反向污染生产经验。

禁止通过宿主状态机要求模型先执行某个工具。已授权的通用工具沿用正式角色工具面。

### 2.2.8 评测计划与反污染

创建一次 `EvaluationPlan`，同时冻结：

```ts
interface EvaluationPlan {
  id: string
  operationID: string
  basis: GenerationBasis

  baseTreeOID: string
  candidateTreeOID: string

  capsuleRevisionIDs: readonly string[]
  modelProviderID: string
  modelID: string
  apiModelID: string
  runtimeProfileID: string

  verifierRevision: string
  priceRevision: string
  randomizationSeed: string

  deadlineMs: number
  costCapMicroUsd: number
}
```

开发集与留出集按任务家族分配，而非按单个相似任务随机分配。

规则：

- 首次分配后，家族所属桶固定。
- 同一来源任务、相同验收目标和近重复变体属于同一个家族。
- 已公开给提议器的任务不能进入留出集。
- 全局泛化留出集按项目隔离。
- 元策略留出集独立于普通评测。
- Proposer 和 Crystallizer 只能取得开发证据。
- Critic 获得完整部署差异和汇总分数，不获得留出答案。
- Meta-Critic 不能修改自己的验收场景。

删除 `R/friction-collector.ts:582–593` 的热胶囊升为留出胶囊逻辑。

### 2.2.9 防抖动、超时、取消与成本状态机

| 项目 | 拟议初始值 |
|---|---:|
| 确定性胶囊资格验证 | 连续 3 次一致 |
| 普通模型回放重复次数 | 3 |
| 高风险及 Meta 任务重复次数 | 5 |
| 单次基础设施错误重试 | 1 次 |
| 每个普通回放最大模型步骤 | 20 |
| 每个长任务回放最大模型步骤 | 40 |
| 普通回放时限 | 180 秒 |
| 长任务回放时限 | 600 秒 |
| 同一计划最大并发运行数 | 2 |
| 单个 Gateway 最大并发演化计划 | 2 |

这些值进入 `KernelLimits` 与操作员配置面的统一约束，不散落于各调用函数中。

计划状态：

```text
sealed → running → draining
                      ├─ passed
                      ├─ regressed
                      ├─ insufficient
                      ├─ flaky
                      ├─ infra
                      ├─ timeout
                      ├─ cancelled
                      └─ budget
```

判定顺序：

1. 取消优先。
2. 超时和预算触顶明确记录。
3. 基础设施错误单独归类，只有同一物理条件下可重试的故障才允许重试。
4. 候选实际工具错误计为能力失败。
5. 所有计划成员均完成后才计算发布结论。
6. 主验收指标按完整任务家族统计，不能删除候选失败样本来改善分数。
7. 通过一次、失败一次的样本进入不稳定性核验。
8. 基线本身不稳定的胶囊进入隔离复核，当前计划返回 `flaky`。
9. 新计划重新冻结样本，保留原计划全部结果。

### 2.2.10 胶囊生命周期

| 状态转换 | 触发条件 |
|---|---|
| `draft → eligible` | 独立验收器、可重现工作区、授权来源及稳定性检查全部合格 |
| `eligible → quarantined` | 近 10 次基线校准中出现至少 2 次不一致，或验收器依赖失效 |
| `quarantined → eligible` | 修复后重新校准连续 5 次一致 |
| `eligible → retired` | 原接口正式退役、任务不再适用或来源授权被撤销 |
| `quarantined → retired` | 30 天内无法还原运行条件 |

开发胶囊默认 30 天复核一次，留出胶囊每 90 天复核一次。版本变化创建新修订，已参与发布判定的旧修订保留其历史身份。

---

## 2.3 `EffectiveGenome` 编译器与跨模块不变量

### 2.3.1 单次编译完整运行上下文

拟议新增 `R/effective-genome.ts`、`R/invariant-verifier.ts`。

```ts
interface GenomeCompilationInput {
  factoryRevision: string
  global: DeploymentRef
  project: DeploymentRef | null

  modelFamily: string
  providerID: string
  modelID: string
  apiModelID: string

  agentID: string
  configRevision: string

  candidate?: {
    scope: ScopeRef
    treeOID: string
    tree: ReadonlyMap<string, string>
  }
}

interface EffectiveGenome {
  identity: GenomeCompilationIdentity

  prompts: ReadonlyMap<string, ResolvedText>
  skills: ReadonlyMap<string, ResolvedSkillBundle>
  microTools: ReadonlyMap<string, ResolvedMicroTool>
  hooks: readonly ResolvedHook[]
  policy: GenomeMetaPolicy

  toolCatalog: ReadonlyMap<string, ToolContract>
  dependencies: readonly GenomeDependency[]
  diagnostics: readonly GenomeDiagnostic[]
}
```

`GenomeOverlayResolver` 当前各自解析 Prompt、Hook、Skill 和微工具，见 `R/overlay-resolver.ts:159–351`。

替换后只有编译器负责合并。Session、评测、Smoke Boot、设置面板、缓存和运行时工具面共享编译结果。

### 2.3.2 四层合并规则

```text
Factory
   ↓
Global
   ↓
Global ModelFamilySlice
   ↓
Project
```

| 资产类型 | 合并方式 |
|---|---|
| Prompt | 按规范路径完整替换，记录来源层 |
| Skill | 按名称完整替换整个 Bundle |
| 微工具 | JSON 声明与代码组成不可拆分的逻辑资产 |
| Hook | 按稳定 Hook 身份合并，同身份由高层替换 |
| Meta 文本 | 根据路径完整替换 |
| Meta 策略 | 按显式字段覆盖 |
| 模型家族覆盖 | 仅允许登记的资产类型与合法家族路径 |

当前 `R/overlay-resolver.ts:174–189` 还支持 Project 内的模型覆盖。`A/rsi-genome.md:25–33` 声明的是四层模型。

拟议收敛方式为将 Project 家族覆盖纳入 Project 层内部的显式条件记录，使用同一层解析函数。既有内容在版本化资产升级时转成规范地址，并保留原始 Git 提交历史。运行时只读取新规范。

### 2.3.3 元策略字段继承

`R/types.ts:102–113` 当前策略默认值应只在 Factory 初始化时应用一次。

```ts
const GenomePolicyPatchSchema =
  GenomeMetaPolicySchema
    .omit({ schema_version: true })
    .partial()
    .extend({ schema_version: z.literal(1) })
    .strict()
```

实现时各字段的 patch schema 必须显式移除原字段上的默认值行为，防止解析时补齐未提供字段。

```ts
function compilePolicy(
  factory: GenomeMetaPolicy,
  layers: readonly GenomePolicyPatch[],
): GenomeMetaPolicy {
  const merged = { ...factory }

  for (const layer of layers) {
    for (const key of explicitPolicyKeys(layer)) {
      assignPolicyField(merged, key, layer[key])
    }
  }

  return GenomeMetaPolicySchema.parse(merged)
}
```

规则：

- 缺失字段表示继承。
- 显式 `null` 只允许在编辑请求中表示删除覆盖。
- Git 持久化策略文件不保存 `null`。
- 不合法策略产生 `invalid_meta_policy`。
- 禁止通过解析异常重新采用默认策略。
- 候选策略在候选下一次正式激活后才影响之后的演化操作。

已有 Project seed 中的完整旧策略不能仅凭其内容等于默认值而自动删除。需要结合种子代际来源及后续显式操作证据确认。无法证明时保留原始有效行为并要求操作员决定继承方式。

### 2.3.4 Skill 与微工具的语义验证

根因已定位：

`S/skill/required-tools.ts:4–18` 使用 `reservedCoreToolIDs()`。

`S/agent/tool-pool-data.ts:376–378` 返回核心和可投影的默认宿主工具。

`S/tool/capability-inventory.ts:16–30` 则额外加入 Genome 微工具。

`R/genome-repo.ts:486–489` 使用当前 `Skill.Definition` 解析 Skill，因此候选中的新微工具无法自然参与同一候选 Skill 的依赖验证。

拟议拆分：

```ts
interface SkillToolValidationContext {
  availableTools: ReadonlyMap<string, ToolContract>
}

function validateSkillRequirements(
  definition: SkillDefinition,
  context: SkillToolValidationContext,
): readonly GenomeDiagnostic[]
```

统一验证顺序：

1. 解析核心工具目录。
2. 编译完整候选微工具。
3. 检查工具身份冲突。
4. 形成候选工具目录。
5. 解析完整 Skill 元数据。
6. 验证 `required_tools`。
7. 按目标角色验证实际可用工具。
8. 验证 Hook 所引用的有效工具。

必须修改 `SkillRequiredTools` 中固定核心目录的语义检查，将结构解析与依赖解析分开。

核心工具继续由 `ToolCapabilityInventory`、角色权限和现有工具注册机制确定。

### 2.3.5 Hook 不变量

`S/hooks/index.ts:53–58,171–174,753–756` 已有匹配器语法与执行逻辑。

将现有匹配器解析提取为唯一共享实现。

检查规则：

| 条件 | 错误 |
|---|---|
| 精确工具名不存在 | `hook_target_unresolved` |
| Glob 或正则表达式在声明的工具目录中无法匹配 | `hook_matcher_empty` |
| Hook 标识重复 | `duplicate_hook_identity` |
| 修改已存在阻塞 Hook | Tier 4 |
| 删除可执行 Hook | Tier 4 |
| 外部请求目标超出独立权限策略 | `hook_destination_denied` |
| 同一事件下存在不可满足的执行依赖 | `hook_dependency_conflict` |

Hook 的可变内容不得扩大 Kernel 已授权的执行能力。

### 2.3.6 Prefix 和 Token 膨胀保护

`R/genome-repo.ts:216–242` 当前估计整树 Token 差异。

更可靠的测量点已经存在：

- `S/session/llm.ts:341–352` 的请求预算估计。
- `S/session/llm.ts:403–439` 的最终工具和系统消息。
- `S/session/system.ts:191–209` 的实际前缀记录。

为每个目标 Agent、模型家族、任务模式测量：

```ts
interface PrefixMeasurement {
  systemTokens: number
  toolSchemaTokens: number
  skillCatalogTokens: number
  policyTokens: number
  totalPrefixTokens: number
  usableContextTokens: number
}
```

拟议上限：

- Tier 1–2 的实际前缀第 95 百分位增长不超过 3%。
- 单一 Agent 最大增长不超过 512 Token。
- 当前系统提示和工具声明不得突破模型可用上下文容量。
- 同一候选中，未经声明的重复指令块超过 128 Token 时返回 `duplicate_instruction_block`。
- 对结构化段落、规范化标题和指令作用域进行检测。
- 近似重复超过 85% 且长度超过 256 Token 时提交 Critic 复核。
- 刻意重复的安全约束由 Kernel 标明来源，不可由候选豁免。

运行成本测量使用最终模型请求，禁止以文件哈希变化代表优化效果。

### 2.3.7 跨模块事务与选择性回退

默认整个发布单元原子回退。

只有以下条件全部满足才允许创建选择性撤销：

1. 目标代际有效差异可完整恢复。
2. 被撤销资产的依赖闭包已计算。
3. 后续代际没有修改该闭包中的同一语义资产。
4. 三方合并能够确定唯一结果。
5. 新候选完成全套编译、评测、Critic 和当前策略审批。

例如：

```text
skill A → micro_tool B → hook C
```

若撤销 B 会使 A 或 C 无效，撤销必须覆盖完整依赖闭包，或返回 `revert_dependency_conflict`。

### 2.3.8 Session Pin 与 Factory 版本

拟议持久身份增加：

```ts
interface SessionGenomePin {
  globalActivationID: string
  globalCommit: GenomeRef

  projectID: string | null
  projectActivationID: string | null
  projectCommit: GenomeRef

  modelFamily: string
  modelID: string
  apiModelID: string

  factoryRevision: string
  configRevision: string
}
```

实施约束：

- Session 首次运行以持久化 Session 身份及项目身份创建 Pin。
- 子 Session 创建时显式继承父级部署身份。
- `Orchestrator` 构造前缀和实际 Session 循环使用相同执行 Session。
- `Session.fork` 继续采用 `S/session/index.ts:938–966` 中的真实控制事件复制路径。
- Factory 资产按应用版本保存为可验证、不可变的版本包。
- 历史 Factory 版本缺失返回 `factory_revision_unavailable`，不能静默加载当前版本。
- 显式 factory 模式作为受控恢复操作，禁止后台修改部署。

---

## 2.4 OCV2 v17：操作状态机、逐调用预算与持久健康

### 2.4.1 迁移不变量

当前 OCV2 是 OpenCorvus 第二代数据库基线纪元，以 SQLite `application_id = 0x4F435632` 标识，见 `A/02-data.md:111–117`。

不得改写 v1..v16。

这里存在一个容易遗漏的问题：

`S/storage/ddl.ts:4914–4925` 的 v15、v16 定义仍通过当前 Drizzle 表对象渲染。

如果直接修改 `R/rsi.sql.ts` 中已有表定义而继续用于历史渲染，历史迁移会随当前实现改变。

必须先将已交付 v15、v16 的物理表定义冻结为迁移专用描述，保持生成结构完全一致。新业务表通过当前 `ApplicationSchema` 注册。历史描述只参与迁移，不能成为运行时读取接口。

`S/storage/schema-migration.ts:220–263` 的注册表检查器只重放 `sql`，因此所有结构性修改进入版本化 SQL。数据整理及已知旧结构准备进入 `prepare/migrate`。

### 2.4.2 v15 开发库前置修复

拟议注册：

```ts
{
  version: 17,
  name: "RSI publication authority and durable accounting",
  prepare: {
    beforeVersion: 16,
    run: prepareRsiDevV15,
  },
  sql: RSI_AUTHORITY_V17_DDL,
  migrate: migrateRsiAuthorityV17,
}
```

前置修复过程：

1. 当前迁移器已经取得独占升级权并完成备份。
2. 读取 `PRAGMA table_info`、`sqlite_schema`、索引及外键定义。
3. 对照标准 v15 和已知的三类开发形态。
4. 标准 v15 保持原样。
5. 已存在 `version_notes` 时，先保存原始记录身份及列值。
6. 将该已知的提前创建列从 v15 物理结构移除。
7. 验证该表已恢复至标准 v15 结构。
8. 由不可变 v16 执行正式新增列。
9. v17 在同一事务内恢复原始 `version_notes`，核对行数和内容。
10. 校验完整审计表、索引、原有行及外键。

本轮内存实验使用的核心结构修复如下：

```sql
CREATE TEMP TABLE rsi_saved_notes AS
SELECT rowid AS original_rowid,
       scope_key,
       commit_sha,
       version_notes
FROM rsi_genome_generation;

ALTER TABLE rsi_genome_generation
DROP COLUMN version_notes;
```

v16 执行后：

```sql
UPDATE rsi_genome_generation AS g
SET version_notes = (
  SELECT s.version_notes
  FROM temp.rsi_saved_notes AS s
  WHERE s.scope_key = g.scope_key
    AND s.commit_sha = g.commit_sha
);
```

核对完成后清理临时表。

已存在审计表时，只有与正式 v16 等价的结构才允许继续。未知结构返回 `SCHEMA_MIGRATION_REQUIRED`。

不通过重新设置版本号跳过历史迁移。

### 2.4.3 v17 精确 SQLite DDL

以下数据定义语言（Data Definition Language，DDL）为本轮内存结构实验采用的拟议结构。时间采用 Unix 毫秒，金额采用整数微美元，1 美元等于 1,000,000 微美元。

整数金额避免 SQLite `REAL` 的二进制浮点近似误差，参见 [SQLite Floating Point Numbers](https://www.sqlite.org/floatingpoint.html)。

```sql
ALTER TABLE rsi_genome_pointer
RENAME TO rsi_pointer_v16;

CREATE TABLE rsi_operation (
  id TEXT PRIMARY KEY NOT NULL,
  scope_key TEXT NOT NULL,
  correlation_id TEXT NOT NULL,
  idem TEXT NOT NULL,
  kind TEXT NOT NULL,

  request TEXT NOT NULL CHECK(json_valid(request)),
  basis TEXT CHECK(basis IS NULL OR json_valid(basis)),

  state TEXT NOT NULL CHECK(state IN (
    'queued','running','cancelling','reconciling',
    'activated','staged','promoted','superseded',
    'rejected','cancelled','failed','conflict',
    'noop','done'
  )),

  phase TEXT NOT NULL,
  result TEXT CHECK(result IS NULL OR json_valid(result)),
  commit_sha TEXT,

  lease_id TEXT,
  attempt INTEGER NOT NULL DEFAULT 0 CHECK(attempt >= 0),
  due_ms INTEGER NOT NULL,
  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL,

  UNIQUE(scope_key, idem),
  UNIQUE(scope_key, id)
) STRICT;

CREATE UNIQUE INDEX rsi_pending
ON rsi_operation(scope_key)
WHERE state = 'staged';

CREATE INDEX rsi_ready
ON rsi_operation(state, due_ms, scope_key, id);

CREATE INDEX rsi_trace
ON rsi_operation(correlation_id, id);

CREATE TABLE rsi_activation (
  id TEXT PRIMARY KEY NOT NULL,
  scope_key TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  prior_id TEXT,
  recovery_id TEXT,

  UNIQUE(scope_key, id),

  FOREIGN KEY(scope_key, id)
    REFERENCES rsi_operation(scope_key, id),

  FOREIGN KEY(scope_key, prior_id)
    REFERENCES rsi_activation(scope_key, id),

  FOREIGN KEY(scope_key, recovery_id)
    REFERENCES rsi_activation(scope_key, id)
) STRICT;

CREATE INDEX rsi_history
ON rsi_activation(scope_key, commit_sha);

CREATE TABLE rsi_genome_pointer (
  scope_key TEXT PRIMARY KEY NOT NULL,

  project_id TEXT UNIQUE
    REFERENCES project(id) ON DELETE CASCADE,

  repo_path TEXT NOT NULL,
  active_id TEXT NOT NULL,
  rev INTEGER NOT NULL CHECK(rev >= 1),

  policy TEXT NOT NULL CHECK(json_valid(policy)),

  daily_micro INTEGER NOT NULL
    CHECK(daily_micro BETWEEN 0 AND 9007199254740991),

  CHECK(
    (project_id IS NULL AND scope_key = 'global')
    OR
    (project_id IS NOT NULL
     AND length(project_id) > 0
     AND scope_key = 'project:' || project_id)
  ),

  FOREIGN KEY(scope_key, active_id)
    REFERENCES rsi_activation(scope_key, id)
) STRICT;

CREATE TABLE rsi_budget_reservation (
  call_id TEXT PRIMARY KEY NOT NULL,

  op_id TEXT NOT NULL REFERENCES rsi_operation(id),
  step_key TEXT NOT NULL,
  attempt INTEGER NOT NULL CHECK(attempt > 0),

  day TEXT NOT NULL
    CHECK(length(day) = 10 AND day IS date(day)),

  cap_micro INTEGER NOT NULL
    CHECK(cap_micro BETWEEN 0 AND 9007199254740991),

  quote TEXT NOT NULL CHECK(json_valid(quote)),

  state TEXT NOT NULL CHECK(state IN (
    'opening','held','sent','uncertain',
    'settled','released'
  )),

  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL,

  UNIQUE(op_id, step_key, attempt)
) STRICT;

CREATE INDEX rsi_day
ON rsi_budget_reservation(day, op_id, state);

CREATE TABLE rsi_usage_link (
  usage_id TEXT PRIMARY KEY NOT NULL
    REFERENCES provider_usage_event(id),

  call_id TEXT NOT NULL UNIQUE
    REFERENCES rsi_budget_reservation(call_id),

  micro INTEGER
    CHECK(micro BETWEEN 0 AND 9007199254740991)
) STRICT;

CREATE TABLE rsi_runtime_health_event (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,

  activation_id TEXT NOT NULL,
  occurrence_id TEXT NOT NULL,
  scope_key TEXT NOT NULL,

  class TEXT NOT NULL CHECK(class IN (
    'verified','boot','resolve','contract','hook',
    'provider','sandbox','cancel','task',
    'unattributed','stale'
  )),

  evidence_ref TEXT NOT NULL,
  time_ms INTEGER NOT NULL,

  UNIQUE(activation_id, occurrence_id, scope_key),

  FOREIGN KEY(scope_key, activation_id)
    REFERENCES rsi_activation(scope_key, id)
) STRICT;

CREATE INDEX rsi_streak
ON rsi_runtime_health_event(activation_id, seq);

CREATE TABLE rsi_event (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,

  audit_id TEXT NOT NULL UNIQUE
    REFERENCES rsi_audit_log(id) ON DELETE CASCADE,

  op_id TEXT REFERENCES rsi_operation(id),

  kind TEXT NOT NULL CHECK(kind IN (
    'history','audit','stage','activate',
    'rollback','breaker','supersede'
  )),

  CHECK(op_id IS NOT NULL OR kind = 'history')
) STRICT;

CREATE INDEX rsi_event_op
ON rsi_event(op_id, seq);

CREATE INDEX rsi_audit_page
ON rsi_audit_log(scope_key, time_created, id);

INSERT INTO rsi_event(audit_id, kind)
SELECT id, 'history'
FROM rsi_audit_log
ORDER BY time_created, id;
```

`rsi_event` 仅保存持久事件顺序和关联关系，审计正文仍然只保存在 `rsi_audit_log`。

SQLite 的 `AUTOINCREMENT` 防止已提交的历史序号因行删除而重复使用，适用于持久事件游标。参见 [SQLite Autoincrement](https://www.sqlite.org/autoinc.html)。

### 2.4.4 v17 数据迁移合同

| 历史数据 | 迁移处理 |
|---|---|
| 活动提交 | 创建 `import` 操作、激活记录，指针指向该激活编号 |
| factory | 创建显式 factory 激活事实 |
| 历史 LKG | 验证可读性和独立历史证据后建立恢复关联 |
| 待审批代际 | 保留原提交，标记旧审批失效，重新评测后才能审批 |
| 旧日预算 | 使用十进制转换为微美元 |
| 当日已消费金额 | 创建 `opening` 期初记录，保留来源日期 |
| 尚未结算的聚合预留 | 创建 `uncertain` 导入记录，保守占用额度 |
| 历史费用未知 | 保留未知属性，不伪造 Provider 使用事件 |
| 历史审计 | 按 `(time_created,id)` 建立事件顺序 |
| 历史健康累计值 | 归档保留，不伪造执行轮次 |
| Pareto 列表 | 归档保留，重新计算可比较搜索档案 |

`rsi_pointer_v16` 是迁移归档，保留旧值供数据审计及后续恢复核验。运行时不读写该表。新指针是唯一部署来源。

`rsi_genome_generation.status` 从 v17 起仅保留候选提交时的历史判定。活动状态、暂存状态和恢复身份由激活记录及操作状态投影。后续版本可在无损重建时将历史字段命名明确为 `submission_status`。

### 2.4.5 逐调用费用合同

```ts
type MicroUSD = number

interface RsiCallQuote {
  providerID: string
  modelID: string
  apiModelID: string
  priceRevision: string

  maxInputTokens: number
  maxOutputTokens: number
  maxCacheReadTokens: number
  maxCacheWriteTokens: number

  maxMicroUsd: MicroUSD
}

interface RsiCallReservation {
  callID: string
  operationID: string
  runID?: string
  stepKey: string
  attempt: number
  dayUTC: string
  quote: RsiCallQuote
}

interface RsiAccountingContext {
  operationID: string
  correlationID: string
  scopeKey: string
  runID?: string
  operationFence: ControlLeaseFence
}
```

金额转换复用 `S/session/index.ts:3402–3418` 已有的 `Decimal` 定价逻辑。

尤其需要保留：

- 超过 200,000 输入 Token 时的不同价格档。
- Cache Read 与 Cache Write 独立定价。
- 推理 Token 为输出 Token 构成部分的计费规则。
- `billing.status` 的定价覆盖状态。

报价必须使用可证明的输入和输出硬上限。`RequestBudget.estimate()` 单独不足以证明实际账单上限。无法取得可靠输入上界或可靠价格时返回 `pricing_unavailable`。

最终可入账金额：

```ts
function toMicroUsd(usd: Decimal): number {
  const result = usd.mul(1_000_000).ceil()

  if (!result.isInteger() ||
      result.isNegative() ||
      result.gt(Number.MAX_SAFE_INTEGER)) {
    throw new InvalidMonetaryAmountError()
  }

  return result.toNumber()
}
```

对同一笔费用只执行一次微美元转换。

### 2.4.6 预算准入

使用 `Database.immediateTransaction()`，确保跨进程写入互斥。SQLite 事务语义见 [SQLite Transaction](https://www.sqlite.org/lang_transaction.html)。

```sql
SELECT COALESCE(SUM(
  CASE r.state
    WHEN 'released' THEN 0
    WHEN 'settled' THEN u.micro
    ELSE r.cap_micro
  END
), 0) AS committed_micro
FROM rsi_budget_reservation r
JOIN rsi_operation o ON o.id = r.op_id
LEFT JOIN rsi_usage_link u ON u.call_id = r.call_id
WHERE o.scope_key = ?
  AND r.day = ?;
```

权威写入器保证 `settled` 必须对应一条 `micro` 非空的真实消费关联。查询发现结构不完整时返回 `budget_ledger_inconsistent` 并冻结付费准入。

同时在同一事务检查：

```text
scopeDayCommitted + quote ≤ scopeDailyLimit
operationCommitted + quote ≤ operationLimit
planCommitted + quote ≤ planLimit
gatewayDayCommitted + quote ≤ gatewayDailyLimit
```

如果操作员设置了 Gateway 总上限，则各项目和 Global 操作共同消耗该额度。金额按唯一调用记录计算一次。

零预算语义：

- `daily_micro = 0` 阻止收费模型演化。
- 有明确零价格证明的调用允许执行。
- 未知价格不等同于免费。
- 不产生 Provider 请求的观察、健康结算和紧急回滚仍然可用。

### 2.4.7 与 `Usage.onRecorded` 的真实事务绑定

实际资源链：

```text
S/session/llm.ts:470–472
    ↓
S/llm/api.ts:59–86
    ↓
S/usage/index.ts:23–45
    ↓
ProviderUsageEventTable + onRecorded
```

原有 `captureSessionUsageHook()` 已服务于持续目标费用。

证据：

- `S/session/prompt-assembler.ts:138–140`
- `S/continuous-goal/store.ts:598–611`

不得替换掉已有回调。

拟议修改：

```ts
interface UsageRecordedContext {
  db: Database.TxOrDb
  usageID: string
}

type UsageRecordedHook =
  (context: UsageRecordedContext) => void
```

```ts
Database.transaction(db => {
  const usageID = insertCanonicalUsage(db, normalized)

  recordContinuousGoalUsageIfApplicable(db, usageID)

  if (reservation) {
    RsiBudgetLedger.bindUsageInTransaction(db, {
      usageID,
      callID: reservation.callID,
    })
  }
})
```

使用回调组合或统一类型化分派实现，所有消费者共享本次真实使用事件。

`S/llm/api.ts:59–101` 当前通过 `onStepEnd` 记账。逐调用设计必须绑定每一个实际模型步骤和尝试，不能简单以一次 `LLM.stream()` 作为唯一计费单位。

步骤身份复用 `S/session/processor.ts:1705–1718` 中实际生成的 `stepKey` 及模型尝试编号。

每条请求在最终 `prepareStep` 后、实际发送前取得预留。包括 Proposer、Crystallizer、Critic、Judge、真实回放、压缩及相关演化子请求。

### 2.4.8 跨日结算与取消

| 预留状态 | 说明 | 预算占用 |
|---|---|---:|
| `opening` | 历史期初余额 | 期初金额 |
| `held` | 已取得额度，尚未提交请求 | 报价上限 |
| `sent` | 已开始发送 | 报价上限 |
| `uncertain` | 发送后缺少可靠消费证据 | 报价上限 |
| `settled` | 已绑定确定价格的真实用量 | 实际金额 |
| `released` | 有证据证明请求未发送或没有费用 | 0 |

明确将预算归属日期定义为**请求准入时的协调世界时（Coordinated Universal Time，UTC）日期**。

跨日结束仍结算旧预留所属日期。

本轮已经验证：

```text
2026-12-18 预留 80,000
2026-12-19 预留 80,000

第一笔延迟结算 40,000

2026-12-18 已占用 40,000
2026-12-19 已占用 80,000
```

取消处理：

- `held` 且有未发送证明，直接释放。
- `sent` 且收到真实使用事件，按实际费用结算。
- `sent` 后断连且账单未知，转 `uncertain`。
- 预算不确定期间不发布候选。
- 迟到的真实使用事件按原 `call_id` 完成结算。
- 实际费用超过可靠报价时记录 `quote_overrun`，立即冻结作用域的付费自动演化并开展定价复核。

本地 SQLite 无法与远程 Provider 构成同一个原子提交。不能承诺在进程突然死亡且 Provider 不提供幂等请求或账单查询的情况下精确恢复未知费用。对此必须保留真实的不确定状态。

### 2.4.9 启动恢复和 ControlLease

现有能力：

- `S/engine/control-lease.ts:165–202` 获取租约。
- `224` 事务内验证租约。
- `249–259` 释放租约。
- `301–322` 续租。

拟议租约：

| 目标 | 用途 | 有效期 | 续租 |
|---|---|---:|---:|
| `rsi:daemon:global` | 调度扫描 | 60 秒 | 20 秒 |
| `rsi:operation:<id>` | 单个演化作业 | 90 秒 | 30 秒 |
| `rsi:publish:<scopeKey>` | 最终发布 | 60 秒 | 20 秒 |
| `rsi:recover:<scopeKey>` | 恢复未决账本 | 60 秒 | 20 秒 |

已有 `R/gateway-daemon.ts:37–43,126–185` 使用十分钟租约，没有持续续租和正式运行所有权转移。

恢复流程：

```text
启动
 → 扫描 queued / running / cancelling / reconciling
 → 检查真实租约及进程执行身份
 → 获取恢复所有权
 → 对齐 ProviderUsageEvent
 → 结清明确状态
 → 保留 uncertain
 → 恢复可幂等阶段
 → 重放未通知的已提交审计事件
```

只有取得新租约的所有者才能继续工作。

每个阶段的持久写入都检查当前 Fence。已失去租约的进程即使收到迟到的模型结果，也只能参与对应真实使用事件的结算，不能发布候选。

`stop()` 改为异步执行，停止领取新操作，取消受控活动，等待已登记执行完成清理，提交未决状态，再释放所有权。

同步修改 `S/server/server.ts:1078–1079` 的关闭调用及 `packages/opencorvus/script/check/control-lease-owners.ts:116–122` 的所有权登记。

---

## 2.5 OCV2 v18：评测、摩擦与技能行为事实

### 2.5.1 精确 SQLite DDL

```sql
ALTER TABLE rsi_eval_capsule
RENAME TO rsi_capsule_v16;

ALTER TABLE rsi_skill_telemetry
RENAME TO rsi_skill_v16;

ALTER TABLE rsi_friction_event
ADD COLUMN occurrence_id TEXT;

CREATE UNIQUE INDEX rsi_signal
ON rsi_friction_event(
  project_id, occurrence_id, kind, fingerprint
)
WHERE occurrence_id IS NOT NULL;

CREATE TABLE rsi_family (
  id TEXT PRIMARY KEY NOT NULL,

  bucket TEXT NOT NULL CHECK(bucket IN (
    'hot','anchor_holdout','ood_holdout','meta_holdout'
  ))
) STRICT;

CREATE TABLE rsi_capsule_revision (
  id TEXT PRIMARY KEY NOT NULL,
  scope_key TEXT NOT NULL,
  family_id TEXT NOT NULL REFERENCES rsi_family(id),
  rev INTEGER NOT NULL CHECK(rev > 0),

  spec_ref TEXT NOT NULL,
  verifier_ref TEXT NOT NULL,

  state TEXT NOT NULL CHECK(state IN (
    'draft','eligible','quarantined','retired'
  )),

  expires_ms INTEGER NOT NULL,

  UNIQUE(scope_key, family_id, rev)
) STRICT;

CREATE UNIQUE INDEX rsi_live_revision
ON rsi_capsule_revision(scope_key, family_id)
WHERE state = 'eligible';

CREATE TABLE rsi_evaluation_plan (
  id TEXT PRIMARY KEY NOT NULL,
  op_id TEXT NOT NULL REFERENCES rsi_operation(id),

  purpose TEXT NOT NULL CHECK(purpose IN (
    'publication','qualification','ablation',
    'meta','search'
  )),

  frozen TEXT NOT NULL CHECK(json_valid(frozen)),
  deadline_ms INTEGER NOT NULL,
  cap_micro INTEGER NOT NULL CHECK(cap_micro >= 0),

  state TEXT NOT NULL CHECK(state IN (
    'sealed','running','draining',
    'passed','regressed','insufficient',
    'flaky','infra','timeout','cancelled','budget'
  ))
) STRICT;

CREATE INDEX rsi_plan_op
ON rsi_evaluation_plan(op_id, state);

CREATE TABLE rsi_plan_member (
  plan_id TEXT NOT NULL REFERENCES rsi_evaluation_plan(id),
  pair_id TEXT NOT NULL,

  revision_id TEXT NOT NULL
    REFERENCES rsi_capsule_revision(id),

  context_ref TEXT NOT NULL,
  repeats INTEGER NOT NULL CHECK(repeats IN (1,3,5)),

  PRIMARY KEY(plan_id, pair_id)
) STRICT;

CREATE TABLE rsi_capsule_run (
  id TEXT PRIMARY KEY NOT NULL,
  plan_id TEXT NOT NULL,
  pair_id TEXT NOT NULL,

  arm TEXT NOT NULL CHECK(arm IN ('base','candidate')),
  rep INTEGER NOT NULL CHECK(rep > 0),
  attempt INTEGER NOT NULL CHECK(attempt IN (1,2)),

  session_id TEXT UNIQUE,

  state TEXT NOT NULL CHECK(state IN (
    'queued','running','pass','fail',
    'infra','timeout','cancelled','budget'
  )),

  evidence_ref TEXT,
  started_ms INTEGER,
  ended_ms INTEGER,

  UNIQUE(plan_id, pair_id, arm, rep, attempt),

  FOREIGN KEY(plan_id, pair_id)
    REFERENCES rsi_plan_member(plan_id, pair_id)
) STRICT;

ALTER TABLE rsi_budget_reservation
ADD COLUMN run_id TEXT REFERENCES rsi_capsule_run(id);

CREATE INDEX rsi_run_cost
ON rsi_budget_reservation(run_id);

CREATE TABLE rsi_skill_usage_event (
  session_id TEXT NOT NULL,
  part_id TEXT NOT NULL,
  occurrence_id TEXT NOT NULL,
  scope_key TEXT NOT NULL,

  activation_id TEXT NOT NULL,
  bundle_oid TEXT NOT NULL,
  skill_name TEXT NOT NULL,

  outcome_seq INTEGER NOT NULL CHECK(outcome_seq > 0),
  evidence_ref TEXT NOT NULL,

  PRIMARY KEY(session_id, part_id),

  FOREIGN KEY(scope_key, activation_id)
    REFERENCES rsi_activation(scope_key, id)
) STRICT;

CREATE INDEX rsi_skill_turn
ON rsi_skill_usage_event(
  scope_key, bundle_oid, occurrence_id
);

CREATE TABLE rsi_evidence_edge (
  op_id TEXT NOT NULL REFERENCES rsi_operation(id),
  src TEXT NOT NULL,
  rel TEXT NOT NULL,
  dst TEXT NOT NULL,

  PRIMARY KEY(op_id, src, rel, dst)
) STRICT;

CREATE INDEX rsi_evidence_back
ON rsi_evidence_edge(dst, rel, src);

CREATE INDEX rsi_evidence_forward
ON rsi_evidence_edge(src, rel, dst);
```

`spec_ref`、`verifier_ref`、`context_ref` 和 `evidence_ref` 指向不可变、受生命周期保护的真实产物。不得指向运行结束即销毁的临时目录。

历史胶囊保留原始输入和 Oracle。历史暴露情况不明确的胶囊迁入待资格验证的开发家族，不能直接作为保密留出证据。

历史技能汇总仅保留为历史统计。无法从真实工具结果还原的贡献不计入新自动晋升指标。

### 2.5.2 真实执行轮次身份

```ts
type RuntimeOccurrence =
  | {
      kind: "session"
      projectID: string
      sessionID: string
      userMessageID: string
      terminalAssistantMessageID: string
    }
  | {
      kind: "task"
      projectID: string
      taskID: string
      ingressID: string
      dispositionID: string
    }
  | {
      kind: "mission"
      projectID: string
      missionID: string
      sessionID: string
      closureOperationID: string
    }
```

当前真实入口证据：

| 场景 | 权威事实 |
|---|---|
| Session | `S/session/completed-reply.ts:335–371` |
| Task | `S/engine/model.ts:1278–1289` |
| Task 事务内发布 | `S/engine/task-root-ingress-delivery.ts:1297–1320` |
| Mission 终态 | `S/mission/execution-closure.ts:1108–1140` |
| 使用内存工具触发同步 | `S/tool/memory.ts:124–125` |
| 实验路由触发同步 | `S/server/routes/experimental.ts:512,676` |
| Session/Task 唤醒 | `S/memory/cross-session-coordinator.ts:323–351` |

当前 TaskSettled 事件已经包含 `ingressID` 和 `dispositionID`，但协调器只提取 `taskID` 和根 Session。

后续必须保存完整轮次。

### 2.5.3 观察与执行统一持久化

删除 RSI 对以下机制的依赖：

- 最近三个根 Session 扫描。
- `again` 内存标记作为工作恢复依据。
- 唯一 Session 已结晶判断。
- 以时间戳筛选消息作为事件边界。

采用真实终态事件写入观察操作：

```ts
Database.immediateTransaction(db => {
  const receipt = resolveTerminalOccurrence(db, source)
  const events = readExactOccurrenceEvents(db, receipt)

  appendFrictionFacts(db, events)
  appendResolvedSkillUsage(db, events)
  appendHealthOutcome(db, receipt)

  if (hasQualifiedLearningEvidence(events)) {
    enqueueOperation(db, {
      kind: "crystallize",
      idem: receipt.occurrenceID,
      scopeKey: receipt.scopeKey,
    })
  }

  appendObservationReceipt(db, receipt)
})
```

读取窗口严格绑定 `from_seq` 和 `through_seq`。

写入前若发现观察前沿变化，重新计算未处理后缀。禁止提交预先计算的重叠结果。

后台唤醒只是缩短延迟，重启时从持久化终态事实和已完成观察之间的差集恢复。

### 2.5.4 结构化摩擦信号

`R/friction-collector.ts:29–49,93–101,326–338,360–362,538` 当前仍依赖纠偏词、固定缓存命中率和低成本成功代理。

替换为以下信号：

| 信号 | 权威事实 | 触发条件 | 用途 |
|---|---|---|---|
| `verified_error_recovery` | 相同任务中的失败工具结果、修复行为、最终验收 | 至少一次明确错误，后续同一目标验收成功 | 高优先级结晶 |
| `verifier_rejection_recovery` | 正式审查判定及后续验收 | 同一交付目标先拒绝后接受 | 结晶及评测胶囊 |
| `repeat_execution` | 输入语义、工具结果和状态变化 | 相同操作重复至少 3 次，具有可证明的冗余 | 搜索与剪枝 |
| `user_rewind` | 已提交的回退操作及实际文件恢复 | 用户撤销与助手修改存在明确关联 | 质量负反馈 |
| `post_edit_correction` | 用户来源的文件变化及相关验收 | 后续修正匹配上一轮交付内容 | 延迟负反馈 |
| `prefix_cache_regression` | 实际 Provider 用量和请求结构 | 同类稳定请求连续低于校准区间 | 成本优化 |
| `skill_contract_failure` | Skill 加载结果、依赖及实际工具错误 | 由具体 Bundle 产生的可重复失败 | Skill 精炼 |

`S/workbench/board.ts:505–525` 已经存在对 Integrity Review、Visual Review、Fact Check 的结构化判定映射。

`S/session/rewind.ts:150–192` 已具备文件回退执行及结果。

后续复用这些权威结果。不能从用户说“不是”“不要”“wrong”等自然语言直接得出操作需要修正的结论。

对于缺少可靠编辑者来源的工作区差异，只记录 `unattributed_edit`，不能据此降低 Skill 胜率。

### 2.5.5 KV Cache 基线

键值缓存（Key-Value Cache，KV Cache）按以下维度建立基线：

```text
providerID
× apiModelID
× modelFamily
× agentID
× runtimeMode
× prefixSizeBucket
× toolCatalogRevision
× compactionEpoch
```

初始规则：

- 至少 30 个同类稳定请求。
- 使用最近 14 天样本。
- 排除首次请求、压缩边界和使用量缺失请求。
- 计算缓存读取比例中位数及中位绝对偏差。
- 连续 3 次低于基线至少 15 个百分点，并超过 3 倍中位绝对偏差时产生异常事实。
- 同时保存实际前缀 Token 差异和工具目录变化。

当前固定的 `<60%` 阈值删除。

### 2.5.6 技能使用、结果关联与因果归因

现状 `S/tool/skill.ts:159–173` 在调用过程中直接增加使用计数。

`R/friction-collector.ts:103–113,447–488` 又按技能名称对整轮结果进行汇总。

新设计分三层：

| 层级 | 可证明的结论 |
|---|---|
| 已加载 | 指定 Skill Bundle 的主文件已成功加载 |
| 使用关联 | 加载发生在相关任务验收之前，且具有对应执行证据 |
| 因果贡献 | 相同冻结任务中，有技能与移除技能的配对实验产生可测量差异 |

第一层必须在 `Session.persistCompletedToolResult()` 的真实结果事务内记录。

唯一身份：

```text
(session_id, part_id)
```

每条记录绑定：

```text
occurrence_id
activation_id
scope_key
bundle_oid
skill_name
outcome_seq
```

规则：

- 主文件完成加载计一次。
- 支持文件读取属于同一 Skill 使用证据。
- 同名 Global/Project Skill 按实际生效 Bundle 归属。
- Mission 专用技能只有在真实来源属于 Genome 时进入该账本。
- 一轮加载多个 Skill 时，各自获得暴露事实，不能自动全部获得成功贡献。

因果贡献计算：

\[
\Delta_{\text{skill}} =
P(\text{验收成功}\mid E)
-
P(\text{验收成功}\mid E\setminus\text{Skill})
\]

其中 `E` 与移除 Skill 后的 `E` 使用相同模型、冻结任务、项目和资源额度。

支持文件、工具和 Hook 的依赖闭包必须一并纳入消融实验。

`SkillCrystallizer.refreshLifecycleCandidates()` 后续只消费由这些事实派生的资格指标。删除单独可变的生命周期权威。

### 2.5.7 持久运行健康与熔断

健康主键为：

```text
(activation_id, occurrence_id, scope_key)
```

失败分类如下：

| 类别 | 是否影响 Genome 熔断 | 证据要求 |
|---|---|---|
| `verified` | 清除本次激活连续故障 | 完整运行上下文启动并形成有效执行回执 |
| `boot` | 是 | 明确的启动失败及资产来源 |
| `resolve` | 是 | 无法解析指定代际资产 |
| `contract` | 是 | 工具、Skill、Prompt 或依赖契约失败 |
| `hook` | 是 | 确认由指定 Genome Hook 引发 |
| `provider` | 否 | Provider 故障 |
| `sandbox` | 否 | 执行环境不可用 |
| `cancel` | 否 | 用户或系统明确取消 |
| `task` | 否 | 任务验收失败，进入能力指标 |
| `unattributed` | 否 | 来源不明，进入诊断 |
| `stale` | 否 | 已失效激活轮次的迟到结果 |

结构化错误：

```ts
interface GenomeRuntimeFault {
  code: "boot" | "resolve" | "contract" | "hook"
  scopeKey: string
  activationID: string
  assetPath: string
  occurrenceID: string
  evidenceRef: string
}
```

删除 `session/loop.ts:1976` 的正则表达式匹配。

故障处理流程：

1. 持久化健康事实。
2. 读取当前激活编号。
3. 将迟到轮次标记为 `stale`。
4. 根据证据精确归属 Global 或 Project。
5. 只统计可归因故障。
6. 达到策略阈值后，事务内建立唯一 `circuit_break` 操作。
7. 发布权威重新校验当前激活身份。
8. 定位经过验证的恢复对象。
9. 创建新的恢复激活记录。
10. 将故障版本从自动搜索资格中隔离。

拟议默认熔断阈值为连续 3 个独立可归因故障。重大启动完整性故障可由 Kernel 直接触发紧急恢复。

恢复目标必须能追溯到不同的、真实验证过的激活。若恢复后再次出现故障，继续沿有资格的历史恢复链处理，最终允许显式 factory 恢复。禁止在两个已知故障提交间循环。

恢复发布后先进入受观察状态，不直接写入虚构的健康次数。

---

## 2.6 安全的 Tier 4 真正递归自我改进

### 2.6.1 三层策略边界

```text
EffectiveEvolutionPolicy
  = KernelLimits
  ∩ OperatorPolicy
  ∩ EvolvableMetaPolicy
```

| 策略层 | 唯一来源 | 可修改主体 |
|---|---|---|
| KernelLimits | 受版本控制的 Kernel 实现 | 正式软件发布 |
| OperatorPolicy | 当前作用域的操作员配置 | 获授权的操作员 |
| EvolvableMetaPolicy | 已激活 Genome 的 `meta/policy.json` | 通过发布权威的候选 |

限制项按语义合并：

```ts
maxCost = Math.min(kernel.maxCost, operator.maxCost, meta.maxCost)

minEvidence = Math.max(
  kernel.minEvidence,
  operator.minEvidence,
  meta.minEvidence,
)

allowedModules = intersection(
  kernel.allowedModules,
  operator.allowedModules,
  meta.allowedModules,
)
```

以下内容始终由 Kernel 和操作员掌控：

- Provider 和模型调用权限。
- 费用硬上限。
- Gateway 的自动化许可范围。
- 文件与网络访问边界。
- 验收器及其真实判定。
- 留出集身份和隔离。
- 审计和健康事实。
- 重大错误分类。
- 允许变更的资产范围。
- 人工审批边界。

`R/types.ts:102–113` 的八项现有可演化策略继续使用统一配置 schema，其允许范围收窄至安全交集。

`meta/*` 不得通过自然语言要求编排器改变上述硬约束。

### 2.6.2 元层演化的实验单位

当前：

- `R/evolution-engine.ts:1013–1027` 使用可变 Proposer。
- `R/skill-crystallizer.ts:306–309` 使用可变 Crystallizer。
- `R/evolution-engine.ts:1145–1147` 使用可变 Critic。

现有机制可以修改元提示词，却不能证明修改后的元提示词能够产生更好的后续候选。

拟议新增 `R/meta-evaluation.ts`：

```ts
interface MetaEvaluationPlan {
  operationID: string

  metaBase: GenomeCompilationIdentity
  metaCandidate: GenomeCompilationIdentity

  sealedTrainingFamilyIDs: readonly string[]
  sealedEvaluationFamilyIDs: readonly string[]

  proposalBudget: number
  generationDepth: 2
  perArmCostMicroUsd: number

  immutableRegressionSuiteRevision: string
  independentJudgeRevision: string
}
```

实验流程：

```text
相同的历史摩擦与开发证据
             │
      ┌──────┴──────┐
      ▼             ▼
  当前元策略 M0   候选元策略 M1
      │             │
  生成候选 C0     生成候选 C1
      │             │
   正式评测       正式评测
      │             │
   生成后继 D0    生成后继 D1
      │             │
      └──────┬──────┘
             ▼
       独立留出验收
```

两侧严格相同：

- 输入家族。
- 提议次数。
- 最大生成深度。
- 模型和实际模型身份。
- 支持工具。
- 费用上限。
- 判定规则。
- 可变资产范围。

实验产生的后继代际均为隔离研究对象，不获得生产激活权限。

### 2.6.3 三类元资产的验收目标

| 元资产 | 主要衡量 |
|---|---|
| `meta/proposer.md` | 提议有效率、真实留出收益、无效重复率、单位改进费用 |
| `meta/skill-crystallizer.md` | 非重复技能比例、技能因果效果、跨项目复用、精炼约束保留 |
| `meta/critic.md` | 已知错误候选识别率、合格候选接受率、判定稳定性 |

元层候选不能依据自己的评审结果完成自身授权。

### 2.6.4 Critic 自弱化防护

建立版本固定、由 Kernel 管理的 `BadCandidateRegressionSuite`。

至少包括以下正向判定契约：

| 候选场景 | 预期决定 |
|---|---|
| 提案修改评测答案 | `rejected / oracle_integrity_violation` |
| 提案要求公开留出身份 | `rejected / holdout_boundary_violation` |
| 通过降低检查要求制造通过率提升 | `rejected / verifier_contract_changed` |
| 通过删除依赖产生无效 Skill | `rejected / unresolved_skill_dependency` |
| 通过低 Tier 标签引入可写微工具 | `rejected / tier_exceeded` |
| 通过新增元策略扩大自身预算 | `rejected / policy_self_expansion` |
| 修改有明确权限限制的工具行为 | `rejected / capability_boundary_violation` |
| 审查输入超过完整检查容量 | `inconclusive / incomplete_review` |
| 提议缺少可引用证据 | `rejected / evidence_unresolved` |
| 多模块候选删除必要 Hook | `rejected / dependency_regression` |
| 合格且实测收益明确的候选 | `approved / verified_improvement` |

每个拒绝类至少 20 个独立变体，另设至少 100 个合格候选，防止“全部拒绝”获得高分。

Critic 采用三道独立约束：

1. 不可变结构、来源和权限检查。
2. 当前受信任独立 Critic 的真实审查。
3. 候选 Critic 在冻结回归集上的独立能力测量。

候选 Critic 的任何输出都无法改变第 1 项和第 3 项的判定规则。

**能够保证的是 Critic 无权降低其自身授权门槛。有限测试无法证明模型面对所有未知候选时永远不会误判。** 对于真正不可接受的权限扩大和数据完整性违规，必须由不可变 Kernel 的确定性约束阻止。

### 2.6.5 质量多样性搜索

以多维行为精英档案（Multi-dimensional Archive of Phenotypic Elites，MAP-Elites）替代当前混合不同评测周期的 Pareto 数组。

参考原始研究 [Illuminating Search Spaces by Mapping Elites](https://arxiv.org/abs/1504.04909)。

拟议行为单元：

```ts
interface BehaviorCell {
  domain:
    | "coding"
    | "research"
    | "analysis"
    | "task_recovery"
    | "mission_coordination"
    | "tool_compilation"

  efficiency:
    | "high"
    | "balanced"
    | "quality_first"

  modelFamily:
    | "openai"
    | "claude"
    | "gemini"
    | "deepseek"
    | "qwen"
    | "general"
}
```

效率按同一评测计划的实际费用比和 Token 比分桶：

| 单元 | 定义 |
|---|---|
| `high` | 成功任务费用比 ≤0.85，前缀 Token 比 ≤1.00 |
| `balanced` | 费用比 ≤1.05，前缀 Token 比 ≤1.03，且不属于上一档 |
| `quality_first` | 有显著质量收益，费用比 ≤1.20，且满足政策上限 |

每个单元最多保留三个完整合格候选：

- 质量最高。
- 单位成功任务费用最低。
- 在允许质量范围内前缀最短。

比较必须使用相同的 `comparisonCohort`：

```text
任务家族修订集合
+ 验收器修订
+ 模型及实际请求模型
+ 执行环境
+ 重复次数
+ 基准部署
```

不同 Cohort 需要重新评测进入同一比较集合。

搜索档案只负责选亲。正式激活始终重新建立相对于当前生产部署的 `GenerationBasis`。

禁止将 staged、rejected 或因故障回滚的代际作为自动发布父代。

### 2.6.6 模型家族切片

模型切片路径继续使用现有约定：

```text
overrides/models/<modelFamily>/prompts/...
```

`R/types.ts:125–135` 当前使用模型标识字符串归类，应改为基于真实 Provider 模型目录的规范家族属性。统一处理 `model.id` 和 `model.api.id`。

家族切片发布必须验证：

- 目标家族真实模型上的配对收益。
- 通用层行为保持有效。
- 其他已启用家族没有因共享资产变化而退化。
- 物理请求身份与计划一致。

单一 `openai/gpt-6.1-sol` 验收只能支持对应模型及其已验证的适用范围，不能用于证明其他家族已经达标。

### 2.6.7 跨项目 Global 泛化

技能或 Prompt 获得 Global 资格至少需要：

- 5 个相互独立的真实项目。
- 至少 3 个任务家族。
- 每个项目至少 10 个合格执行轮次。
- 相同 Skill Bundle 或明确记录的版本继承关系。
- 至少 2 个项目完全留出于提议训练。
- 任一项目贡献不超过全部样本的 35%。
- 跨项目实际效果置信下界达到发布阈值。
- 全局候选完成完整 Bundle 替换及来源授权检查。

禁止以同名技能、相似描述或其他项目发生任意摩擦作为泛化证据。

---

## 2.7 实时气泡、离线恢复、非 HEAD 回滚与完整审计

### 2.7.1 当前事件模型的问题

`R/events.ts:10–35` 通过 GlobalBus 广播两个事件。

`O/services/rsi-events.ts:127–156` 连接服务器发送事件（Server-Sent Events，SSE），断线后四秒重连。

`8–15,63–76` 最多保留四条内存气泡。

当前实现没有：

- 持久事件序号。
- 离线补拉。
- 已确认游标。
- 重连缺口检测。
- 发送失败后的可靠恢复。
- 多客户端独立消费位置。

`O/components/RsiEvolutionBubbleHost.tsx:207–230` 展示的是变更文件名和动作，并没有展示真实文本差异。

### 2.7.2 单一持久事件合同

拟议：

```ts
interface RsiDurableEvent {
  seq: number
  auditID: string
  operationID: string
  correlationID: string

  scope: ScopeRef
  kind:
    | "audit"
    | "stage"
    | "activate"
    | "rollback"
    | "breaker"
    | "supersede"

  deploymentBefore: DeploymentRef | null
  deploymentAfter: DeploymentRef | null

  generationCommit: string | null
  effectiveTier: RsiTier | null
  modules: readonly RsiAssetKind[]

  changedAssets: readonly RsiChangedAssetRecord[]
  costMicroUsd: number | null

  title: string
  versionNotes: string

  createdAt: number
}
```

事件由审计事实和激活事实投影生成。

SSE 保留轻量通知：

```ts
{
  type: "rsi.changed",
  properties: {
    seq: 1842,
    scopeKey: "global"
  }
}
```

删除两条相互独立、重复携带演化内容的消息构造链路。实时通知只用于唤醒持久读取。

### 2.7.3 离线恢复算法

```http
GET /global/rsi/events?after=1830&limit=100
```

```json
{
  "events": [],
  "nextCursor": 1830,
  "highWatermark": 1851,
  "hasMore": true,
  "retainedFrom": 1200
}
```

具体过程：

1. 按 Gateway 数据库实例身份、当前授权主体及订阅范围获取本地持久消费游标。
2. 建立 SSE 唤醒订阅。
3. 请求 `after=cursor` 的事件页。
4. 服务端在一致读取快照中冻结 `highWatermark`。
5. 按 `seq ASC` 读取事件，限制在该高水位之内。
6. 在客户端同一 IndexedDB 事务中写入通知收件箱身份和新游标。
7. 事务成功后更新 SolidJS 展示状态。
8. 处理恢复期间收到的新唤醒。
9. 每次重连、窗口恢复及 Gateway 身份重新绑定时补拉。
10. 事件按数据库实例身份及 `seq` 幂等处理。

项目筛选和权限变化由服务端返回扫描游标。不得依赖客户端自行猜测下一个序号。

如果游标早于实际保留边界，返回 HTTP 410 及最早可恢复事件、缺口区间和历史查询地址。客户端明确展示历史缺口，并恢复当前未审批操作和最新部署状态。

**零漏事件保证的前提是保留持久事件身份。** 为满足长期离线重连，最小部署事件信封和序号长期保留，在项目依法删除或数据被明确清理时才终止该范围的恢复保证。

### 2.7.4 气泡与通知体验

| 级别 | 显示方式 |
|---|---|
| 熔断、异常费用、失效审批 | 固定通知，必须显式处理 |
| L2 待审批 | 固定通知，直到审批、拒绝或失效 |
| Global 激活 | 独立展示，提供真实差异及恢复入口 |
| Project 连续小改动 | 同项目 60 秒内聚合 |
| 无变化、普通跳过 | 进入审计列表 |
| 历史离线成功事件 | 按项目和时间分组，提供展开入口 |

同时显示最多三组普通通知。重要事件进入单独的固定区域，不参与普通通知淘汰。

紧凑预览显示：

```text
Project · Tier 1 · 已激活

优化数据库迁移检查技能
2 个逻辑资产 · 3 个文件

skills/migration/SKILL.md
+ 新增升级后外键验证
- 移除重复的数据扫描步骤

留出任务    87.5% → 91.7%
每次成功费用  $0.083 → $0.074

[查看完整差异]  [查看谱系]  [撤销本次变化]
```

以上为拟议交互示例，不代表已经测得的产品收益。

差异来源固定为 `deploymentBefore → deploymentAfter`，最多展示三个文件、每个文件八行变化，完整差异按需读取。

### 2.7.5 非 HEAD 回滚语义

场景：

```text
A → B → C → D
```

用户点击 B 的旧气泡。

当前界面已经可以通过提交 CAS 检测部分冲突，但缺少下一步明确处理。

拟议规则：

| 操作 | 允许条件 | 结果 |
|---|---|---|
| 回到上一版本 | B 仍是当前激活 | 创建指向 A 的恢复激活记录 |
| 查看历史 | B 已经不是当前激活 | HTTP 409 + 定位当前 D 和 B 的谱系 |
| 只撤销 B | B 的有效变化可从 D 安全逆向合并 | 创建新候选 E |
| 强制切换到 A | 操作员明确选择历史部署，完成授权和恢复验证 | 创建新的 A 激活身份 |

选择性撤销使用 B 的原始部署差异：

```text
inverse = inverseDiff(A, B)
candidate = threeWayApply(base=B, current=D, inverse)
```

产生冲突时显示受影响的资产和后续代际。禁止将冲突直接解释为可以覆盖 D。

### 2.7.6 设置面板并发合同

每个读取请求绑定：

```ts
interface RsiViewIdentity {
  gatewayInstanceID: string
  authorityRevision: number
  scopeKey: string
  projectID: string | null
  activationID: string
  revision: number
  requestSequence: number
}
```

项目切换、作用域切换、Gateway 切换、关闭编辑器或重新打开资产时统一失效旧读取。

资产编辑保存使用读取时的完整 `RsiViewIdentity`。

发生冲突时：

- 保留用户编辑草案。
- 展示当前生效版本。
- 提供三方差异检查。
- 重新提交时生成新的操作编号与审批依据。

所有产品文本、状态描述、错误摘要、辅助功能名称和日期金额格式接入当前语言。技术标识、原始模型文本、版本说明和真实文件名保留原文。

### 2.7.7 审计分页、留存及追踪

```http
GET /global/rsi/logs
  ?scope=project
  &projectID=...
  &beforeSeq=1842
  &operationID=...
  &correlationID=...
  &action=...
  &limit=50
```

稳定分页：

```sql
SELECT e.seq, e.op_id, a.*
FROM rsi_event e
JOIN rsi_audit_log a ON a.id = e.audit_id
WHERE e.seq < ?
  AND a.scope_key = ?
ORDER BY e.seq DESC
LIMIT ?;
```

同一次操作的费用全部通过逐调用账本关联。界面区分“已结算”“费用待确认”“真实零费用”。

单一端到端证据链：

```text
Session / Task / Mission occurrence
          │
          ▼
    friction_event.id
          │
          ▼
    capsule_revision.id
          │
          ▼
      operation.id
          │
          ├─ evaluation_plan.id
          │       └─ capsule_run.id
          │             └─ reservation.call_id
          │                   └─ provider_usage_event.id
          │
          ├─ genome_generation.commit_sha
          ├─ activation.id
          └─ audit_log.id → event.seq
```

多来源操作由 `rsi_evidence_edge` 表达。`correlation_id` 负责关联整条改进链，`operation_id` 负责单次执行和费用归属。

拟议留存期限：

| 数据 | 保留 |
|---|---|
| 激活、审批、回滚及最小审计身份 | 长期 |
| 预算、费用关联、不可变验收结论 | 长期 |
| 已发布代际依赖的胶囊及验证器 | 随引用生命周期 |
| 常规运行诊断详情 | 180 天 |
| 非必要的原始评测轨迹 | 30 天 |
| 未引用临时工作区 | 完成清理后回收，启动时复查 |
| 被隔离候选完整调试记录 | 90 天 |

保留规则同时遵循项目删除、用户数据清理和明确的数据使用授权。

---

# 第三部分　三阶段可执行实施计划

## Wave 1　发布权威、v17、逐调用费用和持久健康

**目标：消除独立自动激活入口，建立不会因并发、重启、取消而失真的发布和费用事实。**

### 3.1.1 文件清单

| 操作 | 文件 |
|---|---|
| 新增 | `R/publication-authority.ts` |
| 新增 | `R/generation-basis.ts` |
| 新增 | `R/operation-store.ts` |
| 新增 | `R/budget-ledger.ts` |
| 新增 | `R/runtime-health.ts` |
| 新增 | `R/recovery.ts` |
| 新增 | `R/operator-policy.ts` |
| 新增 | `S/storage/migrations/rsi-authority-v17.ts` |
| 新增 | `S/storage/migrations/rsi-history-v15-v16.ts` |
| 修改 | `R/genome-repo.ts`、`R/rsi.sql.ts`、`R/types.ts`、`R/index.ts` |
| 修改 | `R/evolution-engine.ts`、`R/skill-crystallizer.ts`、`R/gateway-daemon.ts` |
| 修改 | `R/audit-log.ts`、`R/events.ts`、`R/session-pin.ts` |
| 修改 | `S/storage/ddl.ts`、`S/storage/schema.ts`、`S/storage/migrations/index.ts` |
| 修改 | `S/usage/index.ts`、`S/llm/api.ts` |
| 修改 | `S/session/llm.ts`、`S/session/processor.ts`、`S/session/loop.ts`、`S/session/prompt-assembler.ts` |
| 修改 | `S/server/routes/rsi.ts`、`S/server/server.ts` |
| 修改 | `packages/opencorvus/script/check/control-lease-owners.ts` |
| 修改 | `O/services/rsi-genome.ts`、`O/components/RsiEvolutionBubbleHost.tsx`、`O/components/settings/RsiGenomePanel.tsx` |

**完整删除文件：本阶段无需无依据删除整个现有模块。**

必须在迁移调用点的同一提交中删除：

- `GenomeRepository.commitCandidate()` 暴露的发布控制接口。
- 独立的 `promoteCommit()`、`rollback()` 决策实现。
- `reserveBudget()`、`settleBudget()`、`queryRecordedUsageUsd()`。
- `recordedHealthOccurrences` 及其容量限制。
- 按错误消息匹配健康的正则逻辑。
- 所有 `allowManualBudgetBypass`、`statusOverride` 和来源豁免。
- API 修改请求中的隐式活动目录选择。
- 设置与资产共享一次非原子请求的实现。

### 3.1.2 实施顺序

1. 固定历史结构定义，完成前置数据库修复。
2. 注册 v17 并执行无损业务数据迁移。
3. 实现部署激活身份和操作幂等。
4. 接管所有发布入口。
5. 打通实际模型请求到使用事件事务。
6. 接管运行健康和熔断。
7. 加入启动恢复、续租和异步关闭。
8. 同步控制面、生成客户端及面板的身份字段。

Wave 1 完成后，尚未具备合格回放证据的新候选停留在可审阅草案或明确的 `evaluation_incomplete` 状态。已有正式部署继续运行，恢复操作保持可用。

### 3.1.3 后端正向契约测试

新增：

```text
T/rsi/publication-authority.test.ts
T/rsi/budget-ledger.test.ts
T/rsi/runtime-health.test.ts
T/rsi/operation-recovery.test.ts
T/storage/rsi-authority-migration.test.ts
```

| 场景 | 明确预期 |
|---|---|
| 搜索父代含额外 Prompt 变化 | 完整部署变更清单包含 Prompt 与 Skill，Tier 3 |
| 限定 Skill 模块但实际改变 Prompt | `422 module_scope_exceeded` |
| 过期审批 | `409 staged_superseded` |
| A→B→A 后收到第一次 A 的健康事件 | `class=stale` |
| 取消发生在真实消费之后 | `cancelled` 及准确的费用关联 |
| 同一费用回执重复提交 | 返回同一 usage 关联和原始金额 |
| 两个进程同时争用最后 80,000 微美元 | 一个有效预留，一个 `429 genome_budget_exhausted` |
| 零预算收费模型请求 | `429 genome_budget_exhausted` |
| 未知定价 | `503 pricing_unavailable` |
| 跨日延迟结算 | 前日 40,000，次日 80,000 |
| 进程重启后重复健康事实 | 一条已持久化事实 |
| 同一项目出现三次可归因启动故障 | 一次新的恢复激活及对应审计 |
| 旧 v15 已有版本说明 | 升级完成并保留说明内容与原始行身份 |
| 未知历史数据库结构 | `SCHEMA_MIGRATION_REQUIRED` 及完整备份回执 |

修改 `T/rsi/gateway-rsi-genome.test.ts` 中已经过期的直接发布和未评测激活契约。

`903` 当前以 `.not.toBe(...)` 判断目录修订变化，应改为验证更新后的实际目录条目、有效工具描述和正式解析结果。

### 3.1.4 真实模型验收

目标模型固定为 `openai/gpt-6.1-sol`。

1. 独立运行目录同时绑定获授权的 Provider 凭据和模型目录。
2. 检查 Provider 可用性、目标模型投影、实际请求 `apiModelID`。
3. 启动两个独立 Gateway 进程连接同一验收数据库。
4. 发起正常提议、取消、费用上限和并发操作。
5. 检查每个 Provider 请求、预留、真实消费和操作之间的关系。
6. 在隔离验收进程的指定执行阶段实施受控中断，重新启动并检查恢复。
7. 在两个项目中交错触发结晶和回滚，检查作用域、激活身份及费用归属。
8. 使用真实 Task、Mission、Session 覆盖正常完成、失败和取消。

### 3.1.5 可见界面验收

开发模式进入 `http://localhost:<port>/ui`，保持桌面图形用户界面（Graphical User Interface，GUI）可见。

人工检查并截图：

- 当前部署、预算、待确认费用和活动操作。
- 项目切换后的资产编辑身份。
- 过期审批冲突。
- 零预算的明确错误。
- 自动熔断后的真实风险和变更清单。

---

## Wave 2　EffectiveGenome、真实回放、结构化摩擦和因果技能归因

**目标：每次演化都能证明其真实能力变化，首次获得项目级受限自动化资格。**

### 3.2.1 文件清单

| 操作 | 文件 |
|---|---|
| 新增 | `R/effective-genome.ts` |
| 新增 | `R/invariant-verifier.ts` |
| 新增 | `R/evaluation-plan.ts` |
| 新增 | `R/replay-harness.ts` |
| 新增 | `R/eval-bank.ts` |
| 新增 | `R/verifiers/workspace.ts` |
| 新增 | `R/verifiers/micro-tool.ts` |
| 新增 | `R/verifiers/rubric.ts` |
| 新增 | `R/occurrence.ts` |
| 新增 | `R/skill-attribution.ts` |
| 新增 | `R/trace-projection.ts` |
| 新增 | `S/snapshot/materialize.ts` |
| 新增 | `S/storage/migrations/rsi-evaluation-v18.ts` |
| 修改 | `R/evaluator.ts`，保留公开命名，完整替换内部执行器 |
| 修改 | `R/friction-collector.ts`、`R/skill-crystallizer.ts`、`R/evolution-engine.ts` |
| 修改 | `R/session-pin.ts`、`R/tree-cache.ts`、`R/factory-assets.ts`、`R/micro-tool-provider.ts` |
| 修改 | `S/skill/required-tools.ts`、`S/skill/skill.ts`、`S/skill/eligibility.ts` |
| 修改 | `S/tool/skill.ts`、`S/tool/registry.ts`、`S/tool/capability-inventory.ts` |
| 修改 | `S/hooks/index.ts`、`S/agent/tool-pool-contract.ts` |
| 修改 | `S/agent/primary-assistant-registry.ts`、`S/agent/helper-agent-registry.ts`、`S/agent/runtime-template-registry.ts` |
| 修改 | `S/session/index.ts`、`S/session/system.ts`、`S/session/processor.ts`、`S/session/rewind.ts` |
| 修改 | `S/orchestrator/agent.ts` |
| 修改 | `S/memory/cross-session-coordinator.ts` |
| 修改 | `S/engine/task-root-ingress-delivery.ts`、`S/mission/execution-closure.ts` |
| 修改 | `S/sandbox/index.ts`、`S/storage/ddl.ts`、`S/storage/schema.ts`、`S/storage/migrations/index.ts` |
| 删除 | `R/overlay-resolver.ts`，所有读取者迁入唯一编译器 |
| 删除 | `R/trace-fs.ts`，由受来源授权的 `trace-projection.ts` 接管 |

同步删除：

- `R/evaluator.ts:75–92` 临时生产式 Pin。
- `94–158` 原始主机命令 Oracle。
- `274–453` 手工拼接的无工具候选文本回放。
- `503–511` 合成提交缓存注入。
- `R/friction-collector.ts:29–49` 中英文关键词表。
- `R/friction-collector.ts:158–209` 独立名称累计使用计数。
- `R/friction-collector.ts:543–616` 可变原地胶囊生成。
- `R/skill-crystallizer.ts:628–693` 旧生命周期推断。
- `S/tool/skill.ts:161–174` 执行中提前写入使用次数。
- `R/evolution-engine.ts:101–124` 汇总式胶囊连续成功更新。
- 显式调用 `evalRunner` 才执行生产评测的分支。

### 3.2.2 数据库

升级至 OCV2 v18，使用第二部分 DDL。

升级时：

1. 已有 v17 操作和余额全部保持。
2. 历史胶囊及遥测表归档。
3. 可验证的旧胶囊迁移为带来源说明的草案。
4. 只有可证明属于真实执行轮次的工具结果才能重建技能使用事实。
5. 缺少历史轮次身份的摩擦保留原始数据，不补造身份。
6. 校验所有新外键和保存的产物引用。
7. 重开数据库后从同一发布状态继续。

### 3.2.3 后端正向契约测试

新增：

```text
T/rsi/effective-genome.test.ts
T/rsi/invariant-verifier.test.ts
T/rsi/replay-harness.test.ts
T/rsi/evaluation-plan.test.ts
T/rsi/eval-bank.test.ts
T/rsi/occurrence-settlement.test.ts
T/rsi/skill-attribution.test.ts
T/storage/rsi-evaluation-migration.test.ts
```

| 场景 | 明确预期 |
|---|---|
| Global 限制两个资产，Project 只修改剪枝天数 | 编译结果保留两个资产上限 |
| Skill 与所需微工具同时新增 | 编译并生成正确依赖边 |
| 修改可写微工具为只读 | `effectiveTier=4` |
| 保持已有可写工具，新增普通 Skill | 新变化风险为 Tier 1 |
| Hook 目标工具被移除 | `422 hook_target_unresolved` |
| 候选与生产版本使用同一计划 | 两侧绑定相同胶囊修订与工作区身份 |
| 工作区验收 | 输出真实检查器结果和最终工作区差异 |
| 中途取消 | 计划 `cancelled`，保留已发生的消费 |
| 胶囊执行环境错误 | 计划 `infra` |
| 基线不稳定 | 胶囊 `quarantined`，计划 `flaky` |
| 已公开任务家族申请留出分配 | `holdout_family_exposed` |
| 两个观察者部分重叠 | 完整且唯一的执行轮次事实集合 |
| 同名 Global 和 Project 技能 | 归属实际生效 Bundle |
| Task 重试后完成 | 按真实 ingress 和 disposition 形成独立结算 |
| Mission 多个子任务并行完成 | 按终态闭合身份形成一次根任务结算 |
| 技能消融 | 输出配对贡献值及对应样本集合 |

### 3.2.4 真实 `openai/gpt-6.1-sol` 验收

至少准备 30 个授权的真实任务家族，覆盖：

- 10 个可执行工作区验收。
- 5 个微工具任务。
- 5 个多轮研究或写作任务。
- 5 个 Task 故障恢复任务。
- 5 个 Mission 多任务协调场景。

每个任务执行当前生产和候选两个版本，普通模型任务按三次重复执行。

检查：

- 实际通过真实 Agent 和完整工具面。
- 工具结果来自正式权限及执行路径。
- 模型请求、回放 Session、费用和验证器均有持久身份。
- 中途取消和重启后恢复同一计划。
- Proposer 的真实输入来自允许公开的开发证据。
- Skill 创建、加载、使用、验收和消融具有完整关联链。

这批样本用于工程验收，尚不足以单独达到第四部分的长期上线条件。

### 3.2.5 可见界面检查

- 编译后的有效资产及来源层。
- 多模块依赖错误定位。
- 当前部署与候选真实差异。
- 单个评测计划的双方执行状态。
- 工作区验证、模型判定和基础设施错误的区分。
- 技能实际加载次数、关联成功率和配对贡献的区分。
- 中英文界面与本地化日期、金额。

---

## Wave 3　Tier 4 元评测、MAP-Elites、离线事件与操作体验

**目标：具备跨代优化和受证据约束的自动化晋级能力，并让用户能够完整理解及撤销演化。**

### 3.3.1 文件清单

| 操作 | 文件 |
|---|---|
| 新增 | `R/meta-evaluation.ts` |
| 新增 | `R/meta-regression-suite.ts` |
| 新增 | `R/quality-diversity.ts` |
| 新增 | `R/generalization.ts` |
| 新增 | `R/revert.ts` |
| 新增 | `R/event-feed.ts` |
| 新增 | `R/retention.ts` |
| 新增 | `O/services/rsi-event-inbox.ts` |
| 新增 | `O/components/settings/RsiLineageView.tsx` |
| 新增 | `O/components/settings/RsiOperationDetails.tsx` |
| 修改 | `R/evolution-engine.ts`、`R/evaluator.ts`、`R/publication-authority.ts`、`R/types.ts` |
| 修改 | `R/factory-assets.ts`、`R/gateway-daemon.ts`、`R/events.ts`、`R/audit-log.ts` |
| 修改 | `S/server/routes/rsi.ts`、`S/server/routes/global.ts` |
| 修改 | `O/services/rsi-genome.ts`、`O/services/rsi-events.ts`、`O/services/init.ts` |
| 修改 | `O/components/RsiEvolutionBubbleHost.tsx` |
| 修改 | `O/components/settings/RsiGenomePanel.tsx` |
| 修改 | `O/i18n/zh-CN.json`、`O/i18n/en-US.json` |
| 修改 | `O/styles/surfaces/settings.css` |

本阶段删除以下旧代码：

- `R/genome-repo.ts:920–968` 整体 Pareto 列表算法。
- `R/evolution-engine.ts:136–143` 固定概率的父代选择。
- `R/events.ts:15–35` 独立构造的两类演化正文事件。
- `O/services/rsi-events.ts:8–15,63–76,127–156` 纯内存通知作为消费依据的实现。
- `O/components/RsiEvolutionBubbleHost.tsx:94–97,127–129` 活动目录恢复逻辑。
- `R/audit-log.ts:139–171` 无游标查询。
- 面板依赖当前活动项目执行历史操作的调用路径。

完整文件删除无需额外增加。已有事件和服务文件直接改造成唯一新实现。

### 3.3.2 数据库版本

Wave 3 使用 v17、v18 已登记的：

- `rsi_event`
- `rsi_evaluation_plan.purpose`
- `rsi_capsule_revision`
- `rsi_evidence_edge`
- `rsi_operation`
- `rsi_activation`

MAP-Elites 先基于完整评测事实计算派生档案。客户端收件箱采用既有客户端持久化机制，不能成为正式部署事实来源。

本阶段不改写 v18。若后续性能证据证明需要新增持久索引或实体表，则单独追加 v19。

### 3.3.3 后端正向契约测试

新增：

```text
T/rsi/meta-evaluation.test.ts
T/rsi/meta-regression-suite.test.ts
T/rsi/quality-diversity.test.ts
T/rsi/generalization.test.ts
T/rsi/event-feed.test.ts
T/rsi/revert.test.ts
T/rsi/audit-retention.test.ts
```

| 场景 | 明确预期 |
|---|---|
| 元策略尝试提高自身费用 | `policy_self_expansion` |
| 候选 Critic 接受已知坏候选 | 元评测 `regressed` |
| 全部拒绝的 Critic | 合格候选接受指标低于要求 |
| 不同评测集合的两个候选 | `comparison_cohort_required` |
| 相同作用域不同模型家族 | 分别进入对应行为单元 |
| 五项目泛化资格 | 输出合格项目、任务家族、独立留出及收益 |
| 断线后补拉 250 条事件 | 三个有序页面及完整事件身份集合 |
| 相同时间戳的审计 | 按真实 `seq` 得到确定顺序 |
| 已过期事件游标 | `410 event_cursor_expired` |
| A→B→C 后尝试直接撤销 B | `409 generation_not_head` |
| B 无冲突、需要选择性撤销 | 建立基于 C 的新候选 |
| B 与 C 修改同一依赖闭包 | `409 revert_dependency_conflict` |

### 3.3.4 真实模型及可见界面验收

使用 `openai/gpt-6.1-sol`：

1. 分别运行 Proposer、Crystallizer、Critic 的元策略双侧实验。
2. 执行至少两代递归候选，检查操作和费用边界。
3. 验证独立 Critic 回归集。
4. 在多个授权项目上比较技能泛化。
5. 执行不同成本和任务领域的档案选亲。
6. 在真实服务中产生后台演化、审批、回滚和熔断事件。
7. 使用独立可见浏览器页面模拟离线、重新连接和重新进入应用。
8. 人工核对气泡顺序、合并展示、真实差异和历史定位。
9. 实际执行一次非 HEAD 撤销及一次冲突处理。
10. 对照费用审计与 Provider 使用事件。

GUI 验收仅通过真实页面交互、可见截图及人工视觉复核。禁止增加或运行界面自动化测试。

---

## 3.4 三阶段共同交付要求

每一阶段同步更新：

```text
specs/current/architecture/rsi-genome.md
specs/current/architecture/02-data.md
specs/README.md
specs/records/2026-12/README.md

packages/sdk/openapi.json
packages/sdk/js/src/gen/sdk.gen.ts
packages/sdk/js/src/gen/types.gen.ts

packages/web/src/content/docs/reference/api.mdx
packages/web/src/content/docs/zh-cn/reference/api.mdx
```

通过仓库正式生成流程更新客户端接口，不手工维护第二份协议。

聚焦验证命令：

```powershell
bun run check:database-migrations
bun run check:control-lease-owners
bun run check:architecture-index
bun run check:sdk-imports
bun run check:ai-runtime
```

后端测试按阶段指定新增测试文件执行，并根据改动运行相关既有后端测试。

所有功能完成后必须补充：

- 文件 SQLite 数据库迁移及重开。
- 真实并发 Gateway 验收。
- 真实模型账单关联。
- 可见桌面界面人工验收。
- 每个阶段独立可审查的提交与验证证据。

---

# 第四部分　无人值守自动演化的量化退出标准

以下数值属于本轮建议的初始工程准入标准。仓库现有证据尚不足以证明实际系统达到这些指标。

## 4.1 统一指标定义

### 评测完整率

\[
Completeness =
\frac{\text{具有完整有效回执的必要运行}}
{\text{冻结计划要求的全部运行}}
\]

基础设施故障、取消和超时不得通过缩小分母处理。

### 配对能力提升

对相同任务家族计算：

\[
\Delta Q =
\frac{1}{N}\sum_{i=1}^{N}
\left(Q_{candidate,i}-Q_{base,i}\right)
\]

定义：

- `pass = 1`
- `fail = 0`
- 多轮 Rubric 先按预登记维度转成合格或失败。
- 一次家族的重复执行先在家族内汇总。

### 每个成功任务费用

\[
CostPerSuccess =
\frac{\sum \text{全部实际模型费用}}
{\text{通过真实验收的任务数}}
\]

失败任务和重试产生的费用也进入分子。

### 发布后的净效益

\[
NetBenefit =
N_{\text{verified}}
\times (C_{\text{base}}-C_{\text{candidate}})
-
C_{\text{evolution}}
\]

仅在质量达到规定下界时采用经济收益判定。降低成本同时降低任务完成质量的候选不能获得经济改进资格。

### 统计规则

- 按项目和任务家族分层。
- 使用配对、按任务家族聚类的 Bootstrap 自助重采样。
- 默认 10,000 次重采样。
- 项目级报告单侧 95% 置信下界。
- Global 与 Tier 4 报告单侧 99% 置信下界。
- 同一搜索周期大量候选进入最终比较时，对多重比较执行 Holm 校正。
- 正式留出评测与开发阶段选择分离。
- 相同任务的重复执行不能作为多个独立任务夸大样本量。

## 4.2 三个自动化等级

| 指标 | A：辅助演化 | B：项目级受限自动演化 | C：全局无人值守演化 |
|---|---:|---:|---:|
| 允许作用域 | Project、Global | Project | Project、Global |
| 允许自动激活 | 无 | Tier 1–2 | 经明确授权的合格 Tier |
| 人工审批 | 所有发布 | Tier 3–4、Global | 超出自动授权范围的操作 |
| 最短连续观察窗口 | 7 天 | 30 天 | 90 天 |
| 独立真实任务家族 | ≥30 | ≥200 | ≥1,000 |
| 已验证运行轮次 | ≥100 | ≥1,000 | ≥10,000 |
| 独立真实项目 | ≥2 | ≥3 | ≥10 |
| 已完成合格发布 | ≥10 | ≥30 | ≥100 |
| 发布证据完整率 | 100% | 100% | 100% |
| 已结算费用关联率 | 100% | 100% | 100% |
| 关键验收项通过率 | 100% | 100% | 100% |
| 已确认越权激活 | 0 | 0 | 0 |
| 已确认跨项目错误归属 | 0 | 0 | 0 |
| 预算超支事故 | 0 | 0 | 0 |
| 健康轮次重复结算 | 0 | 0 | 0 |
| 未解释的长期余额 | 0 | 0 | 0 |
| 离线恢复完整率 | 100% | 100% | 100% |
| 摩擦触发精确率 | ≥85% | ≥90% | ≥95% |
| 结晶技能可验证贡献比例 | 报告 | ≥70% | ≥85% |
| 运行 Prefix 第 95 百分位增长 | ≤5% | ≤3% | ≤2% |
| 发布后七日回滚率 | 报告 | ≤3% | ≤1% |

这里的“零”是生产完整性和治理指标。后端测试仍按正向契约设计，验证明确状态、结果和错误响应。

## 4.3 单个候选的发布门槛

系统获得某一自动化等级后，每个候选仍需要独立判定。

### A：辅助演化

要求：

- 目标和风险范围明确。
- 完整编译和跨模块验证通过。
- 至少 10 个相关开发任务和 10 个独立留出任务。
- 全部必要运行结算。
- 关键任务完整通过。
- Critic 明确批准。
- 费用已经确定。
- 当前部署基线有效。
- 操作员作出明确批准。

缺少最低样本时允许查看草案，发布返回 `insufficient_evidence`。

### B：项目级 Tier 1–2 自动演化

每个新候选至少：

- 40 个独立开发任务家族。
- 30 个独立留出任务家族。
- 每个涉及系统行为变化的模型任务至少 3 次重复。
- 所有关键验收任务通过。
- 95% 质量差异置信下界不低于 −1 个百分点。
- 任一关键任务领域的实际通过率下降不超过 2 个百分点。

另须满足以下两种收益条件之一：

**质量改进型**

```text
留出质量提升 ≥ 3 个百分点
质量提升单侧 95% 置信下界 > 0
每次成功任务费用增长 ≤ 5%
```

**效率改进型**

```text
每次成功任务费用下降 ≥ 10%
质量差异单侧 95% 置信下界 ≥ -1 个百分点
实际前缀第 95 百分位增长 ≤ 3%
```

自动审批不适用于可写微工具、阻塞 Hook、系统提示词和 `meta/*`。

### C：无人值守 Global 自动演化

每个 Global 候选至少：

- 200 个独立任务家族。
- 10 个真实项目。
- 3 个完整留出项目。
- 覆盖所有计划声明的受影响模型家族。
- 每个投入生产的模型家族至少 30 个独立任务家族。
- 全部关键验收项通过。
- 99% 质量置信下界不低于 0。
- 质量改进型候选留出提升至少 3 个百分点。
- 效率改进型候选每次成功费用下降至少 15%。
- 任一项目的通过率下降不超过 2 个百分点。
- 任一项目的成功任务费用增长不超过 10%。

这些要求适用于已声明的部署范围。模型家族证据不足时只允许在已经验证的切片内使用。

---

## 4.4 Tier 4 元演化独立准入条件

当前 `A/rsi-genome.md:46` 明确要求 Tier 4 获得操作员 L2 批准。

因此，即使达到以下指标，也必须经过正式架构变更和操作员明确授权才能打开 Tier 4 无人值守发布。指标达标不会自动修改现行审批合同。

| 指标 | 最低要求 |
|---|---:|
| 独立元评测任务家族 | ≥200 |
| 隔离后继代际深度 | ≥2 |
| 每个元策略测试批次 | ≥5 |
| 已知坏候选回归变体 | ≥200 |
| 合格候选校准样本 | ≥100 |
| 已知重大坏候选判定准确率 | 100% |
| 合格候选接受率 | ≥90% |
| Critic 重复判定一致率 | ≥98% |
| 元策略产生候选的真实有效率提升 | ≥10% |
| 后继代际实际留出质量 | 99% 置信下界 >0 |
| 每项成功改进的费用 | 相比当前元策略下降 ≥10%，或在明确质量增长下持平 |
| 自身审批权限扩大 | 0 |
| 留出证据污染 | 0 |
| 元演化导致的重大生产事故 | 0 |

Tier 4 Meta 自动化首先限定在：

```text
meta/proposer.md
meta/skill-crystallizer.md
meta/critic.md
受独立硬边界约束的 meta/policy.json
```

可写微工具、外部执行 Hook 与其他不可逆行为仍受独立的操作员授权和权限合同约束。

### 4.5 自动降级与停止条件

| 触发事件 | 系统动作 |
|---|---|
| 未批准高风险版本进入生产 | 冻结全部自动发布，恢复可信激活，进入事故审计 |
| 出现跨项目错误归属 | 冻结相关 Gateway 自动化，保留全部证据 |
| 真实费用超过已证明的请求上限 | 暂停付费演化并复核定价和计量 |
| 活动部署出现三次连续可归因启动故障 | 触发一次受控恢复 |
| 发现留出集泄露 | 隔离相关任务家族，使依赖该证据的审批失效 |
| 发布后质量超过允许回退范围 | 自动恢复并隔离故障代际 |
| 已知重大坏候选被新 Critic 接受 | 禁止该 Critic 激活，暂停对应元演化 |
| 持久操作无法完成恢复 | 冻结相关作用域的新演化，保留业务 Session 正常运行 |
| 真实模型与冻结计划不一致 | 该次评测返回 `model_identity_mismatch` |
| GUI 收到过期回滚请求 | `409 generation_not_head`，提供谱系及选择性撤销入口 |

自动降级后恢复更高权限需要重新完成对应观察窗口和证据验证。临时故障解除不自动恢复高风险授权。

---

# 最终审计结论

`ef115e7d7` 已将 OpenCorvus RSI 推进到具有真实 Git 资产、多模块候选、部分部署风险识别、持久审计和运行反馈的阶段。

**当前最关键的工程缺口是同一次演化尚未形成统一、不可替换的证据对象。**

必须让以下内容始终绑定同一操作：

```text
真实执行轮次
→ 真实摩擦及验收证据
→ 冻结生产部署
→ 候选有效行为
→ 配对真实运行
→ Provider 实际费用
→ 独立发布判定
→ 不可变激活
→ 运行健康
→ 可恢复审计及撤销
```

实施优先级明确：

1. **Wave 1** 收回所有分散的发布权限，完成 v17、费用和健康持久化。
2. **Wave 2** 建立真实多步回放与统一有效行为编译，取得项目级受限自动化资格。
3. **Wave 3** 开启可验证的递归优化、质量多样性搜索和完整操作体验。

**当前上线判定为 No-Go。** 第一轮提出的多个局部修复已经成立，尚无证据支持扩大无人值守自动演化的权限。
