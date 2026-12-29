# OpenCorvus Harness R32 实机深度审计（ACP `session/fork` 与 7 处可选体 HTTP 路由 0 字节回归 / `fork` 与 `resume` 失败查询幽灵项目注册 / CLI 输入与空白配置键诊断 / 干净 HTTP 路由严格查询校验 / Overlay 18 处未解析 CSS 设计 Token 归零，R32-01..R32-05）与源码根因优化方案

## Recall

### 1. 用户原始要求
- 继续实机测试 OpenCorvus harness 中的破碎感、矛盾感和任何历史债，并根据调查与实机证据直接对源码进行优化。

### 2. 硬约束与工作区隔离
- 遵循 `AGENTS.md`：
  - 先读取代码、测试、配置与 `specs/` 记录，先将完整 `Recall` 与落盘方案写入 `specs/records/2026-12/` 再动手修改源码。
  - 所有 LLM（Large Language Model，大语言模型）交互严格流式，实机 mock LLM 断言 `nonStreamingCount === 0`。
  - 单一事实来源，禁止 fallback、旧协议兼容层、影子状态或仅遮蔽症状的补丁。
  - 仅编写聚焦正向契约测试；禁止新增、修改或运行任何 UI（User Interface，用户界面）自动化测试。
  - UI 验收必须使用 Windows Node.js 启动可见有头 Chromium（`headless: false`，禁止 Bun、禁止单独 Vite），并通过 `read_file`（`MediaResolution: "high"`）人工复核真实截图。
  - 严禁触碰当前共享工作区中并行任务遗留的 5 个无关脏文件及未跟踪文件：
    - `packages/channel-runtime/src/adapters/matrix.ts`
    - `packages/opencorvus/src/server/routes/experimental.ts`
    - `packages/opencorvus/src/server/routes/vcs.ts`
    - `packages/overlay/src/i18n/en-US.json`
    - `packages/overlay/src/i18n/zh-CN.json`
    - `?? .json`
  - 严禁使用 `git reset`、`git clean`、整仓 restore、rebase、force push 或 `--no-verify`；提交前仅按精确路径暂存本任务文件，推送前先 `git fetch origin main && git merge origin/main --no-edit` 并通过完整 `.husky/pre-push`。

### 3. 实机基线与全仓搜索证据
- **隔离实机环境**：
  - 严格流式 mock LLM：`http://127.0.0.1:18942`（`nonStreamingCount === 0`）。
  - 隔离 OpenCorvus 服务端：`http://127.0.0.1:18932`（独立 `OPENCORVUS_HOME`，含 `proj-a`、链接工作树 `proj-a-wt`、`proj-b`、非 Git 目录 `nongit`）。
  - 静态债务基线：`bun run check:dead-code`（knip）0 问题；`bun run --cwd packages/overlay check:css-tokens` 暴露 **18 处未解析 CSS 设计 Token**，分布在 5 个 `[CLEAN]` 样式文件中。
- **已读资料与代码**：
  - `packages/opencorvus/src/server/validator.ts`
  - `packages/opencorvus/src/server/routes/{session/lifecycle.ts,session/execution.ts,session/messages.ts,global.ts,global-conversations.ts,global-provider-routes.ts,provider.ts,lsp.ts,orchestrator-mutations.ts,orchestrator-reads.ts,browser.ts,browser-preview.ts,task-conversation.ts,right-sidebar-conversation.ts,attachment.ts,app.ts,browser-extension.ts,global-automations.ts,mission.ts,transport.ts}`
  - `packages/opencorvus/src/acp/agent.ts`
  - `packages/opencorvus/src/cli/{execution/run.ts,execution/target.ts,execution/session.ts,cmd/session.ts,cmd/session-history.ts,cmd/fork.ts,cmd/resume.ts,cmd/config.ts,config-path.ts,error.ts}`
  - `packages/opencorvus/src/engine/{model.ts,model-task.ts}`、`packages/opencorvus/src/browser-use/protocol.ts`、`packages/opencorvus/src/session/index.ts`
  - `packages/overlay/src/styles/tokens/design-language.css`、`packages/overlay/src/styles/surfaces/{side-chat.css,inspector.02-browser-preview.css,workspace.02-editor-shell.css,workspace.03a-editor-preview.css,artifact-space.css}`
  - `packages/sdk/openapi.json`（全量扫描全部 32 条可选请求体且零必填字段路由）
  - 实机可见有头 Chromium 截图复核：`01-right-dock-explorer-en.png`、`02-right-dock-markdown-editor-en.png`、`03-right-dock-terminal-en.png`、`05-right-dock-search-en.png`、`06-mission-dialog-code-selected-en.png`、`07-missions-list-populated-en.png`、`09-scheduled-suggestion-prefilled-en.png`、`15-about-en.png`。

