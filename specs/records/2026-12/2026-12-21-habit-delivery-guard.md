# 基于用户习惯的智能体交付自动质检与拦截方案（Habit Delivery Guard）

> 日期：2026-12-21  
> 实施分工：主代理负责行业调研、架构裁决、规格落盘、逐文件审查、OpenAPI / SDK / 文档同步、后端与前端门禁验证、可见 Chromium 实拍验收与提交推送；本地 Codex CLI Astra（`gpt-6.3-astra`）分 Pass A（后端）与 Pass B（前端）实施核心代码与正向单测。

---

## 1. Recall（原始需求、确认决策与硬约束）

### 1.1 用户原始需求与已确认决策
- **用户原始要求**：「能不能实现一个东西，就是根据用户的习惯，自动拦截 agent 做的不好的任务？先调查有没有这么做的，学习经验再进行深入的方案设计，用 astra 对方案进行实施」
- **用户已确认的两项核心产品拍板**：
  1. **拦截处置策略**：默认**自动打回让 Agent 立刻返工**（单轮硬上限默认 2 次，超过上限后不再循环，诚实交付并在回复上附带清晰的未满足习惯提醒交由用户确认）；同时在设置页支持一键切换为**「仅提醒不返工（`advisory`）」**或**「关闭（`off`）」**。
  2. **默认启用时机**：**只要已沉淀出个人或项目习惯**（`Global USER_MEMORY.MD` / 显式全局笔记 / `Project MEMORY.MD` / `.opencorvus/MEMORY.md`），即对**有实质执行的任务**自动开启；纯闲聊、简单问答、或 Agent 正在向用户反问澄清时零延迟自动跳过，并支持随时一键关闭。

### 1.2 硬约束（`AGENTS.md`）
1. **单一事实源，零平行影子库**：用户习惯直接复用 `GlobalUserMemory`（`USER_MEMORY.MD` + `GlobalUserMemoryNoteTable`）与 `ProjectMemory`（`MEMORY.MD` + `.opencorvus/MEMORY.md`），禁止新增第二套平行习惯数据库或手工维护另一份重复偏好配置。
2. **全流式 LLM 交互**：质检裁判模型调用必须使用 `LLM.stream`（通过 `collectLLMText`），严禁任何非流式/批量调用。
3. **真实可见参与者消息，零合成/隐藏消息**：
   - 自动打回模式（`intercept`）复用既有 `SessionLoop.prepareTurnCompletion` -> `continuation("hook", ...)` 原子提交路径，生成真实持久化且前端清晰可见的 `author: "hook"` 质检拦截消息，驱动 Agent 带着确凿证据立刻返工。
   - 仅提醒模式（`advisory`）与达到上限后诚实放行（`exhausted`）将结构化质检结果直接写入当前交付的 `Message.Assistant.habitGuard`，与该条助手回复在同一提交边界原子持久化并直接呈现给用户，不伪造额外消息、不隐藏状态。
4. **不越权、不教模型选工具、不污染评测回放**：
   - 质检裁判聚焦**交付成果是否违背用户明确/已学习惯或留有未验证/未完成缺陷**，绝不做硬编码正则路由或工具选择流程门；
   - **当轮用户明确指令优先级永远高于历史习惯**；
   - 严格跳过 RSI（Recursive Self-Improvement，递归自进化）回放项目（`project.replay_run_id IS NOT NULL` / `session.metadata.rsiRunID`）、内部维护会话（`session.kind === "system"`）、子代理中间会话（`session.parentID != null`）与工具控制挂起态（`committedToolControl === true`）。
5. **模块无环与纯正向单测**：新增模块必须保持 DAG（Directed Acyclic Graph，有向无环图）干净通过 `check:module-topology`；后端与前端核心逻辑配备聚焦正向单测，禁止任何 UI 自动化测试，UI 验收采用真实隔离服务 + Windows Node.js Playwright 可见 Chromium（`headless: false`）人工审图。

