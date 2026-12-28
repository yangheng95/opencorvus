# OpenCorvus Harness 深度实机审计（Gateway Page-Truncated Stats / Mission Closure Cursor / Superseded Continuous Goal Replay / Strict Task Event & Search Queries / File Write EntryIdentity / Windows Case-Only Rename Spelling / PTY Confirmed Geometry / OCV2 v34 Durable Unmeasured Attempt Accounting / Crash-Safe Reasoning Draft Checkpointing / Mission Stopped Task Turn Artifacts / Worktree Fork Deletion Disclosure / Memory Rollout Missing-Model Non-Looping / Quick Open Workspace Activation / Preview Find-Copy Alignment / Mission Card Distinguishing Suffix & Match Excerpt / Diagram Fit View Origin / Global Message Search & Unified Shortcuts / Top-Layer Popover Menu Boundary / Chart Unified Download Formats / Flat Ledger Narrow Project Legibility / Release Notes Match Excerpt，Slices BY–BZ + BY-2）源码优化与实机复验方案

> **记录日期**：2026-12-28  
> **审计模式**：三路并行只读 Astra（`gpt-6.3-astra`，`xhigh`）独立环境实机审计（Slice BY 控制面 + Slice BY-2 真实 `deepseek/deepseek-v4-flash` 流式执行与强杀恢复 + Slice BZ Windows Node.js Playwright 有头可见 Chromium `headless: false` 双语/明暗/缩放全界面实测）  
> **状态**：已完成 22/22 项全部根治修复、全门禁验证、OCV2 `v33 → v34` 保留数据升级实测及 11 组可见 Chromium 高分辨率视觉复核

---

## 一、Recall（原始需求、验收指标、硬约束与只读审计基线）

### 1. 用户原始请求

> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 硬约束与验收口径（依据 `AGENTS.md`）

1. **单一事实来源与根因修复**：禁止 fallback（后备路径）、旧协议兼容层、双读写、影子状态、平行配置、硬编码旁路或显式 `any`/TS（TypeScript）抑制；所有问题必须从权威定义、状态转换或共享布局机制根治。
2. **版本化数据迁移**：`BY2-01` 涉及持久化计费/中断尝试审计，新增 OpenCorvus V2（OCV2）`v34` 版本化自动迁移（`provider_unmeasured_attempt` 无内容表），严禁改写 `v1`–`v33` 历史迁移，必须保留既有用户数据并通过 `bun run check:database-migrations` 验收。
3. **测试规范**：
   - 非 UI（User Interface，用户界面）后端与纯算法工具改动必须具备聚焦正向契约测试；禁止任何以“不发生/不调用/不存在/不包含”为核心断言的负向测试。
   - 严禁新增、修改或运行任何 UI 自动化测试（DOM/组件渲染测试、快照、Playwright test、截图基线或像素对比）。
4. **可见 GUI 实机视觉复核**：
   - 所有 UI 改动（`BZ-01`–`BZ-09`）必须在 Windows 上以 Node.js 启动 Playwright 有头可见 Chromium（`headless: false`）直连独立隔离开发服务 `http://127.0.0.1:18577/ui`（禁止单独启动 Vite），采集全视口 PNG 截图并逐张高分辨率人工视觉检查。
5. **共享工作区并发安全**：
   - 仅修改确认 `[CLEAN]` 的本任务文件，保留所有并行任务改动；提交精确路径或精确 hunk（差异块），严禁 `git reset`、`git clean`、`git rebase`、`--force` 或 `--no-verify`；凭据内容严禁进入日志、spec 或提交。
   - OpenAPI（开放接口规范）、JavaScript SDK（Software Development Kit，软件开发工具包）与双语 API 文档必须从干净已提交 `HEAD` 快照重新生成并校验 `api:routes-check` 与 `docs:check`。

### 3. 本轮三路只读 Astra 实机审计回执与零碰撞校验

