# 大规模重构后稳定性双臂对照实验：专家团（Expert Squad）vs 单智能体（Single Agent）执行中等工程任务与全链路缺陷修复方案

- **日期**：2026-12-20
- **基线提交**：`6806c7513`（实验启动基线） / `ad9057185`（修复落盘基线，紧接第五轮架构收敛 Wave 22–27 之后）
- **状态**：已完成（双臂对照、5 项缺陷根因修复、41 项正向契约测试与修复后全链路实跑及可见桌面 GUI 复验全部通过）

---

## Recall

### 1. 用户原始要求

> “当前的代码经历了大量的重构，稳定性难以确定。我需要你设计一个双臂实验，用专家团和单agent执行一个中等任务，检查并修复所有bug”

### 2. 验收指标

1. **严格同变量双臂对照实验（A/B Experiment）**：
   - 在完全隔离的 OpenCorvus 服务实例（`http://127.0.0.1:16420`，隔离根目录 `D:\oc-stability-ab-20261220\oc-home`）上，使用同一真实大语言模型（Large Language Model，LLM）`openai/gpt-6.2-sol`、同一权限预设（`Full access`）、同一冻结种子仓库初始提交（`PulseGrid` 中等工程任务）与字面完全一致的任务委托，并行或对照执行：
     - **Arm A（专家团臂 / Expert Squad）**：通过生产 `Code · Mission` 入口（`POST /mission/wake`，`productPillar: "code"`，限定专家团快照 `["dynamic", "advanced"]`）驱动真实多智能体专家团完成任务拆解、角色派发、工作树（Worktree）隔离构建与回写合并（`merge_back`）、独立验证、任务结算（`task.settled`）及任务收口（`panel_complete_mission`）。
     - **Arm B（单智能体臂 / Single Agent）**：通过生产 `Code · Chat` 入口（`POST /coding/chat/session` + `POST /session/:id/inbox`）驱动单主会话完成同一全栈任务闭环。
2. **三步模型与凭据预检（无凭据泄露）**：
   - 隔离环境成对准备 Codex OAuth（Open Authorization，开放授权）凭据与投影目标模型的 `models.json`，启动实验前逐项核验：① `GET /provider` 中 `openai` 已连接；② `openai/gpt-6.2-sol` 已精确投影；③ 真实流式探测消息在 SQLite 数据库持久化记录 `providerID = "openai"`、`modelID = "gpt-6.2-sol"`、`finish = "stop"`。
3. **中等任务真实交付与仓外独立客观评估**：
   - 两臂产出经仓外独立客观评估器（`D:\oc-stability-ab-20261220\evaluator\evaluate.mjs`）逐项核验：3 个预埋遗留缺陷修复、乱序/重复/脏行确定性摄取与隔离、基于服务依赖有向无环图（Directed Acyclic Graph，DAG）的根因关联与告警抖动折叠、服务等级协议（Service Level Agreement，SLA）区间并集减维护窗口的精确停机时间计算、乱序输入输出逐字节确定性、命令行界面（Command-Line Interface，CLI）三类产物（`dist/report.json`、`dist/summary.md`、`dist/dashboard.html`）生成与聚焦测试通过率，以及真实可见浏览器渲染无控制台报错。
4. **全链路平台稳定性审计（针对 Wave 11–26 大规模重构高风险面）**：
   - 全程审计服务端标准输出/错误日志（HTTP 4xx/5xx、未捕获异常、流式中断、监督进程与工作树清理）、SQLite 持久事实（`session`、`message`、`part`、`protocol_event`、`engine_task`、`engine_task_root_ingress`、`engine_task_dispatch`、`engine_task_wait`、`control_lease`、持久事件发件箱及 Git 工作树残留）、控制面追问与停止/恢复收敛探针，以及通过 Node.js + Playwright 有头可见桌面图形用户界面（Graphical User Interface，GUI，`1440×900`，`headless: false`）实际查看 `http://127.0.0.1:16420/ui/` 截图（覆盖中英双语、Mission 看板、任务与单 Agent 对话、右侧停靠栏 Explorer / Review / 文件与 HTML 预览、网络请求与控制台错误）。
