# OpenCorvus 动态专家团（`builtin/dynamic`）对标 SOTA 深度分析与完整成熟重构方案

## Recall

- **用户原始要求**：分析现在的 OpenCorvus 的动态专家团相比于 SOTA（State of the Art，当前业界前沿）缺乏了哪些 feature（特性），有哪些不成熟的地方，给出完整成熟的重构方案并实施。
- **验收指标**：
  1. 完整、有源码证据支撑的 SOTA 差距与不成熟点分析（覆盖 Anthropic Claude Code Agent Teams、Anthropic Multi-Agent Research System、OpenAI Agents SDK、Magentic-One / LangGraph 等当前前沿多智能体架构）。
  2. `builtin/dynamic` 调度器与三层最小权限专家能力包（`dynamic-generalist` / `dynamic-builder` / `dynamic-verifier`）闭环完整，`check:expert-squad-topology`、`check:expert-squad-capabilities`、`check:expert-squad-types` 全部通过。
  3. 补齐动态成员契约（Member Charter）与团队花名册（Roster）透传、所有权路径声明（`owned_paths`）冲突检查、按成员粒度的模型路由（`model`）与步数预算（`max_steps`）、以及 `dispatch_agents.join_mode`（`"all"` 批汇聚 / `"any"` 流式增量唤醒）。
  4. 建成单一事实源的 Task 级团队协作底座（点对点/广播消息 + 共享团队任务板原子抢占与依赖追踪），通过统一轻量工具 `team_collab` 暴露给 Orchestrator 与动态专家，基于不可变 `protocol_event` 归约投影，无额外可变表、无隐藏消息、无影子状态。
  5. `describeTask`、`compileBoard`、`ConversationAgentSessionView` 与 Overlay UI（User Interface，用户界面）完整展示动态成员真实名称、职责、能力包徽章、共享任务板与成员间消息，并覆盖中英文国际化（i18n，Internationalization）。
  6. 聚焦正向测试全部通过、`typecheck` 与文档检查通过、启动真实开发模式并通过可见 GUI（Graphical User Interface，图形用户界面）人工视觉核验动态专家团展示效果，最终干净提交并推送当前分支。
- **硬约束**（来自 `AGENTS.md` 与 `specs/current/architecture/**`）：
  - 单一事实来源，禁止 fallback（后备路径）、旧协议兼容层、双读写、影子状态与 Host 端工作流状态机。
  - 所有消息必须是真实参与者可见事实，禁止合成隐藏消息或模型/界面双路消息。
  - 保留 SQLite 现有 `dispatch_lineage`、`worker_turn_descriptor`、`dispatchDecisionReceiptSQL` 触发器完整契约，不做破坏性表结构变更。
  - 保持 KV Cache（键值缓存）前缀静态稳定，易变团队状态进入 `describeTask` 增量投影。
  - 仅编写聚焦正向测试；禁止负向测试与任何 UI 自动化测试；UI 验收必须启动真实页面并可见 GUI 截图人工视觉复核。
  - 严格保留工作区已有的无关修改，不混入本次提交。
- **已读资料与全仓搜索结果**：
  - 架构权威：`specs/current/architecture/expert-squad-scheduling.md`、`specs/current/architecture/03-control.md`、`specs/current/architecture/task-control-plane.md`。
  - 动态专家团包：`expert-squads/builtin/dynamic/{expert-squad.jsonc,README.md,selector.md,agents/*,skills/method/SKILL.md}`、`packages/opencorvus/src/expert-squad/builtin/index.ts`。
  - 调度与执行引擎：`packages/opencorvus/src/engine/dispatch-collection-contract.ts`、`packages/opencorvus/src/orchestrator/dispatch-agents-tool.ts`、`packages/opencorvus/src/orchestrator/dispatch-agent-tool.ts`、`packages/opencorvus/src/orchestrator/tools.ts`、`packages/opencorvus/src/orchestrator/agent.ts`、`packages/opencorvus/src/orchestrator/delegated-worker-tool.ts`、`packages/opencorvus/src/orchestrator/build-tool.ts`、`packages/opencorvus/src/engine/dispatch-delivery-disposition.ts`、`packages/opencorvus/src/engine/dispatch-lineage*.ts`、`packages/opencorvus/src/engine/describe.ts`、`packages/opencorvus/src/engine/mailbox*.ts`、`packages/opencorvus/src/tool/send-mailbox-message.ts`、`packages/opencorvus/src/tool/delegate-agent.ts`、`packages/opencorvus/src/agent/runner.ts`、`packages/opencorvus/src/agent/tool-pool-*.ts`、`packages/opencorvus/src/storage/ddl.ts`。
  - UI 与视图投影：`packages/opencorvus/src/orchestrator/task-event.ts`、`packages/opencorvus/src/conversation/view.ts`、`packages/opencorvus/src/workbench/board.ts`、`packages/overlay/src/services/event-policy.ts`、`packages/overlay/src/store/conversation-agents.ts`、`packages/overlay/src/utils/subagent-presentation.ts`、`packages/overlay/src/components/{SubagentSessionIdentity,SubagentProgressGrid,SubagentConversationPanel,ConversationAgentRail}.tsx`。
  - 业界 SOTA 调研：Anthropic Claude Code Agent Teams（Team Lead + Teammates、共享任务板与原子抢占/依赖追踪、P2P Mailbox、`SendMessage`、Git Worktree 隔离）、Anthropic Multi-Agent Research System（Orchestrator-Worker 并行压缩、Effort Scaling 与步数/Token 预算控制、独立 Citation/Verification 角色、异构模型路由）、OpenAI Agents SDK / Magentic-One / LangGraph 最佳实践。

