# Round 14 实机深度审计与源码优化记录（Slices BA–BD）

> 日期：2026-12-27
> 状态：已完成（全部 6/6 项零碰撞活跃缺陷 `R14-02`、`R14-03`、`R14-04`、`R14-05`、`R14-07`、`R14-08` 与验收中顺带发现的切回“对话”视图 URL 同步缺口均已完成源码根治、聚焦单测与全仓静态/拓扑/死代码/构建门禁通过、双语可见浏览器 7 张终态截图逐张人工复核通过；源码提交 `aa5b318b1`；`R14-01` 已由并发构建取代，`R14-06` 因共享工作区 11 个并行脏路由文件阻断干净 OpenAPI/SDK 重生成已如实顺延）
> 审计来源：Astra（`gpt-6.3-astra`，`xhigh`，对源码仓库严格只读，隔离端口 `17888`，真实 DeepSeek V4.1 Flash 推理，254 张原分辨率可见浏览器截图，1,456 条机器事件日志，端口 `17888` 零监听残留）
> 关联前序记录：[Round 13 实机审计与源码优化记录](2026-12-27-real-machine-audit-round13-remediation.md)

## Recall

### 1. 用户原始要求
- 继续指挥 Astra 实机测试 OpenCorvus Harness 中的破碎感、矛盾感与历史债，并根据调查与裁决直接对源码进行根治优化。

### 2. 验收指标与硬约束
- 遵循仓库根 `AGENTS.md`：
  - 先复核原始证据截图、源码根因与共享工作区零碰撞边界，落盘方案后再实施源码改动。
  - 修复真实根因、坚持单一事实来源（Single Source of Truth），禁止 fallback（后备路径）、旧协议兼容层、影子状态、显式 `any` 或 TypeScript（TS）抑制注释。
  - 覆盖共享机制横向审计：
    - `R14-02`（跨窗口 Git 写操作后开放编辑器陈旧）横向覆盖全部改写工作树的 Git 写入口（`stashPush`、`stashApply`/`pop`、`discardFiles`）；
    - `R14-03`（检查点分叉后停留在父会话）复用现有普通分叉选区归属与导航契约（`forkCompletion` + `selectConversationWithUILifecycle`）；
    - `R14-04`（命令面板缺少一级导航 `Missions` / `Chats`）横向对照左侧边栏全部一级导航项（`对话 / Chats`、`多步任务 / Missions`、`产物空间 / Space`、`定时 / Scheduled`、`专家团 / Expert Squads`、`自进化 / Evolution`、`设置 / Settings`），确保精确标签匹配优先于元信息子串命中；
    - `R14-05`（关于页快捷键列表过度宣称 `Esc` 关闭面板）对照 `app/shortcuts.ts` 全部真实绑定，补齐右侧停靠栏真实开关快捷键并修正 `Esc` 说明；
    - `R14-07`（产物空间刷新静默丢弃搜索词）纳入统一 URL（Uniform Resource Locator，统一资源定位符）定位契约 `workspace-location.ts` 并保持刷新与直达链接对称；
    - `R14-08`（自进化面板未配置评估模型时仍宣称无需配置并仅提供无前置提示的检查按钮）在状态卡与引导文案中基于真实配置模型状态如实揭示前置条件并提供直达模型设置入口。
  - 非 UI（User Interface，用户界面）纯逻辑修复配备聚焦的正向契约单元测试，禁止新增、修改或运行任何 UI/DOM（Document Object Model，文档对象模型）自动化测试。
  - UI 验收须启动隔离服务端，以 Node.js Playwright 打开可见有头 Chromium（`headless: false`）覆盖中文浅色（`1440×900`）与英文深色（`1280×720`），人工逐张核查全部终态截图。
  - 严格遵守共享工作区安全：不触碰并行未提交文件；多方共改的 `en-US.json`、`zh-CN.json`、`specs/README.md`、`specs/records/2026-12/README.md` 在提交时基于 `HEAD` 精确增量暂存；禁用 `--no-verify`、`git reset`、`git clean`、`git rebase` 与 `git push --force`。

