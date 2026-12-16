# HUD 上下文组成（Context Composition）诊断组件与全链路精确归因方案

> 日期：2026-12-16
> 范围：`packages/opencorvus/src/session/context-diagnostics.ts`、`packages/sdk`、`packages/overlay/src/services/session-context.ts`、`packages/overlay/src/utils/floating-status-telemetry.ts`、`packages/overlay/src/components/FloatingStatusHud.tsx`、`packages/overlay/src/styles/surfaces/floating-status-hud.css` 及中英双语词典

---

## Recall

- **用户原始要求**：
  - “帮我在hud做一个显示context组成的组件，包括用户，系统，skill，tool，子agent（按照不同子agent统计）等等，先调查现状再思考所有涉及的方面，防止有遗漏和bug”
  - 后续视觉比例与配色演进要求：“按照上下文长度限制真实按比例绘制，也就是把空闲的上下文长度也画出来，然后调整配色，没使用的上下文用灰色”
- **验收指标**：
  1. HUD 上下文环形仪表（`ContextMeter`）及其弹出面板完整呈现当前活跃上下文窗口（Active Context Window）的精确组成，覆盖 **系统（`system`）**、**用户（`user`）**、**助手与推理（`assistant`）**、**压缩摘要（`compaction`，存在压缩时展示）**、**Skill（`skill`，含挂载目录/Schema 与按具体已加载 Skill 统计）**、**Tool（`tool`，含工具定义 Schema 与按具体工具调用/输出统计）**、**子 Agent（`subagent`，按不同子 Agent 逐个统计主窗口注入量与各自独立上下文/步数/总 Token）**。
  2. 严格满足**互斥完备分桶不变量（Partition Invariant）**：活跃上下文各分类 Token 之和严格等于总活跃上下文 Token（使用最大余数法 Hamilton Apportionment 消除四舍五入漂移），零重复计费、零黑洞遗漏。
  3. 修复现有 HUD `ContextMeter` 调查中发现的 4 项真实缺陷（子 Agent `latestPrompt` 污染父窗口读数、单 `Message.Assistant` 多步 `step-finish` 累加虚高、压缩完成瞬间读数残留压缩前输入、消息/子 Agent 状态更新时 `contextRefreshTarget` 漏刷）。
  4. 通过聚焦正向单元测试、`check:css-tokens`、`check:i18n`、`check:module-topology`、`api:routes-check`、`docs:check`、`check:architecture-index`、`typecheck`、`build` 以及真实可见浏览器（中/英 × 深色/浅色 × 展开钻取）视觉验收。
- **硬约束（`AGENTS.md`）**：
  - 单一事实源：复用并升级现有 HUD `ContextMeter` 与 `GET /session/:sessionID/context`（`SessionContextDiagnostics`），不新建平行路由或第五枚冗余上下文胶囊。
  - 模块拓扑与零 N+1：遵守 `check:module-topology` 无环约束；子 Agent 统计使用分块批量 SQL 聚合，禁止对子会话逐个全量水合 `Session.messages`。
  - 界面规范：100% 接入 `zh-CN` / `en-US` 双语；仅消费 `design-language.css` 与 `dark.css`/`light.css` 对称语义设计令牌；禁止任何 DOM/UI 自动化测试，采用 Node.js 启动可见浏览器人工视觉复核。
  - 工作区安全：保留所有既有未提交无关改动，仅提交本任务相关文件并按规范同步推送。
- **已读资料与全仓搜索结果**：
  - `specs/records/2026-12/2026-12-10-floating-kv-status-bar.md`、`specs/current/architecture/07-panel.md`
  - HUD 与前端遥测：`packages/overlay/src/components/FloatingStatusHud.tsx`、`packages/overlay/src/utils/floating-status-telemetry.ts`、`packages/overlay/src/utils/format-usage.ts`、`packages/overlay/src/utils/turn-usage.ts`、`packages/overlay/src/services/tree-writer.ts`、`packages/overlay/src/services/session-context.ts`、`packages/overlay/src/store/conversation-agents.ts`、`packages/overlay/src/utils/subagent-presentation.ts`、`packages/overlay/src/styles/surfaces/floating-status-hud.css`
  - 后端上下文与提示词装配：`packages/opencorvus/src/session/context-diagnostics.ts`、`packages/opencorvus/src/session/llm.ts`、`packages/opencorvus/src/session/prompt-assembler.ts`、`packages/opencorvus/src/session/system.ts`、`packages/opencorvus/src/session/request-budget.ts`、`packages/opencorvus/src/session/context-budget.ts`、`packages/opencorvus/src/session/message.ts`、`packages/opencorvus/src/session/runtime-context.ts`、`packages/opencorvus/src/session/runtime-context-part.ts`、`packages/opencorvus/src/session/observation-micro-compaction.ts`、`packages/opencorvus/src/runtime/agent-loop.ts`、`packages/opencorvus/src/runtime/turn-budget.ts`
  - Skill / Tool / 子 Agent 谱系：`packages/opencorvus/src/tool/skill.ts`、`packages/opencorvus/src/tool/delegate-agent.ts`、`packages/opencorvus/src/session/background-wakeup.ts`、`packages/opencorvus/src/orchestrator/tools.ts`、`packages/opencorvus/src/orchestrator/task-event.ts`、`packages/opencorvus/src/agent/dispatch-adapter-contract.ts`、`packages/opencorvus/src/panel/action-ids.ts`、`packages/opencorvus/src/engine/store.ts`、`packages/opencorvus/src/session/index.ts`（`Session.fork`）

