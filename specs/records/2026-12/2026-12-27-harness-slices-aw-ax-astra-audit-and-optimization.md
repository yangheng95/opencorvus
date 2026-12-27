# Harness Slices AW–AX Astra 实机深度审计与源码根因修复记录

- **日期**：2026-12-27
- **审计执行**：Astra（`gpt-6.3-astra`，`model_reasoning_effort="xhigh"`）隔离开箱实机只读审计
  - **Slice AW（后端与 Harness 实机审计）**：端口 `18021` / `18023` / `18025`；368 次 Hypertext Transfer Protocol（HTTP，超文本传输协议）交互、306 次流式 Server-Sent Events（SSE，服务端推送事件）模型请求、58 次 SQLite 持久化核查、31 次 Command Line Interface（CLI，命令行界面）调用、2 次冷重启；确认 **6 项缺陷**（4 P2 + 2 P3：`AW-01`–`AW-06`）；0 残留进程、0 残留监听、0 仓库写入。
  - **Slice AX（可见 Chrome 图形界面实机审计）**：端口 `18022` / `18024`，Node.js Playwright `headless: false` 真实可见 Google Chrome；283 张全视口 Portable Network Graphics（PNG，便携式网络图形）截图逐张人工核查、92 次流式模型请求、21 次真实工具调用；确认 **9 项缺陷**（1 P1 + 6 P2 + 2 P3：`AX-01`–`AX-09`）；0 未捕获页面异常、0 残留进程、0 残留监听、0 仓库写入。
- **当前状态**：**全部 15/15 项（6 后端 + 9 前端）已完成根因修复、正向契约/纯逻辑测试、Vite 生产构建及 11 张可见 Chrome 实机人工视觉验收并提交落地。**

---

## Recall（任务记忆锚点）

### 1. 用户原始要求

> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 2. 硬约束与并行隔离基线

- **先落盘方案再改源码**：严格遵循 `AGENTS.md` 第一节与第五节，未完成根因与影响面分析前不修改任何代码。
- **单一事实来源与根因修复**：禁止 fallback（后备路径）、影子状态、平行配置、兼容过渡层或掩盖症状的补丁；全链路保持流式 Large Language Model（LLM，大语言模型）交互。
- **测试与 User Interface（UI，用户界面）交付约束**：
  - 非 UI 改动必须配套聚焦正向契约测试；禁止新增、修改或保留负向测试。
  - 禁止新增、修改或运行任何 UI 自动化测试（包括 Playwright test、组件渲染/DOM 断言、快照与像素比对）。
  - 所有 UI 改动必须通过独立端口上的真实页面 + 可见 Graphical User Interface（GUI，图形用户界面）Chrome 截图 + 人工视觉复核确认。
  - 所有产品界面文案、提示与无障碍名称必须完整接入 `zh-CN` / `en-US` 国际化资源。
- **共享工作区并发隔离**：
  - 绝不覆盖、回退或混入同仓库并行任务的未提交修改（包括 `server/routes/session/{messages,execution}.ts` 的单行 `Identifier.schema("session")` 变更与 `packages/overlay/src/i18n/{en-US,zh-CN}.json` 的并行词条改动）；对共享文件严格使用精确 hunk 暂存（`git apply --cached`），并保留他人工作区差异完好。
  - 绝不使用 `git reset`、`git clean`、`git rebase`、`--force` 或 `--no-verify`。
  - 绝不触碰生产服务端口 `7878` 或已被占用的其他端口；验证前通过 `Get-NetTCPConnection` 实测选择完全空闲的隔离端口。

### 3. 已读资料与全仓核查摘要

- **后端源码与测试核查**：
  - 压缩与上游错误链：`packages/opencorvus/src/session/message-errors.ts`、`session/compaction.ts`、`session/compaction-fold.ts`、`session/loop-active-turn.ts`、`session/loop-compaction-control.ts`、`session/harness-driver.ts`、`server/error-handler.ts`、`server/error.ts`、`server/routes/session/messages.ts`、`server/routes/session/execution.ts`、`provider/error.ts`，以及 `test/compaction-integrity.test.ts`、`test/compaction-retained-tail-recovery.test.ts`、`test/harness-slices-ae-af-astra-remediation.test.ts`、`test/harness-slices-kl-remediation.test.ts`。
  - 工具 Schema（模式定义）与严格校验链：`packages/opencorvus/src/provider/transform-schema.ts`、`tool/tool.ts`、`tool/run-script-execution.ts`、`tool/apply_patch.ts`、`tool/edit.ts`、`tool/write.ts`、`tool/read.ts`、`tool/glob.ts`、`tool/grep.ts`、`tool/ls.ts`、`tool/bash-persistent.ts`、`tool/question.ts`。
  - CLI 离线引导与会话导出链：`packages/opencorvus/src/cli/cmd/stats.ts`、`cli/bootstrap.ts`、`usage/session-stats.ts`、`cli/execution/export.ts`、`interactive-artifact/schema.ts`，并全仓检索 `packages/opencorvus/src/cli/` 全部 `bootstrap(` 调用点。
