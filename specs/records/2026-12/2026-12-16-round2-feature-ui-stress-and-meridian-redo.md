# 第二轮核心新特性与 Web UI 深度压测除错及 `meridian-quant` 全链路续跑方案

## Recall

- **用户原始要求**：“开始新一轮的测试与debug”
- **用户明确选择（`ask_question` 确认）**：
  - **先做新特性与 Web UI（User Interface，用户界面）专项压测扫雷（Session Fork / Continuous Goal / 浏览器与 Office / 工作台），再续跑已恢复连通的 `meridian-quant` 全链路旗舰**。
- **执行基线与现场事实**：
  - 当前仓库 `HEAD`：`672b0a9bb`（在上一轮 12 项平台缺陷修复 `f775140cb`..`bb0c4db5f` 基础上，又合入了约 30 个涉及权限跨进程唤醒、会话分支、持续目标恢复启动、分段压缩保留、预览端口诊断、Office 检查进程退出开销与文件读取性能优化的提交）；
  - 网络连通性核查：宿主直测美联储经济数据（Federal Reserve Economic Data，FRED）接口 `https://fred.stlouisfed.org/graph/fredgraph.csv?id=VIXCLS` 已恢复 `HTTP=200`（`162,326` 字节，`9.7s`，`exit=0`）；
  - 隔离端口与进程边界：本机 `15035`、`15124`、`15125`、`15703–15906` 有其他并行进程在运行，本轮严格隔离在空闲回环端口 `http://127.0.0.1:14992` 与独立 `OPENCORVUS_HOME`（`scratch/redo-oc-home-wave3`，内含已安装专家团、`models.json` 及上一轮在 Stage 1 因 FRED 外部超时精准收敛于 `attention / blocked` 的 `meridian-quant` Mission `wake-39c04952efe81871d3eea3ca5542982d`），绝不触碰任何其他端口、用户进程或仓库既有无关未提交文件。
- **已读资料与全仓搜索结果**：
  - 架构契约：`specs/current/architecture/continuous-goal.md`、`07-panel.md`、`04-extensions.md`、`packages/opencorvus/src/global/index.ts`、`packages/util/src/runtime-paths.ts`；
  - 历史与近期记录：`specs/records/2026-12/2026-12-14-website-cases-redo-and-comparison.md`、`2026-12-14-sota-session-fork-design-and-implementation.md`、`2026-12-15-website-six-cases.md`、`2026-12-15-ultra-long-horizon-24h-pinn-ab-study.md`、`2026-12-11-meridian-quant-platform-one-click-landing.md`。
- **硬约束（严格遵循 `AGENTS.md`）**：
  1. 隔离运行必须同时具备 `auth.json` 与含 `gpt-6.2-sol` 的 `models.json`，启动任务前完成 3 步 Preflight（验证 `openai` 凭据已连接、`openai/gpt-6.2-sol` 已投影、真实流式请求回执模型与请求模型完全一致）；凭据内容严禁进入日志、规格或提交，结束时删除全部临时 `auth.json` 并停止隔离服务；
  2. 发现任何调度、队列、唤醒、恢复、权限、压缩或终态异常时，立即按共享机制进行全入口横向审计，修复单一事实源根因并补充聚焦正向后端测试（严禁 fallback 后备路径、严禁任何 UI 自动化测试）；
  3. 全部 Web UI 与产物界面验收均在 Windows 下通过 Node.js 启动可见桌面浏览器（`headless: false`，`1440×900`）真实交互、截图并用 `read_file` 人工视觉复核（同时覆盖中英双语 `zh-CN` / `en-US` 与深浅双主题）；
  4. 工作区当前存在并行任务的未提交及已暂存改动（如 `packages/opencorvus/src/session/tree-sql.ts` 等），提交本任务文件时必须先核查索引并使用精确路径提交，绝不混入或回退无关更改。

---

## 第一阶段：SOTA Harness 核心新特性与可见 Web UI 专项压测矩阵