### 1.3 已读代码与全仓检索结论
- **既有 `Stop` 拦截原子续跑链路**：
  - `packages/opencorvus/src/session/loop.ts`（`prepareTurnCompletion`）：在助手消息完成提交前触发 `session.stop`，支持 `StopHookControlOutput`，通过 `continuation("hook", ...)` 原子写入 `author: "hook"` 消息并跟踪 `origin.extra.stop_hook.block_count`（硬上限 `MAX_CONSECUTIVE_STOP_HOOK_BLOCKS = 8`）。
  - `packages/opencorvus/src/session/processor.ts`（`beforeAssistantCompletion`）：若返回 `continuation`，清除草稿 `finish` 并在单个 SQLite `immediateTransaction` 中原子持久化草稿与续跑消息，随后 `"restart"` 续跑；若返回 `undefined`，则连同 `input.assistantMessage` 上的更新字段一起执行唯一一次不可变完成提交。
  - `packages/opencorvus/src/session/completed-reply.ts` 与 `event-log.ts`：已完整支持 `author === "hook"` 的 `stop_hook` 续跑链恢复、计步与重绑定。
- **既有用户习惯沉淀与展示面**：
  - `packages/opencorvus/src/memory/global-user-memory.ts`：`GlobalUserMemory.readForPrompt()` 提供当前已整理 `USER_MEMORY.MD`；`GlobalUserMemory.listNotes()` 提供用户显式全局习惯笔记。
  - `packages/opencorvus/src/memory/project-memory.ts` 与 `injection.ts`：`ProjectMemory.readDocument(projectID)` 与 `MemoryInjection.readWorkspaceMemoryMarkdown(workspaceRoot)` 提供当前项目记忆与 `.opencorvus/MEMORY.md`。
  - `packages/overlay/src/components/settings/MemoryContextPanel.tsx`：紧贴「个人偏好（`USER_MEMORY.MD`）」展示区，是放置「习惯交付质检」极简配置卡片的最自然单一入口。
- **既有对话渲染与 RSI 观察结算链路**：
  - `packages/overlay/src/services/tree/{message-facts.ts,timeline.ts,commit.ts,hydration.ts,hierarchy.ts}` 与 `packages/overlay/src/store/card-tree.ts`、`ChatBubble.tsx`、`utils/message.ts`：消息元数据从 `info` 统一投影到 `CardNode`，目前 `userMessageAuthorLabel("hook")` 仅裸显示 `"hook"`，尚未渲染结构化质检卡片。
  - `packages/opencorvus/src/rsi/occurrence.ts`（`settleOccurrence`）：负责结算 session / task / mission 发生记录并向 `FrictionCollector` 写入真实摩擦信号，可将已修复的 `habit_guard` 拦截记录自然回流为 `verifier_rejection_recovery`，形成“即时拦截兜底 + 长期自进化根治”闭环。

---

## 2. 业界调研与关键经验吸收

1. **Claude Code `Stop` Hook（脚本 + Prompt/Agent 裁判）**：证明被动 `CLAUDE.md` 提示词在长任务里极易漂移，必须在完成边界拦截；但必须配备硬重试上限、显式 `stop_hook_active` 防循环保护以及真实工作区/工具证据。
2. **OpenAI Agents SDK Output Guardrails**：证明输出边界校验能有效拦住不合格交付，但同步全量质检会拖垮普通问答延迟，必须用零成本前置快筛将简单问答/澄清排除在外。
3. **PRELUDE / CIPHER & Reflexion / ReflexioAI**：证明基于人类可读、用户可随时编辑的自然语言习惯集做上下文对齐与交付批评，远优于黑盒参数或不可修改的隐式规则。
4. **Self-Correction Paradox（自我纠偏盲区）**：让模型脱离外部证据自评几乎无效；裁判必须拿到**真实工具执行台账（命令、退出码、错误、改动文件、测试结果）+ 用户当轮原始请求 + 真实习惯文本**，才具备高准确率且低误报。

---

## 3. 详细技术方案

### 3.1 配置契约（单一配置面）
在 `packages/opencorvus/src/config/schema.ts` 的 `Config.Info` 顶层新增 `habit_guard`（遵循全局配置与项目配置标准合并，自动进入 OpenAPI 与 JS SDK）：

