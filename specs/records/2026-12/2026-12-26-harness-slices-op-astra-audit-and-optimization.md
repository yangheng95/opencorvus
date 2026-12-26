# OpenCorvus Harness 双切片实机深度审计（Slices O–P + 5 项 M–N 解锁遗留，21 项确认缺陷 / 19 项零冲突根治）源码优化与复验方案

> **日期**：2026-12-26
> **状态**：已完成
> **基线提交**：`ac98cc8a0`（已合入 Slices M–N 24 项根治优化与 Round 18 收敛）
> **实机取证基线（严格只读、零仓内写入、零端口/进程/凭据残留）**：
> - **Astra Slice O（后端未测支柱 + 3 项已解锁技能遗留，隔离端口 `17901`/`17903`/`17905`，24m42s）**：覆盖持续目标（`continuous-goal/*`）、权限引擎与模式切换（`permission/*`）、Git 版本控制（Version Control System，VCS）暂存/块级操作/储藏/分支/工作树与文件接口（`project/vcs.ts`、`worktree/*`）、用量与账实一致性（`usage/*`）、命令/钩子/渠道脱敏往返（`command/*`、`config/*`、`channel/*`），以及已解锁的 `M-07`/`M-08`/`M-11`（605 次 HTTP 请求、162 轮流式大语言模型（Large Language Model，LLM）调用、53 次只读 SQLite 核验）；实证确认 **10 项干净文件缺陷（1 P1 / 4 P2 / 5 P3）**（`M-07` 有效 Chat 排除已通过，`M-08` 复现为 `O-07`/`O-08`，`M-11` 复现为 `O-04`，`M-02` 脱敏占位符回写复现为 `O-01`）。
> - **Astra Slice P（有头可见 Chromium 双语明暗 UI 实机审计 + 2 项已解锁 UI 遗留，隔离端口 `17902`/`17904`，52m13s）**：覆盖 `zh-CN` 浅色（`1440×900`/`1280×800`）与 `en-US` 深色（`1440×900`/`1024×760`）以及实时语言/主题/缩放（`90%`/`100%`/`110%`）切换下的 Git 审阅/提交/分支/工作树、全局搜替/快速打开（`Ctrl+P`）/命令面板（`Ctrl+K`）/顶栏菜单、输入框 `@`/`/`/`+`/权限审批/持续目标、富媒体文件预览（CSV/HTML/ZIP/JSON/MD）与六类交互产物、未测设置面及已解锁的 `N-08`/`N-11`（留存 **444 张实屏原始 PNG 截图**，0 未捕获页面异常，主协调器已通过 `read_file` 人工逐张复核全部 10 张核心缺陷现场截图）；实证确认 **11 项缺陷（1 P1 / 4 P2 / 6 P3）**（`N-08` 复现为 `P-06`，`N-11` 复现为 `P-04`，`M-02` 前端密钥保活通过）。
> - **合计与零冲突边界**：本轮双切片实证确认 **21 项缺陷（2 P1 / 8 P2 / 11 P3）**；本次在完全干净文件上落地全部 **19 项零并行冲突根因优化（1 P1 / 7 P2 / 11 P3，涵盖全部 10 项 Slice O 后端缺陷 + 9 项 Slice P 前端/跨端缺陷）**，其余 2 项（`P-01` P1 空闲用量刷新风暴已由并行轨道在未构建的 `hud-readings.tsx`/`services/usage.ts` 实施单主控收敛；`P-05` P2 自定义斜杠命令目标文件 `composer-command.ts`/`ChatComposer.submission.ts` 由并行轨道独占持有）及 `P-08` 的底层 schema 文件（`channel-config/src/resolve.ts`、`config/schema.ts`）明确隔离在并发台账中，严禁交叉覆盖。

---

