# OpenCorvus Harness 深度实机审计（Permissions / Compaction / Worktree / Artifact Space / Clean UI，Slices Q–R 16 项确认缺陷）源码根因优化与实机复验方案

> **日期**：2026-12-27  
> **状态**：已完成（14/14 零冲突确认缺陷全部根治落地，60/60 后端/前端纯逻辑与回归测试通过，全部静态与拓扑门禁通过，端口 `17975` 可见图形界面双语双主题 11/11 截图人工视觉复核通过；2 项并行脏文件缺陷 `R-01` / `R-06` 严格隔离延后）  
> **实机取证基线**：`ac98cc8a0` → `359e1e06f`（继 Slices I–J、K–L、O–P 之后，全面深入此前未覆盖的后端/命令行接口 CLI 域与干净前端交互面，与共享工作区并行任务脏文件严格零重叠）  
> **执行模式**：主协调器独立源码核验、人工逐图复核与架构裁决 + 两路独立并行只读 **Astra**（OpenAI Codex CLI `0.177.0`，`gpt-6.3-astra`，`model_reasoning_effort = "xhigh"`，严格只读仓内源码、独立 `OPENCORVUS_HOME` 与独立端口 `17971` / `17972`）

---

## Recall（用户原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 双路并行只读 Astra 实机深度审计总览与并发隔离裁决
| 切片 | 端口 | 模式与量化覆盖 | 覆盖域（均避让并行脏文件） | 确认缺陷 | 并行脏文件隔离延后 | 本轮零冲突根治 |
| --- | --- | --- | --- | ---: | --- | --- |
| **Slice Q** | `17971` | 706 次 HTTP 探针、74 次 CLI 运行、27 轮真实 DeepSeek Flash 对话、9 次手动压缩、50 条 SQLite 核查、1 次冷重启 | 权限审批（Permission）与提问（Question）运行时/HTTP/CLI、上下文压缩（Compaction）与 `AGENTS.md` 指令/Todo/回退（Rewind）、产物空间（Artifact Space）与交互产物路由、收件箱/账本/语言服务协议（LSP，Language Server Protocol）/版本控制系统（VCS，Version Control System）、受管工作树（Worktree）生命周期、导出导入等 CLI 一致性 | **8**（2 P1 / 5 P2 / 1 P3） | 0 项（全部 18 个根因文件 100% 干净） | **`Q-01`, `Q-02`, `Q-03`, `Q-04`, `Q-05`, `Q-06`, `Q-07`, `Q-08`**（8/8 全部根治） |
| **Slice R** | `17972` | Node.js 可见图形界面（GUI，Graphical User Interface）Chromium（`headless: false`），**180 张 PNG 截图**（`zh-CN` 浅色 83 张 + `en-US` 深色 96 张 + 浅色对比 1 张，`1440×900` / `1280×720`，`90%` / `100%` / `110%` 缩放）、9 轮真实 DeepSeek Flash UI 对话 | 14 类干净交互产物渲染器、产物空间画廊与项目筛选、实时权限/提问卡片与权限设置页、会话内搜索/侧聊/划词引用/快速打开/日志查看器、干净设置面（Provider、定时任务、外观缩放、用量、更新日志）、文件预览与差异视图 | **8**（1 P1 / 5 P2 / 2 P3） | 2 项：`R-01`（主接线文件 `ChangesPanel.tsx` 当前由并行任务持有修改）、`R-06`（交互卡片 `InteractionCard.tsx` 与 `PermissionRequestContent.tsx` 当前由并行任务持有修改） | **`R-02`, `R-03`, `R-04`, `R-05`, `R-07`, `R-08`**（6/6 零冲突根治） |
| **合计** | — | 双路隔离实机深测，0 仓内写入、0 残留监听、0 凭据落盘 | 全链路干净后端、CLI 与可见 GUI 交互面 | **16 项（3 P1 / 10 P2 / 3 P3）** | 2 项（严格避让并行脏文件，留待对应文件转净后收敛） | **14 项（2 P1 / 9 P2 / 3 P3）一次性零冲突根治** |

