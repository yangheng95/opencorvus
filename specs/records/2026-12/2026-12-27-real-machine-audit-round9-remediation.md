# Round 9 实机深度审计与源码优化记录（Slices AG–AJ）

> 日期：2026-12-27
> 状态：已完成源码根治与可见 GUI 实机验收（Commit 1: `fdad47833`；零页面异常；`R9-03` 与 `.ipynb` 预览接入因共享工作区并行未提交编辑暂缓并如实记录）
> 审计来源：Astra（`gpt-6.3-astra`，`xhigh`，对源码仓库严格只读，隔离端口 `17878`，真实 DeepSeek V4.1 Flash 推理，395 张可见浏览器截图）
> 关联前序记录：[Round 8 实机审计与源码优化记录](2026-12-27-real-machine-audit-round8-remediation.md)

## Recall

### 1. 用户原始要求
- 继续指挥 Astra 实机测试 OpenCorvus Harness 中的破碎感、矛盾感与历史债，并根据调查与裁决直接对源码进行根治优化。

### 2. 验收指标与硬约束
- 遵循仓库根 `AGENTS.md`：
  - 先核验源码、证据截图与共享工作区冲突，再落盘方案并修改源码。
  - 修复真实根因、保持单一事实来源（Single Source of Truth），禁止 fallback（后备路径）、旧协议兼容层、影子状态、显式 `any` 或 TypeScript（TS）抑制注释。
  - 涉及调度、生命周期、终态收敛或跨端投影异常（`R9-01`）必须完成横向审计，覆盖全部生产入口与消费端。
  - 所有产品界面保持中英双语（`zh-CN` / `en-US`）完整国际化（Internationalization，i18n）一致性；复用已有权威文案键，不引入硬编码英文。
  - 非 UI（User Interface，用户界面）修复与能力补充提供聚焦的正向契约单元测试，禁止新增、修改或运行任何 UI/DOM（Document Object Model，文档对象模型）自动化测试。
  - UI 验收必须启动隔离服务端，以 Node.js Playwright 打开可见有头 Chromium（`headless: false`）覆盖中文浅色（`1440×900`）与英文深色（`1280×720`），并人工逐张核查截图。
  - 共享工作区零碰撞原则：严禁触碰或覆盖其他并行任务未提交的脏文件；只按精确路径提交本任务改动，禁用 `--no-verify`、`git reset`、`git clean`、`git rebase` 与 `git push --force`；完成后自动拉取合并并推送至 `origin/main`（若存在外部并行阻塞则如实报告）。

