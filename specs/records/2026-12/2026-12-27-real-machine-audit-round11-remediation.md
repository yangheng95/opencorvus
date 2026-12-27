# Round 11 实机深度审计与源码优化记录（Slices AO–AR）

> 日期：2026-12-27
> 状态：已完成源码根治、正向契约单测与双语可见 GUI 验收（代码提交 `74ca5a888`）
> 审计来源：Astra（`gpt-6.3-astra`，`xhigh`，对源码仓库严格只读，隔离端口 `17882`，真实 DeepSeek V4.1 Flash 推理，271 张原分辨率可见浏览器截图）
> 关联前序记录：[Round 10 实机审计与源码优化记录](2026-12-27-real-machine-audit-round10-remediation.md)

## Recall

### 1. 用户原始要求
- 继续指挥 Astra 实机测试 OpenCorvus Harness 中的破碎感、矛盾感与历史债，并根据调查与裁决直接对源码进行根治优化。

### 2. 验收指标与硬约束
- 遵循仓库根 `AGENTS.md`：
  - 先核验源码、证据截图与共享工作区冲突，落盘方案后再修改源码。
  - 修复真实根因、保持单一事实来源（Single Source of Truth），禁止 fallback（后备路径）、旧协议兼容层、影子状态、显式 `any` 或 TypeScript（TS）抑制注释。
  - 对编辑器快捷键优先级（`R11-01`）、批量标签关闭取消事务（`R11-02`）、定时任务会话标题本地化（`R11-03`）、分支谱系双向刷新（`R11-04`）、收件箱本地化搜索（`R11-05`）、Markdown 预览行引用与面包屑符号同步（`R11-06`）、Git 提交范围变更显式提示（`R11-07`）均须完成横向审计并覆盖全部相关调用点。
  - 所有产品界面保持中英双语（`zh-CN` / `en-US`）完整国际化（Internationalization，i18n）一致性；对多方共改的 i18n 与 `specs/` 索引文件按 `HEAD` 精确增量暂存，不混入无关工作区改动。
  - 非 UI（User Interface，用户界面）纯逻辑修复提供聚焦的正向契约单元测试，禁止新增、修改或运行任何 UI/DOM（Document Object Model，文档对象模型）自动化测试。
  - UI 验收必须启动隔离服务端，以 Node.js Playwright 打开可见有头 Chromium（`headless: false`）覆盖中文浅色（`1440×900`）与英文深色（`1280×720`），并人工逐张核查全部截图。
  - 严禁触碰无关脏文件，禁用 `--no-verify`、`git reset`、`git clean`、`git rebase` 与 `git push --force`，完成后拉取合并并自动推送至 `origin/main`。

### 3. 已读资料与实机审计证据
- Astra Round 11 完整审计报告（覆盖 Slices AO–AR：多步任务 Mission 生命周期与看板/侧聊 `/side`/分支谱系 `/fork`、持续目标 `/goal`/定时任务/收件箱、Markdown/CSV/ZIP/PDF 阅读与文档引用 `QuotationChip`/多标签分屏、Git Review 单块暂存/储藏/分支/提交/命令面板/Quick Open/Providers/归档恢复，271 张原分辨率 PNG 截图，端口 `17882` 0 监听残留）。
- 已逐张人工复核 Astra 全部 7 项核心缺陷截图：`253-multi-edit.png`（`R11-01`）、`121-tools-after.png`（`R11-02`）、`41-session-saved.png`（`R11-03`）、`194-ghost.png`（`R11-04`）、`180-search.png`（`R11-05`）、`244-wrong46.png`（`R11-06`）、`154-scope.png`（`R11-07`）。
- 已读取源码：
  - `packages/overlay/src/components/FileEditorPane.tsx`、`FileEditorPane.body.tsx`、`FileEditorPane.header.tsx`、`FileEditorPane.controller.tsx`、`FileEditorPane.document-preview.ts`、`FileEditorPane.draft-actions.ts`、`DocumentSelectionActions.tsx`、`utils/document-selection.ts`、`components/ui/CodeEditor.tsx`、`components/ui/editor-core.tsx`
  - `packages/overlay/src/app/dock.ts`、`services/file-workbench.ts`
  - `packages/overlay/src/components/settings/scheduled-automations/reads.ts`、`views.tsx`、`controller.ts`、`list-projection.ts`
  - `packages/overlay/src/services/work-ledger.ts`、`app/composer-runtime.ts`、`app/work-ledger-actions.ts`、`components/SessionForkLineagePill.tsx`
  - `packages/overlay/src/utils/mailbox-presentation.ts`、`components/mailbox-model.tsx`、`components/MailboxPanel.tsx`、`services/text-search.ts`、`packages/opencorvus/src/engine/mailbox.ts`
  - `packages/overlay/src/components/VcsCommitForm.tsx`、`services/vcs-commit-controller.ts`