- **Slice BY（后端控制面，端口 `18571`–`18572`）**：337 次 HTTP（Hypertext Transfer Protocol，超文本传输协议）请求、16 条 SSE（Server-Sent Events，服务端推送事件）流、60 次 SQLite 核查、2 次冷重启，确认 **8 项缺陷（`BY-01`–`BY-08`：3 Medium, 5 Low）**，`REPO_WRITES=0`，`CITED_DIRTY=0`。
- **Slice BY-2（真实 `deepseek/deepseek-v4-flash` 流式执行、强杀恢复与用量归因，端口 `18573`–`18574`）**：65 条真实 `deepseek/deepseek-v4-flash` 用量收据（1,795,270 tokens，65/65 `project_id` 完整归因）、136 次 HTTP 探针、2,719 帧 SSE 事件、380 次 SQLite 核查、2 次进程强杀冷重启，确认 **5 项缺陷（`BY2-01`–`BY2-05`：3 Medium, 2 Low）**，`REPO_WRITES=0`，`CITED_DIRTY=0`，零 `auth.json` 落盘。
- **Slice BZ（有头可见 Chromium `headless: false` 全界面审计，端口 `18575`–`18576`）**：Windows Node.js 25.7.0 + Chromium 159.0.8154.6 实测 16 组 `1280×720`/`1440×900` × `zh-CN`/`en-US` × Light/Dark × `100%`/`110%` 组合与 3 轮真实 DeepSeek 对话（产出 `diagram@1`/`chart@1`/`table@1`/`document@1`/`code@1` 5 类交互产物），52 张全视口 PNG 截图（主控 agent 已逐张高分辨率人工目视复核全部 15 张缺陷代表图），0 `pageerror`，确认 **9 项缺陷（`BZ-01`–`BZ-09`：5 P2, 4 P3）**，`REPO_WRITES=0`，`CITED_DIRTY=0`。
- **全量碰撞校验**：22 项缺陷涉及的 64 个源码文件经 `git status --short -- <64 files>` 实时核验：**`TOTAL_CITED=64 DIRTY_MATCHES=0`（100% `[CLEAN]`，全部纳入本轮直接根治，无延期项）**。

---

## 二、横向共享机制审计（按 `AGENTS.md` 第一节第 4 条执行）

在进入任何源码修改前，针对本轮暴露的调度、游标收敛、持久事件账本、流式中断恢复、查询契约及顶层浮层定位等共享机制，已完成全仓横向审计：

1. **耐用生命周期事件与游标/产物投影（`BY-02` + `BY2-03`）**：
   - **共性根因**：`readTaskActivity` 已把 `protocol_event` 中的终态生命周期边界折入 Task 活动游标，但同源的 `readMissionDurableActivity`（`packages/opencorvus/src/engine/durable-activity.ts`）漏读了 Mission 自身的 `mission.execution.closing` / `mission.execution.closed` 耐用事件；同理，`projectMissionTurnArtifacts`（`packages/opencorvus/src/conversation/turn-artifacts.ts`）仅从产生后续 `scheduler.message` 唤醒与可见助手回复的路径投影子 Task 产物，漏掉了在 `mission_closed` 前已完成工作区修改并经 `task.stop.settled` / `task.settled` 耐用结算但不再唤醒 Mission 的子 Task。
   - **横向收敛**：在 `readMissionDurableActivity` 中统一折入 Mission `protocol_event` 闭环游标与时间戳；在 `projectMissionTurnArtifacts` 中补充投影所有未通过后续唤醒附着的耐用 `task.settled`/`task.stop.settled` Mission 子 Task 结算，在不重开或唤醒已关闭 Mission 的前提下保持账本与产物入口一致。
2. **流式部分草稿持久化与强杀恢复（`BY2-02`）**：
   - **共性根因**：`session/processor-stream-parts.ts` 与 `processor-stream-chunks.ts` 的周期性 SQLite 草稿刷盘队列 `dirtyDrafts` 仅追踪 `Message.TextPart`，遗漏了同为流式增量产出的 `Message.ReasoningPart`，导致强杀后文本前缀保留而推理前缀 100% 丢失。
   - **横向收敛**：将 `dirtyDrafts` 统一扩展为 `Set<Message.TextPart | Message.ReasoningPart>`，在 `reasoning-delta` 纳入 `draftPublisher.schedule(run.signal)` 并在 `reasoning-end` 前 `dirtyDrafts.delete` + `draftPublisher.join()`，与 `text` 共享唯一草稿检查点状态机。
3. **物理会话删除后的无内容用量与中断审计保留（`BY2-01` + `BY2-04`）**：
   - **共性根因**：`provider_usage_event`（v33 已补 `project_id`）脱离 `session` 外键级联以保留历史计量，但 `UsageStats` 的 `unmeasuredInterruptedAttempts` 仍直接查询级联删除的 `provider_activity_outcome`，造成删除会话后已计量 token 保留而中断尝试计数骤降的账本分裂；同时物理删除 worktree fork 会话时未向调用方披露受项目沙箱所有权保护的留存 Git worktree。
   - **横向收敛**：通过 OCV2 `v34` 引入独立无内容表 `provider_unmeasured_attempt`（无 `ON DELETE CASCADE`，迁移回填历史 `aborted`/`failed` 记录，由 `recordProviderActivityEvent` 同事务双写，`UsageStats` 统一改读该表）；并在 `SessionDeleteResult` 物理删除回执中精确披露 `retainedWorktrees`（`owner: "project_sandbox"`），绝不越权删除用户沙箱工作树。
4. **控制面查询参数严格校验与分页总量解耦（`BY-01` + `BY-04` + `BY-07`）**：
   - **共性根因**：多处查询 Schema 未启用 `.strict()` 导致未知参数（`?cursor=`、`?search=`、`?query=`）静默丢弃并退回默认全量/从头结果；`GET /gateway/stats?limit=1` 将分页切片后的列表直接复用为聚合总量输入。
   - **横向收敛**：为 `EngineStore` 增加不带 `limit` 的精确总量/状态聚合读取，使 `board.summary`、`tasks.total` 与 `tasks.status` 始终反映完整符合条件的项目集合；将 `ConversationEventPageQuery`、`ExpertSquadCatalogSearchQuerySchema` 与 `ArtifactSpaceListQuerySchema` 统一改为 `.strict()`（合法保留可选 `directory`），非法筛选键一律返回 `400`。
