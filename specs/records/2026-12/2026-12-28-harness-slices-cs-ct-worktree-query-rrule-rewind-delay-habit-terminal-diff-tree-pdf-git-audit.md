# OpenCorvus Harness 深度实机审计（Non-Git Worktree Automation Preflight & Permanent Failure / Strict Write-Route Query Validation / RFC 5545 Recurrence Parameter & VALUE Parity / Paused Automation Target Model Validation / Strict Automation Model & PTY Title OpenAPI Parity / CLI Config Boolean Flag Parity / Checkpoint-Owned Rewind Patch Boundary & Uncheckpointed Shell Completeness / Task Observation Session Anchor / Open Tool-Turn Delay Admission Continuity / Lossless Habit Guard Coverage Integrity / Split Terminal Focus-Toolbar Parity / Standalone Stacked Diff Views / Aligned Tree Artifact Chevron Rail / Short Split PDF Find Reveal / Git Review Colliding-Filename Disambiguation，Slices CS–CT + CS-2）源码优化与实机复验方案

> 日期：2026-12-28  
> 基线提交：`75343b662`（OpenCorvus `0.3.15`，`main` 分支）  
> 审计方式：三路并行只读 Astra（`gpt-6.3-astra`，`xhigh`）实机深度审计（Slice CS 端口 `18691`–`18692` / Slice CS-2 端口 `18693`–`18694` / Slice CT 端口 `18695`–`18696`）+ 主代理源码全量复核与 5 张代表性 UI（User Interface，用户界面）缺陷截图高分辨率人工视觉复核  
> 实机复验端口：`18697`（构建版 `/ui/` + 可见有头 GUI [Graphical User Interface，图形用户界面] Chromium）  
> 交付目标：17/17 项实机确证缺陷全量零冲突根治（12 项后端/协议/CLI [Command-Line Interface，命令行界面] 缺陷 + 5 项桌面工作台界面缺陷），零触碰并行脏工作区文件。

---

## 一、Recall（任务基线、硬约束与全仓搜索记录）

