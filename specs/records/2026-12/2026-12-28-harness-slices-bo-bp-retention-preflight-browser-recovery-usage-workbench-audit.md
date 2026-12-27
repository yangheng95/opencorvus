# OpenCorvus Harness 深度实机审计（Stale Archive Delete / Task Preflight Side Effects / Global Chat Start Atomicity / Browser Stale Tab Takeover / Task Binding 500s / Global Chat Retention Parity / Strict Automation History Filters / LSP Lookup Availability / Task Cancel Open Reasoning Part / Cold Recovery Dead Standby Owners / Conversation ZIP Artifact Records / Usage Project Attribution OCV2 v33 / Interrupted Attempt Usage Visibility / Preview Bold Target / Closed Tab Rename Remap / Web-Safe New Chat Shortcut / Peak Heatmap Focus / Heatmap Tooltip Placement / Automation Blank Prompt Feedback / Mermaid Pie Palette / Flat Sidebar Heading，Slices BO–BP + BO-2）源码优化与实机复验方案

> **状态**：方案落盘中（实施前）
> **基线提交**：`321ee0805`（启动基线） / `8907020c6`（审计收尾主线）
> **审计轨道**：三路并行只读 Astra (`gpt-6.3-astra`, `xhigh`) 实机审计 — **Slice BO**（端口 `18551`/`18553`，非 LLM 控制面、自动化、浏览器/终端、Work Ledger 与 CLI）、**Slice BO-2**（端口 `18555`/`18556`，真实 `deepseek/deepseek-v4-flash` 多步 Task 编排、产物、定时任务、流式中断与冷重启恢复）、**Slice BP**（端口 `18552`/`18554`，Windows Node.js Playwright 可见有头 Chromium 159 `headless: false` 全 12 组双语明暗/视口/缩放组合 + 3 轮真实 LLM 交付）

---

## 一、Recall（原始要求、约束、审计范围与全仓干净度核对）

### 1.1 用户原始要求
- 持续指挥 Astra 实机深度测试 OpenCorvus Harness（编排与运行时测试框架）中的破碎感、矛盾感与任何历史债；
- 结合代码与架构权威调查，直接对源码实施单一事实来源（Single Source of Truth）根因优化，完成正向契约测试、OCV2 数据库迁移校验、隔离 `HEAD` 快照实机 HTTP（Hypertext Transfer Protocol，超文本传输协议）与可见有头 Chromium（`headless: false`）逐图人工视觉复验，并规范提交推送。

### 1.2 硬性约束与质量红线
- **单一事实来源与零补丁**：禁用后备路径（fallback）、旧协议兼容层、双读写、影子状态、平行配置、显式 `any` 或 TypeScript 抑制注释。
- **版本化自动迁移**：数据库 schema 演进必须通过追加新的版本化 OCV2 迁移（v33）保留全部用户数据，绝不改写已交付迁移（v1–v32），并必须通过 `bun run check:database-migrations`。
- **正向契约测试 & 严禁 UI 自动化测试**：仅编写验证明确输出/状态/事件/错误码的正向单测，禁用负向核心断言；严禁新增或运行任何 UI（User Interface，用户界面）自动化测试（DOM 渲染测试、快照、源码文案断言或 Playwright test）。
- **UI 可见实机复核**：所有 UI 改动必须在基于已提交 `HEAD` 构建的隔离服务上，通过 Windows Node.js Playwright 以可见有头 Chromium（`headless: false`）交互验证，并由主 Agent 逐张高分辨率人工视觉复核后方可宣称达成。
- **并发工作区隔离与凭据安全**：严格保留并行任务未提交改动；严禁修改或误提交并行任务持有的脏文件；禁止 `git reset`、`git clean`、`git rebase`、`--force` 与 `--no-verify`；临时 `auth.json` 已即刻擦除（`SCRATCH_BO_BP_AUTH_LEFT=0`），端口 `18551`–`18556` 已确认全释放。