5. **文件系统规范身份与大小写拼写一致性（`BY-05` + `BY-06`）**：
   - **共性根因**：`PATCH /file/content` 原子替换临时文件改变了底层 inode/file-index，但响应 `File.Content` 未返回新 `entryIdentity`；Windows 仅大小写重命名后 `nodeForPath` 与 `openDownload` 回显调用方传入拼写而非磁盘真实拼写。
   - **横向收敛**：在 `File.Content` 补齐 `entryIdentity` 并由 `File.write`/`readResolvedContent` 统一写入 `entryStamp`；在 `file/paths.ts` 与 `file/read.ts` 使用 `fs.promises.realpath.native`（符号链接保留自身条目真实大小写）解析规范磁盘拼写，覆盖 `POST /file/stat` 与 `GET /file/download`。
6. **顶层 Popover 浮层定位边界与全屏工作区激活（`BZ-01` + `BZ-06`）**：
   - **共性根因**：`@kobalte/core` 既有 `PopperRoot.getClippingRect` 补丁仅识别 `document.fullscreenElement`，漏掉了 CSS Top Layer 的 `:popover-open` 容器（如展开态交互产物/文件预览模态层），导致 Floating UI 误以背后被遮挡的 DOM 祖先 `#conversationWorkspace` 裁剪菜单位置；全页设置面（`ConfigDialogHost`）并非 `.dialog` 模态层，导致 `Ctrl+P` 打开 Quick Open 后未先关闭设置面即向 `inert` 主工作区下发打开文件请求。
   - **横向收敛**：更新 `patches/@kobalte%2Fcore@0.13.11.patch` 使 `getClippingRect` 优先识别祖先 `:popover-open` 顶层容器作为唯一裁剪边界（覆盖所有展开态下拉菜单、选择器与浮层）；在 `quick-open-controller.ts` 中统一通过 `activateWorkspaceAndOpenFile` 先关闭设置页并确认主工作区解除 `inert` 后再打开目标文件、定位行号与移交焦点。

---

## 三、22 项缺陷全量根因与源码改造矩阵

### A. 后端控制面 — Slice BY（8 项）

| 编号 | 级别 / 类型 | 实机现象 | 精确根因文件 | 单一事实来源根治方案 |
| :--- | :--- | :--- | :--- | :--- |
| `BY-01` | Medium · 矛盾感 | `GET /gateway/stats?limit=1` 将 `tasks.total`、`tasks.status` 与 `tasks.summary.total_tasks` 误截断为 `1` | `engine/store.ts`、`task-api/queries.ts`、`server/routes/gateway.ts` | 新增 `EngineStore.summarizeGlobalTasks` 计算全量符合条件的项目 Task 计数与各状态分布；`listGlobalTaskBoard` 与 `GET /gateway/stats` 从全量聚合生成 `total`/`status`/`summary`，`limit` 仅作用于分页列表 `tasks`/`recent`。 |
| `BY-02` | Medium · 矛盾感 | `GET /mission/:missionID/activity-cursor` 在 `mission.execution.closed` 耐用提交后仍停留在创建时刻 | `engine/durable-activity.ts` | 在 `readMissionDurableActivity` 中查询 `protocol_event` 的最新 `mission.execution.closing`/`mission.execution.closed` 记录，将其 `time_created`、`seq`、`type` 折入 Mission 活动时间戳与游标摘要。 |
| `BY-03` | Medium · 矛盾感 | 新目标 B 已接替已完成目标 A 后，重放旧 `requestID` 的 `POST/PATCH /continuous-goal/...` 仍返回 `200` 与过期目标 A | `continuous-goal/projection.ts` | 在 `replayedDecision` 验证输入一致后，对照当前最新目标 `project(db, owner)?.goal`：若已被更新目标取代（`current.id !== targetGoalID`），返回 `409 ContinuousGoalError("revision_conflict")`；当前目标未变更时保持 `200` 幂等重放。 |
| `BY-04` | Low · 破碎感 | `GET /task/:taskID/conversation/events?cursor=9` 静默忽略 `cursor` 并从序列 1 重播 | `server/routes/task-history.ts` | 将 `ConversationEventPageQuery` 升级为 `.strict()`（显式包含可选 `directory`），非法参数键（如 `cursor`）返回 `400`。 |
| `BY-05` | Low · 历史债 | `PATCH /file/content` 原子替换文件后未返回新 `entryIdentity`，连续受保护保存 `409` | `file/contracts.ts`、`file/index.ts`、`file/read.ts` | 为 `File.Content` 增加可选 `entryIdentity` 字段，在 `File.write` 与 `readResolvedContent` 中统一通过 `lstat(..., { bigint: true })` + `entryStamp` 返回最新实体身份。 |
| `BY-06` | Low · 矛盾感 | Windows 仅大小写重命名后，`POST /file/stat` 与 `GET /file/download` 回显旧大小写拼写 | `file/paths.ts`、`file/read.ts` | 在 `file/paths.ts` 实现规范磁盘拼写解析（非符号链接采用 `realpath.native`，符号链接解析父目录 + 精确目录项名），统一接入 `nodeForPath` 与 `openDownload`。 |
| `BY-07` | Low · 破碎感 | `GET /expert-squad/search?search=...` 与 `GET /space/artifacts?query=...` 静默丢弃误拼参数并返回全量结果 | `expert-squad/catalog.ts`、`server/routes/space.ts` | 将 `ExpertSquadCatalogSearchQuerySchema`（补充可选 `directory`）与 `ArtifactSpaceListQuerySchema` 升级为 `.strict()`，误拼筛选键直接返回 `400`。 |
| `BY-08` | Low · 历史债 | `POST /pty`、`PUT /pty/:id` 与 `GET /pty/:id` 的 `Pty.Info` 缺少已确认终端尺寸 `size: { rows, cols }` | `pty/index.ts` | 为 `Pty.Info` 增加 `size: Size.optional()`，在 `toInfo` 中由 `PtyHost.Info` 已追踪的 `{ rows, cols }` 统一映射输出（含创建、更新、查询、列表与事件）。 |