---

## 一、现状深度调查与四项既有缺陷根因分析

### 1. 现状功能缺口
1. **HUD `ContextMeter` 弹层内容重复且无组成视图**：当前点击 HUD 右侧环形仪表 `[◯ 21%]`，弹层仅展示 `缓存读取 / 未缓存输入 / 缓存写入`（与左侧 `UsagePill` 完全重复），无法回答“当前上下文窗口里究竟装了多少系统提示词、用户消息、Skill、Tool Schema/输出、子 Agent 交接内容，以及各个子 Agent 各自消耗了多少上下文”。
2. **`SessionContextDiagnostics` 仅扫描全历史字符数，缺失活跃窗口语义**：
   - `SessionContextDiagnostics.inspect(sessionID)` 直接遍历 `Session.messages({ sessionID })` 全量历史，**未经过 `Message.filterCompacted` 压缩边界裁剪**，导致已被压缩淘汰的旧轮次仍被计入；
   - 未读取 `SystemPrompt.activePrefix(sessionID)` 持久化的 `system0` 与 `tools` Wire Schema，对系统提示词、项目记忆、`<available_skills>` 目录和常驻/动态暴露的工具 Schema 完全失明；
   - 未区分 `role: "user"` 消息中的真实用户输入与宿主注入块（`isHostRuntimeContextPart`、`kind: "control"`、`author: "subagent"` 后台子代理唤醒、`author: "process"` 后台进程唤醒、`author: "orchestrator" | "goal-controller"` 宿主控制唤醒）；
   - 未区分 `skill`/`mission_skill`/`skill_market`、子 Agent 调度/读取工具与普通业务工具，也未统计子 Agent 会话树（`delegate_agent`、专家团 Worker、Mission 子 Task）。

### 2. 调查发现的四项既有 Bug 与根因
1. **子 Agent 运行污染主会话 `ContextMeter` 读数（现象：主窗口占用率在子代理执行时骤降跳变）**：
   - **触发点与根因**：`tree-writer.ts` 将所有会话（含子 Agent 会话卡片）汇入 `cardTreeStore.usageAggregate`；`latestPromptUsage` 仅按全局 `orderKey` 取最新一条请求。当子 Agent（独立小窗口如 `8K`）比父会话（如 `140K`）后发请求时，`cardTreeStore.usageAggregate.latestPrompt` 被替换为子 Agent 的 `8K`，导致主 HUD 上下文环从 `70%` 骤降为 `4%`。
   - **根治方案**：`ContextMeter` 的主上下文窗口数据严格锚定当前对话目标会话（`resolveConversationContextSessionTarget` 解析出的直接会话或 Task `orchestrator` 会话），优先采用后端 `sessionContext().composition` 权威活跃窗口读数；首帧未返回前的本地回退也只读取目标 `sessionID` 自身卡片的 `latestPrompt`。
2. **单 `Message.Assistant` 多步执行导致上下文窗口虚高翻倍**：
   - **触发点与根因**：`SessionProcessor` 在同一 `Message.Assistant` 内跨多步流式调用时，会将每步的 `usage.tokens` 累加进 `assistantMessage.tokens`（计费总和），而单次请求的真实上下文窗口大小记录在最后一个 `step-finish` Part 的 `part.tokens`（参见 `turn-budget.ts` 的 `lastRequestTokenUsage`）。旧逻辑直接读 `msg.info.tokens`，在多步合并消息下把 $N$ 步输入累加当作单次窗口体积。
   - **根治方案**：锚点步骤的实测请求输入严格通过 `lastRequestTokenUsage(msg)`（取末尾 `step-finish` 的单次请求 `input + cache.read + cache.write`，无 `step-finish` 时回退单步 `msg.info.tokens`）提取，并叠加该锚点步生成后留存在活跃窗口内的输出/工具结果增量。
