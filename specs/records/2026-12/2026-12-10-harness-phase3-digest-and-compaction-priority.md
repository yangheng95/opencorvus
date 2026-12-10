# Harness Phase 3（C1 + C2）：紧凑结构化结算摘要模式与高信号优先压缩投影

## Recall

- **用户原始要求**：系统性改进 OpenCorvus Harness（智能体运行框架），消除实测中内部协调工具占 70%–79% 总输出带宽以及压缩器平均 6.5 次额外 `ReadCompactionEvidence` 往返的效率瓶颈。
- **本批聚焦问题**：
  1. **C1（`read_agent_message` 紧凑摘要与纯切片读取模式）**：
     - 现状：`packages/opencorvus/src/tool/read-agent-message.ts:561` 每次调用无论目的如何都全量输出 `messages` + 最大 40 KB 的 `causal_part_reference_index` + `causal_part_message_inventory`，甚至在分页 `evidence_reads` 时也重复输出全部索引，导致实测内部传话工具吃掉 70.5%–79.1% 的工具输出字节。
     - 改进：向 `ReadAgentMessageInputSchema` 新增可选 `mode?: "full" | "digest" | "reads_only"`：
       - `mode: "digest"`：每个 worker 终态输出 ≤ 2 KB 紧凑结构化摘要（`session_id`、`message_id`、`author`、`finish`、`time_completed`、头尾有界 `text_digest`、因果执行全期 `tool_summary` 计数/工具名/失败定位器），不附带 40 KB 索引与冗长明细；
       - `mode: "reads_only"`：分页 `evidence_reads` 时仅返回 `origins` 与 `evidence_reads`，不再重复传输 `messages` 与 40 KB 索引；
       - `mode: "full"`（缺省）：100% 保持既有契约与字段不变。
  2. **C2（Compaction 首次投影高信号优先级分层展开）**：
     - 现状：`packages/opencorvus/src/session/compaction.ts:641` 在预算内展开字段时仅按体积从小到大排序（`a.weight - b.weight`），导致大量陈旧小工具 `<input>`/`<metadata>` 抢占预算，而高价值的用户文本、工具报错 `<error>`、`<assistant-diagnostics>` 与最近 2 轮结论被迫折叠，逼迫压缩模型额外发起多轮 `ReadCompactionEvidence`。
     - 改进：为 `TranscriptField` 引入 4 级信号优先级（Tier 0：用户文本 / 工具错误 / 助手诊断；Tier 1：最近 2 条消息的助手文本与工具输出；Tier 2：较早助手文本与工具输出；Tier 3：工具输入与元数据），按 `(a.field.priority - b.field.priority) || (a.weight - b.weight)` 稳定展开；保持纯确定性与零前缀缓存回退。
- **验收指标**：
  1. 新增正向测试验证：`read_agent_message` 的 `mode: "digest"` 将长输出 worker 压缩至紧凑结构化摘要且完整保留工具统计与失败定位；`mode: "reads_only"` 仅返回所请求切片而不重复倾倒 40 KB 索引；`compaction.ts` 在紧张预算下优先展开用户指令、工具错误与末轮结论，而非陈旧小工具输入。
  2. 现有 `read-agent-message-*.test.ts` 与 `compaction-transcript-budget.test.ts` 全部通过。
- **硬约束**：无数据库 Schema 变更；不破坏既有 `mode` 缺省行为；不触碰并行任务正在编辑的文件。