### B. 真实 DeepSeek 执行、强杀恢复与用量账本 — Slice BY-2（5 项）

| 编号 | 级别 / 类型 | 实机现象 | 精确根因文件 | 单一事实来源根治方案 |
| :--- | :--- | :--- | :--- | :--- |
| `BY2-01` | Medium · 矛盾感 | 物理删除会话级联清空 `provider_activity_outcome`，导致 `GET /global/usage` 的 `unmeasuredInterruptedAttempts` 归零而 `provider_usage_event` 保留 | `storage/migrations/provider-unmeasured-attempt-v34.ts`、`storage/migrations/index.ts`、`storage/ddl.ts`、`storage/schema.ts`、`usage/usage.sql.ts`、`session/provider-activity-facts.ts`、`usage/index.ts` | 新增 OCV2 `v34` 版本化迁移创建无内容独立表 `provider_unmeasured_attempt`（无级联外键）并回填既有 `aborted`/`failed` 终态；`recordProviderActivityEvent` 同事务落盘；`UsageStats` 统一改读该表。 |
| `BY2-02` | Medium · 破碎感 | 流式推理期间强杀 Bun 导致已推送 4,964 字的开放 `reasoning` part 在 SQLite 中丢失为 0 字 | `session/processor-stream-parts.ts`、`session/processor-stream-chunks.ts` | 将 `dirtyDrafts` 扩展为 `Set<Message.TextPart | Message.ReasoningPart>`，在 `reasoning-delta` 调度 `draftPublisher.schedule(run.signal)`，并在 `reasoning-end` 结算前清除脏标记并 `await draftPublisher.join()`。 |
| `BY2-03` | Medium · 破碎感 | Mission 在无后续模型唤醒下关闭后，`GET /session/:id/turn-artifacts` 漏报已改写工作区文件并经 `task.stop.settled` 结算的子 Task | `conversation/turn-artifacts.ts` | 在 `projectMissionTurnArtifacts` 中补充查询归属本 Mission 且未附着于后续唤醒轮次的耐用 `task.settled`/`task.stop.settled` 事件，关联到对应派发助手消息并计算 `catalogAvailable`，不重开或唤醒 Mission。 |
| `BY2-04` | Low · 破碎感 | 物理删除 worktree fork 会话返回 `physically_deleted` 且 `residue: []`，未披露其 Git worktree 仍由项目沙箱保留 | `task-api/contracts.ts`、`task-api/retention.ts`、`task-api/retention-operations.ts` | 在 `SessionDeleteResult` 物理删除变体中增加可选 `retainedWorktrees: Array<{ directory: string; owner: "project_sandbox" }>`，删除前识别并披露属于项目 `sandboxes` 的留存目录。 |
| `BY2-05` | Low · 历史债 | 未配置默认模型时（用户仅按轮次传模型），记忆整理对 `MissingModelConfigError` 每 5 分钟无限重试 | `memory/rollout-summary.ts`、`memory/rollout-summary-facts.ts` | 显式捕获 `MissingModelConfigError`，记录明确配置缺失原因、设置 `retry_after = null` 并推进 `source_updated_at = candidate.latestActivityAt` 停止空转；在进入下一轮提取发现配置已有可用默认模型时自动解锁因 `MissingModelConfigError` 阻塞的历史行重新提取。 |

### C. 有头可见 Chromium 全界面工作台 — Slice BZ（9 项）

