# OpenCorvus Harness 深度实机审计（Catalog Read CLI Diagnostic / QuickNotes Identity Context / Stored Config Invalid 409 & Unified OpenAPI Conflict / PTY CreateFailedError 400 Schema / Attachment & Export Strict Query / Base64 & QuickNote Non-Blank OpenAPI Parity / DB Format Flag Conflict / Compaction Recovery Ordinary-Reply Boundary / HTTP SessionStart Instance Activity Lease / Hook-Modified Tool Effective Receipt / Daily Quota RetryInfo Short-Retry Guard / Clipped HTML Split Preview / Stable Filtered Requirement Code / Authoritative Context Meter Unattributed Prefix / Inline Model Discovery Feedback / Post-Delete Worktree Focus Restoration，Slices CW–CX + CW-2）源码优化与实机复验方案

> 日期：2026-12-29（实机审计覆盖 2026-12-29 01:49–02:23 UTC+8）
> 基线：`main`（审计启动基线 `6beebbc6c`，实施前当前 `HEAD = b6c3a5cd4`，OpenCorvus `0.3.15`，Windows 11 + PowerShell 7 + Bun `1.4.3` + Node.js `25.7.0` + Playwright `1.65.2` + 可见 Chromium）
> 审计方式：三路并行只读 Astra（`gpt-6.3-astra`，`xhigh`）实机深度审计（Slice CW 端口 `18741`–`18742`、Slice CW-2 端口 `18743`–`18744` 真实 Gemini LLM 87 次计费调用 + 5 次强杀 + 5 次崩溃冷重启、Slice CX 端口 `18745`–`18746` 可见 Chromium 388 张全视口截图，`pageerror = 0`）

---

## 一、Recall（原始需求、硬约束、已读资料与全仓搜索）

### 1.1 用户原始要求

> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 1.2 核心硬约束与验收门槛

- **单源事实与零后备**：每项能力保留唯一当前实现与单一事实来源；禁止 fallback（后备路径）、双源配置、旧协议兼容层、host 端流程门与合成消息。
- **共性横向审计**：对恢复、租约生命周期、错误分类与重试调度问题（CW-03/04、CW2-01、CW2-02、CW2-03、CW2-04、CX-02、CX-03）完成全仓横向审计，统一根治共享底层契约。
- **测试契约**：
  - 非 UI（User Interface，用户界面）改动配备聚焦的正向契约测试，禁止新增或保留以“不发生/不存在/不包含”为核心断言的负向测试。
  - UI 改动禁止新增、修改或运行任何 UI 自动化测试；仅允许纯 `.ts` 逻辑单测 + 真实构建服务（端口 `18747`）+ 可见 GUI（Graphical User Interface，图形用户界面）Chromium（`headless: false`、`deviceScaleFactor: 1`）+ 逐张高分辨率人工视觉复核。
- **工作区安全与隔离**：
  - 严格保留并发兄弟任务的全部未提交改动（实测确认本轮 18 项缺陷涉及的全部业务源码与当前 36 个兄弟脏文件 **0 碰撞**；OpenAPI/SDK/文档与规格索引通过洁净 `HEAD` 快照构建与精确差异合入）。
  - `AUTH_FILES=0`、无凭据落盘、禁止 `git reset`/`git clean`/`git rebase`/`--force`/`--no-verify`，全部改动通过完整 `.husky/pre-push` 并推送 `origin/main`。

### 1.3 已读实机报告、高分辨率截图与源码清单

- **Astra 只读实机报告**（`scratch/slices-cw-cx/`）：
  - `report-cw.md`：9 项确认缺陷（3 Medium / 6 Low；231 次有限 HTTP、2 条 SSE、112 次 CLI、5 次服务启动、4 次冷重启，`REPO_WRITES=0`、`AUTH_FILES=0`、`PORT_18741..18742_LISTENERS=0`）。
  - `report-cw2.md`：4 项确认缺陷（1 High / 3 Medium；87 次真实 Gemini 计费调用、934,612 tokens、\$0.1540、5 次强杀、5 次崩溃重启，`REPO_WRITES=0`、`AUTH_FILES=0`、`PORT_18743..18744_LISTENERS=0`）。
  - `report-cx.md`：5 项确认缺陷（3 P2 / 2 P3；388 张全视口 PNG 截图、`pageerror = 0`、`REPO_WRITES=0`、`AUTH_FILES=0`、`PORT_18745..18746_LISTENERS=0`）。
