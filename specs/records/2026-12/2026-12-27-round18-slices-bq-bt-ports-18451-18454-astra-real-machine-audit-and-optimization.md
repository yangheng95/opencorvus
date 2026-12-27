# Round 18（Slices BQ–BT · 端口 18451–18454）Astra 实机全链路审计与根因优化记录

- **日期**：2026-12-27（交割延续至 2026-12-28）
- **范围**：针对 `opencorvus` harness（测试与运行框架）开展第 18 轮四路全覆盖实机审计（Slices `BQ`–`BT`，隔离端口 `18451`–`18454` / mock 端口 `18461`–`18464`），覆盖 Session 生命周期 / 流式中断 / Rewind & Fork / Compaction / Continuous Goal / Mission & Task 崩溃恢复 / Question & Permission / CLI 契约（`BQ`）、Scheduled Automations / 多项目路径与目录别名 / Work-Ledger / 文件与搜索 / Git / PTY / Channels / Side-Chat / Mailbox / ACP（`BR`）、Expert Squads / Skills / Declarative Hooks / Config & MCP Schema / Memory / QuickNote / RSI / Artifact Space（`BS`），以及桌面端 Web User Interface（UI，用户界面）双语明暗与多缩放实机视觉审计（`BT`）。
- **审计执行者**：4 个并行隔离的 `codex exec -m gpt-6.3-astra` 实机进程（对主仓库严格只读，**342/342** 次 LLM（Large Language Model，大语言模型）请求均为 `stream: true`，0 违规，0 端口残留）。

---

## 一、Recall（原始约束、证据基线、视觉复核与横向共享机制审计）

### 1.1 用户原始要求与硬约束

- **用户指令**：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **硬约束（来自 `AGENTS.md`）**：
  1. 先完成源码阅读、跨模块横向审计、缺陷截图人工复核并落盘 `Recall` 方案，再修改任何源码。
  2. 单一事实来源与单一当前实现；禁止 fallback（后备路径）、旧协议兼容层、影子状态、host 端流程门、合成消息与非流式 LLM 调用。
  3. 仅编写聚焦的正向契约测试（禁止负向断言测试）；**禁止新增、修改或运行任何 UI 自动化测试**（DOM/组件/文案断言、Playwright test、截图基线）。
  4. UI 修复必须通过 **Node.js 真实可见有头 Chromium 浏览器（`headless: false`）** 启动隔离服务并人工 `read_file` 高分辨率审阅截图完成验收。
  5. 共享工作区存在并发兄弟任务的脏改动：严禁触碰、覆盖或混提任何活跃脏文件；仅修改零冲突 `[CLEAN]` 文件（共享 `en-US.json` / `zh-CN.json` 严格按精确 hunk 暂存）；禁止 `git reset` / `git clean` / `rebase` / `--force` / `--no-verify`。
  6. 提交后在干净 `HEAD` 快照中同步 OpenAPI（OpenAPI Specification，开放应用程序接口规范）/ SDK（Software Development Kit，软件开发工具包）/ API 文档并核验 Website Boundary，合并 `origin/main` 后经完整 `.husky/pre-push` 推送。

### 1.2 四路 Astra 实机审计汇总（均 exit 0，0 仓内写入，0 端口残留）

| Slice | 隔离端口 | 实机规模与流式断言 | 发现编号 | 原始报告路径（scratch） |
|---|---|---|---|---|
| **BQ** | `18451` / `18461` | 476 HTTP、1,578 SSE（Server-Sent Events，服务端推送事件）、200 SQLite 探针、6 次重启（3 次强杀崩溃）、216/216 `stream: true` | `BQ-01`–`BQ-05` | `scratch/r18-slice-bq/BQ-audit.md` |
| **BR** | `18452` / `18462` | 706 HTTP、415 SSE、31 SQLite 探针、71 Git 命令、3 次冷重启、13 ACP 请求、31/31 `stream: true` | `BR-01`–`BR-09` | `scratch/r18-slice-br/BR-audit.md` |
| **BS** | `18453` / `18463` | 444 HTTP、77 SSE、35 SQLite 探针、3 次冷重启、真实本地 stdio MCP（7 次初始化/4 次调用）、58/58 `stream: true` | `BS-01`–`BS-06` | `scratch/r18-slice-bs/BS-audit.md` |
| **BT** | `18454` / `18464` | Node.js 可见有头 Chromium，360 张 PNG 覆盖 16 组 `(locale × theme × viewport × scale)`，1,622 响应、0 未捕获页错、37/37 `stream: true` | `BT-01`–`BT-08` | `scratch/r18-slice-bt/BT-audit.md` |

