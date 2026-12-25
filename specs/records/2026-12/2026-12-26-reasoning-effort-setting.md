# 推理强度（Reasoning Effort / `variant`）全链路补齐方案

> 日期：2026-12-26  
> 状态：已落盘，交由 Codex 实施并由主 Agent 独立验收  
> 关联架构文档：`specs/current/architecture/06-provider.md` · `specs/current/architecture/03-control.md` · `specs/current/architecture/02-data.md`

---

## Recall（需求与约束回溯）

### 用户原始要求
1. 「现在还不支持推理强度的设置，调查怎么补齐这一feature？」
2. 「让codex实施你来验收」

### 验收指标
1. **单一事实来源（Single Source of Truth）**：复用既有 `ProviderModel.variants` 与 `variant`（推理强度 / 模型变体）规范契约，不引入平行字段、影子状态或旧协议后备路径（fallback）。
2. **模型目录与线协议覆盖准确**：
   - 修复 `@ai-sdk/openai` / `@ai-sdk/azure` 中未收录于静态表的推理模型（如 `gpt-5.2-codex`、`gpt-5.3-codex`、`gpt-5.4-codex`、`gpt-5.3-codex-spark`、`o1`、`o3`、`o3-mini`、`o4-mini` 及声明 `capabilities.reasoning: true` 的自定义 OpenAI 推理模型）返回空 `variants` 的根因缺陷。
   - 修复 OpenAI Responses API 选择 `variant: "none"` 时 `reasoningSummary: "auto"` 未从基础选项中清除的冲突。
   - 补齐 `zai` / `zhipuai` 与 DashScope（阿里云百炼）推理模型在 `openai-chat` 协议下的 `none` / `high` 推理开关变体。
3. **配置与会话覆盖层闭环**：
   - 顶层 `Config.Info` 与 `Config.Overlay` 支持 `variant` 字段（与 `model` 对称），支持项目/全局默认推理强度配置与根会话（Root Session）覆盖写回。
   - `EffectiveConfig.bindTurnModelSelection` 在任务轮次（Turn）内同步冻结 `variant`（含顶层与 `agent.<id>.variant`）。
   - 统一变体解析优先级（显式单次请求 > 会话覆盖层角色/顶层 > 项目/全局基线角色/顶层 > 模型默认），对继承配置自动校验目标模型是否支持该变体（不支持时收敛为模型默认而非崩溃），对显式传入非法变体的配置写入返回明确错误（HTTP 400）。
4. **全生产入口横向贯通**：
   - 新建/续聊 Chat、Work、Mission、Task、运行中队列/插话（SessionInbox）、全局无目录启动（Global Chat / Global Work / Global Mission）、侧聊（Side Chat）与分支（Fork）、后台唤醒（SessionWake）、持续目标（ContinuousGoal）及投射工作代理（Projected Worker）全部一致遵守并传递 `variant`。
   - 实际发往大语言模型（Large Language Model，LLM）提供方（Provider）的流式请求体携带对应的线协议参数（如 `reasoning.effort` / `reasoningEffort` / `thinking.budget_tokens` / `effort` / `thinkingConfig.thinkingLevel` / `enable_thinking`）。
5. **桌面与网页界面（Overlay User Interface，UI）完整闭环**：
   - 输入区（ChatComposer）工具栏在模型选择器右侧提供紧凑的推理强度选择器（`ComposerReasoningSelector`），仅在当前有效模型暴露可选变体时展示；支持模型默认与全部模型支持的推理档位，按规范强度从低到高排序（`none` < `minimal` < `low` < `medium` < `high` < `xhigh` < `max` < 自定义变体），修复此前 `services/llm.ts` 按字母排序导致 `high` 排在 `low` 前的缺陷。
   - 切换模型时若新模型不支持原选中推理强度，自动归零为默认并在持久化会话内通过单次原子 `PATCH /session/:id/config` 清除过期 `variant`。
   - 持久化草稿偏好 `lastSelectedVariant` 同步覆盖 `transport-protocol`、浏览器设置存储与 Tauri 原生 Rust 设置（`src-tauri/src/settings.rs`）。
   - 设置页「常规（General）」提供项目/全局默认推理强度设置项（绑定 `config.variant`），定时自动化（Scheduled Automations）复用同一套规范排序与双语标签。
   - 完整双语国际化（Internationalization，i18n：`en-US` 与 `zh-CN`），仅使用既有层叠样式表（Cascading Style Sheets，CSS）设计变量（Design Token）。
6. **测试与验收硬约束**：
   - 非 UI 逻辑补充聚焦的正向单元测试与集成测试（禁止新增/保留负向测试）。
   - 严禁新增、修改或运行任何 UI 自动化测试（含 Playwright 测试用例、组件/DOM 渲染测试、文案快照等）。
   - 界面验收必须由主 Agent 在 Windows 上通过 Node.js 启动可见浏览器窗口（`headless: false`）执行真实交互与真实线协议请求体核验，并通过 `read_file` 人工视觉审查浅色/深色主题及中/英文截图。
   - 遵守共享脏工作区安全规范：保留工作区中他人未提交改动（如 `ChatComposer.tsx` 与 `GeneralPanel.tsx` 的无关差异），禁止 `git reset` / `git clean` / `--no-verify`。

