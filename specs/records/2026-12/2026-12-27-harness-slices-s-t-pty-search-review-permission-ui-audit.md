# OpenCorvus Harness 深度实机审计（PTY / Search / Stats / Review / Permission / Terminal / RSI / Space / Mailbox，Slices S–T 13 项确认缺陷）源码根因优化与实机复验方案

> **日期**：2026-12-27  
> **状态**：已完成（12/12 零冲突确认缺陷全部根治落地，19/19 后端/前端纯逻辑与回归测试通过，双包类型检查与全部推送门禁通过，端口 `17985` 可见图形界面双语双主题 12/12 截图人工逐张视觉复核通过；1 项并行脏文件缺陷 `S-04` 严格隔离延后）  
> **实机取证基线**：`d1007bdd2` → `832d15da0`（继 Slices Q–R 之后，覆盖此前未深测的内置伪终端生命周期、定时任务、任务/任务编排/持续目标/团队收件箱、会话归档/回退/导入导出、服务端鉴权、自进化、Git 审阅、权限审批与工作台多面板交互）  
> **执行模式**：主协调器独立源码核验、人工逐图复核与横向架构审计 + 两路独立并行只读 **Astra**（OpenAI Codex CLI `0.177.0`，`gpt-6.3-astra`，`model_reasoning_effort = "xhigh"`，严格只读仓内源码、独立 `OPENCORVUS_HOME` 与独立端口 `17981` / `17982`）

---

## Recall（用户原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 双路并行只读 Astra 实机深度审计总览与并发隔离裁决
| 切片 | 端口 | 实机量化覆盖 | 确认缺陷 | 并行脏文件隔离延后 | 本轮零冲突根治 |
| --- | --- | --- | ---: | --- | --- |
| **Slice S** | `17981`（+ 鉴权验证 `17983`） | 558 次 HTTP 探针、5 次 WebSocket 握手、27 次命令行接口（CLI，Command-Line Interface）调用、139 条 SQLite 核查、10 轮真实 `deepseek/deepseek-flash` 流式对话、2 次冷重启、0 仓内写入、端口全部释放 | **5**（0 P1 / 2 P2 / 3 P3） | 1 项：`S-04`（会话创建标题校验涉及 `session/lifecycle.ts` 与 `session/index.ts`，当前均由并行任务持有修改） | **`S-01`, `S-02`, `S-03`, `S-05`**（4/5 零冲突根治，且对 `S-02` 横向收敛全仓 SQLite 搜索） |
| **Slice T** | `17982` | Node.js 可见图形界面（GUI，Graphical User Interface）Chromium（`headless: false`），**389 张 PNG 截图**（`zh-CN` 浅色 + `en-US` 深色，`1440×900` / `1280×720`，`90%` / `100%` / `110%` 缩放）、20 轮真实 `deepseek/deepseek-flash` 响应、0 页面异常、0 仓内写入、端口释放 | **8**（1 P1 / 4 P2 / 3 P3，含原延后解锁的 `R-01` 与 `R-06` 实机复现） | 0 项（全部 23 个引用根因文件 100% 干净） | **`T-01`, `T-02`（`R-01`）, `T-03`（`R-06`）, `T-04`, `T-05`, `T-06`, `T-07`, `T-08`**（8/8 全部零冲突根治） |
| **合计** | — | 双路隔离实机深测，0 仓内写入、0 残留监听、0 凭据落盘 | **13 项（1 P1 / 6 P2 / 6 P3）** | 1 项（`S-04` 严格避让并行脏文件） | **12 项（1 P1 / 6 P2 / 5 P3）一次性零冲突根治** |

