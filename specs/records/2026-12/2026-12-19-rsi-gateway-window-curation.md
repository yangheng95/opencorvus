# Gateway 中枢可配置时间窗经验梳理与按需发起进化架构方案

> 日期：2026-12-19
> 工作树：`d:\myhexin-local\opencorvus-rsi-genome`（分支：`feat/rsi-native-gateway-genome`）
> 影响范围：`packages/opencorvus/src/rsi/{types,operator-policy,learning-queue,runtime-curator,occurrence,publication-authority,gateway-daemon,evolution-engine,skill-crystallizer,operation-store}.ts`、`packages/opencorvus/test/rsi/`、`packages/overlay/src/components/settings/RsiGenomePanel.tsx`、`packages/overlay/src/i18n/{zh-CN,en-US}.json`、`specs/current/architecture/rsi-genome.md`

## Recall

- **用户原始要求**：
  1. 「你是不是没按照我的思路来？gateway或者是一个中枢负责梳理多次运行时的记录，然后按需提起进化请求，而不是每个会话乱触发」
  2. 「太让我失望了，都让你避免返工了，赶紧重做，你自己要有判断是非的能力，不要乱搞一通」
  3. 「这里的进化不是说几分钟，几个对话，是一段时间窗口积累出来的经验，长期经验才值得进化」
  4. 「时间窗口可以设置，先按24个小时预设，然后测试的时候可以调低阈值」
  5. 前置指令（本轮验收通过后收口）：「合并回主分支删除临时分支」
- **验收指标**：
  1. **彻底斩断会话/任务/使命/资格路径的直接进化触发权（100% Observe-only）**：
     - 删除 `occurrence.ts`（`settleOccurrence`）和 `publication-authority.ts`（`qualify`）对自动学习入队的一切调用，彻底删除 `enqueueLearning`。
     - 无论几分钟内连续执行多少个会话、任务或使命，运行时结算路径只负责把观测记录（`observe`）、摩擦信号、技能归因与健康状态落盘，**绝不直接发起任何进化请求**。
  2. **24 小时预设可配置时间窗 + 测试期可调低阈值机制**：
     - **时间窗口与冷却跨度（`cooldownHours`）**：默认预设 **`24` 小时**，可配置区间 `0`–`720` 小时（生产 `>= 24h` 模式下同时要求从窗口首条运行记录起算满完整时间窗、跨越至少 `2` 个独立活跃自然日且观测与跨会话信号持续跨度 `>= 12h`；测试时可调低至 `0`–`23` 小时，自动解除跨日硬锁以便快速验证中枢梳理全链路）。
     - **最少成功终态运行记录（`minTriggerOccurrences`）**：默认预设 **`15` 轮**（覆盖 `Session` / `Task` / `Mission`），可配置区间 `2`–`1000` 轮（即使测试调低也至少要求 2 轮多任务，拒绝 `n = 1` 单轮触发）。
     - **最少长期有效信号（`minTriggerSignals`）**：默认预设 **`4` 条**合格开发摩擦信号，可配置区间 `1`–`200` 条（生产 `>= 24h` 模式下要求来自至少 `2` 个独立会话且跨度 `>= 12h`；若存在到期 `prune_candidate` 退化技能剪枝周期亦允许进入中枢梳理）。
     - 超出合法区间的策略更新返回 `403 operator_policy_denied`；读取历史数据库旧策略时安全归一化至合法区间，无需清空数据库或新增迁移。
  3. **唯一 Gateway 进化中枢：统一梳理时间窗运行账本，按需提起进化请求**：
     - `GatewayRsiDaemon.runScheduledMaintenance()` 作为唯一自动巡检中枢（同时支持操作者在界面点击「交由中枢梳理」显式发起 `mode: "curate"`），在时间窗成熟后调度中枢梳理任务（`kind: "evolve", mode: "curate"`）。
     - 新增 `RsiRuntimeCurator`（`runtime-curator.ts`）：聚合整个时间窗的运行记录统计、跨天/跨会话摩擦聚类、合格开发样本、技能因果胜率与退化归因、运行健康事件及当前生效基因组资产（严格遵守 `allowBuiltinToolEvolution` 默认保护）；在 `RsiBudgetLedger` 预算护栏内流式研判并经内核 fail-closed 校验后做出决策：
       - `noop`：时间窗内记录属于偶发零散噪声、无跨天共性根因 -> **不提起进化请求**，写入 `daemon_maintenance` 审计日志并推进时间窗水位线，节省昂贵回放预算；
       - `request_evolution`（`crystallize` | `evolve` | `prune`）：确认存在长期复现工序、系统性能力短板或退化技能 -> 在同一提交事务中**按需提起定向进化请求**（附带 `curation` 根因诊断摘要、聚焦聚类指纹 `focusFingerprints`、`targetModules` 与 `maxTier`），交由 `RsiPublicationAuthority` 执行隔离回放、独立审查与发布/待审。
  4. **界面透明化与正向契约测试、全仓门禁、可见 GUI 视觉验收及合并主分支**：
     - 前端展示可配置时间窗状态（`正在积累时间窗经验`、窗口小时进度、活跃天数、运行记录数、长期信号数、可调阈值）与「交由中枢梳理」入口；
     - 正向契约测试覆盖：连续会话 Observe-only 零触发、默认 24 小时预设下几分钟单日高密度突发被时间窗与跨天持久性拦截、测试模式下调低时间窗与阈值后由 Gateway 中枢梳理判定 `noop` 不发进化请求并推进水位线、中枢判定系统性问题时按需提起定向 `crystallize`/`evolve` 请求并透传 `curation` 简报、非法阈值 `403` 校验；
     - 通过全部 10 项根仓门禁、SDK 重生成、前后端类型检查与构建、可见 GUI 浏览器实拍复核后，提交并合入 `main`、推送 `origin/main`、清理临时工作树与临时分支。
