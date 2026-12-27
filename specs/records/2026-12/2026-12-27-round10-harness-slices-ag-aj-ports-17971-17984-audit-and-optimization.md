# OpenCorvus Harness 第十轮 Astra 实机深度审计（Slices AG–AJ，端口 17971–17984，37 项活跃独立缺陷 / 30 项零冲突根治）与源码优化方案

> 日期：2026-12-27  
> 执行模型：主控 Agent + 本地 Astra（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`，4 路隔离实机只读审计）  
> 目标：系统暴露并根治 OpenCorvus Harness 中的破碎感、跨层矛盾、双源状态、静默失败与历史债。

## Recall（用户原始要求、约束与基线）

- **用户原始要求**：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **硬约束（依据 `AGENTS.md`）**：
  1. 先读源码、核验真实截图与日志证据、落盘本方案到 `specs/records/2026-12/`，再修改源码。
  2. 只修真实根因，维持单一事实来源，禁止 fallback、旧协议兼容层、影子状态或无分析补丁。
  3. 严格保护共享工作区并行会话的未提交改动：只修改当前 100% CLEAN 的源码文件；不改当前脏文件（如 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/*`、`packages/overlay/src/i18n/*.json`、`scheduler/event-definitions.ts`、`workspace-search-model.tsx`、`skill-controller.ts` 等），所有后端改动严格兼容现有 OpenAPI 契约。
  4. 非 UI 改动补齐聚焦正向契约测试（禁止负向断言）；禁止新增、修改或运行任何 UI 自动化测试；UI 改动必须经由真实 Node.js Playwright 可见 Chromium（`headless: false`）交互与人工截图目视复核，访问 `http://localhost:<port>/ui`（不单独启动 Vite）。
  5. 精确路径提交，提交后自动拉取合并、检查待推送集合、通过完整 `.husky/pre-push` 门禁推送至 `origin/main`（禁用 `--no-verify`）。
- **4 路隔离 Astra 实机审计汇总（零仓库写入，端口 `17971`–`17974` / `17981`–`17984`）**：
  - **Slice AG**（`17971`/`17981`，777 次 HTTP、3,688 条 SSE、153 次 SQLite、7 次冷重启）：9 项实机复现（2 项已随并行改动收敛：`AG-01`/`AD-02`、`AG-09`；**7 项仍可复现：3 P1 · 3 P2 · 1 P3**）。证据目录：`scratch/r10/slice-ag/Slice-AG-Audit.md`。
  - **Slice AH**（`17972`/`17982`，702 次 HTTP、29 次 CLI、1,646 条 SSE、655 次 SQLite、4 次冷重启）：**8 项确证缺陷（4 P1 · 4 P2）**。证据目录：`scratch/r10/slice-ah/Slice-AH-Audit.md`。
  - **Slice AI**（`17973`/`17983`，可见 Chromium，188 组 PNG+DOM JSON，2,312 条网络响应，0 `pageerror`）：**10 项确证缺陷（5 P2 · 5 P3）**；主控已目视核验 8 张代表性截图。证据目录：`scratch/r10/slice-ai/Slice-AI-Audit.md`。
  - **Slice AJ**（`17974`/`17984`，可见 Chromium，309 组 PNG+DOM JSON，19 个设置页 × 双语、27 个通道编辑器、1,478 条网络响应，0 `pageerror`）：**12 项确证缺陷（8 P2 · 4 P3，其中 `AJ-09` 已见并行修复待重建复验）**；主控已目视核验 10 张代表性截图。证据目录：`scratch/r10/slice-aj/Slice-AJ-Audit.md`。
- **合计**：39 项实机发现 → 37 项活跃独立缺陷（**7 P1 · 20 P2 · 10 P3**）；本轮实施 **30 项零冲突源码修复（覆盖全部 7 项 P1、17 项 P2、6 项 P3）**，**3 项已由并行改动收敛**，**6 项纯脏文件项（+ `AI-04` OpenAPI 扩展字段）诚实记录延后**。

## 问题深度分析与分波次实施计划

### Wave 121 — 后端、通道运行时与会话/调度/记忆/产物/技能/供应商核心（16 项：全部 7 P1 · 8 P2 · 1 P3）