### 已读资料与全仓搜索证据
- Provider 与协议能力：`packages/opencorvus/src/provider/transform-variants.ts`、`transform-options.ts`、`protocol-resolver.ts`、`provider-state.ts`、`session/llm.ts`
- 配置与覆盖层：`packages/opencorvus/src/config/schema.ts`、`overlay.ts`、`effective.ts`、`model-reference-validation.ts`、`model-references.ts`、`agent/model.ts`、`agent/session-agent-runtime.ts`、`agent/runtime-override.ts`、`agent/runner.ts`
- 会话、队列、任务与使命入口：`packages/opencorvus/src/session/prompt/parts.ts`、`session/prompt/schema.ts`、`session/message-identity.ts`、`session/wake.ts`、`session/fork-session.ts`、`session/session-config.ts`、`server/routes/session/query.ts`、`server/routes/session/execution.ts`、`server/routes/session/inbox.ts`、`server/routes/right-sidebar-conversation.ts`、`server/routes/global.ts`、`chat/session.ts`、`chat/global-chat-service.ts`、`server/routes/mission.ts`、`mission/dispatch.ts`、`mission/execution-closure-transactions.ts`、`engine/model-task.ts`、`task-api/creation.ts`、`task-api/messages.ts`、`task-api/message-input.ts`、`orchestrator/agent.ts`、`scheduler/schedule-operation.ts`
- CLI 与自动化现状：`packages/opencorvus/src/cli/interactive/commands.ts`、`slash.ts`、`status.ts`、`run-options.ts`（CLI 已有 `--variant` / `/effort` / `/variant`）
- Overlay 与传输协议：`packages/overlay/src/services/llm.ts`、`services/composer-model.ts`、`services/chat.ts`、`services/task.ts`、`services/mission.ts`、`services/session-inbox.ts`、`services/conversation-session.ts`、`services/workspace/projects.ts`、`services/overlay-settings-storage.ts`、`services/persisted-overlay-settings.ts`、`store/app.ts`、`store/settings.ts`、`app/OverlayRoot.tsx`、`app/ledger-missions.ts`、`app/work-ledger-actions.ts`、`components/ChatComposer.tsx`、`ChatComposer.controller.tsx`、`ChatComposer.submission.ts`、`ComposerModelSelector.tsx`、`ComposerPermissionControl.tsx`、`composer-resizer.ts`、`SideChatPanel.tsx`、`components/settings/GeneralPanel.tsx`、`components/settings/scheduled-automations/{AutomationEditor.tsx,draft.ts,model.ts,automation-view-model.tsx}`、`components/ui/Icon.lucide.ts`、`styles/surfaces/composer.03-references.css`、`packages/transport-protocol/src/native/settings.ts`、`packages/overlay/src-tauri/src/settings.rs`
- 既有架构文档与回归测试：`specs/current/architecture/{02-data.md,03-control.md,06-provider.md}`、`packages/opencorvus/test/agent/model-resolution.test.ts`、`packages/opencorvus/test/continuous-goal.test.ts`、`packages/opencorvus/test/provider/protocol-resolution.test.ts`、`packages/overlay/test/composer-model-projection.test.ts`

---

## 一、问题深度与影响面分析

### 1.1 可观察现象与根因拆解

虽然 OpenCorvus 底层已经具备 `ProviderTransform.variants()`、`LLM.stream()` 变体合并、`Message.User.variant`、`SessionInbox`（OCV2 v7 `session_inbox_item.variant`）、命令行界面（Command Line Interface，CLI）`--variant` / `/effort` 以及定时自动化 `reasoningEffort` 字段，但用户在桌面/网页主界面及多条后端入口中仍无法设置和生效推理强度，存在 **六处系统性断层**：

| 断层编号 | 位置 | 现状问题与根因 | 影响面 |
| --- | --- | --- | --- |
| **G1** | `provider/transform-variants.ts`、`transform-options.ts` | `@ai-sdk/openai` 的静态 `openaiModelCapabilities(id)` 对 `gpt-5.2-codex`、`gpt-5.3-codex`、`gpt-5.4-codex`、`gpt-5.3-codex-spark`、`o1`、`o3`、`o3-mini`、`o4-mini` 及自定义 OpenAI 推理模型返回 `undefined`，导致 `supportedEfforts = []`、`variants(model)` 返回 `{}`；同时 OpenAI Responses API 选择 `variant: "none"` 时 `base` 中的 `reasoningSummary: "auto"` 未被清理；`zai` / `zhipuai` 与 DashScope 推理模型在 `openai-chat` 下未生成 `none`/`high` 变体。 | 用户使用 OpenAI Codex 5.2–5.4、o 系列或国内推理模型时，连可选推理档位都不会出现，或选 `none` 时触发上游参数冲突。 |
| **G2** | `config/schema.ts`、`config/effective.ts`、`config/model-reference-validation.ts` | 顶层 `Config.Info` 与 `Config.Overlay` 只有 `model`，没有对称的 `variant`（仅 `agent.<id>.variant` 存在）。因此 `GET/PATCH /session/:id/config` 与项目/全局 `opencorvus.jsonc` 均无法保存或投影顶层默认推理强度。 | Overlay 无法通过既有单源 `session/:id/config` 协议读写会话推理强度；用户也无法在项目/全局配置设置默认推理强度。 |
| **G3** | `session/prompt/parts.ts`、`agent/runner.ts`、`task-api/*`、`mission/*`、`chat/*`、`server/routes/{right-sidebar-conversation,global,mission}.ts` | `preflightUserMessageModel` 仅读取 `agent.variant`，未读取 `config.variant`；`runner.ts` 的投射工作代理（Projected Worker）仅读取 `executionRuntime.variant`，未继承根会话 `config.variant`；会话创建（`/coding/:experience/session`、`/global/chat`、`/global/work`）、Mission（`/mission/wake`、`/mission/:id/dispatch`）及 Task（`/task`、`/task/:id/message`、`buildTaskSessionMessageBundle`）均不接受或未透传 `variant`。 | Chat/Work 首次创建、Mission、Task 编排及子代理在用户设置推理强度后无法落盘或透传至真实请求。 |
| **G4** | `overlay/src/services/llm.ts`、`scheduled-automations/model.ts` | `connectedModelOptions()` 使用 `Object.keys(model.variants).sort()` 字母排序，使 `"high"` 排在 `"low"`、`"medium"` 之前；`reasoningLabel()` 直接首字母大写英文原文，在中文界面下未本地化。 | 全部前端变体列表顺序错乱且中文界面出现英文直出。 |
| **G5** | `overlay/src/store/*`、`services/composer-model.ts`、`components/ChatComposer.tsx`、`components/settings/GeneralPanel.tsx`、`transport-protocol`、`src-tauri/src/settings.rs` | Overlay 缺少 `composerVariant` 状态、`lastSelectedVariant` 持久化、输入区推理强度选择控件、切换模型时的不兼容变体自动清理，以及设置页项目/全局默认推理强度配置项。 | 主界面完全没有可见交互入口供用户查看或切换推理强度。 |
| **G6** | `overlay/src/services/{chat,task,mission,session-inbox,conversation-session,workspace/projects}.ts`、`app/{OverlayRoot,ledger-missions,work-ledger-actions}.ts` | 前端提交 Chat、Work、Mission、Task、排队/插话（SessionInbox）及无目录新会话时均未附带当前有效 `variant`。 | 即使界面存在选择器，请求体也不会把所选强度送达后端。 |

