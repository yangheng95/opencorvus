# Harness 收敛重构 Step 08：重写 Compaction 为“Host 确定性保原文 + 单步流式摘要”原语

## Recall

- **用户原始要求**：按已批准的 Harness 收敛重构总计划推进；用户明确拍板先跳过 Step 07b 文件编辑面收敛，直接推进 Wave 3 的 **Step 08（重写 Compaction 为 Host 确定性保原文 + 单步零工具流式摘要）**。
- **验收指标**：
  1. **Host 确定性保留用户权威原文**：新增轻量纯函数模块 [session/compaction-retained-users.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/compaction-retained-users.ts)，在 [session/message.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/message.ts) 的 `Message.filterCompacted` 中确定性保留首条锚点（`anchor_id`）+ 压缩区间内的最新关键用户消息（按最新优先、最多 12 条 / 单条 2,000 字符头尾安全截断 / 总计 12,000 字符上限，输出严格按原始时间顺序、保留原 `role: "user"` / `id` / `author` / `part.id`）+ 最近尾轮（`tail_start_id`），彻底废除要求 LLM（Large Language Model，大语言模型）逐字抄写与算 UTF-16 offset 的 `RetainCompactionUserText` 工具。
  2. **单步零工具流式摘要 + 超大历史确定性分块折叠**：重写 [session/compaction.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/compaction.ts) 与 [agent/prompt/compaction.txt](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/agent/prompt/compaction.txt)，将 [agent/helper-agent-registry.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/agent/helper-agent-registry.ts) 的 `compaction.steps` 设为 `1`。常规压缩由 Host 按优先级内联构造结构化压缩输入（优先保留用户消息、错误诊断、工具报错与近期尾轮结论，其次压缩较早工具输入与元数据），通过 `SessionProcessor` 发起 **1 次零工具（`tools: {}`）流式摘要请求**直接产出续写检查点；当单次压缩输入超过压缩模型输入窗口预算时，由 Host 确定性切分连续时间片并通过零工具流式 `LLM.stream` 分段折叠（map-reduce），最后合并进权威 `SessionProcessor` 单步流式摘要落盘，所有 LLM 调用严格流式。
  3. **同步彻底减法删除（无双源/无旧协议兼容壳）**：
     - 抽离 [session/tool-output-authority.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/tool-output-authority.ts)（仅 ~35 行）承接 [tool/read-agent-message.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/read-agent-message.ts) 唯一复用的 `authoritativeToolOutput`；
     - 删除 4 个旧 3 工具微代理模块：`compaction-catalog.ts`、`compaction-evidence-reader.ts`、`compaction-working-context.ts`、`compaction-user-text.ts`（合计 ~48 KB），将 `compaction.ts` 从 53.6 KB 大幅瘦身；
     - 删除 [session/index.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/index.ts) 的 `CompactionUserText` 收据校验分支；保留既有 `Message.CompactionPart` Schema（结构）、`CompactionCoverage`（0009 迁移依赖）与 `CompactionHandoff`/`CompactionOverflow`，零数据库迁移且存量历史会话 100% 可读。
  4. **测试收敛与全门禁通过**：删除仅绑定旧 3 工具协议的过期测试，更新触及测试对齐新单步契约，新增覆盖 Host 确定性保原文、单步零工具流式摘要、超大历史确定性流式分块折叠、防抖动/摘要体积校验与存量 checkpoint 回放的正向契约测试；通过 `typecheck`、`check:dead-code`、`check:module-topology`、`check:architecture-index`、`check:database-migrations`。
- **硬约束（`AGENTS.md`）**：
  - 所有 LLM 交互必须流式（含超大历史分段折叠）；
  - 严禁保留旧 3 工具微代理或开关；
  - 精准保留 `session/index.ts`（L70、L1815）与 `session/loop.ts` 中工作区并行任务的无关改动；覆盖 `compaction.txt` / `compaction-user-text.ts` 前已审查并保存原差异快照；
  - 只写正向契约测试。