- **硬约束**：
  - 严守 `AGENTS.md`：单一事实源、删除旧路径（删除 `enqueueLearning` 和独立 `schedulePruning` 旁路）、内核中枢提示词不可被候选基因组自我篡改、所有 LLM 交互必须流式且纳入 `RsiBudgetLedger`、零新增数据库迁移（保持 `OCV2` v19）、零新增模块拓扑强连通分量（SCC）、仅写正向契约测试、不新增/运行任何 UI 自动化测试、合并 `main` 时完整保留 `main` 上无重叠的并行未提交改动。
- **已读资料与全仓搜索结果**：
  - 已完整审阅 `occurrence.ts`、`learning-queue.ts`、`gateway-daemon.ts`、`publication-authority.ts`、`evolution-engine.ts`、`skill-crystallizer.ts`、`operation-store.ts`、`recovery.ts`、`trace-projection.ts`、`friction-collector.ts`、`operator-policy.ts`、`audit-log.ts`、`factory-assets.ts`、`rsi.sql.ts`、`migrations/rsi-authority-v17.ts`、`migrations/rsi-evaluation-v18.ts`、`routes/rsi.ts`、`RsiGenomePanel.tsx` 及全部生产调用点（`completed-reply.ts`、`task-root-ingress-delivery.ts`、`task-api/index.ts`、`execution-closure.ts`）。

---

## 一、深度根因分析：为何此前方案不符合长期进化本质

1. **控制流颠倒（会话尾钩直推 vs 中枢巡检梳理）**：
   - 旧路径在 `occurrence.ts` 与 `publication-authority.ts` 由会话/任务/资格事务直接调用 `enqueueLearning` 入队 `crystallize`；这本质上仍是“会话触发 + 限流器”，而非由 Gateway 中枢统一审视一段时期的全局运行账本后再决定是否需要进化。
2. **时间尺度失真（几分钟几个对话 vs 可配置长期时间窗经验）**：
   - 旧实现首轮 `lastAutoEvolutionAt === null` 无时间窗成熟度要求，新建项目 10 分钟对话几次就会发起进化；生产场景应默认以 **24 小时时间窗口**积累跨会话经验，同时允许在测试时显式调低时间窗和轮次阈值快速走通闭环。
3. **缺少中枢研判层（机械计数盲发 vs 梳理去噪按需发起）**：
   - 旧 `GatewayRsiDaemon` 只要计数达标就固定对项目盲发 `crystallize`、对全局盲发 `evolve`，既不能识别偶发噪声返回 `noop`，也不能根据问题本质按需选择 `crystallize`、`evolve`（定向模块）或 `prune`。

---

## 二、架构重设计：Observe-Only 运行采集 + Gateway 可配置时间窗中枢梳理

