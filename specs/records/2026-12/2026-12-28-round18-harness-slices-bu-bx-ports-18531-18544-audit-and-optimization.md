# OpenCorvus Harness 第十八轮 Astra 实机深度审计（Slices BU–BX，端口 18531–18544，15 项零冲突根因修复含 2 P1 与可见 Chromium 实机复验）与源码优化方案

> 日期：2026-12-28  
> 执行模型：主控 Agent + 本地 Astra（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`，4 路隔离实机只读审计）  
> 目标：根治 OpenCorvus Harness 中冷重启恢复在未决权限落定前抢先启动 Mission 子 Worker（`BU-01` P1）、冷重启未决权限且收件箱为空时直发追问返回 HTTP 500 却仍落库并错乱回复（`BU-02` P1）、嵌入式 TypeScript LSP 未追踪 `tsconfig` 继承链 `extends` 致诊断双向陈旧（`BV-01` P2）、新建 `.d.ts` 声明文件在单文件诊断/悬停/跳转下不可见直至全仓扫描（`BV-02` P2）、Glob 列表分割器误拆方括号字符类 `[,]`（`BV-03` P3），以及 10 项可见 Chromium 确证且零冲突零 `i18n/*.json` 的工作台交互与布局根因缺陷（`BW-01`、`BW-02`、`BW-04`、`BW-05`、`BW-06`、`BX-01`、`BX-02`、`BX-03`、`BX-04`、`BX-05`），共 **15 项零冲突真实缺陷**。

## Recall（用户原始要求、硬约束、已读资料与基线）

- **用户原始要求**：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **硬约束（依据 `AGENTS.md`）**：
  1. 先完成 4 路隔离只读实机审计（零仓库写入）、全仓源码根因与当前 `HEAD`（`22176a77c`）实时工作区洁净度核验、代表缺陷截图人工目视复核，并将本方案落盘至 `specs/records/2026-12/`，再修改任何源码。
  2. 严格保护共享工作区并行未提交文件：当前 `lsp/manager.ts`、`server/routes/lsp.ts`、`server/routes/session/execution.ts`、`ConfigDialogHost.tsx`、`services/file-workbench.ts`、`packages/overlay/src/i18n/*.json` 等文件处于并行活跃修改状态，诚实延后落于脏文件上的 4 项缺陷（`BW-03`、`BW-07`、`BX-06`、`BX-07`）及根因尚待 ConPTY/PowerShell 隔离的 1 项低优先级现象（`BX-08`）；本轮全部 15 项修复涉及路径 **100% 干净且零 `i18n/*.json` 修改**。
  3. 后端调度/恢复/权限/LSP/搜索改动必须配套聚焦正向契约测试（禁止负向断言）并复核模块拓扑无环；禁止新增、修改或运行任何 UI 自动化测试；全部 Overlay 改动必须通过 Node.js Playwright 启动可见 Chromium（`headless: false`）访问 `http://127.0.0.1:18535/ui/`（独立流式 Mock `18545`，不单独启动 Vite）并逐张 `read_file` 人工目视确认。
  4. 分波次精确路径提交，同步更新 `specs/README.md` 与 `specs/records/2026-12/README.md`，运行 `check:architecture-index` 与 `check:module-topology`，拉取合并 `origin/main` 后经完整 `.husky/pre-push` 推送（禁用 `--no-verify`）。
- **4 路隔离 Astra 实机审计汇总（零仓库写入，10 端口 `18531`–`18535` / `18541`–`18545` 全释放 `bind OK`）**：
  - **Slice BU**（`18531`/`18541`，500 HTTP、4,346 SSE、332 流式 LLM、375 只读 SQLite、5 次冷重启）：确证 **2 项 P1 全 `[CLEAN]` 缺陷**（`BU-01`、`BU-02`），并复验确认 Round 17 Wave 152 `BQ-01` 跨双队列车道无回归、多项目事件隔离清洁。报告：`scratch/r18/slice-bu/template.md` + `report.py`。
  - **Slice BV**（`18532`/`18542`，39 CLI、486 HTTP、1,156 SSE、185 流式 LLM、72 只读 SQLite、2 次冷重启）：确证 **3 项全 `[CLEAN]` 缺陷**（`BV-01` P2、`BV-02` P2、`BV-03` P3），并验证定时自动化防重/崩溃恢复、持续目标预算、记忆与压缩、Worktree 保护与 CLI JSON 纯净输出均健康。报告：`scratch/r18/slice-bv/report.py`。
  - **Slice BW**（`18533`/`18543`，可见 Chromium，8/8 双语明暗视口组合、381 张 PNG+DOM、95/95 流式请求、0 `pageerror`）：确证 7 项缺陷（**5 项 `[CLEAN]`**：`BW-01` 中、`BW-02` 中、`BW-04` 低、`BW-05` 低、`BW-06` 中；2 项 `BW-03`/`BW-07` 因 `i18n/*.json` 脏状态延后）；主控已逐张 `read_file` 目视复核 5 张代表缺陷截图（`335-last.png`、`260-aftermarket.png`、`246-instant.png`、`76-once-no-save.png`、`220-month.png`）。报告：`scratch/r18/slice-bw/Slice-BW-Full.md`。
  - **Slice BX**（`18534`/`18544`，可见 Chromium，8/8 双语明暗视口含 300px 窄栏、247 张 PNG+DOM、553 次交互、29/29 流式请求、0 `pageerror`）：确证 8 项缺陷（实时核验 **5 项 `[CLEAN]` 可落地修复**：`BX-01` 中、`BX-02` 中、`BX-03` 低、`BX-04` 中、`BX-05` 中；2 项 `BX-06`/`BX-07` 因实时并行脏文件 `ConfigDialogHost.tsx`/`i18n/*.json` 延后；1 项 `BX-08` 根因未跨 ConPTY/PowerShell 隔离不臆测修补），并复验确认 Wave 153 `BT-04` 与 `BS-01`（4.11∶1）无回归；主控已逐张 `read_file` 目视复核 7 张代表截图（`wrong-target.png`、`preview-end.png`、`policy-denied.png`、`md-wide-find.png`、`hot-to-goals.png`、`after-drag-delete.png`、`scale-end.png`）。报告：`scratch/r18/slice-bx/Slice-BX-Full.md`。
- **当前基线核对（`22176a77c`）**：已逐一读取全部 15 项 `[CLEAN]` 缺陷对应的源码与架构契约（含 `specs/current/architecture/security-permission.md`），确认根因均真实存在且所有涉及改动路径 100% 干净。

---

## 分波次根因分析与实施计划

### Wave 154 — 后端权限恢复、公开追问入队收敛、嵌入式 TypeScript LSP 与 Glob 解析根治（5 项：2 P1 · 2 P2 · 1 P3）

1. **`BU-01`（P1，冷重启恢复在未决权限落定前抢先派发并启动 Mission 子 Worker）— `packages/opencorvus/src/permission/authority-continuations.ts`、`packages/opencorvus/src/engine/dispatch-lineage.ts`、`packages/opencorvus/src/session/interrupted-assistant-recovery.ts`**
   - 根因：`interrupted-assistant-recovery.ts:136` 对所有 Task/Mission 会话将 `undecided` 置为空数组，且第 144 行无条件将任意 `status === "running"` 的 `dispatch_agents` 工具部件送入 `recoverInterruptedDispatchAgentsPart` 直接执行工具，导致尚未获得人类决策的 `dispatch_agents` 请求在崩溃恢复时抢先创建并运行子 Worker，随后才被 `retireMessageContinuations` 标记为 `stale`。
   - 修复：在 `permission/authority-continuations.ts` 新增单一事实来源判定 `permissionRecoveryDisposition({ projectID, sessionID, messageID, callID, tool })`（返回 `"authorized"` | `"blocked"` | `"untracked"`，基于 `PermissionLedgerTable` 核实是否存在放行决策 `allowed_once`/`grant_created`/`grant_used` 且无未决/拒绝/取消/退役记录），并在 `engine/dispatch-lineage.ts` 导出 `hasDispatchLineageForToolExecution`；在 `interrupted-assistant-recovery.ts` 的 `interruptedFrontiers` 过滤中严格拦截 `disposition === "blocked"`，且对 `"untracked"` 的 `dispatch_agents` 同样要求已有已提交成员谱系（与单数 `dispatch_agent` 对齐）。未决 Task/Mission 权限按 `security-permission.md` 规范中止并标记 `stale` 且零 Worker 启动；已获批的派发仍单次安全恢复。
2. **`BU-02`（P1，冷重启未决权限且收件箱为空时直发追问返回 HTTP 500 却仍落库并错乱回复）— `packages/opencorvus/src/server/routes/session/execution-replay.ts`、`packages/opencorvus/src/session/inbox-runner.ts`**
   - 根因：`executePublicSessionPrompt` 仅在 `SessionInbox.hasPending(sessionID)` 为真时将新直发输入路由至收件箱；当独立助手会话在冷重启后存在未决权限但收件箱恰好为空时，请求落入 `port.submit({ type: "user_turn" })` 先行写入新用户消息行，随即在 `loop-active-turn.ts` 被未决权限守卫中止并抛出 `SessionPromptLoopFinishedError`（HTTP 500），权限落定后续执行转而回答这条已落库的新追问，丢失原输入的独立终态回复；同 ID 重试路径 `convergePromptTurn` 在未决权限等待期间也会遇到同类 500。
   - 修复：在 `execution-replay.ts` 的 `executePublicSessionPrompt` 中对独立 `assistant` 会话统一按 `SessionInbox.hasPending(sessionID) || hasUndecidedStandalonePermissionWait({ projectID: session.projectID, sessionID })` 入队 `next_turn` 并等待其专属结算回复（使空队列、非空队列、热等待与冷恢复收敛至同一条事实路径）；同时在 `convergePromptTurn` 中若目标已落库输入正处于未决独立权限等待则静默等待其结算回复而非立即重入循环抛 500；横向在 `inbox-runner.ts` 的 `recoverStrandedAdmittedInput` 补齐未决独立权限守卫。
3. **`BV-01`（P2，修改 `tsconfig` 继承链 `extends` 基配置后嵌入式 TypeScript 诊断双向陈旧）— `packages/opencorvus/src/lsp/typescript-service.ts`**
   - 根因：`workspace()` 缓存签名仅拼接顶层 `tsconfig.json`/`jsconfig.json` 与 `.gitignore` 的 `mtimeMs:size`，未追踪 `extends`（含字符串与数组及多层传递继承）所依赖的基础配置文件。
   - 修复：在 `typescript-service.ts` 新增 `collectConfigDependencyPaths(configFile)` 递归解析 `extends`（兼容相对路径、`.json`/`tsconfig.json` 补全、包解析及缺失目标哨兵路径与防环），将完整配置依赖集合的时间戳与字节数纳入工作区签名并在任意继承文件变更、出现或删除时重建语言服务。
4. **`BV-02`（P2，新建 `.d.ts` 环境声明文件在单文件诊断/悬停/定义跳转下不可见直至全仓扫描）— `packages/opencorvus/src/lsp/typescript-service.ts`**
   - 根因：`declarations` 列表仅在 `createWorkspace` 初始化与 `projectFiles()` 全仓扫描时刷新，单文件 `prepare()` 从不重新发现新增或删除的 `.d.ts` 根文件。
   - 修复：在 `createWorkspace` 抽出 `syncDeclarations()` 并在每次 `prepare()` 同步刷新（按规范化 `fileKey` 去重 `getScriptFileNames()` 并清理已删除声明的磁盘快照），使单文件 `diagnostics`、`hover`、`definition` 立即可见新声明。
5. **`BV-03`（P3，Glob 列表分割器未识别 `[...]` 字符类与转义逗号致搜索与替换计划报错）— `packages/opencorvus/src/server/routes/file.ts`、`packages/overlay/src/services/workspace-search.ts`**
   - 根因：后端 `splitGlobQuery` 与前端同源 `splitBraceAwareGlobs` 仅跟踪 `{}` 花括号深度，未跟踪 `[]` 字符类（含 `[!]`/`[^]` 与首字符字面量 `]`）及反斜杠转义元字符，导致 `audit[,]bv.txt`、`[a,b].txt` 被误切为非法片段 `audit[`。
   - 修复：将前后端两处解析器同步升级为完整的括号/花括号/转义感知分割（保留 Windows 路径分隔符如 `src\a.ts,src\b.ts` 不受影响），仅在顶层未转义逗号处切分。

---

### Wave 155 — Overlay Web UI 零冲突零 `i18n/*.json` 根治（10 项：6 中 · 4 低）

1. **`BW-01`（中，提问弹窗键盘 Tab 聚焦选项时底部与说明文字被固定操作栏裁切）— `packages/overlay/src/components/InteractionCard.tsx`**
   - 根因：视觉隐藏的 1×1 原生 checkbox/radio 获得焦点时，浏览器仅滚动该 1×1 节点进入视口，导致外层 `.interaction-card__option` 的说明文字与底边被底部固定 `.interaction-card__actions` 遮挡。
   - 修复：在 `.interaction-card__options` 绑定 `onFocusIn`，当子控件获得焦点时将所属 `.interaction-card__option` 调用 `scrollIntoView({ block: "nearest", inline: "nearest" })`，覆盖单选 `RadioGroup` 与多选 `Checkbox` 两类选项。
2. **`BW-02`（中，新建多步任务弹窗在标题与请求为空时跳转专家团市场或取消会静默丢失工作类型、模式与已选专家团）— `packages/overlay/src/components/mission-create-model.tsx`**
   - 根因：`requestLeave` 仅判断 `!title() && !request()` 就直接放行离开，忽略用户已经修改的模式（先存草稿）、所属项目、工作类型或专家团勾选。
   - 修复：记录每次打开弹窗时的初始基线（模式、默认项目、空工作类型、上下文加载后的默认专家团集合），以 `hasUnsavedChanges()` 综合判断全部可编辑字段；当任一用户选择偏离基线时，`requestLeave` 统一弹出既有的未保存离开确认（`Keep editing` / `Discard input`），零 `i18n/*.json` 修改。
3. **`BW-04`（低，新建多步任务专家团搜索加载期间立刻按 `ArrowDown` 丢失键盘导航）— `packages/overlay/src/components/mission-create-model.tsx`、`packages/overlay/src/components/MissionCreateDialog.tsx`**
   - 根因：每次键入触发异步检索，加载中命中列表为空，`SearchField` 仅尝试一次聚焦后丢弃按键。
   - 修复：复用 `market-model.tsx:268-287` 的延迟方向意图形模式，在加载中按下 `ArrowDown`/`ArrowUp` 时记录 `pendingSquadArrowEdge`，检索完成后若请求仍为当前且焦点仍在搜索框则聚焦首/末匹配复选框；编辑、关闭或切换上下文时清除该意图。
4. **`BW-05`（低，定时任务编辑器中 `Ctrl+Enter` 仅在提示词框生效，在高级 RRULE 框无响应）— `packages/overlay/src/components/settings/scheduled-automations/AutomationEditor.tsx`**
   - 根因：`data-ui="automation-advanced-rule"` 文本域未绑定与 `data-ui="automation-prompt"` 相同的多行提交快捷键处理函数。
   - 修复：提取共享 `handleMultilineSubmitKeyDown` 同时绑定到两个多行文本域，保持普通 Enter 换行、输入法组合态保护与既有草稿校验一致。
5. **`BW-06`（中，中文界面编辑定时任务日期/时间段时无障碍实时播报输出英文 `"Hour, Empty"` / `"Month, 01"`）— `packages/overlay/src/components/settings/ScheduledCalendarField.tsx`**
   - 根因：`@zag-js/date-input` 内置 `announceSegmentValue` 使用硬编码英文 `getSegmentLabel` 与 `"Empty"` 拼接 live-region 播报，覆盖了组件已本地化的 `aria-label`。
   - 修复：在 `ScheduledCalendarField.tsx` 派生本地化状态机 `localizedDateInputMachine`，重写 `implementations.actions.announceSegmentValue` 使用已有的 `t("automations.calendar.segment." + segment.type)` 与 `t("document.empty")`（去括号），零 `i18n/*.json` 修改实现双语一致播报。
6. **`BX-01`（中，`Ctrl+Alt+T` 重开已关闭右栏标签后焦点仍停留在上一标签，`Delete` 误删错误标签）— `packages/overlay/src/app/dock.ts`、`packages/overlay/src/app/shortcuts.ts`**
   - 根因：快捷键路径直接调用 `reopenLastClosedRightDockTab()`，对无自聚焦输入框的面板仅滚动视图而未将焦点移交新选中的标签按钮。
   - 修复：在 `shortcuts.ts` / `dock.ts` 统一重开后焦点收敛：重开非自聚焦面板（非 `explorer`/`search`/`terminal`/`browser`/`file`）后，若焦点停留在原标签或掉落 `BODY`，在重排后聚焦当前选中的 `.right-dock-tab[aria-selected="true"]`。
7. **`BX-02`（中，`Ctrl+Alt+W` 关闭编辑器标签后焦点掉落 `BODY`）— `packages/overlay/src/app/shortcuts.ts`**
   - 根因：快捷键处理器直接调用 `closeRightDockTab(activeID)`，绕过了 `right-dock/controller.ts` 中 `closeTab` 的 `restoreRightDockFocus` 归焦逻辑。
   - 修复：在 `shortcuts.ts` 的 `Ctrl+Alt+W` 关闭完成后复用 `restoreRightDockFocus`（记录触发前 `origin`，仅当焦点掉落 `BODY`、停留在已断开 `origin` 且未落入存活编辑器/终端时将焦点移交当前存活可见标签或 `+` 按钮），零触碰脏文件 `services/file-workbench.ts`。
8. **`BX-03`（低，向左拖拽激活标签调整顺序后焦点掉落 `BODY`，`Delete` 失效）— `packages/overlay/src/components/right-dock/split-interactions.ts`、`packages/overlay/src/components/right-dock/controller.ts`**
   - 根因：左移标签触发 Solid `<For>` 节点移位，浏览器丢失节点焦点，而 `handleTabDrop` 未安排聚焦恢复。
   - 修复：在 `handleTabDragStart` 记录拖动前是否聚焦于该标签，在 `handleTabDrop` 完成重排后通过既有 `reflowScheduler` 与 `focusReturn` 将焦点安全恢复至该激活标签。
9. **`BX-04`（中，宽栏 Markdown 分栏视图按 `Ctrl+F` 查找后底部空出约 46.5% 高度的空白第二行）— `packages/overlay/src/styles/surfaces/workspace.02-editor-shell.css`**
   - 根因：`.file-editor-body[data-md-split="true"]:has(.cm-search)` 选择器权重高于 `@container file-editor-pane (min-width: 400px)` 内的单行规则，致使双列布局仍被施加两行显式网格轨道。
   - 修复：将查找专用的双行轨道限定在堆叠窄容器 `@container file-editor-pane (max-width: 399.98px)`，并在 `>= 400px` 宽容器内保持单行 `minmax(0, 1fr)`。
10. **`BX-05`（中，嵌套右栏分屏 + Markdown 堆叠分栏时底部预览末行即使滚到底仍被裁切不可达）— `packages/overlay/src/styles/surfaces/workspace.02-editor-shell.css`**
    - 根因：堆叠态 `.file-editor-body[data-md-split="true"]` 设置了 `overflow: hidden` 且继承 `min-height: 120px`，而内部两行最低要求 `192px`（含查找时 `204px`），导致外层 `.file-editor-pane` 滚动到 120px 即止、无法滚出被裁切的下半预览区。
    - 修复：为堆叠态 `.file-editor-body[data-md-split="true"]` 声明与内部两行最小高度之和一致的 `min-height: calc(192px * var(--ui-scale))`（含 `.cm-search` 时 `calc(204px * var(--ui-scale))`），在宽栏 `>= 400px` 复位为 `calc(120px * var(--ui-scale))`，使外层 `.file-editor-pane` 完整滚达预览末行。

---

## 延后项与未隔离项说明（5 项）

- **并行活跃脏文件严格保护延后（4 项）**：
  - `BW-03`（中，专家团卸载确认对话框未标明全局/项目安装作用域）：涉及并行脏状态 `packages/overlay/src/i18n/en-US.json` 与 `zh-CN.json`。
  - `BW-07`（低，中文自进化引导文案“模型与服务商”与设置搜索标签“模型服务商”差一字）：涉及并行脏状态 `packages/overlay/src/i18n/zh-CN.json` 与 `ConfigDialogHost.tsx`。
  - `BX-06`（低，1100×760 下舒适缩放折叠侧栏后按 `Escape` 退出设置焦点落回 `BODY`）：涉及并行脏状态 `packages/overlay/src/components/ConfigDialogHost.tsx`。
  - `BX-07`（中，策略选 Deny 安装技能后顶部绿条仍宣称下一轮可挂载）：涉及并行脏状态 `packages/overlay/src/i18n/en-US.json` 与 `zh-CN.json`。
- **外部终端/ConPTY 根因未隔离（1 项）**：
  - `BX-08`（低，Windows PowerShell 缩窄终端后首条命令回显列偏移）：Astra 实测尚未在 PSReadLine、Windows ConPTY 与 xterm 间完成根因隔离，遵循 `AGENTS.md` 不以清屏或猜测补丁遮蔽症状，留待专项诊断。

---

## 验证与交付计划

1. **Wave 154 正向契约测试与后端门禁**：新建 `packages/opencorvus/test/round18-wave154-astra-remediation.test.ts` 覆盖 `BU-01`、`BU-02`、`BV-01`、`BV-02`、`BV-03` 全部正向契约，回归相关 `task-control-abandoned-dispatch` / `round17-wave152` 测试、运行 `packages/opencorvus typecheck` 与 `check:module-topology`。
2. **Wave 155 Overlay 门禁与可见 Chromium（`headless: false`）全量实机目视复验**：执行 `packages/overlay` `typecheck`、`check:i18n`、`check:css-tokens`、`build`，在独立隔离端口 `18535`/`18545` 通过 Node.js Playwright 启动可见 Chromium 访问 `http://127.0.0.1:18535/ui/` 逐项实机复验全部 10 项 UI 修复（及 `BV-03` 前端搜索 glob 联调），逐张 `read_file` 人工目视确认（0 `pageerror`，双端口释放）。
3. **分波次精确路径提交与推送**：依次精确提交 Wave 154、Wave 155、本规格与双份 README 索引，拉取合并 `origin/main` 后经完整 `.husky/pre-push` 推送至远端。

---

## 交付与实机复验账本

### 提交记录

| 波次 | Commit SHA | 范围与内容 |
| --- | --- | --- |
| Wave 154 | `37d71826f` | 后端 5 项零冲突根因修复（`BU-01` P1、`BU-02` P1、`BV-01` P2、`BV-02` P2、`BV-03` P3）及聚焦正向契约测试 `packages/opencorvus/test/round18-wave154-astra-remediation.test.ts`（8 文件，`+793/-21`） |
| Wave 155 | `16dd9a341` | Overlay Web UI 零冲突零 `i18n/*.json` 根因修复（`BW-01`、`BW-02`、`BW-04`、`BW-06`、`BX-01`–`BX-05` 及 `BV-03` 前端同源解析；10 文件，`+216/-16`）；`BW-05`（`AutomationEditor.tsx` 共享 `handleMultilineSubmitKeyDown`）随并行同文件提交 `71b7c94bc` 一并入主线并经本轮实机复验确认 |

### 自动化契约、类型、拓扑与构建门禁

- `bun test --cwd packages/opencorvus test/round18-wave154-astra-remediation.test.ts test/round17-wave152-astra-remediation.test.ts`：**8 pass / 0 fail（56 次 `expect()` 断言）**，覆盖 `BU-01`、`BU-02`、`BV-01`、`BV-02`、`BV-03` 全部正向契约及 Wave 152 零回归。
- `bun run check:module-topology`：**ok（2131 modules，12442 static edges，static cycles 0，server cycles 0，11 clean imports passed）**。
- `bun run --cwd packages/opencorvus typecheck`：**exit 0**。
- `bun run --cwd packages/overlay typecheck`：本波次涉及的全部 11 个文件 **0 TS 错误**（仅余无关并行文件 `HostKind` 类型对比告警）。
- `bun run --cwd packages/overlay check:i18n`：**ok（2 locales，6051 top-level keys，零 `i18n/*.json` 修改）**。
- `bun run --cwd packages/overlay check:css-tokens`：本波次触及的 `workspace.02-editor-shell.css` **0 未解析令牌**（唯一报错来自无关并行文件 `src/styles/surfaces/artifact-space.css:173`）。
- `bun run --cwd packages/overlay build`（`vite build && check:renderer-surface`）：**exit 0**（`renderer public surface check passed (1 assignment, 1 declared global)`）。

### 可见 Chromium（`headless: false`）端到端实机与人工目视复验（端口 `18535`/`18545`，`0 pageerror`，退出后双端口释放 `18535:true 18545:true`）

1. **`BW-01`（`01-bw01-question-option-visible.png`）**：1100×760 暗色提问弹窗键盘连续 `Tab` 至第 6 项 `Purple`，整行及说明 `Purple palette notes` 与聚焦轮廓完整可见（`optionBottom: 637` vs `scrollportBottom: 636.7`，`fullyVisible: true`，不再被底部操作栏裁切 38.3px）。
2. **`BW-04`（`02-bw04-mission-squad-deferred-arrow.png`）**：新建多步任务弹窗键入 `Advanced` 后 0ms 立即按 `ArrowDown`，待搜索返回后焦点自动落至 `Advanced` 复选框（`movedToCheckbox: true`）。
3. **`BW-02`（`03-bw02-mission-unsaved-config-guard.png`）**：标题与请求均为空但已切换 `Save a draft` + `Code` 时点击 `Install more Expert Squads`，弹出未保存确认横幅与 `Keep editing` / `Discard input` 按钮（`dialogStillOpen: true`），不再静默丢弃配置。
4. **`BW-06`（`04-bw06-zh-calendar-live-region.png`）**：`zh-CN` 定时任务清空小时段与调整月份段后，assertive live region 播报 `["小时，空白"]` 与 `["月，01", "小时，16"]`（`hasChineseHour: true`、`hasChineseMonth: true`，零英文残留）。
5. **`BW-05`（`05-bw05-rrule-ctrl-enter-saved.png`）**：在高级 RRULE 文本框内直接按 `Ctrl+Enter` 成功提交保存 `R18 One Shot`（`formClosed: true`、`savedVisible: true`）。
6. **`BX-04`（`06-bx04-md-wide-find-single-row.png`）**：宽栏 Markdown 分栏打开 `Ctrl+F` 查找后维持单行网格（`gridRowCount: 1`、`previewHeight: 664 / bodyHeight: 664`、`heightRatio: 1`），彻底消除约 46.5% 底部空白行。
7. **`BX-05`（`07-bx05-nested-md-preview-reachable.png`）**：1100×760 + 300px 嵌套右栏分屏 + Markdown 堆叠分栏滚至底部后，`bodyMinHeightCss: "192px"`，预览末行 `Ship it R18 FINAL LINE` 完整可达（`shipItBottom: 353 <= paneBottom: 395`，`shipItReachable: true`）。
8. **`BX-01`（`08-bx01-ctrl-alt-t-focus-reopened.png`）**：`Delete` 关闭 `需求` 后按 `Ctrl+Alt+T` 重开，焦点准确移交新激活的 `需求` 标签按钮（`BUTTON.oc-tab.right-dock-tab[aria-selected="true"][data-tab="requirements"]`）。
9. **`BX-03`（`09-bx03-drag-left-focus-kept.png`）**：将激活态 `需求` 标签从最右侧拖拽至最左侧后，焦点牢牢保持在 `需求` 标签按钮（不再掉落 `BODY`）。
10. **`BX-02`（`10-bx02-ctrl-alt-w-focus-restored.png`）**：在 `alpha.ts` 代码编辑器内按 `Ctrl+Alt+W` 关闭后，焦点稳定回落至存活激活标签 `问题`（`BUTTON.oc-tab.right-dock-tab[aria-selected="true"][data-tab="problems"]`）。
