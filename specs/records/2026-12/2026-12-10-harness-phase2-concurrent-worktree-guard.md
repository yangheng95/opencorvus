# Harness Phase 2（A3）：并发写任务强制 `managed_worktree` 隔离护栏

## Recall

- **用户原始要求**：系统性改进 OpenCorvus Harness（智能体运行框架），消除与成熟产品在并发隔离和执行效率上的代差。
- **本批聚焦问题（D-06 / A3）**：
  - `obsidian-bastion` 实跑中，编排器在同一 `dispatch_agents` 前沿并发派发多个 `implementation-engineer` 且全部传入 `use_worktree: false`，导致 4 个写 Worker 同时修改同一 `current_project` 目录并产出 4 份完全相同的 `47dff34a..9b592e63` 提交观察。
  - 直接触发点：`packages/opencorvus/src/orchestrator/dispatch-agent-tool.ts:755` 对所有新初始派发直接采用 `dispatch.preparedUseWorktree ?? initialTurn?.use_worktree ?? false`，从未检查同 Task 是否存在其他并发活跃写 Worker 或同一 `dispatch_agents` 前沿内存在多个写 Worker。
- **横向审计范围**：
  1. `dispatch-agent-tool.ts`：单次 `dispatch_agent` 与 `dispatch_agents` 成员执行的唯一收敛入口；
  2. `dispatch-agents-tool.ts`：批量前沿并发执行（`Promise.all`），其持久 `ToolPartRequestTable` 记录了完整成员列表，可零竞态判定同一前沿内写 Worker 数量；
  3. 非 Git 仓库（`Instance.project.vcs !== "git"`）：禁止强升 `managed_worktree`，避免在非 Git 目录触发 `git worktree add` 失败；
  4. 已有会话续跑（`dispatch.existingSessionID`）：继续严格沿用既有 Session 绑定目录（不翻转工作树目录）；
  5. 串行单写 Worker（同 Task 无其他未结算写派发且当前前沿仅 1 个写成员）：保持用户/模型声明的 `use_worktree: false`，不引入多余工作树开销。
- **验收指标**：
  1. 导出并单测 `resolveConcurrentWriteWorktreeUsage`：
     - 同一 Task 已有未结算的并发写派发（`ownsWorktreeUsage === true`）且项目为 Git 仓库时，新初始写派发即使请求 `use_worktree: false`，仍自动升级为 `useWorktree = true`（`managed_worktree`）；
     - 同一 `dispatch_agents` 持久前沿含 `>= 2` 个写能力成员时，所有成员零竞态同步升级为 `managed_worktree`；
     - 串行单写派发、只读派发（`ownsWorktreeUsage === false`）、非 Git 项目、以及已结算的历史写派发均保持 `current_project` 不受影响。
  2. 现有 `dispatch-agents-tool.test.ts`、`dispatch-agent-detachment.test.ts`、`dispatch-agent-managed-lifecycle.test.ts` 全部回归通过，且 `check:module-topology` 干净。
- **硬约束**：不改数据库 Schema；不改变 `dispatch_agents` 的 `options.opencorvus` 契约；不触碰并行任务正在编辑的文件。
