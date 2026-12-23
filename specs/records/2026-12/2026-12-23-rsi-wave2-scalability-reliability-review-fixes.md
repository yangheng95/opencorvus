# OpenCorvus 自进化（RSI）二期根因修复方案：大规模吞吐、大候选审查闭环、生命周期治理与跨端一致性（Wave 2）

- **日期**：2026-12-23
- **状态**：已完成
- **基线提交**：`9e1aeb1e4`（紧接一期修复 `1d58b360e` + `9e1aeb1e4`）
- **关联现状架构**：[rsi-genome.md](../../current/architecture/rsi-genome.md)
- **前序方案**：[2026-12-23-rsi-reliability-scalability-extensibility-hardening.md](2026-12-23-rsi-reliability-scalability-extensibility-hardening.md)

## Recall

- **用户原始要求**：
  1. 「让astra分析当前的自进化的reliability，scalability和extensibility」
  2. 「仔细思考和修复问题，并再次深度review」（二轮深化：覆盖一期尚未触及的全部剩余高杠杆 P1/P2 问题并进行二次全量深度代码审查）
- **验收指标**：
  1. 彻底关闭一期之后剩余的全部单机可落地 P1/P2 根因缺陷（共 11 组修复 `W1–W11`，覆盖 `S15、S9、S3、S16、S7、S17、R1 可观测闭环、R8 异步 Hook 归因、R10 staging 回收、R11/S10、R12、R16、R17、R22、S4、R23、R24`），不破坏既有 8 项核心不变量与 OCV2（OpenCorvus Database Epoch 2，OpenCorvus 第二代数据库基线）v26 数据库契约。
  2. 同步更新 OpenAPI（Open Application Programming Interface，开放接口规范）/SDK（Software Development Kit，软件开发工具包）、中英文 API 文档、`specs/current/architecture/rsi-genome.md` 及中英文 i18n（Internationalization，国际化）。
  3. 为每组非 UI（User Interface，用户界面）修复编写聚焦正向契约测试（零负向测试、零 UI 自动化测试），复跑全量受影响测试套件与静态/拓扑/路由/租约/文档门禁（`module-topology --working-tree` 0 环），并对 `RsiQualification.tsx` 中新增的重放隔离能力提示执行中英文真实可见桌面浏览器截图复核。
  4. 全部实施与测试通过后执行完整差异二次深度审查（Deep Review），确认无回归、无循环依赖、无双源后备路径，仅提交本任务文件并自动拉取合并推送。
- **硬约束**：
  - 先落盘本规格并索引至 `specs/README.md` 与 `specs/records/2026-12/README.md`，实施严格以本方案为准。
  - 修复真实根因；单一事实源；严禁对项目快照仓库（`Snapshot`）执行 `git gc --prune=now`（仅对基因组仓库执行安全的 `git gc --auto --quiet`）；禁止 fallback（后备路径）、负向测试、UI 自动化测试；完整保留共享工作区中并行任务的全部脏文件。
  - 所有大语言模型（Large Language Model，LLM）交互保持流式；凭据与密钥不得写入日志、规格或提交；不得关闭或重启用户进程/窗口。
