# 对标 SOTA Harness 的会话分支（Session Fork）架构设计与端到端实现方案

> 日期：2026-12-14
> 范围：`packages/transport-protocol`、`packages/opencorvus`（`Session.fork` 核心谱系与边界闭合、键值缓存连续性、`HarnessProtocol`、HTTP 路由、CLI、`WorkLedger` 投影、删除保留守卫）、`packages/sdk`、`packages/overlay`（顶栏/侧边栏/轮次级分支、双向谱系导航、`/fork` 命令、命令面板与中英双语本地化）

---

## Recall

### 1. 用户原始要求
- 2026-12-14：「帮我设计一个fork会话的功能，参考sota harness设计和实现，最后端到端验收」

### 2. 验收指标
1. **SOTA（State of the Art，当前最优技术水平）Harness 核心语义闭环**：
   - **独立根会话身份与类型化分支谱系（`SessionForkLineage`）**：普通会话分支（`purpose: "fork"`）作为独立根会话（`parentID: undefined`）落盘，与执行子代理父子边（`purpose: "subagent"`，保留 `parentID`）严格解耦；分支会话继承源会话的对话体验身份（`chat` / `work`）、配置覆盖层（`configOverlay`）与权限规则（`permission`），支持独立修改模型/沙箱配置、独立删除且绝不污染源会话消息流。
   - **多粒度确定性分支边界**：同时支持全量分支（`full`）、包含指定轮次/消息的闭合检查点分支（`throughMessageID`，自动闭合收纳中途引导输入 `acceptedInputMessageIDs` 与依赖完备的压缩检查点）、指定消息前截断分支（`messageID`）以及运行中源会话的已结算安全边界（`settledOnly`）；同步修复 `SessionRewind.rewindAndFork` 文件回滚与对话分支的边界对齐。
   - **Byte-0 键值缓存（Key-Value Cache，KV Cache）前缀恒等与路由分片亲和**：
     - 复制 `capability_search` 工具结果时重映射 `CapabilityRevealReceiptV3.occurrence_id`，保证分支首轮 `Byte-0 tools` 动态能力清单零丢失；
     - 复制历史消息（`preserveCreated: true`）时禁止跨午夜补写合成 `<current_time_reminder>`，保持历史转录逐字节恒等；
     - 在同一 SQLite（轻量级关系型数据库）写事务内继承当前压缩窗口内的 `skill_surface_baseline`、`project_memory_baseline` 与重映射部件标识符（Identifier，ID）后的 `observation_micro_compaction` 观察微压缩掩码，并写入 `session_forked` 审计控制事件；
     - 模型传输层（`LLM` / `ProviderTransform`）为分支及分支子代理复用谱系根 `cacheAffinityKey` 作为 `promptCacheKey` / `prompt_cache_key`，确保 OpenAI / Azure / OpenRouter / Venice 命中同一热缓存分片（同时在审计请求头保留真实 `sessionID`）。
   - **会话状态与物理隔离能力**：
     - 待办清单（`TodoStore`）按分支截断点精确回溯恢复至目标轮次状态；
     - 删除被分支引用的祖先会话时，跨代引用检查（`hasIndependentCopiedHistoryReference`）自动转为墓碑保留（`tombstoned`），确保后代分支仍能回读完整截断工具输出原件；
     - 支持可选物理隔离 Git 工作树分支（`isolation: "shared" | "worktree"`），复用 `Worktree.create` 与 `Project.addSandbox` 创建独立分支工作目录，失败自动清理零残留。
2. **全表面一致性交付**：
   - 协议与应用程序编程接口（Application Programming Interface，API）：`HarnessOp.fork`、`POST /session/:sessionID/fork`、`GET /session/:sessionID/forks`、软件开发工具包（Software Development Kit，SDK）生成与文档同步；
   - 命令行界面（Command-Line Interface，CLI）：新增 `opencorvus session fork <sessionID>` 子命令（支持 `--through`、`--before`、`--title`、`--worktree`、`--json`），修复 `opencorvus session list` 与 `opencorvus run --fork` 可见性；
   - 用户界面（User Interface，UI）：工作账本（Work Ledger）行菜单、对话顶栏菜单、对话轮次底部操作栏（「从此处分支」/「从此处分支并编辑」）、输入框 `/fork [提示词]` 斜杠命令、全局命令面板（`Ctrl+K`）及顶栏双向分支谱系胶囊（直跳源会话与子分支列表），中英双语（`zh-CN` / `en-US`）与深浅双主题完整接入。