### 3. 横向共性问题与并发终态审计结论（遵循 `AGENTS.md` 第一节）
- **已完成回合在待决手动压缩时的重复执行（`Q-01`，P1）**：按共享循环控制流横向排查 `session/loop-active-turn.ts`、`session/loop.ts` 与 `session/prompt/state.ts` 后确认：`beforeStep` 在 `compaction` 存在时整体跳过已完成回复的回调刷新（`!compaction` 守卫），导致原用户的 reply waiter 滞留于 `callbacks`；手动压缩完成后 `deliverSummary` 经 `hasContinuationWork` 误判仍有未服务回复，驱动循环再进入新一轮模型推理并重复计费。该缺陷属于共享 prompt 循环的终态收敛缺口，必须先于压缩执行前刷新已完成回复回调，统一收敛全部手动/自动压缩并发到达路径。
- **跨层命名与身份归一化分叉（`Q-02` P1、`Q-06` P2、`R-05` P2、`R-08` P3）**：四项独立现象指向同一历史债——同一领域实体的“标识归一化 / 显示投影”在规划器、创建器、列表视图和详情视图各自手写了一套规则（Worktree `slug()` 丢弃非 ASCII 字符且 `create.ts` 与 `plan.ts` 对空结果分叉；缺失受管 Worktree 在列表隐藏却在 `reclaim` 被自身 `project.sandboxes` 锁死；Artifact Space 筛选器绕过 `projectLedgerDisplayName` 露出 36 位 UUID；定时任务详情绕过 `modelOptionLabel` 露出内部 `providerID/modelID`）。本方案全部收口为单一权威函数。

### 4. 硬约束（`AGENTS.md`）
1. **单一事实来源、零降级、零影子状态**：禁止 fallback（后备路径）、旧协议兼容层、双读写、影子状态、显式 `any` 或 TypeScript 抑制注释；全部大语言模型（LLM，Large Language Model）交互保持流式。
2. **数据库与受保护路径**：严禁改写已交付 OCV2（OpenCorvus SQLite v2）v1–v30 迁移；不修改 `package.json`、`bun.lock`、`Cargo.toml`、`Cargo.lock`、`script/video/**`、`packages/inspect-benchmark/**`；严禁触碰当前并行任务脏文件（含 `ChangesPanel.tsx`、`InteractionCard.tsx`、`PermissionRequestContent.tsx`、`ArtifactSpaceInspector.tsx`、`harness-driver.ts` 等）。
3. **测试与视觉验收**：
   - 后端与前端纯逻辑改动均编写聚焦**正向契约测试**（新建 `packages/opencorvus/test/harness-slices-qr-remediation.test.ts` 与 `packages/overlay/test/harness-slices-qr-ui-contracts.test.ts`），严禁负向测试，严禁新增/修改/运行任何用户界面（UI，User Interface）自动化测试。
   - 重建 `packages/overlay/dist-vite` 后，在隔离端口 **`17975`** 启动源码服务并用 **Node.js 可见有头 Chromium（`headless: false`）** 采集双语双主题复验截图，由主协调器使用 `read_file` 人工逐张视觉复核。
4. **共享工作区提交纪律**：精确路径隔离提交；对包含并行改动的多方文件（`packages/overlay/src/i18n/{en-US,zh-CN}.json`、`specs/README.md`、`specs/records/2026-12/README.md`）仅以 `git apply --cached` 暂存本任务精确 hunk，绝不覆盖他人已暂存或未暂存改动；提交后自动拉取合流 `origin/main` 并完整运行 `.husky/pre-push` 推送（禁止 `--no-verify`、`git reset`/`clean`/`rebase`/`push --force`）。