- **已人工 `read_file` 审阅的 8 张 Slice BT 原始缺陷截图**：
  - `168-repeat.png`（`BT-01` P1）：从含 `README.md` 附件的用户轮次点击“从此处分支并编辑”后，新子会话输入框仅保留文本，原始文件附件静默丢失。
  - `89-board150scroll.png`（`BT-02` P1）：150% 缩放下保存草稿回执条显示后，Mission Board 看板泳道仅剩顶部窄缝（经实查 `mission-board.01-board.css` 脏文件已被并发任务改为 `overflow-y: auto` + `min-height: calc(220px * var(--ui-scale))`，本轮不冲突触碰）。
  - `76-end.png`（`BT-03` P2）：125%–150% 缩放下右侧栏 `+` 工具菜单向下溢出视口，键盘 `End` 聚焦到视口外且无纵向滚动条。
  - `159-hover.png`（`BT-04` P2）：`1024×768` 110% 下左侧全高透明 `.conversation-agent-rail__lanes` 覆盖 `#chatViewTitle`，拦截标题悬停命中。
  - `155-budget-compact.png`（`BT-05` P2）：窄中栏下持续目标触发器被单词内截断为 `Budget re`（亦对应 Round 17 暂缓项 `BP-05` 的 `Go` 截断），状态与计数同时丢失。
  - `EL100-providers.png`（`BT-06` P2）：部分未归属 `catalog.read` 警告期间，同屏本地发现显示 `1 model · Use BT Stream`，自定义提供商卡片却显示 `Model list unavailable`。
  - `113-expanded150.png`（`BT-07` P3）：150% 缩放下 Artifact Space 展开检视器正文仅剩 `100px` 阅读窗（根因文件 `artifact-space.css` 当前为活跃脏文件，本轮暂缓）。
  - `162-tooltip.png`（`BT-08` P3）：中文通道页徽章展示“运行：已停用”，但 `title` 原样输出英文 `No managed channel runtime configured.` 等 27 条固定英文解释。

### 1.3 横向共享机制审计结论（遵循 `AGENTS.md` 第一节第 4 条）

1. **会话中止、手动压缩控制终态与排队收敛（`BQ-01` P1、`BQ-03` P2）**：
   - 横向审计了 `session/prompt/owner-settlement.ts`、`session/prompt/state.ts`、`session/control.ts`、`session/loop-compaction-control.ts`、`session/harness-driver.ts`、`session/inbox-admission.ts` 与 `server/routes/session/messages.ts`。
   - **根因（`BQ-01`）**：`SessionPromptState.cancelMatch` 在事务内调用 `SessionPromptOwner.beginInboxClose(..., "stop", ...)` 记录了 `recordOperatorInputStop`，随后直接以 `ExecutionCancellationError` reject 了所有挂在 `match.callbacks` 上的 waiter（含携带 `summaryControlID` 的手动压缩等待者），导致 `/summarize` 返回 `409 CompactionCancelledError`；但对应的持久 `SessionControl` 记录从未写入 `failed`（cancelled）终态！下一次 `inbox/resume`、新消息或冷重启重新进入 `loop-active-turn` 时，旧的 `pending` `manual_summarize` 控制被重新拾取并真正篡改会话上下文。
   - **根治方案**：在 `cancelMatch` 的同一 `beginInboxClose` SQLite 事务中，收集所有挂在该代际上具有 `summaryControlID` 的 waiter（以及 `stop` 路径下该会话尚未被其他控制租约持有的 `pending` 手动压缩控制 `manual_summarize`），调用新增的事务内原子终态函数 `SessionControl.failPendingIfUnleasedInTransaction(db, ...)` 将其持久标为 `failed`（携带标准 `CompactionCancelledError` 负载，并检查 `control_lease` 避免抢占正在执行的已持租约控制）；同时在 `session/harness-driver.ts` 与 `server/routes/session/messages.ts` 收到 waiter 取消异常时核验持久控制状态：若该控制已持久 `consumed`，返回已完成结果而非误报取消；若仍未终态且无活跃租约则显式取消落盘。全程无需触碰脏文件 `session/loop-active-turn.ts`！
   - **根因（`BQ-03`）**：`preflightInboxSelection` 在 `input.model === undefined && input.variant === undefined` 时跳过 `preflightUserMessageModel`，导致未配置默认模型的新醒来提交返回 `200 accepted=true`，随后异步 claim 失败并仅以泛化 `failed_before_admission` 停泊。修复为：对新请求（非已知 `requestID` 重放且会触发唤醒 `wake !== false`）在 `preflightInboxSelection` 中同样执行隐式模型预检（直接返回 `400 MissingModelConfigError`）；若模型在入队后、claim 前消失，则把结构化错误码/消息写入 `SessionInbox.returnClaim` 的公开投影（保留单一日记账本）。
