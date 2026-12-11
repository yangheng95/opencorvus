# Harness 收敛重构 Step 05a：移除 90% 上下文阈值原地裁剪历史工具输出，守住 KV Cache 纯追加前缀纪律

## Recall

- **用户原始要求**：按已批准的 Harness 收敛重构总计划逐个推进修复，每次只专注一个问题；先推进 Step 05 中与工作区并行改动零冲突的核心子问题 **Step 05a（移除 90% 阈值原地改写历史 `tool-result`）**。
- **验收指标**：
  1. **零历史 `tool-result` 回头篡改**：[session/loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/loop.ts) 在预测性压缩门限（90% 阈值 / `usagePressure`）与步后 `result === "compact"` 分支中，不再调用 `pruneToolContext` 原地改写已发送过的历史 `tool-result`；触发预算压力时直接进入 Compaction，只发生一次干净的缓存重建，避免先在 90% 边缘整条前缀 100% cache miss 烧掉一次全量非缓存 prefill 后紧接着再次触发 Compaction。
  2. **删除冗余写入实现与死配置**：删除写入模块 `packages/opencorvus/src/session/tool-context-pruning-store.ts`，并移除 [config/config.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/config/config.ts) 中已失效的 `compaction.prune` 与 `compaction.tool_result` 死配置项（`compaction` 对象非 `.strict()`，已有用户配置文件不会报错）以及 [session/tool-context-pruning.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/tool-context-pruning.ts) 中仅服务于写入配置的 `Config`/`resolve`。
  3. **既有数据库只读回放 100% 兼容且零迁移**：保留 `ToolContextPruningTable` Schema（结构）、`tool-part-facts.ts` 只读读取、`message.ts` 对既有 `part.contextPruning` 收据的只读投影以及 `compaction.ts` 的只读消费，不破坏任何存量 SQLite 会话回放，也不修改数据库迁移基线。
  4. **聚焦正向契约测试**：更新 [test/session/tool-context-pruning.test.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/test/session/tool-context-pruning.test.ts) 与 [test/mcp-tool-result-model-projection.test.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/test/mcp-tool-result-model-projection.test.ts) 验证存量 `ToolContextPruningTable` 收据的只读回放契约，并新增正向契约测试验证 `SessionLoop` 触达 90% 预测阈值时保持历史 `tool-result` 原样不变且零写入 `ToolContextPruningTable`，直接走 Compaction 控制。
- **硬约束（`AGENTS.md`）**：
  - 单一事实来源：删除旧写入路径与死配置，不保留 feature flag 或 fallback 开关；
  - 严格保留 `session/loop.ts`（L208、L1888–1925、L2320–2380、L6218）与 `config/config.ts`（L387–396）中的无关并行改动，精准暂存并提交本步改动；
  - 通过 `check:dead-code`、`check:module-topology`、`check:database-migrations`、`docs:check`、`typecheck`。
- **已读资料与全仓搜索结论**：
  - 已读：`packages/opencorvus/src/session/loop.ts`（L2375–2565、L2665–2720）、`packages/opencorvus/src/session/tool-context-pruning-store.ts`（全文件）、`packages/opencorvus/src/session/tool-context-pruning.ts`（全文件）、`packages/opencorvus/src/session/message.ts`（L1053–1097、L1495–1545）、`packages/opencorvus/src/session/text-mime.ts`（全文件）、`packages/opencorvus/src/session/session.sql.ts`（L315–365）、`packages/opencorvus/src/storage/migrations/0016-tool-context-pruning-guards.sql`、`packages/opencorvus/src/config/config.ts`（L1720–1795）、`packages/opencorvus/test/session/tool-context-pruning.test.ts`、`packages/opencorvus/test/mcp-tool-result-model-projection.test.ts`。
  - 全仓搜索确认：所有生产工具产出路径（`tool/tool.ts`、`session/loop.ts` MCP 工具、`expert-squad/prompt-profile-resolver.ts`）均已在产出期通过 `Truncate.output`（50 KB / 2,000 行，无 `read` 时采用 Step 06a 头尾预览）限长，文本附件已在 `text-mime.ts` 通过 `MAX_TEXT_DECODE_BYTES = 200_000` 限长；`pruneToolContext` 在全仓生产代码中仅有 `session/loop.ts` 一处调用；`compaction.prune` 与 `compaction.tool_result` 在全仓仅有 `tool-context-pruning-store.ts` 消费。

---

## 问题深度与影响面分析