在隔离 Git 测试仓库 `scratch/round2-feature-lab` 中，基于真实 `openai/gpt-6.2-sol` 流式推理与可见 `http://127.0.0.1:14992/ui` 工作台逐项执行高压闭环测试：

1. **专项 A · 会话分支（Session Fork）与检查点回滚（Rewind & Worktree Fork）**：
   - 构造含动态工具激活（`capability_search`）、待办状态演进（`todo`）、多轮文件编辑与大输出截断的真实多轮 `Code · Chat` 会话；
   - 压测 **包含边界分支（`throughMessageID`）**、**排他编辑重发分支（`messageID`）**、**物理隔离 Git 工作树分支（`isolation: "worktree"`）** 与 **文件回滚并分支（`rewindAndFork`）**；
   - 核验项：独立根会话身份（`parentID: undefined`）、工作账本（Work Ledger）独立展示且不污染源会话消息流、待办清单按分支点精确回溯、分支首轮动态能力零丢失与 `cacheAffinityKey` 键值缓存（Key-Value Cache，KV Cache）命中、独立修改分支会话配置（`PATCH /session/:id/config`）不报错、删除祖先会话自动转墓碑保留（`tombstoned`）不影响后代读取截断原件；
   - 可见 `/ui` 人工交互与截图复核：顶栏双向谱系胶囊（`⑂ 分支自 ...` ↔ `⑂ N 个分支`）、工作树徽章、轮次底部「从此处分支 / 从此处分支并编辑」、`/fork` 斜杠命令、`Ctrl+K` 命令面板及双语/双主题表现。

2. **专项 B · 持续目标（Continuous Goal）生命周期、预算门禁、暂停恢复与用量归属**：
   - 为真实会话挂载带 `turnBudget` / `tokenBudget` 的 `Continuous Goal`（覆盖 API `GET/POST/PATCH /continuous-goal/:kind/:ownerID`、模型原生工具与 `/ui` 顶栏目标控件）；
   - 压测自动多轮续跑、`UsageLedger` 请求起始时刻精确归属（`continuous_goal.usage`）、触达 `turnBudget` 进入 `budget_limited`、操作者主动暂停（`user_paused`）后调整预算并恢复（`budget_updated_and_resumed`，验证恢复后自动开启新执行轮次）、目标完成后原文保留 `reason` 完成证据、底栏续建下一目标以及归档会话只读边界（`owner_archived`）；
   - 可见 `/ui` 人工交互与截图复核：未完成、`budget_limited`、`paused`、`complete` 与归档只读五种状态下的双语本地化与表单折叠交互。

3. **专项 C · 原生 Browser Use、工作台 CSV/TSV 可排序表格、Vega-Lite 交互图表与 Office 文档检查/预览**：
   - 验证工作台新建/编辑/查看逗号分隔值（Comma-Separated Values，CSV）与制表符分隔值（Tab-Separated Values，TSV）文件的可排序表格预览与源码跳转；
   - 验证 `publish_interactive_artifact` 发布 Vega-Lite 图表与多视图看板在深浅双主题下的文字对比度、柱间距、交互筛选及非法规格精确错误提示；
   - 验证 `browser_preview` 默认无运行时限（`maxLeaseMs: null`）、受限端口（如 `4190`）启动前明确诊断拒绝，以及原生 `browser_session` / `browser_observe` / `browser_act` 在 `1440×900` 下的 1:1 CSS 像素截图保真度；
   - 验证 `.xlsx` / `.pptx` / `.docx` 生成后的 `inspectOfficePackage` 子进程快速退出与面板预览。

---

## 第二阶段：`meridian-quant` 跨重启阻塞恢复与全链路旗舰收敛对比

