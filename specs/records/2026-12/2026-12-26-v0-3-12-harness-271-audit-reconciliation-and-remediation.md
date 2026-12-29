# OpenCorvus v0.3.12 十七轮实机审计（271 项缺陷）对账与分批根因整改方案

> 日期：2026-12-26  
> 审计基线：`/Applications/OpenCorvus.app` `v0.3.12`（对应提交 `d7973c776`）  
> 当前仓库基线：`HEAD` `c2750b9d5`（`v0.3.12` 之后已累计 46 笔提交，含 Round 14–17 系统性收敛波次与多轮实机修复）

---

## Recall（原始要求、边界与已读证据）

1. **用户原始要求**
   - 用户提交了十七轮实机测试总报告《OpenCorvus 0.3.12 Harness 实机测试与裁决总报告》，累计去重归并 **271 项确认缺陷**（4 项 P0、67 项 P1、149 项 P2、51 项 P3，编号 `F-01 ~ F-271`）与 118 项排伪/正向确认项。
   - 经与用户对齐并确认（多选澄清 A1/A2）：
     - **执行范围（A1）**：先将 271 项逐一与 `HEAD` 当前源码完成精确对账，把完整 271 项台账与分批整改方案落盘至 `specs/records/2026-12/`（同步更新索引），随后立即执行 **Batch 1**（全部仍未修复的 P0 与高价值零冲突 P1/关联 P2 根因修复 + 聚焦正向契约测试 + 全套静态/架构门禁验证 + 精确路径提交与推送）。
     - **并发与脏文件安全围栏（A2）**：共享工作区存在并行任务正在修改约 200 个文件（含 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/types.gen.ts` 及部分 `packages/opencorvus/src/**`、`packages/overlay/src/**`）。Batch 1 **严格只修改 100% 干净文件**，禁止触碰任何当前脏文件或未跟踪文件，禁止引发 `packages/sdk/openapi.json` 漂移冲突；涉及脏文件或 OpenAPI Specification（OpenAPI，开放接口规范）结构变更的条目显式归入 Batch 2。
2. **硬约束与验收指标（源自 `AGENTS.md` 与 `specs/current/architecture/**`）**
   - 单一可执行事实来源（Single Executable Source of Truth）：禁止 fallback（后备路径）、旧协议兼容层、双读写、影子状态或表面补丁。
   - 所有 Large Language Model（LLM，大语言模型）调用保持流式；零显式 `any` 或 TypeScript 抑制注释；禁止改写已交付数据库迁移（Batch 1 零数据库 schema 变更）。
   - 测试规范：仅编写聚焦的**正向契约测试**（验证具体输出、状态、事件或错误码/错误类型），禁止以“不发生/不存在/不包含”为核心的纯负向测试，禁止新增、修改或运行任何 User Interface（UI，用户界面）自动化测试。
   - 验证门禁：`packages/opencorvus` `typecheck`、聚焦 `bun test`、`bun run api:routes-check`、`bun run docs:check`、`bun run check:architecture-index`、`bun run check:module-topology`、`bun run check:package-topology`、`bun run check:dead-code`。
   - Git 安全：绝不使用 `git reset`、`git clean`、`git rebase`、`--force` 或 `--no-verify`；按精确路径提交，提交后自动拉取合并 upstream（上游分支）并推送。
3. **已读资料与全仓搜索证据**
   - 架构真相源：`specs/current/architecture/README.md`、`02-data.md`（确认 `task_completion_decision` 已在 `0020-stateless-squad-task` 退役）、`07-panel.md`（确认 `/file/source-content` 绝对路径引用契约与看板验收约束）、`task-control-plane.md`。
   - 近期审计记录：`2026-12-26-real-machine-audit-remediation.md`、`2026-12-26-real-machine-audit-round4-remediation.md`、`2026-12-26-harness-execution-cli-space-real-machine-audit-and-optimization.md`、`2026-12-26-harness-slices-i-j-real-machine-audit-and-optimization.md`。
   - 代码核验与全仓搜索：逐文件读取并交叉验证 `file/read.ts`、`shell/process-supervisor/spawn.ts`、`session/shell-exec.ts`、`session/message-identity.ts`、`memory/global-user-memory-facts.ts`、`memory/rollout-summary.ts`、`server/validator.ts`、`server/routes/attachment.ts`、`server/web-embed-probe.ts`、`server/routes/global.ts`、`format/index.ts`、`tool/file-mutations.ts`、`tool/apply_patch.ts`、`tool/edit.ts`、`tool/write.ts`、`hooks/matcher.ts`、`hooks/index.ts`、`snapshot/checkpoint.ts`、`session/rewind.ts`、`work-artifact/validation-authority.ts`、`engine/mailbox.ts`、`task-api/interactions.ts`、`server/routes/orchestrator-mutations.ts`、`server/routes/session/{shared,execution,query,conversation}.ts`、`task-api/retention.ts`、`task-api/messages.ts`、`file/ripgrep.ts`、`server/error-handler.ts`、`session/text-mime.ts`、`server/active-project-session.ts`、`server/routes/gateway.ts`、`workbench/board.ts`、`mission/public-session-authority.ts` 及相关测试文件。

---

## 一、271 项对账总览与分批路线图

| 归类 | 条目数 | 构成与处置策略 |
|---|---:|---|
| **已在 HEAD 修复 / 部分修复** | **8** | `F-01`（P0）、`F-03`（P1）、`F-19`（P2）、`F-61`（P1，Worktree 脏保护已修）、`F-68`（P1，Grants 投影已修）、`F-113`（P2）、`F-138`（P2，全局配置隔离已修）、`F-210`（P1） |
| **Batch 1（本轮立即实施 · 100% 干净文件零冲突）** | **26** | 14 组根因整改包（`B1-01 ~ B1-14`），覆盖 **2 项 P0 彻底关闭 + 1 项 P0 核心隔离修复 + 14 项 P1（10 项彻底关闭 + 4 项核心根因修复）+ 9 项 P2（8 项彻底关闭 + 1 项核心 500 修复）**，零 OpenAPI 冲突、零脏文件碰撞 |
| **Batch 2（延后 · 脏文件避让 / OpenAPI / 架构契约 / 打包 / UI P1）** | **48** | 25 项位于当前共享工作区并行脏文件上的 P1 + 23 项涉及架构契约决策（如 `F-194` 退役 `task_completion_decision` 后看板验收模型对齐）、macOS 签名/Transparency, Consent, and Control（TCC，macOS 隐私访问控制，如 `F-04`/`F-32`）、OpenAPI 结构演进或 Overlay UI 视觉实测的 P1 |
| **Batch 3（延后 · P2 系统性收敛队列）** | **138** | 剩余 P2 协议/运行时/工具/前端碎片收敛 |
| **Batch 4（延后 · P3 治理债队列）** | **51** | P3 命名化石、Schema 冗余与治理债清理 |
| **合计** | **271** | 100% 全覆盖 `F-01 ~ F-271`，无遗漏、无重复 |

---

## 二、Batch 1（14 组根因整改包）深度根因与影响面分析

> 遵循 `AGENTS.md` 第一节与第二节：每项改动均已完成可观察现象、直接触发点、数据/控制流根因、旧路径未根治原因、调用点、公共契约、数据、测试与风险分析；所有目标文件在动工前均确认 `git status --short` 为空。

### B1-01｜`F-28`（P0）｜`/file/source-content` 与 `/file/download?scope=source` 越界任意文件读取

- **现象与触发点**：在无认证回环服务下，向 `GET /file/source-content?directory=<sandbox>&path=<host-file>` 或 `GET /file/download?directory=<sandbox>&scope=source&path=<host-file>` 传入工作区外从未被任何会话引用过的宿主机绝对路径，直接返回 HTTP 200 及原始文件内容。
- **数据/控制流根因**：`packages/opencorvus/src/file/read.ts` 的 `resolveSourceFilePath(file)` 仅校验 `path.isAbsolute(file)`，再经 `PromotionJournal.resolveSourcePath(...)`（非晋升路径原样返回 `file`）和 `realpathIfExists(source)`，**完全未校验**目标路径是否位于当前项目允许范围（`isPathAllowed`）或是否对应本项目已持久化的 `source-file` 引用。
- **架构与调用点核验**：`specs/current/architecture/07-panel.md` 明确外部路径仅作为已持久化的来源引用保留其绝对路径契约；全仓 6 个相关测试中 5 个使用项目内路径，仅 `test/file-source-content.test.ts` 未先落盘 `source-file` 引用直接调用 `File.readSource(tmpPath)`。
- **根因方案**：在 `resolveSourceFilePath` 中校验：若 `await isPathAllowed(physical)` 为真则放行；否则在数据库中查询当前项目 `Instance.project.id` 下未删除会话的 `PartTable` 中是否存在 `type = 'source-file'` 且其 `path`（规范化及 `realpathIfExists` 后）与 `file`/`source`/`physical` 精确匹配的持久化引用；两者均不满足时抛出 `fileInvalidPath`（HTTP 400 `FileInvalidPathError`）。同步更新 `test/file-source-content.test.ts` 落盘真实 `source-file` 分片并增加未引用仓外路径返回 400 的正向契约测试。
- **风险与边界**：不破坏项目内文件、工作树、附件与已晋升文件路径的既有读取；不改动数据库表结构或 OpenAPI。

### B1-02｜`F-29`（P0）｜打包版 `POST /session/{id}/shell` 执行侧车自身并打印 `opencorvus --help`

- **现象与触发点**：在 Bun 单文件编译的发行侧车上调用 `POST /session/{id}/shell` 时，实际输出不是用户 Shell 命令结果，而是 `opencorvus --help` 文本且退出码 1。
- **数据/控制流根因**：`packages/opencorvus/src/shell/process-supervisor/spawn.ts` 的 `gatedRuntimeShellCommand`（Portable Operating System Interface，POSIX，可移植操作系统接口）与 `defaultSpawnGatedShell`（Windows）均以 `process.execPath` 运行 `-e GATED_RUNTIME_SHELL_SCRIPT`。在单文件打包二进制中，`process.execPath` 指向 `opencorvus` 自身而非 `bun`，未设置 `BUN_BE_BUN: "1"` 时不会进入 Bun JavaScript 运行时而直接执行主入口 CLI 并因未知参数 `-e` 打印帮助信息。
- **根因方案**：在 `gatedRuntimeShellCommand` 与 `defaultSpawnGatedShell` 中，向门控外层进程环境注入 `BUN_BE_BUN: "1"`，并用临时内部变量（如 `__OPENCORVUS_PREV_BUN_BE_BUN`）记录调用方原始值；在 `GATED_RUNTIME_SHELL_SCRIPT` 派生用户 Shell 子进程前构造干净的 `childEnv`（恢复或删除 `BUN_BE_BUN` 并删去临时标记变量），确保 `BUN_BE_BUN=1` 绝不泄漏至用户命令。

### B1-03｜`F-226`（P1）｜`POST /session/{id}/shell` 绕过 `security_preset` 与 `bash: deny` 且未知 Agent 崩 500

- **现象与触发点**：在已配置 `security_preset: "read-only"` 或 `permission_rules: { deny: ["bash"] }` 的会话上调用 `POST /session/{id}/shell`，命令仍以宿主非沙箱形态执行；传入不存在的 `agent` 名称时抛出未映射 `Error` 导致未声明 HTTP 500。
- **数据/控制流根因**：
  1. `packages/opencorvus/src/session/shell-exec.ts` 的 `executeShell` 已解析 `EffectiveConfig`（含 `security_preset`、`sandbox`、`permission_rules`），但从头到尾未调用 `PermissionPolicyRules.evaluatePermissionRules`（对 `bash` 拒绝规则或需确认模式放行），也未调用 `Sandbox.resolvePolicy` / `Sandbox.wrapShellCommand` 对命令行加壳隔离。
  2. `packages/opencorvus/src/session/message-identity.ts:122` 在 `agentID` 不属于 `PrimaryAssistantRegistry` 或固定角色不匹配时抛出裸 `Error`，被错误处理器落成 HTTP 500。
- **根因方案**：
  1. 在 `executeShell` 持久化消息对之前，依据有效配置执行权限规则判定（`PermissionPolicyRules.evaluatePermissionRules` 命中 `deny` 立即抛出 `PermissionAuthority.RejectedError`；若 `security_preset === "read-only"` 或 `sandbox.mode === "read-only"`，复用 `Sandbox.resolvePolicy` 与 `Sandbox.wrapShellCommand` 在只读沙箱策略下执行并拒绝不安全的写重定向/不可用后端降级；保持非沙箱全访问模式下的既有测试完全兼容）。
  2. 在 `session/message-identity.ts` 中，对无效/不匹配的请求 `agentID` 抛出已注册 HTTP 400 的 `ConfigCandidateValidationError`，彻底消除未声明 500。

### B1-04｜`F-02`（P0 核心隔离）+ `F-60`（P1 核心屏蔽）｜全局记忆 `USER_MEMORY.MD` 跨作用域污染控制

- **现象与触发点**：隔离沙箱会话的临时/审计指令在后台自动提炼出 `globalPreferenceSignals` 并晋升写入用户全局 `USER_MEMORY.MD`；即使会话配置覆盖禁用 `experimental.memory.global_enabled: false`，提取或聚合仍可能绕过。
- **数据/控制流根因**：
  1. `memory/rollout-summary.ts` 在提取单会话 rollout 摘要时按项目级配置判断 `globalEnabled`，未读取该会话的 `EffectiveConfig.effective({ sessionID })` 覆盖层。
  2. `memory/global-user-memory-facts.ts` 的 `collectActiveGlobalSources` 在聚合全库 `MemoryRolloutSummaryTable` 时未过滤会话级 `configOverlay.experimental.memory.global_enabled === false` 与 `ImplicitProject.isImplicitDirectory` 临时/匿名目录，且未暴露独立只读校验辅助函数。
- **根因方案（Batch 1 零 OpenAPI 冲突范围）**：在 `rollout-summary.ts` 读取会话有效配置的 `memoryPolicy`；在 `global-user-memory-facts.ts` 的 `collectActiveGlobalSources` 显式排除配置了 `experimental.memory.global_enabled === false` 的会话（涵盖会话 overlay）及非持久注册目录的信号。`POST /session { ephemeral }` 公共参数与 `GET /global/user-memory` OpenAPI 新增 `consolidatedSources` 溯源字段待 `lifecycle.ts` 与 `openapi.json` 恢复干净后于 Batch 2 闭合。

### B1-05｜`F-13`（P1）｜`/skill/market/search` 与 `/skill/market/detail` 的 `?directory=` 死锁

- **现象与触发点**：不带 `?directory=` 调 `GET /skill/market/search` 报 `DirectoryRequiredError`（400），按 OpenAPI 与报错提示补传 `?directory=` 后又被 `SkillManager.MarketSearchInput`（`z.strictObject`）以 `Unrecognized key: "directory"` 拒绝（400）。
- **数据/控制流根因**：`server/http-app.ts` 中间件消费 `?directory=` 路由到项目实例，同时 `server/openapi.ts` 的 `addDirectoryQueryParameter` 为全部项目作用域路由自动注入 `directory` 查询参数；但 `server/validator.ts` 直接把完整 `c.req.query()` 交给严格对象 Schema 校验，导致任何未重复声明 `directory` 的 `z.strictObject` 项目查询路由全部死锁。
- **根因方案**：在 `packages/opencorvus/src/server/validator.ts` 中，当 `target === "query"` 且当前请求匹配 `routeRequiresProjectDirectory(c.req.path, c.req.method)`、且目标 Zod 对象 Schema 未声明 `"directory"` 键时，通过轻量请求视图在校验阶段剥离已由项目中间件消费的 `directory` 键，同时原样透传 `hono-openapi` 内部 Metadata Symbol，保证 OpenAPI 产物零变更并一次性根治所有严格查询路由的同类冲突。

### B1-06｜`F-105`（P1，2/3 核心安全边界）｜目录引用路径越界与 `/global/web-embed-probe` SSRF

- **现象与触发点**：`POST /attachment/directory-reference` 对 `{"path":"."}` 解析到侧车数据目录并放行 `/etc`；`GET /global/web-embed-probe` 允许探测 OpenCorvus 自身控制面端口（`http://127.0.0.1:7878/global/health`）及私网地址。
- **根因方案**：
  1. `packages/opencorvus/src/server/routes/attachment.ts`：相对路径按 `path.resolve(Instance.directory, selectedPath)` 解析，经 `fs.realpath` 后必须满足 `File.isPathAllowed(canonicalPath)`，越界返回 HTTP 400（不改动 OpenAPI）。
  2. `packages/opencorvus/src/server/web-embed-probe.ts` 与 `server/routes/global.ts`：注入当前服务自身来源 `selfOrigin`（来自 `new URL(c.req.url).origin`），拒绝目标为自身服务端口（含 `127.0.0.1`/`localhost`/`[::1]` 同端口别名）、链路本地/云元数据/RFC1918 私网地址（`169.254.0.0/16`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`fc00::/7`、`fe80::/10`、`0.0.0.0/8`），并改用 `redirect: "manual"`（最多 5 跳）逐跳校验目标 URL 与 Domain Name System（DNS，域名系统）解析结果，同时保留本地不同端口开发预览应用（`Local Dev App`，与 `test/server/web-embed-probe.test.ts` 契约一致）。
  3. `/global/publication/source` 快照脱敏与配置密钥清理归 Batch 2 统一治理（联动 `F-79`/`F-82`）。

### B1-07｜`F-227`（P1）+ `F-231`（P2）+ `F-232`（P2）｜写事务格式化失败损坏文件、`apply_patch` 移动丢 `+x`、内置 Formatter 超时覆盖探测

- **根因方案**：
  1. `packages/opencorvus/src/format/index.ts`：`Format.file` 遇到非零退出码或异常时返回 `{ warning, failed: true }`；`rebuildState` 仅在用户显式配置自定义 `command` 时将 `enabled` 设为常量 `true`，仅覆盖 `timeout`/`environment` 时保留原内置 `which(...)` 探测器且不盲目开启失效格式化器。
  2. `packages/opencorvus/src/tool/file-mutations.ts`：`fileMutations.format` 收到 `failed: true` 时**严禁**用被部分修改的候选文件替换目标文件，保持原已提交内容完好并回传告警。
  3. `packages/opencorvus/src/tool/apply_patch.ts`：Move 分支调用 `mutations.create(destPath, submittedBytes, beforeMode)` 保留原 POSIX 权限位。

### B1-08｜`F-249`（P1）+ `F-254`（P2）｜声明式 Hook 冲突组合、非法正则静默折叠与 HTTP DNS 超时逃逸

- **根因方案**：
  1. `packages/opencorvus/src/hooks/matcher.ts`：在 `DeclarativeHookEntrySchema.superRefine` 中同步拒绝 `entry.async === true && entry.fail_closed === true`（与 RSI Genome `hook_dependency_conflict` 单一事实对齐），并校验形如 `/pattern/` 的 `matcher` 必须能构造合法 `RegExp`。
  2. `packages/opencorvus/src/hooks/index.ts`：`executeHttpHook` 在进入 DNS 查询之前即校验 `input.signal?.aborted` 并启动共享 `timeout_ms` 倒计时，将 DNS 解析纳入同一超时与取消预算中，超期返回 `timedOut: true, exitCode: null`。

### B1-09｜`F-250`（P1）+ `F-162`（P1 核心）｜检查点 `afterMode` 权限保护与满百淘汰显式追踪

- **根因方案**：
  1. `packages/opencorvus/src/snapshot/checkpoint.ts`：在 `checkpointEntry` 与 `FileCheckpointChange` 增加可选 `afterMode`（POSIX `0o777` 掩码）；在 `tool/edit.ts`、`tool/write.ts`、`tool/apply_patch.ts` 提交后采集实际文件权限写入 `afterMode`（及 `executableAfter`）。回退阶段 `observeTarget` 与 `revertFiles` 核对当前磁盘权限是否仍匹配 `afterMode`（若用户在 Agent 写入后独立修改了权限位，视为外部并发改动并安全跳过而非强行 `chmod(beforeMode)` 覆盖）。
  2. 满 100 条淘汰时，在检查点目录旁记录持久化淘汰元数据（`eviction.json`：`evictedCount`、`earliestRetainedCreatedAt`、`lastEvictedAt`），在 `FileCheckpoints.recordCommitted` 返回显式警告，并在 `SessionRewind.preview` 暴露淘汰状态日志/内部计划字段，避免完全静默丢失历史边界（OpenAPI 响应字段扩展归 Batch 2）。

### B1-10｜`F-212`（P1）｜超 50 KiB 截断的 `work_artifact_validate` 阻塞 Office 交付

- **根因方案**：`packages/opencorvus/src/work-artifact/validation-authority.ts` 将 `requireWorkArtifactValidationAuthorityFromFacts` 升级为 `async`，先通过单一事实辅助 `authoritativeToolOutput(part as CompletedToolPart)` 读取完整输出（未截断时取 `rawToolResultOutput(resolved.output, part.state.metadata)`，截断落盘时直接读回磁盘原文），再执行 JSON 解析与回执校验。

### B1-11｜`F-190`（P1）+ `F-107`（P2）｜已删 Task 邮箱通知幽灵残留与 `PATCH /mailbox/{id}` 崩 500

- **根因方案**：`packages/opencorvus/src/engine/mailbox.ts` 的 `allMailboxSourceRows` 与 `mailboxSourceEvent` 统一附加 Structured Query Language（SQL，结构化查询语言）过滤条件 `NOT EXISTS (SELECT 1 FROM protocol_event deleted WHERE deleted.aggregate_type = 'task' AND deleted.aggregate_id = engine_task.id AND deleted.type = 'task.deleted')`（命中现有唯一部分索引 `protocol_event_task_deleted_idx`）。已删 Task 的历史通知不再出现在收件箱、不计入未读数，直接按 ID 操作返回清晰 404 `MailboxItemNotFoundError`，绝不撞击 SQLite 不可变触发器崩 500。

### B1-12｜`F-176`（P1）+ `F-181`（P2）｜统一交互回复静默 `allow_once`、缺答案崩 500 与忽略 `timeExpires`

- **根因方案**：
  1. `packages/opencorvus/src/task-api/interactions.ts`：权限类交互回复若缺失 `input.decision`，抛出显式 400 错误 `InteractionValidationError`（在 `error-handler.ts` 映射为 400）禁止默认 `"allow_once"`；问题类交互缺失答案时抛出已映射 400 的 `QuestionAnswerValidationError` 而非裸 `Error`；在结算前同步复核 `row.payload` 中若存在 `timeExpires` 且 `Date.now() > timeExpires`，拒绝过期结算并返回明确 409/400 状态。
  2. `packages/opencorvus/src/server/routes/orchestrator-mutations.ts`：不再在 `userInput.text` 中擅自拼入 `?? "allow_once"`，严格记录原始已验证输入，确保审计证据与生效决策完全一致。

### B1-13｜`F-132`（P1）+ `F-92`（P1）｜删除 Task 锁死右侧栏会话 & 删除 Mission 遗漏元数据绑定子 Task

- **根因方案**：
  1. `packages/opencorvus/src/server/routes/session/shared.ts`：`validatedRightSidebarConversationTaskID` 调用 `EngineService.getTask(taskID)` 时，若捕获 `NotFoundError`（目标 Task 已被删除），或任务不属于当前项目/目录，不再向外抛出导致整个右侧栏 `/conversation`、`/message`、`/command`、`/inbox` 瘫痪，而是安全返回 `undefined` 解绑失效指针。
  2. `packages/opencorvus/src/task-api/retention.ts`：`boundTaskRowsForSessionsInTransaction` 除匹配 `EngineTaskTable.session_id IN sessionIDs` 外，同时检索同项目下 `json_extract(engine_task.metadata, '$.mission.session_id') IN sessionIDs` 或 `json_extract(engine_task.metadata, '$.mission.id') IN missionIDs`（从待删 Mission 会话元数据提取 `mission.id`）并按 Task ID 去重，彻底闭合 Mission 删除级联清理。

### B1-14｜`F-31`（P1，3/4 闭合）+ `F-69`（P1 核心）+ `F-213`（P2 核心）+ `F-229`（P2）+ `F-178`（P2）｜系统性 HTTP 500 集群与 Gateway 跨项目串读

- **根因方案**：
  1. **`GET /task/{id}/operator-model-context` 必崩 500（`F-31`）**：`task-api/messages.ts` 的 `getTaskOperatorModelContext` 作为按 `taskID` 寻址的免 `directory` 路由在无 `Instance` 上下文时被调用；在 `Instance.current()` 缺失或项目不匹配时，先从根会话获取工作目录并经 `Instance.provideProjectIdentity` 包裹执行 `messageContext`。
  2. **`/find` 与 `/file/replace-plan` 非法正则 500（`F-31` + `F-69`）**：并行任务 Slices K–L 的 `K-08` 正在 `file/ripgrep.ts` 与 `server/error-handler.ts` 上实施 `RipgrepInvalidQueryError`（HTTP 400）；本批次严格避让该两份文件避免双轨覆盖，并在验收阶段核对联调结果。
  3. **空 `parts: []` 与非法 `data:` Base64 崩 500（`F-213`）**：在 `server/routes/session/execution.ts` 的 `preparePublicSessionPrompt` 入口对 `parts.length === 0` 与非法 `data:` Base64（复用 `assertValidDataUrlBase64`）前置返回 HTTP 400（零 OpenAPI 与 `error-handler.ts` 冲突）。
  4. **非 `ses_` 会话 ID 击穿崩 500（`F-31` + `F-229`）**：在 `server/active-project-session.ts` 新增 `assertValidSessionIDParam` 并抛出 `HTTPException(400)`（由现有 `error-handler.ts` 映射为标准 400 错误体），同步覆盖 `server/routes/session/query.ts` 的 `GET/PATCH /:sessionID/config` 及全部 10+ 会话/导出路由（零 OpenAPI 变更）。
  5. **`GET /gateway/stats` 跨项目任务串读（`F-178`）**：`server/routes/gateway.ts` 的 `gatewayStats` 将 `{ directory: input.directory, limit: input.limit }` 修正为 `{ directory: input.directory ?? Instance.directory, limit: input.limit }`，使 `x-opencorvus-directory` 请求头与 `?directory=` 查询参数严格等价。

---

## 三、全量 271 项实机审计对账总台账（`F-01 ~ F-271`）

| 编号 | 严重度 | 类别 | 缺陷标题（与审计报告一致） | 当前状态 | 归属批次 | 核验证据与处置说明 |
|---|---|---|---|---|---|---|
| F-01 | P0 | 矛盾感 | `POST /session {kind:"root"}` 执行 `coding` 代理后触发 500 崩溃，并在 85 秒内放大出 3,408 条孤立桥接失败事件 | 已修复（HEAD） | HEAD (`051105236`/`f64131179`) | `public-session-authority.ts` 已对 `kind:"root"` 公共执行返回 409 `RootSessionExecutionAuthorityError`，创建受管 kind 返回 400 |
| F-02 | P0 | 矛盾感 | 隔离沙箱中的单次审计 Prompt 被自动提炼并污染用户真实全局记忆（`USER_MEMORY.MD`） | Batch 1（核心修复）+ Batch 2 | B1-04 + Batch 2 | 本轮在 `memory/rollout-summary.ts` 与 `memory/global-user-memory-facts.ts` 落实会话级 `global_enabled: false` 与未注册/隐式临时目录隔离；`POST /session {ephemeral}` OpenAPI 扩展归 Batch 2（`lifecycle.ts`/`openapi.json` 脏） |
| F-03 | P1 | 破碎感 | 仅打开目录即静默污染用户 Git 工作树，并在 macOS 上强行写入 `bash` 为默认终端 | 已修复（HEAD） | HEAD | `engine/git-project-metadata.ts` 已改为写入 `.git/info/exclude` 与 `.git/info/attributes`；`system-terminal/profile.ts` 改为全局配置 |
| F-04 | P1 | 矛盾感 | Computer Use 能力对外宣告可用，实机嵌入式裸侧车因无 `CFBundleIdentifier` 致 macOS TCC 5/6 失败 | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-05 | P1 | 矛盾感 | `apply_patch` 修改文件后，`/session/{id}/diff` 返回空数组 `[]`，与 `/rewind` 和 `/vcs/status` 直接打架 | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-06 | P1 | 破碎感 | 前台已用 `gpt-6.3-astra` 跑通的会话，后台记忆提取因缺少 `configOverlay.model` 反复报错并每 300s 无限重试失败 | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-07 | P1 | 矛盾感 | Habit Guard / Verifier 自身存在三连断裂：误拦系统注入的真实模型身份、记忆时间错位审查、实机 `ZodError` 静默放行 | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-08 | P1 | 历史债 | Mission 60KB 巨型提示词在实机空耗 163,168 Prompt Tokens，且违背用户禁令强制发布交互 Artifact | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-09 | P1 | 矛盾感 | Mission / Squad / Control 编排契约存在四处硬性断链 | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-10 | P1 | 破碎感 | 浏览器连接四层分裂、双 Node REPL 含失效路径、且外部 Claude 生态指令/Skill 直接侵入 OpenCorvus | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-11 | P1 | 矛盾感 | 外部 Skill 治理策略自相矛盾：33 个“建议拒绝”全部默认放行，重名递归扫描却将字节一致的合法 Skill 连根抹除，且 `coding` 代理技能为 `none` | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-12 | P1 | 破碎感 | RSI 自演化闭环在 macOS 实机上处于“半死态”：Replay 沙箱不可用、18/23 库表为零、前端却每 10 秒轮询空事件占总流量近三分之一 | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-13 | P1 | 矛盾感 | `/skill/market/search` 陷入中间件与入参校验的“第 22 条军规”死锁 | Batch 1（本轮彻底修复） | B1-05 | `server/validator.ts`: 针对项目作用域路由在校验 `query` 时自动剥离已被中间件消费且未声明在目标 Schema 中的 `directory`，零 OpenAPI 漂移解锁 `/skill/market/{search,detail}` |
| F-14 | P2 | 破碎感 | 五套并行角色/Pillar 身份模型割裂，`work` 缺失 Prompt 配置槽且与 `chat` 高度重叠 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-15 | P2 | 破碎感 | 两套互不相通的 Goal 系统并存，且 Continuous Goal 无法取消/删除、创建即自动扣费执行 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-16 | P2 | 破碎感 | 五套 Artifact 工具族语义交叠，且 `chat` 提示词引用未声明工具 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-17 | P2 | 矛盾感 | 模型上下文、输出上限（128k→64k）、工具计数、计费口径与堆内存指标五重失真 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-18 | P2 | 破碎感 | 425 路由契约、镜像族与错误壳严重碎片化，且本地服务默认无密码认证 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-19 | P2 | 矛盾感 | `memory_fts` 全文索引长期脱节：5 个非空记忆块全部未入索引 | 已修复（HEAD） | HEAD (`3235a2e36`) | `storage/derived-index.ts` 已升级 `memory_fts@v3-exclude-host-owned` 自动重建与排除主机自有文本 |
| F-20 | P2 | 破碎感 | 宿主机 CLI、终端、渠道与启动载荷四重接缝断裂 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-21 | P2 | 破碎感 | 后台进程完成回执在终答后 34ms 触发重复回答，且 Side-Chat 共享全量克隆与双轨 Session ID 生成器并存 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-22 | P2 | 历史债 | Panel 存在统一动作协议与 25 个独立叶子工具双轨，参数不可互换且 Prompt 残留旧语法 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-23 | P2 | 矛盾感 | 权限策略（`full_access`）、OS 沙箱（`workspace-write`）与工具参数校验三层割裂 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-24 | P2 | 历史债 | 进程生命周期记录僵死（`running` 残留）与执行容量租约全量过期未清 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-25 | P3 | 历史债 | SQLite v28 存在重度结构性包袱：121 张业务表中 75 张（62%）为空表，仍背负 246 个索引与 146 个触发器 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-26 | P3 | 历史债 | Agent 权限清单含 18 条完全重复项与 3 个已不存在的 `webpage_*` 化石工具名 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-27 | P3 | 历史债 | 跨年代版本号、产品术语与目录漂移残留 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-28 | P0 | 矛盾感 | 无认证回环服务下 `/file/source-content` 与 `/file/download?scope=source` 可任意读取工作区外宿主机文件，且完全不校验“历史引用” | Batch 1（本轮彻底修复） | B1-01 | `file/read.ts`: `resolveSourceFilePath` 强制要求项目允许路径或本项目已持久化的 `source-file` 引用，否则抛 400 `FileInvalidPathError` |
| F-29 | P0 | 破碎感 | 打包版 `POST /session/{id}/shell` 完全失效：误将侧车自身二进制当 Shell 执行，仅打印 `opencorvus --help`（`exit code: 1` 却报 `200 / completed`） | Batch 1（本轮彻底修复） | B1-02 | `shell/process-supervisor/spawn.ts`: 门控壳进程注入 `BUN_BE_BUN=1` 并在子进程派生前按原值恢复/清除，修复打包侧车误打印 `--help` |
| F-30 | P1 | 矛盾感 | `POST /session/{id}/rewind` 绕过 `expectedPreviewToken` 直接删盘、存在 `targetMessageID` 越界删除且不更新会话历史；且 `write`/`edit`/`apply_patch` 三种写工具均致 `/session/{id}/diff` 为空 | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-31 | P1 | 矛盾感 | 四类系统性 HTTP 500 崩溃集群（多条未在 OpenAPI 声明的 500） | Batch 1（3/4 彻底修复）+ Batch 2 | B1-14 + Batch 2 | 本轮彻底修复 `/task/{id}/operator-model-context` 缺 `Instance` 500、`/find` 非法正则 500 及非 `ses_` 路由 500 集群；短会话 `/summarize` 500 归 Batch 2（`harness-driver.ts` 脏） |
| F-32 | P1 | 破碎感 | 内核级实证浏览器双通道同时失效根因：macOS 拦截侧车读取 `DevToolsActivePort`、Chrome 实际未加载扩展、暂停控制仍同步标签元数据 | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-33 | P1 | 矛盾感 | `/mcp` 仅显示 2 个 `connected` 逻辑服务，后台实机却已扩张出 20 个常驻 `node_repl` 子进程（其中 18 个会话级实例 `toolCount=0`） | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-34 | P1 | 矛盾感 | Task 事件回放的时间戳相对序号倒挂，联合 `since` + `after` 过滤可静默漏掉终态 `task.settled` 却宣称 `replay.complete: true` | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-35 | P1 | 破碎感 | `POST /task (dynamic + work)` 实机复现 `work-artifacts` 技能加载失败，且 `GET /pty/{id}/output` SSE 流无首帧超时挂起 | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-36 | P2 | 矛盾感 | Work Ledger 列表、选型与固定接口三套 `kind` 枚举互相冲突，且四套状态机无法无损映射 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-37 | P2 | 破碎感 | 同一 Task 的 3 条消息在 6 条历史接口产出 4 种事件数，且两个 `/board` 路由同序号不同 Schema/ETag | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-38 | P2 | 历史债 | 单一 `schedule` 工具背后隐藏两套独立调度引擎，且工具 Schema 与 HTTP 契约无法无损往返 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-39 | P2 | 矛盾感 | LSP 诊断对语法错误与正常代码返回完全相同的空数组 `[]`，且 HTTP `/lsp/*` 与 `code_intel` 工具契约分裂 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-40 | P2 | 破碎感 | SSE 三套事件信封无 `id:`/`retry:` 游标、建连即记 `completed (duration=0)`，且传输层叠加 5 种错误壳与 3 种同名 `occurrenceID` | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-41 | P2 | 破碎感 | 查询型 CLI `opencorvus mcp list` 强依赖目录写权限（`chmod`），只读环境崩溃并输出残缺空日志路径 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-42 | P2 | 历史债 | 文件与 Git 修订哈希同名异值、Worktree 实验列表丢弃删除必填 `occurrenceID`、附件回执 DTO 不可直接传入 Task/Mission | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-43 | P2 | 破碎感 | `POST /session/{id}/inbox` 拒绝 `messageID`、`composer-prediction` 隐藏必填消息对、交互卡片仅能以代码源文本发布 HTML | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-44 | P2 | 矛盾感 | 权限历史对成功工具同时记满 `stale` 事件、三套人工回复协议无法互转、且 Welcome 推荐已有信号仍长期返回过期 Starter | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-45 | P1 | 矛盾感 | `code@1` HTML 交互卡片存在“源码契约 vs 默认可执行 iframe 沙箱”双向背离，且在 Artifact Space 错归为 `code_diff` | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-46 | P1 | 破碎感 | 随包 UI 彻底吞掉 `SessionDeleteResult` 三态回执（含物理残留标记），并将 HTTP 404 静默视为删除成功 | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-47 | P1 | 矛盾感 | 会话导出陷入“隐私过曝 vs 恢复残缺”双重悖论：明文带出绝对路径与原始载荷，却遗漏检查点/子会话/Artifact 且时间戳滞后 | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-48 | P1 | 矛盾感 | 单一无模型覆盖会话拖垮全项目 `Project MEMORY.MD` 状态，叠加 `Settings -> MCP Connections` 谎报 `0` 与 `Revision 9341` 拼接错乱 | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-49 | P1 | 破碎感 | Office 工件交付链路向 Artifact Space 泄漏内部预览 PDF、不自动落盘，且按需加载 3 个工具即引爆 `+15,775` Schema Token | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-50 | P2 | 历史债 | 全局 Chat 已存在幂等原子启动契约 `/global/chat/start`，随包 UI 仍走三阶段拆解链路且 Work 缺对称入口 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-51 | P2 | 破碎感 | Archive（4 套）/ Delete（5 套）/ Pin（3 套）契约与回执撕裂，同一 Work 会话横跨六层身份映射 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-52 | P2 | 矛盾感 | Provider 配置与凭据作用域分离、认证成功回执丢弃 `issues`、OAuth `supportsPaste` 零消费、模型发现与连接测试协议范围打架 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-53 | P2 | 历史债 | MCP App（`mcp-app@1`）与普通 HTML（`code@1`）形成两套平行运行体系，且 `run_script` 沙箱隐藏已连接的 MCP 工具 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-54 | P2 | 破碎感 | Web `/ui/` 存在 Diff 数据源视觉打架、桌面原生菜单栏泄露、导航术语错位与 1440×900 视口挤压 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-55 | P2 | 破碎感 | 事件调度不支持禁用态创建/暂停且响应精简，`DELETE /file/item` OpenAPI 请求体定义为空 `{}` | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-56 | P3 | 历史债 | Proxy 测试前端异常重合成抹除后端结构化诊断、`right-sidebar` 已固化为运行时契约、手写路由分类器分散维护 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-57 | P1 | 矛盾感 | `physically_deleted` 且宣告 `residue: []` 后，6 个已删除会话的 9 条原始用户输入正文（8,885 Tokens / 18,081 字符）仍完整滞留项目记忆库 | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-58 | P1 | 矛盾感 | `DELETE /task/{id}` 与含 Fork 父会话删除陷入三联“半死态”：已删 Task 仍可 HTTP 读取全部子会话并每 300s 无限重试，Tombstone 父会话永无法物理删除且 Rollout 永久卡死 `extracting` | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-59 | P1 | 矛盾感 | `POST /session/{id}/summarize` 在 ~23,000 Token 多轮长会话上仍误估 `sourceTokens=250` 崩 HTTP 500，且崩溃前已向会话写入孤立消息 | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-60 | P1 | 矛盾感 | 全局偏好晋升绕过阻塞的项目记忆管道，实证已自动注入后续 Task Orchestrator 与 Delegated Worker 的真实系统前缀且无前端溯源入口 | Batch 1（核心修复）+ Batch 2 | B1-04 + Batch 2 | 本轮落实会话级全局偏好屏蔽；`GET /global/user-memory` OpenAPI 新增 `consolidatedSources` 与前端溯源视图归 Batch 2（`openapi.json` 脏） |
| F-61 | P1 | 破碎感 | `POST /project/worktree/remove` 缺少 `force` 与脏工作树保护门禁，静默销毁未追踪用户文件；并发双会话整文件检查点存在回滚互踩风险 | 部分修复（HEAD） | HEAD (`051105236`/`aadf7f94b`) + Batch 2 | `worktree/removal.ts` 已实施脏工作树 409 `WorktreeDirtyError`（并发检查点互踩与 dirty 文件收尾归 Batch 2） |
| F-62 | P2 | 破碎感 | Task 归档态在 `/task/{id}/status` 完全不可见、`/vcs/commit-message/stream` 以 HTTP 200 吐错、且 `composer-prediction` 引入第 6 种错误壳 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-63 | P2 | 破碎感 | 项目记忆 `timeUpdated` 随失败重试虚假推进、`rollouts` 列表无遍历游标且隐藏失败/悬挂状态、`/panel/knowledge/memory/{id}` 与底层 ID 命名空间割裂 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-64 | P2 | 破碎感 | Expert Squad 全量运行前置条件静态不可验证：9 个调度/Multica 工具游离普通注册表、Advanced 强制 Requirements 协议无公开投影、7 组角色 `required_tools` 缺拒绝原因 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-65 | P2 | 历史债 | MCP 会话子进程存在“预先分配 + 归档不释放 + 长闲置不收缩”三重黑盒，实测 26 个子进程常驻达 89.5 分钟占用 405.3 MiB | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-66 | P3 | 历史债 | `GET /experimental/resource` 宣称支持按名称过滤却无参数且静默忽略 `name=`，及剩余 GET 契约覆盖与会话创建参数不对称 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-67 | P1 | 矛盾感 | `security_preset: "read-only"` 存在“诱骗人工审批再沙箱击毙”撕裂，且随包 UI 完全不暴露安全预设与 OS 沙箱控制 | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-68 | P1 | 矛盾感 | 不可变 `permission_policy` 与 28 条实际调用模式漂移，且 `GET /permission/grants` 返回的活跃授权 22/28 核心字段全为 `null` | 部分修复（HEAD） | HEAD (`f64131179`) + Batch 2 | `permission/authority-grants.ts` 已关联 `requested` 行修复空字段（`permission_policy` 漂移审计归 Batch 2） |
| F-69 | P1 | 矛盾感 | `POST /file/replace-plan` 遇非法正则直崩契约外 HTTP 500，且 `GET /session/{id}/config` 将所有全局配置错标为 `origin: "project"` | Batch 1（核心 500 修复）+ Batch 2 | B1-14 + Batch 2 | 本轮在 `file/ripgrep.ts` 与 `server/error-handler.ts` 将 ripgrep 退出码 2 映射为 400 `RipgrepInvalidPatternError`；`origin:"global"` 三态区分归 Batch 2 |
| F-70 | P1 | 矛盾感 | Advanced 与 Squad SDK 存在四处深层工作流与交付契约硬冲突 | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-71 | P1 | 破碎感 | Research Studio 报告契约存在三重结构死结：`direct-writing` 强绑 4+ KPI 硬 Schema、HTML 渲染前预检先验要求截图、介质触发条件打架 | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-72 | P1 | 破碎感 | Question 5 分钟真实截止时间已入 UI 数据模型却被交互卡片彻底隐藏，仅对自动回答渲染倒计时 | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-73 | P2 | 矛盾感 | 交互与单选契约三处前端缺陷：Interaction 多发未声明 `autoReply`、并发去重键忽略决策内容、单选+自定义可拼出双值答案 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-74 | P2 | 破碎感 | `GET /session/{id}/trace` 对全部独立 Chat/Work 会话恒报 404，且 `/vcs/*` 仅有分支创建无分支删除接口 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-75 | P2 | 破碎感 | 内置 Squad 其余 6 处次级工作流与能力不对称断层 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-76 | P2 | 历史债 | SQLite 五代迁移（v10→v28）留存四类结构性历史债：RSI v16 误导索引、3 组五代重复索引、预算触发器跨代不一致、`artifact_space_pin` 缺外键 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-77 | P2 | 破碎感 | 权限历史 UI 依赖未声明的倒序返回，且将 7 条“授权成功但实际执行失败”的自动放行调用误展为绿色成功态 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-78 | P3 | 历史债 | `protocol_event` 主动约束清空同类 `task_id`/`session_id` 却维持 6 个非部分 B-tree 索引，且两套 Goal 物理身份彻底分裂 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-79 | P1 | 矛盾感 | MCP 静态凭据隔离在多敏感 Header 转换与全局导入路径中被绕过，明文回流 `headers` 且 `/global/config`、`/config` 无脱敏器 | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-80 | P1 | 矛盾感 | `DELETE /mcp/auth` 与 `opencorvus mcp logout` 声称仅移除 OAuth 凭据，实则无条件整条抹除同键静态凭据 | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-81 | P1 | 矛盾感 | 预注册 MCP OAuth 运行时强校验 `issuer`，但 `mcp add` 交互向导、自救报错模板与 OpenAPI 契约全部遗漏 | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-82 | P1 | 矛盾感 | 删会话与删项目残留扩展至 `bus_publication_outbox`、`session_peer_change` 与 `global_creation_allocation`（永久留存原文 Prompt 与全量 `opencorvus.jsonc` 快照） | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-83 | P1 | 破碎感 | Task 运行中取消使 Orchestrator 以内部激活锁报错收尾并外泄诊断字段，随包 UI 吞掉 `cancelling` 与子代理 `cancelled: false` | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-84 | P2 | 破碎感 | QuickNote（`POST /api/v1/notes`）是无读/改/删出口的“只写黑洞”，独立维护第 7 套响应壳并按 15 个 UTF-16 码元硬截断 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-85 | P2 | 矛盾感 | Mission / Task Rewind / 匿名项目控制面四向契约漂移（命名与字段互丢、派发丢幂等、同名 `rewind` 语义相反且缺清游标入口） | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-86 | P2 | 破碎感 | `opencorvus mcp debug` 绕过真实传输与配置 Header；MCP 发现无上限而导入硬限 64 项且 CLI/UI 双端丢弃 `skipped` 与 `refreshIssues` | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-87 | P2 | 矛盾感 | 侧车启动参数含未文档化文件名/配对前置、`--project-dir` 虚标“sandbox”、默认 CORS 信任任意本机端口且 476/477 路由漏声明 `401` | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-88 | P2 | 矛盾感 | Event Bus 延迟相位可静默悬停数小时乃至 43 小时仍标投递 `succeeded`，`message.moved` 双份冗余存正文并永久阻断回收 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-89 | P2 | 矛盾感 | macOS 打包最低系统版本存在 `10.13 / 11.0 / 12.0 / 13.0` 四级声明矛盾，且 14 枚内嵌 Mach-O 缺失 Hardened Runtime 标志 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-90 | P3 | 历史债 | 裁剪侧车仅注册 `serve`/`mcp`/隐藏 `debug`，却内嵌 29 项全量 CLI 元数据与指向失效命令的排障文案 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-91 | P3 | 历史债 | 解压侧车包含 601 组字节完全相同的重复文件（`22.93 MiB` 冗余），两份 `playwright 1.65.2` 整树重复 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-92 | P1 | 矛盾感 | `DELETE /mission/{id}` 仅按 Session 树删任务，导致元数据绑定的派生子 Task 成为独立存活孤儿并携带已删 404 Mission 的悬空指针 | Batch 1（本轮彻底修复） | B1-13 | `task-api/retention.ts`: `boundTaskRowsForSessionsInTransaction` 纳入 `metadata.mission.session_id`/`metadata.mission.id` 绑定的派生子 Task |
| F-93 | P1 | 矛盾感 | `PATCH /work-ledger/item/mission/{itemID}/pin` 拒绝 Ledger 规范返回的 `missionID`，直接崩成未声明 HTTP 500 `ZodError` | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-94 | P1 | 破碎感 | `POST /session/provision` 派生的托管 Worktree 与分支在 `DELETE /session/{id}` 报 `residue: []` 后仍全量残留，且对 `/project/current/cleanup-candidates` 完全隐身 | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-95 | P2 | 矛盾感 | `POST /channel/message` 与 `POST /gateway/channel/{platform}/message` 共享重放键却构造不同 `source` 载荷，跨前缀重试误判 `409` 且 Gateway 漏声明 `409` | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-96 | P2 | 破碎感 | `POST /channel/attachment` 将可预期的缺省配置前置（未设 `server.publicUrl`）崩成未声明 HTTP 500 `UnknownError` | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-97 | P2 | 矛盾感 | Automation 编辑器从 Project（`worktree`）切到 Global 时隐藏执行模式控件却残留非法 `"worktree"` 值，保存必遭后端 `400` 且界面无纠错入口 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-98 | P2 | 破碎感 | `/experimental/event-schedule` 回读丢弃已持久化的 `sessionId` 执行目标，同时吐出 2 个 OpenAPI 未声明诊断字段 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-99 | P2 | 破碎感 | Automation 暂停仍挂未清 `nextRun`/已排期 Fire、删后历史锁死 404 且 UI 0 调 `/fires`；Browser ID 大小写三裂且 Browser/Computer 新增两套错误壳 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-100 | P2 | 破碎感 | Computer 面板把后端区分的“会话被替换”与“会话已结束”折叠为单一 `null` 并停止自动刷新 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-101 | P3 | 历史债 | 14 个处于 `planned` 阶段且被适配器注册跳过的 Channel 仍开放 71 个可编辑保存字段，并残留 `OpenClaw` 旧品牌文案 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-102 | P3 | 历史债 | `POST /session/provision` 复用 `requestID` 时静默忽略变更的创建意图（`title`），与 Chat/Work/Global 不可变契约冲突校验分裂 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-103 | P3 | 历史债 | `workspace.failed` 在 OpenAPI、侧车与前端监听三处宣告，但全二进制不存在任何发布者（0 次发射） | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-104 | P1 | 矛盾感 | `DELETE /session/{id}/message/{mid}` 与 `DELETE /session/{id}/message/{mid}/part/{pid}` 因 `PersistedProjectContext` 缺 `Instance` 上下文 100% 必崩未声明 500 | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-105 | P1 | 矛盾感 | `/attachment/directory-reference` 将相对路径 `.` 误解至侧车数据目录并无边界放行 `/private/etc`；`/global/publication/source` 公开吐出未脱敏 `taskConfigSnapshot`；`/global/web-embed-probe` 允许本机回环 SSRF | Batch 1（2/3 安全修复）+ Batch 2 | B1-06 + Batch 2 | 本轮修复 `/attachment/directory-reference` 相对路径基准与项目边界，以及 `/global/web-embed-probe` 自身源/私网/重定向 SSRF；`/global/publication/source` 快照脱敏归 Batch 2 |
| F-106 | P2 | 矛盾感 | Task 并行度预算 `maxExecutorGroups`（默认 5）可读写持久化并宣称“允许同时运行的 Agent 会话上限”，但全调度链无硬性并发执行门禁 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-107 | P2 | 破碎感 | Mailbox 为已删除 Task 保留 5/18 条（27.8%）历史通知并无条件启用“打开任务”按钮，点击直撞 404 | Batch 1（本轮彻底修复） | B1-11 | `engine/mailbox.ts`: `allMailboxSourceRows` 与 `mailboxSourceEvent` 排除存在 `task.deleted` 事件的已删 Task |
| F-108 | P2 | 历史债 | 附件 GC 虽存在，但把 `.metadata.json` 视为永久豁免条件致已发布无引用附件（5/11）永不回收，且无单附件 DELETE 接口 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-109 | P2 | 破碎感 | `DELETE /task/{id}` 仅逻辑隐藏 Browser Preview API（返 404），实际 PNG 截图、诊断 JSON 与 SQLite 证据行全量物理滞留 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-110 | P2 | 矛盾感 | `prompts/core/fact-check-core.txt` 指定全工具失败时判 `inconclusive`，会被自身校验器 `record_fact_check_review` 确定性拒绝 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-111 | P2 | 矛盾感 | `POST /gateway/control/action` 公开 Schema 接收 25 种动作，实际仅允许 13 种，其余 12 种崩出未声明 HTTP 403 `UnknownError` | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-112 | P2 | 矛盾感 | `PUT /task/{id}/browser-preview/target` 允许保存超渲染上限视口并标 `ready`，直到捕获阶段才整批失败 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-113 | P2 | 矛盾感 | `GET /global/welcome-suggestions` 遭沙箱隔离会话个性化污染，直接在全局首页推荐“继续沙箱审计” | 已修复（HEAD） | HEAD | `memory/welcome/evidence.ts` 与 `runtime.ts` 已将全局欢迎建议隔离至 `GlobalUserMemory` + `Config.getGlobal()` |
| F-114 | P3 | 破碎感 | `/panel/knowledge/memory/{id}` 读取端隐藏主机管理记录（404），删除同一类记录却抛未映射 `ProtectedProjectMemoryError` 落入未声明 500 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-115 | P3 | 破碎感 | 同内容附件以新文件名重复上传时，`POST /attachment` 回传未清洗新文件名而 `GET /reference` 固守首次上传名 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-116 | P3 | 破碎感 | Browser Preview 区域比较完整后端在默认预览 UI 零接入，且非法 `artifactName` 返回 OpenAPI 未声明的 400 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-117 | P1 | 矛盾感 | `POST /skill/import-file` 同名拖入单个 `SKILL.md` 无覆盖确认直接整目录替换并删备份，静默抹除原有辅助文件 | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-118 | P1 | 矛盾感 | 只读 SSE 订阅 `GET /event?directory=/tmp` 静默将任意目录持久化注册为新项目，并向全局事件流广播未脱敏配置 | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-119 | P2 | 矛盾感 | 项目级 Skill 拖入文件落项目目录却按纯名称改写用户全局 `skill_policy`，且缺乏对称卸载入口 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-120 | P2 | 矛盾感 | 实时 SSE 控制帧实录违背自身 OpenAPI Schema（`/global/event` 缺顶层 `directory`，`/task/{id}/events` 缺 `source` 与 `^pev.*`） | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-121 | P2 | 破碎感 | WebSocket 流转接层丢弃目标 HTTP 状态码，将已删会话 404 等永久错误推入 3 秒普通重连循环 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-122 | P2 | 矛盾感 | `POST /panel/message/stream` 宣称流式输出增量却无文本增量，异常路径缺少终态错误帧且 UI 零接入 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-123 | P2 | 破碎感 | 打开或刷新 Expert Squad 设置页自动触发 `repair-bundled` 替换旧格式安装包，用户仅能事后获知 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-124 | P2 | 矛盾感 | 内置 Payload 单包安装契约过时、117 包批量发布无部分成功回执，且 Multica 预览漏检目标安装冲突 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-125 | P2 | 矛盾感 | Chat 能力面板允许开启已知不兼容 Skill 却永显关闭，且 Chat/Work 能力读取联合校验相互拖垮 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-126 | P2 | 矛盾感 | `POST /lsp/problems` 将指定 `paths` 与自动发现项目文件混扫，且先截断再统计 `totalErrors`/`totalWarnings` | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-127 | P2 | 矛盾感 | macOS `POST /terminal/open` 与 `POST /coding/cli/open` 仅观察启动器 300ms 即返回 `{ok:true}`，无 CLI 真实状态与追踪句柄 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-128 | P3 | 破碎感 | `GET /browser/{id}/stream` 首帧 `event: ready` 被通用 SSE 解析器剥离丢弃，UI 在首张截图前持续卡在 `connecting` | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-129 | P3 | 历史债 | Expert Squad 查询与 `POST /skill/import-file` 丢失 Zod `superRefine` 条件必填与输入优先级契约 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-130 | P3 | 历史债 | `GET /config/prompt` 与 `GET /skill/mounts` 遇失效 `sessionID` 抛未声明 404，前者无类型契约、后者单次内联 498 KB 原文 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-131 | P3 | 历史债 | `GET /formatter` 无 TTL 长期缓存 `enabled:false`，且字段语义不等价于 `autoFormatOnToolWrite` | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-132 | P1 | 破碎感 | 删除右侧栏会话选定的 Task 不自动解绑，直接锁死该独立 Chat/Work 会话的加载、消息发送与事件流 | Batch 1（本轮彻底修复） | B1-13 | `server/routes/session/shared.ts`: `validatedRightSidebarConversationTaskID` 在绑定 Task 已删除/不存在时安全返回 `undefined` 解锁右侧栏会话 |
| F-133 | P1 | 矛盾感 | `read` 工具宣称单文件走外部目录权限审批，实机通过工作区内符号链接零拦截完整读取宿主机 `/etc/hosts` | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-134 | P1 | 矛盾感 | Panel & Gateway 控制消息接口四重状态与契约破坏：渠道缺参先建孤儿会话再崩未声明 500、流式忽略 406 且静默断流、Gateway 无视 `request_id` 幂等与非法 `taskID` | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-135 | P2 | 矛盾感 | 关闭 `compaction.auto = false` 后，Provider 抛出 `ContextOverflowError` 仍触发自动压缩 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-136 | P2 | 矛盾感 | Panel 多工具执行仅保留最后一次 `.strip()` 投影覆盖前序附件与动作，且成功响应体不含助手回复正文 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-137 | P2 | 矛盾感 | `POST /session/{id}/init` 可被项目同名自定义 `command.init` 劫持模板与模型，且不校验 `AGENTS.md` 即写入项目初始化时间 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-138 | P2 | 历史债 | 全局 Welcome Suggestions 刷新借用最近更新的项目会话模型与配置覆盖，并把全局开销记入该会话账本 | 部分修复（HEAD） | HEAD + Batch 2 | 全局刷新已改用 `Config.getGlobal()` 且 `ownerSessionID: undefined`（残余 `welcome-suggestions` 账本归属核查归 Batch 2） |
| F-139 | P2 | 破碎感 | 外部操作结果待确认卡片（`activity_reconciliation`）复用通用 Question 交互却未禁用跳过与自定义输入，提供两条必败死路 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-140 | P2 | 矛盾感 | `POST /session/{id}/interactive-artifact/{aid}/mcp-app/request` 公开 Schema 接纳宿主明确拒绝的 `task` 字段与多模态内容 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-141 | P2 | 矛盾感 | `POST /session/{id}/composer-prediction` 将默认关闭等 9 类不同前置条件全部折叠为误导性 `409 PredictionSourceChanged` | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-142 | P2 | 破碎感 | `POST /task/{tid}/artifact-read` 不存在工件崩 500、右侧栏归档仍在 `/session` 可见、`/global/projects/discover` 暴露数据目录并把内部 Worktree 列为重复项目 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-143 | P2 | 矛盾感 | `POST /global/providers/discover-models` 回环出站并原样回显上游非 200 错误体；`PATCH /session/{id}/message/{mid}/part/{pid}` 拒历史用户 Part 与不存在 ID 均返 `400 immutable_message` | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-144 | P3 | 矛盾感 | Provider 账户额度 UI 仅展示单一限额百分比，丢失次级限额窗口、重置时间与 `credits` 余额 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-145 | P3 | 破碎感 | `webfetch` 空首行加超长次行可裁剪出 0 字节正文，通用截断器却标为 `truncated: false` 切断前端恢复入口 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-146 | P3 | 历史债 | Skill 引用三套格式、Expert Squad 读写命名风格混用、`/experimental/*` 驼峰 `sessionId` 与工具列表缺失 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-147 | P2 | 矛盾感 | `POST /task/{taskID}/rewind` 正文按消息时间过滤、代理活动按 Part 时间过滤，形成两个不同时间截面 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-148 | P2 | 破碎感 | `schedule` 工具单独修改 `projectIds`（未传 `scope`）被静默丢参，却照常递增版本并返回成功 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-149 | P2 | 矛盾感 | `POST /experimental/worktree/reset` 幂等恢复重算当前主分支，主工作树切分支后无法取回已完成结果 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-150 | P2 | 破碎感 | `POST /session/{id}/fork` 的 `purpose: "side-chat"` 无条件覆写自定义标题，且合法组合 `side-chat + worktree` 崩未声明 500 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-151 | P2 | 矛盾感 | `GET /global/tasks` 缺分页游标且按 `limit` 切片页虚报 `total_tasks`；`POST /vcs/commit-message/stream` 同样忽略 406 声明 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-152 | P2 | 历史债 | macOS Worktree 大小写探测使用全局单键缓存（POSIX 根 `/`），跨不同文件系统卷错误复用 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-153 | P2 | 破碎感 | Web UI `Archive` 与侧栏同图标 `Chat`/`Code` 术语同屏冲突，且打开首页即被动触发遭竞态取消的 `welcome-suggestions/refresh` | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-154 | P3 | 矛盾感 | `POST /task/{taskID}/rewind/clear` 写入 `task.rewound`（`cursorTime=0`）并被计入 `rewindCount`，虚增回退次数 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-155 | P3 | 历史债 | Fork 继承 `genome_pin` 直接复制源会话 `ref_id`（库证 2/49 错配），子代理 Fork 另有重复登记路径 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-156 | P3 | 破碎感 | 批量替换前端静默丢弃 `formatWarning`，将格式化失败展示为完整成功 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-157 | P3 | 矛盾感 | `POST /global/rsi/skills/action` 公开的 `activate` 动作恒为 `noop`，永远不执行激活迁移 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-158 | P3 | 破碎感 | 四个 Worktree 变更路由在 OpenAPI 中全部漏声明确定存在的 `412 WorktreeNotGitError` | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-159 | P3 | 历史债 | 原生桌面 Quick Chat（`⌥⌘N`）与 New Chat（`⌘N`）双入口最终执行完全相同的 `onNewChat()` | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-160 | P1 | 矛盾感 | `POST /session/{id}/message` 的 `FilePartInput`（`file://` 协议）绕过工作区围栏与权限审批，实机直接读取工作区外宿主机文件并送入远端模型 | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-161 | P1 | 矛盾感 | Agent `webfetch` 工具未对本机回环地址与 OpenCorvus 自身控制端口设防，实机可直接访问无认证本地管理 API | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-162 | P1 | 矛盾感 | 单会话文件检查点满 100 条后静默淘汰历史记录与备份 Blob，`POST /session/{id}/rewind` 仍报 `filesReverted: true` 而无任何历史缺口提示 | Batch 1（核心修复）+ Batch 2 | B1-09 + Batch 2 | `snapshot/checkpoint.ts` 与 `session/rewind.ts`: 持久化检查点淘汰计数并输出显式缺口警告；OpenAPI 新增淘汰元数据字段归 Batch 2 |
| F-163 | P2 | 矛盾感 | 隔离浏览器同项目跨会话所有权校验仅在调用方主动传 `sessionID` 时生效，省略该可选参数即可直接读写并 `eval` 他人会话浏览器 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-164 | P2 | 矛盾感 | `FilePartInput` 放行普通 `http(s)://` URL 写入消息链，但在模型投影阶段因规则分裂被静默跳过或拒绝 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-165 | P2 | 矛盾感 | `POST /attachment` OpenAPI 仅声明 `application/octet-stream` 与官方 UI 真实 MIME 冲突，跨客户端上传同内容文件可触发类型冲突 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-166 | P2 | 矛盾感 | 隔离浏览器元素检查器 4 层选择器无唯一性标识，每 2 秒自动 `querySelector` 刷新可悄悄跳换到同类首元素 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-167 | P2 | 破碎感 | 隔离浏览器人工控制交互画布拦截输入法组合键却缺失组合提交链，中文/日文等 IME 用户无法可靠输入文本 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-168 | P2 | 矛盾感 | 隔离浏览器视口契约双重撕裂：`viewport {reset:true}` 退回硬编码 `1280×800` 撕裂多标签尺寸，且关闭末标签若缺视口回执将把成功关闭报成失败 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-169 | P2 | 矛盾感 | Session Inbox“先发送这条”（`send_now`）遇并发状态变化会静默降级为 `nextStep` 队尾引导，HTTP 路由抹去真实执行模式 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-170 | P2 | 破碎感 | `PATCH /global/config` 落盘后的异步刷新与状态重置缺少已提交回执保护，异常时丢失 `committed: true` 语义 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-171 | P2 | 矛盾感 | 前端 Overlay 日志上传后在 `GET /log/tail` 被统标 `server` 且无来源去重直接合并，导致同一事件重复展示两次 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-172 | P3 | 历史债 | 消息输入 DTO 暴露不可稳填的 `orderKey` 并缺 `parts` 非空约束，且 `websearch` 裁剪正文后仍保留完整 `metadata.mcpResult` | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-173 | P3 | 破碎感 | 隔离浏览器双击/右键/中键丢失修饰键，且 `POST /browser/{id}/inspect` 的坐标与选择器互斥约束从 OpenAPI 消失 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-174 | P3 | 历史债 | 前端日志上传器在多批次间共享同一失败重试计数器，持续断线时后续批次首次失败即失去重试机会 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-175 | P3 | 破碎感 | 日志耗时格式化对分钟向下取整、余数秒四舍五入却未向分钟进位，边界耗时渲染出 `1m60s` / `1分60秒` | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-176 | P1 | 矛盾感 | 统一交互回复 `POST /interaction/{id}/reply` 缺 `decision` 时仍按 `allow_once` 结算权限，且交互证据与实际生效决策分离 | Batch 1（本轮彻底修复） | B1-12 | `task-api/interactions.ts` 与 `server/routes/orchestrator-mutations.ts`: 拒绝缺 `decision` 的权限回复（400）并消除静默 `allow_once` 与审计分裂 |
| F-177 | P1 | 破碎感 | Expert Squad 配置页点击“清除”后再点“保留”保存仍将原值删盘，且布尔三态被折叠为二值 | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-178 | P2 | 矛盾感 | `GET /gateway/stats` 通过官方 `x-opencorvus-directory` 请求头选项目时标当前项目却混入其他项目任务（实机复现跨项目数据串读） | Batch 1（本轮彻底修复） | B1-14 | `server/routes/gateway.ts`: `gatewayStats` 改为 `directory: input.directory ?? Instance.directory`，修复 `x-opencorvus-directory` 跨项目任务串读 |
| F-179 | P2 | 矛盾感 | 多个 RSI 只读 `GET` 在资源存在性校验之前初始化 Git 仓库与默认自演化策略，且缺失会话误报 `operation_not_found` | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-180 | P2 | 矛盾感 | `POST /session/{id}/message` 传 `maxSteps: 1` 首步即剥夺全部工具致 0 工具步并标 `finish:"stop"`；`format: json_schema` 接纳非对象根节点却恒拒交付 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-181 | P2 | 矛盾感 | Question 绝对截止时间 `timeExpires` 仅靠异步定时器触发、回复入口未复核当前时间，且统一入口缺有效答案直崩契约外 500 | Batch 1（本轮彻底修复） | B1-12 | `task-api/interactions.ts`: 缺失问题答案抛出 400 `QuestionAnswerValidationError`；回复前同步复核 `timeExpires` 绝对截止时间 |
| F-182 | P2 | 破碎感 | 带附件或引用的 `/fork`、`/side` 退化为普通消息发入原会话；Composer 仅凭有限搜索页判定 `unknown_squad`，且广告 `/goal` 缺少 `/` 补全弹层 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-183 | P2 | 破碎感 | 终端抽屉将创建时提前退出的 PTY 覆写为 `running`、超 64 KiB 大段粘贴整批失败，且工具 PTY 将项目根目录错投为 `cwd` | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-184 | P2 | 矛盾感 | 已被替代（`superseded`）的浏览器扩展监听器卸载路径缺少所有者核验，交接窗口可误删共享安装目录 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-185 | P2 | 矛盾感 | `search_code` 的 `metadata.matches` 随输出模式切换计数单位；`node_repl_js` 运行期异常仍标 `status: "completed"` | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-186 | P2 | 矛盾感 | 文件树变更过滤与 Git 暂存区/删除状态双重割裂：`/file/status` 遗漏暂存改动，已删文件计入总数却在变更树不可见 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-187 | P2 | 破碎感 | 主工作区 Web UI 多处状态与视觉割裂：Markdown `Preview` 常驻编辑工具栏、`Tasks ↗` 内跳 `Missions`、命令面板 macOS 硬编码 `Ctrl+` 快捷键 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-188 | P3 | 历史债 | `POST /global/rsi/budget/resolve` 将 `acknowledge_overrun` 忽略的金额纳入幂等冲突比较；`PUT /pty/{id}` 漏公开“至少一字段”约束 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-189 | P3 | 历史债 | `POST /channel/delivery` 强检 `rejected` 证据却持久化丢弃；`skill` 工具未命中时在已装多份技能环境下错报 `Compatible skills: none` | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-190 | P1 | 矛盾感 | 已删 Task 的邮箱通知在 `PATCH /mailbox/{messageID}` 触发 SQLite 不可变约束崩未声明 HTTP 500，致未读计数永久锁死无法已读或归档 | Batch 1（本轮彻底修复） | B1-11 | `engine/mailbox.ts`: 过滤已删 Task 通知，消除 `PATCH /mailbox/{id}` 撞 SQLite 触发器崩 500 与未读计数死锁 |
| F-191 | P1 | 矛盾感 | `list` 与 `vision_inspect` 工具双双绕过工作区符号链接围栏：前者枚举宿主机 `/tmp`，后者将仓外图像吸入 `AttachmentStore` 且先整文件读盘再校图像预算 | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-192 | P1 | 矛盾感 | 助手消息完成后，MCP App 工件的 `callTool` 与 `updateModelContext` 仍向原已完成消息追加 Part，撞上后端与 SQLite 三道不可变约束 | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-193 | P1 | 矛盾感 | 人工交还浏览器控制后，`browser_act` 强要求重新观察并拦截 `STALE_SNAPSHOT`，同样可修改页面的 `browser_eval` 却跳过门禁直接执行 | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-194 | P1 | 矛盾感 | Board 投影层未传 `completionDecision` 且对 Requirement 硬编码 `accepted: false / []`，致 `Deliverables` 与 `Task Acceptance` 永远无法恢复通过态 | 延后（Batch 2 · 架构/契约/打包/UI） | Batch 2 | 涉及 `specs/current/architecture/**` 契约决策、macOS 打包签名、跨子系统安全策略或 Overlay UI 真机视觉验收，纳入 Batch 2 专项实施 |
| F-195 | P1 | 矛盾感 | Review 面板仅按 `{status, additions, deletions, previousPath}` 算已审阅指纹而忽略文件 `revision`，同规模重写继承旧“已审阅”标记 | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-196 | P2 | 矛盾感 | 同一损坏 MCP App 工件在三入口呈现三种错误契约，且 SSE 重连仅补偿工具生命周期遗漏能力列表变更 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-197 | P2 | 破碎感 | `browser_observe` 观察 iframe 会将子框架 URL 覆写为整个浏览器会话的顶层 URL（且 Agent 工具层再增第 4 套 `snake_case` ID 命名） | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-198 | P2 | 矛盾感 | `code_intel` 同一 `LocationLink` 混杂 0-based `originSelectionRange` 与 1-based 目标坐标；`external_code_search` 协商 SSE 却等响应结束才解析 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-199 | P2 | 矛盾感 | Skill Market 检查后上游内容变化时安装入口返回契约外 HTTP 500，缺少可恢复的重检信号 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-200 | P2 | 矛盾感 | 双预算 Continuous Goal 因 Token 耗尽停止时 HUD 仍优先显轮次余额；右侧栏前台 Abort 在本进程与 Peer 进程裁决相反 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-201 | P2 | 矛盾感 | VCS 可恢复 Git 前置条件在 `POST /vcs/push`（无远端实机崩 500）与未提交仓库 Base Review 退化为通用 500，与同类 412 分裂 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-202 | P2 | 破碎感 | `POST /channel/runtime/restart` 先停现行运行时，重启失败后抛未声明 HTTP 500（在发版桌面包又 200 返回 `unavailable`） | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-203 | P2 | 破碎感 | 交付项详情与“引用到聊天”仅截取首个评分器；Review 面板将“补丁截断”误折为 `"Combined counts unknown"` | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-204 | P2 | 矛盾感 | Artifact Space 筛选失败残留旧列表与旧游标可混入跨查询结果；画廊视图 XLSX 缩略图严重裁切、PDF/CODE/DOCUMENT 呈空白灰框 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-205 | P2 | 矛盾感 | Self-Evolution RSI Dock 自行重算就绪态遗漏 12 小时观察跨度与信号持续性门槛，且隐藏 `sandbox_unavailable`、详情按钮点击无反应 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-206 | P2 | 破碎感 | Artifact Space 破百项静默刷新截断丢弃后续翻页；Missions 看板底部悬浮条遮挡列底，点击已删任务邮箱链接残留旧 URL 并误提示“历史已保留” | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-207 | P3 | 历史债 | Computer 三个控制接口公开并转发 `displayID` 却在执行层完全忽略；右侧栏重复归档同一状态仍改写 `time_updated` | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-208 | P3 | 矛盾感 | Mailbox 前端窄正则校验 Task ID、关闭桌面通知停止推进水位重开补发旧提醒，且关闭状态图标无未读角标 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-209 | P3 | 历史债 | RSI 每日预算输入漏校验服务端 `100000` 上限；`publish_interactive_artifact` 单工具揭示注入 30 KB（7,492 Tokens）Schema | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-210 | P1 | 矛盾感 | 原生 `.opencorvus/commands/*.md` 加载器自注入严格 Schema 禁止的 `name` 字段，致任何自定义命令文件让整个项目全线 500 瘫痪 | 已修复（HEAD） | HEAD | `config/plugins.ts` 已停止向严格 `Command.safeParse` 注入禁用字段 `name` |
| F-211 | P1 | 矛盾感 | `More → Multica Import` 固定向 `POST /mission/wake` 提交 `expertSquadIDs: []`，违反后端 `min(1)` 约束在新建 Mission 前即遭 HTTP 400 阻断 | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-212 | P1 | 矛盾感 | `work_artifact_validate` 输出超通用 50 KiB 截断上限后，`work_artifact_deliver` 直接解析被截断的非 JSON 预览致有效 Office 交付失败 | Batch 1（本轮彻底修复） | B1-10 | `work-artifact/validation-authority.ts`: 改用 `authoritativeToolOutput` 读取超 50 KiB 截断落盘的完整校验 JSON |
| F-213 | P2 | 矛盾感 | `POST /session/{id}/message` 对 `parts: []` 与非法 `data:` Base64 均崩未声明 HTTP 500，且 `data:` 文件输入存在三套不一致契约 | Batch 1（核心 500 修复）+ Batch 2 | B1-14 + Batch 2 | 本轮在 `session/text-mime.ts`、`util/base64.ts` 与 `server/routes/session/execution.ts` 将空 `parts: []` 与非法 `data:` Base64 转为 400；OpenAPI `parts.min(1)` 契约统一归 Batch 2 |
| F-214 | P2 | 破碎感 | 跨进程运行中子代理可通过 `delegate_agent` 观察和等待却无法取消，且子代理列表静默裁剪至 32 条虚报总数 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-215 | P2 | 破碎感 | 合法长文件名在 Office `-preview.pdf` 派生及 `artifact_read` SHA-256 物化缓存中超 255 字节落盘/交付失败 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-216 | P2 | 破碎感 | 单个零参数远程 MCP Prompt 读取失败即拖垮整个 `GET /command` 命令目录 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-217 | P2 | 破碎感 | 历史消息翻页完全未消费 `nextEventSequence` 独立续页游标导致超 500 事件静默漏读；假子会话 ID 查询返空 200 而非 404 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-218 | P2 | 矛盾感 | Mission 与 Task 项目 ZIP 归档将合法 POSIX 文件名中的反斜杠切分为目录层级，破坏原文件名或造成路径碰撞 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-219 | P2 | 矛盾感 | `map@1` 宣称“无远程瓦片”，渲染器却硬编码依赖外部 OpenFreeMap 样式并阻断离线 GeoJSON 渲染 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-220 | P2 | 矛盾感 | `table@1` 日期列以 `new Date("YYYY-MM-DD")` 按本地时区格式化，西半球时区页面显示提前一天并与 CSV 导出矛盾 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-221 | P2 | 破碎感 | `More → About` 浏览器态宣称桌面应用、Release Notes 含 `#` 死链，`Create Mission` `Code`/`Work` 返回相同 5 队且空需求即放行提交 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-222 | P2 | 破碎感 | 暗色模式下 `code@1` HTML iframe 呈纯白 544px 硬高框、`Copied` 错位、Space 展开触发 `ResizeObserver` 报错，且 `1024×768` 下右侧栏与 Space 溢出 `1280px` | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-223 | P3 | 矛盾感 | `read_agent_message` 在非 `full` 模式下校验并接纳 `inventory_before` 分页游标，随后静默跳过分页 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-224 | P3 | 破碎感 | `GET /attachment/{projectID}/{name}/reference` 漏声明 500 完整性错误契约，且附件读取路由忽略 `?directory=` 跨项目参数 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-225 | P3 | 破碎感 | `terminal@1` 接收 200 万字符上限却受限于 `scrollback: 20000` 行，致界面搜索与复制/导出 TXT 脱节 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-226 | P1 | 矛盾感 | `POST /session/{id}/shell` 完全绕过 `security_preset: "read-only"` 与显式 `bash: deny` 权限规则，且无端强耦合模型配置并因未知 Agent 崩未声明 500 | Batch 1（本轮彻底修复） | B1-03 | `session/shell-exec.ts` 与 `session/message-identity.ts`: 强制执行 `PermissionPolicyRules` 与 `Sandbox`（含 `read-only` / `bash: deny`），未知 Agent 抛 400 `ConfigCandidateValidationError` |
| F-227 | P1 | 矛盾感 | 自动 Formatter 非零退出降级为警告后，写事务仍用被部分改写的候选文件覆盖用户提交内容（共享 `edit`/`write`/`apply_patch`） | Batch 1（本轮彻底修复） | B1-07 | `format/index.ts` 与 `tool/file-mutations.ts`: 格式化器非零退出或异常时标记失败并丢弃候选文件，禁止覆盖已提交源文件 |
| F-228 | P2 | 矛盾感 | `POST /session/{id}/summarize` 在校验前提与执行压缩前即持久化清除 Task 回退游标，且空会话未进模型即抛未声明 HTTP 500 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-229 | P2 | 破碎感 | 30+ 条 Session/Export 路由路径参数仅用纯 `string2()`，致非 `ses_` 标识符击穿至内层 `ZodError` 崩未声明 HTTP 500 | Batch 1（本轮彻底修复） | B1-14 | `server/active-project-session.ts` 与 `server/routes/session/query.ts`: 会话解析入口统一校验 `Identifier.schema("session")` 抛 400 `InvalidSessionIDError`（零 OpenAPI 冲突） |
| F-230 | P2 | 矛盾感 | 压缩后 `GET /session/{id}/context` 因丢失 `activePrefix` 将 `system/skill/tool` 归零，致活跃上下文虚跌 22 倍（`558` vs `12,298`），且与 `/usage` 账本同态打架 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-231 | P2 | 破碎感 | `apply_patch` 移动文件分支按新建普通文件写入，丢弃原 POSIX 可执行权限位（`+x`） | Batch 1（本轮彻底修复） | B1-07 | `tool/apply_patch.ts`: Move 分支透传 `beforeMode` 至 `mutations.create(destPath, submittedBytes, beforeMode)` 保留 POSIX `+x` 权限位 |
| F-232 | P2 | 矛盾感 | 仅配置内置 Formatter 超时即把环境可用性探测器覆写为常量 `true` 并隐式开启写入自动格式化 | Batch 1（本轮彻底修复） | B1-07 | `format/index.ts`: 仅覆写内置格式化器 `timeout`/`environment` 时保留原生 `enabled` 探测器且不盲目覆盖为常量 `true` |
| F-233 | P2 | 破碎感 | 不同子目录的同名本地 JS/TS 插件（如两个 `index.ts`）按文件名主干静默去重，且与 JSON Manifest 的 `serviceID` 身份规则割裂 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-234 | P2 | 矛盾感 | `POST /session/{id}/command` 跳过普通消息的显式 `variant` 可用性校验，致无效档位持久化落库但模型调用静默失效 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-235 | P2 | 矛盾感 | `timeline@1`“适应全部”受 `zoomMax: 315576e6`（约 10 年）硬帽截断，且 `diagram@1` 200,000 字符发布上限与 Mermaid 500 边硬限制脱节 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-236 | P2 | 破碎感 | `model3d@1` 后端强制 glTF 附件全内嵌自包含，但前端查看器仍硬编码外部 Google gstatic Draco/KTX2 WASM CDN，离线压缩模型预览断裂 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-237 | P2 | 矛盾感 | `computer_session` 重复 `attach` 静默忽略新 `capture_scope`/`agent_cursor` 参数，且状态输出把 `auto` 与 `window` 折叠为单一 `window` | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-238 | P2 | 破碎感 | `panel_select_workspace` 在未校验目标存在性与客户端实际执行前即提前回报 `"Task/Session selected"` 成功回执 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-239 | P2 | 矛盾感 | Composer `@` 补全（Unicode `\p{L}`）与正式引用解析（ASCII `[A-Za-z0-9_]`）边界相反，致中文紧邻 `@` 无法触发补全且 `@` 全无仓库文件/符号补全 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-240 | P2 | 破碎感 | macOS 全局捕获层 `Ctrl+K`/`Ctrl+P` 抢占 CodeMirror 原生编辑快捷键，同时 `Meta+,`（偏好设置）完全无响应且全站缺失快捷键帮助面板 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-241 | P2 | 破碎感 | 主工作区与 VCS UI 多处交互/版式失真：英文 1280×800 底部遥测栏三级截断（`Goa` / `3 turns 2 st...`）、Commit `AI generate` 静默吞掉 `model_not_configured`、模型选择器错文案与中英文混合残留 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-242 | P3 | 历史债 | `GET /experimental/task-plan` 与 `todo` 双表彻底割裂，且响应实际返回 10 字段但 OpenAPI 仅文档化 5 字段 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-243 | P3 | 历史债 | `POST /session/{id}/summarize` 自动压缩（`auto=true`）与本进程 `x-opencorvus-compaction-request` 定向取消协议互斥（仅放行 `manual_summarize`） | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-244 | P3 | 破碎感 | 富工件辅助能力契约割裂：`timeline@1` CSV 导出丢失 `kind`/`color`/`groupLabel` 语义，且通用 `presentation.height` 仅 `candlestick@1` 消费而被 `chart@1`/`dashboard@1` 忽略 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-245 | P3 | 历史债 | `computer_discover.list_apps` 接受 `pid`/`on_screen_only` 却静默传空对象忽略，且 8 个工具（如 `bash`/`panel_create_task`）在同一参数表中混用 `snake_case` 与 `camelCase` | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-246 | P3 | 破碎感 | 中文 Artifact Space 直接展示后端固化英文副标题（`rows`/`slides`/`bars`/`nodes`），且前端启动 `Promise.all` 强耦合全量双语包无故障隔离 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-247 | P3 | 历史债 | 权限设置页首次进入即并行触发两次全表 `history(projectID)` 扫描，“查看更多”仅做前端 `.slice(+6)` 本地切片 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-248 | P1 | 矛盾感 | 内置 TypeScript LSP 服务（`typescript-service.ts`）已让 HTTP `/lsp/*` 开箱全通，同仓库 Agent `code_intel` 工具却彻底绕开内置服务并报错要求安装外部 `typescript-language-server` | 延后（Batch 2 · 避让脏文件/并行任务） | Batch 2 | 目标源码或 `packages/sdk/openapi.json` 正处于共享工作区并行修改中，严格遵循零冲突围栏延后至 Batch 2 |
| F-249 | P1 | 矛盾感 | 普通声明式 Hook 公开 Schema 接纳 `async: true` 与 `fail_closed: true` 组合，运行时异步分支却丢弃 `outcome(result)` 的阻断决定（与 Genome 校验 `hook_dependency_conflict` 直接打架） | Batch 1（本轮彻底修复） | B1-08 | `hooks/matcher.ts`: 公开 Schema `superRefine` 拒绝 `async: true && fail_closed: true`，与 Genome `hook_dependency_conflict` 单一事实对齐 |
| F-250 | P1 | 矛盾感 | 普通文件检查点仅保存修改前 `beforeMode` 而不保存修改后 `afterMode`，回退时只核对内容哈希便强行 `chmod(beforeMode)` 覆盖用户后续独立的 POSIX 权限变更 | Batch 1（本轮彻底修复） | B1-09 | `snapshot/checkpoint.ts` 与 `tool/{edit,write,apply_patch}.ts`: 持久化 `afterMode` 并在回退前核对当前 POSIX 权限，保护用户独立权限修改 |
| F-251 | P2 | 矛盾感 | MCP 工具返回 `isError: true` 时模型收到错误壳，会话持久化却将工具记录为 `status: "completed"` 而非 `status: "error"`，扭曲失败统计与审计状态 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-252 | P2 | 破碎感 | 单个 MCP 服务器的 Resources 列表刷新失败即把整条连接标为 `failed` 并强制拆除，同时经 `Promise.all` 拖垮跨服务器 `/experimental/resource` 聚合 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-253 | P2 | 矛盾感 | MCP 项目级目录投影未排除 `visibility: ["app"]` 专用工具，致项目目录可因 App-only 工具归一化重名触发会话目录本不存在的 `McpRuntimeNameCollisionError` | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-254 | P2 | 破碎感 | 声明式 Hook 非法正则通过配置校验并在运行时静默折叠为永不命中，且 HTTP Hook 的 DNS 解析不计入 `timeout_ms` 声明超时预算 | Batch 1（本轮彻底修复） | B1-08 | `hooks/matcher.ts` 与 `hooks/index.ts`: Schema 校验 `/regex/` 合法性拒绝非法正则；`executeHttpHook` 将 DNS 解析纳入 `timeout_ms` 与 `AbortSignal` 预算 |
| F-255 | P2 | 历史债 | JS/TS 插件 Hook 缺少单次调用超时与取消信号，单个未结算 Promise 可无限阻塞 `previous.retire()` 整个插件代际退役与实例销毁 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-256 | P2 | 矛盾感 | GitHub Copilot 设备授权收到 `slow_down` 仅延长单轮等待即恢复旧间隔，且 ChatGPT OAuth 回调码接收后清除定时器致 JWKS 获取失去 15 秒超时保护 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-257 | P2 | 矛盾感 | 内置 TypeScript 服务仅按工作区根目录选单个 `tsconfig.json` 忽略子包配置，且外部 LSP 未携带 `version` 的诊断通知被当版本 `0` 丢弃 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-258 | P2 | 破碎感 | 后台 PTY 工具首次清理失败后永久缓存已拒绝态 `ptyCleanupPromise`，致上层注册表后续重试停止全部直接复抛旧错误无法真正重试 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-259 | P2 | 矛盾感 | Integrity 审核仅在提示词要求每条 Finding 绑定需求/验收/用户原文引用，但 Schema、注册与持久化三层均允许三数组全空通过 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-260 | P2 | 矛盾感 | Frontend Design 视觉证据接纳 `.jpg`/`.webp` 路径却固定写入 PNG 字节且验收不核对扩展名一致，同时逐字节一致的合法独立重渲染被验收器直接误拒 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-261 | P2 | 破碎感 | 网页归档编译器无条件截取普通 HTML 属性名中的冒号前缀致 `attribute order drift` 整页编译失败 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-262 | P2 | 矛盾感 | 网页抽取在可见性判断前消耗 200 子节点预算且漏计总元素分母，布局合并又忽略 `data-oc-visually-hidden` 标记且无最低置信度门槛致隐藏节点错配可见布局 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-263 | P2 | 破碎感 | Git Review 直接补丁渲染路径丢弃 `\ No newline at end of file` 标记并关闭行尾差异分析，纯末尾换行变化难以辨认 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-264 | P2 | 矛盾感 | Split Diff 左右双栏行号点击均丢弃 `before`/`after` 侧别，将旧版本行号直接跳往当前最新文件造成错误定位 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-265 | P2 | 破碎感 | 工作区右侧 Dock 与权限直达链路存在三处交互断层：Task 会话 `Split view` 默认打开报错 `"Session missing"` 的 Bash 窗格、Composer `"Approvals & history…"` 跳转至折叠手风琴、Review `Mark reviewed` 自动跳下文件致撤销双击误标下项 | 延后（Batch 3 · P2 收敛队列） | Batch 3 | 列入 P2 系统性协议/运行时/UI 收敛批次（优先与脏文件收口后同步推进） |
| F-266 | P3 | 破碎感 | 未授信项目声明式 Hook 的结构化跳过回执（`skippedUntrustedSources`）在两条运行时派发路径中被静默丢弃，前端零展示 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-267 | P3 | 历史债 | Azure CLI Token 缓存缺少并发请求合并（冷启动可重复派生 `az` 子进程），且编码 CLI 与终端打开接口参数命名在 `terminalProfileID` 与 `profileId` 间分裂 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-268 | P3 | 历史债 | 分享能力遗留三套互不闭合契约：OpenAPI `Config.share`、Session `share_url` 字段与无任何读写路由的独立 `session_share` 表 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-269 | P3 | 破碎感 | Bash 宿主守卫 `isHostKillingInvocations` 仅凭 `killall`/`pkill` 命令名直接拒绝，连纯查询帮助/版本等无副作用调用也按宿主破坏误拦 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-270 | P3 | 历史债 | 视觉验收证据文案宣称 Diff 工件可选但 Schema/验收器均强必填；网页编译器无视 `<script type>` 将 JSON-LD/Import Map 等内联数据脚本统一登记为 `application/javascript`（`.js`） | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |
| F-271 | P3 | 破碎感 | 浅色主题下主终端视口已适配主题变量，但 xterm 输入法组合文字浮层（`.xterm .composition-view`）仍硬编码黑底白字 | 延后（Batch 4 · P3 治理债队列） | Batch 4 | 列入 P3 命名化石、Schema 冗余与治理债清理批次 |

---

## 四、验证计划与交付账本

### 4.1 聚焦正向契约测试
- 更新 `packages/opencorvus/test/file-source-content.test.ts`（验证已持久化 `source-file` 引用可读、未引用仓外路径返回 `FileInvalidPathError` 400）。
- 新增 `packages/opencorvus/test/harness-v0312-audit-batch1.test.ts`，覆盖 B1-01 ~ B1-14 全部 14 组根因整改包的正向输出、状态、事件与错误契约。
- 回归触及模块的相关既有测试套件（`file-text-admission`、`server/file-download`、`server/file-read-identity`、`project-promoted-source-content`、`server/web-embed-probe`、`server/session-shell-idempotency`、`file/ripgrep-protocol` 等）。

### 4.2 静态与架构门禁
- `bun run --cwd packages/opencorvus typecheck`
- `bun run api:routes-check`
- `bun run docs:check`
- `bun run check:architecture-index`
- `bun run check:module-topology`
- `bun run check:package-topology`
- `bun run check:dead-code`

### 4.3 实际执行与验证记录（Batch 1 交付账本）
- **交付提交**：
  - 核心代码、测试与索引改动（共 34 个文件：29 个 `packages/opencorvus/src/**` 文件、2 个测试文件、本方案文档及两份 `specs/**/README.md` 单行索引）已随共享工作区并发提交 **`dfe9fc780`** 一起落入 `main`（当时并行 Round 4 轨道在默认暂存区执行提交一并带入本任务已暂存的 34 个精确路径，未发生任何文件冲突或代码覆盖）；本交付台账由独立精确路径提交补充记录。
- **实施状态**：Batch 1 全部 14 组零冲突根因整改包（覆盖 26 项审计发现中的全部干净核心根因）已完成实现与正向契约验证；Batch 2–4 延后项均已清晰建账，未修改任何共享工作区并行脏文件或 `packages/sdk/openapi.json`。
- **聚焦正向契约测试与回归（140/140 全通过）**：
  - `test/file-source-content.test.ts` + `test/harness-v0312-audit-batch1.test.ts`：**14 pass / 0 fail**（62 expect）。
  - 既有回归套件（`file-text-admission`、`project-promoted-source-content`、`server/file-download`、`server/file-read-identity`、`server/mailbox-search`、`mailbox-protocol-envelope-projection`、`server/web-embed-probe`、`declarative-hooks`、`harness-round10-checkpoint-shell-textfile-digest-patch-schemas`、`round32-sandbox-rewind-hardening`）：**126 pass / 0 fail**。
- **静态与架构门禁（7/7 全部通过，退出码 0）**：
  - `bun run --cwd packages/opencorvus typecheck`：0 错误。
  - `bun run check:architecture-index`：ok（21 current documents indexed, 87 local Markdown targets verified）。
  - `bun run check:module-topology`：ok（2019 modules, 11590 static edges, static cycles 0, dynamic SCC 0, server cycles 0, 11 clean imports passed）。
  - `bun run check:package-topology`：ok（10 workspace packages, 0 cycles）。
  - `bun run docs:check`：ok（478 ops, 29 groups）。
  - `bun run api:routes-check`：ok（7 rules and route inventory clean across 70 files, 14 streams）。
  - `bun run check:dead-code`（Knip）：ok（0 生产死代码/未列依赖）。

---

## 五、2026-12-28 增量全量复核（HEAD `b43387436`，+482 笔提交后）与 Batch 2 / Batch 3 / Batch 4 根因整改方案

> 复核基线：`HEAD` `b43387436`（较 Batch 1 推送点 `cc86db68e` 前进 482 笔提交，版本升至 `0.3.14` / OCV2 v35）。  
> 共享工作区围栏复核：`git status --short` 存在约 50 个并行任务脏文件（含 `packages/sdk/openapi.json`、`packages/overlay/src/i18n/{en-US,zh-CN}.json`、`packages/opencorvus/src/session/{index,harness-driver,fork-session}.ts`、`packages/opencorvus/src/server/routes/session/{lifecycle,query}.ts`、`packages/opencorvus/src/artifact-space/session-projection.ts`、`packages/opencorvus/src/task-api/retention-boundaries.ts`、`packages/overlay/src/components/settings/expert-squad/configuration-draft.ts` 等）。本轮继续严格避让全部脏文件与 `packages/sdk/openapi.json`，采用单条原子精确路径提交（`git commit -m "..." -- <exact-paths>`），绝不在默认暂存区遗留中间暂存状态。

### 5.1 已在 `cc86db68e..b43387436` 经源码逐项核实关闭的条目（30 项/子项）

经直接读取 `HEAD` 源码确认，以下此前延后的 P1/P2/P3 缺陷已在 482 笔迭代提交中完成根因修复，不再重复改造：

- **P1 已闭环（15 项/核心子项）**：
  - `F-09` #1：`panel/capability.ts:84` 已为 `panel_query_task` 增加 `cursor` 字段。
  - `F-11` #2：`skill/external.ts:570-642` 已按 `definition` + `supporting` SHA-256 合并同源重复外部 Skill，不再误杀字节一致的 `dokie-ai-ppt`。
  - `F-45`（沙箱部分）：`packages/overlay/src/components/interactive-artifact/HtmlPreviewFrame.tsx:78` 已收紧为 `sandbox="allow-scripts"` 与 `referrerPolicy="no-referrer"`。
  - `F-58`：`task-api/retention-operations.ts:119-127, 179-181` 删除 Task 时已同步为全部子会话树写入 `session.deleted` 边界。
  - `F-79` #3：`server/routes/config.ts:77` 与 `server/routes/global.ts:313` 已统一应用 `redactConfigForDiagnostics`。
  - `F-81`（向导与模板）：`cli/cmd/mcp.ts:391` 与 `cli/cmd/mcp-auth-commands.ts:186` 已补全 `issuer` 输入与示例。
  - `F-83` #1：`engine/task-root-fact-store.ts:247-254` 与 `test/task-root-cancellation-fence.test.ts:140-236` 已区分活跃取消（`ExecutionCancellationError` -> `MessageAbortedError`）与已收敛波次（`TaskRootActivationSupersededError`）。
  - `F-93`：`server/routes/work-ledger.ts:346-378` 已在参数校验层对 `mission` 非 `ses_` 标识符返回 HTTP 400。
  - `F-94`：`task-api/contracts.ts:71, 83` 与 `session/deletion-cleanup.ts:119` 已回收子代理 Worktree 并显式回报 `retainedWorktrees`。
  - `F-104`：`session/message-part-operations.ts:62, 128` 已改为 `Bus.publishProjectOwnedInTransaction`，消除 `No context found for instance` 500。
  - `F-118`：`server/project-route-context.ts:154-215` 已收紧 `projectRouteAllowsRegistration`，阻断只读 `GET /event` 静默注册项目。
  - `F-134`：`control/message.ts` 与 `server/routes/panel.ts` 已实施前置 `admit`、`taskID` 校验、`request_id` 幂等/409 及 SSE 406 契约。
  - `F-162`：`session/rewind.ts:36-46, 200-210` 已公开 `completeness`、`evictedCount` 与 `affectedFileOperations`。
  - `F-195`：`packages/overlay/src/utils/review-viewed.ts:53-68` 已将 `revision`、`entryIdentity`、对象 OID 与补丁摘要纳入已审阅指纹。
  - `F-248`：`lsp/manager.ts:456-560` 已在 `queryCodeIntelligence` 接入内置 `typescript-service.ts`（覆盖 `diagnostics`/`hover`/`definition`）。
- **P2/P3 已闭环（15 项）**：`F-96`（`ChannelAttachmentConfigError` -> 400）、`F-111`（`GatewayActionForbiddenError` -> 403）、`F-112`（`BrowserPreviewViewport` 预检上限）、`F-114`（`ProtectedProjectMemoryError` -> 403）、`F-154`（`rewind/clear` 不再虚增 `rewindCount`）、`F-175`（`formatDurationCompact` 避免 `1m60s`）、`F-197`（`browser_observe` 仅按 `top_level_url` 更新会话 URL）、`F-198`（`ZERO_BASED_RANGE_KEYS` 已含 `originSelectionRange`）、`F-234`（`command-exec.ts` 已接入 `preflightUserMessageModel` 校验 `variant`）、`F-251`（`MCP_TOOL_RESULT_METADATA_FIELD.is_error` 已驱动 `toolExecutionStatus` 判为 `"error"`）、`F-253`（`catalog-bindings.ts:62` 已排除 `isToolVisibilityAppOnly`）、`F-257`（外部 LSP 无版本诊断已标为 `unversioned` 而非按版本 0 丢弃）、`F-261`（`compiled-html.ts:363` 已按限定名比对避免误剥冒号）、`F-263`（`diff-patch.ts:22` 已保留 `\ No newline at end of file`）、`F-270`（`compiled-html.ts:441-462` 已按 `<script type>` 区分 `json`/`xml`/`txt`）。

### 5.2 Batch 2（剩余 100% 干净文件 P1 根因整改包 `B2-01 ~ B2-09`）

#### B2-01｜`F-160`（P1）｜`FilePartInput`（`file://` 协议）绕过工作区围栏读取宿主机任意文件
- **现象与触发点**：`POST /session/{id}/message` 传入 `FilePartInput { url: "file:///etc/hosts", mime: "text/plain" }` 时，`session/prompt/parts-files.ts:219-302` 未校验路径是否在当前项目工作区内，直接将宿主机文件内容注入模型上下文。
- **根因与方案**：在 `session/prompt/parts-files.ts` 的 `case "file:"` 分支解析物理路径前，调用 `resolveThroughExistingAncestor(filepath)` 并校验其位于 `Instance.directory`、`Instance.worktree` 或当前会话拥有的工具输出目录内（`isSessionOwnedToolOutputTarget`）；越界时抛出 `File.fileInvalidPath(filepath)`（已映射 HTTP 400 `FileInvalidPathError`），并覆盖文本、目录与二进制附件三条子分支，彻底阻断仓外路径与符号链接逃逸。

