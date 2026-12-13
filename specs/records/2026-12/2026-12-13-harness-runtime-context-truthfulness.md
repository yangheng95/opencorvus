# Harness 运行时上下文真实化按优先级推进方案（重复调用提醒持久化、隐藏运行时提醒收口、观察裁剪可恢复标记、结构化输出强约束）

- **日期**：2026-12-13
- **状态**：已完成（P1-1 `fcfc084c8`、P0-1 `ab797d816`、P0-2 `ea6639cd7`、P1-2 `c13ae2248` 与 P2 观测/量化基线均已完成）
- **关联规格与当前架构**：
  - [SOTA Harness 第三阶段（Wave 3）](2026-12-13-sota-wave3-harness-ergonomics-p0-overhaul.md)
  - [SOTA Harness 第四阶段（Wave 4，并行实施中）](2026-12-13-sota-wave4-streaming-reads-profiles-calendar-overhaul.md)
  - [03 — 控制面与消息路由](../../current/architecture/03-control.md)
  - [06 — LLM Provider 适配层](../../current/architecture/06-provider.md)

---

## 0. Recall

### 0.1 用户原始要求

1. 「相比于流行的 deepseek harness，codex 等等，当前 harness 的那些逻辑是奇怪的，不符合直觉的，需要改进的？」——已给出 10 项问题清单（见 §1）。
2. 「根据优先级逐步推进，做方案要有依据和榜样」。

### 0.2 验收指标

- 每一项改动都有：本仓库代码证据（文件与行号）、外部榜样实现（可核对的源码或官方文档）、正向契约测试与真实运行路径验证。
- 修复只针对真实根因，不新增 fallback（后备路径）、影子状态或模型/界面双路消息。
- 与并行任务（Wave 3 已提交、Wave 4 实施中）不重复、不覆盖、不暂存对方未提交改动。

### 0.3 硬约束（摘自 `AGENTS.md`）

- 消息必须由真实参与者产生并完整可见；禁止隐藏消息、伪消息和模型/界面双路消息。
- 每项能力只有一个当前实现和一个事实来源；替换时同步删除旧路径。
- 不得用宿主端流程门教模型选择工具和流程。
- 仅写正向契约测试；UI（User Interface，用户界面）不写自动化测试；持久数据格式演进须提供版本化迁移。
- 只提交本任务文件；提交后按 upstream 合并再推送。

### 0.4 外部榜样（已核对源码或官方文档）

| 榜样 | 可核对事实 | 用于 |
|---|---|---|
| OpenAI Codex CLI `codex-rs/core/src/context/mod.rs` | 所有宿主注入的上下文（`environment_context`、`current_time_reminder`、`turn_aborted`、`token_budget_context`、hook 附加上下文等）都实现为 `ContextualUserFragment`，作为真实 `ResponseItem` 进入历史并写入 rollout（JSONL 会话记录）。 | P0-1、P0-2 |
| Codex `context/contextual_user_message.rs` | 注释 “Older rollouts stored these harness warnings as user messages”：宿主警告（如 “apply_patch was requested via exec_command”）也是持久化历史条目，而非只发给模型的临时文本。 | P0-1 |
| Codex `context/current_time_reminder.rs` | 当前时间是独立的 developer 角色上下文片段 `<current_time_reminder>It is YYYY-MM-DD HH:MM:SS UTC.</current_time_reminder>`，不冻结在系统提示里。 | P0-2 |
| DeepSeek Harness（`deepseek-ai/deepseek-harness`，`npx @deepseek-ai/dsh`） | 基于 Cordis 插件内核；每次上下文注入、工具调用、推理步骤和系统提示都写入只追加会话日志，回放、分叉、恢复基于同一事件流。 | P0-1、P0-2 |
| Anthropic Claude Code | `<system-reminder>` 以 user 内容或 tool_result 内容进入对话，并写入 `~/.claude/projects/**/<session>.jsonl` 只追加记录。 | P0-1、P0-2 |
| Anthropic Context Editing `clear_tool_uses_20250919` / Claude Code microcompact | 旧工具结果整段替换为明确占位文本（如 `[Old tool result content cleared]`），告诉模型“这里曾有结果且已被移除”，保留工具输入。 | P1-1 |
| 本仓库先例 `src/tool/read.ts:383,544` | `read` 把附带指令以 `<system-reminder>` 追加进持久化工具输出，UI 与模型看到同一份文本。 | P0-1 |

### 0.5 已读资料

- `AGENTS.md`；`specs/current/architecture/03-control.md:598`、`06-provider.md:129`。
- Wave 3、Wave 4 规格全文；`2026-09-14` 提交 `53125b301`（`continued-user-input` 来源）；`36772e053` 等（`VERIFICATION_DISCIPLINE` 来源）。
- 代码：`src/runtime/{agent-loop,tool-pipeline,turn-budget}.ts`、`src/session/{loop,processor,system,prompt-assembler,observation-micro-compaction,tool-context-pruning,context-budget,compaction}.ts`、`src/provider/transform.ts`、`src/tool/{read,bash}.ts`。
- 测试：`test/session-repeated-tool-call-loop.test.ts`、`test/session-user-authority-projection.test.ts`、`test/kv-cache-prefix-architecture.test.ts`。

### 0.6 全仓搜索结果