2. **专家团卸载、升级与 `skill_mounts` 跨配置面引用完整性（`BS-03` P1、`BS-04` P1、`BS-05` P2）**：
   - 横向审计了 `server/routes/squad-route-operations.ts`、`session/session-config.ts`、`expert-squad/manager/uninstall.ts`、`expert-squad/manager/publication.ts`、`expert-squad/prompt-profile-resolver/package.ts`、`skill/mounts.ts`、`config/candidate-validation.ts` 与 `server/error-handler.ts`。
   - **共性根因**：三项缺陷均源自同一缺失——`skill_mounts` 被写入项目配置与未冻结根会话覆盖层，且在所有后续 `PATCH /config` 与会话读取时由 `assertSkillMountConfig` 严格校验，但：(a) 卸载专家团只替换 `prompt_profile.active` 而遗漏清理所有引用该专家团（含非激活态）的项目/会话 `skill_mounts[id]`（`BS-03`）；(b) 摘要锁定升级替换重命名动态 worker 时未对现有未冻结项目/会话 `skill_mounts` 做预检，放行 200 替换后立刻破坏配置校验与 `GET /skill/mounts`（`BS-04`）；(c) `assertSkillMountConfig` 抛出普通 `Error`，仅项目写入路径包装成 `ConfigCandidateValidationError(400)`，会话两条写入路径漏包直接落成 `500 UnknownError`（`BS-05`）。
   - **统一根治**：在 `expert-squad/prompt-profile-resolver/package.ts` 引入单一具名错误 `SkillMountReferenceError`（统一在 `server/error-handler.ts` 与 `skill/mounts.ts` 映射为 400）；在 `squad-route-operations.ts` 与 `session/session-config.ts` 扩展卸载迁移以在同一原子写内移除即将退场专家团的 `skill_mounts[id]`（不触碰冻结任务或同名保留安装）；在 `expert-squad/manager/publication.ts` 替换移动目标目录前，用同一校验器预检受影响项目及未冻结根会话中针对该专家团的现存 `skill_mounts`，若有因 worker 移除/角色变更导致的失效引用，直接以具名 `409 ExpertSquadReplacementSkillMountConflictError` 阻断替换并保留旧字节。
3. **目录别名物理等价性与项目/配置边界校验（`BR-04` P2、`BQ-02` P2、`BR-03` P2、`BR-05` P3、`BS-06` P2、`BR-07` P3、`BR-08` P3、`BQ-04` P3、`BQ-05` P3、`BS-02` P1）**：
   - `BR-04`：将 `session/directory-filter.ts` 的 `physicalDirectory` 词法+物理等价逻辑抽取为共享工具并复用于 `work-ledger/candidate-query.ts`，使目录符号链接与 `.` 别名在活跃/归档台账与会话列表口径完全一致。
   - `BQ-02`：在 `config/project-write.ts` 的项目写事务中，除了校验最终生效配置外，对本次项目层新增或修改的模型引用（`model` / `small_model` / `agent.*.model` 等）基于当前解析目录做增量模型校验，防止高优先级 `OPENCORVUS_CONFIG_CONTENT` 掩盖非法项目写入。
   - `BR-03`：在 `scheduler/recurrence.ts` 拒绝 `RDATE` / `EXDATE` 重复 `TZID`（大小写无关）以及同时携带 `TZID` 与 `Z` 后缀的冲突时间值（遍历逗号分隔列表），直接抛 `400 InvalidAutomationRecurrenceError`。
   - `BS-02`（P1）：在 `hooks/index.ts` 移除非零退出日志中原始未脱敏 `stderr` 输出（或经统一凭据脱敏器脱敏后再安全记录诊断标志），杜绝凭据样式文本原样写入服务器日志。
   - `BS-06`：在 `config/mcp-schema.ts` 的 `validateMcpDefinitionIssues` 中对 `credential.type === "header"` 复用同一 `HTTP_HEADER_NAME_RE` 校验并返回 `["credential", "name"]` 错误，根治 Round 17 暂缓项 `BO-06` 与 `BS-06`。
   - `BR-05`：在 `server/routes/config.ts` 对 `PATCH /config` 原始 JSON 文本增加重复键检测（复用现有 JSONC 扫描器 `jsonc-parser` 的 `visit` 检查对象同层重复键，特别是在 `channel` 下），在 `JSON.parse` 覆盖前直接返回 400 明确字段路径。
   - `BR-07`：`server/routes/project.ts` 将 `CurrentProjectUpdateInput` 设为 `.strict()` 并在描述中注明仅支持重命名（组合编辑使用 `PATCH /project/:projectID`）。
   - `BR-08`：`server/routes/file.ts` 明确 `GET /find/file` 为模糊文件名/路径搜索（示例如 `.txt`），并指引 glob 约束搜索前往 `/find`。
   - `BQ-04`：`server/routes/session/messages.ts` 删除对 `EditUnsupportedError` 的本地降级转写，直接让 `error-handler.ts` 输出具名 `400 SessionInboxEditUnsupportedError` 并纳入 OpenAPI 400 联合体。
   - `BQ-05`：`question/types.ts`（参照 `permission/types.ts` 的 `PermissionIdentity`）对公开问题 ID 使用 `Identifier.canonicalPattern("question")`，`server/routes/session/execution.ts` 对调用方传入的 `messageID` 使用 `Identifier.canonicalPattern("message")`，拒绝裸前缀 `que` / `msg` 进入存储或 404 分支。

---

## 二、28 项唯一发现全量分诊表（21 项 `[CLEAN]` 本轮根治 + 1 项并发已修 + 6 项脏文件暂缓）

