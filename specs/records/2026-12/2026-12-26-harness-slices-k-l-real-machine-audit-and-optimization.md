# OpenCorvus Harness 双切片实机深度审计（Slices K–L，23 项确认缺陷 / 17 项零冲突根治）源码优化与复验方案

> **日期**：2026-12-26
> **状态**：已完成（17 项零冲突优化全部实机与门禁验收通过；6 项并行文件冲突已登记隔离）
> **基线提交**：`c2750b9d5`（实施与交付基于最新共享主线 `ce81bd778` 及上游合流）
> **实机取证基线（严格只读、零仓内写入、零端口/进程/凭据残留）**：
> - **Astra Slice K（端口 `17871`/`17873`，28m55s）**：覆盖智能体客户端协议（Agent Client Protocol，ACP）标准输入输出（Standard Input/Output，stdio）服务、持续目标控制器（Continuous Goal Controller）与冷重启恢复、项目记忆 / 速记（QuickNote）/ 上下文压缩、文件工作台 / 批量搜替 / 语言服务器协议（Language Server Protocol，LSP）、伪终端（Pseudo-Terminal，PTY）与 Git/工作树（Worktree）全链路（583 次 HTTP 请求、66 次 ACP RPC、187 次流式模拟请求、22/22 项冷重启一致性比对）；实证确认 **14 项开放缺陷（1 P1 / 8 P2 / 5 P3）**。
> - **Astra Slice L（端口 `17872`/`17874` + Node.js 有头可见 Chromium `headless: false`，45m30s）**：覆盖流式排队队列（`QueueDock`）与持续目标界面、右侧停靠栏开发工作台（文件树 / 编辑器磁盘冲突 / Git 差异与暂存 / 真实 PTY 终端 / 全局搜替）、10 类交互产物内嵌/右栏/全屏矩阵，以及指令面板（`Ctrl+K`）、设置面与会话生命周期（留存 **233 张实屏原始 PNG 截图**，覆盖 `zh-CN` 浅色 `1440×900`/`1280×800` 与 `en-US` 深色 `1440×900`/`1024×760`，主协调器已通过 `read_file` 人工逐张复核全部 10 张核心缺陷现场截图）；实证确认 **9 项开放缺陷（4 P2 / 5 P3）**。
> - **合计与零冲突边界**：两路合计 **23 项独立确认缺陷（1 P1 / 12 P2 / 10 P3）**；本次落地其中全部 **17 项零并行冲突根因优化（含唯一 P1、9 P2、7 P3）**，其余 6 项因目标文件当前由并行 Round 17 Wave 94/95 独占修改（`acp/{agent,session}.ts`：`K-04`/`K-05`/`K-10`/`K-11`；`right-dock/controller.ts`：`L-04`；`app/work-ledger-actions.ts`：`L-09`）明确记录在并行隔离台账中，严禁交叉覆盖。

---

## Recall（原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 硬约束与不可回退指标
- **单一事实来源与根因修复**：禁止 fallback（后备路径）、旧协议兼容层、双读写、影子状态或表面补丁；保持所有大语言模型（Large Language Model，LLM）交互流式；严禁显式 `any` 或 TypeScript（TS）抑制注释；保持 `0/0/0` 模块循环依赖、Workspace 包循环 `0`、Knip 生产死代码 `0`。
- **数据库兼容边界**：绝不改写已交付的 OCV2（OpenCorvus SQLite v2）v1–v30 迁移；本次全部 17 项优化零 schema 变更，完全保留既有数据库与用户记忆/会话记录。
- **共享工作区并发零冲突围栏**：严格避让并行 Round 17 Wave 94/95 正在编辑的 `acp/{agent,session}.ts`、`right-dock/controller.ts`、`QueueDock.tsx`、`ConfigPanels.tsx`、`app/work-ledger-actions.ts` 等 206 个脏文件；仅修改本方案明确列出的完全干净文件，以及在 `packages/overlay/src/i18n/{en-US,zh-CN}.json` 与两份 `specs/**/README.md` 上仅精确提交本任务的单行/单键 hunk。
- **测试与用户界面（User Interface，UI）验收红线**：
  - 后端非 UI 改动配聚焦**正向契约测试**（新建 `packages/opencorvus/test/harness-slices-kl-remediation.test.ts`），同步更新 `test/server/vcs-info-contract.test.ts` 的未提交仓库分支断言，严禁新增或保留负向测试。
  - 前端非 UI 逻辑配纯函数正向契约测试（新建 `packages/overlay/test/slices-kl-coherence.test.ts`），**严禁新增、修改或运行任何 UI 自动化测试**。
  - UI 视觉验收在全新隔离端口 **`17876`/`17877`** 启动源码服务（加载重建后的 `packages/overlay/dist-vite`）+ **Node.js 可见有头 Chromium（`headless: false`）**，覆盖 `zh-CN` 浅色与 `en-US` 深色多视口，由主协调器使用 `read_file` 人工逐张复核全部复验截图。