- `stopWhen`：生产代码只有 `session/compaction.ts:666,1683` 传入 `isStepCount(1)`；主循环 `session/loop.ts:1062-1083` 不传。`runtime/tool-pipeline.ts:273` 在 `stopWhen` 为空时返回 `true`。
- `advisories`：仅 `session/processor.ts:2096-2259` 与 `runtime/tool-pipeline.ts:291,374-396`。
- `system-reminder`：`runtime/tool-pipeline.ts`（临时追加）、`provider/transform.ts:294,376`（只发给模型的易变块折叠）、`tool/read.ts:383,544`（持久化）。
- `continued-user-input`：`runtime/agent-loop.ts:205-226,445`、`session/loop.ts:988`、`session/prompt-assembler.ts:14`、`test/session-user-authority-projection.test.ts`。
- `runtime:calendar`：本规格起草时仅 `prompt-assembler.ts:16` 注册、无生产者；Wave 4 P1-2 正在为其增加生产者。

### 0.7 并行任务协调

- Wave 3（`0abbe9bba`）已交付“进展感知重复调用保护”，但其“向后续模型步附加 `<system-reminder>`”只在测试显式传入 `stopWhen` 的内联多步路径成立（见 P0-1 根因）。
- Wave 4 正在修改 `session/processor.ts`、`runtime/tool-pipeline.ts`、`permission/invocation.ts` 与两份 `specs/**/README.md`，并已认领：流式只读工具提前派发（原清单 #4）、日历尾增量（原清单 #3）、按模型收敛编辑工具（原清单 #10）。
- 本规格不重复上述三项；P0-1 须在 Wave 4 提交 `processor.ts`/`tool-pipeline.ts` 后再落地，避免同文件并发写入。

---

## 1. 原问题清单重新定级

| 原编号 | 问题 | 处置 |
|---|---|---|
| #1 | 重复调用提醒到不了模型 | **本规格 P0-1** |
| #2 | 易变运行时块只发给模型、不进历史 | **本规格 P0-2**（与 Wave 4 日历方案存在设计冲突，见 §3） |
| #3 | 会话日期冻结 | Wave 4 P1-2 已认领；其“易变尾增量”实现方式属于 #2 的同类问题，在 P0-2 中统一收口 |
| #4 | 流式结束后才执行工具 | Wave 4 P1-1 已认领 |
| #5 | 重复调用硬熔断终止回合 | P2：Wave 3 已改为进展感知；剩余硬熔断属于成本兜底，待 P0-1 让提醒真正可见后再评估是否仍需要 |
| #6 | 观察微压缩“砍中间”无恢复提示 | **本规格 P1-1** |
| #7 | `capability_search` 揭示改变工具表 | P2：需先测量真实缓存命中损失 |
| #8 | 要求 JSON schema 却不强制 | **本规格 P1-2** |
| #9 | `VERIFICATION_DISCIPLINE` 夹带仓库规则 | **不改**：提交 `36772e053`（2026-09-20）至 `8cf60e69d`（2026-11-01）证明这是用户有意扩展到产品 agent 的规则 |
| #10 | 三套编辑工具 | Wave 4 P1-3 已认领 |

另：`continued-user-input` 提示来自 `53125b301`「preserve user authority in provider prompts」，属于用户权威模型的一部分，不按“宿主提示”直接删除；在 P0-2 中只改变其投递方式（持久化），不改变语义。

---

## 2. P0-1：重复调用提醒持久化进工具结果

### 2.1 现象

Wave 3 声称：跨步重复且结果未变时，工具照常执行，并向后续模型步附加 `<system-reminder>`。生产环境中模型从未收到该提醒，只有日志 `repeated identical tool call advisory`。

### 2.2 直接触发点

`session/processor.ts:2249-2261`：提醒只在 `buildFollowUpToolStepMessages` 中注入，而上一行 `isStopConditionMet(streamInput.stopWhen, …)` 在 `stopWhen` 为空时返回 `true` 并 `break`。

### 2.3 数据流根因

提醒被设计为“不改写持久化 `ToolPart`、只附加到同轮内存消息”。但主循环每一步都由 `AgentLoop.runTurnCycle` 从数据库重新读取消息（`session/loop.ts:1588`）并经 `Message.toModelProjection` 重建模型输入，处理器内联多步只在测试中被激活。提醒没有持久化，下一步重建时自然消失。即使内联路径被激活，也违反“模型/界面双路消息”约束：模型看到的文本在 UI 和历史中不存在。

### 2.4 旧路径未根治的原因

`test/session-repeated-tool-call-loop.test.ts:499` 直接给 `processor.process` 传 `stopWhen: stepCountIs(10)`，覆盖的是生产不走的路径；`:623-630` 还把“持久化 `ToolPart` 保留原始输出”写成断言。

### 2.5 方案（榜样：Codex 宿主警告入历史、Claude Code tool_result 内 `<system-reminder>`、本仓库 `read.ts`）

1. `session/processor.ts`：
   - 完成路径：先用 `recordCompletion` 计算提醒，再把 `\n\n<system-reminder>\n{提醒}\n</system-reminder>` 追加到规范化输出文本后交给 `completeToolPart` 持久化。重复判定指纹仍基于工具原始输出计算，不受提醒文本影响。
   - 失败路径：先用 `recordFailure` 计算提醒，再把同格式提醒追加到持久化 `failure.message`。
   - `executeCollectedToolCalls` 的 `onCompleted` / `onError` 可返回实际持久化的输出或错误，使批次结果与持久化记录一致。
2. `runtime/tool-pipeline.ts`：删除 `buildFollowUpToolStepMessages` 的 `advisories` 参数与两处临时拼接，只保留一个事实来源（持久化工具结果）。
3. 抽一个小函数 `appendSystemReminder(text, reminder)`，`read.ts` 已有的两处同格式拼接不在本次范围内改动。
4. 架构文档 `03-control.md:598`：把“向后续模型步附加非破坏性 `<system-reminder>`，不改写持久化 `ToolPart` 原件”改为“提醒追加进持久化工具结果，UI 与模型看到同一份文本”。

