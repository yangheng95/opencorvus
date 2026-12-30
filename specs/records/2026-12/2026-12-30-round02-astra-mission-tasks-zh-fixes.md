# Round 2 / 10 · Astra 实机深度审计（多子任务 Mission、Operator Steer、看板/子智能体与简体中文 150% 缩放）与根因修复方案

## Recall

### 用户原始要求
- `让astra持续做10轮修复`
- `用6.3ASTRA，不要用luna`（从 Round 2 复测及 Round 3–10 全流程锁定使用 `openai/gpt-6.3-astra`）

### Round 2 并行 Astra 实机基线
- **Astra 2A（端口 `19953` · `ledger-kit-app` · 4 轮实机 + 192 条持久化助手消息，0 HTTP 4xx/5xx，0 控制台/页面报错，磁盘 `bun test` 全通过）**：覆盖空白看板、创建 Mission 弹窗草稿与未保存离开守卫、真实双子任务并发派发与 `bun test` 交付、运行中子任务与子智能体面板、右栏各工具标签、看板/列表筛选、Mission 重命名/置顶/归档/恢复。
- **Astra 2B（端口 `19954` · `cn-text-utils` · 简体中文全量审计 + 18 条持久化助手消息，0 HTTP 4xx/5xx，0 控制台/页面报错，磁盘 `bun test` 全通过）**：覆盖 `简体中文` 切换、中文 Mission 派发与运行中子任务真实 Operator Steer（追加 `countWords` 与中英混合测试）、Mission 2 实时停止与归档恢复、深色主题 `1280×800 @ 125%/150%` 缩放与无障碍对比度审计。

### 本轮零冲突单源根因修复清单（10 项）
1. **R2-10（P0 · 真实 Codex CLI `models_cache.json` 中的 `gpt-6.3-astra` 被静默丢弃无法投影）**：
   - 根因：`packages/opencorvus/src/provider/discovery/static.ts` 中 `CodexCacheRow` 强制要求真实 Codex CLI 缓存从未输出的 `release_date`、`max_output_tokens`、`output_modalities`、`tool_call`、`temperature`，导致 `~/.codex/models_cache.json` 中的 `gpt-6.3-astra`/`gpt-6.2-astra` 等全部被静默过滤。
   - 修复：保留 Codex 核心实测必填字段（`slug`、`display_name`、`context_window`、`input_modalities`、`supported_reasoning_levels`），对缺失的非 Codex 扩展字段按观测值安全推导（同时保持不完整行拒收与 `wave31` 契约 100% 兼容）。
2. **R2-01（P0 · 父 Mission 验收审计看不到用户直接发给子 Task 的 Operator Steer，反派修复波次删除用户功能）**：
   - 根因：`packages/opencorvus/src/tool/panel/views.ts` (`panelTaskSummaryRow`) 仅暴露不透明 `latestIngressID`，未向 Mission Agent 展示通过 `POST /task/:id/message` 直接持久化到子 Task 根会话的 `kind: "operator"` 追问/转向消息，导致 Mission Agent 误判为“未请求功能”并派发 `Mission acceptance repair` 删除用户代码。
   - 修复：在 `packages/opencorvus/src/engine/task-observation.ts` 新增单源只读查询 `listTaskDirectOperatorFollowUps(taskID)`，从 `engine_task_root_ingress` (`source='message'`) 联结 `message` (`extra.task_root_message.kind='operator'`) 与非合成 `part` 文本提取操作员直接指令；在 `PanelQueryTaskSummaryRow` (`task-query.ts`) 与 `panelTaskSummaryRow` (`views.ts`) 输出有界 `operatorFollowUps`（含 `messageID`/`sessionID`/`timeCreated`/`text`，无追问时省略零开销），并在 `panel/capability.ts` 明确说明其代表用户直接追加的授权范围。
2. **R2-02（P1 · `panel_query_task` 同时传 `taskIDs` 与 `limit` 时硬抛错导致连续 22 次工具失败与 4 分钟卡顿）**：
   - 根因：`packages/opencorvus/src/tool/panel/queries.ts:439` 对 `params.taskIDs && (params.cursor || params.limit)` 一律抛出 `"Mission pagination applies only when listing Tasks."`，而扁平 schema 中模型经常附带 `limit: 50`，进而破坏观察锚点并级联引发十余次 `read_task_message` 失败。
   - 修复：仅对真正互斥的 `params.taskIDs && params.cursor` 抛错，当显式传入 `taskIDs` 且未传 `cursor` 时优雅忽略冗余 `limit`，并同步收紧 `capability.ts` 参数说明。