- **人工高分辨率复核的 Slice CX 关键缺陷截图**（`MediaResolution: "high"`，10 张）：
  - `154-split.png`、`155-split-blank.png`（CX-01 隐藏 HTML 预览撑出 526px 溢出致分屏源码编辑器整块滚空）
  - `147-req-original-quoted.png`、`146-req-quoted.png`（CX-02 需求筛选“未通过”后 `REQ-2` 引用编号从 `REQ 02` 漂移为 `REQ 01`）
  - `85-hud-limit.png`、`H-zh-light-110-1280.png`（CX-03 上下文仪表同时显示 `22% / ~27.5K` 已用与 `99.5% / ~127.4K` 空闲）
  - `119-hidden-discovery.png`、`120-revealed.png`（CX-04 模型发现失败提示被挤到视口底部 155px 之外）
  - `128-wt-key.png`、`130-wt-next.png`（CX-05 确认删除 worktree 后焦点掉落至 `BODY`，下次 Tab 跳至左上角折叠侧栏按钮）
- **已读核心源码与全仓横向搜索**：
  - 后端/CLI：`cli/cmd/{models,db}.ts`、`cli/run-error.ts`、`server/{project-route-context,error-handler,error}.ts`、`server/routes/{channel,pty,export,terminal,skill,config}.ts`、`channel/attachment.ts`、`util/base64.ts`、`quicknote/routes.ts`、`session/{message-history,reply-boundary,compaction-input,context-diagnostics,context-composition,index,tool-part-facts,message}.ts`、`project/instance-leases.ts`、`tool/{surface-registry,dispatcher,write}.ts`、`provider/error.ts`、`llm/{activity,activity-policy,activity-contract}.ts`。
  - 前端：`components/{WorkspaceHtmlPreview.tsx,RequirementsPanel.tsx,GoalGroup.tsx,FloatingStatusHud.tsx,FloatingStatusHud.format.ts,settings/providers/ProviderEditor.tsx,settings/providers/provider-connections.ts,project-runtime/worktree-removal.ts,project-runtime/runtime-operations.ts}`、`services/{right-dock-chat-bridge.ts,session-context.ts}`、`utils/{floating-status-telemetry.ts,floating-status-contracts.ts}`、`styles/surfaces/{workspace.02-editor-shell.css,workspace.03a-editor-preview.css,floating-status-hud.02-context-goal.css}`。
  - 全仓搜索：`\.summary\b`（横向查出 `message-history.ts:40,189` 与 `context-diagnostics.ts:359` 均未排除 `author === "compaction"`）、`NonCanonicalConfigFileError|ConfigJsonError|ConfigInvalidError`（全仓路由 409 契约对齐）、`quotaExhaustedSignal|parseRetryAfterMs|RetryInfo`（单源重试决策链路）、`filterByAcceptance`（确认 `GoalGroup` 已使用稳定标签，仅 `RequirementsPanel` 错用筛选后下标）。

---

## 二、确认缺陷总表（18/18 全部洁净 0 碰撞）