### 1.3 三路只读实机审计证据与人工复核摘要
- **Slice BO**（`scratch/slices-bo-bp/reports/slice-bo-report.md`）：753 次 HTTP 请求、12 路 SSE（Server-Sent Events，服务器推送事件）/ 54 帧、3 路 WebSocket、43 次 CLI 调用、86 次 SQLite 实表查询、4 次冷重启，确证 **8 项缺陷**（`BO-01`–`BO-08`：2 High，4 Medium，2 Low）。
- **Slice BO-2**（`scratch/slices-bo-bp/reports/slice-bo2-report.md`）：772 次 HTTP 探针、40 路 SSE / 4,453 帧、59 步真实 `deepseek/deepseek-v4-flash` 前台推理 + 45 笔记忆调用（104/104 用量回执、2,789,008 Token 对账）、1,401 次 SQLite 只读核验、2 次强制/平滑冷重启，确证 **5 项缺陷**（`BO2-01`–`BO2-05`：1 High，4 Medium）。
- **Slice BP**（`scratch/slices-bo-bp/reports/slice-bp-report.md` + `shots-bp/` 179 张原始全视口 PNG）：可见有头 Chromium 159（`headless: false`）覆盖 `zh-CN` Light 与 `en-US` Dark、`1280×720` 与 `1440×900`、`90%/100%/110%` 全部 12 组矩阵及 3 轮真实 LLM 交付（0 `pageerror`）；主 Agent 已高分辨率人工视觉逐张复核全部 16 张代表性缺陷原图（`069-preview-select.png`、`070-preview-bold.png`、`071-renamed.png`、`072-reopen-old.png`、`130-file-menu.png`、`132-native-window.png`、`159-usage-esc.png`、`162-zh-focus.png`、`012-tooltip.png`、`158-usage-key.png`、`165-sched-blank.png`、`166-sched-ready.png`、`140-pie-dark.png`、`141-pie-light.png`、`149-flat.png`、`151-en-group.png`），确认 **8 项缺陷**（`BP-01`–`BP-08`：4 P2，4 P3）。
- **全仓干净度核对**：主 Agent 已对 21 项缺陷涉及的全部 46 个源码文件执行 `git status --short -- <files>`，全部输出为空（**46/46 100% CLEAN，0 并发重叠**）；同时避开当前脏文件 `packages/opencorvus/src/server/error-handler.ts`（`BO-05` 复用已映射的现有 `NamedError`）与 `packages/overlay/src/components/MarkdownWritingToolbar.tsx`（`BP-01` 在 `FileEditorPane.tsx` / `FileEditorPane.draft-actions.ts` 根治），**本轮全量 21/21 根治**。

---

## 二、横向共享机制审计（Rule I.4）

针对本轮暴露出的 4 类调度、恢复、终态收敛与写前验证共性问题，已执行全仓横向审计：
1. **Task 取消 / 终态封口与流式 Timed Part 原子收敛（`BO2-01`）**：
   - 全仓核查 `upsertMessageRow`（`session/message-row-writers.ts:144-210`）、`settleRecoveredAssistant`（`session/assistant-commits.ts:68-136`）、`assertTaskRootAssistantActivationFenceInTransaction`（`engine/task-root-fact-store.ts`）与 `loop.ts`/`loop-wait.ts`。
   - **共性根因**：当 Task 收到 pending stop 时，普通 part 写入被 activation fence 拦截，而父 assistant 封口因 `allowAcceptedActivitySettlement=true` 得以提交 `time.completed`，导致正在流式写入的 `reasoning`/`text` part 永远停留在 `time.end = NULL`，且后续写入命中不可变检查、重启恢复又因父消息已 `completed` 直接跳过。
   - **根治**：在 `upsertMessageRow` 的同一 SQLite 事务内，凡是将 assistant 从未完成推进到 `time.completed !== undefined`，自动关闭该消息下所有已落盘且 `time.start !== undefined && time.end === undefined` 的 `text`/`reasoning` part（写入 `end = Math.max(start, completedAt)` 并排入 `Part.Updated` 总线事件）；同时在 `settleRecoveredAssistant` 与 OCV2 v33 迁移中对历史已封口却遗留开放 timed part 的记录做一次性幂等收口。
