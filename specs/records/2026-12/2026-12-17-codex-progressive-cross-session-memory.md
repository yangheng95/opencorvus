# 对标 Codex V2 的两阶段渐进式跨会话记忆与近实时接力架构方案

> 日期：2026-12-17
> 范围：`packages/opencorvus`（`src/memory/*`、`src/storage/*`、`src/config/config.ts`、`src/tool/memory.ts`、`src/tool/tool-manifest.ts`、`src/agent/prompt/memory.txt`、`src/agent/context-tools.ts`、`src/session/*`、`src/server/routes/*`）、`packages/sdk/js`、`packages/overlay`（`MemoryContextPanel.tsx`、`services/project-memory.ts`、`i18n/*`、`styles/surfaces/settings.css`）及 `specs/current/architecture/*`

---

## Recall

### 1. 用户原始要求与已确认决策
- 原始请求：
  1. `codex是怎么做跨会话记忆的？跨会话接力效果非常好`
  2. `帮我设计方案，并实现。再次之前先调查清楚，确保获得所有的信息再实施`
- 用户在 `ask_question` 中确认的四项关键架构边界：
  1. **存储与演进方式**：在现有 SQLite 单一记忆库上演进为两阶段渐进式架构（单会话 Rollout Summary + 紧凑路由索引型 `Project MEMORY.MD` + 引用计数衰减），不引入平行文件目录或双源状态。
  2. **记忆作用域边界**：**双层作用域**——全局层（`Global USER_MEMORY.MD`）仅沉淀跨项目通用的用户画像与协作偏好；项目层（`Project MEMORY.MD` + `memory_rollout_summary`）严格按 `project_id` 隔离任务接力索引、会话摘要与代码库避坑知识。
  3. **后台抽取触发时机**：**近实时接力**——根会话回合结算空闲后短防抖异步抽取，且新根会话启动与项目打开时自动巡检补抽已结束但未抽取的会话。
  4. **Overlay 设置页（UI，User Interface，用户界面）范围**：同步升级设置页「记忆与上下文」面板（`MemoryContextPanel`），支持展示全局 `USER_MEMORY.MD`、紧凑路由型 `Project MEMORY.MD`，并支持浏览、FTS5（Full-Text Search 5，全文检索引擎）检索、展开与删除自动抽取的会话交接摘要（Rollout Summaries）。

### 2. 验收指标
1. **数据库迁移与冗余门禁**：新增 `OCV2` 第 8 版增量迁移（`memory_rollout_summary`、`global_user_memory`、`global_user_memory_note` 表与索引/删除触发器）及声明式可重建派生索引 `memory_rollout_fts`；`bun run check:database-migrations` 与 `bun run check:control-state-redundancy` 零漂移通过，既有用户数据库无损自动升级。
2. **Phase 1 单会话分级蒸馏抽取**：
   - 仅针对非删除、非子代理、非 `system` 的交互根会话（`kind` 为 `assistant`、`root`、`mission` 且 `parent_id IS NULL`），且至少包含一轮已完成助手回复、当前无活跃 `SessionPromptOwnerTable` 持有者与未完成助手消息。
   - 按 6 级证据优先级（`Human` 用户原话/纠偏/问答回复 > `Final` 助手终态结论 > `Subagent` 子代理/任务摘要 > `Commentary` 助手中间说明 > `Context` 环境上下文 > `Tool` 工具结果有界截断）在 70% 模型有效上下文预算内优先保留最新证据并还原原始时序，全程经过 `sanitizeMemoryText` 脱敏并剥离静态 `AGENTS.md` / `<skill>` / `<project-memory>` / `<global-user-memory>` 注入块。
   - 支持严格最低信号门控（No-op Gate）：无跨会话复用价值的会话落盘 `extraction_status = "noop"` 与当前 `source_updated_at` 水位，避免重复消耗 Token（令牌）。
   - 流式（`LLM.stream`）结构化输出 `slug`、`title`、`outcome`（`completed` / `partial` / `failed` / `uncertain`）、一句话路由摘要 `handoffSummary`、自包含 Markdown 详情 `rolloutSummary`、`keywords`、`pointers` 与跨项目通用偏好信号 `globalPreferenceSignals`，通过 SQLite 租约锁与失败退避保证多进程并发安全。