### 2.6 影响面

- 公共契约：`ToolPart.state.output` / `failure.message` 在出现提醒时多一段 `<system-reminder>`，格式与 `read.ts` 一致，无 schema 变化，无需迁移。
- UI：工具结果卡片会显示提醒文本，与 `read` 附带指令的现有呈现一致。
- 缓存：提醒写在当前步最后一条工具结果里，属于只追加内容，不改写历史前缀。
- 重复判定：`resultKey` 仍基于原始输出，不会因为提醒文本而误判“有进展”。

### 2.7 测试与验收

- 修改 `test/session-repeated-tool-call-loop.test.ts`：去掉 `stopWhen` 依赖，断言（a）持久化 `ToolPart` 输出包含提醒；（b）由持久化消息经 `Message.toModelProjection` 生成的下一步模型输入包含同一提醒；（c）结果有进展时持久化输出与原始输出完全一致。
- 运行 `session-repeated-tool-call-loop`、`sota-wave3-harness-ergonomics-p0`、`harness-p0-p1-modernization`、`kv-cache-prefix-architecture` 相关测试与 `typecheck`、`check:module-topology`、`check:dead-code`。

---

## 3. P0-2：易变运行时块持久化（设计，待协调后实施）

### 3.1 现状

`provider/transform.ts:360-390` 把 `continued-user-input`、`max-steps`、`runtime:skills-delta`、`runtime:orchestrator-*`（以及 Wave 4 新增的 `runtime:calendar`）在发送前临时移到对话尾部：支持尾部 system 的 Provider 用尾部 system 消息，其余 Provider 折叠进最后一条 user 或 tool_result 的 `<system-reminder>`。两种方式都“零数据库写入”。

### 3.2 问题

- 违反 `AGENTS.md`“禁止隐藏消息、模型/界面双路消息”：模型这一步看到的文本，在历史、UI、压缩输入里都不存在，下一步也消失。
- 被折叠的尾消息下一步不再带提醒，字节内容变化，该消息处的前缀缓存失效（每步损失一条消息的缓存）。

### 3.3 目标设计（榜样：Codex `ContextualUserFragment`、DeepSeek Harness 只追加日志、Claude Code `<system-reminder>` 入 JSONL）

- 引入“运行时上下文片段”作为持久化事实：由真实参与者（runtime / orchestrator）在其内容发生变化时追加一条，只追加不改写，UI 可见（可折叠），压缩时作为普通历史处理。
- 只在内容变化时写入（对应 Codex `EnvironmentContext::diff`），避免每步写入同样内容。
- 日历：会话首次写入完整日期；本地日期变化时追加一条新的日期片段（对应 Codex `CurrentTimeReminder`），不再依赖进程内 `Map` 冻结。

### 3.4 决策与详细实施方案

2026-12-13 用户确认：按 Codex 方式，运行时上下文在变化时作为真实、可见、只追加的历史条目持久化，替换只发给模型的折叠路径；在 Wave 4（`6ca6fb2ee`）之上修改。

#### 关键架构取证（复用项目现有 primitive）

全仓审计 `role === "user"` 的 40+ 处消费点（`collectLoopState`、`shouldEnterStandby`、`CompactionRetainedUsers`、`SessionObservationMicroCompactor`、`assertTaskRootMessageMutable`、`deepseek-reasoner` 跨 `user` 边界清零 `reasoning_content`）以及 `Message.TextPart` 定义（`src/session/message.ts:221-238`）后确认：
- OpenCorvus 已存在完整、前后端共享的可见可折叠系统上下文原语：`TextPart { type: "text", kind: "context", source: "system", metadata }`（`src/session/prompt/parts.ts:48-68` 的 `localFileContextParts` 与 `packages/overlay/src/components/CardParts.tsx:219-263` 的 `<Disclosure.Root>` 折叠渲染已在使用）。
- `expert-squad/mutation-authorization.ts:74` 已明确要求 `part.kind === "user_content" && part.source === "user"`，因此 `kind: "context", source: "system"` 天然不构成用户授权；`ProjectMemory.captureMessageInTransaction` 读取 `UserInputProvenance.literalText`，不会被上下文分片污染。
- 采用该现有原语（而非插入独立 `role: "user"` 消息）可同时保证：不破坏 `lastUser`/`anchor_id`/`shouldEnterStandby`/用户轮次计数、不破坏 `deepseek-reasoner` 同轮思考链、零数据库表迁移、全 Provider（OpenAI / Anthropic / DeepSeek / Gemini / Bedrock / OpenRouter）追加写 100% 命中 KV Cache（彻底消除原尾部折叠在非尾部-system Provider 上每步改写上一尾消息导致的缓存击穿）。

#### 落盘方案

1. **共享协议契约（`packages/transport-protocol/src/index.ts`）**：
   - 在 `LOCAL_FILE_CONTEXT_METADATA_KEY` 旁新增 `RUNTIME_CONTEXT_METADATA_KEY = "runtime_context"` 与 `RuntimeContextMetadataSchema`（`{ version: 1, kind: "calendar" | "skills_delta" | "continued_user_input", snapshot: string }`）。
