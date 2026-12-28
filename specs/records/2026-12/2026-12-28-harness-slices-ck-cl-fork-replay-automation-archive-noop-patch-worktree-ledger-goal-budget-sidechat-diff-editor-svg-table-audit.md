# OpenCorvus Harness 深度实机审计（Fork Replay Settled Selection / Automation Target Archive Disposition & OCV2 v36 Migration / Automation No-Op Revision Guard / Project Delete Dirty Worktree Guidance / Ledger CLI Dir Filter Help / Strict Pin Schema / OpenAPI Session Schema Parity / Continuous Goal Operator Budget Integrity / Side-Chat Inherited Prefix Immutability / Git Full-Version Diff Reader & Download / Split Dual-Editor Find Height / ViewBox-Only SVG Preview / Stacked Diff Spacer Removal / Adaptive Table Column Budgeting，Slices CK–CL + CK-2）源码优化与实机复验方案

> **日期**：2026-12-28  
> **审计基线**：`8211155897f9b4bcfa78fe52b9ce3c9387e92780` → `01bc4eadeb91b95259c7d40cd207864fd0aaa249`（OpenCorvus `v0.3.14`，Windows 11 + PowerShell 7 + Bun `1.4.3` + Node.js `25.7.0`）  
> **审计模式**：三路并行只读 Astra（`gpt-6.3-astra`，`xhigh`）实机隔离审计（Slice CK / Slice CK-2 / Slice CL，端口 `18671`–`18676`，复验保留端口 `18677`）  
> **审计证据目录**：`C:\Users\hengu\.gemini\antigravity\brain\5cae261b-62bc-4f19-9e3c-90b1487ff6f7\scratch\slices-ck-cl\`（`report-ck.md`、`report-ck2.md`、`report-cl.md`、88 张原始便携式网络图形〔Portable Network Graphics, PNG〕截图 `shots-cl/`、`downloads-cl/` 与全部 HTTP/CLI/SQLite/SSE 原始日志）

---

## 一、Recall（原始需求、硬约束与已核实事实）

### 1.1 用户原始要求

> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 1.2 硬约束清单（来自 `AGENTS.md`）

1. **单事实来源与根因修复**：禁止后备路径（fallback）、旧协议兼容层、双读写、影子状态、绕行补丁或显式 `any` / TypeScript（TS）抑制注释；修复必须落在单一权威实现上。
2. **版本化数据迁移**：自基线之后的 SQLite schema（结构）约束扩展与历史数据自愈必须通过版本化自动迁移（OpenCorvus V2〔OCV2〕`v36`）实现，保留全部用户数据，不得改写已交付迁移，不得要求清空数据库。
3. **正向契约测试与零 UI 自动化测试**：非用户界面（User Interface, UI）修复必须配备聚焦正向契约测试；禁止新增或保留以“不发生/不存在/不包含”为核心断言的负向测试；严禁新增、修改或运行任何 UI 自动化测试（DOM/组件测试、Playwright test、快照或像素差异断言）。
4. **可见图形用户界面（Graphical User Interface, GUI）实机视觉验收**：所有 UI 改动必须通过 Windows Node.js Playwright 启动可见 Chromium（`headless: false`）访问服务端实际构建产物 `http://127.0.0.1:18677/ui/`（禁止独立 Vite），捕获完整视口 PNG 截图并由主 agent 逐张高清人工审图确认。
5. **共享工作区保护与精确提交**：全仓存在并发兄弟任务的未提交改动（`matrix.ts`、`experimental.ts`、`vcs.ts`、`work-ledger-actions.ts`、`TimelineArtifact.tsx`、`artifact-table.ts`、`inspector.06-terminal.css`、`messages.10-dashboard-timeline-network.css`、`en-US.json`、`zh-CN.json`），严禁触碰、暂存或回退任何无关文件；全部 30 个核心源码目标经碰撞检测 `TOTAL_CHECKED=30 DIRTY_MATCHES=0`（100% `[CLEAN]`）；所有改动按职责拆分为清晰可审查的精确提交，并在拉取合并 `origin/main` 后经完整 `.husky/pre-push` 自动推送（严禁 `git reset`、`git clean`、`git rebase`、`--force`、`--no-verify`）。
6. **凭据隔离**：复验严格隔离 `OPENCORVUS_HOME`，不写入 `auth.json`（`AUTH_FILES=0`），不将密钥写入任何日志、规格或提交。