3. **Phase 2 双层增量巩固、精准遗忘与 30 天衰减淘汰**：
   - **项目层（`ProjectMemoryOrganizer`）**：在既有 `user_message` 入站队列基础上，联合选出当前项目未超过 `max_unused_days`（默认 30 天）、按 `usage_count DESC, COALESCE(last_used_at, source_updated_at) DESC` 排序的 Top-N 会话摘要，与 `DocumentEnvelope.consolidatedRollouts` 上次成功基线做确定性 Diff（`added` / `updated` / `removed`）；仅在存在待处理 `user_message` 或非空 Rollout Diff 时发起流式整理，对 `removed` 来源执行外科手术式遗忘，产出紧凑路由型 `Project MEMORY.MD`（包含活跃交接项、项目偏好与避坑盾牌、按日期分组并带 `rollout:<sessionID>` 精确指针的 `What's in Memory` 索引）。
   - **全局层（`GlobalUserMemoryOrganizer`）**：基于跨项目 `global_preference_signals` 与用户显式全局偏好笔记（`global_user_memory_note`）相对 `consolidatedSources` 基线的 Diff，流式维护紧凑 `Global USER_MEMORY.MD`（`<= 2,000` tokens，严格禁止写入具体仓库路径或单项目任务状态）。
4. **渐进式读取、工具下钻与引用计数反馈闭环**：
   - `MemoryInjection` 在 KV Cache（Key-Value Cache，键值缓存）稳定的会话冻结前缀中按预算注入 `Global USER_MEMORY.MD`（非空时）与 `Project MEMORY.MD`，空库保持零静态上下文税。
   - `MemoryTool` 新增观察动作 `rollout_list`、`rollout_search`、`rollout_read`、`global_read`（登记至 `tool-manifest.ts` `observationOnlyActions`）及显式全局偏好记录动作 `global_note`；Stage 只读代理 `context-tools.ts` 同步支持检索与读取会话交接摘要。
   - 调用 `rollout_read` 或主会话完成回复时被动引用已知 `rollout:<sessionID>`（不修改可见消息、不注入隐藏标签）均确定性更新 `usage_count` 与 `last_used_at`。
5. **Overlay 设置页「记忆与上下文」升级与真实 GUI 视觉验收**：
   - `MemoryContextPanel` 接入 `zh-CN` / `en-US` 双语本地化，展示全局用户偏好文档、紧凑项目 `MEMORY.MD` 及可搜索/展开/删除的「会话交接摘要」列表。
   - 使用 Node.js 启动有界面 Playwright 打开真实开发服务器页面（亮色/暗色双主题），交互操作并截图人工复核视觉布局、间距与可读性。
6. **测试、静态门禁与 Git 交付**：
   - 新增聚焦正向后端测试并确保既有 `test/memory/*` 全部通过；通过 `check:database-migrations`、`check:control-state-redundancy`、`check:control-lease-owners`、`check:architecture-index`、`api:routes-check`、`docs:check`、`typecheck`、`packages/overlay check:i18n`、`packages/overlay check:css-tokens`、`packages/overlay build` 与 `check:dead-code`；精确提交本任务文件（保留工作区无关改动），拉取合并远端后自动推送。

### 3. 硬约束（源自 `AGENTS.md`）
- 单一事实源，禁止 fallback（后备路径）、双读写、影子状态或隐式模型回退（严格复用 `EffectiveConfig` + `configuredDefaultModelRef`）。
- 所有 LLM（Large Language Model，大语言模型）交互必须流式（`LLM.stream`），禁止批量非流式调用。
- 消息必须真实可见，禁止合成消息、隐藏消息或模型/界面双路消息（因此严禁复刻 Codex 在回复末尾塞 `<oai-mem-citation>` 隐藏 XML 再剥离的做法，改用真实工具读取 + 只读完成态引用观测更新 `usage_count`）。
- 数据库结构演进必须提供保留用户数据的 `OCV2` 版本化增量迁移。
- 禁止新增或运行任何 UI 自动化测试；UI 改动必须在可见 GUI 浏览器中真实交互、截图并人工视觉复核。
- 未获授权不使用子 agent（本任务全程由主 agent 独立调查、设计与实现，无委托）。