## Recall（原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 硬约束与不可回退指标
- **单一事实来源与根因修复**：禁止 fallback（后备路径）、旧协议兼容层、双读写、影子状态或表面补丁；所有 LLM 调用保持流式；严禁显式 `any` 或 TypeScript（TS）抑制注释；保持 `0/0/0` 模块循环依赖、Workspace 包循环 `0`、Knip 生产死代码 `0`。
- **数据库兼容边界**：绝不改写已交付的 OCV2（OpenCorvus SQLite v2）v1–v30 迁移；本轮 19 项优化零 schema 变更，完全保留既有用户数据。
- **OpenAPI 与路由契约边界**：保持现有 `packages/sdk/openapi.json` 与 `packages/web/src/content/docs/**/reference/api.mdx` 路由清单和 `operationId` 完全兼容，不与并行轨道脏文件冲突。
- **共享工作区并发零冲突围栏**：严格避让当前并行轨道正在编辑的文件（含 `hud-readings.tsx`、`services/usage.ts`、`utils/composer-command.ts`、`ChatComposer.submission.ts`、`channel-config/src/resolve.ts`、`config/schema.ts`、`services/work-ledger.ts`、`openapi.json` 等）；在共享 `i18n/{en-US,zh-CN}.json` 与 `specs/**/README.md` 上仅精确提交本任务的单块 hunk（如存在并行修改）。
- **测试与用户界面（User Interface，UI）验收红线**：
  - 后端非 UI 改动配聚焦**正向契约测试**（新建 `packages/opencorvus/test/harness-slices-op-astra-remediation.test.ts`），严禁新增或保留负向测试。
  - 前端非 UI 逻辑配纯函数正向契约测试（新建 `packages/overlay/test/slices-op-astra-coherence.test.ts`），**严禁新增、修改或运行任何 UI 自动化测试**。
  - UI 视觉验收在全新隔离端口 **`17906`/`17907`** 启动源码服务（加载重建后的 `packages/overlay/dist-vite`）+ **Node.js 可见有头 Chromium（`headless: false`）**，覆盖 `zh-CN` 浅色与 `en-US` 深色多视口，由主协调器使用 `read_file` 人工逐张复核全部复验截图（并顺带实测确认重建后 `P-01` 空闲用量请求数归零）。
- **进程与 Git 安全红线**：严禁触碰安装版 `OpenCorvus`（`7878`）或并发端口（`17892`–`17894`）；严禁按进程名查杀；严禁改动保护文件；严禁 `git reset`/`git clean`/`git rebase`/`--force`/`--no-verify`；提交后自动拉取合并并推送至 `origin/main`。

### 3. 已读源码、人工复核截图与全仓搜索基线
- **主协调器逐行核验源码**：
  - 后端：`config/{core,file,plugins,project,read,paths,effective,candidate-validation,project-write}.ts`、`server/routes/{config,global,skill,permission,vcs,project,app}.ts`、`server/routes/session/query.ts`、`project/{vcs,vcs-diff,runtime-paths,instance,instance-preparation,project}.ts`、`conversation/capability.ts`、`session/command-exec.ts`、`skill/{manager,mounts,name}.ts`、`permission/{authority-execution,authority-contracts}.ts`、`test/{config-worktree-boundary,config-layer-inheritance}.test.ts`。
  - 前端：`services/{permission-mode,config,config-load,project-directory,composer-model,project-memory,meta}.ts`、`services/file-workbench/documents.ts`、`store/{app,board}.ts`、`components/{ComposerPermissionControl,QuickOpenDialog,ChangesPanel}.tsx`、`components/settings/{ChannelsPanel.tsx,ChannelsPanel.controller.tsx}`、`components/settings/memory-context/GlobalPreferencesSection.tsx`、`components/project-runtime/runtime-operations.ts`、`packages/channel-config/src/native-catalog.ts`。
- **人工逐张视觉复核的 10 张 Slice P 实屏截图**：
  `400-zh-CN-light-1280-800-fork-both.png`（`P-02`）、`417-zh-CN-light-1280-800-quick-typing.png`（`P-03`）、`378-zh-CN-light-1280-800-b-N11-spaces.png`（`P-04`/`N-11`）、`370-zh-CN-light-1280-800-b-N08-draft.png`（`P-06`/`N-08`）、`375-zh-CN-light-1280-800-b-matrix-reopen.png`（`P-07`）、`361-zh-CN-light-1280-800-matrix-invalid.png` & `362-zh-CN-light-1280-800-matrix-invalid-save.png`（`P-08`）、`275-en-US-dark-1024-760-en-discard-esc.png`（`P-09`）、`047-zh-CN-light-1280-800-switch-failed.png`（`P-10`）、`323-en-US-dark-1024-760-delete-all.png`（`P-11`）。

---

## 源码根因优化架构设计（两批次、19 项零冲突落地）

### 批次 1：后端 10 项 Slice O 根因修复 + `P-10` 后端结构化冲突证据（11 项后端改动）