3. **验证与端到端（End-to-End，E2E）验收门槛**：
   - 聚焦正向后端契约测试全部通过；
   - `check:architecture-index`、`api:routes-check`、`docs:check`、`check:module-topology`、`packages/overlay` 的 `check:i18n` / `check:css-tokens` / `build` 及前后端 `typecheck` 全部通过；
   - 隔离运行环境启动真实后端开发服务并通过 `http://127.0.0.1:<port>/ui/`，在 Windows 下以 Node.js 启动可见图形用户界面（Graphical User Interface，GUI）Playwright Chromium（`headless: false`）执行真实交互、截图与人工视觉复核（覆盖整会话分支、轮次级分支、编辑重发、`/fork` 命令、双向谱系跳转、隔离工作树分支、深浅双色与中英双语，零控制台错误、零页面未捕获异常、零非预期超文本传输协议 [Hypertext Transfer Protocol，HTTP] 4xx/5xx）。

### 3. 硬约束
- 严格遵循 `AGENTS.md`：禁止新增、修改或运行任何 UI 自动化测试；不建立后备路径（fallback）、兼容双源或平行状态；保留工作区中并行任务的全部未提交更改，仅提交本任务精确差异。
- 任务（`Task`）与多步使命（`Mission`）绑定的执行会话保持既有所有权边界（继续拒绝 `session.fork` 并引导使用独立 `Side chat`），UI 仅对独立对话会话（`chat` / `work`）暴露分支入口，前后端权限契约严格一致。
- 不需要新建或修改 SQLite 表结构（全部谱系事实与控制事件均落盘于现有 `SessionTable.metadata` 与 `SessionEventTable`），零数据库迁移风险。

### 4. 已读资料与全仓搜索结果
- **权威外部 SOTA Harness 对标**：
  - **OpenAI Codex（`codex-rs` / App Server `thread/fork` / `fork_conversation`）**：将会话建模为不可变追加事件流（Rollout JSON Lines [JSONL，行分隔 JSON 格式]）与独立 `Thread` 容器；分支可在最新轮次或历史轮次边界切分，保持前缀字节恒等并通过相同 `prompt_cache_key` 亲和路由复用服务端热 KV 缓存，同时可选绑定独立 Git 工作树实现无冲突并发实验。
  - **Anthropic Claude Code（`--resume <id> --fork-session` / `/branch`）**：将对话历史视为可分叉的版本树，支持预热上下文模板（Pre-Warmed Context）反复分叉与 A/B 架构方案并行演进，新分支拥有独立会话 ID 与工作树隔离。
  - **OpenCode / Pi / Cline / Cursor**：提供消息/轮次级分支入口（助手消息后继续分支、用户消息前分支并将原提问回填输入框以便改写重发），并将代码检查点回滚（Checkpoint Rewind）与对话历史分支解耦且可在同一点组合触发。
