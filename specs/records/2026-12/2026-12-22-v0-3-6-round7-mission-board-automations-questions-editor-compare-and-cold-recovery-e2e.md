# `v0.3.6`（`f09624caa`）第七轮任务看板、定时自动化、交互提问与拒批恢复、编辑器对比及冷重启队列/目标恢复端到端验证方案

- **日期**：2026-12-22
- **审计基线**：`f09624caa`（已包含 Bug #25–#37 全部修复，工作区与暂存区干净）

## Recall

- **用户原始要求**：“再次进行一次测试”（沿用要求：基于当前最新代码使用真实 OpenAI 凭据进行端到端可见桌面端图形用户界面（Graphical User Interface，简称 GUI）与算法测试，深挖并修复所有真实前端与算法缺陷）。
- **本轮聚焦全新未覆盖高风险子系统与跨冷重启状态恢复**（全程隔离 `OPENCORVUS_HOME` `gui-e2e-r7-home` + 隔离 Git 工程 `gui-e2e-r7-workspace` + 独立端口 `127.0.0.1:15855`；Node.js Playwright `headless: false`、`1440×900`；逐张 `read_file` 人工审图；**0 console errors、0 page errors、0 异常 HTTP 4xx/5xx**）：
  1. **Phase 1 — 交互式提问工具（`interaction-question`）+ 权限拒批（`Reject`）恢复**：
     - 驱动真实 OpenAI（`openai/gpt-6.1-sol`）调用 `question` 工具弹出交互提问卡，选择单选项并附加自定义说明提交，验证模型准确接收答复；切换 `Ask` 模式后触发 `bash` 权限弹窗并点击 **`Reject`**，验证模型优雅收敛、无卡死或孤儿租约。
  2. **Phase 2 — Composer `/side` 与 `/fork` 斜杠指令 + `CommandPalette`（`Ctrl+K`）实操**：
     - 实测 `/side` 直启侧聊并获取真实 OpenAI 回答、`/fork` 生成带预填草稿的分叉会话、`Ctrl+K` 命令面板检索并执行真实指令。
  3. **Phase 3 — `FileEditorPane` 高级编辑链（Markdown 大纲/预览 + `Compare` 磁盘差异 + `Revert` 回滚 + `Add to chat` + 分屏与重新打开已关闭标签页）**：
     - 实测打开 `README.md` 与 `src/parser.ts`，验证 `file-editor-add-to-chat`、未保存编辑下 `file-editor-compare` 磁盘对比与 `file-editor-revert` 回滚、分屏双文件与关闭后重新打开标签页。
  4. **Phase 4 — `Tasks` 任务看板（`MissionBoard`）全生命周期 + 看板视图 + 真实 OpenAI 派发**：
     - 切换 `List` / `Board` 布局，通过 `MissionCreateDialog` 创建手动草稿 Mission，实测 `MissionDraftEditDialog` 编辑草稿、删除另一条临时草稿（含确认弹层），并从看板直接派发草稿由真实 OpenAI Dynamic 专家团收敛至 `accepted` 且 `bun test` 全绿。
  5. **Phase 5 — `Scheduled` 定时自动化（创建 + `Run Now` 真实执行 + 运行历史 + 暂停）+ 专家团详情 + Memory & Context 巡检**：
     - 创建真实项目级定时任务，点击 `Run Now` 触发真实 OpenAI 执行并核验运行历史记录与跳转会话按钮；暂停该自动化；巡检 `Expert Squads` 详情页与 `Settings -> Memory & Context`。
  6. **Phase 6 — 冷重启前有状态现场构造**：
     - 在隔离会话构造 **Parked 挂起队列（`data-parked="true"`）**、**已暂停持续目标（`ContinuousGoal`）** 与 **未发送本地草稿**。
  7. **Phase 7 — 服务端彻底冷重启与全状态恢复验证**：
     - 终止并冷重启隔离 `15855` 服务端后刷新浏览器，核验 **Parked 挂起队列**（并点击恢复由真实 OpenAI 完成回复）、**持续目标**、**未发送草稿** 与 **定时自动化及运行历史** 均完整恢复且零报错，最后验证定时自动化删除闭环。