### 4. 已读资料与全仓搜索结果
- 外部权威源码：`openai/codex` 主干 `codex-rs/memories/README.md`、`codex-rs/memories/write/src/{lib,start,phase1,phase2,prompts,rollout_input,storage,workspace,guard}.rs`、`codex-rs/memories/write/templates/memories/{stage_one_system,stage_one_system_v2,consolidation,consolidation_v2}.md`、`codex-rs/memories/read/src/{lib,citations,usage}.rs`、`codex-rs/ext/memories/src/{lib,prompts,extension,tools/mod}.rs`、`codex-rs/ext/memories/templates/memories/{read_path,read_path_v2}.md`、`codex-rs/config/src/types.rs`。
- 仓库架构与历史记录：`AGENTS.md`、`specs/current/architecture/{README,project-memory,02-data,05-config,06-provider}.md`、`specs/records/2026-12/{2026-12-12-project-memory-progress-authority,2026-12-13-project-memory-banner-conversation-placement}.md`。
- 仓库实现与测试：`packages/opencorvus/src/memory/*`、`src/agent/{helper-agent-registry,model,context-tools,prompt/memory.txt}`、`src/tool/{memory,tool-manifest}.ts`、`src/session/{session.sql,message-store,loop,system,prompt-assembler,runtime-context,status,retention-read,index}.ts`、`src/project/{bootstrap,runtime-paths}.ts`、`src/storage/{schema,ddl,derived-index,schema-migration,migrations/index}.ts`、`src/server/routes/{experimental,global,panel}.ts`、`packages/overlay/src/{components/settings/MemoryContextPanel.tsx,components/MemoryPanel.tsx,services/project-memory.ts,i18n/zh-CN.json,i18n/en-US.json,styles/surfaces/settings.css}`、`packages/opencorvus/script/{control-state-redundancy-check.ts,check/module-topology.ts,check/database-migrations.ts,check/control-lease-owners.ts,check/routes.ts}`、`packages/opencorvus/test/memory/*`。

---

## 实施前根因与影响面分析

### 1. 可观察现象与直接触发点
- **现象**：用户在会话 A 完成复杂排障、多文件实现或推进到一半关闭窗口后，新建会话 B 继续工作时，新会话虽然拥有 `Project MEMORY.MD`，却往往只知道“用户曾经提过什么需求”，不知道“会话 A 最终改了哪些文件、跑通了哪些验证、踩了什么坑、还剩哪一步没做完”，跨会话接力体验远不如 Codex。
- **直接触发点**：
  1. `Session.persistMessage`（`src/session/index.ts:2475`）、`EnginePipeline`（`src/engine/pipeline.ts:131`）与 `EngineInteraction`（`src/engine/interaction.ts:483`）只在**用户入站动作发生瞬间（执行前）**调用 `ProjectMemory.captureMessageInTransaction` / `captureOccurrenceInTransaction`。
  2. `ProjectMemoryOrganizer`（`src/memory/project-memory-organizer.ts`）仅消费 `user_message` 入站快照，完全没有订阅或读取会话执行完成后的助手结论、工具结果与任务终态。

### 2. 数据流与控制流根因及旧路径未根治原因
1. **末端回合彻底盲区**：`previousContext` 最多附带下一条用户消息之前的 2 条历史消息；一场会话最后一轮（也是包含最终交付结论、修改路径、测试结果或未完成阻塞的最关键一轮）之后没有“下一条用户消息”，因此其执行结果永远不会进入 `ProjectMemory`。
2. **缺乏中间粒度（单会话 Rollout Summary）与渐进式披露**：`Project MEMORY.MD` 既是摘要又是唯一详情载体；塞入过多细节会撑爆上下文预算并污染无关新对话，压缩过狠又丢失接力所需的文件路径、命令参数和错误特征；而 `memory.history_search` 仅索引 `role=user` 原文，搜不到助手排障结论与工具证据。
3. **缺乏使用反馈与遗忘机制**：旧条目没有 `usage_count` / `last_used_at` 度量，也没有基于删除/过期来源 Diff 的外科手术式清理，长期迭代后陈旧背景与新近热点混杂。
4. **缺乏全局与项目双层解耦**：个人跨项目协作习惯（如沟通风格、规划偏好、验证纪律）被迫在每个新项目重复调教，无法像 Codex 一样跨项目自然延续，同时又必须避免把某项目的业务细节串入另一项目。

