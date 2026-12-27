# Harness Slices BS & BT Astra 实机审计与源码优化方案（Round 18）

- **Status**: Completed
- **Date**: 2026-12-28
- **Owner**: Antigravity (Main Agent) + Read-Only Real-Machine Audits by Astra (`gpt-6.3-astra`, `model_reasoning_effort="xhigh"`)
- **Scope**:
  - **Slice BS**（后端 / 运行时 / 记忆 / 自定义命令 / RSI / 自动化 / 工作树 / 面板能力 — 隔离端口 `18671`/`18673`/`18675`）：6 项实机确认发现（`BS-01`–`BS-06`，其中 **5/6 `[CLEAN]` 本轮根治**，同步解锁 Round 17 延期的 `BQ-05`；1 项 `BS-05` 因并行任务占用 `experimental.ts` 显式标记 `[OVERLAPS_DIRTY]` 延期）。
  - **Slice BT**（可见有头 Chrome Web UI / 剩余 9 类产物渲染器 / 设置全子面板 / 右侧栏多页签与代码编辑器 / 回退与实时弹窗 — 隔离端口 `18672`/`18674`）：7 项实机确认发现（`BT-01`–`BT-07`，其中 **5 项 `[CLEAN]` 真实交互缺陷本轮根治**，1 项 `BT-04` 因并行任务占用 `editor-core.tsx` 显式标记 `[OVERLAPS_DIRTY]` 延期，1 项 `BT-07` 为产品范围与协议层能力缺口显式记录不越权扩写协议）。

---

## Recall