### 4. 横向审计与共享工作区零碰撞核验
- **R11-01（P1）**：`ui/editor-core.tsx:276` 加载 `basicSetup`，内置 `@codemirror/search` 的 `searchKeymap` 将 `Mod-Shift-l` 绑定为 `selectSelectionMatches` 并调用 `event.preventDefault()`；冒泡至 `FileEditorPane.tsx:144` 时因 `event.defaultPrevented` 直接跳过，导致本应“添加到对话”的 `Ctrl+Shift+L` 创建多光标并在后续输入时同时篡改多处源码。
- **R11-02（P2）**：`app/dock.ts:553-576` 的 `closeRightDockTabBatch` 在 `closeFileTabs(...)` 返回 `false`（用户取消未保存文件关闭确认）时仅跳过历史入栈，却未提前返回，继续执行 `for (const id of otherTabIDs) await closeRightDockTab(id)` 强行关闭所有非文件工具标签。
- **R11-03（P3）**：横向检索 `packages/overlay/src/components/settings/scheduled-automations/` 发现全部 4 处会话标题消费点（`reads.ts:200`、`views.tsx:522`、`controller.ts:424` 以及 `list-projection.ts:31-35,47,69`）均直接展示或聚合服务器原始 `targetSession.title`，漏调了既有单源工具 `formatLocalizedSessionTitle(...)`。
- **R11-04（P2）**：`services/work-ledger.ts:114-129` 的 `workLedgerRefreshScope` 已支持“父会话变更刷新已选子分支”（`R6-06`），但缺少反向对称规则“子分支归档/删除/恢复刷新已选父会话的 `forkCount`”；`work-ledger-actions.ts:743` 归档子分支时未传递 `forkSourceSessionID`，同时 `SessionForkLineagePill.tsx:93-100` 拉取最新 `children` 列表后也未向父行对账收敛。
- **R11-05（P2）**：`mailbox-model.tsx:318` 将搜索串原样交给语言无关的后端 `/mailbox?search=...`，后端仅比对原始 `subject/body/sourceAgentID/taskTitle/taskDirectory`，完全无法命中界面本地化后的 `mailbox.task_settled_summary`、`mailbox.source.*`、`mailbox.category.*` 与项目自定义显示名。
- **R11-06（P2）**：`DocumentSelection` 对 Markdown 选区已携带精确源行范围 `lines?: readonly [number, number]`，且 `addSelectionOrFileToChat` 已优先消费该选区，但 `FileEditorPane.draft-actions.ts:402-419` 的 `currentLineRefBadge` / `currentLineReference` 与 `FileEditorPane.document-preview.ts:190` 的 `activeBreadcrumbSymbol` 均只读隐藏源码编辑器的旧 `selectionInfo()`，导致纯预览模式复制并展示上一次源码光标行（如 `L46` 与 `h2 5. Conclusion`）。
- **R11-07（P3）**：`VcsCommitForm.tsx:31-51` 对分支变化有明确 `<Feedback tone="warning">` 提示与操作按钮，而 `55-68` 对提交范围变化（先写说明后暂存）仅把静态标题 `<span>` 换成同文案按钮，未解释禁用原因，操作不可发现。
- **零碰撞检查**：本轮全部 13 个目标源码文件在工作区均 `clean`（`WorkspacePanels.tsx` 有并行脏改动，本轮无需触碰）；仅 `en-US.json`、`zh-CN.json`、`specs/README.md`、`specs/records/2026-12/README.md` 存在并行增量，提交阶段均采用 `HEAD` 精确单块暂存。

## 缺陷裁决与本轮实施范围

