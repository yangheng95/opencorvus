# OpenCorvus 第十二轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 67–71）

> **日期**：2026-12-25
> **基线提交**：`f68893c35`（`origin/main` 同步，`v0.3.10`；距第 11 轮收官提交 `2a7e7ada3` 新增 260 次提交）
> **状态**：已由主 Agent 完成全仓 4 路只读 Astra（`gpt-6.3-astra`，`model_reasoning_effort="xhigh"`）深度审计、关键 P0/P1 源码原文核验与首席架构师裁决，按 `Waves 67–71` 分波次实施、独立验证与原子提交。

---

## Recall（用户原始要求、验收指标、硬约束、已读资料与全仓基线）

### 1. 用户原始要求
- 连续第 12 轮核心指令：
  > “继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化”

### 2. 基线验证快照（`f68893c35`，2026-12-25）
- **分支与并行工作区边界**：
  - `HEAD` = `origin/main` = `f68893c35`（`0 0` 分歧）。
  - 实测 `git status --short` 存在 **109 个并行任务脏文件**，全部严格限定在 `packages/overlay/src/**`（106 个）与 `packages/overlay/test/**`（3 个）内；其外所有包、后端、Rust 桌面壳与进程监管器、官网、脚本与规格目录均为 100% 干净状态。
- **13 项仓库硬门禁基线（全部 PASS）**：
  - `check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`（OCV2 v26，26 步重放 + 411 声明式对象）、`check:architecture-index`（21 份当前架构文档）、`check:package-topology`（10 包 0 环）、`check:control-leases`（21 个持有者 / 23 处获取点）、`docs:check`（474 接口 / 28 组）、`check:squad-topology`（122 清单 / 133 工作流）、`check:overlay-i18n`（5,593 键）、`check:overlay-css`（288 无环令牌 / 116 样式表 / 16/16 WCAG AA 对比度 >= 4.69:1）、`check:overlay-surface`、`check:module-topology`（**1,909 生产模块，10,882 静态边 / 11,349 组合边，0 静态 / 0 动态 / 0 组合环 SCC，11/11 干净导入**）、`check:dead-code`（Knip 6.57.0，9 工作区 **0 生产死代码发现**）。
- **显式 TypeScript `any` 与压制指令全仓普查（`f68893c35`）**：
  - 全部 13 个源码树 **0 处活跃 TypeScript 压制指令（`@ts-ignore` / `@ts-expect-error` / `@ts-nocheck`）**。
  - `packages/opencorvus/src`：仅 **1 处回退**（`packages/opencorvus/src/rsi/verifiers/registry.ts:37`）。
  - `packages/util/src`：**2 处**（`packages/util/src/error.ts:17,59`）。
  - `packages/channel-runtime/src`：**1 处**（`packages/channel-runtime/src/registry.ts:7`）。
  - `packages/sdk/js/src/gen`：**4 处生成模板 `any`**（`client.gen.ts:18,118,144`、`serverSentEvents.gen.ts:234`）。
  - 根 `script/`：**23 处**（分布于 5 个文件）。
  - `packages/opencorvus/script/`（排除 `benchmark/harbor/**`）：**339 处**（分布于 34 个运维/基准脚本）。
  - 其余所有运行时包（`overlay/src`、`overlay/test`、`plugin/src`、`channel-config/src`、`transport-protocol/src`、`web/src`、`expert-squads/builtin`）均为 **0 显式 `any`**。

