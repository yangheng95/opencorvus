# Harness Slices BU & BV Astra 实机审计与源码优化方案（Round 19）

- **Status**: Completed
- **Date**: 2026-12-28
- **Owner**: Antigravity (Main Agent) + Read-Only Real-Machine Audits by Astra (`gpt-6.3-astra`, `model_reasoning_effort="xhigh"`)
- **Scope**:
  - **Slice BU**（后端 / Windows 文件工作台与快照检索 / 伪终端（PTY, Pseudo-Terminal）/ Work-Ledger / Quicknotes / Usage / 导入导出 / Artifact Space / Mission / 命令行接口（CLI, Command-Line Interface）/ 代理客户端协议（ACP, Agent Client Protocol）/ Provider & Config — 隔离端口 `18681`/`18683`/`18685`）：5 项实机确认发现（`BU-01`–`BU-05`，其中 **3 项 `[CLEAN]` 本轮全部根治**；`BU-01` 已在并发主线修复并经重载复验通过；`BU-04` 因并行任务占用 `right-sidebar-conversation.ts` 与 `session/lifecycle.ts` 显式标记 `[OVERLAPS_DIRTY]` 延期）。
  - **Slice BV**（可见有头 Chrome Web 用户界面（UI, User Interface）— Missions 工作区 / Artifact Space / Scheduled 定时任务 / Expert Squads / Evolution 自进化 / Mailbox & Archive / Command Palette / Quick Open / Workspace Search / 实时终端 / 右侧分屏工作台 — 隔离端口 `18682`/`18684`）：7 项实机确认发现（`BV-01`–`BV-07`，其中 **6 项 `[CLEAN]` 全部根治**含 1 项高危终端误抢焦点缺陷；`BV-04` 因并行任务占用 `ArtifactSpace.gallery.ts` 显式标记 `[OVERLAPS_DIRTY]` 延期）。

---

## Recall