2. **单一事实来源模块（`packages/opencorvus/src/session/runtime-context.ts`）**：
   - 统一日历格式化（`formatCalendar`）、`<current_time_reminder>` 文本（对标 Codex `CurrentTimeReminder`）、`<newly-mounted-skills>` 文本、以及中插用户输入提醒文本。
   - `latestActiveCalendarInTransaction(db, sessionID, sessionCreatedAt)`：以最新已完成压缩检查点为界，查询其后最新一条携带 `runtime_context(kind="calendar")` 的 `PartTable` 或 `ToolPartOutcomeTable` 记录；若无则回退至 `formatCalendar(new Date(sessionCreatedAt))`。
   - `buildUserMessageRuntimeContextPartsInTransaction(db, input)`：在 `Session.persistMessageBundleRows` 为新 `role === "user"` 消息落盘时，同一 SQLite 事务内原子附加：
     - **日期/时区变化（`calendar`）**：当 `formatCalendar(new Date(info.time.created))` 异于 `latestActiveCalendarInTransaction` 时附加一条（同日零写入、同新日后续消息零重复、跨重启与跨压缩后均精确感知）。
     - **轮次中插用户输入（`continued_user_input`）**：当 `info.deliveryLane === "next_step" && info.author === "user"` 且存在非空用户正文时附加一条（原用户正文 `TextPart` 保持逐字不变，保留 `53125b301` 用户权威契约）。
   - `loadSkillSurfaceBaseline` / `saveSkillSurfaceBaseline`：将首轮（及压缩后首轮）`<available_skills>` 基线写入 `SessionEventLog`（`control_kind: "skill_surface_baseline"`），跨重启仍保持 `system[0]` 100% 字节恒等；`announcedSkillNamesFromMessages` 汇总活跃历史中已通过 `skills_delta` 或已完成 `capability_search` 宣布过的技能，避免重复写入。
3. **移除旧隐藏路径（单一事实来源）**：
   - `src/session/index.ts`：`persistMessageBundleRows` 原子写入用户消息运行时上下文分片；导出 `Session.appendRuntimeContextPart`（幂等且遵守 `taskRootMessageIsImmutable` 不可变边界）。
   - `src/session/first-message-title.ts`：`openingTitle` 跳过 `part.kind === "context"`。
   - `src/session/processor.ts`：单轮长工具执行跨越午夜且无新用户消息到达时，在首批落盘工具结果的 `output` 与 `metadata[RUNTIME_CONTEXT_METADATA_KEY]` 上原子记录一次 `<current_time_reminder>`（在重复调用指纹计算之后，同批至多记录一次）。
   - `src/session/system.ts`：删除 `sessionCalendarBlocks` 的 `volatileDelta` 产出，改为纯静态 `sessionCalendarBaseline`；`sessionSkills` 改为持久化基线 + 返回纯结构化 `newlyMounted`（删除 `volatileDelta`）。
   - `src/session/loop.ts`：删除 `runtime:calendar`、`runtime:skills-delta`、`continued-user-input` 三个易变 system 注入；在 `buildPrompt`（`admitTurn` 之前）对尚未宣布的新增技能及跨午夜延迟投递场景通过 `Session.appendRuntimeContextPart` 持久化并投影。
   - `src/runtime/agent-loop.ts`：删除 `continuedUserInputSystem` 与 `buildPrompt` 中的 `continuedUserSystem` 参数。
   - `src/session/prompt-assembler.ts`：从 `VOLATILE_SYSTEM_LABELS` 删除 `"runtime:calendar"`、`"runtime:skills-delta"`、`"continued-user-input"`；仅保留终态单步 `"max-steps"`、`"session-state"` 与 Task Orchestrator 实时派生视图 `"runtime:orchestrator-*"`。
4. **前端可见折叠渲染与国际化（`packages/overlay/src/`）**：
   - `components/CardParts.tsx` 复用 `<Disclosure.Root variant="surface">` 折叠展示三种 `runtime_context` 分片；`services/conversation-search.ts` 将其纳入原文字面检索；`i18n/zh-CN.json` 与 `i18n/en-US.json` 补齐全部本地化标签；启动隔离真实 dev 服务并通过可见浏览器截图验收中英文折叠/展开状态。
5. **文档与测试**：
   - 更新 `specs/current/architecture/06-provider.md`；新增 `test/session/runtime-context-persistence.test.ts` 正向契约测试，并按新契约更新 `test/sota-wave4-streaming-reads-profiles-calendar.test.ts`、`test/sota-harness-unified-shell-ptc-escalation.test.ts`、`test/session-user-authority-projection.test.ts`、`test/harness-p0-p1-modernization.test.ts`。

---

## 4. P1-1：观察微压缩改为可恢复的明确标记

- 现状：`session/tool-context-pruning.ts:6` 标记为 `[... tool result middle pruned ...]`，对 `read` 结果保留开头 1200、结尾 800 字符，不说明删了多少、如何恢复。
- 榜样：Anthropic `clear_tool_uses_20250919` 与 Claude Code microcompact 用明确占位文本说明“结果已被清除”；Codex 截断工具输出时标注省略量。
- 方案：新增回执版本 2，标记写明原始字符数、省略字符数和“如需完整内容请重新调用原工具”；版本 1 回执继续按原字节重放（保证已发送前缀不变），新回执使用版本 2。
- 测试：回执版本 1 重放字节不变；版本 2 标记包含省略量与恢复说明。

## 5. P1-2：请求 JSON schema 时强制结构化输出

### 5.1 现状与代码证据