2. **冷启动恢复遗漏已死亡进程的空闲 Standby Prompt Owner（`BO2-02`）**：
   - 全仓核查 `engine/host-recovery.ts:361-590` 与 `session/message-mutations.ts:65-90`（`releaseDeadStandbyOrSettledInTransaction`）。
   - **共性根因**：`discoverInterruptedStandaloneSessions` 仅按未完成 assistant、失败工具提问和搁浅收件箱发现候选会话；已经正常回复完成但仍保留 standby 所有权的会话在宿主机崩溃后永不被冷启动扫描发现。
   - **根治**：在 `engine/host-recovery.ts` 增加独立于消息发现的有界 `session_prompt_owner` 扫描（限定当前恢复范围），先观察物理进程存活态（`SessionPromptOwner.observeCurrent`），仅对确证 `dead_or_reused` 的记录在写事务内复核 owner generation、active input 与 pending wakes 后复用既有 `releaseDeadStandbyOrSettledInTransaction` 精准回收，绝不误伤存活同侪进程或按 PID 批量清空。
3. **跨路由删除保护与全局会话留存策略统一（`BO-01` & `BO-06`）**：
   - 对比 `server/routes/right-sidebar-conversation.ts:281-294`、`server/routes/session/lifecycle.ts:275-294` 与 `task-api/retention.ts:225-233`。
   - **共性根因**：公开删除路由 `DELETE /session/:sessionID` 丢弃了 `expectedArchivedAt` 确认戳，而 `retention.ts` 仅将 `globalChatStart` 视为全局对话留存所有权、遗漏了 `POST /global/chat` 写入的 `globalConversationCreation`。
   - **根治**：`DELETE /session/:sessionID` 复用 `SessionArchiveDeleteQuery`（严格模式）合并 `deleteTasks` 并将 `expectedArchivedAt` 透传至 `EngineService.deleteSession`（声明 `409 ArchiveTargetChangedError`）；在 `task-api/retention.ts` 抽取单一判定函数 `isGlobalChatOwnedSession(metadata)` 同时涵盖 `globalChatStart` 与 `globalConversationCreation`。
4. **写前校验先于副作用（`BO-02`、`BO-03`、`BO-04`）**：
   - `POST /task` 在 Git 初始化前改用唯一公开模式 `PublicCreateTaskInput`（`BO-02`）；
   - `POST /global/chat/start` 在分配项目/会话前校验非空内容并完成有效执行模型预检（`BO-03`）；
   - `BrowserUseService.operatorRequest` 在切换 `agent → human` 控制权前先校验目标 `tab_id` 存在，避免过期标签页命令返回 `400` 却静默夺权（`BO-04`）。

---

## 三、全量 21 项缺陷根因与实施方案矩阵