### 1. 用户原始要求
- 用户要求：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`。
- 本轮（Round 19）完成两路并行、只读、隔离的 Astra 实机深度审计：
  - **Slice BU**（31m57s，0 仓库写入，0 残留监听与进程，343 份 HTTP 响应跨 92 个 OpenAPI 3.1.1 操作校验，81/81 全流式大语言模型（LLM, Large Language Model）调用与 0 非流式调用，SQLite `PRAGMA integrity_check` 与 `PRAGMA foreign_key_check` 均通过）。
  - **Slice BV**（44m02s，0 仓库写入，0 残留监听与进程，432 张可见 Chrome 实机截图覆盖全部 16/16 视口/语言/主题/缩放组合，84/84 全流式模型调用，0 页面未捕获异常）。
- 已通过 `read_file` 人工审阅 Slice BV 全部关键缺陷截图：`431-d-proof.png`、`421-d-max-board.png`、`419-d-rsi.png`、`427-d-minimum.png`、`418-d-archive-tab.png`、`423-d-forward.png`、`416-d-unpin.png`。

### 2. 硬约束与工作边界
- 严格遵循 [AGENTS.md](../../../AGENTS.md)：先落盘含完整 `Recall` 与横向共性审计的方案再修改源码；根因修复、单一事实来源，禁止后备路径（fallback）、旧协议兼容层、影子状态、合成消息与非流式 LLM 调用。
- 测试约束：非 UI 修复必须配聚焦正向契约测试；过期测试按当前契约更新；禁止负向核心断言测试；禁止新增、修改或运行任何 UI 自动化测试。
- UI 验收约束：重新构建 `packages/overlay/dist-vite`，在 Windows 上通过 Node.js Playwright 启动可见图形用户界面（GUI, Graphical User Interface）Chrome（`headless: false`）直连隔离实机服务（端口 `18686`/`18687`），校验加载最新生产包哈希，逐项截图并通过 `read_file` 人工视觉复核。
- 工作区隔离约束：严格保留并行任务的全部改动（特别是 `ArtifactSpace.gallery.ts`、`right-sidebar-conversation.ts`、`session/lifecycle.ts`、`error-handler.ts`、`en-US.json`/`zh-CN.json` 等）；严禁触碰端口 `7878`；严禁使用 `git reset`、`git clean`、`git rebase`、`--force`、`--no-verify`。

### 3. 已读源码与全仓检索结果
- **Slice BU 涉事源码与测试**：`packages/opencorvus/src/util/log.ts`、`provider/models.ts`、`flag/flag.ts`、`cli/network.ts`、`cli/cmd/serve-impl.ts`、`cli/cmd/acp.ts`、`cli/index.ts`、`cli/error.ts`、`packages/web/src/content/docs/reference/env.mdx`、`packages/web/src/content/docs/zh-cn/reference/env.mdx`、`packages/opencorvus/test/security/multi-os-storage-permissions.test.ts`、`test/server-resource-usage.test.ts`、`test/cli/network-options.test.ts`。
- **全仓检索核实**：
  - `dev.log` 仅出现于 `src/util/log.ts:135` 与上述 2 份旧测试，全仓无其他硬编码依赖。
  - `OPENCORVUS_MODELS_URL` 仅出现于 `src/flag/flag.ts:51`、`src/provider/models.ts:215`、双语 `env.mdx:56` 与 3 份脚本环境变量白名单，无任何基础路径（base-only）强制假设。
  - `resolveNetworkOptions` 仅由 `cli/cmd/serve-impl.ts:279` 与 `cli/cmd/acp.ts:64` 调用。
- **Slice BV 涉事源码**：`packages/overlay/src/components/terminal/pane-state.ts`、`components/terminal/controller.ts`、`components/terminal/views.tsx`、`components/quick-open-controller.ts`、`components/App.tsx`、`app/overlay-state.tsx`、`app/layout.ts`、`app/ledger-missions.ts`、`app/artifact-space-actions.ts`、`app/dock.ts`、`styles/surfaces/workspace.04-dock-foundation.css`、`styles/surfaces/workspace.05-dock-tabs.css`、`styles/surfaces/mission-board.01-board.css`、`styles/surfaces/workspace.08-split-controls.css`、`styles/surfaces/workspace.02-editor-shell.css`、`components/right-dock/split-interactions.ts`、`components/right-dock/views.body.tsx`、`components/work-ledger/views.tsx`、`services/config-dialog-control.ts`、`components/ConfigDialogHost.tsx`、`components/settings/ExpertSquadMarketPreview.tsx`、`styles/surfaces/settings.11-appearance-market.css`。

---

## 横向共性审计（Systemic Horizontal Audits）

### 审计 A：多进程并发运行下的日志生命周期隔离（`BU-02`）
1. **可观察现象**：开发模式下 `serve` 正在运行并向 `dev.log` 写入诊断日志时，同一隔离主目录执行任意只读 CLI 命令（如 `debug paths`），会导致 `dev.log` 被截断清空，丢失 446 行在线服务日志。
2. **数据与控制流根因**：`src/util/log.ts:135-138` 在 `options.dev` 下使用进程共享的固定文件名 `dev.log`，且新进程启动时 `logpath` 为空字符串，必经 `fs.writeFile(nextLogPath, "")` 分支截断运行中服务的日志文件；同时 `cleanup()` 在按 `KEEP_SEGMENTS` 淘汰历史文件时未跳过仍存活同伴进程（peer PID）正在写入的活动日志。
3. **单一事实来源收敛**：统一开发与生产模式为同一套按进程与代数命名的日志文件机制（`${timestamp}-${process.pid}-${generation}.log`），删除共享 `dev.log` 特判分支；并在 `cleanup()` 中通过 `process.kill(pid, 0)` 保护存活同伴进程的日志文件免被误删，同时兼容 Windows 并发占用错误（`EBUSY`/`EPERM`）。同步按新契约更新 2 份断言旧 `dev.log` 命名的测试文件。

### 审计 B：外部配置契约与命令行诊断一致性（`BU-03`, `BU-05`）
1. **`BU-03`（`OPENCORVUS_MODELS_URL`）**：`provider/models.ts` 将默认值设为无路径根地址 `"https://models.dev"` 并在 `refresh()` 无条件拼接 `/api.json`，导致用户配置完整目录端点（如 `http://127.0.0.1:18685/api.json`）时请求 `/api.json/api.json` 返回 `404`。收敛为单一明确契约：`OPENCORVUS_MODELS_URL` 即完整模型目录 JSON URL，默认值为 `"https://models.dev/api.json"`；将 `Flag.OPENCORVUS_MODELS_URL` 改为动态读取 getter，`Models.catalogUrl()` 返回单一完整 URL 用于请求与错误来源标注，并同步明确中英双语 `env.mdx` 文档，不引入猜测式重试或双路径兼容。
2. **`BU-05`（CLI 监听选项校验顺序与错误类型）**：`cli/cmd/serve-impl.ts` 在调用 `resolveNetworkOptions(args)` 之前就在 stdout 打印未加密启动警告，且 `cli/network.ts` 抛出未类型化 `Error` 导致 `cli/index.ts` 输出误导性的 `Unexpected error. See the log at ...`。在 `cli/network.ts` 导出 `InvalidNetworkOptionError`（`CliInvalidNetworkOptionError`），接入 `cli/error.ts` `FormatError`，并在 `serve-impl.ts` 先完成 `resolveNetworkOptions(args)` 再输出启动警告，使 `serve` 与 `acp` 遵循同一校验与诊断契约。

