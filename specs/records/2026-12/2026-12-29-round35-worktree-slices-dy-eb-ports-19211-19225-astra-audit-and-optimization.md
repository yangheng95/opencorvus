# OpenCorvus Harness 第三十五轮隔离工作树 Astra 实机深度审计（Slices `DY`–`EB`，端口 `19211`–`19225`）与源码根因优化方案

- **日期**：2026-12-29
- **工作树隔离**：经用户明确授权创建全新洁净工作树 `D:\myhexin-local\opencorvus-wt-r35-dy-eb`（审计基线 `bce420b58`，同步推进至主线最新提交 `9dceab468`）；审计、修复、正向契约测试与有头可见 Chromium 实机复核均在隔离工作树内闭环，完成后统一汇入主工作目录 `D:\myhexin-local\opencorvus`（保留主工作目录全部并发兄弟任务脏改动），通过完整 `.husky/pre-push` 推送至 `origin/main` 并清理临时工作树与临时目录。
- **审计执行者**：4 路并行只读 `codex exec -m gpt-6.3-astra`（`codex-cli 0.177.0`，`xhigh`）实机进程，**552 / 552** 次大语言模型（Large Language Model，LLM）请求严格满足 `stream: true`（`nonStreamingCount = 0`），审计期间仓内 0 写入、0 端口残留。

---

## 一、Recall（原始要求、硬约束、四路实机证据、视觉复核与横向共享机制审计）

### 1.1 用户原始要求与硬约束