---

## 一、现状深度诊断：相比 SOTA 的核心差距与不成熟点

### 1. [P0 严重缺陷] 调度器能力面残缺，核心控制闭环断裂

- **可观察现象**：`expert-squads/builtin/dynamic/expert-squad.jsonc` 中 `scheduler.capability_refs` **未引用 `orchestrator-base`**，仅声明了 `scheduler-transport` 与 5 个独立工具（`dispatch_agents`、`manage_task`、`read_agent_message`、`read_task_message`、`skill`），加上隐式 `capability_search` 共 11 个工具（`dynamic-package.test.ts#L139-L151` 验证了此事实）。
- **直接触发与根因**：
  1. **Worker 协调闭环物理断裂**：`dynamic-generalist` 与 `dynamic-builder` 均授予了 `request_orchestrator_decision`，`orchestrator-core.txt` 也明确指示调度器调用 `respond_agent_coordination` 决策，但 `builtin/dynamic` 的调度器**根本没有 `respond_agent_coordination`**——一旦动态成员上报告警或阻塞，调度器无法合法回复。
  2. **缺少主动监督与纠偏能力**：缺失 `cancel_subagent`（无法中止跑偏、失控或竞争假设中落败的子成员）、缺失 `question`（无法在需要外部凭据或不可逆审批时询问操作者）、缺失 `wait`（无法等待异步外部事件）、缺失 `scheduler_message`（在 Mission 中无法与父 Mission 或兄弟 Task 双向协作）、缺失 `memory`（无法读写项目记忆）、缺失 `read_context`、`continuous-goal` 工具与 `evolve_expert_squad_from_feedback`。
  3. **Team Lead 盲目拆解（零工作区直觉）**：调度器没有任何只读检视工具（`read`/`glob`/`search_code`/`list`）。哪怕只是在组队前摸清目录结构或回答一个简单只读问题，调度器也被迫冷启动一整个 `dynamic-generalist` 子会话，显著增加首轮延迟与 Token 税。

### 2. [P0 严重缺陷] 动态成员契约与身份在派发瞬间被丢弃

- **可观察现象**：Orchestrator 在 `dispatch_agents` 中精心填写了 `team[i] = { name, target, responsibility, boundary, expected_result, depends_on }`，但在 `packages/opencorvus/src/orchestrator/dispatch-agents-tool.ts#L166-L219` 中，仅把 `{ index, count, writeCount }` 传给了下层执行器，**整个 `team[i]` 契约被彻底丢弃**。
- **级联后果**：
  1. **Worker 不知道自己是谁、边界在哪、队友是谁**：除非 Orchestrator 手工把 `team[i]` 及所有并行队友的边界重复粘贴进 `dispatches[i].dispatch.turn.input.instruction`（且 `dynamic-builder` 的 `request` 甚至是可选字段），Worker 完全不知道自己的任务内成员名、禁区与并行兄弟分工。
  2. **Orchestrator 次轮唤醒即失忆**：`describeTask`（`packages/opencorvus/src/engine/describe.ts#L844-L863`）只渲染 `target=dynamic-generalist` 与不透明 `ses_xxx`，完全不显示 `member_name`、`responsibility`、`boundary`、`owned_paths` 与 `depends_on`。当并行跑 3~6 个 `dynamic-generalist` 时，Orchestrator 必须回翻历史 Tool 参数才能分辨谁是谁。
  3. **Overlay UI 呈现一排难以辨认的 `dynamic-generalist · 9f2a`**：`SubagentSessionIdentity`（`packages/overlay/src/utils/subagent-presentation.ts#L123-L137`）只能展示底座能力 ID + 随机哈希后缀，用户完全看不出哪张卡片是“鉴权审计专家”还是“接口重构专家”。