### 1.3 三路只读实机审计汇总

| 切片 | 端口 | 覆盖范围与运行量 | 隔离校验 | 确证缺陷数 |
| --- | --- | --- | --- | ---: |
| **Slice CK**（后端边界、自动化、Worktree 与 CLI） | `18671`–`18672` | 520 次超文本传输协议（Hypertext Transfer Protocol, HTTP）请求、18 条流打开、99 次命令行界面（Command-Line Interface, CLI）调用、52 次 SQLite 只读查询、101 帧服务器推送事件（Server-Sent Events, SSE）、2 次冷重启 | `REPO_WRITES=0`, `AUTH_FILES=0`, `PORT_18671/18672_LISTENERS=0` | **7 项**（`CK-01`–`CK-07`：4 Medium, 3 Low） |
| **Slice CK-2**（真实模型流式执行、持续目标强杀与侧聊恢复） | `18673`–`18674` | 39 轮真实 `deepseek/deepseek-v4-flash` 交互、139 次计费调用（2,980,719 tokens，19/19 会话用量与 SQLite 100% 对账一致）、4 次未计量中断、5 次冷重启（含 2 次 `taskkill /F` 强杀）、0 次 HTTP 5xx | `REPO_WRITES=0`, `AUTH_FILES=0`, `PORT_18673/18674_LISTENERS=0` | **2 项**（`CK2-01` High, `CK2-02` Medium） |
| **Slice CL**（可见 GUI 桌面工作台 16 组合矩阵） | `18675`–`18676` | 16/16 桌面组合矩阵（`1280×720`/`1440×900` × `zh-CN`/`en-US` × 浅/深色 × `100%`/`110%`）、真实 `table@1`/`diff@1`/`tree@1`/`timeline@1` 产物、双分屏编辑器、双分屏 PTY 终端、Git 块暂存/储藏/分支、定时任务、88 张原始 PNG 截图（主 agent 已全量高清复核全部 7 张代表性缺陷截图）、`pageerror=0` | `REPO_WRITES=0`, `AUTH_FILES=0`, `PORT_18675/18676_LISTENERS=0` | **5 项**（`CL-01` P1, `CL-02`/`CL-03` P2, `CL-04`/`CL-05` P3） |

### 1.4 已读取核心源码与全仓检索结论

- **后端已读并核实**：`packages/opencorvus/src/session/fork-session.ts`、`scheduler/automation/targets.ts`、`scheduler/automation/recurring.ts`、`scheduler/automation/dispositions.ts`、`scheduler/automation/commands.ts`、`scheduler/automation.sql.ts`、`scheduler/automation-projection-core.ts`、`scheduler/automation/contracts.ts`、`server/routes/global-automations.ts`、`storage/migrations/event-policy-blocked-v31.ts`、`storage/migrations/usage-attribution-dimensions-v35.ts`、`storage/migrations/index.ts`、`worktree/removal-preflight.ts`、`project/delete.ts`、`server/routes/project.ts`、`cli/cmd/ledger.ts`、`server/routes/work-ledger.ts`、`server/routes/session/lifecycle.ts`、`continuous-goal/schema.ts`、`continuous-goal/store.ts`、`tool/continuous-goal.ts`、`specs/current/architecture/continuous-goal.md`、`session/message-part-operations.ts`、`session/message-row-writers.ts`、`session/prompt-assembler.ts`、`chat/side-chat.ts`、`chat/side-chat-identity.ts`、`test/harness-round12-aq-ar-astra-remediation.test.ts`。
- **前端已读并核实**：`packages/overlay/src/services/diff.ts`、`components/DiffView.tsx`、`components/DiffPreviewPanel.tsx`、`components/FileEditorPane.body.tsx`、`components/interactive-artifact/DiffArtifact.tsx`、`components/interactive-artifact/TableArtifact.tsx`、`components/settings/scheduled-automations/AutomationDetail.tsx`、`styles/surfaces/workspace.03b-editor-code.css`、`styles/surfaces/workspace.03a-editor-preview.css`、`styles/surfaces/messages.07-tables-charts-diff.css`。
- **全仓冲突与消费方检索**：30 个目标文件 100% `[CLEAN]`（`DIRTY_MATCHES=0`）；全仓 `rg "target_deleted"` 已精确定位全部 11 处后端/协议/前端/测试消费点。