- **全仓核心代码与架构文档审计**：
  - 架构规范：`specs/current/architecture/02-data.md`、`03-control.md`、`07-panel.md`、`07-panel-reactivity.md`、`project-memory.md`、`specs/records/2026-12/2026-12-14-harness-semantic-contracts.md`。
  - 会话与执行内核：`packages/opencorvus/src/session/index.ts`、`rewind.ts`、`harness-driver.ts`、`event-log.ts`、`runtime-context.ts`、`observation-micro-compaction.ts`、`system.ts`、`llm.ts`、`todo-store.ts`、`deletion-cleanup.ts`、`subagent-worktree.ts`。
  - 能力与配置：`packages/opencorvus/src/capability/reveal-receipt.ts`、`config/effective.ts`、`provider/transform.ts`、`worktree/index.ts`、`runtime/harness-protocol.ts`、`runtime/subagent-runtime.ts`、`tool/delegate-agent.ts`、`tool/todo.ts`、`tool/panel.ts`、`task-api/index.ts`。
  - 路由、工作账本与 CLI：`packages/opencorvus/src/server/routes/session.ts`、`right-sidebar-conversation.ts`、`work-ledger.ts`、`work-ledger/projection.ts`、`chat/session.ts`、`chat/identity.ts`、`chat/side-chat.ts`、`cli/cmd/session.ts`、`cli/cmd/run.ts`。
  - 前端工作台：`packages/transport-protocol/src/index.ts`、`packages/overlay/src/main.tsx`、`components/App.tsx`、`WorkLedger.tsx`、`ChatBubble.tsx`、`ConversationTurnControl.tsx`、`ChatComposer.tsx`、`CommandPalette.tsx`、`SideChatPanel.tsx`、`ui/Icon.lucide.ts`、`services/work-ledger.ts`、`store/card-tree.ts`、`utils/composer-command.ts`、`i18n/zh-CN.json`、`i18n/en-US.json`。
  - 既有测试：`packages/opencorvus/test/session/fork-atomic-transcript.test.ts`、`fork-interactive-artifact.test.ts`、`compaction-fork-lifecycle.test.ts`、`compaction-open-message.test.ts`、`compaction-task-authority.test.ts`、`server/side-chat.test.ts`、`harness-round3-closure.test.ts`。

---

## 一、现状深度分析与横向影响面审计

全仓检索证明仓库已具备单事务消息/交互产物复制原语 `Session.fork` 与文件回滚原语 `SessionRewind`，但在真实产品架构演进后存在 **7 项结构性断层与根因缺陷**：

### 1. 执行子代理父边（`parent_id`）与独立会话分支谱系混用（核心架构冲突）
- **可观察现象**：调用现有 `POST /session/:sessionID/fork` 或 `opencorvus run --continue --fork` 分支一个普通对话后：
  1. 分支会话在 Web/Desktop 左侧工作账本（Work Ledger）完全不可见；
  2. 打开源会话页面（`GET /session/:sourceID/conversation`）时，分支会话后续产生的消息被混入源会话时间线；
  3. 在分支会话切换模型或权限（`PATCH /session/:forkID/config`）直接抛出 `ChildSessionConfigError`；
  4. 删除源会话（`EngineService.deleteSession`）会级联取消并物理删除所有分支会话；
  5. CLI `opencorvus session list` 与 `opencorvus run --continue`（过滤 `!s.parentID`）将分支会话隐藏；
  6. 分支会话无法创建独立持续目标（`ContinuousGoal` 拒绝 `session.parent_id` 非空会话）。
- **控制流与数据根因**：
  - 在当前架构中，`SessionTable.parent_id` 已专用于**受父会话管辖的执行子会话树**（`Session.treeInProject`、`listConversationAgentSessionsForSessionTree`、`EffectiveConfig.rootSession`、`assertConfigurableRoot`、`SubagentRuntime.readPersistedManagedRuns`、`EngineService.deleteSession`）。
  - `Session.fork` 仅区分了 `side-chat` 与非 `side-chat`，在非 `side-chat` 分支中一律写入 `parentID: input.sessionID`，且丢弃了源会话的 `metadata.conversation`（`surface: "right-sidebar"`, `experience: "chat" | "work"`）、`configOverlay` 与 `permission`。
- **根治方案**：
  - 将 `Session.fork` 的 `purpose` 明确划分为三类正交语义：
    1. `"fork"`（默认，独立对话分支）：`parentID: undefined`，继承源会话 `permission`、`EffectiveConfig.overlay` 快照与 `metadata.conversation`（`experience`、`surface`、`selectedTaskID`），写入类型化 `metadata.fork`（`SessionForkLineage`）；
    2. `"side-chat"`（侧边引用问答）：保持既有 `parentID: undefined` 与 `metadata.sideChat` 契约；
    3. `"subagent"`（`SubagentRuntime.fork` / `delegate_agent(fork_context: true)` 执行子代理）：设置 `parentID: input.sessionID`，完全保留子代理树归属、子代理停靠栏展示、父配置继承与级联取消清理。