3. **R2-03（P1 · 子 Task 运行期间无法从 Mission 详情输入框或侧栏 `...` 菜单停止 Mission）**：
   - 根因：`selection-state.tsx:574` 仅检查 `execution.interruptible`（父会话自身活动态），`work-ledger/row-actions.ts:42` 额外被 `!missionHasVisibleStoppableTask(current)` 屏蔽，而后端 `POST /mission/:missionID/abort` (`closeMissionExecution`) 本就完整支持连同运行中子任务一并中止。
   - 修复：两处统一按 `interruptible || taskStats.running > 0` 开放 Mission 停止入口。
4. **R2-04（P1 · 侧栏 Mission 悬停锁存缺陷：首个子任务尚未生成时移入鼠标后抽屉永不展开）**：
   - 根因：`packages/overlay/src/components/work-ledger/rows.tsx:245` 在 `onPointerEnter` 写入 `hasMissionTasks()`，导致 0 子任务时悬停锁死为 `false`。
   - 修复：改为 `onPointerEnter={() => setPointerWithinMission(true)}`（由 `showChildren()` 单源守卫 `hasMissionTasks()`）。
5. **R2-05（P1 · 深色 150% `1280×800` 下右栏单成员子智能体头部文字重叠不可读）**：
   - 根因：`inspector.04-collaboration.css` 中 `.subagent-conversation-panel__single-header`/`__single-name` 缺少 `overflow: hidden` 截断，且 `conversation.08-subagent-progress.css` `.subagent-session-identity` 的 `max-width: calc(280px * var(--ui-scale))` 在 150% 下扩至 420px 压盖右侧时长与状态标签。
   - 修复：收紧 `.subagent-conversation-panel__single-header`/`__single-name` 弹性截断、将 `.subagent-session-identity` 上限改为 `min(100%, calc(280px * var(--ui-scale)))` 并锁定 `.subagent-conversation-panel__selector-meta` 不收缩不换行。
6. **R2-06（P1 · 右栏标签页仅开 2 个即严重截断并出现两个同名 `Deliver...` 碰撞）**：
   - 根因：`packages/overlay/src/styles/tokens/design-language.css` 中 `--ui-right-dock-tab-min-width: 80px` 与 `--ui-right-dock-tab-preferred-width: 160px` 在扣除图标与关闭钮内边距后仅剩 ~56px 文本宽度。
   - 修复：提高 `--ui-right-dock-tab-min-width` 至 `calc(128px * var(--ui-scale))`、`--ui-right-dock-tab-preferred-width` 至 `calc(200px * var(--ui-scale))`，确保 `Delivery slices` 与 `Deliverables` / `Requirements` 清晰区分且溢出优雅退入 `... N`。
7. **R2-07（P2 · 看板列表视图 `已停止` 徽章被拉宽至 1000px 整行，看板模式闲置子任务 `>` 箭头落入孤立空行）**：
   - 根因：`mission-board.01-board.css` 列表模式 `.mission-board-card__attention` 位于 CSS Grid 内缺少 `justify-self: start`；看板模式 `.mission-board-card__task.oc-button` 无条件 `flex-direction: column` 导致无状态徽章时 `>` 单独换行。
   - 修复：列表模式 `.mission-board-card__attention` 增加 `justify-self: start`；`mission-card.tsx` 标记 `data-has-meta` 仅在存在后缀/状态徽章时切换纵排，闲置子任务保持单行紧凑对齐。
8. **R2-08（P2 · 创建 Mission 弹窗专家团列表 100% 缩放下底部 `安装更多专家团` 按钮被腰斩）**：
   - 根因：`mission-board.02-drafts-create.css` 中 `.mission-create-form__expert-squad-list` 的 `max-height: calc(240px * var(--ui-scale))` 刚好卡在底部按钮中线且无细滚动条提示。
   - 修复：提升至 `calc(288px * var(--ui-scale))` 并显式启用 `scrollbar-width: thin; scrollbar-color: var(--scrollbar-thumb) transparent;`。