3. **上下文压缩（Compaction）刚完成时读数残留压缩前峰值**：
   - **触发点与根因**：`msg.info.summary === true` 的压缩摘要消息在生成时，其 `tokens` 记录的是喂给压缩器的**压缩前旧历史输入**（例如 `180K`）。压缩完成后、下一轮正常对话尚未发起前，若将 `summary === true` 消息当作 `latestStep` 校准活跃窗口，会把已缩减至 `~12K` 的窗口误标为 `180K`。
   - **根治方案**：实测校准锚点仅选取**活跃压缩窗口内（`activeMessages` 中位于最新压缩检查点之后）的最新非摘要（`summary !== true`）助手步骤**；刚完成压缩尚未产生新步骤时，直接使用压缩后活跃块（`system + tools + compactionSummary + retainedTail`）的精确结构估算值。
4. **同消息工具结算与子 Agent 进展不触发 `sessionContext` 刷新**：
   - **触发点与根因**：`FloatingStatusHud.tsx` 的 `contextRefreshTarget` 仅比较父会话 `messageIDs` 列表。助手消息在流式开始时即创建 ID（此时 `tokens = 0`、工具未完成），工具执行完毕写入输出与 `tokens` 或子 Agent 在子会话中推进时，父会话 `messageIDs` 不变，导致 HUD 长期停留在首帧空快照。
   - **根治方案**：扩展刷新签名覆盖目标会话消息集、Token 结算修订（`usageAggregate.tokens` / `latestPrompt.orderKey`）及子 Agent 状态/活动签名，配合运行态节流与终态必刷，既零高频轮询又保证结算即同步。

---

## 二、全维度分类体系与数学不变量设计

### 1. 活跃上下文窗口（Active Context Window）精确边界
对于目标 `sessionID`：
1. **活跃前缀（Prefix）**：
   - 读取 `SystemPrompt.activePrefix(sessionID)`；若当前会话为刚创建的 `fork` / `side-chat` / `subagent` 且尚未发出首步请求，则沿 `metadata.fork.sourceSessionID`、`metadata.sideChat.sourceSessionID` 或 `SESSION_FORKED_CONTROL_KIND` 事件向源会话安全回溯继承前缀（带环检测）。
   - 从 `SessionRuntimeContext` 读取最新 `skill_surface_baseline`（`stable_section` 与 `baseline_entries`）及 `active_prefix_snapshot` 中的 `project_memory_range`，在 `system0` 中做精确子串定位（若未命中 `stable_section` 则回退匹配 `<available_skills>...</available_skills>` 闭合块），将 Skill 目录从 `system0` 精确剥离至 `skill` 分桶，**绝不双计**。
2. **活跃消息序列（Active Messages）**：
   - 使用与真实 `SessionLoop` 完全一致的管线：`Message.filterCompacted(MessageStore.stream(sessionID))` $\rightarrow$ 过滤尚未投递进模型的排队输入（`!Message.isPendingInput(msg)`） $\rightarrow$ 应用历史微压缩收据 `SessionObservationMicroCompactor.projectLatchedReceipts(sessionID, messages)`。

### 2. 七大互斥完备一级分类（Partition Invariant）
活跃窗口内的每一个字节与多模态附件严格归入以下 **唯一** 一级分类（6 个常驻核心分类 + 1 个按需出现的 `compaction` 分类）：