| 编号 | 优先级 | 类别 | 问题摘要 | 本轮根治文件边界 |
|---|---|---|---|---|
| **R11-01** | **P1** | 运行故障（AQ） | 源码编辑器内按 `Ctrl+Shift+L` 触发多光标 `selectSelectionMatches`，后续输入篡改多处代码 | `components/ui/editor-core.tsx`、`components/FileEditorPane.body.tsx` |
| **R11-02** | P2 | 破碎感（AQ） | 取消“关闭全部标签页”未保存确认后，非文件工具标签仍被关闭 | `store/right-dock.ts`、`app/dock.ts` |
| **R11-03** | P3 | 破碎感（AP） | 中文定时任务在编辑、详情、列表及删除确认中显示英文 `(fork #1)` 后缀 | `components/settings/scheduled-automations/reads.ts`、`views.tsx`、`controller.ts`、`list-projection.ts` |
| **R11-04** | P2 | 矛盾感（AO） | 归档子分支后父会话标题仍显示旧分支数，与展开菜单项数矛盾 | `services/work-ledger.ts`、`app/work-ledger-actions.ts`、`components/SessionForkLineagePill.tsx` |
| **R11-05** | P2 | 破碎感（AP） | 收件箱搜索搜不到可见的本地化摘要、来源名与分类标签 | `utils/mailbox-presentation.ts`、`components/mailbox-model.tsx` |
| **R11-06** | P2 | 矛盾感（AQ） | Markdown 预览的“复制精确引用”与面包屑符号仍使用隐藏源码编辑器的旧光标行 | `services/right-dock-chat-bridge.ts`、`components/FileEditorPane.draft-actions.ts`、`FileEditorPane.document-preview.ts`、`FileEditorPane.controller.tsx` |
| **R11-07** | P3 | 破碎感（AR） | 先写提交说明再暂存导致范围变化时，重新确认操作隐藏在静态样式标题中且无禁用说明 | `components/VcsCommitForm.tsx`、`styles/surfaces/changes.01-toolbar-commit.css`、`i18n/en-US.json`、`i18n/zh-CN.json` |

## 详细设计

### 1. R11-01：CodeMirror 高优先级接管 `Mod-Shift-l` 防止多光标误改
- `packages/overlay/src/components/ui/editor-core.tsx`：
  - 引入 `Prec`（`@codemirror/state`），`CodeEditorProps` 新增可选 `onAddToChatShortcut?: () => void`。
  - 在 `basicSetup` 之前注册 `Prec.high(keymap.of([{ key: "Mod-Shift-l", run: () => { onAddToChatShortcut(); return true } }]))`，彻底覆盖 `searchKeymap` 的 `selectSelectionMatches`，阻止生成多光标并直接触发添加到对话与焦点移交。
- `packages/overlay/src/components/FileEditorPane.body.tsx`：向 `<CodeEditor>` 传入 `onAddToChatShortcut={addSelectionOrFileToChat}`；非 CodeMirror 聚焦区域（预览/工具栏）仍由 `FileEditorPane.tsx:152` 统一处理且因 `event.defaultPrevented` 永不双触。

### 2. R11-02：批量关闭标签页在文件确认取消时原子中止
- `packages/overlay/src/store/right-dock.ts` 与 `packages/overlay/src/app/dock.ts`：
  - 在纯 `.ts` 模块 `store/right-dock.ts` 抽出纯函数 `shouldCloseRemainingDockTabs(input: { fileTabCount: number; fileTabsClosed: boolean }): boolean`，`closeRightDockTabBatch` 在 `fileTabs.length > 0 && !fileTabsClosed` 时立即 `return`，完整保留取消前的全部文件与非文件工具标签页。

### 3. R11-03：定时任务全 4 处会话标题统一走 `formatLocalizedSessionTitle`
- `reads.ts`：`sessionTargetTitle` 对非空标题应用 `formatLocalizedSessionTitle(...)`。
- `views.tsx`：详情区 `automations.linked_conversation` 标题经 `formatLocalizedSessionTitle(...)` 渲染。
- `controller.ts`：删除确认对话框中的 `targetSession?.title` 经 `formatLocalizedSessionTitle(...)` 渲染。
- `list-projection.ts`：`sessionTitles` 去重映射与 `targetLabel` 统一基于本地化标题计算，同时 `filteredAutomations` 搜索字段兼含本地化标题与原始标题。

### 4. R11-04：分支归档/变更双向刷新父会话 `forkCount` 并在菜单加载时自动对账
- `packages/overlay/src/services/work-ledger.ts`：`WorkLedgerChangeIdentity` 增加 `forkSourceSessionID?: string | null`；`workLedgerRefreshScope` 增加 `Boolean(change?.forkSourceSessionID && selected.id === change.forkSourceSessionID)` 分支，子分支归档/删除/恢复时立即刷新已选父会话投影。
- `packages/overlay/src/app/work-ledger-actions.ts`：`archiveWorkLedgerChat` 调用 `refreshWorkLedgerViews` 时传入 `forkSourceSessionID: row.fork?.sourceSessionID`。
- `packages/overlay/src/components/SessionForkLineagePill.tsx`：`loadForks()` 成功取得服务端权威 `list` 后，将其数量与当前 `chatRow().forkCount` 对账（按 `${sessionID}\0${directory}\0${forkCount}` 绑定生命周期），若出现漂移则即时以 `list.length` 展示一致计数并触发 `refreshWorkLedgerViews` 收敛单源行数据。

