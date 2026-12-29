# Round 21 · Slices `DU`–`DX`（Ports 19211–19214）Astra 实机审计与单源根因优化方案

- **日期**：2026-12-29
- **工作区**：主工作目录 `D:\myhexin-local\opencorvus`（分支 `main`，禁止新建 worktree 或分支）
- **范围**：覆盖全部 4 路并行只读 Astra 实机审计切片（`DU`、`DV`、`DW`、`DX`），共复现并确认 **27** 项缺陷（2 项 P1、11 项 P2、6 项 P3、6 项中危 UI 缺陷、2 项低危 UI 缺陷）。

---

## 一、Recall（原始要求、硬约束与调查证据）

### 1.1 用户原始要求

> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 1.2 验收指标与硬约束

1. **主工作目录治理**：仅在 `D:\myhexin-local\opencorvus` 的 `main` 分支工作，保留全部现有及并发并行任务改动；共享多方文件（`experimental.ts`、`conversation.01-shell.css`、`en-US.json`、`zh-CN.json`、`specs/README.md`、`specs/records/2026-12/README.md`）仅合入并精确暂存本轮差异，严禁覆盖或混入无关修改。
2. **单事实源与架构纯洁性**：消除双源、后备路径（fallback）、旧协议兼容层、影子状态和未校验重放；所有大语言模型（Large Language Model，LLM）交互强制流式（`stream: true`，`nonStreamingCount === 0`）。
3. **测试与检查器纪律**：非用户界面（User Interface，UI）改动仅编写聚焦的正向契约测试，禁止以“不发生/不存在/不包含”为核心的负向测试；禁止新增、修改或运行任何 UI / 文档对象模型（Document Object Model，DOM）自动化测试。
4. **桌面端 UI 真实视觉验收**：使用 Windows Node.js 启动可见有头 Chromium（`headless: false`，`deviceScaleFactor: 1`），连接实时 `http://127.0.0.1:19215/ui` 与流式本地模拟服务（端口 `19225`），对每项 `DX` 修复截图并逐张人工高分辨率视觉复核。
5. **交付纪律**：通过全部受影响包的类型检查、拓扑/令牌/国际化/租约检查，提交范围清晰的 Git commit，执行 `git fetch origin && git merge --no-edit origin/main`，经完整 `.husky/pre-push` 推送至 `origin/main`（禁用 `--no-verify`），确认无残留监听端口。

### 1.3 四路只读 Astra 实机审计回执与人工视觉复核

| 切片 | 端口（服务/模拟模型） | 覆盖域 | 实机规模与流式校验 | 复现缺陷 | 原始审计报告 |
|---|---|---|---|---|---|
| `DU` | `19211` / `19221` | Continuous Goal、Mission/Draft/Skill、Panel/Gateway/Channel、Memory Organizer、QuickNotes + 3 次强杀冷重启 | 448 HTTP、9 Panel 服务器推送事件（Server-Sent Events，SSE）、163 SQLite（8/8 完整性+外键通过）、**137/137 `stream: true`** | 6（4 P2 / 2 P3） | `scratch/r21-slice-du/DU-audit.md` |
| `DV` | `19212` / `19222` | Expert Squads、Prompt Profiles、Worktree/Workspace/Sandbox/Rewind、Task Requirements/Acceptance/Artifacts、Subagent Worktree 隔离 + 2 次强杀冷重启 | 277 HTTP、1,697 SSE、194 SQLite（8/8 通过）、**210/210 `stream: true`** | 4（1 P1 / 3 P2） | `scratch/r21-slice-dv/DV-audit.md` |
| `DW` | `19213` / `19223` | 命令行接口（Command-Line Interface，CLI）本地与 `--attach`、Auth/Provider/Config 分层、递归自改进（Recursive Self-Improvement，RSI）Genome、Usage/Stats、语言服务协议（Language Server Protocol，LSP）、File/Search、Export/Import | 477 HTTP、184 CLI、20 软件开发工具包（Software Development Kit，SDK）、176 SQLite、**75/75 `stream: true`** | 9（1 P1 / 4 P2 / 4 P3） | `scratch/r21-slice-dw/DW-audit.md` |
| `DX` | `19214` / `19224` | 桌面端 Web UI 可见有头 Chromium（36 桌面组合、684 设置页签检查） | 483 张便携式网络图形（Portable Network Graphics，PNG）截图、6,873 浏览器请求、**140/140 `stream: true`** | 8（6 中危 / 2 低危） | `scratch/r21-slice-dx/DX-audit.md` |
| **合计** | `19211–19214` / `19221–19224` | 全链路无残留进程与端口泄漏 | **562/562 `stream: true`，`nonStreamingCount === 0`** | **27 项** | 全部 12 张 `DX-01`–`DX-08` 缺陷截图已高分辨率人工复核 |