1. **跨重启恢复续跑验证**：
   - 在同一隔离服务（`127.0.0.1:14992`）中检查上一轮因 FRED 外部超时停在 `boardLane: "attention"` / `outcome.kind: "blocked"` 的 `meridian-quant` Mission（`wake-39c04952efe81871d3eea3ca5542982d`，工作区 `scratch/cases-redo/meridian-quant-clean`）；
   - 通过正式操作者唤醒接口向该既有 Mission 发送恢复指令，验证 **Mission 跨服务重启后从 `blocked / attention` 状态接收操作者反馈 → 自动续跑并完成全部 5 大机构级交付物**（14 ETF + 4 FRED 实盘数据冻结、Bailey–López de Prado 防过拟合 Python 多因子引擎、零外部内容分发网络 [Content Delivery Network，CDN] TypeScript 在线量化终端、7 工作表活公式 Excel 归因模型 + 12–16 页投委会 PPTX 路演文稿、独立对抗风控与前视偏差审计）。
2. **全量独立核验与官网基线好坏对比**：
   - 使用 `schedule` 定时器周期巡检 SQLite 遥测（轮次、未命中输入词元、KV Cache 命中率、压缩次数、错误数、工作树合并与后台进程治理）；
   - 独立复跑未来数据扰动防前视单测（`max_abs_diff == 0.0`）、Python vs TypeScript 跨引擎数值一致性校验、Excel 活公式零错误检查，并在可见桌面 Chrome（`1440×900`）人工交互核验在线量化终端与 PPTX 幻灯片视觉质量，输出与官网 `meridian-quant` v2 基线（`391.8 min`、`42` 会话、`2,411` 轮、`312.06M` 输入、`94.8%` KV Cache）的全面好坏对比表。

---

## 压测与除错实时账本（持续更新）

### 1. 构建、隔离启动与 3 步 Preflight 实测

- **前端生产构建**：`bun run --cwd packages/overlay build`（Vite 生产包 + `check:renderer-surface` 公开渲染面校验）全部 `exit=0` 通过。
- **隔离服务启动**：在 `http://127.0.0.1:14992`（独立 `OPENCORVUS_HOME = scratch/redo-oc-home-wave3`）启动服务守护进程，完全避开本机 `15035`、`15124`、`15125`、`15703–15906` 等并行进程。
- **3 步 Preflight 核查与凭据发现**：
  1. `GET /global/health`：`healthy: true`，隔离数据库与目录一致；
  2. `GET /provider`：`openai` 已连接（`openaiConnected: true`），`openai/gpt-6.2-sol` 已完整投影（`context: 500000`）；
  3. 真实流式探测回执：宿主规范路径 `%LOCALAPPDATA%\opencorvus\data\auth.json`（写入于 `2026-12-06 01:17:44`，`generation: 2976e6c3-4146-40a9-99d5-373b98655d3c`）中的 10 天有效期 `access` 令牌已于 `2026-12-16 01:17:44+08:00` 过期，且其单次旋转 `refresh_token` 此前已被本机其他隔离基准进程刷新消费，因此在 `14992` 触发 OAuth（Open Authorization，开放授权）刷新时命中 `exchange_uncertain`。该真实边界当场暴露了 **缺陷 R2-#1** 与 **缺陷 R2-#2**。

### 2. 第一阶段本地契约 + 可见桌面 Web UI（`1440×900`）全矩阵压测结果

在 Node.js 有界面桌面浏览器（`headless: false`，`1440×900`）下对 `http://127.0.0.1:14992/ui` 完成全套真实交互与逐张截图人工视觉复核（全程 **0 控制台错误、0 页面异常、0 接口错误**）：