9. **R2-09（P2 · 右栏 `交付物` 标签页在空态和已加载 7 项时均常驻误导性蓝点 `•`）**：
   - 根因：`packages/overlay/src/components/ProjectDeliveries.tsx:116-119` 只要 `receipts.length > 0` 就恒返回 `undefined`。
   - 修复：记录当前权威下已完成加载的 receipt 交付数量信号，加载前显示加载指示点、加载完成后精确返回真实数量（0 项清除蓝点，7 项显示 `7`）。

### 明确顺延项（共享工作区脏文件或深层架构决策）
- `packages/overlay/src/i18n/en-US.json`、`zh-CN.json`（`归档此多步任务。` 句号、`2 / 2 tasks idle` 文案等）：当前被并行任务修改中，不越界编辑。
- Mission 完成后发送只读追问导致结果回退至 `Review`（`packages/opencorvus/src/mission/board.ts:153`）、`Mission acceptance repair` 原始协议文本美化、150% `1280×800` 侧栏 RailNoticeTray 挤压项目列表：涉及核心终端权威契约或并行热点区域，纳入后续专项轮次审慎推进。

## Verification Log

### 1. 聚焦正向单元测试
- `bun test --cwd packages/opencorvus test/round02-mission-panel-query-contracts.test.ts`：**2 pass, 0 fail**
  - `R2-01 & R2-02`：验证 `listTaskDirectOperatorFollowUps` 与 `panelQueryTaskRow` 正确投影直接发往子 Task 的 `operator` 追问消息，验证 `handleQueries({ action: "query_task", taskIDs, limit: 50 })` 不再报错并完整返回 `operatorFollowUps`，同时保留 `{ taskIDs, cursor }` 分页互斥错误契约。
  - `R2-10`：验证 `loadCodexCachedModels` 无损投影真实 Codex CLI `models_cache.json` 中的 `gpt-6.3-astra` 词条。
- `bun test --cwd packages/opencorvus test/capability/tool-definition-budget.test.ts test/capability/panel-projected-explore-query.test.ts`：**5 pass, 0 fail**（81 expect calls，确认工具定义字节预算达标）。
- `bun test --cwd packages/opencorvus test/post-refactor-two-arm-fixes.test.ts`：**7 pass, 0 fail**；`wave31-provider-config-squad-skill-artifact.test.ts` 中两项 Codex 缓存契约测试全通过。

### 2. 类型检查、模块拓扑、文档索引与前端构建
- `bun run --cwd packages/overlay typecheck`：退出码 `0`。
- `bun run --cwd packages/opencorvus typecheck`：退出码 `0`。
- `bun run check:module-topology`：退出码 `0`（2176 modules，13279 static edges，0 静态/动态循环）。
- `bun run --cwd packages/overlay build:vite`：退出码 `0`。

### 3. 隔离真实大模型（`openai/gpt-6.3-astra`）可见 Chromium GUI 实机复测与高分辨率审图
- **Run A（端口 `19950` · `r2-mission-kit` · 100% `openai/gpt-6.3-astra` · 有头 Chromium）**：
  - `R2-10`：首次完成真实 Codex 缓存投影 **`openai/gpt-6.3-astra`**，探测 `POST /global/providers/openai/test` 200 OK，全过程 **23/23** 持久化助手消息 100% 为 `openai/gpt-6.3-astra`。
  - `R2-08`：`01-create-mission-dialog.png` 确认创建 Mission 弹窗专家团列表显示清晰细滚动条、底部无腰斩。
  - `R2-04`：在首个子任务生成前将鼠标悬停于 Mission 行，子任务出现后抽屉自动展开（`r2_04_hoverLatchFixed.pass: true`）。
  - `R2-03`：`02-mission-stoppable-while-child-runs.png` 实景确认子任务运行期间，Mission 详情输入框红色停止按钮（`#btnTaskInterrupt`）与侧栏 `...` 菜单 `Stop this mission (confirmation required).` 同时可见可用。
  - `R2-01`：向运行中子任务发送 `countWords` 转向指令后，磁盘 `src/markdown.ts` 保留 `export function countWords` 且 `bun test` 退出码 `0`。
  - 0 HTTP 4xx/5xx、0 `pageerror`、0 `console.error`。
- **Run B（端口 `19950` · `r2-ui-kit` · `openai/gpt-6.3-astra` · 有头 Chromium）**：
  - `R2-07`：`06-list-stopped-pill.png` 实景确认列表视图 `Stopped` 徽章收敛为紧凑胶囊（`61 × 20 px`，彻底消除 1000px 整行拉伸）。