| 编号 | 级别 | 类别 | 实证现象与根因 | 根治方案与目标文件 | 状态 |
|---|---|---|---|---|---|
| `BO-01` | High | 后端契约 | `DELETE /session/:id?expectedArchivedAt=<old>` 丢弃确认戳，物理误删新版归档会话 | `server/routes/session/lifecycle.ts` 组合 `SessionArchiveDeleteQuery` + `deleteTasks`（`.strict()`），透传 `expectedArchivedAt` 至 `EngineService.deleteSession` 并声明 `409 ArchiveTargetChangedError` | 本轮根治 |
| `BO-02` | High | 后端副作用 | `POST /task` 预检用内部 `CreateTaskInput` 放行 `artifactSources`，初始化 `.git` 并建库后再被公开模式拒绝 | `server/task-create-preflight.ts` 直接使用 `PublicCreateTaskInput` 在目录准备与 Git 初始化前完成唯一一次严格校验 | 本轮根治 |
| `BO-03` | Medium | 后端原子性 | `POST /global/chat/start` 接受纯空白文本并在模型预检前就提交项目与空会话（返回 400 却留可见空会话） | `chat/global-chat-start.ts` 收紧 `text` 非空白校验，并在分配/创建会话前解析有效 `chat` 执行模型（复用 `SessionPrompt` / `Provider.defaultModel` 与 `GlobalConversationService.preflight`），失败零持久化副作用 | 本轮根治 |
| `BO-04` | Medium | 后端控制权 | `POST /browser/:id/tabs/:deadTab/select` 与 `DELETE` 返回 `400 BROWSER_TAB_NOT_FOUND` 却已先执行 `takeover` 夺走 agent 控制权 | `browser-use/service.ts` 对携带 `tab_id` 的写命令在 `takeover(id)` 前先向 worker 校验目标标签存在，缺失直接抛 `BROWSER_TAB_NOT_FOUND` 且保持原 ownership 不变 | 本轮根治 |
| `BO-05` | Medium | 后端错误契约 | `POST /task` 传入错配 `project` ID、异属 `directory` 或非 Git 执行目录均抛裸 `Error` 导致 `500 UnknownError` | `task-api/creation.ts` 与 `project/project-sandboxes.ts` 抛出已声明且已映射的命名错误：`TaskGlobalProjectBindingError`（`409`，项目归属冲突）与 `Worktree.NotGitError`（`412`，非 Git 目录），不再触碰脏文件 `error-handler.ts` | 本轮根治 |
| `BO-06` | Medium | 后端一致性 | `POST /global/chat`（`globalConversationCreation`）被物理删除而 `POST /global/chat/start`（`globalChatStart`）留存审计墓碑，违背公开删除契约 | `task-api/retention.ts` 统一全局对话所有权判定，将 `globalConversationCreation` 与 `globalChatStart` 一并纳入审计墓碑留存 | 本轮根治 |
| `BO-07` | Low | 后端校验 | `GET /global/automations/:id/{runs,fires}` 静默吞掉不支持的查询参数（如 `outcome`、`targetProjectId`）并返回未过滤 `200` | `server/routes/global-automations.ts` 将 `AutomationHistoryQuery` 收敛为 `.strict()`，拒绝未支持的过滤键并返回 `400` | 本轮根治 |
| `BO-08` | Low | 后端可观测 | `POST /lsp/hover` 与 `/lsp/definition` 在无 LSP 服务与无匹配符号时均返回 `{found:false}` / `{locations:[]}` | `lsp/manager.ts` 与 `server/routes/lsp.ts` 为 hover 与 definition 统一透出与 diagnostics 一致的 `status: "ok" \| "unavailable" \| "disabled"` | 本轮根治 |
| `BO2-01` | High | 实时恢复 | Task 取消时 pending stop 拒绝普通 part 更新但允许封口父 assistant，留下永久未闭合 `reasoning` part 且被恢复跳过 | `session/message-row-writers.ts` 在封口 assistant 的同一事务内原子闭合其所有开放 timed `text`/`reasoning` part；`session/assistant-commits.ts` 支持对已封口父消息补闭合开放 part；OCV2 v33 迁移幂等修复历史遗留记录 | 本轮根治 |
| `BO2-02` | Medium | 冷重启恢复 | 冷启动恢复忽略已死亡进程的空闲 standby `session_prompt_owner` 记录，导致 3 条死 PID 所有权残留 | `engine/host-recovery.ts` 增加有界 `session_prompt_owner` 恢复扫描，观测存活态后在写事务内复用 `releaseDeadStandbyOrSettledInTransaction` 安全回收死进程 standby | 本轮根治 |
| `BO2-03` | Medium | 导出一致性 | 对话 ZIP/JSON 导出（`/export/session/:id` + `conversation-export-bundle.ts`）漏掉全部规范交互产物记录 | `server/routes/export.ts` 复用规范交互产物读取一并输出 `artifacts` 数组；`packages/overlay/src/services/conversation-export.ts` 与 `conversation-export-bundle.ts` 在 `conversation.json`（及可选 `artifacts.json` / Markdown 标题摘要）中完整保留规范产物记录 | 本轮根治 |
| `BO2-04` | Medium | 持久化账务 | `provider_usage_event` 无 `project_id`，物理删除会话后断开项目归属关联 | 新增版本化 **OCV2 v33 迁移**（`storage/migrations/provider-usage-project-attribution-v33.ts`）添加 `project_id TEXT` 列与索引并按现有 `session` 表回填；`usage/usage.sql.ts` 与 `usage/index.ts` 在 `UsageLedger.record` 写入时同事务绑定 `project_id` | 本轮根治 |
| `BO2-05` | Medium | 账务透明度 | 流式中断保留数万字部分输出却无任何未计量尝试提示，全局账单仍显示 `billing.percent=100` | `usage/index.ts` 在 `UsageStats.query` 与 `UsageStats.sessionSummary` 直接联合 `ProviderActivityRequestTable`/`ProviderActivityOutcomeTable` 统计时间窗口内未产出用量回执的中断/失败尝试数 `unmeasuredInterruptedAttempts`（绝不估算虚假 Token） | 本轮根治 |
| `BP-01` | P2 | UI 矛盾感 | Markdown 预览态选中 `97` 点击加粗，切分栏后在首行插入 `**正文**# 销售表` 破坏标题 | `components/FileEditorPane.tsx` 与 `FileEditorPane.draft-actions.ts`：禁止在纯 Preview 视图直接对未映射源码光标执行源码格式化（Preview 态禁用写作工具栏格式化操作，仅在 Source/Split 具备真实源码选区时启用，不触碰脏文件 `MarkdownWritingToolbar.tsx`） | 本轮根治 |
| `BP-02` | P2 | UI 历史债 | 资源管理器重命名已关闭文件后，按 `Ctrl+Alt+T` 仍按旧路径重新打开报「找不到文件」 | `store/right-dock.ts` 新增 `remapClosedRightDockFileHistory` 与 `retireClosedRightDockFileHistory`；`services/file-workbench/mutations.ts` 在提交移动/重命名/删除回执后同步更新或移除关闭历史中的文件及目录后代路径 | 本轮根治 |
| `BP-03` | P2 | UI 矛盾感 | Web 端「新建对话」标注浏览器保留快捷键 `Ctrl+N`，实按弹出空白 Chromium 新窗口 | `components/titlebar/TitlebarMenubar.items.tsx` 按宿主能力（`nativeCommands["window.quit"]` 区分桌面端 vs Web 端）单一解析快捷键：Web 端将 `new-chat` 统一绑定为浏览器安全的 `Ctrl+Alt+N`（桌面端维持 `Ctrl+N` / `⌘N`），菜单提示、快捷键监听、Command Palette 与 About 快捷键表全部源自同一定义 | 本轮根治 |
| `BP-04` | P2 | UI 破碎感 | 用量热力图峰值格（level 4）填充色与内嵌焦点轮廓色完全一致，按 Esc 后键盘焦点视觉消失 | `styles/surfaces/usage.04-activity.css` 为 `.usage-activity__cell:focus-visible` 提供双色外扩高对比焦点环（`outline: 2px solid var(--info)` + `outline-offset: 2px` / 与底色分离的 `box-shadow`）并在网格外缘预留内边距防止裁切 | 本轮根治 |
| `BP-05` | P3 | UI 破碎感 | 年度用量热力图首行单元格 tooltip 向上弹出，直接遮挡「本月 / 今年 / 刷新」工具栏 | `components/settings/usage-charts.tsx` 对年度网格首行（`gridRow === 1`）单元格统一使用 `placement="bottom"` 向下弹出 tooltip，避免遮挡上方周期切换与刷新按钮 | 本轮根治 |
| `BP-06` | P3 | UI 矛盾感 | 定时任务编辑器提示词仅输入空格时「保存」被禁用却无任何字段错误或阻塞提示 | `components/settings/scheduled-automations/draft.ts` 新增 `automationDraftValidationBlockers` 单一校验器；`AutomationEditor.tsx` 在交互后为提示词/名称显示本地化内联错误，并在保存按钮区展示简洁阻塞原因 | 本轮根治 |
| `BP-07` | P3 | UI 破碎感 | Mermaid 饼图在深色/浅色下首项色块分别为 `#0b0000` / `#f4f4f4`（对比度仅 ~1.1:1），几乎融入画布 | `components/interactive-artifact/DiagramArtifact.tsx` 为深浅双主题注入高对比应用级分类调色板（`pie1`–`pie12`、`pieOpacity: "0.92"`、`pieStrokeColor`、`pieLegendTextColor`），同时服务画面展示与 SVG 导出 | 本轮根治 |
| `BP-08` | P3 | UI 历史债 | 侧栏「合并为一个列表」扁平视图仍以「项目 / PROJECTS」为标题且行内丢失所属项目上下文 | `components/work-ledger/views.tsx` 按 `workLedgerOrganization` 派生区段标题（`by-project` → `项目 / Projects`，`one-list` → `全部工作 / Work`），并在扁平模式下为每个工作行展示紧凑项目标签 | 本轮根治 |

