# 自进化（RSI）系统性算法审计、鲁棒性改进与全透明文档方案

> 日期：2026-12-19
> 状态：已落盘（待 Astra 实施与验收）
> 关联架构：[rsi-genome.md](../../current/architecture/rsi-genome.md)

## Recall

- **用户原始要求**：
  > 自计划要有系统性的算法，算法要进入文档，要对用户完全透明。梳理文档的过程中正好你可反思算法的合理性和鲁棒性。让astra改进
  （"自计划"为"自进化"口误。）
- **验收指标**：
  1. 完整梳理当前 OpenCorvus 自进化（Recursive Self-Improvement, RSI）端到端 10 阶段算法，识别出真实存在的数学合理性、统计显著性、防退化与工程鲁棒性缺陷；
  2. 将算法改进方案交由 Astra（`codex exec -m gpt-6.3-astra`）在核心后端（`packages/opencorvus/src/rsi/`）落地，并补充聚焦正向契约测试，独立验证全部 RSI 后端测试通过；
  3. 编写面向用户的**完全透明**中英文算法文档（`packages/web/src/content/docs/concepts/self-evolution-algorithm.mdx` 与 `packages/web/src/content/docs/zh-cn/concepts/self-evolution-algorithm.mdx`），注册至官网文档导航（`packages/web/astro.config.mjs`），并与 `expert-squads/evolution.mdx` 交叉引用；文档中的所有公式、阈值、状态机与安全护栏必须与改进后的真实源码 100% 一致；
  4. 通过官网构建检查与文档索引检查，完成按范围提交并推送至 `origin/main`。
- **硬约束**：
  - 严格遵守仓库 [AGENTS.md](../../../AGENTS.md)：单一事实源、禁止兼容层/双源/伪消息、后端仅写正向契约测试、严禁新增或运行任何 UI 自动化测试；
  - 严禁修改、覆盖或混入工作区中并行任务的未提交文件（特别是 `browser-use/**`、`server/routes/browser*.ts`、`rsi/eval-bank.ts`、`rsi/verifiers/*.ts` 等）。
- **已读核心代码与测试**：
  - 核心算法源码：`packages/opencorvus/src/rsi/{generalization,evaluation-plan,evaluator,quality-diversity,learning-queue,friction-collector,skill-attribution,skill-crystallizer,runtime-health,meta-evaluation,meta-regression-suite,runtime-curator,operator-policy,kernel-limits,invariant-verifier,publication-authority,revert,trace-projection,skill-exposure,genome-repo,evolution-engine,types}.ts`
  - 既有测试：`packages/opencorvus/test/rsi/{generalization,evaluation-plan,quality-diversity,skill-attribution,runtime-health,trigger-confidence,meta-evaluation,comprehensive-audit,deep-integration-audit}.test.ts`
  - 官网与架构文档：`packages/web/astro.config.mjs`、`packages/web/src/content/docs/expert-squads/evolution.mdx`、`specs/current/architecture/rsi-genome.md`。

---

## 一、当前自进化 10 阶段系统算法全景

OpenCorvus 的自进化架构建立在 **Immutable Kernel（不可变内核）** 与 **Mutable Harness Genome（Git 版本化可变基因组）** 分离之上，形成 10 阶段闭环算法：