### 3. 已读资料与实机审计证据
- Astra Round 9 完整审计报告（覆盖 Slices AG–AJ：Mission Board 全生命周期与 Continuous Goal、Scheduled Automations / Self-Evolution / Artifact Space、Rich Previews / Git Review / Worktree Fork、CLI 与 Web 一致性 / 归档恢复 / 冷重启持久化，共 395 张 PNG 证据截图，0 个页面未捕获异常，0 个 Vega-Lite v5 警告）。
- 已人工复核 Astra 原始缺陷截图：`282-AG-stopped-board.png`（`R9-01`）、`203-AI-git-changes.png`（`R9-03`）、`386-AI-svg-line-request.png` 与 `387-AI-svg-line-result.png`（`R9-04`）。
- 已读取源码与测试：
  - `packages/opencorvus/src/mission/projection.ts`、`packages/opencorvus/src/mission/board.ts`、`packages/opencorvus/src/cli/cmd/mission.ts`、`packages/opencorvus/src/session/assistant-contract.ts`、`packages/opencorvus/src/rsi/occurrence.ts`、`packages/opencorvus/test/wave112-astra.test.ts`
  - `packages/overlay/src/services/mission.ts`、`packages/overlay/src/services/mission-board.ts`、`packages/overlay/src/components/mission-card.tsx`、`packages/overlay/src/utils/message-part.ts`
  - `packages/opencorvus/src/file/paths.ts`、`packages/opencorvus/src/file/read.ts`、`packages/opencorvus/src/file/index.ts`、`packages/opencorvus/test/file-attachment-editability.test.ts`
  - `packages/overlay/src/components/FileEditorPane.tsx`、`FileEditorPane.document-preview.ts`、`FileEditorPane.persistence.ts`、`FileEditorPane.controller.tsx`、`FileEditorPane.header.tsx`、`FileEditorPane.io.tsx`、`FileEditorPane.body.tsx`、`packages/overlay/src/services/project-html.ts`、`packages/overlay/src/utils/resource-classification.ts`
  - `packages/opencorvus/src/cli/cmd/models.ts`、`packages/opencorvus/src/provider/provider-catalog.ts`、`packages/opencorvus/src/server/provider-catalog.ts`、`packages/opencorvus/test/cli/startup.test.ts`
  - `packages/overlay/src/services/artifact-table.ts`、`packages/overlay/src/services/artifact-export.ts`、`packages/overlay/src/components/interactive-artifact/TableArtifact.tsx`、`packages/overlay/src/components/interactive-artifact/NotebookArtifact.tsx`、`packages/overlay/src/components/interactive-artifact/ArtifactFrame.tsx`、`packages/overlay/src/styles/surfaces/messages.09-maps-notebooks.css`
  - `packages/overlay/src/utils/changes-panel-state.ts`、`packages/overlay/src/components/ChangesPanel.tsx`、`packages/overlay/src/components/FileChangesView.tsx`、`packages/overlay/src/services/diff.ts`

### 4. 全仓搜索与共享工作区零碰撞审计结果
- **R9-01 横向审计（全部 `$.error` SQL 查询与 `MessageAbortedError` 消费端）**：
  - `packages/overlay/src/utils/message-part.ts`（`isMessageAbortedError`）、`SideChatPanel.session.tsx`、`packages/opencorvus/src/rsi/occurrence.ts`、`packages/transport-protocol/src/tool-results.ts` 均已正确将 `MessageAbortedError` 与执行失败分离。
  - `packages/opencorvus/src/continuous-goal/admission.ts`（仅筛选 `APIError`）、`session/completed-reply.ts`、`session/reply-boundary.ts`（仅筛选 `ProcessExecutionInterruptedError`）均未混淆取消与失败。
  - **唯一共享缺陷点**：`packages/opencorvus/src/mission/projection.ts` 的 `failedLatestTurns()` 使用 `json_extract(reply.data, '$.error') IS NOT NULL`，导致 Mission 父会话与所有委托子 Task（任务）会话在主动停止（`MessageAbortedError`）时一律被误判为 `latestTurnFailed = true`，进而污染 Mission 看板卡片、待处理徽标与 CLI（Command-Line Interface，命令行界面）`mission list --format json` 输出。
- **R9-04 全仓消费者审计（`readFileContent` / `base64` / `isImageByExtension`）**：
  - `packages/opencorvus/src/file/paths.ts` 将纯文本 XML 格式的 `.svg` 放入 `imageExtensions`（与位图 `png/jpg/webp` 和压缩二进制 `svgz` 混放），导致 `file/read.ts` 以 `encoding: "base64"` 返回 `.svg`，使前端已实现的 SVG（Scalable Vector Graphics，可缩放矢量图形）源码编辑、预览切换和 `:行号` 跳转代码完全不可达。
  - 全仓搜索发现两处前端图像加载器依赖 `file/content` 响应格式：`packages/overlay/src/components/FileEditorPane.document-preview.ts`（Markdown 内嵌 SVG 图像 `readImage`）与 `packages/overlay/src/services/project-html.ts`（HTML 预览 `readProjectImage`），二者均须同步支持纯文本 `mimeType: "image/svg+xml"`。
