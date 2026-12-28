# 记忆整理复用会话模型解析与静默不可用契约方案

> 日期：2026-12-28
> 范围：`packages/opencorvus`（`src/memory/organizer-runtime.ts`、`src/memory/project-memory-organizer.ts`、`src/memory/rollout-summary.ts`、`src/memory/global-user-memory.ts`、`src/memory/cross-session-coordinator.ts`、`src/memory/welcome/runtime.ts`、`src/memory/project/{contracts,commit,document-store,lease,read}.ts`、`src/control/message.ts`）、`packages/overlay`（`src/components/ProjectMemoryBanner.tsx`）、`specs/current/architecture/project-memory.md` 及聚焦正向测试。

## Recall

### 1. 用户原始要求
- 2026-12-28：
  - `memeory的整理和其他的模型默认跟对话的模型是一样的，为什么还会提示没有设置整理记忆的模型？`
  - `这个问题根本就不应该暴露到用户面前`

### 2. 问题深度与影响面分析
- **可观察现象**：
  - 用户已正常在对话中选用模型并持续交流，却在会话区上方看到 `ProjectMemoryBanner` 警告横幅：`整理项目记忆所需的模型配置当前不可用。请检查配置后重试。`（`memory.notice_unavailable`，详情显示 `MissingModelConfigError: No \`model\` configured (session overlay or opencorvus.jsonc)...`），同时该 `unavailable` notice（通知）还通过 `MemoryInjection.systemPromptSection` 注入到助手系统提示词中。
  - 在相同场景下（仅在会话输入框选模型、通过单次消息参数传模型、或仅配置角色级模型而未写顶层 `opencorvus.jsonc` `model`），跨项目个人偏好（Global `USER_MEMORY.MD`）、会话 rollout（执行过程摘要）抽取和欢迎建议也会静默进入 `unavailable` / `MissingModelConfigError`。
- **直接触发点与控制流根因**：
  1. **解析链分叉**：对话执行走 `resolveAgentModelRef` / `resolveProjectedWorkerModelRef`（按单次请求 `explicitModel` → 会话 `configOverlay.agent.<role>.model` / `configOverlay.model` → 基础配置 `agent.<role>.model` / `control.model` / `runtime_templates` → 顶层 `model` 解析），而记忆整理（`ProjectMemoryOrganizer`、`SessionRolloutMemory`、`GlobalUserMemory`、`WelcomeSuggestions`）全部仅调用 `configuredDefaultModelRef(config)`，只检查顶层 `config.model`。
  2. **生产入口未落盘会话模型**：`control.message` 新建 `Panel control` 会话时不写 `configOverlay`；CLI（Command-Line Interface，命令行界面）/ HTTP API / SDK 通过 `POST /session` + `POST /session/:id/message`（或 `inbox`/`command`/`shell`）仅把模型作为消息级 `explicitModel` 写入 `Message.User.model`，未写入 `configOverlay.model`。
  3. **FIFO（First-In, First-Out，先进先出）队头阻塞**：`ProjectMemoryOrganizer` 只检查最老待整理条目 `pending[0]` 的归属会话/任务；一旦旧会话因服务商移除（`provider/removal.ts` 摘除旧会话 `configOverlay.model`）或历史上未写 `configOverlay.model` 导致缺失模型，即便当前项目的新会话已有有效模型，仍卡死在 `pending[0]` 并持续报 `unavailable`（队列未超过 `pending_availability_limit` 默认 500 条前永远不推进）。`rolloutOrganizerOwner` 也只取单一最新根会话，若该会话未配模型或全部会话被删触发清理则同样报 `unavailable`。
  4. **全局记忆作用域脱离全局可运行对话模型**：`GlobalUserMemory.organize` 与全局 `WelcomeSuggestions` 仅读取 `Config.getGlobal().model`。在 Overlay UI（User Interface，用户界面）中，输入框选模型只写入 `lastSelectedModel` 与单会话 `configOverlay.model`，内置目录服务商也没有单独的“默认模型”按钮，导致 `Config.getGlobal().model` 长期为空，全局个人偏好整理持续 `unavailable`。
  5. **内部等待态被错误暴露为用户级警告横幅与提示词**：系统不存在独立的“整理记忆模型”配置面（`MemoryAgentOverride = NativeAgentOverride.omit({ model: true })`）。当尚无任何模型可用时，后台记忆整理只需静默等待并在配置/会话模型变更时自动恢复；但 `markUnavailableAndTrimInTransaction` 与 `setStatusInTransaction` 把 `unavailable` 写进面向用户的 `envelope.notice` 并广播 `project.memory.notice.changed`，`ProjectMemoryBanner.tsx` 和 `MemoryInjection.systemPromptSection` 将其直接展示给用户和模型，制造“漏设了专门的记忆整理模型”的错误认知。