| 分类键 (`key`) | 界面名称（中 / 英） | 精确归因范围（互斥零重叠） | 钻取明细（Sub-breakdown） |
| --- | --- | --- | --- |
| `system` | 系统 / System | `system0`（扣除已剥离的 Skill 目录段，细分核心/指令提示词与 `MEMORY.md` 项目记忆）+ 宿主注入运行时上下文（`calendar`、`project_memory`、`continued_user_input`、`ephemeral_handles_context`）+ 宿主控制消息（`kind: "control"`、`source: "system"`、`author` 为 `orchestrator`/`goal-controller`/`hook`/`compaction`/`OpenCorvus runtime recovery` 的非用户指令）+ 助手诊断标签 | 核心与指令、项目记忆、运行时控制 |
| `user` | 用户 / User | 真实用户（及外部渠道触发器、父级委托给当前受检子会话的任务输入）发送的文本与上传的多模态文件/图片/PDF（按 `RequestBudget.estimateMediaPartTokens` 计入多模态权重） | 活跃用户消息条数、文本 vs 附件媒体 |
| `assistant` | 助手 / Assistant | 活跃非摘要助手消息的回复正文（`text`）、引用源（`source-url`/`source-document`/`source-file`）与保留在窗口内的思维链（`reasoning`） | 回复正文 Token、思考推理 Token、活跃步数 |
| `compaction` | 压缩摘要 / Compaction | 活跃压缩检查点的摘要交接消息（`CompactionHandoff.isValidSummaryMessage`，仅计算实际送入模型的 `compactionContinuationTextParts`）；仅在 `tokens > 0` 或 `compactionCount > 0` 时展示 | 压缩次数、摘要占用 Token |
| `skill` | Skill / Skills | `system0` 中的 Skill 策略与 `<available_skills>` 目录 + 会话中 `skills_catalog` 动态更新块 + `skill`/`mission_skill`/`skill_market` 工具定义 Schema + 上述工具的调用入参、`<skill_content>`/`<skill_file>` 输出与附件 | 挂载 Skill 总数、目录/定义开销、**按每个已加载 Skill 名称聚合**（调用次数、支持文件加载数、Token、占比） |
| `tool` | Tool / Tools | 除 Skill 类与子 Agent 协调类以外的所有常驻及动态暴露工具（含 MCP 工具）的 Schema 定义 + 工具调用入参 + 经 `contextPruning` 裁剪后的活跃输出/错误文本/工具多模态截图附件 + `author: "process"` 后台进程/持久 Shell 唤醒回执 + `source: "mcp_app"` 上下文 | 暴露工具 Schema 数与开销、**按具体工具聚合 Top 列表**（调用次数、错误数、活跃 Token、占比） |
| `subagent` | 子 Agent / Subagents | 主会话中子 Agent 协调工具（`delegate_agent`、`dispatch_agent`、`dispatch_agents`、专家团阶段派发器、`read_agent_message`、`cancel_subagent`、`respond_agent_coordination`、Mission 的 `panel_*_task*`）的 Schema 定义 + 派发入参与返回 Handoff/摘录输出 + `author: "subagent"`（`<background_subagent_settled>`）后台子代理完成回执 | **按不同子 Agent 实例逐项统计**（见下节双维模型） |

### 3. 子 Agent 双维统计模型（「主窗口注入量」vs「子 Agent 独立上下文」）
为彻底防止将子 Agent 隔离窗口误加进父窗口上限（导致父窗口虚报 >100%），同时完整呈现每个子 Agent 的资源消耗，每个子 Agent 条目（`SubagentContextBreakdown`）同时提供正交双维指标：
1. **身份与状态**：
   - `sessionID`（Mission 子任务无会话时为 `task:<taskID>`）、`agentID`（如 `architect`、`build`、`explore`、`coding`）、`kind`（`SessionKind`）、`title`（对 `delegate_agent` 自动提炼委托任务标题，对同角色多实例提供稳定区分）、`status`（`running` | `completed` | `error` | `idle`）、`model`（`providerID/modelID`）。
   - **严格排除非子代理分支**：`Session.fork` 的用户分支（`purpose: "fork"`）与侧边对话（`purpose: "side-chat"` / `metadata.sideChat`）以及 `root`/`system` 内部会话绝不计入子 Agent。
   - **全模式覆盖**：
     - `coding` / `chat` / `work`：递归采集 `parent_id` 子会话树中的所有委托子 Agent；
     - 专家团 `Task`（当受检会话为 `orchestrator` 或 `root`）：采集该 Task 下除受检会话自身与 `root`/`system` 外的所有专家/Worker 会话，并结合 `dispatch_lineage`（`ToolPartRequestTable` / `callID` $\rightarrow$ `sessionID`）精确归因每次派发与 `read_agent_message` 在主窗口内的 Handoff Token；
     - `Mission`（`kind: "mission"`）：通过 `listMissionTaskRoots` 采集 Mission 创建的所有子 `Task` 及其子会话树聚合指标，并将 `panel_*_task*` 调用按 `task_id` 精确归因。