- **共享工作区并行改动冲突盘点（零碰撞边界）**：
  - `FileEditorPane.body.tsx`、`FileEditorPane.io.tsx`、`artifact-export.ts` 存在并行任务未提交改动（其中已直接包含 `R9-02` 的 JSON 树导出修复与防双重后缀 `withExtension`）。
  - `ChangesPanel.tsx`、`FileChangesView.tsx`、`diff.ts` 正由并行任务持续修改（引入 `GitCommitReview` 与冲突解决逻辑）。
  - `en-US.json`、`zh-CN.json`、`mission-board.ts` 亦存在并行任务未提交改动；本轮全部文案均复用仓库既有双语键（`card.cancelled_reason_title`、`common.copy`、`common.copied`、`artifact.table.current_results`），无需触碰 i18n 文件或 `mission-board.ts`。

## 缺陷裁决与本轮实施范围

| 编号 | 优先级 | 类别 | 问题摘要 | 本轮处置与文件边界 |
|---|---|---|---|---|
| **R9-01** | P2 | 矛盾感（AG） | 主动停止 Mission 后，对话与执行轨显示“已停止”，但看板与 CLI `mission list` 误报红色 `执行失败 / Failed`（`latestTurnFailed=true`） | **本轮源码根治**（零碰撞）：`mission/projection.ts`、`mission/board.ts`、`overlay/src/services/mission.ts`、`overlay/src/components/mission-card.tsx` |
| **R9-02** | P2 | 矛盾感（AI） | JSON 树视图下载产生双重后缀 `schema.json.json` 且内容为内部树节点数组，与文件工具栏下载原文档矛盾 | **已在共享工作区由并行任务修复**（`FileEditorPane.body.tsx` + `artifact-export.ts`）；遵循零碰撞原则不重复编辑，本轮实机 GUI 验收中复核确认 |
| **R9-03** | P2 | 矛盾感（AI） | Git Review 刷新期间同时显示 `Loading diff…` 与 `Working tree is clean`（因旧空组保留导致 `groupCount > 0` 且 `FileChangesView` 渲染空态未校验 `groupsSettled`） | **因并行任务活跃编辑冲突暂缓修改**（`ChangesPanel.tsx` 与 `FileChangesView.tsx` 正在被并行任务实时改写）；保留精准根因记录，待并行提交清空工作区后落盘修复 |
| **R9-04** | P2 | 破碎感（AI/AJ） | Ctrl+P 输入 `docs/diagram.svg:4` 承诺“将跳转至第 4 行”，打开后却落入只读图片且无源码切换与行定位 | **本轮源码根治**（零碰撞）：`file/paths.ts`、`file/read.ts`、`FileEditorPane.document-preview.ts`、`services/project-html.ts` |
| **R9-05** | P3 | 矛盾感（AJ） | CLI `models <provider>` 将“目录已知但未连接”的服务商（如 `mistral`）与不存在的标识一律报 `Provider not found` | **本轮源码根治**（零碰撞）：`packages/opencorvus/src/cli/cmd/models.ts` |
| **R9-06** | P3 | 历史债（AI） | `.ipynb` 项目文件以原始 JSON 文本打开，且 `NotebookArtifact` 缺少代码单元格复制控件 | **本轮部分落地（零碰撞）**：为 `NotebookArtifact.tsx` 与 `messages.09-maps-notebooks.css` 补齐无障碍代码单元一键复制控件；项目 `.ipynb` 预览路由因 `FileEditorPane.io.tsx` / `FileEditorPane.body.tsx` 存在并行未提交改动暂缓接入 |
| **R9-07** | P3 | 破碎感（AH） | 已发布交互式 `table@1` 产物仅提供 CSV 下载，缺少机器可读 JSON 导出（原表与当前筛选/排序结果） | **本轮源码根治**（零碰撞）：`packages/overlay/src/services/artifact-table.ts`、`packages/overlay/src/components/interactive-artifact/TableArtifact.tsx` |

## 详细设计

