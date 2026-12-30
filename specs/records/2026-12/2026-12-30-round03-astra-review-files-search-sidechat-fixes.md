# Round 3 / 10 · Astra 实机深度审计（右栏 Review / Git Diff、文件树、编辑器/Markdown 预览、工作区搜索与 Side Chat）与根因修复方案

## Recall

### 用户原始要求
- `让astra持续做10轮修复`
- `用6.3ASTRA，不要用luna`（本轮审计、修复后复测及后续 Round 4–10 全流程锁定 `openai/gpt-6.3-astra`）

### Round 3 并行 Astra 实机基线（均 100% `openai/gpt-6.3-astra`）
- **Astra 3A（端口 `19955` · `invoice-cli` · `feat/discounts` 分支 · 9/9 条持久化助手消息均为 `openai/gpt-6.3-astra`，0 HTTP 4xx/5xx，0 控制台/页面错误，`bun test` 17/17 通过，UI 真实提交 `5086670`）**：
  - 覆盖右栏标签页（复验 `R2-06` 在 `396px`/`556px`/`667px` 下无标签碰撞与 `... N` 溢出菜单）、Session / Git / Branch 三模式切换、Unified / Split 视图、Find in version text、逐文件与逐 hunk 暂存/取消暂存、丢弃确认弹窗、行内 Diff 评论转真实 AI 修改并自动刷新、Git 提交抽屉、Commit History / Stash / Branch Switcher、深色主题与 `1280×800 @ 125%/150%`。
- **Astra 3B（端口 `19956` · `markdown-notes-kit` · Main Chat 5/5 + Side Chat 6/6 = 11/11 条持久化助手消息均为 `openai/gpt-6.3-astra`，0 HTTP 4xx/5xx，0 控制台/页面错误，`bun test` 7/7 通过）**：
  - 覆盖文件树展开/过滤/仅看变更/新建文件与目录/重命名/删除（取消与确认）磁盘同步、Markdown Preview / Split / Outline 跳转、JSON Tree、Code Outline、脏状态与 `Ctrl+S` 保存、未保存关闭守卫、`Ctrl+F`/`Ctrl+H` 查找替换、工作区搜索（大小写/全词/正则/包含排除/替换预览与写盘）、Problems LSP 诊断跳转、Deliverables 徽章（复验 `R2-09` 无常驻蓝点）、Side Chat 实时流式问答与主会话隔离、深色主题 `1280×800 @ 125%/150%`。

### 全仓检索与契约边界确认
- **工作区并发脏文件避让**：当前工作区存在并行任务未提交改动（`packages/channel-runtime/src/adapters/matrix.ts`、`packages/opencorvus/src/server/routes/experimental.ts`、`packages/opencorvus/src/server/routes/vcs.ts`、`packages/overlay/src/i18n/en-US.json`、`packages/overlay/src/i18n/zh-CN.json`、`specs/README.md`、`specs/records/2026-12/README.md`）。本轮全部 10 项修复严格落在干净前端源码文件，不触碰上述并行脏文件；索引更新采用精准补丁暂存。
- **已核验为显式设计契约（不改动）**：
  - `Saved comparison`（`saved_session_interval`）与 `Tool edits`（`tool_interval`）在 `packages/overlay/src/services/diff.ts:62-84`、`diff-change-group-identity.test.ts` 与 `recorded-tool-comparison.test.ts` 中为刻意保留的双观察源与非重叠统计边界，不合并篡改观测来源。
  - Git 工作区模式因后端直接返回可暂存 unified patch 而禁用客户端 `Ignore whitespace`（`DiffView.tsx:402`），扩展需改动当前被并行任务修改的 `routes/vcs.ts`，故本轮不越界改动。
  - 代码编辑器窄栏响应隐藏空白/EOL/语言项（`workspace.03b-editor-code.css:155-191`）、行内评论暂存草稿至主输入框、Review 文件列表窄幅隐藏行统计均已确认是既定契约。