---

## 二、共享机制横向审计（按 `AGENTS.md` 第一节硬要求）

针对本轮涉及的 **幂等重放意图完整性（`CK-01`）**、**调度器终态处置语义与修订前沿（`CK-02` / `CK-03`）**、**持续目标预算权责数据边界（`CK2-01`）**、**侧聊继承历史不可变边界（`CK2-02`）** 与 **版本对比完整文本权威源（`CL-01`）** 执行横向共性审计：

1. **Fork 幂等重放意图比较横向审计（`CK-01`）**：
   - **生产入口**：`POST /session/:id/fork`（含 `purpose: "fork" | "side-chat"`）、`POST /session/:id/side-chat` 及 CLI `session fork` 均汇聚至 `session/fork-session.ts`。
   - **根因**：`fork-session.ts` 将 `(messageID, throughMessageID, settledOnly)` 压缩为单一枚举 `boundary_mode`（`through_message` 时直接丢弃 `settledOnly`），导致带有相同 `requestID` 但切换 `settledOnly: false -> true` 的重放直接绕过意图校验并跨冷重启持续返回包含未完成消息的副本。
   - **共性根治**：在 `session_control`（`session_forked`）事件中独立持久化规范字段 `settled_only: boolean`（与 `boundary_mode` 正交），重放校验同时比对 `settled_only`；对历史未记录该字段且存在歧义的重放（`through_message`/`before_message` + 显式 `settledOnly: true`）以既有 409 `SessionForkReplayConflictError` 明确拒绝。
2. **自动化目标归档处置与空修订前沿横向审计（`CK-02` / `CK-03`）**：
   - **生产入口**：手动触发（`POST /global/automations/:id/run`）、周期触发（`recurring.ts`）、延迟触发与保留前二次复核（`dispositions.ts:reservedTargetDisposition`），以及所有 `PATCH /global/automations/:id` 修订更新。
   - **根因**：`targets.ts:30` 与 `dispositions.ts:62–67` 将 `session.timeArchived !== null` 与目标已删除合并映射为 `target_deleted`，使可恢复归档永久落盘为错误删除回执；另 `UpdateAutomationBody` 允许只传 `expectedRevisionId`（无任何可编辑字段），导致空 PATCH 分配新修订、替换下一次触发 occurrence 并对并发编辑者造成假性 409 冲突。
   - **共性根治**：抽取单一会话目标分类器区分 `target_archived` 与 `target_deleted`，贯穿 `targets.ts`、`recurring.ts`、`dispositions.ts`、`automation-projection-core.ts`、`contracts.ts`、`automation.sql.ts`、`server/routes/global-automations.ts` 及前端 `AutomationDetail.tsx`；新增 OCV2 `v36` 迁移扩展 `automation_run_receipt_shape` 约束并保留历史回执；在 `UpdateAutomationBody` 公共契约中强制要求至少包含一个可编辑字段，空 PATCH 直接返回 400 拒绝。
3. **持续目标预算变更权责数据边界横向审计（`CK2-01`）**：
   - **生产入口**：`POST/PATCH /continuous-goal/:kind/:ownerID`（操作员界面/HTTP）、原生 Chat/Mission 工具 `update_continuous_goal` 与 Task 调度投影工具 `createContinuousGoalAiTool` 全部汇入 `continuous-goal/store.ts:updateContinuousGoal`。
   - **根因**：`specs/current/architecture/continuous-goal.md` 明确要求预算变更仅可由用户显式授权且未指定预算保持不限；但当前 `ContinuousGoalUpdate` 允许 `status: "blocked" | "complete"` 携带 `tokenBudget`/`turnBudget`，且在控制器自动续跑轮次（`author === sessionID` 且最新活跃输入源自 `goal-controller`）中，模型调用 `update_continuous_goal` 汇报阻塞时可直接将任意 `tokenBudget`（实机复现为 `4`）持久化到 `protocol_event`，永久锁死后续恢复。
   - **共性根治**：在单一权威数据层 `continuous-goal/schema.ts` + `store.ts` + `tool/continuous-goal.ts` 执行两层数据完整性约束：(1) `status` 为 `"blocked"` 或 `"complete"` 的证据汇报不允许携带 `tokenBudget` / `turnBudget`（纯数据契约校验）；(2) 在工具执行入口中，若当前触发该工具调用的会话最近入队/活跃输入为 `goal-controller` 自动续跑（非人类操作员本轮指令），禁止变更 `tokenBudget`/`turnBudget` 或切换 `paused`/`active`，仅保留状态汇报（`blocked`/`complete`）数据字段并给出清晰错误，彻底杜绝自动续跑轮次越权篡改预算，同时完整保留人类显式指令下的工具修改与 HTTP/UI 修改能力。