1. **阶段 1 · 只观察运行事实采集与摩擦信号检测**（`occurrence.ts`、`friction-collector.ts`）：Session / Task / Mission 终态仅写入不可变 `observe` 事实、6 类结构化摩擦信号与前缀缓存退化检测，绝不直接触发进化。
2. **阶段 2 · 长期经验时间窗成熟度与置信度门控**（`learning-queue.ts`、`trace-projection.ts`）：Gateway 中枢按作用域（`project:<id>` / `global`）评估冷却窗（预设 24 小时，生产窗 $\ge 24\text{h}$ 强制要求跨日活跃与跨会话持久化）、最小运行次数（默认 15）、最小可复现信号（默认 4）及全局跨项目聚类门限（$\ge 5$ 项目）。
3. **阶段 3 · Gateway 中枢经验梳理与去噪决策**（`runtime-curator.ts`）：窗口成熟后汇总运行时摘要、摩擦聚类、技能因果归因、工作流模式与健康计数，流式调用中枢 Curator 决定 `noop`（仅推进水位线）或定向发起 `crystallize` / `evolve` / `prune`。
4. **阶段 4 · MAP-Elites 质量-多样性父代选择与多模块提案**（`quality-diversity.ts`、`evolution-engine.ts`、`skill-crystallizer.ts`）：在同对比队列（Comparison Cohort）内按 `(领域, 效率档位, 模型族)` 维护质量、成本、前缀长度三维度 Pareto 精英，并选择搜索父代生成候选补丁。
5. **阶段 5 · 风险分级、静态不变量与跨模块契约校验**（`generation-basis.ts`、`invariant-verifier.ts`、`genome-repo.ts`）：计算风险等级 T1–T4、校验内置工具默认保护、禁止策略自扩张（`policy_self_expansion`）、检查技能/微工具/Hook 依赖图闭合与重复指令块（Jaccard > 0.85 告警 / 精确重复拦截），并通过 Smoke Boot 与专家团运行时装载校验。
6. **阶段 6 · 冻结计划与配对 A/B 隔离回放评测**（`evaluation-plan.ts`、`evaluator.ts`、`skill-exposure.ts`）：对 `base` 与 `candidate` 在独立临时工作区按随机化顺序执行重复配对实验（常规 $R=3$，T3–T4 / Meta / 隔离样本 $R=5$），同步检验干预证据（Skill 实际加载与依赖使用、Micro-Tool 实际调用）与 P95 前缀预算（T1–T2 增幅 $\le 3\%$，单次增量 $\le 512$ tokens）。
7. **阶段 7 · 统计泛化、独立 Critic 审查与两级发布门控**（`generalization.ts`、`publication-authority.ts`、`evolution-engine.ts`）：
   - 辅助审批（L2）：至少 10 个开发任务族 + 10 个独立留出（Holdout）任务族 + 独立 Critic 批准；
   - 项目自动激活（T1–T2，需显式授权）：至少 40 开发 + 30 留出任务族，质量路径（留出均值提升 $\ge 3\text{pp}$、单侧 95% Bootstrap 下界 $> 0$、单次成功成本增幅 $\le 5\%$）或效率路径（单次成功成本降幅 $\ge 10\%$）；
   - 全局晋升（Global）：$\ge 5$ 个独立项目、$\ge 3$ 个任务族、每项目 $\ge 10$ 次且 $\le 35\%$ 占比、$\ge 2$ 个未见留出项目、两级聚类 Bootstrap 单侧 99% 下界 $\ge 0$。
8. **阶段 8 · 深度 2 双臂元进化与不可变 Critic 回归集**（`meta-evaluation.ts`、`meta-regression-suite.ts`）：修改 `meta/*` 时执行 300 题不可变 Critic 回归测试（200 对抗/不完整题 100% 精准识别、100 有效题 $\ge 90\%$ 通过、双次复评一致性 $\ge 98\%$），并在隔离预算下对 `base` 与 `candidate` 元策略执行深度 2 的后代演进对比。
9. **阶段 9 · 技能因果归因、消融实验与生命周期治理**（`skill-attribution.ts`、`skill-crystallizer.ts`）：记录加载与验证归因，通过配对消融（`ablate`）移除目标技能及其独占微工具/Hook，衡量真实因果贡献 $\Delta$ 以决定晋升或剪枝。
10. **阶段 10 · 运行态健康熔断与依赖闭包选择性回退**（`runtime-health.ts`、`revert.ts`、`publication-authority.ts`）：基于归属到精确激活版本（`activation_id`）的结构化故障触发自动回退至最近已知良好版本（Last Known Good）；人工选择性撤销（`/revert`）通过完整依赖闭包检测冲突，冲突返回 `409 revert_dependency_conflict`，无冲突生成逆向候选重新走标准验证。

---