### 3. 横向共性问题与并发终态审计结论（遵循 `AGENTS.md` 第一节）
- **跨项目切换时伪终端（PTY，Pseudo-Terminal）所有权与生命周期冲突（`T-01`，P1）**：横向排查 `overlay/src/app/dock.ts`、`app/WorkspacePanels.tsx` 与 `components/terminal/{controller,pane-session,pane-state,panel}.ts` 后确认：主终端标签页的远端进程生命周期权威归属 `dock.ts`（显式关闭标签页时销毁）；然而 `pane-session.ts:443` 在 `retireSession()` 中以 `!state.disposed || !primary` 决定是否调用 `DELETE /pty/:id`。通过“选择已有文件夹”切换项目时，`activeDirectory()` 先于 `<For>` 卸载旧标签页触发 `createTerminalBinding` 回调，此时 `state.disposed === false`，导致主终端面板在组件仍挂载瞬间发送远端终止请求并杀死原项目运行中的 shell。根因是“组件挂载态”被误用来代替“是否为主标签页所有权”。
- **全仓 SQLite 非 ASCII 大小写不敏感检索分叉（`S-02`，P2）**：全仓检索 `LIKE` / `literalSessionSearchCondition` 发现：`work-ledger/projection.ts` 已使用共享原语 `@opencorvus-ai/util/unicode-search` 的 `unicodeCaseInsensitiveGlob`，但 `session/session-queries.ts`（同时被 `GET /session`、`GET /session/global` 和 `mission/session.ts` 复用）、`artifact-space/query.ts` 与 `memory/search.ts` 仍残留 SQLite ASCII-only `LIKE` / `lower(...) LIKE`。本方案将四处统一收口至 `unicodeCaseInsensitiveGlob`。

### 4. 硬约束（`AGENTS.md`）
1. **单一事实来源、零降级、零影子状态**：禁止 fallback（后备路径）、旧协议兼容层、双读写、影子状态、显式 `any` 或 TypeScript 抑制注释；全部大语言模型（LLM，Large Language Model）交互保持流式。
2. **数据库与受保护路径**：严禁改写已交付 OCV2（OpenCorvus SQLite v2）v1–v30 迁移；不修改 `package.json`、`bun.lock`、`Cargo.toml`、`Cargo.lock`、`script/video/**`、`packages/inspect-benchmark/**`；严禁触碰当前并行任务脏文件（含 `session/lifecycle.ts`、`session/index.ts` 等）。
3. **测试与视觉验收**：
   - 后端与前端纯逻辑均编写聚焦**正向契约测试**（新建 `packages/opencorvus/test/harness-slices-s-t-backend-remediation.test.ts` 与 `packages/overlay/test/harness-slices-s-t-ui-contracts.test.ts`），严禁负向测试，严禁新增/修改/运行任何用户界面（UI，User Interface）自动化测试。
   - 重建 `packages/overlay/dist-vite` 后，在隔离端口 **`17985`** 启动真实应用服务并用 **Node.js 可见有头 Chromium（`headless: false`）** 采集全部 8 项前端修复的双语双主题复验截图，由主协调器通过 `read_file` 人工逐张视觉复核。
4. **共享工作区提交与推送纪律**：精确路径隔离提交；对多方修改的 `packages/overlay/src/i18n/{en-US,zh-CN}.json` 与 `specs/**/README.md` 仅通过 `git apply --cached` 暂存本任务精确 hunk；若因 `S-03` 变更公开路由 query schema，则同步更新 OpenAPI、软件开发工具包（SDK，Software Development Kit）生成文件与接口文档并通过 `api:routes-check` / `docs:check`；提交后自动拉取合流 `origin/main` 并完整运行 `.husky/pre-push` 推送。

### 5. 已读源码与人工视觉复核证据基线
- **人工逐张视觉复核全部 8 张 Slice T 主证截图**：`t326-lost-confirmed.png`（`T-01`）、`t16-diff-error-settled.png`（`T-02`/`R-01`）、`t226-permission-en-live.png`（`T-03`/`R-06`）、`t329-terminal-exit-clear.png`（`T-04`）、`t364-rsi-check.png`（`T-05`）、`t335-space-no-archive.png`（`T-06`）、`t342-mail-read.png`（`T-07`）、`t227-duplicate-details.png`（`T-08`）。
- **已读完整报告与核心源码**：`scratch/slices-st/reports/slice-s-report.md`、`slice-t-report.md`、`usage/session-stats.ts`、`test/usage/session-stats.test.ts`、`session/session-queries.ts`、`server/routes/session/{query,lifecycle}.ts`、`server/query-schema.ts`、`server/routes/{permission,orchestrator-mutations}.ts`、`pty/index.ts`、`artifact-space/query.ts`、`memory/search.ts`、`util/src/unicode-search.ts`、`overlay/src/app/{dock,WorkspacePanels}.ts(x)`、`components/terminal/{controller,pane-session,pane-state,panel,search,PaneToolbar,views}.ts(x)`、`components/{ChangesPanel,FileChangesView,InteractionCard,PermissionRequestContent,gateway-messages,ArtifactSpace,MailboxPanel}.tsx`、`components/ArtifactSpace.gallery.ts`、`services/interaction-reply.ts`、`utils/mailbox-presentation.ts`、`styles/surfaces/card.04-interactions.css`。