### 1.2 横向审计与排除项
- **已核查并复用既有机制（无需重写）**：
  - `LLM.stream()`（`packages/opencorvus/src/session/llm.ts:258-272`）已按 `!input.small && input.model.variants && input.user?.variant` 合并变体选项，小模型辅助调用（如标题、预测）天然跳过用户推理变体。
  - `SessionInbox` 已在 OCV2 第 7 版具备 `session_inbox_item.variant` 列并在 `POST /session/:id/inbox` 校验和持久化 `variant`，无需新增数据库迁移。
  - `Session.fork`（含 `purpose: "fork"` 与 `purpose: "side-chat"`）已完整复制父会话的 `configOverlay`（`packages/opencorvus/src/session/fork-session.ts:313-321`），顶层 `configOverlay.variant` 落地后，分支与侧聊自动继承原会话推理强度。
  - `SessionWake.wakeWithReceipt` 已调用 `preflightUserMessageModel` 并支持 `carryVariantFrom`，后台子代理/命令完成唤醒与持续目标（ContinuousGoal）自动衔接。
  - CLI 已有 `--variant`、`/effort`、`/variant` 与状态栏展示，无需重造命令行交互。

---

## 二、详细设计方案

### 2.1 Provider 变体生成与协议清理（Backend）

1. **`packages/opencorvus/src/provider/protocol-resolver.ts` & `packages/opencorvus/src/provider/transform-variants.ts`**：
   - 在 `protocolCapabilities(model)` 中区分「软件开发工具包（Software Development Kit，SDK）静态表存在该模型」与「静态表未收录（`native === undefined`）」：
     - 若 `native !== undefined`：严格采用 `native.efforts ?? []`（保持既有 SDK 精确事实，不覆盖显式空列表）。
     - 若 `native === undefined` 且 `reasoning === true` 且为 `@ai-sdk/openai` / `@ai-sdk/azure`：
       - 若模型 ID 匹配 `/^gpt-5\.\d+-codex/i`（如 `gpt-5.2-codex`、`gpt-5.3-codex`、`gpt-5.4-codex`、`gpt-5.3-codex-spark`）：推导 `supportedEfforts = ["low", "medium", "high", "xhigh"]`。
       - 否则若模型 ID 不含 `-chat`（覆盖 `o1`、`o3`、`o3-mini`、`o4-mini` 及声明 `reasoning: true` 的自定义 OpenAI 模型）：推导 `supportedEfforts = ["low", "medium", "high"]`。
   - 在 `transform-variants.ts` 的 `protocol === "openai-chat" && model.api.npm === "@ai-sdk/openai-compatible"` 分支：
     - 除既有 `deepseek`、`moonshotai*` 外，为 `zai` / `zhipuai`（与 `transform-options.ts:95` 对齐）返回 `{ none: { thinking: { type: "disabled" } }, high: { thinking: { type: "enabled", clear_thinking: false } } }`。
     - 除既有 `id.startsWith("qwen3")` 外，当 `model.api.url?.includes("dashscope") && !id.includes("kimi-k2-thinking")`（与 `transform-options.ts:135` 对齐）时返回 `{ none: { enable_thinking: false }, high: { enable_thinking: true } }`。
   - 在 `packages/opencorvus/src/provider/transform-options.ts` 的 `instructionOptions()` 中：
     - 当 `isResponses(model.api.protocol)` 且 `options.reasoningEffort === "none"` 时，删除从 `base` 继承的 `reasoningSummary` 字段（避免 `reasoning: { effort: "none", summary: "auto" }` 被 Responses API 拒绝），确保 `variant: "none"` 干净下发关闭推理参数。

### 2.2 配置模型、会话覆盖层与统一解析器（Backend）

1. **`packages/opencorvus/src/config/schema.ts`**：
   - 在 `Config.Info` 中新增顶层 `variant: z.string().trim().min(1).optional().describe("Default reasoning effort / model variant for the configured model.")`（位于 `model` 旁）。
   - 在 `Config.Overlay` 中新增顶层 `variant: z.string().trim().min(1).nullable().optional()`（位于 `model` 旁，支持 RFC 7396 `null` 删除覆盖）。
2. **`packages/opencorvus/src/config/effective.ts`**：
   - 更新 `EffectiveConfig.bindTurnModelSelection(initial)`：与 `model` / `agent.<id>.model` 同步冻结顶层 `variant` 与各 `agent.<id>.variant`，确保同一任务轮次内跨步配置读取不发生变体漂移。
