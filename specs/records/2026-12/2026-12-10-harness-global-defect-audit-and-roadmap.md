# OpenCorvus Harness 全局缺陷深度审计与系统性改进方案

## Recall

- **用户原始要求**：再次回忆并深入调查 OpenCorvus Harness（智能体运行框架）的全部缺陷，汇总并全局梳理系统性改进方案。
- **审计证据来源**：
  - 真实多专家长程实跑数据库 1：`obsidian-bastion`（`builtin/advanced`，17 会话、69.6M 提示 Token、711 次工具调用、3.36 MB 工具输出）。
  - 真实多专家长程实跑数据库 2：`self-paper`（`builtin/research-studio` + `builtin/academic-paper-review`，21 会话、200.6M 提示 Token、1,691 次工具调用、8.53 MB 工具输出）。
  - 上游并行调查记录：`specs/records/2026-12/2026-12-10-tool-result-trimming.md`（`c39f94ccb`）。
  - 源码横向审计：`packages/opencorvus/src/{orchestrator/agent.ts,orchestrator/dispatch-agent-tool.ts,agent/runner.ts,session/compaction.ts,session/compaction-evidence-reader.ts,session/processor.ts,session/loop.ts,engine/describe.ts,build/agent.ts}`、`packages/transport-protocol/src/index.ts`、`packages/overlay/src/{services/tree-writer.ts,services/diff.ts,components/CardParts.tsx}`。
- **已落地修复提交**：
  - `7ecb29dac`：收敛编排器基线投影（`-84.5%`）+ 同源压缩死循环熔断器。
  - `32373766a`：压缩交接上下文默认折叠披露 + `ReadCompactionEvidence` 定位器边界与纠错诊断 + 并发 `build_host_observation` 相同提交区间去重（`143 → 68` 行）。

---

## 一、核心缺陷全景矩阵（按根因分层与优先级）