- **已读资料与全仓搜索结果**：
  - 完整复读 Astra 2,838 行只读源码审计报告与主 Agent 核验报告中未在一期解决的 `R1、R8、R10–R12、R16–R17、R22–R24、S3–S4、S7、S9–S10、S15–S17` 全部源码证据。
  - 逐行核查：`evolution-engine.ts`、`generation-basis.ts`、`genome-repo.ts`、`evaluation-plan.ts`、`operation-store.ts`、`operation-view.ts`、`skill-crystallizer.ts`、`skill-attribution.ts`、`conversation.ts`、`gateway-daemon.ts`、`hooks/index.ts`、`retention.ts`、`snapshot/materialize.ts`、`meta-evaluation.ts`、`revert.ts`、`runtime-curator.ts`、`overlay/src/components/settings/{rsi-control.ts,RsiQualification.tsx,rsi-genome/controller.ts,rsi-genome/DeveloperOptions.tsx}` 与 `overlay/src/services/rsi-event-inbox.ts`。
  - 实测验证：① Windows Git 2.45.1 上 `git fast-import --quiet` + `get-mark :1` 可在单个子进程内原子写入全部 blob/tree/commit 并返回精确 40 位 SHA；② 纯内存 SQLite 3.50.4 `EXPLAIN QUERY PLAN` 实证批量窗口化基线校准命中 `rsi_plan_member_revision` + `rsi_evaluation_plan` 主键 + `rsi_capsule_run` 唯一索引，零全表扫描；③ 核验 `comprehensive-audit.test.ts` 的 `A5 + F2` 契约，明确 `/overview` 保留 503 手工回滚契约而后台巡检启用自动完整性故障上报。

---

## 一、问题深度分析与二期根因修复设计（`W1–W11`）

### 1.1 大候选审查与数据库/Git/流式核心可扩展性（`W1–W5`）

| 编号 | 对应问题 | 根因与影响面 | 根因修复设计 |
| --- | --- | --- | --- |
| **W1** | **S15（P1）** | `streamIndependentCritic()` 直接序列化 `JSON.stringify(input.inspection)`，其中 `storedDiff` 与 `effectiveDiff` 在无继承覆盖时逐字重复，且超过 `64,000` 字符直接返回 `inconclusive`；而发布准入硬要求 `critic === "approved"`，形成合法大候选永久无法晋升的死锁。 | ① 新增无损规范序列化 `serializeCriticInspection()`：当 `effectiveDiff === storedDiff` 时标记 `effectiveDiffSameAsStored: true` 消除双倍重复；② 若仍超过 `MAX_CRITIC_DIFF_CHARS`（64,000 字符），按文件边界拆分为全覆盖无损分片流式独立审查（任一分片非 `approved` 立即 fail-fast 终止），全部分片通过后再执行最终联合综合审查（汇总清单、契约摘要、聚合指标与全部分片结论）得出终态判决；若单个不可拆分分片仍超模型窗口则继续 fail-closed 返回 `inconclusive`。 |
| **W2** | **S9（P2）** | `createGitCommitPlumbing()` 对整棵候选树逐文件同步调用 `git hash-object` 与逐目录 `git mktree`，每次候选提交消耗 `F + D + 3` 次同步 Git 子进程，在 Windows 上放大数十倍延迟。 | 改用纯对象库单流 `git fast-import --quiet`（`Buffer` 精确字节流、C 转义 UTF-8 路径、`deleteall`、`from`/`merge` 父提交、`get-mark :1`），再单次 `git update-ref --stdin` 原子绑定目标候选引用并清理临时引用，将子进程开销从 `O(F + D)` 降至恒定 `O(1)`（2 次），不触碰 `.git/index` 或工作区。 |
| **W3** | **S3（P1）** | `EvaluationPlan.outcome()` 在家族循环内逐家族查询跨计划历史基线并 `ORDER BY r.ended_ms DESC LIMIT 10`，造成 `F` 次往返与最差 `O(F × N)` 扫描。 | 在循环前单次批量执行窗口函数查询 `ROW_NUMBER() OVER (PARTITION BY m.revision_id ORDER BY r.ended_ms DESC, r.rowid DESC) <= 10`，经 SQLite `EXPLAIN QUERY PLAN` 实证全程命中 `rsi_plan_member_revision`、计划主键与 `rsi_capsule_run` 唯一索引，零全表扫描。 |
| **W4** | **S16（P1）、S7（P2）** | ① `tree-cache.ts`、`effective-genome.ts`、`session-pin.ts`、`expert-squad-bridge.ts`、`routes/rsi.ts` 等高频热路径仅需部署版本却调用完整 `getPointerSync()`（触发当日预算、周期计数、健康事件聚合与 Zod 校验）；② `Store.recent()` 对 12 条操作触发 37 次 SQL 查询（N+1）；③ `SkillCrystallizer.listSkills()` 逐技能触发 `SkillAttribution.metrics()` 与 `depth < 256` 递归 CTE；④ `/overview` `lineage` 无行数上限。 | ① 在 `GenomeRepository` 与 `GenomeTreeCache` 新增轻量 `getDeploymentSync()`（单次主键联结，零统计聚合），接入全部热路径；② 在 `operation-view.ts` 新增批量 `projectRsiOperations()` 将 `Store.recent()` 由 37 次查询降至 3 次；③ 在 `skill-attribution.ts` 新增 `metricsBatch()` 并在 `skill-crystallizer.ts` 按作用域一次展开谱系（深度上限提升至 4,096 且防环）；④ 为 `/overview` `lineage` 设置 200 条上限。 |
| **W5** | **S17（P2）** | `RsiConversation.startStream()` 每次增量 token 到来都从第 0 字符全量重新执行 `clean()` 正则脱敏，长流呈 `O(L²)`。 | 引入 512 字符重叠尾窗增量脱敏：当尾窗前无未闭合 PEM 私钥块且未提交区间超过 2,048 字符时冻结已安全脱敏前缀，后续仅对增量尾窗执行 `clean()`，总复杂度降至 `O(L)` 且 100% 保持跨分片凭据与私钥脱敏。 |