| 编号 | 级别 / 类型 | 实机现象 | 精确根因文件 | 单一事实来源根治方案 |
| :--- | :--- | :--- | :--- | :--- |
| `BZ-01` | P2 · 矛盾感 | 设置页打开时按 `Ctrl+P` 输入 `lnch:163` 回车，设置页留在前方、焦点落回 `body` 且丢失 L163 | `packages/overlay/src/components/quick-open-controller.ts` | 封装单一文件跳转操作：若 `dialogStore.config.open` 为真，先 `await closeConfigDialog()` 激活主工作区并确认关闭成功，再打开目标文件/行号并移交编辑器焦点；激活失败时保持 picker 打开并展示错误，不吞掉目标。 |
| `BZ-02` | P2 · 矛盾感 | Markdown 预览 `Ctrl+F` 命中 `Phase 11`（L163）时，顶部面包屑仍显示 `Phase 10` 且行号徽章复制 `Launch.md:L147` | `packages/overlay/src/utils/markdown-preview-anchor.ts`、`MarkdownPreviewFind.tsx`、`FileEditorPane.tsx`、`FileEditorPane.draft-actions.ts` | 新增纯函数按“显式选区 → 当前 Preview Find 命中所在/最近前导标题 → 滚动锚点”唯一优先级解析活跃行与标题；`MarkdownPreviewFind` 透传 `onActiveMatchChange`（关闭时清空），驱动面包屑、徽章与剪贴板同源一致。 |
| `BZ-03` | P2 · 破碎感 | `1280×720` `110%` 看板下同前缀双草稿标题均在城市名之前截断，且搜 `GZ-26` 时匹配 ID 被两行截断隐藏 | `packages/overlay/src/components/mission-card-summary.ts`、`mission-card.tsx`、`mission-board-lanes.tsx`（调用处）、`mission-board.01-board.css` | 新增纯算法生成匹配居中摘录（确保 `…台账编号 GZ-26` 处于两行内可见）及同列长公共前缀中段省略标题（保留 `— Shanghai` / `— Guangzhou` 区分后缀）；聚焦/命中搜索卡片释放标题两行截断。 |
| `BZ-04` | P2 · 矛盾感 | 图表（Diagram）切到`原始大小`再切回`适合窗口`后仍横向溢出并停留在 `scrollLeft=63`，裁掉首节点`订舱` | `packages/overlay/src/components/interactive-artifact/diagram-layout.ts`、`DiagramArtifact.tsx` | 抽离纯布局函数使 Fit 模式始终完整适配 `viewBox`（`explicit: false`），且切换回 Fit 视图时在下一帧重置 `scrollTo({ left: 0, top: 0 })`，彻底消除残留横向偏移与裁切。 |
| `BZ-05` | P2 · 历史债 | `Ctrl+G`/`Ctrl+K` 全局搜索漏搜对话消息正文（`bilingual` 为空），且关于页快捷键清单遗漏 `Ctrl+G` | `packages/opencorvus/src/work-ledger/candidate-query.ts`、`packages/overlay/src/components/ConfigPanels.tsx` | 在后端 `topRowCandidates` 为 `chat`/`mission`/`task` 补充对持久化可见对话文本 `PartTable` 的 `GLOB` 匹配（排除系统/控制上下文）；在 `ConfigPanels.tsx` 复用 `file-shortcuts.ts` 的 `SEARCH_SHORTCUT`/`MACOS_SEARCH_SHORTCUT` 展示搜索快捷键。 |
| `BZ-06` | P3 · 破碎感 | 右侧 Explorer 开启时，展开态交互产物弹窗的`下载`菜单向左偏移约 200px 脱离按钮 | `patches/@kobalte%2Fcore@0.13.11.patch` | 扩展 Kobalte `PopperRoot.getClippingRect` 补丁，优先使用祖先 `:popover-open` 顶层容器作为 Floating UI `boundary`，防止被底层遮挡的 `#conversationWorkspace` 裁剪。 |
| `BZ-07` | P3 · 历史债 | Chart 顶栏`下载`静默直接下载 `.vl.json`，PNG/SVG 导出藏在独立的 Vega `...` 菜单中 | `packages/overlay/src/components/interactive-artifact/inline-vega-view.ts`、`ChartArtifact.tsx`、`services/artifact-export.ts`、`services/file-download.ts` | 扩展 `ArtifactExport` 支持异步二进制导出（`blob: () => Promise<Blob>`），通过 `createInlineVegaView` 暴露当前 Vega `View`，在 `ChartArtifact` 中为 `ArtifactFrame` 提供统一 `PNG` + `SVG` + `Vega-Lite JSON` 导出菜单并关闭重复的 Vega 内置导出菜单。 |
| `BZ-08` | P3 · 破碎感 | 单一列表（Flat Ledger）窄至 220px 最小侧栏宽度时，`repo-one`/`repo-two` 徽章均压缩为不可区分的 `re…`/`rep…` | `packages/overlay/src/components/work-ledger/rows.tsx`、`styles/surfaces/sidebar.rows.css`、`styles/surfaces/work-ledger.css` | 在 `@container work-ledger-list (width < 20em)` 窄宽度或单一列表双行模式下，将项目徽章自然换至标题下方独立副行并取消零宽度压缩，使会话标题与完整项目名在 220px 下均 100% 清晰可读。 |
| `BZ-09` | P3 · 破碎感 | 设置 → 更新日志 → 全部版本搜索 `Quick Open` 时，`v0.3.12` 两行预览在 `Quick Open` 之前即截断 | `packages/overlay/src/utils/release-notes-search.ts`、`components/settings/ReleaseNotesPanel.tsx`、`styles/surfaces/settings.07-about.css` | 在 `release-notes-search.ts` 增加以命中词为中心的摘录切分与高亮段纯算法，在 `ReleaseNotesPanel.tsx` 渲染带 `<mark>` 的居中摘录，并在点击进入版本详情时自动滚动显露对应命中段落。 |