4. **侧聊继承历史不可变边界横向审计（`CK2-02`）**：
   - **生产入口**：`DELETE /session/:id/message/:messageID`（及 `DELETE /session/:id/message/:messageID/part/:partID`）均经过 `session/message-part-operations.ts`；提示词构造经过 `chat/side-chat.ts` + `side-chat-identity.ts` + `session/prompt-assembler.ts`。
   - **根因**：`removeMessage` / `removePartInTransaction` 仅检查 `assertTaskRootMessageMutable` 与 `assertCheckpointMutable`，未保护 `session.metadata.sideChat.inheritedMessageIDs` 不可变前缀；同时 `sideChatInstructions` 直接拼接数组长度，在历史已受损数据库中会把用户首条本地请求误划入“继承参考历史”。
   - **共性根治**：(1) 在 `message-row-writers.ts` 新增 `assertSideChatInheritedMutable(db, input)` 并在 `removeMessage` 与 `removePartInTransaction` 事务内强制拦截对继承消息/部件的删改，抛出既有 HTTP 400 `ImmutableContentError`（`immutable_message` / `immutable_part`）；(2) 在 `chat/side-chat.ts` 构造系统提示时按实际存活的继承消息集合计算参考边界，防止历史压缩或旧库错位；(3) 在 OCV2 `v36` 迁移中一次性将已受损 `session.metadata.sideChat.inheritedMessageIDs` 与存活 `message` 表求交并保序自愈。
5. **Git 审阅版本查找与下载完整文本单一权威源横向审计（`CL-01`）**：
   - **生产入口**：`DiffPreviewPanel.tsx`（历史行阅读）与 `DiffView.tsx`（`TextDiffView` 的「查找版本文本」弹窗搜索、跳行与「下载版本文本」）。
   - **根因**：`vcsDiffToChangeGroups` 将默认 3 行上下文的 unified diff 拼接字符串直接标记为 `evidence: { kind: "complete" }`，`TextDiffView` 将该残缺片段直接交给编辑器查找和下载按钮，导致 92 行文件只搜到/下载到 14 行。
   - **共性根治**：在 `services/diff.ts` 区分「补丁展示完整（`patch`）」与「文件两侧完整（`fullSides`）」，复用已有完整上下文读取能力 `loadHistoricalFileSides`（为 Git 暂存/未暂存/分支比较提供单一完整两侧文本加载入口，带竞态中止与目录/文件/模式一致性校验）；版本查找弹窗打开或点击下载时统一加载并校验完整版本文本，无法证明完整时明确报错并禁止下载残缺片段。

---

## 三、全量根因修复方案（14 项实现覆盖全部 14 项确证发现）

### 3.1 后端、迁移与 CLI 修复（9 项，覆盖 `CK-01`–`CK-07`、`CK2-01`–`CK2-02`）