5. **所有发现缺陷根因修复与真实复验**：
   - 任何调度、队列、唤醒、恢复、并发或终态收敛异常均立即执行全仓共享机制横向审计；
   - 所有修复必须直击根因、补齐聚焦正向契约测试（非用户界面改动）或可见桌面浏览器重新截图复核（用户界面改动），严禁新增或运行任何用户界面（User Interface，UI）自动化测试，严禁使用无效哈希检查替代行为验收；
   - 修复后重建并复验原失败路径与相关契约检查，最终精准提交并自动推送当前分支。

### 3. 硬约束与并行工作区边界

- 宿主机 `127.0.0.1:15124`（`D:\oc-24h-ab-20261215`）正在运行用户既有服务，另有后台进程正在执行第五轮 Wave 27（聚焦 `packages/overlay/**` 设置巨石拆分）；严禁触碰、重启或终止任何既有 `bun`、`codex`、`opencorvus-process-supervisor` 或用户浏览器进程。
- 本实验严格使用独立端口 `127.0.0.1:16420` 与独立仓外目录 `D:\oc-stability-ab-20261220`。
- 工作区当前存在其他并行任务改动与陈旧 `.git/index` 状态；全程仅修改本任务所需文件，绝不使用粗暴回退命令，提交时严禁混入无关改动。
- 凭据内容严禁进入日志、规格文档或 Git 提交。

### 4. 已读资料与全仓搜索结果

- 已阅读：`AGENTS.md`、`package.json`、`CODEBASE_STRUCTURE.md`、`specs/README.md`、`specs/records/2026-12/README.md`、`specs/current/architecture/{README,task-control-plane,17-code-work-agent-platform}.md`、`specs/records/2026-12/2026-12-20-round5-systemic-coherence-audit-and-consolidation.md`、`2026-12-16-ultra-long-horizon-24h-game-ab-study.md`、`2026-12-18-harness-ux-checklist-and-sol61-audit.md`。
- 已核对源码：`packages/opencorvus/src/global/index.ts`、`src/provider/{models,discovery}.ts`、`src/plugin/openai/codex.ts`、`src/server/{overlay-ui.ts,routes/mission.ts,routes/coding.ts,routes/right-sidebar-conversation.ts,routes/orchestrator.ts}`、`src/mission/{schema,expert-squad-authority}.ts`、`src/expert-squad/builtin/{ids,index,base/expert-squad.jsonc,advanced/expert-squad.jsonc,advanced/selector.md}`、`expert-squads/builtin/dynamic/{expert-squad.jsonc,selector.md}`、`packages/overlay/src/services/mission.ts`。
- 宿主机实况核对：Node.js `v25.7.0`、Bun `1.4.3`、`playwright-core@1.65.2`（位于 `packages/opencorvus/node_modules/playwright-core`）、Microsoft Edge / Google Chrome 可用、系统代理 `127.0.0.1:7890`、`~/.codex/auth.json` 与 `~/.codex/models_cache.json`（含 `gpt-6.2-sol`，上下文窗口 `500,000`，默认推理等级 `low`）就绪。

---

## 一、双臂对照实验设计

### 1.1 控制变量矩阵