已人工高分辨率审阅的 `DX` 缺陷证据截图（位于 `scratch/r21-slice-dx/shots/`）：
- `DX-01`：`branch-result.png`（确认“没有可提交的内容。”与下方“正在加载差异…”及“文件修改 · 3 条记录”同时出现）对比 `branch-settled.png`。
- `DX-02`：`find-collision.png`、`zh-find150.png`（确认 CodeMirror 查找框在 `1024×768` 150% 分栏下溢出右内边距，导致 `×` 关闭按钮覆盖输入文本 `2026`）。
- `DX-03`：`meta-bottom.png`（确认滚动至底部后最后一条消息的 `513 · Dec 29, 03:26 PM` 与操作图标被 `#solidChatComposer::before` 顶部渐隐层冲淡）。
- `DX-04`：`commit-staged-ready.png`、`zh-commit-drawer.png`（确认工具栏实心主按钮 `✓ Commit`/`✓ 提交` 关闭抽屉，与表单内同名实心提交按钮语义冲突）。
- `DX-05`：`cmd-150.png`（确认命令面板键盘选中项的路径副文与 `Ctrl+2` 快捷键对比度不足）。
- `DX-06`：`stash-placeholder.png`、`branch-placeholder.png`（确认暗色主题 `.dock-input` 占位文本回退浏览器默认灰，对比度偏低）。
- `DX-07`：`git-review.png`（确认会话变更摘要显示英语复数错误 `1 files · 3 records`）。
- `DX-08`：`doc-detail.png`、`doc-pop.png`（确认产物空间文档摘要在 140 字符处生硬截断为 `Check East and North M`，无词边界处理与省略号）。

### 1.4 共享机制横向审计与文件洁净度分类