### 2. 分支截断边界单一且与 `SessionRewind.rewindAndFork` 错位
- **现象与根因**：
  - `Session.fork` 过去仅支持排他截断 `messageID`（`msgs.slice(0, cutoff)`，丢弃 `messageID` 本身及之后消息），不支持“保留至某轮助手回复结束（含其中途引导用户消息与依赖完备的压缩检查点）”的闭合边界 `throughMessageID`，也不支持同源会话多次分支时的递增序号命名（对同一源会话连续分支两次均生成 `(fork #1)`）。
  - `SessionRewind.planRewindFromMessages` 以 `targetMessageID` 为**包含边界**（仅回滚 `targetIndex + 1` 之后的文件补丁），而 `SessionRewind.rewindAndFork` 却调用排他 `Session.fork({ messageID: targetMessageID })`，导致文件状态停留在 `targetMessageID` 之后、对话历史却丢弃了 `targetMessageID` 本身。
- **根治方案**：
  - 为 `Session.fork` 增加 `throughMessageID`（包含边界，自动闭合目标助手回复的 `acceptedInputMessageIDs` 与已完成辅助检查点）和 `settledOnly`（运行态仅截取至最新已结算回复），严格校验 `messageID` 与 `throughMessageID` 互斥且目标消息必须存在（不存在时抛出明确 `NotFoundError`）；
  - `SessionRewind.rewindAndFork` 改为传入 `throughMessageID: input.targetMessageID`，使文件状态与对话上下文在同一点严格对齐；
  - 分支默认标题基于源会话既有子分支数量自动递增（`<baseTitle> (fork #<next>)`），避免重复 `(fork #1)`。

### 3. 分支首轮 KV Cache 前缀漂移与分片亲和丢失
- **四处具体根因与修复**：
  1. **动态能力回执失配**：`priorSessionRevealedCapabilities` 校验 `receipt.occurrence_id === assistant.info.parentID`。`Session.fork` 重映射了用户与助手消息 ID，却未更新复制的 `capability_search` 工具部件 `metadata.capability_reveal_receipt.occurrence_id`，导致分支首轮丢失全部已激活工具。修复：克隆部件时同步重映射 `CapabilityRevealReceiptV3.occurrence_id`。
  2. **跨午夜历史消息被注入新日历部件**：`persistMessageBundleRows` 对新插入用户消息调用 `SessionRuntimeContext.buildUserMessagePartsInTransaction`，与新分支的 `time_created` 对比后向历史复制消息追补 `<current_time_reminder>`，破坏原始前缀。修复：`options?.preserveCreated === true` 时跳过运行时上下文合成，百分百保留原消息部件。
  3. **`session_event` 前缀基线与微压缩掩码未迁移**：`SystemPrompt.sessionSkills`、`SessionRuntimeContext.projectMemoryUpdate` 与 `SessionObservationMicroCompactor.loadLatchedReceipts` 均从 `session_event` 读取当前压缩窗口内的 `session_control` 事件。修复：在 `Session.fork` 同一事务内迁移源会话当前压缩窗口的 `skill_surface_baseline`、`project_memory_baseline`（同目录分支时）以及按 `partIDMaps` 重映射且过滤至已复制部件的 `observation_micro_compaction` 回执，并写入首条 `session_forked` 溯源控制事件；同时将 `persistMessageBundleRows` 中的工具请求/结果与压缩检查点完整纳入事件链。
  4. **服务端缓存分片路由漂移**：`ProviderTransform.options` 使用新会话 ID 作为 `promptCacheKey` / `prompt_cache_key`。修复：在 `metadata.fork.cacheAffinityKey` 继承根会话缓存亲和键（`purpose: "subagent"` 子代理亦继承父会话亲和键），`LLM` 调用 `ProviderTransform.options` 时传入该亲和键，审计请求头 `x-opencorvus-session` 仍保持真实 `sessionID`。

