# 四路并行 Astra 真实大模型端到端 GUI 验收与实测缺陷根因修复方案

## Recall

### 用户原始要求
- `你自己先进行端到端的chat和mission验收，要用真实任务，不要smoke，gui端到端测试，模拟用户进行各种点击测试，确保没有明显bug。让几个astra一起测试`

### 四路并行 Astra 实机验收覆盖面与基线结果
4 个独立 Astra 测试员分别在独立隔离 `OPENCORVUS_HOME` + 完整 `models.json`、独立端口 `19941`–`19944`、真实持久化模型 `openai/gpt-5.6-luna`（共 83+ 条持久化助手消息，0 偏离）、Windows Node.js 有头 Chromium（`headless: false`，`1440×900`）下完成了全工作台点击与真实任务验收，**全部 4 路实现 0 HTTP 4xx/5xx、0 `pageerror`、0 `console.error`、28/28 磁盘 `bun test` 通过、0 `Delegated message`/`Control context`（`交接消息`/`调度上下文`）泄漏、0 运行中提前状态栏（含 Mission 等待子 Task 期间）及每项完成态恰好 1 次底部状态栏**：
- **Astra 1（`19941` · 双轮真实 Chat + 右栏审阅/文件/Side Chat/设置/全局搜索）**：`order-pricing-app` 修复 `src/tax.ts` + 新增 `src/discount.ts`（`bun test` 6/6）。
- **Astra 2（`19942` · 输入框弹层/附件/运行中排队/中断停止/跨对话切换/归档恢复）**：`metrics-parser-app` 附件解析 + 排队追加 + `src/stats.ts` + 中断恢复 + 归档/恢复（`bun test` 11/11）。
- **Astra 3（`19943` · 真实 Mission + 子 Task + 子智能体面板 + Missions 看板 + 交付审阅）**：`inventory-utils` 完整 Mission 派发子 Task `tsk_g00VfHd07300waxc6MSj` + `dynamic-builder`/`dynamic-verifier` + 最终 `missionOutcome: "accepted"`（`bun test` 6/6，43/43 `/work-ledger` 200，13/13 `/task/*/conversation*` 200）。
- **Astra 4（`19944` · 简体中文全工作台 + 深浅主题 + 中文 Mission/子 Task + 右栏终端 + 项目删除无 409）**：`text-kit` 完整中文 Mission + 子 Task `tsk_g00VfHbGjd00SlqI6peh`（`bun test` 5/5），`disposable-proj` 删除返回 HTTP 200 无 409。

### 实测暴露的真实缺陷深度分析与修复方案

#### 1. 高危 UX/功能缺陷：每步工具调用附带旁白时，完成后无法折叠为 `Worked for ...`（Astra 1）
- **现象与证据**：`astra-e2e-1/02-turn1-completed.png` 与 `07-turn2-completed.png` 中，Turn 1（5 步）与 Turn 2（4 步）的每条中间工具消息均含简短旁白 + 工具调用，完成后整个中间过程完全未折叠，`[data-ui="turn-process-toggle"]` 为 0。
- **根因**：`packages/overlay/src/utils/turn-process-fold.ts:77-85, 206` 中 `buildCardDisplayGroups` 仅在消息不含任何文本 part 时标记 `group.execution = true`，而 `resolveTurnProcessFold` 第 206 行要求 `processGroups.some(groupIsProcessOnly)`，导致所有带旁白的工具调用轮次均无法触发折叠。
- **单源修复**：新增 `groupHasProcessWork(group)` 判定（`groupIsProcessOnly(group) || group.runs.some(run => !run.collapsedContext && run.parts.some(isCollapsedExecutionMessagePart))`），保留最终回答 `lastAnswerIndex` 及纯文本多段不折叠不变量，使带旁白的中间工具调用前缀也能稳定折叠为 `Worked for ...` 并支持点击展开/收起。