- **前端源码与截图核查**：
  - 人工审阅了 Slice AX 9 张核心缺陷原图（`173-bars-zoom-end.png`、`263-map-dark-offline-expanded.png`、`040-map-escape-cropped.png`、`066-slides-overview-after-esc.png`、`070-doc-zh-expand.png`、`258-repeat-bars-settled.png`、`234-hud-offline-zh.png`、`154-board-search-zero.png`、`201-usage-dark.png`）。
  - 逐一核对目标源码：`CandlestickArtifact.tsx`、`MapArtifact.tsx`、`config/map-basemap.json`、`services/artifact-map.ts`、`PresentationArtifact.tsx`、`utils/top-layer.ts`、`ArtifactFrame.tsx`、`utils/markdown.ts`、`services/markdown-render.ts`、`services/markdown-render.worker.ts`、`utils/document-output-tree.ts`、`utils/markdown-reading.ts`、`utils/markdown-source-map.ts`、`DocumentArtifact.tsx`、`TextPart.tsx`、`utils/tool.details.ts`、`utils/tool.ts`、`components/InlineToolPart.tsx`、`utils/floating-status-telemetry.ts`、`components/FloatingStatusHud.tsx`、`components/MissionBoard.lanes.tsx`、`components/MissionBoard.tsx`、`styles/surfaces/mission-board.01-board.css`、`components/settings/UsagePanel.tsx`、`components/settings/usage-charts.tsx`、`styles/surfaces/usage.04-activity.css` 与 `packages/overlay/package.json`。
  - 确认 17 个前端锚点文件在 `git status --short` 中全部 100% 干净；`katex@0.18.11` 已存在于根 `package.json` overrides 与 `bun.lock` 及本地 `.bun` 缓存中。

---

## 缺陷根因矩阵与并行隔离台账（15 项全覆盖）

### A. Slice AW 后端与 Harness 缺陷（6 项）