```ts
export const HabitGuardModeSchema = z.enum(["intercept", "advisory", "off"]).meta({ ref: "HabitGuardMode" })
export type HabitGuardMode = z.infer<typeof HabitGuardModeSchema>

export const HabitGuardConfigSchema = z
  .object({
    mode: HabitGuardModeSchema.default("intercept").describe(
      "Habit-grounded delivery quality review mode: 'intercept' requests automatic repair before delivery, 'advisory' attaches a visible warning without auto-rework, 'off' disables review.",
    ),
    max_interceptions: z
      .number()
      .int()
      .min(1)
      .max(3)
      .default(2)
      .describe("Maximum automatic rework interceptions per user turn before delivering honestly with remaining notes."),
    model: z
      .string()
      .min(1)
      .optional()
      .describe("Optional provider/model override ('provider/model') for the streaming Habit Delivery Guard reviewer."),
  })
  .strict()
  .meta({ ref: "HabitGuardConfig" })
```

默认缺省值等价于 `{ mode: "intercept", max_interceptions: 2 }`；只有当用户实际沉淀了可用习惯源时才会触发流式质检，新用户零开销、零误扰。

### 3.2 结构化持久化契约（零数据库迁移、零合成消息）
在 `packages/opencorvus/src/session/message.ts` 新增共享 Schema `HabitGuardReviewSchema`（并在 `Message.Assistant` 上添加可选字段 `habitGuard: HabitGuardReviewSchema.optional()`）：

```ts
export const HabitGuardCategorySchema = z.enum([
  "habit_violation",
  "unverified_completion",
  "incomplete_request",
  "scope_violation",
])

export const HabitGuardReviewSchema = z.object({
  verdict: z.enum(["intercepted", "advisory", "exhausted"]),
  category: HabitGuardCategorySchema,
  violatedHabit: z.string().min(1).max(400),
  summary: z.string().min(1).max(600),
  evidence: z.string().min(1).max(1200),
  actionableFix: z.string().min(1).max(800),
  habitSources: z.array(z.enum(["global_memory", "global_note", "project_memory", "workspace_memory"])).min(1),
  attempt: z.number().int().min(1),
  maxAttempts: z.number().int().min(1),
  modelID: z.string().optional(),
  providerID: z.string().optional(),
  reviewedAt: z.number().int().nonnegative(),
})
```

两种真实持久化载体（单一语义结构，完全复用于 UI 与 RSI）：
1. **自动拦截续跑（`intercept` 且 `attempt <= maxAttempts`）**：
   - 沿用 `SessionLoop` 的 `continuation("hook", formattedFeedback, { stop_hook: { hook: "habit-delivery-guard", block_count: stopHookBlockCount + 1, habit_guard_block_count: priorHabitBlocks + 1, blocked_message_id: message.id, origin_user_message_id: source.id }, habit_guard: review })`。
   - `formattedFeedback` 为模型可读的精准整改指令（列明违反的具体习惯、客观证据与整改要点）；UI 优先读取结构化 `extra.habit_guard` 渲染极简卡片。
2. **仅提醒（`advisory`）或超限诚实交付（`exhausted`，即 `priorHabitBlocks >= maxInterceptions`）**：
   - 将 `message.habitGuard = review`（`verdict: "advisory"` 或 `"exhausted"`）直接写入即将提交的 `Message.Assistant`，随后由 `SessionProcessor` 原子完成持久化并通过现有 `message.updated` 实时推送到前端，不触发额外 LLM 回合。
   - **重要边界**：即使达到 `maxInterceptions`，若当前轮再次被判不合格，仅标注 `verdict: "exhausted"` 诚实交付，绝不触发第 `maxInterceptions + 1` 次自动返工；若已修好则 `pass`，不附加告警。
   - 为避免超限后多做一次无谓判断：当 `priorHabitBlocks >= maxInterceptions` 时，若上一轮已拦截且本轮完成修复验证仍运行最后一次复核——若通过则直接干净交付（不标告警），若仍违背则标 `verdict: "exhausted"` 并直接交付，保证**最多额外复核 1 次用于确认是否修好，绝对上限 `maxInterceptions + 1` 次裁判调用、最多 `maxInterceptions` 次返工**。

