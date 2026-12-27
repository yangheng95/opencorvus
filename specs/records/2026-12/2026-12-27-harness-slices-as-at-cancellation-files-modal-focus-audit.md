# OpenCorvus Harness 深度实机审计（Build Cancellation / Windows File Path Wire Identity / Task Preflight Errors / Operator Stop Attention & Diagnostics / CLI Tree Limit / QuickNote Duplicate Errors / Artifact Modal Backdrop / Schedule Delete Focus / Browser Bookmark Start URL / Candlestick Fit Layout / Terminal Snippet Focus，Slices AS–AT 11 项确认缺陷 + 横向根治）源码优化与实机复验方案

> **日期**：2026-12-27
> **审计员**：Astra（`gpt-6.3-astra`，`xhigh`，只读双切片实机审计：Slice AS 后端/协议/CLI 端口 `18521`/`18523` + Slice AT 可见有头 Chromium `headless: false` 端口 `18522`/`18524`）
> **状态**：方案已落盘，进入源码根因优化与实机复验

---

## 一、Recall（任务基线与硬约束）

### 1. 用户原始要求
- 继续指挥 Astra 实机测试 OpenCorvus Harness 中的破碎感、矛盾感与任何历史债，并根据调查与知识直接对源码进行根因优化、验证并交付提交。

### 2. 实机审计基线与遥测
- **Slice AS（后端 / Mission & Orchestrator / Question & Channel & Mailbox / File & LSP & Browser-Preview & Computer / QuickNote & Interactive Artifact & Memory & Config / Scheduler & CLI，端口 `18521` + 夹具 `18523`）**：
  - 694 次普通 HTTP（Hypertext Transfer Protocol，超文本传输协议）探测请求、13 条 SSE（Server-Sent Events，服务端推送事件）流 / 812 帧、72 次 CLI（Command-Line Interface，命令行界面）调用、96 次只读 SQLite 查询、1 次冷重启。
  - 22 轮独立真实 `deepseek/deepseek-v4-flash` 调用（请求 = 投影 = 实际执行完全一致，62 条 provider usage 记录全量匹配）。
  - 确证 **6 项 100% 干净源码缺陷**（3 项 P2、3 项 P3，无 P1），23/23 引用源文件均为 `git status --short` 干净；`REPO_WRITES=0`，`CITED_DIRTY=0`，`PORT_18521_FREE=YES`，`PORT_18523_FREE=YES`。
- **Slice AT（可见有头 Chromium `headless: false` 全功能工作台与设置审计，端口 `18522` + 本地 HTML 夹具 `18524`）**：
  - Node.js v25.7.0 + Playwright 可见 Chromium 159（`headless: false`），通过真实 `http://127.0.0.1:18522/ui/` 服务执行；374 张原始全视口 PNG（Portable Network Graphics，便携式网络图形）截图，覆盖 `zh-CN` Light 与 `en-US` Dark、`1440×900` 与 `1280×720`、`90% / 100% / 110%` 原生浏览器缩放；10 次真实 `publish_interactive_artifact`（9 种渲染器 + Mission 文档）、3 种作用域定时任务全生命周期、零 `pageerror`。
  - 确证 **5 项 100% 干净源码缺陷**（3 项 P2、2 项 P3，无 P1），10/10 引用源文件均为 `git status --short` 干净；`REPO_WRITES=0`，`CITED_DIRTY=0`，`PORT_18522_FREE=YES`，`PORT_18524_FREE=YES`。
- **主 Agent 人工视觉复核**：已逐张调用 `read_file` 高分辨率查验全部 5 项 Slice AT 主缺陷图及辅证图（`at240-backdrop-missions.png`、`at241-backdrop-navigate.png`、`at236-artifact-hover-leak.png`、`at171-post-delete-session.png`、`at213-en-bookmark-label.png`、`at79-browser-actions.png`、`at235-fit-data.png`、`at200-snippet-enter.png`）。