### 本轮零冲突单源根因修复清单（10 项）
1. **R3-01（P1 · Side Chat 重开/刷新后无法随异步 Markdown/Shiki 代码块渲染自动跟底，时间戳与“引用至主对话”被裁切且不显示回底按钮）**：
   - 根因：`packages/overlay/src/utils/dom-utils.ts:245-257`（`syncObservedContentElements`）仅对 `el.children` 注册 `ResizeObserver`。在 `SideChatPanel.tsx` 中 `.side-chat-panel__scroll` 的唯一直接子元素是 `<QuotationSelection>` 渲染的 `<div class="quotation-scope">`，其样式为 `display: contents`（`side-chat.css:1-3`）。按规范 `display: contents` 不生成布局盒，永远不触发 `ResizeObserver`，导致 `scrollToBottom()` 之后异步 Shiki 高亮拉高内容时无法跟底，而 `tracking()` 维持 `true` 又屏蔽了回底按钮。
   - 修复：在 `packages/overlay/src/utils/dom-utils.ts` 抽取并导出单源辅助函数 `collectObservedScrollChildren(root)`，递归穿透 `display: contents` 包装节点，对真实生成布局盒的后代节点注册 `ResizeObserver`（同时保留 `data-follow-size="managed"` 排除语义），并在 `scrollToBottom()` 内同步刷新观察集合。
2. **R3-02（P1 · 窄右栏 `<= 27.7em` 下 Split Diff 纵排堆叠时未折叠左侧未变更上下文行，导致每行未改动代码重复打印两遍）**：
   - 根因：`packages/overlay/src/styles/surfaces/diff.css:489-524` 在 `@container diff-comparison (max-width: 27.7em)` 下将 `.diff-split-row` 切换为单列并隐藏 `data-kind="empty"`，却同时保留了 `data-side="left"` 与 `data-side="right"` 的 `data-kind="context"` 单元格。
   - 修复：在窄幅容器查询中隐藏 `.diff-split-row[data-kind="context"] .diff-split-cell[data-side="left"]:not([data-commenting="true"])`，对仅含单侧单元格的行去掉冗余虚线底边，并让 `.diff-split-header` 保持紧凑双列单行不浪费垂直空间。
3. **R3-03（P1 · `1280×800 @ 150%` 下代码编辑器 `Ctrl+H` 查找替换面板垂直裁切 `Replace all` 按钮）**：
   - 根因：`packages/overlay/src/styles/surfaces/workspace.03b-editor-code.css:261-313` 仅对 `[data-md-split="true"]` 启用紧凑 flex 查找替换排版（隐藏 `<br>` 并紧凑化输入框/按钮），且 `@container file-editor-pane (max-height: 460px)` 采用未缩放像素阈值，在 150% 缩放的标准代码编辑器下无法命中，导致 5 行展开溢出 `max-height: 48%` 截断底部按钮。
   - 修复：在 `workspace.03b-editor-code.css` 将紧凑 flex `.cm-panel.cm-search` 排版推广至 `@container code-editor-shell (max-width: 40em)`（随 `--ui-scale` 缩放），并为 `.cm-panels:has(.cm-search)` 适度放宽高度上限至 `min(56%, ...)` 且提供细滚动条与底部安全内边距。
4. **R3-04（P1 · `1280×800 @ 150%` 下 Markdown 写作工具栏因 `nowrap + scrollbar-width: none` 静默腰斩 `Quote` 并完全隐藏 `Insert image`）**：
   - 根因：`packages/overlay/src/components/DocumentTools.css:81-93` 中 `.markdown-writing` 使用 `flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none;`。
   - 修复：改为 `flex-wrap: wrap; overflow-x: visible; row-gap: var(--ui-gap-3xs);`，在窄栏/高缩放下自动紧凑折行，保证所有写作操作 100% 可见可点。
5. **R3-05（P2 · `1280×800 @ 150%` 下 Side Chat 输入栏状态文案 `Main conversation stays on / track` 局促折行）**：
   - 根因：`packages/overlay/src/styles/surfaces/side-chat.css:379-385` 的 `@container side-chat (max-width: 420px)` 使用未随 `--ui-scale` 缩放的 `px`。
   - 修复：改为随字号缩放的 `@container side-chat (max-width: 34em)`，在 150% 窄右栏下干净切换整行左对齐显示。
