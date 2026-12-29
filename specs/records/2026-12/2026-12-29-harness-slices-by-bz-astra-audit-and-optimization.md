# Harness Slices BY & BZ Astra 实机审计与源码优化方案（Round 21）

- **Status**: Completed
- **Date**: 2026-12-29
- **Owner**: Antigravity (Main Agent) + Read-Only Real-Machine Audits by Astra (`gpt-6.3-astra`, `model_reasoning_effort="xhigh"`)
- **Workspace**: `D:\myhexin-local\opencorvus`（主工作目录 `main`，共享工作区按文件与 hunk 严格隔离，保留并行任务所有未提交改动）
- **Scope**:
  - **Slice BY**（后端执行引擎 / 持续目标 / 多步任务与强制中断冷恢复 / 压缩、分叉、回退与快照导入导出 / Hooks、Skills、专家团、通道、Browser-Use、伪终端（PTY, Pseudoterminal）/ 命令行接口（CLI, Command-Line Interface）/ 代理客户端协议（ACP, Agent Client Protocol）/ JavaScript 软件开发工具包（SDK, Software Development Kit）/ OpenAPI 3.1.1 — 隔离端口 `18701`/`18703`/`18705`）：**2 项源码缺陷（`BY-01` P2、`BY-03` P3）+ 横向 Overlay 回退未检查点文件披露补齐全部根治；`BY-02`（P3）经核对 `script/check/routes.ts:17` 显式架构边界后作依据化裁决**。
  - **Slice BZ**（可见有头 Chrome Web 用户界面（UI, User Interface）— 多步任务看板、持续目标、权限/问答交互、富文件查看器与分屏、Git 审查、集成终端、浏览器预览、定时任务、邮箱、自进化、产物空间与多项目侧栏 — 隔离端口 `18702`/`18704`）：**6 项实机确认缺陷（`BZ-01`–`BZ-02` High、`BZ-03`–`BZ-05` Medium、`BZ-06` Low）全部根治**。

---

## Recall