## 二、算法合理性与鲁棒性深度反思（发现的 9 项真实缺陷）

在逐行核对上述 10 阶段源码、对照统计理论与工程边界后，发现以下 **9 项实质性算法缺陷**（每项均有精确源码证据，绝非表面修饰）：

| 编号 | 所在模块与源码位置 | 缺陷现象与根因 | 影响与风险 | 改进后的系统性算法 |
| --- | --- | --- | --- | --- |
| **A1** | `evaluation-plan.ts:187`<br>`evaluator.ts:266`<br>`generalization.ts:176` | **“全对或否决”僵化判定杀死难题增量进化**：`candidate.some(r => r.state === "fail")` 及 `m.candidate !== m.repeats` 要求候选版本在**每一个**任务族上都 100% 通过，即便 `base` 在高难度 `stable_failure_sample` 任务族上原本就失败。 | 若评测集含 10 个基线失败难题，候选修复其中 8 个（+80% 增益）且零退化，仅 2 个未解，仍会被误判为 `regressed` 而直接拒收。 | **单调无退化 + 净增益分离**：单族内仍强制确定性（`base` / `candidate` 各自重复结果一致，否则 `flaky`），但将回归严格定义为 `candidatePasses < basePasses`（已解决任务零退化！），允许 `base=0, candidate=0` 计为中性 `0` 而非回归，同时在 `projectBenefit` 中要求 `candidatePasses >= basePasses` 且候选总通过数 $> 0$。 |
| **A2** | `evaluation-plan.ts:146-154` | **跨代基线污染导致健康样本被永久误判 `flaky`**：历史 `base` 校准查询仅按 `m.revision_id` 取最近 10 次，未按 `baseTreeOID` / 模型 / 运行时 / 校验器版本过滤。 | 第 1 代基线失败、第 2 代进化修复后变为稳定通过，最近 10 次 `base` 记录混含 `pass` 与 `fail`，触发 `min(pass, fail) >= 2`，把完全确定性的好样本永久隔离为 `quarantined`。 | **同环境同基线校准作用域**：连接 `rsi_evaluation_plan` 并限定 `baseTreeOID`、`modelProviderID`、`modelID`、`apiModelID`、`runtimeProfileID`、`verifierRevision` 完全一致的历史 `base` 记录才计入同一基线稳定性判定。 |
| **A3** | `generalization.ts:20-36, 79-88, 184-193` | **三处统计泛化漏洞**：(1) `projectBenefit` 汇总 `hot` + `holdout` 计算单次成功成本，可见 `hot` 训练集省成本可掩盖 `holdout` 成本上升甚至骗过 `efficiency` 自动激活；(2) `generalization` 合并所有项目算 `gain` / `lower99`，未要求未见 `holdout` 项目单独非退化（3 个训练项目大涨可掩盖 1 个未见项目退化）；(3) `lowerBound` 使用全局固定 `seed = 17` 弱 LCG，不同候选共享完全相同的伪随机序列。 | 存在过拟合训练集的成本幻觉、跨项目负迁移风险，以及多候选复用相同重采样序列的统计相关性偏差。 | (1) **Holdout 隔离成本验证**：`efficiency` 路径要求 `holdout` 集单次成功成本同样满足 $\le (1 - 0.10) \times \text{baseHoldoutCost}$（且总体亦满足），`quality` 路径在 `holdout` 有基线通过时同样约束 `holdout` 单次成功成本增幅 $\le 5\%$；(2) **Global 未见项目护栏**：显式计算 `holdoutGain` 与 `minHoldoutGain`，强制要求 `holdoutGain > 0` 且 `minHoldoutGain >= 0`（无任何未见项目退化）；(3) **确定性域隔离 Mulberry32 重采样**：按 `bundleOID` 与样本内容派生 FNV-1a 32-bit 种子驱动 Mulberry32，既 100% 可复现又消除跨候选种子相关。 |
| **A4** | `quality-diversity.ts:175-182`<br>`evolution-engine.ts:175-177` | **MAP-Elites 跨环境盲轮询父代**：`cohorts()` 严格隔离了不同 `verifierRevision` / `runtimeProfileID` / `modelID` 的对比队列，但 `parent()` 却把所有历史队列拍平后按 `cycle % cells.length` 盲目轮询，既可能选中旧运行时/旧模型族的过时祖先，又缺乏探索-利用权衡。 | 进化会在已淘汰环境或已被反复试错失败的死胡同精英上浪费宝贵算力与预算。 | **环境优先 + UCB1 质量-多样性父代选择**：保持 `archive()` 严格同队列公平对比；升级 `parent(..., env?)` 优先筛选匹配当前运行环境（`runtimeProfileID` / `modelID` / `apiModelID` / `verifierRevision` / `factoryRevision`）的精英队列，并基于 SQL 真实子代派生次数 $n(e)$ 计算确定性 UCB1 评分：$\text{score}(e) = f(e) + \sqrt{\frac{2\ln(N+2)}{n(e)+1}}$（其中 $f(e) \in [0,1]$ 为质量、增益、成本比与前缀比的归一化复合适应度），按需兼顾高适应度利用与低探索度利基覆盖。 |
| **A5** | `skill-attribution.ts:58-70`<br>`skill-crystallizer.ts:351-368` | **纯指导型技能归因死锁 + 单样本误剪枝**：(1) `associate()` 仅将技能加载关联到 `required_tools` 列表中的工具调用，导致 `required_tools: []` 的流程/清单型纯指导技能永久 `associations = 0, winRate = null`，永远无法晋升；(2) `listSkills()` 对单个配对消融样本（`pairedSamples = 1`）就立即判为 `prune_candidate`，且无置信区间下界防小样本虚高。 | 最佳实践类纯指导技能被困在 `experimental` 死胡同；一次偶发评测波动即可误杀有效技能。 | (1) **纯指导技能回执归因**：当 `required_tools` 为空时，将加载事件关联至同一 occurrence 中紧随其后的验证回执（`x.seq > row.seq && x.verification`）；(2) **最小消融样本数 + 95% Wilson 下界**：要求 `pairedSamples >= KernelLimits.regularRepeats`（至少 3 个配对样本）才允许判定 `prune_candidate` 或通过因果晋升；引入 95% Wilson 置信下界 $p_{\text{lower}}(\text{wins}, n, z=1.96) \ge 0.5$ 作为晋升附加护栏，防止 1/1 小样本偶然胜率触发晋升。 |
| **A6** | `genome-repo.ts:775-779`<br>`runtime-health.ts:43-56` | **熔断器仅看连续失败，漏过 50% 间歇性结构故障**：单个 `verified` 轮次即清零失败计数，若坏版本导致“败、胜、败、胜、败、胜”的 50% 结构性故障率，熔断器永远不会触发。 | 间歇性破坏 Hook、技能契约或部分角色提示词的坏基因组会持续伤害生产会话。 | **双轨熔断（连续失败 + 滑动窗口结构故障率）**：保留原有连续失败计数 `failures >= max` 与完整性 1 次即熔断，新增近 $W = 2 \times \text{max}$ 次可归因轮次（仅计 `verified` + 4 类结构故障 `boot`/`resolve`/`contract`/`hook`，排除外部 `provider`/`sandbox`/`cancel`）的滑动窗口检查：当窗口内结构故障次数 $\ge \text{max}$（即故障率 $\ge 50\%$ 且达到绝对故障次数下限）时同样触发自动熔断回滚至最近已知良好版本。 |
| **A7** | `friction-collector.ts:27-50` | **缓存退化检测未排序、未防未来时间戳、MAD 尺度未正态归一化且单点基准易抖动**：(1) 假定 `samples` 已按 `at` 排序且接受 `s.at > latest.at`；(2) `3 * mad` 未乘正态一致系数 `1.4826`（标准稳健 $3\sigma$ 为 $3 \times 1.4826 \times \text{MAD}$）；(3) `prefixDelta` 仅用单点 `group.at(-4).prefix` 相减，若该单点异常则失真。 | 乱序采集或单点前缀抖动会导致误报/漏报，统计门槛不具正态可解释性。 | 过滤 `0 <= latest.at - s.at <= 14d` 后按 `at` 稳定升序排序；定义稳健标准差 $\hat{\sigma}_{\text{MAD}} = 1.4826 \times \text{MAD}$；判定条件为最近 3 次样本均满足 $\text{center} - r_t \ge 0.15 - \varepsilon$ 且 $\text{center} - r_t > 3\hat{\sigma}_{\text{MAD}} + \varepsilon$；`prefixDelta` 改用 `latest.prefix - median(stable.prefixes)`。 |
| **A8** | `learning-queue.ts:95`<br>`runtime-curator.ts:190, 233-241` | **UTC 午夜割裂单次工作会话 + 长窗聚类无时间衰减**：(1) `date(at_ms/1000, 'unixepoch')` 在东八区（UTC+8）会把同一天早上 07:55 与 08:05 的 10 分钟连续工作割裂为“2 个活跃日”；(2) 聚类排序仅按总次数降序，多日窗口中早期已解决的旧尖峰会压过近期新爆发的高频摩擦。 | UTC+8 用户单次晨间会话误过跨日门槛；长窗口（如 7–30 天）中 Curator 上下文被陈旧聚类占满。 | (1) **锚定 24 小时活跃日桶**：以窗口首条成功记录 `first_at_ms` 为锚点计算 `CAST((at_ms - first_at_ms) / 86400000 AS INTEGER)` 的去重桶数，彻底消除跨时区午夜切分，且在全球任意时区 CI 上 100% 确定一致；(2) **指数时间衰减聚类排序**：以半衰期 $T_{1/2} = 72\text{h}$ 计算衰减权重 $w(\Delta t) = 2^{-\Delta t / 72\text{h}}$，按衰减加权分优先排序并保留原始频次供透明展示。 |
| **A9** | `meta-evaluation.ts:233` | **元进化中 Critic 否决导致整条操作抛错中止**：评估 `meta/critic.md` 变更时，某臂的 Critic 拒绝其 depth-1 提案直接 `throw evaluation_incomplete`，而非按“该臂弃权（返回 `null`）”记录结构化结果。 | 导致正常对照实验异常中断，无法保留两臂变更计数与清晰拒绝原因。 | 将 `verdict.verdict !== "approved"` 改为返回 `null`（视作该臂消耗一次提案机会的弃权），由 `pairedSuccessors` 正常归结为 `insufficient` 并完整记录 `changes` 与 `regression` 报告。 |