| 维度 | Arm A（专家团臂 / Expert Squad） | Arm B（单智能体臂 / Single Agent） |
| --- | --- | --- |
| **实验目录** | `D:\oc-stability-ab-20261220\arm-a-squad` | `D:\oc-stability-ab-20261220\arm-b-single` |
| **初始代码基线** | 从 `D:\oc-stability-ab-20261220\seed-repo` 冻结提交克隆 | 与 Arm A 同一冻结提交克隆 |
| **OpenCorvus 服务** | `http://127.0.0.1:16420`（`OPENCORVUS_HOME = D:\oc-stability-ab-20261220\oc-home`） | 同一隔离服务实例 |
| **模型与推理配置** | `openai/gpt-6.2-sol`（经三步预检核实） | `openai/gpt-6.2-sol`（完全一致） |
| **权限档位** | `Full access`（无人工卡点） | `Full access`（完全一致） |
| **生产执行入口** | `POST /mission/wake`（`productPillar: "code"`, `expertSquadIDs: ["dynamic", "advanced"]`） | `POST /coding/chat/session` + `POST /session/:id/inbox` |
| **核心覆盖的重构面** | Mission 控制面、任务创建与专家团快照、Wave 24 `teamCharter` 全适配器透传、多角色派发、Wave 16/23 Worktree 隔离与原子回写合并、独立验证、持久事件发件箱与任务结算、SSE（Server-Sent Events，服务器发送事件）实时投影、Overlay Mission/Task 视图 | Wave 23 `AgentLoop`/`SessionPrompt`/`SessionProcessor`、Wave 25 `server/routes/session/*` 拆分路由、`read`/`search_code`/`edit`/`apply_patch`/`bash`、Windows 监督进程、文件检查点与汇总、观察微压缩、SSE 实时流、Overlay Chat 与右侧停靠栏 |
| **任务提示词** | 100% 字面相同的中文工程委托（指向仓库内 `TASK_BRIEF.md`） | 100% 字面相同 |

### 1.2 中等工程任务：`PulseGrid` — 确定性告警关联引擎、SLA 计算器与交互式事件诊断工作台

选择自包含、零外部网络依赖、兼具**既有代码除错 + 多模块算法设计 + CLI 产物生成 + 交互式前端工作台 + 契约测试**的中等任务，确保耗时可控（约 10–25 分钟/臂）且具备高信噪比的客观判准：

1. **种子仓库内容（`seed-repo`）**：
   - `TASK_BRIEF.md`：完整接口规范、算法规则、输出 JSON（JavaScript Object Notation）Schema、CLI 参数与验收清单；
   - `fixtures/topology.json`：4 节点服务依赖 DAG（`order-worker -> billing-api -> auth-gateway`、`search-index -> auth-gateway`）、SLA 目标、计划维护窗口（含与真实故障部分重叠的窗口）及评估期起止时间；
   - `fixtures/events.ndjson`：160+ 行真实感多服务多区域告警日志，包含：① 时区偏移时间戳（`+08:00` / `-05:00` / `Z`）；② 重复 `event_id`；③ 乱序事件；④ 连续抖动告警（Flapping）；⑤ 上游故障引发的下游级联告警（Cascading）；⑥ 计划维护窗口内及跨边界的告警；⑦ 明确设计的 5 行损坏/非法格式记录（非 JSON、缺必填字段、非法时间戳、未知服务、非法事件类型）；
   - `src/legacy-parser.ts`：包含 3 个真实隐蔽缺陷的既有解析模块（时区偏移截断误按 UTC 解析、静默吞掉坏行不入隔离表、未按 `event_id` 做幂等去重且原地变更输入）；
   - `package.json` / `tsconfig.json`：极简 Bun + TypeScript 配置。
2. **必须交付的四项能力**：
   - **缺陷修复与健壮摄取（`src/legacy-parser.ts` + `src/ingest.ts`）**：修复 3 处遗留 bug，输出 `{ events, quarantined, stats }`，乱序与重复事件严格幂等；
   - **确定性关联与 SLA 引擎（`src/correlator.ts` + `src/sla.ts`）**：按 5 分钟滑动窗口折叠同服务同检查项抖动告警；沿 `topology.json` DAG 将活跃上游故障期间的下游告警归因到根因服务并生成因果链；按服务合并重叠故障区间后扣除计划维护窗口交集，精确计算 `downtimeMs`、`excludedMaintenanceMs`、`uptimePct`、`errorBudgetRemainingPct`、`breached`；输入行任意打乱时 `report.json` 必须完全一致；
   - **CLI 与三类产物（`src/cli.ts`）**：支持 `--events`、`--topology`、`--out`、`--html`、`--md`，生成 `dist/report.json`、`dist/summary.md` 与零外链单文件交互式工作台 `dist/dashboard.html`（含 KPI 卡片、可检索过滤事件表、SVG 服务依赖拓扑图、SLA 预算进度条、时间线与隔离行检查器）；
   - **聚焦正向测试（`test/*.test.ts`）**：`bun test` 全量通过。