---

## 四、验证与交付计划

1. **后端正向契约测试与数据库迁移门禁**：
   - 新增 `packages/opencorvus/test/harness-slices-by-bz-backend-remediation.test.ts`，覆盖 `BY-01`–`BY-08`、`BY2-01`–`BY2-05` 及 `BZ-05` 后端消息搜索。
   - 运行 `bun run --cwd packages/opencorvus typecheck`、`bun run --cwd packages/opencorvus test test/harness-slices-by-bz-backend-remediation.test.ts`、`bun run --cwd packages/opencorvus test test/usage/usage-stats.test.ts`、`bun run check:database-migrations`（验证 OCV2 `v34`）、`bun run --cwd packages/opencorvus check:module-topology`。
2. **Overlay 纯逻辑正向单元测试、i18n 与类型检查**：
   - 新增纯 `.ts` 单测 `packages/overlay/test/harness-slices-by-bz-ui-contracts.test.ts`（0 JSX/DOM/Playwright 断言），覆盖 `BZ-02`、`BZ-03`、`BZ-04`、`BZ-07`、`BZ-09` 及相关纯算法。
   - 运行 `bun run --cwd packages/overlay test:unit test/harness-slices-by-bz-ui-contracts.test.ts`、`bun run --cwd packages/overlay check:i18n`、`bun run --cwd packages/overlay typecheck`。
3. **干净 `HEAD` 快照 OpenAPI / SDK / 双语文档同步与 `dist-vite` 构建**：
   - 从已提交 `HEAD` 归档干净快照（含 `patches` 与 `CHANGELOG.md`），运行 `bun install --frozen-lockfile --ignore-scripts`（同步验证 Kobalte 补丁零模糊应用）、`bun run --cwd packages/sdk/js build`、`bun run docs:api`、`bun run api:routes-check`、`bun run docs:check` 及 `packages/overlay` 生产构建，将更新产物精准同步回主工作树并提交。
4. **独立实机 HTTP + OCV2 `v33 → v34` 升级 + 有头可见 Chromium（`headless: false`）双语视觉验收**：
   - 复制 Slice BZ 真实数据目录（`user_version=33`，零 `auth.json`）至隔离复验目录，启动独立隔离后端（端口 `18577`），实测 OCV2 `v33 → v34` 保留数据升级成功（`user_version=34`），逐项实测 `BY-01`–`BY-08`、`BY2-01`–`BY2-05` 与 `BZ-05`；随后通过 Windows Node.js Playwright 启动有头可见 Chromium（`headless: false`，0 `pageerror`）逐项复验 `BZ-01`–`BZ-09` 并人工高分辨率检查每一张复验截图。
5. **回填交付台账、清理临时产物、合并远端并通过完整 `.husky/pre-push` 推送**。

---

## 五、交付台账（Delivery Ledger）

### 1. 本轮精确提交记录（按时间顺序）

