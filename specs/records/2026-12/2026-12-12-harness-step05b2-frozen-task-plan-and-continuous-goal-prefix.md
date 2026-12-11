# Harness 收敛重构 Step 05b-2：冻结会话期 `TaskPlan` 基线并将 `ContinuousGoal` 提升至静态 `system[0]` 前缀

## Recall

- **用户原始要求**：按已批准的 Harness 收敛重构总计划推进 Wave 2 **Step 05b-2**，彻底消除普通会话中由 `TaskPlan` 实时注入（`<session-state>`）与 `ContinuousGoal` 置于易变 `system[1]` 引发的 KV（Key-Value，键值）Cache 尾部/前缀漂移。
- **验收指标**：
  1. **`TaskPlan` 按会话/Compaction 周期冻结基线 + `PlannerTool` 返回实时树**：
     - [task-plan.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/memory/task-plan.ts) 新增 `TaskPlan.sessionPromptSection(sessionID)` 与 `TaskPlan.clearSession(sessionID)`（与 `MemoryInjection.sessionPromptSection` 和 `InstructionPrompt.sessionSystem` 保持一致的 `createInstanceState` 上限 256 冻结模式）；
     - [system.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/system.ts) 的 `SystemPrompt.clearSession` 与 [index.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/index.ts) 的 `Session.publishCompactionCheckpoint` 同步调用 `TaskPlan.clearSession(sessionID)`；
     - [planner.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/planner.ts) 的 `add_task` 与 `update_task` 在工具输出中返回当前 `tree: TaskPlan.toMarkdown(sessionID) ?? "(no tasks)"`，使最新计划变更以真实 `tool-result` 追加进入对话时间线，无需每步重写系统提示词；
     - [loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/loop.ts) 将冻结后的 `TaskPlan` 基线以稳定标签 `"task-plan-baseline"` 锚定在 `system[0]`（紧随 `project-memory`），不再向易变 `dynamicContextText` / `"session-state"` 写入每步变更的 `<session-state>`。
  2. **`ContinuousGoal` 晋升至静态 `system[0]` 前缀**：
     - 鉴于 Step 05b-1（`8d612452b`）已将逐轮变化的 `tokensUsed`/`turnsAccepted`/`updatedAt` 从 `continuousGoalSystem` 剥离，[llm.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/llm.ts) 的 `LLM.composeSystem` 将 `continuousGoalSystem(input.sessionID)` 从 `dynamicRuntimeBlocks`（`system[1]`）迁入 `composedStable`（`system[0]`）；
     - 同时开启 `TaskPlan` 与 `ContinuousGoal` 的普通会话在多轮 `planner` 更新后仍保持 `composed.length === 1` 与字节完全一致的 `system[0]`，在 OpenAI、Anthropic、DeepSeek、Bedrock、Google 与自定义代理上均实现严格纯追加前缀（零尾部系统消息）。
  3. **保留 `relocateVolatileSystemToTail` 仅服务于不可消除的 Orchestrator 逐次唤醒增量**：
     - 经代码与架构事实核实（`specs/current/architecture/task-control-plane.md:102` 与 `AGENTS.md` 禁止合成用户消息），Orchestrator 的逐次唤醒实时增量（`runtime:orchestrator-live-task-delta`、`runtime:orchestrator-current-ingress`、`runtime:orchestrator-current-task-execution`、`runtime:orchestrator-terminal-conversation`）及 `max-steps`/`continued-user-input` 属于不可写入伪用户消息的运行态提示；若此时删除 `relocateVolatileSystemToTail`，Orchestrator 在 OpenAI/Azure/Anthropic Direct 上的 KV Cache 命中率将从 >90% 倒退至 ~15%。因此保留 `relocateVolatileSystemToTail` 仅作为极少数运行态易变块的尾部兜底，而普通会话（含 `TaskPlan` 与 `ContinuousGoal`）因 `system.length === 1` 完全零触发。
  4. **聚焦正向测试与全套门禁通过**：
     - 扩展 [kv-cache-prefix-architecture.test.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/test/kv-cache-prefix-architecture.test.ts) 验证 `TaskPlan` + `ContinuousGoal` 冻结单段 `system[0]`、`PlannerTool` 实时树输出、`clearSession` 刷新基线；更新 [session-memory.test.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/test/memory/session-memory.test.ts)；
     - 通过 `typecheck`、`check:module-topology`、`check:architecture-index`、`check:dead-code` 及相关回归套件。
- **硬约束（`AGENTS.md`）**：
  - 零数据库变更；单一事实来源，不引入双轨配置；严禁合成伪用户消息；
  - 保留工作区无关脏文件（如 `orchestrator/agent.ts` 的 2 行并行改动），仅提交本步文件。
- **已读资料与全仓搜索结论**：
  - 已读：`provider/transform.ts`（L275–330）、`session/llm.ts`（L120–250）、`memory/task-plan.ts`、`tool/planner.ts`、`memory/injection.ts`（L1–100）、`orchestrator/agent.ts`（L343–368, L550–680, L1765–1825）、`continuous-goal/store.ts`（L405–445）、`test/kv-cache-prefix-architecture.test.ts`、`test/memory/session-memory.test.ts`、`test/session-user-authority-projection.test.ts`、`test/orchestrator-initial-task-render.test.ts`。

---

## 问题深度与影响面分析

1. **可观察现象**：
   - 使用 `planner`（`TaskPlan`）或开启 `ContinuousGoal` 的普通会话，每步都会产出 `system[1]`；在每次 `add_task`/`update_task` 后 `<session-state>` 字节改变，在 DeepSeek/Bedrock/Google/自定义代理等不支持尾部系统消息的 Provider 上会击穿全部对话历史 KV Cache，在 OpenAI/Anthropic 上则每步附加额外尾部 system 消息。
2. **根因**：
   - `session/loop.ts:665` 每次模型调用实时查询 SQLite `TaskPlan.toMarkdown` 并推入 `dynamicContextText`（`"session-state"`）；
   - `session/llm.ts:204` 在 Step 05b-1 已剥离动态计数后仍将 `continuousGoalSystem` 留在 `dynamicRuntimeBlocks`。
3. **影响面**：
   - 修改：`packages/opencorvus/src/memory/task-plan.ts`、`packages/opencorvus/src/tool/planner.ts`、`packages/opencorvus/src/session/system.ts`、`packages/opencorvus/src/session/index.ts`、`packages/opencorvus/src/session/llm.ts`、`packages/opencorvus/src/session/loop.ts`、`packages/opencorvus/test/kv-cache-prefix-architecture.test.ts`、`packages/opencorvus/test/memory/session-memory.test.ts`、`specs/README.md`、`specs/records/2026-12/README.md`。
   - 不适用项：不改动 `orchestrator/agent.ts`（避免引入伪用户消息，且保留 `relocateVolatileSystemToTail` 守住 Orchestrator 缓存命中率）。

---

## 验证计划

1. 聚焦单测：
   - `bun test --cwd packages/opencorvus --timeout 90000 test/kv-cache-prefix-architecture.test.ts test/memory/session-memory.test.ts test/memory/task-plan-ownership.test.ts test/continuous-goal.test.ts test/session-user-authority-projection.test.ts test/harness-round4-parity.test.ts`
2. 静态检查：
   - `bun run --cwd packages/opencorvus typecheck && bun run check:module-topology --index && bun run check:architecture-index && bun run check:dead-code`