### 1.3 全链路平台缺陷检查清单（除业务结果外同步审计）

1. **后端运行态与日志**：零未捕获异常、零非预期 HTTP 4xx/5xx、零 SSE 断流或重复事件错序、零 Windows 进程监督器错误、零工作树清理失败。
2. **SQLite 持久化不变量**：
   - 全部助手消息 `modelID === "gpt-6.2-sol"`，零伪 `ProcessExecutionInterruptedError`、零空完成消息、零滞留未完成助手消息；
   - 全部工具部件（`part`）正常收敛至 `completed`/`error`，无永久卡死 `running`；
   - `engine_task`、`engine_task_root_ingress`、`engine_task_dispatch`、`engine_task_wait`、`control_lease`、`bus_outbox` 无悬挂租约、无死锁唤醒、无未结算停止栅栏；
   - 两臂仓库 `git worktree list` 无泄漏残留工作树。
3. **控制面交互探针（主任务完成后追加执行）**：
   - **追问续轮探针**：向 Arm A（Mission 追问）与 Arm B（Chat 追问）发送同一轻量化追加检查请求，验证二次唤醒、历史上下文延续与终态收敛；
   - **运行中停止与恢复探针**：在独立轻量探针或追问流式输出期间触发 Stop（中断），验证 `task.stop.settled` / 会话中止干净收敛且可无损续聊。
4. **真实可见桌面 Web UI（`1440×900`，`headless: false`）视觉与交互复核**：
   - 打开 `http://127.0.0.1:16420/ui/`，采集并人工查看以下场景真实截图（覆盖 `en-US` 与 `zh-CN`）：
     - Arm A Mission 视图（专家团卡片、子任务与子 Agent 活动、完成收口）、Mission 看板；
     - Arm B 单 Agent 对话视图（工具卡片、流式/结算态、HUD 遥测）；
     - 右侧停靠栏：`Explorer`、`Review`、直接点击打开 `dist/summary.md` 与 `dist/dashboard.html` 实时预览；
     - 浏览器控制台错误、未捕获页面异常及网络 4xx/5xx 全量归零核验。

---

## 二、执行日志、评估结果与缺陷根因追踪

### 2.1 首轮双臂对照实验实况（修复前基线 `6806c7513`）

- **冻结种子仓库**：`D:\oc-stability-ab-20261220\seed-repo`（提交 `9200aeb21f2a8b665e71dbdac02c5cc14581efd2`，141 行 NDJSON（Newline-Delimited JSON，换行分隔 JSON）日志，含 5 行损坏记录、8 条重复事件、128 条去重有效事件、3 个违约服务）；仓外独立客观评估器 `D:\oc-stability-ab-20261220\evaluator\evaluate.mjs` 在空基线仓库上验证为 `0/3` 失败。
- **三步预检（修复前隔离目录 `D:\oc-stability-ab-20261220\oc-home`）**：
  - 首次对纯净 `oc-home` 调用 `POST /global/providers/discovery/activate`（`cli:codex:oauth`）即暴露 **Bug #3**：返回 `200 { ok: false, connected: false, modelCount: 0, issues: [] }` 并静默永久忽略发现项。
  - 手动合并 `gpt-6.2-sol` 至 `oc-home/data/models.json` 后，三步预检全部通过：`openai` 已连接、`openai/gpt-6.2-sol` 已投影（`GPT-6.2-Sol`）、实时流式探测会话 `ses_h7npSIajOdAWt0zX18tV` 持久化 `('openai', 'gpt-6.2-sol', 'stop')` 并回复 `SOL62_PREFLIGHT_OK`。
- **首轮双臂结果对照**：

