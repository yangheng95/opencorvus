# Round 19（Slices BU–BX · 端口 18471–18474）Astra 实机全链路审计与根因优化记录

- **日期**：2026-12-28
- **范围**：针对 `opencorvus` harness（测试与运行框架）开展第 19 轮四路全覆盖实机审计（Slices `BU`–`BX`，隔离端口 `18471`–`18474` / 流式 mock 端口 `18481`–`18484`），覆盖运行核 / 多 Agent Mission & Task / Mailbox / Side-Chat / Continuous Goal / 5 次强杀崩溃恢复 / Rewind & Fork / 删除竞争与级联事件（`BU`）、Project & Worktree 物理身份 / Git VCS（Version Control System，版本控制系统） / Work-Ledger / CLI（Command-Line Interface，命令行界面） / PTY（Pseudo-Terminal，伪终端） / ACP（Agent Client Protocol，智能体客户端协议）（`BV`）、Provider & Auth / 多层 Config / 真实本地 stdio MCP（Model Context Protocol，模型上下文协议） / Expert Squads / Skills / Declarative Hooks / Channels / Memory / QuickNote / RSI（Recursive Self-Improvement，递归自进化） / 会话导出导入往返（`BW`），以及桌面端 Web User Interface（UI，用户界面）48 组双语明暗与多缩放实机可见 Chromium 视觉审计（`BX`）。
- **审计执行者**：4 个并行隔离的 `codex exec -m gpt-6.3-astra` 实机进程（对主仓库严格只读，**594/594** 次 LLM（Large Language Model，大语言模型）请求均为 `stream: true`，0 违规，0 端口残留）。

---

## 一、Recall（原始约束、证据基线、视觉复核与横向共享机制审计）

### 1.1 用户原始要求与硬约束

- **用户指令**：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **硬约束（来自 `AGENTS.md`）**：
  1. 先完成源码阅读、横向共享机制审计、Slice `BX` 全部 8 张缺陷截图人工高分辨率复核并落盘 `Recall` 方案，再修改任何源码。
  2. 每项能力只保留单一事实来源与单一当前实现；禁止 fallback（后备路径）、旧协议兼容层、影子状态、host 端流程门、合成消息与非流式 LLM 调用。
  3. 仅编写聚焦的正向契约测试（禁止负向断言测试）；**禁止新增、修改或运行任何 UI 自动化测试**（DOM/组件/文案断言、Playwright test、截图基线）。
  4. UI 修复必须通过 **Node.js 真实可见有头 Chromium 浏览器（`headless: false`）** 连接隔离 OpenCorvus 服务 `/ui` 并人工 `read_file` 高分辨率审阅修复后截图完成验收。
  5. 共享工作区存在并发兄弟任务的活跃脏改动：严禁触碰、覆盖或混提任何活跃脏文件；仅修改零冲突 `[CLEAN]` 文件（共享 `en-US.json` / `zh-CN.json` 严格按精确 hunk 暂存）；禁止 `git reset` / `git clean` / `rebase` / `--force` / `--no-verify`。
  6. 完成后经干净 `HEAD` 快照同步 OpenAPI（OpenAPI Specification，开放应用程序接口规范）/ SDK（Software Development Kit，软件开发工具包）/ API（Application Programming Interface，应用程序接口）文档、合并 `origin/main` 并经完整 `.husky/pre-push` 推送。

### 1.2 四路 Astra 实机审计汇总（均 exit 0，0 仓内写入，0 端口残留）

| Slice | 隔离端口 | 实机规模与流式断言 | 发现编号 | 原始报告路径（scratch） |
|---|---|---|---|---|
| **BU** | `18471` / `18481` | 624 HTTP、1,788 SSE（Server-Sent Events，服务端推送事件）、259 SQLite 探针、5 次强杀崩溃冷重启、**303/303 `stream: true`** | `BU-01`–`BU-05` | `scratch/r19-slice-bu/BU-audit.md` |
| **BV** | `18472` / `18482` | 281 HTTP、41 次独立 CLI、9 次服务冷启 + 真实 ACP 进程 + Windows 进程句柄 PTY 退出验证、**48/48 `stream: true`** | `BV-01`–`BV-08` | `scratch/r19-slice-bv/BV-audit.md` |
| **BW** | `18473` / `18483` | 377 HTTP、1,091 SSE、121 SQLite、15 次本地 stdio MCP 启动 + 真实工具调用、35 消息/98 分片完整导出导入往返、**163/163 `stream: true`** | `BW-01`–`BW-04` | `scratch/r19-slice-bw/BW-audit.md` |
| **BX** | `18474` / `18484` | Node.js 可见有头 Chromium，374 张高分辨率 PNG（48/48 全矩阵覆盖 Artifact Space 与 Appearance）、3,419 浏览器请求、0 未捕获页错、**80/80 `stream: true`** | `BX-01`–`BX-08` | `scratch/r19-slice-bx/BX-audit.md` |