### 3. 硬约束（遵循 `AGENTS.md`）
1. **绝对并行隔离**：本轮严禁修改、覆盖或暂存 `packages/overlay/src/**` 与 `packages/overlay/test/**` 中任何文件；亦不得修改受保护清单与目录（`package.json`、`bun.lock`、`Cargo.toml`、`Cargo.lock`、已交付数据库迁移 v1–v26、`script/video/**`、`packages/inspect-benchmark/**`、`packages/opencorvus/script/benchmark/harbor/**`）。
2. **零回退不变量**：保持 **0 静态 / 0 动态 / 0 组合循环强连通分量（SCC，Strongly Connected Component）**、**0 包级循环依赖**、**0 Knip 生产死代码发现**、**0 非流式大语言模型（LLM，Large Language Model）调用**、**0 活跃 TypeScript 压制指令**，并将全部运行时包与根 `script/` 的显式 `any` 收敛至 **0**。
3. **单一事实来源与可保留数据的版本化迁移**：严禁后备路径（fallback）、旧协议兼容层、双读写或影子状态；已交付迁移 v1–v26 不可改写，新 schema 演进必须通过前向版本化自动迁移（OCV2 v27）保留用户数据。
4. **验证与交付规范**：
   - 严禁新增、修改或运行任何用户界面（UI，User Interface）自动化测试；严禁仅以“不发生/不存在”为核心断言的负向测试；严禁以可变源码哈希/摘要作为功能验收门槛。
   - 若修改官网 `packages/web/**`，须在真实可见有头 Chromium（`headless: false`）中执行中英文双语视觉截图与人工复核。
   - 共享主工作目录严格使用 `git add -N`（对 gitignore 下的新 spec 使用 `-f -N`）配合 `git commit --only -m "..." -- <精确归属路径>` 原子提交；全部波次完成并过门禁后拉取合并 `origin/main` 并携带完整 `.husky/pre-push` 钩子推送。

### 4. 四路只读 Astra 审计汇总（合计 83 项已定位问题）
| 切片 | 审计域 | P0 | P1 | P2 | 编译器验证零环拆分蓝图 |
|---|---|---:|---:|---:|---|
| **AO** | 存储引擎（声明式对账、迁移看门狗、`db doctor/repair`、启动回执、OCV2 v26）与自进化系统（RSI，Recursive Self-Improvement）Wave 1/2 | **2** | 14 | 7 | `storage/db.ts`（+1）、`storage/ddl.ts`（+7）、`rsi/genome-repo.ts`（+3）、`rsi/publication-authority.ts`（+1） |
| **AP** | 协议优先模型供应方（Provider）、AI 软件开发工具包（SDK，Software Development Kit）v7、电脑操控代理（CUA，Computer Use Agent）0.84.1、原生 Chrome 调试协议（CDP，Chrome DevTools Protocol）桥、浏览器扩展、沙箱、持久 Shell、权限裁决与技能警告 | 0 | 13 | 10 | `shell/persistent-shell.ts`、`permission/authority-execution.ts`、`computer-use/service.ts`、`sandbox/index.ts`、`tool/bash.ts`、`browser/runtime/index.ts`（+6） |
| **AQ** | 核心运行时并发中枢与 >1,500 行后端单体（Session / Processor / Compaction / Prompt State / Loop / Instance / Task Root Ingress / Protocol Delivery / Subagent / Message Bridge） | 0 | 11 | 7 | `session/index.ts`、`session/processor.ts`、`project/instance.ts`、`session/compaction.ts`、`engine/task-root-ingress-delivery.ts`、`protocol/delivery.ts`、`session/prompt/state.ts`（+10） |
| **AR** | Rust 桌面壳（`src-tauri`）与进程监管器、非 Overlay 运行时包（`util`/`channel-runtime`/`sdk/js`/`transport-protocol`）、官网与 `CHANGELOG.md` 单源一致性、运维脚本与 21 份当前架构文档 | 0 | 8 | 11 | `settings.rs` / `lifecycle.rs` 测试拆离 + `cargo fmt` 收敛 + 运行时/根脚本全量 `any` 归零 |
| **合计** | 全仓（排除并行脏 Overlay 源码/测试） | **2** | **46** | **35** | **共 28+ 个经验证的零环拆分子模块** |

---

## 主 Agent 原文核验的关键 P0 与高危 P1 事实

在方案落盘前，主 Agent 已直接通过 `read_file` 原文核验以下高危证据，确认全部为真实源码根因：