### 1.2 运行可靠性闭环、生命周期治理与前端一致性（`W6–W11`）

| 编号 | 对应问题 | 根因与影响面 | 根因修复设计 |
| --- | --- | --- | --- |
| **W6** | **R1（P1 可观测）** | 原生 Windows 等无内核重放隔离宿主上，前端与控制面 API 未前置暴露重放隔离能力状态，用户提交样本或手动演化后才在后台触发 `sandbox_unavailable`。 | 在 `RsiOverviewResponseSchema` 与 `GatewayRsiDaemon.overview()` 新增 `replayIsolation` 字段（由 `ReplayHarness.executor().describeIsolation()` 生成，同步更新 SDK 与中英文 API 文档），并在 `RsiQualification.tsx` 当 `!replayIsolation.available` 时展示清晰的中英文提示说明当前宿主缺失内核重放隔离。 |
| **W7** | **R8 补全（P2）** | `hooks/index.ts` 中异步声明式 Hook 失败仅写 `log.warn`，即使归属已部署 Genome 也不会向 `RsiRuntimeHealth` 上报 `"hook"` 故障。 | 在 `GenomeTreeCache` 增加无循环依赖的 `reportHookFault` 注册回调（由 `RsiRuntimeHealth` 绑定）；`hooks/index.ts` 对归属 `genome:global:hooks/hooks.json` / `genome:project:hooks/hooks.json` 且非重放、非外部 HTTP 网络故障、非用户取消的异步 Hook 非零退出/超时/执行异常上报结构化 `"hook"` 故障。 |
| **W8** | **R10 补全、R11、S10、S4（P1/P2）** | ① 技能安装崩溃遗留的 `projected-skills/*.staging-*` 目录无清理；② Meta 研究提交未传 `operationID` 导致无归属松散提交；③ 基因组 Git 仓库缺少安全 `git gc --auto` 维护；④ `applyRsiRetention()` 未压缩超期终态非激活操作的冗长诊断字段，也未清理超期已替代激活的旧健康事件。 | ① `reclaimReplayWorkspaces()` 同步回收超过 1 小时的 `projected-skills/*.staging-*` 目录；② `meta-evaluation.ts` 为研究提交传入 `operationID: ctx.operationID` 纳入候选引用清理闭环；③ 新增锁外 `maintainGenomeRepositories()` 仅对基因组仓库执行 `git gc --auto --quiet`（严禁触碰项目 `Snapshot` 仓库）；④ `applyRsiRetention()` 增加 180 天超期已替代激活的 `rsi_runtime_health_event` 裁剪（永久保留当前激活与恢复目标激活）及 180 天超期 `rejected`/`failed`/`cancelled`/`noop` 操作的冗长 `result.proposal.edits` / `result.meta` 诊断字段压缩（保留 `reasonCode`、审计与计费事实）。 |
| **W9** | **R12（P2）** | 后台守护进程巡检 `ensureInitialized()` 发现活跃基因组损坏时仅捕获重试，未上报完整性故障触发紧急熔断。 | 为 `GenomeRepository.ensureInitialized()` 增加可选 `reportIntegrityFault?: boolean`（默认 `false`，保持 `/overview` 同步 503 手工回滚契约不变）；`GatewayRsiDaemon.cycle()` 后台巡检传入 `reportIntegrityFault: true`，发现损坏时经 `GenomeTreeCache.reportIntegrityFault()` 触发紧急熔断。 |
| **W10** | **R16、R17、R22、E1 残余（P2）** | ① `revert.ts` 固定按 `"general"` 编译依赖闭包，遗漏模型切片专属依赖；② `runtime-curator.ts` 硬编码 `.max(6)`，且原始合格证据被上下文预算截断时误报 `curated_no_qualified_evidence`；③ `meta-evaluation.ts` 仅校验候选 Critic 自身阈值而未要求不劣于当前部署 `base` Critic。 | ① `revert.ts` 收集所有变更树涉及的 `overrides/models/<family>/` 模型家族（始终含 `"general"`）联合编译依赖闭包；② `runtime-curator.ts` 改为 `.max(RsiAssetKindSchema.options.length)`，在 `digest.evidence.length > 0 && packed.evidence.length === 0` 时返回 `curated_evidence_truncated`（同步 `rsi-control.ts` 与中英文文案）；③ `meta-evaluation.ts` 要求候选 Critic 在 `acceptance` 与 `stability` 上均不劣于当前 `base` Critic。 |
| **W11** | **R23 补全、R24（P2/P3）** | ① `RsiQualification.tsx` 之外的控制面操作（`curate`/`evolve`/`crystallize`/`prune`/`promote`/策略更新/资产保存）在弱网重试时仍每次生成新幂等键；② `rsi-event-inbox.ts` 多标签页缺主动同步。 | ① 在 `rsi-control.ts` 的 `runAction` 与 `controller.ts` 的 `saveAsset` 中按逻辑动作签名保留重试幂等键直至终态或部署变更；② 在 `rsi-event-inbox.ts` 接入浏览器原生 `BroadcastChannel("opencorvus-rsi-inbox")` 实现多标签页即时同步与通知关闭广播。 |