### 3. 硬约束与并行工作区安全
- **单一事实来源（Single Source of Truth）**：修复真实根因，零 fallback（后备路径）、零兼容垫片、零双源、零显式 `any` 或 TypeScript 抑制注释。
- **测试边界**：非 UI（User Interface，用户界面）改动仅新增聚焦**正向契约测试**，禁止新增/保留负向测试；禁止新增、修改或运行任何 UI 自动化 / DOM（Document Object Model，文档对象模型）渲染 / Playwright test 断言。
- **视觉验收**：Overlay 改动后必须重建 `packages/overlay`（`test:unit`、`check:i18n`、`check:css-tokens`、`typecheck`、`build:vite`），在隔离端口 `18525` 启动真实 OpenCorvus 服务（使用规范 `config/opencorvus.jsonc`），以 Node.js Playwright 启动**可见 GUI（Graphical User Interface，图形用户界面）Chromium (`headless: false`)**，实拍全视口 PNG 并逐张人工 `read_file` 复核。
- **并行零冲突**：仅修改经 `git status --short` 验证 100% 干净的目标文件；在共享多方注册表（`specs/README.md`、`specs/records/2026-12/README.md`、`packages/overlay/src/i18n/{en-US,zh-CN}.json`）上仅做外科手术式块级暂存（`git apply --cached`），严禁覆盖或提交他人未归属改动；严禁使用 `git reset`、`git clean`、`git rebase`、`--force` 或 `--no-verify`。
- **共享机制横向审计（`AGENTS.md` 第一节）**：`AS-01` 与 `AS-04` 涉及取消与终态收敛，已完成全仓横向排查，覆盖 `build/agent.ts`、`build/terminal-fact-publication.ts`、`agent/worker-settlement.ts`、`session/prompt/cancellation.ts`、`session/assistant-contract.ts`、`session/message-errors.ts`、`session/events.ts`、`bus/bus-event.ts`、`engine/cancellation-projection.ts`、`engine/mailbox.ts`、`orchestrator/protocol/message-bridge.ts`、`orchestrator/protocol/bridge-persistence.ts`、`workbench/board.ts`、`server/routes/{task-event-codec,session/projection}.ts` 与 `task-api/list-projection.ts`；其他 Worker 运行器（`architect`、`requirements`、`intent-analysis`、`frontend-design`、`visual-qa`、`goal-workload-analyst`）均直接调用 `runAgentSession` 且无 `build-host-observation` 二次错误包装路径。

---

## 二、已读资料与全仓搜索结论

1. **终态与取消共享机制（`AS-01`、`AS-04`）**：
   - `packages/opencorvus/src/build/agent.ts:574-730` 在捕获任意 `runError`（包含 `ExecutionCancellationError` 与非取消 Turn 错误）后，仍继续执行 post-turn Git 快照采集，并将 `Build Turn failed: ...` 压入 `observationErrors`，导致 `publishBuildTerminalFact` 将正常的用户取消/Turn 失败伪造为 `component: "build-host-observation", operation: "collect-git-workspace"` 的 `task-infrastructure-error` 产物和 `task.infrastructure.failed` 告警事件。
   - `packages/opencorvus/src/session/events.ts:61` 对整个 `session.error` 联合类型静态标记 `{ tier: 1 }`；而 `bridge-persistence.ts:52-63` 的 `durableBridgePayload` 剥离了 `sessionID` / `orderKey` / `agentID` 等信封字段，故动态 `BusEvent.resolveNotify` 必须支持面向负载子集的强类型 Schema 解析器（而非强行以 `.strict()` 全量事件 Schema 解析持久化行），才能在 `mailbox.ts`、`protocolTaskEvent`、`protocolSessionEvent`、`taskListProtocolEvent` 四条共享读取路径上实现单一事实来源分类。
   - `packages/opencorvus/src/engine/cancellation-projection.ts:23-47` 将内部租约技术诊断 `${operation} is inapplicable under Task ${taskID} stop ${pending.requestEventID}` 写入 `ExecutionCancellationError.message`，而用户取消理由保存在 `origin.reason`；导致 `Message.fromError`、`sessionErrorSummary`、`worker-settlement` 与 `workbench/board.ts` 在根级激活围栏触发停止时向用户展示内部围栏诊断而非规范的用户取消原因。
