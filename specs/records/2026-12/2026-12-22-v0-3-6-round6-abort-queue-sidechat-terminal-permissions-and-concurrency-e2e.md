# `v0.3.6`（`3769f22bc`）第六轮流式中断、队列高阶编辑、引用与侧聊、实时终端、权限审批与双会话并发端到端验证方案

- **日期**：2026-12-22
- **审计基线**：`3769f22bc`（已包含 Bug #25/#28/#29/#30/#31/#32/#33/#34 修复，工作区与暂存区干净）

## Recall

- **用户原始要求**：“再次进行一次测试”（沿用要求：基于当前最新代码使用真实 OpenAI 凭据进行端到端可见桌面端图形用户界面（Graphical User Interface，简称 GUI）与算法测试，深挖并修复所有真实前端与算法缺陷）。
- **本轮聚焦全新未覆盖高风险交互面与并发链路**（全程隔离 `OPENCORVUS_HOME` `gui-e2e-r6-home` + 隔离 Git 工程 `gui-e2e-r6-workspace` + 独立端口 `127.0.0.1:15854`；Node.js Playwright `headless: false`、`1440×900`；逐张 `read_file` 人工审图；**0 console errors、0 page errors、0 异常 HTTP 4xx/5xx**）：
  1. **Phase 1 — 多条 `QueueDock` 编排 + 流式中断（`Stop`）+ Parked 挂起队列恢复**：
     - 真实 OpenAI（`openai/gpt-6.1-sol`）长流式生成期间连续入队 2 条追问（触发多条折叠头部 `queue-dock-toggle`），依次验证 **上移排序（`queue-dock-move-up`）**、**行内编辑并保存（`queue-dock-edit` / `queue-dock-inline-editor` / `queue-dock-edit-save`）**、**流式中断（`composer-active-stop`）** 进入 **`data-parked="true"`** 挂起态、**删除单条（`queue-dock-remove`）** 与 **立即发送/恢复执行（`queue-dock-send-now` / `queue-dock-resume-all`）** 收敛出真实 OpenAI 回复。
  2. **Phase 2 — 轮次控制（`ConversationTurnControl`）+ 文本划选引用（`QuotationSelection`）+ 侧聊（`SideChatPanel`）+ 单轮分叉（`conversation-turn-fork`）**：
     - 验证单轮消耗统计弹层（`conversation-turn-usage-popover`）、单轮复制反馈（`conversation-turn-copy`）、划选助手正文触发浮动工具条（`Quote` 插入 `QuotationChip` 并随发送清空；`Ask in side chat` 打开 `SideChatPanel` 并由真实 OpenAI 独立回复不污染主会话）及单轮分叉（`conversation-turn-fork`）。
  3. **Phase 3 — 双会话并发真实 OpenAI 流式执行 + 高频会话切换隔离**：
     - 在同一工作区创建会话 A 与会话 B，同时驱动两条真实 OpenAI 流式回复，并在双流并行期间反复切换 `A -> B -> A`（同时保留未发送草稿），验证流式增量、草稿、悬浮指标栏（Heads-Up Display，简称 HUD）与终态收敛严格隔离、零串扰。
  4. **Phase 4 — 权限模式切换（`ComposerPermissionControl: ask`）+ 真实交互权限审批卡（`PermissionRequestContent` / `InteractionCard`）**：
     - 切换为 `Ask` 模式，由真实 OpenAI 请求执行 Shell 命令触发实时权限审批卡，展开 `Exact scope`，点击 **Allow once** 放行并验证真实命令输出返回，再切回 `Workspace auto`。
  5. **Phase 5 — `QuickOpenDialog`（`Ctrl+P`：文件 / `@symbol` / `:line`）+ `ConversationSearchDialog` + 完整 `Git` 生命周期（Stage / Unstage / Commit / History / Discard）**：
     - 实测 `Ctrl+P` 三种跳转模式、对话全文搜索并高亮定位原消息、修改代码后通过 `Review -> Git` 完成暂存/取消暂存/提交/历史抽屉核验与 `Discard` 确认弹层。
  6. **Phase 6 — 右侧栏实时伪终端（Pseudo-Terminal，简称 PTY `TerminalPanel`）**：
     - 打开内置终端执行真实命令、触发分屏（`data-split="true"`）与终端内搜索（`Ctrl+F`）。
  7. **Phase 7 — `ContinuousGoalControl` 全生命周期 + 浅色主题（Light）与中文（`zh-CN`）视觉本地化巡检**：
     - 切换为 `zh-CN` 与浅色主题（`View -> Light`），通过 `/goal` 创建真实持续目标，验证底部 HUD 状态徽章与自动启动，停止触发暂停后通过 HUD 弹层填写验收证据完成目标闭环，并对全界面浅色中文呈现进行人工审图。