### 5. R11-05：收件箱搜索按单源展示投影统一匹配本地化与原始字段
- `packages/overlay/src/utils/mailbox-presentation.ts`：新增纯函数 `matchesMailboxSearch(item, query, localized)`，复用 `matchesSearchTerms` 统一匹配本地化 `summary`、`source`、`detail`、`category`、`projectName` 及原始 `subject`、`body`、`sourceAgentID`、`expertSquadID`、`taskTitle`、`taskDirectory`（含 `/` 规范化路径）与 `category`。
- `packages/overlay/src/components/mailbox-model.tsx`：当 `requestedScope.search` 非空时，在既有分页扫描循环中拉取当前 `view` 的未过滤页并经 `matchesMailboxSearch` 过滤，凑齐单页上限或扫描到 `nextCursor === null` 止步，保持翻页游标、总数徽标与语言切换响应完全一致。

### 6. R11-06：Markdown 预览行引用与面包屑符号统一优先消费预览映射行号
- `packages/overlay/src/services/right-dock-chat-bridge.ts` 与 `packages/overlay/src/components/FileEditorPane.draft-actions.ts`：在纯 `.ts` 模块 `right-dock-chat-bridge.ts` 新增纯函数 `resolveFileLineReferenceTarget({ filePath, inPreview, previewSelection, sourceSelection })`，由 `FileEditorPane.draft-actions.ts` 接入 `activeLineReference` / `currentLineRefBadge` / `currentLineReference`：
  - 若 `previewSelection?.kind === "markdown"` 且包含有效正整数行范围 `lines`，优先输出该精确行范围（如 `L6` / `docs/report.md:L6`），与“引用给 AI”单源一致；
  - 若处于纯预览模式（`inPreview === true`）且无映射选区，返回 `undefined`，不再显示或复制隐藏源码编辑器的陈旧行号；
  - 源码或分栏模式（且无覆盖的预览选区）继续读取 `selectionInfo()`。
- `packages/overlay/src/components/FileEditorPane.document-preview.ts` & `FileEditorPane.controller.tsx`：面包屑当前符号 `activeBreadcrumbSymbol` 同步遵循活跃行引用（纯预览有选区时按预览映射行定位，无选区时不显示隐藏源码的过期符号）。

### 7. R11-07：Git 提交范围变化提供显式警告横幅与清晰确认动作
- `packages/overlay/src/components/VcsCommitForm.tsx`：当 `git.scopeChanged() && !git.branchChanged() && git.scope()` 时，复刻上方 `git.branchChanged()` 的 `<Feedback tone="warning">` 模式展示禁用原因与明确操作按钮 `data-ui="vcs-commit-confirm-scope"`（`Confirm scope: {{scope}}` / `确认范围：{{scope}}`），头部恢复纯 `<span class="changes-commit-drawer__title">` 标题。
- `packages/overlay/src/styles/surfaces/changes.01-toolbar-commit.css`：实机视觉复核发现窄右停靠栏提交抽屉内横向 `<Feedback>` 会挤压正文，补充 `.changes-commit-drawer > .oc-feedback` 纵向堆叠布局与 `.oc-feedback__actions` 左对齐换行样式。
- `packages/overlay/src/i18n/en-US.json` & `zh-CN.json`：对称新增 `git_review.scope_changed_notice` 与 `git_review.confirm_scope_action`。

## 验证结果与验收台账

### 单元测试、静态门禁与构建结果（全部通过）
- 代码与单测提交：`74ca5a888`（22 个文件，含 20 个零碰撞代码/样式/单测文件及 `en-US.json` / `zh-CN.json` 各 `+2` 行精确多语言增量，已通过原生 `pre-commit` 钩子校验）。
- 聚焦正向契约单元测试：`bun --cwd packages/overlay test test/round11-coherence.test.ts test/round10-coherence.test.ts` → **10 pass / 0 fail**（38 个断言，覆盖 `R11-02`..`R11-06` 及 Round 10 回归）。
- 类型检查：`bun --cwd packages/overlay typecheck` → **PASS**（0 错误）。
- 国际化与样式令牌校验：`bun --cwd packages/overlay check:i18n`（2 locales，5943 top-level keys）→ **PASS**；`bun --cwd packages/overlay check:css-tokens`（288 global tokens，138 stylesheets）→ **PASS**。
- 模块与包拓扑 / 死代码检查：`bun run check:module-topology`（`0/0` 环）、`bun run check:package-topology`（`0` 环）、`bun run check:dead-code`（Knip `0` 死代码）→ **全部 PASS**。
- 生产构建与渲染器表面检查：`bun --cwd packages/overlay build`（含 `build:vite` 与 `check:renderer-surface`）→ **PASS**。