### 4. 待办清单（`TodoStore`）按分支点精确继承
- 在 `Session.fork` 事务内，从已复制消息逆序查找最新已完成 `todo` 工具部件的 `state.metadata.todos`（全量分支且历史无该工具部件时读取 `TodoStore.get(original.id)`），原子写入新会话的 `TodoSnapshotTable` 与 `TodoTable`，使任意历史节点分支自动拥有当时的精确待办进度。

### 5. 祖先会话删除时的跨代工具输出原件保留
- `EngineService.deleteSession` 原 `hasIndependentSideHistoryReference` 仅检查 `$.sideChat.sourceSessionID`。扩展为统一检查存活会话中的 `$.sideChat.sourceSessionID`、`$.fork.sourceSessionID` 与 `$.fork.ancestorSessionIDs`（上限 64 代），当存在存活后代分支引用待删会话时走墓碑保留（`tombstoned`），防止物理清理删空后代分支仍引用的截断大输出文件。

### 6. 可选物理隔离 Git 工作树分支（`isolation: "shared" | "worktree"`）
- 复用 `Worktree.create` 在 `<primary>/.opencorvus/.r/worktrees/<slug>` 创建托管 Git 工作树与分支（自动注册至 `Project.sandboxes`），再执行 `Session.fork` 绑定 `directory: worktree.directory` 与 `metadata.fork.isolation = "worktree"`、`worktreeBranch`、`worktreeBaseDirectory`；若 `Session.fork` 抛错则立即回滚移除该工作树。
- `WorkLedgerChatRow` 增加可选 `projectDirectory`（当会话位于所属项目托管沙箱工作树时指向主项目 `ProjectTable.worktree`）与 `fork` 谱系摘要；前端侧边栏按 `projectDirectory ?? directory` 归组到所属项目下展示，而会话打开、文件浏览、终端与差异审阅仍精确绑定真实工作树 `row.directory`。

### 7. 全端入口与直观交互体验设计
- **后端协议与接口**：
  - `HarnessOpSchema` 的 `fork` 操作扩展支持 `throughMessageID`、`purpose`（`"fork" | "side-chat" | "subagent"`）、`directory`、`title`、`isolation`（`"shared" | "worktree"`）、`settledOnly`；
  - `POST /session/:sessionID/fork` 走 `HarnessPort.submit({ type: "fork", ... })`；
  - 新增 `GET /session/:sessionID/forks`（`operationId: "session.forks"`）返回该会话在当前项目内的直接存活分支列表；
  - CLI 新增 `opencorvus session fork <sessionID>`，并增强 `opencorvus session list` 显示分支来源标签。
- **前端工作台（`packages/overlay`，遵循 Corvus Satin 单色扁平体系）**：
  1. **顶栏与侧边栏整会话分支**：`ChatViewTitle` 更多菜单与 `WorkLedger` 对话行更多菜单提供「分支会话」及（Git 项目下）「在隔离工作树中分支」；
  2. **顶栏双向谱系导航栏**：
     - 当前会话为分支时，顶栏显示单色胶囊「⑂ 分支自 `<源会话标题>`」（含工作树分支名徽章），点击直接打开源会话；
     - 当前会话拥有子分支时，顶栏显示「⑂ `<N>` 个分支」下拉按钮，列出所有子分支标题、时间与隔离标识，点击一键切换；
  3. **轮次级精确分支（`ConversationTurnControl`）**：
     - 已完成助手轮次底部操作栏新增「从此处分支」图标按钮（调用 `throughMessageID`，保留至该轮回复结束并跳转新分支）；
     - 用户轮次底部操作栏新增「从此处分支并编辑」图标按钮（调用 `messageID` 截断至该轮之前，跳转新分支并将该轮用户原文写入新会话草稿框并聚焦）；
  4. **输入框 `/fork` 命令与 `Ctrl+K` 命令面板**：
     - `parseComposerCommand` 支持 `/fork [可选提示词]`：无参数时直接分支当前已结算对话并切换；带参数时分支并自动将提示词填入新分支输入框，同时清理/恢复源会话草稿；
     - `CommandPalette` 在当前选中对话时提供「分支当前会话」与「在隔离工作树中分支当前会话」快捷命令。

---

## 二、分步实施清单