| 编号 | 级别 | 现象与直接触发点 | 数据/控制流根因 | 涉及文件与工作区状态 | 根因修复方案 |
|---|---|---|---|---|---|
| `AW-01` | P2 | `POST /session/:id/summarize` 遇到上游 5xx/断流（`AI_InvalidResponseDataError`）返回未声明 HTTP `500`；`POST /session/:id/message` 自动压缩失败（上游 `APIError` 或 `CompactionSummaryInvalidError(not_smaller)`）同样返回未声明 HTTP `500`。 | 1. `session/message-errors.ts` 未将 `InvalidResponseDataError` / `JSONParseError` 归类为 `APIError`，落入 `UnknownError`（500）。<br>2. `server/error-handler.ts` 的 `NAMED_ERROR_STATUS` 缺失 `APIError`、`CompactionSummaryInvalidError`、`CompactionContinuationMissingError`，默认退回 500。<br>3. `session/loop-compaction-control.ts` 的 `summaryControlFailure` 丢失 `CompactionSummaryInvalidError` / `APIError` 的结构化类型。<br>4. `server/routes/session/messages.ts` 与 `execution.ts` 的 OpenAPI 502 契约不完整。 | `message-errors.ts`（干净）、`error-handler.ts`（干净）、`loop-compaction-control.ts`（干净）；`routes/session/messages.ts` 与 `execution.ts`（各有 1 行并行 param diff，零重叠，精确 hunk 暂存） | 1. 在 `message-errors.ts` 将 `InvalidResponseDataError` / `JSONParseError` 映射为 `APIError`（保留原因码且标记 `isRetryable: true`）。<br>2. 在 `error-handler.ts` 将 `APIError`、`CompactionSummaryInvalidError`、`CompactionContinuationMissingError` 统一映射为 HTTP `502`。<br>3. 在 `loop-compaction-control.ts` 保留失败控制记录的结构化错误名称/数据重建，避免恢复或轮询读取时退化为 500。<br>4. 在 `session.summarize` 与 `session.prompt` 统一声明 `502` 联合响应 Schema（同时保留 `session.summarize` 对 `not_smaller` 返回 `200 false` 的既有契约）。 |
| `AW-02` | P3 | 已覆盖压缩检查点的会话上，调用 `POST /session/:id/summarize` 传入不存在的 `{ providerID, modelID }`（甚至带新 `focus`）竟然返回 `200 true` 并写入无效 `session_control` 行，而非 `400 ProviderModelNotFoundError`。 | `harness-driver.ts` 的 `case "compact"` 与 `loop-active-turn.ts` 在复核/复用检查点之前未校验显式 `model`；`completedCompactionControlDisposition` 在 `material === "covered"` 时直接返回 `"reuse"`，忽略显式变化的 `focus`。 | `harness-driver.ts`、`loop-active-turn.ts`、`loop-compaction-control.ts`（全部干净） | 1. 在 `harness-driver.ts` 创建 `session_control` 之前对显式 `op.model` 调用 `Provider.getModel(..., { config })`，并在 `loop-active-turn.ts` 复用检查点之前同样校验 `control.payload.model`，保证未知模型在任何会话状态下统一返回 `400 ProviderModelNotFoundError` 且不落库脏控制行。<br>2. 在 `completedCompactionControlDisposition` 中比较非空归一化 `control.payload.focus` 与既有检查点 `marker.focus`，显式要求新 `focus` 时返回 `"compact"`。 |
| `AW-03` | P2 | `run_script`、`apply_patch`、`edit` 等工具对外 Schema 声明了 `additionalProperties: false`，但运行时 Zod 对象未使用 `.strict()`，导致拼写错误字段（如 `allow_mutation`、`unrecognized`）被静默剥离、真实文件变更仍被执行且数据库只保存剥离后的参数。 | 工具参数定义了默认剥离模式 `z.object(...)` 而非 `.strict()`。横向审计发现 `bash-persistent.ts`、`grep.ts`、`ls.ts`、`glob.ts`、`question.ts` 存在相同共性缺口。 | `run-script-execution.ts`、`apply_patch.ts`、`edit.ts`、`bash-persistent.ts`、`grep.ts`、`ls.ts`、`glob.ts`、`question.ts`（全部干净） | 统一为上述 8 个核心内置工具参数补齐 `.strict()`，使任何未声明字段在执行前统一被 Zod 严格拒绝，不发生静默剥离与副作用。 |
| `AW-04` | P2 | Provider 侧工具 Schema 允许通过运行时必拒的残缺或多余字段入参（如 `write({ filePath, content, unknown })`、`write({ filePath })`、`edit({ filePath })`、`read({ filePath, unknownField })`）。 | 1. `provider/transform-schema.ts` 的 `flattenRootObjectUnionSchema` 在拍平根 `anyOf`/`oneOf` 时丢弃了 `additionalProperties: false`，并把 `required` 缩减为全分支交集，未保留标准 Draft 7 分支约束。<br>2. `edit.ts` 与 `glob.ts` 将互斥必填关系写在 `.superRefine(...)` 中，无法进入导出的 JSON Schema。 | `transform-schema.ts`、`edit.ts`、`glob.ts`（全部干净） | 1. 在 `flattenRootObjectUnionSchema` 中：当所有分支均为 `additionalProperties: false` 时，在拍平根对象上保留 `additionalProperties: false`；对非 Gemini 且非 OpenAI Strict 的标准 Draft 7 Provider，额外附加根级分支 `anyOf`（每个分支声明该分支必填键及互斥禁止键的 `not: { anyOf: [{ required: [k] }] }`），既保持根 `type: "object"` 兼容，又在 Provider 侧精确等价于原始联合契约。<br>2. 将 `EditTool` 与 `GlobTool` 参数重构为严格 `z.union`（配合 `formatValidationError` 保留原有清晰错误提示），使 Provider Schema 与运行时校验成为同一套声明来源。 |
| `AW-05` | P2 | 离线执行 `opencorvus stats` 竟启动完整项目运行时并触发 `ProjectMemoryOrganizer` 在线 LLM 请求。 | `cli/cmd/stats.ts` 调用 `bootstrap(process.cwd(), ...)` 时使用了默认 `context = "runtime"`，触发 `InstanceBootstrap` -> `ProjectMemoryOrganizer`。 | `cli/cmd/stats.ts`（干净） | 当 `args.project === ""`（筛选当前项目）时改用 `bootstrap(process.cwd(), ..., "identity")` 仅解析项目身份；默认全项目或显式指定 `projectID` 时仅调用 `Global.bootstrap()` 后直接通过 `readSessionStats` 查询 SQLite，彻底消除离线统计期间的运行时副作用与 LLM 请求。 |
| `AW-06` | P3 | CLI 导出 `md` / `text` 会话时完全丢弃 `interactive-artifact`（包括 `document@1` 标题与 Markdown 正文），且将压缩检查点消息渲染为普通 `## Assistant`。 | `cli/execution/export.ts` 仅在 `format === "json"` 时读取交互产物，且 `renderPartText` 忽略 `interactive-artifact`；`formatMessageSections` 未区分 `assistant.summary === true`。 | `cli/execution/export.ts`（干净） | 对 `md`、`text`、`json` 统一提取并读取被引用的 `interactive-artifact` 记录：在 `md`/`text` 中完整渲染 `document@1`（标题与正文）、`code@1`（代码围栏）、`diagram@1`（Mermaid 源码）、`presentation@1`（分页幻灯片与讲者备注），对其他可视化渲染器输出带标题/渲染器/产物 ID 的可读摘要；对 `assistant.summary === true` 使用本地化检查点标题（`Compaction summary` / `压缩摘要` + 消息 ID）。 |