| 编号 | 级别 | 类别 | 问题摘要 | 主修复路径（均 0 碰撞） |
|---|---|---|---|---|
| **CW-01** | Medium | 破碎感 | `models.json` 损坏时 `oc models` 静默退出 0 且输出为空、`oc models openai` 误报 `Provider not found` | `packages/opencorvus/src/cli/cmd/models.ts` |
| **CW-02** | Medium | 破碎感 | 项目 `opencorvus.jsonc` 语法错字阻塞已保存 QuickNotes 读取（`GET /api/v1/notes` 与 `GET /api/v1/notes/:noteID` 返回 409） | `packages/opencorvus/src/server/project-route-context.ts` |
| **CW-03** | Medium | 矛盾感 | 持久配置文件含未知键抛出的 `ConfigInvalidError` 未录入 `NAMED_ERROR_STATUS`，导致读路由返回 HTTP 500 | `packages/opencorvus/src/server/error-handler.ts`、`server/error.ts` |
| **CW-04** | Low | 历史债 | 依赖配置读取的路由（`/config`、`/channel`、`/skill/issues`、`/terminal/profiles`、`POST /pty`、`/global/config`）在 OpenAPI 409 联合契约上各写一套且互相矛盾 | `packages/opencorvus/src/server/error.ts`、`server/routes/{config,channel,skill,terminal,pty,global}.ts` |
| **CW-05** | Low | 矛盾感 | `POST /pty` 启动失败返回 400 `PtyCreateFailedError`，但 OpenAPI 400 响应未声明该错误模式 | `packages/opencorvus/src/server/routes/pty.ts` |
| **CW-06** | Low | 矛盾感 | `POST /channel/attachment` 与 `GET /export/session/:sessionID` 静默忽略未声明查询参数（如 `?format=md`） | `packages/opencorvus/src/server/routes/{channel,export}.ts` |
| **CW-07** | Low | 矛盾感 | `POST /channel/attachment` 的 OpenAPI 输入模式缺失 `filename`/`mime` 非空白（`\S`）与 `data` 规范 Base64 语法约束 | `packages/opencorvus/src/util/base64.ts`、`channel/attachment.ts` |
| **CW-08** | Low | 矛盾感 | `GET /api/v1/notes?query=` 与 `GET /api/v1/notes/:noteID` 将非空白校验藏在 `superRefine`/`.trim()` 中，与 OpenAPI 参数模式矛盾 | `packages/opencorvus/src/quicknote/routes.ts` |
| **CW-09** | Low | 历史债 | `oc db` 接受互相矛盾的 `--format tsv --json` / `--no-json --format json` 并静默输出 JSON，且 `run-error.ts` 存在重复 OR 判定 | `packages/opencorvus/src/cli/cmd/db.ts`、`cli/run-error.ts` |
| **CW2-01** | High | 矛盾感 | 手动压缩崩溃后恢复生成替代摘要时，`message-history.ts` 按 `!row.info.summary` 选中被中断的 `author="compaction"` 记录作为回复边界，导致旧的已答复分叉输入再次被计费重跑 | `packages/opencorvus/src/session/{reply-boundary,message-history,context-diagnostics}.ts` |
| **CW2-02** | Medium | 破碎感 | HTTP `POST /session` 与 `POST /session/:id/fork` 通过 `Database.effect` 异步 `void dispatchLifecycleHook` 派发 `SessionStart` 未注册实例活动租约，请求结束关闭租约后异步读取抛出租约异常并被静默吞掉 | `packages/opencorvus/src/project/instance-leases.ts`、`session/index.ts` |
| **CW2-03** | Medium | 矛盾感 | `PreToolUse` 钩子通过 `updatedInput` 改写文件写入内容后，落盘与模型重放仍将原始参数配对 `"Wrote file successfully."`，诱导模型误以为写入了原内容 | `packages/opencorvus/src/tool/{surface-registry,dispatcher}.ts`、`session/message.ts` |
| **CW2-04** | Medium | 历史债 | Google 日配额耗尽（429、`PerDay` 违规、`RetryInfo` 50,354 秒、无 `Retry-After` 头）被误判为瞬时限流并按 5 秒抖动循环重试 | `packages/opencorvus/src/provider/error.ts`、`llm/{activity,activity-policy,activity-contract}.ts` |
| **CX-01** | P2 | 破碎感 | 隐藏且 `inert` 的 HTML 预览 iframe 保留旧 526px 高度并突破无裁剪的 `.file-editor-body`，分屏滚动编辑器底部状态条时将整个源码编辑器滚成空白 | `packages/overlay/src/styles/surfaces/workspace.02-editor-shell.css`、`workspace.03a-editor-preview.css`、`components/WorkspaceHtmlPreview.tsx` |
| **CX-02** | P2 | 矛盾感 | 任务需求面板筛选“未通过/已通过”后按筛选数组下标生成 `REQ 01` 并传入聊天引用，导致同一 `REQ-2` 在“全部”为 `REQ 02`、“未通过”漂移为 `REQ 01` | `packages/overlay/src/components/RequirementsPanel.tsx`、`services/right-dock-chat-bridge.ts` |
| **CX-03** | P2 | 矛盾感 | 悬浮上下文仪表忽略服务端返回的 `unattributed_prefix` 分类且用非完整分类和反算剩余空间，同屏出现 `22% 已用` 与 `99.5% 空闲` 矛盾 | `packages/overlay/src/services/session-context.ts`、`utils/floating-status-telemetry.ts`、`components/FloatingStatusHud.format.ts`、`styles/surfaces/floating-status-hud.02-context-goal.css` |
| **CX-04** | P3 | 破碎感 | 服务商编辑器模型较多时点击 `Discover models` 失败，错误横幅渲染在模型卡片列表下方 155px 视口外，按钮附近无可见反馈 | `packages/overlay/src/components/settings/providers/{ProviderEditor.tsx,provider-connections.ts}` |
| **CX-05** | P3 | 历史债 | 确认删除项目 worktree 成功后焦点掉落至 `BODY`，下次 Tab 跳至左上角隐藏侧栏按钮，未复用既有焦点归位所有者 | `packages/overlay/src/components/project-runtime/{worktree-removal.ts,runtime-operations.ts}` |