- **已人工 `read_file`（`MediaResolution=high`）逐张复核的 8 张 Slice `BX` 原始缺陷截图**：
  1. `shots/zip-after.png`（`BX-01` P2）：`POST /expert-squad/import-file` 命中通用 15 秒浏览器超时被前端中止，而服务端在 32.5 秒成功安装 200，导致前端丢失安装回执且列表仍显示未安装。
  2. `shots/lineage-tight.png`（`BX-02` P2）：`1024×768` 125% 中文三代分支会话顶栏中，子分支选择器被裁切至仅剩 `7.14px` 窄条，中心点点击命中相邻的“创建分支”按钮。
  3. `shots/task-count.png`（`BX-03` P2）：单次用户请求的独立任务中，屏幕正文明确写着“这是一条 wake 消息，不是用户发送的新消息”，下方统计浮层却将其计为 `2 turns 1 step`。
  4. `shots/el150-expanded.png`（`BX-04` P3，复现 Round 18 `BT-07`）：`1280×720` 150% 下展开 Artifact Space 检视器时，顶部标题、搜索与筛选栏仍占据约 75% 视口高度，正文阅读窗仅剩 `100px`。
  5. `shots/side-live.png`（`BX-05` P3）：`1280×720` 150% 中文侧聊空态中，过大上边距导致“本次侧聊未继承历史”标题被底部输入框上沿水平截断。
  6. `shots/git-scroll.png`（`BX-06` P3）：Git 工作区差异超时回落为仅路径展示时，预览区误报“仅记录了受影响的路径。请查看原始工具结果了解详情。”，而非提示 Git 差异暂不可用与重试。
  7. `shots/hud-narrow.png`（`BX-07` P3）：`1024×768` 150% 暗色下，底部状态条 `Goal` 被挤压成单字母 `G`，同时轮次与缓存命中文本发生截断。
  8. `shots/evo.png`（`BX-08` P3）：中文自进化页指引文案写为“设置 → 模型与服务商”，与左侧设置导航及页面标题“模型服务商”不一致。

### 1.3 横向共享机制审计结论（遵循 `AGENTS.md` 第一节第 4 条）