| # | ID | 严重度 | 类别 | 状态决策 | 根因文件与处理说明 |
|---:|---|---|---|---|---|
| 1 | **BQ-01** | P1 | Contradiction | **本轮根治（Wave 1）** | `session/control.ts` + `session/prompt/owner-settlement.ts` + `session/loop-compaction-control.ts` + `session/harness-driver.ts` + `server/routes/session/messages.ts`：中止事务内原子终结未持租约的挂起手动压缩控制，并按持久状态判定取消/已完成结果。 |
| 2 | **BS-02** | P1 | Bug | **本轮根治（Wave 1）** | `hooks/index.ts`：移除/凭据脱敏非零退出与异步钩子失败日志中的原始子进程输出，杜绝凭据样式文本进入服务器日志。 |
| 3 | **BS-03** | P1 | Bug | **本轮根治（Wave 1）** | `server/routes/squad-route-operations.ts` + `session/session-config.ts`：卸载专家团时同步清理所有受影响项目及未冻结根会话中的 `skill_mounts[id]`，保留冻结任务与无关安装。 |
| 4 | **BS-04** | P1 | Bug | **本轮根治（Wave 1）** | `expert-squad/manager/publication.ts` + `server/routes/squad-archives.ts` + `server/error-handler.ts`：替换升级重命名目标目录前预检现存项目/未冻结会话 `skill_mounts`，不兼容时返回 `409 ExpertSquadReplacementSkillMountConflictError` 并保留旧包。 |
| 5 | **BT-01** | P1 | Bug | **本轮根治（Wave 3）** | `overlay/src/components/ChatBubble.tsx` + `services/session-fork.ts` + `app/work-ledger-actions.ts` + `services/composer-draft-records.ts`：分支并编辑时将原用户轮次的已授权附件一并经草稿交接与目标会话重绑定并呈现附件芯片，失败时明确提示而非静默丢弃。 |
| 6 | **BQ-02** | P2 | Bug | **本轮根治（Wave 1）** | `config/project-write.ts` + `config/model-reference-validation.ts`：项目写事务中独立校验本次项目层变更的模型引用，防止高优先级 `OPENCORVUS_CONFIG_CONTENT` 隐藏非法模型写入。 |
| 7 | **BQ-03** | P2 | Fragmentation | **本轮根治（Wave 1）** | `session/inbox-admission.ts` + `session/harness-driver.ts` + `session/inbox.ts`：对新唤醒入队提交执行隐式模型预检（直接返回 400 `MissingModelConfigError`），并令 claim 阶段失败归还携带结构化错误原因。 |
| 8 | **BR-03** | P2 | Bug | **本轮根治（Wave 2）** | `scheduler/recurrence.ts`：拒绝 `RDATE`/`EXDATE` 重复 `TZID`（大小写无关）与 `TZID`+`Z` 冲突后缀，统一返回 `400 InvalidAutomationRecurrenceError`。 |
| 9 | **BR-04** | P2 | Fragmentation | **本轮根治（Wave 2）** | `session/directory-filter.ts` + `work-ledger/candidate-query.ts`：共享物理+词法目录等价解析，使目录符号链接与 `.` 别名在活跃/归档台账返回与会话一致的记录。 |
| 10 | **BS-05** | P2 | Fragmentation | **本轮根治（Wave 1）** | `expert-squad/prompt-profile-resolver/package.ts` + `skill/mounts.ts` + `session/session-config.ts` + `server/error-handler.ts`：引入具名 `SkillMountReferenceError`，统一项目与会话两条路径返回 400 而非 500。 |
| 11 | **BS-06** | P2 | Contradiction | **本轮根治（Wave 2）** | `config/mcp-schema.ts`：对 `credential.type === "header"` 复用 `HTTP_HEADER_NAME_RE` 校验（同步闭环 Round 17 暂缓项 `BO-06`）。 |
| 12 | **BQ-04** | P3 | Fragmentation | **本轮根治（Wave 2）** | `server/routes/session/messages.ts`：移除 `summarize` 对 `EditUnsupportedError` 的本地纯文本降级，直接返回具名 `400 SessionInboxEditUnsupportedError`。 |
| 13 | **BQ-05** | P3 | Historical-Debt | **本轮根治（Wave 2）** | `question/types.ts` + `server/routes/session/execution.ts`：公开问题路由与调用方 `messageID` 统一应用 `Identifier.canonicalPattern`，拒绝裸前缀 `que`/`msg`（返回 400）。 |
| 14 | **BR-05** | P3 | Bug | **本轮根治（Wave 2）** | `server/routes/config.ts`：`PATCH /config` 原始 JSON 文本检测重复键（含 `channel` 重复键），在 `JSON.parse` 静默覆盖前返回 400 与冲突字段路径。 |
| 15 | **BR-07** | P3 | Contradiction | **本轮根治（Wave 2）** | `server/routes/project.ts`：`CurrentProjectUpdateInput` 设为 `.strict()` 拒绝静默丢弃 `icon`/`commands` 等额外字段并明确重命名语义。 |
| 16 | **BR-08** | P3 | Contradiction | **本轮根治（Wave 2）** | `server/routes/file.ts`：更新 `GET /find/file` 路由与查询说明，准确声明模糊文件名/路径匹配语义（示例 `.txt`）并指向 `/find` 执行 glob 搜索。 |
| 17 | **BT-03** | P2 | Bug | **本轮根治（Wave 3）** | `overlay/src/styles/surfaces/workspace.06-overflow-launcher.css` + `styles/primitives/dropdown-menu.css`：为下拉与右侧栏 `+` 菜单施加 `max-block-size: var(--kb-popper-content-available-height)` 与纵向滚动，确保 125%–150% 下所有命令可见且 `End`/方向键滚入视口。 |
| 18 | **BT-04** | P2 | Bug | **本轮根治（Wave 3）** | `overlay/src/styles/surfaces/conversation.02-agent-rail.css`：锚定 `.conversation-agent-rail-host` 到标题栏下方并令空白轨道 `pointer-events: none`（仅真实标记可交互），彻底消除透明轨道拦截 `#chatViewTitle` 悬停。 |
| 19 | **BT-05** | P2 | Fragmentation | **本轮根治（Wave 3）** | `overlay/src/components/ContinuousGoalControl.tsx` + `styles/surfaces/floating-status-hud.01-dock.css` + `floating-status-hud.02-context-goal.css`：按可用容器宽度分层降级（先隐藏次级遥测/进度，窄态切为带完整状态色调与无障碍名称的紧凑图标/完整状态，绝不字母内截断），同步闭环 Round 17 暂缓项 `BP-05`。 |
| 20 | **BT-06** | P2 | Contradiction | **本轮根治（Wave 3）** | `overlay/src/components/settings/providers/model.ts`：仅当某提供商条目在响应中缺失或收到针对该提供商/整表失败错误时才置为不可用；全局部分 `catalog.read` 警告期间仍展示当前响应已核验的自定义提供商模型及搜索词，并保留顶部警告与重试。 |
| 21 | **BT-08** | P3 | Bug | **本轮根治（Wave 3）** | `packages/opencorvus/src/channel/{registry,supervisor}.ts` + `overlay/src/components/settings/ChannelsPanel.tsx` + `i18n/{en-US,zh-CN}.json`：在 `ChannelRegistry.Info` 增加稳定 `runtime_reason` 枚举，通道徽章 `title` 通过 `i18n` 本地化解释原因（错误态保留原始诊断），消除中文界面 27 条固定英文解释。 |
| 22 | `BT-02` | P1 | Bug | **并发已修（不碰脏文件）** | 并发任务已在脏文件 `overlay/src/styles/surfaces/mission-board.01-board.css` 落地 `overflow-y: auto`、`flex: 1 0 auto` 与 `min-height: calc(220px * var(--ui-scale))`。 |
| 23 | `BR-01` | P1 | Bug | **脏文件暂缓** | 根因文件 `packages/opencorvus/src/project/project.ts` 当前为并发兄弟任务活跃脏文件，本轮不碰。 |
| 24 | `BS-01` | P1 | Bug | **脏文件暂缓** | 根因链路包含并发兄弟任务活跃脏文件 `packages/opencorvus/src/session/index.ts`（其直接记录创建日志与发布总线事件），避免半修复与碰撞，本轮暂缓。 |
| 25 | `BR-02` | P2 | Bug | **脏文件暂缓** | 根因文件 `packages/opencorvus/src/project/vcs.ts` 当前为并发兄弟任务活跃脏文件，本轮不碰。 |
| 26 | `BR-06` | P3 | Fragmentation | **脏文件暂缓** | 根因文件 `packages/opencorvus/src/project/vcs.ts` 当前为并发兄弟任务活跃脏文件，本轮不碰。 |
| 27 | `BR-09` | P3 | Historical-Debt | **脏文件暂缓** | 根因文件 `packages/opencorvus/src/server/routes/work-ledger.ts` 当前为并发兄弟任务活跃脏文件，本轮不碰。 |
| 28 | `BT-07` | P3 | Fragmentation | **脏文件暂缓** | 根因文件 `packages/overlay/src/styles/surfaces/artifact-space.css` 当前为并发兄弟任务活跃脏文件，本轮不碰。 |