| 维度 | Arm A 首轮（修复前专家团） | Arm B 首轮（修复前单智能体） | Arm A 二轮（修复后专家团复验） |
| --- | --- | --- | --- |
| **执行目录** | `arm-a-squad` | `arm-b-single` | `arm-a-squad-v2`（同冻结提交 `9200aeb`） |
| **会话 / Mission** | `wake-144a168a9129b233e51743e5a1881b70` / `tsk_g00VeKXoFi001JqjwwXP` | `ses_h9mbzZlbzKJf7OyLClDv` | `wake-607c9ccf9068d50b13e1ee09f0827a2e` / `tsk_g00VeKqoZw00dGXrFg6F` |
| **选定专家团 / 模式** | `advanced`（`implementation-engineer`） | `Code · Chat` 单会话 | `advanced`（`implementation-engineer` + `visual-reviewer` + `test-engineer` 多轮闭环） |
| **控制面终态收敛** | **失败（P0 崩溃）**：Build 27 步正常完成后，Orchestrator Turn 2 唤醒抛出 `SessionPromptGenerationLostError`，任务滞留 `exhausted` 且未发 `task.settled`，父 Mission 永久卡在 `Review` | **完全收敛**：24/24 步、35/35 工具调用、0 消息错误、缓存命中率 92.6%、约 10 分钟完成（含自动从上游瞬态 `ECONNRESET` 退避恢复） | **完全收敛**：6 轮 Orchestrator 连续唤醒、32/32 编排工具、Build 46 步（85 工具）、Visual Reviewer 59 步（166 工具）、Test Engineer 45 步（47 工具），0 错误、`task.settled`（`pev_g0VeKz1uh00ws3f6DaEV`）提交并唤醒父 Mission 完成 `panel_complete_mission` |
| **客观评估得分（22 项）** | `22 / 22`（仅由 Build 阶段产出；控制面未收口） | `22 / 22`（32.5 KB 离线看板） | **`22 / 22`**（36.8 KB 离线看板、`worktreeCount=1`、全量测试通过、乱序确定性通过） |
| **追问续轮探针** | 首轮因 Mission 未收口跳过 | 通过（9.7s、`finish: "stop"`、精确字节数） | **通过**（8.75s、`finish: "stop"`、`FOLLOWUP_ARM_A_OK`、精确字节数） |
| **`dev.log` 异常计数** | 1 次 `SessionPromptGenerationLostError` + 6 次客户端取消导致 HTTP 500 + Chat Inbox 全部落入 `logDomain: "non-session"` | 同服务端实例 | **`http500Count: 0`**、**`genLostCount: 0`**、仅 1 条预期内 Stop 探针取消日志、Chat Inbox 61 条全部归入 `"logDomain":"session"` |

---

### 2.2 发现的全部 5 项缺陷、共享机制横向审计与根因修复

#### 缺陷 #1 [P0 — Wave 23 回归]：`SessionProcessor` 将 `processorOwner` `AsyncLocalStorage` 泄漏到工具执行、后提交回调与独立工作会话，导致专家团 Orchestrator 第二轮唤醒必现 `SessionPromptGenerationLostError`

- **可观察现象**：Arm A 首轮中 `implementation-engineer (build)` 于 `16:57:11` 正常结束（`finish: "stop"`），9 秒后 Orchestrator（`ses_-zULfS7dDzzNsY7WpUxG`）在 Turn 2 唤醒调用 `materializeOrReuseCurrentOrchestratorControlMessage` -> `Session.upsertMessageRow` 时抛出 `SessionPromptGenerationLostError`（`dev.log` `08:57:20.535Z`，`protocol_event` `seq 35/37`）。
- **控制流根因与横向审计**：
  1. `packages/opencorvus/src/session/processor.ts:2878` 用 `bindWrites`（`Session.processorWrites` -> `processorOwner.provide(...)`）包裹了整个 `result.process`（以及 `ensureToolPart`/`completeRecoveredToolPart`/`failRecoveredToolPart`），导致 `result.process` 内触发的所有工具执行（`dispatch_agents`、`dispatch_agent`、`panel_create_task`、`delegate_agent`、`schedule` 等）、派生后台 Worker、`Bus` 订阅者与异步 Task 控制面扫描全部通过 Node.js/Bun `AsyncLocalStorage` 继承了 Turn 1 已结束的 `processorOwner`（携带失效 `gen1`）。
  2. 更深层隐蔽泄漏：`Database.immediateTransaction` 在返回前同步执行 `drainEffects(effects)`，而 `Session.updatePartImpl` 在返回前直接 `await Bus.publish(...)`。即使仅用 `withWrites` 包裹单次 `Session.*` 写入，后提交 `Database.effect` 与 `Bus` 订阅回调仍会继承 `processorOwner`。
