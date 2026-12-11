# Harness 收敛重构 Step 05b-1：从 `continuousGoalSystem` 剥离逐轮易变用量计数，消除 Continuous Goal 提示词前缀漂移

## Recall

- **用户原始要求**：按已批准的 Harness 收敛重构总计划逐个推进修复，每次只专注一个问题；推进 Step 05 中与工作区并行改动零冲突的子问题 **Step 05b-1（剥离 `ContinuousGoal` 逐轮易变计数器）**。
- **验收指标**：
  1. **`continuousGoalSystem` 跨轮字节稳定**：[continuous-goal/store.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/continuous-goal/store.ts) 的 `continuousGoalSystem(sessionID)` 仅序列化持久稳定的目标契约字段（`id`、`revision`、`owner`、`objective`、`status`、`reason`、`tokenBudget`、`turnBudget`、`createdAt`、`sessionID`、`projectID`、`directory`），不再把每轮 LLM（Large Language Model，大语言模型）调用都会变化的 `tokensUsed`、`turnsAccepted` 与 `updatedAt` 拼入系统提示词。
  2. **实时用量按需查询**：提示词中明确告知模型“为保持前缀缓存命中，实时 `tokensUsed` 与 `turnsAccepted` 计数已省略，需查看实时消耗时调用 `get_continuous_goal`”，完整保留 `readContinuousGoal` 与 `get_continuous_goal` 的实时计数契约。
  3. **聚焦正向契约测试**：在 [test/continuous-goal.test.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/test/continuous-goal.test.ts) 新增正向契约测试，验证记录新 Token 消耗（`captureContinuousGoalUsage`）与续跑轮次（`requestGoalContinuation`）后，`readContinuousGoal` 实时递增而 `continuousGoalSystem(sessionID)` 保持严格字节一致，仅在目标本身经 `updateContinuousGoal` 更新修订号后变化。
- **硬约束（`AGENTS.md`）**：
  - 单一事实来源：不引入开关或双路径；
  - 仅修改本步干净文件，不触碰工作区中其他并行任务的未提交改动（`session/llm.ts` 的 `dynamicRuntimeBlocks` 归并留待并行任务落地后由 Step 05b-2 统一收敛）。
- **已读资料与全仓搜索结论**：
  - 已读：`packages/opencorvus/src/continuous-goal/schema.ts`、`packages/opencorvus/src/continuous-goal/store.ts`（L415–450）、`packages/opencorvus/test/continuous-goal.test.ts`（L1–120、L830–868）。
  - 全仓搜索确认：`continuousGoalSystem` 仅在 `packages/opencorvus/src/session/llm.ts:204` 一处调用，无任何测试或下游代码解析系统提示词内的 `tokensUsed`/`turnsAccepted`。

---

## 问题深度与影响面分析

1. **可观察现象**：
   - 启用 Continuous Goal（持续目标）后，`continuousGoalSystem(sessionID)` 直接把 `JSON.stringify(goal)`（含每次请求都会递增的 `tokensUsed`、`turnsAccepted` 与 `updatedAt`）拼入系统提示词，导致每轮请求系统块字节必变，严重破坏 KV（Key-Value，键值）Cache 命中率（在不支持尾部 system 消息的 DeepSeek/Gemini/Bedrock/兼容代理上更是导致整段对话前缀 0% 缓存命中）。
2. **直接触发点与根因**：
   - [continuous-goal/store.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/continuous-goal/store.ts#L423) 直接对整个 `ContinuousGoalView` 对象执行 `JSON.stringify(goal)`。
3. **旧路径未根治原因**：
   - 将“面向工具查询的完整视图”与“面向系统提示词的稳定契约”混用同一序列化对象，未隔离逐轮易变遥测计数器。
4. **影响面与不适用项**：
   - 源码：`packages/opencorvus/src/continuous-goal/store.ts`。
   - 测试：`packages/opencorvus/test/continuous-goal.test.ts`。
   - 不适用项：无数据库 Schema 变更；不改动 `readContinuousGoal`、`get_continuous_goal` 工具返回或 `ContinuousGoalView` 公开契约；`session/llm.ts` 与 `provider/transform.ts` 尾部挪移收敛归 Step 05b-2。

---

## 实施方案

1. **稳定投影（`packages/opencorvus/src/continuous-goal/store.ts`）**：
   - 在 `continuousGoalSystem(sessionID)` 中从 `goal` 解构排除 `tokensUsed`、`turnsAccepted`、`updatedAt`，仅序列化稳定目标对象，并补充一句话指引模型在需要实时用量时调用 `get_continuous_goal`。
2. **正向契约测试（`packages/opencorvus/test/continuous-goal.test.ts`）**：
   - 创建带 `tokenBudget`/`turnBudget` 的持续目标 -> 捕获初始 `continuousGoalSystem(session.id)` -> 写入新 Token 用量与一次续跑请求 -> 断言 `readContinuousGoal(owner)` 的 `tokensUsed`、`turnsAccepted` 已增长，且 `continuousGoalSystem(session.id)` 与初始块严格字节一致 -> 再经 `updateContinuousGoal` 变更目标状态后断言系统块准确反映新 `revision`/`status`。

---

## 验证计划

1. 聚焦单测：
   - `bun test --cwd packages/opencorvus --timeout 30000 test/continuous-goal.test.ts`
2. 静态检查：
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run check:architecture-index`