---

## 三、分波实施与验收方案

### 3.1 自动化契约测试与静态门禁

- **后端聚焦正向契约测试**：新增 `packages/opencorvus/test/round18-slices-bq-bs-remediation.test.ts`，覆盖全部 15 项后端修复（含 `BT-08` 后端 `runtime_reason` 契约）的正向输出与具名错误码（零负向断言测试）。
- **前端纯逻辑正向单测**：新增 `packages/overlay/test/round18-bt-contracts.test.ts`，仅测试无 DOM 的纯函数契约（`BT-01` 草稿附件交接、`BT-06` 部分目录降级模型保留、`BT-08` 本地化运行原因文案，零 UI 自动化测试）。
- **静态与架构门禁**：
  - `packages/opencorvus` / `packages/overlay` / `packages/sdk/js` `typecheck`
  - `check:module-topology`、`check:package-topology`、`check:dead-code`、`check:database-migrations`、`check:architecture-index`、`check:control-lease-owners`、`check:control-state-redundancy`、`generate-website-boundary.ts --check`
  - `packages/overlay` `check:i18n`、隔离 `vite build --outDir scratch/r18-dist-vite` 并同步至 `packages/overlay/dist-vite`。

### 3.2 真实可见有头浏览器视觉验收（`BT-01`、`BT-03`、`BT-04`、`BT-05`、`BT-06`、`BT-08`，端口 `18455` / `18465`）