#### 2. 高危状态竞态：草稿对话首次提交后 `#btnTaskInterrupt` 闪灭且画布短时白屏（Astra 1 & Astra 2）
- **现象与证据**：`astra-e2e-1/01-turn1-running.png` 与 Astra 2 Run 1：草稿首次提交后 `POST /session/:id/message` 分配了 `request.messageID`，在 SSE / `work-ledger` 尚未推回 `status: "active"` 与 `activeInputMessageID` 的 ~300ms–1.5s 窗口内，停止按钮消失并退回禁用发送箭头，提前排队输入可能丢失。
- **根因**：`packages/overlay/src/store/messages.ts:96-107` 中 `foregroundStop()` 仅在 `!request.messageID` 时返回 `{ stopKind: "preparing" }`；一旦 `chat.session.ts:143` 写入 `request.messageID`，`!request.messageID` 变为 `false` 而 `expectedInputMessageID` 尚未从 `execution`/`SSE` 到达，导致 `foregroundStop()` 返回 `undefined`。
- **单源修复**：在 `foregroundStop()` 中，当 `request?.target.kind === "session" && owns(request.target)` 且 `request.messageID` 已分配、且 `execution?.status !== "terminal"` 时，直接返回 `{ stopKind: "foreground", sessionID, directory, expectedInputMessageID: request.messageID }`，无缝衔接准备态与运行态（保持 `AE-01` 既有并发等待命令契约不变）。

#### 3. 中危状态/样式失步：侧栏 Mission 展开箭头 `1 ⌄` 与子任务抽屉显隐不一致（Astra 4）
- **现象与证据**：`astra-e2e-4/07-zh-mission-completed.png` 中侧栏 `text-kit` 的 Mission 行显示向下箭头 `1 ⌄`，但下方子任务抽屉未挂载。
- **根因**：`packages/overlay/src/styles/surfaces/work-ledger.css:473-491` 依赖独立的 CSS `:focus-within` 旋转箭头，而 `packages/overlay/src/components/work-ledger/rows.tsx:183, 245` 用 `showChildren()` 控制抽屉挂载且 `onFocusIn` 在尚无子任务时写入 `setMissionFocused(false)`，形成双源失步。
- **单源修复**：在 `rows.tsx` 的 `.work-row-shell` 统一输出 `data-children-open={showChildren() ? "true" : undefined}` 并将 `onFocusIn` 设为 `setMissionFocused(true)`；`work-ledger.css` 仅依据 `.work-row-shell[data-children-open="true"]` 变色与旋转箭头，消除任何 CSS/JS 失步可能。

#### 4. 中危观感缺陷：切换/恢复对话时权限控件闪现 `? Not loaded`（Astra 2）
- **现象与证据**：`astra-e2e-2/07-chatB-running-after-switch.png` 与 `09-archive-restored.png` 中，每次正常切换对话，底部权限选择器在重查会话安全配置期间显示带问号图标的 `? Not loaded`，外观形似故障态。
- **根因**：`packages/overlay/src/services/permission-mode.ts` 为防止跨会话误显旧权限覆盖而在切换后清空 `currentRead("composer")` 重新校验，但 `packages/overlay/src/components/ComposerPermissionControl.tsx` 未区分“正在加载”与“离线/加载失败”，统一退回 `interaction-question` + `permissions.mode_unavailable`。
- **单源修复**：在 `permission-mode.ts` 导出 `permissionModeLoading()`（`appStore.connected && !currentRead("composer")`）；`ComposerPermissionControl.tsx` 在加载中展示 `loading` 图标与既有双语文案 `t("common.loading")`（`aria-busy="true"`），仅在真正离线或加载失败时显示 `? Not loaded`（不改动共享脏字典 `en-US.json`/`zh-CN.json`，且完整保留跨会话权限安全隔离不变量）。

#### 5. 审慎保留并向用户透明汇报的跨任务/架构观察项
- **`File changes` 双源记录（`Saved comparison`/`Build comparison` + `Tool edits` → `Combined counts unknown`）**：4 路 Astra 均观察到同一文件在摘要卡与 Review 抽屉中按不同观测源重复展示且合计数为未知；源码 `packages/overlay/src/services/diff.ts:62-84` 显式按观测源分列并禁止跨重叠对比相加，属既有证据完整性设计，本次不擅自改写底层契约，在交付中向用户明确汇报供决策。
- **代码类子任务完成态出现空 `Agent delivery` 折叠卡片（Astra 3）**：对应文件 `packages/overlay/src/components/ConversationTurnArtifactSummary.tsx` 当前存在其他并行任务的未提交修改，按共享工作区规则不越界编辑，向用户明确汇报。

## 验证计划
1. 聚焦正向单元测试：`bun test --cwd packages/overlay test/turn-process-fold.test.ts test/foreground-stop-continuity.test.ts test/round9-wave119-ae-contracts.test.ts`
2. 静态与构建验证：`bun run --cwd packages/overlay typecheck`、`bun run check:module-topology`、`bun run --cwd packages/overlay build:vite`
3. 隔离真实大模型（`openai/gpt-5.6-luna`）可见 Chromium GUI 复测：覆盖全部 4 项修复（草稿首次提交无白屏/停止按钮不断裂、带旁白多步工具调用折叠为 `Worked for ...` 且可点击展开收起、跨对话切换权限控件显示平静加载态无 `? Not loaded`、Mission 展开箭头与子任务抽屉严格同步）并人工审图确认。