6. **R3-06（P2 · Git 长 Hunk 标题将 `Stage hunk` / `Unstage hunk` 按钮顶到第 3 行左对齐）**：
   - 根因：`packages/overlay/src/styles/surfaces/editor-review.css:388-411` 对 `.git-hunk-header` 使用 `flex-wrap: wrap` 并对 `code` 使用 `white-space: normal`，尽管 `DiffView.tsx:287` 已提供完整 `title={hunk().header}`。
   - 修复：`.git-hunk-header` 固定 `flex-wrap: nowrap`、`code` 单行省略号截断（`white-space: nowrap; overflow: hidden; text-overflow: ellipsis;`），并移除 `diff.css` 窄幅对 `.git-hunk-header` 的 `flex-wrap: wrap` 覆盖。
7. **R3-07（P2 · Review 滚动或打开行内评论时顶部 `Session | Git | Branch` 工具栏被滚出或腰斩）**：
   - 根因：`packages/overlay/src/styles/surfaces/changes.01-toolbar-commit.css` 的 `.changes-panel-toolbar` 位于滚动容器 `.file-changes-body > .file-changes-view` 内却未启用 `position: sticky`。
   - 修复：为 `.changes-panel-toolbar` 增加 `position: sticky; top: 0; z-index: var(--ui-z-sticky);`，为 `.changes-review-workspace` / `.git-commit-review` 增加 `isolation: isolate` 防止内部粘性工具栏压盖，并在 `.file-changes-body > .file-changes-view` 增加 `scroll-padding-top` 及在 `file-changes-model.tsx` `revealDiffInStackedReview` 中扣除粘性栏高度。
8. **R3-08（P2 · Diff 行内评论输入框使用定高 2 行 `<textarea>` 导致多行评论首行被裁切）**：
   - 根因：`packages/overlay/src/components/DiffView.rows.tsx:66-92` 未使用项目已有的单源 `<AutoGrowTextarea>` 基础组件。
   - 修复：改用 `<AutoGrowTextarea maxLines={6} ... />`（复用现有组件，无双源），多行评论平滑自适应增高。
9. **R3-09（P2 · Git 丢弃文件 / 删除 Stash 确认弹窗主按钮使用普通 `accent` 而非危险 `danger` 语义色）**：
   - 根因：`GitDrawers.tsx` `GitMutation` 与 `changes-controller.ts:186` 未透传 `AppDialogHost` 已支持的 `okTone`。
   - 修复：为 `GitMutation` `confirm` 增加可选 `tone?: "accent" | "danger"`，在 `runGit` 透传 `okTone: confirm.tone`，并对 `discard` 与 `drop` Stash 传入 `tone: "danger"`。
10. **R3-10（P2 · Git 每次暂存/取消暂存/丢弃均触发重复顺序 `GET /vcs/status` + `GET /vcs/diff` 导致 2.3s–3.7s UI 滞后）**：
    - 根因：`changes-controller.ts` 在 `runGit` `finally` / `onCommitted` / `handleSwitchBranch` 递增 `vcsRefreshToken`，同时 `changes-read.ts` 的 SSE `work-ledger.file-changed` 监听在写入期间与写入后自回声窗口再次递增 `vcsRefreshToken`，引发多次中止与串行重拉。
    - 修复：在 `packages/overlay/src/components/changes-read.ts` 建立单源 VCS 刷新协调器（抽离纯策略函数 `createVcsRefreshGate` 便于单测）：写入进行中抑制 SSE 触发；写入结束后由 `refreshVcsAfterMutation()` 取消挂起定时器、记录自回声时间戳并同步触发单次权威刷新；自回声窗口（`450ms`）内忽略自身写操作引发的重复 `file-changed` 回声，真实外部多文件事件则以 `120ms` 合并为单次刷新。

## Verification Log

### 1. 聚焦正向单元测试与 CSS 令牌策略检查
- `bun run --cwd packages/overlay test:unit test/round03-review-scroll-vcs-contracts.test.ts test/wave56-css-token-policy.test.ts test/diff-change-group-identity.test.ts test/review-focus-session-scope.test.ts`：**15 pass, 0 fail**（50 expect calls）：
  - `R3-01`：`collectObservedScrollChildren` 递归穿透嵌套 `display: contents` 包装节点，返回真实布局盒并尊重 `data-follow-size="managed"` 排除语义。
  - `R3-10`：`createVcsRefreshGate` 在写入中抑制 SSE、写入结算后同步触发单次权威刷新、自回声窗内忽略重复 `file-changed`，并对外部突发多文件 SSE 合并为单次刷新。