1. **`AG-03`（P2，解锁 `AC-03`）— `packages/opencorvus/src/provider/removal.ts`**
   - 根因：全局删除供应商未清理无独立声明项目下的会话 `configOverlay`，且未将活跃 `AutomationTable` 绑定纳入依赖盘点，同时在保留共享凭证时仍将 `credential` 标为 `"absent"` 与 `residue` 冲突。
   - 修复：全局删除时清理所有未独立声明该供应商的项目会话覆盖；依赖盘点纳入未删除自动化任务绑定；若凭证实际存在且被有意保留，据实报告 `credential: "residue"`（沿用现有 OpenAPI 枚举）。
2. **`AG-04`（P1，扩展 `AC-03`）— `packages/opencorvus/src/session/wake.ts`、`packages/opencorvus/src/scheduler/automation/failure.ts`、`packages/opencorvus/src/session/loop-active-turn.ts`**
   - 根因：定时自动化唤醒未在落盘前强制校验显式模型可用性，且终态失败时未退役已落盘的 `msg_automation_*` 的 `pendingDelivery`，导致后续无关普通用户消息将该失败定时指令一并打包发给新模型。
   - 修复：`SessionWake` 对 `scheduler.automation` 开启 `requireAvailableModel: true`；`appendAutomationFailureReceipts` 在 `retryAt === null`（终态 `failed`）同事务清除对应唤醒消息的 `pendingDelivery`；`loop-active-turn.ts` 的 `retiredInputs` 兜底排除已终态失败的自动化唤醒消息。
3. **`AG-05`（P2，解锁 `AC-04`）— `packages/opencorvus/src/skill/manager.ts`**
   - 根因：`SkillManager.install` 仅在 `if (policy)` 分支校验重名技能归属，省略 `policy` 时返回 200 并触发双定义隔离隐藏。
   - 修复：移除 `if (policy)` 条件限制，任何安装路径均在修改全局配置前校验显式重名冲突并抛出携带双路径的 `Skill.InvalidError`。
4. **`AG-06`（P3，解锁 `AC-05`）— `packages/opencorvus/src/skill/manager.ts`、`packages/opencorvus/src/skill/publication-recovery.ts`**
   - 根因：含嵌入 NUL 字节（`\0`）的本地技能路径绕过前置校验，在 `stat` 抛出未捕获 `TypeError` 返回 HTTP 500。
   - 修复：在路径校验入口与 `validateSkillDirectory` 中拦截含 NUL 字节及 `ERR_INVALID_ARG_VALUE`，统一映射为类型化 400 `SkillLocalSourceError`。
5. **`AJ-01`（P2）— `packages/opencorvus/src/skill/manager.ts`**
   - 根因：`SkillManager.remove` 先调用 `patchGlobal` 后调用 `pruneGrants`，导致全局配置校验因项目 `chat.skills` 显式授权悬空引用而返回 400 `ConversationCapabilityInvalidAssignmentError`，清理逻辑从未执行。
   - 修复：先验证写入所有权不会因低优先级全局文件残留，再在 `patchGlobal` 之前执行 `pruneGrants()`（并在 `patchGlobal` 异常时保持可重试语义），消除跨作用域卸载死锁。
6. **`AG-07`（P1）— `packages/opencorvus/src/server/routes/squad-route-operations.ts`**
   - 根因：卸载专家团仅替换配置与根会话 `prompt_profile`，忽略活跃及可恢复 Mission 会话不可变的 `metadata.mission.expertSquadIDs`，导致后续 `/mission/wake` 搁浅。
   - 修复：在 `replacePackageReferences`（卸载 `beforeRemove` 钩子）中扫描受影响范围所有未删除 Mission 的 `expertSquadIDs`，存在引用时抛出已有 HTTP 400 `ExpertSquadPackageError` 并列出阻塞 Mission ID。
7. **`AG-08`（P1）— `packages/opencorvus/src/continuous-goal/admission.ts`**
   - 根因：非可重试 `APIError` 阻塞后用户显式 `PATCH status: "active"` 恢复，`nonRetryableProviderErrorForGoal` 已放行新修订，但 `idleGoalFrontier` 缺少对应前沿分支，导致目标永远停留在 `active` 不再续跑。
   - 修复：在 `idleGoalFrontier` 中对已落定的非可重试 `APIError`（当 `assistant.settledSeq <= goalReplyBoundary(owner.sessionID, goal.revision)`）返回绑定当前修订的前沿 `${info.id}:${goal.revision}`，单次准入、保留原预算、再报错再阻塞。