- **旧路径未根治原因**：2026-12-13 记录仅调整了横幅摆放位置，未修复记忆整理模型解析与对话模型不一致的根因，也未区分面向用户的可操作容量/预算通知与内部待模型配置的 `unavailable` 状态。
- **横向审计范围**：覆盖全部 `ProjectMemory` 采集与整理入口（`session.prompt`、`session.inbox`、`session.command`、`session.shell`、`control.message`、`task.create`、`interaction_reply`/`reject`、rollout 抽取/清理、手动 HTTP `organize`、`memory.project_organize` 工具、重启恢复）、`GlobalUserMemory`、`WelcomeSuggestions`、`CrossSessionMemoryCoordinator`、多项目隔离以及 Overlay UI 展示层。不适用项：数据库 DDL（Data Definition Language，数据定义语言）表结构变更（`DocumentEnvelope` 存储在既有 `memory_chunk.content` JSON 中，新增可选字段完全向后兼容，不需新迁移）。
- **硬约束**：
  - 遵循 `AGENTS.md`：不引入环境变量、Provider 目录顺序或可变全局 `recent[0]` 等隐式后备；每项能力单一事实来源；所有 LLM（Large Language Model，大语言模型）调用流式；不新增/运行 UI 自动化测试，UI 改动以真实可见 GUI（Graphical User Interface，图形用户界面）浏览器截图复核；同步更新 `specs/current/architecture/project-memory.md`、`specs/README.md`、`specs/records/2026-12/README.md`；不改动工作区他人未提交修改，完成后精确路径提交并推送。
- **已读资料与全仓搜索结果**：
  - 已读：`specs/current/architecture/{project-memory,05-config,06-provider}.md`、`specs/records/2026-12/2026-12-13-project-memory-banner-conversation-placement.md`、`packages/opencorvus/src/{agent/model,config/effective,config/overlay,config/model-references,control/message,provider/removal}.ts`、`packages/opencorvus/src/memory/{organizer-runtime,project-memory-organizer,rollout-summary,global-user-memory,global-user-memory-facts,global-source,cross-session-coordinator,injection,welcome/runtime}.ts`、`packages/opencorvus/src/memory/project/{contracts,commit,lease,read,capture,evidence,inbox,convergence}.ts`、`packages/overlay/src/components/{ProjectMemoryBanner,App,ComposerModelSelector}.tsx`、`packages/overlay/src/services/{composer-model,composer-model.catalog,project-memory,provider-discovery}.ts`、`packages/opencorvus/test/memory/{project-memory,organizer-background,project-memory-recovery-read,personal-preferences-and-welcome-suggestions}.test.ts`。
  - 全仓搜索：`memoryOrganizer`、`configuredDefaultModelRef`、`MissingModelConfigError`、`notice_unavailable`、`ProjectMemoryBanner`、`MemoryAgentOverride`、`captureMessageInTransaction`、`userInputExtra`。无委托。

---

## 实施方案

### 1. 统一记忆整理的会话模型解析（单一真值源 `src/memory/organizer-runtime.ts`）
- 新增统一解析入口 `resolveMemoryOrganizerModel(input)`，在单份冻结的 `config` 快照内按确定性规则解析与对话一致的可运行模型：
  1. 优先使用 `config.model`（行为与现有一致；若显式配置的 `config.model` 不在目录中，保持 `Provider.ModelNotFoundError` 语义）。
  2. 当 `config.model` 未设置时，从归属 occurrence / Session 的持久化真实对话事实读取：
     - 查对应 `Message.User`（若指定 `occurrenceKind === "message"` 且有 `occurrenceID`，取该精确消息；否则取 `sessionID` 中最新的真实用户消息）；
     - 先查该消息角色在同一份 `config` 中的配置模型（`agent === "control"` 时查 `config.control?.model ?? config.agent?.control?.model`，否则查 `config.agent?.[agent]?.model`；对无消息的 Task 初始入队查 `config.agent?.orchestrator?.model ?? config.agent?.mission?.model`）；
     - 若角色未配置且 `Message.User.model` 存在，则在当前 `config` 下用 `Provider.getModel`（`global` 作用域用 `Provider.getModelGlobal`）校验该模型当前是否确实可运行；若返回 `Provider.ModelNotFoundError`（例如该历史消息所用服务商已被删除或测试夹具使用虚拟模型），按未配置处理而不是错误地卡入重试循环。
  3. 对 `scope === "global"`（`GlobalUserMemory` 与全局 `WelcomeSuggestions`）：
     - 策略（`enabled`、`tokenLimit`）与 Provider 解析始终严格绑定 `Config.getGlobal()` 与 `Provider.getModelGlobal`（保持跨项目隔离，不泄漏项目私有 Provider 或项目策略）。
     - 当 `Config.getGlobal().model` 未设置时，按确定性顺序检查证据归属 `sessionID` 及注册项目下近期存活根会话（上限 16 条，`time_updated DESC, id DESC`）中已持久化的 `configOverlay.model` / 全局角色模型 / `Message.User.model`，仅当通过 `Provider.getModelGlobal(..., globalConfig)` 校验为全局可运行模型时采用。