---

## 四、验证计划

1. **数据库迁移与后端正向契约测试**：
   - 运行 `bun run check:database-migrations` 验证 OCV2 v33 迁移（含全量历史步骤重放、Drizzle 映射与升级路径）；
   - 新增 `packages/opencorvus/test/harness-slices-bo-bp-backend-remediation.test.ts`，覆盖 `BO-01`–`BO-08` 与 `BO2-01`–`BO2-05` 全部正向输出、状态迁移与显式错误契约；
   - 运行该测试集、相关既有测试与 `bun run --cwd packages/opencorvus typecheck`。
2. **Overlay 纯逻辑正向单测与静态检查**：
   - 新增 `packages/overlay/test/harness-slices-bo-bp-ui-contracts.test.ts`（纯 `.ts` 逻辑单测，0 JSX/DOM/Playwright 断言），覆盖 `BP-02` 关闭历史路径重映射与后代/删除收敛、`BP-03` 宿主能力快捷键解析、`BP-06` 定时任务草稿校验阻塞器、`BP-07` 饼图高对比调色板与 `BO2-03` 导出包交互产物保留；
   - 运行该测试集、`bun run --cwd packages/overlay check:i18n`、`head:check:css-tokens` 与 `bun run --cwd packages/overlay typecheck`。