### 真实可见 GUI 验收台账（已逐张人工复核 10 张截图）
- 隔离环境：端口 `17883`（独立 `round11-verify-home` 与 `round11-verify-repo`，验收完毕端口 `17882` / `17883` 均为 `0` LISTENING 残留，`pageErrors: []`），Node.js Playwright 1.65.2 启动可见有头 Chromium（`headless: false`），覆盖 `zh-CN` 浅色（`1440×900`）与 `en-US` 深色（`1280×720`，`rgb(12, 12, 13)`）。

| 验收项 | 状态 | 实机证据与人工视觉复核结论 |
|---|---|---|
| R11-01 源码编辑器内按 `Ctrl+Shift+L` 直接添加到对话不触发多光标 | **通过** | `01-r11-01-ctrl-shift-l-en-dark.png`（`en-US` 深色 `1280×720`）：选中 `engine.ts` 第 2 行 `region` 后按 `Ctrl+Shift+L`，聊天输入框即时获得焦点（`TEXTAREA`）并插入 `` `src/engine.ts:2` `` 代码块，后续输入 `R11Test` 仅进入聊天输入框，`engine.ts` 保持 `No unsaved changes` 无多光标误改。 |
| R11-02 取消“关闭全部标签页”完整保留全部文件与非文件工具标签 | **通过** | `02-r11-02-cancel-close-all-preserves-tools-zh-light.png`（`zh-CN` 浅色 `1440×900`）：修改 `queue.ts` 并打开非文件工具标签 `审阅` 后，触发“关闭全部标签页”并在未保存弹窗按 `Esc` 取消，`queue.ts`（含脏点）、`审阅` 与 `report.md` 均完整保留。 |
| R11-03 中文定时任务编辑/详情/列表/删除确认均显示本地化分支后缀 | **通过** | `03-r11-03-scheduled-fork-detail-zh-light.png`、`04-r11-03-scheduled-fork-delete-zh-light.png`（`zh-CN` 浅色）：详情“绑定会话”与删除确认弹窗均统一渲染 `Orion R11 Parent Session（分支 #1）`，彻底消除残留英文 `(fork #1)`。 |
| R11-04 归档子分支后父会话标题计数即时更新且与展开菜单一致 | **通过** | `05-r11-04-fork-count-synced-zh-light.png`（`zh-CN` 浅色）：归档 `R11-Fork-To-Archive` 后父会话标题分支胶囊即时从 `2 个分支` 收敛为 `1 个分支`，展开菜单实有 1 项，二者完全一致。 |
| R11-05 收件箱搜索支持中英双语可见摘要、来源名、分类与原始标识 | **通过** | `06-r11-05-mailbox-search-zh-light.png`（中文浅色搜 `已完成本轮处理` / `任务控制` / `状态` 均命中 1 条）、`09-r11-05-mailbox-search-en-dark.png`（英文深色搜 `finished processing` / `Task control` / `Status` 均命中 1 条）。 |
| R11-06 Markdown 预览选区“复制精确引用”与面包屑符号精确同步至对应行 | **通过** | `07-r11-06-md-preview-exact-ref-zh-light.png`（针对 `HEAD` 洁净 `FileEditorPane.header.tsx` 的 `main-H9VeAmMA.js` 构建实机验证）：源码光标停在 `L46` 后切回纯预览，无选区时隐藏旧行号，选中 `2. Regional Latency Table` 后面包屑即时同步为 `h2 2. Regional Latency Table`、复制引用胶囊同步为 `L6`（`docs/report.md:L6`）。注：后续二次构建期间共享工作区另有并行未提交改动在 `FileEditorPane.header.tsx` 注入了 `previewHeading?.() ?? activeBreadcrumbSymbol()`，该文件不在本提交范围内，后续并行合入时需保持显式选区优先于滚动标题。 |
| R11-07 Git 提交先写说明后暂存出现显式范围变化警告与清晰确认按钮 | **通过** | `08-r11-07-scope-warning-zh-light.png`（中文浅色）与 `10-r11-07-scope-warning-en-dark.png`（英文深色）：先写说明再点击全部暂存后，纵向堆叠警告横幅清晰说明范围变化并展示 `确认范围：仅提交已暂存的更改` / `Confirm scope: Commit staged changes only` 按钮，点击后警告消失且提交按钮立即恢复可用。 |