### 审计 C：跨分屏焦点所有权与弹窗关闭焦点交接（`BV-01`, `BV-06`, `BV-07`）
1. **`BV-01`（High — Quick Open 选文件后键盘输入落入 PowerShell）**：
   - 根因：分屏中终端面板从主槽切换至次槽重挂时触发 `terminal/controller.ts:252` 的副作用；`pane-state.ts:115-125` 的 `captureFocusOwner()` 允许任意原本非终端元素在弹窗卸载瞬间短暂回落到 `document.body` 时即授权 `pane.terminal.focus()`，抢占了本属于 Quick Open 下一帧文件编辑器的焦点（而显式打开终端已有 `app/dock.ts:154` 的 `scheduleTerminalFocus` 负责）。
   - 收敛：在 `pane-state.ts` 中要求 `captureFocusOwner()` 仅当原焦点 `original` 已属于当前终端（`pane.root` 或 `props.toolbar`）时才允许被动恢复终端焦点；显式点击 `.terminal-panel__stage` 走独立 `focusTerminal()`；同时在 `quick-open-controller.ts` 的 `scheduleEditorFocusHandoff` 中仅因真实用户介入事件（捕获期 `pointerdown`/`keydown`）取消交接，杜绝后台面板副作用劫持编辑器输入。
2. **`BV-06`（Low — `More -> Archive/About` 焦点丢失至 `document.body`）**：
   - 根因：`work-ledger/views.tsx` 在下拉菜单 `onSelect` 内直接打开 Settings，`ConfigDialogHost.tsx` 记下即将卸载的菜单项并仅做一次 microtask 聚焦，随后 Kobalte 下拉菜单关闭并尝试回焦已 `inert` 的触发按钮，反而把焦点打落到 `document.body`。
   - 收敛：在 `services/config-dialog-control.ts` 支持 `openConfigDialog(section, { returnFocus })`；在 `work-ledger/views.tsx` 的 `More` 菜单通过 `onCloseAutoFocus` 阻止菜单抢焦并传入稳定的 `More` 按钮作为返回目标；在 `ConfigDialogHost.tsx` 消费显式返回目标并在打开后补充 `requestAnimationFrame` 兜底确认焦点落入设置页搜索框。
3. **`BV-07`（Low — 专家团市场预览弹窗正向 Tab 跳过滚动描述区）**：
   - 根因：`ExpertSquadMarketPreview.tsx:111` 的滚动正文容器无 `tabIndex={0}`、`role="region"` 与无障碍名称，且未通过 `Dialog` 的 `onOpenAutoFocus` 设定首焦，导致正向 Tab 仅在页脚三个控件循环。
   - 收敛：为 `.expert-squad-market-preview__body` 添加 `tabIndex={0}`、`role="region"`、`aria-label={entry.name || entry.label || entry.id}` 及 `:focus-visible` 焦点环，并通过 `onOpenAutoFocus` 在打开时聚焦该阅读区，保持关闭回焦至原 Details 按钮。