1. **用户原始要求**
   - `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
2. **三路 Astra 只读审计产出与隔离核验**
   - 所有三路并行只读审计均以退出码 `0` 完结，严格满足 `REPO_WRITES=0`、`AUTH_FILES=0`、`PORT_18691..18696_LISTENERS=0`、`SECRET_LEAKS=0`、`pageerror=0`：
     - **Slice CS**（协议/HTTP OpenAPI [Open Application Programming Interface，开放接口规范]/CLI/SQLite OCV2 v37/SSE [Server-Sent Events，服务端推送事件]/2 次冷重启，403 项 HTTP 检查 + 75 次 CLI 实机调用）：确认 **7 项缺陷**（`CS-01`–`CS-04` Medium，`CS-05`–`CS-07` Low）。
     - **Slice CS-2**（真实 LLM [Large Language Model，大语言模型] 运行时全链路，29 次操作员输入 / 126 次真实计量模型调用 [`google/gemini-3.1-flash-lite-preview` + `google/gemini-3-flash-preview`，2,557,481 tokens，USD 0.3914843] / 4 次 `taskkill /F` 硬杀 + 5 次冷重启）：确认 **5 项缺陷**（`CS2-01`、`CS2-02`、`CS2-04` **High**；`CS2-03`、`CS2-05` Medium）。
     - **Slice CT**（桌面端工作台真实交互与视觉矩阵，16/16 场景、174 张实机原图、0 `pageerror`）：确认 **5 项缺陷**（`CT-01` **P1**，`CT-02` & `CT-04` **P2**，`CT-03` & `CT-05` **P3**），主代理已以高分辨率人工复核全部 5 张代表性原图（`pty-snippet-target.png`、`diff-runaway.png`、`tree-dock.png`、`pdf-hit-hidden.png`、`git-keys.png`）。
3. **工作区碰撞核查与硬约束**
   - 并发兄弟任务的 6 个工作区脏文件保持绝对不触碰、不暂存、不提交：`packages/channel-runtime/src/adapters/matrix.ts`、`packages/opencorvus/src/server/routes/experimental.ts`、`packages/opencorvus/src/server/routes/vcs.ts`、`packages/overlay/src/i18n/en-US.json`、`packages/overlay/src/i18n/zh-CN.json`、`.json`。
   - 针对本轮全部 47 个候选目标文件执行冲突检查：`TOTAL_CHECKED=47 DIRTY_MATCHES=0`（100% `[CLEAN]`）。
   - 严格遵守 `AGENTS.md` 硬约束：单一事实来源、零 fallback（后备路径）/兼容层/影子状态、非 UI 改动仅编写正向契约测试（禁止负向测试）、禁止新增/修改/运行任何 UI 自动化测试、UI 验收必须启动真实页面在可见 GUI Chromium（`headless: false`）下人工高分辨率审图、全量通过 `.husky/pre-push`（禁用 `--no-verify` / `git reset` / `git clean` / `git rebase` / `--force`）、凭据与秘钥零落盘零入库（`AUTH_FILES=0`）。

---

## 二、共享机制横向审计（调度 / 队列 / 恢复 / 边界一致性）

按 `AGENTS.md` 第一节要求，对本轮发现的调度、重试、队列、回退所有权与边界校验异常执行全仓横向审计：

1. **非 Git 项目的 Worktree（工作树）前置校验与永久失败分类（`CS-01`）**
   - 既有 Task 创建前置检查（`server/task-create-preflight.ts:39`）与项目工作树接口（`worktree/project-api.ts:29`）均通过 `Project.isGitRepo(directory)` 拒绝非 Git 目录并抛出 `Worktree.NotGitError`（HTTP `412`）。
   - 定时自动化创建/更新入口（`scheduler/automation/commands.ts:assertPublicInput`）未调用 `Project.isGitRepo(directory)`，导致非 Git 项目被静默接收；且运行期唤醒失败重试分类器（`scheduler/automation/wake.ts:isPermanentWakeFailure` / `session/wake.ts:failureRetryability`）未将 `Worktree.NotGitError` 归类为永久失败（`retryable: false`），导致同一不可恢复失败跨冷重启反复重试 5 次。
   - **共性根治**：在 `assertPublicInput` 对所有 `executionMode === "worktree"` 的项目目标同步复用 `Project.isGitRepo(directory)` 并抛出 `Worktree.NotGitError`（无论当前是活跃还是暂停更新）；在 `global-automations.ts` 为 `POST /automations` 与 `PATCH /automations/:id` 声明 `412: WorktreeNotGitResponse`；在 `scheduler/automation/wake.ts:isPermanentWakeFailure` 将 `Worktree.NotGitError` 归类为永久不可重试错误，确保即使创建后 `.git` 被移除也只终态失败一次。

2. **写入路由未知查询参数静默忽略（`CS-02`）**
   - `server/validator.ts` 对项目作用域路由自动剥离 `directory` 后校验查询模式；当写入路由缺失 `validator("query", z.object({}).strict())` 时，`?validateOnly=true`、`?dryRun=true` 等未声明参数会被静默忽略并执行真实落盘写入。
   - **横向覆盖**：逐一审计本轮涉及的 4 组路由模块：
     - `server/routes/global-automations.ts`：`POST /automations`、`PATCH /automations/:id`、`POST /automations/:id/run` 全部补齐 `validator("query", z.object({}).strict())`。
     - `server/routes/file.ts`：`POST /file/replace-plan`、`POST /file/stat`、`PATCH /file/content`、`POST /file/item`、`POST /file/item/copy`、`PATCH /file/item`、`POST /file/upload` 全部补齐 `validator("query", z.object({}).strict())`。
     - `server/routes/pty.ts`：`GET /`、`POST /`、`GET /:ptyID`、`PUT /:ptyID`、`DELETE /:ptyID`、`POST /:ptyID/input` 补齐 `validator("query", z.object({}).strict())`（并同步声明 400 响应），`GET /:ptyID/output` 已有 `cursor` 查询模式补齐 `.strict()`。
     - `server/routes/squad-archives.ts`：`POST /release-payload`、`POST /validate-folder`、`POST /import-folder`、`POST /import-file`、`POST /import-exact-file`、`POST /export` 全部补齐 `validator("query", z.object({}).strict())`。

3. **Rewind（会话回退）所有权归属与未检查点 Shell 变更完整性（`CS2-01`、`CS2-02`）**
   - **共性根因**：`session/processor-tool-state.ts:publishSnapshotPatch` 在同一执行步（step）内包含未检查点变更工具（如 `bash`）时，完全关闭了 `ownedFileKeys` 过滤，将整仓 `Snapshot.patch(before, after)` 结果写入会话 `patch` part（片段）。该设计同时制造两个严重矛盾：
     1. 并发操作员或独立终端在 `bash` 运行期间新建/修改的文件（如 `operator.txt`）会被误收进会话 `patch.files`，进而被 `SessionRewind` 删除（`CS2-01`）。
     2. 当 `bash` 运行于关闭快照、或执行中途被中止（`MessageAbortedError`）、或被强杀（`ProcessExecutionInterruptedError`）时，没有产生 `patch` 也没有 `FileCheckpoints`，而 `session/rewind.ts:planRewind` 仅检查检查点驱逐与单条 `record.incomplete`，错误返回 `completeness: "complete"`（`CS2-02`）。
   - **单一事实来源根治**：
     - 抽取共享工具分类事实源（在 `processor-tool-state.ts` 导出 `isUncheckpointedWorkspaceMutatingToolExecution` / 共享集合 `CHECKPOINT_OWNED_MUTATING_TOOLS`、`PRE_EXECUTION_REJECTION_ERROR_NAMES`、`isWorkspaceReadOnlyBuiltin`）。
     - `publishSnapshotPatch()` **始终**只发布拥有已提交 `FileCheckpoints` 所有权的路径（`ownedFileKeys`），绝不将未归属的整仓差异扫入会话 `patch`（彻底杜绝删除并发操作员文件 `CS2-01`）。
     - `session/rewind.ts:planRewind()` 扫描 `local`（本地目标之后）消息中的所有 `tool` part：只要存在任何已进入执行的未检查点工作区变更工具（非只读内建工具、非 `FileCheckpoints` 托管变更工具、且不是 `PermissionRejectedError`/`QuestionRejectedError` 等执行前拒绝错误——包含正常完成 `bash`、非零退出 `bash`、中止 `MessageAbortedError`、强杀 `ProcessExecutionInterruptedError` 或仍处于 `running` 状态），立即如实标记 `completeness: "partial"`（`CS2-02`）。

4. **开放工具轮次续跑与到期单次延迟唤醒的事务准入冲突（`CS2-04`）**
   - **共性根因**：`runtime/agent-loop.ts:pendingToolInputs` 与 `currentUnacceptedInputBatch` 有意将排队中的到期延迟唤醒（`pendingDelivery: true`）暂留在开放的 `finish="tool-calls"` 工具步骤之后，同时允许操作员的 `next_step` 插话（steer）加入当前步骤的 `acceptedInputs` 批次。
   - 然而 `scheduler/session-delay-admission.ts:settleSessionDelaysAtAssistantAcceptanceInTransaction` 未区分“开启新用户轮次的输入批次”与“延续已开放 `finish="tool-calls"` 步骤（可选附带 `next_step` 纠偏）的续跑批次”：
     - 当存在已到期延迟租约或已落盘的 `pendingDelivery` 唤醒时，续跑步骤因批次含原始用户消息被误判为 `hasOrdinaryInput = true`，连续抛错 38 次直至耗尽并杀掉到期唤醒；
     - 横向审计还发现另外两处同源隐患：① 即使没有 `next_step` 插话，只要工具步骤运行期间有延迟到期，第二步续跑也会撞上同一报错；② 如果到期唤醒本身发起工具轮次且期间收到 `next_step` 插话，第 49 行精确比对 `prior.accepted_input_message_ids` 会将其误判为“冲突重放”！
   - **单一事实来源根治**：在 `settleSessionDelaysAtAssistantAcceptanceInTransaction` 内基于同一事务中的 `MessageTable` 检查最新已完成的助手步骤是否为开放工具步（`finish === "tool-calls"`）且本次 `acceptedInputs` 是该步骤已接纳输入批次的前缀延展（所有新增输入均为 `deliveryLane === "next_step"`）。若为开放工具轮次续跑：
     - 对已由该轮次接纳的到期唤醒（`due_accepted`），允许 `next_step` 纠偏追加到其前缀后，不视为冲突重放；
     - 对尚未接纳的其他待处理/到期延迟，直接保持原状（`continue`），既不报错也不提前覆盖，等本轮工具调用自然收口后的下一轮边界再正常接纳该到期唤醒。

---

## 三、全部 17 项缺陷源码根因与单一事实来源整改方案

### A. Slice CS — 协议、校验与 CLI（7 项）

| 编号 | 级别 / 类型 | 源码位置 | 根因与单一事实来源修复 |
| --- | --- | --- | --- |
| `CS-01` | Medium · 矛盾感 | `packages/opencorvus/src/scheduler/automation/commands.ts`、`packages/opencorvus/src/server/routes/global-automations.ts`、`packages/opencorvus/src/scheduler/automation/wake.ts` | `assertPublicInput` 对所有 `executionMode === "worktree"` 的项目目标调用 `Project.isGitRepo(directory)`，非 Git 目录直接抛出 `Worktree.NotGitError`（HTTP 412）；`global-automations.ts` 为 `POST /automations` 与 `PATCH /automations/:id` 声明 `412: WorktreeNotGitResponse`；`isPermanentWakeFailure` 将 `Worktree.NotGitError` 归类为永久失败禁止 5× 重试。 |
| `CS-02` | Medium · 破碎感 | `packages/opencorvus/src/server/routes/{global-automations,file,pty,squad-archives}.ts` | 为全部缺失查询参数校验的写入与 PTY 路由补齐 `validator("query", z.object({}).strict())`（`GET /pty/:ptyID/output` 已有 `cursor` 模式补齐 `.strict()`），使 `?validateOnly=true`/`?dryRun=true` 立即返回 HTTP 400 `unrecognized_keys`。 |
| `CS-03` | Medium · 历史债 | `packages/opencorvus/src/scheduler/recurrence.ts` | `RRULE`/`EXRULE` 拒绝任何属性参数（`prefix.includes(";")` 抛 `InvalidAutomationRecurrenceError`）；`canonicalDatePropertyPrefix` 仅接受 `TZID` 与 `VALUE=DATE|DATE-TIME`（拒绝未知参数、重复参数、`VALUE=DATE` 与 `TZID` 混用），并按 `VALUE` 强制匹配 `^\d{8}$`（`DATE`）或 `^\d{8}T\d{6}Z?$`（`DATE-TIME`），拒绝 `EXDATE;VALUE=DATE:20300101T080000Z` 等矛盾日期值。 |
| `CS-04` | Medium · 矛盾感 | `packages/opencorvus/src/scheduler/automation/commands.ts` | `update` 中若调用方显式提交非空 `model` 或非空 `reasoningEffort`，向 `assertPublicInput` 传入 `requireTargetModelValidation: true`；在非全局作用域下若目标会话或项目已缺失，拒绝跳过校验并抛出 `NotFoundError`（404）；纯暂停、改名或清空 `model: null`/`reasoningEffort: null` 仍允许在缺失目标上执行；同时 `isPurePause` 增补 `input.executionMode === undefined`。 |
| `CS-05` | Low · 破碎感 | `packages/opencorvus/src/scheduler/automation/commands.ts` | `automationModel` 改为 `z.object({ providerID: nonBlank, modelID: nonBlank }).strict()`，创建、更新、OpenAPI 与幂等重放比对统一拒绝未知字段（如 `model.extra`）。 |
| `CS-06` | Low · 矛盾感 | `packages/opencorvus/src/cli/cmd/config.ts` | 移除 Yargs `.conflicts("global", "project")`（其按 `!== undefined` 误杀 `--global=false --project=true`），改为在 `.check()` 内仅在 `args.global && args.project` 同为 `true` 时报错。 |
| `CS-07` | Low · 矛盾感 | `packages/opencorvus/src/pty/index.ts` | `Pty.Title` 改为 `z.string().min(1).regex(/\S/, "Must contain non-whitespace text")` 并在 `Pty.create`/`Pty.update` 中 `.trim()`，使 OpenAPI JSON Schema 精确输出 `pattern: "\\S"` 并与运行期校验 100% 一致。 |

### B. Slice CS-2 — 真实 LLM 运行时（5 项）

| 编号 | 级别 / 类型 | 源码位置 | 根因与单一事实来源修复 |
| --- | --- | --- | --- |
| `CS2-01` | **High** · 矛盾感 | `packages/opencorvus/src/session/processor-tool-state.ts` | `publishSnapshotPatch()` 始终基于已提交 `FileCheckpoints` 的 `ownedFileKeys` 过滤 `patch.files`，禁止因同步骤执行 `bash` 而放开整仓差异归属，彻底保护并发操作员文件不被 rewind 删除。 |
| `CS2-02` | **High** · 破碎感 | `packages/opencorvus/src/session/rewind.ts`、`packages/opencorvus/src/session/processor-tool-state.ts` | `planRewind()` 扫描 `local` 消息工具记录，若存在任何已进入执行的未检查点工作区变更工具（如 `bash` 正常结束、被中止 `MessageAbortedError`、被硬杀 `ProcessExecutionInterruptedError` 或无快照模式下运行），统一如实返回 `completeness: "partial"`。 |
| `CS2-03` | Medium · 破碎感 | `packages/opencorvus/src/engine/{task-observation-schema,task-observation,task-idle-settlement,model}.ts` | `TaskObservationAnchorSchema` 新增 `latestOrchestratorSessionID`（向后兼容历史 SQLite 产物反序列化，`currentTaskObservationAnchorInTransaction` 始终查询并填充 `m.session_id`），`sameTaskObservationAnchor` 同步比对；`Event.TaskSettled` 新增可选 `assistantSessionID` 并在 `settleIdleTaskInTransaction` 关联写入，使调用方可直接传给 `panel_read_task_message`。 |
| `CS2-04` | **High** · 矛盾感 | `packages/opencorvus/src/scheduler/session-delay-admission.ts` | 事务内识别开放 `finish="tool-calls"` 工具步的续跑批次（含 `next_step` 纠偏）：续跑期间不因到期延迟租约或待投递到期唤醒抛错，也不提前覆盖未投递延迟；若到期唤醒自身处于开放工具步，允许其后续 `next_step` 纠偏续跑。 |
| `CS2-05` | Medium · 矛盾感 | `packages/opencorvus/src/session/habit-guard.ts` | 将无损审查上限提升至 `MAX_REPLY_CHARS = 64_000`、`MAX_USER_REQUEST_CHARS = 16_000`，以结构化 `replyCoverage` / `userRequestCoverage`（`{ complete, totalChars, omittedChars }`）替代静默中段拼接；同步更新 `HABIT_GUARD_SYSTEM_PROMPT` 并在宿主侧增加数据完整性拦截保护：当 `replyCoverage.complete === false` 时拒绝以 `incomplete_request` 拦截交付。 |

### C. Slice CT — 桌面工作台 UI（5 项，零触碰脏 i18n 文件）

| 编号 | 级别 / 类型 | 源码位置 | 根因与单一事实来源修复 |
| --- | --- | --- | --- |
| `CT-01` | **P1** · 矛盾感 | `packages/overlay/src/components/terminal/{panel,panel-focus,views,controller,pane-session,model}.ts(x)` | 拆分终端（`Ctrl+Shift+5` 或点击工具栏 Split 按钮）时，通过共享面板根节点与一次性焦点移交令牌（`shouldTransferSplitFocus`）在次级窗格 xterm 挂载及 PTY 启动就绪时真正将浏览器键盘焦点转移至次级窗格（关闭分栏时归还焦点给主窗格）；若用户期间主动点回主窗格或面板外区域则取消移交，保证键盘输入与工具栏片段（Snippets）始终命中同一活跃终端。 |
| `CT-02` | **P2** · 破碎感 | `packages/overlay/src/components/interactive-artifact/{DiffArtifact.tsx,diff-stacked.ts}`、`packages/overlay/src/styles/surfaces/messages.07-tables-charts-diff.css` | 宽屏（`> 520px`）保持 `MergeView` 并排对比；窄屏（`<= 520px`）改为挂载两个独立只读 CodeMirror `EditorView`（复用 `@codemirror/merge` `Chunk.build` 计算相同的行级/词级差异高亮装饰，零 `MergeView`、零 `.cm-mergeSpacer` 反馈环），切换布局模式时完整保留选区、搜索词、自动换行与语言高亮；删除 CSS 中隐藏 `.cm-mergeSpacer` 的破损补丁与重复 `@container` 覆盖规则。 |
| `CT-03` | **P3** · 矛盾感 | `packages/overlay/src/components/interactive-artifact/TreeArtifact.tsx`、`packages/overlay/src/styles/surfaces/messages.10-dashboard-timeline-network.css` | 为 `.msg-artifact-tree__leaf` 引入与 `.msg-artifact-tree__branch` 相同的双列网格（列 1 固定 `calc(16px * var(--ui-scale))` 折叠图标轨/空占位，列 2 为文本与描述/属性），使同级分支与叶子节点文本起点 0px 对齐，子级 `<ul role="group">` 缩进清晰可读。 |
| `CT-04` | **P2** · 破碎感 | `packages/overlay/src/components/{PdfPreview.view.tsx,PdfPreview.reading.tsx}`、`packages/overlay/src/utils/pdf-find-reveal.ts`、`packages/overlay/src/styles/surfaces/messages.06-artifact-shell.css` | 将 PDF Find 栏设为独立粘性条（`position: sticky; top: 0`）并将 `.msg-artifact-file__pdf-preview` 整理为清晰纵向滚动容器；新增纯计算辅助 `computePdfFindRevealPlan`，在 `restoreReading` 中结合可见外层滚动窗格与粘性搜索栏底部计算自适应上下边距，同时调节内外滚距，确保在 `201px` 极矮分栏中搜索条与当前高亮匹配词同时清晰可见。 |
| `CT-05` | **P3** · 历史债 | `packages/overlay/src/utils/change-row-disambiguation.ts`、`packages/overlay/src/components/{file-changes-model.tsx,FileChangesView.rows.tsx}`、`packages/overlay/src/styles/surfaces/changes.05-list.css` | 新增纯函数 `disambiguateChangeRowPaths`：当列表中多个文件同名（如 10 个 `system.md`）时，自动计算最短唯一尾部父目录后缀（如 `…/discrepancy-fact-checker`）作为展示副标题，并在 `Mark reviewed` 按钮的 `aria-label` 中附带唯一区分路径（如 `Mark reviewed: discrepancy-fact-checker/system.md`），同时在列表样式中给予区分路径充足展示宽度。 |

---

## 四、验证与交付计划

1. **后端与协议验证**：
   - 新增正向契约测试 `packages/opencorvus/test/harness-slices-cs-ct-backend-remediation.test.ts`，覆盖全部 12 项后端/协议/CLI 修复契约（零负向测试）。
   - 执行目标测试集（含既有 `harness-round13-ba-bb-remediation.test.ts`、`harness-round15-bi-bj-bk-remediation.test.ts`、`test/session/habit-guard.test.ts`、`test/scheduling-occurrence-ddl-lineage.test.ts`、`test/task-wait-fire-identity.test.ts`、`test/stateless-squad-task.test.ts`）+ `bun run check:module-topology` + `bun run --cwd packages/opencorvus typecheck`。
2. **前端契约、构建与 SDK/OpenAPI/文档同步**：
   - 新增纯 TypeScript 单元测试 `packages/overlay/test/harness-slices-cs-ct-ui-contracts.test.ts`（覆盖 `CT-01`–`CT-05` 全部纯逻辑，零 UI 自动化测试）。
   - 执行 `bun test --cwd packages/overlay test/harness-slices-cs-ct-ui-contracts.test.ts`、`bun run --cwd packages/overlay check:i18n`、`bun run --cwd packages/overlay typecheck`。
   - 在隔离的 `HEAD` 快照中执行 `packages/sdk/js build`、`docs:api`、`api:routes-check`、`docs:check`、`packages/sdk/js typecheck`、`packages/overlay build`，将非脏变更的 `openapi.json` / JS SDK 生成物 / API 文档回同步主仓并独立提交。
3. **真实服务（端口 `18697`）与可见有头 GUI Chromium 实机视觉复验**：
   - 使用隔离 `HEAD` 快照启动 `127.0.0.1:18697` 真实服务（挂载 `home-ct` 与 `work-ct/harbor-studio` 副本，零真实 LLM 调用、`AUTH_FILES=0`）。
   - 实机验证 HTTP/CLI 契约（`CS-01`–`CS-07`）与全部 5 项界面缺陷（`CT-01`–`CT-05`），全程在可见有头 Chromium（`headless: false`，`deviceScaleFactor: 1`）中交互操作、保存全视口 PNG 截图，并由主代理高分辨率人工逐图复核确认零视觉缺陷。
4. **回填、清理与推送**：
   - 将全部真实提交哈希、测试计数、端口 `18697` 实测数据与复核截图清单回填至第五节；清理临时快照与验证数据目录；确认 `AUTH_FILES=0` 与 `PORT_18691..18697_LISTENERS=0`；拉取并合并 `origin/main` 后经完整 `.husky/pre-push` 推送至远端主线。

---

## 五、实施与实机复验结果

1. **交付提交集合（基线 `75343b662` 之上的 5 个精确作用域提交，零混入并发兄弟脏文件）**
   - `1918515c9` — `docs(specs): add Slices CS-CT real-machine audit and remediation plan`
   - `e93ea6fa4` — `fix(opencorvus): remediate Slices CS & CS-2 worktree preflight, strict query/rrule/model/CLI/PTY parity, rewind ownership, task session anchor, delay continuation, and habit guard coverage`（18 文件，覆盖 `CS-01`–`CS-07` 与 `CS2-01`–`CS2-05` 全部 12 项后端/协议/CLI 修复 + 9 项正向契约测试）
   - `106f3069d` — `fix(overlay): remediate Slice CT split terminal focus, stacked diff views, tree chevron rail, short split PDF find reveal, and git review filename disambiguation`（20 文件，覆盖 `CT-01`–`CT-05` 全部 5 项桌面端工作台界面修复 + 4 项纯 TypeScript 单元契约）
   - `b9e2672ce` — `chore(sdk): regenerate OpenAPI, JS SDK, and API docs for Slices CS-CT`（4 文件，基于隔离纯净 `HEAD` 快照同步 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/types.gen.ts` 与中英文 API 文档）
   - `ca769002c` — `fix(overlay): preserve medium split PDF toolbar and reclaim Git Review disambiguation width`（3 文件，基于首轮高分辨率视觉审图补强 `CT-04` 中高分栏工具栏保全阈值与 `CT-05` 行内区分路径完整展示宽度）
   - 本提交 — 回填实机复验数据与视觉复核结果。