2. **文件 API 路径格式与事件发射（`AS-02`）**：
   - `packages/opencorvus/src/file/paths.ts:429-430` 已有 `relativePathFor(fullPath)`（统一使用 `/`），但未导出；`packages/opencorvus/src/file/index.ts` 中 `writeText`、`create`、`remove` 直接回传/发射原始输入拼写，`move`、`copy`、`upload` 直接使用原生 `path.relative`（Windows `\`）且 `upload` 自行手写 `Bus.publishOwned`。与此同时，`packages/opencorvus/src/tool/publish-file-changes.ts` 由 `WriteTool`/`EditTool` 发送宿主绝对路径（受 `test/tool/write-attachment.test.ts:135` 契约保护），应保持不变；`File` API 全部读写响应与 `file.edited` 事件统一收敛至 `relativePathFor`。
3. **Task 预检校验与结构化错误（`AS-03`）**：
   - `packages/opencorvus/src/server/task-create-preflight.ts:51-63` 对 `POST /task` 抛 `new HTTPException(400, { message: parsed.error.message })`，在 `error-handler.ts:289-291` 被包成单字符串 `message`；而 `validator.ts:62-78` 与 `error-handler.ts:283-288` 已原生支持返回带 `badRequestBody("Request validation failed", issues)` 的 `HTTPException(400, { res })`，且会保留 `x-opencorvus-request-id` 响应头。
4. **CLI 目录树 `--limit` 边界（`AS-05`）**：
   - `packages/opencorvus/src/cli/cmd/debug/ripgrep.ts` 中 `tree` 命令完全未校验 `--limit`（`files` 校验非负整数，`search` 由 `Ripgrep.searchHost` 校验正整数），且 `file/project-directory-tree.ts` 同样未校验 `input.limit`。
5. **QuickNote 空白校验重复错误（`AS-06`）**：
   - `packages/opencorvus/src/quicknote/text-processor.ts:49-58` 同时叠放 `.min(1)`、`.regex(/\S/)` 与 `.refine(validateContent)`（内部重复校验 `content.trim().length > 0`），导致 `"  "` 返回两条相同消息，`""` 返回三条消息。拆分为单一归属（`.regex(/\S/)` 保持 OpenAPI `pattern: "\\S"` 可见并独立覆盖空/纯空白；`.superRefine` 仅负责非良构 Unicode 与 `MAX_CONTENT_LENGTH` 码点上限）即可精确产生单条可操作错误。
6. **产物展开模态隔离与背板拦截（`AT-01`）**：
   - `packages/overlay/src/utils/top-layer.ts` 使用 `popover="manual"` 展示展开的产物/文件阅读器，但 `::backdrop` 未设 `pointer-events: auto`、未隔离祖先兄弟子树（`inert`）、未约束 `Tab` 焦点循环、`onPointerDown` 未吞掉背板点击手势，且 `ArtifactFrame.tsx` 缺少 `aria-modal="true"`。需在共享 `openArtifactWorkspace`/`closeArtifactWorkspace` 中统一收敛（同时覆盖 `ArtifactFrame`、`McpAppArtifact` 与 `FileEditorPane`）。
7. **定时任务删除焦点恢复（`AT-02`）**：
   - `packages/overlay/src/components/settings/scheduled-automations/{views.tsx,controller.ts,reads.ts}` 在确认框关闭后才用 `document.activeElement` 事后推断触发行，且聚焦时机早于列表重新启用/缺少相邻行位序解析。应在打开确认框前即捕获触发来源与删除前有序列表快照，在删除成功且 `mutationOwner` 释放后，若用户未主动切走焦点，精准聚焦下一条存活项 → 上一条存活项 → 搜索框。
8. **内嵌预览偏离态书签与外部打开文案一致性（`AT-03`）**：
   - `packages/overlay/src/services/right-dock-chat-bridge.ts:389-407` 的 `resolveBrowserPreviewUrlActions` 已为复制与发送到对话处理 `embedFrameDiverged`，但 `BrowserPreviewPanel.navigation.ts` 仍硬编码通用书签文案与打开标签页文案。应扩展 `resolveBrowserPreviewUrlActions` 统一投影书签目标 URL、添加/移除书签及新标签页打开的偏离态双语文案，并在 `en-US.json` / `zh-CN.json` 中补齐精确双语词条。
9. **K 线图稀疏数据自适应布局与居中（`AT-04`）**：
   - `packages/overlay/src/components/interactive-artifact/CandlestickArtifact.tsx:30,70-72,181,258-269` 将 `maxBarSpacing` 写死为 `32`，导致 5 根 K 线在 1060px 展开画布上仅占右侧 15%。应在 `services/artifact-candlestick.ts` 中提供单一纯函数 `computeCandlestickFitLayout`，由初始适配、尺寸变化（`fitted === true` 时）与 `Fit data` 按钮共享：对密集序列保持原有 `fixLeftEdge/fixRightEdge` + `fitContent()`，对稀疏序列结合画布宽度与柱数放宽 `maxBarSpacing`（上限 112px）并按对称逻辑范围居中展示，同时完整保留用户手动缩放/平移位置与键盘步进。
10. **终端代码片段保存/删除焦点交接（`AT-05`）**：
    - `packages/overlay/src/components/terminal/snippets.tsx` 在保存成功后清空 `command` 导致获得焦点的 `Save` 按钮立即 `disabled`，焦点跌落至 `BODY`。当提交由 `Save` 按钮触发时（而非直接在输入框按 `Enter`），保存后将焦点移交至新插入的 `DropdownMenu.Item`（回退至命令输入框）；横向同步覆盖删除代码片段按钮，避免删除后焦点同样跌落至 `BODY`。

---

## 三、全量修复矩阵（11/11 零冲突 `[CLEAN]`）

| ID | 级别 | 类别 | 根因文件（100% CLEAN） | 根治方案摘要 |
|---|---|---|---|---|
| **AS-01** | P2 | 矛盾感 | `packages/opencorvus/src/build/agent.ts` | 将 Turn 执行异常/取消与宿主 Git 观测错误严格分离：`runError` 存在时绝不压入 `observationErrors`、绝不执行多余 post-turn 快照采集；仅当已有真实观测错误时发布 `collect-git-workspace` 基础设施错误；始终清理观测 refs 与 `build_cleanup` 租约后原样重抛 `runError`。 |
| **AS-02** | P2 | 破碎感 | `packages/opencorvus/src/file/paths.ts`, `packages/opencorvus/src/file/index.ts` | 导出并使用单一 `relativePathFor` 格式化所有 `File` 写操作（`writeText`/`create`/`move`/`copy`/`remove`/`upload`）返回值、错误路径与 `file.edited` 事件，且 `upload` 统一经由 `notifyEdited` 发布。 |
| **AS-03** | P2 | 历史债 | `packages/opencorvus/src/server/validator.ts`, `packages/opencorvus/src/server/task-create-preflight.ts` | 抽出共享 UTF-8/JSON/Zod 请求体校验解码器，在 `validateTaskCreateBodyBeforeDirectoryPrepare` 中保持位于目录初始化之前，并以 `HTTPException(400, { res })` 返回与 `POST /global/tasks` 完全一致的结构化 `badRequestBody("Request validation failed", issues)`。 |
| **AS-04** | P3 | 矛盾感 | `packages/opencorvus/src/session/prompt/cancellation.ts`, `packages/opencorvus/src/engine/cancellation-projection.ts`, `packages/opencorvus/src/session/assistant-contract.ts`, `packages/opencorvus/src/session/message-errors.ts`, `packages/opencorvus/src/agent/worker-settlement.ts`, `packages/opencorvus/src/bus/bus-event.ts`, `packages/opencorvus/src/session/events.ts`, `packages/opencorvus/src/orchestrator/protocol/message-bridge.ts`, `packages/opencorvus/src/workbench/board.ts`, `packages/opencorvus/src/engine/mailbox.ts` | 引入单一 `isOperatorInitiatedCancellation` 与 `cancellationSummaryText`：将内部围栏诊断保留于 `diagnostic` 技术字段，用户可见 `message`/`summary`/board/mailbox 统一投影 `origin.reason`；通过 `BusEvent.notifyResolver` 将用户主动取消的 `session.error` 分级为 `{ tier: 3 }`（不再触发 `attention: true` 告警），同时保留真实 Session 错误的 `{ tier: 1 }` 告警与完整类型化取消历史。 |
| **AS-05** | P3 | 破碎感 | `packages/opencorvus/src/cli/cmd/debug/ripgrep.ts`, `packages/opencorvus/src/file/project-directory-tree.ts` | 统一 CLI `--limit` 整数解析器（按命令声明最小下界 `0` 或 `1`），在引导和枚举前即拒绝负数、小数及非有限数，并在 `readProjectDirectoryTree` 入口加同契约 `RangeError` 校验。 |
| **AS-06** | P3 | 历史债 | `packages/opencorvus/src/quicknote/text-processor.ts` | 每个独立约束单一归属：`.regex(/\S/)` 保持 OpenAPI 可见并单独处理空白/空串；`.superRefine` 仅负责良构 Unicode 与 `MAX_CONTENT_LENGTH` 码点上限，确保单条清晰错误且无重复消息。 |
| **AT-01** | P2 | 破碎感 | `packages/overlay/src/utils/top-layer.ts`, `packages/overlay/src/components/interactive-artifact/ArtifactFrame.tsx`, `packages/overlay/src/styles/surfaces/messages.06-artifact-shell.css` | 为共享 `openArtifactWorkspace`/`closeArtifactWorkspace` 建立统一模态隔离契约：`::backdrop` 启用 `pointer-events: auto`，标记祖先兄弟节点 `inert`，包含模态 `Tab` 循环，完全吞掉背板点击手势（`pointerdown` + 后续 `mousedown`/`mouseup`/`click`）后关闭并还原触发焦点；`ArtifactFrame` 补充 `aria-modal="true"`，移除 `closeWorkspaceOnFocusOut`。 |
| **AT-02** | P2 | 历史债 | `packages/overlay/src/components/settings/scheduled-automations/{views.tsx,controller.ts,reads.ts}` | 打开删除确认前即捕获触发源与有序可见行 ID 列表，抽象纯函数 `resolvePostDeleteFocusAutomationID`；删除成功且 `mutationOwner` 释放后，若用户未主动转移焦点，精准聚焦下一存活项 → 上一存活项 → 搜索框/新建按钮。 |
| **AT-03** | P2 | 矛盾感 | `packages/overlay/src/services/right-dock-chat-bridge.ts`, `packages/overlay/src/components/BrowserPreviewPanel.navigation.ts`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` | 扩展 `resolveBrowserPreviewUrlActions` 统一产出偏离态书签目标与双语标签（“Bookmark start URL / 收藏起始链接”、“Remove start URL bookmark / 取消收藏起始链接”、“Open start URL in new tab / 在新标签页打开起始链接”），在菜单与动作回调中使用同一目标。 |
| **AT-04** | P3 | 破碎感 | `packages/overlay/src/services/artifact-candlestick.ts`, `packages/overlay/src/components/interactive-artifact/CandlestickArtifact.tsx` | 抽出纯函数 `computeCandlestickFitLayout`，由初始适配、尺寸变化（`fitted`）和 `Fit data` 共享；稀疏序列放宽 `maxBarSpacing` 并居中逻辑区间，密集序列保持原有边界贴合与用户手动缩放保留。 |
| **AT-05** | P3 | 历史债 | `packages/overlay/src/components/terminal/snippets.tsx` | 由片段表单自身接管成功保存与删除后的焦点交接：当提交前焦点在 `Save` 按钮时，渲染后聚焦新插入的菜单项（回退命令输入框）；输入框内直接回车保持当前焦点；删除行后聚焦相邻存活片段或命令输入框。 |

