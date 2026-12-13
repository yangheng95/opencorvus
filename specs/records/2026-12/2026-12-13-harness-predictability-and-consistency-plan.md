# Harness 可预测性与一致性四阶段重构方案（子代理隔离与成果保全、能力授权与实时技能目录、角色提示词解耦与按能力装配、可继承运行档案与三轴策略拆解）

- **日期**：2026-12-13
- **状态**：已完成全四阶段实施与端到端验收（本地流式 Provider + 真实 Git 工作树 + 可见 GUI 中英文截图复核）
- **调查基线**：`main` 分支 `b194591b6`
- **关联架构与历史规格**：
  - [03 — 控制面与消息路由](../../current/architecture/03-control.md)
  - [04 — 扩展入口](../../current/architecture/04-extensions.md)
  - [05 — 统一配置](../../current/architecture/05-config.md)
  - [06 — LLM Provider 适配层](../../current/architecture/06-provider.md)
  - [17 — Code 与 Work Agent 平台](../../current/architecture/17-code-work-agent-platform.md)
  - [Routine and on-demand capability runtime](../../current/architecture/capability-search-runtime.md)
  - [Security and Permission Boundaries](../../current/architecture/security-permission.md)
  - [Task runtime directory architecture](../../current/architecture/task-runtime-directory.md)
  - [Harness 运行时上下文真实化按优先级推进方案](2026-12-13-harness-runtime-context-truthfulness.md)
  - [SOTA Harness 第四阶段按优先级推进方案](2026-12-13-sota-wave4-streaming-reads-profiles-calendar-overhaul.md)

---

## 0. Recall

### 0.1 用户原始要求

基于对照 DeepSeek Harness、OpenAI Codex 官方架构与当前 OpenCorvus 代码的实测调查（基线 `b194591b6`），设计完整解决方案，系统性消除「用户配置的能力、模型理解的能力、运行时实际执行的能力」三者之间的不一致，覆盖全部 8 项问题并按 4 个阶段推进：

1. **P0-1**：继承父会话上下文（`fork_context: true`）与工作目录隔离（`isolation: "worktree"`）冲突，子代理误操作父目录。
2. **P0-2**：`delegate_agent(action="cancel")` 及中止路径包含强制删除工作树与工作成果的语义，且遗漏分离 HEAD（当前 Git 提交位置）上的已提交成果，Harness 协议入口行为不一致。
3. **P0-3**：默认配置下修改单个 Skill（技能），会导致其他自动授权技能和全部 MCP（Model Context Protocol，模型上下文协议）服务授权一起失效且重开无法恢复；设置界面不反映真实生效授权。
4. **P0-4**：为保 KV Cache（键值缓存）冻结 `<available_skills>` 且仅计算新增技能，忽略禁用/移除/描述更新/清空，导致模型按过时提示调用已被拒绝的技能。
5. **P1-5**：`cli-minimal` 仅向模型下发 7 个工具，系统提示词（22,724 字符）仍指导模型调用 `websearch`、`capability_search`、`delegate_agent`、`todo` 等不存在的工具。
6. **P1-6**：组合式 `RuntimeProfile`（运行档案）能否精简取决于硬编码档案名称 `runtimeProfileID === "cli-minimal"`，继承并改名（如 `review-minimal`）后工具数从 7 暴增至 17。
7. **P1-7**：Chat 与 Work 静态拼接完整 `PROMPT_SYSTEM + PROMPT_CODING`，Work（36,756 字符）同时被告知自己是 Coding 编程助手与知识工作 Agent。
8. **P1-8**：`permission_mode: "full_access"` 同时耦合审批提示、OS（Operating System，操作系统）沙箱出站网络和 Chat/Work 能力自动授权三个独立维度；`security_preset: "auto"` 映射为 `ask` + `workspace-write`，与 Codex `Auto` 语义不一致。

建议实施顺序：**阶段 1 执行安全（P0-1、P0-2） → 阶段 2 能力一致性（P0-3、P0-4） → 阶段 3 提示词瘦身（P1-5、P1-7） → 阶段 4 运行配置收敛（P1-6、P1-8）**。

### 0.2 验收指标

- **执行安全（Phase 1）**：
  - `fork_context: true` + `isolation: "worktree"` 创建的子会话持久化 `session.directory === worktreeDir`，首轮、`resume`、重启恢复与取消均严格绑定该目录，真实 `read`/`write`/`bash` 均作用于隔离目录而非父目录。
  - `cancel`、`resume`、`discard` 三动词语义彻底分离：`cancel` 仅停执行且绝不删除工作树；`resume` 严格在原工作树恢复（已丢弃或缺失时显式失败，绝不回落父目录）；`discard` 为唯一显式回收入口并归类为 `destructive` 权限；分离 HEAD 提交与未跟踪文件变更均被完整识别；`delegate_agent` 与 `HarnessOp`（`SessionHarnessDriver`）共享唯一实现。
- **能力一致性（Phase 2）**：
  - 修改单个 Skill 仅变更该 Skill 的授权状态，不影响其他 Skill 与任何 MCP 服务；关闭后再开启可精确恢复原状；`GET /{chat,work}/capability`、设置 UI（User Interface，用户界面）、`resolveSkillSurface` 与 `harnessGrants` 共享同一解析函数，展示真实生效集合与每项来源。
  - 技能新增、禁用、移除、重启用、描述变更及全部清空时，保持 `system[0]` 稳定前缀不变，并在活跃历史尾部持久化一条可见的只追加完整替换目录（`<available_skills_update>`）；未变更步零写入、100% 保持 KV Cache 前缀命中；后续步模型不再收到过期技能列表。
- **提示词瘦身（Phase 3）**：
  - `coding`、`chat`、`work`、`mission`、`control` 各自拥有互斥且唯一的身份定义；Work 系统提示词零 Coding 身份与软件工程默认声明。
  - 工具行为指导由当前轮次同一次能力解析（Phase A 永久工具 + 可发现延迟工具）按需组合；`cli-minimal`（7 工具）系统提示词中不存在任何对未声明工具（`websearch`/`webfetch`/`capability_search`/`delegate_agent`/`todo`/`code_intel`）的调用指令；不因动态 `capability_search` 激活破坏 `system[0]` 缓存前缀。
- **运行配置收敛（Phase 4）**：
  - 全仓零 `runtimeProfileID === "cli-minimal"` 名称特判；任意通过 `composeRuntimeProfile({ base: "cli-minimal", id: "..." })` 派生的自定义档案严格继承 7 工具策略。
  - 能力（Capability）、审批（Permission）、沙箱（Sandbox）三轴彻底正交：`permission_mode` 不再影响沙箱出站网络或 Skill/MCP 自动授权；`security_preset` 仅作为组合预设展开到审批与沙箱层，显式字段覆盖预设；`security_preset: "auto"` 提供诚实的工作区自治（在 Windows 无内核 Shell 隔离时诚实保留 Shell 审批）。

### 0.3 硬约束（摘自 `AGENTS.md` 与当前架构）

- **单一事实来源与无兼容层**：每项能力只保留一个当前实现与事实来源；禁止 fallback（后备路径）、旧协议双读写、影子状态和平行配置；替换落地时同步删除旧路径。
- **消息真实性与可见性**：运行时上下文更新必须由真实参与者产生并持久化为可见历史（复用既有 `TextPart { kind: "context", source: "system" }` 原语），禁止隐藏消息、伪消息与模型/界面双路消息。
- **数据保留与版本化迁移**：持久配置或数据格式演进（如 `primary_assistant_capabilities` 旧数组结构迁移）必须在 canonical-file owner 内提供幂等、保留用户数据的自动迁移；SQLite（结构化查询语言轻量数据库）现有 `permission_ledger` / `permission_policy` / `session` 历史行零丢失、零破坏。
- **模块单向拓扑红线**：`src/runtime/{agent-loop,turn-budget,subagent-runtime,extension-host,tool-pipeline,harness-protocol}.ts` 严禁导入 `orchestrator/`、`engine/`、`mission/`、`expert-squad/`、`scheduler/`、`protocol/`、`agent/`，由 `bun run check:module-topology` 机械守卫。
- **测试与 UI 验收规范**：仅编写聚焦的正向契约测试，禁止以「不发生/不存在/不包含」为核心断言的负向测试；UI 改动禁止新增或运行 UI 自动化测试，必须通过真实隔离开发模式页面交互与人工可见截图复核，并接入完整中英文国际化（i18n）。
- **Git 安全**：保留工作区既有无关改动，每个实施批次仅提交本任务范围文件。

### 0.4 外部权威榜样（已核对官方文档）