2. **自动化测试、静态拓扑与构建校验**
   - 后端正向契约测试 `packages/opencorvus/test/harness-slices-cs-ct-backend-remediation.test.ts`：**9 pass / 0 fail / 65 expect()**；叠加既有回归 `harness-round13-ba-bb-remediation.test.ts`（8/8）、`harness-round15-bi-bj-bk-remediation.test.ts`（7/7）、`test/session/habit-guard.test.ts`（9/9）、`test/scheduling-occurrence-ddl-lineage.test.ts`（9/9）、`test/mission-task-duplex-snapshot.test.ts`（8/8）、`test/orchestrator-mission-resume-provenance.test.ts`（2/2）全部通过。
   - `bun run check:module-topology`：**通过**（2,148 模块，0 静态环，0 服务环，11 clean imports passed）。
   - `bun run --cwd packages/opencorvus typecheck`：**通过**（0 errors）。
   - 前端纯逻辑契约 `packages/overlay/test/harness-slices-cs-ct-ui-contracts.test.ts`：**4 pass / 0 fail / 22 expect()**；`check:i18n`（2 locales, 6,052 top-level keys）与 `packages/overlay typecheck` **通过**。
   - 隔离 `HEAD` 快照构建与接口检查：`packages/sdk/js build`、`docs:api`、`api:routes-check`（73 files, 14 streams clean）、`docs:check`（483 ops, 29 groups）、`packages/sdk/js typecheck`、`packages/overlay build`（`main-CupSLcni.js` + `PdfPreview-BthmNjlY.js`、`renderer public surface check passed`）**全部通过**。
   - `bun run check:architecture-index`：**通过**。