| 编号 | 级别 | 根因修复设计（单一事实来源） | 目标文件 |
| --- | --- | --- | --- |
| **`O-01`** | **P1** | 阻断脱敏显示占位符 `"<redacted>"` 通过 `PATCH /config` 或 `PATCH /global/config` 回写落盘覆盖真实密钥：`config/core.ts` 复用与 `redactConfigForDiagnostics` 同一套敏感键判定（`SECRET_CHANNEL_FIELDS` + `SENSITIVE_CONFIG_KEY_PATTERN` + `headers`）提供单一 `assertNoRedactedSecretsInPatch(patch)` 校验，在 `config/file.ts` 落盘前（以及 `server/routes/{config,global}.ts` 映射为 HTTP `400`）拒绝将 `"<redacted>"` 作为密钥值写入（提示省略该字段以保留原值或传 `null` 显式清空）。 | `packages/opencorvus/src/config/{core,file}.ts`, `packages/opencorvus/src/server/routes/{config,global}.ts` |
| **`O-02`** | P2 | 根治带已暂存重命名（`git mv`）或已暂存删除的仓库执行 `POST /vcs/stash`（`includeUntracked: true`）报 412 且每次重试泄漏孤儿 stash 条目：`project/vcs.ts` `stashPush` 改用基于 `ProjectRuntimePaths` 单一排除路径规范（`.` + `:(exclude,top)` 排除内部运行时路径）避免将不存在的旧路径传给 `git stash push -u`，并在执行前后记录 `refs/stash` 顶提交 OID；一旦命令失败且意外推送了新 stash，立即在同写锁内 `git stash drop refs/stash@{0}` 回滚，保证零孤儿条目。 | `packages/opencorvus/src/project/vcs.ts` |
| **`O-03`** | P2 | 消除同层重复命令文件（如 `.opencorvus/command/dupe.md` 与 `.opencorvus/commands/dupe.md`）重载后非确定性随机切换模板：`config/plugins.ts` `loadCommand` 对扫描结果按规范路径稳定排序，对同层重复规范名称的命令记录冲突诊断并排除歧义命令（不让最后一次随机遍历静默覆盖）。 | `packages/opencorvus/src/config/plugins.ts` |
| **`O-04`** | P2 | 根治磁盘删除某个已分配技能文件后同时阻断 `GET /chat/capability`、`GET /work/capability` 及无关的 `PATCH /config`（同时收敛 `M-11`）：`conversation/capability.ts` 在读取/全量候选校验阶段对已持久化但从磁盘消失的旧技能引用视为“已失效（不授出）”，仅对本次变更**新引入**的未安装技能引用抛 `ConversationCapabilityInvalidAssignmentError`（`config/project-write.ts` 与 `config/candidate-validation.ts` 传入 `previousConfig` 做增量引用门禁），彻底解除外删技能对无关配置的连坐阻塞。 | `packages/opencorvus/src/conversation/capability.ts`, `packages/opencorvus/src/config/{candidate-validation,project-write}.ts` |
| **`O-05`** | P2 | 消除单个畸形命令 frontmatter（如 `.opencorvus/command/bad.md`）击穿 `GET /config`、`GET /command`、`GET /skill/mounts`、`GET /chat/capability` 及其他正常命令执行：`config/plugins.ts` `loadCommand` 改为按文件隔离解析异常并记录结构化告警日志，跳过损坏命令文件而非中止整个项目配置装配。 | `packages/opencorvus/src/config/plugins.ts` |
| **`O-06`** | P3 | 消除空白模板命令（`.opencorvus/command/blank.md`）发布并向 LLM 发送空用户消息 `content: []`：`config/plugins.ts` `loadCommand` 对齐外部命令加载器语义跳过空白模板；同时在 `session/command-exec.ts` 提交前校验展开后的非空文本或附件，若均为空则抛明确 `400` 校验错误不调用模型。 | `packages/opencorvus/src/config/plugins.ts`, `packages/opencorvus/src/session/command-exec.ts` |
| **`O-07`** | P3 | 消除 `POST /skill/mount/batch`（未安装默认技能）与 `POST /skill/update`（未安装或无内置更新源）抛普通 `Error` 沦为 HTTP 500（同时收敛 `M-08`）：定义单一类型化 `SkillSelectionError`（`NamedError`）在 `skill/mounts.ts` 与 `skill/manager.ts` 抛出，并在 `server/routes/skill.ts` 统一映射为已文档化的 HTTP `400`。 | `packages/opencorvus/src/skill/{mounts,manager}.ts`, `packages/opencorvus/src/server/routes/skill.ts` |
| **`O-08`** | P3 | 消除 `POST /skill/policy` 接受 `"  "`、`"bad/name"` 等非法技能名落盘（同时收敛 `M-08`）：`skill/manager.ts` `PolicyInput.name` 统一复用规范 `SkillNameSchema`（与同文件 `UpdateInput` 和 `default-skill-ref.ts` 单一契约对齐）。 | `packages/opencorvus/src/skill/manager.ts` |
| **`O-09`** | P3 | 消除对已因会话中止或归档而取消的权限请求提交回复时返回无法区分于人工拒绝的回执：`permission/authority-contracts.ts` 为 `Resolution` 增加可选后向兼容字段 `outcomeStatus`（`"resolved" | "cancelled" | "stale"`）与 `outcomeReason`，`permission/authority-execution.ts` 直接从账本获胜行 `settled.event_type` / `settled.reason` 投影真实终态，同时保留内部保守执行决策 `deny`。 | `packages/opencorvus/src/permission/{authority-contracts,authority-execution}.ts` |
| **`O-10`** | P3 | 消除无远端仓库执行 `POST /vcs/push` 返回 HTTP 500：`project/vcs-diff.ts` 为 `VcsPrerequisiteError` 增加 `no_remote` 原因，`project/vcs.ts` `push()` 在执行前/失败时识别无配置推送目标并抛 `VcsPrerequisiteError`（HTTP `412`，路由已声明）。 | `packages/opencorvus/src/project/{vcs,vcs-diff}.ts` |
| **`P-10`（后端）** | P3 | 为分支切换冲突提供结构化阻塞文件证据：`project/vcs-diff.ts` 在 `VcsPrerequisiteError` 中新增 `local_changes_conflict` 原因与可选 `blockingPaths: string[]`，`project/vcs.ts` `switchBranch` 解析 Git 的本地修改覆盖冲突列表并填充结构化字段，避免前端解析英文栈帧。 | `packages/opencorvus/src/project/{vcs,vcs-diff}.ts` |