> **刻意保留的安全边界（确认合理、不做放宽）**：
> - Gateway 自动巡检默认仍将 `maxTier` 锁定在 `2`（T3 核心提示词、T4 元策略/高危 Hook/可写工具须由用户显式发起并经过 L2 审批），避免无人值守自动巡检触碰高风险层；
> - `allowBuiltinToolEvolution` 默认 `false`（内置系统工具如 `bash`/`read`/`edit` 默认受保护，仅允许显式授权修改或删除已有覆盖回到出厂态）。

---

## 三、实施与交付计划

1. **Astra 后端算法升级（`packages/opencorvus/src/rsi/`）**：
   - 委托 `gpt-6.3-astra` 按上表 A1–A9 精确升级：
     - `packages/opencorvus/src/rsi/evaluation-plan.ts`（A1, A2）
     - `packages/opencorvus/src/rsi/evaluator.ts`（A1）
     - `packages/opencorvus/src/rsi/generalization.ts`（A1, A3）
     - `packages/opencorvus/src/rsi/quality-diversity.ts` & `packages/opencorvus/src/rsi/evolution-engine.ts`（A4）
     - `packages/opencorvus/src/rsi/skill-attribution.ts` & `packages/opencorvus/src/rsi/skill-crystallizer.ts`（A5）
     - `packages/opencorvus/src/rsi/genome-repo.ts` & `packages/opencorvus/src/rsi/runtime-health.ts`（A6）
     - `packages/opencorvus/src/rsi/friction-collector.ts`（A7）
     - `packages/opencorvus/src/rsi/learning-queue.ts` & `packages/opencorvus/src/rsi/runtime-curator.ts`（A8）
     - `packages/opencorvus/src/rsi/meta-evaluation.ts`（A9）
   - 同步更新受旧契约影响的既有测试（如 `generalization.test.ts`、`deep-integration-audit.test.ts` 中 J5），并新增正向契约测试文件 `packages/opencorvus/test/rsi/algorithm-robustness.test.ts` 覆盖 A1–A9 全部数学性质与边界条件。