---

## 三、根因分析与分项架构优化方案

### 3.1 Slice CW 后端、协议与 CLI（9 项）

1. **CW-01（`oc models` 目录读取诊断单源上报）**：
   - `cli/cmd/models.ts` 从 `await Provider.catalog({ config })` 解构 `issues`，若存在 `phase === "catalog.read"`（或 `phase.startsWith("catalog.")`）故障，先向 stderr 输出清洗后的目录读取失败诊断并以 `ExitCode.FAILURE`（1）退出，不再静默输出空列表或将缺失目录误判为 `Provider not found`。正常空列表继续返回 0。
2. **CW-02（QuickNotes 读取路由切至 `identity` 上下文）**：
   - `server/project-route-context.ts` 将 `GET /api/v1/notes` 与 `GET /api/v1/notes/:noteID`（以及仅依赖项目 ID 表的 `POST/PATCH/DELETE /api/v1/notes*` 不触发插件/配置初始化，且 `POST /api/v1/notes` 保留明确项目注册规则）归入 `PROJECT_IDENTITY_ROUTE_KEYS` / `PROJECT_IDENTITY_CONVERSATION_ROUTE_PATTERNS`，确保无关配置文件语法错误不会阻塞已保存笔记访问，同时 `GET /config` 继续准确报 409。
3. **CW-03 & CW-04（持久配置冲突 409 单源映射与 OpenAPI 统一）**：
   - `server/error-handler.ts`：`NAMED_ERROR_STATUS` 补充 `["ConfigInvalidError", 409]`（紧邻 `ConfigJsonError` 与 `NonCanonicalConfigFileError`）。
   - `server/error.ts`：新增单源 `StoredConfigConflictResponse = namedErrorResponse("Non-canonical, syntactically invalid, or schema-invalid stored configuration file", "NonCanonicalConfigFileError", "ConfigJsonError", "ConfigInvalidError")`（以及供需要合并其他 409 分支的 `STORED_CONFIG_CONFLICT_ERROR_NAMES`）。
   - 统一在 `server/routes/{config,global,channel,skill,terminal,pty}.ts` 的配置读取端点复用 `StoredConfigConflictResponse`，彻底消除各路由 409 声明分叉。
4. **CW-05（`POST /pty` 启动失败 400 模式对齐）**：
   - `server/routes/pty.ts`：`POST /pty` 的 `400` 响应补充 `Pty.CreateFailedError.Schema`，保留 `TerminalProfile.ConfigError.Schema` 区分无效配置与运行期启动失败。
5. **CW-06（附件创建与会话导出严格空查询校验）**：
   - `server/routes/channel.ts` 的 `POST /channel/attachment`、`POST /channel/runtime/restart` 与 `server/routes/export.ts` 的 `GET /export/session/:sessionID` 统一挂载 `validator("query", HttpEmptyQuery)`。
6. **CW-07（规范 Base64 与非空白文本 OpenAPI 3.1 单源正则）**：
   - `util/base64.ts` 导出单源正则 `CANONICAL_RAW_BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{4}|[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=?|[A-Za-z0-9+/][AQgw](?:==)?)$/`（与 `isCanonical()` 数学等价，同时校验字符集、对齐填充与末尾零位）并让 `isCanonical()` 直接基于其执行。
   - `channel/attachment.ts`：`filename` 与 `mime` 改用 `z.string().regex(/\S/, ...).trim().min(1)`，`RawBase64` 使用 `z.string().min(2).regex(CANONICAL_RAW_BASE64_PATTERN, "Channel attachment input: invalid base64 payload")` 并附带 `contentEncoding: "base64"` 元数据，令 OpenAPI 与运行时校验 100% 一致。
7. **CW-08（QuickNote 筛选与 ID 非空白参数单源模式）**：
   - `quicknote/routes.ts` 抽离复用 `NonBlankQuickNoteParam = z.string().regex(/\S/, "QuickNote value must not be empty or whitespace-only").trim()` 供 `NoteParam.noteID` 与 `ListQuickNotesQuery.query.optional()` 共同使用，保留明确错误消息并向 OpenAPI 发布 `pattern: "\\S"`。