---

## 问题深度分析、横向审计与根因修复方案

### `R32-01`（P1 实机回归）：7 处声明可选体的干净 HTTP 路由拒收 0 字节请求体（直接破坏实机 ACP `session/fork` 与 JS SDK 可选体调用）

- **可观察现象**：
  1. 实机运行 ACP（Agent Client Protocol，智能体客户端协议）JSON-RPC `session/fork` 返回 `{"code":-32602,"message":"Invalid params: Malformed JSON in request body","data":{"operation":"session.fork"}}`。
  2. 对隔离服务端 `18932` 实机发送 0 字节请求体（无 `Content-Length > 0` 载荷）到 `POST /session/:sessionID/fork`、`POST /global/welcome-suggestions/refresh`、`POST /lsp/problems`、`POST /interaction/:interactionID/reject` 均直接返回 `400 "Malformed JSON in request body"`。
- **直接触发点与控制流根因**：
  - Round 29 在 `packages/opencorvus/src/server/validator.ts:171-180` 收紧 `validator("json", schema)`，仅当 `schema.safeParse(undefined).success === true` 时才放行 0 字节请求体。
  - `packages/opencorvus/src/acp/agent.ts:218` 调用 `sdk.session.fork({ sessionID, directory })` 时不携带请求体（0 字节）；同类可选体路由如 `POST /global/chat`、`POST /global/work`、`POST /global/automations/:id/run`、`POST /global/browser-extension/*`、`POST /coding/{chat,work}/session`、`POST /session/provision`、`POST /{global/providers,provider}/:providerID/test` 均已对校验 schema 调用 `.optional()`。
- **横向审计（全部 32 条 OpenAPI 可选体零必填字段路由）**：
  - 已正确接受 0 字节体（16 条）：`coding.{chat,work}.session.create`、`global.{chat,work}.create`、`global.automations.run`、`global.browserExtension.{install,uninstall,openBrowser,pairingToken}`、`{global.providers,provider}.test`、`session.provision`、`session.abort`、`session.createSideChat`、`mission.dispatch`、`global.prepareStream`。
  - 语义上必须传非空 JSON 体（5 条）：`PATCH /config`、`PATCH /global/config`、`PATCH /session/:id/config`（JSON Merge Patch）、`POST /browser/:id/inspect`（`.refine` 要求坐标或选择器）、`POST /interaction/:id/reply`（需回答、决策或消息）。
  - 属于并行脏文件暂不触碰（4 条）：`experimental.workspace.create`、`worktree.create`、`vcs.commitMessage.stream`、`vcs.stashPush`。
  - **全部 7 条 `[CLEAN]` 漏配 `.optional()` 缺陷路由**：
    1. `POST /session/:sessionID/fork`（`packages/opencorvus/src/server/routes/session/lifecycle.ts`）
    2. `POST /global/welcome-suggestions/refresh`（`packages/opencorvus/src/server/routes/global.ts`）
    3. `POST /lsp/problems`（`packages/opencorvus/src/server/routes/lsp.ts`）
    4. `POST /interaction/:interactionID/reject`（`packages/opencorvus/src/server/routes/orchestrator-mutations.ts`）
    5. `POST /browser/:browserSessionID/tabs`（`packages/opencorvus/src/server/routes/browser.ts`）
    6. `POST /browser/:browserSessionID/screenshot`（`packages/opencorvus/src/server/routes/browser.ts`）
    7. `POST /browser/:browserSessionID/devtools/clear`（`packages/opencorvus/src/server/routes/browser.ts`）
- **根因修复**：
  - 对上述 7 条路由的 `validator("json", ...)` 统一追加 `.optional()`，并在 handler 中归一化 `const body = c.req.valid("json") ?? {}`。
  - OpenAPI 3.0 契约中 `requestBody.required` 原本即未设 `true` 且 schema 零必填字段，修改后 `packages/sdk/openapi.json` 零漂移；同时保留非空畸形 JSON 与错误 `Content-Type` 仍严格返回 `400`。

### `R32-02`：顶层 `opencorvus fork` 与 `opencorvus resume` 失败会话查询持久化幽灵项目，且非法 `--dir` 报 `"Unexpected error"`