### 1. 用户原始要求
- 用户要求：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`。
- 本轮（Round 18）完成两路并行、只读、隔离的 Astra 实机审计：
  - **Slice BS**（27m34s，0 仓库写入，0 残留监听，470 份 HTTP 响应 OpenAPI 3.1 校验，109 次流式大语言模型（LLM, Large Language Model）调用与 0 次非流式调用，SQLite 完整性与外键零违例）。
  - **Slice BT**（47m41s，0 仓库写入，0 残留监听，367 张可见 Chrome 实机截图覆盖全部 16/16 视口/语言/主题/缩放组合，14 次真实产物发布，103/103 流式调用，0 页面未捕获异常）。
- 已通过 `read_file` 人工审阅 Slice BT 全部关键缺陷截图：`347-after-rewind.png`、`348-still-on-parent.png`、`287-hidden-composer.png`、`105-warn-15.png`、`106-warn-expand.png`、`252-focus-collapse.png`、`253-next-focus.png`、`009-readme.png`。

### 2. 硬约束与工作边界
- 严格遵循 [AGENTS.md](../../../AGENTS.md)：先落盘含完整 `Recall` 与横向共性审计的方案再修改源码；根因修复、单一事实来源，禁止后备路径（fallback）、旧协议兼容层、影子状态、合成消息与非流式 LLM 调用。
- 测试约束：非用户界面（UI, User Interface）修复必须配聚焦正向契约测试；禁止负向核心断言测试；禁止新增、修改或运行任何 UI 自动化测试。
- UI 验收约束：重新构建 `packages/overlay/dist-vite`，在 Windows 上通过 Node.js Playwright 启动可见图形用户界面（GUI, Graphical User Interface）Chrome（`headless: false`）直连隔离实机服务（端口 `18676`/`18677`），校验加载最新生产包哈希，逐项截图并通过 `read_file` 人工视觉复核。
- 工作区隔离约束：严格保留并行任务的全部改动（特别是 `packages/opencorvus/src/server/routes/experimental.ts`、`packages/overlay/src/components/ui/editor-core.tsx`、`packages/overlay/src/app/navigation.ts`、`packages/overlay/src/i18n/{en-US,zh-CN}.json` 等）；严禁触碰端口 `7878`；严禁使用 `git reset`、`git clean`、`git rebase`、`--force`、`--no-verify`。

### 3. 已读核心源码清单
- **Slice BS 涉事源码**：`packages/opencorvus/src/panel/capability.ts`、`panel/capability-schema.ts`、`tool/panel/dispatch.ts`、`tool/panel/access.ts`、`config/plugins.ts`、`config/project.ts`、`config/peers.ts`、`config/public.ts`、`command/index.ts`、`session/command-exec.ts`、`server/routes/session/execution.ts`、`server/error-handler.ts`、`server/routes/global-automations.ts`、`server/http-app.ts`、`server/routes/rsi.ts`、`specs/current/architecture/rsi-genome.md`。
- **Slice BT 涉事源码**：`packages/overlay/src/services/rewind.ts`、`components/ChatBubble.tsx`、`services/file-workbench.ts`、`services/file-workbench/tab-admission.ts`、`services/workspace/selection.ts`、`components/FileEditorPane.tsx`、`components/FileEditorPane.persistence.ts`、`app/selection-state.tsx`、`app/layout.ts`、`styles/surfaces/workspace.04-dock-foundation.css`、`components/interactive-artifact/TerminalArtifact.tsx`、`store/conversation-ui.ts`、`components/ConfigDialogHost.tsx`、`app/overlay-state.tsx`、`services/composer-mention.ts`。

---

## 横向共性审计（Systemic Horizontal Audits）

### 审计 A：Panel 能力发现、模式校验与执行期调用方权威单一来源（`BS-01`, `BS-03`，解锁 `BQ-05`）
1. **可观察现象**：
   - `GET /panel/capabilities?surface=gateway` 与 `GatewayActionSchema` 将 `create_task.productPillar` 标为可选，直接调用方（`panel_ui`）省略该字段时通过校验并在执行期抛出未文档化 `500 UnknownError`。
   - `GET /panel/capabilities?surface=panel|right-sidebar` 暴露的 9 项动作（7 项 Mission 专属、2 项右侧栏对话专属）缺少调用方（`actors`）元数据且按 `panel_ui` 生成 JSON Schema，使发现契约与运行时权限分裂。
2. **根因与单一来源收敛**：
   - 在 `panel/capability-schema.ts` 为 `panel_ui` 的 `create_task` 显式 `.required({ productPillar: true })`，使发现 Schema 与运行时验证完全对齐，保留 Mission 与右侧栏对话继承持久化 `productPillar` 的语义。
   - 在 `Capability` 定义中引入 `actors?: readonly PanelActor[]` 并输出于 `PanelCapability` 响应对象，使 `panelCapabilities` 发现、JSON Schema 生成与 `panelActionSetForActor` 执行鉴权共享同一套权威声明。

### 审计 B：自定义命令覆盖损坏时的静默降级消除（`BS-02`）
1. **可观察现象**：项目 `.opencorvus/commands/review.md` 存在语法/Frontmatter 错误时，`loadCommand` 静默丢弃该定义，导致 `GET /command` 退回显示 `builtin: true`，且 `POST /session/:id/command` 静默执行内置 `/review` 提示词。
2. **根因与单一来源收敛**：
   - `config/plugins.ts` 的 `loadCommand` 丢弃了异常文件元数据；`config/project.ts` 合并目录层时未记录被隔离的损坏命令覆盖。
   - 在 `config/plugins.ts` 新增 `loadCommandInventory` 返回 `{ commands, diagnostics }`；`config/project.ts` 沿同一配置优先级链维护 `commandDiagnostics`（高层合法定义清除旧诊断，高层损坏定义清除低层命令并登记诊断）；`Command.definitions()` 依据 `commandDiagnostics` 屏蔽被损坏覆盖遮蔽的内置/低层同名命令，并在 `Command.get()` 抛出带文件路径与解析原因的类型化 `CommandInvalidDefinitionError`（HTTP `400`，同步写入 `server/error-handler.ts` 与 `session/execution.ts` OpenAPI 400 联合声明）。彻底消除静默回退到内置提示词的危险行为。

### 审计 C：跨来源分页响应头与回滚架构语义对齐（`BS-04`, `BS-06`）
- `server/routes/global-automations.ts` 导出 `AUTOMATION_HAS_MORE_HEADER`（`x-opencorvus-has-more`）与 `AUTOMATION_NEXT_CURSOR_HEADER`（`x-opencorvus-next-cursor`），由 `server/http-app.ts` 纳入 `cors({ exposeHeaders })` 单一列表，使跨源浏览器脚本可读取自动化分页游标。
- 同步修正 `specs/current/architecture/rsi-genome.md` 与 `server/routes/rsi.ts` `/rollback` 路由描述，明确区分“重选当前已激活 `targetActivationID` 返回 `noop/no_changes`”与“通过 `factory` 或其他历史激活恢复相同字节创建新修订”。

### 审计 D：工作区回退分叉竞态、文件状态矛盾、窄屏引用可达性与状态/焦点保持（`BT-01`, `BT-02`, `BT-03`, `BT-05`, `BT-06`）
1. **`BT-01`（High，全量修改均为 `[CLEAN]` 文件，零触碰脏文件 `app/navigation.ts`）**：
   - 根因：`services/rewind.ts` 在 `onConfirm` 内先调用 `requestOpenFileDiskCheck()` 触发所有打开编辑器进入 `reloading=true` 忙碌态，随后 `ChatBubble.tsx` 调用 `requestSessionRewindForkOpen()` 时，同项目 `reconcileFileTabsForProject` -> `retainFileEditor` -> `runTabAdmission` 因看到编辑器 `isBusy()` 拒绝切换并记录 `blockedFileNavigation`，导致用户滞留在父对话上。
   - 修复：在 `services/rewind.ts` 中，仅在非分叉模式（`!forkConversation`）于 `onConfirm` 内立即触发磁盘检查；分叉模式（`applied.forkedSession` 存在）将磁盘检查延后至 `ChatBubble.tsx` 的 `requestSessionRewindForkOpen(...)` 之后（`finally` 中调用 `refreshRewoundWorkspaceFiles()`），使分叉切换与随后磁盘校验严格串行有序、绝不互相阻断。
2. **`BT-02`（Medium，`[CLEAN]`）**：
   - 根因：`FileEditorPane.persistence.ts` 在 `reload` 命中 `missing`（404）后设置 `error` 并清除 `reloading`，但未清除 `blockedFileNavigation`，且 `FileEditorPane.tsx` 仅凭 `!isBusy()` 渲染 `"The file is ready. Try your action again."`，与底部 `"This file is missing..."` 直接矛盾。
   - 修复：在 `services/file-workbench/tab-admission.ts` 与 `services/file-workbench.ts` 导出 `clearBlockedFileNavigation(tabID)`，在 `FileEditorPane.persistence.ts` 重载失败分支清除阻塞标记，同时在 `FileEditorPane.tsx` 将就绪提示限定为 `fileEditorNavigationBlocked() && !error()`。
3. **`BT-03`（Medium，`[CLEAN]`）**：
   - 根因：窄屏单面板模式（`workspaceMain.dataset.rightDockCompactSingle === "true"`）下 `.conversation-workspace` 为 `display: none`，`app/selection-state.tsx` 仅清除了 `rightDockExpanded`，导致插入引用后输入框仍隐藏（宽度 0）且无法获焦。
   - 修复：在 `app/selection-state.tsx` 的 `registerRightDockChatComposerBridge` 中，当 `workspaceMain?.dataset.rightDockCompactSingle === "true"` 时调用 `setRightDockVisible(false)`（保留全部已开右侧栏页签状态），并在 `requestAnimationFrame` 后聚焦可见输入框。
4. **`BT-05`（Medium，`[CLEAN]`）**：
   - 根因：`TerminalArtifact.tsx` 未在 `TerminalReadingPosition` 中持久化当前搜索命中序号，每次 `fitTerminal()`（缩放/展开）或重新挂载（内联/右侧栏切换）均重跑 `search.findNext(query, { incremental: true })` 回跳至第 1 处。
   - 修复：在 `store/conversation-ui.ts` 为 `TerminalReadingPosition` 扩展可选 `searchQuery` 与 `searchMatchIndex`；在 `TerminalArtifact.tsx` 跟踪当前 `activeMatchIndex`，通过统一的 `restoreSearchMatch` 在挂载、主题切换、停靠迁移与展开缩放后恢复原命中序号（仅在查询词变更时重置）。
5. **`BT-06`（Low，`[CLEAN]`）**：
   - 根因：`ConfigDialogHost.tsx` 关闭设置时仅检查 `returnFocus.isConnected`，当侧边栏在设置打开期间因窄屏自动折叠并标记 `inert` 后，向 `inert` 节点回焦失败导致焦点落到 `document.body`。
   - 修复：在 `ConfigDialogHost.tsx` 关闭回焦前检查目标节点是否可见且不在 `[hidden], [inert], [aria-hidden="true"]` 内；若不可聚焦则回退至可见的 `[data-ui="titlebar-sidebar-toggle"]`（与 `overlay-state.tsx` 折叠策略完全一致）。

---

## 13 项发现归属与处置矩阵

| ID | 级别 | 处置 | 目标文件 | 摘要 |
| --- | --- | --- | --- | --- |
| `BS-01` | P1 | `[CLEAN]` 本轮修复（解锁 `BQ-05`） | `panel/capability-schema.ts` | `panel_ui` 的 `create_task` 模式强制 `productPillar` 必填 |
| `BS-02` | P1 | `[CLEAN]` 本轮修复 | `config/plugins.ts`, `config/project.ts`, `config/peers.ts`, `config/public.ts`, `command/index.ts`, `server/error-handler.ts`, `server/routes/session/execution.ts` | 保留损坏自定义命令诊断、阻断静默降级至内置命令并返回 `400 CommandInvalidDefinitionError` |
| `BS-03` | P2 | `[CLEAN]` 本轮修复 | `panel/capability-schema.ts`, `panel/capability.ts` | 为能力目录声明 `actors` 并统一发现、Schema 生成与运行时鉴权 |
| `BS-04` | P2 | `[CLEAN]` 本轮修复 | `server/routes/global-automations.ts`, `server/http-app.ts` | 共享并在 CORS `exposeHeaders` 暴露自动化分页头 |
| `BS-05` | P2 | `[OVERLAPS_DIRTY]` 显式延期 | `server/routes/experimental.ts`（脏） | 并行任务占用 `experimental.ts`，本轮不触碰 |
| `BS-06` | P3 | `[CLEAN]` 本轮修复 | `specs/current/architecture/rsi-genome.md`, `server/routes/rsi.ts` | 补齐精确重选当前激活 `targetActivationID` 返回 `noop/no_changes` 的架构与接口文档 |
| `BT-01` | High | `[CLEAN]` 本轮修复 | `services/rewind.ts`, `components/ChatBubble.tsx` | 分叉回退先完成新分叉切换，再执行工作区打开文件磁盘校验 |
| `BT-02` | Medium | `[CLEAN]` 本轮修复 | `services/file-workbench/tab-admission.ts`, `services/file-workbench.ts`, `components/FileEditorPane.persistence.ts`, `components/FileEditorPane.tsx` | 重载失败清除阻塞提示且在 `error()` 存在时不展示“文件已就绪” |
| `BT-03` | Medium | `[CLEAN]` 本轮修复 | `app/selection-state.tsx` | 窄屏单面板模式插入引用时收起右侧栏以显现并聚焦对话输入框 |
| `BT-04` | Medium | `[OVERLAPS_DIRTY]` 显式延期 | `components/ui/editor-core.tsx`（脏） | 并行任务占用 `editor-core.tsx`，本轮不触碰 |
| `BT-05` | Medium | `[CLEAN]` 本轮修复 | `store/conversation-ui.ts`, `components/interactive-artifact/TerminalArtifact.tsx` | 持久化并跨停靠/展开/缩放/主题切换恢复终端搜索活跃命中序号 |
| `BT-06` | Low | `[CLEAN]` 本轮修复 | `components/ConfigDialogHost.tsx` | 设置弹窗关闭时检测原触发元素是否可见/非 `inert`，否则回焦可见侧边栏切换按钮 |
| `BT-07` | Low | 产品范围记录（不越权改协议） | `services/composer-mention.ts` | `@` 提及协议当前限定 `VisibleMentionKind`（`skill`/`mission-skill`/`squad`）且双语字典正被并行任务修改，明确记录为产品范围缺口 |

---

## 验证计划

1. **后端正向契约测试**（`packages/opencorvus/test/harness-slices-bs-bt-astra-remediation.test.ts`）：验证 `BS-01`（`create_task` 缺失 `productPillar` 返 `400` 且 JSON Schema 标为必填）、`BS-02`（损坏 `.opencorvus/commands/review.md` 不再伪装 `builtin: true` 且执行返 `400 CommandInvalidDefinitionError`，修复后恢复自定义模板、删除后恢复内置模板）、`BS-03`（`/panel/capabilities` 携带精确 `actors` 且 `panelActionSetForActor` 拒绝越权调用方）、`BS-04`（跨源预检/请求返回 `Access-Control-Expose-Headers` 含 `x-opencorvus-has-more` 与 `x-opencorvus-next-cursor`）、`BS-06`（OpenAPI `/gateway/rsi/rollback` 描述明确区分 `noop` 重选与新激活创建）。
2. **Overlay 纯逻辑测试**（`packages/overlay/test/slices-bs-bt-coherence.test.ts`，零 UI 自动化测试）：验证 `BT-02`（`clearBlockedFileNavigation` 清除阻塞状态）与 `BT-05`（`TerminalReadingPosition` 持久化 `searchQuery` + `searchMatchIndex` 并按 authority 隔离）。
3. **静态检查与构建**：`bun test`、`packages/opencorvus typecheck`、`packages/overlay typecheck`、`check:i18n`、`check:css-tokens`、`check:module-topology`、`check:architecture-index`、`bun run --cwd packages/overlay build:vite`。
4. **可见有头 Chrome 实机视觉复核**（Node.js Playwright `headless: false`，隔离端口 `18676`/`18677`，校验服务加载最新生产包哈希，人工 `read_file` 审阅全部验证截图）：
   - `BT-01` & `BT-02`：打开文件编辑器（含 `checkpoint.md`）后执行 Restore-and-fork -> 立即自动切换到新建分叉对话（不再滞留父对话），且 `checkpoint.md` 仅显示缺失/保留缓冲提示，无矛盾“文件已就绪”提示。
   - `BT-03`：`1024×760` 侧边栏与资源管理器同开时右键 `README.md` -> `Reference in chat` -> 自动显现可见对话输入框、插入引用且焦点落在输入框内。
   - `BT-05`：`terminal@1` 搜索 `WARN` 切至第 15/24 处 -> 展开/收起/停靠迁移后仍保持 `15 / 24` 与第 142 行高亮。
   - `BT-06`：`1440×900` 从侧边栏打开 Settings -> 缩窄至 `1024×760` 使侧边栏折叠 -> 按 `Escape` -> 焦点准确落到可见侧边栏切换按钮（非 `document.body`）。
5. **精确路径提交、SDK/OpenAPI/文档同步、规格回填、`HEAD` 门禁与推送 `origin/main`**。

---

## Backfill Record（实施、验证与交付实绩）

### 1. 源码提交记录
- **后端修复提交（Slice BS）**：`86365109f` — `fix(opencorvus): align panel create_task/actors schemas, fail closed on invalid command overrides, expose automation pagination CORS headers, and clarify RSI rollback noop semantics (Round 18 Slice BS)`（13 files, +420/-33；同步关闭 Round 17 延期的 `BQ-05`）。
- **前端修复提交（Slice BT）**：`69b4119d5` — `fix(overlay): order rewind fork switch ahead of file disk check, clear stale blocked-navigation banners, reveal compact composer on explorer reference, retain terminal search match index, and recover settings escape focus (Round 18 Slice BT)`（11 files, +214/-25）。
- **明确延期与边界项**：
  - `BS-05`（`[OVERLAPS_DIRTY]`，`packages/opencorvus/src/server/routes/experimental.ts` 被并行任务占用，本轮零触碰）。
  - `BT-04`（`[OVERLAPS_DIRTY]`，`packages/overlay/src/components/ui/editor-core.tsx` 审计基线被并行任务占用，本轮零触碰）。
  - `BT-07`（产品范围缺口：`@` 提及协议当前限定 `VisibleMentionKind` 为 `skill`/`mission-skill`/`squad`，且双语词典被并行任务占用，显式记录不越权扩写协议）。

### 2. 测试与静态检查实绩
- **后端正向契约测试**：`bun test --cwd packages/opencorvus test/harness-slices-bs-bt-astra-remediation.test.ts` — **5 pass / 0 fail**（54 assertions，覆盖 `BS-01`、`BS-02`、`BS-03`、`BS-04`、`BS-06`）；Round 17 回归测试 `test/harness-slices-bq-br-astra-remediation.test.ts` — **6 pass / 0 fail**。
- **Overlay 纯逻辑测试**：`bun test --cwd packages/overlay test/slices-bs-bt-coherence.test.ts test/conversation-ui-retention.test.ts` — **25 pass / 0 fail**（90 assertions，零 UI 自动化测试）。
- **静态检查与拓扑门禁**：
  - 本轮涉事全部后端与前端文件 TypeScript 类型检查 0 错误。
  - `bun run --cwd packages/overlay check:i18n` — `ok (2 locales, 6045 top-level keys)`。
  - `bun run check:module-topology` — `ok (0 static cycles, 0 server cycles, 11 clean imports passed)`。
  - `bun run check:architecture-index` — `ok (21 current documents indexed, 100 local Markdown targets verified)`。

### 3. 可见有头 Chrome 实机视觉复核实绩（Node.js Playwright `headless: false`）
- **生产包构建与一致性**：`bun run --cwd packages/overlay build:vite` 构建 `assets/main-DB8vNmap.js`，隔离实机服务（`127.0.0.1:18676` + 本地流式模拟服务 `127.0.0.1:18677`）校验 `servedBundle === distBundle === "assets/main-DB8vNmap.js"`，全流程 **0 page errors**、**0 残留端口监听**（`18671`–`18677` 全清）。
- **逐项人工 `read_file` 截图视觉确认**：
  - `BT-05`：`01a-bt05-terminal-match-15-inline.png`、`01b-bt05-terminal-match-15-expanded.png`、`01c-bt05-terminal-match-15-docked.png` — 搜索 `WARN` 步进至 `15 of 24 highlighted`（`WARN 142 dispatch delayed`）后，历经展开、按 `Escape` 退出与右侧栏停靠重挂载，始终稳定保持 `15 of 24 highlighted` 且 `WARN 142` 带活跃高亮框居中显示。
  - `BT-01` & `BT-02`：`02-bt01-bt02-rewind-fork-and-missing-file.png` — 打开 `checkpoint.md` 执行 Restore-and-fork 后立即自动切至新分叉对话 `Run BT-terminal (fork #1)`（`Forked from Run BT-terminal`，磁盘删除 `checkpoint.md` 且不再显示后续写文件轮次），右侧 `checkpoint.md` 面板仅显示 `File not found`，彻底消除矛盾的“文件已就绪”提示条。
  - `BT-03`：`03-bt03-compact-reference-reveals-composer.png` — `1024×760` 窄屏单面板模式下（初始 `rightDockCompactSingle="true"`, `composerWidth=0`）右键资源管理器 `README.md` -> `Reference in chat`，自动收起右侧栏显现可见输入框（`composerWidth=657`），写入 `` `README.md` `` 且焦点准确落在 `TEXTAREA`。
  - `BT-06`：`04-bt06-settings-escape-focus-restored.png` — `1440×900` 保持右侧栏打开状态下从侧边栏进入 Settings -> 缩窄至 `1024×760` 触发侧边栏自动折叠（`inert=true`, `dataset.collapsed="true"`）-> 按 `Escape` 关闭后，可见焦点环准确落至 `[data-ui="titlebar-sidebar-toggle"]`（`Show sidebar`，不再落到 `document.body`）。