- `bun run --cwd packages/overlay check:css-tokens`：**通过**（16,121 引用、300 全局令牌、138 样式表与 1,007 TS/TSX 全部符合设计语言与对比度约束）。

### 2. 类型检查、模块拓扑、文档索引与前端构建
- `bun run --cwd packages/overlay typecheck`：退出码 `0`。
- `bun run check:module-topology`：退出码 `0`（0 循环依赖）。
- `bun run --cwd packages/overlay build:vite`：退出码 `0`。
- `bun run check:architecture-index`：退出码 `0`。

### 3. 真实 `openai/gpt-6.3-astra` 可见 Chromium GUI 端到端复测与人工高清审图
- **模型锁定核验**：预检投影 `openai/gpt-6.3-astra` 并通过 `POST /global/providers/openai/test` 实测连通；持久化助手消息共 **11 / 11（100%）`openai/gpt-6.3-astra`**，HTTP 4xx/5xx = `0`，控制台错误 = `0`，页面异常 = `0`，样本仓库磁盘 `bun test` = **3 pass, 0 fail**。
- **逐项实机指标与高清审图确认（`01`–`07` 共 7 张可见 Chromium 截图人工核验）**：
  - `R3-01` & `R3-05`（`01-r3-sidechat-150-dark.png`）：`1280×800 @ 150%` 深色刷新重开 Side Chat 后精确粘底（`distFromBottom: 0`，`Quote in main conversation` 完整可见 `+8.6px`），底栏 `Main conversation stays on track` 单行满宽（`451×25px`）无折行。
  - `R3-03`（`02-r3-code-find-replace-150-dark.png`）：`1280×800 @ 150%` 深色代码编辑器 `Ctrl+H` 查找替换收拢为 3 行紧凑排布（`panelsHeight: 124 === panelsScrollHeight: 124`，`Replace all` 距底边余量 `39.7px`）。
  - `R3-04`（`03-r3-md-writing-toolbar-150-dark.png`）：`1280×800 @ 150%` 深色 Markdown 分栏写作栏无横向溢出（`clientW: 494 === scrollW: 494`，`flex-wrap: wrap`），`Quote` 与 `Insert image` 均 100% 可见可点。
  - `R3-06`（`04-r3-git-hunk-header.png` / `06-r3-narrow-split-sticky-autogrow.png`）：长上下文 Git Hunk 标题单行省略号截断，`Stage hunk`/`Unstage hunk` 稳固右对齐在同一行（`sameRow: true, btnRightOfCode: true`）。
  - `R3-10`：点击暂存单文件后 2.8s 观测窗口内仅触发 **1 次** `GET /vcs/status`（+1 staged +1 unstaged 共 3 次请求），彻底消除重复串行拉取滞后。
  - `R3-09`（`05-r3-discard-danger-dialog.png`）：丢弃更改确认弹窗主按钮呈现高对比红色危险语义（`data-tone="danger"`, `rgb(200, 30, 30)`）。
  - `R3-07` & `R3-08`（`06-r3-narrow-split-sticky-autogrow.png`）：外层滚动 `384px` 且打开 4 行行内评论时，顶部 `Session | Git | Branch` 工具栏保持 `position: sticky` 零裁切（`toolbarTopDelta: 0`）；行内评论 `AutoGrowTextarea` 自动增高至 `158px`（`scrollHeight: 157 === clientHeight: 157`）完整显示首行至末行。
  - `R3-02`（`07-r3-02-narrow-split-stacked.png`）：`1024×680 @ 125%` 窄容器（`compWidth: 329px <= 27.7em`）深色 Split Diff 下 `- Original | + Modified` 紧凑单行双列，6 个未改动上下文行均精确单次渲染（`visiblePerRow: [1, 1, 1, 1, 1, 1]`），零重复代码行。

