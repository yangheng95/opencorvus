# OpenCorvus Harness 深度实机审计（ACP Managed-Session Eligibility & Conflict Mapping / Panel Channel Binding Discriminated Schema / Gateway Missing-Squad 404 & Cursor Error Schema / Panel & Gateway Typed Provider Dependency Error / Doctor Reachability, Auth & Database Diagnostics / Gateway Action Strict Query / Canonical Global Memory Cursor / Strict Task & Artifact Read Queries / Automation & Mission Request/Title/Squad/Authored-Input OpenAPI Parity / Project Memory Unreadable Rollout Pruning / Physical-Attempt Unmeasured Usage Reconciliation / Uncheckpointed Shell Rewind Path Disclosure / Quoted Short-Split Side Chat Layout / Squad Market Preview Install Focus & Package-Scoped Feedback / Local Environment Row Removal Focus，Slices DA–DB + DA-2）源码优化与实机复验方案

> 日期：2026-12-29（实机审计覆盖 2026-12-29 04:11–04:46 UTC+8）
> 基线：`main`（审计启动基线 `a6b41dc13`，实施前当前 `HEAD = 889d18311`，OpenCorvus `0.3.15`，Windows 11 + PowerShell 7 + Bun `1.4.3` + Node.js `25.7.0` + Playwright `1.65.2` + 可见 Chromium）
> 审计方式：三路并行只读 Astra（`gpt-6.3-astra`，`xhigh`）实机深度审计（Slice DA 端口 `18771`–`18772` 669 次 HTTP + 92 帧 ACP JSON-RPC + 126 次 CLI + 3 次冷重启、Slice DA-2 端口 `18773`–`18774` 真实 Gemini 计费调用 + 本地故障注入 + 5 次强杀冷重启、Slice DB 端口 `18775`–`18776` 可见 Chromium 237 张全视口截图，`pageerror = 0`）

---

## 一、Recall（原始需求、硬约束、已读资料与全仓横向搜索）

### 1.1 用户原始要求

> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 1.2 核心硬约束与验收门槛

- **单源事实与零后备**：每项能力保留唯一当前实现与单一事实来源；禁止 fallback（后备路径）、双源配置、旧协议兼容层、host 端流程门与合成消息。
- **共性横向审计**：对会话资格与权限边界（DA-01）、控制面错误与契约对齐（DA-02/03/04/06/08/13）、严格查询校验（DA-09 横向查出 `debug/task-root-ingresses` 与 `browser-preview` 全部 3 条读路由）、项目记忆可读性（DA2-01 写入+读取双关口）、物理重试计量归因（DA2-02 实时+崩溃恢复统一核算）、以及模态窗焦点与反馈作用域（DB-02/03/04）完成全仓横向审计，统一根治共享底层契约。
- **测试契约**：
  - 非 UI（User Interface，用户界面）改动配备聚焦的正向契约测试，禁止新增或保留以“不发生/不存在/不包含”为核心断言的负向测试。
  - UI 改动禁止新增、修改或运行任何 UI 自动化测试；仅允许纯 `.ts` 逻辑单测 + 真实洁净构建服务（端口 `18777`）+ 可见 GUI（Graphical User Interface，图形用户界面）Chromium（`headless: false`、`deviceScaleFactor: 1`）+ 逐张高分辨率人工视觉复核。
- **工作区安全与隔离**：
  - 严格保留并发兄弟任务的全部未提交改动（已逐一核对本轮 20 项缺陷涉及的全部业务源码与当前工作区兄弟脏文件 **0 碰撞**；OpenAPI/SDK/文档与规格索引通过洁净 `HEAD` 快照与精确 blob 暂存合入）。
  - `AUTH_FILES=0`、无凭据落盘、禁止 `git reset`/`git clean`/`git rebase`/`--force`/`--no-verify`，全部改动通过完整 `.husky/pre-push` 并推送 `origin/main`。

### 1.3 已读实机报告、高分辨率截图与源码清单

- **Astra 只读实机报告**（`scratch/slices-da-db/`）：
  - `report-da.md`：13 项确认缺陷（5 Medium / 8 Low；669 次 HTTP、92 帧 ACP JSON-RPC、126 次 CLI、3 次冷重启，`REPO_WRITES=0`、`AUTH_FILES=0`、`PORT_18771..18772_LISTENERS=0`）。
  - `report-da2.md`：3 项确认缺陷（2 Medium / 1 Low；2 次真实 Gemini 计费调用 13,807 tokens / \$0.00426 + 本地故障注入与 5 次强杀冷重启，`REPO_WRITES=0`、`AUTH_FILES=0`、`PORT_18773..18774_LISTENERS=0`）。
  - `report-db.md`：4 项确认缺陷（1 P1 / 3 P2；237 张全视口 PNG 截图、`pageerror = 0`、`REPO_WRITES=0`、`AUTH_FILES=0`、`PORT_18775..18776_LISTENERS=0`）。
