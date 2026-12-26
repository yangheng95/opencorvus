# OpenCorvus Harness 双切片实机深度审计（Slices AC–AD + 解锁 `T-01`/`P-05` 自定义斜杠命令，20 项确证缺陷 / 18.75 项零冲突根治）源码优化与复验方案

- 状态：已完成
- 日期：2026-12-27
- 基线：`9771ff68c`（审计启动基线）→ `abd2cf5f9`（实施基线）
- 审计模型：`codex exec -m gpt-6.3-astra -c 'model_reasoning_effort="xhigh"'`（只读双路并发，隔离端口 `17961`–`17965`，0 仓内写入、0 残留进程、0 残留监听端口）

## Recall

### 1. 用户原始要求
继续指挥 Astra 实机测试 OpenCorvus Harness 中的破碎感、矛盾感和任何历史债，并根据知识与源码调查直接对源码进行优化。

### 2. 硬约束与架构红线
- 严格遵循 `AGENTS.md`：先查源码与实机证据、先落盘方案后改代码；禁止 fallback（后备路径）、旧协议兼容层、影子状态、显式 `any` 或 TypeScript（TS）抑制；所有大语言模型（Large Language Model，LLM）调用必须流式（Streaming）。
- 测试与验收约束：仅编写聚焦正向契约测试，禁止负向断言测试；禁止新增、修改或运行任何用户界面（User Interface，UI）自动化测试；UI 验收必须采用 Node.js Playwright 启动真实可见桌面 Chrome（`headless: false`）交互、截图并由主 agent 逐张 `read_file` 人工视觉复核。
- 工作区与并行隔离：不得修改其他并行任务正在编辑的脏文件（如 `packages/opencorvus/src/server/routes/project.ts`、`packages/opencorvus/src/server/openapi.ts`、`packages/opencorvus/src/server/routes/session/execution.ts`、`packages/overlay/src/components/work-ledger/rows.tsx`、`packages/overlay/src/components/ComposerMentionMenu.tsx`、`packages/overlay/src/styles/surfaces/composer.02-mentions-toolbar.css` 等）；共享 `i18n/{en-US,zh-CN}.json` 提交时采用精确 hunk 暂存保留他人改动；严禁触碰生产 OpenCorvus（端口 `7878`）。

### 3. 已读资料与实机证据
- **Slice AC（后端六大干净支柱实机审计，端口 `17961`/`17963`/`17965`）**：
  - 实测体量：798 次 HTTP（Hypertext Transfer Protocol，超文本传输协议）请求（491 次服务端请求 + 307 次模拟流式模型 / 模型上下文协议（Model Context Protocol，MCP）/ 包更新请求）、183 次流式模拟调用、5 次冷重启、63 次 SQLite 只读校验。
  - 确证缺陷：**11 项**（5 项 P2、6 项 P3）：`AC-01` ~ `AC-11`。
- **Slice AD（可见 Chromium UI 干净表面 + 解锁 `T-01`/`P-05` 自定义斜杠命令，端口 `17962`/`17964`）**：
  - 实测体量：250 张全视口 PNG 截图（覆盖简体中文浅色 `1440×900`/`1280×800`、英文深色 `1440×900`/`1024×760` 及 `90%`/`100%`/`110%` 缩放）、0 未捕获页面异常、129 次流式模拟调用。
  - 确证缺陷：**9 项**（1 项 P1、2 项 P2、6 项 P3）：`AD-01` ~ `AD-09`。
  - 主 agent 已通过 `read_file` 人工审阅全部核心问题截图（`024`, `028`, `034`, `125`, `204`, `210`, `216`, `217`, `218`, `232`, `238`, `244`, `245`, `247`, `249`, `250`）。

### 4. 全仓源码核查结果
已逐行复核全部 20 项缺陷的源码根因与现有测试约束，确认：
- **18 项完整零冲突根治** + **1 项部分零冲突根治（`AC-07` 修复干净 `experimental.ts` 的 3/4 路由，隔离脏 `project.ts` 的 1/4 路由）**，共 19 项立即推进实施；
- **仅 1.25 项（`AC-07` 中 `server/routes/project.ts` 1 处 + `AC-10` 所属 `server/openapi.ts`）**因并行脏文件冲突记入并行隔离台账，不触碰脏文件。