3. **端口 `18697` 实机服务与可见有头 GUI Chromium 高分辨率视觉复核**
   - **HTTP & CLI 实机校验（`127.0.0.1:18697`，隔离 `verify-home-ct` + `work-ct/harbor-studio`，零 LLM 调用，`AUTH_FILES=0`，`pageerror=0`）**：
     - `CS-01`：非 Git 项目创建 `executionMode: "worktree"` 定时自动化返回 HTTP `412 WorktreeNotGitError`（已杜绝入库与 5× 跨重启重试）。
     - `CS-02`：`POST /global/automations?validateOnly=true`、`POST /file/item?dryRun=true`、`POST /pty?validateOnly=true`、`POST /expert-squad/import-file?validateOnly=true` 全部返回 HTTP `400`。
     - `CS-03`：`EXRULE;TZID=UTC:FREQ=WEEKLY` 与 `EXDATE;VALUE=DATE:20300102T080000Z` 均返回 HTTP `400`。
     - `CS-05`：`model.extra` 返回 HTTP `400`。
     - `CS-06`：CLI `config path --global=false --project=true --json` 退出码 `0` 输出项目 `opencorvus.jsonc` 路径；`--global=true --project=true` 退出码 `1` 报错互斥。
     - `CS-07`：`POST /pty` 空白标题返回 HTTP `400`，实时 `GET /doc` 返回 `{"type":"string","minLength":1,"pattern":"\\S"}`。
   - **可见有头 GUI Chromium（`headless: false`, `deviceScaleFactor: 1`, `0 pageerror`）高分辨率人工审图清单（6 张全视口 PNG 均已高分辨率逐图确认通过）**：
     - `verify-ct01-pty-split.png`（`CT-01` P1）：`Ctrl+Shift+5` 拆分后 `activePaneIndex="1"`，键盘直接键入 `echo CT01_TYPED_OK` 与工具栏已存片段 `Greeting`（`echo CT01_SNIPPET_OK`）均命中底部窗格 2（`p0Typed=false, p1Typed=true, p0Snippet=false, p1Snippet=true`），关闭分栏后光标干净归还窗格 1。
     - `verify-ct02-diff-stacked.png`（`CT-02` P2）：`1280×720` 深色 `110%` 窄右栏（`viewportWidth=378`）开启自动换行与双侧 Find，`layout="stacked"`、`spacerCount=0`、`scrollHeight=388`（原 55,000px 空白膨胀彻底消除），`v1.0`（175px 红线/行内删改高亮）与 `v1.1`（213px 绿线/行内增改高亮）紧凑可读。
     - `verify-ct03-tree-align.png`（`CT-03` P3）：`Harbor Teams Hierarchy` 展开全量节点后，同级分支与叶子节点 `Crane Operations Team` / `Dock Crew Team` / `Night Patrol Unit` / `Beacon Crew` / `Safety Inspector Team` 均精确对齐 `left=1125.0px`（0.0px 错位），子节点 `Beacon Technician` 清晰缩进至 `1145.0px`（+20.0px）。
     - `verify-ct04-pdf-split-find.png` 与 `verify-ct04-pdf-short-split.png`（`CT-04` P2）：在 `1280×720` `110%` 极矮 `197px` 分栏中，搜索 `Beacon` 步进至 `5 of 20 matches` / `6 of 20 matches` 时，粘性 Find 栏平齐置顶无半截工具栏裁切，橙色高亮匹配词 `Beacon`（`y=221..230`）居中完整可见（`findVisiblyInside=true, matchVisiblyInside=true`）。
     - `verify-ct05-git-disambiguate.png`（`CT-05` P3）：`Review -> Git` 19 项变更中的 10 个同名 `system.md` 全部显示完整唯一尾部父目录（`…/close-integrity-reviewer`、`…/close-workload-planner` 等，`uniqueDetails=10/10`），且 10 个 `Mark reviewed` 按钮具备唯一无障碍标签（`Mark reviewed: <parent>/system.md`，`uniqueArias=10/10`）。