### 3. [P0 严重缺陷] 缺乏真正的成员间（P2P）通信与共享任务板

- **对比 SOTA**：Claude Code Agent Teams 的核心跃迁在于超越“星型父子汇报”，提供 **P2P Mailbox（`SendMessage`）+ 共享任务板（Shared Task List with Lock-and-Claim & Dependencies）**，使并行成员可以直接同步接口契约、交换发现、避免重复劳动，并自主认领就绪子任务。
- **OpenCorvus 现状**：
  - `send_mailbox_message` 固定写入 `target: "orchestrator"`（`packages/opencorvus/src/engine/mailbox.ts#L405`），且 Worker **没有任何读取消息的工具**。
  - 讽刺的是，`dynamic-generalist/system.md` 和 `dynamic-builder/system.md` 均写着“Communicate only concise coordination facts when another member needs them”，但运行时根本没有给 Worker 提供任何 peer-to-peer 通信原语。
  - `manage_task` 面向的是固定研发流的重量级 `engine_goal`（Delivery Slice 契约修订），动态 Worker 既不能查看也不能原子认领/推进轻量级团队工作项。

### 4. [P0 严重缺陷] 能力包只有两档且存在明显短板，缺少独立可执行验证者

- **现状**：`builtin/dynamic` 仅有 `dynamic-generalist`（纯静态文本/网页只读）与 `dynamic-builder`（全权限构建修改）。
- **核心短板**：
  1. **`dynamic-generalist` 缺乏关键分析能力**：没有 `list`、没有 LSP 语义导航 `code_intel`、没有 `vision_inspect`、没有 `memory`、没有 `todo`。
  2. **缺乏“独立可执行验证/测试/计算专家”（`dynamic-verifier`）**：`dynamic-generalist` 不能执行任何命令、脚本或浏览器观测；因此在动态团队中，想要独立跑测试、类型检查、Python 验算、实时浏览器 DOM/视觉检查或事实核验，Orchestrator 被迫派发拥有全量写权限的 `dynamic-builder`！这既违背生产者/独立验证者权限隔离原则，又会触发不必要的 Git Worktree 隔离和 `BuildAgent` 观测开销。
  3. **`dynamic-builder` 缺失视觉自检与文档交付工具**：虽然声明了 `product_pillars: ["code", "work"]` 并授予了 `browser_*`，却未授予 `vision_inspect` 与 `work_artifact_inspect/validate/deliver`（`WORK_ARTIFACT_TOOL_IDS` 在 `tool-pool-data.ts#L139` 已对 `build` 可投影）。

### 5. [P1 关键能力缺失] 缺少按成员粒度的模型路由与 Effort/步数预算控制

- **对比 SOTA**：Anthropic Multi-Agent Research System 与 OpenCorvus 自身的 `delegate_agent` 工具（`packages/opencorvus/src/tool/delegate-agent.ts#L91`）均支持按子任务动态指定 `model` 与严格控制 effort/step 预算，避免简单检索消耗昂贵前沿推理模型或陷入失控循环。
- **OpenCorvus 动态专家团现状**：`dispatch_agents` 不支持按成员覆写 `model`（同一 Task 下所有 `dynamic-generalist` 被钉死在同一个模型上），也不支持按成员配置 `max_steps` 步数上限。

### 6. [P1 调度瓶颈] 刚性全量栅栏汇聚（All-or-Nothing Barrier），无法流式流水线与竞争假设早停

- **源码证据**：`packages/opencorvus/src/engine/dispatch-delivery-disposition.ts#L334-L380` 强制要求同一次 `dispatch_agents` 的所有成员全部 settle 才唤醒 Orchestrator。
- **问题**：当波次中包含快慢异构任务（如 10 秒接口定义 + 5 分钟压测）或竞争假设排错（3 个专家并行排查 3 种根因，谁先命中即可终止其余 2 个）或早失败重规划时，Orchestrator 被死锁在最慢成员上，无法流水线推进下游就绪任务，也无法提前止损。

