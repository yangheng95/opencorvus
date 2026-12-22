# `v0.3.6`（`6f07fea4d`）第十二轮运行中排队与中止、富交互产物、Git 分支与暂存、编辑器冲突对比、PDF/浏览器预览及专家团市场中文化深色端到端验证方案

## Recall

- **用户原始要求**：「再次进行一次测试」（第 12 轮深度端到端真实 OpenAI 与可见桌面端 GUI 验证）。
- **验证基线**：
  - 当前 `HEAD`：`6f07fea4d`（已包含第 1–11 轮全部修复 Bugs #25–#45 与 `5bd7a4fc8` 多操作系统安全边界加固）。
  - `packages/overlay` 产物已是最新（`main-BdS3JmZ_.js`），无需重复构建即可直接启动隔离服务端验证。
- **验收指标**：
  1. 在完全隔离环境（独立 `OPENCORVUS_HOME` `gui-e2e-r12-home`、独立端口 `127.0.0.1:15860`、独立 Git 仓库 `gui-e2e-r12-repo`、真实 `openai/gpt-6.1-sol` 模型）中，通过 Node.js Playwright 可见桌面窗口（`headless: false`，`1440×900`）完整覆盖前 11 轮尚未实测的 6 大复杂功能链路。
  2. 全流程保持 **0 Console Error（控制台错误）、0 Page Error（页面未捕获异常）、0 预期外 HTTP（Hypertext Transfer Protocol，超文本传输协议）4xx/5xx 失败响应**。
  3. 逐张人工视觉复核全部关键节点可见桌面截图；发现任何前端、后端、渲染器、编辑器、Git、PDF 或简体中文（`zh-CN`）本地化缺陷立即深挖根因、修复并重新实测验证。
  4. 验证完成后关闭隔离服务进程，回填实测证据、运行仓库治理检查，仅提交本轮变更并自动推送至 `origin/main`。
- **硬约束**：
  - 遵守 `AGENTS.md`：禁止 UI（User Interface，用户界面）自动化测试框架、禁止无头模式替代可见桌面视觉复核、禁止凭据进入日志/规格/提交、禁止 `--no-verify`/rebase/force push、禁止触碰宿主常驻服务。
  - 隔离真实 Provider 验收同步复制 `auth.json`（剥离 `refresh` 令牌）与 `models.json`，启动前验证 Provider 连通、目标模型投影与实际请求模型一致。
- **已读资料与全仓搜索结果**：
  - 已审查目标组件契约：`QueueDock.tsx`、`PresentationArtifact.tsx`、`PdfPreview.tsx`、`ExpertSquadMarketPanel.tsx`、`ReleaseNotesPanel.tsx`、`ChangesPanel.tsx`、`GitDrawers.tsx`、`FileEditorPane.persistence.ts`。
- **委托记录**：无（未委托子代理）。

## 测试范围与 6 阶段计划

### 阶段 1：运行中排队（`QueueDock`）自动续跑 + 流式生成中途 `Stop` 优雅中断与恢复
- 发起一轮需要读取并编写代码+单测的真实 OpenAI 回合，在其**主动运行中**向输入框提交下一轮排队消息，核验 `[data-ui="queue-dock-row"]` 实时入队展示，并在首轮完成后自动消费执行第二轮（零丢失、零重复）。
- 发起另一轮长回复并趁流式输出期间点击 `[data-ui="composer-active-stop"]` 中途停止，核验优雅收敛无未捕获异常、输入框立即解锁并可正常继续后续对话。

### 阶段 2：三类未实测富交互产物（`diagram@1` Mermaid + `dashboard@1` KPI 看板 + `presentation@1` Reveal.js 幻灯片）
- 令真实 OpenAI 通过 `capability_search` 显露并调用 `publish_interactive_artifact` 依次发布：
  1. `diagram@1`（Mermaid 流程图）；
  2. `dashboard@1`（KPI 指标卡与图表）；
  3. `presentation@1`（多页幻灯片并实测翻页按钮交互）。
- 逐张视觉复核三个渲染器内联展示与无报错状态。