---

## 一、后端缺陷根因与优化设计（Slice AC：`AC-01` ~ `AC-11`）

| 编号 | 级别 | 现象与实机证据 | 源码根因 | 零冲突根治方案 | 目标文件 |
|---|---|---|---|---|---|
| AC-01 | P2 | 删除失效 `.opencorvus/command/badmodel.md` 后，项目仍缓存失效命令并阻塞无关路由与 `POST /instance/dispose`（H380/H392/H393/H415） | `config/project.ts` 扫描 `loadCommand(dir)` / `loadPlugin(dir)` 时未把目录成员与文件摘要记入 `LoadedState` 校验；且 `POST /instance/dispose` 未在 `PROJECT_IDENTITY_ROUTE_KEYS` 中，释放前被迫运行 `InstanceBootstrap` 校验配置 | 1) 在 `config/generation.ts` 新增统一 `ResourceDirectoryRevision`（基于排序后路径与文件内容的 SHA-256 摘要，覆盖 `{command,commands}/**/*.md` 与 `{plugin,plugins}/**/*.{ts,js,json,jsonc}`），并接入 `loadStateOnce` 与 `projectSourcesAreCurrent`；2) 将 `POST /instance/dispose` 纳入 `PROJECT_IDENTITY_ROUTE_KEYS`，使其无需完成破损运行时配置初始化即可释放实例 | `packages/opencorvus/src/config/generation.ts`、`packages/opencorvus/src/config/project.ts`、`packages/opencorvus/src/server/project-route-context.ts` |
| AC-02 | P2 | `POST /session/:id/command` 传入未知 `agent` 返回 HTTP 500 `UnknownError`（H475/H476/H483） | `session/command-exec.ts:104-113` 对非主助手 ID 抛出 `NamedError.Unknown`（映射 500 并脱敏），而 `execution.ts` 400 联合体已声明 `CommandArgumentsError` | 在 `session/command-exec.ts` 抛出已声明且映射 400 的 `Command.ArgumentsError({ command: input.command, reason: "invalid", message })`，既与现有 OpenAPI 400 契约一致又无需修改脏文件 `execution.ts` | `packages/opencorvus/src/session/command-exec.ts` |
| AC-03 | P2 | 封闭式提问（`custom: false`）在 `options: []` 或全部 `disabled: true` 时仍进入 pending 导致操作者无法作答（H330-H333/H433-H435） | `question/types.ts`、`tool/question.ts` 与 `question/index.ts` 发布前未校验每个问题是否存在至少一个合法可选答案 | 在 `question/types.ts` 定义统一可作答校验 `hasSelectableAnswer` 并在 `tool/question.ts` 工具入参校验与 `question/index.ts` `ask()` 入口同时拒绝无解封闭问题（抛出 `QuestionAnswerValidationError` 映射 400），保留合法自由文本提问（`custom !== false`） | `packages/opencorvus/src/question/types.ts`、`packages/opencorvus/src/tool/question.ts`、`packages/opencorvus/src/question/index.ts` |
| AC-04 | P2 | 多选提问接受重复选项 `[["A","A","A"]]` 并重复送入模型（H323/H441/M108/M159） | `question/index.ts:218-262` `validateAnswers` 逐项验证但未检查多选选项身份去重 | 在 `validateAnswers` 中为每题维护已选选项 `Set<string>`，重复提交同一选项时抛出 `QuestionAnswerValidationError`（保留顺序与自定义文本） | `packages/opencorvus/src/question/index.ts` |
| AC-05 | P3 | 不平衡括号权限规则 `Bash((label)` / `Bash(label))` 通过配置校验（H387/H389/H402） | `permission/mode.ts:6-18` `parsePermissionRuleParts` 仅检查首个 `(` 与末尾 `)`，未验证内部括号配对深度 | 在 `parsePermissionRuleParts` 中执行完整括号深度扫描：从首个 `(` 起深度为 1，中途不得降至 `<= 0`，末尾必须恰好归零；拒绝多余开/闭括号与多段拼接 `Tool(a)(b)` | `packages/opencorvus/src/permission/mode.ts` |
| AC-06 | P2 | 项目 A 缺失受管 worktree 目录阻塞健康项目 B 的全局技能安装/配置更新（H270/H294） | `config/global-write.ts:33-41` 枚举 `Project.registeredDirectories()` 后逐一调用 `Instance.provideProjectIdentity` 并直接传播 `ProjectDirectoryIntegrityError(missing)`，未像 `skill/manager.ts:539` 区分离线目录 | 在 `config/global-write.ts` 的 `globalProjectDirectories()` / `commitGlobalProjectCandidates()` 中，在保留数据库注册归属前提下，对磁盘物理不存在（`!(await Filesystem.exists(directory))`）且非活跃的离线注册目录记录诊断日志并跳过本轮校验；磁盘存在但非法（`not-directory`）或存在配置错误的项目仍严格拦截；离线目录恢复后首次访问仍按新全局配置校验 | `packages/opencorvus/src/config/global-write.ts` |
| AC-07 | P3 | 4 个 worktree 变更路由在非 Git 项目真实返回 HTTP 412 `WorktreeNotGitError`，但 OpenAPI 未声明 412（H45/H233/H235/H264） | `server/routes/experimental.ts` 3 处路由及 `server/routes/project.ts` 1 处路由遗漏 `412: WorktreeNotGitResponse` | 在干净的 `server/routes/experimental.ts` 为 `POST /worktree`、`DELETE /worktree`、`POST /worktree/reset` 补齐 `412: WorktreeNotGitResponse`；脏文件 `server/routes/project.ts`（`POST /project/worktree/remove`）记入并行隔离台账 | `packages/opencorvus/src/server/routes/experimental.ts` |
| AC-08 | P3 | 自定义或覆写命令的格式化器在可执行文件不存在于 `PATH` 时，`/formatter` 始终报告 `enabled: true`（H302/H315/H373） | `format/index.ts:87` 对自定义/覆写命令固定注入 `async () => true`，未像内置格式化器执行非执行态可执行文件探针 | 在 `format/index.ts` 为自定义/覆写命令复用 `whichAsync` 与 `authority.cwd` 相对路径检测构建真实可执行文件探针，使 `/formatter` 诚实反映可用性且保留可运行脚本（如 `[process.execPath, ...]`）原有行为 | `packages/opencorvus/src/format/index.ts` |
| AC-09 | P3 | `Config.Info.share` 在公开 schema 中宣称支持命令手动分享和自动分享，实际后端无任何实现（H308/H348-H351） | `config/schema.ts:290-295` 保留过时行为承诺，而 `small_model` 已明确标注为历史兼容无运行时效果字段 | 参照同文件 `small_model` 先例，在 `config/schema.ts` 将 `share` 说明更正为保留配置文件兼容性的历史字段（当前运行时不执行分享、无运行时效果），避免误导用户且不破坏既有 `opencorvus.jsonc` 严格解析 | `packages/opencorvus/src/config/schema.ts` |
| AC-10 | P3 | 运行时项目初始化抛出 `ConfigCandidateValidationError`/`ProviderModelNotFoundError` 未声明于 OpenAPI 400 联合体 | `server/openapi.ts` 仅注入目录级错误未按 `projectRouteContextKind` 注入运行时启动错误 | **并行隔离**：`packages/opencorvus/src/server/openapi.ts` 当前存在并行任务未提交改动，记入隔离台账待干净后补齐 | 隔离台账（不修改脏文件） |
| AC-11 | P3 | `todo` 工具接受空/空白 `content: ""` 并持久化为活动清单项（H361/H362/Q45） | `session/todo.ts:6` 未对写入 `content` 施加非空校验 | 在 `session/todo.ts` 新增 `Todo.WriteInfo`（要求 `content.trim().length >= 1`），接入 `tool/todo.ts` 与 `TodoStore.update`，同时保留 `Todo.Info` 读取既有历史库行的兼容性与 `todos: []` 清空语义 | `packages/opencorvus/src/session/todo.ts`、`packages/opencorvus/src/tool/todo.ts`、`packages/opencorvus/src/session/todo-store.ts` |