3. **`packages/opencorvus/src/config/model-reference-validation.ts`**：
   - 保持 `validateConfigModelReferences(input, root, providerScope)` 为单一校验入口；当 `input.variant` 存在且 `input.model` 存在时，从同一个 `validationCatalog` 获取解析后的模型，检查 `Boolean(model.variants?.[input.variant])`；若不支持则抛出 `ConfigCandidateValidationError`：`${root}.variant: Variant "${input.variant}" is not available for ${ref.providerID}/${ref.modelID}`。
   - **重要边界**：当请求仅切换 `model` 且未显式指定 `variant`（例如在已有 `overlay.variant` 的会话上执行 `PATCH /session/:id/config { model: newModel }`、`POST /mission/wake { model }` 或 `POST /task/:id/message { model }`），如果原 `overlay.variant` 不再被新模型支持，调用方或路由在显式换模且未传 `variant` 时不得被历史残留卡死——对于 `PATCH /session/:id/config` 与 `PATCH /config`，仅在请求显式写入非空 `variant`（或组合写入 `model` + `variant`）时强校验不兼容报错；若仅写入 `model` 而旧 `variant` 已不兼容新模型，会话覆盖层/配置合并自动清除不兼容的旧 `variant`（或在 `validateConfigModelReferences` 仅对有效显式/同步组合校验，详见实施约束：推荐在 `PATCH /session/:id/config`、Mission wake/dispatch、Task message 中若 `patch.model` 变更且 `patch.variant === undefined` 且 `effective.variant` 不在新模型 `variants` 中，则自动在待提交补丁中附带 `variant: null` 清零旧覆盖，再跑 `validateConfigModelReferences`——彻底杜绝会话元数据里留存失效变体！）。
4. **单一规范变体解析器（`packages/opencorvus/src/agent/model.ts`）**：
   - 新增与 `resolveAgentModelRef` / `configuredProjectedWorkerModelRef` 对称的解析函数：
     - `configuredAgentVariant(name: string, layers: ModelLayers): Promise<string | undefined>`：
       1. `layers.overlay?.agent?.[name]?.variant ?? layers.overlay?.variant`
       2. `const base = await layers.base(); return base.agent?.[name]?.variant ?? base.variant`
       - （与 `fixedModelRef` 完全一致的单调优先级：会话覆盖层优先于项目/全局基线，且同层内角色级覆盖优先于顶层。）
     - `configuredProjectedWorkerVariant(config: RuntimeOverrideConfig & { variant?: string }, identity: ProjectedIdentity): string | undefined`：
       - `overrides.projectedAgent?.variant ?? overrides.template?.variant ?? config.variant`
       - （与 `configuredProjectedWorkerModelRef` 完全一致。）
   - **`packages/opencorvus/src/session/prompt/parts.ts`**：
     - `preflightUserMessageModel()` 调用 `configuredAgentVariant(identity.baseRole, layers)`（或对 `projected-worker` 使用 `identity.runtime.variant ?? config.variant`）。当 `!prompt.variant && configuredVariant` 时按需读取 `Provider.getModel(...)` 并仅在 `full?.variants?.[configuredVariant]` 存在时返回 `configuredVariant`；显式 `prompt.variant` 保持原优先级。
   - **`packages/opencorvus/src/agent/runner.ts`**：
     - `modelPreflight.variant` 改为从 `executionRuntime.variant ?? effectiveConfig.variant` 取候选，并在 `model.variants?.[candidate]` 存在时生效。

### 2.3 全生产路由与业务入口透传（Backend + OpenAPI + SDK）

以下全部入口均接受规范字段 `variant`（非空去空白字符串；更新/续发接口允许 `null` 表示清除会话覆盖回归默认），并纳入既有请求幂等指纹（idempotency fingerprint）与校验：

1. **右侧对话创建**：
   - `POST /coding/:experience/session`（`packages/opencorvus/src/server/routes/right-sidebar-conversation.ts` + `packages/opencorvus/src/chat/session.ts`）：`ConversationSessionCreateInput` 新增 `variant?: string`；`ProjectConversationCreation` 幂等绑定记录 `variant: input.variant ?? null`；初始 `configOverlay` 写入 `{ ...(model ? { model } : {}), ...(variant ? { variant } : {}) }` 并通过 `validateConfigModelReferences` 校验。
   - `POST /global/chat` 与 `POST /global/work`（`packages/opencorvus/src/server/routes/global.ts` + `packages/opencorvus/src/chat/global-chat-service.ts`）：`GlobalConversationCreateRequest`、`GlobalConversationService.preflight` 与 `createEmpty` 新增 `variant?: string`，同步纳入 `requestContract` 幂等键和 `initialOverlay`。
   - `POST /global/chat/start`（`packages/opencorvus/src/chat/global-chat-start.ts`）：如适用则支持透传 `variant` 至 `preflight` 与首条消息。
2. **Mission 唤醒与派发**：
   - `POST /mission/wake` 与 `POST /mission/:missionID/dispatch`（`packages/opencorvus/src/server/routes/mission.ts`、`packages/opencorvus/src/mission/dispatch.ts`、`packages/opencorvus/src/mission/execution-closure-transactions.ts`）：
     - `MissionWakeInput` 与 `MissionDispatchInput` 新增 `variant: z.string().trim().min(1).nullable().optional()`。
     - `missionWakePatch(model, variant)` 在 `variant !== undefined` 时写入 `{ variant }`；`missionOperatorConfigPatch` 在 `patch.variant !== undefined && patch.agent === undefined && current.agent?.mission?.variant` 时清理 `agent.mission.variant: null`（与 `model` 逻辑对称）。
     - `MissionOperatorAcceptedInput` 记录 `variant` 参与幂等指纹；`SessionWake.wakeWithReceipt` 透传 `variant: typeof input.variant === "string" ? input.variant : undefined`（当 `input.variant === null` 时清除 overlay 并使本次唤醒不携带旧变体）。