### 审计 D：自进化（RSI）面板与主工作区布局协同、分屏最小可读高度（`BV-02`, `BV-03`, `BV-05`）
1. **`BV-02`（Medium — 展开态 Evolution 遮盖显式主导航）**：
   - 根因：`App.tsx:199` 合并 `rightDockExpanded() || rsiDockExpanded()` 隐藏 `.conversation-workspace`，但主导航切换（Missions、Space、Chats、New chat、切换会话/任务/项目）未收起 `rsiDockExpanded`。
   - 收敛：在 `openMissionBoard()`、`openArtifactSpace()`、`openConversationsSurface()` 内同步 `setRsiDockExpanded(false)`，并在 `overlay-state.tsx` 监听 `[primaryWorkspaceSurface(), boardStore.selectEpoch, launcherHomeActive()]`（`defer: true`）统一收起展开态（保留 Evolution 面板内容与非展开宽度），确保显式主导航即时可见并正确获焦。
2. **`BV-03`（Medium — Evolution 宽度未纳入剩余空间预算且 Missions 头部窄屏不换行）**：
   - 根因：`layout.ts:34-40` 的 `workspacePaneConfig.remainingMinWidth` 仅计入 `rightDockOpen()` 而遗漏 `rsiDockOpen()`，导致 `1024×760 @ 125%` 下左侧栏未自动折叠，Evolution 占去 475px，挤压 Missions 标题成单字竖排且按钮重叠。
   - 收敛：将 `rsiDockOpen()` 的最小宽度计入 `workspacePaneConfig.remainingMinWidth`，在 `renderRsiDockHandleSemantics()` 维护与普通右侧栏一致的 `data-rsi-dock-compact-single`（并在 `applyWindowResize()` 同步调用 `renderRsiDockWidth()`），在 `workspace.04-dock-foundation.css` 补齐对应单面板样式，同时在 `mission-board.01-board.css` 启用容器查询让 `.mission-board__header` 在窄容器内自然堆叠不重叠。
3. **`BV-05`（Medium — 右侧分屏拖至底限隐藏当前选中代码行）**：
   - 根因：`workspace.08-split-controls.css:191-194` 将上下分屏单窗格行高下限硬设为 `120px * var(--ui-scale)`，而 125% 缩放下文件编辑器自身头部/工具栏/面包屑/底栏已占约 `152px`，拖拽至底限时正文区被推到视口之外。
   - 收敛：在 `workspace.08-split-controls.css` 将上下分屏窗格行高下限提升至 `min(42%, calc(220px * var(--ui-scale)))`（配合 `workspace.02-editor-shell.css` 在 `[data-split="true"]` 下允许 `.file-editor-body` 灵活收缩至 `min-height: calc(72px * var(--ui-scale))` 保持内滚而非外溢），并在 `right-dock/split-interactions.ts` 拖拽计算中按实测头部/工具栏/底栏高度加可读行高动态钳制分屏比例。

---

## 12 项发现归属与处置矩阵