### B. Slice AX 可见 Chrome 前端缺陷（9 项）

| 编号 | 级别 | 现象与视觉证据 | 根因分析 | 涉及文件与工作区状态 | 根因修复方案 |
|---|---|---|---|---|---|
| `AX-01` | P1 | 缩放并拖拽 K 线图使最新柱移出视口后，按 `End` / `Left` 时顶部读数显示 3 月 8 日 21:00 UTC 及当日 OHLCV，而十字线与底部时间轴停在 3 月 4 日 21:00 UTC（`173-bars-zoom-end.png`、`174-bars-zoom-left.png`）。 | `CandlestickArtifact.tsx` 的 `stepRecord` 直接写入 `crosshairTime` 并调用 `setCrosshairPosition`，未先将目标逻辑索引平移进 `timeScale` 可见范围，导致轻量图表将十字线钳制在可见边界而顶部读数展示屏外柱。 | `components/interactive-artifact/CandlestickArtifact.tsx`、`services/artifact-candlestick.ts`（均干净） | 在 `services/artifact-candlestick.ts` 新增纯函数 `computeCandlestickKeyboardRange`，保留当前缩放跨度并将目标柱索引以最小偏移平移入可见逻辑范围；在 `stepRecord` 中先同步 `setVisibleLogicalRange` 再设置十字线位置与读数，保证顶部读数与轴标十字线始终严格指向同一根柱。 |
| `AX-02` | P2 | 隔离/离线环境下外部底图样式拉取失败时，地图画布变为空白错误框、`Fit data` 被禁用，本地 GeoJSON 标记点与折线全部消失，仅图例仍可弹出气泡（`263-map-dark-offline-expanded.png`）。 | `MapArtifact.tsx` 直接用远程 `mapBasemap.styleUrl` 初始化 MapLibre，源与标记注册依赖远程样式 `load` 事件；任意 `error` 事件直接将整个渲染器置为失败态。 | `components/interactive-artifact/MapArtifact.tsx`、`services/artifact-map.ts`（均干净）；`i18n/{en-US,zh-CN}.json`（新增非重叠词条，精确 hunk 暂存） | 先带中止信号预取远程底图样式；成功则正常加载地理底图，失败则立即以本地主题矢量样式 `createLocalMapStyle` 初始化 MapLibre 场景并挂载全部本地 GeoJSON 点/线/面、弹窗、`Fit data` 与主题联动，同时以非阻塞提示条如实告知外部底图不可用。已初始化后的底图瓦片网络错误同样降级为非阻塞底图提示，不再销毁本地数据层。 |
| `AX-03` | P2 | 展开地图并点击 `Fit data` 后按 `Escape` 退回右侧栏或对话内嵌区域，地图被裁切到仅剩伦敦单点、折线两端截断（`040-map-escape-cropped.png`）。 | `MapArtifact.tsx` 的 `ResizeObserver` 在检查 `fitted` 之前调用 `map.resize()`，而 MapLibre 的 `resize()` 内部同步派发 `movestart` 事件，触发 `if (initialized && !fitting) fitted = false`，永久抹除了自动适配意图。 | `components/interactive-artifact/MapArtifact.tsx`（干净） | 新增 `resizing` 守卫包裹 `map.resize()`，在 `movestart` 中排除布局缩放引起的程序化移动（保留用户拖拽/滚轮/缩放控件清除 `fitted` 的语义），并在容器尺寸变化后按 `fitted` 状态准确重算 `fitMap()`。 |
| `AX-04` | P2 | 演示文稿展开后将焦点 Tab 入幻灯片区域，按一次 `Escape` 既关闭展开层，又同时把右侧栏中的演示文稿切进了缩略图概览模式，而讲者备注仍留在阅读模式（`066-slides-overview-after-esc.png`）。 | Reveal.js 监听 `document` `keydown` 且未检查 `event.defaultPrevented`，其 `Escape` 键默认切换 overview；`top-layer.ts` 也在 `document` 冒泡阶段监听 `Escape` 且未隔离同层竞争。 | `components/interactive-artifact/PresentationArtifact.tsx`、`utils/top-layer.ts`（均干净） | 1. 在 `PresentationArtifact.tsx` 的 `keyboardCondition` 中：当文稿位于展开的 `[data-artifact-workspace]:popover-open` 内且未处于 overview/overlay 状态时，对 `Escape` 返回 `false`，由外层工作区独占关闭职责（同时保留 `O` 快捷键与已打开 overview/help 时先按 `Escape` 退出内层的分层语义）。<br>2. 在 `top-layer.ts` 关闭工作区时调用 `event.stopImmediatePropagation()` 防止同一 `Escape` 泄漏给同文档后续监听器。 |
| `AX-05` | P2 | 文档预览与对话正文中的行内 `$E=mc^2$` 和块级 `$$ \int_0^1 x^2\,dx = \frac{1}{3} $$` 显示原始定界符与 LaTeX 命令（`070-doc-zh-expand.png`、`076-doc-en-expand.png`）。 | 共享 Markdown 管线（`utils/markdown.ts` + Worker）未接入 KaTeX 数学扩展；`packages/overlay/package.json` 尚未直接声明已在根 `package.json` overrides 锁定的 `katex@0.18.11`。 | `packages/overlay/package.json`、`main.tsx`、`utils/markdown-math.ts`（新增）、`utils/markdown.ts`、`utils/document-output-tree.ts`、`styles/surfaces/markdown.css`（全部干净） | 1. 在 `packages/overlay/package.json` 声明 `"katex": "0.18.11"` 并在 `main.tsx` 引入 `katex/dist/katex.min.css`。<br>2. 新增 `utils/markdown-math.ts` 并在 `utils/markdown.ts` 注册安全的块级 `$$...$$` 与行内 `$...$` Marked 扩展（绕过代码围栏、转义 `\$`、纯货币 `$5 and $10` 与 `userInput` 原始文本），使用 KaTeX `renderToString(..., { throwOnError: false, trust: false })` 渲染，并用 `data-math-source` 标注源码。<br>3. 在 `document-output-tree.ts` 对 `data-math-source` 干净导出源码文本，避免富文本复制/打印出现 MathML+HTML 双重文字。 |
| `AX-06` | P2 | 实时流式发布 `publish_interactive_artifact` 完成后，折叠工具摘要行及按钮无障碍名称长期残留 2,971 字符原始参数 JSON，直至刷新页面才恢复为 `Atlas • OHLCV`（`258-repeat-bars-settled.png`）。 | `utils/tool.details.ts` 在读取结构化结果 `displayToolResultDetail` 与 `safeState.title` 之前，无条件优先返回 `safeInput.raw`（甚至未截断）和 `safeState.raw`；实时 SSE 状态对象在完成态仍携带流式草稿 `raw` 字段。 | `utils/tool.details.ts`（干净） | 将 `displayToolResultDetail` 与 `completed`/`running` 的 `safeState.title` 提升至 `raw` 之前；对 `publish_interactive_artifact` 支持在运行/待定态提取 `input.artifact.title`；将 `raw` 仅限用于 `pending` 态且经 `shortValue` 截断，确保完成态实时与冷重载摘要、无障碍名称完全一致。 |
| `AX-07` | P2 | 网络断开后打开状态栏上下文圆环，标题显示 `17% ~5,448 / 3.2万`，但下方系统/用户/助手/技能/工具/子代理 6 行全显示 `0% 0`（`234-hud-offline-zh.png`）。 | `utils/floating-status-telemetry.ts` 在 `hasComposition === false` 时仍用全零值填充 6 个分类行，`FloatingStatusHud.tsx` 将其与最近一次估算总量并排渲染为看似实测的零。 | `utils/floating-status-telemetry.ts`、`components/FloatingStatusHud.tsx`、`styles/surfaces/floating-status-hud.02-context-goal.css`（全部干净）；`i18n/{en-US,zh-CN}.json`（新增 2 组双语词条，精确 hunk 暂存） | 在 `computeContextWindowMetrics` 中，当 `!hasComposition` 时返回空 `categories`（不伪造零值分类行）；在 `FloatingStatusHud.tsx` 中当 `!hasComposition` 时渲染本地化不可用/估算说明状态，仅在具备实测组成数据时展示逐类占比行。 |
| `AX-08` | P3 | 窄视口（`1024×760` 110%）在 Mission 看板视图搜索 `Atlas` 时，可视区内 4 列全为 `0`，唯一命中的已完成卡片隐藏在右侧可视区外（`154-board-search-zero.png`）。 | `MissionBoard.lanes.tsx` 仅在 `list` 布局渲染 `.mission-board__status-navigation` 状态跳转栏；`MissionBoard.tsx` 的 `jumpToLane` 写死 `left: 0` 且搜索命中屏外列时无水平揭示。 | `components/MissionBoard.lanes.tsx`、`components/MissionBoard.tsx`（均干净） | 1. 在 `board` 布局同样展示 `.mission-board__status-navigation` 状态计数与跳转栏，让所有 5 列计数（含 `Completed 1`）始终可见可点。<br>2. 让 `jumpToLane` 在 `board` 布局中水平滚入目标列并聚焦列标题。<br>3. 在 `board` 布局执行非空搜索且命中结果位于当前横向视口外时，在不抢占搜索框焦点、不打断已选中卡片的前提下，自动水平滚动揭示首个有命中的列。 |
| `AX-09` | P3 | 全年仅有 12 月 27 日用量时，打开 Settings -> Usage（默认 `This year`）在窄视口初始停留在 1–11 月全灰格子，看起来毫无用量（`201-usage-dark.png`）。 | `usage-charts.tsx` 渲染按时间正序排列的横向滚动热力图，从未在首次进入或切换周期时将当前日期/最近活跃桶滚入视口。 | `components/settings/usage-charts.tsx`（干净） | 新增纯函数 `targetUsageActivityBucketIndex`（优先定位包含当前时间的桶，回退至最新非零桶或末尾桶）；在挂载或切换周期/时间范围时一次性将该桶平滑滚入横向可见区域，不抢占键盘焦点，且尊重用户随后的手动滚动。 |