### 5. 已读源码与人工视觉复核证据基线
- **人工逐张视觉复核全部 8 张 Slice R 主证截图**：`r92-en-dark-review-retry.png`（`R-01`）、`r164-en-dark-unverified-connected.png`（`R-02`）、`r124-en-dark-dashboard-expanded.png`（`R-03`）、`r168-en-dark-90-chart-dock.png`（`R-04`）、`r128-en-dark-project-uuid.png`（`R-05`）、`r132-en-dark-beta-permission.png`（`R-06`）、`r184-zh-light-question-history.png`（`R-07`）、`r52-zh-light-schedule-saved.png`（`R-08`）。
- **已读完整报告与核心源码**：`scratch/reports/slice-q-report.md`、`scratch/reports/slice-r-report.md`、`session/{loop-active-turn,loop,completed-reply,compaction,compaction-fold,loop-compaction-control,index,fork-session,todo,todo-store}.ts`、`session/prompt/state.ts`、`server/routes/session/messages.ts`、`worktree/{names,create,plan,project-api,readiness,reclaim,removal,removal-identity,contracts}.ts`、`cli/cmd/permission.ts`、`permission/{types,authority-contracts,authority-grants,authority-policy,invocation,interaction-projection}.ts`、`server/routes/space.ts`、`artifact-space/{index,query}.ts`、`overlay/src/components/{FileChangesView,file-changes-model,QuestionRequestContent,ArtifactSpace.gallery,ArtifactSpaceCard}.tsx`、`overlay/src/components/interactive-artifact/{DashboardArtifact,inline-vega-view}.tsx`、`overlay/src/services/{artifact-vega-layout,artifact-space,llm-catalog}.ts`、`overlay/src/components/settings/providers/{model,views,provider-connections,provider-scope,provider-view-model}.ts(x)`、`overlay/src/components/settings/scheduled-automations/{model,draft,views,reads,controller}.ts(x)`、`overlay/src/styles/surfaces/messages.10-dashboard-timeline-network.css`；以及现有回归契约测试 `compaction-integrity.test.ts`、`acp-prompt-terminal.test.ts`、`project-directory-and-worktree-gc.test.ts`、`wave16-worktree-capsule-checks.test.ts`。

---

## 详细根因修复方案（单一事实来源）

### Batch A：后端运行时、工作树、压缩与 CLI 根因修复（8/8 全部干净文件）