- **硬约束**：
  - 严禁触碰宿主机运行中服务（`7878`/`15124`）、默认用户 AppData 数据库或无关进程；隔离 `auth.json` 保持 `refresh: ""`。
  - 禁止新增/修改/运行 UI 自动化测试；仅使用可见桌面浏览器真实操作 + `read_file` 人工审阅截图。
  - 禁止负向断言测试、fallback（后备路径）、旧协议兼容层或 `--no-verify`。
  - 凭据内容不得写入日志、spec 或提交。
- **已读资料与基线事实**：
  - `HEAD = 3769f22bc`，工作区与暂存区干净；已审查 `QueueDock.tsx`、`ConversationTurnControl.tsx`、`QuotationSelection.tsx`、`SideChatPanel.tsx`、`ComposerPermissionControl.tsx`、`PermissionRequestContent.tsx`、`InteractionCard.tsx`、`InteractionDialogHost.tsx`、`QuickOpenDialog.tsx`、`ConversationSearchDialog.tsx`、`ChangesPanel.tsx`、`VcsCommitForm.tsx`、`terminal/views.tsx`、`ContinuousGoalControl.tsx`、`ChatComposer.tsx`、`ChatComposer.submission.ts`、`OverlayRoot.tsx`、`welcome-suggestions.ts`、`store/messages.ts`、`services/chat.ts`、`services/tree/commit.ts` 与 `services/tree-writer.ts`。

---

## 一、本轮发现与修复缺陷清单