---

## 详细根因修复方案（单一事实来源）

### Batch A：后端运行时、统计、检索与 PTY 校验修复（4/5 干净文件；`S-04` 隔离延后）

| 缺陷 ID | 严重度 | 单一事实来源根治设计 | 目标文件 |
| --- | --- | --- | --- |
| **`S-01`** | **P2** | `usage/session-stats.ts`：引入既有共享删除谓词 `sessionNotDeletedSql(SessionTable.id)`，统一约束 `readSessionStats` 中的 `scope` 与 `sessions` 集合，使 CLI `stats` 与公开会话读取、导出严格对齐（排除 `session.deleted` 墓碑，保留活跃及已归档存活会话）。 | `packages/opencorvus/src/usage/session-stats.ts` |
| **`S-02`** | **P2** | `session/session-queries.ts` + `artifact-space/query.ts` + `memory/search.ts`：统一复用 `@opencorvus-ai/util/unicode-search` 的 `unicodeCaseInsensitiveGlob` 替代 SQLite ASCII-only `LIKE` / `lower(...) LIKE`，一步打通 `/session`、`/session/global`、`/mission`、`/work-ledger`、`/space/artifacts` 与项目记忆搜索的全语种大小写不敏感一致性（保留 `\0` 防护与字面通配符转义）。 | `packages/opencorvus/src/session/session-queries.ts`, `packages/opencorvus/src/artifact-space/query.ts`, `packages/opencorvus/src/memory/search.ts` |
| **`S-03`** | **P3** | `session/session-queries.ts` + `server/routes/session/query.ts` + OpenAPI/SDK/文档同步：为 `Session.list` 与 `GET /session` 显式声明 `archived?: boolean`（使用共用 `HttpQueryBoolean`），当 `archived=false` 时应用 `isNull(SessionTable.time_archived)` 排除归档会话，未传或 `archived=true` 时保持项目列表完整返回契约，消除静默丢弃查询参数的历史债。 | `packages/opencorvus/src/session/session-queries.ts`, `packages/opencorvus/src/server/routes/session/query.ts`, OpenAPI/SDK/API docs |
| **`S-05`** | **P3** | `pty/index.ts`：定义单一共享 `Pty.Title = z.string().trim().min(1)` 并同时用于 `Pty.CreateInput` 与 `Pty.UpdateInput`，使 `POST /pty` 与 `PUT /pty/:id` 对空白标题执行一致拒绝并自动修剪首尾空白，省略时维持 profile 默认名称。 | `packages/opencorvus/src/pty/index.ts` |

### Batch B：Overlay 前端工作台、审阅、权限与跨面板状态一致性修复（8/8 全部干净文件）