### 3. 已读资料与实机审计证据
- Astra Round 14 完整审计报告（覆盖 Slices BA–BD：命令面板与快速打开、侧边对话与检查点/工作树分叉、右侧停靠栏双分屏与 Git/Explorer 深度操作、产物空间/专家团/自进化与设置全表面，254 张原分辨率 PNG 截图，1,456 条事件日志，端口 `17888` 零残留）。
- 已逐张人工复核全部 7 项活跃缺陷原图：`bc-stash-still-stale.png`（`R14-02`）、`bb-rewound-en.png`（`R14-03`）、`ba-missions-wrong.png`（`R14-04`）、`bd-keys-open.png`（`R14-05`）、`bc-history-long.png`（`R14-06`）、`bd-space-miss-after.png`（`R14-07`）、`bd-evolution-zh.png`（`R14-08`）。
- 已读取源码：
  - `packages/opencorvus/src/project/vcs.ts`、`vcs-status.ts`、`vcs-diff.ts`、`server/routes/work-ledger.ts`、`server/routes/vcs.ts`、`tool/publish-file-changes.ts`
  - `packages/overlay/src/components/ChatBubble.tsx`、`services/rewind.ts`、`services/session-fork.ts`、`app/overlay-state.tsx`、`app/work-ledger-actions.ts`
  - `packages/overlay/src/components/CommandPalette.commands.ts`、`CommandPalette.tsx`、`command-palette-grouping.ts`、`App.tsx`、`app/OverlayRoot.tsx`、`components/work-ledger/views.tsx`
  - `packages/overlay/src/components/ConfigPanels.tsx`、`app/shortcuts.ts`
  - `packages/overlay/src/components/ArtifactSpace.gallery.ts`、`services/workspace-location.ts`、`services/artifact-space.ts`、`app/navigation.ts`
  - `packages/overlay/src/components/settings/rsi-genome/StatusCard.tsx`、`EvolutionFeed.tsx`、`controller.ts`、`state.ts`、`components/settings/rsi-presentation.ts`、`components/gateway-messages.tsx`、`store/app.ts`、`packages/opencorvus/src/rsi/publication-authority.ts`、`publication-commands.ts`