---

## 二、前端 UI 与体验缺陷根因与优化设计（Slice AD：`AD-01` ~ `AD-09`，含解锁 `T-01`/`P-05`）

| 编号 | 级别 | 现象与截图证据 | 源码根因 | 零冲突根治方案 | 目标文件 |
|---|---|---|---|---|---|
| AD-01 + AD-02 | P1 + P2 | Work/Code 输入 `/deploy-check staging`、`/greet Ada`、`/nonexistent`、`/echo-only` 全部作为普通文本发往 `POST /session/:id/message`（截图 `024/028/034/146`）；输入 `/` 无候选面板，`Tab` 跳离输入框 | `utils/composer-command.ts` 仅解析 4 个本地命令；`ChatComposer` 未拉取 `GET /command?catalog=true`、无 `/` 补全菜单、未分发 `POST /session/:id/command` 且未承接 400/404/409 命令错误 | 1) 新增 `services/composer-command.ts`（拉取 `GET /command?catalog=true` 合并本地 `/goal` `/side` `/fork` `/compact` 与服务端命令目录，纯函数完成 `/` 查询提取、排序过滤、插入与 `CommandArgumentsError`/`NotFoundError`/`CommandProjectionChangedError` 本地化错误格式化）；2) 扩展 `utils/composer-command.ts` 解析 `{ kind: "slash", name, arguments }`；3) 在 `services/chat.ts` 新增 `commandSessionMessage` 经 `POST /session/:id/command` 执行命令（支持 `messageID`、`model`、`variant`、`parts` 与中止/受理回调），并在 `OverlayRoot.tsx` 接入既有会话与新建 Work/Code 会话启动流（新建会话前先刷新/核验目录避免未知命令产生空会话）；4) 新增 `components/ComposerCommandMenu.tsx` 并在 `ChatComposer.catalog.ts`/`ChatComposer.submission.ts`/`ChatComposer.controller.tsx`/`ChatComposer.tsx`/`composer.01-input.css` 接入 `/` 悬浮菜单、`↑↓` 导航、`Tab`/`Enter` 补全与提交、`Esc` 关闭及草稿编辑自动清除命令错误 | `packages/overlay/src/utils/composer-command.ts`、`packages/overlay/src/services/composer-command.ts`（新）、`packages/overlay/src/components/ComposerCommandMenu.tsx`（新）、`packages/overlay/src/services/chat.ts`、`packages/overlay/src/app/OverlayRoot.tsx`、`packages/overlay/src/components/ChatComposer.{contract,catalog,submission,controller,tsx}`、`packages/overlay/src/styles/surfaces/composer.01-input.css`、`packages/overlay/src/i18n/{en-US,zh-CN}.json` |
| AD-03 | P3 | 中文界面新建 Work/Code 会话草稿瞬间闪现英文服务端默认标题 `"Work"` / `"Chat"`（截图 `232/238`） | `utils/session-title.ts` 仅本地化 `(fork #N)`，未区分未改名的服务端待定默认标题 | 在 `utils/session-title.ts` 新增 `isPendingDefaultConversationTitle` 并在 `formatLocalizedSessionTitle`、`services/work-ledger.ts` (`workLedgerConversationTitle`) 与 `OverlayRoot.tsx` 将 `lastSettledAt === undefined && updated === created && !fork` 且标题仍为 `"Work"`/`"Chat"` 的待定默认标题按当前界面语言展示为「通用/编程」（`Work`/`Code`），严格保留用户主动命名（无需触碰脏文件 `rows.tsx`） | `packages/overlay/src/utils/session-title.ts`、`packages/overlay/src/services/work-ledger.ts`、`packages/overlay/src/app/OverlayRoot.tsx` |
| AD-04 | P3 | 中文界面模型提供方 400 错误主原因仍带英文包装句 `"Provider ad-local returned HTTP 400: ..."`（截图 `247`） | `utils/assistant-error-display.ts` 对 `APIError` 透传后端英文包装句 | 在 `assistantFailureDisplay` 解析 `APIError` 的标准包装格式 `Provider <id> returned HTTP <status>: <detail>`，本地化应用包装句并原样保留提供商原始 `detail` 及详情 JSON | `packages/overlay/src/utils/assistant-error-display.ts`、`packages/overlay/src/i18n/{en-US,zh-CN}.json` |
| AD-05 | P3 | 单次失败回复渲染两个独立可聚焦的红色 `(!)` 复制错误图标（截图 `247/249/250`） | `ChatBubble.tsx:322,380` 在展开态已渲染内联 `AssistantMessageFailure`（含自身 `CardErrorReasonIndicator`）时，仍在顶行重复渲染 `CardErrorReasonIndicator` 并制造空白行 | 在 `ChatBubble.tsx` 计算 `hasVisibleInlineMessageFailure`（展开态且存在 `messageFailures`），为真时抑制顶行重复 `CardErrorReasonIndicator` 及仅由它触发的空 `identity-row`；折叠态或无内联失败时保留顶行图标 | `packages/overlay/src/components/ChatBubble.tsx` |
| AD-06 | P2 | 非 Git 目录创建任务失败时，折叠摘要截断在长路径上隐藏核心原因，中文展开态暴露英文 `WorktreeNotGitError` 与开发者端点 `POST /project/current/init-git`（截图 `204/244/245`） | `task-api/creation.ts:153` 把长绝对路径放在首句并写死内部端点；`tool.failure.ts` 缺少 `WorktreeNotGitError` 专用本地化映射 | 1) 在 `packages/opencorvus/src/task-api/creation.ts` 将原因前置并移除面向终端用户的内部端点文案；2) 在 `packages/overlay/src/utils/tool.failure.ts` 增加 `WorktreeNotGitError` 的中英文本地化标题与恢复指引，原始完整诊断与路径保留在可展开 `详细信息` 中 | `packages/opencorvus/src/task-api/creation.ts`、`packages/overlay/src/utils/tool.failure.ts`、`packages/overlay/src/i18n/{en-US,zh-CN}.json` |
| AD-07 | P3 | `1024×760` + `110%` 缩放下打开产物检查器后，列表行标题 `"Quarterly totals"` 被挤压为 `"Q."`（14px，截图 `217/218`） | `artifact-space.css` 固定检查器 `min-width: calc(360px * var(--ui-scale))`，列表行标题、徽标、时间与按钮全部同排不换行，标题承担全部压缩 | 在 `artifact-space.css` 为列表容器启用 `container-type: inline-size`，在窄容器（`<= 440px`）下让标题独占首行、徽标与时间优雅折行到次行，并适度放宽检查器 `min-width` 下限（`min(52%, calc(320px * var(--ui-scale)))`），确保窄屏 110% 完整可读 | `packages/overlay/src/styles/surfaces/artifact-space.css` |
| AD-08 | P3 | 1 行交互表格英文显示 `"1 of 1 rows"`（截图 `125`） | `TableArtifact.tsx:190` 固定使用复数键 `artifact.table.rows` | 新增 `artifact.table.rows_one`（英文 `"{{visible}} of {{total}} row"`），`total === 1` 时切换单数键 | `packages/overlay/src/components/interactive-artifact/TableArtifact.tsx`、`packages/overlay/src/i18n/{en-US,zh-CN}.json` |
| AD-09 | P3 | 仅含 1 个子任务的 Mission 英文看板与列表均显示 `"1 / 1 tasks idle"`（截图 `210/216`） | `mission-card.tsx:78` 固定使用复数键 `mission_board.task_progress` | 新增 `mission_board.task_progress_one`（英文 `"{{inactive}} / {{total}} task idle"`），`total === 1` 时同步用于可见文案与 `<progress aria-label>` | `packages/overlay/src/components/mission-card.tsx`、`packages/overlay/src/i18n/{en-US,zh-CN}.json` |