### 7. [P1 可观测性不足] UI 缺乏动态团队成员标识、共享任务板与成员协作流可视化

- **源码证据**：`packages/opencorvus/src/workbench/board.ts`、`packages/opencorvus/src/conversation/view.ts` 与 `packages/overlay/src/components/{SubagentSessionIdentity,SubagentProgressGrid,SubagentConversationPanel}.tsx` 完全未消费 `dispatch_agents.team` 元数据，也没有团队任务板和成员间协作消息面板。

---

## 二、完整成熟重构方案设计（Dynamic Expert Team v2）

### 架构设计原则

1. **单一事实源，零影子状态**：
   - `dispatch_agents` 成员契约的唯一持久化真相仍为不可变 `ToolPartRequestTable.data.input`（通过 `dispatch_lineage.tool_part_id + collection_member_index` 精确定位），并在创建子 Session 时将规范 `dynamicMember` 元数据写入 `session.metadata` 供快速读取投影，不修改 `dispatch_lineage` SQLite 触发器白名单。
   - 团队协作消息与共享任务板统一落盘为 Task 聚合上的不可变 `protocol_event`（`task.team.message`、`task.team.board.event`），所有视图均由纯归约器 `reduceTeamBoard` / `listTaskTeamMessages` 推导，不新增可变数据库表，无需破坏性 DB 迁移。
2. **不教模型走流程，不引入 Host 状态机**：
   - 共享任务板的 `claim_item` 只做并发互斥与显式前置依赖数据完整性校验，不自动派发或推动流程；Orchestrator LLM 仍是唯一调度决策者。
   - `join_mode` 由 Orchestrator 按任务拓扑显式声明（`"all"` 批汇聚默认；`"any"` 流式增量唤醒复用既有单派发唤醒通道）。
3. **KV Cache 与工具预算友好**：
   - 团队协作合并为单一紧凑工具 `team_collab`（6 个明确动作），避免工具定义膨胀；易变团队状态仅进入 `describeTask` 增量投影，保持 `system[0..1]` 静态缓存前缀稳定。

### 七大重构模块与影响面清单

#### 模块 1：`builtin/dynamic` 三层最小权限能力体系与提示词/方法论升级
- 修改：`expert-squads/builtin/dynamic/expert-squad.jsonc`、`README.md`、`selector.md`、`agents/orchestrator/system.md`、`agents/dynamic-generalist/system.md`、`agents/dynamic-builder/system.md`、`skills/method/SKILL.md`
- 新增：`expert-squads/builtin/dynamic/agents/dynamic-verifier/system.md`
- 同步嵌入：`packages/opencorvus/src/expert-squad/builtin/index.ts`、`packages/overlay/src/generated/expert-squad-descriptions.ts`
- 具体能力配置：
  - **Scheduler（Team Lead）**：`orchestrator-base` + `scheduler-transport` + `dynamic/shared/method` + `read`、`glob`、`search_code`、`list`、`todo` + `team_collab`。恢复完整协调/取消/提问/等待/记忆/Mission 通信，同时赋予轻量只读分诊与交付抽检能力，保留代码修改交给 `dynamic-builder`。
  - **`dynamic-generalist`**（`delegated-worker`，纯只读调研/规划/代码分析/视觉审查/综合）：`read`、`glob`、`search_code`、`list`、`code_intel`、`webfetch`、`websearch`、`external_code_search`、`vision_inspect`、`memory`、`todo`、`skill`、`capability_search`、`request_orchestrator_decision`、`send_mailbox_message`、`team_collab` + `worker-transport`。
  - **`dynamic-builder`**（`build`，实现/交付/Worktree 隔离生产）：`build-base` + `browser_session/observe/act/eval` + `vision_inspect` + `work_artifact_inspect/validate/deliver` + `team_collab` + `dynamic/shared/method` + `worker-transport`。
  - **`dynamic-verifier`**（`delegated-worker`，独立可执行验证/测试/计算/实时浏览器与视觉审查，**无任何编辑写文件工具**）：`read`、`glob`、`search_code`、`list`、`code_intel`、`bash`、`process`、`run_script`、`browser_preview`、`browser_session/observe/act/eval`、`vision_inspect`、`webfetch`、`websearch`、`external_code_search`、`memory`、`todo`、`skill`、`capability_search`、`request_orchestrator_decision`、`send_mailbox_message`、`team_collab` + `worker-transport`。