```mermaid
flowchart LR
  S["Session / Task / Mission / Qualify"] -->|"Observe-Only 仅落盘事实"| DB[("SQLite 运行账本\nobserve + friction + skill + health")]
  DB -->|"30m 定时巡检 / 人工点按"| G["GatewayRsiDaemon\n可配置时间窗成熟度门禁\n(预设≥24h · ≥15轮 · ≥4信号；测试可调低)"]
  G -->|"窗口成熟"| C["RsiRuntimeCurator (mode=curate)\n流式梳理全窗口运行账本"]
  C -->|"偶发噪声 / 无共性规律"| N["noop 结案 + 审计日志\n推进时间窗水位线（零回放开销）"]
  C -->|"复现长期经验"| E["按需提起定向进化请求\ncrystallize | evolve(targetModules) | prune"]
  E --> P["RsiPublicationAuthority\n隔离回放 + 独立 Critic + 审批/激活"]
```

### 1. 运行时生产入口纯采集化（删除 `enqueueLearning`）
- `occurrence.ts` 与 `publication-authority.ts` 移除全部 `learning-queue` 导入与调用；`learning-queue.ts` 彻底删除 `enqueueLearning`。

### 2. 24 小时预设可配置时间窗与跨会话持久性裁决（`learning-queue.ts`、`operator-policy.ts`、`types.ts`）
- **策略默认预设与可调边界（支持测试期调低）**：
  - `triggerDefaults`：`{ minOccurrences: 15, minSignals: 4, cooldownHours: 24 }`
  - `triggerLimits.minimum`：`{ minOccurrences: 2, minSignals: 1, cooldownHours: 0 }`
  - `triggerLimits.maximum`：`{ minOccurrences: 1000, minSignals: 200, cooldownHours: 720 }`
- **时间窗与持久性约束**：
  - 水位线 `lastAutoEvolutionAt` 取最近一次已结算（`state NOT IN ('queued','running','cancelling','reconciling','failed')`）的自动 `mode IN ('curate','evolve','crystallize','prune')` 操作创建时间；
  - 若处于上次周期冷却内（`now < lastAutoEvolutionAt + cooldownHours * 3600_000`）-> `cooldown_active`；
  - 窗口成熟度：首条观测距今须满 `cooldownHours`；当配置 `cooldownHours >= 24`（生产长期模式）时，同时要求活跃自然日 `activeDays >= 2` 且首尾观测时间跨度 `>= 12h`（否则 `window_accumulating`）；当测试调低 `cooldownHours < 24` 时按所设小时数判定，不附加跨日硬锁；
  - 运行记录数：`newOccurrences < minOccurrences` -> `insufficient_occurrences`；
  - 全局跨项目广度：`isGlobal && qualifyingProjects < requiredProjects` -> `insufficient_cross_project_clusters`；
  - 信号持久性：要求 `freshSignals >= 1`、`recurringSignals >= minSignals`（`cooldownHours >= 24` 时还须覆盖 `>= 2` 个不同会话且跨度 `>= 12h`；或存在到期 `prune_candidate` 剪枝周期），否则返回 `insufficient_signal_confidence`。

### 3. Gateway 运行记录梳理器（`runtime-curator.ts`）与按需进化派发（`publication-authority.ts`）
- `RsiRuntimeCurator.curate` 为内核受信任控制面模块，在 `RsiBudgetLedger` 记账下流式研判时间窗运行账本并经内核 fail-closed 边界校验：
  - `noop`：以 `state: "noop", reasonCode: "curated_noop"` 结案，记录 `daemon_maintenance` 审计日志并推进水位线；
  - `request_evolution`：在 `publish` 立即事务内原子完成 `curate` 结案（`state: "done", reasonCode: "evolution_requested"`）并入队关联同一 `correlation_id` 的定向 `evolve` 请求（携带 `curation` 简报、`mode`、`targetModules`、`maxTier`），唤醒 `RsiPublicationAuthority` 执行回放评测与审查。

---

## 三、实施与验收记录

### 1. 代码交付清单
- **会话与资格结算纯采集化（Observe-Only）**：
  - `packages/opencorvus/src/rsi/occurrence.ts`、`packages/opencorvus/src/rsi/publication-authority.ts`、`packages/opencorvus/src/rsi/learning-queue.ts`：彻底删除 `enqueueLearning` 及所有从 `Session` / `Task` / `Mission` / `qualify` 结算路径直接发起进化的调用。