8. **CW-09（`oc db` 输出格式单源冲突解析）**：
   - 在 `cli/cmd/db.ts` 抽离并导出 `resolveDbOutputFormat(input: { format?: string; json?: boolean })`（`--format` 与 `--json` 不再设冲突默认值，显式矛盾如 `--format tsv --json` 或 `--no-json --format json` 在打开 SQLite 前直接抛 `TypeError`；均未指定时默认 `"tsv"`），并在 `cli/run-error.ts` 的 `assertValidCliBooleanFlags` / `executionInvocation` 复用同一冲突判定，消除双份 OR 分叉。

### 3.2 Slice CW-2 真实 LLM 恢复、租约、钩子与配额重试（4 项）

9. **CW2-01（普通助手回复边界单源函数，根治压缩崩溃重跑已答复输入）**：
   - 在 `session/reply-boundary.ts` 导出单源谓词 `isOrdinaryAssistantInfo(info)`：`info.role === "assistant" && info.author !== "compaction" && info.summary !== true`。
   - 在 `session/message-history.ts` 的第 40 行（`retainedUserInputs`）与第 189 行（`compactedHistory` 投影后 `inputHistory` 边界查找）以及横向查出的 `session/context-diagnostics.ts:359` 统一改用 `isOrdinaryAssistantInfo`，彻底杜绝被中断的 `author="compaction", summary=false` 控制记录取代真实已收敛回复成为输入边界。
10. **CW2-02（`SessionStart` 提交后挂入实例活动租约）**：
    - 在 `project/instance-leases.ts` 导出 `runInActiveInstanceActivityIfPresent<R>(fn: () => Promise<R>): Promise<R>`：若当前存在活动租约，在检查租约未关闭后调用 `startLeaseActivity(lease, fn)` 将异步任务注册进 `lease.activities`（确保请求返回关闭租约时会等待该活动完成而不会中途截断上下文）；若不在实例上下文中则直接执行 `fn()`。
    - `session/index.ts` 的 `persistPreparedNextInTransaction` 在 `Database.effect` 中通过 `runInActiveInstanceActivityIfPresent(() => dispatchLifecycleHook(...))` 派发 `session.start`，并将异常记录至 `log.warn("session.start hook failed", { sessionID: result.id, error })` 而非静默吞错。
11. **CW2-03（钩子改写工具参数的有效执行回执）**：
    - 在 `tool/dispatcher.ts` 新增单源辅助 `annotateHookModifiedInput({ requestedArgs, effectiveArgs, result })`：当 `PreToolUse` 修改了工具入参（`!isDeepStrictEqual(effectiveArgs, requestedArgs)`）时，在 `result.metadata` 中记录结构化 `hookModifiedInput: { keys, effectiveInput }`（持久落盘于 `tool_part_outcome.data.metadata`），同时在不覆盖原工具结果的前提下，在 `result.output` 追加简洁准确的客观说明（列出被 `PreToolUse` 钩子改写的参数键及实际执行摘要/值，例如改写后的 `content` 或关键字段，超出上限时安全截断并指向 `filediff`）。
    - 在 `tool/surface-registry.ts` 执行完成进入 `finalizeStandardToolResult` 前调用该单源辅助（覆盖 `write`、`edit`、`bash` 等所有注册表工具，并保持 `tool_part_request.input` 原 provider 调用不可变以符合协议保真，同时令实时 SSE、UI 转录、下轮模型重放与分叉后读回全部诚实反映真实生效结果）。
12. **CW2-04（日配额耗尽与结构化 `RetryInfo` 延迟单源重试决策）**：
    - 在 `provider/error.ts` 新增并导出 `parseProviderRetryDelayMs({ responseHeaders, responseBody, now })`：优先解析 `Retry-After` / `Retry-After-Ms` 头，无头时解析响应体结构化 `RetryInfo.retryDelay`（如 `"50354s"`、`"12.5s"`）。
    - 修复 `provider/error.ts` 的 `isTransientRateWindow`：
      - 若 `QuotaFailure.violations` 存在长周期/日级/月级配额标识（`/per[_-]?day|daily|requests_per_day|per[_-]?month|monthly/i`），立即判定为非瞬时（交由 `quota_exhausted` 终结）。
      - `RetryInfo` 仅在不存在日级违规且 `retryDelay <= 300_000` ms（5 分钟内短窗口）时视为瞬时限流信号；超过 5 分钟的 `RetryInfo` 不得覆盖配额耗尽判定。
    - 在 `llm/activity.ts` 中使用 `parseProviderRetryDelayMs` 统一计算 `retryAfterMs`；当计算出的真实等待时间大于剩余活动预算 `remaining` 时，不再压低为 5 秒短重试，直接以不可重试失败终结活动并向上暴露预计重试时间。