---

## 跨入口横向审计结论

1. **核心内置工具 `.strict()` 审计（`AW-03` / `AW-04`）**：已逐一核查 `packages/opencorvus/src/tool/` 下核心文件与执行工具；`write`、`read`、`todo`、`read_agent_message`、`skill_market`、`continuous_goal` 已具备 `.strict()`，而 `run_script`、`apply_patch`、`edit`、`bash`、`search_code`、`list`、`glob`、`question` 缺失 `.strict()`，本轮统一收口。
2. **离线 CLI `bootstrap()` 审计（`AW-05`）**：全仓核查 `packages/opencorvus/src/cli/cmd/` 的 `bootstrap(` 调用点；`stats.ts` 属于纯本地 SQLite 聚合统计，无需项目运行时；已记录其余子命令调用现状，不在本轮扩大无关改动范围。
3. **压缩与上游错误 HTTP 状态契约审计（`AW-01` / `AW-02`）**：核查 `session.summarize`、`session.prompt`、`harness-driver`、`loop-active-turn`、`loop-compaction-control` 与 `server/error-handler.ts`，统一将上游流错误与压缩摘要失败映射为有声明的 HTTP `502`，并前置模型可用性校验为 HTTP `400`。

---

## 验证计划

1. **后端定向正向契约测试**（`packages/opencorvus/test/harness-slices-aw-ax-astra-remediation.test.ts` + 相关既有测试）：
   - `AW-01`：`InvalidResponseDataError` -> `APIError`、`APIError` / `CompactionSummaryInvalidError` HTTP `502` 契约、`session.summarize` `not_smaller` 保留 `200 false`、`session.prompt` 声明 `502`。
   - `AW-02`：已覆盖检查点会话调用 `POST /session/:id/summarize` 传未知模型返回 `400 ProviderModelNotFoundError` 且零新增 `session_control` 行；新 `focus` 触发 `"compact"`。
   - `AW-03` & `AW-04`：严格参数拒绝未知字段；`transformSchema` 对 `write`/`read`/`edit`/`glob` 在标准 Draft 7 下保留 `additionalProperties: false` 与分支必填/互斥约束，并保持 Gemini 与 OpenAI Strict 模式兼容。
   - `AW-05`：`opencorvus stats`（默认及 `--project ""`）在隔离目录运行零项目运行时初始化、零 LLM 请求。
   - `AW-06`：`exportSession` 的 `md` / `text` 输出包含 `document@1` 标题与正文、非文档产物可读摘要及 `Compaction summary` 独立标题。