| 榜样 | 可核对事实 | 对应本方案 |
|---|---|---|
| OpenAI Codex [Git Worktrees & Handoff](https://learn.chatgpt.com/docs/environments/git-worktrees) | 会话与工作树绑定具有持久归属；工作位置迁移（Handoff）与工作树生命周期显式可控，不会在暂停/中止时悄悄销毁成果。 | Phase 1（P0-1、P0-2） |
| DeepSeek Harness [Skills Subsystem](https://deepseek-harness.github.io/deepseek-harness/en/reference/subsystems/skills) | 后续模型步将当前技能目录与历史可见目录比对，变更时追加持久化替换记录（含全部移除时的空目录声明），同时保持前缀稳定。 | Phase 2（P0-4） |
| DeepSeek Harness [Tools & System Prompt Assembly](https://deepseek-harness.github.io/deepseek-harness/en/reference/subsystems/system-prompt) | `system-prompt/assemble` 以同一次作用域工具解析结果（`ToolProviderResult`）驱动提示词段落组合，仅渲染当前作用域可用工具的行为指导，并支持按角色/插件替换段落。 | Phase 3（P1-5、P1-7） |
| OpenAI Codex [Agent Approvals & Security](https://developers.openai.com/codex/agent-approvals-security/) | 将 `sandbox_mode`（`read-only` / `workspace-write` / `danger-full-access`，网络默认关闭）与 `approval_policy`（`on-request` / `never` / `granular`）彻底分离；`Auto` 预设映射 `workspace-write` + `on-request`（工作区内常规操作自动放行，越界/网络/高风险请求审批）。 | Phase 4（P1-8） |

### 0.5 已读仓库资料

- 规则与架构：`AGENTS.md`、`package.json`、`specs/README.md`、`specs/records/2026-12/README.md`、`specs/current/architecture/{03-control,04-extensions,05-config,06-provider,17-code-work-agent-platform,capability-search-runtime,security-permission,task-runtime-directory}.md`、`specs/records/2026-12/2026-12-13-harness-runtime-context-truthfulness.md`。
- 核心源码：
  - Phase 1：`src/tool/delegate-agent.ts`、`src/runtime/subagent-runtime.ts`、`src/session/harness-driver.ts`、`src/runtime/harness-protocol.ts`、`src/session/index.ts`、`src/session/prompt/{run,parts,index}.ts`、`src/session/rewind.ts`、`src/tool/panel.ts`、`src/project/project.ts`、`src/permission/invocation.ts`。
  - Phase 2：`src/conversation/capability.ts`、`src/server/routes/conversation-capability.ts`、`src/session/system.ts`、`src/session/runtime-context.ts`、`src/session/loop.ts`、`src/tool/skill.ts`、`packages/transport-protocol/src/index.ts`、`packages/overlay/src/components/settings/ConversationCapabilityPanel.tsx`、`packages/overlay/src/components/CardParts.tsx`。
  - Phase 3：`src/session/prompt/system.txt`、`src/agent/prompt/coding.txt`、`src/work/harness.ts`、`src/agent/primary-assistant-registry.ts`、`src/agent/native-agent-materializer.ts`、`src/session/prompt-assembler.ts`、`src/config/prompt-catalog.ts`、`src/capability/recovery-guidance.ts`、`src/prompt/fragments/{interactive-artifact-guidance,task-request-scope,verification-discipline}.ts`。
  - Phase 4：`src/capability/routine-tools.ts`、`src/runtime/extension-host.ts`、`src/agent/role-contract.ts`、`src/agent/profile.ts`、`src/tool/surface-resolver.ts`、`src/project/bootstrap.ts`、`src/config/{config,effective}.ts`、`src/sandbox/index.ts`、`src/permission/{authority,types,permission.sql}.ts`、`src/tool/{bash,external-directory}.ts`、`src/cli/cmd/sandbox.ts`、`packages/overlay/src/services/permission-mode.ts`、`packages/opencorvus/script/check/module-topology.ts`。
- 代表性测试：`test/capability/full-access-auto-grant.test.ts`、`test/prompt/system-and-routine-prompt-contract.test.ts`、`test/sota-wave4-streaming-reads-profiles-calendar.test.ts`。

### 0.6 全仓搜索结果摘要

- **`Session.fork` 生产调用点（共 5 处）**：`src/runtime/subagent-runtime.ts:582`、`src/session/harness-driver.ts:241`、`src/session/rewind.ts:153`、`src/tool/panel.ts:2074`、`src/server/routes/session.ts:1721`（HTTP 路由）。
- **`settleSubagentWorktree` 调用点（共 5 处，全部在 `src/tool/delegate-agent.ts`）**：`:527`（`wait`，`forceCleanup: snap.status === "aborted"`）、`:581`（`cancel`，`forceCleanup: true`）、`:705`（同步 `resume` 完成）、`:886`（同步 `spawn` 异常捕获，`forceCleanup: ctx.abort.aborted`）、`:893`（同步 `spawn` 完成）。`SessionHarnessDriver` 完全缺失 worktree 语义。
- **`ConversationCapability` 与 `primary_assistant_capabilities` 消费点**：`src/conversation/capability.ts`、`src/config/{config,candidate-validation}.ts`、`src/server/routes/{conversation-capability,config,mcp,app}.ts`、`src/tool/{surface-resolver,capability-runtime-catalog}.ts`、`packages/sdk/js/src/gen/types.gen.ts`、`packages/overlay/src/{components/settings/ConversationCapabilityPanel.tsx,services/conversation-capability.ts,main.tsx}`。
- **`runtime_context` / `skills_delta` 消费点**：`packages/transport-protocol/src/index.ts:1367`、`src/session/{runtime-context,index,loop,system}.ts`、`packages/overlay/src/{components/CardParts.tsx,i18n/{en-US,zh-CN}.json}`。
- **`runtimeProfileID` / `"cli-minimal"` 行为判断点**：`src/capability/routine-tools.ts:58`、`src/tool/surface-resolver.ts:1234`、`src/session/loop.ts:1070-1086`、`src/index.ts:62-64`（CLI `--profile` 硬编码 `choices`）。
- **`permission_mode` 与 `security_preset` 跨维度耦合点**：
  - `src/conversation/capability.ts:117-119`（耦合 Skill/MCP 自动授权）
  - `src/sandbox/index.ts:593-603`（耦合沙箱默认出站网络）
  - `src/tool/bash.ts:483-489`、`src/tool/external-directory.ts:90-94`、`src/permission/authority.ts:933-937`（均向 `Sandbox.resolvePolicy` 透传 `permissionMode`）
  - `src/config/config.ts:224-261`（`resolveSecurityPreset` 与 `applySecurityPresetOverlay`）
  - `packages/overlay/src/{services/permission-mode.ts,components/ComposerPermissionControl.tsx}`。
- **`PROMPT_SYSTEM` / `PROMPT_CODING` / `WORK_RUNTIME_PROMPT` 消费点**：`src/agent/primary-assistant-registry.ts`、`src/work/harness.ts`、`src/session/system.ts`、`src/config/prompt-catalog.ts`、`src/session/prompt-assembler.ts`。

---

## 1. 总体架构原则与四阶段路线图

本轮改造将系统核心不变量从「以缓存冻结/名称捷径/粗粒度开关为优先」收敛为「**语义正确性优先、单源解析、正交维度、可恢复执行**」：

| 维度 | 当前矛盾 | 目标不变量 |
|---|---|---|
| 子代理执行目录 | `fork_context` 落入 `Instance.directory`，`resume` 在工作树缺失时静默回退父目录 | 历史继承、工作目录、模型、权限四维独立；创建/分叉时一次性原子绑定 `session.directory`，后续每步/恢复/取消唯一服从该目录 |
| 子代理工作树生命周期 | `cancel` / `wait(aborted)` / `spawn(aborted)` 强制删树；忽略分离 HEAD 提交 | `cancel`（仅停执行保成果）、`resume`（原环境续跑）、`discard`（显式破坏性回收）严格分离，全入口共享单源 |
| 会话能力授权 | `update` 写入全量双列表破坏自动授权；`settings` 与运行时脱节 | 能力策略独立于 `permission_mode`；Skill 与 MCP 各自持有 `policy(auto\|explicit)` + `enabled`/`disabled`；设置与运行时共用单一解析器 |
| 会话技能目录 | 冻结 `system[0]` 且仅计算新增技能，忽略移除/禁用/描述更新 | 保持 `system[0]` 稳定前缀，任意目录变化（含移除与清空）追加持久化完整替换记录 `<available_skills_update>` |
| 角色与工具提示词 | `System + Coding` 静态拼接给 Chat/Work；无视实际工具集 | 三层可组合装配：`Universal Core` + 互斥 `Role Identity` + 基于同一次能力解析的 `Capability-Bound Guidance` |
| 运行档案与安全策略 | 硬编码 `cli-minimal` 名称；`permission_mode` 牵动三轴 | `RuntimeProfile.toolSurface` 声明式可继承；Capability / Permission / Sandbox 三轴正交，`security_preset` 仅展开审批与沙箱默认值 |

```mermaid
flowchart LR
  P1["Phase 1 · 执行安全<br/>P0-1 目录隔离 + P0-2 Cancel/Resume/Discard"] --> P2["Phase 2 · 能力一致性<br/>P0-3 独立能力配置 + P0-4 实时技能目录"]
  P2 --> P3["Phase 3 · 提示词瘦身<br/>P1-5 按能力装配指导 + P1-7 角色身份拆分"]
  P3 --> P4["Phase 4 · 运行配置收敛<br/>P1-6 声明式 toolSurface + P1-8 三轴策略拆解"]
```

> **阶段耦合说明**：Phase 2（P0-3）中将 Skill/MCP 自动授权策略从 `permission_mode === "full_access"` 解耦，是 Phase 4（P1-8）三轴分离的前置落点；Phase 3（P1-5）中按解析结果组装工具指导，将自动消费 Phase 4（P1-6）中 `RuntimeProfile.toolSurface` 产出的精简工具集合。四阶段可逐批独立交付、测试与提交。

---

## 2. Phase 1：执行安全（P0-1 与 P0-2）

### 2.1 P0-1：继承父会话上下文与工作目录隔离解耦

#### 深度问题与影响面分析

1. **可观察现象**：调用 `delegate_agent({ fork_context: true, isolation: "worktree" })` 时，子会话的 prompt 与 metadata 声明自己在隔离工作树执行，但真实 `read` / `write` / `bash` 工具执行在父目录（`OWNER_ROOT`）。
2. **直接触发点**：
   - `src/tool/delegate-agent.ts:812-819`：走 `SubagentRuntime.fork(...)` 时未传递 `directory: childDirectory`。
   - `src/runtime/subagent-runtime.ts:128-134,578-593`：`SubagentForkInput` 缺少 `directory` 字段；且 `Session.setPermission` 在 `Session.fork` 之后以第二次非原子事务写入。
   - `src/session/index.ts:412-466`：`Session.fork` 既不接受 `directory` 与 `permission` 参数，又在第 454 行硬编码 `directory: side ? original.directory : Instance.directory`。
   - `src/session/prompt/run.ts:130-134`：`continueUserMessage` 通过 `provideInitializedProjectExecution({ directory: session.directory })` 切入执行上下文，直接覆盖了 `delegate-agent.ts:774` 外层 `withExecutionContext: Instance.provide({ directory: worktreeDir })`，把执行拉回持久化错误的 `session.directory`。
   - `src/tool/delegate-agent.ts:609-635`：`action: "resume"` 当 `worktreeDirectory` 不存在时将 `inheritedWorktreeDir` 降级为 `undefined` 并回落 `parent.directory`。
3. **根因**：把「历史复制」与「工作目录归属」耦合在 `Session.fork` 对环境全局 `Instance.directory` 的隐式读取上，而非在创建会话事务中一次性确定并持久化 `directory` 与 `permission`。
4. **旧路径未根治原因**：此前在 `delegate-agent.ts:774` 试图通过 `withExecutionContext` 临时包裹 `SessionPrompt.prompt`，但主执行链路 `run.ts:130` 权威以持久化的 `session.directory` 为准，外层包裹无法修正错误的持久化目录。
5. **共享机制横向审计（`AGENTS.md` §1 必查）**：
   - **全部 `Session.fork` 生产入口**：
     - `SubagentRuntime.fork`（`subagent-runtime.ts:582`）：需透传显式 `directory` 与 `permission`。
     - `SessionHarnessDriver` `case "fork"`（`harness-driver.ts:241`）：缺省继承 `original.directory`，避免调用方在项目另一工作树 `Instance` 中触发分叉时无意改变目录。
     - `SessionRewind.rewindAndFork`（`rewind.ts:153`）：缺省继承 `original.directory`，保证回退与分叉作用于同一目录。
     - `PanelTool` `case "fork_session"`（`panel.ts:2074`）与 HTTP `POST /session/:sessionID/fork`（`routes/session.ts:1721`）：缺省继承 `original.directory`；公开路由不放开跨项目任意路径。
   - **Task / Mission / Build 调度路径**：`build/agent.ts` 与 `agent/runner.ts` 使用 `Session.createNext({ directory: worktreeDir })` 创建独立子会话，不经由 `Session.fork`，且受 `.opencorvus/.r/tasks/<taskID>/sessions/<sessionID>/` 所有权约束，本问题不涉及 Build/Task 派发，已明确排除。
   - **配置与能力归属**：已核实 `EffectiveConfig.base({ sessionID })`（`config/effective.ts:24-28,77-89`）通过 `session.projectID` 定位 `project.worktree` 读取项目配置，与 `session.directory` 物理执行目录天然分离。
   - **多项目隔离与重启恢复**：`Session.fork` 接受显式 `directory` 时，必须在同一项目边界内校验目标目录归属 `original.projectID`（与 `original.directory`、`project.worktree` 或已注册 `project.sandboxes` 物理匹配），并继续执行 `Project.assertDirectoryOwnerAdmissionOpen(db, result.projectID, result.directory)`，严禁跨项目越权；重启后 `Session.get(childID).directory` 仍为唯一目录真相。

#### 落盘方案

1. **`src/session/index.ts`（`Session.fork`）**：
   - 扩展 `fork` schema 增加可选字段 `directory: z.string().min(1).optional()` 与 `permission: Info.shape.permission`。
   - 非 `side-chat` 路径：`targetDirectory = input.directory ? Filesystem.resolve(input.directory) : original.directory`（`side-chat` 保持 `original.directory`，若传入与 `original.directory` 不同的 `directory` 则拒绝）。
   - 当显式传入 `input.directory` 时，校验 `targetDirectory` 属于 `original.projectID`（比较 `original.directory`、`project.worktree` 及 `project.sandboxes`），不匹配时抛出明确 `SessionForkDirectoryOutOfProjectError`（或类型化输入错误）。
   - 将 `directory: targetDirectory` 与 `permission: input.permission` 直接传入 `prepareNext(...)`，使目录、权限、元数据与完整历史在**单次 `Database.immediateTransaction`** 中原子提交。
2. **`src/runtime/subagent-runtime.ts`**：
   - `SubagentForkInput` 新增 `readonly directory?: string`；`SubagentRuntime.fork` 将 `directory` 与 `permission` 直接传入 `Session.fork`，删除分叉后的第二次 `Session.setPermission` 写操作。
   - `executeTurnOnSession` 以 `session.directory` 为唯一执行目录事实源：当调用方未显式覆写 `withExecutionContext` 且 `session.directory !== Instance.directory` 时，自动在 `Instance.provide({ directory: session.directory })` 内启动 `SessionPrompt.prompt`（覆盖 `prepareUserMessage` 到 `runSessionPrompt` 完整生命周期）；`subagent.stop` 生命周期钩子的 `projectDir` 严格使用 `session.directory`。
3. **`src/tool/delegate-agent.ts`**：
   - `action: "spawn"`：无论 `fork_context` 为 `true` 还是 `false`，统一向 `SubagentRuntime.fork` / `SubagentRuntime.spawn` 传递 `directory: childDirectory`。在 `delegatedInstruction` 的隔离工作树分支明确写出 `Working directory: <childDirectory>`，与 `<env>` 保持一致。
   - `action: "resume"`：严格校验子会话的隔离状态：若 `delegation.worktreeIsolation === true`，验证 `delegation.worktreeState === "active"`、持久化 `child.directory` 与 `delegation.worktreeDirectory` 一致且物理目录存在；任何一项不满足时**显式失败**（提示工作树已丢弃或不可用，请重新 `spawn`），**彻底删除** `inheritedWorktreeDir ?? parent.directory` 的静默回退。

---

### 2.2 P0-2：分离 `Cancel` / `Resume` / `Discard` 与统一工作树生命周期

#### 深度问题与影响面分析

1. **可观察现象**：
   - `delegate_agent(action="cancel")` 无条件调用 `settleSubagentWorktree(delegation, { forceCleanup: true })`，强行删除工作树及全部成果。
   - 当子代理已先一步完成时，`SubagentRuntime.cancelManagedRun` 返回 `status: "completed"` 的快照，但上层 `delegate-agent.ts:581` 仍执行 `forceCleanup: true` 删除已完成成果。
   - `delegate_agent(action="wait")`（`:528`）在 `snap.status === "aborted"` 时及同步 `spawn` 异常块（`:886`）在 `ctx.abort.aborted` 时同样执行 `forceCleanup: true`。
   - `SessionHarnessDriver`（`harness-driver.ts:299`）的 `subagent` `cancel` 入口完全不处理/不回报工作树，且无 `discard` 操作。
   - `settleSubagentWorktree`（`:391-413`）仅检查 `git status --porcelain -uall`，若子代理在分离 HEAD 上执行了 `git commit`，工作区变干净，系统误判 `changedFiles.length === 0` 并直接删除工作树，导致提交成果孤立丢失；未跟踪文件亦无法出现在 `git diff HEAD` 预览中。
2. **根因**：未区分「中断执行（Cancel）」与「销毁工作环境（Discard）」两个正交动作；工作树创建未记录 `baseHead` 基线提交 SHA（Secure Hash Algorithm，安全散列算法）；工作树状态治理逻辑私有嵌套在 `delegate-agent.ts` 内而非共享领域服务。
3. **旧路径未根治原因**：工作树隔离作为 Wave 2 增量能力直接写在工具文件内，沿用了「失败/取消即回收临时目录」的短暂沙箱假设，未将工作树视为可恢复的用户工作成果载体。

#### 落盘方案

1. **抽离单一工作树生命周期所有者：`src/session/subagent-worktree.ts`**（位于 `src/session/` 层，满足 `module-topology.ts` 对 `src/runtime/*` 的无领域反向导入红线）：
   - **持久化锚点与状态**（存储在 `SessionTable.metadata.delegation`，零 SQLite DDL 迁移）：
     ```ts
     export type SubagentWorktreeState = "active" | "discarded"
     // delegation 扩展字段：
     // worktreeIsolation: true
     // worktreeDirectory: string
     // baseWorktree: string
     // baseHead: string               // 创建时 `git rev-parse --verify HEAD` 完整 40-hex SHA
     // worktreeBaselineDigests: Record<string, string>
     // worktreeState: "active" | "discarded"
     ```
   - **非破坏性盘点原语 `inspectSubagentWorktree(delegation)`**（只读，绝不删目录）：
     - 若 `worktreeState === "discarded"` 或目录已不存在，返回 `{ isolation: "worktree", state: "discarded" | "missing", worktree_path: null, ... }`。
     - 校验当前 `HEAD`（`git rev-parse --verify HEAD`）及分支名（`git rev-parse --abbrev-ref HEAD`）。
     - 若存在 `baseHead`：
       - 获取分离 HEAD / 分支新增提交列表：`git rev-list --reverse --format="%H%x09%s" <baseHead>..HEAD`（输出 `commits: Array<{ sha: string; subject: string }>`）。
       - 获取已提交改动文件：`git diff --name-only <baseHead>..HEAD`。
       - 合并未提交改动文件（对比 `captureWorktreeDirtyFileDigests` 与 `worktreeBaselineDigests`）。
       - 差异预览：`git diff <baseHead> -- ...trackedChangedFiles`，并对未跟踪新增文件附加有界内容/元数据摘要（总长度受 `MAX_WORKTREE_DIFF_PREVIEW_CHARS` 限制）。
       - `has_changes = commits.length > 0 || dirtyFiles.length > 0 || currentHead !== baseHead`。
     - 若为历史遗留会话（缺失 `baseHead`）：保守标记 `base_head_unknown: true`、`has_changes: true`，绝不自动清理。
   - **显式丢弃原语 `discardSubagentWorktree(input: { parentSessionID, childSessionID, reason? })`**：
     - 校验父子所有权（`child.parentID === parentSessionID`）。
     - 若子代理仍在运行，先调用 `SubagentRuntime.cancelManagedRun` 停止并等待其执行句柄完全收敛（防止 Windows 文件句柄占用导致删除失败或竞态写入）。
     - 调用 `inspectSubagentWorktree` 记录即将丢弃的提交数与文件列表作为透明回执。
     - 执行 `removeSubagentWorktree(baseWorktree, worktreeDir)`（释放 `Instance` → `git worktree remove --force` → `git worktree prune` → 删除临时父目录），并在同一事务内持久化更新 `child.metadata.delegation.worktreeState = "discarded"`（同步清理 `Session.Event.Deleted` 时亦复用此清理函数回收孤立工作树）。
2. **彻底分离三动词契约（`delegate_agent` 与 `HarnessOp` 双入口同源）**：
   - **`action: "cancel"`**：
     - 调用 `SubagentRuntime.cancelManagedRun` 停止运行中的子代理；若已处于终态（`completed` / `error` / `aborted`），返回明确字段 `cancelled: false, already_settled: true, status`。
     - **严禁删除工作树**（删除全部 `forceCleanup: true` 调用）。调用 `inspectSubagentWorktree` 返回保留的 `worktree` 摘要（含 `state: "active"`、`worktree_path`、`commits`、`changed_files`、`diff_preview`），便于父代理继续 `resume` 或检查后决定 `discard`。
   - **`action: "resume"`**：
     - 仅在 `worktreeState === "active"` 且目录存在时于 `child.directory` 继续执行；复用同一 `baseHead` 锚点。
   - **`action: "discard"`**（新增）：
     - `DelegateAgentParameters` 枚举扩展为 `["spawn", "resume", "wait", "cancel", "discard", "list"]`（`discard` 必填 `session_id`）。
     - `HarnessOpSchema`（`src/runtime/harness-protocol.ts:110`）同步扩展 `subagent.action` 为 `["list", "wait", "cancel", "discard"]`；`SessionHarnessDriver`（`src/session/harness-driver.ts:259-311`）的 `cancel` 与 `discard` 直接委托 `subagent-worktree.ts` 共享服务，消除协议层与工具层语义分叉。
     - **权限分类（`src/permission/invocation.ts:571-576`）**：将 `delegate_agent` 且 `action === "discard"` 分类为 `effectClass = "destructive"`（与 `memory.delete`、`schedule.cancel_event` 一致：`ask` 模式下禁止 `allow_project` 复用授权，仅允许 `allow_once` / `deny`）。
   - **`action: "wait"` 与同步 `spawn`/`resume` 终态**：
     - 全部改用只读 `inspectSubagentWorktree`；**不再在 `aborted`、异常或正常完成时自动删除工作树**（见 §7 决策 A 说明；若用户选择「干净完成自动回收」，则也必须在 `worktreeState: "cleaned_up"` 下持久化状态并仅限 `has_changes === false && commits.length === 0` 且绝不在 `cancel`/`aborted` 触发）。

#### Phase 1 影响面与验证

- **受影响文件**：`src/session/index.ts`、`src/session/subagent-worktree.ts`（新）、`src/runtime/subagent-runtime.ts`、`src/runtime/harness-protocol.ts`、`src/session/harness-driver.ts`、`src/tool/delegate-agent.ts`、`src/permission/invocation.ts`、架构文档 `specs/current/architecture/{03-control,security-permission}.md`。
- **正向契约测试**：
  - 新增 `test/tool/delegate-agent-isolation-and-lifecycle.test.ts`：
    1. 同项目两已注册目录 + 真实 Git worktree 下验证 `fork_context: true` + `isolation: "worktree"` 的真实 `read`/`write` 落盘目录与 `session.directory` 一致；重启/清缓存后 `resume` 仍在同一 worktree。
    2. 子代理在分离 HEAD 上执行真实 `git commit` 后，`wait`/`cancel` 均保留工作树并准确返回 `commits` 与 `diff_preview`。
    3. 对已完成子代理调用 `cancel` 返回 `already_settled: true, status: "completed"` 且工作树完好保留；调用 `discard` 后工作树被物理移除、`worktreeState === "discarded"`、再次 `resume` 返回明确错误。
    4. `SessionHarnessDriver.submit({ type: "subagent", action: "cancel" | "discard" })` 与 `delegate_agent` 行为完全一致；`permissionDescriptor` 对 `delegate_agent(action="discard")` 返回 `effectClass: "destructive"`、`projectGrantEligible: false`。
  - 按新契约更新 `test/sota-wave2-thinking-microcompaction-ast-worktree-lsp-eval.test.ts`、`test/tool/delegate-agent.test.ts`、`test/runtime/subagent-runtime.test.ts`。

---

## 3. Phase 2：能力一致性与实时技能目录（P0-3 与 P0-4）

### 3.1 P0-3：独立单项能力配置与真实生效集合投影

#### 深度问题与影响面分析

1. **可观察现象**：默认 Work 项目中 `settings()` 显示 4 技能 / 0 MCP，运行时实际授权 7 技能 / 3 MCP；关闭 `research-report` 后实际授权骤降至 3 技能 / 0 MCP；重新开启 `research-report` 变为 4 技能 / 0 MCP，其余 3 技能与 3 MCP 永久丢失。
2. **直接触发点**：
   - `src/conversation/capability.ts:397-417`（`update`）：从稀疏 `currentProject` 读取静态 `assignment`（仅含 4 技能 / 0 MCP），修改单项后同时把 `skill_refs` 与 `mcp_server_refs` 两个显式全量数组写入 `opencorvus.jsonc`。
   - `src/conversation/capability.ts:130,158`：只要 `skill_refs !== undefined` 或 `mcp_server_refs !== undefined`，就整类关闭自动授权。
   - `src/conversation/capability.ts:293-315`（`settings`）：仅返回静态 `selected.skill_refs` / `selected.mcp_server_refs`，不调用自动授权解析，导致设置界面展示虚假状态。
   - `src/conversation/capability.ts:117-119`：以 `config.permission_mode === "full_access"` 作为是否自动授权的开关，把审批模式耦合进能力集合。
3. **根因**：用「是否出现显式全量列表」隐式表达「是否启用自动授权」，同时把 Skill 与 MCP 打包写入同一补丁，且未区分「默认继承（inherit）」「显式启用（enabled）」「显式禁用（disabled）」三种独立状态。
4. **旧路径未根治原因**：早期 Chat/Work 仅支持显式白名单，后来在 `full_access` 补丁中叠加上自动授权分支，却未改造 `PrimaryAssistantCapabilities` 存储结构、`settings()` 投影和 `update()` 写入契约，形成「配置声称一套、运行时算另一套、一改全塌陷」的双源分裂。

#### 落盘方案

1. **配置 Schema 演进与无损自动迁移（`src/config/config.ts`）**：
   - 将 `PrimaryAssistantCapabilities` 每角色（`chat` / `work`）收敛为两个完全独立的能力维度配置：
     ```ts
     export const ConversationCapabilityDomainPolicy = z.enum(["auto", "explicit"])

     export const ConversationCapabilityDomainConfig = z
       .object({
         /** "auto"（默认）：自动继承符合角色条件的已安装技能或就绪 MCP 服务；"explicit"：仅授权 enabled 列表。 */
         policy: ConversationCapabilityDomainPolicy.optional(),
         /** 显式启用项（去重、不与 disabled 冲突）。 */
         enabled: z.array(z.string().trim().min(1)).optional(),
         /** 显式禁用项（从自动继承或角色默认中精确排除）。 */
         disabled: z.array(z.string().trim().min(1)).optional(),
       })
       .strict()

     export const PrimaryAssistantAgentCapabilities = z
       .object({
         skills: ConversationCapabilityDomainConfig.optional(),
         mcp_servers: ConversationCapabilityDomainConfig.optional(),
       })
       .strict()
     ```
   - **保留用户数据的版本化自动迁移（单一事实来源，无运行时双读）**：
     - 参照 `migrateLegacyPermissionConfig`（`src/config/config.ts:129`）模式，在 canonical-file owner 内提供幂等一次性迁移 `migrateLegacyConversationCapabilitiesConfig`：
       - 若旧项目配置存在 `primary_assistant_capabilities.<agent>.skill_refs` 或 `mcp_server_refs`，自动转换为 `{ skills: { policy: "explicit", enabled: skill_refs }, mcp_servers: { policy: "explicit", enabled: mcp_server_refs } }` 并移除旧字段，保留注释、其他字段及精确语义；未配置该键的新旧项目默认按 `{ skills: { policy: "auto" }, mcp_servers: { policy: "auto" } }` 解析。
     - 彻底移除 `isFullAccessAutoGrantEnabled(config.permission_mode)`：`permission_mode` 不再影响 Skill 或 MCP 授权集合（即使在 `ask` 模式下，已授权 MCP 工具仍通过 `PermissionAuthority` 弹出审批确认，能力可见性与执行审批解耦）。
2. **单一有效授权解析函数（`src/conversation/capability.ts`）**：
   - 实现 `resolveEffectiveCapabilities({ agentID, config, runtime, installedSkills, availableToolNames, observedMcp })`，作为 `settings()`、`resolveSkillSurface()` 与 `harnessGrants()` 的**唯一计算源**：
     - **Skill 维度**：
       - `policy = configured?.skills?.policy ?? "auto"`。
       - 候选基线：`policy === "auto"` 时为所有未命中 `skill_policy: "deny"` 且通过 `skillDisabledReason` 工具依赖检查的已安装技能（含角色默认技能）；`policy === "explicit"` 时为空集（仅由 `enabled` 显式授权）。
       - 生效集合：`((base ∪ enabled) \ disabled)` 再过滤已安装且非 `skill_policy: "deny"`。
       - 逐项状态投影：`{ ref, effective: boolean, override: "inherit" | "enabled" | "disabled", source: "default_inherited" | "explicit_enabled" | "explicit_disabled" | "unassigned" | "policy_denied" | "incompatible" }`。
     - **MCP 维度**（完全独立，零交叉）：
       - `policy = configured?.mcp_servers?.policy ?? "auto"`。
       - 候选基线：`policy === "auto"` 时为所有 `config.mcp[id].enabled !== false` 且观测状态非 `needs_auth` / `needs_client_registration` / `disabled` / `failed` 的服务器；`policy === "explicit"` 时为空集。
       - 生效集合：`((base ∪ enabled) \ disabled)` 再过滤存在且 `enabled !== false`（显式启用 `needs_auth` 服务器时仍保留原有 OAuth 认证门禁，不绕过认证）。
       - 逐项状态投影：`{ ref, effective: boolean, override: "inherit" | "enabled" | "disabled", source: "default_inherited" | "explicit_enabled" | "explicit_disabled" | "unassigned" | "needs_auth" | "disabled_in_mcp_config" | "failed" }`。
   - 校验约束：`assertConfig` 校验 `enabled` 与 `disabled` 不含重复项、不相互交叠、引用的技能/MCP 均合法存在（注意：禁用列表若引用已卸载技能可在卸载清理流程同步清理或按明确规则提示）。
3. **精准单项写入契约（`ConversationCapability.Update` & `update()`）**：
   - `Update` 支持两类明确操作：
     - 单项三态更新：`{ kind: "skill" | "mcp_server", ref: string, state: "enabled" | "disabled" | "inherit" }`（彻底替代有歧义的布尔双列表覆盖）。
     - 维度策略更新：`{ kind: "policy", domain: "skills" | "mcp_servers", policy: "auto" | "explicit" }`。
   - `update()` 仅在 `Config.updateProjectPatchAtomic` 中读取并修补**目标维度（`skills` 或 `mcp_servers`）**，**绝不生成或覆盖另一维度的字段**：
     - 例：在默认 `auto` 下关闭 `research-report` → 仅写入 `primary_assistant_capabilities.work.skills.disabled = ["research-report"]`，`mcp_servers` 保持未触及；结果：7→6 技能、3→3 MCP。
     - 再开启 `research-report`（或在 `auto` 下切回 `inherit` / `enabled`）→ 从 `disabled` 移除 `"research-report"`（若 `disabled` 为空则以 JSON Merge Patch `null` 清理空覆盖）；结果：6→7 技能、3→3 MCP，精确还原。
4. **API / SDK / Overlay 设置界面同步**：
   - `GET /{chat,work}/capability` 返回真实生效的 `skills`（`policy`、`effective_refs`、每项 `effective`/`override`/`source`、`installed`）与 `mcp`（`policy`、`effective_server_refs`、每项 `effective`/`override`/`source`、`configured_server_refs`），重生成 OpenAPI 与 `@opencorvus-ai/sdk` 类型。
   - `packages/overlay/src/components/settings/ConversationCapabilityPanel.tsx`：
     - 勾选态严格绑定真实 `effective`（而非静态 `assigned_refs`）。
     - 每行显示当前语言来源标签（如「默认继承 / 已启用 / 已禁用 / 需认证」），对已显式覆盖项提供「恢复默认（inherit）」按钮，并在分组头提供该维度独立的 `自动授权 / 仅显式授权` 策略切换。
     - 补齐 `packages/overlay/src/i18n/{zh-CN,en-US}.json` 文案，实施时通过真实隔离开发模式页面截图复核中英文状态。

---

### 3.2 P0-4：持久化完整替换技能目录（对标 DeepSeek Harness）

#### 深度问题与影响面分析

1. **可观察现象**：同一会话第 1 轮暴露 7 个技能；关闭部分技能后第 2 轮实际只剩 3 个授权技能，但模型收到的 `system[0]` 仍列出 7 个技能且历史中无任何移除通告；模型调用已关闭的 `research-report`，被 `SkillTool` 拒绝报错 `Skill "research-report" not found or not allowed`。
2. **直接触发点**：
   - `src/session/runtime-context.ts:443-467`：`saveSkillSurfaceBaseline` 仅保存 `baseline_names: string[]`，不保存 `{ name, description }` 结构化目录。
   - `src/session/system.ts:279-350`：`sessionSkills` 仅过滤 `!existing.baselineNames.has(item.name)` 返回 `newlyMounted`，对删除、禁用、重启用、描述变更与空目录零感知；且当 `!surface.tool_available` 时直接返回 `{ newlyMounted: [] }`（缺失 `stable`），反而破坏已冻结会话的 `system[0]`。
   - `src/session/runtime-context.ts:347-386`：`announcedSkillNamesFromMessages` 仅做名称单调并集，无法表达撤销或替换。
   - `src/session/loop.ts:1012-1031`：只在 `newlyMounted.length > 0` 时写入 `skills_delta`。
3. **根因**：把技能目录同步建模为「不可逆的单调增量（append-only set union）」，而非「可逆的状态快照比对 + 持久化全量替换记录」。

#### 落盘方案（对标 DeepSeek Harness Skills 架构）

1. **结构化技能目录快照与基线持久化（`src/session/runtime-context.ts`）**：
   - 定义规范条目类型：
     ```ts
     export interface SkillCatalogSnapshotEntry {
       readonly name: string
       readonly description: string
     }
     ```
   - 规范序列化函数 `serializeSkillCatalogSnapshot(toolID: string, entries: readonly SkillCatalogSnapshotEntry[]): string`：按 `name` 字典序规范化排序并输出确定性 JSON `{ tool_id, entries }`（作为 `runtime_context.snapshot` 权威载荷，可用于精确比对与还原）。
   - `saveSkillSurfaceBaseline` 在既有 `SessionEventLog` 事件（`control_kind: "skill_surface_baseline"`）中新增 `baseline_entries: SkillCatalogSnapshotEntry[]`（读取旧事件时若仅存在 `baseline_names` + `stable_section`，从 `stable_section` 的 `<available_skills>` 行还原 `{ name, description }`，零数据库迁移）。
2. **传输协议与 UI 折叠渲染升级**：
   - `packages/transport-protocol/src/index.ts:1370`：`RuntimeContextMetadataSchema.kind` 扩展为 `z.enum(["calendar", "skills_catalog", "skills_delta", "continued_user_input"])`——新写入一律使用 `"skills_catalog"`，保留 `"skills_delta"` 仅用于反序列化已有 SQLite 历史消息（不丢失历史可见渲染）。
   - `packages/overlay/src/components/CardParts.tsx` 与 `i18n/{en-US,zh-CN}.json` 为 `"skills_catalog"` 提供清晰本地化折叠标题（`Runtime context · Available skills updated` / `运行时上下文 · 可用技能目录已更新`）。
3. **当前目录 vs 历史最近可见目录精确比对（`SessionRuntimeContext.resolveSkillCatalogUpdate`）**：
   - 读取活跃窗口（`Message.filterCompacted` 后）中最近一条 `kind === "skills_catalog"` 的持久化 `runtime_context` 记录（按 `tool_id` 匹配，同时扫描 `PartTable` 与 `ToolPartOutcomeTable`）；若无则取该会话当前压缩窗口内持久化的 `skill_surface_baseline.baselineEntries`。
   - 计算当前有效目录 `currentEntries`：
     - 若 `skillSurface.tool_available === true`：取 `skillSurface.skills.filter(s => s.enabled)` 按 `name` 排序的 `{ name, description }` 列表。
     - 若 `skillSurface.tool_available === false`：取空列表 `[]`（且若会话已有 `baseline.stableSection`，`system[0]` 仍保留原 `stableSection` 不变，避免击穿 KV Cache）。
   - 精确对比 `currentEntries` 与 `lastVisibleEntries`，计算 `added`、`removed`、`updated`（描述变化）三类差异：
     - **完全一致**：返回 `undefined`，**零写入、零附加字符、100% 保持前缀缓存**。
     - **存在任意差异（含新增、禁用/移除、重启用、描述变更、全部清空至 `[]`）**：生成确定性完整替换文本 `<available_skills_update>`，明确声明：
       1. 变更摘要（`added` / `removed` / `updated` 列表）；
       2. 权威声明本列表**完全替代**本会话此前所有 `<available_skills>` 列表，禁止调用已移除或已禁用的技能；
       3. 完整的当前 `<available_skills>` 清单（当 `currentEntries.length === 0` 时显式输出 `- none: No enabled skills are currently mounted for this agent.`）。
4. **双时机只追加落盘保证（不破坏前缀缓存）**：
   - **新用户轮次首步（`step === 1`，常规配置修改后继续对话）**：通过既有 `Session.appendRuntimeContextPart` 在 `ensureTurnAdmitted` 前原子追加到当前 `lastUser` 尾部（位于全部既有历史之后，100% 命中之前轮次的 KV Cache）。
   - **同轮次中途步（`step > 1`，工具执行期间配置被修改）**：严禁原地改写已被助手回复引用的 `lastUser`；改由 `SessionProcessor` 在本轮最新落盘的工具结果输出及 `metadata[RUNTIME_CONTEXT_METADATA_KEY]` 尾部原子附加一次（复用既有跨午夜 `calendar` 同轮附加模式），确保同轮下一步亦立即可见最新事实且不击穿前置缓存。
   - **压缩边界自然重置**：会话发生有效 Compaction（上下文压缩）后，`loadSkillSurfaceBaseline` 仅查询最新压缩检查点之后的基线，下一轮自动以最新真实技能目录重建干净的 `system[0]` 基线。

#### Phase 2 影响面与验证

- **受影响文件**：`src/config/config.ts`、`src/conversation/capability.ts`、`src/server/routes/conversation-capability.ts`、`packages/transport-protocol/src/index.ts`、`src/session/{system,runtime-context,loop,processor,index}.ts`、`packages/sdk/js/`（生成）、`packages/overlay/src/{components/settings/ConversationCapabilityPanel.tsx,components/CardParts.tsx,services/conversation-capability.ts,i18n/{zh-CN,en-US}.json}`、架构文档 `specs/current/architecture/{05-config,06-provider,capability-search-runtime}.md`。
- **正向契约测试**：
  - 新增 `test/conversation/capability-isolation-and-settings.test.ts`：复现用户隔离场景（7 技能 / 3 MCP），验证关闭 1 技能后实际授权为 6 技能 / 3 MCP、重开后恢复 7 技能 / 3 MCP、`settings()` 与 `harnessGrants()` 完全一致、`ask` 与 `full_access` 切换不改变技能/MCP 授权集合、旧 `{ skill_refs, mcp_server_refs }` 配置无损自动迁移。
  - 扩展 `test/session/runtime-context-persistence.test.ts`：流式 Provider 端到端验证「第 1 轮 7 技能 → 关闭技能后第 2 轮 `system[0]` 字节恒等且消息尾部持久化完整 `<available_skills_update>`（3 技能）→ 未变第 3 轮零重复写入 → 全部关闭后发布空目录替换 → 描述变更触发更新 → 重新开启触发恢复」。
- **视觉验收**：启动隔离项目开发模式，人工可见浏览器截图复核中英文 `ConversationCapabilityPanel`（展示继承/启用/禁用/恢复默认与策略切换）及对话流中 `<available_skills_update>` 折叠卡。

---

## 4. Phase 3：提示词瘦身与角色身份解耦（P1-5 与 P1-7）

### 4.1 问题深度与根因合并分析

P1-5 与 P1-7 源于**同一设计缺陷**：OpenCorvus 在模块静态加载阶段就把通用原则、Coding 角色身份与所有工具的使用手册硬编码进 `system.txt` + `coding.txt`，再线性拼接给 `chat` 和 `work`，脱离了单次请求实际解析出的工具面与角色契约：

1. **直接触发点**：
   - `src/session/prompt/system.txt`：第 9 行写死 `websearch`/`webfetch`/`capability_search`；第 36-37 行写死 `todo`/`delegate_agent`；第 41 行与第 56-99 行写死「用户主要请求软件工程工作」、代码质量、Git 规范、`file_path:line_number` 引用及全部工具使用策略（含 `code_intel`/`webfetch`/`websearch`/`delegate_agent`）。
   - `src/agent/prompt/coding.txt`：第 1 行声明「You are the `coding` agent」；第 9-21 行硬编码 `delegate_agent` 指南（且第 11、17 行与当前 `isolation: "worktree"` 实现自相矛盾）。
   - `src/work/harness.ts:20-21`：`WORK_RUNTIME_PROMPT` 开头直接拼入 `[PROMPT_SYSTEM, PROMPT_CODING].join("\n\n")`，导致 Work 36,756 字符提示词中同时存在 Coding、软件工程默认和 Work 三重身份。
   - `src/agent/primary-assistant-registry.ts:26-51`：`CHAT_RUNTIME_PROMPT` 直接拼入 `CODING_RUNTIME_PROMPT`，且把 `panel_wake_mission`、`publish_interactive_artifact`、`panel_create_task` 指导静态写死。
   - `src/session/prompt-assembler.ts:47-102`：`composeSystemPrompt` 未接收实际解析的工具集合，无法按工具面动态组合指导片段；且当 `agent.prompt` 非空时（`coding`/`chat`/`work` 均为非空）直接跳过 `SystemPrompt.provider()`，导致 `config.prompt.core_header` 对主助手实际上未按分层生效。
2. **旧路径未根治原因**：Wave 3 清理了 `system.txt` 中少量冲突文案、Wave 4 将 `cli-minimal` 工具面缩减到 7 个并移除了 `skills` 区块，但未把工具指导从静态文本中拆离为与能力解析同源的声明式片段，也未拆分 `System` / `Coding` / `Chat` / `Work` 的角色继承树。

### 4.2 目标分层装配架构（对标 DeepSeek Harness System Prompt Assembly）

```text
system[0] 静态前缀（由同一次 Revision-0 能力解析确定性组装，全步长 100% 字节恒等）：
  ├─ Layer 1 · Universal Core（`src/session/prompt/system.txt`，受 `config.prompt.core_header` 覆盖）
  │    - 仅保留跨角色、无工具假设的通用原则：
  │      OpenCorvus 客户端渲染、事实来源与引用诚实性、端到端自主与边界、
  │      语气与客观性、通用证据闭环（目标->调查->行动->验证->诚实收口）、
  │      `<system-reminder>` 协议说明、内部运行时目录边界（`.opencorvus/.r/` 等）。
  │    - 移除：软件工程默认身份、代码风格/Git 规则、所有具体工具名称。
  │
  ├─ Layer 2 · Exclusive Role Identity（每角色唯一且互斥）
  │    ├── `coding`（`src/agent/prompt/coding.txt`）：
  │    │     直接交互式编程助手身份 + 共享软件工程规范片段（`software-engineering-discipline.ts`：
  │    │     代码约定、最小化改动、Git 纪律、`file_path:line_number` 引用、视觉目标契约）。
  │    ├── `chat`（`src/agent/prompt/chat.txt`）：
  │    │     右侧边栏项目 Chat 助手身份 + 复用同一软件工程规范片段（绝不出现「You are the `coding` agent」）。
  │    ├── `work`（`src/work/prompt.ts`）：
  │    │     右侧边栏项目 Work 知识工作与成品交付专家身份（目标先行、证据可追溯、
  │    │     首个可审阅成品交付原则）——零 `coding.txt`、零软件工程假设！
  │    ├── `mission`（`src/prompt/core/mission-core.txt`，保持独立，不注入 Layer 1）
  │    └── `control`（`CONTROL_RUNTIME_PROMPT`，保持独立，不注入 Layer 1）
  │
  ├─ Layer 3 · Capability-Bound Tool Guidance（`src/prompt/capability-guidance.ts`）
  │    基于同一份 Revision-0 解析结果 `{ permanentToolIDs, deferredToolIDs, agentID }` 确定性拼装：
  │    ├── `file-tools`       （命中 `read`/`glob`/`search_code`/`edit`/`apply_patch`/`write` 任一）
  │    │     → 仅提及当前实际存在的具体工具名（特别是仅提及选中的主编辑原语 `edit` 或 `apply_patch`！）
  │    ├── `shell-tools`      （命中 `bash` 或 `process`）
  │    ├── `parallel-reads`   （动态求交实际可用的只读工具：`[read, glob, search_code, code_intel, webfetch, websearch, delegate_agent(background)]`，至少 2 个才渲染）
  │    ├── `web-evidence`     （命中 `websearch` 或 `webfetch`；重定向规则仅在含 `webfetch` 时渲染）
  │    ├── `todo-management`  （命中 `todo`）
  │    ├── `delegation`       （命中 `delegate_agent`；统一准确描述 `spawn`/`resume`/`wait`/`cancel`/`discard`/`list`/`isolation:"worktree"`/`fork_context`/`read_only`，修正 `coding.txt` 旧矛盾；`agentID === "work"` 时附带子代理不可 `work_artifact_deliver` 规则）
  │    ├── `interactive-artifacts`（`publish_interactive_artifact` 在 `permanentToolIDs ∪ deferredToolIDs` 中）
  │    ├── `work-artifacts`   （`agentID === "work"` 且任一 `work_artifact_*` 在 `permanentToolIDs ∪ deferredToolIDs` 中）
  │    ├── `mission-handoff`  （`panel_wake_mission` 在 `permanentToolIDs ∪ deferredToolIDs` 中，适用于 `chat`/`work`）
  │    └── `task-request-scope`（`panel_create_task` 在 `permanentToolIDs ∪ deferredToolIDs` 中，或 `agentID` 为 `mission`/`control`；`chat` 下含浏览器预览 Task 规则）
  │
  └─ Layer 4 · Existing Stable Session Blocks（顺序不变）
       `sideChat` / `continuousGoal` / `environment` / `calendarBaseline` /
       `routineToolPrompt`（不再与 Layer 1 重复 `capability_search` 文案）/
       `skills` / `instructions` / `projectMemory` / `VERIFICATION_DISCIPLINE` /
       `observableWorkNarrative` / `requestLanguage`
```

### 4.3 关键边界与兼容细节

1. **零 KV Cache 破坏**：Layer 3 仅消费 Phase A 不可变 `permanentRefs` 与 Revision-0 `deferredRoutineToolNames`（当且仅当 `capability_search` 在 `permanentRefs` 中时存在），绝不消费 `capability_search` 中途动态激活的工具，保证 `system[0]` 全轮次、全步长字节恒等。
2. **`cli-minimal` 实测收敛效果**：7 工具（`read`、`edit`/`apply_patch`、`write`、`bash`、`glob`、`search_code`、`process`）只渲染 `Universal Core` + `coding` 身份 + `file-tools` + `shell-tools` + `parallel-reads(read/glob/search_code)` + 精简 `routineToolPrompt`（不含 `capability_search` 发现说明与 `skills`），彻底清除所有不存在工具的提及，字符数预计大幅缩减。
3. **Work 实测收敛效果**：移除完整 `PROMPT_CODING`（含矛盾的 `coding` 身份、重复的 `delegate_agent` 手册）与 `system.txt` 中的软件工程代码规范，角色身份清晰唯一。
4. **`PromptCatalog` 与用户覆盖契约（`src/config/prompt-catalog.ts`、`src/session/prompt-assembler.ts`）**：
   - `PrimaryAssistantRegistry` 为 `coding`/`chat`/`work` 声明 `usesUniversalCore: true` 并保存纯净的 Layer 2 角色身份提示词。
   - `composeSystemPrompt` 接收 `capabilitySurface?: { permanentToolIDs: readonly string[]; deferredToolIDs: readonly string[] }`：
     - 当 `agent` 使用内置默认或追加模式且 `usesUniversalCore` 为真：自动组合 `[SystemPrompt.provider() (即 core_header), rolePrompt, capabilityGuidance]`。
     - 当用户在 `config.agent.{coding,chat}.prompt` 中提供完整自定义覆盖：以用户自定义提示词替代 Layer 2 角色提示词，Layer 3 仍忠实反映真实可执行工具面。
   - `PromptCatalog.list()` 准确展示 `core_header`（Layer 1）与各主角色纯净默认提示词（Layer 2），不再把 20KB 拼接大文本塞进每个角色编辑框。

### 4.4 Phase 3 影响面与验证

- **受影响文件**：`src/session/prompt/system.txt`、`src/agent/prompt/{coding.txt,chat.txt}`（新）、`src/prompt/fragments/software-engineering-discipline.ts`（新）、`src/prompt/capability-guidance.ts`（新）、`src/work/harness.ts`、`src/agent/primary-assistant-registry.ts`、`src/session/{prompt-assembler,loop}.ts`、`src/config/prompt-catalog.ts`、`src/capability/routine-tools.ts`。
- **正向契约测试**：
  - 新增 `test/prompt/capability-bound-assembly.test.ts`：
    1. 验证 `composeSystemPrompt` 对 `cli-minimal` 7 工具集合仅渲染已声明工具对应的片段，列出并断言匹配的工具集合与指导片段一一对应（正向断言每个激活模块存在、渲染工具名列表与实际 `permanentToolIDs` 精确相等）。
    2. 验证 `coding`、`chat`、`work`、`mission` 各角色拥有唯一互斥的角色头与预期片段集合，Work 仅含 Work 身份与知识交付规范。
    3. 验证 `config.prompt.core_header` 覆盖对 `coding`/`chat`/`work` 真实生效，且动态 `capability_search` 激活后 `system[0]` 哈希严格恒等。
  - 按新契约更新 `test/prompt/system-and-routine-prompt-contract.test.ts`、`test/prompt/interactive-artifact-guidance.test.ts`、`test/execution-authority-tool-surface.test.ts`、`test/sota-wave4-streaming-reads-profiles-calendar.test.ts`。

---

## 5. Phase 4：运行配置收敛与三轴策略拆解（P1-6 与 P1-8）

### 5.1 P1-6：声明式可继承 `RuntimeProfile.toolSurface`（彻底消除名称特判）

#### 深度问题与影响面分析

1. **可观察现象**：`cli-minimal` 向模型下发 7 个工具；调用 `composeRuntimeProfile({ id: "review-minimal", base: "cli-minimal" })` 仅改名便暴增至 17 个工具。
2. **直接触发点**：
   - `src/capability/routine-tools.ts:58`：`if (runtimeProfileID === "cli-minimal")`。
   - `src/runtime/extension-host.ts:28-32,99-121`：`RuntimeProfile` 未定义工具面策略属性，`composeRuntimeProfile` 只合并 `features`。
   - `src/index.ts:62-64`：CLI（Command-Line Interface，命令行界面）`--profile` 选项硬编码 `choices: ["cli-minimal", "studio-full"]`。
3. **根因**：把工具面策略隐式绑定到内置档案字符串 ID，破坏了组合式 `RuntimeProfile` 的继承封闭性。

#### 落盘方案

1. **在 `src/runtime/extension-host.ts` 定义声明式 `RuntimeProfileToolSurface`**：
   ```ts
   export type RuntimeToolSurfaceMode = "role-default" | "core-minimal" | "allowlist"

   export interface RuntimeProfileToolSurface {
     /**
      * - "role-default": 使用当前角色声明的 `routineCoreTools`
      * - "core-minimal": 与核心极简工程原语集（`CLI_MINIMAL_CORE_ROUTINE_TOOL_IDS`）求交
      * - "allowlist": 与显式 `allowlist` 求交
      */
     readonly mode: RuntimeToolSurfaceMode
     /** 当 mode === "allowlist" 时生效的显式常驻工具白名单（永不越出角色授权池）。 */
     readonly allowlist?: readonly string[]
     /** 在当前模式基线之上额外包含的已授权常驻工具 ID（如从 cli-minimal 派生时按需开启 `skill`）。 */
     readonly includeTools?: readonly string[]
     /** 从常驻工具面显式排除的工具 ID。 */
     readonly excludeTools?: readonly string[]
   }

   export interface RuntimeProfile {
     readonly id: RuntimeProfileID
     readonly description: string
     readonly features: Readonly<RuntimeProfileFeatures>
     readonly toolSurface: Readonly<RuntimeProfileToolSurface>
   }
   ```
   - `RUNTIME_PROFILES["cli-minimal"].toolSurface` = `{ mode: "core-minimal" }`。
   - `RUNTIME_PROFILES["studio-full"].toolSurface` = `{ mode: "role-default" }`。
   - `composeRuntimeProfile({ id, base, description, features, toolSurface })` 深度继承 `baseProfile.toolSurface` 并按声明覆盖（数组去重冻结）；`registerRuntimeProfile` 同步校验并冻结 `toolSurface`。
   - **安全不变量**：`toolSurface` 仅能在当前角色已授权的 `HarnessGrantSet` 范围内收敛 Revision-0 常驻工具，绝不能越权新增角色未授权的工具。
2. **彻底删除名称判断（`src/capability/routine-tools.ts` 及全部调用方）**：
   - 将 `routineToolRefs` 与 `deferredRoutineToolNames` 的输入参数从 `runtimeProfileID?: RuntimeProfileID` 替换为 `runtimeProfile?: RuntimeProfile`（缺省调用 `resolveRuntimeProfile()`）。
   - 删除 `if (runtimeProfileID === "cli-minimal")`；改为纯数据驱动解析：
     - `mode === "role-default"` → `base = role.routineCoreTools`
     - `mode === "core-minimal"` → `base = role.routineCoreTools ∩ CLI_MINIMAL_CORE_ROUTINE_TOOL_IDS`
     - `mode === "allowlist"` → `base = role.routineCoreTools ∩ Set(toolSurface.allowlist ?? [])`
     - 再按 `includeTools`（限定属于角色授权池内）与 `excludeTools` 精确求值。
   - `deferredRoutineToolNames`：若 `permanentRefs` 不含 `capability_search`，直接返回 `[]`（无发现入口则不生成延迟名录）。
   - 同步更新 `src/tool/surface-resolver.ts:1234`、`src/session/loop.ts:1070-1086` 传递完整 `resolveRuntimeProfile()` 对象。
   - 更新 `src/index.ts:62-64` CLI `--profile`：移除写死的 `choices` 限制，改为在解析/校验阶段调用 `resolveRuntimeProfile`，兼容自定义注册档案。

---

### 5.2 P1-8：能力、审批、沙箱三轴彻底拆解与诚实预设

#### 深度问题与影响面分析

1. **可观察现象**：
   - 选择 `permission_mode: "full_access"` 同时改变了：（a）工具执行是否弹窗审批；（b）沙箱默认是否放行出站网络（`sandbox/index.ts:602`）；（c）Chat/Work 是否自动授权全部技能与 MCP 服务（`conversation/capability.ts:117`）。
   - 选择 `security_preset: "auto"` 实际映射为 `permission_mode: "ask"` + `workspace-write` + 无网络，用户在工作区内做每次常规编辑或命令仍被反复弹窗打断，与 Codex `Auto` 语义不符。
2. **直接触发点**：
   - `src/conversation/capability.ts:117-119`（已在 Phase 2 / P0-3 解耦移除）。
   - `src/sandbox/index.ts:537-604`：`resolvePolicy` 接收 `permissionMode` 并在第 602 行写成 `presetDefaultNetwork ?? (options?.permissionMode === "full_access")`。
   - `src/tool/bash.ts:486`、`src/tool/external-directory.ts:93`、`src/permission/authority.ts:936`：向 `Sandbox.resolvePolicy` 传递 `permissionMode`。
   - `src/config/config.ts:224-261`：`resolveSecurityPreset("auto")` 返回 `permission_mode: "ask"`；`permission_mode` 枚举仅支持 `"full_access" | "ask"`。
3. **根因**：缺乏清晰的三轴模型，将「授权审批（Permission）」当作全局总开关，被能力层与沙箱层顺带读取。

#### 落盘方案（三轴正交 + 少量诚实预设）

1. **三轴正交定义（唯一事实来源）**：

| 轴 | 配置归属 | 回答的问题 | 合法取值与默认值 | 严禁读取 |
|---|---|---|---|---|
| **Capability（能力）** | `primary_assistant_capabilities`、`skill_policy`、角色工具池 | 模型能看到/调用什么能力？ | 每角色 `skills` / `mcp_servers` 独立 `{ policy: "auto" \| "explicit", enabled, disabled }`（默认 `auto`） | `permission_mode`、`sandbox`、`security_preset` |
| **Permission（审批）** | `permission_mode`、`permission_rules` | 何时必须暂停并请求人工确认？ | `"ask"` · `"workspace_auto"` · `"full_access"`（配合 `permission_rules.{allow,ask,deny}`） | 不改写能力集或沙箱网络 |
| **Sandbox（沙箱）** | `sandbox.{mode, allow_network, allowed_domains, extra_writable_paths, protected_workspace_subpaths, denied_sensitive_subpaths}` | 操作系统物理上允许进程/文件触达什么边界？ | `mode`: `"read-only" \| "workspace-write" \| "full-access"`（默认 `"workspace-write"`）；`allow_network`: 默认 `false`（仅 `sandbox.mode === "full-access"` 时默认 `true`） | `permission_mode` |

2. **引入第三种审批模式 `"workspace_auto"`（对标 Codex `on-request`）**：
   - 扩展 `PermissionMode`（`src/permission/types.ts`、`src/permission/permission.sql.ts`、`src/config/config.ts`、`packages/overlay/src/services/permission-mode.ts`）：
     `z.enum(["full_access", "workspace_auto", "ask"])`
     （已核实 `permission_policy.mode` 与 `permission_ledger.mode` 在 SQLite 中为普通 `text` 列，无枚举 `CHECK` 约束，**零数据库 DDL 迁移**，100% 兼容历史审计账本！）
   - **`workspace_auto` 精确判定边界（`src/permission/authority.ts`）**：
     - 优先级始终遵循：`permission_rules.deny`（最高，直接拒绝） > 显式 `require_escalated` 提权（强制审批） > `permission_rules.ask` > `permission_rules.allow` > 模式默认规则。
     - 在 `workspace_auto` 模式下，仅对以下**受沙箱约束且非破坏性的工作区内常规操作**走快速放行通道（记入不可变 `permission_ledger` 审计行，`actor_id: "workspace-auto-policy"`）：
       1. 内置工作区文件写入（`edit` / `write` / `apply_patch`），且所有规范路径均位于 `Instance.worktree` 内（`Sandbox.assertFileWriteAllowed` 仍执行受保护子路径与只读沙箱校验）。
       2. AST（Abstract Syntax Tree，抽象语法树）解析成功（`parse_mode === "ast"`）且工作目录位于工作区内的 `bash`：
          - `safety_tier === "read_only_safe"`：全平台放行；
          - `safety_tier === "standard"`：当且仅当活跃沙箱具备真实 OS 内核文件系统隔离（`!Sandbox.describeEnforcement(effectiveSandbox, backend).degradedShellOnHost`，即 macOS `seatbelt` / Linux `bubblewrap` / `execution-capsule`）时放行；在 Windows `windows-process-tree-only`（`degradedShellOnHost === true`）下**诚实暂停请求审批**，避免在无内核文件系统隔离的宿主上自动运行任意写命令！
     - 其余全部操作——工作区外读写、`network_read`（`webfetch`/`websearch` 等）、`external_effect`（MCP 工具、浏览器、桌面控制、`delegate_agent` 等）、`credential_release`、`destructive`（`rm -rf`、`git reset --hard`、`delegate_agent(discard)`、`memory.delete` 等）、`parse_mode === "raw"` 不可解析 Shell、以及 `sandbox_permissions: "require_escalated"`——**一律进入 `ask` 审批流**。
3. **彻底解耦 `Sandbox.resolvePolicy`（`src/sandbox/index.ts`）**：
   - 从 `Sandbox.resolvePolicy` 入参签名中**彻底删除 `permissionMode`**，并同步删除 `src/tool/bash.ts:486`、`src/tool/external-directory.ts:93`、`src/permission/authority.ts:936` 的透传。
   - `allowNetwork` 默认解析公式收敛为纯沙箱维度：
     ```ts
     const defaultAllowNetwork =
       allowedDomains.length > 0
         ? false
         : presetDefaultNetwork !== undefined
           ? presetDefaultNetwork
           : mode === "full-access"
     const allowNetwork = envNet ?? cfg?.allow_network ?? defaultAllowNetwork
     ```
     由此：当用户处于默认 `workspace-write` 沙箱时，无论 `permission_mode` 是 `ask`、`workspace_auto` 还是 `full_access`，出站网络默认均锁定关闭，只有显式设置 `sandbox.allow_network: true`、配置 `sandbox.mode: "full-access"` 或选择 `security_preset: "full-access"` 才会放开出站网络。
4. **`security_preset` 成为纯净组合预设（`src/config/config.ts`）**：
   - `resolveSecurityPreset` 映射收敛为：
     - `"read-only"` → `{ permission_mode: "ask", sandbox: { mode: "read-only", allow_network: false } }`
     - `"auto"` → `{ permission_mode: "workspace_auto", sandbox: { mode: "workspace-write", allow_network: false } }`
     - `"full-access"` → `{ permission_mode: "full_access", sandbox: { mode: "full-access", allow_network: true } }`
   - 任何显式声明的 `permission_mode`、`sandbox.mode`、`sandbox.allow_network` 严格按字段覆盖预设值；预设绝不干预 `primary_assistant_capabilities`。
5. **CLI 与 Overlay UI 同步**：
   - `opencorvus sandbox check --json` 输出保持诚实报告并支持显式呈现预设展开结果。
   - `ComposerPermissionControl.tsx` 与设置页权限区域同步展示三档审批模式（`Full access` / `Workspace auto` / `Ask me` 及对应中文文案），并与独立的沙箱、能力配置区域明确区分，实施后通过真实隔离页面截图验收。

#### Phase 4 影响面与验证

- **受影响文件**：`src/runtime/extension-host.ts`、`src/capability/routine-tools.ts`、`src/tool/surface-resolver.ts`、`src/session/loop.ts`、`src/index.ts`、`src/config/config.ts`、`src/sandbox/index.ts`、`src/permission/{types,permission.sql,authority}.ts`、`src/tool/{bash,external-directory}.ts`、`src/cli/cmd/sandbox.ts`、`packages/sdk/js/`（生成）、`packages/overlay/src/{services/permission-mode.ts,components/ComposerPermissionControl.tsx,i18n/{zh-CN,en-US}.json}`、架构文档 `specs/current/architecture/{05-config,capability-search-runtime,security-permission}.md`。
- **正向契约测试**：
  - 新增 `test/runtime/profile-tool-surface-inheritance.test.ts`：验证 `composeRuntimeProfile({ id: "review-minimal", base: "cli-minimal" })` 与 `cli-minimal` 产出完全相同的 7 工具集合；验证 `includeTools` / `excludeTools` / `allowlist` 声明式覆盖与角色授权边界守卫。
  - 新增 `test/security/three-axis-policy-decoupling.test.ts`：
    1. 固定 `sandbox`（默认 `workspace-write`）时切换 `permission_mode`（`ask` / `workspace_auto` / `full_access`），验证 `Sandbox.resolvePolicy` 的 `mode` 与 `allowNetwork` 严格不变且 `ConversationCapability.harnessGrants` 严格不变。
    2. 验证 `security_preset: "auto"` 展开为 `permission_mode: "workspace_auto"` + `sandbox.mode: "workspace-write"` + `allow_network: false`；在 `workspace_auto` 下，工作区 `edit`/`write` 与只读 AST Shell 自动放行，OS 内核沙箱下 `standard` 工作区 Shell 自动放行、Windows `degradedShellOnHost` 下暂停审批，越界读写/网络/MCP/破坏性命令/提权均暂停审批。
    3. 验证显式 `sandbox.allow_network: true` 或 `permission_mode: "ask"` 精准覆盖预设单字段。
  - 按新契约更新 `test/sota-wave3-harness-ergonomics-p0.test.ts`、`test/sota-wave4-streaming-reads-profiles-calendar.test.ts`、`test/runtime/extension-host.test.ts`。

---

## 6. 公共契约、数据、文档、验证与风险总览

### 6.1 公共契约与持久化变更矩阵

| 契约面 | 涉及阶段 | 变更性质 | 迁移 / 兼容策略 |
|---|---|---|---|
| `Session.fork` / `SubagentRuntime.fork` | Phase 1 | 新增可选 `directory`、`permission` 参数；非 side-chat 默认 `original.directory` | 向后兼容，零 DB 迁移 |
| `delegate_agent` & `HarnessOp.subagent` | Phase 1 | 新增 `action: "discard"`；`cancel` 不再删树；返回 `commits` / `state` | 旧会话缺 `baseHead` 时保守保留，零 DB 迁移 |
| `Config.PrimaryAssistantCapabilities` | Phase 2 | 演进为 `{ skills: { policy, enabled, disabled }, mcp_servers: { policy, enabled, disabled } }` | canonical-file owner 内幂等自动迁移旧 `skill_refs`/`mcp_server_refs`，零用户数据损失 |
| `GET/PATCH /{chat,work}/capability` & SDK | Phase 2 | 返回生效集合与逐项来源；支持三态与维度策略更新 | 同步重生成 OpenAPI 与 SDK，并更新 Overlay 设置面板 |
| `RuntimeContextMetadata.kind` | Phase 2 | 新增 `"skills_catalog"`（新写入唯一格式） | Schema 保留读取历史 `"skills_delta"`，零 DB 迁移 |
| `PromptCatalog` / `composeSystemPrompt` | Phase 3 | 三层组装（Core + 互斥 Role + Capability-Bound） | 保留 `config.prompt.core_header` 与 `config.agent.*.prompt` 语义 |
| `RuntimeProfile` | Phase 4 | 新增声明式 `toolSurface` 字段 | 内置与组合档案自动携带；`routineToolRefs` 接收 `RuntimeProfile` |
| `PermissionMode` & `Sandbox.resolvePolicy` | Phase 4 | `PermissionMode` 新增 `"workspace_auto"`；移除 `resolvePolicy` 的 `permissionMode` 参数 | SQLite `text` 列零 DDL 迁移；历史 `full_access`/`ask` 账本原样可读 |

### 6.2 风险与未知项（诚实声明）

1. **现有 `permission_mode: "full_access"` 用户的默认沙箱出站网络变化（Phase 4）**：
   - 解耦后，若用户仅配置 `permission_mode: "full_access"`（未配置 `security_preset: "full-access"` 且未显式配置 `sandbox.allow_network: true`），默认 `workspace-write` 沙箱将默认锁定出站网络（`allow_network: false`），需要出站网络的命令需通过 `sandbox_permissions: "require_escalated"` 或配置 `sandbox.allow_network: true` / `security_preset: "full-access"`。这是 Codex 风格安全解耦的预期收益，但也属于最明显的默认行为变化，必须在发布日志与文档中明确告知（见 §7 决策 C）。
2. **商业模型实测效果尚未覆盖（未知项）**：
   - 当前调查与单元测试均基于受控本地流式 Provider / `MockLanguageModelV3`，Phase 3 提示词瘦身与 Phase 2 技能替换目录在真实商业模型（GPT-5/6、Claude、DeepSeek）上的首轮/多轮遵循率与缓存命中率需在落地后通过隔离真实 Provider 抽样验证。
3. **Windows 临时工作树文件锁**：
   - 如原调查所述，Windows 下子进程未彻底退出时删除工作树会触发 `EBUSY`/`EPERM`。Phase 1 的 `discardSubagentWorktree` 通过先 `cancelManagedRun` 并等待子句柄 + `Instance.dispose()` 收敛后再删树来缓解，但在外部进程仍占用句柄时仍须返回明确诊断错误并保留 `worktreeState: "active"`，绝不静默伪称已删除。

### 6.3 阶段收口必须运行的检查清单

每阶段完成代码与聚焦正向测试后，必须依次执行：

1. 对应阶段聚焦 `bun test`（含本地受控流式 Provider 端到端用例，覆盖真实 `SessionPrompt` 循环）。
2. `bun run typecheck`
3. `bun run check:module-topology`
4. `bun run check:dead-code`
5. 涉及路由/SDK 时：`bun run api:routes-check`、`bun run docs:check`
6. 涉及架构文档/索引时：`bun run check:architecture-index`
7. 涉及 Overlay UI（Phase 2 设置面板与对话流折叠卡、Phase 4 权限控件）时：启动隔离开发模式，人工可见浏览器打开 `http://localhost:<port>/ui` 进行真实交互并查看中英文截图确认。

---

## 7. 已锁定设计决策与端到端验收记录

4 项关键设计决策均采用推荐方案并已全量落地：

1. **决策 A（Phase 1 / P0-2）**：工作树在 `completed`、`cancel`、`aborted`、`error` 下均保持 `"active"` 不自动删除，仅在显式 `discard`（归类 `destructive`）或会话删除时回收。
2. **决策 B（Phase 2 / P0-3）**：原生 Chat/Work 的 `skills.policy` 与 `mcp_servers.policy` 默认均为 `"auto"`，与 `permission_mode` 彻底解耦。
3. **决策 C（Phase 4 / P1-8）**：`PermissionMode` 扩展为 `"full_access" | "workspace_auto" | "ask"`（零 SQLite DDL 迁移），`security_preset: "auto"` 映射为 `workspace_auto` + `workspace-write` + `allow_network: false`（Windows `degradedShellOnHost` 下诚实保留 Shell 写命令审批）；`Sandbox.resolvePolicy` 彻底移除 `permissionMode`。
4. **决策 D（Phase 3 / P1-7）**：`coding` / `chat` / `work` 统一组合 `Layer 1 (core_header) + Layer 2 (互斥角色身份) + Layer 3 (按 Revision-0 能力装配工具指导)`，使 `config.prompt.core_header` 全局生效且 `config.agent.*.prompt` 精准替换 Layer 2。

### 端到端实测数据（2026-12-13）

- **流式 Provider 提示词与工具面实测**：
  - `cli-minimal`（`coding`）：系统提示词由 `22,724` 字符降至 `15,837` 字符（**-30.3%**），工具严格为 7 个（`bash`/`edit`/`glob`/`process`/`read`/`search_code`/`write`），零 `websearch` / `capability_search` / `delegate_agent` / `todo` 无效指导。
  - `review-minimal`（`composeRuntimeProfile({ id: "review-minimal", base: "cli-minimal" })`）：与 `cli-minimal` 完全一致（**7 工具、`15,837` 字符**，原实现跳变至 17 工具）。
  - `work`（`studio-full`）：系统提示词由 `36,756` 字符降至 `32,032` 字符，零 `You are the \`coding\` agent` 身份与零软件工程/代码规范段落。
  - `chat`（`studio-full`）：独占 `# Right-sidebar Chat boundary` 身份，零 `You are the \`coding\` agent` 身份。
- **全仓静态与拓扑门禁**：
  - `bun run --cwd packages/sdk/js build` 与 `bun run docs:api`（362 ops, 26 groups）重生成通过；
  - `bun run typecheck`（8/8 包零错误）、`bun run check:module-topology`（1,215 模块、6,459 运行边、9 条单向导入约束通过）、`bun run check:dead-code`（knip 零死代码）、`bun run api:routes-check`（36 文件通过）、`bun run docs:check`、`bun run check:control-lease-owners`、`bun run check:package-topology`、`bun run check:architecture-index` 全量通过。
- **聚焦正向契约测试（17 文件共 76 项测试全通过）**：覆盖真实 Git worktree + `fork_context` 隔离、分离 HEAD 提交保全与 `cancel`/`resume`/`discard`、单技能开关与旧配置无损迁移、跨轮次与同轮中段 `<available_skills_update>`（`system[0]` 字节恒等）、三层提示词装配、`RuntimeProfile.toolSurface` 继承、三轴策略解耦与 `workspace_auto` 账本审计。
- **可见 GUI Web UI 中英文视觉复核（Node.js Playwright `headless: false`，隔离实例 `http://127.0.0.1:43912/ui/`，0 console/page error）**：
  - `en-US` 与 `zh-CN` 均通过真实页面点击交互与人工逐图复核：设置页 `Default authorization` / `默认授权方式` 三档切换（`Ask me | Workspace auto | Full access` / `先询问 | 工作区自动 | 完全访问`）、Composer 权限下拉菜单、设置页 `Work` / `通用工作` 能力面板（`Auto-authorize | Explicit only` / `自动授权 | 仅显式授权`、勾选态与真实生效集合一致、关闭单个 `research-report` 仅该项转为 `Explicitly disabled` / `已显式禁用` 并显示 `Reset` / `恢复默认` 而其余技能与 `browser`/`computer` 连接不受影响），以及对话流内 `Runtime context · Available skills updated` / `运行时上下文 · 可用技能目录已更新` 展开卡片。