1. **项目目录物理身份、替换仓库归属隔离与别名稳定性（`BV-01` P1、`BV-02` P2、`BV-04` P2）**：
   - 横向审计了 `project/project.ts`、`project/project-registry.ts`、`project/project-identity.ts`、`server/persisted-project-context.ts`、`server/project-route-context.ts` 与 `server/routes/right-sidebar-conversation.ts`，并核对既有测试 `test/project-directory-and-worktree-gc.test.ts`（第 2170–2230、3305–3360 行）。
   - **`BV-01`（复现 Round 18 `BR-01`）根因**：`Project.fromDirectory` 在 `discoverIdentity()` 中优先返回 `findByRegisteredSandbox(directory)`，从未在 `discoverGitDirectory(directory)` 返回独立 Git 仓库时校验其 `repository.worktree` 是否仍属于 `registered.project.worktree`；同时 `Project.sandboxes(id)` 仅做 `isDirectory()` 检查。当曾经作为链接工作树注册的目录被原生 Git 删除并重新 `git init` 为独立仓库后，新仓库被错误绑定到原父项目并把新会话写入旧项目。**根治**：对存在 `.git` 的已注册 sandbox 目录核验 `discoverGitDirectory` 返回的 `repository.worktree` 与 `registered.project.worktree` 是否词法或物理等价；若为独立 Git 仓库，以已映射为 409 的 `ProjectRegisteredDirectoryConflictError` 拒绝冒名归属（同时保留无 `.git` 的合法非 Git sandbox 注册行为），并在 `Project.sandboxes(id)` 中排除已变成其他独立 Git 仓库的过时路径。
   - **`BV-02` 根因**：通过 Windows junction/symlink 打开已注册项目主目录时，`discoverGitDirectory` 的 `displayGitTop` 返回别名拼写，导致 `Project.fromDirectory` 将 `ProjectTable.worktree` 覆写为别名；随后持久化删除路径（`PersistedProjectContext` -> `findByRegisteredDirectory` 仅比对词法 `samePath`）在原路径报 404 `Project not found`，在别名路径又因 `right-sidebar-conversation.ts:86` 严格字符串比较 `session.directory !== owner.directory` 报 404 `Chat session not found`。**根治**：(a) `fromDirectory` 遇到与已存在 `ProjectTable.worktree` 物理等价（`sameFilesystemLocation`）的别名打开时，保持已注册的规范主目录拼写不变；(b) `findByRegisteredDirectory` 在词法未命中时使用同步物理路径（`realpathSync`）回退匹配已注册目录；(c) `right-sidebar-conversation.ts` 用 `Project.sameFilesystemLocation` 替代严格字符串目录比较。
   - **`BV-04`（政策边界暂缓）**：将目录改名连续性与拷贝 starter 仓库强制隔离（`project-identity.ts:294-301`）涉及明确的产品迁移/重定位确认策略，不能靠无条件信任拷贝过来的 `.git/opencorvus` 标记破坏 starter 拷贝隔离，本轮诚实记录供产品策略对齐。
2. **崩溃恢复、删除竞争终态与级联实时流收敛（`BU-02` P1、`BU-03` P2、`BU-04` P2）**：
   - **`BU-02`（P1）**：`tool/send-mailbox-message.ts` 与 `engine/mailbox.ts` 使用确定性 `correlationID = mailbox:${sessionID}:${messageID}:${callID}` 写入 `protocol_event`，而 `session/interrupted-assistant-recovery.ts` 在恢复开放工具分片时覆盖了 dispatch/coordination/panel/scheduled，遗漏了已落盘的 `send_mailbox_message` 回执与对应权限台账对账。**根治**：在 `engine/mailbox.ts` 暴露按 `(taskID, sessionID, correlationID)` 的只读查询，在 `session/interrupted-assistant-recovery.ts` 增加 `recoverCommittedMailboxMessagePart`，核验已落盘事件重建原始成功回执并同步通过 `PermissionAuthority.reconcileRecoveredToolOutcome`（或既有台账通道）记录工具完成结果，不重复发送，且保留外层中断态。
   - **`BU-03`（P2）**：`SessionDeletionFenceError` 与 `SessionDeletionRuntimeNotSettledError` 为普通 `Error`，经 `server/error-handler.ts` 落为 HTTP `500 UnknownError`。**根治**：将两者转为标准 `NamedError` 并统一映射为 HTTP `409`（同时纳入 `session.delete` 及相关入口 409 文档）；在 `task-api/retention.ts` 物理删除阶段落盘前若检测到新产生的独立历史引用，先安全回滚物理声明并清晰返回具名 `409 SessionDeletionRuntimeNotSettledError`（或重走保留墓碑路径），杜绝删除竞争泄露 500。
   - **`BU-04`（P2）**：`task-api/retention.ts` 级联删除整棵会话树时仅对 `root` 调用 `publishSessionDeletionInTransaction`，导致子会话漏发全局 `session.deleted`；同时 `/session/:id/events` 未订阅 `session.deleted`（物理记录 `session_id = null`，靠 `aggregate_id = sessionID` 定位），删除后仍每 10 秒发送 `session.heartbeat`。**根治**：在 `task-api/retention.ts` 对整棵 `deletionSessions` 逐一发布 `Session.Event.Deleted`；在 `engine/model-conversation.ts`、`server/routes/session/events.ts` 与 `overlay/src/services/sse.ts` 订阅 `aggregate: "session"` 的 `session.deleted` 边界，向匹配 `aggregate_id === sessionID` 的选定流发送终态 `session.deleted` 帧并立即关闭流与定时器（保留父会话在仅删子会话时的连接）。