- **专项 A · 会话分支（Session Fork）与谱系治理**：
  - 验证分支会话自动递增命名 `(fork #1)`、`(fork #2)`、独立根会话身份（`parentID: undefined`）、独立会话级配置覆盖（`PATCH /session/:forkID/config` 返回 `200`）、任务绑定会话拒绝普通分支并给出明确错误 `409 TaskBoundSessionForkError`，以及跨代祖先会话删除自动转墓碑保留（`status: "tombstoned"`，`sessionHistoryRetained: true`）；
  - 验证 `isolation: "worktree"` 自动创建物理隔离 Git 工作树与分支（如 `opencorvus/fork-crisp-engine`），并在顶栏同时渲染源谱系胶囊（`Forked from ...`）、工作树分支徽章、后代分支下拉列表（`1 forks`）及 `/fork` 斜杠命令草稿预填；
  - 对既有长历史专家团与任务会话执行侧聊（Side Chat）与分支压测时，当场捕获并根治 **缺陷 R2-#3**、**缺陷 R2-#4** 与 **缺陷 R2-#5**。
- **专项 B · 持续目标（Continuous Goal）状态机与边界**：
  - 验证初始 `GET -> null`、相同 `requestID` 幂等重放、未决目标冲突 `409 conflict`、过期修订号 `409 revision_conflict`、`paused -> complete` 完成证据 `reason: "user_paused"` 在已完成弹窗中**逐字原样展示**（严格遵守 `specs/current/architecture/continuous-goal.md` 第 73–75 行契约）、`Budgets and limits` 默认折叠、底栏固定续建按钮 `Create a new goal`，以及归档会话 `owner_archived` 只读提示（明确告知恢复归档会话不会自动恢复已暂停目标）。
- **专项 C · 工作台可排序 CSV/TSV 表格、Office 文档预览与深色双语本地化**：
  - 验证工作台 `Explorer` 打开 `data/desk_executions.csv` 的 `Source | Table`（简体中文：`源码 | 表格`）双视图切换、`latency_ms` 数值升序排序（`12 → 41`）、`恢复原始视图`、深色主题（Dark Mode）+ `简体中文` 全界面本地化（含底栏 `编程 · 对话`、`完全访问`、行数统计等零漏译）；
  - 验证 `deliverables/desk-brief.pptx` 三页幻灯片画布与左侧缩略图胶片条渲染、`deliverables/desk-summary.xlsx` 多工作表预览，以及 `meridian-quant` 跨重启阻塞任务看板（`attention / blocked`）在可见 Web UI 中的完整呈现。

### 3. 本轮发现并根治的 6 项平台缺陷（R2-#1 ~ R2-#6）

1. **缺陷 R2-#1：`NamedError` 默认 `toString()` 双重拼接错误名前缀**
   - **现象**：所有继承 `NamedError` 的错误在 `String(err)` 或透传包装时输出形如 `"ProviderAuthOAuthExchangeUncertainError: ProviderAuthOAuthExchangeUncertainError: ..."` 的重复前缀。
   - **根因**：`packages/util/src/error.ts` 在构造函数中已将 `this.message` 设为 `"${name}: ${detail}"`，但未覆写 `Error.prototype.toString()`（默认返回 `"${this.name}: ${this.message}"`）。
   - **修复与验证**：在 `NamedError` 基类显式覆写 `override toString() { return this.message }`，补充 `packages/util/test/error.test.ts` 正向断言（`6/6` 通过）。
2. **缺陷 R2-#2：`Message.fromError` 漏映射 4 类 OAuth 刷新/凭据交换异常为类型化 `ProviderAuthError`**
   - **现象**：当 OAuth 单次刷新令牌并发旋转或状态不确定时，会话消息错误被降级包装成未分类 `UnknownError`，前端无法识别为需要重新登录的 `ProviderAuthError`。
   - **根因**：`ProviderAuthOAuthExchangeActiveError`、`ProviderAuthOAuthExchangeUncertainError`、`ProviderCredentialExchangeFailedError` 与 `ProviderCredentialExchangeReplacedError` 分散定义且未接入 `packages/opencorvus/src/session/message.ts` 的 `Message.fromError` 鉴权错误映射分支。
   - **修复与验证**：将 4 类 OAuth 交换错误统一收敛至叶子事实源 `packages/opencorvus/src/provider/auth-required-error.ts` 并在 `Message.fromError` 中正向映射为 `Message.AuthError`（`ProviderAuthError`），保持模块拓扑零循环（`check:module-topology` 1,224 模块通过，`openai-codex-auth-required.test.ts` 与 `provider-oauth-flow.test.ts` `49/49` 通过）。