- **人工高分辨率复核的 Slice DB 关键缺陷截图**（`MediaResolution: "high"`，7 张）：
  - `114-side-clipped.png`、`MZ110-split.png`（DB-01 P1：分屏侧聊挂载引用后输入框与发送按钮完全滚出面板底部）
  - `85-market-stuck.png`（DB-02：专家团市场详情弹窗安装完成后焦点跌落至 `BODY`，按 `Escape` 无法关闭弹窗）
  - `86-stale.png`、`S14-market-stale.png`（DB-03：打开新专家团预览仍显示上一个包的绿色安装成功横幅）
  - `35-remove-tab.png`、`S17-env-tab.png`（DB-04：本地环境编辑器删除末尾环境变量后按 `Tab` 跳至滚出视口顶部的名称输入框）
- **已读核心源码与全仓横向核查**：
  - 后端/CLI：`acp/{agent,session,prompt-response}.ts`、`mission/{public-session-authority,schema}.ts`、`control/{message-schema,message}.ts`、`tool/panel/queries.ts`、`cli/execution/diagnostics.ts`、`server/error-handler.ts`、`server/routes/{panel,gateway,global-memory,global-automations,mission,mission-drafts,orchestrator-artifacts,orchestrator-control,browser-preview,interactive-artifact}.ts`、`scheduler/automation/commands.ts`、`engine/model-task.ts`、`memory/project/{commit,read,contracts,public}.ts`、`memory/{injection,rollout-summary-facts}.ts`、`session/{provider-activity-facts,usage-cost,processor-tool-state,rewind}.ts`、`usage/{usage.sql,index}.ts`、`llm/api.ts`。
  - 前端：`styles/surfaces/side-chat.css`、`components/SideChatPanel.tsx`、`components/settings/{market-model.tsx,ExpertSquadMarketPreview.tsx}`、`components/project-runtime/{environment.ts,views.tsx}`。

---

## 二、确认缺陷总表（20/20 全部洁净 0 碰撞）