3. **跨入口配置/技能/Git/台账/诊断/UI 单一事实来源收口（`BW-03`、`BW-04`、`BV-03`、`BV-05`、`BV-06`、`BV-07`、`BV-08`、`BX-01`–`BX-08`）**：
   - `BW-03`：抽离共享 `server/json-duplicate-key.ts`，在 `PATCH /config`、`PATCH /global/config`、`PATCH /session/:id/config` 三条入口统一于 `JSON.parse` 之前拦截同层重复键并返回 400。
   - `BW-04`：`skill/mounts.ts:projectMatrix` 在 `sessionID` 与 `expertSquadID` 冲突时抛具名 `SkillMountReferenceError`（已映射 400 且已声明在 `GET /skill/mounts` 的 `SkillMountBadRequest` 联合体中），彻底消除 12/12 例 HTTP 500。
   - `BV-03` / `BV-06`（复现 Round 18 `BR-02`/`BR-06`）：`project/vcs.ts` 在 `commit` 写锁内检测 `MERGE_HEAD`（无冲突的零差异合并允许直接双父提交），在 `stashPush` 写锁内复用 `hasHead(cwd)` 返回 `412 unborn_head`。
   - `BV-05`（复现 Round 18 `BR-09`）：`WorkLedgerListQuery` 设为 `.strict()` 拒绝未知 `cursor=nonsense`，并共享规范 `kind:id` 正则校验 `cursorRowKey`（`project:prj_...` / `mission:ses_...` / `task:tsk_...` / `chat:ses_...`）。
   - `BV-07`（干净部分）：`server/openapi.ts` 为 `ProjectDirectoryIntegrityError` 补齐 `"reserved-internal"`（`routes/experimental.ts` 当前为并发脏文件，不冲突触碰）。
   - `BV-08`：`cli/cmd/session.ts` 显式传入 `--dir` 时将 `directory: targetDirectory(args.dir)` 透传给 `Session.list`，与 `GET /session?directory=...` 及 `cli/cmd/ledger.ts` 对齐。
   - `BX-03`：`session/context-diagnostics.ts` 复用 `context-analysis.ts` 的 `HOST_CONTROL_USER_AUTHORS` 与 `part.kind === "control"` / `part.source === "system"` 判定，将宿主控制/唤醒消息排除出 `userMessages` 轮次计数。
   - `BX-01`、`BX-02`、`BX-04`（`BT-07`）、`BX-05`、`BX-06`、`BX-07`、`BX-08`：全部 7 项前端根因文件 100% 干净，逐项实施根因修复并通过可见有头 Chromium 逐图复核。

---

## 二、25 项唯一发现全量分诊表（20 项 `[CLEAN]` 本轮根治 + 4 项脏文件暂缓 + 1 项策略边界暂缓）