3. **Task 创建与续发消息**：
   - `CreateTaskInput`（`packages/opencorvus/src/engine/model-task.ts`）新增 `variant?: string`；`task-api/creation.ts` 与 `task-api/global-task-request.ts` 将其写入 `initialSessionConfigOverlay`、`profilePreviewConfig` 与请求契约事实。
   - `TaskMessageInput`（`packages/opencorvus/src/engine/model-task.ts`）新增 `variant?: string | null`；`task-api/messages.ts` 将其纳入 `identity.request.fingerprint` 与 `preparedOverlay`（同步清理 `agent.<id>.variant: null`），并传 `explicitVariant` 到 `appendAndWakeTaskOperatorMessage` -> `buildTaskSessionMessageBundle` -> `messageContext`。
   - `task-api/message-input.ts`：`messageContext()` 使用 `configuredAgentVariant(agent.name, layers)` + `explicitVariant` 经 `Provider.getModel` 验证后产出 `variant`，并写入 `Message.User.variant`！
   - `orchestrator/agent.ts`：`appendCreatorMessage` 走 `SessionPrompt.prompt`，已自动经过 `preflightUserMessageModel` 继承根会话 `configOverlay.variant`。
4. **OpenAPI 与 SDK 重新生成**：
   - 后端 Schema 变更后执行 `bun run --cwd packages/sdk/js build` 重新生成 `packages/sdk/openapi.json` 与 `packages/sdk/js/src/gen/*`、`dist/*`，并运行 `bun run docs:api`（若 `docs/api.md` 有受管变更）及 `bun run api:routes-check`、`bun run docs:check` 校验一致。

### 2.4 Overlay 前端、Transport Protocol 与 Tauri 原生设置

1. **统一推理强度排序与双语工具模块（`packages/overlay/src/services/reasoning-effort.ts`）**：
   - 规范强度序列：`CANONICAL_REASONING_EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const`。
   - `sortReasoningVariants(variants: Iterable<string>): string[]`：去空白去重，已知强度按规范升序，未知/自定义变体排在后面按 `localeCompare` 排序。
   - `variantsForModel(modelRef: string): string[]`：直接从 `appStore.providerCatalog` 查找对应 `provider/model` 的 `variants` 键并用 `sortReasoningVariants` 返回（若目录尚未加载或模型不存在返回 `[]`）。
   - `reasoningEffortLabel(variant: string, options?: { defaultLabel?: string }): string`：
     - `""` -> `options?.defaultLabel ?? t("reasoning.level.default")`
     - `"none"` -> `t("reasoning.level.none")`（Off / 关闭）
     - `"minimal"` -> `t("reasoning.level.minimal")`（Minimal / 极低）
     - `"low"` -> `t("reasoning.level.low")`（Low / 低）
     - `"medium"` -> `t("reasoning.level.medium")`（Medium / 中）
     - `"high"` -> `t("reasoning.level.high")`（High / 高）
     - `"xhigh"` -> `t("reasoning.level.xhigh")`（Extra high / 超高）
     - `"max"` -> `t("reasoning.level.max")`（Max / 最高）
     - 其他自定义名称（如 `"review"`、`"audit/deep"`）-> 原样返回（保留用户配置真实标识）。
   - `reasoningEffortHint(variant: string): string`：对应各档位简短中文/英文说明，自定义变体返回通用说明。
   - 更新 `packages/overlay/src/services/llm.ts` 中的 `connectedModelOptions()` 使用 `sortReasoningVariants(Object.keys(model.variants))` 替换 `.sort()`。
   - 更新 `packages/overlay/src/components/settings/scheduled-automations/model.ts` 中的 `reasoningLabel()` 委托至 `reasoningEffortLabel(value, { defaultLabel: t("automations.reasoning_default") })`。

2. **设置持久化与状态（全端同构）**：
   - `packages/transport-protocol/src/native/settings.ts`：新增 `lastSelectedVariant?: string`（加入 `OverlayPersistedSettings`、`OVERLAY_PERSISTED_SETTINGS_KEYS` 与 `isOverlayPersistedSettings` 校验），补充 `packages/transport-protocol/test/contract.test.ts` 正向测试。
   - `packages/overlay/src-tauri/src/settings.rs`（及 `settings_tests.rs`）：同步新增 `last_selected_variant: Option<String>`（`camelCase` -> `lastSelectedVariant`），纳入非空校验、连接作用域字段列表及 `match` 写入分支。
   - `packages/overlay/src/services/overlay-settings-storage.ts`、`store/settings.ts`、`services/connection-settings.ts`：同步 `lastSelectedVariant`（断开/切换服务器时清空，与 `lastSelectedModel` 生命周期完全一致）。
   - `packages/overlay/src/store/app.ts`：新增 `composerVariant: string`（默认 `""`）。