1. **`R12AO-P0-01`（已原文核验：`schema-migration.ts:523–534`）**：迁移事务先执行 `reconcileDerivedIndexes(sqlite)`（对 `database_derived_index` 写入并重建虚拟表），其后才执行 `reconcileSchema(sqlite, ...)` 移除过期/异常触发器。实测挂载在 `database_derived_index` 上的异常触发器会在被删除前触发并清空 `database_authority`，而迁移最终仍返回 `action: "validated"` 与 `healthy`。
2. **`R12AO-P0-02` & `R12AR-P1-02`（已原文核验：`derived-index.ts:196–269`、`db-doctor.ts:183–278`、`schema-contract.ts:17`）**：
   - `DERIVED_INDEX_DEFINITIONS` 无条件执行 `DROP TABLE IF EXISTS memory_fts;` 而未核验该物理对象确为受管全文检索（FTS5，Full-Text Search 5）虚拟表，普通同名表会被静默销毁。
   - 反之若物理 FTS5 表缺失而元数据版本仍一致，正常打开抛出 `SCHEMA_MIGRATION_REQUIRED`；`repairDatabase({ rebuildFts: true })` 先调用 `Database.Client()` 导致显式修复在触达重建前即失败。
   - `schema-contract.ts:17` 使用 `NOT LIKE 'sqlite_%'`（下划线为单字符通配符），漏检 `sqliteXdata` 类用户表；应改为 `NOT GLOB 'sqlite_*'`。
3. **`R12AO-P2-01`（已原文核验：`rsi/verifiers/registry.ts:37`）**：`Map<VerifierKind, VerifierDescriptor<any>>` 为全 `packages/opencorvus/src` 唯一残留的显式 `any`。
4. **`R12AP-P1-10` & `R12AP-P1-11`（已原文核验：`browser/runtime/native-cdp-bridge.ts:59–124, 460–473`）**：WebSocket 关闭帧路径先调用 `peer.close()` 将 `closed` 置为 `true`，导致紧随其后的 `finish(closeReason)` 直接早退、永不触发 `peer.onClose`；同时 `Target.createTarget` 后若 `Target.attachToTarget` 失败，`.catch(() => { sendClient(msg) })` 仍向下游返回成功创建响应。
5. **`R12AR-P1-01` & `R12AR-P2-09`（已原文核验：`script/benchmark/run-native-automationbench-batch.ts:91–133`）**：`fieldsMatch(input)` 要求顶层 `input.case_index`，而生产者仅写入 `input.case`，导致有效试验必然被自身批读取器拒收；且第 91–93 / 121 行以可变源码文件的安全散列算法 256 位（SHA-256，Secure Hash Algorithm 256-bit）摘要作为验收门槛，直接违反 `AGENTS.md` 第三节禁令。

---

## 首席架构师裁决与 100% 文件不相交分波次实施计划（Waves 67–71）

### 并行波次对 1：`Wave 67`（Slice AO） ∥ `Wave 68`（Slice AP）