- **已读资料与全仓搜索结论**：
  - 已读：`packages/opencorvus/src/session/compaction.ts`（全文件 1,205 行）、`compaction-evidence-reader.ts`（L1–120）、`compaction-user-text.ts`（全文件 281 行）、`compaction-handoff.ts`、`compaction-overflow.ts`、`agent/prompt/compaction.txt`（29 段）、`agent/helper-agent-registry.ts`、`session/message.ts`（L1536–1710）、`session/index.ts`（L1760–1850）、`session/loop.ts`（L530–645、L3525–3595）、`tool/read-agent-message.ts`（全文件）。
  - 全仓搜索确认：
    - `SessionCompaction.process` 唯一生产调用点为 `session/loop.ts:3550`；
    - `compaction-evidence-reader.ts` 在生产代码中除 `compaction*.ts` 外仅被 `tool/read-agent-message.ts:602` 用于 `authoritativeOutput`；
    - `compaction-coverage.ts` 被已交付迁移 `0009-copied-interactive-artifacts.ts` 与 `message.ts`/`loop.ts`/`session/index.ts` 依赖，必须保留；
    - `SessionCompaction.TestHooks.compactToolInputProjection` 被 `test/algorithm-repair-contracts.test.ts` 测试，予以保留。

---

## 问题深度与影响面分析

1. **可观察现象**：
   - 现行 Compaction 超过 110 KB 代码与 29 段系统提示词，在上下文满载时启动一个最多 20 步的微代理，迫使模型反复调用 `ReadCompactionEvidence`（树状目录 + UTF-16 分页）、`SaveCompactionNotes`（手工管理工作窗口）与 `RetainCompactionUserText`（逐字抄写 + UTF-16 offset 校验）。实测单次压缩平均消耗 6.5 轮 LLM 往返，极易因逐字校验失败或步数耗尽而导致压缩失败。
2. **直接触发点与根因**：
   - `session/compaction.ts:1056–1098` 为压缩子代理挂载了 3 个自定义内存管理工具并设置 20 步循环，将本应由 Host 确定性完成的“原文保留 + 预算切片”外包给了 LLM 推理循环。
3. **旧路径未根治原因**：
   - 试图通过不断在 prompt 和 `CompactionUserText` / `CompactionWorkingContext` / `CompactionCatalog` 上叠加补丁教模型正确翻页和抄写，而非从架构上消除该工具循环。
4. **影响面与不适用项**：
   - 新增：`packages/opencorvus/src/session/tool-output-authority.ts`、`packages/opencorvus/src/session/compaction-retained-users.ts`。
   - 修改：`packages/opencorvus/src/session/compaction.ts`、`packages/opencorvus/src/agent/prompt/compaction.txt`、`packages/opencorvus/src/agent/helper-agent-registry.ts`、`packages/opencorvus/src/session/message.ts`、`packages/opencorvus/src/session/index.ts`、`packages/opencorvus/src/session/loop.ts`（简化 `SessionCompaction.process` 调用）、`packages/opencorvus/src/tool/read-agent-message.ts`。
   - 删除：`packages/opencorvus/src/session/compaction-catalog.ts`、`packages/opencorvus/src/session/compaction-evidence-reader.ts`、`packages/opencorvus/src/session/compaction-working-context.ts`、`packages/opencorvus/src/session/compaction-user-text.ts`。
   - 测试：删除仅测试旧 3 工具微代理协议的过期测试（`compaction-catalog.test.ts`、`compaction-evidence.test.ts`、`compaction-working-context.test.ts`、`compaction-user-text.test.ts`、`compaction-provider-progress.test.ts`、`compaction-read-pressure.test.ts`、`compaction-transcript-budget.test.ts`），更新现存跨模块契约测试（`compaction-integrity.test.ts`、`compaction-fork-lifecycle.test.ts`、`compaction-task-authority.test.ts`、`compaction-message-diagnostics.test.ts`、`harness-phase1-signal-and-cache.test.ts`、`harness-phase3-digest-and-compaction-priority.test.ts`、`memory/session-memory.test.ts`、`tool-output-retention.test.ts`、`read-context-history-retention.test.ts`），并新增聚焦单步流式摘要、Host 确定性保原文与超大历史分段折叠的正向契约测试 `test/session/compaction-single-step.test.ts`。
   - 不适用项：无 SQLite Schema / 迁移变更；不改动 `SessionControl` 外层租约与调度状态机（归 Step 11/13）。

---

## 实施方案