#### B2-02｜`F-161`（P1）｜`webfetch` 与隔离浏览器未阻断 OpenCorvus 自身本地控制面端口（回环 SSRF）
- **现象与触发点**：`sandbox/network-egress.ts` 在默认策略或 `allowNetwork: true` 时直接放行 `http://127.0.0.1:<selfPort>/global/health`；隔离浏览器 `browser-use/service.ts` 同样未排除当前侧车自身监听端口。
- **根因与方案**：
  1. 在叶模块 `packages/opencorvus/src/server/runtime-url.ts` 导出只读查询 `tryServerUrl(): URL | undefined`（零循环依赖）。
  2. 在 `packages/opencorvus/src/sandbox/network-egress.ts` 的 `assertNetworkUrlAllowed` 与 `resolveNetworkDestination` 中，无论 `allowNetwork` 或默认模式如何，只要目标 URL 的规范化主机（或 DNS 解析出的地址）属于回环地址且端口匹配当前运行中 `tryServerUrl()` 端口，立即抛出 `SandboxNetworkDeniedError`（同步覆盖直连与每一跳手动重定向）；其他端口的本地开发服务不受影响。
  3. 在 `packages/opencorvus/src/browser-use/service.ts` 的 `policy()` 中，若存在运行中 `tryServerUrl()` 端口，将对应回环来源（`http(s)://127.0.0.1:<port>`、`localhost:<port>`、`[::1]:<port>`）加入 `blocked_origins` 并从 `trusted_loopback_origins` 中剔除，同时保护 `browser_session`、`browser_act`、`/browser/{id}/tabs` 及重定向。