按 `AGENTS.md` 第一节对调度、租约、恢复、并发、配置校验及搜索过滤执行横向审计：
1. **记忆整理器租约（`DU-03` 横向审计）**：`memory/global-user-memory*.ts`（10 分钟租约）与 `memory/project/contracts.ts` + `memory/project/lease.ts` + `memory/project-memory-organizer.ts`（15 分钟租约）存在完全相同的共享根因——`organizerLease` 未绑定 `runtime_process` 进程实例标识（`ownerOccurrenceID`），冷重启后无法借助操作系统（Operating System，OS）进程存活观测（`engine/process-liveness.ts`）立即回收死进程遗留租约。本次共享同一进程存活判定 helper 一次性根治全局与项目两套记忆整理器，并在服务启动恢复阶段主动回收死进程租约。
2. **Worktree 所有权与子代理清理（`DV-01` 横向审计）**：`session/subagent-worktree-cleanup.ts` 删除整个 `subagent-worktree-*` 临时父目录时既未通过 `Project.removeSandbox` 注销项目 `sandboxes` 记录，又令 `engine/ownership.ts:strictIdentity` 在 `fs.realpath(path.dirname(requested))` 上抛出 `ENOENT`，进而阻断同一项目下所有无关托管 Worktree 的 `reset` 与 `DELETE`。根治同时修复清理注销（保留历史会话目录溯源）与缺失路径向上追溯最近存在祖先目录的物理身份观测。
3. **存储配置损坏与补丁非法区分（`DW-05` 横向审计）**：`PATCH /config` 与 `PATCH /global/config` 存在相同的捕获缺陷——`config/file.ts` 在加载旧文件（`parseStoredLayer`）与校验合并候选（`parseSourceLayer`）两阶段都抛出 `Config.InvalidError`，路由层一刀切降级为 HTTP 400。根治在 `config/file.ts` 将合并候选的 schema 失败包装为 `ConfigCandidateValidationError`（HTTP 400），而旧文件损坏的 `Config.InvalidError` 直通 `server/error-handler.ts` 返回 HTTP 409，同时统一 `PATCH /config` 与 `PATCH /global/config`。
4. **共享文件并发边界审计（`git status --short`）**：
   - **洁净文件（直接修改与整文件暂存）**：`control/message.ts`、`control/message-schema.ts`、`channel/ingress/schema.ts`、`util/unicode-schema.ts`、`tool/panel/sessions.ts`、`server/routes/gateway.ts`、`server/routes/panel.ts`、`memory/global-user-memory-facts.ts`、`memory/global-user-memory.ts`、`memory/project/contracts.ts`、`memory/project/lease.ts`、`memory/project-memory-organizer.ts`、`session/subagent-worktree-cleanup.ts`、`session/subagent-worktree.ts`、`engine/ownership.ts`、`server/health.ts`、`server/routes/global.ts`、`cli/cmd/serve-impl.ts`、`engine/host-recovery.ts`、`workbench/board.ts`、`expert-squad/prompt-profile-resolver/catalog.ts`、`server/routes/squad-reads.ts`、`server/error-handler.ts`、`engine/git.ts`、`provider/removal.ts`、`server/routes/global-provider-routes.ts`、`server/routes/provider.ts`、`scheduler/automation/targets.ts`、`scheduler/automation/recurring.ts`、`cli/execution/run.ts`、`file/ripgrep.ts`、`config/file.ts`、`server/routes/config.ts`、`server/routes/rsi.ts`、`usage/session-stats.ts`、`cli/cmd/stats.ts`、`cli/error.ts`、`cli/cmd/resume.ts`、`cli/cmd/run.ts`、`cli/cmd/export.ts`、`cli/execution/export.ts`、`artifact-space/classify.ts`，以及 Overlay 侧 `changes-controller.ts`、`vcs-commit-controller.ts`、`VcsCommitForm.tsx`、`ChangesPanel.tsx`、`FileChangesView.tsx`、`code-editor-theme.ts`、`cmdk.css`、`editor-review.css`。
   - **并行任务已有未提交改动、但目标行完全不重叠的共享文件（仅精确合入与精确暂存本轮差异）**：
     - `packages/opencorvus/src/server/routes/experimental.ts`（并行任务修改 L32–125 `WorkspaceRoutes`；本轮 `DU-04` 仅修改 L503–720 项目记忆路由）。
     - `packages/overlay/src/styles/surfaces/conversation.01-shell.css`（并行任务修改 L86–115；本轮 `DX-03` 仅修改 L29 `.chat-scroll` 底部内边距）。
     - `packages/overlay/src/i18n/en-US.json`、`packages/overlay/src/i18n/zh-CN.json`（仅增补 `diff.commit.close*` 与 `files.file_count`/`files.record_count` 键并更新 `files.recorded_files_and_records`）。
     - `specs/README.md`、`specs/records/2026-12/README.md`（仅追加本轮记录索引）。
   - **OpenAPI 同步注意**：因 `experimental.ts` 与 `vcs.ts` 当前存在并行任务未提交的路由变更，若提交前二者仍未提交，将只把本轮自身路由的 OpenAPI 变更精确同步，绝不混入并行任务的未提交接口定义。

---

## 二、27 项单源根因优化设计