| 编号 | 缺陷摘要 | 目标源码文件（100% `[CLEAN]`） | 单事实来源修复方案 |
| --- | --- | --- | --- |
| **CK-01** | Fork 重放忽略 `settledOnly` 变化 | `session/fork-session.ts` | 在 `session_forked` 控制事件持久化 `settled_only: boolean`，并在重放比对中严格核验 `settled_only` 一致性，变化或历史歧义时返回 409 `SessionForkReplayConflictError`。 |
| **CK-02** | 归档自动化目标落盘为 `target_deleted` | `scheduler/automation/{targets,recurring,dispositions,contracts}.ts`, `scheduler/automation-projection-core.ts`, `scheduler/automation.sql.ts`, `server/routes/global-automations.ts`, `storage/migrations/automation-archive-and-side-chat-inherited-v36.ts`, `storage/migrations/index.ts`, `storage/ddl.ts`, `overlay/.../AutomationDetail.tsx`, `test/harness-round12-aq-ar-astra-remediation.test.ts` | 引入 `target_archived` 终态处置并在 OCV2 `v36` 扩展 `automation_run_receipt_shape` 约束（保留全部历史行）；统一 `executionTargets` 与 `reservedTargetDisposition` 区分归档与删除；前端使用已有词典键以警告色徽章展示归档处置（零改脏 i18n 文件）；同步过期测试断言。 |
| **CK-03** | 空 PATCH 自动化更新推进修订并替换触发 | `scheduler/automation/commands.ts` | 在 `UpdateAutomationBody` 公共契约中强制至少提供一个可编辑字段（排除 `expectedRevisionId` 与 `requestID`），空 PATCH 直接返回 400，不分配修订、不替换 fire、不广播更新事件。 |
| **CK-04** | 项目删除 409 错误指引非法字段 `forceDirtyDigest` | `worktree/removal-preflight.ts`, `project/delete.ts` | `assertRemovalAuthorized` / `preflightManagedRemoval` 支持按调用路由声明确认字段形态（单工作树 removal 提示 `forceDirtyDigest=<digest>`，项目删除提示 `forceDirtyWorktrees["<dir>"]="<digest>"`），结构化字段保持一致。 |
| **CK-05** | `ledger list`/`archive --help` 误称 `--dir` 默认当前目录 | `cli/cmd/attach-options.ts`, `cli/cmd/ledger.ts` | 为 `withAttachOptions` 支持自定义 `dirDescribe`（或由 `ledger.ts` 声明专用 `--dir` 帮助文案），准确说明省略 `--dir` 时列出全部项目、传入时按目录过滤。 |
| **CK-06** | Work Ledger pin 接口静默丢弃冲突额外字段 | `server/routes/work-ledger.ts` | 将 `WorkLedgerPinInput` 改为 `z.strictObject({ pinned: z.boolean() })`，同步作用于项目与条目置顶路由及 OpenAPI 规范。 |
| **CK-07** | OpenAPI 会话更新/分叉 schema 放行 5 种非法组合 | `server/routes/session/lifecycle.ts` | 在 `PATCH /:sessionID` 与 `POST /:sessionID/fork` 的 Zod 输入 schema 中通过可导出 JSON Schema 的 `z.union` / 必选字段表达互斥与必选约束，使 `/doc` OpenAPI 3.1.1 校验器与实时处理器 100% 一致。 |
| **CK2-01** | 持续目标自动轮次汇报阻塞时越权写入 `tokenBudget: 4` | `continuous-goal/schema.ts`, `continuous-goal/store.ts`, `tool/continuous-goal.ts` | 在 `ContinuousGoalUpdate` 禁止 `blocked`/`complete` 携带预算字段；在 `updateContinuousGoal` 校验当前自动续跑工具调用者（最新活跃输入来自 `goal-controller`）不得修改预算或切换 `paused`/`active`，仅允许汇报证据状态，完整保留人工指令与 HTTP/UI 预算编辑能力。 |
| **CK2-02** | 删除侧聊继承消息留下悬空 ID 并偏移参考边界 | `session/message-row-writers.ts`, `session/message-part-operations.ts`, `chat/side-chat.ts`, `chat/side-chat-identity.ts`, `storage/migrations/automation-archive-and-side-chat-inherited-v36.ts` | 新增 `assertSideChatInheritedMutable` 在事务中拦截对继承消息/部件的删改并抛 HTTP 400 `ImmutableContentError`；`sideChatSystem` 按实际存活继承消息计数构造边界；OCV2 `v36` 迁移自动清洗已存在悬空继承 ID。 |

### 3.2 前端工作台修复（5 项，覆盖 `CL-01`–`CL-05`，零改动脏 i18n 文件）