2. **维度 A — `parentContextTokens`（注入主上下文 Token）**：该子 Agent 的派发指令、返回 Handoff、消息摘录与后台唤醒在**当前父会话活跃窗口**中占用的 Token（参与父窗口 100% 分桶构成）。
3. **维度 B — `ownContextTokens` & `totalTokens` & `steps`（子 Agent 独立窗口与累计消耗）**：
   - `ownContextTokens`：该子 Agent 自身最新一步的活跃上下文窗口大小（批量 SQL 读取最新非摘要助手消息及其末尾 `step-finish` 计算，零 N+1 全量消息水合）；
   - `totalPromptTokens`、`outputTokens`、`totalTokens`、`cacheReadTokens`、`cacheHitRatePct`、`steps`：该子 Agent 在其独立生命周期内的步数、总消耗与自身 KV 缓存命中率。

### 4. 锚点校准与最大余数法（Hamilton Apportionment）
1. 在 `activeMessages` 中定位最后一个拥有正实测单步输入（`anchorPromptTokens > 0`）的**非摘要**助手消息 `anchorAssistant` 及其最后一个 `step-finish` 边界：
   - **锚点前切片（Pre-anchor）**：`activePrefix`（`system` + `tools`）+ `anchorAssistant` 之前的活跃消息（以及 `anchorAssistant` 内早于最后一个 `step-start` 的前置步骤）。
     - 当 `hasActivePrefix === true` 时，按各块的无舍入脚本密度权重（`Token.weightCounts` + 多模态固定 Token 权重）等比缩放至实测 `anchorPromptTokens`；
     - 当旧历史会话缺失 `activePrefix`（`hasActivePrefix === false`）且 `anchorPromptTokens > preAnchorRawTokens` 时，未记录的前缀差额 `anchorPromptTokens - preAnchorRawTokens` 归入 `system`，防止将未记录的系统/工具前缀错误放大到 `user` 消息上。
   - **锚点后增量（Post-anchor Delta）**：`anchorAssistant` 最终步新产生的活跃内容（若未被裁剪且单步无后续工具结果，优先采用实测 `outputTokens` 按正文/推理解析权重分配，否则采用精确脚本密度估算）+ `anchorAssistant` 之后的任何新工具输出或尚未结算的新消息。
2. 所有分类与子项通过 **最大余数法（Largest Remainder Method）** 取整，严格保证：
   - $\sum_{c \in \text{categories}} c.\text{tokens} === \text{composition.totalTokens}$
   - $\sum_{c \in \text{categories}} c.\text{sharePct} \approx 100\%$（`totalTokens === 0` 时全为 `0`）。
3. 同时利用目标模型与有效配置通过 `ContextBudget.capacity` 解析权威 `contextLimitTokens`（模型原始 `limit.context` 或 `limit.input`）与 `usableLimitTokens`（扣除输出预留与 `max_context_tokens` 后的可用输入上限），随报告一并返回前端，消除前后端模型上限不一致。

---

## 三、HUD 界面与交互设计（对齐 Corvus Studio / `dsh` 极简美学）