### 阶段 3：真实 Git 分支创建与切换 + `Branch` 差异范围 + `Git Stash` 存取弹栈（`ChangesPanel` + `GitDrawers`）
- 在 `Review -> Git` 分支下拉菜单（`[data-ui="changes-branch-switcher"]`）通过界面新建并切换至 `feat/r12-pricing` 分支。
- 令真实 OpenAI 在新分支上修改 `src/pricing.ts` 并提交，切换至 **`Branch`** 差异视图核验相对 `main` 的分支级差异。
- 制造一条未提交改动后打开 `GitDrawers -> Stash`，保存带说明的 stash（核验工作树归零与 stash 记录渲染），再执行 **Pop** 弹栈并确认改动恢复到工作树，最后切回 `main`。

### 阶段 4：`FileEditorPane` Markdown `Split` 分屏编辑、`Ctrl+S` 落盘与真实外部磁盘冲突对比（`FileEditorPane.comparison`）
- 打开 `docs/guide.md`，切换至 **`Split`**（源码+预览并排）模式，直接在 CodeMirror 编辑内容，核验脏状态标识后按 `Ctrl+S` 保存并核验磁盘文件内容更新。
- 再次修改草稿但不保存，同时在磁盘外部修改 `docs/guide.md` 触发保存冲突/磁盘对比，点击 **Compare with disk** 视觉复核差异对比弹窗并安全处理。

### 阶段 5：真实 `PdfPreview`（pdf.js 画布渲染）+ JSON 树预览 + SVG 预览 + 内嵌 `BrowserPreviewPanel`
- 依次通过 `Ctrl+P` 打开仓库中合法 PDF（`reports/r12-summary.pdf`）、嵌套 JSON（`reports/telemetry.json`）与矢量 SVG（`reports/architecture.svg`），核验 `PdfPreview` 画布渲染与页码控件（0 Worker 错误）、JSON 树预览与 SVG 预览。
- 在右侧停靠栏打开 **Browser**（`BrowserPreviewPanel`），加载隔离服务本地端点并核验地址栏与嵌入预览。

### 阶段 6：`ExpertSquadMarketPanel` 安装/卸载闭环 + `Skill Library` + `Release notes`（`v0.3.6`）+ `Approvals & history` + 简体中文（`zh-CN`）深色主题全量本地化视觉审计
- 切换界面至 **简体中文（`zh-CN`）** 与 **深色主题（`Dark`）**。
- 在 **专家团市场（`Squad Market`）** 搜索市场专家团、查看详情并安装至隔离项目，核验其出现在 **已安装专家团** 后执行卸载清理。
- 依次视觉复核 **技能库**、**更新日志**（确认 `v0.3.6` 中文日志完整展示）、**权限审批与历史** 与中文深色主对话区（含交互产物），排查任何漏翻英文界面文案或视觉裁切缺陷。

## 实测结果与修复记录

### 一、真实运行环境与前置校验

- 隔离 `OPENCORVUS_HOME`：`scratch/gui-e2e-r12-home`（仅复制脱敏后的 `auth.json` 与 `models.json`，不修改宿主数据或进程）。
- 隔离服务：`127.0.0.1:15860`（验收结束后已关闭并确认零后台残留）。
- 隔离 Git 仓库：`scratch/gui-e2e-r12-repo`（包含 `src/pricing.ts`、`src/pricing.test.ts`、`docs/guide.md`、合法 PDF 1.4 `reports/r12-summary.pdf`、嵌套 JSON `reports/telemetry.json`、矢量 SVG `reports/architecture.svg` 与 `.opencorvus/opencorvus.jsonc`）。
- 前置探活与模型一致性：`healthy: true`, `connected: true`, `hasModel: true`, `modelCount: 13`, `testOk: true`, `configuredModel: "openai/gpt-6.1-sol"`, `permMode: "full_access"`。
- 可见桌面端验证：Node.js Playwright `headless: false`、`1440×900`，全部关键节点均已人工逐张视觉复核。

### 二、6 阶段全量实测结论

1. **阶段 1（运行中排队 `QueueDock` + 中途 `Stop` 中止恢复）— 通过**：
   - `turn1Started: true`, `queueObserved: true`, `settled12: true`, `turn1Ok: true`, `queuedTurn2Ok: true`：Turn 1 实时读取并改写 `src/pricing.ts` / `src/pricing.test.ts` 运行 `bun test` 期间，Turn 2 可见进入 `QueueDock`（`r12-01-queue-dock-live.png`），首轮结束后自动消费执行并准确列出 `applyDiscount` 与 `calculateTaxCents`（`R12_QUEUED_TURN2_OK`）。
   - `stopTurnStarted: true`, `stopClicked: true`, `afterStopRecoveryOk: true`：长文本流式生成中途点击 `Stop` 优雅收敛展示中止卡片（`r12-02-midturn-stop-recovery.png`），输入框立即解锁且后续对话 `R12_AFTER_STOP_OK` 零报错完成。