1. `src/runtime/turn-budget.ts:22-23`：`STRUCTURED_OUTPUT_DESCRIPTION` 写为 `"Record structured data matching the requested schema when it is useful; also summarize the turn in the visible assistant message."`，把 `StructuredOutput` 描述为可选动作。
2. `src/runtime/turn-budget.ts:170-175`：`structuredOutputToolChoice` 恒返回 `undefined` 且全仓无调用点。
3. `src/session/message.ts:182-187`：`OutputFormatJsonSchema` 定义了 `retryCount`（默认 `2`），全仓零消费点。
4. `src/runtime/agent-loop.ts:431-438`：在 `isLastStep && responseEncoder` 时把 `tools` 替换为 `{ StructuredOutput }`，破坏了 Byte-0 工具表并击穿对话前缀 KV Cache；且 `toolChoice` 仍为 `undefined`。
5. 当模型在 `format.type === "json_schema"` 轮次以纯文本 `finish: "stop"` 结束且未调用 `StructuredOutput` 时，`shouldEnterStandby` 直接放行，调用方静默收到 `structured: undefined` 且无错误。

### 5.2 外部榜样与 Provider 协议取证

- **OpenAI Codex CLI（`output_schema`）**：调用方要求结构化输出时，回合不能以未满足 schema 的纯文本静默成功。
- **OpenAI / Anthropic / Gemini / Bedrock 强制工具选择**：普通探索步保留完整工具表且不锁死 `tool_choice`，以便先读取/检索证据；在末步或缺失结构化输出的恢复步，通过 `tool_choice: { type: "tool", toolName: "StructuredOutput" }` 强制调用目标工具，同时保持 Byte-0 `tools` 数组字节恒等以命中 KV Cache。
- **已核对的思维模式与强制 `tool_choice` 兼容性**：
  - `@ai-sdk/openai`、`@ai-sdk/google`、`@ai-sdk/openai-compatible`、GitHub Copilot 均原生支持 `{ type: "tool", toolName }`。
  - 已安装 `@ai-sdk/anthropic`（`dist/index.js:1877`）与 `@ai-sdk/amazon-bedrock`（`dist/index.js:353`）在 `rejectsForcedToolUse` 时自动安全降级。
  - 官方 DeepSeek API 文档明确：`deepseek-reasoner` 在开启思考模式时拒绝 `tool_choice="required"` 或指定函数并返回 HTTP 400，需在强制工具调用请求上附加 `thinking: { type: "disabled" }`；`zai`/`zhipuai` 同理；DashScope Kimi 已在 `ProviderTransform.optionsForToolRequest` 中处理 `enable_thinking: false`。

### 5.3 落盘方案

1. **`src/runtime/turn-budget.ts`（单一事实来源）**：
   - 更新 `STRUCTURED_OUTPUT_DESCRIPTION`，明确要求在结束本轮前必须调用 `StructuredOutput` 提交符合 schema 的最终结构化结果（可先调用其他工具收集证据）。
   - 实现 `structuredOutputToolChoice(format, { force })`：`format?.type === "json_schema" && force` 时返回 `{ type: "tool", toolName: "StructuredOutput" }`，其余情况返回 `undefined`。
   - 提供纯函数契约：`STRUCTURED_OUTPUT_ENFORCEMENT_EXTRA_KEY`、`readStructuredOutputEnforcement`、`structuredOutputEnforcementAttempt`、`structuredOutputMaxRetries`、`isStructuredOutputEnforcementMessage`、`formatStructuredOutputEnforcementPrompt`、`missingStructuredOutputError`（复用既有已纳入 `Message.Assistant.error` 联合与 OpenAPI 契约的 `Message.StructuredOutputPayloadError`，零 schema 迁移）。
2. **`src/provider/transform.ts`（`optionsForToolRequest`）**：
   - 当 `toolChoiceForcesToolCall(toolChoice)` 为真时，除既有 DashScope Kimi（`enable_thinking: false`）外，对 DeepSeek 推理模型与启用了 `thinking.type === "enabled"` 的 `zai`/`zhipuai` 模型下发 `thinking: { type: "disabled" }`，避免 HTTP 400。
3. **`src/runtime/agent-loop.ts`**：
   - `TurnStepConfig` 新增 `forceStructuredOutput?: boolean`；`TurnStepExecutionResult` 新增 `finish?: string`。
   - 所有步骤（含 `isLastStep` 与 `forceStructuredOutput` 恢复步）一律保留 Byte-0 `prepared.tools` 原样不变，不再裁剪为单工具 `{ StructuredOutput }`；当 `responseEncoder` 已绑定且 `(isLastStep || turnConfig.forceStructuredOutput)` 时下发 `structuredOutputToolChoice(turnConfig.outputFormat, { force: true })`。
4. **`src/session/loop.ts`**：
   - `resolveTurnConfig` 将 `isStructuredOutputEnforcementMessage(input.lastUser)` 透传为 `forceStructuredOutput`。
   - `beforeAssistantCompletion`：若 `format.type === "json_schema"` 且 `localStructured === undefined`、无既有错误、非摘要且 `(message.finish !== "tool-calls" || isLastStep)`，当 `attempt >= maxRetries`（含调用方显式指定 `retryCount: 0`）时，直接写入 `Message.StructuredOutputPayloadError` 并将 `message.finish` 置为 `"error"`。
   - 新增 `evaluateStructuredOutputContract(message, sourceUser)`（复用既有 `evaluateTurnStopHook` 的持久化控制消息 + `SessionPromptState.retargetReplyCallbacks` 原语）：当 `attempt < maxRetries` 且模型未产生 `structured` 时，持久化一条真实可见的 `author: "orchestrator"`、`kind: "control"`、`source: "system"` 续步消息（携带原 `format` 与递增 `attempt`），不污染 `ProjectMemory` 与用户权威，满足全 Provider 须以 `user` 轮结尾的协议约束，并在下一步强制 `toolChoice: { type: "tool", toolName: "StructuredOutput" }`。