### 3. 横向共享机制审计
按 `AGENTS.md` 共享机制审计要求逐项核查：
- **全部生产入口与执行轮次（Occurrence）**：
  - 独立对话（`Chat` / `Work` / `Coding` -> `SessionKind = "assistant"`，`parent_id = null`）
  - 编排任务根会话（`Task` -> `SessionKind = "root"`，`parent_id = null`）
  - 长期使命会话（`Mission` -> `SessionKind = "mission"`，`parent_id = null`）
  - 子代理与内部辅助会话（`parent_id != null` 或 `kind` 为 `orchestrator` / `build` / `explore` / `requirements` / `architect` / `system` 等）：**明确排除直接作为顶层 Rollout 抽取对象**，避免子代理局部视角重复污染顶层记忆；其向根会话交付的成果已体现在根会话消息与 `InterAgent` / 工具结果中。
- **正常与终态路径**：
  - 区分会话仍持有 `SessionPromptOwnerTable` 或存在未完成助手消息（禁止抽取进行中半成品）与已结算 `idle` / `terminal` 状态（允许防抖后抽取）。
  - 删除会话（物理 `ON DELETE CASCADE` 或 `ProtocolEventTable` `session.deleted` 墓碑）立即从候选集排除，并通过 `consolidatedRollouts` 基线 Diff 在下次巩固时清理其残留在 `Project MEMORY.MD` 与 `Global USER_MEMORY.MD` 中的孤立结论。
- **重试与重启恢复**：
  - Phase 1 单会话抽取锁（`lease_id` + `lease_expires_at`）与失败退避时间（`retry_after`）落盘于 `memory_rollout_summary`；进程崩溃后租约自然过期可被新进程接管，`source_updated_at` 幂等水位保证已抽取且无新消息的会话绝不重复请求模型。
  - Phase 2 项目巩固沿用既有 `DocumentEnvelope.organizerLease` 与 `scheduleLeaseRecovery` 定时器；全局巩固 `GlobalUserMemory` 使用同构数据库持久化 `organizerLease` + fencing 校验。
- **串并行与多项目隔离**：
  - `memory_rollout_summary` 强绑定 `(session_id, project_id)` 外键，`memory_rollout_fts`、`rollout_list`、`rollout_search`、`rollout_read` 与 `Project MEMORY.MD` 全部强制校验 `project_id === Instance.project.id`，跨项目绝对不可见。
  - 全局层 `Global USER_MEMORY.MD` 仅接收经脱敏的抽象用户协作偏好信号（`global_preference_signals`）与显式全局笔记，提示词与 Schema 严禁携带项目路径、任务进度或凭据；当 `Global USER_MEMORY.MD` 为空时零上下文注入，不影响空白项目的确定性行为。