### 1. R9-01：Mission 与子任务最新轮次取消/失败分离（单一事实来源）
- `packages/opencorvus/src/mission/projection.ts`：
  - 将 `failedLatestTurns` 演进为 `latestTurnOutcomes`，SQL 查询同时读取 `json_extract(reply.data, '$.error') IS NOT NULL AS hasError` 与 `coalesce(json_extract(reply.data, '$.error.name'), '') AS errorName`。
  - 当 `hasError` 为真且 `errorName === "MessageAbortedError"` 时归类为 `stopped`（`latestTurnStopped: true`、`latestTurnFailed: false`）；其余非空错误归类为 `failed`（`latestTurnFailed: true`、`latestTurnStopped: false`）。
  - 在 `MissionTaskProjection` 与 `MissionRecord` 均声明 `latestTurnStopped: z.boolean().optional()`，并向 `missionBoardProjection` 传入 `hasStoppedTurn: latestTurnStopped || tasks.some(task => task.activityStatus === "inactive" && task.latestTurnStopped)`。
- `packages/opencorvus/src/mission/board.ts`：
  - `MissionBoardProjectionInput` 增加可选 `hasStoppedTurn?: boolean`；`deriveMissionBoardLane` 将 `{ lane: "attention", matches: input.hasFailedTurn || Boolean(input.hasStoppedTurn) }` 留在 `attention` 泳道，既不伪装为正常进入 `review` 或回退 `backlog`，也不再错误标记为失败。
- `packages/overlay/src/services/mission.ts`：
  - `MissionTask` 与 `MissionRecord` 增加 `latestTurnStopped?: boolean`，并在 `loadMissions` 运行时契约校验中同步验证其布尔类型。
- `packages/overlay/src/components/mission-card.tsx`：
  - 看板主卡片与子任务行在非运行态下区分展示：真实失败显示红色 `danger` 徽标 `t("permissions.event.execution_failed")`，主动停止显示暖色 `warn` 徽标 `t("card.cancelled_reason_title")`（“已停止 / Stopped”，与对话卡片和执行轨完全统一），无障碍名称 `aria-label` 同步一致。

### 2. R9-04：SVG 回归可编辑 UTF-8 文本并打通源码/预览与 `:行号` 跳转
- `packages/opencorvus/src/file/paths.ts`：
  - 将 `"svg"` 从 `imageExtensions` 移至 `textExtensions`（保留压缩二进制 `"svgz"` 于 `imageExtensions`，保留 `getImageMimeType` 的 `svg -> image/svg+xml` 映射）。
- `packages/opencorvus/src/file/read.ts`：
  - `previewFormat` 对 `.svg` 文件及 `image/svg+xml` 附件均返回 `{ kind: "text", mimeType: "image/svg+xml" }`；
  - `readResolvedContent` 在保留原文本文件字段契约不变的前提下，对 `delimitedTextFormat(mimeType) || mimeType === "image/svg+xml"` 透传 `mimeType`（项目 `.svg` 同时获得 `revision` 与 `resourceID`，支持在线编辑与保存）。
- `packages/overlay/src/components/FileEditorPane.document-preview.ts` 与 `packages/overlay/src/services/project-html.ts`：
  - `readImage`（Markdown 预览内嵌图像）与 `readProjectImage`（HTML 预览内嵌图像）统一兼容无 `encoding` 的纯文本 `image/svg+xml`，确保 `![diagram](./diagram.svg)` 与 `<img src="diagram.svg#mark">` 渲染零退化。
  - 打开无行号的 `docs/diagram.svg` 默认呈现 SVG 视觉预览并提供 **源码 / 预览** 切换；通过 Ctrl+P 输入 `docs/diagram.svg:4` 自动切入源码视图并定位到第 4 行。

### 3. R9-05：CLI `models <provider>` 区分已配置禁用、目录已知未连接与不存在
- `packages/opencorvus/src/cli/cmd/models.ts`：
  - 通过与 `GET /provider` 一致的单一事实来源 `Config.get()` 与 `Provider.catalog()` 联合解析：
    1. 命中已连接 `providers[id]`：正常列出模型（退出码 0）。
    2. 被 `disabled_providers` 禁用或不在 `enabled_providers` 白名单：输出 `Provider is disabled: <id>`（退出码 1）。
    3. 存在于目录 `database[id]` 但未连接：输出 `Provider is not connected: <id> (<N> catalog models available; configure credentials or run \`opencorvus auth login\` to connect)`（退出码 1）。
    4. 既不在已连接集合也不在目录中：保持 `Provider not found: <id>`（退出码 1），兼容既有 `startup.test.ts` 契约。

