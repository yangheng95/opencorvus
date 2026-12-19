# 自进化多任务置信度触发、冷却周期与防高频盲改治理方案

> 日期：2026-12-19
> 工作树：`d:\myhexin-local\opencorvus-rsi-genome`（分支：`feat/rsi-native-gateway-genome`）
> 影响范围：`packages/opencorvus/src/rsi/{types,operator-policy,learning-queue,genome-repo,gateway-daemon,evolution-engine,skill-crystallizer}.ts`、`packages/opencorvus/test/rsi/`、`packages/overlay/src/components/settings/RsiGenomePanel.tsx`、`packages/overlay/src/styles/surfaces/settings.css`、`packages/overlay/src/i18n/{zh-CN,en-US}.json`、`specs/current/architecture/rsi-genome.md`

## Recall

- **用户原始要求**：
  - 「而且进化是要根据多次任务或者运行时记录触发进化，不然频繁进化，没有置信度就是乱改」
- **验收指标**：
  1. **消除单次触发与高频空转**：
     - 项目自动学习（`enqueueLearning`）不得在单次任务/会话（`n = 1`）完成后即触发技能沉淀或演化；必须同时满足：无在途演化与无待审批版本、冷却窗口已过、自上次自动演化以来已累积足够多的独立终态运行轮次（覆盖 `Session` / `Task` / `Mission` 全部生产入口）、存在新增摩擦信号，以及累计具备多轮次置信度的合格开发样本/摩擦证据。
     - 全局定时演化（`GatewayRsiDaemon.runScheduledMaintenance`）不得在历史旧聚类上每 30 分钟无限重复触发；必须经由同一套 `assessAutoEvolutionTrigger` 校验冷却周期、无在途/待审批阻塞、新增跨项目运行轮次以及自上次自动演化之后仍有新到达记录的跨项目摩擦聚类与合格开发样本。
  2. **多轮次联合提炼**：
     - 自动触发的 `crystallize` 不得强行钉死到单个 `sessionID` / `occurrenceID`，必须把作用域内已累积的多轮合格开发证据聚合提供给 `SkillCrystallizer`，确保提炼出跨轮复现的稳健经验而非单次过拟合。
  3. **单一策略源与内核硬下限**：
     - 在 `OperatorPolicy`（`rsi_genome_pointer.policy` JSON，无需数据库迁移）中统一维护触发阈值与冷却配置：`minTriggerOccurrences`（默认 `5`，内核下限 `3`）、`minTriggerSignals`（默认 `3`，内核下限 `2`）、`cooldownHours`（默认 `6`，内核下限 `1`）；企图低于内核下限的策略更新返回 `403 operator_policy_denied`。
     - 通过 `RsiPointerSummary` 暴露 `triggerPolicy` 与实时 `triggerReadiness`（由同一后端评估函数计算，零影子状态）。
  4. **可视化置信度进度与阈值治理**：
     - 在自进化页面「治理与安全策略」卡片中展示实时触发就绪状态（等待累积记录 / 信号置信度不足 / 冷却中 / 已有待审批版本 / 运行中 / 已满足触发条件）、当前计数（如 `新增任务/会话记录 X / 5 · 多轮有效信号 Y / 3 · 冷却周期 6 小时`）及可保存的阈值配置表单，中英文完全对齐。
  5. **正向契约测试、全仓门禁与可见 GUI 视觉复核**：
     - 覆盖：单次/不足次运行记录拦截、多轮次累积 + 信号达标后成功触发、触发后冷却期与在途/待审批拦截、并行结算幂等防双发、多项目严格隔离、全局旧聚类不重复触发、低于内核下限返回 `403 operator_policy_denied`；全部通过根仓 10 项门禁、SDK 重生成、前后端类型检查与构建，以及可见 GUI 浏览器实拍审图。
- **硬约束**：
  - 严守 `AGENTS.md`：按共享触发机制横向审计全部生产入口（`Session`、`Task`、`Mission`）、正常与终态、重启恢复、串并行与多项目隔离；绝不触碰主工作树 `d:\myhexin-local\opencorvus`；单一事实源、仅写正向契约测试、不新增/运行任何 UI 自动化测试、禁止 `--no-verify`。
- **已读资料与全仓搜索结果**：
  - 已通读 `learning-queue.ts`、`occurrence.ts`、`friction-collector.ts`、`trace-projection.ts`、`eval-bank.ts`、`gateway-daemon.ts`、`operator-policy.ts`、`publication-authority.ts`、`evolution-engine.ts`、`skill-crystallizer.ts`、`operation-store.ts`、`generalization.ts` 及 `occurrence-settlement.test.ts`。