| 编号 | 级别 | 类别 | 问题摘要 | 主修复路径（均 0 碰撞） |
|---|---|---|---|---|
| **DA-01** | Medium | 破碎感 | ACP（Agent Client Protocol，代理客户端协议）列举并附着 `mission`/`root`（Task）托管容器会话，随后发送 prompt/fork 报 `-32603` 内部错误 | `acp/{agent,session,prompt-response}.ts`、`mission/public-session-authority.ts` |
| **DA-02** | Medium | 破碎感 | `POST /panel/message` 对 `slack`/`telegram` 通道缺少 `channel`/`thread` 时抛出普通 `Error`，返回未声明 HTTP 500 | `control/message-schema.ts`、`control/message.ts` |
| **DA-03** | Medium | 矛盾感 | `POST /gateway/control/action` 执行 `expert_squad_inspect` 查询不存在专家团时抛普通 `Error` 返回 500，与直接路由 404 矛盾 | `tool/panel/queries.ts`、`server/routes/gateway.ts` |
| **DA-04** | Medium | 破碎感 | `POST /panel/message` 与 `POST /gateway/control/message` 在首次执行与幂等重放时均把结构化上游 `APIError` 压扁为 500 `UnknownError` | `control/message.ts`、`server/error-handler.ts`、`server/routes/{panel,gateway}.ts` |
| **DA-05** | Medium | 矛盾感 | `oc doctor`/`oc status --attach` 将可达但 401/503 的服务端误报为“Offline（启动服务）”，将无效 `--dir`（400）误报为数据库故障 | `cli/execution/diagnostics.ts` |
| **DA-06** | Low | 矛盾感 | `POST /gateway/control/action` 缺少 `HttpEmptyQuery` 校验，静默忽略 `?request_id=` 并重复创建会话 | `server/routes/gateway.ts` |
| **DA-07** | Low | 破碎感 | `GET /global/user-memory?cursorNoteID=` 接受尾部带空格或纯空白游标，导致边界笔记重复返回 | `server/routes/global-memory.ts`、`memory/global-user-memory-facts.ts` |
| **DA-08** | Low | 矛盾感 | `POST /gateway/control/action` 的 400 OpenAPI 联合模式遗漏 `ExpertSquadCatalogCursorInvalidError` | `server/routes/gateway.ts` |
| **DA-09** | Low | 历史债 | `task/{brief,board,debug/task-root-ingresses,interactions,operator-model-context,trace,browser-preview*}` 与 `interactive-artifact` 等读路由未做严格空查询校验 | `server/routes/{orchestrator-artifacts,orchestrator-control,browser-preview,interactive-artifact}.ts` |
| **DA-10** | Low | 矛盾感 | 定时自动化 `requestID` 先 `trim()` 再判 `min(1).max(200)`，导致 204 字符填充串绕过 OpenAPI 200 上限而 2 个空格违背 `minLength: 1` | `scheduler/automation/commands.ts`、`server/routes/global-automations.ts` |
| **DA-11** | Low | 矛盾感 | `PATCH /mission/:id/title` 使用 `trim().min(1).max(200)`，与 `POST /mission/draft` 的 `nonBlankTrimmedString` 行为与 OpenAPI 模式矛盾 | `server/routes/mission.ts`、`mission/schema.ts` |
| **DA-12** | Low | 矛盾感 | `MissionRequestedExpertSquadIDs` 在 `refine` 中校验唯一性但未向 OpenAPI 发布 `uniqueItems: true` | `mission/schema.ts` |
| **DA-13** | Low | 矛盾感 | `POST /task`、`POST /task/:id/message`、`POST /panel/message`、`POST /gateway/control/message` 的 OpenAPI 未声明“非空白正文或至少一个附件”约束 | `control/message-schema.ts`、`engine/model-task.ts`、`server/routes/gateway.ts` |
| **DA2-01** | Medium | 矛盾感 | 项目记忆提交未校验内嵌 `rollout:<sessionID>` 可读性且读取不裁剪失效引用，导致抽取失败或已物理删除会话的死链持续注入新会话 | `memory/project/{rollout-refs,commit,read}.ts` |
| **DA2-02** | Medium | 矛盾感 | `provider-activity-facts.ts` 无视已有 token 收据为每次失败/中止活动固定写入 1 条未计量记录，同时把 6 次无收据重试折叠为 1 条 | `session/provider-activity-facts.ts` |
| **DA2-03** | Low | 历史债 | `bash` 等无检查点工具落盘的文件在回退后留在磁盘，但 `SessionRewind` 仅标记 `completeness=partial` 未披露具体残余路径 | `session/{processor-tool-state,message-schema,rewind}.ts` |
| **DB-01** | **P1** | 破碎感 | 分屏侧聊（Side Chat）附带引用时，`.quotation-chip` 撑爆紧凑作曲栏并将 `<textarea>` 与发送按钮完全挤出面板底部 | `packages/overlay/src/styles/surfaces/side-chat.css` |
| **DB-02** | P2 | 破碎感 | 专家团市场预览弹窗内安装成功后，聚焦的“安装”按钮变为原生禁用态导致焦点跌落至 `BODY`，单次 `Escape` 无法关闭弹窗 | `packages/overlay/src/components/settings/{market-model.tsx,ExpertSquadMarketPreview.tsx}` |
| **DB-03** | P2 | 矛盾感 | 专家团市场预览复用全局单一 `notice`/`error` 信号，关闭 A 后打开 B 的预览仍展示 A 的绿色安装成功提示 | `packages/overlay/src/components/settings/{market-model.tsx,ExpertSquadMarketPreview.tsx}` |
| **DB-04** | P2 | 历史债 | 本地环境编辑器删除滚动区底部环境变量行后未接管焦点，焦点掉至 `BODY` 且下次 `Tab` 跳回滚出视口顶部的名称输入框 | `packages/overlay/src/components/project-runtime/{environment.ts,views.tsx}` |

---

## 三、根因分析与分项架构优化方案

### 3.1 Slice DA 后端、协议与 CLI（13 项）

1. **DA-01（ACP 会话资格与受管冲突映射单源化）**：
   - 在 `mission/public-session-authority.ts` 导出单源谓词 `isInteractivePublicSessionKind(kind)`（允许普通 `assistant` 及非 `mission`/`root`/受管 worker 会话）及 `assertInteractivePublicSession(session, operation)`。
   - `acp/agent.ts`：`listSessions` 在分页与投影前过滤仅保留可交互会话（不再暴露 `mission`/`root` 容器）；`loadSession`/`resumeSession`/`unstable_forkSession` 与 `loadPrimarySurface` 在加载前校验资格，遇到 `mission`/`root` 托管会话直接抛出携带 `canonicalOperation` 的客户端可操作 `RequestError.invalidParams(...)`。
   - `acp/session.ts` & `acp/prompt-response.ts`：`mapAcpInvalidParamsError` 补充识别 `MissionSessionAuthorityError`、`RootSessionExecutionAuthorityError`、`TaskBoundSessionForkError`、`PublicSessionKindAuthorityError`（409 受管冲突），透传 `name`、`operation`、`canonicalOperation` 并返回 `invalidParams`（`-32602`）而非内部错误（`-32603`）。