- **24 小时预设可配置时间窗与跨天经验门槛（支持测试期调低）**：
  - `packages/opencorvus/src/rsi/types.ts`、`packages/opencorvus/src/rsi/operator-policy.ts`、`packages/opencorvus/src/rsi/learning-queue.ts`：默认预设 `{ minOccurrences: 15, minSignals: 4, cooldownHours: 24 }`，可配置范围 `{ minimum: { 2, 1, 0 }, maximum: { 1000, 200, 720 } }`；生产 `>= 24h` 时间窗同时要求至少 2 个活跃自然日与 12h 观测/跨会话信号持久度，测试期调低 `< 24h` 时自动解除跨日限制；新增 `scheduleGatewayCuration` 与 `lastSettledCurationWatermarkMs`。
- **唯一 Gateway 中枢运行记录梳理与按需派发**：
  - 新增 `packages/opencorvus/src/rsi/runtime-curator.ts`（`RsiRuntimeCurator`）：聚合整个时间窗运行账本、跨会话摩擦聚类、合格开发样本、技能因果胜率与 `prune_candidate`、部署健康状态；在 `RsiBudgetLedger` 预算内流式研判并经内核 `enforceKernelCurationDecision` 边界校验，输出 `noop`（降噪不发进化并推进水位线）或 `request_evolution`（原子派发定向 `crystallize` / `evolve` / `prune` 请求并附带 `RsiCurationBrief`）。
  - 更新 `gateway-daemon.ts`、`publication-authority.ts`、`operation-store.ts`、`evolution-engine.ts`、`skill-crystallizer.ts`：删除独立 `schedulePruning` 旁路，统一由 `GatewayRsiDaemon` 巡检调度 `mode: "curate"` 并透传 `curation` 简报。
- **SDK、API 文档与界面**：
  - 执行 `bun ./script/generate.ts` 同步生成 OpenAPI、SDK 与中英 API 文档；更新 `RsiGenomePanel.tsx` 与 `zh-CN.json` / `en-US.json`，展示时间窗进度、活跃天数、可调时间窗阈值与「中枢梳理」按钮。

### 2. 验证证据
- **定向 RSI 正向契约测试（9 套测试文件共 39 个用例全部通过）**：
  - `test/rsi/trigger-confidence.test.ts`：**4 pass, 0 fail（39 assertions）**（覆盖连续会话 Observe-only 零触发、24h 默认时间窗拦截单日突发、跨 2 日窗口成熟后调度 `curate`、调低阈值至 `0h / 2 轮 / 1 信号` 后经本地真实流式 SSE 执行 `GatewayRsiDaemon.runScheduledMaintenance()` -> `RsiRuntimeCurator` 完成 `curated_noop` 去噪与 `evolution_requested` 原子派发定向 `evolve` 子操作及 `daemon_maintenance` 审计日志、全局跨项目窗口与取消水位线、策略越界 `403 operator_policy_denied`）。
  - 其余 8 套回归测试（`occurrence-settlement`、`publication-authority`、`gateway-rsi-genome`、`invariant-verifier`、`meta-evaluation`、`operation-recovery`、`budget-ledger`、`event-feed`）**35 pass, 0 fail**。
- **全仓 10 项门禁、前后端类型检查与构建（全部 exit=0）**：
  - `check:database-migrations`（`OCV2` v19）、`check:control-state-redundancy`、`check:control-lease-owners`、`check:module-topology`（0 新增 SCC）、`check:package-topology`、`check:architecture-index`、`api:routes-check`、`docs:check`、`check:sdk-imports`、`check:ai-runtime` 全部通过；`packages/opencorvus` `typecheck` 与 `packages/overlay` `check:i18n` / `check:css-tokens` / `typecheck` / `build` 全部通过。
- **可见 GUI 浏览器实拍复核（Node.js Playwright `headless: false`，1440×900，隔离后端 `127.0.0.1:4198`）**：
  - 人工审阅浅色中文 24h 预设（`02-rsi-panel-light-zh.png`）、界面实操调低测试阈值 `2 / 1 / 0h` 并保存生效（`08-rsi-lowered-test-window-zh.png`）、深色中文（`06-rsi-dark-zh.png`）与浅色英文（`07-rsi-panel-en.png`），`pageErrors: []`，排版与对比度均准确无误。