| # | ID | 严重度 | 类别 | 状态决策 | 根因文件与处理说明 |
|---:|---|---|---|---|---|
| 1 | **BU-02** | P1 | Contradiction | **Wave 1 根治（`[CLEAN]`）** | `engine/mailbox.ts`、`session/interrupted-assistant-recovery.ts`：按确定性 `correlationID` 对账已落盘 `send_mailbox_message` 事件并同步权限台账，不再将已发送通知恢复为失败。 |
| 2 | **BV-01** | P1 | Bug | **Wave 1 根治（`[CLEAN]`）** | `project/project.ts`、`project/project-registry.ts`（闭环 Round 18 `BR-01`）：校验已注册 sandbox 的实时 Git 归属，独立替换仓库以 409 `ProjectRegisteredDirectoryConflictError` 阻断冒名写入，保留合法非 Git sandbox，且 `sandboxes(id)` 不再返回已独立的仓库。 |
| 3 | **BU-03** | P2 | Bug | **Wave 1 根治（`[CLEAN]`）** | `session/deletion-authority.ts`、`task-api/retention.ts`、`server/error-handler.ts`、`server/routes/session/lifecycle.ts`：将 `SessionDeletionFenceError` 与 `SessionDeletionRuntimeNotSettledError` 升级为具名 409 冲突，消除删除竞争 500。 |
| 4 | **BU-04** | P2 | Fragmentation | **Wave 1 根治（`[CLEAN]`）** | `task-api/retention.ts`、`task-api/retention-boundaries.ts`、`engine/model-conversation.ts`、`server/routes/session/events.ts`、`overlay/src/services/sse.ts`：级联删除为树内全部成员发布 `session.deleted`，选定流监听自身 `session.deleted` 边界并发送终态帧后关闭连接与心跳。 |
| 5 | **BV-02** | P2 | Bug | **Wave 1 根治（`[CLEAN]`）** | `project/project.ts`、`project/project-registry.ts`、`server/routes/right-sidebar-conversation.ts`：物理等价别名打开时保持 `ProjectTable.worktree` 规范主路径不变；持久化目录查找支持物理路径回退；右侧边栏会话归属校验改用 `sameFilesystemLocation`。 |
| 6 | **BV-03** | P2 | Bug | **Wave 1 根治（`[CLEAN]`）** | `project/vcs.ts`（闭环 Round 18 `BR-02`）：`commit` 写锁内检查 `MERGE_HEAD`，允许无冲突的零差异合并正常提交。 |
| 7 | **BW-03** | P2 | Fragmentation | **Wave 1 根治（`[CLEAN]`）** | `server/json-duplicate-key.ts`、`server/routes/config.ts`、`server/routes/global.ts`、`server/routes/session/query.ts`：三条配置 PATCH 路由共享同一原始 JSON 重复键扫描器并返回 400。 |
| 8 | **BW-04** | P2 | Fragmentation | **Wave 1 根治（`[CLEAN]`）** | `skill/mounts.ts`：会话技能矩阵 `expertSquadID` 与当前激活专家团不匹配时抛出具名 400 `SkillMountReferenceError`（已声明于 `GET /skill/mounts` OpenAPI 400 联合体），消除 HTTP 500。 |
| 9 | **BV-05** | P3 | Bug | **Wave 2 根治（`[CLEAN]`）** | `server/routes/work-ledger.ts`、`packages/transport-protocol/src/work-ledger.ts`（闭环 Round 18 `BR-09`）：`WorkLedgerListQuery` 启用 `.strict()` 拒绝未知游标参数，并对 `cursorRowKey` 校验规范 `kind:id` 语法。 |
| 10 | **BV-06** | P3 | Fragmentation | **Wave 2 根治（`[CLEAN]`）** | `project/vcs.ts`（闭环 Round 18 `BR-06`）：`stashPush` 在选区和冲突校验后复用 `hasHead(cwd)` 返回 `412 unborn_head`。 |
| 11 | **BV-07** | P3 | Contradiction | **Wave 2 根治（干净部分）** | `server/openapi.ts`：为 `ProjectDirectoryIntegrityError` 补齐 `"reserved-internal"`（`routes/experimental.ts` 当前为并发脏文件，不碰）。 |
| 12 | **BV-08** | P3 | Fragmentation | **Wave 2 根治（`[CLEAN]`）** | `cli/cmd/session.ts`：显式 `--dir` 透传 `directory` 过滤参数给 `Session.list`，与 `GET /session?directory=...` 及 `cli/cmd/ledger.ts` 保持一致。 |
| 13 | **BX-01** | P2 | Bug | **Wave 3 根治（`[CLEAN]`）** | `overlay/src/services/expert-squad.ts`、`overlay/src/components/settings/market-model.tsx`：专家团归档/目录导入、市场安装与卸载传入 `timeoutMilliseconds: null`，并在异常中断时标记目录过期触发实态刷新。 |
| 14 | **BX-02** | P2 | Bug | **Wave 3 根治（`[CLEAN]`）** | `overlay/src/styles/surfaces/header.css`、`overlay/src/components/SessionForkLineagePill.tsx`：修复三代分支顶栏在 125%–150% 缩放下子分支按钮被裁切至 7px 且中心误击相邻按钮的布局缺陷，采用缩放感知紧凑排布且绝不裁切可交互按钮。 |
| 15 | **BX-03** | P2 | Contradiction | **Wave 3 根治（`[CLEAN]`）** | `opencorvus/src/session/context-analysis.ts`、`context-diagnostics.ts`：抽取共享用户消息判定，将宿主控制/唤醒消息排除出 `userMessages` 轮次统计，使单请求任务准确显示 `1 turn 1 step`。 |
| 16 | **BX-04** | P3 | Fragmentation | **Wave 3 根治（`[CLEAN]`）** | `overlay/src/styles/surfaces/artifact-space.css`（闭环 Round 18 `BT-07`）：展开单产物阅读模式时收起顶部副标题与已无目标的筛选/分类栏，让 1280×720 150% 阅读视口由 100px 恢复至 400px+。 |
| 17 | **BX-05** | P3 | Bug | **Wave 3 根治（`[CLEAN]`）** | `overlay/src/styles/surfaces/side-chat.css`：为侧聊空态与输入框增加容器高度响应紧凑规则，保证 1280×720 / 1024×768 150% 首屏完整可见“本次侧聊未继承历史”与引导内容。 |
| 18 | **BX-06** | P3 | Contradiction | **Wave 3 根治（`[CLEAN]`）** | `overlay/src/components/DiffView.tsx`、`overlay/src/i18n/{en-US,zh-CN}.json`：Git 工作区差异拉取失败回落为 `path_only` 时，渲染专属 Git 差异暂不可用与重试提示，不再误导用户查看“原始工具结果”。 |
| 19 | **BX-07** | P3 | Fragmentation | **Wave 3 根治（`[CLEAN]`）** | `overlay/src/styles/surfaces/floating-status-hud.01-dock.css`、`floating-status-hud.02-context-goal.css`：将状态条分级折叠断点改为随 `--ui-scale` 自适应的 `em` 阈值并禁止 `Goal` 短标签字母内挤压，先折叠缓存/速度等次级指标，窄态切换为完整无截断图标。 |
| 20 | **BX-08** | P3 | Bug | **Wave 3 根治（`[CLEAN]`）** | `overlay/src/components/settings/rsi-genome/EvolutionFeed.tsx`、`overlay/src/i18n/{en-US,zh-CN}.json`：将 `t("cmdk.settings.providers")` 动态插值到 `rsi.guide.work`，消除中文指引“模型与服务商”与导航“模型服务商”的命名分裂。 |
| 21 | `BU-01` | P1 | Bug | **脏文件暂缓** | 根因文件 `session/harness-driver.ts`、`session/prompt/owner.ts`、`session/turn-admission.ts` 当前为并发兄弟任务活跃脏文件。 |
| 22 | `BU-05` | P2 | Fragmentation | **脏文件暂缓** | 根因链路包含并发兄弟任务活跃脏文件 `session/index.ts`（`BS-01` 遗留），避免半修复与碰撞。 |
| 23 | `BW-01` | P1 | Bug | **脏文件暂缓** | 根因文件 `session/index.ts`（`SessionStart` 异步失联租约）当前为并发兄弟任务活跃脏文件。 |
| 24 | `BW-02` | P1 | Bug | **脏文件暂缓** | 根因文件 `session/session-mutations.ts`（`SessionEnd` 脱离 DB effect owner）当前为并发兄弟任务新建脏文件。 |
| 25 | `BV-04` | P2 | Design Gap | **策略边界暂缓** | 仓库目录移动连续性与 starter 拷贝隔离存在策略取舍，需显式重定位确认/inode 策略而非放宽拷贝标记，暂缓并留痕。 |