---

### 批次 2：Overlay 9 项干净文件 UI 根因优化（含 `N-08`/`N-11` 收敛）

| 编号 | 级别 | 根因修复设计（单一事实来源） | 目标文件 |
| --- | --- | --- | --- |
| **`P-02`** | P2 | 修复隔离工作树分叉（Worktree Fork）底部权限模式与实际生效归属分裂：`services/permission-mode.ts` 通过单一权威接口 `GET /project/current?directory=<activeDir>` 解析当前会话/工作树的所属主项目根目录 `project.worktree`（与后端 `EffectiveConfig.base` 100% 一致）；当 `ownerDir !== activeDir` 时，`currentPermissionMode()` 读取并订阅主项目目录配置，`setPermissionMode()` 写入主项目目录并在 `PermissionsPanel.tsx` / `ComposerPermissionControl.tsx` 中真实反映所属主项目范围与已确认模式。 | `packages/overlay/src/services/permission-mode.ts`, `packages/overlay/src/components/settings/PermissionsPanel.tsx`, `packages/overlay/src/components/ComposerPermissionControl.tsx` |
| **`P-03`** | P2 | 修复快速打开（`Ctrl+P`）选定文件并按回车后焦点退回聊天输入框导致后续键入误成草稿：`QuickOpenDialog.tsx` 区分“用户选定打开”与“取消关闭（Esc/点空白）”，选定打开时跳过回退聚焦旧输入框，并在 `openFileEditor` 完成后将焦点稳妥移交至已打开的右栏文件编辑器（打开失败或取消时仍恢复原焦点）。 | `packages/overlay/src/components/QuickOpenDialog.tsx` |
| **`P-04` (`N-11`)** | P2 | 修复个人偏好设置（Personal Preferences）仅输入空格并保存时静默清空既有偏好文档：`services/project-memory.ts` 导出规范化脏判定与清空判定（`draft.trim() !== initial.trim()`，且 `initial.trim().length > 0 && draft.trim().length === 0` 识别为清空意图）；`GlobalPreferencesSection.tsx` 令牌预估基于规范化文本，遇到将非空文档清空为纯空白时将主操作切换为明确的「清空偏好」并通过确认弹窗（点击与快捷键提交均受保护）确认后再调用 `PUT /global/user-memory`。 | `packages/overlay/src/services/project-memory.ts`, `packages/overlay/src/components/settings/memory-context/GlobalPreferencesSection.tsx`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` |
| **`P-06` (`N-08`)** | P3 | 修复渠道配置弹窗在有未保存改动时点击遮罩或按 `Escape` 直接静默丢失已填令牌/字段：`ChannelsPanel.controller.tsx` 与 `ChannelsPanel.tsx` 在统一关闭入口 `requestCloseEdit()` 检测 `channelDraftDirty()`——存在未保存修改时禁用直接遮罩关闭并弹出确认对话（保留编辑 / 放弃更改），确认放弃才清空内存态草稿。 | `packages/overlay/src/components/settings/{ChannelsPanel.tsx,ChannelsPanel.controller.tsx}`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` |
| **`P-07`** | P3 | 消除已保存渠道密钥与未设置密钥外观完全一致导致用户误以为丢失：`ChannelsPanel.controller.tsx` 基于已有 `"<redacted>"` 状态暴露 `isStoredSecret(fieldKey)`，`ChannelsPanel.tsx` 为已保存的密钥字段渲染本地化占位提示与无障碍描述（「已保存 · 留空则保持不变」/「Stored · leave blank to keep」），绝不向 DOM 暴露密钥或掩码值。 | `packages/overlay/src/components/settings/{ChannelsPanel.tsx,ChannelsPanel.controller.tsx}`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` |
| **`P-08`（UI 层）** | P3 | 阻断 Matrix 主服务器等 URL 类渠道字段保存 `"not a url"` 非法地址：`ChannelsPanel.controller.tsx` 与 `ChannelsPanel.tsx` 对 URL 类型渠道字段（如 Matrix `homeserver`）校验非空值必须为有效 `http://` 或 `https://` URL，非法时在输入框旁展示本地化内联错误并阻止提交（禁用态留空仍允许保存）。 | `packages/overlay/src/components/settings/{ChannelsPanel.tsx,ChannelsPanel.controller.tsx}`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` |
| **`P-09`** | P3 | 消除在 Git 审阅面板点击丢弃后按 `Escape` 取消却仍触发无谓状态/差异重载与按钮置灰：`ChangesPanel.tsx` `runGit` 先完成确认弹窗裁决并校验归属，仅在用户确认执行写操作后才进入 `writing` 状态并在 `finally` 触发刷新，取消时零网络请求且按钮立即可用。 | `packages/overlay/src/components/ChangesPanel.tsx` |
| **`P-10`（UI 层）** | P3 | 优化分支切换被本地改动阻塞时的中文/英文引导：`ChangesPanel.tsx` `handleSwitchBranch` 消费后端 `VcsPrerequisiteError` 的结构化 `reason === "local_changes_conflict"` 与 `blockingPaths`，在主反馈区直接以当前界面语言展示冲突文件与先提交/暂存建议，原始技术诊断仍保留在可折叠详情内。 | `packages/overlay/src/components/ChangesPanel.tsx`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` |
| **`P-11`** | P3 | 修复工作树列表仅剩 1 个可删项时「全部删除」弹窗显示复数 `"Delete all 1 worktrees?"` 且隐藏被锁定保留项：`project-runtime/runtime-operations.ts` 当可删目标恰好为 1 个时直接复用具名单项删除确认提示（若存在已锁定项同时标明保留数量），大于 1 个时展示准确计数与锁定保留说明。 | `packages/overlay/src/components/project-runtime/runtime-operations.ts`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` |