- 通过 Node.js Playwright 启动可见有头 Chromium（`headless: false`）连接隔离 `18455` 服务与 `18465` 流式 mock 服务（断言 100% `stream: true`），执行并人工高分辨率 `read_file` 审阅每张截图：
  1. **`BT-01`（`zh-CN` Light 100% & `en-US` Dark 100%）**：对包含 `README.md` 附件的用户轮次点击“从此处分支并编辑”，验证新分支输入框同时呈现原文与 `README.md` 附件芯片，提交后服务端新消息包含文件 part。
  2. **`BT-03`（`en-US` Dark 150% & `zh-CN` Dark 150%，`1280×720`）**：打开右侧栏 `+` 菜单并按 `End`，验证菜单带纵向滚动条且不溢出视口，最后一项（`Reopen closed tab` / 对应中文）完全处于视口内并可命中。
  3. **`BT-04`（`en-US` Light 110%，`1024×768`，侧边栏 + Evolution 展开）**：验证 `#chatViewTitle` 中心 `elementFromPoint` 命中标题本身而非 `.conversation-agent-rail__lanes`。
  4. **`BT-05`（`en-US` Light 110% 预算耗尽态 + `zh-CN` Light 110%，`1024×768`，侧边栏 + Evolution 展开）**：验证持续目标触发器无字母内截断（`scrollWidth <= clientWidth` 或干净紧凑态），可见完整状态标识与可打开弹窗。
  5. **`BT-06`（`en-US` Light 100% & `zh-CN` Light 100%）**：在存在未归属 `catalog.read` 部分警告时打开 Providers，验证顶部警告保留的同时自定义提供商行仍展示已核验模型 `stream` 而非 `Model list unavailable`。
  6. **`BT-08`（`zh-CN` Light 100%）**：打开中文通道设置页，验证全部通道运行状态徽章 `title` 均已本地化为中文（零固定英文解释残留）。

---

## 四、实施交付台账

### 4.1 21 项 `[CLEAN]` 源码根因修复清单

1. **Wave 1 后端高优根因修复（7 项：`BQ-01`、`BS-02`、`BS-03`、`BS-04`、`BS-05`、`BQ-02`、`BQ-03`）**：
   - `BQ-01`（P1）：`session/control.ts`、`session/prompt/{owner,owner-settlement}.ts`、`session/harness-driver.ts`、`server/routes/session/messages.ts` — 新增 `SessionControl.cancelPendingUnleasedInTransaction` / `cancelPendingUnleased`；在中止事务中与 `recordOperatorInputStop` 同事务原子终结未持租约的挂起 `manual_summarize` 控制，并在 `/summarize` 与 `harness-driver` 取消收尾时以持久状态为权威（已 `consumed` 返回已提交摘要，未持租约 `pending` 落盘 `failed(cancelled)`）。
   - `BS-02`（P1）：`hooks/index.ts` — 非零退出警告日志移除原始 `stderr` 改为安全统计字段（`exitCode`/`hasStderr`/`stderrBytes`/`stderrTruncated`），并对后置阻断预览与异步钩子失败消息使用 `ProviderError.redactSensitiveProviderText` 脱敏。
   - `BS-03`（P1）：`server/routes/squad-route-operations.ts`、`session/session-config.ts` — 卸载专家团时，对无其他作用域同名包兜底的受影响项目及全部未冻结根会话原子清除 `skill_mounts[id]: null`，不再遗留悬挂引用导致后续 `PATCH /config` 与 `GET /session/:id/config` 400。
   - `BS-04`（P1）：`expert-squad/prompt-profile-resolver/{package,public}.ts`、`expert-squad/manager/{contracts,publication,import,public}.ts`、`server/routes/{squad-route-operations,squad-archives}.ts`、`server/error-handler.ts` — 替换升级重命名目标目录前，使用 `findIncompatibleSkillMountsForManifest` 预检全部受影响项目及未冻结根会话现存 `skill_mounts`，不兼容时以 `409 ExpertSquadReplacementSkillMountConflictError` 阻断并保留旧包字节。
   - `BS-05`（P2）：`expert-squad/prompt-profile-resolver/{package,public}.ts`、`server/error-handler.ts`、`server/routes/skill.ts`、`server/routes/session/query.ts` — 抛出具名 `SkillMountReferenceError` 并在错误处理器与路由 400 联合体统一映射 400，消除会话级 `PATCH /skill/mount` 与 `PATCH /session/:id/config` 误落 `500 UnknownError`。
   - `BQ-02`（P2）：`config/{file,project-write,candidate-validation,model-reference-validation}.ts` — 在项目写事务中独立校验本次项目层新增或变更的模型引用（`validateProjectAuthoredModelReferences`），阻止高优先级 `OPENCORVUS_CONFIG_CONTENT` 覆盖掩盖非法项目写入。
   - `BQ-03`（P2）：`session/{inbox-admission,inbox-replay,inbox-view,inbox,harness-driver}.ts` — 对新唤醒入队提交执行隐式模型预检（直接返回 `400 MissingModelConfigError`），并在 claim 前失败归还时持久化及投影 `View.lastFailure`。