---

## 三、并行隔离台账（不修改并行任务未提交脏文件）

| 编号 | 受影响脏文件 | 说明与后续接续条件 |
|---|---|---|
| AC-07（剩余 1/4 路由） | `packages/opencorvus/src/server/routes/project.ts` | `POST /project/worktree/remove` 补充 `412: WorktreeNotGitResponse`；该文件干净后补齐并同步 OpenAPI |
| AC-10 | `packages/opencorvus/src/server/openapi.ts` | 按 `projectRouteContextKind` 为 runtime 路由补充 `ConfigCandidateValidationError` / `ProviderModelNotFoundError` 400 联合体；该文件干净后补齐 |

---

## 四、验收计划与交付指标

1. **后端正向契约测试**：新增 `packages/opencorvus/test/harness-slices-ac-ad-astra-remediation.test.ts`，覆盖 `AC-01`（命令文件删改自动失效与破损项目 `POST /instance/dispose`）、`AC-02`（无效 agent 返回 400 `CommandArgumentsError`）、`AC-03`（无可用选项封闭问题拒绝发布 + 合法自由文本放行）、`AC-04`（多选重复选项拒绝 + 合法多选保序）、`AC-05`（不平衡括号拒绝 + 平衡括号放行）、`AC-06`（缺失受管 worktree 不阻塞健康项目全局配置写入并保留注册）、`AC-07`（`/experimental/worktree*` OpenAPI 412 声明）、`AC-08`（缺失与可用自定义 formatter 探针）、`AC-09`（`share` 历史兼容描述）、`AC-11`（空白 todo 拒绝 + 非空写入 + `[]` 清空）、`AD-06`（非 Git 任务错误文案原因前置且不暴露内部端点）。
2. **前端纯逻辑正向测试**：新增 `packages/overlay/test/slices-ac-ad-coherence.test.ts`，覆盖斜杠命令查询/过滤/插入/解析/错误格式化（`AD-01/AD-02`）、待定默认标题本地化与用户自定义标题保留（`AD-03`）、提供商 HTTP 错误本地化（`AD-04`）、`WorktreeNotGitError` 失败呈现（`AD-06`）。
3. **静态与构建门禁**：`packages/opencorvus` `typecheck`、`packages/overlay` `check:i18n` / `check:css-tokens` / `typecheck` / `build`、仓库 `check:module-topology` / `check:package-topology` / `check:architecture-index`。
4. **真实可见桌面 Chrome 视觉与交互复验**（隔离端口 `17966`/`17967`，Node.js Playwright `headless: false`，逐张 `read_file` 人工复核）：
   - `zh-CN` Light（`1440×900` & `1280×800`）：`/` 弹出斜杠命令菜单、键盘 `↑↓` + `Tab` 补全、提交 `/deploy-check staging` 真实触发 `POST /session/:id/command` 并由模型收到展开模板 `RUN-DEPLOY for staging`、提交 `/nonexistent` 与 `/echo-only` 展示本地化内联错误且保留草稿、Work/Code 新建草稿标题为中文「通用/编程」、模型 400 错误中文化包装且仅存在 1 个 `(!)` 图标、非 Git Mission 失败显示中文原因且无 `POST /project/current/init-git`。
   - `en-US` Dark（`1024×760` @ `110%` & `100%`）：Artifact Space 打开检查器后列表行标题完整可读（不再压缩为 `"Q."`）、1 行表格显示 `"1 of 1 row"`、单子任务 Mission 看板与列表均显示 `"1 / 1 task idle"`、英文斜杠菜单与命令执行正常。
   - 0 未捕获页面异常、0 残留进程、0 监听端口残留。