---

### 并行隔离台账（由共享工作区并行轨道独占持有，本轮严禁交叉触碰）

| 编号 | 级别 | 所属独占文件 / 现状 | 处理策略 |
| --- | --- | --- | --- |
| `P-01` | **P1** | `packages/overlay/src/components/hud-readings.tsx`, `packages/overlay/src/services/usage.ts` | 并行轨道已在当前工作树实现单主控 `refreshSharedDailyUsage` + `untrack` + `lastSettledInvalidationVersion` 防风暴修复（仅尚未重新构建到 `dist-vite`）；严禁重复修改，将在本轮重新构建后的实机复验中顺带验证空闲 0 请求 |
| `P-05` | P2 | `packages/overlay/src/utils/composer-command.ts`, `packages/overlay/src/components/ChatComposer.submission.ts` | 当前由并行轨道持有修改，保留完整实机证据，待合流后接入 `/command` 目录与 `/session/:id/command` 派发 |
| `P-08`（底层 schema） | P3 | `packages/channel-config/src/resolve.ts`, `packages/opencorvus/src/config/schema.ts` | 本轮先在干净的 `ChannelsPanel` 入口阻断无效 URL 提交；底层 schema 约束待上述两文件合流释放后补齐 |

---

## 验收与实机复验计划

1. **后端聚焦正向契约测试**：新建 `packages/opencorvus/test/harness-slices-op-astra-remediation.test.ts`，逐项正向验证 `O-01`..`O-10` 与 `P-10`（后端结构化冲突），并重跑既有 `config-worktree-boundary.test.ts`、`config-layer-inheritance.test.ts`、`vcs` / `skill` / `permission` 相关单测。
2. **前端非 UI 纯契约测试**：新建 `packages/overlay/test/slices-op-astra-coherence.test.ts`，正向验证 `P-04` 规范化脏/清空判定、`P-07`/`P-08` 渠道 URL 与密钥占位逻辑、`P-11` 工作树批量删除确认文案选择、`P-02` 权限归属解析等纯逻辑契约。
3. **全仓静态门禁**：执行 `packages/opencorvus` `typecheck`、`packages/overlay` `typecheck` / `check:i18n` / `check:css-tokens` / `build`、`check:module-topology`、`check:package-topology`、`check:architecture-index`、`check:dead-code`。
4. **独立隔离实机 + Node.js 有头可见 Chromium（`headless: false`）双语明暗复验（端口 `17906`/`17907`）**：
   - 实机逐项复验 `P-02`（工作树分叉显示并成功修改主项目 `permission_mode`）、`P-03`（`Ctrl+P` 打开文件后键入落在文件编辑器而非聊天输入框）、`P-04`/`N-11`（个人偏好输入三空格显示清空确认而非静默覆盖）、`P-06`/`N-08`（渠道弹窗有改动按 `Esc`/点遮罩弹出二次确认不丢草稿）、`P-07`（已保存 Matrix 密钥清晰显示已保存提示）、`P-08`（Matrix 输入 `not a url` 内联拦截拒绝保存）、`P-09`（Git 丢弃按 `Esc` 取消零刷新请求不置灰）、`P-10`（分支切换本地冲突直接中文化列出冲突文件与暂存建议）、`P-11`（1 个可删 + 1 个锁定工作树点击全部删除显示具名单项确认并标明保留项），以及顺带验证重建后 `P-01` 离开用量页空闲 5 秒内 0 次 `/global/usage` 请求。全部复验截图由主协调器使用 `read_file` 人工逐张视觉确认。