---

## 一、横向审计：共享自动触发机制的系统性根因

| 触发入口 | 当前缺陷现象 | 控制流与数据根因 |
| --- | --- | --- |
| **1. `learning-queue.ts` (`enqueueLearning`)** | 单次会话/任务出现 1 次摩擦即立刻入队自动 `crystallize`，连续 5 个任务会连续触发 5 轮演化 | SQL 仅校验单条 `o.idem = id` 存在 1 条摩擦和 1 个热样本；无独立轮次计数、无多轮信号置信度门禁、无冷却窗口、无在途/待审批阻塞检查 |
| **2. `evolution-engine.ts` + `skill-crystallizer.ts`** | 自动沉淀只盯着单次会话/轮次，容易把偶发修正写进技能 | `enqueueLearning` 把单一 `sessionID` 和 `occurrenceID` 写进自动请求，`evolution-engine.ts:145` 又传给 `developmentEvidence(...)` 过滤掉了其他已累积轮次 |
| **3. `gateway-daemon.ts` (`runScheduledMaintenance`)** | 一旦历史上出现过跨 5 项目的摩擦聚类，每 30 分钟就会重复触发一轮全局演化 | `listFrictionClusters` 未按上次自动演化水位线过滤新鲜事件；`idempotencyKey` 仅按 30 分钟时间桶递增，未检查冷却期、未检查新增运行轮次、也未检查 `staged` 或在途操作 |
| **4. `operator-policy.ts` / `RsiGenomePanel.tsx`** | 操作者看不到进化为何等待或何时触发，也无法治理触发门槛 | 缺乏单一 `triggerPolicy` 与 `triggerReadiness` 权威投影 |

---

## 二、单一权威实施方案

1. **统一策略字段与内核硬下限（`operator-policy.ts`、`types.ts`）**：
   - `OperatorPolicy` 新增可选字段：`minTriggerOccurrences?: number`、`minTriggerSignals?: number`、`cooldownHours?: number`。
   - `evolutionLimits` 固化内核硬下限与默认值：
     - `minTriggerOccurrences: 3`（默认 `5`，上限 `200`）
     - `minTriggerSignals: 2`（默认 `3`，上限 `100`）
     - `minCooldownHours: 1`（默认 `6`，上限 `168`）
   - `resolveTriggerPolicy(operator)` 统一归一化当前作用域触发策略；`updatePolicy` 校验低于内核下限时抛出 `RsiDomainError("operator_policy_denied")`。
2. **单一触发置信度与冷却评估器（`learning-queue.ts`）**：
   - `assessAutoEvolutionTrigger(db, scopeKey, now)` 成为唯一触发裁决入口，供 `enqueueLearning`、`runScheduledMaintenance`、`GatewayRsiDaemon.submit`（当 `automatic && mode !== "prune"`）以及 `GenomeRepository.getPointerSync` 共同调用：
     - 检查 `factoryMode` 与 `autoEvolveEnabled`；
     - 检查作用域内无在途 `evolve`（`queued`/`running`/`cancelling`/`reconciling`）且无 `staged` 待审批版本；
     - 计算上次非取消自动演化时间 `lastAutoEvolutionAt`（水位线 `sinceMs = lastAutoEvolutionAt ?? 0`）与冷却到期时间 `nextEligibleAt`；
     - 统计自 `sinceMs` 以来该作用域内新增独立终态 `observe` 轮次数 `newOccurrences`（统一覆盖 `Session`、`Task`、`Mission`，严格排除回放项目并按 `project:<id>` 隔离）；
     - 统计具备多轮置信度的有效摩擦/合格开发样本数 `recurringSignals` 与自 `sinceMs` 以来的新鲜摩擦事件数 `freshSignals`（项目级要求 `newOccurrences >= minOccurrences`、`freshSignals >= 1`、`recurringSignals >= minSignals`；全局级额外要求存在 `latestAt > sinceMs` 且覆盖 `>= requiredProjects` 项目的跨项目聚类及全局合格开发样本 `>= minSignals`）；
     - 冷却窗口未满时返回 `cooldown_active`，轮次不足返回 `insufficient_occurrences`，多轮信号或跨项目置信度不足返回 `insufficient_signal_confidence` / `insufficient_cross_project_clusters`。
   - `scheduleAutomaticEvolution(db, { scope, projectID, mode, now })` 在同一 `Database.immediateTransaction` 中完成 `assessAutoEvolutionTrigger` 校验与原子入队，杜绝并行任务结算的竞争双发。
   - `enqueueLearning(db, id)` 复用 `scheduleAutomaticEvolution(db, { scope: "project", projectID, mode: "crystallize" })`，且不再将请求锁死到单一 `sessionID`/`occurrenceID`。
   - `GatewayRsiDaemon.runScheduledMaintenance()` 同时评估全局范围与各开启自动学习的项目范围（复用 `scheduleAutomaticEvolution`），彻底消除 30 分钟旧聚类空转。