### 4. 影响面清单
- **定义与存储**：`packages/opencorvus/src/memory/memory.sql.ts`、`src/storage/schema.ts`、`src/storage/ddl.ts`、`src/storage/migrations/index.ts`（`OCV2` v8）、`src/storage/derived-index.ts`（`memory_rollout_fts`）。
- **记忆核心服务**：新增 `src/memory/rollout-summary.ts`（Phase 1 分级证据裁剪、流式抽取、FTS 检索、读取计数与 30 天衰减清理）、`src/memory/global-user-memory.ts`（全局 `USER_MEMORY.MD` 存储、显式笔记与流式增量巩固）、`src/memory/cross-session-coordinator.ts`（近实时防抖监听、新建根会话补抽与项目启动巡检）；升级 `src/memory/project-memory.ts`、`src/memory/project-memory-organizer.ts`、`src/memory/injection.ts`、`src/agent/prompt/memory.txt`。
- **配置与公共契约**：`src/config/config.ts`（`experimental.memory` 新增可选配置项 `global_enabled`、`global_token_limit`、`rollout_extraction`、`rollout_idle_ms`、`max_rollout_age_days`、`max_unused_days`、`max_rollouts_for_consolidation`）。
- **工具、Stage 代理与会话循环**：`src/tool/memory.ts`、`src/tool/tool-manifest.ts`、`src/agent/context-tools.ts`、`src/session/runtime-context.ts`、`src/session/loop.ts`。
- **HTTP 路由、OpenAPI 与 SDK**：`src/server/routes/experimental.ts`（项目会话交接摘要列表/检索/详情/删除与立即提取整理）、`src/server/routes/global.ts`（全局 `USER_MEMORY.MD` 读取、显式偏好笔记增删与立即整理），重新生成 `packages/sdk/openapi.json`、`packages/sdk/js` 与 `docs:api`。
- **Overlay 前端界面**：`packages/overlay/src/services/project-memory.ts`、`src/components/settings/MemoryContextPanel.tsx`、`src/styles/surfaces/settings.css`、`src/i18n/zh-CN.json`、`src/i18n/en-US.json`。
- **文档与测试**：更新 `specs/current/architecture/{project-memory,02-data,05-config}.md`、`specs/README.md`、`specs/records/2026-12/README.md`；新增 `packages/opencorvus/test/memory/cross-session-rollout-memory.test.ts` 等正向契约测试。

---

## 详细架构与实施方案

### 1. 数据模型与 `OCV2` v8 迁移（`src/memory/memory.sql.ts` / `src/storage/*`）

1. **`memory_rollout_summary`（`MemoryRolloutSummaryTable`）**：
   - 主键 `session_id`（外键 `session.id ON DELETE CASCADE`），`project_id`（外键 `project.id ON DELETE CASCADE`）。
   - 核心字段：`directory`、`git_branch`、`slug`、`title`、`outcome`（`"completed" | "partial" | "failed" | "uncertain" | ""`）、`handoff_summary`、`rollout_summary`、`keywords`（JSON `string[]`）、`pointers`（JSON `string[]`）、`global_preference_signals`（JSON `string[]`）、`token_count`、`source_updated_at`（被覆盖的会话最新消息时间戳）、`extraction_status`（`"extracting" | "ready" | "noop" | "failed"`）、`last_error`、`retry_after`、`lease_id`、`lease_expires_at`、`usage_count`（默认 `0`）、`last_used_at`、`time_created`、`time_updated`。
   - 索引：`memory_rollout_project_rank_idx(project_id, extraction_status, usage_count, time_updated)`、`memory_rollout_project_source_idx(project_id, source_updated_at)`。
   - 删除触发器（纳入 v8 `CROSS_SESSION_MEMORY_DDL`）：`AFTER DELETE ON memory_rollout_summary` 自动清理 `memory_rollout_fts` 对应 `session_id` 行。
2. **`global_user_memory`（`GlobalUserMemoryTable`）与 `global_user_memory_note`（`GlobalUserMemoryNoteTable`）**：
   - `global_user_memory`：单行表（`id = "global"`），`content` 存受 Zod 严格校验的 `GlobalUserMemoryEnvelope` JSON（`version: 1`、`revision`、`markdown`、`tokenCount`、`status`、`consolidatedSources`、`organizerLease`、`timeCreated`、`timeUpdated`），外加 `token_count`、`time_created`、`time_updated`。
   - `global_user_memory_note`：`id` 主键、`content`（经脱敏的用户显式全局偏好/更正说明）、`source_project_id`（可空，`ON DELETE SET NULL`）、`source_session_id`（可空，`ON DELETE SET NULL`）、`time_created`、`time_updated`。
3. **可重建派生全文索引 `memory_rollout_fts`（`src/storage/derived-index.ts`）**：
   - `CREATE VIRTUAL TABLE IF NOT EXISTS memory_rollout_fts USING fts5(content, session_id UNINDEXED, project_id UNINDEXED, title);`
   - 复用 `memoryIndexTextV1` 中英混合分词，开库自动对账回填，写入/更新/删除同事务同步。