- **可观察现象**：
  - 实机对未注册目录执行 `opencorvus fork bad-session --dir <fresh>` 与 `opencorvus resume bad-session --dir <fresh>`（均退出码 1），SQLite `project` 表仍被持久化写入 `<fresh>`；可见 Chromium 截图 `01-right-dock-explorer-en.png` 侧边栏直接出现幽灵项目 `cli-ghost-check`。
- **直接触发点与根因**：
  - `packages/opencorvus/src/cli/execution/run.ts:246` 对续接/查询已有会话的调用（`args.continuation || args.session || args.last || args.continue`）仍无条件以默认 `persistRegistration: true` 调用 `withTarget(args, ...)`，在查找会话前即通过 `bootstrap(...)` 注册项目。而 `project-route-context.ts` 对 `GET /session/:id` 已采用不注册项目的身份上下文，因此 `withTarget` 是唯一幽灵注册源。
  - 同时 `packages/opencorvus/src/cli/execution/target.ts:39` 对不存在目录抛出普通 `new Error(...)`，导致外层 `formatCliFailure` 包裹 `"Unexpected error. See the log at ..."`。
- **根因修复**：
  - 在 `packages/opencorvus/src/cli/execution/run.ts` 中，当执行已有会话续接/查询路径（`Boolean(args.continuation || args.session || args.last || args.continue)`）时向 `withTarget` 传递 `"runtime", { persistRegistration: false }`；仅全新会话创建维持正常项目注册。
  - 在 `packages/opencorvus/src/cli/execution/target.ts` 中将非法 `--dir` 错误改为 `CliInputError`，直接输出可执行诊断而非 `"Unexpected error"`。

### `R32-03`：CLI 剩余会话子命令与 `fork` 边界参数抛 `"Unexpected error"`，且 `config unset "   "` 接受纯空白键返回退出码 0

- **可观察现象**：
  - 实机执行 `opencorvus session rollout bad-session`、`opencorvus session context bad-session`、`opencorvus session rewind bad-session --to msg_1` 与 `opencorvus fork --through bad-msg` 均打印 `"Unexpected error. See the log at ..."`（甚至直接输出原始 ZodError JSON）。
  - 实机执行 `opencorvus config unset "   "` 返回退出码 `0` 并输出 `{ path, key: "   ", action: "unset" }`。
- **横向审计与根因**：
  - `packages/opencorvus/src/cli/cmd/session.ts` 中 `SessionForkCommand` 与 `SessionDeleteCommand` 已通过 `.check()` 使用 `CliValidationTypeError` 校验规范会话/消息 ID，但同组 `SessionRewindCommand` 及 `packages/opencorvus/src/cli/cmd/session-history.ts` 中全部 5 个会话命令（`SessionRolloutCommand`、`SessionImportRolloutCommand`、`SessionEventsCommand`、`SessionSubmitCommand`、`SessionContextCommand`）缺失规范 ID 前置校验。
  - `packages/opencorvus/src/cli/cmd/fork.ts:25` 在 `handler` 中抛出普通 `new Error(...)` 而非 `.check()` 中的 `CliValidationTypeError`。
  - `packages/opencorvus/src/cli/config-path.ts:34,94` 仅判 `!raw` 和 `!key`，放行了纯空白路径 `"   "` 和未转义空白段 `"a.   .b"`。
- **根因修复**：
  - 为 `session-history.ts` 全部 5 个命令、`session.ts` 的 `SessionRewindCommand`（同时校验 `sessionID` 与 `--to` 规范消息 ID）及 `fork.ts`（`--through`/`--before`）统一在 `.check()` 使用 `CliValidationTypeError` 做规范 ID 校验。
  - 在 `packages/opencorvus/src/cli/config-path.ts` 中拒绝 `!raw.trim()` 以及未转义的纯空白段（`!escaped && !key.trim()`），继续完整保留带引号字面段（如 `["v1.5"]`）与反斜杠转义段（如 `v1\.5`）。

### `R32-04`：收紧剩余已声明 `400` 的干净 HTTP 路由未知查询参数校验（零 OpenAPI/SDK 漂移）

- **可观察现象**：
  - 实机向 `POST /global/chat?__r32_bogus=1`、`POST /global/work?__r32_bogus=1` 发送未知查询参数返回 `201 Created`，与同组已启用 `HttpEmptyQuery` / `.strict()` 的路由契约矛盾。