---

## 二、验证与二次深度 Review 结论

### 2.1 二次深度 Review 发现与现场加固

在完成 `W1–W11` 实施后，对全量改动执行了逐行代码审查与真实测试驱动核验，现场定位并关闭 4 处隐蔽缺陷：

1. **大候选分片严格上界与不可拆分元数据 fail-closed（`evolution-engine.ts`）**：原 `partitionCriticInspection()` 仅按原始字符长度估算 `part 1` 与后续分片预算；已升级为按 JSON 转义后实际字符长度区分 `part 1`（含完整 `layers`/`microTools`/`expertSquads` 契约）与后续分片预算，采用二分切分超长单行并在单块不可拆分元数据超过 64,000 字符时显式返回 `mode: "oversized"` 触发 fail-closed `inconclusive`，同时将综合汇总中的分片备注限制在 600 字符内。
2. **批量基线校准生成器耗尽修复（`evaluation-plan.ts`）**：`comparisons(rows)` 为单次遍历生成器，`W3` 正向测试实证先提取 `revisionIDs` 后会耗尽生成器导致后续循环跳过稳定性校准；已立即改为 `[...comparisons(rows)]` 物化数组并由 `W3` 正向测试锁定验证。
3. **启动阶段避免误触发 `git gc --auto` 竞争（`gateway-daemon.ts`）**：`maintainGenomeRepositories()` 改为仅在定时后台巡检（`allowPatrol = true`）且距上次维护满 6 小时后执行，彻底消除启动恢复阶段的 Git 锁竞争与测试延迟。
4. **异步 Hook 派发期归属捕获、崩溃遗留 staging ref 清理与跨标签页广播键修正（`hooks/index.ts`、`genome-repo.ts`、`rsi-event-inbox.ts`）**：
   - `hooks/index.ts` 改为在异步 Hook 派发瞬间同步捕获 `pin`/`scopeKey`/`activationID`，避免 Hook 运行期间发生部署切换时误归因到新激活版本；
   - `genome-repo.ts` 的 `listCandidateReferences()` 改用 `for-each-ref --format=%(refname) %(objectname)`，同时纳管 `refs/rsi/candidates/<opID>/staging-<uuid>`，确保在 `fast-import` 与 `update-ref` 之间遭遇强杀时仍能被 `pruneOrphanReferences()` 自动清理；
   - `rsi-event-inbox.ts` 移除单标签页内存计数器 `authorityRevision` 过滤条件，严格按共享 IndexedDB 身份 `(instance, principal)` 同步跨标签页 `BroadcastChannel` 广播。