- `control.message`（`packages/opencorvus/src/control/message.ts`）：首次新建 `Panel control` 会话时，若有效配置无顶层 `model`，将本次已通过 preflight 校验的模型同步写入该新会话的 `metadata.configOverlay.model`，与 Chat/Work/Task/Mission 会话创建契约对齐。

### 2. 消除 `ProjectMemoryOrganizer` 的 FIFO 队头模型阻塞与 Rollout 恢复盲区
- `packages/opencorvus/src/memory/project-memory-organizer.ts`：
  - 若 `pending[0]` 归属会话/任务显式禁用记忆（`memoryPolicy(memory, headConfig.experimental?.memory).enabled === false`），保持立即释放租约并返回 `disabled` 的策略边界。
  - 若 `pending[0]` 归属作用域无法解析出可运行模型（`MissingModelConfigError`），按确定性顺序继续尝试：① 队列中其余去重后的 pending 归属（FIFO 顺序）；② 同项目存活根会话（`time_updated DESC, id DESC`，上限 32 条）；③ 项目基础配置 `{ scope: undefined }`。首个命中启用策略且解析出可运行模型的候选者即用其单份冻结快照完成本项目批次整理（包括队头待整理证据），消除因旧会话服务商被删导致的永久阻塞与数据丢失。
  - rollout-only 路径同样遍历全部确定性候选（`rolloutDiff.added` → `updated` → `activeRollouts` → 存活根会话列表 → 项目基础配置），不再只试 1 条最新会话就放弃。
  - `SessionRolloutMemory`（`rollout-summary.ts`）与 `CrossSessionMemoryCoordinator`（`cross-session-coordinator.ts`）：抽取阶段复用同一 `memoryOrganizer(config, "project", { sessionID })`；监听 `Session.Event.ConfigChanged` 与 `Config.Event.ProjectChanged` 清除本项目此前因 `MissingModelConfigError:` 被抑制重试的 rollout 失败行并触发后台同步。

### 3. 彻底消除 `unavailable`（缺失模型）向用户横幅和 LLM 提示词的暴露
- **后端持久状态与事件契约**（`src/memory/project/{contracts,commit,lease,read}.ts`、`src/memory/project-memory-organizer.ts`）：
  - 在 `DocumentEnvelope` 新增可选内部字段 `unavailableGeneration?: string`，专门承载内部两次一致不可用证明的 FIFO 容量保护（`pending_availability_limit`），不再复用面向用户的 `notice`。
  - `markUnavailableAndTrimInTransaction` 与 `setStatusInTransaction(status === "unavailable")`：只更新内部 `status: "unavailable"` 与 `unavailableGeneration`，**不再写入 `notice`，不再发布 `unavailable` 的 `project.memory.notice.changed` 通知**；若旧数据库信封已遗留 `notice.status === "unavailable"`，将其清空并发布 `acknowledged: true` 的收敛事件；原有真实可操作通知（`capacity_reached` / `evidence_too_large` / `model_context_incompatible`）不受影响。
  - `commitOrganizationInTransaction` 与 `invalidateOrganizerAvailabilityInTransaction` 同步清空 `unavailableGeneration`（并清理任何遗留 `unavailable` 通知）。
  - `promptDocument(envelope)`（`src/memory/project/read.ts`）过滤 `notice?.status === "unavailable"`，确保升级存量数据库后，`GET /experimental/project-memory`、`memory.project_read` 以及 `MemoryInjection.systemPromptSection` 均不会再向用户或 LLM 暴露历史遗留的“缺少记忆整理模型”警告。
- **前端横幅契约**（`packages/overlay/src/components/ProjectMemoryBanner.tsx`）：
  - 仅针对需要用户介入的真实记忆注意状态（`capacity_reached`、`evidence_too_large`、`model_context_incompatible`）渲染 `<ProjectMemoryBanner />`；绝不为 `unavailable`、`idle`、`organizing`、`retry_wait` 渲染横幅。
- **架构文档同步**：更新 `specs/current/architecture/project-memory.md` 中“Dedicated Memory Organizer”与“Capacity and availability”章节，明确上述确定性对话模型解析和静默 `unavailable` 契约。

---

## 验收指标