5. **文档与正向契约测试**：
   - 更新 `specs/current/architecture/06-provider.md`；更新 `test/runtime/agent-loop.test.ts`；新增 `test/session/structured-output-enforcement.test.ts` 覆盖：多步先查后结构化、纯文本提前停止经强制 `toolChoice` 恢复且 Byte-0 工具表不变、非法参数校验错误后恢复、`retryCount` 耗尽或 `retryCount: 0` 返回明确 `StructuredOutputPayloadError`、以及 DeepSeek/Kimi/Zhipu 思考模式冲突处理。

## 6. P2：重复调用硬熔断观测与 `capability_search` 工具表缓存损失量化

### 6.1 现状与证据

1. **#5 重复调用保护缺少可聚合遥测**：`src/session/processor.ts:2231-2345` 在 `advisory`、`soft_warn`、`hard_break` 时只写 `log.warn`；`tool_result` 事件已有 `error_kind`（`repeated-tool-call-warning` / `repeated-tool-call-hard-break`），但 P0-1 的 `advisory` 未写入 `ToolPart` 元数据与 `SessionEventLog`，`HarnessBenchmarkScorecard`（`src/session/event-log.ts:89-117,478-629`）完全看不到三层保护的触发与自愈比例。
2. **#7 `capability_search` 工具表变更缺少 KV Cache 损失量化**：
   - `src/session/prompt-composition.ts:136-146` 已对 `tools` / `system` / `message` 分块计算指纹，但 `src/session/llm.ts:356-393` 仅在 `AgentTrace.isEnabled() && taskID` 时记录单步指纹，缺少按会话序列统计 `firstDivergentLabel === "tools"` 导致的前缀失效与实测缓存损失。
   - `SessionEventLog` 的 `tool_result` 事件未投影 `capability_search` 实际激活的 Provider 工具数（区分 `tool`/`mcp_tool` 变更与仅揭示 `skill`），`HarnessBenchmarkScorecard` 无法将“工具表揭示后下一步”的缓存命中率与“稳态后续步”分开量化。
3. **服务端 `defer_loading` 可行性核对（已查 Anthropic / OpenAI 官方文档与本地 SDK）**：
   - Anthropic Messages API（`@ai-sdk/anthropic` `deferLoading` + `tool_search_tool_bm25_20251119` / `tool_reference`）与 OpenAI Responses API（`@ai-sdk/openai` `gpt-5.4+` `defer_loading` + `tool_search`）均通过把完整目录前置声明为 `defer_loading: true` 并在对话尾以 `tool_reference` 内联展开，避免改写顶层 `tools` 数组而保护 KV Cache。
   - **局限**：DeepSeek、Google Gemini、Bedrock 非 Claude 模型、OpenRouter、Kimi、Zhipu 均无服务端 `defer_loading`；Anthropic 禁止在 `defer_loading: true` 工具上挂 `cache_control`，且仍需首轮提交完整延迟工具清单，无法覆盖尚未懒连接的 MCP（Model Context Protocol，模型上下文协议）服务器或技能（`skill` / `mission_skill`）。因此现阶段不得盲目替换 `capability_search`，必须先落盘零额外开销的精确缓存损失计量，再用真实数据决定是否仅对 Anthropic / OpenAI Responses 启用可选优化。

### 6.2 落盘方案

1. **`src/session/processor.ts` & `src/session/index.ts`（零新增事件行投影）**：
   - 导出 `REPEAT_CALL_GUARD_METADATA_KEY = "repeat_call_guard"`；在 `advisory`（完成与失败路径）、`soft_warn`、`hard_break` 持久化 `ToolPart` 元数据时附带 `{ action, count, cycle_length, same_step_count? }`。
   - 在 `updatePartRow` 既有 `SessionEventLog.appendInTransaction(..., { kind: "tool_result" })` 写入点同步投影：`repeat_guard`（若有）与 `capability_search` 实际激活的 Provider 工具数 `capability_reveal_tools`（仅统计 `tool` / `mcp_tool`，不含 `skill`）。不增加任何额外 `SessionEventLog` 行，保持既有事件序列契约。
2. **`src/session/event-log.ts`（`HarnessBenchmarkScorecard` 确定性计量）**：
   - 扩展 `HarnessBenchmarkScorecard` 与 `formatHarnessScorecard`：
     - 重复调用保护：`repeatCallAdvisories`、`repeatCallSoftWarnings`、`repeatCallHardBreaks`（兼容旧日志的 `error_kind`），并在 `repeatCallHardBreaks > 0` 时输出诊断 `finding`。
     - `capability_search` 缓存影响：`capabilitySearchCalls`、`capabilityToolRevealEvents`、`postRevealFollowUpTurns`、`postRevealCacheHitRatePct`、`steadyFollowUpCacheHitRatePct`、`estimatedRevealCacheLossTokens`（仅在会话存在真实缓存上报时按 `max(0, prevPromptTokens - currCacheReadTokens)` 统计），并在揭示后缓存命中显著下降（≥20 个百分点）或重算前缀 ≥2,000 tokens 时输出诊断 `finding`。
3. **`src/session/prompt-composition.ts`（纯序列分析器）**：
   - 新增 `analyzePromptCompositionSeries(samples)`，基于 `comparePromptComposition` 单源聚合多步请求的 `appendOnlyTransitions`、`toolTableDivergences`、`systemDivergences`、`messagePrefixDivergences`、`estimatedToolTableLostPrefixTokens`、`observedToolTableCacheLossTokens` 及逐跳新增/移除工具列表。