### 4. R9-07：已发布交互式 `table@1` 产物支持原表与当前筛选/排序结果 JSON 导出
- `packages/overlay/src/services/artifact-table.ts`：
  - 新增纯函数 `artifactTableJSON(payload, rows?)`，按声明列顺序序列化 `{ columns, rows }`，保留精确标量类型（`number`、`boolean`、`string`、`null`），缺失单元统一为 `null`。
  - 新增纯函数 `buildTableArtifactExports(...)` 统一生成已发布表格的下载清单：始终包含原表 `.csv` 与 `.json`（若标题已带 `.json` 不重复追加）；当存在筛选或排序视图时追加 `<title> - <Current results>.csv` 与 `<title> - <Current results>.json`，经 `artifactExportFilenames` 去重归一化。
- `packages/overlay/src/components/interactive-artifact/TableArtifact.tsx`：
  - `files()` 接入 `buildTableArtifactExports`，使对话内与产物空间中的已发布 `table@1` 产物均提供 CSV + JSON 双格式下载（工作区嵌入式 CSV/TSV 编辑器保持原路径不受影响）。

### 5. R9-06（零碰撞子项）：`NotebookArtifact` 代码单元格一键复制
- `packages/overlay/src/components/interactive-artifact/NotebookArtifact.tsx` 与 `packages/overlay/src/styles/surfaces/messages.09-maps-notebooks.css`：
  - 为每个 `code` 单元格提取 `NotebookCodeCell` 子组件，使用 `createClipboardCopy` 提供紧凑的复制按钮（`data-ui="notebook-cell-copy"`，复用 `common.copy` / `common.copied` 文案与 `copy` / `check` 图标），使用设计令牌变量排版。

## 验证计划与验收台账

### 单元测试与静态门禁（已全量通过）
- 后端正向契约测试：`bun --cwd packages/opencorvus test test/round9-backend-coherence.test.ts` **3/3 通过**（`16 expect()`，覆盖 `R9-01`、`R9-04`、`R9-05`）。
- 后端回归测试：`test/wave112-astra.test.ts` **16/16 通过**、`test/file-attachment-editability.test.ts` **11/11 通过**、`test/cli/startup.test.ts` **6/6 通过**。
- 前端正向契约与回归测试：`bun --cwd packages/overlay test test/round9-coherence.test.ts test/artifact-table-csv.test.ts test/artifact-export.test.ts` **70/70 通过**（3 + 3 + 64）。
- 静态、拓扑与死代码门禁：
  - `packages/overlay check:i18n`：通过（2 locales，5913 top-level keys）。
  - `packages/overlay check:css-tokens`：通过（138 stylesheets、896 TS/TSX files、288 global tokens 无环）。
  - `packages/overlay typecheck`、`build:vite` 与 `check:renderer-surface`：通过（0 错误）。
  - `packages/opencorvus typecheck`：本轮 5 个后端源码文件 0 错误。
  - `check:module-topology`：通过（2055 modules，11922 static edges，静态循环 0 / 动态循环 0）。
  - `check:package-topology`：通过（10 workspace packages 无环）。
  - `check:dead-code`（Knip）：通过（0 死文件、0 冗余依赖）。

### 真实可见 GUI 验收台账（已通过并人工逐张核查 9 张截图）
- 隔离环境：端口 `17879`（`round9-verify-home`），预检通过（`homeIsolated: true`、`directoryMatch: true`、`deepseekConnected: true`、`flashProjected: true`、`providerCount: 231`），可见有头 Chromium（`headless: false`，Node.js Playwright 1.65.2），覆盖 `zh-CN` 浅色（`1440×900`）与 `en-US` 深色/浅色（`1280×720`），真实 `DeepSeek V4.1 Flash` 流式推理与交互产物发布，**0 个页面异常**，验收结束后端口 `17878` 与 `17879` 均 **0 监听残留**。