## 五、交付验证台账

### 1. 精确提交记录
- 后端根因修复与正向契约测试：`7dbedb4c1`（18 个文件，+547/-19；覆盖 `AC-01`、`AC-02`、`AC-03`、`AC-04`、`AC-05`、`AC-06`、`AC-07` 中 3/4 路由、`AC-08`、`AC-09`、`AC-11` 及 `AD-06` 后端错误契约，同步加固 `server/task-create-preflight.ts` 与 `config/schema.ts`）。
- 前端 UI 根因修复与纯逻辑正向契约测试：`9acd8e474`（22 个文件，+1405/-52；覆盖解锁项 `T-01`/`P-05` 即 `AD-01`+`AD-02` 自定义斜杠命令菜单/补全/分发/错误处理、`AD-03`、`AD-04`、`AD-05`、`AD-06` 前端、`AD-07`、`AD-08`、`AD-09`；共享 `i18n/{en-US,zh-CN}.json` 采用精确 hunk 暂存保留并行任务改动）。
- 方案与交付台账文档：随本提交落盘（`specs/README.md`、`specs/records/2026-12/README.md`、`specs/records/2026-12/2026-12-27-harness-slices-ac-ad-astra-audit-and-optimization.md`）。

### 2. 正向测试与静态构建门禁
- `bun test --cwd packages/opencorvus test/harness-slices-ac-ad-astra-remediation.test.ts`：**6/6 PASS**（48 expect）。
- `bun test --cwd packages/opencorvus test/config-global-project-validation.test.ts`：**4/4 PASS**。
- `bun test --cwd packages/opencorvus test/wave36-platform-infrastructure.test.ts`：**13/13 PASS**。
- `bun test --cwd packages/overlay test/slices-ac-ad-coherence.test.ts`：**4/4 PASS**（34 expect）。
- `bun run --cwd packages/opencorvus typecheck`：退出码 0（0 错误）。
- `bun run --cwd packages/overlay check:i18n`：`check:i18n ok (2 locales, 5907 top-level keys)`。
- `bun run --cwd packages/overlay check:css-tokens`：`CSS token entry graphs valid: 14960 references across 2 documents`。
- `bun run --cwd packages/overlay typecheck` & `build`：`tsc --noEmit` 0 错误，`vite build` 成功产出 `dist-vite` 并通过 `check-renderer-public-surface.ts`。
- 全仓拓扑与架构门禁：`check:module-topology`（2055 模块、0 循环）、`check:package-topology`（10 包无循环）、`check:architecture-index`（21 篇文档 / 99 链接）全部通过。