### 2.2 全量验证结果

- **二期聚焦正向契约测试**：
  - `packages/opencorvus/test/rsi/wave2-hardening.test.ts`：10/10 通过（64 个断言，实证 `W1–W10` 全部正向契约，含 SQLite `EXPLAIN QUERY PLAN` 命中 `COVERING INDEX rsi_plan_member_revision`、>256 代技能谱系、`git fast-import` 特殊路径/空树/多父提交与崩溃 staging ref 识别、异步 Genome Hook 故障记录、后台巡检损坏触发自动熔断回滚等）。
  - `packages/overlay/test/{rsi-event-inbox,rsi-presentation,rsi-gateway-conversation}.test.ts`：24/24 通过（94 个断言，覆盖 `W11` 规范化签名、网络/5xx 重试保键、成功/4xx 释放、TTL 过期、LRU 上限与跨标签通道标识）。
- **全量受影响隔离回归套件（`bun run --cwd packages/opencorvus test`）**：
  - 全部 37 个 RSI 及 RSI 存储迁移套件（`test/rsi/*.test.ts` + `test/storage/rsi-*.test.ts`）：37/37 全部通过（0 失败，0 错误）。
  - 声明式生命周期 Hook 回归套件（`test/declarative-hooks.test.ts`）：全量通过。
- **静态、拓扑、文档与构建门禁**：
  - `packages/sdk/js build`、`docs:api`、`docs:check`（473 ops, 28 groups）：通过。
  - `packages/opencorvus check:module-topology`（`--working-tree`）：1,907 模块、10,861 静态边、**0 静态环、0 服务端字面量动态环**。
  - `check:database-migrations`（OCV2 v26）、`check:sdk-imports`、`check:ai-runtime`、`check:package-topology`、`check:architecture-index`、`api:routes-check`、`check:control-lease-owners`、`overlay check:i18n`（2 locales, 5,459 keys）、`overlay check:css-tokens`：全部通过。
  - `packages/opencorvus`、`packages/overlay`、`packages/sdk/js` `typecheck` 及 `packages/overlay build`（含 `check:renderer-public-surface`）：全部通过。
- **真实可见桌面浏览器视觉复核（`zh-CN` / `en-US`）**：
  - 通过独立 `OPENCORVUS_HOME` 与隔离端口启动 `opencorvus serve --project-dir ...`，以 Node.js Playwright（`headless: false`，1440×900）验证 `RsiQualification.tsx` 新增的重放隔离缺失提示（`windows-restricted-token`）与首轮记忆复选框，人工审阅全部中英文截图确认文案完整、样式对齐且零控制台/页面报错。