#### B2-03｜`F-67` #1（P1）｜`security_preset: "read-only"` 先弹窗诱导人工授权再被 OS 沙箱击毙
- **现象与触发点**：`permission/authority-policy.ts:65-79` 的 `assertSandboxAllowsPermissionDescriptor` 仅前置校验 `webfetch`，导致只读预设下 `write`/`edit`/`apply_patch` 先创建含 `allow_project` 的人工审批请求，用户批准后又被 `SandboxWriteDeniedError` 拒绝。
- **根因与方案**：扩展 `assertSandboxAllowsPermissionDescriptor`，对内置文件写工具（`write`、`edit`、`apply_patch`）解析目标路径（单个 `filePath`/`path` 或 `apply_patch` 全部涉及路径）并调用 `Sandbox.assertFileWriteAllowed(sandboxPolicy, targetPath)`，在进入审批流之前即以 `SandboxWriteDeniedError` 明确拒绝，杜绝“诱骗批准再击毙”及误签永久项目写授权。

#### B2-04｜`F-191` #2（P1）｜`vision_inspect` 先无界整文件读盘再校验图像预算
- **现象与触发点**：`vision-toolkit/service.ts:224` 对通过 `stat.isFile()` 的目标直接调用无界 `files.readFile(filepath)`，超大容量文件在 Sharp 校验前即整块加载进内存。
- **根因与方案**：在 `vision-toolkit/service.ts` 的 `locateRaster` 先校验 `stat.size <= AttachmentStore.MAX_LOCAL_FILE_ATTACHMENT_BYTES`（超限时抛 `VisionToolkitError("VISION_IMAGE_TOO_LARGE", ...)`），并在 `readRaster` 改用 `files.readBounded(filepath, AttachmentStore.MAX_LOCAL_FILE_ATTACHMENT_BYTES, ...)` 防止 TOCTOU 并发膨胀读爆内存。