2. **DA-02 & DA-13（控制面与任务消息单源组合模式 + 通道绑定判别联合）**：
   - `control/message-schema.ts`：
     - 将“非空白 `text` 或至少 1 个 `attachments`”抽离为单源可生成 OpenAPI `anyOf` 约束的辅助函数（同时提供给 `engine/model-task.ts` 的 `withNonEmptyTaskRequest` 与 `taskMessageInput`，确保 `anyOf` 既校验运行时又完整发布至 `/doc`）。
     - 为 `ControlMessageInput` 按 `surface` 构造通道绑定约束：当 `surface` 属于外部通道（`ChannelId`，如 `slack`/`telegram`/`feishu` 等）时，运行时与 OpenAPI 均要求 `channel` 与 `thread` 同时非空白（`\S`），拒绝缺失绑定返回字段级 HTTP `400` 而非进入 `serverChannelBinding` 抛普通 `Error` 导致 `500`。
3. **DA-03 & DA-08（Gateway 专家团 404 与游标 400 单源契约）**：
   - `tool/panel/queries.ts`：`expert_squad_inspect` 找不到专家团时抛出 `NotFoundError`（与 `squad-reads.ts` 一致），不再抛裸 `Error`。
   - `server/routes/gateway.ts`：`GatewayActionBadRequest` 补充 `ExpertSquadCatalogCursorInvalidError`；404 描述涵盖 `Expert Squad`。
4. **DA-04（Panel / Gateway 上游依赖错误结构化 502）**：
   - `control/message.ts` 新增并导出 `ControlProviderError = NamedError.create("ControlProviderError", z.object({ message, providerID, modelID, errorName, statusCode.optional(), isRetryable.optional() }).strict())`。
   - `rethrowAssistantError` 在首次执行与幂等重放两条路径统一抛出脱敏的 `ControlProviderError`（保留 `Provider.ModelNotFoundError` 返回 400）；`server/error-handler.ts` 的 `NAMED_ERROR_STATUS` 注册 `["ControlProviderError", 502]`；`server/routes/panel.ts` 与 `server/routes/gateway.ts` 声明 `502` 响应模式。
5. **DA-05（`oc status` / `oc doctor` 可达性、授权、项目与存储状态解耦）**：
   - `cli/execution/diagnostics.ts`：`probeTarget` 区分 HTTP 响应状态（`401` 未授权、`5xx` 服务异常、传输不可达 `offline`），显式暴露 `server.reachability`（`"healthy" | "unauthorized" | "error" | "offline" | "in_process"`）及 `database.status`（`"healthy" | "unhealthy" | "unknown"`，仅由全局 `global.health` 决定存储健康，绝不因无效 `--dir` 导致的 `session.list` 400 误判数据库损坏！）。`diagnose` 与 `summary` 基于该单源状态输出准确文案与提示（如 401 提示配置 `OPENCORVUS_SERVER_PASSWORD`，503 提示检查服务日志，不可达才提示 `opencorvus serve`，未知存储不误报 `opencorvus db path`）。
6. **DA-06（Gateway Action 严格空查询校验）**：
   - `server/routes/gateway.ts`：`POST /gateway/control/action` 挂载 `validator("query", HttpEmptyQuery)`（位于 body 中间件前，立即拒绝 `?request_id=` 等未声明查询参数返回 400）。
7. **DA-07（Global Memory 游标与笔记 ID 单源规范模式）**：
   - `server/routes/global-memory.ts`：定义单源 `GlobalUserMemoryNoteID = Identifier.schema("memory")`（或严格无首尾空白非空模式 `/^\S+$/` 且与 `mem_` 兼容——检查笔记真实生成前缀，若均由 `Identifier.ascending("memory")` 生成则使用 `Identifier.schema("memory")` 或 `/^[^\s]+$/`），同时用于 `cursorNoteID` 与 `DELETE /global/user-memory/notes/:noteID` 路径参数，彻底拒绝尾部空格和纯空白游标。