#### 模块 2：不可变事件溯源团队协作底座与 `team_collab` 工具
- 新增：`packages/opencorvus/src/engine/team-collaboration-event.ts`、`packages/opencorvus/src/engine/team-collaboration.ts`、`packages/opencorvus/src/tool/team-collab.ts`
- 注册：`packages/opencorvus/src/engine/model.ts`（`Event.TeamMessage`、`Event.TeamBoardEvent`）、`packages/opencorvus/src/protocol/store.ts`（事件载荷投影）、`packages/opencorvus/src/tool/tool-id-catalog.ts`、`packages/opencorvus/src/tool/tool-manifest.ts`、`packages/opencorvus/src/tool/global-tools.ts`、`packages/opencorvus/src/tool/control-plane-tool-composition.ts`、`packages/opencorvus/src/agent/tool-pool-data.ts`（加入 `ORCHESTRATOR_SCHEDULER_PROJECTABLE_TOOL_IDS` 与 `WORKER_COMMUNICATION_TOOL_IDS` / `delegatedWorkerGlobal` / `taskBuildGlobal`）、`packages/opencorvus/src/orchestrator/tools.ts`（允许 Orchestrator 调用 `team_collab`）。
- 契约：
  - `send_message`：支持 `to: "all" | "orchestrator"` 或 `to_member` / `to_session_id`，`kind: "finding" | "contract" | "question" | "handoff" | "warning" | "reply"`，支持 `reply_to` 与 `evidence_locators`，按 `correlationID` 幂等落盘。
  - `read_messages`：支持 `scope: "mine" | "all"`、`after_id`、`kind`、`limit`。
  - `roster`：返回当前 Task 的实时动态团队花名册（成员名、目标能力包、Session ID、最新运行态、职责、边界、`owned_paths`、`depends_on`）+ 归约后的共享任务板快照 + 最近团队消息。
  - `create_item`：批量创建共享任务板条目（标题、说明、前置依赖 `depends_on`、声明所有权路径 `owned_paths`、可选指派 `assignee`、优先级）。
  - `claim_item`：在 `Database.immediateTransaction` 内原子校验前置依赖全部 `completed` 且条目未被人认领后提交认领事件，冲突返回确定性类型化错误。
  - `update_item`：由认领者或 Orchestrator 更新状态（`in_progress | blocked | completed | cancelled`）、备注与已校验 `evidence_locators`。

#### 模块 3：动态成员契约、团队花名册透传、所有权检查、模型/步数路由与 `join_mode`
- 修改：`packages/opencorvus/src/engine/dispatch-collection-contract.ts`、`packages/opencorvus/src/orchestrator/tool-execution-context.ts`、`packages/opencorvus/src/orchestrator/dispatch-agents-tool.ts`、`packages/opencorvus/src/orchestrator/dispatch-agent-tool.ts`、`packages/opencorvus/src/orchestrator/dispatch-adapter-execution-context.ts`、`packages/opencorvus/src/orchestrator/tools.ts`、`packages/opencorvus/src/orchestrator/delegated-worker-tool.ts`、`packages/opencorvus/src/orchestrator/build-tool.ts`、`packages/opencorvus/src/delegated-worker/agent.ts`、`packages/opencorvus/src/build/agent.ts`、`packages/opencorvus/src/agent/runner.ts`、`packages/opencorvus/src/engine/dispatch-delivery-disposition.ts`、`packages/opencorvus/src/orchestrator/agent.ts`。
- 关键机制：
  1. `DispatchCollectionTeamMemberSchema` 新增可选 `owned_paths`（路径数组）、`model`（`providerID/modelID` 校验）、`max_steps`（`1..200` 整数）；校验 `depends_on` 不可自引用。
  2. `createDispatchAgentsInputSchema` 新增可选 `join_mode: z.enum(["all", "any"]).optional()`（默认 `"all"`）；`dispatch-delivery-disposition.ts` 读取外层 `join_mode`，`"any"` 时返回 `{ kind: "direct" }` 复用单派发实时唤醒。
  3. 计算同波次可写成员间的 `owned_paths` 重叠诊断（`ownership_overlaps`），写入 `dispatch_agents` 结果元数据并在 Worker Charter 中显式警示。
  4. `runAgentSession` 支持 `teamCharter`（成员契约 + 同波次队友花名册）与 `maxSteps`：
     - 新建子 Session 时将 `dynamicMember` 写入 `session.metadata`；
     - 在首轮可见用户消息中追加结构化 `## Team Charter & Active Roster`（含个人边界、队友边界、`team_collab` 使用提示）；
     - 续跑（`continuation`）时自动投影该成员未读/最新定向 P2P 团队消息摘要（与 `selectedDispatchReportPrompt` 同机制，完全可见）；
     - 应用 `model` 覆写与 `maxSteps` 上限收敛（`Math.min(configured, maxSteps)`），绝不静默回退无效模型。