### 3. 可见桌面 Chrome 实机视觉复验（端口 `17966`/`17967`，Node.js Playwright `headless: false`，0 未捕获异常，0 残留端口监听）
全部 10 张复验截图均已由主 agent 通过 `read_file` 逐张人工视觉核验通过：
1. `01-zh-ad03-localized-draft-titles.png`（`zh-CN` Light `1280×800`）：新建待定草稿会话在侧边栏与顶栏显示中文「编程」「通用」，无英文 `"Chat"` / `"Work"` 闪现（`AD-03`）。
2. `02-zh-ad02-slash-menu.png`（`zh-CN` Light `1280×800`）：输入 `/dep` 弹出「斜杠命令」悬浮菜单，显示 `/deploy-check $ARGUMENTS`、描述与「命令」徽标，`Tab` 补全为 `/deploy-check ` 且焦点保留在输入框（`AD-02`）。
3. `03-zh-ad01-command-expanded.png`（`zh-CN` Light `1280×800`）：提交 `/deploy-check staging` 真实触发 `POST /session/:id/command`，模拟流式模型收到展开模板 `RUN-DEPLOY for staging` 并返回对应回复（`AD-01`）。
4. `04-zh-ad01-error-notfound.png`（`zh-CN` Light `1280×800`）：提交 `/nonexistent` 展示内联中文错误「命令未能执行 · 当前项目中未找到命令 /nonexistent」并完整保留草稿（`AD-01`）。
5. `05-zh-ad01-error-empty-expansion.png`（`zh-CN` Light `1280×800`）：提交 `/echo-only` 展示内联中文错误「命令 /echo-only 展开后内容为空」并完整保留草稿（`AD-01`）。
6. `06-zh-ad04-ad05-provider-error.png`（`zh-CN` Light `1440×900`）：模型 400 错误显示「模型提供商 ad-local 返回 HTTP 400：Audit provider rejected this request.」（保留提供商原始原因），且顶行孤立重复红色 `(!)` 图标已彻底消除，仅保留失败卡片内 1 个复制错误图标（`AD-04`、`AD-05`）。
7. `07-zh-ad06-nongit-mission-failure.png`（`zh-CN` Light `1440×900`）：非 Git 目录创建任务失败在折叠行与展开体均显示中文「需要 Git 仓库」与可操作中文指引，零原始端点 `POST /project/current/init-git` 暴露（`AD-06`）。
8. `08-en-ad07-ad08-space-inspector-1024-110.png`（`en-US` Dark `1024×760` @ `110%` 舒适缩放）：产物空间 List 视图打开检查器后，选中行宽 316 px，标题 `Quarterly totals` 占满 183 px（`scrollWidth === 183 px`，彻底解决原 14 px `"Q."` 挤压）；右侧 1 行表格工具栏显示单数 `1 of 1 row`（`AD-07`、`AD-08`）。
9. `09-en-ad09-mission-board-singular.png`（`en-US` Dark `1024×760` @ `110%`）：Missions 看板视图 Review 列显示单数 `1 / 1 task idle` 且 `<progress aria-label>` 同步一致（`AD-09`）。
10. `10-en-ad09-mission-list-singular.png`（`en-US` Dark `1024×760` @ `110%`）：Missions 列表视图 Review 组同步显示单数 `1 / 1 task idle`（`AD-09`）。