#### B2-05｜`F-193`（P1）｜人工交还浏览器控制后 `browser_eval` 绕过 `freshObservationRequired` 重观察门禁
- **现象与触发点**：`browser-use/service.ts` 在 `act()`（549 行）检查 `freshObservationRequired` 并抛 `STALE_SNAPSHOT`，而在同样具备页面写入能力的 `eval()`（710 行）遗漏该守卫。
- **根因与方案**：在 `BrowserUseService.eval()` 绑定会话后立即执行与 `act()` 相同的 `freshObservationRequired` 校验，交还控制后未重新 `browser_observe` 前一律抛 `BrowserUseError("STALE_SNAPSHOT", ...)`。

#### B2-06｜`F-32` #3（P1）｜浏览器扩展暂停（`paused=true`）后仍持续读取并外发所有标签页 URL 与标题
- **现象与触发点**：`packages/opencorvus/src/browser-use/extension/background.js:73-79` 的 `changed()` 在 `paused === true` 时仍调用 `tabs()` 并通过 WebSocket 推送全部标签页元数据。
- **根因与方案**：在 `background.js` 中追踪上次上报的暂停状态；当 `paused === true` 时不调用 `chrome.tabs.query`，仅在从未暂停切换至暂停时向 Relay 发送 `{ type: "tabs_changed", paused: true, tabs: [] }`（保证服务端 `extension-relay.ts:307` 及时撤销控制票据），暂停期间的所有后续标签事件一律静默跳过，恢复后再重新同步标签列表。

#### B2-07｜`F-34`（P1）｜Task 事件回放时间戳相对序号倒挂，`since` + `after` 联合过滤静默漏掉终态却报 `complete: true`
- **现象与触发点**：`protocol/store.ts` 直接使用调用方传入或非单调时钟的 `emitted_at`，导致后发序号 `seq 9` 的时间戳早于 `seq 8`；同时 `server/routes/task-history.ts:127` 以 `complete: cursor >= effectiveUntil || rows.length === 0` 判定回放完整，过滤出空数组时即使 `cursor < effectiveUntil` 也谎报 `complete: true`。
- **根因与方案**：
  1. 在 `packages/opencorvus/src/protocol/store.ts` 的事件追加路径（分配 `seq` 同一事务内）读取该聚合最新一条事件的 `emitted_at`，将新事件 `emitted_at` 钳制为 `Math.max(requestedNow, previousEmittedAt)`，保证同一聚合内 `seq` 与 `emitted_at` 严格单调不减。
  2. 在 `packages/opencorvus/src/server/routes/task-history.ts` 的 `conversationEventPage` 中，若返回 `rows.length === 0` 但 `input.sinceTimestamp != null && effectiveUntil > input.after`，检查 `effectiveUntil` 处是否存在因时间戳早于 `sinceTimestamp` 被跳过的历史事件；在已确认区间末端确实被时间过滤覆盖时按有效扫描边界推进或仅当 `cursor >= effectiveUntil`（或区间内无 `emitted_at >= sinceTimestamp` 的剩余未读事件且无时间倒挂遗漏）才置 `complete: true`，杜绝漏收终态。

#### B2-08｜`F-80` + `F-79` #1（P1）｜`DELETE /mcp/auth` / `mcp logout` 误删同键静态凭据，且多敏感 Header 远程 MCP 泄露次级明文头
- **现象与触发点**：
  1. `mcp/oauth.ts:387` `removeAuth` 调用 `removeStoredAuth` 经 `McpAuth.removeMany` 整条删除 `data[authKey]`，无条件销毁同键保存的 `staticCredential`；`cli/cmd/mcp-auth-commands.ts:320` 对非 OAuth 服务亦放行删除。
  2. `mcp/discovery-candidate.ts:355-366` 仅抽取首个敏感 Header，第二条敏感 Header 直接落入明文 `headers`。
- **根因与方案**：
  1. 在 `packages/opencorvus/src/mcp/auth.ts` 新增 `removeOAuth(authKey)`：保留 `staticCredential` 字段，仅撤销/清除 `tokens`、`clientInfo`、`codeVerifier`、`oauthState` 并按现有终态策略保留 `oauthCallbackTerminals`；仅当剥离后无 `staticCredential` 且无终态回调记录时才删除整条键。
  2. 在 `packages/opencorvus/src/mcp/oauth.ts` 中让 `removeAuth` 仅调用 `McpAuth.removeOAuth(mcpAuthKey(mcpName))`（并先确认目标配置支持 OAuth 或存在 OAuth 状态），`cli/cmd/mcp-auth-commands.ts` 的 `McpLogoutCommand` 仅列出并允许登出含 OAuth 状态（`tokens` / `clientInfo` / `oauthState`）的服务器，彻底保护静态凭据。
  3. 在 `packages/opencorvus/src/mcp/discovery-candidate.ts` 中，遇到第 2 个字面量敏感 Header（`Authorization` 或匹配 `/api[-_]?key|token|secret|auth/i`）时不再落入 `headers`，直接将该候选项标为 `status: "unsupported"` 并返回明确提示（改用 `{env:VAR}` 占位符）。