---

## 四、验证计划

1. **后端正向契约测试**：
   - 新增 `packages/opencorvus/test/harness-slices-as-at-backend-remediation.test.ts`，验证 `AS-01`–`AS-06` 正向契约（含真实取消结算不产生 `collect-git-workspace` 基础设施错误、Windows 反斜杠/正斜杠路径统一、`/task` 与 `/global/tasks` 一致结构化 400、操作员取消 `session.error` 降级 `tier: 3` 且展示用户 `reason` 同时保留 `diagnostic`、`debug rg tree` 参数校验、QuickNote 空白单条错误）。
   - 回归运行相关现有测试（`build-terminal-fact-publication.test.ts`、`session-error-bridge.test.ts`、`mailbox-protocol-envelope-projection.test.ts`、`file/project-directory-tree.test.ts`、`harness-round11-am-an-astra-remediation.test.ts`、`harness-slices-kl-remediation.test.ts`、`round21-by-coherence.test.ts`）。
2. **Overlay 逻辑契约测试与构建检查**：
   - 新增 `packages/overlay/test/harness-slices-as-at-ui-contracts.test.ts`（纯逻辑正向契约，不涉 DOM/Playwright），验证 `resolvePostDeleteFocusAutomationID`、`resolveBrowserPreviewUrlActions`、`computeCandlestickFitLayout` 与 `top-layer` 几何判定辅助。
   - 运行 `packages/overlay` 的 `test:unit`、`check:i18n`、`check:css-tokens`、`typecheck`、`build:vite`。