- **进程与 Git 安全红线**：严禁触碰安装版 `OpenCorvus`（`7878`）或生产库；严禁按进程名查杀；严禁改动保护文件；严禁 `git reset`/`git clean`/`git rebase`/`--force`/`--no-verify`；提交后自动拉取合并并推送至 `origin/main`。

### 3. 已读源码、人工复核截图与全仓搜索基线
- **主协调器逐行核验源码**：
  - 后端：`memory/{index,search,search-text}.ts`、`tool/memory.ts`、`quicknote/{routes,service,text-processor}.ts`、`project/vcs.ts`、`file/{replace-plan,ripgrep}.ts`、`server/routes/file.ts`、`server/error-handler.ts`、`permission/{authority-contracts,authority-execution}.ts`、`acp/agent-events.ts`、`session/{compaction-fold,message}.ts`，以及全仓搜索 `MemoryFile.key`、`expectedBranch`/`unborn`、`stable-key-contract.test.ts`、`vcs-info-contract.test.ts`、`vcs-review-preconditions.test.ts`。
  - 前端：`components/{goal-editor,ContinuousGoalControl,ContinuousGoalControl.budgets,QueueDock.state,ConversationTurnControl}.tsx`、`services/continuous-goal.ts`、`utils/{continuous-goal-presentation,tool.failure}.ts`、`store/conversation-ui.ts`、`components/interactive-artifact/{SpreadsheetArtifact.tsx,univer-spreadsheet-adapter.js,PresentationArtifact.tsx,PresentationArtifact.css}`、`components/settings/NetworkPanel.tsx`。
- **人工逐张视觉复核的 10 张 Slice L 实屏截图**：
  `en-goal-limit.png`（`L-01`）、`zh-goal-stop.png`（`L-02`）、`zh-terminal-close.png`（`L-04`）、`en-supplies.png` 与 `en-sheet-reset.png`（`L-05`）、`en-slide-measured.png`（`L-06`）、`en-proxy-draft.png`（`L-07`）、`zh-rejected.png` 与 `zh-denial-details.png`（`L-08`）、`en-fork-edit.png`（`L-09`）。

---

## 源码根因优化架构设计（两批次、17 项零冲突落地）

### 批次 1：后端记忆/速记、Git 分支真值、替换规划、搜索/权限错误契约、ACP 回放与压缩投影（10 项）