| 编号 | 级别 | 根因与单源修复落点 |
|---|---|---|
| `DU-01` | P2 | `control/message.ts` `resolveReusableSession` 仅对 `panel && !taskID` 解析显式 `sessionID`，导致 Gateway 及含 `taskID` 的显式 `sessionID` 被静默丢弃并新建会话。修复：对 `panel` 与 `gateway` 统一解析并校验显式 `sessionID`（归档/跨项目/已删除/Mission 均走同一校验契约，有效会话直接复用）；在 `control/message-schema.ts` 拒绝空白或同时绑定冲突目标的非法组合。 |
| `DU-02` | P2 | `tool/panel/sessions.ts` 的 `create_session` 忽略 `panelUIRequestContext(ctx)?.requestID`，改用已存在的 `Session.createWithRequestID` 单源幂等事务；同时在 `server/routes/gateway.ts` 声明 `SessionCreateReplayConflictError`（409）与 `ProjectConversationCreationUnavailableError`（410）。 |
| `DU-03` | P2 | 新增共享 `memory/organizer-lease.ts` 封装 `joinProcessLiveness` / `observeProcessLiveness`；为全局记忆与项目记忆 `organizerLease` 增补可选 `ownerOccurrenceID`（向后兼容旧库）；在整理器加锁前及服务冷启动恢复时，仅当 OS 确证原进程已死亡（`dead_or_reused`）时原子回收租约并重新驱动整理。 |
| `DU-04` | P2 | 在 `server/routes/experimental.ts` 全部 6 个 `/project-memory*` 路由统一接入 `.strict()` 查询校验、`HttpEmptyQuery` 与 `validateEmptyOptionalJsonBody`（并声明 `...errors(400)`），与 `server/routes/global-memory.ts` 保持单源契约一致。 |
| `DU-05` | P3 | 在 `util/unicode-schema.ts` 提供共享 `wellFormedUnicodeString()`，覆盖 `control/message-schema.ts` 与 `channel/ingress/schema.ts` 全部用户输入/标识/附件字符串字段，在指纹与持久化前统一拒绝孤立 UTF-16 代理项（返回 400）。 |
| `DU-06` | P3 | 提取共享 `ControlMessageErrorResponses`（含 400/404/409/410/502，声明 `ControlMessageOwnerDeletedError` 与 `ControlExecutionInterruptedError`），由 `panel.ts` 与 `gateway.ts` 共同消费。 |
| `DV-01` | P1 | ① `subagent-worktree-cleanup.ts` 清理临时目录后注销项目 `sandboxes` 中对应死路径（通过 `Project.removeSandbox`）；② `engine/ownership.ts:strictIdentity` 在路径缺失（`ENOENT`）时沿祖先向上定位最近存在的物理目录以构造确定性 `status: "missing"` 身份，非 `ENOENT` 错误仍 fail-closed 抛出 `ObservationError`。 |
| `DV-02` | P2 | ① 在 `server/health.ts` 建立单一启动恢复状态投影（`recordStartupRecoveryState` / `markProjectRecoveryConverged`），`serve-impl.ts` 启动恢复失败时标记 `healthy: false` 并暴露结构化 `startupRecovery` 失败详情，并在后台按有界退避重试收敛后自动恢复 `healthy: true`；② 在 `workbench/board.ts` 结合 `SessionPromptOwner.observeCurrent` 观测活跃流式会话的进程存活状态，已死旧进程持有者不再投影为 `"Task is actively progressing"`，而如实呈现等待恢复状态。 |
| `DV-03` | P2 | `expert-squad/prompt-profile-resolver/catalog.ts` 在 `settingsDetail` / `catalogInspection` 遇到并发库存代数变更时执行有界重试（最多 4 次）以读取一致快照；持续并发冲突时抛出具名 `ExpertSquadCatalogConflictError`（在 `error-handler.ts` 映射为 HTTP 409 并在 `squad-reads.ts` 声明），杜绝未类型化 500 `UnknownError`。 |
| `DV-04` | P2 | 在 `engine/git.ts:beginCheckpointRequest` 中，校验 `task_id`、`stage`、`operation_key` 及规范化 `effectInput` 一致性必须先于返回已有 `outcome`，消除过时历史切换捷径；参数冲突时抛出具名 `GitCheckpointInputConflictError`，绝不复发第二次 Git 写入或返回相反裁决的旧 SHA。 |
| `DW-01` | P1 | 在 `provider/removal.ts` 提交删除前检查最新未墓碑化的活跃自动化定义（`AutomationTable`）；若移除目标作用域（`global` 或 `project`）会使任一活跃自动化绑定变为不可解析，则在提交任何配置修改前拒绝并抛出 `ProviderInUseByAutomationError`（HTTP 409），同步在 `error-handler.ts`、`global-provider-routes.ts`、`provider.ts` 声明。 |
| `DW-02` | P2 | 在 `scheduler/automation/targets.ts` 解析 `global` 目标时，先执行 `GlobalConversationService.preflight` 校验模型与参数；若预检失败则不调用 `GlobalCreationAllocation.reserve/materializeProject`，返回携带预检错误的目标供 `recurring.ts` 记录 `target_project_id: null` 的终态失败运行记录，杜绝幽灵空项目泄漏。 |
| `DW-03` | P2 | `POST /session` 与 `POST /session/provision` 已由服务端负责 `Instance.ensureRegistered()`；将 `cli/execution/run.ts` 的 `withTarget` 统一传递 `{ persistRegistration: false }`，使本地运行在文件/附件/模型预检失败时零项目持久化。 |
| `DW-04` | P2 | 在 `file/ripgrep.ts` 复用 `FileIgnore.searchFilter` 作为列表、文本搜索（`searchHost`）、候选枚举（`hostCandidates`）与单文件匹配（`matchExplicitFileAgainstGlobs`）的单一过滤实现，消除正向 `--glob` 覆盖 `.gitignore` 的行为，并保留无效 glob 的 `InvalidQueryError`（HTTP 400）校验。 |
| `DW-05` | P2 | 在 `config/file.ts` 区分存储层解析（保留 `Config.InvalidError` → HTTP 409）与补丁合并候选校验（转换为 `ConfigCandidateValidationError` → HTTP 400）；移除 `server/routes/config.ts` 与 `server/routes/global.ts` 对 `Config.InvalidError` 的错误 400 拦截，并在 409 响应中显式声明 `ConfigInvalidError`。 |
| `DW-06` | P3 | 在 `server/routes/rsi.ts` 的 `validator` 中按字段是否存在（`!Object.hasOwn(data, "expected")` 且 Zod 报缺失）区分 428 `deployment_precondition_required` 与 400 `invalid_request`，消除 `false`/`0`/`""`/`null` 被误判为缺失的真值分歧；对 `projectID` 应用同样严格的存在性判断。 |
| `DW-07` | P3 | 在 `server/routes/rsi.ts` 的 `GET /logs` 与 `GET /events` 当传入 `projectID` 时复用 `resolveContextualProjectID` 校验项目已注册，统一全部 6 个 `/global/rsi/*` 与 `/gateway/rsi/*` 读取路由对未知 `projectID` 返回 404 `project_not_found`。 |
| `DW-08` | P3 | 在 `usage/session-stats.ts` 同一事务与会话/时间窗口内统计 `ProviderUnmeasuredAttemptTable`，向 `UsageStats.summarize` 传入按服务商/模型维度的中断未计量计数并在 `summary` 上透出 `unmeasuredInterruptedAttempts`；在 `cli/cmd/stats.ts` 的概览与模型分段单独展示“Unmeasured attempts / 未计量尝试”。 |
| `DW-09` | P3 | 在 `cli/error.ts` 提供单源 `assertCanonicalCliSessionID`（抛出 `CliValidationTypeError`），统一接入 `resume`、`fork`、`export`（命令层与 `exportSession`）和 `run --session`/`--resume`，消除跨子命令错误类型与结构漂移。 |
| `DX-01` | Medium | 在 `vcs-commit-controller.ts` 接入 `reviewLoading` 并透出 `scopeLoading()`，`changes-controller.ts` 传入 `resolvedVcsGroups.loading`，`VcsCommitForm.tsx` 在加载中隐藏 `"nothing_to_commit"` 空提示，消除刷新差异期间的矛盾文案。 |
| `DX-02` | Medium | 在 `code-editor-theme.ts` 为 `.cm-panel.cm-search` 设置 `position: "relative"`、`boxSizing: "border-box"`、`maxWidth: "100%"`，为 `.cm-panel.cm-search .cm-textfield` 设置 `minWidth: "0"`、`maxWidth: "100%"`，防止窄分栏下输入框覆盖右侧 `×` 关闭按钮。 |
| `DX-03` | Medium | 在 `conversation.01-shell.css` 将 `.chat-scroll` 底部内边距由 `var(--conversation-composer-block-size)` 修正为 `calc(var(--conversation-composer-block-size) + var(--conversation-edge-fade-size))`，与 `scroll-padding-block-end` 对齐，确保底端消息时间戳完全越过渐隐遮罩。 |
| `DX-04` | Medium | 在 `ChangesPanel.tsx` 当提交抽屉打开时，将顶部切换按钮降级为 `variant="outline"` + `tone="neutral"`，切换图标为 `"close"` 并显示明确关闭文案（`diff.commit.close`：“Close commit” / “收起提交”），保证全界面仅有一个实心主按钮执行提交。 |
| `DX-05` | Medium | 在 `cmdk.css` 为 `[data-highlighted]` / `[data-selected]` 行的 `.cmdk-item-hint`、`.cmdk-item-project-path`、`.cmdk-item-shortcut`、`.cmdk-item-draft` 提升文字颜色至 `var(--text-soft)`，使选中行辅助信息在明暗主题下均高于 4.5:1 对比度。 |
| `DX-06` | Medium | 在 `editor-review.css` 为 `.dock-input::placeholder` 显式设置 `color: var(--text-muted); opacity: var(--ui-opacity-full);`，解决暗色 Stash/Branch 输入框回退浏览器低对比度默认占位符问题。 |
| `DX-07` | Low | 在 `en-US.json` / `zh-CN.json` 新增 `files.file_count` 与 `files.record_count` 复数词条并将 `files.recorded_files_and_records` 调整为 `"{{files}} · {{records}}"`，`FileChangesView.tsx` 通过 `tc()` 组合生成单复数正确的 `"1 file · 3 records"` / `"1 个文件 · 3 条变更记录"`。 |
| `DX-08` | Low | 在 `packages/opencorvus/src/artifact-space/classify.ts` 用代理项安全、词边界感知的 `truncateDocumentSummary` 替换裸 `.slice(0, 140)`，消除半词残留并附加 `…` 省略号。 |