1. **抽离工具原件读取原语（`packages/opencorvus/src/session/tool-output-authority.ts`）**：
   - 导出 `CompletedToolPart`、`materializedOutputPath`、`authoritativeToolOutput`、`assertToolOutputFiles`；
   - 更新 `tool/read-agent-message.ts` 与 `test/tool-output-retention.test.ts` 引用该模块。
2. **实现 Host 确定性用户原文保留（`packages/opencorvus/src/session/compaction-retained-users.ts` + `session/message.ts`）**：
   - `retainCompactedUserMessages({ chronological, anchorID, cutoffMessageID, alreadyIncludedIDs })` 确定性选取压缩区间内的最新用户消息（每条按 UTF-16 安全头 60% / 尾 40% 限长 `2,000` 字符、最多 `12` 条、总预算 `12,000` 字符），按原时间顺序返回保留原 `info` 与 `part.id` 的用户消息；
   - `Message.filterCompacted` 直接使用该函数插入保留用户消息，移除 `CompactionUserText` 依赖；
   - `Session.publishCompactionCheckpoint` 移除 `CompactionUserText.readReceipt` 校验，保留非空续写正文与 `CompactionCoverage.assertSource` 校验。
3. **重写 `SessionCompaction` 为单步零工具流式摘要 + 确定性分块折叠（`session/compaction.ts` + `agent/prompt/compaction.txt` + `agent/helper-agent-registry.ts`）**：
   - 将 `compaction.txt` 精简为清晰简短的单步摘要系统提示词，将 `compaction` helper 的 `steps` 设为 `1`；
   - 保留 `selectCompactionInput`、`repeatedCompactionInput`、`runtimeContext`、`compactToolInputProjection`、`patchEvidence` 与 `AssistantDiagnostics` 投影；
   - 新增按优先级预算渲染的 `createCompactionTranscript`（优先级 0：用户消息/助手诊断/工具报错；优先级 1：近期助手回复与工具结果；优先级 2：早期助手回复与工具结果；优先级 3：工具输入与元数据），不再生成 `compaction_evidence_reference` / `compaction_catalog_reference`；
   - 当压缩输入适合单次压缩模型窗口时，通过 `SessionProcessor` 发起 **1 次零工具（`tools: {}`）流式摘要**直接生成检查点；
   - 当压缩输入即使在单字段上限截断后仍超出压缩模型输入预算时，Host 将 `selected.head` 确定性切分为多个连续时间片，对前 `K - 1` 片逐片通过零工具流式 `LLM.stream` 折叠为累计摘要，再与最后一片、运行时上下文及 `dispatchAnchor` 一同送入最终 `SessionProcessor` 单步流式摘要落盘；
   - 保留 `beforeAssistantCompletion` 完整性与压缩后 Token 体积缩减校验（`summaryTokens < sourceTokens`，计入 Host 保留的中间用户消息），并同步发布 `Session.publishCompactionCheckpoint` 与 `Event.Compacted`。
4. **删除旧模块与收敛测试**：
   - 删除 4 个旧微代理源码文件与 7 个旧协议专属测试文件，修复所有触及的契约测试并新增 `test/session/compaction-single-step.test.ts`。

---

## 验证计划

1. 聚焦单测：
   - `bun test --cwd packages/opencorvus --timeout 30000 test/session/compaction-single-step.test.ts test/compaction-integrity.test.ts test/compaction-window.test.ts test/compaction-overflow-metric.test.ts test/compaction-thrashing-and-projection.test.ts test/compaction-open-message.test.ts test/compaction-recovery-boundary.test.ts test/compaction-policy-action.test.ts test/compaction-fork-lifecycle.test.ts test/compaction-task-authority.test.ts test/compaction-task-runtime.test.ts test/compaction-message-diagnostics.test.ts test/compaction-native-reference.test.ts test/session/compaction-standby-wake.test.ts test/session/side-chat-compaction-boundary.test.ts test/harness-phase1-signal-and-cache.test.ts test/harness-phase3-digest-and-compaction-priority.test.ts test/read-context-history-retention.test.ts test/tool-output-retention.test.ts test/algorithm-repair-contracts.test.ts test/memory/session-memory.test.ts`
2. 静态与全仓不变量检查：
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run check:dead-code`
   - `bun run check:module-topology`
   - `bun run check:database-migrations`
   - `bun run check:architecture-index`