3. **实机端到端 + 可见有头 Chromium 视觉验收（隔离端口 `18525`）**：
   - 使用规范 `config/opencorvus.jsonc` 启动隔离服务 `http://127.0.0.1:18525/ui/`，复用或植入包含多渲染器（Map + 5 根与 30 根 Candlestick）、定时任务、内嵌预览 HTML 夹具及终端的真实会话状态。
   - 使用 Node.js Playwright 启动**可见 GUI Chromium (`headless: false`)**，逐项实测并全视口截屏 `AT-01`–`AT-05`（覆盖 `en-US` Dark 与 `zh-CN` Light，零 `pageerror`，零非预期 `console.error`），并调用 `read_file` 逐张人工视觉核查。
   - 同服务实时 HTTP/CLI 验证 `AS-02`、`AS-03`、`AS-05`、`AS-06` 线上返回。
4. **OpenAPI / SDK / 文档同步与推送**：
   - 若 `QuickNoteContent`（移除冗余 `.min(1)`）或 `MessageAbortedError`（新增可选 `diagnostic`）改变 OpenAPI 产物，基于已提交 `HEAD` 运行 `withSourceSnapshot(["--treeish", "HEAD"], ...)` 同步 OpenAPI、JS SDK 与双语 `api.mdx`，独立提交。
   - 全流程 `git fetch origin main`、必要时合并、审查 `origin/main..HEAD` 并通过完整 `.husky/pre-push` 推送至 `origin main`。

---

## 五、交付台账（Delivery Ledger）

- *待实现、验证与提交后回填精确 Commit SHA、测试计数与可见 Chromium 截图复核结论。*