| 缺陷 ID | 严重度 | 单一事实来源根治设计 | 目标文件 |
| --- | --- | --- | --- |
| **`Q-01`** | **P1** | `session/loop-active-turn.ts`：在 `beforeStep` 进入 `compaction` 分支前，若 `!runRuntimeContractTurn && lastAssistant && isCompletedReplyToUserMessage(lastAssistant, lastUser.id)` 成立，先立即 `flushCallbacks(sessionID, lastAssistant, directory, "reply")` 并清空已完成的 `acceptedInputMessageIDs` / `surfaceCache`（将已完成用户回合的原回复等待者原子结清），仅在 `!compaction` 时继续入队或转入 standby。手动压缩完成后 `deliverSummary` 的 `hasContinuationWork` 不再被滞留 reply callback 误触发，彻底消除已完成回合被重复执行与二次计费。 | `packages/opencorvus/src/session/loop-active-turn.ts` |
| **`Q-02`** | **P1** | `worktree/names.ts` + `worktree/plan.ts` + `worktree/create.ts`：在 `worktree/names.ts` 新增单一权威归一化函数 `canonicalWorktreeName(input: string): string`：规范化 NFC 并修剪首尾空白；若不含任何 Unicode 字母或数字（`\p{L}` / `\p{N}`）返回空串并由调用方报错；纯 ASCII 且仅含 `[a-z0-9]` 与常规分隔符时保留既有可读 slug（保证既有测试与分支命名完全兼容）；只要存在非 ASCII 字符（如中文）或会造成信息丢失的特殊字符，基于规范化原始串计算确定性 8 位 SHA-256 身份摘要附加至可读前缀（无 ASCII 词干时使用 `wt-<hash8>`）。`planNamed` 与 `Worktree.create` 共用该函数：当调用方显式传入 `name` 时绝不静默回退到随机 `candidate()`，空/无有效字符名称直接抛出 `CreateFailedError`，不同 Unicode 名称永不碰撞且同名 `reuseIfValid: true` 稳定复用到同一 checkout。 | `packages/opencorvus/src/worktree/{names,plan,create}.ts` |
| **`Q-03`** | **P2** | `session/todo-store.ts` + `session/fork-session.ts` + `session/index.ts`：在 `TodoStore` 抽离单一事务内投影原语 `extractHistoricalTodos(messages)` 与 `persistProjectionInTransaction(db, { sessionID, revision, todos })`，由 `fork-session.ts` 与 `session/index.ts:importSnapshot` 共用；首次导入新会话（`!owner`）在导入事务内同步物化最近一次已完成 `todo` 工具的待办清单，重复导入已存在本地会话时继续保持本地最新修订权威不覆盖。 | `packages/opencorvus/src/session/{todo-store,fork-session,index}.ts` |
| **`Q-04` + `Q-05`** | 2 P2 | `cli/cmd/permission.ts`：① 新增单一权威判定函数 `classifyPermissionReplyOutcome(requestedDecision, resolution)`，将结果显式分为 `committed`（匹配所请求决定且非 cancelled/stale，退出码 `0`）、`cancelled` / `stale`（展示真实处置与原因，退出码 `1`）和 `conflict`（既有胜出决定与所请求决定冲突，展示实际生效决定，退出码 `1`），文本与 `--format json` 输出共用同一状态结论。② 新增结构化权限范围格式化函数 `formatPermissionScopeSummary(scope, decisionScope)`，从权威 `scope.resource`（文件路径、命令前缀、工作目录、网络源/URL 等）与 `scope.grant_scope` 提取目标资源与持续授权边界（严格排除正文内容与凭据），同时供 `permission list` 与 `permission grants` 展示。 | `packages/opencorvus/src/cli/cmd/permission.ts` |
| **`Q-06`** | **P2** | `worktree/reclaim.ts` + `worktree/project-api.ts`：① 保留 `assertNoDurableDirectoryOwner(directory)` 给 `WorktreeGC` 使用（维持 GC 保护契约不变）；在 `worktree/reclaim.ts` 抽离面向显式操作员意图的缺失受管工作树回收事务 `retireMissingManagedWorktree`，验证 `registration.prunable`、`!registration.locked`、`WorktreeReadiness.ownsMissingBranch(directory, branch)`、排他 Git 注册、零 `SessionTable` 与零其他项目 `sandboxes` 占主及 `assertWorkspaceOwnership`（`reclaimInfo` 同步验证分支已合并至主分支），在 Git 锁内执行 `git worktree remove --force`、`git update-ref -d`（CAS 校验提交 SHA）与 `Project.removeSandbox(Instance.project.id, directory)`。② `worktree/project-api.ts` 在 `listProjectWorktreeRecords` 中显式纳管已通过 `ownsMissingBranch` 身份证明的 prunable 受管工作树（计算无活 inode 下的真实 `removable`），并在 `removeProjectWorktree` 对此类缺失工作树走同一 `retireMissingManagedWorktree` 事务返回标准删除回执，打通 `GET / DELETE / POST` 全闭环。 | `packages/opencorvus/src/worktree/{reclaim,project-api}.ts` |
| **`Q-07`** | **P2** | `session/loop-compaction-control.ts` + `server/routes/session/messages.ts`：保留 `SessionCompaction.process` 与 `SessionControl` 的持久化失败审计契约（完全兼容既有 `compaction-integrity.test.ts` 与 `acp-prompt-terminal.test.ts`），同时在 `executeCompactionControl` 失败落盘时将 `CompactionSummaryInvalidError` 的结构化 `error_name` 与 `error_reason` 写入 control payload 并在 `summaryControlFailure` 附带类型化 `errorName` / `errorReason` 字段；在公开布尔路由 `POST /session/:sessionID/summarize` 捕获确定性 `not_smaller` 结果（同时覆盖同步与 `x-opencorvus-compaction-request` 双路径），返回已声明的 HTTP `200 false`，而 `incomplete` 与真实上游故障继续作为错误上报。 | `packages/opencorvus/src/session/loop-compaction-control.ts`, `packages/opencorvus/src/server/routes/session/messages.ts` |
| **`Q-08`** | **P3** | `artifact-space/query.ts` + `artifact-space/index.ts` + `server/routes/space.ts`：抽离单一作用域解析器 `resolveArtifactSpaceScope({ directory, projectID })`，同时服务于 `listArtifactSpace` 与 `getArtifactSpaceEntry(entryID, scope?)`；在 `GET /space/artifacts/:entryID` 增加可选 `directory` / `projectID` 查询参数校验并透传作用域——未指定时保持全局画廊语义，显式指定项目目录或 `projectID` 时强制执行同一 `e.project_id` 谓词，越界条目返回 `404 NotFoundError`。 | `packages/opencorvus/src/artifact-space/{query,index}.ts`, `packages/opencorvus/src/server/routes/space.ts` |

### Batch B：Overlay 前端交互、数据可视化与投影一致性修复（6/6 全部干净文件；`R-01`、`R-06` 隔离延后）