### 1. 用户原始要求
- 用户要求：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`。
- 本轮（Round 21）直接在主工作目录 `D:\myhexin-local\opencorvus` 发起两路并行、只读、完全隔离的 Astra 实机深度审计：
  - **Slice BY**（53m40s，0 仓库写入，0 残留监听与进程，650 份 HTTP 响应经实时 OpenAPI 3.1.1 校验，282/282 全流式大语言模型（LLM, Large Language Model）请求与 0 非流式调用，强制中断后冷恢复收敛，SQLite `PRAGMA integrity_check` 与 `PRAGMA foreign_key_check` 通过，全部 14 类控制租约 0 未过期工作租约残留）。
  - **Slice BZ**（可见有头 Chrome，0 仓库写入，0 残留监听与进程，310 张人工审阅全页截图覆盖全部 11 种交互式产物渲染器与 12 组显示矩阵，核对生产包哈希并复测 6 项确证缺陷）。
- 已通过 `read_file` 高分辨率人工审阅 Slice BZ 全部缺陷截图：`304-recheck-settled.png`、`305-recheck-md.png`、`306-recheck-csv-scroll.png`、`215-archive-running.png`、`228-archive-running-en.png`、`216-archive-cancel.png`、`291-recheck-rsi.png`、`299-recheck-space.png`。

### 2. 硬约束与验收指标
- 严格遵循 [AGENTS.md](../../../AGENTS.md)：先完成深度分析、横向审计并落盘含 `Recall` 的方案再修改源码；根因修复、单一事实来源，禁止后备路径（fallback）、旧协议兼容层、影子状态、合成消息与非流式 LLM 调用。
- 测试约束：非 UI 修复与纯逻辑改动必须配聚焦正向契约测试；禁止负向核心断言测试；禁止新增、修改或运行任何 UI 自动化测试。
- UI 验收约束：重建 `packages/overlay/dist-vite`，在 Windows 上以 Node.js Playwright 启动可见图形用户界面（GUI, Graphical User Interface）Chrome（`headless: false`）直连隔离实机服务（端口 `18706`/`18707`），校验加载最新生产包哈希，逐张截图并通过 `read_file` 高分辨率人工视觉复核 `BZ-01`–`BZ-06` 全部场景（含 1024×760 @ 125% 双分屏 Markdown Split 与 CSV 分页、EN/ZH 运行中多步任务归档确认文案与取消焦点回归、侧栏自进化入口关闭焦点回归、1024×760 @ 100% 英文产物空间搜索占位符无截断）。
- 共享工作区安全约束：保留主工作目录所有并行任务未提交改动；对与并行任务共享的脏文件（`workspace.02-editor-shell.css`、`en-US.json`、`zh-CN.json`、`specs/README.md`、`specs/records/2026-12/README.md`）按 hunk 隔离暂存提交，完成后核对暂存区与工作目录零漂移并推送 `origin/main`。

### 3. 已读源码与全仓检索结果
- **Slice BY 涉事源码**：`packages/opencorvus/src/cli/cmd/session.ts`、`cli/interactive/i18n.ts`、`session/rewind.ts`、`packages/overlay/src/services/rewind.ts`、`packages/opencorvus/src/server/routes/app.ts`、`server/openapi.ts`、`script/check/routes.ts`、`session/index.ts`、`session/fork-session.ts`、`hooks/index.ts`、`hooks/matcher.ts`。
- **Slice BZ 涉事源码**：`packages/overlay/src/styles/surfaces/workspace.02-editor-shell.css`、`workspace.03a-editor-preview.css`、`workspace.03b-editor-code.css`、`app/ledger-missions.ts`、`app/ledger-item-actions.ts`、`app/work-ledger-actions.ts`、`components/work-ledger/model.ts`、`components/work-ledger/row-actions.ts`、`components/work-ledger/rows.tsx`、`services/rsi-dock-control.ts`、`app/overlay-state.tsx`、`components/SidebarEvolution.tsx`、`components/ChatHeaderRsiDockToggle.tsx`、`components/ArtifactSpace.tsx`、`styles/surfaces/artifact-space.css`、`i18n/en-US.json`、`i18n/zh-CN.json`。

---

## 系统性横向审计（Systemic Horizontal Audits）

### 审计 A：部分回退覆盖度与未检查点文件披露跨端一致性（`BY-01` + Overlay 横向补齐）
- **问题深度**：`session/rewind.ts:239-255,480-493` 在执行过 shell 等未检查点写工具后已准确返回 `completeness: "partial"`、`evictedCount` 与 `uncheckpointedFiles`，但：
  1. `cli/cmd/session.ts:265-287` 的文本模式仅打印消息/补丁/文件数与 `skippedFiles`，在预览（preview）和执行（apply/fork）两态下完全静默吞掉 `completeness: "partial"`、`evictedCount` 与 `uncheckpointedFiles`，令终端用户误以为回退完全覆盖。
  2. 横向检索全仓 `uncheckpointedFiles` 发现 `packages/overlay/src/services/rewind.ts` 虽已展示 `completeness === "partial"` 通用提示，但类型与文案也未接收/列出后端已返回的 `uncheckpointedFiles` 观测路径列表。
- **根因收敛**：
  - 在 `cli/cmd/session.ts` 抽出纯函数 `formatSessionRewindText(result, options)` 并在 `cli/interactive/i18n.ts` 补齐 EN/ZH 词条，当 `result.completeness === "partial"` 时在预览和执行输出均显式输出本地化告警（区分 `evictedCount > 0` 与常规部分覆盖），并列出 `result.uncheckpointedFiles`（如有）。
  - 同步在 `packages/overlay/src/services/rewind.ts` 的 `SessionRewindResult` 与 `formatSessionRewindPreviewMessage` 补齐 `uncheckpointedFiles` 列表披露（复用 i18n 词条 `rewind.turn.uncheckpointed_files`），保持后端、CLI、Web UI 三端单一事实来源完全一致。

### 审计 B：`GET /doc` 自举端点边界核定（`BY-02`）
- 核查 `packages/opencorvus/script/check/routes.ts:17`：`const RAW_RUNTIME_ROUTES_WITHOUT_OPENAPI = new Set(["GET /doc", "GET /ui"])`。
- `GET /doc`（返回 OpenAPI 3.1.1 文档本身）与 `GET /ui`（静态前端壳）被仓库权威路由门禁显式定义为不生成 OpenAPI/SDK 客户端操作的自举端点。保持该既有架构边界，不破坏 `api:routes-check` 与 SDK 契约，将实机证据与源码依据归档记录。

### 审计 C：声明式钩子（Hooks）会话派生谱系披露与配置诊断（`BY-03`）
- **问题深度**：
  1. `session/fork-session.ts:413-418` 在调用 `persistPreparedNextInTransaction` 前已将不可变派生谱系写入 `prepared.metadata.fork`（含 `sourceSessionID`、`boundaryMode`、`forkPointMessageID`、`isolation`）与 `prepared.metadata.sideChat`，但 `session/index.ts:380-386` 派发 `session.start` 钩子时仅传递 `{ sessionID: result.id }`，导致工作区钩子无法在不二次查库的情况下区分新建会话、分叉（fork）、侧聊（side-chat）或子代理（subagent）。
  2. `hooks/index.ts:75-78` 的 `parseInlineHooks` 已在 `source.cause` 收集了具体失效事件/条目名（如 `SessionFork[*]`），但 `loadHooksForDirectory` 第 139 行仅将 `source.source` 文件路径推入 `sourceFailures`，抛弃具体事件名诊断，使得配置错误仅返回笼统的 `"Invalid or unreadable hook configuration at ..."`。
- **根因收敛**：
  - 在 `session/index.ts` 的 `session.start` 派发与 `hooks/index.ts` 的 `SessionStart` 载荷构造中直接透传已持久化的 `start_kind`（`"fresh" | "fork" | "side_chat" | "subagent"`）、`parent_session_id` 与 `fork` 谱系摘要（仅在存在时输出，零二次查询、零重复事件）。
  - 在 `hooks/index.ts` 保留 `parseInlineHooks` / `readHooksFile` 产出的脱敏结构化诊断（例如无效事件名列表 `invalidDetails`，绝不泄露宿主机命令、环境变量或 stderr），在日志、`sourceFeedback` 及 `DeclarativeHookBlockedError.toObject().data.message` 中显式指明无效配置项（如 `SessionFork[*]`）。

### 审计 D：短窄双分屏编辑器高度预算与单滚动归属（`BZ-01`, `BZ-02`）
- **根因**：`.file-editor-pane` 已声明 `overflow-y: auto` 承载短分屏回退滚动，但：
  1. `BZ-01`：`workspace.02-editor-shell.css:460-465` 在 `@container file-editor-pane (max-width: 399.98px) and (max-height: 460px)` 将非查找态 `[data-md-split="true"]` 重置为 `min-height: 0; grid-template-rows: minmax(0, 1fr) minmax(0, 1fr)`，导致 1024×760 @ 125% 双分屏下顶部工具栏耗尽高度，源码编辑视口 `.file-editor-view` 压缩为 **0px**。
  2. `BZ-02`：`workspace.03a-editor-preview.css:135` 对 `.file-editor-table-preview` 施加 `overflow: hidden`，而 `workspace.03b-editor-code.css:458,507` 仅给双分屏表格体 `min-height: calc(112px * var(--ui-scale))` 却给内层 `.msg-artifact-table__scroll` 预留 `min-height: calc(104px * var(--ui-scale))`，叠加折行工具栏与页脚注释后总高 ~277px 远超 155px 视口，将分页栏（`Previous 1 / 9 Next`）彻底裁出底边且无法滚达。
- **根因收敛**：
  - `BZ-01`：并行任务已在 `workspace.02-editor-shell.css` 将窄分栏断点扩至 `max-width: 559.98px` 并设置 `flex: 1 0 auto; min-height: calc(184px * var(--ui-scale))`；本轮在不触碰 `workspace.02-editor-shell.css` 的前提下，在 `workspace.03b-editor-code.css` 为 `.file-editor-body[data-md-split="true"] .file-editor-code .file-editor-view` 补齐 `min-height: calc(64px * var(--ui-scale))`，并在 `@container file-editor-pane (max-width: 559.98px) and (max-height: 360px)` 隐藏非关键 `.file-editor-language` 状态条以释放源码编辑行高。
  - `BZ-02`：在 `workspace.03b-editor-code.css` 为分屏 `.file-editor-body:has(.file-editor-table-preview)` 设定 `flex: 1 0 auto; min-height: calc(224px * var(--ui-scale))`（冲突态 `calc(244px * var(--ui-scale))`），并在 `@container file-editor-pane (max-height: 380px)` 下收紧工具条为单行可横向滚动紧凑条与 `min-height: calc(76px * var(--ui-scale))` 滚动区（协同 `workspace.03a-editor-preview.css` 短容器规则），实机确认 1024×760 @ 125% 双分屏内表头、两行数据、三行公式提示与分页栏（`Previous 1 / 9 Next`）零裁切完整可滚达（`pagerBottom: 371 === paneBottom: 371`）。

### 审计 E：确认态文案时态、焦点归源与产物空间响应阈值（`BZ-03`, `BZ-04`, `BZ-05`, `BZ-06`）
- **`BZ-03`**：在 `en-US.json` / `zh-CN.json` 新增前瞻语义词条 `work_ledger.archive_mission_confirm_effect`，由 `app/ledger-missions.ts:380` 使用；`work_ledger.archived_mission_readonly` 仅保留给已归档只读横幅（全仓检查确认无其他确认框误用只读横幅）。
- **`BZ-04`**：在 `app/ledger-item-actions.ts` 中仅当 `activeBefore` 真实来自聊天头部时才记录 `headerTrigger`；在 `work-ledger/model.ts`、`work-ledger/row-actions.ts` 与 `app/ledger-missions.ts` 传递来源行的 `returnFocusTarget`（优先返回触发行的 `[data-ui="work-row-actions-menu-trigger"]`，回退至该行主按钮 `getMainButton()`），并让 `archiveWorkLedgerMission` 返回 `Promise<boolean>`（取消返回 `false`）避免取消时误触发 `onArchiveSettled`。
- **`BZ-05`**：在 `services/rsi-dock-control.ts` 记录每次打开自进化面板的真实入口来源（`"sidebar" | "header"`，由 `SidebarEvolution.tsx`、`ChatHeaderRsiDockToggle.tsx` 显式传入并按 `document.activeElement` 自动推断），并在 `overlay-state.tsx` 关闭回焦时按来源优先级尝试可见可用入口（侧栏打开则优先回到 `[data-ui="work-ledger-rsi"]`，仅在侧栏收起隐藏时回退至头部按钮）。
- **`BZ-06`**：在 `styles/surfaces/artifact-space.css` 提高 `.artifact-space__search` 默认最小宽度至 `calc(272px * var(--ui-scale))` 并在 `@container artifact-space (max-width: 860px)` 下让搜索框独占首行（`flex: 1 1 100%; max-width: none`），使 1024×760 @ 100% 下英文搜索占位符完整展示零截断，三个下拉筛选器成组整齐排布于次行。

---

## 9 项发现处置矩阵

| ID | 级别 | 结论 / 目标文件 | 摘要 |
| --- | --- | --- | --- |
| `BY-01` (+横向) | P2 | `cli/cmd/session.ts`, `cli/interactive/i18n.ts`, `overlay/src/services/rewind.ts`, `i18n/{en-US,zh-CN}.json` | CLI 文本回退预览/执行显式告警部分覆盖度、淘汰计数与未检查点文件；Web UI 回退预览同步列出 `uncheckpointedFiles` |
| `BY-02` | P3 | 架构边界核定（`script/check/routes.ts:17`） | `GET /doc` 与 `GET /ui` 显式位于 `RAW_RUNTIME_ROUTES_WITHOUT_OPENAPI`，属预期自举边界，保持不改动 |
| `BY-03` | P3 | `session/index.ts`, `hooks/index.ts` | `SessionStart` 钩子透传持久化派生谱系（`start_kind`/`parent_session_id`/`fork`），配置错误诊断精确指明无效事件名 |
| `BZ-01` | High | `styles/surfaces/workspace.03b-editor-code.css` | 短窄双分屏 Markdown Split 保留源码可读视口最小高度（`64px * var(--ui-scale)`）并隐藏短容器非关键语言状态条，实机源码区高度 140px、预览区 90px |
| `BZ-02` | High | `styles/surfaces/workspace.03b-editor-code.css` | 分屏表格体最小高度提升至 `224px * var(--ui-scale)`（冲突态 `244px`）并收紧短容器单行滚动工具条，1024×760 @ 125% 下分页栏（`Previous 1 / 9 Next`）零裁切完整可滚达 |
| `BZ-03` | Medium | `app/ledger-missions.ts`, `i18n/{en-US,zh-CN}.json` | 运行中多步任务归档确认弹窗改用前瞻结果文案，不再在确认前宣称“已归档” |
| `BZ-04` | Medium | `app/ledger-item-actions.ts`, `app/ledger-missions.ts`, `components/work-ledger/{model,row-actions}.ts` | 侧栏任务行归档确认按 Esc 取消后精准回焦至原侧栏行操作按钮，不再跳至顶部聊天标题栏 |
| `BZ-05` | Medium | `services/rsi-dock-control.ts`, `app/overlay-state.tsx`, `components/{SidebarEvolution,ChatHeaderRsiDockToggle}.tsx` | 按真实打开入口记录自进化面板回焦目标，从侧栏打开后关闭精准返回 `[data-ui="work-ledger-rsi"]` |
| `BZ-06` | Low | `styles/surfaces/artifact-space.css` | 提高产物空间搜索框最小宽并在 `<= 860px` 容器独行展宽，消除 1024×760 @ 100% 英文占位符词中截断 |

---

## 验证计划

1. **后端正向契约测试**（`packages/opencorvus/test/harness-slices-by-bz-astra-remediation.test.ts`）：
   - `BY-01`：验证 `formatSessionRewindText` 在 `completeness: "partial"`（含普通部分覆盖、`evictedCount > 0`、`uncheckpointedFiles` 路径）的预览与执行模式下均输出 EN/ZH 告警与路径清单。
   - `BY-03`：验证真实 `Session.fork()` 触发的 `SessionStart` 钩子收到 `start_kind: "fork"` 与 `fork.source_session_id` / `boundary_mode` / `fork_point_message_id`；验证非法钩子事件名 `SessionFork` 触发精确含 `SessionFork[*]` 的配置错误诊断且不泄露命令/宿主机路径。
2. **Overlay 纯逻辑正向测试**（`packages/overlay/test/slices-by-bz-coherence.test.ts`，零 UI 自动化测试）：
   - 验证 `formatSessionRewindPreviewMessage` 展示 `uncheckpointedFiles` 列表；验证 `services/rsi-dock-control.ts` 入口来源记忆与关闭回焦优先级。
3. **静态门禁与构建**：运行定向 `bun test`、`check:i18n`、`check:css-tokens`、双端 `typecheck`、`check:module-topology`、`check:architecture-index`、`api:routes-check -- --treeish HEAD`、`docs:check -- --treeish HEAD` 及 `bun run --cwd packages/overlay build:vite`。
4. **可见有头 Chrome 实机视觉复核**（Node.js Playwright `headless: false`，隔离端口 `18706`/`18707`，字节级验证加载最新生产包哈希，逐张 `read_file` 人工审阅）：
   - `BZ-01` & `BZ-02`：1024×760 @ 125% 双分屏上开 `metrics.csv`（421 行表格模式）、下开 `README.md`（Split 模式），检查中分与 ArrowDown 调整后 Markdown 源码区高度 `> 60px` 可读、表格分页栏（`Previous 1 / 9 Next`）完整可见且可交互。
   - `BZ-03` & `BZ-04`：保持多步任务流式运行，从侧栏行打开归档确认弹窗，分别在 EN/ZH 下核对前瞻文案不含“已归档 / This Mission is archived.”，按 Escape 取消后验证焦点精准回到侧栏该行触发按钮而非 `chat-title-more`。
   - `BZ-05`：1280×800 @ 100% 展开侧栏点击侧栏 Evolution 入口打开自进化面板，点击面板关闭 `×`，验证焦点精准回到 `[data-ui="work-ledger-rsi"]` 且下次 Tab 沿侧栏顺序推进。
   - `BZ-06`：1024×760 @ 100% 英文界面打开 Artifact Space 画廊，验证搜索框展宽、完整占位符无词中截断且筛选器排布整齐。
5. **共享工作区精准分提交与推送 `origin/main`**。

---

## 验证结果与实机证据（Completed）

1. **定向正向契约测试（全部通过）**：
   - `bun test --timeout 60000 packages/opencorvus/test/harness-slices-by-bz-astra-remediation.test.ts`：**2 pass / 0 fail**（14 断言，验证 `BY-01` EN/ZH 预览与执行部分回退告警/淘汰数/未检查点路径清单，以及 `BY-03` 真实 `Session.fork()` 的 `SessionStart` 派生谱系载荷与非法钩子名 `SessionFork[*]` 脱敏诊断）。
   - `bun test --timeout 60000 packages/opencorvus/test/harness-slices-op-remediation.test.ts -t "O-08"`：**1 pass / 0 fail**（确认 `DeclarativeHookBlockedError.toObject()` 安全投影契约无回归）。
   - `bun test --cwd packages/overlay test/slices-by-bz-coherence.test.ts`：**2 pass / 0 fail**（7 断言，纯逻辑验证 Web UI 回退预览展示 `uncheckpointedFiles` 与 `rsi-dock-control` 打开来源回焦优先级）。
2. **静态门禁与生产构建（全部通过）**：
   - `bun run --cwd packages/overlay check:i18n`：通过（2 语言，6107 顶层键，0 缺失/漂移）。
   - `bun run --cwd packages/overlay check:css-tokens`：通过（0 违规）。
   - `bun run --cwd packages/overlay typecheck` & `bun run --cwd packages/opencorvus typecheck`：双端 **0 错误**。
   - `bun run check:module-topology`：通过（2168 模块，0 循环依赖）。
   - `bun run check:architecture-index`：通过（21 架构文档，100 本地目标全验证）。
   - `bun run --cwd packages/overlay build:vite`：成功构建生产包 `assets/main-Ck1CG6gq.js`。
3. **可见有头 Chrome 实机视觉复核（全部 6/6 通过，7 张高分辨率截图人工审阅）**：
   - 隔离端口 `18706`（OpenCorvus 服务）/`18707`（流式 Mock 大模型服务，7 次调用 **0 非流式**），页面错误 `0`、控制台错误 `0`，字节级核验加载最新构建包 `assets/main-Ck1CG6gq.js`（`servedBundle === distBundle`）。
   - **`BZ-01`（PASS）**：1024×760 @ 125% 双分屏下 `README.md` Split 源码视口实测 `editorViewHeight: 140px`、预览区 `previewHeight: 90px`，源码行与渲染标题/正文同时清晰可读（`03-bz01-bz02-dual-split-125.png`、`04-bz01-bz02-after-pane-scroll.png`）。
   - **`BZ-02`（PASS）**：1024×760 @ 125% 双分屏上栏 421 行 `metrics.csv` Table 模式下，单行可滚动工具栏、粘性表头、2 行数据、3 行完整公式安全提示与底部分页栏 `Previous 1 / 9 Next` 经外层 `.file-editor-pane` 滚动完整可见、0px 裁切（`pagerTop: 324`, `pagerBottom: 371 === paneBottom: 371`，`04-bz01-bz02-after-pane-scroll.png`）。
   - **`BZ-03`（PASS）**：流式运行中多步任务 `Regional launch` 在 EN 与 ZH 下均弹出前瞻结果文案（`"Archiving will stop active work and move this Mission to Archived..."` / `"归档将停止当前运行中的工作，并将此多步任务移至已归档..."`），不再在确认前宣称已归档（`05-bz03-archive-confirm-en.png`、`07-bz03-archive-confirm-zh.png`）。
   - **`BZ-04`（PASS）**：从侧栏任务行菜单打开归档确认弹窗并按 Escape 取消后，焦点精准回到该侧栏行 `[data-ui="work-row-actions-menu-trigger"]`（`inSidebarRow: true`, `isChatHeaderMore: false`，`06-bz04-archive-cancel-focus-en.png`）。
   - **`BZ-05`（PASS）**：1280×800 @ 100% 从侧栏自进化入口打开面板后点击关闭按钮，焦点精准返回侧栏 `[data-ui="work-ledger-rsi"]`（`02-bz05-rsi-return-focus-sidebar.png`）。
   - **`BZ-06`（PASS）**：1024×760 @ 100% 英文界面 Artifact Space 搜索框独行展宽至 `690px`（占位符宽度 `242px`，0 截断），三枚下拉筛选器整齐排布次行（`01-bz06-space-search-unclipped.png`）。
   - 清理确认：隔离端口 `18701`–`18707` 零残留监听进程。