1. **协议与核心谱系模型**：
   - 新建 `packages/opencorvus/src/session/fork-lineage.ts`：定义 `SessionForkLineage`、`ForkBoundaryMode`、`ForkIsolationMode`、谱系标题生成、缓存亲和键解析、子分支查询 `listSessionForks` 与工作树分支分配封装。
   - 扩展 `packages/transport-protocol/src/index.ts`：定义 `WorkLedgerForkInfo`，在 `WorkLedgerChatRow` 增加可选 `projectDirectory` 与 `fork` 字段。
2. **改造 `Session.fork`、缓存连续性与删除守卫**：
   - 更新 `packages/opencorvus/src/session/index.ts`：解耦 `purpose: "fork" | "side-chat" | "subagent"`；实现 `throughMessageID` 与 `settledOnly` 闭合选择；重映射 `CapabilityRevealReceiptV3.occurrence_id`；`preserveCreated: true` 跳过合成日历上下文；同一事务复制 `skill_surface_baseline`、`project_memory_baseline`、重映射的 `observation_micro_compaction` 回执、写入 `session_forked` 事件并按分支点快照写入 `TodoStore`。
   - 更新 `packages/opencorvus/src/session/llm.ts`、`runtime/subagent-runtime.ts`、`tool/delegate-agent.ts`、`session/rewind.ts`、`task-api/index.ts`（跨代 `hasIndependentCopiedHistoryReference`）、`work-ledger/projection.ts`。
3. **协议端口、HTTP 路由、SDK 与 CLI**：
   - 更新 `packages/opencorvus/src/runtime/harness-protocol.ts`、`session/harness-driver.ts`、`server/routes/session.ts`（扩展 `POST /:sessionID/fork`、新增 `GET /:sessionID/forks`）、`tool/panel.ts`。
   - 更新 `packages/opencorvus/src/cli/cmd/session.ts`（新增 `session fork`、增强 `session list`）与 `cli/cmd/run.ts`。
   - 重新生成 `@opencorvus-ai/sdk` 与 API 参考文档。
4. **前端工作台（`packages/overlay`）与双语本地化**：
   - 新增 `packages/overlay/src/services/session-fork.ts` 与 `components/SessionForkLineagePill.tsx`；
   - 更新 `Icon.lucide.ts`（新增 `git-fork`）、`utils/composer-command.ts`（支持 `/fork`）、`ChatComposer.tsx`、`ConversationTurnControl.tsx`、`ChatBubble.tsx`、`App.tsx`、`WorkLedger.tsx`、`CommandPalette.tsx`、`main.tsx`、样式与 `i18n/zh-CN.json`、`i18n/en-US.json`。
5. **契约测试、静态门禁与真实可见 GUI 端到端视觉验收**：
   - 编写聚焦正向测试 `packages/opencorvus/test/session/sota-session-fork.test.ts` 并更新受契约演进影响的两处旧 `parentID` 断言（`fork-atomic-transcript.test.ts`、`server/side-chat.test.ts`）；同时修复历史遗留的 `Session.fork({ messageID })` 字典序 `>=` 比较缺陷（改为按消息时间轴顺序严格匹配 `msg.info.id === input.messageID!`），补充非字典序客户端消息 ID 正向回归覆盖；
   - 执行全套类型、拓扑、路由、国际化、构建与文档门禁；
   - 启动隔离开发服务与 Node.js Playwright 有界面浏览器完成真实模型流式对话、分支与视觉复核，归档证据并更新架构文档后提交推送。

---

## 三、验证与端到端（E2E）验收回执

