# Round 35（隔离工作树 · Slices EE–EH · 端口 `24211`–`24225`）Astra 实机深度审计与单源源码根因优化方案

- **日期**：2026-12-29
- **隔离工作树**：经用户明确授权创建全新洁净工作树 `D:\myhexin-local\opencorvus-wt-r35-19211`（分支 `wt/r35-19211`，审计基线 `bce420b58`，随后快进合并最新 `origin/main` `0b3fa2fec` 作为实施基线）；全部实机审计、源码修复、正向契约测试与可见 Chromium 视觉复核均在隔离工作树内完成，随后汇入主工作目录 `D:\myhexin-local\opencorvus` 核对并发边界、统一提交、推送 `origin/main` 并清理临时工作树。
- **审计执行者**：4 路并行只读 `codex exec -m gpt-6.3-astra`（`codex-cli 0.177.0` / `xhigh`），全部退出码 `0`、仓库 `0` 写入、`0` 端口残留、**534 / 534 次大语言模型（Large Language Model，LLM）请求全部为严格流式（`stream: true`，`nonStreamingCount = 0`）**。

---

## 一、Recall（原始要求、硬约束、四路实机证据、视觉复核与横向共享机制审计）

### 1.1 用户原始要求与硬约束

- **用户原始要求**：
  > `继续在新worktree指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **硬约束（摘自 `AGENTS.md`）**：
  1. 先完成四路实机审计、全部用户界面（User Interface，UI）缺陷截图人工高分辨率审阅、源码根因与共享机制横向审计，并将方案落盘至 `specs/records/2026-12/**` 及双索引 `specs/README.md` / `specs/records/2026-12/README.md`，通过 `bun run check:architecture-index` 后再修改任何源码。
  2. 每项能力仅保留单一当前实现与单一事实来源；禁止后备路径（fallback）、旧协议兼容层、影子状态、流程门（gate）、合成/隐藏消息与非流式 LLM 调用。
  3. 非 UI 改动必须配备聚焦的正向行为契约测试，禁止新增或保留以“不发生/不存在/不调用”为核心断言的纯负向测试；禁止新增、修改或运行任何 UI 自动化测试。
  4. 所有 UI 改动必须构建真实 Overlay 并在 **Windows Node.js 可见有头 Chromium（`headless: false`、`deviceScaleFactor: 1`、`--force-device-scale-factor=1`）** 连接真实隔离服务 `/ui`（端口 `24215`/`24225`）逐张人工高分辨率审阅修复后截图。
  5. 同一交付分支仅由主工作目录 `D:\myhexin-local\opencorvus` 提交与推送；严禁覆写主工作目录中并发兄弟任务持有的未提交文件；推进前拉取合并 `origin/main` 并完整通过 `.husky/pre-push`（严禁 `--no-verify`、`git reset`、`git clean`、变基 rebase 或强制推送 force push），确认所有交付提交进入 `origin/main` 后清理临时工作树与分支。

### 1.2 四路并行只读 Astra 实机审计总览（端口段 `24211`–`24224`，全部 exit 0，0 仓改动，0 端口残留）

| Slice | 隔离端口 | 实机覆盖与严格流式统计 | 确证发现 | 原始报告路径（scratch） |
|---|---|---|---|---|
| **EE** | `24211` / `24221` | 156 次超文本传输协议（Hypertext Transfer Protocol，HTTP）、694 帧服务端推送事件（Server-Sent Events，SSE）、2 次冷重启恢复、7 次 SQLite `PRAGMA integrity_check=ok` & `foreign_key_check=0`、**226 / 226 严格流式（`nonStreamingCount = 0`）** | `EE-01`–`EE-03`（1 P2 / 2 P3） | `scratch/r35/slice-ee/report.md` |
| **EF** | `24212` / `24222` | 190 次 HTTP、48 次命令行界面（Command-Line Interface，CLI）、25 次真实智能体客户端协议（Agent Client Protocol，ACP）JSON-RPC（31 更新帧）、8 个真实 stdio 模型上下文协议（Model Context Protocol，MCP）进程、8 次 JavaScript 软件开发工具包（Software Development Kit，SDK）调用、2 个真实 Windows 伪终端（Pseudo-Terminal，PTY）、**102 / 102 严格流式（`nonStreamingCount = 0`）** | `EF-01`–`EF-06`（2 P1 / 4 P2） | `scratch/r35/slice-ef/report.md` |
| **EG** | `24213` / `24223` | Windows Node.js 可见有头 Chromium，36/36 双语明暗三视口三缩放矩阵、真实 HTTP 400/409/500/503 与离线/重连故障注入、11 张保留缺陷与恢复 PNG 截图、0 未捕获页错、**163 / 163 严格流式（`nonStreamingCount = 0`）** | `EG-01`–`EG-05` + `EG-06`（1 High / 2 Medium / 3 Low） | `scratch/r35/slice-eg/report.md` |
| **EH** | `24214` / `24224` | Windows Node.js 可见有头 Chromium，36/36 矩阵、19 个设置页签 + Evolution 停靠栏、9 类真实交互式产物、488 索引帧 / 10 张保留缺陷 PNG 截图、0 未捕获页错、**43 / 43 严格流式（`nonStreamingCount = 0`）** | `EH-01`–`EH-07`（4 Medium / 3 Low） | `scratch/r35/slice-eh/report.md` |

- **人工高分辨率视觉复核已逐张完成（共 18 张缺陷 PNG，全部经 `read_file` `MediaResolution=high` 确认）**：
  - Slice EG（8 张）：`EG-01-hidden-chips.png`、`EG-01-invisible-focus.png`、`EG-01-visible-at-125.png`、`EG-01-zh-clipped.png`、`EG-02-transcript-fade.png`、`EG-03-goal-versus-slice.png`、`EG-04-permission-zh.png`、`EG-05-duplicate-count.png`。
  - Slice EH（10 张）：`EH-01a-bookmark.png`、`EH-01b-removed.png`、`EH-02-search.png`、`EH-03-rename.png`、`EH-04-conflict.png`、`EH-05a-connect.png`、`EH-05b-connected.png`、`EH-06-budget-cap.png`、`EH-07-budget-precision.png`、`EH-07b-budget-input.png`。

### 1.3 快进合入最新 `origin/main`（`0b3fa2fec`）与并发边界核查

将工作树快进至最新 `origin/main`（`0b3fa2fec`）后核查：
- **已由最新主线收口（2 项）**：
  - `EF-06`（ACP 命令菜单未随 MCP `prompts/list_changed` 刷新）已由 `e54bea6a7`（Round 31 `DV-02`）修复。
  - `EH-07`（自进化预算放行超微美元小数）已由 `fb6f470b9`（Round 31 `DX-04`）修复。
- **因主工作目录兄弟并发修改或既有安全契约显式暂缓（3 项）**：
  - `EF-03`（`POST /vcs/stage` 使用窄 `IndexInput`）：`packages/opencorvus/src/server/routes/vcs.ts` 当前在主工作目录由兄弟并发持有修改，严格遵守 `AGENTS.md` 第六节不覆写。
  - `EG-03`（`tool.manage_task.{add,modify,delete}_goal` 中英文术语对齐 `delivery slice` / `交付切片`）：仅修改 `packages/overlay/src/i18n/{en-US,zh-CN}.json`，两文件当前在主工作目录处于兄弟并发脏态，严禁触碰。
  - `EH-03`（Git Review `--no-renames` 纯重命名展示）：`packages/opencorvus/src/project/vcs-status.ts:144-146` 的 `--no-renames` 刻意保护逐路径 `stage`/`unstage`/`discard` 的物理路径权威，需作为独立架构评审专题设计，不在此轮擅改。

---

## 二、共享机制横向审计与单源根治设计（16 项 `[CLEAN]` 全量根治）

### 2.1 Wave A — 后端、运行时、冷恢复、ACP、MCP、调度与文件状态（8 项 `[CLEAN]`）

1. **`EF-01`（P1 Bug）会话绑定 MCP 服务器污染项目级 `mcp-config` 修订版导致同项目其他会话（含普通 fork）HTTP 500 `CapabilityCatalogContractError (source_revision_conflict)`**：
   - **共享机制横向审计**：`packages/opencorvus/src/tool/catalog-mcp-publications.ts:293-306` 将会话级 `attachedServers` 混入项目级 `ownerRef: "mcp-config"`，而 `mcp/project-catalog.ts:232-252` 计算的 `mcpCatalog.owner_revision` 不含任何会话级附件；`hostCatalog.tool_bindings` 的 `server_ref`（lines 422-432）也指向 `mcp-config`。凡同项目交替运行带/不带会话级 MCP 的 conversation 或 mission 会话（含普通 fork），`CapabilityCatalog` 修订版一致性校验必然拒绝。
   - **单源根治**：`mcp-config` 仅发布项目自身配置（`Object.keys(input.config.mcp ?? {})`）的 `mcp_server` 与 `mcp_tool` 描述符；各 `hostCatalog`（已按 `host-session-mcp:<owner_id>` 持有独立会话修订版）自行发布其独有会话级 `mcp_server` 描述符及其视图，并将会话级工具的 `mcpToolParentBindings.server_ref` 绑定到同一 `owner_ref: ownerRef`（项目级服务器工具继续绑定 `mcp-config`）；完整保留 `CapabilityCatalog` 修订版一致性不变量。

2. **`EF-02`（P1 Contradiction）提交 Provider 删除后遗留显式绑定该 Provider 的活跃定时任务导致执行失败**：
   - **共享机制横向审计**：`packages/opencorvus/src/provider/removal.ts` 的 `removeProvider` 同时服务 `scope: "project"`（`DELETE /provider/:providerID`）与 `scope: "global"`（`DELETE /global/providers/:providerID`），但只在判断共享凭据去留时查询 `AutomationTable`，从未在修改配置前阻断因删除该 Provider 而失去有效模型的活跃定时任务（覆盖 `target_kind: "session"`、`"project"`、`"global_chat"`）。
   - **单源根治**：在 `provider/removal.ts` 持久化修改配置之前，校验所有未墓碑化且处于 `status = "active"`、显式绑定 `model_provider_id = providerID` 的定时任务在移除后目标目录的有效配置中是否仍可解析该 `providerID`（project 删除时若全局/内置仍可用则放行，否则拦截归属本项目的活跃任务；global 删除时拦截目标项目未独立声明该 `providerID` 的活跃任务及所有 `global_chat` 活跃任务）。存在不可解析依赖时抛出具名错误 `ProviderRemovalDependencyConflictError`（含受影响 `automations` 列表：`id`、`definitionID`、`revision`、`title`、`model`），在 `server/routes/provider.ts` 与 `server/routes/global-provider-routes.ts` 中显式返回 HTTP `409` 并补齐 OpenAPI 409 Schema 声明，零写入配置、零清理凭据。

3. **`EE-01`（P2 Bug）独立会话直接提交的用户输入在落盘后、创建首条 assistant 前进程中断，冷重启恢复漏检导致滞留死亡 `PromptOwner`**：
   - **共享机制横向审计**：审计全部生产入口（Standalone Chat/Coding/Work、SessionInbox、Task、Mission）：Task 与 Mission 有独立 durable ingress 恢复；SessionInbox 已有 `SessionInboxEventTable(kind="admitted")` -> `findStrandedAdmittedInputInTransaction`；唯独 `executePublicSessionPrompt` 直接经 `port.submit("user_turn")` 落盘 `MessageTable(role="user")` 并占有 `SessionPromptOwner(active_input_message_id = messageID)` 的窗口，在 `engine/host-recovery.ts:535-617` 中既不在 `discoverInterruptedStandaloneSessions` 也不在 `reclaimDeadStandbyPromptOwners` 的处理集合内。
   - **单源根治**：
     - 在 `engine/host-recovery.ts` 的 `discoverInterruptedStandaloneSessions` 中新增对 `SessionPromptOwnerTable`（`active_input_message_id IS NOT NULL`、关联未删除非归档非 `mission` 非 Task 的 `SessionTable` 与对应 `user` `MessageTable`、且不存在任何以该 `messageID` 为 `parentID` 的 assistant 回复，也未被 `strandedInboxMessageID` 覆盖）的候选发现 `strandedDirectInputMessageID`；
     - 在 `reconcileInterruptedStandaloneSessions` 中，当确认 `observed.observation === "dead_or_reused"` 且未被 `operatorInputStop` 中止时，调用 `SessionInboxRunner.recoverStrandedDirectInput({ sessionID, directory, messageID, expectedAuthority: observed.authority })`：在事务边界内重新校验仍是同一死亡 `SessionPromptOwner` 且无回复、非归档后，通过 `SessionPrompt.loop({ sessionID, reply_to_message_id: messageID })` 单源收敛，与并发同 ID 客户端重试严格竞争同一所有权，确保恰好结算一次。

4. **`EE-02`（P3 Fragmentation）冷恢复写入 `tool_result` 与 `assistant_turn` 使用不同时间基准导致时间线倒流 44–49 秒**：
   - **根因与根治**：`packages/opencorvus/src/session/message-row-writers.ts:288` 为 `assistant_turn` 使用逻辑完成时间 `persistedMessage.time.completed ?? time_created`，而 `updatePartRow`（line 646）为 `tool_result` 使用墙钟写盘时间 `time`。统一 `tool_result` 的事件时间基准为逻辑结束时间 `typeof endMs === "number" && Number.isFinite(endMs) ? Math.max(message.timeCreated, endMs) : time`，同时保持 `ToolPartOutcomeTable.time_created` 为写盘收据、`seq` 为严格单调序列权威。

5. **`EE-03`（P3 Fragmentation）Delivery Slice 决策日志遗漏结构化 `goalID` 修订版关联**：
   - **根因与根治**：`packages/opencorvus/src/orchestrator/delivery-slice-contract-tools.ts` 的 `add_goal`（line 127）、`modify_goal`（line 183）与 `delete_goal`（line 217）在调用 `createDecisionLog(taskID).append(...)` 时分别传入 `goalID: mutation.goalID`、`goalID: revision.goalID`、`goalID`，恢复结构化外键关联并复用既有 Task 归属校验。

6. **`EF-04`（P2 Contradiction）ACP 显式选择基础模型（`variant = null`）被转回 `undefined` 静默复活继承的高推理档位**：
   - **共享机制横向审计**：`acp/agent.ts` 用 `null` 表达“显式选择基础模型”，`acp/agent-options.ts:128` 也区分 `null` 与 `undefined`，但 `acp/agent-prompt.ts:253` 将 `variant: variant ?? undefined` 塌缩，且 `session/prompt/schema.ts`、`session/prompt/execution.ts`、`session/prompt/parts.ts:185-204` 及 `server/routes/session/execution-replay.ts` 缺失三态 `variant: string | null | undefined` 语义。
   - **单源根治**：在 `PromptInput`、`CommandInput`、`SessionInbox` 与 `preflightUserMessageModel` 全链路统一三态 `variant: z.string().trim().min(1).nullable().optional()`：`null` 表示显式基础模型（不继承配置与上轮 `carried` variant，最终落盘 `variant: undefined`）、`undefined` 表示未指定并正常继承、`string` 表示显式档位；`acp/agent-prompt.ts` 仅在 `variant !== undefined` 时透传 `{ variant }`（原样保留 `null`）。

7. **`EF-05`（P2 Bug）并发 ACP `set_config_option` 与 `set_mode` 竞态广播过期模型**：
   - **根因与根治**：在 `packages/opencorvus/src/acp/agent.ts` 中复用 `@/util/lock` 的 `withKeyedLock` 按 `sessionID` 串行化 `setSessionConfigOption` 与 `setSessionMode`（覆盖校验、状态提交与 `config_option_update` 广播），并在锁内始终基于提交后的最新 `this.sessionManager.get(session.id)` 计算响应与推送；不同会话保持并发。

8. **`EH-04`（Medium Contradiction，跨前后端）File Explorer 把真实 Git 合并冲突（`UU`）误标为普通修改 `M`**：
   - **单源根治**：
     - 后端：`packages/opencorvus/src/file/contracts.ts` 将 `File.Info.status` 扩展为 `z.enum(["added", "deleted", "modified", "conflicted"])`；`packages/opencorvus/src/file/indexing.ts:147-156` 在 `status()` 中最高优先级映射 `row.conflicted === true` 为 `"conflicted"`，且不被同路径其他行降级为 `"modified"`；
     - 前端：`packages/overlay/src/services/file-git-status.ts` 扩展 `FileGitStatus` 支持 `"conflicted"`（最高目录传播优先级 `4`、字母徽标 `"U"`、复用意义完全一致的既有权威词条 `"rsi.operation.conflict"` 零改动 `i18n/*.json`）；`packages/overlay/src/styles/primitives/file-row.css` 为 `[data-status="conflicted"]` 增加 `var(--bad)` 语义色（覆盖文件徽标与祖先目录圆点）。

### 2.2 Wave B — Overlay 桌面界面（8 项 `[CLEAN]`，零触碰 `i18n/*.json`）

9. **`EG-01`（High Bug）150% 缩放 + 长草稿 + 暂停队列时待发附件条被顶出视口顶部裁切且键盘焦点落于屏幕外**：
   - **根治**：协同修正 `packages/overlay/src/styles/surfaces/conversation.01-shell.css`、`composer.01-input.css` 与 `packages/overlay/src/components/ui/AutoGrowTextarea.tsx`：
     - `.chat-composer-stack` 在 `#solidChatComposer` 内设为弹性受约束列容器（`max-block-size: 100%; min-height: 0; overflow-y: auto; overscroll-behavior: contain;`）或将内部 `.chat-attachments`、`QueueDock` 与 `.chat-input` 纳入统一高度预算：`.chat-input` 允许收缩（`flex: 0 1 auto; min-height: 0`），`.chat-compose-row` / `.chat-textarea-wrap` 支持弹性收缩与内部滚动，`AutoGrowTextarea` 根据所在 `.chat-composer-stack` 可用剩余高度动态约束内联最大高度（同时确保在极端 150% 短视口下即使多附件 + 暂停队列 + 长草稿同时展开，整条输入栈都完整留在 `#solidChatComposer` 视口边界内，附件芯片与聚焦移除按钮始终 100% 可见、可滚动到达）。

10. **`EG-02`（Medium Bug）对话滚到底后底部 32px 渐隐雾层覆盖最后一条消息的统计与时间戳（对比度降至 `2.68:1`）**：
    - **根治**：在 `packages/overlay/src/styles/surfaces/conversation.01-shell.css` 中定义单一底端留白变量 `--conversation-end-clearance: calc(var(--conversation-composer-block-size) + var(--conversation-edge-fade-size))`，同时驱动 `.chat-scroll` 的 `padding-block-end` 与 `scroll-padding-block-end`，确保滚到底时末行元信息与操作按钮完全脱离底部渐隐层。

11. **`EG-04`（Medium Fragmentation）中文收件箱展开权限通知暴露产品生成的英文 `"Permission requested: manage_task"`**：
    - **根治**：
      - 后端：`packages/opencorvus/src/engine/interaction-request.ts` 在 `Event.InteractionRequested` 载荷中附带结构化 `toolName`（`requestType === "permission"` 时）；`packages/opencorvus/src/engine/mailbox.ts` 在 `MailboxItem` 中增加可选结构化字段 `toolName?: string`（从事件载荷读取，历史旧事件经 `interactionID` 从 `EngineInteractionRequestTable` 权威投影读取，不反解析自然语言）；
      - 前端：`packages/overlay/src/services/mailbox.ts` 同步透传 `toolName?: string`；`packages/overlay/src/utils/mailbox-presentation.ts` 接通词典中既有权威键 `"mailbox.permission_requested_summary"`（`"请求工具权限：{{tool}}。"` / `"Permission requested for {{tool}}."`），并在 `systemDetail` 中抑制纯重复的系统模板正文 `"Permission requested: <toolName>"`（零触碰 `i18n/*.json`）。

12. **`EG-05`（Low Historical Debt）Delivery Slices / Requirements 在右侧停靠栏与内容顶栏重复显示孤立数字计数并截断标签**：
    - **根治**：移除 `packages/overlay/src/components/Board.tsx` 中 `TaskScopePanelShell` 仅显示孤立数字的重复 `SurfaceHeader`，释放 34px 内容高度；在 `packages/overlay/src/app/WorkspacePanels.tsx` 的 tab badge 中统一使用 `formatNumber(...)` 本地化显示单一计数，避免标签与内容栏双源计数。

13. **`EG-06`（Low Historical Debt）`ChatComposer.submission.ts` 将已妥善处理的 4xx / 离线发送错误写入 `console.error`**：
    - **根治**：在 `packages/overlay/src/components/ChatComposer.submission.ts:438-441` 中统一识别预期已处理的客户端提交错误（`ApiError` 4xx、离线/网络中断 `TypeError`）且不输出 `console.error`，仅对未预期的内部异常记录 `console.error`。

14. **`EH-01`（Medium Bug）删除浏览器预览栏最后一个书签后键盘焦点丢失至 `BODY`**：
    - **根治**：在 `packages/overlay/src/components/BrowserPreviewPanel.tsx` 中实现统一的书签删除焦点交接：记录触发按钮与位置，删除后若原按钮脱离 DOM 且无新用户焦点，聚焦相邻剩余书签按钮，列表为空时复用既有 `recoverAddressFocus()`。

15. **`EH-02`（Low Fragmentation）短终端分屏（`<190px`）窄宽下搜索栏强行 `nowrap` 且隐藏滚动条导致计数与关闭按钮不可见**：
    - **根治**：在 `packages/overlay/src/styles/surfaces/inspector.06-terminal.css` 的 `@container terminal-pane (height < 190px)` 规则中恢复可见细滚动条（`scrollbar-width: thin`）、允许搜索框在窄宽下弹性收缩（`flex: 1 1 calc(92px * var(--ui-scale)); min-width: calc(76px * var(--ui-scale))`），并将关闭按钮（`:last-child`）通过 `position: sticky; inset-inline-end: 0; background: var(--chat-canvas);` 始终钉在右侧可见可点击。

16. **`EH-05`（Medium Bug）MCP Connections 重连（Connect -> Disconnect）卸载聚焦按钮导致键盘焦点丢失至 `BODY`**：
    - **根治**：在 `packages/overlay/src/components/settings/skill-market/McpServers.tsx` 与 `mcp-operations.ts` 中将发起触发元素传入 `handleMcpConnection(name, disconnect, event.currentTarget)`，在操作结算且作用域有效、原聚焦节点脱离或失焦至 `BODY` 时，按 `data-mcp-name` 重新定位当前行的启用态 `[data-ui="mcp-connection-action"]` 恢复焦点，绝不打断用户中途主动切换的新焦点。

17. **`EH-06`（Low Contradiction）自进化预算超上限 `100,000` 校验错误提示缺失上限值**：
    - **根治**：在不修改主目录脏文件 `i18n/*.json` 的前提下，在 `packages/overlay/src/components/settings/rsi-genome/Preferences.tsx` 的 `.rsi-qualify-error` 中将既有本地化提示 `t("rsi.policy.invalid_budget")` 与本地化数值区间 `(${formatNumber(0)}–${formatNumber(MAX_RSI_DAILY_BUDGET_USD)})` 组合展示，精准告知双语用户完整闭区间上限且零引入未翻译文字。

---

## 三、验证与验收计划

1. **后端正向行为契约测试**：新增 `packages/opencorvus/test/round35-worktree-24211-remediation.test.ts`（严格正向契约断言，零纯负向测试），覆盖 `EF-01`、`EF-02`（project & global + 独立项目放行）、`EE-01`（含与并发同 ID 客户端重试竞争恰好结算一次）、`EE-02`、`EE-03`、`EF-04`（`null` 基础模型 vs `undefined` 继承 vs 显式档位）、`EF-05`（并发 `set_config_option` + `set_mode`）、`EH-04`（后端 `File.status()` 冲突最高优先级）与 `EG-04`（后端结构化 `toolName` 投影），并回归相邻既有测试套件。
2. **Overlay 纯逻辑正向契约测试**：新增 `packages/overlay/test/round35-contracts.test.ts`（纯 TS 逻辑，零 DOM/UI 自动化），覆盖 `file-git-status` 冲突优先级与字母/文案键、`mailbox-presentation` 结构化权限摘要与模板正文抑制。
3. **静态工程与协议同步门禁**：同步工作树内 `packages/sdk/openapi.json`、`packages/sdk/js` 与双语 `api.mdx`，全绿通过三包 `typecheck`、`api:routes-check`、`docs:check`、`check:module-topology`、`check:package-topology`、`check:control-lease-owners`、`check:architecture-index`、`packages/overlay` `check:i18n` / `check:css-tokens` / `build`。
4. **可见有头 Chromium 实机视觉复核（端口 `24215` / `24225`）**：Windows Node.js Playwright（`headless: false`、`deviceScaleFactor: 1`、`--force-device-scale-factor=1`）连接隔离编译产物 `/ui`（`X-Opencorvus-Overlay-Ui-Source: directory`、`nonStreamingCount = 0`），逐项实机复验 `EG-01`、`EG-02`、`EG-04`、`EG-05`、`EG-06`、`EH-01`、`EH-02`、`EH-04`、`EH-05`、`EH-06` 并逐张人工 `read_file`（`high`）复核修复后截图。
5. **主工作目录汇入、全量预推送门禁与工作树清理**：核查主工作目录最新 `git status --short`，仅汇入零冲突已验证改动，执行 `git fetch origin main && git merge origin/main --no-edit`，经完整 `.husky/pre-push` 推送至 `origin/main`，确认全部提交入库后清理临时工作树与临时分支。

---

## 四、实施与验证交付账本

### 4.1 与最新 `origin/main`（`9fe60ad14`）合并对齐后的单源交付边界

- **执行期间已被 `origin/main`（`9fe60ad14`）上游收敛并采用主线单源实现（4 项，保留正向契约测试覆盖）**：
  - `EF-01`（`packages/opencorvus/src/tool/catalog-mcp-publications.ts`）：采用 `origin/main` 会话级 MCP 归属隔离单源实现，保留 `round35-worktree-24211-remediation.test.ts` 正向复验。
  - `EF-02`（`packages/opencorvus/src/provider/removal.ts`、`server/routes/provider.ts`、`server/routes/global-provider-routes.ts`）：采用 `origin/main` 既有 `ProviderInUseByAutomationError`（HTTP `409`）单源契约，同步对齐正向测试断言验证 project/global 拦截与独立项目放行。
  - `EG-01` / `EG-02`（`packages/overlay/src/styles/surfaces/conversation.01-shell.css`、`AutoGrowTextarea.tsx`）：采用 `origin/main` 的底部渐隐留白（`padding-block-end` / `scroll-padding-block-end`）与 `#solidChatComposer` / `.chat-composer-stack` 高度预算和内部滚动，同时零触碰主工作目录兄弟并发持有的 `AutoGrowTextarea.tsx`。
  - `EH-02`（`packages/overlay/src/styles/surfaces/inspector.06-terminal.css`）：采用 `origin/main` 的短终端查找栏自动折行（`flex-wrap: wrap`、`overflow-x: visible`、`flex: 1 1 calc(120px * var(--ui-scale))`）单源实现。

- **本轮净增落地的单源根因修复（12 项 + `EH-07` 尾零微美元兼容，零 `i18n/*.json` 改动）**：
  1. `EE-01`：`packages/opencorvus/src/engine/host-recovery.ts`、`session/inbox-replay.ts`、`session/inbox-runner.ts` — 死亡 `SessionPromptOwner` 下滞留直接用户输入的冷恢复发现与单源事务收敛（并发同 ID 重试恰好结算一次）。
  2. `EE-02`：`packages/opencorvus/src/session/message-row-writers.ts` — `tool_result` 事件采用逻辑结束时间 `outcome.time.end`（夹取不早于 `message.timeCreated`），消除与 `assistant_turn` 的时间线倒流。
  3. `EE-03`：`packages/opencorvus/src/orchestrator/delivery-slice-contract-tools.ts` — `add_goal` / `modify_goal` / `delete_goal` 向 `DecisionLog.append` 持久化结构化 `goalID`。
  4. `EF-04`：`packages/opencorvus/src/acp/agent-prompt.ts`、`session/prompt/schema.ts`、`session/prompt/parts.ts`、`session/command-exec.ts`、`runtime/harness-protocol.ts`、`server/routes/session/execution-replay.ts`、`session/harness-driver.ts`、`session/inbox-admission.ts`、`session/inbox-replay.ts`、`session/inbox.ts` — 全链路三态 `variant: string | null | undefined`（`null` 表示显式基础模型，不继承配置或上轮 `carried` 档位；通过元数据 `sessionInboxExplicitBaseVariant` 贯穿 SessionInbox 队列持久化），并同步 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/{sdk,types}.gen.ts` 与中英文 `api.mdx`。
  5. `EF-05`：`packages/opencorvus/src/acp/agent.ts` — 通过 `withKeyedLock(this.selectionLocks, sessionID, ...)` 按会话串行化 `setSessionConfigOption` 与 `setSessionMode`，确保基于最新已提交状态广播。
  6. `EG-04`（跨前后端）：`packages/opencorvus/src/engine/model.ts`、`engine/interaction-request.ts`、`engine/mailbox.ts`（在 `Event.InteractionRequested` 与 `MailboxItem` 新增结构化 `toolName`，对历史旧事件优先通过索引列 `event.interaction_id` 回查 `EngineInteractionRequestTable`）+ `packages/overlay/src/utils/mailbox-presentation.ts`（接通既有 `mailbox.permission_requested_summary` 并抑制重复英文模板 `"Permission requested: <toolName>"`）。
  7. `EH-04`（跨前后端）：`packages/opencorvus/src/file/contracts.ts`、`file/indexing.ts`（`File.Info.status` 新增 `"conflicted"` 最高优先级枚举）+ `packages/overlay/src/services/file-git-status.ts`、`styles/primitives/file-row.css`（最高目录传播优先级 `4`、红 `U` 徽标与 `rsi.operation.conflict` 无障碍标签）。
  8. `EG-05`：`packages/overlay/src/components/Board.tsx`、`app/WorkspacePanels.tsx` — 移除 `TaskScopePanelShell` 重复孤立计数 `SurfaceHeader` 并统一本地化 tab badge 计数。
  9. `EG-06`：`packages/overlay/src/components/ChatComposer.submission.ts` — 已妥善处理的 4xx / 离线网络错误不再写入 `console.error`。
  10. `EH-01`：`packages/overlay/src/components/BrowserPreviewPanel.tsx` — 书签移除后焦点交接至相邻书签，删除末项时恢复聚焦地址栏（`browser-preview-address-input`）。
  11. `EH-05`：`packages/overlay/src/components/settings/skill-market/McpServers.tsx`、`mcp-operations.ts` — MCP 重连完成后将脱离 DOM 的触发器焦点精确恢复至同行 `[data-ui="mcp-connection-action"]`。
  12. `EH-06`（含 `EH-07` 尾零微美元兼容）：`packages/overlay/src/components/settings/rsi-genome/model.ts`、`state.ts`、`Preferences.tsx` — 导出单一权威上限常量 `MAX_RSI_DAILY_BUDGET_USD = 100_000`，在预算校验错误中展示本地化闭区间 `(${formatNumber(0)}–${formatNumber(MAX_RSI_DAILY_BUDGET_USD)})`，并去除尾零后按 6 位微美元校验（`2.7500000` 通过、`0.0000001` 拒绝）。

### 4.2 自动化契约测试、协议同步与静态门禁证据

- **后端正向契约与回归测试（`OPENCORVUS_PROCESS_SUPERVISOR` 指向隔离工作树预编译守护进程）**：
  - `packages/opencorvus/test/round35-worktree-24211-remediation.test.ts`：9 / 9 PASS（覆盖 `EF-01`、`EF-02`、`EE-01`、`EE-02`、`EE-03`、`EF-04`、`EF-05`、`EH-04`、`EG-04`）。
  - `packages/opencorvus/test/acp-prompt-response.test.ts`：14 / 14 PASS。
  - `packages/opencorvus/test/round31-backend-astra-remediation.test.ts`：6 / 6 PASS。
- **Overlay 纯逻辑正向契约测试（零 DOM / 零 UI 自动化）**：
  - `packages/overlay/test/round35-contracts.test.ts`：2 / 2 PASS（6 expect calls，覆盖 `file-git-status` 冲突优先级/徽标/词条键与 `mailbox-presentation` 结构化权限摘要/模板正文抑制）。
- **类型检查、协议同步与全仓静态工程门禁（合并 `origin/main` 后二次复验全绿）**：
  - `packages/sdk/js` / `packages/opencorvus` / `packages/overlay` 三包 `typecheck` PASS；
  - `api:routes-check`、`docs:check`、`check:module-topology`、`check:package-topology`、`check:control-lease-owners`、`check:architecture-index`、`packages/overlay` `check:i18n` / `check:css-tokens` / `build` / `check-renderer-public-surface` 全部 PASS。

### 4.3 Windows Node.js 可见有头 Chromium 实机视觉复核（端口 `24215` / `24225`）

- 运行环境：Windows Node.js `playwright-core`（`headless: false`、`deviceScaleFactor: 1`、`--force-device-scale-factor=1`），连接隔离编译产物 `/ui`（响应头 `X-Opencorvus-Overlay-Ui-Source: directory`、`nonStreamingCount = 0`、`pageErrors = 0`），全部修复后截图均经 `read_file`（`MediaResolution="high"`）人工审阅确认：
  - `HOME-COMPOSER`（`post-HOME-composer-ok.png`）：首页输入框与底部工具栏完整未裁切（`composerHeight: 104`）。
  - `EG-01`（`post-EG-01-1024-zh-150.png`、`post-EG-01-1280-zh-150.png`、`post-EG-01-1024-en-150.png`）：`150%` 缩放 + 10 行草稿 + 2 个真实附件 + 暂停队列下，双附件芯片与聚焦移除按钮 100% 位于对话视口内部可见无裁切。
  - `EG-02`（`post-EG-02-bottom-fade.png`）：`1280×720` 浅色中文 `100%` 滚底后，`paddingBlockEnd === scrollPaddingBlockEnd === 164px`，末条消息时间戳距底部渐隐边界净空 `10px`（`538 <= 548`）。
  - `EG-04`（`post-EG-04-mailbox-zh.png`）：`1440×900` 深色中文收件箱展开权限项完整显示 `"请求工具权限：manage_task。"`，零重复英文 `"Permission requested: manage_task"`。
  - `EG-05`（`post-EG-05-slices-header.png`）：交付切片面板 `duplicateSurfaceHeaderCount: 0`，移除重复孤立数字顶栏。
  - `EG-06`：拦截 HTTP `400` 提交保留草稿且零 `[ChatComposer] submit failed` 控制台报错。
  - `EH-01`（`post-EH-01-bookmark-focus.png`）：删除最后一个书签后焦点恢复至 `INPUT [data-ui="browser-preview-address-input"]`（`aria-label="地址栏"`）。
  - `EH-02`（`post-EH-02-terminal-search.png`）：短（`144px`）窄（`280px`）分屏终端查找栏完整可读且关闭按钮 `×` 位于视口内（`closeRight: 1010 <= 1024`）。
  - `EH-04`（`post-EH-04-conflict-explorer.png`）：真实 `UU conflict.txt` 返回 `status: "conflicted"`，File Explorer 渲染红 `U`（`rgb(204, 34, 34)`）与 `aria-label="版本冲突"`。
  - `EH-05`（`post-EH-05-mcp-reconnect-focus.png`）：真实 Streamable HTTP MCP `atlas-local` 重连后焦点保留在同行 `[data-ui="mcp-connection-action"]`（`Disconnect`）。
  - `EH-06`（`post-EH-06-budget-range.png`）：输入 `100001` 禁用 Save 并显示 `"请输入大于或等于 0 的有效预算数值。 (0–100,000)"`；`2.7500000` 启用 Save；`0.0000001` 禁用 Save。