| 编号 | 级别 | 根因修复设计（单一事实来源） | 目标文件 |
| --- | --- | --- | --- |
| **`K-01`** | **P1** | 消除语义记忆键 `C++` 与 `C#` 碰撞覆写：`memory/index.ts` `normalizeKey(raw)` 在兼容既有纯字母数字/连字符键契约（`stable-key-contract.test.ts` 全通过，如 `RÉSUMÉ_记录!` → `re-sume-记录`、句尾 `.` 仍剔除）前提下，保留技术标识符语义符号（`+` `#` `@` `/` `:` `$` `&` `*` `~` `=` 及词内 `.`），并要求至少含一个 Unicode 字母或数字，使 `C` → `c`、`C++` → `c++`、`C#` → `c#`、`node.js` → `node.js` 无损可区分且确定性幂等，零 schema 变更。 | `packages/opencorvus/src/memory/index.ts` |
| **`K-02`** | P2 | 消除未提交仓库 `Vcs.info().branch` 与 `Vcs.branch()` 自相矛盾：① `project/vcs.ts` `parsePorcelainV2()` 返回 `branch: rawBranch`（保留真实符号分支名，由 `commit: undefined` 区分未提交 HEAD）；② `currentBranch()` 改用 `currentProject().directory` 与 `info()` 统一对齐链接 Worktree；③ 同步更新 `Vcs.Info` 注释与过期单测 `test/server/vcs-info-contract.test.ts`，使首次提交前的分支确认 `expectedBranch` 精准拦截 `main → changed` 漂移。 | `packages/opencorvus/src/project/vcs.ts`, `packages/opencorvus/test/server/vcs-info-contract.test.ts` |
| **`K-03`** | P2 | 消除 `file/replace-plan.ts` 重复目标路径静默丢弃前序范围与隐藏冲突：构建目标表时按规范路径（Windows 大小写不敏感）检测重复目标，命中重复立即抛出 `File.InvalidPathError`（HTTP `400`），避免跳过已审阅范围或掩盖 409 冲突。 | `packages/opencorvus/src/file/replace-plan.ts` |
| **`K-06`** | P2 | 补齐持续目标控制消息在 ACP 回放中的结构化来源元数据：`acp/agent-events.ts` `processMessage()` 在 `user_message_chunk` / `agent_message_chunk` 更新载荷上附加 `_meta: { opencorvus: { author, ...(wakeReason ? { wakeReason } : {}) } }`，保留标准 ACP 互操作角色同时完整传递 `goal-controller` 与 `wake_reason`。 | `packages/opencorvus/src/acp/agent-events.ts` |
| **`K-07`** | P2 | 禁止纯空白内容清空语义笔记或生成空白 QuickNote：① `memory/index.ts` 新增 `InvalidContentError`（映射 HTTP `400`），在 `writeFile`/`writeChunks` 拒绝 `content.trim().length === 0`（及 `fileMetadata` 拒绝空白 `title`），`tool/memory.ts` 同步校验；② `quicknote/routes.ts`、`quicknote/text-processor.ts`、`quicknote/service.ts` 统一拒绝全空白（含全角/表意空格）内容，保留合法内容的原始缩进不变。 | `packages/opencorvus/src/memory/index.ts`, `packages/opencorvus/src/tool/memory.ts`, `packages/opencorvus/src/quicknote/{routes,service,text-processor}.ts`, `packages/opencorvus/src/server/error-handler.ts` |
| **`K-08`** | P2 | 消除非法搜索正则/Glob 返 HTTP `500`：`file/ripgrep.ts` 定义 `Ripgrep.InvalidQueryError`（`RipgrepInvalidQueryError`），在 ripgrep 退出码 2 且 stderr 命中正则语法或 Glob 语法错误时抛出该命名错误，并在 `server/error-handler.ts` 映射为 HTTP `400`；运维型 I/O 失败仍保持脱敏 `500`。 | `packages/opencorvus/src/file/ripgrep.ts`, `packages/opencorvus/src/server/error-handler.ts` |
| **`K-09`** | P2 | 消除权限回复超出可选范围返 HTTP `500`：`permission/authority-contracts.ts` 定义 `PermissionDecisionIneligibleError`，在 `permission/authority-execution.ts` 校验 `!request.choices.includes(input.decision)` 时抛出，并在 `server/error-handler.ts` 映射为 HTTP `400`（对齐 `server/routes/permission.ts` 已声明的 `400/404` 契约）。 | `packages/opencorvus/src/permission/{authority-contracts,authority-execution}.ts`, `packages/opencorvus/src/server/error-handler.ts` |
| **`K-12`** | P3 | 修复语义记忆搜索含标点技术词（如 `C++`、`C#`、`foo-bar`）在 `limit: 1` 下被普通 `C` 压过：`memory/search.ts` 提取原始查询中含标点的技术词，在 `candidateWindow` 排序阶段（`LIMIT` 之前）对 `mc.content`/`mf.title` 字面子串精确命中施加优先排序权重，确保 `C++` 精准排在首位。 | `packages/opencorvus/src/memory/search.ts` |
| **`K-13`** | P3 | 修复语义记忆 Markdown 读回丢失行首缩进与多插 `\n\n`：`memory/index.ts` `splitChunks()` 当整体内容在单块 token 预算内直接原样保留，分块时保留原始边界换行使拼接可逆；`readFileInProject()` 仅在旧库已裁剪且边界无换行的历史分块间补 `\n\n`，新写入笔记 100% 无损读回。 | `packages/opencorvus/src/memory/index.ts` |
| **`K-14`** | P3 | 阻止被拒压缩摘要正文继续膨胀后续 LLM 提示词：`session/message.ts` 对 `author === "compaction"`（或 `mode === "compaction"`）且非有效检查点（`!continuation`）的失败压缩助手记录，保留 `<assistant-diagnostics>` 有界诊断但不再将被拒摘要长文作为普通助手消息注入后续模型请求。 | `packages/opencorvus/src/session/message.ts` |