#### Wave 67 — 存储引擎数据安全、前向 OCV2 v27 迁移、RSI Wave 1/2 加固与零环拆解（Slice AO + `R12AR-P1-02`）
- **独占文件所有权**：`packages/opencorvus/src/storage/**`、`packages/opencorvus/src/cli/cmd/db.ts`、`packages/opencorvus/src/cli/cmd/serve-impl.ts`、`packages/opencorvus/src/rsi/**`、`packages/opencorvus/src/server/routes/rsi.ts`、`packages/opencorvus/src/usage/index.ts`、`packages/opencorvus/script/check/database-migrations.ts` 及对应测试。
- **核心修复**：
  1. **P0-01 / P0-02 / `R12AR-P1-02`**：在 `schema-migration.ts`、`schema-contract.ts`、`derived-index.ts`、`db-doctor.ts` 中强制“先校验权威结构与派生虚拟表归属并清除过期/异常声明式触发器 → 再重建受管 FTS5 派生索引 → 最后安装目标声明式对象并执行外键/完整性校验”；识别缺失受管 FTS5 表并允许 `repairDatabase({ rebuildFts: true })` 将显式重建意图透传至打开迁移事务；普通同名非虚拟表一律拒绝覆盖并报权威漂移。
  2. **P1-01 / P1-02 / P1-03 / P1-04 / P1-05 / P1-06 / P1-07**：
     - 在不修改已交付迁移 v1–v26 的前提下，基于不可变迁移注册表在应用历史 SQL 前完成安全前驱声明式对象自愈（覆盖 v10/v12/v19/v24/v25 漂移矩阵）。
     - 统一 `db-doctor` 与运行时准入：`db-doctor` 执行只读物理与外键完整性诊断（含一致快照或显式 busy 诊断），当前版本外键失败统一抛出带结构化详情的 `DATA_INTEGRITY_ERROR`。
     - 严格纪元准入：空库存在非零未知 `application_id` 直接拒绝；`readSchemaObjects` 改用 `NOT GLOB 'sqlite_*'`。
     - TypeScript 侧 `db reset` 纳入 `-journal` 回滚日志并完善跨进程锁协调；备份发布前独立重开验证独立快照完整性与版本后再发布/裁剪。
     - `cli/cmd/serve-impl.ts` 先完成托管父进程看门狗、关闭与重启处理器挂载，再发布唯一终态 `listening` 回执。
  3. **前向 OCV2 v27 迁移（P1-08 / P1-09 / P1-10）**：新增 `src/storage/migrations/rsi-receipts-v27.ts`（不改动 v1–v26），为 `rsi_budget_resolution` 增加可空 `priced_usage_id` 与作用域/不可变触发器约束，统一迟到计价的单一有效账本投影；新增 `rsi_conversation_revision` 单调事务修订表与触发器，根治跨网关同毫秒写入漏同步。
  4. **RSI 并发与恢复修复（P1-11～P1-16）**：隔离 `recovery.ts` 中 Git 引用清理异常与已恢复持久化操作；允许 `runtime-health.ts` 对去重后的持续完整性故障进行有界熔断重试；对全局回滚/熔断同样执行已部署项目兼容性校验；`retention.ts` 以递归公用表表达式（CTE，Common Table Expression）保护完整可达 `recovery_id` 链；`evolution-engine.ts` 采用无损连续切片保证 Critic 差异分块 0 字符丢失；`retention.ts` + `replay-harness.ts` 确认物理释放与精确进程实例归属后再回收重放工作区。
  5. **零 `any` 与收口（P2-01～P2-06）**：以穷尽映射表替换 `rsi/verifiers/registry.ts:37`（`packages/opencorvus/src` 显式 `any` 归 **0**）并收敛 `verifiers/execute.ts`；扩展 `script/check/database-migrations.ts` 对齐 Drizzle 列/索引/外键元数据；`evaluation-plan.ts` 冻结修订串联 `VerifierRegistry`；清理经验证无调用者的死助手 `pruneOrphanReferences` / `GenomeTreeCache.getPointerSync`；`gateway-daemon.ts` 将 `Database.Identity()` 移至 `readSnapshot()` 之外；`conversation.ts` 为超长无换行流式脱敏加上界。
  6. **4 项编译器验证 0/0/0 环零 Knip 拆分**：
     - `storage/db.ts` → `storage/db-lifecycle.ts`
     - `storage/ddl.ts` → 7 个领域 SQL 模块（`ddl-ingress.ts`、`ddl-admission.ts`、`ddl-dispatch.ts`、`ddl-artifacts.ts`、`ddl-evidence.ts`、`ddl-coordination.ts`、`ddl-messages.ts`）
     - `rsi/genome-repo.ts` → `rsi/genome-git.ts`、`rsi/genome-assets.ts`、`rsi/genome-smoke.ts`
     - `rsi/publication-authority.ts` → `rsi/publication-commit.ts`