### 3.3 Slice CX 桌面工作台 5 项视觉与交互优化（全部 0 碰撞）

13. **CX-01（HTML 隐藏预览裁剪约束与分屏滚动收敛）**：
    - `styles/surfaces/workspace.02-editor-shell.css`：在 `.file-editor-body` 上设置 `overflow: hidden`（其内部 CodeMirror、Markdown 预览、HTML 预览各自拥有独立滚动容器），使绝对定位的 `.file-editor-html-preview[inert]` 即使保留了上次非活跃尺寸与滚动位置也绝不向外撑开 `.file-editor` 外层滚动高度。
    - `components/WorkspaceHtmlPreview.tsx`：在 `props.active` 变化切回 Source 时清理父级 `.file-editor` 可能残留的非法 `scrollTop`，确保 Preview → Source → Split → Swap → Restore 全程源码编辑器稳固可见。
14. **CX-02（需求筛选稳定编号与聊天引用单源一致）**：
    - 在 `services/right-dock-chat-bridge.ts` 导出单源纯函数 `requirementDisplayCode(id: string | undefined, originalIndex: number): string`（如规范 `REQ-2` / `req_2` 提取数字格式为 `REQ 02`，非数字 ID 稳定回退到原始未筛选 1-based 序号 `REQ 02`），`formatRequirementContextForChat` 与 `RequirementsPanel.tsx` 共同消费同一函数。
    - `RequirementsPanel.tsx` 预先为未筛选 `allItems()` 绑定稳定 `code` 与 `originalIndex` 后再执行 `filterByAcceptance`，确保“全部/未通过/已通过”切换时头部徽章与聊天引用编号 100% 恒定。
15. **CX-03（上下文仪表权威总量与未归因前缀平衡）**：
    - `services/session-context.ts`：`ContextCategoryKey` 补充 `"unattributed_prefix"`。
    - `utils/floating-status-telemetry.ts`：`computeContextWindowMetrics` 以服务端权威 `usedTokens`（`Math.max(usedTokens, categorySum)`）作为唯一总量计算占用率、`windowDenominator`、`freeTokens`、`freeWindowPct` 与 `usableRemainingTokens`；将服务端返回的 `unattributed_prefix`（及任何未覆盖差额 `residual = usedTokens - knownSum`）归入显式 `unattributed_prefix` 分类行与进度条分段，保证 `已用分类和 + 空闲 === 窗口上限` 恒成立（未超限时）。
    - `components/FloatingStatusHud.format.ts` & `styles/surfaces/floating-status-hud.02-context-goal.css`：支持 `unattributed_prefix` 分类标签（复核 `i18n` 键值并保持双语完整）与独立色块样式（仅使用既有设计令牌）。
16. **CX-04（服务商模型发现结果锚定于操作按钮旁）**：
    - `components/settings/providers/provider-connections.ts`：独立维护 `discoveryFeedback`（`{ tone: "success" | "error", text: string, details?: string } | null`），将 `handleDiscoverModels` 的校验/网络/应用失败路由到该局部状态（保留表单保存错误独立），在编辑字段变更或新发现开始时清理。
    - `components/settings/providers/ProviderEditor.tsx`：将进度/成功/失败反馈统一锚定在 `Models` 文本框紧下方（按钮附近、增长型模型卡片列表之前），为 `Discover models` 按钮绑定 `aria-describedby` 指向该反馈节点，且失败时在不移走焦点的前提下仅对反馈区域执行 `scrollIntoView({ block: "nearest" })`。
17. **CX-05（Worktree 确认删除后复用焦点所有者恢复焦点）**：
    - `components/project-runtime/worktree-removal.ts`：在 `removeWorktree` 与 `deleteAllWorktrees` 确认删除前记录被删行邻接后继 `fallbackOccurrenceID`，在删除完成并刷新清单后（仅当用户未在异步期间主动将焦点移到其他真实控件时）调用既有 `restoreWorktreeFocus`，优先聚焦存活的邻接删除按钮或刷新按钮，若面板已关或无存活行则聚焦 Environment 触发按钮，彻底消除 `BODY` 焦损。

---

## 四、验证计划

1. **后端/CLI/运行时正向契约测试**：
   - 新增聚焦测试 `packages/opencorvus/test/harness-slices-cw-cw2-remediation.test.ts` 覆盖 CW-01..CW-09 与 CW2-01..CW2-04 全部正向契约。
   - 运行全部直接相关 `bun test`、`bun run --cwd packages/opencorvus typecheck` 与 `bun run check:module-topology`。