---

### 批次 2：Overlay 持续目标实时同步、队列键盘焦点、表格切页保持、窄栏演示可读性、代理草稿留存与拒批中文化（7 项）

| 编号 | 级别 | 根因修复设计（单一事实来源） | 目标文件 |
| --- | --- | --- | --- |
| **`L-01`** | P2 | 根治持续目标设置弹层与底部状态栏计数/状态/动作分裂：`goal-editor.tsx`、`ContinuousGoalControl.tsx`、`ContinuousGoalControl.budgets.tsx` 引入单一实时读视图 `liveGoal`（同 `id` 优先取最新 `goal()`）；弹层标题状态徽标、原因、更新时间、已用词元/已接受轮次与暂停/调整恢复按钮全部直读 `liveGoal`，且当用户尚未修改预算输入框（未脏）时自动将最新 `goal()` 同步入 `editing`（仅当存在未保存预算编辑且版本漂移时才触发修订冲突提示）。 | `packages/overlay/src/components/{goal-editor,ContinuousGoalControl,ContinuousGoalControl.budgets}.tsx` |
| **`L-02`** | P3 | 消除停止运行后“需重新开启会话”与可用「恢复」按钮文案矛盾：校准 `en-US.json` 与 `zh-CN.json` 中 `continuous_goal.reason.owner_cancelled` 文案为“当前执行已停止，目标已暂停。准备好后可直接点击恢复。 / Execution was stopped and the goal was paused. Resume when ready.”。 | `packages/overlay/src/i18n/{en-US,zh-CN}.json` |
| **`L-03`** | P3 | 修复 `QueueDock` 行内编辑 `Ctrl+Enter` 保存后键盘焦点跌落至 `BODY`：`QueueDock.state.tsx` `saveEdit()` 在移除行内编辑器前检测焦点是否位于当前行，保存成功后在微任务中若焦点跌回 `document.body` 则精准交还至同一存活行的 `[data-ui="queue-dock-edit"]`（或行内首个可用操作按钮）。 | `packages/overlay/src/components/QueueDock.state.tsx` |
| **`L-05`** | P2 | 修复只读电子表格停靠到右栏或全屏展开时重置回首个工作表：`store/conversation-ui.ts` 新增按 `stateKey` + `authority` 隔离的 `artifactSpreadsheetActiveSheet` 读视图状态（独立于 `editable`）；`univer-spreadsheet-adapter.js` 支持挂载时恢复 `initialSheetId`（在设只读前激活）、暴露 `activeSheetId()` 并新增 `observeActiveSheet` 实时订阅 `univerAPI.Event.ActiveSheetChanged`；`SpreadsheetArtifact.tsx` 挂载恢复、切换工作表时实时写入并在卸载前再次同步，彻底消除 SolidJS 挂载与卸载顺序竞态。 | `packages/overlay/src/store/conversation-ui.ts`, `packages/overlay/src/components/interactive-artifact/{SpreadsheetArtifact.tsx,univer-spreadsheet-adapter.js}` |
| **`L-06`** | P3 | 改善窄右栏（`1024×760` 下约 `380px`）演示文稿缩至 ~9px 难以阅读的问题：`PresentationArtifact.tsx` 在 `ResizeObserver` 监测到宿主宽度 `< 520px` 时切换 `data-narrow="true"` 并按窄栏友好逻辑画布宽度（`560px`）重排 Reveal，配合 `PresentationArtifact.css` 窄栏紧凑内边距与字号比例，使正文在 380px 停靠栏中保持清晰可读（~14–16px 视觉字号），宽栏与全屏模态仍保持标准 960px 比例。 | `packages/overlay/src/components/interactive-artifact/{PresentationArtifact.tsx,PresentationArtifact.css}` |
| **`L-07`** | P2 | 消除切换设置标签页静默丢失未保存代理表单：`settings/NetworkPanel.tsx` 引入仅驻留内存、按 `scopeIdentity` 隔离的未保存草稿缓存（绝不落盘至本地存储以保护密码字段，在保存、删除、切换项目或权限权威变更时自动清空），切去外观等标签再切回网络页时完整保留未保存输入。 | `packages/overlay/src/components/settings/NetworkPanel.tsx` |
| **`L-08`** | P3 | 修复中文界面权限拒批泄露英文原文 `The operator denied this Tool call.`：`utils/tool.failure.ts` 同时识别 `PermissionRejectedError` 与 `RejectedError` 及 `permission-denied`，并将平台固定默认英文拒批提示收敛至本地化标题（`权限已被拒绝`）与引导文案，同时完整保留操作员手写的自定义拒绝理由原文。 | `packages/overlay/src/utils/tool.failure.ts` |