| 编号 | 缺陷摘要 | 目标源码文件（100% `[CLEAN]`） | 单事实来源修复方案 |
| --- | --- | --- | --- |
| **CL-01** | **P1** Git 完整版本查找与下载仅输出差异片段（14/92 行） | `services/diff.ts`, `components/diff-version-source.ts`（新增纯辅助）, `components/DiffView.tsx`, `components/DiffPreviewPanel.tsx` | 为 `TextDiffView` 接入按需加载完整两侧版本文本的回调（Git 暂存/未暂存/分支统一经 `loadHistoricalFileSides` 获取完整上下文并校验补丁完整与版本一致）；弹窗搜索、跳行与下载统一消费完整版本文本，加载失败或不可用时显示警告并禁用残缺下载。 |
| **CL-02** | **P2** 双编辑器分屏打开查找栏将正文压至 0 像素 | `styles/surfaces/workspace.03b-editor-code.css` | 修正 `.right-dock-body[data-split="true"]` 与 `@container file-editor-body (height < 240px)` 中的冲突规则：始终为 `.cm-scroller` 保留可读最小高度（至少 3 行），同时为 `.cm-panels:has(.cm-search)` 保留自适应最大高度与自身纵向滚动，避免搜索栏吞噬代码正文。 |
| **CL-03** | **P2** 仅声明 `viewBox` 的 SVG 预览缩成 2×2 像素 | `styles/surfaces/workspace.03a-editor-preview.css` | 在 `.file-editor-svg` 预览容器中为 `.msg-image-trigger` 与 `.file-editor-svg__image` 提供可解析的容器尺寸（`width: 100%; height: 100%; max-width/height: 100cqw/100cqh; object-fit: contain`），使无显式 `width`/`height` 属性的纯 `viewBox` SVG 等比填满预览区且保留焦点环，不改写源文件、不影响聊天通用图片样式。 |
| **CL-04** | **P3** 窄栏竖排 `diff@1` 保留双栏对齐空白 | `components/interactive-artifact/diff-layout.ts`（新增纯辅助）, `components/interactive-artifact/DiffArtifact.tsx`, `styles/surfaces/messages.07-tables-charts-diff.css` | 由同一容器宽度阈值（`<= 520px`）统一驱动 `DiffArtifact` 的布局模式：宽屏并排保持跨侧高度对齐；窄屏切换竖排模式时移除/禁用水平对齐占位 `.cm-mergeSpacer` 并复用同一份文档、选区、查找与滚动状态。 |
| **CL-05** | **P3** 表格长路径挤压自然语言列致首行独占窄栏 | `components/interactive-artifact/table-column-layout.ts`（新增纯辅助）, `components/interactive-artifact/TableArtifact.tsx`, `styles/surfaces/messages.07-tables-charts-diff.css` | 基于通用内容形态特征（无硬编码列名）计算列宽预算：连续无空格长路径/标识列允许在最小宽度内断行并设合理上限，多词长文本列保留可读最小宽度，所有数据单元格统一 `vertical-align: top`，超出容器自然沿用横向滚动。 |

---

## 四、验证与验收计划

1. **后端与迁移正向契约测试**：新增 `packages/opencorvus/test/harness-slices-ck-cl-backend-remediation.test.ts` 覆盖全部 9 项后端/CLI/迁移修复（零负向测试）；运行 `check:database-migrations`、关联回归测试、`packages/opencorvus typecheck`、`check:module-topology`。
2. **前端纯逻辑正向单元测试**：新增 `packages/overlay/test/harness-slices-ck-cl-ui-contracts.test.ts`（纯 `.ts`，零 JSX/DOM/Playwright）覆盖 `CL-01`、`CL-04`、`CL-05` 辅助逻辑；运行 `test:unit`、`check:i18n`、`check:css-tokens`（确认改动文件零报错）、`typecheck`。
3. **干净 `HEAD` 快照构建与接口同步**：构建隔离 `HEAD` 快照，执行 `packages/sdk/js build`、`docs:api`、`api:routes-check`、`docs:check` 与 `packages/overlay build`，同步受控 OpenAPI / SDK 变更（含 `CK-02` `target_archived`、`CK-06` 严格 pin、`CK-07` 会话 schema）。
4. **端口 `18677` 实机与可见 GUI Chromium（`headless: false`）视觉复验**：
   - 使用隔离家目录 `verify-home-cl`（复制 `home-cl` 与 `work-cl/nimbus-ops`，`AUTH_FILES=0`）启动快照服务于 `127.0.0.1:18677`；
   - 实机复验 `CK-01`–`CK-07`、`CK2-01`–`CK2-02` 与 `CL-01`–`CL-05`（含 Git 完整版本 92 行查找命中第 33 行 `scheduleRegion07` 及完整 92 行下载校验、双编辑器查找保留可见正文、纯 `viewBox` SVG 满幅清晰渲染、窄栏 `diff@1` 零横向对齐空白、窄栏 `table@1` 长路径与长说明均衡可读），全部完整视口 PNG 截图逐张高清人工审图确认，`pageerror=0`。