4. **`ddl.ts` 增量表隔离**：
   - 在 `ddl.ts` 引入 `incrementalTables = new Set<AnySQLiteTable>([MemoryRolloutSummaryTable, GlobalUserMemoryTable, GlobalUserMemoryNoteTable])`，使 `OCV2_BASELINE_DDL`（版本 1）保持逐字节不变，`CROSS_SESSION_MEMORY_DDL` 同时追加到 `DATABASE_MIGRATIONS` 版本 8 与 `SCHEMA_DDL`。

### 2. Phase 1：单会话分级证据裁剪与流式蒸馏抽取（`src/memory/rollout-summary.ts`）

1. **候选会话准入**：
   - `session.kind IN ('assistant', 'root', 'mission')` 且 `session.parent_id IS NULL` 且 `sessionNotDeletedSql(session.id)`。
   - `session.id` 不在 `session_prompt_owner` 中，且不存在 `role='assistant' AND time.completed IS NULL` 的未完成消息。
   - 至少存在 1 条真实用户消息与 1 条已完成非压缩摘要助手消息，且会话最新消息时间戳 `latest_activity_at` 在 `max_rollout_age_days`（默认 14 天）窗口内、静置时长 `now - latest_activity_at >= minIdleMs`，且 `latest_activity_at > COALESCE(existing.source_updated_at, 0)`（若上次 `failed` 则还需 `now >= retry_after`）。
2. **6 级证据优先级裁剪（`serializeTieredSessionRollout`）**：
   - 读取会话消息与工具请求/结果，剔除 `isHostRuntimeContextPart` 中注入的 `# AGENTS.md`、`<skill>`、`<project-memory>`、`<global-user-memory>` 与内联二进制媒体（替换为 `[media omitted]`），全部文本经过 `sanitizeMemoryText` 脱敏。
   - 按证据等级分类：
     - Tier 1 `human`：真实用户请求、纠偏、追问与 `question` / `permission` 人工回复；
     - Tier 2 `assistant_final`：回合最终助手回复文本（`finish === "stop"` 或回合末条完成文本）；
     - Tier 3 `subagent`：子代理/任务汇报与跨代理交付摘要；
     - Tier 4 `assistant_commentary`：中间步骤助手推理/说明文本；
     - Tier 5 `context`：工作目录、Git 分支等轻量环境标记；
     - Tier 6 `tool`：工具调用名称、关键入参摘要与结果（单条结果上限 ~1,200 tokens，单行上限 8,000 UTF-8 字节）。
   - 在输入预算（模型可用输入窗口的 70%，上限 `64,000` tokens）内，按 Tier 1 → Tier 6 顺序、同级从新到旧选入，最后按原始时间正序渲染，被跳过区间插入单行 `[... intermediate steps omitted ...]`。
3. **流式结构化抽取与 No-op 门控**：
   - 模型解析严格复用该根会话（或绑定 Task）的 `EffectiveConfig.effective` + `configuredDefaultModelRef(config)`，通过 `LLM.stream` 流式生成严格 JSON。
   - 抽取提示词吸收 Codex V2 `stage_one_system_v2.md` 精华：**用户原话与纠偏权重最高、工具验证事实次之、助手未采纳提议最低**；严格区分已验证完成、部分完成、失败与未确认状态；单次任务指令不得过度泛化为全局偏好；无跨会话价值时返回 `{"noop": true}`。
   - 重新抽取同一持续演进会话时，保留原有 `usage_count` 与 `last_used_at` 不清零。

### 3. Phase 2：双层 Diff 巩固、外科手术式遗忘与 30 天衰减（`project-memory-organizer.ts` & `global-user-memory.ts`）

1. **过期未用摘要自动清理（Retention Pruning）**：
   - 每次巩固前在同一项目内清理 `COALESCE(last_used_at, time_updated) < now - max_unused_days * 86_400_000` 的 `memory_rollout_summary` 记录（默认 `max_unused_days = 30`）。