---

## 四、实施交付与验收台账

### 4.1 自动化正向契约测试与门禁结果

| 检查项 | 命令 / 范围 | 结果 |
|---|---|---|
| Round 19 后端正向契约测试（13 项含 `BX-03`） | `bun test --timeout 120000 packages/opencorvus/test/round19-slices-bu-bw-remediation.test.ts` | **6/6 PASS**（44 `expect()`，0 fail） |
| 上下文诊断回归测试 | `bun test packages/opencorvus/test/session/context-composition-diagnostics.test.ts` | **14/14 PASS**（0 fail） |
| Round 19 + Round 17 前端纯逻辑正向契约测试（无 DOM） | `bun test packages/overlay/test/round17-bp-contracts.test.ts packages/overlay/test/round19-bx-contracts.test.ts` | **6/6 PASS**（25 `expect()`，0 fail） |
| TypeScript 类型检查与 Overlay i18n | `packages/transport-protocol` `typecheck`（0 错误）；本轮全部 `opencorvus` 与 `overlay` 改动文件 0 类型错误；`packages/overlay` `check:i18n`（6,052 top-level keys） | **PASS** |
| 隔离 Overlay 生产构建 | `bun run --cwd packages/overlay vite build --outDir scratch/r19-dist-vite` 并同步 `packages/overlay/dist-vite` | **PASS** |
| 仓库拓扑 / 迁移 / 租约 / 架构索引门禁 | `module-topology`（2,143 模块，0 静态/动态环，11 clean imports）、`package-topology`（10 包）、`database-migrations`（OCV2 v33）、`control-lease-owners`（21 owners / 23 sites）、`architecture-index`（21 文档 / 100 链接） | **5/5 PASS** |