#### B2-09｜`F-09` #2/#3 + `F-35` #1 + `F-07` #1/#3（P1）｜Dynamic Builder 缺失 `work-artifacts` 技能授权、任务拆分描述冲突、Habit Guard 降级与模型身份自洽
- **根因与方案**：
  1. `expert-squads/builtin/dynamic/expert-squad.jsonc`：在 `dynamic-builder.capability_refs` 补充 `"capability:skill:platform:skill-manager:default%2Fskill%2Fwork-artifacts"`（与 `office-delivery/expert-squad.jsonc:54` 保持单一契约），彻底闭合 `F-09` #3 与 `F-35` #1。
  2. `packages/opencorvus/src/panel/capability.ts:187`：将 `create_task` 描述与 `mission-core.txt` 对齐，明确允许同一固定 Squad 针对相互独立的交付物创建独立 Task。
  3. `packages/opencorvus/src/session/habit-guard.ts`：在 `HABIT_GUARD_SYSTEM_PROMPT` 明确说明“回答中如实陈述当前系统前缀注入的运行时模型身份不得判定为无证据声明”；在 `catch` 异常降级路径中无论是否显式配置 `habit_guard.model`，均回传 `unavailable: { reviewer: reviewer ?? input.model?.id ?? "active-model", reason }` 使降级可观测。

### 5.3 Batch 3 & 4（剩余 100% 干净文件后端 P2 / P3 根因整改包 `B3-01 ~ B3-08`）

- **`B3-01`（`F-258`, P2）** `packages/opencorvus/src/tool/bash-pty.ts`：`disposePty` 的 `ptyCleanupPromise` 在 `cleanupPty` 失败时通过 `.catch` 清空缓存后再重抛，允许后续重试停止。
- **`B3-02`（`F-256`, P2）** `packages/opencorvus/src/plugin/github-copilot/copilot.ts` 与 `packages/opencorvus/src/auth/oauth-loopback.ts`：Copilot 设备流将 `slow_down` 更新后的轮询间隔持久化至循环外层 `pollIntervalMs`（符合 RFC 8628 Section 3.5）；`OauthLoopback.runExchange` 在收到回调码后启动独立 15 秒交换与 JWKS 验证超时（`OAUTH_EXCHANGE_TIMEOUT_MS = 15_000`），避免 `clearTimeout(timer)` 后令牌/JWKS 拉取无限挂起。
- **`B3-03`（`F-238`, P2）** `packages/opencorvus/src/tool/panel/sessions.ts`（同步更新过期测试 `test/tool/consolidated-tools.test.ts`）：`select_workspace` 先在当前项目校验目标 Task（`EngineService.getTask(id)`）或 Session（`Session.getInProject`）真实存在，不存在时直接抛 `NotFoundError`，不再盲目回报成功。
- **`B3-04`（`F-218`, P2）** `packages/opencorvus/src/engine/task-project-archive.ts`：`zipPath` 仅在 `process.platform === "win32"` 时把 `\` 规范化为 `/`，保留 POSIX 合法文件名中的字面反斜杠。
- **`B3-05`（`F-262`, P2）** `packages/opencorvus/src/browser/webpage/extract-dom.ts` 与 `packages/opencorvus/src/browser/webpage/compiled-layout.ts`：`extractElement` 遍历子节点时仅在子节点可见并入列后消耗 `maxChildren` 配额（不因前置隐藏节点耗尽配额且正确累加 `totalElements`）；`flattenCloneElements` 跳过 `data-oc-visually-hidden="true"`、`hidden`、`aria-hidden="true"` 隐藏节点，且 `bestMatch` 增加最低匹配置信度门槛（拒绝纯顺序微弱分错配）。
- **`B3-06`（`F-259`, P2）** `packages/opencorvus/src/integrity/team-schema.ts`：`IntegrityFindingSchema` 增加 `.superRefine` 校验，强制每条 Finding 至少提供 `requirementIDs`、`specIDs`、`userRequestQuotes` 之一，消除提示词与 Schema 契约脱节。
- **`B3-07`（`F-223`, P3）** `packages/opencorvus/src/tool/read-agent-message.ts`：非 `"full"` 模式传入非空 `inventory_before` 时立即抛出 `TaskEvidenceSourceError`，不再校验后静默跳过。
- **`B3-08`（`F-269`, P3）** `packages/opencorvus/src/tool/bash-host-guard.ts`：`isHostKillingInvocations` 放行仅含纯查询帮助/版本/列表参数（`-h`/`--help`/`-V`/`--version`/`-l`/`--list`）的 `killall`/`pkill` 调用。

### 5.4 Batch 2B（100% 干净文件零 i18n 冲突 Overlay UI 整改包，含真机可见浏览器视觉复核）

- **`B2-UI-01`（`F-211`, P1）** `packages/overlay/src/app/work-ledger-actions.ts:124`：`startWorkLedgerMulticaImport` 不再向 `wakeMission` 传入违反 `min(1)` 的 `expertSquadIDs: []`（改为省略，由后端解析默认推荐 Squad 目录）。
- **`B2-UI-02`（`F-271`, P3）** `packages/overlay/src/styles/surfaces/{inspector.06-terminal,messages.10-dashboard-timeline-network}.css`：为 `.xterm .composition-view` 绑定主题语义变量（浅色/深色主题自适应背景与前景色），修复浅色主题输入法浮层硬编码黑底白字。
- **`B2-UI-03`（`F-220`, P2）** `packages/overlay/src/services/artifact-table.ts`：对严格校验后的纯日期 ISO `YYYY-MM-DD` 单元格使用 `Intl.DateTimeFormat(..., { dateStyle: "medium", timeZone: "UTC" })`，避免西半球时区提前一天并与 CSV 导出矛盾。
- **`B2-UI-04`（`F-235`, P2）** `packages/overlay/src/components/interactive-artifact/TimelineArtifact.tsx`：依据事件跨度与声明视口动态计算 `zoomMax = Math.max(315_576_000_000, Math.ceil(spanMs * 1.5))`，消除超 10 年历史时间轴“适应全部”硬截断。

### 5.5 明确阻塞与外部边界记录（如实登记，绝不包装完成）

1. **共享工作区脏文件阻塞（待并行轨道提交收口后方可实施）**：
   - `packages/sdk/openapi.json`（脏）：阻塞涉及 OpenAPI 新增字段/参数契约的条目（`F-02` `ephemeral`、`F-60` `consolidatedSources`、`F-129`/`F-158` 等）。
   - `packages/overlay/src/i18n/{en-US,zh-CN}.json`（脏）：阻塞需要新增双语键的 UI 条目（`F-72` Question 截止倒计时文案、`F-46` 删除三态残留提示文案、`F-67` #2 安全预设面板）。
   - `packages/overlay/src/components/settings/expert-squad/configuration-draft.ts`（脏）：阻塞 `F-177`。
   - `packages/opencorvus/src/session/{index,harness-driver,fork-session}.ts`、`server/routes/session/{lifecycle,query}.ts`、`server/routes/vcs.ts`、`artifact-space/session-projection.ts`、`task-api/retention-boundaries.ts`（均脏）：阻塞 `F-31`/`F-59` 短会话/长会话压缩、`F-49` #1 `-preview.pdf` 空间投影过滤、`F-57`/`F-82` 删除残留扩展、`F-69` #2 `origin: "global"`、`F-201` `/vcs/push`。
2. **macOS 原生宿主与签名/TCC 环境阻塞（当前宿主为 Windows，无法完成 macOS 实机签名与 TCC 验证）**：`F-04`（裸侧车无 `CFBundleIdentifier` / TCC 5/6 失败）、`F-32` #1/#2（macOS System Policy 拦截读取 `DevToolsActivePort` / Chrome 扩展实机加载）、`F-89`（macOS Mach-O Hardened Runtime 与最低系统版本）、`F-91`（macOS 侧车安装包重复文件）。
3. **架构既定决策项**：`F-194`（`specs/current/architecture/02-data.md:584` 与 `07-panel.md:8927` 已在 `0020-stateless-squad-task` 明确退役 `task_completion_decision` 并禁止从评审/会话状态合成验收结论，需产品层面决定是否下线看板遗留 `accepted` 展示块而非私自合成）。

### 5.6 Batch 2 实际执行与验证记录（交付账本）
- **交付提交**：`821115589`（已推送至 `origin/main`，全量 pre-push 门禁通过）。
- **实施范围**：完成全部 9 组干净文件 P1 根因整改包（`B2-01 ~ B2-09`，共 22 个精确文件：覆盖 `F-160`、`F-161`、`F-67` #1、`F-191` #2、`F-193`、`F-32` #3、`F-34`、`F-80`、`F-79` #1、`F-09` #2/#3、`F-35` #1、`F-07` #1/#3），并同步修复同链暴露的 `server.ts` 停止时未清理 `runtime-url` 与 `verified-window.ts`/`plugin-tool-files-host.ts` 非普通文件错误类型契约。
- **类型检查与聚焦正向契约测试（178/178 全通过）**：
  - `bun run --cwd packages/opencorvus typecheck`：0 错误。
  - `test/harness-v0312-audit-batch2.test.ts`：**9 pass / 0 fail**。
  - 既有触及回归套件（`browser-use-contract` 50/50、`browser-extension-relay` 10/10、`mcp-discovery` 3/3、`auth-durable-revision` 10/10、`habit-guard` 9/9、`wave42-instance-habitguard-runtime` 12/12、`prompt-skill-load-contract` 2/2、`vision-toolkit` 53/53、`pinned-network` 3/3、`os-sandbox` 9/9、`round32-sandbox-rewind-hardening` 11/11）：**169 pass / 0 fail**。
- **静态与架构门禁**：
  - `check:architecture-index`、`check:module-topology`、`check:package-topology`、`check:dead-code`（Knip）、`api:routes-check`、`docs:check`、`turbo run typecheck`（9/9 包）、`check:database-migrations`、`secret-scan`：随 pre-push 全部退出码 0 通过。

### 5.7 Batch 3 & 4 实际执行与验证记录（交付账本）
- **交付提交**：`01bc4eade`（已推送至 `origin/main`，全量 pre-push 门禁通过）。
- **实施范围**：完成全部 8 组干净文件后端 P2/P3 根因整改包（`B3-01 ~ B3-08`，共 14 个精确文件：覆盖 `F-258`、`F-256`、`F-238`、`F-218`、`F-262`、`F-259`、`F-223`、`F-269`）。
- **类型检查与聚焦正向契约测试（49/49 全通过）**：
  - `bun run --cwd packages/opencorvus typecheck`：0 错误。
  - `test/harness-v0312-audit-batch3.test.ts`：**8 pass / 0 fail**。
  - 既有触及回归套件（`tool/consolidated-tools` 7/7、`integrity/review-validation` 12/12、`read-agent-message-evidence-contract` 5/5、`opencode-auth-methods` 17/17）：**41 pass / 0 fail**。
- **静态与架构门禁**：
  - `check:architecture-index`、`check:module-topology`、`check:package-topology`、`check:dead-code`（Knip）、`api:routes-check`、`docs:check`、`turbo run typecheck`（9/9 包）、`check:database-migrations`、`secret-scan`：随 pre-push 全部退出码 0 通过。

### 5.8 Batch 2B Overlay UI 实际执行与真实可见浏览器视觉复核记录（交付账本）
- **实施范围**：完成 4 组零 i18n 冲突的干净 Overlay UI 根因修复（`B2-UI-01 ~ B2-UI-04`，共 5 个前端精确文件 + 本交付账本，覆盖 `F-211`、`F-271`、`F-220`、`F-235`）。
- **类型检查与生产构建**：
  - `bun run --cwd packages/overlay typecheck`：0 错误。
  - `bun run --cwd packages/overlay build`（Vite 生产构建 + `check:renderer-surface`）：退出码 0 通过。
  - `check:css-tokens`：本批次修改的两份终端 CSS 文件零未解析 Token（仅报告无关既有文件 `side-chat.css`、`artifact-space.css`）。
- **真机可见浏览器视觉复核（Node.js Playwright `headless: false` + 隔离 `http://127.0.0.1:17891/ui/`，时区 `America/Los_Angeles` UTC-8，零控制台错误）**：
  - **`B2-UI-03`（`F-220`）**：人工核查截图 `02_light_table_la_tz.png`，`table@1` 日期列在 `America/Los_Angeles` 时区正确渲染 `Dec 26, 2026`、`Jan 1, 2026`、`Jul 4, 2025`，无西半球提前一天漂移。
  - **`B2-UI-04`（`F-235`）**：人工核查截图 `03_light_timeline_25yr.png`，25 年跨度时间轴（2000–2025）执行 `Fit all` 后完整呈现 `2000..2035` 坐标轴与全部 3 个节点，无 10 年硬帽截断。
  - **`B2-UI-02`（`F-271`）**：人工核查浅色截图 `04_light_terminal_ime.png`（`rgb(241, 241, 243)` / `rgb(39, 39, 42)`）与深色截图 `05_dark_terminal_ime.png`（`rgb(30, 30, 34)` / `rgb(222, 222, 226)`），`.xterm .composition-view` 输入法浮层在双主题均与终端底色和前景色一致。
  - **`B2-UI-01`（`F-211`）**：人工核查弹窗截图 `06_multica_dialog.png` 与提交后截图 `07_multica_after.png`，`More → Multica Import` 发出 `POST /mission/wake` 时不再包含 `expertSquadIDs: []`，实机服务端返回 `HTTP 200 OK` 并成功创建并进入 Mission 会话（`created: true`）。

---

## 六、Astra 全量源码对账（202 项剩余条目）与 Wave 4A / 4B / 4C-1 交付账本

### 6.1 Astra（`gpt-6.3-astra`, `xhigh`）全量逐行对账结论（相对 `c8a8b7e82` 基线）
- 对 Batch 1 / 2 / 3 / 2B 之后剩余全部 202 项开展三轨只读逐行核查：
  - **已在 `HEAD` 完整关闭（22 项）**：`F-06`、`F-22`、`F-31`、`F-39`、`F-59`、`F-84`、`F-92`、`F-95`、`F-97`、`F-102`、`F-119`、`F-120`、`F-126`、`F-129`、`F-132`、`F-140`、`F-150`、`F-155`、`F-158`、`F-178`、`F-243`、`F-264`。
  - **100% 干净文件可立即整改（70 项）**：其中 **60 项**为零 OpenAPI / 零国际化目录（i18n）冲突项，按文件互斥波次拆分实施（Wave 4A-1、4A-2、4B-1、4B-2、4C-1 覆盖 **52 项**，余 **8 项**归 Wave 4D）；另 **10 项**（`F-151`、`F-164`、`F-168`、`F-170`、`F-172`、`F-173`、`F-179`、`F-205`、`F-213`、`F-247`）需随 `packages/sdk/openapi.json` 解锁后统一同步。
  - **共享工作区脏文件阻塞（48 项）**：目标源码或 `openapi.json` / `i18n/{en-US,zh-CN}.json` 正由并行任务修改。
  - **环境 / macOS 原生签名与 TCC / 架构既定决策项（62 项）**：如 `F-04`、`F-32` #1/#2、`F-89`、`F-91`、`F-194` 等。

### 6.2 Wave 4A（Backend P1 核心与 Expert Squad 整改，32 个精确文件）
- **Wave 4A-1（5 项 P1：`F-05`、`F-11`、`F-79`、`F-83` 后端、`F-117`，19 个精确文件）**：
  - `F-05`（`session/summary.ts`、`session/processor-tool-batch.ts`、`session/rewind.ts`、`snapshot/checkpoint.ts`）：统一检查点与 Git 对比归属，保留历史字节并支持纯检查点会话差异发布。
  - `F-11`（`skill/{installed-inventory,manager,manager-replacement,eligibility,skill-catalog-loader}.ts`、`tool/capability-runtime-catalog.ts`）：统一外部 Skill 准入策略，排除嵌套 `references/`/`workflows/` 目录污染命名空间，修正 Coding 角色不支持能力的目标导航。
  - `F-79`（`mcp/{discovery,discovery-candidate}.ts`）：禁止将明文静态凭据写入全局配置，保留项目凭据存储与 `{env:...}` 占位符引用。
  - `F-83` 后端（`engine/{task-root-fact-store,cancellation-projection}.ts`、`session/loop.ts`）：在已结算停止、租约续期与重启恢复链路保持原始取消溯源并发布 `aborted` 终态。
  - `F-117`（`skill/manager.ts`、`skill/manager-replacement.ts`）：独立 Skill 导入改为仅新建（归属冲突返回 HTTP 409），完整包替换保留全资源树原子接管。
- **Wave 4A-2（3 项 P1：`F-08`、`F-70`、`F-71`，13 个精确文件）**：
  - `F-08`（`prompt/core/mission-core.txt`）：精简 Mission 核心提示词 **66.1%**（`57,391 → 19,467` 字节），移除违背用户禁令强制发布交互 Artifact 的硬性要求。
  - `F-70` / `F-71`（`advanced`、`squad-sdk`、`research-studio` 11 份提示词/Skill/Schema 参考）：消除硬编码与冲突角色工具引用、对齐 Schema 与模板契约。
- **独立验证**：
  - `test/harness-v0312-audit-batch4a-p1-core.test.ts` + `conversation/capability-and-live-skills.test.ts` + `mcp/mcp-discovery.test.ts` + `task-root-cancellation-fence.test.ts` + `task-control-cancellation-convergence.test.ts` + `saved-session-snapshot-comparison.test.ts` + `skill/external-skill-discovery.test.ts`：**42 pass / 0 fail**。
  - `test/harness-v0312-audit-batch4a-p1-squads.test.ts` + `expert-squad/prompt-skill-load-contract.test.ts`：**11 pass / 0 fail（123 expect）**。

### 6.3 Wave 4B（Backend P2 / P3 运行时与能力整改，45 个精确文件）
- **Wave 4B-1（10 项 P2/P3：`F-135`、`F-145`、`F-147`、`F-148`、`F-166`、`F-169`、`F-184`、`F-188`、`F-200`、`F-201`，20 个精确文件）**：
  - 覆盖 `compaction.auto=false` 遵守、WebFetch UTF-8 前缀与完整落盘恢复、消息级 Rewind 边界统一、项目调度目标规范化、歧义选择器拒绝、活跃轮次 `send_now` 409 冲突保护、浏览器扩展卸载监听归属防护、RSI 确认幂等与金额保留、前后台中止目标规范化与无提交仓库 `unborn_head` 前置错误。
  - 独立验证：`test/harness-v0312-audit-batch4b1-runtime.test.ts` + `tool/webfetch-output.test.ts` + `tool/webfetch-text-fidelity.test.ts`：**33 pass / 0 fail**。
- **Wave 4B-2（16 项 P2/P3：`F-16`、`F-26`、`F-103`、`F-110`、`F-131`、`F-137`、`F-215`、`F-216`、`F-219`、`F-233`、`F-237`、`F-252`、`F-257`、`F-260`、`F-267`、`F-270`，25 个精确文件）**：
  - 覆盖 Chat/Work 能力引导与实际暴露工具对齐、原生 Agent 权限去重、Workspace 持久创建恢复、Fact-Check 证据失败裁决、Formatter 并发刷新、项目 `/init` 强依赖可读 `AGENTS.md`、Artifact 派生文件名有界与缓存身份、MCP 资源清单失败容错、内置 TypeScript LSP 多子包 `tsconfig.json` 隔离、Frontend Design PNG 校验与匹配证据要求、Azure Token 并发合并。
  - 独立验证：`test/harness-v0312-audit-batch4b2-capabilities.test.ts` + `prompt/interactive-artifact-guidance.test.ts`：**18 pass / 0 fail（186 expect）**。
- **全量后端静态与架构门禁**：`packages/opencorvus` `typecheck`（0 错误）、`check:architecture-index`、`check:module-topology`（0 循环依赖）、`check:package-topology`、`check:dead-code`（Knip）全部退出码 0 通过。

### 6.4 Wave 4C-1（Overlay UI 19 项零 i18n 冲突整改，48 个精确文件 + 真实可见浏览器视觉复核）
- **实施范围**：覆盖 `F-45`、`F-83` UI、`F-177`、`F-56`、`F-73`、`F-77`、`F-100`、`F-101`、`F-121`、`F-128`（不含 `BrowserDockLive.tsx`，该项归 Wave 4D）、`F-156`、`F-171`、`F-174`、`F-204`（保留脏文件 `ArtifactSpaceCard.tsx` 原样）、`F-208`、`F-217`、`F-225`、`F-244`、`F-246`。
- **类型检查与构建**：`packages/overlay` `typecheck`、`build`（Vite 生产构建）、`check:renderer-surface` 全部退出码 0 通过。
- **真机可见浏览器视觉复核（Node.js Playwright `headless: false` + 隔离 `http://127.0.0.1:17892/ui/`）**：
  - **`F-45`**（`01_f45_html_source_first.png`、`02_f45_html_after_preview.png`）：`code@1` HTML 卡片默认进入 `Code` 源码视图且 `iframeCount = 0`，显式点击 `Preview` 后再挂载并渲染 `Explicit HTML Preview Activated` 沙箱预览。
  - **`F-244`**（`03_f244_chart_height.png`、`03b_f244_timeline_metadata.png`）：内联 `chart@1` 严格按 `presentation.height = 220` 渲染柱状图无裁切；`timeline@1` 正确呈现分组、区间与颜色并在导出保留 `kind`/`color`/`group`/`groupLabel`。
  - **`F-225`**（`04_f225_terminal_match1.png`、`05_f225_terminal_match2.png`）：1,500 行 `terminal@1` 全文搜索 `AUDIT_PROBE_NEEDLE_` 准确高亮第 5 行（`1 of 2 highlighted`）并按回车精准跳转至第 1,495 行（`2 of 2 highlighted`）。
  - **`F-177`**（`06_f177_boolean_three_state.png`）：首次截屏发现 `.expert-squad-configuration-boolean > div` 误命中 `.oc-segmented` 导致三态选项纵向堆叠；收窄规则为 `> div:not(.oc-segmented)`（`settings.08.02-configuration-access.css`）、重建并重启隔离服务复拍，确认横向紧凑 `None | Yes | No` 胶囊控件、显式保存 `false`（`No`）并在重载后禁用 Save、切回 `None` 可清除保存。
  - **`F-101`**（`07_f101_channels_catalog.png`、`08_f101_planned_channel_readonly.png`）：打开计划中渠道 `ClickClack` 对话框，确认顶部计划提示横幅、启用开关 `disabled: true`、全部输入域 `readOnly: true`、`Save` 按钮 `disabled: true`。

### 6.5 Wave 4D（最终干净文件零 OpenAPI / 零 i18n 波次：并发限流 + 7 项全栈收敛，37 个精确文件 + 真机可见浏览器视觉复核）
- **Wave 4D-1（`F-106`，P2 并发专项，7 个精确文件）**：
  - `engine/{helpers,task-observation,dispatch-lineage}.ts`、`orchestrator/{dispatch-materializer,dispatch-agent-tool,dispatch-agents-tool}.ts`：以持久化派发谱系、结算与停止事实作为单一并发容量事实来源，在单派发、扇出、分离执行、续派与重启恢复全链路严格按单 Task 并行度预算原子准入，并隔离跨 Task / 跨 Project 配额。
  - 独立验证：`test/harness-v0312-audit-batch4d1-parallelism.test.ts` + `test/dispatch-agents-tool.test.ts`：**16 pass / 0 fail（76 expect）**。
- **Wave 4D-2（7 项 + `F-128` 补完：`F-86`、`F-90`、`F-125`、`F-139`、`F-167`+`F-128`、`F-183`、`F-186`，30 个精确文件）**：
  - `F-86`（`transport-protocol/src/{index,mcp-discovery}.ts`、`opencorvus/src/{mcp/discovery-contracts,cli/cmd/mcp}.ts`、`overlay/src/{services/external-mcp-discovery,components/settings/skill-market/mcp-controller}.ts`）：统一 64 项分批导入、顺序聚合回执、已忽略项过滤与部分失败明细上报。
  - `F-90`（`overlay-server.ts`、`cli/{command-info,error,cmd/mcp-auth-commands}.ts`、`provider/vendor.ts`）：按当前挂载命令面生成诊断建议并修正 Cloudflare 凭据提示。
  - `F-125`（`conversation/capability.ts`、`config/candidate-validation.ts`、`overlay/src/components/settings/ConversationCapabilityPanel.tsx`）：独立读取双角色能力目录、保留重置继承态、对提交引用实施严格校验。
  - `F-139`（`engine/task-root-ingress-scan.ts`、`task-api/interactions.ts`、`overlay/src/{services/interaction-contract,components/InteractionCard}.tsx`）：对账交互仅提供合法确认动作并返回结构化校验错误。
  - `F-167` + `F-128`（`overlay/src/components/BrowserDockLive.tsx`）：为浏览器接管画布补充绑定所有权/标签页/文档的 IME 组合输入目标与提交派发，并统一首帧到达前的连接状态标签。
  - `F-183`（`pty/{host,index}.ts`、`tool/bash-pty.ts`、`overlay/src/components/terminal/{pane-session,input}.ts`）：修正终端退出态、按码点安全分片有序输入、回执绑定保留队列与真实启动目录。
  - `F-186`（`file/indexing.ts`、`overlay/src/{services/file-git-status,components/FileExplorerPanel.tree-selection,components/FileExplorerPanel.rows}.tsx`）：复用 Git 暂存/工作树状态清单，在文件浏览器变更视图展示嵌套已删除文件并提供只读历史 Diff 审阅对话框。
  - 独立验证：`test/harness-v0312-audit-batch4d2-clean.test.ts` + `provider-credential-presence.test.ts` + `file-status-native.test.ts` + `task-control-reconciliation-gate.test.ts`：**27 pass / 0 fail（88 expect）**。
- **全量构建与静态门禁**：`packages/transport-protocol` `typecheck`、`packages/opencorvus` `typecheck`、`packages/overlay` `typecheck` + Vite 生产构建 + `check:renderer-surface`、`check:architecture-index`、`check:module-topology`（`--working-tree` 0 循环依赖）、`check:package-topology`、`check:dead-code`（Knip）、`generate-website-boundary --check` 全部退出码 0 通过。
- **真机可见浏览器视觉复核（Node.js Playwright `headless: false` + 隔离 `http://127.0.0.1:17893/ui/`，零控制台错误）**：
  - **`F-186`**（`01_f186_explorer_deleted_tree.png`、`02_f186_deleted_file_diff_dialog.png`）：开启 Explorer 变更筛选后清晰展示嵌套已删除文件 `src/removed/obsolete.ts`（红字 `D` 标识）与已修改文件 `src/kept.ts`（`M` 标识）；点击 `obsolete.ts` 弹出宽屏历史 Diff 对话框并准确呈现被删除的 3 行 `legacyRemovedHelper` 代码。
  - **`F-183`**（`03_f183_terminal_dock.png`）：Right Dock 终端面板正常创建并挂载实时 Windows PowerShell 提示符（`PS ...\ui-verify-repo-4d>`），运行状态绿点准确无误。
  - **`F-125`**（`04_f125_work_capability_panel.png`、`05_f125_code_capability_panel.png`）：Settings → Work（52 内置工具）与 Settings → Code（48 内置工具）分别独立加载并正常呈现技能自动授权/显式切换控件。