8. **`AH-01`（P1，解锁并扩展 `AE-02`）— `packages/opencorvus/src/session/command-exec.ts`、`packages/opencorvus/src/session/inbox-admission.ts`、`packages/opencorvus/src/session/inbox.ts`**
   - 根因：忙碌态 `POST /:sessionID/command` 绕过 `SessionInbox` 直接落盘消息并抢跑排队中的较旧输入，甚至与旧输入合并到同一回复；而队列文本本身不包含命令语义。
   - 修复：当会话处于执行态或 `SessionInbox` 已有待处理条目时，`SessionPrompt.command` 在前置校验命令与模型后，通过 `SessionInbox` 单一排序权威以 `metadata.sessionCommand` 入队 `next_turn` 并等待该 `messageID` 专属回复；`claimAndAdmitSessionInbox` 按严格 FIFO 顺序展开命令模板、持久化该 `messageID` 并在回复落定时发布 `Command.Event.Executed`。普通队列纯文本仍保持字面语义，零 OpenAPI 变更。
9. **`AH-02`（P1）— `packages/opencorvus/src/session/inbox-admission.ts`、`packages/opencorvus/src/session/inbox.ts`、`packages/opencorvus/src/session/prompt/owner.ts`**
   - 根因：队列准入期触发确定性拒绝（如 `fail_closed` 钩子 `DeclarativeHookBlockedError`、`ProviderModelNotFoundError`、命令参数错误）时，`returnClaim` 未退役当前 `inbox_wake_seq` 且以普通释放流转 handoff，引发死循环无限自唤醒，策略放宽后还会静默补跑历史被拒输入。
   - 修复：对确定性非可重试准入错误，在 `SessionInbox.returnClaim` 同事务内退役当前 `ownerGeneration` 唤醒并清空 handoff（使队列立即转入 `parked` 保留可编辑原条目）、同时发布原始类型化 `Session.Event.Error` 到事件总线，等待用户显式编辑或点击恢复后再执行。
10. **`AH-03`（P1）— `packages/opencorvus/src/session/loop-active-turn.ts`**
    - 根因：`/fork` 保留了源队列消息的 `deliveryLane`，`loop-active-turn.ts` 在 `startsWithQueuedInput` 检查尾消息时未排除带 `copySources` 的复制历史（含未完成复制工具助手），导致分叉子会话在新输入前对历史复制内容多触发一次模型调用。
    - 修复：在 `loop-active-turn.ts` 中把携带 `copySources` 的尾部消息一律视为无调度权的历史上下文，确保新 `inboxWake` 优先准入本地新排队输入。
11. **`AH-04`（P2）— `packages/opencorvus/src/session/fork-session.ts`、`packages/opencorvus/src/session/message-bundle.ts`、`packages/opencorvus/src/session/message-row-writers.ts`**
    - 根因：分叉复制非快照消息时，普通部件（`step-start`、`reasoning`）采用当前复制时钟，而工具请求沿用源工具开始时间，导致合并排序后 `tool` 倒挂在 `step-start`/`reasoning` 之前。
    - 修复：`fork-session.ts` 提取源部件 `orderKey` 中的原始 `timeCreated` 传入 `writeMessageContent` → `updatePartRow` 的 `copiedPartTimes`，统一按源时间序列重绑新 ID。
12. **`AH-05`（P1）— `packages/channel-runtime/src/adapters/dingtalk.ts`**
    - 根因：`DingTalkAdapter.post` 对空响应体、`{}` 及 `{ ok: false }` 的 HTTP 200 均返回确认回执并持久化为 `confirmed`。
    - 修复：强制校验响应体为合法 JSON 对象且明确包含 `errcode === 0`（且 `ok !== false`），否则抛出 `DeliveryRejectedError` 拒绝确认。