1. **后端聚焦正向契约测试**（全部通过，`exit=0`）：
   - `packages/opencorvus/test/session/sota-session-fork.test.ts`（4/4 pass）：覆盖独立根对话分支（`purpose: "fork"`）与子代理执行树（`purpose: "subagent"`）解耦、自动递增命名、`PATCH /session/:id/config` 独立配置修改、时间线零串扰、`GET /session/:id/forks`、`WorkLedger` `forkCount`/`fork` 投影；`throughMessageID` 包含闭合（含中途引导输入与压缩依赖）、非字典序客户端消息 ID 的 `messageID` 排他截断、`settledOnly` 安全边界、`SessionRewind.rewindAndFork` 文件与对话同点对齐、历史轮次 `TodoStore` 快照恢复；跨午夜消息字节零漂移（`preserveCreated: true`）、`CapabilityRevealReceiptV3.occurrence_id` 重映射、`skill_surface_baseline` / `project_memory_baseline` / `observation_micro_compaction` 掩码单事务迁移、`session_forked` 控制事件与 `cacheAffinityKey` 跨代缓存亲和键继承；`isolation: "worktree"` 物理隔离 Git 工作树分配与项目归组、多代祖先删除墓碑保留截断大输出原件。
   - `packages/opencorvus/test/session/fork-atomic-transcript.test.ts`（3/3 pass）、`packages/opencorvus/test/session/fork-interactive-artifact.test.ts`（5/5 pass）、`packages/opencorvus/test/server/side-chat.test.ts`（7/7 pass）、`packages/opencorvus/test/session/harness-round3-closure.test.ts`（5/5 pass）、`packages/opencorvus/test/tool/delegate-agent.test.ts`（10/10 pass）。
2. **静态门禁与构建**（全部通过，`exit=0`）：
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run --cwd packages/overlay check:i18n`（3994 keys，`zh-CN` / `en-US` 完全对齐）
   - `bun run --cwd packages/overlay check:css-tokens`
   - `bun run --cwd packages/overlay typecheck`
   - `bun run --cwd packages/overlay build`（含 `check:renderer-surface`）
   - `bun run --cwd packages/sdk/js build` & `bun run docs:api`（370 ops，27 groups）
   - `bun run api:routes-check`、`bun run docs:check`、`bun run check:architecture-index`、`bun run check:module-topology`（1209 modules，6556 runtime edges，10 clean imports）
3. **隔离真实模型可见 GUI 端到端（E2E）与人工视觉验收**（全部通过，`exit=0`）：
   - 隔离 `OPENCORVUS_HOME` 同时挂载认证与 `models.json` 目录，启动前校验 `POST /provider/openai/test` 连通性，确认目标模型、会话有效投影模型与落盘助手消息实际请求模型三者严格一致（`openai/gpt-5.6-terra`，第二轮流式回复实测命中服务端前缀缓存 `47%`）。
   - 在 Windows 上以 Node.js 启动可见 Playwright Chromium（`headless: false`）访问 `http://127.0.0.1:<port>/ui/`，实测并逐张人工复核 8 张真实页面截图（覆盖简体中文浅色模式与英文深色模式）：
     1. 源会话两轮真实流式编码对话及轮次底部「从此处分支」/「从此处分支并编辑」与顶栏一键分支图标；
     2. 第一轮助手回复处「从此处分支」（`through_message`）生成的 `(fork #1)`、顶栏「分支自 `<源会话>`」单色胶囊与侧边栏分支标识；
     3. 顶栏谱系胶囊跳回源会话后，在第二轮用户消息处点击「从此处分支并编辑」（`before_message`）生成的 `(fork #2)`、保留第一轮历史并将原提问预填至输入框及侧边栏「草稿」徽章；
     4. 修改预填草稿后在 `(fork #2)` 完成分叉流式回复且源会话历史保持原样零污染；
     5. 对话标题更多菜单展示「分支会话」与「在隔离工作树中分支」分组项；
     6. 点击「在隔离工作树中分支」创建物理隔离 Git 工作树 `(fork #3)`，顶栏展示分支来源与 `opencorvus/fork-...` 工作树分支胶囊，侧边栏自动归组于主项目下并以工作树分支图标区分；
     7. 输入框执行 `/fork <提示词>` 斜杠命令创建 `(fork #4)` 并自动预填新分支草稿；切换至 `en-US` 深色主题回到根会话，展开顶栏 `2 forks` 下拉列表核对子分支标题与相对时间；
     8. 打开 `Ctrl+K` 全局命令面板检索 `Fork`，验证 `Fork current conversation` 与 `Fork current conversation in isolated worktree` 命令及跨工作树分支会话索引。
   - 全程 `consoleErrors: []`、`pageErrors: []`、`badHttpResponses: []`。