3. **Composer 模型与推理强度统一投影与原子写回（`packages/overlay/src/services/composer-model.ts`）**：
   - `ComposerModelProjectionResult` 在 `ready` 分支增加 `variant: string`。
   - `projectComposerModelFromSession()` 读取 `GET /session/:id/config`，同时投影 `composerModel` 与 `composerVariant`（`normalizedVariant(saved.config.variant)`）。
   - `clearComposerModelProjection()` 同步清空 `composerVariant`；`restoreDraftComposerModel()` 同步恢复 `settingsStore.lastSelectedVariant`；`retireComposerModel(clearPreference)` 同步清理 `lastSelectedVariant`。
   - 新增纯解析函数 `resolveComposerVariantState(input)`：
     - 输入：`selectedSource`、`effectiveModel`、`composerVariant`、`config`、`availableVariants`、`catalogLoaded`。
     - 输出：`{ supported: boolean; effectiveVariant: string; explicit: boolean; inheritedDefault: string; availableVariants: string[] }`。
     - 规则：
       - 若 `!effectiveModel`：`supported = false, effectiveVariant = ""`。
       - 若 `catalogLoaded && availableVariants.length === 0`：`supported = false, effectiveVariant = ""`（杜绝对非推理模型发送残留变体）。
       - 当 `selectedSource` 为真：以 `composerVariant` 为准（已由根会话 `GET /session/:id/config` 合并 `base + overlay` 投影）；若 `catalogLoaded && composerVariant && !availableVariants.includes(composerVariant)` 则视为当前目录不兼容，`effectiveVariant = ""`。
       - 当 `!selectedSource`（新草稿）：优先 `composerVariant`（若在目录兼容），其次若 `config?.model === effectiveModel` 且 `config?.variant` 兼容，则显示并继承 `config.variant` 作为默认提示（`inheritedDefault`），不覆盖显式选择。
   - 更新 `selectComposerModel(model: string)`：
     - 切换模型前基于 `variantsForModel(selected)` 判断当前 `appStore.composerVariant` 是否仍被新模型支持。
     - 若目录已加载且原 `composerVariant` 不被新模型支持，则同步将 `composerVariant` 重置为 `""`：
       - 持久化会话：单次原子 `PATCH /session/:id/config` 发送 `{ model: selected, variant: null }`（失败时回滚 `composerModel` 与 `composerVariant`）。
       - 草稿模式：同步通过 `saveSettings({ fields: ["lastSelectedModel", "lastSelectedVariant"] })` 持久化清理。
   - 新增 `selectComposerVariant(variant: string)`（`""` 表示恢复默认 / 清除会话覆盖）：
     - 复用同样的 `authority` / `selectEpoch` / `selectionGeneration` / `AbortController` 防并发与过期响应保护。
     - 持久化会话：调用 `PATCH /session/:id/config` 发送 `{ variant: next || null }`，回填服务端确认的 `saved.config.variant ?? ""`，失败回滚。
     - 草稿模式：写入 `settingsStore.lastSelectedVariant` 并 `saveSettings({ fields: ["lastSelectedVariant"] })`。

4. **输入区推理强度选择器（`packages/overlay/src/components/ComposerReasoningSelector.tsx`）**：
   - 使用既有 `DropdownMenu`、`Button`、`Icon`（`name="gauge"`、`size="compact"`）和既有 CSS token，与 `ComposerPermissionControl` 和 `ComposerModelSelector` 视觉语言完全统一。
   - 放置在 `ChatComposer.tsx` 的 `.composer-toolbar-options` 内，紧跟 `<ComposerModelSelector>` 右侧。
   - 仅当当前有效模型 `availableVariants().length > 0` 时渲染（不增加非推理模型工具栏噪音）；`data-ui="composer-reasoning-selector"`，触发器 `data-ui="composer-reasoning-selector-trigger"`、`data-active={effectiveVariant() ? "true" : "false"}`、`data-variant={effectiveVariant() || "default"}`。
   - 菜单内容（`DropdownMenu.RadioGroup`）：
     - 首项为「默认（Default）」`value=""`（描述区明示当前为「模型默认」或「项目默认（高）」）。
     - 其余项为当前模型按规范升序排列的全部变体，每项展示本地化名称、简短描述及选中勾选图标（`check`），`data-ui="composer-reasoning-option-${value || 'default'}"`。
   - `ChatComposer.controller.tsx` 与 `ChatComposer.tsx`：新增 `reasoning = useDisclosure()`，并接入 `keepInline`、溢出菜单关闭清理以及 `composer.02-mentions-toolbar.css` / `composer.03-references.css` 响应式布局（`"full"` / `"icons"` / `"overflow"` 三态下均不挤压、不截断、不销毁打开中的弹层）。

5. **前端全入口提交透传**：
   - `packages/overlay/src/services/task.ts`：新增 `currentOpenCorvusVariant(): string | undefined`（通过 `resolveComposerVariantState` 计算，仅返回当前有效模型支持的非空变体）。
   - `packages/overlay/src/services/chat.ts`、`session-inbox.ts`、`mission.ts`、`conversation-session.ts`、`workspace/projects.ts`、`app/OverlayRoot.tsx`、`app/work-ledger-actions.ts`、`app/ledger-missions.ts`：
     - `promptSessionMessage`、`enqueueSessionInbox`、`retainedInboxRequest`、`panelMessage`（Task 续发与 Session 发言）、`wakeMission`、`dispatchMission`、`createConversationSession`、`createGlobalConversationSession`、`resolveGlobalComposerSubmissionContext` 全量透传 `variant`！
     - 特别注意：`retainedInboxRequest` 与 `composerSubmission` 的去重载荷必须包含 `variant`，确保重试同一草稿时变体不丢失、改选变体时不错误复用旧提交指纹。

6. **设置页默认推理强度（`packages/overlay/src/components/settings/GeneralPanel.tsx`）**：
   - 在 `GeneralPanel.tsx` 的偏好设置分组中新增「默认推理强度（Default reasoning effort）」行（`data-ui="settings-default-reasoning"`），与旁边的「输入预测」保持同一项目/全局作用域写入模式（`activeProjectDirectory() ? patchConfig : patchGlobalConfig`）。
   - 基于当前配置的 `appStore.config?.model` 查出可选变体：
     - 若配置了默认模型且模型提供变体：显示 `SelectControl`（`Model default` + 规范排序的本地化变体 + 如已保存目录外变体则保留显示），选择后通过 `{ variant: next || null }` 写回。
     - 若未配置默认模型或默认模型无推理变体（且无已保存值）：禁用下拉并展示清晰的双语提示说明。
   - **保护并行改动**：编辑 `GeneralPanel.tsx` 与 `ChatComposer.tsx` 时严格保留工作区现有未提交差异，不改动无关行。