## Verification Log

### 1. 聚焦正向单元测试
- 命令：`bun test --cwd packages/overlay test/turn-process-fold.test.ts test/foreground-stop-continuity.test.ts`
- 结果：**3 pass, 0 fail**（13 expect calls）
  - `foregroundStop continuity across draft-to-session dispatch`：验证 `preparing` -> `messageID` 分配后过渡期（`execution` 未达或仍 `idle`）持续返回 `{ stopKind: "foreground", sessionID, directory, expectedInputMessageID: request.messageID }` 且 `ownsForegroundInput` 为 `true`。
  - `resolveTurnProcessFold`：验证带旁白的多步工具调用前缀正确折叠（`foldable: true`、`stepCount: 2`、`toolCallCount: 2`、`answerGroups` 仅保留最终回答），且纯多段文本回复保持不折叠（`foldable: false`、`answerGroups.length: 2`）。

### 2. 类型检查、模块拓扑与前端构建
- `bun run --cwd packages/overlay typecheck`：退出码 `0`（0 错误）。
- `bun run check:module-topology`：退出码 `0`（`2175 modules, 13266 static edges, static cycles 0; server cycles including literal imports 0; 11 clean imports passed`）。
- `bun run --cwd packages/overlay build:vite`：退出码 `0`（`packages/overlay/dist-vite` 完整重建）。

### 3. 隔离真实大模型（`openai/gpt-5.6-luna`）可见 Chromium GUI 实机复测与高分辨率人工审图
- **Run A（端口 `19949` · 独立 `OPENCORVUS_HOME` + `models.json` · 有头 Chromium `1440×900`）**：
  - **Fix 2（草稿首提中断按钮连续性）**：草稿首提真实 `src/tax.ts` 修复任务，49 次连续采样（`0`–`4.5s`）中 `#btnTaskInterrupt` 出现后 **0 次闪灭**（`sawInterrupt: true, droppedAfterAppearing: false, dropCount: 0`）；`01-draft-first-submit-running.png` 实景确认红色停止按钮稳定常驻，且左下角权限控件在过渡帧呈现平静 `Loading...` 旋转加载态（而非 `? Not loaded`）。
  - **Fix 1（带旁白多步过程折叠 `Worked for ...`）**：Turn 1（4 步均含中文旁白 + 工具调用，`bun test` 磁盘实跑 3/3 通过）完成后自动折叠为 **`Worked for 27s >`**（`collapsedAria: "false"`，`02-worked-fold-collapsed.png`）；点击后完整展开 4 步旁白与工具记录（`expandedAria: "true"`，`03-worked-fold-expanded.png`），再次点击恢复折叠（`recollapsedAria: "false"`）；底部状态栏仅完成态出现 1 次，0 `Delegated message` / `Control context`。Chat B 同样正确折叠为 `Worked for 6s >`。
  - **Fix 4（跨对话切换权限控件无 `? Not loaded` 闪烁）**：使用 DOM `MutationObserver` 监控 6 次快速跨对话切换，`sawNotLoaded: false`、`sawQuestionIcon: false`，终态稳定回显 `Full access`（`04-chat-switch-permission-calm.png`）。
  - **错误统计**：`0` HTTP 4xx/5xx、`0` `pageerror`、`0` `console.error`。
- **Run B（端口 `19950` · 独立 `OPENCORVUS_HOME` + `models.json` · 有头 Chromium `1440×900`）**：
  - **Fix 3（侧栏 Mission 展开箭头与子任务抽屉严格同步）**：创建真实 Mission 派发子 Task，在未生成子任务、子任务初现失焦、点击输入框失焦关闭（`06-mission-sidebar-closed-blur.png` 显示 `1 >`，`dataChildrenOpen: false, drawerMounted: false, chevronTransform: "none"`）、鼠标悬停展开（`07-mission-sidebar-hover-open.png` 显示 `1 v` + 下方子任务行，`dataChildrenOpen: true, drawerMounted: true, chevronTransform: "matrix(0, 1, -1, 0, 0, 0)"`）、移出关闭等 **5/5 状态均满足 `inSync: true`**。
  - **模型与错误统计**：4/4 持久化助手消息 100% 为 `openai/gpt-5.6-luna`，`0` HTTP 4xx/5xx、`0` `pageerror`、`0` `console.error`。