4. **文档与正向契约测试**：
   - 更新 `specs/current/architecture/03-control.md` 与 `06-provider.md`；新增 `test/session/p2-harness-telemetry.test.ts` 验证重复调用三层投影、`capability_search` 揭示缓存损失精确分账以及 `analyzePromptCompositionSeries` 序列归因。

---

## 7. 实施记录

- 2026-12-13：完成证据收集与本规格；P0-1 等待 Wave 4 提交 `processor.ts` / `tool-pipeline.ts` 后实施。
- 2026-12-13：P1-1 完成（因 P0-1 所需文件被 Wave 4 占用，先行实施不冲突的 P1-1）。
  - 代码：`src/session/tool-context-pruning.ts` 新增 `CURRENT_VERSION = 2`、`marker(version, omitted, total)`、`projectedChars`，`project` 显式接收回执版本；回执 `version` 改为 `1 | 2`，校验改为按版本计算 `charsAfter` 并要求投影确实缩短；`src/session/observation-micro-compaction.ts` 新回执写版本 2 且只锁存能缩短的结果；`src/session/message.ts` 按回执版本投影。
  - 公共契约：重新生成 `packages/sdk/openapi.json` 与 `packages/sdk/js/src/gen/types.gen.ts`，差异仅为 `ToolContextPruningReceipt.version: 1 | 2`；版本 1 已有回执继续按原字节重放，无需数据迁移。
  - 验证：`test/session/tool-context-pruning.test.ts` 12/12（新增版本 2 标记、计数与回执解析正向用例；既有用例显式固定版本 1 重放）、`test/mcp-tool-result-model-projection.test.ts` 15/15、`test/sota-wave2-thinking-microcompaction-ast-worktree-lsp-eval.test.ts` 7/7（真实水位锁存后投影包含“省略量 / 原始量”标记）；`packages/opencorvus` `tsc --noEmit` 0 错误；`docs:check`、`check:architecture-index` 通过。三个测试文件需分别运行：同进程合并运行会触发测试夹具的 `Bus process settlement is already in progress`，与本改动无关。
  - 架构文档：`specs/current/architecture/06-provider.md` 微压缩段补充回执版本与标记契约。
- 2026-12-13：P0-1 完成（Wave 4 已于 `6ca6fb2ee` 提交同文件）。
  - 代码：`src/session/processor.ts` 在持久化前计算提醒，完成路径把 `<system-reminder>` 追加进 `ToolPart.state.output`，失败路径追加进 `failure.message`；重复判定指纹仍用原始输出。`src/runtime/tool-pipeline.ts` 的 `onCompleted` / `onError` 可返回已持久化的结果或错误，批次结果与持久化记录一致；删除 `buildFollowUpToolStepMessages` 的 `advisories` 临时拼接。
  - 验证：`test/runtime/tool-pipeline.test.ts` 7/7（新增“批次结果携带已持久化文本”用例）、`test/session-repeated-tool-call-loop.test.ts` 27/27（含两条不传 `stopWhen` 的真实生产多消息步进用例，分别验证工具完成与工具失败路径下提醒写入持久化 `ToolPart` 且进入下一步真实 HTTP 请求体）、`test/sota-wave3-harness-ergonomics-p0.test.ts` 4/4；`tsc --noEmit`、`check:module-topology`、`check:architecture-index`、`docs:check`、`check:dead-code` 均 0 错误。
  - 架构文档：`specs/current/architecture/03-control.md` 重复调用契约改为“提醒追加进持久化工具结果”。
- 2026-12-13：P0-2 完成（按用户确认的 Codex 方案，在 Wave 4 `6ca6fb2ee` 之上以可见、只追加的持久化 `TextPart(kind="context", source="system")` 替换三类只发给模型的隐藏运行时提醒）。
  - 共享协议与后端：`packages/transport-protocol/src/index.ts` 新增 `RUNTIME_CONTEXT_METADATA_KEY` 与 `RuntimeContextMetadataSchema`（`calendar` / `skills_delta` / `continued_user_input`）；新增单一事实来源 `src/session/runtime-context.ts`；`src/session/index.ts` 在 `persistMessageBundleRows` 同事务原子落盘跨日日历与 `next_step` 真人用户输入提醒，并导出幂等且遵守不可变边界的 `Session.appendRuntimeContextPart`；`src/session/processor.ts` 在长工具跨午夜落盘时于首个结算 `ToolPart` 记录一次 `<current_time_reminder>`；`src/session/system.ts` 移除 `sessionCalendarBlocks`/`sessionSkills` 的 `volatileDelta` 隐藏块并持久化 `<available_skills>` 基线；`src/session/loop.ts` 将待落盘的运行时上下文与技能基线延迟至 `ensureTurnAdmitted()`（预准入预测压缩门控之后）落盘，保持预测压缩前零幽灵写库与事件日志行；`src/runtime/agent-loop.ts` 删除 `continuedUserInputSystem`；`src/session/prompt-assembler.ts` 从 `VOLATILE_SYSTEM_LABELS` 移除 `continued-user-input`、`runtime:calendar`、`runtime:skills-delta`；`src/session/first-message-title.ts` 跳过 `kind === "context"` 分片。
  - 前端与视觉验收：`packages/overlay/src/components/CardParts.tsx` 复用 `<Disclosure.Root variant="surface">` 折叠呈现三类运行时上下文；`services/conversation-search.ts` 纳入字面搜索；`i18n/zh-CN.json` 与 `i18n/en-US.json` 补齐本地化文案；真实隔离 dev 服务 + 可见桌面浏览器（1440×900）中英文折叠/展开截图验收通过，并在首轮视觉检查中发现并修复了 `packages/overlay/src/utils/timeline-order.ts` 用 `localeCompare` 比较 Base62 `orderKey` 导致同毫秒分片乱序的根因（改为与后端一致的 ASCII 码点比较，二次截图确认顺序为：用户正文 → 日期与时区更新 → 新增已挂载技能）。
  - 验证：`test/session/runtime-context-persistence.test.ts` 5/5、`test/session-user-authority-projection.test.ts` 2/2、`test/sota-wave4-streaming-reads-profiles-calendar.test.ts` 6/6、`test/sota-harness-unified-shell-ptc-escalation.test.ts` 7/7、`test/harness-p0-p1-modernization.test.ts` 6/6、`test/kv-cache-prefix-architecture.test.ts` 7/7、`test/sota-harness-alignment.test.ts` 7/7；`packages/transport-protocol`、`packages/opencorvus`、`packages/overlay` `tsc --noEmit` 0 错误；`check:i18n`、`check:module-topology`、`check:architecture-index`、`docs:check`、`check:dead-code` 均通过。
  - 架构文档：`specs/current/architecture/06-provider.md` 更新为持久化运行时上下文单源契约。