2. **项目层 `Project MEMORY.MD` 增量巩固升级**：
   - `DocumentEnvelope` 扩展可选字段 `consolidatedRollouts`（默认 `[]`，向后兼容既有 v1 JSON envelope，零破坏升级），记录上次成功合入 `Project MEMORY.MD` 的会话摘要指纹 `{ sessionID, slug, title, sourceUpdatedAt, digest }`。
   - 选出当前项目 `extraction_status = 'ready'` 的 Top-N（默认 `max_rollouts_for_consolidation = 64`）摘要，按 `usage_count DESC, COALESCE(last_used_at, source_updated_at) DESC` 排序，与 `consolidatedRollouts` 计算结构化 Diff（`added` / `updated` / `removed`）。
   - 若 `pending`（`user_message`）非空或 `rolloutDiff` 非空，则构建包含 `CURRENT PROJECT MEMORY.MD`、`ORDERED USER INPUTS AT CAPTURE`（若有）及 `SESSION ROLLOUT DIFF & ACTIVE INDEX` 的流式整理请求。
   - 升级 `src/agent/prompt/memory.txt`：在保留全部既有入站输入语义契约的基础上，引导输出高信噪比渐进式路由结构（活跃目标与待办交接、项目约束与排障避坑、按最近日期分组并带 `rollout:<sessionID>` 与精确文件/命令指针的会话索引），并对 `removed` 列表执行精准遗忘（仅移除完全依赖已删除摘要的孤立陈述）。
3. **全局层 `Global USER_MEMORY.MD` 巩固（`GlobalUserMemory`）**：
   - 收集所有存活会话摘要中的非空 `global_preference_signals` 与 `global_user_memory_note` 显式全局笔记，按稳定 `sourceKey` 与 `GlobalUserMemoryEnvelope.consolidatedSources` 计算 Diff。
   - 有新增/更新/删除信号时，使用触发源根会话的有效配置模型流式更新 `Global USER_MEMORY.MD`（硬上限 `global_token_limit`，默认 `1,500` tokens，最大 `4,000` tokens），结构固定为 `## User Profile`、`## User Preferences`、`## General Workflow Tips`。

### 4. 近实时调度器（`src/memory/cross-session-coordinator.ts`）

挂载于 `InstanceBootstrap` 的 `studio:memory-organizer` 子系统（受 `createInstanceState` 生命周期托管，实例销毁时自动取消所有防抖定时器与在途 `AbortController`）：
1. **回合空闲短防抖**：监听 `SessionStatus.Event.Status`（`idle` / `terminal`）与 `Engine.Event.TaskSettled`，对当前项目对应根会话启动 `rollout_idle_ms`（默认 `15,000` ms）防抖定时器；到期后在后台异步执行 `Phase 1 抽取 -> Phase 2 项目/全局巩固`。
2. **新会话启动即时补抽（零等待接力）**：监听 `Session.Event.Created`，当新建交互根会话时，立即在后台扫描同项目内已无 `SessionPromptOwnerTable` 且尚未抽取最新回合的兄弟根会话（`minIdleMs = 0`），第一时间补齐上一会话的交接摘要并刷新 `Project MEMORY.MD`。
3. **项目打开巡检**：`init()` 时延迟短窗口后台巡检本项目遗留未抽取的已结束根会话并执行过期衰减清理。

### 5. 读路径注入、`memory` 工具扩展与引用计数闭环

1. **`MemoryInjection` 与 `SessionRuntimeContext`**：
   - `MemoryInjection.systemPromptSection` 在 `experimental.memory.enabled !== false` 且 `auto_inject !== false` 时，组合非空的 `## Global USER_MEMORY.MD`（默认开启，可通过 `global_enabled: false` 关闭）、`## Project MEMORY.MD` 与 `## Workspace .opencorvus/MEMORY.md`，附带保留既有权威边界且新增渐进式下钻指引的 `MEMORY_TOOL_POLICY`（引导在继续历史任务或命中 `rollout:<sessionID>` 时优先调用 `memory(action="rollout_read")` 查看完整交接证据，并对易变代码状态现查核实）。
   - `ProjectMemory.changeSnapshot(projectID)` 同时纳入 `GlobalUserMemory`、项目 `MEMORY.MD`、语义笔记与项目 `ready` 会话摘要集合摘要，使 `SessionRuntimeContext.projectMemoryUpdate` 在跨会话后台摘要刚生成完成时也能在下一轮准确提醒活跃会话。