### 4. 横向审计与共享工作区零碰撞核验
- **R14-01（P0 · 已失效）**：初始陈旧 bundle 中 `hasOverflowBelow` 未定义，已由并发构建取代；当前 `conversation/controller.ts:110,616,680` 已声明并返回该信号，重跑最新构建确认无此故障。
- **R14-02（P2 · 零碰撞）**：`work-ledger.ts:505-519` 已订阅 `FileWatcher.Event.Updated` 并向全部打开窗口推送 `work-ledger.file-changed` → `requestOpenFileDiskCheck(event)`。但 `packages/opencorvus/src/project/vcs.ts` 中所有直接改写工作树的写操作（`stashPush`、`stashApply`/`pop`、`discardFiles`）均未发布该事件，导致前台已打开且干净的编辑器在无窗口切换焦点边沿时持续显示旧内容。在 `vcs.ts`（工作区 `clean`，且同包 `vcs-status.ts` 已依赖 `Bus` 与 `FileWatcher`，零新增拓扑边）统一补发受影响路径的 `FileWatcher.Event.Updated` 即可跨窗口即时收敛，且不触碰并行脏文件 `server/routes/work-ledger.ts`。
- **R14-03（P2 · 零碰撞）**：`ChatBubble.tsx:519` 调用 `requestSessionTurnRewind` 后直接丢弃返回的 `applied.forkedSession`。复用 `listenTurnFork` 相同的零循环事件总线模式：新增 `notifySessionRewindForked` / `listenSessionRewindForked`（或于 `services/rewind.ts` 发出、由 `app/overlay-state.tsx` 交由 `work-ledger-actions.ts` 的 `openForkedConversationIfStillSelected` 处理），在用户未主动切走时自动刷新列表并打开新建子会话且恢复输入框焦点。
- **R14-04（P2 · 零碰撞）**：`CommandPalette.commands.ts` 注册了 `Space`、`Scheduled`、`Expert Squads`、`Evolution`、`Settings`，唯独缺少与侧边栏对齐的 `Chats`（`对话`）与 `Missions`（`多步任务`）导航命令；因此输入 `Missions` 只能落入元信息命中 `Archive` 与 `General`（`Permissions` 子串），输入 `Chats` 无匹配。将 `onOpenConversations` 与 `onOpenMissionBoard` 经 `OverlayRoot.tsx` → `App.tsx` → `CommandPalette.commands.ts` 接入后，`commandPaletteMatchTier`（精确标签 `tier 0`）即自然将 `Missions` / `多步任务` 与 `Chats` / `对话` 排在首位。
- **R14-05（P3 · 零碰撞）**：`app/shortcuts.ts:56-65,143-162` 中 `Ctrl+Alt+B` 切换右侧停靠栏显隐，`Ctrl+Alt+M` 展开/还原面板，而 `Esc` 仅用于关闭弹窗/设置页及退出展开态。修正 `about.shortcut_close` 双语文案为精确语义，并在 `ConfigPanels.tsx` 补列 `Ctrl+Alt+B`（切换右侧面板）与 `Ctrl+Alt+M`（展开/还原面板）以与真实绑定完全一致。
- **R14-06（P3 · 如实顺延）**：`GitCommitReview`（`GitDrawers.tsx:337-373`）消费 `/vcs/review` 仅返回统计汇总 `{ head, base, files, additions, deletions }`；扩展为返回逐文件列表与差异补丁需变更 `Vcs.ReviewComparison` OpenAPI 契约并重新生成 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/*` 与 `docs/api.md`。当前共享工作区存在 11 个并行未提交路由文件（含 `server/routes/vcs.ts` 正在进行的 `Vcs.StageInput` / `409` 改造），此时重生成 OpenAPI 契约会混入他人未提交路由改动并破坏干净快照 `pre-push` 门禁。按 `AGENTS.md` 如实顺延并在本记录中明确标注阻塞原因与后续动作。
- **R14-07（P3 · 零碰撞）**：`workspace-location.ts`、`services/artifact-space.ts`、`app/navigation.ts` 与 `components/ArtifactSpace.gallery.ts` 均 `clean`。为 `SpaceWorkspaceLocation` 与 `ArtifactSpaceNavigationIntent` 补齐可选 `search` 字段并映射至 URL 参数 `q`，同步写入与重载恢复即可彻底消除刷新后搜索范围静默放宽的破碎感。
- **R14-08（P3 · 零碰撞）**：`rsi/publication-authority.ts:71` 严格要求对应作用域配置了 `config.model`（`!config.model` 即以 `model_not_configured` 拒批）。在 `rsi-presentation.ts` 新增纯函数 `isRsiEvaluationModelMissing`，当配置已加载且未配置默认模型时，于 `StatusCard.tsx` 直接展示前置提示与“前往模型设置”（`openConfigDialog("providers")`）按钮，同时将 `rsi.guide.work` 双语文案收敛为准确界定被动积累无需配置、发起检查/进化使用已配置默认模型。

## 缺陷裁决与本轮实施范围

| 编号 | 优先级 | 类别 | 问题摘要 | 本轮处置与零碰撞文件边界 |
|---|---|---|---|---|
| **R14-01** | P0 | 运行故障（BA） | 旧构建启动报 `hasOverflowBelow is not defined` | 已由并发构建修复，最新 `dist-vite` 复核无复发 |
| **R14-02** | **P2** | 矛盾感（BC） | 另一窗口执行 Git Stash / Pop / Discard 后，前台干净编辑器仍显示旧内容 | **本轮根治**：`packages/opencorvus/src/project/vcs.ts` |
| **R14-03** | **P2** | 破碎感（BB） | 检查点分叉成功后仍停留在父会话 | **本轮根治**：`services/rewind.ts`、`components/ChatBubble.tsx`、`app/overlay-state.tsx`、`app/work-ledger-actions.ts` |
| **R14-04** | **P2** | 破碎感（BA） | 命令面板搜 `Missions` 打开 Archive、搜 `Chats` 无结果，且切回对话视图未还原 URL | **本轮根治**：`app/OverlayRoot.tsx`、`app/ledger-missions.ts`、`app/work-ledger-actions.ts`、`components/App.tsx`、`components/CommandPalette.commands.ts` |
| **R14-05** | P3 | 矛盾感（BD） | 关于页快捷键夸大 `Esc` 可关闭普通面板 | **本轮根治**：`components/ConfigPanels.tsx`、`i18n/en-US.json`、`i18n/zh-CN.json` |
| **R14-06** | P3 | 历史债（BC） | Commit History 仅显示文件与行数汇总，无文件列表/补丁 | **如实顺延**：需扩展 `/vcs/review` OpenAPI/SDK 契约，当前 11 个并行脏路由文件（含 `server/routes/vcs.ts`）阻塞干净生成；待路由树收敛后实施 |
| **R14-07** | P3 | 破碎感（BD） | 产物空间刷新静默丢弃搜索词 `q` 导致空搜索变成全部卡片 | **本轮根治**：`services/workspace-location.ts`、`services/artifact-space.ts`、`app/navigation.ts`、`components/ArtifactSpace.gallery.ts` |
| **R14-08** | P3 | 矛盾感（BD） | 自进化空态宣称“不需要手动配置”且点“立即检查”后才拒报缺模型 | **本轮根治**：`components/settings/rsi-presentation.ts`、`components/settings/rsi-genome/StatusCard.tsx`、`i18n/en-US.json`、`i18n/zh-CN.json` |

## 详细设计

### 1. R14-02：工作树改写型 Git 操作统一发布 `FileWatcher.Event.Updated`
- `packages/opencorvus/src/project/vcs.ts`：
  - 新增导出纯辅助 `collectVcsFileUpdates` 与私有 `publishVcsWorktreeFileUpdates(cwd, updates)`，通过 `Bus.publishAfterCommit(FileWatcher.Event.Updated, { file: path.resolve(cwd, relPath), event })` 发布真实工作树变更（无 `hostEditOccurrenceID`，直接沿现有 `work-ledger.ts:505-519` SSE 通路广播 `work-ledger.file-changed` 至全部连接窗口）。
  - 覆盖全部 3 个工作树写入口：
    1. `discardFiles`：在 `finally` 中针对已完成恢复/删除的 `completedUpdates` 发布（被删未跟踪文件为 `"unlink"`，其余恢复文件为 `"change"`）；
    2. `stashPush`：在 `git stash push` 成功后，基于 `selected` 状态行发布（未跟踪文件或仅暂存新增文件为 `"unlink"`，其余为 `"change"`）；
    3. `stashWrite("apply" | "pop")`：先通过 `git diff-tree --no-commit-id --name-status -r -z <oid>^1 <oid>` 与可选 `<oid>^3`（未跟踪文件树）及应用前后 `statusRows()` 收集受影响路径，应用完成后统一发布 `"add"` / `"change"` / `"unlink"`。

### 2. R14-03：检查点分叉后按选区归属自动切换至新子会话
- `packages/overlay/src/services/rewind.ts`：
  - 新增 `SessionRewindForkNavigation` 事件契约与 `requestSessionRewindForkOpen` / `listenSessionRewindForkOpen`（对齐 `services/session-fork.ts` 零循环解耦模式）。
  - 在 `requestSessionTurnRewind` 中，当 `applySessionRewind` 返回 `forkedSession` 且 authority 仍有效时，返回结果中保留 `forkedSession`。
- `packages/overlay/src/components/ChatBubble.tsx`：在 `onRewindTurn` 触发前捕获当前 `turnRewindTarget`，在 `requestSessionTurnRewind` 返回 `applied?.forkedSession` 后调用 `requestSessionRewindForkOpen({ parentSessionID, forkedSession: applied.forkedSession })`。
- `packages/overlay/src/app/work-ledger-actions.ts` & `app/overlay-state.tsx`：
  - 抽出共用 `focusForkedConversationAfterSelect` 并新增 `openRewoundForkConversation(request, experience)`，由 `overlay-state.tsx` 注册 `listenSessionRewindForkOpen` 监听，确保刷新侧边栏并在用户未切走时立即打开新建子会话与恢复输入框焦点。

### 3. R14-04：命令面板补齐 `Missions` / `Chats` 一级导航并统一还原对话视图 URL
- `packages/overlay/src/app/ledger-missions.ts` & `app/work-ledger-actions.ts`：新增 `openConversationsSurface()`，在切回 `conversation` 主视图时同步经 `initialSelectionWorkspaceLocation` + `replaceWorkspaceLocation` 将浏览器 URL 从 `?surface=mission-board` / `?surface=space` 还原回当前活跃会话或启动器位置（侧边栏与命令面板共用单一事实来源）。
- `packages/overlay/src/app/OverlayRoot.tsx` & `components/App.tsx`：向 `CommandPalette` 传递 `onOpenConversations`（调用 `openConversationsSurface()`）与 `onOpenMissionBoard`（复用侧边栏同一回调）。
- `packages/overlay/src/components/CommandPalette.commands.ts`：新增 `workspace:conversations`（标签 `work_ledger.home`，中英文关键词含 `chats conversations home 对话 聊天 首页`）与 `workspace:mission-board`（标签 `mission_board.navigation`，中英文关键词含 `missions mission board tasks 多步任务 任务看板 看板`），借助既有 `commandPaletteMatchTier` 精确标签 `tier 0` 排序保证精确匹配始终排在第一项。

### 4. R14-05：关于页快捷键与 `app/shortcuts.ts` 真实绑定对齐
- `packages/overlay/src/i18n/en-US.json` & `zh-CN.json`：
  - 更新 `about.shortcut_close` 为 `"Close dialog / Exit expanded view"` / `"关闭弹窗 / 退出展开视图"`；
  - 新增 `about.shortcut_toggle_dock`（`"Toggle side panel"` / `"显示 / 隐藏右侧面板"`）与 `about.shortcut_expand_dock`（`"Expand / Restore side panel"` / `"展开 / 还原右侧面板"`）。
- `packages/overlay/src/components/ConfigPanels.tsx`：在 `about-shortcuts` 列表中对应展示 `Ctrl+Alt+B` 与 `Ctrl+Alt+M`，与 `app/shortcuts.ts` 完全一致。

### 5. R14-07：产物空间搜索词 `q` 纳入 URL 状态持久化
- `packages/overlay/src/services/workspace-location.ts`：在 `SpaceWorkspaceLocation` 与 `LOCATION_PARAMS` 中新增可选 `search?: string`（URL 查询参数 `q`），严格校验仅允许在 `surface=space` 中出现且非空。
- `packages/overlay/src/services/artifact-space.ts` & `app/navigation.ts`：`ArtifactSpaceNavigationIntent` 与 `restoreClientLocation` 透传 `search`。
- `packages/overlay/src/components/ArtifactSpace.gallery.ts`：应用 `pendingArtifactSpaceIntent` 时同步设置 `searchInput` 与 `debouncedSearch`；URL 同步 effect 直接携带 `searchInput().trim()`，避免 180ms 防抖窗口内立即刷新丢失搜索词。

### 6. R14-08：自进化前置模型条件显式化与引导文案收敛
- `packages/overlay/src/components/settings/rsi-presentation.ts`：新增纯函数 `isRsiEvaluationModelMissing({ configLoaded, configuredModel })`。
- `packages/overlay/src/components/settings/rsi-genome/StatusCard.tsx`：当 `primaryAction` 为 `"check"` 或 `"evolve"` 且 `isRsiEvaluationModelMissing` 为真时，在状态卡内直接展示前置提示（`data-ui="rsi-model-prerequisite"`）与直达按钮 `t("rsi.chat.model_settings")`（点击调用 `openConfigDialog("providers")`）。
- `packages/overlay/src/i18n/en-US.json` & `zh-CN.json`：收敛 `rsi.guide.work` 文案准确界定被动积累与主动检查的模型前提，并对称新增 `rsi.status.model_required_hint`。

## 验证结果与验收台账

### 单元测试与静态门禁（全部通过，Exit 0）
- 后端聚焦正向单测：`bun --cwd packages/opencorvus test test/project/vcs-worktree-events.test.ts` — **2/2 PASS**（6 断言，真实临时 Git 仓库实测 `stashPush`、`stashApply(pop)`、`discard` 精确触发 `FileWatcher.Event.Updated`）。
- 前端聚焦正向单测：`bun --cwd packages/overlay test test/round14-coherence.test.ts test/round13-coherence.test.ts` — **10/10 PASS**（Round 14 新增 4 项测试 / 14 断言，Round 13 回归 6 项测试 / 30 断言）。
- 类型、词条、拓扑、死代码与构建门禁：`packages/overlay` `typecheck`（0 错误）、`check:i18n`（`2 locales, 5987 top-level keys`）、`check:css-tokens`（通过）、`check:module-topology`（`0/0` 循环）、`check:package-topology`（`0` 循环）、`check:dead-code`（Knip `0` 死代码）、`packages/overlay build`（含 `check:renderer-surface`，产物 `main-D6TsbAOG.js`）、`check:architecture-index`（通过）。

### 真实可见 GUI 验收台账（已完成，7/7 通过，0 页面错误，0 端口残留）
- 隔离端口：`17889`（独立 `round14-verify-home`），Node.js Playwright 1.65.2 启动可见有头 Chromium（`headless: false`），覆盖 `zh-CN` 浅色（`1440×900`）与 `en-US` 深色（`1280×720`，背景 `rgb(12, 12, 13)`），`pageErrors: []`，端口 `17889` 为 `0` 监听残留；全部 7 张高分辨率截图已逐张人工视觉复核确认。

| 验收项 | 状态 | 实机证据与说明 |
|---|---|---|
| R14-02 双窗口 Git Stash / Pop 后前台干净编辑器实时刷新与磁盘一致 | **已通过** | `01-r14-02-stash-auto-refreshes-other-window-en-dark.png`：英文深色窗口前台打开 `src/ledger.ts`（第 1 行 `// R14-02-STASH-MARKER`、`No unsaved changes`），中文窗口执行保存储藏后，英文窗口无需切标签或点击即自动刷新回 `// BC-TOP: settled entries`；中文窗口弹出储藏后英文窗口立即自动刷新回 `// R14-02-STASH-MARKER` |
| R14-03 检查点分叉确认后自动切换至新建子会话且 URL/标题同步更新 | **已通过** | `02-r14-03-checkpoint-fork-opens-child-zh-light.png`：在 `BA-ALPHA-TURN` 第 1 轮确认“从此检查点创建分支”后，未做任何手动点击即自动切换至新子会话 `BA-ALPHA-TURN（分支 #5）`（`ses_-zUL0EyZkzzgnorzfmvS`），URL 同步更新且第 2 轮 `BB-TURN2-OK` 已不存在于活跃对话流 |
| R14-04 命令面板输入 `Missions` / `多步任务` / `Chats` / `对话` 首项准确命中并打开对应视图 | **已通过** | `03-r14-04-cmdk-missions-zh-light.png`（中文浅色 `1440×900`）与 `04-r14-04-cmdk-missions-en-dark.png`（英文深色 `1280×720`）：输入 `多步任务` / `Missions` 首项均为多步任务看板且回车进入 `?surface=mission-board`；输入 `对话` / `Chats` 首项均为对话视图且回车后 URL 同步退出 `mission-board` |
| R14-05 关于页快捷键准确区分 `Ctrl+Alt+B` / `Ctrl+Alt+M` 与 `Esc` 作用域 | **已通过** | `05-r14-05-about-shortcuts-en-dark.png`：设置 → About → Keyboard Shortcuts 清晰展示 `Toggle side panel — Ctrl+Alt+B`、`Expand / Restore side panel — Ctrl+Alt+M`、`Close dialog / Exit expanded view — Esc`，已移除夸大的 `Close Panel / Dialog` |
| R14-07 产物空间输入搜索词（含命中与零结果）刷新后保留 `q` 参数与过滤范围 | **已通过** | `06-r14-07-space-search-survives-reload-zh-light.png`：输入 `zz-no-card-14` 后 URL 同步为 `?surface=space&q=zz-no-card-14`，整页刷新后 URL、搜索框值与 0 卡片空态完全保留，不再静默放宽为全部产物 |
| R14-08 未配置默认模型时自进化面板直接显示前置模型提示与“前往模型设置”按钮 | **已通过** | `07-r14-08-evolution-model-prereq-zh-light.png`：在 `repo-ba` 未配置默认模型时打开右侧自进化面板，直接展示“发起进化检查前，请先为此作用域配置默认模型。”与“前往模型设置”按钮，且引导文案已收敛区分被动积累与主动检查的模型前提 |