### 3.3 核心模块：`packages/opencorvus/src/session/habit-guard.ts`
单一职责的干净模块（避免引入任何与 `session/loop.ts` 的双向环：`loop.ts -> habit-guard.ts -> memory/ + llm/ + provider/ + config/`，单向无环）：

1. **前置零成本快筛（`evaluateHabitGuardEligibility` — 纯函数，可完整正向单测）**：
   以下任一条件满足即 **0ms 跳过（不调用 LLM）**：
   - `config.habit_guard?.mode === "off"`
   - `message.error || message.finish === "error" || message.summary || abort.aborted || isLastStep || committedToolControl`
   - 非用户交付型会话：`session.kind === "system"` 或 `session.parentID != null` 或 `session.kind` 不在 `["assistant", "orchestrator", "mission"]`
   - RSI 评测回放项目：`isReplaySessionOrProject(session)`（检查 `session.metadata?.rsiRunID` 或 `ProjectTable.replay_run_id IS NOT NULL`）
   - 本轮存在已完成的 `question` 工具调用（说明 Agent 正在主动等待用户澄清/拍板）
   - 回复内容为空（无实际交付正文）
   - **习惯源为空**：同时不存在非空的 `Global USER_MEMORY.MD`、显式 `GlobalUserMemoryNote`、`Project MEMORY.MD` 或 `.opencorvus/MEMORY.md`（满足用户确认的「只要已沉淀出个人/项目习惯才生效」）
   - **非实质任务快筛**：本轮工具调用次数为 0（无任何工具执行、文件编辑或命令运行），且不是已处于 `habit_guard` 返工续跑中，且回复属于短对话/闲聊（例如正文字数 < 400 且无明确代码围栏或完成性交付声明）。确保日常简单问答零延迟！

2. **真实证据包构建（`collectHabitGuardEvidence`）**：
   从本轮真实持久化消息（`executionOrigin` 到当前 `message`）与习惯存储组装严格截断、脱敏后的证据包：
   - **当轮用户原始输入**（保留原始用户请求与同轮后续纠偏，最多 4000 字符）
   - **活跃用户习惯**（带来源标签：`global_memory`、`global_note`、`project_memory`、`workspace_memory`，每段有界截断且经过 `ProviderError.redactSensitiveProviderText` 脱敏）
   - **本轮真实工具执行台账**：扫描本轮所有 `ToolPart`（最多最近 32 条），提取真实 `tool`、关键入参摘要（命令/文件路径/查询）、真实状态（`completed` / `error`）、`exit` 退出码、编辑的文件列表及受限输出尾部预览（每条最多 400 字符），明确统计：总工具数、失败工具数、文件改动数、是否执行过测试/构建/检查命令及成败。
   - **本轮待交付助手回复**（最多 4000 字符）
   - **历史拦截上下文**（若 `priorHabitBlocks > 0`，附带前一次拦截的 `violatedHabit` 与 `actionableFix`，要求裁判重点复核该缺陷是否已真实修复）。

3. **流式独立质检裁判（`reviewDeliveryAgainstHabits`）**：
   - 使用 `LLM.stream` + `collectLLMText`（100% 流式），优先采用 `config.habit_guard?.model`（若配置且有效），否则回退到当前会话模型或 `configuredDefaultModelRef(config)`；若无可用模型或流超时（硬超时 25s）/网络故障，**Fail-Open 放行并记录 `log.warn`**，绝不因质检基础设施异常卡死用户正常对话。
   - 裁判系统提示词硬约束：
     1. 优先级：`当轮用户明确要求 > 项目级规则/记忆 > 全局个人习惯`。若用户本轮明确豁免某条习惯，必须放行。
     2. 默认判定 `{"decision":"pass"}`。仅当存在**高置信度、与真实工具台账或回复原文直接对应的确凿违背**时才返回 `{"decision":"flag", ...}`。
     3. 严禁因措辞喜好、未在习惯中出现的主观挑刺、或 Agent 已诚实汇报阻塞与未完成项而误拦。
     4. 输出语言跟随用户当轮/习惯主要语言，通俗、简短、直指要害。
   - 严格使用 Zod 解析裁判 JSON 输出；解析失败按 Fail-Open 放行。