2. **前端纯逻辑正向测试**（`packages/overlay/test/slices-aw-ax-coherence.test.ts`；零 UI 自动化测试）：
   - `AX-01`：`computeCandlestickKeyboardRange` 跨两端/保留缩放跨度测试。
   - `AX-02`：`createLocalMapStyle` 结构校验。
   - `AX-05`：`renderMarkdown` 行内 `$E=mc^2$`、块级 `$$...$$`、转义 `\$100`、代码块不误解析及 `documentOutputTree` 源码导出测试。
   - `AX-06`：`displayToolDetail` 在完成态携带残余 `state.raw` 时优先输出标题/结构化摘要。
   - `AX-07`：`computeContextWindowMetrics` 在 `hasComposition === false` 且 `usedTokens > 0` 时返回空 `categories` 与 `hasComposition: false`。
   - `AX-09`：`targetUsageActivityBucketIndex` 在全年仅有 12 月 27 日活跃数据时定位当日/末尾活跃桶。
3. **构建与静态检查**：
   - `packages/overlay`：`check:i18n`、`check:css-tokens`、`typecheck`、`build:vite`。
   - 根仓与后端：`check:module-topology`、`check:architecture-index`、`api:routes-check --treeish HEAD`、`docs:check --treeish HEAD`。
4. **可见 Chrome 真实页面视觉验收（Node.js Playwright `headless: false`）**：
   - 启动隔离源服务与本地流式 SSE 模拟模型（实测空闲端口，不碰 `7878` 及已占用端口），加载重新构建后的 `packages/overlay/dist-vite`。
   - 覆盖 `AX-01`–`AX-09` 全部真实修复路径（中英文、明暗主题、窄视口 `1024×760` 110% 与常规桌面视口），逐张截取全视口 PNG 并通过 `read_file` 人工审阅确认，0 `pageErrors`、0 残留监听进程。