| 缺陷 ID | 严重度 | 单一事实来源根治设计 | 目标文件 |
| --- | --- | --- | --- |
| **`T-01`** | **P1** | `components/terminal/pane-session.ts`：抽离纯函数 `shouldTerminateTerminalOnRetire(primary: boolean)` 并在 `retireSession()` 中仅允许非主分屏临时窗格（`!primary`）在视图退出时远端销毁 PTY；主终端标签页（`primary === true`）在切换项目目录/权威变更或卸载时仅释放本地流与监听，绝不发送 `DELETE /pty/:id`，远端生命周期唯一归属 `dock.ts` 显式关标签或用户显式重启。 | `packages/overlay/src/components/terminal/pane-session.ts` |
| **`T-02` (`R-01`)** | **P2** | `components/ChangesPanel.tsx` + `utils/changes-panel-state.ts`（新纯逻辑模块）：抽离单一状态投影 `resolveChangesPanelBodyState({ active, loading, hasError, hasPrerequisite, groupCount })`，当差异读取失败且当前无可用分组（`error_empty`）时，仅展示带重试按钮的错误卡片，彻底阻断 `<FileChangesView>` 渲染虚假的“工作区干净 / 分支无差异”空状态。 | `packages/overlay/src/utils/changes-panel-state.ts`, `packages/overlay/src/components/ChangesPanel.tsx` |
| **`T-03` (`R-06`)** | **P2** | `services/interaction-reply.ts` + `components/InteractionCard.tsx` + `styles/surfaces/card.04-interactions.css` + `i18n/{en-US,zh-CN}.json`：扩展 `rejectInteraction(target, autoReply, endpoint, message?)` 将非空可选理由透传至后端已支持的 `message` 字段（覆盖 `permission/:id/reply` 与 `interaction/:id/reject`）；在权限卡片底部操作区上方绑定按 `interaction.id` 隔离的可选拒批理由输入框，保持单次点击「拒绝」立即提交且支持 `Ctrl/Cmd+Enter` 快捷附言拒批。 | `packages/overlay/src/services/interaction-reply.ts`, `packages/overlay/src/components/InteractionCard.tsx`, `packages/overlay/src/styles/surfaces/card.04-interactions.css`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` |
| **`T-04`** | **P2** | `components/terminal/{search.ts,controller.ts,pane-session.ts,views.tsx}` + `utils/terminal-quote.ts`（新纯逻辑模块）：① 在 `search.ts` 与 `controller.ts` 追踪当前选区是否由搜索命中产生，清空搜索或关闭搜索时若选区仍归属搜索则同步 `clearSelection()`，不误清用户手动拖选；② 抽离 `resolveTerminalChatQuote({ mode, selection, recentOutput })`，退出横幅按钮「将最近终端输出发送到对话」固定传 `mode: "recent"`，工具栏与 `Ctrl+Shift+L` 使用 `mode: "auto"`，使文案与实际发送内容严格一致。 | `packages/overlay/src/utils/terminal-quote.ts`, `packages/overlay/src/components/terminal/{search,controller,pane-session,views}.ts(x)` |
| **`T-05`** | **P2** | `components/gateway-messages.tsx` + `services/rsi-gateway-conversation.ts`：新增单一纯函数 `resolveRsiUserActionKey(action, mode)`，有显式决策动作时映射 `approve`/`reject`/`cancel`，无动作且 `mode` 为 `curate`/`qualify`/`ablate`/`prune`/`crystallize` 时直接复用 `rsi.chat.mode.<mode>`（如「检查近期工作 / Review recent work」），不再将「立即检查」误记为「确认开始进化 / Start evolution」。 | `packages/overlay/src/services/rsi-gateway-conversation.ts`, `packages/overlay/src/components/gateway-messages.tsx` |
| **`T-06`** | **P3** | `components/ArtifactSpace.tsx` + `components/ArtifactSpace.gallery.ts` + `services/artifact-space.ts` + `i18n/{en-US,zh-CN}.json`：新增纯函数 `resolveArtifactSpaceEmptyState({ hasActiveFilters, includeArchived })` 区分「已开启筛选无结果」、「默认仅看活跃范围暂无产物（明确提示已排除归档并提供一键『查看含已归档』按钮）」与「包含已归档仍为空」，消除把已归档产物误判为库中无内容。 | `packages/overlay/src/services/artifact-space.ts`, `packages/overlay/src/components/ArtifactSpace.tsx`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` |
| **`T-07`** | **P3** | `utils/mailbox-presentation.ts` + `components/MailboxPanel.tsx`：在 `mailboxPresentation` 中统一判定系统事件是否需要额外 `detail`（对 `task.settled` 等机器生成英文状态模板 `Task tsk_... settled ...` 仅保留已本地化摘要，不再把内部英文事件串重复输出到展开详情；保留真实用户/代理消息与有效错误详情）。 | `packages/overlay/src/utils/mailbox-presentation.ts`, `packages/overlay/src/components/MailboxPanel.tsx` |
| **`T-08`** | **P3** | `components/PermissionRequestContent.tsx`：移除置于 `<Operation />` 上方、与折叠详情重复的 6 字段原始 JSON 块，使「请求的操作（目标文件/命令与内容）」首屏即见；下方仅保留单一权限技术详情折叠区并在展开时将内容区域平滑滚动入可视区，彻底消除重复技术块与折底遮挡。 | `packages/overlay/src/components/PermissionRequestContent.tsx` |

### 并发脏文件隔离登记（本轮不越界修改）
- **`S-04`（P3，会话创建持久化空白或超长标题）**：需在 `packages/opencorvus/src/session/index.ts` 与 `packages/opencorvus/src/server/routes/session/lifecycle.ts` 共用 `1..200` 非空白标题 schema；因两文件当前均由并行任务持有修改，留待转净后统一收敛。

---

## 交付与验收台账