2. **阶段 2（三类未实测富交互产物 `diagram@1` + `dashboard@1` + `presentation@1`）— 通过**：
   - 真实 OpenAI 通过 `capability_search` 激活 `publish_interactive_artifact` 并同轮发布 3 类产物，收尾 `R12_ARTIFACTS_OK`，`artifactRenderErrors: 0`。
   - 人工视觉复核确认：`diagram@1` Mermaid 流程图（`r12-03b-diagram-mermaid-zh-dark.png`，`Subtotal -> Discount -> Tax -> Total`）、`dashboard@1` 3 张 KPI 指标卡 + Vega-Lite 柱状图（`r12-03c-dashboard-kpi-zh-dark.png`）与 `presentation@1` Reveal.js 16:9 3 页幻灯片含点击翻页 `1 / 3 -> 2 / 3`（`r12-04-rich-artifact-presentation.png`）均在浅色与深色主题下清晰无报错渲染。
3. **阶段 3（Git 分支新建/切换 + 提交 + `Branch` 范围差异 + `Git Stash` 存取弹栈）— 发现并根治 Bugs #46–#48 后复测通过**：
   - 回归验证打开 `changes-branch-menu` 期间按 `Ctrl+P` / `Ctrl+K` 不再叠加弹窗或触发栈溢出（`dialogsOpenDuringMenu: 0, menusOpen: 1, pageErrors: 0`）。
   - 经界面新建并切换 `feat/r12-pricing`，提交 Turn 1 定价改动（`feat: add calculateTaxCents helper and unit test`），切至 `Review -> Branch` 差异范围零 412 正确展示相对本地 `main` 的 5 条变更含 `src/pricing.ts` 与 `src/pricing.test.ts`（`r12-05-git-branch-diff-fixed.png`）。
   - 制造 `docs/guide.md` 未提交改动后在 `GitDrawers -> Stash` 保存 `"r12 wip stash"`（`r12-06-git-stash-saved-fixed.png`，分支切换胶囊在刷新期间稳定常驻不消失），经确认弹窗执行 `Pop` 完整还原改动，最终经界面切回 `main`（`branchAfterSwitchBack: "main"`）。
4. **阶段 4（`FileEditorPane` Markdown `Split` 编辑、`Ctrl+S` 落盘与外部磁盘冲突对比）— 通过**：
   - `docs/guide.md` 切至 `Split` 分屏模式直接编辑 CodeMirror，核验脏状态标识后按 `Ctrl+S` 真实写盘并在下方预览实时同步（`r12-07-editor-split-saved.png`）。
   - 制造未保存本地草稿 + 外部磁盘修改后保存触发冲突提示，点击 `Compare with disk` 打开 `Compare versions · guide.md` 差异对比弹窗，视觉复核 `Disk -> Draft` / `Saved Base -> Disk` / `Saved Base -> Draft` 及 `Adopt Disk` / `Keep Mine` 操作栏（`r12-08-editor-disk-conflict-comparison.png`）。
5. **阶段 5（`PdfPreview` + JSON 树预览 + SVG 预览 + `BrowserPreviewPanel`）— 发现并根治 Bug #49 后复测通过**：
   - 修复 `pdfjs-dist` 模块求值顺序后，打开 `reports/r12-summary.pdf` 零报错完成 `pdf.js` `<canvas>`（`370x478`）与可选文本层渲染（`r12-09-pdf-preview-fixed.png`）。
   - 依次打开 `reports/telemetry.json`（自动以 `Tree` 树形视图渲染 16 节点，`r12-10-json-preview.png`）与 `reports/architecture.svg`（清晰矢量预览，`r12-11-svg-preview.png`）。
   - 右侧停靠栏打开 `BrowserPreviewPanel` 加载 `http://127.0.0.1:15860/global/health`（`r12-12-browser-preview-panel.png`）。