| 缺陷 ID | 严重度 | 单一事实来源根治设计 | 目标文件 |
| --- | --- | --- | --- |
| **`R-02`** | **P2** | `settings/providers/{model,views}.ts(x)` + `i18n/{en-US,zh-CN}.json`：为自定义 Provider 抽离单一状态裁决函数 `customProviderDisplayStatus(rawStatus, observation)`：仅在当次会话中 `Test` 探针返回 `ok: true`（且未被后续编辑/凭据变更作废）时展示绿色「已验证」/「Verified」；探针失败展示红色失败态；已保存配置但尚未通过连接测试时统一展示中性徽章「已配置 · 未测试」/「Configured · Untested」，杜绝未经探测的无效自定义 URL 显示绿色「Connected」。 | `packages/overlay/src/components/settings/providers/{model.ts,views.tsx}`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` |
| **`R-03`** | **P2** | `interactive-artifact/DashboardArtifact.tsx` + `styles/surfaces/messages.10-dashboard-timeline-network.css` + `i18n/{en-US,zh-CN}.json`：保留 payload 权威指标数据，不臆测聚合公式；当仪表盘同时存在指标卡与筛选器且有任意筛选生效时，在指标区顶部展示清晰的双语作用域说明（「全局汇总（全部 {{total}} 条 · 不随筛选变化）」/「Overall summary (all {{total}} rows · unfiltered)」）并补充无障碍标签，彻底消除筛选后局部图表与全局 KPI 数字矛盾。 | `packages/overlay/src/components/interactive-artifact/DashboardArtifact.tsx`, `packages/overlay/src/styles/surfaces/messages.10-dashboard-timeline-network.css`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` |
| **`R-04`** | **P2** | `services/artifact-vega-layout.ts` + `interactive-artifact/inline-vega-view.ts`：扩展现有响应式 Vega 布局策略，新增确定性类目轴防重叠计算 `resolveResponsiveCategoryAxisConfig({ spec, data, measuredWidth, fontSize })`：根据实测容器宽度、类目数量及按字号估算的中英文标签像素宽度判断水平标签是否碰撞；当碰撞发生时，若 spec 未显式锁定 `labelAngle` 则自动倾斜标签（`-35°` / `-45°`）并设合理 `labelLimit`；若 spec 显式锁定 `labelAngle: 0` 则收紧 `axisBand`/`axisX` 的 `labelLimit` 与 `labelOverlap: "greedy"` + `labelSeparation: 6` 防止像素粘连，并在布局签名变化时（如停靠↔展开或缩放 `90%`/`110%`）实时重排。 | `packages/overlay/src/services/artifact-vega-layout.ts`, `packages/overlay/src/components/interactive-artifact/inline-vega-view.ts` |
| **`R-05`** | **P2** | `services/artifact-space.ts` + `components/ArtifactSpaceCard.tsx`：新增单一项目显示名投影 `artifactSpaceProjectDisplayName(directory, customOrRawName)`，复用 `projectLedgerDisplayName`（配合 `t("work_ledger.implicit_project_row")`），对无自定义名称的隐式默认工作区目录统一呈现与侧边栏完全一致的「Workspace 01d243」/「工作区 01d243」，同时应用于 Artifact Space 项目筛选下拉与卡片元信息。 | `packages/overlay/src/services/artifact-space.ts`, `packages/overlay/src/components/ArtifactSpaceCard.tsx` |
| **`R-07`** | **P3** | `components/QuestionRequestContent.tsx`：新增纯函数 `distinctOptionDescription(label, description)`，仅当修剪后的 `description` 非空且与 `label` 不相同时渲染与朗读第二列说明，消除历史提问面板中「Spring / Spring」双列重复噪声。 | `packages/overlay/src/components/QuestionRequestContent.tsx` |
| **`R-08`** | **P3** | `settings/scheduled-automations/{model.ts,views.tsx}`：新增共享模型展示投影 `resolveAutomationModelDisplay(model, scope, available)`，复用 `connectedModelOptions()` 与 `modelOptionLabel` 在定时任务详情页展示与编辑器完全一致的人类可读模型名称（如 `DeepSeek · DeepSeek V4.1 Flash`，并保留内部 `deepseek/deepseek-flash` 为次级可核对标识，离线/移除模型复用既有 `automations.saved_value` 本地化文案）。 | `packages/overlay/src/components/settings/scheduled-automations/{model.ts,views.tsx}` |

### 并发脏文件隔离登记（本轮不越界修改）
- **`R-01`（P1，Git Review 读超时后仍显示“工作区干净”）**：`FileChangesView.tsx` 需与主宿主 `ChangesPanel.tsx`（当前由并行任务修改）联动传递加载失败态以互斥阻断空状态文案；待 `ChangesPanel.tsx` 转净后按本方案单源状态键收敛。
- **`R-06`（P2，权限拒批弹窗缺少可选反馈输入）**：需在 `InteractionCard.tsx` 与 `PermissionRequestContent.tsx`（均由并行任务持有修改）接线可选理由表单并透传至 `interaction-reply.ts`；待两文件转净后统一收敛。