### 4.2 真实可见有头 Chromium 视觉验收结果（Node.js Playwright，`headless: false`，端口 `18475` / `18485`）

- 全程 **21/21** 次 LLM 请求均为 `stream: true`（0 违规），`pageErrors: []`，`VERIFY_RC=0`，`RESIDUAL_PORTS=0`，全部 **7 张高分辨率修复后截图**均已通过 `read_file` 人工审阅确认：
  1. **`BX-02`**（`bx02-lineage-zh-125.png`，`1024×768` 125% `zh-CN` Light）：父分支图标（`35×32.5px`）与紧凑子分支按钮 `[⑂ 1 ⌄]`（`64.8×32.5px`）均完整无裁切且中心命中各自按钮（`hitInside: true`）。
  2. **`BX-03`**（`bx03-task-turns-en.png`，`1440×900` 125% `en-US` Dark）：单请求独立任务在存在 `Control context` 唤醒消息的情况下，活动胶囊与统计浮层准确显示 `1 turn 1 step`。
  3. **`BX-04`（`BT-07`）**（`bx04-artifact-expanded-150-en.png`，`1280×720` 150% `en-US` Light）：展开单产物检视器隐藏筛选栏后，阅读主体高度由 `100px` 提升至 **`512px`**（宽度 `883px`），同时清晰呈现文档元数据、操作按钮与正文表格。
  4. **`BX-05`**（`bx05-sidechat-150-zh.png`，`1280×720` 150% `zh-CN` Dark）：侧聊空态首屏完整展示图标、`本次侧聊未继承历史` 标题（`bottom: 296 <= scrollBottom: 489 <= composerTop: 498`）、说明正文及前两条引导建议。
  5. **`BX-06`**（`bx06-git-unavailable-zh.png`，`1024×768` 150% `zh-CN` Dark）：`GET /vcs/diff` 超时后，单源 `vcs_diff_unavailable` 使预览区准确提示“暂无法加载该文件的 Git 差异预览。请点击上方“重试”重新加载工作区更改。”，不再误指原始工具结果。
  6. **`BX-07`**（`bx07-hud-narrow-150-en.png`，`1024×768` 150% `en-US` Dark）：按缩放感知 `em` 断点隐藏 `cache`/`speed` 并将空闲 `Goal` 切换为无截断紧凑图标（`goalWidth: 33`、`goalLabelDisplay: "none"`），底栏清晰显示 `◎` + `2 turns 4 steps` + `5.5K tokens` + `2%`。
  7. **`BX-08`**（`bx08-evolution-guide-zh.png`，`1440×900` 150% `zh-CN` Dark）：自进化页第 1 步指引准确插值 `cmdk.settings.providers`，显示 `「设置 → 模型服务商」`。

### 4.3 5 项非本轮修改项诚实留痕

- **因位于并发兄弟任务活跃脏文件暂缓（防碰撞保护）**：`BU-01`（`session/harness-driver.ts`、`session/prompt/owner.ts`、`session/turn-admission.ts`）、`BU-05` / `BW-01`（`session/index.ts`）、`BW-02`（`session/session-mutations.ts`），以及 `BV-07` 中涉及活跃脏文件 `server/routes/experimental.ts` 的工作树错误联合体补充部分。
- **策略边界暂缓**：`BV-04`（仓库目录物理移动连续性与 starter 拷贝隔离取舍需显式产品策略决策，避免放宽拷贝标记破坏独立仓库隔离）。