- **根因修复**：
  - `packages/opencorvus/src/session/index.ts`：新增并导出 `Session.withoutProcessorWrites`；新增 `withMutationTransaction`，在最外层事务外层剥离 `processorOwner`（`processorOwner.without`），仅在同步 SQLite 事务回调内恢复 `processorOwner.provide(execution, ...)`，确保 `drainEffects` 与所有 `Bus.publishOwnedInTransaction` 回调始终运行于 `processorOwner === undefined`；`updatePartImpl` 的非事务 `Bus.publish` 同样包裹于 `processorOwner.without`。
  - `packages/opencorvus/src/session/processor.ts`：彻底删除包裹整个 `result.process` 的 `bindWrites`；建立局部 `processorSession` 门面，仅将 `SessionProcessor` 自身的 8 个持久化写入方法（`updatePart`、`updatePartWithSignal`、`removePart`、`persistCompletedToolResult`、`persistMessageSources`、`updateMessage`、`publishCompactionCheckpoint`、`persistMessageWithCommitInTransaction`）收窄至 `withWrites` 内，并保证外层 `Database.immediateTransaction` 位于 `withWrites` 之外。
  - `packages/opencorvus/src/session/loop.ts`：在 `SessionLoop.runLoop` 统一入口处以 `Session.withoutProcessorWrites` 清理任何外层泄漏上下文，作为全仓所有会话入口的纵深防线。

#### 缺陷 #2 [P0/P1 — 控制面终态收敛]：`orchestrator/agent.ts:exhaustFailedIngressIfPresent` 写入 `exhausted` 处置后未调用 `settleIdleTaskInTransaction`，导致父 Mission 永久孤立与工作树所有权泄漏

- **可观察现象**：Arm A 首轮 Orchestrator 崩溃后，`exhaustFailedIngressIfPresent` 写入 `task_root_ingress_disposition`（`disposition: "exhausted"`），但 `protocol_event` 止步于 `seq 38`——从未发射 `task.settled`，从未入队 `task-settled:<ingressID>` 通知，从未释放受管工作树任务归属，父 Mission 永久停滞于 `Review`。
- **横向审计**：全仓检索 `recordTaskRootIngressDispositionInTransaction` 全部 3 处生产调用点：
  1. `engine/task-root-ingress-delivery.ts`（正常收敛与预算耗尽路径）：均在 `disposition.created` 时调用 `settleIdleTaskInTransaction`；
  2. `task-api/cancellation.ts`（取消路径）：已发射 `task.stop.settled` 并入队 `task-stopped:<eventID>` 唤醒父 Mission；
  3. `orchestrator/agent.ts:exhaustFailedIngressIfPresent`（启动/执行失败耗尽路径）：唯一遗漏 `settleIdleTaskInTransaction` 的入口，且后续控制面扫描因 `disposition.created === false` 永不再补发结算。
- **根因修复**：
  - 抽取无循环依赖的共享模块 `packages/opencorvus/src/engine/task-idle-settlement.ts`（导出 `settleIdleTaskInTransaction`）；
  - `packages/opencorvus/src/engine/task-root-ingress-delivery.ts` 与 `packages/opencorvus/src/orchestrator/agent.ts` 共同复用单一实现，`exhaustFailedIngressIfPresent` 在 `disposition.created === true` 时同步调用 `settleIdleTaskInTransaction`。

#### 缺陷 #3 [P1 — 全新安装 Provider 发现与激活]：`POST /global/providers/discovery/activate`（`cli:codex:oauth`）在全新 `models-bootstrap.json` 环境下静默返回 `ok: false, modelCount: 0, issues: []` 且永久忽略发现项