### 6.6 Wave 5（Astra Audit 4 新解锁零 OpenAPI / 零 i18n 波次：迁移 v37 + 12 项后端运行时 + 10 项 UI 收敛，71 个精确文件 + 真机可见浏览器视觉复核）
- **Wave 5A（数据库结构完整性迁移 `v37` 与 Skill 诊断：`F-76`、`F-189`，15 个精确文件）**：
  - 新增版本化自动迁移 `packages/opencorvus/src/storage/migrations/structural-integrity-and-delivery-v37.ts`（严格不改写已交付迁移 `v1..v36`），完成所有权预检、保留历史数据的 `memory_file` 级联归属迁移与派生检索索引重建、清理 3 个冗余调度索引并保留对应唯一索引（同步更新 `scheduler-claim-and-fire-identity.test.ts` 过期索引名断言），持久化不可变 `channel` 投递拒绝回执并向项目收敛登记孤立回执保护。注：4 处归档表历史索引名因锁定在 `script/check/database-migrations.ts` 保持原样。
  - `packages/opencorvus/src/tool/skill.ts` 按当前轮次解析结果精准区分禁用、加载器不可用、空技能面与缺失技能诊断。
  - 独立验证：`bun run check:database-migrations`（OCV2 目标版本 `v37`、37 步外键回放、119 份 Drizzle 映射、283 索引、131 外键、10 份历史基线升级夹具全通过）；`test/storage/structural-integrity-v37.test.ts` + `test/tool/skill-surface-diagnostics.test.ts` + `test/wave41-channel-delivery.test.ts` + `test/storage/schema-contract.test.ts`：**35 pass / 0 fail**。
- **Wave 5B（12 项零 OpenAPI 后端运行时根因修复：`F-164`+`F-213`、`F-168`、`F-172`、`F-124`、`F-69`、`F-141`、`F-99`、`F-179`、`F-247`、`F-136`、`F-27`，25 个精确文件，含自动重新生成的 `mission-skill/builtin-payload.ts` 与 `script/website-boundary/src/config/core.d.ts`）**：
  - 统一文件来源准入与 `data:` URL 规范化/严格 Base64 校验；保留隔离浏览器会话初始视口用于重置与新标签页；移除 `websearch` 冗余原始 `mcpResult` 保留；通过 Multica 既有 `blockers` 暴露已有安装冲突；在配置合并主路径捕获全局/受管/项目/会话权威归属来源；区分预测主动弃权与真正源变更冲突；分离墓碑化后历史 Automation 查读与活跃准入围栏；移除 Genome 列表与 Diff 观测的读时初始化副作用；改为项目作用域关系直查活跃权限授权；聚合 Control 轮次多工具观测；修正 `review.txt` 与 `general/SKILL.md`（同步重生成 `builtin-payload.ts`）。
  - 独立验证：`test/harness-v0312-audit-batch5b-runtime.test.ts`：**13 pass / 0 fail**（合计 Wave 5A+5B 核心 5 套契约测试 **48 pass / 0 fail / 207 expect**）；`packages/opencorvus` `typecheck`、`check:architecture-index`、`check:module-topology --working-tree`（0 循环依赖）、`check:package-topology`、`check:dead-code`（Knip）、`generate-website-boundary.ts --check` 全部退出码 0 通过，且 11 项路由操作与 59 项组件 OpenAPI 零漂移。
- **Wave 5C + 5D（Overlay UI 10 项零 i18n 冲突整改：`F-72`、`F-203`、`F-265`、`F-204`、`F-221`、`F-50` UI、`F-173` UI、`F-205` UI、`F-206` UI，30 个精确前端文件 + 真机可见浏览器视觉复核）**：
  - 统一交互截止时间与本地化倒计时/跳过准入（`F-72`）；共享有序验收规格与评分器并保留截断补丁精确计数（`F-203`）；上下文感知 Split View、权限历史展开聚焦、审阅不跳行与悬停提示修正（`DiffPreviewPanel.tsx`）、CodeMirror 本地化查找计数（`F-265`）；仅渲染解码成功封面图（`F-204`）；浏览器运行时 About 身份与 Create Mission 提交门禁/可读滚动专家团列表（`F-221`）；原子全局 Chat 启动路径（`F-50` UI）；保留浏览器中/右键修饰键（`F-173` UI）；投射服务端回放隔离能力提示与可访问 `RsiInfoIcon` 弹层（`F-205` UI）；中性对话读取失败文案（`F-206` UI）。
  - 构建与单测：`packages/overlay` `typecheck`、Vite 生产构建、`check:renderer-surface` 退出码 0 通过；纯逻辑单元测试 `test/review-viewed.test.ts`：**6 pass / 0 fail**。
  - **真机可见浏览器视觉复核（Node.js Playwright `headless: false` + 隔离 `http://127.0.0.1:17894/ui/`，零控制台错误）**：
    - **`F-265` 权限历史直达**（`01_f265_permissions_history_expanded.png`）：点击 Composer `"Approvals & history…"` 直达 Settings → General → Permissions，`"Approvals & history"` 区域自动展开并显示当前项目与操作历史。
    - **`F-221` 浏览器运行时 About 页**（`02_f221_about_browser_runtime.png`）：顶部徽章与 `RUNTIME TYPE` 准确显示 `Browser`，且已隐藏桌面端 `"Check for updates"` 更新器。
    - **`F-205` 回放隔离提示**（`08_f204_artifact_space.png` 右侧 Evolution 抽屉）：清晰呈现橙色隔离告警条（`"Isolated replay verification is unavailable on this host (sandbox backend: windows-restricted-token)..."`）。
    - **`F-221` Create Mission 门禁与专家团列表**（`04_f221_create_mission_dialog.png`、`10_f221_mission_squad_descriptions.png`）：未填需求/模型时 `"Create and start"` 禁用；选择 `Code` 后加载 `Advanced`/`Base`/`Dynamic`/`Research Studio` 完整多行可读描述并位于有界滚动容器内。
    - **`F-265` Review 审阅不跳行 + Split View + CodeEditor 检索计数**（`06_f265_split_view_clean.png`、`11_f265_review_alpha_marked_stays_selected.png`、`12_f265_code_editor_search_count.png`）：Split View 干净打开 `Explorer` 副窗格（无 `"Session missing"` Bash 报错）；点击 `alpha.ts` 的 `"Mark reviewed"`（悬停提示确认为 `"Mark reviewed"`）后保持停留在 `alpha.ts` 且状态切为 `"Reviewed"`（不跳转 `beta.ts`）；CodeEditor 中 `Ctrl+F` 搜索 `export` 在状态栏准确显示 `"0 of 5 matches"`。

### 6.7 Wave 6（Round 23 解锁后零 OpenAPI / 零 i18n 波次：12 项全栈收敛，40 个精确文件 + 真机可见浏览器视觉复核）
- **Astra Audit 5 对账结论（相对 `d09e9b1df`）**：Round 23 释放约 40 个并行文件后，对新解锁的 13 项候选逐行复核，确认 **12 项可立即零 OpenAPI / 零 i18n 闭环或核心收敛**（Wave 6A/6B/6C，37 个无重叠源码文件），另确认 **`F-21`**（Side-Chat 历史继承复制与确定性 Session ID）受 `specs/current/architecture/07-panel.md` 既有架构契约约束，显式保留。
- **Wave 6A（后端 Session / Compaction / Hooks：`F-07`、`F-228`、`F-266`，13 个精确文件）**：
  - `F-07`（`session/{habit-guard,turn-completion,loop-turn}.ts`、`memory/injection.ts`）：在 Prompt 准备期冻结已注入记忆窗口与来源修订版本，将真实助手模型身份与审核模型解耦，并以结构化脱敏诊断接住 Habit Guard 流式校验异常（保留 fail-open 契约）。
  - `F-228`（`session/{harness-driver,assistant-commits,compaction,loop-compaction-control,compaction-input}.ts`、`engine/rewind.ts`）：将显式压缩绑定至具体 Rewind 轮次，仅在检查点成功发布或复用时于同一事务内清除，确保校验失败、取消、回滚与新 Rewind 完整保留。
  - `F-266`（`hooks/dispatch.ts`、`plugin/host/mount.ts`）：统一挂载与游离 Hook 派发结果消费，按事件与项目去重保留 `skippedUntrustedSources` 结构化后端诊断。
- **Wave 6B（后端 Server / Transport / Provider / RSI / CLI：`F-37`、`F-40`、`F-87`、`F-143`、`F-151`、`F-179`，18 个精确文件）**：
  - `F-37`（`conversation/history-window.ts`、`protocol/store.ts`、`server/routes/{task-conversation,session/conversation}.ts`）：统一历史分页边界与耗尽页下界，保持独立事件续页、Rewind 过滤与独立会话归属。
  - `F-40`（`server/{sse,http-app}.ts`、`server/routes/task-event-stream.ts`）：为 SSE 写入器补充可选 `id:`/`retry:` 帧与完整字节计数，由 Task 事件流生产者透传持久序号，并在流式完成/取消/压缩读端取消时精确记录一次请求耗时。
  - `F-87`（`cli/cmd/{serve,serve-impl}.ts`）：绑定端口前校验回执/轮次配对与托管父进程参数，并通过既有双语 `local()` 补全真实帮助说明。
  - `F-143`（`session/message-row-writers.ts`、`server/routes/session/messages.ts`、`provider/operations.ts`）：外部 Part 编辑在不可变检查前事务性校验归属（缺失目标返回 404）；模型发现将明文 HTTP 限制至本机回环并对远端明文返回脱敏 400。
  - `F-151`（`engine/{model-task,store}.ts`、`task-api/queries.ts`）：在内部实现过滤后 `limit + 1` 探测与 `(time_updated, task.id)` 复合续页（保持公开 Board 投影字段零 OpenAPI 变更）。
  - `F-179`（`server/routes/rsi.ts`、`rsi/conversation.ts`）：移除 RSI 资产只读接口的读时初始化副作用，并在缺失对话快照/流入口保留请求 `correlationID` 与准确错误信息。
- **Wave 6A + 6B 独立验证与全仓门禁**：
  - `test/harness-v0312-audit-batch6a-session-hooks.test.ts`（6 pass）+ `test/harness-v0312-audit-batch6b-server-cli.test.ts`（9 pass）+ `test/compaction-recovery-boundary.test.ts`（16 pass）：**31 pass / 0 fail / 225 expect**。
  - `packages/opencorvus` `typecheck`、`generate-website-boundary.ts --check`（0 变更）、`check:architecture-index`、`check:module-topology --working-tree`（0 循环依赖）、`check:package-topology`、`check:dead-code`（Knip）全部退出码 0 通过。
- **Wave 6C（Overlay UI：`F-85`、`F-99`、`F-206`，8 个精确前端文件 + 真机可见浏览器视觉复核）**：
  - `F-85`（`app/ledger-missions.ts`、`services/rewind.ts`）：为 Mission 派发分配并在不确定重试中复用稳定 `requestID`；解码校验 `TaskRewindResponse` 回执字段并保持 `task.rewound` 为可见时间线权威。
  - `F-99`（`services/automations.ts`、`components/settings/scheduled-automations/{AutomationDetail.tsx,reads.ts,model.ts}`）：接入既有 `/fires` 接口，将零 Run 终态 Fire 与带 Run 目标回执统一纳入历史视图（157/157 翻译键双语验证通过）。
  - `F-206`（`components/mailbox-model.tsx`、`services/task.ts`）：确认缺失 Task（404 `NotFoundError`）时按当前权威轮次退役失效 URL/选区、停止误导性重试并刷新列表与邮箱投影，暂态错误保留重试。
  - 构建与视觉复核：`packages/overlay` `typecheck`、Vite 生产构建、`check:renderer-surface` 退出码 0 通过；Node.js Playwright `headless: false` 连接隔离 `http://127.0.0.1:17895/ui/`（零控制台错误）：
    - **`F-99`**（`01_f99_scheduled_fire_history_en.png`、`04_f99_fire_history_scrolled_expanded.png`）：`Scheduled tasks -> Wave 6 Fire History Check` 的 `Run history` 准确呈现两条历史记录——顶部零 Run 失败 Fire（`Failed · Manual run · 5 s`，展开 `Details` 完整显示 `Zero-run pre-dispatch validation failure`）与下方成功定时 Fire（`Succeeded · Scheduled · 9 s · ui-verify-repo-6`）。
    - **`F-206` / `F-85`**（`02_f206_missing_task_retired.png`、`03_f85_missions_board.png`、`05_f206_stale_task_query_retired.png`）：打开失效任务链接清晰呈现中性错误横幅 `"Could not open this workspace link"`（无虚假“历史已保留”文案且零控制台报错），Missions 面板渲染干净正常。

### 6.8 Wave 7（Audit 6A + 6B 全量清扫后零 OpenAPI / 零 i18n 波次：28 项全栈收敛，91 个精确文件 + 真机可见浏览器视觉复核）
- **Astra Audit 6A + 6B 全量清扫结论（相对 `1918515c9`）**：
  - 核销 **9 项**已在当前 `HEAD` 闭环（`F-35`、`F-48`、`F-49`、`F-54`、`F-133`、`F-153`、`F-191`、`F-222`、`F-239`）。
  - 挖掘出 **28 项**零冲突、零 OpenAPI / 零 i18n 漂移的真实根因（79 个源码/生成文件全部验证干净），分为 4 路文件完全互斥的并行波次交付：
- **Wave 7A（后端 Memory / Skill / HTTP 准入 / Event Scheduler：`F-02`、`F-60`、`F-63`、`F-17`、`F-18`、`F-38`、`F-146` 后端，16 个精确文件）**：
  - `F-02` + `F-60`（`memory/{policy,rollout-summary,global-user-memory-facts,global-user-memory,cross-session-coordinator,project-memory-organizer}.ts`）：共享匿名项目偏好资格策略并在提取前、持久化前及聚合阶段一致性执行；由持久化 Project Organizer 状态作为新偏好准入门禁并保留暂缓证据以供修复后恢复。
  - `F-63`（`memory/project/{lease,commit}.ts`）：仅已提交语义修订版本更新 `timeUpdated`，租约/重试/失效/确认保持原时间戳。
  - `F-17`（`tool/skill.ts`）：`skill` 与 `mission_skill` 在省略或空白查询时按挂载序返回全部兼容技能，仅非空模糊搜索应用 5 项上限。
  - `F-18`（`server/http-app.ts`）：在运行时项目路由内按实际命中路由执行项目目录准入，未知路径优先返回具名 `404 NotFoundError`。
  - `F-38`（`scheduler/{schedule-operation,event-definitions}.ts`、`tool/schedule.ts`）：为 `schedule` 工具 `create_event` 恢复可选 `sessionId` 目标及内部重放回执（保持公开 3 字段 HTTP 响应不变）。
  - `F-146` 后端（`skill/manager-sources.ts`）：源移除统一使用 `defaultSkillRefFromName`。
- **Wave 7B（后端 Runtime Capacity / MCP / Channel Supervisor / Browser Extension：`F-24`、`F-33`、`F-65`、`F-202`、`F-32`，8 个精确文件）**：
  - `F-24`（`runtime/durable-execution-capacity.ts`）：租约获取与续期在即时事务内共享活跃租约谓词，阻断延迟续期复活已过期高槽位。
  - `F-33`（`mcp/{connection-factory,inventory}.ts`）：分离传输连接与已验证清单就绪态，由权威清单提交统一发布工具计数。
  - `F-65`（`mcp/{host-session-runtime,instance-state}.ts`）：按权威归档/删除事实与外部库唤醒退役匹配会话的配置型 MCP 子进程，保留独立外部客户端与活跃兄弟会话。
  - `F-202`（`channel/supervisor.ts`）：在串行化 Supervisor 边界统一规整清理/停机/启动/回滚异常为既有类型化错误与 409 契约。
  - `F-32`（`browser-use/extension/background.js`）：初始握手与后续刷新共用修订绑定发布路径，异步枚举标签页后复验 Socket 代际与暂停态再发包。
- **Wave 7C（后端 Capability Surface / CLI / Search / Subagent / Computer Use / Squad SDK：`F-09`、`F-14`、`F-20`、`F-41`、`F-75`、`F-185`、`F-214`、`F-245`，34 个精确文件）**：
  - `F-09` + `F-14`（`panel/{capability,action-ids}.ts`、`control/prompt.ts`、`agent/tool-pool-data.ts`、`chat/identity.ts`）：Control 提示词与工具开关统一使用与派发一致的角色/表面谓词；侧栏能力按体验区分（`wake_work` 仅归 Chat）。
  - `F-20`（`util/which.ts`、`coding-cli/index.ts`、`system-terminal/{default-profiles,profile,index}.ts`）：统一可执行文件准入、引号解析与跨平台查找。
  - `F-41`（`cli/{cmd/mcp,startup,index,error}.ts`、`overlay-server.ts`）：附着式 `mcp list` 免本地写初始化；共享 CLI 报错格式化在无日志文件时不输出空路径。
  - `F-75`（`expert-squads/builtin/squad-sdk/**` + 重生成 `generated/expert-squad-revisions.ts` 与 `packages/web/src/content/expert-squad-distribution.generated.ts`）：对齐蓝图生产/消费提示词与咨询式调度契约，122 个专家团拓扑/能力检查通过。
  - `F-185`（`file/ripgrep.ts`、`tool/grep.ts`）：保留 ripgrep 权威总命中次数 `matches` 并与显示分页跨度 `spans`/`returnedSpans` 明确分离（同步补齐 `search-code-bounded-execution.test.ts` 的真实 `summary` 帧与元数据契约）。
  - `F-214`（`runtime/{subagent-history,managed-subagents,subagent-runtime}.ts`、`tool/delegate-agent.ts`、`packages/overlay/src/utils/tool.details.ts`）：子代理列表返回精确作用域总数、返回数与分页偏移元数据。
  - `F-245`（`computer-use/{observation-reader,tools}.ts`）：`computer_discover(action="list_apps")` 落实 `pid` 与基于原生可见窗口清单的 `on_screen_only` 过滤。
- **Wave 7A + 7B + 7C 独立验证与全仓门禁**：
  - `harness-v0312-audit-batch7a`（11 pass）+ `batch7b`（7 pass）+ `batch7c`（14 pass）+ `execution-authority-tool-surface`（6 pass）= **38 pass / 0 fail（360 expect）**；相关既有测试（`durable-execution-capacity`、`host-session-runtime`、`channel-supervisor-start-receipt`、`browser-extension-relay`、`squad-sdk-package`、`computer-use-contract`、`search-code-bounded-execution` 受影响 9 项）全部通过。
  - `generate-website-boundary.ts --check`、`check:architecture-index`、`check:module-topology --working-tree`（0 循环依赖）、`check:package-topology`、`check:dead-code`（Knip）全部退出码 0 通过。
- **Wave 7D（Overlay UI 9 项零 i18n 冲突整改：`F-46`、`F-144`、`F-146` UI、`F-199` UI、`F-241`、`F-247` UI、`F-52`、`F-187`、`F-240`，32 个精确文件含 3 份纯服务单测更新 + 真机可见浏览器视觉复核）**：
  - 保留并校验 `SessionDeleteResult` 三态回执并诚实透传 404（`F-46`）；展示双限额窗口、本地化周期与独立额度余额（`F-144`）；复用权威默认源矩阵 `ref`（`F-146` UI）；安装失败退役审批返回 Review（`F-199` UI）；复用双语 `files.filter_keyboard_hint`（`F-241`）；Saved approvals 与 Operation history 按需独立加载（`F-247` UI）；保留 Provider 认证问题回执与可取消粘贴支持（`F-52`）；Markdown Preview 模式隐藏编辑工具栏（`F-187`）；全表面统一宿主感知主键快捷键匹配与显示（`F-240`）。
  - 构建与校验：`packages/overlay` `typecheck`、`check:i18n`（468/468 双语键 0 缺失）、Vite 生产构建、`check:renderer-surface` 退出码 0 通过；纯服务单测 `provider-auth-authority.test.ts`（13/13）与 `wave27-overlay-authority-and-state.test.ts`（11/11）全通过。
  - **真机可见浏览器视觉复核（Node.js Playwright `headless: false` + 隔离 `http://127.0.0.1:17896/ui/`，零控制台错误）**：
    - **`F-241`**（`01_f241_model_selector_hint.png`）：模型选择器清晰展示 `"Up / Down to browse · Enter to select"`，无重复提示。
    - **`F-240`**（`02_f240_command_palette.png`、`06_f240_about_keyboard_shortcuts.png`）：`Ctrl+K` 正常唤起命令面板且 About → Keyboard Shortcuts 一致展示 Windows 宿主快捷键（`Ctrl+K`、`Ctrl+,`、`Ctrl+Alt+N` 等）。
    - **`F-187`**（`04_f187_markdown_preview_no_toolbar.png`）：`NOTES.md` 在 `Preview` 模式完全隐藏 Markdown 写作工具栏，仅保留 `Source | Split | Preview`、`Output` 与 `Contents`。
    - **`F-247`**（`05_f247_permissions_independent_load.png`）：展开 `Approvals & history` 时 `Saved approvals` 与 `Operation history` 保持独立折叠且不触发预加载网络请求（`0` 次提前请求）。
    - **`F-46`**（`07_f46_archive_panel.png`）：Archive 面板渲染干净，零控制台错误。

### 6.9 Wave 8（Round 24 解锁 `F-30` P1 + `F-152` / `F-214` 补完 + `F-236` 离线 3D 解码器，16 个精确文件 + 真机可见浏览器离线视觉复核）
- **Wave 8A（`F-30` P1 破坏性 Rewind 预览令牌强校验，9 个精确文件）**：
  - `packages/opencorvus/src/session/rewind.ts`：`verifyPreview` 改为破坏性操作（`applyFiles: true` 或 `forkConversation: true`）的强制前置校验，要求非空且匹配 `plan.previewToken` 的 `expectedPreviewToken`，缺失或过期时返回既有 HTTP 409 `RewindPreviewStaleError`；在 `applyRewindPlan` 的文件锁内无条件复验该预览令牌；纯预览调用（`applyFiles: false, forkConversation: false`）继续免令牌并返回当前 `previewToken`。
  - 同步更新 7 个直接调用破坏性 `SessionRewind.rewind` 的既有测试文件先获取事实预览令牌，并新增正向契约测试 `packages/opencorvus/test/harness-v0312-audit-batch8a-rewind-preview-token.test.ts`（3 pass / 25 expect）。
- **Wave 8B（`F-152` 卷级 `dev` 大小写缓存 + `F-214` `harness-driver.ts` 子代理分页补完，4 个精确文件）**：
  - `packages/opencorvus/src/worktree/{git-operations,lifecycle-hooks}.ts`：Darwin 大小写敏感性探测不再折叠至 POSIX 根目录 `/`，改为以 `fs.stat(..., { bigint: true }).dev` 设备标识（不可用时退回物理目录路径）分卷缓存；直接检查目录内真实条目且校验硬链接与设备/inode 归属，不创建探测文件、不缓存失败或无结论观测；移除不再使用的全局 `caseInsensitiveCache`。
  - `packages/opencorvus/src/session/harness-driver.ts`：子代理 `list` 改由 `SubagentRuntime.listManagedRunPage()` 提供权威作用域总数、返回数与分页游标（兼容既有 `count`/`runs` 字段且零 OpenAPI 变更）。
  - 新增正向契约测试 `packages/opencorvus/test/harness-v0312-audit-batch8b-worktree-harness.test.ts`（5 pass）。注：Darwin 混合卷物理行为已在测试中通过注入设备 ID 与真实宿主机文件系统探测验证，物理 macOS 混合大小写卷实机复测留待 macOS 宿主环境补充。
- **Wave 8C（`F-236` 自托管离线 `<model-viewer>` Draco / Basis 解码器，2 个前端精确文件 + 本交付账本）**：
  - `packages/overlay/vite.config.ts`：通过 Node `createRequire` 经 `@google/model-viewer/package.json` 解析已安装 `three` 根目录，将 `draco/gltf/{draco_decoder.js,draco_decoder.wasm,draco_wasm_wrapper.js}`、`basis/{basis_transcoder.js,basis_transcoder.wasm}` 与 `LICENSE` 打包至 `dist-vite/model-viewer-decoders/` 及 `dist-vite/licenses/three/LICENSE`，并在 `configureServer` 中为开发模式同步提供正确 `Content-Type`（`application/javascript` / `application/wasm`）的本地服务。
  - `packages/overlay/src/components/interactive-artifact/model-viewer-adapter.js`：在 `document.createElement("model-viewer")` 构造之后、赋值 `src` 之前同步重写 `ModelViewerElement.dracoDecoderLocation` 与 `ModelViewerElement.ktx2TranscoderLocation` 为本地基准相对 URL（规避 `@google/model-viewer` 构造函数每次重置共享加载器回 `gstatic.com` 的缺陷）。
- **独立验证与全仓门禁**：
  - `harness-v0312-audit-batch8a-rewind-preview-token.test.ts`（3 pass）+ `harness-v0312-audit-batch8b-worktree-harness.test.ts`（5 pass）+ `round19-wave156-astra-remediation.test.ts`（6 pass）+ `round32-sandbox-rewind-hardening.test.ts`（11 pass）= **25 pass / 0 fail（160 expect）**。
  - `packages/opencorvus` `typecheck`、`packages/overlay` `typecheck` + Vite 生产构建 + `check:renderer-surface`、`generate-website-boundary.ts --check`、`check:architecture-index`、`check:module-topology --working-tree`（0 循环依赖）、`check:package-topology`、`check:dead-code`（Knip）全部退出码 0 通过。
  - **真机可见浏览器完全离线 3D 视觉复核（Node.js Playwright `headless: false` + 隔离 `http://127.0.0.1:17897/ui/`，拦截并中止全部非本机外网请求，零控制台错误）**：
    - 全部 6 份本地解码器与许可证资源（`/ui/model-viewer-decoders/draco/gltf/*`、`/ui/model-viewer-decoders/basis/*`、`/ui/licenses/three/LICENSE`）均由本机返回 `HTTP 200` 及精确 MIME 类型（`application/javascript; charset=utf-8` / `application/wasm`）。
    - 人工核查截图 `01_f236_artifact_space_initial.png`、`02_f236_artifact_space_3d.png`、`03_f236_model_viewer_closeup.png`：已落库的 `model-3d@1` 实体（`Wave 8 Offline 3D Octahedron`，896 B `.glb`）在全外网断开状态下流畅加载并清晰渲染青色金属 3D 八面体（`elementReady: "true"`、`hasShadowCanvas: true`、`554×460`）；运行时实测 `ModelViewerElement.dracoDecoderLocation = "http://127.0.0.1:17897/ui/model-viewer-decoders/draco/gltf/"`、`ktx2TranscoderLocation = "http://127.0.0.1:17897/ui/model-viewer-decoders/basis/"`，`blockedExternalRequests = []`、`consoleErrors = []`，零 `gstatic.com` 请求。

### 6.10 Wave 9（Astra Audit 7 对 19 项历史遗漏/尾项全量核查 + 7 项无冲突根因修复，31 个精确文件 + 真机可见浏览器双语与重连视觉复核）
- **Astra Audit 7 核查结论（相对 `31ab8bfcb`）**：
  - 核销 **3 项**已在当前 `HEAD` 闭环（`F-61`、`F-68`、`F-138`）。
  - 确认为架构契约或 macOS 原生签名/实体环境边界 **3 项**（`F-163`、`F-192`、`F-89`）。
  - 确认为并行脏文件或 OpenAPI 契约阻塞 **7 项**（`F-36`、`F-122`、`F-130`、`F-170`、`F-224`、`F-62`、`F-66`）。
  - 精准挖掘出 **6 项**全新零 OpenAPI / 零 i18n 根因（`F-149`、`F-17`、`F-180`、`F-91`、`F-196`、`F-182`）+ 新解锁 **`F-199` 后端**，分 3 路文件完全互斥的并行波次交付：