| 验收项 | 状态 | 实机证据与说明 |
|---|---|---|
| **R9-01** Mission 主动停止显示“已停止 / Stopped”且 `latestTurnFailed=false` | **已通过**（Commit `fdad47833`） | 真实派送并中止 Mission 后，`GET /mission` 返回 `boardLane: "attention"`, `latestTurnFailed: false`, `latestTurnStopped: true`；中文看板（`01-r9-01-mission-stopped-zh-light.png`）显示暖色 `已停止`，英文深色看板（`02-r9-01-mission-stopped-en-dark.png`）显示暖色 `Stopped`（`tone="warn"`），不再误报红色失败 |
| **R9-02** JSON 树下载文件名无双重后缀且内容为原文档（并行修复复核） | **已通过**（共享工作区并行修复实机复核） | `06-r9-02-json-tree-en-dark.png` 确认 `schema.json` 树视图下载菜单仅显示 `schema.json`（无 `.json.json`），实际下载内容解析为原始对象（`service: "helios-r9"`, `budgetMs: 250`, `strictMode: true`），非树节点数组 |
| **R9-04** `docs/diagram.svg:4` 跳转至第 4 行源码并支持源码/预览切换 | **已通过**（Commit `fdad47833`） | 中/英双语 Ctrl+P 输入 `diagram.svg:4` 显示行跳转提示并直达可编辑 XML 源码第 4 行（`Engine`，无只读徽标，`03-r9-04-svg-line4-source-zh-light.png`、`05-r9-04-svg-line4-en-dark.png`）；点击“预览”正确渲染 SVG 图形（`04-r9-04-svg-preview-zh-light.png`） |
| **R9-05** CLI `models mistral` vs `models r9-unknown-provider` 区分未连接与不存在 | **已通过**（Commit `fdad47833`） | 隔离目录实测：`models mistral` 退出码 1 并明确输出 `Provider is not connected: mistral (26 catalog models available; ...)`；`models r9-unknown-provider` 退出码 1 输出 `Provider not found: r9-unknown-provider`；`models deepseek` 退出码 0 列出 `deepseek/deepseek-flash` |
| **R9-06** `NotebookArtifact` 代码单元格复制控件（项目 `.ipynb` 预览待并行冲突解除） | **部分通过**（Commit `fdad47833`） | 真实发布 `Helios R9 Notebook`（`notebook@1`），`09-r9-06-notebook-copy-zh-light.png` 实测代码单元 `[1]` 下方展示无障碍复制按钮（`aria-label="复制"`，`data-ui="notebook-cell-copy"`）；项目 `.ipynb` 编辑器预览因 `FileEditorPane.io.tsx` / `FileEditorPane.body.tsx` 存在并行未提交改动暂缓接入 |
| **R9-07** 已发布 `table@1` 原表与排序后视图提供 CSV + JSON 下载 | **已通过**（Commit `fdad47833`） | 真实发布 `Helios Telemetry Table`（`table@1`），未排序下载菜单提供 `.csv` + `.json`（`07-r9-07-table-unsorted-export-en-dark.png`）；按 `P95 (ms)` 升序后菜单提供完整 4 项（原表 + `Current results` 的 CSV/JSON，`08-r9-07-table-sorted-export-en-dark.png`），实际下载 `Current results.json` 解析行序精确为 `[115, 142, 285, 410]` |
| **R9-03** Git Review 刷新期间空态 | **暂缓**（并行文件冲突保护） | `ChangesPanel.tsx` 与 `FileChangesView.tsx` 持续处于其他并行任务的活跃未提交编辑中，严守零碰撞规则未强行改写；根因已精确落盘（`FileChangesView.tsx` 空态分支应校验 `props.groupsSettled ?? true` 且刷新态不应在 `files().length === 0` 时展示 clean 文案） |