| 提交哈希 | 范围与内容 |
| :--- | :--- |
| `bdceddffe` | `docs(specs): record Recall and 22-item remediation plan for Slices BY, BY-2, and BZ` — 落盘 Recall、横向共享机制审计、22 项改造矩阵并更新 `specs/README.md` 与 `specs/records/2026-12/README.md` |
| `ee52f78df` | `fix(opencorvus): resolve Slices BY and BY-2 backend control-plane, OCV2 v34 accounting, stream recovery, and message search defects` — 落地全部 13 项后端修复（含 OCV2 `v34` `provider_unmeasured_attempt` 迁移）、`BZ-05` 后端消息检索及 12 项聚焦正向契约测试（30 文件） |
| `087b487df` | `fix(overlay): resolve all 9 Slice BZ workbench, preview find, top-layer menu, chart export, and search UX defects` — 落地全部 9 项 Overlay UI/UX 修复、Kobalte `:popover-open` 顶层裁剪边界补丁（`patches/@kobalte%2Fcore@0.13.11.patch`）及纯算法正向单元测试（24 文件；注：`file-download.ts` 与 `mission-board.01-board.css` 精确变更已并入同分支相邻提交 `102fb0229`） |
| `780bf700f` | `chore(sdk,web): sync OpenAPI schema, JS SDK, and bilingual API docs for Slices BY and BY-2` — 基于干净 `HEAD` 快照重新生成并同步 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/types.gen.ts`、`packages/sdk/js/src/gen/sdk.gen.ts` |
| `cfa856d77` | `fix(overlay): allow narrow flat-ledger rows with stacked project badges to expand vertically without clipping` — 高分辨率视觉复核中捕获 `BZ-08` 220px 单一列表双行徽章受 `.oc-button[data-size="sm"]` 固定高度垂直裁切，于 `work-ledger.css` 放开容器窄宽行高（1 文件） |
| `c8ebbfb70` | `fix(overlay): tighten mission board search excerpt window so late tokens stay visible within two lines` — 高分辨率视觉复核中捕获 `BZ-03` `1280×720 110%` 窄看板卡片内 76 字摘录导致末尾 `台账编号 GZ-26` 被两行截断，收紧 `missionCardMatchExcerpt` 窗口至 38 字且不向左回拉（2 文件） |

### 2. 自动化门禁与契约校验回执

- **后端类型检查**：`bun run --cwd packages/opencorvus typecheck` → **exit 0**
- **后端聚焦正向契约测试**：
  - `bun run --cwd packages/opencorvus test test/harness-slices-by-bz-backend-remediation.test.ts` → **12 pass / 0 fail / 48 expect() calls**
  - `bun run --cwd packages/opencorvus test test/usage/usage-stats.test.ts` → **30 pass / 0 fail / 238 expect() calls**
  - `bun run --cwd packages/opencorvus test test/round17-slices-bm-bp-remediation.test.ts` → **11 pass / 0 fail / 53 expect() calls**
- **数据库版本化迁移门禁**：`bun run check:database-migrations` → **`database-migrations check ok — OCV2 target version 34, 34 steps replayed with foreign keys checked, 118 Drizzle mappings, 282 indexes, 132 foreign keys`**
- **模块拓扑无环门禁**：`bun run --cwd packages/opencorvus check:module-topology` → **`module-topology ok (working-tree) — 2144 modules, 12566 static edges, static cycles 0`**
- **Overlay 纯算法单测 / i18n / 类型检查**：
  - `bun run --cwd packages/overlay test:unit test/harness-slices-by-bz-ui-contracts.test.ts test/vega-embed-policy.test.ts` → **6 pass / 0 fail**（更新 `BZ-03` 窗口后复跑 `harness-slices-by-bz-ui-contracts.test.ts`：**5 pass / 0 fail / 25 expect() calls**）
  - `bun run --cwd packages/overlay test:unit test/artifact-export-filenames.test.ts test/artifact-export.test.ts` → **75 pass / 0 fail**
  - `bun run --cwd packages/overlay check:i18n` → **ok（2 locales, 6052 top-level keys）**
  - `bun run --cwd packages/overlay typecheck` → **exit 0**
- **干净 `HEAD` 快照依赖补丁、OpenAPI / SDK / 双语文档与前端生产构建**：
  - `bun install --frozen-lockfile --ignore-scripts` → **exit 0**（1,701 packages，`patches/@kobalte%2Fcore@0.13.11.patch` 零模糊干净应用）
  - `bun run --cwd packages/sdk/js build` + `bun run docs:api` + `bun run api:routes-check`（73 files, 14 streams）+ `bun run docs:check`（483 ops, 29 groups）→ **全部 exit 0**
  - `bun run --cwd packages/overlay build` → **`vite v6.4.6` 生产构建成功 + `renderer public surface check passed (1 assignment, 1 declared global)`**

### 3. 隔离实机升级、HTTP 探针与有头可见 Chromium（`headless: false`）视觉复核回执

- **隔离环境与凭据安全**：以 `home-bz`（`PRE_USER_VERSION=33`，`PRE_SESSIONS=10`，`VERIFY_HOME_AUTH_FILES=0`）完整副本在独立端口 `127.0.0.1:18577` 启动干净 `HEAD` 快照服务；结束时 `PORT_18577_LISTENERS_AFTER=0`，全程 0 `pageerror`。
- **OCV2 `v33 → v34` 保留数据升级实测**：`PRE_USER_VERSION=33 PRE_SESSIONS=10` → **`POST_USER_VERSION=34 HAS_V34_TABLE=true SESSIONS_PRESERVED=10`**。
- **实时 HTTP 探针回执**：
  - `BY-01`：`GET /gateway/stats?limit=1` → `200`（`total` 与 `summary.total_tasks` 同源一致，另由后端单测实测多任务分页下 `limit=1` 仍保留全量聚合统计）
  - `BY-03`：创建会话 → 创建 Goal A (`200`) → 完成 Goal A (`200`) → 创建 Goal B (`200`) → 重放旧 `requestID`（Goal A）→ **`409 revision_conflict`**
  - `BY-04`：`GET /task/:id/conversation/events?cursor=9` → **`400`**
  - `BY-05` + `BY-06`：`GET /file/content` 返回 `entryIdentity` → 首次 `PATCH /file/content` (`200`) 返回更新后的 `entryIdentity` → 连续第二次受保护 `PATCH` 直接成功 (`200`)；Windows 仅大小写重命名后 `GET /file/download` 返回规范磁盘拼写 `attachment; filename*=UTF-8''caseverifylive.md`
  - `BY-07`：`GET /expert-squad/search?search=finance` → **`400`**（`?query=finance` → `200`）；`GET /space/artifacts?query=harbor` → **`400`**（`?search=harbor` → `200`）
  - `BY-08`：`POST /pty`（`profileID="pwsh"`, `size: { rows: 28, cols: 96 }`）→ `200` 返回 `size: { rows: 28, cols: 96 }`；`PUT /pty/:id` 调整为 `{ rows: 38, cols: 124 }` → `200` 与后续 `GET /pty/:id` 均精确返回 `{ rows: 38, cols: 124 }`
  - `BZ-05` 后端：`GET /work-ledger?search=bilingual` → `200`，精准命中 `chat:Harbor / 交接 · Runbook`
- **Windows Node.js Playwright 有头可见 Chromium（`headless: false`，11 组全视口 PNG 均经高分辨率人工逐张目视复核）**：
  1. `v01-bz01-quick-open-from-settings.png`（`1440×900` `en-US` Dark `100%`）：设置页自动关闭（`primaryActive="true"`, `primaryInert=false`），右侧打开 `Launch.md` 精准定位于 `L163 ## Phase 11 · 验收`，顶部面包屑 `h2 Phase 11 · 验收`、徽章 `L163`，焦点落入 CodeMirror 编辑器 `cm-content`。
  2. `v02-bz02-preview-find-copy.png`（`1280×720` `en-US` Dark `110%`）：Markdown 预览 `Ctrl+F` 搜索 `Phase 11` 高亮命中，面包屑同步更新为 `h2 Phase 11 · 验收`，徽章显示 `✓ L163` 且剪贴板实测为 `Launch.md:L163`。
  3. `v03a-bz03-board-siblings.png` & `v03b-bz03-board-gz26.png`（`1280×720` `en-US` Light `110%`）：`dispatch` 搜索下双草稿清晰展示 `Harbor dispatch rev… — Guangzhou` 与 `Harbor dispatch revi… — Shanghai`（`scrollH=35, clientH=35` 无截断）；搜索 `GZ-26` 后卡片摘要清晰展示 `…turnover. 台账编号 GZ-26`（完整落于两行内无截断）。
  4. `v04-bz04-diagram-fit.png`（`1280×720` `zh-CN` Dark `100%`，右侧资源管理器展开）：`跨境物流流程` 经`原始大小`切回`适合窗口`后 `scrollLeft=0`、`scrollWidth=532 === clientWidth=532`，6 个节点`订舱 → 装箱 → 报关 → 装船 → 清关 → 派送`完整居中无裁切。
  5. `v05a-bz05-global-search-bilingual.png` & `v05b-bz05-shortcuts-about.png`（`1280×720` `zh-CN`/`en-US` Light）：`Ctrl+G` 搜索 `bilingual` 直接命中 `Harbor / 交接 · Runbook`；设置 → 关于 → 快捷键清单清晰列出 `Search Ctrl+G`。
  6. `v06-bz06-expanded-menu-explorer.png`（`1280×720` `zh-CN` Dark `100%`，右侧资源管理器展开）：展开态 `:popover-open` 弹窗中点击`下载`菜单，右边缘与触发按钮零像素偏差对齐（`triggerRight=1053`, `menuRight=1053`, `deltaRight=0px`）。
  7. `v07-bz07-chart-download-menu.png`（`1440×900` `zh-CN` Dark `100%`）：Chart 卡片无重复 Vega `...` 菜单（`vegaActions=0`），顶栏`下载`菜单统一展示 `各港口 Units 对比.png`、`各港口 Units 对比.svg`、`各港口 Units 对比.vl.json`。
  8. `v08-bz08-flat-ledger-220px.png`（`1280×720` `zh-CN` Light `100%`）：单一列表侧栏拖至 `220px` 最小宽度时，`repo-one` / `repo-two` 项目徽章自然换至第二行，`truncated=false` 且 `verticallyClipped=false`（`badgeHeight=15`, `rowButtonHeight=36`），零水平/垂直裁切。
  9. `v09-bz09-release-notes-quick-open.png`（`1280×720` `en-US` Light `100%`）：更新日志搜索 `Quick Open` 时，`v0.3.12` 预览行居中展示并 `<mark>` 高亮 `…diff/VCS commit flows, Quick Open, LSP diagnostics…`。