---

## 交付与验收台账

| 阶段 | 提交 SHA | 覆盖项 | 验证实证 | 状态 |
| --- | --- | --- | --- | --- |
| **Spec** | `23c8f1e04` | Slices Q–R 16 项实机取证与 14 项零冲突根治方案及双索引 | 8 张 Slice R 主证截图逐一人工复核 + 全量源码核验 + `check:architecture-index` PASS | 已完成 |
| **Batch A** | `1f0efa25d` | `Q-01`, `Q-02`, `Q-03`, `Q-04`, `Q-05`, `Q-06`, `Q-07`, `Q-08` | `opencorvus typecheck` 0 错误；`harness-slices-qr-remediation.test.ts`（8/8）、`compaction-integrity.test.ts`（31/31）、`wave16-worktree-capsule-checks.test.ts`（12/12）、`server/artifact-space.test.ts`（4/4）合计 **55 pass / 0 fail / 334 expects**；`api:routes-check`（70 files / 14 streams）与 `docs:check`（478 ops）PASS | 已完成 |
| **Batch B** | `dd5f1d27d`（`services/artifact-space.ts` 同步合入于 `0167f7378`） | `R-02`, `R-03`, `R-04`, `R-05`, `R-07`, `R-08` | `overlay typecheck` 0 错误；`check:i18n`（2 locales / 5852 keys）、`check:css-tokens`、`build:vite` PASS；`harness-slices-qr-ui-contracts.test.ts` **5 pass / 0 fail / 23 expects**；隔离端口 `17975` Node.js 可见 Chromium（`headless: false`）双语双主题 **11/11 截图**（`qr01`–`qr11`，`pageErrors: []`）全部由主协调器 `read_file` 人工视觉复核 PASS | 已完成 |
| **Ledger & Sync** | *(本提交)* | 回填台账与验证实证、拉取合流 `origin/main` 并完整 `.husky/pre-push` 推送 | `check:module-topology`（2047 modules / 0 static cycles / 0 server cycles / 0 dynamic cycles）、端口 `17971`/`17972`/`17975` 零残留、零凭据落盘 | 已完成 |

### 可见图形界面复验截图清单（隔离端口 `17975`，`headless: false`，全部人工逐张视觉复核 PASS）
- **`R-02`**：`qr01-en-dark-provider-untested.png`（`en-US` 深色：`Configured · Untested`）、`qr02-zh-light-provider-untested.png`（`zh-CN` 浅色：`已配置 · 未测试`）——自定义行与上方同步发现行均不再误报绿色「已连接」。
- **`R-03`**：`qr03-en-dark-dashboard-filtered.png`（`en-US` 深色 `1440×900` 展开态：`Overall summary (all 6 rows · unfiltered)`）、`qr04-zh-light-dashboard-filtered.png`（`zh-CN` 浅色 `1280×720` 展开态：`全局汇总（全部 6 条 · 不随筛选变化）`）。
- **`R-04`**：`qr05-en-dark-chart-dock-90.png`（`en-US` 深色 `1280×720` `90%` 紧凑，精确复现 `r168`）、`qr06-zh-light-chart-dock-100.png`（`zh-CN` 浅色 `1280×720` `100%`）——窄右栏 `Spring totals` 柱状图 6 城市 X 轴刻度清晰省略、零像素重叠。
- **`R-05`**：`qr07-en-dark-space-workspace-name.png`（`Workspace 01d243`）、`qr08-zh-light-space-workspace-name.png`（`工作区 01d243`）——Artifact Space 项目下拉与侧边栏完全一致，不再露出 36 位 UUID。
- **`R-07`**：`qr09-zh-light-question-history.png`（`zh-CN` 浅色）——历史提问展开面板单列呈现 `Spring` / `Winter` / `Shanghai` / `Paris` / `Boston`，彻底消除双列重复文案。
- **`R-08`**：`qr10-zh-light-schedule-model.png`（`zh-CN` 浅色）、`qr11-en-dark-schedule-model.png`（`en-US` 深色）——定时任务详情主行展示 `DeepSeek · DeepSeek V4.1 Flash`，次行辅以 `deepseek/deepseek-flash`。