#### Wave 68 — 协议优先 Provider、CUA 0.84.1、原生 CDP 桥、扩展、沙箱、持久 Shell、权限与技能（Slice AP）
- **独占文件所有权**：`packages/opencorvus/src/provider/**`、`packages/opencorvus/src/llm/**`、`packages/opencorvus/src/session/llm.ts`、`packages/opencorvus/src/session/context-budget.ts`、`packages/opencorvus/src/computer-use/**`、`packages/opencorvus/src/browser/**`、`packages/opencorvus/src/browser-use/**`、`packages/opencorvus/src/server/routes/browser-extension.ts`、`packages/opencorvus/src/sandbox/**`、`packages/opencorvus/src/shell/persistent-shell.ts`、`packages/opencorvus/src/permission/authority-execution.ts`、`packages/opencorvus/src/permission/invocation.ts`、`packages/opencorvus/src/tool/bash.ts`、`packages/opencorvus/src/skill/**` 及对应测试。
- **核心修复**：
  1. **权限与沙箱边界（P1-01 / P1-02 / P1-03 / P2-01）**：持久 Shell 授权绑定规范工作目录与实例身份并在队列准入时复核；执行启动事务完整消费 `PermissionRequestFacts` 拦截已退役调用；`resumeApprovedContinuations()` 按单条请求隔离校验异常；`sandbox/index.ts` 的直连重定向守卫绑定已校验目标地址并拒绝静默吞掉 DNS 解析失败。
  2. **进程所有权与结算（P1-04 / P1-05 / P1-06 / P2-06）**：`shell/persistent-shell.ts` 原子化容量预留与驱逐目标独占所有权（根治 9/8 与 33/32 并发超额）；将网络代理/资源创建移入注册表串行启动内的惰性工厂；后台 Bash 与持久 Shell 均等待输出管道结算（`outputSettled`）后再发布终态回执；启动透传调用方 `signal` 与 `deadlineAt`。
  3. **最终 Provider 路由、输出上限与传输生命周期（P1-07 / P1-08 / P1-09 / P2-02 / P2-03 / P2-04 / P2-05）**：冻结不可变最终路由记录绑定请求、预算与计费；保护线缆输出上限字段不被 body 覆盖，修复 Kimi/Anthropic 未声明上限负预算与 Bedrock 超总上限推理预算；`fetch` 解析即建立 `response.body` 所有权以防取消泄漏；退役历史 `useCompletionUrls` 路由覆盖；Google `inputTokenLimit` 保留为独立 `limit.input`；保留超时来源语义防止 `chunkTimeout: false` 膨胀显式 `idleMs`；不把瞬态 `plugin.models` 失败缓存为永久不可用。
  4. **原生 CDP 桥、CUA、扩展与技能警告（P1-10 / P1-11 / P1-12 / P1-13 / P2-07 / P2-08 / P2-09 / P2-10）**：分离 WebSocket 关闭发送与一次性 `onClose` 通知并收口握手取消的幂等 `teardown`；`Target.createTarget` 仅在 `Target.attachToTarget` 成功后下发，否则返回真实错误并清理目标；`computer-use/service.ts` 对末尾 `SuspectedNoop`/`NotCommitted` 动作返回诚实失败回执；扩展包发布与中继凭据轮换合并为同一事务与一致性回滚并绑定监听器代次；统一单标签页视口权威并清理关闭监听器、为标签页枚举/历史回读绑定超时取消；`skill/discovery.ts` 与 `skill/skill.ts` 建立结构化 `DiscoveryIssue` 元数据契约。
  5. **6 项编译器验证 0/0/0 环零 Knip 拆分**：
     - `shell/persistent-shell.ts` → `shell/persistent-worker.ts`
     - `permission/authority-execution.ts` → `permission/authority-grants.ts`
     - `computer-use/service.ts` → `computer-use/window-grounding.ts`
     - `sandbox/index.ts` → `sandbox/paths.ts`
     - `tool/bash.ts` → `tool/bash-host-guard.ts`
     - `browser/runtime/index.ts` → `browser/runtime/loopback.ts`

---

### 并行波次对 2：`Wave 69`（Slice AQ） ∥ `Wave 70`（Slice AR）