3. **缺陷 R2-#3：对已收敛 Task 编排会话创建 `Side Chat` 触发 HTTP 500 `TaskRootActivationSupersededError` 及操作者请求触发器中止**
   - **现象**：对已完成的任务编排会话（如 `self-paper` Stage 3 `ses_-zUM8NfYxzz4UdrTGV3W`）调用 `POST /session/:id/side-chat` 直接崩溃返回 HTTP 500 `TaskRootActivationSupersededError`；若源用户消息携带 `extra.task_root_message.operatorRequest`，克隆至 `kind: "assistant"` 侧聊会话时还会触发 SQLite `task_operator_message_request_insert` `RAISE(ABORT)`。
   - **根因**：`Session.fork`（`packages/opencorvus/src/session/index.ts`）在克隆历史参考消息时保留了仅属于源物理执行轮次的围栏令牌 `assistant.activationID` 以及任务根专属元数据 `user.extra.task_root_message`、`user.extra.orchestrator_control_ingress`，导致写入新会话时触发 `assertTaskRootAssistantActivationFenceInTransaction` 与任务操作者请求绑定触发器。
   - **修复**：在 `Session.fork` 构造克隆消息时剥离物理执行专属字段（助手消息删除 `activationID`，用户消息剔除 `extra.task_root_message` 与 `extra.orchestrator_control_ingress` 并保留 `user_input_provenance` 等输入溯源）。
4. **缺陷 R2-#4：`Session.fork` / `side-chat` 克隆长会话耗时 `160,341 ms`（2 分 40 秒）阻塞主事件循环**
   - **现象与实测证据**：对 83 条消息（307 个分片）的 `ses_hV0i1bhphTcS4l32j3XW` 调用 `POST /session/:id/side-chat` 耗时 `160.34s`；SQLite 时间戳剖析证明事务内写入耗时 `6.5s`，而事务提交后同步排空 `473` 条历史克隆消息的 `message.created` / `message.updated` / `message.part.updated` 持久化总线事件（跨 `exact`、`wildcard` 与 5 个 `global` 订阅者触发数千次独立 `BEGIN IMMEDIATE` 回执写入事务）独占单线程事件循环长达 **`153.59s`（占比 `95.8%`）**，甚至导致调度器心跳 `scheduler-message-delivery.poll` 漏跳告警。
   - **根因**：新创建的分支/侧聊会话在 `Session.fork` 同一事务中已随 `Session.Event.Created` 原子提交完整历史（外部在该事务提交前根本不存在该新 `sessionID` 的消息流订阅者），但 `Session.fork` 却调用了带嵌套 `SAVEPOINT` 且强制 `publish: true` 的 `persistMessageBundleRows`，没有像 `Session.importSnapshot` 一样使用 `writeMessageContent(db, clone, { publish: false, copiedTools })`。
   - **修复**：在 `Session.fork` 原子克隆循环中统一改为 `writeMessageContent(db, clone, { publish: false, copiedTools })`，保留全部 `SessionEventLog`、工具请求/进度/结果事实与全文检索同步，彻底消除无意义的 `O(parts)` 持久化出站风暴与嵌套保存点。实机复测同一 83 条长会话侧聊延迟从 **`160,341 ms` 降至 `2,852.9 ms`（提速 `56×`）**。