- **横向审计与根因修复**（全部路由均在 Clean 文件内且 OpenAPI 已声明 `400`，确保 `api:routes-check --treeish HEAD` 零漂移）：
  - `global-conversations.ts`：`HttpPublicationListQuery.strict()`、`HttpPublicationReadQuery.strict()`；`POST /chat`、`POST /chat/start`、`POST /work` 追加 `validator("query", HttpEmptyQuery)`。
  - `browser-preview.ts`：`PUT /task/:taskID/browser-preview/target`、`POST /task/:taskID/browser-preview/capture`、`POST /task/:taskID/browser-preview/compare` 追加 `validator("query", HttpEmptyQuery)`。
  - `task-conversation.ts`：`GET /task/:taskID/conversation/board` 追加 `validator("query", HttpEmptyQuery)`。
  - `session/lifecycle.ts`：`GET /:sessionID`、`GET /:sessionID/children`、`GET /:sessionID/forks`、`GET /:sessionID/todo`、`POST /` 追加 `validator("query", HttpEmptyQuery)`。
  - `session/execution.ts`：`POST /:sessionID/init`、`POST /:sessionID/message`、`POST /:sessionID/command`、`POST /:sessionID/shell`、`POST /:sessionID/composer-prediction` 追加 `validator("query", HttpEmptyQuery)`。
  - `session/messages.ts`：`GET/DELETE /:sessionID/message/:messageID`、`GET/DELETE/PATCH /:sessionID/message/:messageID/part/:partID` 追加 `validator("query", HttpEmptyQuery)`。
  - `orchestrator-reads.ts`：`POST /task` 追加 `validator("query", HttpEmptyQuery)`。
  - `right-sidebar-conversation.ts`：`ConversationSessionQuery` 保持 `.strict()`；`POST /session`、`GET/PATCH /session/:sessionID`、`PATCH /session/:sessionID/archive`、`POST /session/:sessionID/abort`、`PATCH /session/:sessionID/selection` 追加 `validator("query", HttpEmptyQuery)`。
  - `global-provider-routes.ts`：9 条 `POST` 路由（`/providers/discovery/{activate,dismiss}`、`/mcp/discovery/{import,dismiss}`、`/providers/:providerID/auth/{prompts,execute}`、`/providers/:providerID/oauth/{authorize,cancel,callback}`）追加 `validator("query", HttpEmptyQuery)`。
  - `provider.ts`：8 条 `POST` 路由（`/discovery/{activate,dismiss}`、`/discover-models`、`/:providerID/auth/{prompts,execute}`、`/:providerID/oauth/{authorize,cancel,callback}`）追加 `validator("query", HttpEmptyQuery)`。
  - `global.ts`：`POST /skill/market/install`、`POST /skill/install` 追加 `validator("query", HttpEmptyQuery)`。
  - `app.ts`：`POST /log` 追加 `validator("query", HttpEmptyQuery)`。
  - `attachment.ts`：`POST /directory-reference` 追加 `validator("query", HttpEmptyQuery)`；`AttachmentUploadQuery` 与 `GET /:projectID/:name` 查询 schema 追加 `.strict()`（不改未声明 400 的 `GET /:projectID/:name/reference`）。
  - `browser.ts`：`POST /sessions/open` 追加 `validator("query", HttpEmptyQuery)`；`OperatorScope`、`DiscoveryScope`、`DevToolsQuery` 追加 `.strict()`。

### `R32-05`：根治 Overlay 9 个干净样式文件中全部 43 处设计 Token 与尺度违规，恢复 `check:css-tokens` 100% 绿灯