---

## 执行与验收结果

### 1. 提交记录

- 后端根因修复与正向契约测试（`AW-01`–`AW-06`）：`4524eb9f1`（`fix(opencorvus): resolve Slices AW-AX compaction error/model contracts, strict tool schemas, offline stats, and artifact/checkpoint CLI export (AW-01..AW-06)`；其中 `error-handler.ts` 与 `server/routes/session/{messages,execution}.ts` 的 `502` 状态契约及 `packages/sdk/openapi.json` / 双语 `api.mdx` 已同步合入主线提交 `12fdd9bd4`、`d9d1f61ea` 与 `e7b7dfc0e`）。
- 前端根因修复与纯逻辑正向测试（`AX-01`–`AX-09`）：`0ea9b06e7`（`fix(overlay): resolve Slices AW-AX candlestick crosshair sync, offline/fitted map, presentation Escape, KaTeX math, live tool summary, offline HUD, board search, and annual usage scroll (AX-01..AX-09)`）。

### 2. 自动化测试与静态检查结果

- `bun test --cwd packages/opencorvus --timeout 30000 test/harness-slices-aw-ax-astra-remediation.test.ts test/compaction-retained-tail-recovery.test.ts`：**14 pass, 0 fail**（含 `AW-01`–`AW-06` 全部 76 项正向契约断言）。
- `bun test --cwd packages/opencorvus test/harness-slices-ae-af-astra-remediation.test.ts test/harness-round11-read-edit-format-bash-authority-truncate-transform.test.ts test/wave43-splits-and-topology.test.ts`：全部通过。
- `bun test --cwd packages/overlay test/slices-aw-ax-coherence.test.ts test/floating-status-telemetry.test.ts test/markdown-code-fence.test.ts test/markdown-reading.test.ts test/markdown-source-map.test.ts`：**19 pass, 0 fail**（103 项正向断言）。
- `bun run --cwd packages/overlay check:i18n`：通过（2 locales, 5984 top-level keys）。
- `bun run --cwd packages/overlay check:css-tokens`：通过（15122 references across 2 documents; 288 global tokens）。
- `bun run --cwd packages/overlay build:vite`：生产构建成功（含 `katex@0.18.11` 样式与全部 9 项 UI 修复）。
- `bun run check:module-topology`：通过（2089 modules, 12155 static edges, 0 static cycles）。
- `bun run check:architecture-index`：通过。