13. **`AH-06`（P2）— `packages/opencorvus/src/session/inbox-admission.ts`、`packages/opencorvus/src/server/routes/session/inbox.ts`、`packages/opencorvus/src/agent/worker-turn-adapter.ts`**
    - 根因：队列前置模型校验仅在 `variant !== undefined` 时运行，省略 `variant` 会接收不存在模型并在执行期被 `worker-turn-adapter.ts` 包装为 `NamedError.Unknown`。
    - 修复：在助手与 Mission 队列前置校验中对 `input.model !== undefined || input.variant !== undefined` 统一执行 `requireAvailableModel: true`；`worker-turn-adapter.ts` 直接发布 `e.toObject()` 保留 `ProviderModelNotFoundError` 原始类型。
14. **`AH-07`（P2）— `packages/opencorvus/src/memory/cross-session-coordinator.ts`**
    - 根因：`syncProject` 在完成项目抽取与整理后无条件等待 `GlobalUserMemory.organize` 抛出异常，导致单个全局整理失败使所有项目的 `/experimental/project-memory/organize` 返回 500。
    - 修复：保留中断取消透传；捕获 `GlobalUserMemory.organize` 的非取消异常并读取其已持久化状态返回，保障项目抽取与项目记忆结果独立成功交付。
15. **`AH-08`（P2）— `packages/opencorvus/src/artifact-space/query.ts`**
    - 根因：产物空间投影直接透传序列化 `source_download_json`，未核验附件库中底层字节是否存在。
    - 修复：读取产物列表/详情时复用附件存储存在性校验，若底层托管附件文件缺失则将可执行的 `sourceDownload` 置为 `null`（保留不可变元信息与历史记录），文件恢复后自动重新可用。
16. **`AI-04` 后端（P2）— `packages/opencorvus/src/session/rewind.ts`**
    - 根因：`preview()` 仅收集历史变更路径而未比对当前磁盘状态，导致已删除/已复原文件在二次预览时仍被重复承诺。
    - 修复：在 `preview()` 中复用与 `applyRewindPlan` 一致的当前磁盘与 before-image 校验，过滤已与目标一致的无变更路径（如已不存在的新建文件）。（说明：为不改动当前并行脏文件 `openapi.json`，`plannedChanges` 扩展字段延后至 SDK 同步窗口，当前预览不再重复承诺已生效路径。）

### Wave 122 — Overlay Slice AI & AJ 零冲突前端优化（14 项：9 P2 · 5 P3，零 `i18n/*.json` 冲突）

1. **`AI-01`（P2）— `packages/overlay/src/services/file-workbench/documents.ts`、`packages/overlay/src/components/FileEditorPane.draft-actions.ts`**
   - 重复打开（如 `Ctrl+P`）已激活工作区标签页及窗口重新获得焦点时，触发既有 `requestOpenFileDiskCheck`，自动刷新干净快照与大纲或提示冲突/文件删除。
2. **`AI-02`（P2）— `packages/overlay/src/styles/surfaces/artifacts*.css` / `conversation.01-shell.css`**
   - 对共享渲染文档内容容器 `[data-document-selection-root]` 与 `.msg-artifact-document` 显式启用 `user-select: text; -webkit-user-select: text;`，修复停靠栏、全屏展开与产物空间无法划词引用。
3. **`AI-03`（P2）— `packages/overlay/src/styles/surfaces/header.css`**
   - 为 `.session-fork-lineage` 与 `.session-fork-lineage__pill` 设定最小内联尺寸并调低压缩权重，防止长标题将来源会话链接挤成 0px 宽的不可见焦点陷阱。
4. **`AI-05`（P2）— `packages/overlay/src/components/CommandPalette.tsx`、`CommandPalette.commands.ts`、`services/workspace.ts`、`QuickOpenDialog.tsx`**
   - 将打开命令面板前的原始焦点目标传递至二级弹窗（目录路径输入、`Quick Open`），取消二级弹窗时准确还原焦点而非落到 `BODY`。
5. **`AI-06`（P3）— `packages/overlay/src/components/QuickOpenDialog.tsx`**
   - 在快速打开弹窗顶部显式展示当前搜索所属的工作区项目名（含完整路径 tooltip 与无障碍说明），消除产物空间筛选他项目时的作用域歧义。
6. **`AI-08`（P3）— `packages/overlay/src/components/ArtifactSpaceInspector.tsx`、`ArtifactFrame.tsx`、`ArtifactActions.tsx`**
   - 当外层产物空间检查器已展示同源文件的直接下载按钮时，内层视图抑制重复的同源单文件下载入口；且单导出文件直接触发下载而非套一层单项下拉菜单。