---

### 并行隔离台账（由 Round 17 Wave 94/95 当前独占文件，本轮不交叉触碰）

| 编号 | 级别 | 所属独占文件（当前工作区已有并行改动） | 处理策略 |
| --- | --- | --- | --- |
| `K-04`, `K-05`, `K-10`, `K-11` | 2 P2 + 2 P3 | `packages/opencorvus/src/acp/{agent,session}.ts` | 已保留实机复现证据，待并行轨道提交合流后单独收敛 |
| `L-04` | P2 | `packages/overlay/src/components/right-dock/controller.ts` | 同上（Wave 95 正在治理右栏标签分配器） |
| `L-09` | P3 | `packages/overlay/src/app/work-ledger-actions.ts` | 同上（Wave 95 正在修改该文件） |

---

## 验收与实机复验计划

1. **后端聚焦正向契约测试**：新建 `packages/opencorvus/test/harness-slices-kl-remediation.test.ts`，正向覆盖 `K-01`、`K-02`、`K-03`、`K-06`、`K-07`、`K-08`、`K-09`、`K-12`、`K-13`、`K-14`，并重跑既有 `stable-key-contract.test.ts`、`vcs-info-contract.test.ts`、`vcs-review-preconditions.test.ts`、`chunk-project-ownership.test.ts`、`search-han-text.test.ts`。
2. **前端非 UI 纯契约测试**：新建 `packages/overlay/test/slices-kl-coherence.test.ts`，正向覆盖 `L-08`（`PermissionRejectedError` 中英文格式化与自定义原因保留）、`L-05`（`artifactSpreadsheetActiveSheet` 存取与权威隔离）及 `L-02`（`continuousGoalReasonLabel("paused", "owner_cancelled")` 双语准确提示）。
3. **全仓静态门禁**：执行 `packages/opencorvus` `typecheck`、`packages/overlay` `typecheck` / `check:i18n` / `check:css-tokens` / `build`、`check:module-topology`、`check:package-topology`、`check:architecture-index`、`api:routes-check`、`docs:check`、`check:dead-code`。
4. **独立隔离实机 + Node.js 有头可见 Chromium（`headless: false`）双语明暗复验（端口 `17876`/`17877`）**：
   - 实机复验 `L-01`（持续目标弹层保持打开跨越预算上限时实时同步 `Budget reached`、3/3 轮、实时词元数与 `Adjust & resume` 按钮）、`L-02`（停止后准确暂停提示）、`L-03`（`QueueDock` `Ctrl+Enter` 保存后焦点留在当前行编辑控件而非 `BODY`）、`L-05`（只读电子表格选中 `Supplies` 后停靠到右侧仍保留 `Supplies`）、`L-06`（`1024×760` 窄右栏演示文稿清晰可读）、`L-07`（网络代理输入未保存切换设置标签再返回后输入保留）、`L-08`（中文界面拒批显示 `权限已被拒绝` 无英文泄露），由主协调器使用 `read_file` 人工逐张复核全部复验截图并确认零控制台/页面/HTTP 错误。