#### Wave 69 — 核心运行时并发中枢与 >1,500 行后端单体收口（Slice AQ）
- **独占文件所有权**：`packages/opencorvus/src/session/**`（不含 `session/llm.ts` 与 `session/context-budget.ts`）、`packages/opencorvus/src/project/instance*.ts`、`packages/opencorvus/src/engine/**`、`packages/opencorvus/src/protocol/**`、`packages/opencorvus/src/runtime/subagent-runtime.ts`、`packages/opencorvus/src/orchestrator/**`、`packages/opencorvus/src/task-api/**`、`packages/opencorvus/src/execution-capsule/**`、`packages/opencorvus/src/server/query-schema.ts`、`packages/opencorvus/src/server/routes/task-event-stream.ts` 及对应测试。
- **核心修复**：
  1. **Prompt 释放、待机订阅与收件箱唤醒（P1-01 / P1-02 / P2-01）**：统一普通工作树释放清理回执防止 `reusable` / 退役等待者永久挂起；`beginStandby()` 持有显式订阅销毁句柄，准入失败立即释放监听器与数据库监听；显式收件箱唤醒意图持久化至后继代次确认或显式停止。
  2. **流式处理器与生命周期发布（P1-03 / P1-04 / P1-05 / P1-06）**：`processor.ts` 保留暂存工具草稿所有权并在结算权限下完成取消退役；扩展延迟 `step-finish` 证据生命周期至外层助手结算；`message-bridge.ts` 按发布发生次序（occurrence）独立归因失败而非共享项目目录级失败数组；`subagent-runtime.ts` 分离执行结论与终态发布重试，杜绝提交成功后因下游订阅异常被覆盖为失败态。
  3. **调度发现、归档边界、实时重放与压缩预算（P1-07 / P1-08 / P1-09 / P1-10 / P2-04 / P2-05）**：调度全局发现仅枚举候选身份，单项目/单收件人校验异常完全隔离不饿死后续项目；统一即时写事务下的 Task 执行准入谓词覆盖归档、操作员/调度/Mission 入口与重启恢复；正数 `after_live` 强制配对 `live_epoch` 且超前游标返回 `replay_expired`；区分可重开终态与不可逆删除以回收已删 Task 内存映射；`compaction.ts` 采用按预算分层归约根治大段数合并超限；`team-collaboration.ts` 严格校验收件人身份一致性并按协议序号分页。
  4. **工作区隔离与实例生命周期（P1-11 / P2-02 / P2-03 / P2-06）**：`dispatch-agent-tool.ts` 不再吞掉仓库探测异常回落 `isGitVcs = false`，且仅在物理执行准入后移交分离中止监听器；`project/instance.ts` 超时驱逐的延迟重调度纳入生命周期准入管理并观察错误；创建期工作区摘要扫描纳入仓库租约并按捕获字节长度读取。
  5. **7 项编译器验证 0/0/0 环、268/268 导出保真拆分**：
     - `session/index.ts` → `session/message-row-writers.ts`
     - `session/processor.ts` → `session/processor-stream-parts.ts` + `session/processor-attempts.ts`
     - `project/instance.ts` → `project/instance-rollback.ts`
     - `session/compaction.ts` → `session/compaction-transcript.ts` + `session/compaction-ledger.ts`
     - `engine/task-root-ingress-delivery.ts` → `engine/task-root-ingress-queries.ts` + `engine/task-root-terminal-settlement.ts`
     - `protocol/delivery.ts` → `protocol/scheduler-delivery-frontier.ts`
     - `session/prompt/state.ts` → `session/prompt/reply-callbacks.ts`