3. **多轮次联合技能沉淀（`evolution-engine.ts`、`skill-crystallizer.ts`）**：
   - `SkillCrystallizer.propose` 仅在显式指定 `sessionID`/`occurrenceID` 时做单轮过滤；自动触发时传全作用域已累积的多轮 `developmentEvidence`，并汇总多轮 `evidenceRefs`（去重上限 16）。
4. **前端置信度进度与阈值治理（`RsiGenomePanel.tsx`、`settings.css`、`zh-CN.json`、`en-US.json`）**：
   - 在「治理与安全策略」卡片中新增「多任务触发置信度与冷却周期」行：展示实时状态徽章、当前累积进度（新增任务/会话数、有效信号数、冷却状态/下次最早触发时间、全局跨项目数）以及 3 项可调阈值（最少任务数 / 最少信号数 / 冷却小时数）+ 保存按钮。
   - 更新 `specs/current/architecture/rsi-genome.md` 记录多轮次置信度触发与冷却契约。

---

## 三、验证计划

1. 新增正向契约测试文件 `packages/opencorvus/test/rsi/trigger-confidence.test.ts`，覆盖：
   - 1–2 次任务与单次摩擦不触发（返回 `insufficient_occurrences` / `insufficient_signal_confidence`）；
   - 累积 5 次跨 Session/Task/Mission 运行记录 + 3 个独立合格开发摩擦信号后精准触发 1 次多轮 `crystallize`（且不绑定单一 `occurrenceID`）；
   - 触发后在途期间返回 `operation_in_flight`，完成后进入 6 小时冷却窗口返回 `cooldown_active`，且新项目完全隔离；
   - 历史跨项目旧聚类在无新增记录时不重复触发全局定时演化；
   - 尝试设置低于内核下限（如 `minTriggerOccurrences: 1`、`minTriggerSignals: 1`、`cooldownHours: 0`）返回 `403 operator_policy_denied`；合法自定义阈值更新后立即生效。
2. 执行 `bun ./script/generate.ts`、全部 10 项根仓门禁、`packages/opencorvus` 全部相关 RSI 测试与 `typecheck`、`packages/overlay` 的 `check:i18n`、`check:css-tokens`、`typecheck`、`build`。
3. 运行 Node.js 有界面 Playwright（`headless: false`）实拍浅/深 × 中/英截图，人工确认新治理行、进度计数与阈值控件排版清晰无拥挤。

---

## 四、实施与验收记录

### 1. 代码与契约交付清单
- **策略与接口契约**：
  - `packages/opencorvus/src/rsi/types.ts`：新增 `RsiTriggerPolicySchema`、`RsiTriggerReadinessReasonSchema`、`RsiTriggerReadinessSchema`，扩展 `RsiPointerSummarySchema`（新增 `triggerPolicy`、`triggerReadiness`）与 `RsiPolicyUpdateRequestSchema`（新增 `minTriggerOccurrences`、`minTriggerSignals`、`cooldownHours`）。
  - `packages/opencorvus/src/rsi/operator-policy.ts`：在 `OperatorPolicy` 与 `evolutionLimits` 中落地单一触发阈值策略与内核硬下限（`minTriggerOccurrences` 下限 3 / 默认 5 / 上限 200、`minTriggerSignals` 下限 2 / 默认 3 / 上限 100、`cooldownHours` 下限 1 / 默认 6 / 上限 168），低于内核下限抛出 `403 operator_policy_denied`；新增 `resolveTriggerPolicy(...)`。