7. **国际化（`packages/overlay/src/i18n/en-US.json` & `zh-CN.json`）**：
   - 新增全套对称双语键：`reasoning.label`、`reasoning.aria_label`、`reasoning.title`、`reasoning.level.{default,none,minimal,low,medium,high,xhigh,max}`、`reasoning.hint.{default,default_inherited,none,minimal,low,medium,high,xhigh,max,custom}`、`settings.default_reasoning_label`、`settings.default_reasoning_project_hint`、`settings.default_reasoning_global_hint`、`settings.default_reasoning_no_model`、`settings.default_reasoning_unavailable`、`settings.default_reasoning_retained_help`。

8. **架构文档同步**：
   - 更新 `specs/current/architecture/06-provider.md`（说明 OpenAI 未收录推理模型变体补齐、Responses `none` 清理及顶层 `config.variant` / `configOverlay.variant` 规范）。

---

## 三、测试与验收计划

### 3.1 非 UI 正向测试（由 Codex 编写并由主 Agent 独立复跑）
1. **后端 Provider 变体与线协议测试**（`packages/opencorvus/test/provider/`）：
   - `gpt-5.2-codex` / `gpt-5.4-codex` / `o3` / `o4-mini` / `zai` / `dashscope` 均生成规范非空 `variants`。
   - `openai-responses` 选择 `variant: "none"` 时，最终 `providerOptions` 不包含 `reasoningSummary: "auto"` 且 `reasoningEffort === "none"`。
2. **后端配置、会话覆盖层与全入口变体解析测试**（`packages/opencorvus/test/agent/model-resolution.test.ts` 或新增独立正向测试文件）：
   - 顶层 `config.variant` 与根会话 `configOverlay.variant` 的优先级（显式请求 > 会话角色 > 会话顶层 > 基线角色 > 基线顶层 > 模型默认），以及真实流式 mock Provider 收到的 HTTP 请求体中精确携带对应的 `reasoning_effort` / `reasoning.effort` 参数。
   - `POST /coding/chat/session`、`POST /global/chat`、`POST /mission/wake`、`POST /mission/:id/dispatch`、`POST /task`、`POST /task/:id/message` 接受并持久化/下发 `variant`，以及非法显式 `variant` 返回明确 400 错误；换模型时旧不兼容 `overlay.variant` 自动清理。
   - 投射工作代理（Projected Worker）继承根会话顶层 `configOverlay.variant`。
3. **Overlay 非 UI 单元与契约测试**（严禁任何 DOM/组件渲染测试）：
   - `packages/overlay/test/reasoning-effort.test.ts`：规范排序（`none < minimal < low < medium < high < xhigh < max < custom`）、中英文标签、自定义变体保留、`resolveComposerVariantState` 状态矩阵。
   - `packages/overlay/test/composer-model-projection.test.ts`：扩展正向用例，覆盖 `projectComposerModelFromSession` 同时投影 `model` + `variant`、`selectComposerVariant` 原子写回与失败回滚、`selectComposerModel` 切换至不支持原变体的模型时原子发送 `{ model, variant: null }` 清零。
   - `packages/transport-protocol/test/contract.test.ts` & `packages/overlay/src-tauri/src/settings_tests.rs`：`lastSelectedVariant` 序列化、校验与合并。

### 3.2 静态门禁与构建检查（主 Agent 独立复核）
- `bun run typecheck`
- `bun run api:routes-check`
- `bun run docs:check`
- `bun run check:architecture-index`
- `bun run check:module-topology`
- `bun run check:package-topology`
- `bun run --cwd packages/overlay check:i18n`
- `bun run --cwd packages/overlay check:css-tokens`
- `bun run --cwd packages/overlay build`
- `cargo test --manifest-path packages/overlay/src-tauri/Cargo.toml settings`（若本机已安装 Rust 工具链则同步验证 Tauri 设置单测）

### 3.3 真实可见浏览器 GUI 与端到端线协议验收（主 Agent 亲验）
- 启动隔离 OpenCorvus 开发服务器 + 本地可控模拟 LLM HTTP 服务（记录每一笔真实流式请求体）。
- 使用 Windows **Node.js** 启动 Playwright **可见窗口（`headless: false`）** 访问真实 `/ui`：
  1. 选中支持推理强度的模型（如 `gpt-5.4` / 可控推理模型）：验证输入区模型选择器右侧出现推理强度控件，打开下拉确认选项按「默认 -> 关闭/极低 -> 低 -> 中 -> 高 -> 超高/最高」规范顺序排列。
  2. 切换推理强度为「高（High）」发送一条真实消息，验证：
     - 模拟 LLM 收到的真实 HTTP 请求体中精准携带对应推理强度参数（如 `reasoning_effort: "high"` / `reasoning: { effort: "high" }`）；
     - 刷新页面重新进入该会话后，推理强度选择器准确回显「高（High）」（证明已落盘于根会话 `configOverlay`）。
  3. 切换为「低（Low）」发送第二条消息，验证模拟 LLM 第二笔真实请求体携带 `low`。
  4. 切换至无推理变体的普通模型：验证推理强度控件自动隐藏且原不兼容变体已清零，发消息不携带旧推理强度。
  5. 打开设置页「常规（General）」验证「默认推理强度」设置项可读写并同步生效；打开「定时自动化」验证其推理强度列表已按规范顺序排列且完整中文化。
  6. 分别在 **简体中文浅色**、**英文深色** 及 **窄视口** 下截取清晰截图，通过 `read_file` 人工检查布局对齐、边框一致性、文字截断、对比度与下拉层定位。

---

## 四、实施与验收记录