| ID | 级别 | 处置 | 目标文件 | 摘要 |
| --- | --- | --- | --- | --- |
| `BU-01` | P1 | 并发主线已修（重载 200 复验通过） | `task-api/retention.ts`（已合入） | 无需重复改动 |
| `BU-02` | P2 | `[CLEAN]` 本轮修复 | `util/log.ts`, `test/security/multi-os-storage-permissions.test.ts`, `test/server-resource-usage.test.ts` | 统一开发/生产按进程命名日志并保护存活同伴进程文件免于截断与误删 |
| `BU-03` | P2 | `[CLEAN]` 本轮修复 | `flag/flag.ts`, `provider/models.ts`, `packages/web/src/content/docs/{,zh-cn/}reference/env.mdx` | `OPENCORVUS_MODELS_URL` 统一为完整目录 JSON URL（默认 `https://models.dev/api.json`） |
| `BU-04` | P2 | `[OVERLAPS_DIRTY]` 显式延期 | `server/routes/right-sidebar-conversation.ts`（脏） | 并行任务占用，本轮不触碰 |
| `BU-05` | P3 | `[CLEAN]` 本轮修复 | `cli/network.ts`, `cli/error.ts`, `cli/cmd/serve-impl.ts` | 先校验网络选项再输出警告，并以 `CliInvalidNetworkOptionError` 清洁展示用法错误 |
| `BV-01` | High | `[CLEAN]` 本轮修复 | `components/terminal/pane-state.ts`, `components/terminal/views.tsx`, `components/quick-open-controller.ts` | 限制终端被动焦点恢复仅限已持有焦点态，防止 Quick Open 选文件后输入劫持至 PowerShell |
| `BV-02` | Medium | `[CLEAN]` 本轮修复 | `app/ledger-missions.ts`, `app/artifact-space-actions.ts`, `app/overlay-state.tsx` | 显式主导航（Missions/Space/Chats/New chat/切换项目会话）自动收起展开态 Evolution |
| `BV-03` | Medium | `[CLEAN]` 本轮修复 | `app/layout.ts`, `styles/surfaces/workspace.04-dock-foundation.css`, `styles/surfaces/mission-board.01-board.css` | Evolution 最小宽度计入剩余空间并触发自动折叠/单面板，Missions 头部支持窄容器堆叠 |
| `BV-04` | Medium | `[OVERLAPS_DIRTY]` 显式延期 | `components/ArtifactSpace.gallery.ts`（脏） | 并行任务占用，本轮不触碰 |
| `BV-05` | Medium | `[CLEAN]` 本轮修复 | `styles/surfaces/workspace.08-split-controls.css`, `styles/surfaces/workspace.02-editor-shell.css`, `components/right-dock/split-interactions.ts` | 提高上下分屏窗格最小高度并按实测编辑器顶底栏钳制拖拽比例，保证选中代码行可见 |
| `BV-06` | Low | `[CLEAN]` 本轮修复 | `services/config-dialog-control.ts`, `components/ConfigDialogHost.tsx`, `components/work-ledger/views.tsx` | 通过 `More` 菜单 `onCloseAutoFocus` 移交焦点与稳定返回目标，消除打开 Archive/About 失焦 |
| `BV-07` | Low | `[CLEAN]` 本轮修复 | `components/settings/ExpertSquadMarketPreview.tsx`, `styles/surfaces/settings.11-appearance-market.css` | 预览正文区可聚焦命名并设为弹窗首焦，修复正向 Tab 跳过滚动内容 |

---

## 验证计划

1. **后端正向契约测试**（`packages/opencorvus/test/harness-slices-bu-bv-astra-remediation.test.ts` + 更新 2 份旧日志测试）：验证 `BU-02`（两个隔离进程同时初始化 `Log.init({ dev: true })` 写入各自按 PID 命名日志、首进程标记不被截断且受存活进程保护）、`BU-03`（`OPENCORVUS_MODELS_URL=http://127.0.0.1:<port>/api.json` 调用 `Models.refresh()` 精确请求 `GET /api.json` 并成功刷新缓存）、`BU-05`（运行真实 `serve --port 65536` CLI 子进程返回 exit 1、stdout 为空且 stderr 仅含清洁错误消息，无 `Unexpected error` 前缀）。
2. **Overlay 纯逻辑测试**（`packages/overlay/test/slices-bu-bv-coherence.test.ts`，零 UI 自动化测试）：验证 `BV-05` 分屏拖拽比例按真实顶底栏高度钳制纯函数逻辑与 `BV-06` `openConfigDialog` 返回焦点目标交接契约。
3. **静态检查与构建**：`bun test`、`packages/opencorvus` 与 `packages/overlay` 类型检查、`check:i18n`、`check:css-tokens`、`check:module-topology`、`check:architecture-index`、`bun run --cwd packages/overlay build:vite`。
4. **可见有头 Chrome 实机视觉复核**（Node.js Playwright `headless: false`，隔离端口 `18686`/`18687`，校验加载最新构建包哈希，人工 `read_file` 审阅全部验证截图）：
   - `BV-01`：`1024×760` @ 125% 缩放下打开 Terminal + Quick Open 分屏打开 `index.ts:73` -> 交换窗格并保持焦点在 Swap -> `Ctrl+P` 跳转 `index.ts:42` -> 键入 `BVprobe` -> 验证文本进入 `index.ts` 编辑器且 PowerShell 终端零输入！
   - `BV-05`：上下分屏将分隔条拖至底限（`index.ts:73` 在下窗格）-> 验证第 73 行代码完整可见于下窗格视口内！
   - `BV-02` & `BV-03`：`1024×760` @ 125% 缩放下打开 Evolution -> 展开 Evolution 后点击 Missions / Space -> 验证展开态自动收起并立即可见目标页面，且普通宽度 Evolution 打开时左侧栏自动折叠、Missions 标题与 `+ Create Mission` 按钮清晰可读无单字竖排无重叠！
   - `BV-06`：打开 `More` 菜单 -> 键盘选 `Archive` -> 验证焦点落入设置页搜索框而非 `document.body`，按 `Escape` 后焦点稳定回到 `More` 触发按钮！
   - `BV-07`：打开 Expert Squads -> Squad Market -> Details（Academic Paper Review）-> 验证首焦落于可滚动 `expert-squad-market-preview-body`，正向 Tab 依次可达正文与页脚控件，`PageDown` 可滚动预览正文！
