# OpenCorvus 第四轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 16–21）

- **日期**：2026-12-20
- **基线提交**：`89db25b00`（第一轮 Wave 1–5、第二轮 Wave 6–10、第三轮 Wave 11–15 共 16 个治理提交已全部合入 `origin/main`）
- **状态**：已完成（Wave 16–21 全部 6 个波次已完成实施、主代理独立验收并合入 `main`）

---

## 0. Recall

### 0.1 用户原始要求

> “继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化”

### 0.2 四路第四轮只读 Astra 深度审计证据（104 项新增实证发现）

本轮聚焦前 15 波尚未深挖的核心控制面、多模态/配置/存储平台栈、Overlay 超巨单体与交互画布、以及官网/生态/21 篇架构文档与 8 份根手册，展开四路并行只读深度审计（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`，严格 `-s read-only --ephemeral`，零写入、零二次委托）：

1. **Slice I — 控制面与并发核心（`worktree/`、`workspace/`、`snapshot/`、`scheduler/`、`continuous-goal/`、`orchestrator/`、`mission/`、`work-ledger/`、`workbench/`、`task-root-ingress-delivery.ts`、`execution-capsule/`）**：确认 **28 项发现（P0 × 7、P1 × 15、P2 × 6）** + 1 处全仓零引用导出（`Ownership.Worktree.releaseDirectoryOwners`）+ 4 处局部失效代码。
2. **Slice J — 平台配置/扩展、多模态自动化栈、Office 引擎、认证/用量与数据库 v23 / 旧包入口专项评估**：确认 **24 项发现（P0 × 1、P1 × 13、P2 × 10）** + 7 处零引用导出 + 3 个废弃配置键，并通过纯内存实验精确定位 `qualification.test.ts:485` 根因及完成 **数据库 v23（`R3E-P1-06` + `memory_embedding`）** 与 **`bin/opencorvus`（`R3H-P2-19`）** 可行性验证。
3. **Slice K — Overlay 超大单体（5,140 行 `main.tsx` / 4,480 行 `tree-writer.ts`）、主工作区与交互产物画布、超大样式表与双语残余**：确认 **26 项发现（P0 × 1、P1 × 12、P2 × 13）** + 16 处产品硬编码英文 + 2 处无障碍矛盾 + 9 个无消费 CSS（Cascading Style Sheets，层叠样式表）类 + 5 个死导出 + 3 条失去生产入口控制链 + 1 处静态导入环 + 完整无环拆分蓝图。
4. **Slice L — 全仓生态、官网 `packages/web`、122 专家团/模板/技能、`channel-runtime`/`inspect-benchmark`/`nix`/`github` 与 21 篇架构文档/8 份根手册**：确认 **26 项发现（P0 × 0、P1 × 11、P2 × 15）** + 7 红 / 3 黄 / 11 绿架构文档核查表 + 4 红 / 4 黄根手册 + 死文件 `packages/web/src/i18n/locales.ts` / `declaredCompositionSquadIDs` / `dedupe-lead.cjs`（同时确认 122 专家团 manifest v2、133 工作流、640 节点、42 平台工具引用与 66 对官网文档、11 对博客静态结构健康）。

**主代理独立代码复核**：已逐行核验 7 处最高危 P0/P1 原始代码——[worktree/gc.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/worktree/gc.ts#L345-L408)（确认 `Candidate` 无物理代次/提交令牌且 `apply()` 未在锁内重证清洁度与未合入提交）、[automation-projection.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/scheduler/automation-projection.ts#L510-L553)（确认 `failure_count` 取自 `latestFire` 而 `pending_fire_id` 取自 `pendingFire` 导致跨 Fire 无限重试）、[presentation.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/work-artifact/presentation.ts#L1647-L1675)（确认 `readZipEntryBounded` 未传 `preventClose: true` 导致 `@zip.js/zip.js` `finally` 二次关闭异常覆盖 8 MiB 限额错误）、[gui/screenshot.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/gui/screenshot.ts#L29-L46)（确认传入 `match` 时跳过 OpenCorvus 窗口身份校验）、[overlay/src/utils/log.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/src/utils/log.ts#L102-L150)（确认 `_flushQueue` 重入与外发缺少连接归属绑定）、[overlay/src/services/events.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/src/services/events.ts#L390-L419)（确认 `task.rewound` 只读 `event.properties` 漏读 `event.payload` 且直接绕过 `tree-writer` 裁剪渲染树）、[channel-runtime/src/main.ts](file:///d:/myhexin-local/opencorvus/packages/channel-runtime/src/main.ts#L21-L26)（确认独立入口向 `OPENCORVUS_CONFIG_CONTENT` 注入已退役根级 `permission`）。

### 0.3 并行工作区保护边界

本轮严禁修改、覆盖、回滚或混入提交当前工作区仍活跃的 6 个并行文件及历史清理：
- 代码并行：`packages/opencorvus/src/bun/index.ts`、`src/engine/control-lease.ts`、`src/engine/task-root-fact-store.ts`、`src/protocol/delivery-projection.ts`、`src/protocol/delivery.ts`、`test/scheduler-task-root-message-schema.test.ts`；
- 产物与记录并行：`script/video/**`、`specs/artifacts/**`、`specs/records/2026-12/2026-12-15-*.md`、`2026-12-19-rsi-remediation.md`、`packages/opencorvus/script/benchmark/rsi-longitudinal/**`。

---

## 1. 首席架构裁决（第四轮核心原则）

1. **全部 9 项 P0 立即根治，不留任何数据丢失、跨连接泄漏、越权截屏、死锁或永久漏唤醒路径**。
2. **先单一事实源与契约收敛，再物理拆解超巨单体**：Overlay 在 Wave 20 中先修复连接/事件/回溯/轮次/操作归属与依赖环，再按验证过的 L0–L5 拓扑无环拆解 `main.tsx`（5,140 行）与 `tree-writer.ts`（4,480 行），保持唯一卡片写入者与零 UI（User Interface，用户界面）自动化测试红线。
3. **数据库结构演进 v23 独立成波（Wave 19）**：先固化已交付 v1 历史 DDL（Data Definition Language，数据定义语言）基线与独立历史升级测试，再通过版本化迁移 v23 同时落地 `R3E-P1-06`（`interactive_artifact.mcp_tool_call_id` + 部分唯一索引）与 `memory_embedding` 物理退役（保留 `memory_chunk` 与全文检索完整无损）。
4. **完整退役第三轮延后的私有包旧启动链（`R3H-P2-19`）**：在 Wave 18 中一并删除 `packages/opencorvus/bin/opencorvus`、`script/postinstall.mjs`、`script/published-package-bin.mjs`、私有包 `bin` 字段与 `knip.config.js` 伪入口并同步 `bun.lock`，保留 `OPENCORVUS_BIN_PATH` 与原生发行包入口。
5. **保护经四路核实健康的架构边界**：保留 `skill/` vs `mission-skill/` vs `capability/`、`browser/runtime` vs `browser/webpage` vs `browser-use` vs `browser-preview` vs `computer-use` vs `gui` vs `vision-toolkit` vs `visual-qa`、`continuous-goal/` vs `Delivery Slice`、`work/` vs `work-ledger/` vs `mission/` vs `workbench/`、现有 27 个依赖补丁及 `examples/parcel-notes`。
6. **验证红线**：非 UI 波次（Wave 16/17/18/19）以聚焦正向单测 + `typecheck` + 真实检查器验收；UI 波次（Wave 20 Overlay & Wave 21 官网改动）必须经真实服务 + Node.js Playwright 有头可见 Chromium（`headless: false`）双语浅/深色截图人工复核；严禁新增或运行任何 UI 自动化测试。

---

## 2. 六波次收敛实施方案（Waves 16–21）

### Wave 16 — 工作树/工作区/快照/执行胶囊物理所有权、安全 GC 与验收配置统一

- **解决发现**：`R4I-P0-01`、`R4I-P0-02`、`R4I-P0-07`、`R4I-P1-10`～`15`、`R4I-P2-05` + 死导出 `Ownership.Worktree.releaseDirectoryOwners`。
- **精确改动**：
  1. **Workspace 物理身份唯一性（`R4I-P0-01`）**：消除 `wrk_A-B` 与 `wrk_a_b` 经有损规范化共享同一目录/分支的碰撞（采用无损确定性物理键或唯一哈希后缀）；`Worktree.create({ reuseIfValid: true })` 与删除路径校验该物理目录唯一归属当前 Workspace（历史冲突拒绝跨删并报告）。
  2. **Worktree GC（Garbage Collection，垃圾回收）发生时重证与命名重建保护（`R4I-P0-02`、`R4I-P0-07`）**：`WorktreeGC.Candidate` 绑定检查时的物理目录身份/提交/时间；`apply()` 取得独占租约与 Git 写锁后于首个破坏性动作前重证清洁度、未合入提交与无新所有者，有变则转为保留；`reclaimInfo()` 区分 `ENOENT` 与不可读权限错误，缺失目录但分支仍有未合入提交或非当前工作树归属时保留并报错而非强制删分支。
  3. **Git 写租约持续校验、`merge_back` 精确提交绑定与冻结计划消费（`R4I-P1-10`～`12`）**：`worktree/git-lock.ts` 暴露租约失效信号与关键效果前 `assertOwned()`；`merge_back` 核验工作树实际当前分支等于目标分支并把第一阶段产出精确提交绑定到第二阶段快进发布与结果核验；`Worktree.create()` 直接消费并锁内重验 Workspace 冻结的 `NamedPlan`（含主分支）。
  4. **执行胶囊可重入初始化与启动取消屏障（`R4I-P1-13`、`R4I-P1-14`）**：OCI（Open Container Initiative，开放容器倡议）容器目录初始化分阶段核验已有目录/软链/原子 `config.json` 以支持崩溃重入；将 `wrapTaskCapsuleCommand`、容器准备与 `processFile` 纳入统一物理启动登记与取消屏障。
  5. **统一 `CheckConfig` 创建/更新解析、Snapshot 恢复独立索引与死导出清理（`R4I-P1-15`、`R4I-P2-05`）**：显式 `lint: false` / `enabled: false` 严格优先于自动发现且创建与更新共用同一解析器；`snapshot/index.ts:checkoutSnapshotPaths()` 使用独立 `GIT_INDEX_FILE`；删除零引用 `Ownership.Worktree.releaseDirectoryOwners`。

### Wave 17 — 控制面冷启动恢复、自动化防死锁与精确重试预算、Dispatch 收敛与持续目标隔离

- **解决发现**：`R4I-P0-03`～`06`、`R4I-P1-01`～`09`、`R4I-P2-01`～`04`、`R4I-P2-06` + 4 处局部失效代码。
- **精确改动**：
  1. **自动化单名额防嵌套死锁、按 Fire 精确重试预算与全局模式校验（`R4I-P0-03`、`R4I-P0-04`、`R4I-P1-08`、`R4I-P2-01`、`R4I-P2-02`）**：
     - 将 `schedule(run)` 持久 Fire 受理与物理执行池名额彻底解耦（工具提交持久化 Fire 并返回可追踪受理回执，避免在同步等待下游期间占住执行池形成单名额死锁，同时透传取消信号）；
     - 统一三套自动化投影归约函数与 `deterministicAutomationID`，重试预算 `failure_count` 严格绑定当前领取的 `pendingFire.id`（不再错取 `latestFire`）；
     - 工具恢复入口统一经由 Fire frontier 校验 `available_at`；全局范围自动化在输入契约即拒绝无法执行的 `executionMode: "worktree"`；删除 `automation-service.ts` 未使用的 `state` 与不可达 `!row`。
  2. **冷启动全量义务发现、单分派准备崩溃恢复与停止/预算/协调统一语义（`R4I-P0-05`、`R4I-P0-06`、`R4I-P1-01`～`06`、`R4I-P2-06`）**：
     - 统一项目冷启动 `listRecoverableTaskIDs()` 与运行中恢复判定：已写入 `dispatch_settlement` 但尚未产生回送 ingress/抑制回执/停止覆盖的 Task 必被发现；
     - 将已提交 `dispatch_lineage` 但尚未创建 `WorkerTurnDescriptorTable` 的单成员 `dispatch_agent` 纳入统一恢复（与集合成员共用恢复与失败结算语义）；
     - 基础设施错误预算绑定真实外部请求业务轮次（告别已退役的 `execution_epoch` 重开假设）；`assertTaskDispatchesSettledInTransaction()` 纳入停止波次过滤；预算抑制最后一个 Worker 回送时在事务内统一触发 `task.settled` 与父 Mission 通知；`agent-coordination.ts` 改用 `(execution_epoch, sequence)` 停止覆盖取代墙钟 `>=` 与虚拟 `epoch + 1`；工作树任务所有者释放绑定精确停止/空闲代次标记；`reconcilePendingTaskCancellations()` 返回结构化失败聚合至启动恢复；清理 `0 AS terminal` 死判定。
  3. **持续目标多项目取消隔离、并行 Dispatch 完整收敛与只读 Mission 状态投影（`R4I-P1-07`、`R4I-P1-09`、`R4I-P2-03`、`R4I-P2-04`）**：
     - `continuous-goal/controller.ts` 区分批量准入截止时间与单目标独立回复取消信号，慢项目超时不再取消其他项目已激活回复；
     - `dispatch-agents-tool.ts` 与恢复入口改用非污染检查点写入链与完整已准入成员等待屏障；
     - `mission/projection.ts` 状态查询改走纯只读 Task 事实投影（移除隐式 `workbench_brief_snapshot` 写入并统一单一读取快照），`panel/task-query.ts` 与 `status/task-status-snapshot.ts` 复用权威 `TaskActivityStatus`。

### Wave 18 — 平台安全边界、Office 流修复、配置/Hooks/技能/专家团/认证/用量收敛与 `bin/opencorvus` 退役

- **解决发现**：`R4J-P0-01`、`R4J-P1-01`～`11`、`R4J-P2-01`～`10`（含 `R3H-P2-19` 完整退役、7 处死导出、3 个废弃配置键迁移退役）。
- **精确改动**：
  1. **P0 Panel 截图窗口身份收窄（`R4J-P0-01`）**：`gui/screenshot.ts`、`panel/capability.ts` 与 `tool/panel.ts` 强制限制截图仅面向受管 OpenCorvus 产品窗口/进程身份（移除可任意跨应用截屏的通用 `match` 旁路，保留明确错误契约）。
  2. **Office/Skill/专家团受限归档流所有权统一（`R4J-P1-01`、`R4J-P1-11`）**：抽取共享受限 ZIP 条目读取原语，`entry.getData` 显式传入 `preventClose: true` 并在成功读取后关闭流、失败路径完整保留原始限额错误（彻底修复 `test/work-artifact/qualification.test.ts:485`），并接入 `skill/manager.ts` 与 `expert-squad/manager.ts`。
  3. **专家团/配置/Hooks/Mission Skill/Visual QA 契约统一（`R4J-P1-02`～`06`、`R4J-P2-01`、`R4J-P2-05`、`R4J-P2-10`）**：
     - `expert-squad/prompt-profile-resolver.ts` 统一 `inspection` 与 `execution` 对禁用 MCP 服务（含完整声明 + `enabled: false`）的判定，明确 `projectedAgentIDs`/`projectedToolIDs` 聚合语义；
     - `config/config.ts` 将历史能力迁移作用于未展开原始 JSONC AST（不回填 `{env:...}`/`{file:...}` 展开值，非法类型报带路径错误），对无生产消费者的 `autoupdate`、`experimental.disable_paste_summary`、`experimental.primary_tools` 提供无损迁移退役，删除未实现的 `wellknown.ts:remote_config` 并修正 `small_model` 公开描述；
     - `config/config.ts` 直接复用 `hooks/matcher.ts` 事件与条目 Schema，隔离单事件校验错误避免连带丢弃合法及 `fail_closed` Hook；
     - `mission-skill/runtime.ts` 与 `capability-runtime-catalog.ts` 共享同一次资格计算结果；`visual-qa/agent.ts` 依据最终可执行工具集装配 Browser Use 指令；解耦 `flag/flag.ts` 跨生态连锁禁用。
  4. **Provider 目录诊断与修订缓存、组织认证上下文、长上下文定价与浏览器/桌面/编码栈收拢（`R4J-P1-07`～`10`、`R4J-P2-02`～`04`、`R4J-P2-06`～`07`）**：
     - `provider/models.ts` 绑定文件路径与 mtime/stat 修订缓存并纳入 Provider 缓存身份；`provider/operations.ts` 在生成凭据缺失前先区分目录不可读/目标模型未投影；
     - 统一 `WellKnownManifest` 解析，组织认证环境值经配置求值上下文传入而不再隐式污染 `process.env`；
     - `provider/provider.ts:mergeModelCost` 复用目录定价归一化保留显式 `cost.context_over_200k` 并记录真实认证来源；
     - `browser-use/runtime-host.ts` 改为基于实际依赖图的开发包缓存；统一浏览器启动参数与信号策略；`computer-use/service.ts` 不再吞掉显式配置读取异常；`coding-cli/index.ts` 单代理 `resolve(cliID)` 隔离其他代理配置故障。
  5. **退役旧包启动链（`R4J-P2-08` / `R3H-P2-19`）与 7 处零引用死导出清理（`R4J-P2-09`）**：
     - 删除 `packages/opencorvus/bin/opencorvus`、`script/postinstall.mjs`、`script/published-package-bin.mjs`、私有 `packages/opencorvus/package.json` 的 `bin` 声明与 `knip.config.js:44` 伪入口并同步 `bun.lock`（通过 `check:package-topology`）；清理 7 处实证零引用导出并重生成受配置字段变更影响的 SDK/API 文档。

### Wave 19 — 数据库架构版本 v23：固化 v1 基线 + MCP App `mcp_tool_call_id` 持久绑定（`R3E-P1-06`）+ `memory_embedding` 物理退役

- **解决发现**：`R4J-P1-12`（`R3E-P1-06`）、`R4J-P1-13`（`memory_embedding` 退役与 v1 基线防漂移）。
- **精确改动**：
  1. **固化已交付 v1 基线 DDL 并封堵检查器盲点**：将历史 v1 基线定义从当前动态 Drizzle 表注册表解耦，固定包含原 `memory_embedding` 且不泄漏后续新增列/索引；新增独立历史结构升级测试，从真实冻结的 v1 与 v22 文件数据库快照升级至 v23 并校验备份、完整性与失败回滚。
  2. **实现并注册版本化自动迁移 v23**：
     - 为 `interactive_artifact` 新增可空列 `mcp_tool_call_id TEXT` 及部分唯一索引 `interactive_artifact_mcp_call_idx(message_id, mcp_tool_call_id) WHERE mcp_tool_call_id IS NOT NULL`；
     - 物理删除零业务消费者的 `memory_embedding` 表并移除 `MemoryEmbeddingTable` 活跃声明，完整保留 `memory_chunk`、正文与全文检索索引及既有历史数据。
  3. **贯通 MCP App 调用绑定、终态不可逆与横向恢复/复制/导出**：
     - 更新 `interactive-artifact/{schema,persist,mcp-app,mcp-app-lifecycle,mcp-app-host}.ts`、`session/{processor,index,interrupted-assistant-recovery,rollout-resources,event-log}.ts`、`tool/{surface-resolver,dispatcher}.ts`，将 `mcp_tool_call_id` 贯穿首次原子发布、重入查找、真实终态绑定（禁止下游失败覆盖已确认完成）、中断恢复、会话复制与导出重放；
     - 通过 `bun run check:database-migrations`（OCV2 target version 23）及真实文件库 v22→v23 升级/回滚正向单测。

### Wave 20 — Overlay 跨连接日志安全、重连/回溯/轮次正确性、交互反馈与双语无障碍收敛及 `main.tsx`/`tree-writer.ts` 无环拆分

- **解决发现**：`R4K-P0-01`、`R4K-P1-01`～`12`、`R4K-P2-01`～`13` + 16 处硬编码双语 + 2 处无障碍矛盾 + 9 个死样式类 + 5 个死导出 + 3 条死控制链 + 1 处导入环 + `main.tsx`/`tree-writer.ts` 拆解。
- **精确改动**：
  1. **连接/流式/回溯/轮次核心修复（`R4K-P0-01`, `R4K-P1-01`～`06`）**：
     - `utils/log.ts` 为所有日志条目与上传队列绑定连接身份，连接切换立即退休旧队列、回调与查看器隔离记录；
     - 分离回放取消、历史分页取消与会话退休，确保普通任务恢复保留历史分页；将 `replayLive: false` 严格限定为过期恢复的首次握手；
     - `services/events.ts` 统一按实际 `payload` 解析 `task.rewound`（含清游标），并交由 `tree-writer` 唯一入口原子裁剪消息/部件/轮次/吞吐量/渲染树与统计索引；
     - `mergeLatestConversationTail()` 同步退休旧历史分页请求并消费 `eventReplay.complete` 后续页；`handleSessionStatus()` 与 `conversation-agents.ts` 在所有共享副作用前完成 `(session, message, orderingKey)` 顺序守卫。
  2. **操作归属、真实反馈与 P2 收敛（`R4K-P1-07`～`12`, `R4K-P2-01`～`13`）**：
     - `refreshConversationTurnArtifacts()` 绑定请求代次；`OperatorSteerBox` 按连接/项目/任务/会话隔离缓存、拆分草稿/重试/回执淘汰并增加 `isComposing` 守卫；用带目标与代次的停止操作记录取代全局 `composerStopping`；`WorkspaceSearchPanel` 绑定冻结查询快照并在批量替换确认框展示冻结查找/替换原文；`BrowserPreviewPanel` 与 `DiffView`/`DiffPreviewPanel` 尊重 `sendContextToChat()` 布尔结果，失败保留草稿并提示；连接退休时原子清理右侧产物标签与条目并在 `InteractiveArtifactPart` 资源键纳入连接代次；修复 `P2-01`～`13`（含 `installSystemThemeListener` 注销、统一 `clipboard-copy`、Board 校验后写 ETag、Save-All 批次反馈、Presentation/Spreadsheet 契约、RightDock 分隔条语义与分屏方向统一）。
  3. **双语/无障碍/样式修复、死链清理与 `main.tsx`/`tree-writer.ts` 无环拆分**：
     - 补齐全部 16 处产品硬编码文案与本地化数字/时间格式化（保留技术标识与原文）；修复 `SidebarEvolution` 动态开闭标签与自进化栏宽度 ARIA（Accessible Rich Internet Applications，无障碍富互联网应用）范围；修复 `conversation.css` `prefers-reduced-motion` 被后置规则覆盖与 MapLibre 深色模式控件白底；
     - 消除 `chat.ts → workspace.ts → connection-projection.ts → chat.ts` 静态导入环；删除 5 个死导出、9 个无消费样式类与 3 条失入口控制链（`GoalDialogHost`、`pendingPrimaryBrowserPreviewNavigation`、不可达 `rewindDisabled()` 与旧 `resetWorktree`）；
     - 按 Slice K 无环蓝图拆解 `main.tsx`（5,140 行）与 `tree-writer.ts`（4,480 行，保持唯一卡片写入契约）；
     - 完成 Node.js Playwright 有头可见 Chromium（`headless: false`）双语浅/深色实页截图人工复核。

### Wave 21 — 生态契约修复、独立 Channel Runtime、Inspect 基准、官网双语与下载统一、Nix/Action 及 21 篇架构文档与 8 份根手册全面对齐

- **解决发现**：`R4L-P1-01`～`11`、`R4L-P2-01`～`15` + 7 红 / 3 黄架构文档 + 4 红 / 4 黄根手册 + 确定私有死文件清理。
- **精确改动**：
  1. **代码与契约修复（`R4L-P1-02`～`04`, `R4L-P1-08`～`09`, `R4L-P2-10`～`13`）**：
     - `packages/channel-runtime/src/{main,runtime-config,permission-profile}.ts` 移除已退役根级 `permission` 注入，改为当前统一配置/权限契约与规范工具名，删除无消费者 `SLACK_ALLOWED_USER_IDS`，复用 `@opencorvus-ai/util/runtime-directories` 消除重复 `runtime-paths.ts`；
     - `packages/inspect-benchmark` 普通 Task 适配器显式校验必填 `prompt_profile` 并对齐测试；
     - 统一官网下载清单单一来源（收敛 `landing-download.ts`/`landing-downloads.ts`、修复 `script/build-landing-dist.ts` 空列表越界、建立干净检出构建前置契约）；
     - 修复 `nix/node_modules.nix` 源文件集合（纳入 `script/`）、`nix/opencorvus.nix` `./node_modules.nix` 与 `.com` 主页、`flake.nix` `nodejs_22`；修复 `github/action.yml` SDK 构建步骤与 `github/README.md` 示例；清理 `.env.example` / `turbo.json` 无消费者环境变量；对齐 `knip.config.js`/`biome.json` 覆盖面。
  2. **官网、内置技能、21 篇架构文档与 8 份根手册全面对齐（`R4L-P1-01`, `R4L-P1-05`～`07`, `R4L-P1-10`～`11`, `R4L-P2-01`～`09`, `R4L-P2-14`～`15`）**：
     - 修正全部 Task 创建示例与内置技能补齐必填 `promptProfile`；重写中英文 `lsp.mdx` 反映当前 LSP 与 `code_intel`；清除 `sdk.mdx` / `operations.md` / `delivery-slice-task.mdx` 已退役方法；更新 `EnterpriseArchitectureExplorer.astro` 同步 46 项 `ENGINE_ARTIFACT_KINDS`、8 处失效路径与中文标题；补齐 `render-api-md.ts` 中文标题与操作摘要；修复 `OcFooter.astro` 快速开始链接、`overview.mdx` 桌面 19 模块结构与中文菜单术语、统一 CLI 与 `tools.mdx` 描述；修复 `skills/automationbench-experiment/SKILL.md` 执行器说明；
     - 全面修订 7 篇红级 + 3 篇黄级 `specs/current/architecture/*.md` 与 8 份根手册（统一 Bun 1.4.3、修复 `RELEASE.md` 安装器命令、`CODEBASE_STRUCTURE.md` 根脚本、`BUILD_AND_DEV_QUICKSTART.md` / `LOCAL_PACKAGING.md` 版本与个人路径）；删除确定死文件 `packages/web/src/i18n/locales.ts`、`declaredCompositionSquadIDs` 与 `packages/web/qa/dedupe-lead.cjs`；
     - 若改动官网组件，执行官网构建及真实有头 Chromium 视觉复核。

---

## 3. 实施与验收记录

### Wave 16 验收记录（2026-12-20，提交 `3ebbab453`）

- **交付范围（22 个 `packages/opencorvus` 文件：新增 `src/workspace/physical-ownership.ts`、`test/wave16-worktree-capsule-checks.test.ts`，修改 20 个；同步重生成 `packages/sdk` 与中英文 `reference/api.mdx` + 本方案与索引，共 30 文件）**：
  - **Workspace 无损唯一物理身份（`R4I-P0-01`）**：新增 `workspace/physical-ownership.ts`，以原始不可变 ID 的无损十六进制后缀构造工作树与分支身份并在创建、复用、删除与事务发布前核验全局目录与仓库分支唯一归属，`experimental.ts` 补齐 HTTP 409 冲突契约。
  - **Worktree GC 锁内重证与安全命名重建（`R4I-P0-02`, `R4I-P0-07`）**：`worktree/gc.ts` 候选绑定物理身份、项目代次、分支、HEAD commit 与检查时间，`apply()` 取得独占权与 Git 写锁后于破坏性操作前重证清洁度与归属；`worktree/index.ts` 区分 `ENOENT` 与观察异常，保留未合入分支。
  - **Git 写租约持续校验、`merge_back` 精确提交绑定与冻结计划消费（`R4I-P1-10`～`12`）**：`worktree/git-lock.ts` 暴露失效信号与每阶段前 `assertOwned()`；`merge_back` 核验实际当前分支与注册表并绑定精确提交快进发布；`Worktree.create()` 消费并锁内重验冻结 `NamedPlan`。
  - **执行胶囊可重入初始化、启动取消屏障、`CheckConfig` 统一、Snapshot 独立索引与死导出清理（`R4I-P1-13`～`15`, `R4I-P2-05`）**：`oci-task-container.ts` 支持目录/软链重入校验与原子 `config.json`、`process-supervisor.ts` 统一准备/取消/进程文件清理屏障；`engine/check-config.ts` 统一创建与更新保留显式禁用；`snapshot/index.ts` 恢复使用独立临时 `GIT_INDEX_FILE`；删除零引用 `Ownership.Worktree.releaseDirectoryOwners`。
- **主代理独立复核与验证证据**：
  - `bun run --cwd packages/opencorvus typecheck`：退出码 0，零诊断。
  - 重生成 SDK 与 API 文档后 `bun run api:routes-check` & `bun run docs:check`（465 ops, 28 groups）：全部通过。
  - 5 组核心测试（`wave16-worktree-capsule-checks` 12/12、`workspace-lifecycle`、`worktree-readiness`、`worktree-merge-safety`、`worktree-gc-non-git`）：**38 pass, 0 fail**（130 断言；Astra 另覆盖去重 87/87 通过；注：Windows 宿主机未执行 5 项需真实 Linux/systemd 容器的集成测试）。

### Wave 21 验收记录（2026-12-20，提交 `0898176d6`）

- **交付范围（101 文件，净删 740 行：`packages/web/**`、`packages/channel-runtime/**`、`packages/inspect-benchmark/**`、`skills/**`、`nix/**`、`flake.nix`、`github/**`、`deploy/racknerd/README.md`、`script/build-landing-dist.ts`、`specs/current/architecture/**`、8 份根目录手册、`.env.example`、`turbo.json`、`biome.json`；删除 4 个确定死文件 + 本方案）**：
  - **独立 Channel Runtime 与 Inspect 契约修复（`R4L-P1-02`～`04`, `R4L-P2-10`, `R4L-P2-12`）**：移除 `packages/channel-runtime` 已退役根级 `permission` 注入，改为当前严格配置（`security_preset`/`permission_mode`/`permission_rules`）与规范工具名，复用 `@opencorvus-ai/util/runtime-directories`，清理无消费者 `SLACK_ALLOWED_USER_IDS` 与 7 处失效环境变量；`packages/inspect-benchmark` 普通 Task 适配器显式校验必填 `prompt_profile` 并对齐全部单测。
  - **官网下载单源、组件修复、12 对双语文档与 Nix/GitHub Action 对齐（`R4L-P1-01`, `R4L-P1-05`～`09`, `R4L-P2-03`～`04`, `R4L-P2-06`～`11`, `R4L-P2-13`）**：删除重复本地产物扫描/复制脚本并收敛单一下载清单契约；`EnterpriseArchitectureExplorer.astro` 由引擎生成全部 46 项 `ENGINE_ARTIFACT_KINDS`、修复 8 处失效路径与中文标题；`OcFooter.astro` 修正“快速开始 / Quickstart”指向 `/start/quickstart/`；重写中英文 `lsp.mdx`、补齐 `promptProfile`、清除已退役 SDK/Task 方法、修正桌面 19 模块与 `tools.mdx`/`cli.mdx`；补齐 `nix/` 根源文件与 Node.js 22 及 `github/action.yml` SDK 构建步骤。
  - **11 篇架构文档、8 份根目录手册与内置技能全面对齐（`R4L-P1-10`～`11`, `R4L-P2-01`～`02`, `R4L-P2-14`～`15`）**：修订全部 7 红 + 3 黄 + `task-control-plane.md` 架构正文（对齐 `site-views@1` 浏览量模型、清理 7 处失效测试路径、修正停止波次/固定身份/渠道进程内运行时），统一 8 份根手册至 Bun `1.4.3`、`RELEASE.md` 修正本地安装器入口、`skills/automationbench-experiment/SKILL.md` 对齐真实执行器。
- **主代理独立复核与验证证据**：
  - `bun run check:architecture-index`：通过（21 篇全部索引、所有链接有效）。
  - `bun run --cwd packages/channel-runtime typecheck` & `test`：全量通过。
  - `packages/inspect-benchmark` `.venv` `pytest`：**104 passed, 0 failed**（跳过 1 项需 Git 写操作测试）。
  - `bun run --cwd packages/web check`（106 文件，0 errors, 0 warnings）、`build` 及 `test/{platform-facts,website-registry}.test.ts`（**15 pass, 0 fail**）。
  - **官网真实页面有头视觉验收**（Node.js Playwright `headless: false`，1440×920@2x，覆盖中英企业级架构工作台 46 项引擎产物类型与中文标题、中英 `lsp` 文档页与页脚“快速开始”链接）：全部经主代理 `read_file` 视觉复核通过，**0 consoleErrors、0 pageErrors、0 badResponses**。

### Wave 20 验收记录（2026-12-20，提交 `8c1b49e8a`）

- **交付范围（112 文件：`packages/overlay/**` 中 `main.tsx` 5,140 行→131 行拆分为 15 个 `src/app/*` 模块、`tree-writer.ts` 4,480 行→210 行拆分为 13 个 `src/services/tree/*` 模块，删除死文件 `GoalDialogHost.tsx`、`services/dialog.ts`，新增 `wave20-stream-authority.test.ts` 等 + 本方案）**：
  - **连接隔离、流式回放、回溯与执行轮次根治（`R4K-P0-01`, `R4K-P1-01`～`06`）**：`utils/log.ts` 日志条目、上传批次、失败重试与查看器全链路绑定连接身份并在连接退休时立即清理；分离回放取消、历史分页取消与会话退休使同任务恢复保留历史分页；`sse.ts` 将 `replayLive: false` 严格限定为过期恢复的首次握手；`events.ts` 统一按 `payload` 解析 `task.rewound`（含清游标）并交由 `tree-writer` 唯一入口原子裁剪索引；`mergeLatestConversationTail()` 同步退休旧分页请求并消费全部回放页；`handleSessionStatus()` 与 `conversation-agents.ts` 在所有共享副作用前完成顺序守卫。
  - **操作归属、真实反馈与 P2 收敛（`R4K-P1-07`～`12`, `R4K-P2-01`～`13`）**：交付摘要刷新代次防旧覆盖；`OperatorSteerBox` 按连接/项目/任务/会话隔离缓存、拆分草稿/重试/回执并加 `isComposing` 守卫；用带目标与代次的 `composer-stop.ts` 替换全局 `composerStopping`；`WorkspaceSearchPanel` 绑定冻结查询与替换快照；`BrowserPreviewPanel`/`DiffView`/`DiffPreviewPanel` 尊重 `sendContextToChat()` 布尔返回值；连接退休原子清理右侧产物标签与条目；修复吞吐量失效、目录边界、按目标会话操作、Save-All 批次反馈、统一剪贴板、`installSystemThemeListener` 注销、浏览器当前地址匹配、工作树单/批量占用集合、Board 校验后写 ETag、Presentation/Spreadsheet 契约与 RightDock 分屏/分隔条 ARIA。
  - **双语/无障碍/样式修复与无环拆解**：补齐 16 处产品硬编码文案与本地化数字；修复 `SidebarEvolution` 动态开闭 ARIA 与自进化栏宽度范围；修复 `conversation.css` `prefers-reduced-motion` 覆盖与 MapLibre 深色控件；打破 `chat.ts → workspace.ts → connection-projection.ts → chat.ts` 导入环，全 Overlay 636 文件 / 3,726 条运行时边 **0 循环依赖**；清理 9 个死样式类、5 个死导出与 3 条失入口控制链。
- **主代理独立复核与验证证据**：
  - `bun run --cwd packages/overlay check:css-tokens`：通过（14,021 refs、268 无环全局令牌、60 样式表、610 TS/TSX 文件）。
  - `bun run --cwd packages/overlay check:i18n`：通过（2 语言、5,265 顶层键完全对齐）。
  - `bun run --cwd packages/overlay typecheck` & `build`（8,064 模块，`check:renderer-surface` 通过）：退出码 0，零诊断。
  - 8 组聚焦非 UI 单测（含新增 `wave20-stream-authority.test.ts` 14/14）：**81 pass, 0 fail**（251 断言；Astra 另跑全套 39 个非 UI 单测文件共 **313 pass, 0 fail**）。
  - **真实页面有头视觉验收**（Node.js Playwright `headless: false`，1480×920@2x，隔离服务 `/ui/`，覆盖 `en-US` Light 与 `zh-CN` Dark 首页、Explorer、Search、RSI Evolution Dock 动态 `aria-pressed`/`aria-label` 与 Settings）：8 张截图全部由主代理 `read_file` 人工视觉复核通过，**0 consoleErrors、0 pageErrors、0 badResponses**。

### Wave 17 验收记录（2026-12-20，提交 `7a6e5017f`）

- **交付范围（37 个 `packages/opencorvus` 文件：新增 `test/wave17-control-plane-recovery.test.ts`、`test/fixture/schedule-request.ts`，修改 35 个 + 本方案）**：
  - **自动化防单名额死锁、按 Fire 精确重试预算与全局模式校验（`R4I-P0-03`, `R4I-P0-04`, `R4I-P1-08`, `R4I-P2-01`, `R4I-P2-02`）**：解耦 `schedule(run)` 持久 Fire 受理与物理执行池名额彻底消除单名额嵌套死锁；统一三套自动化投影归约并令 `failure_count` 严格绑定当前 `pendingFire.id`（避免较晚成功手动 Fire 重置过期计划 Fire 预算导致无限重试）；工具恢复校验 Fire frontier `available_at`；服务、工具与路由统一拒绝全局 `worktree` 模式；删除重复 `deterministicRunSessionID` 与 `automation-service.ts` 局部死代码。
  - **冷启动全量义务发现、单分派崩溃恢复与停止/预算/协调语义统一（`R4I-P0-05`, `R4I-P0-06`, `R4I-P1-01`～`06`, `R4I-P2-06`）**：统一冷启动 `listRecoverableTaskIDs()` 与运行中扫描共享已结算未投递 Dispatch 义务判定；无描述符单成员分派纳入准备所有权恢复与失败结算；基础设施重试预算绑定真实外部输入轮次；分派检查点与 `agent-coordination` 统一使用 `(execution_epoch, sequence)` 顺序停止边界（移除墙钟 `>=` 与虚拟 `epoch + 1`）；最后一个 Worker 预算抑制复用事务内空闲收敛触发 `task.settled` 与父 Mission 通知；工作树任务所有者释放绑定原轮次标记与锁内文件身份重验；取消恢复返回四项结构化结果并汇入启动恢复报告；清除虚假 `0 AS terminal` 判定。
  - **持续目标跨项目隔离、并行 Dispatch 完整收敛与只读 Mission 状态投影（`R4I-P1-07`, `R4I-P1-09`, `R4I-P2-03`, `R4I-P2-04`）**：`continuous-goal/controller.ts` 在目标准入完成后脱离批次截止信号（保留运行时生命周期取消）；`dispatch-agents-tool.ts` 串行检查点写入隔离单成员失败并等待所有已准入成员完成；`mission/projection.ts` 在同一只读快照内复用权威 `TaskActivityStatus` 且跳过隐式简报写入。
- **主代理独立复核与验证证据**：
  - `bun run --cwd packages/opencorvus typecheck`、`bun run api:routes-check`、`bun run docs:check`：全部退出码 0，零诊断。
  - 9 组核心控制面单测套件（`wave17-control-plane-recovery` 13/13、`dispatch-agents-tool`、`scheduler-tool-recovery`、`scheduler-automation-remediation`、`task-control-abandoned-dispatch`、`task-control-infra-budget`、`task-execution-activity`、`continuous-goal`、`orchestrator-streamed-dispatch-settlement`）：**140 pass, 0 fail**（1,191 断言；Astra 另跑全套 28 个文件共 220/220 通过）。

### Wave 18 验收记录（2026-12-20，提交 `d1f2d9c16`）

- **交付范围（63 个核心/契约/锁文件：新增 `src/util/bounded-zip.ts`、`test/fixture/disabled-mcp-squad.ts`、`test/wave18-platform-security-config-provider.test.ts`，删除 `packages/opencorvus/bin/opencorvus`、`script/postinstall.mjs`、`script/published-package-bin.mjs`，修改 57 个含 `packages/sdk/**` 与中文 `reference/api.mdx`、`bun.lock` + 本方案，共 64 文件）**：
  - **P0 Panel 截图窗口身份收窄（`R4J-P0-01`）**：`gui/screenshot.ts`、`panel/capability.ts` 与 `tool/panel.ts` 严格限制截图对象为受管 OpenCorvus 宿主进程与产品窗口，`match` 仅用于受管产品窗口内部消歧；无受管窗口时返回 `PANEL_MANAGED_WINDOW_UNAVAILABLE` 且不再回显其他应用窗口标题。
  - **受限 ZIP 流原语统一与 `qualification.test.ts:485` 根治（`R4J-P1-01`, `R4J-P1-11`）**：新增 `src/util/bounded-zip.ts` 并在 `entry.getData` 显式传入 `{ preventClose: true, useWebWorkers: false }`，仅在成功读取后关闭流、失败完整保留原始超限错误；统一接入 `work-artifact/presentation.ts`、`skill/manager.ts` 与 `expert-squad/manager.ts`。
  - **配置/Hooks/专家团/Mission Skill/Visual QA/Provider/用量/多模态栈收敛（`R4J-P1-02`～`10`, `R4J-P2-01`～`07`, `R4J-P2-10`）**：统一禁用 MCP（Model Context Protocol，模型上下文协议）服务检测与完整矩阵投影；配置迁移直接操作原始 JSONC 语法树保留 `{env:...}`/`{file:...}` 引用并无损退役 `autoupdate`/`experimental.disable_paste_summary`/`experimental.primary_tools`；Hooks 复用 `hooks/matcher.ts` Schema 并按事件隔离校验错误；共享 `mission-skill` 资格求值；`visual-qa` 提示词绑定最终可执行工具；`ModelsDev` 缓存绑定文件路径与 stat 修订并在诊断中区分目录不可读/模型未投影/凭据缺失；组织认证改经独立求值上下文传入；保留 `cost.context_over_200k` 显式长上下文定价与真实认证来源；`browser-use` 改按真实依赖图构建开发包并统一浏览器启动/信号策略；`computer-use` 不再吞配置异常；解耦 Claude/Codex 特性开关并按单代理隔离 `coding-cli` 故障。
  - **`bin/opencorvus` 完整退役、7 处死导出清理与中文 API 参考补全（`R4J-P2-08`, `R4J-P2-09`, `R4L-P2-05`）**：删除旧私有包启动链、`package.json` `bin` 与 `knip.config.js` 伪入口并同步 `bun.lock`；移除 7 处实证零引用导出；`render-api-md.ts` 补齐中文“认证”标题、28 个操作组与 465 个操作摘要并重生成 SDK 与中文 `reference/api.mdx`。
- **主代理独立复核与验证证据**：
  - `bun run api:routes-check`（41 文件、14 流）、`bun run docs:check`（465 ops, 28 groups）、`bun run check:sdk-imports`、`bun run check:package-topology`（10 包、锁一致）：全部通过。
  - 三包类型检查（`packages/opencorvus`、`packages/sdk/js`、`packages/overlay`）：全部退出码 0，零诊断。
  - 6 组核心测试套件（**`work-artifact/qualification.test.ts` 22/22 含第 485 行通过**、`wave18-platform-security-config-provider.test.ts` 17/17、`expert-squad/discovery-diagnostic`、`config-jsonc-diagnostics`、`declarative-hooks`、`gui/screenshot-cua`）：**104 pass, 0 fail**（321 断言；Astra 另跑全套 29 文件共 **334/334** 通过）。

### Wave 19 验收记录（2026-12-20，提交 `dc30959a0`）

- **交付范围（34 个核心/测试/架构/SDK 文件：新增 `src/storage/ocv2-v1-tables.ts`、`src/storage/migrations/mcp-app-call-binding-and-retire-memory-embedding-v23.ts`、`test/wave19-database-v23-mcp-app.test.ts`、`test/fixture/{mcp-app.ts,ocv2-v1.sqlite.gz,ocv2-v22.sqlite.gz}`，修改 28 个含 `specs/current/architecture/02-data.md` 与 `packages/sdk/**` + 本方案，共 35 文件；v1–v22 历史迁移脚本零改写）**：
  - **固化已交付 v1 历史基线 DDL 与真实历史快照校验（`R4J-P1-13`）**：将 v1 历史表注册表解耦冻结为 `ocv2-v1-tables.ts`，`ddl.ts` 仅在对应迁移版本引入列之后才输出增量索引；新增真实冻结的 `ocv2-v1.sqlite.gz`（557 对象匹配）与 `ocv2-v22.sqlite.gz`（629 对象匹配）升级测试，覆盖备份、重开验证、数据完整性校验失败时完整回滚至 v22（原表与原向量字节完整保留）及保留既有 `memory_chunk` 与全文检索索引。
  - **版本化增量迁移 v23（`R4J-P1-12`, `R4J-P1-13`）**：新增 `mcp-app-call-binding-and-retire-memory-embedding-v23.ts` 并注册于 `migrations/index.ts`（`ALTER TABLE interactive_artifact ADD COLUMN mcp_tool_call_id TEXT`、部分唯一索引 `interactive_artifact_mcp_call_idx(message_id, mcp_tool_call_id) WHERE mcp_tool_call_id IS NOT NULL`、`DROP TABLE IF EXISTS memory_embedding`），从 `memory.sql.ts` 与 `storage/schema.ts` 移除零消费者的 `MemoryEmbeddingTable`，并同步更新 `specs/current/architecture/02-data.md`。
  - **MCP App 持久调用绑定、终态不可逆与全链路恢复/复制/导出（`R4J-P1-12` / `R3E-P1-06`）**：贯穿 `interactive-artifact/*`、`tool/{surface-resolver,dispatcher}.ts` 与 `session/{processor,index,interrupted-assistant-recovery,rollout-resources,event-log}.ts`——首次发布与显示 Part 同事务原子提交、同消息多同名工具调用并发重入精确绑定、事务内终态不可逆（完成态不被下游错误覆盖）、Session/Task/Mission 中断恢复收敛未终态产物、会话复制与 Rollout 导出恢复完整保留 `mcp_tool_call_id`，同步重生成 OpenAPI 与 JS SDK 类型。
- **主代理独立复核与验证证据**：
  - `bun run check:database-migrations`：**通过（OCV2 target version 23，内存 SQLite 重放与 `SCHEMA_DDL` 100% 匹配）**。
  - `bun run check:architecture-index`、`bun run api:routes-check`、`bun run docs:check`、`bun run check:sdk-imports`：全部通过。
  - 三包类型检查（`packages/opencorvus`、`packages/sdk/js`、`packages/overlay`）：全部退出码 0，零诊断。
  - 7 组核心测试套件（`wave19-database-v23-mcp-app`、`mcp-app-lifecycle-owner`、`storage/bus-retention-migration`、`capability/native-mcp-search-execution`、`session/fork-interactive-artifact`、`session/tool-result-process-recovery`、`session/tool-result-recovery-scopes`）：**37 pass, 0 fail**（264 断言；Astra 另覆盖全 15 组共 **94 pass, 0 fail**、1,003 断言）。

### Pre-Push 门禁拓扑与租约契约对齐（2026-12-20）

- 完整 `.husky/pre-push` 门禁检出两项跨波次契约同步点并已根因修复：
  1. `script/check/control-lease-owners.ts`：Wave 17 统一自动化 Fire 领取路径后 `scheduler/automation-service.ts` 实际控制租约获取点由 4 降至 2，已同步声明并验证 `control lease owner check passed (18 owners, 23 acquire sites, all declared)`。
  2. 模块无环拓扑收拢：抽离只读分派恢复分类叶模块 `src/engine/dispatch-recovery-candidates.ts`（解除 `engine/task-observation.ts → engine/dispatch-delivery-disposition.ts` 跨边界环）及纯数据库 MCP App 终态结算叶模块 `src/interactive-artifact/mcp-app-settlement.ts`（解除 `session/event-log.ts → interactive-artifact/persist.ts → storage/attachment-store.ts` 环）；主代理独立复核 `module-topology ok`（**1,387 模块、7,690 运行时边、0 跨边界强连通环、11 clean imports 全部通过**）及 `wave17-control-plane-recovery` + `wave19-database-v23-mcp-app` + `mcp-app-lifecycle-owner` **25 pass, 0 fail**（161 断言）。