- **共享置信度与冷却触发门禁**：
  - `packages/opencorvus/src/rsi/learning-queue.ts`：落地唯一权威 SQL 评估函数 `assessAutoEvolutionTrigger` 与事务原子调度函数 `scheduleAutomaticEvolution`；重构 `enqueueLearning` 彻底消除 `n = 1` 单轮触发，不再在自动请求上绑定单一 `sessionID` / `occurrenceID`。
  - `packages/opencorvus/src/rsi/genome-repo.ts`：在 `getPointerSync` 中实时投影 `triggerPolicy` 与 `triggerReadiness`。
  - `packages/opencorvus/src/rsi/gateway-daemon.ts`：重构 `runScheduledMaintenance()`，对全局范围与开启自动学习的项目范围统一经由 `scheduleAutomaticEvolution` 在租约保护和立即事务内裁决入队，并在 `submit("evolve", ...)` 为 `automatic === true && mode !== "prune"` 增加准入保护。
- **多轮次联合技能提炼**：
  - `packages/opencorvus/src/rsi/evolution-engine.ts` 与 `packages/opencorvus/src/rsi/skill-crystallizer.ts`：自动 `crystallize` 取消单次会话/轮次过滤（通过显式可选 `filterSessionID` 区分手动单轮与自动全量多轮聚合），汇总多轮合格开发证据与去重 `evidenceRefs`（上限 16）。
- **SDK、文档与架构**：
  - 执行 `bun ./script/generate.ts` 同步生成 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/{types,sdk}.gen.ts` 与 `packages/web/src/content/docs/{,zh-cn/}reference/api.mdx`。
  - 更新 `specs/current/architecture/rsi-genome.md`、`specs/README.md` 与 `specs/records/2026-12/README.md`。
- **前端界面与多语言**：
  - `packages/overlay/src/components/settings/RsiGenomePanel.tsx`、`packages/overlay/src/styles/surfaces/settings.css`、`packages/overlay/src/i18n/{zh-CN,en-US}.json`：在「治理与安全策略」卡片中新增「多任务触发置信度与冷却周期」（`data-ui="rsi-trigger-cadence-row"`），展示实时状态徽章、累积计数与可保存的 3 项阈值输入；全量复用语义令牌并通过 i18n / CSS 令牌校验。
  - **可见 GUI 实测中发现并当场修复的缺陷**：`triggerValues = createMemo(...)` 初版声明位于 `activePointer = createMemo(...)` 之前，触发 SolidJS 同步求值 TDZ（Temporal Dead Zone，暂时性死区）`ReferenceError`；已移至 `activePointer` 与 `budgetValue` 之后、重新构建并再次实拍确认 `pageErrors: []`。

### 2. 验证证据
- **定向后端正向契约测试（全部通过，24/24）**：
  - `packages/opencorvus/test/rsi/trigger-confidence.test.ts`：**3 pass, 0 fail（21 assertions）**（覆盖单次/不足次拦截、5 轮次跨 Session/Task/Mission + 3 独立信号触发且不钉死单一会话、在途拦截、6 小时冷却、多项目隔离、冷却后无新记录不空转、待审批阻塞、全局历史旧聚类不重复触发、全局新鲜跨项目聚类就绪、低于内核下限 403 `operator_policy_denied` 与自定义阈值持久化）。
  - `test/rsi/publication-authority.test.ts`（6 pass）、`test/rsi/occurrence-settlement.test.ts`（3 pass）、`test/rsi/meta-evaluation.test.ts`（2 pass）、`test/rsi/invariant-verifier.test.ts`（10 pass）。
- **根仓 10 项门禁（全部 exit=0）**：
  - `check:database-migrations`（`OCV2` v19）、`check:control-state-redundancy`（57 tables）、`check:control-lease-owners`（18 owners / 25 acquire sites）、`check:module-topology`（1,309 modules / 7,476 runtime edges / 0 new SCCs）、`check:package-topology`、`check:architecture-index`（21 docs）、`api:routes-check`（38 files）、`docs:check`（423 ops / 27 groups）、`check:sdk-imports`、`check:ai-runtime`。
- **前后端检查与构建（全部 exit=0）**：
  - `packages/opencorvus`: `typecheck` 通过。
  - `packages/overlay`: `check:i18n`（2 locales / 4,827 top-level keys）、`check:css-tokens`（13,965 references / 0 violations）、`typecheck`、`build`（含 `check:renderer-surface`）全部通过。
- **可见 GUI 浏览器实拍复核（Node.js Playwright，`headless: false`，1440×900，隔离后端 `127.0.0.1:4198`）**：
  - 人工审阅浅色中文（`02-rsi-panel-light-zh.png`）、深色中文（`06-rsi-dark-zh.png`）与浅色英文（`07-rsi-panel-en.png`）：新治理行紧随「自动学习」下方，实时状态徽章、计数进度行与 3 项阈值控件 + 保存按钮排版对齐清晰、对比度良好、无错位与溢出，`pageErrors: []`。