5. **精确路径提交、SDK/OpenAPI/文档同步、规格回填、`HEAD` 门禁与推送 `origin/main`**。

---

## Backfill Record（实施与实机复验回填）

### 1. 交付提交
- **Commit 1（Backend & Docs — Slice BU）**: `23f0d59c2` — `fix(opencorvus): isolate per-process dev logs, unify models catalog URL, and format CLI network errors (Round 19 Slice BU)`（11 文件：`util/log.ts`、`flag/flag.ts`、`provider/models.ts`、`cli/network.ts`、`cli/error.ts`、`cli/cmd/serve-impl.ts`、双语 `packages/web/src/content/docs/{,zh-cn/}reference/env.mdx`、更新 2 份旧日志契约测试与新增 `test/harness-slices-bu-bv-astra-remediation.test.ts`）。
- **Commit 2（Overlay UI — Slice BV）**: `102fb0229` — `fix(overlay): protect editor focus handoff, Evolution dock layout, stacked split floor, and dialog focus (Round 19 Slice BV)`（18 文件：`components/terminal/pane-state.ts`、`components/terminal/views.tsx`、`components/quick-open-controller.ts`（仅提交本轮 2 处 hunk，完整保留并行任务改动）、`app/ledger-missions.ts`、`app/artifact-space-actions.ts`、`app/overlay-state.tsx`、`app/layout.ts`、`styles/surfaces/workspace.05-dock-tabs.css`、`styles/surfaces/mission-board.01-board.css`、`styles/surfaces/workspace.08-split-controls.css`、`styles/surfaces/workspace.02-editor-shell.css`、`components/right-dock/split-interactions.ts`、`services/config-dialog-control.ts`、`components/ConfigDialogHost.tsx`、`components/work-ledger/views.tsx`、`components/settings/ExpertSquadMarketPreview.tsx`、`styles/surfaces/settings.11-appearance-market.css` 与纯逻辑测试 `test/slices-bu-bv-coherence.test.ts`）。
- **设计修正记录（实机视觉复核驱动）**：首次可见 Chrome 实机截图（`03`/`03b`/`04`）暴露 `data-rsi-dock-compact-single="true"` 在 `1024×760` @ `125%`（`1004px < 1115px`）下错误隐藏了 `.conversation-workspace`，导致即使 `rsiDockExpanded` 归零后 Missions 与 Space 仍被 Evolution 全宽遮盖。随即移除桌面端 `data-rsi-dock-compact-single` 覆盖，在 `workspace.05-dock-tabs.css` 将 `.rsi-dock` 窄容器下限收敛为 `min(46%, calc(380px * var(--ui-scale)))`，并在 `overlay-state.tsx` 显式主导航切换时于窄屏阅读态同步收起 `narrowSidebarExpanded`。二次重新构建并实机复验后全部 7 张截图通过人工视觉核验。