5. **台账回填、清理与推送**：回填第五节台账，清理临时快照与复验目录（`AUTH_FILES=0`，端口 `18671`–`18677` 全零监听），拉取合并 `origin/main` 并经完整 `.husky/pre-push` 推送。

---

## 五、交付台账（已完成实机复验与高清审图）

### 5.1 精确提交清单（共享工作区零污染）

| 序号 | 提交哈希 | 范围与内容 |
| ---: | --- | --- |
| 1 | `76429b3e7` | `docs(specs)`: 写入本轮 Recall、共享机制横向审计与 14 项根因修复方案并登记 `specs/README.md` 与 `specs/records/2026-12/README.md`。 |
| 2 | `0fa02d66e` | `fix(opencorvus)`: 落地后端、OCV2 `v36` 迁移与 CLI 全部 9 项修复（`CK-01`–`CK-07`、`CK2-01`–`CK2-02`）及 11 项正向契约测试。 |
| 3 | `b63787c6e` | `fix(opencorvus)`: 精确剥离 `HEAD` 中混入的并发兄弟 `readCompactionRequestHeader` 2 行改动，完整保留兄弟工作区内容。 |
| 4 | `437adabaa` | `chore(sdk)`: 基于隔离 `HEAD` 快照同步 `packages/sdk/openapi.json`（仅合入本轮 104 行非重叠 hunk，完整保留兄弟 5 处改动）、`packages/sdk/js/src/gen/{types,sdk}.gen.ts` 与 `cli/{execution/session,interactive/slash}.ts`。 |
| 5 | `0e925e9ca` | `fix(overlay)`: 落地前端 5 项工作台根因修复（`CL-01`–`CL-05`）、`CK-02` 归档处置徽章与纯逻辑正向契约单测（14 文件，零改脏 i18n 文件）。 |
| 6 | `ff83ad21d` | `fix(overlay)`: 修复端口 `18677` 实机 GUI 复验暴露的 `TextDiffView` `createEffect` 自订阅递归（`untrack(versionLoadState)`）并在 `DiffPreviewPanel` 提升稳定 `completeVersionSource`。 |

### 5.2 自动化校验、迁移与构建结果

- **后端正向契约与回归测试**：`packages/opencorvus/test/harness-slices-ck-cl-backend-remediation.test.ts` + `test/harness-round12-aq-ar-astra-remediation.test.ts` **11/11 PASS（148 `expect()`）**；`test/cli/interactive-contracts.test.ts` **24/24 PASS（104 `expect()`）**。
- **版本化数据库迁移与拓扑检查**：`bun run check:database-migrations` **PASS（OCV2 v36，36 steps，118 Drizzle 映射，284 索引，132 外键）**；`bun run check:module-topology` **PASS（0 cycles）**；隔离快照 `packages/opencorvus typecheck`、`packages/sdk/js typecheck`、`packages/overlay typecheck` **全部 0 错误**。
- **接口、文档与产物构建**：隔离快照 `packages/sdk/js build`、`docs:api`、`api:routes-check`（73 files / 14 streams clean）、`docs:check`（483 ops / 29 groups ok）与 `packages/overlay build`（生成 `main-Crv3kIzM.js` + `main-B5lks0Pl.css`，`check:renderer-surface` 通过）全部通过；`packages/overlay test:unit test/harness-slices-ck-cl-ui-contracts.test.ts` **3/3 PASS（25 `expect()`）**，`check:i18n` **PASS（6,052 keys）**，`check:css-tokens` 改动文件 0 未解析 token。

### 5.3 端口 `18677` 实机与可见 GUI Chromium（`headless: false`）验收结论