#### 模块 4：Orchestrator `describeTask` 与 Board / Conversation API 投影
- 修改：`packages/opencorvus/src/engine/describe.ts`、`packages/opencorvus/src/orchestrator/task-event.ts`、`packages/opencorvus/src/conversation/view.ts`、`packages/opencorvus/src/workbench/board.ts`、`packages/opencorvus/src/server/routes/orchestrator.ts`。
- `describeTask`：
  - `dispatch_execution.dispatches[]` 附带 `member_name`、`responsibility`、`boundary`、`owned_paths`、`depends_on`、`join_mode`（源自不可变 `ToolPartRequestTable`）。
  - 新增 `team_board` 与 `recent_team_messages` 投影及 Markdown 渲染，使 Orchestrator 每次唤醒都能看清全局团队状态与成员间协作事实。
- `ConversationAgentSessionLedgerRow` / `ConversationSessionView`：透出 `memberName`、`memberResponsibility`、`memberBoundary`、`memberOwnedPaths`。
- `compileBoard`：新增 `team` 投影（`members`、`board`、`messages`），并同步公开 `GET /task/:id/team` 只读端点（若需保持 OpenAPI/route 校验同步，确认运行 `api:routes-check` / `docs:check`）。

#### 模块 5：Overlay UI 动态团队原生体验与全量国际化
- 修改：`packages/overlay/src/services/event-policy.ts`（注册 `task.team.message`、`task.team.board.event` 触发 Board 刷新）、`packages/overlay/src/utils/agent-activity.ts`、`packages/overlay/src/store/conversation-agents.ts`、`packages/overlay/src/utils/subagent-presentation.ts`、`packages/overlay/src/utils/tool.ts`、`packages/overlay/src/components/SubagentSessionIdentity.tsx`、`packages/overlay/src/components/SubagentProgressGrid.tsx`、`packages/overlay/src/components/SubagentConversationPanel.tsx`、`packages/overlay/src/i18n/zh-CN.json`、`packages/overlay/src/i18n/en-US.json`、相关样式文件。
- 体验升级：
  - `SubagentSessionIdentity` 优先显示真实动态成员名（如 `orion-reader`），辅以紧凑能力徽章（如 `dynamic-generalist`），同名时再用 session 后缀消歧。
  - `SubagentProgressGrid` / `SubagentConversationPanel` 支持查看 Task 级 **团队协作视图**（共享任务板状态/认领者/依赖关系 + 成员间实时消息流），无团队数据时零占位干扰。
  - `team_collab` 工具调用在对话过程披露中呈现清晰本地化动作与目标摘要。

#### 模块 6：架构文档同步与正向验证闭环
- 同步更新 `specs/current/architecture/expert-squad-scheduling.md`、`specs/README.md`、`specs/records/2026-12/README.md`。
- 更新与新增聚焦正向测试：
  - `packages/opencorvus/test/expert-squad/dynamic-package.test.ts`（三层能力包、Scheduler 完整控制面、成员契约/花名册透传、模型/步数路由、`join_mode: "any"` vs `"all"`、路径重叠检测）；
  - `packages/opencorvus/test/expert-squad/team-collaboration.test.ts`（P2P/广播消息幂等落盘与定向读取、共享任务板创建/原子抢占冲突/依赖满足后解锁/更新、`describeTask` 与 `compileBoard` 投影、动态成员名跨重启还原）。
- 全量相关校验：`check:expert-squad-topology`、`check:expert-squad-capabilities`、`check:expert-squad-types`、`check:architecture-index`、`check:database-migrations`、`api:routes-check`、`docs:check`、`typecheck`、相关 `bun test`。
- 真实 UI 视觉验收：启动独立隔离目录的开发模式服务端（保留用户生产数据隔离），通过 Node.js + 可见 GUI Playwright 实际打开 `http://localhost:<port>/ui` 并加载包含动态专家团、共享任务板与 P2P 协作消息的真实 Task，截图人工逐项复核中英文显示、布局层级、卡片名称与团队协作视图。