- **硬约束**：
  - 严禁触碰宿主机运行中服务（`7878`/`15124`）、默认用户 AppData 数据库或无关进程；隔离 `auth.json` 保持 `refresh: ""`。
  - 禁止新增/修改/运行 UI 自动化测试；仅使用可见桌面浏览器真实操作 + `read_file` 人工审阅截图。
  - 禁止负向断言测试、fallback（后备路径）、旧协议兼容层或 `--no-verify`。
  - 凭据内容不得写入日志、spec 或提交。
- **已读资料与基线事实**：
  - `HEAD = f09624caa`，工作区与暂存区干净；已阅读 `MissionBoard.tsx`、`MissionCreateDialog.tsx`、`scheduled-automations/views.tsx`、`InteractionCard.tsx`、`FileEditorPane.header.tsx` 与 `ProjectMemorySection.tsx`。

---

## 一、本轮发现与跟踪缺陷清单

| 编号 | 级别 | 范围 | 可观察现象 | 根因分析 | 根因修复方案 | 验证状态 |
| --- | --- | --- | --- | --- | --- | --- |
| **Bug #38** | **P1** | `packages/opencorvus/src/question/index.ts`、`packages/opencorvus/src/cli/cmd/question.ts`、`packages/overlay/src/components/InteractionCard.tsx` | 在单选提问弹窗（`multiple: false`、`custom: true` 默认开启）中，界面提示 `Single choice (up to one option). You can answer with text only. Any text you enter is sent together with selected options.`；当用户勾选单选 `YAML` 并同时输入自定义说明后点击 `Answer`，`POST /question/:requestID/reply` 返回 `400 QuestionAnswerValidationError: User answer 1 must select exactly one option`，提问长期卡在运行中无法收敛。此外 CLI `question list` 将省略 `custom`（默认 `true`）误判为不允许自定义回答。 | `Question.validateAnswers` 将 `Answer`（`string[]`）的总数组长度 `selected.length` 机械等同于“预置选项数”，未区分“预置选项值”与“附加自定义文本”；而 `InteractionCard.tsx`、`askAndFormat`、`transcript.ts` 均以 `[...picked, custom]` 同一契约承载选项与自定义说明。`InteractionCard.tsx` 在自定义文本恰好等于已选项值时也未去重。 | 1. 在 `Question.validateAnswers` 中按 `allowCustom = !automatic && question.custom !== false` 与选项集合分离统计 `selectedOptions` 与 `customAnswers`：禁止自定义或自动应答时保留 `selected.length === 1` 严格契约；允许自定义的单选题允许最多 1 个启用预置选项 + 最多 1 条非空自定义文本（可仅选项、仅文本或二者组合），并对多选预置项、多条自定义文本、空白自定义文本和禁用项返回精确 `QuestionAnswerValidationError`。<br>2. `InteractionCard.tsx` 提交前避免重复附带与 `picked` 完全一致的文本。<br>3. `cli/cmd/question.ts` 对齐 `info.custom !== false` 默认值。 | **已修复并全链路实测通过**：新增正向契约单元测试（`question-answer-format.test.ts` 等 4 文件 52 项全绿），可见桌面 GUI `r7-01`/`r7-02` 实测选中 `YAML` + 附加说明提交成功并被 OpenAI 准确接收（`CHOSEN_FORMAT: YAML — include strict schema comments`）。 |
| **Bug #39** | **P1** | `packages/opencorvus/src/mission/projection.ts`、`packages/opencorvus/src/work-ledger/projection.ts`、`packages/opencorvus/src/server/routes/work-ledger.ts` | 当 Mission 自身会话（`mission.sessionID`）因权限审批（如 `Workspace auto` 下调用 `panel_create_task`）或提问工具阻塞时，`GET /permission` 返回 1 条挂起请求，但 `GET /mission` 与 `GET /work-ledger` 均返回 `boardLane: "running"`、`pendingInteractions: 0`，Mission 看板无法将其归入 `Attention` 列且缺少待处理徽标；同时 Work Ledger SSE 未监听会话级权限/提问事件，无法即时刷新看板。 | 1. `mission/projection.ts` 仅统计子 Task 的 `EngineInteractionRequestTable`（`pendingInteractionCounts(taskIDs)`），漏计 Mission 自身会话及非 Task 子会话在 `permission_ledger`（`task_id IS NULL` 且无 `decision_slot`）与 `Question.publicationHistory`（无终态）中的待处理交互。<br>2. `work-ledger/projection.ts` 的 `workLedgerMissionFromRecord` 未复用 `record.pendingInteractions`，而是重复仅对 `tasks` 求和。<br>3. `server/routes/work-ledger.ts` 仅订阅 `SessionStatus.Event.Status`，未在 `permission.*` / `question.*` 事件时向订阅端推送 `work-ledger.changed`。 | 1. 在 `mission/projection.ts` 中新增 `pendingMissionSessionInteractionCount`，通过 `projectSessionTreeSql` 与 `isStandaloneInteractionSession` 严格排除 Task 子树（零双计），在单一事务内汇总 Mission 独立会话树的未决权限与未决提问数并计入 `missionRecord.pendingInteractions`。<br>2. `work-ledger/projection.ts` 直接采用 `record.pendingInteractions` 作为单一事实来源。<br>3. `server/routes/work-ledger.ts` 订阅全部 8 类 `permission.*` / `question.*` 事件，沿 `sessionLineageIdentity` 归属至根会话后推送 `work-ledger.changed`（删除中会话的 `NotFoundError` 安全忽略不断流）。 | **已修复并全链路实测通过**：新增 `work-ledger-mission-outcome.test.ts` 正向契约测试（验证挂起提问 + 权限同时进入 `attention` 且计数 2 -> 1 -> 0）；实测 `15855` 上 `panel_create_task` 挂起时 `GET /mission` 与 `GET /work-ledger` 同步投影 `boardLane: "attention"`、`pendingInteractions: 1`。 |