### 2. 自动化正向契约测试与静态检查
- 后端正向契约测试（`bun test packages/opencorvus/test/harness-slices-bu-bv-astra-remediation.test.ts packages/opencorvus/test/server-resource-usage.test.ts packages/opencorvus/test/cli/network-options.test.ts packages/opencorvus/test/security/multi-os-storage-permissions.test.ts`）：**16 pass / 0 fail（374 assertions）**。
- Overlay 纯逻辑契约测试（`bun test --cwd packages/overlay test/slices-bu-bv-coherence.test.ts`）：**2 pass / 0 fail（9 assertions，零 UI 自动化测试）**。
- Overlay 类型检查与生产构建：`bun run --cwd packages/overlay typecheck`（**0 errors**），`check:i18n`（**ok，2 locales / 6052 keys**），`bun run --cwd packages/overlay build:vite`（**`assets/main-DnwhzuEo.js`**）。
- 仓级门禁：`docs:check -- --treeish HEAD`（**ok，483 ops / 29 groups**）、`check:architecture-index`（**ok，21 current documents / 100 targets**）、`check:module-topology`（**ok，0 static cycles / 0 server cycles / 11 clean imports**）。

### 3. 可见有头 Chrome 实机视觉复核（端口 `18686`，`headless: false`，`servedBundle === distBundle === "assets/main-DnwhzuEo.js"`，`--ui-scale: 1.250`，0 pageErrors / 0 consoleErrors）
- `01-bv05-split-minimum-line73-visible.png`（`BV-05`）：上下分屏分隔条拖至最底端时，下窗格高 `252px`，选中行 `73 | export const lane172 = 72` 完整可见于视口内（`visibleInsidePane: true`）。
- `02-bv01-quick-open-typing-in-editor-not-shell.png`（`BV-01` High）：交换分屏并聚焦 `Swap` 按钮后 `Ctrl+P -> index.ts:42` 键入 `BVprobe`，输入准确落入 `index.ts` 第 42 行（`Ln 42, Col 8`、`Unsaved changes`），下方 `Windows PowerShell` 终端零字符泄漏。
- `03-bv02-bv03-evolution-missions-visible-and-uncompressed.png`（`BV-02` & `BV-03`）：展开态 Evolution 下点击 `Missions`，Evolution 立即退回侧栏并排（`data-right-dock-expanded="false"`），窄侧栏自动收起（`sidebarInert: true`），Missions 标题宽 `482px` 无重叠无单字竖排。
- `03b-bv03-evolution-missions-clean-side-by-side.png`（`BV-03` 极限三栏）：在 `1024×760` @ `125%` 显式重新展开左侧栏，Missions 与 Evolution 仍保持并排清晰可读（`titleWidth: 359px`，头部自动堆叠，`headerButtonOverlap: false`）。
- `04-bv02-evolution-space-visible.png`（`BV-02`）：再次展开 Evolution 后点击 `Space`，Artifact Space 立即显露（`titleVisible: true`、`data-right-dock-expanded="false"`）并与 Evolution 并排呈现。
- `05-bv06-more-archive-focused.png`（`BV-06`）：`More -> Archive` 键盘打开后焦点清晰落入设置页搜索框（`INPUT`、`placeholder="Search"`），按 `Escape` 后焦点准确返回 `[data-ui="work-ledger-more"]`。
- `06-bv07-market-preview-body-focused.png`（`BV-07`）：`Academic Paper Review` 详情弹窗首焦落于可滚动 `region`（`expert-squad-market-preview-body`，`aria-label="Academic Paper Review"`），`PageDown` 顺畅滚动 `331px`，正向 Tab 依次遍历页脚与正文区。
- 隔离环境清理核实：端口 `18681`–`18687` 均无残留监听或进程。

### 4. 未修改 / 显式延期项说明
- `BU-01`（P1）：已在并发主线修复并经实机重载 200 复验通过，无需重复改动。
- `BU-04`（P2）：涉及并行任务占用文件 `right-sidebar-conversation.ts` 与 `session/lifecycle.ts`，按工作区隔离原则显式延期（并发主线 `f012d3756` 已同步触及）。
- `BV-04`（Medium）：涉及并行任务占用文件 `ArtifactSpace.gallery.ts`，按工作区隔离原则显式延期。