6. **阶段 6（`zh-CN` 深色主题 + 专家团市场安装/卸载 + 技能库 + `v0.3.6` 更新日志 + 权限审批记录）— 发现并根治 Bug #50 后复测通过**：
   - 切换至 `深色` + `简体中文`（`theme: "dark"`, `lang: "zh-CN"`, `overflowX: 0`）。
   - 专家团市场搜索 `research`、安装 `Browser Research & Acceptance`（`r12-13-zh-dark-squad-market.png`）、在「已安装专家团」进入详情页（`r12-13b` / `r12-13c`）并通过「包操作 → 卸载」完整卸载且自动返回列表，**0 Console Error / 0 Page Error / 0 HTTP 4xx/5xx**（`r12-13d-zh-dark-uninstalled-clean.png`）。
   - 逐页视觉复核「技能库」（`r12-14`）、「更新日志」`v0.3.6` 完整中文条目（`r12-15`）、「通用 → 批准与操作记录」含全部 5 条真实工具执行记录（`r12-16c`）及深色中文主界面与交互产物（`r12-17`），无漏翻英文 UI 文案或横向溢出。

### 三、本轮发现并根治的 5 个真实缺陷（Bugs #46–#50）

1. **Bug #46（P0 阻塞级）：打开任意 Kobalte 模态 `DropdownMenu` / `Select` 期间按 `Ctrl+P` / `Ctrl+K` / `Ctrl+F` 叠加模态 `Dialog` 触发 483 次 `RangeError: Maximum call stack size exceeded.` 与 `body { pointer-events: none }` 永久界面锁死**
   - **根因**：`QuickOpenDialog.tsx`、`CommandPalette.tsx`、`App.chat-title.tsx`、`app/shortcuts.ts`、`app/work-ledger-actions.ts` 5 处热键/聚焦门卫仅检查 `document.querySelector(".dialog")`，未识别已展开的 Kobalte 模态下拉菜单（`DropdownMenu` 默认 `modal=true`，挂载 `FocusScope` 与 `body.style.pointerEvents = "none"`），导致两个模态 `FocusScope` 在关闭交接时同步互抢焦点引发调用栈溢出。
   - **修复**：在 `packages/overlay/src/utils/top-layer.ts` 抽出单一事实来源 `BLOCKING_MODAL_LAYER_SELECTOR` 与 `hasBlockingModalLayer()`（覆盖 `.dialog`、`[role="alertdialog"]`、`.oc-menu[role="menu"][data-expanded]`、`.oc-select-content[data-expanded]` 以及 `body.style.pointerEvents === "none"`），统一替换全部 5 处散落判断。
   - **单测**：新增 `packages/overlay/test/top-layer-modal-guard.test.ts`（3 pass / 0 fail）。

2. **Bug #47（P1 逻辑级）：无远端 `refs/remotes/origin/HEAD` 的本地 Git 仓库在 `Review -> Branch`（`GET /vcs/diff?mode=branch`）恒返 `412 origin_head_missing`**
   - **根因**：`packages/opencorvus/src/project/vcs-diff.ts` 中 `defaultBranchRef()` 仅查询 `refs/remotes/origin/HEAD`，导致所有本地初始化（如 `git init -b main` 后切分支开发）的仓库无法使用分支级对比。
   - **修复**：`defaultBranchRef()` 优先解析 `refs/remotes/origin/HEAD`；缺失时按单一确定规则依次检查仓库本地 `git config --local --get init.defaultBranch` 及无歧义的单一本地默认分支（`main` / `master`）；若同时存在 `main` 与 `master` 且未配置局部默认分支则仍显式返回 `VcsPrerequisiteError(origin_head_missing)`，不做猜测。
   - **单测**：在 `packages/opencorvus/test/project/vcs-granular.test.ts` 补充本地默认分支解析、双默认分支歧义拒绝对照与局部 `init.defaultBranch` 消歧测试（5 pass / 0 fail）。

3. **Bug #48（P1 界面级）：`ChangesPanel` 在同作用域后台 `loadMeta` 刷新（`boardStore.vcsLoading = true`）期间卸载分支切换按钮与菜单**
   - **根因**：`ChangesPanel.tsx` 的 `vcsBranchLabel` 直接读取带有 `!boardStore.vcsLoading` 门控的 `git.info()`，每次 Stash、Stage、切分支或后台文件变更事件刷新元数据时，`git.info()` 瞬时归空，导致工具栏分支胶囊及其下拉菜单被卸载闪烁。
   - **修复**：在 `packages/overlay/src/services/vcs-commit-controller.ts` 拆分出保留提交新鲜度门控的 `info()` 与同作用域无闪烁展示视图 `observedInfo()`，并由 `ChangesPanel.tsx` 的 `vcsBranchLabel` 读取 `git.observedInfo()`。
   - **单测**：在 `packages/overlay/test/vcs-commit-controller.test.ts` 补充 `observedInfo` 同作用域刷新保活与跨目录/报错清零测试（9 pass / 0 fail）。