---

## 二、端到端验证执行记录

- **隔离测试环境**：
  - 隔离 `OPENCORVUS_HOME`：`C:\Users\hengu\.gemini\antigravity\brain\4fc2427f-3dfd-4611-8042-cd1621d62dad\scratch\gui-e2e-r7-home`（仅复制 `auth.json` 并清空 `refresh: ""`、同步复制 `models.json` 与隔离配置，零触碰宿主机 `7878`/`15124` 与默认数据库）。
  - 隔离 Git 工程：`C:\Users\hengu\.gemini\antigravity\brain\4fc2427f-3dfd-4611-8042-cd1621d62dad\scratch\gui-e2e-r7-workspace`。
  - 独立端口：`http://127.0.0.1:15855/ui/`；真实模型：`openai/gpt-6.1-sol`（预检 `healthy=True connected=True hasModel=True modelCount=13 testOk=True`）；Node.js Playwright 可见桌面浏览器（`headless: false`，`1440×900`）。
- **分阶段实测结果（Part 1 Phases 1–6 + Part 2 Phase 7 冷重启恢复）**：
  - **Phase 1（交互提问 + 权限拒批）**：Bug #38 修复后，`YAML` 单选 + 自定义备注 `"include strict schema comments"` 200 提交成功，模型回复 `CHOSEN_FORMAT: YAML — include strict schema comments`；切至 `Ask me` 后拒绝 `bash` 权限，模型优雅收敛返回 `REJECTION_HANDLED_OK`（`r7-01`、`r7-02`）。
  - **Phase 2（`/side`、`/fork`、`Ctrl+K`）**：`/side` 打开侧聊并预填提示词，提交后真实 OpenAI 返回 `SLASH_SIDE_OK` 与 `O(n log n)`；`/fork Focus on YAML edge cases` 创建分叉会话并预填草稿；`Ctrl+K` 命令面板检索 `Explorer` 执行打开文件树（`r7-03`、`r7-04`、`r7-05`）。
  - **Phase 3（编辑器高级编辑链）**：`README.md` Markdown 预览 + 大纲切换（`outlineVisible: true`）；`src/parser.ts` `Add to chat` 写入输入框（`addedToChat: true`）、未保存编辑后 `Compare versions` 展示磁盘差异（`compareVisible: true`）、`Revert` 还原干净（`revertedClean: true`）；`Alt+Enter` 分屏双编辑器（`parser.ts` + `math.ts`）与关闭标签页无异常（`r7-06`、`r7-07`、`r7-08`）。
  - **Phase 4（Mission Board 看板增删改派发 + Bug #39 实测）**：切换 `Board` 看板视图（`boardLayoutNow: "board"`）；新建手动草稿 `R7 Median Helper Mission`、通过 `MissionDraftEditDialog` 编辑请求内容（`draftEdited: true`）、右键菜单删除临时草稿 `R7 Disposable Draft`（`draftDeleted: true`）；在 `Workspace auto` 派发后触发真实 `panel_create_task` 权限审批，现场核验 Bug #39 生效（`boardLane: "attention"`、`missionPending: 1`、`ledgerPending: 1`）；点击 `Allow Once` 后由真实 OpenAI Dynamic 专家团实现 `medianNumbers` 并独立验证 9331 组有限数组，`bun test` 8 pass / 0 fail（17 assertions），Mission 终态收敛至 `boardLane: "completed"`、`outcome.kind: "accepted"`（`r7-09`、`r7-10`、`r7-11`）。
  - **Phase 5（定时自动化 + 专家团 + 记忆上下文）**：创建 `R7 Health Check`、`Run Now` 真实 OpenAI 执行成功并落盘运行历史、点击 `Pause` 切换暂停状态；巡检 `Installed Expert Squads` 与 `Settings -> Memory & Context`（自动沉淀 `Project MEMORY.MD` Revision 5）（`r7-12`、`r7-13`、`r7-14`、`r7-15`）。
  - **Phase 6 & Phase 7（服务端彻底冷重启与全状态恢复）**：构造 **Parked 挂起队列（`POST_RESTART_GAMMA`）** + **Continuous Goal（`R7 cold restart goal survival check`）** + **未发送本地草稿（`UNSENT_DRAFT_SURVIVES_RESTART`）** + **已暂停定时自动化** + **已验收 Mission**；彻底终止并冷重启 `15855` 服务端后重新加载持久化浏览器配置文件，实测全部 5 类状态完整存活（`draftSurvived: true`、`parkedSurvived: true`、`parkedHasGamma: true`、`goalSurvived: true`、`autoSurvived: true`、`autoHistorySurvived: true`、`mission: completed/accepted`）；点击恢复挂起队列由真实 OpenAI 返回 `POST_RESTART_GAMMA` 且持续目标自动推进并标记 `Complete`；定时自动化删除闭环通过（`autoDeleted: true`）（`r7-16`、`r7-17`、`r7-18`）。
  - **错误与审图统计**：Part 1 与 Part 2 全程 **0 console errors、0 page errors、0 HTTP 4xx/5xx errors**；18 张截图（`r7-01`–`r7-18`）已全部通过 `read_file` 人工视觉复核，布局、文字、状态徽标与英文界面一致性均正常。

## 三、单元测试与仓级门禁

- 定向单元测试：
  - `packages/opencorvus/test/question-answer-format.test.ts`、`wave22-mcp-shell-question-protocol.test.ts`、`question-publication-projection.test.ts`、`cli/attached-commands.test.ts`：52 pass / 0 fail（187 expect）。
  - `packages/opencorvus/test/work-ledger-mission-outcome.test.ts`、`panel-mission-blocked-outcome.test.ts`、`server/mission-draft-edit.test.ts`、`server/mission-draft-creation-replay.test.ts`：全量通过。
- 构建与门禁：`packages/overlay` 生产构建（`dist-vite`）与 `check:renderer-surface`、`packages/opencorvus` 与 `packages/overlay` `typecheck`、`check:module-topology`、`check:dead-code`、`check:architecture-index`、`check:i18n`、`check:css-tokens`、`version:check` 均通过。