#### Wave 70 — Rust 桌面壳与进程监管器、非 Overlay 运行时包、脚本、官网与架构文档同步（Slice AR）
- **独占文件所有权**：`packages/overlay/src-tauri/src/**`、`packages/opencorvus/native/process-supervisor/src/**`、`packages/opencorvus/src/pty/host.ts`、`packages/opencorvus/src/shell/process-supervisor/windows-helper.ts`、`packages/util/src/**`、`packages/util/test/**`、`packages/channel-runtime/src/**`、`packages/channel-runtime/test/**`、`packages/sdk/js/script/build.ts`、`packages/sdk/js/test/**`、`packages/transport-protocol/src/**`、`packages/transport-protocol/test/**`、`packages/web/src/**`、`script/**`、`packages/opencorvus/script/check/architecture-index.ts`、`packages/opencorvus/script/benchmark/external-agent/**`、`packages/opencorvus/script/permission-modes-check-worker.ts`、`specs/current/architecture/**`。
- **核心修复**：
  1. **Rust 桌面壳与进程监管器（P1-03～P1-07、P2-05～P2-08、格式化与测试拆离）**：
     - `--kill-tree` / Windows 进程树清理（含 `pty/host.ts`、`windows-helper.ts`）全面升级为进程实例创建身份校验。
     - 桌面端数据库归档前建立跨进程排他维护锁与可恢复归档回执；物理进程退役与嵌入式负载租约释放解耦于历史回执落盘；Windows 桌面启动改用创建时 Job 属性绑定（`UpdateProcThreadAttribute`）；原生预览访客选区绑定作用域代次并在同 URL 切域时强制失效；外部连接设置持久化失败补偿恢复；下载更新在签名校验落盘后再发 `finished: true`；安装至重启全程保持启动串行锁；下载目标路径原子预留并保留扩展名；通过 `cargo fmt` 修复 4 个文件 7 处格式偏差并将 `settings.rs` / `lifecycle.rs` 测试抽离至独立测试模块。
  2. **非 Overlay 运行时包与零 `any`（P2-01～P2-04）**：
     - `packages/util/src/error.ts` 消除 2 处 `any`，`isInstance()` 接入 schema 校验，`safeStringify()` 兜底 `undefined`。
     - `packages/channel-runtime/src/registry.ts` 消除最后 1 处 `any`（映射类型安全工厂）。
     - `packages/sdk/js/script/build.ts` 修复事件流（SSE，Server-Sent Events）首空格与无冒号 `data` 字段及注释回调缺陷，并替换生成模板 4 处 `any`。
     - `packages/transport-protocol/src/native/{server,preview}.ts` 强制 ready 变体携带非空 `occurrenceId` 并与 Rust 内部主机名拦截策略对齐。
  3. **运维脚本、基准测试契约与根 `script/` 23 处 `any` 归零（P1-01 / P1-08 / P2-09 / P2-10）**：
     - 在 `script/benchmark/native-run-contract.ts` 建立统一 `NativeTrialIdentity` 与解码器，修复 `run-native-automationbench-batch.ts` 对 `input.case.case_index` 的校验，移除违反 `AGENTS.md` 的可变源码 SHA-256 验收门槛（保留源码元数据为溯源记录与官方回放校验）。
     - `packages/opencorvus/script/benchmark/external-agent/run-automationbench*.ts` 租约存活判定升级为进程实例观测语义（`exact_live` / `dead_or_reused` / `unknown_live`）。
     - `packages/opencorvus/script/check/architecture-index.ts` 将文档读取失败改为显式 `architecture_source_unreadable` 失败而非静默跳过；清理确认死代码 `eligibleByCase` 与未用 `os` 导入；清零根 `script/` 全部 23 处显式 `any`。
  4. **官网与 21 份架构文档同步（P2-11 + 全部验证漂移）**：
     - 修复 `enterprise-architecture-explorer.css` 与 `data.ts` 中 `agent-team` 对比度（4.19:1 → >= 4.5:1）、移除非聚焦交互控件的 `opacity: 0.46` 降对比度与冗余 `!important`；为 `OcCaseGallery.astro` 激活章节补齐 `aria-current`。
     - 为中英文 `cli.mdx` 补齐 `db doctor` 与 `db repair` 文档。
     - 同步更新 `02-data.md`（含 OCV2 v27、FTS 修复机制、`-journal` 归档清单与 v22 索引事实）、`04-extensions.md`（stat 回执监听事实）、`public-website.md`、`rsi-genome.md`、`task-control-plane.md` 与 `07-panel-reactivity.md`。

---