- **根因**：全新 `OPENCORVUS_HOME` 自动铺设的 `models-bootstrap.json` 仅包含至 `gpt-5.2-*` 的 OpenAI 模型，而 `plugin/openai/codex.ts:isCodexOAuthModelAllowed` 仅放行 `gpt-5.3-codex-spark`、`gpt-5.4`、`gpt-5.4-mini`、`gpt-5.5` 与 `gpt-6.*`。`ProviderDiscovery` 未读取同级 `$CODEX_HOME/models_cache.json`，且在核验 `connected && sortedModels.length > 0` 之前即无条件 `dismiss` 指纹，导致返回空 `issues` 并永久隐藏引导卡片。
- **根因修复**：
  - `packages/opencorvus/src/provider/models.ts`：新增原子事务方法 `ModelsDev.mergeMissingProviderModels`（并在 `writeCatalogTransaction` 中跳过无变更磁盘写），仅补齐缺失模型而不覆盖用户既有目录项；
  - `packages/opencorvus/src/provider/discovery.ts`：扫描 `cli:codex:oauth` 时同步以 4 MiB 上限读取同级 `models_cache.json`，提取可见且通过 `isCodexOAuthModelAllowed` 的模型用于发现展示与激活前自动 `mergeMissingProviderModels`；仅在 `activated === true` 时调用 `dismiss`；若激活后仍为 0 可用模型，显式返回 `phase: "discovery.activate"` 的诊断 `Provider.LoadIssue`。

#### 缺陷 #4 [P1 — 系统级 HTTP 错误映射]：`serverErrorResponse` 将客户端主动断开的请求误报为 `HTTP 500` 与 `level: "error"` 服务端故障

- **可观察现象**：首轮正常 Web UI 路由切换期间，`dev.log` 产生 6 条 `statusCode: 500` 错误（3 次 `GET /vcs` 的 `ProcessAbortedError`，3 次 `POST /global/welcome-suggestions/refresh` 的 `LLMActivityAbortedError (external_abort)` 与 `AbortError`）。
- **根因修复**：`packages/opencorvus/src/server/error-handler.ts` 在 `serverErrorResponse` 中检查 `c.req.raw?.signal?.aborted` 且错误（或其原因链）属于 `ProcessAbortedError` / `LLMActivityAbortedError (cls === "external_abort")` / `AbortError` / `signal.reason` 时，降级记录为 `log.debug("request aborted by client", ...)` 并返回 `HTTP 499`（携带 `x-opencorvus-request-id`）；非客户端取消的内部中止仍保持 `HTTP 500` + `log.error` 暴露。

#### 缺陷 #5 [P2 — 会话执行上下文缺失 & 项目切换模型名回退原始 ID]

- **5A（后端 `SessionContext` 缺失）**：`SessionInboxRunner.wakeReleased` -> `SessionPrompt.drainInbox` 未在 `SessionContext.provide(session, ...)` 下运行，导致所有 Chat/Work Inbox 轮次不仅日志落入 `logDomain: "non-session"` 且丢失 `sessionID`，还会跳过基于 `SessionContext` 的会话级配置覆写。修复于 `packages/opencorvus/src/session/loop.ts:runLoop`，统一通过 `Session.withoutProcessorWrites(() => SessionContext.provide(session, ...))` 覆盖全部入口。
- **5B（Overlay 切换项目模型标签回退）**：`packages/overlay/src/services/workspace.ts:clearProjectScopeData` 在切换项目时清空 `appStore.providerCatalog = null`，但 `packages/overlay/src/services/config.ts:reloadProjectScope` 未触发 `loadProviderInfo`，导致 `ComposerModelSelector` 在所有对话页退化为原始 `openai/gpt-6.2-sol`。在 `reloadProjectScope` 的有目录与无目录双分支均加入受作用域守卫保护的非阻塞 `loadProviderInfo`，并重新构建 `packages/overlay/dist-vite`。

---

### 2.3 验证与复验总账