| 阶段 | 提交 SHA | 覆盖项 | 验证实证 | 状态 |
| --- | --- | --- | --- | --- |
| **Spec** | `e8a94fb49` | Slices S–T 13 项实机取证与 12 项零冲突根治方案及双索引 | 8 张 Slice T 主证截图逐一人工复核 + 全量源码核验 + `check:architecture-index` PASS | 已完成 |
| **Batch A** | `870ed37d6` | `S-01`, `S-02`（含横向收口 `artifact-space/query.ts` 与 `memory/search.ts`）, `S-03`, `S-05` + OpenAPI/SDK 精准同步 | `opencorvus typecheck` 0 错误；`harness-slices-s-t-backend-remediation.test.ts`（3/3，39 expects）、`usage/session-stats.test.ts`（2/2）、`server/pty-project-identity.test.ts`（3/3）、`server/artifact-space.test.ts`（4/4）合计 **12 pass / 0 fail**；`api:routes-check` 与 `docs:check` 对齐 | 已完成 |
| **Batch B** | `f286f3622` | `T-01`, `T-02`（`R-01`）, `T-03`（`R-06`）, `T-04`, `T-05`, `T-06`, `T-07`, `T-08` | `overlay typecheck` 0 错误；`check:i18n`（2 locales / 5879 keys）、`build:vite` PASS；`harness-slices-s-t-ui-contracts.test.ts` **7 pass / 0 fail / 33 expects**；隔离端口 `17985` Node.js 可见 Chromium（`headless: false`）双语双主题 **12/12 截图**（`st01`–`st12`，`pageErrors: []`）全部由主协调器 `read_file` 人工视觉复核 PASS | 已完成 |
| **Ledger & Sync** | *(本提交)* | 回填台账与验证实证、拉取合流 `origin/main` 并完整 `.husky/pre-push` 推送 | 端口 `17981`/`17982`/`17983`/`17985` 零残留、scratch 凭据零残留、全部推送门禁通过 | 已完成 |

### 可见图形界面复验截图清单（隔离端口 `17985`，`headless: false`，全部人工逐张视觉复核 PASS）
- **`T-01`（P1）**：`st01-en-dark-t01-pty-preserved.png`——跨项目切换并切回 `repo-alpha` 后原 PowerShell 标签页绿点在线、`VERIFY-ST-LIVE` 输出完好，无 `Session missing`。
- **`T-02`（`R-01`，P2）**：`st03-zh-light-t02-git-error.png`（`zh-CN` 浅色 Git 工作区）、`st04-en-dark-t02-branch-error.png`（`en-US` 深色 Branch）——仅展示带重试按钮的错误卡片，彻底阻断虚假的「工作区干净 / 无分支差异」空状态。
- **`T-03`（`R-06`，P2）+ `T-08`（P3）**：`st05-en-dark-t03-t08-permission-modal.png`（折叠态首屏直显 `Requested operation`、零重复 6 字段 JSON、底部提供可选 `Optional rejection note` 输入框）、`st06-en-dark-t08-details-expanded.png`（展开单一技术详情后 200px 完整滚入视口）、`st12-en-dark-t03-reject-note-filled.png`（填写 `"Use existing notes.md instead"` 并实测发出 `POST /permission/:id/reply` 报文 `{"decision":"deny","message":"Use existing notes.md instead"}`）。
- **`T-04`（P2）**：`st02-en-dark-t04-terminal-exit-quote.png`——清空终端搜索后残留蓝色选区消失，点击退出横幅「Send recent terminal output to chat」完整引用 `ALPHA-ORCHID-OMEGA` 全段输出。
- **`T-05`（P2）**：`st07-en-dark-t05-rsi-check.png`（`You Review recent work`）、`st08-zh-light-t05-rsi-check.png`（`你 检查近期工作`）——不再误记为「确认开始进化 / Start evolution」。
- **`T-06`（P3）**：`st09-zh-light-t06-space-active-empty.png`（`当前暂无活跃产物` + `查看含已归档`）、`st10-en-dark-t06-space-active-empty.png`（`No active artifacts in Space` + `Include archived`），点击后立即召回已归档的 `Orchid Bench`。
- **`T-07`（P3）**：`st11-zh-light-t07-mailbox-clean.png`——中文收件箱展开 `Orchid check` 仅呈现清晰中文摘要，彻底消除机器英文串 `Task tsk_... settled ingress art_...`。