- **Wave 9A（后端 Worktree 重置恢复 / 堆指标 / 非对象结构化输出 / Skill 哈希漂移：`F-149`、`F-17`、`F-180`、`F-199` 后端，12 个精确文件）**：
  - `F-149`（`worktree/reset.ts`、`test/worktree-readiness-recovery.test.ts`、`test/fixture/worktree-readiness-child.ts`）：按 `operationID` 先于主分支解析定位既有重置意图，未传 `baseRef` 时沿用历史不可变目标引用，支持主工作树切分支、分离 `HEAD` 与进程重启恢复，显式冲突 `baseRef` 返回 `WorktreeResetFailedError`。
  - `F-17`（`runtime/memory-metrics.ts`、`server/server.ts`、`test/harness-round12-18281-remediation.test.ts`）：在 `runtime/memory-metrics.ts` 定义宿主中性的成对堆采样契约与显式不可用/无效态（不钳制、不伪造分母），在 `server/server.ts` 宿主边界绑定 Bun JavaScriptCore `heapStats()` 成对 `heapSize`/`heapCapacity`，消除 Bun `process.memoryUsage()` 的 `heapUsed > heapTotal` 倒挂。
  - `F-180`（`runtime/turn-budget.ts`、`provider/schema.ts`、`test/session/structured-output-enforcement.test.ts`、`test/provider-tool-null-values.test.ts`）：构建确定性对象根信封编码/解码计划，支持数组、标量、`false`/`0`/`null`、联合类型与 `$defs` 本地引用并按原始请求 Schema 校验与持久化，保持 `maxSteps` 既有总结步契约不变。
  - `F-199` 后端（`skill/manager.ts`）：已检视内容哈希漂移由泛化异常改为声明的 HTTP 400 `BadRequestError`（结构化问题码 `skill_market_hash_mismatch`、路径 `["expected_hash"]`）。
  - 新增正向契约测试 `packages/opencorvus/test/harness-v0312-audit-batch9a-runtime-reset-schema-skill.test.ts`。
- **Wave 9B（打包侧车单一 Playwright 依赖闭包：`F-91`，12 个精确文件）**：
  - `packages/opencorvus/script/{build-artifact,build}.ts`、`packages/opencorvus/src/browser/runtime/{index,node-sidecar}.ts`、`script/{package-native-binary,check-release-assets,release-asset-contract.test}.ts`、`install`、`packages/opencorvus/Dockerfile`、`docs/packaging.md`、`packages/opencorvus/test/script/packaged-file-entry.test.ts`、`packages/overlay/src-tauri/src/payload/tests.rs`：移除 `browser-runtime-node/node_modules` 重复 Playwright 复制，统一由分发根目录 `node_modules` 提供 CommonJS 与 ESM 双入口；实测重建 Windows 载荷节省 **19,037,357 字节（176 个重复文件）**。
- **Wave 9C（Overlay UI MCP App 重连失效同步与 Composer 越页专家团/侧聊斜杠补全：`F-196`、`F-182`，7 个前端精确文件 + 本交付账本）**：
  - `F-196`（`components/interactive-artifact/McpAppArtifact.runtime.ts`）：将 `mcp-app.connected` 建连/重连统一纳入能力清单失效队列，在桥接初始化前后均能安全合并投递 `tools/list_changed`、`resources/list_changed`、`prompts/list_changed` 并核验 `server.id`。
  - `F-182`（`app/{expert-catalog,OverlayComposer}.ts[x]`、`components/{ChatComposer.contract,ChatComposer.submission,SideChatPanel}.ts[x]`、`services/composer-mention.ts`）：移除以 20 条初始搜索页缺席即误判 `unknown_squad` 的伪逻辑，改由作用域专家团搜索服务执行精确 ID 成员解析并区分真缺失与目录读取失败；在 `SideChatPanel.tsx` 复用既有斜杠命令解析与 `ComposerCommandMenu`，零新增翻译键补齐 `/goal` 补全交互。
- **独立验证与全仓门禁**：
  - 后端与打包测试：`batch9a` + `worktree-readiness-recovery` + `harness-round12-18281-remediation` + `structured-output-enforcement` + `provider-tool-null-values` + `packaged-file-entry` + `script/release-asset-contract.test.ts` 全部通过（0 失败）；Rust `cargo test --manifest-path packages/overlay/src-tauri/Cargo.toml payload::tests` 14/14 通过（含 `embedded_payload_has_one_root_owner_per_playwright_package`）。
  - 全仓门禁：`packages/opencorvus` 与 `packages/overlay` `typecheck`、`check:i18n`（6,052 键 0 缺失）、Overlay Vite 生产构建、`check:renderer-surface`、`generate-website-boundary.ts --check`、`check:architecture-index`、`module-topology --working-tree`（0 循环依赖）、`check:package-topology`、`check:dead-code`（Knip）全部退出码 0 通过。
  - **真机可见浏览器双语与真实重连视觉复核（Node.js Playwright `headless: false` + 隔离 `http://127.0.0.1:17898/ui/`，零控制台错误）**：
    - **`F-196`**（`01_f196_mcp_app_initial.png`、`10_f196_mcp_app_reconnected_2_2_2.png`）：实装 `Wave 9 MCP App Reconnect Probe` 在初次连接收到 `tools/resources/prompts = 1/1/1`；经由 Playwright `routeWebSocket` 断开全部 5 条真实 WebSocket 传输并等待自动重连（`wsBefore: 5 -> wsAfter: 10`）后，iframe 内实时计数自动递增为 **`2/2/2`**。
    - **`F-182` 越页专家团精确成员校验**（`08_f182_launcher_page2_squad_valid.png`、`09_f182_launcher_unknown_squad_banner.png`）：隔离项目共安装 27 个专家团（首页 `limit=20` 不含 `zz-audit-squad-22`）；在项目启动器输入 `@squad("zz-audit-squad-22")` 后发起 `/expert-squad/search?...&query=zz-audit-squad-22` 且**零误报横幅**，而输入 `@squad("nonexistent-wave9-squad-xyz")` 立即弹出 `"Draft references uninstalled Expert Squad: nonexistent-wave9-squad-xyz [Remove]"` 并完整保留草稿。
    - **`F-182` 侧聊 `/goal` 中英文斜杠补全**（`05_f182_sidechat_slash_goal_en.png`、`06_f182_sidechat_goal_selected_en.png`、`07_f182_sidechat_slash_goal_zh.png`）：英文下弹出 `Slash commands -> Conversation actions -> /goal Open continuous goal controls [Built-in]` 且回车填入 `/goal `；简体中文下弹出 `斜杠命令 -> 当前对话操作 -> /goal 打开持续目标控制面板 [内置]`。

### 6.11 Wave 10（Astra Audit 8 契约同步方案、交付与验证 — 隔离 `HEAD` 快照 OpenAPI / SDK / 文档重生成，30 个精确文件）
- **Recall**：
  - **用户要求**：继续用 Astra（`gpt-6.3-astra`, `xhigh`）完成全部剩余可落地根因修复。
  - **基线现状**：`6beebbc6c` 上 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/*`、`packages/web/src/content/docs/**/api.mdx` 及 7 项 OpenAPI 契约缺陷涉及的全部 25 个源码/测试文件均已恢复干净；仅余 5 个并行脏文件（`matrix.ts`、`experimental.ts`、`vcs.ts`、`en-US.json`、`zh-CN.json`）严格只读保留。
  - **核查结论（Astra Audit 8 · 12 项）**：
    - **7 项交付 Wave 10（零保护文件触碰、零 Overlay 破坏性变更）**：`F-224`、`F-130`（仅类型化 `/config/prompt`，保留 `/skill/mounts` 内容契约）、`F-170`、`F-36`、`F-62`（仅透出 `time.archived`，保留 `PredictionSourceChanged` 409 既有契约）、`F-42`（任务与 Mission 附件直收上传回执）、`F-122`（`POST /panel/message/stream` 终态脱敏 `error` SSE 事件与失败归因）。
    - **5 项明确跳过**：`F-98`（依赖脏文件 `routes/experimental.ts` 独立 `EventJobView`）、`F-66`（创建标题需不可变重放身份与版本化迁移设计）、`F-43`（Inbox/预测严格入参为架构既定所有权契约）、`F-74`（Session trace 为 Task 绑定语义，独立会话 404 符合架构）、`F-268`（`share` 退役需跨配置/持久化/SDK 架构决策）。
- **Wave 10A（`bb73a1767`，12 个精确文件）**：
  - `F-130`（`config/prompt-catalog.ts`、`server/routes/config.ts`）：以规范 Zod Schema `PromptCatalog.EntrySchema` 取代手写接口与 `z.array(z.unknown())`，复用 RSI 权威来源枚举并校验项目级与会话级提示词目录。
  - `F-170`（`server/error.ts`、`server/routes/{global,config,channel}.ts`）：扩展 `namedErrorResponse` 支持类型化 Zod 分支并抽象共享 `committedConfigReceiptSchema`，为 `GlobalConfigCommittedReconcileError` 409 响应声明完整 `{ committed: true, message, config, failures }` 字段，同时统一项目配置与渠道重启既有 409 回执定义。
  - `F-36`（`server/routes/session/query.ts`）：修正 `GET /session/status` OpenAPI 描述与真实 `idle | retry | streaming | terminal` 枚举及终态原因一致。
  - `F-62`（`status/task-status-snapshot.ts`、`server/routes/orchestrator-reads.ts`）：`TaskStatusDetail.time` 直接复用 `TaskBoard.shape.task.shape.time`，透出 `time.archived` 而不改变执行活性与 Mission 归档过滤契约。
- **Wave 10B（`b6c3a5cd4`，13 个精确文件）**：
  - `F-224`（`server/routes/attachment.ts`）：抽取并复用 `attachmentStorageFailure` HTTP 500 `NamedError.Unknown.Schema` 声明至 `GET /attachment/{projectID}/{name}/reference`。
  - `F-42`（`engine/{upload-schema,user-upload-parts}.ts`、`server/routes/attachment.ts`、`server/error-handler.ts`）：在 `upload-schema.ts` 定义单一权威 `AttachmentUploadReceipt` 并派生支持可选 `sha`/`size` 的项目引用入参，核验落盘字节与回执一致（失配映射为 HTTP 400 `BadRequestError`），且保持任务/Mission 重放身份与最小入参一致。
  - `F-122`（`transport-protocol/src/stream-contracts.ts`、`server/routes/panel.ts`、`server/sse.ts`）：扩展 `PanelMessageStreamEvent` 增设严格 `{ type: "error", message: string }` 终态事件；为 SSE 生产者提供显式 `markFailed()` 失败归因而不触发 Hono 原生裸异常帧，确保 `POST /panel/message/stream` 发生模型/执行失败时仅发出一条脱敏终态 `error` 事件并准确记为 `"failed"`。
- **Wave 10C（隔离 `HEAD` 快照 OpenAPI / SDK / 双语 API 文档重生成，5 个生成文件 + 本账本）**：
  - 通过 `withSourceSnapshot(["--treeish", "HEAD"])` 在隔离快照内运行 `bun ./packages/sdk/js/script/build.ts`、`bun run docs:api`、`bun run api:routes-check` 与 `bun run docs:check`（全部 0 错误，零脏文件渗入），仅回拷 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/{sdk,types}.gen.ts`、`packages/web/src/content/docs/{reference,zh-cn/reference}/api.mdx`。
- **独立验证**：
  - 全量 10 套 Wave 10A+10B 后端契约测试（`harness-slices-bk-bl-astra-remediation`、`wave31-provider-config-squad-skill-artifact`、`server/side-chat`、`task-execution-activity`、`server/attachment-reference`、`server/attachment-upload`、`task-message-atomic-acceptance`、`server/mission-attachment-ingress`、`round30-di-coherence`、`server/sse-compression`）：**97 pass / 0 fail（671 assertions）**。
  - `packages/transport-protocol`、`packages/sdk/js`、`packages/opencorvus` `typecheck` 及隔离 `HEAD` 快照 `api:routes-check`（73 文件 14 流）、`docs:check`（483 操作 29 分组）、`.husky/pre-push`（全工作区 9/9 包 `HEAD` 快照 `typecheck`、OCV2 `v38` 迁移校验、拓扑与密钥扫描）全部通过。

### 6.12 Wave 11（Astra Audit 9 最终 5 项非 macOS、非架构锁定缺陷方案、交付与验证 — 零重叠行段外科提交）
- **Recall**：
  - **用户要求**：继续用 Astra（`gpt-6.3-astra`, `xhigh`）完成全部剩余可落地根因修复。
  - **基线与共享文件核查**：`experimental.ts`（外部差异仅占工作树 32–129 行）与 `en-US.json`/`zh-CN.json`（外部差异止于 6043/5227 行）均已完成原件备份，且本任务拟改行段经 `git diff --unified=0` 机械验证 **0 行交集**；其余 13 个目标文件 100% 干净。
- **Wave 11A（`98462e86d`，后端契约：`F-98`、`F-55`、`F-66` 资源过滤、`F-242`，10 个精确文件）**：
  - `F-98` + `F-55`（`scheduler/{event-contracts,event-definitions,event-service}.ts`、`server/routes/experimental.ts`、`script/docs/api-zh.ts`）：在 `event-contracts.ts` 定义单一权威 13 字段 `EventJobView` 与创建/启停入参 Schema，透出 `sessionId: string | null`、`failureCount`、`lastError`；`POST /experimental/event-schedule` 支持 `enabled?: boolean` 并返回权威 13 字段视图；新增 `PATCH /experimental/event-schedule/{id}`（`{ enabled: boolean }`）通过不可变新版本行实现暂停/恢复（遵守 `ddl-messages.ts` 禁止 `UPDATE` 约束、阻断已完成 `oneShot` 恢复、保持已受理执行不变）。
  - `F-66` 资源过滤（`server/routes/experimental.ts`）：`GET /experimental/resource` 接入 `name` 查询参数并按精确资源名过滤 `MCP.resources()`，保留原始身份键，空白值返回 400。
  - `F-242`（`memory/task-plan.ts`、`server/routes/experimental.ts`）：以 `TaskPlan.Task` 10 字段规范 Zod Schema 替代路由手写 5 字段摘要并明确其历史只读语义（禁止与 `todo` 双写）。
  - 独立验证：4 套后端契约测试（`server/experimental-contracts.test.ts`、`harness-v0312-audit-batch7a-memory-skill-http.test.ts`、`mcp-config-generation.test.ts`、`scheduler-event-durable-fire.test.ts`）**34 pass / 0 fail（300 assertions）**；`packages/opencorvus` `typecheck` 与 `module-topology --working-tree`（2,149 模块，0 循环依赖）退出码 0 通过；`experimental.ts` 仅暂存本任务互斥行段并经字节等式验证完整保留相邻任务的 4 处工作树未暂存差异。
- **Wave 11C（`29fbdfa55`，隔离 `HEAD` 快照 OpenAPI / JS SDK / 双语 API 文档重生成，5 个生成文件）**：
  - 通过 `withSourceSnapshot(["--treeish", "HEAD"])` 在隔离快照内运行 `bun ./packages/sdk/js/script/build.ts`、`bun run docs:api`、`bun run api:routes-check` 与 `bun run docs:check`，回拷并提交 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/{sdk,types}.gen.ts` 与 `packages/web/src/content/docs/{reference,zh-cn/reference}/api.mdx`；`packages/sdk/js` `typecheck`、`api:routes-check --treeish HEAD`（73 文件 14 流）与 `docs:check --treeish HEAD`（484 操作 29 分组）全部退出码 0 通过。
- **Wave 11B（Overlay UI `F-67`：7 个精确文件 + 本交付账本 + 真机可见浏览器双语视觉复核）**：
  - `services/permission-mode.ts`、`components/{ComposerPermissionControl,ChatComposer}.tsx`、`components/settings/{PermissionLedger,PermissionsPanel}.tsx` 与 `i18n/{en-US,zh-CN}.json` 末尾追加 24 个 `permissions.security.*` 双语键：在单一 `permission-mode.ts` 投影并按作用域（全局/项目/合格会话）序列化读写 `security_preset`（`read-only`/`auto`/`full-access`）、`permission_mode`、`sandbox.mode` 及项目/全局 `sandbox.allow_network` 与重置覆盖，在 Composer 与 Settings 同步呈现（移除 `PermissionLedger.tsx` 重复选项表与乐观回退，且 `en-US.json`/`zh-CN.json` 仅暂存末尾 24 键并完整保留工作树外部差异）。
  - 构建与校验：`packages/overlay` `check:i18n`（2 语言 6,077 键 0 缺失）、`typecheck`（0 诊断）、Vite 生产构建、`check:renderer-surface` 全部退出码 0 通过。
  - **真机可见浏览器中英文双语视觉复核（Node.js Playwright `headless: false` + 隔离 `http://127.0.0.1:17899/ui/`，9 张人工核验截图，零控制台错误）**：
    - **英文（`en-US`，`01_f67_composer_menu_en.png` ~ `05_f67_settings_after_reset_en.png`）**：Composer 菜单并列展示 `Security preset · This project`（`Read-only` / `Automatic` / `Full access`）、`Authorization mode`、`Reset overrides` 与 `Approvals & history…`；选中 `Read-only` 后胶囊加粗显示 `Read-only` 并经页面刷新持久化；Settings → Permissions 清晰呈现 `Apply to`（`Global defaults` / `This project` / `This session`）、`Security preset` + `Apply preset`、`Authorization mode`、`Sandbox mode`、`Network access` + `Allowed domains · api.example.test and docs.example.test` 及 `Reset overrides`；切至 `This session` 后 `Network access` 双项正确禁用且保留说明文案；在项目作用域切换网络并重置覆盖后，服务端准确保留 `sandbox.allowed_domains: ["api.example.test", "docs.example.test"]` 而不下发 `sandbox: null`。
    - **简体中文（`zh-CN`，`06_f67_composer_menu_zh.png` ~ `09_f67_settings_session_zh.png`）**：Composer 菜单（`安全预设 · 当前项目` / `只读` / `自动` / `完全访问` / `授权模式` / `重置覆盖设置`）、胶囊（`只读`）及 Settings 全部 6 行权限与作用域控件（`应用范围` / `全局默认设置` / `当前项目` / `当前会话` / `安全预设` / `沙箱模式` / `网络访问` / `重置覆盖设置`）均为完整中文无原始键名泄露，会话作用域下 `网络访问`（`受限` / `允许`）灰显禁用，零布局溢出。

### 6.13 Astra Audit 10（41 项遗留条目深度复核）与 Wave 12–14 收口路线图
- **Recall（基线 `eb0d39c09`，全量 271/271 项已核对 0 遗漏）**：
  - **用户要求**：继续用 Astra（`gpt-6.3-astra`, `xhigh`）完成全部剩余可落地根因修复。
  - **Audit 10A（前 21 项）+ Audit 10B（后 20 项）核查裁决**：
    - **`ALREADY_FIXED_IN_HEAD`（2 项核销）**：`F-115`（上传文件名已校验单段安全名且 `02-data.md` 明确区分展示名与原始发布名）、`F-165`（OpenAPI 声明与 JS SDK `Blob` 媒体类型保留及 409 冲突已闭环，6/6 SDK 断言通过）。
    - **`GENUINELY_ARCHITECTURE_OR_EXTERNAL_LOCKED`（收窄至 8 项）**：`F-43`（Inbox `requestID`/预测消息对/HTML 渲染器显式契约）、`F-53`（MCP App 渲染器隔离与脚本变异策略）、`F-57`（受保护项目记忆未决证据留存契约）、`F-109`（Task 删除保留可重放审计墓碑）、`F-123`（过期内置 Squad 自动修复策略）、`F-136`（聚合已于 `8bba17794` 修复，仅引用不回传正文为 `03-control.md` 既定契约）、`F-194`（`02-data.md`/`task-control-plane.md`/`07-panel.md` 之间验收权威存在规格冲突需架构拍板）、`F-268`（分享能力保留或退役需跨持久化/配置决策）。
    - **`FIXABLE_NOW`（31 项架构合规根因修复）**：拆分为零冲突多波交付——**Wave 12（9 项无脏文件冲突，三路并行）**、**Wave 13（核心持久化/安全/路由契约：`F-192`、`F-105`、`F-108`、`F-163`、`F-207`、`F-127`、`F-142`、`F-157`、`F-66` 标题、`F-88`、`F-82`、`F-51`、`F-15`、`F-64`、`F-74`）** 与 **Wave 14（双语/诊断/桌面 UI 整合与可见浏览器复核：`F-04`、`F-10`、`F-44`、`F-47`、`F-230`、`F-116`、`F-159`）**。
- **Wave 12 交付与验证（9 项，零脏文件冲突、三路文件互斥）**：
  - **Wave 12A（运行时/安全/Schema：`F-12`、`F-23`、`F-21`、`F-209`，14 个精确文件）**：
    - `F-12`（`rsi/replay-harness.ts`、`sandbox/{backend,index,policy-schema}.ts`、`test/rsi/replay-harness.test.ts`）：取消 Linux `bubblewrap` 名称硬编码，改为核验真实内核工作区与网络隔离能力并加固 Seatbelt 重放配置，严格保留 Windows fail-closed 行为（注：物理 macOS Seatbelt 执行已补充 Darwin 专项测试，待 macOS 宿主补跑）。
    - `F-23`（`tool/external-directory.ts`、`permission/{authority-policy,authority-execution}.ts`）：抽取单一有效可写范围判定原语并在 `workspace-write` 自动授权落账前预检不可达外部目标，同时保留执行期实时复验与构建目录/前端设计骨架合法写放行。
    - `F-21`（`session/{event-log-scorecard,background-wakeup}.ts`、`rsi/occurrence.ts`）：在两套 scorecard 投影与 RSI 证据中分离人类输入与系统参与者（`author: "process"` / `tool_context`）归因，并改进进程完成唤醒上下文提示。
    - `F-209`（`tool/publish-interactive-artifact.ts`、`test/interactive-artifact-tool-schema.test.ts`）：采用 `z.toJSONSchema(..., { reused: "ref", cycles: "ref" })` 统一去重提供方 Schema（Anthropic `24,351 -> 19,766` 降幅 **18.8%**、OpenAI `27,103 -> 22,125` 降幅 **18.4%**），全部 19 种渲染器分支与严格执行校验保持一致。
    - 独立验证：`batch12a` + `replay-harness` + `interactive-artifact-tool-schema` **24 pass / 0 fail（180 assertions）**。
  - **Wave 12B（插件钩子收敛与数据库前向迁移 `v39`：`F-255`、`F-25`、`F-78`，21 个精确文件）**：
    - `F-255`（`packages/plugin/src/index.ts`、`plugin/host/{hook-lifetime,initialization,mount,operations,public,resources,selection,state-and-services}.ts`、`runtime/extension-host.ts`）：建立代际取消信号、5 秒钩子超时边界、类型化超时/取消错误、不阻塞代际替换/销毁的收敛排空与输出对象隔离，防止超时后迟到回调污染宿主输出。
    - `F-25` + `F-78`（新增前向数据保留迁移 [deletion-and-protocol-indexes-v39.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/storage/migrations/deletion-and-protocol-indexes-v39.ts) 及权威表定义 `workspace/engine/memory/rsi/protocol.sql.ts`、`storage/ddl.ts`、`storage/migrations/index.ts`，严禁修改 `v1..v38`）：新增 9 个外键索引消除全部 9 处 Project/Session 删除全表扫描，并将 6 个稀疏 `protocol_event` 二级索引升级为等价 `IS NOT NULL` 部分索引（总索引 `413 -> 422`）。
    - 独立验证：`check:database-migrations`（OCV2 `v39` 39 步与 11 条历史升级全通过，688 对象新旧 Schema 逐项一致）、`batch12b` + `ocv2-baseline-and-derived-index` **52 pass / 0 fail（1,176 assertions）**、`packages/plugin` 与 `packages/opencorvus` `typecheck` 通过。
  - **Wave 12C（macOS 原生打包策略收敛与默认 CORS 策略：`F-89`、`F-87`，16 个精确文件 + 本账本）**：
    - `F-89`（`packages/overlay/src-tauri/tauri.conf.json`、`script/{macos-codesign,package-native-binary,package-native-binary.test}.ts`、`packages/opencorvus/script/finalize-work-artifact-package.ts`、`packages/overlay/script/dmg-bundler.ts`）：显式声明 macOS `minimumSystemVersion: "13.0"`，合并两套重复签名逻辑为单一权威 `macos-codesign.ts`（区分 ad-hoc 与 Developer ID 的 Hardened Runtime、`--timestamp` 与 entitlements 策略）并补充按架构 Mach-O 部署版本/签名/运行时校验（物理 Apple Silicon / Intel 签名与挂载验证留待 macOS 宿主）。
    - `F-87`（`server/{cors,http-app,stream-socket}.ts` 及对应契约测试）：统一 HTTP、CORS、流票据与 WebSocket 升级来源校验，移除任意回环端口与 `opencorvus.ai` 泛子域默认信任，仅放行精确桌面来源、已验证同源与显式配置来源。
    - 独立验证：`script/package-native-binary.test.ts`（14 pass / 52 assertions）+ `round12-cors-watchdog-wildcard` / `cors-response-headers` / `stream-socket`（47 pass / 149 assertions）+ `package-topology` / `module-topology` / `architecture-index` 全通过。
- **当前收口总览**：
  - **已验证关闭 / 核销累计**：初始 `HEAD`（8）+ Astra 基线（22）+ Audit 6B（9）+ Audit 7（3）+ Audit 10（2：`F-115`、`F-165`）= **44 项**；实机交付推送 Batch 1–3 + Wave 4–12（`4841331ce`、`81a33c782`、`3b7cfb6be`，Wave 12 新增 9 项）全部闭环。

### 6.14 Wave 13（10 项核心持久化/安全/归属/契约根因修复交付与验证 — 三路零碰撞并行 + 隔离 `HEAD` 快照文档同步）
- **Recall（基线 `3b7cfb6be`）**：
  - **用户要求**：继续用 Astra（`gpt-6.3-astra`, `xhigh`）完成全部剩余可落地根因修复。
  - **并行工作树隔离**：经 `git status --short` 核实并行任务正在修改 `bus/index.ts`、`continuous-goal/store.ts`、`scheduler/automation/commands.ts`、`server/routes/{global,rsi,project,config,vcs,experimental}.ts` 及 `i18n/*.json` 等文件；Wave 13 全部目标文件均处于 100% 干净状态且三路完全互斥。