| 编号 | 级别 | 范围 | 可观察现象 | 根因分析 | 根因修复方案 | 验证状态 |
| --- | --- | --- | --- | --- | --- | --- |
| **Bug #35** | P1 | `packages/overlay`（`src/services/welcome-suggestions.ts`） | 打开首页/新对话启动器时，下方出现误报错误横幅 `"Could not refresh suggestions."`（`dev.log` 记录 `POST /global/welcome-suggestions/refresh` 在 `15006ms` 处被客户端中止 `499`，13 秒后服务端实际大语言模型（Large Language Model，简称 LLM）生成 5 条推荐成功）。 | 服务端 `packages/opencorvus/src/memory/welcome/runtime.ts:219` 为真实 LLM 生成设置了 `totalMs: 25_000`（且含 keyed lock 等待），而客户端 `refreshWelcomeSuggestions` 调用 `apiJson` 时遗漏 `serverSettledRequest(...)`，被传输层默认 `15,000ms` 客户端超时提前中止。 | 在 `welcome-suggestions.ts` 为 `refreshWelcomeSuggestions` 包裹 `serverSettledRequest(...)`（同时保留调用方 `options.signal` 取消边界）；在 `packages/overlay/test/wave34-overlay.test.ts` 新增正向契约单元测试校验 `timeoutMilliseconds: null`。 | 已通过单测与重建后可见 GUI 实测验证（`P4_BUG35_NO_SUGGESTIONS_ERROR: true`，服务端 `welcome page quick-start suggestions refreshed count=5` 零 `499` 中止） |
| **Bug #36** | P1 | `packages/overlay`（`ChatComposer.submission.ts` / `ChatComposer.contract.tsx` / `OverlayRoot.tsx`） | 在会话 A 刚发出消息、正处于流式响应期间（`POST /session/:id/message` 尚未返回），用户切到新对话启动器或会话 B 时，目标界面的发送按钮被锁死（置灰）且按 `Enter` 被静默丢弃，必须等待会话 A 整轮流式（20–120 秒）结束才能重新发送。 | `<ChatComposer>` 在 `OverlayRoot.tsx` 中跨会话持久化复用，但 `ChatComposer.submission.ts` 将 `submitting` 定义为无作用域全局布尔信号；用户切离会话 A 后 `ownsScope()` 为 `false` 跳过解锁，`finally` 需等到整轮 `POST /session/A/message` 结束才运行。横向审计同步发现 `OverlayRoot.tsx:412` 的 `missionLauncherSubmitting() \|\| expertSquadLauncherSubmitting()` 未限定在启动器作用域（`!activeTaskID() && !activeSessionID()`）。 | 在 `ChatComposer.contract.tsx` 新增 `ActiveComposerSubmission` 与纯判定函数 `isComposerSubmissionActiveForScope`，在 `ChatComposer.submission.ts` 将提交锁绑定到 `{ generation, key, epoch }`（并在 `onScope`/`onDispatch` 同步启动器→新会话的提升作用域、在 `onAccepted`/`finally` 按 generation 精确释放）；在 `OverlayRoot.tsx` 将启动器提交态限定于启动器视图；在 `composer-accepted-cleanup.test.ts` 补齐 2 项正向单测。 | 已通过单测与重建后可见 GUI 实测验证（`P3_BUG36_LAUNCHER_UNLOCKED_WHILE_A_STREAMS: true`，双会话并发流式无缝发送且 `aSettled=true bSettled=true` 零串扰） |
| **Bug #37** | P1 | `packages/overlay`（`store/messages.ts` / `services/chat.ts` / `services/tree/commit.ts` / `services/tree-writer.ts`） | 会话 A 派发消息后用户切至会话 B 再切回仍在流式输出的会话 A 时，会话 A 顶部已显示用户消息与流式回复，但底部输入框仍滞留原提示词且侧栏仍挂 `Draft` 徽章（`r6-08` 审图发现），按 `Enter` 会误将原消息重复入队。 | `store/messages.ts:54` 的 `retireChatRequestProjection()` 注释声明“已派发请求保留其回执”，但实现直接将 `chatRequest` 置空丢弃了 `onAccepted` 回调；同时 `commitPreparedConversationView` 与 `ingestPersistedConversationMessage` 在回填已持久化用户消息时未调用 `acknowledgeChatRequestMessage`，导致切回会话 A 时草稿直至整轮 HTTP 流结束后才清除。 | 在 `store/messages.ts` 引入 `dispatchedSessionReceipts` 映射保存已派发会话回执（`retireChatRequestProjection` 仅中止未派发的准备阶段并保留已派发回执，`abortChatRequest` 与 `promptSessionMessage` `finally` 调用 `clearDispatchedSessionReceipt` 清理），并在 `commitPreparedConversationView` 与 `ingestPersistedConversationMessage` 中对已确认的用户消息调用 `acknowledgeChatRequestMessage`；在 `chat-message-acceptance.test.ts` 补齐 2 项跨切换与双会话并发回执正向单测。 | 已通过单测与重建后可见 GUI 实测验证（`P3_BUG37_SESSION_A_DRAFT_CLEARED_ON_RETURN: true NO_DRAFT_BADGE: true`，人工审阅最终 `r6-08` 确认输入框已清空且侧栏无 `Draft` 徽章） |

---

## 二、端到端验证执行记录

### 1. 单测、构建与静态治理门禁
- 正向单元测试：`composer-accepted-cleanup.test.ts`（7 项，含 Bug #36 新增 2 项）、`wave34-overlay.test.ts`（13 项，含 Bug #35 新增 1 项）、`chat-message-acceptance.test.ts`（21 项，含 Bug #37 新增 2 项）、`composer-draft.test.ts`（22 项）— **63 pass / 0 fail**（176 expect() calls）。
- `packages/overlay` TypeScript 类型检查（`tsc --noEmit`）、Vite 生产构建（`dist-vite` + `check:renderer-public-surface`）、`check:module-topology`（1927 modules / 0 cycles）、`check:dead-code`（Knip 0 findings）、`check:architecture-index`（21 docs）、`check:i18n`（2 locales / 5375 keys）、`check:css-tokens`（全量明暗主题 WCAG 对比度通过）、`version:check`（`0.3.6` 对齐）— **全部通过**。

### 2. 隔离环境与真实 OpenAI 前置探测（`127.0.0.1:15854`）
- 独立 `OPENCORVUS_HOME`（`gui-e2e-r6-home`，有效 OpenAI OAuth 访问令牌且 `refresh: ""` + 匹配 `models.json`）与独立 Git 工程 `gui-e2e-r6-workspace`，全程未触碰宿主机运行中服务与默认 AppData 数据库。
- 前置探测：`PREFLIGHT_OK healthy=True openai=True models=13 test=OK`（目标模型 `openai/gpt-6.1-sol`）。