8. **DA-09（Task / Browser Preview / Interactive Artifact 读路由严格空查询校验）**：
   - 在 `orchestrator-artifacts.ts`（`brief`、`board`、`debug/task-root-ingresses`、`operator-model-context`、`interactions`，并补齐缺失的 `...errors(400)`）、`orchestrator-control.ts`（`trace`）、`browser-preview.ts`（`browser-preview`、`evidence/:evidenceID`、`evidence/:evidenceID/capture.png`）与 `interactive-artifact.ts`（`GET /session/:sessionID/interactive-artifact/:artifactID`）统一挂载 `validator("query", HttpEmptyQuery)`。
9. **DA-10 / DA-11 / DA-12（Automation `requestID`、Mission 标题与专家团唯一性 OpenAPI 单源对齐）**：
   - `scheduler/automation/commands.ts` 与 `server/routes/global-automations.ts`：抽离单源 `AutomationRequestID = z.string().min(1).max(200).regex(/\S/, "requestID must not be blank").transform((v) => v.trim())`（先验原始长度与非空白再裁剪），统一用于 create / patch / run / delete。
   - `server/routes/mission.ts`：`MissionTitleInput.title` 复用 `mission/schema.ts` 的 `nonBlankTrimmedString(200, "Mission title must not be blank")`，与 `POST /mission/draft` 完全一致。
   - `mission/schema.ts`：`MissionRequestedExpertSquadIDs` 添加 `.meta({ uniqueItems: true })` 与运行时唯一性校验绑定。

### 3.2 Slice DA-2 真实运行时、记忆、计量与回退（3 项）

10. **DA2-01（项目记忆可读 rollout 引用单源净化）**：
    - 新增单源模块 `memory/project/rollout-refs.ts` 导出 `pruneUnreadableRolloutRefs(markdown, visibleSessionIDs)` 与 `pruneUnreadableRolloutRefsInTransaction(db, projectID, markdown)`：基于 `MemoryRolloutSummaryTable` 中 `SessionRolloutMemory.visibleInProject(projectID)` 返回的当前可见就绪会话集合，精确剥离指向失败抽取、未知或已物理删除会话的 `rollout:<sessionID>` 链接（包括括号/方括号/反引号包裹形式），完好保留项目规范正文。
    - 同时接入 `memory/project/commit.ts`（提交入库前净化，并重算 `tokenCount`）与 `memory/project/read.ts`（`readForPrompt`、`read`、`readInTransaction`、`readExcerptInTransaction`、`changeSnapshot` 读取投影前实时净化），确保源会话被物理删除后立即停止注入死链。
11. **DA2-02（物理重试维度未计量尝试精确对账）**：
    - `session/provider-activity-facts.ts`：在 `recordProviderActivityEvent` 处理 `terminal`（`aborted` / `failed`）时，在同一 SQLite 事务中统计 `ProviderUsageEventTable` 中属于 `provider_activity_id = event.id` 且有真实 token 收据的记录数 `measuredCount`（`billing_status != 'unknown' OR total_tokens > 0`），计算 `unmeasuredCount = Math.max(0, totalAttempts - measuredCount)`：
      - `unmeasuredCount === 0`（全部重试均已获 token 收据）：不写入 `provider_unmeasured_attempt`。
      - `unmeasuredCount >= 1`：按物理尝试序号写入 `unmeasuredCount` 条确定性键记录（首条沿用 `event.id`，其余 `${event.id}#attempt-${i + 1}`），无需数据库迁移即可让 6 次已计量失败计 `0`、6 次无收据重置计 `6`、混合重试精确计差额，并兼容全部既有归因与删除持久化测试。
12. **DA2-03（无检查点工具落盘路径显式披露）**：
    - `session/message-schema.ts`：`PatchPart` 增加可选字段 `uncheckpointedFiles: z.string().array().optional()`（存入既有 JSON `part.data`，零数据库迁移）。
    - `session/processor-tool-state.ts`：`publishSnapshotPatch()` 在存在 `stepExecutedUncheckpointedMutation` 且 `step` 存在时，即使 `ownedFileKeys.size === 0` 也计算 `Snapshot.patch(step.before, step.after)`，将不属于 `ownedFileKeys` 的工作区变更路径收集为 `uncheckpointedFiles`（绝不混入可自动回退的 `files` 列表，严守工作区并发所有权隔离）。
    - `session/rewind.ts`：`SessionRewindResultSchema` 新增可选 `uncheckpointedFiles: z.array(z.string()).optional()`，在 `planRewind` 聚合目标消息之后的全部 `part.uncheckpointedFiles`（绑定进 `previewToken`），令 `preview` 与 `apply` 明确向用户披露如 `proof-shell.txt` 这类在回退后留存磁盘的无检查点文件。