7. **`AI-09`（P3）— `packages/overlay/src/components/FloatingStatusHud.tsx`**
   - 在会话级 HUD 用量弹层同样展示 `Requests` 请求总次数，使总输出词元与定时步均速样本口径一目了然。
8. **`AI-10`（P3）— `packages/overlay/src/services/rewind.ts`**
   - 修复英文回退确认中 `1 checkpoints`、`1 workspace file(s)`、`1 later messages` 的单复数语法问题（不改脏文件 `i18n/*.json`）。
9. **`AJ-02`（P2）— `packages/overlay/src/services/provider-discovery.ts`、`packages/overlay/src/components/settings/providers/views.tsx`、`controller.ts`**
   - 当作用域尚未配置默认模型（`!appStore.config?.model`）时，在模型服务商页点击使用模型同步写入作用域 `config.model`，并在自定义供应商行提供显式设为当前模型操作，彻底打通通用设置推理强度与自进化评测模型配置闭环。
10. **`AJ-03`（P2）— `packages/overlay/src/components/ui/ArmedConfirmButton.tsx`、`packages/overlay/src/components/settings/providers/views.tsx`**
    - 为 `ArmedConfirmButton` 增加 `onArmedChange` 回调，在自定义供应商删除/断开进入确认态时于行内**可见**展示完整凭证与作用域影响说明（保留无障碍播报）。
11. **`AJ-04`（P2）— `packages/overlay/src/components/settings/providers/model.ts`**
    - 放宽 `canDisconnect` 判定：只要 `providerApiKeyConfigured(id) === true` 即提供独立 `Disconnect` 清除密钥按钮，保留端点与模型定义。
12. **`AJ-05`（P2）— `packages/overlay/src/components/settings/UsagePanel.tsx`**
    - 当供应商或模型行存在用量但 `billing.pricedTokens === 0` 时显示本地化“未定价”标签而非误导性的 `US$0`。
13. **`AJ-06`（P2）— `packages/overlay/src/components/FileChangesView.tsx`**
    - 空状态增加 `props.groupsSettled !== false` 守卫，消除刷新差异期间错误显示“Git 工作区干净”的瞬态矛盾。
14. **`AJ-08`（P2）— `packages/overlay/src/components/settings/providers/provider-scope.ts`**
    - 将已完成的供应商连通性测试结果缓存在作用域模块级缓存（随 `onProviderMutation` 真实变更失效），切换设置标签页不再丢失“连接失败/已验证”结果。

## 并行脏文件延后项与已收敛项

- **已由并行提交/改动收敛（3 项）**：`AG-01`（`AD-02`）、`AG-09`、`AJ-09`（`focusSearchInput`）。
- **因共享工作区脏文件严格延后（6 项 + 1 项 OpenAPI 字段）**：
  - `AG-02`（P2）：`scheduler/event-definitions.ts`、`scheduler/event-projection.ts` 脏。
  - `AJ-07`（P2）：`workspace-search-model.tsx`、`file/replace-plan.ts`、`file/ripgrep.ts` 脏。
  - `AJ-10`（P3）：`settings/skill-market/skill-controller.ts`、`presentation.ts` 脏。
  - `AI-07`（P3）、`AJ-11`（P3）、`AJ-12`（P3）：纯 `packages/overlay/src/i18n/zh-CN.json` / `en-US.json` 文案调整（双文件均脏）。
  - `AI-04` 逐路径动作明细 OpenAPI 字段：待 `packages/sdk/openapi.json` 干净后同步扩充。

## 验证与交付记录

1. **后端与通道正向契约测试（20/20 PASS）**：
   - `bun test --cwd packages/opencorvus test/round10-wave121-astra-remediation.test.ts`：**14 pass / 0 fail（32 expect）**，逐项验证 `AG-03..AG-08`、`AH-01`、`AH-03`、`AH-04`、`AH-06`、`AH-07`、`AH-08`、`AI-04`、`AJ-01` 正向契约。
   - `bun test --cwd packages/channel-runtime test/round10-dingtalk-ack-contract.test.ts`：**6 pass / 0 fail（6 expect）**，覆盖 `AH-05` 钉钉 HTTP 200 显式 `errcode: 0` 回执确认与空响应/`{}`/`ok: false`/非零错误码/非 JSON 拒收契约。