4. **集成至 `SessionLoop.prepareTurnCompletion`（`packages/opencorvus/src/session/loop.ts`）**：
   - 在现有 `Plugin.dispatchLifecycleHook("session.stop", ...)` 未拦截之后调用 `evaluateHabitDeliveryGuard(...)`；
   - 若返回 `action: "intercept"`：返回 `continuation("hook", ...)`（带上 `stop_hook` 与 `habit_guard` 结构化元数据）；
   - 若返回 `action: "attach"`（`advisory` 或 `exhausted`）：直接设置 `message.habitGuard = review` 并返回 `{ reply }`，随同本次助手回复原子提交；
   - 若返回 `action: "pass"`：零改动正常交付。

5. **闭环回流自进化（`packages/opencorvus/src/rsi/occurrence.ts`）**：
   - 在 `settleOccurrence` 中新增轻量辅助查询 `habitGuardInterceptions(db, x, from, through)`：读取本 occurrence 窗口内 `author = 'hook'` 且 `json_extract(data, '$.extra.habit_guard.verdict') = 'intercepted'` 的真实拦截记录。
   - 当本轮最终成功收敛（`successful === true`）且存在拦截记录时，将每条去重后的拦截记录作为真实 `verifier_rejection_recovery` 摩擦信号写入 `FrictionCollector.append(...)`（target 为 `habit_guard:<category>:<normalizedHabit>`，details 包含 `habit`, `category`, `messageID`, `summary`），使 RSI Gateway 在长期时间窗内能识别“Agent 反复触犯同一用户习惯”并自动发起针对性进化。

### 3.4 前端极简交互与透明呈现（Overlay）
1. **设置页极简控制（`packages/overlay/src/components/settings/MemoryContextPanel.tsx`）**：
   - 紧贴「个人偏好（`USER_MEMORY.MD`）」卡片下方新增「习惯交付质检」设置组（`id="habitDeliveryGuardSection"`），遵循极简通俗中文/英文设计：
     - **模式三选一分段控件（`SegmentedControl`）**：`自动打回修正`（默认）/ `仅提醒不返工` / `关闭`；
     - **单轮最多返工次数**：仅在 `自动打回修正` 模式下显示，简洁的 `1 次 / 2 次 / 3 次` 选择；
     - **当前状态提示**：一眼告知当前已生效的习惯来源（例如「已基于你的个人习惯自动守护实质任务，纯闲聊自动跳过」或「暂未沉淀个人习惯，在上方添加习惯或完成几次对话后自动生效」）；
     - 读写直接走现有 `patchGlobalConfig`（`PATCH /global/config`）与 `appStore.config`，单一配置源。
2. **对话内透明质检卡片（`ChatBubble.tsx` + `tree/{message-facts,timeline,commit,hydration,hierarchy}.ts` + `store/card-tree.ts` + `utils/message.ts`）**：
   - **场景 A（自动拦截续跑卡片 — `author === "hook"` 且携带 `extra.habit_guard`）**：
     - `userMessageAuthorLabel("hook")` 本地化为「习惯质检」/「交付校验」，不再裸露英文 `"hook"`；
     - 渲染紧凑、高对比、低噪音的「习惯质检已拦截 · 自动修正中（第 X/Y 次）」卡片：展示通俗摘要、命中的习惯条、事实依据（折叠/精简展示）、极简 `ⓘ` 悬浮图标（显示类别、习惯来源、模型与时间等技术键值），以及安静的「调整习惯」入口（点击直达 `openConfigDialog("memory")`）。
   - **场景 B（仅提醒 / 达上限后诚实交付卡片 — `Message.Assistant.habitGuard`）**：
     - 紧附在对应助手回复卡片底部（`advisory` 用温和提醒色调，`exhausted` 用醒目提示色调），清晰展示未完全满足的习惯与具体依据 + `ⓘ` 悬浮技术详情 +「编辑习惯」快捷入口。