### 4.1 Codex 实施与主 Agent 独立复审修补
- Codex CLI（`codex-cli 0.177.0`）按本规格完成了 87 个文件（含 5 个新建文件）的全链路实施，涵盖 Provider 变体生成与 Responses 清理、顶层配置与根会话覆盖层、Chat / Work / Global / Mission / Task / Inbox / Panel 工具全入口透传、OpenAPI/SDK/API 文档重建、Transport Protocol 与 Tauri Rust 原生设置持久化，以及 Overlay 输入区与设置页交互。
- 主 Agent 在独立代码审查与交叉回归测试中发现并直接修复了 **4 处实测问题**：
  1. **测试全局配置串扰**：`packages/opencorvus/test/server/reasoning-effort.test.ts` 调用 `Config.updateGlobalPatch` 后未清理临时全局配置，导致同进程后续测试（`protocol-resolution.test.ts` 与 `model-resolution.test.ts`）读取到残留 `enabled_providers` / `model`。修复：在 `afterEach` 删除测试全局配置文件并调用 `Config.global.reset()`，4 文件 52 项组合回归全部通过。
  2. **活跃会话继承项目默认推理强度归属区分**：`packages/overlay/src/services/composer-model.ts` 原先直接将 `GET/PATCH /session/:id/config` 返回的 `config.variant` 写入 `composerVariant` 而未区分 `origin.variant === "project"` 与 `"session"`，导致项目配置默认强度时，会话下拉菜单勾选状态与「使用项目默认强度（…）」提示失真。修复：在 `appStore` 新增 `composerInheritedVariant` 并区分 `origin.variant === "project"` 与会话显式覆盖，补充正向单元测试并经真实页面复验。
  3. **冷启动目录加载前不丢弃已保存变体**：`packages/overlay/src/services/task.ts` 的 `currentOpenCorvusVariant()` 原先在目录尚未加载完成时因 `availableVariants` 为空而提前丢弃已恢复的 `lastSelectedVariant`。修复：统一复用 `composerVariantState().effectiveVariant || undefined` 单一裁决源。
  4. **触发器属性名冲突**：`packages/overlay/src/components/ComposerReasoningSelector.tsx` 原在 `<Button variant="outline">` 上书写 `data-variant`，被基础 `Button` 组件的 `data-variant="outline"` 覆盖。修复：改为 `data-reasoning-variant={state().effectiveVariant || "default"}`。

### 4.2 自动化正向测试与静态门禁证据（主 Agent 独立复跑）
- 后端组合回归：`bun test --cwd packages/opencorvus ./test/provider/reasoning-effort.test.ts ./test/server/reasoning-effort.test.ts ./test/provider/protocol-resolution.test.ts ./test/agent/model-resolution.test.ts` → **52 pass / 0 fail**；`./test/continuous-goal.test.ts` → **50 pass / 0 fail**。
- Overlay 单元测试：`bun test --cwd packages/overlay ./test/reasoning-effort.test.ts ./test/composer-model-projection.test.ts ./test/scheduled-automations.test.ts ./test/config-load-ownership.test.ts` → **56 pass / 0 fail**。
- 传输协议契约测试：`bun test --cwd packages/transport-protocol ./test/contract.test.ts` → **39 pass / 0 fail**。
- Tauri 原生 Rust 设置测试：`cargo test --manifest-path packages/overlay/src-tauri/Cargo.toml settings::settings_tests` → **20 pass / 0 fail**。
- 静态检查与构建全部通过：`bun run typecheck`（9/9）、`bun run api:routes-check`（69 文件 / 14 流）、`bun run docs:check`（474 操作）、`bun run check:architecture-index`（21 文档 / 87 链接）、`bun run check:module-topology`（0 环）、`bun run check:package-topology`、`bun run --cwd packages/overlay check:i18n`（2 语言 / 5645 键）、`bun run --cwd packages/overlay check:css-tokens`（14269 引用与对比度全部通过）、`bun run --cwd packages/overlay build`（`dist-vite` 构建及渲染器公开面检查通过）。

### 4.3 真实可见浏览器 GUI 与流式线协议实机验收
- 通过 Windows Node.js 启动 Playwright 可见浏览器窗口（`headless: false`）连接隔离 `OPENCORVUS_HOME` 的 OpenCorvus 服务（`/ui`）与本地可控流式 LLM HTTP 服务，全程 `console.error = 0`、`pageerror = 0`：
  - **规范排序与中文浅色界面**：刻意打乱配置中的变体键序，界面按 `默认 → 关闭 → 极低 → 低 → 中 → 高 → 超高 → 最高` 规范升序展示。
  - **真实流式线协议与持久化**：选中「高」发送 Turn 1，模拟服务端实际收到 `POST /v1/chat/completions` 且 `stream: true, reasoning_effort: "high"`；页面刷新后触发器准确回显「高」；会话中切换为「低」发送 Turn 2，实际收到 `reasoning_effort: "low"`；后台小型记忆提取请求保持 `reasoning_effort: null`。
  - **无推理模型切换与过期变体清零**：切换至 `demo/plain` 后推理强度控件自动隐藏，发送 Turn 3 实际收到 `model: "plain", reasoning_effort: null`；切回 `demo/reasoner` 后自动回归「默认」。
  - **设置页与定时自动化联动**：在「设置 → 通用」将默认推理强度设为「高」；「定时任务」推理强度下拉同样按规范中文升序展示（`模型默认 → 关闭 → … → 最高`）；返回会话刷新后触发器显示「高」，下拉勾选落于「默认」并展示「使用项目默认强度（高）。」。
  - **英文深色主题与窄桌面视口（1024×760）**：经人工逐张查看 8 张真实页面截图，深/浅色对比度、边框层次、中/英文文案（`Default / Off / Minimal / Low / Medium / High / Extra high / Max`）及 1024px 窄视口工具栏排布均干净无遮挡、无截断。

### 4.4 已知范围说明
- 本轮流式端到端验收通过本地可控模拟 Provider 完成，未消耗真实外部云端模型账号配额。