| 优先级 | 编号 | 缺陷名称 | 实测/源码证据 | 核心根因 | 改进方案 |
| --- | --- | --- | --- | --- | --- |
| **P0** | **D-01** | 编排器单轮 Wake 中止连坐误杀后台异步 Worker | `obsidian-bastion` `08:27:47Z` 编排器压缩中止，20 秒内连杀 5 个已分离 `implementation-engineer`（`parent Agent signal aborted`） | `orchestrator/agent.ts:648-674` 遍历 `Session.treeInProject` 无差别强杀后代；`dispatch-agent-tool.ts:701` 将瞬态 `input.signal` 绑入分离 Worker | 严格区分 `taskAbortSignal` 与 `wakeAbortSignal`；已分离异步 Worker 仅绑定 Task 取消与单次 dispatch 取消，解绑编排器瞬态 wake 信号 |
| **P0** | **D-02** | Compaction 与 Orchestrator 前缀 KV（Key/Value，键值）缓存击穿 | `self-paper` Compaction 命中率 **0.00%**（`0 / 19.29M`）；`obsidian-bastion` 命中率 **11.3%**；Orchestrator 仅 **37.8%–52.0%**（同期普通 Worker 达 **87.6%–90.7%**） | `compaction.ts:718-722` 每步改写顶部 `<compaction-provider-progress>`；`describe.ts` 每轮把易变 `live-task-baseline` 注入顶层 `system` 前缀 | 采用“不可变前缀 + 易变尾部”：压缩步数移入工具返回尾字段；编排器实时基线增量下沉至每轮 `user` 控制段或末尾易变系统段 |
| **P0** | **D-03** | 缺少预摘要历史工具结果压力裁剪层 | `2026-12-10-tool-result-trimming.md` 调查证实当前仅单次出口截断 + 重型 LLM（Large Language Model，大语言模型）全量摘要 | `compactToolOutput` 无生产调用方，`projectPrunedHistory` 仅作用于摘要完成之后 | 在 `RequestBudget` 链路引入两阶段压力治理：Stage 1 零 LLM 成本头尾裁剪旧大工具结果（保留原件与错误身份），仅仍超压才进 Stage 2 流式摘要 |
| **P0** | **D-04** | 流中途断线触发 `ProcessorUnsafeRetryError` 与无耐久回复终止 | `self-paper` 实测 2 次 `ProcessorUnsafeRetryError` + 1 次 `completed without a durable reply` | `processor.ts:891` 在已启动工具调用后拒绝重试直接覆盖原网络错；`loop.ts:3259` 未对半截落盘流做幂等续跑 | 封存已落盘工具事实的半截 step 为合法历史并自动续跑下一轮，瞬时网络错误（`ECONNRESET`/5xx）统一指数退避幂等恢复 |
| **P1** | **D-05** | 内部协调工具带宽税过高（70%–79% 工具输出） | `read_agent_message` + `artifact_read/search/select` 占总输出 **79.1%**（2.66 MB / 3.36 MB）与 **70.5%**（6.01 MB / 8.53 MB） | 结算回执缺少紧凑结构化摘要，编排器与 Mission 被迫整篇拉取数十 KB 原文 | 引擎自动投影 <= 2 KB 结构化结算摘要随事件下发；提供按字段/章节读取模式，减少编排器上下文污染 |
| **P1** | **D-06** | 并发写 `current_project` 共享目录竞争 + `builtin/advanced` 编码前仪式过重 | 4 个并发 `implementation-engineer` 共写同一目录产出 4 份相同 `47dff34a..9b592e63` diff；编码前 6 角色串行耗 31 分钟 / 13.8M Token | `dispatch-agent-tool.ts` 默认 `use_worktree=false` 且缺并发写冲突护栏；工作流未对已有详尽规格输入精简前期阶段 | 同一 Task 已有活跃写 Worker 时并发写默认强制 `managed_worktree`；输入已具完整规范时合并意图/需求/架构切片为单阶段 |
| **P1** | **D-07** | `ReadCompactionEvidence` 多步高往返摩擦 | 两次实跑累计 167 次调用、43 次失败（25.7%）；`self-paper` 单轮压缩平均 6.5 次额外 LLM 往返 | 首次投影过度剥离高信号摘要，迫使压缩器反复分页回读 | 配合 D-02/D-03 压低压缩频次，并在首次压缩投影内联高价值指令、末轮上下文与失败摘要，把单次压缩往返压降至 0–2 次 |
| **P2** | **D-08** | Overlay 大任务首屏水合卡顿 + 缺少 Task 级 Git 净变更总览 | 含 14+ 子会话的 Task 切换停留 `"Loading conversation"` 数秒；跨区间重复编辑文件显示 `Lines unknown` | 切换任务一次性全量水合整棵对话树；`summarizeFileChanges` 仅按独立区间聚合 | 窗口化增量水合（先渲染最近可见轮次，上滚分页加载）；在 Review 面板补充 `primary_base_commit_ref..primary_terminal_commit_ref` 净变更总览 |

---

## 二、分阶段实施建议

1. **Phase 1（P0 最高 ROI：稳定性 + 成本直降 50%）**：优先修复 **D-01（异步 Worker 信号解绑）** 与 **D-02（Compaction/Orchestrator 前缀缓存击穿）**。两项均无数据库 Schema 变更，改动边界清晰、正向测试易覆盖。
2. **Phase 2（P0 长程韧性）**：推进 **D-03（两阶段预摘要工具结果裁剪 + 单行码点切片）** 与 **D-04（半截流安全续跑与瞬时断网自动恢复）**。
3. **Phase 3（P1 吞吐与速度）**：实施 **D-05（精简结算摘要）**、**D-06（并发写工作树护栏 + 精简前期仪式）** 与 **D-07（降低压缩往返）**。
4. **Phase 4（P2 工作台体验）**：落地 **D-08（Overlay 增量水合 + Task 级净变更总览）**。