5. **缺陷 R2-#5：在 Web UI 中对真实 Task 打开 `Side Chat` 时复制出 `0` 条消息的空侧聊，且跨工作区切换时侧聊目录可能漂移**
   - **现象**：在真实 Task 运行中，`prepareTaskRootMessageDelivery` 会把 `kind: "root"` 任务根会话上的已接收消息物理迁移（`Message.Event.Moved`）到子级 `kind: "orchestrator"` 编排会话中；Web UI 传入 `rootTaskSessionID()` 调用 `POST /session/:rootID/side-chat` 时，`Session.fork` 只查 `rootID` 本身的 `MessageTable`，导致真实任务的侧聊继承消息恒为 `0` 条（例如 `ses_-zUM5EAD5zz4yfydPJ60` 实测 `messages: 0`）。此外 `packages/overlay/src/main.tsx` 的 `sideChatSource()` 直接取全局 `activeDirectory()` 而未优先取所选会话/任务自身的 `selectedConversationDirectory()`。
   - **修复**：在 `Session.fork`（`purpose === "side-chat"` 且 `original.kind === "root"`）中自动解析该任务根会话下最新的活跃 `kind: "orchestrator"` 子会话作为历史快照、事件窗口与交互产物复制源，同时保持 `sideChat.sourceSessionID = original.id` 与根会话 `configOverlay` 继承契约不变；并在 `packages/overlay/src/main.tsx` 的 `sideChatSource()` 中优先使用 `selectedConversationDirectory()`。实机复测 `POST /session/ses_-zUM8NkjvzzAHn7UGFyW/side-chat` 返回 `200`（`1,332.4 ms`）并完整继承全部 **`15` 条**已收敛编排轮次；同时按 `7f29373a8` 不可变输入批次契约同步修复 `packages/opencorvus/test/compaction-fork-lifecycle.test.ts` 的历史引导夹具。
6. **缺陷 R2-#6：跨项目切换 Task 且看板尚未水合完成时点击顶栏 `Side Chat` 抛出未捕获 `pageerror`，且 `selectedTaskDirectory()` 未校验当前选中任务身份**
   - **现象**：在可见桌面 Chrome 视觉验收（`34-task-side-chat-inherited-context-ui.png`）中，从多项目侧栏切换选中另一项目的 Task、看板仍处于 `Loading conversation`（`rootTaskSessionID()` 尚未水合）时，顶栏 `[data-ui="open-side-chat"]` 按钮仍处于可点击状态，点击后同步抛出未捕获页面异常 `Error: Select a conversation before opening a side chat.`；同时 `packages/overlay/src/store/board.ts` 的 `selectedTaskDirectory()` 直接返回旧 `boardStore.board?.task?.directory` 而未校验 `boardTask.id === source.id` 或回退 `source.directory`。
   - **修复**：在 `packages/overlay/src/store/board.ts` 的 `selectedTaskDirectory()` 中严格校验 `boardTask?.id === source.id` 并依次回退 `boardStore.tasks` 匹配项与 `source.directory`；在 `packages/overlay/src/components/App.tsx` 中当 `!(activeSessionID() || rootTaskSessionID())` 时禁用 `[data-ui="open-side-chat"]`；并在 `packages/overlay/src/main.tsx` 的 `openRightDockPanel("side-chat")` 中仅当 `sideChatSource()` 已就绪时触发 `requestSideChat()`，否则平滑展开侧聊空态面板而不抛异常。
   - **全套验证证据**：`error.test.ts`（`6/6`）、`openai-codex-auth-required.test.ts` + `provider-oauth-flow.test.ts`（`49/49`）、`side-chat.test.ts`（`8/8`）、`fork-atomic-transcript.test.ts`（`3/3`）、`sota-session-fork.test.ts`（`12/12`）、`fork-interactive-artifact.test.ts`（`10/10`）、`compaction-fork-lifecycle.test.ts`（`11/11`）、`compaction-task-authority.test.ts`（`7/7`）、`work-ledger-event-fanout.test.ts` 侧聊扇出测试、`packages/util` / `packages/opencorvus` / `packages/overlay` 三包 `typecheck`、`packages/overlay` 生产构建 + `check:renderer-surface`、`check:module-topology`、`docs:check` 与 `check:architecture-index` 全部零错误通过。