2. **独立复验**：
   - 审查 Astra 全部 diff，确认零并行文件污染；
   - 独立执行全部 RSI 测试套件（含新增 `algorithm-robustness.test.ts`），确认 100% 通过。
3. **全透明双语用户文档落地（`packages/web/`）**：
   - 新增英文文档：`packages/web/src/content/docs/concepts/self-evolution-algorithm.mdx`
   - 新增中文文档：`packages/web/src/content/docs/zh-cn/concepts/self-evolution-algorithm.mdx`
   - 在 `packages/web/astro.config.mjs` 的 `Concepts` / `概念` 侧边栏注册 `concepts/self-evolution-algorithm`，并在 `expert-squads/evolution.mdx` 补充交叉链接；
   - 运行官网构建验证（`packages/web` build）与仓库文档检查。
4. **验收记录与提交推送**：
   - 将 Astra 实施结果、测试数据与文档构建结果补录至本文档第 4 节，按范围提交并推送至 `origin/main`。

---

## 四、实施与独立验收结果（2026-12-19）

1. **Astra (`gpt-6.3-astra`) 算法改进落地**：
   - 覆盖 13 个核心源码文件（`evaluation-plan.ts`、`evaluator.ts`、`generalization.ts`、`quality-diversity.ts`、`evolution-engine.ts`、`skill-attribution.ts`、`skill-crystallizer.ts`、`genome-repo.ts`、`runtime-health.ts`、`friction-collector.ts`、`learning-queue.ts`、`runtime-curator.ts`、`meta-evaluation.ts`），完整实施 A1–A9 全部算法升级，零并行文件触碰，零数据库 schema 或 OpenAPI 契约漂移；
   - 新增正向契约测试套件 `packages/opencorvus/test/rsi/algorithm-robustness.test.ts`（13/13 通过），并同步更新 `generalization.test.ts`、`deep-integration-audit.test.ts`（J5）、`comprehensive-audit.test.ts`（E5、B2+C4）与 `occurrence-settlement.test.ts`（A7 中位前缀基准）以对齐升级后的算法契约。