### 3. 可见 Chrome 实机截图人工视觉验收清单（11 / 11 通过）

- **运行环境**：Node.js Playwright（`headless: false`，真实 Google Chrome），隔离源服务端口 `18026`（服务隔离快照 `verify-ax-dist`）与流式 SSE 模拟模型端口 `18027`；0 `pageErrors`，0 残留监听进程。
- `01-ax02-map-offline-local-data.png`（`AX-02`）：外部底图阻断时显示本地化提示“底图样式不可用，当前仅展示本地地理数据。”，“显示全部数据”启用，北京/东京/伦敦/纽约 4 城标记与 `Pacific • Atlantic` 折线完整可见。
- `02-ax03-map-expand-escape-fitted.png`（`AX-03`）：`1024×760` 窄视口下将地图在右侧栏展开、点击适应数据后按 `Escape` 退回右侧栏，4 个城市标记与完整折线继续完整适配在右侧栏画布内，焦点恢复至“展开”。
- `03-ax06-bars-live-summary-clean.png`（`AX-06`）：实时流式发布 46 根 K 线完成后（未刷新页面），折叠工具摘要直接显示 `保存交互交付物 · Atlas • OHLCV >`，无原始参数 JSON 泄漏。
- `04-ax01-bars-zoom-end-aligned.png`（`AX-01` P1）：缩放并向右拖拽将最新柱移出视口后按 `End`，顶部读数（`2026年3月8日 UTC 21:00:00`，开 150/高 155/低 144/收 146/成交量 52200）与底部轴标十字线（`2026年3月8日 UTC 21:00:00` / `146`）严格一致。
- `05-ax01-bars-zoom-left-aligned.png`（`AX-01` P1）：紧接着按 `ArrowLeft`，顶部读数（`2026年3月7日 UTC 08:00:00`，收 153/成交量 44800）与底部轴标十字线（`2026年3月7日 UTC 08:00:00` / `153`）严格一致。
- `06-ax04-slides-expanded-escape-normal.png`（`AX-04`）：演示文稿在右侧栏开启讲者备注并展开、焦点移入画布翻至第 2/4 页后按一次 `Escape`，展开层关闭且右侧栏保持普通幻灯片 `2 / 4` 与对应讲者备注，未误入缩略图概览模式。
- `07-ax05-doc-katex-math-light.png` & `08-ax05-doc-katex-math-dark.png`（`AX-05`）：浅色与深色主题下，文档内行内 `$E=mc^2$` 与块级 `$$\int_0^1 x^2\,dx = \frac{1}{3}$$` 均由 KaTeX 清晰排版，货币 `$5 and $10`、转义 `\$100` 及 TypeScript 代码块中的 `'$E=mc^2$'` 均保持原样。
- `09-ax07-hud-offline-unavailable.png`（`AX-07`）：断网后点击状态栏上下文圆环，显示总量估算（`21% ~6,744 / 3.2万`）、估算提示“连接中断时暂无法获取分类占比，当前仅显示最近的总量估算。”及空闲估算，不再伪造 6 行全零分类。
- `10-ax08-mission-board-search-narrow.png`（`AX-08`）：`1024×760` 110% 缩放下在看板模式搜索 `Atlas`，看板顶部直接展示状态计数跳转栏（`已完成 1`），且横向自动滚入“已完成”列显示匹配卡片，搜索框保持输入焦点。
- `11-ax09-usage-year-december-visible.png`（`AX-09`）：`1024×760` 110% 缩放下打开用量统计（默认“今年”），无需手动滚动即自动将 12 月 27 日活跃高亮点位滚入热力图可视区域（`scrollLeft: 99`, `visibleActive: 5`）。