2. **`MemoryTool`（`src/tool/memory.ts`）与 `context-tools.ts`**：
   - 新增观察动作（全部登记入 `tool-manifest.ts` 的 `observationOnlyActions`）：
     - `rollout_list`：列出当前项目已抽取的会话交接摘要名录（支持 `limit`）。
     - `rollout_search`：基于 `memory_rollout_fts` 检索当前项目的会话交接摘要，返回匹配片段、终态、一句话交接说明与 `rollout:<sessionID>` 引用。
     - `rollout_read`：按 `sessionID`（兼容 `rollout:<sessionID>` 前缀或精确 `slug`）分页读取完整 `rolloutSummary`、`pointers`、`keywords` 与 `outcome`，并在同一事务内执行 `usage_count += 1`、`last_used_at = Date.now()`。
     - `global_read`：读取全局 `USER_MEMORY.MD` 与显式全局偏好笔记列表。
   - 新增写入动作：
     - `global_note`：仅在用户明确要求“跨所有项目记住/忘掉/更正某偏好”时追加一条脱敏全局笔记并触发后台全局巩固（不在前台直接改写 `USER_MEMORY.MD`）。
   - `createAgentContextToolFactory`（只读 Stage 代理）与 `prefetchContext` 同步接入 `rollout_search` / `rollout_read`，让任务拆解与架构阶段也能直接复用历史会话踩坑记录。
3. **被动引用计数（无隐藏标签）**：
   - 在根会话助手消息完成回合时，只读扫描助手输出文本中引用的同项目其他会话 `rollout:<sessionID>` 标识符，对命中的摘要每轮最多记一次 `usage_count += 1` 与 `last_used_at`，不修改任何消息内容。

### 6. HTTP 接口、SDK 与 Overlay「记忆与上下文」界面升级

1. **服务端接口（严格遵守 `routes.ts` 规范，不在路由层直接访问 `Database` 或 `*.sql`）**：
   - `src/server/routes/experimental.ts`：
     - `GET /experimental/project-memory/rollouts`（列表与可选 `query` 搜索当前项目会话交接摘要）
     - `GET /experimental/project-memory/rollouts/:sessionID`（读取单条会话交接摘要详情，UI 浏览不虚增 agent `usage_count`）
     - `DELETE /experimental/project-memory/rollouts/:sessionID`（删除单条会话交接摘要并触发后台项目/全局精准遗忘整理）
     - `POST /experimental/project-memory/organize` 扩展为先补抽当前项目已静置根会话再执行巩固，使「立即整理」按钮一键完成端到端刷新。
   - `src/server/routes/global.ts`：
     - `GET /global/user-memory`（读取全局 `USER_MEMORY.MD` 与显式全局笔记列表）
     - `POST /global/user-memory/notes`（用户手动添加全局偏好/更正说明并触发整理）
     - `DELETE /global/user-memory/notes/:id`（删除全局偏好笔记并触发整理）
2. **Overlay `MemoryContextPanel.tsx` 升级**：
   - 保持现有扁平圆角单色设计语言、键盘无障碍与 `ApiAuthority` / `directoryEpoch` 归属隔离：
     1. **全局用户偏好（`USER_MEMORY.MD`）分组**：展示跨项目共享的个人画像与协作偏好（版本、Token 数、更新时间与只读正文，空态清晰说明）。
     2. **项目选择器 + 项目 `MEMORY.MD` 路由索引分组**：保留项目选择，增加「立即提取并整理」操作按钮，展示当前紧凑路由索引。
     3. **会话交接摘要（Rollout Summaries）分组**：支持关键词搜索、展示每场会话的标题、终态徽章（已完成/部分完成/失败/待确认）、一句话交接摘要、被引用次数（`usageCount`）与更新时间，点击展开完整 Markdown 交接详情，支持二次确认删除（触发精准遗忘）。
     4. **笔记与事实（`MemoryPanel`）分组**：完整保留现有语义笔记浏览、搜索与删除能力。
   - 完整补充 `zh-CN.json` 与 `en-US.json` 本地化文案，确保双语零硬编码。