2. **独立复验结果**：
   - 15 套 RSI 后端测试全量运行：`120 pass, 0 fail, 863 expect() calls`（363.13s）；
   - `bun run --cwd packages/opencorvus typecheck`：退出码 0（0 错误）；
   - `bun run check:architecture-index`：通过（21 份当前文档全部有效）；
   - `bun run docs:check`：通过（459 ops, 28 groups）。
3. **全透明双语用户文档与官网构建验证**：
   - 新增 [self-evolution-algorithm.mdx](../../../packages/web/src/content/docs/concepts/self-evolution-algorithm.mdx)（英文）与 [self-evolution-algorithm.mdx](../../../packages/web/src/content/docs/zh-cn/concepts/self-evolution-algorithm.mdx)（简体中文），完整公开十阶段算法、全部公式、门限与安全护栏；
   - 注册至 `packages/web/astro.config.mjs` 的 `Concepts` / `概念` 导航，并在中英文 `expert-squads/evolution.mdx` 添加双向交叉链接；
   - `bun run --cwd packages/web astro -- check && bun run --cwd packages/web astro -- build`：退出码 0，生成 `/concepts/self-evolution-algorithm/index.html` 与 `/zh-cn/concepts/self-evolution-algorithm/index.html` 并完成 372 页 Pagefind 检索索引构建。