- 2026-12-13：P1-2 完成（`format.type === "json_schema"` 强制结构化输出、Byte-0 工具表 KV Cache 保护与多 Provider 思维模式防冲突）。
  - 代码：`src/runtime/turn-budget.ts` 将 `STRUCTURED_OUTPUT_DESCRIPTION` 改为必选约束、实现 `structuredOutputToolChoice(format, { force })` 与结构化强制续步纯函数契约（复用 `Message.StructuredOutputPayloadError`）；`src/provider/transform.ts` 在 `optionsForToolRequest` 中为强制 `toolChoice` 扩展 DeepSeek 推理模型与 Zhipu/ZAI 的 `thinking: { type: "disabled" }`（延续既有 DashScope Kimi 处理，避免 HTTP 400）；`src/runtime/agent-loop.ts` 在 `isLastStep` 与 `forceStructuredOutput` 恢复步保持 Byte-0 `prepared.tools` 原样不变并通过 `toolChoice` 锁至 `StructuredOutput`；`src/session/loop.ts` 与 `src/session/processor.ts` 接入 `evaluateStructuredOutputContract`（按 `format.retryCount` 持久化可见 `author: "orchestrator"`、`kind: "control"` 续步控制消息并重绑回复回调）以及重试耗尽/`retryCount: 0` 时的原子 `StructuredOutputPayloadError`（`finish: "error"`）与 `Session.Event.Error` 发布。
  - 验证：`test/session/structured-output-enforcement.test.ts` 4/4、`test/runtime/agent-loop.test.ts` 5/5、`test/capability/structured-output-base-budget.test.ts` 2/2、`test/harness-deep-hardening.test.ts` 6/6、`test/provider-tool-literal-schema.test.ts` 10/10、`test/provider-tool-null-values.test.ts` 15/15；`packages/opencorvus` `tsc --noEmit` 0 错误；`check:module-topology`、`check:architecture-index`、`docs:check`、`check:dead-code` 均通过。
  - 架构文档：`specs/current/architecture/06-provider.md` 同步更新末步 Byte-0 工具表不变性与 `StructuredOutput` 强制/错误契约。
- 2026-12-13：P2 完成（重复调用三层保护遥测、`capability_search` 工具表揭示 KV Cache 损失计量与 `prompt-composition` 序列分析器，以及 Anthropic/OpenAI `defer_loading` 可行性边界评估）。
  - 代码：`src/session/event-log.ts` 导出 `REPEAT_CALL_GUARD_METADATA_KEY` 与 `parseRepeatCallGuardTelemetry`，并扩展 `HarnessBenchmarkScorecard` / `evaluateHarnessScorecard` / `formatHarnessScorecard` 统计 `repeatCallAdvisories` / `repeatCallSoftWarnings` / `repeatCallHardBreaks` 及 `capabilitySearchCalls` / `capabilityToolRevealEvents` / `postRevealFollowUpTurns` / `postRevealCacheHitRatePct` / `steadyFollowUpCacheHitRatePct` / `estimatedRevealCacheLossTokens`（自动输出硬熔断与缓存损失 `findings`）；`src/session/processor.ts` 在 `advisory` / `soft_warn` / `hard_break` 持久化 `ToolPart` 元数据中记录 `repeat_call_guard`；`src/session/index.ts` 在既有 `tool_result` 事件中零新增行投影 `repeat_guard` 与 `capability_reveal_tools`（仅计 `tool` / `mcp_tool`，不含仅技能揭示）；`src/session/prompt-composition.ts` 新增纯序列分析器 `analyzePromptCompositionSeries`。
  - 验证：`test/session/p2-harness-telemetry.test.ts` 3/3、`test/session-repeated-tool-call-loop.test.ts` 27/27、`test/sota-wave2-thinking-microcompaction-ast-worktree-lsp-eval.test.ts` 7/7、`test/prompt-composition-fingerprint.test.ts` 10/10、`test/sota-harness-alignment.test.ts` 7/7；`packages/opencorvus` `tsc --noEmit` 0 错误；`check:module-topology`、`check:architecture-index`、`docs:check`、`check:dead-code` 均通过。
  - 架构文档：`specs/current/architecture/03-control.md` 与 `specs/current/architecture/06-provider.md` 同步记录重复调用三层遥测与 `capability_search` 揭示缓存损失量化契约。