2. **Overlay 纯 `.ts` 逻辑契约测试 & SDK/OpenAPI 同步**：
   - 新增纯 `.ts` 逻辑单测 `packages/overlay/test/harness-slice-cx-contracts.test.ts`（零 DOM/组件渲染测试，覆盖 CX-02 筛选前后稳定编号与聊天引用、CX-03 `unattributed_prefix` 占比/空闲/距压缩平衡不变量、CX-04 发现结果状态转换、CX-05 邻接删除焦点解析）。
   - 通过洁净 `HEAD` 快照同步 OpenAPI / SDK / EN+ZH API 参考文档并通过 `api:routes-check`、`docs:check`、`packages/sdk/js typecheck`、`packages/overlay typecheck`、`check:i18n`。
3. **端口 `18747` 实机 HTTP / CLI + 可见 GUI Chromium（`headless: false`）复验**：
   - 基于洁净 `HEAD` 快照现编 `packages/overlay` 产物启动 `http://127.0.0.1:18747`，实机复验 CW-01..CW-09（损坏目录 `oc models` 退 1 报诊断、错字配置下读取 QuickNotes 返回 200、未知配置键返回 409、严格 400 查询与 Base64/QuickNote 校验、`oc db` 冲突参数报错）以及可见 GUI Chromium（`headless: false`、`deviceScaleFactor: 1`）逐项复验 CX-01..CX-05（中英文明暗模式），逐张高分辨率（`MediaResolution: "high"`）人工视觉复核确认零缺陷。

---

## 五、实施与实机复验结果

### 5.1 提交清单（`main`）