4. **Bug #49（P0 生产构建崩溃级）：生产包中打开任意 PDF 文件立即抛出 `TypeError: Cannot destructure property 'AbortException' of 'globalThis.pdfjsLib' as it is undefined.`，所有 PDF 预览白屏崩溃**
   - **根因**：`pdfjs-dist@5.4.394` 的 `pdfjs-dist/web/pdf_viewer.mjs` 在顶层模块求值时直接解构 `globalThis.pdfjsLib`（由 `pdfjs-dist/build/pdf.mjs` 求值时写入）。`packages/overlay/src/components/PdfPreview.controller.tsx` 第 14 行在导入 `pdfjs-dist`（第 16 行）和 `PdfPreview.worker`（第 31 行）之前导入了 `pdf_viewer.mjs`，导致 Rollup 生产产物中解构代码被排在字节偏移 `1484`，而 `globalThis.pdfjsLib=` 赋值排在 `559235`。
   - **修复**：新增单一规范入口 `packages/overlay/src/utils/pdfjs-viewer.ts`，固定先导入 `pdfjs-dist` 再导入 `pdfjs-dist/web/pdf_viewer.mjs`，并让 `PdfPreview.controller.tsx` 统一从该入口导入，避免打包顺序与自动排序回归。验证新产物 `PdfPreview-*.js` 中 `assign (404046) < destructure (406071)` 且浏览器实测 0 报错渲染。
   - **单测**：新增 `packages/overlay/test/pdfjs-viewer-bootstrap.test.ts`（1 pass / 0 fail）。

5. **Bug #50（P1 数据与状态级）：在专家团详情页执行卸载后，界面仍对刚被卸载的包发起 `GET /expert-squad/inspect` 导致 HTTP `404 Not Found` 并中断目录刷新**
   - **根因**：`actions.ts` 中 `uninstallInstalledSquad` 卸载完成后调用 `refreshCatalog(undefined, ...)`，且原先试图用带作用域前缀的 `selectedDetailKey()` 匹配物理键；`catalog-reads.ts` 因此沿用已被删除的 `selectedSquadID` 发起必败的 `/expert-squad/inspect`，抛出 404 后直接跳入 `catch` 阻断目录更新并设置错误状态。
   - **修复**：在 `packages/overlay/src/services/expert-squad-selection.ts` 新增 `squadRefreshSelectionAfterUninstall()`；在 `catalog-reads.ts` 暴露 `selectedSquadID` 并对非活跃可选 `desired` 的外部 404 容错降级回 `activeKey`；在 `actions.ts` 卸载当前选中专家团时调用 `returnToInstalledCatalog()` 返回列表并以 `{ kind: "effective" }` 刷新目录。
   - **单测**：在 `packages/overlay/test/expert-squad-selection.test.ts` 补充卸载后刷新目标解析测试（6 pass / 0 fail）。

### 四、验证命令汇总

- 后端定向单测：`bun test packages/opencorvus/test/project/vcs-granular.test.ts`（5 pass / 0 fail）
- 前端定向单测：`bun run --cwd packages/overlay script/run-unit-tests.ts test/expert-squad-selection.test.ts test/pdfjs-viewer-bootstrap.test.ts test/top-layer-modal-guard.test.ts test/vcs-commit-controller.test.ts test/diff-vcs-working-tree.test.ts test/meta-vcs-actions.test.ts`（41 pass / 0 fail）
- 类型与治理检查：`bun run --cwd packages/opencorvus typecheck`、`bun run --cwd packages/overlay typecheck`、`bun run --cwd packages/overlay check:i18n`（5380 keys）、`bun run --cwd packages/overlay check:css-tokens`、`bun run --cwd packages/overlay build`（含 `check:renderer-surface`）、`bun run check:architecture-index && bun run docs:check`
- 可见桌面端实测：6 大阶段全部完成复测，最终复测轮次 **0 Console Error、0 Page Error、0 预期外 HTTP 4xx/5xx**。