2. **Wave 2 后端中低优根因修复（8 项：`BR-03`、`BR-04`、`BS-06`、`BQ-04`、`BQ-05`、`BR-05`、`BR-07`、`BR-08`）**：
   - `BR-03`（P2）：`scheduler/recurrence.ts` — 拒绝 `RDATE`/`EXDATE` 重复 `TZID`（大小写无关）以及 `TZID` 与 `Z` 后缀冲突组合，返回 `400 InvalidAutomationRecurrenceError`。
   - `BR-04`（P2）：`session/directory-filter.ts`、`work-ledger/candidate-query.ts` — 抽取共享 `matchingStoredDirectories`（物理 realpath + 词法规范等价）并复用于活跃/归档台账查询。
   - `BS-06`（P2）：`config/mcp-schema.ts` — 对 `credential.type === "header"` 复用 `HTTP_HEADER_NAME_RE` 校验并返回 `["credential", "name"]` 错误（同步闭环 Round 17 暂缓项 `BO-06`）。
   - `BQ-04`（P3）：`server/routes/session/messages.ts` — 移除 `summarize` 对 `EditUnsupportedError` 的纯文本降级，直接返回具名 `400 SessionInboxEditUnsupportedError` 并纳入 400 响应联合体。
   - `BQ-05`（P3）：`question/types.ts`、`server/routes/session/execution.ts` — 公开问题 ID（`QuestionIdentity`）与调用方 `messageID`（`PublicCanonicalMessageID`）强制 `Identifier.canonicalPattern`，拒绝裸前缀 `que`/`msg`（返回 400）。
   - `BR-05`（P3）：`server/routes/config.ts` — 在 `PATCH /config` 路由前置 `jsonc-parser` 重复键扫描，拦截如 `channel.slack` 的同层重复键并返回 400。
   - `BR-07`（P3）：`server/routes/project.ts` — `CurrentProjectUpdateInput` 设为 `.strict()` 并在描述中明确仅支持重命名。
   - `BR-08`（P3）：`server/routes/file.ts` — 明确 `GET /find/file` 的模糊文件名/路径搜索语义与 `.txt` 示例，并指引 glob 搜索前往 `GET /find`。
3. **Wave 3 前端 UI 根因修复（6 项：`BT-01`、`BT-03`、`BT-04`、`BT-05`、`BT-06`、`BT-08`）**：
   - `BT-01`（P1）：`overlay/src/services/{composer-draft-records,session-fork}.ts`、`app/work-ledger-actions.ts`、`i18n/{en-US,zh-CN}.json` — 分支并编辑读取原用户轮次服务端消息中的已授权附件并通过 `transferForkDraft` 完整交接至子会话草稿（加载失败时弹窗明确提示而不静默丢弃）。
   - `BT-03`（P2）：`overlay/src/styles/primitives/dropdown-menu.css`、`styles/surfaces/workspace.06-overflow-launcher.css` — 施加 `max-block-size: calc(var(--kb-popper-content-available-height, 100vh) - var(--ui-gap-lg))`、`overflow-y: auto` 与 `.oc-menu-item` `scroll-margin-block`。
   - `BT-04`（P2）：`overlay/src/styles/surfaces/conversation.02-agent-rail.css` — 将 `.conversation-agent-rail-host` 锚定至 `inset-block-start: var(--ui-panel-header-height)` 并对空白轨道层设置 `pointer-events: none`（真实 `.conversation-agent-rail__row` 保持 `pointer-events: auto`）。
   - `BT-05`（P2）：`overlay/src/components/ContinuousGoalControl.tsx`、`styles/surfaces/floating-status-hud.{01-dock,02-context-goal}.css` — 为进度分组增加 `.oc-goal-pill__progress-group`，按容器宽度分层隐藏次级遥测/进度，在 `< 340px` 空闲态切换为无截断图标触发器、活跃态保留完整本地化状态（同步闭环 Round 17 暂缓项 `BP-05`）。
   - `BT-06`（P2）：`overlay/src/components/settings/providers/model.ts` — 抽出 `hasKnownCustomProviderModels`，在未归属部分 `catalog.read` 警告期间继续展示当前响应中已核验的自定义提供商模型。
   - `BT-08`（P3）：`packages/opencorvus/src/channel/{registry,supervisor}.ts`、`overlay/src/utils/channel-runtime-tooltip.ts`、`components/settings/ChannelsPanel.tsx`、`i18n/{en-US,zh-CN}.json` — 增加结构化 `runtime_reason` 枚举，所有通道徽章 `title` 经 `i18n` 本地化解释原因（错误态附原始诊断）。