---

## 交付与验收台账

| 阶段 | 提交范围 | 覆盖缺陷 | 自动化与门禁状态 | 实机复验状态 |
| --- | --- | --- | --- | --- |
| **Spec 落盘与索引** | `specs/records/2026-12/2026-12-26-harness-slices-k-l-real-machine-audit-and-optimization.md`、`specs/README.md`、`specs/records/2026-12/README.md` | Slice K（14）+ Slice L（9）共 23 项（落地 17 项零冲突 + 6 项并行隔离） | `docs:check`、`check:architecture-index` 全通过 | — |
| **批次 1（后端 10 项）** | `memory/{index,search}.ts`、`tool/memory.ts`、`quicknote/{routes,service,text-processor}.ts`、`project/vcs.ts`、`file/{replace-plan,ripgrep}.ts`、`permission/authority-{contracts,execution}.ts`、`server/error-handler.ts`、`acp/agent-events.ts`、`session/message.ts`、`test/server/vcs-info-contract.test.ts`、`test/harness-slices-kl-remediation.test.ts` | `K-01`, `K-02`, `K-03`, `K-06`, `K-07`, `K-08`, `K-09`, `K-12`, `K-13`, `K-14` | `harness-slices-kl-remediation.test.ts` **7/7（40 断言）通过**；既有记忆与 VCS 回归测试（`stable-key-contract` 7/7、`chunk-project-ownership` 8/8、`search-title` 5/5、`search-han-text` 13/13、`vcs-info-contract` 2/2、`vcs-review-preconditions` 1/1）全通过；`packages/opencorvus` `typecheck` 0 错误 | 通过（真实 SQLite/FTS5、真实 Git 仓库、真实 ripgrep、真实 HTTP 400 错误映射） |
| **批次 2（Overlay 7 项）** | `goal-editor.tsx`、`ContinuousGoalControl.tsx`、`QueueDock.state.tsx`、`conversation-ui.ts`、`SpreadsheetArtifact.tsx`、`univer-spreadsheet-adapter.js`、`PresentationArtifact.{tsx,css}`、`NetworkPanel.tsx`、`tool.failure.ts`、`i18n/{en-US,zh-CN}.json`、`test/slices-kl-coherence.test.ts` | `L-01`, `L-02`, `L-03`, `L-05`, `L-06`, `L-07`, `L-08` | `slices-kl-coherence.test.ts` **3/3（10 断言）通过**；`packages/overlay` `typecheck`、`check:i18n`（5793 keys）、`check:css-tokens`、`build` + `check:renderer-surface` 全通过；全仓 `check:module-topology`（0/0/0）、`check:package-topology`（0）、`api:routes-check`、`check:dead-code`（0）全通过 | **7/7 实屏复验通过**（独立端口 `17876`/`17877` + Node.js 有头可见 Chromium `headless: false`，0 console/page/HTTP 错误，全部 7 张复验截图均经人工 `read_file` 视觉确认，端口与进程零残留） |