1. **聚焦正向后端测试**（`bun test`）：
   - 覆盖：① 仅通过消息级 `explicitModel`（CLI/API）或角色级 `agent.<role>.model` / `control.message` 对话且无顶层 `config.model` 时，`ProjectMemoryOrganizer` 与 `SessionRolloutMemory` 自动复用对话模型成功整理；② `pending[0]` 旧会话缺失模型、后续 pending 或同项目新会话有模型时，不阻塞、不丢弃队头证据、单次成功整理；③ 仅通过全局可运行会话模型（未写 `Config.getGlobal().model`）时，`GlobalUserMemory.organize` 成功整理且不泄漏项目私有 Provider；④ 全项目确实没有任何模型时，内部仍保持 `status: "unavailable"` 与双次租约 FIFO 容量保护，但 `ProjectMemory.read`、`GET /experimental/project-memory`、Bus `NoticeChanged` 与 `MemoryInjection.systemPromptSection` 均不生成/暴露 `unavailable` 通知（包括读取旧库遗留 `unavailable` notice 时）；⑤ 真实 `capacity_reached` 通知仍正常发布、展示并可确认。
   - 更新 `packages/opencorvus/test/memory/{project-memory,organizer-background,project-memory-recovery-read,cross-session-rollout-memory,personal-preferences-and-welcome-suggestions}.test.ts` 中过期断言并全部通过。
2. **静态与构建检查**：
   - `bun run check:architecture-index`
   - `bun run check:module-topology`
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run --cwd packages/overlay check:i18n`
   - `bun run --cwd packages/overlay check:css-tokens`
   - `bun run --cwd packages/overlay typecheck`
   - `bun run --cwd packages/overlay build`
3. **真实可见 GUI 视觉验收（Node.js Playwright 有头窗口）**：
   - 启动隔离开发模式服务并访问 `http://localhost:<port>/ui`：
     - 场景 A：向无模型配置的隔离项目注入待整理记忆触发 `unavailable`（以及直接向数据库写入旧版遗留 `unavailable` notice），打开会话页与看板页截图复核，确认会话区与看板区完全不显示“整理项目记忆所需的模型配置当前不可用”警告横幅；
     - 场景 B：注入真实 `capacity_reached` 通知，截图复核确认真正需要用户处理的记忆容量提示横幅仍正常内联显示并可交互。

---

## 实施补充与验收结果

- **被动只读兼容修复（`packages/opencorvus/src/memory/project/document-store.ts`）**：`GET /experimental/project-memory` 属于被动只读路由（`persistRegistration: false`）；当目标目录尚未注册进 `project` 表时，`withDocument` 不再尝试写入空 `memory_file` 行（避免触发 SQLite 外键约束 `SQLITE_CONSTRAINT_FOREIGNKEY` 导致 HTTP 500），而是直接返回瞬态空信封，恢复未注册项目目录的 HTTP 200 契约。
- **聚焦正向测试结果**（`bun run --cwd packages/opencorvus test ...`）：
  - `test/memory/organizer-conversation-model.test.ts`：5/5 通过
  - `test/memory/organizer-background.test.ts`：5/5 通过
  - `test/memory/project-memory.test.ts`：33/33 通过
  - `test/memory/project-memory-recovery-read.test.ts`：6/6 通过
  - `test/memory/personal-preferences-and-welcome-suggestions.test.ts`：10/10 通过
  - `test/memory/cross-session-rollout-memory.test.ts`：48/49 通过（唯一失败为既有无关的 OCV2 v7 数据库升级 `src/artifact-space/backfill.ts:64` `backfillArtifactSpaceSqlite` 空列列表 SQL 语法错误，非本任务改动引入）
- **静态与构建检查**：
  - `bun run check:architecture-index`：通过（21 份当前文档、100 个目标链接）
  - `bun run check:module-topology`：通过（0 静态环、0 动态环）
  - `bun run --cwd packages/opencorvus typecheck`：本任务改动文件 0 报错（共享工作区另有一处并行未提交改动 `src/tool/bash-pty.ts(171,37)` 的既有报错）
  - `bun run --cwd packages/overlay check:i18n`：通过（2 个语言包，6052 个键）
  - `bun run --cwd packages/overlay typecheck` 与 `build`：通过（含 `check:renderer-surface`）
- **真实可见 GUI 视觉验收**：使用隔离 `OPENCORVUS_HOME` 启动本地开发模式服务 `http://127.0.0.1:18797/ui`，并以 Node.js 有头 Chromium（1440×900）实拍人工复核：
  - 场景 A（`status: "unavailable"`, `pendingCount: 1`，且数据库含旧版遗留 `notice.status === "unavailable"`）：HTTP 返回 200 且无 `notice`，界面完全干净无警告横幅；
  - 场景 B（注入真实 `capacity_reached` 通知）：输入框上方正常显示中文内联提醒横幅（“项目 MEMORY.MD 需要处理”、“立即整理”、“暂时忽略”），点击“暂时忽略”后横幅收起且后端持久化 `acknowledged: true`。