- **实机服务与产物核验**：使用隔离家目录 `verify-home-cl`（复制 `home-cl`，`AUTH_FILES=0`）在 `http://127.0.0.1:18677/ui/` 加载实际构建产物 `main-Crv3kIzM.js` / `main-B5lks0Pl.css` / `DiffArtifact-CRiodMF2.js` / `TableArtifact-CJe_I2Yn.js` / `ScheduledAutomationsPanel-B-FFRdFO.js`；**`pageErrors=0`、`consoleErrors=0`**；`POST /shutdown` 返回 `200 { ok: true }`。
- **真实库自动升级**：`home-cl` 真实 SQLite 数据库自动完成 OCV2 `v35 → v36` 迁移（`PRAGMA user_version = 36`，`automation_run_receipt` 含 `target_archived` 约束）。
- **后端实机 HTTP/CLI 逐项通过**：
  - `CK-01`：同参数重放返回相同 fork ID（200），切换 `settledOnly: false → true` 返回 `409 SessionForkReplayConflictError`。
  - `CK-02`：归档会话目标手动运行返回 `200` `outcome: "disposition", disposition: "target_archived"`；设置页历史记录渲染琥珀色 `Archived` 徽章（`verify-ck02-archived-badge.png`）。
  - `CK-03`：仅传 `expectedRevisionId` 空 PATCH 返回 `400`（`Automation update requires at least one editable field`）。
  - `CK-04`：脏受管 worktree 触发 `DELETE /project/current` 返回 `409 WorktreeDirtyError`，指引 `forceDirtyWorktrees["<dir>"]="<digest>"`（不含旧字段 `forceDirtyDigest`）。
  - `CK-05`：`ledger list --help` 与 `ledger archive --help` 均明确说明 `--dir` 默认 `all projects`。
  - `CK-06`：项目与条目 pin 接口附加未声明字段均返回 `400 unrecognized_keys`。
  - `CK-07`：5 种非法 `PATCH /session/:id` 与 `POST /session/:id/fork` 负载全返回 `400`，实时 `/doc` OpenAPI 分别包含 `anyOf` 与 `allOf`。
  - `CK2-01`：操作员 HTTP `PATCH /continuous-goal/chat/:id` 在 `blocked` 状态下可显式更新 `tokenBudget: 50000`（200）；工具路径由单元测试正向验证自动续跑与 `blocked`/`complete` 预算拦截。
  - `CK2-02`：删除侧聊继承消息返回 `400 ImmutableContentError`（`immutable_message`）。
- **可见 GUI 8 张高清人工审图截图全通过（目录 `scratch/slices-ck-cl/verify-shots-cl/`）**：
  - `CL-01`（`verify-cl01-git-full-find.png`、`verify-cl01-git-original-find.png`）：暂存 `src/scheduler.ts` 修改后与原始版本查找 `scheduleRegion07` 均精准命中第 33 行；两侧下载文件与 `git show HEAD:src/scheduler.ts`、`git show :src/scheduler.ts` 均为 92 行、18 个函数、100% 字节级一致。
  - `CL-02`（`verify-cl02-split-find.png`）：`1280×720` `110%`（`--ui-scale: 1.100`）双编辑器分屏（`paneBodyH: 177px`）打开查找 `delay`，`.cm-scroller` 保持 `59px` 可读高度、清晰展示第 68–70 行与匹配高亮，查找栏自身内部滚动。
  - `CL-03`（`verify-cl03-svg-pair.png`）：纯 `viewBox` `assets/diagram.svg` 与显式尺寸 `assets/sized.svg` 均以 `372×273px` 等比清晰铺满预览区。
  - `CL-04`（`verify-cl04-diff-stacked.png`）：窄右栏 `diff@1`（`Scheduler refactor`，`data-diff-layout="stacked"`，`410px`）11 处 `.cm-mergeSpacer` 可见高度均为 `0px`（`visibleSpacers: 0, maxSpacerH: 0`），第 2 行与第 3 行间零留白断层。
  - `CL-05`（`verify-cl05-table-right.png`、`verify-cl05-table-left.png`）：窄右栏 `1280×720` `110%` `table@1`（`Edge budgets`），`Route`（`token`）`154px` 自然折行，`Notes`（`prose`）`242px`（原 `99px` 的 2.44 倍），首行高由 `337px` 降至 `121px`，左侧短列统一 `vertical-align: top` 顶对齐。
  - `CK-02`（`verify-ck02-archived-badge.png`）：定时任务详情页运行历史明确展示 `Archived` 警示徽章。