---

## 三、验证与验收计划

1. **后端与逻辑正向契约测试**：
   - 新增 `packages/opencorvus/test/round21-slices-du-dw-remediation.test.ts`（正向契约测试覆盖 `DU-01`–`DU-06`、`DV-01`–`DV-04`、`DW-01`–`DW-09`、`DX-08`）。
   - 新增 `packages/overlay/test/round21-dx-contracts.test.ts`（纯 TypeScript 状态/国际化逻辑测试，绝不含 DOM/组件/Playwright 断言）。
   - 回归直接相关的既有单元测试（memory、subagent-worktree、ownership、git checkpoint、provider removal、automation、ripgrep、config、rsi、usage、CLI）。
2. **静态与工程门禁**：
   - `packages/opencorvus` / `packages/overlay` / `packages/sdk/js` TypeScript 类型检查
   - `check:i18n`、`check:css-tokens`、`check:module-topology`、`check:package-topology`、`check:architecture-index`、`check:control-lease-owners`、`generate-website-boundary.ts --check`
   - `bun run --cwd packages/overlay build` 与 `check:renderer-surface`
   - 若修改了路由 OpenAPI 声明，按本轮净增量同步验证 `api:routes-check` 与 `docs:check`。
3. **真实可见有头 Chromium 视觉复核（端口 `19215` / `19225`）**：
   - 使用 Windows Node.js Playwright（`headless: false`，`deviceScaleFactor: 1`，`--force-device-scale-factor=1`）驱动实时 `/ui`，验证 `DX-01`–`DX-08` 全部修复并捕获修复后 PNG 截图，逐张高分辨率人工视觉复核通过，确认 `nonStreamingCount === 0` 且端口归零。