---

## 交付与验收台账

| 阶段 | 提交范围 | 覆盖缺陷 | 自动化与门禁状态 | 实机复验状态 |
| --- | --- | --- | --- | --- |
| **Spec 落盘与索引** | `specs/records/2026-12/2026-12-26-harness-slices-op-astra-audit-and-optimization.md`、`specs/README.md`、`specs/records/2026-12/README.md` | Slice O（10）+ Slice P（11）共 21 项（落地 19 项零冲突 + 2 项并行隔离） | `check:architecture-index` 通过（21 篇文档，89 处本地链接） | — |
| **批次 1（后端 11 项）** | `config/{core,file,plugins,candidate-validation,project-write}.ts`、`project/{vcs,vcs-diff,initialization}.ts`、`conversation/capability.ts`、`session/command-exec.ts`、`skill/{mounts,manager}.ts`、`server/routes/skill.ts`、`permission/{authority-contracts,authority-execution}.ts` + `test/harness-slices-op-astra-remediation.test.ts` | `O-01`..`O-10`, `P-10`（后端） | `harness-slices-op-astra-remediation.test.ts` **5/5 通过** + `config-worktree-boundary.test.ts` **5/5 通过（1 POSIX skip）**（合计 45 `expect`）；`packages/opencorvus` `typecheck` 本任务 16 文件 **0 错误**；`check:module-topology` **0/0/0**；`check:package-topology` **0 循环** | 经隔离服务 `17906`/`17907` 实机联调 `P-10` 冲突路径与 `P-02` 工作树归属全部通过 |
| **批次 2（Overlay 9 项）** | `services/{permission-mode,project-memory,config}.ts`、`components/{QuickOpenDialog,ChangesPanel}.tsx`、`components/settings/{PermissionsPanel,ChannelsPanel,ChannelsPanel.controller}.tsx`、`components/settings/memory-context/GlobalPreferencesSection.tsx`、`components/project-runtime/runtime-operations.ts`、`i18n/{en-US,zh-CN}.json` + `test/slices-op-astra-coherence.test.ts` | `P-02`, `P-03`, `P-04` (`N-11`), `P-06` (`N-08`), `P-07`, `P-08`, `P-09`, `P-10`, `P-11` | `slices-op-astra-coherence.test.ts` **3/3 通过**（18 `expect`）；`check:i18n` **5849 键通过**；`check:css-tokens` 通过；`packages/overlay` `typecheck` **0 错误**；`packages/overlay` `build`（`dist-vite`）+ `check:renderer-surface` 通过；Knip 本任务文件 **0 死代码** | Node.js 有头可见 Chromium（`headless: false`，隔离端口 `17906`/`17907`）双语明暗全量 9/9 通过（0 页面异常、0 非预期 HTTP 错误、0 端口残留），全部 9 张截图已由主协调器使用 `read_file` 逐张人工视觉确认（含顺带验证重建后 `P-01` 空闲 `usageDuringIdle=0`） |