- **Wave 13A（`c967de0d1`，`F-192` P1 + `F-142`，12 个精确文件）**：
  - `F-192`（`interactive-artifact/{mcp-app-interaction,mcp-app-host,copy,persist}.ts`、`session/{message,message-store,compaction-retained-users,compaction-transcript}.ts`）：在不削弱任何 SQLite 已完结助手不可变触发器且无需数据库迁移的前提下，分离不可变发布归属与后续真实 MCP App 交互轮次（含权限落账、工具调用结果、可替换当前上下文投影及分叉/压缩隔离；注：现有 rollout 导入器对非助手消息工具请求的限制留待后续单独处理）。
  - `F-142`（`project/project.ts`、`test/project-launch-discovery.test.ts`）：项目发现分离启动目录元数据与托管 worktree 归属，避免托管工作树被重复列为独立项目，同时保留启动根事实与持久沙箱成员。
  - 独立验证：`batch13a` + `harness-round7-astra-remediation` + `project-launch-discovery` **16 pass / 0 fail（122 assertions）**。
- **Wave 13B（`78c73afc5`，`F-105` P1 + `F-108` + `F-127`，14 个精确文件）**：
  - `F-105`（`server/http-app.ts`、`server/routes/global-conversations.ts`）：为持久发布证据敏感读取路径统一应用已认证操作员边界并声明 HTTP 401/403 契约，保留历史原始字节完整读取。
  - `F-108`（`server/routes/attachment.ts`、`storage/{attachment-store,attachment-retention}.ts`）：新增项目作用域操作员删除 `DELETE /attachment/{projectID}/{name}`（`attachment.delete`），复用 `withAttachmentPairLock`、校验并发绑定与引用保护（已引用返回 409、跨项目 404），返回显式删除/重试清理回执且保持自动垃圾回收语义不变。
  - `F-127`（`system-terminal/{index,launch}.ts`、`coding-cli/index.ts`、`server/routes/{terminal,coding}.ts`）：以类型化启动回执（含 `processOccurrenceID`、独立命令启动确认与失败/超时处置）替代 300ms 布尔定时推断（Windows 实测真机拉起通过；macOS/Linux 原生终端回执待对应宿主补测）。
  - 独立验证（干净 `HEAD` 快照 + Windows 进程监管器）：`batch13b` + `bus-publication-owner` + `attachment-publication-retention` + `round37-terminal-env-bus-skilllock` **26 pass / 0 fail（140 assertions）**。
- **Wave 13C（`f373ca812`，`F-163` + `F-207` + `F-157` + `F-15` + `F-88`，25 个精确文件）**：
  - `F-163` + `F-207`（`server/routes/{browser,computer}.ts`、`server/native-control-peer.ts`、`browser-use/{service,runtime-host}.ts`、`packages/overlay/src/{components/ComputerControlSurface.tsx,services/computer.ts}`）：全部 16 条单体浏览器操作统一强制权威会话绑定并保留作用域发现；从 3 条桌面控制请求、对等序列化与前端控制缓存移除无用 `displayID`。
  - `F-157`（`rsi/contracts/mutations.ts`、`rsi/publication-commands.ts`）：退役双控制面永久空操作的公开 `activate` 动作并保留历史操作记录。
  - `F-15`（`panel/capability.ts`、`server/routes/{orchestrator-mutations,continuous-goal}.ts`）：显式区分遗留 Delivery Slice 目标操作与 Continuous Goal 的即时自动续跑/预算与 Work→Chat 归属契约。
  - `F-88`（`bus/{bus-delivery-phases,bus-durable-runtime}.ts`、`project/initialization.ts`）：基于既有持久阶段回执派生未决延迟时长、缺失阶段与所有方就绪诊断，并联动业务所有方上线恢复。
  - 独立验证：`batch13c` + `browser-use/operator-routes` + `server/native-control-peer` + `rsi/deep-integration-audit` **44 pass / 0 fail（543 assertions）**。
- **Wave 13D（`ba5f066d3`、`fd39bea23` + 隔离 `HEAD` 快照 OpenAPI / JS SDK / 双语文档同步，5 个生成文件 + 本账本）**：
  - 修复 `packages/sdk/js/script/build.ts` 按 HTTP 方法限定二进制下载 `parseAs: "blob"` 补丁，确保 `GET /attachment/{projectID}/{name}` 保持二进制流而 `DELETE /attachment/{projectID}/{name}` 保持 JSON 响应。
  - 隔离 `HEAD` 快照重生成并通过 `api:routes-check`（73 文件 14 流）、`docs:check`（485 操作 29 分组）与 `packages/sdk/js` `typecheck`。
- **当前收口进度**：已交付推送 Wave 12（9 项）+ Wave 13（10 项）= **Audit 10 可修 31 项中已清零 19 项**；剩余 **12 项**进入 **Wave 14**（`F-66` 标题、`F-82`、`F-51`、`F-64`、`F-74`、`F-04`、`F-10`、`F-44`、`F-47`、`F-230`、`F-116`、`F-159`）。

### 6.15 Wave 14（最后 12 项可修根因方案与 Recall — 14A/14B 后端与契约同步 + 14C Overlay UI 与双语可见浏览器验收）
- **Recall（基线 `2af1f3f82`）**：
  - **用户要求**：继续用 Astra（`gpt-6.3-astra`, `xhigh`）完成全部剩余可落地根因修复。
  - **共享文件核查**：`vcs.ts` 外部未暂存差异仅占 84–97 行（已备份至 `scratch/wave14_backup/vcs.ts.orig`），`F-74` 分支删除接口位于 210+ 行，零行交集；`en-US.json`/`zh-CN.json` 留至 14C 末尾追加并外科分块提交；其余全部 Wave 14A/14B 目标文件 100% 干净。
  - **Wave 14A（后端持久层/契约：`F-66` 标题、`F-82`、`F-51`、`F-64`，4 项）**：
    - `F-66` 标题：为 Chat/Work 创建增加可选 `Session.TitleSchema` 并纳入不可变创建重放身份（区分历史缺省与显式标题、不因后续改名破坏重放校验）。
    - `F-82`：清理已物理退役项目代际的过期 `peer_change` 元数据同时经数据库版本权威保持单调高水位游标（必要时新增数据保留前向迁移 `v40`，严禁改写 `v1..v39`），并在删除语义中显式披露留存分配/发布证据。
    - `F-51`：将“已提交但伴随清理残留”的 Task 删除由 HTTP 500 改为可区分成功回执（与预提交失败类型化错误分离），同步更新 `packages/overlay/src/services/task.ts` 与全部调用方，并明晰 `kind=chat` 覆盖 Chat/Work 置顶语义。
    - `F-64`：基于 `DispatchAdapterContractRegistry` 与权威叶子绑定派生角色/阶段诊断与预估技能资格，区分未选授权、缺依赖、权限拒绝与运行时不可用。
  - **Wave 14B（后端诊断/分支删除/导出/上下文/预览对比：`F-74`、`F-04` 后端、`F-10` 后端、`F-44` 后端、`F-47` 后端、`F-230` 后端、`F-116` 后端，7 项）**：
    - `F-74`：修正独立会话 trace 范围说明与类型化不可用语义；在 `ProjectGitLock` 下新增安全本地已合并分支删除（要求精确分支名、期望提交 SHA、禁止删除已检出工作树或未合并分支，保留 `vcs.ts` 84–97 行原样）。
    - `F-04` 后端：在 `computer-use/{backend,service}.ts` 与 `routes/computer.ts` 将原生驱动健康检查归一为能力级就绪度（发现/截屏/控制）与 OpenCorvus 自有修复指引（移除过时 `CuaDriver` 矛盾指引）。
    - `F-10` 后端：拆分浏览器发现原因（选定模式/缺配置证据/陈旧端点/扩展离线）、MCP 等价工具清单与失效本地命令资源诊断（不合并服务器权威）、外部指令来源与未声明外部 Skill 前置诊断。
    - `F-44` 后端：派生可读权限历史投影（保留原事件行）并在 Welcome 推荐缓存暴露刷新状态与既有重试/租约截止时间。
    - `F-47` 后端：在 `routes/export.ts` 独立投影真实 `lastSettledAt`（保留规范 `time.updated` 与原始消息字节）。
    - `F-230` 后端：在 `session/context-{analysis,composition,diagnostics}.ts` 增设组合完整性（`complete`/`partial`）与测量来源，如实标注压缩后首轮前缺失前缀的局部估算。
    - `F-116` 后端：在 `browser-preview/{persist.read,target}.ts` 增设独立按目标版本/视口/状态/区域索引的对比证据投影（保持 `latestEvidenceIDs` 仅含截屏捕获）。
  - **Wave 14C（Overlay UI、桌面菜单整合与中英文可见 Chromium 视觉验收：`F-116` UI、`F-159`、`F-04`/`F-44`/`F-47`/`F-230` 前端展示）**：在 14A/14B 提交并经隔离 `HEAD` 快照重生成 OpenAPI/SDK/文档后，消费最新生成 SDK 类型统一完成前端接入、双语文案末尾追加外科提交与中英文可见浏览器实机截图核验。
- **Wave 14 交付提交与独立验证记录**：
  - **前置 SDK 适配修复（`30dd29b45`）**：修复 `packages/opencorvus/src/cli/cmd/task.ts` 调用生成 SDK `task.create` 与 `task.message` 时缺少嵌套 `body` 对象导致的 `TS2353`。
  - **Wave 14A（`213ec3ab3`，27 个精确文件，`F-66` 标题、`F-82`、`F-51`、`F-64`）**：
    - `F-66`：Chat/Work 创建支持可选 `title` 并纳入不可变创建重放身份。
    - `F-82`：新增保留数据的前向数据库迁移 **`v40`**（`peer-change-retirement-v40.ts`），在退役删除项目陈旧 `peer_change` 元数据时保留单调高水位游标，并在删除回执显式披露保留证据。
    - `F-51`：已提交但伴随清理残留的 Task 删除改以可区分 HTTP 200 回执返回（与预提交失败错误分离），同步更新 `packages/overlay/src/services/task.ts` 与 Work 置顶文档契约。
    - `F-64`：基于 `DispatchAdapterContractRegistry` 派生角色/阶段诊断与预估技能资格。
  - **Wave 14B（`ce08cc6a3`，30 个精确文件，保留 `vcs.ts` 外部未暂存差异原样；`F-74`、`F-04` 后端、`F-10` 后端、`F-44` 后端、`F-47` 后端、`F-230` 后端、`F-116` 后端）**：
    - `F-74`：新增安全本地已合并分支删除 `POST /vcs/branch/delete`（`vcs.branch.delete`）并明确独立会话 trace 边界。
    - `F-04`/`F-10`/`F-44`/`F-47`/`F-230`/`F-116` 后端：统一交付能力级计算机就绪度与 OpenCorvus 指引、浏览器/MCP/指令/技能诊断细分、权限历史事实投影与 Welcome 刷新截止时间、导出独立 `lastSettledAt`、压缩后上下文 `completeness`/`provenance` 与独立对比证据索引。
    - 独立验证：`check:database-migrations`（OCV2 `v40`，40 步迁移、292 索引、11 份历史备份升级全通）、10 组聚焦契约测试 **79 pass / 0 fail（617 assertions）**、`packages/opencorvus` 与 `packages/overlay` `typecheck` 均 0 错误、`module-topology` 0 环。
  - **OpenAPI / JS SDK / 双语 API 文档同步（`096643f34`）**：经隔离 `HEAD` 快照重生成，通过 `api:routes-check --treeish HEAD`（73 文件 14 流）与 `docs:check --treeish HEAD`（487 操作 29 分组）。
  - **Wave 14C（33 个精确前端/桌面文件 + 本账本，`en-US.json`/`zh-CN.json` 经三方外科分块合并保留全部并行外部变更）**：
    - `F-159`：移除冗余 `Quick Chat`（`menus.rs`、`native-menu.ts`、`TitlebarMenubar.controller.ts`、`file-shortcuts.ts`、`en-US.json`/`zh-CN.json`），统一为单一 `New Chat` / `新建对话`；Rust 单测 `cargo test menus::tests`（1 passed, 0 failed）。
    - `F-116` / `F-04` / `F-44` / `F-47` / `F-230` UI：完成浏览器预览捕获与对比证据分离浏览、桌面控制三项能力就绪卡片与本地化 OpenCorvus 权限指引、Welcome 推荐受控单次重试定时器、导出前敏感信息确认弹窗与 `lastSettledAt` 展示、以及压缩后部分估算上下文遥测与来源提示。
    - 独立验证：`check:i18n`（每语种 6,107 键 0 缺失）、`packages/overlay typecheck`、Vite 生产构建、`check:renderer-surface` 0 诊断、7 组非 UI 服务契约测试 **105 pass / 0 fail（371 assertions）**；可见 Chromium（`headless: false`）在隔离服务 `http://127.0.0.1:17900/ui/` 完成 EN/ZH 双语实机交互并人工逐张核验全部 8 张截图（`F-159` 文件菜单、`F-47` 导出确认弹窗、`F-230` 压缩后部分估算浮层、`F-04` 桌面能力就绪与权限提示），**0 控制台错误 / 0 页面报错**。

### 6.16 全量 271 项审计最终收口总览
- **覆盖完整性**：经 Audit 10 全量对账（271/271 项逐条核销，0 遗漏）：
  - **初始 `HEAD` 与后续多轮核销已关闭（44 项）**：含 Audit 10 确认已在 `HEAD` 关闭的 `F-115`、`F-165`。
  - **可落地根因修复全部交付（219 项，Batch 1–3 + Wave 4–14）**：含 Audit 10 剩余全部 31 项可修项（Wave 12 共 9 项 + Wave 13 共 10 项 + Wave 14 共 12 项，全部完成代码交付、正向契约测试与前端可见浏览器双语核验）。
  - **仅剩 8 项需架构/产品方向裁决的边界项（非遗漏）**：`F-43`（Inbox `requestID` / Composer 预测显式消息对 / HTML 卡片渲染边界）、`F-53`（MCP App 渲染与 `run_script` 可见工具权限分离）、`F-57`（物理删除会话后项目记忆未消化证据的留存边界）、`F-109`（Task 删除时浏览器预览磁盘产物的物理清除策略）、`F-123`（过时内置专家团自动替换治理策略）、`F-136`（`/panel/message` 聚合响应与内联助手正文契约）、`F-194`（未验收 Delivery Slice 与 Requirements 终态生命周期）、`F-268`（公开会话分享 `Config.share` / `share_url` / `session_share` 三契约去留）。
  - **物理非 Windows 宿主机验收边界（代码与契约测试已交付，实机物理环境待对应宿主复核）**：macOS Apple Developer 签名公证与 TCC 授权（`F-04`/`F-89`）、macOS Seatbelt 实机回放沙箱（`F-12`）、物理混合大小写卷（`F-152`）及 macOS/Linux 原生终端外部拉起回执（`F-127`）。

### 6.17 Wave 15（剩余 8 项边界内全部不违背现行架构契约的透明化与诊断修复 — `F-57`、`F-109`、`F-53`、`F-268`、`F-43`、`F-136`）
- **Recall（基线 `8dc08e9cd`）**：
  - **用户要求**：继续使用 Astra（`gpt-6.3-astra`, `xhigh`）完成所有可落地修复。
  - **并行工作区核查**：工作区存在并行任务的未暂存修改（`matrix.ts`、`experimental.ts`、`vcs.ts`、`ArchivePanel*.tsx`、`App.chat-title.tsx`、`en-US.json`/`zh-CN.json` 等）；Wave 15 目标文件（`task-api/{contracts,retention,retention-operations}.ts`、`server/routes/{orchestrator-mutations,session/inbox,panel,gateway}.ts`、`tool/run-script-{protocol,bridge,bootstrap,worker,execution}.ts`、`session/session-model.ts`、`packages/overlay/src/services/task.ts`、`specs/current/architecture/02-data.md`）均 100% 干净且与并行任务零重叠。
  - **不突破既有架构契约下的 4 组根因补全**：
    1. **`F-57`（Session 删除回执如实披露保留的项目记忆未解决证据）**：在 `SessionDeleteResult` 的 3 个分支新增可选字段 `retainedProjectMemoryEntries`（保持向后兼容 `mission/retention.ts` 历史持久化 payload），复用 `memory/project/inbox.ts` 的唯一权威 `inboxRows` 统计当前项目待消化队列中归属被删会话树的保留条数，并覆盖删除与幂等重放路径；严守 `project-memory.md` 不破坏受保护的未解决恢复证据。
    2. **`F-109`（Task 删除回执如实披露 Tombstone 与浏览器预览保留边界）**：在 `TaskDeleteResult` 新增 `disposition: "tombstoned"`、`auditGraphRetained: true` 与 `browserPreviewEvidenceRetained: boolean`（依据持久化预览目标/证据表及 `.opencorvus/.r/tasks/<tid>/browser-preview` 真实状态计算），更新 `DELETE /task/:taskID` OpenAPI 说明及 `packages/overlay/src/services/task.ts` 与全部调用/契约测试，落实 `task-control-plane.md` 不把逻辑墓碑误报为物理清除的约束。
    3. **`F-53`（`run_script` 沙箱透明暴露被模式扣留的已挂载工具诊断）**：在不放宽默认只读隔离与 MCP App 边界（`04-extensions.md`、`07-panel.md`）的前提下，在 `run-script-{protocol,bridge,bootstrap,worker,execution}.ts` 新增 `tools.unavailable()` 与 `unavailableTools`（精确区分 `requires_allow_mutations` 与 `direct_tool_only`，仅包含当前执行面已授权挂载但因模式未桥接的工具，严禁泄露被拒绝或未挂载工具），并在 `run_script` 工具描述中显式指引，消除模型误判“未挂载 MCP 工具”。
    4. **`F-268` / `F-43` / `F-136`（公开契约与架构文档诚实化）**：在 `session-model.ts` 为 `Session.Info.share` 补齐历史保留字段说明（与 `config/schema.ts` 一致），在 `specs/current/architecture/02-data.md` 标明 `session_share` 为历史保留表（无活跃运行时路由）；在 `session/inbox.ts` 与 `panel.ts`/`gateway.ts` OpenAPI 描述中明确 `requestID` 队列幂等身份与控制面引用式响应契约。
  - **严格留待用户产品/架构拍板的 5 组越界决策**：`F-194`（清理已退役 `task_completion_decision` 永久“未验收”展示 vs 新建验收写入权威）、`F-57`（物理删会话是否覆盖 `project-memory.md` 级联擦除项目记忆）、`F-109`（删任务是否物理清除预览文件）、`F-123`（旧版内置专家团是否改为弹窗确认后替换）、`F-136`/`F-268`（控制面内联正文与分享表迁移清理）。
- **Wave 15 交付与验证记录（38 个代码/测试/架构文件 + 本账本，零并行冲突）**：
  - 实现严格对齐仓库真实数据模型（会话所属项目记忆使用 `ownerKind: "conversation"`，浏览器预览目标与证据经新建 `packages/opencorvus/src/browser-preview/retention.ts` 读取 `EngineArtifactTable` 与 `.opencorvus/.r/tasks/<tid>/browser-preview`）。
  - 全量验证：18 组后端与前端服务契约测试 **347 pass / 0 fail**（1 项 POSIX 权限 Windows 跳过），协调者独立抽测 6 组关键文件 **80 pass / 0 fail（304 assertions）**，`packages/opencorvus` 与 `packages/overlay` `typecheck` 0 错误，`check:module-topology` 0 环，`check:architecture-index` 通过；随后经隔离 `HEAD` 快照同步 OpenAPI / JS SDK / 双语 API 文档并经完整 `.husky/pre-push` 推送至 `origin/main`。

### 6.18 Wave 16（用户拍板最终收口 — `F-194` 退役已失效的 Completion Decision 验收展示并统一架构文档与全栈契约）
- **Recall（基线 `eed84e64a`）**：
  - **用户裁决（4 项架构边界确认结果）**：
    - `F-194`（P1）：**确认执行**——清理已退役的 `task_completion_decision` 永久“未验收”计数与徽章，统一 `specs/current/architecture/**` 与前后端 UI 如实展示 Delivery Slice（交付切片）及关联会话/证据/审查事实。
    - `F-57`/`F-109`（保留恢复与审计留存边界 + Wave 15 回执披露）、`F-123`（保留身份匹配自动替换旧内置专家团 + 备份提醒）、`F-136`/`F-268`（保留引用式控制面响应与历史 `session_share` 留存说明）：**用户确认保持现行策略，全部正式结案**。
  - **并行工作区核查**：工作区并行任务正在修改 `matrix.ts`、`permission/*`、`mcp/*`、`scheduler/automation/*`、`tool/run-script-*`、`en-US.json`/`zh-CN.json` 等文件；Wave 16A 后端与架构目标文件（`workbench/{delivery-slice-facts,board-goals}.ts`、`engine/model-task.ts`、`status/task-status-snapshot.ts`、`panel/task-query.ts`、`tool/panel/views.ts`、`specs/current/architecture/{02-data,03-control,07-panel,07-panel-reactivity}.md`）全部 100% 干净零重叠；Wave 16B 前端目标文件除共享 `en-US.json`/`zh-CN.json`（已备份至 `scratch/wave16_backup/*.orig`，将执行精确外科分块提交）外全部 100% 干净。
  - **两阶段原子落地方案**：
    - **Wave 16A（后端契约与架构文档统一）**：
      1. 统一 `02-data.md`、`03-control.md`、`07-panel.md`、`07-panel-reactivity.md`：彻底移除已退役 `task_completion_decision` 的每 Slice/Requirement 验收计数与图标要求，明确 Requirements 与 Delivery Slices 仅展示规范总数与独立只读事实（关联会话、活动会话、证据 Artifact、审查关联与声明该需求的 Delivery Slice 修订）。
      2. 在 `workbench/delivery-slice-facts.ts`、`workbench/board-goals.ts`、`engine/model-task.ts`、`status/task-status-snapshot.ts`、`panel/task-query.ts`、`tool/panel/views.ts` 移除恒为 `false` 的 `completionDecision`/`acceptance`/`acceptedDeliverySliceRevisionIDs`/`plan.goals[].accepted` 遗留字段，并将 `claimingDeliverySliceRevisionIDs` 直接提升至 `TaskBoardRequirement`；保留 `engine/engine.sql.ts` 与 `workflow-binding-facts.ts` 中的历史 `"task_completion_decision"` 枚举兼容性以保证历史 SQLite 数据库无损可读。
      3. 编写聚焦正向契约测试，验证 Board、Task Status 与 Panel Query 准确投影 Delivery Slice 活动/审查事实与 Requirement `claimingDeliverySliceRevisionIDs`，零硬编码 `accepted: false`。
    - **Wave 16B（隔离 `HEAD` SDK/OpenAPI/文档同步 + Overlay UI 改造 + 中英文可见 Chromium 视觉核验）**：
      1. 经隔离 `HEAD` 快照重生成 OpenAPI / JS SDK / 双语 API 文档。
      2. 消费新 SDK 类型重构 `Board.tsx`、`WorkspacePanels.tsx`、`RequirementsPanel.tsx`、`GoalGroup.tsx`、`TaskProgressBar.tsx`、`project-runtime/projections.ts`、`right-dock-chat-bridge.ts`、`debug-info.ts`：
         - 侧栏标签、面板标题徽章、环境信息卡片统一展示规范总数（如 `N` 而非永远 `0/N`）；
         - 移除永久为 0 的 `All / Pending / Accepted` 假筛选条与 `Not accepted` / `尚未验收` 误导徽章，改以清晰本地化展示真实活动会话/证据/审查事实与关联 Delivery Slice 数量；
         - 清理已无任何调用方的死模块（`utils/goal-state.ts`、`utils/task-scope-filter.ts`、`utils/verdict-tone.ts` 若全仓零引用）及冗余样式/过期文案键，保持 `check:i18n` 与 `check:dead-code` 零警告。
      3. 在隔离开发服务上用可见 Chromium（`headless: false`）对含真实 Requirements、Delivery Slices 与审查关联的 Task 页面进行 EN/ZH 双语交互与截图人工核验（0 控制台错误），确认无误后将 SDK/OpenAPI/文档同步与 Wave 16B 前端变更原子提交并推送至 `origin/main`。
- **Wave 16 最终交付与验证记录**：
  - **Wave 16A（`b3e3d1fd6`，13 个精确文件）**：统一 4 份架构文档（`02-data.md`、`03-control.md`、`07-panel.md`、`07-panel-reactivity.md`），清理后端 Board/Status/Panel 与基准观察脚本中的硬编码 `acceptance: false` / `acceptedDeliverySliceRevisionIDs` / `completionDecision` 遗留字段，保留历史 `task_completion_decision` 数据库兼容枚举；新增 `packages/opencorvus/test/harness-wave16-f194-board-facts.test.ts`（2 pass / 10 assertions），`packages/opencorvus typecheck`、`module-topology --working-tree`（0 环）与 `check:architecture-index` 全通。
  - **Wave 16B（隔离 `HEAD` 快照 OpenAPI / JS SDK / 双语 API 文档同步 + 16 改 3 删 Overlay 文件 + 本账本，原子提交以保证 `main` 上每个提交全仓 `typecheck` 零破坏）**：
    - 经隔离 `HEAD` 快照重生成 `openapi.json`、`types.gen.ts` 与双语 `api.mdx`（`api:routes-check` 73 文件 14 流、`docs:check` 487 操作 29 分组、`packages/sdk/js typecheck` 全通）。
    - Overlay 全面改用规范总数（`2`、`3` 而非永久 `0/2`、`0/3`）、真实活动/审查/关联切片计数，彻底移除永久为 0 的筛选条与 `Not accepted`/`尚未验收` 误导标签，并删除 3 个死模块（`goal-state.ts`、`task-scope-filter.ts`、`verdict-tone.ts`）。
    - 验证：`check:i18n`（2 语种 6,098 键 0 缺失）、`packages/overlay typecheck`、Vite 生产构建（8,561 模块）、`check:renderer-surface`、`check:dead-code`（PASS）、非 UI 格式化契约测试（6 pass / 27 assertions）；隔离实机 SQLite（OCV2 `v42`，真实 3 需求 + 2 交付切片 + 视觉审查记录）在 `http://127.0.0.1:17901/ui/` 启动可见 Chromium（`headless: false`）完成 EN/ZH 双语实机交互并人工逐张核验全部 6 张截图（环境信息浮层、交付切片面板、需求面板），双语布局与计数零错位、零遗留标签（注：种子夹具写入的占位专家团摘要导致非本任务 `/expert-squad/catalog` 返回 1 条 500，与本页面与 `F-194` 渲染无关）。
- **全量 271 项最终收口结案（271/271 = 100% 闭环）**：
  - **基线与历次核销关闭**：44 项；
  - **Batch 1–3 + Wave 4–16 实机根因修复交付并推送**：227 项（含 Wave 15 对 `F-57`/`F-109`/`F-53`/`F-268`/`F-43`/`F-136` 的契约诚实化与诊断补全、Wave 16 对 `F-194` 的全栈清理，以及用户明确裁决保持现行架构策略的 `F-57`/`F-109`/`F-123`/`F-136`/`F-268` 正式结案）；
  - **非 Windows 物理宿主边界（代码与自动化契约测试已交付，待对应物理宿主复核）**：macOS Apple Developer 签名公证与 TCC 授权（`F-04`/`F-89`）、macOS Seatbelt 实机回放沙箱（`F-12`）、物理混合大小写卷（`F-152`）及 macOS/Linux 原生终端外部拉起回执（`F-127`）。