1. **新增聚焦正向契约测试与回归测试（零 UI 自动化测试）**：
   - 新增 `packages/opencorvus/test/post-refactor-two-arm-fixes.test.ts`（6 项正向契约测试全过，33 assertions）；
   - 联动复跑 `test/server/http-exception-response.test.ts`（6/6）、`test/provider/provider-discovery.test.ts`（7/7）、`test/wave23-session-runtime-bus-memory.test.ts`（22/22），合计 **41/41 通过、0 失败**。
2. **仓库架构、路由、类型、国际化与前端构建检查**：
   - `bun run check:module-topology`：通过（1439 模块、8132 运行时边、0 新增循环、11 项洁净导入通过）；
   - `bun run check:architecture-index`：通过（21 份当前架构文档索引完整）；
   - `bun run api:routes-check`：通过（50 文件、14 流、7 规则洁净）；
   - `bun run --cwd packages/opencorvus typecheck` & `bun run --cwd packages/overlay typecheck`：0 错误；
   - `bun run --cwd packages/overlay check:i18n`：通过（2 语言、5293 顶层键）；
   - `bun run --cwd packages/overlay build`：完成 `dist-vite` 生产构建并通过 `check:renderer-surface`。
3. **修复后纯净隔离环境端到端实跑复验（`127.0.0.1:16420`，全新 `D:\oc-stability-ab-20261220\oc-home-v2`）**：
   - **Bug #3 实测**：未做任何手工 `auth.json`/`models.json` 编辑，直接调用 `POST /global/providers/discovery/activate`（`cli:codex:oauth`）返回 `200 { ok: true, connected: true, modelCount: 9, issues: [] }`，原生投影 `GPT-6.2-Sol`（`context: 628000, input: 500000, output: 128000`），三步流式预检回复 `POSTFIX_PREFLIGHT_OK`。
   - **运行中停止与恢复探针**：在流式生成中发送 `POST /session/:id/abort`（`{}`），70 ms 内返回 `200 true` 并持久化 `MessageAbortedError`（19 ms 完成消息收口）且状态收敛至 `terminal/aborted`；同一会话续发消息 1.7 s 完成 `finish: "stop"` 并回复 `RESUME_AFTER_STOP_OK`。
   - **Bug #5A 实测**：`oc-home-v2/log/dev.log` 中探针会话记录 61 条 `"logDomain":"session"` 日志（修复前为 0）。
   - **Arm A 二轮专家团全闭环实测（`arm-a-squad-v2`）**：6 轮 Orchestrator 唤醒 + Build（46 步/85 工具）+ Visual Reviewer（59 步/166 工具，多视口真实浏览器审查）+ Test Engineer（45 步/47 工具，独立规范复验）全程 0 错误；`task.settled`（`pev_g0VeKz1uh00ws3f6DaEV`）提交并唤醒父 Mission 完成 `panel_complete_mission` 及发布交互产物《PulseGrid 交付总览》；全库 SQLite 校验 `openAsst: 0`、`openTools: 0`、`ASSISTANT_MODELS = openai/gpt-6.2-sol`、`worktreeCount = 1`；仓外评估器 **`22 / 22`**；Mission 追问续轮 8.75 s 收口（`FOLLOWUP_ARM_A_OK`）。
   - **Bug #4 & Bug #5B 真实可见桌面 GUI 复核（Node.js Playwright，`1440×900`，`headless: false`）**：实际采集并人工逐张查看 `D:\oc-stability-ab-20261220\screenshots-v2\postfix-v2-01..07.png`（覆盖 `en-US` 与 `zh-CN`、Missions 看板 `Completed 1` / `已完成 1`、Arm A v2 已完成 Mission、子任务变更卡与三专家药丸、右侧停靠栏 `dist/dashboard.html` 实时预览、跨项目切换 `probe-repo` 对话）：所有视图切换项目后模型选择器均立即显示友好名称 **`GPT-6.2-Sol`**（`hasFriendlySol: true, hasRawSol: false`），浏览器控制台错误 `0`、页面未捕获异常 `0`、失败 HTTP `0`，服务端 `dev.log` 全程 `http500Count: 0`、`genLostCount: 0`。