1. **`3f8a4bc62`** — 落盘本轮 18 项缺陷（Slices CW、CW-2、CX）的 Recall、根因分析与方案，并精确更新 `specs/README.md` 与 `specs/records/2026-12/README.md`。
2. **`6d42807cb`** — 完成全部 13 项 Slice CW（`CW-01`..`CW-09`）与 Slice CW-2（`CW2-01`..`CW2-04`）后端/协议/CLI 根因修复（含横向 `session.end` 租约与 `Database.runOutsideContext` 补齐）及正向契约测试 `packages/opencorvus/test/harness-slices-cw-cw2-remediation.test.ts`。
3. **`0628e6c2f`** — 完成全部 5 项 Slice CX（`CX-01`..`CX-05`）前端视觉与交互根因修复、双语词条 `floating_hud.ctx.cat.unattributed_prefix` 及纯 `.ts` 逻辑单测 `packages/overlay/test/harness-slice-cx-contracts.test.ts`（零 DOM/UI 自动化测试）。
4. **`1032babe7`** — 基于洁净 `HEAD` 快照同步 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/types.gen.ts` 与中英文 API 参考文档（`packages/web/src/content/docs/{,zh-cn/}reference/api.mdx`）。
5. **`eb0d39c09`** — 实机可见 Chromium 复验暴露 `CX-05` 确认弹窗打开时 Popover 关闭导致弹窗关闭瞬间仍短时丢焦至 `BODY`，随即在 `worktree-removal.ts` 与 `runtime-operations.ts` 为 `removeWorktree`/`deleteAllWorktrees` 的 `showAppDialog` 补齐 `returnFocusTarget`（指向 `runtimePanelTrigger`）并在确认后立即兜底校验无丢焦，重编前端并复验通过。

### 5.2 自动化契约测试与静态检查

- `packages/opencorvus/test/harness-slices-cw-cw2-remediation.test.ts`：**9/9 PASS（134 expect()）**
- 关联回归测试全部通过：`provider-error-redaction.test.ts`（7/7）、`llm/activity.test.ts`（36/36）、`harness-round3-compaction-retry-shell-hooks-subagent.test.ts`（8/8）、`wave31-provider-config-squad-skill-artifact.test.ts`（16/16）、`round17-slices-bm-bp-remediation.test.ts`（11/11）、`round24-backend-astra-remediation.test.ts`（8/8）
- `packages/overlay/test/harness-slice-cx-contracts.test.ts`：**3/3 PASS（22 expect()，纯 `.ts` 逻辑）**
- 静态与文档检查全部通过：`packages/opencorvus typecheck`（0 错误）、`check:module-topology`（0 静/动态环）、`packages/overlay typecheck`（0 错误）、`check:i18n`（`ok, 2 locales, 6053 top-level keys`）、`packages/sdk/js build` & `typecheck`、`docs:api`、`api:routes-check`（`7 rules, 73 files, 14 streams`）、`docs:check`（`483 ops, 29 groups`）

### 5.3 端口 `18747` 实机 HTTP / CLI 与可见 Chromium 复验（`pageErrors = 0`）

基于洁净 `HEAD`（`eb0d39c09`）快照现编 `packages/overlay/dist-vite`（`/ui/` 返回 HTTP `200`、`X-Opencorvus-Overlay-Ui-Source: directory`、`assets/main-D172em4S.js` 与 `assets/main-Bee6rjas.css`）完成全量实机复验：

- **CW-01（CLI）**：损坏 `models.json` 下 `oc models` 退出 `1` 并向 stderr 输出 `Error: Failed to read model catalog: ... JSON Parse error: Unexpected EOF`。
- **CW-02（HTTP）**：项目 `opencorvus.jsonc` 语法错误时，`GET /api/v1/notes` 与 `GET /api/v1/notes/:noteID` 仍返回 HTTP `200`，同时 `GET /config` 准确返回 `409 ConfigJsonError`。
- **CW-03 & CW-04（HTTP）**：未知配置键在全部 5 条配置读取路由（`GET /config`、`GET /channel`、`GET /skill/issues`、`GET /terminal/profiles`、`POST /pty`）统一返回 `409 ConfigInvalidError`。
- **CW-06 / CW-07 / CW-08（HTTP）**：额外查询参数（`/export/session/:id?format=md`、`/channel/attachment?format=json`）、非法 Base64/空白附件字段及空白 QuickNote `query`/`noteID` 均严格返回 HTTP `400`。
- **CW-09（CLI）**：`--format tsv --json`、`--json --format tsv`、`--no-json --format json` 三组矛盾标志均在打开 SQLite 前退出 `1` 并报 `Conflicting output format flags`。
- **CX-01..CX-05 可见 GUI Chromium（Node.js Playwright `1.65.2`，`headless: false`，`deviceScaleFactor: 1`，`1280×720 @ 110%`，`pageErrors = 0`）与全部 10 张高分辨率（`MediaResolution: "high"`）人工视觉复核结果**：
  - **CX-01**（`v-en-dark-cx01-split.png`、`v-zh-light-cx01-split.png`）：`Preview → Source → Split` 后在编辑器底部状态条滚轮 `+760px`，`.file-editor-body` `overflow: hidden`、`paneScrollTop = 0`、`paneScrollHeight = paneClientHeight = 299`，CodeMirror 第 1–5 行源码稳固可见无空白滚出。
  - **CX-02**（`v-en-dark-cx02-req.png`、`v-zh-light-cx02-req.png`）：切换至 `Pending 3` / `未通过 3` 后列表稳定显示 `REQ 02`、`REQ 04`、`REQ 06`，点击引用在输入框精确插入 `Requirement [REQ 02] (pending): ...` 与 `需求 [REQ 02] (待验收): ...`。
  - **CX-03**（`v-en-dark-cx03-hud.png`、`v-zh-light-cx03-hud.png`）：上下文仪表显示 `22% ~27.5K / 128K`（中文 `~2.8万 / 12.8万`），进度条与明细新增 `Unattributed prefix 21% ~26.9K`（`未归类前缀 21% ~2.7万`），空闲收敛为 `78.5% ~100.5K`（`~10万`）且距压缩 `~84.1K`（`~8.4万`），已用与空闲严格守恒。
  - **CX-04**（`v-en-dark-cx04-discovery.png`、`v-zh-light-cx04-discovery.png`）：填入 6 个模型 ID 点击 `Discover models` / `发现模型` 失败后，错误提示锚定在模型文本框紧下方、模型卡片列表之上（`fbTop=638..712 < listTop=746`，完全位于视口内），并与按钮通过 `aria-describedby` 绑定。
  - **CX-05**（`v-en-dark-cx05-wt-focus.png`、`v-zh-light-cx05-wt-focus.png`）：分别在 2→1 与 1→0 真实 `git worktree remove` 完成后，焦点稳定停留于顶部工具栏“环境信息”触发器（`[data-ui="project-runtime-status-dropdown"]`，截图可见清晰焦点环，零 `BODY` 丢焦），继续按 `Tab` 顺移至右侧相邻按钮（`chat-header-rsi-dock-toggle`），不再跳转至左上角折叠侧栏。

### 5.4 清理与隔离核验

- 清理临时验证目录（`verify-home-18747`、`verify-home-cw01`、`verify-work-18747`、`dist-vite-18747`）；核验 `PORT_18747_LISTENERS=0`、`AUTH_FILES=0`，工作区全部兄弟并发改动原样保留无污染。