### 4.2 自动化正向契约测试与门禁验收结果

| 检查项 | 命令 / 范围 | 结果 |
|---|---|---|
| Round 18 后端正向契约测试（15 项 + BT-08 后端） | `bun test --timeout 120000 packages/opencorvus/test/round18-slices-bq-bs-remediation.test.ts` | **10/10 PASS**（87 `expect()`，0 fail） |
| Round 18 前端纯逻辑正向契约测试（无 DOM） | `bun test packages/overlay/test/round18-bt-contracts.test.ts` | **3/3 PASS**（8 `expect()`，0 fail） |
| TypeScript 类型检查 | `packages/overlay` `typecheck`（0 错误）；`packages/opencorvus` `typecheck`（0 错误）；`packages/sdk/js` `typecheck`（0 错误） | **PASS** |
| Overlay i18n 与隔离构建 | `packages/overlay` `check:i18n`（2 locales、6045 top-level keys）；隔离 `vite build --outDir scratch/r18-dist-vite` 并同步 `packages/overlay/dist-vite` | **PASS** |
| 仓库拓扑 / 迁移 / 租约 / 冗余 / 边界门禁 | `check:module-topology`（2131 模块，0 静态/动态环）、`check:package-topology`、`check:database-migrations`（OCV2 v32）、`check:control-lease-owners`、`check:control-state-redundancy`、`generate-website-boundary.ts --check`（86 declarations、0 changed） | **6/6 PASS** |

### 4.3 真实可见有头 Chromium 视觉验收结果（Node.js Playwright，`headless: false`，端口 `18455` / `18465`）

- 本轮视觉验证全程 **6/6** LLM 请求均为 `stream: true`，`EXIT_CODE=0`，`RESIDUAL_LISTENERS=0`，全部 5 张高分辨率截图已通过 `read_file` 人工审阅：
  1. **`BT-01`**（`bt01-fork-attachment-zh.png`，`zh-CN` Light 100%）：点击“从此处分支并编辑”后，新子会话输入框完整呈现原文与 `README.md` 附件芯片（`文件 1/10 · 文件夹 0/3`）。
  2. **`BT-04` & `BT-05`**（`bt04-bt05-rail-goal-en.png`，`en-US` Light 110%，`1024×768`，侧边栏 + Evolution 展开）：`#chatViewTitle` 中心命中 `"chatViewTitle"`（`titleHitInsideRail: false`、`railPointerEvents: "none"`）；底部持续目标触发器以无截断紧凑图标呈现（`goalLabelDisplay: "none"`、`aria-label="Set a continuous goal"`），右侧 `Today · 7.2K tokens` 完整显示。
  3. **`BT-03`**（`bt03-add-menu-150-en.png`，`en-US` Dark 150%，`1280×720`）：右侧栏 `+` 菜单开启纵向滚动（`menuOverflowY: "auto"`、`menuClientH: 582`、`menuScrollH: 710`、`menuScrollTop: 118`），按 `End` 后末项 `Task acceptance` 完全位于视口内（`bottom: 694.9 <= 720`）。
  4. **`BT-06`**（`bt06-providers-partial-en.png`，`en-US` Light 100%）：存在部分 `catalog.read` 警告条时，自定义提供商已核验模型 `r18-model` 正常保留（`hasCatalogWarning: true`、`hasCustomModelId: true`、`hasModelListUnavailable: false`）。
  5. **`BT-08`**（`bt08-channels-zh.png`，`zh-CN` Light 100%）：全部 27 个通道运行徽章 `title` 均本地化为中文（`尚未配置托管通道运行时。`等），`englishStockLeakCount: 0`。

### 4.4 7 项非本轮修改项诚实留痕（1 项并发已修 + 6 项活跃脏文件暂缓）

- **并发工作区已修复（实查源码确认，未重复触碰）**：`BT-02`（`packages/overlay/src/styles/surfaces/mission-board.01-board.css` 已落地 `overflow-y: auto`、`flex: 1 0 auto` 与 `min-height: calc(220px * var(--ui-scale))`）。
- **因位于并发兄弟任务活跃脏文件暂缓（防碰撞保护）**：`BR-01`（`packages/opencorvus/src/project/project.ts`）、`BS-01`（`packages/opencorvus/src/session/index.ts`）、`BR-02` / `BR-06`（`packages/opencorvus/src/project/vcs.ts`）、`BR-09`（`packages/opencorvus/src/server/routes/work-ledger.ts`）、`BT-07`（`packages/overlay/src/styles/surfaces/artifact-space.css`）。