2. **Overlay 纯逻辑正向契约测试（4/4 PASS）**：
   - `bun test --cwd packages/overlay test/round10-wave122-ui-contracts.test.ts`：**4 pass / 0 fail（15 expect）**，覆盖 `AI-10` 英文单复数、`AJ-05` 未定价费用展示、`AJ-04` 仅密钥自定义供应商 `canDisconnect`、`AJ-08` 含微任务 `createEffect` 刷盘后的跨标签测试结果持久化与真实变更失效。
3. **静态与生产构建门禁**：
   - `packages/channel-runtime`、`packages/opencorvus`（本轮改动文件 0 报错）、`packages/overlay`（本轮改动文件 0 报错）类型检查通过；
   - `packages/overlay` `check:i18n`（2 语言 / 5,937 键）、`check:css-tokens`（15,030 引用 / 288 令牌无环）、`vite build`（`main-GSSUW4lX.js`）与 `check:renderer-surface` 全部退出码 0。
4. **可见 Chromium 实机交互与人工目视复验（隔离端口 `17975` / `17985`，`headless: false`，0 `pageerror`，0 失败请求，0 监听端口残留）**：
   - 经由 Node.js Playwright 访问 `http://127.0.0.1:17975/ui` 全量跑通并逐张人工目视复核 9 张截图（`r10-00`–`r10-08` 及 `r10-05b`）：
     - `AI-01`：外部修改 `stale.md`（`# ORIGINAL-A1` → `# CHANGED-R10-B2`）后 `Ctrl+P` 重选自动刷新磁盘快照与大纲（`r10-03`）。
     - `AI-02`：产物空间 `R10 Winter Brief` 文档容器 `userSelect === "text"`，真实划选 `Revision A1 select` 并弹出 `Quote to AI` / `Comment to AI` 浮条（`r10-05b`）。
     - `AI-03`：超长标题分叉页头父链接保持 `37.91px × 26px` 清晰可见且可直接点击跳转父会话（`r10-01`）。
     - `AI-05` & `AI-06`：命令面板二级打开 `Quick Open` 顶部显式展示 `proj-alpha` 工作区作用域，按 `Escape` 焦点精确还原至 `#chatTextarea`（`r10-02`）。
     - `AI-08`：产物空间 `brief-r10.md` 检视器外层保留唯一 `Download`、内层去重（总计 1 枚按钮，`r10-05`），右侧停靠栏单文件直接一键下载无冗余下拉（`r10-04`）。
     - `AI-09`：会话级 HUD 弹层展示 `Calls: 5`（首次目视发现 `floating_hud.meta.requests` 在会话页签显示为 `Requests today` 的措辞冲突，已当场修正为 `usage.table_calls` 并重建复验确认，`r10-04`）。
     - `AJ-02`：自定义供应商行渲染 `Use r10-mini`，点击后前置持久化 `config.model = "r10local/r10-mini"`（`r10-06`）。
     - `AJ-03`：点击 `Delete` 进入确认态时于供应商卡片整行通栏（`grid-column: 1 / -1`）显示完整作用域与共享密钥警示横幅（`r10-07`）。
     - `AJ-04`：仅密钥自定义供应商行清晰呈现独立 `Disconnect` 按钮（`r10-06`）。
     - `AJ-05`：用量总览卡片与模型表行均显示 `Unpriced tokens`，不再误报 `$0`（`r10-08`）。
     - `AJ-08`：触发 `Connection failed` 后切换至 `About` 再返回 `Providers`，红色失败徽章与 `Connection failed · r10-mini` 提示框完整保留（首次实机捕获 `createEffect(on(providerScope, ...))` 挂载即误清缓存，已根治并重建复验通过，`r10-06`）。
5. **精确路径交付提交**：
   - Wave 121（后端与通道运行时 20 文件）：`072986d17`
   - Wave 122（Overlay 21 文件，含 2 个共享文件的精准 hunk 隔离提交；另有 `header.css` 的 `AI-03` 与 `ArmedConfirmButton.tsx` 的 `AJ-03` 已随 `7c6650222` / `3cd8e469e` 进入主线）：`0dc6879db`