---

## 四、交付与验证回执

### 4.1 正向契约测试与既有回归测试

- **Round 21 后端正向契约套件**（`packages/opencorvus/test/round21-slices-du-dw-remediation.test.ts`）：**11 pass / 0 fail**（85 `expect()` 断言），覆盖 `DU-01`–`DU-06`、`DV-01`–`DV-04`、`DW-01`–`DW-09` 与 `DX-08`（`DW-03` 同期由并行提交 `7118e09d0` 在 `cli/execution/run.ts` 落盘同一单源修复 `{ persistRegistration: false }`）。
- **Round 21 Overlay 纯逻辑契约套件**（`packages/overlay/test/round21-dx-contracts.test.ts`）：**1 pass / 0 fail**（10 `expect()` 断言，零 DOM/组件/Playwright 自动化断言），验证 `DX-04` 与 `DX-07` 双语词条与单复数逻辑。
- **直接相关既有回归套件**（`orchestrator-control-message`、`ownership-occurrence`、`round20-w108-storage-memory-rsi-provider`、`file/ripgrep-protocol`、`memory/project-memory-lease-settlement`、`rsi/event-feed`、`usage/session-stats`、`usage/usage-stats`、`engine-git-checkpoint-ownership`、`session/subagent-worktree`）：全部本轮改动触及用例均通过（无一功能回退）。

### 4.2 类型检查、工程门禁与构建回执

