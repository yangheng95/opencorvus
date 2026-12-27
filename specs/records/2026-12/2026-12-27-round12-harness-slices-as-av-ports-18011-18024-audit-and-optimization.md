# OpenCorvus Harness 第十二轮 Astra 实机深度审计（Slices AS–AV，端口 18011–18024，23 项确证缺陷 / 17 项零冲突根治）与源码优化方案

> 日期：2026-12-27  
> 执行模型：主控 Agent + 本地 Astra（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`，4 路隔离实机只读审计）  
> 目标：继续暴露并根治 OpenCorvus Harness 中持续目标计费预算边界、验收契约校验、CLI 参数/无头交互、工作区记忆截断、任务浏览器归属、交互产物窄栏可读性与焦点收敛问题。

## Recall（用户原始要求、约束、已读资料与基线）

- **用户原始要求**：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **硬约束（依据 `AGENTS.md`）**：
  1. 先读取相关源码、现有测试与 `specs/` 基线并落盘本方案至 `specs/records/2026-12/`，再修改源码。
  2. 只修真实根因，维持单一事实来源，禁止 fallback、旧协议兼容层、影子状态或仅遮蔽症状的补丁。
  3. 严格保护共享工作区并行会话未提交改动：不修改当前脏文件（如 `packages/overlay/src/components/workspace-search-model.tsx`、`packages/overlay/src/components/LogViewer.tsx`、`packages/overlay/src/components/BrowserDockLive.tsx`、`packages/overlay/src/i18n/*.json`、`packages/opencorvus/src/cli/run-options.ts`、`packages/opencorvus/src/cli/cmd/config.ts` 等）。
  4. 非 UI 改动补齐聚焦正向契约测试（禁止负向断言）；禁止新增、修改或运行任何 UI 自动化测试；UI 改动必须通过 Node.js Playwright 启动可见 Chromium（`headless: false`）访问 `http://127.0.0.1:<port>/ui`（不单独启动 Vite）并逐张人工目视复核截图。
  5. 精确路径提交并同步 `specs/README.md` 与 `specs/records/2026-12/README.md`，拉取合并 `origin/main` 后经完整 `.husky/pre-push` 推送（禁用 `--no-verify`）。
- **4 路隔离 Astra 实机审计汇总（零仓库写入，端口 `18011`–`18014` / `18021`–`18024`）**：
  - **Slice AS**（`18011`/`18021`，608 次 HTTP、3,299 条 SSE、547 次流式模型请求、245 次 SQLite、3 次冷重启，双端口退出清零）：**4 项确证缺陷（2 P1 · 2 P2）**。报告：`scratch/r12/slice-as/Slice-AS-Audit.md`。
  - **Slice AT**（`18012`/`18022`，291 次 HTTP、82 次 CLI、267 次流式模型请求、1,092 条 SSE、41 次 SQLite、1 次冷重启，自有进程全清零）：**6 项确证缺陷（1 P1 · 3 P2 · 2 P3）**。报告：`scratch/r12/slice-at/Slice-AT-Audit.md`。
  - **Slice AU**（`18013`/`18023`，可见 Chromium，327 对全屏 PNG+DOM JSON，8/8 双语×明暗×视口组合，0 `pageerror`，双端口清零）：**6 项确证缺陷（1 P1 · 2 P2 · 3 P3）**；主控已目视复核 3 张代表缺陷截图。报告：`scratch/r12/slice-au/Slice-AU-Audit.md`。
  - **Slice AV**（`18014`/`18024`，可见 Chromium，910 对全屏 PNG+DOM JSON，8/8 桌面组合、13 设置页、12 渠道表单、11 类交互产物画廊，0 `pageerror`，双端口清零）：**7 项确证缺陷（1 P1 · 3 P2 · 3 P3）**；主控已目视复核 4 张代表缺陷截图。报告：`scratch/r12/slice-av/Slice-AV-Audit.md`。
- **合计**：**23 项实机确证缺陷（5 P1 · 10 P2 · 8 P3）**；本轮实施 **17 项零冲突源码根因修复（3 P1 · 7 P2 · 7 P3）**，其余 6 项因并行脏文件或架构沙箱边界诚实记录延后。

---

## 分波次根因分析与实施计划

### Wave 133 — 后端、计费归一化、验收契约、记忆注入与 CLI 零冲突根治（8 项：2 P1 · 4 P2 · 2 P3）

1. **`AS-02`（P1）& `AS-03`（P2，计费与持续目标预算绕过/虚增）— `packages/opencorvus/src/session/usage-cost.ts`**
   - 根因：`getUsage` 仅校验 `Number.isFinite(v) && v >= 0`，放行小数 `cached_tokens`（如 `2.5`），导致 `UsageLedger.record` 的安全整数校验抛出 `RangeError` 并丢失账本行，使 Chat/Task/Mission 的持续目标 `tokenBudget` 全部读到 `0` 而失效；同时当 `cached_tokens` 或 `reasoning_tokens` 越界或为负时，仅独立钳制差值却保留非法细分并求和计算正费用，虚增 `total`（`120` 变为 `320` 或 `155`）提前中止持续目标。
   - 修复：在 `getUsage` 中按输入/输出两翼分别强制安全非负整数与分区守恒校验（`inputBreakdownValid`、`outputBreakdownValid`）。当某侧可选细分包含小数、负数或违背父总量守恒时，丢弃损坏细分并保留经安全整数验证的父总量（`cache={read:0,write:0}` 或 `reasoning=0`），将 `billing` 标为 `undefined`（`unknown`）且 `cost` 归零；确保输出的每个词元字段恒为非负安全整数，`UsageLedger.record` 与持续目标预算计数保持单一权威事实来源。
2. **`AS-04`（P2，纯空白验收标准落盘）— `packages/opencorvus/src/acceptance/types.ts`**
   - 根因：`HeuristicShellSpecSchema.cmd`、`HeuristicScorerSchema.name`、`LlmJudgeScorerSchema.{name,criteria}`、`ContractAuditScorerSchema.{name,spec.contract_ids}` 等使用原始 `.min(...)` 校验，允许 `"          "`、`"\t \t \t \t \t "` 与 `"   "` 通过注册并持久化为 `essential` 验收检查。
   - 修复：在 `acceptance/types.ts` 单一 schema 边界对 `name`/`path`/`contract_ids`/Gherkin/Rubric 统一采用 `.trim().min(1)`，对 `criteria` 采用 `.trim().min(10)`，对 `cmd` 采用保留原始命令字节但要求 `v.trim().length > 0` 的校验（零 OpenAPI 线型破坏）。
3. **`AT-01`（P1，缺参 `--search` 误删全部会话）— `packages/opencorvus/src/cli/cmd/session.ts`**
   - 根因：`SessionDeleteCommand` 声明 `--search` 为可空字符串且未校验非空或与位置参数 `sessionID` 互斥；`session delete --all --search --yes` 把空串传入 `includes("")` 命中全部根会话并物理删除，而 `session delete <id> --search nonmatching` 静默忽略冲突筛选器。
   - 修复：为 `--search` 启用 `requiresArg: true` 与标量非空校验（拒绝重复与纯空白），并在 `.check()` 中拒绝同时指定位置 `sessionID` 与 `--all`/`--search`。
4. **`AT-02`（P2，工作区记忆截断提示被边界空白吞掉）— `packages/opencorvus/src/memory/injection.ts`**
   - 根因：`readWorkspaceMemoryMarkdown` 多读 1 字节作为溢出前瞻，却在判断字节溢出前先执行 `raw.trim()`，当第 25,601 字节为空白符（`\n` 或空格）时溢出信号消失，向模型隐藏了 `[Truncated to first 200 lines / 25600 bytes...]` 提示。
   - 修复：在 `trim()` 前根据原始缓冲区字节长度记录 `byteOverflow = rawBytes.byteLength > WORKSPACE_MEMORY_MAX_BYTES`，按 UTF-8 安全前缀截断并保留 `truncated = byteOverflow || allLines.length > WORKSPACE_MEMORY_MAX_LINES || byteBounded.truncated`。
5. **`AT-03`（P2，空 `--output` 静默改写为标准输出且重复项崩入文件系统）— `packages/opencorvus/src/cli/output/result.ts`、`packages/opencorvus/src/cli/cmd/session.ts`、`packages/opencorvus/src/cli/cmd/export.ts`**
   - 根因：`SessionRolloutCommand` 未设 `requiresArg`，`ExportCommand` 允许 `--output ""`，且 `export.ts` 以真值判断分支导致空路径静默打印到 stdout；重复 `--output` 以数组传入 `saveResult` 触发底层 Node 报错。
   - 修复：在 `cli/output/result.ts` 导出统一目标路径校验器 `coerceOutputPath`（未传返回 `undefined` 走 stdout，数组或空白字符串抛出明确用法错误），复用于 `SessionRolloutCommand` 与 `ExportCommand` 并双设 `requiresArg: true`，同时在 `saveResult` 防御非空路径。
6. **`AT-04`（P2，无头运行退役交互请求仍误报等待输入）— `packages/opencorvus/src/cli/execution/turn.ts`、`packages/opencorvus/src/cli/interactive/i18n.ts`**
   - 根因：非交互 `oc run` 遇到权限/提问时先构造 `pendingPermission`/`pendingQuestion` 错误，随后 `turn.stop` 发送中止并由后端在 SQLite 中将请求标为 `cancelled` / `question.abandoned`；`turn.ts` 仅在外部信号取消时替换错误文案，导致最终输出仍提示操作员去回答已退役请求。
   - 修复：在 `cli/interactive/i18n.ts` 新增双语 `retiredPermission` / `retiredQuestion` 文案，在 `turn.ts` 收到 `receipt.outcome === "accepted"` 的 `InteractionRequired` 退出路径上按已结算状态改写诊断文案，同时保留 `InteractionRequired` 错误名、`requestID`、审计信息与退出码 `3`。
7. **`AT-05`（P3，重复标量参数泄漏 SQLite 与类型错误）— `packages/opencorvus/src/cli/cmd/stats.ts`、`packages/opencorvus/src/cli/cmd/models.ts`、`packages/opencorvus/src/cli/cmd/session.ts`**
   - 根因：`--project` 与（独立于并行脏文件 `run-options.ts` 时的）`--dir` 缺少标量基数校验，重复传参将数组透传进 SQLite 绑定或 `.trim()` 调用。
   - 修复：在 `stats.ts` 为 `--project` 强制标量校验（保留空字符串代表当前项目），在 `models.ts` 与 `session.ts` 的目录解析入口同步拒绝数组并抛出明确用法错误。
8. **`AT-06`（P3，互斥 rollout 视图参数静默丢弃）— `packages/opencorvus/src/cli/cmd/session.ts`**
   - 根因：`SessionRolloutCommand` 按 `benchmark > timeline > summary` 优先级静默覆盖并存布尔开关。
   - 修复：在 `.check()` 中显式拒绝同时传入多于一个 `--summary` / `--timeline` / `--benchmark` 视图标志。

---

### Wave 134 — Overlay Web UI 零冲突优化（9 项：1 P1 · 3 P2 · 5 P3，零 `i18n/*.json` 改动）

1. **`AV-01`（P1，任务页隔离浏览器实时预览 HTTP 400）— `packages/overlay/src/app/WorkspacePanels.tsx`**
   - 根因：两处 `<BrowserPreviewPanel>` 挂载均仅传 `sessionID={() => activeSessionID() || undefined}`，选中 Task 时 `activeSessionID()` 返回空串，导致下游回退合成 `dock_...` 标识并被后端 `/browser/sessions/open` 规范会话校验以 HTTP 400 拒绝。
   - 修复：在 `WorkspacePanels.tsx` 复用 `rootTaskSessionID()`，统一绑定 `() => activeSessionID() || rootTaskSessionID() || undefined` 作为两处浏览器面板的规范会话归属。
2. **`AV-02`（P2，窄栏 K 线图首月标签左截断）— `packages/overlay/src/components/interactive-artifact/CandlestickArtifact.tsx`**
   - 根因：有界 K 线序列未开启 `timeScale.fixLeftEdge` 与 `fixRightEdge`，`lightweight-charts` 将首个刻度居中于左边缘导致 `"12月"` 裁成 `"2月"`、`"Dec"` 裁成 `"ec"`。
   - 修复：为 `CandlestickArtifact` 启用 `fixLeftEdge: true, fixRightEdge: true`，保留缩放与自适应行为并消除首尾月份刻度裁切。
3. **`AV-03`（P2，成员对话“添加指导”展开后焦点滞留触发钮）— `packages/overlay/src/components/OperatorSteerBox.tsx`**
   - 根因：表单位于触发按钮之前的 DOM 顺序，操作员回车打开指导表单后未将焦点移入新挂载的 `<AutoGrowTextarea>`，按 Tab 直接跳出卡片至页面左下角。
   - 修复：在控制器实例内跟踪显式交互打开标志 `pendingOpenFocus` 与触发器引用（不写入持久化 store，避免后台重挂载抢焦点），打开挂载后自动聚焦输入框，显式关闭时交还触发器。
4. **`AV-04`（P2，浏览器连接重试失败焦点落回 `BODY`）& `AV-07`（P3，中文失败卡片直出英文原始接口诊断）— `packages/overlay/src/components/BrowserPreviewPanel.stage.tsx`、`packages/overlay/src/components/BrowserPreviewPanel.controls.ts`**
   - 根因：点击 `重试连接` 时 `Switch` 卸载错误卡片并挂载连接中卡片，再次失败后重建错误卡片，全程未接管焦点导致落回 `BODY`；同时错误卡片无条件把英文 `API 400 browser/sessions/open?...` 路径与诊断直出在中文主视图中。
   - 修复：在 `BrowserPreviewPanel.controls.ts` 与 `BrowserPreviewPanel.stage.tsx` 记录重试发起方焦点所有权，在 `live-connecting` 聚焦取消按钮、再次回到 `live-error` 且用户未主动切走焦点时聚焦新重试按钮；同时将 `live.error()` 原始技术详情折叠收纳至复用现有 `t("common.details")` 的 `<Disclosure.Root>`，保留本地化主标题与操作按钮。
5. **`AV-05`（P3，窄右侧栏关系图节点标签缩至 <7px）— `packages/overlay/src/components/interactive-artifact/NetworkArtifact.tsx`**
   - 根因：窄容器（约 297px）沿用桌面宽松 `spacingFactor: 2.2` 与 `padding: 48`，导致自动 `fit` 将缩放到 `0.57` 并把 12px 节点文字同步压成 6.8px。
   - 修复：按实际容器宽度自适应收敛窄容器布局间距，并在 `fitGraph` 后根据拟合缩放比动态补偿节点字号（保持屏幕等效字号 `>= 11px`），手动缩放不受破坏。
6. **`AV-06`（P3，未连接预览“发送当前网址到对话”菜单文案截断）— `packages/overlay/src/styles/primitives/command-menu.css`**
   - 根因：无缩放工具栏时 `.native-menu-card` 锁死 `208px`，导致 153px 英文文案在 143px 内被省略号截断。
   - 修复：将 `.native-menu-card` 改为 `min-width: calc(208px * var(--ui-scale)); width: max-content; max-width: calc(280px * var(--ui-scale));`，在有界宽度内完整呈现完整标签。
7. **`AU-04`（P3，命令面板打开 Logs 关闭后丢失输入栏焦点）— `packages/overlay/src/components/CommandPalette.commands.ts`**
   - 根因：`logs:open` 未启用 `runAfterClose: true` 且未在派发 `oc:open-logs` 前恢复来源焦点，导致 Logs 对话框捕获不到原焦点。
   - 修复：为 `logs:open` 启用 `runAfterClose: true`，在命令面板焦点域完全退出后先安全恢复 `context.returnFocusTarget` 再派发 `oc:open-logs`，无需改动脏文件 `LogViewer.tsx`。
8. **`AU-06`（P3，独立 SVG 文件预览缺少可缩放图片阅读器）— `packages/overlay/src/components/FileEditorPane.body.tsx`**
   - 根因：SVG 预览分支输出普通 `<img>`，而普通图片分支已接入共享 `PreviewableImage`。
   - 修复：复用 `PreviewableImage` 渲染独立 SVG 预览（保留 `file-editor-svg__image` 样式与 blob URL 生命周期），键盘回车/空格及点击均可进入共享缩放/1:1/自适应阅读器。

---

## 延后项与边界说明（6 项）

- **因并行脏文件严格延后（5 项）**：
  - `AU-01`（P1）、`AU-02`（P2）、`AU-03`（P2，并行会话已正在修改第 287 行）、`AU-05`（P3）：目标文件 `packages/overlay/src/components/workspace-search-model.tsx` 当前为并行活跃脏文件，遵循共享工作区保护规则暂不介入，待其合入后再统一解锁复验（特别跟进 `AU-01` 批量替换自触发 `file.edited` 失效问题）。
  - `AT-05` 的 `config.ts` / `run-options.ts` 分支：并行会话已在 `packages/opencorvus/src/cli/run-options.ts` 接入 `coerceSingleString("--dir")`，本轮不触碰其脏文件，仅在干净的 `stats.ts`、`models.ts`、`session.ts` 补齐标量校验。
- **架构边界项（1 项）**：
  - `AS-01`（P1，全工作树 `snapshot: true` 模式下通用 shell 窗口期间的外部并发写归属）：在共享宿主目录执行任意 `bash` 命令而无独立沙箱/工作树或内核级进程写追踪时，时间窗口前后树差异无法无歧义区分外部并发写入；默认 `snapshot: false` 路径已使用精确工具文件检查点，彻底根治需独立沙箱/隔离工作树执行设计，不得用脆弱启发式破坏正常 shell 回退。

---

## 验证与交付计划

1. **后端与 CLI 正向契约测试**：新建 `packages/opencorvus/test/round12-wave133-astra-remediation.test.ts` 覆盖 `AS-02`/`AS-03`/`AS-04`/`AT-01`..`AT-06` 正向契约，并复跑 `provider-usage-normalization.test.ts` 与相关 CLI/memory 测试。
2. **Overlay 构建与静态门禁**：`packages/overlay` `typecheck`、`check:i18n`、`check:css-tokens`、`build`（含 `check:renderer-surface`），禁止任何 UI 自动化测试。
3. **可见 Chromium（`headless: false`）实机交互复验**：在独立隔离端口通过 Node.js Playwright 访问 `http://127.0.0.1:<port>/ui/`，复验 `AV-01`、`AV-02`、`AV-03`、`AV-04`/`AV-07`、`AV-05`、`AV-06`、`AU-04`、`AU-06`，逐张 `read_file` 人工目视确认并校验 0 `pageerror`、0 监听残留。
4. **精确路径提交与推送**：按 Wave 133、Wave 134、Spec & README 分 3 笔精确路径提交，拉取合并 `origin/main` 并经完整 `.husky/pre-push` 推送至远端。

---

## 实际交付与验证账本

### 1. 代码提交记录

- **Wave 133（后端与 CLI，8 项零冲突根治：2 P1 · 4 P2 · 2 P3）**：`ca710a63a`（`fix(opencorvus): remediate Round 12 Astra slices AS-AT usage normalization, acceptance nonblank validation, memory truncation, and CLI contracts`）
  - 涉及 11 个核心与测试文件：`packages/opencorvus/src/session/usage-cost.ts`、`packages/opencorvus/src/acceptance/types.ts`、`packages/opencorvus/src/cli/cmd/session.ts`、`packages/opencorvus/src/memory/injection.ts`、`packages/opencorvus/src/cli/output/result.ts`、`packages/opencorvus/src/cli/cmd/export.ts`、`packages/opencorvus/src/cli/execution/turn.ts`、`packages/opencorvus/src/cli/interactive/i18n.ts`、`packages/opencorvus/src/cli/cmd/stats.ts`、`packages/opencorvus/src/cli/cmd/models.ts`、`packages/opencorvus/test/round12-wave133-astra-remediation.test.ts`。
  - 共享工作区透明记录：提交瞬间并行会话在默认暂存区提交准备的 `packages/opencorvus/src/scheduler/automation/commands.ts`（19 行 OpenAPI `toOpenApiBranchSchema` 辅助函数）随默认索引一并进入该提交，经核验与本任务零冲突且类型洁净。
- **Wave 134（Overlay Web UI，9 项零冲突根治：1 P1 · 3 P2 · 5 P3，零 `i18n/*.json` 改动）**：`5ca015e46`（`fix(overlay): remediate Round 12 Astra slices AU-AV task browser owner, narrow chart/network legibility, menu width, SVG reader, and focus recovery`）
  - 精确路径提交 8 个洁净文件：`packages/overlay/src/app/WorkspacePanels.tsx`、`packages/overlay/src/components/BrowserPreviewPanel.stage.tsx`、`packages/overlay/src/components/CommandPalette.commands.ts`、`packages/overlay/src/components/FileEditorPane.body.tsx`、`packages/overlay/src/components/OperatorSteerBox.tsx`、`packages/overlay/src/components/interactive-artifact/CandlestickArtifact.tsx`、`packages/overlay/src/components/interactive-artifact/NetworkArtifact.tsx`、`packages/overlay/src/styles/primitives/command-menu.css`。
  - 注：`BrowserPreviewPanel.stage.tsx` 复验中进一步捕获并修复了 `BrowserDockLive.navigate` 在 `finally` 清除 `openingMode` 与 `enqueue` `catch` 写入 `error` 之间的单微任务 `"empty"` 过渡态问题，延迟至下一事件循环释放焦点所有权，确保重试再次失败后焦点可靠回到 `[data-ui="browser-live-retry-btn"]`。

### 2. 正向契约测试与静态门禁

- `bun test test/round12-wave133-astra-remediation.test.ts`：**4/4 PASS**（39 条正向断言，0 条负向断言）
- `bun test test/provider-usage-normalization.test.ts`：**8/8 PASS**
- `bun test test/usage/usage-stats.test.ts`：**30/30 PASS**
- `bun test test/usage/session-stats.test.ts`：**2/2 PASS**
- `bun test test/server/session-export-identity.test.ts`：**3/3 PASS**
- `packages/opencorvus` `tsc --noEmit`：Wave 133 全部 11 个文件 **0 errors**
- `packages/overlay` 静态与打包门禁全通：`tsc --noEmit`（0 errors）、`check:i18n`（ok，2 locales / 5980 keys）、`check:css-tokens`（ok，15113 references / 288 global tokens）、`vite build`（✓ built）、`check:renderer-surface`（passed）

### 3. 可见 Chromium（`headless: false`，Node.js Playwright）实机复验与逐图目视复核

- 隔离端口 `18015` / `18025`，通过 `http://127.0.0.1:18015/ui/` 实机驱动（未单独启动 Vite），两轮独立脚本运行均验证 **`pageErrors: []`**、退出后端口 **`portsFree=18015:true 18025:true`**：
  1. `AU-04`（`01-au04-logs-palette-focus-return.png`）：命令面板打开 Logs 并 `Escape` 关闭后，焦点环直接落回 `#chatTextarea`（`activeId: "chatTextarea"`）。
  2. `AU-06`（`02-au06-svg-image-reader.png`）：打开独立 `flag.svg` 后点击共享 `PreviewableImage` 触发器，弹出 `#imagePreviewDialog` 可缩放阅读器（`900 x 490 px`、`- 100% +` 缩放栏完整可见）。
  3. `AV-06`（`03-av06-browser-more-unclipped.png`）：未连接浏览器预览菜单 `cardWidth: 218`，`Send current URL to Chat` 完整显示（`clientWidth: 153`, `scrollWidth: 153`, `clipped: false`）。
  4. `AV-07`（`04-av07-live-error-disclosure.png`）：连接失败卡片仅呈现本地化标题与折叠态 `> Details`，原始英文接口诊断被收纳。
  5. `AV-01` & `AV-04`（`05-av04-live-retry-focus.png`）：Task 页面发起隔离浏览器预览实际发送规范会话 `sessionID: "ses_-zUL0mHw1zzvx3Pm6LUR"`（不再发送 `dock_...`）；按 `Enter` 重试再次失败后，清晰焦点环直接落回 `Retry connection` 按钮（`activeTag: "BUTTON"`, `activeDataUI: "browser-live-retry-btn"`）。
  6. `AV-02`（`06-av02-candlestick-narrow.png`）：310px 窄右侧栏内 K 线图底部首月标签完整渲染为 `Dec`（消除左边界裁切）。
  7. `AV-05`（`07-av05-network-narrow.png`）：310px 窄右侧栏内关系图节点标签 `Intake` / `Review` / `Dispatch` 清晰饱满易读（缩放补偿字号生效）。
  8. `AV-03`（`08-av03-steer-focus.png` & `09-av03-steer-escape.png`）：在 `requirement-engineer` 成员对话中对 `Add guidance` 按 `Enter`，蓝色焦点环直接进入 `.card__agent-reply-input` 文本框（`isSteerInput: true`）；按 `Escape` 后表单收起且焦点准确归还 `conversation-turn-control__guidance` 触发按钮（`isSteerTrigger: true`）。