1. **可观察现象**：
   - 会话上下文增长到 90% 阈值时，`SessionLoop` 在发起请求前突然把历史已发送的多条 `tool-result` 通过 `pruneToolContext` 原地改写为 `[... tool result middle pruned ...]`，导致整条历史 KV（Key-Value，键值）Cache 前缀瞬间 100% 失效，烧掉一次近全窗口的非缓存 prefill（预填充）；1–3 轮后上下文再次触顶，又立即触发 Compaction 二次清零缓存。
2. **直接触发点与根因**：
   - [session/loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/loop.ts#L2415-L2426) 在 `beforePruning.totalTokensEst > predictiveBudget.limit || usagePressure` 时调用 `acceptToolPruning` -> `pruneToolContext`。
   - [session/loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/loop.ts#L2681-L2692) 在 `result === "compact"` 后再次调用 `acceptToolPruning` 企图原地改写历史以重试。
3. **旧路径未根治原因**：
   - 早期把“控制工具输出长度”放在 90% 上下文压力边缘事后补救，而非依赖产出期一次性截断（`Truncate.output` + `MAX_TEXT_DECODE_BYTES`），违背 LLM（Large Language Model，大语言模型）前缀缓存的纯追加不可变性。
4. **影响面与不适用项**：
   - 源码：`packages/opencorvus/src/session/loop.ts`、`packages/opencorvus/src/session/tool-context-pruning.ts`、`packages/opencorvus/src/config/config.ts`、`packages/opencorvus/src/flag/flag.ts`、删除 `packages/opencorvus/src/session/tool-context-pruning-store.ts`，并同步清理 `packages/web/src/content/docs/{reference,zh-cn/reference}/env.mdx` 中废弃的 `OPENCORVUS_DISABLE_PRUNE` 文档行。
   - 测试：`packages/opencorvus/test/session/tool-context-pruning.test.ts`、`packages/opencorvus/test/mcp-tool-result-model-projection.test.ts`；回归 `test/context-budget-decision.test.ts`、`test/compaction-window.test.ts`。
   - 不适用项：不改动 SQLite 数据库 Schema 与迁移文件（`ToolContextPruningTable` 与只读投影保留，保证既有数据库无损回放）；本步不触及 `ContinuousGoal` 动态计数剥离与 `relocateVolatileSystemToTail`（归 Step 05b）。

---

## 实施方案

1. **移除 `SessionLoop` 中的事后原地裁剪调用（`packages/opencorvus/src/session/loop.ts`）**：
   - 删除 `import { pruneToolContext } from "./tool-context-pruning-store"`；
   - 删除 `acceptToolPruning`、`prunedParts`、`beforePruning` 与预检阶段 `pruneToolContext` 块；
   - 简化 `if (decision.kind === "skip" && usagePressure && ...)`；
   - 删除 `if (result === "compact")` 内的 `acceptToolPruning` 回头改写与重试分支，直接交由 `compactionThrashingOverflow` 与 Compaction 处理。
2. **删除写入实现与死配置**：
   - 删除 `packages/opencorvus/src/session/tool-context-pruning-store.ts`；
   - 从 `packages/opencorvus/src/config/config.ts` 移除 `compaction.prune`、`compaction.tool_result` 与未使用的 `ToolContextPruning` 导入；
   - 从 `packages/opencorvus/src/session/tool-context-pruning.ts` 移除仅服务于写入配置的 `Config`、`resolve`、`DEFAULTS`，保留 `MARKER`、`Policy`、`Decision`、`Receipt`、`textBlocks`、`project` 供历史收据只读回放使用。
3. **更新与补强正向契约测试**：
   - [test/session/tool-context-pruning.test.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/test/session/tool-context-pruning.test.ts)：保留纯投影函数与策略校验测试，改为直接预置历史 `ToolContextPruningTable` 行验证只读回放与 `Session.fork` / 文本附件原件完整性，并新增验证 90% 阈值下 `SessionLoop` 保持历史 `tool-result` 不变且直接进入 Compaction 的正向测试。
   - [test/mcp-tool-result-model-projection.test.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/test/mcp-tool-result-model-projection.test.ts)：改用直接预置历史 `ToolContextPruningTable` 行验证规范 MCP `isError` 在零头尾存量裁剪收据回放中的保留契约。

---

## 验证计划

1. 聚焦单测：
   - `bun test --cwd packages/opencorvus --timeout 30000 test/session/tool-context-pruning.test.ts test/mcp-tool-result-model-projection.test.ts test/context-budget-decision.test.ts test/compaction-window.test.ts`
2. 静态与全仓不变量检查：
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run check:dead-code`
   - `bun run check:module-topology`
   - `bun run check:database-migrations`
   - `bun run check:architecture-index`
   - `bun run docs:check`