3. **全双语覆盖（`zh-CN.json` & `en-US.json`）**：所有标题、标签、类别名、模式说明、提示、空状态和无障碍名称完整中英对齐，严格通过 `check:i18n` 与 `check:css-tokens`。

---

## 4. 验证与交付计划

1. **Pass A（Astra 后端实施）**：
   - 新增：`packages/opencorvus/src/session/habit-guard.ts`、`packages/opencorvus/test/session/habit-guard.test.ts`；
   - 修改：`config/schema.ts`、`session/message.ts`、`session/loop.ts`、`rsi/occurrence.ts`；
   - 主代理审计后重新生成 `openapi.json`、`packages/sdk/js/src/gen/*`、`packages/web/src/content/docs/{,zh-cn/}reference/api.mdx`，并验证：`typecheck`、`api:routes-check`、`docs:check`、`check:sdk-imports`、`check:module-topology`、`check:database-migrations` 及全部聚焦正向测试。
2. **Pass B（Astra 前端实施）**：
   - 修改：`packages/overlay/src/store/card-tree.ts`、`services/tree/{message-facts,timeline,commit,hydration,hierarchy}.ts`、`utils/message.ts`、`components/ChatBubble.tsx`、`components/settings/MemoryContextPanel.tsx`、`styles/surfaces/settings.css`（及对话卡片样式）、`i18n/{zh-CN,en-US}.json`，新增纯逻辑正向单测 `packages/overlay/test/habit-guard-presentation.test.ts`；
   - 主代理审计并验证：`check:i18n`、`check:css-tokens`、`typecheck`、`test:unit`、`build`（含 `check:renderer-surface`）与 `check:dead-code`。
3. **可见 Chromium GUI 实拍验收（Windows Node.js Playwright `headless: false` + 独立 `OPENCORVUS_HOME` 服务）**：
   - 实拍「设置 → 记忆与上下文 → 习惯交付质检」亮/暗 × 中/英模式切换与真实持久化；
   - 实拍对话中「自动拦截续跑卡片」、「仅提醒（`advisory`）卡片」、「超限诚实交付（`exhausted`）卡片」以及 `ⓘ` 悬浮详情浮层与「编辑习惯」跳转，逐张 `read_file` 人工审图确认零缺陷。
4. **文档同步与自动提交推送**：更新 `specs/current/architecture/project-memory.md`（或 `03-control.md`）记录习惯交付质检契约，清理并验证全部门禁后创建清晰提交、拉取合并远端并推送至 `origin/main`。

---

## 5. 实施与验收证据（2026-12-21）