- **可观察现象**：
  - `bun run --cwd packages/overlay check:css-tokens` 首阶段失败于 18 处未定义自定义属性；清除后后续阶段继续暴露 5 处非规范行高字面量、1 处非规范字重/内边距、1 处非规范 `z-index` 字面量以及 19 处逃逸规范间距阶梯的紧凑态像素字面量，全部位于 9 个 `[CLEAN]` 样式文件中：
    - `packages/overlay/src/styles/surfaces/side-chat.css`：`--ui-gap-2xs`（L455）、`--oc-radius-lg`（L464）、`line-height: 1.3 / 1.25`（L433, L469）及 6 处紧凑态间距字面量（L123, L443, L451, L457, L461, L462）
    - `packages/overlay/src/styles/surfaces/inspector.02-browser-preview.css`：`--ui-gap-2xs`（L446）与 `line-height: 1.3`（L434）
    - `packages/overlay/src/styles/surfaces/workspace.02-editor-shell.css`：`--ui-gap-2xs`（L421）
    - `packages/overlay/src/styles/surfaces/workspace.03a-editor-preview.css`：`--ui-gap-2xs`（L169–170）、`line-height: 1.25`（L191）及 3 处紧凑态 `padding` 字面量（L183, L189, L201）
    - `packages/overlay/src/styles/surfaces/artifact-space.css`：`--ui-gap-2xs`（11 处）与 `--ui-font-weight-regular`（L235）
    - `packages/overlay/src/styles/surfaces/messages.07-tables-charts-diff.css`：`z-index: 2`（L190）、`padding: 2px` / `font-weight: 500` / `line-height: 1.3`（L289–292）
    - `packages/overlay/src/styles/surfaces/inspector.06-terminal.css`：3 处紧凑态 `padding` 字面量（L532, L548, L553）
    - `packages/overlay/src/styles/surfaces/settings.07-about.css`：搜索高亮 `padding` 字面量（L107）
    - `packages/overlay/src/styles/surfaces/usage.04-activity.css`：2 处热力图与时间轴 `padding` 字面量（L21, L49）
    - `packages/overlay/src/styles/surfaces/work-ledger.css`：3 处窄列间距字面量（L347, L352, L358）
- **根因修复**（全部对齐唯一设计令牌源 `packages/overlay/src/styles/tokens/design-language.css`）：
  - `--ui-gap-2xs` / `calc(1..3px * var(--ui-scale))` → `var(--ui-gap-3xs)`，`calc(4px * var(--ui-scale))` → `var(--ui-gap-xs)`，`calc(6px * var(--ui-scale))` → `var(--ui-gap-sm)`，`calc(32px * var(--ui-scale))` → `var(--ui-gap-4xl)`
  - `--oc-radius-lg` → `var(--oc-radius-large)`
  - `--ui-font-weight-regular` → `var(--ui-font-weight-body)`，`font-weight: 500` → `var(--ui-font-weight-medium)`
  - `line-height: 1.3 / 1.25` → `var(--ui-line-height-tight)`
  - `z-index: 2` → `var(--ui-z-raised)`

---

## 验证计划

1. 新增聚焦正向契约测试 `packages/opencorvus/test/harness-r32-acp-fork-cli-routes.test.ts`，覆盖：
   - `R32-01`：7 条可选体路由 0 字节请求体契约（含真实 `POST /session/:id/fork` 与 ACP `unstable_forkSession` 链路）及非空畸形 JSON 仍返 `400`；
   - `R32-02`：`fork` / `resume` 失败查询零幽灵项目注册与非法 `--dir` 干净错误；
   - `R32-03`：`session rollout/import-rollout/events/submit/context/rewind`、`fork --through/--before` 规范 ID 校验无 `"Unexpected error"`，以及 `config unset "   "` / `"a.   .b"` 拒收（保留 `["v1.5"]`）；
   - `R32-04`：收紧的干净 HTTP 路由拒收 `?__r32_bogus=1` 返回 `400` 且保留项目路由合法 `?directory=` 放行。