### 3.3 Slice DB 桌面工作台视觉与键盘交互（4 项，含 1 P1）

13. **DB-01（P1 · 分屏侧聊带引用高度预算收敛）**：
    - `packages/overlay/src/styles/surfaces/side-chat.css`：
      - 在紧凑容器断点（`@container side-chat (max-height: 440px)` 与 `(max-height: 360px)`）下将 `.side-chat-panel__scroll` 的 `min-height` 设为 `0`，将 `.side-chat-composer` 最大高度放宽至 `calc(100cqh - 64px * var(--ui-scale))` 并允许内容在弹性高度内合理分配。
      - 为 `.side-chat-composer .quotation-chip` 增加 `flex: 0 1 auto; min-height: 0; overflow: hidden;` 并在紧凑断点下收紧内边距、外边距与 `blockquote` 最大高度（`40px`/`26px`，自带滚动），同时固定 `.side-chat-composer textarea` 与 `.side-chat-composer__actions` 始终可见不溢出，确保在 `1280×720 @ 110%/125%` 上下分屏及互换后，引用卡片、输入框与发送按钮 100% 完整落在面板边界内。
14. **DB-02 & DB-03（专家团市场预览弹窗焦点接力与按包作用域隔离反馈）**：
    - `packages/overlay/src/components/settings/market-model.tsx`：
      - 导出纯函数 `matchesMarketFeedbackPackage(feedback, entry, scope)`；在 `notice` 与 `error` 状态中携带可选 `packageKey: { namespace: string; id: string; scope: ExpertSquadInstallationScope }`。市场列表画廊仍可显示最近操作提示，而 `ExpertSquadMarketPreview` 仅展示与当前预览包 `(namespace, id)` 匹配的提示，彻底消除 A→B 预览串味与迟到响应污染。
      - 在 `installMarketEntry` 启动时同时识别画廊按钮（`expert-squad-market-install`）与预览按钮（`expert-squad-market-preview-install`）；当预览按钮触发安装且完成后（或安装过程中该按钮变为 `disabled` 致焦点失落至 `BODY`），若同一预览弹窗仍打开，主动将焦点移至弹窗内 `[data-ui="expert-squad-market-preview-close"]`（备选 `[data-ui="expert-squad-market-preview-body"]`），保证单次 `Escape` 即可关闭弹窗并归位至画廊“详情”按钮。
    - `packages/overlay/src/components/settings/ExpertSquadMarketPreview.tsx`：为关闭按钮添加 `data-ui="expert-squad-market-preview-close"`，改用按当前预览包过滤的 `previewNotice(entry)` / `previewError(entry)`。
15. **DB-04（本地环境编辑器删除变量行焦点就近归位与滚动显露）**：
    - `packages/overlay/src/components/project-runtime/environment.ts`：导出纯函数 `selectNextLocalEnvironmentVariableFocus(items, removedID)`（按稳定 `id` 优先选下一存活行，其次上一存活行，清空时选 `"add"` 添加变量按钮）；删除行时记录落点，若删除前焦点位于被删行（致删除后焦点失落至 `BODY` 或断开），在下一微任务/帧中聚焦存活行删除按钮（或添加变量按钮）并执行 `scrollIntoView({ block: "nearest" })`，避免焦点跳到视口外顶部名称输入框。
    - `packages/overlay/src/components/project-runtime/views.tsx`：为每行删除按钮绑定 `data-ui="project-runtime-local-environment-remove-variable"` 与 `data-variable-id={String(variable.id)}`。

---

## 四、验证计划

1. **后端/CLI/运行时正向契约测试**：
   - 新增聚焦测试 `packages/opencorvus/test/harness-slices-da-da2-remediation.test.ts` 覆盖 `DA-01`..`DA-13` 与 `DA2-01`..`DA2-03` 全部正向契约。
   - 运行全部关联回归测试、`packages/opencorvus typecheck` 与 `check:module-topology`。
2. **Overlay 纯 `.ts` 逻辑契约测试 & SDK/OpenAPI 同步**：
   - 新增纯 `.ts` 逻辑单测 `packages/overlay/test/harness-slice-db-contracts.test.ts`（零 DOM/UI 自动化测试，覆盖 DB-03 包作用域反馈匹配/串味隔离与 DB-04 环境变量删除后焦点落点解析）。
   - 基于洁净 `HEAD` 快照同步 OpenAPI / SDK / 中英文 API 文档并通过 `api:routes-check`、`docs:check`、`packages/sdk/js typecheck`、`packages/overlay typecheck`、`check:i18n`。