3. **OpenAPI / JS SDK / 双语 API 文档同步**：
   - 因 `BO-01`、`BO-05`、`BO-07`、`BO-08`、`BO2-03`、`BO2-05` 涉及公开 OpenAPI Schema 变更，在后端提交后严格基于已提交 `HEAD` 隔离快照同步更新 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/*` 与 `packages/web/src/content/docs/{,zh-cn/}reference/api.mdx` 并独立提交，确认 `api:routes-check` 与 `docs:check` 全绿。
4. **隔离 `HEAD` 快照实机 HTTP + 可见有头 Chromium（`headless: false`）视觉复验（端口 `18557`）**：
   - 基于已提交 `HEAD` 构建 `packages/overlay/dist-vite`，以零 `auth.json` 的 Slice BP 实机库启动隔离服务；
   - 通过真实 HTTP 复验 `BO-01`、`BO-02`、`BO-03`、`BO-05`、`BO-06`、`BO-07`、`BO-08`、`BO2-03`、`BO2-04`、`BO2-05`；
   - 通过 Windows Node.js Playwright 启动可见有头 Chromium（`headless: false`）在 `zh-CN` Light 与 `en-US` Dark、`1280×720` `110%` 与 `1440×900` 下逐一实操复验 `BP-01`–`BP-08`，截取全视口 PNG 并由主 Agent 逐张高分辨率人工视觉复核。
5. **交付台账回填、清理与完整 `.husky/pre-push` 推送**：
   - 回填第五节交付台账，清理临时构建快照与测试目录，确认 `SCRATCH_BO_BP_AUTH_LEFT=0` 及端口 `18551`–`18558` 全释放，拉取合并 `origin/main` 并通过完整 `.husky/pre-push` 推送。

---

## 五、交付台账（Delivery Ledger）

> 待实施与实机复验完成后回填提交列表、测试结果、实机 HTTP 复验与人工视觉复核截图台账。