### 3. 可见桌面端 GUI 全量复测与逐张人工审图（Node.js Playwright `headless: false`、`1440×900`）
- **运行时错误统计**：修复 Bug #35/#36/#37 并重建后的完整 7 阶段实测全程 **0 console errors、0 page errors、0 异常 HTTP 4xx/5xx**。
- **Phase 1（多条 `QueueDock` 重排/行内编辑 + 流式中断 + Parked 恢复，`r6-01`–`r6-04`）**：流式输出期间连入 2 条追问触发 `2 queued` 多条面板，验证上移重排（`BETA` 移至 `ALPHA` 之前）、行内编辑保存为 `GAMMA`、点击 `Stop` 干净中止并进入 `Paused`（`data-parked="true"`，`Resume all` / `Clear` / 单行 `Send now`），删除 `BETA` 后点击恢复成功收敛出真实 OpenAI 回复 `GAMMA`。
- **Phase 2（轮次控制 + 文本划选引用 + 侧聊 + 单轮分叉，`r6-05`–`r6-07`）**：单轮用量弹层准确展示 `openai/gpt-6.1-sol` 输入/输出/推理/缓存读与总令牌；复制按钮切为 `copied`；划选助手正文触发浮动 `[Quote] [Ask in side chat]` 工具条，引用芯片随发送受理自动清空；`SideChatPanel` 独立发起并完成真实 OpenAI 回复 `SIDE_CHAT_OK` 不污染主会话；单轮分叉（`conversation-turn-fork`）成功生成分叉会话（`rows: 2 -> 4`）。
- **Phase 3（双会话并发真实 OpenAI 流式 + 高频切换隔离，`r6-08`）**：会话 A 流式运行期间立即切到新对话启动器，验证 Bug #36 修复（发送按钮即时解锁）并立即并发启动会话 B；双流并行期间切回会话 A，验证 Bug #37 修复（`P3_BUG37_SESSION_A_DRAFT_CLEARED_ON_RETURN: true NO_DRAFT_BADGE: true`，输入框已清空且无 `Draft` 残留）；双会话最终独立收敛且零内容串扰（`aSettled=true bSettled=true aHasA=true aNoBleedB=true bHasB=true bNoBleedA=true`）。
- **Phase 4（`Ask` 权限模式 + 实时审批卡放行，`r6-09`–`r6-10`）**：切为 `Ask me` 后由真实 OpenAI 请求执行 `echo R6_PERM_GATE_OK`，顶层 `Permission request · bash` 审批弹窗准确展示命令与展开后的 `Exact scope` JSON，点击 `Allow Once` 后执行命令并返回 `R6_PERM_GATE_OK`；同步确认 Bug #35 修复（首页零 `"Could not refresh suggestions."` 报错，后台推荐 5 条刷新成功）。
- **Phase 5（`Ctrl+P` 快速打开 + 会话搜索 + Git 全生命周期，`r6-11`–`r6-13`）**：`Ctrl+P` 完成 `parser` 文件打开、`@parse` 3 项符号检索与 `:15` 行号跳转；`Find in conversation` 命中并高亮定位 `R6_PERM_GATE_OK`；`Review -> Git` 全链路经服务端日志与界面核验完成 `POST /vcs/stage`（200）→ `POST /vcs/unstage`（200）→ `POST /vcs/commit`（200，生成提交 `6874f03 chore: verify round 6 git review commit` 并展示绿色 `Committed 6874f03.` 反馈）→ `POST /vcs/discard`（200，恢复 `README.md` 干净）。
- **Phase 6（右侧栏内置实时 PTY 终端，`r6-14`）**：在 Windows PowerShell 终端成功执行 `echo R6_TERMINAL_PTY_OK` 并渲染回显，验证分屏（`data-split="true"` 双活终端）与 `Ctrl+F` 终端搜索条。
- **Phase 7（中文 `zh-CN` 浅色主题 + 持续目标全生命周期，`r6-15`–`r6-16`）**：通过 `Settings -> Appearance` 切换为 `zh-CN` 并切至浅色主题，通过 `/goal` 创建持续目标后底部 HUD 立即呈现 `◎ 进行中` 并自动启动执行；停止触发暂停后经 HUD 弹层填写验收证据完成闭环，底部 HUD 更新为 `◎ 已完成`；全页面浅色对比度与中文本地化完整无遗漏。
- **清理确认**：已终止隔离 `15854` 后台服务，无残留运行任务。