### 实机可见有头 Chromium 人工逐张视觉复核清单（9/9 通过）
- `01-zh-p02-worktree-fork-permission.png`（`zh-CN` 浅色 `1280×800`）：工作树分叉 `VCS Parent（分支 #1）` 底部权限模式准确显示主项目 `先询问`（`ask`），切换 `工作区自动` 后主项目生效配置同步更新。
- `02-zh-p03-quick-open-editor-focus.png`（`zh-CN` 浅色 `1280×800`）：`Ctrl+P` 选定 `change.txt:1` 回车后键盘输入全部落入右侧代码编辑器，聊天输入框保持为空。
- `03-zh-p10-branch-conflict-localized.png`（`zh-CN` 浅色 `1280×800`）：分支切换冲突直接展示中文引导「无法切换到 feature/demo，因为本地修改 (change.txt) 会被覆盖。请先提交或暂存更改。」并保留可折叠技术详情。
- `04-zh-p09-discard-cancel-no-refresh.png`（`zh-CN` 浅色 `1280×800`）：丢弃弹窗按 `Escape` 取消后 `/vcs/status` 与 `/vcs/diff` 增量请求为 `0`，按钮立即可用无置灰。
- `05-zh-p04-preferences-whitespace-clear-guard.png`（`zh-CN` 浅色 `1280×800`）：个人偏好输入三空格后词元预估准确显示 `0 / 1,500 词元`，主按钮切换为红色「清空偏好」并弹出「清空个人偏好？」二次确认，取消后原偏好文档 `revision: 1` 完整保留。
- `06-zh-p06-channel-dirty-discard-guard.png`（`zh-CN` 浅色 `1280×800`）：Telegram 通道有 36 字符未保存输入时按 `Escape` 弹出「放弃未保存的通道更改？」确认弹窗，点击取消完整保留 36 字符。
- `07-zh-p07-p08-matrix-stored-secret-and-url-validation.png`（`zh-CN` 浅色 `1280×800`）：Matrix 主服务器输入 `not a url` 即时展示红框内联错误「请输入有效的 http:// 或 https:// 网址。」并禁用保存按钮；已保存访问令牌清晰展示「已保存 · 留空则保持不变」占位提示与辅助说明且不泄露原密钥。
- `08-en-p11-worktree-single-delete-confirm.png`（`en-US` 深色 `1024×760`）：仅剩 1 个可删工作树时点击全部删除弹出具名单项确认对话框（命名 `op-disposable` 并显式标明 `2 locked or active worktree(s) will be kept.`），消除复数 `"Delete all 1 worktrees?"`。
- `09-en-p01-usage-idle-zero-storm.png`（`en-US` 深色 `1024×760`）：重建 `dist-vite` 后离开用量页静置 4 秒期间 `/global/usage` 请求为 `0`，顺带验证并行轨道 `P-01` 收敛生效。