1. **零新增顶层噪音**：保持 `.oc-composer-dock` / `.oc-global-dock` 现有的四控件单行布局（`持续目标` · `轮步活跃` · `Token/KV 命中` · `上下文环 ContextMeter`）。
2. **升级 `ContextMeter` 浮窗（`.oc-ctx-dialog`）为完整「上下文组成」诊断面板**：
   - **顶栏**：左侧标题 `上下文组成`（`Context composition`）+ 占用百分比徽标（如 `33%`，超阈值语义着色），右侧精确紧凑读数 `~65.1K / 200K`（悬浮 `title` 展示千分位精确整数与压缩触发水位）。
   - **按上下文总上限真实比例绘制的分段条（含灰色空闲段）**：
     - 当模型上下文上限 `limitTokens` 已知时，整条进度槽严格对应 `denominator = Math.max(limitTokens, usedTokens)`（100% 总容量比例尺）：各已用分类（`系统`、`用户`、`助手`、`压缩摘要`、`Skill`、`Tool`、`子 Agent`）按各自占总上限的真实比例从左向右依次绘制，剩余未使用的上下文容量（`freeTokens = Math.max(0, limitTokens - usedTokens)`）以**中性灰色段（`free`）**绘制在右侧末端，直观反映已用占比与剩余空间；仅当自定义模型未知总上限时回退为活跃已用比例尺。
     - 条形段从左至右的顺序与下方列表从上至下的顺序完全一致，消除视觉对照跳转。
   - **专属对称色板（已用全彩色相 × 未使用纯中性灰）**：
     - 在 `dark.css` 与 `light.css` 对称声明上下文组成语义令牌：`--oc-ctx-system`（靛蓝 Indigo）、`--oc-ctx-user`（翠绿 Emerald）、`--oc-ctx-assistant`（珊瑚粉 Rose）、`--oc-ctx-compaction`（青碧 Teal）、`--oc-ctx-skill`（兰紫 Purple）、`--oc-ctx-tool`（天蓝 Sky）、`--oc-ctx-subagent`（琥珀金 Amber），以及专用于未使用容量的纯中性灰 `--oc-ctx-free` 与槽底 `--oc-ctx-track`，彻底避免已用分类（如 `系统` 或 `助手`）与灰色空闲空间产生色彩混淆。
   - **一级组成清单（常驻 6 核心项 + 按需 `压缩摘要` + 灰色 `空闲` 容量行）**：
     - 每行左起：语义色块（`8×8px`）+ 分类名 + 紧凑计数摘要（如 `已加载 2/8`、`6 定义 · 3 调用`、`3 个`、`距压缩 ~118.9K`）；右侧等宽对齐**占总窗口百分比 `%`**（与上方真实比例条及顶栏总占用率同分母对齐）与 `~Token` 数，悬浮可同时查看占总窗口与占已用上下文的双重比例。
     - 支持点击展开钻取明细（`系统`、`Skill`、`Tool`、`助手`、`子 Agent`）：
       - **`Skill` 展开**：展示 `目录与定义` 开销 + 每个已加载 Skill 的名称、调用次数与占用 Token；
       - **`Tool` 展开**：展示 `工具定义 Schema (N)` 开销 + 各具体工具（如 `read`、`bash`、`search_code`）的调用次数与活跃窗口占用 Token；
       - **`子 Agent` 区域（当存在子 Agent 时默认展开，支持折叠）**：逐行展示每个不同子 Agent 的实时状态点、角色/任务标识、**`注入 ~X.XK`**（占父窗口体积）与 **`独立窗 ~Y.YK · N 步`**（子代理自身上下文峰值与步数，悬浮可看累计总 Token 与缓存命中率）。
   - **滚动与尺寸安全**：面板宽度 `min(calc(396px * var(--ui-scale)), calc(100vw - var(--ui-gap-3xl)))`，最大高度自适应视口安全区并启用内部平滑滚动，绝不遮挡输入框或溢出顶栏。

---

## 四、涉及文件与实施验证清单

1. **规格与索引**：
   - `specs/records/2026-12/2026-12-16-hud-context-composition.md`
   - `specs/records/2026-12/README.md`、`specs/README.md`
2. **后端与 SDK**：
   - `packages/opencorvus/src/session/system.ts`（`activePrefix` 投影 `projectMemoryRange`）
   - `packages/opencorvus/src/session/context-diagnostics.ts`（活跃窗口组成归因、Skill/Tool/System 精确切片、子 Agent 批量 SQL 双维统计、Hamilton 整数校准、CLI `formatReport` 同步升级）
   - `packages/opencorvus/src/server/routes/session.ts`（更新 `GET /:sessionID/context` OpenAPI 描述）
   - `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/*`（通过 `bun run --cwd packages/sdk/js build` 与 `bun run docs:api` 自动生成）
3. **前端 Overlay**：
   - `packages/overlay/src/services/session-context.ts`
   - `packages/overlay/src/utils/floating-status-telemetry.ts`
   - `packages/overlay/src/components/FloatingStatusHud.tsx`
   - `packages/overlay/src/styles/cascade/dark.css`、`packages/overlay/src/styles/cascade/light.css`
   - `packages/overlay/src/styles/surfaces/floating-status-hud.css`
   - `packages/overlay/src/i18n/zh-CN.json`、`packages/overlay/src/i18n/en-US.json`
4. **测试与检查**：
   - `packages/opencorvus/test/session/context-composition-diagnostics.test.ts`
   - `packages/overlay/test/floating-status-telemetry.test.ts`
   - 执行：`bun run check:architecture-index`、`bun run check:module-topology --index`、`bun run api:routes-check`、`bun run docs:check`、`bun run --cwd packages/overlay check:css-tokens`、`bun run --cwd packages/overlay check:i18n`、`bun run typecheck`、`bun run --cwd packages/overlay build`
   - 真实可见 GUI 验收：以 Node.js Playwright（`headless: false`）连接独立开发实例 `/ui`，在中/英 × 深/浅主题下对含系统、用户、已加载 Skill、多类 Tool、多个不同子 Agent 的真实会话交互展开 HUD 上下文组成浮窗并截图人工复核。