### 5.1 实施分工
- **Pass A（后端配置契约 + 流式质检裁判 + `SessionLoop` 原子拦截接入 + RSI 摩擦信号闭环）**：由本地 Codex CLI Astra（`gpt-6.3-astra`）完成核心逻辑实现与 7 个聚焦正向单测；主代理逐文件审查并补齐两处边界打磨（兼容裁判输出 Markdown JSON 代码围栏、`exhausted` 终态复检计数对齐 `maxAttempts`），随后完成 OpenAPI / SDK / API 文档同步重生成与全套后端门禁验证。
  - 新增：`packages/opencorvus/src/session/habit-guard.ts`、`packages/opencorvus/test/session/habit-guard.test.ts`。
  - 修改：`packages/opencorvus/src/config/schema.ts`、`packages/opencorvus/src/session/message.ts`、`packages/opencorvus/src/session/loop.ts`、`packages/opencorvus/src/rsi/occurrence.ts`；同步生成 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/types.gen.ts`、`packages/web/src/content/docs/{,zh-cn/}reference/api.mdx`。
- **Pass B（前端设置面 + 对话三态质检卡片 + 全链路水合/实时投影 + 中英双语）**：由本地 Codex CLI Astra（`gpt-6.3-astra`）完成核心逻辑实现与纯逻辑正向单测；主代理完成审查、死代码检查与可见 Chromium 实拍验收。
  - 新增：`packages/overlay/src/utils/habit-guard.ts`、`packages/overlay/src/components/HabitGuardNotice.tsx`、`packages/overlay/test/habit-guard-presentation.test.ts`。
  - 修改：`packages/overlay/src/store/card-tree.ts`、`packages/overlay/src/services/tree/{contracts,message-facts,timeline,commit,hydration,hierarchy}.ts`、`packages/overlay/src/services/config-dialog-control.ts`、`packages/overlay/src/utils/message.ts`、`packages/overlay/src/components/ChatBubble.tsx`、`packages/overlay/src/components/settings/MemoryContextPanel.tsx`、`packages/overlay/src/styles/surfaces/{chat-bubble,settings}.css`、`packages/overlay/src/i18n/{zh-CN,en-US}.json`。

### 5.2 自动化门禁与聚焦正向单测（全数通过）
- 后端聚焦测试：`bun test packages/opencorvus/test/session/habit-guard.test.ts` — **7 pass / 0 fail**（61 assertions，含真实本地流式 HTTP Provider 端到端拦截 → 返工 → `exhausted` 持久化 + RSI `verifier_rejection_recovery` 闭环验证）。
- 后端与拓扑门禁：`bun run api:routes-check`（50 files, 14 streams）、`bun run docs:check`（470 ops, 28 groups）、`bun run check:sdk-imports`、`bun run check:module-topology --working-tree`（1658 modules, 9398 edges，零新增循环依赖）、`bun run check:architecture-index`、`bun run --cwd packages/opencorvus typecheck` 全部 exit 0。
- 前端门禁与构建：`bun run --cwd packages/overlay check:i18n`（2 locales, 5343 keys）、`bun run --cwd packages/overlay check:css-tokens`（14046 references across 2 documents）、`bun run --cwd packages/overlay typecheck`、`bun run --cwd packages/overlay test:unit test/habit-guard-presentation.test.ts`（6 pass / 0 fail, 22 assertions）、`bun run --cwd packages/overlay build`（含 `check:renderer-surface`）及 `bun run check:dead-code`（本任务零无用文件）全部通过。

### 5.3 可见 Chromium 实拍视觉验收（Windows Node.js Playwright `headless: false` + 独立 `OPENCORVUS_HOME` 服务）
- 使用独立 `OPENCORVUS_HOME` 真实服务（`127.0.0.1:4298/ui`）与真实持久化 SQLite 会话，零前端 API Mock，8 张实拍图逐张人工 `read_file` 审图确认（0 页面报错、0 控制台报错、0 横向溢出）：
  - **设置面与真实跨刷新持久化**：`01-settings-empty-zh-light.png`（空习惯提示 + 默认 `自动打回修正` / `2 次`）→ 实时添加个人习惯并切为 `仅提醒不返工` 刷新页面验证真实后端配置持久化（`advisoryChecked: true`）→ `02-settings-configured-zh-light.png` / `03-settings-configured-zh-dark.png`（状态条实时切换为已自动守护实质任务，亮/暗主题清晰）→ `07-settings-en-light.png`（英文 100% 本地化）。
  - **对话内三态质检卡片与交互**：`04-chat-habit-guard-zh-light.png`（真实持久化 `exhausted` 暖色卡片 + `advisory` 温和提醒卡片）、`05-chat-habit-guard-expanded-hover-zh-light.png`（`intercepted` 第 1/2 次拦截卡片、展开 `查看依据与修正建议` 显示判断依据与修正建议、悬浮 `ⓘ` 浮层清晰呈现问题类别/习惯来源/质检模型/时间且无裁切）、`06-chat-habit-guard-zh-dark.png`（暗色主题对比清晰）、`08-chat-habit-guard-en-light.png`（英文界面 100% 本地化），并验证点击「编辑习惯」直达设置页 `#globalUserPreferencesSection`。