- **用户指令**：`继续在新worktree指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **硬约束（摘自 `AGENTS.md`）**：
  1. 先完成四路实机深度审计、全部用户界面（User Interface，UI）缺陷截图高分辨率人工视觉复核、跨模块共享机制横向审计与方案落盘，并通过 `bun run check:architecture-index` 后再修改任何源码。
  2. 每项能力仅保留单一当前实现与单一事实来源；严禁后备路径（fallback）、旧协议兼容层、影子状态、host 端流程门、合成消息与非流式 LLM 调用。
  3. 非 UI 根因修复配备聚焦正向契约测试（禁止纯负向断言测试）；禁止新增、修改或运行任何 UI 自动化测试（DOM（Document Object Model，文档对象模型）/组件渲染测试、Playwright test、快照、截图基线）。
  4. UI 根因修复必须重新编译真实 Overlay（`packages/overlay/dist-vite`）并通过 **Windows Node.js 可见有头 Chromium（`headless: false`，`--force-device-scale-factor=1`，`deviceScaleFactor: 1`）** 连接隔离 OpenCorvus 服务 `/ui/`（端口 `19215`/`19225`，严格流式 `nonStreamingCount = 0`）逐张高分辨率 `read_file` 人工视觉复核。
  5. 同一交付分支仅由主工作目录 `D:\myhexin-local\opencorvus` 提交与推送；严禁触碰主工作目录中任意并发兄弟任务未提交改动（含 `en-US.json`/`zh-CN.json`、`packages/sdk/openapi.json`、`engine/host-recovery.ts`、`file/ripgrep.ts`、`control/message*.ts`、`server/routes/{gateway,panel,experimental,vcs}.ts`、`cli/error.ts`、`server/server.ts`、`artifact-space.css`、`workspace.03{a,b}-*.css` 等）。严禁 `--no-verify`、`git reset`、`git clean`、变基（rebase）或强制推送（force push）。

### 1.2 四路并行 Astra 实机审计汇总（全部 0 仓内写入、0 端口残留、552/552 严格流式）

| Slice | 隔离端口 | 实机覆盖与流式断言 | 确认发现 | 原始报告（scratch） |
|---|---|---|---|---|
| **DY** | `19211` / `19221` | 347 Hypertext Transfer Protocol（HTTP）记录、1,219 Server-Sent Events（SSE）帧、689 Structured Query Language（SQL）探针、3 次硬杀冷重启、SQLite `integrity_check=ok` & `foreign_key_check=0`、**156 / 156 `stream: true`** | `DY-01`–`DY-07`（4 P1 / 2 P2 / 1 P3） | `scratch/r35-slice-dy/DY-audit.md` |
| **DZ** | `19212` / `19222` | 332 HTTP、49 Command-Line Interface（CLI）、25 JavaScript Software Development Kit（SDK）、22 Agent Client Protocol（ACP）帧、Model Context Protocol（MCP）stdio、67 声明式 Hook、真实 Windows Pseudo-Terminal（PTY）、**192 / 192 `stream: true`** + 并发挂起日志 `hang.json` / `skill-run.log` 根因追查 | `DZ-01`–`DZ-06`（4 P2 / 2 P3）+ 协调器横向追查确证 **`DZ-07`（P1 并发锁持仓跨项目 `bun install`）** | `scratch/r35-slice-dz/DZ-audit.md` |
| **EA** | `19213` / `19223` | Windows Node.js 可见有头 Chromium 159，12/12 双语明暗三视口缩放矩阵、295 张高分辨率 PNG 截图、19/19 设置页签全遍历、**174 / 174 `stream: true`** | `EA-01`–`EA-08`（1 High / 6 Medium / 1 Low） | `scratch/r35-slice-ea/EA-audit.md` |
| **EB** | `19214` / `19224` | Windows Node.js 可见有头 Chromium 159，12/12 双语明暗三视口缩放矩阵、79 张高分辨率 PNG 截图、12 类真实流式交互产物、**30 / 30 `stream: true`** | `EB-01`–`EB-06`（2 High / 3 Medium / 1 Low） | `scratch/r35-slice-eb/EB-audit.md` |

- **已逐张高分辨率（`MediaResolution=high`）人工 `read_file` 复核的全部 16 张原始 UI 缺陷与对照截图**：
  - `EB`：`20-csv-blind.png`（`EB-01`）、`58-last-row.png` & `74-en-dark-sorted.png`（`EB-02`）、`23-tree-keyboard.png`（`EB-03`）、`53-explorer-conflict.png` & `42-conflict.png`（`EB-04`）、`08-find-clipped.png`（`EB-05`）、`40-review-split.png`（`EB-06`）。
  - `EA`：`question-waiting.png`（`EA-01`）、`offline-usage.png`（`EA-02`）、`offline.png`（`EA-03`）、`flat-atlas-0.png`（`EA-04`）、`board-collisions.png`（`EA-05`）、`find-selected.png`（`EA-06`）、`invalid-both-visible.png`（`EA-07`）、`composer-effort-focus.png`（`EA-08`）。

---

## 二、横向共享机制审计、零冲突分诊与单源根治方案（16 项 `[CLEAN]` 本轮根治 + 12 项兄弟脏文件显式顺延）

### 2.1 Wave 187 — 后端、运行时、调度与并发根因修复（6 项 `[CLEAN]`：4 P1 + 2 P2）

1. **`DY-01`（P1 Bug）删除重建项目后 Worktree Provision / Fork / Side Chat 确定性会话 ID 跨代次碰撞**：
   - **现象与横向审计**：Round 31 (`e54bea6a7`) 已为 `session/index.ts:createWithRequestID` 绑定 `Instance.projectGeneration`，但同构的三个确定性会话 ID 分配器仍缺失项目代次：`packages/opencorvus/src/session/index.ts:161`（`provisionWorktree` 仍用 `["worktree", projectID, requestID]`）以及 `packages/opencorvus/src/session/fork-session.ts:109`（`fork` 与 `side-chat` 仍用 `["fork", original.projectID, original.id, input.requestID]`）。项目删除重建后复用相同 `requestID`（或相同源会话标识）会生成与旧代次完全一致的 `sessionID`，导致过期句柄直接篡改新代次会话标题/属性。
   - **根治**：在 `session/index.ts:provisionWorktree` 与 `session/fork-session.ts` 统一将 `Instance.projectGeneration` 纳入确定性标识（`["worktree", projectID, Instance.projectGeneration, requestID]` 与 `["fork", original.projectID, Instance.projectGeneration, original.id, input.requestID]`），保持同代次幂等重放与意图冲突校验不变。
2. **`DY-02`（P1 Bug）`POST /task/:id/cancel` 忽略客户端幂等键并在任务重启后重试时误杀新轮次**：
   - **现象与控制流**：`packages/opencorvus/src/server/routes/orchestrator-control.ts:200` 固定传入逐请求随机生成的 `resolveRequestID(c)` 而忽略客户端 `Idempotency-Key` / `X-Request-Id`；且 `packages/opencorvus/src/task-api/cancellation.ts:478-510` 仅检查尚未结算的 `existingPending`，忽略已结算的历史 `task.stop.requested` 事件。任务停止结算并接受新操作员消息恢复执行后，重放旧 `Idempotency-Key` 的停止请求会重新捕获最新输入前沿并错误中止刚刚恢复的新轮次。
   - **根治**：在 `orchestrator-control.ts` 通过既有 `resolveIdempotentRequestID(c)` 解析显式客户端重试键 `idempotencyKey`（无显式键时退回 `resolveRequestID(c)` 作为单次跟踪 ID，并显式区分 `clientIdempotencyKey`），传入 `requestTaskCancellation`。在 `task-api/cancellation.ts:cancelTaskOnce` 事务内，若存在显式 `idempotencyKey`，先于 `existingPending` 与最新前沿查询 `ProtocolEventTable` 中该 Task 的既有 `task.stop.requested`（按 `correlation_id = idempotencyKey`）：若存在且意图一致（`source`、`surface`、`reason` 相同），直接返回该既有停止波（无论待结或已结，绝不扩大前沿或中止新轮次）；若意图变更，抛出既有 409 冲突错误。
3. **`DY-03`（P1 Contradiction）已记录无条件聊天中止在清理等待超时（5s 409）后令连续目标跨两次冷重启保持活跃**：
   - **现象与控制流**：`packages/opencorvus/src/session/harness-driver.ts:322-331` 仅在 `await SessionInboxRunner.abortSession(...)` 正常返回后才调用 `pauseChatContinuousGoalOnAbort(session.id)`。一旦无条件中止已持久化 `operator_input_stop` 但物理清理等待超过 5,000 ms（抛出 `TaskCancellationIncompleteError` 409）或随后进程中断，`pauseChatContinuousGoalOnAbort` 永远不会执行，导致连续目标在 `MessageAbortedError` 与两次冷重启后仍报告 `status: "active"`。
   - **根治**：对无条件会话中止（`!op.expectedInputMessageID && !op.expectedControlID`），在进入 `SessionInboxRunner.abortSession` 等待物理清理**之前**立即执行事务性 `pauseChatContinuousGoalOnAbort(session.id)`，以当前精确目标版本写入规范的 `owner-control` `paused/owner_cancelled` 决策；同时保留限定输入/控制 ID 取消的既有窄语义，且后续显式 `resume` 仍按更高版本顺序干净恢复。
4. **`DY-05`（P2 Bug）辅助性 RSI 工作区快照失败导致用户轮次 HTTP 500 并阻塞回复完成落库达 97 秒**：
   - **现象与控制流**：`packages/opencorvus/src/session/loop-active-turn.ts:102-125` 在执行 `processTurn` 前无异常隔离地等待 `Snapshot.track()` + `freezeTree()`，Git 进程清理超限时直接以 `ProcessExecutionError` 中断整轮用户请求并返回 HTTP 500 `UnknownError`；`packages/opencorvus/src/session/processor.ts:190,227-266` 先盖章 `time.completed = Date.now()` 再等待 `rsi_workspace_final` 快照，导致回复落库延迟 97 秒且时间戳倒挂。
   - **根治**：在 `loop-active-turn.ts` 为辅助性 `rsi_workspace` 捕获增加有限时间与非取消异常隔离（仅透传真实取消错误，失败仅记录告警并跳过 `rsi_workspace` 事件使不合格样本自动不进入评估回放，绝不阻断用户轮次）；在 `processor.ts` 将有限时间隔离的 `rsi_workspace_final` 捕获移至盖章 `input.assistantMessage.time.completed = Date.now()` 之前（保证 `rsi_workspace_final.seq <= assistant_turn.seq` 且时间戳单调不倒挂，同时以有界超时防止完成落库被长耗时 Git 操作拖垮）。
5. **`DY-06`（P2 Bug）有序持久总线投递先读 `Instance.current()` 再检 `isInheritedLeaseOpen()` 触发关闭租约异常**：
   - **现象与控制流**：`packages/opencorvus/src/bus/bus-durable-runtime.ts:456-458` 按 `Instance.current()?.project.id === row.project_id && Instance.current()?.projectGeneration === owner.generation && isInheritedLeaseOpen()` 求值；当原请求租约进入关闭阶段时，`Instance.current()` 抢先抛出 `Cannot access instance context through a closing instance cache lease`，导致首次 `message.part.updated` 投递失败并被迫重试延迟 3–6 秒。
   - **根治**：在 `bus-durable-runtime.ts` 先检验 `isInheritedLeaseOpen()` 再读取 `Instance.current()`（并横向核查该文件其余 `Instance.current()` 读取点），确保关闭期租约直接切换至独立活动项目投递路径。
6. **`DZ-07`（P1 并发锁持仓跨项目副作用）只读配置候选校验经 `Config.waitForDependencies()` 在持有全局三锁期间跨项目执行 `bun install`**：
   - **现象与控制流**：`DZ` 并发挂起证据 `hang.json` 与 `skill-run.log` 揭示：`POST /skill/install` 持有 `withSkillCatalogMutation`（`durable-publications/.locks/...`）、`withConfigGenerationWrite`（`config/opencorvus.jsonc.lock`）与 `ProjectDirectoryAdmission.registrationBatch`（`project-directory-admission.json.lock`）期间，对每个已注册项目用 `readOnlyProjectSnapshot`（显式 `readOnly: true` 跳过 `installDependencies`）生成候选配置后调用 `validateConfigCandidate` -> `Provider.validationCatalog` -> `plugin/host/selection.ts:147` -> `Config.waitForDependencies()`（`config/peers.ts:34`）。`waitForDependencies()` 直接调用 `state()`，对冷项目触发 `loadState({ readOnly: false })`，在持有全局三锁期间向公网发起无关项目 `b/.opencorvus` 的 `bun install`，既阻塞全服所有项目请求，又导致项目 `a` 的 `/skill/install` 因项目 `b` 的离线插件依赖失败返回 HTTP 400。
   - **根治**：在 `packages/opencorvus/src/config/candidate-validation.ts` 与 `packages/opencorvus/src/config/generation.ts` / `packages/opencorvus/src/config/peers.ts` 建立显式只读候选校验上下文（`runInReadOnlyConfigValidation` / `isReadOnlyConfigValidation`）：处于只读候选校验期间，`Config.waitForDependencies()` 绝不冷启动非只读 `loadState()` 或执行 `installDependencies()`，仅等待当前目录已加载的 `stateSource` 既有 `deps`（若存在），彻底消除持全局锁跨项目联网写盘与连带故障。

### 2.2 Wave 188 — Overlay 桌面界面根因修复（10 项 `[CLEAN]`，零触碰 `en-US.json`/`zh-CN.json` 与脏 CSS/TSX）

1. **`EA-02`（Medium Contradiction）离线期间当前会话用量浮层静默退化为更小的已加载卡片子集**：
   - 修改 `packages/overlay/src/components/hud-readings.tsx`、`utils/floating-status-telemetry.ts`、`components/FloatingStatusHud.model.ts`：离线但仍停留于同一 `target` 会话时保留最近一次已确认的服务端权威 `sessionUsage`（与 `globalToday` 保持同一离线保留契约）；若尚无已确认权威摘要且仅展示已加载卡片聚合值，显式通过既有 `"floating_hud.scope.loaded"` 范围标签诚实标注，杜绝离线无提示切换口径。
2. **`EA-03`（Medium Bug）离线横幅覆盖并拦截侧边栏已启用的收件箱按钮**：
   - 修改 `packages/overlay/src/styles/surfaces/conn-banner.css`：当左侧栏展开时，将 `.conn-banner` 水平居中于侧栏右侧的内容列（基于 `--ui-sidebar-width` 与收缩态自动切换）并按内容列宽限制 `max-width` 且允许换行，确保任何桌面宽度与缩放比下均不遮挡搜索与收件箱按钮。
3. **`EA-04`（Medium Fragmentation）Work Ledger“全部工作（One List）”丢失同名项目的父目录消歧**：
   - 修改 `packages/overlay/src/components/work-ledger/{controller.ts,project-group.tsx,rows.tsx}`：将既有 `directoryHints` 查找函数传入 `WorkLedgerRowView`，让 One List 的 `.work-row-project-badge` 与悬停卡片 `[data-ui="work-row-summary-folder"]` 统一经 `projectNameWithDirectoryHint` 呈现（如 `Atlas · Pacific` 与 `Atlas · Atlantic`），与分组视图及命令面板保持单一事实来源。
4. **`EA-05`（Medium Fragmentation）多步任务看板窄卡片中空闲子任务标题被消歧后缀压至 43 px 断字**：
   - 修改 `packages/overlay/src/components/mission-card.tsx` 与 `packages/overlay/src/styles/surfaces/mission-board.01-board.css`：在看板（`data-layout="board"`）窄卡下，无论子任务是否运行均保持统一的纵向双行结构（主行全宽展示标题，次行承载消歧后缀 `(#short4)`、状态徽章与箭头），彻底消除任务完成结算后标题反而变窄断字为 `Chec / k…` 的割裂感。
5. **`EA-06`（Medium Bug）会话内查找（Find）选中文件来源后仅高亮目标却将键盘焦点退回旧触发器**：
   - 修改 `packages/overlay/src/services/conversation-scroll.ts`、`components/conversation/virtualized-cards.tsx`、`components/ConversationSearchDialog.tsx`：在 `ConversationCardScrollRequest` 增设 `onLanded?: (element: HTMLElement) => void`，定位落点后解析目标来源按钮或可聚焦消息元素并经 `<Dialog returnFocusTarget>` 完成确认选中的焦点交接，同时保留 `Escape` 取消返回原触发器的既有契约。
6. **`EA-07`（Medium Bug）模型服务商表单中前项上限非法时吞掉后项已有的非法红框与提示**：
   - 修改 `packages/overlay/src/services/provider-form.ts`、`components/settings/providers/fields.ts`、`components/settings/providers/ProviderEditor.tsx`：新增单遍收集全部模型上限错误的 `collectProviderModelLimitErrors`（`parseProviderModelLimits` 复用同一校验单源），为所有非法输入框同步设置 `invalid`、`aria-describedby` 与内联可读错误说明，不再因上方字段出错而隐匿下方错误。
7. **`EA-08`（Low Bug）自进化侧栏展开时推理强度按钮与焦点环突出输入编排器右边框 11 px**：
   - 修改 `packages/overlay/src/components/ChatComposer.controller.tsx`、`components/composer-resizer.ts`、`styles/surfaces/composer.02-mentions-toolbar.css`：解除 `.chat-compose-meta-left` 的 `min-width: min-content` 刚性撑宽并允许模型选择器优先收缩，同时在 `ChatComposer.controller.tsx` 响应内容与权限标签变化检查实测溢出（`scrollWidth > clientWidth`），溢出时平滑升级至 `icons` / `overflow` 形态，杜绝控件穿出边框。
8. **`EB-01`（High Bug）CSV 磁盘冲突时多行单元格编辑首行被粘性表头遮盖**：
   - 修改 `packages/overlay/src/components/WorkspaceTablePreview.tsx`、`styles/surfaces/messages.07-tables-charts-diff.css`、`styles/surfaces/workspace.02-editor-shell.css`（零触碰脏文件 `workspace.03a-editor-preview.css`）：单元格进入编辑时按实测粘性表头高度、水平滚动条高度与多行编辑器实际高度设置 `--table-editor-min-region-height` 最小可视区域预算（由外层 `.file-editor-preview` 承接滚动），并在聚焦、换行（`Shift+Enter`）与尺寸变化后重新执行 `revealCell` 与外层视口显露，确保首尾两行编辑内容均清晰可见且位于表头之下。
9. **`EB-03`（Medium Fragmentation）深层 JSON 树形查看器文本列塌陷为 0 px 单字竖条**：
   - 修改 `packages/overlay/src/components/interactive-artifact/TreeArtifact.tsx`、`styles/surfaces/messages.10-dashboard-timeline-network.css`：在共享树形组件中为内容列保留最小可读轨道宽度（`minmax(calc(160px * var(--ui-scale)), 1fr)`）并约束超过可读预算后的嵌套缩进或由外层 `.msg-artifact-tree` 水平滚动承接，确保任意深度 JSON 节点均完整可读且焦点环与展开箭头正常。
10. **`EB-06`（Low Fragmentation）超长文件路径折行 13 行占用 79% Git 审阅 Diff 面板**：
    - 修改 `packages/overlay/src/styles/surfaces/workspace.01-foundation.css`、`styles/surfaces/changes.03-workspace.css`（与 `components/DiffPreviewPanel.tsx`）：在窄审阅面板中让路径行占据整行宽度（不再被状态徽章挤压至 118 px）并收敛为紧凑两行省略显示（完整路径继续保留于 `title` 与复制路径按钮），显著释放 Diff 正文阅读空间。

### 2.3 因主工作目录并发兄弟任务脏文件显式顺延的 12 项发现（零覆盖原则）

以下 12 项实机复现发现的核心修改目标正由主工作目录并发兄弟任务持有未提交改动（含 `engine/host-recovery.ts`、`file/ripgrep.ts`、`control/message*.ts`、`server/routes/{gateway,panel}.ts`、`channel/ingress/schema.ts`、`server/server.ts`、`cli/error.ts`、`work-ledger/candidate-query.ts`、`packages/sdk/openapi.json`、`artifact-space.css`、`workspace.03b-editor-code.css`），遵循 `AGENTS.md` 第六节严禁越界触碰，显式记录留档供对应兄弟分支合并后单源收口：
- `DY-04`（P1，工具完成后与下步模型之间崩溃恢复，`engine/host-recovery.ts`）、`DY-07`（P3，`GET /task/:id/status` 投影待结取消，涉及 `openapi.json`）、`DZ-01`（P2，正 glob 突破嵌套 `.gitignore`，`file/ripgrep.ts`）、`DZ-02`/`DZ-03`/`DZ-04`/`DZ-05`（P2/P3，控制面会话归属、410/403 OpenAPI 契约与模型正则语法，`control/message*.ts`、`gateway.ts`、`panel.ts`、`openapi.json`）、`DZ-06`（P3，端口占用 CLI 诊断，`server.ts`/`cli/error.ts`）、`EA-01`（High，Chat 待答问题在 Work Ledger 待处理计数，`work-ledger/candidate-query.ts` & `openapi.json`）、`EB-02`（High，Artifact Space 排序后分页栏被裁切，`artifact-space.css`）、`EB-04`（Medium，Explorer 合并冲突 `UU` 状态，`openapi.json`）、`EB-05`（Medium，窄分栏磁盘冲突时 Find 被裁切，`workspace.03b-editor-code.css`）。

---

## 三、验证与验收计划

1. **后端正向契约测试**：在隔离工作树新增 `packages/opencorvus/test/round35-worktree-slices-dy-dz-remediation.test.ts`，覆盖 `DY-01`（provision/fork/side-chat 跨项目重建代次隔离）、`DY-02`（`POST /task/:id/cancel` 显式 `Idempotency-Key` 幂等重放不误杀恢复后新轮次及变更意图冲突）、`DY-03`（无条件中止在清理超时后立即持久暂停连续目标并跨重启生效）、`DY-05`（`rsi_workspace` 捕获失败不中断用户轮次且 `rsi_workspace_final` 不倒挂 `time.completed`）、`DY-06`（关闭期租约下有序总线投递不抛 `closing instance cache lease`）、`DZ-07`（只读配置候选校验下 `Config.waitForDependencies()` 不冷启动非只读 `loadState()` 或触发跨项目 `bun install`）。
2. **Overlay 纯逻辑正向测试（零 DOM/UI 自动化）**：新增 `packages/overlay/test/round35-ea-eb-contracts.test.ts`，覆盖 `EA-02` 离线用量口径、`EA-04` One List 消歧、`EA-07` 全量模型上限错误收集、`EA-08` 工具栏布局计算。
3. **类型检查与静态工程门禁**：运行 `packages/opencorvus typecheck`、`packages/overlay typecheck`、`packages/overlay check:i18n`、`packages/overlay check:css-tokens`、`packages/overlay build`（含 `check:renderer-surface`）、`check:module-topology`、`check:architecture-index`、`check:control-lease-owners`。
4. **真实可见有头 Chromium 实机视觉复核（端口 `19215`/`19225`）**：使用 Windows Node.js Playwright（`headless: false`，`--force-device-scale-factor=1`，`deviceScaleFactor: 1`）驱动工作树重新编译的 `/ui/` 与严格流式模拟 LLM（`nonStreamingCount = 0`），逐项复验 10 项 UI 修复并在 `en-US`/`zh-CN` 与明暗/紧凑缩放下截屏，由主 agent 逐张 `read_file`（`high`）人工视觉确认无回归。
5. **主工作目录零冲突汇入、门禁推送与工作树清理**：仅将上述 100% `[CLEAN]` 文件从工作树汇入主工作目录 `D:\myhexin-local\opencorvus`（核实不触碰任何并发脏文件），在主工作目录复测并精确路径提交，执行 `git fetch origin main && git merge --no-edit origin/main` 并完整通过 `.husky/pre-push` 推送至 `origin/main`，确认提交进入远端主线后彻底清理 `D:\myhexin-local\opencorvus-wt-r35-dy-eb` 及临时探针目录。

---

## 四、实施与验证交付账本

### 4.1 后端与纯逻辑正向契约测试及静态门禁（隔离工作树 + 主工作目录双重验证）

| 验证项 | 命令与范围 | 结果 |
|---|---|---|
| Wave 187 后端正向契约测试 | `bun test --cwd packages/opencorvus --timeout 120000 test/round35-worktree-slices-dy-dz-remediation.test.ts`（`DY-01`, `DY-02`, `DY-03`, `DY-05`, `DY-06`, `DZ-07`） | **6 pass / 0 fail（30 `expect()`）**；`DY-06` 为真实关闭租约有序总线投递正向测试，0 次失败重试 |
| Wave 188 纯逻辑正向契约测试（零 DOM/UI 自动化） | `bun test --cwd packages/overlay test/round35-ea-eb-contracts.test.ts`（`EA-02`, `EA-04`, `EA-07`, `EA-08`） | **4 pass / 0 fail（15 `expect()`）** |
| Overlay 类型检查 / 多语言 / CSS 令牌 / 渲染面构建 | `packages/overlay typecheck`、`check:i18n`（2 locales / 6,101 keys）、`check:css-tokens`（15,691 refs / 296 tokens / 138 stylesheets）、`build`（`build:vite && check:renderer-surface`） | **全部 0 错误通过** |
| 仓库架构与拓扑门禁 | `check:module-topology`（0 static cycles / 0 dynamic-only cycles）、`check:architecture-index`、`check:control-lease-owners`（21 owners / 23 sites） | **全部 0 错误通过** |
| 后端类型检查 | `packages/opencorvus typecheck` | Round 35 全部修改与新增测试文件 **0 错误** |

### 4.2 真实可见有头 Chromium 人工视觉复核账本（Windows Node.js Playwright，`headless: false`，`--force-device-scale-factor=1`，`deviceScaleFactor: 1`，端口 `19215`/`19225`，严格流式 `nonStreamingCount = 0`）

全部 10 项 Wave 188 界面根因修复均在隔离工作树重编后的真实 `packages/overlay/dist-vite`（响应头 `x-opencorvus-overlay-ui-source: directory`）下复测，并由主 agent 逐张 `read_file`（`MediaResolution=high`）人工视觉确认：

| 发现编号 | 复核截图（`scratch/r35-verify/shots/`） | 实机度量与人工视觉确认结论 |
|---|---|---|
| **`EA-02`** | `03-ea02-ea03-offline-hud-banner.png` | 离线/重连期间 `Session` 用量浮层完整保留已确认服务端权威读数（`289,768 tokens`、`99 calls`、`$0.716534`），未退化为较小已加载卡片子集 |
| **`EA-03`** | `03-ea02-ea03-offline-hud-banner.png` | `1100×760` 125% 展开侧边栏下 `.conn-banner`（`left=399`）居中于右侧内容列，距 `[data-ui="mailbox-toggle"]`（`right=238`）保持 **161 px** 净空且 `document.elementFromPoint` 命中收件箱按钮（`hitInsideMailbox: true`） |
| **`EA-04`** | `01-ea04-one-list-en.png` | One List 模式 8 条工作项全部呈现父目录消歧徽章（`Atlas · Pacific` / `Atlas · Europe` / `Atlas · Atlantic`），悬停摘要卡片目录同样显示 `Atlas · Pacific` |
| **`EA-05`** | `02-ea05-mission-board-narrow.png` | `1100×760` 125% 暗色窄看板中碰撞的空闲子任务均全宽呈现 `Check regional evidence`，`(#SEzw)` / `(#VGdZ)` 位于下方元数据行与箭头对齐，彻底消除 43 px 断字 |
| **`EA-06`** | `04-ea06-find-focus-landed.png` | 会话内查找按 `Enter` 选中结果后键盘焦点环清晰落于目标消息卡片（`SECTION.card-message-run`），不再退回查找触发器 |
| **`EA-07`** | `05-ea07-provider-dual-invalid.png` | 模型服务商表单同时在 `atlas-reasoner`（`Max input = bad`）与 `atlas-fast`（`Context window = -2`）两行渲染红框、`aria-invalid="true"`、`aria-describedby` 与内联错误文案 |
| **`EA-08`** | `06-ea08-composer-narrow-zh.png` | `zh-CN`、`1100×760` 125% 展开右侧「自进化」停靠栏下，`工作区自动` + `Atlas Fast — Internati…` + `高` + `发送` 全部收纳于输入编排器边框内（`protrusionPx: -13`，0 px 溢出） |
| **`EB-01`** | `07-eb01-csv-conflict-multiline.png` | 外部修改 `loads.csv` 并触发真实红边磁盘冲突横幅（`"This file changed on disk..."`）后，多行单元格编辑器（`Line 1 conflict probe` / `Line 2 must stay clear` + `Apply/Cancel`）完整显露于粘性表头下方 7 px（`theadBottom=462`，`editorTop=469`，`minHeight=176px`） |
| **`EB-03`** | `08-eb03-deep-json-tree.png` | `manifest.json` 树形视图沿 11 层深链路（`harbor → west → … → pending → [0] → code`）展开后，深度 11 叶子节点 `code "WH-1000"` 与 `description` 保持 `180 px` 标签宽度 / `214 px` 叶子宽度并支持水平滚动，焦点环清晰可见 |
| **`EB-06`** | `09-eb06-git-review-long-path.png` | 窄 Git 审阅面板中 177 字符超长路径收敛为全宽 2 行省略（`height=39 px`，`lineClamp=2`），复制按钮紧邻右侧、`Added +4 -0` 位于下方，充分释放 Diff 阅读高度 |

### 4.3 主线汇入、提交与清理记录

- **Wave 187 后端根因修复提交**：`767ce813f`（14 文件，+591/-24 行，含 `packages/opencorvus/test/round35-worktree-slices-dy-dz-remediation.test.ts`）
- **Wave 188 桌面界面根因修复提交**：`e0eb1638c`（24 文件，+369/-50 行，含 `packages/overlay/test/round35-ea-eb-contracts.test.ts`）
- 零冲突精准汇入主工作目录 `D:\myhexin-local\opencorvus`（完整保留主工作目录并发兄弟任务未提交改动与 `fork-session.ts` / 双 README 的兄弟独立差异块），经主工作目录复测与 `git fetch origin main && git merge --no-edit origin/main` 并通过完整 `.husky/pre-push` 推送至 `origin/main`，确认交付提交进入远端主线后彻底清理 `D:\myhexin-local\opencorvus-wt-r35-dy-eb` 及 `%TEMP%\oc-r35-{dy,dz,ea,eb,verify}`。