- `packages/overlay` TypeScript 类型检查：`0` 错误（`OV_TC=0`）
- `packages/sdk/js` TypeScript 类型检查：`0` 错误（`SDK_TC=0`）
- `packages/opencorvus` TypeScript 类型检查：本轮 42 处改动文件中唯一报错 `src/config/file.ts:160` 已修复归零（其余报错来自并行任务文件，且 `79fc619a3` 已修复 `acp/agent.ts`）
- `packages/overlay` `check:i18n`：通过（2 语言，6,105 顶层键）
- `packages/overlay` `check:css-tokens`：通过（15,703 引用，138 样式表，996 TS/TSX 文件）
- `packages/overlay` `build`（Vite 生产构建 + `check:renderer-surface`）：通过（`1 assignment, 1 declared global`）
- `check:module-topology`：通过（2,163 模块，12,943 静态边，0 静态环，0 服务环，11 clean imports 通过）
- `check:package-topology`：通过（10 workspace 包，0 环）
- `check:architecture-index`：通过（21 架构文档，100 本地 Markdown 目标校验通过）
- `check:control-lease-owners`：通过（21 owners，23 acquire sites，全部已声明，零新增）
- `packages/opencorvus/script/generate-website-boundary.ts --check`：通过（87 声明，11 运行时导出，0 变更）

### 4.3 真实可见有头 Chromium 桌面端视觉复核（端口 `19215` / `19225`）

运行脚本 `scratch/verify-ui-r21.mjs`（Windows Node.js Playwright 1.65.2，`headless: false`，`deviceScaleFactor: 1`，`--force-device-scale-factor=1`），实机直连 `http://127.0.0.1:19215/ui` 与严格流式模拟服务 `127.0.0.1:19225`（**`streamingCount: 21`, `nonStreamingCount: 0`**, `pageErrors: []`，退出码 `0`），所有 10 张修复后 PNG 截图均已人工高分辨率复核通过：

| 缺陷编号 | 复核场景与测量结果 | 人工高分辨率复核截图 |
|---|---|---|
| `DX-01` | `zh-CN` 暗色 `1024×768` 150% 脏树切换 `main → release/v21`，`MutationObserver` 全程及刷新期间（`正在加载差异...` 截屏可见）零出现“没有可提交的内容。” | `scratch/r21-ui-verify/shots/dx01-zh-branch-settled.png` |
| `DX-02` | `zh-CN` 暗色 `1024×768` 150% 分栏停靠 + Markdown 分栏查找 `A desktop release for 2026`，输入框与 `×` 关闭按钮 `overlapX: 0`，间距 `28.5px`，右端命中 `INPUT[name="search"]` | `scratch/r21-ui-verify/shots/dx02-zh-find-150.png` |
| `DX-03` | `en-US` 亮色 `1280×720` 100% 滚动到底端，`paddingBottom: 164px`，末条时间戳与操作图标完全位于渐隐带上方（`clearanceAboveFade: 227.78px`），无任何冲淡 | `scratch/r21-ui-verify/shots/dx03-en-meta-bottom.png` |
| `DX-04` | 双语打开提交抽屉后顶栏切换按钮降级为中性描边 `× Close` / `× 收起`，全界面仅保留 1 个提交按钮（`changes-commit-submit`） | `dx04-en-commit-drawer.png`、`dx04-zh-commit-drawer.png` |
| `DX-05` | `zh-CN` 暗色 `1024×768` 150% 命令面板 `Ctrl+K` 键盘选中项辅助文字升级为 `var(--text-soft)`（`rgb(161, 161, 170)`，与 11% 高亮底色复合对比度 `4.64:1 >= 4.5:1`） | `scratch/r21-ui-verify/shots/dx05-zh-cmdk-150.png` |
| `DX-06` | `zh-CN` 暗色 `1024×768` 150% 分支与储藏 `.dock-input` 占位符显式使用 `var(--text-muted)`（`opacity: 1`），对比度分别达 `5.87:1` 与 `5.25:1` | `dx06-zh-branch-placeholder.png`、`dx06-zh-stash-placeholder.png` |
| `DX-07` | `en-US` 亮色审阅会话标签页对单文件多记录正确呈现单复数 `1 file · 4 records` | `scratch/r21-ui-verify/shots/dx07-en-session-plural.png` |
| `DX-08` | `/space/artifacts` API 与产物空间视图文档摘要在词边界整洁截断并附省略号 `…Check East and North…`，无残余半词 `M` | `scratch/r21-ui-verify/shots/dx08-zh-doc-inspector.png` |

- **端口清理校验**：验证结束后 `19211–19215` 与 `19221–19225` 全部 10 个端口监听计数 `LISTEN_COUNT=0`。