3. **端口 `18777` 实机 HTTP / CLI / ACP + 可见 GUI Chromium 复验**：
   - 基于洁净 `HEAD` 快照现编 `packages/overlay/dist-vite` 启动 `http://127.0.0.1:18777`，实机复验 `DA-01`..`DA-13`（含真实 `oc acp`、`oc doctor --attach`、Panel/Gateway 400/404/502、游标与严格查询）及可见 GUI Chromium（Node.js Playwright、`headless: false`、`deviceScaleFactor: 1`）在 `en-US dark @ 125%` 与 `zh-CN light @ 110%` 逐项复验 `DB-01`..`DB-04`，并逐张高分辨率（`MediaResolution: "high"`）人工视觉复核确认零缺陷。

---

## 五、实施与实机复验结果

### 5.1 精确提交链（Round 23 · Slices DA / DA-2 / DB）

1. `75b01a69b` — `docs(specs): add Round 23 Slices DA-DB and DA-2 audit and remediation plan`
2. `ab856eb2c` — `fix(harness): remediate Round 23 Slices DA and DA-2 ACP, control, diagnostics, memory, usage, and rewind contracts`（28 files）
3. `c77a246ec` — `fix(overlay): remediate Round 23 Slice DB quoted Side Chat split layout, market preview focus/scoping, and env row removal focus`（6 files）
4. `2af1f3f82` — `chore(sdk,docs): sync OpenAPI schema, JS SDK, and EN/ZH API reference for Round 23 Slices DA-DB`（5 files）
5. `1aa81ae2d` — `perf(usage): fold terminal provider-activity lookup and measured-receipt count into single SQL reads`（1 file：将 `provider-activity-facts.ts` 终态查询与已计量收据计数折叠为单次标量子查询，同步满足 `provider-activity-fact-storage.test.ts` 的 `reads: 3` 约束）
6. `3c9469b52` — `fix(overlay): reserve Side Chat composer height before scroll flex growth in short split panes`（1 file：实机 `256px` 矮分屏下定位到 `.side-chat-panel__scroll` `flex: 1 1 auto` 与 `.side-chat-composer` `flex: 0 1 auto` 抢占高度导致引用条压扁至 `7px`、发送按钮下移 `22px` 的深层 flex 根因，统一改为 `.side-chat-panel__scroll { flex: 1 1 0; min-height: 0 }` 与 `.side-chat-composer { flex: 0 0 auto }`）

### 5.2 自动化单测与全仓契约检查

- `bun test packages/opencorvus/test/harness-slices-da-da2-remediation.test.ts packages/opencorvus/test/provider-activity-fact-storage.test.ts`：**11 pass / 0 fail / 82 expect() calls**（覆盖 `DA-01`–`DA-13`、`DA2-01`–`DA2-03` 及 `reads: 3` 恢复约束）。
- `bun test packages/opencorvus/test/harness-slices-cw-cw2-remediation.test.ts`：**9 pass / 0 fail**（回归零破坏）。
- `bun test packages/overlay/test/harness-slice-db-contracts.test.ts`：**2 pass / 0 fail / 10 expect() calls**（纯 `.ts` 逻辑契约，零 UI 自动化测试）。
- `bun run --cwd packages/opencorvus typecheck`：通过（0 errors）。
- `bun run check:module-topology`：通过（`2153 modules, 12767 static edges, static cycles 0; server cycles including literal imports 0; 11 clean imports passed`）。
- 洁净 `HEAD` 快照同步与构建：
  - `bun run --cwd packages/sdk/js build` & `typecheck`：通过。
  - `bun run docs:api` & `bun run docs:check`：通过（`485 ops, 29 groups`）。
  - `bun run api:routes-check`：通过（`7 rules and route inventory clean across 73 files, 14 streams`）。
  - `bun run --cwd packages/overlay typecheck`、`check:i18n`（`2 locales, 6077 top-level keys`）、`build:vite`：全部通过。

### 5.3 端口 `18777` 洁净 `HEAD`（`3c9469b52`）实机复验与高分辨率视觉复核