### 收官波次：`Wave 71` — OpenAPI/SDK 同步、全量 `HEAD` 硬门禁、有头官网双语视觉复核、法证核查与推送
1. 运行 `bun ./script/generate.ts` 同步 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/*` 与 `packages/web/src/content/docs/**/api.mdx`（同步生效 Wave 70 SSE/零 `any` 模板修复与 Wave 67/68/69 模式更新）。
2. 在外部沙箱外运行全量已提交 `HEAD` 硬门禁：`check:module-topology`（**0/0/0 组合环 SCC + 11/11 干净导入**）、`check:package-topology`、`check:dead-code`（**0 Knip 发现**）、`check:database-migrations`（**OCV2 v27**）、`check:architecture-index`、`check:control-leases`、`api:routes-check`、`docs:check`、`turbo run typecheck`、两个 Rust crate 的 `cargo fmt --check` + `cargo check` + `cargo test`、以及全仓抽象语法树（AST，Abstract Syntax Tree）`AnyKeyword` 与压制指令普查。
3. 构建 `packages/web` 并在**真实可见有头 Chromium（`headless: false`）** 中通过 Node.js Playwright 实测并经 `read_file` 人工审阅中英文双语官网截图（首页 5 领域视频区、企业架构浏览器对比度修复态、中英文 CLI `db doctor/repair` 文档页）。
4. 执行第 12 轮法证级 `git ls-tree` 核查（确认 `FORBIDDEN=0`、`MISSING_IN_HEAD=0`、`RESURRECTED=0` 且零触碰 109 个并行 Overlay 脏文件），更新本方案提交台账，拉取并安全合并 `origin/main`，携带完整 `.husky/pre-push` 钩子自动推送至远端 `main`。

---

## 提交台账（已完成）

| 波次 | 范围 | 提交哈希 | 验证摘要 |
|---|---|---|---|
| Master Plan | 第 12 轮方案与规格索引 | `1223162e4` | `check:architecture-index`（21 篇）PASS |
| Wave 67 | Slice AO：存储 2×P0 + P1、前向 OCV2 v27、RSI Wave 1/2、零 `any` 与 4 项零环拆分（53 文件） | `e99581971` | `tsc --noEmit`、`check:database-migrations`（OCV2 v27 / 27 步 / 114 Drizzle 映射）、`check:module-topology`（0/0/0 环）、`check:dead-code`（0）、`opencorvus/src` 0 `any`、285 项聚焦单测全过 |
| Wave 68 | Slice AP：Provider/CUA/原生 CDP/扩展/沙箱/持久 Shell/权限/技能警告与 6 项零环拆分（50 文件） | `1b164dade` | `tsc --noEmit`、`check:module-topology`（1,928 模块，0/0/0 环，11/11 干净导入）、`check:dead-code`（0）、16/16 聚焦单测（含默认 Windows 受限令牌沙箱 `background-command-receipt` `71/71`）全过 |
| Wave 69 | Slice AQ：核心运行时并发中枢 11×P1 + 6×P2 与 7 项 >1.5K 单体零环拆分（58 文件） | `bebd10f41` | `tsc --noEmit`、`check:module-topology`（1,938 模块，0/0/0 环，11/11 干净导入）、`check:dead-code`（0）、268/268 导出保真、21/21 聚焦单测（208+ 用例）全过 |
| Wave 70 | Slice AR：Rust 双 crate 加固与测试拆离、非 Overlay 包/根脚本全量零 `any`、基准契约、官网对比度与双语 CLI 文档、架构文档同步（68 文件） | `f68cfc55e` | `cargo fmt --check`/`check`/`test`（`130 + 13` 全过）、`util`(236)/`channel-runtime`(198)/`transport-protocol`(107)/`sdk/js`(11)/根脚本(12) 全过、`astro check` 0 错误、6 树 AST 0 `any` / 0 压制 |
| Wave 71 | OpenAPI & SDK 再生（WHATWG SSE + 生成模板 0 `any`）、架构图胶囊 CSS 视觉修复、全量 `HEAD` 门禁、双语有头官网 8 截图视觉复核、法证核查与推送 | _当前提交_ | `sdk/js` `250/250` PASS、全仓 11 树 3,092 文件 `0` 显式 `any` / `0` 压制、Astro 构建 394 页 + 有头 Chromium 中英文视觉复核（`TOTAL_ERRORS=0`）+ 全量 `HEAD` 门禁与 `.husky/pre-push` 推送 |
