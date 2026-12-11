# Harness 收敛重构 Step 12：收敛多 Agent 执行底座为统一 `SubagentRuntime` 原语与声明式 `AgentProfile`

## Recall

- **用户原始要求**：按已批准的 [harness_refactoring_plan.md](file:///C:/Users/hengu/.gemini/antigravity/brain/d9df53d5-ea5e-403a-9479-32110f93c141/harness_refactoring_plan.md) 执行 Wave 4 Step 12，将分散在 `tool/delegate-agent.ts`、`agent/runner.ts`、`orchestrator/agent.ts` 与 `agent/tool-pool-data.ts` + `agent/runtime-template-registry.ts` 中的 4 套重叠子代理/多角色生命周期与配置抽象，收敛到统一的 `SubagentRuntime` 执行原语与声明式 `AgentProfile` 注册表。
- **可观察现象与根因**：
  1. `tool/delegate-agent.ts`、`agent/runner.ts` 与 `orchestrator/agent.ts` 各自重复实现子会话创建、父子 `AbortSignal` 取消信号桥接与 `ExecutionCancellationOrigin` 归因、瞬态唤醒取消 vs 任务级树级联取消隔离、`Bus.subscribe(Session.Event.Error)` 的 `NamedError` 解包、`SessionPrompt.messageOwner` 生成收据校验、文本 handoff 提取及终态 `SessionStatus` 结算。
  2. 13 种 `RuntimeTemplateID`、10 种 `AgentRoleID` 与会话内委派子代理（默认/只读）分别散落在 `runtime-template-id.ts`、`runtime-template-registry.ts`、`role-contract.ts`、`tool-pool-data.ts` 与 `tool/delegate-agent.ts`（`LOCAL_DELEGATE_DISABLED_TOOLS`）中，缺乏单一声明式 `AgentProfile` 契约来统一描述工具集、权限只读边界、工作树策略与运行时契约。
- **硬约束**：
  - 保持零数据库 Schema 变更，保持 Mission / Task / Expert Squad 对外 HTTP API（Application Programming Interface，应用程序编程接口）与 UI 概念稳定。
  - `packages/opencorvus/src/runtime/subagent-runtime.ts` 必须保持业务域无关：严禁 import `orchestrator/*`、`engine/*`、`mission/*`、`expert-squad/*`、`scheduler/*`、`protocol/*`，并通过 `packages/opencorvus/script/check/module-topology.ts` 的 `forbiddenDependencyRules` 与 `cleanImportEntrypoints` 机械固化零环路依赖。
  - 保留严格取消隔离：瞬态单轮 wake abort 仅取消目标会话，绝不级联终止后台分离工作子会话；仅在显式 `cascade: true` 或任务级取消原因时自底向上遍历 `Session.treeInProject` 级联取消。
- **验收指标**：
  - 新增 `packages/opencorvus/src/runtime/subagent-runtime.ts` 提供 `spawn` / `resume` / `fork` / `cancel` / `awaitResult` + `resolveCancellationOrigin` / `bridgeAbortSignal` / `subscribeSessionStreamErrors` / `verifyPromptGenerationOwner` / `extractTextHandoff`。
  - 新增 `packages/opencorvus/src/agent/profile.ts` 提供声明式 `AgentProfileSchema` 与 `AgentProfileRegistry`（覆盖全部 13 个 `RuntimeTemplateID`、10 个 `AgentRoleID` 与 2 个 `session-local-subagent` 配置），`tool/delegate-agent.ts`、`agent/runner.ts`、`orchestrator/agent.ts` 均迁移至共享原语。
  - 新增正向契约单测 `packages/opencorvus/test/runtime/subagent-runtime.test.ts` 与 `packages/opencorvus/test/agent/agent-profile.test.ts`。
  - 通过 `bun test`、`bun run check:module-topology -- --index`、`bun run check:expert-squad-topology`、`bun run check:expert-squad-capabilities`、`bun run check:architecture-index`、`bun run check:dead-code`、`bun run --cwd packages/opencorvus typecheck`。

## 影响面与改动清单

1. **新增统一子代理运行底座**：
   - `packages/opencorvus/src/runtime/subagent-runtime.ts`
   - `packages/opencorvus/script/check/module-topology.ts`（添加 `subagent-runtime.ts` 拓扑禁令与 clean-import 入口）
2. **新增声明式 Agent Profile 注册表**：
   - `packages/opencorvus/src/agent/profile.ts`
3. **三大宿主收敛**：
   - `packages/opencorvus/src/tool/delegate-agent.ts`（迁移到 `AgentProfileRegistry` + `SubagentRuntime.spawn` / `awaitResult`）
   - `packages/opencorvus/src/agent/runner.ts`（迁移到 `SubagentRuntime.resolveCancellationOrigin`、`bridgeAbortSignal`、`subscribeSessionStreamErrors`）
   - `packages/opencorvus/src/orchestrator/agent.ts`（迁移到 `SubagentRuntime.bridgeAbortSignal`、`subscribeSessionStreamErrors`、`verifyPromptGenerationOwner`）
4. **架构文档与正向契约测试**：
   - 更新 `specs/current/architecture/03-control.md` 与 `specs/current/architecture/task-control-plane.md`。
   - 新增 `packages/opencorvus/test/runtime/subagent-runtime.test.ts` 与 `packages/opencorvus/test/agent/agent-profile.test.ts`。