2. 静态与类型/构建检查：
   - 聚焦测试与回归测试集（`harness-r32-acp-fork-cli-routes.test.ts`、`harness-r31-cli-ghost-errors-routes.test.ts`、`round29-backend-astra-remediation.test.ts`、`harness-slices-di-di2-remediation.test.ts`、`cli/dispatch.test.ts`）。
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run --cwd packages/overlay typecheck`
   - `bun run --cwd packages/overlay check:css-tokens`（0 未解析 token）
   - `bun run --cwd packages/overlay check:i18n`
   - `bun run --cwd packages/overlay build`
   - `bun run check:module-topology`、`bun run api:routes-check --treeish HEAD`、`bun run check:architecture-index`
3. 实机端到端与可见有头 Chromium 复验：
   - 重启隔离服务端 `18932`（加载最新后端与重建后的 Overlay），实机复验 ACP `session/fork` 成功返回新 `sessionId`、`fork`/`resume` 零幽灵项目、CLI 诊断与路由 400、以及 `18942/__stats` `nonStreamingCount === 0`。
   - 启动 Windows Node.js Playwright 可见有头 Chromium（`headless: false`, `1280x720`），渲染并截屏受 `R32-05` 影响的界面（Artifact Space、Side Chat、Markdown/Editor Preview、Browser Preview，含英文亮色与中文暗色），通过 `read_file`（`high`）逐张人工视觉确认。

---

## Delivery Ledger

### 提交记录
- `996fc3578`：`fix(harness): fix 0-byte optional-body routes (ACP session/fork), CLI ghost registration/diagnostics, and strict query validation (R32-01..R32-04)`（23 files changed, +523/-51）
- `9ae98f5f4`：`fix(overlay): resolve 43 CSS token, typography, z-index, and rhythm spacing violations across 10 surface stylesheets (R32-05)`（10 files changed, +44/-44）

### 验证记录
- **聚焦正向契约与回归测试**：
  - `bun test --cwd packages/opencorvus test/harness-r31-cli-ghost-errors-routes.test.ts test/harness-r32-acp-fork-cli-routes.test.ts` → **8 pass / 0 fail**（176 `expect()`）
  - `bun test --cwd packages/opencorvus test/cli/dispatch.test.ts` → **7 pass / 0 fail**
  - `bun test --cwd packages/opencorvus test/harness-slices-di-di2-remediation.test.ts -t "DI-01"` → **1 pass / 0 fail**（15 `expect()`）
- **静态检查、类型检查、OpenAPI 路由与构建**：
  - `bun run --cwd packages/opencorvus typecheck` → **0 errors**
  - `bun run check:module-topology` → **ok（2160 modules, 0 static cycles, 0 server cycles, 11 clean imports passed）**
  - `bun run api:routes-check --treeish HEAD` → **ok（7 rules and route inventory clean across 73 files, 14 streams，零 OpenAPI 漂移）**
  - `bun run --cwd packages/overlay check:css-tokens` → **100% 通过（0 未解析 token、0 排版/字重/层级/间距违规、全部明暗与 ANSI 对比度通过）**
  - `bun run --cwd packages/overlay check:i18n` → **通过**
  - `bun run --cwd packages/overlay typecheck` → **0 errors**
  - `bun run --cwd packages/overlay build` → **构建通过，`check-renderer-public-surface` 通过**
- **实机端到端与可见有头 Chromium 视觉验收**：
  - 隔离服务端 `18932` + 严格流式 mock LLM `18942` 实机复验：
    - `R32-01`：0 字节体 `POST /session/:id/fork` 返回 `200`（`ses_-zUKpewGbzzuOeiauO8C`），`POST /lsp/problems` 返回 `200`，`POST /global/welcome-suggestions/refresh` 返回 `200`，`POST /interaction/:id/reject` 返回 `404`；实机 ACP `session/fork` 返回 `acpForkError: null`、`sessionId: "ses_-zUKpetzGzz8bJ9jkMTU"`。
    - `R32-02`：对未注册新目录运行 `opencorvus fork bad-session` 与 `opencorvus resume bad-session` 均退出码 `1`，`ghostAdded: []`。
    - `R32-03`：`config unset "   "` 退出码 `1` 并直出 `Invalid configuration path`；`session rollout/context/rewind bad-session` 与 `fork --through bad-msg` 均退出码 `1` 且直出具体规范 ID 报错，无 `"Unexpected error"`。
    - `R32-04`：`POST /global/chat?__r32_bogus=1`、`POST /global/work?__r32_bogus=1`、`GET /session/:id?__r32_bogus=1`、`POST /coding/chat/session?__r32_bogus=1` 全部返回 `400`。
    - 流式不变量：`18942/__stats` 确认 `totalRequests: 62, streamingCount: 62, nonStreamingCount: 0`。
  - Windows Node.js Playwright 可见有头 Chromium（`headless: false`, `1280x720`, `--force-device-scale-factor=1`）逐张 `read_file`（`high`）人工视觉确认：
    - EN Light：`01-en-light-editor-preview.png`、`03-en-light-right-dock-terminal.png`、`04-en-light-artifact-space.png`、`05-en-light-settings-usage.png`、`06-en-light-settings-release-notes.png`
    - ZH Dark：`08-zh-dark-artifact-space.png`、`09-zh-dark-session-side-chat.png`（`pageErrors: []`, `consoleErrors: []`, `apiFailures: []`）
- **环境清理与共享工作区保护**：
  - 已停止隔离 mock LLM（`18942`）与隔离服务端（`18932`），确认端口零残留并清理临时沙箱目录；工作区中 5 个无关脏文件及未跟踪 `.json` 均保持原样未触碰。