- **后端 / CLI / ACP 实机复验**（`LIVE_BACKEND_18777_PASS`）：
  - `DA-01`：真实 `oc acp` stdio JSON-RPC `session/list` 仅列举普通 `assistant` 会话并排除 `mission` 容器 `ses_hz7TChJsRJDVOQJtKjOd`；`session/load` 指向 `mission` 返回 `-32602`（`MissionSessionAuthorityError`、`canonicalOperation: "mission.wake"`）。
  - `DA-02`：`POST /panel/message` 对 `slack` 缺失 `channel`/`thread` 返回 `400`。
  - `DA-03` / `DA-06` / `DA-08`：`POST /gateway/control/action` 缺失专家团返回 `404 NotFoundError`、带 `?request_id=dup` 返回 `400`、`agentCursor: "bad"` 返回 `400 ExpertSquadCatalogCursorInvalidError`。
  - `DA-04`：真实故障上游下，`POST /panel/message` 与 `POST /gateway/control/message` 在**首次投递与同 `request_id` 幂等重放**下均稳定返回 `502 ControlProviderError`（携带 `statusCode: 401`）。
  - `DA-05`：真实 CLI `oc status --json --attach` 与 `oc doctor --json --attach` 在无效 `--dir` 下保持 `database.healthy = true` / `database.status = "healthy"` / `doctorDbCheck = "ok"`；面对 HTTP `401` 返回 `reachability = "unauthorized"`、`database.status = "unknown"`、`Unauthorized (HTTP 401)`；面对 HTTP `503` 返回 `reachability = "error"`、`statusCode = 503`。
  - `DA-07` / `DA-09` / `DA-10` / `DA-11` / `DA-12` / `DA-13`：空白及尾部空格游标、8 条 Task/Interactive Artifact 读路由 `?extra=1`、204 字符填充及纯空白 `requestID`、202 字符填充及纯空白 Mission 标题均返回 `400`；实时 `/doc` OpenAPI 确认 `502`、`ExpertSquadCatalogCursorInvalidError`、`uniqueItems: true` 与 4 条消息路由 `anyOf` 均已发布。
- **可见 GUI Chromium 复验与 12 张高分辨率截图人工视觉复核**（Node.js `25.7.0` + Playwright `1.65.2` + 可见 Chromium，`headless: false`、`deviceScaleFactor: 1`、`--force-device-scale-factor=1`、`pageerror = 0`）：
  - **`en-US dark @ 125%`（`1280×720`）**：
    - `DB-01`（`01-en-125-sidechat-split-a.png`、`01-en-125-sidechat-split-b.png`）：`256px` 矮分屏上下互换前后，`Selected text` 引用条（`63px`）、`Ask a side question...` 输入框（`40px`）与发送按钮（`35px`）均 100% 落在面板边界内，清晰无裁切。
    - `DB-02` / `DB-03`（`02-en-125-market-preview-installed.png`、`02-en-125-market-after-single-escape.png`、`02-en-125-market-preview-squad-b-clean.png`）：安装 `advertising-measurement-brand-safety` 后禁用按钮不再丢焦点，焦点清晰落在预览窗 `Close` 按钮上；单次 `Escape` 直接关闭并归位至画廊 `Details` 按钮；打开 `Agriculture and Food Systems` 预览零旧包提示横幅（`feedbackCount = 0`）。
    - `DB-04`（`03-en-125-env-remove-tab.png`）：删除末尾环境变量 `VAR_5` 后焦点就近落至可见的 `VAR_4` 删除按钮（`y 472–514`），再按 `Tab` 顺畅落入底部可见 `Setup script` 文本域，不再跳回顶部视口外名称框。
  - **`zh-CN light @ 110%`（`1280×720`）**：
    - `DB-01`（`04-zh-110-sidechat-split-a.png`、`04-zh-110-sidechat-split-b.png`）：`293px` 矮分屏上下互换前后，引用卡片（`55px`）、输入框（`35px`）与发送按钮（`31px`）全部完整可见且居中留白均衡。
    - `DB-02` / `DB-03`（`05-zh-110-market-preview-installed.png`、`05-zh-110-market-after-single-escape.png`、`05-zh-110-market-preview-squad-b-clean.png`）：安装 `agriculture-food-systems` 后焦点清晰落至中文 `关闭` 按钮，单次 `Escape` 归位至列表 `详情`，新开 `AI Model Governance and Evaluation` 零串味横幅（`feedbackCount = 0`）。
    - `DB-04`（`06-zh-110-env-remove-tab.png`）：删除第 6 行环境变量后焦点就近归位至 `VAR_5` 删除按钮（`y 501–539`），再按 `Tab` 清晰聚焦底部可见的 `初始化脚本` 文本域。

### 5.4 隔离与清理核验

- 临时目录清理：`verify-home-18777`、`verify-work-18777`、`dist-vite-18777` 均已删除；端口 `18777` 监听进程 `PORT_18777_LISTENERS=0`；凭据文件 `AUTH_FILES=0`；并发兄弟工作区未提交文件 100% 原样保留。
